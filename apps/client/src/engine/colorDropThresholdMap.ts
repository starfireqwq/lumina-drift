import { colorDistanceRgba, type Point2D } from '@atelier/shared';
import { TILE_SIDE } from './tiledBucketFill';

const UNREACHABLE = 256;
const TILE_AREA = TILE_SIDE * TILE_SIDE;
const CHUNK_SIZE = 1024;

interface QueueChunk {
  values: Uint32Array;
  next?: QueueChunk;
}

interface Bucket {
  head: QueueChunk;
  tail: QueueChunk;
  read: number;
  write: number;
}

/** FIFO within each tolerance. A flood may only add work at the current or a higher level. */
export class ThresholdBucketQueue {
  private readonly buckets: Array<Bucket | undefined> = new Array(256);
  private spare?: QueueChunk;
  private cursor = 0;

  get level() { return this.cursor; }

  private takeChunk(): QueueChunk {
    const chunk = this.spare;
    if (!chunk) return { values: new Uint32Array(CHUNK_SIZE) };
    this.spare = chunk.next;
    chunk.next = undefined;
    return chunk;
  }

  push(level: number, node: number) {
    let bucket = this.buckets[level];
    if (!bucket) {
      const chunk = this.takeChunk();
      bucket = this.buckets[level] = { head: chunk, tail: chunk, read: 0, write: 0 };
    } else if (bucket.write === CHUNK_SIZE) {
      const chunk = this.takeChunk();
      bucket.tail.next = chunk;
      bucket.tail = chunk;
      bucket.write = 0;
    }
    bucket.tail.values[bucket.write++] = node;
  }

  shift(): number | undefined {
    for (; this.cursor < UNREACHABLE; this.cursor++) {
      const bucket = this.buckets[this.cursor];
      if (!bucket) continue;
      const head = bucket.head;
      const node = head.values[bucket.read++];
      if (head === bucket.tail ? bucket.read === bucket.write : bucket.read === CHUNK_SIZE) {
        if (head.next) {
          bucket.head = head.next;
          bucket.read = 0;
        } else this.buckets[this.cursor] = undefined;
        head.next = this.spare;
        this.spare = head;
      }
      return node;
    }
    return undefined;
  }
}

export interface ThresholdRect { x: number; y: number; w: number; h: number }
interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
interface Mask {
  coversCanvas: boolean;
  bounds: Bounds;
  maskFor(rect: ThresholdRect): Uint8Array<ArrayBuffer>;
  isRectEmpty(rect: ThresholdRect): boolean;
  isRectFull(rect: ThresholdRect): boolean;
}

interface ThresholdTile extends ThresholdRect {
  uniform: number;
  minimum: number;
  values?: Uint8Array;
  atMaximum?: Uint8Array;
}

const hasBit = (bytes: Uint8Array, index: number) => bytes[index >> 3] & (1 << (index & 7));
const setBit = (bytes: Uint8Array, index: number) => { bytes[index >> 3] |= 1 << (index & 7); };

function thresholdInTile(tile: ThresholdTile, offset: number) {
  if (!tile.values) return tile.uniform;
  const value = tile.values[offset];
  // The RGBA metric can exceed 255. Keep those pixels distinct from reachable pixels at 255.
  return value < 255 || (tile.atMaximum && hasBit(tile.atMaximum, offset)) ? value : UNREACHABLE;
}

export interface ColorDropThresholdMap {
  thresholdAt(x: number, y: number): number;
  mask(tolerance: number): Mask;
}

/** The resulting map only owns threshold tiles, with one byte per mixed pixel and scalar uniform tiles. */
function makeThresholdMap(
  width: number, height: number, cols: number, tiles: ThresholdTile[], boundsByLevel: Bounds[], counts: Float64Array,
): ColorDropThresholdMap {
  function* intersectTiles({ x, y, w, h }: ThresholdRect) {
    if (w <= 0 || h <= 0) return;
    for (let row = Math.floor(y / TILE_SIDE); row <= Math.floor((y + h - 1) / TILE_SIDE); row++) {
      for (let col = Math.floor(x / TILE_SIDE); col <= Math.floor((x + w - 1) / TILE_SIDE); col++) {
        yield tiles[row * cols + col];
      }
    }
  }
  return {
    thresholdAt(x, y) {
      const tile = tiles[Math.floor(y / TILE_SIDE) * cols + Math.floor(x / TILE_SIDE)];
      return thresholdInTile(tile, (y - tile.y) * tile.w + x - tile.x);
    },
    mask(tolerance) {
      const level = Math.max(0, Math.min(255, Math.floor(tolerance)));
      const bounds = boundsByLevel[level];
      const coversCanvas = counts[level] === width * height;
      return {
        bounds,
        coversCanvas,
        isRectEmpty(rect) {
          for (const tile of intersectTiles(rect)) if (tile.minimum <= level) return false;
          return true;
        },
        isRectFull(rect) {
          if (coversCanvas) return true;
          for (const tile of intersectTiles(rect)) if (tile.values || tile.uniform > level) return false;
          return true;
        },
        maskFor(rect) {
          const data = new Uint8Array(rect.w * rect.h);
          if (coversCanvas) return data.fill(255);
          for (const tile of intersectTiles(rect)) {
            if (tile.minimum > level) continue;
            const left = Math.max(rect.x, tile.x);
            const right = Math.min(rect.x + rect.w, tile.x + tile.w);
            const bottom = Math.min(rect.y + rect.h, tile.y + tile.h);
            for (let y = Math.max(rect.y, tile.y); y < bottom; y++) {
              const to = (y - rect.y) * rect.w + left - rect.x;
              if (!tile.values) data.fill(255, to, to + right - left);
              else {
                const from = (y - tile.y) * tile.w + left - tile.x;
                for (let dx = 0; dx < right - left; dx++) {
                  if (thresholdInTile(tile, from + dx) <= level) data[to + dx] = 255;
                }
              }
            }
          }
          return data;
        },
      };
    },
  };
}

