import { filterTopLevelSelectedLayers, normalizeLiveLayerMeta, tidyLayerModels, type LayerModel } from '@atelier/shared';
import { LayerHierarchy } from '../../engine/layerHierarchy';

export type LayerMergeBlocker = 'empty' | 'owner' | 'locked' | 'mask' | 'adjustment' | 'textVector' | 'video' | 'appearance';
export const layerMergeBlockerKeys = {
  empty: 'mergeBlockNoBelow',
  owner: 'mergeBlockOtherOwner',
  locked: 'layerLocked',
  mask: 'mergeBlockMask',
  adjustment: 'mergeBlockAdjustment',
  textVector: 'mergeBlockRasterize',
  video: 'mergeBlockVideo',
  appearance: 'mergeBlockAppearance',
} as const satisfies Record<LayerMergeBlocker, string>;

/** A whole video as one layer: merging would leave a single picture of it */
export const isVideoLayer = (layer: LayerModel): boolean => {
  const live = normalizeLiveLayerMeta(layer.meta?.live);
  return live?.kind === 'file' && Boolean(live.params.video) && !live.detached;
};

export type LayerMergePlan =
  | { kind: 'blocked'; reason: LayerMergeBlocker }
  | { kind: 'down'; target: LayerModel }
  | {
      kind: 'flatten';
      target: LayerModel;
      sources: LayerModel[];
      groupIds: string[];
      removedIds: ReadonlySet<string>;
      parentId: string | null;
      anchorId: string;
      normalRun: boolean;
    };

export function planLayerMerge(
  layers: readonly LayerModel[],
  ids: Iterable<string>,
  canManage: (layer: LayerModel) => boolean,
  canRasterize: (layer: LayerModel) => boolean = () => false,
  folderCel = false,
): LayerMergePlan {
  const selected = new Set(ids);
  if (selected.size === 0) return { kind: 'blocked', reason: 'empty' };
  if (selected.size === 1) {
    const target = layers.find(({ id }) => selected.has(id));
    if (!target) return { kind: 'blocked', reason: 'empty' };
    if (target.layerType === 'mask') return { kind: 'blocked', reason: 'mask' };
    if (target.layerType === 'adjustment') return { kind: 'blocked', reason: 'adjustment' };
    if (isVideoLayer(target)) return { kind: 'blocked', reason: 'video' };
    if (target.layerType !== 'group') return { kind: 'down', target };
  }
  const ordered = tidyLayerModels(layers).layers;
  const hierarchy = new LayerHierarchy(ordered);
  if (ordered.some((layer) => selected.has(layer.id) && layer.layerType === 'mask' &&
    ![...hierarchy.ancestors(layer)].some(({ id }) => selected.has(id)))) {
    return { kind: 'blocked', reason: 'mask' };
  }
  const roots = filterTopLevelSelectedLayers(ordered, selected);
  const target = roots[roots.length - 1];
  if (!target) return { kind: 'blocked', reason: 'empty' };
  if (target.layerType === 'adjustment' && roots.length === 1) return { kind: 'blocked', reason: 'adjustment' };
  if (roots.length === 1 && target.layerType !== 'group') return { kind: 'down', target: layers.find(({ id }) => id === target.id)! };

  const members = roots.flatMap((layer) => [layer, ...hierarchy.descendants(layer.id)]);
  const removedIds = new Set(members.map(({ id }) => id));
  const masks = ordered.filter((layer) => layer.layerType === 'mask' && layer.parentId && removedIds.has(layer.parentId));
  if ([...members, ...masks].some((layer) => !canManage(layer))) return { kind: 'blocked', reason: 'owner' };
  if (members.some((layer) => layer.isLocked)) return { kind: 'blocked', reason: 'locked' };
  if (members.some((layer) => layer.layerType === 'adjustment')) return { kind: 'blocked', reason: 'adjustment' };
  if (members.some((layer) => (layer.layerType === 'text' || layer.layerType === 'vector') && !canRasterize(layer))) {
    return { kind: 'blocked', reason: 'textVector' };
  }
  if (members.some(isVideoLayer)) return { kind: 'blocked', reason: 'video' };
  const celRoot = folderCel && roots.length === 1 && target.layerType === 'group' &&
    target.meta?.cel?.ref === undefined && layers.some(l => l.id === target.parentId && l.meta?.animation) ? target.id : null;
  if (members.some((layer) => layer.meta?.animation || (layer.meta?.cel && layer.id !== celRoot) || layer.meta?.audio || layer.meta?.camera || layer.meta?.keyframes?.length)) {
    return { kind: 'blocked', reason: 'appearance' };
  }
  for (const mask of masks) removedIds.add(mask.id);

  const otherAncestors = roots.slice(0, -1).map((root) => new Set([...hierarchy.ancestors(root)].map(({ id }) => id)));
  const parentId = [...hierarchy.ancestors(target)].find((layer) => otherAncestors.every((chain) => chain.has(layer.id)))?.id ?? null;
  // Put the result above the highest selected branch, at the original slot after deletion.
  // Capturing through that point includes the real backdrop for blend modes and intervening layers.
  let anchor = target;
  for (const parent of hierarchy.ancestors(target)) {
    if (parent.id === parentId) break;
    anchor = parent;
  }
  const anchorIndex = ordered.findIndex(({ id }) => id === anchor.id);
  const firstIndex = ordered.findIndex(({ id }) => removedIds.has(id));
  const normalRun = roots.every((layer) => layer.parentId === parentId)
    && ordered.slice(firstIndex, anchorIndex + 1).every((layer) => removedIds.has(layer.id))
    && members.every((layer) => layer.blendMode === 'normal');

  // A surviving clip or scoped adjustment must keep its original input. Check the replacement
  // tree as clipping can change even when neither the old base nor the clipped layer is selected.
  let resultId = '@layer-merge';
  while (hierarchy.byId.has(resultId)) resultId += '-';
  const surviving = ordered.flatMap((layer, index) => {
    const keep = removedIds.has(layer.id) ? [] : [layer];
    return index === anchorIndex
      ? [...keep, { ...target, id: resultId, sortOrder: anchor.sortOrder + 0.5, parentId, layerType: 'raster' as const, clipToBelow: false }]
      : keep;
  });
  const replacement = new LayerHierarchy(surviving);
  for (const layer of surviving) {
    if (!hierarchy.byId.has(layer.id)) continue;
    const base = hierarchy.clipBase(layer);
    if (base?.id !== replacement.clipBase(layer)?.id ||
        (base?.layerType === 'group' && members.some((member) => [...hierarchy.ancestors(member)].some(({ id }) => id === base.id)))) {
      return { kind: 'blocked', reason: 'appearance' };
    }
    if (layer.layerType === 'adjustment' && hierarchy.visible(layer)) {
      const scope = hierarchy.adjustmentScope(layer);
      if (scope.kind === 'root' ? layer.sortOrder > ordered[firstIndex].sortOrder && layer.sortOrder < anchor.sortOrder
        : scope.kind !== 'none' && scope.memberIds.some((id) => removedIds.has(id)) || replacement.adjustmentScope(layer).kind !== scope.kind) {
        return { kind: 'blocked', reason: 'appearance' };
      }
    }
  }
  return {
    kind: 'flatten', target, sources: roots.slice(0, -1),
    groupIds: members.filter((layer) => layer.layerType === 'group').map(({ id }) => id),
    removedIds, parentId, anchorId: anchor.id, normalRun,
  };
}

