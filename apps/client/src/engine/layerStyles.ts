/**
 * Whole layer styles: the light the layers of a canvas share, the copied style, and the viewer's own
 * styles, which can be written to a file and read back (pattern images travel along).
 */
import {
  createDefaultLayerEffects, DEFAULT_LAYER_BEVEL_EFFECT, DEFAULT_LAYER_BORDER_EFFECT, DEFAULT_LAYER_COLOR_OVERLAY_EFFECT, DEFAULT_LAYER_DROP_SHADOW_EFFECT, DEFAULT_LAYER_FOIL_EFFECT,
  DEFAULT_LAYER_GRADIENT_OVERLAY_EFFECT, DEFAULT_LAYER_INNER_GLOW_EFFECT, DEFAULT_LAYER_INNER_SHADOW_EFFECT, DEFAULT_LAYER_LIGHT_ANGLE,
  DEFAULT_LAYER_OUTER_GLOW_EFFECT, DEFAULT_LAYER_PATTERN_OVERLAY_EFFECT, layerShadowOffset, normalizeLayerEffectsMeta, type LayerEffectsMeta, type LayerModel,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';

export const LAYER_STYLE_DEFAULTS = {
  foil: DEFAULT_LAYER_FOIL_EFFECT,
  border: DEFAULT_LAYER_BORDER_EFFECT,
  dropShadow: DEFAULT_LAYER_DROP_SHADOW_EFFECT,
  innerShadow: DEFAULT_LAYER_INNER_SHADOW_EFFECT,
  outerGlow: DEFAULT_LAYER_OUTER_GLOW_EFFECT,
  innerGlow: DEFAULT_LAYER_INNER_GLOW_EFFECT,
  bevel: DEFAULT_LAYER_BEVEL_EFFECT,
  colorOverlay: DEFAULT_LAYER_COLOR_OVERLAY_EFFECT,
  gradientOverlay: DEFAULT_LAYER_GRADIENT_OVERLAY_EFFECT,
  patternOverlay: DEFAULT_LAYER_PATTERN_OVERLAY_EFFECT,
} as const;
export type LayerStyleKey = keyof typeof LAYER_STYLE_DEFAULTS;
export type LayerStyleOf<K extends LayerStyleKey> = NonNullable<LayerEffectsMeta[K]>;
export type FullLayerEffects = { enabled: boolean } & { [K in LayerStyleKey]: LayerStyleOf<K> };
export const LAYER_STYLE_KEYS = Object.keys(LAYER_STYLE_DEFAULTS) as LayerStyleKey[];

/** Every effect with its settings, also those the layer does not use yet */
export function fullLayerEffects(raw: LayerEffectsMeta | null | undefined): FullLayerEffects {
  const norm = normalizeLayerEffectsMeta(raw);
  const out = { enabled: norm?.enabled ?? false } as Record<string, unknown>;
  for (const key of LAYER_STYLE_KEYS) out[key] = { ...LAYER_STYLE_DEFAULTS[key], ...norm?.[key] };
  return out as unknown as FullLayerEffects;
}

/** What a layer keeps: effects nobody has touched are left out */
export function savedLayerEffects(effects: LayerEffectsMeta): LayerEffectsMeta | null {
  const out: LayerEffectsMeta = { ...effects };
  for (const key of LAYER_STYLE_KEYS) {
    if (!out[key]?.enabled && JSON.stringify(out[key]) === JSON.stringify(LAYER_STYLE_DEFAULTS[key])) delete out[key];
  }
  return LAYER_STYLE_KEYS.some((key) => out[key]) ? normalizeLayerEffectsMeta(out) : null;
}

/* ---------- The shared light ---------- */

/** The light the effects of a layer follow; null: none of them does */
export function lightAngleOf(fx: LayerEffectsMeta | null | undefined): number | null {
  if (!fx?.enabled) return null;
  if (fx.bevel?.enabled && fx.bevel.useLight) return fx.bevel.angle;
  if (fx.innerShadow?.enabled && fx.innerShadow.useLight) return fx.innerShadow.angle;
  const drop = fx.dropShadow;
  return drop?.enabled && drop.useLight && (drop.offsetX || drop.offsetY) ? Math.round((Math.atan2(drop.offsetY, -drop.offsetX) * 180) / Math.PI) : null;
}

/** The light most layers go by; null: no layer follows a light */
export function sharedLightAngle(layers: readonly Pick<LayerModel, 'meta'>[]): number | null {
  const votes = new Map<number, number>();
  for (const { meta } of layers) {
    const angle = lightAngleOf(meta?.effects);
    if (angle !== null) votes.set(angle, (votes.get(angle) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
export const documentLightAngle = (layers: readonly Pick<LayerModel, 'meta'>[]): number => sharedLightAngle(layers) ?? DEFAULT_LAYER_LIGHT_ANGLE;

/** The effects under another light; null: none of them follows it */
export function withLightAngle<T extends LayerEffectsMeta>(effects: T, angle: number): T | null {
  const { bevel, innerShadow, dropShadow } = effects;
  if (!bevel?.useLight && !innerShadow?.useLight && !dropShadow?.useLight) return null;
  const next = { ...effects };
  if (bevel?.useLight) next.bevel = { ...bevel, angle };
  if (innerShadow?.useLight) next.innerShadow = { ...innerShadow, angle };
  if (dropShadow?.useLight) {
    const { x, y } = layerShadowOffset(angle, dropShadow.distance ?? Math.hypot(dropShadow.offsetX, dropShadow.offsetY));
    next.dropShadow = { ...dropShadow, offsetX: x, offsetY: y };
  }
  return next;
}

/* ---------- Copy and the viewer's own styles ---------- */

export interface LayerStylePreset { id: string; name: string; effects: LayerEffectsMeta }
export const MAX_LAYER_STYLE_PRESETS = 100;
export const LAYER_STYLE_FILE_EXTENSION = '.lumina-styles.json';
const NAME_MAX = 24;
/** Files with more than this are not styles */
const FILE_MAX = 64 * 1024 * 1024;

const nameFrom = (raw: unknown, fallback: string) => (typeof raw === 'string' ? raw.trim().slice(0, NAME_MAX) : '') || fallback;

function stored<T>(key: string, read: (raw: unknown) => T) {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  return {
    get: (): T => {
      if (value === undefined) {
        let raw: unknown = null;
        try { raw = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* nothing kept */ }
        value = read(raw);
      }
      return value;
    },
    set: (next: T) => {
      value = next;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* kept for this session */ }
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const copiedLayerStyle = stored('lumina_layer_style_clipboard_v1', (raw) => normalizeLayerEffectsMeta(raw));

export const layerStylePresets = stored('lumina_layer_style_presets_v1', (raw): LayerStylePreset[] => (Array.isArray(raw) ? raw : [])
  .slice(0, MAX_LAYER_STYLE_PRESETS).flatMap((entry, i) => {
    const effects = normalizeLayerEffectsMeta(entry?.effects);
    return effects ? [{ id: typeof entry.id === 'string' && entry.id ? entry.id : `style-${i}`, name: nameFrom(entry.name, `${i + 1}`), effects }] : [];
  }));

let made = 0;
const newId = () => `style-${Date.now().toString(36)}-${++made}`;

/** null: there is no room, or no effect is on */
export function saveLayerStyle(name: string, effects: LayerEffectsMeta): LayerStylePreset | null {
  const list = layerStylePresets.get(), kept = savedLayerEffects(effects);
  if (list.length >= MAX_LAYER_STYLE_PRESETS || !kept?.enabled) return null;
  const preset = { id: newId(), name: nameFrom(name, `${list.length + 1}`), effects: kept };
  layerStylePresets.set([...list, preset]);
  return preset;
}
export const deleteLayerStyle = (id: string) => layerStylePresets.set(layerStylePresets.get().filter((preset) => preset.id !== id));

const toBase64 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function layerStylesFile(presets: readonly LayerStylePreset[]): Promise<string> {
  const images: Record<string, string> = {};
  for (const { effects } of presets) {
    const hash = effects.patternOverlay?.image?.hash;
    const bytes = hash && !images[hash] ? await layerAttachments.get(hash) : null;
    if (hash && bytes) images[hash] = toBase64(bytes);
  }
  return JSON.stringify({ type: 'lumina-layer-styles', version: 1, styles: presets.map(({ name, effects }) => ({ name, effects })), images });
}

/** Adds the styles of a file to the viewer's own; returns how many. Throws when the file holds none */
export async function importLayerStyles(file: Blob): Promise<number> {
  if (file.size > FILE_MAX) throw new Error('layer-styles-size');
  const raw = JSON.parse(await file.text()) as { type?: unknown; styles?: unknown; images?: Record<string, unknown> } | null;
  if (raw?.type !== 'lumina-layer-styles' || !Array.isArray(raw.styles)) throw new Error('layer-styles-format');
  const list = layerStylePresets.get();
  const added: LayerStylePreset[] = [];
  for (const entry of raw.styles as Array<{ name?: unknown; effects?: unknown } | null>) {
    if (list.length + added.length >= MAX_LAYER_STYLE_PRESETS) break;
    const effects = normalizeLayerEffectsMeta(entry?.effects);
    if (!effects) continue;
    const hash = effects.patternOverlay?.image?.hash;
    if (hash && !(await layerAttachments.get(hash))) {
      const data = raw.images?.[hash];
      const fits = typeof data === 'string' && await layerAttachments.accept(hash, fromBase64(data)).catch(() => false);
      // Without its picture the style falls back to the built-in pattern
      if (!fits) effects.patternOverlay = { ...effects.patternOverlay!, image: null };
    }
    added.push({ id: newId(), name: nameFrom(entry?.name, `${list.length + added.length + 1}`), effects });
  }
  if (!added.length) throw new Error('layer-styles-empty');
  layerStylePresets.set([...list, ...added]);
  return added.length;
}

/* ---------- Styles to start from ---------- */

export type BuiltInLayerStyle = 'gold' | 'jelly' | 'neon' | 'sticker' | 'pressed' | 'emboss' | 'sunset' | 'fabric';
const style = (parts: Omit<LayerEffectsMeta, 'enabled'>): LayerEffectsMeta => {
  const { border, dropShadow, outerGlow, colorOverlay } = createDefaultLayerEffects();
  return normalizeLayerEffectsMeta({ enabled: true, border, dropShadow, outerGlow, colorOverlay, ...parts })!;
};
const on = <K extends LayerStyleKey>(key: K, patch: Partial<LayerStyleOf<K>>) =>
  ({ [key]: { ...LAYER_STYLE_DEFAULTS[key], enabled: true, ...patch } }) as Pick<LayerEffectsMeta, K>;
const softShadow = { useLight: true, distance: 6, ...(({ x, y }) => ({ offsetX: x, offsetY: y }))(layerShadowOffset(DEFAULT_LAYER_LIGHT_ANGLE, 6)) };

export const BUILT_IN_LAYER_STYLES: ReadonlyArray<{ id: BuiltInLayerStyle; effects: LayerEffectsMeta }> = [
  { id: 'gold', effects: style({ ...on('foil', { relief: 'up' }), ...on('dropShadow', { ...softShadow, opacity: 0.4 }) }) },
  { id: 'jelly', effects: style({
    ...on('bevel', { depth: 1.8, size: 16, soften: 8, highlightOpacity: 0.95, shadowOpacity: 0.35 }), ...on('innerGlow', { color: '#FFFFFF', opacity: 0.45, radius: 14 }),
    ...on('dropShadow', { ...softShadow, opacity: 0.3 }),
  }) },
  { id: 'neon', effects: style({
    ...on('colorOverlay', { color: '#FFF0FF', opacity: 1 }), ...on('innerGlow', { color: '#FF4FD8', opacity: 1, blendMode: 'normal', radius: 6 }),
    ...on('outerGlow', { color: '#FF2BD0', opacity: 0.9, radius: 24, spread: 3 }),
  }) },
  { id: 'sticker', effects: style({ ...on('border', { color: '#FFFFFF', width: 10 }), ...on('dropShadow', { ...softShadow, opacity: 0.35, blur: 8 }) }) },
  { id: 'pressed', effects: style({ ...on('innerShadow', { opacity: 0.75, distance: 5, blur: 8 }), ...on('bevel', { style: 'outer', direction: 'down', size: 3, soften: 1, highlightOpacity: 0.7, shadowOpacity: 0.2 }) }) },
  { id: 'emboss', effects: style(on('bevel', { style: 'emboss', depth: 1.2, size: 10, soften: 3 })) },
  { id: 'sunset', effects: style(on('gradientOverlay', {
    stops: [{ offset: 0, color: '#4C2A85', opacity: 1 }, { offset: 0.5, color: '#F0567A', opacity: 1 }, { offset: 1, color: '#FFC46B', opacity: 1 }],
  })) },
  { id: 'fabric', effects: style({ ...on('patternOverlay', { pattern: 'linen', opacity: 0.6, blendMode: 'multiply' }), ...on('innerShadow', { opacity: 0.35, distance: 2, blur: 6 }) }) },
];

/** Foils to start from; colour, light and relief stay as they are set, except that a foil has its own colour */
export type FoilKind = 'gold' | 'matte' | 'silver' | 'brushed' | 'holoSilver' | 'holoWhite' | 'holoBlack';
export const FOIL_KINDS: ReadonlyArray<{ id: FoilKind; foil: Pick<LayerStyleOf<'foil'>, 'color' | 'metallic' | 'roughness' | 'crinkle' | 'grain' | 'iridescence'> }> = [
  { id: 'gold', foil: { color: '#F5C542', metallic: 0.97, roughness: 0.12, crinkle: 0.3, grain: 0.5, iridescence: 0 } },
  { id: 'matte', foil: { color: '#E0AC3A', metallic: 0.97, roughness: 0.7, crinkle: 0.3, grain: 0.5, iridescence: 0 } },
  { id: 'silver', foil: { color: '#E2E8F0', metallic: 0.98, roughness: 0.08, crinkle: 0.24, grain: 0.3, iridescence: 0 } },
  { id: 'brushed', foil: { color: '#94A3B8', metallic: 0.88, roughness: 0.52, crinkle: 0.35, grain: 0.35, iridescence: 0 } },
  { id: 'holoSilver', foil: { color: '#DFE5EC', metallic: 0.97, roughness: 0.08, crinkle: 0.28, grain: 0.4, iridescence: 1 } },
  { id: 'holoWhite', foil: { color: '#FFFFFF', metallic: 0.35, roughness: 0.14, crinkle: 0.25, grain: 0.35, iridescence: 0.9 } },
  { id: 'holoBlack', foil: { color: '#0A0A0C', metallic: 0.97, roughness: 0.08, crinkle: 0.3, grain: 0.4, iridescence: 1 } },
];

/* ---------- Dragging a gradient on the canvas ---------- */

type Point = { x: number; y: number };
export interface GradientEdit { start: Point; end: Point; move: (start: Point, end: Point) => void; done: () => void }
let gradientEdit: GradientEdit | null = null;
const gradientListeners = new Set<() => void>();
/** The gradient whose ends can be dragged on the canvas while its settings are open */
export const layerGradientEdit = {
  get: () => gradientEdit,
  set: (next: GradientEdit | null) => {
    if (next === gradientEdit) return;
    gradientEdit = next;
    for (const listener of [...gradientListeners]) listener();
  },
  subscribe: (listener: () => void) => {
    gradientListeners.add(listener);
    return () => { gradientListeners.delete(listener); };
  },
};
