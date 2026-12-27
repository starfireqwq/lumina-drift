import { hexToRgb01, normalizeHexColor } from './layer-color';
import {
  effectBlend, gradientSampler, normalizeGradientOverlay, normalizePatternOverlay, patternSampler,
  type LayerEffectOverlayBlendMode, type LayerGradientOverlayEffect, type LayerPatternOverlayEffect,
} from './layer-effect-fills';
import { DEFAULT_LAYER_FOIL_EFFECT, FOIL_ENV_PRESETS, layerFoilSampler, layerFoilSoften, type FoilEnvPresetId, type LayerFoilEffect } from './foil';

export type LayerEffectBorderMode = 'edge' | 'watercolor';

export interface LayerBorderEffect {
  enabled: boolean;
  mode: LayerEffectBorderMode;
  width: number;
  color: string;
  opacity: number;
  antiAlias?: boolean;
  watercolorDarkness?: number;
  watercolorBlur?: number;
  /** On a folder: one line around everything in it (default), or a line around each layer inside */
  scope?: LayerEffectBorderScope;
}

export type LayerEffectBorderScope = 'outline' | 'each';

export interface LayerDropShadowEffect {
  enabled: boolean;
  color: string;
  opacity: number;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread?: number;
  /** Follows the shared light: a change of that light moves offsetX and offsetY, `distance` away */
  useLight?: boolean;
  distance?: number;
}

/**
 * Angles are where the light comes from, in degrees counter-clockwise from the right (90: above).
 * Every effect holds the angle it is drawn with; `useLight` only says that the shared light sets it.
 */
export interface LayerInnerShadowEffect {
  enabled: boolean;
  color: string;
  opacity: number;
  blendMode: LayerEffectOverlayBlendMode;
  angle: number;
  useLight?: boolean;
  distance: number;
  blur: number;
  /** How far the shadow is solid before it fades */
  choke: number;
}

export interface LayerInnerGlowEffect {
  enabled: boolean;
  color: string;
  opacity: number;
  blendMode: LayerEffectOverlayBlendMode;
  radius: number;
  choke: number;
  source: 'edge' | 'center';
}

export type LayerBevelStyle = 'inner' | 'outer' | 'emboss';
export interface LayerBevelEffect {
  enabled: boolean;
  style: LayerBevelStyle;
  direction: 'up' | 'down';
  /** 1: as steep as it is wide */
  depth: number;
  size: number;
  soften: number;
  angle: number;
  useLight?: boolean;
  highlightColor: string;
  highlightOpacity: number;
  highlightBlend: LayerEffectOverlayBlendMode;
  shadowColor: string;
  shadowOpacity: number;
  shadowBlend: LayerEffectOverlayBlendMode;
}

export interface LayerOuterGlowEffect {
  enabled: boolean;
  color: string;
  opacity: number;
  radius: number;
  spread?: number;
}

export interface LayerColorOverlayEffect {
  enabled: boolean;
  color: string;
  opacity: number;
  blendMode?: LayerEffectOverlayBlendMode;
}

export interface LayerEffectsMeta {
  enabled: boolean;
  border?: LayerBorderEffect | null;
  dropShadow?: LayerDropShadowEffect | null;
  outerGlow?: LayerOuterGlowEffect | null;
  colorOverlay?: LayerColorOverlayEffect | null;
  innerShadow?: LayerInnerShadowEffect | null;
  innerGlow?: LayerInnerGlowEffect | null;
  bevel?: LayerBevelEffect | null;
  gradientOverlay?: LayerGradientOverlayEffect | null;
  patternOverlay?: LayerPatternOverlayEffect | null;
  /** Hot foil: the layer mirrors a light that can be moved at any time */
  foil?: LayerFoilEffect | null;
}

/** The light a picture starts with: from the top left, where drop shadows have always put it */
export const DEFAULT_LAYER_LIGHT_ANGLE = 135;

export const DEFAULT_LAYER_INNER_SHADOW_EFFECT: LayerInnerShadowEffect = {
  enabled: false, color: '#000000', opacity: 0.5, blendMode: 'multiply',
  angle: DEFAULT_LAYER_LIGHT_ANGLE, useLight: true, distance: 6, blur: 8, choke: 0,
};
export const DEFAULT_LAYER_INNER_GLOW_EFFECT: LayerInnerGlowEffect = {
  enabled: false, color: '#FDE68A', opacity: 0.7, blendMode: 'screen', radius: 12, choke: 0, source: 'edge',
};
export const DEFAULT_LAYER_BEVEL_EFFECT: LayerBevelEffect = {
  enabled: false, style: 'inner', direction: 'up', depth: 1, size: 10, soften: 4,
  angle: DEFAULT_LAYER_LIGHT_ANGLE, useLight: true,
  highlightColor: '#FFFFFF', highlightOpacity: 0.75, highlightBlend: 'screen',
  shadowColor: '#000000', shadowOpacity: 0.6, shadowBlend: 'multiply',
};

/** Where a shadow falls: away from the light, in whole canvas pixels */
export function layerShadowOffset(angle: number, distance: number): { x: number; y: number } {
  const turn = (angle * Math.PI) / 180;
  // + 0 turns -0 into 0
  return { x: Math.round(-Math.cos(turn) * distance) + 0, y: Math.round(Math.sin(turn) * distance) + 0 };
}

export const DEFAULT_LAYER_BORDER_EFFECT: LayerBorderEffect = {
  enabled: false,
  mode: 'edge',
  width: 4,
  color: '#111827',
  opacity: 1,
  antiAlias: true,
  watercolorDarkness: 0.55,
  watercolorBlur: 3,
};

export const DEFAULT_LAYER_DROP_SHADOW_EFFECT: LayerDropShadowEffect = {
  enabled: false,
  color: '#000000',
  opacity: 0.45,
  offsetX: 6,
  offsetY: 6,
  blur: 10,
  spread: 0,
};

export const DEFAULT_LAYER_OUTER_GLOW_EFFECT: LayerOuterGlowEffect = {
  enabled: false,
  color: '#60A5FA',
  opacity: 0.75,
  radius: 12,
  spread: 0,
};

