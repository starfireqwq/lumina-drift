import {
  AddCanvasMemberDto,
  AssignableCanvasRole,
  AuthErrorCode,
  AuthResponse,
  CanvasDetailResponse,
  CanvasMemberModel,
  CanvasMembersResponse,
  CanvasModel,
  PublicRoomSummary,
  RoomKnockRequest,
  CanvasUnit,
  CreateCanvasDto,
  CreateLayerDto,
  decodePacket,
  ensureNetworkTile,
  FolderAccessRequest,
  JoinCanvasDto,
  LayerModel,
  LoginDto,
  RegisterDto,
  TileData,
  UpdateCanvasDto,
  UpdateCanvasMemberRoleResponse,
  UpdateLayerDto,
  UserPayload,
  VectorStroke,
  clampDpi,
  CanvasCut, type InfiniteExportFrame,
} from '@atelier/shared';
import { OfflineSessionStore } from './offlineStore';
import { isLoopbackServer, parseServerLink, resolveServerTargetOrigin } from '../utils/serverLinks';
import { apiErrorCode, apiErrorMessage } from '../utils/apiErrors';
import { currentTranslations } from '../locales';

/** A failed API call: `message` is already translated, `code` is the server's error code when it sent one. */
export type ApiRequestError = Error & { status?: number; code?: AuthErrorCode };

const API_BASE = '/api';

const UNIT_META_KEY = 'atelier_canvas_unit_meta';
type CanvasUnitMeta = { unit?: CanvasUnit; dpi?: number };
const readUnitMetaMap = (): Record<string, CanvasUnitMeta> => {
  try {
    return typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem(UNIT_META_KEY) || '{}') : {};
  } catch {
    return {};
  }
};
const saveUnitMeta = (canvasId: string, meta: CanvasUnitMeta) => {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = readUnitMetaMap();
    all[canvasId] = { ...(all[canvasId] || {}), ...meta };
    localStorage.setItem(UNIT_META_KEY, JSON.stringify(all));
  } catch {}
};
const applyUnitMeta = (canvas: CanvasModel): CanvasModel => {
  const m = readUnitMetaMap()[canvas.id];
  if (!m) return canvas;
  return {
    ...canvas,
    ...(m.unit ? { unit: m.unit } : {}),
    ...(m.dpi ? { dpi: clampDpi(m.dpi) } : {}),
  };
};

export function getJwtRemainingMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const base64 = parts[1].replaceAll('-', '+').replaceAll('_', '/');
    const decoded = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
    const remaining = typeof payload?.exp === 'number' ? payload.exp * 1000 - Date.now() : NaN;
    return Number.isFinite(remaining) ? remaining : null;
  } catch {
    return null;
  }
}

/**
 * Solo mode answers at once. A command that makes many layers one after the other then never lets the screen
 * finish an update, and React gives up after 50 in a row. In a room the network makes that pause.
 */
async function shownInBetween<T>(work: T | Promise<T>): Promise<T> {
  const result = await work;
  await new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
  return result;
}

export class ApiService {
  private static serverUrl: string | undefined;
  private static roomPasswords = new Map<string, string>();
  private static canvasGroupIds = new Map<string, string>();
  private static groupPasswords = new Map<string, string>();
  private static refreshInFlight = new Map<string, Promise<AuthResponse>>();

  /** Remembers (or with null forgets) the password a user unlocked a room with, for its REST reads */
  static setRoomPassword(canvasId: string, password: string | null) {
    const groupId = this.canvasGroupIds.get(canvasId);
    const passwords = groupId ? this.groupPasswords : this.roomPasswords;
    const id = groupId || canvasId;
    if (password) passwords.set(id, password);
    else passwords.delete(id);
  }

  static getRoomPassword(canvasId: string): string | undefined {
    const groupId = this.canvasGroupIds.get(canvasId);
    return groupId ? this.groupPasswords.get(groupId) : this.roomPasswords.get(canvasId);
  }

  static async verifyCanvasPassword(canvasId: string, password: string): Promise<void> {
    await this.request(`/canvases/${encodeURIComponent(canvasId)}/layers`, {
      headers: { 'X-Room-Password': encodeURIComponent(password) },
    });
  }

  static setServerUrl(url: string) {
    let clean = resolveServerTargetOrigin(url) ?? '';
    if (typeof window !== 'undefined') {
      const isDesktop = this.isDesktopEnv();
      const previous = this.getServerOrigin();
      this.getToken(previous); // Assign the legacy credential to its original server before changing URLs.
      if (!isDesktop && !(window as any).atelierMobile?.isAndroid) {
        // In browser web client: if set to current origin or invalid localhost on remote host, use relative path
        if (
          clean === window.location.origin ||
          (isLoopbackServer(clean) && !isLoopbackServer(window.location.origin)) ||
          (window.location.protocol === 'https:' && clean.startsWith('http:'))
        ) {
          clean = '';
        }
      }

      if (clean) {
        localStorage.setItem('atelier_server_url', clean);
      } else {
        localStorage.removeItem('atelier_server_url');
      }
      this.serverUrl = clean;
      if (previous !== this.getServerOrigin()) {
        this.roomPasswords.clear();
        this.groupPasswords.clear();
        this.canvasGroupIds.clear();
        window.dispatchEvent(new Event('atelier:server-changed'));
      }
    }
    this.serverUrl = clean;
  }

