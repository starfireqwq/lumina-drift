/**
 * Stroke stabilizer (防手震) and the spline that joins the smoothed points.
 *
 * 1. One or two first-order low-pass stages on the pen position, timed by each event's own
 *    timestamp, so the result does not depend on the pen's report rate. A low-pass filter never
 *    overshoots: the line cannot swing past where the pen stopped, nor ring around a straight
 *    path. (The old mass-spring did both: at levels 1–3 its damping let it oscillate for dozens of
 *    events, so straight lines coiled like a phone cord and fast strokes ran 20 px past the stop.)
 *    Lag grows with the level; at pen-up `settle` finishes the line where the pen lifted.
 * 2. Centripetal Catmull-Rom spline through the smoothed points: knots spaced by √distance, so
 *    uneven spacing (slowing down, the dense end of a stroke) bends without hooks or loops.
 */

import { smootherStep } from './stroke-taper-v3';

export type StabilizerMode = 'light' | 'weighted' | 'pulled_string' | 'streamline';

export interface StabilizerConfigV3 {
  mode: StabilizerMode;
  /** Pulled-string rope radius in screen px (when 0/unset, derived from stabilizer level) */
  ropeRadiusPx?: number;
  /** Measure the rope, the catch-up distance and the pen speed in screen pixels, so the feel is the same at every zoom */
  zoomCompensation?: boolean;
  /** Pulled-string Finish Line: pull the remaining rope smoothly to cursor on pointer-up */
  finishLine?: boolean;
  /** Streamline corner release: snap filter anchor on sharp direction changes */
  cornerRelease?: boolean;
  /** Corner angle threshold in degrees (default 55) */
  cornerAngleDeg?: number;
  /** Independent pressure smoothing strength 0..1 (always used by streamline and pulled string) */
  pressureSmoothing?: number;
  /** Light and weighted modes: use `pressureSmoothing` (0 = raw pressure) instead of deriving it from the level */
  customPressure?: boolean;
  /** Independent tilt smoothing strength 0..1 (streamline / advanced) */
  tiltSmoothing?: number;
}

export interface PulledStringState {
  active: boolean;
  anchorX: number;
  anchorY: number;
  cursorX: number;
  cursorY: number;
  radiusCanvasPx: number;
}

export const DEFAULT_STABILIZER_V3: Required<StabilizerConfigV3> = {
  mode: 'weighted',
  ropeRadiusPx: 0,
  zoomCompensation: true,
  finishLine: true,
  cornerRelease: true,
  cornerAngleDeg: 55,
  pressureSmoothing: 0.45,
  customPressure: false,
  tiltSmoothing: 0.4,
};

export function normalizeStabilizerMode(raw: unknown, fallback: StabilizerMode = 'weighted'): StabilizerMode {
  if (raw === 'light' || raw === 'weighted' || raw === 'pulled_string' || raw === 'streamline') return raw;
  return fallback;
}

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  time?: number;
}

/**
 * Per-stage time constant (ms) for levels 0–15.
 * Tuned for 60–240Hz displays: Levels 1–4 filter jitter with sub-frame/near-zero cursor drag;
 * Levels 5–10 provide progressive smooth line correction; Levels 11–15 offer heavy
 * ultra-smooth clean-line stabilization (higher lag, jitter-free path & thickness).
 */
const STAGE_TAU_MS = [0, 1.5, 3, 5, 7.5, 10.5, 14, 18.5, 24, 31, 40, 52, 66, 82, 100, 120];
export const MAX_STABILIZER_LEVEL = STAGE_TAU_MS.length - 1;
export const STABILIZER_LEVEL_STEP = 0.01;

/**
 * Stabilization is shown as 0–100 while brushes and files keep the level (0–15), so old work feels the same.
 * The curve follows what a level does to a shaky line: 30 (level 7) takes out about a third of the tremor for
 * 20 ms of delay, 50 half of it, and 100 is the steadiest and slowest.
 */
const STABILIZER_CURVE = Math.log(7 / 15) / Math.log(0.3);
export const stabilizerPercentToLevel = (percent: number): number =>
  Math.round(MAX_STABILIZER_LEVEL * Math.pow(Math.max(0, Math.min(100, Number(percent) || 0)) / 100, STABILIZER_CURVE) * 100) / 100;
export const stabilizerLevelToPercent = (level: number): number =>
  Math.round(100 * Math.pow(Math.max(0, Math.min(MAX_STABILIZER_LEVEL, Number(level) || 0)) / MAX_STABILIZER_LEVEL, 1 / STABILIZER_CURVE));
/** Event spacing assumed for points without a timestamp, and the step `settle` simulates */
const DEFAULT_DT_MS = 1000 / 120;
/** Minimum positive dt when coalesced browser events arrive in the same frame with equal timestamps */
const MIN_COALESCED_DT_MS = 2;
/** A long pause counts as this much: the line catches up but does not jump across the gap */
const MAX_DT_MS = 100;
/**
 * Speed-adaptive stabilizer (依速度調整): at or below SLOW the slow level applies, at or above FAST the
 * fast level, eased in between. Pen speed in screen px per ms, low-passed over SPEED_TAU_MS so one jumpy
 * sample does not swing the smoothing.
 */