export const DEFAULT_LAYER_COLOR_OVERLAY_EFFECT: LayerColorOverlayEffect = {
  enabled: false,
  color: '#6366F1',
  opacity: 0.6,
  blendMode: 'normal',
};

export function createDefaultLayerEffects(): LayerEffectsMeta {
  return {
    enabled: true,
    border: { ...DEFAULT_LAYER_BORDER_EFFECT },
    dropShadow: { ...DEFAULT_LAYER_DROP_SHADOW_EFFECT },
    outerGlow: { ...DEFAULT_LAYER_OUTER_GLOW_EFFECT },
    colorOverlay: { ...DEFAULT_LAYER_COLOR_OVERLAY_EFFECT },
  };
}

const VALID_BORDER_MODES = new Set<LayerEffectBorderMode>(['edge', 'watercolor']);
const VALID_OVERLAY_BLENDS = new Set<LayerEffectOverlayBlendMode>(['normal', 'multiply', 'screen', 'overlay']);

function clampNum(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(min, Math.min(max, value));
}

function normalizeBorderEffect(input: unknown): LayerBorderEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean') return null;
  const mode = r.mode === undefined ? 'edge' : r.mode;
  if (typeof mode !== 'string' || !VALID_BORDER_MODES.has(mode as LayerEffectBorderMode)) return null;
  const width = clampNum(r.width, 1, 64);
  const opacity = clampNum(r.opacity ?? 1, 0, 1);
  const color = normalizeHexColor(r.color ?? DEFAULT_LAYER_BORDER_EFFECT.color);
  if (width === null || opacity === null || !color) return null;
  const antiAlias = r.antiAlias === undefined ? true : r.antiAlias;
  if (typeof antiAlias !== 'boolean') return null;
  const watercolorDarkness = clampNum(r.watercolorDarkness ?? DEFAULT_LAYER_BORDER_EFFECT.watercolorDarkness, 0, 1);
  const watercolorBlur = clampNum(r.watercolorBlur ?? DEFAULT_LAYER_BORDER_EFFECT.watercolorBlur, 0, 32);
  if (watercolorDarkness === null || watercolorBlur === null) return null;
  return {
    enabled: r.enabled,
    mode: mode as LayerEffectBorderMode,
    width: Math.round(width * 10) / 10,
    color,
    opacity: Math.round(opacity * 1000) / 1000,
    antiAlias,
    watercolorDarkness: Math.round(watercolorDarkness * 1000) / 1000,
    watercolorBlur: Math.round(watercolorBlur * 10) / 10,
    ...(r.scope === 'each' ? { scope: 'each' as const } : {}),
  };
}

function normalizeDropShadowEffect(input: unknown): LayerDropShadowEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean') return null;
  const color = normalizeHexColor(r.color ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT.color);
  const opacity = clampNum(r.opacity ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT.opacity, 0, 1);
  const offsetX = clampNum(r.offsetX ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT.offsetX, -128, 128);
  const offsetY = clampNum(r.offsetY ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT.offsetY, -128, 128);
  const blur = clampNum(r.blur ?? DEFAULT_LAYER_DROP_SHADOW_EFFECT.blur, 0, 64);
  const spread = clampNum(r.spread ?? 0, 0, 32);
  if (!color || opacity === null || offsetX === null || offsetY === null || blur === null || spread === null) return null;
  return {
    enabled: r.enabled,
    color,
    opacity: Math.round(opacity * 1000) / 1000,
    offsetX: Math.round(offsetX),
    offsetY: Math.round(offsetY),
    blur: Math.round(blur * 10) / 10,
    spread: Math.round(spread * 10) / 10,
    ...(r.useLight === true ? { useLight: true, distance: Math.round((clampNum(r.distance, 0, 128) ?? Math.hypot(offsetX, offsetY)) * 10) / 10 } : {}),
  };
}

function normalizeOuterGlowEffect(input: unknown): LayerOuterGlowEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean') return null;
  const color = normalizeHexColor(r.color ?? DEFAULT_LAYER_OUTER_GLOW_EFFECT.color);
  const opacity = clampNum(r.opacity ?? DEFAULT_LAYER_OUTER_GLOW_EFFECT.opacity, 0, 1);
  const radius = clampNum(r.radius ?? DEFAULT_LAYER_OUTER_GLOW_EFFECT.radius, 0, 64);
  const spread = clampNum(r.spread ?? 0, 0, 32);
  if (!color || opacity === null || radius === null || spread === null) return null;
  return {
    enabled: r.enabled,
    color,
    opacity: Math.round(opacity * 1000) / 1000,
    radius: Math.round(radius * 10) / 10,
    spread: Math.round(spread * 10) / 10,
  };
}

function normalizeColorOverlayEffect(input: unknown): LayerColorOverlayEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean') return null;
  const color = normalizeHexColor(r.color ?? DEFAULT_LAYER_COLOR_OVERLAY_EFFECT.color);
  const opacity = clampNum(r.opacity ?? DEFAULT_LAYER_COLOR_OVERLAY_EFFECT.opacity, 0, 1);
  const blendMode = r.blendMode === undefined ? 'normal' : r.blendMode;
  if (!color || opacity === null || typeof blendMode !== 'string' || !VALID_OVERLAY_BLENDS.has(blendMode as LayerEffectOverlayBlendMode)) {
    return null;
  }
  return {
    enabled: r.enabled,
    color,
    opacity: Math.round(opacity * 1000) / 1000,
    blendMode: blendMode as LayerEffectOverlayBlendMode,
  };
}

type Fields = Record<string, unknown>;
const fieldsOf = (input: unknown): Fields | null =>
  (input && typeof input === 'object' && !Array.isArray(input) && typeof (input as Fields).enabled === 'boolean' ? input as Fields : null);
