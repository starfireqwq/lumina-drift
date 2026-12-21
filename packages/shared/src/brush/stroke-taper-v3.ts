/**
 * Brush Pipeline v3 — Unified Spatial Arc-Length Slew-Rate Limiter & C² Smooth Ending Taper
 *
 * Replaces the four legacy fighting patches:
 * 1. filterPenTailPoints 32ms lock
 * 2. finishInterruptedStroke hardcoded * 0.55 pressure chop
 * 3. stabilizer unloadCatchUp phase lag & steep non-C² settle()
 * 4. redrawFinishedStroke double-multiplied simulated release taper + fixed pixel taper
 */

export type StrokeInputDevice = 'pen' | 'mouse' | 'touch';

export type StrokeEndingStyle = 'natural' | 'crisp' | 'soft' | 'off';

export interface DeviceLiveTaperConfig {
  /** Enable automatic start/end taper for mouse / touch (and optional assist for pen) */
  enabled: boolean;
  /** Ending curve style */
  style: StrokeEndingStyle;
  /** Start lead-in arc length in canvas px (0..240) */
  startLengthPx: number;
  /** End lead-out arc length in canvas px (0..320) */
  endLengthPx: number;
  /** Minimum tip width ratio at stroke tip (0.02..1) */
  minSizeRatio: number;
  /** Subtle live velocity thinning during rapid flicks before lift (0..1) */
  liveVelocityTaper: number;
}

export interface StrokeEndingProfile {
  /** Ending curve style for the active stroke */
  style: StrokeEndingStyle;
  /** Per-device live auto-taper overrides (mouse / touch) */
  mouseTaper?: Partial<DeviceLiveTaperConfig>;
  touchTaper?: Partial<DeviceLiveTaperConfig>;
}

// Off until the artist turns it on: a mouse or finger line drawn at constant pressure keeps its round ends.
export const DEFAULT_MOUSE_LIVE_TAPER: DeviceLiveTaperConfig = {
  enabled: false,
  style: 'natural',
  startLengthPx: 16,
  endLengthPx: 38,
  minSizeRatio: 0.08,
  liveVelocityTaper: 0.25,
};

export const DEFAULT_TOUCH_LIVE_TAPER: DeviceLiveTaperConfig = {
  enabled: false,
  style: 'natural',
  startLengthPx: 18,
  endLengthPx: 42,
  minSizeRatio: 0.08,
  liveVelocityTaper: 0.28,
};

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export function normalizeStrokeEndingStyle(raw: unknown, fallback: StrokeEndingStyle = 'natural'): StrokeEndingStyle {
  if (raw === 'natural' || raw === 'crisp' || raw === 'soft' || raw === 'off') return raw;
  return fallback;
}

export function normalizeDeviceLiveTaper(
  raw: Partial<DeviceLiveTaperConfig> | null | undefined,
  device: 'mouse' | 'touch',
): DeviceLiveTaperConfig {
  const base = device === 'touch' ? DEFAULT_TOUCH_LIVE_TAPER : DEFAULT_MOUSE_LIVE_TAPER;
  if (!raw || typeof raw !== 'object') return { ...base };
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    style: normalizeStrokeEndingStyle(raw.style, base.style),
    startLengthPx: clamp(raw.startLengthPx ?? base.startLengthPx, 0, 240),
    endLengthPx: clamp(raw.endLengthPx ?? base.endLengthPx, 0, 320),
    minSizeRatio: clamp(raw.minSizeRatio ?? base.minSizeRatio, 0.02, 1),
    liveVelocityTaper: clamp(raw.liveVelocityTaper ?? base.liveVelocityTaper, 0, 1),
  };
}

/**
 * C² continuous quintic smootherstep (Perlin):
 * f(0)=0, f(1)=1, f'(0)=f'(1)=0, f''(0)=f''(1)=0.
 */
