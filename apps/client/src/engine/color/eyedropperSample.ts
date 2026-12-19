import type { LayerModel } from '@atelier/shared';

/** What a canvas eyedropper pick leaves out (吸色時忽略) */
export interface EyedropperSampleOverrides {
  /** Draw every layer and folder as Normal: a 色彩增值 layer gives back the colour painted on it */
  ignoreBlend?: boolean;
  /** Draw every layer and folder at 100% opacity */
  ignoreOpacity?: boolean;
}

/**
 * The layer list as the eyedropper should see it, or null when the overrides change nothing
 * (no option on, or every layer is already Normal / 100%), so the plain composite can be read.
 * Adjustment layers and masks keep their settings: they hold no painted colour of their own.
 */
export function eyedropperSampleLayers<T extends Pick<LayerModel, 'blendMode' | 'opacity' | 'layerType'>>(
  layers: readonly T[], overrides: EyedropperSampleOverrides,
): T[] | null {
  const blend = overrides.ignoreBlend === true;
  const opacity = overrides.ignoreOpacity === true;
  if (!blend && !opacity) return null;
  let changed = false;
  const next = layers.map((layer) => {
    if (layer.layerType === 'adjustment' || layer.layerType === 'mask') return layer;
    const resetBlend = blend && layer.blendMode !== 'normal';
    const resetOpacity = opacity && layer.opacity < 1;
    if (!resetBlend && !resetOpacity) return layer;
    changed = true;
    return {
      ...layer,
      ...(resetBlend ? { blendMode: 'normal' as const } : null),
      ...(resetOpacity ? { opacity: 1 } : null),
    };
  });
  return changed ? next : null;
}
