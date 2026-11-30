import { MIN_BRUSH_SPACING, type ToolType } from '@atelier/shared';
import type { BrushProperties } from './BrushRenderer';

/** Each brush tool keeps its own settings (CSP sub-tools): switching tools restores them */
export type BrushToolId = 'brush' | 'pencil' | 'eraser';
export const isBrushTool = (tool: ToolType): tool is BrushToolId => tool === 'brush' || tool === 'pencil' || tool === 'eraser';

const COMMON: Partial<BrushProperties> = {
  size: 24,
  minSize: 0,
  opacity: 1,
  flow: 1,
  hardness: 0.8,
  antiAlias: 'medium',
  spacing: MIN_BRUSH_SPACING,
  scatter: 0,
  stabilizerLevel: 0,
  pressureCurve: 'linear',
  customBrushUrl: null,
  colorMixing: 0,
  paintAmount: 0.7,
  colorStretch: 0,
  mixMode: 'blend',
  textureDensity: 0,
  textureScale: 1,
  textureInvert: false,
  textureBlendMode: 'subtract',
  customTextureUrl: null,
  dualBrush: false,
  dualSize: 0.4,
  dualSpacing: 0.35,
  dualScatter: 0.6,
  dualTipUrl: null,
  dualBlendMode: 'multiply',
  dualTipShape: undefined, // Keep the renderer's fallback for presets with a legacy dual tip image.
  tipUrls: [],
  tipPlayMode: 'single',
  hueJitter: 0,
  satJitter: 0,
  valJitter: 0,
  fgBgMix: 0,
  colorDynamics: undefined,
  angleMode: 'direction',
  tipAngle: 0,
  roundness: 1,
  tiltSize: 0,
  wetEdges: false,
  wetEdgeStrength: 0.55,
  wetEdgeWidth: 0.22,
  wetEdgeDarkness: 0.35,
  pigmentBlendMode: 'subtractive',
  pigmentStrength: 0.85,
  chargeDepletion: 0,
  dynamics: undefined,
  strokeTaper: undefined,
  postCorrection: 0,
};

export const BRUSH_TOOL_DEFAULTS: Record<BrushToolId, Partial<BrushProperties>> = {
  brush: { ...COMMON, brushType: 'brush', isEraser: false },
  pencil: { ...COMMON, brushType: 'pencil', isEraser: false, size: 8, hardness: 0.85, flow: 1, scatter: 0.04 },
  eraser: { ...COMMON, brushType: 'brush', isEraser: true, eraserMode: 'hard', size: 40 },
};

/** Both eraser modes use a clean round tip. Size, opacity, pressure dynamics, anti-aliasing and stabilizer still apply. */
export const eraserStrokeProperties = (props: BrushProperties): BrushProperties => ({
  ...props,
  isEraser: true,
  eraserMode: props.eraserMode === 'soft' ? 'soft' : 'hard',
  hardness: props.eraserMode === 'soft' ? 0 : 1,
  flow: 1,
  spacing: MIN_BRUSH_SPACING,
  scatter: 0,
  brushType: 'brush',
  customBrushUrl: null,
  antiAlias: props.antiAlias ?? 'medium',
  colorMixing: 0,
  mixMode: 'blend',
  textureDensity: 0,
  customTextureUrl: null,
  dualBrush: false,
  dualTipUrl: null,
  dualTipShape: undefined,
  tipUrls: [],
  tipPlayMode: 'single',
  hueJitter: 0,
  satJitter: 0,
  valJitter: 0,
  fgBgMix: 0,
  colorDynamics: undefined,
  roundness: 1,
  tiltSize: 0,
  wetEdges: false,
  wetEdgeStrength: 0,
  wetEdgeDarkness: 0,
  pigmentBlendMode: 'rgb',
  pigmentStrength: 0,
  chargeDepletion: 0,
  // The eraser keeps a plain round tip: no start / end taper and no redraw at pen-up
  strokeTaper: undefined,
  postCorrection: 0,
});