export function smootherStep(u: number): number {
  const t = clamp(u, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Evaluates a C² smooth gain curve for distance ratio `u` in [0..1],
 * where u=0 is the very tip (start or end) and u=1 is full body width.
 */
export function evaluateEndingStyleEase(u: number, style: StrokeEndingStyle): number {
  const t = clamp(u, 0, 1);
  if (style === 'off') return 1;
  if (style === 'soft') {
    // Higher floor + gentle S-curve for soft brush / watercolour endings
    return 0.28 + 0.72 * smootherStep(t);
  }
  if (style === 'crisp') {
    // Holds body fuller then transitions smoothly into a crisp comic flick without a kink.
    // Composition of smooth concave warp + C² quintic keeps derivatives bounded and smooth.
    const warped = 1 - Math.pow(1 - t, 1.45);
    return smootherStep(warped);
  }
  // 'natural': classic C² quintic taper
  return smootherStep(t);
}

/**
 * Computes the characteristic spatial ramp length (px) over which pressure is allowed to drop
 * from 1.0 to 0.0 for a given brush diameter, input device and ending style.
 */
export function computeSpatialRampLengthPx(
  brushDiameterPx: number,
  device: StrokeInputDevice,
  style: StrokeEndingStyle,
): number {
  const d = Math.max(1, Number.isFinite(brushDiameterPx) ? brushDiameterPx : 16);
  const styleFactor =
    style === 'crisp' ? 0.68
      : style === 'soft' ? 1.45
        : style === 'off' ? 0.95
          : 1.05;
  const deviceFactor =
    device === 'pen' ? 1.0
      : device === 'touch' ? 1.25
        : 1.15;
  // Minimum floor prevents sub-pixel collapse on tiny 2px pens, while scaling linearly with brush size
  // ensures thick brushes never snap into an abrupt needle cliff.
  return Math.max(8, d * 0.92 * styleFactor * deviceFactor);
}

export interface SpatialSlewOptions {
  brushSize: number;
  device: StrokeInputDevice;
  style: StrokeEndingStyle;
  /** Optional custom ramp length override (e.g. from mouse/touch live taper endLengthPx) */
  customRampPx?: number;
}

/**
 * Spatial Arc-Length Slew-Rate & C² Pressure Limiter.
 *
 * Constrains pressure changes purely as a function of real spatial distance travelled (ds in canvas px)
 * rather than wall-clock milliseconds. During a rapid flick (high px/ms), hardware pressure often
 * drops from 0.8 to 0.02 in a single 4ms packet; this limiter converts that step into a smooth,
 * derivative-bounded spatial decay proportional to the brush diameter.
 */
export class SpatialPressureSlewLimiter {
  private brushSize = 16;
  private device: StrokeInputDevice = 'pen';
  private style: StrokeEndingStyle = 'natural';
  private rampPx = 16;
  private value = 0.5;
  private slope = 0; // dp / ds (pressure units per canvas px)
  private initialized = false;

  constructor(opts?: Partial<SpatialSlewOptions>) {
    if (opts) this.configure(opts);
  }

  public configure(opts: Partial<SpatialSlewOptions>): void {
    if (opts.brushSize !== undefined && Number.isFinite(opts.brushSize)) {
      this.brushSize = Math.max(1, opts.brushSize);
    }
    if (opts.device) this.device = opts.device;
    if (opts.style) this.style = normalizeStrokeEndingStyle(opts.style, this.style);
    const computed = computeSpatialRampLengthPx(this.brushSize, this.device, this.style);
    this.rampPx = opts.customRampPx && opts.customRampPx > 0
      ? Math.max(computed * 0.65, opts.customRampPx)
      : computed;
  }

  public reset(initialPressure = 0.5): void {
    this.value = clamp(initialPressure, 0, 1);
    this.slope = 0;
    this.initialized = true;
  }

  public getValue(): number {
    return this.value;
  }

  public getRampLengthPx(): number {
    return this.rampPx;
  }

  /**
   * Advances pressure smoothly over `arcDeltaPx` canvas pixels toward `targetPressure`.
   * Uses critically-damped spatial spring + slew-rate clamp so both 1st and 2nd spatial
   * derivatives remain bounded during extreme flicks.
   */
  public step(arcDeltaPx: number, targetPressure: number): number {
    const target = clamp(targetPressure, 0, 1);
    if (!this.initialized) {
      this.reset(target);
      return this.value;
    }
    const ds = Math.max(0, Number.isFinite(arcDeltaPx) ? arcDeltaPx : 0);
    if (ds <= 1e-4) {
      // Stationary micro-update: gentle blend without cliff jumps
      const diff = target - this.value;
      const microStep = Math.sign(diff) * Math.min(Math.abs(diff), 0.035);
      this.value = clamp(this.value + microStep, 0, 1);
      return this.value;
    }

    const falling = target < this.value;
    // Rising pressure responds smoothly without jitter oscillation;
    // falling pressure obeys the spatial ramp length so rapid flicks taper gracefully.
    const effRamp = falling ? this.rampPx : Math.max(5, this.rampPx * 0.55);
    const maxSlope = 1 / Math.max(3, effRamp);
    // Critically damped spatial angular frequency
    const omega = 2.4 / Math.max(3, effRamp);

    // Sub-step large arc jumps so high-speed mouse/pen flicks integrate smoothly
    // The step must also stay short against the ramp: fast strokes on a zoomed-out canvas put hundreds of
    // pixels between samples, and a step longer than the ramp makes this integration diverge to zero pressure.
    // 16 ramps are past convergence, so longer jumps need no extra work.
    const travel = Math.min(ds, effRamp * 16);
    const maxStep = Math.min(Math.max(1.5, this.brushSize * 0.18), effRamp * 0.35);
    const subSteps = Math.max(1, Math.ceil(travel / maxStep));
    const h = travel / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const error = target - this.value;
      // Critically damped spring acceleration in space: a = omega^2 * (target - p) - 2 * omega * v
      const accel = omega * omega * error - 2 * omega * this.slope;
      let nextSlope = this.slope + accel * h;
      // Enforce asymmetric spatial slew-rate limit
      if (nextSlope < -maxSlope) nextSlope = -maxSlope;
      else if (nextSlope > maxSlope * 1.6) nextSlope = maxSlope * 1.6;

      let nextVal = this.value + nextSlope * h;
      // Prevent overshoot past target
      if ((falling && nextVal < target) || (!falling && nextVal > target)) {
        nextVal = target;
        nextSlope *= 0.35;
      }
      this.value = clamp(nextVal, 0, 1);
      this.slope = nextSlope;
    }
    return this.value;
  }
}

export interface UnifiedEndingTaperOptions {
  device: StrokeInputDevice;
  style: StrokeEndingStyle;
  brushSize: number;
  startLengthPx?: number;
  endLengthPx?: number;
  minSizeRatio?: number;
  /** Target release pressure (0..1) if known (e.g. simulated mouse/touch release) */
  releasePressure?: number;
}

/**
 * Applies a single unified C² arc-length start/end pressure envelope to a finished stroke's points.
 * Never double-multiplies: takes the smooth envelope relative to each point's natural pressure and
 * enforces spatial slew-rate continuity along the tail.
 */
export function applyUnifiedEndingTaper<T extends { x: number; y: number; pressure: number }>(
  points: readonly T[],
  options: UnifiedEndingTaperOptions,
): T[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const style = normalizeStrokeEndingStyle(options.style, 'natural');
  if (style === 'off') return points.map((p) => ({ ...p }));

  const n = points.length;
  const cumDist = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cumDist[i] = cumDist[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const totalDist = cumDist[n - 1];
  if (totalDist < 2) return points.map((p) => ({ ...p }));

  const minRatio = clamp(options.minSizeRatio ?? 0.08, 0.02, 1);
  const startLen = Math.min(totalDist * 0.45, Math.max(0, options.startLengthPx ?? 0));
  const rawEndLen = Math.max(0, options.endLengthPx ?? 0);
  // Ensure ending taper scales gracefully on short strokes instead of chopping abruptly
  const endLen = Math.min(totalDist * 0.55, rawEndLen);
  const floorP = options.releasePressure !== undefined
    ? clamp(options.releasePressure, minRatio, 1)
    : minRatio;

  const out: T[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    const dStart = cumDist[i];
    const dEnd = totalDist - cumDist[i];
    let factor = 1;
    if (startLen > 0 && dStart < startLen) {
      const k = evaluateEndingStyleEase(dStart / startLen, style);
      factor = Math.min(factor, minRatio + (1 - minRatio) * k);
    }
    if (endLen > 0 && dEnd < endLen) {
      const k = evaluateEndingStyleEase(dEnd / endLen, style);
      factor = Math.min(factor, floorP + (1 - floorP) * k);
    }
    // Single monotonic envelope: never increases pressure, never stacks multiple tapers
    const p = clamp(pt.pressure * factor, Math.min(pt.pressure, minRatio), 1);
    out[i] = { ...pt, pressure: p };
  }

  // Final forward spatial slew-rate verification pass along the tail to guarantee no cliff step
  const limiter = new SpatialPressureSlewLimiter({
    brushSize: options.brushSize,
    device: options.device,
    style,
    customRampPx: endLen > 0 ? endLen * 0.85 : undefined,
  });
  limiter.reset(out[0].pressure);
  for (let i = 1; i < n; i++) {
    const seg = cumDist[i] - cumDist[i - 1];
    out[i] = { ...out[i], pressure: limiter.step(seg, out[i].pressure) };
  }
  return out;
}

export interface StrokeContinuityMetrics {
  dabCount: number;
  totalArcLength: number;
  /** Maximum |dw/ds| (change in diameter per canvas px travelled) */
  maxFirstDerivative: number;
  /** Maximum |d²w/ds²| (change in slope per canvas px) */
  maxSecondDerivative: number;
  /** Maximum single-step relative drop ratio (prevSize - size) / max(prevSize, 1) */
  maxSingleStepDropRatio: number;
  /** True if the tail tapers smoothly without any abrupt needle-cliff drop */
  isSmooth: boolean;
}

/**
 * Computes numerical C¹ / C² continuity metrics over a packed dab buffer `[x, y, size, pressure, alpha, rot, tilt]`.
 * Used by automated brush v3 tests to verify rapid flicks never snap into abrupt spikes.
 */
export function analyzeStrokeContinuity(dabs: ArrayLike<number>, floatsPerDab = 7): StrokeContinuityMetrics {
  const count = Math.floor(dabs.length / floatsPerDab);
  if (count < 2) {
    return {
      dabCount: count,
      totalArcLength: 0,
      maxFirstDerivative: 0,
      maxSecondDerivative: 0,
      maxSingleStepDropRatio: 0,
      isSmooth: true,
    };
  }

  // Sample evenly by arc length (>= 2px step) so tiny sub-pixel spacing doesn't amplify floating noise
  const samples: Array<{ s: number; w: number }> = [];
  let accS = 0;
  let lastX = dabs[0];
  let lastY = dabs[1];
  samples.push({ s: 0, w: dabs[2] });
  let maxDropRatio = 0;
  let prevRawW = dabs[2];

  for (let i = 1; i < count; i++) {
    const base = i * floatsPerDab;
    const x = dabs[base];
    const y = dabs[base + 1];
    const w = dabs[base + 2];
    const ds = Math.hypot(x - lastX, y - lastY);
    if (prevRawW > 1 && w < prevRawW) {
      maxDropRatio = Math.max(maxDropRatio, (prevRawW - w) / prevRawW);
    }
    prevRawW = w;
    accS += ds;
    lastX = x;
    lastY = y;
    if (accS - samples[samples.length - 1].s >= 2.0 || i === count - 1) {
      if (accS > samples[samples.length - 1].s + 1e-3) {
        samples.push({ s: accS, w });
      }
    }
  }

  let maxD1 = 0;
  let maxD2 = 0;
  const slopes: Array<{ s: number; d1: number }> = [];
  for (let i = 1; i < samples.length; i++) {
    const ds = samples[i].s - samples[i - 1].s;
    if (ds <= 1e-3) continue;
    const d1 = (samples[i].w - samples[i - 1].w) / ds;
    maxD1 = Math.max(maxD1, Math.abs(d1));
    slopes.push({ s: (samples[i].s + samples[i - 1].s) * 0.5, d1 });
  }
  for (let i = 1; i < slopes.length; i++) {
    const ds = slopes[i].s - slopes[i - 1].s;
    if (ds <= 1e-3) continue;
    const d2 = Math.abs(slopes[i].d1 - slopes[i - 1].d1) / ds;
    maxD2 = Math.max(maxD2, d2);
  }

  return {
    dabCount: count,
    totalArcLength: accS,
    maxFirstDerivative: maxD1,
    maxSecondDerivative: maxD2,
    maxSingleStepDropRatio: maxDropRatio,
    // Bounded single-step drop (< 30%) and smooth slope change (< 1.8 px/px)
    isSmooth: maxDropRatio < 0.30 && maxD1 < 1.8,
  };
}
