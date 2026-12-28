import type { LayerMeta, LayerType } from './models';
import type { CanvasCut } from '../tiles/canvas-cut';

export type TileCompression = 'lz4' | 'webp' | 'png' | 'raw' | 'ltile';
export type StoredTileCompression = 'lz4' | 'raw' | 'ltile';

export function isCompressedTileCompression(compression?: string | null): compression is 'lz4' | 'ltile' {
  return compression === 'lz4' || compression === 'ltile';
}

export function isStoredTileCompression(compression?: string | null): compression is StoredTileCompression {
  return compression === 'lz4' || compression === 'raw' || compression === 'ltile';
}

/** Undoable layer properties carried by ScopedUndoOp.propsBefore / propsAfter */
export interface LayerPropsSnapshot {
  name?: string;
  layerType?: LayerType;
  blendMode?: string;
  opacity?: number;
  isVisible?: boolean;
  isLocked?: boolean;
  clipToBelow?: boolean;
  alphaLocked?: boolean;
  screentoneEnabled?: boolean;
  screentoneLpi?: number;
  screentoneAngle?: number;
  screentoneDotScale?: number;
  meta?: LayerMeta | null;
  /** Client only: just these keys of `meta` (undefined: the layer has none), so the rest can change meanwhile */
  metaPatch?: Record<string, unknown>;
}

/** Where the layers are, bottom to top (masks go with their layer) */
export type LayerLayout = Array<{ id: string; parentId: string | null }>;

export interface TileCoord {
  col: number;
  row: number;
}

export interface TileData {
  bitDepth?: 8 | 16;
  col: number;
  row: number;
  width: number;
  height: number;
  compression: TileCompression;
  /**
   * Data payload: Uint8Array for binary compressed/raw RGBA or string for base64/dataURL
   */
  data: Uint8Array | string;
  byteLength?: number;
}

export interface TilePatchPacket {
  type: 'TILE_PATCH';
  canvasId: string;
  layerId: string;
  tiles: TileData[];
  isUndo?: boolean;
  targetOpSeq?: number;
  /** The source edit's pixel changes in tiles where newer paint hides part of the undo/redo. */
  historyTiles?: Array<{ from: TileData; to: TileData }>;
  actionDesc?: string;
  clientSeq?: number;
}

export interface LayerTileSnapshot {
  layerId: string;
  name: string;
  tiles: TileData[];
  vectorStrokes?: any[];
}

export interface CanvasSnapshotBundle {
  canvasId: string;
  seq: number;
  tileSize: number;
  width: number;
  height: number;
  layers: LayerTileSnapshot[];
  createdAt: number;
  /** Marks a snapshot (such as post-resize/crop) as authoritative even when every layer is empty */
  authoritative?: boolean;
}

export interface SelectionSnapshot {
  width: number;
  height: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  activePixelCount: number;
  compression: 'lz4' | 'raw';
  data: Uint8Array;
}

/** A deleted layer as undo needs it; a group also holds what was inside it (bottom first) */
export interface RemovedLayer {
  model: any;
  tiles: TileData[];
  mask?: { model: any; tiles: TileData[] };
  strokes?: any[];
  children?: RemovedLayer[];
}

