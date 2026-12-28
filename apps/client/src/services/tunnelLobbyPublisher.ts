import type { CanvasModel } from '@atelier/shared';
import { getEffectiveSignalingUrl } from '../engine/p2p/p2pSettings';
import { announceTunnelPublicRoom, withdrawTunnelPublicRoom } from '../engine/p2p/p2pSignalingClient';

interface PublishParams {
  signalingUrl?: string;
  serverUrl: string;
  fromBuiltInTunnel?: boolean;
  canvas: CanvasModel;
  hostName: string;
  onlineCount: number;
}

interface Listing extends Required<PublishParams> {
  hostPeerId: string;
  expiresAt: number;
  timer?: ReturnType<typeof setInterval>;
}

class TunnelLobbyPublisher {
  private rooms = new Map<string, Listing>();
  private pending = new Map<string, Promise<boolean>>();
  private listeners = new Set<() => void>();
  private snapshot: { publishedCanvasIds: string[]; lastError: string | null } = {
    publishedCanvasIds: [], lastError: null,
  };

  getSnapshot = () => this.snapshot;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  };

  isPublished(canvasId: string): boolean {
    return (this.rooms.get(canvasId)?.expiresAt ?? 0) > Date.now();
  }

  getPublishedUrl(canvasId: string): string | null {
    const room = this.rooms.get(canvasId);
    return room && room.expiresAt > Date.now() ? room.serverUrl : null;
  }

  private emit(lastError: string | null): void {
    const publishedCanvasIds = [...this.rooms.keys()].filter(id => this.isPublished(id));
    this.snapshot = { publishedCanvasIds, lastError };
    for (const cb of this.listeners) cb();
  }

  // Serialize writes per canvas so a late heartbeat cannot undo a withdrawal.
  private enqueue(id: string, send: () => Promise<boolean>): Promise<boolean> {
    const previous = this.pending.get(id);
    const job = (previous ? previous.then(send, send) : send()).catch(() => false);
    this.pending.set(id, job);
    void job.then(() => {
      if (this.pending.get(id) === job) this.pending.delete(id);
    });
    return job;
  }

  private renew(id: string, room: Listing): Promise<boolean> {
    const request: Promise<boolean> = this.enqueue(id, async () => {
      if (this.rooms.get(id) !== room) return false;
      const { canvas, serverUrl, hostPeerId, hostName, onlineCount } = room;
      const ok = await announceTunnelPublicRoom(room.signalingUrl, {
        mode: 'tunnel', canvasId: id, serverUrl, hostPeerId, hostName, onlineCount,
        title: canvas.title, tags: canvas.tags ?? [], width: canvas.width, height: canvas.height,
        maxMembers: canvas.maxMembers ?? 32, defaultGuestRole: canvas.defaultGuestRole ?? 'editor',
        hasPassword: Boolean(canvas.hasPassword ?? canvas.roomPassHash), requireApproval: Boolean(canvas.requireApproval),
      });
      if (this.rooms.get(id) !== room) return false;
      if (ok) {
        room.expiresAt = Date.now() + 90_000;
        room.timer ??= setInterval(() => void this.renew(id, room), 45_000);
      } else if (room.timer === undefined && this.pending.get(id) === request) {
        this.rooms.delete(id);
      }
      this.emit(ok ? null : '公開大廳刊登失敗');
      return ok;
    });
    return request;
  }

  publishRoom(params: PublishParams): Promise<boolean> {
    const id = params.canvas.id;
    const signalingUrl = getEffectiveSignalingUrl(params.signalingUrl);
    const fromBuiltInTunnel = params.fromBuiltInTunnel ?? false;
    const current = this.rooms.get(id);
    if (current?.signalingUrl === signalingUrl && current.serverUrl === params.serverUrl) {
      Object.assign(current, params, { signalingUrl, fromBuiltInTunnel });
      return this.renew(id, current);
    }
    if (current) void this.unpublishRoom(id);
    const hostPeerId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const room = { ...params, signalingUrl, fromBuiltInTunnel, hostPeerId, expiresAt: 0 };
    this.rooms.set(id, room);
    return this.renew(id, room);
  }

  updateRoomMeta(id: string, patch: Partial<Pick<PublishParams, 'canvas' | 'onlineCount' | 'serverUrl'>>): void {
    const room = this.rooms.get(id);
    if (!room || (patch.canvas && patch.canvas.id !== id)) return;
    if (patch.canvas) room.canvas = patch.canvas;
    if (patch.onlineCount !== undefined) room.onlineCount = patch.onlineCount;
    if (patch.serverUrl !== undefined) room.serverUrl = patch.serverUrl;
    void this.renew(id, room);
  }

  async unpublishRoom(id: string): Promise<void> {
    const room = this.rooms.get(id);
    if (!room) return;
    clearInterval(room.timer);
    this.rooms.delete(id);
    const job = this.enqueue(id, () => withdrawTunnelPublicRoom(room.signalingUrl, id, room.hostPeerId));
    this.emit(null);
    if (!await job) this.emit('公開大廳撤回失敗');
  }

  async unpublishBuiltInTunnelRooms(): Promise<void> {
    await Promise.all([...this.rooms]
      .filter(([, room]) => room.fromBuiltInTunnel === true)
      .map(([id]) => this.unpublishRoom(id)));
  }

  async unpublishAll(): Promise<void> {
    await Promise.all([...this.rooms.keys()].map(id => this.unpublishRoom(id)));
  }
}

export const tunnelLobbyPublisher = new TunnelLobbyPublisher();
if (typeof window !== 'undefined') {
  const desktop = (window as Window & {
    atelierDesktop?: { server?: { onTunnelStatus?: (cb: (url: string | null) => void) => () => void } };
  }).atelierDesktop;
  desktop?.server?.onTunnelStatus?.(url => {
    if (!url) void tunnelLobbyPublisher.unpublishBuiltInTunnelRooms();
  });
  window.addEventListener('beforeunload', () => void tunnelLobbyPublisher.unpublishAll());
  window.addEventListener('offline', () => void tunnelLobbyPublisher.unpublishAll());
}
