import {
  blendAdjustmentRgb,
  clampDpi,
  compressTileBuffer,
  DEFAULT_TILE_SIZE,
  getTileBounds,
  type BlendMode,
  type TileData,
} from '@atelier/shared';
import JSZip from 'jszip';
import { crc32, zlibInflate } from './color/iccEmbed';
import { MAX_IMPORT_CANVAS_DIM } from './kraDecoder';
import { assertSafeZipEntryPath, ZipSafetyError } from './zipSafeGuard';

export const ORA_MIMETYPE = 'image/openraster';

export type OraSafetyErrorCode = 'ORA_INVALID_ARCHIVE' | 'ORA_INVALID_XML' | 'ORA_UNSAFE_XML'
  | 'ORA_INVALID_PNG' | 'ORA_PNG_TOO_LARGE';

export class OraSafetyError extends Error {
  constructor(readonly code: OraSafetyErrorCode, message: string) {
    super(message);
    this.name = 'OraSafetyError';
  }
}

type RgbaBytes = Uint8Array | Uint8ClampedArray;

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const MAX_PNG_BYTES = 256 * 1024 * 1024;
export const MAX_ORA_XML_BYTES = 16 * 1024 * 1024;
const MAX_XML_DEPTH = 64;
const textEncoder = new TextEncoder();

function invalidPng(message: string): never {
  throw new OraSafetyError('ORA_INVALID_PNG', message);
}

function pngTooLarge(): never {
  throw new OraSafetyError('ORA_PNG_TOO_LARGE', 'PNG exceeds the configured image size limit.');
}

function validDimension(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 0x7fffffff;
}

function checkRgba(rgba: RgbaBytes, width: number, height: number): void {
  if (!validDimension(width) || !validDimension(height) || rgba.length !== width * height * 4) {
    invalidPng('Invalid dimensions or RGBA buffer length.');
  }
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(textEncoder.encode(type), 4);
  chunk.set(data, 8);
  view.setUint32(chunk.length - 4, crc32(chunk, 4, chunk.length - 4));
  return chunk;
}

export async function encodeRgbaToPng(rgba: RgbaBytes, width: number, height: number): Promise<Uint8Array> {
  checkRgba(rgba, width, height);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  let y = 0;
  const rows = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const offset = y * stride;
      const row = new Uint8Array(stride + 1);
      row[0] = 1; // Sub filter: difference from the same channel of the preceding pixel.
      for (let i = 0; i < 4; i++) row[i + 1] = rgba[offset + i];
      for (let i = 4; i < stride; i++) row[i + 1] = rgba[offset + i] - rgba[offset + i - 4];
      controller.enqueue(row);
      if (++y === height) controller.close();
    },
  });
  const compressed = rows.pipeThrough(new CompressionStream('deflate')).getReader();
  const chunks = [PNG_SIGNATURE, pngChunk('IHDR', header)];
  for (;;) {
    const { value, done } = await compressed.read();
    if (done) break;
    chunks.push(pngChunk('IDAT', value));
  }
  chunks.push(pngChunk('IEND', new Uint8Array(0)));
  return concatBytes(chunks);
}

const PNG_CHANNELS = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);
const PNG_DEPTHS = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function readPngChunks(png: Uint8Array, maxDimension: number, maxDecodedBytes: number) {
  if (!PNG_SIGNATURE.every((value, i) => png[i] === value)) invalidPng('Invalid PNG signature.');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  let idatStart = 0;
  let idatEnd = 0;
  let idatBytes = 0;
  let idatEnded = false;

  for (let offset = PNG_SIGNATURE.length; offset + 12 <= png.length;) {
    const length = view.getUint32(offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length > 0x7fffffff || dataEnd + 4 > png.length) invalidPng('Truncated PNG chunk.');
    const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7]);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || crc32(png, offset + 4, dataEnd) !== view.getUint32(dataEnd)) {
      invalidPng('Invalid PNG chunk name or CRC.');
    }
    if (!width && type !== 'IHDR') invalidPng('Missing initial PNG header.');
    if (idatStart && type !== 'IDAT') idatEnded = true;
    const data = png.subarray(dataStart, dataEnd);
    switch (type) {
      case 'IHDR':
        if (width || length !== 13) invalidPng('Invalid PNG header.');
        width = view.getUint32(dataStart);
        height = view.getUint32(dataStart + 4);
        if (!validDimension(width) || !validDimension(height)) invalidPng('Invalid PNG dimensions.');
        if (width > maxDimension || height > maxDimension || width * height * 4 > maxDecodedBytes) pngTooLarge();
        depth = data[8];
        colorType = data[9];
        interlace = data[12];
        if (!PNG_DEPTHS.get(colorType)?.includes(depth) || data[10] || data[11] || interlace > 1) {
          invalidPng('Unsupported PNG header fields.');
        }
        break;
      case 'PLTE':
        if (palette || transparency || idatStart || colorType === 0 || colorType === 4 || !length
          || length % 3 || length > 768 || (colorType === 3 && length / 3 > 2 ** depth)) {
          invalidPng('Invalid PNG palette.');
        }
        palette = data;
        break;
      case 'tRNS': {
        const valid = colorType === 0 ? length === 2 : colorType === 2 ? length === 6
          : colorType === 3 && palette && length > 0 && length <= palette.length / 3;
        if (transparency || idatStart || !valid) invalidPng('Invalid PNG transparency.');
        if (colorType !== 3) {
          for (let i = 0; i < length; i += 2) {
            if (view.getUint16(dataStart + i) >= 2 ** depth) invalidPng('Invalid PNG transparency sample.');
          }
        }
        transparency = data;
        break;
      }
      case 'IDAT':
        if (idatEnded || (colorType === 3 && !palette)) invalidPng('Unexpected PNG image data.');
        idatStart ||= offset;
        idatEnd = dataEnd + 4;
        idatBytes += length;
        break;
      case 'IEND':
        if (length || !idatBytes || dataEnd + 4 !== png.length) invalidPng('Invalid PNG end chunk.');
        return { width, height, depth, colorType, interlace, palette, transparency, idatStart, idatEnd, idatBytes };
      default:
        if (!(png[offset + 4] & 32)) invalidPng(`Unsupported critical PNG chunk ${type}.`);
    }
    offset = dataEnd + 4;
  }
  return invalidPng('Missing PNG end chunk.');
}

