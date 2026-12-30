import {
  compressTileBuffer,
  mergeUndoPixels,
  RemovedLayer,
  ScopedUndoOp,
  SelectionSnapshot,
  TileData,
  tileToRgba,
} from '@atelier/shared';
import { computeDefaultUndoMemoryBudgetBytes } from './gpuProfile';

export const ONLINE_UNDO_LIMIT = 30;
export const OFFLINE_UNDO_LIMIT = 100;
export const MIN_RETAINED_UNDO_STEPS = 5;

export interface UndoMemoryStats {
  usedBytes: number;
  sharedSavedBytes: number;
  uniqueUsedBytes: number;
  undoBytes: number;
  redoBytes: number;
  budgetBytes: number;
  undoSteps: number;
  redoSteps: number;
  utilization: number;
}

export interface EmergencyTrimResult {
  freedBytes: number;
  remainingBytes: number;
  droppedOps: number;
}

// Only finalized snapshot payloads are shared. Edits must replace a tile or copy its bytes first.
export function shareImmutableUndoTileBuffers(previousOp: ScopedUndoOp | undefined, nextOp: ScopedUndoOp): number {
  let saved = 0;
  function share(source: TileData[], target: TileData[]) {
    if (!source.length || !target.length) return;
    const index = new Map<string, TileData>();
    for (const tile of source) index.set(`${tile.col}_${tile.row}`, tile);
    for (const tile of target) {
      const prev = index.get(`${tile.col}_${tile.row}`);
      if (!prev || prev.width !== tile.width || prev.height !== tile.height ||
          prev.compression !== tile.compression || prev.bitDepth !== tile.bitDepth) continue;
      const a = prev.data, b = tile.data;
      if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) ||
          a === b || a.byteLength !== b.byteLength) continue;
      let i = 0;
      while (i < a.length && a[i] === b[i]) i++;
      if (i !== a.length) continue;
      tile.data = a;
      saved += b.byteLength;
    }
  }
  if (previousOp && previousOp.layerId === nextOp.layerId) share(previousOp.afterTiles, nextOp.beforeTiles);
  share(nextOp.beforeTiles, nextOp.afterTiles);
  return saved;
}

function estimateTileDataBytes(tile: TileData | undefined): number {
  if (!tile) return 0;
  const payloadBytes = typeof tile.data === 'string'
    ? tile.data.length * 2
    : (tile.data?.byteLength ?? tile.byteLength ?? 0);
  return payloadBytes + 64;
}

function estimateTileListBytes(tiles?: readonly TileData[]): number {
  if (!tiles?.length) return 0;
  let total = 32;
  for (let i = 0; i < tiles.length; i++) total += estimateTileDataBytes(tiles[i]);
  return total;
}

function estimateSelectionBytes(sel?: SelectionSnapshot | null): number {
  if (!sel) return 0;
  return (sel.data?.byteLength ?? 0) + 96;
}

function estimateVectorStrokeBytes(stroke: any): number {
  if (!stroke || typeof stroke !== 'object') return 0;
  const pts = Array.isArray(stroke.points) ? stroke.points.length : 0;
  return 256 + pts * 48;
}

function estimateRemovedLayerBytes(removed?: RemovedLayer): number {
  if (!removed) return 0;
  let total = 256 + estimateTileListBytes(removed.tiles);
  if (removed.mask) total += 128 + estimateTileListBytes(removed.mask.tiles);
  if (removed.strokes?.length) {
    for (const s of removed.strokes) total += estimateVectorStrokeBytes(s);
  }
  if (removed.children?.length) {
    for (const child of removed.children) total += estimateRemovedLayerBytes(child);
  }
  return total;
}

export function estimateScopedUndoOpBytes(op: ScopedUndoOp): number {
  let total = 256;
  total += estimateTileListBytes(op.beforeTiles);
  total += estimateTileListBytes(op.afterTiles);
  total += estimateTileListBytes(op.inkTiles);
  total += estimateRemovedLayerBytes(op.layerRemoved);
  total += estimateSelectionBytes(op.selectionBefore);
  total += estimateSelectionBytes(op.selectionAfter);
  if (op.vectorStroke) total += estimateVectorStrokeBytes(op.vectorStroke);
  if (op.vectorAddedStrokes?.length) {
    for (const s of op.vectorAddedStrokes) total += estimateVectorStrokeBytes(s);
  }
  if (op.vectorRemovedStrokes?.length) {
    for (const s of op.vectorRemovedStrokes) total += estimateVectorStrokeBytes(s);
  }
  if (op.foreign) {
    for (const mask of op.foreign.values()) total += (mask?.byteLength ?? 0) + 48;
  }
  if (op.layoutBefore) total += (op.layoutBefore.length + (op.layoutAfter?.length ?? 0)) * 160;
  if (op.sceneAfter !== undefined) total += (JSON.stringify(op.sceneBefore ?? null).length + JSON.stringify(op.sceneAfter).length) * 2;
  if (op.paint3d) total += op.paint3d.bytes;
  if (op.ruler) total += (JSON.stringify(op.ruler.before).length + JSON.stringify(op.ruler.after).length) * 2;
  if (op.storyboard) total += (JSON.stringify(op.storyboard.before).length + JSON.stringify(op.storyboard.after).length) * 2;
  if (op.savedSelections) {
    // The two lists share all but what changed
    const { before, after } = op.savedSelections;
    for (const s of before) if (!after.includes(s)) total += s.snapshot.data.byteLength;
    for (const s of after) if (!before.includes(s)) total += s.snapshot.data.byteLength;
  }
  if (op.canvasSize?.cut) total += op.canvasSize.cut.bytes;
  if (op.metaBefore !== undefined) total += 128;
  if (op.metaAfter !== undefined) total += 128;
  op.estimatedBytes = total;
  return total;
}

