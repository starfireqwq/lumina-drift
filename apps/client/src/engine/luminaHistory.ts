/**
 * Replay (time-lapse) history inside a .lumina file.
 *
 * Solo canvases keep their replay ops in this device's IndexedDB. Writing them into the project file
 * lets a work that moves between devices (cloud folder, USB) keep its whole drawing process: the
 * device that opens the file picks the history up and keeps recording after it.
 *
 * Layout (all optional; files without it open as before):
 *   history/index.json        { version, ops: [{ seq, layerId, opType, createdAt, payload }] }
 *                             where each payload tile carries { chunk, offset, length } instead of bytes
 *   history/tiles-000.bin ... the tile bytes, back to back, at most HISTORY_CHUNK_BYTES per file
 *
 * The file keeps the replay at a reduced size: each changed tile is
 * scaled down to the chosen replay resolution (1080p by default, 2K or 4K; never above the canvas size)
 * and marked with its `scale`; the replay draws it back at full size. Only the tiles a stroke changed
 * are stored. Tile bytes are LZ4; the zip adds DEFLATE on top.
 *
 * Above the size limit the oldest part of the history is merged into coarser steps (each tile keeps its
 * last state in a step), so the replay never has a gap, only a jumpier beginning.
 */

import { compressTileBuffer, decompressTileBuffer } from '@atelier/shared';
import { replayPlaces, replayResizeOf } from './replayResize';
import { computeVideoExportDimensionsForResolution, type VideoExportResolution } from './videoExport';

export const LUMINA_HISTORY_VERSION = 1;
export const LUMINA_HISTORY_INDEX = 'history/index.json';
/** The whole .lumina has to open on a phone, whose archive budget is 512 MB; this is the history's share at most */
export const HISTORY_MAX_BYTES = 512 * 1024 * 1024;
const TILE = 256;
export const HISTORY_CHUNK_BYTES = 64 * 1024 * 1024;
/** The newest quarter of the history is kept stroke by stroke whenever the limit allows */
const KEEP_RECENT_FRACTION = 0.25;

export interface LuminaHistoryTile {
  col: number;
  row: number;
  width?: number;
  height?: number;
  compression?: string;
  data: Uint8Array;
  /** < 1: the tile was scaled down by this factor; width/height are the stored (scaled) size */
  scale?: number;
}

/** Scale factor that brings the canvas to the replay resolution, never enlarging it */
export function historyScaleFor(canvasWidth: number, canvasHeight: number, resolution: VideoExportResolution): number {
  if (!(canvasWidth > 0) || !(canvasHeight > 0)) return 1;
  const fit = computeVideoExportDimensionsForResolution(canvasWidth, canvasHeight, resolution);
  return Math.min(1, fit.width / canvasWidth, fit.height / canvasHeight);
}

/** Full-size canvas rect of a tile, and the rect it takes at `scale` (edges rounded the same way for every tile) */
export function scaledTileRect(col: number, row: number, canvasWidth: number, canvasHeight: number, scale: number) {
  const x = col * TILE;
  const y = row * TILE;
  const w = Math.max(0, Math.min(TILE, canvasWidth - x));
  const h = Math.max(0, Math.min(TILE, canvasHeight - y));
  const sx = Math.round(x * scale);
  const sy = Math.round(y * scale);
  return {
    x, y, w, h,
    sw: Math.max(1, Math.round((x + w) * scale) - sx),
    sh: Math.max(1, Math.round((y + h) * scale) - sy),
  };
}

