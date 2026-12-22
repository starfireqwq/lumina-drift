/**
 * Brush Engine v3 — 9 Advanced PaintOp Engines (Shared Types & Pure Algorithms)
 *
 * 1. Color Smudge Impasto (色彩塗抹厚塗)
 * 2. Physical Bristle Oil (物理排毛油畫)
 * 3. Multi-Sensor Curve Matrix (多感應器曲線矩陣)
 * 4. Sketch Webbing & Cross-Hatching (速寫絲線＆交叉排線)
 * 5. Clone & Local Filter Brush (仿製＆濾鏡筆刷)
 * 6. Silhouette Shape Sketch (剪影速寫筆刷)
 * 7. 2D Relief Impasto Stacking (2D 立體厚塗堆疊)
 * 8. Parametric Tip Generator (參數化筆尖產生器)
 * 9. Ribbon Strands & Particle Spray (絲帶與粒子噴灑)
 */

import { evaluateChannelCurve } from './brush-dynamics';
import {
  DEFAULT_DYNAMIC_SPRING_V3,
  normalizeDynamicSpringV3,
  type DynamicSpringConfig,
} from './dynamic-spring';
import {
  DEFAULT_TANGENT_NORMAL_V3,
  normalizeTangentNormalV3,
  type TangentNormalConfigV3,
} from './tangent-normal';
import {
  DEFAULT_GRADIENT_MAP_TIP_V3,
  normalizeGradientMapTipV3,
  type GradientMapTipConfigV3,
} from './gradient-tip';
import {
  DEFAULT_KUBELKA_WET_PAINT_V3,
  normalizeKubelkaWetPaintV3,
  type KubelkaWetPaintConfigV3,
} from '../color/pigment-blend';

export type PaintOpModeV3 =
  | 'standard'
  | 'color_smudge'
  | 'bristle'
  | 'sketch'
  | 'hatching'
  | 'clone'
  | 'filter'
  | 'silhouette'
  | 'impasto'
  | 'ribbon'
  | 'particle'
  | 'tangent_normal';

export type SensorSourceV3 =
  | 'pressure'
  | 'tilt'
  | 'velocity'
  | 'distance'
  | 'fade'
  | 'random'
  | 'angle'
  | StrokeSensorSource;

/** Sources that belong to the pen or the whole stroke rather than to one stamp */
export type StrokeSensorSource = 'twist' | 'tiltDirection' | 'time' | 'strokeRandom';

export type SensorTargetV3 =
  | 'size'
  | 'opacity'
  | 'flow'
  | 'rotation'
  | 'scatter'
  | 'spacing'
  | 'smudge'
  | 'hue'
  | 'roundness';

export type SensorCombineModeV3 = 'multiply' | 'add' | 'min' | 'max';

export interface SensorBindingV3 {
  source: SensorSourceV3;
  enabled: boolean;
  /** Weight 0..1 */
  strength: number;
  /** Optional 5-point response curve [y0..y4] in 0..1 */
  curve?: number[];
  invert?: boolean;
}

export interface SensorChannelMatrixV3 {
  combine: SensorCombineModeV3;
  minFloor: number;
  bindings: SensorBindingV3[];
}

export type SensorMatrixV3 = Partial<Record<SensorTargetV3, SensorChannelMatrixV3>>;

export interface ColorSmudgeConfigV3 {
  /** Smudge carry rate 0..1 */
  smudgeRate: number;
  /** Sample radius multiplier 0.25..2.5 */
  smudgeRadius: number;
  /** Smear length / persistence 0..1 */
  smudgeLength: number;
  /** 'smearing' preserves vibrant streaks; 'dulling' averages smoothly into canvas */
  mode: 'smearing' | 'dulling';
  /** Amount of fresh foreground paint injected 0..1 */
  colorRate: number;
}

export interface BristleConfigV3 {
  /** Number of physical bristles 4..32 */
  bristleCount: number;
  /** Stiffness 0..1 (higher stays aligned, lower splays under pressure) */
  stiffness: number;
  /** Lateral spread multiplier 0.2..2.0 */
  spread: number;
  /** Individual bristle ink depletion 0..1 */
  inkDepletion: number;
  /** Per-bristle length / thickness randomness 0..1 */
  randomness: number;
}

