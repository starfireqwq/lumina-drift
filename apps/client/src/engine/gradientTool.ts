export type GradientShape = 'linear' | 'radial' | 'ellipse';
export type GradientEdgeMode = 'clamp' | 'repeat' | 'mirror' | 'none';
export type GradientBlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'erase';
export type GradientStopColorSource = 'fg' | 'bg' | 'custom';

export interface GradientToolStop {
  id: string;
  /** Position along the gradient axis, in [0, 1]. */
  offset: number;
  colorSource: GradientStopColorSource;
  /** Hex colour (#rrggbb) used when colorSource === 'custom'. */
  color: string;
  /** Stop opacity, in [0, 1]. */
  opacity: number;
}

export interface GradientToolConfig {
  stops: GradientToolStop[];
  shape: GradientShape;
  edgeMode: GradientEdgeMode;
  blendMode: GradientBlendMode;
  /** Overall gradient opacity in [0, 1]. */
  opacity: number;
  angleStepEnabled: boolean;
  /** Snap step in degrees (e.g. 15, 30, 45). */
  angleStepDeg: number;
}

export interface ResolvedGradientStop {
  offset: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface CustomGradientToolPreset {
  id: string;
  name: string;
  stops: GradientToolStop[];
  blendMode?: GradientBlendMode;
  shape?: GradientShape;
  edgeMode?: GradientEdgeMode;
}

export type GradientPresetSubToolId =
  | 'gradient_fg_to_trans'
  | 'gradient_fg_to_bg'
  | 'gradient_eraser'
  | 'gradient_day_sky'
  | 'gradient_sunset'
  | 'gradient_night_sky'
  | 'gradient_rainbow'
  | 'gradient_manga';

export interface GradientToolPresetDef {
  id: GradientPresetSubToolId;
  config: GradientToolConfig;
}

export const CUSTOM_GRADIENT_TOOL_PRESETS_KEY = 'lumina_gradient_tool_presets_v1';

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

const makeStop = (
  id: string,
  offset: number,
  colorSource: GradientStopColorSource,
  color: string,
  opacity = 1,
): GradientToolStop => ({
  id,
  offset: clamp01(offset),
  colorSource,
  color,
  opacity: clamp01(opacity),
});

const baseConfig = (
  stops: GradientToolStop[],
  overrides: Partial<Omit<GradientToolConfig, 'stops'>> = {},
): GradientToolConfig => ({
  stops,
  shape: overrides.shape ?? 'linear',
  edgeMode: overrides.edgeMode ?? 'clamp',
  blendMode: overrides.blendMode ?? 'normal',
  opacity: clamp01(overrides.opacity ?? 1),
  angleStepEnabled: overrides.angleStepEnabled ?? false,
  angleStepDeg: overrides.angleStepDeg ?? 45,
});

export const GRADIENT_TOOL_PRESETS: readonly GradientToolPresetDef[] = [
  {
    id: 'gradient_fg_to_trans',
    config: baseConfig([
      makeStop('s0', 0, 'fg', '#000000', 1),
      makeStop('s1', 1, 'fg', '#000000', 0),
    ]),
  },
  {
    id: 'gradient_fg_to_bg',
    config: baseConfig([
      makeStop('s0', 0, 'fg', '#000000', 1),
      makeStop('s1', 1, 'bg', '#ffffff', 1),
    ]),
  },
  {
    id: 'gradient_eraser',
    config: baseConfig(
      [
        makeStop('s0', 0, 'custom', '#ffffff', 1),
        makeStop('s1', 1, 'custom', '#ffffff', 0),
      ],
      { blendMode: 'erase' },
    ),
  },
  {
    id: 'gradient_day_sky',
    config: baseConfig([
      makeStop('s0', 0, 'custom', '#0b5ed7', 1),
      makeStop('s1', 0.52, 'custom', '#4cc3ff', 1),
      makeStop('s2', 1, 'custom', '#e6f7ff', 1),
    ]),
  },
  {
    id: 'gradient_sunset',
    config: baseConfig([
      makeStop('s0', 0, 'custom', '#120d26', 1),
      makeStop('s1', 0.36, 'custom', '#a62c2b', 1),
      makeStop('s2', 0.72, 'custom', '#f59e0b', 1),
      makeStop('s3', 1, 'custom', '#fef08a', 1),
    ]),
  },
  {
    id: 'gradient_night_sky',
    config: baseConfig([
      makeStop('s0', 0, 'custom', '#040714', 1),
      makeStop('s1', 0.5, 'custom', '#13294b', 1),
      makeStop('s2', 1, 'custom', '#3a6ea5', 1),
    ]),
  },
  {
    id: 'gradient_rainbow',
    config: baseConfig([
      makeStop('s0', 0, 'custom', '#ef4444', 1),
      makeStop('s1', 1 / 6, 'custom', '#f97316', 1),
      makeStop('s2', 2 / 6, 'custom', '#eab308', 1),
      makeStop('s3', 3 / 6, 'custom', '#22c55e', 1),
      makeStop('s4', 4 / 6, 'custom', '#06b6d4', 1),
      makeStop('s5', 5 / 6, 'custom', '#3b82f6', 1),
      makeStop('s6', 1, 'custom', '#a855f7', 1),
    ]),
  },
  {
    id: 'gradient_manga',
    config: baseConfig([
      makeStop('s0', 0, 'custom', '#000000', 1),
      makeStop('s1', 1, 'custom', '#000000', 0),
    ]),
  },
];

export const DEFAULT_GRADIENT_SUBTOOL_ID: GradientPresetSubToolId = 'gradient_fg_to_trans';

export function getGradientPresetById(id: string): GradientToolPresetDef | undefined {
  return GRADIENT_TOOL_PRESETS.find((preset) => preset.id === id);
}

export function cloneGradientStops(stops: readonly GradientToolStop[]): GradientToolStop[] {
  return stops.map((s) => ({ ...s }));
}

export function cloneGradientConfig(config: GradientToolConfig): GradientToolConfig {
  return {
    ...config,
    stops: cloneGradientStops(config.stops),
  };
}

export function defaultGradientConfig(presetId: string = DEFAULT_GRADIENT_SUBTOOL_ID): GradientToolConfig {
  const preset = getGradientPresetById(presetId) ?? GRADIENT_TOOL_PRESETS[0];
  return cloneGradientConfig(preset.config);
}

export function parseColorStringToRgba(input: string, fallback = '#000000'): [number, number, number, number] {
  const raw = (input || fallback).trim();
  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(raw);
  if (rgbaMatch) {
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]) || 0))),
      Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]) || 0))),
      Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]) || 0))),
      rgbaMatch[4] !== undefined ? clamp01(Number(rgbaMatch[4])) : 1,
    ];
  }
  let hex = raw.startsWith('#') ? raw.slice(1) : raw;
  if (hex.length === 3 || hex.length === 4) {
    hex = hex.split('').map((ch) => ch + ch).join('');
  }
  if (/^[\da-f]{6}(?:[\da-f]{2})?$/i.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  if (raw !== fallback) return parseColorStringToRgba(fallback, '#000000');
  return [0, 0, 0, 1];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

export function resolveStopHex(stop: GradientToolStop, fgHex: string, bgHex: string): string {
  if (stop.colorSource === 'fg') return fgHex || '#000000';
  if (stop.colorSource === 'bg') return bgHex || '#ffffff';
  return stop.color || '#000000';
}

export function resolveGradientStops(
  stops: readonly GradientToolStop[],
  fgHex: string,
  bgHex: string,
): ResolvedGradientStop[] {
  const source = stops.length >= 2 ? stops : defaultGradientConfig().stops;
  return [...source]
    .sort((a, b) => a.offset - b.offset)
    .map((stop) => {
      const [r, g, b, parsedA] = parseColorStringToRgba(resolveStopHex(stop, fgHex, bgHex));
      return {
        offset: clamp01(stop.offset),
        r,
        g,
        b,
        a: clamp01(stop.opacity) * parsedA,
      };
    });
}

export function sampleGradientAt(stops: readonly ResolvedGradientStop[], t: number): [number, number, number, number] {
  if (stops.length === 0) return [0, 0, 0, 0];
  if (stops.length === 1 || t <= stops[0].offset) {
    const s = stops[0];
    return [s.r, s.g, s.b, s.a];
  }
  const last = stops[stops.length - 1];
  if (t >= last.offset) return [last.r, last.g, last.b, last.a];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const f = span > 1e-6 ? (t - a.offset) / span : 0;
      return [
        a.r + (b.r - a.r) * f,
        a.g + (b.g - a.g) * f,
        a.b + (b.b - a.b) * f,
        a.a + (b.a - a.a) * f,
      ];
    }
  }
  return [last.r, last.g, last.b, last.a];
}

