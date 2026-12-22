/**
 * Brush Engine v2 Dynamics & Mixing Definitions
 * Shared pure types and deterministic math for pressure, tilt, velocity, and random jitter dynamics.
 * Existing stabilizer algorithms are intentionally kept untouched.
 */

export interface BrushDynamicChannel {
  /** Modulate parameter by pen pressure (0..1) */
  pressure?: boolean;
  /** Modulate parameter by pen tilt (0 upright .. 1 flat) */
  tilt?: boolean;
  /** Modulate parameter by stroke velocity (0 slow .. 1 fast) */
  velocity?: boolean;
  /** When velocity is enabled, invert so faster strokes decrease the value instead of increasing */
  velocityInvert?: boolean;
  /** Per-dab random jitter strength (0..1) */
  random?: number;
  /** Minimum output floor (0..1) when modulated by dynamics */
  min?: number;
  /**
   * Optional per-channel pressure response, flat [x0, y0, x1, y1, …] with x ascending in 0..1
   * (e.g. imported from a CSP effector curve). Applied to the pen pressure before `min` scaling.
   */
  pressureCurve?: number[];
}

/** Piecewise-linear lookup in a flat [x0, y0, x1, y1, …] curve; identity for a malformed curve. */
export function evaluateChannelCurve(curve: readonly number[] | undefined, x: number): number {
  const v = clamp01(x);
  if (!curve || curve.length < 4 || curve.length % 2 !== 0) return v;
  if (v <= curve[0]) return clamp01(curve[1]);
  for (let i = 2; i < curve.length; i += 2) {
    const x0 = curve[i - 2], y0 = curve[i - 1], x1 = curve[i], y1 = curve[i + 1];
    if (v <= x1) {
      const t = x1 > x0 ? (v - x0) / (x1 - x0) : 1;
      return clamp01(y0 + (y1 - y0) * t);
    }
  }
  return clamp01(curve[curve.length - 1]);
}

export interface BrushDynamicsConfig {
  /** Tip diameter dynamics */
  size?: BrushDynamicChannel;
  /** Stroke opacity dynamics (pressure / tilt / velocity / random + min floor) */
  opacity?: BrushDynamicChannel;
  /** Per-dab flow / paint density dynamics */
  flow?: BrushDynamicChannel;
  /** Tip angle jitter (random 0..1 maps to +/- 180 deg) & optional tilt/velocity modulation */
  angle?: BrushDynamicChannel;
  /** Scatter amplitude modulation */
  scatter?: BrushDynamicChannel;
  /** How many of the brush's stamps land at each step (random = count jitter) */
  count?: BrushDynamicChannel;
  /** How flat the tip gets: multiplies the brush's roundness (min = the flattest it goes) */
  roundness?: BrushDynamicChannel;
  /** Foreground-to-secondary color mix dynamics (pressure / tilt / velocity / random) */
  colorMix?: BrushDynamicChannel;
  /** How stroke speed is read for every velocity controller above */
  velocityResponse?: BrushVelocityResponse;
}

/** B2 velocity dynamics: which pen speed counts as "fast", and how much the reading is smoothed */
export interface BrushVelocityResponse {
  /** Pen speed in canvas px per ms that reads as full speed (lower reacts to slower strokes) */
  fullSpeed?: number;
  /** 0 follows the raw speed, 0.95 changes very gradually */
  smoothing?: number;
}

export const DEFAULT_VELOCITY_RESPONSE: Required<BrushVelocityResponse> = { fullSpeed: 2.5, smoothing: 0.65 };
export const VELOCITY_FULL_SPEED_RANGE = [0.3, 8] as const;
export const VELOCITY_SMOOTHING_MAX = 0.95;

export type BrushMixMode = 'blend' | 'smudge' | 'dilute';
export type BrushTextureBlendMode = 'subtract' | 'multiply' | 'overlay';
export type DualBrushBlendMode = 'multiply' | 'subtract' | 'darken' | 'screen' | 'overlay';
export type DualTipShape = 'same' | 'round' | 'soft' | 'speckle' | 'bristle' | 'square' | 'custom';
export type BrushTipPlayMode = 'single' | 'sequential' | 'random' | 'randomNoRepeat';
export type ColorDynamicsScope = 'perDab' | 'perStroke' | 'dual';

