/**
 * v1.9.0 M4 — High-value advanced pixel effect filters (pure RGBA, no DOM):
 * - Bloom (threshold + soft knee + dual-radius atmospheric glow + warm/cool tint)
 * - Digital Glitch (seeded horizontal tear slices, RGB channel split, scanlines)
 * - Phong Bump Lighting (height-map normal estimation + directional Phong specular)
 * - Height to Normal (Sobel gradient tangent-space normal map with Y-invert option)
 * - Palette Quantize (adaptive median-cut or curated retro palettes + Bayer 4x4 dithering)
 * - Oil Paint (intensity-binned Kuwahara-style painterly smoothing)
 */
import { hexToRgb } from '../color/pigment-blend';
import { softBlur } from './effect-filters';

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * 1. Bloom (高動態光暈): extracts bright highlights above `threshold` with a soft knee,
 * diffuses them across two blur radii (tight core + wide halo), tints them optionally,
 * and screens them back onto the layer.
 */
export function bloomEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
  radius: number,
  intensity: number,
  warmth: number,
): Uint8Array {
  const len = pixels.length;
  const thresh = Math.max(0, Math.min(250, threshold));
  const softKnee = Math.max(12, (255 - thresh) * 0.35);
  const bright = new Uint8Array(len);

  for (let i = 0; i < len; i += 4) {
    const a = pixels[i + 3];
    if (!a) continue;
    const invA = 255 / a;
    const sr = Math.min(255, pixels[i] * invA);
    const sg = Math.min(255, pixels[i + 1] * invA);
    const sb = Math.min(255, pixels[i + 2] * invA);
    const lum = luma(sr, sg, sb);
    const excess = lum - thresh + softKnee;
    if (excess <= 0) continue;
    const weight = Math.min(1, excess / (2 * softKnee)) * (a / 255);
    const boost = Math.max(0, (lum - thresh) / Math.max(1, 255 - thresh));
    const k = weight * (0.45 + 0.55 * boost);
    bright[i] = clampByte(sr * k);
    bright[i + 1] = clampByte(sg * k);
    bright[i + 2] = clampByte(sb * k);
    bright[i + 3] = clampByte(a * k);
  }

  const rCore = Math.max(2, Math.round(radius * 0.45));
  const rHalo = Math.max(4, Math.round(radius * 1.25));
  const core = softBlur(bright, width, height, rCore);
  const halo = softBlur(bright, width, height, rHalo);

  const strength = Math.max(0, intensity) / 100;
  const w = Math.max(-100, Math.min(100, warmth)) / 100;
  const tintR = 1 + Math.max(0, w) * 0.28 - Math.max(0, -w) * 0.14;
  const tintG = 1 + w * 0.04;
  const tintB = 1 + Math.max(0, -w) * 0.32 - Math.max(0, w) * 0.18;

  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 4) {
    const gr = (core[i] * 0.62 + halo[i] * 0.58) * strength * tintR;
    const gg = (core[i + 1] * 0.62 + halo[i + 1] * 0.58) * strength * tintG;
    const gb = (core[i + 2] * 0.62 + halo[i + 2] * 0.58) * strength * tintB;
    const ga = (core[i + 3] * 0.6 + halo[i + 3] * 0.55) * strength;

    // Screen blend keeps bright bloom radiant without harsh clipping
    const br = pixels[i];
    const bg = pixels[i + 1];
    const bb = pixels[i + 2];
    const ba = pixels[i + 3];
    const nr = br + gr - (br * Math.min(255, gr)) / 255;
    const ng = bg + gg - (bg * Math.min(255, gg)) / 255;
    const nb = bb + gb - (bb * Math.min(255, gb)) / 255;
    const na = Math.min(255, Math.max(ba, ba + ga * (1 - ba / 255)));

    out[i] = clampByte(Math.min(na, nr));
    out[i + 1] = clampByte(Math.min(na, ng));
    out[i + 2] = clampByte(Math.min(na, nb));
    out[i + 3] = clampByte(na);
  }
  return out;
}

/**
 * 2. Digital Glitch (數位故障): deterministic horizontal slice displacement,
 * RGB channel separation, and CRT scanline darkening.
 */