/** Fills in, limits and rounds the numbers of an effect; null when one of them is not a number */
function numbers<K extends string>(r: Fields, def: Record<NoInfer<K>, number>, limits: Record<K, [min: number, max: number, steps: number]>): Record<K, number> | null {
  const out = {} as Record<K, number>;
  for (const key of Object.keys(limits) as K[]) {
    const [min, max, steps] = limits[key];
    const value = clampNum(r[key] ?? def[key], min, max);
    if (value === null) return null;
    out[key] = Math.round(value * steps) / steps;
  }
  return out;
}

function normalizeInnerShadowEffect(input: unknown): LayerInnerShadowEffect | null {
  const r = fieldsOf(input), def = DEFAULT_LAYER_INNER_SHADOW_EFFECT;
  const n = r && numbers(r, def, { opacity: [0, 1, 1000], angle: [-180, 360, 10], distance: [0, 128, 10], blur: [0, 64, 10], choke: [0, 32, 10] });
  const color = normalizeHexColor(r?.color ?? def.color), blendMode = effectBlend(r?.blendMode, def.blendMode);
  if (!r || !n || !color || !blendMode) return null;
  return { enabled: r.enabled as boolean, color, blendMode, ...n, useLight: r.useLight === true };
}

function normalizeInnerGlowEffect(input: unknown): LayerInnerGlowEffect | null {
  const r = fieldsOf(input), def = DEFAULT_LAYER_INNER_GLOW_EFFECT;
  const n = r && numbers(r, def, { opacity: [0, 1, 1000], radius: [0, 64, 10], choke: [0, 32, 10] });
  const color = normalizeHexColor(r?.color ?? def.color), blendMode = effectBlend(r?.blendMode, def.blendMode);
  if (!r || !n || !color || !blendMode) return null;
  return { enabled: r.enabled as boolean, color, blendMode, ...n, source: r.source === 'center' ? 'center' : 'edge' };
}

const BEVEL_STYLES: readonly LayerBevelStyle[] = ['inner', 'outer', 'emboss'];
function normalizeBevelEffect(input: unknown): LayerBevelEffect | null {
  const r = fieldsOf(input), def = DEFAULT_LAYER_BEVEL_EFFECT;
  const n = r && numbers(r, def, {
    depth: [0.05, 5, 100], size: [1, 64, 10], soften: [0, 32, 10], angle: [-180, 360, 10], highlightOpacity: [0, 1, 1000], shadowOpacity: [0, 1, 1000],
  });
  const highlightColor = normalizeHexColor(r?.highlightColor ?? def.highlightColor), shadowColor = normalizeHexColor(r?.shadowColor ?? def.shadowColor);
  const highlightBlend = effectBlend(r?.highlightBlend, def.highlightBlend), shadowBlend = effectBlend(r?.shadowBlend, def.shadowBlend);
  const style = (r?.style ?? def.style) as LayerBevelStyle;
  if (!r || !n || !highlightColor || !shadowColor || !highlightBlend || !shadowBlend || !BEVEL_STYLES.includes(style)) return null;
  return {
    enabled: r.enabled as boolean, style, direction: r.direction === 'down' ? 'down' : 'up', ...n, useLight: r.useLight === true,
    highlightColor, highlightBlend, shadowColor, shadowBlend,
  };
}

function normalizeFoilEffect(input: unknown): LayerFoilEffect | null {
  const r = fieldsOf(input), def = DEFAULT_LAYER_FOIL_EFFECT;
  const n = r && numbers(r, { ...def, iridescenceBlur: def.iridescenceBlur ?? 0 }, {
    opacity: [0, 1, 1000], metallic: [0, 1, 1000], roughness: [0, 1, 1000], crinkle: [0, 1, 1000], grain: [0, 1, 1000], texture: [0.25, 4, 100],
    iridescence: [0, 1, 1000], iridescenceBlur: [0, 1, 1000], bands: [0.5, 8, 10], angle: [-180, 360, 10], tilt: [-1, 1, 1000], reliefSize: [1, 64, 10], reliefDepth: [0.05, 5, 100],
  });
  const color = normalizeHexColor(r?.color ?? def.color), env = (r?.env ?? def.env) as FoilEnvPresetId;
  if (!r || !n || !color || !FOIL_ENV_PRESETS.includes(env)) return null;
  return { enabled: r.enabled as boolean, color, ownColor: r.ownColor === true, env, ...n, relief: r.relief === 'up' || r.relief === 'down' ? r.relief : 'flat' };
}

export function normalizeLayerEffectsMeta(input: unknown): LayerEffectsMeta | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean') return null;
  const out: LayerEffectsMeta = { enabled: r.enabled };
  if (r.border != null) {
    const border = normalizeBorderEffect(r.border);
    if (!border) return null;
    out.border = border;
  }
  if (r.dropShadow != null) {
    const dropShadow = normalizeDropShadowEffect(r.dropShadow);
    if (!dropShadow) return null;
    out.dropShadow = dropShadow;
  }
  if (r.outerGlow != null) {
    const outerGlow = normalizeOuterGlowEffect(r.outerGlow);
    if (!outerGlow) return null;
    out.outerGlow = outerGlow;
  }
  if (r.colorOverlay != null) {
    const colorOverlay = normalizeColorOverlayEffect(r.colorOverlay);
    if (!colorOverlay) return null;
    out.colorOverlay = colorOverlay;
  }
  const more = {
    innerShadow: normalizeInnerShadowEffect, innerGlow: normalizeInnerGlowEffect, bevel: normalizeBevelEffect,
    gradientOverlay: normalizeGradientOverlay, patternOverlay: normalizePatternOverlay, foil: normalizeFoilEffect,
  };
  for (const key of Object.keys(more) as Array<keyof typeof more>) {
    if (r[key] == null) continue;
    const effect = more[key](r[key]);
    if (!effect) return null;
    Object.assign(out, { [key]: effect });
  }
  return out;
}

