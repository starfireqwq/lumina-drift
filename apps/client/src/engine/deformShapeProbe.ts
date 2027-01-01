import { computeBoundsSignatureFromAlpha } from '@atelier/shared';
import type { CroppedLayerPixels, LayerManager } from './LayerManager';

/** Preserve canvas-space bounds and occupancy without padding a small drawing to the full canvas. */
export function croppedSignature(crop: CroppedLayerPixels | null, width: number, height: number) {
  const empty = () => ({
    bounds: { minX: 0, minY: 0, width, height }, occupiedRatio: 0, alphaHash: '0000000000000000',
  });
  if (!crop) return empty();
  const x = Math.max(0, crop.left), y = Math.max(0, crop.top);
  const w = Math.min(width, crop.right) - x, h = Math.min(height, crop.bottom) - y;
  if (w <= 0 || h <= 0) return empty();
  let pixels = crop.data;
  if (w !== crop.width || h !== crop.height) {
    pixels = new Uint8ClampedArray(w*h*4);
    for (let row = 0; row < h; row++) {
      const start = ((row + y - crop.top) * crop.width + x - crop.left) * 4;
      pixels.set(crop.data.subarray(start, start + w*4), row*w*4);
    }
  }
  const sig = computeBoundsSignatureFromAlpha(pixels, w, h);
  if (!sig.occupiedRatio) return empty();
  sig.bounds.minX += x;
  sig.bounds.minY += y;
  sig.occupiedRatio = Math.round(sig.occupiedRatio * w * h) / (width * height);
  return sig;
}

type Reader = Pick<LayerManager, 'getLayerVersion' | 'readLayerCroppedPixelsAsync' | 'getLayerItem'>;

// Background checks only. Explicit saves and bakes must keep their own error handling.
export async function probeDeformShape(lm: Reader, id: string, width: number, height: number, current: () => boolean) {
  const item = lm.getLayerItem(id);
  if (!item) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!current() || lm.getLayerItem(id) !== item) return null;
    const version = lm.getLayerVersion(id);
    try {
      const crop = await lm.readLayerCroppedPixelsAsync(id);
      if (!current() || lm.getLayerItem(id) !== item) return null;
      if (version === lm.getLayerVersion(id)) return croppedSignature(crop, width, height);
    } catch (error) {
      if (!current() || lm.getLayerItem(id) !== item) return null;
      if (version === lm.getLayerVersion(id)) throw error;
    }
  }
  return null;
}
