import type { FilterContext } from './pixel-filters';

/**
 * Colour reference: moves a layer's colours towards a reference picture's mood by matching the
 * mean and spread of each channel in CIELAB (statistical colour transfer). Per pixel, so it runs
 * tile by tile once both statistics are known.
 */
export interface ColorStats {
  /** L, a, b means */
  mean: [number, number, number];
  /** L, a, b standard deviations */
  std: [number, number, number];
  count: number;
}

const srgbToLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const linearToSrgb = (v: number) => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
};
const SRGB_LUT = new Float64Array(256).map((_, i) => srgbToLinear(i));
const XN = 0.95047, ZN = 1.08883;
const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const fInv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = SRGB_LUT[r], G = SRGB_LUT[g], B = SRGB_LUT[b];
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / XN;
  const y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / ZN;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const x = fInv(fx) * XN, y = fInv(fy), z = fInv(fz) * ZN;
  const R = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const G = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const B = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [linearToSrgb(R), linearToSrgb(G), linearToSrgb(B)];
}

/**
 * Lab statistics of the visible pixels (alpha ≥ 16), optionally weighted by a mask.
 * @param premultiplied true when the RGB is premultiplied by alpha
 * @param maxSamples pixels are skipped evenly beyond this many
 */
export function computeColorStats(
  pixels: Uint8Array | Uint8ClampedArray,
  premultiplied = false,
  mask?: Uint8Array | null,
  maxSamples = 262144,
): ColorStats | null {
  const n = Math.floor(pixels.length / 4);
  const step = Math.max(1, Math.floor(n / maxSamples));
  let w = 0;
  const sum = [0, 0, 0];
  const sq = [0, 0, 0];
  for (let i = 0; i < n; i += step) {
    const p = i * 4;
    const a = pixels[p + 3];
    if (a < 16) continue;
    const m = mask ? mask[i] / 255 : 1;
    if (m <= 0) continue;
    const k = premultiplied ? 255 / a : 1;
    const lab = rgbToLab(
      Math.min(255, Math.round(pixels[p] * k)),
      Math.min(255, Math.round(pixels[p + 1] * k)),
      Math.min(255, Math.round(pixels[p + 2] * k)),
    );
    const weight = m * (a / 255);
    w += weight;
    for (let c = 0; c < 3; c++) {
      sum[c] += lab[c] * weight;
      sq[c] += lab[c] * lab[c] * weight;
    }
  }
  if (w <= 0) return null;
  const mean = sum.map((s) => s / w) as [number, number, number];
  const std = sq.map((s, c) => Math.sqrt(Math.max(0, s / w - mean[c] * mean[c]))) as [number, number, number];
  return { mean, std, count: Math.round(w) };
}

function readStats(v: unknown): ColorStats | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<ColorStats>;
  const ok = (arr: unknown): arr is [number, number, number] =>
    Array.isArray(arr) && arr.length === 3 && arr.every((x) => typeof x === 'number' && Number.isFinite(x));
  return ok(s.mean) && ok(s.std) ? { mean: s.mean, std: s.std, count: Number(s.count) || 0 } : null;
}

/**
 * values: { source: ColorStats, reference: ColorStats, strength 0–1, keepLightness boolean }.
 * The context's pixels are straight colour (colour-only filter); alpha is kept.
 */
export function applyColorTransfer(ctx: FilterContext, values: Record<string, unknown>): Uint8Array {
  const { pixels, width, height } = ctx;
  const out = new Uint8Array(pixels);
  const src = readStats(values.source);
  const ref = readStats(values.reference);
  const strength = Math.max(0, Math.min(1, typeof values.strength === 'number' ? values.strength : 1));
  if (!src || !ref || strength <= 0) return out;
  const keepL = values.keepLightness === true;
  // Spread ratios are limited so a flat source cannot blow up.
  const scale = src.std.map((s, c) => Math.max(0.2, Math.min(5, ref.std[c] / Math.max(1, s))));
  const n = width * height;
  let lastKey = -1;
  let last: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (!pixels[p + 3]) continue;
    const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
    const key = (r << 16) | (g << 8) | b;
    if (key !== lastKey) {
      const lab = rgbToLab(r, g, b);
      const L = keepL ? lab[0] : (lab[0] - src.mean[0]) * scale[0] + ref.mean[0];
      const A = (lab[1] - src.mean[1]) * scale[1] + ref.mean[1];
      const B = (lab[2] - src.mean[2]) * scale[2] + ref.mean[2];
      const moved = labToRgb(Math.max(0, Math.min(100, L)), A, B);
      last = [
        Math.round(r + (moved[0] - r) * strength),
        Math.round(g + (moved[1] - g) * strength),
        Math.round(b + (moved[2] - b) * strength),
      ];
      lastKey = key;
    }
    out[p] = last[0];
    out[p + 1] = last[1];
    out[p + 2] = last[2];
  }
  return out;
}
