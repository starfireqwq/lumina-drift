/**
 * 零畫布流量雙軌信令層（v1.5.7 Phase 2.5.2）
 *
 * - 只傳遞純文字 SDP / ICE 握手信令（單筆 <= 32 KB），完全不經手任何畫布像素與筆畫
 * - 6 位防混淆房間碼（排除 0/O/1/I）＋ 分享連結組裝與解析
 * - 支援 WebSocket 輕量信令（搭配 Cloudflare Worker Durable Object 免費額度或自填網址）
 * - 支援可插拔自訂 Transport（供單元測試與同機雙視窗隔離驗證）
 */

import type { PublicRoomSummary, RoomDefaultGuestRole } from '@atelier/shared';
import { DEFAULT_WEB_PORTAL_URL, getWebPortalUrl, isLoopbackServer } from '../../utils/serverLinks';

export interface P2PPublicRoomAnnouncePayload {
  roomCode: string;
  hostPeerId: string;
  title: string;
  hostName: string;
  tags: string[];
  onlineCount: number;
  maxMembers: number;
  width: number;
  height: number;
  defaultGuestRole: RoomDefaultGuestRole;
  hasPassword: boolean;
  requireApproval: boolean;
}

export interface TunnelPublicRoomAnnouncePayload extends Omit<P2PPublicRoomAnnouncePayload, 'roomCode'> {
  mode: 'tunnel';
  canvasId: string;
  serverUrl: string;
}

interface LobbyOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export function signalingBaseHttpUrl(signalingUrl: string): string | null {
  try {
    if (!/^(?:wss?|https?):\/\/[^/\s]/i.test(signalingUrl.trim())) return null;
    const url = new URL(signalingUrl);
    if (url.username || url.password) return null;
    if (url.protocol === 'wss:') url.protocol = 'https:';
    if (url.protocol === 'ws:') url.protocol = 'http:';
    return url.origin + url.pathname.replace(/\/room(?:\/.*)?$/i, '').replace(/\/+$/, '');
  } catch { return null; }
}

async function lobbyRequest<T>(
  signalingUrl: string, path: string, init: RequestInit, options: LobbyOptions,
  fallback: T, read: (response: Response) => Promise<T>
): Promise<T> {
  const base = signalingBaseHttpUrl(signalingUrl);
  if (!base) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const controller = new AbortController();
    const timeout = new Promise<T>(resolve => {
      timer = setTimeout(() => {
        resolve(fallback);
        controller.abort();
      }, options.timeoutMs ?? 5000);
    });
    const request = (options.fetchFn ?? fetch)(base + path, { ...init, signal: controller.signal })
      .then(response => response.ok ? read(response) : fallback);
    return await Promise.race([request, timeout]);
  } catch { return fallback; }
  finally { clearTimeout(timer); }
}

export async function fetchP2PPublicRooms(signalingUrl: string, options: LobbyOptions = {}): Promise<PublicRoomSummary[]> {
  return lobbyRequest<PublicRoomSummary[]>(signalingUrl, '/lobby', { method: 'GET' }, options, [], async response => {
    const data = await response.json();
    if (!Array.isArray(data?.rooms)) return [];
    const rooms: PublicRoomSummary[] = [];
    for (const row of data.rooms) {
      const tunnel = row?.mode === 'tunnel' && typeof row.canvasId === 'string'
        && typeof row.serverUrl === 'string' && row.serverUrl.startsWith('https://');
      if (!tunnel && (typeof row?.roomCode !== 'string' || !/^[A-Z0-9]{6}$/.test(row.roomCode))) continue;
      const id = tunnel ? row.canvasId : row.roomCode;
      const number = (value: unknown, fallback: number) =>
        typeof value === 'number' && Number.isFinite(value) ? value : fallback;
      rooms.push({
        ...(tunnel ? { mode: 'tunnel' as const, serverUrl: row.serverUrl } : { mode: 'p2p' as const, roomCode: id }),
        id, signalingUrl,
        title: typeof row.title === 'string' ? row.title : id,
        ownerName: typeof row.hostName === 'string' ? row.hostName : '',
        tags: Array.isArray(row.tags) ? row.tags.filter((t: unknown) => typeof t === 'string') : [],
        onlineCount: number(row.onlineCount, tunnel ? 0 : 1), maxMembers: number(row.maxMembers, tunnel ? 32 : 6),
        width: number(row.width, 1), height: number(row.height, 1), updatedAt: number(row.updatedAt, 0),
        defaultGuestRole: row.defaultGuestRole === 'viewer' ? 'viewer' : 'editor',
        hasPassword: row.hasPassword === true, requireApproval: row.requireApproval === true,
      });
    }
    return rooms;
  });
}

