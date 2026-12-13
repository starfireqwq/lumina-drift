import { inflateRawSync } from './raw-inflate';

/**
 * Compact lossless tile encoding (`compression: 'ltile'`) shared between `.ltiles` v2
 * files and in-memory cold tile storage.
 *
 * Wire format of `TileData.data` when `compression === 'ltile'`:
 * - kind = 2 (solid):            [2, r, g, b, a]                                 (5 bytes)
 * - kind = 3 (gray8-up-deflate): [3, wLo, wHi, ...deflateRaw(upFilteredGray8)]   (3 + N bytes)
 * - kind = 4 (rgba-sub-deflate): [4, ...deflateRaw(subFilteredRgba)]             (1 + N bytes)
 */

export const LTILE_KIND_RAW = 0;
export const LTILE_KIND_LZ4 = 1;
export const LTILE_KIND_SOLID = 2;
export const LTILE_KIND_GRAY8_UP_DEFLATE = 3;
export const LTILE_KIND_RGBA_SUB_DEFLATE = 4;

export type TilePixelClass =
  | { kind: 'empty' }
  | { kind: 'solid'; r: number; g: number; b: number; a: number }
  | { kind: 'gray8-opaque' }
  | { kind: 'rgba' };

/** Single-pass lossless classification of premultiplied RGBA pixels. */
export function classifyTilePixels(rgba: Uint8Array): TilePixelClass {
  const len = rgba.length;
  if (len < 4) return { kind: 'empty' };
  const r0 = rgba[0];
  const g0 = rgba[1];
  const b0 = rgba[2];
  const a0 = rgba[3];
  let allZero = true;
  let allSame = true;
  let allGrayOpaque = true;

  for (let i = 0; i < len; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (a !== 0 || r !== 0 || g !== 0 || b !== 0) allZero = false;
    if (r !== r0 || g !== g0 || b !== b0 || a !== a0) allSame = false;
    if (a !== 255 || r !== g || g !== b) allGrayOpaque = false;
  }

  if (allZero) return { kind: 'empty' };
  if (allSame) return { kind: 'solid', r: r0, g: g0, b: b0, a: a0 };
  if (allGrayOpaque) return { kind: 'gray8-opaque' };
  return { kind: 'rgba' };
}

/** Extracts 1-byte grayscale (R channel) with PNG Up vertical delta filter. */
export function filterGray8Up(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let x = 0; x < width; x++) {
    out[x] = rgba[x * 4];
  }
  for (let y = 1; y < height; y++) {
    const row = y * width;
    const prevRow = row - width;
    for (let x = 0; x < width; x++) {
      out[row + x] = (rgba[(row + x) * 4] - rgba[(prevRow + x) * 4]) & 0xff;
    }
  }
  return out;
}

/** Reconstructs RGBA from Up-filtered grayscale bytes into `dst`. */
export function unfilterGray8UpToRgba(filtered: Uint8Array, width: number, height: number, dst: Uint8Array): Uint8Array {
  const rowBuf = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = (filtered[row + x] + rowBuf[x]) & 0xff;
      rowBuf[x] = v;
      const p = (row + x) * 4;
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    }
  }
  return dst;
}

/** Applies 4-byte horizontal PNG Sub delta filter to RGBA pixels. */
export function filterRgbaSub(rgba: Uint8Array): Uint8Array {
  const len = rgba.length;
  const out = new Uint8Array(len);
  if (len === 0) return out;
  out[0] = rgba[0];
  out[1] = rgba[1];
  out[2] = rgba[2];
  out[3] = rgba[3];
  for (let i = 4; i < len; i++) {
    out[i] = (rgba[i] - rgba[i - 4]) & 0xff;
  }
  return out;
}

/** Reverses 4-byte horizontal Sub delta filter in-place or into `dst`. */
export function unfilterRgbaSub(filtered: Uint8Array, dst: Uint8Array): Uint8Array {
  const len = filtered.length;
  if (len === 0) return dst;
  dst[0] = filtered[0];
  dst[1] = filtered[1];
  dst[2] = filtered[2];
  dst[3] = filtered[3];
  for (let i = 4; i < len; i++) {
    dst[i] = (filtered[i] + dst[i - 4]) & 0xff;
  }
  return dst;
}

/** Returns packed uint32 `(r | (g << 8) | (b << 16) | (a << 24)) >>> 0` if `data` is a solid ltile, else null. */
export function readSolidLTileColor(data: Uint8Array): number | null {
  if (data.length === 5 && data[0] === LTILE_KIND_SOLID) {
    return (data[1] | (data[2] << 8) | (data[3] << 16) | (data[4] << 24)) >>> 0;
  }
  return null;
}

