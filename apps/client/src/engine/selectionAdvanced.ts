import { featherMaskBuffer } from './selectionMaskOps';

/**
 * 選區進階: 平滑 (round off jagged / noisy edges while keeping a hard edge) and 描邊 (a band inside,
 * centred on or outside the selection edge, anti-aliased by distance). Pure buffer maths over the
 * full-canvas 0..255 coverage mask the SelectionEngine keeps.
 */

export type SelectionStrokePosition = 'inside' | 'center' | 'outside';
export interface MaskBounds { minX: number; minY: number; maxX: number; maxY: number }

/** Blur then cut at half coverage: corners round off and specks smaller than the radius vanish */
export function smoothMaskBuffer(
  data: Uint8Array,
  width: number,
  height: number,
  radius: number,
  bounds?: MaskBounds,
): Uint8Array {
  const r = Math.max(1, Math.min(64, Math.round(radius)));
  const blurred = featherMaskBuffer(data, width, height, r, bounds);
  const out = new Uint8Array(blurred.length);
  const pad = r * 3;
  const x0 = bounds ? Math.max(0, bounds.minX - pad) : 0;
  const y0 = bounds ? Math.max(0, bounds.minY - pad) : 0;
  const x1 = bounds ? Math.min(width - 1, bounds.maxX + pad) : width - 1;
  const y1 = bounds ? Math.min(height - 1, bounds.maxY + pad) : height - 1;
  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      if (blurred[row + x] >= 128) out[row + x] = 255;
    }
  }
  return out;
}

const SQ2 = Math.SQRT2;

/** Two-pass chamfer distance (1 / √2) from every pixel of `region` to the nearest pixel outside it */
function chamfer(region: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = region[i] ? INF : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 1);
        if (x > 0) v = Math.min(v, d[i - w - 1] + SQ2);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + SQ2);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 1);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + SQ2);
        if (x > 0) v = Math.min(v, d[i + w - 1] + SQ2);
      }
      d[i] = v;
    }
  }
  return d;
}

/**
 * The stroke band as coverage over a cropped rect (the selection's bounds grown by the width, kept
 * on the canvas). `null` when the selection is empty or the band falls off the canvas.
 */
export function selectionStrokeMask(
  data: Uint8Array,
  width: number,
  height: number,
  bounds: MaskBounds,
  strokeWidth: number,
  position: SelectionStrokePosition,
): { x: number; y: number; w: number; h: number; coverage: Uint8Array } | null {
  const sw = Math.max(1, Math.min(200, strokeWidth));
  const pad = Math.ceil(sw) + 2;
  const x0 = Math.max(0, bounds.minX - pad);
  const y0 = Math.max(0, bounds.minY - pad);
  const x1 = Math.min(width - 1, bounds.maxX + pad);
  const y1 = Math.min(height - 1, bounds.maxY + pad);
  if (x1 < x0 || y1 < y0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const inside = new Uint8Array(w * h);
  const outside = new Uint8Array(w * h);
  let any = false;
  for (let y = 0; y < h; y++) {
    const src = (y0 + y) * width + x0;
    for (let x = 0; x < w; x++) {
      const on = data[src + x] >= 128;
      inside[y * w + x] = on ? 1 : 0;
      outside[y * w + x] = on ? 0 : 1;
      if (on) any = true;
    }
  }
  if (!any) return null;
  const dIn = chamfer(inside, w, h); // inside pixels: distance to the nearest outside pixel
  const dOut = chamfer(outside, w, h); // outside pixels: distance to the nearest inside pixel
  const coverage = new Uint8Array(w * h);
  // dist is 1 for the first pixel next to the edge: full up to the limit, then a 1px soft rim
  const band = (dist: number, limit: number) => {
    const v = limit + 1 - dist;
    return v >= 1 ? 255 : v <= 0 ? 0 : Math.round(v * 255);
  };
  let filled = false;
  for (let i = 0; i < coverage.length; i++) {
    let c = 0;
    if (inside[i]) {
      if (position === 'inside') c = band(dIn[i], sw);
      else if (position === 'center') c = band(dIn[i], sw / 2);
    } else if (position === 'outside') c = band(dOut[i], sw);
    else if (position === 'center') c = band(dOut[i], sw / 2);
    coverage[i] = c;
    if (c) filled = true;
  }
  return filled ? { x: x0, y: y0, w, h, coverage } : null;
}

/** Paints `hex` over premultiplied RGBA `px` (source-over) wherever `coverage` is set; returns whether anything changed */
export function paintCoverage(px: Uint8Array, coverage: Uint8Array, hex: string, opacity = 1): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const op = Math.max(0, Math.min(1, opacity));
  let changed = false;
  for (let i = 0, j = 0; j < coverage.length; i += 4, j++) {
    const a = (coverage[j] / 255) * op;
    if (a <= 0) continue;
    const keep = 1 - a;
    px[i] = Math.round(r * a + px[i] * keep);
    px[i + 1] = Math.round(g * a + px[i + 1] * keep);
    px[i + 2] = Math.round(b * a + px[i + 2] * keep);
    px[i + 3] = Math.round(255 * a + px[i + 3] * keep);
    changed = true;
  }
  return changed;
}
