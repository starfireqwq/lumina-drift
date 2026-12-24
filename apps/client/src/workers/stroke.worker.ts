import '../utils/enginePolyfills';
/**
 * Off-Main-Thread Stroke Worker
 * High-performance stroke smoothing (DynamicStabilizer / Catmull-Rom)
 * Dynamic pressure curve mapping (linear, soft, hard, s-curve, custom)
 * Output via Transferable Float32Array (Zero-Copy)
 */

import {
  DynamicStabilizer,
  PixelPerfectFilter,
  MIN_BRUSH_SPACING,
  evaluatePressureCurve,
  evaluateDynamicChannel,
  hasActiveDynamicSource,
  nextStrokeVelocity,
  evaluateAngleJitterRadians,
  evaluateStrokeTaper,
  isStrokeTaperActive,
  normalizeStrokeTaper,
  SpatialPressureSlewLimiter,
  evaluateEndingStyleEase,
  normalizeStrokeEndingStyle,
  evaluateSensorMatrixChannel,
  PressureCurveConfig,
  PressureCurveType,
  type BrushDynamicsConfig,
  type StrokeTaperConfig,
  type StabilizerMode,
  type StabilizerConfigV3,
  type PulledStringState,
  type StrokeInputDevice,
  type StrokeEndingStyle,
  type SensorMatrixV3,
  type SensorInputV3,
  type StrokeSensorSource,
  STROKE_TIME_FULL_MS,
} from '@atelier/shared';
import { dabsPerStep, scatterDab } from '../engine/dabScatter';

export interface RawPoint {
  x: number;
  y: number;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  /** Pen barrel rotation in degrees (PointerEvent.twist), 0 when unsupported */
  twist?: number;
  time?: number;
}

export interface WorkerBrushConfig {
  size: number;
  minSize: number;
  hardness: number;
  flow: number;
  spacing: number;
  isEraser: boolean;
  eraserMode?: 'hard' | 'soft';
  opacity: number;
  stabilizerLevel: number; // 0 (raw) to 15 (maximum smoothing)
  /** 4-mode stabilizer v3: light | weighted | pulled_string | streamline */
  stabilizerMode?: StabilizerMode;
  stabilizerConfig?: Partial<StabilizerConfigV3>;
  /** Current viewport zoom for pulled-string screen-pixel compensation */
  viewportZoom?: number;
  /** 依速度調整: the stabilizer level at fast strokes (stabilizerLevel is then the slow one); unset = off */
  stabilizerFastLevel?: number;
  /** Input device routing for Brush Pipeline v3 */
  inputDevice?: StrokeInputDevice;
  /** Ending taper curve style: natural | crisp | soft | off */
  endingStyle?: StrokeEndingStyle;
  /** Live velocity thinning for mouse / touch flicks (0..1) */
  liveVelocityTaper?: number;
  /** Stamps per step (1–16) and scatter along the stroke as well as across it */
  dabCount?: number;
  scatterBoth?: boolean;
  /** Multi-sensor curve matrix (Brush Engine v3) */
  sensorMatrix?: SensorMatrixV3;
  /** The stroke's one random value; the caller keeps it so a redraw at pen-up looks the same */
  strokeRandom?: number;
  /** 像素完美: drop the L-corner pixels of a 1 px aliased line */
  pixelPerfect?: boolean;
  followSamples?: boolean;
  lowRateInput?: boolean;
  scatter: number; // 0 to 1
  pressureCurve?: PressureCurveType | PressureCurveConfig;
  colorMixing?: number;
  paintAmount?: number;
  brushType?: string;
  antiAlias?: 'none' | 'weak' | 'medium' | 'strong';
  /** 'pen': the dab angle follows the pen (twist, else the tilt direction) instead of the stroke */
  angleMode?: 'direction' | 'pen' | 'fixed';
  /** Brush Engine v2 per-channel dynamics (pressure / tilt / velocity / random + min floor) */
  dynamics?: BrushDynamicsConfig;
  /**
   * 起收筆自動收尖. Without `totalLength` only the start applies (live drawing); the finished
   * stroke is redrawn with its measured path length so the end shrinks too.
   */
  taper?: Partial<StrokeTaperConfig> & { totalLength?: number; evenEnd?: boolean };
}

// Float count per dab: [x, y, size, pressure, alpha, rotation, tilt (0 upright … 1 flat)]
export const FLOATS_PER_DAB = 7;

export class StrokeWorkerEngine {
  private config: WorkerBrushConfig = {
    size: 16,
    minSize: 0.8,
    hardness: 0.8,
    flow: 1.0,
    spacing: MIN_BRUSH_SPACING,
    isEraser: false,
    opacity: 1.0,
    stabilizerLevel: 3,
    scatter: 0,
    pressureCurve: 'linear',
  };

  private stabilizer = new DynamicStabilizer(3);
  private pixelFilter = new PixelPerfectFilter(FLOATS_PER_DAB);
  private pixelPerfect = false;

