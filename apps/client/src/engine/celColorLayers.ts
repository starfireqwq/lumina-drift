import { unpackPaintAreas, type LayerModel, type PaintArea } from '@atelier/shared';
import { celEntriesOf, celLayerOf } from './AnimationEngine';
import { entryFrames, type CelTarget } from './celScope';

/** The layers of one cel that 跨格自動上色 reads and writes */
export interface CelColorLayers {
  cel: LayerModel;
  line: LayerModel;
  /** Where the colours are; none yet: it is made the first time */
  paint: LayerModel | null;
  /** No colours yet, but there is a layer right under the line art: `canHoldColours` tells whether to use it */
  under: LayerModel | null;
  /** Everything that could be the line art */
  drawings: LayerModel[];
}

const isDrawing = (l: LayerModel) => l.layerType === 'raster' || l.layerType === 'vector';

export function celColorLayers(layers: readonly LayerModel[], celId: string, lineName?: string | null): CelColorLayers | null {
  const cel = layers.find((l) => l.id === celId);
  if (!cel) return null;
  if (cel.layerType !== 'group') return isDrawing(cel) ? { cel, line: cel, paint: null, under: null, drawings: [cel] } : null;
  const inside: LayerModel[] = [];
  const walk = (parentId: string, depth: number) => {
    if (depth > 8) return;
    for (const l of layers.filter((x) => x.parentId === parentId).sort((a, b) => a.sortOrder - b.sortOrder)) {
      if (l.layerType === 'group') walk(l.id, depth + 1);
      else if (isDrawing(l)) inside.push(l);
    }
  };
  walk(celId, 0);
  const paint = inside.find((l) => l.layerType === 'raster' && l.meta?.celPaint) ?? null;
  const drawings = inside.filter((l) => l !== paint);
  const line = (lineName ? drawings.find((l) => l.name === lineName) : undefined) ?? drawings[drawings.length - 1];
  if (!line) return null;
  const below = paint ? undefined : drawings[drawings.indexOf(line) - 1];
  return { cel, line, paint, under: below?.layerType === 'raster' && below.parentId === line.parentId ? below : null, drawings };
}

/** A cel coloured by hand before, or a layer still empty. A rough sketch (all thin lines) is left alone. */
export function canHoldColours(px: Uint8Array, width: number, height: number): boolean {
  const reach = Math.max(4, Math.round(Math.max(width, height) / 250));
  let painted = 0, inner = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (!px[(y * width + x) * 4 + 3]) continue;
      painted++;
      const solid = (u: number, v: number) => u < 0 || v < 0 || u >= width || v >= height || px[(v * width + u) * 4 + 3] > 200;
      if (solid(x, y) && solid(x - reach, y) && solid(x + reach, y) && solid(x, y - reach) && solid(x, y + reach)) inner++;
    }
  }
  return painted === 0 || inner / painted > 0.4;
}

export interface CelColorCel extends CelTarget {
  areas: PaintArea[];
}

/** Every drawing of a track once, in the order it first comes on screen */
export function celColorCels(layers: readonly LayerModel[], folderId: string): CelColorCel[] {
  const entries = celEntriesOf(layers as LayerModel[], folderId);
  const frames = entryFrames(entries);
  const seen = new Set<string>();
  return entries.flatMap((entry, i) => {
    const celId = celLayerOf(entry);
    if (!celId || seen.has(celId)) return [];
    seen.add(celId);
    const paint = layers.find((l) => l.meta?.celPaint && inCel(layers, l, celId));
    return [{ layerId: celId, celId, entryId: entry.id, label: entry.label, frame: frames[i], t: 0, areas: unpackPaintAreas(paint?.meta?.celPaint) }];
  });
}

function inCel(layers: readonly LayerModel[], layer: LayerModel, celId: string): boolean {
  let at: LayerModel | undefined = layer;
  for (let hops = 0; at && hops < 10; hops++) {
    if (at.id === celId) return true;
    const parent: string | null | undefined = at.parentId;
    at = parent ? layers.find((l) => l.id === parent) : undefined;
  }
  return false;
}
