/**
 * AtelierSync Brush Package (.asbrush / .asbrushpack) Engine
 * Handles brush preset packaging, import/export, and auto-conversion from ABR/SUT/Images.
 */

import { AbrParser, type ParsedBrushTip } from './abr-parser';
import { exportPresetsToAbr, type AbrExportOptions } from './abr-exporter';
import { SutParser } from './sut-parser';
import { ProcreateParser } from './procreate-parser';
import { MAX_BRUSH_SIZE, MIN_BRUSH_SPACING } from './brush-spacing';
import type { PigmentBlendModel } from '../color/pigment-blend';
import type { PressureCurveConfig } from './pressure-curve';
import { normalizeBrushDynamics, normalizeColorDynamics } from './brush-dynamics';
import { externalizeBrushListAssets, resolveBrushFileAssets } from './brush-assets';
import { blobBrushFileSource, readBrushJson, type BrushFileSource } from './brush-pack-reader';
import type {
  BrushColorDynamicsConfig,
  BrushDynamicsConfig,
  BrushMixMode,
  BrushTextureBlendMode,
  BrushTipPlayMode,
  DualBrushBlendMode,
  DualTipShape,
  StrokeTaperConfig,
} from './brush-dynamics';
import type { StabilizerConfigV3, StabilizerMode } from './stabilizer';
import type { StrokeEndingStyle } from './stroke-taper-v3';
import { normalizeBrushEngineV3, type BrushEngineV3Config } from './paint-engines-v3';
import {
  decodeBrushShareCode,
  encodeBrushQrCardPng,
  encodeBrushShareCode,
  extractBrushFromQrPng,
  parseBundleBrushes,
  parseGbrBrush,
  parseGihBrush,
  parseKppBrush,
} from './open-brush-formats';

export type StrokeBlendMode = Exclude<keyof typeof import('../adjustment/adjustment-layer').ADJUSTMENT_BLEND_MODE_IDS, 'linear_dodge'>;

export interface AtelierBrushPreset {
  id: string;
  name: string;
  category?: string;
  author?: string;
  version: string;
  description?: string;
  properties: {
    size: number;
    minSize: number;
    color: string;
    opacity: number;
    flow: number;
    hardness: number;
    spacing: number;
    isEraser: boolean;
    stabilizerLevel: number;
    stabilizerMode?: StabilizerMode;
    stabilizerConfig?: Partial<StabilizerConfigV3>;
    stabilizerSpeedAdaptive?: boolean;
    stabilizerFastLevel?: number;
    strokeEndingStyle?: StrokeEndingStyle;
    engineV3?: BrushEngineV3Config;
    antiAlias?: 'none' | 'weak' | 'medium' | 'strong';
    strokeBlendMode?: StrokeBlendMode;
    pixelPerfect?: boolean;
    scatter: number;
    colorMixing?: number; // 0.0 to 1.0 (混色度)
    paintAmount?: number; // 0.0 to 1.0 (水分 / 顏料量)
    pressureCurve?: string | PressureCurveConfig;
    colorStretch?: number;
    mixMode?: BrushMixMode;
    brushType?: string;
    snapToRuler?: boolean;
    textureDensity?: number;
    textureScale?: number;
    textureInvert?: boolean;
    /** 柔和紋理: grain strength follows pen pressure */
    textureSoft?: boolean;
    /** Grain left at the lightest touch (0–1), and how late it comes in (0.25–4, 1 = even) */
    textureDepthMin?: number;
    textureDepthResponse?: number;
    /** 0 = grain lies still like paper, 1 = dragged along with the tip */
    textureMovement?: number;
    /** Erasing with this brush inverts its grain */
    textureEraserInvert?: boolean;
    /** 馬克筆混合: opacity only caps the stroke's density; colour replaces cleanly */
    markerMode?: boolean;
    /** Custom tip paints with its own colours (colour stamp) */
    tipKeepColor?: boolean;
    textureBlendMode?: BrushTextureBlendMode;
    customTextureUrl?: string | null;
    dualBrush?: boolean;
    dualSize?: number;
    dualSpacing?: number;
    dualScatter?: number;
    dualTipUrl?: string | null;
    dualBlendMode?: DualBrushBlendMode;
    dualTipShape?: DualTipShape;
    tipUrls?: string[];
    tipPlayMode?: BrushTipPlayMode;
    hueJitter?: number;
    satJitter?: number;
    valJitter?: number;
    fgBgMix?: number;
    colorDynamics?: BrushColorDynamicsConfig;
    angleMode?: 'direction' | 'pen' | 'fixed';
    tipAngle?: number;
    roundness?: number;
    tiltSize?: number;
    /** Airbrush only: how fast paint builds up while the pen rests (0–1) */
    airbrushBuildUp?: number;
    /** Stamps per step, 1–16 */
    dabCount?: number;
    /** Scatter along the stroke as well as across it */
    scatterBoth?: boolean;
    /** Mirror each stamp of the tip at random */
    flipX?: boolean;
    flipY?: boolean;
    wetEdges?: boolean;
    wetEdgeStrength?: number;
    wetEdgeWidth?: number;
    wetEdgeDarkness?: number;
    pigmentBlendMode?: PigmentBlendModel;
    pigmentStrength?: number;
    chargeDepletion?: number;
    dynamics?: BrushDynamicsConfig;
    strokeTaper?: StrokeTaperConfig;
    postCorrection?: number;
  };
  tipDataUrl?: string | null;
  tipUrls?: string[];
  textureDataUrl?: string | null;
  dualTipDataUrl?: string | null;
  tags?: string[];
  createdAt: number;
}

