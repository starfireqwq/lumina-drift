import { INFINITE_MIN_TILE_COORD, INFINITE_MAX_TILE_COORD } from '@atelier/shared';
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
  applyVectorTaperPreset,
  booleanVectorStrokes,
  setVectorAnchorWidth,
  sampleBezierSegment,
  simplifyVectorStroke,
  TileCoord,
  TileData,
  VectorBoundingBox,
  vectorSimplifyTolerance,
  VectorStroke,
  type VectorBooleanOp,
  type VectorStrokeBrushMeta,
  type VectorTaperPreset,
} from '@atelier/shared';
import { renderVectorBrushStrokeToCanvas } from './vectorBrushRenderer';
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

/** Lines being dragged: the layer shows every step, nothing is sent until `finish` */
export interface VectorLiveEdit {
  readonly layerId: string;
  /** The lines as they are now, in the order they were given at the start */
  update(next: readonly VectorStroke[]): void;
  finish(): VectorEditResult;
  cancel(): void;
}

/** One layer tile, unpacked (premultiplied RGBA) */
interface LayerTile extends TileCoord { width: number; height: number; raw: Uint8Array }

/** The part of one tile a line covers, in canvas pixels */
interface TileArea extends TileCoord { x0: number; y0: number; x1: number; y1: number }

/** The lines as marks of where they are: opaque and slightly wider, for their anti-aliased fringe */
const asMask = (strokes: readonly VectorStroke[]): VectorStroke[] => strokes.map((s) => ({
  ...s, color: '#ffffff', opacity: 1,
  anchors: s.anchors.map((a) => ({ ...a, width: a.width + FOOTPRINT_PAD * 2 })),
}));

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
  let paint = false; // anything besides the lines themselves: without it every gap heals to nothing
  for (let p = 0; p < covered.length; p++) {
    if (covered[p] !== 0) pending.push(p);
    else if (!paint && px[p * 4 + 3] !== 0 && redraw[p * 4 + 3] === 0) paint = true;
  }
  if (pending.length === 0 || !paint) return out;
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

function intersectsArea({ bounds: b }: VectorStroke, x0: number, y0: number, x1: number, y1: number) {
  return b.maxX + 1 >= x0 && b.minX - 1 <= x1 && b.maxY + 1 >= y0 && b.minY - 1 <= y1;
}

/** One immutable stroke snapshot. Store positions so even duplicate IDs retain paint order. */
export class VectorSpatialIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly overflow: number[] = [];
  private readonly marks: Uint32Array;
  private generation = 0;

  constructor(private readonly strokes: readonly VectorStroke[], private readonly cellSize = 256) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Invalid cell size');
    this.marks = new Uint32Array(strokes.length);
    strokes.forEach(({ bounds: b }, i) => {
      if (!this.visit(b.minX - 1, b.minY - 1, b.maxX + 1, b.maxY + 1, key => {
        const bucket = this.cells.get(key);
        if (bucket) bucket.push(i);
        else this.cells.set(key, [i]);
      })) this.overflow.push(i);
    });
  }

  private visit(x0: number, y0: number, x1: number, y1: number, fn: (key: string) => void) {
    const left = Math.floor(x0 / this.cellSize), right = Math.floor(x1 / this.cellSize);
    const top = Math.floor(y0 / this.cellSize), bottom = Math.floor(y1 / this.cellSize);
    // Unsafe cell coordinates can make ++ stop advancing. Bound large queries too.
    if (![left, right, top, bottom].every(Number.isSafeInteger) || left > right || top > bottom
      || (right - left + 1) * (bottom - top + 1) > 1024) return false;
    for (let cy = top; cy <= bottom; cy++) {
      for (let cx = left; cx <= right; cx++) fn(`${cx},${cy}`);
    }
    return true;
  }

  query(x0: number, y0: number, x1: number, y1: number): VectorStroke[] {
    if (++this.generation > 0xffffffff) {
      this.marks.fill(0);
      this.generation = 1;
    }
    const hits: number[] = [];
    const check = (i: number) => {
      if (this.marks[i] === this.generation) return;
      this.marks[i] = this.generation;
      if (intersectsArea(this.strokes[i], x0, y0, x1, y1)) hits.push(i);
    };
    if (!this.visit(x0, y0, x1, y1, key => this.cells.get(key)?.forEach(check))) {
      return this.strokes.filter(s => intersectsArea(s, x0, y0, x1, y1));
    }
    this.overflow.forEach(check);
    return hits.sort((a, b) => a - b).map(i => this.strokes[i]);
  }
}

