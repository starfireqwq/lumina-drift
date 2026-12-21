import type { LayerModel } from '@atelier/shared';
import type { LayerHierarchy } from '../layerHierarchy';

interface VisibleCompositeLayer {
  model: LayerModel;
  display: {
    zIndex: number;
    alpha: number;
    x: number;
    y: number;
    scale: { x: number; y: number };
    rotation: number;
    skew: { x: number; y: number };
  };
  version: number;
  shown: boolean;
  maskFilters?: ReadonlyMap<string, unknown>;
  hasAnimatedTransform: boolean;
  onionFilter?: { uid: number } | null;
  adjust: { paramsKey: string } | null;
  layerColorKey?: string;
  layerEffectsKey?: string;
  effectsOpacity?: { alpha: number } | null;
  filterMaskKey?: string;
}

interface IsolatedGroup {
  container: { zIndex: number; visible: boolean };
  opacity: { alpha: number };
  blend?: { mode: string };
  effectsKey?: string;
  filterMaskKey?: string;
  masks: ReadonlyMap<string, unknown>;
}

/** Lightweight fingerprint of all visible layers' pixel versions & display props, for filter source caching */
export function getVisibleCompositeVersion(
  prefix: string,
  layers: Iterable<VisibleCompositeLayer>,
  isolatedGroups: ReadonlyMap<string, IsolatedGroup>,
  layersById: ReadonlyMap<string, LayerModel>,
): string {
  let acc = prefix;
  for (const item of layers) {
    const { model, display } = item;
    if (!item.shown && model.layerType !== 'mask') continue;
    acc += `|${model.id}:${item.version}:${model.parentId}:${model.sortOrder}:${display.zIndex}:${display.alpha * (item.effectsOpacity?.alpha ?? 1)}:`;
    acc += `${model.blendMode}:${model.clipToBelow}:${item.shown}:${model.isVisible}:${model.meta?.maskInverted}`;
    if (item.maskFilters) acc += `:${[...item.maskFilters.keys()].join(',')}`;
    if (item.hasAnimatedTransform) {
      acc += `:${display.x},${display.y},${display.scale.x},${display.scale.y},${display.rotation},${display.skew.x},${display.skew.y}`;
    }
    if (model.screentoneEnabled) {
      acc += `:tone=${model.screentoneLpi},${model.screentoneAngle},${model.screentoneDotScale}`;
    }
    if (item.onionFilter) acc += `:onion=${item.onionFilter.uid}`;
    if (item.adjust) acc += `:${item.adjust.paramsKey}`;
    if (item.layerColorKey) acc += `:${item.layerColorKey}`;
    if (item.layerEffectsKey) acc += `:fx=${item.layerEffectsKey}`;
    if (item.filterMaskKey) acc += `:fm=${item.filterMaskKey}`;
  }
  for (const [gid, entry] of isolatedGroups) {
    const model = layersById.get(gid);
    acc += `|gfx:${gid}:${model?.parentId}:${model?.clipToBelow}:${entry.container.zIndex}:`;
    acc += `${entry.container.visible}:${entry.opacity.alpha}:${entry.blend?.mode}:${entry.effectsKey}:${entry.filterMaskKey ?? ''}:`;
    if (model?.screentoneEnabled) {
      acc += `tone=${model.screentoneLpi},${model.screentoneAngle},${model.screentoneDotScale}:`;
    }
    acc += `${[...entry.masks.keys()].join(',')}`;
  }
  return acc;
}

export function isGroup(layersById: ReadonlyMap<string, Pick<LayerModel, 'layerType'>>, layerId: string): boolean {
  return layersById.get(layerId)?.layerType === 'group';
}

export function isGroupEmpty(
  visibleLayers: readonly Pick<LayerModel, 'id'>[],
  occupiedTiles: (layerId: string) => readonly unknown[] | null,
): boolean {
  return visibleLayers.every(({ id }) => occupiedTiles(id)?.length === 0);
}

export function groupDependencies(
  group: LayerModel,
  hierarchy: Pick<LayerHierarchy, 'ancestors' | 'byId' | 'clipBase' | 'descendants'>,
  activeMasks: ReadonlyMap<string, LayerModel>,
): ReadonlySet<string> {
  const ids = new Set([group.id, ...[...hierarchy.ancestors(group)].map((parent) => parent.id)]);
  const include = (layer: LayerModel) => {
    ids.add(layer.id);
    const base = hierarchy.clipBase(layer);
    if (!base) return;
    ids.add(base.id);
    if (base.layerType === 'group') {
      for (const child of hierarchy.descendants(base.id)) ids.add(child.id);
    }
  };
  for (const id of [...ids]) include(hierarchy.byId.get(id)!);
  for (const child of hierarchy.descendants(group.id)) include(child);
  for (const id of [...ids]) {
    const mask = activeMasks.get(id);
    if (mask) ids.add(mask.id);
  }
  return ids;
}

export function getGroupCompositeVersion(
  groupId: string,
  stackFilterRevision: number,
  ids: ReadonlySet<string>,
  layersById: ReadonlyMap<string, { version: number; stackRevision: number }>,
  includeResidency: boolean,
): string {
  let version = `${groupId}:${stackFilterRevision}`;
  for (const id of ids) {
    const item = layersById.get(id);
    if (!item) continue;
    version += `|${id}:${item.version}`;
    if (includeResidency) version += `:${item.stackRevision}`;
  }
  return version;
}
