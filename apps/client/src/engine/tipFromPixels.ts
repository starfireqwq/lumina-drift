/**
 * Turns selected pixels into a brush tip: white with the shape in the alpha channel, trimmed to
 * its content and scaled down to fit TIP_MAX_SIDE. Pixels with transparency use their alpha;
 * a fully opaque area (a sketch on a white layer) uses darkness instead, so dark lines paint.
 * With keepColor the tip keeps the pixels' own colours (a colour stamp).
 */
export const TIP_MAX_SIDE = 512;

export interface TipImage {
  width: number;
  height: number;
  /** Straight-alpha RGBA; RGB is white unless the tip keeps its colours. */
  data: Uint8ClampedArray<ArrayBuffer>;
  /**
   * 'alpha' = from transparency, 'darkness' = from luminance of an opaque area,
   * 'color' = the pixels as they are (a colour stamp: shape from alpha, RGB kept).
   */
  source: 'alpha' | 'darkness' | 'color';
}

export interface TipFromPixelsOptions {
  /** Keep the selected pixels' colours instead of making a white shape tip. */
  keepColor?: boolean;
}

/**
 * @param rgba straight-alpha pixels of the region (width × height)
 * @param mask selection coverage 0–255 for each pixel of the region
 */
export function buildTipFromPixels(
  rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, mask: Uint8Array | Uint8ClampedArray,
  options: TipFromPixelsOptions = {},
): TipImage | null {
  const n = width * height;
  if (!n || rgba.length < n * 4 || mask.length < n) return null;
  let selected = 0;
  let opaque = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i] < 128) continue;
    selected++;
    if (rgba[i * 4 + 3] >= 250) opaque++;
  }
  if (!selected) return null;
  const source: TipImage['source'] = options.keepColor ? 'color' : opaque / selected > 0.95 ? 'darkness' : 'alpha';
  const strength = new Uint8ClampedArray(n);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const m = mask[i];
      if (!m) continue;
      const p = i * 4;
      let v: number;
      if (source !== 'darkness') {
        v = rgba[p + 3];
      } else {
        const lum = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
        v = 255 - lum;
      }
      v = Math.round((v * m) / 255);
      if (v < 3) continue;
      strength[i] = v;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const scale = Math.min(1, TIP_MAX_SIDE / Math.max(cw, ch));
  const ow = Math.max(1, Math.round(cw * scale));
  const oh = Math.max(1, Math.round(ch * scale));
  const out = new Uint8ClampedArray(ow * oh * 4);
  // Box filter: each output pixel averages the source pixels it covers.
  for (let oy = 0; oy < oh; oy++) {
    const sy0 = minY + Math.floor((oy * ch) / oh);
    const sy1 = Math.max(sy0 + 1, minY + Math.floor(((oy + 1) * ch) / oh));
    for (let ox = 0; ox < ow; ox++) {
      const sx0 = minX + Math.floor((ox * cw) / ow);
      const sx1 = Math.max(sx0 + 1, minX + Math.floor(((ox + 1) * cw) / ow));
      let sum = 0, r = 0, g = 0, b = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const i = sy * width + sx;
          const v = strength[i];
          sum += v;
          if (source === 'color' && v) {
            // weight colours by coverage so transparent edges don't darken the average
            r += rgba[i * 4] * v; g += rgba[i * 4 + 1] * v; b += rgba[i * 4 + 2] * v;
          }
        }
      }
      const o = (oy * ow + ox) * 4;
      if (source === 'color') {
        out[o] = sum ? Math.round(r / sum) : 0;
        out[o + 1] = sum ? Math.round(g / sum) : 0;
        out[o + 2] = sum ? Math.round(b / sum) : 0;
      } else {
        out[o] = 255;
        out[o + 1] = 255;
        out[o + 2] = 255;
      }
      out[o + 3] = Math.round(sum / ((sy1 - sy0) * (sx1 - sx0)));
    }
  }
  return { width: ow, height: oh, data: out, source };
}
