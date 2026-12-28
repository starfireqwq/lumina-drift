import * as lz4 from 'lz4js';
import type { SelectionSnapshot } from '../types/tiles';
import { contractSelectionMask, expandSelectionMask } from './selection-mask';

export const SPARSE_MASK_TILE_SIZE = 256;
export const SPARSE_MASK_PIXEL_THRESHOLD = 16_777_216;
const T = SPARSE_MASK_TILE_SIZE;
type SparseMaskTile = 'solid' | { data: Uint8Array; shared: boolean };
type Mode = 'replace' | 'add' | 'subtract' | 'intersect';
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export interface SparseFilterStripKey {
  key: number;
  y: number;
  h: number;
}

export interface SparseFilterStrip {
  left: number;
  top: number;
  sw: number;
  sh: number;
  x: number;
  w: number;
  keys: SparseFilterStripKey[];
  data: Uint8Array;
}

export interface SparseFilterStripResult {
  index: number;
  data: ArrayBuffer;
}

export class SparseSelectionMask {
  private tiles = new Map<number, SparseMaskTile>();
  private stats?: { bounds: Bounds; count: number };
  private readonly cols: number;
  constructor(readonly width: number, readonly height: number) {
    this.cols = Math.ceil(width / T);
  }

  private empty() { return new SparseSelectionMask(this.width, this.height); }

  clone(): SparseSelectionMask {
    const out = this.empty();
    for (const tile of this.tiles.values()) if (tile !== 'solid') tile.shared = true;
    out.tiles = new Map(this.tiles);
    out.stats = this.stats;
    return out;
  }

  private rect(key: number) {
    const x = key % this.cols * T, y = Math.floor(key / this.cols) * T;
    return { x, y, w: Math.min(T, this.width - x), h: Math.min(T, this.height - y) };
  }

  private writable(key: number, size: number) {
    const tile = this.tiles.get(key);
    if (tile && tile !== 'solid' && !tile.shared) return tile.data;
    const data = !tile ? new Uint8Array(size) : tile === 'solid' ? new Uint8Array(size).fill(255) : tile.data.slice();
    this.tiles.set(key, { data, shared: false });
    return data;
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    const tile = this.tiles.get((y >>> 8) * this.cols + (x >>> 8));
    if (!tile || tile === 'solid') return tile ? 255 : 0;
    return tile.data[(y & 255) * Math.min(T, this.width - (x & ~255)) + (x & 255)];
  }