export function hasActiveLayerEffects(effects: LayerEffectsMeta | null | undefined): boolean {
  if (!effects?.enabled) return false;
  return Boolean(
    (effects.border?.enabled && effects.border.width > 0 && effects.border.opacity > 0) ||
    (effects.dropShadow?.enabled && effects.dropShadow.opacity > 0) ||
    (effects.outerGlow?.enabled && effects.outerGlow.opacity > 0) ||
    (effects.colorOverlay?.enabled && effects.colorOverlay.opacity > 0) ||
    (effects.innerShadow?.enabled && effects.innerShadow.opacity > 0) ||
    (effects.innerGlow?.enabled && effects.innerGlow.opacity > 0) ||
    (effects.bevel?.enabled && Math.max(effects.bevel.highlightOpacity, effects.bevel.shadowOpacity) > 0) ||
    (effects.gradientOverlay?.enabled && effects.gradientOverlay.opacity > 0) ||
    (effects.patternOverlay?.enabled && effects.patternOverlay.opacity > 0) ||
    (effects.foil?.enabled && effects.foil.opacity > 0)
  );
}

interface FolderBorderLayer {
  id: string;
  parentId?: string | null;
  layerType: string;
  clipToBelow?: boolean;
  meta?: { effects?: LayerEffectsMeta | null } | null;
}

/**
 * Folders whose border goes around each layer inside: the folder itself loses the border and every
 * layer in it gets it. A layer's own border wins, and a layer clipped onto another gets none (its line
 * would run across the layer it is clipped to). Only layers whose effects change are in the result.
 */
export function resolveFolderBorders<T extends FolderBorderLayer>(
  layers: readonly T[],
  effectsOf: (layer: T) => LayerEffectsMeta | null | undefined = (layer) => layer.meta?.effects,
): Map<string, LayerEffectsMeta | null> {
  const out = new Map<string, LayerEffectsMeta | null>();
  const handed = new Map<string, LayerBorderEffect>();
  for (const layer of layers) {
    if (layer.layerType !== 'group') continue;
    const effects = effectsOf(layer);
    const border = effects?.border;
    if (!effects?.enabled || !border?.enabled || border.scope !== 'each') continue;
    handed.set(layer.id, border);
    out.set(layer.id, { ...effects, border: { ...border, enabled: false } });
  }
  if (!handed.size) return out;
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  for (const layer of layers) {
    if (layer.layerType === 'group' || layer.layerType === 'mask' || layer.layerType === 'adjustment' || layer.clipToBelow) continue;
    const own = effectsOf(layer);
    if (own?.enabled && own.border?.enabled) continue;
    let parent = layer.parentId ? byId.get(layer.parentId) : undefined;
    for (let depth = 0; parent && depth < 32; depth++) {
      const border = handed.get(parent.id);
      if (border) {
        const { scope: _scope, ...line } = border;
        out.set(layer.id, { ...(own?.enabled ? own : {}), enabled: true, border: line });
        break;
      }
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
  }
  return out;
}

/** The layers with folder borders handed down (the same array when no folder does that) */
export function withFolderBorders<T extends FolderBorderLayer>(layers: readonly T[]): readonly T[] {
  const changed = resolveFolderBorders(layers);
  if (!changed.size) return layers;
  return layers.map((layer) => (changed.has(layer.id) ? { ...layer, meta: { ...(layer.meta ?? {}), effects: changed.get(layer.id) } } : layer));
}

export function layerEffectsKey(effects: LayerEffectsMeta | null | undefined): string {
  if (!hasActiveLayerEffects(effects) || !effects) return '';
  const b = effects.border?.enabled
    ? `b:${effects.border.mode},${effects.border.width},${effects.border.color},${effects.border.opacity},${effects.border.antiAlias ? 1 : 0},${effects.border.watercolorDarkness ?? 0.55},${effects.border.watercolorBlur ?? 3}`
    : '';
  const s = effects.dropShadow?.enabled
    ? `s:${effects.dropShadow.color},${effects.dropShadow.opacity},${effects.dropShadow.offsetX},${effects.dropShadow.offsetY},${effects.dropShadow.blur},${effects.dropShadow.spread ?? 0}`
    : '';
  const g = effects.outerGlow?.enabled
    ? `g:${effects.outerGlow.color},${effects.outerGlow.opacity},${effects.outerGlow.radius},${effects.outerGlow.spread ?? 0}`
    : '';
  const o = effects.colorOverlay?.enabled
    ? `o:${effects.colorOverlay.color},${effects.colorOverlay.opacity},${effects.colorOverlay.blendMode ?? 'normal'}`
    : '';
  const more = [effects.innerShadow, effects.innerGlow, effects.bevel, effects.gradientOverlay, effects.patternOverlay, effects.foil]
    .map((effect, i) => (effect?.enabled ? `${i}:${JSON.stringify(effect)}` : ''));
  return [b, s, g, o, ...more].filter(Boolean).join('|');
}

/** The same look on a picture drawn `scale` times as large (gradients are held as shares of the canvas) */
export function scaleLayerEffects(effects: LayerEffectsMeta, scale: number): LayerEffectsMeta {
  const { border, dropShadow, outerGlow, innerShadow, innerGlow, bevel, patternOverlay, foil } = effects;
  return {
    ...effects,
    ...(border ? { border: { ...border, width: Math.max(1, border.width * scale), watercolorBlur: (border.watercolorBlur ?? 3) * scale } } : {}),
    ...(dropShadow ? {
      dropShadow: {
        ...dropShadow, offsetX: Math.round(dropShadow.offsetX * scale), offsetY: Math.round(dropShadow.offsetY * scale),
        blur: dropShadow.blur * scale, spread: (dropShadow.spread ?? 0) * scale,
      },
    } : {}),
    ...(outerGlow ? { outerGlow: { ...outerGlow, radius: outerGlow.radius * scale, spread: (outerGlow.spread ?? 0) * scale } } : {}),
    ...(innerShadow ? { innerShadow: { ...innerShadow, distance: innerShadow.distance * scale, blur: innerShadow.blur * scale, choke: innerShadow.choke * scale } } : {}),
    ...(innerGlow ? { innerGlow: { ...innerGlow, radius: innerGlow.radius * scale, choke: innerGlow.choke * scale } } : {}),
    ...(bevel ? { bevel: { ...bevel, size: Math.max(1, bevel.size * scale), soften: bevel.soften * scale } } : {}),
    ...(patternOverlay ? { patternOverlay: { ...patternOverlay, scale: patternOverlay.scale * scale } } : {}),
    ...(foil ? { foil: { ...foil, reliefSize: foil.reliefSize * scale } } : {}),
  };
}

/** Three box blurs of this radius make up a layer effect's blur, so it reaches three times as far (0: no blur) */
export const layerEffectBlurRadius = (blur: number): number => {
  const r = Math.round(blur);
  return r > 0 ? Math.max(1, Math.round(r * 0.55)) : 0;
};

/** How far a layer's effects can reach: what they paint outside it, and the paint they look at */
export function computeLayerEffectsPadding(effects: LayerEffectsMeta | null | undefined): number {
  if (!hasActiveLayerEffects(effects) || !effects) return 0;
  let pad = 0;
  if (effects.border?.enabled) {
    const bw = effects.border.mode === 'watercolor'
      ? 3 * layerEffectBlurRadius(effects.border.watercolorBlur ?? 3) + 1
      : Math.ceil(effects.border.width + 2);
    pad = Math.max(pad, bw);
  }
  if (effects.dropShadow?.enabled) {
    const sw = Math.ceil(Math.max(Math.abs(effects.dropShadow.offsetX), Math.abs(effects.dropShadow.offsetY)) + 3 * layerEffectBlurRadius(effects.dropShadow.blur) + (effects.dropShadow.spread ?? 0) + 2);
    pad = Math.max(pad, sw);
  }
  if (effects.outerGlow?.enabled) {
    const gw = Math.ceil(3 * layerEffectBlurRadius(effects.outerGlow.radius) + (effects.outerGlow.spread ?? 0) + 2);
    pad = Math.max(pad, gw);
  }
  // Inner effects paint nothing outside, but a pixel depends on the paint this far away
  const { innerShadow, innerGlow, bevel, foil } = effects;
  if (innerShadow?.enabled) pad = Math.max(pad, Math.ceil(innerShadow.distance + 3 * layerEffectBlurRadius(innerShadow.blur) + innerShadow.choke + 2));
  if (innerGlow?.enabled) pad = Math.max(pad, Math.ceil(3 * layerEffectBlurRadius(innerGlow.radius) + innerGlow.choke + 2));
  if (bevel?.enabled) pad = Math.max(pad, Math.ceil(bevel.style === 'emboss' ? bevel.size / 2 : bevel.size) + 3 * layerEffectBlurRadius(bevel.soften) + 2);
  if (foil?.enabled && foil.relief !== 'flat') pad = Math.max(pad, Math.ceil(foil.reliefSize) + 3 * layerEffectBlurRadius(layerFoilSoften(foil)) + 2);
  return pad;
}

/* ---------- Fast O(W*H) CPU Layer Effects Renderer (Export & Reference) ---------- */

const INF_DIST = 1e12;

function edt1d(f: Float32Array, d: Float32Array, v: Int32Array, z: Float32Array, n: number): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF_DIST;
  z[1] = INF_DIST;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF_DIST;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

/** Exact 2D squared Euclidean distance transform from pixels with alpha >= threshold (`below`: from the others) */
function computeSquaredDistanceField(alpha: Float32Array, width: number, height: number, threshold = 16 / 255, below = false): Float32Array {
  const n = width * height;
  const grid = new Float32Array(n);
  let anySeed = false;
  for (let i = 0; i < n; i++) {
    if (alpha[i] >= threshold !== below) {
      grid[i] = 0;
      anySeed = true;
    } else {
      grid[i] = INF_DIST;
    }
  }
  if (!anySeed) return grid;

  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x];
    edt1d(f, d, v, z, height);
    for (let y = 0; y < height; y++) grid[y * width + x] = d[y];
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) f[x] = grid[row + x];
    edt1d(f, d, v, z, width);
    for (let x = 0; x < width; x++) grid[row + x] = d[x];
  }
  return grid;
}