export const STABILIZER_SLOW_SPEED = 0.3;
export const STABILIZER_FAST_SPEED = 2.5;
const SPEED_TAU_MS = 45;
/** Fast-stroke level offered when speed adaptive smoothing is first turned on */
export const DEFAULT_STABILIZER_FAST_LEVEL = 1;

/** Share of the way from the slow level to the fast level at a pen speed (px/ms), 0–1. */
export function stabilizerSpeedMix(speed: number): number {
  const t = Math.max(0, Math.min(1, (speed - STABILIZER_SLOW_SPEED) / (STABILIZER_FAST_SPEED - STABILIZER_SLOW_SPEED)));
  return t * t * (3 - 2 * t);
}

const clampLevel = (level: number) => Math.max(0, Math.min(
  MAX_STABILIZER_LEVEL,
  Math.round((Number(level) || 0) / STABILIZER_LEVEL_STEP) * STABILIZER_LEVEL_STEP,
));

function positionTau(level: number, pullDist: number, settling: boolean): number {
  const baseTau = STAGE_TAU_MS[level];
  const tau = settling ? Math.max(3, baseTau * 0.65) : baseTau;
  const catchThresh = level <= 5 ? 2.5 : 5;
  if (baseTau <= 2 || pullDist <= catchThresh) return tau;
  const scale = level <= 5 ? 14 : 22;
  // Light stabilization should stay close to widely spaced samples, including at a fast turn.
  const catchUp = 1 + Math.min(level <= 5 ? 4 : 2.4, (pullDist - catchThresh) / scale);
  return Math.max(1.5, tau / catchUp);
}

export class DynamicStabilizer {
  /** The level as set (slow-speed level when speed adaptive) */
  private baseLevel = 0;
  /** Speed adaptive: the level at fast strokes; null = off */
  private fastLevel: number | null = null;
  private mode: StabilizerMode = 'weighted';
  private ropeRadiusPx = 0;
  private zoomCompensation = true;
  private finishLine = true;
  private cornerRelease = true;
  private cornerAngleDeg = 55;
  private pressureSmoothing: number | null = null;
  private customPressure = false;
  private tiltSmoothing: number | null = null;
  private viewportZoom = 1;
  private speed = 0;
  private lastRawX = 0;
  private lastRawY = 0;
  private prevRawDx = 0;
  private prevRawDy = 0;
  private hasRawDir = false;
  /** The level in effect for the current sample */
  private level = 0;
  private lowerLevel = 0;
  private levelFraction = 0;
  private secondStageWeight = 0;
  private pressureTau = 1.5;
  private tiltTau = 6;
  private lowRateInput = false;
  // Two low-pass stages in series for position, pressure and tilt so width & trajectory stay phase-aligned
  private ax = 0;
  private ay = 0;
  private bx = 0;
  private by = 0;
  private ap = 0.5;
  private bp = 0.5;
  private atx = 0;
  private aty = 0;
  private btx = 0;
  private bty = 0;
  private lastTime: number | undefined;
  private isInitialized = false;
  /** Pen travel in canvas px with the place and pressure measured there, from the drawn tip up to the pen */
  private travel = 0;
  private trail: Array<{ at: number; x: number; y: number; pressure: number }> = [];

  constructor(level: number = 3) {
    this.setLevel(level);
  }

  public setMode(mode: StabilizerMode) {
    this.mode = normalizeStabilizerMode(mode, 'weighted');
    this.applyLevel(this.baseLevel);
  }

  public getMode(): StabilizerMode {
    return this.mode;
  }

  public configureV3(cfg?: Partial<StabilizerConfigV3> | null, viewportZoom?: number) {
    if (viewportZoom !== undefined && Number.isFinite(viewportZoom) && viewportZoom > 0) {
      this.viewportZoom = viewportZoom;
    }
    if (!cfg) return;
    if (cfg.mode !== undefined) this.mode = normalizeStabilizerMode(cfg.mode, this.mode);
    if (cfg.ropeRadiusPx !== undefined && Number.isFinite(cfg.ropeRadiusPx)) {
      this.ropeRadiusPx = Math.max(0, Math.min(200, cfg.ropeRadiusPx));
    }
    if (cfg.zoomCompensation !== undefined) this.zoomCompensation = Boolean(cfg.zoomCompensation);
    if (cfg.finishLine !== undefined) this.finishLine = Boolean(cfg.finishLine);
    if (cfg.cornerRelease !== undefined) this.cornerRelease = Boolean(cfg.cornerRelease);
    if (cfg.cornerAngleDeg !== undefined && Number.isFinite(cfg.cornerAngleDeg)) {
      this.cornerAngleDeg = Math.max(20, Math.min(135, cfg.cornerAngleDeg));
    }
    if (cfg.pressureSmoothing !== undefined && Number.isFinite(cfg.pressureSmoothing)) {
      this.pressureSmoothing = Math.max(0, Math.min(1, cfg.pressureSmoothing));
    }
    if (cfg.customPressure !== undefined) this.customPressure = Boolean(cfg.customPressure);
    if (cfg.tiltSmoothing !== undefined && Number.isFinite(cfg.tiltSmoothing)) {
      this.tiltSmoothing = Math.max(0, Math.min(1, cfg.tiltSmoothing));
    }
    this.applyLevel(this.baseLevel);
  }

