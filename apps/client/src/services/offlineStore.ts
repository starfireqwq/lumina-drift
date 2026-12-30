import {
  CANVAS_MAX_DIMENSION, CANVAS_MIN_DIMENSION, type InfiniteExportFrame, isValidTileCoord,
  ADJUSTMENT_PIXEL_WRITE_ERROR,
  CanvasDetailResponse,
  CanvasModel,
  CanvasUnit,
  CreateCanvasDto,
  CreateLayerDto,
  DEFAULT_TILE_SIZE,
  clampDpi,
  LAYER_TYPES,
  LayerModel,
  LayerTileSnapshot,
  TileData,
  UpdateCanvasDto,
  UpdateLayerDto,
  VectorStroke,
  computeTidiedAscendingNonMaskIds,
  isPixelOrVectorOp,
  convertLayerType,
  restoreCanvasCut,
  takeCanvasCut,
  type CanvasCut,
  sanitizeLayerMetaForType,
  tidyLayerModels,
  tileKey,
  resizedLayerMeta,
} from '@atelier/shared';
import { compositeLayers, type LayerCanvasItem } from '../engine/layerComposite';
import { readyFilterMaskImages, withScaledFilterMasks } from '../engine/filterMaskBake';
import { currentTranslations } from '../locales';
import { isLoopbackServer } from '../utils/serverLinks';
import { canvasBusyLock } from './canvasBusyLock';
import { detachOfflineTile, detachTileBytes, resizeLayer, shiftVectorStroke, type LayerResizeJob } from '../engine/resizeTiles';
import { resizeLayersOffThread } from '../engine/resizeTilesClient';
import { normalizeTileBytes } from '../engine/TileEngine';
import { sampleTiles } from '../engine/commitWorkers';
import { isFixedWebApp } from '../utils/webApp';
import { composeTileSample } from '../engine/tileSample';
import { detectConstrainedDevice } from '../engine/gpuProfile';

export function computeIdbTileBatchLimits(options: {
  isConstrained?: boolean;
  recentInputActive?: boolean;
}): { maxItems: number; minItems: number; maxBytes: number; maxDurationMs: number } {
  return options.isConstrained || options.recentInputActive
    ? { maxItems: 24, minItems: 1, maxBytes: 256 * 1024, maxDurationMs: 2.5 }
    : { maxItems: 64, minItems: 2, maxBytes: 512 * 1024, maxDurationMs: 4 };
}

export { detachOfflineTile, detachTileBytes, shiftVectorStroke };

type OfflineCanvas = CanvasModel & { exportFrame?: InfiniteExportFrame | null; paperVisible?: boolean };
function canvasDimension(value?: number) {
  return Math.max(CANVAS_MIN_DIMENSION, Math.min(CANVAS_MAX_DIMENSION, Math.round(value || 2048)));
}

export const LOCAL_ARTIST_ID = 'local-artist';
export const LOCAL_OFFLINE_CANVAS_PREFIX = 'local_';

/** 嚴格判定是否為本機單機離線畫布 ID（僅允許 local_*，避免線上房間 UUID 混入離線快取） */
export function isLocalOfflineCanvasId(canvasId: string | null | undefined): boolean {
  return Boolean(canvasId && canvasId.startsWith(LOCAL_OFFLINE_CANVAS_PREFIX));
}

const SESSION_MODE_KEY = 'atelier_session_mode';
const FILE_PATHS_KEY = 'lumina_canvas_file_paths';
const FILE_FINGERPRINTS_KEY = 'lumina_canvas_file_fingerprints';
const FILE_HISTORY_KEY = 'lumina_canvas_file_has_history';
const IDB_NAME = 'LuminaDrift_OfflineStorage';
const IDB_VERSION = 3;
const IDB_STORE = 'offline_canvases';
const IDB_TILE_STORE = 'offline_tiles';
const IDB_OPS_STORE = 'offline_ops';
const DRAW_TIME_MAX_GAP_MS = 180_000;
const QUOTA_CHECK_INTERVAL_MS = 30_000;
const FULL_REWRITE_DELAY_MS = 1_000;
const MIN_FREE_STORAGE_BYTES = 50 * 1024 * 1024;

export type StorageQuotaInfo = { usage: number; quota: number; ratio: number; persisted: boolean; lowSpace: boolean };
export type StorageQuotaWarning = { kind: 'quota_exceeded' | 'low_space'; usage: number; quota: number };

export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

export interface OfflineCanvasRecord {
  canvas: OfflineCanvas;
  layers: LayerModel[];
  /** layerId -> tileKey ("col_row") -> TileData */
  tilesByLayer: Record<string, Record<string, TileData>>;
  /** layerId -> VectorStroke[] */
  vectorsByLayer: Record<string, VectorStroke[]>;
  seq: number;
  filePath?: string;
  thumbnail?: string;
  updatedAt: number;
  strokeCount?: number;
  drawTimeMs?: number;
  storageV?: number;
  /** Opened from a project file without replay history: record base pixels lazily on first edit */
  needsBaseSnapshot?: boolean;
}

interface OfflineTileRow {
  id: string;
  canvasId: string;
  layerId: string;
  tileKey: string;
  tile: TileData;
}

interface OfflineOpRow {
  id: string;
  canvasId: string;
  seq: number;
  userId: string;
  layerId: string;
  opType: string;
  payload: any;
  createdAt: number;
}

function slimOfflineOpPayload(payload: any): any {
  if (!payload || typeof payload !== 'object') return payload;
  const slim: Record<string, any> = {};
  if (typeof payload.color === 'string') slim.color = payload.color;
  if (typeof payload.bgColor === 'string') slim.bgColor = payload.bgColor;
  if (typeof payload.prevBgColor === 'string') slim.prevBgColor = payload.prevBgColor;
  if (Number.isFinite(payload.size)) slim.size = payload.size;
  if (Number.isFinite(payload.opacity)) slim.opacity = payload.opacity;
  if (typeof payload.isEraser === 'boolean') slim.isEraser = payload.isEraser;
  if (typeof payload.tool === 'string') slim.tool = payload.tool;
  if (typeof payload.actionDesc === 'string') slim.actionDesc = payload.actionDesc;
  if (typeof payload.isUndo === 'boolean') slim.isUndo = payload.isUndo;
  if (payload.layerType === 'mask') slim.layerType = 'mask';
  if (payload.bounds && typeof payload.bounds === 'object') slim.bounds = payload.bounds;
  if (payload.resize && typeof payload.resize === 'object') slim.resize = payload.resize;
  if (Array.isArray(payload.tiles) && payload.tiles.length > 0) {
    slim.tiles = payload.tiles
      .filter((t: any) => t && Number.isInteger(t.col) && Number.isInteger(t.row))
      .map((t: TileData) => {
        const data = detachTileBytes(t.data);
        return {
          col: t.col,
          row: t.row,
          width: t.width,
          height: t.height,
          ...(t.bitDepth === 16 ? { bitDepth: 16 as const } : {}),
          compression: t.compression || 'lz4',
          data,
          byteLength: data.byteLength,
          // Replay history from a .lumina file keeps its tiles scaled down (see luminaHistory.ts)
          ...(Number((t as TileData & { scale?: number }).scale) > 0 && Number((t as TileData & { scale?: number }).scale) < 1
            ? { scale: Number((t as TileData & { scale?: number }).scale) }
            : {}),
        };
      });
  }
  const pts = Array.isArray(payload.samplePoints) && payload.samplePoints.length > 0
    ? payload.samplePoints
    : Array.isArray(payload.allPoints) && payload.allPoints.length > 0
      ? payload.allPoints
      : null;
  if (pts) {
    const maxPts = slim.tiles ? 32 : 400;
    if (pts.length <= maxPts) {
      slim.samplePoints = pts.map((p: any) => ({ x: p.x, y: p.y, pressure: p.pressure }));
    } else {
      const sampled: Array<{ x: number; y: number; pressure?: number }> = [];
      const step = (pts.length - 1) / (maxPts - 1);
      for (let i = 0; i < maxPts - 1; i++) {
        const p = pts[Math.round(i * step)];
        sampled.push({ x: p.x, y: p.y, pressure: p.pressure });
      }
      const end = pts[pts.length - 1];
      sampled.push({ x: end.x, y: end.y, pressure: end.pressure });
      slim.samplePoints = sampled;
    }
  }
  if (!slim.tiles) {
    if (Array.isArray(payload.vectorAdded)) slim.vectorAdded = payload.vectorAdded;
    if (Array.isArray(payload.vectorRemovedIds)) slim.vectorRemovedIds = payload.vectorRemovedIds;
    if (payload.vectorStroke) slim.vectorStroke = payload.vectorStroke;
  }
  return slim;
}

const LARGE_THUMBNAIL_CHARS = 120_000;
const CANVAS_THUMBNAIL_MAX_SIDE = 480;

function canvasToThumbDataUrl(canvas: HTMLCanvasElement): string {
  try {
    const webp = canvas.toDataURL('image/webp', 0.86);
    if (webp.startsWith('data:image/webp')) return webp;
  } catch {
    // 舊版環境不支援 WebP 時改退回 JPEG
  }
  return canvas.toDataURL('image/jpeg', 0.85);
}

async function lighterPicture(dataUrl: string): Promise<string | null> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') return null;
  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')?.drawImage(image, 0, 0);
    const lighter = canvas.toDataURL('image/webp', 0.85);
    return lighter.length < dataUrl.length ? lighter : null;
  } catch {
    return null;
  }
}

class OfflineSessionStoreImpl {
  private records = new Map<string, OfflineCanvasRecord>();
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private initPromise: Promise<void> | null = null;
  private metadataLoaded = false;
  // Synchronous input can beat the initial IndexedDB read. Only these records are provisional.
  private earlyVectors = new WeakMap<OfflineCanvasRecord, Array<(record: OfflineCanvasRecord) => void>>();
  private saveTimers = new Map<string, number>();
  private saveDueAt = new Map<string, number>();
  private editListeners = new Set<(canvasId: string) => void>();
  private queuedEditWrites = new Map<string, Promise<void>>();
  private writesInProgress = new Map<string, Promise<void>>();
  private modeListeners = new Set<(mode: 'offline' | 'collaborative') => void>();
  private filePaths = new Map<string, string>();
  private fileFingerprints = new Map<string, string>();
  private filesWithHistory = new Set<string>();
  private dirtyTileOps = new Map<string, Map<string, { layerId: string; key: string; tile: TileData }>>();
  private dirtyFullRewrite = new Set<string>();
  private deletedLayersByCanvas = new Map<string, Set<string>>();
  private loadedTilesFromDb = new Set<string>();
  private loadingTilesByCanvas = new Map<string, Promise<void>>();
  private opsByCanvas = new Map<string, OfflineOpRow[]>();
  private pendingOpsByCanvas = new Map<string, OfflineOpRow[]>();
  private loadedOpsFromDb = new Set<string>();
  private drawClocks = new Map<string, { lastOpAt: number; drawTimeMs: number }>();
  private lastQuotaCheck = -Infinity;
  private quotaWarnings = new Map<StorageQuotaWarning['kind'], number>();
  private quotaChecks = new Set<StorageQuotaWarning['kind']>();
  private quotaRetryCanvases = new Set<string>();
  private bulkImporting = new Set<string>();
  private pendingBulkPersist = new Set<string>();
  private pendingThumbWork = new Set<Promise<void>>();
  private lastInputAt = -Infinity;

