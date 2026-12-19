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

/** Premultiplied RGBA blocks of the same size drawn bottom to top with "over" (layers' own pixels) */
export function compositeOver(parts: readonly Uint8Array[]): Uint8Array | undefined {
  const [first] = parts;
  if (!first) return undefined;
  const out = first.slice();
  for (let layer = 1; layer < parts.length; layer++) {
    const src = parts[layer];
    if (src.length !== out.length) continue;
    for (let i = 0; i < out.length; i += 4) {
      const a = src[i + 3];
      if (!a) continue;
      const keep = 1 - a / 255;
      out[i] = Math.round(src[i] + out[i] * keep);
      out[i + 1] = Math.round(src[i + 1] + out[i + 1] * keep);
      out[i + 2] = Math.round(src[i + 2] + out[i + 2] * keep);
      out[i + 3] = Math.round(a + out[i + 3] * keep);
    }
  }
  return out;
}

/** The layer list key the paint bucket and layers panel keep the marked reference layers under */
export const referenceLayersKey = (canvasId: string) => `atelier_reference_layers:${canvasId}`;

/** Marked reference layer ids of a canvas, as saved on this device */
export function loadReferenceLayerIds(canvasId: string): string[] {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(referenceLayersKey(canvasId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