  // Causal C¹ quadratic midpoint spline state (zero full-segment lookahead delay & zero endpoint hooks)
  private prevAnchor: RawPoint | null = null;
  private lastControl: RawPoint | null = null;
  private hasFirstSegment = false;
  private distanceToNextDab = 0; // Remaining path length, carried across segments and worker messages.
  private spacing = MIN_BRUSH_SPACING;
  private opacityPen = false;
  // The pen's latest tilt / twist: they change slowly, so a batch of dabs shares them
  private pen = { tilt: 0, azimuth: 0, twist: 0, has: false };
  private strokeStartTime = 0;
  private strokeRandom = 0;
  // Smoothed normalized stroke velocity (0..1) for velocity-driven dynamics (does not alter stabilizer)
  private lastRawForVel: { x: number; y: number; time: number } | null = null;
  private currentVelocity = 0;
  // Monotonic fast-unload tail taper strength [0..0.95] so stabilizer settle substeps never rebound into a bulb
  private tailTaper = 0;
  private prevRawPressure = 0;
  private lastRawPoint: { x: number; y: number; time: number } | null = null;
  private recentRawPeak = 0;
  private rawTailLow = 1;
  private isSettling = false;
  // Spatial pressure limiter for the 'soft' ending: it stretches a pressure drop over about one brush
  // diameter, so the other endings must not use it or a flick would lift off as a blunt stump.
  private pressureLimiter = new SpatialPressureSlewLimiter();
  private lastSlewPos: { x: number; y: number } | null = null;
  private endingStyle: StrokeEndingStyle = 'natural';
  private inputDevice: StrokeInputDevice = 'pen';
  /** Path length (px) from the segment start to the current position, for the start / end taper */
  private pathLength = 0;
  private taper: (StrokeTaperConfig & { totalLength?: number; evenEnd?: boolean }) | null = null;

  private isTaperCapable(): boolean {
    if (this.endingStyle === 'soft' || this.endingStyle === 'off') return false;
    const isSolidBrush =
      this.config.brushType === 'pen' ||
      (this.config.brushType !== 'pencil' &&
        this.config.brushType !== 'airbrush' &&
        (this.config.colorMixing ?? 0) === 0);
    return Boolean(
      this.config.followSamples &&
        isSolidBrush &&
        this.config.hardness >= 0.85 &&
        this.config.antiAlias !== 'none' &&
        !this.config.isEraser &&
        this.config.dynamics?.size?.pressure !== false
    );
  }

  public getPulledStringState(): PulledStringState {
    return this.stabilizer.getRopeState();
  }

  public setViewportZoom(zoom: number): void {
    this.stabilizer.setViewportZoom(zoom);
  }

  /** What the pen and the stroke as a whole say right now, each 0–1 (sensor matrix sources) */
  public strokeSensors(): Required<Pick<SensorInputV3, StrokeSensorSource>> {
    const turn = this.pen.twist / (Math.PI * 2);
    return {
      twist: turn - Math.floor(turn),
      tiltDirection: (this.pen.azimuth + Math.PI) / (Math.PI * 2),
      time: Math.max(0, Math.min(1, ((this.lastRawForVel?.time ?? 0) - this.strokeStartTime) / STROKE_TIME_FULL_MS)),
      strokeRandom: this.strokeRandom,
    };
  }

  private trackPen(pt: RawPoint) {
    const tx = pt.tiltX ?? 0;
    const ty = pt.tiltY ?? 0;
    this.pen = {
      tilt: Math.min(1, Math.hypot(tx, ty) / 90),
      azimuth: Math.atan2(ty, tx),
      twist: ((pt.twist ?? 0) * Math.PI) / 180,
      has: tx !== 0 || ty !== 0 || Boolean(pt.twist),
    };
    const now = pt.time ?? 0;
    if (this.lastRawForVel && now > this.lastRawForVel.time) {
      // Clamp dt floor to 6ms so same-frame coalesced / OS-jittered events never create velocity spikes
      const rawDt = now - this.lastRawForVel.time;
      const dt = Math.max(6, Math.min(80, rawDt));
      const dist = Math.hypot(pt.x - this.lastRawForVel.x, pt.y - this.lastRawForVel.y);
      if (dist > 0.25) {
        const speedPxPerMs = dist / dt;
        const velCfg = this.config.dynamics?.velocityResponse ?? { fullSpeed: 2.5, smoothing: 0.78 };
        this.currentVelocity = nextStrokeVelocity(this.currentVelocity, speedPxPerMs, velCfg);
      }
    }
    this.lastRawForVel = { x: pt.x, y: pt.y, time: now };
  }

  /** The dab angle for 'pen' mode: barrel twist if the pen reports it, else where it leans */
  private penAngle(fallback: number) {
    if (this.config.angleMode !== 'pen' || !this.pen.has) return fallback;
    return this.pen.twist || this.pen.azimuth;
  }