export function announceTunnelPublicRoom(
  signalingUrl: string, payload: TunnelPublicRoomAnnouncePayload, options: LobbyOptions = {}
): Promise<boolean> {
  return postListing(signalingUrl, payload, options);
}

export async function withdrawTunnelPublicRoom(
  signalingUrl: string, canvasId: string, hostPeerId: string, options: LobbyOptions = {}
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(canvasId) || !hostPeerId.trim()) return false;
  const path = `/lobby/tunnel/${encodeURIComponent(canvasId)}?hostPeerId=${encodeURIComponent(hostPeerId)}`;
  return lobbyRequest(signalingUrl, path, {
    method: 'DELETE', keepalive: true, headers: { 'X-Host-Peer-Id': hostPeerId },
  }, options, false, async () => true);
}

export async function announceP2PPublicRoom(
  signalingUrl: string, payload: P2PPublicRoomAnnouncePayload, options: LobbyOptions = {}
): Promise<boolean> {
  return postListing(signalingUrl, payload, options);
}

async function postListing(
  signalingUrl: string, payload: P2PPublicRoomAnnouncePayload | TunnelPublicRoomAnnouncePayload, options: LobbyOptions
): Promise<boolean> {
  try {
    return await lobbyRequest(signalingUrl, '/lobby/announce', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }, options, false, async () => true);
  } catch { return false; }
}

export async function withdrawP2PPublicRoom(
  signalingUrl: string, roomCode: string, hostPeerId: string, options: LobbyOptions = {}
): Promise<boolean> {
  const norm = normalizeRoomCode(roomCode);
  if (norm.length !== 6 || !hostPeerId.trim()) return false;
  try {
    return await lobbyRequest(signalingUrl, `/lobby/${norm}?hostPeerId=${encodeURIComponent(hostPeerId)}`, {
      method: 'DELETE', headers: { 'X-Host-Peer-Id': hostPeerId },
    }, options, false, async () => true);
  } catch { return false; }
}

export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 6;
export const MAX_SIGNAL_TEXT_BYTES = 32 * 1024;

export type SignalingMessage =
  | {
      type: 'register';
      roomCode: string;
      peerId: string;
      role: 'host' | 'guest';
      displayName: string;
    }
  | {
      type: 'peer_joined';
      roomCode: string;
      peerId: string;
      role: 'host' | 'guest';
      displayName: string;
    }
  | {
      type: 'peer_left';
      roomCode: string;
      peerId: string;
    }
  | {
      type: 'signal';
      roomCode: string;
      fromPeerId: string;
      toPeerId: string;
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
      iceRestart?: boolean;
    }
  | {
      type: 'room_error';
      code: 'ROOM_NOT_FOUND' | 'ROOM_FULL' | 'HOST_EXISTS' | 'PAYLOAD_TOO_LARGE' | 'UNKNOWN';
      message: string;
    }
  | {
      type: 'ping' | 'pong';
    };

export interface P2PSignalingTransport {
  connect(params: {
    roomCode: string;
    peerId: string;
    role: 'host' | 'guest';
    displayName: string;
  }): Promise<void>;
  send(msg: SignalingMessage): void;
  onMessage(cb: (msg: SignalingMessage) => void): () => void;
  onClose(cb: (reason?: string) => void): () => void;
  close(): void;
  isConnected(): boolean;
}

