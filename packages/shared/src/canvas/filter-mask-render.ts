/**
 * What a layer's filter masks look like, computed on the CPU. This is the reference the canvas
 * shader (client: engine/layerManager/filterMaskFilters.ts) follows step by step, and what baking,
 * the mask window's preview and every export use, so the four never drift apart.
 *
 * Pixels are premultiplied RGBA. Lengths (radius, shift) are canvas pixels.
 */
import { applyGaussianBlur } from '../filters/pixel-filters';
import { heightToNormalEffect, oilPaintEffect } from '../filters/advanced-effects';
import { defaultFilterMaskParams, filterMaskParam, type FilterMaskKind, type LayerFilterMask } from './filter-mask';

/** A painted strength mask, stretched over the whole canvas (255 = full effect) */
export interface FilterMaskImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The part of the canvas a buffer covers, when it is not all of it */
export interface FilterMaskRegion {
  x: number;
  y: number;
  documentWidth: number;
  documentHeight: number;
}

export interface FilterMaskRenderOptions {
  images?: ReadonlyMap<string, FilterMaskImage>;
  region?: FilterMaskRegion;
  /** A faster blur with the same result as applyGaussianBlur; null = use the CPU one */
  blur?: (pixels: Uint8Array, width: number, height: number, radius: number) => Uint8Array | null;
  /** Called after each mask with the share done (0..1); return false to stop */
  onProgress?: (done: number) => boolean | void;
}

export const isActiveFilterMask = (mask: LayerFilterMask | null | undefined): boolean =>
  Boolean(mask && mask.enabled && (mask.opacity ?? 1) > 0.001);

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const wholeRadius = (v: number, max: number) => Math.max(1, Math.min(max, Math.round(v)));

/** The blur radius a mask uses, in whole canvas pixels (0 = it does not blur) */
export function filterMaskBlurRadius(mask: Pick<LayerFilterMask, 'kind' | 'params'>): number {
  switch (mask.kind) {
    case 'gaussian':
    case 'bloom':
    case 'glow':
      return wholeRadius(filterMaskParam(mask, 'radius'), 32);
    default:
      return 0;
  }
}

/** The whole-pixel offset of the red samples (blue goes the other way) */
export function filterMaskShift(mask: Pick<LayerFilterMask, 'kind' | 'params'>): [number, number] {
  if (mask.kind !== 'chromatic') return [0, 0];
  const x = filterMaskParam(mask, 'shiftX');
  const y = filterMaskParam(mask, 'shiftY');
  const angle = filterMaskParam(mask, 'angle') * Math.PI / 180;
  return [Math.round(x * Math.cos(angle) - y * Math.sin(angle)) || 0, Math.round(x * Math.sin(angle) + y * Math.cos(angle)) || 0];
}

/** How far, in canvas pixels, a mask can carry colour (for padding and for cut-out regions) */
export function filterMaskReach(mask: Pick<LayerFilterMask, 'kind' | 'params'>): number {
  if (mask.kind === 'chromatic') return Math.max(...filterMaskShift(mask).map(Math.abs));
  if (mask.kind === 'heightToNormal') return 1 + Math.min(2, Math.max(0, Math.round(filterMaskParam(mask, 'normalSmoothing'))));
  if (mask.kind === 'oilPaint') return wholeRadius(filterMaskParam(mask, 'radius'), 8);
  if (mask.kind === 'propagateColors') return wholeRadius(filterMaskParam(mask, 'radius'), 32);
  return filterMaskBlurRadius(mask);
}

/** The same look on a picture drawn `scale` times as big (thumbnails, reduced replays) */
export function scaleFilterMasks(masks: readonly LayerFilterMask[], scale: number): LayerFilterMask[] {
  const lengths = ['radius', 'shiftX', 'shiftY'];
  return masks.map((mask) => ({
    ...mask,
    params: Object.fromEntries(Object.entries({ ...defaultFilterMaskParams(mask.kind), ...mask.params })
      .map(([key, value]) => [key, typeof value === 'number' && lengths.includes(key) ? value * scale : value])),
  }));
}

