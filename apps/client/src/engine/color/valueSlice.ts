/**
 * Draws the slice of the 固定灰度取色板. Only the grey changes the picture, so where each pixel's hue and
 * deviation lie is worked out once per size and turn, and a grey is painted from tables.
 */
import { linearToSrgb } from './colorMath';
import { hexPointToHueDev, hdgToWorking, type GrayModel } from './constantGray';

const HUE_STEPS = 3600;
const OUTSIDE = 0xffff;
const TONE_STEPS = 16384;

export interface SliceGeometry {
  side: number;
  /** Hue in tenths of a degree, OUTSIDE past the hexagon */
  hue: Uint16Array;
  deviation: Float32Array;
}

/** `radius`: hexagon corner distance in pixels; `hueOffset`: degrees the colour ring is turned */
export function sliceGeometry(side: number, radius: number, hueOffset: number): SliceGeometry {
  const hue = new Uint16Array(side * side).fill(OUTSIDE);
  const deviation = new Float32Array(side * side);
  const c = side / 2;
  const rot = (-hueOffset * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  for (let y = 0, i = 0; y < side; y++) {
    for (let x = 0; x < side; x++, i++) {
      const sx = (x + 0.5 - c) / radius;
      const sy = (y + 0.5 - c) / radius;
      const hd = hexPointToHueDev(sx * cos - sy * sin, sx * sin + sy * cos);
      if (hd.deviation > 1) continue;
      hue[i] = Math.round(hd.hue * 10) % HUE_STEPS;
      deviation[i] = hd.deviation;
    }
  }
  return { side, hue, deviation };
}

let linearTones: Uint8Array | null = null;
let plainTones: Uint8Array | null = null;
/** Working space 0–1 (in TONE_STEPS steps) → 8-bit sRGB */
function toneTable(model: GrayModel): Uint8Array {
  const make = (tone: (u: number) => number) =>
    Uint8Array.from({ length: TONE_STEPS + 1 }, (_, i) => Math.round(Math.min(1, Math.max(0, tone(i / TONE_STEPS))) * 255));
  return model === 'luminance' ? (linearTones ??= make(linearToSrgb)) : (plainTones ??= make((u) => u));
}

/** Fills RGBA `out` (side × side) with the slice of `gray` (working space 0–1); outside stays transparent */
export function paintSlice({ hue, deviation }: SliceGeometry, gray: number, model: GrayModel, out: Uint8ClampedArray): void {
  const tone = toneTable(model);
  // A colour is grey + deviation · (the most this hue can have at this grey)
  const reach = new Float32Array(HUE_STEPS * 3);
  for (let h = 0; h < HUE_STEPS; h++) {
    const full = hdgToWorking({ gray, hue: h / 10, deviation: 1 }, model);
    for (let k = 0; k < 3; k++) reach[h * 3 + k] = (full[k] - gray) * TONE_STEPS;
  }
  const base = gray * TONE_STEPS + 0.5;
  for (let i = 0, o = 0; i < hue.length; i++, o += 4) {
    if (hue[i] === OUTSIDE) { out[o + 3] = 0; continue; }
    const at = hue[i] * 3;
    const d = deviation[i];
    out[o] = tone[(base + reach[at] * d) | 0];
    out[o + 1] = tone[(base + reach[at + 1] * d) | 0];
    out[o + 2] = tone[(base + reach[at + 2] * d) | 0];
    out[o + 3] = 255;
  }
}
