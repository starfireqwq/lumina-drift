export interface LanSignalingRoomMeta {
  roomCode: string;
  title: string;
  hostName: string;
  onlineCount?: number;
  maxMembers?: number;
  hasPassword?: boolean;
}

export interface LanSignalingStatus {
  running: boolean;
  port: number;
  urls: string[];
  primaryUrl: string | null;
  room: LanSignalingRoomMeta | null;
}

export interface LanDiscoveredRoom extends Required<LanSignalingRoomMeta> {
  signalingUrl: string;
  discoveredAt: number;
  source: 'udp' | 'mdns';
}

interface LanBridge {
  start(meta: LanSignalingRoomMeta): Promise<LanSignalingStatus>;
  update(meta: Partial<LanSignalingRoomMeta>): Promise<LanSignalingStatus>;
  stop(): Promise<void>;
  getStatus(): Promise<LanSignalingStatus>;
  discover(timeoutMs?: number): Promise<LanDiscoveredRoom[]>;
}

function nativeBridge(): LanBridge | undefined {
  if (typeof window === 'undefined') return;
  const { atelierDesktop, atelierMobile } = window as unknown as {
    atelierDesktop?: { lanSignaling?: LanBridge };
    atelierMobile?: { lanSignaling?: LanBridge };
  };
  return atelierDesktop?.lanSignaling ?? atelierMobile?.lanSignaling;
}

export function canHostLanSignaling(): boolean {
  return typeof nativeBridge()?.start === 'function';
}

export function isLanSignalingUrl(url: string): boolean {
  try {
    const { protocol, hostname, username, password } = new URL(url);
    if ((protocol !== 'http:' && protocol !== 'ws:') || username || password) return false;
    const host = hostname.replace(/\.$/, '');
    if (/^([a-z0-9-]+\.)+local$/i.test(host)) return true;
    // URL normalizes IPv4 literals and rejects out-of-range octets.
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const [a, b] = host.split('.').map(Number);
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  } catch {
    return false;
  }
}

export async function startLanSignaling(meta: LanSignalingRoomMeta) {
  const bridge = nativeBridge();
  if (!bridge) throw new Error('LAN signaling unavailable');
  return bridge.start(meta);
}

export async function updateLanSignaling(meta: Partial<LanSignalingRoomMeta>) {
  try { return await nativeBridge()?.update(meta) ?? null; } catch { return null; }
}

export async function stopLanSignaling(): Promise<void> {
  try { await nativeBridge()?.stop(); } catch { /* Safe during native teardown. */ }
}

export async function getLanSignalingStatus() {
  try { return await nativeBridge()?.getStatus() ?? null; } catch { return null; }
}

export async function discoverLanRooms(timeoutMs?: number): Promise<LanDiscoveredRoom[]> {
  try {
    const rooms = await nativeBridge()?.discover(timeoutMs);
    return rooms?.filter(room => isLanSignalingUrl(room.signalingUrl)) ?? [];
  } catch {
    return [];
  }
}
