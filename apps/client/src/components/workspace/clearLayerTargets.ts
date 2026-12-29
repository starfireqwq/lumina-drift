import type { LayerModel } from '@atelier/shared';

export type AnimationFolderClearScope = 'current-frame' | 'all-frames';

export interface ClearLayerResolution {
  targets: LayerModel[];
  animationFolders: LayerModel[];
  skippedCount: number;
}

interface ClearLayerInput {
  layers: readonly LayerModel[];
  activeLayer?: LayerModel | null;
  selectedLayerIds: ReadonlySet<string>;
  canEditPixels: (layer: LayerModel) => boolean;
  animationScope?: AnimationFolderClearScope | 'ask';
  currentFrame?: number;
  resolveCurrentCelLayer?: (folder: LayerModel, frame: number) => LayerModel | null | undefined;
}

export function resolveClearLayerTargets(input: ClearLayerInput): ClearLayerResolution {
  const { layers, activeLayer, selectedLayerIds, animationScope } = input;
  const result: ClearLayerResolution = { targets: [], animationFolders: [], skippedCount: 0 };
  const byId = new Map(layers.map(l => [l.id, l]));
  const children = new Map<string, LayerModel[]>();
  for (const layer of layers) {
    if (!layer.parentId) continue;
    const list = children.get(layer.parentId) ?? [];
    list.push(layer);
    children.set(layer.parentId, list);
  }

  const seen = new Set<string>();
  function visit(layer: LayerModel) {
    if (seen.has(layer.id)) return;
    seen.add(layer.id);
    if (layer.isLocked || (layer.meta?.live && !layer.meta.live.detached) || layer.meta?.scene3d || layer.meta?.text) {
      result.skippedCount++;
      return;
    }
    if (layer.layerType === 'group') {
      if (layer.meta?.animation && animationScope !== 'all-frames') {
        if (animationScope !== 'current-frame') result.animationFolders.push(layer);
        else {
          const cel = input.resolveCurrentCelLayer?.(layer, input.currentFrame ?? 0);
          const current = cel && byId.get(cel.id);
          if (current?.parentId === layer.id) visit(current);
        }
        return;
      }
      for (const child of children.get(layer.id) ?? []) {
        if (child.layerType !== 'mask') visit(child);
      }
    } else if ((layer.layerType === 'raster' || layer.layerType === 'vector') && input.canEditPixels(layer)) {
      result.targets.push(layer);
    } else result.skippedCount++;
  }

  // A selected ancestor owns the scope, even if an off-frame child comes first.
  const roots = selectedLayerIds.size ? layers.filter(l => selectedLayerIds.has(l.id)) : activeLayer ? [activeLayer] : [];
  for (const root of roots) {
    const path = new Set([root.id]);
    let parent = root.parentId ? byId.get(root.parentId) : undefined;
    let blocked = false;
    while (parent) {
      if (path.has(parent.id) || selectedLayerIds.has(parent.id)) { blocked = true; break; }
      if (parent.isLocked) { result.skippedCount++; blocked = true; break; }
      path.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    if (!blocked) visit(root);
  }
  return result;
}