export interface ScopedUndoOp {
  opId: string;
  userId: string;
  layerId: string;
  opType: string;
  /** Optional shared id linking contiguous ops (e.g. multi-layer align) into one logical undo/redo step */
  groupId?: string;
  /** Client only: paint on a 3D object, as it is on the other side of this step */
  paint3d?: { objId: string; tiles: Map<number, any>; foil?: unknown; blank: boolean; bytes: number };
  /** Client only: the canvas's own ruler before and after (layerId is empty) */
  ruler?: { before: any; after: any };
  /** Client only: storyboard document before and after */
  storyboard?: { before: any; after: any };
  /** The paper colour of the canvas (layerId is empty) */
  paperBefore?: string;
  paperAfter?: string;
  /** Client only: a change to the painter's palettes, colour history or the room's swatches (layerId is empty) */
  swatches?: any;
  /** Client only: the canvas size on the other side of this step, with what a smaller one cut off (`cutId`: kept by the server) */
  /** The project's saved selections before and after (client: SavedSelection[]) */
  savedSelections?: { before: any[]; after: any[] };
  canvasSize?: { width: number; height: number; offsetX: number; offsetY: number; dpi?: number; unit?: any; cut?: CanvasCut | null; cutId?: string; ids?: Record<string, string> };
  /** Client only: a new layer noted by itself; the action that made it may put its own op in this place */
  provisional?: boolean;
  /** Client only: active layer and timeline frame when this step was undone, for its redo */
  viewAfter?: { layerId: string | null; time: number; shotId?: string | null };
  beforeTiles: TileData[];
  afterTiles: TileData[];
  /** Source-over brush pixels rendered onto transparent tiles, including unchanged ink. */
  inkTiles?: TileData[];
  timestamp: number;
  /** Server revision observed before this edit and the revision assigned on commit. */
  baseSeq?: number;
  seq?: number;
  desc?: string;
  vectorStroke?: any;
  vectorRemovedStrokes?: any[];
  /** Strokes a vector edit put in place of vectorRemovedStrokes (erase splits, reshape, node edits) */
  vectorAddedStrokes?: any[];
  /** Layer meta (text source) before / after the op: undo of a text edit restores the editable text too */
  metaBefore?: any;
  metaAfter?: any;
  /** Layer properties (blend mode, opacity, …) before / after the op: undo / redo puts them back */
  propsBefore?: LayerPropsSnapshot;
  propsAfter?: LayerPropsSnapshot;
  /** The order and folders of all layers before / after the op */
  layoutBefore?: LayerLayout;
  layoutAfter?: LayerLayout;
  /** The scene of a 3D layer before / after the op (null: it had none) */
  sceneBefore?: unknown;
  sceneAfter?: unknown;
  /** The op only changed the scene, so undoing it leaves the paint on its models as it is */
  sceneKeepsPaint?: boolean;
  /** The op made this layer (a new text layer): undo deletes it, redo makes it again */
  /** `under`: the layer it was made right below */
  layerCreated?: { model: any; under?: string; /** The layer it lay right on when undo took it away */ over?: string };
  /** The op removed this layer (merged down or deleted): undo brings it back with its pixels, mask and vectors, redo removes it again */
  layerRemoved?: RemovedLayer & {
    /** The layers right below / above the deleted block when it went (undo puts it back between them) */
    below?: string | null;
    above?: string | null;
  };
  /** Cropped selection mask before / after (selection ops & selection-moving transforms) */
  selectionBefore?: SelectionSnapshot | null;
  selectionAfter?: SelectionSnapshot | null;
  /**
   * Client only: pixels other painters changed after this op, per tile ("col_row", 1 per pixel).
   * Undo / redo of this op keeps them; edits made before the op are never in here.
   */
  foreign?: Map<string, Uint8Array>;
  /** Client only: cached heap byte estimate used by ScopedUndoManager byte-budget enforcement. */
  estimatedBytes?: number;
  /** Client only: history label id (`t.history.ops[labelKey]`), stamped when the op is pushed. */
  labelKey?: string;
  /** Client only: the target layer's name when the op was pushed (shown in the history panel). */
  layerName?: string;
}

export type ToolType =
  | 'object_select'
  | 'select_rect'
  | 'select_ellipse'
  | 'select_polygon'
  | 'select_brush'
  | 'select_eraser'
  | 'brush'
  | 'pencil'
  | 'eraser'
  | 'bucket'
  | 'magic_wand'
  | 'lasso'
  | 'smart_fill'
  | 'paint_unfilled'
  | 'shape'
  | 'text'
  | 'comic_balloon'
  | 'comic_panel'
  | 'animation'
  | 'canvas_resize'
  | 'eyedropper'
  | 'shape_rect'
  | 'shape_ellipse'
  | 'shape_line'
  | 'shape_arrow'
  | 'gradient'
  | 'transform'
  | 'mesh_warp'
  | 'liquify'
  | 'blur'
  | 'smudge'
  | 'ruler'
  | 'vector_pen'
  | 'vector_eraser'
  | 'vector_reshape'
  | 'vector_width'
  | 'vector_bezier'
  | 'vector_edit'
  | 'hand'
  | 'color_curves'
  | 'gradient_map';
