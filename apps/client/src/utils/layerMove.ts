import { tidyLayerModels, type LayerModel } from '@atelier/shared';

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
  const byId = new Map(layers.map((l) => [l.id, l]));
  const moving = byId.get(fromId);
  const target = byId.get(toId);
  const within = (l: LayerModel, rootId: string) => {
    const seen = new Set<string>();
    for (let at: LayerModel | undefined = l; at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      if (at.id === rootId) return true;
      seen.add(at.id);
    }
    return false;
  };
  if (!moving || !target || within(target, fromId)) return null;
  const known = (id: string | null | undefined) => (id && byId.has(id) ? id : null);
  const parentId = side === 'inside' ? target.id : known(target.parentId);
  const list = [...tidyLayerModels([...layers]).layers].reverse();
  const block = list.filter((l) => within(l, fromId));
  const rest = list.filter((l) => !within(l, fromId));
  let at = rest.findIndex((l) => l.id === toId);
  if (side !== 'above') {
    at += 1;
    // Below a group: past everything inside it
    if (side === 'below') while (at < rest.length && within(rest[at], toId)) at++;
  }
  rest.splice(at, 0, ...block);
  return {
    parentId,
    parentChanges: known(moving.parentId) !== parentId,
    ascendingIds: rest.map((l) => l.id).reverse(),
    sortOrder: (rest.length - rest.findIndex((l) => l.id === fromId)) * 10,
  };
}
