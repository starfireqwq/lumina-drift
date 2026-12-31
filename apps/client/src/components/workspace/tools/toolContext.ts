import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Application, Graphics } from 'pixi.js';
import type { CanvasModel, LayerModel, TileData, ToolType, UserPayload, LiveTransformStep } from '@atelier/shared';
import type { CanvasViewport } from '../../../engine/Viewport';
import type { LayerManager } from '../../../engine/LayerManager';
import type { TileEngine } from '../../../engine/TileEngine';
import type { BrushProperties, BrushRenderer } from '../../../engine/BrushRenderer';
import type { SelectionEngine } from '../../../engine/SelectionEngine';
import type { VectorEngine } from '../../../engine/VectorEngine';
import type { StrokePipeline } from '../../../engine/StrokePipeline';
import type { ScopedUndoManager } from '../../../engine/ScopedUndoManager';
import type { CelScopeOps } from '../useCelScope';
import type { FileObjectOps } from '../useLiveLayers';

export type Point = { x: number; y: number };
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * What every canvas tool (components/workspace/tools/use*Tool) needs from CanvasWorkspace: the
 * engines of the open canvas (refs, rebuilt per canvas), the live editing state, and the shared
 * commit / undo / notice plumbing. Rebuilt on every render, like the handlers that read it.
 * Tools commit through commitOp / commitTilePatch only (they sync the ping-pong buffer first).
 */
export interface ToolContext {
  blockCanvasPaintForOverlayRef?: MutableRefObject<boolean>;
  canvas: CanvasModel | null;
  layers: LayerModel[];
  layersRef: MutableRefObject<LayerModel[]>;
  activeLayer: LayerModel | null;
  user: UserPayload | null;
  isAdmin: boolean;
  isCanvasViewer?: boolean;
  viewerReadOnlyWarn?: string;
  /** P2P rooms: why the host would refuse paint on this layer, or null when it is fine */
  p2pEditDeniedMessage?: (layer: LayerModel) => string | null;
  currentTool: ToolType;
  wrapAroundRef: MutableRefObject<boolean>;
  brushProps: BrushProperties;
  setBrushProps: Dispatch<SetStateAction<BrushProperties>>;

  pixiAppRef: MutableRefObject<Application | null>;
  viewportRef: MutableRefObject<CanvasViewport | null>;
  layerManagerRef: MutableRefObject<LayerManager | null>;
  tileEngineRef: MutableRefObject<TileEngine | null>;
  brushRendererRef: MutableRefObject<BrushRenderer | null>;
  selectionEngineRef: MutableRefObject<SelectionEngine | null>;
  vectorEngineRef: MutableRefObject<VectorEngine | null>;
  strokePipelineRef: MutableRefObject<StrokePipeline | null>;
  /** Shape / gradient / vector-pen preview drawn above the layers */
  shapeGraphicRef: MutableRefObject<Graphics | null>;

  activeLayerRef: MutableRefObject<LayerModel | null>;
  brushPropsRef: MutableRefObject<BrushProperties | null>;
  pickDrawingColor: (hex: string) => string;
  userRef: MutableRefObject<UserPayload | null>;
  currentToolRef: MutableRefObject<ToolType>;
  scopedUndoRef: MutableRefObject<ScopedUndoManager>;

  updateUndoRedoState: () => void;
  commitOp: (layerId: string, opType: string, payload: unknown, alreadySynced?: boolean) => void;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo?: boolean, actionDesc?: string, alreadySynced?: boolean) => void;
  refreshLayerThumbnail: (layerId: string) => void;
  canEditPixels: (layer: LayerModel) => boolean;
  rejectAdjustmentPixels: (layer: LayerModel | null | undefined) => boolean;
  /** Why a brush may not paint on this live layer (第四批), or null */
  livePaintBlock?: (layer: LayerModel | null | undefined) => string | null;
  /**
   * The transform tool finished on a live layer: record it in the recipe. 'handled' = done (no
   * pixels move), 'rejected' = not allowed (a message was shown), null = not a live layer.
   */
  liveTransform?: (layerId: string, step: LiveTransformStep) => 'handled' | 'rejected' | null;
  /** 檔案物件: pictures drawn from their file, never painted on */
  fileObject?: FileObjectOps;
  /** An edit of the pixels themselves: refused (with a notice or a question) on adjustment and live layers */
  rejectPixelEdit: (layer: LayerModel | null | undefined) => boolean;
  /** 多格一起修改: the cels picked on the timeline that an edit on the active layer also changes */
  celScope?: CelScopeOps;
  /** 跨格自動上色 is open: a click of the bucket answers for the area under it */
  celColor?: { isOpen: () => boolean; fillAt: (screenX: number, screenY: number) => void };
  /** A window waits for places on the canvas (自動產生中割): a press names one instead of using the tool */
  canvasPick?: { isOpen: () => boolean; pickAt: (screenX: number, screenY: number) => void };
  /** Short notice over the canvas (permission problems, results) */
  warn: (message: string, ms?: number) => void;
  selectTool: (tool: ToolType) => void;
  requestRender: () => void;
}