export class VectorEngine {
  private tileEngine: TileEngine;
  public setInfiniteMode(enabled: boolean) { this.tileEngine.infiniteMode = enabled; }
  private get worldMin() { return this.tileEngine.infiniteMode ? INFINITE_MIN_TILE_COORD * this.tileEngine.tileSize : 0; }
  private get worldRight() { return this.tileEngine.infiniteMode ? (INFINITE_MAX_TILE_COORD + 1) * this.tileEngine.tileSize : this.canvasWidth; }
  private get worldBottom() { return this.tileEngine.infiniteMode ? (INFINITE_MAX_TILE_COORD + 1) * this.tileEngine.tileSize : this.canvasHeight; }

  private canvasWidth: number;
  private canvasHeight: number;

  // layerId -> list of vector strokes
  private layerStrokes = new Map<string, VectorStroke[]>();
  private spatialIndexCache = new WeakMap<readonly VectorStroke[], VectorSpatialIndex>();
  /** Per-stroke rendered tile LRU cache (keyed by strokeId + revision + area) so editing one stroke reuses neighbours */
  private strokeTileCache = new Map<string, Uint8ClampedArray>();
  private strokeTileCacheBytes = 0;
  private static readonly MAX_STROKE_CACHE_BYTES = 128 * 1024 * 1024;

  private strokeRevisionKey(s: VectorStroke): string {
    const b = s.brush ? `${s.brush.brushId}:${s.brush.seed}:${JSON.stringify(s.brush.snapshot ?? {})}` : 'plain';
    const first = s.anchors[0];
    const last = s.anchors[s.anchors.length - 1];
    return `${s.id}|${s.color}|${s.opacity}|${s.baseWidth}|${s.taperPreset ?? ''}|${s.closed ? 1 : 0}|${s.anchors.length}|${s.holes?.length ?? 0}|${s.fillColor ?? ''}|${first?.x ?? 0},${first?.y ?? 0},${first?.width ?? 0}|${last?.x ?? 0},${last?.y ?? 0},${last?.width ?? 0}|${s.bounds.minX},${s.bounds.minY},${s.bounds.maxX},${s.bounds.maxY}|${b}`;
  }

  private evictStrokeCacheForIds(ids: Iterable<string>) {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;
    for (const [key, buf] of this.strokeTileCache) {
      const strokeId = key.slice(0, key.indexOf('|'));
      if (idSet.has(strokeId)) {
        this.strokeTileCacheBytes -= buf.byteLength;
        this.strokeTileCache.delete(key);
      }
    }
  }

  public clearStrokeTileCache() {
    this.strokeTileCache.clear();
    this.strokeTileCacheBytes = 0;
  }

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

  public getStrokes(layerId: string): VectorStroke[] {
    return this.layerStrokes.get(layerId) || [];
  }

  public setStrokes(layerId: string, strokes: VectorStroke[]) {
    this.layerStrokes.set(layerId, [...strokes]);
  }

