/**
 * v1.9.0 M4 — Paint-On Adjustments (局部筆刷式調整) Engine
 *
 * Allows artists to selectively paint local adjustments (Brightness/Contrast, Hue/Saturation,
 * Warm/Cool Temperature, Local Sharpen, Local Blur) directly onto any layer with a soft brush
 * mask, live preview, erase back, and full single-step undo on commit.
 */

export type PaintAdjustmentMode =
  | 'brightnessContrast'
  | 'hueSaturation'
  | 'temperature'
  | 'sharpen'
  | 'blur';

export interface PaintAdjustmentParams {
  /** Brightness -100..100 */
  brightness: number;
  /** Contrast -100..100 */
  contrast: number;
  /** Hue shift -180..180 deg */
  hue: number;
  /** Saturation -100..100 */
  saturation: number;
  /** Color temperature -100 (cool) .. +100 (warm) */
  temperature: number;
  /** Tint -100 (green) .. +100 (magenta) */
  tint: number;
  /** Sharpen strength 0..100 */
  sharpen: number;
  /** Blur radius 1..12 */
  blurRadius: number;
}

export const DEFAULT_PAINT_ADJUSTMENT_PARAMS: PaintAdjustmentParams = {
  brightness: 20,
  contrast: 18,
  hue: 0,
  saturation: 28,
  temperature: 25,
  tint: 0,
  sharpen: 65,
  blurRadius: 4,
};

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s <= 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [clampByte(hue2rgb(hn + 1 / 3) * 255), clampByte(hue2rgb(hn) * 255), clampByte(hue2rgb(hn - 1 / 3) * 255)];
}

/** Average of the pixels within `radius`, along rows or columns; edges repeat */
function boxBlurAxis(src: Float32Array, lines: number, length: number, lineStep: number, step: number, r: number): Float32Array {
  const dst = new Float32Array(src.length);
  const span = r * 2 + 1;
  for (let line = 0; line < lines; line++) {
    for (let ch = 0; ch < 4; ch++) {
      const base = line * lineStep + ch;
      const at = (k: number) => src[base + Math.max(0, Math.min(length - 1, k)) * step];
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += at(k);
      for (let k = 0; k < length; k++) {
        dst[base + k * step] = sum / span;
        sum += at(k + r + 1) - at(k - r);
      }
    }
  }
  return dst;
}

/**
 * Blurs straight RGBA. Works on premultiplied colour, so see-through pixels add none of theirs.
 * A radius between whole pixels (a scaled-down preview) lies between the two blurs around it.
 */
function boxBlurRgba(src: Uint8Array | Uint8ClampedArray, w: number, h: number, radius: number): Uint8Array {
  const r = Math.max(0, Math.min(12, radius));
  const pm = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3], k = a / 255;
    pm[i] = src[i] * k; pm[i + 1] = src[i + 1] * k; pm[i + 2] = src[i + 2] * k; pm[i + 3] = a;
  }
  const blurred = (whole: number) => (whole ? boxBlurAxis(boxBlurAxis(pm, h, w, w * 4, 4, whole), w, h, 4, w * 4, whole) : pm);
  const low = blurred(Math.floor(r)), part = r - Math.floor(r);
  const high = part ? blurred(Math.ceil(r)) : low;
  const dst = new Uint8Array(src.length);
  for (let i = 0; i < dst.length; i += 4) {
    const a = low[i + 3] + (high[i + 3] - low[i + 3]) * part;
    if (a < 0.5) continue;
    for (let ch = 0; ch < 3; ch++) dst[i + ch] = clampByte(((low[i + ch] + (high[i + ch] - low[i + ch]) * part) * 255) / a);
    dst[i + 3] = Math.round(a);
  }
  return dst;
}