function* pngIdatParts(png: Uint8Array, start: number, end: number): Generator<Uint8Array> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let chunk = start; chunk < end;) {
    const stop = chunk + 8 + view.getUint32(chunk);
    // Limit each write into the native inflater so its internal output queue stays small.
    for (let offset = chunk + 8; offset < stop; offset += 16384) {
      yield png.subarray(offset, Math.min(offset + 16384, stop));
    }
    chunk = stop + 4;
  }
}

async function inflatePng(parts: Iterator<Uint8Array>, compressedLength: number, expected: number): Promise<Uint8Array> {
  let inflater: DecompressionStream | undefined;
  try {
    if (typeof DecompressionStream !== 'undefined') inflater = new DecompressionStream('deflate');
  } catch {
    // The stream API may be present without deflate support.
  }
  try {
    if (!inflater) {
      const compressed = new Uint8Array(compressedLength);
      let offset = 0;
      for (let next = parts.next(); !next.done; next = parts.next()) {
        compressed.set(next.value, offset);
        offset += next.value.length;
      }
      return await zlibInflate(compressed, expected);
    }
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        const next = parts.next();
        if (next.done) controller.close();
        else controller.enqueue(new Uint8Array(next.value));
      },
    });
    const reader = input.pipeThrough(inflater).getReader();
    const result = new Uint8Array(expected);
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > expected) {
        await reader.cancel().catch(() => {});
        pngTooLarge();
      }
      result.set(value, length);
      length += value.length;
    }
    if (length !== expected) invalidPng('Incomplete PNG image data.');
    return result;
  } catch (error) {
    if (error instanceof OraSafetyError) throw error;
    if (error instanceof ZipSafetyError) pngTooLarge();
    return invalidPng('Invalid PNG deflate data.');
  }
}

function paeth(a: number, b: number, c: number): number {
  const pa = Math.abs(b - c);
  const pb = Math.abs(a - c);
  const pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilterPngRow(filter: number, row: Uint8Array, previous: Uint8Array | undefined, bpp: number): void {
  if (filter > 4) invalidPng('Unknown PNG row filter.');
  if (filter === 0) return;
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = previous?.[i] ?? 0;
    const corner = i >= bpp ? previous?.[i - bpp] ?? 0 : 0;
    switch (filter) {
      case 1: row[i] += left; break;
      case 2: row[i] += up; break;
      case 3: row[i] += (left + up) >>> 1; break;
      case 4: row[i] += paeth(left, up, corner); break;
    }
  }
}