/** Area-averages premultiplied RGBA from sw×sh down to dw×dh */
function downsampleRgba(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  const out = new Uint8Array(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const y0 = Math.floor((dy * sh) / dh);
    const y1 = Math.max(y0 + 1, Math.floor(((dy + 1) * sh) / dh));
    for (let dx = 0; dx < dw; dx++) {
      const x0 = Math.floor((dx * sw) / dw);
      const x1 = Math.max(x0 + 1, Math.floor(((dx + 1) * sw) / dw));
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * sw + x0) * 4;
        for (let x = x0; x < x1; x++, i += 4) {
          r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (dy * dw + dx) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

const scaledCache = new WeakMap<Uint8Array, { scale: number; tile: LuminaHistoryTile }>();

/** Scales one replay tile down to `scale`; a tile already at that size or smaller is returned as it is */
export function scaleHistoryTile(t: LuminaHistoryTile, scale: number, canvasWidth: number, canvasHeight: number): LuminaHistoryTile {
  const current = t.scale && t.scale > 0 ? t.scale : 1;
  if (scale >= 1 || current <= scale || t.compression === 'webp' || !(t.data instanceof Uint8Array) || t.data.byteLength === 0) return t;
  const cached = scaledCache.get(t.data);
  if (cached && cached.scale === scale) return cached.tile;
  const full = scaledTileRect(t.col, t.row, canvasWidth, canvasHeight, 1);
  if (full.w <= 0 || full.h <= 0) return t;
  const from = current < 1 ? scaledTileRect(t.col, t.row, canvasWidth, canvasHeight, current) : null;
  const sw = from ? from.sw : (t.width || full.w);
  const sh = from ? from.sh : (t.height || full.h);
  const to = scaledTileRect(t.col, t.row, canvasWidth, canvasHeight, scale);
  const compression = t.compression || 'lz4';
  const raw = compression === 'lz4' ? decompressTileBuffer(t.data, 'lz4', sw * sh * 4) : t.data;
  if (raw.byteLength < sw * sh * 4) return t;
  const small = downsampleRgba(raw, sw, sh, to.sw, to.sh);
  const packed = compressTileBuffer(small, 'lz4');
  const tile: LuminaHistoryTile = {
    col: t.col, row: t.row, width: to.sw, height: to.sh, compression: packed.compression, data: packed.data, scale,
  };
  scaledCache.set(t.data, { scale, tile });
  return tile;
}

/** Scales every op's tiles; yields now and then so a long history doesn't freeze the page */
export async function scaleHistoryOps(
  ops: readonly LuminaHistoryOp[],
  scale: number,
  canvasWidth: number,
  canvasHeight: number,
  onProgress?: (done: number, total: number) => void,
): Promise<LuminaHistoryOp[]> {
  if (scale >= 1) return [...ops];
  const out: LuminaHistoryOp[] = [];
  const places = replayPlaces(ops, canvasWidth, canvasHeight);
  let lastYield = Date.now();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const tiles = tilesOf(op);
    out.push(tiles
      ? { ...op, payload: { ...op.payload, tiles: tiles.map((t) => scaleHistoryTile(t, scale, places[i].width, places[i].height)) } }
      : op);
    if (Date.now() - lastYield > 30) {
      onProgress?.(i + 1, ops.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYield = Date.now();
    }
  }
  onProgress?.(ops.length, ops.length);
  return out;
}

export interface LuminaHistoryOp {
  seq: number;
  layerId: string;
  opType: string;
  createdAt: number;
  payload: any;
}

export interface LuminaHistoryEntry {
  name: string;
  data: Uint8Array | string;
  compression: 'STORE' | 'DEFLATE';
}

export interface EncodedLuminaHistory {
  entries: LuminaHistoryEntry[];
  /** Ops written, after any merging */
  opCount: number;
  /** Ops before merging */
  sourceOpCount: number;
  tileBytes: number;
  /** The oldest part was merged into coarser steps to stay under the limit */
  thinned: boolean;
}

const tilesOf = (op: LuminaHistoryOp): LuminaHistoryTile[] | null =>
  op?.payload && Array.isArray(op.payload.tiles) && op.payload.tiles.length > 0 ? op.payload.tiles : null;

const tileBytesOf = (op: LuminaHistoryOp): number => {
  let n = 0;
  for (const t of tilesOf(op) ?? []) n += t?.data?.byteLength ?? 0;
  return n;
};

export function historyTileBytes(ops: readonly LuminaHistoryOp[]): number {
  let n = 0;
  for (const op of ops) n += tileBytesOf(op);
  return n;
}

/**
 * Merges runs of `step` consecutive ops: within a run, every tile keeps only its last state, one op per
 * layer, placed at the run's last op. Ops without tiles (vector edits) stay as they are.
 */
export function mergeHistoryOps(ops: readonly LuminaHistoryOp[], step: number): LuminaHistoryOp[] {
  if (step <= 1) return [...ops];
  const out: LuminaHistoryOp[] = [];
  for (let start = 0, end = 0; start < ops.length; start = end) {
    // Tiles from before and after a canvas size change don't share positions: a run never crosses one
    end = start + 1;
    if (!replayResizeOf(ops[start])) while (end < ops.length && end < start + step && !replayResizeOf(ops[end])) end++;
    const run = ops.slice(start, end);
    if (run.length === 1) {
      out.push(run[0]);
      continue;
    }
    const byLayer = new Map<string, { last: LuminaHistoryOp; tiles: Map<string, LuminaHistoryTile>; mask: boolean }>();
    const passThrough: LuminaHistoryOp[] = [];
    for (const op of run) {
      const tiles = tilesOf(op);
      if (!tiles) {
        passThrough.push(op);
        continue;
      }
      let group = byLayer.get(op.layerId);
      if (!group) {
        group = { last: op, tiles: new Map(), mask: false };
        byLayer.set(op.layerId, group);
      }
      group.last = op;
      if (op.payload?.layerType === 'mask') group.mask = true;
      for (const t of tiles) group.tiles.set(`${t.col}_${t.row}`, t);
    }
    const merged: LuminaHistoryOp[] = [...passThrough];
    for (const [layerId, group] of byLayer) {
      merged.push({
        seq: group.last.seq,
        layerId,
        opType: 'TILE_PATCH',
        createdAt: group.last.createdAt,
        payload: {
          tiles: [...group.tiles.values()],
          ...(group.mask ? { layerType: 'mask' } : {}),
        },
      });
    }
    merged.sort((a, b) => a.seq - b.seq);
    out.push(...merged);
  }
  return out;
}

/** Fits the history under `maxBytes`, merging the oldest part ever more coarsely; null if even that can't */
export function fitHistoryToLimit(
  ops: readonly LuminaHistoryOp[],
  maxBytes: number = HISTORY_MAX_BYTES,
): { ops: LuminaHistoryOp[]; thinned: boolean } | null {
  if (historyTileBytes(ops) <= maxBytes) return { ops: [...ops], thinned: false };
  const recentStart = Math.max(0, Math.floor(ops.length * (1 - KEEP_RECENT_FRACTION)));
  for (const keepRecent of [true, false]) {
    const head = keepRecent ? ops.slice(0, recentStart) : ops;
    const tail = keepRecent ? ops.slice(recentStart) : [];
    for (let step = 2; step <= Math.max(2, head.length * 2); step *= 2) {
      const candidate = [...mergeHistoryOps(head, step), ...tail];
      if (historyTileBytes(candidate) <= maxBytes) return { ops: candidate, thinned: true };
      if (step >= head.length) break;
    }
  }
  return null;
}

export function encodeLuminaHistory(
  sourceOps: readonly LuminaHistoryOp[],
  maxBytes: number = HISTORY_MAX_BYTES,
): EncodedLuminaHistory | null {
  const ops = sourceOps.filter((op) => op && typeof op.layerId === 'string' && Number.isFinite(op.seq));
  if (ops.length === 0) return null;
  // The index (stroke points, tile positions) counts against the same budget as the tile bytes
  const indexEstimate = estimateIndexBytes(ops);
  if (indexEstimate >= maxBytes) return null;
  const fitted = fitHistoryToLimit(ops, maxBytes - indexEstimate);
  if (!fitted) return null;

  const chunks: Uint8Array[][] = [[]];
  const chunkSizes = [0];
  let tileBytes = 0;
  const indexOps = fitted.ops.map((op) => {
    const tiles = tilesOf(op);
    if (!tiles) return { seq: op.seq, layerId: op.layerId, opType: op.opType, createdAt: op.createdAt, payload: op.payload ?? {} };
    const refs = tiles.map((t) => {
      const data = t.data instanceof Uint8Array ? t.data : new Uint8Array(0);
      let chunk = chunks.length - 1;
      if (chunkSizes[chunk] > 0 && chunkSizes[chunk] + data.byteLength > HISTORY_CHUNK_BYTES) {
        chunks.push([]);
        chunkSizes.push(0);
        chunk += 1;
      }
      const offset = chunkSizes[chunk];
      chunks[chunk].push(data);
      chunkSizes[chunk] += data.byteLength;
      tileBytes += data.byteLength;
      return {
        col: t.col,
        row: t.row,
        width: t.width,
        height: t.height,
        compression: t.compression || 'lz4',
        ...(t.scale && t.scale < 1 ? { scale: t.scale } : {}),
        chunk,
        offset,
        length: data.byteLength,
      };
    });
    return {
      seq: op.seq,
      layerId: op.layerId,
      opType: op.opType,
      createdAt: op.createdAt,
      payload: { ...op.payload, tiles: refs },
    };
  });

  const entries: LuminaHistoryEntry[] = [
    {
      name: LUMINA_HISTORY_INDEX,
      data: JSON.stringify({ version: LUMINA_HISTORY_VERSION, ops: indexOps }),
      compression: 'DEFLATE',
    },
  ];
  chunks.forEach((parts, i) => {
    if (chunkSizes[i] === 0) return;
    const bytes = new Uint8Array(chunkSizes[i]);
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.byteLength;
    }
    entries.push({ name: historyChunkName(i), data: bytes, compression: 'DEFLATE' });
  });
  return { entries, opCount: fitted.ops.length, sourceOpCount: ops.length, tileBytes, thinned: fitted.thinned };
}

function estimateIndexBytes(ops: readonly LuminaHistoryOp[]): number {
  let n = 64;
  for (const op of ops) {
    const tiles = tilesOf(op);
    const { tiles: _t, ...rest } = op.payload ?? {};
    n += JSON.stringify(rest).length + 96 + (tiles ? tiles.length * 120 : 0);
  }
  return n;
}

export const historyChunkName = (i: number) => `history/tiles-${String(i).padStart(3, '0')}.bin`;

/** Reads history written by encodeLuminaHistory; tiles whose bytes are missing are left out */
export async function decodeLuminaHistory(
  readIndex: () => Promise<string | null>,
  readChunk: (name: string) => Promise<Uint8Array | null>,
): Promise<LuminaHistoryOp[] | null> {
  const raw = await readIndex();
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.ops)) return null;
  if (Number(parsed.version) > LUMINA_HISTORY_VERSION) return null;
  const chunkCache = new Map<number, Uint8Array | null>();
  const chunkAt = async (i: number) => {
    if (!chunkCache.has(i)) chunkCache.set(i, await readChunk(historyChunkName(i)));
    return chunkCache.get(i) ?? null;
  };
  const ops: LuminaHistoryOp[] = [];
  for (const op of parsed.ops) {
    if (!op || typeof op.layerId !== 'string' || !Number.isFinite(op.seq)) continue;
    const payload = op.payload && typeof op.payload === 'object' ? { ...op.payload } : {};
    if (Array.isArray(payload.tiles)) {
      const tiles: LuminaHistoryTile[] = [];
      for (const ref of payload.tiles) {
        if (!ref || !Number.isInteger(ref.col) || !Number.isInteger(ref.row)) continue;
        const chunk = await chunkAt(Number(ref.chunk) || 0);
        const offset = Number(ref.offset);
        const length = Number(ref.length);
        if (!chunk || !Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > chunk.byteLength) continue;
        const scale = Number(ref.scale);
        tiles.push({
          col: ref.col,
          row: ref.row,
          width: ref.width,
          height: ref.height,
          compression: ref.compression || 'lz4',
          data: chunk.slice(offset, offset + length),
          ...(scale > 0 && scale < 1 ? { scale } : {}),
        });
      }
      if (tiles.length === 0) continue;
      payload.tiles = tiles;
    }
    ops.push({
      seq: Number(op.seq),
      layerId: op.layerId,
      opType: typeof op.opType === 'string' ? op.opType : 'STROKE',
      createdAt: Number(op.createdAt) || 0,
      payload,
    });
  }
  ops.sort((a, b) => a.seq - b.seq);
  return ops;
}