export function glitchEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  slices: number,
  rgbSplit: number,
  scanlines: number,
  seed: number,
): Uint8Array {
  const out = new Uint8Array(pixels.length);
  const maxShift = Math.max(0, Math.round((amount / 100) * Math.max(8, width * 0.14)));
  const sliceCount = Math.max(2, Math.min(120, Math.round(slices)));
  const chroma = Math.max(0, Math.round(rgbSplit));
  const scanStrength = Math.max(0, Math.min(100, scanlines)) / 100;

  let s = (Math.floor(seed) * 1664525 + 1013904223) >>> 0;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  // Assign each row a horizontal tear offset and optional chroma multiplier
  const rowShift = new Int32Array(height);
  const rowChroma = new Int32Array(height);
  for (let b = 0; b < sliceCount; b++) {
    const startY = Math.floor(rand() * height);
    const bandH = Math.max(1, Math.floor((rand() * 0.08 + 0.008) * height));
    const endY = Math.min(height, startY + bandH);
    const active = rand() < 0.65;
    const shift = active ? Math.round((rand() * 2 - 1) * maxShift) : 0;
    const extraChroma = active && rand() < 0.5 ? Math.round((rand() * 2 - 1) * chroma) : 0;
    for (let y = startY; y < endY; y++) {
      rowShift[y] = shift;
      rowChroma[y] = extraChroma;
    }
  }

  const wrapX = (x: number) => ((x % width) + width) % width;
  for (let y = 0; y < height; y++) {
    const shift = rowShift[y];
    const cShift = chroma + rowChroma[y];
    const scanMul = scanStrength > 0 && (y & 1) === 1 ? 1 - scanStrength * 0.42 : 1;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const baseX = wrapX(x + shift);
      const rx = wrapX(baseX + cShift);
      const bx = wrapX(baseX - cShift);
      const dst = (rowOff + x) * 4;
      const srcG = (rowOff + baseX) * 4;
      const srcR = (rowOff + rx) * 4;
      const srcB = (rowOff + bx) * 4;
      const a = Math.max(pixels[srcG + 3], Math.round((pixels[srcR + 3] + pixels[srcB + 3]) * 0.5));
      out[dst] = clampByte(pixels[srcR] * scanMul);
      out[dst + 1] = clampByte(pixels[srcG + 1] * scanMul);
      out[dst + 2] = clampByte(pixels[srcB + 2] * scanMul);
      out[dst + 3] = a;
    }
  }
  return out;
}

/**
 * 3. Phong Bump Lighting (Phong 凹凸打光): treats pixel luminance/alpha as a height map,
 * derives surface normals via Sobel gradients, and illuminates with a directional Phong light.
 */
export function bumpLightingEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  azimuthDeg: number,
  elevationDeg: number,
  strength: number,
  shininess: number,
  ambient: number,
  lightHex: string,
  keepColor: boolean,
): Uint8Array {
  const out = new Uint8Array(pixels.length);
  const heights = new Float32Array(width * height);
  for (let i = 0, p = 0; p < heights.length; i += 4, p++) {
    const a = pixels[i + 3];
    heights[p] = a ? (luma(pixels[i], pixels[i + 1], pixels[i + 2]) / 255) * (a / 255) : 0;
  }

  const az = (azimuthDeg * Math.PI) / 180;
  const el = (Math.max(5, Math.min(89, elevationDeg)) * Math.PI) / 180;
  const lx = Math.cos(az) * Math.cos(el);
  const ly = Math.sin(az) * Math.cos(el);
  const lz = Math.sin(el);
  // Half-vector between view (0,0,1) and light (lx,ly,lz) for Blinn-Phong specular
  let hx = lx;
  let hy = ly;
  let hz = lz + 1;
  const hLen = Math.hypot(hx, hy, hz) || 1;
  hx /= hLen;
  hy /= hLen;
  hz /= hLen;

  const kBump = Math.max(0.1, strength) * 0.08;
  const specPow = Math.max(2, Math.min(128, shininess));
  const amb = Math.max(0, Math.min(100, ambient)) / 100;
  const [lr, lg, lb] = (() => {
    const rgb = hexToRgb(lightHex);
    return [rgb.r / 255, rgb.g / 255, rgb.b / 255];
  })();

  const at = (x: number, y: number) =>
    heights[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = pixels[idx + 3];
      if (!a) continue;

      const tl = at(x - 1, y - 1);
      const tc = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const ml = at(x - 1, y);
      const mr = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const bc = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * kBump;
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * kBump;
      let nx = -gx;
      let ny = -gy;
      let nz = 1;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz);
      const ndoth = Math.max(0, nx * hx + ny * hy + nz * hz);
      const spec = Math.pow(ndoth, specPow) * 0.85;
      const diff = amb + (1 - amb) * ndotl;

      const baseR = keepColor ? pixels[idx] : 184;
      const baseG = keepColor ? pixels[idx + 1] : 184;
      const baseB = keepColor ? pixels[idx + 2] : 184;

      out[idx] = clampByte(baseR * diff * lr + spec * 255 * lr);
      out[idx + 1] = clampByte(baseG * diff * lg + spec * 255 * lg);
      out[idx + 2] = clampByte(baseB * diff * lb + spec * 255 * lb);
      out[idx + 3] = a;
    }
  }
  return out;
}

