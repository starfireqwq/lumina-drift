import type { FilterValues, TileCoord, TileData } from '@atelier/shared';
import type { Rect } from './LayerManager';

/**
 * Which part of a layer a filter has to read and may change. With a selection only its surroundings
 * are read, worked out, shown and saved, so a small selection costs the same on any canvas size.
 */

const size = (values: FilterValues, key: string, fallback: number) => {
  const value = values[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.abs(value) : fallback;
};

/** How far (px) a filter looks around a pixel. Filters missing here need the whole picture (a centre, a grid, a random pattern…) */
const REACH: Record<string, (values: FilterValues) => number> = {
  posterize: () => 0, invert: () => 0, colorAdjust: () => 0, levels: () => 0, grayscale: () => 0, monoTint: () => 0,
  threshold: () => 0, extractLines: () => 0, lineColor: () => 0, resetTransparent: () => 0,
  curves: () => 0, gradient: () => 0, colorTransfer: () => 0,
  soften: () => 2, sharpen: () => 4, smoothJaggies: () => 4, bumpLighting: () => 2, heightToNormal: (v) => 2 + size(v, 'normalSmoothing', 0),
  box: (v) => size(v, 'radius', 4) + 1,
  gaussian: (v) => size(v, 'radius', 8) + 1,
  motionBlur: (v) => size(v, 'distance', 20) / 2 + 2,
  unsharp: (v) => size(v, 'radius', 2) * 3 + 4,
  highPass: (v) => size(v, 'radius', 4) * 3 + 4,
  glow: (v) => size(v, 'radius', 16) * 2 + 8,
  bloom: (v) => size(v, 'radius', 22) * 2 + 8,
  outline: (v) => size(v, 'size', 3) * 2 + 4,
  lineWidth: (v) => size(v, 'amount', 1) * 2 + 4,
  emboss: (v) => size(v, 'height', 2) + 2,
  edgeToLineart: (v) => size(v, 'thickness', 1) * 2 + 4,
  oilPaint: (v) => size(v, 'radius', 3) + 2,
  propagateColors: (v) => size(v, 'radius', 4) * 2 + 4,
  dropShadow: (v) => Math.max(size(v, 'offsetX', 8), size(v, 'offsetY', 8)) + size(v, 'radius', 12) * 2 + 8,
};

export const filterUsesLocalPixels = (id: string) => Object.hasOwn(REACH, id);

/** null = the filter needs the whole picture */
export function filterReach(id: string, values: FilterValues): number | null {
  return filterUsesLocalPixels(id) ? Math.ceil(REACH[id](values)) : null;
}

/** `input`: the pixels the filter works on; `rect`: the part (whole tiles) that can come out different */
export interface FilterArea { input: Rect; rect: Rect }

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export function filterArea(reach: number | null, bounds: Bounds | null | undefined, width: number, height: number, tileSize: number): FilterArea {
  const whole = { x: 0, y: 0, w: width, h: height };
  if (!bounds) return { input: whole, rect: whole };
  const x0 = Math.max(0, Math.floor(bounds.minX / tileSize) * tileSize);
  const y0 = Math.max(0, Math.floor(bounds.minY / tileSize) * tileSize);
  const x1 = Math.min(width, (Math.floor(bounds.maxX / tileSize) + 1) * tileSize);
  const y1 = Math.min(height, (Math.floor(bounds.maxY / tileSize) + 1) * tileSize);
  if (x1 <= x0 || y1 <= y0) return { input: whole, rect: whole };
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (reach === null) return { input: whole, rect };
  const left = Math.max(0, x0 - reach);
  const top = Math.max(0, y0 - reach);
  return { input: { x: left, y: top, w: Math.min(width, x1 + reach) - left, h: Math.min(height, y1 + reach) - top }, rect };
}

export const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** `part` of pixels covering `from` (both in canvas px); the same array when they cover the same area */
export function cutPixels(pixels: Uint8Array, from: Rect, part: Rect, channels = 4): Uint8Array {
  if (sameRect(from, part)) return pixels;
  const out = new Uint8Array(part.w * part.h * channels);
  const row = part.w * channels;
  for (let y = 0; y < part.h; y++) {
    const at = ((part.y - from.y + y) * from.w + part.x - from.x) * channels;
    out.set(pixels.subarray(at, at + row), y * row);
  }
  return out;
}

const words = (bytes: Uint8Array) =>
  bytes.byteOffset % 4 === 0 && bytes.byteLength % 4 === 0 ? new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) : null;

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const wa = words(a);
  const wb = words(b);
  if (wa && wb) {
    for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) return false;
    return true;
  }
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Puts the filtered colour in at the layer's original alpha (alpha lock), through the selection. Premultiplied RGBA. */
export function preserveFilteredAlpha(source: Uint8Array, pixels: Uint8Array, mask: Uint8Array | null | undefined) {
  for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
    const alpha = source[i + 3];
    const filteredAlpha = pixels[i + 3];
    const coverage = filteredAlpha ? (mask ? mask[p] / 255 : 1) : 0;
    for (let c = 0; c < 3; c++) {
      const filtered = filteredAlpha ? pixels[i + c] * alpha / filteredAlpha : 0;
      pixels[i + c] = Math.round(source[i + c] * (1 - coverage) + filtered * coverage);
    }
    pixels[i + 3] = alpha;
  }
}

