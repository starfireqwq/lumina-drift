/**
 * Frequency Separation (頻率分離): splits a premultiplied RGBA layer into
 * - low (colour/tone): separable Gaussian blur of unpremultiplied RGB, keeping original alpha
 * - high (texture/detail): exact inverse of `linear_light` blending (`out = clamp(d + 2*s - 1, 0, 1)`)
 *
 * Recombining `low` (normal) + `high` (linear_light) reproduces the original pixels within <= 1 per channel.
 */

function buildGaussianKernel(radius: number): Float32Array {
  const sigma = Math.max(0.35, radius / 2);
  const half = Math.max(1, Math.min(96, Math.ceil(sigma * 3)));
  const size = half * 2 + 1;
  const kernel = new Float32Array(size);
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + half] = v;
    sum += v;
  }
  for (let i = 0; i < size; i++) kernel[i] /= sum;
  return kernel;
}

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

export interface FrequencySeparationResult {
  /** Low-frequency colour layer (premultiplied RGBA) */
  low: Uint8Array;
  /** High-frequency texture layer (premultiplied RGBA, designed for `linear_light` blend mode) */
  high: Uint8Array;
}

/**
 * Separates premultiplied RGBA pixels into low-frequency colour and high-frequency texture layers.
 * Guarantees premultiplied invariant (`rgb <= alpha`) on both outputs and <= 1 channel error when recombined.
 */
export function computeFrequencySeparation(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): FrequencySeparationResult {
  const count = width * height;
  const low = new Uint8Array(count * 4);
  const high = new Uint8Array(count * 4);
  if (width <= 0 || height <= 0 || rgba.length < count * 4) return { low, high };

  // Extract straight RGB + alpha for edge-safe blurring
  const straight = new Float32Array(count * 3);
  const alphaArr = new Float32Array(count);
  for (let p = 0; p < count; p++) {
    const i = p * 4;
    const a = rgba[i + 3];
    alphaArr[p] = a / 255;
    if (a > 0) {
      const inv = 255 / a;
      straight[p * 3] = Math.min(255, rgba[i] * inv);
      straight[p * 3 + 1] = Math.min(255, rgba[i + 1] * inv);
      straight[p * 3 + 2] = Math.min(255, rgba[i + 2] * inv);
    }
  }

  const r = Math.max(0.5, Math.min(60, Number.isFinite(radius) ? radius : 4));
  const kernel = buildGaussianKernel(r);
  const half = (kernel.length - 1) >> 1;

  // Separable weighted Gaussian blur (alpha-weighted so transparent background does not darken edges)
  const tempRgb = new Float32Array(count * 3);
  const tempW = new Float32Array(count);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let k = -half; k <= half; k++) {
        const sx = Math.max(0, Math.min(width - 1, x + k));
        const sp = rowOff + sx;
        const w = kernel[k + half] * alphaArr[sp];
        if (w <= 0) continue;
        sr += straight[sp * 3] * w;
        sg += straight[sp * 3 + 1] * w;
        sb += straight[sp * 3 + 2] * w;
        sw += w;
      }
      const dp = rowOff + x;
      tempW[dp] = sw;
      if (sw > 1e-6) {
        tempRgb[dp * 3] = sr / sw;
        tempRgb[dp * 3 + 1] = sg / sw;
        tempRgb[dp * 3 + 2] = sb / sw;
      }
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i = p * 4;
      const aByte = rgba[i + 3];
      if (aByte === 0) continue;
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let k = -half; k <= half; k++) {
        const sy = Math.max(0, Math.min(height - 1, y + k));
        const sp = sy * width + x;
        const w = kernel[k + half] * tempW[sp];
        if (w <= 0) continue;
        sr += tempRgb[sp * 3] * w;
        sg += tempRgb[sp * 3 + 1] * w;
        sb += tempRgb[sp * 3 + 2] * w;
        sw += w;
      }
      const lr = sw > 1e-6 ? clampByte(sr / sw) : clampByte(straight[p * 3]);
      const lg = sw > 1e-6 ? clampByte(sg / sw) : clampByte(straight[p * 3 + 1]);
      const lb = sw > 1e-6 ? clampByte(sb / sw) : clampByte(straight[p * 3 + 2]);

      const or = clampByte(straight[p * 3]);
      const og = clampByte(straight[p * 3 + 1]);
      const ob = clampByte(straight[p * 3 + 2]);

      // Exact inverse of linear_light: out = clamp(low + 2*high - 255, 0, 255)
      // => high = clamp(round((orig - low + 255) / 2), 0, 255)
      const hr = clampByte((or - lr + 255) / 2);
      const hg = clampByte((og - lg + 255) / 2);
      const hb = clampByte((ob - lb + 255) / 2);

      // Re-premultiply cleanly
      const aNorm = aByte / 255;
      low[i] = Math.min(aByte, Math.round(lr * aNorm));
      low[i + 1] = Math.min(aByte, Math.round(lg * aNorm));
      low[i + 2] = Math.min(aByte, Math.round(lb * aNorm));
      low[i + 3] = aByte;

      high[i] = Math.min(aByte, Math.round(hr * aNorm));
      high[i + 1] = Math.min(aByte, Math.round(hg * aNorm));
      high[i + 2] = Math.min(aByte, Math.round(hb * aNorm));
      high[i + 3] = aByte;
    }
  }
  return { low, high };
}

/** Recombines low (normal) and high (linear_light) layers in premultiplied RGBA space for preview/tests. */
export function recombineFrequencySeparation(
  low: Uint8Array | Uint8ClampedArray,
  high: Uint8Array | Uint8ClampedArray,
): Uint8Array {
  const out = new Uint8Array(low.length);
  for (let i = 0; i < low.length; i += 4) {
    const a = low[i + 3];
    if (a === 0) continue;
    const inv = 255 / a;
    const aNorm = a / 255;
    for (let c = 0; c < 3; c++) {
      const l = Math.min(255, low[i + c] * inv);
      const h = Math.min(255, high[i + c] * inv);
      const rec = Math.max(0, Math.min(255, Math.round(l + 2 * h - 255)));
      out[i + c] = Math.min(a, Math.round(rec * aNorm));
    }
    out[i + 3] = a;
  }
  return out;
}
