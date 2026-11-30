/**
 * Live 256-bin histograms (Luminance / R / G / B) for the levels and curves windows (v1.6 Phase 4.3).
 *
 * The layer is read once into a sample of at most HISTOGRAM_MAX_SAMPLES painted pixels (straight
 * RGB, evenly strided). Every slider move then recounts the sample through the window's per-channel
 * LUT: 65 536 pixels × 3 lookups stays well under 3 ms, so the histogram follows the drag live.
 */
export const HISTOGRAM_BINS = 256;
export const HISTOGRAM_MAX_SAMPLES = 65_536;

export interface HistogramSample {
  /** Straight (un-premultiplied) RGB triplets of the sampled painted pixels */
  rgb: Uint8Array;
  /** Sampled pixels (rgb.length / 3) */
  count: number;
  /** Painted pixels in the source (before sampling) */
  painted: number;
}

export interface ChannelHistograms {
  luminance: Uint32Array;
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  samples: number;
}

export type HistogramChannel = 'luminance' | 'r' | 'g' | 'b';
export const HISTOGRAM_CHANNELS: readonly HistogramChannel[] = ['luminance', 'r', 'g', 'b'];

/** Per-channel output for each input byte (curves: master[channel[v]]; levels: one LUT for all) */
export interface ChannelLuts {
  r: ArrayLike<number>;
  g: ArrayLike<number>;
  b: ArrayLike<number>;
}

/** Rec.601 luma (0.299 / 0.587 / 0.114, as the tone histogram and levels use) in 16.16 fixed point */
const lumaByte = (r: number, g: number, b: number) => (r * 19595 + g * 38470 + b * 7471 + 32768) >> 16;

/**
 * Samples painted pixels (alpha > 0, inside the selection mask when given) from premultiplied RGBA.
 * Even stride over the whole image, so a big layer costs no more than a small one.
 */
export function sampleHistogramSource(
  pixels: Uint8Array | Uint8ClampedArray, width: number, height: number,
  mask?: Uint8Array | null, maxSamples = HISTOGRAM_MAX_SAMPLES,
): HistogramSample {
  const total = width * height;
  const stride = Math.max(1, Math.ceil(total / Math.max(1, maxSamples)));
  const rgb = new Uint8Array(Math.ceil(total / stride) * 3);
  let count = 0;
  let painted = 0;
  for (let p = 0; p < total; p += stride) {
    const i = p * 4;
    const a = pixels[i + 3];
    if (!a || (mask && !mask[p])) continue;
    painted++;
    const o = count * 3;
    if (a === 255) {
      rgb[o] = pixels[i];
      rgb[o + 1] = pixels[i + 1];
      rgb[o + 2] = pixels[i + 2];
    } else {
      rgb[o] = Math.min(255, Math.round((pixels[i] * 255) / a));
      rgb[o + 1] = Math.min(255, Math.round((pixels[i + 1] * 255) / a));
      rgb[o + 2] = Math.min(255, Math.round((pixels[i + 2] * 255) / a));
    }
    count++;
  }
  return { rgb: rgb.subarray(0, count * 3), count, painted: painted * stride };
}

/** Counts the sample into four 256-bin histograms, through the per-channel LUTs when given */
export function computeChannelHistograms(sample: HistogramSample, luts?: ChannelLuts | null): ChannelHistograms {
  const luminance = new Uint32Array(HISTOGRAM_BINS);
  const r = new Uint32Array(HISTOGRAM_BINS);
  const g = new Uint32Array(HISTOGRAM_BINS);
  const b = new Uint32Array(HISTOGRAM_BINS);
  const src = sample.rgb;
  const n = sample.count * 3;
  if (luts) {
    const lr = luts.r;
    const lg = luts.g;
    const lb = luts.b;
    for (let i = 0; i < n; i += 3) {
      const vr = lr[src[i]];
      const vg = lg[src[i + 1]];
      const vb = lb[src[i + 2]];
      r[vr]++;
      g[vg]++;
      b[vb]++;
      luminance[lumaByte(vr, vg, vb)]++;
    }
  } else {
    for (let i = 0; i < n; i += 3) {
      const vr = src[i];
      const vg = src[i + 1];
      const vb = src[i + 2];
      r[vr]++;
      g[vg]++;
      b[vb]++;
      luminance[lumaByte(vr, vg, vb)]++;
    }
  }
  return { luminance, r, g, b, samples: sample.count };
}

/** Per-channel LUTs from an interleaved RGBA 256×4 LUT (a compiled levels / curves adjustment) */
export function lutsFromRgba(rgba: Uint8Array): ChannelLuts | null {
  if (rgba.length !== 1024) return null;
  const r = new Uint8Array(256);
  const g = new Uint8Array(256);
  const b = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    r[v] = rgba[v * 4];
    g[v] = rgba[v * 4 + 1];
    b[v] = rgba[v * 4 + 2];
  }
  return { r, g, b };
}

/** Curves filter order: channel curve first, then the master curve */
export function curvesLuts(master: ArrayLike<number>, red: ArrayLike<number>, green: ArrayLike<number>, blue: ArrayLike<number>): ChannelLuts {
  const r = new Uint8Array(256);
  const g = new Uint8Array(256);
  const b = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    r[v] = master[red[v]];
    g[v] = master[green[v]];
    b[v] = master[blue[v]];
  }
  return { r, g, b };
}

export function histogramPeak(bins: Uint32Array): number {
  let peak = 0;
  for (let i = 0; i < bins.length; i++) if (bins[i] > peak) peak = bins[i];
  return peak;
}
