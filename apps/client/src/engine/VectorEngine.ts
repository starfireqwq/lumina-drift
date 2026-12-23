import { RenderTexture } from 'pixi.js';
import {
  adjustVectorStrokeWidth,
  compressTileBuffer,
  computeStrokeBounds,
  eraseStrokePartial,
  eraseStrokeToIntersection,
  fitPointsToBezier,
  hitTestVectorStroke,
  pinchVectorStroke,
  renderVectorStrokeToCanvas,
  sampleBezierSegment,
  simplifyVectorStroke,
  TileCoord,
  TileData,
  VectorBoundingBox,
  vectorSimplifyTolerance,
  VectorStroke,
} from '@atelier/shared';
import { TileEngine } from './TileEngine';
import { changedParts, overlappingStrokes, withBounds, type VectorPointDensity } from './vectorEditing';
import type { LayerManager } from './LayerManager';

type VectorTarget = RenderTexture | { manager: LayerManager; layerId: string };

/** What a vector edit changed: strokes taken out, strokes put in, and the layer tiles before/after. */
export interface VectorEditResult {
  removed: VectorStroke[];
  added: VectorStroke[];
  beforeTiles: TileData[];
  dirtyTiles: TileData[];
  bounds: VectorBoundingBox;
}

/** One line being dragged: the layer shows every step, nothing is sent until `finish` */
export interface VectorLiveEdit {
  readonly layerId: string;
  update(next: VectorStroke): void;
  finish(): VectorEditResult;
  cancel(): void;
}

/** One layer tile, unpacked (premultiplied RGBA) */
interface LayerTile extends TileCoord { width: number; height: number; raw: Uint8Array }

const tileKey = (c: TileCoord) => `${c.col}_${c.row}`;

const packTile = ({ col, row, width, height, raw }: LayerTile): TileData => {
  const packed = compressTileBuffer(raw);
  return { col, row, width, height, ...packed, byteLength: packed.data.byteLength };
};

const EMPTY_EDIT: VectorEditResult = {
  removed: [],
  added: [],
  beforeTiles: [],
  dirtyTiles: [],
  bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
};

// Extra width (px) of the "where the old line was" mask, so its anti-aliased fringe goes too
const FOOTPRINT_PAD = 3;

/**
 * Fills every masked pixel from its already-known neighbours, growing inward pass by pass
 * (a cheap inpaint). Known = outside the mask and not covered by a remaining vector, so other
 * lines never bleed into the gap. Returns premultiplied RGBA for the masked pixels.
 */
export const healUnderMask = (
  px: Uint8Array,
  mask: Uint8ClampedArray,
  redraw: Uint8ClampedArray,
  w: number,
  h: number,
): Float32Array => {
  const out = new Float32Array(px.length);
  let pending: number[] = [];
  const covered = new Uint32Array(mask.buffer, mask.byteOffset, w * h); // whole pixels at once: most of a tile is not covered
  for (let p = 0; p < covered.length; p++) if (covered[p] !== 0) pending.push(p);
  if (pending.length === 0) return out;
  const filled = new Uint8Array(w * h);
  for (let pass = 0; pass < 96 && pending.length > 0; pass++) {
    const next: number[] = [];
    const done: number[] = [];
    const sums: number[] = [];
    for (const p of pending) {
      const px0 = p % w;
      const py0 = (p - px0) / w;
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = Math.max(0, py0 - 1); yy <= Math.min(h - 1, py0 + 1); yy++) {
        for (let xx = Math.max(0, px0 - 1); xx <= Math.min(w - 1, px0 + 1); xx++) {
          const q = yy * w + xx;
          const from = filled[q] ? out : mask[q * 4 + 3] === 0 && redraw[q * 4 + 3] === 0 ? px : null;
          if (!from) continue;
          r += from[q * 4]; g += from[q * 4 + 1]; b += from[q * 4 + 2]; a += from[q * 4 + 3]; n++;
        }
      }
      if (n > 0) {
        done.push(p);
        sums.push(r / n, g / n, b / n, a / n);
      } else next.push(p);
    }
    if (done.length === 0) break;
    for (let i = 0; i < done.length; i++) {
      for (let c = 0; c < 4; c++) out[done[i] * 4 + c] = sums[i * 4 + c];
      filled[done[i]] = 1;
    }
    pending = next;
  }
  return out; // unreachable pixels stay transparent
};

