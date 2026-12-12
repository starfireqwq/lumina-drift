import { useSyncExternalStore } from 'react';
import { GAP_CLOSING_MAX_PX } from '../../engine/gapClosingFill';

/**
 * v1.6.0 round 3 — ColorDrop settings (Settings → Input): how far line gaps are closed, which layers
 * the fill looks at, and the jelly drop / spreading fill animations.
 */
export type ColorDropReference = 'auto' | 'all' | 'bucket';

export interface ColorDropSettings {
  /** Close gaps in the line art up to 2 × this many px (0 = off) */
  gapClosing: number;
  /** Grow the fill this many px under the line art, like the smart fill (0 = off) */
  expand: number;
  /** auto: the reference layer if there is one, else every visible layer; all: always every visible layer;
   *  bucket: whatever the paint bucket uses */
  reference: ColorDropReference;
  /** The drop squashes and stretches with the drag's speed and direction */
  jelly: boolean;
  /** The fill spreads out from the drop point inside its area (also shown while it is worked out) */
  spread: boolean;
}

/** Same range as the paint bucket's expand */
export const COLOR_DROP_EXPAND_MAX = 10;

export const COLOR_DROP_SETTINGS_KEY = 'atelier_colordrop_settings';
export const DEFAULT_COLOR_DROP_SETTINGS: ColorDropSettings = Object.freeze({
  gapClosing: 4, expand: 2, reference: 'auto', jelly: true, spread: true,
}) as ColorDropSettings;

export function normalizeColorDropSettings(raw: unknown): ColorDropSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof ColorDropSettings, unknown>>;
  const gap = Number(r.gapClosing);
  const expand = Number(r.expand);
  return {
    gapClosing: r.gapClosing !== undefined && Number.isFinite(gap) ? Math.max(0, Math.min(GAP_CLOSING_MAX_PX, Math.round(gap))) : DEFAULT_COLOR_DROP_SETTINGS.gapClosing,
    expand: r.expand !== undefined && Number.isFinite(expand) ? Math.max(0, Math.min(COLOR_DROP_EXPAND_MAX, Math.round(expand))) : DEFAULT_COLOR_DROP_SETTINGS.expand,
    reference: r.reference === 'all' || r.reference === 'bucket' || r.reference === 'auto' ? r.reference : DEFAULT_COLOR_DROP_SETTINGS.reference,
    jelly: typeof r.jelly === 'boolean' ? r.jelly : DEFAULT_COLOR_DROP_SETTINGS.jelly,
    spread: typeof r.spread === 'boolean' ? r.spread : DEFAULT_COLOR_DROP_SETTINGS.spread,
  };
}

let current: ColorDropSettings | null = null;
const listeners = new Set<() => void>();

export function getColorDropSettings(): ColorDropSettings {
  if (current) return current;
  try {
    current = normalizeColorDropSettings(JSON.parse(localStorage.getItem(COLOR_DROP_SETTINGS_KEY) || '{}'));
  } catch {
    current = { ...DEFAULT_COLOR_DROP_SETTINGS };
  }
  return current;
}

export function updateColorDropSettings(patch: Partial<ColorDropSettings>): ColorDropSettings {
  current = normalizeColorDropSettings({ ...getColorDropSettings(), ...patch });
  try {
    localStorage.setItem(COLOR_DROP_SETTINGS_KEY, JSON.stringify(current));
  } catch {
    // storage full: the setting still applies until the app closes
  }
  listeners.forEach((l) => l());
  return current;
}

export const resetColorDropSettings = () => updateColorDropSettings({ ...DEFAULT_COLOR_DROP_SETTINGS });

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export const useColorDropSettings = () => useSyncExternalStore(subscribe, getColorDropSettings, getColorDropSettings);

/** Names that mark a layer as line art when no reference layer was chosen */
const LINE_ART_NAME = /線稿|线稿|線画|ペン入れ|主線|line\s*-?\s*art|\blines?\b|\binks?\b|\binking\b/i;

export interface ReferenceCandidate {
  id: string;
  name: string;
  isVisible: boolean;
  layerType?: string;
}

/**
 * Which layer a ColorDrop fill looks at: the layer marked as reference, else a visible layer named like
 * line art, else null (= every visible layer). The layer being filled is never its own reference.
 */
export function pickColorDropReference(
  layers: readonly ReferenceCandidate[],
  markedReferenceId: string | null | undefined,
  targetLayerId: string,
): string | null {
  if (markedReferenceId && markedReferenceId !== targetLayerId && layers.some((l) => l.id === markedReferenceId)) return markedReferenceId;
  const named = layers.find((l) => l.id !== targetLayerId && l.isVisible && (l.layerType ?? 'raster') === 'raster' && LINE_ART_NAME.test(l.name));
  return named?.id ?? null;
}