/**
 * 4. Height to Normal (高度轉法線): converts grayscale/luminance height into a standard
 * tangent-space RGB normal map `(nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5)`.
 */
export function heightToNormalEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  strength: number,
  invertY: boolean,
  options: { fromAlpha?: boolean; reverseHeight?: boolean; smoothing?: number; premultiplied?: boolean } = {},
): Uint8Array {
  const out = new Uint8Array(pixels.length);
  const heights = new Float32Array(width * height);
  for (let i = 0, p = 0; p < heights.length; i += 4, p++) {
    const a = pixels[i + 3];
    // The historical height is luminance weighted by coverage. Mask buffers already
    // include coverage, so multiplying those channels by alpha again would darken edges.
    const luminance = luma(pixels[i], pixels[i + 1], pixels[i + 2]) / 255;
    heights[p] = !a ? 0 : options.fromAlpha ? a / 255 : options.premultiplied ? luminance : luminance * (a / 255);
  }
  const radius = Math.min(2, Math.max(0, Math.round(options.smoothing ?? 0)));
  if (radius) {
    const pass = new Float32Array(heights.length);
    const span = radius * 2 + 1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let d = -radius; d <= radius; d++) sum += heights[y * width + Math.min(width - 1, Math.max(0, x + d))];
      pass[y * width + x] = sum / span;
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let d = -radius; d <= radius; d++) sum += pass[Math.min(height - 1, Math.max(0, y + d)) * width + x];
      heights[y * width + x] = sum / span;
    }
  }

  const k = Math.max(0.1, strength) * 0.06 * (options.reverseHeight ? -1 : 1);
  const ySign = invertY ? 1 : -1;
  const at = (x: number, y: number) =>
    heights[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = pixels[idx + 3];
      if (!a) continue;

      const tl = at(x - 1, y - 1);
      const tc = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const ml = at(x - 1, y);
      const mr = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const bc = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * k;
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * k;
      let nx = -gx;
      let ny = gy * ySign;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const scale = options.premultiplied ? a : 255;
      out[idx] = clampByte((nx * 0.5 + 0.5) * scale);
      out[idx + 1] = clampByte((ny * 0.5 + 0.5) * scale);
      out[idx + 2] = clampByte((nz * 0.5 + 0.5) * scale);
      out[idx + 3] = a;
    }
  }
  return out;
}

const RETRO_PALETTES: Record<string, ReadonlyArray<[number, number, number]>> = {
  retroGreen: [
    [15, 56, 15],
    [48, 98, 48],
    [139, 172, 15],
    [155, 188, 15],
  ],
  sunset8: [
    [26, 18, 43],
    [74, 36, 78],
    [148, 52, 92],
    [217, 87, 99],
    [245, 140, 102],
    [252, 200, 128],
    [255, 243, 198],
    [66, 114, 156],
  ],
  cyber8: [
    [11, 15, 32],
    [28, 35, 74],
    [76, 29, 149],
    [219, 39, 119],
    [244, 114, 182],
    [14, 165, 233],
    [56, 189, 248],
    [240, 249, 255],
  ],
  sepia6: [
    [34, 22, 14],
    [74, 48, 31],
    [122, 82, 54],
    [168, 125, 86],
    [214, 178, 136],
    [245, 231, 206],
  ],
};