  public initStroke(config: WorkerBrushConfig, initialPoint: RawPoint): Float32Array {
    this.config = { ...config };
    this.opacityPen = config.brushType === 'pen' && config.hardness >= 0.85 &&
      config.flow >= 0.99 && !config.isEraser && config.antiAlias !== 'none' && config.dynamics?.opacity?.pressure === true;
    // On a dense pen, distributing low opacity over too many dabs loses it to 8-bit alpha rounding.
    this.spacing = Math.max(this.opacityPen ? 0.08 : MIN_BRUSH_SPACING, config.spacing);
    this.stabilizer.setLevel(config.stabilizerLevel ?? 3);
    this.stabilizer.setSpeedAdaptive(config.stabilizerFastLevel);
    this.stabilizer.setLowRateInput(config.lowRateInput ?? false);
    this.stabilizer.configureV3(
      {
        mode: config.stabilizerMode ?? 'weighted',
        ...config.stabilizerConfig,
      },
      config.viewportZoom,
    );
    // Only a 1 px aliased line has pixel corners to clean up
    this.pixelPerfect = Boolean(config.pixelPerfect) && config.antiAlias === 'none' && config.size < 1.5;
    this.pixelFilter.reset();
    this.stabilizer.reset(initialPoint);

    this.distanceToNextDab = 0;
    this.pathLength = 0;
    this.inputDevice = config.inputDevice ?? (config.lowRateInput ? 'mouse' : 'pen');
    this.endingStyle = normalizeStrokeEndingStyle(config.endingStyle, 'natural');
    const taper = config.taper;
    this.taper = taper && isStrokeTaperActive(taper)
      ? { ...normalizeStrokeTaper(taper), totalLength: taper.totalLength, evenEnd: taper.evenEnd }
      : null;
    this.pressureLimiter.configure({
      brushSize: config.size,
      device: this.inputDevice,
      style: this.endingStyle,
      customRampPx: this.taper?.taperEndPx ? Math.max(10, this.taper.taperEndPx * 0.6) : undefined,
    });
    this.pressureLimiter.reset(initialPoint.pressure ?? 0.5);
    this.lastSlewPos = { x: initialPoint.x, y: initialPoint.y };
    this.tailTaper = 0;
    this.prevRawPressure = initialPoint.pressure ?? 0.5;
    this.lastRawPoint = { x: initialPoint.x, y: initialPoint.y, time: initialPoint.time ?? 0 };
    this.recentRawPeak = this.prevRawPressure;
    this.rawTailLow = this.prevRawPressure;
    this.isSettling = false;

    this.prevAnchor = { ...initialPoint };
    this.lastControl = { ...initialPoint };
    this.hasFirstSegment = false;
    this.lastRawForVel = null;
    this.currentVelocity = 0;
    this.strokeStartTime = initialPoint.time ?? 0;
    this.strokeRandom = config.strokeRandom ?? Math.random();
    this.trackPen(initialPoint);

    // Generate the initial dab at start of stroke
    return this.pixelFiltered(this.generateInitialDab(initialPoint));
  }

  public setPressureCurve(curve: PressureCurveConfig, followSamples = false) {
    this.config.pressureCurve = curve;
    this.config.followSamples = followSamples;
    if (followSamples) this.stabilizer.setLowRateInput(false);
  }

  public startSegment(point: RawPoint): Float32Array {
    return this.initStroke(this.config, point);
  }

  /** Length of the smoothed path drawn since the stroke (segment) started, in canvas px */
  public getPathLength(): number {
    return this.pathLength;
  }

  /** Start / end taper multiplier for a dab `distance` px along the path (1 = untouched) */
  private taperFactor(distance: number): number {
    const taper = this.taper;
    if (!taper) return 1;
    if (this.endingStyle === 'off') return 1;
    const total = taper.totalLength;
    const distToEnd = total === undefined ? null : Math.max(0, total - distance);
    if (taper.evenEnd && distToEnd !== null && taper.taperEndPx > 0) {
      // A pen lifted by hand thins at a steady rate, with only a slight shoulder where it leaves the full width
      const start = evaluateStrokeTaper(distance, null, taper);
      const even = 1 - Math.pow(1 - Math.min(1, distToEnd / taper.taperEndPx), 1.4);
      return Math.min(start, taper.taperMinSizeRatio + (1 - taper.taperMinSizeRatio) * even);
    }
    if (this.endingStyle === 'natural') return evaluateStrokeTaper(distance, distToEnd, taper);
    let k = 1;
    if (taper.taperStartPx > 0) {
      k = Math.min(k, evaluateEndingStyleEase(Math.max(0, distance) / taper.taperStartPx, this.endingStyle));
    }
    if (taper.taperEndPx > 0 && distToEnd !== null) {
      k = Math.min(k, evaluateEndingStyleEase(Math.max(0, distToEnd) / taper.taperEndPx, this.endingStyle));
    }
    // Keep compatibility with legacy helper floor semantics
    const legacyFloor = evaluateStrokeTaper(0, null, { ...taper, taperStartPx: 1, taperEndPx: 0 });
    return legacyFloor + (1 - legacyFloor) * k;
  }

  /** Applies the taper to one dab's size / alpha; spacing then follows the smaller tip (no beads) */
  private taperDab(size: number, alpha: number, distance: number): { size: number; alpha: number } {
    const factor = this.taperFactor(distance);
    if (factor >= 1 || size <= 0) return { size, alpha };
    const tapered = this.config.antiAlias === 'none'
      ? Math.max(1, Math.round(size * factor))
      : Math.max(0.15, size * factor);
    return { size: tapered, alpha: this.taper?.taperOpacity ? alpha * factor : alpha };
  }