/** Work this long at most before the page gets a turn */
const TURN_MS = 8;

/** Await the result between steps: it lets the page draw and take input once a turn has been used up */
export function pageTurns() {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < TURN_MS) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    started = performance.now();
  };
}

/** Rects of `rect` cut into strips of about `pixels` at most, each a multiple of `step` rows high (but at least one step) */
export function strips(rect: Rect, pixels: number, step = 1): Rect[] {
  const rows = Math.max(1, Math.floor(pixels / Math.max(1, rect.w) / step)) * step;
  const out: Rect[] = [];
  for (let y = 0; y < rect.h; y += rows) out.push({ x: rect.x, y: rect.y + y, w: rect.w, h: Math.min(rows, rect.h - y) });
  return out;
}

const COPY_PIECE = 8 * 1048576;

/** A copy of a buffer that may be hundreds of MB, made without holding up the page */
export async function copyInTurns(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (bytes.length <= COPY_PIECE) return new Uint8Array(bytes);
  const out = new Uint8Array(bytes.length);
  const turn = pageTurns();
  for (let at = 0; at < bytes.length; at += COPY_PIECE) {
    out.set(bytes.subarray(at, at + COPY_PIECE), at);
    await turn();
  }
  return out;
}

/**
 * The tiles a filter changed, before and after (raw), without holding up the page. `source` and
 * `output` cover `rect`, which starts on a tile corner; no `source` = nothing was there (`before` stays
 * empty). null = no longer wanted.
 */
export async function changedFilterTiles(
  source: Uint8Array | null, output: Uint8Array, rect: Rect, tileSize: number, stale: () => boolean,
): Promise<{ before: TileData[]; after: TileData[] } | null> {
  const before: TileData[] = [];
  const after: TileData[] = [];
  const turn = pageTurns();
  for (let y = 0; y < rect.h; y += tileSize) {
    for (let x = 0; x < rect.w; x += tileSize) {
      const part = { x, y, w: Math.min(tileSize, rect.w - x), h: Math.min(tileSize, rect.h - y) };
      const whole = { x: 0, y: 0, w: rect.w, h: rect.h };
      const was = source && cutPixels(source, whole, part);
      const now = cutPixels(output, whole, part);
      if (was ? !sameBytes(was, now) : now.some(Boolean)) {
        const coord: TileCoord = { col: (rect.x + x) / tileSize, row: (rect.y + y) / tileSize };
        const tile = (data: Uint8Array): TileData => ({ ...coord, width: part.w, height: part.h, compression: 'raw', data, byteLength: data.byteLength });
        // A single-tile area is `source` / `output` itself: the tiles are handed over to a worker, so they get their own copy
        if (was) before.push(tile(was === source ? new Uint8Array(was) : was));
        after.push(tile(now === output ? new Uint8Array(now) : now));
      }
      await turn();
      if (stale()) return null;
    }
  }
  return { before, after };
}
