import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from '../utils/colorWheelMath';

/**
 * 筆刷隨機變化: one press nudges the current brush (size, tip angle, opacity, flow) and colour
 * (hue, saturation, brightness) by a random amount within the ranges below. Every press starts
 * from the same base, so pressing again tries another variation instead of drifting further,
 * and "revert" goes back to that base. The brush preset itself is never written.
 */

export interface BrushVariationAmounts {
  /** 0–1: 1 = up to half or double the size */
  size: number;
  /** 0–1: 1 = up to ±180° tip angle */
  angle: number;
  /** 0–1: ± share of full opacity */
  opacity: number;
  flow: number;
  /** 0–1: 1 = up to ±180° hue */
  hue: number;
  saturation: number;
  /** brightness (HSV value) */
  value: number;
}

export const BRUSH_VARIATION_KEYS = ['size', 'angle', 'opacity', 'flow', 'hue', 'saturation', 'value'] as const;
export type BrushVariationKey = typeof BRUSH_VARIATION_KEYS[number];

export const DEFAULT_BRUSH_VARIATION: BrushVariationAmounts = {
  size: 0.3,
  angle: 0.25,
  opacity: 0.15,
  flow: 0.15,
  hue: 0.04,
  saturation: 0.12,
  value: 0.12,
};

export const BRUSH_VARIATION_STORAGE_KEY = 'atelier_brush_variation_v1';

/** The brush fields a variation can change */
export interface VariedBrushFields {
  size: number;
  tipAngle?: number;
  opacity: number;
  flow: number;
  color: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : fallback);

export function normalizeBrushVariation(raw: unknown): BrushVariationAmounts {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<BrushVariationKey, unknown>>;
  const out = { ...DEFAULT_BRUSH_VARIATION };
  for (const key of BRUSH_VARIATION_KEYS) out[key] = clamp01(src[key], DEFAULT_BRUSH_VARIATION[key]);
  return out;
}

export function loadBrushVariation(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): BrushVariationAmounts {
  try {
    const raw = storage?.getItem(BRUSH_VARIATION_STORAGE_KEY);
    return normalizeBrushVariation(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_BRUSH_VARIATION };
  }
}

export function saveBrushVariation(amounts: BrushVariationAmounts, storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null) {
  try { storage?.setItem(BRUSH_VARIATION_STORAGE_KEY, JSON.stringify(normalizeBrushVariation(amounts))); } catch { /* storage full or blocked */ }
}

/** A random number in −1…1 */
const signed = (rand: () => number) => rand() * 2 - 1;

const wrapDegrees = (deg: number) => {
  const d = ((deg + 180) % 360 + 360) % 360 - 180;
  return Math.round(d);
};

/**
 * One random variation of `base`. Only fields whose amount is above zero change; the colour is
 * left alone when `keepColor` is set (transparent colour / eraser).
 */
export function varyBrushFields(
  base: VariedBrushFields,
  amounts: BrushVariationAmounts,
  options: { maxSize: number; keepColor?: boolean; rand?: () => number },
): VariedBrushFields {
  const rand = options.rand ?? Math.random;
  const next: VariedBrushFields = { ...base };
  if (amounts.size > 0) {
    const factor = 2 ** (signed(rand) * amounts.size);
    next.size = clamp(Math.round(base.size * factor), 1, Math.max(1, options.maxSize));
  }
  if (amounts.angle > 0) next.tipAngle = wrapDegrees((base.tipAngle ?? 0) + signed(rand) * amounts.angle * 180);
  if (amounts.opacity > 0) next.opacity = Math.round(clamp(base.opacity + signed(rand) * amounts.opacity, 0.01, 1) * 100) / 100;
  if (amounts.flow > 0) next.flow = Math.round(clamp(base.flow + signed(rand) * amounts.flow, 0.01, 1) * 100) / 100;
  if (!options.keepColor && (amounts.hue > 0 || amounts.saturation > 0 || amounts.value > 0)) {
    const [r, g, b] = hexToRgb(base.color);
    const [h, s, v] = rgbToHsv(r, g, b);
    const nh = amounts.hue > 0 ? h + signed(rand) * amounts.hue * 180 : h;
    const ns = amounts.saturation > 0 ? clamp(s + signed(rand) * amounts.saturation, 0, 1) : s;
    const nv = amounts.value > 0 ? clamp(v + signed(rand) * amounts.value, 0, 1) : v;
    next.color = rgbToHex(...hsvToRgb(nh, ns, nv));
  }
  return next;
}

export function pickVariedFields(p: VariedBrushFields): VariedBrushFields {
  return { size: p.size, tipAngle: p.tipAngle, opacity: p.opacity, flow: p.flow, color: p.color };
}

const sameFields = (a: VariedBrushFields, b: VariedBrushFields) =>
  a.size === b.size
  && (a.tipAngle ?? 0) === (b.tipAngle ?? 0)
  && a.opacity === b.opacity
  && a.flow === b.flow
  && a.color.toUpperCase() === b.color.toUpperCase();

/**
 * Remembers the base of a run of variations. If the brush was changed by hand since the last
 * variation (or another brush was picked), the next press starts a new run from the current brush.
 */
export class BrushVariationSession {
  private base: VariedBrushFields | null = null;
  private last: VariedBrushFields | null = null;

  vary(
    current: VariedBrushFields,
    amounts: BrushVariationAmounts,
    options: { maxSize: number; keepColor?: boolean; rand?: () => number },
  ): VariedBrushFields {
    const now = pickVariedFields(current);
    if (!this.base || !this.last || !sameFields(now, this.last)) this.base = now;
    const next = varyBrushFields(this.base, amounts, options);
    this.last = next;
    return next;
  }

  /** The base to go back to, or null when the brush is no longer the last variation */
  revert(current: VariedBrushFields): VariedBrushFields | null {
    if (!this.base || !this.last || !sameFields(pickVariedFields(current), this.last)) {
      this.base = null;
      this.last = null;
      return null;
    }
    const base = this.base;
    this.base = null;
    this.last = null;
    return base;
  }

  canRevert(current: VariedBrushFields): boolean {
    return Boolean(this.base && this.last && sameFields(pickVariedFields(current), this.last));
  }
}