/**
 * Three box blurs in a row along one line of `size` values. The line goes on past both ends with
 * its last value, far enough for all three, which is what the canvas shader does at the canvas edge.
 */
function blurLine(line: Float32Array, spare: Float32Array, size: number, r: number): Float32Array {
  const margin = 3 * r, total = size + 2 * margin, inv = 1 / (2 * r + 1);
  line.fill(line[margin], 0, margin);
  line.fill(line[margin + size - 1], margin + size, total);
  let from = line, to = spare;
  for (let pass = 1; pass <= 3; pass++) {
    const start = pass * r, end = total - start;
    let sum = 0;
    for (let i = start - r; i <= start + r; i++) sum += from[i];
    to[start] = sum * inv;
    for (let i = start + 1; i < end; i++) {
      sum += from[i + r] - from[i - r - 1];
      to[i] = sum * inv;
    }
    [from, to] = [to, from];
  }
  return from;
}

function blurAlphaFloat(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = layerEffectBlurRadius(radius);
  if (r <= 0 || width <= 0 || height <= 0) return new Float32Array(src);
  const out = new Float32Array(src.length), margin = 3 * r;
  const line = new Float32Array(Math.max(width, height) + 2 * margin), spare = new Float32Array(line.length);
  for (let y = 0; y < height; y++) {
    line.set(src.subarray(y * width, (y + 1) * width), margin);
    out.set(blurLine(line, spare, width, r).subarray(margin, margin + width), y * width);
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0, i = x; y < height; y++, i += width) line[margin + y] = out[i];
    const done = blurLine(line, spare, height, r);
    for (let y = 0, i = x; y < height; y++, i += width) out[i] = done[margin + y];
  }
  return out;
}

function blendOverlayChannel(base: number, ov: number, mode: LayerEffectOverlayBlendMode): number {
  switch (mode) {
    case 'multiply':
      return base * ov;
    case 'screen':
      return 1 - (1 - base) * (1 - ov);
    case 'overlay':
      return base < 0.5 ? 2 * base * ov : 1 - 2 * (1 - base) * (1 - ov);
    default:
      return ov;
  }
}