const KEY = 'atelier_brush_tools';
// Per-viewer brush settings: colour belongs to the colour panel, blob: tips do not survive a reload
const strip = (p: Partial<BrushProperties>): Partial<BrushProperties> => {
  const { color: _c, secondaryColor: _s, ...rest } = p;
  if (typeof rest.customBrushUrl === 'string' && rest.customBrushUrl.startsWith('blob:')) rest.customBrushUrl = null;
  if (typeof rest.customTextureUrl === 'string' && rest.customTextureUrl.startsWith('blob:')) rest.customTextureUrl = null;
  if (typeof rest.dualTipUrl === 'string' && rest.dualTipUrl.startsWith('blob:')) rest.dualTipUrl = null;
  if (Array.isArray(rest.tipUrls)) rest.tipUrls = rest.tipUrls.filter((url) => typeof url === 'string' && !url.startsWith('blob:'));
  else delete rest.tipUrls;
  return rest;
};

type SavedTools = Partial<Record<BrushToolId, Partial<BrushProperties>>> & { brushDefaultsVersion?: number };

const readAll = (): SavedTools => {
  try {
    const saved: SavedTools = JSON.parse(localStorage.getItem(KEY) || '{}');
    const ver = saved.brushDefaultsVersion ?? 0;
    if (ver < 3) {
      if (ver < 2) {
        if (ver < 1) {
          const previousDefaults = new Set([0.04, 0.06, 0.08, 0.1, 0.22]);
          for (const tool of ['brush', 'pencil', 'eraser'] as const) {
            if (previousDefaults.has(saved[tool]?.spacing ?? MIN_BRUSH_SPACING)) {
              saved[tool] = { ...saved[tool], spacing: MIN_BRUSH_SPACING };
            }
            if (saved[tool]?.brushType === 'pen' && (saved[tool]?.minSize ?? 1) <= 1) {
              saved[tool] = { ...saved[tool], minSize: 0 };
            }
          }
        }
        // Migrate legacy default minSize (0.8) on the general brush tool to 0 so hard-edge inking tapers cleanly to a needle point
        if (saved.brush && saved.brush.minSize === 0.8) {
          saved.brush = { ...saved.brush, minSize: 0 };
        }
      }
      // Migrate legacy pencil flow (0.85) to 1 so graphite pencils can reach full darks on heavy pressure
      if (saved.pencil && saved.pencil.flow === 0.85) {
        saved.pencil = { ...saved.pencil, flow: 1 };
      }
      saved.brushDefaultsVersion = 3;
      try {
        localStorage.setItem(KEY, JSON.stringify(saved));
      } catch {
        // Apply the new defaults for this session when storage is unavailable.
      }
    }
    return saved;
  } catch {
    return {};
  }
};

// What makes the tool that tool: never taken from saved settings (a brush saved while erasing would erase)
const IDENTITY: Record<BrushToolId, Partial<BrushProperties>> = {
  brush: { isEraser: false },
  pencil: { isEraser: false, brushType: 'pencil' },
  eraser: { isEraser: true },
};

export const loadBrushTool = (tool: BrushToolId): Partial<BrushProperties> => {
  const saved = strip(readAll()[tool] || {});
  if (tool === 'brush' && saved.brushType === 'pencil') saved.brushType = 'brush';
  return { ...BRUSH_TOOL_DEFAULTS[tool], ...saved, ...IDENTITY[tool] };
};

export const saveBrushTool = (tool: BrushToolId, props: Partial<BrushProperties>) => {
  try {
    const cleaned = { ...strip(props), ...IDENTITY[tool] };
    if (tool === 'brush' && cleaned.brushType === 'pencil') cleaned.brushType = 'brush';
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [tool]: cleaned }));
  } catch {
    // storage full or blocked: the settings last for this session only
  }
};
