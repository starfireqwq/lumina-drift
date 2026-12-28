import type { StoredTileCompression } from '@atelier/shared';
import { detectConstrainedDevice, type DeviceMemoryTier } from './gpuProfile';

export const MIB = 1024 * 1024;
export const COLD_TILE_RAM_BUDGET_CONSTRAINED_BYTES = 256 * MIB;
export const COLD_TILE_RAM_BUDGET_TABLET_BYTES = 384 * MIB;
export const COLD_TILE_RAM_BUDGET_DESKTOP_BYTES = 1024 * MIB;
export const COLD_TILE_SWAP_LOW_WATER_RATIO = 0.75;

/** Shared zero-length placeholder assigned to swapped tiles so their ArrayBuffers can be GC'd. */
export const EMPTY_SWAPPED_BYTES = new Uint8Array(0);

export type TileSwapBackendKind = 'opfs' | 'indexeddb' | 'memory' | 'none';

export interface SwappableColdTile {
  bitDepth?: 8 | 16;
  data: Uint8Array;
  compression: StoredTileCompression;
  w: number;
  h: number;
  swapKey?: string;
  swappedBytes?: number;
  lastAccessMs?: number;
}

export interface TileSwapBackend {
  readonly kind: TileSwapBackendKind;
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

export interface ColdTileSwapLayerSource {
  layerId: string;
  version: number;
  protected?: boolean;
  maps: Array<Map<string, SwappableColdTile> | null | undefined>;
}

export interface ColdTileSwapStats {
  backendKind: TileSwapBackendKind;
  ramBudgetBytes: number;
  lowWaterBytes: number;
  diskSwappedTiles: number;
  diskSwappedBytes: number;
  totalEvictions: number;
  totalRestores: number;
  evictionErrors: number;
  restoreErrors: number;
  inFlightWrites: number;
  inFlightReads: number;
}

export function computeColdTileRamBudgetBytes(
  profile: { memoryTier?: DeviceMemoryTier; isConstrained?: boolean } = detectConstrainedDevice(),
): number {
  if (profile.memoryTier === 'constrained' || (profile.memoryTier === undefined && profile.isConstrained)) {
    return COLD_TILE_RAM_BUDGET_CONSTRAINED_BYTES;
  }
  if (profile.memoryTier === 'tablet') {
    return COLD_TILE_RAM_BUDGET_TABLET_BYTES;
  }
  return COLD_TILE_RAM_BUDGET_DESKTOP_BYTES;
}

export function isSwappedColdTile(tile: SwappableColdTile | null | undefined): boolean {
  return Boolean(tile && tile.swapKey && tile.data.byteLength === 0 && (tile.swappedBytes ?? 0) > 0);
}

export function getColdTileRamBytes(tile: SwappableColdTile | null | undefined): number {
  if (!tile || isSwappedColdTile(tile)) return 0;
  return tile.data.byteLength;
}

/** Deterministic in-memory backend for unit tests and headless constrained benchmarks. */
export class InMemoryTileSwapBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'memory';
  private store = new Map<string, Uint8Array>();
  public readonly latencyMs: number;
  public maxDiskBytes: number;
  private usedBytes = 0;

  constructor(opts: { latencyMs?: number; maxDiskBytes?: number } = {}) {
    this.latencyMs = Math.max(0, opts.latencyMs ?? 0);
    this.maxDiskBytes = opts.maxDiskBytes ?? Infinity;
  }

  private async maybeDelay(): Promise<void> {
    if (this.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    }
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    await this.maybeDelay();
    const prev = this.store.get(key);
    const nextUsed = this.usedBytes - (prev?.byteLength ?? 0) + data.byteLength;
    if (nextUsed > this.maxDiskBytes) {
      throw new Error('Tile swap disk quota exceeded');
    }
    this.store.set(key, data.slice());
    this.usedBytes = nextUsed;
  }

  async get(key: string): Promise<Uint8Array | null> {
    await this.maybeDelay();
    const hit = this.store.get(key);
    return hit ? hit.slice() : null;
  }