const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function buildMedianCutPalette(pixels: Uint8Array | Uint8ClampedArray, maxColors: number): [number, number, number][] {
  const totalPx = pixels.length / 4;
  const stride = Math.max(1, Math.floor(totalPx / 8192));
  const samples: [number, number, number][] = [];
  for (let p = 0; p < totalPx; p += stride) {
    const i = p * 4;
    if (pixels[i + 3] < 8) continue;
    samples.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  if (samples.length === 0) return [[0, 0, 0], [255, 255, 255]];

  type Box = [number, number, number][];
  const boxes: Box[] = [samples];
  const target = Math.max(2, Math.min(64, Math.round(maxColors)));

  while (boxes.length < target) {
    let bestIdx = -1;
    let bestRange = -1;
    let bestChannel = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      for (let j = 0; j < box.length; j++) {
        const [r, g, b] = box[j];
        if (r < minR) minR = r; if (r > maxR) maxR = r;
        if (g < minG) minG = g; if (g > maxG) maxG = g;
        if (b < minB) minB = b; if (b > maxB) maxB = b;
      }
      const rr = maxR - minR;
      const rg = maxG - minG;
      const rb = maxB - minB;
      const range = Math.max(rr, rg, rb);
      if (range > bestRange) {
        bestRange = range;
        bestIdx = i;
        bestChannel = rr >= rg && rr >= rb ? 0 : rg >= rb ? 1 : 2;
      }
    }
    if (bestIdx < 0 || bestRange <= 1) break;
    const box = boxes[bestIdx];
    box.sort((a, b) => a[bestChannel] - b[bestChannel]);
    const mid = box.length >> 1;
    boxes.splice(bestIdx, 1, box.slice(0, mid), box.slice(mid));
  }

  return boxes.map((box) => {
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < box.length; i++) {
      r += box[i][0];
      g += box[i][1];
      b += box[i][2];
    }
    const n = Math.max(1, box.length);
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  });
}

/**
 * 5. Palette Quantize (限色盤化): reduces an image to a limited adaptive or retro palette
 * with optional Bayer 4×4 ordered dithering.
 */
export function paletteQuantizeEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  colors: number,
  paletteMode: string,
  ditherAmount: number,
): Uint8Array {
  const palette: ReadonlyArray<[number, number, number]> =
    paletteMode !== 'adaptive' && RETRO_PALETTES[paletteMode]
      ? RETRO_PALETTES[paletteMode]
      : buildMedianCutPalette(pixels, colors);

  const out = new Uint8Array(pixels.length);
  const ditherScale = (Math.max(0, Math.min(100, ditherAmount)) / 100) * 48;

  for (let y = 0; y < height; y++) {
    const bRow = (y & 3) * 4;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = pixels[idx + 3];
      if (!a) continue;

      const offset = ditherScale > 0 ? ((BAYER_4X4[bRow + (x & 3)] / 15.5) - 0.5) * ditherScale : 0;
      const r = pixels[idx] + offset;
      const g = pixels[idx + 1] + offset;
      const b = pixels[idx + 2] + offset;

      let best = palette[0];
      let bestDist = Infinity;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const dr = r - c[0];
        const dg = g - c[1];
        const db = b - c[2];
        // Perceptually weighted RGB distance
        const dist = dr * dr * 2 + dg * dg * 4 + db * db * 3;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }

      out[idx] = best[0];
      out[idx + 1] = best[1];
      out[idx + 2] = best[2];
      out[idx + 3] = a;
    }
  }
  return out;
}

/**
 * 6. Oil Paint (油畫質感): edge-preserving intensity-histogram painterly filter.
 * Within each neighborhood window of `radius`, picks the most frequent luminance bin and
 * outputs that bin's mean RGB color.
 */