  public setViewportZoom(zoom: number) {
    if (Number.isFinite(zoom) && zoom > 0) this.viewportZoom = zoom;
  }

  public getEffectiveRopeRadiusCanvasPx(): number {
    if (this.mode !== 'pulled_string') return 0;
    const screenRadius = this.ropeRadiusPx > 0
      ? this.ropeRadiusPx
      : this.baseLevel > 0
        ? Math.max(6, this.baseLevel * 5.2)
        : 0;
    if (screenRadius <= 0) return 0;
    return this.zoomCompensation ? screenRadius / Math.max(0.1, this.viewportZoom) : screenRadius;
  }

  /** Canvas px → the px the hand moves: 1 at 100 % zoom */
  private get screenScale() {
    return this.zoomCompensation ? this.viewportZoom : 1;
  }

  /** Light / weighted with their own pressure setting: 0 leaves the pen's pressure untouched */
  private get usesCustomPressure() {
    return this.customPressure && this.pressureSmoothing !== null && (this.mode === 'light' || this.mode === 'weighted');
  }

  public getRopeState(): PulledStringState {
    const r = this.getEffectiveRopeRadiusCanvasPx();
    return {
      active: this.isInitialized && this.mode === 'pulled_string' && r > 0.5,
      anchorX: this.bx,
      anchorY: this.by,
      cursorX: this.lastRawX,
      cursorY: this.lastRawY,
      radiusCanvasPx: r,
    };
  }

  public setLevel(level: number) {
    this.baseLevel = clampLevel(level);
    this.applyLevel(this.baseLevel);
  }

  /**
   * Speed adaptive smoothing: slow, careful strokes use the level from `setLevel`, fast strokes ease
   * towards `fastLevel` (usually lower, so hatching stays crisp). null turns it off.
   */
  public setSpeedAdaptive(fastLevel: number | null | undefined) {
    this.fastLevel = fastLevel === null || fastLevel === undefined || !Number.isFinite(Number(fastLevel))
      ? null : Math.max(0, Math.min(MAX_STABILIZER_LEVEL, Number(fastLevel)));
    this.applyLevel(this.baseLevel);
  }

  private get passThrough() {
    if (this.mode === 'pulled_string' && this.getEffectiveRopeRadiusCanvasPx() > 0.5) return false;
    return this.baseLevel === 0 && (this.fastLevel === null || this.fastLevel === 0);
  }

  /** Sets the working level (any value in 0–max, not rounded to steps, so speed changes ease in). */
  private applyLevel(level: number) {
    this.level = Math.max(0, Math.min(MAX_STABILIZER_LEVEL, level));
    this.lowerLevel = Math.floor(this.level);
    this.levelFraction = this.level - this.lowerLevel;
    // Light mode stays single-stage for minimum lag; streamline mode always engages dual-stage for clean arcs.
    if (this.mode === 'light') {
      this.secondStageWeight = 0;
    } else if (this.mode === 'streamline') {
      this.secondStageWeight = this.level > 0 ? Math.max(0.55, Math.min(1, this.level / 4)) : 0;
    } else {
      this.secondStageWeight = Math.max(0, Math.min(1, this.level - 3));
    }
    const lowerTau = STAGE_TAU_MS[this.lowerLevel];
    const upperTau = STAGE_TAU_MS[Math.min(MAX_STABILIZER_LEVEL, Math.ceil(this.level))];
    const baseTau = lowerTau + (upperTau - lowerTau) * this.levelFraction;
    if (this.pressureSmoothing !== null && (this.usesCustomPressure || this.mode === 'streamline' || this.mode === 'pulled_string')) {
      this.pressureTau = 1.5 + this.pressureSmoothing * 38;
    } else {
      // Levels 1-4 stay snappy; higher levels also smooth out micro-tremors in line width.
      this.pressureTau = this.level <= 4
        ? Math.max(1.5, Math.min(6, baseTau * 0.45))
        : Math.max(4, Math.min(24, baseTau * 0.5));
    }
    if (this.tiltSmoothing !== null) {
      this.tiltTau = 2 + this.tiltSmoothing * 45;
    } else {
      this.tiltTau = Math.max(4, this.pressureTau * 1.15);
    }
  }

  public getLevel(): number {
    return this.level;
  }

  /** Enables the fixed minimum position time constant for mouse and touch. */
  public setLowRateInput(enabled: boolean) {
    this.lowRateInput = enabled;
  }

  public reset(initialPoint?: StrokePoint) {
    this.speed = 0;
    this.prevRawDx = 0;
    this.prevRawDy = 0;
    this.hasRawDir = false;
    this.applyLevel(this.baseLevel);
    if (initialPoint) {
      this.lastRawX = initialPoint.x;
      this.lastRawY = initialPoint.y;
      const p = initialPoint.pressure ?? 0.5;
      const tx = initialPoint.tiltX ?? 0;
      const ty = initialPoint.tiltY ?? 0;
      this.ax = this.bx = initialPoint.x;
      this.ay = this.by = initialPoint.y;
      this.ap = this.bp = p;
      this.atx = this.btx = tx;
      this.aty = this.bty = ty;
      this.lastTime = initialPoint.time;
      this.travel = 0;
      this.trail = [{ at: 0, x: initialPoint.x, y: initialPoint.y, pressure: p }];
      this.isInitialized = true;
    } else {
      this.lastTime = undefined;
      this.isInitialized = false;
    }
  }

