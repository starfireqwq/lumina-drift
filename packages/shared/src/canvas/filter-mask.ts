/**
 * Non-Destructive Per-Layer Filter Mask Model & Pixel Compositor (M6.3)
 *
 * Allows attaching one or more toggleable, re-editable filter masks directly to
 * any raster/group/vector/3D layer, with a grayscale paintable strength mask.
 */

import { PIXEL_FILTER_RUNNERS, type FilterValues } from '../filters/filter-runners';

export type FilterMaskKind =
  | 'gaussian'
  | 'colorAdjust'
  | 'levels'
  | 'bloom'
  | 'glow'
  | 'chromatic'
  | 'oilPaint'
  | 'grayscale'
  | 'invert'
  | 'propagateColors';

export const VALID_FILTER_MASK_KINDS: readonly FilterMaskKind[] = [
  'gaussian',
  'colorAdjust',
  'levels',
  'bloom',
  'glow',
  'chromatic',
  'oilPaint',
  'grayscale',
  'invert',
  'propagateColors',
] as const;

export interface LayerFilterMask {
  id: string;
  kind: FilterMaskKind;
  enabled: boolean;
  /** Blend opacity of the filter mask 0..1 */
  opacity: number;
  /** Invert the grayscale paint mask (black applies, white protects) */
  inverted: boolean;
  params: FilterValues;
  /** Optional PNG data URL storing the paintable grayscale strength mask (white = 100% apply) */
  maskDataUrl?: string | null;
}

export function defaultFilterMaskParams(kind: FilterMaskKind): FilterValues {
  switch (kind) {
    case 'gaussian':
      return { radius: 6 };
    case 'colorAdjust':
      return { hue: 0, saturation: 18, lightness: 6, brightness: 0, contrast: 12 };
    case 'levels':
      return { inBlack: 10, inWhite: 245, gamma: 1.0, outBlack: 0, outWhite: 255 };
    case 'bloom':
      return { threshold: 170, radius: 10, intensity: 75, warmth: 15 };
    case 'glow':
      return { threshold: 180, radius: 10, intensity: 65 };
    case 'chromatic':
      return { shiftX: 5, shiftY: 0, angle: 0 };
    case 'oilPaint':
      return { radius: 3, levels: 14 };
    case 'propagateColors':
      return { radius: 4, preserveAlpha: false, alphaThreshold: 12 };
    case 'grayscale':
    case 'invert':
    default:
      return {};
  }
}

export function normalizeLayerFilterMasks(raw: unknown): LayerFilterMask[] {
  if (!Array.isArray(raw)) return [];
  const out: LayerFilterMask[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<LayerFilterMask>;
    const kind: FilterMaskKind =
      typeof obj.kind === 'string' && (VALID_FILTER_MASK_KINDS as readonly string[]).includes(obj.kind)
        ? (obj.kind as FilterMaskKind)
        : 'gaussian';
    out.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `fmask_${out.length + 1}`,
      kind,
      enabled: obj.enabled !== false,
      opacity: Number.isFinite(obj.opacity) ? Math.max(0, Math.min(1, Number(obj.opacity))) : 1,
      inverted: Boolean(obj.inverted),
      params: obj.params && typeof obj.params === 'object' ? { ...defaultFilterMaskParams(kind), ...obj.params } : defaultFilterMaskParams(kind),
      maskDataUrl: typeof obj.maskDataUrl === 'string' ? obj.maskDataUrl : null,
    });
  }
  return out;
}

/**
 * Applies an ordered stack of non-destructive filter masks onto a straight RGBA pixel buffer.
 * `maskBuffers` optionally maps mask.id -> single-byte-per-pixel Uint8Array (0..255).
 * When a mask has no entry in `maskBuffers`, it applies uniformly across the whole layer (255).
 */
export function applyLayerFilterMasksToRgba(
  sourceRgba: Uint8Array,
  width: number,
  height: number,
  masks: readonly LayerFilterMask[],
  maskBuffers?: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  let current = new Uint8Array(sourceRgba);
  const total = width * height;
  if (total === 0 || !masks.length) return current;

  for (const mask of masks) {
    if (!mask.enabled || mask.opacity <= 0.001) continue;
    const runner = PIXEL_FILTER_RUNNERS[mask.kind];
    if (!runner) continue;
    const filtered = runner.run({ pixels: new Uint8Array(current), width, height }, mask.params);
    if (!filtered || filtered.length !== current.length) continue;

    const localMask = maskBuffers?.get(mask.id);
    const hasLocal = Boolean(localMask && localMask.length >= total);
    const next = new Uint8Array(current.length);
    const op = mask.opacity;
    const inv = mask.inverted;

    for (let i = 0; i < total; i++) {
      const mRaw = hasLocal ? localMask![i] / 255 : 1;
      const mVal = inv ? 1 - mRaw : mRaw;
      const weight = Math.max(0, Math.min(1, mVal * op));
      const p = i * 4;
      if (weight <= 0.0005) {
        next[p] = current[p];
        next[p + 1] = current[p + 1];
        next[p + 2] = current[p + 2];
        next[p + 3] = current[p + 3];
      } else if (weight >= 0.9995) {
        next[p] = filtered[p];
        next[p + 1] = filtered[p + 1];
        next[p + 2] = filtered[p + 2];
        next[p + 3] = filtered[p + 3];
      } else {
        const keep = 1 - weight;
        next[p] = Math.round(current[p] * keep + filtered[p] * weight);
        next[p + 1] = Math.round(current[p + 1] * keep + filtered[p + 1] * weight);
        next[p + 2] = Math.round(current[p + 2] * keep + filtered[p + 2] * weight);
        next[p + 3] = Math.round(current[p + 3] * keep + filtered[p + 3] * weight);
      }
    }
    current = next;
  }
  return current;
}
