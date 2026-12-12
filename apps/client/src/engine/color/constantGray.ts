/**
 * 固定灰度取色 (constant-grey picking).
 *
 * Every colour with the same grey value (luma) lies on one flat slice through the RGB cube. The
 * slice is a hexagon at middle greys and shrinks to a triangle, then a point, toward black and
 * white. Picking inside one slice changes hue and colourfulness without touching the value
 * structure of a painting.
 *
 * The maths runs in a "working space":
 *   - 'luminance': linear-light sRGB with BT.709 weights (the CIE luminance Y, the same grey as the
 *     mirror view's grayscale check). Default.
 *   - 'rec601': the 8-bit sRGB numbers themselves with BT.601 weights (0.299 / 0.587 / 0.114).
 *
 * In the working space a colour is  grey·(1,1,1) + chroma·(P(hue) − luma(P)·(1,1,1)),  where P is the
 * fully saturated colour of that hue. Adding grey keeps the HSV hue, and chroma = max − min, so the
 * decomposition is exact. `deviation` is chroma divided by the most this hue can have at this grey.
 */
import { clampUnit, linearToSrgb, srgbToLinear } from './colorMath';

export type GrayModel = 'luminance' | 'rec601';
export const GRAY_MODELS: readonly GrayModel[] = ['luminance', 'rec601'];
export type Vec3 = [number, number, number];

export interface Hdg {
  /** Grey in the working space, 0–1 */
  gray: number;
  /** Degrees 0–359.99 (HSV hue in the working space) */
  hue: number;
  /** 0–1: share of the most colour this hue can have at this grey */
  deviation: number;
}

const WEIGHTS: Record<GrayModel, Vec3> = {
  luminance: [0.2126, 0.7152, 0.0722],
  rec601: [0.299, 0.587, 0.114],
};

const SQRT3 = Math.sqrt(3);
const EPS = 1e-9;
const wrapHue = (h: number) => ((h % 360) + 360) % 360;

export function grayWeights(model: GrayModel): Vec3 {
  return WEIGHTS[model] ?? WEIGHTS.luminance;
}

export function lumaOf(v: Vec3, model: GrayModel): number {
  const [wr, wg, wb] = grayWeights(model);
  return wr * v[0] + wg * v[1] + wb * v[2];
}

/** 8-bit sRGB → working space (0–1) */
export function toWorking(rgb: Vec3, model: GrayModel): Vec3 {
  const n = rgb.map((c) => clampUnit(c / 255)) as Vec3;
  return model === 'luminance' ? (n.map(srgbToLinear) as Vec3) : n;
}

/** Working space → 8-bit sRGB (clamped, rounded) */
export function fromWorking(v: Vec3, model: GrayModel): Vec3 {
  return v.map((c) => {
    const u = clampUnit(c);
    return Math.round((model === 'luminance' ? clampUnit(linearToSrgb(u)) : u) * 255);
  }) as Vec3;
}

/** The grey a painter sees (0–1, display encoded) for a working-space grey */
export function grayToDisplay(gray: number, model: GrayModel): number {
  return model === 'luminance' ? clampUnit(linearToSrgb(clampUnit(gray))) : clampUnit(gray);
}

export function grayFromDisplay(display: number, model: GrayModel): number {
  return model === 'luminance' ? srgbToLinear(clampUnit(display)) : clampUnit(display);
}

/** Fully saturated colour (HSV s = v = 1) of a hue, in the working space */
export function pureHue(hue: number): Vec3 {
  const hp = wrapHue(hue) / 60;
  const x = 1 - Math.abs((hp % 2) - 1);
  if (hp < 1) return [1, x, 0];
  if (hp < 2) return [x, 1, 0];
  if (hp < 3) return [0, 1, x];
  if (hp < 4) return [0, x, 1];
  if (hp < 5) return [x, 0, 1];
  return [1, 0, x];
}

/** Most chroma a hue can carry at a grey before a channel leaves 0–1 */
export function maxChroma(hue: number, gray: number, model: GrayModel): number {
  const p = pureHue(hue);
  const yp = lumaOf(p, model);
  const g = clampUnit(gray);
  let best = Infinity;
  for (const c of p) {
    const u = c - yp;
    if (u > EPS) best = Math.min(best, (1 - g) / u);
    else if (u < -EPS) best = Math.min(best, g / -u);
  }
  return Number.isFinite(best) ? Math.max(0, best) : 0;
}

/** Working-space colour → grey / hue / deviation. Greys keep `fallbackHue` (a slider stays put). */
export function workingToHdg(v: Vec3, model: GrayModel, fallbackHue = 0): Hdg {
  const max = Math.max(v[0], v[1], v[2]);
  const min = Math.min(v[0], v[1], v[2]);
  const chroma = max - min;
  const gray = clampUnit(lumaOf(v, model));
  if (chroma < 1e-6) return { gray, hue: wrapHue(fallbackHue), deviation: 0 };
  let hue: number;
  if (max === v[0]) hue = 60 * (((v[1] - v[2]) / chroma) % 6);
  else if (max === v[1]) hue = 60 * ((v[2] - v[0]) / chroma + 2);
  else hue = 60 * ((v[0] - v[1]) / chroma + 4);
  hue = wrapHue(hue);
  const limit = maxChroma(hue, gray, model);
  return { gray, hue, deviation: limit > EPS ? clampUnit(chroma / limit) : 0 };
}

