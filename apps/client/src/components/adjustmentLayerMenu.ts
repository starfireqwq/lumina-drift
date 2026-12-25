import type { AdjustmentKind, LayerType } from '@atelier/shared';
import {
  Blend, ChartColumn, Droplets, Film, Scale, Spline, SunMoon, type LucideIcon,
} from 'lucide-react';

export const ADJUSTMENT_KIND_ICONS = {
  hsl: Droplets,
  levels: ChartColumn,
  curves: Spline,
  color_balance: Scale,
  gradient_map: Blend,
  brightness_contrast: SunMoon,
  lut: Film,
} satisfies Record<AdjustmentKind, LucideIcon>;

export function mergeIncludesAdjustment(top: LayerType, below?: LayerType): boolean {
  return top === 'adjustment' || below === 'adjustment';
}
