import { compressTileBuffer, decompressTileBuffer, isLTile16Data, DEFAULT_TILE_SIZE } from '@atelier/shared';
import type { SwappableColdTile } from '../ColdTileDiskSwap';
import type { Rect } from '../LayerManager';

export type CpuTile = SwappableColdTile;

export function putPremultipliedPixels(ctx: CanvasRenderingContext2D, rect: Rect, pixels: Uint8Array) {
  const image = ctx.createImageData(rect.w, rect.h);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (!alpha) continue;
    const unpremultiply = 255 / alpha;
    image.data[i] = pixels[i] * unpremultiply;
    image.data[i + 1] = pixels[i + 1] * unpremultiply;
    image.data[i + 2] = pixels[i + 2] * unpremultiply;
    image.data[i + 3] = alpha;
  }
  ctx.putImageData(image, rect.x, rect.y);
}

export function packCpuTile(raw: Uint8Array, w: number, h: number, bitDepth?: 8 | 16): CpuTile {
  const { data, compression } = compressTileBuffer(raw);
  if (bitDepth === 16 || raw.length === w * h * 8) {
    return { data, compression: compression === 'lz4' ? 'lz4' : 'raw', bitDepth: 16, w, h, lastAccessMs: performance.now() };
  }
  return { data, compression: compression === 'lz4' ? 'lz4' : 'raw', w, h, lastAccessMs: performance.now() };
}

const emptyLz4Tiles = new Map<string, { data: Uint8Array; compression: 'lz4' | 'raw' }>();

export function getEmptyLz4Tile(w: number, h: number): { data: Uint8Array; compression: 'lz4' | 'raw' } {
  const key = keyOf(w, h);
  let empty = emptyLz4Tiles.get(key);
  if (!empty) {
    const { data, compression } = compressTileBuffer(new Uint8Array(w * h * 4), 'lz4');
    empty = { data, compression: compression === 'lz4' ? 'lz4' : 'raw' };
    emptyLz4Tiles.set(key, empty);
  }
  return empty;
}

/** True if every byte is 0 (premultiplied: fully transparent) */
export function isEmpty(px: Uint8Array, stride = 0, x = 0, w = 0, rows = 0): boolean {
  if (!stride) {
    if (px.byteOffset % 4 === 0) {
      const u = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2);
      for (let i = 0; i < u.length; i++) if (u[i]) return false;
      return true;
    }
    for (let i = 0; i < px.length; i++) if (px[i]) return false;
    return true;
  }
  // A w × rows block at column x of an image `stride` pixels wide
  const u = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2);
  for (let y = 0; y < rows; y++) {
    const base = y * stride + x;
    for (let i = 0; i < w; i++) if (u[base + i]) return false;
  }
  return true;
}

/** One tile's worth of bytes, reused where a decoded tile is uploaded before the next is decoded */
let SCRATCH_16: Uint8Array | undefined;
export const SCRATCH = new Uint8Array(DEFAULT_TILE_SIZE * DEFAULT_TILE_SIZE * 4);

/**
 * Pixels of one-colour tiles, filled again only when the colour changes. The buffer belongs to the caller alone:
 * in SCRATCH, whatever else decoded a tile between two calls would end up in every following tile of that colour.
 */
export function createSolidTileFill(): (len: number, color: number) => Uint8Array {
  let buffer: Uint8Array | null = null;
  let filled = 0;
  let last = -1;
  return (len, color) => {
    if (!buffer || buffer.length < len) {
      buffer = new Uint8Array(Math.max(len, SCRATCH.length));
      filled = 0;
    }
    if (last !== color || filled < len) {
      new Uint32Array(buffer.buffer, 0, len >>> 2).fill(color);
      last = color;
      filled = len;
    }
    return len === buffer.length ? buffer : buffer.subarray(0, len);
  };
}