  /** Applies (or clears) a deterministic brush binding on selected strokes or the entire layer. */
  public async applyBrushToStrokes(
    targetRT: VectorTarget,
    layerId: string,
    strokeIds: readonly string[] | null,
    brush: VectorStrokeBrushMeta | undefined,
    onProgress?: (done: number, total: number) => void,
  ): Promise<VectorEditResult> {
    const list = this.getStrokes(layerId);
    const filter = strokeIds && strokeIds.length > 0 ? new Set(strokeIds) : null;
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    const nextList = list.map((s) => {
      if (filter && !filter.has(s.id)) return s;
      const changed: VectorStroke = { ...s, brush: brush ? { ...brush, snapshot: brush.snapshot ? { ...brush.snapshot } : undefined } : undefined };
      removed.push(s);
      added.push(changed);
      return changed;
    });
    if (removed.length === 0) return EMPTY_EDIT;
    this.evictStrokeCacheForIds(removed.map((s) => s.id));
    this.layerStrokes.set(layerId, nextList);
    const area = this.editArea(removed, added);
    if (!area) return { ...EMPTY_EDIT, removed, added };
    const loaded = new Map<string, LayerTile>();
    const dirty: LayerTile[] = [];
    const chunkSize = 12;
    const total = area.coords.length;
    for (let i = 0; i < total; i += chunkSize) {
      const slice = area.coords.slice(i, i + chunkSize);
      const batch = this.redrawTiles({ coords: slice, mask: area.mask }, nextList, (coords) => {
        for (const tile of this.readTiles(targetRT, coords)) loaded.set(tileKey(tile), tile);
        return loaded;
      });
      dirty.push(...batch);
      this.writeTiles(targetRT, batch);
      onProgress?.(Math.min(total, i + chunkSize), total);
      if (i + chunkSize < total) await new Promise<void>((r) => setTimeout(r, 0));
    }
    return {
      removed, added,
      beforeTiles: dirty.map((t) => packTile(loaded.get(tileKey(t))!)),
      dirtyTiles: dirty.map(packTile),
      bounds: { minX: area.x, minY: area.y, maxX: area.x + area.w, maxY: area.y + area.h },
    };
  }

  /** Applies a start/end taper preset onto selected strokes or the entire layer. */
  public applyTaperToStrokes(
    targetRT: VectorTarget,
    layerId: string,
    strokeIds: readonly string[] | null,
    preset: VectorTaperPreset,
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const filter = strokeIds && strokeIds.length > 0 ? new Set(strokeIds) : null;
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    const nextList = list.map((s) => {
      if (filter && !filter.has(s.id)) return s;
      const changed = applyVectorTaperPreset(s, preset);
      if (changed === s) return s;
      removed.push(s);
      added.push(changed);
      return changed;
    });
    if (removed.length === 0) return EMPTY_EDIT;
    this.evictStrokeCacheForIds(removed.map((s) => s.id));
    return this.applyEdit(targetRT, layerId, nextList, removed, added);
  }

  /** Updates a single anchor's local width and re-renders only its affected tiles. */
  public setAnchorWidth(
    targetRT: VectorTarget,
    layerId: string,
    strokeId: string,
    anchorIndex: number,
    width: number,
    falloffAnchors = 0,
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const target = list.find((s) => s.id === strokeId);
    if (!target) return EMPTY_EDIT;
    const changed = setVectorAnchorWidth(target, anchorIndex, width, falloffAnchors);
    if (changed === target) return EMPTY_EDIT;
    this.evictStrokeCacheForIds([strokeId]);
    const nextList = list.map((s) => (s.id === strokeId ? changed : s));
    return this.applyEdit(targetRT, layerId, nextList, [target], [changed]);
  }

  /** Order 23: Applies a closed-path boolean op (union/subtract/intersect/exclude) onto selected strokes. */
  public applyBooleanOp(
    targetRT: VectorTarget,
    layerId: string,
    strokeIds: readonly string[],
    op: VectorBooleanOp,
    preserveGroup = true,
  ): VectorEditResult {
    const list = this.getStrokes(layerId);
    const idSet = new Set(strokeIds);
    const subjects = list.filter((s) => idSet.has(s.id) && s.closed && s.anchors.length >= 3);
    if (subjects.length < 2) return EMPTY_EDIT;
    const { strokes: produced } = booleanVectorStrokes(subjects, op, { preserveGroup });
    if (produced.length === 0) return EMPTY_EDIT;
    const removedIds = subjects.map((s) => s.id);
    this.evictStrokeCacheForIds(removedIds);
    return this.replaceStrokes(targetRT, layerId, removedIds, produced);
  }