  private computeDabSizeAndAlpha(mappedPressure: number): { size: number; alpha: number } {
    const p = Math.max(0, Math.min(1.0, mappedPressure));
    if (p === 0) return { size: 0, alpha: 0 };
    const effectiveMin = Math.max(0, Math.min(this.config.minSize, this.config.size));
    const dyn = this.config.dynamics;
    const dynInput = {
      pressure: p,
      tilt: this.pen.tilt,
      velocity: this.currentVelocity,
      rand: Math.random(),
    };

    const sizeMinRatio = dyn?.size?.min ?? (this.config.size > 0 ? effectiveMin / this.config.size : 0);

    if (this.config.eraserMode) {
      const size = dyn?.size
        ? Math.max(0.35, this.config.size * evaluateDynamicChannel({ ...dyn.size, min: sizeMinRatio }, dynInput, 1))
        : effectiveMin + (this.config.size - effectiveMin) * p;
      const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : 1;
      return {
        size,
        alpha: Math.max(0, Math.min(1, this.config.opacity * opMult)),
      };
    }

    const explicitAirbrush = this.config.brushType === 'airbrush';
    if (this.config.antiAlias === 'none' && !explicitAirbrush) {
      const size = dyn?.size
        ? Math.max(1, Math.round(this.config.size * evaluateDynamicChannel({ ...dyn.size, min: sizeMinRatio }, dynInput, 1)))
        : Math.max(1, Math.round(effectiveMin + (this.config.size - effectiveMin) * p));
      return { size, alpha: 1.0 };
    }

    // Compute dab size using explicit v2 size dynamics when configured, else preserve legacy minSize..size taper
    const computeSize = (defaultSize: number): number => {
      if (!dyn?.size) return defaultSize;
      const mult = evaluateDynamicChannel({ ...dyn.size, min: sizeMinRatio }, dynInput, 1);
      return Math.max(0.35, this.config.size * mult);
    };

    const isPencil = this.config.brushType === 'pencil';
    const isAirbrush = !isPencil && (explicitAirbrush || this.config.hardness <= 0.25);
    if (isAirbrush) {
      const size = Math.max(1.5, computeSize(effectiveMin + (this.config.size - effectiveMin) * (0.72 + 0.28 * p)));
      const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : Math.pow(p, 1.4);
      const flowMult = dyn?.flow ? evaluateDynamicChannel(dyn.flow, dynInput, 1) : 1;
      const passAlpha = Math.min(0.96, this.config.flow * flowMult * this.config.opacity * opMult);
      const overlap = Math.max(1, 0.63 * size / this.spacingForSize(size));
      const alpha = 1 - Math.pow(1 - passAlpha, 1 / overlap);
      return { size, alpha };
    }

    const isInkingPen =
      !isPencil &&
      (this.config.brushType === 'pen' ||
        (this.config.hardness >= 0.92 && (this.config.colorMixing ?? 0) === 0 && this.config.flow >= 0.98));

    if (isInkingPen && !dyn?.opacity && !dyn?.flow) {
      const size = computeSize(effectiveMin + (this.config.size - effectiveMin) * p);
      // Ink stays solid however light the touch: only the width follows the pen, so thin ends are not grey
      const ink = this.config.brushType === 'pen' ? 1 : 0.78 + 0.22 * Math.pow(p, 0.5);
      const alpha = this.config.flow * this.config.opacity * ink;
      return { size, alpha };
    }

    if (isPencil) {
      const size = computeSize(effectiveMin + (this.config.size - effectiveMin) * p);
      const legacyPencilOpacity = Math.pow(p, 0.75);
      const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : legacyPencilOpacity;
      const flowMult = dyn?.flow ? evaluateDynamicChannel(dyn.flow, dynInput, 1) : 1;
      const toothComp = p > 0.7 ? 1 + ((p - 0.7) / 0.3) * 0.75 : 1;
      const rawLoad = Math.min(0.999, Math.max(0, this.config.flow * flowMult * opMult));
      const inkLoad = Math.min(0.9995, 1 - Math.pow(1 - rawLoad, toothComp));
      const passAlpha = Math.min(0.9995, this.config.opacity * inkLoad);
      const step = this.spacingForSize(size);
      const overlap = Math.max(1.0, (0.72 * size) / step);
      const alpha = 1 - Math.pow(1 - passAlpha, 1 / overlap);
      return { size, alpha };
    }

    // Painting, blending & shading brushes (or any brush with explicit v2 opacity/flow dynamics):
    const size = computeSize(effectiveMin + (this.config.size - effectiveMin) * p);
    const isPlainSolidBrush = (this.config.colorMixing ?? 0) === 0 && this.config.flow >= 0.99 && this.config.hardness >= 0.8;
    const legacyPressureOpacity = isPlainSolidBrush && p >= 0.8
      ? Math.min(0.999, 0.75 + (p - 0.8) * 1.245)
      : Math.pow(p, 1.35);
    const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : legacyPressureOpacity;
    const flowMult = dyn?.flow ? evaluateDynamicChannel(dyn.flow, dynInput, 1) : 1;
    const passAlpha = Math.min(0.999, this.config.flow * flowMult * this.config.opacity * opMult);
    // When opacity dynamics are explicitly OFF and flow is full on a hard brush, stamp directly without overlap attenuation
    if (dyn?.opacity && !dyn.opacity.pressure && !dyn.opacity.tilt && !dyn.opacity.velocity && !(dyn.opacity.random ?? 0) && this.config.flow * flowMult >= 0.99 && this.config.hardness >= 0.85) {
      return { size, alpha: passAlpha };
    }
    const overlap = this.opacityPen
      ? Math.max(1, 0.85 * size / this.spacingForSize(size))
      : Math.max(1.2, 0.55 / this.paintSpacingRatio());
    const alpha = 1 - Math.pow(1 - passAlpha, 1 / overlap);
    return { size, alpha };
  }

