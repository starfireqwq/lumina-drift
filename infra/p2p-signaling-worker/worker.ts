/**
 * Lumina Drift 零畫布流量輕量信令伺服器（Cloudflare Worker + Durable Object 免費額度範本）
 *
 * - 僅轉發純文字 WebRTC SDP / ICE 握手訊息（單筆上限 32 KB），完全不經手任何畫布像素或筆畫
 * - 每個 6 位房間碼對應獨立 Durable Object，無人連線時自動休眠、零儲存成本
 * - 免費方案（Cloudflare Workers Free）每日 10 萬次請求；超額只會暫停到隔天，不會扣款
 * - 心跳自動回覆不喚醒 DO；每 IP 每分鐘最多 30 次連線
 */

const MAX_SIGNAL_BYTES = 32 * 1024;
const MAX_ROOM_PEERS = 6;
const PING_TEXT = '{"type":"ping"}';
const PONG_TEXT = '{"type":"pong"}';

/**
 * 盡力而為的每 IP 連線節流（存在單一 Worker 實例記憶體中，不花任何儲存額度）。
 * 擋下一般的亂灌與洗房間；被擋的請求仍算 Worker 請求，但不會喚醒 Durable Object。
 */
const IP_WINDOW_MS = 60_000;
const IP_MAX_CONNECTS = 30;
const ipHits = new Map<string, number[]>();

function allowIp(ip: string, now: number): boolean {
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  if (recent.length >= IP_MAX_CONNECTS) {
    ipHits.set(ip, recent);
    return false;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 5000) {
    for (const [key, hits] of ipHits) {
      if (hits.every((t) => now - t >= IP_WINDOW_MS)) ipHits.delete(key);
    }
  }
  return true;
}

export interface Env {
  SIGNAL_ROOMS: DurableObjectNamespace;
  PUBLIC_LOBBY?: DurableObjectNamespace;
}

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-host-peer-id',
};
const preflight = () => new Response(null, { status: 204, headers: cors });
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { ...cors, 'cache-control': 'no-store' } });
const lobbyCode = /^\/lobby\/([A-Z0-9]{6})$/i;

const tunnelPath = /^\/lobby\/tunnel\/([A-Za-z0-9_-]{1,64})$/;

function isSafePublicHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/[^/]/i.test(value)
    || /[\s\\?#\u0000-\u001f\u007f]/.test(value) || value.split('/')[2].includes('@')) return false;
  try {
    const { hostname, protocol, username, password } = new URL(value);
    // URL canonicalizes alternative IPv4 spellings and international domain names.
    return protocol === 'https:' && !username && !password && hostname.length <= 253
      && !/(?:^|\.)(?:localhost|local|internal|localdomain|lan|home\.arpa)$/i.test(hostname)
      && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname);
  } catch { return false; }
}

type LobbyIdentity = { mode: 'p2p'; roomCode: string } | { mode: 'tunnel'; canvasId: string; serverUrl: string };
type LobbyEntry = LobbyIdentity & {
  hostPeerId: string;
  title: string;
  hostName: string;
  tags: string[];
  onlineCount: number;
  maxMembers: number;
  width: number;
  height: number;
  defaultGuestRole: 'editor' | 'viewer';
  hasPassword: boolean;
  requireApproval: boolean;
  updatedAt: number;
}

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, limit).join('');
}

function bounded(value: unknown, min: number, max: number, fallback = min): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}

// Bound streamed bodies too, even when Content-Length is missing.
async function lobbyBody(request: Request): Promise<Record<string, unknown> | Response> {
  const reader = request.body?.getReader();
  const buffer = new Uint8Array(2048);
  let size = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        void reader.cancel().catch(() => {});
        return reply({ error: 'Payload too large' }, 413);
      }
      buffer.set(value, size);
      size += value.length;
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* malformed input */ }
  return reply({ error: 'Invalid JSON' }, 400);
}

export class PublicLobbyDO implements DurableObject {
  private readonly rooms = new Map<string, LobbyEntry>();
  private readonly nowFn: () => number;