/** Distance to the layer's edge in pixels, half covered or more counting as inside: above 0 inside, below 0 outside */
function signedDistances(alpha: Float32Array, width: number, height: number): Float32Array {
  const toPaint = computeSquaredDistanceField(alpha, width, height, 0.5), toGap = computeSquaredDistanceField(alpha, width, height, 0.5, true);
  const out = new Float32Array(alpha.length);
  for (let i = 0; i < out.length; i++) out[i] = alpha[i] >= 0.5 ? Math.sqrt(toGap[i]) - 0.5 : 0.5 - Math.sqrt(toPaint[i]);
  return out;
}

/** How high a bevel stands at a distance from the edge, 0 to 1 */
export function layerBevelHeight(style: LayerBevelStyle, distance: number, size: number): number {
  const from = style === 'inner' ? 0 : style === 'outer' ? 1 : 0.5;
  return Math.max(0, Math.min(1, from + distance / size));
}

/** Where a pixel buffer lies on its canvas: gradients and patterns go by the canvas */
export interface LayerEffectsPlacement { x: number; y: number; canvasWidth: number; canvasHeight: number }

/**
 * Applies non-destructive Layer Effects to a straight-alpha RGBA pixel buffer.
 * Order, bottom to top: drop shadow, outer glow, edge border, outer bevel, watercolour bleed, then the
 * layer itself with pattern, gradient, colour, watercolour rim, foil, inner glow, inner shadow and bevel on it.
 * What lies past the edge of the buffer is taken to go on like its last pixel for the inner effects.
 */
