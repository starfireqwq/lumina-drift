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
}

interface PeerAttachment {
  peerId: string;
  role: 'host' | 'guest';
  displayName: string;
}

export class SignalRoomDO implements DurableObject {
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
    // 心跳由 Cloudflare 邊緣直接回覆：不喚醒 Durable Object，也不計入請求與運算額度
    this.state.setWebSocketAutoResponse(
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

    const attachment: PeerAttachment = { peerId, role, displayName };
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

  webSocketClose(ws: WebSocket): void {
    const leaving = ws.deserializeAttachment() as PeerAttachment | null;
    if (!leaving) return;
    for (const sock of this.state.getWebSockets()) {
      if (sock === ws) continue;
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
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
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
