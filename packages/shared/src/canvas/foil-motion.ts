import { evaluateEasing, type KeyframeEasing } from '../animation/keyframes';
import { turnedFoilLight, type LayerFoilEffect } from './foil';

/** Pictures a second on offer; a GIF stops at 30, see `foilGifStep` */
export const FOIL_MOTION_RATES = [24, 30, 60] as const;
export const FOIL_MOTION_MAX_KEYS = 60;
export const FOIL_MOTION_SECONDS = { min: 0.5, max: 30 } as const;

/** The card leaning `x` to the right and `y` up, -1 to 1, on one frame; the easing leads to the next key */
export interface FoilMotionKey {
  frame: number;
  x: number;
  y: number;
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
}

/** 傾斜預覽的動作: how the card turns over time. Kept on a foil layer as `meta.foilMotion` */
export interface FoilMotion {
  fps: number;
  /** Frames of one round. A key may lie on frame `length` itself: that is frame 0 of the next round */
  length: number;
  /** The way from key to key is a curve through all of them instead of straight lines */
  smooth: boolean;
  /** Only the light moves, the card stays flat */
  shineOnly: boolean;
  /** Colour behind the card; null: see-through */
  background: string | null;
  keys: FoilMotionKey[];
}

export const DEFAULT_FOIL_MOTION: FoilMotion = { fps: 30, length: 90, smooth: false, shineOnly: false, background: '#101014', keys: [] };

const EASINGS: readonly KeyframeEasing[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step', 'cubicBezier'];
const unit = (v: number) => Math.max(-1, Math.min(1, v));
const round = (v: number) => Math.round(unit(v) * 1000) / 1000 || 0; // never -0
const lengthLimits = (fps: number) => ({ min: Math.max(2, Math.round(fps * FOIL_MOTION_SECONDS.min)), max: Math.round(fps * FOIL_MOTION_SECONDS.max) });
const fitLength = (length: number, fps: number) => { const { min, max } = lengthLimits(fps); return Math.max(min, Math.min(max, Math.round(length))); };

const sorted = (keys: readonly FoilMotionKey[]): FoilMotionKey[] => {
  const at = new Map<number, FoilMotionKey>();
  for (const key of keys) at.set(key.frame, key);
  return [...at.values()].sort((a, b) => a.frame - b.frame);
};

/** Whatever came with a file or from a room, made safe; null when it is no motion at all */
export function normalizeFoilMotion(raw: unknown): FoilMotion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const from = raw as Record<string, unknown>;
  const fps = FOIL_MOTION_RATES.find((rate) => rate === from.fps) ?? DEFAULT_FOIL_MOTION.fps;
  const length = fitLength(Number.isFinite(from.length) ? from.length as number : fps * 3, fps);
  const keys: FoilMotionKey[] = [];
  for (const entry of Array.isArray(from.keys) ? from.keys.slice(0, FOIL_MOTION_MAX_KEYS) : []) {
    const key = entry as Partial<FoilMotionKey> | null;
    if (!key || ![key.frame, key.x, key.y].every(Number.isFinite)) continue;
    const easing = EASINGS.includes(key.easing!) ? key.easing! : 'easeInOut';
    const bezier = easing === 'cubicBezier' && Array.isArray(key.bezier) && key.bezier.length === 4 && key.bezier.every(Number.isFinite) ? key.bezier : null;
    keys.push({
      frame: Math.max(0, Math.min(length, Math.round(key.frame!))), x: round(key.x!), y: round(key.y!), easing: easing === 'cubicBezier' && !bezier ? 'easeInOut' : easing,
      ...(bezier ? { bezier: [...bezier] as [number, number, number, number] } : {}),
    });
  }
  const background = from.background === null ? null : typeof from.background === 'string' && /^#[0-9a-f]{6}$/i.test(from.background) ? from.background : DEFAULT_FOIL_MOTION.background;
  return { fps, length, smooth: from.smooth === true, shineOnly: from.shineOnly === true, background, keys: sorted(keys) };
}

const samePlace = (a: FoilMotionKey, b: FoilMotionKey) => Math.abs(a.x - b.x) < 0.002 && Math.abs(a.y - b.y) < 0.002;
/** The round ends as it began: its last key is the first one again */
const isClosed = ({ keys, length }: Pick<FoilMotion, 'keys' | 'length'>) =>
  keys.length > 1 && keys[0].frame === 0 && keys[keys.length - 1].frame === length && samePlace(keys[0], keys[keys.length - 1]);