  /** Order 23: Restores original source paths from an editable boolean group. */
  public expandBooleanGroup(targetRT: VectorTarget, layerId: string, groupId: string): VectorEditResult {
    const list = this.getStrokes(layerId);
    const members = list.filter((s) => s.booleanGroup?.groupId === groupId);
    const host = members.find((s) => (s.booleanGroup?.sources.length ?? 0) > 0);
    if (!host?.booleanGroup) return EMPTY_EDIT;
    const removedIds = list.filter((s) => s.id === host.id || s.booleanGroup?.groupId === groupId).map((s) => s.id);
    const restored = host.booleanGroup.sources.map((s) => ({ ...s }));
    this.evictStrokeCacheForIds(removedIds);
    return this.replaceStrokes(targetRT, layerId, removedIds, restored);
  }

  /** Order 23: Commits an editable boolean group permanently, dropping source history. */
  public commitBooleanGroup(targetRT: VectorTarget, layerId: string, groupId: string): VectorEditResult {
    const list = this.getStrokes(layerId);
    const removed: VectorStroke[] = [];
    const added: VectorStroke[] = [];
    for (const s of list) {
      if (s.booleanGroup?.groupId === groupId) {
        removed.push(s);
        const { booleanGroup: _dropped, ...plain } = s;
        added.push(plain);
      }
    }
    if (removed.length === 0) return EMPTY_EDIT;
    this.evictStrokeCacheForIds(removed.map((s) => s.id));
    return this.replaceStrokes(targetRT, layerId, removed.map((s) => s.id), added);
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
    const areas = this.tilesUnder([stroke]);
    const under = this.readTiles(targetRT, areas);
    this.addStroke(layerId, stroke);
    const drawn = under.map((tile, i) => {
      const next = { ...tile, raw: tile.raw.slice() };
      this.drawOver(tile, next, areas[i], [stroke]);
      return next;
    });
    this.writeAreas(targetRT, drawn.map((tile, i) => ({ area: areas[i], tile })));
    return { stroke, beforeTiles: under.map(packTile), dirtyTiles: drawn.map(packTile), bounds: stroke.bounds };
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
   * Starts dragging lines. While they are held, only the pixels that changed since the last step are
   * drawn again, over the tiles as they are without them. `finish` works the result out from the
   * pixels before the drag, so paint under the line is as it was wherever the line only passed by.
   */
  public startLiveEdit(manager: LayerManager, layerId: string, originals: readonly VectorStroke[]): VectorLiveEdit {
    // Looked up every time: the layer's texture can be replaced while the line is held
    const target = () => this.targetForLayer(manager, layerId);
    const list = this.getStrokes(layerId);
    const order = new Map(originals.map((s, i) => [s.id, i]));
    const swap = (strokes: readonly VectorStroke[], lines: readonly VectorStroke[]) => strokes.map((s) => lines[order.get(s.id) ?? -1] ?? s);
    const at = Math.max(0, list.findIndex((s) => order.has(s.id)));
    const below = list.slice(0, at);
    const lifted = asMask(list.slice(at)); // drawn again on every step: the lines and what is over them
    const base = new Map<string, LayerTile>();
    const load = (coords: readonly TileCoord[]) => {
      for (const tile of this.readTiles(target(), coords.filter((c) => !base.has(tileKey(c))))) base.set(tileKey(tile), tile);
      return base;
    };
    /** Touched tiles: without the line and what is over it, and as shown now */
    const touched = new Map<string, { under: LayerTile; shown: LayerTile }>();
    let current = originals;
    const update = (next: readonly VectorStroke[]) => {
      const parts = next.flatMap((s, i) => changedParts(current[i], s) ?? []);
      current = next;
      const now = swap(list, next);
      this.layerStrokes.set(layerId, now);
      if (parts.length === 0) return;
      const over = now.slice(at);
      const areas = this.tilesUnder(asMask(parts));
      for (const under of this.redrawTiles({ coords: areas.filter((c) => !touched.has(tileKey(c))), mask: lifted }, below, load)) {
        touched.set(tileKey(under), { under, shown: { ...under, raw: base.get(tileKey(under))!.raw.slice() } });
      }
      this.writeAreas(target(), areas.map((area) => {
        const { under, shown } = touched.get(tileKey(area))!;
        this.drawOver(under, shown, area, over);
        return { area, tile: shown };
      }));
    };
    const restore = (except?: ReadonlySet<string>) => [...touched.keys()].filter((key) => !except?.has(key)).map((key) => base.get(key)!);
    return {
      layerId,
      update,
      finish: () => {
        const removed = originals.filter((s, i) => s !== current[i]);
        const added = current.filter((s, i) => s !== originals[i]);
        if (added.length === 0) return EMPTY_EDIT;
        const area = this.editArea(removed, added);
        const drawn = area ? this.redrawTiles(area, this.getStrokes(layerId), load) : [];
        this.writeTiles(target(), [...drawn, ...restore(new Set(drawn.map(tileKey)))]);
        return {
          removed, added,
          beforeTiles: drawn.map((tile) => packTile(base.get(tileKey(tile))!)),
          dirtyTiles: drawn.map(packTile),
          bounds: {
            minX: Math.min(...added.map((s) => s.bounds.minX)), minY: Math.min(...added.map((s) => s.bounds.minY)),
            maxX: Math.max(...added.map((s) => s.bounds.maxX)), maxY: Math.max(...added.map((s) => s.bounds.maxY)),
          },
        };
      },
      cancel: () => {
        if (manager.getLayerItem(layerId)) this.writeTiles(target(), restore());
        touched.clear();
        this.layerStrokes.set(layerId, swap(this.getStrokes(layerId), originals));
      },
    };
  }

  /** Draws lines over one part of `under` into `shown` */
  private drawOver(under: LayerTile, shown: LayerTile, { x0, y0, x1, y1 }: TileArea, strokes: readonly VectorStroke[]) {
    const { tileSize } = this.tileEngine;
    const w = x1 - x0, h = y1 - y0;
    let near: VectorStroke[];
    if (strokes.length < 16) {
      near = strokes.filter(s => intersectsArea(s, x0, y0, x1, y1));
    } else {
      let index = this.spatialIndexCache.get(strokes);
      if (!index) {
        index = new VectorSpatialIndex(strokes);
        this.spatialIndexCache.set(strokes, index);
      }
      near = index.query(x0, y0, x1, y1);
    }
    const over = near.length > 0 ? this.paint(1, w, h, x0, y0, near) : null;
    for (let y = 0; y < h; y++) {
      const row = ((y0 - under.row * tileSize + y) * under.width + x0 - under.col * tileSize) * 4;
      shown.raw.set(under.raw.subarray(row, row + w * 4), row);
      if (!over) continue;
      for (let x = 0; x < w; x++) {
        const from = (y * w + x) * 4;
        const alpha = over[from + 3];
        if (alpha === 0) continue;
        const to = row + x * 4, a = alpha / 255;
        if (alpha === 255) {
          for (let c = 0; c < 4; c++) shown.raw[to + c] = over[from + c];
          continue;
        }
        for (let c = 0; c < 3; c++) shown.raw[to + c] = Math.round(over[from + c] * a + under.raw[to + c] * (1 - a));
        shown.raw[to + 3] = Math.round(alpha + under.raw[to + 3] * (1 - a));
      }
    }
  }

  /** Puts parts of tiles on the layer while a line is held */
  private writeAreas(target: VectorTarget, areas: ReadonlyArray<{ area: TileArea; tile: LayerTile }>) {
    if (areas.length === 0) return;
    if (!(target instanceof RenderTexture)) {
      target.manager.applyTiles(target.layerId, areas.map(({ tile: { col, row, width, height, raw } }) => ({ col, row, width, height, compression: 'raw' as const, data: raw })));
      return;
    }
    const { tileSize } = this.tileEngine;
    for (const { area: { x0, y0, x1, y1 }, tile } of areas) {
      const w = x1 - x0, h = y1 - y0;
      const px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        const row = ((y0 - tile.row * tileSize + y) * tile.width + x0 - tile.col * tileSize) * 4;
        px.set(tile.raw.subarray(row, row + w * 4), y * w * 4);
      }
      this.tileEngine.writeRegion(target, x0, y0, w, h, px);
    }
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
    const x = Math.max(this.worldMin, Math.floor(minX - FOOTPRINT_PAD));
    const y = Math.max(this.worldMin, Math.floor(minY - FOOTPRINT_PAD));
    const w = Math.min(this.worldRight, Math.ceil(maxX + FOOTPRINT_PAD)) - x;
    const h = Math.min(this.worldBottom, Math.ceil(maxY + FOOTPRINT_PAD)) - y;
    if (!(w > 0 && h > 0)) return null;
    // Where the edited lines were / will be (opaque, slightly wider for the AA fringe)
    const mask = asMask(footprint);
    return { x, y, w, h, mask, coords: this.tilesUnder(mask) };
  }

