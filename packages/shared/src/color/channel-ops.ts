/**
 * Independent Color Channel Split & Merge Engine (M6.3)
 *
 * Supports lossless splitting of RGBA layers into standalone grayscale channel layers:
 * - RGB (R, G, B)
 * - RGBA (R, G, B, A)
 * - CMYK (C, M, Y, K)
 * - Luminance + Alpha (Luma, Alpha)
 * And recombining arbitrary grayscale channel buffers back into a color RGBA layer.
 */

export type ChannelSplitMode = 'rgb' | 'rgba' | 'cmyk' | 'lumaAlpha';

export type ChannelKey = 'r' | 'g' | 'b' | 'a' | 'c' | 'm' | 'y' | 'k' | 'luma';

/** The channels each way of splitting gives, in order */
export const CHANNEL_KEYS: Record<ChannelSplitMode, readonly ChannelKey[]> = {
  rgb: ['r', 'g', 'b'],
  rgba: ['r', 'g', 'b', 'a'],
  cmyk: ['c', 'm', 'y', 'k'],
  lumaAlpha: ['luma', 'a'],
};

export interface SplitChannelResult {
  key: ChannelKey;
  /** Straight RGBA buffer representing this channel as an opaque grayscale image */
  rgba: Uint8Array;
}

/** `rgba` is straight colour (layer tiles are premultiplied: convert them first) */
export function splitRgbaIntoChannels(
  rgba: Uint8Array,
  width: number,
  height: number,
  mode: ChannelSplitMode,
): SplitChannelResult[] {
  const total = width * height;
  if (total === 0 || rgba.length < total * 4) return [];

  const keys = CHANNEL_KEYS[mode];

  const results: SplitChannelResult[] = keys.map((key) => ({
    key,
    rgba: new Uint8Array(total * 4),
  }));

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const a = rgba[p + 3];
    if (!a) {
      // Nothing here: clear in every channel, black only in the alpha one
      const alpha = results.find(({ key }) => key === 'a');
      if (alpha) alpha.rgba[p + 3] = 255;
      continue;
    }

    if (mode === 'rgb' || mode === 'rgba') {
      const vals = mode === 'rgb' ? [r, g, b] : [r, g, b, a];
      for (let k = 0; k < vals.length; k++) {
        const dst = results[k].rgba;
        const v = vals[k];
        dst[p] = v;
        dst[p + 1] = v;
        dst[p + 2] = v;
        dst[p + 3] = keys[k] === 'a' ? 255 : a;
      }
    } else if (mode === 'cmyk') {
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const kVal = 1 - Math.max(rn, gn, bn);
      const denom = Math.max(1e-6, 1 - kVal);
      const cVal = kVal >= 0.999 ? 0 : (1 - rn - kVal) / denom;
      const mVal = kVal >= 0.999 ? 0 : (1 - gn - kVal) / denom;
      const yVal = kVal >= 0.999 ? 0 : (1 - bn - kVal) / denom;
      const bytes = [
        Math.round(cVal * 255),
        Math.round(mVal * 255),
        Math.round(yVal * 255),
        Math.round(kVal * 255),
      ];
      for (let idx = 0; idx < 4; idx++) {
        const dst = results[idx].rgba;
        const v = bytes[idx];
        dst[p] = v;
        dst[p + 1] = v;
        dst[p + 2] = v;
        dst[p + 3] = a;
      }
    } else {
      const luma = Math.max(0, Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
      const d0 = results[0].rgba;
      d0[p] = luma;
      d0[p + 1] = luma;
      d0[p + 2] = luma;
      d0[p + 3] = a;
      const d1 = results[1].rgba;
      d1[p] = a;
      d1[p + 1] = a;
      d1[p + 2] = a;
      d1[p + 3] = 255;
    }
  }

  return results;
}

function readGrayAt(buf: Uint8Array | null | undefined, p: number, fallback: number): number {
  if (!buf || p + 3 >= buf.length) return fallback;
  return Math.round(0.2126 * buf[p] + 0.7152 * buf[p + 1] + 0.0722 * buf[p + 2]);
}

export interface ChannelMergeInput {
  mode: 'rgba' | 'cmyk';
  r?: Uint8Array | null;
  g?: Uint8Array | null;
  b?: Uint8Array | null;
  a?: Uint8Array | null;
  c?: Uint8Array | null;
  m?: Uint8Array | null;
  y?: Uint8Array | null;
  k?: Uint8Array | null;
}

/** Every buffer is straight RGBA, the result too */
export function mergeChannelsToRgba(
  input: ChannelMergeInput,
  width: number,
  height: number,
): Uint8Array {
  const total = width * height;
  const out = new Uint8Array(total * 4);
  if (total === 0) return out;

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if (input.mode === 'cmyk') {
      const c = readGrayAt(input.c, p, 0) / 255;
      const m = readGrayAt(input.m, p, 0) / 255;
      const y = readGrayAt(input.y, p, 0) / 255;
      const k = readGrayAt(input.k, p, 0) / 255;
      const alpha = input.a
        ? readGrayAt(input.a, p, 255)
        : Math.max(
            input.c && p + 3 < input.c.length ? input.c[p + 3] : 0,
            input.m && p + 3 < input.m.length ? input.m[p + 3] : 0,
            input.y && p + 3 < input.y.length ? input.y[p + 3] : 0,
            input.k && p + 3 < input.k.length ? input.k[p + 3] : 0,
          );
      out[p] = Math.max(0, Math.min(255, Math.round(255 * (1 - c) * (1 - k))));
      out[p + 1] = Math.max(0, Math.min(255, Math.round(255 * (1 - m) * (1 - k))));
      out[p + 2] = Math.max(0, Math.min(255, Math.round(255 * (1 - y) * (1 - k))));
      out[p + 3] = alpha;
    } else {
      const r = readGrayAt(input.r, p, 0);
      const g = readGrayAt(input.g, p, 0);
      const b = readGrayAt(input.b, p, 0);
      const alpha = input.a
        ? readGrayAt(input.a, p, 255)
        : Math.max(
            input.r && p + 3 < input.r.length ? input.r[p + 3] : 0,
            input.g && p + 3 < input.g.length ? input.g[p + 3] : 0,
            input.b && p + 3 < input.b.length ? input.b[p + 3] : 0,
          );
      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      out[p + 3] = alpha;
    }
  }
  return out;
}