  static isDesktopEnv(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).atelierDesktop?.isElectron);
  }

  static isLocalDesktopServer(): boolean {
    if (!this.isDesktopEnv()) return false;
    const url = this.getServerUrl();
    return !url || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
  }

  static getServerUrl(): string {
    if (typeof window === 'undefined') return '';
    if (this.serverUrl !== undefined) return this.serverUrl;
    const isDesktop = Boolean((window as any).atelierDesktop || (window as any).atelierMobile?.isAndroid);
    const raw = localStorage.getItem('atelier_server_url') || '';
    const stored = parseServerLink(raw)?.origin ?? '';
    if (!isDesktop) {
      // Discard invalid localhost/mixed-content URLs on remote client devices (phones, tablets, cloudflare)
      if (
        stored &&
        isLoopbackServer(stored) && !isLoopbackServer(window.location.origin)
      ) {
        localStorage.removeItem('atelier_server_url');
        this.serverUrl = '';
        return '';
      }
      if (stored && window.location.protocol === 'https:' && stored.startsWith('http:')) {
        localStorage.removeItem('atelier_server_url');
        this.serverUrl = '';
        return '';
      }
      if (stored === window.location.origin) return (this.serverUrl = '');
    }
    return (this.serverUrl = stored);
  }

  static getServerOrigin(base = this.getServerUrl()): string {
    if (base) return base;
    return this.isDesktopEnv() ? 'http://127.0.0.1:3000' : window.location.origin;
  }

  static setToken(token: string | null, origin = this.getServerOrigin()) {
    const key = `atelier_token:${origin}`;
    if (token) localStorage.setItem(key, token);
    else localStorage.removeItem(key);
  }

  static getToken(origin = this.getServerOrigin()): string | null {
    const scoped = localStorage.getItem(`atelier_token:${origin}`);
    const legacy = origin === this.getServerOrigin() ? localStorage.getItem('atelier_token') : null;
    if (legacy) {
      if (!scoped) this.setToken(legacy, origin);
      localStorage.removeItem('atelier_token');
    }
    return scoped ?? legacy;
  }

  static async checkServerHealth(
    targetUrl?: string
  ): Promise<{ ok: boolean; status?: string; version?: string; error?: string }> {
    try {
      const base = targetUrl !== undefined ? targetUrl.trim().replace(/\/+$/, '') : this.getServerUrl();
      const url = base ? `${base}/health` : '/health';
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const res = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const data = await res.json().catch(() => ({}));
      return { ok: true, status: data.status, version: data.version };
    } catch (err: any) {
      return { ok: false, error: err.message || '連線逾時或無法抵達伺服器' };
    }
  }

  static async getServerNetwork(
    targetUrl?: string
  ): Promise<{ addresses: Array<{ name: string; address: string; type: 'lan' | 'tailscale' | 'local' }> }> {
    const base = targetUrl !== undefined ? targetUrl.trim().replace(/\/+$/, '') : this.getServerUrl();
    const url = base ? `${base}/api/server/network` : '/api/server/network';
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error('無法取得伺服器網路介面');
    return await res.json();
  }

  private static async rawRequest(
    endpoint: string,
    options: RequestInit = {},
    base = this.getServerUrl()
  ): Promise<Response> {
    const origin = this.getServerOrigin(base);
    const isPublicAuth = ['/auth/login', '/auth/register', '/auth/guest'].includes(endpoint);
    const isRefresh = endpoint === '/auth/refresh';
    const token = isPublicAuth ? null : this.getToken(origin);
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };

    // Only attach Content-Type: application/json if there is an actual request body
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
      if (!isRefresh && !this.refreshInFlight.has(origin)) {
        const remainingMs = getJwtRemainingMs(token);
        if (remainingMs !== null && remainingMs > 0 && remainingMs < 7 * 24 * 60 * 60 * 1000) {
          void this.refreshToken(base).catch(() => {});
        }
      }
    }
    // Password rooms: guests (no membership) prove access to /layers, /snapshot, /ops with it
    const roomId = /^\/canvases\/([^/?]+)/.exec(endpoint)?.[1];
    const roomPassword = roomId && this.getRoomPassword(roomId);
    if (roomPassword && !headers['X-Room-Password']) headers['X-Room-Password'] = encodeURIComponent(roomPassword);

    const fullUrl = base ? `${base}${API_BASE}${endpoint}` : `${API_BASE}${endpoint}`;

    const res = await fetch(fullUrl, {
      ...options,
      headers,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && !isRefresh && token && this.getToken(origin) === token) {
        this.setToken(null, origin);
        if (origin === this.getServerOrigin()) window.dispatchEvent(new Event('atelier:auth-expired'));
      }
      const err = new Error(apiErrorMessage(currentTranslations().server, res.status, data)) as ApiRequestError;
      err.status = res.status;
      err.code = apiErrorCode(data);
      throw err;
    }
    return res;
  }

  private static async request<T>(endpoint: string, options: RequestInit = {}, base = this.getServerUrl()): Promise<T> {
    const res = await this.rawRequest(endpoint, options, base);
    if (res.status === 204) return {} as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new Error(currentTranslations().server.apiBadResponse);
    }
  }

  // Layer attachments (binary data a layer refers to by its SHA-256)
  static async listLayerAttachments(canvasId: string): Promise<string[]> {
    return (await this.request<{ hashes: string[] }>(`/canvases/${canvasId}/attachments`)).hashes;
  }

  static async getLayerAttachment(canvasId: string, hash: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.rawRequest(`/canvases/${canvasId}/attachments/${hash}`)).arrayBuffer());
  }

  static async putLayerAttachment(canvasId: string, hash: string, bytes: Uint8Array): Promise<void> {
    await this.rawRequest(`/canvases/${canvasId}/attachments/${hash}`, {
      method: 'PUT', body: bytes as BodyInit, headers: { 'Content-Type': 'application/octet-stream' },
    });
  }

  // Auth
  static async login(dto: LoginDto): Promise<AuthResponse> {
    const base = this.getServerUrl();
    const previousToken = this.getToken(this.getServerOrigin(base));
    const res = await this.request<AuthResponse>('/auth/login', {
      method: 'POST',
      headers: previousToken ? { Authorization: `Bearer ${previousToken}` } : undefined,
      body: JSON.stringify(dto),
    }, base);
    this.setToken(res.token, this.getServerOrigin(base));
    return res;
  }

  static async register(dto: RegisterDto): Promise<AuthResponse> {
    const base = this.getServerUrl();
    const previousToken = this.getToken(this.getServerOrigin(base));
    const res = await this.request<AuthResponse>('/auth/register', {
      method: 'POST',
      headers: previousToken ? { Authorization: `Bearer ${previousToken}` } : undefined,
      body: JSON.stringify(dto),
    }, base);
    this.setToken(res.token, this.getServerOrigin(base));
    return res;
  }

  static async getMe(): Promise<{ user: UserPayload }> {
    return this.request<{ user: UserPayload }>('/auth/me');
  }

  static refreshToken(base = this.getServerUrl()): Promise<AuthResponse> {
    const origin = this.getServerOrigin(base);
    const inFlight = this.refreshInFlight.get(origin);
    if (inFlight) return inFlight;

    const previousToken = this.getToken(origin);
    const refresh = this.request<AuthResponse>('/auth/refresh', { method: 'POST' }, base).then((updated) => {
      if (typeof updated?.token !== 'string' || !updated.token || !updated.user?.id) {
        throw new Error(currentTranslations().server.apiBadResponse);
      }
      if (previousToken && this.getToken(origin) === previousToken) {
        this.setToken(updated.token, origin);
        if (origin === this.getServerOrigin()) {
          window.dispatchEvent(new CustomEvent('atelier:auth-updated', { detail: updated }));
        }
      }
      return updated;
    }).finally(() => this.refreshInFlight.delete(origin));
    this.refreshInFlight.set(origin, refresh);
    return refresh;
  }

  static async updateProfile(dto: { displayName?: string; avatarUrl?: string | null }): Promise<AuthResponse> {
    const base = this.getServerUrl();
    const origin = this.getServerOrigin(base);
    const previousToken = this.getToken(origin);
    const res = await this.request<AuthResponse>('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(dto),
    }, base);
    if (this.getToken(origin) === previousToken) this.setToken(res.token, origin);
    return res;
  }

  // Canvases
  static listFolderAccess(canvasId: string) {
    return this.request<{ requests: FolderAccessRequest[] }>(`/canvases/${canvasId}/folder-access`);
  }

  static requestFolderAccess(canvasId: string, folderId: string) {
    return this.request<{ requests: FolderAccessRequest[] }>(`/canvases/${canvasId}/layers/${folderId}/folder-access`, { method: 'POST' });
  }

  static resolveFolderAccess(canvasId: string, folderId: string, requesterId: string, approved: boolean) {
    return this.request<{ requests: FolderAccessRequest[] }>(`/canvases/${canvasId}/layers/${folderId}/folder-access/${requesterId}`, {
      method: 'PATCH', body: JSON.stringify({ approved }),
    });
  }

  static async listCanvases(): Promise<CanvasModel[]> {
    if (OfflineSessionStore.isOfflineMode()) {
      return OfflineSessionStore.listCanvases();
    }
    const origin = this.getServerOrigin();
    const res = await this.request<{ canvases: CanvasModel[] }>('/canvases');
    if (origin === this.getServerOrigin()) {
      this.canvasGroupIds = new Map(res.canvases.flatMap((canvas) => canvas.group ? [[canvas.id, canvas.group.id] as const] : []));
    }
    return res.canvases.map(applyUnitMeta);
  }

  static async getPublicRooms(filters: {
    query?: string; tag?: string; availableOnly?: boolean; noPasswordOnly?: boolean;
  } = {}, baseUrlOverride?: string): Promise<PublicRoomSummary[]> {
    const base = baseUrlOverride?.trim().replace(/\/+$/, '');
    if (!base && OfflineSessionStore.isOfflineMode()) return [];
    const params = new URLSearchParams();
    if (filters.query) params.set('q', filters.query);
    if (filters.tag) params.set('tag', filters.tag);
    if (filters.availableOnly) params.set('availableOnly', 'true');
    if (filters.noPasswordOnly) params.set('noPasswordOnly', 'true');
    const query = params.toString();
    const endpoint = '/rooms/public' + (query ? '?' + query : '');
    if (base) {
      const response = await fetch(base + API_BASE + endpoint);
      if (!response.ok) throw new Error(currentTranslations().server.apiBadResponse);
      const data = await response.json();
      return data.rooms ?? [];
    }
    const data = await this.request<{ rooms?: PublicRoomSummary[] }>(endpoint);
    return data.rooms ?? [];
  }

  private static governancePath(canvasId: string): string {
    if (OfflineSessionStore.isOfflineMode() || OfflineSessionStore.isOfflineCanvas(canvasId)) {
      throw new Error('單機模式不支援房間成員管理');
    }
    return `/canvases/${encodeURIComponent(canvasId)}`;
  }

  // The ban endpoints return only the updated list. Read the canvas for the full model.
  private static async changeBan(path: string, suffix: string, options: RequestInit): Promise<CanvasModel> {
    const base = this.getServerUrl();
    const result = await this.request<Pick<CanvasModel, 'bannedUsers'>>(path + suffix, options, base);
    const { canvas } = await this.request<CanvasDetailResponse>(path, {}, base);
    return { ...canvas, bannedUsers: result.bannedUsers };
  }

  static async banCanvasMember(canvasId: string, userId: string, displayName?: string): Promise<CanvasModel> {
    return this.changeBan(this.governancePath(canvasId), '/ban', {
      method: 'POST', body: JSON.stringify({ userId, displayName }),
    });
  }

  static async unbanCanvasMember(canvasId: string, userId: string): Promise<CanvasModel> {
    return this.changeBan(this.governancePath(canvasId), `/ban/${encodeURIComponent(userId)}`, { method: 'DELETE' });
  }

  static async purgeCanvasMemberLayers(canvasId: string, userId: string): Promise<string[]> {
    const path = `${this.governancePath(canvasId)}/members/${encodeURIComponent(userId)}/purge-layers`;
    const data = await this.request<{ deletedLayerIds: string[] }>(path, { method: 'POST' });
    return data.deletedLayerIds;
  }

  static async getCanvasKnocks(canvasId: string): Promise<RoomKnockRequest[]> {
    if (OfflineSessionStore.isOfflineMode() || OfflineSessionStore.isOfflineCanvas(canvasId)) return [];
    const data = await this.request<{ knocks: RoomKnockRequest[] }>(`${this.governancePath(canvasId)}/knocks`);
    return data.knocks;
  }

  static async resolveCanvasKnock(canvasId: string, userId: string, approve: boolean): Promise<{ resolved: boolean }> {
    return this.request(`${this.governancePath(canvasId)}/knocks/${encodeURIComponent(userId)}/resolve`, {
      method: 'POST', body: JSON.stringify({ approve }),
    });
  }

  static async createCanvas(dto: CreateCanvasDto): Promise<{ canvas: CanvasModel; layers: LayerModel[] }> {
    if (OfflineSessionStore.isOfflineMode()) {
      return OfflineSessionStore.createCanvas(dto);
    }
    const base = this.getServerUrl();
    const origin = this.getServerOrigin(base);
    if (!this.getToken(origin)) {
      const displayName =
        (typeof window !== 'undefined' && localStorage.getItem('atelier_guest_name')) || '房主畫師';
      const guestRes = await this.request<AuthResponse>('/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ displayName }),
      }, base);
      this.setToken(guestRes.token, origin);
    }
    const grouped = Boolean(dto.groupId || dto.newGroupTitle);
    const res = await this.request<{
      canvas: CanvasModel;
      layers: LayerModel[];
      token?: string;
      user?: UserPayload;
    }>(grouped ? '/canvases/grouped' : '/canvases', {
      method: 'POST',
      body: JSON.stringify(dto),
    }, base);
    if (res.canvas?.group && origin === this.getServerOrigin()) this.canvasGroupIds.set(res.canvas.id, res.canvas.group.id);
    if (res.canvas && (dto.unit || dto.dpi)) {
      saveUnitMeta(res.canvas.id, { unit: dto.unit, dpi: dto.dpi });
      res.canvas = applyUnitMeta(res.canvas);
    }
    if (res.token && res.user) {
      this.setToken(res.token, origin);
      if (origin === this.getServerOrigin() && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('atelier:auth-updated', { detail: { token: res.token, user: res.user } })
        );
      }
    }
    return res;
  }

  static async getCanvas(canvasId: string): Promise<CanvasDetailResponse> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.getCanvas(canvasId);
    }
    const res = await this.request<CanvasDetailResponse>(`/canvases/${canvasId}`);
    return { ...res, canvas: applyUnitMeta(res.canvas) };
  }

  static async joinCanvas(dto: JoinCanvasDto): Promise<CanvasDetailResponse> {
    if (dto.canvasId && OfflineSessionStore.isOfflineCanvas(dto.canvasId)) {
      return OfflineSessionStore.getCanvas(dto.canvasId);
    }
    return this.request<CanvasDetailResponse>('/canvases/join', {
      method: 'POST',
      body: JSON.stringify(dto),
    });
  }

  static async updateCanvas(canvasId: string, dto: UpdateCanvasDto): Promise<CanvasModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.updateCanvas(canvasId, dto);
    }
    const res = await this.request<{ canvas: CanvasModel }>(`/canvases/${canvasId}`, {
      method: 'PATCH',
      body: JSON.stringify(dto),
    });
    return res.canvas;
  }

  static async deleteCanvas(canvasId: string): Promise<void> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.deleteCanvas(canvasId);
    }
    await this.request(`/canvases/${canvasId}`, {
      method: 'DELETE',
    });
  }

  // A fixed-size cut cannot represent signed tiles. Keep the original tile references
  // (resize replaces them), then restore the entire sparse map in one persistence pass.
  static async captureInfiniteCanvas(canvasId: string) {
    const { bundle } = await OfflineSessionStore.getSnapshot(canvasId);
    const { canvas, layers } = await OfflineSessionStore.getCanvas(canvasId);
    const meta = new Map(layers.map(layer => [layer.id, layer.meta]));
    const parts = bundle.layers.map(({ layerId, tiles, vectorStrokes }) => ({
      layerId, tiles, meta: meta.get(layerId), vectors: [...(vectorStrokes ?? [])],
    }));
    // Register the original maps with the normal undo budget and layer-ID remapper.
    const cut: CanvasCut = {
      kept: { x0: 0, y0: 0, x1: 0, y1: 0 }, layers: parts,
      bytes: parts.reduce((sum, part) => sum + part.tiles.reduce((n, tile) => n + tile.data.length, 0), 0),
    };
    const restore = async (dx: number, dy: number, exportFrame: InfiniteExportFrame | null) => {
      // The store has no public operation for replacing maps or restoring a canvas mode.
      const record = OfflineSessionStore['records'].get(canvasId);
      if (!record) throw new Error(currentTranslations().infiniteCanvas.failed);
      const before = {
        width: record.canvas.width, height: record.canvas.height,
        drawnLayers: new Set(record.layers.filter(l => Object.keys(record.tilesByLayer[l.id] ?? {}).length).map(l => l.id)),
      };
      for (const part of parts) {
        const layer = record.layers.find(l => l.id === part.layerId);
        if (!layer) continue;
        layer.meta = part.meta;
        record.tilesByLayer[layer.id] = Object.fromEntries(part.tiles.map(tile => [`${tile.col}_${tile.row}`, tile]));
        record.vectorsByLayer[layer.id] = part.vectors.map(v => v.layerId && v.layerId !== layer.id ? { ...v, layerId: layer.id } : v);
      }
      record.canvas = { ...record.canvas, canvasMode: 'infinite', exportFrame, width: canvas.width, height: canvas.height,
        dpi: canvas.dpi, unit: canvas.unit, updatedAt: Date.now() };
      record.updatedAt = record.canvas.updatedAt;
      delete record.thumbnail;
      OfflineSessionStore['recordResizeOps'](record, before, dx, dy);
      OfflineSessionStore['dirtyFullRewrite'].add(canvasId);
      await OfflineSessionStore.persistRecordNow(canvasId);
      return { canvas: record.canvas, cut: null, cutId: undefined };
    };
    return { cut, restore };
  }

  static async resizeCanvas(
    canvasId: string,
    width: number,
    height: number,
    offsetX: number = 0,
    offsetY: number = 0,
    dpi?: number,
    unit?: CanvasUnit,
    /** Undo: what the resize before cut off comes back */
    restore?: { cut?: CanvasCut | null; cutId?: string; ids?: Record<string, string> },
    convertToFixed?: boolean,
  ): Promise<{ canvas: CanvasModel; cut?: CanvasCut | null; cutId?: string }> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.resizeCanvas(canvasId, width, height, offsetX, offsetY, dpi, unit, restore?.cut, convertToFixed);
    }
    // The server registers PATCH; POST answered "API endpoint not found"
    const res = await this.request<{ canvas: CanvasModel; cutId?: string }>(`/canvases/${canvasId}/resize`, {
      method: 'PATCH',
      body: JSON.stringify({ width, height, offsetX, offsetY, dpi, unit, ...(convertToFixed ? { convertToFixed: true } : {}), ...(restore?.cutId ? { restore: { cutId: restore.cutId, ids: restore.ids } } : {}) }),
    });
    if (dpi || unit) saveUnitMeta(canvasId, { ...(unit ? { unit } : {}), ...(dpi ? { dpi } : {}) });
    return { canvas: applyUnitMeta(res.canvas), cutId: res.cutId };
  }

  static async getCanvasMembers(canvasId: string): Promise<CanvasMembersResponse> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return { canvasId, ownerId: 'offline-local', members: [] };
    }
    return this.request<CanvasMembersResponse>(`/canvases/${canvasId}/members`);
  }

  static async updateCanvasMemberRole(
    canvasId: string,
    userId: string,
    role: AssignableCanvasRole
  ): Promise<CanvasMemberModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      throw new Error('單機模式不支援變更房間成員角色');
    }
    const res = await this.request<UpdateCanvasMemberRoleResponse>(
      `/canvases/${canvasId}/members/${encodeURIComponent(userId)}/role`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }
    );
    return res.member;
  }

  static async addCanvasMember(canvasId: string, dto: AddCanvasMemberDto): Promise<CanvasMemberModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      throw new Error('單機模式不支援白名單管理');
    }
    const res = await this.request<{ member: CanvasMemberModel }>(`/canvases/${canvasId}/members`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    return res.member;
  }

  static async removeCanvasMember(canvasId: string, userId: string): Promise<void> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      throw new Error('單機模式不支援白名單管理');
    }
    await this.request(`/canvases/${canvasId}/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }

  // Layers
  static getLastDrawnLayerId(canvasId: string, userId?: string | null, origin = this.getServerOrigin()): string | null {
    if (typeof window === 'undefined' || !canvasId || !userId) return null;
    return localStorage.getItem(`atelier_last_layer:${origin}:${canvasId}:${userId}`);
  }

  static setLastDrawnLayerId(canvasId: string, userId: string | null | undefined, layerId: string | null, origin = this.getServerOrigin()): void {
    if (typeof window === 'undefined' || !canvasId || !userId) return;
    const key = `atelier_last_layer:${origin}:${canvasId}:${userId}`;
    if (layerId) localStorage.setItem(key, layerId);
    else localStorage.removeItem(key);
  }

  static async listLayersWithHint(canvasId: string): Promise<{ layers: LayerModel[]; lastDrawnLayerId?: string | null }> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return { layers: await OfflineSessionStore.listLayers(canvasId), lastDrawnLayerId: null };
    }
    return this.request<{ layers: LayerModel[]; lastDrawnLayerId?: string | null }>(`/canvases/${canvasId}/layers`);
  }

  static async listLayers(canvasId: string): Promise<LayerModel[]> {
    const res = await this.listLayersWithHint(canvasId);
    return res.layers;
  }

  static async getLayers(canvasId: string): Promise<LayerModel[]> {
    return this.listLayers(canvasId);
  }

  static async createLayer(canvasId: string, dto: CreateLayerDto): Promise<LayerModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return shownInBetween(OfflineSessionStore.createLayer(canvasId, dto));
    }
    const res = await this.request<{ layer: LayerModel }>(`/canvases/${canvasId}/layers`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    return res.layer;
  }

  static async updateLayer(canvasId: string, layerId: string, dto: UpdateLayerDto): Promise<LayerModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return shownInBetween(OfflineSessionStore.updateLayer(canvasId, layerId, dto));
    }
    const res = await this.request<{ layer: LayerModel }>(`/canvases/${canvasId}/layers/${layerId}`, {
      method: 'PATCH',
      body: JSON.stringify(dto),
    });
    return res.layer;
  }

  /** Pixels written as one TILE_PATCH op (capsule restore into a canvas nobody has open) */
  static async writeLayerTiles(canvasId: string, layerId: string, tiles: TileData[], actionDesc?: string): Promise<number> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.writeLayerTiles(canvasId, layerId, tiles);
    }
    const b64 = (bytes: Uint8Array) => {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    };
    const body = { actionDesc, tiles: tiles.map((raw) => { const t = ensureNetworkTile(raw); return { col: t.col, row: t.row, width: t.width, height: t.height, compression: t.compression, data: b64(t.data as Uint8Array) }; }) };
    const res = await this.request<{ seq: number }>(`/canvases/${canvasId}/layers/${layerId}/tiles`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return res.seq;
  }

  static async writeLayerVectors(canvasId: string, layerId: string, vectorAdded: VectorStroke[]): Promise<void> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.writeLayerVectors(canvasId, layerId, vectorAdded);
    }
    await this.request(`/canvases/${canvasId}/layers/${layerId}/tiles`, {
      method: 'POST',
      body: JSON.stringify({ vectorAdded }),
    });
  }

  /** withContents: a group goes with everything inside it (what the server would not delete moves up out of it) */
  static async deleteLayer(canvasId: string, layerId: string, withContents = false): Promise<{ deletedIds?: string[]; liftedIds?: string[] }> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return shownInBetween(OfflineSessionStore.deleteLayer(canvasId, layerId, withContents));
    }
    return this.request<{ deletedIds?: string[]; liftedIds?: string[] }>(`/canvases/${canvasId}/layers/${layerId}${withContents ? '?contents=1' : ''}`, {
      method: 'DELETE',
    });
  }

  static async reorderLayers(canvasId: string, layerIds: string[]): Promise<LayerModel[]> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return shownInBetween(OfflineSessionStore.reorderLayers(canvasId, layerIds));
    }
    const res = await this.request<{ layers: LayerModel[] }>(`/canvases/${canvasId}/layers/reorder`, {
      method: 'POST',
      body: JSON.stringify({ layerIds }),
    });
    return res.layers;
  }

  static async releaseLayer(canvasId: string, layerId: string): Promise<LayerModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.updateLayer(canvasId, layerId, { isPublic: true });
    }
    const res = await this.request<{ layer: LayerModel }>(`/canvases/${canvasId}/layers/${layerId}/release`, {
      method: 'POST',
    });
    return res.layer;
  }

  static async claimLayer(canvasId: string, layerId: string): Promise<LayerModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.updateLayer(canvasId, layerId, { isPublic: false });
    }
    const res = await this.request<{ layer: LayerModel }>(`/canvases/${canvasId}/layers/${layerId}/claim`, {
      method: 'POST',
    });
    return res.layer;
  }

  static async transferLayer(canvasId: string, layerId: string, targetUserId: string): Promise<LayerModel> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.updateLayer(canvasId, layerId, {});
    }
    const res = await this.request<{ layer: LayerModel }>(`/canvases/${canvasId}/layers/${layerId}/transfer`, {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    });
    return res.layer;
  }

  // Ops & Snapshots (Replay & Export)
  static async getOpsSince(
    canvasId: string,
    sinceSeq: number = 0
  ): Promise<{ ops: any[]; latestSeq: number }> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.getOpsSince(canvasId, sinceSeq);
    }
    const allOps: any[] = [];
    let cursor = Math.max(0, Math.floor(sinceSeq));
    let latestSeq = cursor;
    while (true) {
      const res = await this.request<{
        ops: any[];
        latestSeq: number;
        hasMore?: boolean;
        nextSeq?: number;
      }>(`/canvases/${canvasId}/ops?sinceSeq=${cursor}&limit=250`);
      if (typeof res.latestSeq === 'number') latestSeq = res.latestSeq;
      const batch = Array.isArray(res.ops) ? res.ops : [];
      for (const op of batch) allOps.push(op);
      if (!res.hasMore || batch.length === 0 || typeof res.nextSeq !== 'number' || res.nextSeq <= cursor) {
        break;
      }
      cursor = res.nextSeq;
    }
    return { ops: allOps, latestSeq };
  }

  static async getTimeLapseOps(
    canvasId: string,
    options?: {
      onProgress?: (loaded: number, total: number) => void;
      signal?: AbortSignal;
    }
  ): Promise<{
    ops: any[];
    latestSeq: number;
    participants: Record<string, { userId: string; displayName: string; avatarUrl: string | null }>;
  }> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.getTimeLapseOps(canvasId);
    }
    const allOps: any[] = [];
    const participants: Record<string, { userId: string; displayName: string; avatarUrl: string | null }> = {};
    let cursor = 0;
    let latestSeq = 0;
    let expectedTotal = 0;

    while (true) {
      if (options?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const includeParticipants = cursor === 0 ? '&includeParticipants=1' : '';
      const res = await this.rawRequest(
        `/canvases/${canvasId}/ops?sinceSeq=${cursor}&limit=300&view=timelapse&format=msgpack${includeParticipants}`,
        { signal: options?.signal }
      );
      const contentType = res.headers.get('content-type') || '';
      const page = contentType.includes('msgpack')
        ? (decodePacket(new Uint8Array(await res.arrayBuffer())) as any)
        : await res.json();

      if (typeof page?.latestSeq === 'number') latestSeq = page.latestSeq;
      if (page?.participants && typeof page.participants === 'object') {
        Object.assign(participants, page.participants);
      }
      if (cursor === 0 && typeof page?.totalRemaining === 'number') {
        expectedTotal = page.totalRemaining;
      }
      const batch = Array.isArray(page?.ops) ? page.ops : [];
      for (const op of batch) allOps.push(op);
      if (expectedTotal < allOps.length) expectedTotal = allOps.length;
      options?.onProgress?.(allOps.length, expectedTotal);

      if (!page?.hasMore || batch.length === 0 || typeof page?.nextSeq !== 'number' || page.nextSeq <= cursor) {
        break;
      }
      cursor = page.nextSeq;
    }

    return { ops: allOps, latestSeq, participants };
  }

  static async getCanvasOps(
    canvasId: string,
    sinceSeq: number = 0
  ): Promise<{ ops: any[]; latestSeq: number }> {
    return this.getOpsSince(canvasId, sinceSeq);
  }

  static async getCanvasOpsSince(
    canvasId: string,
    sinceSeq: number = 0
  ): Promise<{ ops: any[]; latestSeq: number }> {
    return this.getOpsSince(canvasId, sinceSeq);
  }

  static async getSnapshot(canvasId: string): Promise<any> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      return OfflineSessionStore.getSnapshot(canvasId);
    }
    try {
      const res = await this.rawRequest(`/canvases/${canvasId}/snapshot?format=msgpack`, {
        headers: { Accept: 'application/x-msgpack, application/json' },
      });
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('msgpack')) {
        return decodePacket(new Uint8Array(await res.arrayBuffer())) as any;
      }
      return await res.json();
    } catch {
      return this.request<any>(`/canvases/${canvasId}/snapshot`);
    }
  }

  static async getSnapshotManifest(canvasId: string): Promise<any> {
    if (OfflineSessionStore.isOfflineCanvas(canvasId)) {
      const snap = await OfflineSessionStore.getSnapshot(canvasId);
      const layers = (snap?.bundle?.layers || []).map((l: any) => ({
        layerId: l.layerId,
        tileCount: l.tiles?.length ?? 0,
        vectorStrokes: l.vectorStrokes ?? [],
      }));
      return { snapshot: null, seq: snap?.bundle?.seq ?? 0, layers };
    }
    return this.request<any>(`/canvases/${canvasId}/snapshot/manifest`);
  }

  static async getSnapshotChunk(
    canvasId: string,
    opts: { layerId: string; offset: number; limit?: number },
  ): Promise<{ layerId: string; seq: number; offset: number; total: number; hasMore: boolean; tiles: TileData[] }> {
    const limit = opts.limit ?? 64;
    const qs = `layerId=${encodeURIComponent(opts.layerId)}&offset=${opts.offset}&limit=${limit}&format=msgpack`;
    const res = await this.rawRequest(`/canvases/${canvasId}/snapshot/chunk?${qs}`, {
      headers: { Accept: 'application/x-msgpack, application/json' },
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('msgpack')) {
      return decodePacket(new Uint8Array(await res.arrayBuffer())) as any;
    }
    return await res.json();
  }

  static async getCanvasSnapshot(canvasId: string): Promise<any> {
    return this.getSnapshot(canvasId);
  }

  // Admin Management Console
  static async listAdminUsers(): Promise<{
    users: Array<{
      id: string;
      username: string;
      displayName: string;
      serverRole: any;
      isActive: boolean;
      isTemporaryGuest: boolean;
      ownedCanvasCount: number;
      ownedLayerCount: number;
      opCount: number;
      isEmptyShell: boolean;
      createdAt: number;
      updatedAt: number;
    }>;
  }> {
    return this.request<{ users: any[] }>('/admin/users');
  }

  static async adminResetPassword(userId: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/admin/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
  }

  static async adminUpdateUserRole(userId: string, serverRole: string): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/admin/users/${userId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ serverRole }),
    });
  }

  static async adminToggleUserStatus(userId: string, isActive: boolean): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/admin/users/${userId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
  }

  static async adminDeleteUser(userId: string): Promise<{
    success: boolean;
    id: string;
    username: string;
    displayName: string;
    transferredCanvases: number;
    releasedLayers: number;
    transferredOps: number;
  }> {
    return this.request(`/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
  }

  static async adminPurgeEmptyUsers(includeInactive = true): Promise<{
    success: boolean;
    deletedCount: number;
    deletedUsers: Array<{ id: string; username: string; displayName: string }>;
  }> {
    return this.request('/admin/users/purge-empty', {
      method: 'POST',
      body: JSON.stringify({ includeInactive }),
    });
  }

  static async adminRemoveGuest(userId: string): Promise<void> {
    await this.adminDeleteUser(userId);
  }
}
