import { unpackPaintAreas, type CelPart, type LayerModel, type PaintArea } from '@atelier/shared';
import { celEntriesOf, celLayerOf } from './AnimationEngine';
import { inkOf, isPage, strengthOf } from './regionColor';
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
  /** The layers made from the drawing: outline, coloured lines, shadows, highlights */
  parts: Partial<Record<MadePart, LayerModel>>;
}
export type MadePart = Exclude<CelPart, 'source'>;
/** From the bottom up, all between the base colours and the drawing */
export const MADE_PARTS: readonly MadePart[] = ['shadow', 'light', 'lines', 'ink'];

const isDrawing = (l: LayerModel) => l.layerType === 'raster' || l.layerType === 'vector';

export function celColorLayers(layers: readonly LayerModel[], celId: string, lineName?: string | null): CelColorLayers | null {
  const cel = layers.find((l) => l.id === celId);
  if (!cel) return null;
  if (cel.layerType !== 'group') return isDrawing(cel) ? { cel, line: cel, paint: null, under: null, drawings: [cel], parts: {} } : null;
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
  const parts: CelColorLayers['parts'] = {};
  for (const l of inside) for (const part of MADE_PARTS) if (l.meta?.celPart === part) parts[part] = l;
  const drawings = inside.filter((l) => l !== paint && !MADE_PARTS.includes(l.meta?.celPart as MadePart));
  const line = (lineName ? drawings.find((l) => l.name === lineName) : undefined) ?? drawings[drawings.length - 1];
  if (!line) return null;
  const below = paint ? undefined : drawings[drawings.indexOf(line) - 1];
  return { cel, line, paint, under: below?.layerType === 'raster' && below.parentId === line.parentId ? below : null, drawings, parts };
}

/** `page`: line art scanned with its white paper */
export type DrawingKind = 'empty' | 'line' | 'page' | 'colours';
const isLines = (kind: DrawingKind) => kind === 'line' || kind === 'page';

/**
 * Hair, face and dress on layers of their own are one line art: every visible drawing of the cel that is
 * lines counts. `lines` is empty when nothing is drawn yet; `line` is the lowest one, colours go under it.
 */
export function joinedLineArt(layers: readonly LayerModel[], found: CelColorLayers, kindOf: (l: LayerModel) => DrawingKind): CelColorLayers & { lines: LayerModel[] } {
  const shown = (l: LayerModel) => {
    // Hidden because its outline and coloured lines are on layers of their own now
    if (l.meta?.celPart === 'source') return true;
    let at: LayerModel | undefined = l;
    for (let hops = 0; at && at.id !== found.cel.id && hops < 10; hops++) {
      if (!at.isVisible) return false;
      const parent: string | null | undefined = at.parentId;
      at = parent ? layers.find((x) => x.id === parent) : undefined;
    }
    return true;
  };
  const lines = found.drawings.filter((l) => shown(l) && isLines(kindOf(l)));
  if (!lines.length) return { ...found, lines };
  const line = lines[0];
  const below = found.drawings[found.drawings.indexOf(line) - 1];
  const under = !found.paint && below?.layerType === 'raster' && below.parentId === line.parentId ? below : null;
  return { ...found, line, lines, under, paint: found.paint ?? (under && !isLines(kindOf(under)) ? under : null) };
}

/** Several line layers as one picture: the densest pixel of them all; `even`: faint layers as strong as the others */
export function joinPixels(pictures: readonly Uint8Array[], width: number, height: number, even = true): Uint8Array {
  if (pictures.length < 2) return pictures[0] ?? new Uint8Array(0);
  const from = pictures.map((px) => strengthOf(px, width, height).from), most = Math.max(...from);
  const out = new Uint8Array(pictures[0].length);
  pictures.forEach((px, k) => {
    const gain = even ? most / from[k] : 1, page = isPage(px, width * height), density = inkOf(px, width * height);
    for (let i = 3; i < out.length; i += 4) {
      const ink = Math.min(255, Math.round(density(i - 3) * gain));
      if (ink > out[i]) { out[i - 3] = page ? 0 : px[i - 3]; out[i - 2] = page ? 0 : px[i - 2]; out[i - 1] = page ? 0 : px[i - 1]; out[i] = ink; }
    }
  });
  return out;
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

export function drawingKind(px: Uint8Array, width: number, height: number): DrawingKind {
  if (!canHoldColours(px, width, height)) return 'line';
  const n = width * height;
  if (isPage(px, n)) {
    const ink = inkOf(px, n);
    let dark = 0;
    for (let p = 0; p < n; p++) if (ink(p * 4) >= 52) dark++;
    // Blank white paper is something to paint on
    if (dark > n / 2000) return 'page';
  }
  for (let i = 3; i < px.length; i += 4) if (px[i]) return 'colours';
  return 'empty';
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