  /** Pressure the pen had after `at` px of travel */
  private pressureAlongTrail(at: number): number {
    const trail = this.trail;
    let i = trail.length - 1;
    while (i > 0 && trail[i].at > at) i--;
    const from = trail[i];
    const to = trail[i + 1];
    if (!to || to.at <= from.at) return from.pressure;
    return from.pressure + (to.pressure - from.pressure) * Math.max(0, Math.min(1, (at - from.at) / (to.at - from.at)));
  }

  /**
   * The drawn tip trails behind the pen. Its width must come from the pressure the pen had at that place, not from
   * the pressure of this moment: otherwise a quick start is drawn at full width at once (a blunt head) and a quick
   * end thins long before the pen really lifted (a thread). The pressure filter has its own delay, which is allowed for.
   */
  private pressureAtTip(raw: StrokePoint): number {
    if (this.usesCustomPressure && this.pressureSmoothing === 0) return raw.pressure ?? 0.5;
    const lag = Math.hypot(raw.x - this.bx, raw.y - this.by);
    const filterDelay = (this.speed / this.screenScale) * this.pressureTau;
    const at = this.travel - Math.max(0, lag - filterDelay);
    while (this.trail.length > 2 && this.trail[1].at < this.travel - lag * 3 - 1) this.trail.shift();
    return this.pressureAlongTrail(at);
  }