/**
 * 產生 6 位大寫防混淆房間碼（例：K7M9P2）
 */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

/**
 * 規範化使用者輸入的 6 位房間碼（去空白、轉大寫、過濾非字母數字）
 */
export function normalizeRoomCode(input: string): string {
  return (input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  const norm = normalizeRoomCode(code);
  return norm.length === ROOM_CODE_LENGTH;
}

/** The page a friend can open: this one on the web; the web edition for the desktop and Android apps, whose own address works only inside them */
function shareBase(): string {
  const here = typeof window !== 'undefined' ? window.location : null;
  const ownPage = here && /^https?:$/.test(here.protocol) && here.hostname !== 'appassets.androidplatform.net' && !isLoopbackServer(here.origin);
  return ownPage ? here.origin + here.pathname : getWebPortalUrl() || DEFAULT_WEB_PORTAL_URL;
}

/**
 * 產生 P2P 房間分享連結（僅帶 6 位房間碼與選用信令網址）
 */
export function buildP2PShareUrl(
  roomCode: string,
  signalingUrl?: string,
  baseOrigin?: string
): string {
  const norm = normalizeRoomCode(roomCode);
  const url = new URL(baseOrigin || shareBase());
  url.search = '';
  url.hash = '';
  url.searchParams.set('p2p', norm);
  if (signalingUrl && signalingUrl.trim()) {
    url.searchParams.set('sig', signalingUrl.trim());
  }
  return url.toString();
}

/**
 * 從 URL 查詢參數解析 P2P 房間分享連結
 */
export function parseP2PShareParams(search: string): {
  roomCode: string;
  signalingUrl?: string;
} | null {
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const rawCode = params.get('p2p');
    if (!rawCode) return null;
    const roomCode = normalizeRoomCode(rawCode);
    if (!isValidRoomCode(roomCode)) return null;
    const sig = params.get('sig')?.trim() || undefined;
    return { roomCode, ...(sig ? { signalingUrl: sig } : {}) };
  } catch {
    return null;
  }
}

/**
 * 將使用者輸入的信令伺服器網址轉換成對應房間的 WebSocket URL
 */
export function buildSignalingWebSocketUrl(
  baseUrl: string,
  roomCode: string,
  peerId: string,
  role: 'host' | 'guest',
  displayName: string
): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Signaling URL is required');
  }
  let wsBase = trimmed;
  if (/^https:\/\//i.test(wsBase)) {
    wsBase = 'wss://' + wsBase.slice('https://'.length);
  } else if (/^http:\/\//i.test(wsBase)) {
    wsBase = 'ws://' + wsBase.slice('http://'.length);
  } else if (!/^wss?:\/\//i.test(wsBase)) {
    wsBase = `wss://${wsBase}`;
  }
  const url = new URL(`${wsBase}/room/${encodeURIComponent(normalizeRoomCode(roomCode))}`);
  url.searchParams.set('peerId', peerId);
  url.searchParams.set('role', role);
  url.searchParams.set('name', displayName.slice(0, 32));
  return url.toString();
}

export interface SignalingProbeResult {
  ok: boolean;
  latencyMs: number;
  status?: number;
  error?: string;
}

/**
 * 將信令伺服器網址轉換為 HTTP(S) /health 探測網址
 */
export function buildSignalingHealthUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Signaling URL is required');
  }
  let httpBase = trimmed;
  if (/^wss:\/\//i.test(httpBase)) {
    httpBase = 'https://' + httpBase.slice('wss://'.length);
  } else if (/^ws:\/\//i.test(httpBase)) {
    httpBase = 'http://' + httpBase.slice('ws://'.length);
  } else if (!/^https?:\/\//i.test(httpBase)) {
    httpBase = `https://${httpBase}`;
  }
  return `${httpBase}/health`;
}