  constructor(_state: DurableObjectState, _env: Env, nowFn = () => Date.now()) {
    this.nowFn = nowFn;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const { method } = request;
    if (method === 'OPTIONS') return preflight();
    const announce = method === 'POST' && pathname === '/lobby/announce';
    const code = method === 'DELETE' && lobbyCode.exec(pathname)?.[1].toUpperCase();
    const tunnelId = method === 'DELETE' && tunnelPath.exec(pathname)?.[1];
    const withdrawKey = code ? 'p2p:' + code : tunnelId ? 'tunnel:' + tunnelId : null;
    const internal = request.headers.get('X-Internal-Withdraw') === '1';
    const peer = searchParams.get('hostPeerId') || request.headers.get('X-Host-Peer-Id');
    const body: Record<string, unknown> | Response =
      announce || (withdrawKey && !internal && !peer && request.body) ? await lobbyBody(request) : {};
    // Complete all asynchronous reads before checking ownership and updating the map.
    const now = this.nowFn();
    for (const [key, room] of this.rooms) {
      if (now - room.updatedAt >= 90_000) this.rooms.delete(key);
    }
    if (body instanceof Response) return body;
    if (method === 'GET' && pathname === '/lobby') {
      const q = searchParams.get('q')?.trim().toLowerCase();
      const tag = searchParams.get('tag');
      const enabled = (name: string) => ['1', 'true'].includes(searchParams.get(name) ?? '');
      const available = enabled('availableOnly');
      const unlocked = enabled('noPasswordOnly');
      const rooms = Array.from(this.rooms.values())
        .filter(r => (!available || r.onlineCount < r.maxMembers) && (!unlocked || !r.hasPassword)
          && (!tag || r.tags.includes(tag))
          && (!q || [r.title, r.hostName, ...r.tags].some(s => s.toLowerCase().includes(q))))
        .sort((a, b) => b.onlineCount - a.onlineCount || b.updatedAt - a.updatedAt)
        .map(({ hostPeerId, ...summary }) => summary);
      return reply({ rooms });
    }
    if (announce) {
      const { mode = 'p2p', roomCode, canvasId, serverUrl, hostPeerId } = body;
      let identity: LobbyIdentity;
      if (mode === 'tunnel' && typeof canvasId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(canvasId)
        && isSafePublicHttpsUrl(serverUrl)) {
        identity = { mode, canvasId, serverUrl };
      } else if (mode === 'p2p' && typeof roomCode === 'string' && /^[A-Z0-9]{6}$/.test(roomCode)) {
        identity = { mode, roomCode };
      } else return reply({ error: 'Invalid room' }, 400);
      const key = mode === 'tunnel' ? 'tunnel:' + canvasId : 'p2p:' + roomCode;
      const limit = mode === 'tunnel' ? 32 : 6;
      if (typeof hostPeerId !== 'string' || !hostPeerId.trim() || hostPeerId.length > 64) {
        return reply({ error: 'Invalid room or host' }, 400);
      }
      const current = this.rooms.get(key);
      if (current && current.hostPeerId !== hostPeerId) return reply({ error: 'Room occupied' }, 409);
      if (!current && this.rooms.size >= 200) return reply({ error: 'Lobby full' }, 503);
      this.rooms.set(key, {
        ...identity, hostPeerId, updatedAt: now,
        title: cleanText(body.title, 60), hostName: cleanText(body.hostName, 32),
        tags: Array.isArray(body.tags) ? body.tags.map(t => cleanText(t, 20)).filter(Boolean).slice(0, 5) : [],
        onlineCount: bounded(body.onlineCount, mode === 'tunnel' ? 0 : 1, limit), maxMembers: bounded(body.maxMembers, 2, limit, limit),
        width: bounded(body.width, 1, 65536), height: bounded(body.height, 1, 65536),
        defaultGuestRole: body.defaultGuestRole === 'viewer' ? 'viewer' : 'editor',
        hasPassword: body.hasPassword === true, requireApproval: body.requireApproval === true,
      });
      return reply({ ok: true });
    }
    if (withdrawKey) {
      const current = this.rooms.get(withdrawKey);
      if (current && !internal && current.hostPeerId !== (peer || body.hostPeerId)) {
        return reply({ error: 'Forbidden' }, 403);
      }
      this.rooms.delete(withdrawKey);
      return reply({ ok: true });
    }
    return reply({ error: 'Not found' }, 404);
  }
}

interface PeerAttachment {
  roomCode?: string;
  peerId: string;
  role: 'host' | 'guest';
  displayName: string;
}

export class SignalRoomDO implements DurableObject {
  private readonly state: DurableObjectState;