  private generateInitialDab(pt: RawPoint, travelled = 0, scattered = false): Float32Array {
    const dabs = new Float32Array(FLOATS_PER_DAB);
    const rawP = Math.max(0, Math.min(1.0, pt.pressure ?? 0.02));
    const mappedPressure = evaluatePressureCurve(rawP, this.config.pressureCurve ?? 'linear');
    const base = this.computeDabSizeAndAlpha(mappedPressure);
    const { size, alpha } = this.taperDab(base.size, base.alpha, travelled);

    dabs[0] = pt.x;
    dabs[1] = pt.y;
    dabs[2] = size;
    dabs[3] = mappedPressure;
    dabs[4] = alpha;
    dabs[5] = this.penAngle(0); // rotation
    dabs[6] = this.pen.tilt;

    this.distanceToNextDab = this.spacingForSize(size);
    if (scattered || (this.config.dabCount ?? 1) > 1) {
      const input = { pressure: mappedPressure, tilt: this.pen.tilt, velocity: 0, rand: Math.random() };
      const scatter = this.config.scatter * (this.config.dynamics?.scatter
        ? evaluateDynamicChannel(this.config.dynamics.scatter, input, 1) : 1);
      const base = { x: pt.x, y: pt.y, size, angle: dabs[5] };
      const out: number[] = [];
      for (let n = dabsPerStep(this.config.dabCount, this.config.dynamics?.count, input); n > 0; n--) {
        const d = scatterDab(base, dabs[5], scatter, Boolean(this.config.scatterBoth));
        out.push(d.x, d.y, size, mappedPressure, alpha, d.angle, this.pen.tilt);
      }
      return new Float32Array(out);
    }
    return dabs;
  }

  /** 停住持續噴: `steps` more helpings of paint where the stroke is now, without moving it on */
  public dwell(steps: number): Float32Array {
    const toNext = this.distanceToNextDab;
    const out: number[] = [];
    const at = this.lastControl;
    if (!at) return new Float32Array();
    for (let i = 0; i < steps; i++) out.push(...this.generateInitialDab(at, this.pathLength, true));
    this.distanceToNextDab = toNext;
    return new Float32Array(out);
  }

  /** How far apart this brush really stamps at a dab size: translucent and soft brushes go denser than their setting */
  public stampSpacing(size: number): number {
    return this.spacingForSize(size);
  }

  private spacingForSize(size: number) {
    // Keep standard 0.8px floor for normal brush sizes, tighten smoothly below 4px so needle tapers never bead
    const minStep = size < 4 ? Math.max(0.25, size * 0.2) : 0.8;
    if (this.config.brushType === 'pencil') {
      return Math.max(minStep, size * Math.max(0.10, this.spacing));
    }
    const soft = !this.config.eraserMode &&
      (this.config.brushType === 'airbrush' || (this.config.antiAlias !== 'none' && this.config.hardness <= 0.25));
    if (soft) return Math.max(0.25, size * Math.min(0.08, this.spacing));
    // Translucent paint (low flow, pressure-driven flow / opacity, colour mixing): each dab edge shows as
    // an arc as strong as one dab's alpha. Denser dabs at a lower alpha each (see overlap) keep it smooth.
    return Math.max(minStep, size * this.paintSpacingRatio());
  }

  /** Dab spacing ratio of a paint brush; see spacingForSize */
  private paintSpacingRatio() {
    const dyn = this.config.dynamics;
    const translucent = !this.config.eraserMode && this.config.brushType !== 'pen' && this.config.antiAlias !== 'none' &&
      (this.config.flow * this.config.opacity < 0.98 || (this.config.colorMixing ?? 0) > 0 ||
        hasActiveDynamicSource(dyn?.flow) || hasActiveDynamicSource(dyn?.opacity));
    return translucent ? Math.min(0.05, this.spacing) : this.spacing;
  }

  private appendSmoothedPoint(pt: RawPoint, generatedDabsList: number[]) {
    if (!this.prevAnchor || !this.lastControl) {
      this.prevAnchor = { ...pt };
      this.lastControl = { ...pt };
      return;
    }
    const dist = Math.hypot(pt.x - this.lastControl.x, pt.y - this.lastControl.y);
    if (dist < 0.15) {
      // Even on sub-pixel dwell, carry updated pressure forward smoothly without stalling
      this.lastControl.pressure = pt.pressure;
      return;
    }

    const mid: RawPoint = {
      x: (this.lastControl.x + pt.x) * 0.5,
      y: (this.lastControl.y + pt.y) * 0.5,
      pressure: ((this.lastControl.pressure ?? 0.02) + (pt.pressure ?? this.lastControl.pressure ?? 0.02)) * 0.5,
      tiltX: pt.tiltX,
      tiltY: pt.tiltY,
      twist: pt.twist,
      time: pt.time,
    };

    if (this.config.followSamples) {
      this.emitQuadraticSegment(this.lastControl, mid, pt, generatedDabsList);
      this.prevAnchor = this.lastControl = pt;
      return;
    }

    if (!this.hasFirstSegment) {
      this.emitQuadraticSegment(this.prevAnchor, this.prevAnchor, mid, generatedDabsList);
      this.hasFirstSegment = true;
    } else {
      this.emitQuadraticSegment(this.prevAnchor, this.lastControl, mid, generatedDabsList);
    }

    this.prevAnchor = mid;
    this.lastControl = { ...pt };
  }

