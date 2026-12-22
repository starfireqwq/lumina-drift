/**
 * What bringing a canvas back to a snapshot changes, worked out before anything is touched: the
 * painter sees the list first, and layers they may not change are left alone.
 */
import {
  compressTileBuffer, tidyLayerModels, tileToRgba, type LayerLayout, type LayerModel, type LayerPropsSnapshot, type TileData,
} from '@atelier/shared';
import type { SnapshotLayer } from './canvasSnapshots';

/** Why a layer stays as it is */
export type SnapshotSkipReason = 'locked' | 'permission';
export type SnapshotChange = 'added' | 'removed' | 'content' | 'settings';

export interface SnapshotRestorePlan {
  /** Layers and masks to make again, folders first */
  create: SnapshotLayer[];
  /** Live layers and masks that did not exist then; what is inside a folder goes with it */
  remove: LayerModel[];
  props: Array<{ layerId: string; before: LayerPropsSnapshot; after: LayerPropsSnapshot }>;
  /** Layers whose paint, vector strokes or 3D scene differ */
  content: string[];
  /** Order and folders of every layer that will be there, by the ids the snapshot knows */
  layout: LayerLayout;
  layoutChanged: boolean;
  /** For the list: one row for each layer */
  rows: Array<{ id: string; name: string; changes: SnapshotChange[] }>;
  skipped: Array<{ id: string; name: string; reason: SnapshotSkipReason }>;
}

const PROP_KEYS = [
  'name', 'blendMode', 'opacity', 'isVisible', 'clipToBelow', 'alphaLocked',
  'screentoneEnabled', 'screentoneLpi', 'screentoneAngle', 'screentoneDotScale',
] as const;

/** Same value whatever the order of its keys; missing and undefined are the same */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const one = a as Record<string, unknown>, two = b as Record<string, unknown>;
  return [...new Set([...Object.keys(one), ...Object.keys(two)])].every((key) => sameData(one[key], two[key]));
}

const hasSettings = (meta: LayerModel['meta']) => Boolean(meta && Object.values(meta).some((v) => v !== undefined && v !== null));

export function propsToRestore(then: LayerModel, now: LayerModel): { before: LayerPropsSnapshot; after: LayerPropsSnapshot } | null {
  const before: LayerPropsSnapshot = {}, after: LayerPropsSnapshot = {};
  for (const key of PROP_KEYS) {
    if ((then[key] ?? null) === (now[key] ?? null) || then[key] === undefined) continue;
    Object.assign(before, { [key]: now[key] });
    Object.assign(after, { [key]: then[key] });
  }
  if (!sameData(then.meta, now.meta) && (hasSettings(then.meta) || hasSettings(now.meta))) {
    before.meta = now.meta ?? null;
    after.meta = then.meta ?? null;
  }
  return Object.keys(after).length ? { before, after } : null;
}

/** Order and folders as the canvas shows them */
export const layoutOf = (layers: readonly LayerModel[]): LayerLayout =>
  tidyLayerModels(layers).layers.filter((l) => l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder)
    .map((l) => ({ id: l.id, parentId: l.parentId ?? null }));

export const sameLayout = (a: LayerLayout, b: LayerLayout): boolean =>
  a.length === b.length && a.every((l, i) => l.id === b[i].id && l.parentId === b[i].parentId);

/**
 * `wanted` as far as its layers exist. A layer it does not know keeps its folder when that is there,
 * and its place above the layer it is above now.
 */
export function mergeLayout(wanted: LayerLayout, now: LayerLayout): LayerLayout {
  const here = new Map(now.map((l) => [l.id, l]));
  const known = new Set(wanted.map((l) => l.id));
  const parentOf = (parentId: string | null): string | null => (parentId && here.has(parentId) ? parentId : null);
  const out = wanted.filter((l) => here.has(l.id)).map((l) => ({ id: l.id, parentId: parentOf(l.parentId) }));
  now.forEach((layer, i) => {
    if (known.has(layer.id)) return;
    const below = i ? out.findIndex((l) => l.id === now[i - 1].id) : -1;
    out.splice(below + 1, 0, { id: layer.id, parentId: parentOf(layer.parentId) });
  });
  return out;
}