function readPngSample(row: Uint8Array, index: number, depth: number): number {
  if (depth === 8) return row[index];
  if (depth === 16) return (row[index * 2] << 8) | row[index * 2 + 1];
  const bit = index * depth;
  return (row[bit >>> 3] >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

export async function decodePngToRgba(
  pngBytes: Uint8Array,
  options?: { maxDimension?: number; maxDecodedBytes?: number },
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const maxDimension = options?.maxDimension ?? MAX_IMPORT_CANVAS_DIM;
  const maxDecodedBytes = options?.maxDecodedBytes ?? MAX_PNG_BYTES;
  if (!validDimension(maxDimension) || !validDimension(maxDecodedBytes)) pngTooLarge();
  const { width, height, depth, colorType, interlace, palette, transparency, idatStart, idatEnd, idatBytes } =
    readPngChunks(pngBytes, maxDimension, maxDecodedBytes);
  const channels = PNG_CHANNELS.get(colorType)!;
  const bitsPerPixel = channels * depth;
  const bpp = Math.ceil(bitsPerPixel / 8);
  const passes = (interlace ? ADAM7 : [[0, 0, 1, 1]]).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    const stride = Math.ceil(columns * bitsPerPixel / 8);
    return { x, y, dx, dy, columns, rows, stride };
  }).filter(({ columns, rows }) => columns > 0 && rows > 0);
  const expected = passes.reduce((length, { rows, stride }) => length + rows * (stride + 1), 0);
  if (expected > maxDecodedBytes) pngTooLarge();
  const filtered = await inflatePng(pngIdatParts(pngBytes, idatStart, idatEnd), idatBytes, expected);
  const rgba = new Uint8Array(width * height * 4);
  const toByte = depth === 16 ? (n: number) => n >>> 8
    : depth === 8 ? (n: number) => n : (n: number) => n * 255 / ((1 << depth) - 1);
  const key = transparency && colorType !== 3
    ? new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength) : undefined;
  const redKey = key?.getUint16(0);
  const greenKey = colorType === 2 ? key?.getUint16(2) : undefined;
  const blueKey = colorType === 2 ? key?.getUint16(4) : undefined;
  let offset = 0;
  for (const { x, y, dx, dy, columns, rows, stride } of passes) {
    let previous: Uint8Array | undefined;
    for (let j = 0; j < rows; j++) {
      const filter = filtered[offset++];
      const row = filtered.subarray(offset, offset + stride);
      offset += stride;
      unfilterPngRow(filter, row, previous, bpp);
      previous = row;
      let dest = ((y + j * dy) * width + x) * 4;
      if (colorType === 6 && depth === 8 && dx === 1) {
        rgba.set(row, dest);
        continue;
      }
      for (let i = 0; i < columns; i++, dest += dx * 4) {
        const pos = i * channels;
        const first = readPngSample(row, pos, depth);
        if (colorType === 3) {
          const index = first * 3;
          if (!palette || index >= palette.length) invalidPng('Unknown PNG palette index.');
          rgba[dest] = palette[index];
          rgba[dest + 1] = palette[index + 1];
          rgba[dest + 2] = palette[index + 2];
          rgba[dest + 3] = transparency?.[first] ?? 255;
        } else if (colorType === 0 || colorType === 4) {
          rgba[dest] = rgba[dest + 1] = rgba[dest + 2] = toByte(first);
          rgba[dest + 3] = colorType === 4 ? toByte(readPngSample(row, pos + 1, depth)) : first === redKey ? 0 : 255;
        } else {
          const green = readPngSample(row, pos + 1, depth);
          const blue = readPngSample(row, pos + 2, depth);
          rgba[dest] = toByte(first);
          rgba[dest + 1] = toByte(green);
          rgba[dest + 2] = toByte(blue);
          rgba[dest + 3] = colorType === 6 ? toByte(readPngSample(row, pos + 3, depth))
            : first === redKey && green === greenKey && blue === blueKey ? 0 : 255;
        }
      }
    }
  }
  return { width, height, rgba };
}

export interface OraPaintCrop {
  left: number;
  top: number;
  width: number;
  height: number;
  data: RgbaBytes;
}

export function cropRgbaToMinimalBounds(rgba: RgbaBytes, width: number, height: number): OraPaintCrop | null {
  checkRgba(rgba, width, height);
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = (y * width * 4) + 3; x < width; x++, i += 4) {
      if (!rgba[i]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  if (left === width) return null;
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  if (cropWidth === width && cropHeight === height) return { left, top, width, height, data: rgba };
  const stride = cropWidth * 4;
  const data = new Uint8Array(stride * cropHeight);
  for (let y = 0; y < cropHeight; y++) {
    const start = ((y + top) * width + left) * 4;
    data.set(rgba.subarray(start, start + stride), y * stride);
  }
  return { left, top, width: cropWidth, height: cropHeight, data };
}

/** Accumulate color weighted by coverage so invisible RGB never bleeds into visible pixels. */
function writeBoxPixel(
  source: RgbaBytes, stride: number, dest: Uint8Array, index: number,
  left: number, top: number, right: number, bottom: number, area: number, premultiplied: boolean,
): void {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  const endX = Math.ceil(right);
  const endY = Math.ceil(bottom);
  for (let y = Math.floor(top); y < endY; y++) {
    const weightY = Math.min(y + 1, bottom) - Math.max(y, top);
    for (let x = Math.floor(left); x < endX; x++) {
      const pixel = (y * stride + x) * 4;
      if (!source[pixel + 3]) continue;
      const coverage = source[pixel + 3] * weightY * (Math.min(x + 1, right) - Math.max(x, left));
      r += source[pixel] * coverage;
      g += source[pixel + 1] * coverage;
      b += source[pixel + 2] * coverage;
      a += coverage;
    }
  }
  if (!a) return;
  const alpha = Math.min(255, Math.round(a / area));
  if (!alpha) return;
  const divisor = premultiplied ? area * 255 : a;
  dest[index] = Math.min(255, Math.round(r / divisor));
  dest[index + 1] = Math.min(255, Math.round(g / divisor));
  dest[index + 2] = Math.min(255, Math.round(b / divisor));
  dest[index + 3] = alpha;
}

export function downsampleRgbaBox(
  rgba: RgbaBytes, width: number, height: number, maxSide = 256,
): { width: number; height: number; data: Uint8Array } {
  checkRgba(rgba, width, height);
  if (!validDimension(maxSide)) throw new RangeError('Invalid ORA thumbnail size.');
  if (Math.max(width, height) <= maxSide) return { width, height, data: new Uint8Array(rgba) };
  const scale = maxSide / Math.max(width, height);
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const data = new Uint8Array(outWidth * outHeight * 4);
  const stepX = width / outWidth;
  const stepY = height / outHeight;
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      writeBoxPixel(rgba, width, data, (y * outWidth + x) * 4, x * stepX, y * stepY,
        Math.min(width, (x + 1) * stepX), Math.min(height, (y + 1) * stepY), stepX * stepY, false);
    }
  }
  return { width: outWidth, height: outHeight, data };
}