export interface BrushColorDynamicsConfig {
  scope?: ColorDynamicsScope;
  /** Per-stamp (dab) jitter 0..1 */
  hueJitter?: number;
  saturationJitter?: number;
  lightnessJitter?: number;
  /** Per-stroke fixed offset jitter 0..1 (evaluated once at stroke start, stays steady for whole stroke) */
  strokeHueJitter?: number;
  strokeSaturationJitter?: number;
  strokeLightnessJitter?: number;
  strokeFgBgJitter?: number;
  /** Pressure-driven color modulation -1..1 */
  huePressure?: number;
  saturationPressure?: number;
  lightnessPressure?: number;
  /** Tilt-driven color modulation -1..1 (M9.2) */
  hueTilt?: number;
  saturationTilt?: number;
  lightnessTilt?: number;
  /** Distance-gradient modulation -1..1 */
  hueGradient?: number;
  saturationGradient?: number;
  lightnessGradient?: number;
  gradientLength?: number;
  fgBgMix?: number;
  /** Per-dab (or per-stroke) random swing toward the background color, 0..1 */
  fgBgJitter?: number;
  fgBgGradient?: boolean;
}

interface LegacyColorDynamics {
  hueJitter?: number;
  satJitter?: number;
  valJitter?: number;
  fgBgMix?: number;
}

interface BrushRgb {
  r: number;
  g: number;
  b: number;
}

interface BrushColorDynamicsInput {
  pressure: number;
  strokeProgress: number;
  randH: number;
  randS: number;
  randL: number;
  randMix: number;
  strokeRandH: number;
  strokeRandS: number;
  strokeRandL: number;
  strokeRandMix: number;
  /** Random value for the foreground / background jitter (falls back to randMix) */
  randFgBg?: number;
  fgBgChannel?: BrushDynamicChannel;
  tilt?: number;
  velocity?: number;
  mixColor?: (a: BrushRgb, b: BrushRgb, t: number) => BrushRgb;
}

export interface BrushDynamicInput {
  /** Curve-mapped pen pressure (0..1) */
  pressure: number;
  /** Normalized pen tilt (0 upright .. 1 flat) */
  tilt: number;
  /** Normalized stroke speed (0 slow .. 1 fast) */
  velocity: number;
  /** Uniform random value in [0, 1) for this dab */
  rand: number;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const colorJitterKeys = [
  'hueJitter', 'saturationJitter', 'lightnessJitter',
  'strokeHueJitter', 'strokeSaturationJitter', 'strokeLightnessJitter', 'strokeFgBgJitter',
  'fgBgMix', 'fgBgJitter',
] as const;
const colorModulationKeys = [
  'huePressure', 'saturationPressure', 'lightnessPressure',
  'hueTilt', 'saturationTilt', 'lightnessTilt',
  'hueGradient', 'saturationGradient', 'lightnessGradient',
] as const;

export function normalizeColorDynamics(cfg?: BrushColorDynamicsConfig | null): BrushColorDynamicsConfig | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const out: BrushColorDynamicsConfig = {};
  if (cfg.scope === 'perDab' || cfg.scope === 'perStroke' || cfg.scope === 'dual') out.scope = cfg.scope;
  if (typeof cfg.fgBgGradient === 'boolean') out.fgBgGradient = cfg.fgBgGradient;