  /** How far the pen has travelled since it was closest to the drawn tip */
  private travelAheadOfTip(): number {
    let ahead = 0;
    let nearest = Infinity;
    for (let i = 1; i < this.trail.length; i++) {
      const a = this.trail[i - 1];
      const b = this.trail[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((this.bx - a.x) * dx + (this.by - a.y) * dy) / len2)) : 1;
      const dist = Math.hypot(a.x + dx * t - this.bx, a.y + dy * t - this.by);
      if (dist < nearest) {
        nearest = dist;
        ahead = this.travel - (a.at + (b.at - a.at) * t);
      }
    }
    return ahead;
  }

  /**
   * The way the pen took from the drawn tip to the lift, evened out like the rest of the line. Pulling the tip straight
   * to the lift instead cut the last part of every quick curve into a straight line.
   */
  private pathStillOwed(raw: StrokePoint, ahead: number): Array<{ x: number; y: number }> {
    const steps = Math.max(8, Math.min(96, Math.ceil(ahead / 3)));
    const trail = this.trail;
    let k = 0;
    const way = Array.from({ length: steps + 1 }, (_, i) => {
      const at = this.travel - ahead * (1 - i / steps);
      while (k < trail.length - 2 && trail[k + 1].at < at) k++;
      const a = trail[k];
      const b = trail[k + 1];
      const t = b.at > a.at ? Math.max(0, Math.min(1, (at - a.at) / (b.at - a.at))) : 1;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    });
    const reach = Math.round((steps / 3) * Math.min(1, this.level / 8));
    const offX = this.bx - way[0].x;
    const offY = this.by - way[0].y;
    const endX = raw.x - way[steps].x;
    const endY = raw.y - way[steps].y;
    return way.slice(1).map((_, j) => {
      const i = j + 1;
      const r = Math.min(reach, i, steps - i);
      let x = 0;
      let y = 0;
      for (let n = i - r; n <= i + r; n++) {
        x += way[n].x;
        y += way[n].y;
      }
      const ease = i / steps;
      return { x: x / (r * 2 + 1) + offX * (1 - ease) + endX * ease, y: y / (r * 2 + 1) + offY * (1 - ease) + endY * ease };
    });
  }

  /**
   * What the pen pressed between the drawn tip and the lift: a short quick line may still have to reach its full width
   * there. Averaged like the rest of the line; past its strongest place it only falls, down to the lifting pressure.
   */
  private pressureStillOwed(raw: StrokePoint, startP: number, lag: number): (u: number) => number {
    const steps = 24;
    const reach = Math.max(1, Math.round(Math.min(steps / 3, this.level)));
    const measured = Array.from({ length: steps + 1 }, (_, i) => this.pressureAlongTrail(this.travel - lag * (1 - i / steps)));
    const even = measured.map((_, i) => {
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += measured[Math.max(0, Math.min(steps, i + k))];
      return sum / (reach * 2 + 1);
    });
    let peak = 0;
    for (let i = 1; i <= steps; i++) if (even[i] > even[peak] + 0.04) peak = i;
    const top = Math.max(startP, even[peak]);
    const end = Math.min(top, raw.pressure ?? top);
    for (let i = 0; i <= steps; i++) {
      const own = i < peak ? startP + (even[peak] - startP) * smootherStep(i / peak) : Math.min(even[i], peak > 0 ? even[peak] : startP);
      even[i] = i <= peak ? own : Math.min(own, even[i - 1]);
    }
    const from = even[0];
    return (u) => {
      const at = u * steps;
      const i = Math.min(steps - 1, Math.floor(at));
      const own = even[i] + (even[i + 1] - even[i]) * (at - i) + (startP - from) * (1 - smootherStep(u));
      return Math.max(0, Math.min(1, own, top + (end - top) * u * (0.4 + 0.6 * u)));
    };
  }

  private smoothPressureAndTilt(raw: StrokePoint, dt: number, rawP = raw.pressure ?? 0.5) {
    const pAlpha = 1 - Math.exp(-dt / Math.max(1.5, this.pressureTau));
    if (this.usesCustomPressure && this.pressureSmoothing === 0) {
      this.ap = this.bp = rawP;
    } else if (this.mode === 'light' || this.mode === 'weighted') {
      // Falling pressure uses a shorter tau and sharp-unload catch-up so high stabilizer levels (8-10)
      // don't smear flick tails into blunt stumps while leaving +/-0.14 jitter smooth. A quick press gets the
      // same catch-up, or the line would stay thin well after the pen is down.
      const gap = Math.abs(rawP - this.bp);
      const catchUp = gap > 0.14 ? 1 + Math.min(2.8, (gap - 0.14) / 0.12) : 1;
      const effectiveTau = Math.max(1.5, (this.pressureTau * (rawP < this.bp ? 0.72 : 1)) / catchUp);
      const alpha = 1 - Math.exp(-dt / effectiveTau);
      this.ap += (rawP - this.ap) * alpha;
      this.bp += (this.ap - this.bp) * alpha;
    } else if (this.secondStageWeight === 0) {
      this.ap = this.bp += (rawP - this.bp) * pAlpha;
    } else {
      this.ap += (rawP - this.ap) * pAlpha;
      const pb = this.secondStageWeight === 1 ? pAlpha : 1 - Math.exp(-dt / Math.max(1.5, this.pressureTau * this.secondStageWeight));
      this.bp += (this.ap - this.bp) * pb;
    }

    const rawTx = raw.tiltX ?? 0;
    const rawTy = raw.tiltY ?? 0;
    const tAlpha = 1 - Math.exp(-dt / Math.max(2, this.tiltTau));
    this.atx += (rawTx - this.atx) * tAlpha;
    this.aty += (rawTy - this.aty) * tAlpha;
    this.btx += (this.atx - this.btx) * tAlpha;
    this.bty += (this.aty - this.bty) * tAlpha;
  }

  /** Pushes a raw pointer sample and returns the smoothed point */
  public pushRawPoint(raw: StrokePoint): StrokePoint {
    if (!this.isInitialized) {
      this.reset(raw);
      return { ...raw };
    }
    const dt = this.elapsed(raw.time);
    const rawP = raw.pressure ?? 0.5;
    const dx = raw.x - this.lastRawX;
    const dy = raw.y - this.lastRawY;
    const rawDist = Math.hypot(dx, dy);
    const instSpeed = (rawDist * this.screenScale) / dt;
    this.speed += (instSpeed - this.speed) * (1 - Math.exp(-dt / SPEED_TAU_MS));

    // Only blend toward a faster level when speed-adaptive stabilization is on; otherwise the level the
    // artist set must hold at every speed.
    if (this.fastLevel !== null && (this.mode === 'weighted' || this.mode === 'light')) {
      this.applyLevel(this.baseLevel + (this.fastLevel - this.baseLevel) * stabilizerSpeedMix(this.speed));
    }

    // Streamline corner release: detect sharp direction turn + brief deceleration and release lag cleanly
    if (this.mode === 'streamline' && this.cornerRelease && rawDist > 1.2) {
      if (this.hasRawDir) {
        const dot = (dx * this.prevRawDx + dy * this.prevRawDy) / Math.max(1e-6, rawDist * Math.hypot(this.prevRawDx, this.prevRawDy));
        const clampedDot = Math.max(-1, Math.min(1, dot));
        const turnDeg = (Math.acos(clampedDot) * 180) / Math.PI;
        if (turnDeg >= this.cornerAngleDeg) {
          // Anchor stage-1 & stage-2 toward the corner vertex so sharp angles never round off
          const snapBlend = Math.min(0.92, 0.55 + (turnDeg - this.cornerAngleDeg) / 90);
          this.ax += (this.lastRawX - this.ax) * snapBlend;
          this.ay += (this.lastRawY - this.ay) * snapBlend;
          this.bx += (this.lastRawX - this.bx) * snapBlend;
          this.by += (this.lastRawY - this.by) * snapBlend;
        }
      }
      this.prevRawDx = dx;
      this.prevRawDy = dy;
      this.hasRawDir = true;
    }

    this.lastRawX = raw.x;
    this.lastRawY = raw.y;
    this.travel += rawDist;
    if (this.mode !== 'pulled_string') this.trail.push({ at: this.travel, x: raw.x, y: raw.y, pressure: rawP });

    if (this.passThrough) {
      this.trail.splice(0, this.trail.length - 1);
      this.ax = this.bx = raw.x;
      this.ay = this.by = raw.y;
      this.ap = this.bp = rawP;
      this.atx = this.btx = raw.tiltX ?? 0;
      this.aty = this.bty = raw.tiltY ?? 0;
      return { ...raw };
    }

    if (this.mode === 'pulled_string') {
      const radius = this.getEffectiveRopeRadiusCanvasPx();
      const rx = raw.x - this.bx;
      const ry = raw.y - this.by;
      const dist = Math.hypot(rx, ry);
      if (dist > radius && dist > 1e-4) {
        const pull = dist - radius;
        const nx = rx / dist;
        const ny = ry / dist;
        const targetX = this.bx + nx * pull;
        const targetY = this.by + ny * pull;
        // Subtle low-pass on the pulled tip eliminates pixel-grid jitter without shortening the rope
        const ropeAlpha = 1 - Math.exp(-dt / Math.max(2, 2.5 + this.level * 0.45));
        this.ax = this.bx += (targetX - this.bx) * ropeAlpha;
        this.ay = this.by += (targetY - this.by) * ropeAlpha;
      }
      this.smoothPressureAndTilt(raw, dt);
      return {
        x: this.bx,
        y: this.by,
        pressure: this.bp,
        tiltX: raw.tiltX !== undefined ? this.btx : undefined,
        tiltY: raw.tiltY !== undefined ? this.bty : undefined,
        time: raw.time,
      };
    }

    this.stepPosition(raw.x, raw.y, dt);
    this.smoothPressureAndTilt(raw, dt, this.pressureAtTip(raw));
    return {
      x: this.bx,
      y: this.by,
      pressure: this.bp,
      tiltX: raw.tiltX !== undefined ? this.btx : undefined,
      tiltY: raw.tiltY !== undefined ? this.bty : undefined,
      time: raw.time,
    };
  }

  /**
   * Carries a lagging stabilized tip smoothly to `raw` (where the pen lifted) using C² quintic
   * interpolation synchronized over real arc length so position and pressure never diverge or
   * snap into an abrupt needle cliff.
   */
  public settle(raw: StrokePoint): StrokePoint[] {
    if (!this.isInitialized || this.passThrough) return [];
    if (this.mode === 'pulled_string' && !this.finishLine) {
      // Finish Line disabled: stop cleanly at the pulled anchor without snapping forward
      return [];
    }

    const positions: Array<{ x: number; y: number; dist: number }> = [];
    let prevX = this.bx;
    let prevY = this.by;
    const startP = this.bp;
    // Finish at the measured contact pressure without rebounding upward or artificially chopping downward.
    const endP = Math.min(startP, raw.pressure ?? startP);
    const ahead = this.mode === 'pulled_string' ? 0 : this.travelAheadOfTip();
    const owed = this.mode === 'pulled_string' ? null : this.pressureStillOwed(raw, startP, ahead);
    const startTx = this.btx;
    const startTy = this.bty;
    const endTx = raw.tiltX ?? startTx;
    const endTy = raw.tiltY ?? startTy;

    let totalDist = 0;
    if (this.mode === 'pulled_string') {
      const remDist = Math.hypot(raw.x - prevX, raw.y - prevY);
      if (remDist > 0.25) {
        const steps = Math.max(4, Math.min(64, Math.ceil(remDist / 2.5)));
        for (let i = 1; i <= steps; i++) {
          const u = i / steps;
          const x = prevX + (raw.x - prevX) * u;
          const y = prevY + (raw.y - prevY) * u;
          totalDist = remDist * u;
          positions.push({ x, y, dist: totalDist });
        }
      }
    } else if (ahead > 0.35 && this.trail.length > 1) {
      for (const pt of this.pathStillOwed(raw, ahead)) {
        totalDist += Math.hypot(pt.x - prevX, pt.y - prevY);
        positions.push({ x: pt.x, y: pt.y, dist: totalDist });
        prevX = pt.x;
        prevY = pt.y;
      }
    } else {
      const maxSettleSteps = this.level > 10 ? 240 : 120;
      for (let i = 0; i < maxSettleSteps && Math.hypot(raw.x - this.bx, raw.y - this.by) > 0.35; i++) {
        this.stepPosition(raw.x, raw.y, DEFAULT_DT_MS, true);
        const seg = Math.hypot(this.bx - prevX, this.by - prevY);
        totalDist += seg;
        positions.push({ x: this.bx, y: this.by, dist: totalDist });
        prevX = this.bx;
        prevY = this.by;
      }

      const finalSeg = Math.hypot(raw.x - prevX, raw.y - prevY);
      if (finalSeg > 0.01 || positions.length > 0) {
        totalDist += finalSeg;
        positions.push({ x: raw.x, y: raw.y, dist: totalDist });
      }
    }

    this.ax = this.bx = raw.x;
    this.ay = this.by = raw.y;
    this.ap = this.bp = endP;
    this.atx = this.btx = endTx;
    this.aty = this.bty = endTy;

    const invTotal = totalDist > 1e-4 ? 1 / totalDist : 0;
    return positions.map((pos, idx) => {
      const u = invTotal > 0 ? Math.min(1, pos.dist * invTotal) : (idx + 1) / Math.max(1, positions.length);
      // C² quintic smootherStep keeps first and second derivatives continuous across live -> settle transition
      // When pressure is falling on lift, avoid a zero-slope plateau at u=1 so the tip keeps tapering cleanly.
      const ease = smootherStep(u);
      const pressureEase = endP < startP ? u * (0.4 + 0.6 * u) : ease;
      return {
        x: pos.x,
        y: pos.y,
        pressure: owed ? owed(u) : startP + (endP - startP) * pressureEase,
        tiltX: raw.tiltX !== undefined ? startTx + (endTx - startTx) * ease : undefined,
        tiltY: raw.tiltY !== undefined ? startTy + (endTy - startTy) * ease : undefined,
        time: raw.time,
      };
    });
  }

  private elapsed(time?: number): number {
    let dt = DEFAULT_DT_MS;
    if (time !== undefined && this.lastTime !== undefined) {
      const delta = time - this.lastTime;
      // Same-frame coalesced events frequently carry identical timestamps; keep advancing instead of a=0 freeze
      dt = delta > 0 ? Math.min(MAX_DT_MS, delta) : MIN_COALESCED_DT_MS;
    }
    if (time !== undefined && (this.lastTime === undefined || time > this.lastTime)) {
      this.lastTime = time;
    }
    return dt;
  }

  private stepPosition(x: number, y: number, dt: number, settling = false) {
    const pullDist = Math.hypot(x - this.bx, y - this.by) * this.screenScale;
    let tau = positionTau(this.lowerLevel, pullDist, settling);
    if (this.levelFraction > 0) {
      const upperTau = positionTau(this.lowerLevel + 1, pullDist, settling);
      tau += (upperTau - tau) * this.levelFraction;
    }
    if (this.lowRateInput && !settling) {
      // The steps of a mouse show when it moves slowly. A quick line needs less of this: a fixed time would leave the
      // tip so far behind that curves shrink and lose their shape. From 0.75 screen px per ms on it fades out.
      const floor = (1000 / 60) * (0.75 + this.level * 0.3);
      tau = Math.max(tau, floor / Math.max(1, (this.speed / 0.75) ** 2));
    }
    const a = 1 - Math.exp(-dt / Math.max(0.5, tau));
    if (this.secondStageWeight === 0) {
      // Single-stage exponential smoothing for levels 1-3: ultra low cursor drag while filtering jitter
      this.ax = this.bx += (x - this.bx) * a;
      this.ay = this.by += (y - this.by) * a;
    } else {
      this.ax += (x - this.ax) * a;
      this.ay += (y - this.ay) * a;
      // At 3.5 the second stage responds faster, bridging the one- and two-stage filters.
      const b = this.secondStageWeight === 1 ? a : 1 - Math.exp(-dt / Math.max(0.5, tau * this.secondStageWeight));
      this.bx += (this.ax - this.bx) * b;
      this.by += (this.ay - this.by) * b;
    }
  }

  /**
   * Centripetal Catmull-Rom between p1 and p2 at u in [0..1] (Barry–Goldman pyramid). Pressure is
   * linear between p1 and p2: a coincident pair of points must not swing it.
   */
  public static interpolateCatmullRom(
    p0: StrokePoint,
    p1: StrokePoint,
    p2: StrokePoint,
    p3: StrokePoint,
    u: number
  ): StrokePoint {
    const knot = (a: StrokePoint, b: StrokePoint) => Math.max(1e-4, Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)));
    const t0 = 0;
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const t = t1 + (t2 - t1) * u;
    const lerp = (a: number, b: number, ta: number, tb: number) => ((tb - t) * a + (t - ta) * b) / (tb - ta);
    const pyramid = (v0: number, v1: number, v2: number, v3: number) => {
      const a1 = lerp(v0, v1, t0, t1);
      const a2 = lerp(v1, v2, t1, t2);
      const a3 = lerp(v2, v3, t2, t3);
      return lerp(lerp(a1, a2, t0, t2), lerp(a2, a3, t1, t3), t1, t2);
    };
    const pr1 = p1.pressure ?? 0.5;
    const pr2 = p2.pressure ?? 0.5;
    return {
      x: pyramid(p0.x, p1.x, p2.x, p3.x),
      y: pyramid(p0.y, p1.y, p2.y, p3.y),
      pressure: Math.max(0, Math.min(1, pr1 + (pr2 - pr1) * u)),
    };
  }

  /**
   * Subdivides segment (p1 -> p2) into smoothly spaced dabs
   * @param spacing Distance in pixels between consecutive dabs
   */
  public static sampleSplineSegment(
    p0: StrokePoint,
    p1: StrokePoint,
    p2: StrokePoint,
    p3: StrokePoint,
    spacing: number = 4
  ): StrokePoint[] {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (dist < 0.1) return [];

    const steps = Math.max(4, Math.ceil(dist / Math.max(1, spacing)));
    const samples: StrokePoint[] = [];

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      samples.push(DynamicStabilizer.interpolateCatmullRom(p0, p1, p2, p3, t));
    }

    return samples;
  }
}

