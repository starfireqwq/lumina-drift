import type { CompiledAdjustment } from '../adjustment/adjustment-layer';
import { evalCubeLut3D } from '../adjustment/cube-lut';
import { getLutData } from '../adjustment/lut-registry';
import type { ColorCurvesOptions, CurvePoint } from './pixel-filters';
import { hermiteAt, nodeCurveTangents } from './node-curve';

export interface FilterContext16 {
  pixels: Uint16Array;
  width: number;
  height: number;
  selectionMask?: Uint8Array | null;
}

const MAX = 65535;
const unit = (x: number) => Math.max(0, Math.min(1, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const lighten = (v: number, d: number) => d < 0 ? v * (1 + d) : v + (1 - v) * d;
type RGB = [number, number, number];
type Transform = (r: number, g: number, b: number, a: number) => RGB | [number, number, number, number];

// Unpremultiply once, then interpolate the selection in premultiplied space.
function transform({ pixels, selectionMask }: Pick<FilterContext16, 'pixels' | 'selectionMask'>, fn: Transform) {
  const out = new Uint16Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    if (!a) continue;
    const t = selectionMask ? selectionMask[i / 4] / 255 : 1;
    const c = fn(unit(pixels[i] / a), unit(pixels[i + 1] / a), unit(pixels[i + 2] / a), a / MAX);
    const alpha = c[3] === undefined ? a : unit(c[3]) * MAX;
    out[i + 3] = Math.round(mix(a, alpha, t));
    for (let k = 0; k < 3; k++) {
      out[i + k] = Math.min(out[i + 3], Math.round(mix(pixels[i + k], unit(c[k]!) * alpha, t)));
    }
  }
  return out;
}

export function applyGaussianBlur16({ pixels, width, height, selectionMask }: FilterContext16, radius: number): Uint16Array {
  const rad = Math.max(1, Math.min(32, Math.round(radius)));
  const sigma = Math.max(0.5, rad / 2.5);
  const weights = new Float64Array(rad + 1);
  let sum = 0;
  for (let k = 0; k <= rad; k++) {
    weights[k] = Math.exp(-k * k / (2 * sigma * sigma));
    sum += weights[k] * (k ? 2 : 1);
  }
  for (let k = 0; k <= rad; k++) weights[k] /= sum;
  const tmp = new Float32Array(pixels.length);
  const out = new Uint16Array(pixels.length);
  for (const vertical of [false, true]) {
    const src = vertical ? tmp : pixels;
    const step = vertical ? width * 4 : 4;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const left = vertical ? y : x;
      const right = (vertical ? height : width) - left - 1;
      const t = selectionMask ? selectionMask[i / 4] / 255 : 1;
      for (let ch = 3; ch >= 0; ch--) {
        const j = i + ch;
        let v = src[j] * weights[0];
        for (let k = 1; k <= rad; k++) {
          v += (src[j - Math.min(k, left) * step] + src[j + Math.min(k, right) * step]) * weights[k];
        }
        if (vertical) out[j] = Math.min(ch === 3 ? MAX : out[i + 3], Math.round(mix(pixels[j], v, t)));
        else tmp[j] = v;
      }
    }
  }
  return out;
}

function sample(lut: Uint8Array, v: number, stride = 1, channel = 0) {
  const p = unit(v) * 255;
  const i = Math.floor(p);
  return mix(lut[i * stride + channel], lut[Math.min(255, i + 1) * stride + channel], p - i) / 255;
}

function curve(points?: CurvePoint[], lut?: Uint8Array) {
  if (lut) return (v: number) => sample(lut, v);
  if (!points?.length) return (v: number) => v;
  const nodes = [...points].sort((a, b) => a.x - b.x);
  const sx = nodes.some(p => p.x > 1) ? 255 : 1;
  const sy = nodes.some(p => p.y > 1) ? 255 : 1;
  const x = nodes.map(p => p.x / sx), y = nodes.map(p => p.y / sy);
  if (nodes.length === 1) return () => unit(y[0]);
  const { mIn, mOut } = nodeCurveTangents(x, y, nodes.map(p => !!p.corner));
  return (v: number) => {
    if (v <= x[0]) return unit(y[0]);
    if (v >= x[x.length - 1]) return unit(y[y.length - 1]);
    let i = 0;
    while (v > x[i + 1]) i++;
    return unit(hermiteAt(x, y, mOut, mIn, i, v));
  };
}

export function applyColorCurves16(ctx: FilterContext16, options: ColorCurvesOptions & {
  alphaCurve?: CurvePoint[]; lutAlpha?: Uint8Array;
}): Uint16Array {
  const master = curve(options.masterCurve, options.lutMaster);
  const red = curve(options.redCurve, options.lutRed);
  const green = curve(options.greenCurve, options.lutGreen);
  const blue = curve(options.blueCurve, options.lutBlue);
  const alpha = curve(options.alphaCurve, options.lutAlpha);
  return transform(ctx, (r, g, b, a) => [master(red(r)), master(green(g)), master(blue(b)), alpha(a)]);
}