export function buildGradientLut(stops: readonly ResolvedGradientStop[], size = 1024): Uint8Array {
  const lut = new Uint8Array(size * 4);
  const sorted = [...stops].sort((a, b) => a.offset - b.offset);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i++) {
    const [r, g, b, a] = sampleGradientAt(sorted, i / denom);
    const o = i * 4;
    lut[o] = Math.max(0, Math.min(255, Math.round(r)));
    lut[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
    lut[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    lut[o + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
  }
  return lut;
}

export function applyEdgeMode(t: number, mode: GradientEdgeMode): number | null {
  switch (mode) {
    case 'repeat':
      return t - Math.floor(t);
    case 'mirror': {
      const cycle = t - Math.floor(t / 2) * 2;
      return cycle > 1 ? 2 - cycle : cycle;
    }
    case 'none':
      return t < 0 || t > 1 ? null : t;
    case 'clamp':
    default:
      return t <= 0 ? 0 : t >= 1 ? 1 : t;
  }
}

export function isOpaqueGradient(stops: readonly ResolvedGradientStop[], opacity: number, edgeMode: GradientEdgeMode): boolean {
  if (opacity < 0.999 || edgeMode === 'none' || stops.length === 0) return false;
  return stops.every((s) => s.a >= 0.999);
}

export function snapGradientEndpoint(
  start: { x: number; y: number },
  end: { x: number; y: number },
  stepDeg: number,
): { x: number; y: number } {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return { x: end.x, y: end.y };
  const step = Math.max(1, Math.min(90, Number.isFinite(stepDeg) ? stepDeg : 45));
  const stepRad = (step * Math.PI) / 180;
  const snapped = Math.round(Math.atan2(dy, dx) / stepRad) * stepRad;
  return {
    x: start.x + Math.cos(snapped) * dist,
    y: start.y + Math.sin(snapped) * dist,
  };
}

export function buildGradientCss(
  stops: readonly GradientToolStop[],
  fgHex: string,
  bgHex: string,
  isErase = false,
): string {
  const resolved = resolveGradientStops(stops, fgHex, bgHex);
  const parts = resolved.map((s) => {
    const pct = +(s.offset * 100).toFixed(2);
    if (isErase) {
      return `rgba(255, 255, 255, ${+s.a.toFixed(3)}) ${pct}%`;
    }
    return `rgba(${Math.round(s.r)}, ${Math.round(s.g)}, ${Math.round(s.b)}, ${+s.a.toFixed(3)}) ${pct}%`;
  });
  return `linear-gradient(to right, ${parts.join(', ')})`;
}

let stopSeq = 1;
function nextStopId(): string {
  stopSeq += 1;
  return `gs_${Date.now().toString(36)}_${stopSeq}`;
}

export function addGradientStop(
  stops: readonly GradientToolStop[],
  offset: number,
  fgHex: string,
  bgHex: string,
): { stops: GradientToolStop[]; addedId: string } {
  const pos = clamp01(offset);
  const resolved = resolveGradientStops(stops, fgHex, bgHex);
  const [r, g, b, a] = sampleGradientAt(resolved, pos);
  const addedId = nextStopId();
  const next: GradientToolStop[] = [
    ...cloneGradientStops(stops),
    { id: addedId, offset: pos, colorSource: 'custom' as const, color: rgbToHex(r, g, b), opacity: clamp01(a) },
  ].sort((x, y) => x.offset - y.offset);
  return { stops: next, addedId };
}

export function updateGradientStop(
  stops: readonly GradientToolStop[],
  id: string,
  patch: Partial<Omit<GradientToolStop, 'id'>>,
): GradientToolStop[] {
  return stops
    .map((s) => (s.id === id
      ? {
          ...s,
          ...patch,
          offset: patch.offset !== undefined ? clamp01(patch.offset) : s.offset,
          opacity: patch.opacity !== undefined ? clamp01(patch.opacity) : s.opacity,
        }
      : { ...s }))
    .sort((a, b) => a.offset - b.offset);
}

export function removeGradientStop(stops: readonly GradientToolStop[], id: string): GradientToolStop[] {
  if (stops.length <= 2) return cloneGradientStops(stops);
  const filtered = stops.filter((s) => s.id !== id);
  return filtered.length >= 2 ? filtered.map((s) => ({ ...s })) : cloneGradientStops(stops);
}

export function reverseGradientStops(stops: readonly GradientToolStop[]): GradientToolStop[] {
  return stops
    .map((s) => ({ ...s, offset: clamp01(1 - s.offset) }))
    .sort((a, b) => a.offset - b.offset);
}

const VALID_SHAPES = new Set<GradientShape>(['linear', 'radial', 'ellipse']);
const VALID_EDGES = new Set<GradientEdgeMode>(['clamp', 'repeat', 'mirror', 'none']);
const VALID_BLENDS = new Set<GradientBlendMode>(['normal', 'multiply', 'screen', 'overlay', 'erase']);
const VALID_SOURCES = new Set<GradientStopColorSource>(['fg', 'bg', 'custom']);

export function normalizeGradientStops(raw: unknown, fallback: readonly GradientToolStop[]): GradientToolStop[] {
  if (!Array.isArray(raw) || raw.length < 2) return cloneGradientStops(fallback);
  const parsed: GradientToolStop[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const offset = typeof rec.offset === 'number' ? clamp01(rec.offset) : i / Math.max(1, raw.length - 1);
    const colorSource: GradientStopColorSource =
      typeof rec.colorSource === 'string' && VALID_SOURCES.has(rec.colorSource as GradientStopColorSource)
        ? (rec.colorSource as GradientStopColorSource)
        : 'custom';
    const color = typeof rec.color === 'string' && rec.color.trim() ? rec.color.trim() : '#000000';
    const opacity = typeof rec.opacity === 'number' ? clamp01(rec.opacity) : 1;
    const id = typeof rec.id === 'string' && rec.id ? rec.id : `s${i}`;
    parsed.push({ id, offset, colorSource, color, opacity });
  }
  if (parsed.length < 2) return cloneGradientStops(fallback);
  return parsed.sort((a, b) => a.offset - b.offset);
}

export function normalizeGradientConfig(raw: unknown, fallbackPresetId?: string): GradientToolConfig {
  const base = defaultGradientConfig(fallbackPresetId);
  if (!raw || typeof raw !== 'object') return base;
  const rec = raw as Record<string, unknown>;
  return {
    stops: normalizeGradientStops(rec.stops, base.stops),
    shape: typeof rec.shape === 'string' && VALID_SHAPES.has(rec.shape as GradientShape)
      ? (rec.shape as GradientShape)
      : base.shape,
    edgeMode: typeof rec.edgeMode === 'string' && VALID_EDGES.has(rec.edgeMode as GradientEdgeMode)
      ? (rec.edgeMode as GradientEdgeMode)
      : base.edgeMode,
    blendMode: typeof rec.blendMode === 'string' && VALID_BLENDS.has(rec.blendMode as GradientBlendMode)
      ? (rec.blendMode as GradientBlendMode)
      : base.blendMode,
    opacity: typeof rec.opacity === 'number' ? clamp01(rec.opacity) : base.opacity,
    angleStepEnabled: typeof rec.angleStepEnabled === 'boolean' ? rec.angleStepEnabled : base.angleStepEnabled,
    angleStepDeg: typeof rec.angleStepDeg === 'number' && Number.isFinite(rec.angleStepDeg)
      ? Math.max(5, Math.min(90, Math.round(rec.angleStepDeg)))
      : base.angleStepDeg,
  };
}

export function loadCustomToolGradients(storage?: Pick<Storage, 'getItem'>): CustomGradientToolPreset[] {
  try {
    const store = storage ?? globalThis.localStorage;
    const raw = store?.getItem(CUSTOM_GRADIENT_TOOL_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const fallbackStops = defaultGradientConfig().stops;
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `custom_grad_${idx}`,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Gradient #${idx + 1}`,
        stops: normalizeGradientStops(item.stops, fallbackStops),
        blendMode: typeof item.blendMode === 'string' && VALID_BLENDS.has(item.blendMode as GradientBlendMode)
          ? (item.blendMode as GradientBlendMode)
          : undefined,
        shape: typeof item.shape === 'string' && VALID_SHAPES.has(item.shape as GradientShape)
          ? (item.shape as GradientShape)
          : undefined,
        edgeMode: typeof item.edgeMode === 'string' && VALID_EDGES.has(item.edgeMode as GradientEdgeMode)
          ? (item.edgeMode as GradientEdgeMode)
          : undefined,
      }));
  } catch {
    return [];
  }
}

export function saveCustomToolGradient(
  name: string,
  config: Pick<GradientToolConfig, 'stops' | 'blendMode' | 'shape' | 'edgeMode'>,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomGradientToolPreset[] {
  const store = storage ?? globalThis.localStorage;
  const list = loadCustomToolGradients(store);
  const trimmed = name.trim() || `Gradient #${list.length + 1}`;
  const entry: CustomGradientToolPreset = {
    id: `cgrad_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    stops: cloneGradientStops(config.stops),
    blendMode: config.blendMode,
    shape: config.shape,
    edgeMode: config.edgeMode,
  };
  const next = [entry, ...list.filter((item) => item.name !== trimmed)].slice(0, 32);
  try {
    store?.setItem(CUSTOM_GRADIENT_TOOL_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function deleteCustomToolGradient(
  id: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomGradientToolPreset[] {
  const store = storage ?? globalThis.localStorage;
  const next = loadCustomToolGradients(store).filter((item) => item.id !== id);
  try {
    store?.setItem(CUSTOM_GRADIENT_TOOL_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}