  for (const key of colorJitterKeys) {
    const value = cfg[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = clamp01(value);
  }
  for (const key of colorModulationKeys) {
    const value = cfg[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = clamp(value, -1, 1);
  }
  const length = cfg.gradientLength;
  if (typeof length === 'number' && Number.isFinite(length)) {
    out.gradientLength = clamp(length, 50, 4000);
  } else if (out.hueGradient || out.saturationGradient || out.lightnessGradient || out.fgBgGradient) {
    out.gradientLength = 400;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function hasActiveColorDynamics(cfg?: BrushColorDynamicsConfig | null, legacy?: LegacyColorDynamics): boolean {
  return clamp01(cfg?.hueJitter ?? legacy?.hueJitter ?? 0) > 0
    || clamp01(cfg?.saturationJitter ?? legacy?.satJitter ?? 0) > 0
    || clamp01(cfg?.lightnessJitter ?? legacy?.valJitter ?? 0) > 0
    || clamp01(cfg?.strokeHueJitter ?? 0) > 0
    || clamp01(cfg?.strokeSaturationJitter ?? 0) > 0
    || clamp01(cfg?.strokeLightnessJitter ?? 0) > 0
    || clamp01(cfg?.strokeFgBgJitter ?? 0) > 0
    || clamp01(cfg?.fgBgMix ?? legacy?.fgBgMix ?? 0) > 0
    || clamp01(cfg?.fgBgJitter ?? 0) > 0
    || cfg?.fgBgGradient === true
    || colorModulationKeys.some((key) => finiteOr(cfg?.[key], 0) !== 0);
}

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const red = clamp01(r / 255);
  const green = clamp01(g / 255);
  const blue = clamp01(b / 255);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const chroma = max - min;
  const l = (max + min) / 2;
  if (chroma === 0) return { h: 0, s: 0, l };

  let hue;
  if (max === red) hue = (green - blue) / chroma;
  else if (max === green) hue = (blue - red) / chroma + 2;
  else hue = (red - green) / chroma + 4;
  const s = clamp01(chroma / (1 - Math.abs(2 * l - 1)));
  return { h: (hue * 60 + 360) % 360, s, l };
}

export function hslToRgb(h: number, s: number, l: number): BrushRgb {
  const hue = ((finiteOr(h, 0) % 360) + 360) % 360;
  const lightness = clamp01(l);
  const amplitude = clamp01(s) * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return Math.round(255 * (lightness - amplitude * clamp(Math.min(k - 3, 9 - k), -1, 1)));
  };
  return { r: channel(0), g: channel(8), b: channel(4) };
}

export function selectBrushTipIndex(
  tipCount: number, mode: BrushTipPlayMode, dabIndex: number, prevIndex: number, rand: number,
): number {
  if (tipCount <= 1 || mode === 'single') return 0;
  if (mode === 'sequential') return ((dabIndex % tipCount) + tipCount) % tipCount;

  if (mode === 'randomNoRepeat' && Number.isInteger(prevIndex) && prevIndex >= 0 && prevIndex < tipCount) {
    const index = Math.min(tipCount - 2, Math.floor(clamp01(rand) * (tipCount - 1)));
    return index >= prevIndex ? index + 1 : index;
  }
  return Math.min(tipCount - 1, Math.floor(clamp01(rand) * tipCount));
}

export function evaluateColorDynamics(
  baseRgb: BrushRgb,
  secondaryRgb: BrushRgb | null,
  cfg: BrushColorDynamicsConfig | undefined,
  input: BrushColorDynamicsInput,
  legacy?: LegacyColorDynamics,
): BrushRgb {
  const perStroke = cfg?.scope === 'perStroke';
  const pressure = clamp01(input.pressure);
  const progress = clamp01(input.strokeProgress);
  let rgb = baseRgb;

  if (secondaryRgb) {
    const amount = clamp01(cfg?.fgBgMix ?? legacy?.fgBgMix ?? 0);
    const gradient = cfg?.fgBgGradient === true;
    const strength = gradient ? progress * (amount || 1) : amount;
    const mixInput = {
      pressure,
      tilt: input.tilt ?? 0,
      velocity: input.velocity ?? 0,
      rand: perStroke ? input.strokeRandMix : input.randMix,
    };
    let ratio = gradient && !hasActiveDynamicSource(input.fgBgChannel)
      ? strength
      : evaluateFgBgMixRatio(strength, input.fgBgChannel, mixInput);
    const jitter = clamp01(cfg?.fgBgJitter ?? 0);
    if (jitter > 0) {
      const r = perStroke ? input.strokeRandMix : (input.randFgBg ?? input.randMix);
      ratio = clamp01(ratio + jitter * clamp01(r));
    }
    const strokeFgBg = clamp01(cfg?.strokeFgBgJitter ?? 0);
    if (strokeFgBg > 0) {
      ratio = clamp01(ratio + strokeFgBg * clamp01(input.strokeRandMix));
    }
    if (ratio > 0) {
      rgb = input.mixColor ? input.mixColor(baseRgb, secondaryRgb, ratio) : {
        r: baseRgb.r + (secondaryRgb.r - baseRgb.r) * ratio,
        g: baseRgb.g + (secondaryRgb.g - baseRgb.g) * ratio,
        b: baseRgb.b + (secondaryRgb.b - baseRgb.b) * ratio,
      };
    }
  }

  const pressureOffset = (pressure - 0.5) * 2;
  const tiltOffset = clamp01(input.tilt ?? 0);
  const offset = (
    dabRand: number,
    strokeRand: number,
    dabJitter: number,
    strokeJitter: number,
    pressureMod?: number,
    tiltMod?: number,
    gradientMod?: number,
  ): number => {
    const primaryJitter = (clamp01(perStroke ? strokeRand : dabRand) * 2 - 1) * clamp01(dabJitter);
    const fixedStrokeJitter = (clamp01(strokeRand) * 2 - 1) * clamp01(strokeJitter);
    return primaryJitter
      + fixedStrokeJitter
      + pressureOffset * clamp(finiteOr(pressureMod, 0), -1, 1)
      + tiltOffset * clamp(finiteOr(tiltMod, 0), -1, 1)
      + progress * clamp(finiteOr(gradientMod, 0), -1, 1);
  };
  const hue = offset(
    input.randH,
    input.strokeRandH,
    cfg?.hueJitter ?? legacy?.hueJitter ?? 0,
    cfg?.strokeHueJitter ?? 0,
    cfg?.huePressure,
    cfg?.hueTilt,
    cfg?.hueGradient,
  );
  const saturation = offset(
    input.randS,
    input.strokeRandS,
    cfg?.saturationJitter ?? legacy?.satJitter ?? 0,
    cfg?.strokeSaturationJitter ?? 0,
    cfg?.saturationPressure,
    cfg?.saturationTilt,
    cfg?.saturationGradient,
  );
  const lightness = offset(
    input.randL,
    input.strokeRandL,
    cfg?.lightnessJitter ?? legacy?.valJitter ?? 0,
    cfg?.strokeLightnessJitter ?? 0,
    cfg?.lightnessPressure,
    cfg?.lightnessTilt,
    cfg?.lightnessGradient,
  );

  if (hue === 0 && saturation === 0 && lightness === 0) {
    return {
      r: Math.round(clamp01(rgb.r / 255) * 255),
      g: Math.round(clamp01(rgb.g / 255) * 255),
      b: Math.round(clamp01(rgb.b / 255) * 255),
    };
  }
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  return hslToRgb(h + hue * 180, s + saturation, l + lightness * 0.5);
}

export function computeWetEdgeParams(
  strength?: number, width?: number, darkness?: number, baseRgb?: BrushRgb,
): { innerScale: number; innerEraseAlpha: number; rimAlpha: number; rimRgb: BrushRgb } {
  const edgeStrength = clamp01(finiteOr(strength, 0.55));
  const edgeWidth = clamp(finiteOr(width, 0.22), 0.05, 0.5);
  const edgeDarkness = clamp01(finiteOr(darkness, 0.35));
  const { h, s, l } = baseRgb ? rgbToHsl(baseRgb.r, baseRgb.g, baseRgb.b) : { h: 0, s: 0, l: 0 };

  return {
    innerScale: clamp(1 - edgeWidth * 1.1, 0.42, 0.94),
    innerEraseAlpha: clamp(edgeStrength * 0.58, 0, 0.65),
    rimAlpha: clamp(edgeStrength * edgeDarkness * 0.65, 0, 0.6),
    rimRgb: hslToRgb(h, s + edgeDarkness * 0.14, l - edgeDarkness * 0.26),
  };
}

/**
 * Normalizes and clamps a single dynamic channel so untrusted/imported presets stay in safe bounds.
 */
export function normalizeDynamicChannel(ch?: BrushDynamicChannel | null): BrushDynamicChannel | undefined {
  if (!ch || typeof ch !== 'object') return undefined;
  const out: BrushDynamicChannel = {};
  if (typeof ch.pressure === 'boolean') out.pressure = ch.pressure;
  if (typeof ch.tilt === 'boolean') out.tilt = ch.tilt;
  if (typeof ch.velocity === 'boolean') out.velocity = ch.velocity;
  if (typeof ch.velocityInvert === 'boolean') out.velocityInvert = ch.velocityInvert;
  if (typeof ch.random === 'number' && Number.isFinite(ch.random)) out.random = clamp01(ch.random);
  if (typeof ch.min === 'number' && Number.isFinite(ch.min)) out.min = clamp01(ch.min);
  if (Array.isArray(ch.pressureCurve) && ch.pressureCurve.length >= 4 && ch.pressureCurve.length <= 64
    && ch.pressureCurve.length % 2 === 0 && ch.pressureCurve.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    out.pressureCurve = ch.pressureCurve.map(clamp01);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeVelocityResponse(raw?: BrushVelocityResponse | null): BrushVelocityResponse | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: BrushVelocityResponse = {};
  if (typeof raw.fullSpeed === 'number' && Number.isFinite(raw.fullSpeed)) {
    out.fullSpeed = clamp(raw.fullSpeed, VELOCITY_FULL_SPEED_RANGE[0], VELOCITY_FULL_SPEED_RANGE[1]);
  }
  if (typeof raw.smoothing === 'number' && Number.isFinite(raw.smoothing)) out.smoothing = clamp(raw.smoothing, 0, VELOCITY_SMOOTHING_MAX);
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Next smoothed stroke speed (0 slow .. 1 fast) from the latest pen speed in canvas px per ms */
export function nextStrokeVelocity(previous: number, speedPxPerMs: number, response?: BrushVelocityResponse | null): number {
  const full = clamp(finiteOr(response?.fullSpeed, DEFAULT_VELOCITY_RESPONSE.fullSpeed), VELOCITY_FULL_SPEED_RANGE[0], VELOCITY_FULL_SPEED_RANGE[1]);
  const smoothing = clamp(finiteOr(response?.smoothing, DEFAULT_VELOCITY_RESPONSE.smoothing), 0, VELOCITY_SMOOTHING_MAX);
  const reading = clamp01(Math.max(0, finiteOr(speedPxPerMs, 0)) / full);
  return clamp01(clamp01(previous) * smoothing + reading * (1 - smoothing));
}

/** True when any channel listens to stroke speed */
export function usesVelocityDynamics(cfg?: BrushDynamicsConfig | null): boolean {
  if (!cfg) return false;
  return [cfg.size, cfg.opacity, cfg.flow, cfg.angle, cfg.scatter, cfg.roundness, cfg.count, cfg.colorMix].some((ch) => Boolean(ch?.velocity));
}

/**
 * Normalizes a full BrushDynamicsConfig object.
 */
export function normalizeBrushDynamics(cfg?: BrushDynamicsConfig | null): BrushDynamicsConfig | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const out: BrushDynamicsConfig = {};
  const size = normalizeDynamicChannel(cfg.size);
  const opacity = normalizeDynamicChannel(cfg.opacity);
  const flow = normalizeDynamicChannel(cfg.flow);
  const angle = normalizeDynamicChannel(cfg.angle);
  const scatter = normalizeDynamicChannel(cfg.scatter);
  const roundness = normalizeDynamicChannel(cfg.roundness);
  const count = normalizeDynamicChannel(cfg.count);
  const colorMix = normalizeDynamicChannel(cfg.colorMix);
  const velocityResponse = normalizeVelocityResponse(cfg.velocityResponse);
  if (velocityResponse) out.velocityResponse = velocityResponse;
  if (size) out.size = size;
  if (opacity) out.opacity = opacity;
  if (flow) out.flow = flow;
  if (angle) out.angle = angle;
  if (scatter) out.scatter = scatter;
  if (roundness) out.roundness = roundness;
  if (count) out.count = count;
  if (colorMix) out.colorMix = colorMix;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Checks whether a dynamic channel has any active modulation source.
 */
export function hasActiveDynamicSource(ch?: BrushDynamicChannel | null): boolean {
  if (!ch) return false;
  return Boolean(ch.pressure || ch.tilt || ch.velocity || (ch.random ?? 0) > 0);
}

/**
 * Evaluates a dynamic channel into a normalized multiplier in [min, 1].
 * Multiple enabled input controllers combine multiplicatively, then random jitter scales within [min, 1].
 */
export function evaluateDynamicChannel(
  ch: BrushDynamicChannel | undefined,
  input: BrushDynamicInput,
  fallbackValue = 1
): number {
  if (!ch || !hasActiveDynamicSource(ch)) {
    return clamp01(fallbackValue);
  }
  const min = clamp01(ch.min ?? 0);
  let factor = 1;
  let hasController = false;

  if (ch.pressure) {
    factor *= ch.pressureCurve ? evaluateChannelCurve(ch.pressureCurve, input.pressure) : clamp01(input.pressure);
    hasController = true;
  }
  if (ch.tilt) {
    factor *= clamp01(input.tilt);
    hasController = true;
  }
  if (ch.velocity) {
    const vel = clamp01(input.velocity);
    factor *= ch.velocityInvert ? 1 - vel : vel;
    hasController = true;
  }

  let value = hasController ? min + (1 - min) * factor : 1;

  const jitter = clamp01(ch.random ?? 0);
  if (jitter > 0) {
    const r = clamp01(input.rand);
    const jittered = value * (1 - jitter * r);
    value = Math.max(min, jittered);
  }

  return clamp01(value);
}

/**
 * Evaluates an angular jitter offset in radians based on channel random/tilt/velocity settings.
 */
export function evaluateAngleJitterRadians(
  ch: BrushDynamicChannel | undefined,
  input: BrushDynamicInput
): number {
  if (!ch) return 0;
  let offset = 0;
  const jitter = clamp01(ch.random ?? 0);
  if (jitter > 0) {
    offset += (clamp01(input.rand) * 2 - 1) * Math.PI * jitter;
  }
  if (ch.pressure) {
    offset += (clamp01(input.pressure) - 0.5) * Math.PI * 0.5;
  }
  if (ch.tilt) {
    offset += clamp01(input.tilt) * Math.PI * 0.5;
  }
  return offset;
}

/**
 * Evaluates foreground-to-secondary mix ratio in [0, 1].
 * 0 = pure foreground color, 1 = pure secondary color.
 */
export function evaluateFgBgMixRatio(
  baseAmount: number,
  ch: BrushDynamicChannel | undefined,
  input: BrushDynamicInput
): number {
  const strength = clamp01(baseAmount);
  if (strength <= 0) return 0;
  if (!ch || !hasActiveDynamicSource(ch)) {
    // Default behavior when fgBgMix > 0 without explicit channel: follow pressure
    return clamp01(strength * clamp01(input.pressure));
  }
  const mod = evaluateDynamicChannel(ch, input, 1);
  return clamp01(strength * mod);
}

/**
 * Computes the effective default BrushDynamicsConfig for brushes that predate v2 settings,
 * matching their legacy behavior so UI toggles accurately reflect current brush response.
 */
export function resolveDefaultBrushDynamics(opts: {
  brushType?: string;
  isEraser?: boolean;
  hardness?: number;
  flow?: number;
  colorMixing?: number;
  size?: number;
  minSize?: number;
  antiAlias?: string;
}): BrushDynamicsConfig {
  const sizeRatio = opts.size && opts.size > 0
    ? clamp01((opts.minSize ?? 0) / opts.size)
    : 0;

  if (opts.isEraser) {
    return {
      size: { pressure: true, min: sizeRatio },
      opacity: { pressure: false, min: 0 },
      flow: { pressure: false, min: 0 },
      angle: { random: 0 },
      scatter: { pressure: false, random: 0 },
      colorMix: { pressure: false, random: 0 },
    };
  }

  const explicitAirbrush = opts.brushType === 'airbrush';
  if (opts.antiAlias === 'none' && !explicitAirbrush) {
    return {
      size: { pressure: true, min: sizeRatio },
      opacity: { pressure: false, min: 1 },
      flow: { pressure: false, min: 1 },
      angle: { random: 0 },
      scatter: { pressure: false, random: 0 },
      colorMix: { pressure: false, random: 0 },
    };
  }

  const isInkingPen =
    opts.brushType !== 'pencil' &&
    (opts.brushType === 'pen' ||
      ((opts.hardness ?? 0.8) >= 0.92 && (opts.colorMixing ?? 0) === 0 && (opts.flow ?? 1) >= 0.98));

  return {
    size: { pressure: true, min: sizeRatio },
    opacity: {
      pressure: !isInkingPen,
      min: isInkingPen ? 0.78 : 0,
    },
    flow: { pressure: false, min: 0 },
    angle: { random: 0 },
    scatter: { pressure: false, random: 0 },
    colorMix: { pressure: false, random: 0 },
  };
}

/**
 * 起收筆自動收尖 (start / end taper). The tip grows from `taperMinSizeRatio` to full size over the
 * first `taperStartPx` of the stroke's path and shrinks back over its last `taperEndPx`, whatever
 * the pen pressure (a mouse or a finger gets the same pointed ends as a pen). The end is only
 * known at pen-up, so the stroke engine applies it when the stroke is redrawn at the finish.
 */
export interface StrokeTaperConfig {
  enabled: boolean;
  /** Path length (canvas px) over which the start grows to full size; 0 = no start taper */
  taperStartPx: number;
  /** Path length (canvas px) over which the end shrinks; 0 = no end taper */
  taperEndPx: number;
  /** Size at the very tip as a share of the tip size, 0–1 */
  taperMinSizeRatio: number;
  /** Fade opacity together with the size */
  taperOpacity: boolean;
}

export const STROKE_TAPER_MAX_PX = 300;

export const DEFAULT_STROKE_TAPER: StrokeTaperConfig = {
  enabled: false,
  taperStartPx: 24,
  taperEndPx: 48,
  taperMinSizeRatio: 0.06,
  taperOpacity: false,
};

export function normalizeStrokeTaper(raw?: Partial<StrokeTaperConfig> | null): StrokeTaperConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_STROKE_TAPER };
  return {
    enabled: raw.enabled === true,
    taperStartPx: Math.max(0, Math.min(STROKE_TAPER_MAX_PX, finiteOr(raw.taperStartPx, DEFAULT_STROKE_TAPER.taperStartPx))),
    taperEndPx: Math.max(0, Math.min(STROKE_TAPER_MAX_PX, finiteOr(raw.taperEndPx, DEFAULT_STROKE_TAPER.taperEndPx))),
    taperMinSizeRatio: clamp01(finiteOr(raw.taperMinSizeRatio, DEFAULT_STROKE_TAPER.taperMinSizeRatio)),
    taperOpacity: raw.taperOpacity === true,
  };
}

export function isStrokeTaperActive(cfg?: Partial<StrokeTaperConfig> | null): boolean {
  if (!cfg || cfg.enabled !== true) return false;
  const n = normalizeStrokeTaper(cfg);
  return n.taperStartPx > 0 || n.taperEndPx > 0;
}

/** Ease-out (quadratic): a cone at the very tip that joins the full width without a kink */
export function taperEase(t: number): number {
  const u = clamp01(t);
  return u * (2 - u);
}

/**
 * Size multiplier (taperMinSizeRatio … 1) for a dab `distanceFromStart` px along the path and
 * `distanceToEnd` px before its end (null while the end is not known yet: only the start applies).
 * A stroke shorter than both tapers gets the smaller of the two, so it never bulges in the middle.
 */
export function evaluateStrokeTaper(
  distanceFromStart: number,
  distanceToEnd: number | null,
  cfg: StrokeTaperConfig,
): number {
  if (!cfg.enabled) return 1;
  let k = 1;
  if (cfg.taperStartPx > 0) k = Math.min(k, taperEase(Math.max(0, distanceFromStart) / cfg.taperStartPx));
  if (cfg.taperEndPx > 0 && distanceToEnd !== null) {
    k = Math.min(k, taperEase(Math.max(0, distanceToEnd) / cfg.taperEndPx));
  }
  const min = clamp01(cfg.taperMinSizeRatio);
  return min + (1 - min) * k;
}