function includeBounds(bounds: Bounds, x: number, y: number, right: number, bottom: number) {
  bounds.minX = Math.min(bounds.minX, x);
  bounds.minY = Math.min(bounds.minY, y);
  bounds.maxX = Math.max(bounds.maxX, right);
  bounds.maxY = Math.max(bounds.maxY, bottom);
}

interface BuildOptions {
  current: () => boolean;
  isRectEmpty?: (rect: ThresholdRect) => boolean;
  /** Small canvases use the same single read as the existing non-tiled bucket. */
  tiled?: boolean;
}

/** Build exact four-way minimax distances, using the same seed-relative metric as the paint bucket. */
export async function buildColorDropThresholdMap(
  width: number, height: number, seeds: readonly Point2D[], wrap: boolean,
  read: (rect: ThresholdRect) => Promise<Uint8Array>, { current, isRectEmpty, tiled = true }: BuildOptions,
): Promise<ColorDropThresholdMap | null> {
  const cols = Math.ceil(width / TILE_SIDE);
  const rows = Math.ceil(height / TILE_SIDE);
  if (width <= 0 || height <= 0 || !current()) return null;
  const tiles: ThresholdTile[] = new Array(cols * rows);
  const source: Array<number | DataView> = new Array(tiles.length);
  let deadline = performance.now() + 6;
  const pause = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    deadline = performance.now() + 6;
    return current();
  };
  const blockW = tiled ? TILE_SIDE * 4 : width;
  const blockH = tiled ? TILE_SIDE * 4 : height;
  for (let y = 0; y < height; y += blockH) {
    for (let x = 0; x < width; x += blockW) {
      const block = { x, y, w: Math.min(blockW, width - x), h: Math.min(blockH, height - y) };
      const emptyBlock = isRectEmpty?.(block);
      const rgba = emptyBlock ? null : await read(block);
      if (!current() || (rgba && rgba.length !== block.w * block.h * 4)) return null;
      const view = rgba && new DataView(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      for (let ty = y; ty < y + block.h; ty += TILE_SIDE) {
        for (let tx = x; tx < x + block.w; tx += TILE_SIDE) {
          const key = Math.floor(ty / TILE_SIDE) * cols + Math.floor(tx / TILE_SIDE);
          const w = Math.min(TILE_SIDE, width - tx);
          const h = Math.min(TILE_SIDE, height - ty);
          const tile: ThresholdTile = { x: tx, y: ty, w, h, uniform: UNREACHABLE, minimum: UNREACHABLE };
          tiles[key] = tile;
          source[key] = 0;
          if (view && rgba && !isRectEmpty?.(tile)) {
            const from = ((ty - y) * block.w + tx - x) * 4;
            const first = view.getUint32(from, true);
            let uniform = true;
            for (let row = 0; row < h && uniform; row++) {
              const offset = from + row * block.w * 4;
              for (let col = 0; col < w && uniform; col++) uniform = view.getUint32(offset + col * 4, true) === first;
            }
            source[key] = first;
            if (!uniform) {
              const data = new Uint8Array(w * h * 4);
              for (let row = 0; row < h; row++) {
                const offset = from + row * block.w * 4;
                data.set(rgba.subarray(offset, offset + w * 4), row * w * 4);
              }
              source[key] = new DataView(data.buffer);
              tile.values = new Uint8Array(w * h).fill(255);
            }
          }
          if (performance.now() >= deadline && !(await pause())) return null;
        }
      }
    }
  }

  const seedGroups = new Map<number, Array<{ key: number; offset: number }>>();
  for (const seed of seeds) {
    if (!Number.isFinite(seed.x) || !Number.isFinite(seed.y)) continue;
    const sx = Math.round(seed.x);
    const sy = Math.round(seed.y);
    const x = wrap ? ((sx % width) + width) % width : sx;
    const y = wrap ? ((sy % height) + height) % height : sy;
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const key = Math.floor(y / TILE_SIDE) * cols + Math.floor(x / TILE_SIDE);
    const tile = tiles[key];
    const offset = (y - tile.y) * tile.w + x - tile.x;
    const pixels = source[key];
    const color = typeof pixels === 'number' ? pixels : pixels.getUint32(offset * 4, true);
    const group = seedGroups.get(color);
    if (group) group.push({ key, offset });
    else seedGroups.set(color, [{ key, offset }]);
  }
  if (!seedGroups.size) return null;

  const bounds = Array.from({ length: 256 }, () => ({ minX: width, minY: height, maxX: -1, maxY: -1 }));
  const counts = new Float64Array(256);
  for (const [seedColor, starts] of seedGroups) {
    const queue = new ThresholdBucketQueue();
    const seenTiles = new Uint8Array(tiles.length);
    const seenPixels: Array<Uint8Array | undefined> = new Array(tiles.length);
    const r = seedColor & 255, g = (seedColor >>> 8) & 255, b = (seedColor >>> 16) & 255, a = seedColor >>> 24;
    const visit = (key: number, offset: number) => {
      const tile = tiles[key];
      const pixels = source[key];
      if (typeof pixels === 'number') {
        if (seenTiles[key]) return;
        seenTiles[key] = 1;
        offset = 0;
      } else {
        const seen = seenPixels[key] ?? (seenPixels[key] = new Uint8Array(Math.ceil(tile.w * tile.h / 8)));
        if (hasBit(seen, offset)) return;
        setBit(seen, offset);
      }
      const color = typeof pixels === 'number' ? pixels : pixels.getUint32(offset * 4, true);
      const distance = color === seedColor ? 0 : Math.ceil(colorDistanceRgba(
        color & 255, (color >>> 8) & 255, (color >>> 16) & 255, color >>> 24, r, g, b, a,
      ));
      // The entering pixel has a fixed cost for this seed color. The first neighbor popped has
      // the lowest path cost, so the node only has to be enqueued once for this group of seeds.
      const level = Math.max(queue.level, distance);
      if (level >= UNREACHABLE) return;
      queue.push(level, key * TILE_AREA + offset);
      const prior = thresholdInTile(tile, offset);
      if (level >= prior) return;
      tile.minimum = Math.min(tile.minimum, level);
      const area = tile.values ? 1 : tile.w * tile.h;
      if (prior < UNREACHABLE) counts[prior] -= area;
      counts[level] += area;
      if (tile.values) {
        tile.values[offset] = level;
        if (level === 255) {
          tile.atMaximum ??= new Uint8Array(Math.ceil(tile.w * tile.h / 8));
          setBit(tile.atMaximum, offset);
        }
        const x = tile.x + offset % tile.w;
        const y = tile.y + Math.floor(offset / tile.w);
        includeBounds(bounds[level], x, y, x, y);
      } else {
        tile.uniform = level;
        includeBounds(bounds[level], tile.x, tile.y, tile.x + tile.w - 1, tile.y + tile.h - 1);
      }
    };

    for (const { key, offset } of starts) visit(key, offset);
    let processed = 0;
    for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
      const key = Math.floor(node / TILE_AREA);
      const offset = node % TILE_AREA;
      const tile = tiles[key];
      const col = key % cols;
      const row = Math.floor(key / cols);
      const left = col > 0 ? key - 1 : wrap ? key + cols - 1 : -1;
      const right = col < cols - 1 ? key + 1 : wrap ? key - cols + 1 : -1;
      const top = row > 0 ? key - cols : wrap ? key + (rows - 1) * cols : -1;
      const bottom = row < rows - 1 ? key + cols : wrap ? col : -1;
      if (tile.values) {
        const x = offset % tile.w;
        const y = Math.floor(offset / tile.w);
        if (x > 0) visit(key, offset - 1);
        else if (left >= 0) visit(left, (y + 1) * tiles[left].w - 1);
        if (x < tile.w - 1) visit(key, offset + 1);
        else if (right >= 0) visit(right, y * tiles[right].w);
        if (y > 0) visit(key, offset - tile.w);
        else if (top >= 0) visit(top, (tiles[top].h - 1) * tile.w + x);
        if (y < tile.h - 1) visit(key, offset + tile.w);
        else if (bottom >= 0) visit(bottom, x);
        processed++;
      } else {
        // A constant tile is one connected node. Only mixed neighbors need each edge pixel.
        const visitEdge = (neighbor: number, offset: number, stride: number, length: number) => {
          if (tiles[neighbor].values) {
            for (let i = 0; i < length; i++) visit(neighbor, offset + i * stride);
          } else visit(neighbor, 0);
        };
        if (left >= 0) visitEdge(left, tiles[left].w - 1, tiles[left].w, tile.h);
        if (right >= 0) visitEdge(right, 0, tiles[right].w, tile.h);
        if (top >= 0) visitEdge(top, (tiles[top].h - 1) * tile.w, 1, tile.w);
        if (bottom >= 0) visitEdge(bottom, 0, 1, tile.w);
        processed += TILE_SIDE;
      }
      if (processed >= 256) {
        processed = 0;
        if (performance.now() >= deadline && !(await pause())) return null;
      }
    }
  }

  for (let level = 1; level < 256; level++) {
    const prev = bounds[level - 1];
    includeBounds(bounds[level], prev.minX, prev.minY, prev.maxX, prev.maxY);
    counts[level] += counts[level - 1];
  }
  return current() ? makeThresholdMap(width, height, cols, tiles, bounds, counts) : null;
}
