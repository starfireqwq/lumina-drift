import {
  Assets,
  BufferImageSource,
  Container,
  Graphics,
  Rectangle,
  Renderer,
  RenderTexture,
  Sprite,
  Texture,
  TilingSprite,
} from 'pixi.js';
import 'pixi.js/advanced-blend-modes';
import type { StrokeBlendMode } from '@atelier/shared';
import { SampledTipCoverage } from './sampledTipCoverage';
import { PaperGrain } from './paperGrain';
import { StrokeBlend } from './strokeBlend';
import { strokeBlendMode } from './strokeBlendOptions';
import type { BrushTarget, Rect } from './LayerManager';
import { readFloatRegion16 } from './TileEngine';
import {
  bytesLEToRgba16, rgba16ToRgba8,
  applyGradientMapToTipRgba,
  blendPigmentColors,
  computeWetEdgeParams,
  evaluateColorDynamics,
  evaluateDynamicChannel,
  hasActiveDynamicSource,
  evaluateSensorMatrixChannel,
  generateBristleStrands,
  generateHatchSegments,
  generateParametricTipAlpha,
  generateParticleSubDabs,
  generateRibbonSubDabs,
  hslToRgb,
  isEngineV3Active,
  nextStrokeVelocity,
  normalizeBrushEngineV3,
  getSelectionMaskFactor, type SelectionMaskData,
  hasActiveColorDynamics,
  hexToRgb,
  MIN_BRUSH_SPACING,
  PressureCurveConfig,
  PressureCurveType,
  renderTangentNormalStampRgba,
  RgbColor,
  rgbToHex,
  rgbToHsl,
  samplePaperGrainHeight,
  selectBrushTipIndex,
  stepKubelkaWetMix,
  stepPigmentReservoir,
  type BrushColorDynamicsConfig,
  type BrushDynamicsConfig,
  type BrushEngineV3Config,
  type BrushMixMode,
  type BrushTextureBlendMode,
  type BrushTipPlayMode,
  type DualBrushBlendMode,
  type DualTipShape,
  type GradientMapTipConfigV3,
  type ParametricTipConfigV3,
  type PigmentBlendModel,
  type StabilizerConfigV3,
  type StabilizerMode,
  type StrokeEndingStyle,
  type StrokeTaperConfig,
  type TangentNormalConfigV3,
  type SensorInputV3,
  INFINITE_WORLD_COORD_LIMIT,
  type StrokeSensorSource,
} from '@atelier/shared';
import { RulerManager } from './RulerManager';
import { computeBrushPreviewDabs, DEFAULT_BRUSH_PROPERTIES } from './brushPreviewProfile';
import { wrapCoord } from './wrapAround';
import { detectConstrainedDevice, queryMaxTextureSize } from './gpuProfile';
import { compensatedEdgeCoverage, quantizeAntiAliasProfile, type AntiAliasLevel } from './antiAliasProfile';
import { grainRuns, softTextureStrength } from './softTexture';
import { MARKER_COLOR_BLEND, markerColorBlendFactors } from './markerBlend';

export type { AntiAliasLevel } from './antiAliasProfile';
export type EraserMode = 'hard' | 'soft';

export interface BrushProperties {
  size: number;
  minSize: number;
  color: string;
  secondaryColor?: string; // 背景色 (預設 #FFFFFF)
  opacity: number;
  flow: number;
  hardness: number; // 0.0 to 1.0
  strokeBlendMode?: StrokeBlendMode;
  antiAlias?: AntiAliasLevel; // 消除鋸齒：無 / 弱 / 中 / 強
  spacing: number; // 0.02 to 1.5
  isEraser: boolean;
  /** Preserve current brush tip, texture & v3 geometry while erasing alpha channel */
  transparentErase?: boolean;
  eraserMode?: EraserMode;
  stabilizerLevel: number;
  /** 4-mode stabilizer v3: light | weighted | pulled_string | streamline */
  stabilizerMode?: StabilizerMode;
  stabilizerConfig?: Partial<StabilizerConfigV3>;
  /** 依速度調整: fast strokes ease towards stabilizerFastLevel, slow ones keep stabilizerLevel */
  stabilizerSpeedAdaptive?: boolean;
  stabilizerFastLevel?: number;
  /** Ending taper style for Brush Pipeline v3 */
  strokeEndingStyle?: StrokeEndingStyle;
  /** Brush Engine v3 advanced PaintOp configuration (9 engines) */
  engineV3?: BrushEngineV3Config;
  /** 像素完美: 1 px aliased lines drop their L-corner pixels */
  pixelPerfect?: boolean;
  scatter: number;
  customBrushUrl?: string | null;
  brushType?: 'brush' | 'pencil' | 'pen' | 'airbrush';
  // Phase 4: Pressure curve & realistic paint blending
  pressureCurve?: PressureCurveType | PressureCurveConfig;
  colorMixing?: number; // 0.0 to 1.0 (混色度)
  paintAmount?: number; // 0.0 to 1.0 (水分 / 顏料量)
  snapToRuler?: boolean; // 吸附至尺規與輔助線
  // Brush engine (CSP / Krita style); all optional, off by default
  textureDensity?: number; // 紙紋強度 0–1: paper grain fixed to the canvas eats into the stroke
  textureScale?: number; // 紙紋大小 0.5–4
  textureInvert?: boolean; // 反轉紙紋明暗
  textureSoft?: boolean; // 柔和紋理: grain strength follows pressure (light = almost smooth, firm = full grain)
  textureDepthMin?: number; // 紙紋最淺 0–1: with 柔和紋理, how much grain is left at the lightest touch
  textureDepthResponse?: number; // 紙紋壓感曲線 0.25–4 (1 = as before): above 1 saves the grain for firm strokes
  textureMovement?: number; // 紙紋跟著筆畫 0–1: 0 = lies still like paper, 1 = dragged along with the tip
  textureEraserInvert?: boolean; // 橡皮擦自動反轉紙紋: erasing with this brush uses the inverted grain
  /**
   * 馬克筆混合: opacity and flow only cap how opaque the stroke gets (overlapping dabs never build
   * up past it); the colour itself moves to the brush colour as if at full strength, so going over
   * existing paint recolours it cleanly. Respects alpha lock (then it only recolours).
   */
  markerMode?: boolean;
  /** 保留筆尖原色: a custom tip paints with its own colours (a colour stamp) instead of the brush colour */
  tipKeepColor?: boolean;
  textureBlendMode?: BrushTextureBlendMode; // 紙紋混合模式：subtract / multiply / overlay
  customTextureUrl?: string | null; // 自訂或匯入的紙紋貼圖
  dualBrush?: boolean; // 雙重筆刷: the stroke only shows where a second, scattered tip also lands
  dualSize?: number; // second tip size as a share of the main tip, 0.1–1
  dualSpacing?: number;
  dualScatter?: number; // how far the second tips scatter, 0–2
  dualTipShape?: DualTipShape;
  dualTipUrl?: string | null; // 雙重筆刷自訂副筆尖貼圖
  dualBlendMode?: DualBrushBlendMode;
  tipUrls?: string[];
  tipPlayMode?: BrushTipPlayMode;
  colorDynamics?: BrushColorDynamicsConfig;
  hueJitter?: number; // 顏色抖動 0–1 per dab
  satJitter?: number;
  valJitter?: number;
  fgBgMix?: number; // 主色↔副色混色強度 0–1
  angleMode?: 'direction' | 'pen' | 'fixed'; // tip angle: follow the stroke, the pen (twist / tilt direction), or fixed
  tipAngle?: number; // degrees, added to the mode's angle
  roundness?: number; // 圓度 0.1–1 (1 = round): a flat tip shows the angle
  airbrushBuildUp?: number; // 停住持續噴 0–1 (airbrush only): how fast paint builds up while the pen rests
  dabCount?: number; // 噴點數量 1–16: stamps landing at each step
  scatterBoth?: boolean; // 沿筆畫散佈: scatter along the stroke as well as across it
  flipX?: boolean; // 隨機翻轉筆尖: each stamp is mirrored left-right / top-bottom half of the time
  flipY?: boolean;
  tiltSize?: number; // 0–1: tilting the pen widens the tip (pencil side)
  colorStretch?: number; // 延展 0–1: picked-up colour keeps smearing further along the stroke
  mixMode?: BrushMixMode; // 混色模式：blend / smudge / dilute
  wetEdges?: boolean; // 水彩濕邊緣效果
  wetEdgeStrength?: number;
  wetEdgeWidth?: number;
  wetEdgeDarkness?: number;
  pigmentBlendMode?: PigmentBlendModel;
  pigmentStrength?: number;
  chargeDepletion?: number;
  dynamics?: BrushDynamicsConfig; // 細項動態控制（大小／不透明度／流量／角度／散佈／主副色）
  strokeTaper?: StrokeTaperConfig; // 起收筆自動收尖（enabled 也是筆劃後修正的總開關）
  postCorrection?: number; // 筆劃後修正 0–10
}

const TIP_BUCKETS = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256] as const;
const AIRBRUSH_SCRATCH_LIMIT = 2048;
/** Stroke shadow tiles: 256² rgba16float = 512 KB each; 160 tiles ≈ 80 MB covers a 3000 px wide sweep */
const SHADOW_TILE = 256;
const SHADOW_TILE_BUDGET = 160;
const SHADOW_POOL_LIMIT = 24;

interface CachedTipEntry {
  texture: Texture;
  scaleRatio: number;
}

type ProceduralDualTip = Exclude<DualTipShape, 'same' | 'custom'>;

function createStrokeState() {
  return {
    strokeDabIndex: 0,
    lastTipIndex: -1,
    strokeDistancePx: 0,
    lastDabPos: null as { x: number; y: number } | null,
    dualDistanceAcc: 0,
    dualStamped: false,
    strokeRandH: Math.random(),
    strokeRandS: Math.random(),
    strokeRandL: Math.random(),
    strokeRandMix: Math.random(),
    /** B2: smoothed stroke speed for color dynamics, read from how far each batch of dabs travels */
    velocity: 0,
    velocityBatchAt: 0,
    velocityBatchDistance: 0,
    sensors: undefined as Pick<SensorInputV3, StrokeSensorSource> | undefined,
    reservoirColor: null as RgbColor | null,
    smudgeSampled: false,
    mixerTileCache: new Map<string, Uint8Array | null>(),
    /** Brush Engine v3 per-stroke history & anchors */
    sketchHistory: [] as Array<{ x: number; y: number }>,
    silhouettePoints: [] as Array<{ x: number; y: number }>,
    cloneStrokeAnchor: null as { x: number; y: number } | null,
  };
}

function pickTipBucket(diameter: number): number {
  const d = Math.max(4, diameter);
  for (let i = 0; i < TIP_BUCKETS.length; i++) {
    if (TIP_BUCKETS[i] >= d) return TIP_BUCKETS[i];
  }
  return 256;
}

function hash2D(ix: number, iy: number, seed: number): number {
  const h = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453123;
  return h - Math.floor(h);
}