  /** The tiles these lines cross and which part of them: a long diagonal leaves most of its bounding box alone */
  private tilesUnder(strokes: readonly VectorStroke[]): TileArea[] {
    const { tileSize } = this.tileEngine;
    const cols = Math.ceil(this.worldRight / tileSize);
    const rows = Math.ceil(this.worldBottom / tileSize);
    const out = new Map<string, TileArea>();
    const add = (x: number, y: number, r: number) => {
      for (let row = Math.max(this.worldMin / tileSize, Math.floor((y - r) / tileSize)); row <= Math.min(rows - 1, Math.floor((y + r) / tileSize)); row++) {
        for (let col = Math.max(this.worldMin / tileSize, Math.floor((x - r) / tileSize)); col <= Math.min(cols - 1, Math.floor((x + r) / tileSize)); col++) {
          const key = `${col}_${row}`, was = out.get(key);
          const x0 = Math.max(col * tileSize, Math.floor(x - r)), x1 = Math.min(this.worldRight, (col + 1) * tileSize, Math.ceil(x + r) + 1);
          const y0 = Math.max(row * tileSize, Math.floor(y - r)), y1 = Math.min(this.worldBottom, (row + 1) * tileSize, Math.ceil(y + r) + 1);
          if (!was) out.set(key, { col, row, x0, y0, x1, y1 });
          else {
            was.x0 = Math.min(was.x0, x0);
            was.y0 = Math.min(was.y0, y0);
            was.x1 = Math.max(was.x1, x1);
            was.y1 = Math.max(was.y1, y1);
          }
        }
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
      width: Math.min(tileSize, this.worldRight - col * tileSize), height: Math.min(tileSize, this.worldBottom - row * tileSize),
    });
    if (!(target instanceof RenderTexture)) {
      return coords.map((c) => {
        const { width, height } = size(c);
        return { col: c.col, row: c.row, width, height, raw: target.manager.readTileSync(target.layerId, c.col, c.row, 'after') ?? new Uint8Array(width * height * 4) };
      });
    }
    // One read from the graphics card for each row of tiles
    const rows = new Map<number, TileCoord[]>();
    const found = new Map<string, LayerTile>();
    for (const c of coords) rows.set(c.row, [...(rows.get(c.row) ?? []), c]);
    for (const [row, cells] of rows) {
      const left = Math.min(...cells.map((c) => c.col)) * tileSize;
      const last = size({ col: Math.max(...cells.map((c) => c.col)), row });
      const width = Math.max(...cells.map((c) => c.col)) * tileSize + last.width - left;
      const strip = this.tileEngine.readRegion(target, left, row * tileSize, width, last.height);
      for (const c of cells) {
        const tile = size(c);
        const raw = new Uint8Array(tile.width * tile.height * 4);
        for (let y = 0; y < tile.height; y++) {
          const at = (y * width + c.col * tileSize - left) * 4;
          raw.set(strip.subarray(at, at + tile.width * 4), y * tile.width * 4);
        }
        found.set(tileKey(c), { col: c.col, row: c.row, ...tile, raw });
      }
    }
    return coords.map((c) => found.get(tileKey(c))!); // in the order asked for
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
      const left = Math.max(this.worldMin, c.col * tileSize - pad);
      const top = Math.max(this.worldMin, c.row * tileSize - pad);
      const right = Math.min(this.worldRight, (c.col + 1) * tileSize + pad);
      const bottom = Math.min(this.worldBottom, (c.row + 1) * tileSize + pad);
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
    const marks = maskStrokes.filter(here);
    if (marks.length === 0) return;
    const mask = this.paint(0, width, height, left, top, marks);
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
    if (ctx.canvas.width < w || ctx.canvas.height < h) {
      ctx.canvas.width = Math.max(w, ctx.canvas.width);
      ctx.canvas.height = Math.max(h, ctx.canvas.height);
    } else ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(-x, -y);
    for (const s of strokes) {
      if (s.brush) {
        const key = `${this.strokeRevisionKey(s)}@${x},${y},${w},${h}`;
        let cached = this.strokeTileCache.get(key);
        if (!cached) {
          const single = this.scratch[slot + 4] ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
          if (single.canvas.width < w || single.canvas.height < h) {
            single.canvas.width = Math.max(w, single.canvas.width);
            single.canvas.height = Math.max(h, single.canvas.height);
          } else single.clearRect(0, 0, w, h);
          single.save();
          single.translate(-x, -y);
          renderVectorBrushStrokeToCanvas(single, s, { x, y, w, h });
          single.restore();
          cached = new Uint8ClampedArray(single.getImageData(0, 0, w, h).data);
          while (this.strokeTileCacheBytes + cached.byteLength > VectorEngine.MAX_STROKE_CACHE_BYTES && this.strokeTileCache.size > 0) {
            const oldestKey = this.strokeTileCache.keys().next().value;
            if (!oldestKey) break;
            const oldest = this.strokeTileCache.get(oldestKey)!;
            this.strokeTileCacheBytes -= oldest.byteLength;
            this.strokeTileCache.delete(oldestKey);
          }
          this.strokeTileCache.set(key, cached);
          this.strokeTileCacheBytes += cached.byteLength;
        } else {
          // LRU bump
          this.strokeTileCache.delete(key);
          this.strokeTileCache.set(key, cached);
        }
        const imgData = ctx.getImageData(0, 0, w, h);
        const dst = imgData.data;
        for (let i = 0; i < dst.length; i += 4) {
          const sa = cached[i + 3] / 255;
          if (sa <= 0) continue;
          const da = dst[i + 3] / 255;
          const oa = sa + da * (1 - sa);
          if (oa <= 0) continue;
          dst[i] = Math.round((cached[i] * sa + dst[i] * da * (1 - sa)) / oa);
          dst[i + 1] = Math.round((cached[i + 1] * sa + dst[i + 1] * da * (1 - sa)) / oa);
          dst[i + 2] = Math.round((cached[i + 2] * sa + dst[i + 2] * da * (1 - sa)) / oa);
          dst[i + 3] = Math.round(oa * 255);
        }
        ctx.putImageData(imgData, 0, 0);
      } else {
        renderVectorBrushStrokeToCanvas(ctx, s, { x, y, w, h });
      }
    }
    ctx.restore();
    return ctx.getImageData(0, 0, w, h).data;
  }
}