  constructor() {
    this.loadFilePaths();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const noteInput = () => { this.lastInputAt = performance.now(); };
      const passive = { passive: true, capture: true };
      window.addEventListener('pointerdown', noteInput, passive);
      window.addEventListener('pointermove', e => { if (e.buttons) noteInput(); }, passive);
      window.addEventListener('pointerup', noteInput, passive);
      window.addEventListener('wheel', noteInput, passive);
    }
  }

  private loadFilePaths() {
    if (typeof window === 'undefined') return;
    try {
      const raw = JSON.parse(localStorage.getItem(FILE_PATHS_KEY) || '{}');
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') this.filePaths.set(k, v);
      }
    } catch {
      // Ignore invalid JSON
    }
    try {
      const raw = JSON.parse(localStorage.getItem(FILE_FINGERPRINTS_KEY) || '{}');
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') this.fileFingerprints.set(k, v);
      }
    } catch {
      // Ignore invalid JSON
    }
    try {
      const raw = JSON.parse(localStorage.getItem(FILE_HISTORY_KEY) || '[]');
      if (Array.isArray(raw)) for (const id of raw) if (typeof id === 'string') this.filesWithHistory.add(id);
    } catch {
      // Ignore invalid JSON
    }
  }

  /** Whether the file at this canvas's path holds its replay history (opened with it, or saved with it) */
  public setCanvasFileHasHistory(canvasId: string, has: boolean) {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    if (has === this.filesWithHistory.has(canvasId)) return;
    if (has) this.filesWithHistory.add(canvasId);
    else this.filesWithHistory.delete(canvasId);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(FILE_HISTORY_KEY, JSON.stringify([...this.filesWithHistory]));
      } catch {
        // Ignore storage error
      }
    }
  }

  public getCanvasFileHasHistory(canvasId: string): boolean {
    return this.filesWithHistory.has(canvasId);
  }

  /** Fingerprint of the file bytes this canvas last opened or saved at its file path (see projectFileFingerprint) */
  public setCanvasFileFingerprint(canvasId: string, fingerprint: string | null) {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    if (fingerprint) this.fileFingerprints.set(canvasId, fingerprint);
    else this.fileFingerprints.delete(canvasId);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(FILE_FINGERPRINTS_KEY, JSON.stringify(Object.fromEntries(this.fileFingerprints.entries())));
      } catch {
        // Ignore storage error
      }
    }
  }

  public getCanvasFileFingerprint(canvasId: string): string | null {
    return this.fileFingerprints.get(canvasId) ?? null;
  }

  public setCanvasFilePath(canvasId: string, filePath: string | null) {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    if (filePath) this.filePaths.set(canvasId, filePath);
    else {
      this.filePaths.delete(canvasId);
      if (this.fileFingerprints.has(canvasId)) this.setCanvasFileFingerprint(canvasId, null);
      this.setCanvasFileHasHistory(canvasId, false);
    }
    const rec = this.records.get(canvasId);
    if (rec) rec.filePath = filePath || undefined;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(FILE_PATHS_KEY, JSON.stringify(Object.fromEntries(this.filePaths.entries())));
      } catch {
        // Ignore storage error
      }
    }
  }

  public getCanvasFilePath(canvasId: string): string | null {
    return this.filePaths.get(canvasId) || this.records.get(canvasId)?.filePath || null;
  }

  /**
   * Solo mode belongs to the person running Lumina Drift on this device: the desktop or Android app,
   * the web build opened at a loopback address (localhost / 127.x / [::1]), or the web app at its fixed
   * address. A visitor who opens a shared link (LAN IP, Cloudflare or any other host) always stays in
   * collaborative mode: that page and its traffic come from the painter who shared it.
   */
  public canUseOfflineMode(): boolean {
    if (typeof window === 'undefined') return false;
    if ((window as any).atelierDesktop?.isElectron || (window as any).atelierMobile?.isAndroid) return true;
    if (isFixedWebApp()) return true;
    return /^https?:$/.test(window.location.protocol) && isLoopbackServer(window.location.origin);
  }

  public getSessionMode(): 'offline' | 'collaborative' {
    if (typeof window === 'undefined' || !this.canUseOfflineMode()) return 'collaborative';
    return localStorage.getItem(SESSION_MODE_KEY) === 'offline' ? 'offline' : 'collaborative';
  }

  public isOfflineMode(): boolean {
    return this.getSessionMode() === 'offline';
  }

  public isOfflineCanvas(canvasId: string | null | undefined): boolean {
    if (!canvasId) return this.isOfflineMode();
    return isLocalOfflineCanvasId(canvasId);
  }

  public setSessionMode(mode: 'offline' | 'collaborative') {
    const resolved = mode === 'offline' && !this.canUseOfflineMode() ? 'collaborative' : mode;
    if (typeof window !== 'undefined') {
      localStorage.setItem(SESSION_MODE_KEY, resolved);
    }
    this.modeListeners.forEach((cb) => cb(resolved));
  }

  public subscribeSessionMode(cb: (mode: 'offline' | 'collaborative') => void): () => void {
    this.modeListeners.add(cb);
    return () => this.modeListeners.delete(cb);
  }

  private getDB(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(IDB_NAME, IDB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE, { keyPath: 'canvas.id' });
            }
            if (!db.objectStoreNames.contains(IDB_TILE_STORE)) {
              const tiles = db.createObjectStore(IDB_TILE_STORE, { keyPath: 'id' });
              tiles.createIndex('by_canvas', 'canvasId', { unique: false });
            }
            if (!db.objectStoreNames.contains(IDB_OPS_STORE)) {
              const ops = db.createObjectStore(IDB_OPS_STORE, { keyPath: 'id' });
              ops.createIndex('by_canvas', 'canvasId', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  public async ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const db = await this.getDB();
        if (!db) return;
        const initialized = await new Promise<boolean>((resolve) => {
          try {
            const tx = db.transaction([IDB_STORE], 'readonly');
            const metaReq = tx.objectStore(IDB_STORE).getAll();
            tx.oncomplete = () => {
              const poisonedIds: string[] = [];
              const metaList = (metaReq.result || []) as OfflineCanvasRecord[];
              for (const item of metaList) {
                const cid = item?.canvas?.id;
                if (!cid) continue;
                if (!isLocalOfflineCanvasId(cid)) {
                  // 清除過去因模式切換競態被誤寫入 IndexedDB 的線上房間幽靈紀錄
                  poisonedIds.push(cid);
                  this.filePaths.delete(cid);
                  continue;
                }
                const early = this.records.get(cid);
                if (!early || this.earlyVectors.has(early)) {
                  const tilesByLayer = item.tilesByLayer || {};
                  const inlineLayers = Object.values(tilesByLayer);
                  for (const tiles of inlineLayers) {
                    for (const [key, tile] of Object.entries(tiles)) tiles[key] = detachOfflineTile(tile);
                  }
                  const restored = { ...item, tilesByLayer, vectorsByLayer: item.vectorsByLayer || {} };
                  if (early) {
                    for (const [id, tiles] of Object.entries(early.tilesByLayer)) {
                      Object.assign(tilesByLayer[id] ??= {}, tiles);
                    }
                    for (const apply of this.earlyVectors.get(early) ?? []) apply(restored);
                    for (const row of this.pendingOpsByCanvas.get(cid) ?? []) {
                      row.seq = ++restored.seq;
                      row.id = `${cid}\0${String(row.seq).padStart(10, '0')}`;
                    }
                    restored.canvas.latestSeq = restored.seq;
                    restored.updatedAt = Math.max(early.updatedAt, restored.updatedAt);
                    restored.strokeCount = (restored.strokeCount ?? 0) + (early.strokeCount ?? 0);
                    restored.drawTimeMs = (restored.drawTimeMs ?? 0) + (early.drawTimeMs ?? 0);
                    this.loadedTilesFromDb.delete(cid);
                  }
                  this.records.set(cid, restored);
                  if (item.filePath) this.filePaths.set(cid, item.filePath);
                  if (inlineLayers.length && item.storageV !== 2) {
                    this.loadedTilesFromDb.add(cid);
                    this.dirtyFullRewrite.add(cid);
                    this.schedulePersist(cid);
                  }
                }
              }
              if (poisonedIds.length > 0) {
                for (const pid of poisonedIds) {
                  void this.deleteRecordFromDB(pid).catch(() => {});
                }
              }
              resolve(true);
            };
            tx.onabort = () => resolve(false);
          } catch {
            resolve(false);
          }
        });
        if (initialized) {
          this.metadataLoaded = true;
          void Promise.resolve().then(() => globalThis.navigator?.storage?.persist?.()).catch(() => {});
          void this.checkStorageQuota();
        }
      })();
    }
    return this.initPromise;
  }

  public async getStorageQuota(): Promise<StorageQuotaInfo | null> {
    try {
      const storage = globalThis.navigator?.storage;
      const estimate = await storage?.estimate?.();
      const { usage, quota } = estimate ?? {};
      if (usage === undefined || quota === undefined || !Number.isFinite(usage) || !Number.isFinite(quota)) return null;
      let persisted = false;
      try { persisted = (await storage?.persisted?.()) ?? false; } catch { /* Optional browser API. */ }
      const ratio = quota > 0 ? usage / quota : 0;
      return { usage, quota, ratio, persisted, lowSpace: quota > 0 && (ratio >= 0.9 || quota - usage < MIN_FREE_STORAGE_BYTES) };
    } catch {
      return null;
    }
  }

  private async checkStorageQuota(kind: StorageQuotaWarning['kind'] = 'low_space'): Promise<void> {
    if (typeof window === 'undefined' || this.quotaChecks.has(kind)) return;
    const now = Date.now();
    if (now - (this.quotaWarnings.get(kind) ?? -Infinity) < QUOTA_CHECK_INTERVAL_MS) return;
    if (kind === 'low_space' && now - this.lastQuotaCheck < QUOTA_CHECK_INTERVAL_MS) return;
    this.lastQuotaCheck = now;
    this.quotaChecks.add(kind);
    try {
      const quota = await this.getStorageQuota();
      if (kind === 'quota_exceeded' || quota?.lowSpace) {
        this.quotaWarnings.set(kind, Date.now());
        window.dispatchEvent(new CustomEvent<StorageQuotaWarning>('atelier:storage-quota-warning', {
          detail: { kind, usage: quota?.usage ?? 0, quota: quota?.quota ?? 0 },
        }));
      }
    } finally {
      this.quotaChecks.delete(kind);
    }
  }

  private async ensureCanvasTilesLoaded(canvasId: string): Promise<void> {
    if (this.loadedTilesFromDb.has(canvasId)) return;
    const inFlight = this.loadingTilesByCanvas.get(canvasId);
    if (inFlight) return inFlight;
    const rec = this.records.get(canvasId);
    if (!rec) return;

    const load = (async () => {
      const db = await this.getDB();
      if (this.records.get(canvasId) !== rec) return;
      if (db?.objectStoreNames.contains(IDB_TILE_STORE)) {
        const rows = await new Promise<OfflineTileRow[]>((resolve, reject) => {
          const tx = db.transaction([IDB_TILE_STORE], 'readonly');
          const store = tx.objectStore(IDB_TILE_STORE);
          const req = store.indexNames.contains('by_canvas')
            ? store.index('by_canvas').getAll(IDBKeyRange.only(canvasId))
            : store.getAll(IDBKeyRange.bound(`${canvasId}\0`, `${canvasId}\u0001`, false, true));
          tx.oncomplete = () => resolve(req.result as OfflineTileRow[]);
          tx.onabort = () => reject(tx.error ?? new Error('Offline canvas tile load was interrupted.'));
        });
        if (this.records.get(canvasId) !== rec) return;
        const deletedLayers = this.deletedLayersByCanvas.get(canvasId);
        for (const row of rows) {
          if (row.canvasId !== canvasId || deletedLayers?.has(row.layerId)) continue;
          const layerTiles = rec.tilesByLayer[row.layerId] || (rec.tilesByLayer[row.layerId] = {});
          if (!Object.hasOwn(layerTiles, row.tileKey)) layerTiles[row.tileKey] = detachOfflineTile(row.tile);
        }
      }
      this.loadedTilesFromDb.add(canvasId);
    })().finally(() => {
      if (this.loadingTilesByCanvas.get(canvasId) === load) this.loadingTilesByCanvas.delete(canvasId);
    });
    this.loadingTilesByCanvas.set(canvasId, load);
    return load;
  }

  /** One layer's tiles, to look at only: a canvas that is not open is not taken into memory for it */
  private async lookAtLayerTiles(rec: OfflineCanvasRecord, layerId: string): Promise<TileData[]> {
    const canvasId = rec.canvas.id;
    await this.loadingTilesByCanvas.get(canvasId);
    const here = () => rec.tilesByLayer[layerId] ?? {};
    if (this.loadedTilesFromDb.has(canvasId)) return Object.values(here());
    const db = await this.getDB();
    if (!db?.objectStoreNames.contains(IDB_TILE_STORE)) return Object.values(here());
    const prefix = `${canvasId}\0${layerId}\0`;
    const rows = await new Promise<OfflineTileRow[]>((resolve, reject) => {
      const tx = db.transaction([IDB_TILE_STORE], 'readonly');
      const req = tx.objectStore(IDB_TILE_STORE).getAll(IDBKeyRange.bound(prefix, `${canvasId}\0${layerId}\u0001`, false, true));
      tx.oncomplete = () => resolve(req.result as OfflineTileRow[]);
      tx.onabort = () => reject(tx.error ?? new Error('Offline canvas tile load was interrupted.'));
    });
    const tiles = new Map(rows.map((row) => [row.tileKey, row.tile]));
    for (const [key, tile] of Object.entries(here())) tiles.set(key, tile);
    return [...tiles.values()];
  }

  private storeLayerTiles(rec: OfflineCanvasRecord, layerId: string, tiles: TileData[]): TileData[] {
    const map = rec.tilesByLayer[layerId] || (rec.tilesByLayer[layerId] = {});
    const stored: TileData[] = [];
    for (const tile of tiles) {
      if (!tile) continue;
      const detached = detachOfflineTile(tile);
      map[`${tile.col}_${tile.row}`] = detached;
      stored.push(detached);
    }
    this.markDirtyTiles(rec.canvas.id, layerId, stored, true);
    return stored;
  }

  private markDirtyTiles(canvasId: string, layerId: string, tiles: TileData[], alreadyDetached = false) {
    if (this.dirtyFullRewrite.has(canvasId)) return;
    let map = this.dirtyTileOps.get(canvasId);
    if (!map) {
      map = new Map();
      this.dirtyTileOps.set(canvasId, map);
    }
    for (const t of tiles) {
      if (!t) continue;
      const key = `${t.col}_${t.row}`;
      map.set(`${layerId}\0${key}`, {
        layerId,
        key,
        tile: alreadyDetached ? t : detachOfflineTile(t),
      });
    }
  }

  /** Pauses autosave timers while a multi-layer project import populates a brand-new offline canvas */
  public beginBulkImport(canvasId: string) {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    this.bulkImporting.add(canvasId);
    const timer = this.saveTimers.get(canvasId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.saveTimers.delete(canvasId);
      this.pendingBulkPersist.add(canvasId);
    }
  }

  /** Ends bulk import and schedules a single settled persistence write after initial render */
  public endBulkImport(canvasId: string, persistDelayMs = 1500) {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    this.bulkImporting.delete(canvasId);
    if (this.pendingBulkPersist.delete(canvasId)) {
      const record = this.records.get(canvasId);
      if (record && this.hasAnimation(record)) this.queueEdit(record);
      else this.schedulePersist(canvasId, persistDelayMs);
    }
  }

  private hasAnimation(rec: OfflineCanvasRecord) {
    return rec.layers.some(layer => layer.meta?.animation || layer.meta?.cel);
  }

  // A suspended mobile page may never run its debounce timer. Include nested drawings,
  // untimed children and layer moves, even when the edited layer carries no cel metadata.
  private async persistEdit(rec: OfflineCanvasRecord, wasAnimation = false, delayMs = 250): Promise<void> {
    const id = rec.canvas.id;
    if (typeof indexedDB === 'undefined' || this.bulkImporting.has(id) ||
        !(wasAnimation || this.earlyVectors.has(rec) || this.hasAnimation(rec))) {
      this.schedulePersist(id, delayMs);
      return;
    }
    // A burst of ordered patches needs at most one write waiting behind the active transaction.
    let write = this.queuedEditWrites.get(id);
    if (!write) {
      write = this.persistRecordNow(id);
      this.queuedEditWrites.set(id, write);
    }
    await write;
    if (this.quotaRetryCanvases.has(id)) throw new Error('Animation could not be saved: storage full.');
  }

  private queueEdit(rec: OfflineCanvasRecord, wasAnimation = false) {
    void this.persistEdit(rec, wasAnimation).catch(error => console.error('Offline autosave failed', error));
  }

  private schedulePersist(canvasId: string, delayMs = 250) {
    if (typeof window === 'undefined') return;
    if (this.bulkImporting.has(canvasId)) {
      this.pendingBulkPersist.add(canvasId);
      return;
    }
    // A whole-canvas write waits a little longer, but an edit never waits for the settle time after opening a project
    const dueAt = Date.now() + (this.dirtyFullRewrite.has(canvasId) ? Math.max(delayMs, FULL_REWRITE_DELAY_MS) : delayMs);
    if (this.saveTimers.has(canvasId)) {
      if ((this.saveDueAt.get(canvasId) ?? 0) <= dueAt) return;
      clearTimeout(this.saveTimers.get(canvasId));
    }
    this.saveDueAt.set(canvasId, dueAt);
    const timer = window.setTimeout(() => {
      this.saveTimers.delete(canvasId);
      this.saveDueAt.delete(canvasId);
      // Never stall an active project open / canvas hydrate / save with a massive IndexedDB write
      if (canvasBusyLock.isLocked() && this.dirtyFullRewrite.has(canvasId)) {
        this.schedulePersist(canvasId, 1500);
        return;
      }
      void this.persistRecordNow(canvasId).catch((error) => console.error('Offline canvas autosave failed:', error));
    }, dueAt - Date.now());
    this.saveTimers.set(canvasId, timer);
  }

  public async flushPendingWrites(): Promise<void> {
    // Start the data transaction before awaiting optional thumbnail rendering.
    const thumbnails = [...this.pendingThumbWork];
    const queued = new Set([...this.saveTimers.keys(), ...this.pendingBulkPersist, ...this.dirtyFullRewrite, ...this.quotaRetryCanvases]);
    this.pendingBulkPersist.clear();
    for (const id of queued) if (!this.queuedEditWrites.has(id)) this.persistRecordNow(id);
    await Promise.all(this.writesInProgress.values());
    if (thumbnails.length) {
      await Promise.allSettled(thumbnails);
      await Promise.all([...this.saveTimers.keys()].map(id => this.persistRecordNow(id)));
    }
  }

  public persistRecordNow(canvasId: string): Promise<void> {
    clearTimeout(this.saveTimers.get(canvasId));
    this.saveTimers.delete(canvasId);
    this.saveDueAt.delete(canvasId);
    const prior = this.writesInProgress.get(canvasId);
    const write = (prior ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (this.queuedEditWrites.get(canvasId) === write) this.queuedEditWrites.delete(canvasId);
      try {
        await this.writeRecord(canvasId);
      } catch (error) {
        if (!isQuotaExceededError(error)) throw error;
        await this.pruneOfflineHistory().catch(() => {});
        try {
          await this.writeRecord(canvasId, false);
        } catch (retryError) {
          if (this.records.has(canvasId)) this.quotaRetryCanvases.add(canvasId);
          void this.checkStorageQuota('quota_exceeded');
          if (!isQuotaExceededError(retryError)) throw retryError;
          return;
        }
      }
      this.quotaRetryCanvases.delete(canvasId);
      void this.checkStorageQuota();
    }).finally(() => {
      if (this.writesInProgress.get(canvasId) === write) this.writesInProgress.delete(canvasId);
    });
    this.writesInProgress.set(canvasId, write);
    return write;
  }

  private async pruneOfflineHistory(): Promise<void> {
    const db = await this.getDB();
    if (!db?.objectStoreNames.contains(IDB_OPS_STORE)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, 'readwrite');
      const store = tx.objectStore(IDB_OPS_STORE);
      // The durable canvas checkpoint holds the pixels. Trim older replay rows by key.
      const request = store.openKeyCursor();
      let removed = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || removed >= 1000) return;
        const [canvasId, sequence] = String(cursor.primaryKey).split('\0');
        const record = this.records.get(canvasId);
        if (record && sequence && Number(sequence) <= record.seq - 100) {
          store.delete(cursor.primaryKey);
          removed++;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  private async writeRecord(canvasId: string, includeHistory = true): Promise<void> {
    const pending = this.records.get(canvasId);
    if (pending && this.earlyVectors.has(pending)) {
      await this.ensureInitialized();
      if (!this.metadataLoaded) throw new Error('Offline layer metadata is unavailable.');
    }
    const db = await this.getDB();
    const rec = this.records.get(canvasId);
    if (!rec) return;
    if (!db) {
      this.dirtyFullRewrite.add(canvasId);
      throw new Error('Offline canvas storage is unavailable.');
    }

    const fullRewrite = this.dirtyFullRewrite.has(canvasId);
    if (fullRewrite) {
      await this.ensureCanvasTilesLoaded(canvasId);
      if (this.records.get(canvasId) !== rec) return;
    }
    const dirtyMap = this.dirtyTileOps.get(canvasId);
    const deletedLayers = this.deletedLayersByCanvas.get(canvasId);
    const deletedLayerIds = [...(deletedLayers ?? [])];
    const pendingOps = this.pendingOpsByCanvas.get(canvasId);
    const hasTileStore = db.objectStoreNames.contains(IDB_TILE_STORE);
    const hasOpsStore = db.objectStoreNames.contains(IDB_OPS_STORE);
    const writeHistory = includeHistory && hasOpsStore && Boolean(pendingOps?.length);

    this.dirtyFullRewrite.delete(canvasId);
    this.dirtyTileOps.delete(canvasId);
    this.pendingOpsByCanvas.delete(canvasId);

    // Metadata-only payload inside offline_canvases (zero whole-canvas tile blob clone on autosave)
    const metaRecord: OfflineCanvasRecord = hasTileStore
      ? {
          canvas: rec.canvas,
          layers: rec.layers,
          tilesByLayer: {},
          vectorsByLayer: rec.vectorsByLayer,
          seq: rec.seq,
          filePath: rec.filePath,
          thumbnail: rec.thumbnail,
          updatedAt: rec.updatedAt,
          strokeCount: rec.strokeCount,
          drawTimeMs: rec.drawTimeMs,
          storageV: 2,
          ...(rec.needsBaseSnapshot ? { needsBaseSnapshot: true } : {}),
        }
      : rec;

    await new Promise<void>((resolve, reject) => {
      const stores = [IDB_STORE];
      if (hasTileStore) stores.push(IDB_TILE_STORE);
      if (writeHistory) stores.push(IDB_OPS_STORE);
      const tx = db.transaction(stores, 'readwrite');
      let requestError: unknown;
      tx.onerror = (event) => {
        const error = (event.target as IDBRequest).error;
        if (isQuotaExceededError(error) || !requestError) requestError = error;
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(requestError ?? tx.error ?? new Error('Offline canvas storage was interrupted.'));
      const abort = (error: unknown) => {
        requestError = error;
        tx.abort();
      };
      try {
        tx.objectStore(IDB_STORE).put(metaRecord);

        if (writeHistory && pendingOps) {
          const opsStore = tx.objectStore(IDB_OPS_STORE);
          let opIdx = 0;
          const writeOpsBatch = () => {
            try {
              let tail: IDBRequest | undefined;
              const end = Math.min(pendingOps.length, opIdx + 64);
              for (; opIdx < end; opIdx++) {
                tail = opsStore.put(pendingOps[opIdx]);
              }
              if (opIdx < pendingOps.length && tail) tail.onsuccess = writeOpsBatch;
            } catch (error) {
              abort(error);
            }
          };
          writeOpsBatch();
        }

        if (hasTileStore) {
          const tileStore = tx.objectStore(IDB_TILE_STORE);
          const removePrefix = (prefix: string) => {
            tileStore.delete(IDBKeyRange.bound(`${prefix}\0`, `${prefix}\u0001`, false, true));
          };
          if (fullRewrite) {
            removePrefix(canvasId);
          } else {
            for (const id of deletedLayerIds) removePrefix(`${canvasId}\0${id}`);
          }
          const fullTileSnapshot = fullRewrite
            ? Object.entries(rec.tilesByLayer).map(([layerId, tiles]) => [layerId, Object.entries(tiles)] as const)
            : null;
          function* tileRows(): Generator<OfflineTileRow> {
            if (fullTileSnapshot) {
              for (const [layerId, tiles] of fullTileSnapshot) {
                for (const [tileKey, tile] of tiles) {
                  yield { id: `${canvasId}\0${layerId}\0${tileKey}`, canvasId, layerId, tileKey, tile };
                }
              }
            } else {
              for (const [compositeId, { layerId, key, tile }] of dirtyMap ?? []) {
                yield { id: `${canvasId}\0${compositeId}`, canvasId, layerId, tileKey: key, tile };
              }
            }
          }
          const rows = tileRows();
          const { isConstrained } = detectConstrainedDevice();
          // Queue small groups of structured clones while keeping one atomic transaction.
          const writeBatch = () => {
            try {
              let tail: IDBRequest | undefined;
              const began = performance.now();
              const limits = computeIdbTileBatchLimits({
                isConstrained, recentInputActive: began - this.lastInputAt < 1000,
              });
              let bytes = 0;
              for (let i = 0; i < limits.maxItems; i++) {
                const entry = rows.next();
                if (entry.done) return;
                tail = tileStore.put(entry.value);
                const { data } = entry.value.tile;
                bytes += typeof data === 'string' ? data.length * 2 : data.byteLength;
                if (i + 1 >= limits.minItems &&
                    (bytes >= limits.maxBytes || performance.now() - began >= limits.maxDurationMs)) break;
              }
              if (tail) tail.onsuccess = writeBatch;
            } catch (error) {
              abort(error);
            }
          };
          writeBatch();
        }
      } catch (error) {
        abort(error);
      }
    }).catch((error: unknown) => {
      if (this.records.get(canvasId) === rec) {
        if (fullRewrite || !isQuotaExceededError(error)) {
          this.dirtyFullRewrite.add(canvasId);
        } else if (dirtyMap && !this.dirtyFullRewrite.has(canvasId)) {
          const current = this.dirtyTileOps.get(canvasId) ?? new Map();
          const removed = this.deletedLayersByCanvas.get(canvasId);
          for (const [key, entry] of dirtyMap) {
            if (!current.has(key) && !removed?.has(entry.layerId)) current.set(key, entry);
          }
          this.dirtyTileOps.set(canvasId, current);
        }
        if (pendingOps && pendingOps.length > 0) {
          const cur = this.pendingOpsByCanvas.get(canvasId) ?? [];
          this.pendingOpsByCanvas.set(canvasId, [...pendingOps, ...cur]);
        }
      }
      throw error;
    });
    if (!includeHistory && pendingOps?.length && this.records.get(canvasId) === rec) {
      const cached = this.opsByCanvas.get(canvasId) ?? [];
      const bySeq = new Map([...pendingOps, ...cached].map((row) => [row.seq, row]));
      this.opsByCanvas.set(canvasId, Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq));
    }
    // In-flight tile loads may still see rows until the deletion transaction commits.
    if (deletedLayers && this.deletedLayersByCanvas.get(canvasId) === deletedLayers) {
      for (const id of deletedLayerIds) deletedLayers.delete(id);
      if (deletedLayers.size === 0) this.deletedLayersByCanvas.delete(canvasId);
    }
  }

  private async deleteRecordFromDB(canvasId: string): Promise<void> {
    this.quotaRetryCanvases.delete(canvasId);
    this.dirtyTileOps.delete(canvasId);
    this.dirtyFullRewrite.delete(canvasId);
    this.deletedLayersByCanvas.delete(canvasId);
    this.loadedTilesFromDb.delete(canvasId);
    this.loadingTilesByCanvas.delete(canvasId);
    this.opsByCanvas.delete(canvasId);
    this.pendingOpsByCanvas.delete(canvasId);
    this.loadedOpsFromDb.delete(canvasId);
    this.bulkImporting.delete(canvasId);
    this.pendingBulkPersist.delete(canvasId);
    const db = await this.getDB();
    if (!db) return;
    const hasTileStore = db.objectStoreNames.contains(IDB_TILE_STORE);
    const hasOpsStore = db.objectStoreNames.contains(IDB_OPS_STORE);
    await new Promise<void>((resolve) => {
      try {
        const stores = [IDB_STORE];
        if (hasTileStore) stores.push(IDB_TILE_STORE);
        if (hasOpsStore) stores.push(IDB_OPS_STORE);
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(IDB_STORE).delete(canvasId);
        const clearByCanvas = (storeName: string) => {
          const store = tx.objectStore(storeName);
          if (!store.indexNames.contains('by_canvas')) {
            store.delete(IDBKeyRange.bound(`${canvasId}\0`, `${canvasId}\u0001`, false, true));
            return;
          }
          const idx = store.index('by_canvas');
          const curReq = idx.openKeyCursor(IDBKeyRange.only(canvasId));
          curReq.onsuccess = () => {
            const cur = curReq.result;
            if (cur) {
              store.delete(cur.primaryKey);
              cur.continue();
            }
          };
        };
        if (hasTileStore) clearByCanvas(IDB_TILE_STORE);
        if (hasOpsStore) clearByCanvas(IDB_OPS_STORE);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async listRecentCanvases(): Promise<CanvasModel[]> {
    await this.ensureInitialized();
    return [...this.records.values()]
      .filter((record) => isLocalOfflineCanvasId(record.canvas.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((record) => record.canvas);
  }

  public saveThumbnail(canvasId: string, thumbnail: string): void {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    const record = this.records.get(canvasId);
    if (!record || record.thumbnail === thumbnail) return;
    record.thumbnail = thumbnail;
    this.schedulePersist(canvasId);
    if (thumbnail.length <= LARGE_THUMBNAIL_CHARS) return;
    // The home page reads every canvas's thumbnail at once: keep the same picture in a tenth of the space
    const task = lighterPicture(thumbnail).then((lighter) => {
      if (!lighter || this.records.get(canvasId) !== record || record.thumbnail !== thumbnail) return;
      record.thumbnail = lighter;
      this.schedulePersist(canvasId);
    }).finally(() => {
      this.pendingThumbWork.delete(task);
    });
    this.pendingThumbWork.add(task);
  }

  /** The thumbnail kept with a canvas, if there is one: never worked out for this */
  public keptThumbnail(canvasId: string): string | undefined {
    return this.records.get(canvasId)?.thumbnail;
  }

  public async getThumbnail(canvasId: string): Promise<string | undefined> {
    await this.ensureInitialized();
    const record = this.records.get(canvasId);
    if (!record || record.thumbnail) return record?.thumbnail;

    const { canvas, layers } = record;
    let originCol = 0, originRow = 0;
    let safeW = Math.max(1, Number(canvas.width) || 1);
    let safeH = Math.max(1, Number(canvas.height) || 1);
    const visibleTiles = new Map<string, TileData[]>();
    if (canvas.canvasMode === 'infinite') {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const layer of layers) {
        if (!layer.isVisible && layer.layerType !== 'group') continue;
        const tiles = await this.lookAtLayerTiles(record, layer.id);
        if (this.records.get(canvasId) !== record) return;
        visibleTiles.set(layer.id, tiles);
        for (const { col, row } of tiles) {
          if (!isValidTileCoord(col, row, 0, 0, true)) continue;
          left = Math.min(left, col);
          top = Math.min(top, row);
          right = Math.max(right, col);
          bottom = Math.max(bottom, row);
        }
      }
      if (left !== Infinity) {
        originCol = left;
        originRow = top;
        safeW = (right - left + 1) * DEFAULT_TILE_SIZE;
        safeH = (bottom - top + 1) * DEFAULT_TILE_SIZE;
      }
    }
    const scale = Math.min(1, CANVAS_THUMBNAIL_MAX_SIDE / Math.max(safeW, safeH));
    const width = Math.max(1, Math.round(safeW * scale));
    const height = Math.max(1, Math.round(safeH * scale));
    const view = { canvasWidth: safeW, canvasHeight: safeH, width, height, placement: null };
    const items: LayerCanvasItem[] = [];

    for (const layer of layers) {
      if (!layer.isVisible && layer.layerType !== 'group') continue;
      const image = document.createElement('canvas');
      image.width = width;
      image.height = height;
      const ctx = image.getContext('2d')!;
      const tiles = visibleTiles.get(layer.id) ?? await this.lookAtLayerTiles(record, layer.id);
      if (this.records.get(canvasId) !== record) return;
      const samples = await sampleTiles(tiles.map((tile) => ({
        data: normalizeTileBytes(tile.data),
        compression: tile.compression === 'lz4' || tile.compression === 'ltile' ? tile.compression : 'raw' as const,
        w: tile.width, h: tile.height, col: tile.col - originCol, row: tile.row - originRow,
      })).filter(({ data, w, h }) => data.length > 0 && w > 0 && h > 0), view);
      const pixels = ctx.createImageData(width, height);
      for (const sample of samples) if (sample) composeTileSample(pixels, sample);
      ctx.putImageData(pixels, 0, 0);
      items.push({ layer, canvas: image });
    }

    const masks = new Map(items.filter((item) => item.layer.layerType === 'mask').map((item) => [item.layer.parentId, item]));
    const drawable = items.filter((item) => item.layer.layerType !== 'mask')
      .map((item) => ({ ...item, layer: withScaledFilterMasks(item.layer, scale) }));
    await readyFilterMaskImages(drawable.map(({ layer }) => layer), 0);
    for (const item of drawable) {
      const mask = masks.get(item.layer.id);
      if (mask) item.mask = { canvas: mask.canvas, enabled: true, inverted: mask.layer.meta?.maskInverted };
    }
    if (this.records.get(canvasId) !== record) return;
    if (record.thumbnail) return record.thumbnail;
    const thumbnail = canvasToThumbDataUrl(compositeLayers(drawable, width, height, canvas.bgColor));
    this.saveThumbnail(canvasId, thumbnail);
    return thumbnail;
  }

  public async listCanvases(): Promise<CanvasModel[]> {
    await this.ensureInitialized();
    const list = Array.from(this.records.values())
      .filter((r) => isLocalOfflineCanvasId(r.canvas.id))
      .map((r) => r.canvas);
    list.sort((a, b) => a.createdAt - b.createdAt);
    if (list.length === 0) {
      const created = await this.createCanvas({
        title: '🎨 單機畫布 1',
        width: 2048,
        height: 2048,
        bgColor: '#FFFFFF',
      });
      return [created.canvas];
    }
    return list;
  }

  public async createCanvas(
    dto: CreateCanvasDto & { skipDefaultLayers?: boolean; exportFrame?: InfiniteExportFrame | null }
  ): Promise<{ canvas: CanvasModel; layers: LayerModel[] }> {
    await this.ensureInitialized();
    const now = Date.now();
    const canvasId = `local_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const canvas: OfflineCanvas = {
      id: canvasId,
      ownerId: LOCAL_ARTIST_ID,
      title: dto.title?.trim() || '未命名畫布',
      ...(dto.colorDepth === 16 ? { colorDepth: 16 as const } : {}),
      ...(dto.colorSpace === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
      canvasMode: dto.canvasMode === 'infinite' ? 'infinite' : 'fixed',
      ...(dto.exportFrame !== undefined ? { exportFrame: dto.exportFrame } : {}),
      width: canvasDimension(dto.width),
      height: canvasDimension(dto.height),
      dpi: clampDpi(dto.dpi ?? 300),
      unit: dto.unit || 'px',
      bgColor: dto.bgColor || '#FFFFFF',
      accessMode: 'invite',
      inviteCode: null,
      roomPassHash: null,
      hasPassword: false,
      latestSeq: 1,
      createdAt: now,
      updatedAt: now,
    };

    const layers: LayerModel[] = dto.skipDefaultLayers
      ? []
      : [
          {
            id: `layer_${now}_1`,
            canvasId,
            parentId: null,
            ownerId: LOCAL_ARTIST_ID,
            ownerDisplayName: '本機畫師',
            name: currentTranslations().layers.defaultRasterName.replace('{n}', '1'),
            layerType: 'raster',
            blendMode: 'normal',
            opacity: 1,
            isVisible: true,
            isLocked: false,
            alphaLocked: false,
            clipToBelow: false,
            sortOrder: 10,
            aclMode: 'owner_only',
            isPublic: true,
            createdAt: now,
            updatedAt: now,
          },
        ];

    const record: OfflineCanvasRecord = {
      canvas,
      layers,
      tilesByLayer: {},
      vectorsByLayer: {},
      seq: 1,
      updatedAt: now,
    };

    this.records.set(canvasId, record);
    this.loadedTilesFromDb.add(canvasId);
    await this.persistRecordNow(canvasId);
    return { canvas: { ...canvas }, layers: layers.map((l) => ({ ...l })) };
  }

  /**
   * Single-pass in-memory bulk restore for `.lumina` / external project imports on offline canvases.
   * Replaces hundreds of sequential createLayer / writeLayerTiles / updateLayer / tidyLayerModels calls
   * with one synchronous batch and a single IndexedDB write.
   */
  public async bulkRestoreProject(params: {
    canvas: { colorDepth?: CanvasModel['colorDepth']; colorSpace?: CanvasModel['colorSpace']; canvasMode?: CanvasModel['canvasMode']; exportFrame?: InfiniteExportFrame | null; title: string; width: number; height: number; dpi?: number; bgColor?: string; paperVisible?: boolean; unit?: CanvasModel['unit'] };
    layers: LayerModel[];
    tilesByOldLayerId: Map<string, TileData[]>;
    vectorsByOldLayerId?: Record<string, VectorStroke[]>;
  }): Promise<{ canvas: CanvasModel; layers: LayerModel[]; idMap: Map<string, string> }> {
    await this.ensureInitialized();
    const now = Date.now();
    const canvasId = `local_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const canvas: OfflineCanvas = {
      id: canvasId,
      ownerId: LOCAL_ARTIST_ID,
      title: params.canvas.title?.trim() || '未命名畫布',
      ...(params.canvas.colorDepth === 16 ? { colorDepth: 16 as const } : {}),
      ...(params.canvas.colorSpace === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
      canvasMode: params.canvas.canvasMode === 'infinite' ? 'infinite' : 'fixed',
      ...(params.canvas.exportFrame !== undefined ? { exportFrame: params.canvas.exportFrame } : {}),
      width: canvasDimension(params.canvas.width),
      height: canvasDimension(params.canvas.height),
      dpi: clampDpi(params.canvas.dpi ?? 300),
      unit: params.canvas.unit || 'px',
      bgColor: params.canvas.bgColor || '#FFFFFF',
      paperVisible: params.canvas.paperVisible,
      accessMode: 'invite',
      inviteCode: null,
      roomPassHash: null,
      hasPassword: false,
      latestSeq: 1,
      createdAt: now,
      updatedAt: now,
    };

    const byId = new Map(params.layers.map((l) => [l.id, l]));
    const depth = (l: LayerModel) => {
      let d = 0;
      for (let p = l.parentId; p && d < 32; p = byId.get(p)?.parentId ?? null) d++;
      return d;
    };
    const ordered = [...params.layers].sort((a, b) => depth(a) - depth(b) || a.sortOrder - b.sortOrder);
    const idMap = new Map<string, string>();
    const createdLayers: LayerModel[] = [];

    for (let i = 0; i < ordered.length; i++) {
      const l = ordered[i];
      const newId = `layer_${now + i}_${Math.random().toString(36).slice(2, 7)}`;
      idMap.set(l.id, newId);
      const layerType = l.layerType || 'raster';
      const sanitized = sanitizeLayerMetaForType(layerType, l.meta ?? null);
      // A malformed optional style must not erase valid timing or turn a track into a plain group.
      const timing = !sanitized.ok && (l.meta?.animation || l.meta?.cel)
        ? sanitizeLayerMetaForType(layerType, {
            ...(l.meta.animation ? { animation: l.meta.animation } : {}),
            ...(l.meta.cel ? { cel: l.meta.cel } : {}),
          })
        : undefined;
      createdLayers.push({
        id: newId,
        canvasId,
        parentId: l.parentId ? idMap.get(l.parentId) ?? null : null,
        ownerId: LOCAL_ARTIST_ID,
        ownerDisplayName: '本機畫師',
        name: l.name || '新圖層',
        layerType,
        blendMode: l.blendMode || 'normal',
        opacity: l.opacity ?? 1,
        isVisible: l.isVisible !== false,
        isLocked: Boolean(l.isLocked),
        alphaLocked: Boolean(l.alphaLocked),
        clipToBelow: Boolean(l.clipToBelow),
        sortOrder: l.sortOrder,
        aclMode: l.aclMode || 'owner_only',
        isPublic: l.isPublic ?? true,
        screentoneEnabled: Boolean(l.screentoneEnabled),
        screentoneLpi: l.screentoneLpi ?? 45,
        screentoneAngle: l.screentoneAngle ?? 45,
        screentoneDotScale: l.screentoneDotScale ?? 1,
        meta: sanitized.ok ? (sanitized.meta ?? null) : timing?.ok ? timing.meta : null,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Remap cel.ref if any animation cel references another layer ID
    for (const layer of createdLayers) {
      if (layer.meta?.cel?.ref && idMap.has(layer.meta.cel.ref)) {
        layer.meta = {
          ...layer.meta,
          cel: { ...layer.meta.cel, ref: idMap.get(layer.meta.cel.ref)! },
        };
      }
    }

    // Preserve exact tidied ascending non-mask order
    const ascendingOldIds = computeTidiedAscendingNonMaskIds(params.layers);
    const orderMap = new Map<string, number>();
    ascendingOldIds.forEach((oldId, idx) => {
      const newId = idMap.get(oldId);
      if (newId) orderMap.set(newId, (idx + 1) * 10);
    });
    for (const l of createdLayers) {
      const ord = orderMap.get(l.id);
      if (ord !== undefined) l.sortOrder = ord;
    }
    for (const l of createdLayers) {
      if (l.layerType === 'mask' && l.parentId) {
        const pOrder = orderMap.get(l.parentId);
        if (pOrder !== undefined) l.sortOrder = pOrder + 5;
      }
    }
    const tidiedLayers = tidyLayerModels(createdLayers).layers;

    const tilesByLayer: Record<string, Record<string, TileData>> = {};
    let seq = 1;
    for (const [oldId, tiles] of params.tilesByOldLayerId) {
      const newId = idMap.get(oldId);
      if (!newId || !tiles.length) continue;
      const map: Record<string, TileData> = {};
      for (const tile of tiles) {
        if (!tile) continue;
        map[`${tile.col}_${tile.row}`] = tile;
      }
      tilesByLayer[newId] = map;
      seq++;
    }

    const vectorsByLayer: Record<string, VectorStroke[]> = {};
    if (params.vectorsByOldLayerId) {
      for (const [oldId, strokes] of Object.entries(params.vectorsByOldLayerId)) {
        const newId = idMap.get(oldId);
        if (!newId || !strokes?.length) continue;
        vectorsByLayer[newId] = strokes.map((s) => ({ ...s, layerId: newId }));
        seq++;
      }
    }

    canvas.latestSeq = seq;
    const record: OfflineCanvasRecord = {
      canvas,
      layers: tidiedLayers,
      tilesByLayer,
      vectorsByLayer,
      seq,
      updatedAt: now,
    };

    this.records.set(canvasId, record);
    this.loadedTilesFromDb.add(canvasId);
    this.dirtyFullRewrite.add(canvasId);
    await this.persistEdit(record, false, 4500);
    return { canvas: { ...canvas }, layers: tidiedLayers.map((l) => ({ ...l })), idMap };
  }

  /**
   * 建立／同步 P2P 成員端本機畫布（保留與房主 1:1 一致的圖層 ID，並天然受本機 IndexedDB 防白畫保檔）
   */
  public async createP2PGuestCanvas(
    hostCanvas: CanvasModel,
    hostLayers: LayerModel[]
  ): Promise<{ canvas: CanvasModel; layers: LayerModel[] }> {
    await this.ensureInitialized();
    const now = Date.now();
    const canvasId = `local_p2p_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const canvas: CanvasModel = {
      ...hostCanvas,
      id: canvasId,
      ownerId: LOCAL_ARTIST_ID,
      latestSeq: hostCanvas.latestSeq || 1,
      createdAt: now,
      updatedAt: now,
    };
    const layers: LayerModel[] = hostLayers.map((l) => ({
      ...l,
      canvasId,
      ownerId: LOCAL_ARTIST_ID,
      isPublic: true,
      aclMode: 'shared_all',
    }));
    const record: OfflineCanvasRecord = {
      canvas,
      layers,
      tilesByLayer: {},
      vectorsByLayer: {},
      seq: canvas.latestSeq,
      updatedAt: now,
    };
    this.records.set(canvasId, record);
    this.loadedTilesFromDb.add(canvasId);
    await this.persistRecordNow(canvasId);
    return { canvas: { ...canvas }, layers: layers.map((l) => ({ ...l })) };
  }

  /**
   * 套用房主權威廣播的完整圖層樹至本機離線畫布
   */
  public replaceP2PLayers(canvasId: string, remoteLayers: LayerModel[]): LayerModel[] {
    if (!isLocalOfflineCanvasId(canvasId)) return remoteLayers;
    const rec = this.records.get(canvasId);
    if (!rec) return remoteLayers;
    const wasAnimation = this.hasAnimation(rec);
    const mapped: LayerModel[] = remoteLayers.map((l) => ({
      ...l,
      canvasId,
      // The room host decides who owns a layer (M0 ownership): keep its claim, default to everyone
      ownerId: l.ownerId ?? LOCAL_ARTIST_ID,
      isPublic: l.isPublic ?? true,
      aclMode: l.aclMode ?? 'shared_all',
    }));
    const validIds = new Set(mapped.map((l) => l.id));
    for (const lid of Object.keys(rec.tilesByLayer)) {
      if (!validIds.has(lid)) {
        delete rec.tilesByLayer[lid];
        delete rec.vectorsByLayer[lid];
      }
    }
    rec.layers = mapped;
    rec.updatedAt = Date.now();
    this.queueEdit(rec, wasAnimation);
    return mapped.map((l) => ({ ...l }));
  }

  private ensureRecord(canvasId: string): OfflineCanvasRecord {
    if (!isLocalOfflineCanvasId(canvasId)) {
      throw new Error(`Refusing to create offline canvas record for non-local id: ${canvasId}`);
    }
    let rec = this.records.get(canvasId);
    if (!rec) {
      const now = Date.now();
      const canvas: CanvasModel = {
        id: canvasId,
        ownerId: LOCAL_ARTIST_ID,
        title: '單機畫布',
        width: 2048,
        height: 2048,
        dpi: 300,
        bgColor: '#FFFFFF',
        accessMode: 'invite',
        inviteCode: null,
        roomPassHash: null,
        hasPassword: false,
        latestSeq: 1,
        createdAt: now,
        updatedAt: now,
      };
      const layer1: LayerModel = {
        id: `layer_${now}_1`,
        canvasId,
        parentId: null,
        ownerId: LOCAL_ARTIST_ID,
        ownerDisplayName: '本機畫師',
        name: currentTranslations().layers.defaultRasterName.replace('{n}', '1'),
        layerType: 'raster',
        blendMode: 'normal',
        opacity: 1,
        isVisible: true,
        isLocked: false,
        alphaLocked: false,
        clipToBelow: false,
        sortOrder: 10,
        aclMode: 'owner_only',
        isPublic: true,
        createdAt: now,
        updatedAt: now,
      };
      rec = {
        canvas,
        layers: [layer1],
        tilesByLayer: {},
        vectorsByLayer: {},
        seq: 1,
        updatedAt: now,
      };
      this.records.set(canvasId, rec);
      if (!this.metadataLoaded && typeof indexedDB !== 'undefined') {
        this.earlyVectors.set(rec, []);
        void this.ensureInitialized();
      }
      this.loadedTilesFromDb.add(canvasId);
    }
    return rec;
  }

  public async getCanvas(canvasId: string): Promise<CanvasDetailResponse> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    return {
      canvas: rec.canvas,
      myMembership: {
        canvasId,
        userId: LOCAL_ARTIST_ID,
        role: 'owner',
        canCreateLayer: true,
        canDeleteOtherLayer: true,
        canExport: true,
        canManageMembers: true,
        joinedAt: rec.canvas.createdAt,
      },
      layers: [...rec.layers].sort((a, b) => a.sortOrder - b.sortOrder),
    };
  }

  public async updateCanvas(canvasId: string, dto: UpdateCanvasDto & Pick<OfflineCanvas, 'exportFrame' | 'paperVisible'>): Promise<CanvasModel> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    const prevBgColor = rec.canvas.bgColor;
    if (dto.paperVisible !== undefined) rec.canvas.paperVisible = dto.paperVisible;
    if (dto.title !== undefined) rec.canvas.title = dto.title;
    if (dto.bgColor !== undefined) rec.canvas.bgColor = dto.bgColor;
    if (dto.exportFrame !== undefined) rec.canvas.exportFrame = dto.exportFrame;
    const now = Date.now();
    if (!this.bulkImporting.has(canvasId) && dto.bgColor !== undefined && dto.bgColor !== prevBgColor) {
      rec.seq += 1;
      rec.canvas.latestSeq = rec.seq;
      this.recordOfflineOp(canvasId, rec.seq, '__canvas__', 'CANVAS_BG', {
        prevBgColor,
        bgColor: dto.bgColor,
      }, now);
    }
    rec.canvas.updatedAt = now;
    rec.updatedAt = now;
    // A paused WebView may never execute the debounce timer or finish a pagehide flush.
    if ((dto.bgColor !== undefined || dto.paperVisible !== undefined) && !this.bulkImporting.has(canvasId)) {
      await this.persistRecordNow(canvasId);
      if (this.quotaRetryCanvases.has(canvasId)) throw new Error('Paper settings could not be saved: storage full.');
    } else {
      this.schedulePersist(canvasId);
    }
    return { ...rec.canvas };
  }

  /** Records a paper texture switch into offline replay history (coalescing rapid slider drags). */
  public recordPaperTextureChange(
    canvasId: string,
    prevPaper: Record<string, unknown>,
    paper: Record<string, unknown>,
  ): void {
    if (!isLocalOfflineCanvasId(canvasId) || this.bulkImporting.has(canvasId)) return;
    const rec = this.records.get(canvasId);
    if (!rec) return;
    const now = Date.now();
    const pending = this.pendingOpsByCanvas.get(canvasId);
    const last = pending && pending.length > 0 ? pending[pending.length - 1] : null;
    if (last && last.opType === 'PAPER_TEXTURE' && now - last.createdAt < 1000) {
      last.payload = { prevPaper: last.payload?.prevPaper ?? prevPaper, paper };
      last.createdAt = now;
      rec.updatedAt = now;
      this.schedulePersist(canvasId);
      return;
    }
    rec.seq += 1;
    rec.canvas.latestSeq = rec.seq;
    this.recordOfflineOp(canvasId, rec.seq, '__canvas__', 'PAPER_TEXTURE', { prevPaper, paper }, now);
    rec.updatedAt = now;
    this.schedulePersist(canvasId);
  }

  public async deleteCanvas(canvasId: string): Promise<void> {
    await this.ensureInitialized();
    this.records.delete(canvasId);
    this.filePaths.delete(canvasId);
    await this.deleteRecordFromDB(canvasId);
  }

  public async resizeCanvas(
    canvasId: string,
    width: number,
    height: number,
    offsetX: number = 0,
    offsetY: number = 0,
    dpi?: number,
    unit?: CanvasUnit,
    restore?: CanvasCut | null,
    convertToFixed = false,
  ): Promise<{ canvas: CanvasModel; cut: CanvasCut | null }> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    await this.ensureCanvasTilesLoaded(canvasId);
    let cut: CanvasCut | null = null;
    width = canvasDimension(width);
    height = canvasDimension(height);
    if (!Number.isSafeInteger(offsetX) || !Number.isSafeInteger(offsetY)) throw new RangeError('畫布位移必須是整數像素。');
    const keepInfinite = rec.canvas.canvasMode === 'infinite' && !convertToFixed;
    const sameDimensions = keepInfinite || (!convertToFixed && width === rec.canvas.width && height === rec.canvas.height && offsetX === 0 && offsetY === 0);
    const jobFor = (layer: LayerModel): LayerResizeJob | null => {
      const tiles = Object.values(rec.tilesByLayer[layer.id] || {});
      const vectorStrokes = rec.vectorsByLayer[layer.id] || [];
      const part = restore?.layers.find((p) => p.layerId === layer.id);
      const moves = !sameDimensions && (convertToFixed || layer.layerType !== 'adjustment') && (tiles.length > 0 || vectorStrokes.length > 0);
      if (!moves && !part) return null;
      return { layer: { layerId: layer.id, name: layer.name, tiles, vectorStrokes }, move: moves ? { offsetX, offsetY } : null, width, height, ...(part ? { part, kept: restore!.kept } : {}) };
    };
    // Repacking every tile of a big canvas takes a second or more: other threads do it
    const early = new Map(rec.layers.flatMap((layer) => { const job = jobFor(layer); return job ? [[layer.id, job] as const] : []; }));
    const ready = await resizeLayersOffThread([...early.values()]);
    if (this.records.get(canvasId) !== rec) throw new Error('Canvas was closed while it was being resized.');
    const before = { width: rec.canvas.width, height: rec.canvas.height, drawnLayers: new Set(rec.layers.filter((layer) => Object.keys(rec.tilesByLayer[layer.id] || {}).length > 0).map((layer) => layer.id)) };
    // From here to the save nothing waits: what changed in a layer meanwhile is taken from the layer as it is now
    const resized = rec.layers.flatMap((layer) => {
      const job = jobFor(layer);
      if (!job) return [];
      const was = early.get(layer.id), made = ready?.get(layer.id);
      const same = was && made && Boolean(was.move) === Boolean(job.move) && was.layer.tiles!.length === job.layer.tiles!.length && was.layer.tiles!.every((tile, i) => tile === job.layer.tiles![i])
        && was.layer.vectorStrokes!.length === job.layer.vectorStrokes!.length && was.layer.vectorStrokes!.every((stroke, i) => stroke === job.layer.vectorStrokes![i]);
      return [same ? made : resizeLayer(job)];
    });
    if (!sameDimensions) {
      cut = takeCanvasCut(rec.layers.filter((layer) => layer.layerType !== 'adjustment').map((layer) => ({
        layerId: layer.id, name: layer.name, tiles: Object.values(rec.tilesByLayer[layer.id] || {}), vectorStrokes: rec.vectorsByLayer[layer.id] || [],
      })), rec.canvas, { width, height, offsetX, offsetY });
      const move = { dx: offsetX, dy: offsetY, from: { width: rec.canvas.width, height: rec.canvas.height }, to: { width, height } };
      for (const layer of rec.layers) layer.meta = resizedLayerMeta(layer.meta, move) ?? layer.meta;
    }
    rec.canvas = {
      ...rec.canvas,
      ...(convertToFixed ? { canvasMode: 'fixed' as const, exportFrame: null } : {}),
      width,
      height,
      ...(dpi !== undefined ? { dpi: clampDpi(dpi) } : {}),
      ...(unit !== undefined ? { unit } : {}),
      updatedAt: Date.now(),
    };
    if (!sameDimensions) delete rec.thumbnail;
    rec.updatedAt = Date.now();
    for (const layer of resized) {
      rec.tilesByLayer[layer.layerId] = Object.fromEntries((layer.tiles ?? []).map((t) => [tileKey(t.col, t.row), detachOfflineTile(t)]));
      rec.vectorsByLayer[layer.layerId] = layer.vectorStrokes || [];
    }
    if (!sameDimensions) this.recordResizeOps(rec, before, offsetX, offsetY);
    this.dirtyFullRewrite.add(canvasId);
    await this.persistRecordNow(canvasId);
    return { canvas: { ...rec.canvas }, cut };
  }

  public async listLayers(canvasId: string): Promise<LayerModel[]> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    return rec.layers.map((l) => ({ ...l })).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  public async createLayer(canvasId: string, dto: CreateLayerDto): Promise<LayerModel> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    const layerType = dto.layerType === undefined ? 'raster' : dto.layerType;
    if (!LAYER_TYPES.includes(layerType)) throw new Error('圖層類型無效');
    const sanitized = sanitizeLayerMetaForType(layerType, dto.meta, { requireAdjustment: layerType === 'adjustment' });
    if (!sanitized.ok) throw new Error(sanitized.error);
    const now = Date.now();
    const sorted = [...rec.layers].sort((a, b) => a.sortOrder - b.sortOrder);

    let sortOrder = dto.sortOrder ?? (sorted.length > 0 ? sorted[sorted.length - 1].sortOrder + 10 : 10);

    if (layerType === 'mask' && dto.parentId) {
      const parent = sorted.find((l) => l.id === dto.parentId);
      if (parent) sortOrder = parent.sortOrder + 5;
    } else if (dto.aboveLayerId) {
      const idx = sorted.findIndex((l) => l.id === dto.aboveLayerId);
      if (idx !== -1) {
        sorted.splice(idx + 1, 0, null as unknown as LayerModel);
        sorted.forEach((item, i) => {
          if (item) item.sortOrder = (i + 1) * 10;
          else sortOrder = (i + 1) * 10;
        });
      }
    } else if (dto.belowLayerId) {
      const idx = sorted.findIndex((l) => l.id === dto.belowLayerId);
      if (idx !== -1) {
        sorted.splice(idx, 0, null as unknown as LayerModel);
        sorted.forEach((item, i) => {
          if (item) item.sortOrder = (i + 1) * 10;
          else sortOrder = (i + 1) * 10;
        });
      }
    }

    // Keep masks positioned at parent.sortOrder + 5
    for (const l of rec.layers) {
      if (l.layerType === 'mask' && l.parentId) {
        const p = rec.layers.find((x) => x.id === l.parentId);
        if (p) l.sortOrder = p.sortOrder + 5;
      }
    }

    const newLayer: LayerModel = {
      id: `layer_${now}_${Math.random().toString(36).slice(2, 7)}`,
      canvasId,
      parentId: dto.parentId ?? null,
      ownerId: LOCAL_ARTIST_ID,
      ownerDisplayName: '本機畫師',
      name: dto.name || '新圖層',
      layerType,
      blendMode: dto.blendMode || 'normal',
      opacity: dto.opacity ?? 1,
      isVisible: true,
      isLocked: false,
      alphaLocked: false,
      clipToBelow: false,
      sortOrder,
      aclMode: dto.aclMode || 'owner_only',
      isPublic: dto.isPublic ?? true,
      screentoneEnabled: dto.screentoneEnabled ?? false,
      screentoneLpi: dto.screentoneLpi ?? 45,
      screentoneAngle: dto.screentoneAngle ?? 45,
      screentoneDotScale: dto.screentoneDotScale ?? 1,
      meta: sanitized.meta ?? null,
      createdAt: now,
      updatedAt: now,
    };

    rec.layers.push(newLayer);
    rec.layers = tidyLayerModels(rec.layers).layers;
    rec.updatedAt = now;
    await this.persistEdit(rec);
    const saved = rec.layers.find((l) => l.id === newLayer.id) ?? newLayer;
    return { ...saved };
  }

  public async updateLayer(canvasId: string, layerId: string, dto: UpdateLayerDto): Promise<LayerModel> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    const target = rec.layers.find((l) => l.id === layerId);
    if (!target) throw new Error('找不到該圖層');
    const converted = convertLayerType(target, dto.layerType, dto.meta);
    const sanitized = converted ? sanitizeLayerMetaForType(converted.layerType, converted.meta)
      : dto.meta === undefined ? undefined : sanitizeLayerMetaForType(target.layerType, dto.meta);
    if (sanitized && !sanitized.ok) throw new Error(sanitized.error);
    const wasAnimation = Boolean(target.meta?.cel || target.meta?.animation);
    const prevIsVisible = target.isVisible;
    const prevOpacity = target.opacity;
    const prevBlendMode = target.blendMode;
    const now = Date.now();
    Object.assign(target, {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.blendMode !== undefined ? { blendMode: dto.blendMode } : {}),
      ...(dto.opacity !== undefined ? { opacity: dto.opacity } : {}),
      ...(dto.isVisible !== undefined ? { isVisible: dto.isVisible } : {}),
      ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
      ...(dto.alphaLocked !== undefined ? { alphaLocked: dto.alphaLocked } : {}),
      ...(dto.clipToBelow !== undefined ? { clipToBelow: dto.clipToBelow } : {}),
      ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}),
      ...(dto.aclMode !== undefined ? { aclMode: dto.aclMode } : {}),
      ...(dto.isPublic !== undefined ? { isPublic: dto.isPublic } : {}),
      ...(dto.screentoneEnabled !== undefined ? { screentoneEnabled: dto.screentoneEnabled } : {}),
      ...(dto.screentoneLpi !== undefined ? { screentoneLpi: dto.screentoneLpi } : {}),
      ...(dto.screentoneAngle !== undefined ? { screentoneAngle: dto.screentoneAngle } : {}),
      ...(dto.screentoneDotScale !== undefined ? { screentoneDotScale: dto.screentoneDotScale } : {}),
      ...(converted ? { layerType: converted.layerType } : {}),
      ...(sanitized ? { meta: sanitized.meta } : {}),
      updatedAt: now,
    });
    if (dto.parentId !== undefined || dto.sortOrder !== undefined) {
      rec.layers = tidyLayerModels(rec.layers).layers;
    }
    const visChanged = dto.isVisible !== undefined && dto.isVisible !== prevIsVisible;
    const opacityChanged = dto.opacity !== undefined && dto.opacity !== prevOpacity;
    const blendChanged = dto.blendMode !== undefined && dto.blendMode !== prevBlendMode;
    if (!this.bulkImporting.has(canvasId) && target.layerType !== 'mask' && (visChanged || opacityChanged || blendChanged)) {
      rec.seq += 1;
      rec.canvas.latestSeq = rec.seq;
      this.recordOfflineOp(canvasId, rec.seq, layerId, 'LAYER_META', {
        ...(visChanged ? { prevIsVisible, isVisible: dto.isVisible } : {}),
        ...(opacityChanged ? { prevOpacity, opacity: dto.opacity } : {}),
        ...(blendChanged ? { prevBlendMode, blendMode: dto.blendMode } : {}),
      }, now);
    }
    rec.updatedAt = now;
    await this.persistEdit(rec, wasAnimation);
    const saved = rec.layers.find((l) => l.id === layerId) ?? target;
    return { ...saved };
  }

  public async deleteLayer(
    canvasId: string,
    layerId: string,
    withContents = false
  ): Promise<{ deletedIds?: string[]; liftedIds?: string[] }> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    const target = rec.layers.find((l) => l.id === layerId);
    if (!target) return { deletedIds: [], liftedIds: [] };

    const wasAnimation = this.hasAnimation(rec);
    const deletedIds: string[] = [layerId];
    const liftedIds: string[] = [];

    if (target.layerType === 'group') {
      if (withContents) {
        const collectChildren = (parentId: string) => {
          for (const l of rec.layers) {
            if (l.parentId === parentId && !deletedIds.includes(l.id)) {
              deletedIds.push(l.id);
              collectChildren(l.id);
            }
          }
        };
        collectChildren(layerId);
      } else {
        for (const l of rec.layers) {
          if (l.parentId === layerId && l.layerType !== 'mask') {
            l.parentId = target.parentId ?? null;
            liftedIds.push(l.id);
          }
        }
      }
    }

    // Also remove masks attached to any deleted layer
    for (const l of rec.layers) {
      if (l.layerType === 'mask' && l.parentId && deletedIds.includes(l.parentId) && !deletedIds.includes(l.id)) {
        deletedIds.push(l.id);
      }
    }

    const gone = new Set(deletedIds);
    rec.layers = tidyLayerModels(rec.layers.filter((l) => !gone.has(l.id))).layers;
    let delSet = this.deletedLayersByCanvas.get(canvasId);
    if (!delSet) {
      delSet = new Set();
      this.deletedLayersByCanvas.set(canvasId, delSet);
    }
    for (const id of deletedIds) {
      delete rec.tilesByLayer[id];
      delete rec.vectorsByLayer[id];
      delSet.add(id);
    }
    const dirtyMap = this.dirtyTileOps.get(canvasId);
    if (dirtyMap) {
      for (const [k, v] of dirtyMap.entries()) {
        if (gone.has(v.layerId)) dirtyMap.delete(k);
      }
    }
    rec.updatedAt = Date.now();
    await this.persistEdit(rec, wasAnimation);
    return { deletedIds, liftedIds };
  }

  public async reorderLayers(canvasId: string, layerIds: string[]): Promise<LayerModel[]> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    const orderMap = new Map(layerIds.map((id, idx) => [id, (idx + 1) * 10]));
    for (const l of rec.layers) {
      const order = orderMap.get(l.id);
      if (order !== undefined) {
        l.sortOrder = order;
      } else if (l.layerType === 'mask' && l.parentId) {
        const pOrder = orderMap.get(l.parentId);
        if (pOrder !== undefined) l.sortOrder = pOrder + 5;
      }
    }
    rec.layers = tidyLayerModels(rec.layers).layers;
    rec.updatedAt = Date.now();
    await this.persistEdit(rec);
    return rec.layers.map((l) => ({ ...l }));
  }

  public async writeLayerTiles(canvasId: string, layerId: string, tiles: TileData[]): Promise<number> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    if (rec.layers.find((l) => l.id === layerId)?.layerType === 'adjustment') throw new Error(ADJUSTMENT_PIXEL_WRITE_ERROR);
    this.storeLayerTiles(rec, layerId, tiles);
    rec.seq += 1;
    rec.canvas.latestSeq = rec.seq;
    rec.updatedAt = Date.now();
    await this.persistEdit(rec);
    return rec.seq;
  }

  public async writeLayerVectors(canvasId: string, layerId: string, vectorAdded: VectorStroke[]): Promise<void> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    if (rec.layers.find((l) => l.id === layerId)?.layerType === 'adjustment') throw new Error(ADJUSTMENT_PIXEL_WRITE_ERROR);
    const list = rec.vectorsByLayer[layerId] || (rec.vectorsByLayer[layerId] = []);
    for (const s of vectorAdded) {
      const idx = list.findIndex((x) => x.id === s.id);
      if (idx >= 0) list[idx] = s;
      else list.push(s);
    }
    rec.seq += 1;
    rec.canvas.latestSeq = rec.seq;
    rec.updatedAt = Date.now();
    await this.persistEdit(rec);
  }

  public recordLocalStroke(canvasId: string, countStroke: boolean = true): { strokeCount: number; drawTimeMs: number } {
    const rec = this.ensureRecord(canvasId);
    const now = Date.now();
    let clock = this.drawClocks.get(canvasId);
    if (!clock) {
      clock = { lastOpAt: 0, drawTimeMs: rec.drawTimeMs ?? 0 };
      this.drawClocks.set(canvasId, clock);
    }
    const gap = now - clock.lastOpAt;
    if (clock.lastOpAt > 0 && gap > 0 && gap <= DRAW_TIME_MAX_GAP_MS) {
      clock.drawTimeMs += gap;
    }
    clock.lastOpAt = now;
    rec.drawTimeMs = clock.drawTimeMs;
    if (countStroke) {
      rec.strokeCount = (rec.strokeCount ?? 0) + 1;
    }
    this.schedulePersist(canvasId);
    return {
      strokeCount: rec.strokeCount ?? 0,
      drawTimeMs: rec.drawTimeMs ?? 0,
    };
  }

  public getCanvasTelemetry(canvasId: string): { strokeCount: number; drawTimeMs: number } {
    const rec = this.records.get(canvasId);
    const clock = this.drawClocks.get(canvasId);
    return {
      strokeCount: rec?.strokeCount ?? 0,
      drawTimeMs: clock?.drawTimeMs ?? rec?.drawTimeMs ?? 0,
    };
  }

  /** Fires on every stroke or pixel edit of an offline canvas (crash recovery notes which ones were being worked on) */
  public subscribeEdits(cb: (canvasId: string) => void): () => void {
    this.editListeners.add(cb);
    return () => { this.editListeners.delete(cb); };
  }

  /** When and as what a canvas was last stored, or null when this device does not have it */
  public async getSavedInfo(canvasId: string): Promise<{ title: string; updatedAt: number } | null> {
    await this.ensureInitialized();
    const rec = this.records.get(canvasId);
    return rec ? { title: rec.canvas.title, updatedAt: rec.updatedAt } : null;
  }

  /** Full copy under a new id, not linked to the project file of the original */
  public async duplicateCanvas(canvasId: string, title: string): Promise<{ canvas: CanvasModel; idMap: Map<string, string> }> {
    await this.ensureInitialized();
    await this.ensureCanvasTilesLoaded(canvasId);
    const rec = this.records.get(canvasId);
    if (!rec) throw new Error('Offline canvas not found.');
    const { canvas, idMap } = await this.bulkRestoreProject({
      canvas: { ...rec.canvas, title },
      layers: rec.layers,
      tilesByOldLayerId: new Map(Object.entries(rec.tilesByLayer).map(([id, tiles]) => [id, Object.values(tiles)])),
      vectorsByOldLayerId: rec.vectorsByLayer,
    });
    const copy = this.records.get(canvas.id);
    if (copy && rec.thumbnail) copy.thumbnail = rec.thumbnail;
    await this.persistRecordNow(canvas.id);
    return { canvas, idMap };
  }

  private recordOfflineOp(
    canvasId: string,
    seq: number,
    layerId: string,
    opType: string,
    payload: any,
    createdAt: number
  ) {
    const row: OfflineOpRow = {
      id: `${canvasId}\0${String(seq).padStart(10, '0')}`,
      canvasId,
      seq,
      userId: LOCAL_ARTIST_ID,
      layerId,
      opType,
      payload: slimOfflineOpPayload(payload),
      createdAt,
    };
    this.editListeners.forEach((cb) => cb(canvasId));
    const pending = this.pendingOpsByCanvas.get(canvasId) ?? [];
    pending.push(row);
    this.pendingOpsByCanvas.set(canvasId, pending);
    const cached = this.opsByCanvas.get(canvasId);
    if (cached) {
      cached.push(row);
    } else if (typeof indexedDB === 'undefined') {
      this.opsByCanvas.set(canvasId, [row]);
    }
  }

  /**
   * The replay's older tiles were cut for the old canvas size (see engine/replayResize.ts): writes every
   * layer as it is after the change, so later strokes line up with what was there before.
   */
  private recordResizeOps(rec: OfflineCanvasRecord, before: { width: number; height: number; drawnLayers: ReadonlySet<string> }, dx: number, dy: number) {
    // Nothing recorded yet: the first edit writes the picture as it is then
    if (rec.needsBaseSnapshot) return;
    const { id: canvasId, width, height } = rec.canvas;
    const now = Date.now();
    const resize = { id: rec.seq + 1, dx: Math.trunc(dx), dy: Math.trunc(dy), fromW: before.width, fromH: before.height };
    for (const layer of rec.layers) {
      if (layer.layerType === 'mask' || layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
      const tiles = Object.values(rec.tilesByLayer[layer.id] || {});
      if (!tiles.length && !before.drawnLayers.has(layer.id)) continue;
      rec.seq += 1;
      rec.canvas.latestSeq = rec.seq;
      this.recordOfflineOp(canvasId, rec.seq, layer.id, 'TILE_PATCH', { tiles, resize }, now);
    }
  }

  private async loadCanvasOps(canvasId: string): Promise<OfflineOpRow[]> {
    if (this.loadedOpsFromDb.has(canvasId)) {
      return this.opsByCanvas.get(canvasId) ?? [];
    }
    const db = await this.getDB();
    let dbRows: OfflineOpRow[] = [];
    if (db && db.objectStoreNames.contains(IDB_OPS_STORE)) {
      dbRows = await new Promise<OfflineOpRow[]>((resolve) => {
        try {
          const tx = db.transaction([IDB_OPS_STORE], 'readonly');
          const req = tx.objectStore(IDB_OPS_STORE).index('by_canvas').getAll(IDBKeyRange.only(canvasId));
          req.onsuccess = () => resolve((req.result || []) as OfflineOpRow[]);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    }
    const bySeq = new Map<number, OfflineOpRow>();
    for (const r of dbRows) bySeq.set(r.seq, r);
    for (const r of this.opsByCanvas.get(canvasId) ?? []) bySeq.set(r.seq, r);
    for (const r of this.pendingOpsByCanvas.get(canvasId) ?? []) bySeq.set(r.seq, r);
    const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
    this.opsByCanvas.set(canvasId, merged);
    this.loadedOpsFromDb.add(canvasId);
    return merged;
  }

  private applyVectorEdit(rec: OfflineCanvasRecord, layerId: string, payload: any) {
    if (Array.isArray(payload.vectorReplaced)) {
      rec.vectorsByLayer[layerId] = [...payload.vectorReplaced];
    } else {
      let list = rec.vectorsByLayer[layerId] || (rec.vectorsByLayer[layerId] = []);
      const removed = payload.vectorRemovedIds ?? payload.vectorRemoved;
      if (Array.isArray(removed) && removed.length > 0) {
        const rm = new Set(removed as string[]);
        list = list.filter((s) => !rm.has(s.id));
        rec.vectorsByLayer[layerId] = list;
      }
      if (Array.isArray(payload.vectorAdded) && payload.vectorAdded.length > 0) {
        for (const s of payload.vectorAdded as VectorStroke[]) {
          const idx = list.findIndex((x) => x.id === s.id);
          if (idx >= 0) list[idx] = s;
          else list.push(s);
        }
      }
    }
  }

  public commitLocalOp(canvasId: string, layerId: string, opType: string, payload: any): number {
    if (!isLocalOfflineCanvasId(canvasId)) return 0;
    const rec = this.ensureRecord(canvasId);
    const layerType = rec.layers.find((l) => l.id === layerId)?.layerType;
    if (layerType === 'adjustment' && isPixelOrVectorOp(opType || 'STROKE', payload)) {
      throw new Error(ADJUSTMENT_PIXEL_WRITE_ERROR);
    }
    if (rec.needsBaseSnapshot) this.flushDeferredBaseSnapshotSync(canvasId, rec);
    let storedPayload = payload;
    if (layerType !== 'adjustment' && payload && typeof payload === 'object') {
      if (Array.isArray(payload.tiles)) {
        storedPayload = { ...payload, tiles: this.storeLayerTiles(rec, layerId, payload.tiles) };
      }
      if (payload.vectorStroke && !payload.vectorAdded) payload = { ...payload, vectorAdded: [payload.vectorStroke] };
      if (payload.vectorReplaced || payload.vectorAdded || payload.vectorRemovedIds || payload.vectorRemoved) {
        this.applyVectorEdit(rec, layerId, payload);
        this.earlyVectors.get(rec)?.push(record => this.applyVectorEdit(record, layerId, payload));
      }
    }
    const now = Date.now();
    rec.seq += 1;
    rec.canvas.latestSeq = rec.seq;
    rec.updatedAt = now;
    if (layerType === 'mask' && storedPayload && typeof storedPayload === 'object' && !Array.isArray(storedPayload)) {
      storedPayload = { ...storedPayload, layerType: 'mask' };
    }
    this.recordOfflineOp(canvasId, rec.seq, layerId, opType || 'STROKE', storedPayload, now);
    this.queueEdit(rec);
    return rec.seq;
  }

  public commitLocalTilePatch(
    canvasId: string,
    layerId: string,
    tiles: TileData[],
    actionDesc?: string,
    isUndo?: boolean,
    layerType?: string
  ): number {
    if (!isLocalOfflineCanvasId(canvasId)) return 0;
    const rec = this.ensureRecord(canvasId);
    const targetType = rec.layers.find((l) => l.id === layerId)?.layerType;
    if (targetType === 'adjustment') throw new Error(ADJUSTMENT_PIXEL_WRITE_ERROR);
    if (rec.needsBaseSnapshot) this.flushDeferredBaseSnapshotSync(canvasId, rec);
    const storedTiles = this.storeLayerTiles(rec, layerId, tiles);
    const now = Date.now();
    rec.seq += 1;
    rec.canvas.latestSeq = rec.seq;
    rec.updatedAt = now;
    const isMask = layerType === 'mask' || targetType === 'mask';
    this.recordOfflineOp(
      canvasId,
      rec.seq,
      layerId,
      'TILE_PATCH',
      {
        tiles: storedTiles,
        ...(typeof actionDesc === 'string' ? { actionDesc } : {}),
        ...(typeof isUndo === 'boolean' ? { isUndo } : {}),
        ...(isMask ? { layerType: 'mask' } : {}),
      },
      now
    );
    this.queueEdit(rec);
    return rec.seq;
  }

  public async getSnapshot(canvasId: string): Promise<{ bundle: { seq: number; layers: LayerTileSnapshot[] } }> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    await this.ensureCanvasTilesLoaded(canvasId);
    const layers: LayerTileSnapshot[] = rec.layers.map((l) => ({
      layerId: l.id,
      name: l.name,
      tiles: Object.values(rec.tilesByLayer[l.id] || {}),
      vectorStrokes: rec.vectorsByLayer[l.id] || [],
    }));
    return {
      bundle: {
        seq: rec.seq,
        layers,
      },
    };
  }

  public async getOpsSince(canvasId: string, sinceSeq: number = 0): Promise<{ ops: any[]; latestSeq: number }> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    if (sinceSeq >= rec.seq) return { ops: [], latestSeq: rec.seq };
    const rows = await this.loadCanvasOps(canvasId);
    const ops = rows.filter((r) => r.seq > sinceSeq);
    return { ops, latestSeq: rec.seq };
  }

  /** Every replay op of a solo canvas, oldest first, for writing into its .lumina file */
  public async getHistoryOpsForExport(canvasId: string): Promise<Array<{ seq: number; layerId: string; opType: string; createdAt: number; payload: any }>> {
    if (!isLocalOfflineCanvasId(canvasId)) return [];
    await this.ensureInitialized();
    const rows = await this.loadCanvasOps(canvasId);
    if (rows.length > 0) {
      return rows.map(({ seq, layerId, opType, createdAt, payload }) => ({ seq, layerId, opType, createdAt, payload }));
    }
    const rec = this.records.get(canvasId);
    if (!rec?.needsBaseSnapshot) return [];
    await this.ensureCanvasTilesLoaded(canvasId);
    const now = rec.updatedAt || Date.now();
    const synthesized: Array<{ seq: number; layerId: string; opType: string; createdAt: number; payload: any }> = [];
    let synthSeq = 0;
    for (const l of rec.layers) {
      if (l.layerType === 'mask' || l.layerType === 'group' || l.layerType === 'adjustment') continue;
      const tiles = Object.values(rec.tilesByLayer[l.id] || {});
      if (!tiles.length) continue;
      synthSeq += 1;
      synthesized.push({ seq: synthSeq, layerId: l.id, opType: 'TILE_PATCH', createdAt: now, payload: { tiles, actionDesc: '開啟專案檔' } });
    }
    return synthesized;
  }

  /**
   * Marks an opened file (without replay history) to record its base snapshot ops lazily on the
   * first actual edit instead of duplicating every layer's tiles into IndexedDB during file open.
   */
  public deferBaseSnapshotOps(canvasId: string): void {
    if (!isLocalOfflineCanvasId(canvasId)) return;
    const rec = this.ensureRecord(canvasId);
    rec.needsBaseSnapshot = true;
    this.schedulePersist(canvasId);
  }

  private flushDeferredBaseSnapshotSync(canvasId: string, rec: OfflineCanvasRecord): number {
    if (!rec.needsBaseSnapshot) return 0;
    rec.needsBaseSnapshot = false;
    const now = Date.now();
    let count = 0;
    for (const l of rec.layers) {
      if (l.layerType === 'mask' || l.layerType === 'group' || l.layerType === 'adjustment') continue;
      const tiles = Object.values(rec.tilesByLayer[l.id] || {});
      if (!tiles.length) continue;
      rec.seq += 1;
      this.recordOfflineOp(canvasId, rec.seq, l.id, 'TILE_PATCH', { tiles, actionDesc: '開啟專案檔' }, now);
      count += 1;
    }
    if (count) {
      rec.canvas.latestSeq = rec.seq;
    }
    return count;
  }

  /**
   * Appends replay ops carried in by a project file (already mapped to this canvas's layer ids) so
   * the replay continues from where the other device left off. They get this canvas's next seqs.
   */
  public async importHistoryOps(
    canvasId: string,
    ops: ReadonlyArray<{ layerId: string; opType: string; createdAt: number; payload: any }>,
  ): Promise<number> {
    if (!isLocalOfflineCanvasId(canvasId) || ops.length === 0) return 0;
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    rec.needsBaseSnapshot = false;
    for (const op of ops) {
      rec.seq += 1;
      this.recordOfflineOp(canvasId, rec.seq, op.layerId, op.opType || 'STROKE', op.payload, op.createdAt || Date.now());
    }
    rec.canvas.latestSeq = rec.seq;
    this.schedulePersist(canvasId);
    return ops.length;
  }

  /**
   * A file opened without replay history starts its replay from what it held: one op per layer with
   * its pixels (vector layers included, as drawn), so the replay of later strokes has the opened picture under them.
   */
  public async recordBaseSnapshotOps(canvasId: string): Promise<number> {
    if (!isLocalOfflineCanvasId(canvasId)) return 0;
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    await this.ensureCanvasTilesLoaded(canvasId);
    rec.needsBaseSnapshot = true;
    const count = this.flushDeferredBaseSnapshotSync(canvasId, rec);
    if (count) this.schedulePersist(canvasId);
    return count;
  }

  public async getTimeLapseOps(canvasId: string): Promise<{
    ops: any[];
    latestSeq: number;
    participants: Record<string, { userId: string; displayName: string; avatarUrl: string | null }>;
  }> {
    await this.ensureInitialized();
    const rec = this.ensureRecord(canvasId);
    let ops: any[] = await this.loadCanvasOps(canvasId);
    // Pre-upgrade offline artworks have current tiles without stored op history: provide a snapshot fallback op
    if (ops.length === 0) {
      await this.ensureCanvasTilesLoaded(canvasId);
      let synthSeq = 0;
      const synthesized: any[] = [];
      for (const l of rec.layers) {
        if (l.layerType === 'mask') continue;
        const tiles = Object.values(rec.tilesByLayer[l.id] || {});
        const vectors = rec.vectorsByLayer[l.id] || [];
        if (tiles.length === 0 && vectors.length === 0) continue;
        synthSeq += 1;
        synthesized.push({
          canvasId,
          seq: synthSeq,
          userId: LOCAL_ARTIST_ID,
          layerId: l.id,
          opType: 'TILE_PATCH',
          payload: { tiles, ...(vectors.length ? { vectorAdded: vectors } : {}) },
          createdAt: rec.updatedAt || Date.now(),
        });
      }
      ops = synthesized;
    }
    return {
      ops,
      latestSeq: rec.seq,
      participants: {
        [LOCAL_ARTIST_ID]: {
          userId: LOCAL_ARTIST_ID,
          displayName: '本地畫師',
          avatarUrl: null,
        },
      },
    };
  }
}

export const OfflineSessionStore = new OfflineSessionStoreImpl();