export interface SketchHatchConfigV3 {
  /** Webbing connect radius in px (for 'sketch' mode) */
  connectRadius: number;
  /** Webbing density 0.1..1 */
  lineDensity: number;
  /** Strand thickness ratio 0.05..0.5 */
  lineWeight: number;
  /** Primary hatch angle in degrees -180..180 (for 'hatching' mode) */
  hatchAngle: number;
  /** Hatch line spacing in px 3..40 */
  hatchSpacing: number;
  /** 1 = parallel, 2 = cross-hatch, 3 = triple-hatch */
  crossHatchLayers: 1 | 2 | 3;
}

export type LocalFilterBrushKindV3 =
  | 'blur'
  | 'sharpen'
  | 'dodge'
  | 'burn'
  | 'saturate'
  | 'desaturate';

export interface CloneFilterConfigV3 {
  /** Clone source offset relative to stroke start (canvas px) */
  sourceOffsetX: number;
  sourceOffsetY: number;
  /** Aligned keeps offset fixed across strokes; unaligned resets each stroke */
  aligned: boolean;
  /** Local filter kind when mode === 'filter' */
  filterKind: LocalFilterBrushKindV3;
  /** Filter effect strength 0.05..1 */
  filterStrength: number;
}

export interface SilhouetteConfigV3 {
  /** Fill opacity 0.1..1 */
  fillOpacity: number;
  /** Auto-close polygon back to stroke start */
  autoClose: boolean;
  /** Soft edge feather in px 0..16 */
  edgeSoftness: number;
  /** Optional outline thickness 0..8 */
  outlineWidth: number;
}

export interface ImpastoConfigV3 {
  /** Relief depth / thickness 0.1..1 */
  depth: number;
  /** Directional light angle in degrees 0..360 */
  lightAngle: number;
  /** Specular highlight intensity 0..1 */
  specular: number;
  /** Shadow relief intensity 0..1 */
  shadow: number;
  /** Edge ridge sharpness 0..1 */
  ridge: number;
}

export type ParametricTipShapeV3 =
  | 'circle'
  | 'square'
  | 'diamond'
  | 'star'
  | 'polygon'
  | 'slit';

export interface ParametricTipConfigV3 {
  enabled: boolean;
  shape: ParametricTipShapeV3;
  /** Sides or star spikes 3..16 */
  spikes: number;
  /** Inner radius ratio for star / polygon sharpness 0.15..0.95 */
  spikeRatio: number;
  /** Edge softness / fade 0..1 */
  fade: number;
  /** Edge organic noise roughness 0..1 */
  noise: number;
  /** Hollow ring inner cutout 0..0.9 */
  hollow: number;
  /** Aspect ratio 0.1..1 */
  ratio: number;
}

export interface RibbonParticleConfigV3 {
  /** Number of ribbon strands 2..10 */
  strandCount: number;
  /** Ribbon total width multiplier 0.5..3 */
  ribbonWidth: number;
  /** Ribbon twist rate along stroke 0..2 */
  twist: number;
  /** Wave amplitude 0..1 */
  waveAmp: number;
  /** Wave frequency 0.2..4 */
  waveFreq: number;
  /** Particles emitted per dab 2..24 */
  particleCount: number;
  /** Spray spread radius multiplier 0.3..4 */
  particleSpread: number;
  /** Velocity inertia drift 0..1 */
  particleDrift: number;
  /** Particle size decay / jitter 0..1 */
  particleSizeJitter: number;
}