/** The list without `removedIds` and with `added`; a line that only changed keeps its place in the stack */
const swapStrokes = (list: readonly VectorStroke[], removedIds: readonly string[], added: readonly VectorStroke[]): VectorStroke[] => {
  const later = new Map(added.map((s) => [s.id, s]));
  const gone = new Set(removedIds);
  const out: VectorStroke[] = [];
  for (const s of list) {
    const next = later.get(s.id);
    if (next) {
      out.push(next);
      later.delete(s.id);
    } else if (!gone.has(s.id)) out.push(s);
  }
  return [...out, ...later.values()];
};

export class VectorEngine {
  private tileEngine: TileEngine;
  private canvasWidth: number;
  private canvasHeight: number;

  // layerId -> list of vector strokes
  private layerStrokes = new Map<string, VectorStroke[]>();

  constructor(tileEngine: TileEngine, canvasWidth: number = 2048, canvasHeight: number = 2048) {
    this.tileEngine = tileEngine;
    this.canvasWidth = canvasWidth;
    this.canvasHeight = canvasHeight;
  }

  public setDimensions(width: number, height: number) {
    this.canvasWidth = width;
    this.canvasHeight = height;
  }

  public targetForLayer(manager: LayerManager, layerId: string): VectorTarget {
    return manager.allowFullCanvasTextures ? manager.getLayerItem(layerId)!.renderTexture : { manager, layerId };
  }

  private extractTiles(target: VectorTarget, coords: TileCoord[]): TileData[] {
    if (target instanceof RenderTexture) return this.tileEngine.extractTilesBatch(target, coords, 'lz4');
    const { tileSize } = this.tileEngine;
    return coords.map(({ col, row }) => {
      const width = Math.min(tileSize, this.canvasWidth - col * tileSize);
      const height = Math.min(tileSize, this.canvasHeight - row * tileSize);
      const pixels = target.manager.readTileSync(target.layerId, col, row, 'after') ?? new Uint8Array(width * height * 4);
      const data = compressTileBuffer(pixels);
      return { col, row, width, height, ...data, byteLength: data.data.byteLength };
    });
  }

  private readRegion(target: VectorTarget, x: number, y: number, w: number, h: number): Uint8Array {
    if (target instanceof RenderTexture) return this.tileEngine.readRegion(target, x, y, w, h);
    const result = new Uint8Array(w * h * 4);
    const { tileSize } = this.tileEngine;
    for (const { col, row } of this.tileEngine.getDirtyTilesForBounds(x, y, x + w, y + h)) {
      const pixels = target.manager.readTileSync(target.layerId, col, row, 'after');
      if (!pixels) continue;
      const left = col * tileSize;
      const top = row * tileSize;
      const width = Math.min(tileSize, this.canvasWidth - left);
      const x0 = Math.max(x, left);
      const right = Math.min(x + w, left + width);
      for (let py = Math.max(y, top); py < Math.min(y + h, top + tileSize); py++) {
        const offset = ((py - top) * width + x0 - left) * 4;
        result.set(pixels.subarray(offset, offset + (right - x0) * 4), ((py - y) * w + x0 - x) * 4);
      }
    }
    return result;
  }

  public getStrokes(layerId: string): VectorStroke[] {
    return this.layerStrokes.get(layerId) || [];
  }

  public setStrokes(layerId: string, strokes: VectorStroke[]) {
    this.layerStrokes.set(layerId, [...strokes]);
  }

  /** Adds (or replaces, by id) a stroke definition without touching pixels. */
  public addStroke(layerId: string, stroke: VectorStroke) {
    const list = (this.layerStrokes.get(layerId) || []).filter((s) => s.id !== stroke.id);
    list.push(stroke);
    this.layerStrokes.set(layerId, list);
  }

  public removeStroke(layerId: string, strokeId: string) {
    const list = this.layerStrokes.get(layerId);
    if (!list) return;
    this.layerStrokes.set(layerId, list.filter((s) => s.id !== strokeId));
  }

  /** Applies a synced / replayed list change (removals first, then additions). Pixels come from the op's tiles. */
  public applyDelta(layerId: string, removedIds: string[] | undefined, added: VectorStroke[] | undefined) {
    this.layerStrokes.set(layerId, swapStrokes(this.getStrokes(layerId), removedIds ?? [], added ?? []));
  }