function valueNoise2D(px: number, py: number, seed: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export interface GeneratedPencilTipPixels {
  bucket: number;
  texSize: number;
  scaleRatio: number;
  data: Uint8ClampedArray;
}

const PENCIL_EDGE_RAMP = false as boolean;

function getTextureAntiAliasRamp(
  antiAlias: AntiAliasLevel,
  targetDiameter: number,
  rPix: number,
  spacingRatio: number,
  hardnessSpan: number,
) {
  const profile = quantizeAntiAliasProfile(antiAlias, targetDiameter, spacingRatio);
  if (!profile) return null;
  const halfWidth = profile.halfWidthRatio * rPix;
  if (halfWidth * 2 <= hardnessSpan) return null;
  return {
    innerR: rPix - halfWidth,
    outerR: rPix + halfWidth,
    dabStep: profile.spacingRatio * 2 * rPix,
    gutter: Math.max(2, Math.ceil(halfWidth + 1)),
    cacheKey: `:${profile.cacheKey}`,
  };
}

function getPencilTipGeometry(
  hardness: number,
  antiAlias: AntiAliasLevel,
  targetDiameter: number,
  spacingRatio: number,
) {
  const isBinary = antiAlias === 'none';
  const quantizedHardness = Math.round(hardness * 20) / 20;
  const bucket = isBinary
    ? Math.max(1, Math.min(256, Math.round(targetDiameter)))
    : Math.max(16, pickTipBucket(targetDiameter));
  const rPix = bucket * 0.5;
  const aaPx =
    antiAlias === 'none'
      ? 0
      : antiAlias === 'weak'
        ? 0.6
        : antiAlias === 'medium'
          ? 1.0
          : 1.4;
  const softBand = rPix * (1 - quantizedHardness) * 0.85;
  const innerR = Math.max(0, rPix - Math.max(aaPx * 0.5, softBand));
  const outerR = rPix + aaPx * 0.5;
  const span = Math.max(1e-4, outerR - innerR);
  const hardnessSpan = softBand > aaPx * 0.5 ? span : 0;
  // Pencil keeps its narrow edge so light strokes keep paper tooth contrast; the wide ramp is for round ink tips.
  const ramp = PENCIL_EDGE_RAMP ? getTextureAntiAliasRamp(antiAlias, targetDiameter, rPix, spacingRatio, hardnessSpan) : null;
  const texSize = isBinary ? bucket : bucket + 2 * (ramp?.gutter ?? 2);
  const cacheKey = `${bucket}:${quantizedHardness}:${antiAlias}${ramp?.cacheKey ?? ''}`;
  return { isBinary, bucket, texSize, rPix, innerR, outerR, span, ramp, cacheKey };
}

/**
 * Pure procedural graphite pencil tip generator (zero DOM dependency for deterministic testing).
 * Uses 3-octave coherent 2D Value Noise paper grain and full-saturation peaks so light strokes show tooth
 * while heavy strokes stack to solid darks.
 */
export function generatePencilTipPixels(
  hardness: number,
  antiAlias: AntiAliasLevel = 'medium',
  targetDiameter = 64,
  spacingRatio = 1,
): GeneratedPencilTipPixels {
  return rasterizePencilTip(getPencilTipGeometry(hardness, antiAlias, targetDiameter, spacingRatio));
}

function rasterizePencilTip(geometry: ReturnType<typeof getPencilTipGeometry>): GeneratedPencilTipPixels {
  const { isBinary, bucket, texSize, rPix, innerR, outerR, span, ramp } = geometry;
  const center = texSize / 2;
  const data = new Uint8ClampedArray(texSize * texSize * 4);
  const s = Math.max(1, bucket / 24);
  const grainOffset = isBinary ? 0 : (texSize - bucket) / 2 - 2;

  for (let y = 0; y < texSize; y++) {
    for (let x = 0; x < texSize; x++) {
      const dist = Math.hypot(x + 0.5 - center, y + 0.5 - center);
      let alpha = 0;
      if (dist <= (ramp?.outerR ?? outerR)) {
        if (isBinary) {
          alpha = dist <= rPix ? 1.0 : 0;
        } else if (ramp) {
          alpha = compensatedEdgeCoverage(dist, ramp.innerR, ramp.outerR, ramp.dabStep);
        } else if (dist <= innerR) {
          alpha = 1.0;
        } else {
          const t = (dist - innerR) / span;
          alpha = 1.0 - t * t * (3 - 2 * t);
        }

        const grainX = x - grainOffset;
        const grainY = y - grainOffset;
        const gx = grainX / s;
        const gy = grainY / s;
        const gCoarse = valueNoise2D(gx * 0.55, gy * 0.55, 1.3);
        const gMed = valueNoise2D(gx * 1.35, gy * 1.35, 4.7);
        const gFine = valueNoise2D(grainX * 1.85, grainY * 1.85, 9.1);
        const grain = gCoarse * 0.42 + gMed * 0.36 + gFine * 0.22;
        const norm = Math.max(0, Math.min(1, (grain - 0.32) / 0.34));
        const toothMask = 0.04 + 0.96 * (norm * norm * (3 - 2 * norm));
        alpha *= toothMask;
        if (isBinary) alpha = alpha >= 0.42 ? 1.0 : 0.0;
      }

      const idx = (y * texSize + x) * 4;
      const aVal = Math.max(0, Math.min(255, Math.round(alpha * 255)));
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = aVal;
    }
  }

  return { bucket, texSize, scaleRatio: texSize / bucket, data };
}

export function brushWorldBounds(width: number, height: number, infinite: boolean) {
  const minWorld = infinite ? -INFINITE_WORLD_COORD_LIMIT : 0;
  const maxWorldX = infinite ? INFINITE_WORLD_COORD_LIMIT : width;
  const maxWorldY = infinite ? INFINITE_WORLD_COORD_LIMIT : height;
  return { minWorld, maxWorldX, maxWorldY };
}

export function clipBrushBox(minX: number, minY: number, maxX: number, maxY: number,
  { minWorld, maxWorldX, maxWorldY }: ReturnType<typeof brushWorldBounds>) {
  const x = Math.max(minWorld, Math.floor(minX));
  const y = Math.max(minWorld, Math.floor(minY));
  const w = Math.max(0, Math.min(maxWorldX, Math.ceil(maxX)) - x);
  const h = Math.max(0, Math.min(maxWorldY, Math.ceil(maxY)) - y);
  return { x, y, w, h };
}

export class BrushRenderer {
  private renderer: Renderer;
  private currentProperties: BrushProperties = { ...DEFAULT_BRUSH_PROPERTIES };

  // Cached procedural tips by bucket, hardness, anti-alias level and active edge ramp.
  private defaultTipTextures = new Map<string, CachedTipEntry>();
  private pencilTipTextures = new Map<string, CachedTipEntry>();
  private customTipTexture: Texture | null = null;
  private customTipUrlLoaded: string | null = null;
  private tipRequest = 0;
  private multiTipTextures: Array<{ url: string; texture: Texture }> = [];
  private multiTipKey = '[]';
  private multiTipRequest = 0;
  private multiTipLoad: Promise<void> | null = null;
  private customPaperTexture: Texture | null = null;
  private customPaperTextureInverted: Texture | null = null;
  private customPaperUrlLoaded: string | null = null;
  private paperRequest = 0;
  private paperTextureInverted: Texture | null = null;
  private dualTipTexture: Texture | null = null;
  private dualTipUrlLoaded: string | null = null;
  private dualTipRequest = 0;
  private proceduralDualTips = new Map<ProceduralDualTip, Texture>();

  // Stamping batch container and sprite pool for zero-GC ultra-fast stamping
  private stampBatch = new Container();
  private spritePool: Sprite[] = [];
  private maskGraphic: Graphics | null = null;

  // Active selection mask for clamping brush rendering
  private activeSelectionMask: Uint8Array | SelectionMaskData | null = null;
  private infiniteMode = false;
  private canvasWidth: number = 2048;
  private canvasHeight: number = 2048;

  // Wet paint state & lazy sparse tile CPU cache for non-blocking color mixing
  private strokeState = createStrokeState();
  /** Moving grain: the short run of a batch being stamped now, and how far its grain has moved */
  private grainRun: { first: boolean; x: number; y: number } | null = null;
  private mixerTileReader: ((col: number, row: number) => Uint8Array | null) | null = null;
  private maskUploadBytes: Uint8Array | null = null;

  // Brush-engine scratch buffers: the batch is drawn here first when texture / dual brush / selection mask shape it
  private scratchRT: RenderTexture | null = null;
  private airbrushRT: RenderTexture | null = null;
  /**
   * Stroke shadow (soft brushes): a float copy of the layer pixels the stroke touches, so every
   * batch blends at full precision and the layer receives a single rounding of the exact result.
   * Compositing each batch straight onto 8-bit pixels rounds again and again: faint dab edges stall
   * and leave the visible rings / steps CSP-style airbrushes do not have.
   */
  private blendTiles?: StrokeBlend;
  private shadowKey: string | null = null;
  private shadowActiveKey: string | null = null;
  private shadowDisabled = false;
  private readonly shadowTiles = new Map<string, RenderTexture>();
  private readonly shadowPool: RenderTexture[] = [];
  private readonly supportsFloatColorBuffer: boolean;
  private readonly scratchLimit: number;
  private paperPass?: PaperGrain;
  private paperRT: RenderTexture | null = null;
  private dualRT: RenderTexture | null = null;
  private dualBatch = new Container();
  private dualSpritePool: Sprite[] = [];
  private wetRimRT: RenderTexture | null = null;
  private wetBatch = new Container();
  private wetSpritePool: Sprite[] = [];
  private effectBatch = new Container();
  private effectSprite = this.effectBatch.addChild(new Sprite());
  private paperTexture: Texture | null = null;
  private composite = new Container();
  private previewMode = false;
  /** Brush Engine v3 procedural parametric tip cache & reusable vector overlay graphics */
  private readonly sampledTips = new SampledTipCoverage();
  private parametricTipCache = new Map<string, Texture>();
  private tangentNormalTipCache = new Map<string, Texture>();
  private gradientMapTipCache = new Map<string, Texture>();
  private v3Graphics = new Graphics();

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    this.scratchLimit = Math.min(queryMaxTextureSize(renderer), detectConstrainedDevice().isConstrained ? 1024 : AIRBRUSH_SCRATCH_LIMIT);
    const gl = (renderer as { gl?: WebGLRenderingContext | WebGL2RenderingContext }).gl;
    this.supportsFloatColorBuffer = !!gl?.getExtension('EXT_color_buffer_float');
    this.getOrCreateProceduralTipTexture(0.8);
    // dst-in: keep the destination only where the source has alpha (dual brush intersection)
    try {
      const glState = (renderer as any).stateSystem || (renderer as any).state;
      if (gl && glState?.blendModesMap) {
        glState.blendModesMap['dst-in'] = [gl.ZERO, gl.SRC_ALPHA, gl.ZERO, gl.SRC_ALPHA];
        // marker colour pass: premultiplied lerp towards the source by its coverage, scaled to the
        // destination's own alpha, which stays as it is
        glState.blendModesMap[MARKER_COLOR_BLEND] = markerColorBlendFactors(gl);
      }
    } catch {
      // without it the dual brush draws like a plain brush
    }
  }

  /** Tileable paper grain (alpha = how much a dab loses there), made once */
  private getPaperTexture(inverted = false): Texture {
    if (inverted && this.customPaperTextureInverted) return this.customPaperTextureInverted;
    if (!inverted && this.customPaperTexture) return this.customPaperTexture;
    if (inverted && this.paperTextureInverted) return this.paperTextureInverted;
    if (!inverted && this.paperTexture) return this.paperTexture;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const invCanvas = document.createElement('canvas');
    invCanvas.width = size;
    invCanvas.height = size;
    const invCtx = invCanvas.getContext('2d')!;
    const invImg = invCtx.createImageData(size, size);
    // Value noise on a torus so the tile repeats without seams
    const grid = 32;
    const rnd = new Float32Array(grid * grid).map(() => Math.random());
    const at = (gx: number, gy: number) => rnd[((gy + grid) % grid) * grid + ((gx + grid) % grid)];
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const noise = (x: number, y: number, freq: number) => {
      const fx = (x / size) * freq;
      const fy = (y / size) * freq;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = smooth(fx - x0);
      const ty = smooth(fy - y0);
      const wrap = (v: number) => ((v % freq) + freq) % freq;
      const a = at(wrap(x0), wrap(y0));
      const b = at(wrap(x0 + 1), wrap(y0));
      const c = at(wrap(x0), wrap(y0 + 1));
      const d = at(wrap(x0 + 1), wrap(y0 + 1));
      return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const grain = noise(x, y, 32) * 0.55 + noise(x, y, 16) * 0.3 + noise(x, y, 8) * 0.15;
        const i = (y * size + x) * 4;
        const tooth = Math.round(Math.max(0, Math.min(1, (0.62 - grain) * 2.6)) * 255);
        const lum = Math.round(Math.max(0, Math.min(1, grain)) * 255);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = lum;
        img.data[i + 3] = tooth;
        invImg.data[i] = invImg.data[i + 1] = invImg.data[i + 2] = 255 - lum;
        invImg.data[i + 3] = 255 - tooth;
      }
    }
    ctx.putImageData(img, 0, 0);
    invCtx.putImageData(invImg, 0, 0);
    this.paperTexture = Texture.from(canvas);
    this.paperTexture.source.style.addressMode = 'repeat';
    this.paperTextureInverted = Texture.from(invCanvas);
    this.paperTextureInverted.source.style.addressMode = 'repeat';
    return inverted ? this.paperTextureInverted : this.paperTexture;
  }

  /** A render texture at least w×h, reused between batches */
  private colorDepth: 8 | 16 = 8;

  public setColorDepth(depth: 8 | 16) {
    if (depth === this.colorDepth) return;
    this.colorDepth = depth;
    this.strokeState.mixerTileCache.clear();
    this.endStrokeShadow();
    for (const rt of this.shadowPool.splice(0)) rt.destroy(true);
    this.paperPass?.destroy();
    this.paperPass = undefined;
    this.paperRT?.destroy(true);
    this.paperRT = null;
    for (const rt of [this.scratchRT, this.airbrushRT, this.dualRT, this.wetRimRT]) rt?.destroy(true);
    this.scratchRT = this.airbrushRT = this.dualRT = this.wetRimRT = null;
  }

  private ensureRT(rt: RenderTexture | null, w: number, h: number, format: 'rgba8unorm' | 'rgba16float' =
    this.colorDepth === 16 && this.supportsFloatColorBuffer ? 'rgba16float' : 'rgba8unorm'): RenderTexture {
    const W = Math.min(this.scratchLimit, Math.ceil(w / 128) * 128);
    const H = Math.min(this.scratchLimit, Math.ceil(h / 128) * 128);
    if (!rt) return RenderTexture.create({ width: W, height: H, resolution: 1, format });
    if (rt.width < w || rt.height < h) rt.resize(Math.max(rt.width, W), Math.max(rt.height, H));
    return rt;
  }

  /** Straight RGB of the target under a box (premultiplied readback), for the mixer brush */
  private readBox(target: RenderTexture, x: number, y: number, w: number, h: number): Uint8Array | null {
    try {
      if (target.source.format === 'rgba16float') {
        return rgba16ToRgba8(bytesLEToRgba16(readFloatRegion16(this.renderer, target, x, y, w, h)));
      }
      const view = new Texture({ source: target.source, frame: new Rectangle(x, y, w, h) });
      const { pixels } = this.renderer.extract.pixels({ target: view });
      view.destroy(false);
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    } catch {
      return null;
    }
  }

  public setProperties(props: Partial<BrushProperties>) {
    this.currentProperties = { ...this.currentProperties, ...props };
    if ('customTextureUrl' in props) {
      const nextTexUrl = props.customTextureUrl ?? null;
      if (nextTexUrl !== this.customPaperUrlLoaded) {
        if (nextTexUrl) void this.setCustomTextureImage(nextTexUrl).catch(() => {});
        else this.clearCustomTexture();
      }
    }
    if ('dualTipUrl' in props) {
      const nextDualUrl = props.dualTipUrl ?? null;
      if (nextDualUrl !== this.dualTipUrlLoaded) {
        if (nextDualUrl) void this.setDualTipImage(nextDualUrl).catch(() => {});
        else this.clearDualTip();
      }
    }
    if ('tipUrls' in props) void this.setMultiTipImages(props.tipUrls);
  }

  public getProperties(): BrushProperties {
    return { ...this.currentProperties };
  }

  public setCanvasDimensions(width: number, height: number, infiniteMode?: boolean) {
    this.canvasWidth = width;
    this.canvasHeight = height;
    if (infiniteMode !== undefined) this.setInfiniteMode(infiniteMode);
  }

  public setInfiniteMode(enabled: boolean) {
    this.infiniteMode = enabled;
  }

  public setSelectionMask(mask: Uint8Array | SelectionMaskData | null, maskGraphic?: Graphics | null) {
    this.activeSelectionMask = mask;
    if (maskGraphic !== undefined) {
      this.setMaskGraphic(maskGraphic);
    }
  }

  public setMaskGraphic(maskGraphic: Graphics | null) {
    this.maskGraphic = maskGraphic;
    // Never attach canvas-wide stencil masks to stampBatch: selection masking runs in batch tile-space via dst-in
    this.stampBatch.mask = null;
  }

  public setMixerTileReader(reader: ((col: number, row: number) => Uint8Array | null) | null) {
    this.mixerTileReader = reader && ((col, row) => {
      const tile = reader(col, row);
      if (!tile) return null;
      const w = this.infiniteMode ? 256 : Math.min(256, this.canvasWidth - col * 256);
      const h = this.infiniteMode ? 256 : Math.min(256, this.canvasHeight - row * 256);
      if (tile.length === w * h * 8) return rgba16ToRgba8(bytesLEToRgba16(tile));
      return tile.length === w * h * 4 ? tile : null;
    });
  }

  /**
   * Both selection masking and color-mixing run cleanly in sparse tile-space without forcing
   * full-canvas double RenderTextures (`makeResident`).
   */
  public needsWholeLayer(): boolean {
    return false;
  }

  public canBatchStrokeDabs(): boolean {
    const props = this.currentProperties;
    return !this.activeSelectionMask && !props.isEraser && !props.colorMixing && !props.textureDensity && !props.dualBrush && !props.wetEdges && !isEngineV3Active(props.engineV3);
  }

  private getOrCreateParametricTipTexture(cfg: ParametricTipConfigV3): Texture {
    const key = `${cfg.shape}_${cfg.spikes}_${cfg.spikeRatio.toFixed(2)}_${cfg.fade.toFixed(2)}_${cfg.noise.toFixed(2)}_${cfg.hollow.toFixed(2)}_${cfg.ratio.toFixed(2)}`;
    const existing = this.parametricTipCache.get(key);
    if (existing) return existing;
    if (this.parametricTipCache.size > 24) {
      const oldestKey = this.parametricTipCache.keys().next().value;
      if (oldestKey) {
        this.parametricTipCache.get(oldestKey)?.destroy(true);
        this.parametricTipCache.delete(oldestKey);
      }
    }
    const res = 128;
    const alphaMask = generateParametricTipAlpha(res, cfg);
    const rgba = new Uint8Array(res * res * 4);
    for (let i = 0; i < alphaMask.length; i++) {
      const a = alphaMask[i];
      const o = i * 4;
      rgba[o] = a;
      rgba[o + 1] = a;
      rgba[o + 2] = a;
      rgba[o + 3] = a;
    }
    const tex = new Texture({
      source: new BufferImageSource({
        resource: rgba,
        width: res,
        height: res,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
      }),
    });
    this.parametricTipCache.set(key, tex);
    return tex;
  }

  private getOrCreateTangentNormalTipTexture(
    cfg: TangentNormalConfigV3,
    tangentAngleRad: number,
    tiltX: number,
    tiltY: number,
    pressure: number,
  ): Texture {
    const qAngle = Math.round((tangentAngleRad * 180) / Math.PI / 12) * 12;
    const qTx = Math.round(tiltX * 8) / 8;
    const qTy = Math.round(tiltY * 8) / 8;
    const qP = Math.round(pressure * 4) / 4;
    const key = `${cfg.profile}_${cfg.strength.toFixed(2)}_${cfg.tiltInfluence.toFixed(2)}_${cfg.tangentFollow.toFixed(2)}_${cfg.hardness.toFixed(2)}_${cfg.invertY ? 1 : 0}_${qAngle}_${qTx}_${qTy}_${qP}`;
    const existing = this.tangentNormalTipCache.get(key);
    if (existing) return existing;
    if (this.tangentNormalTipCache.size > 48) {
      const oldest = this.tangentNormalTipCache.keys().next().value;
      if (oldest) {
        this.tangentNormalTipCache.get(oldest)?.destroy(true);
        this.tangentNormalTipCache.delete(oldest);
      }
    }
    const res = 64;
    const straight = renderTangentNormalStampRgba(res, cfg, {
      tangentAngleRad: (qAngle * Math.PI) / 180,
      tiltX: qTx,
      tiltY: qTy,
      pressure: qP,
    });
    const premul = new Uint8Array(res * res * 4);
    for (let i = 0; i < straight.length; i += 4) {
      const a = straight[i + 3];
      const af = a / 255;
      premul[i] = Math.round(straight[i] * af);
      premul[i + 1] = Math.round(straight[i + 1] * af);
      premul[i + 2] = Math.round(straight[i + 2] * af);
      premul[i + 3] = a;
    }
    const tex = new Texture({
      source: new BufferImageSource({
        resource: premul,
        width: res,
        height: res,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
      }),
    });
    this.tangentNormalTipCache.set(key, tex);
    return tex;
  }

  private getOrCreateGradientMapTipTexture(
    cfg: GradientMapTipConfigV3,
    fgRgb: RgbColor,
    bgRgb: RgbColor,
    hardness: number,
    parametricCfg?: ParametricTipConfigV3 | null,
  ): Texture {
    const qFg = `${(fgRgb.r >> 2) << 2},${(fgRgb.g >> 2) << 2},${(fgRgb.b >> 2) << 2}`;
    const qBg = `${(bgRgb.r >> 2) << 2},${(bgRgb.g >> 2) << 2},${(bgRgb.b >> 2) << 2}`;
    const stopSig = cfg.mode === 'fg_bg' ? 'fgbg' : `${cfg.preset}_${cfg.stops.map((s) => `${s.pos.toFixed(2)}:${s.color}`).join(',')}`;
    const paramSig = parametricCfg?.enabled ? `${parametricCfg.shape}_${parametricCfg.spikes}_${parametricCfg.hollow.toFixed(2)}` : `h${hardness.toFixed(2)}`;
    const key = `${stopSig}_${cfg.reverse ? 1 : 0}_${cfg.contrast.toFixed(2)}_${cfg.useAlphaAsHeight ? 1 : 0}_${qFg}_${qBg}_${paramSig}`;
    const existing = this.gradientMapTipCache.get(key);
    if (existing) return existing;
    if (this.gradientMapTipCache.size > 48) {
      const oldest = this.gradientMapTipCache.keys().next().value;
      if (oldest) {
        this.gradientMapTipCache.get(oldest)?.destroy(true);
        this.gradientMapTipCache.delete(oldest);
      }
    }
    const res = 64;
    const baseGray = new Uint8ClampedArray(res * res * 4);
    if (parametricCfg?.enabled) {
      const alphaMask = generateParametricTipAlpha(res, parametricCfg);
      for (let i = 0; i < alphaMask.length; i++) {
        const a = alphaMask[i];
        const o = i * 4;
        baseGray[o] = 255;
        baseGray[o + 1] = 255;
        baseGray[o + 2] = 255;
        baseGray[o + 3] = a;
      }
    } else {
      const half = (res - 1) * 0.5;
      const soft = Math.max(0.08, 1 - hardness * 0.85);
      for (let y = 0; y < res; y++) {
        const v = (y - half) / half;
        for (let x = 0; x < res; x++) {
          const u = (x - half) / half;
          const r = Math.hypot(u, v);
          if (r >= 1) continue;
          const edge = r <= 1 - soft ? 1 : Math.max(0, Math.min(1, (1 - r) / soft));
          const a = Math.round(edge * edge * (3 - 2 * edge) * 255);
          // Radial dome luminance so gradient maps cleanly from outer edge (0) to core (1)
          const luma = Math.round(Math.max(0, Math.min(1, 1 - r * 0.92)) * 255);
          const o = (y * res + x) * 4;
          baseGray[o] = luma;
          baseGray[o + 1] = luma;
          baseGray[o + 2] = luma;
          baseGray[o + 3] = a;
        }
      }
    }
    const mapped = applyGradientMapToTipRgba(baseGray, fgRgb, bgRgb, cfg);
    const premul = new Uint8Array(res * res * 4);
    for (let i = 0; i < mapped.length; i += 4) {
      const a = mapped[i + 3];
      const af = a / 255;
      premul[i] = Math.round(mapped[i] * af);
      premul[i + 1] = Math.round(mapped[i + 1] * af);
      premul[i + 2] = Math.round(mapped[i + 2] * af);
      premul[i + 3] = a;
    }
    const tex = new Texture({
      source: new BufferImageSource({
        resource: premul,
        width: res,
        height: res,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
      }),
    });
    this.gradientMapTipCache.set(key, tex);
    return tex;
  }

  /** Barrel rotation, lean direction, stroke time and stroke random for the dabs that follow */
  public setStrokeSensors(sensors: Pick<SensorInputV3, StrokeSensorSource>) {
    this.strokeState.sensors = sensors;
  }

  public resetStrokeState() {
    this.strokeState = createStrokeState();
    // A new stroke (or a QuickShape redraw after reverting the layer) must copy the layer afresh
    this.blendTiles?.clear();
    this.releaseStrokeShadow(null);
  }

  /**
   * The local stroke pipeline names the stroke + layer its next stampDabs calls paint (null for any
   * other drawing: remote strokes, previews, collaborative ink capture). resetStrokeState or a new
   * key drops the old shadow.
   */
  public setStrokeShadow(key: string | null) {
    this.shadowKey = key;
  }

  /** The stroke ended: hand its float tiles back (a few stay pooled for the next stroke). */
  public endStrokeShadow() {
    this.blendTiles?.clear();
    this.releaseStrokeShadow(null);
  }

  private releaseStrokeShadow(nextKey: string | null) {
    for (const rt of this.shadowTiles.values()) {
      if (this.shadowPool.length < SHADOW_POOL_LIMIT) this.shadowPool.push(rt);
      else rt.destroy(true);
    }
    this.shadowTiles.clear();
    this.shadowActiveKey = nextKey;
    this.shadowDisabled = false;
  }

  /**
   * Blends `stroke` (canvas box bx, by, bw, bh) into the float shadow, then copies the exact result
   * to the layer. False (nothing drawn) when the shadow cannot be used; the caller then composites.
   */
  private compositeThroughShadow(
    targetRT: BrushTarget, stroke: Sprite, bx: number, by: number, bw: number, bh: number, regions?: readonly Rect[],
  ): boolean {
    if (!this.shadowKey || this.shadowDisabled || this.previewMode || !this.supportsFloatColorBuffer) return false;
    if (this.shadowKey !== this.shadowActiveKey) this.releaseStrokeShadow(this.shadowKey);
    const S = SHADOW_TILE;
    const c0 = Math.floor(bx / S), c1 = Math.floor((bx + bw - 1) / S);
    const r0 = Math.floor(by / S), r1 = Math.floor((by + bh - 1) / S);
    const keys: Array<{ key: string; tx: number; ty: number }> = [];
    let missing = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = `${c}_${r}`;
        keys.push({ key, tx: c * S, ty: r * S });
        if (!this.shadowTiles.has(key)) missing++;
      }
    }
    if (this.shadowTiles.size + missing > SHADOW_TILE_BUDGET) {
      // Too large a stroke for the float copy: what was copied is already on the layer, carry on directly
      this.shadowDisabled = true;
      return false;
    }
    for (const { key, tx, ty } of keys) {
      if (this.shadowTiles.has(key)) continue;
      const rt = this.shadowPool.pop() ?? RenderTexture.create({ width: S, height: S, resolution: 1, format: 'rgba16float' });
      const w = this.infiniteMode ? S : Math.min(S, this.canvasWidth - tx);
      const h = this.infiniteMode ? S : Math.min(S, this.canvasHeight - ty);
      let copied = false;
      if (targetRT instanceof RenderTexture) {
        const view = new Texture({ source: targetRT.source, frame: new Rectangle(tx, ty, w, h) });
        const sprite = new Sprite(view);
        sprite.blendMode = 'none';
        const holder = new Container();
        holder.addChild(sprite);
        this.renderer.render({ container: holder, target: rt, clear: true, clearColor: [0, 0, 0, 0] });
        holder.destroy({ children: true });
        view.destroy(false);
        copied = true;
      } else if (targetRT.copyTo) {
        copied = targetRT.copyTo(rt, tx, ty, w, h);
      }
      if (!copied) {
        this.shadowPool.push(rt);
        this.shadowDisabled = true;
        return false;
      }
      this.shadowTiles.set(key, rt);
    }
    const holder = new Container();
    const views: Texture[] = [];
    try {
      for (const { key, tx, ty } of keys) {
        const rt = this.shadowTiles.get(key)!;
        stroke.position.set(bx - tx, by - ty);
        this.composite.removeChildren();
        this.composite.addChild(stroke);
        this.renderer.render({ container: this.composite, target: rt, clear: false });
        // Copy back only this batch's box: pixels outside it are exactly what the layer holds already
        const x0 = Math.max(bx, tx), y0 = Math.max(by, ty);
        const x1 = this.infiniteMode ? Math.min(bx + bw, tx + S) : Math.min(bx + bw, tx + S, this.canvasWidth);
        const y1 = this.infiniteMode ? Math.min(by + bh, ty + S) : Math.min(by + bh, ty + S, this.canvasHeight);
        if (x1 <= x0 || y1 <= y0) continue;
        const view = new Texture({ source: rt.source, frame: new Rectangle(x0 - tx, y0 - ty, x1 - x0, y1 - y0) });
        views.push(view);
        const copy = new Sprite(view);
        copy.position.set(x0, y0);
        copy.blendMode = 'none';
        holder.addChild(copy);
      }
      this.composite.removeChildren();
      stroke.position.set(bx, by);
      if (holder.children.length) this.drawInto(targetRT, holder, bx, by, bw, bh, regions);
    } finally {
      holder.destroy({ children: true });
      for (const view of views) view.destroy(false);
    }
    return true;
  }

  public async setMultiTipImages(urls: string[] | null | undefined) {
    const nextUrls = urls?.filter((url) => url.length > 0) ?? [];
    this.currentProperties.tipUrls = urls == null ? undefined : nextUrls;
    const key = JSON.stringify(nextUrls);
    if (key === this.multiTipKey) return this.multiTipLoad ?? undefined;
    const request = ++this.multiTipRequest;
    this.multiTipKey = key;
    this.multiTipTextures = [];
    this.multiTipLoad = Promise.allSettled(nextUrls.map(async (url) => {
      const texture = await Assets.load<Texture>(url);
      if (!(texture instanceof Texture)) throw new Error('Invalid brush tip texture');
      return { url, texture };
    })).then((loaded) => {
      if (request !== this.multiTipRequest) return;
      for (const result of loaded) {
        if (result.status !== 'fulfilled') continue;
        result.value.texture.source.autoGenerateMipmaps = true;
        this.multiTipTextures.push(result.value);
      }
      this.multiTipLoad = null;
    });
    return this.multiTipLoad;
  }

  /**
   * Load a custom paper grain texture image (converted to tileable luminance+tooth RGBA + inverted variant)
   */
  public async setCustomTextureImage(url: string | null) {
    if (!url) {
      this.clearCustomTexture();
      return;
    }
    const req = ++this.paperRequest;
    this.customPaperUrlLoaded = url;
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to load custom paper texture'));
        el.src = url;
      });
      if (req !== this.paperRequest) return;
      const w = Math.max(16, Math.min(512, img.naturalWidth || 256));
      const h = Math.max(16, Math.min(512, img.naturalHeight || 256));
      const c1 = document.createElement('canvas');
      c1.width = w; c1.height = h;
      const ctx1 = c1.getContext('2d')!;
      ctx1.drawImage(img, 0, 0, w, h);
      const data1 = ctx1.getImageData(0, 0, w, h);
      const c2 = document.createElement('canvas');
      c2.width = w; c2.height = h;
      const ctx2 = c2.getContext('2d')!;
      const data2 = ctx2.createImageData(w, h);
      for (let i = 0; i < data1.data.length; i += 4) {
        const a = data1.data[i + 3] / 255;
        const lum = Math.round((0.299 * data1.data[i] + 0.587 * data1.data[i + 1] + 0.114 * data1.data[i + 2]) * a + 255 * (1 - a));
        const tooth = 255 - lum;
        data1.data[i] = data1.data[i + 1] = data1.data[i + 2] = lum;
        data1.data[i + 3] = tooth;
        data2.data[i] = data2.data[i + 1] = data2.data[i + 2] = 255 - lum;
        data2.data[i + 3] = 255 - tooth;
      }
      ctx1.putImageData(data1, 0, 0);
      ctx2.putImageData(data2, 0, 0);
      this.customPaperTexture?.destroy(true);
      this.customPaperTextureInverted?.destroy(true);
      this.customPaperTexture = Texture.from(c1);
      this.customPaperTexture.source.style.addressMode = 'repeat';
      this.customPaperTextureInverted = Texture.from(c2);
      this.customPaperTextureInverted.source.style.addressMode = 'repeat';
      this.currentProperties.customTextureUrl = url;
    } catch (err) {
      if (req === this.paperRequest) this.clearCustomTexture();
      throw err;
    }
  }

  public clearCustomTexture() {
    this.paperRequest++;
    this.customPaperUrlLoaded = null;
    this.customPaperTexture?.destroy(true);
    this.customPaperTexture = null;
    this.customPaperTextureInverted?.destroy(true);
    this.customPaperTextureInverted = null;
    this.currentProperties.customTextureUrl = null;
  }

  /**
   * Load a custom secondary tip image for Dual Brush mode
   */
  public async setDualTipImage(url: string | null) {
    if (!url) {
      this.clearDualTip();
      return;
    }
    const req = ++this.dualTipRequest;
    this.dualTipUrlLoaded = url;
    this.dualTipTexture = null;
    try {
      const tex = await Assets.load<Texture>(url);
      if (req !== this.dualTipRequest) return;
      tex.source.autoGenerateMipmaps = true;
      this.dualTipTexture = tex;
      this.currentProperties.dualTipUrl = url;
    } catch (err) {
      if (req === this.dualTipRequest) this.clearDualTip();
      throw err;
    }
  }

  public clearDualTip() {
    this.dualTipRequest++;
    this.dualTipUrlLoaded = null;
    this.dualTipTexture = null;
    this.currentProperties.dualTipUrl = null;
  }

  private getDualTipShapeTexture(shape: DualTipShape, fallbackTip: Texture): Texture {
    if (shape === 'same') return fallbackTip;
    if (shape === 'custom') return this.dualTipTexture ?? fallbackTip;
    const cached = this.proceduralDualTips.get(shape);
    if (cached) return cached;

    const size = 64;
    const radius = size / 2 - 1;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallbackTip;
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5 - size / 2) / radius;
        const dy = (y + 0.5 - size / 2) / radius;
        const r = shape === 'square' ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy);
        let alpha = Math.max(0, Math.min(1, (1 - r) * radius));
        if (shape === 'soft') alpha *= Math.max(0, (Math.exp(-4 * r * r) - Math.exp(-4)) / (1 - Math.exp(-4)));
        if (shape === 'speckle') alpha *= Math.max(0, (hash2D(x, y, 38) - 0.55) / 0.45);
        if (shape === 'bristle') alpha *= Math.max(0, (valueNoise2D(x * 0.62, y * 0.045, 57) - 0.32) / 0.68);
        const offset = (y * size + x) * 4;
        image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 255;
        image.data[offset + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(image, 0, 0);
    const texture = Texture.from(canvas);
    this.proceduralDualTips.set(shape, texture);
    return texture;
  }

  /**
   * Upload or set a custom brush image texture (PNG/WebP/SVG)
   */
  public async setCustomBrushImage(imageSource: string | HTMLImageElement | File | null) {
    if (!imageSource) {
      this.clearCustomBrush();
      return;
    }

    const request = ++this.tipRequest;
    const url = imageSource instanceof File ? URL.createObjectURL(imageSource) : typeof imageSource === 'string' ? imageSource : null;
    this.customTipTexture = null;
    this.customTipUrlLoaded = null;
    try {
      const texture = url ? await Assets.load<Texture>(url) : Texture.from(imageSource as HTMLImageElement);
      if (request !== this.tipRequest) return;
      texture.source.autoGenerateMipmaps = true;
      this.customTipTexture = texture;
      this.customTipUrlLoaded = url;
      this.currentProperties.customBrushUrl = url;
    } catch (error) {
      if (request === this.tipRequest) this.clearCustomBrush();
      throw error;
    }
  }

  public clearCustomBrush() {
    this.tipRequest++;
    this.customTipTexture = null;
    this.customTipUrlLoaded = null;
    this.currentProperties.customBrushUrl = null;
  }

  /**
   * Generates a size-bucketed procedural circular brush tip with pixel-space analytical AA and 2x2 subpixel supersampling
   */
  private getOrCreateProceduralTipEntry(
    hardness: number,
    antiAlias: AntiAliasLevel = 'medium',
    targetDiameter = 64,
    airbrush = false,
    spacingRatio = 1,
  ): CachedTipEntry {
    const isBinary = antiAlias === 'none';
    const quantizedHardness = isBinary ? 1.0 : Math.round(hardness * 20) / 20; // 21 steps for caching
    const bucket = isBinary
      ? Math.max(1, Math.min(256, Math.round(targetDiameter)))
      : pickTipBucket(targetDiameter);
    const rPix = bucket * 0.5;
    const aaPx =
      antiAlias === 'none'
        ? 0
        : antiAlias === 'weak'
          ? 0.42
          : antiAlias === 'medium'
            ? 0.72
            : 1.15;
    const softBand = rPix * (1 - quantizedHardness) * 0.95;
    const innerR = quantizedHardness <= 0.1
      ? 0
      : Math.max(0, rPix - Math.max(aaPx * 0.5, softBand));
    const outerR = rPix + aaPx * 0.5;
    const span = Math.max(1e-4, outerR - innerR);
    const falloffExp = 1.0 + (1.0 - quantizedHardness) * 1.8;
    const hardnessSpan = softBand > aaPx * 0.5 ? span : 0;
    const ramp = airbrush || quantizedHardness <= 0.1
      ? null
      : getTextureAntiAliasRamp(antiAlias, targetDiameter, rPix, spacingRatio, hardnessSpan);
    const cacheKey = `${bucket}:${quantizedHardness}:${antiAlias}:${airbrush}${ramp?.cacheKey ?? ''}`;
    const cached = this.defaultTipTextures.get(cacheKey);
    if (cached) return cached;

    // Keep transparent padding outside the ramp and exact 1:1 size for binary pixel tips.
    const texSize = isBinary ? bucket : bucket + 2 * (ramp?.gutter ?? 2);
    const center = texSize / 2;
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { texture: Texture.WHITE, scaleRatio: 1 };
    const imgData = ctx.createImageData(texSize, texSize);
    const data = imgData.data;

    const evalCoverage = (px: number, py: number) => {
      const dist = Math.hypot(px - center, py - center);
      if (isBinary) return bucket <= 1 || dist <= rPix ? 1.0 : 0.0;
      if (airbrush) return Math.max(0, 1 - (dist / outerR) ** 2) ** (2.5 - quantizedHardness);
      if (ramp) return compensatedEdgeCoverage(dist, ramp.innerR, ramp.outerR, ramp.dabStep, falloffExp);
      if (dist <= innerR) return 1.0;
      if (dist >= outerR) return 0.0;
      const t = (dist - innerR) / span;
      const smooth = 1.0 - t * t * (3 - 2 * t);
      return falloffExp === 1.0 ? smooth : Math.pow(Math.max(0, smooth), falloffExp);
    };

    for (let y = 0; y < texSize; y++) {
      for (let x = 0; x < texSize; x++) {
        let alpha = 0;
        if (isBinary) {
          alpha = evalCoverage(x + 0.5, y + 0.5);
        } else {
          // 2x2 subpixel supersampling removes jagged edge blocks on small 4–16px tips
          alpha =
            (evalCoverage(x + 0.25, y + 0.25) +
              evalCoverage(x + 0.75, y + 0.25) +
              evalCoverage(x + 0.25, y + 0.75) +
              evalCoverage(x + 0.75, y + 0.75)) *
            0.25;
        }

        const idx = (y * texSize + x) * 4;
        const aVal = isBinary ? (alpha >= 0.5 ? 255 : 0) : Math.round(alpha * 255);
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = aVal;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    const texture = Texture.from(canvas);
    const filterMode = isBinary ? 'nearest' : 'linear';
    texture.source.scaleMode = filterMode;
    texture.source.magFilter = filterMode;
    texture.source.minFilter = filterMode;
    // Procedural round tips are already size-bucketed close to targetDiameter; enabling mipmaps
    // causes WebGL to blend blurry level-1/2 mips whenever size < bucket (especially on fine tails).
    texture.source.autoGenerateMipmaps = false;
    texture.source.style.update();
    const entry: CachedTipEntry = { texture, scaleRatio: texSize / bucket };
    this.defaultTipTextures.set(cacheKey, entry);
    return entry;
  }

  private getOrCreateProceduralTipTexture(hardness: number, antiAlias: AntiAliasLevel = 'medium'): Texture {
    return this.getOrCreateProceduralTipEntry(hardness, antiAlias, 64).texture;
  }

  /** Cached circular tip texture shared across live remote preview sprites */
  public getPreviewTipTexture(hardness = 0.8, antiAlias: AntiAliasLevel = 'medium'): Texture {
    return this.getOrCreateProceduralTipEntry(hardness, antiAlias, 32).texture;
  }

  /**
   * Tip for the local predicted-stroke overlay (v1.6.0 Phase 2.2): the current brush hardness and
   * anti-aliasing, drawn on a separate PixiJS container and never stamped into layer tiles.
   */
  public getPredictedTipTexture(): Texture {
    const props = this.getProperties();
    return this.getPreviewTipTexture(props.hardness ?? 0.8, props.antiAlias ?? 'medium');
  }

  /**
   * Generates a size-bucketed procedural graphite pencil tip texture with paper grain & pixel-space AA
   */
  private getOrCreatePencilTipEntry(
    hardness: number,
    antiAlias: AntiAliasLevel = 'medium',
    targetDiameter = 64,
    spacingRatio = 1,
  ): CachedTipEntry {
    const geometry = getPencilTipGeometry(hardness, antiAlias, targetDiameter, spacingRatio);
    const { isBinary, cacheKey } = geometry;
    const cached = this.pencilTipTextures.get(cacheKey);
    if (cached) return cached;

    const tip = rasterizePencilTip(geometry);
    const canvas = document.createElement('canvas');
    canvas.width = tip.texSize;
    canvas.height = tip.texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { texture: Texture.WHITE, scaleRatio: 1 };

    const imgData = ctx.createImageData(tip.texSize, tip.texSize);
    imgData.data.set(tip.data);
    ctx.putImageData(imgData, 0, 0);
    const texture = Texture.from(canvas);
    const filterMode = isBinary ? 'nearest' : 'linear';
    texture.source.scaleMode = filterMode;
    texture.source.magFilter = filterMode;
    texture.source.minFilter = filterMode;
    // Procedural round tips are already size-bucketed close to targetDiameter; enabling mipmaps
    // causes WebGL to blend blurry level-1/2 mips whenever size < bucket (especially on fine tails).
    texture.source.autoGenerateMipmaps = false;
    texture.source.style.update();
    const entry: CachedTipEntry = { texture, scaleRatio: tip.scaleRatio };
    this.pencilTipTextures.set(cacheKey, entry);
    return entry;
  }

  /**
   * Stamps a batch of dab instances onto the target RenderTexture
   * Respects selection mask and realistic wet paint pigment blending
   *
   * @param targetRT Destination RenderTexture (Layer RT or Preview RT)
   * @param dabsArray Flat Float32Array: [x, y, size, pressure, alpha, rotation, scatterOffset, ...]
   * @param count Number of dabs in buffer
   * @param overrideColor Optional color override (e.g. for remote user's cursor color)
   * @param isEraserOverride Optional eraser mode override
   */
  public stampDabs(
    targetRT: BrushTarget,
    dabsArray: Float32Array,
    count: number,
    overrideColor?: string,
    isEraserOverride?: boolean,
    isAlphaLocked?: boolean,
    eraserProps?: BrushProperties,
    wrappedPoints?: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  ) {
    if (count <= 0 || dabsArray.length < count * 7) return;

    const props = eraserProps ?? this.currentProperties;
    const grainMovement = overrideColor === undefined && (props.textureDensity ?? 0) > 0
      ? Math.max(0, Math.min(1, props.textureMovement ?? 0)) : 0;
    if (grainMovement > 0 && !this.grainRun) {
      let from = 0;
      try {
        for (const to of grainRuns(dabsArray, count, props.size)) {
          this.grainRun = { first: from === 0, x: dabsArray[from * 7] * grainMovement, y: dabsArray[from * 7 + 1] * grainMovement };
          this.stampDabs(targetRT, dabsArray.subarray(from * 7, to * 7), to - from, overrideColor, isEraserOverride,
            isAlphaLocked, eraserProps, wrappedPoints?.slice(from, to));
          from = to;
        }
      } finally {
        this.grainRun = null;
      }
      return;
    }
    const dedicatedEraser = Boolean(eraserProps);
    const transparentErase = !dedicatedEraser && Boolean(props.transparentErase || (isEraserOverride === true && !props.isEraser));
    const isEraser = isEraserOverride !== undefined ? isEraserOverride : (props.isEraser || transparentErase);
    const baseColorHex = overrideColor || props.color;
    // Remote previews and legacy replays (overrideColor) draw plainly: the engine options are this painter's
    const engine = overrideColor === undefined;
    const localPaint = engine && !isEraser && !dedicatedEraser;
    const preserveBrushShape = localPaint || (engine && transparentErase);
    const stroke = this.strokeState;
    const customTip = dedicatedEraser ? null : this.customTipTexture;
    const hardness = props.hardness;
    const colorMixing = localPaint ? props.colorMixing ?? 0 : 0;
    const paintAmount = props.paintAmount ?? 0.7;
    const colorStretch = props.colorStretch ?? 0;
    const mixMode = props.mixMode ?? 'blend';
    const pigmentBlendMode = props.pigmentBlendMode ?? 'subtractive';
    const pigmentStrength = props.pigmentStrength ?? 0.85;
    const chargeDepletion = localPaint ? Math.max(0, Math.min(1, props.chargeDepletion ?? 0)) : 0;
    const colorDynamics = props.colorDynamics;
    const hasColorDynamics = localPaint && hasActiveColorDynamics(colorDynamics, props);
    // Later runs of one batch arrive in the same instant: they say nothing about speed
    if (this.grainRun?.first !== false
      && (hasColorDynamics || props.dynamics?.roundness?.velocity || props.engineV3?.sensorMatrix?.roundness)) {
      const now = performance.now();
      if (stroke.velocityBatchAt > 0 && now > stroke.velocityBatchAt) {
        const travelled = stroke.strokeDistancePx - stroke.velocityBatchDistance;
        stroke.velocity = nextStrokeVelocity(stroke.velocity, travelled / (now - stroke.velocityBatchAt), props.dynamics?.velocityResponse);
      }
      stroke.velocityBatchAt = now;
      stroke.velocityBatchDistance = stroke.strokeDistancePx;
    }
    const gradientLength = Math.max(50, Math.min(4000, colorDynamics?.gradientLength ?? 400));
    const wetEdges = localPaint && Boolean(props.wetEdges);
    const tipRoundness = engine ? Math.max(0.1, Math.min(1, props.roundness ?? 1)) : 1;
    const roundnessChannel = engine && hasActiveDynamicSource(props.dynamics?.roundness) ? props.dynamics?.roundness : undefined;
    const angleMode = props.angleMode ?? 'direction';
    const tipAngle = ((props.tipAngle ?? 0) * Math.PI) / 180;
    const tiltSize = engine ? props.tiltSize ?? 0 : 0;
    const textureDensity = engine ? props.textureDensity ?? 0 : 0;
    const dual = preserveBrushShape && Boolean(props.dualBrush);
    const shaped = textureDensity > 0 || dual || wetEdges;
    const dualRatio = Math.max(0.1, Math.min(1, props.dualSize ?? 0.4));
    const dualSpacing = Math.max(0.05, Math.min(2, props.dualSpacing ?? 0.35));
    const dualSpread = Math.max(0, Math.min(2, props.dualScatter ?? 0.6));
    const dualShape = props.dualTipShape ?? (this.dualTipTexture ? 'custom' : 'same');
    this.dualBatch.removeChildren();

    const explicitAirbrush = !isEraser && props.brushType === 'airbrush';
    const antiAlias: AntiAliasLevel = engine && !(explicitAirbrush && props.antiAlias === 'none')
      ? (props.antiAlias ?? 'medium') : 'medium';
    const isPencil = props.brushType === 'pencil';
    const airbrush = !isEraser && !isPencil && (props.brushType === 'airbrush' || hardness <= 0.25);
    const tipPlayMode = props.tipPlayMode ?? 'single';
    const multiTipTextures = preserveBrushShape && tipPlayMode !== 'single' ? this.multiTipTextures : [];
    const prependCustomTip = Boolean(multiTipTextures.length && customTip &&
      !multiTipTextures.some(({ url }) => url === this.customTipUrlLoaded));
    const multiTipCount = multiTipTextures.length + Number(prependCustomTip);
    const v3Raw = preserveBrushShape ? props.engineV3 : undefined;
    const v3Active = isEngineV3Active(v3Raw);
    const v3 = v3Active ? normalizeBrushEngineV3(v3Raw) : null;
    const v3Mode = v3?.mode ?? 'standard';
    const isColorSmudgeV3 = localPaint && v3Mode === 'color_smudge';
    const isKubelkaWetV3 = localPaint && Boolean(v3?.kubelkaWet.enabled);
    const isCloneOrFilterV3 = localPaint && (v3Mode === 'clone' || v3Mode === 'filter');
    const usesMixer = (colorMixing > 0 || isColorSmudgeV3 || isKubelkaWetV3 || isCloneOrFilterV3) && antiAlias !== 'none';
    const varyRoundness = Boolean(roundnessChannel || v3?.sensorMatrix?.roundness);
    const antialiasFineInk = engine && !isEraser && !isPencil && !airbrush && hardness >= 0.85 &&
      antiAlias !== 'none' && !customTip && multiTipCount === 0 && !shaped && tipRoundness === 1 && !varyRoundness && colorMixing === 0 && !v3Active;
    // Match StrokeWorkerEngine.initStroke and spacingForSize for procedural tips.
    const opacityPen = !this.previewMode && !isEraser && props.brushType === 'pen' && hardness >= 0.85 &&
      props.flow >= 0.99 && antiAlias !== 'none' && props.dynamics?.opacity?.pressure === true;
    const configuredSpacing = Math.max(isPencil ? 0.10 : opacityPen ? 0.08 : MIN_BRUSH_SPACING, props.spacing);

    // Recycle previous batch sprites into pool
    for (const child of this.stampBatch.children) {
      if (child instanceof Sprite && this.spritePool.length < 500) {
        child.scale.set(1); // setting width keeps a mirrored sprite mirrored
        this.spritePool.push(child);
      }
    }
    this.stampBatch.removeChildren();
    this.v3Graphics.clear();
    let v3GraphicsUsed = false;
    let v3MinX = Infinity, v3MinY = Infinity, v3MaxX = -Infinity, v3MaxY = -Infinity;
    const expandV3Bounds = (px: number, py: number, pad = 2) => {
      v3MinX = Math.min(v3MinX, px - pad);
      v3MaxX = Math.max(v3MaxX, px + pad);
      v3MinY = Math.min(v3MinY, py - pad);
      v3MaxY = Math.max(v3MaxY, py + pad);
    };
    this.sampledTips.beginBatch();
    const parametricTipTex = v3?.parametricTip.enabled ? this.getOrCreateParametricTipTexture(v3.parametricTip) : null;

    // The batch's box on the canvas: scratch buffers and mixer sampling cover only this
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const r = dabsArray[i * 7 + 2] * (0.75 + tiltSize * 1.5) + 2;
      if (wrappedPoints) {
        for (const { x, y } of wrappedPoints[i]) {
          minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r);
          minY = Math.min(minY, y - r); maxY = Math.max(maxY, y + r);
        }
      } else {
        minX = Math.min(minX, dabsArray[i * 7] - r);
        maxX = Math.max(maxX, dabsArray[i * 7] + r);
        minY = Math.min(minY, dabsArray[i * 7 + 1] - r);
        maxY = Math.max(maxY, dabsArray[i * 7 + 1] + r);
      }
    }
    const bounds = brushWorldBounds(this.canvasWidth, this.canvasHeight, this.infiniteMode);
    const { minWorld, maxWorldX, maxWorldY } = bounds;
    const box = clipBrushBox(minX, minY, maxX, maxY, bounds);
    if (this.infiniteMode && (!box.w || !box.h)) return;
    // Fixed canvases may still receive mirrored stamps from outside the input box.
    const { x: bx, y: by } = box;
    const bw = Math.max(1, box.w);
    const bh = Math.max(1, box.h);

    const needsSelectionClip = Boolean(this.activeSelectionMask && !this.previewMode);
    const blendMode = localPaint && this.shadowKey && !this.previewMode ? strokeBlendMode(props) : 'normal';
    const useScratch = shaped || needsSelectionClip || blendMode !== 'normal';
    const marker = Boolean(props.markerMode) && !isEraser;
    // Colour stamp: the tip's own RGB shows through an untinted sprite
    const keepTipColor = Boolean(props.tipKeepColor && customTip) && engine && !isEraser && !marker;
    // Direct path: every dab's alpha (max) pass goes first, then their colour passes (see markerMode)
    const markerColorSprites: Sprite[] = [];

    // Mixer brush: prefer sparse per-tile lazy cache (reads at most once per entered 256x256 tile, 0 GPU sync stall per batch)
    const mixerTileReader = this.previewMode ? null : this.mixerTileReader;
    const useTileMixer = usesMixer && minX < maxWorldX && minY < maxWorldY;
    const under = useTileMixer && !mixerTileReader && targetRT instanceof RenderTexture
      ? this.readBox(targetRT, bx, by, bw, bh) : null;
    const brushRgb = hexToRgb(baseColorHex);
    const needsSecondary = Boolean(
      (hasColorDynamics && ((colorDynamics?.fgBgMix ?? props.fgBgMix ?? 0) > 0 || colorDynamics?.fgBgGradient || (colorDynamics?.fgBgJitter ?? 0) > 0 || (colorDynamics?.strokeFgBgJitter ?? 0) > 0))
      || (v3?.gradientMapTip.enabled),
    );
    const secondaryRgb = needsSecondary ? hexToRgb(props.secondaryColor || '#FFFFFF') : null;
    const mixColor = (a: RgbColor, b: RgbColor, t: number) =>
      blendPigmentColors(a, b, t, pigmentBlendMode, pigmentStrength);

    const sampleMixerUnder = (gx: number, gy: number): [number, number, number, number] => {
      const ix = wrappedPoints && !this.infiniteMode ? wrapCoord(Math.round(gx), this.canvasWidth) : Math.max(minWorld, Math.min(maxWorldX - 1, Math.round(gx)));
      const iy = wrappedPoints && !this.infiniteMode ? wrapCoord(Math.round(gy), this.canvasHeight) : Math.max(minWorld, Math.min(maxWorldY - 1, Math.round(gy)));
      if (mixerTileReader) {
        const col = Math.floor(ix / 256);
        const row = Math.floor(iy / 256);
        const key = `${col}_${row}`;
        let tile = stroke.mixerTileCache.get(key);
        if (tile === undefined) {
          const loaded = mixerTileReader(col, row);
          tile = loaded ? new Uint8Array(loaded) : null;
          stroke.mixerTileCache.set(key, tile);
        }
        if (!tile) return [0, 0, 0, 0];
        const tw = this.infiniteMode ? 256 : Math.min(256, this.canvasWidth - col * 256);
        const localX = ix - col * 256;
        const localY = iy - row * 256;
        const k = (localY * tw + localX) * 4;
        return [tile[k], tile[k + 1], tile[k + 2], tile[k + 3]];
      }
      if (under) {
        const sx = Math.min(bw - 1, Math.max(0, ix - bx));
        const sy = Math.min(bh - 1, Math.max(0, iy - by));
        const k = (sy * bw + sx) * 4;
        return [under[k], under[k + 1], under[k + 2], under[k + 3]];
      }
      return [0, 0, 0, 0];
    };

    const rulerMgr = RulerManager.getInstance();
    const isSymmetry = !this.previewMode && rulerMgr.state.mode === 'symmetry';
    let pressureSum = 0;
    for (let i = 0; i < count; i++) pressureSum += dabsArray[i * 7 + 3];
    // 柔和紋理: this batch's grain follows its pen pressure (a batch is one short run of the stroke)
    const batchTextureDensity = textureDensity > 0 && props.textureSoft && count > 0
      ? textureDensity * softTextureStrength(pressureSum / count, props.textureDepthMin, props.textureDepthResponse) : textureDensity;
    for (let i = 0; i < count; i++) {
      const offset = i * 7;
      const x = dabsArray[offset];
      const y = dabsArray[offset + 1];
      let size = dabsArray[offset + 2];
      let alpha = dabsArray[offset + 4];
      const strokeAngle = dabsArray[offset + 5];
      const tilt = dabsArray[offset + 6]; // 0 upright … 1 flat (worker), 0 when the device has no tilt
      if (size <= 0 || alpha <= 0) continue;

      let selectedTip = parametricTipTex ?? customTip;
      let dabIndex = stroke.strokeDabIndex;
      if (localPaint) {
        dabIndex = stroke.strokeDabIndex++;
        if (stroke.lastDabPos) {
          let dx = x - stroke.lastDabPos.x;
          let dy = y - stroke.lastDabPos.y;
          if (wrappedPoints) {
            dx -= Math.round(dx / this.canvasWidth) * this.canvasWidth;
            dy -= Math.round(dy / this.canvasHeight) * this.canvasHeight;
          }
          const distance = Math.hypot(dx, dy);
          stroke.strokeDistancePx += distance;
          if (dual) stroke.dualDistanceAcc += distance;
          stroke.lastDabPos.x = x;
          stroke.lastDabPos.y = y;
        } else {
          stroke.lastDabPos = { x, y };
        }
        if (multiTipCount > 0) {
          const previous = stroke.lastTipIndex;
          const index = selectBrushTipIndex(multiTipCount, tipPlayMode, dabIndex, previous, Math.random());
          stroke.lastTipIndex = index;
          selectedTip = multiTipTextures[index - Number(prependCustomTip)]?.texture ?? customTip;
        }
      }

      // 1. Strict Selection Mask Restriction (quick bounding skip; exact per-pixel clipping uses dst-in below)
      if (!wrappedPoints && needsSelectionClip && this.activeSelectionMask) {
        const maskFactor = getSelectionMaskFactor(
          this.activeSelectionMask,
          x,
          y,
          this.canvasWidth,
          this.canvasHeight
        );
        if (maskFactor <= 0.001) {
          const checkRadius = Math.min(size * 0.55 + 1, 64);
          const diag = checkRadius * 0.707;
          const touches =
            getSelectionMaskFactor(this.activeSelectionMask, x - checkRadius, y, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x + checkRadius, y, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x, y - checkRadius, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x, y + checkRadius, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x - diag, y - diag, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x + diag, y - diag, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x - diag, y + diag, this.canvasWidth, this.canvasHeight) > 0 ||
            getSelectionMaskFactor(this.activeSelectionMask, x + diag, y + diag, this.canvasWidth, this.canvasHeight) > 0;
          if (!touches) {
            continue;
          }
        }
      }

      const pressure = dabsArray[offset + 3];
      const targetRgb = hasColorDynamics ? evaluateColorDynamics(brushRgb, secondaryRgb, colorDynamics, {
        pressure,
        tilt,
        strokeProgress: Math.min(1, stroke.strokeDistancePx / gradientLength),
        randH: Math.random(),
        randS: Math.random(),
        randL: Math.random(),
        randMix: Math.random(),
        randFgBg: Math.random(),
        velocity: stroke.velocity,
        strokeRandH: stroke.strokeRandH,
        strokeRandS: stroke.strokeRandS,
        strokeRandL: stroke.strokeRandL,
        strokeRandMix: stroke.strokeRandMix,
        fgBgChannel: props.dynamics?.colorMix,
        mixColor,
      }, props) : brushRgb;

      let dabRgb = targetRgb;
      let alphaMultiplier = 1;
      // Brush Engine v3: Sensor matrix hue modulation
      if (v3?.sensorMatrix?.hue) {
        const hueShift = evaluateSensorMatrixChannel(v3.sensorMatrix, 'hue', {
          pressure,
          tilt,
          velocity: stroke.velocity,
          distance: Math.min(1, stroke.strokeDistancePx / 500),
          fade: Math.max(0, 1 - stroke.strokeDistancePx / 500),
          random: Math.random(),
          angle: (strokeAngle + Math.PI) / (Math.PI * 2),
          ...stroke.sensors,
        }, 0.5);
        if (Math.abs(hueShift - 0.5) > 0.005) {
          const { h, s, l } = rgbToHsl(dabRgb.r, dabRgb.g, dabRgb.b);
          const shifted = hslToRgb(((h + (hueShift - 0.5) * 360) % 360 + 360) % 360, s, l);
          dabRgb = { r: shifted.r, g: shifted.g, b: shifted.b };
        }
      }

      if (v3Mode === 'clone' && v3) {
        if (!stroke.cloneStrokeAnchor) stroke.cloneStrokeAnchor = { x, y };
        const ox = v3.cloneFilter.sourceOffsetX;
        const oy = v3.cloneFilter.sourceOffsetY;
        const [ur, ug, ub, ua] = sampleMixerUnder(x + ox, y + oy);
        if (ua > 8) {
          dabRgb = {
            r: Math.min(255, Math.max(0, (ur * 255) / ua)),
            g: Math.min(255, Math.max(0, (ug * 255) / ua)),
            b: Math.min(255, Math.max(0, (ub * 255) / ua)),
          };
          alphaMultiplier = Math.min(1, ua / 255);
        } else {
          continue;
        }
      } else if (v3Mode === 'filter' && v3) {
        const rad = Math.max(2, size * 0.32);
        const fKind = v3.cloneFilter.filterKind;
        const fStr = v3.cloneFilter.filterStrength;
        const [cr, cg, cb, ca] = sampleMixerUnder(x, y);
        if (ca < 8) continue;
        const baseR = Math.min(255, (cr * 255) / ca);
        const baseG = Math.min(255, (cg * 255) / ca);
        const baseB = Math.min(255, (cb * 255) / ca);
        let outR = baseR, outG = baseG, outB = baseB;
        if (fKind === 'blur' || fKind === 'sharpen') {
          const ring: Array<[number, number]> = [
            [-rad, 0], [rad, 0], [0, -rad], [0, rad],
            [-rad * 0.7, -rad * 0.7], [rad * 0.7, -rad * 0.7],
            [-rad * 0.7, rad * 0.7], [rad * 0.7, rad * 0.7],
          ];
          let sr = baseR, sg = baseG, sb = baseB, cnt = 1;
          for (const [dx, dy] of ring) {
            const [nr, ng, nb, na] = sampleMixerUnder(x + dx, y + dy);
            if (na >= 16) {
              sr += Math.min(255, (nr * 255) / na);
              sg += Math.min(255, (ng * 255) / na);
              sb += Math.min(255, (nb * 255) / na);
              cnt++;
            }
          }
          const avgR = sr / cnt, avgG = sg / cnt, avgB = sb / cnt;
          if (fKind === 'blur') {
            outR = baseR + (avgR - baseR) * fStr;
            outG = baseG + (avgG - baseG) * fStr;
            outB = baseB + (avgB - baseB) * fStr;
          } else {
            const gain = 1 + fStr * 1.4;
            outR = Math.max(0, Math.min(255, avgR + (baseR - avgR) * gain));
            outG = Math.max(0, Math.min(255, avgG + (baseG - avgG) * gain));
            outB = Math.max(0, Math.min(255, avgB + (baseB - avgB) * gain));
          }
        } else if (fKind === 'dodge') {
          const lift = 1 + fStr * 0.65;
          outR = Math.min(255, baseR * lift + fStr * 28);
          outG = Math.min(255, baseG * lift + fStr * 28);
          outB = Math.min(255, baseB * lift + fStr * 28);
        } else if (fKind === 'burn') {
          const dark = Math.max(0.15, 1 - fStr * 0.55);
          outR = baseR * dark;
          outG = baseG * dark;
          outB = baseB * dark;
        } else {
          const { h, s, l } = rgbToHsl(baseR, baseG, baseB);
          const nextS = fKind === 'saturate'
            ? Math.min(1, s + fStr * (1 - s) * 0.85)
            : Math.max(0, s * (1 - fStr * 0.85));
          const converted = hslToRgb(h, nextS, l);
          outR = converted.r;
          outG = converted.g;
          outB = converted.b;
        }
        dabRgb = { r: outR, g: outG, b: outB };
        alphaMultiplier = Math.max(0.15, Math.min(0.85, fStr * 0.72));
      } else if (usesMixer) {
        const smudgeCfg = isColorSmudgeV3 && v3 ? v3.colorSmudge : null;
        const smMatrixMod = v3?.sensorMatrix?.smudge
          ? evaluateSensorMatrixChannel(v3.sensorMatrix, 'smudge', {
              pressure, tilt, velocity: stroke.velocity,
              distance: Math.min(1, stroke.strokeDistancePx / 500),
              fade: Math.max(0, 1 - stroke.strokeDistancePx / 500),
              random: Math.random(),
              angle: (strokeAngle + Math.PI) / (Math.PI * 2),
              ...stroke.sensors,
            }, 1)
          : 1;
        const sampleR = Math.max(1, size * 0.34 * (smudgeCfg ? smudgeCfg.smudgeRadius : 1));
        const acrossX = -Math.sin(strokeAngle) * sampleR;
        const acrossY = Math.cos(strokeAngle) * sampleR;
        const aheadX = acrossY * 0.65;
        const aheadY = -acrossX * 0.65;
        const offsets: Array<[number, number]> = [
          [0, 0],
          [acrossX, acrossY],
          [-acrossX, -acrossY],
          [aheadX + acrossX * 0.5, aheadY + acrossY * 0.5],
          [aheadX - acrossX * 0.5, aheadY - acrossY * 0.5],
        ];
        let sumR = 0, sumG = 0, sumB = 0, sumW = 0;
        for (const [ox, oy] of offsets) {
          const [ur, ug, ub, ua] = sampleMixerUnder(x + ox, y + oy);
          if (ua >= 24) {
            const w = ua / 255;
            sumR += Math.min(255, Math.max(0, (ur * 255) / ua)) * w;
            sumG += Math.min(255, Math.max(0, (ug * 255) / ua)) * w;
            sumB += Math.min(255, Math.max(0, (ub * 255) / ua)) * w;
            sumW += w;
          }
        }
        const sampledRgb = sumW > 0 ? { r: sumR / sumW, g: sumG / sumW, b: sumB / sumW } : null;
        if (isKubelkaWetV3 && v3) {
          const paperH = samplePaperGrainHeight(x, y, props.textureScale ?? 1);
          const kmResult = stepKubelkaWetMix({
            reservoir: stroke.reservoirColor,
            foreground: targetRgb,
            sampledCanvas: sampledRgb,
            sampledAlpha: sumW / offsets.length,
            pressure,
            strokeDistancePx: stroke.strokeDistancePx,
            paperHeight: paperH,
            config: v3.kubelkaWet,
          });
          stroke.reservoirColor = kmResult.nextReservoir;
          dabRgb = kmResult.dabColor;
          alphaMultiplier = kmResult.alphaMultiplier;
        } else {
          const effMix = smudgeCfg ? Math.min(1, smudgeCfg.smudgeRate * smMatrixMod) : colorMixing;
          const effAmount = smudgeCfg ? smudgeCfg.colorRate : paintAmount;
          const effStretch = smudgeCfg ? smudgeCfg.smudgeLength : colorStretch;
          const effMixMode: BrushMixMode = smudgeCfg
            ? (smudgeCfg.mode === 'dulling' ? 'blend' : 'smudge')
            : mixMode;
          const result = stepPigmentReservoir(stroke.reservoirColor, targetRgb, sampledRgb, {
            mixMode: effMixMode,
            pigmentBlendMode,
            pigmentStrength,
            colorMixing: effMix,
            paintAmount: effAmount,
            colorStretch: effStretch,
            pressure,
            sampledAlpha: sumW / offsets.length,
            strokeDistancePx: stroke.strokeDistancePx,
            chargeDepletion,
            hasSampledSmudge: stroke.smudgeSampled,
          });
          stroke.reservoirColor = result.nextReservoir;
          stroke.smudgeSampled = result.smudgeSampled;
          if (result.skipDab) continue;
          dabRgb = result.dabColor;
          alphaMultiplier = result.alphaMultiplier;
        }
      } else if (chargeDepletion > 0) {
        const chargeLength = 200 + Math.max(0, Math.min(1, paintAmount)) * 1800;
        alphaMultiplier = Math.max(0.12, Math.exp(-stroke.strokeDistancePx * chargeDepletion / chargeLength));
      }
      const dabColor = dabRgb === brushRgb ? baseColorHex : rgbToHex(Math.round(dabRgb.r), Math.round(dabRgb.g), Math.round(dabRgb.b));

      // 3. Tip angle and tilt
      const rotation =
        angleMode === 'fixed' ? tipAngle
          : angleMode === 'pen' ? strokeAngle + tipAngle // the worker put the pen's angle in this slot
            : strokeAngle + tipAngle;
      const mirrorX = engine && props.flipX && Math.random() < 0.5 ? -1 : 1;
      const mirrorY = engine && props.flipY && Math.random() < 0.5 ? -1 : 1;
      let roundness = tipRoundness;
      if (varyRoundness) {
        const rand = Math.random();
        roundness *= evaluateDynamicChannel(roundnessChannel, { pressure, tilt, velocity: stroke.velocity, rand }, 1)
          * evaluateSensorMatrixChannel(v3?.sensorMatrix, 'roundness', {
            pressure, tilt, velocity: stroke.velocity,
            distance: Math.min(1, stroke.strokeDistancePx / 500),
            fade: Math.max(0, 1 - stroke.strokeDistancePx / 500),
            random: rand,
            angle: (strokeAngle + Math.PI) / (Math.PI * 2),
            ...stroke.sensors,
          }, 1);
        roundness = Math.max(0.05, roundness);
      }
      const nominalSize = size;
      if (tiltSize > 0 && tilt > 0) size *= 1 + tiltSize * tilt * 1.5;
      if (antialiasFineInk && size < 1.6) {
        // Small dabs can miss every pixel center. Keep their coverage proportional to
        // area until 8-bit alpha would quantize away the lightest contacts.
        const coverage = size / 1.6;
        alpha *= coverage * Math.max(coverage, 0.27);
        size = 1.6;
      }

      const pointsToStamp = wrappedPoints?.[i] ?? (isSymmetry ? rulerMgr.getSymmetryPoints({ x, y }) : [{ x, y }]);

      if (selectedTip) {
        const scaleMode = antiAlias === 'none' ? 'nearest' : 'linear';
        if (selectedTip.source.scaleMode !== scaleMode) selectedTip.source.scaleMode = scaleMode;
      }
      let spacingRatio = 1;
      if (engine && !selectedTip && !airbrush && antiAlias !== 'none') {
        const minStep = nominalSize >= 4 ? 0.8
          : this.previewMode && !isPencil ? 0.35 : Math.max(0.25, nominalSize * 0.2);
        spacingRatio = Math.max(minStep, nominalSize * configuredSpacing) / size;
      }
      const dabEntry = selectedTip
        ? engine && !airbrush && !isPencil && hardness >= 0.85 && v3Mode === 'standard'
          && props.size <= 256 && !dual && !v3?.gradientMapTip.enabled
          ? this.sampledTips.get(selectedTip, antiAlias, pickTipBucket(size))
          : { texture: selectedTip, scaleRatio: 1 }
        : isPencil
          ? this.getOrCreatePencilTipEntry(hardness, antiAlias, size, spacingRatio)
          : this.getOrCreateProceduralTipEntry(hardness, antiAlias, size, airbrush, spacingRatio);

      const isPixelEdge = antiAlias === 'none';
      const mainWidth = (isPixelEdge ? Math.max(1, Math.round(size)) : size) * dabEntry.scaleRatio;
      const dualStep = Math.max(1.5, mainWidth * dualRatio * dualSpacing);
      const emitSecondary = dual && pointsToStamp.length > 0 && (!stroke.dualStamped || stroke.dualDistanceAcc >= dualStep);
      const secondaryTip = emitSecondary ? this.getDualTipShapeTexture(dualShape, dabEntry.texture) : null;
      const scatterSeed = emitSecondary ? Math.random() * 1000 : 0;
      if (emitSecondary) {
        stroke.dualStamped = true;
        stroke.dualDistanceAcc %= dualStep;
      }
      for (const pt of pointsToStamp) {
        const effectiveAlpha = isPixelEdge ? alphaMultiplier : Math.max(0, Math.min(1, alpha * alphaMultiplier));
        const tintHex = keepTipColor ? 0xffffff : dabColor;

        // Brush Engine v3 specialized PaintOps:
        if (v3 && v3Mode === 'sketch') {
          const hist = stroke.sketchHistory;
          const rMax = v3.sketchHatch.connectRadius;
          const lineW = Math.max(0.7, size * v3.sketchHatch.lineWeight);
          const colorInt = Number.parseInt(dabColor.slice(1), 16);
          if (hist.length > 0) {
            const prevPt = hist[hist.length - 1];
            this.v3Graphics.moveTo(prevPt.x, prevPt.y).lineTo(pt.x, pt.y)
              .stroke({ width: lineW * 1.15, color: colorInt, alpha: effectiveAlpha * 0.85, cap: 'round' });
            expandV3Bounds(prevPt.x, prevPt.y, lineW + 2);
            expandV3Bounds(pt.x, pt.y, lineW + 2);
            v3GraphicsUsed = true;
            const stepSkip = Math.max(1, Math.round(1 / Math.max(0.1, v3.sketchHatch.lineDensity)));
            for (let hi = hist.length - 2; hi >= 0; hi -= stepSkip) {
              const hp = hist[hi];
              const dist = Math.hypot(pt.x - hp.x, pt.y - hp.y);
              if (dist > 2 && dist <= rMax) {
                const fade = (1 - dist / rMax) * v3.sketchHatch.lineDensity;
                this.v3Graphics.moveTo(hp.x, hp.y).lineTo(pt.x, pt.y)
                  .stroke({ width: Math.max(0.5, lineW * 0.72), color: colorInt, alpha: Math.min(0.85, effectiveAlpha * fade * 0.75), cap: 'round' });
                expandV3Bounds(hp.x, hp.y, lineW + 2);
              }
            }
          }
          hist.push({ x: pt.x, y: pt.y });
          if (hist.length > 56) hist.shift();
          continue;
        }

        if (v3 && v3Mode === 'hatching') {
          const segs = generateHatchSegments(pt.x, pt.y, size, effectiveAlpha, pressure, v3.sketchHatch);
          const colorInt = Number.parseInt(dabColor.slice(1), 16);
          for (const seg of segs) {
            this.v3Graphics.moveTo(seg.x0, seg.y0).lineTo(seg.x1, seg.y1)
              .stroke({ width: seg.width, color: colorInt, alpha: seg.alpha, cap: 'round' });
            expandV3Bounds(seg.x0, seg.y0, seg.width + 2);
            expandV3Bounds(seg.x1, seg.y1, seg.width + 2);
            v3GraphicsUsed = true;
          }
          continue;
        }

        if (v3 && v3Mode === 'silhouette') {
          const poly = stroke.silhouettePoints;
          if (poly.length === 0 || Math.hypot(pt.x - poly[poly.length - 1].x, pt.y - poly[poly.length - 1].y) >= 2.5) {
            poly.push({ x: pt.x, y: pt.y });
          }
          const colorInt = Number.parseInt(dabColor.slice(1), 16);
          if (poly.length >= 3) {
            const first = poly[0];
            const prev = poly[poly.length - 2];
            this.v3Graphics.poly([first.x, first.y, prev.x, prev.y, pt.x, pt.y], true)
              .fill({ color: colorInt, alpha: v3.silhouette.fillOpacity });
            expandV3Bounds(first.x, first.y, 3);
            expandV3Bounds(prev.x, prev.y, 3);
            expandV3Bounds(pt.x, pt.y, 3);
            if (v3.silhouette.outlineWidth > 0) {
              this.v3Graphics.moveTo(prev.x, prev.y).lineTo(pt.x, pt.y)
                .stroke({ width: v3.silhouette.outlineWidth, color: colorInt, alpha: 1, cap: 'round' });
            }
            v3GraphicsUsed = true;
          } else {
            this.v3Graphics.circle(pt.x, pt.y, Math.max(1.5, size * 0.25))
              .fill({ color: colorInt, alpha: v3.silhouette.fillOpacity });
            expandV3Bounds(pt.x, pt.y, size * 0.35 + 2);
            v3GraphicsUsed = true;
          }
          continue;
        }

        if (v3 && (v3Mode === 'bristle' || v3Mode === 'ribbon' || v3Mode === 'particle')) {
          const subDabs = v3Mode === 'bristle'
            ? generateBristleStrands(pt.x, pt.y, size, effectiveAlpha, rotation, pressure, stroke.strokeDistancePx, v3.bristle)
            : v3Mode === 'ribbon'
              ? generateRibbonSubDabs(pt.x, pt.y, size, effectiveAlpha, rotation, stroke.strokeDistancePx, v3.ribbonParticle)
              : generateParticleSubDabs(pt.x, pt.y, size, effectiveAlpha, rotation, dabIndex, v3.ribbonParticle);
          for (const sd of subDabs) {
            const sub = this.spritePool.pop() || new Sprite(dabEntry.texture);
            sub.texture = dabEntry.texture;
            sub.roundPixels = false;
            sub.anchor.set(0.5);
            sub.position.set(sd.x, sd.y);
            sub.width = sd.size * dabEntry.scaleRatio;
            sub.height = sd.size * (v3Mode === 'ribbon' ? Math.max(0.35, roundness) : roundness) * dabEntry.scaleRatio;
            sub.scale.set(sub.scale.x * mirrorX, sub.scale.y * mirrorY);
            sub.rotation = sd.angle;
            sub.tint = tintHex;
            sub.alpha = sd.alpha;
            sub.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
            this.stampBatch.addChild(sub);
          }
          continue;
        }

        if (v3 && v3Mode === 'tangent_normal' && !isEraser) {
          const tiltAngle = strokeAngle;
          const tX = Math.cos(tiltAngle) * tilt;
          const tY = Math.sin(tiltAngle) * tilt;
          const normalTex = this.getOrCreateTangentNormalTipTexture(
            v3.tangentNormal,
            strokeAngle,
            tX,
            tY,
            pressure,
          );
          const ns = this.spritePool.pop() || new Sprite(normalTex);
          ns.texture = normalTex;
          ns.roundPixels = false;
          ns.anchor.set(0.5);
          ns.position.set(pt.x, pt.y);
          ns.width = size;
          ns.height = size * roundness;
          ns.rotation = 0;
          ns.tint = 0xffffff;
          ns.alpha = effectiveAlpha;
          ns.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
          this.stampBatch.addChild(ns);
          continue;
        }

        if (v3 && v3.gradientMapTip.enabled && !isEraser && !marker) {
          const gradTex = this.getOrCreateGradientMapTipTexture(
            v3.gradientMapTip,
            dabRgb,
            secondaryRgb ?? { r: 255, g: 255, b: 255 },
            hardness,
            v3.parametricTip.enabled ? v3.parametricTip : null,
          );
          const gs = this.spritePool.pop() || new Sprite(gradTex);
          gs.texture = gradTex;
          gs.roundPixels = false;
          gs.anchor.set(0.5);
          gs.position.set(pt.x, pt.y);
          gs.width = size;
          gs.height = size * roundness;
          gs.scale.set(gs.scale.x * mirrorX, gs.scale.y * mirrorY);
          gs.rotation = rotation;
          gs.tint = 0xffffff;
          gs.alpha = effectiveAlpha;
          gs.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
          this.stampBatch.addChild(gs);
          continue;
        }

        if (v3 && v3Mode === 'impasto') {
          const lightRad = (v3.impasto.lightAngle * Math.PI) / 180;
          const shift = Math.max(1, size * 0.14 * v3.impasto.depth);
          const lx = Math.cos(lightRad) * shift;
          const ly = Math.sin(lightRad) * shift;
          if (v3.impasto.shadow > 0.02) {
            const sh = this.spritePool.pop() || new Sprite(dabEntry.texture);
            sh.texture = dabEntry.texture;
            sh.roundPixels = false;
            sh.anchor.set(0.5);
            sh.position.set(pt.x - lx, pt.y - ly);
            sh.width = size * dabEntry.scaleRatio * (1 + v3.impasto.ridge * 0.08);
            sh.height = size * roundness * dabEntry.scaleRatio * (1 + v3.impasto.ridge * 0.08);
            sh.scale.set(sh.scale.x * mirrorX, sh.scale.y * mirrorY);
            sh.rotation = rotation;
            sh.tint = rgbToHex(
              Math.max(0, Math.round(dabRgb.r * 0.42)),
              Math.max(0, Math.round(dabRgb.g * 0.42)),
              Math.max(0, Math.round(dabRgb.b * 0.48)),
            );
            sh.alpha = Math.min(0.85, effectiveAlpha * v3.impasto.shadow * 0.55);
            sh.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
            this.stampBatch.addChild(sh);
          }
          const body = this.spritePool.pop() || new Sprite(dabEntry.texture);
          body.texture = dabEntry.texture;
          body.roundPixels = false;
          body.anchor.set(0.5);
          body.position.set(pt.x, pt.y);
          body.width = size * dabEntry.scaleRatio;
          body.height = size * roundness * dabEntry.scaleRatio;
          body.scale.set(body.scale.x * mirrorX, body.scale.y * mirrorY);
          body.rotation = rotation;
          body.tint = tintHex;
          body.alpha = effectiveAlpha;
          body.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
          this.stampBatch.addChild(body);
          if (v3.impasto.specular > 0.02) {
            const hi = this.spritePool.pop() || new Sprite(dabEntry.texture);
            hi.texture = dabEntry.texture;
            hi.roundPixels = false;
            hi.anchor.set(0.5);
            hi.position.set(pt.x + lx * 0.72, pt.y + ly * 0.72);
            hi.width = size * dabEntry.scaleRatio * (0.62 - v3.impasto.ridge * 0.14);
            hi.height = size * roundness * dabEntry.scaleRatio * (0.62 - v3.impasto.ridge * 0.14);
            hi.scale.set(hi.scale.x * mirrorX, hi.scale.y * mirrorY);
            hi.rotation = rotation;
            hi.tint = rgbToHex(
              Math.min(255, Math.round(dabRgb.r + (255 - dabRgb.r) * 0.78)),
              Math.min(255, Math.round(dabRgb.g + (255 - dabRgb.g) * 0.78)),
              Math.min(255, Math.round(dabRgb.b + (255 - dabRgb.b) * 0.78)),
            );
            hi.alpha = Math.min(0.75, effectiveAlpha * v3.impasto.specular * 0.42);
            hi.blendMode = isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal';
            this.stampBatch.addChild(hi);
          }
          continue;
        }

        const sprite = this.spritePool.pop() || new Sprite(dabEntry.texture);
        sprite.texture = dabEntry.texture;
        sprite.roundPixels = isPixelEdge;
        if (isPixelEdge) {
          const pxW = Math.max(1, Math.round(size));
          const pxH = Math.max(1, Math.round(pxW * roundness));
          sprite.anchor.set(mirrorX < 0 ? 1 : 0, mirrorY < 0 ? 1 : 0);
          sprite.position.set(Math.round(pt.x - pxW * 0.5), Math.round(pt.y - pxH * 0.5));
          sprite.width = pxW * dabEntry.scaleRatio;
          sprite.height = pxH * dabEntry.scaleRatio;
          sprite.rotation = 0;
        } else {
          sprite.anchor.set(0.5);
          sprite.position.set(pt.x, pt.y);
          sprite.width = size * dabEntry.scaleRatio;
          sprite.height = size * roundness * dabEntry.scaleRatio;
          const grainX = wrappedPoints ? x : pt.x;
          const grainY = wrappedPoints ? y : pt.y;
          sprite.rotation = isPencil ? rotation + (Math.sin(grainX * 12.9898 + grainY * 78.233) * Math.PI) : rotation;
        }

        if (mirrorX < 0 || mirrorY < 0) sprite.scale.set(sprite.scale.x * mirrorX, sprite.scale.y * mirrorY);

        if (isEraser) {
          // Selection clipping uses coverage in a scratch texture before erasing the layer.
          sprite.blendMode = useScratch ? 'normal' : 'erase';
          sprite.tint = 0xffffff;
          sprite.alpha = dedicatedEraser ? alpha : effectiveAlpha;
        } else if (marker) {
          sprite.tint = dabColor;
          if (isAlphaLocked && !useScratch) {
            sprite.alpha = 1;
            sprite.blendMode = MARKER_COLOR_BLEND as any;
          } else {
            // alpha never builds past this dab's strength: the stroke caps at its opacity
            sprite.alpha = effectiveAlpha;
            sprite.blendMode = 'max';
            if (!useScratch) {
              const colorPass = this.spritePool.pop() || new Sprite(dabEntry.texture);
              colorPass.texture = dabEntry.texture;
              colorPass.roundPixels = sprite.roundPixels;
              colorPass.anchor.copyFrom(sprite.anchor);
              colorPass.position.copyFrom(sprite.position);
              colorPass.scale.copyFrom(sprite.scale);
              colorPass.rotation = sprite.rotation;
              colorPass.tint = dabColor;
              colorPass.alpha = 1;
              colorPass.blendMode = MARKER_COLOR_BLEND as any;
              markerColorSprites.push(colorPass);
            }
          }
        } else if (isAlphaLocked && !useScratch) {
          sprite.tint = tintHex;
          sprite.alpha = effectiveAlpha;
          sprite.blendMode = 'source-atop' as any;
        } else {
          sprite.tint = tintHex;
          sprite.alpha = effectiveAlpha;
          sprite.blendMode = 'normal';
        }

        this.stampBatch.addChild(sprite);
        if (secondaryTip) {
          this.appendDualStamps(sprite, secondaryTip, dualRatio, dualSpread, scatterSeed);
        }
      }
    }

    if (v3GraphicsUsed) {
      this.v3Graphics.blendMode = isEraser
        ? (useScratch ? 'normal' : 'erase')
        : (isAlphaLocked && !useScratch ? ('source-atop' as any) : 'normal');
      this.stampBatch.addChild(this.v3Graphics);
    }

    if (this.stampBatch.children.length > 0) {
      // The box of what was really stamped (symmetry adds mirrored dabs outside the input's box)
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const regions: Rect[] = [];
      for (const child of this.stampBatch.children) {
        if (child instanceof Sprite) {
          const r = Math.max(child.width, child.height) * 0.75 + 2; // covers any rotation
          const cx = child.roundPixels ? child.x + child.width / 2 : child.x;
          const cy = child.roundPixels ? child.y + child.height / 2 : child.y;
          regions.push({ x: cx - r, y: cy - r, w: 2 * r, h: 2 * r });
          x0 = Math.min(x0, cx - r); x1 = Math.max(x1, cx + r);
          y0 = Math.min(y0, cy - r); y1 = Math.max(y1, cy + r);
        } else if (child === this.v3Graphics && Number.isFinite(v3MinX)) {
          regions.push({ x: v3MinX, y: v3MinY, w: Math.max(1, v3MaxX - v3MinX), h: Math.max(1, v3MaxY - v3MinY) });
          x0 = Math.min(x0, v3MinX); x1 = Math.max(x1, v3MaxX);
          y0 = Math.min(y0, v3MinY); y1 = Math.max(y1, v3MaxY);
        }
      }
      const stampBox = clipBrushBox(x0, y0, x1, y1, bounds);
      if (this.infiniteMode && (!stampBox.w || !stampBox.h)) return this.recycleStampBatch();
      const { x: sbx, y: sby } = stampBox;
      const sbw = Math.max(1, stampBox.w);
      const sbh = Math.max(1, stampBox.h);
      // Accumulate faint dabs before rounding to the layer's 8-bit channels. Repeatedly rounding
      // each dab cuts off its tail and creates visible bands where overlapping dabs cross a byte boundary.
      const scratchFits = sbw <= this.scratchLimit && sbh <= this.scratchLimit;
      // Every soft-edged or partly transparent paint brush (airbrush, mixer, watercolour…) blends in
      // float; only crisp full-strength ink and pixel brushes keep the direct path.
      const softPaint = airbrush || (!isEraser && !isPencil && antiAlias !== 'none' && !antialiasFineInk);
      // Marker strokes take the max of their dabs, so there are no faint tails to accumulate
      const precise = !marker && softPaint && this.supportsFloatColorBuffer && (!isAlphaLocked || useScratch);
      for (const colorPass of markerColorSprites) this.stampBatch.addChild(colorPass);
      if (useScratch || precise) {
        const renderRegion = ({ x, y, w, h }: Rect) =>
          this.renderShaped(targetRT, x, y, w, h, batchTextureDensity, dual, isEraser,
            Boolean(isAlphaLocked), needsSelectionClip, precise, wetEdges, regions, blendMode);
        if (!scratchFits) {
          // Opposite-edge copies can make the combined bounds cover the entire canvas.
          const size = this.scratchLimit;
          const chunks = new Map<string, Rect>();
          for (const region of regions) {
            const right = Math.min(sbx + sbw, Math.ceil(region.x + region.w));
            const bottom = Math.min(sby + sbh, Math.ceil(region.y + region.h));
            for (let y = Math.floor(Math.max(sby, region.y) / size) * size; y < bottom; y += size) {
              for (let x = Math.floor(Math.max(sbx, region.x) / size) * size; x < right; x += size) {
                const left = Math.max(x, sbx);
                const top = Math.max(y, sby);
                chunks.set(`${x}_${y}`, {
                  x: left, y: top, w: Math.min(x + size, sbx + sbw) - left, h: Math.min(y + size, sby + sbh) - top,
                });
              }
            }
          }
          for (const chunk of chunks.values()) renderRegion(chunk);
        } else {
          renderRegion({ x: sbx, y: sby, w: sbw, h: sbh });
        }
      } else {
        this.drawInto(targetRT, this.stampBatch, x0, y0, x1 - x0, y1 - y0, regions);
      }
    }

    this.recycleStampBatch();
  }

  private recycleStampBatch() {
    // Recycle previous batch sprites into pool
    for (const child of this.stampBatch.children) {
      if (child instanceof Sprite && this.spritePool.length < 500) {
        child.scale.set(1); // setting width keeps a mirrored sprite mirrored
        this.spritePool.push(child);
      }
    }
    this.stampBatch.removeChildren();
    this.dualBatch.removeChildren();
    this.wetBatch.removeChildren();
  }

  /**
   * Texture / dual brush: the batch is drawn into a scratch buffer, shaped there (paper grain
   * erased out, second tip intersected), then composited onto the layer like one dab.
   */
  /** A whole texture is rendered into directly; a sparse layer draws the box into the tiles it covers */
  private drawInto(target: BrushTarget, container: Container, x: number, y: number, w: number, h: number, regions?: readonly Rect[]) {
    if (target instanceof RenderTexture) this.renderer.render({ container, target, clear: false });
    else target.draw(container, x, y, w, h, regions);
  }

  private appendDualStamps(main: Sprite, texture: Texture, ratio: number, spread: number, seed: number) {
    const centerX = main.x + (0.5 - main.anchor.x) * main.width * Math.sign(main.scale.x);
    const centerY = main.y + (0.5 - main.anchor.y) * main.height * Math.sign(main.scale.y);
    const size = Math.max(1, main.width * ratio);
    const count = 2 + Math.round(spread * 2);
    for (let i = 0; i < count; i++) {
      const index = this.dualBatch.children.length;
      const sprite = this.dualSpritePool[index] ?? new Sprite(texture);
      if (index < 500) this.dualSpritePool[index] = sprite;
      sprite.texture = texture;
      sprite.anchor.set(0.5);
      const radius = main.width * 0.5 * spread * Math.sqrt(hash2D(i, 0, seed));
      const angle = hash2D(i, 1, seed) * Math.PI * 2;
      sprite.position.set(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius);
      sprite.width = sprite.height = size;
      sprite.rotation = hash2D(i, 2, seed) * Math.PI * 2;
      this.dualBatch.addChild(sprite);
    }
  }

  private renderEffectTexture(
    source: RenderTexture, target: RenderTexture, width: number, height: number,
    mode: Sprite['blendMode'] | 'dst-in', alpha = 1,
  ) {
    // Each pass binds its own target and samples the other render texture.
    const view = new Texture({ source: source.source, frame: new Rectangle(0, 0, width, height) });
    this.effectSprite.texture = view;
    this.effectSprite.blendMode = mode as Sprite['blendMode'];
    this.effectSprite.alpha = alpha;
    try {
      this.renderer.render({ container: this.effectBatch, target, clear: false });
    } finally {
      this.effectSprite.texture = Texture.EMPTY;
      view.destroy(false);
    }
  }

  private renderWetEdges(scratch: RenderTexture, bx: number, by: number, bw: number, bh: number) {
    const props = this.currentProperties;
    const edge = computeWetEdgeParams(props.wetEdgeStrength, props.wetEdgeWidth, props.wetEdgeDarkness, hexToRgb(props.color));
    if (edge.innerEraseAlpha <= 0 && edge.rimAlpha <= 0.01) return;

    const batch = this.wetBatch;
    const mainSprites = this.stampBatch.children as Sprite[];
    batch.removeChildren();
    batch.position.set(-bx, -by);
    for (let i = 0; i < mainSprites.length; i++) {
      const main = mainSprites[i];
      const sprite = this.wetSpritePool[i] ?? new Sprite(main.texture);
      if (i < 500) this.wetSpritePool[i] = sprite;
      sprite.texture = main.texture;
      sprite.anchor.set(0.5);
      sprite.position.set(
        main.x + (0.5 - main.anchor.x) * main.width * Math.sign(main.scale.x),
        main.y + (0.5 - main.anchor.y) * main.height * Math.sign(main.scale.y),
      );
      sprite.scale.copyFrom(main.scale); // setting width below keeps a mirrored tip mirrored
      sprite.rotation = main.rotation;
      sprite.width = main.width * edge.innerScale;
      sprite.height = main.height * edge.innerScale;
      sprite.alpha = main.alpha * edge.innerEraseAlpha;
      sprite.tint = 0xffffff;
      sprite.blendMode = 'erase';
      batch.addChild(sprite);
    }
    this.renderer.render({ container: batch, target: scratch, clear: false });

    if (edge.rimAlpha > 0.01) {
      const rim = (this.wetRimRT = this.ensureRT(this.wetRimRT, bw, bh));
      const tint = rgbToHex(edge.rimRgb.r, edge.rimRgb.g, edge.rimRgb.b);
      const rimSprites = batch.children as Sprite[];
      for (let i = 0; i < rimSprites.length; i++) {
        const sprite = rimSprites[i];
        sprite.width = mainSprites[i].width;
        sprite.height = mainSprites[i].height;
        sprite.alpha = mainSprites[i].alpha;
        sprite.tint = tint;
        sprite.blendMode = 'normal';
      }
      this.renderer.render({ container: batch, target: rim, clear: true, clearColor: [0, 0, 0, 0] });
      for (const sprite of rimSprites) {
        sprite.width *= edge.innerScale;
        sprite.height *= edge.innerScale;
        sprite.alpha = 1;
        sprite.blendMode = 'erase';
      }
      this.renderer.render({ container: batch, target: rim, clear: false });
      this.renderEffectTexture(rim, scratch, bw, bh, 'normal', edge.rimAlpha);
    }
  }

  private renderShaped(
    targetRT: BrushTarget, bx: number, by: number, bw: number, bh: number,
    textureDensity: number, dual: boolean, isEraser: boolean, isAlphaLocked: boolean,
    clipWithSelectionMask = false, precise = false, wetEdges = false, regions?: readonly Rect[], blendMode: StrokeBlendMode = 'normal',
  ) {
    const props = this.currentProperties;
    let scratch = precise
      ? (this.airbrushRT = this.ensureRT(this.airbrushRT, bw, bh, 'rgba16float'))
      : (this.scratchRT = this.ensureRT(this.scratchRT, bw, bh));
    this.stampBatch.mask = null;
    this.stampBatch.position.set(-bx, -by);
    this.renderer.render({ container: this.stampBatch, target: scratch, clear: true, clearColor: [0, 0, 0, 0] });
    this.stampBatch.position.set(0, 0);

    if (wetEdges) this.renderWetEdges(scratch, bx, by, bw, bh);

    if (dual) {
      const dualRT = (this.dualRT = this.ensureRT(this.dualRT, bw, bh));
      const dualMode = props.dualBlendMode ?? 'multiply';
      this.dualBatch.position.set(-bx, -by);
      this.renderer.render({ container: this.dualBatch, target: dualRT, clear: true, clearColor: [0, 0, 0, 0] });
      switch (dualMode) {
        case 'screen':
        case 'overlay':
          if (this.dualBatch.children.length > 0) {
            this.renderEffectTexture(scratch, dualRT, bw, bh, 'dst-in');
            this.renderEffectTexture(dualRT, scratch, bw, bh, dualMode, dualMode === 'screen' ? 0.55 : 0.75);
          }
          break;
        case 'subtract':
          this.renderEffectTexture(dualRT, scratch, bw, bh, 'erase', 0.85);
          break;
        default:
          this.renderEffectTexture(dualRT, scratch, bw, bh, 'dst-in', dualMode === 'darken' ? 0.78 : 1);
      }
    }

    if (textureDensity > 0) {
      // 橡皮擦自動反轉: the eraser takes the grain away where painting with it would have put paint
      const paperTex = this.getPaperTexture(Boolean(props.textureInvert) !== (isEraser && Boolean(props.textureEraserInvert)));
      const scale = Math.max(0.25, props.textureScale ?? 1);
      const x = bx - (this.grainRun?.x ?? 0), y = by - (this.grainRun?.y ?? 0);
      const texMode = props.textureBlendMode;
      if (texMode === 'multiply' || texMode === 'overlay') {
        if (this.paperPass?.ink !== scratch || this.paperPass.paper !== paperTex) {
          this.paperPass?.destroy();
          this.paperPass = new PaperGrain(scratch, paperTex);
        }
        if (this.paperRT && this.paperRT.source.format !== scratch.source.format) {
          this.paperRT.destroy(true);
          this.paperRT = null;
        }
        this.paperRT = this.ensureRT(this.paperRT, bw, bh, precise ? 'rgba16float' : undefined);
        this.paperPass.render(this.renderer, this.paperRT, x, y, bw, bh, scale, textureDensity, texMode === 'overlay');
        scratch = this.paperRT;
      } else {
        const holder = new Container();
        const paper = new TilingSprite({ texture: paperTex, width: bw, height: bh });
        paper.tileScale.set(scale);
        paper.tilePosition.set(-x, -y);
        paper.alpha = Math.min(1, textureDensity);
        paper.blendMode = 'erase';
        holder.addChild(paper);
        this.renderer.render({ container: holder, target: scratch, clear: false });
        holder.destroy({ children: true });
      }
    }

    if (clipWithSelectionMask && this.activeSelectionMask) {
      const needed = bw * bh * 4;
      if (!this.maskUploadBytes || this.maskUploadBytes.length < needed) {
        this.maskUploadBytes = new Uint8Array(needed);
      }
      const maskBytes = this.maskUploadBytes.subarray(0, needed);
      const mask = this.activeSelectionMask;
      const local = mask instanceof Uint8Array ? undefined : mask.sparse?.readRect(bx, by, bw, bh);
      const sel = mask instanceof Uint8Array ? mask : mask.data;
      const cw = this.canvasWidth;
      for (let ry = 0; ry < bh; ry++) {
        const srcRow = (by + ry) * cw + bx;
        const dstRow = ry * bw * 4;
        for (let rx = 0; rx < bw; rx++) {
          const m = local ? local[ry * bw + rx] : sel[srcRow + rx];
          const k = dstRow + rx * 4;
          maskBytes[k] = m;
          maskBytes[k + 1] = m;
          maskBytes[k + 2] = m;
          maskBytes[k + 3] = m;
        }
      }
      const maskTex = new Texture({
        source: new BufferImageSource({
          resource: maskBytes,
          width: bw,
          height: bh,
          format: 'rgba8unorm',
          alphaMode: 'premultiplied-alpha',
        }),
      });
      const holder = new Container();
      const clipSprite = new Sprite(maskTex);
      clipSprite.blendMode = 'dst-in' as any;
      holder.addChild(clipSprite);
      this.renderer.render({ container: holder, target: scratch, clear: false });
      maskTex.destroy(true);
      holder.destroy({ children: true });
    }

    const stroke = new Sprite(new Texture({ source: scratch.source, frame: new Rectangle(0, 0, bw, bh) }));
    stroke.position.set(bx, by);
    stroke.blendMode = isEraser ? 'erase' : isAlphaLocked ? ('source-atop' as any) : 'normal';
    const marker = Boolean(props.markerMode) && !isEraser;
    let markerColor: Sprite | null = null;
    if (marker) {
      // the scratch holds the stroke's capped alpha: raise the layer's alpha to it, then recolour
      stroke.blendMode = isAlphaLocked ? (MARKER_COLOR_BLEND as any) : 'max';
      if (!isAlphaLocked) {
        markerColor = new Sprite(stroke.texture);
        markerColor.position.set(bx, by);
        markerColor.blendMode = MARKER_COLOR_BLEND as any;
      }
    }
    this.composite.mask = null;
    if (blendMode !== 'normal') {
      const tiles = this.blendTiles ??= new StrokeBlend(this.renderer, detectConstrainedDevice().isConstrained ? 48 : SHADOW_TILE_BUDGET);
      const { minWorld, maxWorldX, maxWorldY } = brushWorldBounds(this.canvasWidth, this.canvasHeight, this.infiniteMode);
      try {
        tiles.draw(targetRT, stroke, {x:bx,y:by,w:bw,h:bh}, blendMode, isAlphaLocked,
          {x:minWorld,y:minWorld,w:maxWorldX-minWorld,h:maxWorldY-minWorld}, this.colorDepth === 16 && this.supportsFloatColorBuffer,
          (group, rect) => this.drawInto(targetRT, group, rect.x, rect.y, rect.w, rect.h, regions));
      } finally {
        stroke.texture.destroy(false);
        stroke.destroy();
      }
      return;
    }
    if (precise && this.compositeThroughShadow(targetRT, stroke, bx, by, bw, bh, regions)) {
      stroke.texture.destroy(false);
      stroke.destroy();
      return;
    }
    this.composite.removeChildren();
    this.composite.addChild(stroke);
    if (markerColor) this.composite.addChild(markerColor);
    this.composite.mask = null;
    this.drawInto(targetRT, this.composite, bx, by, bw, bh, regions);
    this.composite.removeChildren();
    markerColor?.destroy();
    stroke.texture.destroy(false);
    stroke.destroy();
  }

  /**
   * The brush settings panel's sample: an S stroke with a pressure swell, drawn with every engine
   * option through the same stampDabs (no selection, no rulers).
   */
  public renderPreview(width = 260, height = 72, background = 0xffffff): HTMLCanvasElement | null {
    const savedStroke = this.strokeState;
    const savedInfinite = this.infiniteMode;
    const savedW = this.canvasWidth;
    const savedH = this.canvasHeight;
    const savedMode = this.previewMode;
    const savedMask = this.stampBatch.mask;
    let rt: RenderTexture | null = null;
    try {
      rt = RenderTexture.create({ width, height, resolution: 1 });
      const bg = new Graphics().rect(0, 0, width, height).fill({ color: background });
      this.renderer.render({ container: bg, target: rt, clear: true });
      bg.destroy();
      const props = this.currentProperties;
      const dabs = computeBrushPreviewDabs(props, { width, height });
      const packedDabs = new Float32Array(dabs.length * 7);
      dabs.forEach(({ x, y, size, pressure, alpha, angle, tilt }, index) => {
        const offset = index * 7;
        packedDabs[offset] = x;
        packedDabs[offset + 1] = y;
        packedDabs[offset + 2] = size;
        packedDabs[offset + 3] = pressure;
        packedDabs[offset + 4] = alpha;
        packedDabs[offset + 5] = angle;
        packedDabs[offset + 6] = tilt;
      });
      this.infiniteMode = false;
      this.canvasWidth = width;
      this.canvasHeight = height;
      this.previewMode = true;
      this.stampBatch.mask = null;
      this.resetStrokeState();
      this.stampDabs(rt, packedDabs, dabs.length, undefined, props.isEraser ? false : undefined);
      return this.renderer.extract.canvas({ target: rt }) as HTMLCanvasElement;
    } catch (err) {
      console.warn('[BrushRenderer] preview failed:', err);
      return null;
    } finally {
      this.strokeState = savedStroke;
      this.infiniteMode = savedInfinite;
      this.canvasWidth = savedW;
      this.canvasHeight = savedH;
      this.previewMode = savedMode;
      this.stampBatch.mask = savedMask;
      this.stampBatch.position.set(0, 0);
      rt?.destroy(true);
    }
  }

  /**
   * Continuous Ping-Pong double buffering stamp:
   * Stamps dabs onto readRT, rendering composite into writeRT, then returns swapped RTs
   */
  public stampPingPong(
    readRT: RenderTexture,
    writeRT: RenderTexture,
    dabsArray: Float32Array,
    count: number,
    isEraser?: boolean,
    isAlphaLocked?: boolean
  ): RenderTexture {
    // 1. Copy previous content from readRT into writeRT
    const blitSprite = new Sprite(readRT);
    this.renderer.render({
      container: blitSprite,
      target: writeRT,
      clear: true,
      clearColor: [0, 0, 0, 0],
    });

    // 2. Stamp new dabs directly onto writeRT
    this.stampDabs(writeRT, dabsArray, count, undefined, isEraser, isAlphaLocked);

    return writeRT;
  }
}