/** The reach of a whole stack */
export const filterMasksReach = (masks: readonly LayerFilterMask[] | null | undefined): number =>
  (masks ?? []).reduce((sum, mask) => sum + (isActiveFilterMask(mask) ? filterMaskReach(mask) : 0), 0);

type Pixel = [number, number, number];

function rgbToHsl(r: number, g: number, b: number): Pixel {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = 0.5 * (max + min), d = max - min;
  if (d < 0.00001) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? (((g - b) / d) % 6 + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h / 6) % 1, clamp01(s), l];
}

function hueChannel(p: number, q: number, t: number) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): Pixel {
  if (s < 0.00001) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueChannel(p, q, h + 1 / 3), hueChannel(p, q, h), hueChannel(p, q, h - 1 / 3)];
}

/** Kinds that only change a pixel's own colour: straight colour 0..1 in, the same out */
function pointFunction(mask: LayerFilterMask): ((r: number, g: number, b: number) => Pixel) | null {
  const n = (key: string) => filterMaskParam(mask, key);
  switch (mask.kind) {
    case 'colorAdjust': {
      const hue = n('hue') / 360, sat = 1 + n('saturation') / 100, light = n('lightness') / 100;
      const bright = n('brightness') / 100, contrast = 1 + n('contrast') / 100;
      const tone = (v: number) => clamp01((clamp01(v + bright) - 0.5) * contrast + 0.5);
      return (r, g, b) => {
        const [h, s, l] = rgbToHsl(r, g, b);
        const out = hslToRgb((((h + hue) % 1) + 1) % 1, clamp01(s * sat), clamp01(l + light));
        return [tone(out[0]), tone(out[1]), tone(out[2])];
      };
    }
    case 'levels': {
      const lo = n('inBlack') / 255, span = Math.max(0.004, (n('inWhite') - n('inBlack')) / 255);
      const power = 1 / Math.max(0.1, n('gamma'));
      const outLo = n('outBlack') / 255, outHi = n('outWhite') / 255;
      const map = (v: number) => clamp01(outLo + (outHi - outLo) * Math.pow(clamp01((v - lo) / span), power));
      return (r, g, b) => [map(r), map(g), map(b)];
    }
    case 'grayscale':
      return (r, g, b) => {
        const v = 0.299 * r + 0.587 * g + 0.114 * b;
        return [v, v, v];
      };
    case 'invert':
      return (r, g, b) => [1 - r, 1 - g, 1 - b];
    default:
      return null;
  }
}

/**
 * One pass of colour spreading: every pixel below the threshold with a neighbour above it takes the
 * neighbours' average. Works on premultiplied colour, so faint neighbours count for little.
 */
function spreadPass(src: Uint8Array, width: number, height: number, threshold: number): Uint8Array | null {
  let out: Uint8Array | null = null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (src[at + 3] >= threshold) continue;
      let r = 0, g = 0, b = 0, a = 0, sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((!dx && !dy) || nx < 0 || nx >= width) continue;
          const p = (ny * width + nx) * 4;
          if (src[p + 3] < threshold) continue;
          const w = dx && dy ? 0.707 : 1;
          r += src[p] * w; g += src[p + 1] * w; b += src[p + 2] * w; a += src[p + 3] * w;
          sum += w;
        }
      }
      if (!sum) continue;
      out ??= new Uint8Array(src);
      out[at] = Math.round(r / sum); out[at + 1] = Math.round(g / sum);
      out[at + 2] = Math.round(b / sum); out[at + 3] = Math.round(a / sum);
    }
  }
  return out;
}

const smoothstep = (lo: number, hi: number, v: number) => {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

/** Oil paint compares colours, so it runs on straight colour and is premultiplied again */
function oilPaint(src: Uint8Array, width: number, height: number, mask: LayerFilterMask): Uint8Array {
  const straight = new Uint8Array(src);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (!a || a === 255) continue;
    for (let c = 0; c < 3; c++) straight[i + c] = Math.min(255, Math.round(src[i + c] * 255 / a));
  }
  const out = oilPaintEffect(straight, width, height, filterMaskParam(mask, 'radius'), filterMaskParam(mask, 'levels'));
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3];
    if (a !== 255) for (let c = 0; c < 3; c++) out[i + c] = Math.round(out[i + c] * a / 255);
  }
  return out;
}