export interface OraDecodePngTileOptions {
  offsetX: number;
  offsetY: number;
  srcW: number;
  srcH: number;
  width: number;
  height: number;
  scale: number;
}

export async function decodeOraPngToTiles(pngBytes: Uint8Array, options: OraDecodePngTileOptions): Promise<TileData[]> {
  const { offsetX, offsetY, srcW, srcH, width, height, scale } = options;
  if (![srcW, srcH, width, height].every(validDimension) || !Number.isSafeInteger(offsetX)
    || !Number.isSafeInteger(offsetY) || !(scale > 0 && scale <= 1)) {
    invalidPng('Invalid ORA canvas geometry.');
  }
  const image = await decodePngToRgba(pngBytes, { maxDimension: Math.max(MAX_IMPORT_CANVAS_DIM, srcW, srcH) });
  const left = Math.max(0, offsetX);
  const top = Math.max(0, offsetY);
  const right = Math.min(srcW, offsetX + image.width);
  const bottom = Math.min(srcH, offsetY + image.height);
  if (left >= right || top >= bottom) return [];

  const output: TileData[] = [];
  const size = DEFAULT_TILE_SIZE;
  const dstLeft = Math.floor(left * scale);
  const dstTop = Math.floor(top * scale);
  const dstRight = Math.min(width, Math.ceil(right * scale));
  const dstBottom = Math.min(height, Math.ceil(bottom * scale));
  const area = (1 / scale) ** 2;
  for (let row = Math.floor(dstTop / size); row * size < dstBottom; row++) {
    for (let col = Math.floor(dstLeft / size); col * size < dstRight; col++) {
      const tile = getTileBounds(col, row, size, width, height);
      const buffer = new Uint8Array(tile.width * tile.height * 4);
      let hasPixels = false;
      for (let y = Math.max(dstTop, tile.y); y < Math.min(dstBottom, tile.y + tile.height); y++) {
        for (let x = Math.max(dstLeft, tile.x); x < Math.min(dstRight, tile.x + tile.width); x++) {
          const dest = ((y - tile.y) * tile.width + x - tile.x) * 4;
          if (scale === 1) {
            const src = ((y - offsetY) * image.width + x - offsetX) * 4;
            const alpha = image.rgba[src + 3];
            if (!alpha) continue;
            // Lumina tiles hold premultiplied RGB; PNG holds straight RGB.
            for (let c = 0; c < 3; c++) buffer[dest + c] = Math.round(image.rgba[src + c] * alpha / 255);
            buffer[dest + 3] = alpha;
          } else {
            writeBoxPixel(image.rgba, image.width, buffer, dest,
              Math.max(left, x / scale) - offsetX, Math.max(top, y / scale) - offsetY,
              Math.min(right, (x + 1) / scale) - offsetX, Math.min(bottom, (y + 1) / scale) - offsetY, area, true);
          }
          hasPixels ||= buffer[dest + 3] > 0;
        }
      }
      if (!hasPixels) continue;
      const compressed = compressTileBuffer(buffer, 'lz4');
      output.push({ col, row, width: tile.width, height: tile.height, ...compressed, byteLength: compressed.data.length });
    }
  }
  return output;
}

const BLEND_TO_ORA = new Map<BlendMode, string>([
  ['normal', 'svg:src-over'], ['multiply', 'svg:multiply'], ['screen', 'svg:screen'],
  ['overlay', 'svg:overlay'], ['darken', 'svg:darken'], ['lighten', 'svg:lighten'],
  ['color_dodge', 'svg:color-dodge'], ['color_burn', 'svg:color-burn'], ['hard_light', 'svg:hard-light'],
  ['soft_light', 'svg:soft-light'], ['difference', 'svg:difference'], ['color', 'svg:color'],
  ['luminosity', 'svg:luminosity'], ['hue', 'svg:hue'], ['saturation', 'svg:saturation'],
  ['add', 'svg:plus'], ['exclusion', 'svg:exclusion'], ['linear_burn', 'krita:linear_burn'],
  ['darker_color', 'krita:darker_color'], ['lighter_color', 'krita:lighter_color'],
  ['vivid_light', 'krita:vivid_light'], ['linear_light', 'krita:linear_light'], ['pin_light', 'krita:pin_light'],
  ['hard_mix', 'krita:hard_mix'], ['subtract', 'krita:subtract'], ['divide', 'krita:divide'],
]);
const ORA_TO_BLEND = new Map<string, BlendMode>();
for (const [mode, op] of BLEND_TO_ORA) ORA_TO_BLEND.set(op, mode);
ORA_TO_BLEND.set('krita:addition', 'add');
ORA_TO_BLEND.set('krita:exclusion', 'exclusion');

export function mapOraCompositeOpToBlendMode(op: string | null | undefined): BlendMode {
  return ORA_TO_BLEND.get(op?.trim() ?? '') ?? 'normal';
}

export function mapBlendModeToOraCompositeOp(mode: BlendMode): string {
  return BLEND_TO_ORA.get(mode) ?? 'svg:src-over';
}

