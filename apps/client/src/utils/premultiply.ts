/**
 * Layer tiles hold premultiplied colour; canvases, files and most colour maths use straight colour.
 * These two are the only way between them: colour maths on premultiplied bytes tints see-through
 * pixels, and premultiplying twice darkens them.
 */

/** Premultiplied RGBA bytes (layer tiles) to straight RGBA; fully clear pixels become 0,0,0,0 */
export function premultipliedToStraight(src: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (!a) continue;
    if (a === 255) {
      out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2];
    } else {
      const inv = 255 / a;
      out[i] = Math.min(255, Math.round(src[i] * inv));
      out[i + 1] = Math.min(255, Math.round(src[i + 1] * inv));
      out[i + 2] = Math.min(255, Math.round(src[i + 2] * inv));
    }
    out[i + 3] = a;
  }
  return out;
}

/** Straight RGBA bytes to premultiplied RGBA (layer tiles) */
export function straightToPremultiplied(src: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (!a) continue;
    if (a === 255) {
      out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2];
    } else {
      const k = a / 255;
      out[i] = Math.round(src[i] * k);
      out[i + 1] = Math.round(src[i + 1] * k);
      out[i + 2] = Math.round(src[i + 2] * k);
    }
    out[i + 3] = a;
  }
  return out;
}

/** A smaller copy of premultiplied pixels: each new pixel is the average of the ones it covers */
export function shrinkPremultiplied(src: Uint8Array, width: number, height: number, outWidth: number, outHeight: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y++) {
    const y0 = Math.floor(y * height / outHeight), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / outHeight));
    for (let x = 0; x < outWidth; x++) {
      const x0 = Math.floor(x * width / outWidth), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / outWidth));
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let i = (sy * width + x0) * 4, end = (sy * width + x1) * 4; i < end; i += 4) {
          r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3];
        }
      }
      const n = (x1 - x0) * (y1 - y0), at = (y * outWidth + x) * 4;
      out[at] = Math.round(r / n);
      out[at + 1] = Math.round(g / n);
      out[at + 2] = Math.round(b / n);
      out[at + 3] = Math.round(a / n);
    }
  }
  return out;
}
