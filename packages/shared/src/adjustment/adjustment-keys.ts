import { evaluateEasing, type KeyframeEasing } from '../animation/keyframes';
import {
  normalizeAdjustment,
  type AdjustmentCurvePoint, type ColorBalanceToneParams, type GradientMapStop, type LayerAdjustment, type LevelsChannelParams,
} from './adjustment-layer';

/**
 * 關鍵影格調整圖層: an adjustment layer's parameters keyed on the timeline. The layer's own
 * `adjustment` stays and always holds the value at `adjustmentKeysFrame`, so older versions show
 * that frame and an edit made there can be told apart.
 */
export interface AdjustmentKey {
  frame: number;
  adjustment: LayerAdjustment;
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
}

export const ADJUSTMENT_KEY_MAX = 240;
const EASINGS: readonly KeyframeEasing[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step', 'cubicBezier'];
const MAX_FRAME = 100_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function normalizeAdjustmentKeys(raw: unknown): AdjustmentKey[] {
  if (!Array.isArray(raw)) return [];
  const byFrame = new Map<number, AdjustmentKey>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const frame = Math.round(Number(entry.frame));
    if (!Number.isFinite(frame) || frame < 0 || frame > MAX_FRAME) continue;
    const adjustment = normalizeAdjustment(entry.adjustment);
    if (!adjustment) continue;
    const easing = EASINGS.includes(entry.easing as KeyframeEasing) ? entry.easing as KeyframeEasing : 'linear';
    const key: AdjustmentKey = { frame, adjustment, easing };
    if (easing === 'cubicBezier' && Array.isArray(entry.bezier) && entry.bezier.length === 4 && entry.bezier.every((n) => Number.isFinite(Number(n)))) {
      const [x1, y1, x2, y2] = entry.bezier.map(Number);
      key.bezier = [Math.max(0, Math.min(1, x1)), y1, Math.max(0, Math.min(1, x2)), y2];
    }
    byFrame.set(frame, key);
  }
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame).slice(0, ADJUSTMENT_KEY_MAX);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpHue(a: number, b: number, t: number, colorize: boolean): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  let h = a + diff * t;
  if (colorize) h = ((h % 360) + 360) % 360;
  else if (h > 180) h -= 360;
  else if (h < -180) h += 360;
  return h;
}

function lerpLevels(a: LevelsChannelParams, b: LevelsChannelParams, t: number): LevelsChannelParams {
  return {
    inBlack: lerp(a.inBlack, b.inBlack, t), inWhite: lerp(a.inWhite, b.inWhite, t), gamma: lerp(a.gamma, b.gamma, t),
    outBlack: lerp(a.outBlack, b.outBlack, t), outWhite: lerp(a.outWhite, b.outWhite, t),
  };
}

function lerpTone(a: ColorBalanceToneParams, b: ColorBalanceToneParams, t: number): ColorBalanceToneParams {
  return {
    cyanRed: lerp(a.cyanRed, b.cyanRed, t), magentaGreen: lerp(a.magentaGreen, b.magentaGreen, t),
    yellowBlue: lerp(a.yellowBlue, b.yellowBlue, t),
  };
}

/** Same number of points: each one moves; otherwise the earlier curve holds until the next key */
function lerpCurve(a: AdjustmentCurvePoint[], b: AdjustmentCurvePoint[], t: number): AdjustmentCurvePoint[] {
  if (a.length !== b.length) return a;
  return a.map((p, i) => ({ x: Math.round(lerp(p.x, b[i].x, t)), y: Math.round(lerp(p.y, b[i].y, t)) }));
}

function parseHex(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerpColor(a: string, b: string, t: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return `#${ca.map((v, i) => Math.round(lerp(v, cb[i], t)).toString(16).padStart(2, '0')).join('')}`;
}

function lerpStops(a: GradientMapStop[], b: GradientMapStop[], t: number): GradientMapStop[] {
  if (a.length !== b.length) return a;
  return a.map((s, i) => ({ offset: lerp(s.offset, b[i].offset, t), color: lerpColor(s.color, b[i].color, t) }));
}

/** `t` is already eased. Switches (colorize, reverse, preserve luminosity) keep the earlier key's value */
export function lerpAdjustment(a: LayerAdjustment, b: LayerAdjustment, t: number): LayerAdjustment {
  if (t <= 0 || a.kind !== b.kind) return a;
  if (t >= 1) return b;
  let out: LayerAdjustment;
  switch (a.kind) {
    case 'hsl': {
      const p = a.params;
      const q = (b as typeof a).params;
      const colorize = p.colorize;
      const sameMode = q.colorize === colorize;
      out = { kind: 'hsl', params: {
        hue: sameMode ? lerpHue(p.hue, q.hue, t, colorize) : p.hue,
        saturation: sameMode ? lerp(p.saturation, q.saturation, t) : p.saturation,
        lightness: lerp(p.lightness, q.lightness, t),
        colorize,
      } };
      break;
    }
    case 'brightness_contrast': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: { brightness: lerp(a.params.brightness, q.brightness, t), contrast: lerp(a.params.contrast, q.contrast, t) } };
      break;
    }
    case 'color_balance': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: {
        shadows: lerpTone(a.params.shadows, q.shadows, t), midtones: lerpTone(a.params.midtones, q.midtones, t),
        highlights: lerpTone(a.params.highlights, q.highlights, t), preserveLuminosity: a.params.preserveLuminosity,
      } };
      break;
    }
    case 'levels': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: {
        master: lerpLevels(a.params.master, q.master, t), red: lerpLevels(a.params.red, q.red, t),
        green: lerpLevels(a.params.green, q.green, t), blue: lerpLevels(a.params.blue, q.blue, t),
      } };
      break;
    }
    case 'curves': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: {
        master: lerpCurve(a.params.master, q.master, t), red: lerpCurve(a.params.red, q.red, t),
        green: lerpCurve(a.params.green, q.green, t), blue: lerpCurve(a.params.blue, q.blue, t),
      } };
      break;
    }
    case 'gradient_map': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: { stops: lerpStops(a.params.stops, q.stops, t), reverse: a.params.reverse } };
      break;
    }
    case 'lut': {
      const q = (b as typeof a).params;
      out = { kind: a.kind, params: { ...a.params, strength: lerp(a.params.strength, q.strength, t) } };
      break;
    }
  }
  return normalizeAdjustment(out) ?? a;
}