  async delete(key: string): Promise<void> {
    const prev = this.store.get(key);
    if (prev) {
      this.usedBytes -= prev.byteLength;
      this.store.delete(key);
    }
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.usedBytes = 0;
  }

  get size(): number {
    return this.store.size;
  }

  get bytes(): number {
    return this.usedBytes;
  }
}

interface OpfsDirHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

interface OpfsFileHandleLike {
  createWritable(): Promise<{
    write(data: Uint8Array | ArrayBuffer): Promise<void>;
    close(): Promise<void>;
  }>;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
}

/** Origin Private File System backend (preferred on modern mobile WebViews & Chromium/Electron). */
export class OpfsTileSwapBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'opfs';
  private dirPromise: Promise<OpfsDirHandleLike> | null = null;
  private rootDir: OpfsDirHandleLike | null = null;
  private readonly folderName: string;

  constructor(sessionId: string) {
    this.folderName = `lumina-tile-swap-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }

  static isSupported(): boolean {
    const storage = (globalThis.navigator as { storage?: { getDirectory?: unknown } } | undefined)?.storage;
    return typeof storage?.getDirectory === 'function';
  }

  private async ensureDir(): Promise<OpfsDirHandleLike> {
    if (!this.dirPromise) {
      this.dirPromise = (async () => {
        const storage = (globalThis.navigator as unknown as { storage: { getDirectory(): Promise<OpfsDirHandleLike> } }).storage;
        const root = await storage.getDirectory();
        this.rootDir = root;
        return root.getDirectoryHandle(this.folderName, { create: true });
      })();
    }
    return this.dirPromise;
  }

  private sanitizeKey(key: string): string {
    return key.replace(/[^a-zA-Z0-9._-]/g, '_') + '.tile';
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const dir = await this.ensureDir();
    const fh = await dir.getFileHandle(this.sanitizeKey(key), { create: true });
    const writable = await fh.createWritable();
    try {
      const payload = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? data
        : data.slice();
      await writable.write(payload);
    } finally {
      await writable.close();
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const dir = await this.ensureDir();
      const fh = await dir.getFileHandle(this.sanitizeKey(key), { create: false });
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const dir = await this.ensureDir();
      await dir.removeEntry(this.sanitizeKey(key));
    } catch {
      // Missing entry is safe to ignore
    }
  }

  async clear(): Promise<void> {
    this.dirPromise = null;
    try {
      if (this.rootDir) {
        await this.rootDir.removeEntry(this.folderName, { recursive: true });
      } else if (OpfsTileSwapBackend.isSupported()) {
        const storage = (globalThis.navigator as unknown as { storage: { getDirectory(): Promise<OpfsDirHandleLike> } }).storage;
        const root = await storage.getDirectory();
        await root.removeEntry(this.folderName, { recursive: true });
      }
    } catch {
      // Directory may not have been created yet
    }
  }
}

const IDB_NAME = 'lumina_cold_tile_swap_v1';
const IDB_STORE = 'tiles';

/** IndexedDB fallback backend when OPFS is unavailable. */
export class IndexedDbTileSwapBackend implements TileSwapBackend {
  public readonly kind: TileSwapBackendKind = 'indexeddb';
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly prefix: string;

  constructor(sessionId: string) {
    this.prefix = `${sessionId}:`;
  }

  static isSupported(): boolean {
    return typeof globalThis.indexedDB !== 'undefined' && typeof globalThis.indexedDB.open === 'function';
  }

  private ensureDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = globalThis.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB tile swap store'));
      });
    }
    return this.dbPromise;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const db = await this.ensureDb();
    const copy = data.slice();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(copy, this.prefix + key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB tile swap put failed'));
    });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const db = await this.ensureDb();
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(this.prefix + key);
      req.onsuccess = () => {
        const result = req.result;
        if (result instanceof Uint8Array) resolve(result);
        else if (result instanceof ArrayBuffer) resolve(new Uint8Array(result));
        else resolve(null);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB tile swap get failed'));
    });
  }

  async delete(key: string): Promise<void> {
    const db = await this.ensureDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(this.prefix + key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async clear(): Promise<void> {
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const range = IDBKeyRange.bound(this.prefix, `${this.prefix}\uffff`);
        store.delete(range);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore cleanup failures during teardown
    }
  }
}

export interface ColdTileSwapManagerOptions {
  ramBudgetBytes?: number;
  lowWaterRatio?: number;
  maxBatchSize?: number;
  backend?: TileSwapBackend | null;
  sessionId?: string;
}

/**
 * Manages LRU offloading of compressed cold tiles from JS/RAM to OPFS (preferred) or IndexedDB
 * when total cold-tile RAM exceeds the device budget, and losslessly restores tiles on demand.
 */
export class ColdTileSwapManager {
  private backend: TileSwapBackend | null;
  private ramBudgetBytes: number;
  private readonly lowWaterRatio: number;
  private readonly maxBatchSize: number;
  private readonly sessionId: string;
  private nextSwapSeq = 1;
  private swappedIndex = new Map<string, number>(); // swapKey -> original byteLength
  private swappedBytes = 0;
  private totalEvictions = 0;
  private totalRestores = 0;
  private evictionErrors = 0;
  private restoreErrors = 0;
  private inFlightWrites = 0;
  private failedKeys = new Set<string>();
  private inFlightReads = new Map<string, Promise<Uint8Array | null>>();
  private enforcingPromise: Promise<number> | null = null;
  private disposed = false;

  constructor(opts: ColdTileSwapManagerOptions = {}) {
    this.sessionId = opts.sessionId ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this.ramBudgetBytes = Math.max(64 * 1024, opts.ramBudgetBytes ?? computeColdTileRamBudgetBytes());
    this.lowWaterRatio = Math.max(0.25, Math.min(0.95, opts.lowWaterRatio ?? COLD_TILE_SWAP_LOW_WATER_RATIO));
    this.maxBatchSize = Math.max(1, opts.maxBatchSize ?? 64);

    if (opts.backend !== undefined) {
      this.backend = opts.backend;
    } else if (OpfsTileSwapBackend.isSupported()) {
      this.backend = new OpfsTileSwapBackend(this.sessionId);
    } else if (IndexedDbTileSwapBackend.isSupported()) {
      this.backend = new IndexedDbTileSwapBackend(this.sessionId);
    } else {
      this.backend = null;
    }
  }

  get backendKind(): TileSwapBackendKind {
    return this.backend?.kind ?? 'none';
  }

  get budgetBytes(): number {
    return this.ramBudgetBytes;
  }

  setRamBudgetBytes(bytes: number): void {
    if (Number.isFinite(bytes) && bytes >= 64 * 1024) {
      this.ramBudgetBytes = Math.floor(bytes);
    }
  }

  /**
   * Scans cold tiles across layers and asynchronously spills the least-recently-used unprotected
   * tiles to disk until RAM cold-tile usage drops to the low-water target.
   * Returns the number of tiles evicted in this pass.
   */
  async enforceBudget(
    sources: readonly ColdTileSwapLayerSource[],
    opts: { force?: boolean; maxTiles?: number } = {},
  ): Promise<number> {
    if (this.disposed || !this.backend) return 0;
    if (this.enforcingPromise) {
      await this.enforcingPromise;
      if (this.disposed || !this.backend) return 0;
    }

    let totalRamBytes = 0;
    const candidates: Array<{
      layerId: string;
      map: Map<string, SwappableColdTile>;
      tileKey: string;
      tile: SwappableColdTile;
      lastAccessMs: number;
      bytes: number;
    }> = [];

    for (const src of sources) {
      for (const map of src.maps) {
        if (!map || map.size === 0) continue;
        for (const [tileKey, tile] of map) {
          if (isSwappedColdTile(tile)) continue;
          const bytes = tile.data.byteLength;
          if (bytes <= 0) continue;
          totalRamBytes += bytes;
          if (!src.protected) {
            candidates.push({
              layerId: src.layerId,
              map,
              tileKey,
              tile,
              lastAccessMs: tile.lastAccessMs ?? 0,
              bytes,
            });
          }
        }
      }
    }

    if (!opts.force && totalRamBytes <= this.ramBudgetBytes) return 0;
    if (!candidates.length) return 0;

    const targetBytes = Math.floor(this.ramBudgetBytes * this.lowWaterRatio);
    let toFree = Math.max(0, totalRamBytes - targetBytes);
    if (opts.force && toFree === 0) toFree = totalRamBytes;
    if (toFree <= 0) return 0;

    // LRU order: oldest lastAccessMs first; break ties by larger byte size first to reclaim faster.
    candidates.sort((a, b) => (a.lastAccessMs - b.lastAccessMs) || (b.bytes - a.bytes));

    const limit = Math.max(1, opts.maxTiles ?? this.maxBatchSize);
    const chosen: typeof candidates = [];
    let plannedBytes = 0;
    for (const c of candidates) {
      chosen.push(c);
      plannedBytes += c.bytes;
      if (plannedBytes >= toFree || chosen.length >= limit) break;
    }

    const run = (async (): Promise<number> => {
      let evicted = 0;
      for (const entry of chosen) {
        if (this.disposed || !this.backend) break;
        // Skip if tile was replaced, deleted, or already swapped while awaiting previous write.
        if (entry.map.get(entry.tileKey) !== entry.tile || isSwappedColdTile(entry.tile)) continue;
        const payload = entry.tile.data;
        const byteLen = payload.byteLength;
        if (byteLen <= 0) continue;

        const swapKey = `${entry.layerId}_${entry.tileKey}_${this.nextSwapSeq++}`;
        this.inFlightWrites++;
        try {
          await this.backend.put(swapKey, payload);
        } catch {
          this.evictionErrors++;
          // If OPFS fails unexpectedly at runtime, transparently fall back to IndexedDB once.
          if (this.backend.kind === 'opfs' && IndexedDbTileSwapBackend.isSupported()) {
            this.backend = new IndexedDbTileSwapBackend(this.sessionId);
            try {
              await this.backend.put(swapKey, payload);
            } catch {
              this.evictionErrors++;
              continue;
            }
          } else {
            continue;
          }
        } finally {
          this.inFlightWrites--;
        }

        if (this.disposed) {
          void this.backend?.delete(swapKey);
          break;
        }
        // Re-verify the exact tile reference is still live in the map before dropping RAM bytes.
        if (entry.map.get(entry.tileKey) !== entry.tile || entry.tile.data !== payload) {
          void this.backend?.delete(swapKey);
          continue;
        }

        entry.tile.swapKey = swapKey;
        entry.tile.swappedBytes = byteLen;
        entry.tile.data = EMPTY_SWAPPED_BYTES;
        this.swappedIndex.set(swapKey, byteLen);
        this.swappedBytes += byteLen;
        this.totalEvictions++;
        evicted++;
      }
      return evicted;
    })();

    this.enforcingPromise = run;
    try {
      return await run;
    } finally {
      if (this.enforcingPromise === run) this.enforcingPromise = null;
    }
  }

  getTileSwapState(tile: SwappableColdTile | null | undefined): 'resident' | 'swapped' | 'restoring' | 'failed' {
    if (!tile?.swapKey || !isSwappedColdTile(tile)) return 'resident';
    if (this.inFlightReads.has(tile.swapKey)) return 'restoring';
    return this.failedKeys.has(tile.swapKey) ? 'failed' : 'swapped';
  }

  /**
   * Losslessly restores a swapped cold tile back into RAM (`tile.data`).
   * Concurrent calls for the same tile share a single in-flight read.
   */
  async restoreTile(tile: SwappableColdTile | null | undefined): Promise<boolean> {
    if (!tile) return false;
    if (!isSwappedColdTile(tile)) {
      tile.lastAccessMs = performance.now();
      return true;
    }
    if (this.disposed || !tile.swapKey) return false;

    const swapKey = tile.swapKey;
    this.failedKeys.delete(swapKey);
    if (!this.backend) {
      this.failedKeys.add(swapKey);
      return false;
    }
    const expectedBytes = tile.swappedBytes ?? 0;
    let pending = this.inFlightReads.get(swapKey);
    if (!pending) {
      const backend = this.backend;
      pending = Promise.resolve().then(() => backend.get(swapKey)).catch(() => null);
      this.inFlightReads.set(swapKey, pending);
    }

    let bytes: Uint8Array | null = null;
    try {
      bytes = await pending;
    } finally {
      if (this.inFlightReads.get(swapKey) === pending) {
        this.inFlightReads.delete(swapKey);
      }
    }

    if (this.disposed) return false;
    if (tile.swapKey !== swapKey) return !tile.swapKey && tile.data === bytes;
    if (!bytes || (expectedBytes > 0 && bytes.byteLength !== expectedBytes)) {
      this.failedKeys.add(swapKey);
      this.restoreErrors++;
      return false;
    }

    tile.data = bytes;
    delete tile.swapKey;
    delete tile.swappedBytes;
    tile.lastAccessMs = performance.now();
    const recorded = this.swappedIndex.get(swapKey);
    if (recorded !== undefined) {
      this.swappedBytes = Math.max(0, this.swappedBytes - recorded);
      this.swappedIndex.delete(swapKey);
    }
    this.totalRestores++;
    void this.backend?.delete(swapKey);
    return true;
  }

  /** Restores a batch of tiles in parallel with bounded concurrency to avoid RAM spikes. */
  async restoreTiles(tiles: readonly SwappableColdTile[], concurrency = 8): Promise<number> {
    const swapped = tiles.filter((t) => isSwappedColdTile(t));
    if (!swapped.length) return 0;
    let restored = 0;
    const step = Math.max(1, concurrency);
    for (let i = 0; i < swapped.length; i += step) {
      const slice = swapped.slice(i, i + step);
      const results = await Promise.all(slice.map((t) => this.restoreTile(t)));
      for (const ok of results) if (ok) restored++;
    }
    return restored;
  }

  /** Removes a swapped entry from disk when a tile or layer is overwritten or destroyed. */
  forgetTile(tile: SwappableColdTile | null | undefined): void {
    if (!tile?.swapKey) return;
    const swapKey = tile.swapKey;
    this.failedKeys.delete(swapKey);
    delete tile.swapKey;
    delete tile.swappedBytes;
    const recorded = this.swappedIndex.get(swapKey);
    if (recorded !== undefined) {
      this.swappedBytes = Math.max(0, this.swappedBytes - recorded);
      this.swappedIndex.delete(swapKey);
    }
    if (this.backend && !this.disposed) {
      void this.backend.delete(swapKey);
    }
  }

  forgetMap(map: Map<string, SwappableColdTile> | null | undefined): void {
    if (!map) return;
    for (const tile of map.values()) {
      if (tile.swapKey) this.forgetTile(tile);
    }
  }

  getStats(): ColdTileSwapStats {
    return {
      backendKind: this.backendKind,
      ramBudgetBytes: this.ramBudgetBytes,
      lowWaterBytes: Math.floor(this.ramBudgetBytes * this.lowWaterRatio),
      diskSwappedTiles: this.swappedIndex.size,
      diskSwappedBytes: this.swappedBytes,
      totalEvictions: this.totalEvictions,
      totalRestores: this.totalRestores,
      evictionErrors: this.evictionErrors,
      restoreErrors: this.restoreErrors,
      inFlightWrites: this.inFlightWrites,
      inFlightReads: this.inFlightReads.size,
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.swappedIndex.clear();
    this.swappedBytes = 0;
    this.inFlightReads.clear();
    this.failedKeys.clear();
    if (this.backend) {
      try {
        await this.backend.clear();
      } catch {
        // Ignore teardown storage errors
      }
      this.backend = null;
    }
  }
}