export function planSnapshotRestore({ then, live, changedContent, blocked }: {
  then: readonly SnapshotLayer[];
  live: readonly LayerModel[];
  /** Live layers whose paint, strokes or scene differ from the snapshot */
  changedContent: ReadonlySet<string>;
  /** Why this painter may not change (or bring back) a layer, null when they may */
  blocked: (layer: LayerModel) => SnapshotSkipReason | null;
}): SnapshotRestorePlan {
  const liveById = new Map(live.map((l) => [l.id, l]));
  const thenById = new Map(then.map((l) => [l.model.id, l]));
  const rows = new Map<string, SnapshotRestorePlan['rows'][number]>();
  const skipped = new Map<string, SnapshotRestorePlan['skipped'][number]>();
  /** A mask is listed as part of its layer */
  const listed = (model: LayerModel): LayerModel =>
    (model.layerType === 'mask' && model.parentId && (thenById.get(model.parentId)?.model ?? liveById.get(model.parentId))) || model;
  const note = (model: LayerModel, change: SnapshotChange) => {
    const { id, name } = listed(model);
    const row = rows.get(id) ?? { id, name, changes: [] };
    // A layer that comes or goes needs no more said about it
    if (!row.changes.includes('added') && !row.changes.includes('removed') && !row.changes.includes(change)) row.changes.push(change);
    rows.set(id, row);
  };
  const skip = (model: LayerModel, reason: SnapshotSkipReason) => {
    const { id, name } = listed(model);
    skipped.set(id, { id, name, reason });
  };

  const create: SnapshotLayer[] = [];
  const props: SnapshotRestorePlan['props'] = [];
  const content: string[] = [];
  const fixedParents = new Map<string, string | null>();
  // Layers before their masks, so a mask that comes back with its layer reads as one row
  for (const layer of [...then].sort((a, b) => Number(a.model.layerType === 'mask') - Number(b.model.layerType === 'mask'))) {
    const { model } = layer;
    const now = liveById.get(model.id);
    if (!now) {
      const owner = model.layerType === 'mask' && model.parentId ? liveById.get(model.parentId) : undefined;
      if (model.layerType === 'mask' && !owner && !create.some((l) => l.model.id === model.parentId)) continue;
      const reason = blocked(owner ?? { ...model, isLocked: false });
      if (reason) { skip(model, reason); continue; }
      create.push(layer);
      note(model, owner ? 'content' : 'added');
      continue;
    }
    const patch = propsToRestore(model, now);
    const repaint = changedContent.has(model.id);
    const moved = model.layerType !== 'mask' && (model.parentId ?? null) !== (now.parentId ?? null);
    const reason = patch || repaint || moved ? blocked(now) : null;
    if (reason) {
      skip(model, reason);
      if (moved) fixedParents.set(model.id, now.parentId ?? null);
      continue;
    }
    if (repaint) { content.push(model.id); note(model, 'content'); }
    if (patch) { props.push({ layerId: model.id, ...patch }); note(model, 'settings'); }
  }

  const extra = live.filter((l) => !thenById.has(l.id));
  const kept = new Set<string>();
  const remove: LayerModel[] = [];
  for (const layer of extra) {
    const owner = layer.layerType === 'mask' && layer.parentId ? liveById.get(layer.parentId) : undefined;
    if (owner && !thenById.has(owner.id)) continue; // goes, or stays, with its layer
    const reason = blocked(owner ?? layer);
    if (reason) {
      skip(layer, reason);
      if (layer.layerType !== 'mask') kept.add(layer.id);
      continue;
    }
    remove.push(layer);
    note(layer, owner ? 'content' : 'removed');
  }

  // Order and folders: as they were, with the layers that stay although they are new put back in
  const there = new Set([...thenById.keys()].filter((id) => liveById.has(id) || create.some((l) => l.model.id === id)));
  for (const id of kept) there.add(id);
  const parentIn = (id: string | null | undefined): string | null => {
    for (let depth = 0; id && depth < 64; depth++) {
      if (there.has(id)) return id;
      id = liveById.get(id)?.parentId ?? thenById.get(id)?.model.parentId;
    }
    return null;
  };
  const wanted = layoutOf(then.map((l) => l.model)).filter((l) => there.has(l.id))
    .map((l) => ({ id: l.id, parentId: parentIn(fixedParents.has(l.id) ? fixedParents.get(l.id) : l.parentId) }));
  const now = layoutOf(live);
  const layout = withoutCycles(mergeLayout(wanted, [
    ...now.filter((l) => there.has(l.id)).map((l) => ({ ...l, parentId: kept.has(l.id) ? parentIn(l.parentId) : l.parentId })),
    ...create.filter((l) => l.model.layerType !== 'mask').map((l) => ({ id: l.model.id, parentId: null })),
  ]));
  const added = new Set(create.map((l) => l.model.id));
  const layoutChanged = !sameLayout(
    layout.filter((l) => !added.has(l.id)).map((l) => ({ ...l, parentId: l.parentId && added.has(l.parentId) ? null : l.parentId })),
    now.filter((l) => there.has(l.id)).map((l) => ({ ...l, parentId: parentIn(l.parentId) })),
  );

  const isFolder = (l: SnapshotLayer) => l.model.layerType === 'group';
  return {
    create: [...create.filter(isFolder), ...create.filter((l) => !isFolder(l))],
    // A folder takes along what is inside it
    remove: remove.filter((l) => !remove.some((other) => other.layerType === 'group' && isInside(l, other.id, liveById))),
    props, content, layout, layoutChanged,
    rows: [...rows.values()].filter((row) => !skipped.has(row.id)),
    skipped: [...skipped.values()],
  };
}

