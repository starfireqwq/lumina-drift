/**
 * Long-film disk-backed compressed playback frame cache (A4.2).
 *
 * Reuses the TileSwapBackend pattern from `ColdTileDiskSwap.ts` and LZ4 codec from
 * `@atelier/shared`:
 * - Stores overflow proxy frames compressed with LZ4 in OPFS (preferred) or IndexedDB
 * - Configurable disk budget persisted in localStorage (0 = off, desktop default 1024 MB)
 * - Automatic graceful fallback to RAM-only mode on QuotaExceededError / write errors
 * - Fine-grained invalidation by layer ID & version so editing 1 frame only drops affected frames
 * - Pure helpers for idle next-shot prefetch and film-playback shot-switch prewarm planning
 */

import { compressTileBuffer, decompressTileBuffer, type StoredTileCompression } from '@atelier/shared';
import type { TileSwapBackend, TileSwapBackendKind } from './ColdTileDiskSwap';

const MIB = 1024 * 1024;

export const DISK_CACHE_STORE_KEY = 'atelier_anim_disk_cache_mb';
export const DISK_CACHE_OPTIONS_MB_DESKTOP = [0, 256, 512, 1024, 2048, 4096] as const;
export const DISK_CACHE_OPTIONS_MB_CONSTRAINED = [0, 128, 256, 512] as const;
export const DISK_CACHE_DEFAULT_MB = { constrained: 256, desktop: 1024 } as const;

const MAGIC = 0x4346444c; // 'LDFC' little-endian
const FORMAT_VERSION = 1;
const HEADER_BYTES = 20;