  private buildSensorInput(pressure: number, angleRad: number, rand: number) {
    const distNorm = Math.min(1, this.pathLength / 500);
    return {
      pressure,
      tilt: this.pen.tilt,
      velocity: this.currentVelocity,
      distance: distNorm,
      fade: Math.max(0, 1 - distNorm),
      random: rand,
      angle: (angleRad + Math.PI) / (Math.PI * 2),
      ...this.strokeSensors(),
    };
  }

  private trackRawUnload(raw: RawPoint) {
    const rp = raw.pressure ?? 0.5;
    const rDist = this.lastRawPoint ? Math.hypot(raw.x - this.lastRawPoint.x, raw.y - this.lastRawPoint.y) : 0;
    const rTime = raw.time ?? (this.lastRawPoint ? this.lastRawPoint.time + (rDist > 0 ? 8 : 0) : 0);
    const rDt = this.lastRawPoint ? Math.max(0, rTime - this.lastRawPoint.time) : 8;
    const decay = Math.exp(-rDist / 220 - rDt / 95);
    this.recentRawPeak = rp >= this.recentRawPeak ? rp : rp + (this.recentRawPeak - rp) * decay;
    if (rp >= this.recentRawPeak - 0.02) {
      this.rawTailLow = rp;
    } else if (rp < this.rawTailLow) {
      this.rawTailLow = rp;
    } else if (rp - this.rawTailLow > 0.06) {
      // Deliberate re-press (> 0.06): reset tail state without triggering on <= 0.03 hardware jitter
      this.recentRawPeak = rp;
      this.rawTailLow = rp;
      this.tailTaper = 0;
    }
    this.lastRawPoint = { x: raw.x, y: raw.y, time: rTime };
    this.prevRawPressure = rp;
  }

  private applyLivePressure(pt: RawPoint): RawPoint {
    const prev = this.lastSlewPos;
    const ds = prev ? Math.hypot(pt.x - prev.x, pt.y - prev.y) : 0;
    let targetP = pt.pressure ?? 0.5;
    // Subtle real-time flick thinning for mouse / touch when configured
    const liveVelTaper = this.config.liveVelocityTaper ?? 0;
    if (this.inputDevice !== 'pen' && liveVelTaper > 0 && this.endingStyle !== 'off' && this.pathLength > 12) {
      const velThin = Math.min(0.45, this.currentVelocity * liveVelTaper * 0.55);
      targetP = Math.max(0.08, targetP * (1 - velThin));
    }
    const smoothedP = this.endingStyle === 'soft' ? this.pressureLimiter.step(ds, targetP) : targetP;
    this.lastSlewPos = { x: pt.x, y: pt.y };
    return { ...pt, pressure: smoothedP };
  }

  public addRawPoints(points: RawPoint[]): Float32Array {
    if (points.length === 0) return new Float32Array(0);

    const generatedDabsList: number[] = [];

    for (let i = 0; i < points.length; i++) {
      const raw = points[i];
      this.trackPen(raw);
      const smoothed = this.stabilizer.pushRawPoint(raw);
      this.trackRawUnload(raw);
      this.appendSmoothedPoint(this.applyLivePressure(smoothed), generatedDabsList);
    }

    return this.pixelFiltered(generatedDabsList);
  }

  /** 像素完美 pass over freshly generated dabs (no-op for other brushes); `end` also releases the held pixel. */
  private pixelFiltered(dabs: ArrayLike<number>, end = false): Float32Array {
    if (!this.pixelPerfect) return dabs instanceof Float32Array ? dabs : new Float32Array(dabs);
    const out = this.pixelFilter.push(dabs);
    if (end) this.pixelFilter.flush(out);
    return new Float32Array(out);
  }