interface ForeignEdit {
  seq: number;
  active: boolean;
}

interface ForeignTileEdit {
  edit: ForeignEdit;
  changed: Uint8Array;
  ink?: { source: TileData; before: TileData; after: TileData };
}

/** Premultiplied source-over. The saved pair preserves the GPU's per-dab rounding on its original base. */
function paintOver(source: DataView, offset: number, base: number) {
  const ink = source.getUint32(offset);
  if (!base || (ink & 255) === 255) return ink;
  const invAlpha = (255 - (ink & 255)) / 255;
  let pixel = 0;
  for (const shift of [24, 16, 8, 0]) {
    const value = (ink >>> shift & 255) + Math.round((base >>> shift & 255) * invAlpha);
    pixel |= Math.min(255, value) << shift;
  }
  return pixel >>> 0;
}

const viewOf = (pixels: Uint8Array) => new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
const viewOfTile = (tile: TileData) => viewOf(tileToRgba(tile));

/** History panel labels: `t.history.ops[labelKey]` */
export const UNDO_LABEL_KEYS = [
  'stroke', 'vector', 'text', 'fill', 'smartFill', 'filter', 'adjustment', 'transform', 'selection',
  'layerCreate', 'layerDelete', 'layerProps', 'layerOrder', 'snapshot', 'scene3d', 'pixelEdit', 'plugin', 'timeline', 'paper', 'paint3d', 'canvasSize', 'ruler', 'swatches', 'edit',
] as const;
export type UndoLabelKey = typeof UNDO_LABEL_KEYS[number];

const hasTiles = (op: ScopedUndoOp) => op.beforeTiles.length > 0 || op.afterTiles.length > 0;

/** The history label of an op from what it holds (ops do not carry a translated text themselves) */
export function deriveUndoLabelKey(op: ScopedUndoOp): UndoLabelKey {
  if (op.layerCreated || op.opType === 'LAYER_CREATE' || op.opType === 'PLUGIN_LAYER_CREATE') return 'layerCreate';
  if (op.layerRemoved || op.opType === 'LAYER_DELETE') return 'layerDelete';
  switch (op.opType) {
    case 'FILL': return 'fill';
    case 'SMART_FILL': return 'smartFill';
    case 'FILTER': return 'filter';
    case 'ADJUSTMENT': return 'adjustment';
    case 'TRANSFORM': return 'transform';
    case 'SELECTION':
    case 'SAVED_SELECTIONS':
    case 'PLUGIN_SELECTION': return 'selection';
    case 'LAYER_PROPS': return 'layerProps';
    case 'LAYER_ORDER': return 'layerOrder';
    case 'SCENE3D': return 'scene3d';
    case 'PAPER': return 'paper';
    case 'RULER': return 'ruler';
    case 'SWATCHES': return 'swatches';
    case 'PAINT3D': return 'paint3d';
    case 'CANVAS_SIZE': return 'canvasSize';
    case 'TILE_PATCH': return 'pixelEdit';
    case 'PLUGIN_PIXEL_EDIT': return 'plugin';
    case 'PLUGIN_TIMELINE': return 'timeline';
    default: break;
  }
  if (op.vectorStroke || op.vectorAddedStrokes?.length || op.vectorRemovedStrokes?.length) return 'vector';
  if (op.metaAfter?.text || op.metaBefore?.text) return 'text';
  if (op.propsAfter && !hasTiles(op)) return 'layerProps';
  if (op.selectionAfter !== undefined && !hasTiles(op)) return 'selection';
  return op.opType === 'STROKE' ? 'stroke' : 'edit';
}

/** One logical step (a single op or a contiguous groupId run) as the history panel lists it */
export interface UndoHistoryEntry {
  /** opId of the step's first op: stays the same while the step moves between the stacks */
  id: string;
  labelKey: string;
  layerName: string | null;
  layerId: string;
  /** Time of the step's last op */
  timestamp: number;
  bytes: number;
  opCount: number;
  desc: string | null;
}

export interface UndoHistorySnapshot {
  revision: number;
  /** Applied steps, oldest first (the last one is the current state) */
  undo: UndoHistoryEntry[];
  /** Undone steps, the next redo first */
  redo: UndoHistoryEntry[];
  memory: UndoMemoryStats;
}

export class ScopedUndoManager {
  private undoStack: ScopedUndoOp[] = [];
  private redoStack: ScopedUndoOp[] = [];
  private foreignEdits = new Map<string, ForeignEdit>();
  private foreignTiles = new WeakMap<ScopedUndoOp, Map<string, ForeignTileEdit[]>>();
  private originalTiles = new WeakMap<ScopedUndoOp, Map<string, { before: TileData; after: TileData }>>();
  private maxStackSize: number;
  private maxByteBudget: number;
  private activeGroup: { id: string; depth: number } | null = null;
  private revision = 0;
  private listeners = new Set<() => void>();
  private layerNameOf: ((layerId: string) => string | null | undefined) | null = null;

  /** Bumps on every change of the stacks (useSyncExternalStore snapshot for the history panel) */
  public readonly getRevision = () => this.revision;

  public readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private changed() {
    this.revision++;
    for (const listener of [...this.listeners]) {
      try { listener(); } catch (error) { console.warn('[ScopedUndo] history listener failed:', error); }
    }
  }

  /** Names pushed ops after their layer (the history panel shows the name the layer had then) */
  public setLayerNameResolver(resolver: ((layerId: string) => string | null | undefined) | null) {
    this.layerNameOf = resolver;
  }