/** Strength of the painted mask per pixel (0..1), stretched over the canvas like a texture; null = everywhere */
function strengthReader(image: FilterMaskImage | undefined, width: number, height: number, region?: FilterMaskRegion) {
  if (!image || image.width < 1 || image.height < 1 || image.data.length < image.width * image.height) return null;
  const { width: mw, height: mh, data } = image;
  const docW = region?.documentWidth ?? width, docH = region?.documentHeight ?? height;
  const axis = (count: number, offset: number, doc: number, size: number) => {
    const low = new Int32Array(count), high = new Int32Array(count), part = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const at = clamp01((i + offset + 0.5) / doc) * size - 0.5;
      const base = Math.floor(at);
      low[i] = Math.max(0, Math.min(size - 1, base));
      high[i] = Math.max(0, Math.min(size - 1, base + 1));
      part[i] = at - base;
    }
    return { low, high, part };
  };
  const xs = axis(width, region?.x ?? 0, docW, mw), ys = axis(height, region?.y ?? 0, docH, mh);
  return (x: number, y: number) => {
    const top = ys.low[y] * mw, bottom = ys.high[y] * mw, fx = xs.part[x], fy = ys.part[y];
    const a = data[top + xs.low[x]] * (1 - fx) + data[top + xs.high[x]] * fx;
    const b = data[bottom + xs.low[x]] * (1 - fx) + data[bottom + xs.high[x]] * fx;
    return (a * (1 - fy) + b * fy) / 255;
  };
}

/** Only touches the straight RGBA buffer owned by the editor preview. */
export function showFilterMaskCoverage(
  rgba: Uint8Array, width: number, height: number, image: FilterMaskImage | undefined,
  inverted: boolean, mode: 'overlay' | 'gray', opacity: number, hatch: boolean, region?: FilterMaskRegion,
) {
  const read = strengthReader(image,width,height,region);
  for (let y=0, i=0; y<height; y++) for (let x=0; x<width; x++,i+=4) {
    const value = read ? read(x,y) : 1;
    const apply = inverted ? 1-value : value;
    if (mode === 'gray') {
      rgba[i] = rgba[i+1] = rgba[i+2] = Math.round(255*apply);
      rgba[i+3] = 255;
      continue;
    }
    const cover = (1-apply)*clamp01(opacity);
    if (!cover) continue;
    const under = rgba[i+3]/255*(1-cover), a = cover+under;
    const stripe = hatch && ((x+y)%9 < 2);
    rgba[i] = Math.round((rgba[i]*under + cover*(stripe ? 72 : 255))/a);
    rgba[i+1] = Math.round((rgba[i+1]*under + cover*(stripe ? 16 : 45))/a);
    rgba[i+2] = Math.round((rgba[i+2]*under + cover*(stripe ? 46 : 76))/a);
    rgba[i+3] = Math.round(255*a);
  }
}