export function decodeTile(
  normalizeTileBytes: (data: unknown) => Uint8Array,
  t: { bitDepth?: 8 | 16; data: unknown; compression?: string; width?: number; height?: number; w?: number; h?: number },
  out?: Uint8Array,
): Uint8Array | null {
  const w = t.w ?? t.width ?? 0;
  const h = t.h ?? t.height ?? 0;
  if (w * h <= 0) return null;
  const bytes = normalizeTileBytes(t.data);
  const high = t.bitDepth === 16 || (t.compression === 'ltile' && isLTile16Data(bytes)) ||
    ((t.compression === 'raw' || !t.compression) && bytes.length === w * h * 8);
  const len = w * h * (high ? 8 : 4);
  if (high && out === SCRATCH) out = SCRATCH_16 ??= new Uint8Array(SCRATCH.length * 2);
  const raw = t.compression === 'lz4' || t.compression === 'ltile'
    ? decompressTileBuffer(bytes, t.compression, len, out)
    : bytes;
  return raw && raw.length >= len ? raw : null;
}

export const keyOf = (col: number, row: number) => `${col}_${row}`;

/** Three-way per-pixel merge between `common` baseline, local `curr`, and `remote` incoming tile RGBA */
// Merge both 32-bit halves as one pixel so a concurrent edit cannot split RG from BA.
function mergeWide(common: Uint8Array, curr: Uint8Array, remote: Uint8Array, wins: boolean, overlay = false) {
  const out = curr.slice();
  const n = Math.min(common.length, curr.length, remote.length);
  for (let i = 0; i + 8 <= n; i += 8) {
    let localChanged = false, remoteChanged = false;
    for (let j = i; j < i + 8; j++) {
      localChanged ||= curr[j] !== common[j];
      remoteChanged ||= remote[j] !== common[j];
    }
    if ((overlay || remoteChanged) && (!localChanged || wins)) {
      for (let j = i; j < i + 8; j++) out[j] = remote[j];
    }
  }
  return out;
}

export function mergePixels3Way(
  common: Uint8Array,
  curr: Uint8Array,
  remote: Uint8Array,
  remoteWinsTie: boolean,
  bytesPerPixel = 4,
): Uint8Array {
  if (bytesPerPixel === 8) return mergeWide(common, curr, remote, remoteWinsTie);
  const out = new Uint8Array(curr);
  const n = Math.min(common.length, curr.length, remote.length);
  for (let i = 0; i < n; i += 4) {
    const bChanged =
      remote[i] !== common[i] ||
      remote[i + 1] !== common[i + 1] ||
      remote[i + 2] !== common[i + 2] ||
      remote[i + 3] !== common[i + 3];
    if (!bChanged) continue;
    const aChanged =
      curr[i] !== common[i] ||
      curr[i + 1] !== common[i + 1] ||
      curr[i + 2] !== common[i + 2] ||
      curr[i + 3] !== common[i + 3];
    if (!aChanged || remoteWinsTie) {
      out[i] = remote[i];
      out[i + 1] = remote[i + 1];
      out[i + 2] = remote[i + 2];
      out[i + 3] = remote[i + 3];
    }
  }
  return out;
}

/** Keeps pixels modified during an active local stroke (`curr !== before`) and fills untouched pixels from `bak` */
export function overlayActivePixels(beforeStroke: Uint8Array, curr: Uint8Array, mergedBak: Uint8Array, bytesPerPixel = 4): Uint8Array {
  if (bytesPerPixel === 8) return mergeWide(beforeStroke, curr, mergedBak, false, true);
  const out = new Uint8Array(curr);
  const n = Math.min(beforeStroke.length, curr.length, mergedBak.length);
  for (let i = 0; i < n; i += 4) {
    const activeChanged =
      curr[i] !== beforeStroke[i] ||
      curr[i + 1] !== beforeStroke[i + 1] ||
      curr[i + 2] !== beforeStroke[i + 2] ||
      curr[i + 3] !== beforeStroke[i + 3];
    if (!activeChanged) {
      out[i] = mergedBak[i];
      out[i + 1] = mergedBak[i + 1];
      out[i + 2] = mergedBak[i + 2];
      out[i + 3] = mergedBak[i + 3];
    }
  }
  return out;
}
