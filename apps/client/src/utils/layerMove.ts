import { filterTopLevelSelectedLayers, tidyLayerModels, type LayerModel } from '@atelier/shared';

export interface LayerMove {
  /** The group the layer goes into (null = none) */
  parentId: string | null;
  parentChanges: boolean;
  /** Every layer, bottom first */
  ascendingIds: string[];
  sortOrder: number;
}

/**
 * A layer dropped beside another one or into a group. A group moves with its content; it cannot go
 * inside itself (null). The caller sends the new parent before the order: every group's content is
 * kept right below it.
 */
export function planLayerMove(
  layers: readonly LayerModel[],
  fromId: string,
  toId: string,
  side: 'above' | 'below' | 'inside'
): LayerMove | null {
  const plan = planMove(layers, [fromId], toId, side);
  if (!plan) return null;
  const { parentId, ascendingIds, sortOrder, parentChangedIds } = plan;
  return { parentId, ascendingIds, sortOrder, parentChanges: parentChangedIds.length > 0 };
}

export interface MultiLayerMove extends Omit<LayerMove, 'parentChanges'> {
  movedRootIds: string[];
  parentChangedIds: string[];
}

export function planMultiLayerMove(
  layers: readonly LayerModel[],
  fromIds: readonly string[],
  toId: string,
  side: 'above' | 'below' | 'inside'
): MultiLayerMove | null {
  if (side === 'inside' && !layers.some((l) => l.id === toId && l.layerType === 'group')) return null;
  const roots = filterTopLevelSelectedLayers(layers, fromIds);
  return planMove(layers, roots.map((l) => l.id), toId, side);
}

function planMove(
  layers: readonly LayerModel[], rootIds: string[], toId: string, side: 'above' | 'below' | 'inside'
): MultiLayerMove | null {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const moving = new Set(rootIds);
  const target = byId.get(toId);
  const within = (l: LayerModel, roots: Set<string>) => {
    const seen = new Set<string>();
    for (let at: LayerModel | undefined = l; at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      if (roots.has(at.id)) return true;
      seen.add(at.id);
    }
    return false;
  };
  if (!moving.size || !target || within(target, moving) || rootIds.some((id) => !byId.has(id))) return null;
  const known = (id: string | null | undefined) => (id && byId.has(id) ? id : null);
  const parentId = side === 'inside' ? target.id : known(target.parentId);
  const list = [...tidyLayerModels([...layers]).layers].reverse();
  const block = list.filter((l) => within(l, moving));
  const rest = list.filter((l) => !within(l, moving));
  let at = rest.findIndex((l) => l.id === toId);
  if (side !== 'above') {
    at += 1;
    // Below a group: past everything inside it
    if (side === 'below') {
      const targetRoot = new Set([toId]);
      while (at < rest.length && within(rest[at], targetRoot)) at++;
    }
  }
  rest.splice(at, 0, ...block);
  const movedRootIds = block.filter((l) => moving.has(l.id)).map((l) => l.id).reverse();
  if (!movedRootIds.length) return null;
  return {
    parentId,
    movedRootIds,
    parentChangedIds: movedRootIds.filter((id) => known(byId.get(id)?.parentId) !== parentId),
    ascendingIds: rest.map((l) => l.id).reverse(),
    sortOrder: (rest.length - rest.findIndex((l) => l.id === movedRootIds[0])) * 10,
  };
}