function isInside(layer: LayerModel, folderId: string, byId: ReadonlyMap<string, LayerModel>): boolean {
  let parent = layer.parentId;
  for (let depth = 0; parent && depth < 64; depth++) {
    if (parent === folderId) return true;
    parent = byId.get(parent)?.parentId ?? null;
  }
  return false;
}

/** A locked folder that stays where it is can end up inside a layer meant to go into it */
function withoutCycles(layout: LayerLayout): LayerLayout {
  const parent = new Map(layout.map((l) => [l.id, l.parentId]));
  for (const { id } of layout) {
    const seen = new Set([id]);
    for (let p = parent.get(id) ?? null; p; p = parent.get(p) ?? null) {
      if (!seen.has(p)) { seen.add(p); continue; }
      parent.set(id, null);
      break;
    }
  }
  return layout.map((l) => ({ id: l.id, parentId: parent.get(l.id) ?? null }));
}

// ---------------------------------------------------------------- paint on a canvas of another size

const TILE = 256;

/** The tiles as they lie on a canvas of this size: cut off at its edges, or continued with nothing */
export function fitTiles(tiles: readonly TileData[], width: number, height: number): TileData[] {
  return tiles.flatMap((tile) => {
    const w = Math.min(TILE, width - tile.col * TILE), h = Math.min(TILE, height - tile.row * TILE);
    if (w <= 0 || h <= 0) return [];
    if (w === tile.width && h === tile.height) return [tile];
    const from = tileToRgba(tile), to = new Uint8Array(w * h * 4);
    const cols = Math.min(w, tile.width) * 4;
    for (let y = 0; y < Math.min(h, tile.height); y++) to.set(from.subarray(y * tile.width * 4, y * tile.width * 4 + cols), y * w * 4);
    const { compression, data } = compressTileBuffer(to, 'lz4');
    return [{ col: tile.col, row: tile.row, width: w, height: h, compression, data, byteLength: data.byteLength }];
  });
}