export function applyLayerEffectsToRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  effects: LayerEffectsMeta | null | undefined,
  placement: LayerEffectsPlacement = { x: 0, y: 0, canvasWidth: width, canvasHeight: height },
): Uint8ClampedArray {
  const count = width * height;
  if (count <= 0 || !hasActiveLayerEffects(effects) || !effects) {
    return new Uint8ClampedArray(src);
  }

  const srcAlpha = new Float32Array(count);
  let hasPixels = false;
  for (let i = 0; i < count; i++) {
    const a = src[i * 4 + 3] / 255;
    srcAlpha[i] = a;
    if (a > 0) hasPixels = true;
  }
  if (!hasPixels) return new Uint8ClampedArray(src);

  // Premultiplied accumulation buffer [r, g, b, a] in 0..1
  const accR = new Float32Array(count);
  const accG = new Float32Array(count);
  const accB = new Float32Array(count);
  const accA = new Float32Array(count);

  const compositeSolid = (alphaBuf: Float32Array, hex: string, opacity: number) => {
    if (opacity <= 0) return;
    const [cr, cg, cb] = hexToRgb01(hex);
    for (let i = 0; i < count; i++) {
      const sa = Math.max(0, Math.min(1, alphaBuf[i] * opacity));
      if (sa <= 0) continue;
      const inv = 1 - sa;
      accR[i] = cr * sa + accR[i] * inv;
      accG[i] = cg * sa + accG[i] * inv;
      accB[i] = cb * sa + accB[i] * inv;
      accA[i] = sa + accA[i] * inv;
    }
  };

  let baseDistSq: Float32Array | null = null;
  const getBaseDistSq = () => {
    if (!baseDistSq) baseDistSq = computeSquaredDistanceField(srcAlpha, width, height);
    return baseDistSq;
  };

  /** The layer's coverage grown by `spread` and moved; growing reads what lies past the canvas edge too */
  const spreadAndMoved = (spread: number, ox: number, oy: number): Float32Array => {
    if (spread <= 0 && !ox && !oy) return srcAlpha;
    const moves = Boolean(ox || oy), pad = spread > 0 && moves ? Math.ceil(spread) + 1 : 0;
    const w = width + 2 * pad, h = height + 2 * pad;
    let distSq: Float32Array | null = null;
    if (spread > 0 && !pad) distSq = getBaseDistSq();
    else if (pad) {
      const wide = new Float32Array(w * h);
      for (let y = 0; y < height; y++) wide.set(srcAlpha.subarray(y * width, (y + 1) * width), (y + pad) * w + pad);
      distSq = computeSquaredDistanceField(wide, w, h);
    }
    const out = new Float32Array(count);
    for (let y = 0; y < height; y++) {
      const sy = y - oy;
      if (sy < -pad || sy >= height + pad) continue;
      for (let x = Math.max(0, ox - pad), end = Math.min(width, width + pad + ox); x < end; x++) {
        const sx = x - ox;
        const own = sx >= 0 && sx < width && sy >= 0 && sy < height ? srcAlpha[sy * width + sx] : 0;
        const grown = distSq ? spread + 0.5 - Math.sqrt(distSq[(sy + pad) * w + sx + pad]) : 0;
        out[y * width + x] = Math.max(own, Math.min(1, grown));
      }
    }
    return out;
  };

  // 1. Drop Shadow
  const shadow = effects.dropShadow;
  if (shadow?.enabled && shadow.opacity > 0) {
    const spreaded = spreadAndMoved(shadow.spread ?? 0, Math.round(shadow.offsetX), Math.round(shadow.offsetY));
    const blurred = shadow.blur > 0 ? blurAlphaFloat(spreaded, width, height, shadow.blur) : spreaded;
    compositeSolid(blurred, shadow.color, shadow.opacity);
  }

  // 2. Outer Glow
  const glow = effects.outerGlow;
  if (glow?.enabled && glow.opacity > 0) {
    const spreaded = spreadAndMoved(glow.spread ?? 0, 0, 0);
    const blurred = glow.radius > 0 ? blurAlphaFloat(spreaded, width, height, glow.radius) : spreaded;
    compositeSolid(blurred, glow.color, glow.opacity);
  }

  // 3. Edge Border (solid outline behind content)
  const border = effects.border;
  if (border?.enabled && border.mode === 'edge' && border.width > 0 && border.opacity > 0) {
    const distSq = getBaseDistSq();
    const borderAlpha = new Float32Array(count);
    const w = border.width;
    const aa = border.antiAlias !== false;
    for (let i = 0; i < count; i++) {
      const d = Math.sqrt(distSq[i]);
      borderAlpha[i] = aa ? Math.max(0, Math.min(1, w + 0.5 - d)) : (d <= w ? 1 : 0);
    }
    compositeSolid(borderAlpha, border.color, border.opacity);
  }

  let signed: Float32Array | null = null;
  const getSigned = () => (signed ??= signedDistances(srcAlpha, width, height));

  /** How strongly the area outside the layer, grown by `choke`, moved and blurred, covers each pixel */
  const fromOutside = (choke: number, ox: number, oy: number, blur: number): Float32Array => {
    const gap = new Float32Array(count), distance = choke > 0 ? getSigned() : null;
    for (let y = 0; y < height; y++) {
      const row = Math.max(0, Math.min(height - 1, y - oy)) * width;
      for (let x = 0; x < width; x++) {
        const at = row + Math.max(0, Math.min(width - 1, x - ox));
        gap[y * width + x] = Math.max(1 - srcAlpha[at], distance ? Math.min(1, choke - distance[at]) : 0);
      }
    }
    return blur > 0 ? blurAlphaFloat(gap, width, height, blur) : gap;
  };
  const inShadow = effects.innerShadow?.enabled && effects.innerShadow.opacity > 0 ? effects.innerShadow : null;
  const inShadowOffset = inShadow && layerShadowOffset(inShadow.angle, inShadow.distance);
  const inShadowShape = inShadow && fromOutside(inShadow.choke, inShadowOffset!.x, inShadowOffset!.y, inShadow.blur);
  const inShadowRgb = hexToRgb01(inShadow?.color ?? '#000000');
  const inGlow = effects.innerGlow?.enabled && effects.innerGlow.opacity > 0 ? effects.innerGlow : null;
  const inGlowShape = inGlow && fromOutside(inGlow.choke, 0, 0, inGlow.radius);
  const inGlowRgb = hexToRgb01(inGlow?.color ?? '#000000');

  const bevel = effects.bevel?.enabled && Math.max(effects.bevel.highlightOpacity, effects.bevel.shadowOpacity) > 0 ? effects.bevel : null;
  const lightRgb = hexToRgb01(bevel?.highlightColor ?? '#FFFFFF'), darkRgb = hexToRgb01(bevel?.shadowColor ?? '#000000');
  /** Above 0 faces the light, below 0 faces away from it, 1 at most */
  let shading: Float32Array | null = null;
  if (bevel) {
    const distance = getSigned();
    let heights: Float32Array = new Float32Array(count);
    for (let i = 0; i < count; i++) heights[i] = layerBevelHeight(bevel.style, distance[i], bevel.size);
    if (bevel.soften > 0) heights = blurAlphaFloat(heights, width, height, bevel.soften);
    const turn = (bevel.angle * Math.PI) / 180, steep = (bevel.depth * bevel.size * (bevel.direction === 'down' ? 1 : -1)) / 2;
    const lx = Math.cos(turn) * steep, ly = -Math.sin(turn) * steep;
    shading = new Float32Array(count);
    for (let y = 0; y < height; y++) {
      const row = y * width, up = Math.max(0, y - 1) * width, down = Math.min(height - 1, y + 1) * width;
      for (let x = 0; x < width; x++) {
        const dx = heights[row + Math.min(width - 1, x + 1)] - heights[row + Math.max(0, x - 1)];
        shading[row + x] = Math.max(-1, Math.min(1, dx * lx + (heights[down + x] - heights[up + x]) * ly));
      }
    }
    if (bevel.style !== 'inner') {
      // Outside the layer there is nothing to blend with: the colours are laid down as they are
      for (let i = 0; i < count; i++) {
        const lit = shading[i], [r, g, b] = lit > 0 ? lightRgb : darkRgb;
        const sa = Math.abs(lit) * (lit > 0 ? bevel.highlightOpacity : bevel.shadowOpacity) * (1 - srcAlpha[i]);
        if (sa <= 0) continue;
        accR[i] = r * sa + accR[i] * (1 - sa);
        accG[i] = g * sa + accG[i] * (1 - sa);
        accB[i] = b * sa + accB[i] * (1 - sa);
        accA[i] = sa + accA[i] * (1 - sa);
      }
    }
  }

  const foil = effects.foil?.enabled && effects.foil.opacity > 0 ? effects.foil : null;
  const foilAt = foil && layerFoilSampler(foil, placement.canvasWidth, placement.canvasHeight);
  let foilHeights: Float32Array | null = null;
  if (foil && foil.relief !== 'flat') {
    const distance = getSigned();
    foilHeights = new Float32Array(count);
    for (let i = 0; i < count; i++) foilHeights[i] = layerBevelHeight('inner', distance[i], foil.reliefSize);
    foilHeights = blurAlphaFloat(foilHeights, width, height, layerFoilSoften(foil));
  }

  // 4. Source content + overlays + Watercolor Border
  const overlay = effects.colorOverlay;
  const overlayEnabled = Boolean(overlay?.enabled && overlay.opacity > 0);
  const overlayRgb = overlayEnabled ? hexToRgb01(overlay!.color) : [0, 0, 0] as [number, number, number];
  const overlayOp = overlayEnabled ? overlay!.opacity : 0;
  const overlayBlend: LayerEffectOverlayBlendMode = overlay?.blendMode ?? 'normal';
  const gradient = effects.gradientOverlay?.enabled && effects.gradientOverlay.opacity > 0 ? effects.gradientOverlay : null;
  const gradientAt = gradient && gradientSampler(gradient, placement.canvasWidth, placement.canvasHeight);
  const pattern = effects.patternOverlay?.enabled && effects.patternOverlay.opacity > 0 ? effects.patternOverlay : null;
  const patternAt = pattern && patternSampler(pattern);
  const fill = new Float32Array(4), color: [number, number, number] = [0, 0, 0];
  const blendOnto = (rgb: ArrayLike<number>, mode: LayerEffectOverlayBlendMode, strength: number) => {
    for (let c = 0; c < 3; c++) color[c] += (blendOverlayChannel(color[c], rgb[c], mode) - color[c]) * strength;
  };
  /** Puts the layer's own colour at a pixel, under its overlays, into `color` */
  const readColor = (i: number) => {
    for (let c = 0; c < 3; c++) color[c] = src[i * 4 + c] / 255;
    if (patternAt || gradientAt) {
      const px = placement.x + (i % width) + 0.5, py = placement.y + Math.floor(i / width) + 0.5;
      if (patternAt) { patternAt(px, py, fill); blendOnto(fill, pattern!.blendMode, fill[3] * pattern!.opacity); }
      if (gradientAt) { gradientAt(px, py, fill); blendOnto(fill, gradient!.blendMode, fill[3] * gradient!.opacity); }
    }
    if (overlayEnabled) blendOnto(overlayRgb, overlayBlend, overlayOp);
  };

  const wcEnabled = Boolean(border?.enabled && border.mode === 'watercolor' && border.width > 0 && border.opacity > 0);
  const wcDarkness = wcEnabled ? (border!.watercolorDarkness ?? 0.55) * border!.opacity : 0;
  const wcBlurRadius = wcEnabled ? Math.round(border!.watercolorBlur ?? 3) : 0;
  const wcRangeBlur = wcEnabled ? blurAlphaFloat(srcAlpha, width, height, Math.max(1, border!.width)) : null;

  let wcBleedR: Float32Array | null = null;
  let wcBleedG: Float32Array | null = null;
  let wcBleedB: Float32Array | null = null;
  let wcBleedA: Float32Array | null = null;
  if (wcEnabled && wcBlurRadius > 0) {
    const pmR = new Float32Array(count);
    const pmG = new Float32Array(count);
    const pmB = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const a = srcAlpha[i];
      if (a <= 0) continue;
      readColor(i);
      pmR[i] = color[0] * a;
      pmG[i] = color[1] * a;
      pmB[i] = color[2] * a;
    }
    wcBleedR = blurAlphaFloat(pmR, width, height, wcBlurRadius);
    wcBleedG = blurAlphaFloat(pmG, width, height, wcBlurRadius);
    wcBleedB = blurAlphaFloat(pmB, width, height, wcBlurRadius);
    wcBleedA = blurAlphaFloat(srcAlpha, width, height, wcBlurRadius);
  }

  // Composite watercolor outer bleed behind main layer content
  if (wcBleedR && wcBleedG && wcBleedB && wcBleedA) {
    for (let i = 0; i < count; i++) {
      const ba = wcBleedA[i];
      if (ba <= 0.001) continue;
      const sa = Math.max(0, Math.min(1, ba * (1 - srcAlpha[i]) * wcDarkness * 0.42));
      if (sa <= 0.0005) continue;
      const br = Math.min(1, wcBleedR[i] / ba);
      const bg = Math.min(1, wcBleedG[i] / ba);
      const bb = Math.min(1, wcBleedB[i] / ba);
      const inv = 1 - sa;
      accR[i] = br * sa + accR[i] * inv;
      accG[i] = bg * sa + accG[i] * inv;
      accB[i] = bb * sa + accB[i] * inv;
      accA[i] = sa + accA[i] * inv;
    }
  }

  for (let i = 0; i < count; i++) {
    let sa = srcAlpha[i];
    if (sa <= 0) continue;
    readColor(i);

    if (wcEnabled && wcRangeBlur) {
      const edge = Math.max(0, Math.min(1, ((sa - wcRangeBlur[i]) / Math.max(0.2, sa)) * 1.85));
      const strength = edge * wcDarkness;
      if (strength > 0) {
        // Pigment pooling: darken and enrich edge color like watercolor drying rim
        for (let c = 0; c < 3; c++) color[c] += (color[c] * (0.28 + 0.44 * color[c]) - color[c]) * strength;
        sa = Math.min(1, sa + strength * 0.25 * sa);
      }
    }

    if (foilAt) {
      const x = i % width, y = (i - x) / width, h = foilHeights;
      foilAt(placement.x + x + 0.5, placement.y + y + 0.5,
        h ? h[y * width + Math.min(width - 1, x + 1)] - h[y * width + Math.max(0, x - 1)] : 0,
        h ? h[Math.min(height - 1, y + 1) * width + x] - h[Math.max(0, y - 1) * width + x] : 0, color);
    }

    if (inGlow) {
      const shape = inGlowShape![i];
      blendOnto(inGlowRgb, inGlow.blendMode, (inGlow.source === 'center' ? 1 - shape : shape) * inGlow.opacity);
    }
    if (inShadow) blendOnto(inShadowRgb, inShadow.blendMode, inShadowShape![i] * inShadow.opacity);
    if (bevel && bevel.style !== 'outer') {
      const lit = shading![i];
      if (lit > 0) blendOnto(lightRgb, bevel.highlightBlend, lit * bevel.highlightOpacity);
      else if (lit < 0) blendOnto(darkRgb, bevel.shadowBlend, -lit * bevel.shadowOpacity);
    }

    const inv = 1 - sa;
    accR[i] = color[0] * sa + accR[i] * inv;
    accG[i] = color[1] * sa + accG[i] * inv;
    accB[i] = color[2] * sa + accB[i] * inv;
    accA[i] = sa + accA[i] * inv;
  }

  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, Math.min(1, accA[i]));
    const idx = i * 4;
    if (a <= 0.0001) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
      continue;
    }
    const invA = 1 / a;
    out[idx] = Math.round(Math.max(0, Math.min(1, accR[i] * invA)) * 255);
    out[idx + 1] = Math.round(Math.max(0, Math.min(1, accG[i] * invA)) * 255);
    out[idx + 2] = Math.round(Math.max(0, Math.min(1, accB[i] * invA)) * 255);
    out[idx + 3] = Math.round(a * 255);
  }
  return out;
}