/** 筆劃後修正 strength range: 0 = off, 10 = strongest */
export const MAX_POST_CORRECTION = 10;
/** Gaussian width (canvas px) per post-correction level */
export const POST_CORRECTION_SIGMA_PX_PER_LEVEL = 1.8;
/** Most samples one corrected stroke is resampled to (bounds the cost of a very long stroke) */
const POST_CORRECTION_MAX_SAMPLES = 6000;

export function clampPostCorrection(level: unknown): number {
  const n = typeof level === 'number' && Number.isFinite(level) ? level : 0;
  return Math.max(0, Math.min(MAX_POST_CORRECTION, Math.round(n)));
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpOpt = (a: number | undefined, b: number | undefined, t: number) =>
  a === undefined || b === undefined ? (t < 0.5 ? a : b) : lerp(a, b, t);

/** Evenly spaced samples (by arc length) along a polyline, carrying pressure / tilt / time along */
export function resampleStrokeByArcLength<T extends StrokePoint>(points: readonly T[], step: number): T[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const total = lengths[lengths.length - 1];
  if (total <= 1e-6) return [{ ...points[0] }, { ...points[points.length - 1] }];
  const count = Math.max(2, Math.min(POST_CORRECTION_MAX_SAMPLES, Math.round(total / Math.max(1e-3, step)) + 1));
  const out: T[] = [];
  let seg = 1;
  for (let i = 0; i < count; i++) {
    const at = (total * i) / (count - 1);
    while (seg < points.length - 1 && lengths[seg] < at) seg++;
    const a = points[seg - 1];
    const b = points[seg];
    const span = lengths[seg] - lengths[seg - 1];
    const t = span > 1e-9 ? Math.max(0, Math.min(1, (at - lengths[seg - 1]) / span)) : 1;
    out.push({
      ...b,
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      pressure: lerp(a.pressure, b.pressure, t),
      tiltX: lerpOpt(a.tiltX, b.tiltX, t),
      tiltY: lerpOpt(a.tiltY, b.tiltY, t),
      time: lerpOpt(a.time, b.time, t),
    });
  }
  out[0] = { ...out[0], x: points[0].x, y: points[0].y };
  out[count - 1] = { ...out[count - 1], x: points[points.length - 1].x, y: points[points.length - 1].y };
  return out;
}

/**
 * 筆劃後修正 (post-correction): once the pen lifts, the whole recorded path is smoothed again with
 * a Gaussian whose width grows with `level`, then the stroke is redrawn from it. Unlike the live
 * stabilizer it can look ahead, so it removes wobble without lag or cutting corners short of the
 * pen. The window shrinks symmetrically near each end: both ends stay exactly where the pen went
 * down and lifted, and a straight, evenly drawn line comes back unchanged.
 */
export function applyPostCorrection<T extends StrokePoint>(points: readonly T[], level: number): T[] {
  const strength = clampPostCorrection(level);
  if (strength === 0 || points.length < 3) return points.map((p) => ({ ...p }));
  const sigma = strength * POST_CORRECTION_SIGMA_PX_PER_LEVEL;
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  if (total < 1) return points.map((p) => ({ ...p }));
  const step = Math.max(1, Math.min(sigma / 2, total / (POST_CORRECTION_MAX_SAMPLES - 1)));
  const samples = resampleStrokeByArcLength(points, step);
  const n = samples.length;
  const radius = Math.max(1, Math.ceil((3 * sigma) / step));
  const weights = Array.from({ length: radius + 1 }, (_, k) => Math.exp(-0.5 * ((k * step) / sigma) ** 2));
  // Pressure is smoothed less: its shape (the taper a pen draws) matters more than its jitter
  const pressureSigma = sigma * 0.5;
  const pressureWeights = Array.from({ length: radius + 1 }, (_, k) => Math.exp(-0.5 * ((k * step) / pressureSigma) ** 2));
  const out: T[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const reach = Math.min(radius, i, n - 1 - i);
    let sx = samples[i].x * weights[0];
    let sy = samples[i].y * weights[0];
    let sp = samples[i].pressure * pressureWeights[0];
    let w = weights[0];
    let wp = pressureWeights[0];
    for (let k = 1; k <= reach; k++) {
      const a = samples[i - k];
      const b = samples[i + k];
      sx += (a.x + b.x) * weights[k];
      sy += (a.y + b.y) * weights[k];
      sp += (a.pressure + b.pressure) * pressureWeights[k];
      w += 2 * weights[k];
      wp += 2 * pressureWeights[k];
    }
    out[i] = { ...samples[i], x: sx / w, y: sy / w, pressure: sp / wp };
  }
  return out;
}

/**
 * What the finished stroke gets redrawn with. One switch (`taper.enabled`) turns the whole
 * feature on or off, so a painter who is not used to it is never surprised by either part.
 */
export interface StrokeFinishingPlan {
  /** End taper length to apply on the redraw (0 = none) */
  taperEndPx: number;
  /** Post-correction level (0 = none) */
  postCorrection: number;
  /** True when the finished stroke has to be redrawn at all */
  redraw: boolean;
}

export function resolveStrokeFinishing(
  taper: { enabled?: boolean; taperEndPx?: number } | null | undefined,
  postCorrection: unknown,
  opts: { allowPostCorrection?: boolean } = {},
): StrokeFinishingPlan {
  if (!taper || taper.enabled !== true) return { taperEndPx: 0, postCorrection: 0, redraw: false };
  const taperEndPx = typeof taper.taperEndPx === 'number' && Number.isFinite(taper.taperEndPx)
    ? Math.max(0, taper.taperEndPx) : 0;
  const level = opts.allowPostCorrection === false ? 0 : clampPostCorrection(postCorrection);
  return { taperEndPx, postCorrection: level, redraw: taperEndPx > 0 || level > 0 };
}
