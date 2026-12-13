import type { LayerModel } from '@atelier/shared';
import { filterFitsLayer, type FilterDef } from './filterRegistry';

/** Text and vector layers are redrawn from their own model, so pixel filters do not target them directly. */
export function isPixelFilterableLayerType(layerType: LayerModel['layerType'] | string | undefined): boolean {
  return layerType === 'raster' || layerType === 'mask';
}

function collectGroupFilterableChildren(
  layers: readonly LayerModel[],
  groupId: string,
  canEdit: (layer: LayerModel) => boolean,
  def?: FilterDef | null,
): LayerModel[] {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const group = byId.get(groupId);
  if (group?.layerType !== 'group') return [];
  const visited = new Set<string>();
  for (let cur: LayerModel | undefined = group; cur; cur = byId.get(cur.parentId ?? '')) {
    if (cur.isLocked || visited.has(cur.id)) return [];
    visited.add(cur.id);
  }

  const children = new Map<string, LayerModel[]>();
  for (const layer of layers) {
    if (!layer.parentId) continue;
    const list = children.get(layer.parentId);
    if (list) list.push(layer);
    else children.set(layer.parentId, [layer]);
  }

  const out: LayerModel[] = [];
  const queue = [...(children.get(groupId) ?? [])];
  for (const layer of queue) {
    if (visited.has(layer.id) || layer.isLocked) continue;
    visited.add(layer.id);
    for (const child of children.get(layer.id) ?? []) queue.push(child);
    if (
      isPixelFilterableLayerType(layer.layerType) &&
      canEdit(layer) &&
      (!def || filterFitsLayer(def, layer.layerType))
    ) {
      out.push(layer);
    }
  }
  return out;
}

/**
 * Resolves the editable target layers for a pixel filter:
 * - When multiple layers are selected in the Layers panel (`selectedLayerIds.size > 1`), collects every
 *   editable raster/mask layer in the selection (expanding selected folders into their editable children),
 *   ordered by `sortOrder` without duplicates.
 * - Otherwise preserves single-layer behavior using `activeLayer`.
 */
export function collectFilterTargetLayers(
  layers: readonly LayerModel[],
  activeLayer: LayerModel | null | undefined,
  selectedLayerIds: ReadonlySet<string> | null | undefined,
  canEdit: (layer: LayerModel) => boolean,
  def?: FilterDef | null,
): LayerModel[] {
  if (selectedLayerIds && selectedLayerIds.size > 1) {
    const out: LayerModel[] = [];
    const seen = new Set<string>();
    const ordered = [...layers].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const layer of ordered) {
      if (!selectedLayerIds.has(layer.id)) continue;
      const found = layer.layerType === 'group'
        ? collectGroupFilterableChildren(layers, layer.id, canEdit, def)
        : (isPixelFilterableLayerType(layer.layerType) &&
            !layer.isLocked &&
            canEdit(layer) &&
            (!def || filterFitsLayer(def, layer.layerType)))
          ? [layer]
          : [];
      for (const item of found) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  }

  if (
    activeLayer &&
    isPixelFilterableLayerType(activeLayer.layerType) &&
    canEdit(activeLayer) &&
    (!def || filterFitsLayer(def, activeLayer.layerType))
  ) {
    return [activeLayer];
  }
  return [];
}
