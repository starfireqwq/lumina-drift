import { DEFAULT_TILE_SIZE } from './tile-math';
import type { TileData } from '../types/tiles';
import { compressTileBuffer } from './tile-compress';

export interface TileViewportBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TileStreamChunkOptions {
  /** Maximum compressed payload bytes per chunk. Default: 384 KiB (constrained) / 768 KiB (desktop). */
  maxChunkBytes?: number;
  /** Maximum number of tiles per chunk. Default: 32 (constrained) / 64 (desktop). */
  maxTilesPerChunk?: number;
  /** Constrained mobile/low-memory profile preset. */
  constrained?: boolean;
  /** Optional active viewport for viewport-first tile ordering. */
  viewport?: TileViewportBounds | null;
  /** Tile side in pixels (default 256). */
  tileSize?: number;
  /** Automatically LZ4-compress large raw tiles when smaller. Default: true. */
  ensureCompressed?: boolean;
}

export interface TileStreamChunk {
  index: number;
  total: number;
  tiles: TileData[];
  byteLength: number;
  viewportTiles: number;
}

export interface BackpressureOptions {
  maxInFlightChunks?: number;
  maxInFlightBytes?: number;
  constrained?: boolean;
}

export interface BackpressureStats {
  chunksSent: number;
  bytesSent: number;
  peakInFlightChunks: number;
  peakInFlightBytes: number;
  throttleWaits: number;
}

export const STREAM_CHUNK_BYTES_CONSTRAINED = 384 * 1024;
export const STREAM_CHUNK_BYTES_DESKTOP = 768 * 1024;
export const STREAM_MAX_TILES_CONSTRAINED = 32;
export const STREAM_MAX_TILES_DESKTOP = 64;
export const STREAM_MAX_IN_FLIGHT_CONSTRAINED = 2;
export const STREAM_MAX_IN_FLIGHT_DESKTOP = 4;

function toUint8Array(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return Uint8Array.from(data);
  if (data && typeof data === 'object' && typeof (data as { length?: number }).length === 'number') {
    return Uint8Array.from(data as ArrayLike<number>);
  }
  return new Uint8Array(0);
}

export function estimateTilePayloadBytes(tile: TileData): number {
  if (typeof tile.byteLength === 'number' && tile.byteLength > 0) return tile.byteLength;
  const bytes = toUint8Array(tile.data);
  return bytes.byteLength;
}

export function isTileIntersectingViewport(
  col: number,
  row: number,
  viewport: TileViewportBounds,
  tileSize = DEFAULT_TILE_SIZE,
  marginTiles = 1,
): boolean {
  const margin = marginTiles * tileSize;
  const x0 = col * tileSize;
  const y0 = row * tileSize;
  const x1 = x0 + tileSize;
  const y1 = y0 + tileSize;
  return x1 >= viewport.x0 - margin && x0 <= viewport.x1 + margin && y1 >= viewport.y0 - margin && y0 <= viewport.y1 + margin;
}

/**
 * Orders tiles viewport-first: tiles intersecting the active viewport come first, followed by
 * remaining tiles sorted by squared distance from viewport center so users see editable pixels first.
 */
export function prioritizeTilesForViewport(
  tiles: readonly TileData[],
  viewport?: TileViewportBounds | null,
  tileSize = DEFAULT_TILE_SIZE,
): TileData[] {
  if (!viewport || tiles.length <= 1) return tiles.slice();
  const cx = (viewport.x0 + viewport.x1) * 0.5;
  const cy = (viewport.y0 + viewport.y1) * 0.5;

  const scored = tiles.map((tile, idx) => {
    const inView = isTileIntersectingViewport(tile.col, tile.row, viewport, tileSize, 0) ? 0
      : isTileIntersectingViewport(tile.col, tile.row, viewport, tileSize, 1) ? 1 : 2;
    const tx = (tile.col + 0.5) * tileSize;
    const ty = (tile.row + 0.5) * tileSize;
    const distSq = (tx - cx) * (tx - cx) + (ty - cy) * (ty - cy);
    return { tile, idx, inView, distSq };
  });

  scored.sort((a, b) => (a.inView - b.inView) || (a.distSq - b.distSq) || (a.idx - b.idx));
  return scored.map((s) => s.tile);
}

/**
 * Normalizes and optionally LZ4-compresses raw tiles if compression yields smaller payloads.
 */
export function optimizeTileForStream(tile: TileData, ensureCompressed = true): TileData {
  const bytes = toUint8Array(tile.data);
  if (!ensureCompressed || tile.compression === 'lz4' || bytes.byteLength < 1024) {
    return {
      ...tile,
      data: bytes,
      byteLength: bytes.byteLength,
    };
  }
  const compressed = compressTileBuffer(bytes, 'lz4');
  return {
    ...tile,
    compression: compressed.compression,
    data: compressed.data,
    byteLength: compressed.data.byteLength,
  };
}

/**
 * Splits a large tile array (e.g. 4000×4000 / 8000×4500 / 8000×8000 import or initial room sync)
 * into bounded, viewport-prioritized chunks so mobile clients never hit decode-peak OOM or
 * saturate slow uplinks.
 */
