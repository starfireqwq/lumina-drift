import { colorDistanceRgba, expandSelectionMask, type Point2D } from '@atelier/shared';
import type { Rect } from './LayerManager';

const SIDE = 256;
export const TILE_SIDE = SIDE;
const TILE_PIXELS = SIDE * SIDE;
const TILE_BYTES = TILE_PIXELS >> 3;
/** Shared by both tiled fills. Only private bitsets may be passed to mark(). */
export const FULL_TILE_BITS = new Uint8Array(TILE_BYTES).fill(255);
const bit = (data: Uint8Array, index: number) => data[index >> 3] & (1 << (index & 7));
const mark = (data: Uint8Array, index: number) => { data[index >> 3] |= 1 << (index & 7); };

export type TiledFillOptions = { isRectEmpty?: (rect: Rect) => boolean };

/** Flood a tile at a time. The canvas-sized state is two bitsets, with a bounded cache of RGBA tiles. */
export async function tiledBucketFill(
  width: number, height: number, seeds: Point2D[], tolerance: number, expand: number, wrap: boolean,
  read: (rect: Rect) => Promise<Uint8Array>, current: () => boolean,
  { isRectEmpty }: TiledFillOptions = {},
) {
  if (width <= 0 || height <= 0) return null;
  const cols = Math.ceil(width / SIDE);
  const keyAt = (x: number, y: number) => Math.floor(y / SIDE) * cols + Math.floor(x / SIDE);
  const localAt = (x: number, y: number) => (y % SIDE) * SIDE + x % SIDE;
  const wrapX = (x: number) => ((x % width) + width) % width;
  const wrapY = (y: number) => ((y % height) + height) % height;
  const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  const tiles = new Map<number, Uint8Array>();
  const cache = new Map<number, Uint8Array>();
  const blockCache = new Map<number, { rect: Rect; pixels: Uint8Array }>();
  const emptyTiles = new Map<number, boolean>();
  const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
  const queue = new Uint16Array(TILE_PIXELS);
  let count = 0;
  let yieldAt = performance.now() + 12;
  const getRect = (key: number) => {
    const x = key % cols * SIDE;
    const y = Math.floor(key / cols) * SIDE;
    return { x, y, w: Math.min(SIDE, width - x), h: Math.min(SIDE, height - y) };
  };
  const tileIsEmpty = (key: number, rect: Rect) => {
    if (!isRectEmpty) return false;
    const known = emptyTiles.get(key);
    if (known !== undefined) return known;
    const empty = isRectEmpty(rect);
    emptyTiles.set(key, empty);
    return empty;
  };
  const pixelsAt = async (key: number) => {
    let pixels = cache.get(key);
    if (!pixels) {
      const rect = getRect(key);
      const side = SIDE * 4;
      const x = Math.floor(rect.x / side) * side;
      const y = Math.floor(rect.y / side) * side;
      const blockKey = keyAt(x, y);
      let block = blockCache.get(blockKey);
      if (!block) {
        const region = { x, y, w: Math.min(side, width - x), h: Math.min(side, height - y) };
        block = { rect: region, pixels: await read(region) };
      }
      blockCache.delete(blockKey);
      blockCache.set(blockKey, block);
      if (blockCache.size > 4) blockCache.delete(blockCache.keys().next().value!);
      pixels = new Uint8Array(rect.w * rect.h * 4);
      for (let row = 0; row < rect.h; row++) {
        const from = ((rect.y - y + row) * block.rect.w + rect.x - x) * 4;
        pixels.set(block.pixels.subarray(from, from + rect.w * 4), row * rect.w * 4);
      }
    }
    cache.delete(key);
    cache.set(key, pixels);
    if (cache.size > 16) cache.delete(cache.keys().next().value!);
    return pixels;
  };
  for (const seed of seeds) {
    const sx = wrap ? wrapX(seed.x) : seed.x;
    const sy = wrap ? wrapY(seed.y) : seed.y;
    if (!inBounds(sx, sy)) continue;
    const seedKey = keyAt(sx, sy);
    const seedRect = getRect(seedKey);
    const offset = ((sy - seedRect.y) * seedRect.w + sx - seedRect.x) * 4;
    const [r, g, b, a] = isRectEmpty?.({ x: sx, y: sy, w: 1, h: 1 })
      ? [0, 0, 0, 0] : (await pixelsAt(seedKey)).subarray(offset, offset + 4);
    const emptyMatchesSeed = colorDistanceRgba(0, 0, 0, 0, r, g, b, a) <= tolerance;
    const pending = new Map<number, Set<number>>();
    const seen = new Map<number, Uint8Array>();
    pending.set(seedKey, new Set([localAt(sx, sy)]));
    const visit = (next: number, index: number) => {
      const neighbor = seen.get(next);
      if (neighbor && bit(neighbor, index)) return;
      const entries = pending.get(next);
      if (entries) {
        if (emptyTiles.get(next) !== true) entries.add(index);
      } else pending.set(next, new Set([index]));
    };
    while (pending.size) {
      if (!current()) return null;
      const [key, entries] = pending.entries().next().value!;
      pending.delete(key);
      const rect = getRect(key);
      if (seen.get(key) === FULL_TILE_BITS) continue;
      if (tileIsEmpty(key, rect)) {
        seen.set(key, FULL_TILE_BITS);
        if (!emptyMatchesSeed) continue;
        // An empty tile matches in its entirety or not at all. A later seed can still
        // traverse it via different neighbors, even when its pixels were already counted.
        if (tiles.get(key) !== FULL_TILE_BITS) {
          tiles.set(key, FULL_TILE_BITS);
          count += rect.w * rect.h;
          bounds.minX = Math.min(bounds.minX, rect.x);
          bounds.minY = Math.min(bounds.minY, rect.y);
          bounds.maxX = Math.max(bounds.maxX, rect.x + rect.w - 1);
          bounds.maxY = Math.max(bounds.maxY, rect.y + rect.h - 1);
        }
        if (count === width * height) break;
        const crossEdge = (x: number, y: number, dx: number, dy: number, length: number) => {
          if (wrap) { x = wrapX(x); y = wrapY(y); }
          else if (!inBounds(x, y)) return;
          const next = keyAt(x, y);
          if (next === key || seen.get(next) === FULL_TILE_BITS) return;
          const index = localAt(x, y);
          if (tileIsEmpty(next, getRect(next))) {
            visit(next, index);
            return;
          }
          const step = dy * SIDE + dx;
          for (let i = 0; i < length; i++) visit(next, index + i * step);
        };
        crossEdge(rect.x, rect.y - 1, 1, 0, rect.w);
        crossEdge(rect.x, rect.y + rect.h, 1, 0, rect.w);
        crossEdge(rect.x - 1, rect.y, 0, 1, rect.h);
        crossEdge(rect.x + rect.w, rect.y, 0, 1, rect.h);
        if (performance.now() >= yieldAt) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          yieldAt = performance.now() + 12;
        }
        continue;
      }
      const pixels = await pixelsAt(key);
      const visited = seen.get(key) ?? new Uint8Array(TILE_BYTES);
      seen.set(key, visited);
      let tail = 0;
      const enqueue = (index: number) => {
        if (bit(visited, index)) return;
        mark(visited, index);
        queue[tail++] = index;
      };
      for (const entry of entries) enqueue(entry);
      let filled = tiles.get(key);
      const crossEdge = (x: number, y: number) => {
        if (wrap) { x = wrapX(x); y = wrapY(y); }
        else if (!inBounds(x, y)) return;
        const next = keyAt(x, y);
        const index = localAt(x, y);
        if (next === key) { enqueue(index); return; }
        visit(next, index);
      };
      for (let head = 0; head < tail; head++) {
        const index = queue[head];
        const lx = index % SIDE;
        const ly = Math.floor(index / SIDE);
        const i = (ly * rect.w + lx) * 4;
        if (colorDistanceRgba(pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3], r, g, b, a) > tolerance) continue;
        if (!filled) { filled = new Uint8Array(TILE_BYTES); tiles.set(key, filled); }
        const x = rect.x + lx;
        const y = rect.y + ly;
        if (!bit(filled, index)) {
          mark(filled, index);
          count++;
          bounds.minX = Math.min(bounds.minX, x);
          bounds.minY = Math.min(bounds.minY, y);
          bounds.maxX = Math.max(bounds.maxX, x);
          bounds.maxY = Math.max(bounds.maxY, y);
        }
        if (lx > 0) enqueue(index - 1); else crossEdge(x - 1, y);
        if (lx + 1 < rect.w) enqueue(index + 1); else crossEdge(x + 1, y);
        if (ly > 0) enqueue(index - SIDE); else crossEdge(x, y - 1);
        if (ly + 1 < rect.h) enqueue(index + SIDE); else crossEdge(x, y + 1);
      }
      if (count === width * height) break;
      if (performance.now() >= yieldAt) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        yieldAt = performance.now() + 12;
      }
    }
    if (count === width * height) break;
  }
  if (!count || !current()) return null;
  return buildTiledMask(width, height, tiles, count, bounds, expand, wrap);
}