  public finishStroke(lastPoint?: RawPoint): Float32Array {
    const generatedDabsList: number[] = [];

    if (lastPoint) {
      this.trackRawUnload(lastPoint);
    }
    const lastP = lastPoint?.pressure ?? this.prevRawPressure;
    const rawDrop = Math.max(0, this.recentRawPeak - lastP);
    const rawDropRatio = this.recentRawPeak > 0.05 ? rawDrop / this.recentRawPeak : 0;
    const notRepressing = lastP - this.rawTailLow <= 0.05;
    const rawUnloading = notRepressing && (
      (rawDrop >= 0.04 && rawDropRatio >= 0.22 && lastP <= 0.55) ||
      (lastP < 0.18 && rawDrop >= 0.025 && rawDropRatio >= 0.18)
    );
    const unloading = this.isTaperCapable() && (rawUnloading || (notRepressing && this.tailTaper > 0.05));
    const needleP = this.config.size > 0 ? Math.min(0.03, 0.45 / this.config.size) : 0.015;
    const unloadTargetP = unloading
      ? Math.min(lastP, Math.max(0.008, Math.min(lastP * 0.22, needleP)))
      : lastP;
    this.isSettling = unloading;
    if (unloading) {
      const rawStrength = Math.min(0.95, Math.max(0.55, rawDropRatio * 1.15));
      this.tailTaper = Math.max(this.tailTaper, rawStrength);
    }

    if (lastPoint) {
      this.trackPen(lastPoint);
      const settlePoint = unloading ? { ...lastPoint, pressure: unloadTargetP } : lastPoint;
      const isPulledString = this.stabilizer.getMode() === 'pulled_string';
      if (this.stabilizer.getLevel() > 0 || isPulledString) {
        const tail = this.stabilizer.settle(settlePoint);
        for (const pt of tail) {
          this.appendSmoothedPoint(this.applyLivePressure(pt), generatedDabsList);
        }
      } else {
        const pt = this.stabilizer.pushRawPoint(settlePoint);
        this.appendSmoothedPoint(this.applyLivePressure(pt), generatedDabsList);
      }
    }

    // Flush the remaining half-segment smoothly right up to the final pointer coordinate
    if (this.prevAnchor && this.lastControl) {
      const dist = Math.hypot(this.lastControl.x - this.prevAnchor.x, this.lastControl.y - this.prevAnchor.y);
      if (dist >= 0.05) {
        const finalCtrl: RawPoint = unloading
          ? { ...this.lastControl, pressure: Math.min(this.lastControl.pressure ?? 0.02, unloadTargetP) }
          : this.lastControl;
        const midCtrl: RawPoint = {
          x: (this.prevAnchor.x + finalCtrl.x) * 0.5,
          y: (this.prevAnchor.y + finalCtrl.y) * 0.5,
          pressure: ((this.prevAnchor.pressure ?? 0.5) + (finalCtrl.pressure ?? this.prevAnchor.pressure ?? 0.5)) * 0.5,
        };
        this.emitQuadraticSegment(this.prevAnchor, midCtrl, finalCtrl, generatedDabsList);
      }
    }

    this.prevAnchor = null;
    this.lastControl = null;
    this.hasFirstSegment = false;
    this.lastSlewPos = null;
    this.tailTaper = 0;
    this.prevRawPressure = 0;
    this.lastRawPoint = null;
    this.recentRawPeak = 0;
    this.rawTailLow = 1;
    this.isSettling = false;
    this.stabilizer.reset();
    return this.pixelFiltered(generatedDabsList, true);
  }