/** Recover one premultiplied source-over raster from the desired pixels and the remaining backdrop. */
export function solveLayerMergePixels(
  desired: Uint8Array, backdrop: Uint8Array, opacity: number, preferred?: Uint8Array,
): Uint8Array | null {
  if (desired.length !== backdrop.length || desired.length % 4 !== 0) return null;
  const pixels = new Uint8Array(desired.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const baseAlpha = backdrop[i + 3];
    const outAlpha = desired[i + 3];
    if (preferred?.length === pixels.length && opacity > 0) {
      const alpha = Math.min(255, Math.round(preferred[i + 3] / opacity));
      const remaining = 1 - alpha * opacity / 255;
      if (Math.abs(alpha * opacity + baseAlpha * remaining - outAlpha) <= 1.01) {
        let matches = true;
        for (let c = i; c < i + 3; c++) {
          const value = Math.min(alpha, Math.round(preferred[c] / opacity));
          pixels[c] = value;
          if (Math.abs(value * opacity + backdrop[c] * remaining - desired[c]) > 1.01) matches = false;
        }
        if (matches) {
          pixels[i + 3] = alpha;
          continue;
        }
        pixels.fill(0, i, i + 3);
      }
    }
    if (desired[i] === backdrop[i] && desired[i + 1] === backdrop[i + 1] &&
        desired[i + 2] === backdrop[i + 2] && outAlpha === baseAlpha) continue;
    if (opacity <= 0) return null;
    let minAlpha = 0;
    for (let c = i; c < i + 3; c++) {
      const base = backdrop[c];
      const delta = desired[c] - base;
      if (delta > 0) minAlpha = Math.max(minAlpha, delta / (255 - base));
      if (delta < 0) minAlpha = Math.max(minAlpha, -delta / base);
    }
    const alpha = baseAlpha === 255 ? Math.max(minAlpha, (preferred?.[i + 3] ?? 0) / 255)
      : Math.max(minAlpha, (outAlpha - baseAlpha) / (255 - baseAlpha));
    const rawAlpha = Math.min(255, Math.max(0, Math.round(alpha * 255 / opacity)));
    const remaining = 1 - rawAlpha * opacity / 255;
    if (Math.abs(rawAlpha * opacity + baseAlpha * remaining - outAlpha) > 1.01) return null;
    pixels[i + 3] = rawAlpha;
    for (let c = i; c < i + 3; c++) {
      const raw = Math.min(rawAlpha, Math.max(0, Math.round((desired[c] - backdrop[c] * remaining) / opacity)));
      if (Math.abs(raw * opacity + backdrop[c] * remaining - desired[c]) > 1.01) return null;
      pixels[c] = raw;
    }
  }
  return pixels;
}