  constructor(
    maxStackSize: number = ONLINE_UNDO_LIMIT,
    maxByteBudget: number = computeDefaultUndoMemoryBudgetBytes(),
  ) {
    this.maxStackSize = maxStackSize;
    this.maxByteBudget = Math.max(1024 * 1024, Math.floor(maxByteBudget));
  }

  public setMaxStackSize(size: number) {
    this.maxStackSize = Math.max(MIN_RETAINED_UNDO_STEPS, Math.min(100, size));
    this.trimStacks();
  }

  public getMaxByteBudget(): number {
    return this.maxByteBudget;
  }

  public setMaxByteBudget(bytes: number): number {
    if (!Number.isFinite(bytes) || bytes <= 0) return 0;
    this.maxByteBudget = Math.max(1024 * 1024, Math.floor(bytes));
    const freed = this.trimToByteBudget(this.maxByteBudget);
    this.changed(); // the budget the history panel shows
    return freed;
  }

  private getOpBytes(op: ScopedUndoOp): number {
    const base = typeof op.estimatedBytes === 'number' && Number.isFinite(op.estimatedBytes) && op.estimatedBytes > 0
      ? op.estimatedBytes
      : estimateScopedUndoOpBytes(op);
    let extra = 0;
    const foreignMap = this.foreignTiles.get(op);
    if (foreignMap) {
      for (const entries of foreignMap.values()) {
        for (const entry of entries) {
          extra += (entry.changed?.byteLength ?? 0) + 48;
          if (entry.ink) {
            extra += estimateTileDataBytes(entry.ink.source)
              + estimateTileDataBytes(entry.ink.before)
              + estimateTileDataBytes(entry.ink.after);
          }
        }
      }
    }
    const origMap = this.originalTiles.get(op);
    if (origMap) {
      for (const pair of origMap.values()) {
        extra += estimateTileDataBytes(pair.before) + estimateTileDataBytes(pair.after);
      }
    }
    return base + extra;
  }

  private releaseOp(op: ScopedUndoOp): number {
    const freed = this.getOpBytes(op);
    op.beforeTiles = [];
    op.afterTiles = [];
    op.inkTiles = undefined;
    op.paint3d = undefined;
    op.canvasSize = undefined;
    op.savedSelections = undefined;
    op.layerRemoved = undefined;
    op.selectionBefore = undefined;
    op.selectionAfter = undefined;
    op.vectorStroke = undefined;
    op.vectorAddedStrokes = undefined;
    op.vectorRemovedStrokes = undefined;
    op.foreign = undefined;
    op.estimatedBytes = 0;
    this.foreignTiles.delete(op);
    this.originalTiles.delete(op);
    return freed;
  }

  private shiftLogicalGroup(stack: ScopedUndoOp[]): { freedBytes: number; droppedOps: number } {
    if (stack.length === 0) return { freedBytes: 0, droppedOps: 0 };
    const gid = stack[0].groupId || undefined;
    let freedBytes = 0;
    let droppedOps = 0;
    do {
      const dropped = stack.shift();
      if (dropped) {
        freedBytes += this.releaseOp(dropped);
        droppedOps++;
      }
    } while (gid && stack.length > 0 && stack[0].groupId === gid);
    return { freedBytes, droppedOps };
  }

  public getUndoBytes(): number {
    let total = 0;
    for (let i = 0; i < this.undoStack.length; i++) total += this.getOpBytes(this.undoStack[i]);
    return total;
  }

  public getRedoBytes(): number {
    let total = 0;
    for (let i = 0; i < this.redoStack.length; i++) total += this.getOpBytes(this.redoStack[i]);
    return total;
  }

  public getTotalBytes(): number {
    return this.getUndoBytes() + this.getRedoBytes();
  }