/** How the card stands on a frame */
export function foilMotionAt(motion: Pick<FoilMotion, 'keys' | 'length' | 'smooth'>, frame: number): { x: number; y: number } {
  const { keys } = motion;
  if (!keys.length) return { x: 0, y: 0 };
  const next = keys.findIndex((key) => key.frame > frame);
  if (next === 0) return { x: keys[0].x, y: keys[0].y };
  if (next < 0) return { x: keys[keys.length - 1].x, y: keys[keys.length - 1].y };
  const a = keys[next - 1], b = keys[next], span = b.frame - a.frame;
  const u = evaluateEasing((frame - a.frame) / span, a.easing, a.bezier);
  if (!motion.smooth || a.easing === 'step') return { x: unit(a.x + (b.x - a.x) * u), y: unit(a.y + (b.y - a.y) * u) };
  const closed = isClosed(motion), last = keys.length - 1;
  const before = next - 1 > 0 ? keys[next - 2] : closed ? { ...keys[last - 1], frame: keys[last - 1].frame - motion.length } : a;
  const after = next < last ? keys[next + 1] : closed ? { ...keys[1], frame: keys[1].frame + motion.length } : b;
  const along = (axis: 'x' | 'y') => {
    const out = ((b[axis] - before[axis]) / (b.frame - before.frame)) * span, into = ((after[axis] - a[axis]) / (after.frame - a.frame)) * span;
    const u2 = u * u, u3 = u2 * u;
    return unit((2 * u3 - 3 * u2 + 1) * a[axis] + (u3 - 2 * u2 + u) * out + (3 * u2 - 2 * u3) * b[axis] + (u3 - u2) * into);
  };
  return { x: along('x'), y: along('y') };
}

/** Whether the picture after the last frame is the first one again, so that no jump shows when it repeats */
export function foilMotionLoops(motion: FoilMotion, foils: readonly Pick<LayerFoilEffect, 'angle' | 'tilt'>[]): boolean {
  const first = foilMotionAt(motion, 0), last = foilMotionAt(motion, motion.length);
  if (Math.abs(first.x - last.x) < 0.002 && Math.abs(first.y - last.y) < 0.002) return true;
  if (!motion.shineOnly) return false;
  return foils.every((foil) => {
    const a = turnedFoilLight(foil, first.x, first.y), b = turnedFoilLight(foil, last.x, last.y);
    const tilt = Math.abs(a.tilt - b.tilt), angle = Math.abs(a.angle - b.angle) % 360;
    // The bands come round after a tilt of 1
    return Math.abs(tilt - Math.round(tilt)) < 0.004 && Math.min(angle, 360 - angle) < 0.3;
  });
}

const keyAt = (motion: FoilMotion, frame: number) => motion.keys.find((key) => key.frame === frame);
const onFrame = (motion: FoilMotion, frame: number) => Math.max(0, Math.min(motion.length, Math.round(frame)));

