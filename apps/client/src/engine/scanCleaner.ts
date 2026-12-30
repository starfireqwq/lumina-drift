export interface ScanCleanerOptions {
  whitePoint?: number;
  blackPoint?: number;
  /** Extra local contrast, 0 disables the gain. */
  thinLineBoost?: number;
  denoiseSpecks?: boolean;
  separateColorLines?: boolean;
}

const unit = (v: number) => Math.min(1, Math.max(0, v));

export function auxiliaryChannel(r: number, g: number, b: number) {
  const max = Math.max(r,g,b), chroma = max - Math.min(r,g,b);
  if (chroma < 18 || chroma < max * 0.14) return;
  const hue = (360 + 60 * (max === r ? (g-b)/chroma : max === g ? 2+(b-r)/chroma : 4+(r-g)/chroma)) % 360;
  if (hue < 40 || hue >= 320) return 'redLines';
  if (hue >= 75 && hue < 170) return 'greenLines';
  if (hue >= 185 && hue < 275) return 'blueLines';
}

/** Straight scan input. Returns transparent, premultiplied ink planes. */
export function cleanScannedLineArt(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number,
  opts: ScanCleanerOptions = {}) {
  const n = width * height;
  const boost = Math.max(0, opts.thinLineBoost ?? 1.4);
  const mainLines = new Uint8Array(n*4), redLines = new Uint8Array(n*4);
  const greenLines = new Uint8Array(n*4), blueLines = new Uint8Array(n*4);
  const lum = new Uint8Array(n);
  const paper = new Uint32Array(256);
  let peak = 255;
  for (let p = 0; p < n; p++) {
    const i = p*4;
    lum[p] = rgba[i+3] ? Math.round(0.2126*rgba[i] + 0.7152*rgba[i+1] + 0.0722*rgba[i+2]) : 255;
    const value = lum[p];
    if (value >= 220 && rgba[i+3] === 255 && ++paper[value] > paper[peak]) peak = value;
  }
  // A dominant cream paper tone below the nominal white point is still paper.
  const autoWhite = paper[peak] > n / 4 ? Math.min(240, peak) : 240;
  const white = Math.max(1, Math.min(255, opts.whitePoint ?? autoWhite));
  const black = Math.max(0, Math.min(white-1, opts.blackPoint ?? 12));
  for (let p = 0; p < n; p++) {
    const i = p*4, r = rgba[i], g = rgba[i+1], b = rgba[i+2], opacity = rgba[i+3]/255;
    if (!opacity) continue;
    const min = Math.min(r,g,b);
    const channel = opts.separateColorLines && auxiliaryChannel(r,g,b);
    const plane = channel === 'redLines' ? redLines : channel === 'greenLines' ? greenLines : channel === 'blueLines' ? blueLines : mainLines;
    if (plane !== mainLines) {
      // Remove the white paper component while retaining the original ink hue.
      const alpha = Math.round((255-min)*opacity);
      plane[i] = Math.round((r-min)*opacity);
      plane[i+1] = Math.round((g-min)*opacity);
      plane[i+2] = Math.round((b-min)*opacity);
      plane[i+3] = alpha;
      continue;
    }
    if (lum[p] >= white) continue;
    const x = p%width, y = Math.floor(p/width);
    let low = lum[p], high = low;
    for (let v = Math.max(0,y-1); v <= Math.min(height-1,y+1); v++) {
      for (let u = Math.max(0,x-1); u <= Math.min(width-1,x+1); u++) {
        const value = lum[v*width+u];
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    const base = unit((white-lum[p])/(white-black));
    const contrast = unit((high-lum[p])/Math.max(12, high-low));
    mainLines[i+3] = Math.round(255*opacity*unit(base + boost*contrast*base*(1-base)));
  }

  if (opts.denoiseSpecks) {
    // An 8-connected component of size two has two mutually isolated endpoints.
    function neighbor(p: number, except = -1) {
      const x = p%width, y = Math.floor(p/width);
      for (let v = Math.max(0,y-1); v <= Math.min(height-1,y+1); v++) {
        for (let u = Math.max(0,x-1); u <= Math.min(width-1,x+1); u++) {
          const q = v*width+u;
          if (q !== p && q !== except && mainLines[q*4+3]) return q;
        }
      }
      return -1;
    }
    for (let p = 0; p < n; p++) {
      if (!mainLines[p*4+3]) continue;
      const q = neighbor(p);
      if (q < 0) mainLines[p*4+3] = 0;
      else if (neighbor(p,q) < 0 && neighbor(q,p) < 0) mainLines[p*4+3] = mainLines[q*4+3] = 0;
    }
  }
  return { mainLines, redLines, blueLines, greenLines };
}