  set(x: number, y: number, value: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || this.get(x, y) === value) return;
    const key = (y >>> 8) * this.cols + (x >>> 8);
    const { w, h } = this.rect(key);
    this.writable(key, w * h)[(y & 255) * w + (x & 255)] = value;
    this.stats = undefined;
  }

  private visit(x: number, y: number, w: number, h: number,
    fn: (key: number, left: number, top: number, right: number, bottom: number, tw: number, th: number) => void) {
    const endX = Math.min(this.width, x + w), endY = Math.min(this.height, y + h);
    for (let ty = Math.max(0, Math.floor(y / T)) * T; ty < endY; ty += T) {
      for (let tx = Math.max(0, Math.floor(x / T)) * T; tx < endX; tx += T) {
        fn(ty / T * this.cols + tx / T, Math.max(0, x - tx), Math.max(0, y - ty),
          Math.min(T, endX - tx), Math.min(T, endY - ty), Math.min(T, this.width - tx), Math.min(T, this.height - ty));
      }
    }
  }

  readRect(x: number, y: number, w: number, h: number, out?: Uint8Array): Uint8Array {
    if (out && out.length < w * h) throw new RangeError('Mask output too small');
    const dst = out ? out.fill(0, 0, w * h) : new Uint8Array(w * h);
    this.visit(x, y, w, h, (key, l, t, r, b, tw) => {
      const tile = this.tiles.get(key);
      if (!tile) return;
      const pos = this.rect(key);
      let offset = (pos.y + t - y) * w + pos.x + l - x;
      for (let row = t; row < b; row++, offset += w) {
        if (tile === 'solid') dst.fill(255, offset, offset + r - l);
        else dst.set(tile.data.subarray(row * tw + l, row * tw + r), offset);
      }
    });
    return dst;
  }

  fillRect(x: number, y: number, w: number, h: number, value: number): void {
    if (w <= 0 || h <= 0) return;
    this.stats = undefined;
    this.visit(x, y, w, h, (key, l, t, r, b, tw, th) => {
      if (!l && !t && r === tw && b === th && (value === 0 || value === 255)) {
        if (value) this.tiles.set(key, 'solid');
        else this.tiles.delete(key);
        return;
      }
      const tile = this.tiles.get(key);
      if ((!tile && !value) || (tile === 'solid' && value === 255)) return;
      const data = this.writable(key, tw * th);
      for (let row = t; row < b; row++) data.fill(value, row * tw + l, row * tw + r);
      if (b === th && r === tw && value === 255 && data.every(v => v === 255)) this.tiles.set(key, 'solid');
    });
  }

  uniform(x: number, y: number, w: number, h: number) {
    let result = -2;
    this.visit(x, y, w, h, key => {
      const tile = this.tiles.get(key);
      const value = !tile ? 0 : tile === 'solid' ? 255 : -1;
      result = result === -2 || result === value ? value : -1;
    });
    return result;
  }

  invert(): SparseSelectionMask {
    const out = this.empty();
    for (let k = 0; k < this.cols * Math.ceil(this.height / T); k++) {
      const tile = this.tiles.get(k);
      if (!tile) out.tiles.set(k, 'solid');
      else if (tile !== 'solid') out.tiles.set(k, { data: tile.data.map(v => 255 - v), shared: false });
    }
    return out;
  }

  combine(other: SparseSelectionMask, mode: Mode): SparseSelectionMask {
    if (this.width !== other.width || this.height !== other.height) throw new RangeError('Mask dimensions differ');
    if (mode === 'replace') return other.clone();
    const out = this.empty();
    const keys = mode === 'add' ? new Set([...this.tiles.keys(), ...other.tiles.keys()]) : this.tiles.keys();
    for (const key of keys) {
      const a = this.tiles.get(key), b = other.tiles.get(key);
      let tile: SparseMaskTile | undefined;
      if (!a || !b) tile = mode === 'add' ? a ?? b : mode === 'subtract' ? a : undefined;
      else if (mode === 'add' && (a === 'solid' || b === 'solid')) tile = 'solid';
      else if (mode === 'intersect' && (a === 'solid' || b === 'solid')) tile = a === 'solid' ? b : a;
      else if (mode === 'subtract' && b === 'solid') continue;
      else if (a === 'solid' && b !== 'solid') {
        out.store(key, b.data.map(v => 255 - v));
        continue;
      } else if (a !== 'solid' && b !== 'solid') {
        out.store(key, a.data.map((v, i) => mode === 'add' ? Math.max(v, b.data[i])
          : mode === 'intersect' ? Math.min(v, b.data[i]) : Math.round(v * (1 - b.data[i] / 255))));
        continue;
      }
      if (tile) {
        if (tile !== 'solid') tile.shared = true;
        out.tiles.set(key, tile);
      }
    }
    return out;
  }

  private store(key: number, data: Uint8Array) {
    if (!data.some(Boolean)) this.tiles.delete(key);
    else this.tiles.set(key, data.every(v => v === 255) ? 'solid' : { data, shared: false });
  }

  private filter(pad: number, run: (src: Uint8Array, w: number, h: number) => Uint8Array) {
    const { out, strips } = this.planFilterStrips(pad);
    return this.applyFilterStripResults(out, strips, strips.map(s => run(s.data, s.sw, s.sh)));
  }

  planFilterStrips(pad: number): { out: SparseSelectionMask; strips: SparseFilterStrip[] } {
    const strips: SparseFilterStrip[] = [];
    const out = this.empty();
    const candidates = new Set<number>();
    for (const key of this.tiles.keys()) {
      const { x, y, w, h } = this.rect(key);
      this.visit(x - pad, y - pad, w + 2 * pad, h + 2 * pad, k => candidates.add(k));
    }
    // Vertical running sums use Float32. Keep adjacent tiles in each column
    // together so the rounding history is continuous across horizontal seams.
    const mixed = new Set<number>();
    for (const key of candidates) {
      const { x, y, w, h } = this.rect(key);
      const value = this.uniform(x - pad, y - pad, w + 2 * pad, h + 2 * pad);
      if (value === 255) out.tiles.set(key, 'solid');
      else if (value !== 0) mixed.add(key);
    }
    for (const key of mixed) {
      if (mixed.has(key - this.cols)) continue;
      const { x, y, w } = this.rect(key);
      let last = key;
      while (mixed.has(last + this.cols)) last += this.cols;
      const bottom = this.rect(last);
      const left = Math.max(0, x - pad), top = Math.max(0, y - pad);
      const sw = Math.min(this.width, x + w + pad) - left;
      const sh = Math.min(this.height, bottom.y + bottom.h + pad) - top;
      const keys: SparseFilterStripKey[] = [];
      for (let k = key; k <= last; k += this.cols) {
        const { y, h } = this.rect(k);
        keys.push({ key: k, y, h });
      }
      strips.push({ left, top, sw, sh, x, w, keys, data: this.readRect(left, top, sw, sh) });
    }
    return { out, strips };
  }

  applyFilterStripResults(
    out: SparseSelectionMask, strips: ReadonlyArray<SparseFilterStrip>, results: ReadonlyArray<Uint8Array>,
  ): SparseSelectionMask {
    for (const [idx, { left, top, sw, x, w, keys }] of strips.entries()) {
      const result = results[idx];
      for (const pos of keys) {
        const data = new Uint8Array(w * pos.h);
        for (let j = 0; j < pos.h; j++) {
          const start = (pos.y + j - top) * sw + x - left;
          data.set(result.subarray(start, start + w), j * w);
        }
        out.store(pos.key, data);
      }
    }
    return out;
  }

  morph(deltaPx: number): SparseSelectionMask {
    const r = Math.min(32, Math.round(Math.abs(deltaPx)));
    const op = deltaPx > 0 ? expandSelectionMask : contractSelectionMask;
    return r ? this.filter(r + 1, (src, w, h) => op(src, w, h, r)) : this.clone();
  }

  feather(radiusPx: number, threshold = false): SparseSelectionMask {
    const r = Math.round(radiusPx);
    if (r < 1) return this.clone();
    return this.filter(3 * r, (src, w, h) => {
      const data = featherDenseMask(src, w, h, r);
      return threshold ? data.map(v => v >= 128 ? 255 : 0) : data;
    });
  }

  private measure() {
    if (this.stats) return this.stats;
    let count = 0, minX = this.width, minY = this.height, maxX = -1, maxY = -1;
    for (const [key, tile] of this.tiles) {
      const { x, y, w, h } = this.rect(key);
      if (tile === 'solid') {
        count += w * h;
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w - 1); maxY = Math.max(maxY, y + h - 1);
        continue;
      }
      const start = count;
      for (let i = 0; i < tile.data.length; i++) {
        if (!tile.data[i]) continue;
        const px = x + i % w, py = y + Math.floor(i / w);
        count++;
        minX = Math.min(minX, px); minY = Math.min(minY, py);
        maxX = Math.max(maxX, px); maxY = Math.max(maxY, py);
      }
      if (count === start) this.tiles.delete(key);
      else if (count - start === w * h && tile.data.every(v => v === 255)) this.tiles.set(key, 'solid');
    }
    const bounds = count ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    return this.stats = { count, bounds };
  }

  getBounds(): Bounds { return { ...this.measure().bounds }; }
  getActivePixelCount(): number { return this.measure().count; }
  memoryBytes(): number {
    let bytes = 0;
    for (const tile of this.tiles.values()) if (tile !== 'solid') bytes += tile.data.byteLength;
    return bytes;
  }

  writeRect(x: number, y: number, w: number, h: number, src: Uint8Array) {
    this.stats = undefined;
    this.visit(x, y, w, h, (key, l, t, r, b, tw, th) => {
      const pos = this.rect(key);
      const data = this.writable(key, tw * th);
      for (let j = t; j < b; j++) {
        const start = (pos.y + j - y) * w + pos.x + l - x;
        data.set(src.subarray(start, start + r - l), j * tw + l);
      }
      if (b === th) this.store(key, data);
    });
  }

  translated(dx: number, dy: number) {
    const out = this.empty();
    for (const [key, tile] of this.tiles) {
      const { x, y, w, h } = this.rect(key);
      if (tile === 'solid') out.fillRect(x + dx, y + dy, w, h, 255);
      else out.writeRect(x + dx, y + dy, w, h, tile.data);
    }
    return out;
  }

  static fromDense(data: Uint8Array, width: number, height: number) {
    const mask = new SparseSelectionMask(width, height);
    mask.writeRect(0, 0, width, height, data);
    return mask;
  }

  toDense() {
    if (this.width * this.height > 134_217_728) throw new RangeError('Mask too large for dense export');
    return this.readRect(0, 0, this.width, this.height);
  }

  toBoundsDense() {
    const bounds = this.getBounds();
    const width = this.getActivePixelCount() ? bounds.maxX - bounds.minX + 1 : 0;
    const height = width ? bounds.maxY - bounds.minY + 1 : 0;
    if (width * height > 134_217_728) throw new RangeError('Mask bounds too large for dense export');
    return { bounds, width, height, data: this.readRect(bounds.minX, bounds.minY, width, height) };
  }
}

