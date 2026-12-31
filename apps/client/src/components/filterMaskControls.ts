import type { FilterMaskKind } from '@atelier/shared';
import type { Translations } from '../locales';

/** Every filter a mask can carry, in menu order */
export const FILTER_MASK_KINDS: readonly FilterMaskKind[] = [
  'gaussian', 'colorAdjust', 'levels', 'bloom', 'glow', 'chromatic', 'oilPaint', 'heightToNormal', 'grayscale', 'invert', 'propagateColors',
];

export const filterMaskKindLabel = (t: Translations, kind: FilterMaskKind): string =>
  (t.filters.items as Record<string, string>)[kind] ?? kind;

/** What a filter-mask setting is called in the filter windows */
export function filterMaskParamLabel(t: Translations, key: string): string {
  const { params } = t.filters;
  const { toolsM6: m6 } = t;
  const labels: Record<string, string> = {
    lightness: m6.paramLightness,
    inBlack: params.blackPoint,
    inWhite: params.whitePoint,
    gamma: params.midtones,
    outBlack: m6.paramOutBlack,
    outWhite: m6.paramOutWhite,
    intensity: params.amount,
    strength: params.amount,
    invertY: params.normalInvertY,
    warmth: params.bloomWarmth,
    shiftX: params.offsetX,
    shiftY: params.offsetY,
  };
  return labels[key] ?? (params as Record<string, string>)[key] ?? key;
}