function renderOne(src: Uint8Array, width: number, height: number, mask: LayerFilterMask, options: FilterMaskRenderOptions): Uint8Array {
  const kind: FilterMaskKind = mask.kind;
  const strength = strengthReader(options.images?.get(mask.id), width, height, options.region);
  const opacity = clamp01(mask.opacity ?? 1);
  const point = pointFunction(mask);
  const radius = filterMaskBlurRadius(mask);
  const blurred = radius
    ? options.blur?.(src, width, height, radius) ?? applyGaussianBlur({ pixels: src, width, height }, radius)
    : null;
  let whole: Uint8Array | null = kind === 'gaussian' ? blurred : kind === 'oilPaint' ? oilPaint(src, width, height, mask) : null;
  if (kind === 'heightToNormal') {
    whole = heightToNormalEffect(src, width, height, filterMaskParam(mask,'strength'), mask.params.invertY === true, {
      premultiplied: true, fromAlpha: mask.params.fromAlpha === true,
      reverseHeight: mask.params.reverseHeight === true, smoothing: filterMaskParam(mask,'normalSmoothing'),
    });
  }
  const spreadAlpha = kind !== 'propagateColors' || mask.params?.preserveAlpha !== true;
  if (kind === 'propagateColors') {
    const threshold = Math.max(1, Math.min(254, Math.round(filterMaskParam(mask, 'alphaThreshold'))));
    whole = src;
    for (let pass = filterMaskReach(mask); pass > 0; pass--) {
      const next = spreadPass(whole, width, height, threshold);
      if (!next) break;
      whole = next;
    }
  }
  const [shiftX, shiftY] = filterMaskShift(mask);
  const glowLow = Math.min(0.99, Math.max(0, filterMaskParam(mask, 'threshold') / 255)) * 0.85;
  const gain = filterMaskParam(mask, 'intensity') / 100;
  const warmth = kind === 'bloom' ? filterMaskParam(mask, 'warmth') : 0;
  const tint = [1 + warmth * 0.003, 1 + warmth * 0.001, Math.max(0.6, 1 - warmth * 0.003)];

  const out = new Uint8Array(src.length);
  const px = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let amount = strength ? strength(x, y) : 1;
      if (mask.inverted) amount = 1 - amount;
      amount = clamp01(amount * opacity);
      const a = src[i + 3];
      if (amount <= 0.0001) {
        out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = a;
        continue;
      }
      if (whole) {
        px[0] = whole[i]; px[1] = whole[i + 1]; px[2] = whole[i + 2]; px[3] = whole[i + 3];
        if (!spreadAlpha && px[3]) {
          const keep = a / px[3];
          px[0] *= keep; px[1] *= keep; px[2] *= keep; px[3] = a;
        }
      } else if (point) {
        if (!a) { px[0] = px[1] = px[2] = px[3] = 0; } else {
          const c = point(Math.min(1, src[i] / a), Math.min(1, src[i + 1] / a), Math.min(1, src[i + 2] / a));
          px[0] = c[0] * a; px[1] = c[1] * a; px[2] = c[2] * a; px[3] = a;
        }
      } else if (blurred) {
        const ba = blurred[i + 3];
        const lum = ba ? (0.2126 * blurred[i] + 0.7152 * blurred[i + 1] + 0.0722 * blurred[i + 2]) / ba : 0;
        const add = smoothstep(glowLow, 1, lum) * gain;
        const alpha = Math.min(255, Math.max(a, ba * add * 0.65));
        for (let c = 0; c < 3; c++) px[c] = Math.min(alpha, Math.max(0, src[i + c] + blurred[i + c] * add * tint[c]));
        px[3] = alpha;
      } else {
        const at = (dx: number, dy: number) =>
          (Math.max(0, Math.min(height - 1, y + dy)) * width + Math.max(0, Math.min(width - 1, x + dx))) * 4;
        const red = at(shiftX, shiftY), blue = at(-shiftX, -shiftY);
        px[0] = src[red]; px[1] = src[i + 1]; px[2] = src[blue + 2];
        px[3] = Math.max(a, src[red + 3], src[blue + 3]);
      }
      for (let c = 0; c < 4; c++) out[i + c] = Math.round(src[i + c] + (px[c] - src[i + c]) * amount);
    }
  }
  return out;
}

/** The layer's premultiplied pixels with its active filter masks applied in order (the input when none is active) */
export function renderFilterMasks(
  pixels: Uint8Array,
  width: number,
  height: number,
  masks: readonly LayerFilterMask[] | null | undefined,
  options: FilterMaskRenderOptions = {},
): Uint8Array {
  const active = (masks ?? []).filter(isActiveFilterMask);
  let current = pixels;
  if (width < 1 || height < 1) return current;
  for (const [index, mask] of active.entries()) {
    current = renderOne(current, width, height, mask, options);
    if (options.onProgress?.((index + 1) / active.length) === false) break;
  }
  return current;
}