  public getMemoryStats(): UndoMemoryStats {
    const undoBytes = this.getUndoBytes();
    const redoBytes = this.getRedoBytes();
    const usedBytes = undoBytes + redoBytes;
    // Recount live references after eviction, rebase or a move between stacks.
    const seen = new Set<Uint8Array>();
    let sharedSavedBytes = 0;
    const count = ({ data }: TileData) => {
      if (!(data instanceof Uint8Array)) return;
      if (seen.has(data)) sharedSavedBytes += data.byteLength;
      else seen.add(data);
    };
    const countRemoved = (layer: RemovedLayer) => {
      layer.tiles?.forEach(count);
      layer.mask?.tiles?.forEach(count);
      layer.children?.forEach(countRemoved);
    };
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const op of stack) {
        op.beforeTiles.forEach(count);
        op.afterTiles.forEach(count);
        op.inkTiles?.forEach(count);
        if (op.layerRemoved) countRemoved(op.layerRemoved);
      }
    }
    return {
      usedBytes,
      sharedSavedBytes,
      uniqueUsedBytes: Math.max(0, usedBytes - sharedSavedBytes),
      undoBytes,
      redoBytes,
      budgetBytes: this.maxByteBudget,
      undoSteps: this.countLogicalSteps(this.undoStack),
      redoSteps: this.countLogicalSteps(this.redoStack),
      utilization: this.maxByteBudget > 0 ? usedBytes / this.maxByteBudget : 0,
    };
  }

  /**
   * Drops oldest redo steps first, then oldest undo steps until total memory fits within
   * `targetBytes`, always retaining at least `minRetainedSteps` (default 5) logical undo steps.
   */
  public trimToByteBudget(targetBytes: number, minRetainedSteps: number = MIN_RETAINED_UNDO_STEPS): number {
    const budget = Math.max(0, Math.floor(targetBytes));
    const minSteps = Math.max(MIN_RETAINED_UNDO_STEPS, Math.floor(minRetainedSteps));
    let totalBytes = this.getTotalBytes();
    let freedBytes = 0;

    while (totalBytes > budget && this.redoStack.length > 0) {
      const { freedBytes: freed } = this.shiftLogicalGroup(this.redoStack);
      freedBytes += freed;
      totalBytes = Math.max(0, totalBytes - freed);
    }

    let undoSteps = this.countLogicalSteps(this.undoStack);
    while (totalBytes > budget && undoSteps > minSteps && this.undoStack.length > 0) {
      const { freedBytes: freed } = this.shiftLogicalGroup(this.undoStack);
      freedBytes += freed;
      totalBytes = Math.max(0, totalBytes - freed);
      undoSteps--;
    }

    if (freedBytes > 0) this.changed();
    return freedBytes;
  }

  /**
   * Releases `ratio` (default 0.5 = 50%, clamped 0.1..1.0) of current undo/redo memory under
   * memory pressure, always preserving at least `minRetainedSteps` (default 5) most recent undo steps.
   */
  public emergencyTrim(ratio: number = 0.5, minRetainedSteps: number = MIN_RETAINED_UNDO_STEPS): EmergencyTrimResult {
    const clampedRatio = Number.isFinite(ratio) ? Math.max(0.1, Math.min(1, ratio)) : 0.5;
    const minSteps = Math.max(MIN_RETAINED_UNDO_STEPS, Math.floor(minRetainedSteps));
    const beforeBytes = this.getTotalBytes();
    if (beforeBytes <= 0) {
      return { freedBytes: 0, remainingBytes: 0, droppedOps: 0 };
    }
    const targetBytes = Math.floor(beforeBytes * (1 - clampedRatio));
    let remainingBytes = beforeBytes;
    let freedBytes = 0;
    let droppedOps = 0;

    while (remainingBytes > targetBytes && this.redoStack.length > 0) {
      const res = this.shiftLogicalGroup(this.redoStack);
      freedBytes += res.freedBytes;
      droppedOps += res.droppedOps;
      remainingBytes = Math.max(0, remainingBytes - res.freedBytes);
    }

    let undoSteps = this.countLogicalSteps(this.undoStack);
    while (remainingBytes > targetBytes && undoSteps > minSteps && this.undoStack.length > 0) {
      const res = this.shiftLogicalGroup(this.undoStack);
      freedBytes += res.freedBytes;
      droppedOps += res.droppedOps;
      remainingBytes = Math.max(0, remainingBytes - res.freedBytes);
      undoSteps--;
    }

    if (droppedOps > 0) this.changed();
    return { freedBytes, remainingBytes: this.getTotalBytes(), droppedOps };
  }

  public beginGroup(groupId: string): void {
    if (this.activeGroup) {
      this.activeGroup.depth++;
    } else {
      this.activeGroup = { id: groupId, depth: 1 };
    }
  }

  public endGroup(): void {
    if (this.activeGroup && --this.activeGroup.depth === 0) this.activeGroup = null;
  }

  public getActiveGroup(): string | null {
    return this.activeGroup?.id ?? null;
  }

  /** Counts applied ops available to undo. */
  public countGroupOps(groupId: string): number {
    return this.undoStack.reduce((count, op) => count + Number(op.groupId === groupId), 0);
  }

  public getLatestUndoGroup(userId?: string): string | undefined {
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const op = this.undoStack[i];
      if (userId === undefined || op.userId === userId) return op.groupId;
    }
    return undefined;
  }

  /** The ops of the newest step, oldest first */
  public latestStep(): { groupId: string | undefined; ops: ScopedUndoOp[] } {
    const top = this.undoStack.at(-1);
    if (!top?.groupId) return { groupId: undefined, ops: top ? [top] : [] };
    let from = this.undoStack.length - 1;
    while (from > 0 && this.undoStack[from - 1].groupId === top.groupId) from--;
    return { groupId: top.groupId, ops: this.undoStack.slice(from) };
  }

  /** Whether a 3D scene that undo or redo can bring back holds this text (an object id, a file's hash) */
  public scenesMention(quoted: string): boolean {
    return [...this.undoStack, ...this.redoStack].some((op) =>
      [op.sceneBefore, op.sceneAfter].some((s) => s && JSON.stringify((s as { objects?: unknown }).objects ?? null).includes(quoted)));
  }

  /** An op got other content while undo or redo moved it */
  public resize(op: ScopedUndoOp): void {
    op.estimatedBytes = undefined;
    estimateScopedUndoOpBytes(op);
  }

  /** An op of the newest step was changed in place (a slider still being dragged) */
  public touch(op: ScopedUndoOp): void {
    op.estimatedBytes = undefined;
    estimateScopedUndoOpBytes(op);
    for (const dropped of this.redoStack) this.releaseOp(dropped);
    this.redoStack = [];
    this.changed();
  }

  /** Remove only creation records belonging to a failed layer transaction. */
  public discardCreations(ids:ReadonlySet<string>):void {
    const count=this.undoStack.length;
    this.undoStack=this.undoStack.filter(op=>{
      if(!op.layerCreated || !ids.has(op.layerId)) return true;
      this.releaseOp(op);
      return false;
    });
    if(count!==this.undoStack.length) this.changed();
  }

  public discardRedoGroup(groupId: string): void {
    const kept: ScopedUndoOp[] = [];
    for (const op of this.redoStack) {
      if (op.groupId === groupId) {
        this.releaseOp(op);
      } else {
        kept.push(op);
      }
    }
    this.redoStack = kept;
    this.changed();
  }

  public push(op: ScopedUndoOp) {
    if (this.activeGroup) op.groupId = this.activeGroup.id;
    // History panel: what the step was, on which layer, when (estimatedBytes is set just below)
    op.labelKey ??= deriveUndoLabelKey(op);
    if (op.layerName === undefined && this.layerNameOf) {
      const name = this.layerNameOf(op.layerId) ?? op.layerCreated?.model?.name ?? op.layerRemoved?.model?.name;
      if (typeof name === 'string' && name) op.layerName = name;
    }
    if (!Number.isFinite(op.timestamp)) op.timestamp = Date.now();
    if (!op.provisional) {
      let previous: ScopedUndoOp | undefined;
      for (let i = this.undoStack.length - 1; i >= 0; i--) {
        const candidate = this.undoStack[i];
        if (candidate.layerId === op.layerId && !candidate.provisional) {
          previous = candidate;
          break;
        }
      }
      shareImmutableUndoTileBuffers(previous, op);
    }
    estimateScopedUndoOpBytes(op);
    let noted = op.layerCreated && !op.provisional ? this.undoStack.length - 1 : -1;
    while (noted >= 0 && !(this.undoStack[noted].provisional && this.undoStack[noted].layerId === op.layerId)) noted--;
    if (noted >= 0) {
      op.groupId ??= this.undoStack[noted].groupId;
      this.undoStack[noted] = op;
    } else this.undoStack.push(op);
    // Any new action clears the redo stack first so its bytes are freed before budget trimming
    for (const dropped of this.redoStack) this.releaseOp(dropped);
    this.redoStack = [];
    this.trimStacks();
    this.changed();
  }

  private countLogicalSteps(stack: ScopedUndoOp[], userId?: string): number {
    let count = 0;
    let i = 0;
    while (i < stack.length) {
      const op = stack[i];
      if (userId !== undefined && op.userId !== userId) {
        i++;
        continue;
      }
      count++;
      const gid = op.groupId || undefined;
      i++;
      if (gid) {
        while (i < stack.length && stack[i].groupId === gid && (userId === undefined || stack[i].userId === userId)) {
          i++;
        }
      }
    }
    return count;
  }

  private trimStack(stack: ScopedUndoOp[]) {
    let steps = this.countLogicalSteps(stack);
    while (steps > this.maxStackSize && stack.length > 0) {
      this.shiftLogicalGroup(stack);
      steps--;
    }
  }

  private trimStacks() {
    this.trimStack(this.undoStack);
    this.trimStack(this.redoStack);
    this.trimToByteBudget(this.maxByteBudget);
  }

  /** A layer came back under a new id (undo of a merge / of a deletion): its history follows it */
  public remapLayer(oldId: string, newId: string) {
    const remapStrokes = (list?: any[]) => list?.map((s) => (s?.layerId === oldId ? { ...s, layerId: newId } : s));
    for (const op of [...this.undoStack, ...this.redoStack]) {
      if (op.layerId === oldId) op.layerId = newId;
      if (op.viewAfter?.layerId === oldId) op.viewAfter.layerId = newId;
      if (op.viewAfter?.shotId === oldId) op.viewAfter.shotId = newId;
      if (op.canvasSize?.cut) for (const part of op.canvasSize.cut.layers) if (part.layerId === oldId) part.layerId = newId;
      if (op.canvasSize?.cutId) {
        const ids = op.canvasSize.ids ??= {};
        for (const [first, now] of Object.entries(ids)) if (now === oldId) ids[first] = newId;
        ids[oldId] = newId;
      }
      for (const layout of [op.layoutBefore, op.layoutAfter]) {
        for (const layer of layout ?? []) {
          if (layer.id === oldId) layer.id = newId;
          if (layer.parentId === oldId) layer.parentId = newId;
        }
      }
      // A repeated animation cel points at the cel it shows
      for (const props of [op.propsBefore, op.propsAfter]) {
        const patch = props?.metaPatch;
        if (patch?.['cel.ref'] === oldId) patch['cel.ref'] = newId;
        const cel = patch?.cel as { ref?: string } | undefined;
        if (patch && cel?.ref === oldId) patch.cel = { ...cel, ref: newId };
      }
      if (op.vectorStroke?.layerId === oldId) op.vectorStroke = { ...op.vectorStroke, layerId: newId };
      if (op.vectorAddedStrokes) op.vectorAddedStrokes = remapStrokes(op.vectorAddedStrokes);
      if (op.vectorRemovedStrokes) op.vectorRemovedStrokes = remapStrokes(op.vectorRemovedStrokes);
      if (op.layerRemoved) {
        // A deleted group holds what was inside it; where it goes back is told by its neighbours' ids
        const walk = (r: RemovedLayer) => {
          if (r.model.id === oldId) r.model = { ...r.model, id: newId };
          if (r.model.parentId === oldId) r.model = { ...r.model, parentId: newId };
          // A repeated animation cel points at the cel it shows
          if (r.model.meta?.cel?.ref === oldId) r.model = { ...r.model, meta: { ...r.model.meta, cel: { ...r.model.meta.cel, ref: newId } } };
          if (r.mask?.model.id === oldId) r.mask.model = { ...r.mask.model, id: newId };
          r.children?.forEach(walk);
        };
        walk(op.layerRemoved);
        if (op.layerRemoved.below === oldId) op.layerRemoved.below = newId;
        if (op.layerRemoved.above === oldId) op.layerRemoved.above = newId;
      }
      if (op.layerCreated) {
        const model = op.layerCreated.model;
        if (op.layerCreated.under === oldId) op.layerCreated.under = newId;
        if (op.layerCreated.over === oldId) op.layerCreated.over = newId;
        if (model.id === oldId) op.layerCreated.model = { ...model, id: newId };
        if (model.parentId === oldId) op.layerCreated.model = { ...op.layerCreated.model, parentId: newId };
        if (model.meta?.cel?.ref === oldId) {
          op.layerCreated.model = { ...op.layerCreated.model, meta: { ...model.meta, cel: { ...model.meta.cel, ref: newId } } };
        }
      }
    }
  }

  public canUndo(userId?: string): boolean {
    return this.undoStack.some((op) => userId === undefined || op.userId === userId);
  }

  public canRedo(userId?: string): boolean {
    return this.redoStack.some((op) => userId === undefined || op.userId === userId);
  }

  /** Returns the most recently pushed undo op on `layerId`, for tracking concurrent tile baselines */
  public peekLatestForLayer(layerId: string): ScopedUndoOp | undefined {
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      if (this.undoStack[i].layerId === layerId) return this.undoStack[i];
    }
    return undefined;
  }

  /**
   * Scoped undo: finds the latest action performed by the current user
   * on a layer they have permission to modify
   */
  public undo(
    userId?: string,
    checkPermission?: (layerId: string, op?: ScopedUndoOp) => boolean
  ): ScopedUndoOp | null {
    if (this.undoStack.length === 0) return null;

    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const op = this.undoStack[i];
      const matchUser = userId === undefined || op.userId === userId;

      if (matchUser) {
        if (op.opType !== 'SELECTION' && checkPermission && !checkPermission(op.layerId, op)) {
          console.warn(`[ScopedUndo] User does not have permission on layer ${op.layerId}`);
          continue;
        }

        // Pop from undo stack and push to redo stack
        this.undoStack.splice(i, 1);
        this.redoStack.push(op);
        this.trimStacks();
        this.changed();
        return op;
      }
    }

    return null;
  }

  /**
   * Scoped redo: finds the latest undone action by current user to re-apply
   */
  public redo(
    userId?: string,
    checkPermission?: (layerId: string, op?: ScopedUndoOp) => boolean
  ): ScopedUndoOp | null {
    if (this.redoStack.length === 0) return null;

    for (let i = this.redoStack.length - 1; i >= 0; i--) {
      const op = this.redoStack[i];
      const matchUser = userId === undefined || op.userId === userId;

      if (matchUser) {
        if (op.opType !== 'SELECTION' && checkPermission && !checkPermission(op.layerId, op)) {
          console.warn(`[ScopedRedo] User does not have permission on layer ${op.layerId}`);
          continue;
        }

        // Pop from redo stack and push to undo stack
        this.redoStack.splice(i, 1);
        this.undoStack.push(op);
        this.trimStacks();
        this.changed();
        return op;
      }
    }

    return null;
  }

  public rollbackStep(op: ScopedUndoOp, wasUndo: boolean) {
    const movedTo = wasUndo ? this.redoStack : this.undoStack;
    const from = wasUndo ? this.undoStack : this.redoStack;
    const index = movedTo.indexOf(op);
    if (index < 0) return;
    movedTo.splice(index, 1);
    from.push(op);
    this.changed();
  }

  private popGroup(
    from: ScopedUndoOp[],
    to: ScopedUndoOp[],
    label: 'ScopedUndo' | 'ScopedRedo',
    userId?: string,
    checkPermission?: (layerId: string, op: ScopedUndoOp, group: readonly ScopedUndoOp[]) => boolean,
    requiredGroupId?: string,
    /** History panel jumps: only this step (UndoHistoryEntry.id) may move; anything else (or a denied step) moves nothing */
    expectedStepId?: string,
  ): ScopedUndoOp[] {
    for (let i = from.length - 1; i >= 0; i--) {
      const op = from[i];
      const gid = op.groupId || undefined;
      if (userId !== undefined && op.userId !== userId) {
        if (gid) {
          while (i > 0 && from[i - 1].groupId === gid && from[i - 1].userId !== userId) {
            i--;
          }
        }
        continue;
      }
      if (requiredGroupId !== undefined && gid !== requiredGroupId) return [];

      let start = i;
      if (gid) {
        while (start > 0 && from[start - 1].groupId === gid && (userId === undefined || from[start - 1].userId === userId)) {
          start--;
        }
      }
      // The step's id as getHistorySnapshot names it: its first op in execution order
      if (expectedStepId !== undefined && (label === 'ScopedUndo' ? from[start] : from[i]).opId !== expectedStepId) return [];

      let denied: ScopedUndoOp | undefined;
      if (checkPermission) {
        const group = from.slice(start, i + 1);
        for (const item of group) {
          if (item.opType !== 'SELECTION' && !checkPermission(item.layerId, item, group)) {
            denied = item;
            break;
          }
        }
      }
      if (denied) {
        console.warn(`[${label}] User does not have permission on layer ${denied.layerId}`);
        if (requiredGroupId !== undefined || expectedStepId !== undefined) return [];
        i = start;
        continue;
      }

      const moved = from.splice(start, i - start + 1).reverse();
      to.push(...moved);
      this.trimStacks();
      this.changed();
      return moved;
    }
    return [];
  }

  /**
   * Scoped group undo: pops the latest undoable op (or contiguous `groupId` run) for `userId`
   * where every non-SELECTION item passes `checkPermission`, returning `[C, B, A]` in undo replay order.
   */
  public undoGroup(
    userId?: string,
    checkPermission?: (layerId: string, op: ScopedUndoOp, group: readonly ScopedUndoOp[]) => boolean,
    requiredGroupId?: string,
    expectedStepId?: string,
  ): ScopedUndoOp[] {
    return this.popGroup(this.undoStack, this.redoStack, 'ScopedUndo', userId, checkPermission, requiredGroupId, expectedStepId);
  }

  /**
   * Scoped group redo: mirrors `undoGroup` from `redoStack` back onto `undoStack`,
   * returning `[A, B, C]` in original execution order.
   */
  public redoGroup(
    userId?: string,
    checkPermission?: (layerId: string, op?: ScopedUndoOp) => boolean,
    expectedStepId?: string,
  ): ScopedUndoOp[] {
    return this.popGroup(this.redoStack, this.undoStack, 'ScopedRedo', userId, checkPermission, undefined, expectedStepId);
  }

  /**
   * Rolls back a previously popped group step (`undoGroup`/`redoGroup`) when commit fails,
   * removing its ops from the destination stack and restoring them to the source stack.
   */
  public rollbackGroup(ops: ScopedUndoOp[], wasUndo: boolean): void {
    if (ops.length === 0) return;
    const movedTo = wasUndo ? this.redoStack : this.undoStack;
    const from = wasUndo ? this.undoStack : this.redoStack;
    const targets = new Set(ops);
    let removed = false;
    for (let i = movedTo.length - 1; i >= 0; i--) {
      if (targets.has(movedTo[i])) {
        movedTo.splice(i, 1);
        removed = true;
      }
    }
    if (!removed) return;
    from.push(...[...ops].reverse());
    this.changed();
  }

  /** My undo / redo steps that restore this tile: another painter's edit arriving now is marked on them */
  public opsTouchingTile(layerId: string, col: number, row: number): ScopedUndoOp[] {
    return [...this.undoStack, ...this.redoStack].filter(
      (op) => op.layerId === layerId && op.beforeTiles.some((t) => t.col === col && t.row === row)
    );
  }

  /** P2P can deliver a tile before the server assigns its sequence. Both deliveries name the edit. */
  public foreignEdit(id: string, seq: number): ForeignEdit {
    let edit = this.foreignEdits.get(id);
    if (!edit) {
      edit = { seq, active: true };
      this.foreignEdits.set(id, edit);
      if (this.foreignEdits.size > 500) this.foreignEdits.delete(this.foreignEdits.keys().next().value!);
    } else if (seq > 0) {
      edit.seq = seq;
    }
    return edit;
  }

  public recordForeignTile(ops: ScopedUndoOp[], key: string, tile: ForeignTileEdit) {
    for (const op of ops) {
      const tiles = this.foreignTiles.get(op) ?? new Map<string, ForeignTileEdit[]>();
      if (!this.foreignTiles.has(op)) this.foreignTiles.set(op, tiles);
      const entries = tiles.get(key) ?? [];
      entries.push(tile);
      tiles.set(key, entries);
    }
  }

  public setForeignEditActive(layerId: string, sourceSeq: number, active: boolean) {
    for (const edit of this.foreignEdits.values()) if (edit.seq === sourceSeq) edit.active = active;
    for (const op of [...this.undoStack, ...this.redoStack]) {
      if (op.layerId !== layerId) continue;
      for (const edits of this.foreignTiles.get(op)?.values() ?? []) {
        for (const tile of edits) if (tile.edit.seq === sourceSeq) tile.edit.active = active;
      }
    }
  }

  /** A peer can redo a stroke that is currently undone, so its history still needs the base change. */
  public hasForeignTile(op: ScopedUndoOp, key: string) {
    return this.foreignTiles.get(op)?.has(key) ?? false;
  }

  public mergeForeignTile(op: ScopedUndoOp, key: string, target: Uint8Array, mine: Uint8Array, current: Uint8Array) {
    const legacy = op.foreign?.get(key);
    const entries = this.foreignTiles.get(op)?.get(key)?.filter(tile => tile.edit.active) ?? [];
    if (!entries.length) return mergeUndoPixels(target, mine, current, legacy);
    const pixels = current.slice();
    const out = viewOf(pixels);
    const from = viewOf(mine);
    const to = viewOf(target);
    const newer = entries.sort((a, b) => (a.edit.seq || Infinity) - (b.edit.seq || Infinity)).map(({ changed, ink }) => ({
      changed,
      source: ink && viewOfTile(ink.source),
      before: ink && viewOfTile(ink.before),
      after: ink && viewOfTile(ink.after),
    }));
    let conflicts = 0;
    for (let i = 0; i < out.byteLength; i += 4) {
      const owned = from.getUint32(i);
      const restored = to.getUint32(i);
      if (owned === restored) continue;
      let value = restored;
      let protectedByInk = false;
      let blocked = Boolean(legacy?.[i >> 2]);
      for (const { changed, source, before, after } of newer) {
        if (source?.getUint8(i + 3)) {
          value = value === before!.getUint32(i) ? after!.getUint32(i) : paintOver(source, i, value);
          protectedByInk = true;
        } else if (changed[i >> 2]) {
          blocked = true;
        }
      }
      if (!blocked && (protectedByInk || out.getUint32(i) === owned)) out.setUint32(i, value);
      if (blocked || protectedByInk || out.getUint32(i) !== restored) conflicts++;
    }
    return { pixels, conflicts };
  }

  /** A peer undid pixels underneath a newer local edit. Restore the revised pixels when mine is undone. */
  public rebaseBeforeTiles(layerId: string, sourceSeq: number, changeSeq: number, from: TileData, to: TileData) {
    const ops = this.opsTouchingTile(layerId, from.col, from.row).filter(
      op => op.baseSeq !== undefined && op.baseSeq >= sourceSeq && op.baseSeq < changeSeq,
    );
    if (!ops.length) return;
    if (from.width !== to.width || from.height !== to.height || from.col !== to.col || from.row !== to.row) return;
    const length = from.width * from.height * 4;
    const oldBase = viewOfTile(from);
    const newBase = viewOfTile(to);
    if (oldBase.byteLength !== length || newBase.byteLength !== length) return;

    for (const op of ops) {
      const index = op.beforeTiles.findIndex(t => t.col === from.col && t.row === from.row);
      const tile = op.beforeTiles[index];
      const afterIndex = op.afterTiles.findIndex(t => t.col === from.col && t.row === from.row);
      const after = op.afterTiles[afterIndex];
      if (!after || tile.width !== from.width || tile.height !== from.height ||
        after.width !== from.width || after.height !== from.height) continue;
      const before = tileToRgba(tile).slice();
      const painted = tileToRgba(after);
      if (before.length !== length || painted.length !== length) continue;
      const key = `${from.col}_${from.row}`;
      const inkTile = op.inkTiles?.find(t => t.col === from.col && t.row === from.row);
      const ink = inkTile && viewOfTile(inkTile);
      const original = this.originalTiles.get(op)?.get(key) ?? { before: tile, after };
      const beforeView = viewOf(before);
      const afterView = viewOf(painted.slice());
      const originalBase = ink && viewOfTile(original.before);
      const originalPaint = ink && viewOfTile(original.after);
      let changed = false;
      let paintedChanged = false;
      for (let i = 0; i < length; i += 4) {
        const was = oldBase.getUint32(i);
        const replace = newBase.getUint32(i);
        if (was === replace || beforeView.getUint32(i) !== was) continue;
        const priorPaint = afterView.getUint32(i);
        if (!op.inkTiles && priorPaint === was) continue;
        beforeView.setUint32(i, replace);
        let nextPaint = priorPaint;
        if (ink?.getUint8(i + 3)) {
          nextPaint = replace === originalBase!.getUint32(i) ? originalPaint!.getUint32(i) : paintOver(ink, i, replace);
        } else if (priorPaint === was) {
          nextPaint = replace;
        }
        if (nextPaint !== priorPaint) {
          afterView.setUint32(i, nextPaint);
          paintedChanged = true;
        }
        changed = true;
      }
      if (changed) {
        if (ink) {
          const originals = this.originalTiles.get(op) ?? new Map<string, { before: TileData; after: TileData }>();
          originals.set(key, original);
          this.originalTiles.set(op, originals);
        }
        const { compression, data } = compressTileBuffer(before, 'lz4');
        op.beforeTiles[index] = { ...tile, compression, data, byteLength: data.byteLength };
      }
      if (paintedChanged) {
        const { compression, data } = compressTileBuffer(new Uint8Array(afterView.buffer, afterView.byteOffset, length), 'lz4');
        op.afterTiles[afterIndex] = { ...after, compression, data, byteLength: data.byteLength };
      }
      if (changed || paintedChanged) {
        estimateScopedUndoOpBytes(op);
      }
    }
  }

  public clear() {
    for (const op of this.undoStack) this.releaseOp(op);
    for (const op of this.redoStack) this.releaseOp(op);
    this.undoStack = [];
    this.redoStack = [];
    this.foreignEdits.clear();
    this.changed();
  }

  /**
   * The logical steps of `userId` (others' steps are not theirs to undo), grouped the way
   * undoGroup / redoGroup pop them: applied steps oldest first, undone steps next-redo first.
   */
  public getHistorySnapshot(userId?: string): UndoHistorySnapshot {
    const mine = (op: ScopedUndoOp) => userId === undefined || op.userId === userId;
    const entryOf = (ops: ScopedUndoOp[]): UndoHistoryEntry => {
      const first = ops[0];
      const last = ops[ops.length - 1];
      const named = ops.find((op) => op.layerName);
      return {
        id: first.opId,
        labelKey: first.labelKey ?? deriveUndoLabelKey(first),
        layerName: named?.layerName ?? null,
        layerId: first.layerId,
        timestamp: Math.max(...ops.map((op) => (Number.isFinite(op.timestamp) ? op.timestamp : 0))) || last.timestamp,
        bytes: ops.reduce((sum, op) => sum + this.getOpBytes(op), 0),
        opCount: ops.length,
        desc: first.desc ?? null,
      };
    };
    // Applied steps: a group is a contiguous run of one painter's ops with the same groupId
    const undo: UndoHistoryEntry[] = [];
    for (let i = 0; i < this.undoStack.length;) {
      const op = this.undoStack[i];
      if (!mine(op)) { i++; continue; }
      const run = [op];
      i++;
      if (op.groupId) {
        while (i < this.undoStack.length && this.undoStack[i].groupId === op.groupId && mine(this.undoStack[i])) run.push(this.undoStack[i++]);
      }
      undo.push(entryOf(run));
    }
    // Undone steps: popGroup pushed each group reversed, the next redo is at the end
    const redo: UndoHistoryEntry[] = [];
    for (let i = this.redoStack.length - 1; i >= 0;) {
      const op = this.redoStack[i];
      if (!mine(op)) { i--; continue; }
      const run = [op];
      i--;
      if (op.groupId) {
        while (i >= 0 && this.redoStack[i].groupId === op.groupId && mine(this.redoStack[i])) run.push(this.redoStack[i--]);
      }
      redo.push(entryOf(run));
    }
    return { revision: this.revision, undo, redo, memory: this.getMemoryStats() };
  }

  /** Test hook: the stacks as they are (oldest first) */
  public inspect() {
    return { undo: [...this.undoStack], redo: [...this.redoStack] };
  }

  public getUndoCount(userId?: string): number {
    return this.countLogicalSteps(this.undoStack, userId);
  }

  public getRedoCount(userId?: string): number {
    return this.countLogicalSteps(this.redoStack, userId);
  }
}