/**
 * 測試輕量信令伺服器是否可達（供行動網路／跨區直連事前診斷）
 */
export async function probeSignalingServer(
  baseUrl: string,
  timeoutMs = 5_000,
  fetchImpl: typeof fetch = fetch
): Promise<SignalingProbeResult> {
  const started = Date.now();
  let healthUrl: string;
  try {
    healthUrl = buildSignalingHealthUrl(baseUrl);
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      error: err instanceof Error ? err.message : 'Invalid URL',
    };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(healthUrl, {
      method: 'GET',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - started);
    if (res.ok) {
      return { ok: true, latencyMs, status: res.status };
    }
    return { ok: false, latencyMs, status: res.status, error: `HTTP ${res.status}` };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      latencyMs,
      error: isAbort ? 'Timeout' : (err instanceof Error ? err.message : 'Network error'),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Three missed 25 s heartbeats */
const SIGNALING_SILENCE_MS = 80_000;

/**
 * Why joining or opening a room by code failed. A browser reports "nobody has this code" and "the service cannot be
 * reached" the same way, so the health address of the service is asked before saying which one it is.
 */
export async function isRoomMissing(
  signalingUrl: string,
  role: 'host' | 'guest',
  error: unknown,
  probe: typeof probeSignalingServer = probeSignalingServer
): Promise<boolean> {
  const message = error instanceof Error ? error.message : '';
  if (/room (not found|is full)/i.test(message)) return true;
  if (role !== 'guest' || /timeout/i.test(message)) return false;
  return (await probe(signalingUrl, 5_000)).ok;
}

/**
 * 免費輕量信令 WebSocket 實作（搭配 Cloudflare Worker Durable Object 或任意相容 WS 信令服務）
 */
export class WebSocketSignalingTransport implements P2PSignalingTransport {
  private ws: WebSocket | null = null;
  private messageListeners = new Set<(msg: SignalingMessage) => void>();
  private closeListeners = new Set<(reason?: string) => void>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connected = false;
  private lastHeard = 0;

  constructor(private readonly signalingUrl: string, private readonly connectTimeoutMs = 10_000) {}

  public connect(params: {
    roomCode: string;
    peerId: string;
    role: 'host' | 'guest';
    displayName: string;
  }): Promise<void> {
    return new Promise((resolve, reject) => {
      let wsUrl: string;
      try {
        wsUrl = buildSignalingWebSocketUrl(
          this.signalingUrl,
          params.roomCode,
          params.peerId,
          params.role,
          params.displayName
        );
      } catch (err) {
        reject(err);
        return;
      }

      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error('Signaling server connection timeout'));
      }, this.connectTimeoutMs);

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = true;
        this.lastHeard = Date.now();
        this.send({
          type: 'register',
          roomCode: normalizeRoomCode(params.roomCode),
          peerId: params.peerId,
          role: params.role,
          displayName: params.displayName,
        });
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          // A phone that slept can hold a socket that is long gone without ever hearing about it
          if (Date.now() - this.lastHeard > SIGNALING_SILENCE_MS) ws.close();
          else if (this.ws?.readyState === WebSocket.OPEN) {
            this.send({ type: 'ping' });
          }
        }, 25_000);
        resolve();
      };

      ws.onmessage = (event) => {
        this.lastHeard = Date.now();
        try {
          const text = typeof event.data === 'string' ? event.data : '';
          if (!text || text.length > MAX_SIGNAL_TEXT_BYTES) return;
          const msg = JSON.parse(text) as SignalingMessage;
          if (msg.type === 'pong') return;
          for (const cb of this.messageListeners) cb(msg);
        } catch {
          // ignore malformed signaling packet
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Failed to connect to signaling server'));
        }
      };

      ws.onclose = (ev) => {
        if (this.ws !== ws && settled) return; // an earlier socket, already replaced
        this.connected = false;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(ev.reason || 'Signaling socket closed'));
          return;
        }
        for (const cb of this.closeListeners) cb(ev.reason || 'closed');
      };
    });
  }

  public send(msg: SignalingMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(msg);
    // 嚴格確保零畫布流量：信令層禁止發送大於 32 KB 的封包
    if (text.length > MAX_SIGNAL_TEXT_BYTES) {
      throw new Error(`Signaling payload exceeded ${MAX_SIGNAL_TEXT_BYTES} bytes`);
    }
    this.ws.send(text);
  }

  public onMessage(cb: (msg: SignalingMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  public onClose(cb: (reason?: string) => void): () => void {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  public close(): void {
    this.connected = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  public isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }
}

/**
 * 輕量記憶體內信令匯流排（用於單元測試與同程序雙實例驗證，不需任何網路）
 */
export class InMemorySignalingHub {
  private rooms = new Map<
    string,
    Map<string, { role: 'host' | 'guest'; displayName: string; deliver: (msg: SignalingMessage) => void }>
  >();

  public createTransport(maxPeers = 6): P2PSignalingTransport {
    const hub = this;
    let joinedRoom: string | null = null;
    let joinedPeerId: string | null = null;
    let connected = false;
    const msgListeners = new Set<(msg: SignalingMessage) => void>();
    const closeListeners = new Set<(reason?: string) => void>();

    const deliver = (msg: SignalingMessage) => {
      for (const cb of msgListeners) cb(msg);
    };

    return {
      async connect(params) {
        const roomCode = normalizeRoomCode(params.roomCode);
        let room = hub.rooms.get(roomCode);
        if (params.role === 'host') {
          if (!room) {
            room = new Map();
            hub.rooms.set(roomCode, room);
          }
        } else if (!room || room.size === 0) {
          deliver({ type: 'room_error', code: 'ROOM_NOT_FOUND', message: 'Room not found' });
          throw new Error('Room not found');
        }
        if (room.size >= maxPeers) {
          deliver({ type: 'room_error', code: 'ROOM_FULL', message: 'Room is full' });
          throw new Error('Room is full');
        }
        joinedRoom = roomCode;
        joinedPeerId = params.peerId;
        connected = true;

        // 通知既有成員有新成員加入，也告知新成員既有房主資訊
        for (const [existingId, info] of room) {
          info.deliver({
            type: 'peer_joined',
            roomCode,
            peerId: params.peerId,
            role: params.role,
            displayName: params.displayName,
          });
          deliver({
            type: 'peer_joined',
            roomCode,
            peerId: existingId,
            role: info.role,
            displayName: info.displayName,
          });
        }
        room.set(params.peerId, { role: params.role, displayName: params.displayName, deliver });
      },
      send(msg) {
        if (!connected || !joinedRoom) return;
        const text = JSON.stringify(msg);
        if (text.length > MAX_SIGNAL_TEXT_BYTES) {
          throw new Error(`Signaling payload exceeded ${MAX_SIGNAL_TEXT_BYTES} bytes`);
        }
        const room = hub.rooms.get(joinedRoom);
        if (!room) return;
        if (msg.type === 'signal') {
          const target = room.get(msg.toPeerId);
          target?.deliver(msg);
        }
      },
      onMessage(cb) {
        msgListeners.add(cb);
        return () => msgListeners.delete(cb);
      },
      onClose(cb) {
        closeListeners.add(cb);
        return () => closeListeners.delete(cb);
      },
      close() {
        if (!connected) return;
        connected = false;
        if (joinedRoom && joinedPeerId) {
          const room = hub.rooms.get(joinedRoom);
          if (room) {
            room.delete(joinedPeerId);
            for (const info of room.values()) {
              info.deliver({ type: 'peer_left', roomCode: joinedRoom, peerId: joinedPeerId });
            }
            if (room.size === 0) hub.rooms.delete(joinedRoom);
          }
        }
        for (const cb of closeListeners) cb('closed');
      },
      isConnected() {
        return connected;
      },
    };
  }
}