/** Fills `dst` with a solid RGBA color (fast 32-bit fill). */
export function fillSolidRgba(dst: Uint8Array, r: number, g: number, b: number, a: number): Uint8Array {
  if (dst.byteOffset % 4 === 0 && dst.length % 4 === 0) {
    const u32 = new Uint32Array(dst.buffer, dst.byteOffset, dst.length >>> 2);
    u32.fill((r | (g << 8) | (b << 16) | (a << 24)) >>> 0);
    return dst;
  }
  for (let i = 0; i < dst.length; i += 4) {
    dst[i] = r;
    dst[i + 1] = g;
    dst[i + 2] = b;
    dst[i + 3] = a;
  }
  return dst;
}

/** Synchronous decode of a tagged `ltile` payload into premultiplied RGBA bytes. */
export function decodeLTileSync(data: Uint8Array, expectedLength: number, out?: Uint8Array): Uint8Array {
  const dst = out && out.length >= expectedLength
    ? (out.length === expectedLength ? out : out.subarray(0, expectedLength))
    : new Uint8Array(expectedLength);
  if (data.length < 2 || expectedLength <= 0) return dst;
  const kind = data[0];

  if (kind === LTILE_KIND_SOLID && data.length === 5) {
    return fillSolidRgba(dst, data[1], data[2], data[3], data[4]);
  }
  if (kind === LTILE_KIND_GRAY8_UP_DEFLATE && data.length > 3) {
    const width = data[1] | (data[2] << 8);
    const pixels = expectedLength >>> 2;
    if (width <= 0 || pixels % width !== 0) {
      throw new Error('Invalid gray8 ltile dimensions');
    }
    const height = pixels / width;
    const filtered = inflateRawSync(data.subarray(3), pixels);
    return unfilterGray8UpToRgba(filtered, width, height, dst);
  }
  if (kind === LTILE_KIND_RGBA_SUB_DEFLATE && data.length > 1) {
    const filtered = inflateRawSync(data.subarray(1), expectedLength, dst);
    return unfilterRgbaSub(filtered, dst);
  }
  throw new Error(`Unsupported ltile kind: ${kind}`);
}

/** Native browser/worker async inflate using Chromium C++ DecompressionStream('deflate-raw'). */
export async function inflateRawAsync(data: Uint8Array, expectedLength: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const writePromise = writer.write(copy).then(() => writer.close());
    const reader = ds.readable.getReader();
    const out = new Uint8Array(expectedLength);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (offset + value.byteLength > expectedLength) {
          throw new Error('Inflated tile exceeds expected size');
        }
        out.set(value, offset);
        offset += value.byteLength;
      }
      await writePromise;
    } finally {
      reader.releaseLock();
    }
    if (offset !== expectedLength) {
      throw new Error(`Inflated tile size mismatch: got ${offset}, expected ${expectedLength}`);
    }
    return out;
  }
  return inflateRawSync(data, expectedLength);
}

/** Native browser/worker async deflate-raw using Chromium C++ CompressionStream('deflate-raw'). */
export async function deflateRawAsync(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== 'function') return null;
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      total += value.byteLength;
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Async decode of a tagged `ltile` payload using native C++ DecompressionStream where available. */
export async function decodeLTileAsync(data: Uint8Array, expectedLength: number): Promise<Uint8Array> {
  const dst = new Uint8Array(expectedLength);
  if (data.length < 2 || expectedLength <= 0) return dst;
  const kind = data[0];

  if (kind === LTILE_KIND_SOLID && data.length === 5) {
    return fillSolidRgba(dst, data[1], data[2], data[3], data[4]);
  }
  if (kind === LTILE_KIND_GRAY8_UP_DEFLATE && data.length > 3) {
    const width = data[1] | (data[2] << 8);
    const pixels = expectedLength >>> 2;
    if (width <= 0 || pixels % width !== 0) {
      throw new Error('Invalid gray8 ltile dimensions');
    }
    const height = pixels / width;
    const filtered = await inflateRawAsync(data.subarray(3), pixels);
    return unfilterGray8UpToRgba(filtered, width, height, dst);
  }
  if (kind === LTILE_KIND_RGBA_SUB_DEFLATE && data.length > 1) {
    const filtered = await inflateRawAsync(data.subarray(1), expectedLength);
    return unfilterRgbaSub(filtered, dst);
  }
  throw new Error(`Unsupported ltile kind: ${kind}`);
}
