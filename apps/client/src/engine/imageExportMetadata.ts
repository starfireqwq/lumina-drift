import { CANVAS_MAX_DIMENSION } from '@atelier/shared';
import { clampDpi, pixelsToUnit, unitToPixels, type CanvasUnit } from '@atelier/shared';
import { crc32 } from './color/iccEmbed';

export type ExportResizeMode = 'scale' | 'dimensions' | 'resolution';
export type ExportResampleMethod = 'smooth' | 'pixelated';

export interface ExportDimensionInput {
  sourceWidth: number;
  sourceHeight: number;
  sourceDpi: number;
  mode: ExportResizeMode;
  /** Used when mode === 'scale' (1..400) */
  scalePercent: number;
  /** Used when mode === 'dimensions' (in `unit`) */
  targetWidthValue: number;
  targetHeightValue: number;
  unit: CanvasUnit;
  /** Desired output PPI / DPI (30..1200). Used as metadata in all modes, and for proportional resample when mode === 'resolution'. */
  targetDpi: number;
}

export interface ExportDimensionResult {
  width: number;
  height: number;
  dpi: number;
  scalePercent: number;
}

export const EXPORT_MAX_DIMENSION = CANVAS_MAX_DIMENSION;

/** The document limit is independent of the browser's single backing-store limit. */
export function assertSafeCanvasSize(width: number, height: number): void {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 32767) || width * height > 268_435_456) {
    throw new RangeError(`圖片尺寸 ${width} × ${height} 超過瀏覽器單張畫布限制（單邊 32767、總像素 268435456），請縮小輸出框或分區匯出。`);
  }
}
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const METERS_PER_INCH = 0.0254;
const encoder = new TextEncoder();
const PNG_PHYS = encoder.encode('pHYs');

function clampDim(px: number): number {
  if (!Number.isFinite(px)) return 1;
  return Math.max(1, Math.min(EXPORT_MAX_DIMENSION, Math.round(px)));
}

export function dpiToPixelsPerMeter(dpi: number): number {
  return Math.max(1, Math.round(clampDpi(dpi) / METERS_PER_INCH));
}

export function pixelsPerMeterToDpi(ppm: number): number {
  if (!Number.isFinite(ppm) || ppm <= 0) return 300;
  return clampDpi(Math.round(ppm * METERS_PER_INCH));
}

/**
 * Computes final export pixel dimensions and DPI from CSP-style export settings:
 * - `scale`: percentage scaling of source canvas, with custom output PPI metadata
 * - `dimensions`: explicit width/height in px/mm/cm/in (converted via output PPI), with custom output PPI metadata
 * - `resolution`: scales pixels proportionally by `targetDpi / sourceDpi` and embeds `targetDpi`
 */
export function computeExportDimensions(input: ExportDimensionInput): ExportDimensionResult {
  const srcW = Math.max(1, Math.round(input.sourceWidth || 1));
  const srcH = Math.max(1, Math.round(input.sourceHeight || 1));
  const srcDpi = clampDpi(input.sourceDpi || 300);
  const dpi = clampDpi(input.targetDpi || srcDpi);

  if (input.mode === 'scale') {
    const pct = Number.isFinite(input.scalePercent)
      ? Math.max(1, Math.min(400, input.scalePercent))
      : 100;
    const width = clampDim((srcW * pct) / 100);
    const height = clampDim((srcH * pct) / 100);
    return {
      width,
      height,
      dpi,
      scalePercent: Math.round((width / srcW) * 10000) / 100,
    };
  }

  if (input.mode === 'resolution') {
    const ratio = dpi / srcDpi;
    const width = clampDim(srcW * ratio);
    const height = clampDim(srcH * ratio);
    return {
      width,
      height,
      dpi,
      scalePercent: Math.round(ratio * 10000) / 100,
    };
  }

  // mode === 'dimensions'
  const rawW = unitToPixels(input.targetWidthValue, input.unit, dpi);
  const rawH = unitToPixels(input.targetHeightValue, input.unit, dpi);
  const width = clampDim(rawW > 0 ? rawW : srcW);
  const height = clampDim(rawH > 0 ? rawH : srcH);
  return {
    width,
    height,
    dpi,
    scalePercent: Math.round((width / srcW) * 10000) / 100,
  };
}

