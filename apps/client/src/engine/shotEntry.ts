import type { LayerModel } from '@atelier/shared';
import { celEntriesOf, isAnimationFolder } from './AnimationEngine';

/**
 * The layer to draw on when a shot (or page) is opened: the topmost one that takes strokes. In a track that is
 * the first cel, the one its first frame shows. Null = the folder holds no such layer.
 */
export function layerToPaintIn(layers: readonly LayerModel[], folderId: string): string | null {
  const into = (id: string, depth: number): string | null => {
    if (depth > 64) return null;
    const folder = layers.find((l) => l.id === id);
    const kids = folder && isAnimationFolder(folder)
      ? celEntriesOf(layers as LayerModel[], id).flatMap((entry) => layers.filter((l) => l.id === (entry.ref ?? entry.id)))
      : layers.filter((l) => l.parentId === id).sort((a, b) => b.sortOrder - a.sortOrder);
    for (const kid of kids) {
      if (kid.layerType === 'raster' || kid.layerType === 'vector') return kid.id;
      const found = kid.layerType === 'group' ? into(kid.id, depth + 1) : null;
      if (found) return found;
    }
    return null;
  };
  // A shot with only a 3D scene or a filter: that one, as before
  return into(folderId, 0)
    ?? layers.filter((l) => l.parentId === folderId && l.layerType !== 'mask').sort((a, b) => b.sortOrder - a.sortOrder)[0]?.id ?? null;
}