  /**
   * Evaluates C¹ quadratic Bezier (p0 --ctrl--> p2) and emits dabs spaced strictly by arc length
   */
  private emitQuadraticSegment(
    p0: RawPoint,
    ctrl: RawPoint,
    p2: RawPoint,
    outputDabs: number[]
  ) {
    const chord = Math.hypot(ctrl.x - p0.x, ctrl.y - p0.y) + Math.hypot(p2.x - ctrl.x, p2.y - ctrl.y);
    if (chord < 0.001) return;

    const subdivisions = Math.max(3, Math.min(20, Math.ceil(chord / 4)));
    const pr0 = p0.pressure ?? 0.02;
    const pr1 = ctrl.pressure ?? pr0;
    const pr2 = p2.pressure ?? pr1;
    // A moving pen whose pressure is falling leaves a crisp needle tip.
    // Track taper monotonically across short settle steps so stabilizer settling never rebounds into a bulb,
    // while decaying gently over long flat light strokes and resetting immediately on deliberate re-press.
    const canTaper = this.isTaperCapable();
    const taperCeiling = 0.45;
    if (canTaper) {
      const dp = pr0 - pr2;
      if (dp < -0.015) {
        this.tailTaper = 0;
      } else {
        const dropRate = chord > 0.15 ? dp / Math.max(0.5, chord) : 0;
        if (dropRate > 0.003 && pr2 < taperCeiling) {
          const segTaper = Math.min(0.95, (dropRate - 0.003) * 110);
          this.tailTaper = Math.max(this.tailTaper, segTaper);
        } else if (!this.isSettling && dropRate < 0.002 && pr2 >= 0.18) {
          this.tailTaper *= Math.exp(-chord / 22);
          if (this.tailTaper < 0.01) this.tailTaper = 0;
        }
      }
    } else {
      this.tailTaper = 0;
    }
    const taperStrength = this.tailTaper;
    // The width already follows the falling pressure; only the last, lightest touch is sharpened further.
    // Starting earlier turned the end into a long hair instead of an even point.
    // Pens leave the surface with some pressure left: on a broad tip that end is wide, so it is sharpened sooner.
    const needlePressure = Math.min(0.26, 0.09 + this.config.size / 400);
    const configuredMin = this.config.dynamics?.size?.min === undefined
      ? this.config.minSize : this.config.size * this.config.dynamics.size.min;
    const minimumSize = Math.max(configuredMin <= 0.15 ? 0.15 : 0.35, configuredMin);
    let previous = { x: p0.x, y: p0.y, pressure: pr0 };

    for (let step = 1; step <= subdivisions; step++) {
      const t = step / subdivisions;
      const omt = 1 - t;
      const cx = omt * omt * p0.x + 2 * omt * t * ctrl.x + t * t * p2.x;
      const cy = omt * omt * p0.y + 2 * omt * t * ctrl.y + t * t * p2.y;
      const cp = omt * omt * pr0 + 2 * omt * t * pr1 + t * t * pr2;
      const dx = cx - previous.x;
      const dy = cy - previous.y;
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        const angle = Math.atan2(dy, dx);
        let travelled = 0;
        while (this.distanceToNextDab <= length - travelled + 1e-9) {
          travelled = Math.min(length, travelled + this.distanceToNextDab);
          const u = travelled / length;
          const interpP = Math.max(0, Math.min(1.0, previous.pressure + (cp - previous.pressure) * u));
          const pressure = evaluatePressureCurve(interpP, this.config.pressureCurve ?? 'linear');
          const dab = this.computeDabSizeAndAlpha(pressure);
          const rand = Math.random();
          const matrix = this.config.sensorMatrix;
          const sensorIn = matrix ? this.buildSensorInput(pressure, angle, rand) : null;
          const matrixSize = sensorIn ? evaluateSensorMatrixChannel(matrix, 'size', sensorIn, 1) : 1;
          const matrixOp = sensorIn ? evaluateSensorMatrixChannel(matrix, 'opacity', sensorIn, 1) : 1;
          const matrixFlow = sensorIn ? evaluateSensorMatrixChannel(matrix, 'flow', sensorIn, 1) : 1;
          const rawSize = dab.size * matrixSize;
          const rawAlpha = Math.max(0, Math.min(1, dab.alpha * matrixOp * matrixFlow));
          const taper = taperStrength * Math.max(0, 1 - pressure / needlePressure);
          const tapered = this.taperDab(
            rawSize - Math.max(0, rawSize - minimumSize) * taper, rawAlpha, this.pathLength + travelled,
          );
          const size = tapered.size;
          const x = previous.x + dx * u;
          const y = previous.y + dy * u;
          let rotation = this.penAngle(angle);
          const dynInput = {
            pressure,
            tilt: this.pen.tilt,
            velocity: this.currentVelocity,
            rand,
          };
          if (this.config.dynamics?.angle) {
            rotation += evaluateAngleJitterRadians(this.config.dynamics.angle, dynInput);
          }
          if (sensorIn && matrix?.rotation) {
            const rotMod = evaluateSensorMatrixChannel(matrix, 'rotation', sensorIn, 0.5);
            rotation += (rotMod - 0.5) * Math.PI * 2;
          }
          const scatterMult = this.config.dynamics?.scatter
            ? evaluateDynamicChannel(this.config.dynamics.scatter, dynInput, 1)
            : 1;
          const matrixScatter = sensorIn ? evaluateSensorMatrixChannel(matrix, 'scatter', sensorIn, 1) : 1;
          const effScatter = this.config.scatter * scatterMult * matrixScatter;
          for (let n = dabsPerStep(this.config.dabCount, this.config.dynamics?.count, dynInput); n > 0; n--) {
            const d = scatterDab({ x, y, size, angle: rotation }, angle, effScatter, Boolean(this.config.scatterBoth));
            outputDabs.push(d.x, d.y, size, pressure, tapered.alpha, d.angle, this.pen.tilt);
          }
          const matrixSpacing = sensorIn ? evaluateSensorMatrixChannel(matrix, 'spacing', sensorIn, 1) : 1;
          this.distanceToNextDab = this.spacingForSize(size) * Math.max(0.25, matrixSpacing);
        }
        this.distanceToNextDab -= length - travelled;
        this.pathLength += length;
      }
      previous = { x: cx, y: cy, pressure: cp };
    }
  }
}

// Web Worker message listener
if (typeof self !== 'undefined' && typeof document === 'undefined') {
  const engine = new StrokeWorkerEngine();
  self.onmessage = (e: MessageEvent) => {
    const { type, config, point, points, strokeId } = e.data;

    switch (type) {
      case 'START_STROKE': {
        const dabs = engine.initStroke(config, point);
        const dabCount = dabs.length / FLOATS_PER_DAB;
        (self as any).postMessage(
          { type: 'DABS', buffer: dabs.buffer, count: dabCount, isStart: true, strokeId },
          [dabs.buffer]
        );
        break;
      }

      case 'ADD_POINTS': {
        const dabs = engine.addRawPoints(points);
        const dabCount = dabs.length / FLOATS_PER_DAB;
        if (dabCount > 0) {
          (self as any).postMessage(
            { type: 'DABS', buffer: dabs.buffer, count: dabCount, strokeId },
            [dabs.buffer]
          );
        }
        break;
      }

      case 'FINISH_STROKE': {
        const dabs = engine.finishStroke(point);
        const dabCount = dabs.length / FLOATS_PER_DAB;
        (self as any).postMessage(
          { type: 'STROKE_FINISHED', buffer: dabs.buffer, count: dabCount, strokeId },
          [dabs.buffer]
        );
        break;
      }

      default:
        console.warn('[StrokeWorker] Unknown message type:', type);
    }
  };
}