export interface AtelierBrushPack {
  name: string;
  author: string;
  description?: string;
  brushes: AtelierBrushPreset[];
  version: string;
  createdAt: number;
}

export const DEFAULT_COMMUNITY_PRESETS: AtelierBrushPreset[] = [
  {
    id: 'preset_thick_oil_impasto',
    name: '經典油畫厚塗筆 (Thick Impasto)',
    category: '厚塗插畫',
    author: 'Lumina Drift Studio',
    version: '2.0',
    // v1.7.1: tuned to a CSP-style mixing round brush — size and paint density follow pressure
    // (density only builds up past ~60 % pressure, lighter strokes mostly blend), full colour stretch.
    description: '濃郁厚實覆蓋感，輕壓以混色推開、重壓才堆上新顏料，筆壓控制大小與濃度',
    properties: {
      size: 201,
      minSize: 40.2,
      color: '#3B82F6',
      opacity: 1.0,
      flow: 1.0,
      hardness: 1,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      scatter: 0,
      brushType: 'brush',
      colorMixing: 1,
      paintAmount: 0.8,
      colorStretch: 1,
      mixMode: 'blend',
      pigmentBlendMode: 'subtractive',
      pigmentStrength: 0.85,
      pressureCurve: 'linear',
      dynamics: {
        size: { pressure: true, tilt: false, velocity: false, random: 0, min: 0.2 },
        opacity: { pressure: false, tilt: false, velocity: false, random: 0, min: 0 },
        flow: { pressure: true, tilt: false, velocity: false, random: 0, min: 0, pressureCurve: [0, 0, 0.6364, 0.0091, 1, 1] },
      },
    },
    tipDataUrl: null,
    tags: ['ThickPaint', 'Impasto', 'Oil'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_csp_gpen',
    name: '俐落勾線筆 (Crisp Inking Pen)',
    category: '線稿勾勒',
    author: 'Lumina Drift Studio',
    version: '1.0',
    description: '日系動漫線稿首選，高靈敏壓感與俐落收尖',
    properties: {
      size: 14,
      minSize: 0,
      color: '#1e293b',
      opacity: 1.0,
      flow: 1.0,
      hardness: 1,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      scatter: 0,
      brushType: 'pen',
      colorMixing: 0.0,
      paintAmount: 1.0,
      pressureCurve: 'linear',
    },
    tipDataUrl: null,
    tags: ['Lineart', 'Inking', 'Manga'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_pixel_art_1px',
    name: '像素畫筆（1 px 像素完美）',
    description: '固定 1 px 硬邊，筆壓不影響粗細。',
    category: '像素畫',
    author: 'Lumina Drift Studio',
    version: '1.0',
    properties: {
      size: 1, minSize: 1, color: '#000000', opacity: 1, flow: 1, hardness: 1,
      spacing: MIN_BRUSH_SPACING, antiAlias: 'none', pixelPerfect: true,
      isEraser: false, stabilizerLevel: 0, scatter: 0, brushType: 'pen', colorMixing: 0,
      dynamics: {
        size: { pressure: false, tilt: false, velocity: false, random: 0, min: 1 },
        opacity: { pressure: false, tilt: false, velocity: false, random: 0, min: 1 },
        flow: { pressure: false, tilt: false, velocity: false, random: 0, min: 1 },
      },
    },
    tipDataUrl: null,
    createdAt: Date.now(),
  },
  {
    id: 'preset_csp_watercolor',
    name: '濕染水彩筆 (Wet Watercolor)',
    category: '擬真手繪',
    author: 'Lumina Drift Studio',
    version: '1.0',
    description: '基於感壓透明度與水分浸潤混色，重現水彩柔邊暈染與堆疊感',
    properties: {
      size: 48,
      minSize: 26,
      color: '#3b82f6',
      opacity: 0.9,
      flow: 0.65,
      hardness: 0.35,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 2,
      scatter: 0,
      brushType: 'brush',
      colorMixing: 0.5,
      paintAmount: 0.75,
      wetEdgeStrength: 0.55,
      wetEdgeWidth: 0.22,
      wetEdgeDarkness: 0.35,
      pigmentBlendMode: 'subtractive',
      pressureCurve: 'linear',
    },
    tipDataUrl: null,
    tags: ['Watercolor', 'Blending', 'Organic'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_ps_thick_oil',
    name: '概念厚塗油畫 (Oil Impasto)',
    category: '厚塗插畫',
    author: 'Lumina Drift Studio',
    version: '1.0',
    description: '飽和度高、筆觸厚實，支援感壓濃淡與自然底色融合',
    properties: {
      size: 56,
      minSize: 30,
      color: '#f97316',
      opacity: 1.0,
      flow: 0.9,
      hardness: 0.58,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 2,
      scatter: 0,
      brushType: 'brush',
      colorMixing: 0.68,
      paintAmount: 0.64,
      pressureCurve: 'linear',
    },
    tipDataUrl: null,
    tags: ['ConceptArt', 'Oil', 'ThickPaint'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_soft_airbrush',
    name: '柔和羽化噴槍 (Soft Airbrush)',
    category: '上色光影',
    author: 'Lumina Drift Studio',
    version: '2.0',
    // v1.7.1: tuned to CSP's soft airbrush — fixed size, density 50 % following pressure, no grain.
    description: '極致柔和過渡，適合角色肌膚紅暈與環境光渲染，筆壓控制濃度、零顆粒感',
    properties: {
      size: 417,
      minSize: 417,
      color: '#ec4899',
      opacity: 1.0,
      flow: 0.5,
      hardness: 0.0,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      scatter: 0,
      brushType: 'airbrush',
      colorMixing: 0.0,
      paintAmount: 1.0,
      pressureCurve: 'linear',
      dynamics: {
        size: { pressure: false, tilt: false, velocity: false, random: 0, min: 0 },
        opacity: { pressure: false, tilt: false, velocity: false, random: 0, min: 0 },
        flow: { pressure: true, tilt: false, velocity: false, random: 0, min: 0 },
      },
    },
    tipDataUrl: null,
    tags: ['Airbrush', 'Shading', 'Soft'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_rough_pastel',
    name: '粗質顆粒粉彩 (Rough Pastel)',
    category: '質感紋理',
    author: 'Lumina Drift Studio',
    version: '1.0',
    description: '具備紙質雜訊紋理與自然散佈顆粒感',
    properties: {
      size: 36,
      minSize: 16,
      color: '#10b981',
      opacity: 0.9,
      flow: 0.75,
      hardness: 0.6,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 3,
      scatter: 0.06,
      brushType: 'brush',
      colorMixing: 0.25,
      paintAmount: 0.8,
      pressureCurve: 'linear',
    },
    tipDataUrl: null,
    tags: ['Pastel', 'Texture', 'Grain'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_bristle_oil',
    name: '物理排毛油畫筆 (Bristle Oil)',
    category: '厚塗插畫',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '多束獨立彈性刷毛，壓感張開且具獨立耗墨層次',
    properties: {
      size: 42,
      minSize: 12,
      color: '#d97706',
      opacity: 0.95,
      flow: 0.9,
      hardness: 0.72,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      stabilizerMode: 'weighted',
      scatter: 0,
      brushType: 'brush',
      colorMixing: 0.35,
      paintAmount: 0.78,
      pressureCurve: 'linear',
      strokeEndingStyle: 'natural',
      engineV3: {
        mode: 'bristle',
        bristle: { bristleCount: 16, stiffness: 0.55, spread: 0.95, inkDepletion: 0.32, randomness: 0.42 },
      },
    },
    tipDataUrl: null,
    tags: ['Oil', 'Bristle', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_impasto_relief',
    name: '立體厚塗油畫刀 (2D Impasto)',
    category: '厚塗插畫',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '帶定向高光脊與背光浮雕陰影的 2D 立體厚塗堆疊',
    properties: {
      size: 48,
      minSize: 16,
      color: '#e11d48',
      opacity: 1,
      flow: 0.95,
      hardness: 0.88,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 3,
      stabilizerMode: 'weighted',
      scatter: 0,
      brushType: 'brush',
      roundness: 0.45,
      pressureCurve: 'linear',
      strokeEndingStyle: 'soft',
      engineV3: {
        mode: 'impasto',
        impasto: { depth: 0.72, lightAngle: 135, specular: 0.62, shadow: 0.55, ridge: 0.65 },
      },
    },
    tipDataUrl: null,
    tags: ['Impasto', 'Relief', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_sketch_web',
    name: '速寫絲線草圖筆 (Sketch Web)',
    category: '草圖線稿',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '自動編織細緻絲線張力網格，極速構思結構草圖',
    properties: {
      size: 18,
      minSize: 4,
      color: '#1e293b',
      opacity: 0.85,
      flow: 0.9,
      hardness: 0.95,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 2,
      stabilizerMode: 'light',
      scatter: 0,
      brushType: 'pencil',
      pressureCurve: 'linear',
      strokeEndingStyle: 'crisp',
      engineV3: {
        mode: 'sketch',
        sketchHatch: { connectRadius: 36, lineDensity: 0.58, lineWeight: 0.14 },
      },
    },
    tipDataUrl: null,
    tags: ['Sketch', 'Webbing', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_cross_hatch',
    name: '交叉排線鋼筆 (Cross Hatch)',
    category: '草圖線稿',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '依壓感自動開啟單向至三向等距交叉排線陰影',
    properties: {
      size: 44,
      minSize: 0,
      color: '#0f172a',
      opacity: 0.9,
      flow: 1,
      hardness: 0.95,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 2,
      stabilizerMode: 'light',
      scatter: 0,
      brushType: 'pen',
      pressureCurve: 'linear',
      strokeEndingStyle: 'natural',
      engineV3: {
        mode: 'hatching',
        sketchHatch: { hatchAngle: 45, hatchSpacing: 8, crossHatchLayers: 2, lineWeight: 0.16 },
      },
    },
    tipDataUrl: null,
    tags: ['Hatching', 'Ink', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_silhouette_shape',
    name: '剪影速寫塊面筆 (Silhouette)',
    category: '草圖線稿',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '隨筆劃即時自動封閉實心剪影，一筆定造型大關係',
    properties: {
      size: 20,
      minSize: 8,
      color: '#334155',
      opacity: 0.92,
      flow: 1,
      hardness: 1,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      stabilizerMode: 'streamline',
      scatter: 0,
      brushType: 'brush',
      pressureCurve: 'linear',
      strokeEndingStyle: 'off',
      engineV3: {
        mode: 'silhouette',
        silhouette: { fillOpacity: 0.92, autoClose: true, edgeSoftness: 0, outlineWidth: 0 },
      },
    },
    tipDataUrl: null,
    tags: ['Silhouette', 'Concept', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_v3_star_particle',
    name: '星塵絲帶粒子筆 (Starlight Spray)',
    category: '特殊效果',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '參數化五芒星筆尖結合粒子噴灑，快速點綴星塵光斑',
    properties: {
      size: 38,
      minSize: 10,
      color: '#38bdf8',
      opacity: 0.92,
      flow: 0.88,
      hardness: 0.85,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 3,
      stabilizerMode: 'light',
      scatter: 0.18,
      brushType: 'brush',
      pressureCurve: 'linear',
      strokeEndingStyle: 'soft',
      engineV3: {
        mode: 'particle',
        parametricTip: { enabled: true, shape: 'star', spikes: 5, spikeRatio: 0.42, fade: 0.12, noise: 0, hollow: 0, ratio: 1 },
        ribbonParticle: { particleCount: 9, particleSpread: 1.8, particleDrift: 0.4, particleSizeJitter: 0.6 },
      },
    },
    tipDataUrl: null,
    tags: ['Particle', 'Star', 'Parametric', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_m9_tangent_normal',
    name: '切線法線雕刻筆 (Tangent Normal)',
    category: '特殊效果',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '依運筆切線與傾斜角直繪切線空間法線貼圖，可連動 3D 光源球即時 2.5D 打光預覽',
    properties: {
      size: 46,
      minSize: 12,
      color: '#8080ff',
      opacity: 1,
      flow: 0.92,
      hardness: 0.72,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      stabilizerMode: 'weighted',
      scatter: 0,
      brushType: 'brush',
      pressureCurve: 'linear',
      strokeEndingStyle: 'natural',
      engineV3: {
        mode: 'tangent_normal',
        tangentNormal: {
          profile: 'dome',
          strength: 1.15,
          tiltInfluence: 0.8,
          tangentFollow: 0.85,
          invertY: false,
          hardness: 0.7,
        },
      },
    },
    tipDataUrl: null,
    tags: ['Normal', '3D', 'Sculpt', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_m9_gradient_petal',
    name: '漸層花瓣彩帶筆 (Gradient Petal)',
    category: '特殊效果',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: '多色漸層映射動態筆尖結合雙軌色彩動態，一筆畫出漸變花瓣與柔光彩帶',
    properties: {
      size: 42,
      minSize: 8,
      color: '#f472b6',
      opacity: 0.95,
      flow: 0.88,
      hardness: 0.45,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 4,
      stabilizerMode: 'streamline',
      scatter: 0,
      brushType: 'brush',
      pressureCurve: 'soft',
      strokeEndingStyle: 'natural',
      colorDynamics: {
        scope: 'dual',
        strokeHueJitter: 0.08,
        strokeLightnessJitter: 0.06,
        hueJitter: 0.04,
        hueTilt: 0.15,
      },
      engineV3: {
        mode: 'standard',
        gradientMapTip: {
          enabled: true,
          mode: 'custom',
          preset: 'petal_rose',
          stops: [
            { pos: 0.0, color: '#9d174d' },
            { pos: 0.45, color: '#f472b6' },
            { pos: 0.85, color: '#fce7f3' },
            { pos: 1.0, color: '#ffffff' },
          ],
          reverse: false,
          contrast: 1.05,
          useAlphaAsHeight: true,
        },
      },
    },
    tipDataUrl: null,
    tags: ['Gradient', 'Petal', 'Ribbon', 'v3'],
    createdAt: Date.now(),
  },
  {
    id: 'preset_m9_kubelka_watercolor',
    name: '光譜濕畫水彩筆 (Spectral Watercolor)',
    category: '水彩與厚塗',
    author: 'Lumina Drift Studio',
    version: '3.0',
    description: 'Kubelka-Munk 真實光譜濕畫混色與紙紋沉積耦合，黃藍自然調和出純淨翠綠',
    properties: {
      size: 56,
      minSize: 16,
      color: '#2563eb',
      opacity: 0.9,
      flow: 0.72,
      hardness: 0.35,
      spacing: MIN_BRUSH_SPACING,
      isEraser: false,
      stabilizerLevel: 3,
      stabilizerMode: 'weighted',
      scatter: 0,
      brushType: 'brush',
      pressureCurve: 'soft',
      strokeEndingStyle: 'soft',
      colorMixing: 0.72,
      paintAmount: 0.74,
      colorStretch: 0.52,
      mixMode: 'dilute',
      pigmentBlendMode: 'kubelka_munk',
      pigmentStrength: 0.95,
      wetEdges: true,
      wetEdgeStrength: 0.55,
      wetEdgeWidth: 0.24,
      wetEdgeDarkness: 0.36,
      engineV3: {
        mode: 'standard',
        kubelkaWet: {
          enabled: true,
          charge: 0.74,
          dilution: 0.5,
          wetMix: 0.78,
          paperDeposition: 0.6,
        },
      },
    },
    tipDataUrl: null,
    tags: ['Watercolor', 'Spectral', 'Wet', 'v3'],
    createdAt: Date.now(),
  },
];

/**
 * Brush files carry the v2 dynamics as plain JSON: sanitize them on the way in (velocity response,
 * foreground / background jitter and every channel are clamped; unknown keys dropped).
 */
export function sanitizeBrushPresetDynamics(preset: AtelierBrushPreset): AtelierBrushPreset {
  const props = preset?.properties;
  if (!props || typeof props !== 'object') return preset;
  const next = { ...props };
  if ('dynamics' in next) {
    const dynamics = normalizeBrushDynamics(next.dynamics);
    if (dynamics) next.dynamics = dynamics;
    else delete next.dynamics;
  }
  if ('colorDynamics' in next) {
    const colorDynamics = normalizeColorDynamics(next.colorDynamics);
    if (colorDynamics) next.colorDynamics = colorDynamics;
    else delete next.colorDynamics;
  }
  if ('engineV3' in next && next.engineV3) {
    next.engineV3 = normalizeBrushEngineV3(next.engineV3);
  }
  return { ...preset, properties: next };
}

export class BrushPackageManager {
  /**
   * Export a single preset to JSON string (.asbrush)
   */
  public static exportPresetToJson(preset: AtelierBrushPreset): string {
    return JSON.stringify(preset, null, 2);
  }

  /**
   * Export a pack of presets to JSON string (.asbrushpack)
   */
  public static exportPackToJson(pack: AtelierBrushPack): string {
    // Each image is written once in `assets`: a set that shares one grain across its brushes
    // would otherwise repeat it in every brush (one real 167-brush set came to 217 MB).
    const { brushes, assets } = externalizeBrushListAssets(pack.brushes);
    return JSON.stringify(Object.keys(assets).length ? { ...pack, brushes, assets } : pack, null, 2);
  }

  /** Brushes from parsed .asbrush / .asbrushpack JSON, or null when it holds none. */
  public static brushesFromJson(parsed: unknown): AtelierBrushPreset[] | null {
    const value = resolveBrushFileAssets(parsed) as { properties?: unknown; name?: unknown; brushes?: unknown } | null;
    if (!value || typeof value !== 'object') return null;
    if (value.properties && value.name) return [sanitizeBrushPresetDynamics(value as AtelierBrushPreset)];
    if (Array.isArray(value.brushes)) return (value.brushes as AtelierBrushPreset[]).map(sanitizeBrushPresetDynamics);
    return null;
  }

  /**
   * Like parseBrushFile, for a File or Blob. Lumina brush files are read in chunks so a large
   * pack never has to sit in memory as one decoded string.
   */
  public static async parseBrushBlob(blob: Blob, fileName: string): Promise<AtelierBrushPreset[]> {
    if (/\.(asbrush|asbrushpack|json)$/i.test(fileName)) {
      try {
        const brushes = BrushPackageManager.brushesFromJson(await readBrushJson(blobBrushFileSource(blob)));
        if (brushes) return brushes;
      } catch (err) {
        console.warn('Brush file parsing failed:', err);
      }
      if (!/\.json$/i.test(fileName)) throw new Error('Unsupported brush file');
    }
    if (/\.(brush|brushset)$/i.test(fileName)) {
      // Procreate sets are ZIPs: read the directory and the entries we use, not the whole file.
      return BrushPackageManager.parseBrushFile(new Uint8Array(0), fileName, blobBrushFileSource(blob));
    }
    return BrushPackageManager.parseBrushFile(await blob.arrayBuffer(), fileName);
  }

  public static async exportPresetToAbr(preset: AtelierBrushPreset, options?: AbrExportOptions): Promise<Uint8Array> {
    return exportPresetsToAbr([preset], options);
  }

  public static async exportPresetsToAbr(presets: readonly AtelierBrushPreset[], options?: AbrExportOptions): Promise<Uint8Array> {
    return exportPresetsToAbr(presets, options);
  }

  public static exportPresetToQrCardPng(preset: AtelierBrushPreset): Uint8Array {
    return encodeBrushQrCardPng(preset);
  }

  public static encodePresetShareCode(preset: AtelierBrushPreset): string {
    return encodeBrushShareCode(preset);
  }

  public static decodePresetShareCode(code: string): AtelierBrushPreset | null {
    return decodeBrushShareCode(code);
  }

  /**
   * Unified parser for multiple brush file formats:
   * .abr (Photoshop), .sut (Clip Studio Paint), .asbrush, .asbrushpack, or image files
   */
  public static async parseBrushFile(
    buffer: ArrayBuffer | ArrayBufferView,
    fileName: string,
    /** For .brush / .brushset: read the archive from here instead of `buffer` */
    zipSource?: BrushFileSource,
  ): Promise<AtelierBrushPreset[]> {
    const lowerName = fileName.toLowerCase();
    const byteView =
      buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : new Uint8Array(
            (buffer as any).buffer,
            (buffer as any).byteOffset,
            (buffer as any).byteLength
          );

    // 1. .asbrush (Single preset)
    if (lowerName.endsWith('.asbrush') || lowerName.endsWith('.json')) {
      try {
        const text = new TextDecoder('utf-8').decode(byteView).trim();
        const brushes = BrushPackageManager.brushesFromJson(JSON.parse(text));
        if (brushes) return brushes;
      } catch (err) {
        console.warn('JSON brush parsing failed:', err);
      }
    }

    // 2. .asbrushpack (Collection)
    if (lowerName.endsWith('.asbrushpack')) {
      try {
        const text = new TextDecoder('utf-8').decode(byteView).trim();
        const brushes = BrushPackageManager.brushesFromJson(JSON.parse(text));
        if (brushes) return brushes;
      } catch (err) {
        console.warn('Pack parsing failed:', err);
      }
    }

    const mapParsedTipToProperties = (
      tip: ParsedBrushTip,
      defaults: {
        size: number;
        minSize: number;
        color: string;
        opacity: number;
        flow: number;
        hardness: number;
        stabilizerLevel: number;
        colorMixing: number;
        paintAmount: number;
      }
    ): AtelierBrushPreset['properties'] => {
      const size = Math.max(1, Math.min(MAX_BRUSH_SIZE, Math.round(tip.size ?? defaults.size)));
      const minSize = tip.minSize !== undefined
        ? Math.max(0, Math.min(size, tip.minSize))
        : tip.dynamics?.size?.min !== undefined
          ? Math.round(size * tip.dynamics.size.min * 10) / 10
          : defaults.minSize;
      return {
        size,
        minSize,
        color: defaults.color,
        opacity: tip.opacity ?? defaults.opacity,
        flow: tip.flow ?? defaults.flow,
        hardness: tip.hardness ?? defaults.hardness,
        spacing: Math.max(MIN_BRUSH_SPACING, Math.min(1.5, tip.spacing ?? MIN_BRUSH_SPACING)),
        isEraser: false,
        stabilizerLevel: defaults.stabilizerLevel,
        scatter: tip.scatter ?? 0,
        dabCount: tip.dabCount,
        scatterBoth: tip.scatterBoth,
        flipX: tip.flipX,
        flipY: tip.flipY,
        colorMixing: tip.colorMixing ?? defaults.colorMixing,
        paintAmount: tip.paintAmount ?? defaults.paintAmount,
        colorStretch: tip.colorStretch ?? 0,
        mixMode: tip.mixMode,
        // CSP effectors carry their own per-setting pressure curves, so keep the pen response linear
        pressureCurve: tip.sourceFormat === 'sut' ? 'linear' : 's-curve',
        textureDensity: tip.textureDensity ?? 0,
        textureScale: tip.textureScale ?? 1,
        textureInvert: tip.textureInvert,
        textureSoft: tip.textureSoft,
        textureDepthMin: tip.textureDepthMin,
        textureBlendMode: tip.textureBlendMode,
        customTextureUrl: tip.textureDataUrl ?? null,
        dualBrush: tip.dualBrush ?? false,
        dualSize: tip.dualSize ?? 0.4,
        dualSpacing: tip.dualSpacing,
        dualScatter: tip.dualScatter ?? 0.6,
        dualTipUrl: tip.dualTipDataUrl ?? null,
        dualBlendMode: tip.dualBlendMode,
        dualTipShape: tip.dualTipShape,
        tipUrls: tip.tipUrls,
        tipPlayMode: tip.tipPlayMode,
        hueJitter: tip.hueJitter ?? 0,
        satJitter: tip.satJitter ?? 0,
        valJitter: tip.valJitter ?? 0,
        fgBgMix: tip.fgBgMix ?? 0,
        colorDynamics: tip.colorDynamics,
        angleMode: tip.angleMode ?? 'direction',
        tipAngle: tip.angle ?? 0,
        roundness: tip.roundness ?? 1,
        tiltSize: tip.tiltSize ?? 0,
        wetEdges: tip.wetEdges ?? false,
        wetEdgeStrength: tip.wetEdgeStrength,
        wetEdgeWidth: tip.wetEdgeWidth,
        wetEdgeDarkness: tip.wetEdgeDarkness,
        markerMode: tip.markerMode,
        pigmentBlendMode: tip.pigmentBlendMode,
        pigmentStrength: tip.pigmentStrength,
        chargeDepletion: tip.chargeDepletion,
        dynamics: tip.dynamics,
        strokeTaper: tip.strokeTaper,
      };
    };

    // 3. .abr (Photoshop ABR)
    if (lowerName.endsWith('.abr')) {
      const parser = new AbrParser(byteView);
      const brushes: AtelierBrushPreset[] = [];
      for (const tip of parser.tips()) {
        brushes.push({
          id: `imported_abr_${Date.now()}_${brushes.length}`,
          name: tip.name,
          category: 'ABR 筆刷匯入',
          author: 'ABR 筆刷',
          version: '2.0',
          description: `從 ${fileName} 還原的筆刷設定與筆尖`,
          properties: mapParsedTipToProperties(tip, {
            size: Math.min(Math.max(tip.width || 32, 24), 128),
            minSize: 4,
            color: '#3b82f6',
            opacity: 1.0,
            flow: 0.9,
            hardness: 0.8,
            stabilizerLevel: 3,
            colorMixing: 0,
            paintAmount: 0.7,
          }),
          tipDataUrl: tip.dataUrl,
          tipUrls: tip.tipUrls,
          textureDataUrl: tip.textureDataUrl ?? null,
          dualTipDataUrl: tip.dualTipDataUrl ?? null,
          tags: ['ABR', 'Imported'],
          createdAt: Date.now(),
        });
        if (typeof document !== 'undefined' && brushes.length % 8 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (brushes.length) return brushes;
    }

    // 4. .sut / .sutg
    if (lowerName.endsWith('.sut') || lowerName.endsWith('.sutg')) {
      const parser = new SutParser(byteView.buffer.slice(byteView.byteOffset, byteView.byteOffset + byteView.byteLength) as ArrayBuffer);
      const tips = parser.parse();
      if (tips.length > 0) {
        return tips.map((tip, index) => ({
          id: `imported_sut_${Date.now()}_${index}`,
          name: tip.name,
          category: 'SUT 筆刷匯入',
          author: 'SUT 筆刷',
          version: '2.0',
          description: `從 ${fileName} 還原之筆刷設定與貼圖`,
          properties: mapParsedTipToProperties(tip, {
            size: 32,
            minSize: 2,
            color: '#10b981',
            opacity: 0.95,
            flow: 0.85,
            hardness: 0.85,
            stabilizerLevel: 4,
            colorMixing: 0,
            paintAmount: 0.75,
          }),
          tipDataUrl: tip.dataUrl,
          tipUrls: tip.tipUrls,
          textureDataUrl: tip.textureDataUrl ?? null,
          dualTipDataUrl: tip.dualTipDataUrl ?? null,
          tags: ['SUT', 'Imported'],
          createdAt: Date.now(),
        }));
      }
    }

    // 4.5. .brush / .brushset (Procreate)
    if (lowerName.endsWith('.brush') || lowerName.endsWith('.brushset')) {
      const parser = new ProcreateParser(zipSource ?? byteView, fileName);
      const { setName, brushes: parsedBrushes } = await parser.parse();
      if (parsedBrushes.length > 0) {
        const category = setName || 'Procreate 筆刷匯入';
        return parsedBrushes.map((tip, index) => ({
          id: `imported_procreate_${Date.now()}_${index}`,
          name: tip.name,
          category,
          author: 'Procreate 筆刷',
          version: '2.0',
          description: `從 ${fileName} 還原之 Procreate 筆刷設定與筆尖`,
          properties: mapParsedTipToProperties(tip, {
            size: tip.size ?? 32,
            minSize: tip.minSize ?? 2,
            color: '#111111',
            opacity: tip.opacity ?? 1,
            flow: tip.flow ?? 1,
            hardness: tip.hardness ?? 0.85,
            stabilizerLevel: tip.stabilizerLevel ?? 3,
            colorMixing: tip.colorMixing ?? 0,
            paintAmount: tip.paintAmount ?? 0.75,
          }),
          tipDataUrl: tip.dataUrl,
          tipUrls: tip.tipUrls,
          textureDataUrl: tip.textureDataUrl ?? null,
          dualTipDataUrl: tip.dualTipDataUrl ?? null,
          tags: ['Procreate', 'Imported'],
          createdAt: Date.now(),
        }));
      }
    }

    // 4.6. .gbr / .gih / .kpp / .bundle open brush formats
    if (
      lowerName.endsWith('.gbr') ||
      lowerName.endsWith('.gih') ||
      lowerName.endsWith('.kpp') ||
      lowerName.endsWith('.bundle')
    ) {
      let parsedTips: ParsedBrushTip[] = [];
      let category = '匯入筆刷';
      let tag = 'Imported';
      if (lowerName.endsWith('.gbr')) {
        parsedTips = parseGbrBrush(byteView, fileName);
        tag = 'GBR';
      } else if (lowerName.endsWith('.gih')) {
        parsedTips = parseGihBrush(byteView, fileName);
        tag = 'GIH';
      } else if (lowerName.endsWith('.kpp')) {
        parsedTips = parseKppBrush(byteView, fileName);
        tag = 'KPP';
      } else {
        const bundle = parseBundleBrushes(byteView, fileName);
        parsedTips = bundle.tips;
        category = bundle.bundleName;
        tag = 'BUNDLE';
      }
      if (parsedTips.length > 0) {
        return parsedTips.map((tip, index) => ({
          id: `imported_${tag.toLowerCase()}_${Date.now()}_${index}`,
          name: tip.name,
          category,
          author: 'Imported Brush',
          version: '1.0',
          description: `Imported from ${fileName}`,
          properties: mapParsedTipToProperties(tip, {
            size: tip.size ?? 32,
            minSize: tip.minSize ?? 2,
            color: '#111111',
            opacity: tip.opacity ?? 1,
            flow: tip.flow ?? 1,
            hardness: tip.hardness ?? 0.85,
            stabilizerLevel: 3,
            colorMixing: 0,
            paintAmount: 0.75,
          }),
          tipDataUrl: tip.dataUrl,
          tipUrls: tip.tipUrls,
          tags: [tag, 'Imported'],
          createdAt: Date.now(),
        }));
      }
    }

    // 5. Image files (check QR Brush Share Card PNG first, otherwise import as custom tip texture)
    if (lowerName.endsWith('.png')) {
      const qrBrush = extractBrushFromQrPng(byteView);
      if (qrBrush) return [qrBrush];
    }
    if (
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.webp')
    ) {
      const mime = lowerName.endsWith('.png')
        ? 'image/png'
        : lowerName.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
      const bytes = byteView;
      let base64 = '';
      if (typeof (globalThis as any).Buffer !== 'undefined') {
        base64 = (globalThis as any).Buffer.from(bytes).toString('base64');
      } else {
        let binary = '';
        const chunk = 8192;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        base64 = (globalThis as any).btoa(binary);
      }
      const dataUrl = `data:${mime};base64,${base64}`;

      const cleanName = fileName.replace(/\.[^/.]+$/, '');
      return [
        {
          id: `imported_img_${Date.now()}`,
          name: `自訂筆尖貼圖 (${cleanName})`,
          category: '自訂圖樣',
          author: 'User',
          version: '1.0',
          description: `由圖檔 ${fileName} 匯入`,
          properties: {
            size: 48,
            minSize: 6,
            color: '#8b5cf6',
            opacity: 1.0,
            flow: 1.0,
            hardness: 0.8,
            spacing: MIN_BRUSH_SPACING,
            isEraser: false,
            stabilizerLevel: 3,
            scatter: 0,
            colorMixing: 0.3,
            paintAmount: 0.7,
            pressureCurve: 's-curve',
          },
          tipDataUrl: dataUrl,
          tags: ['CustomImage'],
          createdAt: Date.now(),
        },
      ];
    }

    throw new Error(`無法識別的筆刷檔案格式: ${fileName}。支援格式: .abr, .sut, .brush, .brushset, .kpp, .bundle, .gbr, .gih, .asbrush, .png, .jpg`);
  }
}