interface OraNodeProperties {
  name: string;
  opacity: number;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
}

type OraParsedLayer = OraNodeProperties & { kind: 'paint'; x: number; y: number; src: string };
type OraParsedGroup = OraNodeProperties & {
  kind: 'group'; x: number; y: number; isolation: string | null; children: OraParsedNode[];
};
export type OraParsedNode = OraParsedLayer | OraParsedGroup;

export interface OraParsedStackDocument {
  version: string | null;
  width: number;
  height: number;
  xres: number | undefined;
  yres: number | undefined;
  root: OraParsedGroup;
}

const XML_INVALID_CHAR = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const XML_NAME_START = ':A-Z_a-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff'
  + '\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\\u{10000}-\\u{effff}';
const XML_NAME = new RegExp(`[${XML_NAME_START}][${XML_NAME_START}.0-9\u00b7\u0300-\u036f\u203f-\u2040-]*`, 'uy');
const XML_WHITESPACE = /^[\t\n\r ]*$/;
const XML_SPACING = /[\t\n\r ]*/y;
const XML_ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

function invalidXml(message: string): never {
  throw new OraSafetyError('ORA_INVALID_XML', message);
}

function unsafeXml(message: string): never {
  throw new OraSafetyError('ORA_UNSAFE_XML', message);
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&([^&;<>\s]*);|&/g, (_, entity: string | undefined) => {
    if (entity === undefined) return invalidXml('Unterminated XML entity.');
    const predefined = XML_ENTITIES.get(entity);
    if (predefined !== undefined) return predefined;
    const code = /^#x[\da-f]+$/i.test(entity) && entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16)
      : /^#\d+$/.test(entity) ? Number(entity.slice(1)) : NaN;
    if (!Number.isInteger(code) || code > 0x10ffff) return unsafeXml('Undefined or invalid XML entity.');
    const char = String.fromCodePoint(code);
    if (XML_INVALID_CHAR.test(char)) return unsafeXml('Invalid XML character reference.');
    return char;
  });
}

function skipXmlSpace(input: string, index: number): number {
  XML_SPACING.lastIndex = index;
  XML_SPACING.exec(input);
  return XML_SPACING.lastIndex;
}

function readXmlName(input: string, index: number): { name: string; end: number } {
  XML_NAME.lastIndex = index;
  const token = XML_NAME.exec(input);
  if (!token) invalidXml('Expected an XML name.');
  return { name: token[0], end: XML_NAME.lastIndex };
}

function readXmlStartTag(input: string, index: number) {
  const { name, end } = readXmlName(input, index);
  const attrs = new Map<string, string>();
  let pos = end;
  for (;;) {
    const start = skipXmlSpace(input, pos);
    if (input[start] === '>') return { name, attrs, next: start + 1, empty: false };
    if (input.startsWith('/>', start)) return { name, attrs, next: start + 2, empty: true };
    if (start === pos) invalidXml('Expected spacing before an XML attribute.');
    const attr = readXmlName(input, start);
    if (attrs.has(attr.name)) invalidXml('Duplicate XML attribute.');
    const equals = skipXmlSpace(input, attr.end);
    if (input[equals] !== '=') invalidXml('Expected an XML attribute value.');
    const quoteStart = skipXmlSpace(input, equals + 1);
    const quote = input[quoteStart];
    if (quote !== '"' && quote !== "'") invalidXml('Expected a quoted XML attribute value.');
    const close = input.indexOf(quote, quoteStart + 1);
    if (close === -1) invalidXml('Unterminated XML attribute value.');
    const raw = input.slice(quoteStart + 1, close);
    if (raw.includes('<')) invalidXml('Invalid character in XML attribute.');
    attrs.set(attr.name, decodeXmlEntities(raw.replace(/\r\n|[\t\r\n]/g, ' ')));
    pos = close + 1;
  }
}

function opacityValue(raw: number): number {
  return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1;
}

function oraCoordinate(value: string | undefined, parent: number): number {
  if (value === undefined) return parent;
  const text = value.trim();
  const number = Number(text);
  if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(number) || !Number.isSafeInteger(parent + number)) {
    invalidXml('Invalid ORA layer offset.');
  }
  return parent + number;
}

function readOraNodeProperties(attrs: Map<string, string>, parent?: OraParsedGroup) {
  const opacity = attrs.get('opacity')?.trim();
  return {
    name: attrs.get('name') ?? '',
    opacity: opacityValue(opacity ? Number(opacity) : 1),
    visible: attrs.get('visibility')?.trim() !== 'hidden',
    locked: attrs.get('edit-locked')?.trim() === 'true',
    blendMode: mapOraCompositeOpToBlendMode(attrs.get('composite-op')),
    x: oraCoordinate(attrs.get('x'), parent?.x ?? 0),
    y: oraCoordinate(attrs.get('y'), parent?.y ?? 0),
  };
}

function xmlResolution(value: string | undefined): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

type OraXmlFrame = { name: string; role: 'image' | 'paint' | 'extension' }
  | { name: string; role: 'group'; group: OraParsedGroup };