/** Precompute the fully adjusted version of `sourceRgba` (straight RGBA). */
export function computeAdjustedRgba(
  sourceRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  mode: PaintAdjustmentMode,
  params: PaintAdjustmentParams,
  /** Size of these pixels next to the real layer (a preview is smaller) */
  scale = 1,
): Uint8Array {
  const len = sourceRgba.length;
  if (mode === 'blur') {
    return boxBlurRgba(sourceRgba, width, height, Math.max(1, Math.round(params.blurRadius)) * scale);
  }
  if (mode === 'sharpen') {
    const blurred = boxBlurRgba(sourceRgba, width, height, scale);
    const out = new Uint8Array(len);
    const k = (Math.max(0, Math.min(100, params.sharpen)) / 100) * 1.85;
    for (let i = 0; i < len; i += 4) {
      if (!sourceRgba[i + 3]) continue;
      out[i] = clampByte(sourceRgba[i] + (sourceRgba[i] - blurred[i]) * k);
      out[i + 1] = clampByte(sourceRgba[i + 1] + (sourceRgba[i + 1] - blurred[i + 1]) * k);
      out[i + 2] = clampByte(sourceRgba[i + 2] + (sourceRgba[i + 2] - blurred[i + 2]) * k);
      out[i + 3] = sourceRgba[i + 3];
    }
    return out;
  }

  const out = new Uint8Array(len);
  if (mode === 'brightnessContrast') {
    const bOff = (params.brightness / 100) * 120;
    const cVal = Math.max(-99, Math.min(100, params.contrast));
    const cFactor = (259 * (cVal * 2.55 + 255)) / (255 * (259 - cVal * 2.55));
    for (let i = 0; i < len; i += 4) {
      if (!sourceRgba[i + 3]) continue;
      out[i] = clampByte((sourceRgba[i] - 128) * cFactor + 128 + bOff);
      out[i + 1] = clampByte((sourceRgba[i + 1] - 128) * cFactor + 128 + bOff);
      out[i + 2] = clampByte((sourceRgba[i + 2] - 128) * cFactor + 128 + bOff);
      out[i + 3] = sourceRgba[i + 3];
    }
    return out;
  }

  if (mode === 'hueSaturation') {
    const hShift = params.hue;
    const sMult = Math.max(0, 1 + params.saturation / 100);
    for (let i = 0; i < len; i += 4) {
      if (!sourceRgba[i + 3]) continue;
      const [h, s, l] = rgbToHsl(sourceRgba[i], sourceRgba[i + 1], sourceRgba[i + 2]);
      const [r, g, b] = hslToRgb(h + hShift, Math.max(0, Math.min(1, s * sMult)), l);
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = sourceRgba[i + 3];
    }
    return out;
  }

  // temperature & tint
  const temp = (params.temperature / 100) * 44;
  const tint = (params.tint / 100) * 34;
  for (let i = 0; i < len; i += 4) {
    if (!sourceRgba[i + 3]) continue; // clear pixels have no colour to change
    out[i] = clampByte(sourceRgba[i] + temp + tint * 0.5);
    out[i + 1] = clampByte(sourceRgba[i + 1] - tint * 0.7);
    out[i + 2] = clampByte(sourceRgba[i + 2] - temp + tint * 0.5);
    out[i + 3] = sourceRgba[i + 3];
  }
  return out;
}

/** Paint a soft feathered dab onto an 8-bit mask buffer (0..255). */
export function stampAdjustmentMaskDab(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  strength: number,
  hardness: number,
  erase: boolean,
): void {
  const r = Math.max(1, radius);
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));
  const hard = Math.max(0, Math.min(0.98, hardness));
  const str = Math.max(0.02, Math.min(1, strength));

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dist = Math.hypot(dx, dy) / r;
      if (dist >= 1) continue;
      const falloff = dist <= hard ? 1 : 1 - (dist - hard) / (1 - hard);
      const smooth = falloff * falloff * (3 - 2 * falloff);
      const delta = Math.round(smooth * str * 255);
      const idx = row + x;
      if (erase) {
        mask[idx] = Math.max(0, mask[idx] - delta);
      } else {
        mask[idx] = Math.min(255, mask[idx] + delta);
      }
    }
  }
}

/** Composite straight `sourceRgba` and `adjustedRgba` through `mask` (0..255 per pixel). */
export function compositePaintOnAdjustment(
  sourceRgba: Uint8Array | Uint8ClampedArray,
  adjustedRgba: Uint8Array | Uint8ClampedArray,
  mask: Uint8Array,
  out?: Uint8Array,
): Uint8Array {
  const dst = out && out.length === sourceRgba.length ? out : new Uint8Array(sourceRgba.length);
  const n = mask.length;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const m = mask[p];
    if (m === 0) {
      dst[i] = sourceRgba[i];
      dst[i + 1] = sourceRgba[i + 1];
      dst[i + 2] = sourceRgba[i + 2];
      dst[i + 3] = sourceRgba[i + 3];
    } else if (m === 255) {
      dst[i] = adjustedRgba[i];
      dst[i + 1] = adjustedRgba[i + 1];
      dst[i + 2] = adjustedRgba[i + 2];
      dst[i + 3] = adjustedRgba[i + 3];
    } else {
      // Mixed by how much of each colour is there, or a clear pixel would darken the mix
      const t = m / 255;
      const from = sourceRgba[i + 3] * (1 - t);
      const to = adjustedRgba[i + 3] * t;
      const alpha = from + to;
      const share = alpha > 0 ? to / alpha : 0;
      for (let ch = 0; ch < 3; ch++) dst[i + ch] = Math.round(sourceRgba[i + ch] + (adjustedRgba[i + ch] - sourceRgba[i + ch]) * share);
      dst[i + 3] = Math.round(alpha);
    }
  }
  return dst;
}
