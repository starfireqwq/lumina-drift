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
  strokeBlendMode: 'normal',
  spacing: MIN_BRUSH_SPACING,
  scatter: 0,
  airbrushBuildUp: undefined,
  // Named even though unset: picking a brush merges over the last one, so a missing key would keep its value
  dabCount: undefined,
  scatterBoth: undefined,
  flipX: undefined,
  flipY: undefined,
  stabilizerLevel: 0,
  stabilizerMode: 'weighted',
  stabilizerConfig: undefined,
  strokeEndingStyle: 'natural',
  engineV3: undefined,
  pressureCurve: 'linear',
  customBrushUrl: null,
  colorMixing: 0,
  paintAmount: 0.7,
  colorStretch: 0,
  mixMode: 'blend',
  textureDensity: 0,
  textureScale: 1,
  textureInvert: false,
  textureSoft: false,
  textureDepthMin: undefined,
  textureDepthResponse: undefined,
  textureMovement: undefined,
  textureEraserInvert: false,
  markerMode: false,
  tipKeepColor: false,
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
  dynamics: props.dynamics && { ...props.dynamics, roundness: undefined, count: undefined },
  dabCount: undefined,
  scatterBoth: undefined,
  flipX: undefined,
  flipY: undefined,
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
  engineV3: undefined,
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

type SavedTools = Partial<Record<BrushToolId, Partial<BrushProperties>>> & {
  brushDefaultsVersion?: number;
  /** The library brush new painters start with was offered once; later choices are the painter's */
  startBrushGiven?: boolean;
};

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

// The brush picked from the library for each tool, and the size / stabilizer / anti-aliasing last used with each brush.
// Picking a brush again (or restarting) brings back those adjustments instead of the brush's stored defaults.
const PRESET_KEY = 'atelier_brush_preset_state_v1';
export const PRESET_ADJUSTMENT_KEYS = ['size', 'stabilizerLevel', 'antiAlias', 'strokeBlendMode'] as const;
type PresetAdjustments = Partial<Pick<BrushProperties, (typeof PRESET_ADJUSTMENT_KEYS)[number]>>;
interface PresetState {
  selected: Partial<Record<BrushToolId, string>>;
  adjustments: Record<string, PresetAdjustments>;
}
const MAX_PRESET_ADJUSTMENTS = 200;

const readPresetState = (): PresetState => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PRESET_KEY) || '{}');
    const obj = raw && typeof raw === 'object' ? raw as Partial<PresetState> : {};
    const selected = obj.selected && typeof obj.selected === 'object' ? obj.selected : {};
    const adjustments = obj.adjustments && typeof obj.adjustments === 'object' ? obj.adjustments : {};
    return { selected, adjustments };
  } catch {
    return { selected: {}, adjustments: {} };
  }
};

const writePresetState = (state: PresetState) => {
  try {
    localStorage.setItem(PRESET_KEY, JSON.stringify(state));
  } catch {
    // storage full or blocked: the choice lasts for this session only
  }
};

const pickAdjustments = (props: Partial<BrushProperties>): PresetAdjustments => {
  const out: PresetAdjustments = {};
  if (typeof props.size === 'number' && Number.isFinite(props.size) && props.size > 0) out.size = props.size;
  if (typeof props.stabilizerLevel === 'number' && Number.isFinite(props.stabilizerLevel)) out.stabilizerLevel = props.stabilizerLevel;
  if (typeof props.antiAlias === 'string') out.antiAlias = props.antiAlias;
  if (props.strokeBlendMode) out.strokeBlendMode = props.strokeBlendMode;
  return out;
};

export const loadSelectedBrushPreset = (tool: BrushToolId): string | null => {
  const id = readPresetState().selected[tool];
  return typeof id === 'string' && id ? id : null;
};

const sameSetting = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Starts the brush tool with a library brush, once, for a painter who never picked a brush nor changed how the
 * plain one draws. A size, stabilizer or anti-aliasing they did set goes along.
 */
export const giveStartBrush = (presetId: string, presetProps: () => Partial<BrushProperties>) => {
  const saved = readAll();
  if (saved.startBrushGiven) return;
  const own = saved.brush ?? {};
  const base = BRUSH_TOOL_DEFAULTS.brush;
  const adjustable: readonly string[] = PRESET_ADJUSTMENT_KEYS;
  const tuned = (key: keyof BrushProperties) => key in own && key in base && !sameSetting(own[key], base[key]);
  const ownKeys = Object.keys(own) as Array<keyof BrushProperties>;
  const untouched = !loadSelectedBrushPreset('brush') && !ownKeys.some((key) => !adjustable.includes(key) && tuned(key));
  try {
    if (untouched) {
      const props = { ...presetProps(), ...loadBrushPresetAdjustments(presetId) };
      for (const key of PRESET_ADJUSTMENT_KEYS) if (tuned(key)) Object.assign(props, { [key]: own[key] });
      saveBrushPresetState('brush', presetId, props);
      saveBrushTool('brush', props);
    }
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), startBrushGiven: true }));
  } catch {
    // storage blocked: the plain brush stays
  }
};

export const loadBrushPresetAdjustments = (presetId: string): PresetAdjustments => {
  const saved = readPresetState().adjustments[presetId];
  return saved && typeof saved === 'object' ? pickAdjustments(saved) : {};
};

/** Remember which library brush the tool uses (null: none) and, for that brush, the current size / stabilizer / anti-aliasing. */
export const saveBrushPresetState = (tool: BrushToolId, presetId: string | null, props?: Partial<BrushProperties>) => {
  const state = readPresetState();
  const selected = { ...state.selected };
  if (presetId) selected[tool] = presetId;
  else delete selected[tool];
  let adjustments = state.adjustments;
  if (presetId && props) {
    const next = pickAdjustments(props);
    const prev = adjustments[presetId];
    if (!prev || PRESET_ADJUSTMENT_KEYS.some((key) => prev[key] !== next[key])) {
      const { [presetId]: _old, ...rest } = adjustments;
      // Most recently used last, so the oldest entries go first when the list is trimmed
      const entries = [...Object.entries(rest), [presetId, next] as const].slice(-MAX_PRESET_ADJUSTMENTS);
      adjustments = Object.fromEntries(entries);
    }
  }
  if (adjustments === state.adjustments && selected[tool] === state.selected[tool]) return;
  writePresetState({ selected, adjustments });
};

export const clearBrushPresetAdjustments = (presetId: string) => {
  const state = readPresetState();
  if (!state.adjustments[presetId]) return;
  const { [presetId]: _old, ...adjustments } = state.adjustments;
  writePresetState({ ...state, adjustments });
};
