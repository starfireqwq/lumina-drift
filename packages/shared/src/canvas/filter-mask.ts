/**
 * Non-Destructive Per-Layer Filter Mask Model (M6.3)
 *
 * Allows attaching one or more toggleable, re-editable filter masks directly to
 * any raster/group/vector/3D layer, with a grayscale paintable strength mask.
 * What they look like is worked out in filter-mask-render.ts.
 */

import type { FilterValues } from '../filters/filter-runners';

export type FilterMaskKind =
  | 'gaussian'
  | 'colorAdjust'
  | 'levels'
  | 'bloom'
  | 'glow'
  | 'chromatic'
  | 'oilPaint'
  | 'heightToNormal'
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
  'heightToNormal',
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
  /** The painted strength mask (white = 100% apply), kept as a layer attachment: only its hash is here */
  image?: FilterMaskImageRef | null;
  /** The painted mask as a PNG data URL, from files saved before attachments (read, never written) */
  maskDataUrl?: string | null;
}

/** Points at a layer attachment holding one byte per pixel */
export interface FilterMaskImageRef {
  hash: string;
  width: number;
  height: number;
}

/** The longest side a painted mask is stored at */
export const FILTER_MASK_MAX_SIDE = 2048;

export interface FilterMaskParamSpec {
  key: string;
  min: number;
  max: number;
  step?: number;
}

/** The settings of each kind that have a slider, in the order they are shown */
export const FILTER_MASK_PARAMS: Record<FilterMaskKind, readonly FilterMaskParamSpec[]> = {
  gaussian: [{ key: 'radius', min: 1, max: 32 }],
  colorAdjust: [
    { key: 'hue', min: -180, max: 180 },
    { key: 'saturation', min: -100, max: 100 },
    { key: 'lightness', min: -100, max: 100 },
    { key: 'brightness', min: -100, max: 100 },
    { key: 'contrast', min: -100, max: 100 },
  ],
  levels: [
    { key: 'inBlack', min: 0, max: 254 },
    { key: 'inWhite', min: 1, max: 255 },
    { key: 'gamma', min: 0.1, max: 5, step: 0.05 },
    { key: 'outBlack', min: 0, max: 255 },
    { key: 'outWhite', min: 0, max: 255 },
  ],
  bloom: [
    { key: 'threshold', min: 0, max: 250 },
    { key: 'radius', min: 1, max: 32 },
    { key: 'intensity', min: 0, max: 200 },
    { key: 'warmth', min: -100, max: 100 },
  ],
  glow: [
    { key: 'threshold', min: 0, max: 250 },
    { key: 'radius', min: 1, max: 32 },
    { key: 'intensity', min: 0, max: 200 },
  ],
  chromatic: [
    { key: 'shiftX', min: -40, max: 40 },
    { key: 'shiftY', min: -40, max: 40 },
    { key: 'angle', min: -180, max: 180 },
  ],
  oilPaint: [{ key: 'radius', min: 1, max: 8 }, { key: 'levels', min: 4, max: 32 }],
  grayscale: [],
  invert: [],
  heightToNormal: [{ key: 'strength', min: 5, max: 200 }, { key: 'normalSmoothing', min: 0, max: 2 }],
  propagateColors: [{ key: 'radius', min: 1, max: 32 }, { key: 'alphaThreshold', min: 1, max: 254 }],
};

/** A numeric setting of a mask, or its kind's default when missing */
export function filterMaskParam(mask: Pick<LayerFilterMask, 'kind' | 'params'>, key: string): number {
  const value = mask.params?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const fallback = defaultFilterMaskParams(mask.kind)[key];
  return typeof fallback === 'number' ? fallback : 0;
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
    case 'heightToNormal':
      return { strength: 60, normalSmoothing: 0, fromAlpha: false, reverseHeight: false, invertY: false };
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

function normalizeImageRef(raw: unknown): FilterMaskImageRef | null {
  const ref = raw as Partial<FilterMaskImageRef> | null | undefined;
  if (!ref || typeof ref.hash !== 'string' || !/^[0-9a-f]{64}$/.test(ref.hash)) return null;
  const side = (v: unknown) => (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= FILTER_MASK_MAX_SIDE ? Number(v) : 0);
  const width = side(ref.width), height = side(ref.height);
  return width && height ? { hash: ref.hash, width, height } : null;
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
      image: normalizeImageRef(obj.image),
      ...(typeof obj.maskDataUrl === 'string' ? { maskDataUrl: obj.maskDataUrl } : {}),
    });
  }
  return out;
}