/** Sets the angle on a frame: a new key, or the one already there (which keeps its curve) */
export function setFoilKey(motion: FoilMotion, frame: number, pose: { x: number; y: number }): FoilMotion {
  const at = onFrame(motion, frame), there = keyAt(motion, at), before = motion.keys.filter((key) => key.frame < at).pop();
  if (!there && motion.keys.length >= FOIL_MOTION_MAX_KEYS) return motion;
  const from = there ?? before;
  const key: FoilMotionKey = { frame: at, x: round(pose.x), y: round(pose.y), easing: from?.easing ?? 'easeInOut', ...(from?.bezier ? { bezier: from.bezier } : {}) };
  return { ...motion, keys: sorted([...motion.keys.filter((k) => k.frame !== at), key]) };
}
export const removeFoilKey = (motion: FoilMotion, frame: number): FoilMotion => ({ ...motion, keys: motion.keys.filter((key) => key.frame !== frame) });
/** Puts a key on another frame, over the one that was there */
export function moveFoilKey(motion: FoilMotion, from: number, to: number, copy = false): FoilMotion {
  const key = keyAt(motion, from), at = onFrame(motion, to);
  if (!key || at === from || (copy && !keyAt(motion, at) && motion.keys.length >= FOIL_MOTION_MAX_KEYS)) return motion;
  return { ...motion, keys: sorted([...motion.keys.filter((k) => k.frame !== at && (copy || k.frame !== from)), { ...key, frame: at }]) };
}
export const easeFoilKey = (motion: FoilMotion, frame: number, ease: Pick<FoilMotionKey, 'easing' | 'bezier'>): FoilMotion => ({
  ...motion, keys: motion.keys.map((key) => (key.frame === frame ? { frame, x: key.x, y: key.y, easing: ease.easing, ...(ease.easing === 'cubicBezier' && ease.bezier ? { bezier: ease.bezier } : {}) } : key)),
});
/** 頭尾相接: ends on the angle it starts with */
export function closeFoilLoop(motion: FoilMotion): FoilMotion {
  if (!motion.keys.length) return motion;
  const first = foilMotionAt(motion, 0);
  return setFoilKey(keyAt(motion, 0) ? motion : setFoilKey(motion, 0, first), motion.length, first);
}
/** Another length or rate: the keys keep their share of the time */
export function retimeFoilMotion(motion: FoilMotion, fps: number, seconds: number): FoilMotion {
  const length = fitLength(seconds * fps, fps);
  return { ...motion, fps, length, keys: sorted(motion.keys.map((key) => ({ ...key, frame: Math.round((key.frame / motion.length) * length) }))) };
}

export const FOIL_MOTION_PRESETS = ['sway', 'nod', 'circle', 'sweep', 'flip'] as const;
export type FoilMotionPresetId = typeof FOIL_MOTION_PRESETS[number];
type Curve = [number, number, number, number];
/** Quarters of a sine: out of the middle, side to side, back into the middle at the speed it left with */
const LEAVE: Curve = [0.61, 1, 0.88, 1], ACROSS: Curve = [0.37, 0, 0.63, 1], RETURN: Curve = [0.12, 0, 0.39, 0];

/** A ready motion as ordinary keys, `motion.length` frames long */
export function presetFoilMotion(id: FoilMotionPresetId, motion: FoilMotion, foils: readonly Pick<LayerFoilEffect, 'angle' | 'tilt'>[] = []): FoilMotion {
  const key = (share: number, x: number, y: number, bezier?: Curve): FoilMotionKey =>
    ({ frame: Math.round(share * motion.length), x: round(x), y: round(y), easing: bezier ? 'cubicBezier' : 'linear', ...(bezier ? { bezier: [...bezier] as Curve } : {}) });
  const swing = (x: number, y: number) => [key(0, 0, 0, LEAVE), key(0.25, x, y, ACROSS), key(0.75, -x, -y, RETURN), key(1, 0, 0, LEAVE)];
  const ready = (keys: FoilMotionKey[], rest: Partial<FoilMotion> = {}): FoilMotion => ({ ...motion, smooth: false, shineOnly: false, ...rest, keys: sorted(keys) });
  switch (id) {
    case 'sway': return ready(swing(0.75, 0));
    case 'nod': return ready(swing(0, 0.75));
    case 'circle': return ready(Array.from({ length: 9 }, (_, i) => key(i / 8, Math.sin((i * Math.PI) / 4) * 0.65, Math.cos((i * Math.PI) / 4) * 0.65)), { smooth: true });
    case 'sweep': {
      // Along the light the bands come round after one crossing; foils lit from different sides go there and back
      const turn = (((foils[0]?.angle ?? 135) - 135) * Math.PI) / 180, x = Math.cos(turn), y = Math.sin(turn);
      const once = ready([key(0, -x, -y), key(1, x, y)], { shineOnly: true });
      return foilMotionLoops(once, foils) ? once : ready([key(0, -x, -y, ACROSS), key(0.5, x, y, ACROSS), key(1, -x, -y, ACROSS)], { shineOnly: true });
    }
    case 'flip': return ready([key(0, 0, 0, ACROSS), key(0.15, 0, 0, ACROSS), key(0.35, 1, 0.3, ACROSS), key(0.58, -0.6, -0.15, ACROSS), key(0.76, 0.2, 0.05, ACROSS), key(0.9, 0, 0), key(1, 0, 0)]);
  }
}

/** Every how many frames a GIF takes one: it counts in hundredths of a second, and viewers slow down anything under two */
export const foilGifStep = (fps: number): number => (fps > 30 ? 2 : 1);