  private readonly env: Env;
  private roomCode?: string;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    // 心跳由 Cloudflare 邊緣直接回覆：不喚醒 Durable Object，也不計入請求與運算額度
    if (typeof WebSocketRequestResponsePair !== 'undefined') this.state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT)
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Lumina Drift P2P Signaling Room (WebSocket only)', { status: 426 });
    }

    const url = new URL(request.url);
    const peerId = (url.searchParams.get('peerId') || '').slice(0, 64);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const displayName = (url.searchParams.get('name') || 'Painter').slice(0, 32);
    const roomCode = (url.pathname.split('/').pop() || '').toUpperCase().slice(0, 6);

    if (!peerId || roomCode.length !== 6) {
      return new Response('Invalid peerId or roomCode', { status: 400 });
    }

    const existingSockets = this.state.getWebSockets();
    if (existingSockets.length >= MAX_ROOM_PEERS) {
      return new Response('Room is full', { status: 409 });
    }
    if (role === 'guest' && existingSockets.length === 0) {
      return new Response('Room not found', { status: 404 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.roomCode = roomCode;
    const attachment: PeerAttachment = { peerId, role, displayName, roomCode };
    this.state.acceptWebSocket(server);
    server.serializeAttachment(attachment);

    // 互相通知房內既有成員與新加入成員
    for (const sock of existingSockets) {
      const other = sock.deserializeAttachment() as PeerAttachment | null;
      if (!other) continue;
      try {
        sock.send(
          JSON.stringify({
            type: 'peer_joined',
            roomCode,
            peerId,
            role,
            displayName,
          })
        );
        server.send(
          JSON.stringify({
            type: 'peer_joined',
            roomCode,
            peerId: other.peerId,
            role: other.role,
            displayName: other.displayName,
          })
        );
      } catch {
        // ignore closed sockets
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string' || message.length > MAX_SIGNAL_BYTES) {
      ws.send(
        JSON.stringify({
          type: 'room_error',
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Only small text SDP/ICE signaling messages are allowed',
        })
      );
      return;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }

    if (parsed?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    if (parsed?.type === 'signal' && typeof parsed.toPeerId === 'string') {
      const sender = ws.deserializeAttachment() as PeerAttachment | null;
      if (!sender) return;
      const forward = JSON.stringify({
        ...parsed,
        fromPeerId: sender.peerId,
      });
      for (const sock of this.state.getWebSockets()) {
        const target = sock.deserializeAttachment() as PeerAttachment | null;
        if (target?.peerId === parsed.toPeerId) {
          try {
            sock.send(forward);
          } catch {
            // ignore
          }
          break;
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const leaving = ws.deserializeAttachment() as PeerAttachment | null;
    const remaining = this.state.getWebSockets().filter(s => s !== ws);
    for (const sock of remaining) {
      if (!leaving) break;
      try {
        sock.send(
          JSON.stringify({
            type: 'peer_left',
            peerId: leaving.peerId,
          })
        );
      } catch {
        // ignore
      }
    }
    const roomCode = leaving?.roomCode ?? this.roomCode;
    const lobby = this.env?.PUBLIC_LOBBY;
    if ((leaving?.role === 'host' || remaining.length === 0) && lobby && roomCode) {
      try {
        await lobby.get(lobby.idFromName('global')).fetch(new Request(
          `https://lobby.internal/lobby/${roomCode}`,
          { method: 'DELETE', headers: { 'X-Internal-Withdraw': '1' } }
        ));
      } catch { /* expiry handles temporary lobby failures */ }
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return preflight();
    if (url.pathname === '/lobby' || url.pathname === '/lobby/announce' || lobbyCode.test(url.pathname) || tunnelPath.test(url.pathname)) {
      if (!env.PUBLIC_LOBBY) {
        return request.method === 'GET' && url.pathname === '/lobby'
          ? reply({ rooms: [] }) : reply({ error: 'Lobby unavailable' }, 503);
      }
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!allowIp('lobby:' + ip, Date.now())) return reply({ error: 'Too many requests' }, 429);
      const forwarded = new Request(request);
      forwarded.headers.delete('X-Internal-Withdraw');
      return env.PUBLIC_LOBBY.get(env.PUBLIC_LOBBY.idFromName('global')).fetch(forwarded);
    }
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'lumina-p2p-signaling' }), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    }

    const match = /^\/room\/([A-Z0-9]{6})$/i.exec(url.pathname);
    if (!match) {
      return new Response('Not Found', { status: 404 });
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!allowIp(ip, Date.now())) {
      return new Response('Too many connections, try again later', {
        status: 429,
        headers: { 'retry-after': '60' },
      });
    }

    const roomCode = match[1].toUpperCase();
    const id = env.SIGNAL_ROOMS.idFromName(roomCode);
    const stub = env.SIGNAL_ROOMS.get(id);
    return stub.fetch(request);
  },
};