export function convertExportDimensionValue(
  value: number,
  fromUnit: CanvasUnit,
  toUnit: CanvasUnit,
  dpi: number,
): number {
  if (fromUnit === toUnit) return value;
  const px = unitToPixels(value, fromUnit, dpi);
  const converted = pixelsToUnit(px, toUnit, dpi);
  return toUnit === 'px' ? Math.round(converted) : Math.round(converted * 100) / 100;
}

/**
 * Resamples an HTMLCanvasElement to `targetWidth x targetHeight`.
 * Uses progressive halving for smooth downscaling (< 0.5x) to avoid aliasing,
 * or nearest-neighbor when `method === 'pixelated'`.
 */
export function resampleCanvas(
  source: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number,
  method: ExportResampleMethod = 'smooth',
): HTMLCanvasElement {
  const tw = clampDim(targetWidth);
  const th = clampDim(targetHeight);
  assertSafeCanvasSize(tw, th);
  if (source.width === tw && source.height === th) return source;

  let current: HTMLCanvasElement = source;
  const intermediate: HTMLCanvasElement[] = [];

  if (method === 'smooth') {
    while (current.width / 2 >= tw && current.height / 2 >= th && current.width > 2 && current.height > 2) {
      const step = document.createElement('canvas');
      step.width = Math.max(tw, Math.round(current.width / 2));
      step.height = Math.max(th, Math.round(current.height / 2));
      const ctx = step.getContext('2d');
      if (!ctx) break;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(current, 0, 0, step.width, step.height);
      if (current !== source) intermediate.push(current);
      current = step;
    }
  }

  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const outCtx = out.getContext('2d');
  if (outCtx) {
    outCtx.imageSmoothingEnabled = method === 'smooth';
    if (method === 'smooth') outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(current, 0, 0, tw, th);
  }

  for (const tmp of intermediate) {
    tmp.width = 0;
    tmp.height = 0;
  }
  if (current !== source && current !== out) {
    current.width = 0;
    current.height = 0;
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Inserts or replaces the PNG `pHYs` chunk so image viewers and print tools read the chosen PPI/DPI.
 */
export function embedDpiInPng(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  if (png.length < 33 || !PNG_SIGNATURE.every((b, i) => png[i] === b)) {
    throw new Error('invalid_png');
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Array<{ type: string; start: number; end: number }> = [];
  let pos = 8;
  while (pos + 12 <= png.length) {
    const len = view.getUint32(pos);
    const end = pos + 12 + len;
    if (end > png.length) throw new Error('invalid_png');
    const type = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    chunks.push({ type, start: pos, end });
    pos = end;
    if (type === 'IEND') break;
  }
  if (chunks.length < 2 || chunks[0].type !== 'IHDR') throw new Error('invalid_png');

  const ppm = dpiToPixelsPerMeter(dpi);
  const phys = new Uint8Array(9 + 12);
  const pView = new DataView(phys.buffer);
  pView.setUint32(0, 9);
  phys.set(PNG_PHYS, 4);
  pView.setUint32(8, ppm);
  pView.setUint32(12, ppm);
  phys[16] = 1; // unit specifier: 1 = meter
  pView.setUint32(17, crc32(phys, 4, 17));

  const header = chunks[0];
  const rest = chunks
    .slice(1)
    .filter((c) => c.type !== 'pHYs')
    .map((c) => png.subarray(c.start, c.end));

  return concatBytes([png.subarray(0, header.end), phys, ...rest]);
}

export function readDpiFromPng(png: Uint8Array): number | null {
  if (png.length < 33 || !PNG_SIGNATURE.every((b, i) => png[i] === b)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  while (pos + 12 <= png.length) {
    const len = view.getUint32(pos);
    const end = pos + 12 + len;
    if (end > png.length) return null;
    const type = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    if (type === 'pHYs' && len === 9) {
      const xPpm = view.getUint32(pos + 8);
      const unit = png[pos + 16];
      if (unit === 1 && xPpm > 0) return pixelsPerMeterToDpi(xPpm);
      return null;
    }
    if (type === 'IEND') break;
    pos = end;
  }
  return null;
}

/**
 * Updates the JPEG JFIF APP0 header with the requested PPI/DPI (or inserts one right after SOI).
 */
export function embedDpiInJpeg(jpeg: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  if (jpeg.length < 4 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8) {
    throw new Error('invalid_jpeg');
  }
  const safeDpi = clampDpi(dpi);
  const copy = new Uint8Array(jpeg.length);
  copy.set(jpeg);

  let pos = 2;
  while (pos + 4 <= copy.length && copy[pos] === 0xFF) {
    const marker = copy[pos + 1];
    if (marker === 0xDA || marker === 0xD9) break; // SOS or EOI
    if (marker === 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) {
      pos += 2;
      continue;
    }
    const segLen = (copy[pos + 2] << 8) | copy[pos + 3];
    if (segLen < 2 || pos + 2 + segLen > copy.length) break;
    // APP0 JFIF signature: "JFIF\0"
    if (
      marker === 0xE0 &&
      segLen >= 16 &&
      copy[pos + 4] === 0x4A &&
      copy[pos + 5] === 0x46 &&
      copy[pos + 6] === 0x49 &&
      copy[pos + 7] === 0x46 &&
      copy[pos + 8] === 0x00
    ) {
      copy[pos + 11] = 1; // 1 = dots per inch
      copy[pos + 12] = (safeDpi >> 8) & 0xFF;
      copy[pos + 13] = safeDpi & 0xFF;
      copy[pos + 14] = (safeDpi >> 8) & 0xFF;
      copy[pos + 15] = safeDpi & 0xFF;
      return copy;
    }
    pos += 2 + segLen;
  }

  // Insert a standard 18-byte JFIF APP0 segment immediately after SOI
  const app0 = new Uint8Array([
    0xFF, 0xE0, 0x00, 0x10,
    0x4A, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
    0x01, 0x01,                   // version 1.01
    0x01,                         // units: dots per inch
    (safeDpi >> 8) & 0xFF, safeDpi & 0xFF,
    (safeDpi >> 8) & 0xFF, safeDpi & 0xFF,
    0x00, 0x00,                   // no thumbnail
  ]);
  return concatBytes([copy.subarray(0, 2), app0, copy.subarray(2)]);
}

export function readDpiFromJpeg(jpeg: Uint8Array): number | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8) return null;
  let pos = 2;
  while (pos + 4 <= jpeg.length && jpeg[pos] === 0xFF) {
    const marker = jpeg[pos + 1];
    if (marker === 0xDA || marker === 0xD9) break;
    if (marker === 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) {
      pos += 2;
      continue;
    }
    const segLen = (jpeg[pos + 2] << 8) | jpeg[pos + 3];
    if (segLen < 2 || pos + 2 + segLen > jpeg.length) break;
    if (
      marker === 0xE0 &&
      segLen >= 16 &&
      jpeg[pos + 4] === 0x4A &&
      jpeg[pos + 5] === 0x46 &&
      jpeg[pos + 6] === 0x49 &&
      jpeg[pos + 7] === 0x46 &&
      jpeg[pos + 8] === 0x00
    ) {
      const units = jpeg[pos + 11];
      const xDensity = (jpeg[pos + 12] << 8) | jpeg[pos + 13];
      if (units === 1 && xDensity > 0) return xDensity;
      if (units === 2 && xDensity > 0) return Math.round(xDensity * 2.54);
      return null;
    }
    pos += 2 + segLen;
  }
  return null;
}

/**
 * Writes PPI/DPI into a standard Windows BITMAPINFOHEADER (`biXPelsPerMeter` & `biYPelsPerMeter`).
 */
export function embedDpiInBmp(bmp: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  if (bmp.length < 54 || bmp[0] !== 0x42 || bmp[1] !== 0x4D) {
    throw new Error('invalid_bmp');
  }
  const out = new Uint8Array(bmp.length);
  out.set(bmp);
  const view = new DataView(out.buffer);
  const ppm = dpiToPixelsPerMeter(dpi);
  view.setInt32(38, ppm, true);
  view.setInt32(42, ppm, true);
  return out;
}

export function readDpiFromBmp(bmp: Uint8Array): number | null {
  if (bmp.length < 54 || bmp[0] !== 0x42 || bmp[1] !== 0x4D) return null;
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const xPpm = view.getInt32(38, true);
  if (xPpm <= 0) return null;
  return pixelsPerMeterToDpi(xPpm);
}