export function hdgToWorking({ gray, hue, deviation }: Hdg, model: GrayModel): Vec3 {
  const g = clampUnit(gray);
  const p = pureHue(hue);
  const yp = lumaOf(p, model);
  const chroma = clampUnit(deviation) * maxChroma(hue, g, model);
  return p.map((c) => clampUnit(g + chroma * (c - yp))) as Vec3;
}

export function rgbToHdg(rgb: Vec3, model: GrayModel, fallbackHue = 0): Hdg {
  return workingToHdg(toWorking(rgb, model), model, fallbackHue);
}

export function hdgToRgb(hdg: Hdg, model: GrayModel): Vec3 {
  return fromWorking(hdgToWorking(hdg, model), model);
}

/**
 * Plane coordinates of the slice. x = R − (G+B)/2, y = (√3/2)(G − B): the grey axis drops out, pure
 * hues sit on the unit hexagon and atan2(y, x) is the hue (red 0°, yellow 60°…). On a y-down screen
 * that angle reads clockwise, the same way the colour ring turns.
 */
export function workingToPlane(v: Vec3): { x: number; y: number } {
  return { x: v[0] - (v[1] + v[2]) / 2, y: (SQRT3 / 2) * (v[1] - v[2]) };
}

/** The colour at plane point (x, y) on the slice of `gray`; `inside` is false past the cube */
export function planeToWorking(x: number, y: number, gray: number, model: GrayModel): { v: Vec3; inside: boolean } {
  const w: Vec3 = [(2 * x) / 3, -x / 3 + y / SQRT3, -x / 3 - y / SQRT3];
  const shift = clampUnit(gray) - lumaOf(w, model);
  const v: Vec3 = [w[0] + shift, w[1] + shift, w[2] + shift];
  const inside = v.every((c) => c >= -1e-6 && c <= 1 + 1e-6);
  return { v: v.map(clampUnit) as Vec3, inside };
}

/**
 * The colour on the slice nearest to plane point (x, y): outside the slice, walk back toward the
 * grey centre until it fits (keeps hue, keeps grey).
 */
export function clampPlaneToSlice(x: number, y: number, gray: number, model: GrayModel): Vec3 {
  const first = planeToWorking(x, y, gray, model);
  if (first.inside) return first.v;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (planeToWorking(x * mid, y * mid, gray, model).inside) lo = mid;
    else hi = mid;
  }
  return planeToWorking(x * lo, y * lo, gray, model).v;
}

/* ───────────────────────── harmonies at the same grey ───────────────────────── */

export const HARMONY_KINDS = ['complementary', 'splitComplementary', 'triad', 'analogous', 'tetrad'] as const;
export type HarmonyKind = (typeof HARMONY_KINDS)[number];

const HARMONY_OFFSETS: Record<HarmonyKind, readonly number[]> = {
  complementary: [0, 180],
  splitComplementary: [0, 150, 210],
  triad: [0, 120, 240],
  analogous: [-30, 0, 30],
  tetrad: [0, 90, 180, 270],
};

/** Colours of a harmony, each with the base colour's grey and deviation (so the values stay equal) */
export function harmonyColors(base: Hdg, kind: HarmonyKind, model: GrayModel): Vec3[] {
  return HARMONY_OFFSETS[kind].map((offset) => hdgToRgb({ ...base, hue: wrapHue(base.hue + offset) }, model));
}

/* ───────────────────────── picker hexagon ───────────────────────── */

/**
 * The picker shows each slice as the same regular hexagon: the angle is the hue and the distance
 * from the centre is the deviation (the hexagon's corners are the pure hues at deviation 100%).
 * Every point inside is a valid colour at this grey, so the shape never changes with grey.
 */
export function hueDevToHexPoint(hue: number, deviation: number): { x: number; y: number } {
  const p = workingToPlane(pureHue(hue));
  const d = Math.max(0, deviation);
  return { x: p.x * d, y: p.y * d };
}

/** Inverse of hueDevToHexPoint; deviation > 1 means outside the hexagon */
export function hexPointToHueDev(x: number, y: number, fallbackHue = 0): { hue: number; deviation: number } {
  // The zero-grey RGB offset with these plane coordinates: its HSV hue is the hue, its max − min the chroma
  const w: Vec3 = [(2 * x) / 3, -x / 3 + y / SQRT3, -x / 3 - y / SQRT3];
  const max = Math.max(w[0], w[1], w[2]);
  const min = Math.min(w[0], w[1], w[2]);
  const chroma = max - min;
  if (chroma < 1e-9) return { hue: wrapHue(fallbackHue), deviation: 0 };
  let hue: number;
  if (max === w[0]) hue = 60 * (((w[1] - w[2]) / chroma) % 6);
  else if (max === w[1]) hue = 60 * ((w[2] - w[0]) / chroma + 2);
  else hue = 60 * ((w[0] - w[1]) / chroma + 4);
  return { hue: wrapHue(hue), deviation: chroma };
}
