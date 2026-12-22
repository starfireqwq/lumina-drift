/** Pattern images of the layer effects: kept as layer attachments, handed to the renderer once read */
import {
  hasLayerPatternImage, LAYER_PATTERN_MAX_SIDE, MAX_ATTACHMENT_BYTES, packPatternImage, provideLayerPatternImage, unpackPatternImage,
  type LayerEffectsMeta, type LayerModel, type LayerPatternImageRef,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';

const loading = new Map<string, Promise<boolean>>();

/** Reads a pattern image, waiting for a painter to send it if needed. false: not here within `ms` */
export async function loadLayerPattern(ref: LayerPatternImageRef, ms = Infinity): Promise<boolean> {
  if (hasLayerPatternImage(ref.hash)) return true;
  const key = `${ref.hash}|${ms}`;
  let job = loading.get(key);
  if (!job) {
    job = layerAttachments.waitFor(ref.hash, ms).then((bytes) => {
      const tile = bytes && unpackPatternImage(ref, bytes);
      if (tile && !hasLayerPatternImage(ref.hash)) provideLayerPatternImage(ref.hash, tile);
      return Boolean(tile);
    }).finally(() => loading.delete(key));
    loading.set(key, job);
  }
  return job;
}

const patternOf = (effects: LayerEffectsMeta | null | undefined): LayerPatternImageRef | null =>
  (effects?.enabled && effects.patternOverlay?.enabled ? effects.patternOverlay.image ?? null : null);

/** Reads the pattern images these layers use; call it before merging or exporting them */
export async function readyLayerPatterns(layers: readonly Pick<LayerModel, 'meta'>[], ms?: number): Promise<void> {
  await Promise.all(layers.map((layer) => patternOf(layer.meta?.effects)).filter((ref) => ref !== null).map((ref) => loadLayerPattern(ref, ms)));
}

/** Stores a picture as a pattern; larger ones are made to fit. null: it cannot be read */
export async function importLayerPattern(file: Blob): Promise<LayerPatternImageRef | null> {
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) return null;
  let scale = Math.min(1, LAYER_PATTERN_MAX_SIDE / Math.max(picture.width, picture.height));
  try {
    for (;;) {
      const width = Math.max(1, Math.round(picture.width * scale)), height = Math.max(1, Math.round(picture.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(picture, 0, 0, width, height);
      const bytes = packPatternImage(ctx.getImageData(0, 0, width, height).data);
      canvas.width = canvas.height = 0;
      if (bytes.length > MAX_ATTACHMENT_BYTES) { scale *= 0.8; continue; }
      const ref = { hash: await layerAttachments.put(bytes), width, height };
      await loadLayerPattern(ref);
      return ref;
    }
  } finally {
    picture.close();
  }
}