export function applyLevels16(ctx: FilterContext16, params: {
  inBlack?: number; inWhite?: number; gamma?: number; outBlack?: number; outWhite?: number;
}): Uint16Array {
  const { inBlack = 0, inWhite, gamma = 1, outBlack = 0, outWhite } = params;
  const input = Math.max(inBlack, inWhite ?? 0) > 1 ? 255 : 1;
  const output = Math.max(outBlack, outWhite ?? 0) > 1 ? 255 : 1;
  const span = Math.max(1 / MAX, (inWhite ?? input) - inBlack);
  const map = (v: number) => mix(outBlack, outWhite ?? output,
    unit((v * input - inBlack) / span) ** (1 / Math.max(0.001, gamma))) / output;
  return transform(ctx, (r, g, b) => [map(r), map(g), map(b)]);
}

export function applyBrightnessContrast16(ctx: FilterContext16, brightness: number, contrast: number): Uint16Array {
  const slope = Math.tan((contrast / 200 + 1) * Math.PI / 4);
  const map = (v: number) => (lighten(v, brightness / 300) - 0.5) * slope + 0.5;
  return transform(ctx, (r, g, b) => [map(r), map(g), map(b)]);
}

const luma = (r: number, g: number, b: number) => (299 * r + 587 * g + 114 * b) / 1000;

function hue(r: number, g: number, b: number, hi: number, delta: number) {
  if (!delta) return 0;
  return (hi === r ? (g - b) / delta : hi === g ? 2 + (b - r) / delta : 4 + (r - g) / delta) / 6;
}

function fromChroma(h: number, chroma: number, low: number): RGB {
  const sector = (h - Math.floor(h)) * 6;
  const high = low + chroma;
  const mid = low + chroma * (1 - Math.abs(sector % 2 - 1));
  if (sector < 1) return [high, mid, low];
  if (sector < 2) return [mid, high, low];
  if (sector < 3) return [low, high, mid];
  if (sector < 4) return [low, mid, high];
  if (sector < 5) return [mid, low, high];
  return [high, low, mid];
}

function hsl(r: number, g: number, b: number, shift: number, sat: number, light: number,
  colorize: boolean, preserveL?: number): RGB {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  const l = (hi + lo) / 2;
  const s = hi === lo ? 0 : (hi - lo) / (1 - Math.abs(2 * l - 1));
  const next = preserveL ?? lighten(colorize ? luma(r, g, b) : l, light);
  const chroma = (1 - Math.abs(2 * next - 1)) * unit(colorize ? sat : s * (1 + sat));
  return fromChroma(colorize ? shift : hue(r, g, b, hi, hi - lo) + shift, chroma, next - chroma / 2);
}

/** Normalized deltas. The raster tool additionally needs its legacy HSV value and invert controls. */
export function applyHsvAdjust16(ctx: FilterContext16, hueShiftDeg: number, saturationDelta: number,
  lightnessDelta: number, colorize = false, raster?: { invert: boolean }): Uint16Array {
  const shift = hueShiftDeg / 360;
  if (!raster) return transform(ctx, (r, g, b) => hsl(r, g, b, shift, saturationDelta, lightnessDelta, colorize));
  return transform(ctx, (r, g, b) => {
    const hi = Math.max(r, g, b), d = hi - Math.min(r, g, b);
    const v = unit(hi + lightnessDelta);
    const c = v * unit(hi ? d / hi * (1 + saturationDelta) : 0);
    const rgb = fromChroma(hue(r, g, b, hi, d) + shift, c, v - c);
    return raster.invert ? [1 - rgb[0], 1 - rgb[1], 1 - rgb[2]] : rgb;
  });
}

export function applyCompiledAdjustment16(pixels: Uint16Array, compiled: CompiledAdjustment,
  selectionMask?: Uint8Array | null): Uint16Array {
  const { program, lut, cb, lut3d } = compiled;
  const ctx = { pixels, selectionMask };
  const cube = lut3d && getLutData(lut3d.hash);
  return transform(ctx, (r, g, b) => {
    if (compiled.identity) return [r, g, b];
    switch (program) {
      case 0: return [sample(lut, r, 4), sample(lut, g, 4, 1), sample(lut, b, 4, 2)];
      case 1: {
        const l = (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
        const shadows = unit((0.333 - l) / 0.25 + 0.5) * 0.7;
        const mids = unit((l - 0.333) / 0.25 + 0.5) * unit((1 - l - 0.333) / 0.25 + 0.5) * 0.7;
        const highlights = unit((l + 0.333 - 1) / 0.25 + 0.5) * 0.7;
        const rgb: RGB = [r, g, b];
        for (let i = 0; i < 3; i++) {
          rgb[i] = unit(rgb[i] + cb.shadows[i] * shadows + cb.midtones[i] * mids + cb.highlights[i] * highlights);
        }
        return cb.preserve ? hsl(...rgb, 0, 0, 0, false, l) : rgb;
      }
      case 2: {
        const [shift, sat, light, colorize] = compiled.hsl;
        return hsl(r, g, b, shift, sat, light, !!colorize);
      }
      case 3: {
        const v = luma(r, g, b);
        return [sample(lut, v, 4), sample(lut, v, 4, 1), sample(lut, v, 4, 2)];
      }
      case 4: {
        if (!cube || !lut3d) return [r, g, b];
        const mapped = evalCubeLut3D(cube, r, g, b);
        const s = lut3d.strength;
        return [mix(r, mapped[0], s), mix(g, mapped[1], s), mix(b, mapped[2], s)];
      }
    }
  });
}