/** The adjustment at `frame` (null when there are no keys) */
export function evaluateAdjustmentKeys(keys: readonly AdjustmentKey[] | null | undefined, frame: number): LayerAdjustment | null {
  if (!keys?.length) return null;
  const first = keys[0];
  if (keys.length === 1 || frame <= first.frame) return first.adjustment;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last.adjustment;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (frame < k0.frame || frame > k1.frame) continue;
    if (frame === k0.frame) return k0.adjustment;
    if (frame === k1.frame) return k1.adjustment;
    const raw = (frame - k0.frame) / Math.max(1e-6, k1.frame - k0.frame);
    return lerpAdjustment(k0.adjustment, k1.adjustment, evaluateEasing(raw, k0.easing, k0.bezier));
  }
  return last.adjustment;
}

export function upsertAdjustmentKey(
  keys: readonly AdjustmentKey[], frame: number, adjustment: LayerAdjustment,
  easing?: KeyframeEasing, bezier?: [number, number, number, number],
): AdjustmentKey[] {
  const f = Math.max(0, Math.round(frame));
  const existing = keys.find((k) => k.frame === f);
  const nextEasing = easing ?? existing?.easing ?? 'easeInOut';
  const next: AdjustmentKey = { frame: f, adjustment, easing: nextEasing };
  const curve = bezier ?? existing?.bezier;
  if (nextEasing === 'cubicBezier' && curve) next.bezier = curve;
  return [...keys.filter((k) => k.frame !== f), next].sort((a, b) => a.frame - b.frame);
}

export function removeAdjustmentKey(keys: readonly AdjustmentKey[], frame: number): AdjustmentKey[] {
  return keys.filter((k) => k.frame !== frame);
}

/** Drag: the key lands on `to` (replacing a key already there) */
export function moveAdjustmentKey(keys: readonly AdjustmentKey[], from: number, to: number): AdjustmentKey[] {
  const key = keys.find((k) => k.frame === from);
  const target = Math.max(0, Math.round(to));
  if (!key || from === target) return [...keys];
  return [...keys.filter((k) => k.frame !== from && k.frame !== target), { ...key, frame: target }].sort((a, b) => a.frame - b.frame);
}

type KeyedMeta = { adjustment?: LayerAdjustment; adjustmentKeys?: AdjustmentKey[]; adjustmentKeysFrame?: number } | null | undefined;

/**
 * New meta after the keys changed: `adjustment` mirrors the value at `frame` (what older versions
 * show) and no keys left means back to a plain adjustment.
 */
export function metaWithAdjustmentKeys<M extends Record<string, unknown>>(meta: M | null | undefined, keys: readonly AdjustmentKey[], frame: number): M {
  const { adjustmentKeys: _k, adjustmentKeysFrame: _f, ...rest } = (meta ?? {}) as M & { adjustmentKeys?: unknown; adjustmentKeysFrame?: unknown };
  if (!keys.length) return rest as unknown as M;
  const f = Math.max(0, Math.round(frame));
  return { ...rest, adjustment: evaluateAdjustmentKeys(keys, f), adjustmentKeys: [...keys], adjustmentKeysFrame: f } as unknown as M;
}

/**
 * True when an older version changed the layer's `adjustment` while keys were set: it no longer
 * matches the keys' value at the frame it was written for.
 */
export function adjustmentKeysOutOfSync(meta: KeyedMeta): boolean {
  const keys = meta?.adjustmentKeys;
  if (!keys?.length) return false;
  const frame = Number.isFinite(meta?.adjustmentKeysFrame) ? Number(meta!.adjustmentKeysFrame) : keys[0].frame;
  const expected = evaluateAdjustmentKeys(keys, frame);
  return JSON.stringify(normalizeAdjustment(meta?.adjustment)) !== JSON.stringify(expected);
}