export function featherDenseMask(
  data: Uint8Array,
  width: number,
  height: number,
  radius: number,
  bounds?: { minX: number; minY: number; maxX: number; maxY: number },
): Uint8Array {
  const r = Math.round(radius);
  if (r < 1 || width <= 0 || height <= 0) return data.slice();

  const pad = r * 3;
  const x0 = bounds ? Math.max(0, bounds.minX - pad) : 0;
  const y0 = bounds ? Math.max(0, bounds.minY - pad) : 0;
  const x1 = bounds ? Math.min(width - 1, bounds.maxX + pad) : width - 1;
  const y1 = bounds ? Math.min(height - 1, bounds.maxY + pad) : height - 1;
  if (x1 < x0 || y1 < y0) return new Uint8Array(width * height);

  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const roiLen = rw * rh;
  let src = new Float32Array(roiLen);
  let dst = new Float32Array(roiLen);

  // Copy ROI from full mask
  for (let y = 0; y < rh; y++) {
    const srcOff = (y0 + y) * width + x0;
    const dstOff = y * rw;
    for (let x = 0; x < rw; x++) {
      src[dstOff + x] = data[srcOff + x];
    }
  }

  const win = 2 * r + 1;
  const inv = 1 / win;
  const colSum = new Float32Array(rw);
  const maxX = rw - 1;
  const maxY = rh - 1;

  for (let passIdx = 0; passIdx < 3; passIdx++) {
    // Horizontal pass (row-major)
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      const firstVal = src[row];
      let sum = firstVal * (r + 1);
      for (let k = 1; k <= r; k++) {
        sum += src[row + (k < rw ? k : maxX)];
      }
      if (rw > win + 1) {
        // Left clamped edge: x in [0, r]
        for (let x = 0; x <= r; x++) {
          dst[row + x] = sum * inv;
          sum += src[row + x + r + 1] - firstVal;
        }
        // Unclamped interior: x in [r + 1, rw - r - 2]
        const midEnd = rw - r - 1;
        for (let x = r + 1; x < midEnd; x++) {
          dst[row + x] = sum * inv;
          sum += src[row + x + r + 1] - src[row + x - r];
        }
        // Right clamped edge: x in [rw - r - 1, rw - 1]
        const lastVal = src[row + maxX];
        for (let x = midEnd; x < rw; x++) {
          dst[row + x] = sum * inv;
          sum += lastVal - src[row + x - r];
        }
      } else {
        for (let x = 0; x < rw; x++) {
          dst[row + x] = sum * inv;
          const addX = x + r + 1 < rw ? x + r + 1 : maxX;
          const subX = x - r > 0 ? x - r : 0;
          sum += src[row + addX] - src[row + subX];
        }
      }
    }

    // Swap: dst -> src for vertical pass
    let tmp = src;
    src = dst;
    dst = tmp;

    // Vertical pass (row-major rolling column sums for sequential L1/L2 cache access)
    for (let x = 0; x < rw; x++) {
      colSum[x] = src[x] * (r + 1);
    }
    for (let k = 1; k <= r; k++) {
      const kr = (k < rh ? k : maxY) * rw;
      for (let x = 0; x < rw; x++) {
        colSum[x] += src[kr + x];
      }
    }
    for (let y = 0; y < rh; y++) {
      const dstRow = y * rw;
      const addRow = (y + r + 1 < rh ? y + r + 1 : maxY) * rw;
      const subRow = (y - r > 0 ? y - r : 0) * rw;
      for (let x = 0; x < rw; x++) {
        dst[dstRow + x] = colSum[x] * inv;
        colSum[x] += src[addRow + x] - src[subRow + x];
      }
    }

    // Swap: dst -> src for next iteration / output
    tmp = src;
    src = dst;
    dst = tmp;
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < rh; y++) {
    const srcOff = y * rw;
    const dstOff = (y0 + y) * width + x0;
    for (let x = 0; x < rw; x++) {
      const v = Math.round(src[srcOff + x]);
      out[dstOff + x] = v <= 0 ? 0 : v >= 255 ? 255 : v;
    }
  }
  return out;
}