export function oilPaintEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  levels: number,
): Uint8Array {
  const r = Math.max(1, Math.min(8, Math.round(radius)));
  const bins = Math.max(4, Math.min(32, Math.round(levels)));
  const out = new Uint8Array(pixels.length);
  const binIdx = new Uint8Array(width * height);
  const binScale = (bins - 1) / 255;

  for (let p = 0, i = 0; p < binIdx.length; p++, i += 4) {
    // Not on the exact half: the filter mask shader does this in single precision and must pick the same bin
    binIdx[p] = Math.min(bins - 1, Math.floor(luma(pixels[i], pixels[i + 1], pixels[i + 2]) * binScale + 0.501));
  }

  const count = new Int32Array(bins);
  const sumR = new Int32Array(bins);
  const sumG = new Int32Array(bins);
  const sumB = new Int32Array(bins);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      const centerIdx = (y * width + x) * 4;
      const a = pixels[centerIdx + 3];
      if (!a) continue;

      count.fill(0);
      sumR.fill(0);
      sumG.fill(0);
      sumB.fill(0);

      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      let maxCount = 0;
      let maxBin = 0;

      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          const pi = (row + nx) * 4;
          if (pixels[pi + 3] < 8) continue;
          const b = binIdx[row + nx];
          const c = ++count[b];
          sumR[b] += pixels[pi];
          sumG[b] += pixels[pi + 1];
          sumB[b] += pixels[pi + 2];
          if (c > maxCount) {
            maxCount = c;
            maxBin = b;
          }
        }
      }

      if (maxCount > 0) {
        out[centerIdx] = clampByte(sumR[maxBin] / maxCount);
        out[centerIdx + 1] = clampByte(sumG[maxBin] / maxCount);
        out[centerIdx + 2] = clampByte(sumB[maxBin] / maxCount);
        out[centerIdx + 3] = a;
      } else {
        out[centerIdx] = pixels[centerIdx];
        out[centerIdx + 1] = pixels[centerIdx + 1];
        out[centerIdx + 2] = pixels[centerIdx + 2];
        out[centerIdx + 3] = a;
      }
    }
  }
  return out;
}

/**
 * Propagate Colors (M6.1):
 * Outwardly extends opaque edge colors into transparent / low-alpha fringes over `radius` passes,
 * eliminating anti-aliased white halos around flat fills and MIP bleeding in game textures.
 */
export function propagateColorsEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius = 4,
  preserveAlpha = false,
  alphaThreshold = 16,
): Uint8Array {
  const total = width * height;
  const out = new Uint8Array(pixels);
  if (total === 0 || pixels.length < total * 4) return out;
  const passes = Math.max(1, Math.min(32, Math.round(radius)));
  const thresh = Math.max(1, Math.min(254, Math.round(alphaThreshold)));

  // Working straight RGBA buffer + filled flag
  const cur = new Uint8Array(pixels);
  const next = new Uint8Array(pixels);
  const filled = new Uint8Array(total);
  const nextFilled = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (cur[i * 4 + 3] >= thresh) {
      filled[i] = 1;
      nextFilled[i] = 1;
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    next.set(cur);
    nextFilled.set(filled);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (filled[idx]) continue;
        let sr = 0, sg = 0, sb = 0, sa = 0, wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          const nRow = ny * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const ni = nRow + nx;
            if (!filled[ni]) continue;
            const wt = dx === 0 || dy === 0 ? 1.0 : 0.707;
            const np = ni * 4;
            sr += cur[np] * wt;
            sg += cur[np + 1] * wt;
            sb += cur[np + 2] * wt;
            sa += cur[np + 3] * wt;
            wSum += wt;
          }
        }
        if (wSum > 0) {
          const p = idx * 4;
          next[p] = clampByte(sr / wSum);
          next[p + 1] = clampByte(sg / wSum);
          next[p + 2] = clampByte(sb / wSum);
          next[p + 3] = preserveAlpha ? pixels[p + 3] : clampByte(Math.max(pixels[p + 3], sa / wSum));
          nextFilled[idx] = 1;
          changed = true;
        }
      }
    }
    cur.set(next);
    filled.set(nextFilled);
    if (!changed) break;
  }

  out.set(cur);
  return out;
}

/**
 * Reset Transparent Pixels (M6.1):
 * Zeroes hidden RGB noise on fully transparent (or near-zero alpha) pixels so scaling,
 * blurs, and texture exports never suffer dark/dirty edge bleeding.
 */
export function resetTransparentEffect(
  pixels: Uint8Array | Uint8ClampedArray,
  alphaThreshold = 0,
): Uint8Array {
  const out = new Uint8Array(pixels);
  const thresh = Math.max(0, Math.min(32, Math.round(alphaThreshold)));
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] <= thresh) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    }
  }
  return out;
}