export interface BrushEngineV3Config {
  mode: PaintOpModeV3;
  colorSmudge?: Partial<ColorSmudgeConfigV3>;
  bristle?: Partial<BristleConfigV3>;
  sensorMatrix?: SensorMatrixV3;
  sketchHatch?: Partial<SketchHatchConfigV3>;
  cloneFilter?: Partial<CloneFilterConfigV3>;
  silhouette?: Partial<SilhouetteConfigV3>;
  impasto?: Partial<ImpastoConfigV3>;
  parametricTip?: Partial<ParametricTipConfigV3>;
  ribbonParticle?: Partial<RibbonParticleConfigV3>;
  dynamicSpring?: Partial<DynamicSpringConfig>;
  tangentNormal?: Partial<TangentNormalConfigV3>;
  gradientMapTip?: Partial<GradientMapTipConfigV3>;
  kubelkaWet?: Partial<KubelkaWetPaintConfigV3>;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export const DEFAULT_COLOR_SMUDGE_V3: ColorSmudgeConfigV3 = {
  smudgeRate: 0.72,
  smudgeRadius: 1.0,
  smudgeLength: 0.65,
  mode: 'smearing',
  colorRate: 0.35,
};

export const DEFAULT_BRISTLE_V3: BristleConfigV3 = {
  bristleCount: 14,
  stiffness: 0.55,
  spread: 0.9,
  inkDepletion: 0.35,
  randomness: 0.4,
};

export const DEFAULT_SKETCH_HATCH_V3: SketchHatchConfigV3 = {
  connectRadius: 34,
  lineDensity: 0.55,
  lineWeight: 0.16,
  hatchAngle: 45,
  hatchSpacing: 9,
  crossHatchLayers: 2,
};

export const DEFAULT_CLONE_FILTER_V3: CloneFilterConfigV3 = {
  sourceOffsetX: -48,
  sourceOffsetY: -48,
  aligned: true,
  filterKind: 'blur',
  filterStrength: 0.45,
};

export const DEFAULT_SILHOUETTE_V3: SilhouetteConfigV3 = {
  fillOpacity: 0.92,
  autoClose: true,
  edgeSoftness: 1,
  outlineWidth: 0,
};

export const DEFAULT_IMPASTO_V3: ImpastoConfigV3 = {
  depth: 0.65,
  lightAngle: 135,
  specular: 0.55,
  shadow: 0.5,
  ridge: 0.6,
};

export const DEFAULT_PARAMETRIC_TIP_V3: ParametricTipConfigV3 = {
  enabled: false,
  shape: 'circle',
  spikes: 5,
  spikeRatio: 0.48,
  fade: 0.15,
  noise: 0,
  hollow: 0,
  ratio: 1,
};

export const DEFAULT_RIBBON_PARTICLE_V3: RibbonParticleConfigV3 = {
  strandCount: 5,
  ribbonWidth: 1.4,
  twist: 0.4,
  waveAmp: 0.25,
  waveFreq: 1.2,
  particleCount: 8,
  particleSpread: 1.6,
  particleDrift: 0.35,
  particleSizeJitter: 0.55,
};

export const VALID_PAINTOP_MODES_V3: readonly PaintOpModeV3[] = [
  'standard',
  'color_smudge',
  'bristle',
  'sketch',
  'hatching',
  'clone',
  'filter',
  'silhouette',
  'impasto',
  'ribbon',
  'particle',
  'tangent_normal',
] as const;

export function normalizePaintOpModeV3(raw: unknown): PaintOpModeV3 {
  return typeof raw === 'string' && (VALID_PAINTOP_MODES_V3 as readonly string[]).includes(raw)
    ? (raw as PaintOpModeV3)
    : 'standard';
}

export interface NormalizedBrushEngineV3 {
  mode: PaintOpModeV3;
  colorSmudge: ColorSmudgeConfigV3;
  bristle: BristleConfigV3;
  sensorMatrix: SensorMatrixV3;
  sketchHatch: SketchHatchConfigV3;
  cloneFilter: CloneFilterConfigV3;
  silhouette: SilhouetteConfigV3;
  impasto: ImpastoConfigV3;
  parametricTip: ParametricTipConfigV3;
  ribbonParticle: RibbonParticleConfigV3;
  dynamicSpring: DynamicSpringConfig;
  tangentNormal: TangentNormalConfigV3;
  gradientMapTip: GradientMapTipConfigV3;
  kubelkaWet: KubelkaWetPaintConfigV3;
}

export function normalizeBrushEngineV3(raw?: Partial<BrushEngineV3Config> | null): NormalizedBrushEngineV3 {
  const r = raw ?? {};
  const cs = r.colorSmudge ?? {};
  const br = r.bristle ?? {};
  const sh = r.sketchHatch ?? {};
  const cf = r.cloneFilter ?? {};
  const si = r.silhouette ?? {};
  const im = r.impasto ?? {};
  const pt = r.parametricTip ?? {};
  const rp = r.ribbonParticle ?? {};
  const validFilter: LocalFilterBrushKindV3 =
    cf.filterKind === 'sharpen' || cf.filterKind === 'dodge' || cf.filterKind === 'burn' ||
    cf.filterKind === 'saturate' || cf.filterKind === 'desaturate' ? cf.filterKind : 'blur';
  const validShape: ParametricTipShapeV3 =
    pt.shape === 'square' || pt.shape === 'diamond' || pt.shape === 'star' ||
    pt.shape === 'polygon' || pt.shape === 'slit' ? pt.shape : 'circle';
  const layers = sh.crossHatchLayers === 1 || sh.crossHatchLayers === 3 ? sh.crossHatchLayers : 2;
  return {
    mode: normalizePaintOpModeV3(r.mode),
    colorSmudge: {
      smudgeRate: clamp(cs.smudgeRate ?? DEFAULT_COLOR_SMUDGE_V3.smudgeRate, 0, 1),
      smudgeRadius: clamp(cs.smudgeRadius ?? DEFAULT_COLOR_SMUDGE_V3.smudgeRadius, 0.25, 2.5),
      smudgeLength: clamp(cs.smudgeLength ?? DEFAULT_COLOR_SMUDGE_V3.smudgeLength, 0, 1),
      mode: cs.mode === 'dulling' ? 'dulling' : 'smearing',
      colorRate: clamp(cs.colorRate ?? DEFAULT_COLOR_SMUDGE_V3.colorRate, 0, 1),
    },
    bristle: {
      bristleCount: Math.round(clamp(br.bristleCount ?? DEFAULT_BRISTLE_V3.bristleCount, 4, 32)),
      stiffness: clamp(br.stiffness ?? DEFAULT_BRISTLE_V3.stiffness, 0, 1),
      spread: clamp(br.spread ?? DEFAULT_BRISTLE_V3.spread, 0.2, 2.0),
      inkDepletion: clamp(br.inkDepletion ?? DEFAULT_BRISTLE_V3.inkDepletion, 0, 1),
      randomness: clamp(br.randomness ?? DEFAULT_BRISTLE_V3.randomness, 0, 1),
    },
    sensorMatrix: r.sensorMatrix ?? {},
    sketchHatch: {
      connectRadius: clamp(sh.connectRadius ?? DEFAULT_SKETCH_HATCH_V3.connectRadius, 8, 120),
      lineDensity: clamp(sh.lineDensity ?? DEFAULT_SKETCH_HATCH_V3.lineDensity, 0.05, 1),
      lineWeight: clamp(sh.lineWeight ?? DEFAULT_SKETCH_HATCH_V3.lineWeight, 0.04, 0.5),
      hatchAngle: clamp(sh.hatchAngle ?? DEFAULT_SKETCH_HATCH_V3.hatchAngle, -180, 180),
      hatchSpacing: clamp(sh.hatchSpacing ?? DEFAULT_SKETCH_HATCH_V3.hatchSpacing, 3, 40),
      crossHatchLayers: layers,
    },
    cloneFilter: {
      sourceOffsetX: clamp(cf.sourceOffsetX ?? DEFAULT_CLONE_FILTER_V3.sourceOffsetX, -2048, 2048),
      sourceOffsetY: clamp(cf.sourceOffsetY ?? DEFAULT_CLONE_FILTER_V3.sourceOffsetY, -2048, 2048),
      aligned: cf.aligned !== false,
      filterKind: validFilter,
      filterStrength: clamp(cf.filterStrength ?? DEFAULT_CLONE_FILTER_V3.filterStrength, 0.05, 1),
    },
    silhouette: {
      fillOpacity: clamp(si.fillOpacity ?? DEFAULT_SILHOUETTE_V3.fillOpacity, 0.05, 1),
      autoClose: si.autoClose !== false,
      edgeSoftness: clamp(si.edgeSoftness ?? DEFAULT_SILHOUETTE_V3.edgeSoftness, 0, 16),
      outlineWidth: clamp(si.outlineWidth ?? DEFAULT_SILHOUETTE_V3.outlineWidth, 0, 8),
    },
    impasto: {
      depth: clamp(im.depth ?? DEFAULT_IMPASTO_V3.depth, 0.05, 1),
      lightAngle: ((im.lightAngle ?? DEFAULT_IMPASTO_V3.lightAngle) % 360 + 360) % 360,
      specular: clamp(im.specular ?? DEFAULT_IMPASTO_V3.specular, 0, 1),
      shadow: clamp(im.shadow ?? DEFAULT_IMPASTO_V3.shadow, 0, 1),
      ridge: clamp(im.ridge ?? DEFAULT_IMPASTO_V3.ridge, 0, 1),
    },
    parametricTip: {
      enabled: Boolean(pt.enabled),
      shape: validShape,
      spikes: Math.round(clamp(pt.spikes ?? DEFAULT_PARAMETRIC_TIP_V3.spikes, 3, 16)),
      spikeRatio: clamp(pt.spikeRatio ?? DEFAULT_PARAMETRIC_TIP_V3.spikeRatio, 0.15, 0.95),
      fade: clamp(pt.fade ?? DEFAULT_PARAMETRIC_TIP_V3.fade, 0, 1),
      noise: clamp(pt.noise ?? DEFAULT_PARAMETRIC_TIP_V3.noise, 0, 1),
      hollow: clamp(pt.hollow ?? DEFAULT_PARAMETRIC_TIP_V3.hollow, 0, 0.9),
      ratio: clamp(pt.ratio ?? DEFAULT_PARAMETRIC_TIP_V3.ratio, 0.1, 1),
    },
    ribbonParticle: {
      strandCount: Math.round(clamp(rp.strandCount ?? DEFAULT_RIBBON_PARTICLE_V3.strandCount, 2, 10)),
      ribbonWidth: clamp(rp.ribbonWidth ?? DEFAULT_RIBBON_PARTICLE_V3.ribbonWidth, 0.4, 3),
      twist: clamp(rp.twist ?? DEFAULT_RIBBON_PARTICLE_V3.twist, 0, 2),
      waveAmp: clamp(rp.waveAmp ?? DEFAULT_RIBBON_PARTICLE_V3.waveAmp, 0, 1),
      waveFreq: clamp(rp.waveFreq ?? DEFAULT_RIBBON_PARTICLE_V3.waveFreq, 0.2, 4),
      particleCount: Math.round(clamp(rp.particleCount ?? DEFAULT_RIBBON_PARTICLE_V3.particleCount, 1, 24)),
      particleSpread: clamp(rp.particleSpread ?? DEFAULT_RIBBON_PARTICLE_V3.particleSpread, 0.2, 4),
      particleDrift: clamp(rp.particleDrift ?? DEFAULT_RIBBON_PARTICLE_V3.particleDrift, 0, 1),
      particleSizeJitter: clamp(rp.particleSizeJitter ?? DEFAULT_RIBBON_PARTICLE_V3.particleSizeJitter, 0, 1),
    },
    dynamicSpring: normalizeDynamicSpringV3(r.dynamicSpring ?? DEFAULT_DYNAMIC_SPRING_V3),
    tangentNormal: normalizeTangentNormalV3(r.tangentNormal ?? DEFAULT_TANGENT_NORMAL_V3),
    gradientMapTip: normalizeGradientMapTipV3(r.gradientMapTip ?? DEFAULT_GRADIENT_MAP_TIP_V3),
    kubelkaWet: normalizeKubelkaWetPaintV3(r.kubelkaWet ?? DEFAULT_KUBELKA_WET_PAINT_V3),
  };
}

export function isEngineV3Active(raw?: Partial<BrushEngineV3Config> | null): boolean {
  if (!raw) return false;
  if (raw.mode && raw.mode !== 'standard') return true;
  if (raw.parametricTip?.enabled) return true;
  if (raw.gradientMapTip?.enabled) return true;
  if (raw.kubelkaWet?.enabled) return true;
  if (raw.sensorMatrix && Object.keys(raw.sensorMatrix).length > 0) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 3. Multi-Sensor Curve Matrix Evaluator
// ---------------------------------------------------------------------------

export interface SensorInputV3 {
  pressure: number;
  tilt: number;
  velocity: number;
  /** Distance travelled along stroke normalized [0..1] (e.g. dist / 500) */
  distance: number;
  /** Fade progression [0..1] (1 at start -> 0 as distance approaches fade length) */
  fade: number;
  random: number;
  /** Normalized drawing angle [0..1] mapped from [-PI..PI] */
  angle: number;
  /** Barrel rotation, one turn = [0..1] */
  twist?: number;
  /** Which way the pen leans [0..1] mapped from [-PI..PI] */
  tiltDirection?: number;
  /** Time since the stroke began [0..1], 1 after STROKE_TIME_FULL_MS */
  time?: number;
  /** One random value kept for the whole stroke */
  strokeRandom?: number;
}

/** How long a stroke takes to run the 'time' source from 0 to 1 */
export const STROKE_TIME_FULL_MS = 2000;

const STROKE_SENSOR_SOURCES: readonly SensorSourceV3[] = ['twist', 'tiltDirection', 'time', 'strokeRandom'];

/** True when any enabled binding listens to the pen's barrel, lean direction, stroke time or stroke random */
export function usesStrokeSensors(matrix: SensorMatrixV3 | undefined): boolean {
  return Object.values(matrix ?? {}).some((channel) => channel?.bindings?.some(
    (b) => b.enabled && b.strength > 0 && STROKE_SENSOR_SOURCES.includes(b.source),
  ));
}

export function evaluateSensorMatrixChannel(
  matrix: SensorMatrixV3 | undefined,
  target: SensorTargetV3,
  input: SensorInputV3,
  fallback = 1,
): number {
  const ch = matrix?.[target];
  if (!ch || !ch.bindings || ch.bindings.length === 0) return fallback;
  const active = ch.bindings.filter((b) => b.enabled && b.strength > 0);
  if (active.length === 0) return fallback;

  let acc = ch.combine === 'add' ? 0 : ch.combine === 'max' ? 0 : 1;
  for (let i = 0; i < active.length; i++) {
    const b = active[i];
    let rawVal = input[b.source] ?? 1;
    rawVal = clamp(rawVal, 0, 1);
    if (b.invert) rawVal = 1 - rawVal;
    const curved = evaluateChannelCurve(b.curve, rawVal);
    const weighted = 1 - b.strength + b.strength * curved;
    if (i === 0 && (ch.combine === 'min' || ch.combine === 'max')) {
      acc = weighted;
    } else if (ch.combine === 'multiply') {
      acc *= weighted;
    } else if (ch.combine === 'add') {
      acc += weighted * (1 / active.length);
    } else if (ch.combine === 'min') {
      acc = Math.min(acc, weighted);
    } else if (ch.combine === 'max') {
      acc = Math.max(acc, weighted);
    }
  }
  const floor = clamp(ch.minFloor ?? 0, 0, 1);
  return floor + (1 - floor) * clamp(acc, 0, 1);
}

// ---------------------------------------------------------------------------
// 2. Physical Bristle Oil Sub-Stamp Generator
// ---------------------------------------------------------------------------

export interface BristleStrandSample {
  x: number;
  y: number;
  size: number;
  alpha: number;
  angle: number;
  hueOffset: number;
}

function detHash(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function generateBristleStrands(
  x: number,
  y: number,
  size: number,
  alpha: number,
  angle: number,
  pressure: number,
  strokeDistancePx: number,
  cfg: BristleConfigV3,
): BristleStrandSample[] {
  const count = cfg.bristleCount;
  const normal = angle + Math.PI / 2;
  const cosN = Math.cos(normal);
  const sinN = Math.sin(normal);
  const cosT = Math.cos(angle);
  const sinT = Math.sin(angle);
  // Pressure splays bristles wider when stiffness is lower
  const splay = cfg.spread * (0.65 + (1 - cfg.stiffness) * 0.65 * pressure);
  const halfSpan = size * 0.48 * splay;
  const out: BristleStrandSample[] = [];

  for (let i = 0; i < count; i++) {
    const u = count > 1 ? (i / (count - 1)) * 2 - 1 : 0; // -1..1
    const h1 = detHash(i * 19.3 + 1.7);
    const h2 = detHash(i * 41.1 + 7.3);
    const h3 = detHash(i * 83.7 + 13.9);

    const lateralJitter = (h1 - 0.5) * 2 * cfg.randomness * (halfSpan / Math.max(2, count * 0.5));
    const lateral = u * halfSpan + lateralJitter;
    // Slight trailing lag along stroke tangent depending on bristle stiffness
    const lag = -(1 - cfg.stiffness) * size * 0.22 * (0.4 + 0.6 * Math.abs(u)) * (0.7 + h2 * 0.6);

    // Individual bristle ink depletion over stroke distance
    const bristleCapacity = 160 + h3 * 520;
    const depletion = Math.exp(-(strokeDistancePx * cfg.inkDepletion) / bristleCapacity);
    const edgeFade = 1 - 0.25 * u * u;
    const strandAlpha = clamp(alpha * edgeFade * depletion * (0.75 + 0.35 * h2), 0.02, 1);
    const strandSize = Math.max(1.1, (size / Math.sqrt(count)) * (0.58 + 0.45 * h1));

    out.push({
      x: x + cosN * lateral + cosT * lag,
      y: y + sinN * lateral + sinT * lag,
      size: strandSize,
      alpha: strandAlpha,
      angle,
      hueOffset: (h3 - 0.5) * 0.04,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 8. Parametric Tip Generator (Procedural Alpha Mask)
// ---------------------------------------------------------------------------

export function generateParametricTipAlpha(
  resolution: number,
  cfg: ParametricTipConfigV3,
): Uint8Array {
  const res = Math.max(16, Math.min(256, Math.round(resolution)));
  const data = new Uint8Array(res * res);
  const cx = (res - 1) * 0.5;
  const cy = (res - 1) * 0.5;
  const maxR = res * 0.47;
  const ratio = clamp(cfg.ratio, 0.1, 1);
  const spikes = Math.max(3, Math.round(cfg.spikes));
  const innerRatio = clamp(cfg.spikeRatio, 0.15, 0.95);
  const fade = clamp(cfg.fade, 0.02, 1);
  const hollow = clamp(cfg.hollow, 0, 0.9);
  const noiseAmt = clamp(cfg.noise, 0, 1);

  for (let py = 0; py < res; py++) {
    const ny = (py - cy) / (maxR * ratio);
    for (let px = 0; px < res; px++) {
      const nx = (px - cx) / maxR;
      const r = Math.hypot(nx, ny);
      const theta = Math.atan2(ny, nx);
      let boundary = 1;

      if (cfg.shape === 'square') {
        const linf = Math.max(Math.abs(nx), Math.abs(ny));
        boundary = r > 1e-6 ? r / Math.max(1e-6, linf) : 1;
      } else if (cfg.shape === 'diamond') {
        const l1 = Math.abs(nx) + Math.abs(ny);
        boundary = r > 1e-6 ? r / Math.max(1e-6, l1) : 1;
      } else if (cfg.shape === 'slit') {
        const slit = Math.hypot(nx, ny * 3.4);
        boundary = r > 1e-6 ? r / Math.max(1e-6, slit) : 1;
      } else if (cfg.shape === 'polygon') {
        const sector = (Math.PI * 2) / spikes;
        const a = ((theta % sector) + sector) % sector - sector * 0.5;
        boundary = Math.cos(sector * 0.5) / Math.max(0.2, Math.cos(a));
      } else if (cfg.shape === 'star') {
        const sector = (Math.PI * 2) / spikes;
        const a = ((theta % sector) + sector) % sector;
        const half = sector * 0.5;
        const frac = a <= half ? a / half : (sector - a) / half;
        // Linear interpolation between outer spike (1.0) and valley (innerRatio)
        boundary = 1 - (1 - innerRatio) * frac;
      }

      if (noiseAmt > 0) {
        const n = detHash(Math.floor(px * 0.7) * 37.3 + Math.floor(py * 0.7) * 91.7) - 0.5;
        boundary += n * 0.35 * noiseAmt;
      }

      const normDist = r / Math.max(0.05, boundary);
      let cov = 0;
      if (normDist < 1) {
        const inner = Math.max(0, 1 - fade);
        if (normDist <= inner) {
          cov = 1;
        } else {
          const t = (normDist - inner) / Math.max(1e-4, 1 - inner);
          cov = 1 - t * t * (3 - 2 * t);
        }
        if (hollow > 0 && normDist < hollow) {
          const hEdge = Math.max(0, hollow - fade * 0.35);
          if (normDist <= hEdge) {
            cov = 0;
          } else {
            const ht = (normDist - hEdge) / Math.max(1e-4, hollow - hEdge);
            cov *= ht * ht * (3 - 2 * ht);
          }
        }
      }
      data[py * res + px] = Math.round(clamp(cov, 0, 1) * 255);
    }
  }
  return data;
}

// ---------------------------------------------------------------------------
// 9. Ribbon Strands & Particle Spray Generators
// ---------------------------------------------------------------------------

export interface SubDabSample {
  x: number;
  y: number;
  size: number;
  alpha: number;
  angle: number;
}

export function generateRibbonSubDabs(
  x: number,
  y: number,
  size: number,
  alpha: number,
  angle: number,
  strokeDistancePx: number,
  cfg: RibbonParticleConfigV3,
): SubDabSample[] {
  const strands = cfg.strandCount;
  const normal = angle + Math.PI / 2;
  const phase = strokeDistancePx * 0.04 * cfg.waveFreq;
  const twistScale = Math.cos(strokeDistancePx * 0.025 * cfg.twist);
  const span = size * 0.5 * cfg.ribbonWidth * (0.25 + 0.75 * Math.abs(twistScale));
  const waveOffset = Math.sin(phase) * size * 0.35 * cfg.waveAmp;
  const out: SubDabSample[] = [];
  for (let i = 0; i < strands; i++) {
    const u = strands > 1 ? (i / (strands - 1)) * 2 - 1 : 0;
    const offset = u * span + waveOffset;
    const strandSize = Math.max(1.2, (size * 0.42) / Math.sqrt(strands));
    out.push({
      x: x + Math.cos(normal) * offset,
      y: y + Math.sin(normal) * offset,
      size: strandSize,
      alpha: clamp(alpha * (0.7 + 0.3 * (1 - Math.abs(u))), 0.05, 1),
      angle,
    });
  }
  return out;
}

export function generateParticleSubDabs(
  x: number,
  y: number,
  size: number,
  alpha: number,
  angle: number,
  dabIndex: number,
  cfg: RibbonParticleConfigV3,
): SubDabSample[] {
  const out: SubDabSample[] = [];
  const count = cfg.particleCount;
  const maxR = size * 0.65 * cfg.particleSpread;
  const driftX = Math.cos(angle) * size * 0.4 * cfg.particleDrift;
  const driftY = Math.sin(angle) * size * 0.4 * cfg.particleDrift;
  for (let i = 0; i < count; i++) {
    const seed = dabIndex * 97.13 + i * 31.71;
    const r = Math.sqrt(detHash(seed + 1.1)) * maxR;
    const theta = detHash(seed + 2.3) * Math.PI * 2;
    const sj = 1 - cfg.particleSizeJitter * detHash(seed + 3.7) * 0.8;
    const pSize = Math.max(1, size * 0.28 * sj);
    const radialFade = 1 - 0.55 * (r / Math.max(1, maxR));
    out.push({
      x: x + Math.cos(theta) * r + driftX * detHash(seed + 4.9),
      y: y + Math.sin(theta) * r + driftY * detHash(seed + 5.3),
      size: pSize,
      alpha: clamp(alpha * radialFade * (0.55 + 0.45 * detHash(seed + 6.1)), 0.04, 1),
      angle: theta,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Hatching Line Segment Generator
// ---------------------------------------------------------------------------

export interface HatchSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  alpha: number;
}

export function generateHatchSegments(
  x: number,
  y: number,
  size: number,
  alpha: number,
  pressure: number,
  cfg: SketchHatchConfigV3,
): HatchSegment[] {
  const out: HatchSegment[] = [];
  const radius = Math.max(2, size * 0.5);
  const spacing = Math.max(2.5, cfg.hatchSpacing * (1.25 - 0.55 * pressure));
  const width = Math.max(0.8, size * cfg.lineWeight * 0.35);
  const baseRad = (cfg.hatchAngle * Math.PI) / 180;
  const layerAngles =
    cfg.crossHatchLayers === 1
      ? [baseRad]
      : cfg.crossHatchLayers === 2
        ? [baseRad, baseRad + Math.PI / 2]
        : [baseRad, baseRad + Math.PI / 3, baseRad + (Math.PI * 2) / 3];

  for (let l = 0; l < layerAngles.length; l++) {
    // Higher pressure progressively engages cross-hatch layers
    if (l === 1 && pressure < 0.35) continue;
    if (l === 2 && pressure < 0.65) continue;
    const theta = layerAngles[l];
    const cosA = Math.cos(theta);
    const sinA = Math.sin(theta);
    const cosN = -sinA;
    const sinN = cosA;
    // Project brush center onto normal axis to align hatch lines to world canvas grid
    const centerProj = x * cosN + y * sinN;
    const startK = Math.ceil((centerProj - radius) / spacing);
    const endK = Math.floor((centerProj + radius) / spacing);
    for (let k = startK; k <= endK; k++) {
      const offset = k * spacing - centerProj;
      const halfChord = Math.sqrt(Math.max(0, radius * radius - offset * offset));
      if (halfChord < 1) continue;
      const mx = x + cosN * offset;
      const my = y + sinN * offset;
      out.push({
        x0: mx - cosA * halfChord,
        y0: my - sinA * halfChord,
        x1: mx + cosA * halfChord,
        y1: my + sinA * halfChord,
        width,
        alpha: clamp(alpha * (l === 0 ? 0.85 : 0.65), 0.05, 1),
      });
    }
  }
  return out;
}