export function parseOraStackXml(xmlInput: string | Uint8Array): OraParsedStackDocument {
  if ((typeof xmlInput === 'string' ? xmlInput.length : xmlInput.byteLength) > MAX_ORA_XML_BYTES) {
    unsafeXml('ORA stack.xml exceeds the XML size limit.');
  }
  let input: string;
  try {
    input = typeof xmlInput === 'string' ? xmlInput : new TextDecoder('utf-8', { fatal: true }).decode(xmlInput);
  } catch {
    return invalidXml('ORA stack.xml is not valid UTF-8.');
  }
  if (XML_INVALID_CHAR.test(input)) unsafeXml('Invalid control character in ORA stack.xml.');
  if (typeof xmlInput === 'string' && textEncoder.encode(input).length > MAX_ORA_XML_BYTES) {
    unsafeXml('ORA stack.xml exceeds the XML size limit.');
  }
  if (input.charCodeAt(0) === 0xfeff) input = input.slice(1);

  const frames: OraXmlFrame[] = [];
  let image: Omit<OraParsedStackDocument, 'root'> | undefined;
  let root: OraParsedGroup | undefined;
  let pos = 0;
  while (pos < input.length) {
    const parent = frames[frames.length - 1];
    if (input[pos] !== '<') {
      const next = input.indexOf('<', pos);
      const text = input.slice(pos, next < 0 ? input.length : next);
      if (text.includes(']]>')) invalidXml('Invalid XML text.');
      if (!XML_WHITESPACE.test(text)) {
        decodeXmlEntities(text); // Validate entity references even in extension elements.
        if (parent?.role !== 'extension') invalidXml('Unexpected text in ORA stack.xml.');
      }
      pos += text.length;
    } else if (input.startsWith('<!--', pos)) {
      const end = input.indexOf('--', pos + 4);
      if (end < 0 || input[end + 2] !== '>') invalidXml('Invalid XML comment.');
      pos = end + 3;
    } else if (input.startsWith('<![CDATA[', pos) && parent?.role === 'extension') {
      const end = input.indexOf(']]>', pos + 9);
      if (end < 0) invalidXml('Unterminated XML CDATA section.');
      pos = end + 3;
    } else if (input.startsWith('<!', pos)) {
      unsafeXml('XML markup declarations are forbidden in ORA stack.xml.');
    } else if (input.startsWith('<?', pos)) {
      const target = readXmlName(input, pos + 2);
      const end = input.indexOf('?>', target.end);
      if (end < 0 || (end !== target.end && skipXmlSpace(input, target.end) === target.end)) {
        invalidXml('Invalid XML processing instruction.');
      }
      if (target.name.toLowerCase() === 'xml') {
        const declaration = input.slice(target.end, end);
        if (pos !== 0 || target.name !== 'xml'
          || !/^[\t\n\r ]+version[\t\n\r ]*=[\t\n\r ]*(['"])1\.0\1(?:[\t\n\r ]+encoding[\t\n\r ]*=[\t\n\r ]*(['"])[Uu][Tt][Ff]-8\2)?(?:[\t\n\r ]+standalone[\t\n\r ]*=[\t\n\r ]*(['"])(?:yes|no)\3)?[\t\n\r ]*$/.test(declaration)) {
          invalidXml('Invalid XML declaration.');
        }
      }
      pos = end + 2;
    } else if (input.startsWith('</', pos)) {
      const close = readXmlName(input, pos + 2);
      const end = skipXmlSpace(input, close.end);
      if (parent?.name !== close.name || input[end] !== '>') invalidXml('Mismatched XML closing tag.');
      frames.pop();
      pos = end + 1;
    } else {
      if (frames.length >= MAX_XML_DEPTH) unsafeXml('ORA stack.xml exceeds the XML nesting limit.');
      const { name, attrs, next, empty } = readXmlStartTag(input, pos + 1);
      let frame: OraXmlFrame = { name, role: 'extension' };
      if (!parent) {
        if (image || name !== 'image') invalidXml('Expected a single ORA image element.');
        const width = Number(attrs.get('w'));
        const height = Number(attrs.get('h'));
        if (!validDimension(width) || !validDimension(height) || !/^\d+$/.test(attrs.get('w')?.trim() ?? '')
          || !/^\d+$/.test(attrs.get('h')?.trim() ?? '')) invalidXml('Invalid ORA canvas dimensions.');
        image = { version: attrs.get('version') ?? null, width, height,
          xres: xmlResolution(attrs.get('xres')), yres: xmlResolution(attrs.get('yres')) };
        frame = { name, role: 'image' };
      } else if (parent.role !== 'extension' && (name === 'stack' || name === 'layer')) {
        const container = parent.role === 'group' ? parent.group : undefined;
        const properties = readOraNodeProperties(attrs, container);
        if (name === 'stack') {
          const group: OraParsedGroup = { kind: 'group', ...properties, isolation: attrs.get('isolation') ?? null, children: [] };
          if (container) container.children.push(group);
          else if (parent.role === 'image' && !root) root = group;
          else invalidXml('Unexpected ORA stack element.');
          frame = { name, role: 'group', group };
        } else {
          if (!container) invalidXml('ORA layer must be inside a stack.');
          const src = attrs.get('src');
          if (!src) invalidXml('Missing source for an ORA layer.');
          try {
            assertSafeZipEntryPath(src);
          } catch (error) {
            if (!(error instanceof ZipSafetyError)) throw error;
            unsafeXml('Unsafe ORA layer source path.');
          }
          container.children.push({ kind: 'paint', ...properties, src });
          frame = { name, role: 'paint' };
        }
      }
      if (!empty) frames.push(frame);
      pos = next;
    }
  }
  if (frames.length || !image || !root) invalidXml('Incomplete ORA stack.xml.');
  return { ...image, root };
}