// Keep the existing row-major LZ4 frame format. Each strip starts with an empty
// dictionary, so its payload can be appended to a single frame verbatim.
export function sparseSnapshot(mask: SparseSelectionMask): SelectionSnapshot {
  const bounds = mask.getBounds();
  const { minX, minY, maxX, maxY } = bounds;
  const w = maxX - minX + 1;
  const rows = Math.min(256, Math.floor(4194304 / w));
  const cache = new Map<number, Uint8Array>();
  const parts: Uint8Array[] = [];
  let size = 4;
  for (let y = minY; y <= maxY; y += rows) {
    const h = Math.min(rows, maxY - y + 1);
    const uniform = mask.uniform(minX, y, w, h);
    let frame = h === rows ? cache.get(uniform) : undefined;
    if (!frame) {
      frame = lz4.compress(mask.readRect(minX, y, w, h));
      if (uniform >= 0 && h === rows) cache.set(uniform, frame);
    }
    const part = frame.subarray(parts.length ? 7 : 0, frame.length - 4);
    parts.push(part);
    size += part.length;
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { data.set(part, offset); offset += part.length; }
  return { width: mask.width, height: mask.height, bounds, activePixelCount: mask.getActivePixelCount(), compression: 'lz4', data };
}

export function restoreSparseSnapshot(snap: SelectionSnapshot, width: number, height: number) {
  const out = new SparseSelectionMask(width, height);
  const { data, bounds: { minX, minY, maxX, maxY } } = snap;
  const w = maxX - minX + 1, h = maxY - minY + 1;
  if (snap.compression === 'raw') {
    out.writeRect(minX, minY, w, h, data);
    return out;
  }
  // Older frames may reference the preceding 64 KiB and split rows across blocks.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 0x184d2204 || data[4] !== 0x40) throw new Error('Invalid selection frame');
  const history = 65536;
  const scratch = new Uint8Array(history + Math.min(4194304, w * h) + w);
  let offset = 7, pending = 0, y = minY;
  // Cache only known independent encodings, never arbitrary linked blocks.
  const stripHeight = Math.min(256, Math.floor(4194304 / w));
  const solidBlocks = new Map<number, Uint8Array>();
  let runStart = y, runValue = -1;
  const flush = () => {
    if (runValue === 255) out.fillRect(minX, runStart, w, y - runStart, 255);
    runValue = -1;
  };
  while (true) {
    const header = view.getUint32(offset, true);
    offset += 4;
    if (!header) break;
    const size = header & 0x7fffffff;
    if (offset + size > data.length || size > 4194304) throw new Error('Invalid selection block');
    if (!pending && stripHeight * w >= history && y + stripHeight <= maxY + 1) {
      let matched = false;
      for (const value of [0, 255]) {
        let block = solidBlocks.get(value);
        if (!block) {
          block = lz4.compress(new Uint8Array(stripHeight * w).fill(value)).subarray(7, -4);
          solidBlocks.set(value, block);
        }
        if (block.length !== size + 4) continue;
        let i = 0;
        while (i < block.length && block[i] === data[offset - 4 + i]) i++;
        if (i !== block.length) continue;
        if (runValue !== value) {
          flush();
          runValue = value;
          runStart = y;
          scratch.fill(value, 0, history);
        }
        y += stripHeight;
        offset += size;
        matched = true;
        break;
      }
      if (matched) continue;
    }
    flush();
    let end = history + pending;
    if (header >>> 31) {
      scratch.set(data.subarray(offset, offset + size), end);
      end += size;
    } else {
      end = lz4.decompressBlock(data, scratch, offset, size, end);
    }
    offset += size;
    const rows = Math.floor((end - history) / w);
    if (end > scratch.length || y + rows > maxY + 1) throw new Error('Oversized selection block');
    if (rows) out.writeRect(minX, y, w, rows, scratch.subarray(history, history + rows * w));
    y += rows;
    pending = end - history - rows * w;
    scratch.copyWithin(0, rows * w, end);
  }
  flush();
  if (pending || y !== maxY + 1) throw new Error('Incomplete selection frame');
  return out;
}