export function chunkTilesForStreaming(
  tiles: readonly TileData[],
  opts: TileStreamChunkOptions = {},
): TileStreamChunk[] {
  if (!tiles.length) return [];
  const constrained = Boolean(opts.constrained);
  const maxChunkBytes = Math.max(
    16 * 1024,
    opts.maxChunkBytes ?? (constrained ? STREAM_CHUNK_BYTES_CONSTRAINED : STREAM_CHUNK_BYTES_DESKTOP),
  );
  const maxTilesPerChunk = Math.max(
    1,
    opts.maxTilesPerChunk ?? (constrained ? STREAM_MAX_TILES_CONSTRAINED : STREAM_MAX_TILES_DESKTOP),
  );
  const tileSize = opts.tileSize ?? DEFAULT_TILE_SIZE;
  const ensureCompressed = opts.ensureCompressed ?? true;

  const ordered = prioritizeTilesForViewport(tiles, opts.viewport, tileSize);
  const rawChunks: Array<{ tiles: TileData[]; byteLength: number; viewportTiles: number }> = [];

  let currentTiles: TileData[] = [];
  let currentBytes = 0;
  let currentViewportTiles = 0;

  const flush = () => {
    if (!currentTiles.length) return;
    rawChunks.push({ tiles: currentTiles, byteLength: currentBytes, viewportTiles: currentViewportTiles });
    currentTiles = [];
    currentBytes = 0;
    currentViewportTiles = 0;
  };

  for (const rawTile of ordered) {
    const optimized = optimizeTileForStream(rawTile, ensureCompressed);
    const tileBytes = Math.max(64, estimateTilePayloadBytes(optimized));
    if (
      currentTiles.length > 0 &&
      (currentTiles.length >= maxTilesPerChunk || currentBytes + tileBytes > maxChunkBytes)
    ) {
      flush();
    }
    currentTiles.push(optimized);
    currentBytes += tileBytes;
    if (opts.viewport && isTileIntersectingViewport(optimized.col, optimized.row, opts.viewport, tileSize, 1)) {
      currentViewportTiles++;
    }
  }
  flush();

  const total = rawChunks.length;
  return rawChunks.map((c, index) => ({
    index,
    total,
    tiles: c.tiles,
    byteLength: c.byteLength,
    viewportTiles: c.viewportTiles,
  }));
}

/**
 * Bounded sliding-window backpressure controller for streaming large tile chunks over Socket.IO,
 * HTTP, or WebRTC without overflowing mobile memory or uplink buffers.
 */
export class TileStreamBackpressureController {
  private readonly maxInFlightChunks: number;
  private readonly maxInFlightBytes: number;
  private inFlightChunks = 0;
  private inFlightBytes = 0;
  private waiters: Array<() => void> = [];
  private stats: BackpressureStats = {
    chunksSent: 0,
    bytesSent: 0,
    peakInFlightChunks: 0,
    peakInFlightBytes: 0,
    throttleWaits: 0,
  };

  constructor(opts: BackpressureOptions = {}) {
    const constrained = Boolean(opts.constrained);
    this.maxInFlightChunks = Math.max(
      1,
      opts.maxInFlightChunks ?? (constrained ? STREAM_MAX_IN_FLIGHT_CONSTRAINED : STREAM_MAX_IN_FLIGHT_DESKTOP),
    );
    this.maxInFlightBytes = Math.max(
      64 * 1024,
      opts.maxInFlightBytes ?? (constrained ? 1024 * 1024 : 2 * 1024 * 1024),
    );
  }

  private canAcquire(bytes: number): boolean {
    if (this.inFlightChunks === 0) return true; // Always allow at least 1 chunk to make forward progress
    return this.inFlightChunks < this.maxInFlightChunks && this.inFlightBytes + bytes <= this.maxInFlightBytes;
  }

  async acquire(bytes: number): Promise<() => void> {
    const safeBytes = Math.max(0, bytes);
    while (!this.canAcquire(safeBytes)) {
      this.stats.throttleWaits++;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlightChunks++;
    this.inFlightBytes += safeBytes;
    this.stats.chunksSent++;
    this.stats.bytesSent += safeBytes;
    if (this.inFlightChunks > this.stats.peakInFlightChunks) this.stats.peakInFlightChunks = this.inFlightChunks;
    if (this.inFlightBytes > this.stats.peakInFlightBytes) this.stats.peakInFlightBytes = this.inFlightBytes;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlightChunks = Math.max(0, this.inFlightChunks - 1);
      this.inFlightBytes = Math.max(0, this.inFlightBytes - safeBytes);
      const next = this.waiters.shift();
      if (next) next();
    };
  }

  async streamChunks(
    chunks: readonly TileStreamChunk[],
    sender: (chunk: TileStreamChunk) => Promise<void> | void,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<BackpressureStats> {
    const pending: Array<Promise<void>> = [];
    let completed = 0;
    for (const chunk of chunks) {
      const release = await this.acquire(chunk.byteLength);
      const task = Promise.resolve()
        .then(() => sender(chunk))
        .finally(() => {
          completed++;
          onProgress?.(completed, chunks.length);
          release();
        });
      pending.push(task);
    }
    await Promise.all(pending);
    return this.getStats();
  }

  getStats(): BackpressureStats {
    return { ...this.stats };
  }
}