export type OraPaintPixelSource = { rgba: RgbaBytes }
  | { cropped: OraPaintCrop | null }
  | { readCropped: () => Promise<OraPaintCrop | null> };

export type OraNodeInput = OraNodeProperties & (
  | ({ kind: 'paint' } & OraPaintPixelSource)
  /** Children are in top-to-bottom stacking order, as in an OpenRaster <stack>. */
  | { kind: 'group'; children: OraNodeInput[] }
);

export interface OraDocumentInput {
  width: number;
  height: number;
  dpi: number;
  bgColor?: string | null;
  /** Root nodes are in top-to-bottom stacking order. */
  roots: OraNodeInput[];
  mergedPng?: Uint8Array;
  thumbnailPng?: Uint8Array;
}

const EMPTY_PAINT: OraPaintCrop = { left: 0, top: 0, width: 1, height: 1, data: new Uint8Array(4) };
const XML_ESCAPES = new Map([['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'],
  ["'", '&apos;'], ['\t', '&#9;'], ['\n', '&#10;'], ['\r', '&#13;']]);

function escapeXmlAttribute(value: string): string {
  if (XML_INVALID_CHAR.test(value)) unsafeXml('Invalid character in ORA layer name.');
  return value.replace(/[&<>"'\t\n\r]/g, (char) => XML_ESCAPES.get(char)!);
}

async function readPaintCrop(node: Extract<OraNodeInput, { kind: 'paint' }>, width: number, height: number): Promise<OraPaintCrop | null> {
  if ('rgba' in node) return cropRgbaToMinimalBounds(node.rgba, width, height);
  const crop = 'cropped' in node ? node.cropped : await node.readCropped();
  if (!crop) return null;
  const minimal = cropRgbaToMinimalBounds(crop.data, crop.width, crop.height);
  if (!minimal) return null;
  const left = crop.left + minimal.left;
  const top = crop.top + minimal.top;
  if (![crop.left, crop.top, left, top].every(Number.isSafeInteger)) invalidXml('Invalid ORA layer offset.');
  return { ...minimal, left, top };
}

function oraBackground(color: string | null | undefined): Uint8Array {
  let hex = color?.trim().slice(1) ?? '';
  if (!color?.trim().startsWith('#') || !/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) {
    return new Uint8Array(4);
  }
  if (hex.length <= 4) hex = hex.replace(/./g, '$&$&');
  if (hex.length === 6) hex += 'ff';
  return Uint8Array.from([0, 2, 4, 6], (offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

type CompositableCrop = { crop: OraPaintCrop; opacity: number; mode: BlendMode };

function compositeOraCrop(target: OraPaintCrop, { crop, opacity, mode }: CompositableCrop): void {
  const top = Math.max(target.top, crop.top);
  const left = Math.max(target.left, crop.left);
  const bottom = Math.min(target.top + target.height, crop.top + crop.height);
  const right = Math.min(target.left + target.width, crop.left + crop.width);
  if (left >= right || top >= bottom) return;
  for (let y = top; y < bottom; y++) {
    let src = ((y - crop.top) * crop.width + left - crop.left) * 4;
    let dst = ((y - target.top) * target.width + left - target.left) * 4;
    for (let x = left; x < right; x++, src += 4, dst += 4) {
      const sa = crop.data[src + 3] / 255 * opacity;
      if (sa === 0) continue;
      const da = target.data[dst + 3] / 255;
      if (da === 0 || (mode === 'normal' && sa === 1)) {
        for (let c = 0; c < 3; c++) target.data[dst + c] = crop.data[src + c];
        target.data[dst + 3] = Math.round(sa * 255);
        continue;
      }
      if (mode === 'add') {
        const alpha = Math.min(1, sa + da);
        for (let c = 0; c < 3; c++) {
          target.data[dst + c] = Math.round(Math.min(255, (crop.data[src + c] * sa + target.data[dst + c] * da) / alpha));
        }
        target.data[dst + 3] = Math.round(alpha * 255);
        continue;
      }
      const alpha = sa + da * (1 - sa);
      const overlap = 255 * sa * da;
      const srcOnly = sa * (1 - da);
      const dstOnly = da * (1 - sa);
      const blended = mode === 'normal' ? undefined : blendAdjustmentRgb(
        [crop.data[src] / 255, crop.data[src + 1] / 255, crop.data[src + 2] / 255],
        [target.data[dst] / 255, target.data[dst + 1] / 255, target.data[dst + 2] / 255], mode,
      );
      for (let c = 0; c < 3; c++) {
        const srcFactor = blended ? srcOnly : sa;
        target.data[dst + c] = Math.round((crop.data[src + c] * srcFactor + target.data[dst + c] * dstOnly
          + (blended?.[c] ?? 0) * overlap) / alpha);
      }
      target.data[dst + 3] = Math.round(alpha * 255);
    }
  }
}

function compositeOraGroup(children: CompositableCrop[], width: number, height: number): OraPaintCrop | null {
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (const { crop } of children) {
    const x = Math.max(0, crop.left);
    const y = Math.max(0, crop.top);
    const endX = Math.min(width, crop.left + crop.width);
    const endY = Math.min(height, crop.top + crop.height);
    if (x >= endX || y >= endY) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, endX);
    bottom = Math.max(bottom, endY);
  }
  if (left >= right || top >= bottom) return null;
  const data = new Uint8Array((right - left) * (bottom - top) * 4);
  const result = { left, top, width: right - left, height: bottom - top, data };
  for (const child of children) compositeOraCrop(result, child);
  return result;
}

function paintCount(nodes: OraNodeInput[], depth: number): number {
  if (nodes.length && depth > MAX_XML_DEPTH) unsafeXml('ORA stack.xml exceeds the XML nesting limit.');
  return nodes.reduce((count, node) => count + (node.kind === 'paint' ? 1 : paintCount(node.children, depth + 1)), 0);
}

export async function encodeOraDocument(doc: OraDocumentInput): Promise<Uint8Array> {
  const { width, height, roots } = doc;
  if (!validDimension(width) || !validDimension(height)) invalidXml('Invalid ORA canvas dimensions.');
  let index = paintCount(roots, 3) - 1;
  const zip = new JSZip();
  zip.file('mimetype', ORA_MIMETYPE, { compression: 'STORE' });
  const pngOptions = { compression: 'STORE', createFolders: false } as const;
  const merged = doc.mergedPng ? undefined : new Uint8Array(width * height * 4);
  const backdrop = merged ? { left: 0, top: 0, width, height, data: merged } : undefined;
  if (merged) {
    const background = oraBackground(doc.bgColor);
    if (background[3]) for (let i = 0; i < merged.length; i += 4) merged.set(background, i);
  }

  async function writeStack(
    nodes: OraNodeInput[], onVisibleCrop?: (crop: CompositableCrop) => void,
  ): Promise<string> {
    const xml = new Array<string>(nodes.length);
    // Write pixels from bottom to top for compositing. Emit XML in the original stacking order.
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      const opacity = opacityValue(node.opacity);
      const op = mapBlendModeToOraCompositeOp(node.blendMode);
      const attrs = `name="${escapeXmlAttribute(node.name)}" opacity="${opacity}" visibility="${node.visible ? 'visible' : 'hidden'}"`
        + ` composite-op="${op}" edit-locked="${node.locked ? 'true' : 'false'}"`;
      const canComposite = onVisibleCrop && node.visible && opacity > 0;
      let crop: OraPaintCrop | null;
      if (node.kind === 'group') {
        const children: CompositableCrop[] = [];
        const childrenXml = await writeStack(node.children, canComposite ? (child) => children.push(child) : undefined);
        xml[i] = `<stack ${attrs} isolation="isolate" x="0" y="0">${childrenXml}</stack>`;
        crop = canComposite ? compositeOraGroup(children, width, height) : null;
      } else {
        crop = await readPaintCrop(node, width, height);
        const pixels = crop ?? EMPTY_PAINT;
        const src = `data/layer_${index--}.png`;
        zip.file(src, await encodeRgbaToPng(pixels.data, pixels.width, pixels.height), pngOptions);
        xml[i] = `<layer ${attrs} src="${src}" x="${pixels.left}" y="${pixels.top}"/>`;
      }
      if (crop && canComposite) onVisibleCrop?.({ crop, opacity, mode: mapOraCompositeOpToBlendMode(op) });
    }
    return xml.join('');
  }

  const layersXml = await writeStack(roots, backdrop ? (crop) => compositeOraCrop(backdrop, crop) : undefined);
  const dpi = clampDpi(doc.dpi);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="${width}" h="${height}" xres="${dpi}" yres="${dpi}">`
    + `<stack>${layersXml}</stack></image>`;
  const stackBytes = textEncoder.encode(xml);
  if (stackBytes.length > MAX_ORA_XML_BYTES) unsafeXml('ORA stack.xml exceeds the XML size limit.');
  zip.file('stack.xml', stackBytes, { compression: 'DEFLATE' });
  const mergedPng = doc.mergedPng ?? await encodeRgbaToPng(merged!, width, height);
  zip.file('mergedimage.png', mergedPng, pngOptions);
  let thumbnailPng = doc.thumbnailPng;
  if (!thumbnailPng) {
    const image = merged ? { rgba: merged, width, height } : await decodePngToRgba(mergedPng, {
      maxDimension: Math.max(width, height),
      maxDecodedBytes: Math.min(0x7fffffff, Math.max(MAX_PNG_BYTES, (width * 8 + 2) * height)),
    });
    const thumb = downsampleRgbaBox(image.rgba, image.width, image.height);
    thumbnailPng = await encodeRgbaToPng(thumb.data, thumb.width, thumb.height);
  }
  zip.file('Thumbnails/thumbnail.png', thumbnailPng, pngOptions);
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

// Preview bytes are passed directly to the image renderer after validating the PNG envelope.
export function inspectOraPreviewPng(png: Uint8Array, maxDimension: number): void {
  readPngChunks(png, maxDimension, MAX_PNG_BYTES);
}