/** Split a clipped or wrapped axis at tile edges, keeping the offset in the requested span. */
function* tileSpans(start: number, length: number, size: number, wrap: boolean) {
  if (size <= 0 || length <= 0) return;
  const end = wrap ? start + length : Math.min(start + length, size);
  for (let pos = wrap ? start : Math.max(start, 0); pos < end;) {
    const source = wrap ? ((pos % size) + size) % size : pos;
    const tile = Math.floor(source / SIDE);
    const part = Math.min(end - pos, size - source, SIDE - source % SIDE);
    yield { tile, source: source % SIDE, offset: pos - start, length: part };
    pos += part;
  }
}

/**
 * The result of a tiled fill: one bitset per 256 px tile (bit = pixel filled), how many pixels are
 * set, and their bounds. Masks for any rect are cut from it on demand, grown by `expand` px.
 */
export function buildTiledMask(
  width: number, height: number, tiles: Map<number, Uint8Array>, count: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number }, expand: number, wrap: boolean,
) {
  const cols = Math.ceil(width / SIDE);
  const radius = Math.min(32, Math.max(0, Math.round(expand)));
  const coversCanvas = count === width * height;
  const fullTiles = new Set<number>();
  for (const [key, tile] of tiles) {
    if (tile === FULL_TILE_BITS) {
      fullTiles.add(key);
      continue;
    }
    const w = Math.min(SIDE, width - key % cols * SIDE);
    const h = Math.min(SIDE, height - Math.floor(key / cols) * SIDE);
    const bytes = w >> 3;
    const last = (1 << (w & 7)) - 1;
    let full = true;
    for (let y = 0; y < h && full; y++) {
      const offset = y * (SIDE >> 3);
      for (let x = 0; x < bytes && full; x++) full = tile[offset + x] === 255;
      if (last) full &&= (tile[offset + bytes] & last) === last;
    }
    if (full) fullTiles.add(key);
  }
  const isRectEmpty = (rect: Rect) => {
    if (rect.w <= 0 || rect.h <= 0) return true;
    const w = rect.w + 2 * radius;
    const h = rect.h + 2 * radius;
    const xs = [...tileSpans(rect.x - radius, wrap ? Math.min(w, width) : w, width, wrap)];
    for (const y of tileSpans(rect.y - radius, wrap ? Math.min(h, height) : h, height, wrap)) {
      for (const x of xs) if (tiles.has(y.tile * cols + x.tile)) return false;
    }
    return true;
  };
  const isRectFull = (rect: Rect) => {
    if (rect.w <= 0 || rect.h <= 0) return false;
    if (!wrap && (rect.x < 0 || rect.y < 0 || rect.x + rect.w > width || rect.y + rect.h > height)) return false;
    if (coversCanvas) return true;
    const xs = [...tileSpans(rect.x, wrap ? Math.min(rect.w, width) : rect.w, width, wrap)];
    for (const y of tileSpans(rect.y, wrap ? Math.min(rect.h, height) : rect.h, height, wrap)) {
      for (const x of xs) if (!fullTiles.has(y.tile * cols + x.tile)) return false;
    }
    return xs.length > 0;
  };
  const maskFor = (rect: Rect) => {
    if (isRectFull(rect)) return new Uint8Array(rect.w * rect.h).fill(255);
    if (isRectEmpty(rect)) return new Uint8Array(rect.w * rect.h);
    const w = rect.w + 2 * radius;
    const h = rect.h + 2 * radius;
    const mask = new Uint8Array(w * h);
    const xs = [...tileSpans(rect.x - radius, w, width, wrap)];
    for (const y of tileSpans(rect.y - radius, h, height, wrap)) {
      for (const x of xs) {
        const key = y.tile * cols + x.tile;
        const tile = tiles.get(key);
        if (!tile) continue;
        const full = fullTiles.has(key);
        for (let row = 0; row < y.length; row++) {
          const offset = (y.offset + row) * w + x.offset;
          if (full) mask.fill(255, offset, offset + x.length);
          else {
            const from = (y.source + row) * SIDE + x.source;
            for (let col = 0; col < x.length; col++) {
              if (bit(tile, from + col)) mask[offset + col] = 255;
            }
          }
        }
      }
    }
    if (!radius) return mask;
    const expanded = expandSelectionMask(mask, w, h, radius);
    const result = new Uint8Array(rect.w * rect.h);
    for (let row = 0; row < rect.h; row++) {
      const start = (row + radius) * w + radius;
      result.set(expanded.subarray(start, start + rect.w), row * rect.w);
    }
    return result;
  };
  return {
    coversCanvas,
    bounds: {
      minX: wrap && radius ? 0 : Math.max(0, bounds.minX - radius),
      minY: wrap && radius ? 0 : Math.max(0, bounds.minY - radius),
      maxX: wrap && radius ? width - 1 : Math.min(width - 1, bounds.maxX + radius),
      maxY: wrap && radius ? height - 1 : Math.min(height - 1, bounds.maxY + radius),
    },
    isRectEmpty,
    isRectFull,
    maskFor,
  };
}