  /**
   * Creates a VectorStroke from raw stroke points, fits Bézier control anchors,
   * adds to layer, rasterizes to target RenderTexture and extracts LZ4 dirty tiles
   */
  public commitVectorStroke(
    targetRT: VectorTarget,
    layerId: string,
    points: Array<{ x: number; y: number; pressure?: number }>,
    props: {
      color: string;
      baseWidth: number;
      opacity: number;
      points?: VectorPointDensity;
    }
  ): { stroke: VectorStroke; beforeTiles: TileData[]; dirtyTiles: TileData[]; bounds: VectorBoundingBox } | null {
    if (points.length === 0) return null;

    const anchors = fitPointsToBezier(points, props.baseWidth);
    if (anchors.length === 0) return null;

    const fitted: VectorStroke = {
      id: `vec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      layerId,
      color: props.color,
      opacity: props.opacity,
      baseWidth: props.baseWidth,
      anchors,
      bounds: computeStrokeBounds(anchors, props.baseWidth),
      createdAt: Date.now(),
    };
    const density = props.points ?? 'normal';
    const stroke = density === 'many' ? fitted : withBounds(simplifyVectorStroke(fitted, {
      tolerance: vectorSimplifyTolerance(props.baseWidth, density === 'few' ? 'high' : 'medium'),
      widthTolerance: Math.max(0.5, props.baseWidth * 0.08),
    }));
    return this.addPreparedStroke(targetRT, layerId, stroke);
  }

  /**
   * Draws a finished stroke on top of the layer's existing pixels. Only the new stroke is
   * composited: rebuilding tiles from the vector list alone wiped raster paint in them.
   */
  public addPreparedStroke(
    targetRT: VectorTarget,
    layerId: string,
    stroke: VectorStroke
  ): { stroke: VectorStroke; beforeTiles: TileData[]; dirtyTiles: TileData[]; bounds: VectorBoundingBox } {
    const { bounds } = stroke;
    const coords = this.tileEngine.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY);
    const beforeTiles = this.extractTiles(targetRT, coords);
    this.addStroke(layerId, stroke);
    const dirtyTiles = this.stampStrokeAndExtractTiles(targetRT, stroke, coords);
    return { stroke, beforeTiles, dirtyTiles, bounds };
  }

  /** Vector Eraser 'entire' (整條線段消除): removes every stroke the eraser circle touches. */
  public eraseEntireStrokes(
    targetRT: VectorTarget,
    layerId: string,
    eraserX: number,
    eraserY: number,
    eraserRadius: number
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const removed = list.filter((s) => hitTestVectorStroke(s, eraserX, eraserY, eraserRadius));
    if (removed.length === 0) return EMPTY_EDIT;
    return this.applyEdit(targetRT, layerId, list.filter((s) => !removed.includes(s)), removed, []);
  }

  public erasePartialStrokes(
    targetRT: VectorTarget,
    layerId: string,
    eraserX: number,
    eraserY: number,
    eraserRadius: number
  ): VectorEditResult {
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    const next: VectorStroke[] = [];
    for (const stroke of this.getStrokes(layerId)) {
      if (!hitTestVectorStroke(stroke, eraserX, eraserY, eraserRadius)) {
        next.push(stroke);
        continue;
      }
      const pieces = eraseStrokePartial(stroke, eraserX, eraserY, eraserRadius);
      next.push(...pieces);
      if (pieces[0] === stroke) continue;
      removed.push(stroke);
      added.push(...pieces);
    }
    if (removed.length === 0) return EMPTY_EDIT;
    return this.applyEdit(targetRT, layerId, next, removed, added);
  }

  /**
   * Vector Eraser 'intersect' (交點消除): erases the touched segment up to its intersections.
   * extraCutters are lines of other layers that also count as intersections; they are never
   * changed themselves.
   */
  public eraseToIntersections(
    targetRT: VectorTarget,
    layerId: string,
    eraserX: number,
    eraserY: number,
    eraserRadius: number,
    extraCutters: readonly VectorStroke[] = []
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    const next: VectorStroke[] = [];
    for (const stroke of list) {
      if (hitTestVectorStroke(stroke, eraserX, eraserY, eraserRadius)) {
        removed.push(stroke);
        const cutters = extraCutters.length > 0 ? [...list, ...overlappingStrokes(stroke, extraCutters)] : list;
        const pieces = eraseStrokeToIntersection(stroke, cutters, eraserX, eraserY, eraserRadius);
        added.push(...pieces);
        next.push(...pieces);
      } else {
        next.push(stroke);
      }
    }
    if (removed.length === 0) return EMPTY_EDIT;
    return this.applyEdit(targetRT, layerId, next, removed, added);
  }

  /** 修線工具: 捏線 (Pinch & Reshape) */
  public pinchStrokes(
    targetRT: VectorTarget,
    layerId: string,
    center: { x: number; y: number },
    dragDelta: { x: number; y: number },
    brushRadius: number = 40
  ): VectorEditResult {
    return this.mapStrokes(targetRT, layerId, center, brushRadius, (s) => pinchVectorStroke(s, center, dragDelta, brushRadius));
  }

  /** 修線工具: 線寬調整 (加粗 / 變細) */
  public adjustStrokesWidth(
    targetRT: VectorTarget,
    layerId: string,
    center: { x: number; y: number },
    brushRadius: number = 32,
    deltaWidth: number = 2.0
  ): VectorEditResult {
    return this.mapStrokes(targetRT, layerId, center, brushRadius, (s) => adjustVectorStrokeWidth(s, center, brushRadius, deltaWidth));
  }

  /** Node editing / pen tool: swaps whole strokes (by id) for new versions. */
  public replaceStrokes(targetRT: VectorTarget, layerId: string, removedIds: string[], added: VectorStroke[]): VectorEditResult {
    const list = this.getStrokes(layerId);
    const removed = list.filter((s) => removedIds.includes(s.id));
    if (removed.length === 0 && added.length === 0) return EMPTY_EDIT;
    return this.applyEdit(targetRT, layerId, swapStrokes(list, removedIds, added), removed, added);
  }

  /**
   * Starts dragging one line. Each step is worked out from the pixels before the drag, so paint
   * under the line is as it was wherever the line only passed by.
   */
  public startLiveEdit(manager: LayerManager, layerId: string, original: VectorStroke): VectorLiveEdit {
    // Looked up every time: the layer's texture can be replaced while the line is held
    const target = () => this.targetForLayer(manager, layerId);
    const list = this.getStrokes(layerId);
    const base = new Map<string, LayerTile>();
    const load = (coords: readonly TileCoord[]) => {
      for (const tile of this.readTiles(target(), coords.filter((c) => !base.has(tileKey(c))))) base.set(tileKey(tile), tile);
    };
    const shown = new Map<string, LayerTile>();
    let current = original;
    const update = (next: VectorStroke) => {
      current = next;
      this.layerStrokes.set(layerId, list.map((s) => (s.id === original.id ? next : s)));
      const area = this.editArea([original], [next]);
      const drawn = area ? this.redrawTiles(area, this.getStrokes(layerId), (coords) => { load(coords); return base; }) : [];
      const now = new Set(drawn.map(tileKey));
      const out = [...drawn];
      for (const key of [...shown.keys()]) {
        if (now.has(key)) continue;
        out.push(base.get(key)!); // the line has left this tile
        shown.delete(key);
      }
      for (const tile of drawn) shown.set(tileKey(tile), tile);
      this.writeTiles(target(), out);
    };
    return {
      layerId,
      update,
      finish: () => (current === original ? EMPTY_EDIT : {
        removed: [original], added: [current],
        beforeTiles: [...shown.keys()].map((key) => packTile(base.get(key)!)),
        dirtyTiles: [...shown.values()].map(packTile),
        bounds: current.bounds,
      }),
      cancel: () => {
        if (manager.getLayerItem(layerId)) this.writeTiles(target(), [...shown.keys()].map((key) => base.get(key)!));
        shown.clear();
        this.layerStrokes.set(layerId, this.getStrokes(layerId).map((s) => (s.id === original.id ? original : s)));
      },
    };
  }

  /** The pixels an edit can change, and the lines (a little wider) that mark them */
  private editArea(removed: readonly VectorStroke[], added: readonly VectorStroke[]) {
    const later = new Map(added.map((s) => [s.id, s]));
    const paired = new Set<string>();
    const footprint: VectorStroke[] = [];
    for (const s of removed) {
      const next = later.get(s.id);
      if (!next) { footprint.push(s); continue; }
      paired.add(s.id);
      footprint.push(...(changedParts(s, next) ?? []));
    }
    for (const s of added) if (!paired.has(s.id)) footprint.push(s);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of footprint) {
      minX = Math.min(minX, s.bounds.minX);
      minY = Math.min(minY, s.bounds.minY);
      maxX = Math.max(maxX, s.bounds.maxX);
      maxY = Math.max(maxY, s.bounds.maxY);
    }
    const x = Math.max(0, Math.floor(minX - FOOTPRINT_PAD));
    const y = Math.max(0, Math.floor(minY - FOOTPRINT_PAD));
    const w = Math.min(this.canvasWidth, Math.ceil(maxX + FOOTPRINT_PAD)) - x;
    const h = Math.min(this.canvasHeight, Math.ceil(maxY + FOOTPRINT_PAD)) - y;
    if (!(w > 0 && h > 0)) return null;
    // Where the edited lines were / will be (opaque, slightly wider for the AA fringe)
    const mask = footprint.map((s) => ({
      ...s, color: '#ffffff', opacity: 1,
      anchors: s.anchors.map((a) => ({ ...a, width: a.width + FOOTPRINT_PAD * 2 })),
    }));
    return { x, y, w, h, mask, coords: this.tilesUnder(mask) };
  }

  /** The tiles these lines cross: a long diagonal leaves most of its bounding box alone */
  private tilesUnder(strokes: readonly VectorStroke[]): TileCoord[] {
    const { tileSize } = this.tileEngine;
    const cols = Math.ceil(this.canvasWidth / tileSize);
    const rows = Math.ceil(this.canvasHeight / tileSize);
    const out = new Map<string, TileCoord>();
    const add = (x: number, y: number, r: number) => {
      for (let row = Math.max(0, Math.floor((y - r) / tileSize)); row <= Math.min(rows - 1, Math.floor((y + r) / tileSize)); row++) {
        for (let col = Math.max(0, Math.floor((x - r) / tileSize)); col <= Math.min(cols - 1, Math.floor((x + r) / tileSize)); col++) out.set(`${col}_${row}`, { col, row });
      }
    };
    for (const { anchors } of strokes) {
      if (anchors.length === 1) add(anchors[0].x, anchors[0].y, anchors[0].width / 2 + 2);
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i];
        const b = anchors[i + 1];
        const c1 = { x: a.cp2x ?? a.x, y: a.cp2y ?? a.y };
        const c2 = { x: b.cp1x ?? b.x, y: b.cp1y ?? b.y };
        const length = Math.hypot(c1.x - a.x, c1.y - a.y) + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(b.x - c2.x, b.y - c2.y);
        const line = sampleBezierSegment(a, c1, c2, b, Math.max(2, Math.ceil(length / 24)));
        const r = Math.max(1, a.width, b.width) / 2 + 2;
        for (let k = 0; k < line.length; k++) {
          const p = line[k];
          const gap = k + 1 < line.length ? Math.hypot(line[k + 1].x - p.x, line[k + 1].y - p.y) : 0;
          const before = k > 0 ? Math.hypot(line[k - 1].x - p.x, line[k - 1].y - p.y) : 0;
          add(p.x, p.y, r + Math.max(gap, before) / 2);
        }
      }
    }
    return [...out.values()];
  }

  private readTiles(target: VectorTarget, coords: readonly TileCoord[]): LayerTile[] {
    if (coords.length === 0) return [];
    const { tileSize } = this.tileEngine;
    const size = ({ col, row }: TileCoord) => ({
      width: Math.min(tileSize, this.canvasWidth - col * tileSize), height: Math.min(tileSize, this.canvasHeight - row * tileSize),
    });
    if (!(target instanceof RenderTexture)) {
      return coords.map((c) => {
        const { width, height } = size(c);
        return { ...c, width, height, raw: target.manager.readTileSync(target.layerId, c.col, c.row, 'after') ?? new Uint8Array(width * height * 4) };
      });
    }
    // One read from the graphics card for each row of tiles
    const rows = new Map<number, TileCoord[]>();
    for (const c of coords) rows.set(c.row, [...(rows.get(c.row) ?? []), c]);
    return [...rows].flatMap(([row, cells]) => {
      const left = Math.min(...cells.map((c) => c.col)) * tileSize;
      const last = size({ col: Math.max(...cells.map((c) => c.col)), row });
      const width = Math.max(...cells.map((c) => c.col)) * tileSize + last.width - left;
      const strip = this.tileEngine.readRegion(target, left, row * tileSize, width, last.height);
      return cells.map((c) => {
        const tile = size(c);
        const raw = new Uint8Array(tile.width * tile.height * 4);
        for (let y = 0; y < tile.height; y++) {
          const at = (y * width + c.col * tileSize - left) * 4;
          raw.set(strip.subarray(at, at + tile.width * 4), y * tile.width * 4);
        }
        return { ...c, ...tile, raw };
      });
    });
  }

  private writeTiles(target: VectorTarget, tiles: readonly LayerTile[]) {
    if (tiles.length === 0) return;
    const { tileSize } = this.tileEngine;
    if (!(target instanceof RenderTexture)) target.manager.applyTiles(target.layerId, tiles.map(packTile));
    else for (const t of tiles) this.tileEngine.writeRegion(target, t.col * tileSize, t.row * tileSize, t.width, t.height, t.raw);
  }

  /**
   * The edited tiles, worked out from the layer's tiles as `load` gives them (asked for the edited
   * tiles and their neighbours, which the healing at a tile's edge looks at).
   */
  private redrawTiles(area: { coords: TileCoord[]; mask: VectorStroke[] }, list: readonly VectorStroke[], load: (coords: TileCoord[]) => ReadonlyMap<string, LayerTile>): LayerTile[] {
    const { tileSize } = this.tileEngine;
    // Healing walks in from both sides of the line, so it never looks further than its width
    const pad = Math.min(96, Math.ceil(Math.max(0, ...area.mask.flatMap((s) => s.anchors.map((a) => a.width)))) + 4);
    const patches = area.coords.map((c) => {
      const left = Math.max(0, c.col * tileSize - pad);
      const top = Math.max(0, c.row * tileSize - pad);
      const right = Math.min(this.canvasWidth, (c.col + 1) * tileSize + pad);
      const bottom = Math.min(this.canvasHeight, (c.row + 1) * tileSize + pad);
      return { ...c, left, top, width: right - left, height: bottom - top, near: this.tileEngine.getDirtyTilesForBounds(left, top, right - 1, bottom - 1) };
    });
    const tiles = load([...new Map(patches.flatMap((p) => p.near).map((c) => [tileKey(c), c])).values()]);
    return patches.map(({ col, row, left, top, width, height, near }) => {
      const pixels = new Uint8Array(width * height * 4);
      for (const c of near) {
        const t = tiles.get(tileKey(c));
        if (!t) continue;
        const tx = c.col * tileSize;
        const ty = c.row * tileSize;
        const x0 = Math.max(left, tx);
        const bytes = (Math.min(left + width, tx + t.width) - x0) * 4;
        if (bytes <= 0) continue;
        for (let y = Math.max(top, ty); y < Math.min(top + height, ty + t.height); y++) {
          const at = ((y - ty) * t.width + x0 - tx) * 4;
          pixels.set(t.raw.subarray(at, at + bytes), ((y - top) * width + x0 - left) * 4);
        }
      }
      this.redrawUnderMask(pixels, left, top, width, height, area.mask, list);
      const own = tiles.get(`${col}_${row}`)!;
      const raw = new Uint8Array(own.raw.length);
      for (let y = 0; y < own.height; y++) {
        const at = ((row * tileSize - top + y) * width + col * tileSize - left) * 4;
        raw.set(pixels.subarray(at, at + own.width * 4), y * own.width * 4);
      }
      return { ...own, raw };
    });
  }

  /** Clears the masked pixels, fills them from around and draws the layer's lines there again */
  private redrawUnderMask(pixels: Uint8Array, left: number, top: number, width: number, height: number, maskStrokes: readonly VectorStroke[], list: readonly VectorStroke[]) {
    const here = (s: VectorStroke) => s.bounds.maxX + FOOTPRINT_PAD >= left && s.bounds.minX - FOOTPRINT_PAD <= left + width
      && s.bounds.maxY + FOOTPRINT_PAD >= top && s.bounds.minY - FOOTPRINT_PAD <= top + height;
    const mask = this.paint(0, width, height, left, top, maskStrokes.filter(here));
    const redraw = this.paint(1, width, height, left, top, list.filter(here));
    const healed = healUnderMask(pixels, mask, redraw, width, height);
    const covered = new Uint32Array(mask.buffer, mask.byteOffset, width * height);
    for (let p = 0; p < covered.length; p++) {
      if (covered[p] === 0) continue;
      const i = p * 4;
      const m = mask[i + 3] / 255;
      const sa = (redraw[i + 3] / 255) * m;
      for (let c = 0; c < 4; c++) {
        const base = healed[i + c] * m + pixels[i + c] * (1 - m);
        const over = c === 3 ? 255 : redraw[i + c];
        pixels[i + c] = Math.round(over * sa + base * (1 - sa));
      }
    }
  }

  private mapStrokes(
    targetRT: VectorTarget,
    layerId: string,
    center: { x: number; y: number },
    radius: number,
    fn: (s: VectorStroke) => VectorStroke
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    const next = list.map((stroke) => {
      const b = stroke.bounds;
      if (center.x + radius < b.minX || center.x - radius > b.maxX || center.y + radius < b.minY || center.y - radius > b.maxY) {
        return stroke;
      }
      const changed = fn(stroke);
      if (changed === stroke) return stroke;
      removed.push(stroke);
      added.push(changed);
      return changed;
    });
    if (removed.length === 0) return EMPTY_EDIT;
    return this.applyEdit(targetRT, layerId, next, removed, added);
  }

  /**
   * Replaces `removed` with `added` on the layer. Only pixels under the old and new lines
   * (their footprint) are cleared; the vectors still there are redrawn inside that footprint.
   * Everything else in the touched tiles (fills, raster paint) is left alone — clearing whole
   * tiles here used to erase the colour next to the line along with it.
   */
  private applyEdit(
    targetRT: VectorTarget,
    layerId: string,
    nextList: VectorStroke[],
    removed: VectorStroke[],
    added: VectorStroke[]
  ): VectorEditResult {
    this.layerStrokes.set(layerId, nextList);
    const area = this.editArea(removed, added);
    if (!area) return { ...EMPTY_EDIT, removed, added };
    const loaded = new Map<string, LayerTile>();
    const dirty = this.redrawTiles(area, nextList, (coords) => {
      for (const tile of this.readTiles(targetRT, coords)) loaded.set(tileKey(tile), tile);
      return loaded;
    });
    this.writeTiles(targetRT, dirty);
    return {
      removed, added,
      beforeTiles: dirty.map((t) => packTile(loaded.get(tileKey(t))!)),
      dirtyTiles: dirty.map(packTile),
      bounds: { minX: area.x, minY: area.y, maxX: area.x + area.w, maxY: area.y + area.h },
    };
  }

  /** Kept between calls: a drag paints dozens of tiles per frame */
  private readonly scratch: CanvasRenderingContext2D[] = [];

  private paint(slot: number, w: number, h: number, x: number, y: number, strokes: VectorStroke[]): Uint8ClampedArray {
    const ctx = this.scratch[slot] ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
      ctx.canvas.width = w;
      ctx.canvas.height = h;
    } else ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(-x, -y);
    for (const s of strokes) renderVectorStrokeToCanvas(ctx, s);
    ctx.restore();
    return ctx.getImageData(0, 0, w, h).data;
  }

  /**
   * Draws one stroke on top of the layer's existing pixels and returns the resulting tiles
   */
  private stampStrokeAndExtractTiles(
    targetRT: VectorTarget,
    stroke: VectorStroke,
    coords: TileCoord[]
  ): TileData[] {
    const x = Math.max(0, Math.floor(stroke.bounds.minX));
    const y = Math.max(0, Math.floor(stroke.bounds.minY));
    const w = Math.min(this.canvasWidth, Math.ceil(stroke.bounds.maxX)) - x;
    const h = Math.min(this.canvasHeight, Math.ceil(stroke.bounds.maxY)) - y;
    if (w <= 0 || h <= 0) return [];

    const patch = document.createElement('canvas');
    if (!(targetRT instanceof RenderTexture)) {
      const size = 512;
      for (let py = y; py < y + h; py += size) {
        for (let px = x; px < x + w; px += size) {
          patch.width = Math.min(size, x + w - px);
          patch.height = Math.min(size, y + h - py);
          const ctx = patch.getContext('2d')!;
          ctx.translate(-px, -py);
          renderVectorStrokeToCanvas(ctx, stroke);
          targetRT.manager.stampCanvasOnLayer(targetRT.layerId, patch, px, py);
        }
      }
      patch.width = patch.height = 0;
      return this.extractTiles(targetRT, coords);
    }
    patch.width = w;
    patch.height = h;
    const ctx = patch.getContext('2d')!;
    ctx.translate(-x, -y);
    renderVectorStrokeToCanvas(ctx, stroke);

    this.tileEngine.stampCanvas(targetRT, patch, x, y);
    return this.extractTiles(targetRT, coords);
  }
}