export function loadDiskCacheLimitMb(constrained = false): number {
  const fallback = constrained ? DISK_CACHE_DEFAULT_MB.constrained : DISK_CACHE_DEFAULT_MB.desktop;
  const maxMb = constrained ? 512 : 4096;
  try {
    const raw = globalThis.localStorage?.getItem(DISK_CACHE_STORE_KEY);
    if (raw === null || raw === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return Math.min(maxMb, Math.round(parsed));
  } catch {
    return fallback;
  }
}

export function saveDiskCacheLimitMb(mb: number): void {
  const safe = Math.max(0, Math.round(Number(mb) || 0));
  try {
    globalThis.localStorage?.setItem(DISK_CACHE_STORE_KEY, String(safe));
  } catch {
    // storage blocked: kept for this session
  }
}

/** Encodes raw RGBA bytes with magic header + LZ4 (falls back to raw if incompressible). */
export function encodeCompressedFrame(
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const { compression, data } = compressTileBuffer(rgba, 'lz4');
  const compByte = compression === 'lz4' ? 1 : 0;
  const out = new Uint8Array(HEADER_BYTES + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  out[4] = FORMAT_VERSION;
  out[5] = compByte;
  view.setUint16(6, 0, true);
  view.setUint32(8, w, true);
  view.setUint32(12, h, true);
  view.setUint32(16, rgba.byteLength, true);
  out.set(data, HEADER_BYTES);
  return out;
}

/** Decodes an LDFC frame buffer back into width, height, and raw RGBA pixels. */
export function decodeCompressedFrame(
  encoded: Uint8Array,
): { width: number; height: number; rgba: Uint8Array } | null {
  if (encoded.byteLength < HEADER_BYTES) return null;
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  if (view.getUint32(0, true) !== MAGIC) return null;
  if (encoded[4] !== FORMAT_VERSION) return null;
  const compression: StoredTileCompression = encoded[5] === 1 ? 'lz4' : 'raw';
  const width = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  const rawLen = view.getUint32(16, true);
  if (width === 0 || height === 0 || rawLen !== width * height * 4) return null;
  const body = encoded.subarray(HEADER_BYTES);
  try {
    const rgba = compression === 'lz4' ? decompressTileBuffer(body, 'lz4', rawLen) : body.slice();
    if (rgba.byteLength !== rawLen) return null;
    return { width, height, rgba };
  } catch {
    return null;
  }
}

function hashStorageKey(key: string): string {
  // Fast deterministic FNV-1a 64-bit hex to stay filesystem/IDB safe for arbitrary picture keys
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `f_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

interface OpfsDirLike {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<OpfsDirLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(d: Uint8Array): Promise<void>; close(): Promise<void> }>;
    getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  }>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
}

/** Dedicated OPFS backend isolated from ColdTileDiskSwap directory. */
export class OpfsFrameCacheBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'opfs';
  private dirPromise: Promise<OpfsDirLike> | null = null;

  private getDir(): Promise<OpfsDirLike> {
    if (!this.dirPromise) {
      this.dirPromise = (async () => {
        const storage = (globalThis.navigator as { storage?: { getDirectory?: () => Promise<OpfsDirLike> } })?.storage;
        if (!storage?.getDirectory) throw new Error('OPFS unavailable');
        const root = await storage.getDirectory();
        return root.getDirectoryHandle('lumina-anim-frame-cache', { create: true });
      })();
    }
    return this.dirPromise;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const dir = await this.getDir();
    const fh = await dir.getFileHandle(hashStorageKey(key), { create: true });
    const writable = await fh.createWritable();
    await writable.write(data);
    await writable.close();
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const dir = await this.getDir();
      const fh = await dir.getFileHandle(hashStorageKey(key));
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const dir = await this.getDir();
      await dir.removeEntry(hashStorageKey(key));
    } catch {
      // ignore missing entries
    }
  }

  async clear(): Promise<void> {
    try {
      const storage = (globalThis.navigator as { storage?: { getDirectory?: () => Promise<OpfsDirLike> } })?.storage;
      if (!storage?.getDirectory) return;
      const root = await storage.getDirectory();
      await root.removeEntry('lumina-anim-frame-cache', { recursive: true });
    } catch {
      // ignore missing dir
    } finally {
      this.dirPromise = null;
    }
  }
}

/** Dedicated IndexedDB fallback backend for environments without OPFS. */
export class IndexedDbFrameCacheBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'indexeddb';
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName = 'lumina_anim_frame_cache_v1';
  private readonly storeName = 'frames';

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('IndexedDB unavailable'));
          return;
        }
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('Failed to open frame cache DB'));
      });
    }
    return this.dbPromise;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).put(data, hashStorageKey(key));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Frame cache IDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Frame cache IDB write aborted'));
    });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const db = await this.getDb();
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readonly');
      const req = tx.objectStore(this.storeName).get(hashStorageKey(key));
      req.onsuccess = () => {
        const res = req.result;
        if (res instanceof Uint8Array) resolve(res);
        else if (res instanceof ArrayBuffer) resolve(new Uint8Array(res));
        else resolve(null);
      };
      req.onerror = () => reject(req.error ?? new Error('Frame cache IDB read failed'));
    });
  }

  async delete(key: string): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).delete(hashStorageKey(key));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  }

  async clear(): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  }
}

export class NullFrameCacheBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'none';
  async put(): Promise<void> { throw new Error('No persistent disk cache backend available'); }
  async get(): Promise<Uint8Array | null> { return null; }
  async delete(): Promise<void> {}
  async clear(): Promise<void> {}
}

export function createDefaultFrameCacheBackend(): TileSwapBackend {
  const nav = (globalThis as { navigator?: { storage?: { getDirectory?: unknown } } }).navigator;
  if (nav?.storage && typeof nav.storage.getDirectory === 'function') {
    return new OpfsFrameCacheBackend();
  }
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDbFrameCacheBackend();
  }
  return new NullFrameCacheBackend();
}

export interface DiskFrameCacheEntryMeta {
  key: string;
  width: number;
  height: number;
  compressedBytes: number;
  rawBytes: number;
  layerVersions?: Map<string, string>;
  frames: Set<number>;
  lastAccessSeq: number;
}

export interface AnimationDiskFrameCacheStats {
  backendKind: TileSwapBackendKind;
  enabled: boolean;
  degraded: boolean;
  degradedReason: string | null;
  entries: number;
  frames: number;
  usedBytes: number;
  rawBytes: number;
  budgetBytes: number;
  hits: number;
  misses: number;
  spills: number;
  restores: number;
  evictions: number;
}

export interface AnimationDiskFrameCacheOptions {
  backend?: TileSwapBackend;
  budgetBytes?: number;
  onDegraded?: (reason: string) => void;
}

/**
 * LZ4-compressed disk overflow cache for long-film animation proxy frames.
 * Maintains frame -> picture-key bindings, layer version metadata, LRU / anchor-distance
 * eviction, and automatic fallback to RAM-only mode when disk quota is exhausted.
 */
export class AnimationDiskFrameCache {
  private readonly backend: TileSwapBackend;
  private budgetBytes: number;
  private readonly onDegraded?: (reason: string) => void;
  private entries = new Map<string, DiskFrameCacheEntryMeta>();
  private frameKeys = new Map<number, string>();
  private usedBytes = 0;
  private rawBytes = 0;
  private accessSeq = 0;
  private degraded = false;
  private degradedReason: string | null = null;
  private hits = 0;
  private misses = 0;
  private spills = 0;
  private restores = 0;
  private evictions = 0;
  private listeners = new Set<() => void>();

  constructor(opts: AnimationDiskFrameCacheOptions = {}) {
    this.backend = opts.backend ?? createDefaultFrameCacheBackend();
    this.budgetBytes = Math.max(0, opts.budgetBytes ?? DISK_CACHE_DEFAULT_MB.desktop * MIB);
    this.onDegraded = opts.onDegraded;
  }

  get isEnabled(): boolean {
    return this.budgetBytes > 0 && this.backend.kind !== 'none' && !this.degraded;
  }

  get isDegraded(): boolean {
    return this.degraded;
  }

  setBudgetBytes(bytes: number): void {
    this.budgetBytes = Math.max(0, Math.floor(bytes));
    if (this.budgetBytes === 0) {
      void this.clear();
      return;
    }
    void this.evictOver(this.budgetBytes);
    this.emit();
  }

  /** Attempts to recover from degraded mode (e.g. after user frees disk space). */
  resetDegraded(): void {
    if (!this.degraded) return;
    this.degraded = false;
    this.degradedReason = null;
    this.emit();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }

  private markDegraded(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    if (!this.degraded) {
      this.degraded = true;
      this.degradedReason = msg;
      this.onDegraded?.(msg);
      this.emit();
    }
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  isFrameCached(frame: number): boolean {
    const k = this.frameKeys.get(frame);
    return k !== undefined && this.entries.has(k);
  }

  cachedFrames(): number[] {
    const out: number[] = [];
    for (const [frame, key] of this.frameKeys) {
      if (this.entries.has(key)) out.push(frame);
    }
    return out.sort((a, b) => a - b);
  }

  frameKey(frame: number): string | undefined {
    const k = this.frameKeys.get(frame);
    return k !== undefined && this.entries.has(k) ? k : undefined;
  }

  bindFrame(frame: number, key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const prevKey = this.frameKeys.get(frame);
    if (prevKey === key) return;
    if (prevKey !== undefined) {
      this.entries.get(prevKey)?.frames.delete(frame);
    }
    this.frameKeys.set(frame, key);
    entry.frames.add(frame);
    this.emit();
  }

  /**
   * Compresses and writes a proxy frame to disk. Returns false (without throwing)
   * if disk cache is disabled, degraded, or runs out of space.
   */
  async spill(
    key: string,
    width: number,
    height: number,
    rgba: Uint8Array,
    opts?: {
      frames?: Iterable<number>;
      layerVersions?: ReadonlyMap<string, string>;
      anchorFrame?: number;
    },
  ): Promise<boolean> {
    if (!this.isEnabled) return false;
    const encoded = encodeCompressedFrame(width, height, rgba);
    if (encoded.byteLength > this.budgetBytes) return false;

    const existing = this.entries.get(key);
    const needed = Math.max(0, encoded.byteLength - (existing?.compressedBytes ?? 0));
    if (this.usedBytes + needed > this.budgetBytes) {
      await this.evictOver(Math.max(0, this.budgetBytes - encoded.byteLength), opts?.anchorFrame, key);
    }

    try {
      await this.backend.put(key, encoded);
    } catch (err) {
      this.markDegraded(err);
      return false;
    }

    const boundFrames = new Set<number>(existing?.frames ?? []);
    if (opts?.frames) {
      for (const f of opts.frames) boundFrames.add(f);
    }

    if (existing) {
      this.usedBytes -= existing.compressedBytes;
      this.rawBytes -= existing.rawBytes;
    }

    const meta: DiskFrameCacheEntryMeta = {
      key,
      width,
      height,
      compressedBytes: encoded.byteLength,
      rawBytes: rgba.byteLength,
      layerVersions: opts?.layerVersions ? new Map(opts.layerVersions) : existing?.layerVersions,
      frames: boundFrames,
      lastAccessSeq: ++this.accessSeq,
    };
    this.entries.set(key, meta);
    this.usedBytes += meta.compressedBytes;
    this.rawBytes += meta.rawBytes;
    for (const f of boundFrames) {
      const prev = this.frameKeys.get(f);
      if (prev !== undefined && prev !== key) this.entries.get(prev)?.frames.delete(f);
      this.frameKeys.set(f, key);
    }
    this.spills++;
    this.emit();
    return true;
  }

  /** Reads and LZ4-decompresses a frame from disk, or returns null if missing/corrupt. */
  async restore(key: string): Promise<{
    width: number;
    height: number;
    rgba: Uint8Array;
    layerVersions?: ReadonlyMap<string, string>;
    frames: number[];
  } | null> {
    const meta = this.entries.get(key);
    if (!meta) {
      this.misses++;
      return null;
    }
    let encoded: Uint8Array | null = null;
    try {
      encoded = await this.backend.get(key);
    } catch {
      encoded = null;
    }
    if (!encoded) {
      await this.delete(key);
      this.misses++;
      return null;
    }
    const decoded = decodeCompressedFrame(encoded);
    if (!decoded) {
      await this.delete(key);
      this.misses++;
      return null;
    }
    meta.lastAccessSeq = ++this.accessSeq;
    this.hits++;
    this.restores++;
    return {
      width: decoded.width,
      height: decoded.height,
      rgba: decoded.rgba,
      layerVersions: meta.layerVersions,
      frames: [...meta.frames],
    };
  }

  async delete(key: string): Promise<boolean> {
    const meta = this.entries.get(key);
    if (!meta) return false;
    this.entries.delete(key);
    this.usedBytes -= meta.compressedBytes;
    this.rawBytes -= meta.rawBytes;
    for (const f of meta.frames) {
      if (this.frameKeys.get(f) === key) this.frameKeys.delete(f);
    }
    await this.backend.delete(key).catch(() => {});
    this.emit();
    return true;
  }

  /**
   * Invalidates only disk entries whose recorded layer version map references `layerId`
   * with a different version (or unconditionally if `currentVersion` is omitted).
   */
  async invalidateByLayer(layerId: string, currentVersion?: string): Promise<number> {
    const doomed: string[] = [];
    for (const [key, meta] of this.entries) {
      const lv = meta.layerVersions;
      if (!lv || !lv.has(layerId)) continue;
      if (currentVersion === undefined || lv.get(layerId) !== currentVersion) {
        doomed.push(key);
      }
    }
    if (doomed.length === 0) return 0;
    for (const key of doomed) {
      const meta = this.entries.get(key);
      if (!meta) continue;
      this.entries.delete(key);
      this.usedBytes -= meta.compressedBytes;
      this.rawBytes -= meta.rawBytes;
      for (const f of meta.frames) {
        if (this.frameKeys.get(f) === key) this.frameKeys.delete(f);
      }
      await this.backend.delete(key).catch(() => {});
    }
    this.emit();
    return doomed.length;
  }

  async clear(): Promise<void> {
    const had = this.entries.size > 0 || this.frameKeys.size > 0;
    this.entries.clear();
    this.frameKeys.clear();
    this.usedBytes = 0;
    this.rawBytes = 0;
    await this.backend.clear().catch(() => {});
    if (had) this.emit();
  }

  private async evictOver(limitBytes: number, anchorFrame?: number, excludeKey?: string): Promise<number> {
    if (this.usedBytes <= limitBytes || this.entries.size === 0) return 0;
    const candidates: Array<{ key: string; dist: number; seq: number }> = [];
    for (const [key, meta] of this.entries) {
      if (key === excludeKey) continue;
      let dist = Infinity;
      if (anchorFrame !== undefined && Number.isFinite(anchorFrame) && meta.frames.size > 0) {
        for (const f of meta.frames) {
          const d = Math.abs(f - anchorFrame);
          if (d < dist) dist = d;
        }
      }
      candidates.push({ key, dist, seq: meta.lastAccessSeq });
    }
    candidates.sort((a, b) => (b.dist - a.dist) || (a.seq - b.seq));
    let removed = 0;
    for (const c of candidates) {
      if (this.usedBytes <= limitBytes) break;
      const meta = this.entries.get(c.key);
      if (!meta) continue;
      this.entries.delete(c.key);
      this.usedBytes -= meta.compressedBytes;
      this.rawBytes -= meta.rawBytes;
      for (const f of meta.frames) {
        if (this.frameKeys.get(f) === c.key) this.frameKeys.delete(f);
      }
      await this.backend.delete(c.key).catch(() => {});
      this.evictions++;
      removed++;
    }
    return removed;
  }

  getStats(): AnimationDiskFrameCacheStats {
    return {
      backendKind: this.backend.kind,
      enabled: this.isEnabled,
      degraded: this.degraded,
      degradedReason: this.degradedReason,
      entries: this.entries.size,
      frames: this.frameKeys.size,
      usedBytes: this.usedBytes,
      rawBytes: this.rawBytes,
      budgetBytes: this.budgetBytes,
      hits: this.hits,
      misses: this.misses,
      spills: this.spills,
      restores: this.restores,
      evictions: this.evictions,
    };
  }
}

/**
 * Pure planner: decides whether to trigger next-shot prewarm during continuous film playback.
 */
export function shouldPrewarmNextShot(opts: {
  isPlayingFilm: boolean;
  currentFrame: number;
  shotEndFrame: number;
  fps: number;
  hasNextShot: boolean;
  alreadyPrewarmedShotId: string | null;
  nextShotId: string | null;
}): boolean {
  if (!opts.isPlayingFilm || !opts.hasNextShot || !opts.nextShotId) return false;
  if (opts.alreadyPrewarmedShotId === opts.nextShotId) return false;
  const threshold = Math.min(24, Math.max(8, Math.round(Math.max(1, opts.fps))));
  return opts.shotEndFrame - opts.currentFrame <= threshold;
}

/**
 * Pure planner: picks the next uncached frame from the upcoming shot during idle time.
 */
export function pickIdleNextShotFrame(opts: {
  nextShotFrameCount: number;
  constrained: boolean;
  isCached: (frame: number) => boolean;
}): number | null {
  const cap = Math.min(Math.max(0, Math.floor(opts.nextShotFrameCount)), opts.constrained ? 8 : 16);
  for (let f = 0; f < cap; f++) {
    if (!opts.isCached(f)) return f;
  }
  return null;
}
