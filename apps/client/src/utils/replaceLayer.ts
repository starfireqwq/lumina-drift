import type { LayerModel } from '@atelier/shared';

/**
 * The list with this layer's new settings. It keeps its place: a store numbers its layers anew when
 * one is deleted, so the number that comes back with a changed setting can belong to a neighbour here.
 */
export const replaceLayer = (layers: readonly LayerModel[], updated: LayerModel): LayerModel[] =>
  layers.map((l) => (l.id === updated.id ? { ...updated, sortOrder: l.sortOrder } : l));
