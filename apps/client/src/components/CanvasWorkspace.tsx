import 'pixi.js/unsafe-eval';
import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { PluginAction, PluginManifestModern } from '../plugins/pluginApi';
import type { PluginV2Result } from '../plugins/pluginRpc';
import {
  PluginCanvasTransaction,
  type PluginBrushPatch,
  type PluginBrushState,
  type PluginCanvasHostAdapter,
  type PluginTimelineBridge,
} from '../plugins/pluginCanvasBridge';
import { createSelectionEngineBridge } from '../plugins/pluginSelectionBridge';
import type { ColorRangeSourceBuffer, ColorRangeSourceMode } from './ColorRangeDialog';
import { getPluginLabels } from '../plugins/pluginLabels';
import { getPlugins, subscribePlugins } from '../plugins/pluginStore';
import {
  createPluginV3RpcHandler,
  executeMcpCanvasTool,
  getDesktopPluginV3,
  killAllPluginV3Bridges,
} from '../plugins/pluginV3Client';
import {
  buildInitialToolOptions,
  collectEnabledPluginTools,
  makePluginToolKey,
  PluginToolPointerController,
  type RawPointerSample,
  type RegisteredPluginTool,
} from '../plugins/pluginTools';
import { startPluginToolSessionInWorkerLazy } from '../plugins/lazyPluginToolSession';
import { Application, Container, type Filter, Graphics, MaskFilter, Rectangle, RenderTexture, Sprite, Texture } from 'pixi.js';
import { computeSafeDisplayResolution, computeSafeTextureScale, detectConstrainedDevice, queryMaxTextureSize } from '../engine/gpuProfile';

function getTargetDisplayResolution(canvasWidth = 0, canvasHeight = 0): number {
  return computeSafeDisplayResolution(canvasWidth, canvasHeight, globalThis.devicePixelRatio, detectConstrainedDevice());
}

function parseWorkspaceBgColor(cssColor: string, fallback = 0x0d0e12): number {
  const s = cssColor.trim();
  if (!s) return fallback;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
    const parsed = Number.parseInt(full, 16);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  const nums = s.match(/[\d.]+/g);
  if (nums && nums.length >= 3) {
    const [r, g, b] = nums.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))));
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return (r << 16) | (g << 8) | b;
  }
  return fallback;
}
import {
  getDesktopPopupPaletteEnabled,
  getDesktopPopupPaletteTrigger,
  getShowBrushCrosshair,
  shouldOpenDesktopPopupOnContextMenu,
  subscribeShowBrushCrosshair,
} from '../engine/inputPreferences';
import {
  AtelierBrushPreset,
  MIN_BRUSH_SPACING,
  CanvasModel,
  DEFAULT_TILE_SIZE,
  computeSmartEncloseFillMask,
  evaluateTransformKeyframes,
  type EvaluatedTransform,
  expandSelectionMask,
  floodFillMagicWand,
  hexToRgb,
  getTileBounds,
  hitTestVectorStroke,
  LayerMeta,
  LayerModel,
  type LayerColorMeta,
  type LayerRulerMeta,
  type PaletteColorDisplayMode,
  resolveEffectivePaletteColor,
  LayerTextMeta,
  tileToRgba,
  type TransformKeyframe,
  rasterizeLassoMask,
  OpBroadcastPacket,
  PreviewDabPacket,
  ScopedUndoOp,
  TileCoord,
  TileData,
  TilePatchPacket,
  ToolType,
  CanvasUnit,
  CelMark,
  TimelineLabel,
  clampDpi,
  computeGroupedAscendingNonMaskIds,
  filterTopLevelSelectedLayers,
  findTopAnchorForParent,
  orderLayersForReparenting,
  tidyLayerModels,
  ADJUSTMENT_KINDS,
  createDefaultAdjustment,
  normalizeAdjustment,
  normalizeTextMeta,
  toneHistogram,
  type AdjustmentKind,
  type LayerAdjustment,
  type LayerPropsSnapshot,
  cameraToViewportState,
  getGridSlotCamera,
  viewportStateToCamera,
  type ViewportCameraState,
} from '@atelier/shared';
import { adjustmentParamsKey, buildAdjustmentEditUndo, nextAdjustmentLayerName } from './workspace/adjustmentEditing';
import { createAutoActionHost, type AutoActionHostDeps } from './workspace/autoActionHost';
import { autoActionRecorder, AutoActionStepError, BUILTIN_AUTO_ACTIONS, playAutoAction, type AutoAction, type AutoActionErrorCode, type AutoActionParams, type AutoActionPlayResult } from '../engine/ActionRecorder';
import type { BatchAutoActionModalProps } from './BatchAutoActionModal';
import type { BatchLayerTarget } from '../engine/batchAutoActionRunner';
import { compositeLayers } from '../engine/layerComposite';
import { LayerHierarchy } from '../engine/layerHierarchy';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { useI18n } from '../context/I18nContext';
import { CanvasViewport, ViewportState } from '../engine/Viewport';
import { LayerManager, type CroppedLayerPixels, type LayerContextRecoverySnapshot, type TileConcurrencyContext } from '../engine/LayerManager';
import { buildTiledFilterPatch, filterUsesLocalPixels, readFilterMask, scaleFilterJob } from '../engine/tiledLayerFilter';
import { compressTiles, decodeTiles, warmUpCommitWorkers } from '../engine/commitWorkers';
import { commitInOrder, diffTilesAsync, tilesAsync, whenToolCommitsDone } from './workspace/tools/asyncTiles';
import { BrushProperties, BrushRenderer } from '../engine/BrushRenderer';
import { StrokePipeline } from '../engine/StrokePipeline';
import { PredictedStrokeOverlay } from '../engine/predictedStroke';
import type { QuickShapeCandidate } from '../engine/quickShape';
import { normalizeTileBytes, TileEngine } from '../engine/TileEngine';
import { OFFLINE_UNDO_LIMIT, ONLINE_UNDO_LIMIT, ScopedUndoManager } from '../engine/ScopedUndoManager';
import {
  getPerformanceSettings,
  LUMINA_MEMORY_PRESSURE_EVENT,
  publishMemoryTelemetry,
  resolveUndoMemoryBudgetBytes,
  subscribePerformanceSettings,
  type MemoryPressureEventDetail,
} from '../services/performanceSettings';
import { PerformanceStatusBar } from './workspace/PerformanceStatusBar';
import { InfoPanel } from './workspace/InfoPanel';
import { geometryFillWorkerClient } from '../engine/geometryFillWorkerClient';
import { projectIoWorkerClient } from '../engine/projectIoWorkerClient';
import {
  WorkspaceAnimPlayingConsumer,
  WorkspaceAnimRuntimeConsumer,
  workspaceRuntimeStore,
} from './workspace/workspaceRuntimeStore';
import { canvasBusyLock, type CanvasBusyHandle } from '../services/canvasBusyLock';
import { useWorkspaceBusyLockGuard } from './workspace/useWorkspaceBusyLockGuard';
import { createWorkspaceKeyboardHandlers } from './workspace/useWorkspaceKeyboardShortcuts';
import {
  useWorkspaceClipboardImagePaste,
  useWorkspaceImageImportBridge,
  useWorkspaceProjectAccessBridge,
} from './workspace/useWorkspaceProjectBridge';
import { OfflineSessionStore, type StorageQuotaWarning } from '../services/offlineStore';
import { ClipboardStore, type CopiedLayer, type LayerClipboard } from '../services/clipboardStore';
import { recordUsedColor } from '../services/colorHistoryStore';
import { getImportedFonts, subscribeFontLibrary } from '../services/fontLibrary';
import { SelectionEngine } from '../engine/SelectionEngine';
import { WebGLFilterEngine } from '../engine/WebGLFilterEngine';
import { ShortcutManager } from '../engine/ShortcutManager';
import { FloatingStudioPanel } from './FloatingStudioPanel';
import type { FolderAccess } from './workspace/useFolderAccess';
import { roomMemberCards } from '../utils/roomMembers';
import { BRUSH_TOOL_DEFAULTS, isBrushTool, loadBrushTool, saveBrushTool } from '../engine/brushToolSettings';
import {
  boxFromAnchor,
  getAnchorDef,
  inferAnchorFromBox,
  type AnchorKey,
  type ResizeBox,
} from '../utils/canvasResize';
import { ViewportToolbar } from './ViewportToolbar';
import { GridSlotsOverlay } from './GridSlotsOverlay';
import { GridSlotsPopover } from './GridSlotsPopover';
import { OverlayPresence } from './OverlayPresence';
import { CanvasStickersOverlay } from './CanvasStickersOverlay';
import { ColorWheelStudio } from './ColorWheelStudio';
import { NavigatorPanel } from './NavigatorPanel';
import { CanvasMirrorViewPanel } from './CanvasMirrorViewPanel';
import { HistoryPanel } from './HistoryPanel';
import { runHistoryJump, type HistoryJumpPlan } from './workspace/historyTimeline';
import { computeWheelRotationRadians, getWheelRotationSettings } from '../utils/navigatorMath';
import { UserListPanel } from './UserListPanel';
import { ToolRail } from './workspace/ToolRail';
import { BrushSideSliders, MobileBrushSliders } from './workspace/BrushSideSliders';
import { BezierMode, SelectionMode, ToolOptionsBar } from './workspace/ToolOptionsBar';
import { DockColumn, DockRow, FloatingPanels, MobilePanelSheet, type MobilePanelDef, PanelDef, ToolDockSlot } from './workspace/DockSystem';
import { dialogPopoutWindow } from './workspace/panelPopout';
import { PanelWindowPortal } from './workspace/PanelWindowPortal';
import {
  dockActions, PanelId, PANEL_TITLES, subscribeWorkspaceApplied, TIMELINE_WORKSPACE_IDS, useDockLayout, useFloatsAllowed,
  usePhoneLayout, useTouchTabletLayout,
} from './workspace/dockStore';
import { getPanelDisplayTitle, renderPanelIcon } from './workspace/panelIcons';
import { ColorDropOverlay, SimpleModePill, TouchSideIsland, TouchToolIsland } from './workspace/TouchCanvasChrome';
import { ColorDropController, registerColorDropController } from './workspace/ColorDropController';
import { getColorDropSettings, pickColorDropReference } from './workspace/colorDropSettings';
import {
  getSimpleMode,
  getSliderSideFlip,
  publishSimpleModeActive,
  resolveSliderSide,
  setSimpleMode,
  subscribeSimpleMode,
  subscribeSliderSideFlip,
} from './workspace/touchCanvasPrefs';
import { ALL_SUB_TOOLS, ALL_TOOLS, TOOL_CATEGORIES, findSubTool, getLocalizedCategoryLabel, MAX_BRUSH_SIZE, nextSizeStep } from './workspace/toolCatalog';
import type { SubToolDef, SubToolId, SubToolParams, ToolCategoryId } from './workspace/toolCatalog';
import { subToolStore, useSubToolStore } from './workspace/subToolStore';
import { SubToolPanel } from './workspace/SubToolPanel';
import { RemoteCursorsLayer } from './workspace/RemoteCursorsLayer';
import { OpLogPanel } from './workspace/OpLogPanel';
import { QuickKeysPanel } from './workspace/QuickActions';
import { playWorkspaceEntrance } from './workspace/workspaceEntrance';
import type { ToolContext } from './workspace/tools/toolContext';
import { LIQUIFY_TOOLS, useLiquifyTool } from './workspace/tools/useLiquifyTool';
import { SHAPE_TOOLS, useShapeTools } from './workspace/tools/useShapeTools';
import { useSelectionTools } from './workspace/tools/useSelectionTools';
import { useFillTools } from './workspace/tools/useFillTools';
import { useVectorTools } from './workspace/tools/useVectorTools';
import { useBrushTool } from './workspace/tools/useBrushTool';
import { useTransformTool } from './workspace/tools/useTransformTool';
import { readContent, useLayerAlign } from './workspace/tools/useLayerAlign';
import { SelectionAdvancedPopover } from './workspace/SelectionAdvancedPopover';
import type { SnapRect } from '../utils/transformSnap';
import {
  alignTargetsBlocker, resolveAlignTargets, selectionFrame, summarizeGuides,
  type AlignBasis, type AlignX, type AlignY, type DistributeMode,
} from '../utils/layerAlign';
import type { AlignUiOptions } from './LayerAlignWindow';
import { useCanvasPointer } from './workspace/tools/useCanvasPointer';
import { findContentBounds } from '../utils/pixelBounds';
import { VectorEditResult } from '../engine/VectorEngine';
import {
  buildPenStroke,
  deleteAnchor,
  hitTestNodes,
  moveAnchor,
  moveHandle,
  PenPoint,
  toggleCorner,
  VectorHit,
  getVectorCleanup,
  setVectorCleanup,
  subscribeVectorCleanup,
} from '../engine/vectorEditing';
import type { TransformBox } from './TransformOverlay';
import { RulerManager } from '../engine/RulerManager';
import { RulerOverlay } from './RulerOverlay';
import { FilterPointOverlay } from './FilterPointOverlay';
import { TouchRadialMenu } from './TouchRadialMenu';
import { DesktopPopupPalette } from './DesktopPopupPalette';
import { TouchClipboardMenu } from './TouchClipboardMenu';
import { TouchEyedropperLoupe, type TouchEyedropperState } from './TouchEyedropperLoupe';
import {
  getCanvasFullscreen,
  getTouchGestureSettings,
  palmRejector,
  setCanvasFullscreen,
  subscribeCanvasFullscreen,
  subscribeTouchGestureSettings,
  toggleCanvasFullscreen,
} from '../engine/touchGestures';
import type { DistortMode } from '../utils/distortModes';
import { LiquifyEngine } from '../engine/LiquifyEngine';
import { BlurSmudgeEngine } from '../engine/BlurSmudgeEngine';
import { ApiService } from '../services/api';
import type { LayerCanvasItem } from '../engine/layerComposite';
import { LayerPanel } from './LayerPanel';
import { PaperTextureControls } from './PaperTextureControls';
import { FilterSplitOverlay } from './FilterSplitOverlay';
import { FilterSplitView, filterSplit, useFilterSplit } from '../engine/filterSplit';
import { sampleHistogramSource, type HistogramSample } from '../engine/color/histogram';
import { loadPaperTexture, usePaperTexture } from '../engine/paperTexture';
import {
  chunkTilesForStreaming,
  createEmptyStoryboard,
  isPaperTextureVisible,
  normalizeStoryboardDocument,
  planApplyStoryboardToTimeline,
  type StoryboardDocument,
} from '@atelier/shared';
import { StoryboardStore } from '../services/storyboardStore';
import { getEffectivePaperColor, readLayerColorPreferences, resolveInheritedCelColorMeta, updateColorOverrides } from '../utils/layerColorDisplay';
import { getUserColor } from '../utils/userColors';
import {
  AnimationEngine, AnimationTrack, animationDisplay, BLANK_CEL_NAME, celEntriesOf, celInsertAt, celLayerOf, celOfLayer, entryIndexAt, entryStart, exportSegments, findAdjacentKeyframe, frameSignature, isAnimationFolder, MAX_HOLD, MAX_TIMELINE_FRAMES, movedByKeyframes,
  normalizeTimelineLabels, placeEntries, planBatchMoveTrackClips, planMergeTrackClips, planMoveTrackClip, planRepeatCels, planSequentialCelRenames, planSplitTrackClip, planTrimTrackClip, trackLength, upsertTransformKeyframe,
  drawingStops, FLIP_SCRUB_SPAN, FLIP_SCRUB_STEP_PX, onionNeighbour, scrubStopIndex,
  type LightTableDisplayItem,
} from '../engine/AnimationEngine';
import { AnimationFrameCache, computeSlidingWindowPlan, prerenderOrder, proxyFrameSize, ramProxyBudgetBytes } from '../engine/AnimationFrameCache';
import { RemoteStrokeCoalescer } from '../engine/RemoteStrokeCoalescer';
import {
  buildKeyframeFromEval,
  resolveParentWorldAffine,
  sampleKeyframeMotionPath,
  type KeyframeBaseRect,
} from '../utils/keyframeTransform';
import {
  externalRefsFor,
  getLightTableTransform,
  lightIdsFor,
  lightTableTransformToAffine,
  loadLightTable,
  saveLightTable,
  getPegOffset,
  pegCount,
  pegTransformsFor,
  pegsOf,
  setPegsEnabled,
  type LightTableState,
} from '../engine/lightTable';
import { renderCameraFrameCanvas } from '../engine/animationExport';
import {
  AudioTrackPlayer,
  loadAudioAssetSummaries,
  subscribeAudioAssets,
  type AudioAssetSummary,
} from '../engine/AudioTrackEngine';
import { DEFAULT_TEXT, renderText, textBounds } from '../engine/textLayer';
import { nextGroupName } from '../utils/canvasName';
import type {
  AnimationCelExportItem,
  AnimationCelExportPlan,
  AnimationExportPlan,
  AnimationExportPlanRequest,
} from './AnimationTimelineBar';
import {
  type AudioTrackMeta,
  BlendMode,
  type CameraFrameMeta,
  ColorCurvesOptions,
  computeCameraCanvasToOutputMatrix,
  computeCameraPreviewViewport,
  evaluateCameraFrame,
  type FilterValues,
  findCameraLayer,
  getCanvasRoleCapabilities,
  GradientPresetName,
  GradientStop,
  isAudioLayer,
  type LayerTileSnapshot,
  LayerType,
  normalizeAudioTrackMeta,
  normalizeCameraMeta,
  RemovedLayer,
  VectorEraserMode,
  VectorStroke,
  VectorWidthMode,
} from '@atelier/shared';
import { VectorOverlay } from './VectorOverlay';
import { VectorEngine } from '../engine/VectorEngine';
import { SoftProofController } from '../engine/color/SoftProofController';
import { filterDraftFactor, filterFitsLayer, filterLabel, filterPointParam, getFilter, type FilterJob } from '../utils/filterRegistry';
import { collectGroupTransformLayers } from './workspace/tools/groupTransform';
import { canP2PDeleteLayer, canP2PUpdateLayer, resolveP2PLayerAcl } from '../engine/p2p/p2pLayerAcl';
import { filterPoint } from '../utils/filterPoint';
import { FilterWorkerClient } from '../engine/filterWorkerClient';
import { PluginFilterWorkerClient } from '../plugins/pluginFilterClient';
import { assessFilterCompositeMemory, filterNewLayerPlacement, filterNonEmptyTileCoords } from '../utils/filterMemoryGuard';
import type { FilterTargetOptions } from './FilterTargetBar';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierConfirm } from './atelierDialogStore';
import { AlertCircle, Compass, Eye, Grid2x2, Image as ImageIcon, ImagePlus, Layers, ListVideo, Loader2, Minimize2, Paintbrush, Palette, Sliders } from 'lucide-react';
import { captureLayersForChat } from '../utils/layerChatCapture';
import { LaserPointerOverlay } from './LaserPointerOverlay';
import { type DroppedImages, type ImageDropTarget, ImageImportError, imageEntries, isImageDrag, loadImageEntry, readDroppedImages } from '../utils/imageImport';

/** Where a key types text (a text field), unlike a focused button, slider, checkbox or the page */
const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el?.closest) return false;
  if (el.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) return true;
  const input = el.closest('input');
  return Boolean(input && !['range', 'checkbox', 'radio', 'button', 'color', 'submit', 'reset', 'file'].includes(input.type));
};

function ViewportConsumer<T = ViewportState>({
  subscribe,
  getSnapshot,
  children,
}: {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => T;
  children: (vp: T) => React.ReactNode;
}) {
  const vp = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return <>{children(vp)}</>;
}

const noopViewportSubscribe = () => () => {};

function ConditionalViewportConsumer({
  active,
  subscribe,
  getSnapshot,
  children,
}: {
  active: boolean;
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => ViewportState;
  children: (vp: ViewportState) => React.ReactNode;
}) {
  const vp = useSyncExternalStore(active ? subscribe : noopViewportSubscribe, getSnapshot, getSnapshot);
  return <>{children(vp)}</>;
}

// Opened rarely and heavy (WebGL filter editors, brush packs, timeline, modals): loaded on first use
const BrushSettingsModal = lazy(() => import('./BrushSettingsModal').then((m) => ({ default: m.BrushSettingsModal })));
const ResizeCanvasModal = lazy(() => import('./ResizeCanvasModal').then((m) => ({ default: m.ResizeCanvasModal })));
const CanvasResizeOverlay = lazy(() => import('./CanvasResizeOverlay').then((m) => ({ default: m.CanvasResizeOverlay })));
const RulerControlsModal = lazy(() => import('./RulerControlsModal').then((m) => ({ default: m.RulerControlsModal })));
const ReferenceViewportHUD = lazy(() => import('./ReferenceViewportHUD').then((m) => ({ default: m.ReferenceViewportHUD })));
const TransformOverlay = lazy(() => import('./TransformOverlay').then((m) => ({ default: m.TransformOverlay })));
const KeyframeTransformOverlay = lazy(() => import('./KeyframeTransformOverlay').then((m) => ({ default: m.KeyframeTransformOverlay })));
const KeyframeMotionPathOverlay = lazy(() => import('./KeyframeMotionPathOverlay').then((m) => ({ default: m.KeyframeMotionPathOverlay })));
const MeshWarpOverlay = lazy(() => import('./MeshWarpOverlay').then((m) => ({ default: m.MeshWarpOverlay })));
const PuppetWarpOverlay = lazy(() => import('./PuppetWarpOverlay').then((m) => ({ default: m.PuppetWarpOverlay })));
const TextCanvasEditor = lazy(() => import('./TextCanvasEditor').then((m) => ({ default: m.TextCanvasEditor })));
const ComicStudioOverlay = lazy(() => import('./ComicStudioOverlay').then((m) => ({ default: m.ComicStudioOverlay })));
const AnimationTimelineBar = lazy(() => import('./AnimationTimelineBar').then((m) => ({ default: m.AnimationTimelineBar })));
const StoryboardPanel = lazy(() => import('./StoryboardPanel').then((m) => ({ default: m.StoryboardPanel })));
const XSheetDrawer = lazy(() => import('./XSheetDrawer').then((m) => ({ default: m.XSheetDrawer })));
const CameraFrameOverlay = lazy(() => import('./CameraFrameOverlay').then((m) => ({ default: m.CameraFrameOverlay })));
const CameraToolWindow = lazy(() => import('./CameraToolWindow').then((m) => ({ default: m.CameraToolWindow })));
const LightTableWindow = lazy(() => import('./LightTableWindow').then((m) => ({ default: m.LightTableWindow })));
const LightTableOverlay = lazy(() => import('./LightTableOverlay').then((m) => ({ default: m.LightTableOverlay })));
const AudioTrackWindow = lazy(() => import('./AudioTrackWindow').then((m) => ({ default: m.AudioTrackWindow })));
const LayerFilterDialog = lazy(() => import('./LayerFilterDialog').then((m) => ({ default: m.LayerFilterDialog })));
const AdjustmentLayerDialog = lazy(() => import('./AdjustmentLayerDialog').then((m) => ({ default: m.AdjustmentLayerDialog })));
const LayerAlignWindow = lazy(() => import('./LayerAlignWindow'));
const ColorCurvesModal = lazy(() => import('./ColorCurvesModal').then((m) => ({ default: m.ColorCurvesModal })));
const GradientMapModal = lazy(() => import('./GradientMapModal').then((m) => ({ default: m.GradientMapModal })));
const ColorRangeDialog = lazy(() => import('./ColorRangeDialog').then((m) => ({ default: m.ColorRangeDialog })));
const SubViewPanel = lazy(() => import('./SubViewPanel').then((m) => ({ default: m.SubViewPanel })));
const AutoActionsPanel = lazy(() => import('./AutoActionsPanel').then((m) => ({ default: m.AutoActionsPanel })));

type WebglRecoveryState = 'idle' | 'lost' | 'restoring' | 'failed';
type WebglRecoveryBackup = LayerContextRecoverySnapshot & {
  canvasId: string;
  viewportState: ViewportState;
  vectorStrokesByLayer: Map<string, VectorStroke[]>;
  replayedSeq: number;
  interruptedReplay: boolean;
};

type DeletedLayers = { deleted: string[]; lifted: string[] };
/** While an animation plays, the cels of this many upcoming frames are decoded ahead (in workers) */
const ANIM_PREFETCH_FRAMES = 6;
/** A filter preview still working after this long shows the filter window's light sweep */
const FILTER_REFINING_DELAY_MS = 200;
/** After a draft preview shows, the full one starts if the settings stay put this long */
const FILTER_DRAFT_SETTLE_MS = 100;
/** Touch screens (phones, tablets) are slower: their draft previews start on smaller layers */
const coarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/**
 * Tools that draw, erase, fill, warp or pick on the active layer where the pointer is. With one of
 * them on a layer moved by keyframes, that layer is shown where it is drawn (keyframes paused).
 */
const ORIGINAL_POSITION_TOOLS: ReadonlySet<ToolType> = new Set<ToolType>([
  'brush', 'pencil', 'eraser', 'bucket', 'smart_fill', 'paint_unfilled', 'gradient', 'blur', 'smudge', 'liquify', 'mesh_warp', 'transform',
  'shape', 'shape_rect', 'shape_ellipse', 'shape_line', 'shape_arrow', 'magic_wand', 'lasso', 'select_rect', 'select_ellipse', 'select_polygon', 'select_brush', 'select_eraser',
  'text', 'vector_pen', 'vector_eraser', 'vector_reshape', 'vector_width', 'vector_bezier', 'vector_edit',
]);
const KEEP_CLIPBOARD_KEY = 'atelier_keep_layer_clipboard';
const keepsLayerClipboard = () => {
  try {
    return localStorage.getItem(KEEP_CLIPBOARD_KEY) === '1';
  } catch {
    return false;
  }
};

export interface CanvasProjectAccess {
  canvasId: string;
  ready: boolean;
  readLayers: () => Promise<LayerCanvasItem[]>;
  readExportLayers: () => LayerModel[];
  readLayerTiles: (layerId: string) => Promise<TileData[]>;
  readLayerCroppedPixels: (layerId: string) => Promise<CroppedLayerPixels | null>;
  readVectorStrokes: (layerId: string) => VectorStroke[] | undefined;
  renderPreviewDataUrl: (maxSide?: number) => Promise<string | null>;
  isActivelyDrawing: () => boolean;
  flushEdits: () => Promise<void>;
}

export interface CanvasPluginAccess {
  canvasId: string;
  apply(action: Exclude<PluginAction, { kind: 'message' }>): Promise<boolean>;
  runV2Command(
    plugin: PluginManifestModern,
    commandId: string,
    options?: { onSlowStart?: () => void; signal?: AbortSignal },
  ): Promise<PluginV2Result>;
  runV2PanelAction(
    plugin: PluginManifestModern,
    panelId: string,
    actionId: string,
    values: Record<string, unknown>,
    options?: { onSlowStart?: () => void; signal?: AbortSignal },
  ): Promise<PluginV2Result>;
  selectPluginTool(pluginId: string, toolId: string): void;
  clearPluginTool(): void;
}

export interface CanvasCommandPaletteBridge {
  getBatchLayerTargets: () => { targets: BatchLayerTarget[]; selectedIds: string[] };
  runBatchLayers: NonNullable<BatchAutoActionModalProps['onRunLayerBatch']>;
  getState: () => {
    hasActiveLayer: boolean;
    canEditActiveLayer: boolean;
    canManageLayers: boolean;
    hasSelection: boolean;
    isBusy: boolean;
  };
  getAvailability: () => {
    canUndo: boolean;
    canRedo: boolean;
    canDuplicateLayer: boolean;
    canMergeLayerDown: boolean;
    canDeleteLayer: boolean;
    canRenameLayer: boolean;
    canGroupLayers: boolean;
    canToggleLayerLock: boolean;
    canToggleLayerVisibility: boolean;
    canResizeCanvas: boolean;
    canFilterCurrentLayer: boolean;
    canFilterNewLayer: boolean;
    canLiquify: boolean;
    canMeshWarp: boolean;
    filterPanelOpen: boolean;
    alignPanelOpen: boolean;
    isTouchLayout: boolean;
    mobilePanel: MobilePanelDef['id'] | null;
  };
  undo: () => void;
  redo: () => void;
  flipHorizontalView: () => void;
  fitToScreen: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  addRasterLayer: () => void;
  addVectorLayer: () => void;
  duplicateLayer: () => void;
  mergeLayerDown: () => void;
  deleteLayer: () => void;
  renameLayer: () => void;
  groupSelectedLayers: () => void;
  toggleLayerVisibility: () => void;
  toggleLayerLock: () => void;
  invertSelection: () => void;
  deselect: () => void;
  copyMerged: () => void;
  toggleQuickMask: () => void;
  toggleTimeline: () => void;
  toggleColorStudio: () => void;
  toggleRulersGuides: () => void;
  togglePanel: (id: PanelId) => void;
  openFilter: (filterId: string) => void;
  createAdjustment: (kind: AdjustmentKind) => void;
}

interface CanvasWorkspaceProps {
  canvas: CanvasModel | null;
  wrapAroundEnabled?: boolean;
  onToggleWrapAround?: () => void;
  activeLayer: LayerModel | null;
  layers: LayerModel[];
  layersLoaded: boolean;
  onCanvasResized?: (width: number, height: number, dpi?: number, unit?: CanvasUnit) => void;
  onUpdateCanvasBgColor?: (bgColor: string) => void | Promise<void>;
  /** Small composite preview of the canvas, for the canvas switcher */
  onCanvasThumbnail?: (canvasId: string, dataUrl: string) => void;
  /** Called whenever a local edit modifies pixels/vectors on this canvas */
  onCanvasDirty?: (canvasId: string) => void;
  /** Bumped by the parent to request "open the canvas resize dialog" (menu item) */
  resizeRequest?: number;
  /** 檔案 → 匯入圖片: files picked there, each becomes a new layer (a new id = a new request) */
  importImagesRequest?: { files: File[]; id: number } | null;
  onRequestCreateMyLayer?: () => void;
  onSelectLayer?: (layerId: string) => void;
  onCreateLayer?: (
    name: string,
    blendMode?: BlendMode,
    layerType?: LayerType,
    aboveLayerId?: string | null,
    parentId?: string | null,
    extra?: { meta?: LayerMeta | null; select?: boolean; belowLayerId?: string }
  ) => Promise<LayerModel | null> | void;
  onToggleLock?: (layer: LayerModel) => void;
  onToggleVisibility?: (layer: LayerModel) => void;
  /** A group goes with its content: returns what was deleted and what (others' layers) moved up out of it */
  onDeleteLayer?: (layerId: string, opts?: { keepContents?: boolean }) => void | boolean | DeletedLayers | Promise<void | boolean | DeletedLayers>;
  onReleaseLayer?: (layerId: string) => void;
  onClaimLayer?: (layerId: string, force?: boolean) => void;
  onTransferLayer?: (layerId: string, targetUserId: string) => void;
  roomMembers?: Array<{ userId: string; displayName: string; canvasRole?: string; role?: string }>;
  folderAccess: FolderAccess;
  onReorderLayer?: (layerId: string, newSortOrder: number, ascendingIds?: string[]) => void | Promise<void>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => void | Promise<void>;
  onRegisterGetLayerCanvases?: (access: CanvasProjectAccess | null) => void;
  onRegisterPluginAccess?: (access: CanvasPluginAccess | null) => void;
  onRegisterCommandPaletteBridge?: (bridge: CanvasCommandPaletteBridge | null) => void;
  onActivePluginToolChange?: (toolKey: string | null) => void;
  onRegisterBakeScreentone?: (fn: (layerId: string, params: { density: number; angleRad: number; dotScale: number }) => void) => void;
  onRegisterRecordLayerCreation?: (fn: ((created: LayerModel) => void) | null) => void;
  onQuickEnterCanvas?: () => void;
  onQuickCreateCanvas?: () => void;
  onOpenChat?: () => void;
  onOpenAuth?: () => void;
  onThumbnailsChange?: (thumbnails: Record<string, string>) => void;
}

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  canvas,
  wrapAroundEnabled = false,
  onToggleWrapAround,
  activeLayer,
  layers,
  layersLoaded,
  onCanvasResized,
  onUpdateCanvasBgColor,
  onCanvasThumbnail,
  onCanvasDirty,
  resizeRequest = 0,
  importImagesRequest = null,
  onRegisterPluginAccess,
  onRegisterCommandPaletteBridge,
  onActivePluginToolChange,
  onRequestCreateMyLayer,
  onSelectLayer,
  onCreateLayer,
  onToggleLock,
  onToggleVisibility,
  onDeleteLayer,
  onReleaseLayer,
  onClaimLayer,
  onTransferLayer,
  roomMembers = [],
  folderAccess,
  onReorderLayer,
  onUpdateLayerProps,
  onRegisterGetLayerCanvases,
  onRegisterBakeScreentone,
  onRegisterRecordLayerCreation,
  onQuickEnterCanvas,
  onQuickCreateCanvas,
  onOpenChat,
  onOpenAuth,
  onThumbnailsChange,
}) => {
  const { isGuest, user } = useAuth();

  const {
    members,
    emitCursor,
    emitPreviewDab,
    commitOp: emitOp,
    commitTilePatch: emitTilePatch,
    takeBroadcastOps,
    subscribeOps,
    subscribePreviewDabs,
    getLatestSeq,
    subscribeOwnOpSeq,
    canvasResizedEvent,
    stickers,
    addSticker,
    updateSticker,
    removeSticker,
    toggleVoiceMute,
    followingUserId,
    roomGrid,
    getMemberCameras,
    subscribeMemberViewport,
    emitViewportSync,
    emitMemberTool,
    setFollowTarget,
    updateGridConfig,
    claimGridSlot,
    releaseGridSlot,
    p2pStarSession,
    p2pRoom,
    sendChatMessage,
    sendLaserPointer,
    subscribeLaserPointer,
  } = useSocket();
  const [isGridSlotsOpen, setIsGridSlotsOpen] = useState(false);
  // M2 laser pointer (rooms only): presses draw a fading trail for everyone instead of painting
  const [isLaserActive, setIsLaserActive] = useState(false);
  const exitLaser = useCallback(() => setIsLaserActive(false), []);
  const followingUserIdRef = useRef<string | null>(followingUserId);
  followingUserIdRef.current = followingUserId;
  const applyingFollowCameraRef = useRef(false);
  const emitViewportSyncRef = useRef(emitViewportSync);
  emitViewportSyncRef.current = emitViewportSync;
  const setFollowTargetRef = useRef(setFollowTarget);
  setFollowTargetRef.current = setFollowTarget;

  const resolveCurrentCanvasRole = (): 'owner' | 'admin' | 'editor' | 'viewer' | undefined => {
    const uid = user?.id;
    if (!uid) return undefined;
    const raw =
      members.find((m) => m.userId === uid) ??
      (roomMembers && roomMembers.length > 0 ? roomMembers.find((m) => m.userId === uid) : undefined);
    const roleRaw = raw
      ? ('canvasRole' in raw && raw.canvasRole ? raw.canvasRole : 'role' in raw ? raw.role : undefined)
      : undefined;
    if (roleRaw === 'owner' || roleRaw === 'admin' || roleRaw === 'editor' || roleRaw === 'viewer') {
      return roleRaw;
    }
    if (canvas && canvas.ownerId === uid) return 'owner';
    return undefined;
  };
  const currentCanvasRole = resolveCurrentCanvasRole();
  const isOffline = OfflineSessionStore.isOfflineCanvas(canvas?.id);
  /** This canvas is a live serverless P2P room (its canvas stays "offline", the host checks layer ownership) */
  const isP2PRoomActive = Boolean(canvas && p2pRoom.active && p2pRoom.canvasId === canvas.id);
  const laserSelfId = isP2PRoomActive ? p2pStarSession.getLocalUserId() : (user?.id ?? 'guest');
  useEffect(() => {
    if (isOffline && !isP2PRoomActive) setIsLaserActive(false);
  }, [isOffline, isP2PRoomActive]);
  const isCanvasViewer = !isOffline && !isGuest && user?.serverRole !== 'admin' && currentCanvasRole === 'viewer';
  const isAdmin =
    user?.serverRole === 'admin' ||
    currentCanvasRole === 'owner' ||
    currentCanvasRole === 'admin' ||
    Boolean(canvas && user?.id && canvas.ownerId === user.id);
  // A phone keeps this layout when turned sideways; 桌面模式 switches it to the desktop layout.
  const isPhone = usePhoneLayout();
  const isTouchTablet = useTouchTabletLayout();
  const isTouchCanvasMode = isPhone || isTouchTablet;
  const { t, language } = useI18n();
  const dockLayout = useDockLayout();
  const floatsAllowed = useFloatsAllowed();
  const [toolDockHosts] = useState(() => {
    const align = document.createElement('div');
    const filters = document.createElement('div');
    align.className = 'contents';
    filters.className = 'contents';
    return { align, filters };
  });
  const railRight = !isTouchCanvasMode && dockLayout.railSide === 'right';
  const [mobileSheet, setMobileSheet] = useState<MobilePanelDef['id'] | null>(null);
  const openMobileSheet = (id: MobilePanelDef['id']) => {
    if (dockLayout.panels.members.visible) dockActions.hide('members');
    if (dockLayout.panels.oplog.visible) dockActions.hide('oplog');
    if (id === 'subView') dockActions.show('subView');
    else if (dockLayout.panels.subView.visible) dockActions.hide('subView');
    if (id === 'autoActions') dockActions.show('autoActions');
    else if (dockLayout.panels.autoActions.visible) dockActions.hide('autoActions');
    if (id === 'mirrorView') dockActions.show('mirrorView');
    else if (dockLayout.panels.mirrorView.visible) dockActions.hide('mirrorView');
    if (id === 'history') dockActions.show('history');
    else if (dockLayout.panels.history.visible) dockActions.hide('history');
    setMobileSheet(id);
  };
  const closeMobileSheet = () => {
    if (mobileSheet === 'members' || mobileSheet === 'oplog' || mobileSheet === 'subView' || mobileSheet === 'autoActions'
      || mobileSheet === 'mirrorView' || mobileSheet === 'history') dockActions.hide(mobileSheet);
    setMobileSheet(null);
  };
  const openBrushToolset = () => {
    if (isTouchCanvasMode) openMobileSheet('brushToolset');
    else dockActions.activate('brushToolset');
  };
  const membersPanelVisible = dockLayout.panels.members.visible;
  const oplogPanelVisible = dockLayout.panels.oplog.visible;
  const subViewPanelVisible = dockLayout.panels.subView.visible;
  const autoActionsPanelVisible = dockLayout.panels.autoActions.visible;
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (membersPanelVisible) setMobileSheet('members');
    else setMobileSheet((curr) => (curr === 'members' ? null : curr));
  }, [isTouchCanvasMode, membersPanelVisible]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (oplogPanelVisible) setMobileSheet('oplog');
    else setMobileSheet((curr) => (curr === 'oplog' ? null : curr));
  }, [isTouchCanvasMode, oplogPanelVisible]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (subViewPanelVisible) setMobileSheet('subView');
    else setMobileSheet((curr) => (curr === 'subView' ? null : curr));
  }, [isTouchCanvasMode, subViewPanelVisible]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (autoActionsPanelVisible) setMobileSheet('autoActions');
    else setMobileSheet((curr) => (curr === 'autoActions' ? null : curr));
  }, [isTouchCanvasMode, autoActionsPanelVisible]);
  const historyPanelVisible = dockLayout.panels.history.visible;
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (historyPanelVisible) setMobileSheet('history');
    else setMobileSheet((curr) => (curr === 'history' ? null : curr));
  }, [isTouchCanvasMode, historyPanelVisible]);
  const mirrorViewPanelVisible = dockLayout.panels.mirrorView.visible;
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (mirrorViewPanelVisible) setMobileSheet('mirrorView');
    else setMobileSheet((curr) => (curr === 'mirrorView' ? null : curr));
  }, [isTouchCanvasMode, mirrorViewPanelVisible]);

  const workspaceRef = useRef<HTMLDivElement>(null);
  const hasCanvas = Boolean(canvas);
  useLayoutEffect(() => {
    if (hasCanvas && workspaceRef.current) return playWorkspaceEntrance(workspaceRef.current);
  }, [hasCanvas]);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasMountRef = useRef<HTMLDivElement>(null);
  const pixiAppRef = useRef<Application | null>(null);
  const viewportRef = useRef<CanvasViewport | null>(null);
  const layerManagerRef = useRef<LayerManager | null>(null);
  const wrapAroundRef = useRef(wrapAroundEnabled);
  const toggleWrapAroundRef = useRef(onToggleWrapAround);
  toggleWrapAroundRef.current = onToggleWrapAround;
  const brushRendererRef = useRef<BrushRenderer | null>(null);
  const strokePipelineRef = useRef<StrokePipeline | null>(null);
  const [activeQuickShape, setActiveQuickShape] = useState<QuickShapeCandidate | null>(null);
  const remoteQuickShapePreviews = useRef(new Map<string, { received?: number; shown?: number; committed?: number }>());
  const tileEngineRef = useRef<TileEngine | null>(null);
  const undoByCanvasRef = useRef(new Map<string, ScopedUndoManager>());
  const selectionEngineRef = useRef<SelectionEngine | null>(null);
  const webglFilterEngineRef = useRef<WebGLFilterEngine | null>(null);
  const vectorEngineRef = useRef<VectorEngine | null>(null);
  const lastReplayedCanvasIdRef = useRef<string | null>(null);
  const [isEngineReady, setIsEngineReady] = useState<boolean>(false);
  const [isCanvasPresented, setIsCanvasPresented] = useState(false);
  const requestRenderRef = useRef<() => void>(() => pixiAppRef.current?.render());
  const navigatorSubsRef = useRef(new Set<() => void>());
  const subscribeNavigatorTick = useCallback((refresh: () => void) => {
    navigatorSubsRef.current.add(refresh);
    return () => { navigatorSubsRef.current.delete(refresh); };
  }, []);
  // While an animation plays, the navigator (and the mirror view) keep their picture: the frame
  // playback stops on is drawn once (a redraw per played frame only cost time)
  const navigatorPendingRef = useRef(false);
  const notifyNavigatorDirty = useCallback(() => {
    if (animEngineRef.current?.getIsPlaying()) {
      navigatorPendingRef.current = true;
      return;
    }
    navigatorPendingRef.current = false;
    navigatorSubsRef.current.forEach((refresh) => refresh());
  }, []);
  const renderNavigatorPreview = useCallback((target: HTMLCanvasElement, maxSide: number, options?: { paper?: boolean }) =>
    layerManagerRef.current?.renderNavigatorPreview(target, maxSide, options) ?? false, []);
  /** 同步檢視窗: keeps the shared proxy sharp enough for the panel (the navigator scales it down) */
  const retainPreviewResolution = useCallback((maxSide: number) =>
    layerManagerRef.current?.retainPreviewResolution(maxSide) ?? (() => {}), []);
  const setPlaybackResolutionRef = useRef<(reduced: boolean) => void>(() => {});
  const hydrateBusyRef = useRef<CanvasBusyHandle | null>(null);
  const releaseHydrateBusy = useCallback(() => {
    const handle = hydrateBusyRef.current;
    if (!handle) return;
    hydrateBusyRef.current = null;
    handle.update({ progress: 100 });
    handle.release();
  }, []);
  const presentCanvas = useCallback(() => {
    layerManagerRef.current?.refreshWrapAroundView();
    pixiAppRef.current?.render();
    notifyNavigatorDirty();
    setIsCanvasPresented(true);
    releaseHydrateBusy();
  }, [notifyNavigatorDirty, releaseHydrateBusy]);
  const [engineError, setEngineError] = useState(false);
  const [engineAttempt, setEngineAttempt] = useState(0);
  const [webglRecoveryState, setWebglRecoveryState] = useState<WebglRecoveryState>('idle');
  const webglRecoveryBackupRef = useRef<WebglRecoveryBackup | null>(null);
  const webglRecoveryCanvasIdRef = useRef<string | null>(null);
  const webglRecoveryCountRef = useRef(0);
  const recoveredSeqByLayerRef = useRef(new Map<string, number>());
  const pendingRecoveryOpsRef = useRef<OpBroadcastPacket[]>([]);

  // References to keep callbacks fresh and avoid stale closures
  const activeLayerRef = useRef(activeLayer);
  activeLayerRef.current = activeLayer;
  const userRef = useRef(user);
  userRef.current = user;
  const brushPropsRef = useRef<BrushProperties | null>(null);
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const [selectedLayerIds, setSelectedLayerIds] = useState<Set<string>>(new Set());
  const selectedLayerIdsRef = useRef(selectedLayerIds);
  selectedLayerIdsRef.current = selectedLayerIds;
  const [adjustmentEditor, setAdjustmentEditor] = useState<{
    layer: LayerModel; sequence: number; open: boolean;
    targetWindow: (Window & typeof globalThis) | null;
    editedDraft: { current: LayerAdjustment | null };
  } | null>(null);
  const adjustmentEditorRef = useRef(adjustmentEditor);
  const creatingAdjustmentRef = useRef(false);
  const adjustmentSavesRef = useRef(new Map<string, {
    canvasId: string; paramsKey: string; timer: number; write: Promise<void>;
  }>());
  useEffect(() => {
    setSelectedLayerIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [canvas?.id]);
  useEffect(() => {
    setSelectedLayerIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(layers.map((l) => l.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [layers]);

  // Personal eye: this viewer's own show/hide overrides, kept on this device per canvas, never synced
  const localVisKey = canvas ? `atelier_local_vis_${canvas.id}` : '';
  const [localVisibility, setLocalVisibility] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      setLocalVisibility(localVisKey ? JSON.parse(localStorage.getItem(localVisKey) || '{}') : {});
    } catch {
      setLocalVisibility({});
    }
  }, [localVisKey]);
  const toggleLocalVisibility = (layerId: string) => {
    setLocalVisibility((prev) => {
      const next = { ...prev };
      if (layerId in next) delete next[layerId];
      else next[layerId] = !(layersRef.current.find((l) => l.id === layerId)?.isVisible ?? true);
      try {
        if (localVisKey) localStorage.setItem(localVisKey, JSON.stringify(next));
      } catch {
        // storage blocked: the override still applies for this session
      }
      return next;
    });
  };
  const localVisibilityRef = useRef(localVisibility);
  localVisibilityRef.current = localVisibility;

  const colorPreferencesKey = canvas ? `atelier_layer_colors_${canvas.id}` : '';
  const loadColorPreferences = () => {
    let saved: string | null = null;
    try { if (colorPreferencesKey) saved = localStorage.getItem(colorPreferencesKey); } catch { /* Storage unavailable. */ }
    return { key: colorPreferencesKey, values: readLayerColorPreferences(isOffline, saved) };
  };
  const [colorPreferences, setColorPreferences] = useState(loadColorPreferences);
  if (colorPreferences.key !== colorPreferencesKey) setColorPreferences(loadColorPreferences());
  useEffect(() => {
    if (!colorPreferencesKey || colorPreferences.key !== colorPreferencesKey) return;
    try { localStorage.setItem(colorPreferencesKey, JSON.stringify(colorPreferences.values)); } catch { /* Keep the session values. */ }
  }, [colorPreferencesKey, colorPreferences]);
  const { paletteColorMode, localPaletteColors, localLayerColors, localPaperColor, paperVisible } = colorPreferences.values;
  // 用紙紋理: this viewer's grain for this canvas (never sent to the room)
  const paperTexture = usePaperTexture(canvas?.id);
  const setPaletteColorMode = (mode: PaletteColorDisplayMode) => setColorPreferences((prev) => ({
    ...prev, values: { ...prev.values, paletteColorMode: mode },
  }));
  const setLocalPaperColor = (color: string | null) => setColorPreferences((prev) => ({
    ...prev, values: { ...prev.values, localPaperColor: color },
  }));
  const changePaperColor = (color: string | null, scope: 'local' | 'synced') => {
    if (!isOffline && scope === 'local') {
      setLocalPaperColor(color);
    } else if (color !== null && onUpdateCanvasBgColor && (isOffline || isAdmin)) {
      setLocalPaperColor(null);
      void onUpdateCanvasBgColor(color);
    }
  };
  const effectivePaperColor = getEffectivePaperColor(canvas?.bgColor, localPaperColor, isOffline);
  const colorPreviewRef = useRef({ effectivePaperColor, paperVisible, localLayerColors });
  colorPreviewRef.current = { effectivePaperColor, paperVisible, localLayerColors };
  // The animation folder the timeline plays and its player (set in the animation section below)
  const animFolderIdRef = useRef<string | null>(null);
  const animEngineRef = useRef<AnimationEngine | null>(null);
  // Onion skin is drawn only while this viewer has the timeline open: painters who merely see an
  // animation folder (or never opened the timeline) get no tinted neighbours on their screen
  const animTimelineOpenRef = useRef(false);
  // Light table (透光桌): reference cels this viewer picked, per canvas (like onion skin, never in the file)
  const [lightTable, setLightTable] = useState<LightTableState>(() => loadLightTable(canvas?.id));
  const lightTableRef = useRef(lightTable);
  lightTableRef.current = lightTable;
  useEffect(() => setLightTable(loadLightTable(canvas?.id)), [canvas?.id]);
  const updateLightTable = (fn: (s: LightTableState) => LightTableState) => {
    const next = fn(lightTableRef.current);
    lightTableRef.current = next;
    saveLightTable(canvas?.id, next);
    setLightTable(next);
  };
  /** The light table under the cel on screen in the edited track (Phase E2 per-reference transforms & tint) */
  const lightViewFor = (ls: LayerModel[], time: number) => {
    const state = lightTableRef.current;
    const folderId = animFolderIdRef.current;
    if (!state.enabled || !folderId) return null;
    const entries = celEntriesOf(ls, folderId);
    const ids = lightIdsFor(state, folderId, celLayerOf(entries[entryIndexAt(entries, time)]));
    if (!ids.size) return null;
    const cw = canvas?.width ?? 0;
    const ch = canvas?.height ?? 0;
    const items = new Map<string, LightTableDisplayItem>();
    for (const id of ids) {
      const tr = getLightTableTransform(state, id);
      const affine = lightTableTransformToAffine(tr, cw, ch);
      const tintNum =
        tr.tintMode !== 'original' && tr.tint
          ? parseInt(tr.tint.replace('#', ''), 16) || undefined
          : undefined;
      items.set(id, {
        opacity: tr.opacity,
        ...(affine.isIdentity ? {} : { transform: affine }),
        ...(tintNum !== undefined ? { tint: tintNum } : {}),
        ...(tr.tintMode === 'shade' ? { tintMode: 'shade' as const } : {}),
      });
    }
    return { opacity: state.opacity, ids, items };
  };
  // Phase E1/E2/E3 state: 2D Camera, Light Table v2 ToolWindow, and Local Audio Tracks
  const [cameraWindowOpen, setCameraWindowOpen] = useState(false);
  const [cameraPreviewActive, setCameraPreviewActive] = useState(false);
  const cameraPreviewActiveRef = useRef(false);
  cameraPreviewActiveRef.current = cameraPreviewActive;
  const [cameraPreviewRect, setCameraPreviewRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const savedViewportBeforeCamRef = useRef<ViewportState | null>(null);
  const [lightWindowOpen, setLightWindowOpen] = useState(false);
  const [selectedLightRefId, setSelectedLightRefId] = useState<string | null>(null);
  const [lightCanvasDragMode, setLightCanvasDragMode] = useState(false);
  // 線條簡化・自動接線 (Phase 5.3): this painter's settings; the actions report what they did
  const vectorCleanup = useSyncExternalStore(subscribeVectorCleanup, getVectorCleanup);
  const runVectorSimplify = async () => {
    const v = t.animPro.vector;
    const res = await vector.simplifyVectorLines(getVectorCleanup().strength);
    if (!res) return;
    if (!res.lines) return warn(v.noLines, 1600);
    if (res.after >= res.before) return warn(v.nothingToSimplify, 1600);
    const percent = Math.round((1 - res.after / res.before) * 100);
    warn(v.simplified.replace('{lines}', String(res.lines)).replace('{before}', String(res.before)).replace('{after}', String(res.after)).replace('{percent}', String(percent)), 2600);
  };
  const runVectorConnect = () => {
    const v = t.animPro.vector;
    const res = vector.connectVectorLines(getVectorCleanup().connectTolerance);
    if (!res) return;
    if (!res.joins && !res.closed) return warn(v.nothingToConnect, 1600);
    warn(v.connected.replace('{joins}', String(res.joins)).replace('{closed}', String(res.closed)), 2200);
  };
  // Out-of-Pegs (離位描繪): handles on the canvas for the previous / next onion-skin drawing
  const [pegEdit, setPegEdit] = useState(false);
  const [pegSide, setPegSide] = useState<'prev' | 'next'>('prev');
  /** Animation keys handled outside the engine effect: Toggle Pegs and 高速翻頁 (drawing-aware flip) */
  const animProKeysRef = useRef({
    togglePegs: () => {},
    startScrub: (_code: string) => {},
    endScrub: (_code?: string) => {},
  });
  const animProTextRef = useRef(t.animPro);
  animProTextRef.current = t.animPro;
  const [audioWindowOpen, setAudioWindowOpen] = useState(false);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [xsheetOpen, setXsheetOpen] = useState(false);
  const [storyboardDoc, setStoryboardDoc] = useState<StoryboardDocument>(() =>
    createEmptyStoryboard(24, canvas?.title || ''),
  );
  useEffect(() => {
    const activeCanvasId = canvas?.id;
    const activeCanvasTitle = canvas?.title || '';
    if (!activeCanvasId) return;
    let active = true;
    const defaultFps = animEngineRef.current?.getFps() ?? 24;
    void StoryboardStore.load(activeCanvasId, defaultFps).then((loaded) => {
      if (!active) return;
      if (loaded) {
        setStoryboardDoc(loaded);
        return;
      }
      const fromFolder = layersRef.current.find((l) => l.layerType === 'group' && l.meta?.animation?.storyboard)
        ?.meta?.animation?.storyboard;
      const normalized = normalizeStoryboardDocument(fromFolder, defaultFps);
      setStoryboardDoc(normalized ?? createEmptyStoryboard(defaultFps, activeCanvasTitle));
    });
    const unsub = StoryboardStore.subscribe((changedCanvasId, nextDoc) => {
      if (!active || changedCanvasId !== activeCanvasId) return;
      if (nextDoc) setStoryboardDoc(nextDoc);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [canvas?.id, canvas?.title]);
  const updateStoryboardDoc = useCallback(
    (next: StoryboardDocument) => {
      setStoryboardDoc(next);
      if (canvas?.id) void StoryboardStore.save(canvas.id, next);
    },
    [canvas?.id],
  );
  const [audioScrubEnabled, setAudioScrubEnabled] = useState(true);
  const audioScrubEnabledRef = useRef(true);
  audioScrubEnabledRef.current = audioScrubEnabled;
  const [audioAssetSummaries, setAudioAssetSummaries] = useState<Record<string, AudioAssetSummary>>({});
  const audioPlayerRef = useRef<AudioTrackPlayer | null>(null);
  if (!audioPlayerRef.current) audioPlayerRef.current = new AudioTrackPlayer();
  useEffect(() => () => { audioPlayerRef.current?.destroy(); }, []);

  const cameraLayer = useMemo(() => findCameraLayer(layers), [layers]);
  const cameraLayerRef = useRef<LayerModel | null>(cameraLayer);
  cameraLayerRef.current = cameraLayer;
  const audioLayers = useMemo(() => layers.filter(isAudioLayer), [layers]);
  const audioLayersRef = useRef<LayerModel[]>(audioLayers);
  audioLayersRef.current = audioLayers;

  const canvasMetaRef = useRef(canvas);
  canvasMetaRef.current = canvas;
  const syncCameraPreviewViewport = useCallback((frame: number) => {
    const cam = cameraLayerRef.current;
    const vp = viewportRef.current;
    const c = canvasMetaRef.current;
    if (!cameraPreviewActiveRef.current || !cam || !cam.isVisible || !cam.meta?.camera || !vp || !c) return;
    const screen = pixiAppRef.current?.screen;
    const viewW = screen?.width || window.innerWidth;
    const viewH = screen?.height || window.innerHeight;
    const ev = evaluateCameraFrame(cam.meta.camera, cam.meta.keyframes, frame, c.width, c.height);
    const pv = computeCameraPreviewViewport(ev, c.width, c.height, viewW, viewH);
    const current = vp.getState();
    if (current.zoom !== pv.zoom || current.panX !== pv.panX || current.panY !== pv.panY ||
        current.rotation !== pv.rotation || current.mirrorX || current.mirrorY) {
      vp.setState({ zoom: pv.zoom, panX: pv.panX, panY: pv.panY, rotation: pv.rotation, mirrorX: false, mirrorY: false });
    }
    setCameraPreviewRect((rect) => {
      const next = pv.frameRect;
      return rect && rect.x === next.x && rect.y === next.y && rect.width === next.width && rect.height === next.height ? rect : next;
    });
  }, []);
  const syncCameraPreviewViewportRef = useRef(syncCameraPreviewViewport);
  syncCameraPreviewViewportRef.current = syncCameraPreviewViewport;

  const setCameraPreviewMode = useCallback((next: boolean) => {
    const vp = viewportRef.current;
    if (next) {
      const cam = cameraLayerRef.current;
      if (!cam || !cam.isVisible || !cam.meta?.camera || !vp) return;
      if (!cameraPreviewActiveRef.current) {
        savedViewportBeforeCamRef.current = vp.getState();
      }
      cameraPreviewActiveRef.current = true;
      setCameraPreviewActive(true);
      syncCameraPreviewViewportRef.current(animEngineRef.current?.getTime() ?? 0);
    } else {
      cameraPreviewActiveRef.current = false;
      setCameraPreviewActive(false);
      setCameraPreviewRect(null);
      if (savedViewportBeforeCamRef.current && vp) {
        vp.setState(savedViewportBeforeCamRef.current);
        savedViewportBeforeCamRef.current = null;
      }
    }
  }, []);

  // Refresh local IndexedDB waveform summaries whenever audio layers or local audio storage change
  const audioAssetIdKey = audioLayers.map((l) => l.meta?.audio?.localAssetId ?? '').join('|');
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      const ids = audioLayersRef.current.map((l) => l.meta?.audio?.localAssetId ?? '').filter(Boolean);
      if (ids.length === 0) {
        if (!cancelled) setAudioAssetSummaries({});
        return;
      }
      void loadAudioAssetSummaries(ids).then((map) => {
        if (!cancelled) setAudioAssetSummaries(map);
      });
    };
    refresh();
    const unsub = subscribeAudioAssets(refresh);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [audioAssetIdKey]);

  // Keep camera preview aligned when camera layer/keyframes change or exit preview if camera is removed/hidden
  useEffect(() => {
    if (!cameraPreviewActive) return;
    if (!cameraLayer || !cameraLayer.isVisible || !cameraLayer.meta?.camera) {
      setCameraPreviewMode(false);
      return;
    }
    syncCameraPreviewViewport(animEngineRef.current?.getTime() ?? 0);
  }, [cameraPreviewActive, cameraLayer, syncCameraPreviewViewport, setCameraPreviewMode]);

  // Keep camera preview aligned on window resize
  useEffect(() => {
    if (!cameraPreviewActive) return;
    const onResize = () => syncCameraPreviewViewportRef.current(animEngineRef.current?.getTime() ?? 0);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [cameraPreviewActive]);
  /**
   * What this viewer's screen shows: the personal eyes, and in every animation folder the cel at
   * the current frame (the edited folder plus onion skin). `time` renders one frame for export;
   * `only` keeps just those animation folders (solo / team export).
   */
  // The keyframed layer being drawn on (set below once the tool and the timeline are known)
  const originalEditRef = useRef<string | null>(null);
  const liveKeyframePreviewRef = useRef<{ layerId: string; frame: number; evaluated: EvaluatedTransform } | null>(null);
  const displayLayersFor = (ls: LayerModel[], opts: { personal?: boolean; time?: number; only?: Set<string> | null } = {}) => {
    const vis = localVisibilityRef.current;
    let local = opts.personal === false ? ls : ls.map((l) => (l.id in vis ? { ...l, isVisible: vis[l.id] } : l));
    const engine = animEngineRef.current;
    const exporting = opts.time !== undefined;
    const preview = !exporting ? liveKeyframePreviewRef.current : null;
    if (preview) {
      local = local.map((l) => {
        if (l.id !== preview.layerId) return l;
        const kfs = l.meta?.keyframes ?? [];
        const merged = buildKeyframeFromEval(kfs, preview.frame, preview.evaluated);
        return { ...l, meta: { ...(l.meta ?? {}), keyframes: upsertTransformKeyframe(kfs, merged) } };
      });
    }
    const aids = !exporting && engine && !engine.getIsPlaying() && animTimelineOpenRef.current; // onion skin, light table
    return animationDisplay(
      local,
      {
        time: exporting ? opts.time! : engine?.getTime() ?? 0,
        activeFolderId: animFolderIdRef.current,
        onion: aids ? engine.getOnionSkinConfig() : null,
        only: opts.only ?? null,
        light: aids ? lightViewFor(local, engine.getTime()) : null,
        // Out-of-Pegs: onion-skin drawings this viewer moved off their pegs
        pegs: aids ? pegTransformsFor(lightTableRef.current, canvas?.width ?? 0, canvas?.height ?? 0) : null,
        // Drawing on a keyframed layer: shown where it is drawn (never in playback or in files)
        original: !exporting && !engine?.getIsPlaying() ? originalEditRef.current : null,
      },
      canvas?.width ?? 0,
      canvas?.height ?? 0
    );
  };
  const displayLayersRef = useRef(layers);
  displayLayersRef.current = displayLayersFor(layers);

  // External thumbnail store: updating a layer thumbnail only re-renders its <img> cell, never CanvasWorkspace
  const thumbnailsRef = useRef<Record<string, string>>({});
  const thumbListenersRef = useRef(new Set<() => void>());
  const onThumbnailsChangeRef = useRef(onThumbnailsChange);
  onThumbnailsChangeRef.current = onThumbnailsChange;
  const notifyThumbnails = useCallback(() => {
    for (const cb of thumbListenersRef.current) cb();
    onThumbnailsChangeRef.current?.(thumbnailsRef.current);
  }, []);
  const publishThumbnail = useCallback((layerId: string, url: string) => {
    if (thumbnailsRef.current[layerId] === url) return;
    thumbnailsRef.current = { ...thumbnailsRef.current, [layerId]: url };
    notifyThumbnails();
  }, [notifyThumbnails]);
  const resetThumbnails = useCallback(() => {
    if (!Object.keys(thumbnailsRef.current).length) return;
    thumbnailsRef.current = {};
    notifyThumbnails();
  }, [notifyThumbnails]);
  const subscribeThumbnails = useCallback((cb: () => void) => {
    thumbListenersRef.current.add(cb);
    return () => { thumbListenersRef.current.delete(cb); };
  }, []);
  const getThumbnailsSnapshot = useCallback(() => thumbnailsRef.current, []);

  const canvasThumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasThumbReqSeqRef = useRef(0);
  const onCanvasThumbnailRef = useRef(onCanvasThumbnail);
  onCanvasThumbnailRef.current = onCanvasThumbnail;
  const onCanvasDirtyRef = useRef(onCanvasDirty);
  onCanvasDirtyRef.current = onCanvasDirty;
  // Whole-canvas preview for the canvas switcher, debounced and deferred while actively drawing
  const scheduleCanvasThumbnail = useCallback(() => {
    const lm = layerManagerRef.current;
    const canvasId = canvas?.id;
    if (!lm || !canvasId) return;
    const seq = ++canvasThumbReqSeqRef.current;
    const isCurrent = () => canvasThumbReqSeqRef.current === seq && layerManagerRef.current === lm;
    const busy = () => isReplayingRef.current || lm.isActivelyDrawing() || strokePipelineRef.current?.getIsDrawing();
    if (canvasThumbTimerRef.current) clearTimeout(canvasThumbTimerRef.current);
    canvasThumbTimerRef.current = setTimeout(() => {
      canvasThumbTimerRef.current = null;
      if (!isCurrent()) return;
      if (busy()) {
        scheduleCanvasThumbnail();
        return;
      }
      const version = lm.getVisibleCompositeVersion();
      void lm.getCanvasThumbnailAsync().then((url) => {
        if (!isCurrent()) return;
        if (busy() || lm.getVisibleCompositeVersion() !== version) scheduleCanvasThumbnail();
        else if (url) onCanvasThumbnailRef.current?.(canvasId, url);
      });
    }, 1200);
  }, [canvas?.id]);

  const remoteThumbAtRef = useRef(new Map<string, number>());
  const refreshLayerThumbnail = useCallback((layerId: string, fromRemote = false) => {
    if (!layerManagerRef.current) return;
    if (fromRemote) {
      const now = performance.now();
      const last = remoteThumbAtRef.current.get(layerId);
      if (last !== undefined && now - last < 4000) return;
      remoteThumbAtRef.current.set(layerId, now);
    }
    const thumb = layerManagerRef.current.getLayerThumbnail(layerId, 64, fromRemote);
    if (thumb) publishThumbnail(layerId, thumb);
    if (!fromRemote) scheduleCanvasThumbnail();
  }, [publishThumbnail, scheduleCanvasThumbnail]);
  const requestLayerPanelThumbnail = useCallback((id: string) => {
    if (!isReplayingRef.current) refreshLayerThumbnail(id, false);
  }, [refreshLayerThumbnail]);

  type LocalTileCommit = {
    clientOpId: string;
    layerId: string;
    seq: number | null;
    baseSeq: number;
    beforeTiles: Map<string, TileData>;
    afterTiles: Map<string, TileData>;
    createdAt: number;
    historyOp?: ScopedUndoOp;
  };
  const recentLocalCommitsRef = useRef<LocalTileCommit[]>([]);
  const localClientOpsRef = useRef<Set<string>>(new Set());
  const appliedClientOpsRef = useRef<Set<string>>(new Set());
  const appliedVectorOpsRef = useRef<Set<string>>(new Set());
  const appliedFootprintOpsRef = useRef<Set<string>>(new Set());
  const speculativeConcurrencyOpsRef = useRef<Set<string>>(new Set());
  const rememberOpId = (set: Set<string>, id: string) => {
    set.add(id);
    if (set.size > 500) {
      const first = set.values().next().value;
      if (first !== undefined) set.delete(first);
    }
  };
  useEffect(() => {
    recentLocalCommitsRef.current = [];
    pendingRecoveryOpsRef.current = [];
    localClientOpsRef.current.clear();
    appliedClientOpsRef.current.clear();
    appliedVectorOpsRef.current.clear();
    appliedFootprintOpsRef.current.clear();
    speculativeConcurrencyOpsRef.current.clear();
  }, [canvas?.id]);
  useEffect(() => {
    return subscribeOwnOpSeq((clientOpId, seq) => {
      const rec = recentLocalCommitsRef.current.find((r) => r.clientOpId === clientOpId);
      if (rec) {
        rec.seq = seq;
        if (rec.historyOp) {
          rec.historyOp.seq = seq;
          rec.historyOp = undefined;
        }
      }
    });
  }, [subscribeOwnOpSeq]);

  const trackLocalCommit = (
    layerId: string,
    clientOpId: string,
    baseSeq: number,
    beforeTiles: TileData[],
    afterTiles: TileData[],
    historyOp?: ScopedUndoOp
  ) => {
    if (OfflineSessionStore.isOfflineCanvas(canvas?.id)) return;
    const beforeMap = new Map<string, TileData>();
    for (const t of beforeTiles) if (t) beforeMap.set(`${t.col}_${t.row}`, t);
    const afterMap = new Map<string, TileData>();
    for (const t of afterTiles) if (t) afterMap.set(`${t.col}_${t.row}`, t);
    recentLocalCommitsRef.current.push({
      clientOpId,
      layerId,
      seq: null,
      baseSeq,
      beforeTiles: beforeMap,
      afterTiles: afterMap,
      createdAt: Date.now(),
      historyOp,
    });
    if (recentLocalCommitsRef.current.length > 60) recentLocalCommitsRef.current.shift();
  };

  // Every committed edit is the layer's new baseline. Tools that skipped this left the ping-pong
  // buffer (the "before" state of the next stroke) stale, so the next undo or two-finger gesture
  // wiped what they had just done; the layer thumbnail went stale the same way.
  const commitOp = (layerId: string, opType: string, payload: unknown, alreadySynced = false) => {
    if (webglRecoveryCanvasIdRef.current === canvas?.id || layerManagerRef.current?.isContextLost()) return;
    // A brush commit finished off the main thread synced when it read its tiles; syncing now would
    // copy the stroke that may have started since into the next stroke's before-state
    if (!alreadySynced) layerManagerRef.current?.syncPingPong(layerId);
    refreshLayerThumbnail(layerId);
    if (!isReplayingRef.current && canvas?.id) onCanvasDirtyRef.current?.(canvas.id);
    const pObj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const clientOpId = typeof pObj?.clientOpId === 'string'
      ? pObj.clientOpId
      : `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (!OfflineSessionStore.isOfflineCanvas(canvas?.id)) rememberOpId(localClientOpsRef.current, clientOpId);
    const baseSeq = typeof pObj?.baseSeq === 'number' ? pObj.baseSeq : getLatestSeq();
    const tiles = Array.isArray(pObj?.tiles) ? (pObj!.tiles as TileData[]) : null;
    if (tiles?.length) {
      const latestUndo = scopedUndoRef.current.peekLatestForLayer(layerId);
      if (latestUndo?.beforeTiles?.length) {
        const historyOp = (opType === 'STROKE' || opType === 'ERASE') && latestUndo.opType === opType
          ? latestUndo
          : undefined;
        if (historyOp) historyOp.baseSeq = baseSeq;
        trackLocalCommit(layerId, clientOpId, baseSeq, latestUndo.beforeTiles, tiles, historyOp);
      }
    }
    const targetLayer = layersRef.current.find((l) => l.id === layerId);
    const layerMeta = targetLayer?.layerType === 'mask' ? { layerType: 'mask' as const } : {};
    emitOp(layerId, opType, pObj ? { ...pObj, ...layerMeta, baseSeq, clientOpId } : payload);
  };
  const commitTilePatch = (
    layerId: string,
    tiles: TileData[],
    isUndo: boolean = false,
    actionDesc?: string,
    alreadySynced = false,
    explicitBeforeTiles?: TileData[],
    history?: Pick<TilePatchPacket, 'targetOpSeq' | 'historyTiles'>
  ) => {
    if (webglRecoveryCanvasIdRef.current === canvas?.id || layerManagerRef.current?.isContextLost()) return;
    // (an edit committed off the main thread synced when it queued its reads, like the brush)
    if (!alreadySynced) layerManagerRef.current?.syncPingPong(layerId);
    refreshLayerThumbnail(layerId);
    if (!isReplayingRef.current && canvas?.id) onCanvasDirtyRef.current?.(canvas.id);
    const clientOpId = `cop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (!OfflineSessionStore.isOfflineCanvas(canvas?.id)) rememberOpId(localClientOpsRef.current, clientOpId);
    const baseSeq = getLatestSeq();
    if (tiles?.length) {
      const latestUndo = !isUndo && actionDesc !== 'REDO' ? scopedUndoRef.current.peekLatestForLayer(layerId) : undefined;
      const before = explicitBeforeTiles ?? latestUndo?.beforeTiles;
      if (before?.length) {
        const historyOp = before === latestUndo?.beforeTiles && tiles === latestUndo.afterTiles ? latestUndo : undefined;
        if (historyOp) historyOp.baseSeq = baseSeq;
        trackLocalCommit(layerId, clientOpId, baseSeq, before, tiles, historyOp);
      }
    }
    const targetLayer = layersRef.current.find((l) => l.id === layerId);
    emitTilePatch(layerId, tiles, isUndo, actionDesc, {
      baseSeq,
      clientOpId,
      ...(targetLayer?.layerType === 'mask' ? { layerType: 'mask' as const } : {}),
      ...history,
    });
  };

  // Initial snapshot/op replay bookkeeping for the live op queue (see applyRemoteOp)
  const isReplayingRef = useRef<boolean>(false);
  const replayedSeqRef = useRef<number>(0);

  // Phase 10: Vector Engine & Color Curves / Gradient Map Modals
  const [isColorCurvesOpen, setIsColorCurvesOpen] = useState<boolean>(false);
  const [isGradientMapOpen, setIsGradientMapOpen] = useState<boolean>(false);
  const [isColorRangeOpen, setIsColorRangeOpen] = useState<boolean>(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuOpenRef = useRef(false);
  filterMenuOpenRef.current = filterMenuOpen;
  // The filter window keeps showing its last filter while it fades out, so the id outlives filterMenuOpen
  const [layerFilterId, setLayerFilterId] = useState<string | null>(null);
  const shownFilterId = filterMenuOpen ? layerFilterId : null;
  const filterModalOpenRef = useRef(false);
  filterModalOpenRef.current = Boolean(shownFilterId || isColorCurvesOpen || isGradientMapOpen);
  const filterIdRef = useRef(shownFilterId);
  filterIdRef.current = shownFilterId;
  /** One resident filter worker for this canvas (created on first use, idles out on its own) */
  const filterWorkerRef = useRef<FilterWorkerClient | null>(null);
  /** Dedicated QuickJS filter worker for Plugin API v2 filters (strictly isolated from layer-filter.worker.ts) */
  const pluginFilterWorkerRef = useRef<PluginFilterWorkerClient | null>(null);
  const filterRequestRef = useRef(0);
  const [filterBusy, setFilterBusy] = useState(false);
  /** A preview is still being worked out (a draft is shown, or it is slow): the filter window shows a light sweep */
  const [filterRefining, setFilterRefining] = useState(false);
  const filterRefineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The layer's tone counts for the levels window (counted by the filter worker on the first preview) */
  const [filterHistogram, setFilterHistogram] = useState<Uint32Array | null>(null);
  const filterHistogramRef = useRef<Uint32Array | null>(null);
  /** ≤ 65 536-pixel sample of the same pixels: the levels window's live L / R / G / B histograms */
  const [filterHistogramSample, setFilterHistogramSample] = useState<HistogramSample | null>(null);
  /** 處理前｜處理後 split of the filter preview on the canvas */
  const filterSplitViewRef = useRef<FilterSplitView | null>(null);
  const filterSplitState = useFilterSplit();
  /** Apply filter onto a new composited raster layer directly above the active layer */
  const [filterApplyNewLayer, setFilterApplyNewLayer] = useState(false);
  const filterApplyNewLayerRef = useRef(false);
  filterApplyNewLayerRef.current = filterApplyNewLayer;
  const [filterIncludeBg, setFilterIncludeBg] = useState(false);
  const filterIncludeBgRef = useRef(false);
  filterIncludeBgRef.current = filterIncludeBg;
  const [filterMemoryConfirm, setFilterMemoryConfirm] = useState<{ openFilter?: { id?: string } } | null>(null);
  const filterMemoryConfirmedRef = useRef<string | null>(null);
  const filterPreviewRef = useRef<
    | { kind: 'layer'; item: NonNullable<ReturnType<LayerManager['getLayerItem']>>; texture: RenderTexture }
    | { kind: 'overlay'; texture: RenderTexture; beforePixels?: Uint8Array; before?: RenderTexture }
    | null
  >(null);
  /**
   * The layer's (or visible composite's) pixels as read for the last preview, kept while its
   * version shows nothing has changed since: the next preview skips reading back from the GPU.
   */
  const filterSourceRef = useRef<
    | { kind: 'layer'; item: NonNullable<ReturnType<LayerManager['getLayerItem']>>; version: number; width: number; height: number; pixels: Uint8Array }
    | { kind: 'composite'; version: string; includeBg: boolean; width: number; height: number; pixels: Uint8Array }
    | null
  >(null);

  // Tools & Properties State
  const [currentTool, setCurrentTool] = useState<ToolType>('brush');
  const subToolState = useSubToolStore();
  const applyingSubToolRef = useRef(false);
  const restoredSubToolRef = useRef(false);
  const [appliedSubToolId, setAppliedSubToolId] = useState<SubToolId | null>(null);
  const currentToolRef = useRef(currentTool);
  currentToolRef.current = currentTool;

  // Phase 5.1: Broadcast active tool & sync Follow Camera viewport
  const applySharedCamera = useCallback(
    (camera: ViewportCameraState) => {
      const vp = viewportRef.current;
      const host = containerRef.current;
      if (!vp || !host || !canvas) return;
      const w = host.clientWidth || window.innerWidth;
      const h = host.clientHeight || window.innerHeight;
      if (w <= 0 || h <= 0) return;
      const nextState = cameraToViewportState(camera, w, h, canvas.width, canvas.height, vp.getDisplayScale());
      applyingFollowCameraRef.current = true;
      try {
        vp.setState(nextState);
      } finally {
        applyingFollowCameraRef.current = false;
      }
    },
    [canvas]
  );

  useEffect(() => {
    if (!canvas || isOffline) return;
    emitMemberTool(currentTool);
  }, [canvas?.id, isOffline, currentTool]);

  useEffect(() => {
    if (!canvas || isOffline) return;
    return subscribeMemberViewport((packet) => {
      if (followingUserIdRef.current && packet.userId === followingUserIdRef.current) {
        applySharedCamera(packet.camera);
      }
    });
  }, [canvas?.id, isOffline, subscribeMemberViewport, applySharedCamera]);

  useEffect(() => {
    if (!followingUserId || !canvas || isOffline) return;
    const cached = getMemberCameras().get(followingUserId);
    if (cached) applySharedCamera(cached);
  }, [followingUserId, canvas?.id, isOffline, getMemberCameras, applySharedCamera]);

  const handleFocusGridSlot = useCallback(
    (slotIndex: number) => {
      const vp = viewportRef.current;
      const host = containerRef.current;
      if (!vp || !host || !canvas) return;
      if (followingUserIdRef.current) setFollowTargetRef.current(null);
      const w = host.clientWidth || window.innerWidth;
      const h = host.clientHeight || window.innerHeight;
      const cam = getGridSlotCamera(roomGrid, slotIndex, canvas.width, canvas.height, w, h, vp.getDisplayScale());
      if (!cam) return;
      const nextState = cameraToViewportState(cam, w, h, canvas.width, canvas.height, vp.getDisplayScale());
      vp.setState(nextState);
    },
    [canvas, roomGrid]
  );

  // Plugin API v2.5: enabled custom tools, active tool selection, per-tool options, and pointer stroke controller
  const installedPlugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins);
  const pluginTools = useMemo(() => collectEnabledPluginTools(installedPlugins), [installedPlugins]);
  const [activePluginToolKey, setActivePluginToolKey] = useState<string | null>(null);
  const activePluginTool = useMemo<RegisteredPluginTool | null>(
    () => (activePluginToolKey ? pluginTools.find((item) => item.key === activePluginToolKey) ?? null : null),
    [pluginTools, activePluginToolKey],
  );
  const activePluginToolRef = useRef<RegisteredPluginTool | null>(null);
  activePluginToolRef.current = activePluginTool;
  const [pluginToolOptionsByKey, setPluginToolOptionsByKey] = useState<
    Record<string, Record<string, string | number | boolean>>
  >({});
  const pluginToolOptionsRef = useRef(pluginToolOptionsByKey);
  pluginToolOptionsRef.current = pluginToolOptionsByKey;
  const pluginToolControllerRef = useRef<PluginToolPointerController>(new PluginToolPointerController());

  const clearPluginTool = useCallback(() => {
    pluginToolControllerRef.current.cancelStroke();
    setActivePluginToolKey(null);
  }, []);

  const selectPluginTool = useCallback(
    (pluginId: string, toolId: string) => {
      const key = makePluginToolKey(pluginId, toolId);
      const found = pluginTools.find((item) => item.key === key);
      if (!found) return;
      pluginToolControllerRef.current.cancelStroke();
      if (transformLayerIdRef.current) cancelTransform();
      setActivePluginToolKey((prev) => (prev === key ? null : key));
      setPluginToolOptionsByKey((prev) =>
        prev[key] ? prev : { ...prev, [key]: buildInitialToolOptions(found.tool) },
      );
    },
    [pluginTools],
  );

  // If the active plugin tool is disabled/removed, cleanly return to built-in tool
  useEffect(() => {
    if (activePluginToolKey && !pluginTools.some((item) => item.key === activePluginToolKey)) {
      pluginToolControllerRef.current.cancelStroke();
      setActivePluginToolKey(null);
    }
  }, [activePluginToolKey, pluginTools]);

  // Notify App/TopNavbar when the active custom plugin tool changes
  useEffect(() => {
    onActivePluginToolChange?.(activePluginTool?.key ?? null);
  }, [activePluginTool?.key, onActivePluginToolChange]);

  // Cancel any in-flight custom plugin stroke when canvas switches or unmounts
  useEffect(() => {
    return () => {
      pluginToolControllerRef.current.cancelStroke();
    };
  }, [canvas?.id]);

  const [isResizeModalOpen, setIsResizeModalOpen] = useState<boolean>(false);
  const resizeModalOpenRef = useRef<boolean>(false);
  resizeModalOpenRef.current = isResizeModalOpen;
  const lastSameSizeReloadAtRef = useRef<number>(0);
  const [resizeAnchor, setResizeAnchor] = useState<AnchorKey | null>('c');
  const [resizeLockAspect, setResizeLockAspect] = useState<boolean>(false);
  const [resizeModifiers, setResizeModifiers] = useState<{ shift: boolean; alt: boolean }>({ shift: false, alt: false });
  const [resizeBox, setResizeBox] = useState<ResizeBox>({
    x: 0,
    y: 0,
    width: canvas?.width || 2048,
    height: canvas?.height || 2048,
  });

  useEffect(() => {
    if (!canvas || !isResizeModalOpen) return;
    setResizeBox({ x: 0, y: 0, width: canvas.width, height: canvas.height });
    setResizeAnchor('c');
    setResizeModifiers({ shift: false, alt: false });
  }, [isResizeModalOpen, canvas?.id, canvas?.width, canvas?.height]);

  useEffect(() => {
    if (
      canvas &&
      canvasResizedEvent &&
      canvasResizedEvent.canvasId === canvas.id &&
      canvasResizedEvent.shifted &&
      canvasResizedEvent.width === canvas.width &&
      canvasResizedEvent.height === canvas.height &&
      Date.now() - lastSameSizeReloadAtRef.current > 2000
    ) {
      setEngineAttempt((attempt) => attempt + 1);
    }
  }, [canvasResizedEvent, canvas?.id, canvas?.width, canvas?.height]);
  const [selectedBrushId, setSelectedBrushId] = useState<string | null>(null);
  const [isColorStudioOpen, setIsColorStudioOpen] = useState<boolean>(false);

  // Shape / gradient / vector-pen preview graphic (above the layers)
  const shapeGraphicRef = useRef<Graphics | null>(null);

  // Hand-drawn animation state
  const [isAnimationTimelineOpen, setIsAnimationTimelineOpen] = useState<boolean>(false);
  // 逐格動畫 workspace: applying it opens the timeline too
  useEffect(() => subscribeWorkspaceApplied((id) => {
    if (TIMELINE_WORKSPACE_IDS.has(id)) setIsAnimationTimelineOpen(true);
  }), []);
  animTimelineOpenRef.current = isAnimationTimelineOpen;
  // 原位作畫: with a drawing tool on a layer moved by keyframes, that layer (and the groups around
  // it) shows where it is drawn, so a stroke lands under the pen; playback and the keyframe panel
  // show the motion again
  const [keyframePanelOpen, setKeyframePanelOpen] = useState(false);
  const [showKeyframeHandles, setShowKeyframeHandles] = useState(true);
  const [showMotionPath, setShowMotionPath] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('atelier_keyframe_motion_path');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const toggleMotionPath = useCallback(() => {
    setShowMotionPath((prev) => {
      const next = !prev;
      try { localStorage.setItem('atelier_keyframe_motion_path', next ? '1' : '0'); } catch {}
      return next;
    });
  }, []);
  const [liveKeyframePreview, setLiveKeyframePreview] = useState<{ layerId: string; frame: number; evaluated: EvaluatedTransform } | null>(null);
  const activeMovedByKeyframes = useMemo(() => movedByKeyframes(layers, activeLayer?.id), [layers, activeLayer?.id]);
  const originalEditId = activeLayer && activeMovedByKeyframes && ORIGINAL_POSITION_TOOLS.has(currentTool) && !(isAnimationTimelineOpen && keyframePanelOpen)
    ? activeLayer.id
    : null;
  originalEditRef.current = originalEditId;
  const animationByCanvasRef = useRef(new Map<string, AnimationEngine>());
  const [timelineState, setTimelineState] = useState<{ canvasId: string; engine: AnimationEngine } | null>(null);
  const animationEngine = timelineState?.canvasId === canvas?.id ? timelineState?.engine : undefined;
  animEngineRef.current = animationEngine ?? null;
  // Every animation folder is a track (top of the layer list first). The edited one holds the
  // active layer, else it is the last one edited, else the first.
  const lastAnimFolderRef = useRef<string | null>(null);
  const animFolders = layers.filter((layer) =>
    isAnimationFolder(layer) && (folderAccess.canAdd(layer) || layer.ownerId === user?.id || layer.meta?.animation?.shared === true)
  ).sort((a, b) => b.sortOrder - a.sortOrder);
  const activeAnimFolderId = activeLayer?.meta?.animation ? activeLayer.id : (activeLayer && celOfLayer(layers, activeLayer.id)?.folderId) ?? null;
  const animFolder = animFolders.find((f) => f.id === (activeAnimFolderId ?? lastAnimFolderRef.current)) ?? animFolders[0] ?? null;
  lastAnimFolderRef.current = animFolder?.id ?? null;
  animFolderIdRef.current = animFolder?.id ?? null;
  const animLayersById = new Map(layers.map((l) => [l.id, l]));
  const effectiveAnimPaletteMode: PaletteColorDisplayMode = isOffline ? 'shared' : paletteColorMode;
  const resolveAnimPaletteColor = (layerId: string) =>
    resolveEffectivePaletteColor(layerId, animLayersById, {
      displayMode: effectiveAnimPaletteMode,
      localOverrides: isOffline ? undefined : localPaletteColors,
      ownerColorOf: (layer) => (layer.ownerId ? getUserColor(layer.ownerId).hex : null),
    }).color;
  const animTracks: AnimationTrack[] = animFolders.map((f) => ({
    folderId: f.id,
    name: f.name,
    ownerId: f.ownerId,
    shared: Boolean(f.meta?.animation?.shared),
    entries: celEntriesOf(layers, f.id),
    labels: normalizeTimelineLabels(f.meta?.animation?.labels),
    paletteColor: resolveAnimPaletteColor(f.id),
  }));
  const animCelPaletteColors: Record<string, string | null> = {};
  for (const tr of animTracks) {
    for (const e of tr.entries) {
      animCelPaletteColors[e.id] = resolveAnimPaletteColor(e.id);
    }
  }
  const animEntries = animTracks.find((t) => t.folderId === animFolder?.id)?.entries ?? [];
  const animEntriesRef = useRef(animEntries);
  animEntriesRef.current = animEntries;
  // Timeline length: set on the edited folder (or another track), else up to the end of the longest track
  const animAutoLength = Math.max(1, ...animTracks.map((t) => trackLength(t.entries)));
  const animSetLength = Number(animFolder?.meta?.animation?.length ?? animFolders.find((f) => f.meta?.animation?.length)?.meta?.animation?.length) || 0;
  const animTimelineLength = animSetLength > 0 ? Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(animSetLength))) : animAutoLength;
  const animTrackKey = animTracks
    .map((t) => `${t.folderId}:${t.shared}:${t.entries.map((e) => `${e.id}/${e.hold}/${e.gapBefore ?? 0}/${e.clipBreak ? 1 : 0}/${e.ref ?? ''}`).join(',')}`)
    .join('|');


  // Ruler & Guidelines Modal
  const [isRulerModalOpen, setIsRulerModalOpen] = useState<boolean>(false);
  /** Opened from a panel window (the layers panel in its own window): the dialog shows there */
  const [rulerModalWindow, setRulerModalWindow] = useState<(Window & typeof globalThis) | null>(null);
  const openRulerModal = (win: (Window & typeof globalThis) | null = null) => { setRulerModalWindow(win); setIsRulerModalOpen(true); };

  // Reference Image HUD Viewport
  const [isReferenceHUDOpen, setIsReferenceHUDOpen] = useState<boolean>(false);

  // Gesture Radial Pie Menu
  const [isRadialMenuOpen, setIsRadialMenuOpen] = useState<boolean>(false);
  const radialMenuOpenRef = useRef(isRadialMenuOpen);
  radialMenuOpenRef.current = isRadialMenuOpen;
  const [radialMenuPos, setRadialMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDesktopPopupOpen, setIsDesktopPopupOpen] = useState(false);
  const [desktopPopupPos, setDesktopPopupPos] = useState({ x: 0, y: 0 });
  const desktopPopupOpenRef = useRef(isDesktopPopupOpen);
  desktopPopupOpenRef.current = isDesktopPopupOpen;
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const contextPointerRef = useRef({ type: '', rightButton: false });

  // Procraft-inspired Touch Clipboard Menu, Live Eyedropper Loupe & 4-Finger Fullscreen
  const [isClipboardMenuOpen, setIsClipboardMenuOpen] = useState<boolean>(false);
  const clipboardMenuOpenRef = useRef(isClipboardMenuOpen);
  clipboardMenuOpenRef.current = isClipboardMenuOpen;
  const [touchEyedropper, setTouchEyedropper] = useState<TouchEyedropperState | null>(null);
  const canvasFullscreen = useSyncExternalStore(subscribeCanvasFullscreen, getCanvasFullscreen, getCanvasFullscreen);
  const touchGestureSettings = useSyncExternalStore(subscribeTouchGestureSettings, getTouchGestureSettings, getTouchGestureSettings);
  // v1.6.0 Phase 2.3: Simple Mode (touch canvas only) and the left/right-hand flip of the side sliders
  const simpleModePref = useSyncExternalStore(subscribeSimpleMode, getSimpleMode, getSimpleMode);
  const sliderSideFlip = useSyncExternalStore(subscribeSliderSideFlip, getSliderSideFlip, getSliderSideFlip);
  const simpleModeActive = simpleModePref && isTouchCanvasMode && !canvasFullscreen;
  useEffect(() => {
    publishSimpleModeActive(simpleModeActive);
  }, [simpleModeActive]);
  useEffect(() => () => publishSimpleModeActive(false), []);

  // Undo / Redo availability
  const [canUndoState, setCanUndoState] = useState<boolean>(false);
  const [canRedoState, setCanRedoState] = useState<boolean>(false);

  const viewportStateRef = useRef<ViewportState>({
    zoom: 1.0,
    panX: 0,
    panY: 0,
    rotation: 0,
    mirrorX: false,
    mirrorY: false,
  });
  const viewportZoomStateRef = useRef<ViewportState>({
    zoom: 1.0,
    panX: 0,
    panY: 0,
    rotation: 0,
    mirrorX: false,
    mirrorY: false,
  });
  const lastZoomDisplayScaleRef = useRef<number>(1);
  const viewportSubsRef = useRef(new Set<() => void>());
  const viewportZoomSubsRef = useRef(new Set<() => void>());
  const subscribeViewport = useCallback((cb: () => void) => {
    viewportSubsRef.current.add(cb);
    return () => { viewportSubsRef.current.delete(cb); };
  }, []);
  const subscribeViewportZoom = useCallback((cb: () => void) => {
    viewportZoomSubsRef.current.add(cb);
    return () => { viewportZoomSubsRef.current.delete(cb); };
  }, []);
  const getViewportSnapshot = useCallback(() => viewportStateRef.current, []);
  const getViewportZoomSnapshot = useCallback(() => viewportZoomStateRef.current, []);
  const notifyViewportSubs = useCallback((next: ViewportState) => {
    viewportStateRef.current = next;
    viewportSubsRef.current.forEach((cb) => cb());
    const prevZ = viewportZoomStateRef.current;
    const curDisplayScale = viewportRef.current?.getDisplayScale() ?? getTargetDisplayResolution(canvas?.width, canvas?.height);
    if (
      Math.abs(prevZ.zoom - next.zoom) > 1e-6 ||
      Math.abs(prevZ.rotation - next.rotation) > 1e-6 ||
      prevZ.mirrorX !== next.mirrorX ||
      Boolean(prevZ.mirrorY) !== Boolean(next.mirrorY) ||
      Math.abs(lastZoomDisplayScaleRef.current - curDisplayScale) > 1e-6
    ) {
      lastZoomDisplayScaleRef.current = curDisplayScale;
      viewportZoomStateRef.current = { ...next };
      viewportZoomSubsRef.current.forEach((cb) => cb());
    }
  }, []);
  const shortcutActionsRef = useRef({
    createLayer: onCreateLayer,
    deleteLayer: (_layerId: string) => {},
    selectTool: (_tool: ToolType) => {},
    selectSubTool: (_subToolId: SubToolId) => {},
    activateCategoryShortcut: (_categoryId: ToolCategoryId) => {},
    undo: () => {},
    redo: () => {},
    transform: (_mode?: DistortMode) => {},
    stepSize: (_direction: 1 | -1) => {},
    stepOpacity: (_direction: 1 | -1) => {},
    vectorKey: (_ev: KeyboardEvent): boolean => false,
    selectionKey: (_ev: KeyboardEvent): boolean => false,
    mergeDown: (_layerId: string) => {},
    groupLayers: async (_ids: string[]) => {},
    copyLayers: (_ids: string[]) => {},
    pasteLayers: () => {},
    duplicateLayers: (_ids: string[]) => {},
    clearSelection: () => {},
    toggleQuickMask: () => {},
    animAddCel: async () => {},
    animAddBlank: async () => {},
    animJumpKeyframe: (_dir: -1 | 1) => {},
    openLayerSearch: () => {},
    selection: { has: (): boolean => false, canPaste: (): boolean => false, invert: () => {}, copy: () => {}, copyMerged: () => {}, cut: () => {}, clear: () => {}, paste: () => {} },
  });
  /** Bumped by the 圖層搜尋 shortcut (LayerPanel toggles its search bar on each change) */
  const [layerSearchSignal, setLayerSearchSignal] = useState(0);
  const brushCursorRef = useRef<HTMLDivElement>(null);
  const brushPointerRef = useRef<{ x: number; y: number; inside: boolean } | null>(null);
  const [showBrushSize, setShowBrushSize] = useState(false);
  // The side size slider is being dragged: the canvas centre shows the brush at its real on-screen size
  const [sizeDragging, setSizeDragging] = useState(false);
  useEffect(() => setSizeDragging(false), [isPhone, mobileSheet]);
  const brushSizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Each brush tool (筆刷／鉛筆／橡皮擦) remembers its own settings on this device
  const [brushProps, setBrushProps] = useState<BrushProperties>(() => ({ ...loadBrushTool('brush'), color: '#3B82F6' } as BrushProperties));
  const [isBrushSettingsOpen, setIsBrushSettingsOpen] = useState(false);
  brushPropsRef.current = brushProps;

  const [permissionWarning, setPermissionWarning] = useState<string | null>(null);
  const [historyBusyKind, setHistoryBusyKind] = useState<'undo' | 'redo' | null>(null);
  const historyBusyCountRef = useRef(0);
  const historyBusyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warningTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const warn = useCallback((message: string, ms = 3000) => {
    clearTimeout(warningTimer.current);
    setPermissionWarning(message);
    warningTimer.current = setTimeout(() => setPermissionWarning(null), ms);
  }, []);
  useEffect(() => () => clearTimeout(warningTimer.current), []);
  useEffect(() => {
    const onStorageQuotaWarning = (event: Event) => {
      const kind = (event as CustomEvent<StorageQuotaWarning>).detail?.kind;
      if (kind === 'quota_exceeded') warn(t.alerts.storageQuotaExceeded, 8000);
      if (kind === 'low_space') warn(t.alerts.storageLowSpace, 6000);
    };
    window.addEventListener('atelier:storage-quota-warning', onStorageQuotaWarning);
    return () => window.removeEventListener('atelier:storage-quota-warning', onStorageQuotaWarning);
  }, [t, warn]);

  const scopedUndoRef = useRef(new ScopedUndoManager());
  const autoActionBusyRef = useRef(false);
  const autoActionContextRef = useRef<{
    canvasId: string; lm: LayerManager; undo: ScopedUndoManager; userId: string; signal?: AbortSignal;
  } | null>(null);
  const autoActionPointersRef = useRef(new Set<number>());
  const pendingAutoActionEditsRef = useRef(new Set<Promise<unknown>>());
  const adjustmentRecordingIdsRef = useRef(new WeakMap<object, string>());

  const trackAutoActionEdit = <T,>(work: Promise<T>): Promise<T> => {
    const pending = pendingAutoActionEditsRef.current;
    const tracked = work.finally(() => pending.delete(tracked));
    pending.add(tracked);
    return tracked;
  };

  const syncMemoryTelemetry = useCallback((includeStorage = false) => {
    const undoStats = scopedUndoRef.current.getMemoryStats();
    const texStats = layerManagerRef.current?.getTextureStats();
    publishMemoryTelemetry({
      gpuVramBytes: texStats?.gpuBytes ?? 0,
      gpuVramBudgetBytes: texStats?.lruBudgetBytes ?? 0,
      gpuActiveTiles: texStats?.tiles ?? 0,
      gpuBudgetTiles: texStats?.lruBudgetTiles ?? 0,
      gpuColdTiles: texStats?.coldTiles ?? 0,
      undoBytes: undoStats.usedBytes,
      undoBudgetBytes: undoStats.budgetBytes,
      undoSteps: undoStats.undoSteps,
      redoSteps: undoStats.redoSteps,
    });
    if (includeStorage) {
      void OfflineSessionStore.getStorageQuota().then((quota) => {
        if (!quota) return;
        publishMemoryTelemetry({
          storageUsageBytes: quota.usage,
          storageQuotaBytes: quota.quota,
          storageLowSpace: quota.lowSpace,
        });
      }).catch(() => {});
    }
  }, []);

  const updateUndoRedoState = () => {
    const effectiveUserId = userRef.current?.id || user?.id || 'guest';
    setCanUndoState(scopedUndoRef.current.canUndo(effectiveUserId));
    setCanRedoState(scopedUndoRef.current.canRedo(effectiveUserId));
    syncMemoryTelemetry(false);
  };

  useEffect(() => {
    const applyUndoBudget = () => {
      const perf = getPerformanceSettings();
      const budgetBytes = resolveUndoMemoryBudgetBytes(perf);
      scopedUndoRef.current.setMaxByteBudget(budgetBytes);
      for (const mgr of undoByCanvasRef.current.values()) {
        mgr.setMaxByteBudget(budgetBytes);
      }
      layerManagerRef.current?.setNavigationDraftEnabled(perf.navigationDraftPreview);
      const effectiveUserId = userRef.current?.id || user?.id || 'guest';
      setCanUndoState(scopedUndoRef.current.canUndo(effectiveUserId));
      setCanRedoState(scopedUndoRef.current.canRedo(effectiveUserId));
      syncMemoryTelemetry(false);
    };
    applyUndoBudget();
    const unsubBudget = subscribePerformanceSettings(applyUndoBudget);

    const onMemoryPressure = (event: Event) => {
      const detail = (event as CustomEvent<MemoryPressureEventDetail>).detail;
      const ratio = typeof detail?.ratio === 'number' && Number.isFinite(detail.ratio)
        ? detail.ratio
        : detail?.level === 'critical' ? 0.75 : 0.5;
      const seen = new Set<ScopedUndoManager>();
      for (const mgr of undoByCanvasRef.current.values()) {
        seen.add(mgr);
        mgr.emergencyTrim(ratio);
      }
      if (!seen.has(scopedUndoRef.current)) {
        scopedUndoRef.current.emergencyTrim(ratio);
      }
      layerManagerRef.current?.hibernateHiddenMasksNow();
      layerManagerRef.current?.enforceTileLruBudgetNow(true);
      void layerManagerRef.current?.enforceColdTileRamBudgetNow(true);
      const effectiveUserId = userRef.current?.id || user?.id || 'guest';
      setCanUndoState(scopedUndoRef.current.canUndo(effectiveUserId));
      setCanRedoState(scopedUndoRef.current.canRedo(effectiveUserId));
      syncMemoryTelemetry(true);
    };
    window.addEventListener(LUMINA_MEMORY_PRESSURE_EVENT, onMemoryPressure);

    syncMemoryTelemetry(true);
    let tick = 0;
    const timer = window.setInterval(() => {
      tick++;
      syncMemoryTelemetry(tick % 7 === 0);
    }, 2000);
    return () => {
      unsubBudget();
      window.removeEventListener(LUMINA_MEMORY_PRESSURE_EVENT, onMemoryPressure);
      window.clearInterval(timer);
    };
  }, [syncMemoryTelemetry, user?.id]);

  const rejectAdjustmentPixels = (layer: LayerModel | null | undefined) => {
    if (layer?.layerType !== 'adjustment') return false;
    warn(t.layers.adjustment.pixelWarning);
    return true;
  };
  const canEditPixels = (raw: LayerModel) => {
    if (webglRecoveryCanvasIdRef.current === canvas?.id || layerManagerRef.current?.isContextLost()) return false;
    if (raw.layerType === 'group' || raw.layerType === 'adjustment') return false;
    // Masks use their owner's permissions, including owners that have no pixels.
    const owner = (raw.layerType === 'mask' && layersRef.current.find((l) => l.id === raw.parentId)) || raw;
    if (isOffline) {
      if (raw.isLocked || owner.isLocked) return false;
      return !isP2PRoomActive || p2pStarSession.canPaintLayer(raw.id).ok;
    }
    return !isGuest && !isCanvasViewer && !owner.isLocked && Boolean(
      owner.ownerId === user?.id || (!owner.isPublic && owner.ownerId && owner.aclMode === 'shared_all')
    );
  };

  // Canvas tools (components/workspace/tools) share the engines and the commit plumbing through this
  const toolCtx: ToolContext = {
    canvas,
    layers,
    layersRef,
    activeLayer,
    user,
    isAdmin,
    isCanvasViewer,
    viewerReadOnlyWarn: t.collab.viewerReadOnlyWarn,
    p2pEditDeniedMessage: (layer: LayerModel) => {
      if (!isP2PRoomActive) return null;
      const check = p2pStarSession.canPaintLayer(layer.id);
      if (check.ok) return null;
      return check.reason === 'owned' ? t.roomPlus.rejectedOwned : check.reason === 'locked' ? t.roomPlus.rejectedLocked : t.roomPlus.rejectedOther;
    },
    currentTool,
    wrapAroundRef,
    brushProps,
    setBrushProps,
    pixiAppRef,
    viewportRef,
    layerManagerRef,
    tileEngineRef,
    brushRendererRef,
    selectionEngineRef,
    vectorEngineRef,
    strokePipelineRef,
    shapeGraphicRef,
    activeLayerRef,
    brushPropsRef,
    userRef,
    currentToolRef,
    scopedUndoRef,
    updateUndoRedoState,
    commitOp,
    commitTilePatch,
    refreshLayerThumbnail,
    canEditPixels,
    rejectAdjustmentPixels,
    warn,
    selectTool: (tool) => handleSelectTool(tool),
    requestRender: () => requestRenderRef.current(),
  };
  const liquify = useLiquifyTool(toolCtx);
  const shapes = useShapeTools(toolCtx);
  const { shapeSubtype, setShapeSubtype, shapeFillMode, setShapeFillMode, shapeLineWidth, setShapeLineWidth, shapeCornerRadius, setShapeCornerRadius, gradientMode, setGradientMode, gradientType, setGradientType } = shapes;
  const selection = useSelectionTools(toolCtx);
  const { wandTolerance, setWandTolerance, wandContiguous, setWandContiguous, hasSelectionState, setHasSelectionState, selectionMode, setSelectionMode, handleClearSelection, growSelection } = selection;
  const { selectionAntialias, setSelectionAntialias, selectionFeather, setSelectionFeather } = selection;
  const editSelectionFromUser = (kind: 'selection.grow' | 'selection.invert' | 'selection.clear', px = 0) => {
    const engine = selectionEngineRef.current;
    if (autoActionBusyRef.current || !engine) return;
    if (kind === 'selection.invert') selection.invertSelection();
    else if (kind === 'selection.clear') handleClearSelection();
    else growSelection(px);
    autoActionRecorder.record({ kind, params: kind === 'selection.grow' ? { px } : undefined });
  };
  useEffect(() => {
    if (!activePluginToolKey) return;
    selection.cancelPolygonLasso();
    selection.cancelMarquee();
  }, [activePluginToolKey]);
  const fill = useFillTools(toolCtx);
  // ColorDrop (v1.6.0 Phase 2.3): drag the color ball onto the canvas; hold for the threshold bar
  // The controller lives for the whole workspace; it reads the current render's helpers through this ref.
  const colorDropDepsRef = useRef({ fill, canEditPixels, warn, t });
  colorDropDepsRef.current = { fill, canEditPixels, warn, t };
  // v1.6.0 round 3: which layers a ColorDrop fill looks at and how far it closes line gaps (Settings → Input)
  const colorDropFillOptions = (layerId: string) => {
    const s = getColorDropSettings();
    const f = colorDropDepsRef.current.fill;
    if (s.reference === 'bucket') return { gap: s.gapClosing };
    const marked = f.referenceLayerId ?? (f.bucketReference === 'specific' ? f.bucketRefLayerId : null);
    const refId = s.reference === 'auto' ? pickColorDropReference(layersRef.current, marked, layerId) : null;
    return {
      gap: s.gapClosing,
      reference: refId ? { kind: 'specific' as const, refLayerId: refId } : { kind: 'all' as const },
    };
  };
  const [colorDrop] = useState(() => new ColorDropController({
    isOverCanvas: (x, y) => {
      const host = containerRef.current;
      if (!host) return false;
      const rect = host.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && host.contains(hit));
    },
    preview: (x, y, tolerance, color) => {
      const deps = colorDropDepsRef.current;
      const layer = activeLayerRef.current;
      if (layer && deps.canEditPixels(layer)) deps.fill.previewBucketFill(x, y, layer, { color, tolerance, ...colorDropFillOptions(layer.id) });
    },
    clearPreview: () => colorDropDepsRef.current.fill.clearBucketPreview(),
    commit: (x, y, tolerance, color) => {
      const deps = colorDropDepsRef.current;
      const layer = activeLayerRef.current;
      if (!layer || !deps.canEditPixels(layer)) {
        deps.warn(deps.t.colorDrop.noEditableLayer, 2600);
        return;
      }
      const { spread } = getColorDropSettings();
      // The ripple at the drop point shows the fill is being worked out, then the colour spreads out
      const settled = spread ? colorDrop.beginFill(x, y, color) : undefined;
      deps.fill.handleBucketFill(x, y, layer, {
        color, tolerance, opacity: 1, fromColorDrop: true, ...colorDropFillOptions(layer.id), spread, onSettled: settled,
      });
    },
  }));
  useEffect(() => registerColorDropController(colorDrop, () => colorDropDepsRef.current.fill.bucketTolerance), [colorDrop]);
  const { bucketReference, setBucketReference, bucketRefLayerId, setBucketRefLayerId, bucketTolerance, setBucketTolerance, bucketExpand, setBucketExpand, bucketMode, setBucketMode, referenceLayerId, setReferenceLayerId, gapClosingRadius, setGapClosingRadius, expandRadius, setExpandRadius } = fill;
  const { lassoFillErase, setLassoFillErase } = fill;
  const vector = useVectorTools(toolCtx);
  const {
    vectorEraserMode, setVectorEraserMode, vectorWidthMode, setVectorWidthMode, vectorStrokesList, setVectorStrokesList,
    bezierMode, setBezierMode, penPoints, vectorSel, selectedStrokeIds, selectedStrokeIdsRef, setSelectedStrokeIds, vectorPreview, penPreview, selectedAnchorExists,
    applyVectorPayload, finishPenPath, toggleSelectedAnchorCorner, deleteSelectedAnchor, handleVectorKey,
  } = vector;
  const brush = useBrushTool(toolCtx);
  const [lassoOutlineEnabled, setLassoOutlineEnabled] = useState(false);
  const isLassoFillSubTool = currentTool === 'bucket' && subToolState.activeSubToolId === 'fill_lasso';
  const outlineBrush = isLassoFillSubTool ? { ...brush.outlineBrush, enabled: lassoOutlineEnabled } : brush.outlineBrush;
  const updateOutlineBrush = ({ enabled, ...style }: Partial<typeof outlineBrush>) => {
    if (isLassoFillSubTool && enabled !== undefined) {
      setLassoOutlineEnabled(enabled);
      if (Object.keys(style).length > 0) brush.updateOutlineBrush(style);
    } else {
      brush.updateOutlineBrush({ ...style, ...(enabled !== undefined && { enabled }) });
    }
  };
  // The stroke pipeline is built once per canvas: it reaches the latest commit handler through this
  const brushCommitRef = useRef(brush.commitStroke);
  brushCommitRef.current = brush.commitStroke;
  const transform = useTransformTool(toolCtx, selection.refreshSelection, applyVectorPayload);
  const {
    isTransformActive, transformPreviewUrl, transformBox, setTransformBox, distortMode, setDistortMode, isMeshWarpActive, isPuppetWarpActive,
    transformLayerIdRef, transformTargetIdsRef, transformSourceCanvasRef, meshWarpInitialBoundsRef, startTransformMode, startFloatingPaste, applyTransform, cancelTransform, applyMeshWarp,
  } = transform;
  // 智慧對齊: content frames of the other visible layers (topmost 12), read once as a transform opens
  const [transformSnapRects, setTransformSnapRects] = useState<SnapRect[]>([]);
  useEffect(() => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!isTransformActive || !canvas || !lm || !te) {
      setTransformSnapRects([]);
      return;
    }
    let cancelled = false;
    const skip = new Set(transformTargetIdsRef.current);
    const candidates = (layersRef.current || [])
      .filter((l) => l.isVisible && l.layerType !== 'group' && l.layerType !== 'mask' && !skip.has(l.id) && lm.getLayerItem(l.id))
      .slice(-12);
    const { width, height } = canvas;
    void (async () => {
      const rects: SnapRect[] = [];
      for (const l of candidates) {
        try {
          const content = await readContent(lm, l.id, width, height, te.tileSize);
          if (content) rects.push(content.rect);
        } catch {
          // a layer that cannot be read just adds no lines
        }
        if (cancelled || layerManagerRef.current !== lm) return;
      }
      setTransformSnapRects(rects);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTransformActive, canvas?.id]);
  // 對齊・均分: layers/groups, vector strokes, text bounds, and canvas guides
  const { alignTargets, distributeTargets } = useLayerAlign(toolCtx, {
    layersRef,
    applyVectorPayload,
    updateLayerMeta: (layerId, meta) => { void onUpdateLayerProps?.(layerId, { meta }); },
    onVectorStrokesChanged: (layerId) => {
      if (activeLayerRef.current?.id === layerId) {
        setVectorStrokesList(vectorEngineRef.current?.getStrokes(layerId) ?? []);
      }
    },
  });
  const [alignOpen, setAlignOpen] = useState(false);
  const [alignGuidesVersion, setAlignGuidesVersion] = useState(0);
  useEffect(() => {
    if (!alignOpen) return;
    setAlignGuidesVersion((v) => v + 1);
    return RulerManager.getInstance().subscribe(() => setAlignGuidesVersion((v) => v + 1));
  }, [alignOpen]);
  const {
    liquifyEngineRef,
    blurSmudgeEngineRef,
    liquifyMode,
    setLiquifyMode,
    liquifyRadius,
    setLiquifyRadius,
    liquifyStrength,
    setLiquifyStrength,
    liquifyHardness,
    setLiquifyHardness,
    liquifyRefAreaOnly,
    setLiquifyRefAreaOnly,
    smudgeMode,
    setSmudgeMode,
  } = liquify;

  useLayoutEffect(() => {
    wrapAroundRef.current = wrapAroundEnabled;
    layerManagerRef.current?.setWrapAround(wrapAroundEnabled);
    strokePipelineRef.current?.setWrapAround(wrapAroundEnabled);
    // Blur and smudge keep the same sampling topology for the lifetime of a drag.
    if (!liquify.isActive()) blurSmudgeEngineRef.current?.setWrapAround(wrapAroundEnabled);
  }, [wrapAroundEnabled]);

  const [eraserHover, setEraserHoverState] = useState(false);
  const eraserHoverRef = useRef(false);
  const setEraserHover = (active: boolean) => {
    if (eraserHoverRef.current === active) return;
    eraserHoverRef.current = active;
    setEraserHoverState(active);
  };
  const vectorCursorClass = currentTool === 'vector_eraser' ? 'border-dashed border-rose-500/80 bg-rose-500/10'
    : currentTool === 'vector_reshape' ? 'border-dashed border-sky-400/80 bg-sky-400/10'
    : currentTool === 'vector_width' ? 'border-dashed border-pink-500/80 bg-pink-500/10' : '';
  const brushDiameter = eraserHover && currentTool !== 'eraser' ? loadBrushTool('eraser').size ?? 40
    : currentTool === 'liquify' ? liquifyRadius * 2
    : currentTool === 'blur' || currentTool === 'smudge' || vectorCursorClass ? brushProps.size * 2
    : brushProps.size;
  const showBrushCrosshair = useSyncExternalStore(subscribeShowBrushCrosshair, getShowBrushCrosshair, getShowBrushCrosshair);
  const showBrushCursor = !activePluginTool && (eraserHover || Boolean(vectorCursorClass) || ['brush', 'pencil', 'eraser', 'liquify', 'blur', 'smudge', 'select_brush', 'select_eraser', 'paint_unfilled'].includes(currentTool));
  const defaultCanvasCursorClass = !activePluginTool && currentTool === 'hand'
    ? 'cursor-grab'
    : showBrushCursor && !showBrushCrosshair
      ? 'cursor-none'
      : 'cursor-crosshair';

  // The number the options bar / [ ] keys edit: liquify keeps its own radius, the rest the brush size
  const sizeValue = currentTool === 'liquify' ? liquifyRadius : brushProps.size;
  const setSizeValue = (value: number) => {
    const n = Math.max(1, Math.min(MAX_BRUSH_SIZE, Math.round(value)));
    if (currentToolRef.current === 'liquify') {
      setLiquifyRadius(n);
      return;
    }
    setBrushProps((prev) => {
      brushRendererRef.current?.setProperties({ size: n });
      return { ...prev, size: n };
    });
  };
  const containerRectRef = useRef<{ left: number; top: number } | null>(null);
  const brushCursorFrameRef = useRef(0);
  const updateBrushCursor = (x: number, y: number) => {
    let rect = containerRectRef.current;
    if (!rect) {
      const r = containerRef.current?.getBoundingClientRect();
      if (!r) return;
      rect = { left: r.left, top: r.top };
      if (r.width > 0 || r.height > 0) containerRectRef.current = rect;
    }
    const lx = x - rect.left;
    const ly = y - rect.top;
    const previous = brushPointerRef.current;
    if (previous?.inside && previous.x === lx && previous.y === ly) return;
    brushPointerRef.current = { x: lx, y: ly, inside: true };
    if (viewportRef.current) {
      const local = viewportRef.current.screenToCanvas(x, y);
      workspaceRuntimeStore.setCursorTelemetry({
        x: Math.round(local.x),
        y: Math.round(local.y),
        visible: true,
      });
    }
    if (!brushCursorRef.current || brushCursorFrameRef.current) return;
    brushCursorFrameRef.current = requestAnimationFrame(() => {
      brushCursorFrameRef.current = 0;
      const cursor = brushCursorRef.current;
      const pointer = brushPointerRef.current;
      if (!cursor || !pointer?.inside) return;
      cursor.style.transform = `translate3d(${pointer.x}px, ${pointer.y}px, 0) translate(-50%, -50%)`;
      cursor.style.visibility = 'visible';
    });
  };
  const hideBrushCursor = () => {
    if (brushPointerRef.current) brushPointerRef.current.inside = false;
    if (brushCursorRef.current) brushCursorRef.current.style.visibility = 'hidden';
    workspaceRuntimeStore.setCursorTelemetry({ visible: false });
  };

  // High-frequency raw pointer cursor updates so cursor stays locked at full hardware polling rate (up to 1000Hz)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !showBrushCursor) return;
    const onRawUpdate = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (pe.clientX || pe.clientY) updateBrushCursor(pe.clientX, pe.clientY);
    };
    el.addEventListener('pointerrawupdate', onRawUpdate, { passive: true });
    return () => {
      el.removeEventListener('pointerrawupdate', onRawUpdate);
      cancelAnimationFrame(brushCursorFrameRef.current);
      brushCursorFrameRef.current = 0;
    };
  }, [showBrushCursor, canvas?.id]);

  useLayoutEffect(() => {
    const cursor = brushCursorRef.current;
    const container = containerRef.current;
    if (!cursor || !container) return;
    const last = brushPointerRef.current;
    const lx = last?.inside ? last.x : container.clientWidth / 2;
    const ly = last?.inside ? last.y : container.clientHeight / 2;
    cursor.style.transform = `translate3d(${lx}px, ${ly}px, 0) translate(-50%, -50%)`;
    cursor.style.visibility = last?.inside || showBrushSize ? 'visible' : 'hidden';
  }, [showBrushCursor, showBrushSize, brushDiameter, canvas?.id]);

  useEffect(() => {
    setShowBrushSize(true);
    brushSizeTimerRef.current = setTimeout(() => setShowBrushSize(false), 900);
    return () => { if (brushSizeTimerRef.current) clearTimeout(brushSizeTimerRef.current); };
  }, [brushProps.size, liquifyRadius]);

  const replayCheckpointOp = (layerManager: LayerManager, op: { layerId: string; opType: string; payload: any }, restoreVectors = true) => {
    const { layerId, opType, payload } = op;
    if (!layerManager.getLayerItem(layerId)) return;
    // Prefer authoritative pixels. Legacy strokes can still rebuild pixels from their samples.
    if (Array.isArray(payload?.tiles) && payload.tiles.length > 0) {
      layerManager.applyTiles(layerId, payload.tiles);
    } else if ((opType === 'STROKE' || opType === 'ERASE') && payload?.samplePoints && brushRendererRef.current) {
      const points = payload.samplePoints;
      const flat = new Float32Array(points.length * 7);
      for (let i = 0; i < points.length; i++) {
        const offset = i * 7;
        flat[offset] = points[i].x;
        flat[offset + 1] = points[i].y;
        flat[offset + 2] = (payload.size || 16) * (points[i].pressure || 0.5);
        flat[offset + 3] = points[i].pressure || 0.5;
        flat[offset + 4] = (payload.flow || 1.0) * (payload.opacity || 1.0);
      }
      const target = layerManager.drawTarget(layerId);
      if (target) {
        brushRendererRef.current.stampDabs(target, flat, points.length, payload.color, payload.isEraser);
        layerManager.syncPingPong(layerId);
      }
    }
    if (restoreVectors) applyVectorPayload(layerId, payload);
  };

  const finishCheckpointReplay = (layerManager: LayerManager) => {
    layerManager.startProgressiveHydrate();
    for (const layer of layersRef.current) layerManager.refreshPingPong(layer.id);
    const activeLayerId = activeLayerRef.current?.id;
    const visibleLayers = displayLayersRef.current.filter((layer) => layer.isVisible);
    if (activeLayerId && visibleLayers.some((layer) => layer.id === activeLayerId)) {
      refreshLayerThumbnail(activeLayerId);
    } else {
      scheduleCanvasThumbnail();
    }
    for (const layer of visibleLayers) if (layer.id !== activeLayerId) refreshLayerThumbnail(layer.id, false);
    if (activeLayerId) setVectorStrokesList(vectorEngineRef.current?.getStrokes(activeLayerId) ?? []);
  };

  // Load Checkpoint Snapshot & Replay Ops
  const loadCheckpointAndReplay = async (
    canvasId: string,
    layerManager: LayerManager
  ) => {
    const isCurrent = () => layerManagerRef.current === layerManager && !layerManager.isContextLost();
    isReplayingRef.current = true;
    replayedSeqRef.current = 0;
    const isOfflineCanvas = OfflineSessionStore.isOfflineCanvas(canvasId);
    hydrateBusyRef.current?.update({
      messageKey: isOfflineCanvas ? 'canvasSwitch' : 'roomHydrate',
      progress: 20,
    });
    try {
      const snapRes = await ApiService.getSnapshot(canvasId);
      if (!isCurrent()) return;
      let sinceSeq = 0;

      if (snapRes?.bundle?.layers) {
        sinceSeq = snapRes.bundle.seq || 0;
        const totalSnapLayers = Math.max(1, snapRes.bundle.layers.length);
        const constrainedProfile = detectConstrainedDevice().isConstrained;
        const appScreen = pixiAppRef.current?.screen;
        const activeViewportBounds = viewportRef.current && appScreen?.width && appScreen?.height
          ? computeViewportBounds(viewportRef.current, appScreen.width, appScreen.height)
          : null;
        for (let i = 0; i < snapRes.bundle.layers.length; i++) {
          if (!isCurrent()) return;
          const layerSnap = snapRes.bundle.layers[i];
          if (layerSnap.tiles?.length) {
            if (layerSnap.tiles.length > (constrainedProfile ? 48 : 128)) {
              const chunks = chunkTilesForStreaming(layerSnap.tiles, {
                constrained: constrainedProfile,
                viewport: activeViewportBounds,
                ensureCompressed: false,
              });
              for (let ci = 0; ci < chunks.length; ci++) {
                if (!isCurrent()) return;
                layerManager.ingestSnapshotTiles(layerSnap.layerId, chunks[ci].tiles);
                if (ci + 1 < chunks.length && ci % 2 === 1) {
                  await new Promise((resolve) => setTimeout(resolve, 0));
                }
              }
            } else {
              layerManager.ingestSnapshotTiles(layerSnap.layerId, layerSnap.tiles);
            }
          }
          // The checkpoint replaces the ops that carried these, so restore them from it
          for (const vectorStroke of layerSnap.vectorStrokes || []) {
            vectorEngineRef.current?.addStroke(layerSnap.layerId, vectorStroke);
          }
          hydrateBusyRef.current?.update({
            progress: 25 + Math.round(((i + 1) / totalSnapLayers) * 45),
          });
        }
      }
      replayedSeqRef.current = sinceSeq;

      // Replay incremental operations after snapshot seq
      hydrateBusyRef.current?.update({
        messageKey: isOfflineCanvas ? 'canvasSwitch' : 'roomReplay',
        progress: 75,
      });
      const opsRes = await ApiService.getOpsSince(canvasId, sinceSeq);
      if (!isCurrent()) return;
      if (opsRes?.ops && opsRes.ops.length > 0) {
        const totalOps = opsRes.ops.length;
        for (let i = 0; i < totalOps; i++) {
          const op = opsRes.ops[i];
          replayedSeqRef.current = Math.max(replayedSeqRef.current, op.seq || 0);
          if (op.layerId) replayCheckpointOp(layerManager, op);
          if (i === totalOps - 1 || i % 16 === 0) {
            hydrateBusyRef.current?.update({
              progress: 75 + Math.round(((i + 1) / totalOps) * 20),
            });
          }
        }
      }
      finishCheckpointReplay(layerManager);
    } catch (err) {
      if (isCurrent()) console.warn('[CanvasWorkspace] Checkpoint / Op Replay failed:', err);
    } finally {
      // Live ops that arrived meanwhile were held back; draw the ones the replay did not cover
      if (isCurrent()) {
        isReplayingRef.current = false;
        for (const op of takeBroadcastOps()) applyRemoteOp(op);
        presentCanvas();
      }
    }
  };

  const restoreFromWebglRecovery = async (
    backup: WebglRecoveryBackup,
    layerManager: LayerManager,
    vectorEngine: VectorEngine,
    isCurrent: () => boolean,
  ) => {
    const { canvasId, tilesByLayer, vectorStrokesByLayer } = backup;
    for (const [layerId, strokes] of vectorStrokesByLayer) vectorEngine.setStrokes(layerId, strokes);
    for (const [layerId, tiles] of tilesByLayer) layerManager.ingestSnapshotTiles(layerId, tiles);
    layerManager.startProgressiveHydrate();

    const needsAuthority = (layer: LayerModel) =>
      layer.layerType !== 'group' && layer.layerType !== 'folder' && layer.layerType !== 'adjustment' &&
      !isAudioLayer(layer) && (backup.interruptedReplay || backup.dirtyLayerIds.has(layer.id) || !tilesByLayer.get(layer.id)?.length);
    if (!layersRef.current.some(needsAuthority)) return new Map<string, number>();

    const offline = OfflineSessionStore.isOfflineCanvas(canvasId);
    const snapshot: { bundle?: { seq: number; layers: LayerTileSnapshot[] } } = offline
      ? await OfflineSessionStore.getSnapshot(canvasId)
      : await ApiService.getSnapshot(canvasId);
    if (!isCurrent()) return null;
    const checkpointSeq = snapshot?.bundle?.seq ?? 0;
    const ops = offline ? [] : (await ApiService.getOpsSince(canvasId, checkpointSeq)).ops;
    if (!isCurrent()) return null;

    layerManager.syncLayers(displayLayersRef.current);
    const missing = new Set(layersRef.current.filter(needsAuthority).map((layer) => layer.id));
    const checkpointLayers = snapshot?.bundle?.layers ?? [];
    const resetLayerIds = new Set(checkpointLayers.map((layer) => layer.layerId));
    // A complete checkpoint replaces the tile set. A legacy stroke history needs a blank baseline.
    for (const op of ops) {
      if ((op.opType === 'STROKE' || op.opType === 'ERASE') && op.payload?.samplePoints?.length &&
          !op.payload.tiles?.length) resetLayerIds.add(op.layerId);
    }
    for (const layerId of missing) if (resetLayerIds.has(layerId)) layerManager.clearLayer(layerId);
    for (const layer of checkpointLayers) {
      if (missing.has(layer.layerId)) layerManager.ingestSnapshotTiles(layer.layerId, layer.tiles ?? []);
      if (!vectorStrokesByLayer.has(layer.layerId) || backup.interruptedReplay) {
        vectorEngine.setStrokes(layer.layerId, layer.vectorStrokes ?? []);
      }
    }

    const recoveredSeq = new Map<string, number>();
    const committedIds = new Set<string>();
    for (const layerId of missing) {
      if (layerManager.getLayerItem(layerId)) recoveredSeq.set(layerId, checkpointSeq);
    }
    // getOpsSince returns all pages in server sequence order.
    for (const op of ops) {
      if (op.payload?.clientOpId) committedIds.add(op.payload.clientOpId);
      if (!recoveredSeq.has(op.layerId)) continue;
      replayCheckpointOp(layerManager, op, backup.interruptedReplay || !vectorStrokesByLayer.has(op.layerId) ||
        (op.seq > backup.replayedSeq && !appliedVectorOpsRef.current.has(op.payload?.clientOpId) &&
          !localClientOpsRef.current.has(op.payload?.clientOpId)));
      recoveredSeq.set(op.layerId, Math.max(recoveredSeq.get(op.layerId)!, op.seq || 0));
    }
    // The server may still be acknowledging edits whose pixels were already committed locally.
    for (const edit of recentLocalCommitsRef.current) {
      if (!recoveredSeq.has(edit.layerId) || committedIds.has(edit.clientOpId) ||
          (edit.seq !== null && edit.seq <= recoveredSeq.get(edit.layerId)!)) continue;
      layerManager.applyTiles(edit.layerId, [...edit.afterTiles.values()], { baseTiles: edit.beforeTiles });
    }
    return recoveredSeq;
  };

  const fitViewport = (fit = true) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect?.width && rect.height) viewportRef.current?.centerInView(rect.width, rect.height, fit);
  };

  const getViewCenter = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    return rect && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, []);

  const setNavigatorZoomPercent = useCallback((percent: number) => {
    const center = getViewCenter();
    if (center) viewportRef.current?.setZoomPercentAt(center.x, center.y, percent);
  }, [getViewCenter]);

  const panNavigator = useCallback((x: number, y: number) => {
    const screen = pixiAppRef.current?.screen;
    if (screen) viewportRef.current?.panToCanvasPoint(x, y, screen.width, screen.height);
  }, []);

  const openDesktopPopupAt = (position: { x: number; y: number }) => {
    setIsRadialMenuOpen(false);
    setDesktopPopupPos(position);
    setIsDesktopPopupOpen(true);
  };

  const isPopupPointerBlocked = () =>
    isTransformActive || resizeModalOpenRef.current || filterModalOpenRef.current ||
    radialMenuOpenRef.current || desktopPopupOpenRef.current || clipboardMenuOpenRef.current ||
    Boolean(document.querySelector('[aria-modal="true"]'));

  const canOpenDesktopPopup = (pointerType: string, hasRightButton: boolean) =>
    shouldOpenDesktopPopupOnContextMenu(getDesktopPopupPaletteEnabled(), getDesktopPopupPaletteTrigger(), pointerType, hasRightButton);

  const zoomAtViewCenter = (factor: number) => {
    const center = getViewCenter();
    if (center) viewportRef.current?.zoomAt(center.x, center.y, factor);
  };

  // 1. Initialize Pixi.js v8 Application and Tile Engine
  useLayoutEffect(() => {
    const container = containerRef.current;
    const mount = canvasMountRef.current;
    if (!container || !mount || !canvas) return;
    if (webglRecoveryCanvasIdRef.current && webglRecoveryCanvasIdRef.current !== canvas.id) {
      webglRecoveryCanvasIdRef.current = null;
      webglRecoveryBackupRef.current = null;
      pendingRecoveryOpsRef.current = [];
      recoveredSeqByLayerRef.current.clear();
      setWebglRecoveryState('idle');
    }
    setEngineError(false);
    setIsCanvasPresented(false);
    const isOfflineCanvas = OfflineSessionStore.isOfflineCanvas(canvas.id);
    releaseHydrateBusy();
    const currentHydrateHandle = canvasBusyLock.acquire({
      reason: isOfflineCanvas ? 'canvas-switch' : 'room-hydrate',
      messageKey: isOfflineCanvas ? 'canvasSwitch' : 'roomHydrate',
      progress: 10,
      detail: canvas.title,
      timeoutMs: isOfflineCanvas ? 12_000 : 15_000,
      onRetry: () => {
        lastReplayedCanvasIdRef.current = null;
        setEngineAttempt((attempt) => attempt + 1);
      },
      onCancel: () => {
        presentCanvas();
      },
    });
    hydrateBusyRef.current = currentHydrateHandle;

    const undoLimit = OfflineSessionStore.isOfflineCanvas(canvas.id) ? OFFLINE_UNDO_LIMIT : ONLINE_UNDO_LIMIT;
    const undoByteBudget = resolveUndoMemoryBudgetBytes(getPerformanceSettings());
    const undoManager = undoByCanvasRef.current.get(canvas.id) ?? new ScopedUndoManager(undoLimit, undoByteBudget);
    undoManager.setMaxStackSize(undoLimit);
    undoManager.setMaxByteBudget(undoByteBudget);
    undoByCanvasRef.current.set(canvas.id, undoManager);
    scopedUndoRef.current = undoManager;
    // 歷史紀錄 shows each step with the name its layer had when the step was made
    undoManager.setLayerNameResolver((layerId) => layersRef.current.find((layer) => layer.id === layerId)?.name);
    updateUndoRedoState();

    const timeline = animationByCanvasRef.current.get(canvas.id) ?? new AnimationEngine();
    animationByCanvasRef.current.set(canvas.id, timeline);
    setTimelineState({ canvasId: canvas.id, engine: timeline });

    let destroyed = false;
    let contextLost = false;
    let restoreRequested = false;
    let recoveryBackup: WebglRecoveryBackup | null = null;
    let unbindContextEvents: (() => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let syncDisplayResolution: ((nextWidth?: number, nextHeight?: number) => void) | null = null;
    let unbindDprWatcher: (() => void) | null = null;
    let themeObserver: MutationObserver | null = null;
    let softProof: SoftProofController | null = null;
    let renderRaf = 0;
    let handleKeyDown: ((ev: KeyboardEvent) => void) | null = null;
    let handleKeyUp: ((ev: KeyboardEvent) => void) | null = null;
    let handleWindowBlur: (() => void) | null = null;
    let handleWorkspaceResume: (() => void) | null = null;
    let activeFlipKeyCode: string | null = null;
    let vpSyncRaf = 0;
    const invalidateContainerRect = () => { containerRectRef.current = null; };
    const handleWindowResize = () => {
      invalidateContainerRect();
      syncDisplayResolution?.();
    };
    window.addEventListener('resize', handleWindowResize, { passive: true });
    window.addEventListener('scroll', invalidateContainerRect, { capture: true, passive: true });
    let app = new Application();
    let appCanvas: HTMLCanvasElement | null = null;
    const renderBlocked = () => destroyed || contextLost ||
      Boolean((app.renderer as { gl?: WebGLRenderingContext } | undefined)?.gl?.isContextLost());
    const destroyApp = () => {
      try {
        const renderer = app.renderer;
        if (!renderer) return;
        if ('gl' in renderer && renderer.gl?.isContextLost()) {
          // Pixi forces a loss during disposal, even when the browser already lost this context.
          delete renderer.context.extensions.loseContext;
        }
        app.destroy({ removeView: true }, { children: true });
      } catch {
        appCanvas?.remove();
      }
    };

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (renderBlocked() || webglRecoveryCanvasIdRef.current === canvas.id || canvasBusyLock.isLocked()) return;
      if (event.shiftKey) {
        const { shiftStepDeg, ctrlShiftStepDeg } = getWheelRotationSettings();
        const stepDegrees = event.ctrlKey || event.metaKey ? ctrlShiftStepDeg : shiftStepDeg;
        const deltaRad = computeWheelRotationRadians(event.deltaX, event.deltaY, event.deltaMode, stepDegrees);
        if (deltaRad) viewportRef.current?.rotateAt(event.clientX, event.clientY, deltaRad);
        return;
      }
      if (!event.deltaY) return;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      viewportRef.current?.zoomAt(event.clientX, event.clientY, factor);
    };
    container.addEventListener('wheel', handleWheel, { passive: false });

    const initEngine = async () => {
      const rect = container.getBoundingClientRect();
      let viewWidth = Math.max(1, rect.width);
      let viewHeight = Math.max(1, rect.height);
      const initialBgColor = parseWorkspaceBgColor(getComputedStyle(container).getPropertyValue('--workspace-bg'));
      const displayResolution = (w: number, h: number, maxSide: number) =>
        Math.min(getTargetDisplayResolution(canvas.width, canvas.height), maxSide / Math.ceil(w), maxSide / Math.ceil(h));

      try {
        await app.init({
          width: viewWidth,
          height: viewHeight,
          preference: 'webgl',
          preferWebGLVersion: 2,
          backgroundColor: initialBgColor,
          backgroundAlpha: 1,
          // 覆蓋／柔光／加亮… are blend filters, and on WebGL they silently fall back to normal without
          // the back buffer (Pixi turns screen MSAA off with it; layers are render textures anyway)
          useBackBuffer: true,
          antialias: false,
          resolution: displayResolution(viewWidth, viewHeight, queryMaxTextureSize()),
          autoDensity: true,
          eventMode: 'none',
          eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
        });
      } catch (err) {
        if (destroyed) return;
        if (webglRecoveryCanvasIdRef.current !== canvas.id) {
          console.warn('Pixi WebGL init failed, retrying basic WebGL:', err);
        }
        destroyApp();
        app = new Application();
        await app.init({
          width: viewWidth,
          height: viewHeight,
          preference: 'webgl',
          preferWebGLVersion: 2,
          backgroundColor: initialBgColor,
          backgroundAlpha: 1,
          useBackBuffer: true,
          resolution: displayResolution(viewWidth, viewHeight, queryMaxTextureSize()),
          autoDensity: true,
          eventMode: 'none',
          eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
        });
      }

      if (destroyed) {
        destroyApp();
        return;
      }
      const glCanvas = app.canvas;
      appCanvas = glCanvas;
      if (webglRecoveryBackupRef.current?.canvasId === canvas.id) {
        if (!('gl' in app.renderer) || app.renderer.context.webGLVersion !== 2) {
          throw new Error('WebGL 2 is unavailable during canvas recovery');
        }
        recoveryBackup = webglRecoveryBackupRef.current;
        webglRecoveryBackupRef.current = null;
        isReplayingRef.current = true;
      }

      const renderer = app.renderer;
      const render = renderer.render;
      renderer.render = (target, options?: Parameters<typeof render>[1]) => {
        if (!renderBlocked()) Reflect.apply(render, renderer, options ? [target, options] : [target]);
      };

      // Render WebGL on demand so idle time, menus, and window dragging use 0% GPU/CPU.
      app.ticker.autoStart = false;
      app.ticker.stop();

      let pipelineForRender: StrokePipeline | null = null;
      let syncViewportPending: (() => void) | null = null;
      let prepareLayerView: (() => void) | null = null;
      let lastNavigatorVersion = '';
      const scheduleRender = () => {
        if (renderBlocked() || renderRaf) return;
        renderRaf = requestAnimationFrame(() => {
          renderRaf = 0;
          if (renderBlocked()) return;
          syncViewportPending?.();
          pipelineForRender?.renderFrame();
          prepareLayerView?.();
          // RAM Proxy: a cached frame's picture stands in for the layers on this draw only
          const restoreProxy = layerManagerRef.current?.presentPlaybackProxy() ?? null;
          try {
            app.render();
          } finally {
            restoreProxy?.();
          }
          if (navigatorSubsRef.current.size && !animEngineRef.current?.getIsPlaying()) {
            const version = layerManagerRef.current?.getVisibleCompositeVersion() ?? '';
            if (version !== lastNavigatorVersion) {
              lastNavigatorVersion = version;
              notifyNavigatorDirty();
            }
          }
          if (pipelineForRender?.hasPendingWork()) scheduleRender();
        });
      };
      requestRenderRef.current = scheduleRender;

      const currentRect = container.getBoundingClientRect();
      viewWidth = Math.max(1, currentRect.width);
      viewHeight = Math.max(1, currentRect.height);
      const maxTextureSize = queryMaxTextureSize(app.renderer);
      app.renderer.resize(viewWidth, viewHeight, displayResolution(viewWidth, viewHeight, maxTextureSize));
      let editingResolution = app.renderer.resolution;
      let playbackReduced = false;
      setPlaybackResolutionRef.current = (reduced) => {
        playbackReduced = reduced;
        const resolution = reduced ? Math.min(editingResolution, Math.max(0.75, editingResolution * 0.75)) : editingResolution;
        if (renderBlocked() || Math.abs(resolution - app.renderer.resolution) <= 1e-4) return;
        app.renderer.resize(viewWidth, viewHeight, resolution);
        scheduleRender();
      };
      mount.replaceChildren(glCanvas);
      glCanvas.style.touchAction = 'none';
      glCanvas.style.width = '100%';
      glCanvas.style.height = '100%';
      glCanvas.style.display = 'block';
      glCanvas.style.pointerEvents = 'none';

      pixiAppRef.current = app;

      let currentBgColor = initialBgColor;
      const syncWorkspaceBackground = () => {
        if (renderBlocked()) return;
        const nextBg = parseWorkspaceBgColor(getComputedStyle(container).getPropertyValue('--workspace-bg'));
        if (currentBgColor !== nextBg) {
          currentBgColor = nextBg;
          app.renderer.background.color = nextBg;
          scheduleRender();
        }
      };
      themeObserver = new MutationObserver(syncWorkspaceBackground);
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

      // 1. Viewport
      const viewport = new CanvasViewport(canvas.width, canvas.height);
      viewport.setDisplayScale(editingResolution);
      viewport.setDomElement(glCanvas);
      viewportRef.current = viewport;
      app.stage.eventMode = 'none';
      app.stage.interactiveChildren = false;
      app.renderer.events?.setTargetElement?.(null as unknown as HTMLElement);
      app.stage.addChild(viewport.rootContainer);
      if (recoveryBackup) viewport.setState(recoveryBackup.viewportState);
      else viewport.centerInView(viewWidth, viewHeight, true);

      // 2. Layer Manager
      const { effectivePaperColor, paperVisible, localLayerColors } = colorPreviewRef.current;
      const layerManager = new LayerManager(
        app.renderer,
        canvas.width,
        canvas.height,
        effectivePaperColor,
        isOffline
      );
      layerManagerRef.current = layerManager;
      layerManager.setPaperVisible(paperVisible);
      layerManager.setLocalLayerColors(isOffline ? {} : localLayerColors);
      layerManager.setWrapAround(wrapAroundRef.current);
      layerManager.setRenderPipelineMode(isOffline ? 'local' : 'multiplayer');
      layerManager.setNavigationDraftEnabled(getPerformanceSettings().navigationDraftPreview);
      prepareLayerView = () => {
        const deviceScale = viewport.getState().zoom * app.renderer.resolution;
        layerManager.setPixelated(deviceScale >= 1 - 1e-6, false);
        layerManager.prepareView(deviceScale);
        layerManager.refreshWrapAroundView();
      };
      const syncViewportBounds = () => {
        if (renderBlocked()) return;
        const w = app.screen.width || viewWidth;
        const h = app.screen.height || viewHeight;
        layerManager.setViewportBounds(computeViewportBounds(viewport, w, h));
      };
      let pendingVpState: ViewportState | null = null;
      let vpBoundsDirty = false;
      let lastDispatchedZoom = -1;
      let lastDispatchedDisplayScale = -1;
      const flushViewportBoundsAndZoom = () => {
        if (renderBlocked() || !vpBoundsDirty) return;
        vpBoundsDirty = false;
        syncViewportBounds();
        const st = pendingVpState ?? viewport.getState();
        const curDisplayScale = viewport.getDisplayScale();
        if (
          Math.abs(st.zoom - lastDispatchedZoom) > 1e-6 ||
          Math.abs(curDisplayScale - lastDispatchedDisplayScale) > 1e-6
        ) {
          lastDispatchedZoom = st.zoom;
          lastDispatchedDisplayScale = curDisplayScale;
          selectionEngineRef.current?.setViewScale(st.zoom);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('atelier:zoom', { detail: st.zoom * curDisplayScale }));
          }
        }
      };
      syncViewportPending = flushViewportBoundsAndZoom;
      const flushViewportSync = () => {
        vpSyncRaf = 0;
        if (renderBlocked() || !pendingVpState) return;
        const st = pendingVpState;
        pendingVpState = null;
        flushViewportBoundsAndZoom();
        notifyViewportSubs(st);
      };
      viewport.setOnChange((st) => {
        if (renderBlocked()) return;
        layerManager.markInteractive();
        layerManager.pulseNavigationDraft();
        pendingVpState = st;
        vpBoundsDirty = true;
        scheduleRender();
        if (!vpSyncRaf) vpSyncRaf = requestAnimationFrame(flushViewportSync);
        if (!applyingFollowCameraRef.current) {
          if (followingUserIdRef.current) {
            setFollowTargetRef.current(null);
          }
          const w = app.screen.width || container.clientWidth || viewWidth;
          const h = app.screen.height || container.clientHeight || viewHeight;
          if (w > 0 && h > 0) {
            const cam = viewportStateToCamera(
              st,
              w,
              h,
              canvas.width,
              canvas.height,
              viewport.getDisplayScale()
            );
            emitViewportSyncRef.current(cam, currentToolRef.current);
          }
        }
      });
      const initialVp = viewport.getState();
      notifyViewportSubs(initialVp);
      vpBoundsDirty = true;
      flushViewportBoundsAndZoom();
      layerManager.onStageChange = scheduleRender;
      layerManager.onNavigatorChange = notifyNavigatorDirty;
      handleWorkspaceResume = () => {
        if (renderBlocked() || document.hidden) return;
        layerManager.resumeViewHydration();
        vpBoundsDirty = true;
        flushViewportBoundsAndZoom();
        scheduleRender();
      };
      document.addEventListener('visibilitychange', handleWorkspaceResume);
      window.addEventListener('focus', handleWorkspaceResume);
      layerManager.setActiveLayer(activeLayerRef.current?.id ?? null);
      // Thumbnails of parked layers are decoded when the page is idle
      layerManager.onThumbnail = (layerId, url) => {
        if (layerManagerRef.current === layerManager) publishThumbnail(layerId, url);
      };
      viewport.canvasContainer.addChild(layerManager.rootContainer);
      // Paper texture over the picture, outside the layer composite (colour picking / exports read it without the grain)
      viewport.canvasContainer.addChild(layerManager.paperTextureContainer);
      layerManager.setPaperTexture(loadPaperTexture(canvas.id));

      // 3. Selection Engine Overlay
      const selectionEngine = new SelectionEngine(canvas.width, canvas.height);
      selectionEngine.setOnStageChange(scheduleRender);
      selectionEngineRef.current = selectionEngine;
      viewport.canvasContainer.addChild(selectionEngine.rootContainer);

      // 3.5. Shape & Vector Preview Overlay
      const shapeGraphic = new Graphics();
      shapeGraphicRef.current = shapeGraphic;
      viewport.canvasContainer.addChild(shapeGraphic);

      // 4. Tile Engine
      const tileEngine = new TileEngine(app.renderer, canvas.width, canvas.height, 256);
      tileEngineRef.current = tileEngine;
      // Sparse layers are read tile by tile from their atlas pages, with the same non-blocking read-back
      layerManager.setReader(
        (texture, rects) => tileEngine.readRegionsAsync(texture, rects),
        () => tileEngine.flushReads()
      );
      warmUpCommitWorkers();

      // 5. Brush Renderer
      const brushRenderer = new BrushRenderer(app.renderer);
      brushRenderer.setCanvasDimensions(canvas.width, canvas.height);
      brushRendererRef.current = brushRenderer;
      const currentBrush = brushPropsRef.current || brushProps;
      brushRenderer.setProperties(currentBrush);
      if (currentBrush.customBrushUrl) {
        void brushRenderer.setCustomBrushImage(currentBrush.customBrushUrl).catch((err) => {
          if (!destroyed) console.warn('[CanvasWorkspace] Failed to load the brush tip:', err);
        });
      }

      // 6. WebGL Filter Engine & Liquify Engine
      const filterEngine = new WebGLFilterEngine(app.renderer, tileEngine, canvas.width, canvas.height);
      webglFilterEngineRef.current = filterEngine;

      const liquifyEngine = new LiquifyEngine(app.renderer, tileEngine, canvas.width, canvas.height);
      liquifyEngineRef.current = liquifyEngine;

      const blurSmudgeEngine = new BlurSmudgeEngine(app.renderer, tileEngine, canvas.width, canvas.height);
      blurSmudgeEngine.setWrapAround(wrapAroundRef.current);
      blurSmudgeEngineRef.current = blurSmudgeEngine;

      const vectorEngine = new VectorEngine(tileEngine, canvas.width, canvas.height);
      vectorEngineRef.current = vectorEngine;
      // Soft proofing (view only): recolours this screen, never the layers, exports or other painters
      softProof = new SoftProofController({ target: viewport.rootContainer, requestRender: scheduleRender });
      // Test hooks: the undo history (ops carry their foreign-pixel masks) lets browser checks explain an undo
      (window as any).__debugPixi = {
        app, viewport, layerManager, tileEngine, selectionEngine, vectorEngine, animationEngine: timeline,
        brushRenderer,
        softProof,
        rulerManager: RulerManager.getInstance(),
        undo: scopedUndoRef.current, tileToRgba,
        clipboardStore: ClipboardStore,
        autoActions: autoActionsDebug,
        get webglRecoveryCount() { return webglRecoveryCountRef.current; },
        get filterWorker() { return filterWorkerRef.current; },
        get pluginFilterWorker() { return pluginFilterWorkerRef.current; },
        geometryFillWorker: geometryFillWorkerClient,
        projectIoWorker: projectIoWorkerClient,
      };

      // 6.1 Initialize Rulers
      RulerManager.getInstance().initDimensions(canvas.width, canvas.height);

      // 6. Stroke Pipeline with Tile Dirty Detection & Zero-Latency Ping-Pong
      const pipeline = new StrokePipeline(brushRenderer, layerManager, viewport, {
        coalesceTouch: OfflineSessionStore.isOfflineCanvas(canvas.id),
        onEmitPreviewDabs: OfflineSessionStore.isOfflineCanvas(canvas.id) ? undefined : (dabs, isEraser, quickShapePreviewId, strokeLayerId) => {
          const layerId = strokeLayerId ?? activeLayerRef.current?.id;
          const currentProps = brushPropsRef.current || brushProps;
          if (layerId && canvas) {
            emitPreviewDab(
              layerId,
              dabs,
              currentProps.color,
              currentProps.size,
              currentProps.opacity * currentProps.flow,
              isEraser,
              quickShapePreviewId,
            );
          }
        },
        onCommitStroke: (strokeData, inkTiles) => brushCommitRef.current(strokeData, inkTiles),
        onQuickShapeChange: (shape) => {
          setActiveQuickShape(shape);
          if (shape) brush.refreshOutlinePreview();
        },
      });
      strokePipelineRef.current = pipeline;
      pipeline.setWrapAround(wrapAroundRef.current);
      pipelineForRender = pipeline;
      pipeline.setOnNeedsRender(scheduleRender);
      // 6.2 Predicted stroke overlay (getPredictedEvents): local view only, above the layers
      const predictedOverlay = new PredictedStrokeOverlay(() => brushRenderer.getPredictedTipTexture(), scheduleRender);
      viewport.canvasContainer.addChild(predictedOverlay.container);
      pipeline.setPredictedOverlay(predictedOverlay);
      (window as any).__debugPixi.predictedStroke = predictedOverlay;
      (window as any).__debugPixi.palmRejector = palmRejector;
      (window as any).__debugPixi.colorDrop = colorDrop;
      (window as any).__debugPixi.busyLock = canvasBusyLock;
      pipeline.setActiveLayer(activeLayerRef.current?.id || null);
      scheduleRender();

      syncDisplayResolution = (nextWidth = viewWidth, nextHeight = viewHeight) => {
        if (renderBlocked()) return;
        const w = Math.max(1, nextWidth);
        const h = Math.max(1, nextHeight);
        const nextEditingRes = displayResolution(w, h, maxTextureSize);
        const resChanged = Math.abs(nextEditingRes - editingResolution) > 1e-4;
        const sizeChanged = Math.abs(w - viewWidth) > 1e-4 || Math.abs(h - viewHeight) > 1e-4;
        if (!resChanged && !sizeChanged) return;

        // Evaluate fit state before mutating displayScale or view dimensions
        const wasFit = viewWidth <= 1 || viewHeight <= 1 || viewport.isFitTo(viewWidth, viewHeight);
        const prevWidth = viewWidth;
        const prevHeight = viewHeight;
        editingResolution = nextEditingRes;
        viewWidth = w;
        viewHeight = h;

        const targetRendererRes = playbackReduced ? Math.min(editingResolution, Math.max(0.75, editingResolution * 0.75)) : editingResolution;
        app.renderer.resize(viewWidth, viewHeight, targetRendererRes);
        if (resChanged) {
          viewport.setDisplayScale(editingResolution);
        }
        applyingFollowCameraRef.current = true;
        try {
          if (wasFit) {
            viewport.centerInView(viewWidth, viewHeight, true);
          } else if (sizeChanged) {
            viewport.panBy((viewWidth - prevWidth) / 2, (viewHeight - prevHeight) / 2);
          }
        } finally {
          applyingFollowCameraRef.current = false;
        }
        vpBoundsDirty = true;
        flushViewportBoundsAndZoom();
        notifyViewportSubs(viewport.getState());
        // Resizing the WebGL backbuffer clears it immediately; re-render synchronously before paint to eliminate flicker
        prepareLayerView?.();
        app.render();
      };

      const bindDprWatcher = () => {
        unbindDprWatcher?.();
        unbindDprWatcher = null;
        if (destroyed || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const dpr = window.devicePixelRatio || 1;
        const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
        const onDprChange = () => {
          bindDprWatcher();
          invalidateContainerRect();
          viewport.invalidateRect();
          const r = container.getBoundingClientRect();
          syncDisplayResolution?.(r.width > 0 ? r.width : viewWidth, r.height > 0 ? r.height : viewHeight);
        };
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', onDprChange, { once: true });
          unbindDprWatcher = () => mq.removeEventListener('change', onDprChange);
        } else {
          const legacyMq = mq as MediaQueryList & {
            addListener?: (cb: () => void) => void;
            removeListener?: (cb: () => void) => void;
          };
          legacyMq.addListener?.(onDprChange);
          unbindDprWatcher = () => legacyMq.removeListener?.(onDprChange);
        }
      };
      bindDprWatcher();

      // Keep the point at the center in place when a dock changes the workspace size, or when DPR changes across monitors.
      resizeObserver = new ResizeObserver(([entry]) => {
        if (renderBlocked() || !entry) return;
        containerRectRef.current = null;
        viewport.invalidateRect();
        const { width, height } = entry.contentRect;
        if (width <= 0 || height <= 0) return;
        syncDisplayResolution?.(width, height);
      });
      resizeObserver.observe(container);

      // Keyboard listeners for shortcuts (delegated to workspace keyboard bridge)
      const keyboardHandlers = createWorkspaceKeyboardHandlers({
        canvasId: canvas.id,
        renderBlocked,
        webglRecoveryCanvasIdRef,
        autoActionBusyRef,
        filterModalOpenRef,
        radialMenuOpenRef,
        desktopPopupOpenRef,
        clipboardMenuOpenRef,
        resizeModalOpenRef,
        followingUserIdRef,
        setFollowTargetRef,
        transformLayerIdRef,
        currentToolRef,
        activeLayerRef,
        layersRef,
        containerRef,
        lastPointerPosRef,
        activePluginToolRef,
        toggleWrapAroundRef,
        viewportRef,
        animEngineRef,
        animProKeysRef,
        pointer,
        transform,
        shortcutActionsRef,
        dockActions,
        isTypingTarget,
        setIsResizeModalOpen,
        setIsDesktopPopupOpen,
        setIsRulerModalOpen,
        setIsAnimationTimelineOpen,
        setIsColorStudioOpen,
        cancelTransform,
        openFilterFromShortcut,
        rejectAdjustmentPixels,
        onUpdateLayerProps,
        onToggleVisibility,
        onToggleLock,
        onSelectLayer,
        openDesktopPopupAt,
        getViewCenter,
        fitViewport,
        zoomAtViewCenter,
        toggleVoiceMute,
        warn,
        getActiveFlipKeyCode: () => activeFlipKeyCode,
        setActiveFlipKeyCode: (code) => {
          activeFlipKeyCode = code;
        },
      });
      handleKeyDown = keyboardHandlers.handleKeyDown;
      handleKeyUp = keyboardHandlers.handleKeyUp;
      handleWindowBlur = keyboardHandlers.handleWindowBlur;

      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('keyup', handleKeyUp);
      window.addEventListener('blur', handleWindowBlur);

      const handleContextLost = (event: Event) => {
        event.preventDefault();
        if (destroyed || contextLost) return;
        contextLost = true;
        webglRecoveryCanvasIdRef.current = canvas.id;
        setWebglRecoveryState('lost');
        setIsEngineReady(false);
        if (renderRaf) cancelAnimationFrame(renderRaf);
        if (vpSyncRaf) cancelAnimationFrame(vpSyncRaf);
        renderRaf = vpSyncRaf = 0;
        app.ticker.stop();

        const viewportState = viewport.getState();
        const vectorStrokesByLayer = new Map<string, VectorStroke[]>();
        for (const layer of layersRef.current) {
          const strokes = vectorEngine.getStrokes(layer.id);
          if (strokes.length || layer.layerType === 'vector') vectorStrokesByLayer.set(layer.id, structuredClone(strokes));
        }
        tileEngine.handleContextLost();
        const snapshot = layerManager.handleContextLost();
        // If this renderer was already restoring, keep the original backup for the next attempt.
        webglRecoveryBackupRef.current = recoveryBackup ?? {
          ...snapshot, canvasId: canvas.id, viewportState, vectorStrokesByLayer,
          replayedSeq: replayedSeqRef.current,
          interruptedReplay: isReplayingRef.current,
        };
        isReplayingRef.current = true;

        strokePipelineRef.current?.cancelStroke();
        pluginToolControllerRef.current.cancelStroke();
        pointer.reset();
        autoActionPointersRef.current.clear();
        shapes.cancel();
        liquify.cancel();
        transform.reset();
        selection.toggleQuickMask(false);
        setHasSelectionState(false);
        cancelFilterWork();
        showFilterRefining(false);
        clearFilterPreview();
        activeFlipKeyCode = null;
        timeline.endFlip();
        timeline.pause();
      };
      const handleContextRestored = () => {
        if (destroyed || !contextLost || restoreRequested) return;
        restoreRequested = true;
        setWebglRecoveryState('restoring');
        setEngineAttempt((attempt) => attempt + 1);
      };
      glCanvas.addEventListener('webglcontextlost', handleContextLost);
      glCanvas.addEventListener('webglcontextrestored', handleContextRestored);
      unbindContextEvents = () => {
        glCanvas.removeEventListener('webglcontextlost', handleContextLost);
        glCanvas.removeEventListener('webglcontextrestored', handleContextRestored);
      };

      layerManager.syncLayers(displayLayersRef.current);
      if (recoveryBackup) {
        const recoveredSeq = await restoreFromWebglRecovery(recoveryBackup, layerManager, vectorEngine, () => !renderBlocked());
        if (!recoveredSeq || renderBlocked()) return;
        replayedSeqRef.current = recoveryBackup.replayedSeq;
        for (const [layerId, seq] of recoveredSeq) recoveredSeqByLayerRef.current.set(layerId, seq);
        finishCheckpointReplay(layerManager);
        lastReplayedCanvasIdRef.current = canvas.id;
        isReplayingRef.current = false;
        scheduleRender();
        presentCanvas();
        pendingRecoveryOpsRef.current.push(...takeBroadcastOps());
        recoveryBackup = null;
        webglRecoveryCanvasIdRef.current = null;
        webglRecoveryCountRef.current += 1;
        setWebglRecoveryState('idle');
      } else if (layersRef.current.length && lastReplayedCanvasIdRef.current !== canvas.id) {
        lastReplayedCanvasIdRef.current = canvas.id;
        void loadCheckpointAndReplay(canvas.id, layerManager);
      }
      setIsEngineReady(true);
    };

    void initEngine().catch((err) => {
      if (destroyed || contextLost) return;
      if (hydrateBusyRef.current === currentHydrateHandle) {
        hydrateBusyRef.current = null;
      }
      currentHydrateHandle.release();
      if (webglRecoveryCanvasIdRef.current === canvas.id) {
        if (recoveryBackup) webglRecoveryBackupRef.current = recoveryBackup;
        setWebglRecoveryState('failed');
        return;
      }
      console.error('[CanvasWorkspace] Failed to initialize the canvas:', err);
      setEngineError(true);
    });

    return () => {
      destroyed = true;
      if (hydrateBusyRef.current === currentHydrateHandle) {
        hydrateBusyRef.current = null;
      }
      currentHydrateHandle.release();
      unbindContextEvents?.();
      if (recoveryBackup && !webglRecoveryBackupRef.current) webglRecoveryBackupRef.current = recoveryBackup;
      if (historyBusyTimerRef.current !== null) {
        clearTimeout(historyBusyTimerRef.current);
        historyBusyTimerRef.current = null;
      }
      timeline.pause();
      cancelFilterWork();
      showFilterRefining(false);
      clearFilterPreview();
      setIsEngineReady(false);
      lastReplayedCanvasIdRef.current = null;
      const recovering = webglRecoveryCanvasIdRef.current === canvas.id;
      isReplayingRef.current = recovering;
      if (!recovering) {
        replayedSeqRef.current = 0;
        recoveredSeqByLayerRef.current.clear();
      }
      if (vpSyncRaf) cancelAnimationFrame(vpSyncRaf);
      if (renderRaf) cancelAnimationFrame(renderRaf);
      renderRaf = 0;
      if (themeObserver) themeObserver.disconnect();
      requestRenderRef.current = () => pixiAppRef.current?.render();
      setPlaybackResolutionRef.current = () => {};
      syncDisplayResolution = null;
      unbindDprWatcher?.();
      unbindDprWatcher = null;
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('scroll', invalidateContainerRect, true);
      container.removeEventListener('wheel', handleWheel);
      if (handleKeyDown) window.removeEventListener('keydown', handleKeyDown);
      if (handleKeyUp) window.removeEventListener('keyup', handleKeyUp);
      if (handleWindowBlur) window.removeEventListener('blur', handleWindowBlur);
      if (handleWorkspaceResume) {
        document.removeEventListener('visibilitychange', handleWorkspaceResume);
        window.removeEventListener('focus', handleWorkspaceResume);
      }
      activeFlipKeyCode = null;
      animEngineRef.current?.endFlip();
      pointer.reset();
      autoActionPointersRef.current.clear();
      brush.reset();
      container.style.cursor = '';
      if (pixiAppRef.current !== app) {
        destroyApp();
        return;
      }
      const pipeline = strokePipelineRef.current;
      const selection = selectionEngineRef.current;
      const layerManager = layerManagerRef.current;
      const viewport = viewportRef.current;
      const tileEngine = tileEngineRef.current;
      pixiAppRef.current = null;
      viewportRef.current = null;
      strokePipelineRef.current = null;
      selectionEngineRef.current = null;
      layerManagerRef.current = null;
      brushRendererRef.current = null;
      tileEngineRef.current = null;
      webglFilterEngineRef.current = null;
      vectorEngineRef.current = null;
      liquifyEngineRef.current = null;
      blurSmudgeEngineRef.current = null;
      shapeGraphicRef.current = null;
      softProof?.dispose();
      softProof = null;
      if ((window as any).__debugPixi?.app === app) delete (window as any).__debugPixi;
      pipeline?.destroy();
      selection?.destroy();
      tileEngine?.destroy();
      layerManager?.destroy();
      viewport?.destroy();
      // The retired renderer owns its view, while Pixi assets can be in use by the next one.
      destroyApp();
    };
    // Every engine (layers, tiles, selection, filters) is sized at init: a resize, ours or a
    // remote painter's (canvas_resized), rebuilds them and reloads the canvas like opening it
  }, [canvas?.id, canvas?.width, canvas?.height, engineAttempt]);

  useEffect(() => {
    transform.reset();
    setHasSelectionState(false);
    selection.toggleQuickMask(false);
    setIsColorRangeOpen(false);
    vector.resetForCanvas();
    setPermissionWarning(null);
    setHistoryBusyKind(null);
    setIsRadialMenuOpen(false);
    setIsDesktopPopupOpen(false);
    lastPointerPosRef.current = null;
    resetThumbnails();
    remoteThumbAtRef.current.clear();
    shapes.cancel();
    liquify.cancel();
  }, [canvas?.id, canvas?.width, canvas?.height]);

  // Sync Layers whenever layers list changes or engine becomes ready & Trigger Op Replay
  useEffect(() => {
    if (isEngineReady && layerManagerRef.current) {
      layerManagerRef.current.syncLayers(displayLayersRef.current);

      // Trigger Op Replay only after layers are fully initialized in layerManager
      if (canvas && layers.length > 0 && tileEngineRef.current && lastReplayedCanvasIdRef.current !== canvas.id) {
        lastReplayedCanvasIdRef.current = canvas.id;
        void loadCheckpointAndReplay(canvas.id, layerManagerRef.current);
      } else if (!isReplayingRef.current) {
        for (const l of layers) refreshLayerThumbnail(l.id, false);
      }
    }
  }, [isEngineReady, layers, canvas?.id]);

  useEffect(() => {
    if (isEngineReady && layersLoaded && layers.length === 0 && !isReplayingRef.current) presentCanvas();
  }, [isEngineReady, layersLoaded, layers.length, presentCanvas]);

  useEffect(() => {
    if (isEngineReady) layerManagerRef.current?.updateBackground(effectivePaperColor, paperVisible);
  }, [isEngineReady, effectivePaperColor, paperVisible]);

  useEffect(() => {
    if (isEngineReady) layerManagerRef.current?.setPaperTexture(paperTexture);
  }, [isEngineReady, paperTexture]);

  useEffect(() => {
    syncFilterSplit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSplitState]);

  useEffect(() => {
    if (isEngineReady) layerManagerRef.current?.setLocalLayerColors(isOffline ? {} : localLayerColors);
  }, [isEngineReady, isOffline, localLayerColors]);

  // A personal-eye click (or opening / closing the timeline: onion skin) only changes what this viewer renders
  useEffect(() => {
    // Computed now: this render's displayLayersRef was made before animTimelineOpenRef caught up
    if (isEngineReady) layerManagerRef.current?.syncLayers(displayLayersFor(layersRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localVisibility, isEngineReady, isAnimationTimelineOpen]);

  /** A layer just created through onCreateLayer gets its textures on the next layer sync */
  const waitForLayerItem = async (layerId: string) => {
    for (let i = 0; i < 80; i++) {
      const item = layerManagerRef.current?.getLayerItem(layerId);
      if (item) return item;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };

  const waitForLayerState = async (ready: () => boolean, signal?: AbortSignal) => {
    const lm = layerManagerRef.current;
    for (let i = 0; i < 80 && layerManagerRef.current === lm && !signal?.aborted; i++) {
      if (ready()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };

  const applyLayerProps = async (layerId: string, props: LayerPropsSnapshot) => {
    if (!onUpdateLayerProps) return false;
    await onUpdateLayerProps(layerId, props);
    return waitForLayerState(() => {
      const live = layersRef.current.find((layer) => layer.id === layerId);
      return Boolean(live && Object.entries(props).every(([key, value]) => key === 'meta'
        ? (live.meta?.paletteColor ?? null) === (props.meta?.paletteColor ?? null)
        : live[key as keyof LayerPropsSnapshot] === value));
    });
  };

  // Keep this workspace's own handle on the project access (傳送至聊天室 composites from it)
  const projectAccessLocalRef = useRef<CanvasProjectAccess | null>(null);
  const registerProjectAccess = useCallback((access: CanvasProjectAccess | null) => {
    projectAccessLocalRef.current = access;
    onRegisterGetLayerCanvases?.(access);
  }, [onRegisterGetLayerCanvases]);
  const sendingToChatRef = useRef(false);
  const sendLayersToChat = useCallback(async (layerIds: string[]) => {
    const access = projectAccessLocalRef.current;
    if (!canvas || !access || sendingToChatRef.current || layerIds.length === 0) return;
    sendingToChatRef.current = true;
    try {
      const items = await access.readLayers();
      const result = await captureLayersForChat({
        items,
        layers: layersRef.current,
        layerIds,
        width: canvas.width,
        height: canvas.height,
        mergedName: (count) => t.roomPlus.mergedName.replace('{count}', String(count)),
      });
      if (!result.ok) {
        warn(result.reason === 'empty' ? t.roomPlus.emptyLayer : t.roomPlus.tooLarge, 3500);
        return;
      }
      if (!sendChatMessage('', result.attachment)) {
        warn(t.roomPlus.captureFailed, 3500);
        return;
      }
      warn(t.roomPlus.sent.replace('{name}', result.attachment.layerName), 2500);
      onOpenChat?.();
    } catch (error) {
      console.warn('[chat] layer capture failed', error);
      warn(t.roomPlus.captureFailed, 3500);
    } finally {
      sendingToChatRef.current = false;
    }
  }, [canvas, sendChatMessage, onOpenChat, t, warn]);

  // M0: the P2P host turned down one of our layer edits (the strokes were already reverted)
  useEffect(() => {
    if (!isP2PRoomActive) return;
    return p2pStarSession.onOpRejected((packet) => {
      warn(packet.reason === 'owned' ? t.roomPlus.rejectedOwned : packet.reason === 'locked' ? t.roomPlus.rejectedLocked : t.roomPlus.rejectedOther, 3500);
    });
  }, [isP2PRoomActive, p2pStarSession, t, warn]);

  const p2pLayerAcl = useMemo(() => (isP2PRoomActive ? {
    isHost: p2pRoom.role === 'host',
    myUserId: p2pStarSession.getLocalUserId(),
    members: p2pRoom.members.map((m) => ({ userId: m.userId, displayName: m.displayName })),
    request: (layerId: string, action: 'claim' | 'release' | 'transfer' | 'lock' | 'unlock', targetUserId?: string) => {
      void p2pStarSession.requestLayerAcl(layerId, action, targetUserId).then((check) => {
        if (!check.ok) warn(check.reason === 'owned' ? t.roomPlus.rejectedOwned : check.reason === 'locked' ? t.roomPlus.rejectedLocked : t.roomPlus.rejectedOther, 3500);
      });
    },
  } : undefined), [isP2PRoomActive, p2pRoom.role, p2pRoom.members, p2pStarSession, t, warn]);

  // The active workspace supplies both the layer snapshot and its pending edits.
  useWorkspaceProjectAccessBridge({
    canvas,
    layers,
    isCanvasPresented,
    isEngineReady,
    onRegisterGetLayerCanvases: registerProjectAccess,
    layerManagerRef,
    vectorEngineRef,
    animEngineRef,
    strokePipelineRef,
    getUndoQueue: () => undoQueueRef.current,
    displayLayersFor,
    flushWithHistory: (fn) => brush.withHistory(fn),
    whenToolCommitsDone,
  });

  useEffect(() => {
    if (onRegisterBakeScreentone) {
      onRegisterBakeScreentone(handleBakeScreentone);
    }
  }, [onRegisterBakeScreentone]);

  // Sync Active Layer in pipeline; its before-state buffer must exist before any tool edits it
  useEffect(() => {
    strokePipelineRef.current?.setActiveLayer(activeLayer?.id || null);
    layerManagerRef.current?.setActiveLayer(activeLayer?.id ?? null); // stays resident while selected
    if (activeLayer) layerManagerRef.current?.ensurePingPong(activeLayer.id);
  }, [activeLayer?.id, isEngineReady]);

  // Handle Tool Selection
  const applyBrushProps = (next: BrushProperties) => {
    brushPropsRef.current = next;
    setBrushProps(next);
    const renderer = brushRendererRef.current;
    if (!renderer) return;
    renderer.setProperties(next);
    if (next.customBrushUrl) void renderer.setCustomBrushImage(next.customBrushUrl).catch(() => {});
    else renderer.clearCustomBrush();
  };

  const handleSelectTool = (tool: ToolType, preset?: BrushProperties) => {
    if (!applyingSubToolRef.current) {
      const sub = subToolStore.syncFromToolType(tool, { bucketMode, bucketReference });
      if (sub?.categoryId === 'fill' || sub?.categoryId === 'select' || sub?.categoryId === 'vector' ||
        sub?.categoryId === 'blend' || sub?.categoryId === 'comic' || sub?.categoryId === 'gradient') {
        applySubTool(sub, preset);
        return;
      }
    }
    if (activePluginToolRef.current) clearPluginTool();
    const previousTool = currentToolRef.current;
    if (tool !== previousTool) {
      selection.cancelPolygonLasso();
      selection.cancelMarquee();
    }
    if (isBrushTool(previousTool)) saveBrushTool(previousTool, brushProps);
    if (transformLayerIdRef.current) cancelTransform();
    else if (tool !== previousTool) transform.cancelPendingTransform();
    vector.onToolChange(tool);
    setCurrentTool(tool);
    currentToolRef.current = tool;
    if (tool !== previousTool) setSelectedBrushId(null);
    if (preset) {
      applyBrushProps(preset);
      return;
    }
    // Only the eraser erases: a stale flag made the vector pen erase on vector layers
    const currentBrushProps = brushPropsRef.current ?? brushProps;
    if (tool !== 'eraser' && currentBrushProps.isEraser && tool !== 'pencil' && tool !== 'brush') {
      const next = { ...currentBrushProps, isEraser: false };
      brushPropsRef.current = next;
      setBrushProps(next);
      brushRendererRef.current?.setProperties(next);
    }

    if (tool === 'transform') {
      // Like Ctrl+T: the handles appear at once instead of waiting for a click on the canvas
      startTransformMode('transform');
    } else if (isBrushTool(tool) && tool !== previousTool) {
      // The tool's own remembered settings (CSP sub-tools); preserve Transparent Color state across brush/pencil unless coming from eraser
      const keepTransparent = tool !== 'eraser' && previousTool !== 'eraser' && Boolean(brushProps.isEraser);
      applyBrushProps({ ...brushProps, ...loadBrushTool(tool), color: brushProps.color, ...(keepTransparent ? { isEraser: true } : {}) } as BrushProperties);
    } else if (tool === 'animation') {
      setIsAnimationTimelineOpen(true);
    }
  };

  // Brush Property changes
  const handleBrushPropsChange = (props: Partial<BrushProperties>) => {
    const next = { ...(brushPropsRef.current ?? brushProps), ...props };
    brushPropsRef.current = next;
    setBrushProps(next);
    brushRendererRef.current?.setProperties(next);
  };

  function applySubTool(sub: SubToolDef, preset?: BrushProperties) {
    const params = subToolStore.getSubToolParams(sub.id);
    applyingSubToolRef.current = true;
    try {
      if (params.bucketMode !== undefined) setBucketMode(params.bucketMode);
      if (params.bucketReference !== undefined) setBucketReference(params.bucketReference);
      if (params.bucketRefLayerId !== undefined || sub.id === 'fill_bucket') {
        setBucketRefLayerId(params.bucketRefLayerId ?? null);
      }
      if (params.bucketTolerance !== undefined) setBucketTolerance(params.bucketTolerance);
      if (params.bucketExpand !== undefined) setBucketExpand(params.bucketExpand);
      if (params.referenceLayerId !== undefined || sub.id === 'fill_enclose') setReferenceLayerId(params.referenceLayerId ?? null);
      if (params.gapClosingRadius !== undefined) setGapClosingRadius(params.gapClosingRadius);
      if (params.expandRadius !== undefined) setExpandRadius(params.expandRadius);
      if (sub.id === 'fill_lasso') {
        if (params.antialias !== undefined) handleBrushPropsChange({ antiAlias: params.antialias });
        if (params.outlineEnabled !== undefined) setLassoOutlineEnabled(params.outlineEnabled);
        setLassoFillErase(params.lassoErase ?? false);
      }
      if (sub.id === 'fill_enclose' && params.smartFillMode === 'paint' && typeof params.brushSize === 'number' && Number.isFinite(params.brushSize)) {
        handleBrushPropsChange({ size: params.brushSize });
      }
      if (sub.categoryId === 'select') {
        setSelectionMode(params.selectionMode ?? 'replace');
        setSelectionAntialias(params.selectionAntialias ?? true);
        setSelectionFeather(params.selectionFeather ?? 0);
        setWandTolerance(params.wandTolerance ?? 32);
        setWandContiguous(params.wandContiguous ?? true);
        if (typeof params.brushSize === 'number' && Number.isFinite(params.brushSize)) {
          handleBrushPropsChange({ size: params.brushSize });
        }
      }
      const targetTool: ToolType = sub.id === 'fill_enclose' && params.smartFillMode === 'paint'
        ? 'paint_unfilled'
        : sub.tool;
      handleSelectTool(targetTool, preset);
      if (sub.categoryId === 'eraser') {
        const cur = brushPropsRef.current ?? brushProps;
        const size = typeof params.brushSize === 'number' && Number.isFinite(params.brushSize) ? params.brushSize : cur.size;
        const eraserMode = params.eraserMode === 'soft' ? 'soft' : 'hard';
        const sizePressure = params.eraserSizePressure !== false;
        const opacityPressure = Boolean(params.eraserOpacityPressure);
        const minSizeRatio = typeof params.eraserMinSizeRatio === 'number'
          ? Math.max(0.02, Math.min(1, params.eraserMinSizeRatio))
          : (sizePressure ? 0.25 : 1);
        handleBrushPropsChange({
          isEraser: true,
          eraserMode,
          hardness: eraserMode === 'soft' ? 0 : 1,
          antiAlias: params.antialias ?? cur.antiAlias ?? 'medium',
          opacity: typeof params.eraserOpacity === 'number' ? params.eraserOpacity : 1,
          size,
          minSize: sizePressure ? Math.max(1, Math.round(size * minSizeRatio)) : size,
          dynamics: {
            ...cur.dynamics,
            size: { pressure: sizePressure, min: sizePressure ? minSizeRatio : 1 },
            opacity: { pressure: opacityPressure, min: opacityPressure ? 0.08 : 1 },
          },
        });
      }
      if (sub.categoryId === 'vector') {
        if (params.vectorEraserMode !== undefined) setVectorEraserMode(params.vectorEraserMode);
        if (params.vectorWidthMode !== undefined) setVectorWidthMode(params.vectorWidthMode);
        if (params.bezierMode !== undefined) setBezierMode(params.bezierMode);
        if (typeof params.brushSize === 'number' && Number.isFinite(params.brushSize)) {
          handleBrushPropsChange({ size: params.brushSize });
        }
      }
      switch (sub.id) {
        case 'smudge':
        case 'blur': {
          if (sub.id === 'smudge' && params.smudgeMode !== undefined) setSmudgeMode(params.smudgeMode);
          const brushPatch: Partial<BrushProperties> = {};
          if (typeof params.brushSize === 'number' && Number.isFinite(params.brushSize)) brushPatch.size = params.brushSize;
          if (typeof params.brushStrength === 'number' && Number.isFinite(params.brushStrength)) brushPatch.flow = params.brushStrength;
          handleBrushPropsChange(brushPatch);
          break;
        }
        case 'liquify':
          if (params.liquifyMode !== undefined) setLiquifyMode(params.liquifyMode);
          if (params.liquifyStrength !== undefined) setLiquifyStrength(params.liquifyStrength);
          if (params.liquifyHardness !== undefined) setLiquifyHardness(params.liquifyHardness);
          if (params.liquifyRefAreaOnly !== undefined) setLiquifyRefAreaOnly(params.liquifyRefAreaOnly);
          if (typeof params.brushSize === 'number' && Number.isFinite(params.brushSize)) setLiquifyRadius(params.brushSize);
          break;
        case 'shape':
          if (params.shapeSubtype !== undefined) setShapeSubtype(params.shapeSubtype);
          if (params.shapeFillMode !== undefined) setShapeFillMode(params.shapeFillMode);
          if (params.shapeLineWidth !== undefined) setShapeLineWidth(params.shapeLineWidth);
          if (params.shapeCornerRadius !== undefined) setShapeCornerRadius(params.shapeCornerRadius);
          break;
        case 'gradient':
          if (params.gradientType !== undefined) setGradientType(params.gradientType);
          break;
      }
      setAppliedSubToolId(sub.id);
    } finally {
      applyingSubToolRef.current = false;
    }
  }

  const handleSelectCategory = (categoryId: ToolCategoryId) => applySubTool(subToolStore.selectCategory(categoryId));
  const handleSelectSubTool = (subToolId: SubToolId) => applySubTool(subToolStore.selectSubTool(subToolId));
  const handleCategoryShortcut = (categoryId: ToolCategoryId) => {
    if (activePluginToolRef.current) handleSelectCategory(categoryId);
    else applySubTool(subToolStore.activateCategoryShortcut(categoryId));
  };
  const handleResetSubTool = (subToolId: SubToolId) => {
    const sub = findSubTool(subToolId);
    if (!sub) return;
    subToolStore.resetSubToolParams(subToolId);
    applySubTool(sub);
  };

  const handleBucketReferenceChange = (reference: typeof bucketReference) => {
    setBucketReference(reference);
    if (currentTool === 'bucket' && bucketMode === 'click') {
      subToolStore.updateSubToolParams('fill_bucket', { bucketReference: reference });
    }
  };

  const handleSmartFillModeChange = (mode: 'enclose' | 'paint') => {
    subToolStore.updateSubToolParams('fill_enclose', { smartFillMode: mode });
    const sub = findSubTool('fill_enclose');
    if (sub) {
      subToolStore.selectSubTool('fill_enclose');
      applySubTool(sub);
    } else {
      handleSelectTool(mode === 'paint' ? 'paint_unfilled' : 'smart_fill');
    }
  };

  useEffect(() => {
    if (!canvas?.id || !isEngineReady || restoredSubToolRef.current) return;
    restoredSubToolRef.current = true;
    const sub = findSubTool(subToolStore.getState().activeSubToolId);
    if (sub && sub.tool !== currentToolRef.current) applySubTool(sub);
  }, [canvas?.id, isEngineReady]);

  useEffect(() => {
    const id = subToolState.activeSubToolId;
    const sub = findSubTool(id);
    const matchesFillTool = id === 'fill_enclose' && (currentTool === 'smart_fill' || currentTool === 'paint_unfilled');
    // The store can render its new selection before React commits the matching fill settings.
    if (applyingSubToolRef.current || id !== appliedSubToolId || id !== subToolStore.getState().activeSubToolId || (!matchesFillTool && sub?.tool !== currentTool)) return;
    let params: SubToolParams;
    switch (id) {
      case 'fill_bucket':
        if (bucketMode !== 'click') return;
        params = { bucketMode, bucketReference, bucketRefLayerId, bucketTolerance, bucketExpand };
        break;
      case 'fill_enclose':
        params = {
          smartFillMode: currentTool === 'paint_unfilled' ? 'paint' : 'enclose',
          referenceLayerId,
          gapClosingRadius,
          expandRadius,
          brushSize: brushProps.size,
          bucketReference,
          bucketRefLayerId,
          bucketTolerance,
        };
        break;
      case 'fill_lasso':
        if (bucketMode !== 'lasso') return;
        params = { bucketMode, antialias: brushProps.antiAlias ?? 'medium', outlineEnabled: lassoOutlineEnabled, lassoErase: lassoFillErase };
        break;
      default:
        if (sub?.categoryId === 'eraser' && currentTool === 'eraser') {
          params = {
            eraserMode: brushProps.eraserMode === 'soft' ? 'soft' : 'hard',
            antialias: brushProps.antiAlias ?? 'medium',
            eraserOpacity: brushProps.opacity,
            eraserSizePressure: brushProps.dynamics?.size ? Boolean(brushProps.dynamics.size.pressure) : brushProps.minSize < brushProps.size,
            eraserOpacityPressure: Boolean(brushProps.dynamics?.opacity?.pressure),
            eraserMinSizeRatio: brushProps.dynamics?.size?.min ?? (brushProps.size > 0 ? brushProps.minSize / brushProps.size : 0.25),
            brushSize: brushProps.size,
          };
          break;
        }
        return;
    }
    const saved = subToolStore.getSubToolParams(id);
    if (Object.entries(params).some(([key, value]) => !Object.is(value, saved[key] ?? null))) {
      subToolStore.updateSubToolParams(id, params);
    }
  }, [subToolState.activeSubToolId, appliedSubToolId, currentTool, bucketMode, bucketReference, bucketRefLayerId, bucketTolerance, bucketExpand,
    referenceLayerId, gapClosingRadius, expandRadius, brushProps.antiAlias, brushProps.eraserMode, brushProps.opacity, brushProps.minSize, brushProps.dynamics, lassoOutlineEnabled, lassoFillErase, brushProps.size]);

  useEffect(() => {
    const id = subToolState.activeSubToolId;
    if (id !== appliedSubToolId || id !== subToolStore.getState().activeSubToolId || currentTool !== id || findSubTool(id)?.categoryId !== 'select') return;
    const params: SubToolParams = { selectionMode, selectionAntialias, selectionFeather };
    if (id === 'magic_wand' || id === 'lasso') Object.assign(params, { wandTolerance, wandContiguous });
    if (id === 'select_brush' || id === 'select_eraser') params.brushSize = brushProps.size;
    const saved = subToolStore.getSubToolParams(id);
    if (Object.entries(params).some(([key, value]) => !Object.is(value, saved[key]))) {
      subToolStore.updateSubToolParams(id, params);
    }
  }, [subToolState.activeSubToolId, appliedSubToolId, currentTool, selectionMode, selectionAntialias, selectionFeather,
    wandTolerance, wandContiguous, brushProps.size]);

  useEffect(() => {
    const id = subToolState.activeSubToolId;
    if (id !== appliedSubToolId || id !== subToolStore.getState().activeSubToolId || currentTool !== id) return;
    const brushSize = brushProps.size;
    let params: SubToolParams;
    switch (id) {
      case 'vector_pen':
      case 'vector_reshape': params = { brushSize }; break;
      case 'vector_bezier': params = { brushSize, bezierMode }; break;
      case 'vector_width': params = { brushSize, vectorWidthMode }; break;
      case 'vector_eraser': params = { brushSize, vectorEraserMode }; break;
      case 'smudge': params = { brushSize, brushStrength: brushProps.flow, smudgeMode }; break;
      case 'blur': params = { brushSize, brushStrength: brushProps.flow }; break;
      case 'liquify':
        params = { brushSize: liquifyRadius, liquifyMode, liquifyStrength, liquifyHardness, liquifyRefAreaOnly };
        break;
      case 'shape': params = { shapeSubtype, shapeFillMode, shapeLineWidth, shapeCornerRadius }; break;
      case 'gradient': params = { gradientType }; break;
      default: return;
    }
    const saved = subToolStore.getSubToolParams(id);
    if (Object.entries(params).some(([key, value]) => !Object.is(value, saved[key]))) {
      subToolStore.updateSubToolParams(id, params);
    }
  }, [subToolState.activeSubToolId, appliedSubToolId, currentTool, brushProps.size, bezierMode, vectorWidthMode, vectorEraserMode,
    brushProps.flow, smudgeMode, liquifyRadius, liquifyMode, liquifyStrength, liquifyHardness, liquifyRefAreaOnly,
    shapeSubtype, shapeFillMode, shapeLineWidth, shapeCornerRadius, gradientType]);

  const handleUploadCustomBrush = async (file: File) => {
    const renderer = brushRendererRef.current;
    if (!renderer) return;
    // A data URL (not a blob: URL) so the tip is remembered with the brush after a reload
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    await renderer.setCustomBrushImage(dataUrl);
    if (brushRendererRef.current === renderer) setBrushProps((prev) => ({ ...prev, customBrushUrl: dataUrl }));
  };
  // Remember the active brush tool's settings as they change
  useEffect(() => {
    if (isBrushTool(currentTool)) saveBrushTool(currentTool, brushProps);
  }, [brushProps, currentTool]);
  const resetBrushTool = () => {
    if (!isBrushTool(currentTool)) return;
    applyBrushProps({ ...brushProps, ...BRUSH_TOOL_DEFAULTS[currentTool], color: brushProps.color } as BrushProperties);
  };

  const handleClearCustomBrush = () => {
    if (brushRendererRef.current) {
      brushRendererRef.current.clearCustomBrush();
      setBrushProps(brushRendererRef.current.getProperties());
    }
  };

  const handleApplyPreset = (preset: AtelierBrushPreset) => {
    const tool = preset.properties.isEraser ? 'eraser' : preset.properties.brushType === 'pencil' ? 'pencil' : 'brush';
    const presetTips = Array.isArray(preset.tipUrls) ? preset.tipUrls : preset.properties.tipUrls;
    const tipUrls = Array.isArray(presetTips)
      ? presetTips.filter((url) => typeof url === 'string' && url.trim().length > 0)
      : [];
    handleSelectTool(tool, {
      ...BRUSH_TOOL_DEFAULTS[tool],
      ...preset.properties,
      spacing: preset.properties.spacing ?? MIN_BRUSH_SPACING,
      color: brushProps.color,
      secondaryColor: brushProps.secondaryColor,
      brushType: (preset.properties.brushType as BrushProperties['brushType']) || 'brush',
      pressureCurve: (preset.properties.pressureCurve as BrushProperties['pressureCurve']) || 'linear',
      paintAmount: preset.properties.paintAmount ?? 0.8,
      customBrushUrl: preset.tipDataUrl || null,
      customTextureUrl: preset.textureDataUrl ?? preset.properties.customTextureUrl ?? null,
      dualTipUrl: preset.dualTipDataUrl ?? preset.properties.dualTipUrl ?? null,
      tipUrls,
      colorDynamics: preset.properties.colorDynamics ? { ...preset.properties.colorDynamics } : undefined,
    });
    setSelectedBrushId(preset.id);
  };

  // Screentone Permanent Baking
  const handleBakeScreentone = (
    layerId: string,
    params: { density: number; angleRad: number; dotScale: number }
  ) => {
    if (rejectAdjustmentPixels(layersRef.current.find((layer) => layer.id === layerId))) return;
    if (!layerManagerRef.current || !webglFilterEngineRef.current || !activeLayer || !tileEngineRef.current) return;
    const item = layerManagerRef.current.getLayerItem(layerId);
    if (!item) return;

    const lm = layerManagerRef.current;
    if (!lm.allowFullCanvasTextures) {
      void applyFilterToLayer(layerId, {
        id: 'halftone',
        values: { density: params.density, angle: params.angleRad * 180 / Math.PI, dotSize: params.dotScale },
      });
      return;
    }
    const occupied = lm.occupiedTiles(layerId) ?? tileEngineRef.current.getAllTileCoords();
    const beforePromise = tilesAsync(lm, layerId, occupied);

    const result = webglFilterEngineRef.current.applyHalftone(
      item.renderTexture,
      params.density,
      params.angleRad,
      params.dotScale,
      selectionEngineRef.current?.getMaskArray()
    );
    lm.syncPingPong(layerId);

    commitInOrder(beforePromise, (beforeTiles) => {
      const opId = `op_screentone_bake_${Date.now()}`;
      scopedUndoRef.current.push({
        opId,
        userId: userRef.current?.id || user?.id || 'guest',
        layerId,
        opType: 'FILTER',
        beforeTiles,
        afterTiles: result.dirtyTiles,
        timestamp: Date.now(),
        desc: '烘焙漫畫網點 (Bake Screentone)',
      });
      updateUndoRedoState();
      commitTilePatch(layerId, result.dirtyTiles, false, '漫畫網點烘焙', true, beforeTiles);
    });
  };

  // Comic Panels & Speech Balloons Stamping onto Layer
  const handleBakeComicToLayer = (comicCanvas: HTMLCanvasElement) => {
    if (rejectAdjustmentPixels(activeLayerRef.current)) return false;
    if (!activeLayer || !canEditPixels(activeLayer) || !layerManagerRef.current || !tileEngineRef.current || !pixiAppRef.current) {
      setPermissionWarning('請選取可編輯的圖層，再套用分鏡或對話氣泡。');
      setTimeout(() => setPermissionWarning(null), 3000);
      return false;
    }
    const item = layerManagerRef.current.getLayerItem(activeLayer.id);
    if (!item) return false;

    const lm = layerManagerRef.current;
    const targetLayerId = activeLayer.id;
    const dirtyCoords = tileEngineRef.current.getDirtyTilesForBounds(0, 0, comicCanvas.width, comicCanvas.height);
    const diff = diffTilesAsync(lm, targetLayerId, dirtyCoords, () => {
      lm.stampCanvasOnLayer(targetLayerId, comicCanvas, 0, 0);
      requestRenderRef.current();
    });
    lm.syncPingPong(targetLayerId);

    commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      if (afterTiles.length > 0) {
        const opId = `op_comic_${Date.now()}`;
        scopedUndoRef.current.push({
          opId,
          userId: userRef.current?.id || user?.id || 'guest',
          layerId: targetLayerId,
          opType: 'STROKE',
          beforeTiles,
          afterTiles,
          timestamp: Date.now(),
          desc: '漫畫分格 / 對話氣泡落實',
        });
        updateUndoRedoState();
      }
      commitTilePatch(targetLayerId, afterTiles, false, '漫畫分格 / 對話氣泡', true, beforeTiles);
    });
    handleSelectTool('brush');
    setPermissionWarning('✅ 漫畫分格與對話氣泡已成功落實至圖層！');
    setTimeout(() => setPermissionWarning(null), 2500);
    return true;
  };

  const clearFilterPreview = () => {
    filterSourceRef.current = null;
    filterSplitViewRef.current?.detach();
    const preview = filterPreviewRef.current;
    if (!preview) return;
    filterPreviewRef.current = null;
    if (preview.kind === 'overlay' && preview.before) preview.before.destroy(true);
    if (layerManagerRef.current?.isContextLost()) return;
    if (preview.kind === 'layer') {
      if (!preview.item.sprite.destroyed) preview.item.sprite.texture = preview.item.renderTexture;
    } else {
      layerManagerRef.current?.setFilterOverlay(null);
    }
    preview.texture.destroy(true);
    requestRenderRef.current();
  };

  /**
   * Shows / moves / removes the before | after split on the current preview: the preview sprite is
   * masked to the right of the line and the untouched pixels shown left of it.
   */
  const syncFilterSplit = () => {
    const lm = layerManagerRef.current;
    const preview = filterPreviewRef.current;
    const split = filterSplit.get();
    const view = (filterSplitViewRef.current ??= new FilterSplitView());
    if (!lm || lm.isContextLost() || !preview || !split.enabled) {
      if (view.attached) {
        view.detach();
        requestRenderRef.current();
      }
      return;
    }
    const after = preview.kind === 'layer' ? preview.item.sprite : lm.getFilterOverlaySprite();
    if (!after || after.destroyed) {
      view.detach();
      return;
    }
    let before: RenderTexture | null = null;
    if (preview.kind === 'layer') {
      before = preview.item.renderTexture;
    } else if (preview.beforePixels) {
      const { width: w, height: h } = preview.texture;
      if (!preview.before || preview.before.destroyed || preview.before.width !== w || preview.before.height !== h) {
        preview.before?.destroy(true);
        preview.before = RenderTexture.create({ width: w, height: h, resolution: 1 });
        tileEngineRef.current?.writeRegion(preview.before, 0, 0, w, h, preview.beforePixels);
      }
      before = preview.before;
    }
    if (!canvas) return;
    view.attach(after, before, split.ratio, canvas.width, canvas.height);
    requestRenderRef.current();
  };

  const cancelFilterWork = () => {
    filterRequestRef.current++;
    filterWorkerRef.current?.cancel();
    pluginFilterWorkerRef.current?.cancel();
  };

  /**
   * Turns the filter window's light sweep on (after a short wait, so a quick preview never flashes
   * it; already on, it stays on into the next preview) or off.
   */
  const showFilterRefining = (on: boolean) => {
    if (filterRefineTimerRef.current) clearTimeout(filterRefineTimerRef.current);
    filterRefineTimerRef.current = null;
    if (!on) {
      setFilterRefining(false);
      return;
    }
    filterRefineTimerRef.current = setTimeout(() => {
      filterRefineTimerRef.current = null;
      setFilterRefining(true);
    }, FILTER_REFINING_DELAY_MS);
  };

  const forgetFilterHistogram = () => {
    filterHistogramRef.current = null;
    setFilterHistogram(null);
    setFilterHistogramSample(null);
  };

  const closeFilters = () => {
    cancelFilterWork();
    showFilterRefining(false);
    setFilterBusy(false);
    clearFilterPreview();
    filterPoint.clear();
    forgetFilterHistogram();
    setFilterMenuOpen(false);
    setIsColorCurvesOpen(false);
    setIsGradientMapOpen(false);
  };

  const chooseFilter = (id: string | null, applyToNewLayer = filterApplyNewLayerRef.current) => {
    if (id && rejectAdjustmentPixels(activeLayerRef.current)) return;
    const def = getFilter(id);
    if (def?.tool) {
      // Liquify and mesh warp are tools of their own: the menu only opens them
      closeFilters();
      if (def.tool === 'liquify') shortcutActionsRef.current.selectTool('liquify');
      else shortcutActionsRef.current.transform('mesh');
      return;
    }
    const layer = activeLayerRef.current;
    if (def && !applyToNewLayer && !filterFitsLayer(def, layer?.layerType)) {
      setPermissionWarning(t.filters.lineartNotOnMask);
      setTimeout(() => setPermissionWarning(null), 3000);
      return;
    }
    cancelFilterWork();
    showFilterRefining(false);
    setFilterBusy(false);
    clearFilterPreview();
    forgetFilterHistogram();
    if (filterPointParam(def)) startFilterPoint(applyToNewLayer ? null : (layer?.id ?? null));
    else filterPoint.clear();
    setLayerFilterId(def && !def.dialog ? def.id : null);
    setFilterMenuOpen(!def?.dialog);
    setIsColorCurvesOpen(def?.dialog === 'curves');
    setIsGradientMapOpen(def?.dialog === 'gradient');
  };

  /** Text and vector layers are redrawn from their text or strokes, which would wipe a filter out */
  const isRedrawnLayer = (layer: LayerModel | null | undefined) => layer?.layerType === 'text' || layer?.layerType === 'vector';

  const getFilterLayer = () => {
    const layer = activeLayerRef.current;
    if (!layer || isRedrawnLayer(layer) || !canEditPixels(layer) || !canvas || !isEngineReady || transformLayerIdRef.current) return null;
    return layerManagerRef.current?.getLayerItem(layer.id) ?? null;
  };

  /**
   * A filter's centre starts on the selection's middle, else on the middle of what the layer has
   * painted (read in the background; the canvas middle until it arrives, unless moved by then).
   */
  const startFilterPoint = (layerId: string | null) => {
    if (!canvas) return;
    const { width, height } = canvas;
    const sel = selectionEngineRef.current;
    const picked = sel?.hasSelection() ? (sel.getMaskData()?.bounds ?? sel.getSelection()?.bounds) : null;
    const frame = picked ? selectionFrame(picked) : null;
    const middle = (rect: { x: number; y: number; w: number; h: number }) => ({ x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) });
    const session = filterPoint.start(middle(frame ?? { x: 0, y: 0, w: width, h: height }), { width, height });
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (frame || !layerId || !lm || !te) return;
    readContent(lm, layerId, width, height, te.tileSize)
      .then((content) => { if (content) filterPoint.rehome(session, middle(content.rect)); })
      .catch(() => { /* the canvas middle stays */ });
  };

  const canCreateFilterLayer = Boolean(onCreateLayer && !isGuest && !isCanvasViewer && canvas && isEngineReady && !transformLayerIdRef.current);
  const filterCanvasSizeKey = canvas ? `${canvas.id}:${canvas.width}x${canvas.height}` : '';
  const filterMemoryPlan = useMemo(
    () => {
      if (!canvas) return assessFilterCompositeMemory(0, 0, false);
      const lm = layerManagerRef.current;
      const size = lm && !lm.allowFullCanvasTextures
        ? computeSafeTextureScale(canvas.width, canvas.height, Math.min(lm.maxTextureSize, 1536))
        : canvas;
      return assessFilterCompositeMemory(size.width, size.height, coarsePointer());
    },
    [canvas?.width, canvas?.height, isEngineReady],
  );

  const openFilterUI = (id: string | undefined, applyToNewLayer: boolean) => {
    closeAdjustmentDialog();
    if (id) chooseFilter(id, applyToNewLayer);
    else if (!filterMenuOpen) {
      setLayerFilterId(null);
      setFilterMenuOpen(true);
    }
  };

  const canUseFilterTool = (tool: 'liquify' | 'mesh') => {
    const layer = activeLayerRef.current;
    if (!layer || isGuest || isCanvasViewer || !isEngineReady || transformLayerIdRef.current) return false;
    if (tool === 'mesh' && layer.layerType === 'group') {
      return collectGroupTransformLayers(layersRef.current, layer.id, canEditPixels).length > 0;
    }
    return canEditPixels(layer) && (tool === 'mesh' || !isRedrawnLayer(layer));
  };

  const openFilterRef = useRef<(id?: string) => void>(() => {});
  openFilterRef.current = (id) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || rejectAdjustmentPixels(activeLayerRef.current)) return;
    const def = getFilter(id);
    if (id && !def) return;
    if (def?.tool) {
      if (canUseFilterTool(def.tool)) openFilterUI(id, false);
      return;
    }
    const current = getFilterLayer();
    if (current && (!def || filterFitsLayer(def, current.model.layerType))) {
      setFilterApplyNewLayer(false);
      openFilterUI(id, false);
      return;
    }
    if (canCreateFilterLayer) {
      if (filterMemoryPlan.tier === 'block') {
        setPermissionWarning(t.filters.newLayerBlocked);
        setTimeout(() => setPermissionWarning(null), 3500);
        return;
      }
      if (filterMemoryPlan.tier === 'confirm' && filterMemoryConfirmedRef.current !== filterCanvasSizeKey) {
        setFilterMemoryConfirm({ openFilter: { id } });
        return;
      }
      setFilterApplyNewLayer(true);
      openFilterUI(id, true);
      return;
    }
    setPermissionWarning(isRedrawnLayer(activeLayerRef.current) ? t.filters.needRaster : t.filters.needEditableLayer);
    setTimeout(() => setPermissionWarning(null), 3000);
  };
  function openFilterFromShortcut(id: 'curves' | 'gradient') { openFilterRef.current(id); }

  const handleToggleFilterNewLayer = (next: boolean) => {
    if (!next) {
      clearFilterPreview();
      forgetFilterHistogram();
      setFilterApplyNewLayer(false);
      return;
    }
    if (!canCreateFilterLayer || filterMemoryPlan.tier === 'block') {
      setPermissionWarning(t.filters.newLayerBlocked);
      setTimeout(() => setPermissionWarning(null), 3500);
      return;
    }
    if (filterMemoryPlan.tier === 'confirm' && filterMemoryConfirmedRef.current !== filterCanvasSizeKey) {
      setFilterMemoryConfirm({});
      return;
    }
    clearFilterPreview();
    forgetFilterHistogram();
    setFilterApplyNewLayer(true);
  };

  const handleToggleFilterIncludeBg = (next: boolean) => {
    clearFilterPreview();
    forgetFilterHistogram();
    setFilterIncludeBg(next);
  };

  const filterTargetOptions: FilterTargetOptions = {
    applyToNewLayer: filterApplyNewLayer,
    canApplyCurrent: Boolean(getFilterLayer()),
    canCreateNewLayer: canCreateFilterLayer,
    includeBackground: filterIncludeBg,
    memoryPlan: filterMemoryPlan,
    onToggleNewLayer: handleToggleFilterNewLayer,
    onToggleBackground: handleToggleFilterIncludeBg,
  };

  const preserveFilteredAlpha = (source: Uint8Array, pixels: Uint8Array, mask: Uint8Array | null | undefined) => {
    // Composite the selected part at the original alpha. The worker returns premultiplied RGBA.
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const alpha = source[i + 3];
      const filteredAlpha = pixels[i + 3];
      const coverage = filteredAlpha ? (mask ? mask[p] / 255 : 1) : 0;
      for (let c = 0; c < 3; c++) {
        const filtered = filteredAlpha ? pixels[i + c] * alpha / filteredAlpha : 0;
        pixels[i + c] = Math.round(source[i + c] * (1 - coverage) + filtered * coverage);
      }
      pixels[i + 3] = alpha;
    }
  };

  const computeLayerFilter = async (
    filter: FilterJob, source: Uint8Array, width: number, height: number, mask: Uint8Array | null | undefined,
    options: { draft: number; previewOnly: boolean; histogram: boolean },
  ) => {
    const def = getFilter(filter.id);
    const values = { ...filter.values, currentColor: brushPropsRef.current?.color ?? brushProps.color };
    if (def?.source === 'plugin') {
      const client = pluginFilterWorkerRef.current ??= new PluginFilterWorkerClient();
      const result = await client.run(def, new Uint8Array(source), width, height, values, mask, {
        draft: options.draft, previewOnly: options.previewOnly, isTouch: coarsePointer(),
      });
      return result ? { output: result.output, histogram: undefined } : null;
    }
    const client = filterWorkerRef.current ??= new FilterWorkerClient();
    return client.run(filter.id, new Uint8Array(source), width, height, values, mask, options);
  };

  const computeLargeFilterPatch = async (
    lm: LayerManager, filter: FilterJob, layerId: string | null, includeBg: boolean, current: () => boolean,
    mask: Uint8Array | null | undefined, alphaLocked: boolean,
  ) => {
    if (!canvas) return null;
    const { width, height } = canvas;
    const bounds = selectionEngineRef.current?.getSelection()?.bounds;
    const options = { draft: 0, previewOnly: false, histogram: false };
    const local = filterUsesLocalPixels(filter.id);
    const sample = local ? null : await lm.readFilterThumbnailPixels(layerId, includeBg, lm.deviceProfile.isConstrained ? 1536 : 2048);
    if (!current() || (!local && !sample)) return null;
    const overview = sample && await computeLayerFilter(
      scaleFilterJob(filter, width, height, sample.width / width, sample.height / height),
      sample.pixels, sample.width, sample.height, null, options,
    );
    if (!current() || (sample && !overview)) return null;
    return buildTiledFilterPatch({
      filter, width, height, newLayer: layerId === null, current, bounds,
      budget: (lm.deviceProfile.isConstrained ? 96 : 384) * 1048576,
      read: async (rect) => (layerId ? await lm.readAsync(layerId, [rect]) : await lm.readCompositeRegionsAsync([rect], includeBg))[0],
      compute: async (source, rect) => {
        const localMask = readFilterMask(mask, width, rect);
        if (sample && overview) {
          const output = new Uint8Array(source.length);
          for (let y = 0; y < rect.h; y++) {
            const sy = Math.floor((rect.y + y) * sample.height / height);
            for (let x = 0; x < rect.w; x++) {
              const sx = Math.floor((rect.x + x) * sample.width / width);
              const from = (sy * sample.width + sx) * 4;
              const to = (y * rect.w + x) * 4;
              const coverage = alphaLocked ? 1 : (localMask?.[to / 4] ?? 255) / 255;
              for (let c = 0; c < 4; c++) output[to + c] = Math.round(source[to + c] * (1 - coverage) + overview.output[from + c] * coverage);
            }
          }
          if (alphaLocked) preserveFilteredAlpha(source, output, localMask);
          return output;
        }
        const result = await computeLayerFilter(filter, source, rect.w, rect.h, alphaLocked ? undefined : localMask, options);
        if (!result) return null;
        if (alphaLocked) preserveFilteredAlpha(source, result.output, localMask);
        return result.output;
      },
    });
  };

  const applyFilterToLayer = async (
    layerId: string, filter: FilterJob, isCurrent = () => true,
  ): Promise<'ok' | 'unchanged' | AutoActionErrorCode> => {
    const layer = layersRef.current.find((entry) => entry.id === layerId);
    if (!layer) return 'no_layer';
    if (rejectAdjustmentPixels(layer) || isRedrawnLayer(layer) || !canEditPixels(layer)) return 'not_editable';
    const def = getFilter(filter.id);
    if (!def) return 'filter_unavailable';
    const lm = layerManagerRef.current;
    const engine = tileEngineRef.current;
    const item = lm?.getLayerItem(layerId);
    if (!lm || !engine || !item || !canvas || !isEngineReady || transformLayerIdRef.current) return 'not_editable';
    const { width, height } = canvas;
    const engineSelection = selectionEngineRef.current;
    const mask = engineSelection?.getMaskArray();
    const isStale = () => !isCurrent() || layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item ||
      engineSelection !== selectionEngineRef.current || mask !== engineSelection?.getMaskArray();
    if (!lm.allowFullCanvasTextures) {
      const version = item.version;
      const current = () => !isStale() && item.version === version && canEditPixels(item.model) &&
        Boolean(item.model.alphaLocked) === Boolean(layer.alphaLocked);
      const patch = await computeLargeFilterPatch(lm, filter, layerId, false, current, mask, Boolean(layer.alphaLocked));
      if (!patch || !current()) return 'filter_failed';
      if (!patch.afterTiles.length) return 'unchanged';
      const label = filterLabel(def, t, language);
      lm.applyTiles(layerId, patch.afterTiles);
      scopedUndoRef.current.push({
        opId: `op_filter_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        userId: userRef.current?.id || user?.id || 'guest',
        layerId, opType: 'FILTER', ...patch, timestamp: Date.now(), desc: label,
      });
      updateUndoRedoState();
      commitTilePatch(layerId, patch.afterTiles, false, label);
      requestRenderRef.current();
      return 'ok';
    }
    const rect = [{ x: 0, y: 0, w: width, h: height }];
    const [source] = await lm.readAsync(layerId, rect);
    if (isStale()) return 'filter_failed';
    const result = await computeLayerFilter(filter, source, width, height, layer.alphaLocked ? undefined : mask, {
      draft: 0, previewOnly: false, histogram: false,
    });
    if (!result || isStale()) return 'filter_failed';

    const pixels = result.output;
    if (layer.alphaLocked) preserveFilteredAlpha(source, pixels, mask);
    const version = item.version;
    const [latest] = await lm.readAsync(layerId, rect);
    if (latest.some((value, index) => value !== source[index])) {
      warn(t.filters.layerChanged, 3500);
      return 'filter_failed';
    }
    if (isStale()) return 'filter_failed';
    const bounds = engineSelection?.getSelection()?.bounds;
    const coords = bounds && engineSelection?.hasSelection()
      ? engine.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX + 1, bounds.maxY + 1)
      : engine.getAllTileCoords();
    if (!coords.length || !source.some((value, index) => value !== pixels[index])) return 'unchanged';
    const [beforeTiles, afterTiles] = await Promise.all([
      compressTiles(engine.extractMultipleTilesFromBuffer(source, coords, 'raw')),
      compressTiles(engine.extractMultipleTilesFromBuffer(pixels, coords, 'raw')),
    ]);
    if (isStale()) return 'filter_failed';
    const live = layersRef.current.find((entry) => entry.id === layerId);
    if (!live || !canEditPixels(live) || isRedrawnLayer(live) || live.alphaLocked !== layer.alphaLocked) return 'not_editable';
    if (item.version !== version) {
      warn(t.filters.layerChanged, 3500);
      return 'filter_failed';
    }

    const label = filterLabel(def, t, language);
    lm.writeRegion(layerId, 0, 0, width, height, pixels);
    scopedUndoRef.current.push({
      opId: `op_filter_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId, opType: 'FILTER', beforeTiles, afterTiles, timestamp: Date.now(), desc: label,
    });
    updateUndoRedoState();
    commitTilePatch(layerId, afterTiles, false, label);
    return 'ok';
  };

  const computeLayerFilterDialog = async (filter: FilterJob | null, previewOnly: boolean): Promise<boolean> => {
    if (autoActionBusyRef.current) return false;
    cancelFilterWork();
    if (!filter) { clearFilterPreview(); showFilterRefining(false); return true; }
    if (activeLayerRef.current?.layerType === 'adjustment') {
      if (!previewOnly) rejectAdjustmentPixels(activeLayerRef.current);
      return false;
    }
    const request = filterRequestRef.current;
    const toNewLayer = filterApplyNewLayerRef.current;
    const includeBg = filterIncludeBgRef.current;
    const item = toNewLayer ? null : getFilterLayer();
    const engine = tileEngineRef.current;
    if ((!toNewLayer && !item) || !engine || !canvas) return false;
    if (toNewLayer && (!onCreateLayer || isGuest || isCanvasViewer || !isEngineReady || transformLayerIdRef.current)) return false;
    const { width, height } = canvas;
    const memoryPlan = toNewLayer && layerManagerRef.current?.allowFullCanvasTextures
      ? assessFilterCompositeMemory(width, height, coarsePointer()) : null;
    if (toNewLayer && memoryPlan?.tier === 'block') return false;
    if (!previewOnly) {
      setFilterBusy(true);
      showFilterRefining(false);
    } else {
      showFilterRefining(true);
    }

    try {
      const lm = layerManagerRef.current;
      if (!lm) return false;
      if (!previewOnly && item) {
        clearFilterPreview();
        const result = await applyFilterToLayer(item.model.id, filter, () =>
          request === filterRequestRef.current && !filterApplyNewLayerRef.current && getFilterLayer() === item);
        if (result === 'ok' || result === 'unchanged') {
          const values = { ...filter.values };
          delete values.currentColor;
          autoActionRecorder.record({ kind: 'filter.apply', params: { filterId: filter.id, values } });
        }
        return result === 'ok' || result === 'unchanged';
      }
      const mask = selectionEngineRef.current?.getMaskArray();
      if (!lm.allowFullCanvasTextures) {
        const compVersion = lm.getVisibleCompositeVersion();
        const layerVersion = item?.version;
        const current = () => request === filterRequestRef.current && layerManagerRef.current === lm &&
          filterApplyNewLayerRef.current === toNewLayer && mask === selectionEngineRef.current?.getMaskArray() &&
          (toNewLayer ? filterIncludeBgRef.current === includeBg && lm.getVisibleCompositeVersion() === compVersion :
            getFilterLayer() === item && item?.version === layerVersion);
        const def = getFilter(filter.id);
        if (!def) return false;
        if (previewOnly) {
          const sample = await lm.readFilterThumbnailPixels(item?.model.id ?? null, includeBg, lm.deviceProfile.isConstrained ? 1280 : 2048);
          if (!sample || !current()) return false;
          const sx = sample.width / width;
          const sy = sample.height / height;
          const localMask = readFilterMask(mask, width, { x: 0, y: 0, w: sample.width, h: sample.height }, sx, sy);
          const result = await computeLayerFilter(scaleFilterJob(filter, width, height, sx, sy), sample.pixels, sample.width, sample.height,
            item?.model.alphaLocked ? undefined : localMask, { draft: 0, previewOnly: true, histogram: Boolean(def.histogram) && !filterHistogramRef.current });
          if (!result || !current()) return false;
          if (result.histogram) {
            filterHistogramRef.current = result.histogram;
            setFilterHistogram(result.histogram);
            setFilterHistogramSample(sampleHistogramSource(sample.pixels, sample.width, sample.height, item?.model.alphaLocked ? undefined : localMask));
          }
          if (item?.model.alphaLocked) preserveFilteredAlpha(sample.pixels, result.output, localMask);
          const existing = filterPreviewRef.current;
          const texture = existing?.kind === 'overlay' && existing.texture.width === sample.width && existing.texture.height === sample.height
            ? existing.texture : RenderTexture.create({ width: sample.width, height: sample.height, resolution: 1 });
          if (texture !== existing?.texture) clearFilterPreview();
          const previous = filterPreviewRef.current?.kind === 'overlay' ? filterPreviewRef.current : null;
          // The untouched thumbnail is kept for the before | after split (its texture is made on demand)
          filterPreviewRef.current = { kind: 'overlay', texture, beforePixels: item ? sample.pixels : undefined, before: previous?.before };
          if (previous?.before && previous.beforePixels !== sample.pixels) {
            previous.before.destroy(true);
            filterPreviewRef.current.before = undefined;
          }
          engine.writeRegion(texture, 0, 0, sample.width, sample.height, result.output);
          const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
          lm.setFilterOverlay(texture, placement.overlayZIndex, item?.model.id);
          syncFilterSplit();
          requestRenderRef.current();
          return true;
        }
        clearFilterPreview();
        const patch = await computeLargeFilterPatch(lm, filter, null, includeBg, current, mask, false);
        if (!patch || !current()) return false;
        const label = filterLabel(def, t, language);
        const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
        const baseName = activeLayerRef.current?.name;
        const created = await onCreateLayer!(baseName ? `${baseName} · ${label}` : label, 'normal', 'raster', placement.afterLayerId, placement.parentId);
        if (!created || !(await waitForLayerItem(created.id)) || layerManagerRef.current !== lm) return false;
        lm.applyTiles(created.id, patch.afterTiles);
        recordLayerCreation(created, patch.afterTiles, { desc: `${label} (${t.filters.newLayerBadge})` });
        if (patch.afterTiles.length) commitTilePatch(created.id, patch.afterTiles, false, label);
        return true;
      }
      const cached = filterSourceRef.current;
      let sourceVersion: number | null = item ? item.version : null;
      let compVersion = '';
      let source: Uint8Array;
      if (toNewLayer) {
        compVersion = lm.getVisibleCompositeVersion();
        source = previewOnly && cached?.kind === 'composite' && cached.version === compVersion &&
          cached.includeBg === includeBg && cached.width === width && cached.height === height
          ? cached.pixels
          : await lm.readVisibleCompositeAsync(includeBg, Boolean(memoryPlan?.releaseCompositeAfterRead));
      } else {
        // Read without stalling the page (and without making a sparse layer one big texture). A preview
        // reuses the last preview's read while the layer's version shows nothing has changed it.
        source = previewOnly && cached?.kind === 'layer' && cached.item === item && cached.version === item!.version &&
          cached.width === width && cached.height === height
          ? cached.pixels
          : (await lm.readAsync(item!.model.id, [{ x: 0, y: 0, w: width, h: height }]))[0];
      }
      if (request !== filterRequestRef.current) return false;
      const def = getFilter(filter.id);
      const alphaLocked = item?.model.alphaLocked ?? false;
      const isPluginFilter = def?.source === 'plugin';
      let wantHistogram = !isPluginFilter && previewOnly && Boolean(def?.histogram) && !filterHistogramRef.current;
      const stale = () => request !== filterRequestRef.current || tileEngineRef.current !== engine ||
        filterApplyNewLayerRef.current !== toNewLayer ||
        (toNewLayer ? filterIncludeBgRef.current !== includeBg : (activeLayerRef.current?.id !== item!.model.id || getFilterLayer() !== item));
      const compute = async (draft: number) => {
        const result = await computeLayerFilter(filter, source, width, height, alphaLocked ? undefined : mask, {
          histogram: wantHistogram, draft, previewOnly,
        });
        if (result?.histogram && request === filterRequestRef.current) {
          wantHistogram = false;
          filterHistogramRef.current = result.histogram;
          setFilterHistogram(result.histogram);
          setFilterHistogramSample(sampleHistogramSource(source, width, height, alphaLocked ? undefined : mask));
        }
        if (result && alphaLocked) preserveFilteredAlpha(source, result.output, mask);
        return result?.output ?? null;
      };
      const showPreview = (filtered: Uint8Array) => {
        if (toNewLayer) {
          if (filterPreviewRef.current?.kind !== 'overlay') clearFilterPreview();
          const texture = filterPreviewRef.current?.texture ?? RenderTexture.create({ width, height, resolution: 1 });
          filterPreviewRef.current = { kind: 'overlay', texture };
          engine.writeRegion(texture, 0, 0, width, height, filtered);
          const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
          lm.setFilterOverlay(texture, placement.overlayZIndex);
          syncFilterSplit();
          filterSourceRef.current = { kind: 'composite', version: compVersion, includeBg, width, height, pixels: source };
          requestRenderRef.current();
          return;
        }
        if (filterPreviewRef.current?.kind !== 'layer' || filterPreviewRef.current.item !== item) clearFilterPreview();
        const texture = filterPreviewRef.current?.texture ?? RenderTexture.create({ width, height, resolution: 1 });
        filterPreviewRef.current = { kind: 'layer', item: item!, texture };
        engine.writeRegion(texture, 0, 0, width, height, filtered);
        // Unchanged since the read: the read stays good for the next preview (taking the texture
        // below counts as a possible change, so the version after it is the one kept)
        const unchanged = sourceVersion !== null && item!.version === sourceVersion;
        void item!.renderTexture; // resident while previewing: its one sprite shows the preview texture
        item!.sprite.texture = texture;
        syncFilterSplit();
        // Once something else changed the layer, the read is never kept again
        sourceVersion = unchanged ? item!.version : null;
        filterSourceRef.current = unchanged ? { kind: 'layer', item: item!, version: item!.version, width, height, pixels: source } : null;
        requestRenderRef.current();
      };

      // A slow filter on a big layer: a draft from a shrunk copy first, then (unless the settings
      // change again meanwhile) the full preview, which also is what Apply computes
      let draft = previewOnly ? filterDraftFactor(def, width, height, coarsePointer()) : 0;
      if (previewOnly && toNewLayer && memoryPlan?.forceDraft && !draft && def?.draft) {
        draft = Math.max(2, Math.ceil(Math.sqrt((width * height) / 1_500_000)));
      }
      if (draft) {
        const quick = await compute(draft);
        if (!quick || stale()) return false;
        showPreview(quick);
        await new Promise((resolve) => setTimeout(resolve, FILTER_DRAFT_SETTLE_MS));
        if (stale()) return false;
      }
      const pixels = await compute(0);
      if (!pixels || stale()) return false;
      if (previewOnly) {
        showPreview(pixels);
        return true;
      }

      clearFilterPreview();
      if (mask !== selectionEngineRef.current?.getMaskArray()) return false;
      const bounds = selectionEngineRef.current?.getSelection()?.bounds;
      const coords = bounds && selectionEngineRef.current?.hasSelection()
        ? engine.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX + 1, bounds.maxY + 1)
        : engine.getAllTileCoords();
      const label = def ? filterLabel(def, t, language) : filter.id;

      const nonEmptyCoords = filterNonEmptyTileCoords(pixels, width, height, engine.tileSize, coords);
      const afterTiles = nonEmptyCoords.length
        ? await compressTiles(engine.extractMultipleTilesFromBuffer(pixels, nonEmptyCoords, 'raw'))
        : [];
      if (stale() || layerManagerRef.current !== lm || mask !== selectionEngineRef.current?.getMaskArray()) return false;
      const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
      const baseName = activeLayerRef.current?.name;
      const newName = baseName ? `${baseName} · ${label}` : label;
      const created = await onCreateLayer!(newName, 'normal', 'raster', placement.afterLayerId, placement.parentId);
      if (!created || !(await waitForLayerItem(created.id))) return false;
      if (nonEmptyCoords.length) lm.writeRegion(created.id, 0, 0, width, height, pixels);
      recordLayerCreation(created, afterTiles, { desc: `${label} (${t.filters.newLayerBadge})` });
      if (afterTiles.length) commitTilePatch(created.id, afterTiles, false, label);
      return true;
    } catch (error) {
      if (request !== filterRequestRef.current) return false;
      clearFilterPreview();
      console.error('[CanvasWorkspace] Layer filter failed:', error);
      setPermissionWarning(t.filters.failed);
      return false;
    } finally {
      if (request === filterRequestRef.current) {
        if (previewOnly) showFilterRefining(false);
        else setFilterBusy(false);
      }
    }
  };

  const runLayerFilter = (filter: FilterJob | null, previewOnly: boolean) => {
    const work = computeLayerFilterDialog(filter, previewOnly);
    return previewOnly ? work : trackAutoActionEdit(work);
  };

  useEffect(() => () => {
    filterWorkerRef.current?.dispose();
    pluginFilterWorkerRef.current?.dispose();
  }, []);

  const filterRunnerRef = useRef(runLayerFilter);
  filterRunnerRef.current = runLayerFilter;
  const startFilterPointRef = useRef(startFilterPoint);
  startFilterPointRef.current = startFilterPoint;
  const [filterCallbacks] = useState(() => ({
    curves: (options: ColorCurvesOptions | null) => filterRunnerRef.current(options ? { id: 'curves', values: { options } } : null, true),
    gradient: (stops: GradientStop[] | null, opacity: number) =>
      filterRunnerRef.current(stops ? { id: 'gradient', values: { stops, opacity } } : null, true),
    parameters: (values: FilterValues | null) => {
      // A preview timer that fires while the window fades out must not start a new preview
      const id = filterIdRef.current;
      if (id) filterRunnerRef.current(values ? { id, values } : null, true);
    },
    libraryPreview: (job: FilterJob | null) => {
      if (!filterMenuOpenRef.current && job) return;
      void filterRunnerRef.current(job, true);
    },
    readThumbnail: () => {
      const lm = layerManagerRef.current;
      if (!lm) return Promise.resolve(null);
      const layerId = filterApplyNewLayerRef.current ? null : (activeLayerRef.current?.id ?? null);
      return lm.readFilterThumbnailPixels(layerId, filterApplyNewLayerRef.current ? filterIncludeBgRef.current : false, 96);
    },
    startPoint: (id: string | null) => {
      if (!id) { filterPoint.clear(); return; }
      startFilterPointRef.current(filterApplyNewLayerRef.current ? null : (activeLayerRef.current?.id ?? null));
    },
  }));

  useEffect(() => {
    closeFilters();
  }, [activeLayer?.id, canvas?.id]);
  useEffect(() => {
    transform.cancelStaleTransform();
  }, [activeLayer?.id, canvas?.id, layers]);

  // Pixels other painters touched after my ops: changed bytes, plus their brush footprint (paint in
  // exactly my colour changes no bytes but is still theirs). Marked on the ops that were in my
  // history when their edit arrived, never on later ones: one mask per tile for the whole history
  // also blocked the undo of my newer ops there (an 8K gradient's undo left the gradient inside a
  // stroke the other painter had drawn minutes before).
  const foreignReadsRef = useRef(new Set<Promise<void>>());
  /** ORs one tile's mark (1 = theirs) into each op's foreign mask */
  const addForeign = (ops: ScopedUndoOp[], key: string, mark: Uint8Array) => {
    for (const op of ops) {
      const foreign = op.foreign ?? (op.foreign = new Map());
      const mask = foreign.get(key);
      if (!mask || mask.length !== mark.length) {
        foreign.set(key, mark.slice());
        continue;
      }
      for (let i = 0; i < mark.length; i++) if (mark[i]) mask[i] = 1;
    }
  };
  const markForeignFootprint = (layerId: string, payload: any) => {
    const te = tileEngineRef.current;
    const pts = (Array.isArray(payload?.allPoints) && payload.allPoints.length > 0
      ? payload.allPoints
      : payload?.samplePoints) as Array<{ x: number; y: number; pressure?: number }> | undefined;
    if (!te || !pts?.length || !payload?.size) return;
    const ink = typeof payload.color === 'string' ? hexToRgb(payload.color) : null;
    const tiles = Array.isArray(payload.tiles) ? payload.tiles as TileData[] : undefined;
    const coords = tiles ?? te.getDirtyTilesForPoints(pts, payload.size / 2 + 2);
    const tracked = coords
      .filter(Boolean)
      .map((t) => ({ t, ops: scopedUndoRef.current.opsTouchingTile(layerId, t.col, t.row) }))
      .filter((x) => x.ops.length > 0);
    if (!tracked.length) return;
    const rMax = payload.size / 2 + 1;
    for (const { t, ops } of tracked) {
      const b = getTileBounds(t.col, t.row, te.tileSize, te.canvasWidth, te.canvasHeight);
      const tile = 'data' in t ? t as TileData : undefined;
      const pixels = tile && tileToRgba({ ...tile, data: te.normalizeTileData(tile.data) });
      const mask = new Uint8Array(b.width * b.height);
      if (tiles && pixels?.length !== mask.length * 4) continue;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k];
        const z = pts[k + 1] ?? a;
        if (
          Math.max(a.x, z.x) + rMax < b.x ||
          Math.min(a.x, z.x) - rMax > b.x + b.width ||
          Math.max(a.y, z.y) + rMax < b.y ||
          Math.min(a.y, z.y) - rMax > b.y + b.height
        ) continue;
        const steps = Math.max(1, Math.ceil(Math.hypot(z.x - a.x, z.y - a.y) / 2));
        for (let s = 0; s <= steps; s++) {
          const cx = a.x + ((z.x - a.x) * s) / steps - b.x;
          const cy = a.y + ((z.y - a.y) * s) / steps - b.y;
          const r = (payload.size * Math.max(0.3, a.pressure ?? 1)) / 2 + 1;
          for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(b.height - 1, Math.ceil(cy + r)); y++) {
            for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(b.width - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
            const index = y * b.width + x;
            if (mask[index]) continue;
            if (pixels) {
              const i = index * 4;
              const alpha = pixels[i + 3];
              // Tile diffs track changed pixels. The footprint only needs to protect identical ink.
              if (payload.isEraser ? alpha !== 0 : !ink || alpha === 0 ||
                Math.abs(pixels[i] - ink.r * alpha / 255) > 1 ||
                Math.abs(pixels[i + 1] - ink.g * alpha / 255) > 1 ||
                Math.abs(pixels[i + 2] - ink.b * alpha / 255) > 1) continue;
            }
            mask[index] = 1;
            }
          }
        }
      }
      addForeign(ops, `${t.col}_${t.row}`, mask);
    }
  };
  const markForeignPixels = (
    layerId: string, payload: any, edit: ReturnType<ScopedUndoManager['foreignEdit']>,
    baseTiles: Map<string, TileData>, predecoded?: WeakMap<TileData, Uint8Array | null>,
  ) => {
    const te = tileEngineRef.current;
    const lm = layerManagerRef.current;
    if (!te || !lm || !Array.isArray(payload?.tiles)) return;
    // The ops are taken now (the edit arrived now), the marks land when the baseline read does
    const history = scopedUndoRef.current;
    const opsByTile = new Map<string, ScopedUndoOp[]>();
    const tracked = (payload.tiles as TileData[]).filter((t) => {
      if (!t) return false;
      const ops = history.opsTouchingTile(layerId, t.col, t.row).filter(op =>
        (!edit.seq || op.baseSeq === undefined || op.baseSeq < edit.seq) &&
        (op.seq === undefined || !edit.seq || op.seq < edit.seq));
      if (ops.length) opsByTile.set(`${t.col}_${t.row}`, ops);
      return ops.length > 0;
    });
    if (!tracked.length) return;
    // Where a tile already had local commits unseen by the remote sender, compare against the
    // common baseline (`baseTiles`) instead of `current`, so our own concurrent strokes are never
    // flagged as foreign pixels (which used to block our Ctrl+Z).
    const needRead = tracked.filter((t) => !baseTiles.has(`${t.col}_${t.row}`));
    const inkTiles = new Map<string, TileData>();
    if (Array.isArray(payload.inkTiles)) {
      for (const t of payload.inkTiles as TileData[]) {
        if (t) inkTiles.set(`${t.col}_${t.row}`, t);
      }
    }
    const pending = (needRead.length ? lm.readTilesAsync(layerId, needRead) : Promise.resolve([] as TileData[])).then(async (prior) => {
      if (layerManagerRef.current !== lm) return;
      let readIdx = 0;
      const normalize = (tile: TileData) => ({ ...tile, data: te.normalizeTileData(tile.data) });
      await Promise.all(tracked.map(async (t) => {
        const tileKey = `${t.col}_${t.row}`;
        const baselineTile = baseTiles.get(tileKey) ?? prior[readIdx++];
        if (!baselineTile) return;
        const b = getTileBounds(t.col, t.row, te.tileSize, te.canvasWidth, te.canvasHeight);
        if (t.width !== b.width || t.height !== b.height) return;
        const mask = new Uint8Array(b.width * b.height);
        const current = tileToRgba(baselineTile);
        const after = normalize(t);
        const incoming = predecoded?.get(t) ?? tileToRgba(after);
        if (incoming.length !== mask.length * 4 || current.length !== incoming.length) return;
        let any = false;
        for (let i = 0, j = 0; j < mask.length; i += 4, j++) {
          if (current[i] !== incoming[i] || current[i + 1] !== incoming[i + 1] || current[i + 2] !== incoming[i + 2] || current[i + 3] !== incoming[i + 3]) {
            mask[j] = 1;
            any = true;
          }
        }
        const source = inkTiles.get(tileKey);
        const ink = source && source.width === b.width && source.height === b.height &&
          (source.compression === 'raw' || source.compression === 'lz4') ? normalize(source) : undefined;
        const ops = opsByTile.get(tileKey) ?? [];
        if (ink && tileToRgba(ink).length === incoming.length) {
          const before = baselineTile.compression === 'raw'
            ? (await compressTiles([baselineTile]))[0]
            : baselineTile;
          history.recordForeignTile(ops, tileKey, { edit, changed: mask, ink: { source: ink, before, after } });
        } else if (any) {
          history.recordForeignTile(ops, tileKey, { edit, changed: mask });
        }
      }));
    }).catch((error) => console.warn('[undo] Failed to read remote tile baseline:', error));
    foreignReadsRef.current.add(pending);
    void pending.finally(() => foreignReadsRef.current.delete(pending));
  };

  /**
   * Undo / redo on a shared layer: only pixels still as this op left them go back; pixels another
   * painter changed since are kept. Returns the tiles to apply and send.
   */
  const mergeForUndo = async (
    op: ScopedUndoOp,
    target: TileData[],
    mine: TileData[],
    apply: (tiles: TileData[], conflicts: number, before: TileData[], historyTiles: NonNullable<TilePatchPacket['historyTiles']>, decoded?: WeakMap<TileData, Uint8Array | null>) => void,
  ) => {
    const { layerId } = op;
    const lm = layerManagerRef.current;
    const item = lm?.getLayerItem(layerId);
    if (!lm || !item) return;
    const decodeLargeBatch = (tiles: TileData[]) => {
      const compressed = tiles.filter((tile) => tile.compression === 'lz4');
      if (compressed.length < 16) return;
      return decodeTiles(compressed.map((tile) => ({
        data: normalizeTileBytes(tile.data), compression: 'lz4', w: tile.width, h: tile.height,
      }))).then((pixels) => new WeakMap(compressed.map((tile, i) => [tile, pixels[i]])));
    };
    if (OfflineSessionStore.isOfflineCanvas(canvas?.id)) {
      const decoding = decodeLargeBatch(target);
      const decoded = decoding && await decoding;
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
      apply(target, 0, [], [], decoded);
      return;
    }
    while (layerManagerRef.current === lm && lm.getLayerItem(layerId) === item) {
      const mineByTile = new Map(mine.map((t) => [`${t.col}_${t.row}`, t]));
      const valid = target.filter((t) => {
        if (!t || t.width <= 0 || t.height <= 0) return false;
        const own = mineByTile.get(`${t.col}_${t.row}`);
        return own?.width === t.width && own.height === t.height;
      });
      const version = item.version;
      await Promise.all(foreignReadsRef.current);
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
      if (item.version !== version) continue;
      const untouched: TileData[] = [];
      const untouchedBefore: TileData[] = [];
      const needRead = valid.filter((tile) => {
        const key = `${tile.col}_${tile.row}`;
        const own = mineByTile.get(key)!;
        if (op.foreign?.has(key) || scopedUndoRef.current.hasForeignTile(op, key) || !lm.matchesCachedTile(layerId, own)) return true;
        untouched.push(tile);
        untouchedBefore.push(own);
        return false;
      });
      const current = needRead.length ? await lm.readTilesAsync(layerId, needRead) : [];
      await Promise.all(foreignReadsRef.current);
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
      if (item.version !== version) continue;
      let conflicts = 0;
      const raw: (TileData & { data: Uint8Array })[] = [];
      const historyTiles: NonNullable<TilePatchPacket['historyTiles']> = [];
      needRead.forEach((t, index) => {
        const key = `${t.col}_${t.row}`;
        const own = mineByTile.get(key)!;
        const history = scopedUndoRef.current;
        const merged = history.mergeForeignTile(op, key, tileToRgba(t), tileToRgba(own), tileToRgba(current[index]));
        conflicts += merged.conflicts;
        if (merged.conflicts > 0 || history.hasForeignTile(op, key)) historyTiles.push({ from: own, to: t });
        raw.push({ ...t, compression: 'raw', data: merged.pixels, byteLength: merged.pixels.byteLength });
      });
      // Compression can transfer its inputs. Keep the merged pixels for GPU upload.
      const [tiles, untouchedDecoded] = await Promise.all([
        raw.length ? compressTiles(raw.map((tile) => ({ ...tile, data: tile.data.slice() }))) : [],
        decodeLargeBatch(untouched),
      ]);
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
      if (item.version !== version) continue;
      const decoded = untouchedDecoded ?? (tiles.length ? new WeakMap<TileData, Uint8Array | null>() : undefined);
      tiles.forEach((tile, i) => decoded?.set(tile, raw[i].data));
      apply(untouched.concat(tiles), conflicts, untouchedBefore.concat(current), historyTiles, decoded);
      return;
    }
  };
  const warnUndoConflicts = (conflicts: number) => {
    if (conflicts > 0) warn(`其他畫師之後也畫到同一處：保留了他們的 ${conflicts} 個像素，只復原你自己的部分。`, 4000);
  };
  /** Undo on an animation frame shows that frame, so the change is not invisible */
  const showFrameOf = (layerId: string) => {
    const engine = animEngineRef.current;
    const cel = engine ? celOfLayer(layersRef.current, layerId) : null;
    if (!engine || !cel) return;
    const entries = celEntriesOf(layersRef.current, cel.folderId);
    if (celLayerOf(entries[entryIndexAt(entries, engine.getTime())]) === cel.celId) return;
    const i = entries.findIndex((e) => e.id === cel.celId);
    if (i >= 0) engine.goTo(entryStart(entries, i));
  };

  const usedTilesOnly = (tiles: TileData[]) => tiles.filter((t) => t.width > 0 && ((t.data as Uint8Array).byteLength > 2048 || tileToRgba(t).some((b) => b !== 0)));
  const snapshotLayerContent = async (l: LayerModel) => {
    const ls = layersRef.current;
    const lm = layerManagerRef.current!;
    const te = tileEngineRef.current!;
    const coords = te.getAllTileCoords();
    const item = lm.getLayerItem(l.id);
    const mask = ls.find((m) => m.layerType === 'mask' && m.parentId === l.id);
    const maskItem = mask && lm.getLayerItem(mask.id);
    const tiles = item && l.layerType !== 'adjustment' ? tilesAsync(lm, l.id, lm.occupiedTiles(l.id) ?? coords) : Promise.resolve([]);
    const maskTiles = mask && maskItem ? tilesAsync(lm, mask.id, lm.occupiedTiles(mask.id) ?? coords) : null;
    const strokes = l.layerType === 'vector' ? vectorEngineRef.current?.getStrokes(l.id).map((s) => ({ ...s })) : undefined;
    return {
      model: l,
      tiles: usedTilesOnly(await tiles),
      mask: mask && maskTiles ? { model: mask, tiles: usedTilesOnly(await maskTiles) } : undefined,
      strokes,
    };
  };

  // Layers that undo took away (a new text layer) can be redone although they no longer exist
  const undoneLayerIdsRef = useRef(new Set<string>());
  /**
   * Puts a layer back as it was (props, pixels, mask, vectors); its undo history follows the new id.
   * Placed right above `aboveId`, or with `place.under` right below that layer, else where its old
   * sort order says; `place.parentId` overrides the group it goes into.
   */
  const recreateLayer = async (
    model: LayerModel,
    tiles: TileData[],
    mask?: { model: LayerModel; tiles: TileData[] },
    aboveId?: string,
    strokes?: VectorStroke[],
    place?: { under?: string; parentId?: string | null }
  ) => {
    const te = tileEngineRef.current;
    const lm = layerManagerRef.current;
    const belowId = place?.under ? null : aboveId !== undefined ? aboveId : model.layerType === 'mask' ? model.parentId : findLayerBelow(model);
    const aboveSibling =
      aboveId === undefined && !place?.under && model.layerType !== 'mask' && !belowId
        ? [...layersRef.current].filter((l) => l.sortOrder > model.sortOrder && l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder)[0]
        : undefined;
    const parentId = place && place.parentId !== undefined ? place.parentId : model.parentId;
    const created = await onCreateLayer?.(model.name, model.blendMode, model.layerType, belowId, parentId, {
      meta: model.meta ?? null,
      select: false,
      ...(place?.under ? { belowLayerId: place.under } : {}),
    });
    if (!created || !te) return null;
    const item = model.layerType === 'adjustment' ? null : await waitForLayerItem(created.id);
    if (aboveSibling && layersRef.current.some((l) => l.id === aboveSibling.id)) {
      const asc = [...layersRef.current].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id).filter((id) => id !== created.id);
      const idx = asc.indexOf(aboveSibling.id);
      if (idx >= 0) {
        asc.splice(idx, 0, created.id);
        await onReorderLayer?.(created.id, 0, asc);
      }
    }
    if (item) {
      if (strokes?.length) {
        const mapped = strokes.map((s) => ({ ...s, layerId: created.id }));
        const payload = { tiles, vectorRemovedIds: [], vectorAdded: mapped };
        if (tiles.length) lm?.applyTiles(created.id, tiles);
        applyVectorPayload(created.id, payload);
        commitOp(created.id, 'VECTOR_EDIT', payload);
      } else if (tiles.length) {
        lm?.applyTiles(created.id, tiles);
        commitTilePatch(created.id, tiles, false, model.layerType === 'mask' ? '復原：蒙版回來了' : '復原：圖層回來了');
      }
      if (!tiles.length) refreshLayerThumbnail(created.id);
      lm?.syncPingPong(created.id);
    }
    const props: Partial<LayerModel> = {};
    for (const k of ['opacity', 'isVisible', 'clipToBelow', 'alphaLocked', 'isLocked', 'isPublic', 'aclMode', 'screentoneEnabled', 'screentoneLpi', 'screentoneAngle', 'screentoneDotScale'] as const) {
      if (created[k] !== model[k]) (props as any)[k] = model[k];
    }
    if (Object.keys(props).length) await onUpdateLayerProps?.(created.id, props);
    if (mask) {
      const m = await onCreateLayer?.(mask.model.name, 'normal', 'mask', created.id, created.id, { meta: mask.model.meta ?? null, select: false });
      const mItem = m && (await waitForLayerItem(m.id));
      if (m && mItem) {
        if (mask.tiles.length) {
          lm?.applyTiles(m.id, mask.tiles);
          commitTilePatch(m.id, mask.tiles, false, '復原：蒙版回來了');
        } else {
          refreshLayerThumbnail(m.id);
        }
        lm?.syncPingPong(m.id);
        if (!mask.model.isVisible) await onUpdateLayerProps?.(m.id, { isVisible: false });
        scopedUndoRef.current.remapLayer(mask.model.id, m.id);
      }
    }
    scopedUndoRef.current.remapLayer(model.id, created.id);
    return created;
  };
  /**
   * Undo of a deletion: the layer comes back between the layers that were below / above it; a group
   * comes back with everything that was inside it, in its order. Repeated animation cels that
   * pointed at a layer that came back point at it again.
   */
  const restoreRemovedLayer = async (removed: RemovedLayer & { below?: string | null; above?: string | null }) => {
    const idMap = new Map<string, string>();
    const repeats: Array<{ id: string; meta: any }> = [];
    const exists = (id?: string | null): id is string => Boolean(id && layersRef.current.some((l) => l.id === id));
    const restore = async (r: RemovedLayer, onTopOf: string | undefined, under: string | undefined, parentId: string | null | undefined): Promise<LayerModel | null> => {
      // recreateLayer moves the history (this snapshot too) to the new id: keep the old one
      const oldId = r.model.id;
      const meta = r.model.meta;
      const created = await recreateLayer(r.model, r.tiles, r.mask, onTopOf, r.strokes, { under, parentId });
      if (!created) return null;
      idMap.set(oldId, created.id);
      if (meta?.cel?.ref) repeats.push({ id: created.id, meta });
      // The bottom child goes right under the group, every next one right above the one before
      let prev: string | null = null;
      for (const child of r.children ?? []) {
        const c = await restore(child, prev ?? undefined, prev ? undefined : created.id, created.id);
        if (c) prev = c.id;
      }
      return created;
    };
    const created = exists(removed.below)
      ? await restore(removed, removed.below, undefined, undefined)
      : await restore(removed, undefined, exists(removed.above) ? removed.above : undefined, undefined);
    // Repeats that came back with it (their meta is known here, the layer list may not have caught up)
    const relinked = new Set<string>();
    for (const { id, meta } of repeats) {
      const to = idMap.get(meta.cel.ref);
      relinked.add(id);
      if (to && to !== meta.cel.ref) await onUpdateLayerProps?.(id, { meta: { ...meta, cel: { ...meta.cel, ref: to } } });
    }
    // Repeats elsewhere (a single cel deleted and brought back)
    for (const l of layersRef.current) {
      const ref = l.meta?.cel?.ref;
      if (ref && idMap.has(ref) && !relinked.has(l.id) && canManageLayer(l)) await onUpdateLayerProps?.(l.id, { meta: { ...l.meta, cel: { ...l.meta?.cel, ref: idMap.get(ref) } } });
    }
    return created;
  };
  /** A layer as undo needs it; a group with everything inside it (bottom first) */
  const snapshotLayerTree = async (l: LayerModel, depth = 0): Promise<RemovedLayer> => {
    const base = await snapshotLayerContent(l);
    if (l.layerType !== 'group' || depth > 16) return base;
    const inside = layersRef.current.filter((c) => c.parentId === l.id && c.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder);
    return { ...base, children: await Promise.all(inside.map((c) => snapshotLayerTree(c, depth + 1))) };
  };
  /** The layer that sat right below this one (it goes back above that one) */
  const findLayerBelow = (model: LayerModel) =>
    [...layersRef.current].filter((l) => l.sortOrder < model.sortOrder && l.layerType !== 'mask').sort((a, b) => b.sortOrder - a.sortOrder)[0]?.id ?? null;

  // Personal Scoped Undo. A stroke whose tiles are still compressing is not in the history yet:
  // undo / redo wait for it (otherwise they would undo the stroke before it)
  // Brush strokes and the other tools' edits commit off the main thread: undo waits for both
  const undoQueueRef = useRef(Promise.resolve());
  const queueHistoryAction = <T,>(action: () => Promise<T>, busyKind?: 'undo' | 'redo') => {
    const lm = layerManagerRef.current;
    const queued = undoQueueRef.current.then(async () => {
      if (!lm || layerManagerRef.current !== lm) return;
      const te = tileEngineRef.current;
      te?.setUrgentReads(true);
      try {
        if (busyKind && ++historyBusyCountRef.current === 1) {
          historyBusyTimerRef.current = setTimeout(() => {
            historyBusyTimerRef.current = null;
            if (layerManagerRef.current === lm) setHistoryBusyKind(busyKind);
          }, 120);
        }
        let result: T | undefined;
        await brush.withHistory(async () => {
          await new Promise<void>(whenToolCommitsDone);
          if (layerManagerRef.current === lm) result = await action();
        });
        return result;
      } finally {
        te?.setUrgentReads(false);
        if (busyKind && --historyBusyCountRef.current === 0) {
          if (historyBusyTimerRef.current !== null) {
            clearTimeout(historyBusyTimerRef.current);
            historyBusyTimerRef.current = null;
          }
          if (layerManagerRef.current === lm) setHistoryBusyKind(null);
        }
      }
    });
    undoQueueRef.current = queued.then(() => {}, (error) => console.warn('[undo] Could not apply history action:', error));
    return queued;
  };
  const handleScopedUndo = () => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void queueHistoryAction(undoNow, 'undo'); };
  const handleScopedRedo = () => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void queueHistoryAction(redoNow, 'redo'); };
  /** 歷史紀錄: undo / redo step by step up to the clicked row (each step checked, see runHistoryJump) */
  const handleHistoryJump = (plan: HistoryJumpPlan) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || plan.direction === 'none' || plan.steps <= 0) return;
    const userId = userRef.current?.id || user?.id || 'guest';
    void queueHistoryAction(async () => {
      await runHistoryJump(plan, () => scopedUndoRef.current.getHistorySnapshot(userId),
        (direction, expectedId) => (direction === 'undo' ? undoNow(undefined, expectedId) : redoNow(expectedId)));
    }, plan.direction);
  };
  const deleteLayerWithUndo = async (layerId: string): Promise<boolean> =>
    (await queueHistoryAction(async () => {
      const target = layersRef.current.find((l) => l.id === layerId);
      if (!target || !onDeleteLayer) return false;
      const isOwner = user?.id === target.ownerId;
      /** Layers inside a deleted group that were not this painter's to delete stay, moved up out of it */
      const tellLifted = (result: unknown) => {
        const lifted = (result as DeletedLayers | undefined)?.lifted?.length ?? 0;
        if (lifted) warn(`圖層組裡有 ${lifted} 個別人的（或鎖定的）圖層沒有刪除，已移到圖層組外面。`, 4000);
      };
      const isLocalCanvas = isOffline && !isP2PRoomActive;
      if (isGuest || (!isLocalCanvas && !isOwner && !isAdmin) || !layerManagerRef.current || !tileEngineRef.current) {
        const result = await onDeleteLayer(layerId);
        tellLifted(result);
        return result !== false;
      }
      // Where it sat, and (a group) everything inside it: undo puts all of it back
      const flat = layersRef.current.filter((l) => l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder);
      const removed = await snapshotLayerTree(target);
      if (!layersRef.current.some((l) => l.id === layerId)) return false;
      const result = await onDeleteLayer(layerId);
      if (result === false) return false;
      tellLifted(result);
      const gone = new Set(result && typeof result === 'object' ? result.deleted : [layerId]);
      if (!gone.has(layerId)) return false;
      const onlyGone = (r: RemovedLayer): RemovedLayer => ({ ...r, children: r.children?.filter((c) => gone.has(c.model.id)).map(onlyGone) });
      const at = flat.flatMap((l, i) => (gone.has(l.id) ? [i] : []));
      const inside = gone.size - 1;
      scopedUndoRef.current.push({
        opId: `op_del_layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId: userRef.current?.id || user?.id || 'guest',
        layerId: target.id,
        opType: 'LAYER_DELETE',
        beforeTiles: [],
        afterTiles: [],
        timestamp: Date.now(),
        desc: inside > 0 ? `刪除圖層組「${target.name}」（含 ${inside} 個圖層）` : `刪除圖層「${target.name}」`,
        layerRemoved: {
          ...onlyGone(removed),
          below: at.length ? flat[at[0] - 1]?.id ?? null : null,
          above: at.length ? flat[at[at.length - 1] + 1]?.id ?? null : null,
        },
      });
      updateUndoRedoState();
      return true;
    })) ?? false;
  const deleteLayerFromUser = (layerId: string) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    void trackAutoActionEdit(deleteLayerWithUndo(layerId)).then((deleted) => {
      if (deleted) autoActionRecorder.record({ kind: 'layer.delete' });
    }).catch(() => {});
  };
  const findRemovedLayerModel = (removed: RemovedLayer | undefined, layerId: string): LayerModel | undefined => {
    if (removed?.model.id === layerId) return removed.model;
    if (removed?.mask?.model.id === layerId) return removed.mask.model;
    for (const child of removed?.children ?? []) {
      const found = findRemovedLayerModel(child, layerId);
      if (found) return found;
    }
    return undefined;
  };
  const isPropsOnlyOp = (op: ScopedUndoOp) => !op.beforeTiles.length && !op.afterTiles.length &&
    !op.layerCreated && !op.layerRemoved && op.metaBefore === undefined && op.metaAfter === undefined;
  const undoNow = async (requiredGroupId?: string, expectedStepId?: string) => {
    const effectiveUserId = userRef.current?.id || user?.id || 'guest';
    const ops = scopedUndoRef.current.undoGroup(effectiveUserId, (layerId, candidate, group) => {
      if (
        candidate?.selectionBefore !== undefined &&
        !candidate.beforeTiles.length &&
        !candidate.afterTiles.length &&
        !candidate.layerCreated &&
        !candidate.layerRemoved
      ) {
        return true;
      }
      const target = layersRef.current.find((l) => l.id === layerId) ?? candidate?.layerRemoved?.model ?? candidate?.layerCreated?.model
        ?? group.map((op) => findRemovedLayerModel(op.layerRemoved, layerId)).find(Boolean);
      if (candidate?.opType === 'ADJUSTMENT') return Boolean(target?.layerType === 'adjustment' && canManageLayer(target));
      if (candidate?.opType === 'LAYER_PROPS') return Boolean(target && canManageLayer(target));
      return Boolean(target && (target.ownerId === effectiveUserId || (candidate?.layerCreated && isAdmin) ||
        (isOffline && !isP2PRoomActive && candidate?.opType === 'LAYER_DELETE') || canEditPixels(target)));
    }, requiredGroupId, expectedStepId);

    let totalConflicts = 0;
    const undoSingleOp = async (op: ScopedUndoOp) => {
      if (op.selectionBefore !== undefined) {
        selectionEngineRef.current?.restoreSnapshot(op.selectionBefore);
        selection.refreshSelection();
      }

      if (op.propsBefore !== undefined && isPropsOnlyOp(op)) {
        if (!await applyLayerProps(op.layerId, op.propsBefore)) throw new AutoActionStepError('not_editable');
        return;
      }

      // Undo of a new layer (text / pasted / mask too): the layer goes away (redo makes it again).
      // A new group that layers were put into since: only the group goes, its layers stay
      if (op.layerCreated) {
        const live = layersRef.current.find((layer) => layer.id === op.layerId);
        const deleted = await onDeleteLayer?.(op.layerId, { keepContents: true });
        if (deleted === false) scopedUndoRef.current.rollbackGroup([op], true);
        else {
          if (live) op.layerCreated.model = live;
          undoneLayerIdsRef.current.add(op.layerId);
        }
        return;
      }

      // Undo of a deleted layer: bring it back with its pixels, properties, mask and vector strokes
      // (a group with everything that was inside it)
      if (op.opType === 'LAYER_DELETE' && op.layerRemoved) {
        const created = await restoreRemovedLayer(op.layerRemoved);
        if (created) onSelectLayer?.(created.id);
        return;
      }

      if (
        op.metaBefore !== undefined &&
        op.beforeTiles.length === 0 &&
        op.afterTiles.length === 0 &&
        !op.layerRemoved &&
        !op.vectorStroke &&
        !op.vectorRemovedStrokes &&
        !op.vectorAddedStrokes
      ) {
        if (op.opType === 'ADJUSTMENT') {
          await adjustmentSavesRef.current.get(op.layerId)?.write;
          await onUpdateLayerProps?.(op.layerId, { meta: op.metaBefore });
        } else onUpdateLayerProps?.(op.layerId, { meta: op.metaBefore });
        return;
      }

      const hasPixelOrMeta = Boolean(
        op.beforeTiles.length > 0 ||
        op.afterTiles.length > 0 ||
        op.layerRemoved ||
        op.vectorStroke ||
        op.vectorRemovedStrokes ||
        op.vectorAddedStrokes ||
        op.metaBefore !== undefined
      );

      if (hasPixelOrMeta && layerManagerRef.current && tileEngineRef.current) {
        // Undo of a merge down: the merged layer comes back on top of the one it went into
        if (op.layerRemoved) {
          const removed = op.layerRemoved;
          await recreateLayer(removed.model, removed.tiles, removed.mask, op.layerId, removed.strokes);
        }
        const layerItem = layerManagerRef.current.getLayerItem(op.layerId);
        if (layerItem) {
          showFrameOf(op.layerId);
          const lm = layerManagerRef.current;
          await mergeForUndo(op, op.beforeTiles, op.afterTiles, (undoTiles, conflicts, before, historyTiles, decoded) => {
            totalConflicts += conflicts;
            if (op.metaBefore !== undefined) onUpdateLayerProps?.(op.layerId, { meta: op.metaBefore });
            // Restore reverse diff tiles locally
            lm.applyTiles(op.layerId, undoTiles, undefined, decoded);

            // Vector ops also carry their stroke-list change, reversed here and sent along, so other
            // painters and the next reload agree on which strokes exist
            const vectorOp = op.vectorStroke || op.vectorRemovedStrokes || op.vectorAddedStrokes;
            if (vectorOp) {
              const payload = {
                tiles: undoTiles,
                isUndo: true,
                actionDesc: 'UNDO',
                vectorRemovedIds: [...(op.vectorAddedStrokes || []), ...(op.vectorStroke ? [op.vectorStroke] : [])].map((s: VectorStroke) => s.id),
                vectorAdded: op.vectorRemovedStrokes || [],
              };
              applyVectorPayload(op.layerId, payload);
              commitOp(op.layerId, 'VECTOR_EDIT', payload);
            } else {
              // Broadcast compensation Op to room
              commitTilePatch(op.layerId, undoTiles, true, 'UNDO', false, before,
                op.seq ? { targetOpSeq: op.seq, historyTiles } : undefined);
            }
          });
        }
      }
    };

    for (const [index, op] of ops.entries()) {
      try {
        await undoSingleOp(op);
      } catch (error) {
        scopedUndoRef.current.rollbackGroup(ops.slice(index), true);
        updateUndoRedoState();
        throw error;
      }
    }
    warnUndoConflicts(totalConflicts);
    updateUndoRedoState();
  };

  // Personal Scoped Redo
  const redoNow = async (expectedStepId?: string) => {
    const effectiveUserId = userRef.current?.id || user?.id || 'guest';
    const ops = scopedUndoRef.current.redoGroup(effectiveUserId, (layerId, candidate) => {
      if (undoneLayerIdsRef.current.has(layerId)) return true; // a layer undo took away
      if (
        candidate?.selectionAfter !== undefined &&
        !candidate.beforeTiles.length &&
        !candidate.afterTiles.length &&
        !candidate.layerCreated &&
        !candidate.layerRemoved
      ) {
        return true;
      }
      const target = layersRef.current.find((l) => l.id === layerId) ?? candidate?.layerRemoved?.model ?? candidate?.layerCreated?.model;
      if (candidate?.opType === 'ADJUSTMENT') return Boolean(target?.layerType === 'adjustment' && canManageLayer(target));
      if (candidate?.opType === 'LAYER_PROPS') return Boolean(target && canManageLayer(target));
      return Boolean(target && (target.ownerId === effectiveUserId || (candidate?.layerCreated && isAdmin) ||
        (isOffline && !isP2PRoomActive && candidate?.opType === 'LAYER_DELETE') || canEditPixels(target)));
    }, expectedStepId);

    let totalConflicts = 0;
    const redoSingleOp = async (op: ScopedUndoOp) => {
      if (op.selectionAfter !== undefined) {
        selectionEngineRef.current?.restoreSnapshot(op.selectionAfter);
        selection.refreshSelection();
      }

      if (op.propsAfter !== undefined && isPropsOnlyOp(op)) {
        if (!await applyLayerProps(op.layerId, op.propsAfter)) throw new AutoActionStepError('not_editable');
        return;
      }

      // Redo of a new text / pasted / mask layer: it is made again with its text and pixels
      if (op.layerCreated) {
        const oldId = op.layerId;
        const created = await recreateLayer(op.layerCreated.model, op.afterTiles, undefined, undefined, op.vectorAddedStrokes);
        if (created) {
          undoneLayerIdsRef.current.delete(oldId);
          onSelectLayer?.(created.id);
        } else scopedUndoRef.current.rollbackGroup([op], false);
        return;
      }
      // Redo of a deleted layer: delete the restored layer again
      if (op.opType === 'LAYER_DELETE' && op.layerRemoved) {
        await onDeleteLayer?.(op.layerRemoved.model.id);
        return;
      }
      // Redo of a merge down: the merged layer goes away again
      if (op.layerRemoved) await onDeleteLayer?.(op.layerRemoved.model.id);

      if (
        op.metaAfter !== undefined &&
        op.beforeTiles.length === 0 &&
        op.afterTiles.length === 0 &&
        !op.layerRemoved &&
        !op.vectorStroke &&
        !op.vectorRemovedStrokes &&
        !op.vectorAddedStrokes
      ) {
        if (op.opType === 'ADJUSTMENT') {
          await onUpdateLayerProps?.(op.layerId, { meta: op.metaAfter });
        } else onUpdateLayerProps?.(op.layerId, { meta: op.metaAfter });
        return;
      }

      const hasPixelOrMeta = Boolean(
        op.beforeTiles.length > 0 ||
        op.afterTiles.length > 0 ||
        op.vectorStroke ||
        op.vectorRemovedStrokes ||
        op.vectorAddedStrokes ||
        op.metaAfter !== undefined
      );

      if (hasPixelOrMeta && layerManagerRef.current && tileEngineRef.current) {
        const layerItem = layerManagerRef.current.getLayerItem(op.layerId);
        if (layerItem) {
          showFrameOf(op.layerId);
          const lm = layerManagerRef.current;
          await mergeForUndo(op, op.afterTiles, op.beforeTiles, (redoTiles, conflicts, before, historyTiles, decoded) => {
            totalConflicts += conflicts;
            if (op.metaAfter !== undefined) onUpdateLayerProps?.(op.layerId, { meta: op.metaAfter });
            lm.applyTiles(op.layerId, redoTiles, undefined, decoded);

            const vectorOp = op.vectorStroke || op.vectorRemovedStrokes || op.vectorAddedStrokes;
            if (vectorOp) {
              const payload = {
                tiles: redoTiles,
                actionDesc: 'REDO',
                vectorRemovedIds: (op.vectorRemovedStrokes || []).map((s: VectorStroke) => s.id),
                vectorAdded: [...(op.vectorAddedStrokes || []), ...(op.vectorStroke ? [op.vectorStroke] : [])],
              };
              applyVectorPayload(op.layerId, payload);
              commitOp(op.layerId, 'VECTOR_EDIT', payload);
            } else {
              commitTilePatch(op.layerId, redoTiles, false, 'REDO', false, before,
                op.seq ? { targetOpSeq: op.seq, historyTiles } : undefined);
            }
          });
        }
      }
    };

    for (const [index, op] of ops.entries()) {
      try {
        await redoSingleOp(op);
      } catch (error) {
        scopedUndoRef.current.rollbackGroup(ops.slice(index), false);
        updateUndoRedoState();
        throw error;
      }
    }
    warnUndoConflicts(totalConflicts);
    updateUndoRedoState();
  };

  // 貼上: the pixels float in the transform box (Enter pastes), on the active layer or a new one
  const pasteImage = async (source: HTMLCanvasElement, x: number, y: number) => {
    if (!selection.pasteToNewLayer) {
      startFloatingPaste(source, x, y);
      return;
    }
    const created = await onCreateLayer?.('貼上的圖層', 'normal', 'raster', activeLayerRef.current?.id ?? null);
    if (!created || !(await waitForLayerItem(created.id))) return;
    startFloatingPaste(source, x, y, created);
  };
  const pasteClipboard = async () => {
    const clip = selection.clipboardRef.current ?? await selection.loadClipboard();
    if (!clip) return false;
    await pasteImage(clip.source, clip.x, clip.y);
    return true;
  };
  const pasteImageRef = useRef(pasteImage);
  pasteImageRef.current = pasteImage;
  // Ctrl+V of an image copied in another app (or in this one: same size = ours, keep its place)
  useWorkspaceClipboardImagePaste({
    canvas,
    autoActionBusyRef,
    isTypingTarget,
    selectionClipboardRef: selection.clipboardRef,
    viewportRef,
    getViewCenter,
    pasteImageRef,
  });

  /** 新增圖層／圖層組 (buttons, shortcuts, 群組): Ctrl+Z takes it away again, redo brings it back */
  const recordLayerCreation = (created: LayerModel, afterTiles: TileData[] = [], opts?: { groupId?: string; desc?: string; strokes?: VectorStroke[] }) => {
    scopedUndoRef.current.push({
      opId: `op_new_layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId: created.id,
      opType: 'LAYER_CREATE',
      ...(opts?.groupId ? { groupId: opts.groupId } : null),
      beforeTiles: [],
      afterTiles,
      timestamp: Date.now(),
      desc: opts?.desc ?? `新增${created.layerType === 'group' ? '圖層組' : '圖層'}「${created.name}」`,
      layerCreated: { model: created },
      ...(opts?.strokes?.length ? { vectorAddedStrokes: opts.strokes } : {}),
    });
    updateUndoRedoState();
  };

  const createLayerWithUndo = async (...args: Parameters<NonNullable<typeof onCreateLayer>>): Promise<LayerModel | null> => {
    const created = await onCreateLayer?.(...args);
    if (!created) return null;
    recordLayerCreation(created);
    return created;
  };

  const createLayerFromUser = (...args: Parameters<NonNullable<typeof onCreateLayer>>) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    void trackAutoActionEdit(createLayerWithUndo(...args)).then((created) => {
      if (created?.layerType === 'raster') {
        autoActionRecorder.record({ kind: 'layer.new', params: { blendMode: created.blendMode, opacity: created.opacity } });
      }
    }).catch((error) => console.warn('[layers] Could not create layer:', error));
  };

  const updateLayerPropsFromPanel = (layerId: string, props: Partial<LayerModel>) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || !onUpdateLayerProps) return;
    const layer = layersRef.current.find((entry) => entry.id === layerId);
    const result = onUpdateLayerProps(layerId, props);
    if (layer && canManageLayer(layer)) {
      if (props.blendMode !== undefined && props.blendMode !== layer.blendMode) {
        autoActionRecorder.record({ kind: 'layer.set_blend', params: { blendMode: props.blendMode } });
      }
      if (props.opacity !== undefined) {
        autoActionRecorder.record({ kind: 'layer.set_opacity', params: { opacity: props.opacity } }, { coalesceKey: `opacity:${layerId}` });
      }
      if (props.clipToBelow !== undefined && props.clipToBelow !== layer.clipToBelow) {
        autoActionRecorder.record({ kind: 'layer.set_clip', params: { clipToBelow: props.clipToBelow } });
      }
      if (autoActionRecorder.isCapturing()) {
        const name = props.name;
        const color = props.meta?.paletteColor;
        void trackAutoActionEdit(Promise.resolve(result).then(async () => {
          if (name !== undefined && name !== layer.name && await waitForLayerState(() =>
            layersRef.current.some((live) => live.id === layerId && live.name === name))) {
            autoActionRecorder.record({ kind: 'layer.rename', params: { name } });
          }
          if (color !== undefined && color !== (layer.meta?.paletteColor ?? null) && await waitForLayerState(() =>
            layersRef.current.some((live) => live.id === layerId && (live.meta?.paletteColor ?? null) === color))) {
            autoActionRecorder.record({ kind: 'layer.set_palette_color', params: { color } });
          }
        })).catch((error) => console.warn('[CanvasWorkspace] Could not record layer properties:', error));
      }
    }
    return result && trackAutoActionEdit(result);
  };

  const updateLayerRulerRef = useRef<(layerId: string, ruler: LayerRulerMeta | null) => void>(() => {});
  const canEditLayerRulerRef = useRef<(layer: LayerModel) => boolean>(() => false);
  canEditLayerRulerRef.current = (layer) => !isCanvasViewer && canManageLayer(layer);
  updateLayerRulerRef.current = (layerId, ruler) => {
    const target = layersRef.current.find((entry) => entry.id === layerId);
    if (!target || !canEditLayerRulerRef.current(target)) return;
    void updateLayerPropsFromPanel(layerId, { meta: { ...(target.meta ?? {}), ruler } });
  };

  const updateLayerRulerFromUi = (layerId: string, ruler: LayerRulerMeta | null) => {
    updateLayerRulerRef.current(layerId, ruler);
  };

  useEffect(() => {
    RulerManager.getInstance().syncLayerContext(activeLayer?.id ?? null, layers, {
      canEditLayer: (layer) => canEditLayerRulerRef.current(layer),
      onCommitLayerRuler: (layerId, ruler) => updateLayerRulerRef.current(layerId, ruler),
    });
  }, [activeLayer?.id, layers, isCanvasViewer, isAdmin, user?.id]);

  const recordLayerCreationRef = useRef(recordLayerCreation);
  recordLayerCreationRef.current = recordLayerCreation;
  useEffect(() => {
    if (!onRegisterRecordLayerCreation) return;
    onRegisterRecordLayerCreation((created) => recordLayerCreationRef.current(created));
    return () => onRegisterRecordLayerCreation(null);
  }, [onRegisterRecordLayerCreation]);

  shortcutActionsRef.current = {
    ...shortcutActionsRef.current,
    createLayer: createLayerFromUser,
    deleteLayer: deleteLayerFromUser,
    clearSelection: () => editSelectionFromUser('selection.clear'),
    toggleQuickMask: () => selection.toggleQuickMask(),
    selectTool: handleSelectTool,
    selectSubTool: handleSelectSubTool,
    activateCategoryShortcut: handleCategoryShortcut,
    undo: handleScopedUndo,
    redo: handleScopedRedo,
    transform: startTransformMode,
    stepSize: (direction) => setSizeValue(nextSizeStep(sizeValue, direction)),
    stepOpacity: (direction) => {
      const cur = brushPropsRef.current?.opacity ?? 1;
      handleBrushPropsChange({ opacity: Math.max(0.01, Math.min(1, Math.round((cur + direction * 0.05) * 100) / 100)) });
    },
    vectorKey: handleVectorKey,
    selectionKey: selection.handleSelectionKey,
    // 圖層搜尋: bring the Layers panel up, then the panel opens / closes its search bar
    openLayerSearch: () => {
      if (isTouchCanvasMode) openMobileSheet('layers');
      else dockActions.activate('layers');
      setLayerSearchSignal((n) => n + 1);
    },
    selection: {
      has: () => Boolean(selectionEngineRef.current?.hasSelection()),
      canPaste: () => selection.hasClipboard,
      invert: () => editSelectionFromUser('selection.invert'),
      copy: () => { selection.copySelection(); },
      copyMerged: () => { void selection.copyMerged(); },
      cut: selection.cutSelection,
      clear: () => selection.deleteSelection(),
      paste: pasteClipboard,
    },
  };

  /** Recent frame time (ms) as seen by the preview flush: drives dab thinning on busy/slow devices */
  const previewFrameMsRef = useRef(16);
  const computeViewportBounds = (vp: CanvasViewport, w: number, h: number) => {
    if (!w || !h) return null;
    const corners = [vp.localToCanvas(0, 0), vp.localToCanvas(w, 0), vp.localToCanvas(0, h), vp.localToCanvas(w, h)];
    const pad = 64;
    return {
      x0: Math.min(...corners.map((c) => c.x)) - pad,
      y0: Math.min(...corners.map((c) => c.y)) - pad,
      x1: Math.max(...corners.map((c) => c.x)) + pad,
      y1: Math.max(...corners.map((c) => c.y)) + pad,
    };
  };
  /** The part of the canvas on screen (canvas coordinates, padded), without DOM layout reflow */
  const visibleCanvasBox = () => {
    const vp = viewportRef.current;
    const app = pixiAppRef.current;
    if (!vp || !app?.screen) return null;
    return computeViewportBounds(vp, app.screen.width, app.screen.height);
  };
  /** Drops one painter's preview sprites when their stroke commits, in O(1) without re-stamping others */
  const dropRemotePreview = (key: string) => {
    layerManagerRef.current?.dropPreviewPainter(key);
  };
  useEffect(() => {
    if (!isEngineReady || !canvas) return;
    let raf = 0;
    const pending: PreviewDabPacket[] = [];
    // Drawn once per frame however many packets arrive, never through React state
    let lastFlush = 0;
    const flush = (now: number) => {
      raf = 0;
      const gap = now - lastFlush;
      lastFlush = now;
      if (gap > 0 && gap < 250) previewFrameMsRef.current += (gap - previewFrameMsRef.current) * 0.2;
      else previewFrameMsRef.current = 16;
      const packets = pending.splice(0);
      const lm = layerManagerRef.current;
      const br = brushRendererRef.current;
      if (!lm || !br || !packets.length) return;
      const view = visibleCanvasBox();
      const ft = previewFrameMsRef.current;
      const spacing = ft <= 20 ? 0 : Math.min(0.25, (ft - 20) / 80);
      const cap = 4000;
      const tipTex = br.getPreviewTipTexture(0.8);
      let total = 0;
      const byPainter = new Map<string, Array<{ x: number; y: number; size: number; alpha: number; color: string }>>();
      for (const packet of packets) {
        const key = packet.socketId || packet.userId;
        const id = packet.quickShapePreviewId;
        const state = remoteQuickShapePreviews.current.get(key);
        if (id !== undefined) {
          if (id < (state?.received ?? 0)) continue;
          lm.dropPreviewPainter(key);
          byPainter.delete(key);
          const next = state ?? {};
          next.received = id;
          next.shown = id > (next.committed ?? 0) && packet.dabs?.length ? id : undefined;
          remoteQuickShapePreviews.current.set(key, next);
          if (next.shown === undefined) continue;
        } else if (state?.shown !== undefined) {
          lm.dropPreviewPainter(key);
          byPainter.delete(key);
          state.shown = undefined;
        }
        if (packet.isEraser || !packet.dabs?.length) continue;
        let list = byPainter.get(key);
        if (!list) byPainter.set(key, (list = []));
        const alpha = (packet.opacity || 0.8) * 0.7;
        let lx = NaN;
        let ly = NaN;
        for (let i = 0; i < packet.dabs.length; i++) {
          const d = packet.dabs[i];
          const size = packet.brushSize * (d.pressure || 0.5);
          if (view && (d.x + size < view.x0 || d.x - size > view.x1 || d.y + size < view.y0 || d.y - size > view.y1)) continue;
          const last = i === packet.dabs.length - 1;
          if (spacing && !last && Math.hypot(d.x - lx, d.y - ly) < size * spacing) continue;
          if (total >= cap && !last) continue;
          lx = d.x;
          ly = d.y;
          total++;
          list.push({ x: d.x, y: d.y, size, alpha, color: packet.color });
        }
      }
      for (const [key, dabs] of byPainter) {
        if (dabs.length) lm.addPreviewDabs(key, dabs, tipTex);
      }
    };
    const unsubscribe = subscribePreviewDabs((packet) => {
      if (packet.canvasId !== canvas.id) return;
      pending.push(packet);
      if (!raf) raf = requestAnimationFrame(flush);
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
      remoteQuickShapePreviews.current.clear();
      layerManagerRef.current?.clearPreview();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas?.id, isEngineReady, subscribePreviewDabs]);

  // Remote Broadcast Ops & Incremental Tile Diff Patching.
  // Ops come from another socket (our own echo is dropped in SocketContext), which may well be
  // this same account on a second device.
  const wasCheckpointReplayed = (op: OpBroadcastPacket) => op.seq > 0 && op.seq <= Math.max(
    replayedSeqRef.current, op.layerId ? recoveredSeqByLayerRef.current.get(op.layerId) ?? 0 : 0,
  );

  const applyRemoteOp = (latestBroadcastOp: OpBroadcastPacket, predecoded?: WeakMap<TileData, Uint8Array | null>) => {
    if (latestBroadcastOp.canvasId !== canvas?.id || !layerManagerRef.current || !brushRendererRef.current ||
        layerManagerRef.current.isContextLost()) return;
    // Their stroke is final now: the live preview of it goes
    const painter = latestBroadcastOp.socketId || latestBroadcastOp.userId;
    const previewId = (latestBroadcastOp.payload as { quickShapePreviewId?: number } | null)?.quickShapePreviewId;
    if (previewId !== undefined && Number.isFinite(previewId)) {
      const state = remoteQuickShapePreviews.current.get(painter) ?? {};
      if (state.shown === previewId || state.received === undefined) {
        dropRemotePreview(painter);
        state.shown = undefined;
      }
      state.committed = Math.max(state.committed ?? 0, previewId);
      remoteQuickShapePreviews.current.set(painter, state);
    } else {
      dropRemotePreview(painter);
    }
    if (wasCheckpointReplayed(latestBroadcastOp)) return;

    if (latestBroadcastOp.layerId) {
      const layerItem = layerManagerRef.current.getLayerItem(latestBroadcastOp.layerId);
      if (!layerItem) {
        // A layer created a moment ago that our layer list does not have yet: keep its ops until it
        // arrives (dropping them left this viewer without those pixels until a reload)
        const waiting = opsForUnknownLayersRef.current;
        const list = waiting.get(latestBroadcastOp.layerId) ?? [];
        if (list.length < 200) list.push(latestBroadcastOp);
        waiting.set(latestBroadcastOp.layerId, list);
        return;
      }
      const payload = latestBroadcastOp.payload as any;
      const clientOpId = typeof payload?.clientOpId === 'string' ? payload.clientOpId : null;
      const incomingSeq = latestBroadcastOp.seq || 0;
      if (clientOpId && localClientOpsRef.current.has(clientOpId)) {
        // An op we already committed on this tab (e.g. replayed via getOpsSince after a socket reconnect):
        // backfill its server seq if missing, and never mark our own pixels as foreign.
        if (incomingSeq > 0) {
          const rec = recentLocalCommitsRef.current.find((r) => r.clientOpId === clientOpId && r.seq === null);
          if (rec) {
            rec.seq = incomingSeq;
            if (rec.historyOp) {
              rec.historyOp.seq = incomingSeq;
              rec.historyOp = undefined;
            }
          }
        }
        return;
      }
      if (transformLayerIdRef.current === latestBroadcastOp.layerId ||
          transformTargetIdsRef.current.includes(latestBroadcastOp.layerId)) {
        // Restore the lifted pixels before applying a patch based on the committed layer.
        cancelTransform();
        setPermissionWarning('其他裝置更新了此圖層，已取消變形。');
        setTimeout(() => setPermissionWarning(null), 3000);
      }
      const hasVectorDelta = Boolean(
        payload && (Array.isArray(payload.vectorAdded) || Array.isArray(payload.vectorRemovedIds) || payload.vectorStroke)
      );
      if (hasVectorDelta && (!clientOpId || !appliedVectorOpsRef.current.has(clientOpId))) {
        if (clientOpId) rememberOpId(appliedVectorOpsRef.current, clientOpId);
        // Sync vector delta even if pixels arrived first via pixel-only P2P TILE_PATCH with the same clientOpId
        applyVectorPayload(latestBroadcastOp.layerId, payload);
      }
      const hasFootprint = Boolean(
        payload &&
        !Array.isArray(payload.inkTiles) &&
        payload.size &&
        (!Array.isArray(payload.tiles) || typeof payload.color === 'string' || payload.isEraser) &&
        ((Array.isArray(payload.allPoints) && payload.allPoints.length > 0) ||
          (Array.isArray(payload.samplePoints) && payload.samplePoints.length > 0))
      );
      if (hasFootprint && (!clientOpId || !appliedFootprintOpsRef.current.has(clientOpId))) {
        if (clientOpId) rememberOpId(appliedFootprintOpsRef.current, clientOpId);
        // Sync brush footprint even if P2P TILE_PATCH and Socket STROKE arrive in different order
        markForeignFootprint(latestBroadcastOp.layerId, payload);
      }
      const foreignEdit = scopedUndoRef.current.foreignEdit(clientOpId ?? `seq:${incomingSeq}`, incomingSeq);
      const isAuthoritativeResync = Boolean(
        clientOpId &&
        incomingSeq > 0 &&
        speculativeConcurrencyOpsRef.current.has(clientOpId)
      );
      if (clientOpId) {
        if (appliedClientOpsRef.current.has(clientOpId) && !isAuthoritativeResync) return;
        rememberOpId(appliedClientOpsRef.current, clientOpId);
        if (isAuthoritativeResync) speculativeConcurrencyOpsRef.current.delete(clientOpId);
      }

      // Build 3-way concurrency context from local commits on this layer not yet reflected in sender's baseSeq
      const baseSeq = typeof payload?.baseSeq === 'number'
        ? payload.baseSeq
        : (incomingSeq > 0 ? incomingSeq - 1 : undefined);
      const baseTiles = new Map<string, TileData>();
      const latestLocalSeqByTile = new Map<string, number>();
      const nowMs = Date.now();
      recentLocalCommitsRef.current = recentLocalCommitsRef.current.filter(
        (rec) => !(rec.seq !== null && baseSeq !== undefined && rec.seq <= baseSeq && nowMs - rec.createdAt > 60_000)
      );
      for (const rec of recentLocalCommitsRef.current) {
        if (rec.layerId !== latestBroadcastOp.layerId) continue;
        if (rec.seq !== null && baseSeq !== undefined && rec.seq <= baseSeq) continue;
        for (const [k, bt] of rec.beforeTiles) {
          if (!baseTiles.has(k)) baseTiles.set(k, bt);
          const seqVal = rec.seq ?? Number.MAX_SAFE_INTEGER;
          latestLocalSeqByTile.set(k, Math.max(latestLocalSeqByTile.get(k) ?? 0, seqVal));
        }
      }
      const concurrency: TileConcurrencyContext | undefined = baseTiles.size > 0
        ? {
            baseTiles,
            remoteIsNewer: (col, row) => {
              const localSeq = latestLocalSeqByTile.get(`${col}_${row}`);
              if (localSeq === undefined) return true;
              return incomingSeq > 0 && localSeq < Number.MAX_SAFE_INTEGER ? incomingSeq > localSeq : false;
            },
          }
        : undefined;
      if (clientOpId && incomingSeq === 0 && concurrency && !isAuthoritativeResync) {
        rememberOpId(speculativeConcurrencyOpsRef.current, clientOpId);
      }

      if (!isAuthoritativeResync) {
        if (latestBroadcastOp.opType === 'TILE_PATCH' && incomingSeq > 0 && Number.isInteger(payload?.targetOpSeq) &&
          payload.targetOpSeq > 0 && payload.targetOpSeq < incomingSeq && Array.isArray(payload.historyTiles)) {
          scopedUndoRef.current.setForeignEditActive(latestBroadcastOp.layerId, payload.targetOpSeq, !payload.isUndo);
          for (const change of payload.historyTiles as NonNullable<TilePatchPacket['historyTiles']>) {
            if (!change?.from || !change.to) continue;
            const from = change.from;
            const to = change.to;
            const te = tileEngineRef.current;
            if (!te || !Number.isInteger(from.col) || !Number.isInteger(from.row) || from.col < 0 || from.row < 0) continue;
            const bounds = getTileBounds(from.col, from.row, te.tileSize, te.canvasWidth, te.canvasHeight);
            if (bounds.width <= 0 || bounds.height <= 0 || from.width !== bounds.width || from.height !== bounds.height) continue;
            scopedUndoRef.current.rebaseBeforeTiles(latestBroadcastOp.layerId, payload.targetOpSeq, incomingSeq,
              { ...from, data: te.normalizeTileData(from.data) }, { ...to, data: te.normalizeTileData(to.data) });
          }
        } else {
          markForeignPixels(latestBroadcastOp.layerId, payload, foreignEdit, baseTiles, predecoded);
        }
      }

      // Handle Tile Patch (Incremental Tile Sync / Scoped Undo)
      if (
        (latestBroadcastOp.opType === 'TILE_PATCH' || payload?.tiles) &&
        tileEngineRef.current &&
        payload?.tiles?.length > 0
      ) {
        layerManagerRef.current.applyTiles(latestBroadcastOp.layerId, payload.tiles, concurrency, predecoded);
        layerManagerRef.current.markRemoteActivity(latestBroadcastOp.layerId, payload.tiles);
      } else if (
        (latestBroadcastOp.opType === 'STROKE' || latestBroadcastOp.opType === 'ERASE') &&
        payload?.samplePoints &&
        payload.samplePoints.length > 0
      ) {
        // Handle standard Stroke / Erase fallback
        const pts = payload.samplePoints;
        const flat = new Float32Array(pts.length * 7);
        for (let i = 0; i < pts.length; i++) {
          const off = i * 7;
          flat[off] = pts[i].x;
          flat[off + 1] = pts[i].y;
          flat[off + 2] = (payload.size || 16) * (pts[i].pressure || 0.5);
          flat[off + 3] = pts[i].pressure || 0.5;
          flat[off + 4] = (payload.flow || 1.0) * (payload.opacity || 1.0);
          flat[off + 5] = 0;
          flat[off + 6] = 0;
        }
        const lm = layerManagerRef.current;
        const hasLocalEdit = Boolean(lm.editedSparseTiles(latestBroadcastOp.layerId)?.length);
        const target = lm.drawTarget(latestBroadcastOp.layerId);
        if (target) brushRendererRef.current.stampDabs(
          target,
          flat,
          pts.length,
          payload.color,
          payload.isEraser
        );
        if (target && !hasLocalEdit && !(target instanceof RenderTexture)) lm.syncPingPong(latestBroadcastOp.layerId);
      }

      // Crucial: keep pingPongTexture and thumbnail strictly in sync after remote op is applied!
      layerManagerRef.current.refreshPingPong(latestBroadcastOp.layerId);
      refreshLayerThumbnail(latestBroadcastOp.layerId, true);
      requestRenderRef.current();
    }
  };

  // Remote ops are applied the moment they arrive (no React render in between)
  const opsForUnknownLayersRef = useRef(new Map<string, OpBroadcastPacket[]>());
  useEffect(() => { opsForUnknownLayersRef.current.clear(); }, [canvas?.id]);
  // Layers that arrived: their waiting ops go on now, in order; ones for layers that never came are dropped
  useEffect(() => {
    const waiting = opsForUnknownLayersRef.current;
    if (!waiting.size || !isEngineReady) return;
    for (const [layerId, ops] of [...waiting]) {
      if (layerManagerRef.current?.getLayerItem(layerId)) {
        waiting.delete(layerId);
        ops.forEach((op) => applyRemoteOp(op));
      } else if (!layers.some((l) => l.id === layerId) && Date.now() - (ops[0].timestamp ?? Date.now()) > 15000) {
        waiting.delete(layerId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers, isEngineReady]);
  const applyRemoteOpRef = useRef(applyRemoteOp);
  applyRemoteOpRef.current = applyRemoteOp;
  /** Runs fn once every local stroke / tool edit so far is in the history and tracked for merging */
  const whenLocalCommitsTrackedRef = useRef((fn: () => void) => brush.whenCommitted(() => whenToolCommitsDone(fn)));
  whenLocalCommitsTrackedRef.current = (fn: () => void) => brush.whenCommitted(() => whenToolCommitsDone(fn));
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const queuedOps = pendingRecoveryOpsRef.current;
    const remoteCoalescer = new RemoteStrokeCoalescer();
    const debugHandle = (window as unknown as { __debugPixi?: Record<string, unknown> }).__debugPixi;
    if (debugHandle) debugHandle.remoteCoalescer = remoteCoalescer;
    let processing = false;
    let drawDeferCount = 0;

    const pump = async () => {
      if (processing) return;
      processing = true;
      try {
        while (queuedOps.length > 0 && !cancelled) {
          if (!layerManagerRef.current || !brushRendererRef.current) break;
          if (isReplayingRef.current || lastReplayedCanvasIdRef.current !== canvas?.id) break;
          const manager = layerManagerRef.current;
          // Phase 2.1 Track B: While local brush is actively stroking in multiplayer mode,
          // defer non-active-layer remote tile commits briefly (max 2 frames) so local 1:1 stroke never drops frames.
          if (
            manager.getRenderPipelineMode() === 'multiplayer' &&
            manager.isActivelyDrawing(16) &&
            drawDeferCount < 2 &&
            queuedOps.every((op) => op.opType === 'TILE_PATCH' && op.layerId !== activeLayerRef.current?.id)
          ) {
            drawDeferCount++;
            remoteCoalescer.recordDeferredBatch();
            await new Promise((resolve) => setTimeout(resolve, 16));
            if (cancelled) break;
            continue;
          }
          drawDeferCount = 0;
          const rawBatch = queuedOps.slice();
          const coalesced = remoteCoalescer.coalesceBatch(rawBatch);
          const batch = coalesced.ops;
          const tilesToDecode: TileData[] = [];
          const decodeReqs: Array<{ data: Uint8Array; compression: 'lz4' | 'raw'; w: number; h: number }> = [];
          for (const op of batch) {
            if (op.canvasId !== canvas?.id || wasCheckpointReplayed(op)) continue;
            const payload = op.payload as { tiles?: TileData[] } | undefined;
            if ((op.opType === 'TILE_PATCH' || payload?.tiles) && Array.isArray(payload?.tiles)) {
              for (const t of payload.tiles) {
                if (t && t.compression === 'lz4' && t.width > 0 && t.height > 0) {
                  tilesToDecode.push(t);
                  decodeReqs.push({
                    data: normalizeTileBytes(t.data),
                    compression: 'lz4',
                    w: t.width,
                    h: t.height,
                  });
                }
              }
            }
          }
          let predecoded: WeakMap<TileData, Uint8Array | null> | undefined;
          if (decodeReqs.length > 0) {
            const decoded = await decodeTiles(decodeReqs);
            if (cancelled || !layerManagerRef.current || !brushRendererRef.current) break;
            if (isReplayingRef.current || lastReplayedCanvasIdRef.current !== canvas?.id) break;
            predecoded = new WeakMap();
            for (let i = 0; i < tilesToDecode.length; i++) {
              predecoded.set(tilesToDecode[i], decoded[i] ?? null);
            }
          }
          // A local edit whose tiles are read and whose baseline is synced (a sparse layer drops its
          // backups) but whose commit is still compressing in a worker has neither backups nor a
          // concurrency record yet: a remote tile applied in that window replaced our stroke's
          // pixels wholesale. Wait the few ms until those commits are tracked, then merge 3-way.
          await new Promise<void>((resolve) => whenLocalCommitsTrackedRef.current(resolve));
          if (cancelled || layerManagerRef.current !== manager || manager.isContextLost() || isReplayingRef.current) break;
          queuedOps.splice(0, rawBatch.length);
          for (const op of batch) applyRemoteOpRef.current(op, predecoded);
        }
      } finally {
        processing = false;
      }
    };

    const drain = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (!layerManagerRef.current || !brushRendererRef.current) return;
      // During the initial snapshot/op replay ops stay queued: drawn now, the replay's older
      // tiles would land on top of them afterwards. loadCheckpointAndReplay drains the queue.
      if (isReplayingRef.current || lastReplayedCanvasIdRef.current !== canvas?.id) return;
      const incoming = takeBroadcastOps();
      if (!incoming.length && !queuedOps.length) return;
      queuedOps.push(...incoming);
      void pump();
    };
    const scheduleDrain = () => {
      if (rafId !== null || fallbackTimer !== null) return;
      if (document.hidden) {
        fallbackTimer = setTimeout(drain, 0);
      } else {
        rafId = requestAnimationFrame(drain);
        fallbackTimer = setTimeout(drain, 50);
      }
    };
    drain();
    const unsubscribe = subscribeOps(scheduleDrain);
    return () => {
      cancelled = true;
      unsubscribe();
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas?.id, isEngineReady, subscribeOps]);

  // Animation (CSP style): every animation folder is a track, every child layer a cel, so cels,
  // their pixels and their timing (meta.cel) sync, save and undo like any layer. This viewer's
  // frame, playback, playback range and onion skin stay local.
  useEffect(() => {
    if (!animationEngine) return;
    animationEngine.setFps(animFolder?.meta?.animation?.fps ?? 12);
    animationEngine.setLength(animTimelineLength);
  }, [animationEngine, animFolder?.meta?.animation?.fps, animTimelineLength]);

  // Timeline clicks pick their own layer, so the frame change must not pick one too
  const skipSelectShownRef = useRef(false);
  useEffect(() => {
    const engine = animationEngine;
    if (!engine || !isEngineReady) return;
    const solo = OfflineSessionStore.isOfflineCanvas(canvas?.id);
    const adaptiveResolution = Boolean(canvas && canvas.width * canvas.height >= 2048 * 2048 &&
      (solo || detectConstrainedDevice().isConstrained));
    const playbackFrames = new Map<number, ReturnType<typeof displayLayersFor>>();
    let frameLayers = layersRef.current;
    let frameVisibility = localVisibilityRef.current;
    let frameFolder = animFolderIdRef.current;
    const playbackDisplay = (time: number) => {
      if (!solo) return displayLayersFor(layersRef.current, { time });
      if (frameLayers !== layersRef.current || frameVisibility !== localVisibilityRef.current || frameFolder !== animFolderIdRef.current) {
        playbackFrames.clear();
        frameLayers = layersRef.current;
        frameVisibility = localVisibilityRef.current;
        frameFolder = animFolderIdRef.current;
      }
      const cached = playbackFrames.get(time);
      if (cached) return cached;
      const displayed = displayLayersFor(frameLayers, { time });
      if (playbackFrames.size >= 16) playbackFrames.delete(playbackFrames.keys().next().value!);
      playbackFrames.set(time, displayed);
      return displayed;
    };
    let lastSyncSig = '';
    let lastPrefetchSig = '';
    const buildDisplaySig = (list: ReturnType<typeof displayLayersFor>) => {
      let s = '';
      for (let i = 0; i < list.length; i++) {
        const l = list[i] as LayerModel & { onionTint?: number; renderTransform?: { isIdentity: boolean; a: number; b: number; c: number; d: number; tx: number; ty: number } };
        if (!l.isVisible) continue;
        s += `${l.id}:${l.opacity.toFixed(3)}:${l.onionTint ?? ''}`;
        if (l.renderTransform && !l.renderTransform.isIdentity) {
          const { a, b, c, d, tx, ty } = l.renderTransform;
          s += `@${a.toFixed(3)},${b.toFixed(3)},${c.toFixed(3)},${d.toFixed(3)},${tx.toFixed(1)},${ty.toFixed(1)}`;
        }
        s += '|';
      }
      return s;
    };
    // RAM Proxy (播放預快取): each finished frame kept as one small picture (LRU under 64 MB on
    // phones / 256 MB on desktops), so a frame already seen plays back as a single texture. Keys
    // carry every shown layer's pixel version: an edit (yours or a teammate's) never shows stale.
    const constrainedDevice = detectConstrainedDevice().isConstrained;
    const proxyCache = new AnimationFrameCache<RenderTexture>({
      budgetBytes: ramProxyBudgetBytes({ isConstrained: constrainedDevice }),
      dispose: (rt) => {
        layerManagerRef.current?.releasePlaybackProxyTexture(rt);
        if (!rt.destroyed) rt.destroy(true);
      },
    });
    const debugHandle = (window as unknown as { __debugPixi?: Record<string, unknown> }).__debugPixi;
    if (debugHandle) debugHandle.ramProxy = proxyCache;
    const proxyOn = () => engine.getRamProxyEnabled() && !liveKeyframePreviewRef.current &&
      !layerManagerRef.current?.isWrapAroundEnabled();
    let proxyDims = '';
    const proxySize = () => {
      const app = pixiAppRef.current;
      const size = proxyFrameSize(canvas?.width ?? 1, canvas?.height ?? 1, {
        displayScale: (viewportRef.current?.getState().zoom ?? 1) * (app?.renderer.resolution ?? 1),
        budgetBytes: proxyCache.budgetBytes,
        maxTextureSize: layerManagerRef.current?.maxTextureSize ?? 4096,
        constrained: constrainedDevice,
      });
      const dims = `${size.width}x${size.height}`;
      if (dims !== proxyDims) {
        if (proxyDims) proxyCache.clear(); // zoomed: pictures of the new size from now on
        proxyDims = dims;
      }
      return size;
    };
    const modelSerials = new WeakMap<object, number>();
    let nextModelSerial = 1;
    const serialOf = (o: object) => {
      let s = modelSerials.get(o);
      if (s === undefined) {
        s = nextModelSerial++;
        modelSerials.set(o, s);
      }
      return s;
    };
    let proxySourceFor: LayerModel[] | null = null;
    let proxySourceById = new Map<string, LayerModel>();
    const proxyKeyFor = (displayed: ReturnType<typeof displayLayersFor>, size: { width: number; height: number }) => {
      const lm = layerManagerRef.current!;
      if (proxySourceFor !== layersRef.current) {
        proxySourceFor = layersRef.current;
        proxySourceById = new Map(proxySourceFor.map((l) => [l.id, l]));
      }
      // A changed layer model (blend, mask, effects…) is a new object: a new serial
      const sig = frameSignature(displayed, (l) => `${lm.getLayerVersion(l.id)}.${serialOf(proxySourceById.get(l.id) ?? l)}`);
      return `${size.width}x${size.height}|${lm.getPlaybackProxyContextKey()}|${sig}`;
    };
    const getPlayheadWindow = (anchorFrame: number) => {
      const range = engine.getRange();
      const start = range?.start ?? 0;
      const end = range?.end ?? Math.max(start, engine.getLength() - 1);
      return computeSlidingWindowPlan({
        currentFrame: anchorFrame,
        start,
        end,
        loop: engine.getLoop(),
        constrained: constrainedDevice,
      });
    };
    const captureProxy = (
      frame: number,
      key: string,
      size: { width: number; height: number; bytes: number },
      protectedKeys?: ReadonlySet<string>,
      anchorFrame?: number,
    ) => {
      const lm = layerManagerRef.current;
      if (!lm) return false;
      // Hold-frame dedup: if another frame already produced this exact Unique Picture Key, bind without re-rendering
      if (proxyCache.has(key)) {
        proxyCache.bindFrame(frame, key);
        return true;
      }
      const rt = lm.renderPlaybackProxy(size.width, size.height);
      if (!rt) return false;
      const stored = protectedKeys
        ? proxyCache.putWithWindow(key, rt, size.bytes, protectedKeys, anchorFrame)
        : (proxyCache.usedBytes + size.bytes <= proxyCache.budgetBytes && proxyCache.put(key, rt, size.bytes));
      if (!stored) {
        if (!rt.destroyed && !protectedKeys) {
          lm.releasePlaybackProxyTexture(rt);
          rt.destroy(true);
        }
        return false;
      }
      proxyCache.bindFrame(frame, key);
      return true;
    };
    let publishTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubProxyCache = proxyCache.subscribe(() => {
      if (publishTimer !== null) return;
      publishTimer = setTimeout(() => {
        publishTimer = null;
        engine.setCachedFrames(engine.getRamProxyEnabled() ? proxyCache.cachedFrames() : []);
      }, 120);
    });
    const unsubProxySwitch = engine.onCacheChange(() => {
      if (engine.getRamProxyEnabled() || !proxyCache.size) return;
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
    });
    const show = () => {
      const lm = layerManagerRef.current;
      if (!lm) return;
      const playing = engine.getIsPlaying();
      const displayed = solo && playing && !liveKeyframePreviewRef.current
        ? playbackDisplay(engine.getTime()) : displayLayersFor(layersRef.current);
      let proxied = false;
      if (playing && proxyOn()) {
        const t = engine.getTime();
        const size = proxySize();
        const key = proxyKeyFor(displayed, size);
        const hit = proxyCache.get(key);
        if (hit) {
          proxyCache.bindFrame(t, key);
          lm.setPlaybackProxy(hit);
          proxied = true;
        } else {
          lm.setPlaybackProxy(null);
          const sig = buildDisplaySig(displayed);
          if (sig !== lastSyncSig) {
            lastSyncSig = sig;
            lm.syncLayers(displayed);
          }
          proxyCache.revalidateFrames([t], () => key); // its old picture (before an edit) is freed
          const win = getPlayheadWindow(t);
          const protectedKeys = proxyCache.keysForFrames(win.windowFrames);
          protectedKeys.add(key);
          captureProxy(t, key, size, protectedKeys, t);
          proxied = true;
        }
      }
      if (!proxied) {
        lm.setPlaybackProxy(null);
        const sig = buildDisplaySig(displayed);
        if (!playing || sig !== lastSyncSig) {
          lastSyncSig = sig;
          lm.syncLayers(displayed);
        }
      }
      if (!playing) {
        lastPrefetchSig = '';
        playbackFrames.clear();
        return;
      }
      // The next frames' cels: their compressed tiles are decoded in the workers now, so they are
      // on the GPU when their turn comes (decoding on the spot made a phone drop frames)
      const t = engine.getTime();
      const range = engine.getRange();
      const start = range?.start ?? 0;
      const end = range?.end ?? engine.getLength() - 1;
      const ids = new Set<string>();
      for (let k = 1; k <= ANIM_PREFETCH_FRAMES; k++) {
        if (!engine.getLoop() && t + k > end) break;
        const next = start + (t + k - start) % Math.max(1, end - start + 1);
        for (const l of playbackDisplay(next)) if (l.isVisible) ids.add(l.id);
      }
      const pfSig = [...ids].sort().join(',');
      if (pfSig !== lastPrefetchSig) {
        lastPrefetchSig = pfSig;
        lm.prefetch([...ids]);
      }
    };
    // The cel on screen in the edited track is the layer you draw on (picked on the timeline, or where playback stopped)
    const selectShown = () => {
      if (skipSelectShownRef.current) return;
      const entries = animEntriesRef.current;
      const shown = celLayerOf(entries[entryIndexAt(entries, engine.getTime())]);
      const active = activeLayerRef.current;
      if (!shown || !active) return;
      if (active.id === shown || celOfLayer(layersRef.current, active.id)?.celId === shown) return; // already on it (or inside its cel folder)
      onSelectLayer?.(shown);
    };
    // RAM Proxy in the background: while paused with the timeline open and nobody touching the
    // canvas, idle time renders the next frames into the cache (one per idle slice), then puts
    // the frame being edited back before anything is painted. Known frames are re-checked too.
    let proxyDisposed = false;
    let idleId = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let revalidateCursor = 0;
    let shortIdleSlices = 0;
    let lastInputAt = 0;
    let pointerPressed = false;
    const onInputDown = () => { pointerPressed = true; lastInputAt = performance.now(); };
    const onInputUp = () => { pointerPressed = false; lastInputAt = performance.now(); };
    const onKeyInput = () => { lastInputAt = performance.now(); };
    window.addEventListener('pointerdown', onInputDown, true);
    window.addEventListener('pointerup', onInputUp, true);
    window.addEventListener('pointercancel', onInputUp, true);
    window.addEventListener('keydown', onKeyInput, true);
    type IdleDeadlineLike = { didTimeout: boolean; timeRemaining: () => number };
    const idleApi = window as unknown as {
      requestIdleCallback?: (cb: (d: IdleDeadlineLike) => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const scheduleIdle = (delay: number) => {
      if (proxyDisposed || idleTimer !== null || idleId) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (proxyDisposed) return;
        if (idleApi.requestIdleCallback) idleId = idleApi.requestIdleCallback(idleStep, { timeout: 1500 });
        else idleStep();
      }, delay);
    };
    /** Next idle slice after `delay` ms; the reason is kept for diagnostics (__debugPixi.ramProxyIdle) */
    const idleWait = (reason: string, delay: number) => {
      if (debugHandle) debugHandle.ramProxyIdle = reason;
      scheduleIdle(delay);
    };
    const idleStep = (deadline?: IdleDeadlineLike) => {
      idleId = 0;
      if (proxyDisposed) return;
      const lm = layerManagerRef.current;
      if (!lm || !proxyOn()) return idleWait('off', 1500);
      const busy = engine.getIsPlaying() ? 'playing' : engine.isFlipping() ? 'flipping'
        : !animTimelineOpenRef.current ? 'timeline-closed' : document.hidden ? 'hidden'
        : pointerPressed || performance.now() - lastInputAt < 1200 ? 'input'
        : lm.isActivelyDrawing(1500) ? 'drawing' : lm.isHydrating() ? 'hydrating' : '';
      if (busy) return idleWait(busy, 700);
      // Short idle slices (the page is lively): wait a few, then render one frame anyway
      if (deadline && !deadline.didTimeout && deadline.timeRemaining() < 6 && shortIdleSlices < 3) {
        shortIdleSlices++;
        return idleWait('short-idle', 120);
      }
      shortIdleSlices = 0;
      const size = proxySize();
      proxyCache.trimFrames(engine.getLength());
      const known = proxyCache.knownFrames();
      if (known.length) {
        const batch: number[] = [];
        for (let i = 0; i < Math.min(8, known.length); i++) batch.push(known[(revalidateCursor + i) % known.length]);
        revalidateCursor = (revalidateCursor + batch.length) % known.length;
        proxyCache.revalidateFrames(batch, (f) => proxyKeyFor(playbackDisplay(f), size));
      }
      const range = engine.getRange();
      const start = range?.start ?? 0;
      const end = range?.end ?? engine.getLength() - 1;
      if (end <= start) return idleWait('single-frame', 1500);
      const anchor = engine.getTime();
      const winPlan = computeSlidingWindowPlan({
        currentFrame: anchor,
        start,
        end,
        loop: engine.getLoop(),
        constrained: constrainedDevice,
        maxUniquePictures: Math.max(2, Math.floor(proxyCache.budgetBytes / Math.max(1, size.bytes))),
        isCached: (f) => proxyCache.isFrameCached(f),
        limit: 1,
      });
      const inSlidingWindow = winPlan.prefetchOrder.length > 0;
      const next = inSlidingWindow
        ? winPlan.prefetchOrder[0]
        : prerenderOrder(anchor, start, end, true, 1, (f) => proxyCache.isFrameCached(f))[0];
      if (next === undefined) return idleWait('all-cached', 1000);
      const displayed = playbackDisplay(next);
      const key = proxyKeyFor(displayed, size);
      if (proxyCache.has(key)) {
        proxyCache.bindFrame(next, key); // a held cel: same picture as a frame already cached
        return idleWait('shared', 16);
      }
      const protectedKeys = proxyCache.keysForFrames(winPlan.windowFrames);
      if (inSlidingWindow) protectedKeys.add(key);
      if (!inSlidingWindow && proxyCache.usedBytes + size.bytes > proxyCache.budgetBytes) return idleWait('full', 2000);
      const t0 = performance.now();
      lm.syncLayers(displayed);
      const ok = captureProxy(next, key, size, inSlidingWindow ? protectedKeys : undefined, anchor);
      show(); // the frame being edited again, before the next paint
      if (!ok) return idleWait('full', 2000);
      idleWait('rendered', performance.now() - t0 > 40 ? 250 : 30);
    };
    scheduleIdle(1000);
    let prevPlayFrame = engine.getTime();
    let lastPlaybackAt = 0;
    let slowFrames = 0;
    let reducedPreview = false;
    const playableAudioItems = () =>
      audioLayersRef.current
        .filter((l) => l.isVisible && l.meta?.audio)
        .map((l) => ({ layerId: l.id, meta: normalizeAudioTrackMeta(l.meta!.audio) }));
    const unsubFrame = engine.onFrameChange((t, byUser) => {
      show();
      if (cameraPreviewActiveRef.current) syncCameraPreviewViewportRef.current(t);
      if (engine.getIsPlaying()) {
        if (adaptiveResolution && !reducedPreview) {
          const now = performance.now();
          const slow = lastPlaybackAt && !byUser && now - lastPlaybackAt > 1600 / engine.getFps();
          slowFrames = slow ? slowFrames + 1 : Math.max(0, slowFrames - 1);
          lastPlaybackAt = now;
          if (slowFrames >= 3) {
            reducedPreview = true;
            setPlaybackResolutionRef.current(true);
          }
        }
        // Re-sync local audio on loop wrap or user seek during playback
        if (t < prevPlayFrame || byUser) {
          void audioPlayerRef.current?.startPlayback(playableAudioItems(), t, engine.getFps(), engine.getRange()?.end);
        }
        prevPlayFrame = t;
      } else {
        workspaceRuntimeStore.setAnimFrame(t);
        if (byUser) {
          selectShown();
          if (audioScrubEnabledRef.current) {
            void audioPlayerRef.current?.scrubFrame(playableAudioItems(), t, engine.getFps());
          }
        }
      }
    });
    const unsubPlay = engine.onPlaybackStateChange((playing) => {
      layerManagerRef.current?.setThumbnailsPaused(playing);
      prevPlayFrame = engine.getTime();
      if (playing) {
        void audioPlayerRef.current?.startPlayback(
          playableAudioItems(),
          engine.getTime(),
          engine.getFps(),
          engine.getRange()?.end
        );
      } else {
        audioPlayerRef.current?.stopPlayback();
        if (reducedPreview) setPlaybackResolutionRef.current(false);
        lastPlaybackAt = 0;
        slowFrames = 0;
        reducedPreview = false;
        lastSyncSig = '';
        workspaceRuntimeStore.setAnimFrame(engine.getTime());
      }
      show();
      // Navigator / mirror view: one redraw for the frame playback stopped on
      if (!playing && navigatorPendingRef.current) notifyNavigatorDirty();
      if (cameraPreviewActiveRef.current) syncCameraPreviewViewportRef.current(engine.getTime());
      if (!playing) selectShown();
    });
    return () => {
      unsubFrame();
      unsubPlay();
      if (reducedPreview) setPlaybackResolutionRef.current(false);
      proxyDisposed = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (idleId) idleApi.cancelIdleCallback?.(idleId);
      if (publishTimer !== null) clearTimeout(publishTimer);
      window.removeEventListener('pointerdown', onInputDown, true);
      window.removeEventListener('pointerup', onInputUp, true);
      window.removeEventListener('pointercancel', onInputUp, true);
      window.removeEventListener('keydown', onKeyInput, true);
      unsubProxyCache();
      unsubProxySwitch();
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
      engine.setCachedFrames([]);
      if (debugHandle?.ramProxy === proxyCache) delete debugHandle.ramProxy;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationEngine, isEngineReady]);

  // Picking a cel in the layer panel (or adding one) moves the timeline to it
  useEffect(() => {
    const engine = animationEngine;
    if (!engine || !activeLayer || engine.getIsPlaying()) return;
    const cel = celOfLayer(layers, activeLayer.id);
    if (!cel) return;
    const entries = celEntriesOf(layers, cel.folderId);
    if (celLayerOf(entries[entryIndexAt(entries, engine.getTime())]) === cel.celId) return;
    const i = entries.findIndex((e) => e.id === cel.celId);
    if (i < 0) return;
    skipSelectShownRef.current = true;
    engine.goTo(entryStart(entries, i));
    skipSelectShownRef.current = false;
  }, [activeLayer?.id, animationEngine, animTrackKey]);

  /** The entry of the edited track at the frame on screen */
  const currentAnimEntry = () => {
    const i = entryIndexAt(animEntries, animationEngine?.getTime() ?? 0);
    return { index: i, entry: animEntries[i] as (typeof animEntries)[number] | undefined };
  };
  /** CSP numbers cels 1, 2, 3…: the next number not used yet */
  const nextCelName = () => {
    const used = new Set(animEntries.map((e) => e.label));
    let n = animEntries.filter((e) => e.ref === undefined).length + 1;
    while (used.has(String(n))) n++;
    return String(n);
  };
  const canAddCel = (folder: LayerModel | null) => Boolean(folder && !isGuest && !isCanvasViewer && folderAccess.canAdd(folder));
  const createAnimationFolder = async () => {
    if (!onCreateLayer || canvasBusyLock.isLocked()) return;
    const fps = animationEngine?.getFps() ?? 12; // a new track plays at the same speed as the others
    const folder = await onCreateLayer(`動畫 ${animFolders.length + 1}`, 'normal', 'group', null, null, { meta: { animation: { fps } }, select: false });
    if (folder) await onCreateLayer('1', 'normal', 'raster', folder.id, folder.id);
  };
  // 順移 (ripple): on, a new / deleted cel moves everything after it; off (the default, as in CSP),
  // its neighbours give or take the frames so later cels keep their timing. A viewer's own setting.
  const [animRipple, setAnimRipple] = useState(() => {
    try {
      return localStorage.getItem('atelier_anim_ripple') === '1';
    } catch {
      return false;
    }
  });
  // Cels copied on the timeline (Ctrl+C), with where they sat relative to the first one
  const animClipboardRef = useRef<{
    folderId: string;
    cels: Array<{ id: string; ref?: string; blank?: boolean; isGroup: boolean; offset: number; hold: number }>;
  } | null>(null);
  const toggleAnimRipple = () => {
    setAnimRipple((on) => {
      try { localStorage.setItem('atelier_anim_ripple', on ? '0' : '1'); } catch { /* not remembered */ }
      return !on;
    });
  };
  /**
   * Without ripple a new cel (right after the current one) takes its frames from its neighbours,
   * as in CSP: it starts on the playhead and runs up to the next cel (on a cel's first frame, one
   * frame later), else it takes one frame of the next cel. Returns the new cel's hold, or null when
   * there is no room (it then ripples after all).
   */
  const roomWithoutRipple = (): number | null => {
    const { index, entry } = currentAnimEntry();
    if (!entry || !animationEngine) return null;
    const split = celInsertAt(animEntries, animationEngine.getTime());
    const cur = entryLayer(entry.id);
    if (split && cur && canManageLayer(cur)) {
      setEntryHold(entry.id, split.keep);
      return split.hold;
    }
    const next = animEntries[index + 1];
    const nextLayer = entryLayer(next?.id);
    if (next && next.hold > 1 && nextLayer && canManageLayer(nextLayer)) {
      setEntryHold(next.id, next.hold - 1);
      return 1;
    }
    warn('前後沒有可以借的格數（或是別人的格），後面的格往後移。', 3000);
    return null;
  };
  /** Builds meta for a newly created cel, inheriting the folder/source cel palette color tag (CSP-style). */
  const buildNewCelMeta = (
    folder: LayerModel,
    sourceLayer: LayerModel | null | undefined,
    celMeta?: LayerMeta['cel'] | null,
  ): LayerMeta | null => {
    const byId = new Map(layersRef.current.map((l) => [l.id, l]));
    const inherited = resolveInheritedCelColorMeta(folder, sourceLayer, byId);
    const meta: LayerMeta = { ...inherited };
    if (celMeta && Object.keys(celMeta).length > 0) meta.cel = celMeta;
    return Object.keys(meta).length > 0 ? meta : null;
  };
  /** Syncs personal local palette color override to newly created cel layers in online personal mode */
  const mirrorPersonalCelColor = (createdIds: string[], folder: LayerModel, sourceLayer?: LayerModel | null) => {
    if (isOffline || paletteColorMode !== 'personal' || createdIds.length === 0) return;
    const byId = new Map(layersRef.current.map((l) => [l.id, l]));
    const localColor =
      (sourceLayer ? localPaletteColors[sourceLayer.id] : undefined) ??
      resolveEffectivePaletteColor(folder.id, byId, { displayMode: 'personal', localOverrides: localPaletteColors }).color;
    if (!localColor) return;
    setColorPreferences((prev) => ({
      ...prev,
      values: { ...prev.values, localPaletteColors: updateColorOverrides(prev.values.localPaletteColors, createdIds, localColor) },
    }));
  };
  /** The meta of a cel inserted after the current one, holding `hold` frames (default 1) */
  const insertedCelMeta = (hold: number | null) => (hold && hold > 1 ? { cel: { hold } } : null);
  /**
   * CSP 動畫膠片: a cel folder with the same folders and layers as `template` (empty), so a cel made
   * of line art / colour / shadow layers stays one cel on one track. Drawing goes on in the copy of
   * the layer that was active.
   */
  const createCelLike = async (template: LayerModel, name: string, after: string, folderId: string, meta: LayerMeta | null) => {
    const all = layersRef.current;
    const root = await createLayerWithUndo(name, template.blendMode, 'group', after, folderId, { meta, select: false });
    if (!root) return null;
    const copies = new Map<string, string>([[template.id, root.id]]);
    let last = root.id;
    let drawable: string | null = null;
    const copyInto = async (fromId: string, toId: string, depth: number): Promise<void> => {
      if (depth > 8) return;
      const kids = all.filter((l) => l.parentId === fromId).sort((a, b) => a.sortOrder - b.sortOrder);
      for (const k of kids) {
        const group = k.layerType === 'group' || k.layerType === 'folder';
        const type: LayerType | null = group ? 'group' : k.layerType === 'raster' || k.layerType === 'vector' ? k.layerType : null;
        if (!type) continue; // masks, text and adjustment layers are not part of the drawing structure
        const childMeta: LayerMeta = {};
        if (k.meta?.paletteColor) childMeta.paletteColor = k.meta.paletteColor;
        if (k.meta?.layerColor?.enabled) childMeta.layerColor = k.meta.layerColor;
        const made = await createLayerWithUndo(k.name, k.blendMode, type, last, toId, {
          meta: Object.keys(childMeta).length > 0 ? childMeta : null,
          select: false,
        });
        if (!made) return;
        copies.set(k.id, made.id);
        last = made.id;
        if (!group) drawable = made.id;
        if (k.opacity !== made.opacity || k.isVisible !== made.isVisible) await onUpdateLayerProps?.(made.id, { opacity: k.opacity, isVisible: k.isVisible });
        if (group) await copyInto(k.id, made.id, depth + 1);
      }
    };
    await copyInto(template.id, root.id, 0);
    onSelectLayer?.(copies.get(activeLayerRef.current?.id ?? '') ?? drawable ?? root.id);
    return root;
  };
  const addAnimationFrame = async () => {
    if (!onCreateLayer || !animFolder) return;
    if (!canAddCel(animFolder)) return warn('這個動畫資料夾沒有共用，只有建立者能加格。');
    const time = animationEngine?.getTime() ?? 0;
    const folderId = animFolder.id;
    // A folder cel (the one on screen, else the last one) is copied as a whole structure
    const here = currentAnimEntry().entry;
    const templateId = celLayerOf(here ?? animEntries[animEntries.length - 1]);
    const sourceLayer = templateId ? layersRef.current.find((l) => l.id === templateId) : undefined;
    const template = sourceLayer && sourceLayer.layerType === 'group' && sourceLayer.meta?.cel?.ref === undefined ? sourceLayer : undefined;
    const make = async (after: string, hold: number | null) => {
      const meta = buildNewCelMeta(animFolder, sourceLayer, hold && hold > 1 ? { hold } : null);
      const created = template
        ? await createCelLike(template, nextCelName(), after, folderId, meta)
        : await createLayerWithUndo(nextCelName(), 'normal', 'raster', after, folderId, { meta });
      if (created) mirrorPersonalCelColor([created.id], animFolder, sourceLayer);
      return created;
    };
    if (animEntries.length > 0 && time >= trackLength(animEntries)) {
      // Past the end of the track: the new cel goes on that frame and the last drawing holds until it
      const created = await make(animEntries[animEntries.length - 1].id, null);
      if (!created) return;
      await waitForLayerModels([created.id]);
      const others = celEntriesOf(layersRef.current, folderId).filter((e) => e.id !== created.id);
      commitAnimationPlacement(folderId, placeEntries(others, new Map([[created.id, time]]), [{ id: created.id, hold: 1 }]));
      return;
    }
    const after = here?.id ?? animEntries[animEntries.length - 1]?.id ?? folderId;
    const hold = animRipple ? null : roomWithoutRipple();
    await make(after, hold);
  };
  const duplicateAnimationFrame = async () => {
    const src = currentAnimEntry().entry;
    const srcLayer = src && layersRef.current.find((l) => l.id === src.id);
    const srcItem = srcLayer && layerManagerRef.current?.getLayerItem(srcLayer.id);
    const te = tileEngineRef.current;
    const lm = layerManagerRef.current;
    if (!onCreateLayer || !animFolder || !canAddCel(animFolder)) return;
    if (!src || src.ref !== undefined || src.isGroup || !srcLayer || !srcItem || !te || !lm) return warn('只能複製一般的格（重複格用「重複使用」；影格資料夾請複製裡面的圖層）。');
    const copyCoords = lm.occupiedTiles(srcLayer.id) ?? te.getAllTileCoords();
    const tiles = copyCoords.length ? await tilesAsync(lm, srcLayer.id, copyCoords) : [];
    const hold = animRipple ? src.hold : roomWithoutRipple();
    const meta = buildNewCelMeta(animFolder, srcLayer, hold && hold > 1 ? { hold } : null);
    const created = await onCreateLayer(nextCelName(), srcLayer.blendMode, 'raster', src.id, animFolder.id, { meta });
    const item = created && (await waitForLayerItem(created.id));
    if (!created || !item) return;
    mirrorPersonalCelColor([created.id], animFolder, srcLayer);
    if (tiles.length) lm.applyTiles(created.id, tiles);
    recordLayerCreation(created, tiles);
    commitTilePatch(created.id, tiles, false, '動畫：複製影格');
  };
  /** Shows a cel again without copying it (an empty group pointing at it: editing the cel changes every repeat) */
  const reuseAnimationCel = async (celId: string) => {
    const target = layersRef.current.find((l) => l.id === celId);
    if (!onCreateLayer || !animFolder || !target || !canAddCel(animFolder)) return;
    const after = currentAnimEntry().entry?.id ?? animEntries[animEntries.length - 1]?.id ?? animFolder.id;
    const hold = animRipple ? null : roomWithoutRipple();
    const meta = buildNewCelMeta(animFolder, target, { ref: celId, ...(hold && hold > 1 ? { hold } : {}) });
    const created = await createLayerWithUndo(`↻ ${target.name}`, 'normal', 'group', after, animFolder.id, { meta });
    if (created) mirrorPersonalCelColor([created.id], animFolder, target);
  };
  /**
   * A blank frame: an empty group with ref '' (no textures), so this track shows nothing there, in
   * playback and in exported files alike. Placed like a new cel (at the playhead, or past the end).
   */
  const addBlankAnimationFrame = async () => {
    if (!onCreateLayer || !animFolder) return;
    if (!canAddCel(animFolder)) return warn('這個動畫資料夾沒有共用，只有建立者能加格。');
    const folderId = animFolder.id;
    const time = animationEngine?.getTime() ?? 0;
    const blankMeta = (hold: number | null): LayerMeta => ({ cel: { ref: '', ...(hold && hold > 1 ? { hold } : {}) } });
    if (animEntries.length > 0 && time >= trackLength(animEntries)) {
      const created = await createLayerWithUndo(BLANK_CEL_NAME, 'normal', 'group', animEntries[animEntries.length - 1].id, folderId, { meta: blankMeta(null) });
      if (!created) return;
      await waitForLayerModels([created.id]);
      const others = celEntriesOf(layersRef.current, folderId).filter((e) => e.id !== created.id);
      commitAnimationPlacement(folderId, placeEntries(others, new Map([[created.id, time]]), [{ id: created.id, hold: 1 }]));
      return;
    }
    const after = currentAnimEntry().entry?.id ?? animEntries[animEntries.length - 1]?.id ?? folderId;
    const hold = animRipple ? null : roomWithoutRipple();
    await createLayerWithUndo(BLANK_CEL_NAME, 'normal', 'group', after, folderId, { meta: blankMeta(hold) });
  };
  const entryLayer = (id: string | undefined) => (id ? layersRef.current.find((l) => l.id === id) : undefined);
  const setEntryHold = (entryId: string | undefined, hold: number) => {
    const layer = entryLayer(entryId);
    if (!layer) return;
    if (!canManageLayer(layer)) return warn('這一格是其他畫師的，只有他能改停留格數。');
    onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, cel: { ...layer.meta?.cel, hold } } });
  };
  const setAnimationHold = (hold: number) => setEntryHold(currentAnimEntry().entry?.id, hold);
  const holdOfLayer = (l: LayerModel) => Math.max(1, Math.min(MAX_HOLD, Math.round(Number(l.meta?.cel?.hold) || 1)));
  /** Layers just created through onCreateLayer reach layersRef a render later */
  const waitForLayerModels = async (ids: string[]) => {
    for (let i = 0; i < 80 && !ids.every((id) => layersRef.current.some((l) => l.id === id)); i++) await new Promise((r) => setTimeout(r, 50));
  };
  /**
   * Sends a Krita-style placement (placeEntries) of a track: the order of its cels and the holds
   * that put them on their frames. `joining` cels come from another track and join the folder
   * first; `alsoHolds` are hold changes elsewhere (the track they left). Returns false, changing
   * nothing, when another painter's cel would have to change.
   */
  const commitAnimationPlacement = (
    folderId: string,
    placed: Array<{ id: string; hold: number }>,
    joining: LayerModel[] = [],
    alsoHolds: Array<{ id: string; hold: number }> = []
  ): boolean => {
    const ls = layersRef.current;
    const before = celEntriesOf(ls, folderId);
    const changes = [...placed, ...alsoHolds].filter((p) => {
      const l = entryLayer(p.id);
      return !l || holdOfLayer(l) !== p.hold;
    });
    if (changes.some((p) => !entryLayer(p.id) || !canManageLayer(entryLayer(p.id)!))) {
      warn('這樣放會改到其他畫師的格的停留格數，請換個位置。', 3000);
      return false;
    }
    const holdMeta = (l: LayerModel, hold: number) => ({ ...l.meta, cel: { ...l.meta?.cel, hold } });
    const changed = new Map(changes.map((c) => [c.id, c.hold]));
    const joiningIds = new Set(joining.map((l) => l.id));
    // The server keeps a folder's content right below it: cels join the folder before the new order is sent
    const joined = Promise.all(joining.map((l) => onUpdateLayerProps?.(l.id, {
      parentId: folderId,
      ...(changed.has(l.id) ? { meta: holdMeta(l, changed.get(l.id)!) } : {}),
    })));
    const order = placed.map((p) => p.id);
    if (joining.length || order.join() !== before.map((e) => e.id).join()) {
      const ascending = [...ls].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id);
      const placing = new Set(order);
      const rest = ascending.filter((id) => !placing.has(id));
      // Where the track's cels sit now (an empty folder: right below the folder)
      const lowest = Math.min(...before.map((e) => ascending.indexOf(e.id)).filter((i) => i >= 0));
      const pos = Math.max(0, Number.isFinite(lowest) ? ascending.slice(0, lowest).filter((id) => !placing.has(id)).length : rest.indexOf(folderId));
      rest.splice(pos, 0, ...order);
      void joined.then(() => onReorderLayer?.(order[0], (pos + 1) * 10, rest));
    }
    for (const c of changes) {
      if (joiningIds.has(c.id)) continue;
      const l = entryLayer(c.id)!;
      onUpdateLayerProps?.(l.id, { meta: holdMeta(l, c.hold) });
    }
    return true;
  };
  /** Drag and drop on the timeline: the cels move `delta` frames (into another track too); every other cel keeps its frames */
  const placeAnimationEntries = (entryIds: string[], folderId: string, delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const moving = entryIds.map((id) => entryLayer(id)).filter((l): l is LayerModel => Boolean(l?.parentId));
    const target = ls.find((l) => l.id === folderId);
    if (!moving.length || !target) return;
    if (moving.some((l) => !canManageLayer(l))) return warn('選取的格裡有其他畫師的，不能移動。');
    const fromId = moving[0].parentId!;
    if (moving.some((l) => l.parentId !== fromId)) return;
    const crossing = fromId !== folderId;
    if (crossing) {
      if (!canAddCel(target)) return warn('那個動畫資料夾沒有共用，不能把格移過去。');
      for (const l of moving) {
        // A reuse only points inside its own folder
        if (l.meta?.cel?.ref && !entryIds.includes(l.meta.cel.ref)) return warn('重複格只能在同一軌裡移動（或和它重複的那張一起移）。');
        if (celEntriesOf(ls, fromId).some((e) => e.ref === l.id && !entryIds.includes(e.id))) return warn('有一張在原本那一軌被重複使用中，請先刪掉那些重複格（或一起選取）再移到別軌。');
      }
    }
    const from = celEntriesOf(ls, fromId);
    const startOf = new Map(from.map((e, i) => [e.id, entryStart(from, i)]));
    const ids = new Set(moving.map((l) => l.id));
    const starts = new Map(moving.map((l) => [l.id, Math.max(0, (startOf.get(l.id) ?? 0) + delta)]));
    let ok: boolean;
    if (!crossing) {
      ok = commitAnimationPlacement(folderId, placeEntries(from, starts));
    } else {
      // The track they leave keeps its other cels on their frames (the drawing before a gap holds on)
      const left = from.filter((e) => !ids.has(e.id));
      const leftPlaced = placeEntries(left, new Map(left.map((e) => [e.id, startOf.get(e.id)!])));
      const added = from.filter((e) => ids.has(e.id)).map((e) => ({ id: e.id, hold: e.hold }));
      ok = commitAnimationPlacement(folderId, placeEntries(celEntriesOf(ls, folderId), starts, added), moving, leftPlaced);
    }
    if (!ok) return;
    const first = moving[0];
    onSelectLayer?.(celLayerOf(from.find((e) => e.id === first.id)) ?? first.id);
  };
  /** Ctrl+C on the timeline: the cels, and where they sat relative to the first one */
  const copyAnimationEntries = (folderId: string, entryIds: string[]) => {
    const entries = celEntriesOf(layersRef.current, folderId);
    const picked = entries.map((e, i) => ({ e, start: entryStart(entries, i) })).filter(({ e }) => entryIds.includes(e.id));
    if (!picked.length) return;
    animClipboardRef.current = {
      folderId,
      cels: picked.map(({ e, start }) => ({ id: e.id, ref: e.ref, blank: e.blank, isGroup: e.isGroup, offset: start - picked[0].start, hold: e.hold })),
    };
    warn(`已複製 ${picked.length} 格`, 1500);
  };
  /** Ctrl+V on the timeline: new copies of the copied cels, the first on `frame` (a repeat stays a repeat of the same drawing) */
  const pasteAnimationEntries = async (folderId: string, frame: number) => {
    const clip = animClipboardRef.current;
    const folder = layersRef.current.find((l) => l.id === folderId);
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!clip) return warn('先在時間軸選格子按 Ctrl+C', 2000);
    if (!onCreateLayer || !folder || !lm || !te) return;
    if (!canAddCel(folder)) return warn('這個動畫資料夾沒有共用，只有建立者能加格。');
    const existing = celEntriesOf(layersRef.current, folderId);
    const usedNames = new Set(existing.map((e) => e.label));
    let n = existing.filter((e) => e.ref === undefined).length + 1;
    const nextName = () => {
      while (usedNames.has(String(n))) n++;
      usedNames.add(String(n));
      return String(n);
    };
    const made: Array<{ id: string; start: number; hold: number }> = [];
    let skipped = 0;
    for (const c of clip.cels) {
      const after = celEntriesOf(layersRef.current, folderId).at(-1)?.id ?? folderId; // the placement below sorts them out
      if (c.blank) {
        // A blank frame pastes as a blank frame, into any track
        const layer = await createLayerWithUndo(BLANK_CEL_NAME, 'normal', 'group', after, folderId, { meta: { cel: { ref: '', hold: c.hold } }, select: false });
        if (layer) made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
        continue;
      }
      if (c.ref !== undefined) {
        const target = c.ref ? layersRef.current.find((l) => l.id === c.ref) : undefined;
        if (clip.folderId !== folderId || !target) {
          skipped++;
          continue;
        }
        const layer = await createLayerWithUndo(`↻ ${target.name}`, 'normal', 'group', after, folderId, { meta: { cel: { ref: c.ref, hold: c.hold } }, select: false });
        if (layer) made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
        continue;
      }
      const src = layersRef.current.find((l) => l.id === c.id);
      if (!src || c.isGroup) {
        skipped++;
        continue;
      }
      const coords = lm.occupiedTiles(src.id) ?? te.getAllTileCoords();
      const tiles = coords.length ? await tilesAsync(lm, src.id, coords) : [];
      const layer = await onCreateLayer(nextName(), src.blendMode, 'raster', after, folderId, { meta: { cel: { hold: c.hold } }, select: false });
      const item = layer && (await waitForLayerItem(layer.id));
      if (!layer || !item) continue;
      if (tiles.length) lm.applyTiles(layer.id, tiles);
      recordLayerCreation(layer, tiles);
      commitTilePatch(layer.id, tiles, false, '動畫：貼上影格');
      made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
    }
    if (skipped) warn(`影格資料夾，以及貼到別軌的重複格不能貼上：略過 ${skipped} 格`, 3000);
    if (!made.length) return;
    await waitForLayerModels(made.map((m) => m.id));
    const madeIds = new Set(made.map((m) => m.id));
    const others = celEntriesOf(layersRef.current, folderId).filter((e) => !madeIds.has(e.id));
    commitAnimationPlacement(folderId, placeEntries(others, new Map(made.map((m) => [m.id, m.start])), made));
    onSelectLayer?.(made[0].id);
  };
  const deleteAnimationFrame = async () => {
    const { index, entry } = currentAnimEntry();
    const layer = entryLayer(entry?.id);
    const folderId = animFolder?.id;
    if (!canvas || !folderId || !entry || !layer || animEntries.length <= 1) return;
    if (!canManageLayer(layer)) return warn('這一格是其他畫師的，不能刪除。');
    const repeats = animEntries.filter((e) => e.ref === entry.id).length;
    const note = repeats ? `\n有 ${repeats} 個重複格用到這張，刪掉後它們會變空白。` : '';
    if (!(await atelierConfirm(`刪除第 ${index + 1} 張「${entry.label}」？房間裡所有人都會少這一張。${note}`, { tone: 'danger' }))) return;
    if (!containerRef.current || canvasMetaRef.current?.id !== canvas.id || userRef.current?.id !== user?.id) return;
    const liveFolder = entryLayer(folderId);
    const liveLayer = entryLayer(entry.id);
    if (!liveFolder || !isAnimationFolder(liveFolder) || !liveLayer || !canManageLayerRef.current(liveLayer)) return;
    const liveEntries = celEntriesOf(layersRef.current, folderId);
    const liveIndex = liveEntries.findIndex((e) => e.id === entry.id);
    if (liveIndex < 0 || liveEntries.length <= 1) return;
    if (!animRipple) {
      // Its frames go to the cel before (or after) it, so the cels after it keep their timing
      const heir = [liveEntries[liveIndex - 1], liveEntries[liveIndex + 1]].find((e) => {
        const candidate = entryLayer(e?.id);
        return candidate && canManageLayerRef.current(candidate);
      });
      if (heir) setEntryHold(heir.id, Math.min(MAX_HOLD, heir.hold + liveEntries[liveIndex].hold));
      else warn('前後的格是別人的，沒辦法接手格數：後面的格往前移。', 3000);
    }
    void deleteLayerWithUndo(entry.id);
  };
  const moveAnimationFrame = (direction: -1 | 1) => {
    const { index, entry } = currentAnimEntry();
    const other = animEntries[index + direction];
    const layer = entryLayer(entry?.id);
    if (!entry || !other || !layer) return;
    if (!canManageLayer(layer)) return warn('這一格是其他畫師的，不能移動。');
    const ascending = [...layersRef.current].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id);
    const i = ascending.indexOf(entry.id);
    const j = ascending.indexOf(other.id);
    [ascending[i], ascending[j]] = [ascending[j], ascending[i]];
    onReorderLayer?.(entry.id, (j + 1) * 10, ascending);
  };
  const toggleAnimationShared = () => {
    if (!animFolder || !canManageLayer(animFolder)) return;
    const animation = { fps: 12, ...animFolder.meta?.animation };
    onUpdateLayerProps?.(animFolder.id, { meta: { ...animFolder.meta, animation: { ...animation, shared: !animation.shared } } });
  };
  const setAnimationFps = (fps: number) => {
    if (animFolder && canManageLayer(animFolder)) onUpdateLayerProps?.(animFolder.id, { meta: { ...animFolder.meta, animation: { ...animFolder.meta?.animation, fps } } });
  };
  /** Move an entire animation folder clip (or the whole unsplit animation folder) horizontally on the timeline */
  const moveAnimationTrackClip = (folderId: string, clipIndex: number, delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planMoveTrackClip(entries, clipIndex, delta);
    if (!plan) return;
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法整體移動。');
      }
    }
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      const nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
      else delete nextCel.gapBefore;
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  /** Batch-shift multiple selected clips on the same animation track */
  const batchMoveAnimationTrackClips = (folderId: string, clipIndices: number[], delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planBatchMoveTrackClips(entries, clipIndices, delta);
    if (!plan) return;
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法整體移動。');
      }
    }
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      const nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
      else delete nextCel.gapBefore;
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  /** Non-destructively trim the start or end edge of a track clip */
  const trimAnimationTrackClip = (folderId: string, clipIndex: number, edge: 'start' | 'end', delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planTrimTrackClip(entries, clipIndex, edge, delta);
    if (!plan) return;
    for (const u of plan.entryUpdates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法修剪片段。');
      }
    }
    for (const u of plan.entryUpdates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      const nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.hold !== undefined) nextCel.hold = u.hold;
      if (u.gapBefore !== undefined) {
        if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
        else delete nextCel.gapBefore;
      }
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  /** Capture a 480px PNG preview of the current canvas for a storyboard cut thumbnail */
  const captureCanvasForStoryboard = useCallback(async (): Promise<string | null> => {
    const lm = layerManagerRef.current;
    if (!lm) return null;
    try {
      return await lm.getCanvasThumbnailAsync(480, { mimeType: 'image/png' });
    } catch {
      return null;
    }
  }, []);
  /** One-click apply Storyboard cuts to Timeline (Shot Markers + Animation Folder clips + optional rough sketches) */
  const applyStoryboardToTimeline = async (
    doc: StoryboardDocument,
    opts: { importSketches: boolean; replaceMarkers: boolean },
  ) => {
    if (!canvas || !onCreateLayer || doc.cuts.length === 0 || canvasBusyLock.isLocked()) return;
    const plan = planApplyStoryboardToTimeline(doc);
    const busy = canvasBusyLock.acquire({
      reason: 'image-import',
      messageKey: 'imageImport',
      progress: 5,
      detail: `0/${plan.clips.length}`,
      timeoutMs: 30_000,
    });
    try {
      const folderMeta: LayerMeta = {
        animation: {
          fps: plan.fps,
          length: plan.totalFrames,
          ...(opts.replaceMarkers ? { labels: plan.labels } : {}),
        },
      };
      const folder = await onCreateLayer(
        `${t.storyboard.openPanel} (${plan.clips.length})`,
        'normal',
        'group',
        null,
        null,
        { meta: folderMeta, select: false },
      );
      if (!folder) return;

      let prevId: string | null = folder.id;
      const stampedJobs: Promise<unknown>[] = [];
      for (let i = 0; i < plan.clips.length; i++) {
        const clip = plan.clips[i];
        busy.update({
          progress: Math.round(((i + 0.4) / plan.clips.length) * 90) + 5,
          detail: `${clip.cutNumber} (${i + 1}/${plan.clips.length})`,
        });
        const celMeta: LayerMeta = {
          cel: {
            hold: clip.durationFrames,
            ...(i > 0 ? { clipBreak: true } : {}),
            ...(clip.note ? { note: clip.note } : {}),
          },
          ...(clip.colorTag ? { paletteColor: clip.colorTag } : {}),
        };
        const created = await onCreateLayer(
          clip.cutNumber,
          'normal',
          'raster',
          prevId,
          folder.id,
          { meta: celMeta, select: i === 0 },
        );
        if (!created) continue;
        prevId = created.id;

        if (opts.importSketches && clip.thumbnailDataUrl) {
          const item = await waitForLayerItem(created.id);
          if (item && layerManagerRef.current) {
            const img = await new Promise<HTMLImageElement | null>((resolve) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => resolve(null);
              el.src = clip.thumbnailDataUrl!;
            });
            if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
              const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
              const drawW = Math.max(1, Math.round(img.naturalWidth * scale));
              const drawH = Math.max(1, Math.round(img.naturalHeight * scale));
              const off = document.createElement('canvas');
              off.width = drawW;
              off.height = drawH;
              const ctx = off.getContext('2d');
              if (ctx) {
                ctx.drawImage(img, 0, 0, drawW, drawH);
                const x = Math.max(0, Math.round((canvas.width - drawW) / 2));
                const y = Math.max(0, Math.round((canvas.height - drawH) / 2));
                stampedJobs.push(stampImportedImage(created, off, x, y));
              }
            }
          }
        }
      }
      if (stampedJobs.length > 0) {
        await Promise.allSettled(stampedJobs);
      }
      setIsAnimationTimelineOpen(true);
      animEngineRef.current?.setFps(plan.fps);
      animEngineRef.current?.goTo(0);
    } finally {
      busy.release();
    }
  };
  /** Split a track clip at `frame` (CSP-style "Split Clip") */
  const splitAnimationTrackClip = async (folderId: string, frame: number) => {
    const ls = layersRef.current;
    const folder = ls.find((l) => l.id === folderId);
    if (!folder) return;
    const entries = celEntriesOf(ls, folderId);
    const plan = planSplitTrackClip(entries, frame);
    if (!plan) return;
    const targetLayer = ls.find((l) => l.id === plan.entryId);
    if (!targetLayer || !canManageLayer(targetLayer)) {
      return warn('這一格是其他畫師的，無法分割片段。');
    }
    if (plan.kind === 'mark_break') {
      const nextCel: NonNullable<LayerMeta['cel']> = { ...targetLayer.meta?.cel, clipBreak: true };
      onUpdateLayerProps?.(targetLayer.id, { meta: { ...targetLayer.meta, cel: nextCel } });
      return;
    }
    if (!onCreateLayer || !canAddCel(folder)) {
      return warn('這個動畫資料夾沒有共用，只有建立者能分割片段。');
    }
    const leftCel: NonNullable<LayerMeta['cel']> = { ...targetLayer.meta?.cel, hold: plan.keepHold };
    onUpdateLayerProps?.(targetLayer.id, { meta: { ...targetLayer.meta, cel: leftCel } });
    const rightMeta = buildNewCelMeta(folder, targetLayer, {
      ref: plan.refTargetId,
      hold: plan.rightHold,
      clipBreak: true,
    });
    const created = await createLayerWithUndo(plan.refName, 'normal', 'group', plan.insertAfterId, folderId, {
      meta: rightMeta,
      select: false,
    });
    if (created) mirrorPersonalCelColor([created.id], folder, targetLayer);
  };
  /** Merge a split clip with the preceding clip on the same track */
  const mergeAnimationTrackClips = (folderId: string, rightClipIndex: number) => {
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planMergeTrackClips(entries, rightClipIndex);
    if (!plan) return;
    const rightLayer = ls.find((l) => l.id === plan.rightFirstEntryId);
    const prevLayer = plan.absorbIntoPrevEntryId ? ls.find((l) => l.id === plan.absorbIntoPrevEntryId) : undefined;
    if (!rightLayer || !canManageLayer(rightLayer) || (prevLayer && !canManageLayer(prevLayer))) {
      return warn('這個片段包含其他畫師的影格，無法組合片段。');
    }
    if (prevLayer && plan.newPrevHold !== undefined) {
      const prevCel: NonNullable<LayerMeta['cel']> = { ...prevLayer.meta?.cel, hold: plan.newPrevHold };
      onUpdateLayerProps?.(prevLayer.id, { meta: { ...prevLayer.meta, cel: prevCel } });
    }
    if (plan.removeRightEntryId) {
      void deleteLayerWithUndo(plan.removeRightEntryId);
      return;
    }
    const nextCel: NonNullable<LayerMeta['cel']> = { ...rightLayer.meta?.cel };
    delete nextCel.clipBreak;
    delete nextCel.gapBefore;
    const nextMeta: LayerMeta = { ...rightLayer.meta };
    if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
    else delete nextMeta.cel;
    onUpdateLayerProps?.(rightLayer.id, { meta: nextMeta });
  };
  /** Update key/inbetween mark (○/●) or memo note on a single cel */
  const updateAnimationCelMeta = (entryId: string, patch: { mark?: CelMark | null; note?: string | null }) => {
    const layer = layersRef.current.find((l) => l.id === entryId);
    if (!layer) return;
    if (!canManageLayer(layer)) return warn('這一格是其他畫師的，只有他能編輯記號或備註。');
    const cel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
    if (patch.mark !== undefined) {
      if (patch.mark === 'key' || patch.mark === 'inbetween') cel.mark = patch.mark;
      else delete cel.mark;
    }
    if (patch.note !== undefined) {
      const cleaned = typeof patch.note === 'string' ? patch.note.trim().slice(0, 120) : '';
      if (cleaned) cel.note = cleaned;
      else delete cel.note;
    }
    const nextMeta: LayerMeta = { ...layer.meta };
    if (Object.keys(cel).length > 0) nextMeta.cel = cel;
    else delete nextMeta.cel;
    onUpdateLayerProps?.(layer.id, { meta: nextMeta });
  };
  /** Save timeline frame labels on the active animation folder */
  const setAnimationLabels = (labels: TimelineLabel[]) => {
    if (!animFolder || !canManageLayer(animFolder)) return;
    const cleaned = normalizeTimelineLabels(labels);
    const animation: NonNullable<LayerMeta['animation']> = { fps: 12, ...animFolder.meta?.animation };
    if (cleaned.length > 0) animation.labels = cleaned;
    else delete animation.labels;
    onUpdateLayerProps?.(animFolder.id, { meta: { ...animFolder.meta, animation } });
  };
  /**
   * Repeat a selected run of cels using ref entries (single grouped undo step).
   * Rejects the entire batch without creating anything if it would touch or shift another painter's cel.
   */
  const repeatAnimationEntries = async (
    folderId: string,
    entryIds: string[],
    opts: { mode: 'count' | 'toEnd'; count: number },
  ): Promise<boolean> => {
    const folder = layersRef.current.find((l) => l.id === folderId);
    if (!onCreateLayer || !folder) return false;
    if (!canAddCel(folder)) {
      warn('這個動畫資料夾沒有共用，只有建立者能加格。');
      return false;
    }
    const entries = celEntriesOf(layersRef.current, folderId);
    const pickedSet = new Set(entryIds);
    const pickedIndices: number[] = [];
    entries.forEach((e, i) => { if (pickedSet.has(e.id)) pickedIndices.push(i); });
    if (pickedIndices.length === 0) return false;

    const lastPickedIdx = pickedIndices[pickedIndices.length - 1];
    const touchedIds = new Set<string>([
      ...pickedIndices.map((i) => entries[i].id),
      ...entries.slice(lastPickedIdx + 1).map((e) => e.id),
    ]);
    for (const id of touchedIds) {
      const l = entryLayer(id);
      if (!l || !canManageLayer(l)) {
        warn('重複指定會動到其他畫師的格，已取消整批操作。', 3200);
        return false;
      }
    }

    const plan = planRepeatCels(entries, pickedIndices.map((i) => entries[i].id), {
      mode: opts.mode,
      count: opts.count,
      targetEndFrame: animTimelineLength,
    });
    if (plan.items.length === 0) return false;

    const groupId = `anim_repeat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let afterId = entries[lastPickedIdx].id;
    const createdIds: string[] = [];
    for (const item of plan.items) {
      const celMeta: NonNullable<LayerMeta['cel']> = {
        ref: item.ref,
        ...(item.hold > 1 ? { hold: item.hold } : {}),
      };
      const created = await onCreateLayer(item.name, 'normal', 'group', afterId, folderId, {
        meta: { cel: celMeta },
        select: false,
      });
      if (!created) break;
      afterId = created.id;
      createdIds.push(created.id);
      recordLayerCreation(created, [], { groupId, desc: '動畫：重複指定' });
    }
    if (createdIds.length > 0) await waitForLayerModels(createdIds);
    return createdIds.length > 0;
  };
  /** Rename cels (1, 2, 3...) in timeline appearance order; skips other painters' cels with a notice */
  const renameAnimationCelsInOrder = (folderId: string) => {
    const entries = celEntriesOf(layersRef.current, folderId);
    const plan = planSequentialCelRenames(entries, (id) => {
      const l = entryLayer(id);
      return Boolean(l && canManageLayer(l));
    });
    for (const r of plan.renames) {
      onUpdateLayerProps?.(r.id, { name: r.name });
    }
    if (plan.skippedOthers > 0) {
      warn(`已依序重新命名（略過 ${plan.skippedOthers} 張其他畫師的膠片）。`, 3200);
    }
  };
  /** Jump to previous (-1) or next (+1) transform keyframe */
  const jumpAdjacentKeyframe = (direction: -1 | 1) => {
    const engine = animEngineRef.current;
    if (!engine) return;
    const target = findAdjacentKeyframe(layersRef.current, activeLayerRef.current?.id ?? null, engine.getTime(), direction);
    if (target !== null) engine.goTo(target);
  };
  /** Timeline length in frames, kept on the edited folder; null = up to the end of the longest track */
  const setAnimationLength = (frames: number | null) => {
    if (!animFolder || !canManageLayer(animFolder)) return;
    const withLength = (f: LayerModel, length: number | null) => {
      const animation: NonNullable<LayerMeta['animation']> = { fps: 12, ...f.meta?.animation };
      if (length) animation.length = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(length)));
      else delete animation.length;
      onUpdateLayerProps?.(f.id, { meta: { ...f.meta, animation } });
    };
    if (frames) return withLength(animFolder, frames);
    // Back to automatic: every length this painter may change goes
    for (const f of animFolders) if (f.meta?.animation?.length && canManageLayer(f)) withLength(f, null);
  };
  // The light table changed: show (or hide) its cels now
  useEffect(() => {
    const lm = layerManagerRef.current;
    if (lm && animationEngine) lm.syncLayers(displayLayersFor(layersRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightTable, animationEngine]);
  // Toggle Pegs: every offset paused or back (the values stay)
  animProKeysRef.current.togglePegs = () => {
    if (!pegCount(lightTableRef.current)) {
      warn(t.animPro.pegs.none, 1600);
      return;
    }
    const on = !pegsOf(lightTableRef.current).enabled;
    updateLightTable((s) => setPegsEnabled(s, on));
    warn(on ? t.animPro.pegs.on : t.animPro.pegs.off, 1200);
  };
  const changePegEdit = (on: boolean) => {
    const engine = animEngineRef.current;
    if (on && engine) {
      const onion = engine.getOnionSkinConfig();
      // The moved drawing is onion skin: make sure it shows
      if (!onion.enabled || (pegSide === 'prev' ? onion.prevFramesCount : onion.nextFramesCount) < 1) {
        engine.setOnionSkinConfig({ enabled: true, ...(pegSide === 'prev' ? { prevFramesCount: Math.max(1, onion.prevFramesCount) } : { nextFramesCount: Math.max(1, onion.nextFramesCount) }) });
      }
      if (!pegsOf(lightTableRef.current).enabled) updateLightTable((s) => setPegsEnabled(s, true));
    }
    setPegEdit(on);
  };
  const changePegSide = (side: 'prev' | 'next') => {
    const engine = animEngineRef.current;
    const onion = engine?.getOnionSkinConfig();
    if (engine && onion && (side === 'prev' ? onion.prevFramesCount : onion.nextFramesCount) < 1) {
      engine.setOnionSkinConfig(side === 'prev' ? { prevFramesCount: 1 } : { nextFramesCount: 1 });
    }
    setPegSide(side);
  };
  useEffect(() => {
    if (!isAnimationTimelineOpen) setPegEdit(false);
  }, [isAnimationTimelineOpen]);
  // 高速翻頁: hold the key, move the pointer sideways (or turn the wheel) to flip through the ±3
  // drawings around the frame being drawn; letting go returns to it. Strokes are held off meanwhile
  useEffect(() => {
    const engine = animationEngine;
    if (!engine) return;
    let scrub: { code: string; frames: number[]; origin: number; index: number; dx: number; lastX: number | null } | null = null;
    // Where the pointer is when the key goes down: the first move already counts
    let pointerX: number | null = null;
    const trackPointer = (e: PointerEvent) => { pointerX = e.clientX; };
    window.addEventListener('pointermove', trackPointer, { capture: true, passive: true });
    const exposeDebug = () => {
      const debug = (window as unknown as { __debugPixi?: Record<string, unknown> }).__debugPixi;
      if (debug) debug.flipScrub = { isActive: () => scrub !== null, stops: () => scrub?.frames ?? null };
    };
    const go = (index: number) => {
      if (!scrub || index === scrub.index) return;
      scrub.index = index;
      engine.flipTo(scrub.frames[index]);
    };
    const onMove = (e: PointerEvent) => {
      if (!scrub) return;
      if (scrub.lastX !== null) scrub.dx += e.clientX - scrub.lastX;
      scrub.lastX = e.clientX;
      go(scrubStopIndex(scrub.origin, scrub.dx, scrub.frames.length));
    };
    const onWheel = (e: WheelEvent) => {
      if (!scrub) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      const index = Math.max(0, Math.min(scrub.frames.length - 1, scrub.index + Math.sign(delta)));
      scrub.dx = (index - scrub.origin) * FLIP_SCRUB_STEP_PX; // the pointer carries on from here
      go(index);
    };
    const onDown = (e: PointerEvent) => {
      if (!scrub) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const end = (code?: string) => {
      if (!scrub || (code !== undefined && code !== scrub.code)) return;
      scrub = null;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('pointerdown', onDown, true);
      engine.endFlip();
    };
    const start = (code: string) => {
      if (scrub) return;
      const time = engine.getTime();
      let { frames, origin } = drawingStops(animEntriesRef.current, time);
      if (frames.length < 2) {
        // No drawings to stop on in this track: the frames around this one
        const lo = Math.max(0, time - FLIP_SCRUB_SPAN);
        const hi = Math.min(engine.getLength() - 1, time + FLIP_SCRUB_SPAN);
        frames = [];
        for (let f = lo; f <= hi; f++) frames.push(f);
        origin = time - lo;
        if (frames.length < 2 || origin < 0 || origin >= frames.length) {
          warn(animProTextRef.current.flipScrub.none, 1600);
          return;
        }
      }
      scrub = { code, frames, origin, index: origin, dx: 0, lastX: pointerX };
      exposeDebug();
      engine.flipTo(time); // remembers where to come back to (playback / a flip loop stop)
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('wheel', onWheel, { capture: true, passive: false });
      window.addEventListener('pointerdown', onDown, true);
    };
    animProKeysRef.current.startScrub = start;
    animProKeysRef.current.endScrub = end;
    exposeDebug();
    return () => {
      end();
      window.removeEventListener('pointermove', trackPointer, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationEngine]);
  // 原位作畫 started or ended (tool, layer or keyframe panel changed): the layer moves there now
  useEffect(() => {
    const lm = layerManagerRef.current;
    if (lm && isEngineReady) lm.syncLayers(displayLayersFor(layersRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalEditId, isEngineReady]);
  // Playback shows the motion: the 原位作畫 chip hides meanwhile
  useEffect(() => {
    if (!animationEngine) {
      workspaceRuntimeStore.setAnimPlaying(false);
      workspaceRuntimeStore.setAnimFrame(0);
      return;
    }
    workspaceRuntimeStore.setAnimPlaying(animationEngine.getIsPlaying());
    workspaceRuntimeStore.setAnimFrame(animationEngine.getTime());
    return animationEngine.onPlaybackStateChange(workspaceRuntimeStore.setAnimPlaying);
  }, [animationEngine]);
  // Android MainActivity#onPause: stop playback so a backgrounded app does not keep rendering frames
  useEffect(() => {
    if (!animationEngine) return;
    const onAppPause = () => {
      if (animationEngine.getIsPlaying()) animationEngine.pause();
    };
    window.addEventListener('lumina-app-pause', onAppPause);
    return () => window.removeEventListener('lumina-app-pause', onAppPause);
  }, [animationEngine]);
  /** A click on a track: its cel at that frame becomes the active layer (that folder becomes the edited one) */
  const selectAnimationCell = (folderId: string, time: number) => {
    const engine = animationEngine;
    const track = animTracks.find((t) => t.folderId === folderId);
    if (!engine || !track) return;
    const entry = track.entries[entryIndexAt(track.entries, time)];
    skipSelectShownRef.current = true;
    engine.goTo(time);
    skipSelectShownRef.current = false;
    // A reused cel selects the drawing it shows; past the end of the track, the folder itself
    onSelectLayer?.(celLayerOf(entry) ?? folderId);
  };
  /** GIF / video / sequence frames: one segment per distinct picture (held cels become one longer frame, keyframed moves get every step) */
  const planAnimationExport = ({ scope, useRange, range: explicitRange, transparent, useCamera }: AnimationExportPlanRequest): AnimationExportPlan | null => {
    const lm = layerManagerRef.current;
    const engine = animationEngine;
    if (!lm || !engine || !canvas || !animFolder) return null;
    const range = explicitRange ?? (useRange ? engine.getRange() : null);
    const maxFrame = Math.max(0, animTimelineLength - 1);
    const start = Math.max(0, Math.min(maxFrame, range?.start ?? 0));
    const end = Math.max(start, Math.min(maxFrame, range?.end ?? maxFrame));
    const only = scope === 'folder' ? new Set([animFolder.id]) : scope === 'folders' ? new Set(animFolders.map((f) => f.id)) : null;
    const activeCam = useCamera ? findCameraLayer(layersRef.current, { visibleOnly: true }) : null;
    const camMeta = activeCam?.meta?.camera
      ? normalizeCameraMeta(activeCam.meta.camera, canvas.width, canvas.height)
      : null;
    const segments = exportSegments(layersRef.current, start, end, only, canvas.width, canvas.height);
    const bgColor = canvas.bgColor || '#FFFFFF';
    return {
      width: camMeta ? camMeta.width : canvas.width,
      height: camMeta ? camMeta.height : canvas.height,
      bgColor,
      segments,
      render: (time) => {
        // Personal eyes and onion skin never go into a file
        lm.syncLayers(displayLayersFor(layersRef.current, { personal: false, time, only }));
        const fullCanvas = lm.renderCompositeCanvas({ transparent: Boolean(transparent) });
        if (!camMeta || !activeCam) return fullCanvas;
        const evCam = evaluateCameraFrame(
          camMeta,
          activeCam.meta?.keyframes,
          time,
          canvas.width,
          canvas.height
        );
        const camMatrix = computeCameraCanvasToOutputMatrix(
          evCam,
          canvas.width,
          canvas.height,
          camMeta.width,
          camMeta.height
        );
        const framed = renderCameraFrameCanvas(
          fullCanvas,
          camMatrix,
          camMeta.width,
          camMeta.height,
          transparent ? null : bgColor
        );
        fullCanvas.width = 0;
        fullCanvas.height = 0;
        return framed;
      },
      done: () => {
        lm.syncLayers(displayLayersFor(layersRef.current));
        requestRenderRef.current();
      },
    };
  };

  // Phase E1/E3 CRUD helpers (reuse existing layer sync, scoped undo, and room ACL)
  const createCameraLayer = async (meta: CameraFrameMeta) => {
    if (!canvas || isGuest || isCanvasViewer) return;
    const norm = normalizeCameraMeta(meta, canvas.width, canvas.height);
    await createLayerWithUndo(t.animation.camera, 'normal', 'group', null, null, {
      meta: { camera: norm },
      select: false,
    });
  };
  const updateCameraMeta = (meta: CameraFrameMeta) => {
    if (!canvas || !cameraLayer || !canManageLayer(cameraLayer)) return;
    const norm = normalizeCameraMeta(meta, canvas.width, canvas.height);
    onUpdateLayerProps?.(cameraLayer.id, {
      meta: { ...(cameraLayer.meta ?? {}), camera: norm },
    });
  };
  const deleteCameraLayer = async () => {
    if (!cameraLayer || !canManageLayer(cameraLayer)) return;
    if (cameraPreviewActive) setCameraPreviewMode(false);
    await deleteLayerWithUndo(cameraLayer.id);
  };
  const createAudioTrack = async (name: string, meta: AudioTrackMeta) => {
    if (isGuest || isCanvasViewer) return;
    const norm = normalizeAudioTrackMeta(meta);
    await createLayerWithUndo(name || t.animation.audioTrack, 'normal', 'group', null, null, {
      meta: { audio: norm },
      select: false,
    });
  };
  const updateAudioTrack = (layerId: string, patch: { name?: string; meta: AudioTrackMeta }) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    onUpdateLayerProps?.(layerId, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      meta: { ...(target.meta ?? {}), audio: normalizeAudioTrackMeta(patch.meta) },
    });
  };
  const toggleAudioTrackMute = (layerId: string) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !target.meta?.audio || !canManageLayer(target)) return;
    const norm = normalizeAudioTrackMeta(target.meta.audio);
    onUpdateLayerProps?.(layerId, {
      meta: { ...(target.meta ?? {}), audio: { ...norm, muted: !norm.muted } },
    });
  };
  const deleteAudioTrack = async (layerId: string) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    await deleteLayerWithUndo(layerId);
  };

  /** D4 per-cel export: lists each unique drawn cel (excluding blanks and timeline repeats) and renders it isolated in drawn coordinates */
  const planCelExport = ({ folderIds }: { folderIds: string[] }): AnimationCelExportPlan | null => {
    const lm = layerManagerRef.current;
    if (!lm || !canvas) return null;
    const selectedFolders = new Set(folderIds);
    const allLayers = layersRef.current;
    const folders = animFolders.filter((f) => selectedFolders.has(f.id));
    const items: AnimationCelExportItem[] = [];
    for (const folder of folders) {
      const cels = allLayers
        .filter((l) => l.parentId === folder.id && l.layerType !== 'mask' && l.meta?.cel?.ref === undefined)
        .sort((a, b) => a.sortOrder - b.sortOrder);
      for (const cel of cels) {
        items.push({
          folderId: folder.id,
          folderName: folder.name,
          celId: cel.id,
          celName: cel.name,
          paletteColor: cel.meta?.paletteColor,
        });
      }
    }
    if (items.length === 0) return null;

    const celFolderMap = new Map(items.map((it) => [it.celId, it.folderId]));
    return {
      width: canvas.width,
      height: canvas.height,
      projectName: canvas.title,
      items,
      renderCel: (celId) => {
        const folderId = celFolderMap.get(celId);
        const keepIds = new Set<string>([celId]);
        if (folderId) keepIds.add(folderId);
        let grew = true;
        while (grew) {
          grew = false;
          for (const l of allLayers) {
            if (keepIds.has(l.id)) continue;
            if (l.parentId && keepIds.has(l.parentId)) {
              // Inside the animation folder, only keep the target cel (and any mask directly on the folder)
              if (l.parentId === folderId && l.id !== celId && l.layerType !== 'mask') continue;
              keepIds.add(l.id);
              grew = true;
            }
          }
        }
        const isolated = allLayers.map((l) => {
          if (l.id === folderId) return { ...l, isVisible: true, opacity: 1 };
          if (l.id === celId) return { ...l, isVisible: true };
          if (keepIds.has(l.id)) return { ...l };
          return { ...l, isVisible: false };
        });
        lm.syncLayers(isolated);
        return lm.renderCompositeCanvas({ transparent: true });
      },
      done: () => {
        lm.syncLayers(displayLayersFor(layersRef.current));
        requestRenderRef.current();
      },
    };
  };

  // ---------- Layer structure: merge down, group ----------
  const canManageLayer = (l: LayerModel) => isOffline || (!isGuest && !isCanvasViewer && l.ownerId === user?.id);
  const canManageLayerRef = useRef(canManageLayer);
  canManageLayerRef.current = canManageLayer;

  const setAdjustmentPreview = (id: string, adjustment: LayerAdjustment | null) => {
    layerManagerRef.current?.setAdjustmentPreview(id, adjustment);
    requestRenderRef.current();
  };

  const closeAdjustmentDialog = (keepPreview = false) => {
    const editor = adjustmentEditorRef.current;
    if (!editor?.open) return;
    const next = { ...editor, open: false };
    adjustmentEditorRef.current = next;
    setAdjustmentEditor(next);
    const doc = editor.targetWindow && !editor.targetWindow.closed ? editor.targetWindow.document : document;
    const focus = doc.activeElement;
    if (focus && typeof (focus as HTMLElement).blur === 'function' && typeof focus.closest === 'function'
      && focus.closest('[data-tool-window="adjustment-layer"]')) (focus as HTMLElement).blur();
    if (!keepPreview) setAdjustmentPreview(editor.layer.id, null);
  };

  const showAdjustmentDialog = (layer: LayerModel, targetWindow: (Window & typeof globalThis) | null = null) => {
    if (layer.layerType !== 'adjustment' || !normalizeAdjustment(layer.meta?.adjustment)) return;
    if (adjustmentSavesRef.current.has(layer.id)) return;
    closeFilters();
    closeAdjustmentDialog();
    const next = {
      layer, sequence: (adjustmentEditorRef.current?.sequence ?? 0) + 1, open: true,
      targetWindow: targetWindow && !targetWindow.closed ? targetWindow : null,
      editedDraft: { current: null },
    };
    adjustmentEditorRef.current = next;
    setAdjustmentEditor(next);
  };

  const openAdjustmentDialog = (layerId: string, targetWindow: (Window & typeof globalThis) | null = null) => {
    const layer = layersRef.current.find((entry) => entry.id === layerId);
    if (layer) showAdjustmentDialog(layer, targetWindow);
  };

  const createAdjustmentLayerWith = (adjustment: LayerAdjustment, anchor: LayerModel | null) => {
    const name = nextAdjustmentLayerName(t.layers.adjustment.kinds[adjustment.kind], layersRef.current);
    return createLayerWithUndo(name, 'normal', 'adjustment', anchor?.id ?? null, anchor?.parentId ?? null, {
      meta: { adjustment },
    });
  };

  const recordAdjustmentCreation = (layerId: string, adjustment: LayerAdjustment) => {
    if (autoActionRecorder.record({ kind: 'adjustment.create', params: { adjustment } }, { coalesceKey: `adjustment:${layerId}` })) {
      const step = autoActionRecorder.getSnapshot().steps.at(-1);
      if (step) adjustmentRecordingIdsRef.current.set(step, layerId);
    }
  };

  const createAdjustmentLayer = async (kind: AdjustmentKind, targetWindow: (Window & typeof globalThis) | null = null) => {
    if (autoActionBusyRef.current || !canvas || !onCreateLayer || isGuest || isCanvasViewer || creatingAdjustmentRef.current) return;
    const active = activeLayerRef.current;
    const anchor = active?.layerType === 'mask'
      ? layersRef.current.find((layer) => layer.id === active.parentId) ?? null
      : active;
    creatingAdjustmentRef.current = true;
    try {
      const adjustment = createDefaultAdjustment(kind);
      const created = await trackAutoActionEdit(createAdjustmentLayerWith(adjustment, anchor));
      if (created) {
        onSelectLayer?.(created.id);
        recordAdjustmentCreation(created.id, adjustment);
        showAdjustmentDialog(created, targetWindow);
      }
    } finally {
      creatingAdjustmentRef.current = false;
    }
  };

  const createAdjustmentLayerRef = useRef(createAdjustmentLayer);
  createAdjustmentLayerRef.current = createAdjustmentLayer;
  useEffect(() => {
    const onCreate = (event: Event) => {
      const kind = (event as CustomEvent<{ kind?: AdjustmentKind }>).detail?.kind;
      if (kind && ADJUSTMENT_KINDS.includes(kind)) void createAdjustmentLayerRef.current(kind);
    };
    window.addEventListener('atelier:create-adjustment-layer', onCreate);
    return () => window.removeEventListener('atelier:create-adjustment-layer', onCreate);
  }, []);

  const liveAdjustmentEditorLayer = (sequence?: number) => {
    const editor = adjustmentEditorRef.current;
    if (!editor?.open || editor.layer.canvasId !== canvas?.id || (sequence !== undefined && sequence !== editor.sequence)) return null;
    const live = layersRef.current.find((layer) => layer.id === editor.layer.id);
    return live?.layerType === 'adjustment' && live.ownerId === editor.layer.ownerId
      && adjustmentParamsKey(live.meta?.adjustment) === adjustmentParamsKey(editor.layer.meta?.adjustment) ? live : null;
  };

  const clearAdjustmentSave = (layerId: string) => {
    const saves = adjustmentSavesRef.current;
    const pending = saves.get(layerId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    saves.delete(layerId);
    setAdjustmentPreview(layerId, null);
  };

  useEffect(() => {
    if (adjustmentEditorRef.current?.open && !liveAdjustmentEditorLayer()) closeAdjustmentDialog();
    // The earlier layer sync effect has already applied this model to the renderer.
    for (const [id, pending] of adjustmentSavesRef.current) {
      const layer = layers.find((entry) => entry.id === id);
      if (pending.canvasId !== canvas?.id || !layer || layer.layerType !== 'adjustment'
        || pending.paramsKey === adjustmentParamsKey(layer.meta?.adjustment)) clearAdjustmentSave(id);
    }
  }, [adjustmentEditor, layers, canvas?.id]);

  useEffect(() => () => {
    for (const pending of adjustmentSavesRef.current.values()) window.clearTimeout(pending.timer);
    adjustmentSavesRef.current.clear();
  }, []);

  const commitAdjustmentDialog = (sequence: number, adjustment: LayerAdjustment) => {
    if (autoActionBusyRef.current || adjustmentEditorRef.current?.sequence !== sequence) return;
    const layer = liveAdjustmentEditorLayer(sequence);
    if (!layer || !canManageLayer(layer) || !onUpdateLayerProps) return closeAdjustmentDialog();
    const op = buildAdjustmentEditUndo(layer, adjustment, userRef.current?.id ?? user?.id ?? 'guest',
      t.layers.adjustment.undo, `op_adjustment_${crypto.randomUUID()}`, Date.now());
    if (!op) return closeAdjustmentDialog();
    const recordingStep = autoActionRecorder.getSnapshot().steps.at(-1);
    if (recordingStep && adjustmentRecordingIdsRef.current.get(recordingStep) === layer.id) {
      recordAdjustmentCreation(layer.id, adjustment);
    }
    setAdjustmentPreview(layer.id, adjustment);
    scopedUndoRef.current.push(op);
    updateUndoRedoState();
    const saves = adjustmentSavesRef.current;
    const write = Promise.resolve().then(() => onUpdateLayerProps(layer.id, { meta: op.metaAfter })).catch(() => {
      if (saves.get(layer.id)?.write === write) clearAdjustmentSave(layer.id);
    });
    const timer = window.setTimeout(() => {
      if (saves.get(layer.id)?.write !== write) return;
      setAdjustmentPreview(layer.id, null);
      // Undo still waits for a slow write even after the preview times out.
      void write.then(() => {
        if (saves.get(layer.id)?.write === write) saves.delete(layer.id);
      });
    }, 5000);
    saves.set(layer.id, { canvasId: layer.canvasId, paramsKey: adjustmentParamsKey(adjustment), timer, write });
    closeAdjustmentDialog(true);
  };

  const readAdjustmentHistogram = async (sequence: number) => {
    const data = await readAdjustmentSource(sequence);
    return data ? toneHistogram(data.pixels, data.width, data.height) : null;
  };

  const readAdjustmentHistogramSample = async (sequence: number) => {
    const data = await readAdjustmentSource(sequence);
    return data ? sampleHistogramSource(data.pixels, data.width, data.height) : null;
  };

  /** ≤ 65 536-pixel sample of the active layer for the curves window's live histogram */
  const readActiveLayerHistogramSample = async () => {
    const lm = layerManagerRef.current;
    const layer = activeLayerRef.current;
    if (!lm || !layer) return null;
    const data = await lm.readFilterThumbnailPixels(layer.id, false, 512);
    return data ? sampleHistogramSource(data.pixels, data.width, data.height) : null;
  };

  /** What is under the adjustment layer (it and everything above hidden), as a small thumbnail */
  const readAdjustmentSource = async (sequence: number) => {
    const layer = liveAdjustmentEditorLayer(sequence);
    const lm = layerManagerRef.current;
    if (!layer || !lm) return null;
    const displayed = displayLayersRef.current;
    let sample: ReturnType<LayerManager['readFilterThumbnailPixels']>;
    try {
      lm.syncLayers(displayed.map((entry) => entry.layerType !== 'group' && entry.layerType !== 'mask' && entry.sortOrder >= layer.sortOrder
        ? { ...entry, isVisible: false } : entry));
      sample = lm.readFilterThumbnailPixels(null, true, 256);
    } finally {
      lm.syncLayers(displayed);
      requestRenderRef.current();
    }
    return await sample;
  };

  const updateLayerKeyframes = (layerId: string, keyframes: TransformKeyframe[]) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    const metaBefore: LayerMeta | null = target.meta ?? null;
    const metaAfter: LayerMeta = { ...(target.meta ?? {}), keyframes };
    scopedUndoRef.current.push({
      opId: `op_kf_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: '關鍵影格變換',
    });
    updateUndoRedoState();
    onUpdateLayerProps?.(layerId, { meta: metaAfter });
  };

  const handleKeyframePreviewChange = (next: EvaluatedTransform | null) => {
    const layer = activeLayerRef.current;
    const preview = next && layer ? { layerId: layer.id, frame: workspaceRuntimeStore.getAnimFrame(), evaluated: next } : null;
    liveKeyframePreviewRef.current = preview;
    setLiveKeyframePreview(preview);
    const lm = layerManagerRef.current;
    if (lm) {
      lm.syncLayers(displayLayersFor(layersRef.current));
      requestRenderRef.current();
    }
  };

  useEffect(() => {
    const clearPreview = () => {
      if (!liveKeyframePreviewRef.current) return;
      liveKeyframePreviewRef.current = null;
      setLiveKeyframePreview(null);
    };
    clearPreview();
    const unsubFrame = workspaceRuntimeStore.subscribeAnimFrame(clearPreview);
    const unsubPlaying = workspaceRuntimeStore.subscribeAnimPlaying(clearPreview);
    return () => {
      unsubFrame();
      unsubPlaying();
    };
  }, [activeLayer?.id, keyframePanelOpen, isAnimationTimelineOpen]);
  /** 向下合併: the layer (with its opacity, blend mode and mask) is drawn into the one below, then removed */
  const getMergeBelow = (top: LayerModel) =>
    layersRef.current.filter((layer) => layer.layerType !== 'mask' && (layer.parentId ?? null) === (top.parentId ?? null) && layer.sortOrder < top.sortOrder)
      .sort((a, b) => b.sortOrder - a.sortOrder)[0];

  const mergeDown = async (layerId: string): Promise<boolean> => {
    const ls = layersRef.current;
    const top = ls.find((l) => l.id === layerId);
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const renderer = pixiAppRef.current?.renderer;
    if (!top || !onDeleteLayer) return false;
    const below = getMergeBelow(top);
    if (rejectAdjustmentPixels(top) || rejectAdjustmentPixels(below) || !lm || !te || !renderer) return false;
    if (top.layerType === 'group' || top.layerType === 'mask') {
      warn('請選一般圖層再向下合併。');
      return false;
    }
    if (!below || below.layerType === 'group') {
      warn('下面沒有可以合併的圖層。');
      return false;
    }
    if (below.layerType === 'text' || below.layerType === 'vector') {
      warn('下面是文字／向量圖層，請先點陣化再合併。');
      return false;
    }
    if (!canManageLayer(top) || !canManageLayer(below)) {
      warn('不能合併別人的圖層。');
      return false;
    }
    const topItem = lm.getLayerItem(top.id);
    const belowItem = lm.getLayerItem(below.id);
    if (!topItem || !belowItem) return false;
    // The layer below changes only where the merged layer has tiles (all of them if that is unknown)
    const coords = lm.occupiedTiles(top.id) ?? te.getAllTileCoords();
    // Everything needed to bring the merged layer back on undo
    const topMask = ls.find((m) => m.layerType === 'mask' && m.parentId === top.id);
    const topMaskItem = topMask && lm.getLayerItem(topMask.id);
    const topVersion = topItem.version;
    const belowVersion = belowItem.version;
    const [beforeTiles, removed] = await Promise.all([tilesAsync(lm, below.id, coords), snapshotLayerContent(top)]);
    if (layerManagerRef.current !== lm || topItem.version !== topVersion || belowItem.version !== belowVersion) return false;
    if (top.isVisible) {
      const mode = lm.mapPixiBlendMode(top.blendMode);
      const render = (source: RenderTexture, target: RenderTexture, mask?: RenderTexture, clip?: RenderTexture) => {
        const holder = new Container();
        const sprite = new Sprite(source);
        sprite.alpha = Math.max(0, Math.min(1, top.opacity));
        sprite.blendMode = mode;
        const filters: Filter[] = [];
        const helper = (texture: Texture) => {
          const s = new Sprite(texture);
          s.renderable = false;
          holder.addChild(s);
          return s;
        };
        if (mask && topMask?.isVisible) filters.push(new MaskFilter({ sprite: helper(mask), inverse: Boolean(topMask.meta?.maskInverted) }));
        if (clip && top.clipToBelow) filters.push(new MaskFilter({ sprite: helper(clip), channel: 'alpha' }));
        if (filters.length && mode !== 'normal') {
          filters.push(lm.createBlendFilter(mode));
          sprite.blendMode = 'normal';
        }
        if (filters.length) sprite.filters = filters;
        holder.addChild(sprite);
        try {
          renderer.render({ container: holder, target, clear: false });
        } finally {
          filters.forEach((filter) => filter.destroy());
          holder.destroy({ children: true });
        }
      };
      if (lm.allowFullCanvasTextures) {
        lm.syncPingPong(below.id);
        render(topItem.renderTexture, belowItem.renderTexture,
          topMask?.isVisible ? topMaskItem?.renderTexture : undefined, top.clipToBelow ? belowItem.pingPongTexture : undefined);
      } else {
        if (!await lm.mergeSparseLayerTiles(top.id, below.id, coords, render,
          topMask?.isVisible ? topMask.id : undefined, Boolean(top.clipToBelow))) return false;
      }
      requestRenderRef.current();
    }
    lm.syncPingPong(below.id); // queued after the reads: the next edit's baseline
    let deleted = false;
    try {
      const afterTiles = await tilesAsync(lm, below.id, coords);
      if (layerManagerRef.current !== lm) return false;
      const result = await onDeleteLayer(top.id);
      if (result === false || (result && typeof result === 'object' && !result.deleted.includes(top.id))) return false;
      deleted = true;
      scopedUndoRef.current.push({
        opId: `op_merge_${Date.now()}`,
        userId: userRef.current?.id || 'guest',
        layerId: below.id,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        timestamp: Date.now(),
        desc: '向下合併',
        layerRemoved: removed,
      });
      updateUndoRedoState();
      commitTilePatch(below.id, afterTiles, false, '向下合併', true);
      onSelectLayer?.(below.id);
      return true;
    } finally {
      if (!deleted && top.isVisible && layerManagerRef.current === lm) {
        lm.applyTiles(below.id, beforeTiles);
        lm.syncPingPong(below.id);
        requestRenderRef.current();
      }
    }
  };
  const mergeDownFromUser = (layerId: string) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    void queueHistoryAction(async () => {
      if (await mergeDown(layerId)) autoActionRecorder.record({ kind: 'layer.merge_down' });
    });
  };
  /** 群組: a new group (inside the layers' common group, so groups nest) holding these layers */
  const groupLayers = async (ids: string[]) => {
    const current = tidyLayerModels(layersRef.current).layers;
    const ls = filterTopLevelSelectedLayers(current, ids);
    if (!ls.length || !onCreateLayer) return;
    const blocked = ls.filter((l) => !canManageLayer(l));
    if (blocked.length) return warn(`不能群組別人的圖層：${blocked.map((b) => b.name).join('、')}`);
    const parents = new Set(ls.map((l) => l.parentId ?? null));
    const parent = parents.size === 1 ? [...parents][0] : null;
    const top = ls[ls.length - 1];
    const anchor = findTopAnchorForParent(current, top, parent);
    // Ctrl+Z ungroups (the group goes, the layers stay)
    const group = await createLayerWithUndo(nextGroupName(current), 'normal', 'group', anchor.id, parent, { select: false });
    if (!group) return;
    const selectedRootIds = new Set(ls.map((l) => l.id));
    const ascendingIds = computeGroupedAscendingNonMaskIds(current, group, anchor.id, parent, selectedRootIds);
    const preLoopWithGroup = [...current, { ...group, parentId: parent, sortOrder: anchor.sortOrder + 5 }];
    for (const l of orderLayersForReparenting(preLoopWithGroup, ls, group.id)) {
      await Promise.resolve(onUpdateLayerProps?.(l.id, { parentId: group.id }));
    }
    await Promise.resolve(onReorderLayer?.(group.id, 0, ascendingIds));
    onSelectLayer?.(group.id);
  };

  // ---------- Layer copy / paste (kept for this browser tab, so it also pastes into another canvas) ----------
  /** 複製圖層: pixels, properties, mask, text / vector source, and a group's whole content */
  const snapshotCopiedLayers = async (ids: string[]): Promise<LayerClipboard | null> => {
    const ls = layersRef.current;
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te || !canvas) return null;
    // Every layer's tiles are read without stalling (queued now: they hold the pixels as of this moment)
    const snap = async (l: LayerModel): Promise<CopiedLayer> => {
      const ls = layersRef.current;
      const base = await snapshotLayerContent(l);
      const children = l.layerType === 'group' ? await Promise.all(ls.filter((c) => c.parentId === l.id && c.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder).map(snap)) : [];
      return { ...base, children };
    };
    const picked = ls.filter((l) => ids.includes(l.id) && l.layerType !== 'mask');
    // A picked group brings its children: do not copy them twice
    const roots = picked.filter((l) => !picked.some((p) => p.id === l.parentId)).sort((a, b) => a.sortOrder - b.sortOrder);
    if (!roots.length) return null;
    return { items: await Promise.all(roots.map(snap)), width: canvas.width, height: canvas.height };
  };
  const pendingCopyRef = useRef<Promise<LayerClipboard | null> | null>(null);
  const [keepLayerClipboard, setKeepLayerClipboard] = useState(keepsLayerClipboard);
  const [hasLayerClipboard, setHasLayerClipboard] = useState(() => ClipboardStore.hasLayerClipboard());
  const [hasPersistedClipboard, setHasPersistedClipboard] = useState(false);
  const clipboardRevision = useRef(0);
  useEffect(() => {
    if (!keepLayerClipboard) return;
    let active = true;
    const revision = clipboardRevision.current;
    void (async () => {
      let persisted = await ClipboardStore.hasPersistedLayerClipboard();
      if (!active || revision !== clipboardRevision.current) return;
      if (!persisted) {
        await ClipboardStore.loadLayerClipboard(true);
        persisted = await ClipboardStore.hasPersistedLayerClipboard();
      }
      if (active && revision === clipboardRevision.current) {
        setHasLayerClipboard(ClipboardStore.hasLayerClipboard());
        setHasPersistedClipboard(persisted);
      }
    })();
    return () => { active = false; };
  }, [keepLayerClipboard]);

  const updateLayerClipboard = (clip: LayerClipboard | null, keep: boolean, announceCopy = false) => {
    const revision = ++clipboardRevision.current;
    setHasLayerClipboard(Boolean(clip));
    setHasPersistedClipboard(false);
    void ClipboardStore.saveLayerClipboard(clip, keep).then(({ persisted, quotaExceeded }) => {
      if (revision !== clipboardRevision.current) return;
      setHasPersistedClipboard(persisted);
      if (quotaExceeded) warn(t.alerts.clipboardQuotaWarning, 4500);
      else if (announceCopy && clip) {
        const message = persisted ? t.alerts.layersCopiedPersisted : t.alerts.layersCopied;
        warn(message.replace('{count}', String(clip.items.length)), 2500);
      }
    });
  };
  const copyLayers = (ids: string[]) => {
    const work = snapshotCopiedLayers(ids).then((clip) => {
      if (clip && pendingCopyRef.current === work) updateLayerClipboard(clip, keepsLayerClipboard(), true);
      return clip;
    }).catch((err) => {
      console.warn('[layers] Could not copy layers:', err);
      warn(t.alerts.operationFailed);
      return null;
    }).finally(() => {
      if (pendingCopyRef.current === work) pendingCopyRef.current = null;
    });
    pendingCopyRef.current = work;
    return work;
  };
  const toggleKeepLayerClipboard = async () => {
    const next = !keepLayerClipboard;
    try {
      localStorage.setItem(KEEP_CLIPBOARD_KEY, next ? '1' : '0');
    } catch {
      return warn(t.alerts.operationFailed);
    }
    setKeepLayerClipboard(next);
    const revision = ++clipboardRevision.current;
    const clip = await ClipboardStore.loadLayerClipboard(false);
    if (revision === clipboardRevision.current) updateLayerClipboard(clip, next);
  };
  /** 貼上圖層: new layers of this painter, right above the active layer, in its group */
  const pasteCopiedLayers = async (clip: LayerClipboard | null, duplicateAnchor?: LayerModel): Promise<string | null> => {
    // The paste ends by selecting what it made, unless the painter picked another layer meanwhile
    const selectedAtStart = activeLayerRef.current?.id ?? null;
    const te = tileEngineRef.current;
    if (!clip || !onCreateLayer || !te || !canvas || isGuest || isCanvasViewer) {
      if (!duplicateAnchor) warn(isGuest ? '訪客不能貼上圖層，請先登入。'
        : isCanvasViewer ? t.collab.viewerReadOnlyWarn : '還沒有複製任何圖層。');
      return null;
    }
    let anchor = duplicateAnchor ?? activeLayerRef.current;
    let insertionAbove: string | undefined;
    if (!duplicateAnchor && anchor?.layerType === 'mask') anchor = layersRef.current.find((l) => l.id === anchor!.parentId) ?? null;
    while (!duplicateAnchor && anchor) {
      const cel = celOfLayer(layersRef.current, anchor.id);
      if (!cel) break;
      anchor = layersRef.current.find((l) => l.id === cel.folderId) ?? null;
    }
    if (!duplicateAnchor && anchor && isAnimationFolder(anchor)) {
      const byId = new Map(layersRef.current.map((l) => [l.id, l]));
      const folder = anchor;
      const lastInFolder = layersRef.current.reduce((last, layer) => {
        if (layer.sortOrder <= last.sortOrder) return last;
        for (let parentId = layer.parentId; parentId; parentId = byId.get(parentId)?.parentId ?? null) {
          if (parentId === folder.id) return layer;
        }
        return last;
      }, folder);
      // The folder and its descendants share one global sort order.
      insertionAbove = lastInFolder.id;
    }
    const resized = clip.width !== canvas.width || clip.height !== canvas.height;
    const fits = (tiles: TileData[]) => (resized ? tiles.filter((t) => t.col * 256 < canvas.width && t.row * 256 < canvas.height) : tiles);
    const paste = async (c: CopiedLayer, above: string | null, parentId: string | null): Promise<string | null> => {
      const m = c.model;
      const name = m.layerType === 'group' || m.layerType === 'mask' ? m.name : `${m.name} 複製`;
      const created = await onCreateLayer(name, m.blendMode, m.layerType, above, parentId, { meta: m.meta ?? null, select: false });
      if (!created) {
        if (duplicateAnchor) throw new AutoActionStepError('not_editable');
        return null;
      }
      const props: LayerPropsSnapshot = {};
      for (const key of ['opacity', 'isVisible', 'clipToBelow', 'alphaLocked'] as const) {
        if (created[key] !== m[key]) Object.assign(props, { [key]: m[key] });
      }
      const tiles = m.layerType === 'adjustment' || m.layerType === 'group' ? [] : fits(c.tiles);
      const strokes = c.strokes?.map((s) => ({ ...s, id: crypto.randomUUID(), layerId: created.id }));
      if (duplicateAnchor) recordLayerCreation({ ...created, ...props }, tiles, { strokes });
      if (Object.keys(props).length) {
        if (duplicateAnchor) {
          if (!await applyLayerProps(created.id, props)) throw new AutoActionStepError('not_editable');
        } else await onUpdateLayerProps?.(created.id, props);
      }
      if (m.layerType === 'group') {
        let prev: string | null = null;
        for (const child of c.children) prev = (await paste(child, prev ?? created.id, created.id)) ?? prev;
        // The group sits above its children, as everywhere else
        if (prev) {
          const asc = [...layersRef.current].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id).filter((id) => id !== created.id);
          asc.splice(asc.indexOf(prev) + 1, 0, created.id);
          await onReorderLayer?.(created.id, 0, asc);
        }
      } else {
        const item = m.layerType === 'adjustment' ? null : await waitForLayerItem(created.id);
        if (duplicateAnchor && !item && m.layerType !== 'adjustment') throw new AutoActionStepError('not_editable');
        if (item && tiles.length) {
          layerManagerRef.current?.applyTiles(created.id, tiles);
          if (strokes?.length) {
            const payload = { tiles, vectorRemovedIds: [], vectorAdded: strokes };
            applyVectorPayload(created.id, payload);
            commitOp(created.id, 'VECTOR_EDIT', payload);
          } else {
            commitTilePatch(created.id, tiles, false, '貼上圖層');
          }
        }
        if (!duplicateAnchor) scopedUndoRef.current.push({
          opId: `op_paste_layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          userId: userRef.current?.id || user?.id || 'guest',
          layerId: created.id,
          opType: 'STROKE',
          beforeTiles: [],
          afterTiles: tiles,
          timestamp: Date.now(),
          desc: '貼上圖層',
          layerCreated: { model: created },
        });
        updateUndoRedoState();
      }
      if (c.mask && duplicateAnchor) {
        await paste({ ...c.mask, children: [] }, created.id, created.id);
      } else if (c.mask) {
        const mk = await onCreateLayer(c.mask.model.name, 'normal', 'mask', created.id, created.id, { meta: c.mask.model.meta ?? null, select: false });
        const mItem = mk && (await waitForLayerItem(mk.id));
        if (mk && mItem) {
          layerManagerRef.current?.applyTiles(mk.id, fits(c.mask.tiles));
          commitTilePatch(mk.id, fits(c.mask.tiles), false, '貼上圖層蒙版');
          if (!c.mask.model.isVisible) onUpdateLayerProps?.(mk.id, { isVisible: false });
        }
      }
      return created.id;
    };
    let above = insertionAbove ?? anchor?.id ?? null;
    let last: string | null = null;
    for (const c of clip.items) {
      last = (await paste(c, above, anchor?.parentId ?? null)) ?? last;
      above = last ?? above;
    }
    if (last && (duplicateAnchor || (activeLayerRef.current?.id ?? null) === selectedAtStart)) onSelectLayer?.(last);
    if (resized) warn('畫布尺寸不同：超出這張畫布的部分沒有貼上。', 3000);
    return last;
  };

  const pasteLayers = () => {
    if (autoActionBusyRef.current) return;
    return trackAutoActionEdit((async () => {
      if (pendingCopyRef.current) await pendingCopyRef.current;
      await pasteCopiedLayers(await ClipboardStore.loadLayerClipboard(keepsLayerClipboard()));
    })());
  };

  const duplicateLayersFromUser = (ids: string[]) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    void trackAutoActionEdit((async () => {
      const clip = await copyLayers(ids);
      if (clip && await pasteCopiedLayers(clip)) autoActionRecorder.record({ kind: 'layer.duplicate' });
    })()).catch((err) => console.warn('[layers] Could not duplicate layers:', err));
  };

  shortcutActionsRef.current.mergeDown = mergeDownFromUser;
  shortcutActionsRef.current.groupLayers = groupLayers;
  shortcutActionsRef.current.copyLayers = copyLayers;
  shortcutActionsRef.current.pasteLayers = pasteLayers;
  shortcutActionsRef.current.duplicateLayers = duplicateLayersFromUser;
  shortcutActionsRef.current.animAddCel = addAnimationFrame;
  shortcutActionsRef.current.animAddBlank = addBlankAnimationFrame;
  shortcutActionsRef.current.animJumpKeyframe = jumpAdjacentKeyframe;

  // ---------- 匯入圖片 (drop on the canvas or the layer list, 檔案 → 匯入圖片) ----------
  /** aboveId / parentId for onCreateLayer; an undefined parent lets App pick it from the active layer, as 新增圖層 does */
  const importPlacement = (target?: ImageDropTarget): { aboveId: string | null; parentId: string | null | undefined; toBottom: boolean } => {
    const ls = layersRef.current;
    const byId = new Map(ls.map((l) => [l.id, l]));
    if (!target) {
      let anchor = activeLayerRef.current;
      if (anchor?.layerType === 'mask') anchor = (anchor.parentId && byId.get(anchor.parentId)) || null;
      return { aboveId: anchor?.id ?? null, parentId: undefined, toBottom: false };
    }
    const t = target.layerId ? byId.get(target.layerId) : undefined;
    if (!t) return { aboveId: null, parentId: null, toBottom: true }; // under every row
    const isInside = (l: LayerModel, ancestorId: string) => {
      for (let p = l.parentId; p; p = byId.get(p)?.parentId ?? null) if (p === ancestorId) return true;
      return false;
    };
    const top = (list: LayerModel[]) => [...list].sort((a, b) => b.sortOrder - a.sortOrder)[0];
    const highestBelow = (sortOrder: number) => top(ls.filter((l) => l.sortOrder < sortOrder)) ?? null;
    let aboveId: string | null;
    let parentId: string | null;
    if (target.pos === 'inside' && t.layerType === 'group') {
      // Top of the group: right under it (its children sit below it)
      parentId = t.id;
      aboveId = highestBelow(t.sortOrder)?.id ?? null;
    } else if (target.pos === 'below') {
      parentId = t.parentId ?? null;
      const lowest = Math.min(t.sortOrder, ...ls.filter((l) => isInside(l, t.id)).map((l) => l.sortOrder));
      aboveId = highestBelow(lowest)?.id ?? null;
    } else {
      parentId = t.parentId ?? null;
      aboveId = top([t, ...ls.filter((l) => l.parentId === t.id && l.layerType === 'mask')]).id; // above the row and its mask
    }
    // The server refuses children in other painters' groups (shared animation folders excepted): step out to one we may use
    const mayAddInto = folderAccess.canAdd;
    let leftGroup: LayerModel | undefined;
    for (let g = parentId ? byId.get(parentId) : undefined; g && !mayAddInto(g); g = g.parentId ? byId.get(g.parentId) : undefined) leftGroup = g;
    if (leftGroup) {
      const left = leftGroup;
      return { aboveId: top([left, ...ls.filter((l) => isInside(l, left.id))]).id, parentId: left.parentId ?? null, toBottom: false };
    }
    return { aboveId, parentId, toBottom: aboveId === null };
  };

  const importingRef = useRef(false);
  const { stampImportedImage, importImages } = useWorkspaceImageImportBridge<ImageDropTarget>({
    canvas,
    isGuest,
    isCanvasViewer,
    viewerReadOnlyWarn: t.collab.viewerReadOnlyWarn,
    isTextEditing: () => Boolean(textEdit),
    importImagesRequest,
    layerManagerRef,
    tileEngineRef,
    viewportRef,
    layersRef,
    activeLayerRef,
    transformLayerIdRef,
    importingRef,
    userId: userRef.current?.id || user?.id || 'guest',
    getViewCenter,
    importPlacement,
    onCreateLayer,
    onReorderLayer,
    waitForLayerItem,
    diffTilesAsync,
    commitInOrder,
    pushUndoEntry: (entry) => scopedUndoRef.current.push(entry),
    updateUndoRedoState,
    commitTilePatch,
    startTransformMode,
    warn,
  });

  const applyPluginAction: CanvasPluginAccess['apply'] = async (action) => {
    const manager = layerManagerRef.current;
    if (!canvas || !manager || transformLayerIdRef.current || textEdit || importingRef.current) return false;
    if (action.kind === 'brush') {
      if (currentTool !== 'brush' && currentTool !== 'pencil' && currentTool !== 'eraser') return false;
      handleBrushPropsChange({
        ...(action.color === undefined ? {} : { color: action.color }),
        ...(action.size === undefined ? {} : { size: action.size }),
      });
      return true;
    }
    if (isGuest || isCanvasViewer || !onCreateLayer) return false;
    if (action.kind === 'layer') return Boolean(await onCreateLayer(action.name, 'normal', 'raster'));

    const source = document.createElement('canvas');
    source.width = action.width;
    source.height = action.height;
    const ctx = source.getContext('2d');
    if (!ctx || source.width > canvas.width || source.height > canvas.height) return false;
    for (const shape of action.shapes) {
      ctx.fillStyle = shape.color;
      if (shape.kind === 'rect') {
        ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
      } else {
        ctx.beginPath();
        ctx.ellipse(shape.x + shape.width / 2, shape.y + shape.height / 2, shape.width / 2, shape.height / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const layer = await onCreateLayer(action.name, 'normal', 'raster');
    const item = layer && await waitForLayerItem(layer.id);
    if (!layer || !item || layerManagerRef.current !== manager) return false;
    await stampImportedImage(layer, source, Math.floor((canvas.width - source.width) / 2), Math.floor((canvas.height - source.height) / 2));
    return true;
  };
  const pluginActionRef = useRef(applyPluginAction);
  pluginActionRef.current = applyPluginAction;

  const createPluginHostAdapter = (): { adapter: PluginCanvasHostAdapter; manager: LayerManager } => {
    const manager = layerManagerRef.current;
    const tileEngine = tileEngineRef.current;
    if (!canvas || !manager || !tileEngine || transformLayerIdRef.current || textEdit || importingRef.current) {
      throw new Error('Canvas is busy or unavailable.');
    }

    // Snapshot-augmented layer view so multi-step create/update/reorder/delete within a single run
    // sees immediate changes even before React commits state updates.
    const liveOverlay = new Map<string, LayerModel>();
    const deletedOverlay = new Set<string>();
    const getOverlayLayers = (): LayerModel[] => {
      const merged = new Map<string, LayerModel>();
      for (const l of layersRef.current) {
        if (!deletedOverlay.has(l.id)) merged.set(l.id, l);
      }
      for (const [id, l] of liveOverlay.entries()) {
        if (!deletedOverlay.has(id)) merged.set(id, l);
      }
      return [...merged.values()];
    };

    const validRole = resolveCurrentCanvasRole();
    const caps = validRole ? getCanvasRoleCapabilities(validRole) : null;
    const canvasMember = validRole && caps && userRef.current
      ? {
          canvasId: canvas.id,
          userId: userRef.current.id,
          role: validRole,
          ...caps,
          joinedAt: 0,
        }
      : null;

    const timelineBridge: PluginTimelineBridge = {
      getFps: () => animEngineRef.current?.getFps() ?? animFolder?.meta?.animation?.fps ?? 12,
      getLength: () => animEngineRef.current?.getLength() ?? animTimelineLength,
      getCurrentFrame: () => animEngineRef.current?.getTime() ?? workspaceRuntimeStore.getAnimFrame(),
      getIsPlaying: () => animEngineRef.current?.getIsPlaying() ?? workspaceRuntimeStore.getAnimPlaying(),
      getLoop: () => animEngineRef.current?.getLoop() ?? true,
      getRange: () => animEngineRef.current?.getRange() ?? null,
      setCurrentFrame: (frame) => {
        const engine = animEngineRef.current;
        if (engine) {
          engine.goTo(frame);
        } else {
          workspaceRuntimeStore.setAnimFrame(frame);
        }
      },
      setLoop: (loop) => {
        animEngineRef.current?.setLoop(loop);
      },
      setRange: (range) => {
        animEngineRef.current?.setRange(range);
      },
    };

    const readBrushState = (): PluginBrushState => {
      const b = brushPropsRef.current ?? brushProps;
      return {
        color: b.color,
        ...(b.secondaryColor !== undefined ? { secondaryColor: b.secondaryColor } : {}),
        size: b.size,
        minSize: b.minSize,
        opacity: b.opacity,
        flow: b.flow,
        hardness: b.hardness,
        spacing: b.spacing,
        scatter: b.scatter,
        ...(b.roundness !== undefined ? { roundness: b.roundness } : {}),
        ...(b.tipAngle !== undefined ? { tipAngle: b.tipAngle } : {}),
        ...(b.angleMode !== undefined ? { angleMode: b.angleMode } : {}),
        ...(b.tiltSize !== undefined ? { tiltSize: b.tiltSize } : {}),
        isEraser: b.isEraser,
        ...(b.mixMode !== undefined ? { mixMode: b.mixMode } : {}),
        ...(b.colorMixing !== undefined ? { colorMixing: b.colorMixing } : {}),
        ...(b.paintAmount !== undefined ? { paintAmount: b.paintAmount } : {}),
        ...(b.colorStretch !== undefined ? { colorStretch: b.colorStretch } : {}),
        ...(b.fgBgMix !== undefined ? { fgBgMix: b.fgBgMix } : {}),
        ...(b.wetEdges !== undefined ? { wetEdges: b.wetEdges } : {}),
        ...(b.wetEdgeStrength !== undefined ? { wetEdgeStrength: b.wetEdgeStrength } : {}),
        ...(b.wetEdgeWidth !== undefined ? { wetEdgeWidth: b.wetEdgeWidth } : {}),
        ...(b.wetEdgeDarkness !== undefined ? { wetEdgeDarkness: b.wetEdgeDarkness } : {}),
        ...(b.pigmentBlendMode !== undefined ? { pigmentBlendMode: b.pigmentBlendMode } : {}),
        ...(b.pigmentStrength !== undefined ? { pigmentStrength: b.pigmentStrength } : {}),
        ...(b.chargeDepletion !== undefined ? { chargeDepletion: b.chargeDepletion } : {}),
        ...(b.hueJitter !== undefined ? { hueJitter: b.hueJitter } : {}),
        ...(b.satJitter !== undefined ? { satJitter: b.satJitter } : {}),
        ...(b.valJitter !== undefined ? { valJitter: b.valJitter } : {}),
        ...(b.colorDynamics !== undefined ? { colorDynamics: { ...b.colorDynamics } } : {}),
        ...(b.textureDensity !== undefined ? { textureDensity: b.textureDensity } : {}),
        ...(b.textureScale !== undefined ? { textureScale: b.textureScale } : {}),
        ...(b.textureInvert !== undefined ? { textureInvert: b.textureInvert } : {}),
        ...(b.textureBlendMode !== undefined ? { textureBlendMode: b.textureBlendMode } : {}),
        ...(b.dualBrush !== undefined ? { dualBrush: b.dualBrush } : {}),
        ...(b.dualSize !== undefined ? { dualSize: b.dualSize } : {}),
        ...(b.dualSpacing !== undefined ? { dualSpacing: b.dualSpacing } : {}),
        ...(b.dualScatter !== undefined ? { dualScatter: b.dualScatter } : {}),
        ...(b.dualBlendMode !== undefined ? { dualBlendMode: b.dualBlendMode } : {}),
        ...(b.dualTipShape !== undefined ? { dualTipShape: b.dualTipShape } : {}),
        ...(b.tipUrls != null ? { tipUrls: [...b.tipUrls] } : {}),
        ...(b.tipPlayMode !== undefined ? { tipPlayMode: b.tipPlayMode } : {}),
        ...(b.dynamics !== undefined ? { dynamics: structuredClone(b.dynamics) } : {}),
      };
    };

    const applyBrushPatch = (patch: PluginBrushPatch) => {
      const safePatch: Partial<BrushProperties> = { ...patch };
      delete (safePatch as Partial<BrushProperties>).stabilizerLevel;
      handleBrushPropsChange(safePatch);
    };

    const adapter: PluginCanvasHostAdapter = {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      tileSize: DEFAULT_TILE_SIZE,
      acl: {
        user: userRef.current ?? user ?? null,
        isGuest,
        canvasMember,
      },
      getLayers: getOverlayLayers,
      getActiveLayerId: () => activeLayerRef.current?.id ?? null,
      setActiveLayer: (layerId) => {
        onSelectLayer?.(layerId);
      },
      getBrush: readBrushState,
      setBrush: applyBrushPatch,
      createLayer: async (opts) => {
        if (!onCreateLayer) return null;
        const created = await onCreateLayer(
          opts.name,
          opts.blendMode,
          opts.layerType,
          opts.aboveLayerId,
          opts.parentId,
          { select: opts.select },
        );
        if (!created) return null;
        const withProps: LayerModel = { ...created, opacity: opts.opacity };
        if (opts.opacity !== 1) {
          await onUpdateLayerProps?.(created.id, { opacity: opts.opacity });
        }
        liveOverlay.set(created.id, withProps);
        deletedOverlay.delete(created.id);
        await waitForLayerItem(created.id);
        return withProps;
      },
      updateLayerProps: async (layerId, patch) => {
        await onUpdateLayerProps?.(layerId, patch);
        const existing = getOverlayLayers().find((l) => l.id === layerId);
        if (existing) liveOverlay.set(layerId, { ...existing, ...patch });
      },
      reorderLayers: async (layerId, ascendingIds, parentIdPatch) => {
        if (parentIdPatch !== undefined) {
          await onUpdateLayerProps?.(layerId, { parentId: parentIdPatch });
          const existing = getOverlayLayers().find((l) => l.id === layerId);
          if (existing) liveOverlay.set(layerId, { ...existing, parentId: parentIdPatch });
        }
        await onReorderLayer?.(layerId, 0, ascendingIds);
        ascendingIds.forEach((id, idx) => {
          const existing = getOverlayLayers().find((l) => l.id === id);
          if (existing) liveOverlay.set(id, { ...existing, sortOrder: (idx + 1) * 10 });
        });
      },
      deleteLayer: async (layerId, opts) => {
        const res = await onDeleteLayer?.(layerId, opts);
        if (res === false) return false;
        deletedOverlay.add(layerId);
        liveOverlay.delete(layerId);
        return true;
      },
      restoreDeletedLayer: async (model, tiles, belowId) => {
        const restored = await recreateLayer(model, tiles, undefined, belowId ?? undefined);
        if (restored) {
          deletedOverlay.delete(restored.id);
          liveOverlay.set(restored.id, restored);
        }
        return restored;
      },
      getOccupiedTiles: (layerId) => manager.occupiedTiles(layerId),
      readLayerTile: async (layerId, col, row) => {
        const tx = col * DEFAULT_TILE_SIZE;
        const ty = row * DEFAULT_TILE_SIZE;
        const w = Math.min(DEFAULT_TILE_SIZE, canvas.width - tx);
        const h = Math.min(DEFAULT_TILE_SIZE, canvas.height - ty);
        const [buf] = await manager.readAsync(layerId, [{ x: tx, y: ty, w, h }], 'after');
        return buf ?? new Uint8Array(w * h * 4);
      },
      readLayerRect: async (layerId, rect) => {
        const [buf] = await manager.readAsync(layerId, [{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }], 'after');
        return buf ?? new Uint8Array(rect.width * rect.height * 4);
      },
      readCompositeRect: async (rect, includeBackground) => {
        const [buf] = await manager.readCompositeRegionsAsync([{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }], includeBackground);
        return buf ?? new Uint8Array(rect.width * rect.height * 4);
      },
      applyLayerTiles: (layerId, tiles) => {
        manager.applyTiles(layerId, tiles);
        requestRenderRef.current();
      },
      commitTilePatch: (layerId, tiles, desc, beforeTiles) => {
        commitTilePatch(layerId, tiles, false, desc, false, beforeTiles);
      },
      pushUndoOp: (op) => {
        scopedUndoRef.current.push(op);
      },
      onTransactionCommitted: () => {
        updateUndoRedoState();
        requestRenderRef.current();
      },
      selection: selectionEngineRef.current
        ? createSelectionEngineBridge(selectionEngineRef.current, () => selection.refreshSelection())
        : undefined,
      timeline: timelineBridge,
    };

    return { adapter, manager };
  };

  const runPluginV2 = async (
    plugin: PluginManifestModern,
    invocation:
      | { kind: 'command'; commandId: string }
      | { kind: 'panel'; panelId: string; actionId: string; values: Record<string, unknown> },
    options?: { onSlowStart?: () => void; signal?: AbortSignal },
  ): Promise<PluginV2Result> => {
    const { adapter, manager } = createPluginHostAdapter();

    const tx = new PluginCanvasTransaction(adapter, { pluginId: plugin.id });
    const { startPluginCommandV2, startPluginPanelActionV2 } = await import('../plugins/runPlugin');
    const ctx = {
      width: canvas!.width,
      height: canvas!.height,
      dpi: clampDpi(canvas!.dpi ?? 300),
      tileSize: DEFAULT_TILE_SIZE,
    };

    const isCollaborativeRoom = !OfflineSessionStore.isOfflineCanvas(canvas?.id);
    const v3Handler = createPluginV3RpcHandler({
      manifest: plugin,
      isCollaborativeRoom,
      signal: options?.signal,
    });
    const rpcHandler = tx.createRpcHandler(v3Handler);

    const handle = invocation.kind === 'command'
      ? startPluginCommandV2(plugin, invocation.commandId, ctx, rpcHandler, options)
      : startPluginPanelActionV2(plugin, invocation.panelId, invocation.actionId, invocation.values, ctx, rpcHandler, options);

    try {
      const result = await handle.promise;
      if (layerManagerRef.current !== manager) {
        await tx.rollback();
        throw new Error('Canvas changed during plugin execution.');
      }
      tx.commit(`Plugin: ${plugin.name}`);
      return result;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  };
  const runPluginV2Ref = useRef(runPluginV2);
  runPluginV2Ref.current = runPluginV2;
  const createPluginHostAdapterRef = useRef(createPluginHostAdapter);
  createPluginHostAdapterRef.current = createPluginHostAdapter;
  const selectPluginToolRef = useRef(selectPluginTool);
  selectPluginToolRef.current = selectPluginTool;
  const clearPluginToolRef = useRef(clearPluginTool);
  clearPluginToolRef.current = clearPluginTool;

  // Plugin API v3.0: auto-stop any active bridge/MCP when entering a collaborative room,
  // and handle authorized local MCP Server canvas tool calls through PluginCanvasTransaction.
  useEffect(() => {
    const isCollaborativeRoom = !OfflineSessionStore.isOfflineCanvas(canvas?.id);
    if (canvas?.id && isCollaborativeRoom) {
      void killAllPluginV3Bridges();
    }
    const desktopV3 = getDesktopPluginV3();
    if (!desktopV3) return;
    return desktopV3.mcpServer.onCanvasRequest((req) => {
      void (async () => {
        if (!canvas?.id || !isEngineReady || !layerManagerRef.current) {
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: 'No active local canvas.',
          });
          return;
        }
        const collabNow = !OfflineSessionStore.isOfflineCanvas(canvas.id);
        if (collabNow) {
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: 'Local MCP is disabled in collaborative rooms.',
          });
          return;
        }
        const { adapter, manager } = createPluginHostAdapterRef.current();
        const tx = new PluginCanvasTransaction(adapter, { pluginId: 'local-mcp-server' });
        try {
          const { result, mutated } = await executeMcpCanvasTool({
            tx,
            canvasInfo: {
              width: canvas.width,
              height: canvas.height,
              dpi: clampDpi(canvas.dpi ?? 300),
              tileSize: DEFAULT_TILE_SIZE,
            },
            toolName: req.toolName,
            args: req.args,
            allowWrite: req.allowWrite,
            isCollaborativeRoom: collabNow,
          });
          if (layerManagerRef.current !== manager) {
            await tx.rollback();
            throw new Error('Canvas changed during MCP execution.');
          }
          if (mutated) {
            tx.commit(`MCP: ${req.toolName}`);
          } else {
            await tx.rollback();
          }
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: true,
            result,
          });
        } catch (err) {
          await tx.rollback();
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'MCP canvas tool failed.',
          });
        }
      })();
    });
  }, [canvas?.id, canvas?.width, canvas?.height, canvas?.dpi, isEngineReady]);

  useLayoutEffect(() => {
    if (!canvas?.id || !isCanvasPresented || !isEngineReady || !onRegisterPluginAccess) return;
    onRegisterPluginAccess({
      canvasId: canvas.id,
      apply: (action) => pluginActionRef.current(action),
      runV2Command: (plugin, commandId, options) =>
        runPluginV2Ref.current(plugin, { kind: 'command', commandId }, options),
      runV2PanelAction: (plugin, panelId, actionId, values, options) =>
        runPluginV2Ref.current(plugin, { kind: 'panel', panelId, actionId, values }, options),
      selectPluginTool: (pluginId, toolId) => selectPluginToolRef.current(pluginId, toolId),
      clearPluginTool: () => clearPluginToolRef.current(),
    });
    return () => onRegisterPluginAccess(null);
  }, [canvas?.id, isCanvasPresented, isEngineReady, onRegisterPluginAccess]);

  const [paletteRenameLayerId, setPaletteRenameLayerId] = useState<string | null>(null);
  useEffect(() => {
    if (!paletteRenameLayerId) return;
    if (activeLayerRef.current?.id === paletteRenameLayerId && paletteBridgeRef.current?.getAvailability().canRenameLayer) {
      window.dispatchEvent(new CustomEvent('atelier:rename-layer', { detail: { layerId: paletteRenameLayerId } }));
    }
    setPaletteRenameLayerId(null);
  }, [paletteRenameLayerId]);

  const paletteLayerIds = () => {
    if (selectedLayerIdsRef.current.size) return [...selectedLayerIdsRef.current];
    return activeLayerRef.current ? [activeLayerRef.current.id] : [];
  };
  const paletteIsBusy = () => autoActionBusyRef.current || canvasBusyLock.isLocked();
  const paletteCanEdit = () => !paletteIsBusy() && !isGuest && !isCanvasViewer;
  const paletteP2PActor = p2pLayerAcl ? { userId: p2pLayerAcl.myUserId, isHost: p2pLayerAcl.isHost } : null;
  const paletteCanUpdateLayer = (layer: LayerModel, patch: Partial<LayerModel>) => {
    if (!paletteP2PActor) return canManageLayer(layer);
    return canP2PUpdateLayer(layersRef.current, { layerId: layer.id, patch }, paletteP2PActor.userId, paletteP2PActor.isHost).ok;
  };
  const paletteCanDeleteLayer = (layer: LayerModel) => {
    if (!paletteP2PActor) return canManageLayer(layer);
    return canP2PDeleteLayer(layersRef.current, layer.id, paletteP2PActor.userId, paletteP2PActor.isHost).ok;
  };
  const paletteWithActiveLayer = (action: (layer: LayerModel) => void) => {
    const layer = activeLayerRef.current;
    if (layer && paletteCanEdit()) action(layer);
  };
  const paletteFilterPanelOpen = filterMenuOpen || isColorCurvesOpen || isGradientMapOpen || Boolean(adjustmentEditor?.open);
  const paletteBridgeRef = useRef<CanvasCommandPaletteBridge | null>(null);
  useLayoutEffect(() => {
    if (!onRegisterCommandPaletteBridge || !canvas?.id || !isCanvasPresented || !isEngineReady) return;
    const bridge: CanvasCommandPaletteBridge = {
      getBatchLayerTargets: () => ({
        selectedIds: paletteLayerIds(),
        targets: layersRef.current.map((layer) => ({
          id: layer.id, name: layer.name, editable: canManageLayer(layer) || canEditPixels(layer),
        })),
      }),
      runBatchLayers,
      getState: () => {
        const layer = activeLayerRef.current;
        return {
          hasActiveLayer: Boolean(layer),
          canEditActiveLayer: Boolean(layer && canEditPixels(layer)),
          canManageLayers: Boolean(layer && canManageLayer(layer)),
          hasSelection: Boolean(selectionEngineRef.current?.hasSelection()),
          isBusy: paletteIsBusy(),
        };
      },
      getAvailability: () => {
        const layer = activeLayerRef.current;
        const below = layer && getMergeBelow(layer);
        const groupTargets = selectedLayerIdsRef.current.size
          ? filterTopLevelSelectedLayers(layersRef.current, selectedLayerIdsRef.current)
          : layer && layer.layerType !== 'mask' ? [layer] : [];
        const canUsePixelFilter = layer?.layerType !== 'adjustment';
        return {
          canUndo: canUndoState,
          canRedo: canRedoState,
          canDuplicateLayer: Boolean(layer && layer.layerType !== 'mask' && onCreateLayer),
          canMergeLayerDown: Boolean(layer && layer.layerType !== 'group' && layer.layerType !== 'mask'
            && canUsePixelFilter && below && !isRedrawnLayer(below) && below.layerType !== 'group'
            && below.layerType !== 'adjustment' && paletteCanDeleteLayer(layer) && canManageLayer(below)
            && (!paletteP2PActor || canEditPixels(below))),
          canDeleteLayer: Boolean(layer && paletteCanDeleteLayer(layer)
            && (layer.layerType === 'mask' || layersRef.current.some((entry) => entry.id !== layer.id && entry.layerType !== 'mask'))),
          canRenameLayer: Boolean(layer && paletteCanUpdateLayer(layer, { name: layer.name })),
          canGroupLayers: Boolean(onCreateLayer && groupTargets.length
            && groupTargets.every((target) => paletteCanUpdateLayer(target, { parentId: null }))),
          canToggleLayerVisibility: Boolean(layer && paletteCanUpdateLayer(layer, { isVisible: !layer.isVisible })),
          canToggleLayerLock: Boolean(layer && (paletteP2PActor && layer.layerType !== 'mask'
            ? resolveP2PLayerAcl(layer, layer.isLocked ? 'unlock' : 'lock', paletteP2PActor).ok
            : paletteCanUpdateLayer(layer, { isLocked: !layer.isLocked }))),
          canResizeCanvas: isOffline || isAdmin,
          canFilterCurrentLayer: canUsePixelFilter && Boolean(getFilterLayer()),
          canFilterNewLayer: canUsePixelFilter && canCreateFilterLayer && filterMemoryPlan.tier !== 'block',
          canLiquify: canUseFilterTool('liquify'),
          canMeshWarp: canUseFilterTool('mesh'),
          filterPanelOpen: paletteFilterPanelOpen,
          alignPanelOpen: alignOpen,
          isTouchLayout: isTouchCanvasMode,
          mobilePanel: mobileSheet,
        };
      },
      undo: () => { if (paletteCanEdit()) shortcutActionsRef.current.undo(); },
      redo: () => { if (paletteCanEdit()) shortcutActionsRef.current.redo(); },
      flipHorizontalView: () => { viewportRef.current?.toggleMirrorX(); },
      fitToScreen: () => fitViewport(true),
      zoomIn: () => zoomAtViewCenter(1.25),
      zoomOut: () => zoomAtViewCenter(0.8),
      addRasterLayer: () => { if (paletteCanEdit()) createLayerFromDock('raster'); },
      addVectorLayer: () => { if (paletteCanEdit()) createLayerFromDock('vector'); },
      duplicateLayer: () => {
        const layer = activeLayerRef.current;
        if (layer && paletteCanEdit()) shortcutActionsRef.current.duplicateLayers([layer.id]);
      },
      mergeLayerDown: () => paletteWithActiveLayer((layer) => {
        if (paletteBridgeRef.current?.getAvailability().canMergeLayerDown) shortcutActionsRef.current.mergeDown(layer.id);
      }),
      deleteLayer: () => paletteWithActiveLayer((layer) => {
        if (paletteBridgeRef.current?.getAvailability().canDeleteLayer) shortcutActionsRef.current.deleteLayer(layer.id);
      }),
      renameLayer: () => paletteWithActiveLayer((layer) => {
        if (!paletteBridgeRef.current?.getAvailability().canRenameLayer) return;
        setCanvasFullscreen(false);
        if (isTouchCanvasMode) openMobileSheet('layers');
        else dockActions.activate('layers');
        setPaletteRenameLayerId(layer.id);
      }),
      groupSelectedLayers: () => {
        if (paletteCanEdit() && paletteBridgeRef.current?.getAvailability().canGroupLayers) void groupLayers(paletteLayerIds());
      },
      toggleLayerVisibility: () => paletteWithActiveLayer((layer) => {
        if (!paletteCanUpdateLayer(layer, { isVisible: !layer.isVisible })) return;
        if (isOffline) updateLayerPropsFromPanel(layer.id, { isVisible: !layer.isVisible });
        else onToggleVisibility?.(layer);
      }),
      toggleLayerLock: () => paletteWithActiveLayer((layer) => {
        if (!paletteBridgeRef.current?.getAvailability().canToggleLayerLock) return;
        if (p2pLayerAcl && layer.layerType !== 'mask') p2pLayerAcl.request(layer.id, layer.isLocked ? 'unlock' : 'lock');
        else if (isOffline) updateLayerPropsFromPanel(layer.id, { isLocked: !layer.isLocked });
        else onToggleLock?.(layer);
      }),
      invertSelection: () => shortcutActionsRef.current.selection.invert(),
      deselect: () => shortcutActionsRef.current.clearSelection(),
      copyMerged: () => shortcutActionsRef.current.selection.copyMerged(),
      toggleQuickMask: () => shortcutActionsRef.current.toggleQuickMask(),
      toggleTimeline: () => {
        if (!isAnimationTimelineOpen) {
          setCanvasFullscreen(false);
          if (simpleModeActive) setSimpleMode(false);
        }
        setIsAnimationTimelineOpen((v) => !v);
      },
      toggleColorStudio: () => setIsColorStudioOpen((v) => !v),
      toggleRulersGuides: () => {
        setRulerModalWindow(null);
        setIsRulerModalOpen((v) => !v);
      },
      togglePanel: (id) => {
        setCanvasFullscreen(false);
        if (id === 'filters') {
          if (paletteFilterPanelOpen) {
            closeFilters();
            closeAdjustmentDialog();
          } else {
            openFilterRef.current();
          }
        } else if (id === 'align') {
          if (alignOpen) setAlignOpen(false);
          else openAlign();
        } else if (!isTouchCanvasMode) {
          dockActions.toggle(id);
        } else if (mobileSheet === id) {
          closeMobileSheet();
        } else {
          openMobileSheet(id);
        }
      },
      openFilter: (id) => {
        if (!paletteCanEdit()) return;
        setCanvasFullscreen(false);
        openFilterRef.current(id);
      },
      createAdjustment: (kind) => paletteWithActiveLayer((layer) => {
        if (canManageLayer(layer)) void createAdjustmentLayer(kind);
      }),
    };
    if (paletteBridgeRef.current) Object.assign(paletteBridgeRef.current, bridge);
    else paletteBridgeRef.current = bridge;
  });
  useEffect(() => {
    if (!canvas?.id || !isCanvasPresented || !isEngineReady || !onRegisterCommandPaletteBridge) return;
    onRegisterCommandPaletteBridge(paletteBridgeRef.current);
    return () => onRegisterCommandPaletteBridge(null);
  }, [canvas?.id, isCanvasPresented, isEngineReady, onRegisterCommandPaletteBridge]);

  // Canvas drop target; a file dropped anywhere else must not make the browser open it (and leave the canvas)
  const [imageDragOver, setImageDragOver] = useState(false);
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      if ((e.target as Element | null)?.closest?.('input[type="file"]')) return;
      e.preventDefault();
    };
    const hide = () => setImageDragOver(false);
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    window.addEventListener('drop', hide, true);
    window.addEventListener('dragend', hide);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
      window.removeEventListener('drop', hide, true);
      window.removeEventListener('dragend', hide);
    };
  }, []);

  // ---------- Layer masks ----------
  /** A real layer mask (a 'mask' layer, synced and saved): from the selection if there is one, else showing everything */
  const addLayerMask = async (layerId: string) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !onCreateLayer || !canvas) return;
    if (target.layerType === 'mask' || target.meta?.cel?.ref !== undefined) {
      warn('這裡不能加蒙版，請選圖層或圖層組。');
      return;
    }
    if (layersRef.current.some((l) => l.layerType === 'mask' && l.parentId === layerId)) {
      warn('這個圖層已經有蒙版了。');
      return;
    }
    // A group has no pixels of its own: its owner (or an admin) may mask it
    if (target.layerType === 'group' || target.layerType === 'adjustment' ? !canManageLayer(target) : !canEditPixels(target)) {
      warn('只能替自己可編輯的圖層加蒙版。');
      return;
    }
    const sel = selectionEngineRef.current?.hasSelection() ? selectionEngineRef.current.getMaskArray() : null;
    const mask = await onCreateLayer(`${target.name} 的蒙版`, 'normal', 'mask', layerId, layerId, { select: false });
    const item = mask && (await waitForLayerItem(mask.id));
    const te = tileEngineRef.current;
    const lm = layerManagerRef.current;
    if (!mask || !item || !te || !lm) return;
    // White shows, black (or erased) hides; compress in 128-tile chunks so 8000×8000 masks stay light on RAM
    const allCoords = te.getAllTileCoords();
    const tiles: TileData[] = [];
    for (let start = 0; start < allCoords.length; start += 128) {
      const raw = allCoords.slice(start, start + 128).map(({ col, row }): TileData => {
        const { x, y, width, height } = getTileBounds(col, row, te.tileSize, canvas.width, canvas.height);
        const data = new Uint8Array(width * height * 4);
        if (!sel) data.fill(255);
        else for (let dy = 0; dy < height; dy++) {
          for (let dx = 0; dx < width; dx++) {
            const i = (dy * width + dx) * 4;
            data[i] = data[i + 1] = data[i + 2] = sel[(y + dy) * canvas.width + x + dx];
            data[i + 3] = 255;
          }
        }
        return { col, row, width, height, compression: 'raw', data };
      });
      tiles.push(...(await compressTiles(raw)));
    }
    if (layerManagerRef.current !== lm || lm.getLayerItem(mask.id) !== item) return;
    lm.applyTiles(mask.id, tiles);
    scopedUndoRef.current.push({
      opId: `op_mask_${Date.now()}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId: mask.id,
      opType: 'STROKE',
      beforeTiles: [],
      afterTiles: tiles,
      timestamp: Date.now(),
      desc: '加圖層蒙版',
      layerCreated: { model: mask },
    });
    updateUndoRedoState();
    commitTilePatch(mask.id, tiles, false, '加圖層蒙版');
    if (sel) handleClearSelection();
    onSelectLayer?.(mask.id);
    warn('已加圖層蒙版：現在畫在蒙版上（黑色或橡皮擦隱藏、白色顯示）。點圖層縮圖回到圖層。', 4000);
  };

  // ---------- Text layers ----------
  const [textEdit, setTextEdit] = useState<{
    layerId: string | null;
    meta: LayerTextMeta;
    initial: Pick<LayerTextMeta, 'vertical' | 'fontFamily'>;
  } | null>(null);
  const [defaultTextVertical, setDefaultTextVertical] = useState(() => {
    try {
      return localStorage.getItem('atelier:defaultTextVertical') === 'true';
    } catch {
      return DEFAULT_TEXT.vertical;
    }
  });
  const [defaultTextFontFamily, setDefaultTextFontFamily] = useState(() => {
    try {
      return localStorage.getItem('atelier:defaultTextFont')?.trim() || DEFAULT_TEXT.fontFamily;
    } catch {
      return DEFAULT_TEXT.fontFamily;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('atelier:defaultTextVertical', String(defaultTextVertical));
      localStorage.setItem('atelier:defaultTextFont', defaultTextFontFamily);
    } catch {
      // Restricted storage still allows preferences for the current session.
    }
  }, [defaultTextVertical, defaultTextFontFamily]);
  const changeTextDirection = (vertical: boolean) => {
    setDefaultTextVertical(vertical);
    setTextEdit((edit) => edit ? { ...edit, meta: { ...edit.meta, vertical } } : edit);
  };
  const changeTextFont = (fontFamily: string) => {
    setDefaultTextFontFamily(fontFamily);
    setTextEdit((edit) => edit ? { ...edit, meta: { ...edit.meta, fontFamily } } : edit);
  };
  const importedTextFont = useSyncExternalStore(subscribeFontLibrary,
    () => getImportedFonts().find((font) => font.family === textEdit?.meta.fontFamily));
  const textHitAt = (local: { x: number; y: number }) =>
    [...layersRef.current].sort((a, b) => b.sortOrder - a.sortOrder).find((l) => {
      if (l.layerType !== 'text' || !l.meta?.text || !l.isVisible) return false;
      const b = textBounds(l.meta.text);
      return local.x >= b.x && local.y >= b.y && local.x <= b.x + b.width && local.y <= b.y + b.height;
    });
  const editTextLayer = (layer: LayerModel) => {
    if (!canEditPixels(layer)) {
      warn('這是其他畫友的文字圖層，不能編輯。');
      return;
    }
    const meta = normalizeTextMeta(layer.meta?.text);
    if (!meta) return;
    onSelectLayer?.(layer.id);
    const item = layerManagerRef.current?.getLayerItem(layer.id);
    if (item) item.sprite.visible = false; // the live preview stands in for it while editing
    setTextEdit({ layerId: layer.id, meta, initial: meta });
  };
  /** Text tool click: edit the text layer under it, or start a new text there */
  const handleTextTool = (local: { x: number; y: number }) => {
    if (isGuest) {
      warn('訪客不能新增文字，請先登入。');
      return;
    }
    if (isCanvasViewer) {
      warn(t.collab.viewerReadOnlyWarn);
      return;
    }
    const hit = textHitAt(local);
    if (hit) editTextLayer(hit);
    else {
      const initial = { vertical: defaultTextVertical, fontFamily: defaultTextFontFamily };
      setTextEdit({
        layerId: null,
        initial,
        meta: { ...DEFAULT_TEXT, ...initial, color: brushProps.color, x: Math.round(local.x), y: Math.round(local.y) },
      });
    }
  };
  const previewText = (meta: LayerTextMeta) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te) return;
    lm.clearPreview();
    if (!meta.content.trim()) return;
    const r = renderText(meta);
    lm.drawPreviewCanvas(r.canvas, r.x, r.y);
  };
  // The canvas shows the text as it will be while it is typed (this screen only)
  useEffect(() => {
    if (textEdit) previewText(textEdit.meta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textEdit?.meta, importedTextFont]);
  const endTextEdit = () => {
    setTextEdit(null);
    layerManagerRef.current?.clearPreview();
    layerManagerRef.current?.syncLayers(displayLayersRef.current); // shows the edited layer again
  };

  // Live role-change feedback: when changed online, immediately enter/exit read-only state
  const currentCanvasId = canvas?.id ?? null;
  const prevCanvasRoleRef = useRef<{ canvasId: string | null; role: typeof currentCanvasRole }>({
    canvasId: currentCanvasId,
    role: currentCanvasRole,
  });
  useEffect(() => {
    const prev = prevCanvasRoleRef.current;
    if (prev.canvasId !== currentCanvasId) {
      prevCanvasRoleRef.current = { canvasId: currentCanvasId, role: currentCanvasRole };
      return;
    }
    if (prev.role !== currentCanvasRole) {
      const hadPrev = prev.role !== undefined;
      prevCanvasRoleRef.current = { canvasId: currentCanvasId, role: currentCanvasRole };
      if (!isGuest && user?.serverRole !== 'admin') {
        if (currentCanvasRole === 'viewer') {
          if (textEdit) endTextEdit();
          if (transformLayerIdRef.current) cancelTransform();
          warn(t.collab.roleChangedToViewer, 3500);
        } else if (hadPrev && currentCanvasRole === 'editor') {
          warn(t.collab.roleChangedToEditor, 2800);
        } else if (hadPrev && currentCanvasRole === 'admin') {
          warn(t.collab.roleChangedToAdmin, 2800);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCanvasId, currentCanvasRole, isGuest, user?.serverRole]);
  /** The text is drawn into its layer and sent as tiles (every screen shows the same pixels); meta keeps it editable */
  const commitText = async (meta: LayerTextMeta) => {
    const editing = textEdit;
    endTextEdit();
    if (!editing || !canvas) return;
    if (meta.vertical !== editing.initial.vertical) setDefaultTextVertical(meta.vertical);
    if (meta.fontFamily !== editing.initial.fontFamily) setDefaultTextFontFamily(meta.fontFamily);
    let layer = editing.layerId ? layersRef.current.find((l) => l.id === editing.layerId) ?? null : null;
    const metaBefore: LayerMeta | null = layer ? layer.meta ?? null : null;
    const metaAfter: LayerMeta = { ...(layer?.meta ?? {}), text: meta };
    if (layer) {
      onUpdateLayerProps?.(layer.id, { meta: metaAfter });
    } else {
      const name = meta.content.split('\n')[0].trim().slice(0, 16) || '文字';
      layer = (await onCreateLayer?.(name, 'normal', 'text', activeLayerRef.current?.id ?? null, undefined, { meta: metaAfter })) ?? null;
    }
    const item = layer && (await waitForLayerItem(layer.id));
    const te = tileEngineRef.current;
    if (!layer || !item || !te) return;
    const next = renderText(meta);
    const old = metaBefore?.text ? renderText(metaBefore.text) : null;
    const rects = [next, ...(old ? [old] : [])].map((r) => ({ x: r.x, y: r.y, w: r.canvas.width, h: r.canvas.height }));
    const coordKeys = new Map<string, { col: number; row: number }>();
    for (const r of rects) {
      for (const c of te.getDirtyTilesForBounds(Math.max(0, r.x), Math.max(0, r.y), Math.min(canvas.width, r.x + r.w), Math.min(canvas.height, r.y + r.h))) {
        coordKeys.set(`${c.col}_${c.row}`, c);
      }
    }
    const lm = layerManagerRef.current!;
    const coords = Array.from(coordKeys.values());
    const diff = diffTilesAsync(lm, layer.id, coords, () => {
      // A text layer holds only its text: clear the old block, draw the new one
      for (const r of rects.slice(1)) {
        const x0 = Math.max(0, r.x);
        const y0 = Math.max(0, r.y);
        const x1 = Math.min(canvas.width, r.x + r.w);
        const y1 = Math.min(canvas.height, r.y + r.h);
        if (x1 > x0 && y1 > y0) lm.clearLayerRegion(layer.id, x0, y0, x1 - x0, y1 - y0);
      }
      lm.stampCanvasOnLayer(layer.id, next.canvas, next.x, next.y);
    });
    lm.syncPingPong(layer.id);
    const createdFlag = editing.layerId ? undefined : { model: layer };
    const textLayerId = layer.id;
    commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      scopedUndoRef.current.push({
        opId: `op_text_${Date.now()}`,
        userId: userRef.current?.id || 'guest',
        layerId: textLayerId,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        timestamp: Date.now(),
        desc: '文字',
        metaBefore,
        metaAfter,
        // Undoing a brand-new text removes its layer instead of leaving it empty
        layerCreated: createdFlag,
      });
      updateUndoRedoState();
      commitTilePatch(textLayerId, afterTiles, false, '文字', true, beforeTiles);
    });
  };

  // ---------- Align & Distribute (對齊・均分) ----------
  const alignTargetsList = useMemo(
    () => resolveAlignTargets(layers, activeLayer?.id ?? null, selectedLayerIds),
    [layers, activeLayer?.id, selectedLayerIds],
  );
  // Mid-transform, while typing text or with a filter previewing, the layer's pixels are not settled
  const alignBusy = Boolean(isTransformActive || textEdit || filterModalOpenRef.current);

  const keyframeHandlesActive = Boolean(
    isAnimationTimelineOpen &&
    keyframePanelOpen &&
    showKeyframeHandles &&
    !isTransformActive &&
    !textEdit &&
    !isResizeModalOpen &&
    !filterModalOpenRef.current &&
    activeLayer &&
    activeLayer.layerType !== 'mask' &&
    canManageLayer(activeLayer) &&
    canvas
  );

  const activeKeyframeBaseRect: KeyframeBaseRect = useMemo(() => {
    if (!canvas) return { x: 0, y: 0, width: 100, height: 100 };
    const fallback: KeyframeBaseRect = {
      x: Math.round(canvas.width * 0.2),
      y: Math.round(canvas.height * 0.2),
      width: Math.max(80, Math.round(canvas.width * 0.6)),
      height: Math.max(80, Math.round(canvas.height * 0.6)),
    };
    if (!keyframeHandlesActive || !activeLayer) return fallback;
    const lm = layerManagerRef.current;
    const ts = tileEngineRef.current?.tileSize ?? DEFAULT_TILE_SIZE;
    if (!lm) return fallback;

    const collectIds = (rootId: string): string[] => {
      const out = [rootId];
      const stack = [rootId];
      while (stack.length) {
        const pid = stack.pop()!;
        for (const l of layers) {
          if (l.parentId === pid && l.layerType !== 'mask') {
            out.push(l.id);
            if (l.layerType === 'group') stack.push(l.id);
          }
        }
      }
      return out;
    };

    const ids = activeLayer.layerType === 'group' ? collectIds(activeLayer.id) : [activeLayer.id];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of ids) {
      const tiles = lm.occupiedTiles(id);
      if (!tiles || tiles.length === 0) continue;
      for (const tc of tiles) {
        const x0 = Math.max(0, tc.col * ts);
        const y0 = Math.max(0, tc.row * ts);
        const x1 = Math.min(canvas.width, (tc.col + 1) * ts);
        const y1 = Math.min(canvas.height, (tc.row + 1) * ts);
        if (x0 < minX) minX = x0;
        if (y0 < minY) minY = y0;
        if (x1 > maxX) maxX = x1;
        if (y1 > maxY) maxY = y1;
      }
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return fallback;
    const w = Math.max(80, maxX - minX);
    const h = Math.max(80, maxY - minY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    return {
      x: Math.max(0, Math.min(canvas.width - w, cx - w / 2)),
      y: Math.max(0, Math.min(canvas.height - h, cy - h / 2)),
      width: Math.min(canvas.width, w),
      height: Math.min(canvas.height, h),
    };
  }, [keyframeHandlesActive, activeLayer, layers, canvas]);

  const activeMotionPath = useMemo(() => {
    if (
      !isAnimationTimelineOpen ||
      !showMotionPath ||
      isTransformActive ||
      textEdit ||
      isResizeModalOpen ||
      filterModalOpenRef.current ||
      !activeLayer ||
      !canvas
    ) {
      return null;
    }
    const override =
      liveKeyframePreview && liveKeyframePreview.layerId === activeLayer.id
        ? { frame: liveKeyframePreview.frame, evaluated: liveKeyframePreview.evaluated }
        : null;
    return sampleKeyframeMotionPath(layers, activeLayer.id, canvas.width, canvas.height, override);
  }, [
    isAnimationTimelineOpen,
    showMotionPath,
    isTransformActive,
    textEdit,
    isResizeModalOpen,
    activeLayer,
    canvas,
    layers,
    liveKeyframePreview,
  ]);
  const alignBlockReason = alignOpen
    ? alignTargetsBlocker(alignTargetsList, {
      busy: alignBusy,
      canEdit: canEditPixels,
      movedByKeyframes: (id) => movedByKeyframes(layers, id),
    })
    : null;
  const liveAlignTargets = () => {
    const list = layersRef.current;
    const targets = resolveAlignTargets(list, activeLayerRef.current?.id ?? null, selectedLayerIdsRef.current);
    if (targets.some(({ members }) => members.some(rejectAdjustmentPixels))) return null;
    // The window may be a render behind: re-check against live layers and busy refs
    const blocked = alignTargetsBlocker(targets, {
      busy: Boolean(transformLayerIdRef.current || filterModalOpenRef.current),
      canEdit: canEditPixels,
      movedByKeyframes: (id) => movedByKeyframes(list, id),
    });
    return blocked ? null : targets;
  };
  const liveGuideSummary = () => {
    const mgr = RulerManager.getInstance();
    return summarizeGuides(mgr.getActiveGuides(), mgr.state.guides.selectedIds);
  };
  const alignGuideSummary = useMemo(
    () => {
      void alignGuidesVersion;
      return liveGuideSummary();
    },
    [alignGuidesVersion],
  );
  const alignHasVectorTarget = useMemo(
    () => alignTargetsList.some((u) => u.members.some((m) => m.layerType === 'vector')),
    [alignTargetsList],
  );
  const alignHasTextTarget = useMemo(
    () => alignTargetsList.some((u) => u.members.some((m) => m.layerType === 'text')),
    [alignTargetsList],
  );
  const alignSingleVectorRoot =
    alignTargetsList.length === 1 && !alignTargetsList[0].isGroup && alignTargetsList[0].root.layerType === 'vector'
      ? alignTargetsList[0].root
      : null;
  const alignSingleVectorStrokes = alignSingleVectorRoot
    ? (vectorEngineRef.current?.getStrokes(alignSingleVectorRoot.id) ?? (activeLayer?.id === alignSingleVectorRoot.id ? vectorStrokesList : []))
    : [];
  const alignVectorStrokeCount = alignSingleVectorStrokes.length;
  const alignSelectedVectorStrokeCount = alignSingleVectorRoot && activeLayer?.id === alignSingleVectorRoot.id
    ? selectedStrokeIds.filter((id) => alignSingleVectorStrokes.some((s) => s.id === id)).length
    : 0;
  const alignCanTargetVectorStrokes = Boolean(alignSingleVectorRoot && alignVectorStrokeCount > 0);
  const runAlign = (x: AlignX | null, y: AlignY | null, basis: AlignBasis, allowCrop?: boolean, options?: AlignUiOptions) => {
    const targets = liveAlignTargets();
    if (!targets) return Promise.resolve('failed' as const);
    return alignTargets(targets, x, y, basis, allowCrop, {
      ...options,
      guideSummary: liveGuideSummary(),
      selectedStrokeIds: selectedStrokeIdsRef.current,
    });
  };
  const runDistribute = (mode: DistributeMode, basis: AlignBasis, allowCrop?: boolean, options?: AlignUiOptions) => {
    const targets = liveAlignTargets();
    if (!targets) return Promise.resolve('failed' as const);
    return distributeTargets(targets, mode, basis, allowCrop, {
      ...options,
      guideSummary: liveGuideSummary(),
      selectedStrokeIds: selectedStrokeIdsRef.current,
    });
  };
  const openAlign = (layerId?: string) => {
    const useSingleLayer = layerId && !selectedLayerIdsRef.current.has(layerId);
    const targets = resolveAlignTargets(layersRef.current, layerId ?? activeLayerRef.current?.id ?? null,
      useSingleLayer ? undefined : selectedLayerIdsRef.current);
    if (targets.some(({ members }) => members.some(rejectAdjustmentPixels))) return;
    if (useSingleLayer) {
      setSelectedLayerIds(new Set());
      if (layerId !== activeLayerRef.current?.id) onSelectLayer?.(layerId);
    }
    setAlignOpen(true);
  };
  const alignTargetLabel = alignTargetsList.length > 1
    ? t.align.targetCount.replace('{count}', String(alignTargetsList.length))
    : (alignTargetsList[0]?.root.name ?? null);

  const toRawPointerSample = (e: PointerEvent, local: { x: number; y: number }): RawPointerSample => ({
    x: local.x,
    y: local.y,
    pressure: e.pointerType === 'pen' || e.pointerType === 'touch' ? Math.max(0, Math.min(1, e.pressure || 0.5)) : (e.buttons & 1 ? 1 : 0),
    tiltX: Number.isFinite(e.tiltX) ? e.tiltX : 0,
    tiltY: Number.isFinite(e.tiltY) ? e.tiltY : 0,
    pointerType: e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse',
    buttons: e.buttons,
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
  });

  const clearActiveLayerWithUndo = () => {
    const layer = activeLayerRef.current;
    if (rejectAdjustmentPixels(layer)) return;
    if (selectionEngineRef.current?.hasSelection()) {
      selection.deleteSelection('清除選取內容');
      return;
    }
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!layer || !lm || !te || !canvas) return;
    if (layer.layerType === 'group' || !canEditPixels(layer)) {
      warn('請先選取自己可編輯、未鎖定的圖層。', 2500);
      return;
    }
    const coords = te.getDirtyTilesForBounds(0, 0, canvas.width, canvas.height);
    const layerId = layer.id;
    commitInOrder(() => {
      const diff = diffTilesAsync(lm, layerId, coords, () => {
        lm.clearLayer(layerId);
      }, 'before');
      lm.syncPingPong(layerId);
      return diff;
    }, (res) => {
      if (!res || (!res.beforeTiles.length && !res.afterTiles.length)) return;
      scopedUndoRef.current.push({
        opId: `op_clear_layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId: userRef.current?.id || user?.id || 'guest',
        layerId,
        opType: 'STROKE',
        beforeTiles: res.beforeTiles,
        afterTiles: res.afterTiles,
        timestamp: Date.now(),
        desc: `清除圖層「${layer.name}」`,
      });
      updateUndoRedoState();
      commitTilePatch(layerId, res.afterTiles, false, '清除圖層');
      warn('🧹 已清除圖層內容', 1600);
    });
  };

  const handleTouchCut = () => {
    if (rejectAdjustmentPixels(activeLayerRef.current)) return;
    if (selectionEngineRef.current?.hasSelection()) {
      selection.cutSelection();
      return;
    }
    const layer = activeLayerRef.current;
    if (!layer) return;
    copyLayers([layer.id]);
    const wait = pendingCopyRef.current ?? Promise.resolve();
    void wait.then(() => clearActiveLayerWithUndo());
  };

  const handleTouchCopy = () => {
    if (selectionEngineRef.current?.hasSelection()) {
      void selection.copySelection().then((ok) => {
        if (ok) warn('📋 已複製選取內容', 1600);
      });
      return;
    }
    if (activeLayerRef.current) copyLayers([activeLayerRef.current.id]);
  };

  const handleTouchCopyAll = () => {
    void selection.copyMerged();
  };

  const handleTouchDuplicate = () => {
    if (autoActionBusyRef.current) return;
    if (selectionEngineRef.current?.hasSelection()) {
      void selection.copySelection().then((ok) => {
        if (ok) pasteClipboard();
      });
      return;
    }
    if (activeLayerRef.current) duplicateLayersFromUser([activeLayerRef.current.id]);
  };

  const handleTouchPaste = () => {
    if (autoActionBusyRef.current) return;
    void pasteClipboard().then((pasted) => { if (!pasted) void pasteLayers(); });
  };

  const waitForSelectedLayer = (id: string, signal?: AbortSignal) =>
    waitForLayerState(() => activeLayerRef.current?.id === id && layersRef.current.some((layer) => layer.id === id), signal);
  const autoActionUserId = () => userRef.current?.id || user?.id || 'guest';
  const canInsertNextTo = (anchor: LayerModel) => {
    if (!anchor.parentId) return true;
    const parent = layersRef.current.find((layer) => layer.id === anchor.parentId);
    return Boolean(parent && folderAccess.canAdd(parent));
  };

  const updateAutoActionLayerProps = async (layer: LayerModel, before: LayerPropsSnapshot, after: LayerPropsSnapshot) => {
    if (!paletteCanUpdateLayer(layer, after) || !await applyLayerProps(layer.id, after)) return false;
    scopedUndoRef.current.push({
      opId: crypto.randomUUID(), opType: 'LAYER_PROPS', userId: autoActionUserId(), layerId: layer.id,
      beforeTiles: [], afterTiles: [], propsBefore: before, propsAfter: after, timestamp: Date.now(),
    });
    return true;
  };

  const checkAutoActionCancellation = () => {
    if (autoActionContextRef.current?.signal?.aborted) throw new AutoActionStepError('cancelled');
  };

  const flipAutoActionCanvas = async (axis: AutoActionParams['canvas.flip']['axis']) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te || !canvas) return false;
    const { width, height } = canvas;
    const horizontal = axis === 'horizontal';
    const layersToFlip = layersRef.current.filter((layer) => layer.layerType === 'raster' && canEditPixels(layer));
    const flipped: Array<{ layerId: string; beforeTiles: TileData[]; afterTiles: TileData[]; isCurrent: () => boolean }> = [];
    for (const layer of layersToFlip) {
      const item = lm.getLayerItem(layer.id);
      if (!item) return false;
      const version = item.version;
      const isCurrent = () => layerManagerRef.current === lm && lm.getLayerItem(layer.id) === item &&
        item.version === version && canEditPixels(item.model);
      const occupied = lm.occupiedTiles(layer.id);
      const coords = new Map<string, TileCoord>();
      for (const coord of occupied ?? te.getAllTileCoords()) {
        coords.set(`${coord.col}_${coord.row}`, coord);
        if (!occupied) continue;
        const rect = getTileBounds(coord.col, coord.row, te.tileSize, width, height);
        const x = horizontal ? width - rect.x - rect.width : rect.x;
        const y = horizontal ? rect.y : height - rect.y - rect.height;
        const mirrored = te.getDirtyTilesForBounds(x, y, x + rect.width - 1, y + rect.height - 1);
        for (const next of mirrored) coords.set(`${next.col}_${next.row}`, next);
      }
      const batch = [...coords.values()];
      const beforeTiles: TileData[] = [];
      const afterTiles: TileData[] = [];
      for (let index = 0; index < batch.length; index += 32) {
        checkAutoActionCancellation();
        const chunk = batch.slice(index, index + 32);
        const rects = chunk.map(({ col, row }) => {
          const rect = getTileBounds(col, row, te.tileSize, width, height);
          return {
            x: horizontal ? width - rect.x - rect.width : rect.x,
            y: horizontal ? rect.y : height - rect.y - rect.height,
            w: rect.width, h: rect.height,
          };
        });
        const [before, source] = await Promise.all([tilesAsync(lm, layer.id, chunk), lm.readAsync(layer.id, rects)]);
        if (!isCurrent()) return false;
        const after = chunk.map(({ col, row }, i): TileData => {
          const { w, h } = rects[i];
          const pixels = source[i];
          if (pixels.length !== w * h * 4) throw new AutoActionStepError('canvas_flip_failed');
          const data = new Uint8Array(pixels.length);
          for (let y = 0; y < h; y++) {
            const srcY = horizontal ? y : h - y - 1;
            for (let x = 0; x < w; x++) {
              const srcX = horizontal ? w - x - 1 : x;
              const from = (srcY * w + srcX) * 4;
              const to = (y * w + x) * 4;
              data[to] = pixels[from];
              data[to + 1] = pixels[from + 1];
              data[to + 2] = pixels[from + 2];
              data[to + 3] = pixels[from + 3];
            }
          }
          return { col, row, width: w, height: h, compression: 'raw', data };
        });
        beforeTiles.push(...before);
        afterTiles.push(...await compressTiles(after));
      }
      flipped.push({ layerId: layer.id, beforeTiles, afterTiles, isCurrent });
    }
    checkAutoActionCancellation();
    if (!flipped.length || !flipped.every(({ isCurrent }) => isCurrent())) return false;
    const desc = t.autoActions.steps['canvas.flip'];
    for (const { layerId, beforeTiles, afterTiles } of flipped) {
      if (!afterTiles.length) continue;
      lm.applyTiles(layerId, afterTiles);
      scopedUndoRef.current.push({
        opId: crypto.randomUUID(), layerId, opType: 'STROKE', userId: autoActionUserId(),
        beforeTiles, afterTiles, timestamp: Date.now(), desc,
      });
      commitTilePatch(layerId, afterTiles, false, desc);
    }
    return true;
  };

  const canBakeAutoActionLayer = (layer: LayerModel) => {
    const owner = layer.layerType === 'mask' ? layersRef.current.find(({ id }) => id === layer.parentId) : layer;
    return Boolean(owner && !layer.isLocked && !owner.isLocked && canManageLayer(owner) && paletteCanDeleteLayer(layer)
      && (!paletteP2PActor || !owner.ownerId || owner.ownerId === paletteP2PActor.userId));
  };

  const visibleBakeTargets = (source: readonly LayerModel[], hierarchy: LayerHierarchy) => {
    const visible = source.filter((layer) => hierarchy.visible(layer));
    const removable = visible.filter((layer) => layer.layerType !== 'group' ||
      [...hierarchy.descendants(layer.id)].every((child) => hierarchy.visible(child)));
    const affected = new Set(removable.map(({ id }) => id));
    const masks = layersRef.current.filter((layer) => layer.layerType === 'mask' && layer.parentId && affected.has(layer.parentId));
    if (![...removable, ...masks].every(canBakeAutoActionLayer)) return null;
    return filterTopLevelSelectedLayers(layersRef.current, affected);
  };

  const readAutoActionCompositeTiles = async (
    read: (rects: { x: number; y: number; w: number; h: number }[]) => Promise<Uint8Array[]>,
    isCurrent: () => boolean,
  ) => {
    const te = tileEngineRef.current;
    if (!canvas || !te) return null;
    const coords = te.getAllTileCoords();
    const tiles: TileData[] = [];
    for (let index = 0; index < coords.length; index += 32) {
      checkAutoActionCancellation();
      const chunk = coords.slice(index, index + 32);
      const rects = chunk.map(({ col, row }) => {
        const { x, y, width, height } = getTileBounds(col, row, te.tileSize, canvas.width, canvas.height);
        return { x, y, w: width, h: height };
      });
      const pixels = await read(rects);
      if (!isCurrent() || pixels.some((data, i) => data.length !== rects[i].w * rects[i].h * 4)) return null;
      const raw = chunk.flatMap(({ col, row }, i): TileData[] => pixels[i].some(Boolean) ? [{
        col, row, width: rects[i].w, height: rects[i].h, compression: 'raw', data: pixels[i],
      }] : []);
      tiles.push(...await compressTiles(raw));
    }
    checkAutoActionCancellation();
    return isCurrent() ? tiles : null;
  };

  const bakeAutoActionLayers = async (
    lm: LayerManager, anchor: LayerModel, targets: readonly LayerModel[], tiles: TileData[],
    options: { desc: string; name?: string; parentId: string | null; preserveLayer?: boolean; mask?: { model: LayerModel; tiles: TileData[] } },
  ) => {
    const { desc, parentId, preserveLayer, mask } = options;
    const isDeletableNow = ({ id }: LayerModel) => {
      const current = layersRef.current.find((layer) => layer.id === id);
      return Boolean(current && canBakeAutoActionLayer(current));
    };
    checkAutoActionCancellation();
    if (layerManagerRef.current !== lm || !targets.every(isDeletableNow)) return false;
    const meta: LayerMeta = preserveLayer ? { ...anchor.meta } : { paletteColor: anchor.meta?.paletteColor };
    delete meta.text;
    delete meta.adjustment;
    const created = await onCreateLayer?.(options.name ?? desc,
      preserveLayer ? anchor.blendMode : 'normal', 'raster', anchor.id, parentId, { meta, select: false });
    if (!created) return false;
    const props = preserveLayer
      ? { opacity: anchor.opacity, isVisible: anchor.isVisible, clipToBelow: anchor.clipToBelow, alphaLocked: anchor.alphaLocked }
      : { isVisible: anchor.layerType !== 'adjustment' || anchor.isVisible };
    recordLayerCreation(created, tiles, { desc });
    if (!(await waitForLayerItem(created.id)) || layerManagerRef.current !== lm) return false;
    if (!await applyLayerProps(created.id, props)) return false;
    if (mask) {
      const replacementMask = await onCreateLayer?.(mask.model.name, 'normal', 'mask', created.id, created.id,
        { meta: mask.model.meta, select: false });
      if (!replacementMask) return false;
      recordLayerCreation({ ...replacementMask, isVisible: mask.model.isVisible }, mask.tiles, { desc });
      if (!(await waitForLayerItem(replacementMask.id)) || layerManagerRef.current !== lm ||
        !await applyLayerProps(replacementMask.id, { isVisible: mask.model.isVisible })) return false;
      if (mask.tiles.length) {
        lm.applyTiles(replacementMask.id, mask.tiles);
        commitTilePatch(replacementMask.id, mask.tiles, false, desc);
      }
    }
    for (const target of targets) {
      checkAutoActionCancellation();
      if (!isDeletableNow(target) || !await deleteLayerWithUndo(target.id)) return false;
    }
    if (layerManagerRef.current !== lm || !lm.getLayerItem(created.id)) return false;
    if (tiles.length) {
      lm.applyTiles(created.id, tiles);
      commitTilePatch(created.id, tiles, false, desc);
    }
    onSelectLayer?.(created.id);
    return waitForSelectedLayer(created.id);
  };

  const rasterizeAutoActionLayer = async (layer: LayerModel) => {
    if (!canBakeAutoActionLayer(layer)) return false;
    if (layer.layerType === 'raster') return true;
    const lm = layerManagerRef.current;
    if (!lm || !canvas || !onSelectLayer || !canInsertNextTo(layer)) return false;
    const desc = t.autoActions.steps['layer.rasterize'];
    const parentId = layer.parentId ?? null;
    if (layer.layerType === 'text' || layer.layerType === 'vector') {
      const item = lm.getLayerItem(layer.id);
      const version = item?.version;
      const saved = await snapshotLayerContent(layer);
      if (!item || lm.getLayerItem(layer.id) !== item || item.version !== version ||
        (saved.mask && !canBakeAutoActionLayer(saved.mask.model))) return false;
      return bakeAutoActionLayers(lm, layer, [layer], saved.tiles, { desc, name: layer.name, parentId, preserveLayer: true, mask: saved.mask });
    }
    if (layer.layerType !== 'adjustment') return false;
    const access = projectAccessLocalRef.current;
    if (!access?.ready) return false;
    const models = access.readExportLayers();
    const hierarchy = new LayerHierarchy(models);
    const shown = hierarchy.byId.get(layer.id);
    if (!shown) return false;
    const scope = hierarchy.adjustmentScope(shown);
    const siblings = hierarchy.childrenOf(parentId);
    const position = siblings.findIndex(({ id }) => id === layer.id);
    if (position < 0) return false;
    let start = 0;
    if (scope.kind === 'clip') {
      start = siblings.findIndex(({ id }) => id === scope.baseId);
      if (start < 0 || start >= position || siblings[start].blendMode !== 'normal') return false;
    }
    const roots = hierarchy.visible(shown) ? siblings.slice(start, position + 1) : [shown];
    const source = roots.flatMap((root) => [root, ...hierarchy.descendants(root.id)]);
    const targets = visibleBakeTargets(source, hierarchy);
    const mask = layersRef.current.find((candidate) => candidate.layerType === 'mask' && candidate.parentId === layer.id);
    if (!targets || (mask && !canBakeAutoActionLayer(mask))) return false;
    if (!hierarchy.visible(shown)) return bakeAutoActionLayers(lm, layer, [layer], [], { desc, name: layer.name, parentId, preserveLayer: true });
    const revision = lm.getVisibleCompositeVersion();
    const isCurrent = () => layerManagerRef.current === lm && lm.getVisibleCompositeVersion() === revision;
    const ids = new Set(source.map(({ id }) => id));
    const items = (await access.readLayers()).flatMap((item) => {
      if (!ids.has(item.layer.id)) return [];
      const model = item.layer;
      return [{ ...item, layer: model.parentId === parentId ? { ...model, parentId: null } : model }];
    });
    if (!isCurrent()) return false;
    const baked = compositeLayers(items, canvas.width, canvas.height, null);
    const ctx = baked.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    const tiles = await readAutoActionCompositeTiles(async (rects) => rects.map(({ x, y, w, h }) => {
      const straight = ctx.getImageData(x, y, w, h).data;
      const data = new Uint8Array(straight);
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        data[i] = Math.round(data[i] * alpha);
        data[i + 1] = Math.round(data[i + 1] * alpha);
        data[i + 2] = Math.round(data[i + 2] * alpha);
      }
      return data;
    }), isCurrent);
    baked.width = baked.height = 0;
    return Boolean(tiles && await bakeAutoActionLayers(lm, layer, targets, tiles, { desc, name: layer.name, parentId }));
  };

  const flattenAutoActionLayers = async () => {
    const lm = layerManagerRef.current;
    if (!lm || !onSelectLayer) return false;
    const hierarchy = new LayerHierarchy(displayLayersRef.current);
    const source = [...hierarchy.descendants(null)];
    const targets = visibleBakeTargets(source, hierarchy);
    const anchor = [...hierarchy.childrenOf(null)].reverse().find((layer) => hierarchy.visible(layer));
    if (!targets?.length || !anchor || !source.some((layer) => layer.layerType !== 'group' && hierarchy.visible(layer))) return false;
    const revision = lm.getVisibleCompositeVersion();
    const tiles = await readAutoActionCompositeTiles((rects) => lm.readCompositeRegionsAsync(rects),
      () => layerManagerRef.current === lm && lm.getVisibleCompositeVersion() === revision);
    return Boolean(tiles && await bakeAutoActionLayers(lm, anchor, targets, tiles, {
      desc: t.autoActions.steps['layer.flatten_visible'], parentId: null,
    }));
  };

  const autoActionDeps: AutoActionHostDeps = {
    undo: scopedUndoRef.current,
    undoNow: async (groupId) => {
      const context = autoActionContextRef.current;
      if (context && (context.lm !== layerManagerRef.current || context.userId !== autoActionUserId())) return;
      closeAdjustmentDialog();
      await queueHistoryAction(() => undoNow(groupId));
    },
    getUserId: () => autoActionContextRef.current?.userId ?? autoActionUserId(),
    isReadOnly: () => {
      const context = autoActionContextRef.current;
      return !canvas || !isCanvasPresented || isGuest || isCanvasViewer ||
        Boolean(context && (context.lm !== layerManagerRef.current || context.userId !== autoActionUserId()));
    },
    getActiveLayer: () => activeLayerRef.current,
    canManageLayer,
    canEditPixels: (layer) => layer.layerType === 'adjustment' ? canBakeAutoActionLayer(layer) : canEditPixels(layer),
    flipCanvas: flipAutoActionCanvas,
    resizeCanvas: async ({ width, height, anchor, offsetX, offsetY }) => {
      if (!canvas || !(isOffline || isAdmin) || isP2PRoomActive) return false;
      const anchorKey: AnchorKey = anchor === 'tc' ? 't' : anchor === 'cl' ? 'l' : anchor === 'cr' ? 'r' : anchor === 'bc' ? 'b' : (anchor ?? 'c');
      const { ax, ay } = getAnchorDef(anchorKey);
      const x = offsetX ?? Math.round((width - canvas.width) * ax);
      const y = offsetY ?? Math.round((height - canvas.height) * ay);
      if (width === canvas.width && height === canvas.height && !x && !y) return true;
      const context = autoActionContextRef.current;
      await projectAccessLocalRef.current?.flushEdits();
      if (isOffline) await OfflineSessionStore.flushPendingWrites();
      checkAutoActionCancellation();
      await handleResizeCanvas(width, height, x, y);
      if (!context) return true;
      for (let attempt = 0; attempt < 400; attempt++) {
        if (context.userId !== autoActionUserId()) return false;
        const next = layerManagerRef.current;
        const access = projectAccessLocalRef.current;
        if (next && next !== context.lm && access?.ready) {
          if (access.canvasId !== context.canvasId) return false;
          context.lm = next;
          return !autoActionDepsRef.current.isReadOnly();
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    },
    renameLayer: async (layer, name) => layer.name === name ||
      updateAutoActionLayerProps(layer, { name: layer.name }, { name }),
    setLayerPaletteColor: (layer, color) =>
      updateAutoActionLayerProps(layer, { meta: layer.meta ?? null }, { meta: { ...layer.meta, paletteColor: color } }),
    rasterizeLayer: rasterizeAutoActionLayer,
    flattenVisibleLayers: flattenAutoActionLayers,
    exportWithPreset: (params) => new Promise<boolean>((complete) => {
      const event = new CustomEvent('atelier:auto-action-export-preset', {
        cancelable: true, detail: { ...params, complete, signal: autoActionContextRef.current?.signal },
      });
      if (window.dispatchEvent(event)) complete(false);
    }),
    resolveLayerName: (key) => t.autoActions.layerNames[key],
    createLayer: async (anchor, { name, blendMode, opacity, clipToBelow }) => {
      if (!canInsertNextTo(anchor)) return false;
      const count = layersRef.current.filter((layer) => layer.layerType !== 'vector' && layer.layerType !== 'group').length + 1;
      const created = await onCreateLayer?.(name ?? `${t.layers.rasterLayer} ${count}`, blendMode ?? 'normal', 'raster', anchor.id, anchor.parentId);
      if (!created) return false;
      const props = { opacity: opacity ?? created.opacity, clipToBelow: clipToBelow ?? created.clipToBelow };
      recordLayerCreation({ ...created, ...props });
      if ((opacity !== undefined || clipToBelow !== undefined) && !await applyLayerProps(created.id, props)) return false;
      if (!await waitForLayerItem(created.id)) return false;
      onSelectLayer?.(created.id);
      return waitForSelectedLayer(created.id);
    },
    duplicateLayer: async (layer) => {
      if (!canInsertNextTo(layer)) return false;
      const clip = await snapshotCopiedLayers([layer.id]);
      const id = clip && await pasteCopiedLayers(clip, layer);
      return Boolean(id && await waitForSelectedLayer(id));
    },
    mergeDown: async (layer) => {
      if (rejectAdjustmentPixels(layer) || isRedrawnLayer(layer) || layer.layerType === 'mask' ||
        !canManageLayer(layer) || !canEditPixels(layer)) return false;
      const below = getMergeBelow(layer);
      if (!below) return 'no_layer_below';
      if (below.isLocked) return false;
      return await mergeDown(layer.id) && await waitForLayerState(() =>
        activeLayerRef.current?.id === below.id && !layersRef.current.some((entry) => entry.id === layer.id));
    },
    deleteLayer: async (layer) => {
      if (!await deleteLayerWithUndo(layer.id)) return false;
      return waitForLayerState(() => !layersRef.current.some((entry) => entry.id === layer.id) && activeLayerRef.current?.id !== layer.id);
    },
    updateLayerProps: applyLayerProps,
    applyFilter: async (layer, { filterId, values }) => {
      try {
        return await applyFilterToLayer(layer.id, { id: filterId, values }, () => !autoActionDepsRef.current.isReadOnly());
      } catch (error) {
        console.warn('[CanvasWorkspace] Layer filter failed:', error);
        return 'filter_failed';
      }
    },
    createAdjustmentLayer: async (anchor, adjustment) => {
      if (!canInsertNextTo(anchor)) return false;
      const layer = await createAdjustmentLayerWith(adjustment, anchor);
      if (!layer) return false;
      onSelectLayer?.(layer.id);
      return waitForSelectedLayer(layer.id);
    },
    getSelection: () => {
      const engine = selectionEngineRef.current;
      return engine ? { hasSelection: () => engine.hasSelection(), grow: growSelection, invert: selection.invertSelection, clear: handleClearSelection } : null;
    },
  };
  const autoActionDepsRef = useRef(autoActionDeps);
  autoActionDepsRef.current = autoActionDeps;
  const autoActionHost = useMemo(() => createAutoActionHost(new Proxy({} as AutoActionHostDeps, {
    get: (_target, key: keyof AutoActionHostDeps) => key === 'undo'
      ? autoActionContextRef.current?.undo ?? scopedUndoRef.current
      : autoActionDepsRef.current[key],
  })), []);

  const withAutoActionWorkspace = async <T,>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (autoActionBusyRef.current || autoActionPointersRef.current.size || transformLayerIdRef.current || textEdit) {
      throw new AutoActionStepError('busy');
    }
    const lm = layerManagerRef.current;
    if (!lm || !canvas || autoActionDepsRef.current.isReadOnly()) throw new AutoActionStepError('read_only');
    autoActionBusyRef.current = true;
    const context = { canvasId: canvas.id, lm, undo: scopedUndoRef.current, userId: autoActionUserId(), signal };
    autoActionContextRef.current = context;
    try {
      await undoQueueRef.current;
      await Promise.allSettled(pendingAutoActionEditsRef.current);
      await Promise.allSettled([...adjustmentSavesRef.current.values()].map(({ write }) => write));
      strokePipelineRef.current?.finishPendingRelease();
      await brush.withHistory(() => new Promise<void>(whenToolCommitsDone));
      if (lm !== layerManagerRef.current) throw new AutoActionStepError('cancelled');
      if (autoActionDepsRef.current.isReadOnly()) throw new AutoActionStepError('read_only');
      cancelFilterWork();
      clearFilterPreview();
      return await run();
    } finally {
      autoActionContextRef.current = null;
      autoActionBusyRef.current = false;
      updateUndoRedoState();
      requestRenderRef.current();
    }
  };

  const runAutoAction = async (action: AutoAction, opts?: Parameters<typeof playAutoAction>[2]): Promise<AutoActionPlayResult> => {
    try {
      return await withAutoActionWorkspace(() => playAutoAction(action, autoActionHost, opts), opts?.signal);
    } catch (error) {
      if (!(error instanceof AutoActionStepError)) console.warn('[CanvasWorkspace] Auto action failed:', error);
      return { ok: false, groupId: null, failedIndex: -1, code: error instanceof AutoActionStepError ? error.code : 'unknown' };
    }
  };
  const runBatchLayers: CanvasCommandPaletteBridge['runBatchLayers'] = ({ action, targets, signal, onProgress }) =>
    withAutoActionWorkspace(async () => {
      const { runBatchAutoActionOnLayers } = await import('../engine/batchAutoActionRunner');
      const previousLayerId = activeLayerRef.current?.id;
      const appliedCanvasSteps = new Set<number>();
      try {
        return await runBatchAutoActionOnLayers(action, targets, {
          host: {
            ...autoActionHost,
            async execute(step, context) {
              const canvasStep = step.kind === 'canvas.flip' || step.kind === 'canvas.resize' || step.kind === 'layer.flatten_visible';
              if (canvasStep && appliedCanvasSteps.has(context.index)) return;
              await autoActionHost.execute(step, context);
              if (canvasStep) appliedCanvasSteps.add(context.index);
            },
          },
          canProcessLayer: (id) => {
            const layer = layersRef.current.find((entry) => entry.id === id);
            const deps = autoActionDepsRef.current;
            return Boolean(layer && !deps.isReadOnly() && (deps.canManageLayer(layer) || deps.canEditPixels(layer)));
          },
          selectLayer: (id) => {
            onSelectLayer?.(id);
            return waitForSelectedLayer(id, signal);
          },
        }, { signal, onProgress, rollbackOnAllFailed: true });
      } finally {
        if (previousLayerId && !autoActionDepsRef.current.isReadOnly() &&
          layersRef.current.some(({ id }) => id === previousLayerId)) onSelectLayer?.(previousLayerId);
      }
    }, signal);
  const runAutoActionRef = useRef(runAutoAction);
  runAutoActionRef.current = runAutoAction;
  const autoActionsDebug = useMemo(() => ({
    recorder: autoActionRecorder,
    host: autoActionHost,
    play: async (actionOrBuiltinKey: AutoAction | string): Promise<AutoActionPlayResult> => {
      const action = typeof actionOrBuiltinKey === 'string'
        ? BUILTIN_AUTO_ACTIONS.find((entry) => entry.builtinKey === actionOrBuiltinKey)
        : actionOrBuiltinKey;
      return action ? runAutoActionRef.current(action) : { ok: false, groupId: null, failedIndex: -1, code: 'unknown' };
    },
  }), [autoActionHost]);

  // Dock requests use atelier:run-auto-action { action, requestId }.
  // Completion emits atelier:auto-action-result { requestId, result }.
  useEffect(() => {
    const handleRequest = async (event: Event) => {
      const detail = (event as CustomEvent<{ action: AutoAction; requestId: string }>).detail;
      if (!detail?.action) return;
      const result = await runAutoActionRef.current(detail.action, {
        onProgress: (index, total) => window.dispatchEvent(new CustomEvent('atelier:auto-action-progress', {
          detail: { requestId: detail.requestId, index, total },
        })),
      });
      window.dispatchEvent(new CustomEvent('atelier:auto-action-result', { detail: { requestId: detail.requestId, result } }));
    };
    window.addEventListener('atelier:run-auto-action', handleRequest);
    return () => window.removeEventListener('atelier:run-auto-action', handleRequest);
  }, []);

  // Pointer & touch input: layer checks, tool routing and navigation gestures (workspace/tools/useCanvasPointer)
  const pointer = useCanvasPointer(toolCtx, { brush, liquify, shapes, selection, fill, vector, transform }, {
    lassoOutline: outlineBrush,
    setEraserHover,
    containerRef,
    filterModalOpenRef,
    radialMenuOpenRef,
    desktopPopupOpenRef,
    clipboardMenuOpenRef,
    resizeModalOpenRef,
    updateBrushCursor,
    hideBrushCursor,
    openRadialMenu: (pos) => {
      setIsDesktopPopupOpen(false);
      setRadialMenuPos(pos);
      setIsRadialMenuOpen(true);
    },
    onOpenClipboardMenu: () => {
      setIsClipboardMenuOpen(true);
    },
    onQuickFitCanvas: () => {
      fitViewport(true);
    },
    onToggleFullscreen: () => {
      const next = toggleCanvasFullscreen();
      warn(next ? t.touchGestures.fullscreenEntered : t.touchGestures.fullscreenExited, 1800);
    },
    onTouchEyedropperChange: (state) => {
      setTouchEyedropper(state);
    },
    onTouchEyedropperCommit: (hex) => {
      setBrushProps((prev) => ({ ...prev, color: hex, isEraser: false }));
      recordUsedColor(hex);
      warn(`💧 ${t.subView.pickedColor} ${hex}`, 1400);
    },
    emitCursor,
    undo: () => handleScopedUndo(),
    redo: () => handleScopedRedo(),
    // Every tool change goes through handleSelectTool: it swaps in the brush tools' own settings
    setCurrentTool: (tool) => handleSelectTool(tool),
    onSelectLayer,
    onRequestCreateMyLayer: isOffline ? undefined : onRequestCreateMyLayer,
    onTextTool: (local) => handleTextTool(local),
    pluginTool: {
      isActive: () => Boolean(activePluginToolRef.current),
      onDown: (e, local) => {
        const reg = activePluginToolRef.current;
        if (!reg || !canvas) return false;
        const labels = getPluginLabels(language);
        if (!reg.hasInputPermission) {
          warn(labels.toolNeedsInputPerm, 3000);
          return true;
        }
        const ctx = {
          width: canvas.width,
          height: canvas.height,
          dpi: clampDpi(canvas.dpi ?? 300),
          tileSize: DEFAULT_TILE_SIZE,
        };
        const opts = pluginToolOptionsRef.current[reg.key] ?? buildInitialToolOptions(reg.tool);
        return pluginToolControllerRef.current.startStroke(
          e.pointerId,
          toRawPointerSample(e, local),
          reg,
          opts,
          {
            createTransaction: (plugin, groupId) => {
              const { adapter } = createPluginHostAdapter();
              return new PluginCanvasTransaction(adapter, { pluginId: plugin.id, groupId });
            },
            createSession: (plugin, toolId, tx) =>
              startPluginToolSessionInWorkerLazy(plugin, toolId, ctx, tx.createRpcHandler()),
            onNotice: (text) => warn(text, 2400),
            onError: (msg) => {
              warn(/timed out|time limit/i.test(msg) ? labels.toolTimedOut : msg, 3200);
            },
          },
        );
      },
      onMove: (e, local) => pluginToolControllerRef.current.moveStroke(e.pointerId, toRawPointerSample(e, local)),
      onUp: (e, local, cancelled) =>
        pluginToolControllerRef.current.endStroke(
          e.pointerId,
          local ? toRawPointerSample(e, local) : null,
          cancelled,
        ),
      onCancel: () => pluginToolControllerRef.current.cancelStroke(),
    },
  });
  const { handlePointerDown, handlePointerMove, handlePointerUp } = pointer;
  const finishCanvasPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    autoActionPointersRef.current.delete(event.pointerId);
    if (!autoActionBusyRef.current && !webglRecoveryCanvasIdRef.current && !canvasBusyLock.isLocked()) handlePointerUp(event);
  };
  const { blockCanvasInputDuringBusy: blockCanvasInputDuringAutoAction } = useWorkspaceBusyLockGuard({
    autoActionBusyRef,
    webglRecoveryCanvasIdRef,
    activeCanvasId: canvas?.id ?? null,
    onLockEntered: useCallback(() => {
      strokePipelineRef.current?.cancelStroke();
      pluginToolControllerRef.current.cancelStroke();
      pointer.isSpacePressedRef.current = false;
      pointer.reset();
      autoActionPointersRef.current.clear();
      setIsDesktopPopupOpen(false);
      setIsRadialMenuOpen(false);
      animProKeysRef.current.endScrub();
      animEngineRef.current?.pause();
      setImageDragOver(false);
    }, [pointer]),
  });

  // Errors propagate to ResizeCanvasModal, which shows them in the dialog
  const handleResizeCanvas = async (
    width: number,
    height: number,
    offsetX: number = 0,
    offsetY: number = 0,
    dpi?: number,
    unit?: CanvasUnit
  ) => {
    if (!canvas) return;
    const sameSize = width === canvas.width && height === canvas.height;
    await ApiService.resizeCanvas(canvas.id, width, height, offsetX, offsetY, dpi, unit);
    // The new size reaches the engine through the canvas prop (see the engine init effect)
    onCanvasResized?.(width, height, dpi, unit);
    if (sameSize && (offsetX !== 0 || offsetY !== 0)) {
      lastSameSizeReloadAtRef.current = Date.now();
      setEngineAttempt((attempt) => attempt + 1);
    }
    if (autoActionRecorder.isCapturing() && (!sameSize || offsetX !== 0 || offsetY !== 0)) {
      const anchor = inferAnchorFromBox({ x: -offsetX, y: -offsetY, width, height }, canvas.width, canvas.height);
      const { ax, ay } = getAnchorDef(anchor ?? 'c');
      const exact = anchor && Math.round((width - canvas.width) * ax) === offsetX &&
        Math.round((height - canvas.height) * ay) === offsetY;
      const actionAnchor = anchor === 't' ? 'tc' : anchor === 'l' ? 'cl' : anchor === 'r' ? 'cr' : anchor === 'b' ? 'bc' : anchor;
      autoActionRecorder.record({
        kind: 'canvas.resize',
        params: exact && actionAnchor ? { width, height, anchor: actionAnchor } : { width, height, offsetX, offsetY },
      });
    }
  };

  const handleSelectResizeAnchor = (anchor: AnchorKey) => {
    setResizeAnchor(anchor);
    if (!canvas) return;
    setResizeBox((prev) => boxFromAnchor(prev.width, prev.height, canvas.width, canvas.height, anchor));
  };

  const handleResetResizeBox = () => {
    if (!canvas) return;
    setResizeBox({ x: 0, y: 0, width: canvas.width, height: canvas.height });
    setResizeAnchor('c');
  };

  useEffect(() => {
    if (resizeRequest > 0) setIsResizeModalOpen(true);
  }, [resizeRequest]);

  if (!canvas) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-neutral-950 p-6 text-center select-none animate-in fade-in zoom-in-95 duration-200">
        <img
          src={`${(import.meta as any).env?.BASE_URL || './'}logo.svg`}
          alt=""
          aria-hidden="true"
          className="w-16 h-16 shrink-0 rounded-2xl shadow-2xl shadow-indigo-500/30 mb-4"
        />
        <h2 className="text-lg sm:text-xl font-black text-white tracking-wide">
          歡迎來到 Lumina Drift 流光
        </h2>
        <p className="text-xs text-neutral-400 max-w-sm mt-1.5 leading-relaxed">
          和朋友一起即時畫畫。
        </p>

        <div className="flex flex-col sm:flex-row items-center gap-3 mt-6 w-full max-w-xs">
          {onQuickEnterCanvas && (
            <button
              type="button"
              onClick={onQuickEnterCanvas}
              className="w-full px-5 py-3 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white font-bold text-xs shadow-xl shadow-indigo-600/30 transition flex items-center justify-center gap-2 transform active:scale-95"
            >
              <span>🚀 快速進入合繪室</span>
            </button>
          )}

          {onQuickCreateCanvas && (
            <button
              type="button"
              onClick={onQuickCreateCanvas}
              className="w-full px-5 py-3 rounded-2xl bg-neutral-800 hover:bg-neutral-700 text-neutral-200 font-bold text-xs border border-neutral-700 transition flex items-center justify-center gap-2 transform active:scale-95"
            >
              <span>＋ 新建一張畫布</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const createLayerFromDock = (type: 'raster' | 'vector' | 'group') => {
    if (!onCreateLayer || autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    if (type === 'group') {
      // In an animation folder a new folder stays there (CSP): a folder cel, or a folder inside a cel
      const inAnimation = Boolean(activeLayer && (isAnimationFolder(activeLayer) || celOfLayer(layers, activeLayer.id)));
      createLayerFromUser(nextGroupName(layers), 'normal', 'group', activeLayer?.id || null, inAnimation ? undefined : null);
    } else if (type === 'vector') {
      const n = layers.filter((l) => l.layerType === 'vector').length + 1;
      createLayerFromUser(`向量線稿 ${n}`, 'normal', 'vector', activeLayer?.id || null);
    } else {
      const n = layers.filter((l) => l.layerType !== 'vector' && l.layerType !== 'group').length + 1;
      createLayerFromUser(`圖層 ${n}`, 'normal', 'raster', activeLayer?.id || null);
    }
  };

  const alignDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.align.place !== 'float');
  const filterDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.filters.place !== 'float');
  const closeAlign = () => setAlignOpen(false);
  const panelDefs: PanelDef[] = [
    {
      id: 'navigator',
      title: getPanelDisplayTitle('navigator', t),
      icon: renderPanelIcon('navigator'),
      render: () => (
        <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
          {(viewportState) => {
            const view = viewportRef.current;
            const displayScale = view?.getDisplayScale() ?? getTargetDisplayResolution(canvas?.width, canvas?.height);
            // At actual size Pixi can align the rendered position to the physical pixel grid.
            const position = view?.canvasContainer.position;
            return (
              <NavigatorPanel
                key={`${canvas.id}:${canvas.width}:${canvas.height}`}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                viewportState={position ? { ...viewportState, panX: position.x, panY: position.y } : viewportState}
                displayScale={displayScale}
                viewSize={pixiAppRef.current?.screen ?? { width: 0, height: 0 }}
                renderPreview={renderNavigatorPreview}
                previewRevision={isEngineReady ? engineAttempt + 1 : 0}
                subscribePreview={subscribeNavigatorTick}
                onPanToCanvasPoint={panNavigator}
                onSetZoomPercent={setNavigatorZoomPercent}
                onZoomIn={() => setNavigatorZoomPercent(viewportState.zoom * displayScale * 125)}
                onZoomOut={() => setNavigatorZoomPercent(viewportState.zoom * displayScale * 80)}
                onResetZoom={() => setNavigatorZoomPercent(100)}
                onFitView={() => fitViewport()}
                onResetView={() => fitViewport(false)}
                onSetRotationDeg={(deg) => view?.setRotation(deg * Math.PI / 180)}
                onRotateByDeg={(deg) => view?.rotateBy(deg * Math.PI / 180)}
                onResetRotation={() => view?.resetRotation()}
                onToggleMirrorX={() => view?.toggleMirrorX()}
                onToggleMirrorY={() => view?.toggleMirrorY()}
              />
            );
          }}
        </ViewportConsumer>
      ),
    },
    {
      id: 'color',
      title: getPanelDisplayTitle('color', t),
      icon: renderPanelIcon('color'),
      badge: (
        <span
          className="ml-1 h-3 w-3 shrink-0 rounded-sm border border-white/40"
          style={
            brushProps.isEraser
              ? {
                  backgroundImage:
                    'linear-gradient(45deg, #9ca3af 25%, transparent 25%), linear-gradient(-45deg, #9ca3af 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #9ca3af 75%), linear-gradient(-45deg, transparent 75%, #9ca3af 75%)',
                  backgroundSize: '6px 6px',
                  backgroundPosition: '0 0, 0 3px, 3px -3px, -3px 0px',
                  backgroundColor: '#ffffff',
                }
              : { backgroundColor: brushProps.color }
          }
        />
      ),
      render: () => (
        <div className="p-2">
          <ColorWheelStudio isOpen onClose={() => {}} brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange}
            onActivateCanvasEyedropper={() => handleSelectTool('eyedropper')} canvasOwnerId={canvas.ownerId} embedded />
        </div>
      ),
    },
    {
      id: 'subView',
      title: getPanelDisplayTitle('subView', t),
      icon: renderPanelIcon('subView'),
      render: () => (
        <Suspense fallback={null}>
          <SubViewPanel embedded canvasOwnerId={canvas.ownerId} onPickColor={(hex) => {
            handleBrushPropsChange({ color: hex, isEraser: false });
            recordUsedColor(hex);
          }} />
        </Suspense>
      ),
    },
    {
      id: 'mirrorView',
      title: getPanelDisplayTitle('mirrorView', t),
      icon: renderPanelIcon('mirrorView'),
      render: () => (
        <CanvasMirrorViewPanel
          key={`${canvas.id}:${canvas.width}:${canvas.height}`}
          canvasWidth={canvas.width}
          canvasHeight={canvas.height}
          renderPreview={renderNavigatorPreview}
          subscribePreview={subscribeNavigatorTick}
          retainResolution={retainPreviewResolution}
          previewRevision={isEngineReady ? engineAttempt + 1 : 0}
        />
      ),
    },
    {
      id: 'history',
      title: getPanelDisplayTitle('history', t),
      icon: renderPanelIcon('history'),
      render: () => (
        <HistoryPanel
          manager={scopedUndoRef.current}
          userId={userRef.current?.id || user?.id || 'guest'}
          busy={historyBusyKind !== null}
          disabled={isCanvasViewer}
          onJump={handleHistoryJump}
        />
      ),
    },
    {
      id: 'autoActions',
      title: getPanelDisplayTitle('autoActions', t),
      icon: renderPanelIcon('autoActions'),
      render: () => (
        <Suspense fallback={null}>
          <AutoActionsPanel readOnly={isGuest || isCanvasViewer} />
        </Suspense>
      ),
    },
    {
      id: 'brushToolset',
      title: getPanelDisplayTitle('brushToolset', t),
      icon: renderPanelIcon('brushToolset'),
      render: () => (
        <SubToolPanel activeCategoryId={subToolState.activeCategoryId} activeSubToolId={subToolState.activeSubToolId}
          onSelectSubTool={handleSelectSubTool} onResetSubTool={handleResetSubTool}
          currentBrushProps={brushProps} selectedBrushId={selectedBrushId} onApplyPreset={handleApplyPreset} />
      ),
    },
    {
      id: 'toolProps',
      title: isTouchCanvasMode ? t.toolOptions.title : getPanelDisplayTitle('toolProps', t),
      icon: renderPanelIcon('toolProps'),
      render: () => (
        <div className="min-w-0 p-2">
          {isTouchCanvasMode && (
            <>
              <MobileBrushSliders size={sizeValue} onSize={setSizeValue} opacity={brushProps.opacity}
                onOpacity={(opacity) => handleBrushPropsChange({ opacity })} onSizeDrag={setSizeDragging} />
              {renderToolOptions(true)}
            </>
          )}
          <FloatingStudioPanel
            currentTool={currentTool}
            compact={isTouchCanvasMode}
            brushProps={brushProps}
            onChangeBrushProps={handleBrushPropsChange}
            wandTolerance={wandTolerance}
            onChangeWandTolerance={(t) => setWandTolerance(t)}
            wandContiguous={wandContiguous}
            onToggleWandContiguous={() => setWandContiguous(!wandContiguous)}
            onExpandSelection={() => editSelectionFromUser('selection.grow', 3)}
            onContractSelection={() => editSelectionFromUser('selection.grow', -3)}
            onClearSelection={() => editSelectionFromUser('selection.clear')}
            hasSelection={hasSelectionState}
            onUploadCustomBrush={handleUploadCustomBrush}
            onClearCustomBrush={handleClearCustomBrush}
            onOpenPresetModal={openBrushToolset}
            onOpenColorWheel={() => setIsColorStudioOpen(true)}
            onActivateCanvasEyedropper={() => handleSelectTool('eyedropper')}
            gradientMode={gradientMode}
            onChangeGradientMode={setGradientMode}
            gradientType={gradientType}
            onChangeGradientType={setGradientType}
            bucketMode={bucketMode}
            bucketReference={bucketReference}
            onChangeBucketReference={handleBucketReferenceChange}
            bucketTolerance={bucketTolerance}
            onChangeBucketTolerance={setBucketTolerance}
            bucketExpand={bucketExpand}
            onChangeBucketExpand={setBucketExpand}
            bucketRefLayerId={bucketRefLayerId}
            onChangeBucketRefLayerId={setBucketRefLayerId}
            onSmartFillMode={handleSmartFillModeChange}
            layers={layers}
            referenceLayerId={referenceLayerId}
            onChangeReferenceLayerId={(id) => setReferenceLayerId(id)}
            gapClosingRadius={gapClosingRadius}
            onChangeGapClosingRadius={(r) => setGapClosingRadius(r)}
            expandRadius={expandRadius}
            onChangeExpandRadius={(r) => setExpandRadius(r)}
            liquifyMode={liquifyMode}
            onChangeLiquifyMode={setLiquifyMode}
            liquifyRadius={liquifyRadius}
            onChangeLiquifyRadius={setLiquifyRadius}
            liquifyStrength={liquifyStrength}
            onChangeLiquifyStrength={setLiquifyStrength}
            liquifyHardness={liquifyHardness}
            onChangeLiquifyHardness={setLiquifyHardness}
            liquifyRefAreaOnly={liquifyRefAreaOnly}
            onChangeLiquifyRefAreaOnly={setLiquifyRefAreaOnly}
            smudgeMode={smudgeMode}
            onChangeSmudgeMode={setSmudgeMode}
            shapeSubtype={shapeSubtype}
            onChangeShapeSubtype={setShapeSubtype}
            shapeFillMode={shapeFillMode}
            onChangeShapeFillMode={setShapeFillMode}
            shapeLineWidth={shapeLineWidth}
            onChangeShapeLineWidth={setShapeLineWidth}
            shapeCornerRadius={shapeCornerRadius}
            onChangeShapeCornerRadius={setShapeCornerRadius}
            vectorEraserMode={vectorEraserMode}
            onChangeVectorEraserMode={setVectorEraserMode}
            vectorWidthMode={vectorWidthMode}
            onChangeVectorWidthMode={setVectorWidthMode}
          />
          {!isPhone && isBrushTool(currentTool) && (
            <button type="button" onClick={() => setIsBrushSettingsOpen(true)}
              className="mt-2 w-full rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-2 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-600/30">
              {t.studio.brushDetailSettings}
            </button>
          )}
        </div>
      ),
    },
    {
      id: 'layers',
      title: getPanelDisplayTitle('layers', t),
      icon: renderPanelIcon('layers'),
      badge: activeLayer ? <span className="ml-1 truncate text-[10px] font-normal text-neutral-400">{activeLayer.name}</span> : undefined,
      render: () => (
        <LayerPanel
          key={canvas.id}
          layers={layers}
          canvasWidth={canvas.width}
          canvasHeight={canvas.height}
          activeLayerId={activeLayer?.id || null}
          referenceLayerId={referenceLayerId ?? (bucketReference === 'specific' ? bucketRefLayerId : null)}
          onToggleReferenceLayer={(id) => {
            const selected = referenceLayerId ?? (bucketReference === 'specific' ? bucketRefLayerId : null);
            const next = selected === id ? null : id;
            setBucketReference(next ? 'specific' : 'all');
            setBucketRefLayerId(next);
            setReferenceLayerId(next);
          }}
          subscribeThumbnails={subscribeThumbnails}
          getThumbnailsSnapshot={getThumbnailsSnapshot}
          onRequestThumbnail={isEngineReady && isCanvasPresented ? requestLayerPanelThumbnail : undefined}
          onSelectLayer={(id) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) onSelectLayer?.(id); }}
          onCreateLayer={onCreateLayer ? createLayerFromUser : (() => {})}
          onCreateRaster={() => createLayerFromDock('raster')}
          onCreateVector={() => createLayerFromDock('vector')}
          onCreateGroup={() => createLayerFromDock('group')}
          onCreateAdjustmentLayer={onCreateLayer ? (kind) => createAdjustmentLayer(kind, dialogPopoutWindow()) : undefined}
          onEditAdjustmentLayer={(id) => openAdjustmentDialog(id, dialogPopoutWindow())}
          onRequestCreateMyLayer={isOffline ? undefined : onRequestCreateMyLayer}
          onToggleLock={(layer) => {
            if (canvasBusyLock.isLocked()) return;
            if (isOffline) updateLayerPropsFromPanel(layer.id, { isLocked: !layer.isLocked });
            else onToggleLock?.(layer);
          }}
          onToggleVisibility={(layer) => {
            if (canvasBusyLock.isLocked()) return;
            if (isOffline) updateLayerPropsFromPanel(layer.id, { isVisible: !layer.isVisible });
            else onToggleVisibility?.(layer);
          }}
          onDeleteLayer={deleteLayerFromUser}
          onReleaseLayer={(id) => { if (!canvasBusyLock.isLocked()) onReleaseLayer?.(id); }}
          roomMembers={roomMembers && roomMembers.length > 0 ? roomMembers : members}
          onTransferLayer={onTransferLayer}
          onClaimLayer={(id) => { if (!canvasBusyLock.isLocked()) onClaimLayer?.(id); }}
          onReorderLayer={(layerId, newSortOrder, ascendingIds) => {
            if (canvasBusyLock.isLocked()) return;
            return onReorderLayer?.(layerId, newSortOrder, ascendingIds);
          }}
          onUpdateLayerProps={updateLayerPropsFromPanel}
          onPreviewLayerEffects={(layerId, effects) => layerManagerRef.current?.setLayerEffectsPreview(layerId, effects)}
          onBakeScreentone={(layerId, params) => handleBakeScreentone(layerId, params)}
          localVisibility={localVisibility}
          onToggleLocalVisibility={toggleLocalVisibility}
          onAddMask={(id) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void trackAutoActionEdit(addLayerMask(id)); }}
          onMergeDown={mergeDownFromUser}
          onOpenAlign={openAlign}
          selectedLayerIds={selectedLayerIds}
          onSelectedLayerIdsChange={setSelectedLayerIds}
          onGroupLayers={(ids) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void trackAutoActionEdit(groupLayers(ids)); }}
          onCopyLayers={copyLayers}
          onPasteLayers={() => { if (!canvasBusyLock.isLocked()) void pasteLayers(); }}
          onDuplicateLayers={duplicateLayersFromUser}
          onImportImages={(dropped, target) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void trackAutoActionEdit(importImages(dropped, { target })); }}
          keepLayerClipboard={keepLayerClipboard}
          onToggleKeepLayerClipboard={toggleKeepLayerClipboard}
          canManage={canManageLayer}
          folderAccess={folderAccess}
          isRoomAdmin={isAdmin}
          isReadOnly={isCanvasViewer}
          isOfflineCanvas={isOffline}
          isP2PRoomActive={isP2PRoomActive}
          onSendLayersToChat={isCanvasViewer ? undefined : (ids) => { void sendLayersToChat(ids); }}
          p2pLayerAcl={p2pLayerAcl}
          canvasBgColor={canvas.bgColor || '#FFFFFF'}
          paperVisible={paperVisible}
          paperTextureSlot={<PaperTextureControls canvasId={canvas.id} />}
          paperTextureActiveLabel={isPaperTextureVisible(paperTexture) ? t.paperTexture.activeBadge : null}
          onTogglePaperVisible={() => setColorPreferences((prev) => ({
            ...prev, values: { ...prev.values, paperVisible: !prev.values.paperVisible },
          }))}
          localPaperColor={localPaperColor}
          onChangePaperColor={changePaperColor}
          paletteColorMode={isOffline ? 'shared' : paletteColorMode}
          onChangePaletteColorMode={setPaletteColorMode}
          localPaletteColors={localPaletteColors}
          onChangeLocalPaletteColor={(ids: string[], color: string | null | undefined) => setColorPreferences((prev) => ({
            ...prev, values: { ...prev.values, localPaletteColors: updateColorOverrides(prev.values.localPaletteColors, ids, color) },
          }))}
          localLayerColors={localLayerColors}
          onChangeLocalLayerColor={(id: string, config: LayerColorMeta | null | undefined) => setColorPreferences((prev) => ({
            ...prev, values: { ...prev.values, localLayerColors: updateColorOverrides(prev.values.localLayerColors, [id], config) },
          }))}
          onOpenAuth={onOpenAuth}
          onOpenRulerModal={() => openRulerModal(dialogPopoutWindow())}
          searchToggleSignal={layerSearchSignal}
          onLoadLayerSelection={(id) => {
            if (autoActionBusyRef.current) return;
            const layer = layersRef.current.find((l) => l.id === id);
            if (layer) selection.loadLayerSelection(layer);
          }}
        />
      ),
    },
    {
      id: 'members',
      title: getPanelDisplayTitle('members', t),
      icon: renderPanelIcon('members'),
      badge: <span className="ml-1 rounded-full bg-emerald-500/20 px-1.5 text-[10px] font-bold text-emerald-300">{roomMemberCards(members).length}</span>,
      render: () => <UserListPanel members={members} canvasId={canvas.id} canvasOwnerId={canvas.ownerId} />,
    },
    { id: 'oplog', title: getPanelDisplayTitle('oplog', t), icon: renderPanelIcon('oplog'), render: () => <OpLogPanel /> },
    { id: 'quickKeys', title: getPanelDisplayTitle('quickKeys', t), icon: renderPanelIcon('quickKeys'), render: () => <QuickKeysPanel /> },
    {
      id: 'info',
      title: getPanelDisplayTitle('info', t),
      icon: renderPanelIcon('info'),
      render: () => (
        <InfoPanel canvasId={canvas.id} canvasWidth={canvas.width} canvasHeight={canvas.height} dpi={canvas.dpi}
          userId={user?.id ?? null} isOffline={isOffline} onRefreshMemory={syncMemoryTelemetry} />
      ),
    },
  ];
  if (alignDocked && alignOpen) panelDefs.push({
    id: 'align', title: getPanelDisplayTitle('align', t), icon: renderPanelIcon('align'), onClose: closeAlign,
    render: () => <ToolDockSlot host={toolDockHosts.align} />,
  });
  const adjustmentInMainWindow = adjustmentEditor?.open && !adjustmentEditor.targetWindow;
  if (filterDocked && (filterMenuOpen || adjustmentInMainWindow)) panelDefs.push({
    id: 'filters', title: adjustmentInMainWindow ? t.layers.adjustment.title : getPanelDisplayTitle('filters', t), icon: renderPanelIcon('filters'),
    onClose: adjustmentInMainWindow ? () => closeAdjustmentDialog() : closeFilters,
    render: () => <ToolDockSlot host={toolDockHosts.filters} />,
  });
  const mobilePanel: MobilePanelDef | null = mobileSheet === 'toolPicker' ? {
    id: mobileSheet,
    title: t.navbar.tools,
    icon: <Grid2x2 />,
    render: () => <ToolRail orientation="grid" currentTool={currentTool}
      railMode={subToolState.railMode} onChangeRailMode={subToolStore.setRailMode}
      activeCategoryId={subToolState.activeCategoryId} activeSubToolId={subToolState.activeSubToolId}
      lastSubToolByCategory={subToolState.lastSubToolByCategory} onSelectCategory={handleSelectCategory}
      onSelectSubTool={(id) => { handleSelectSubTool(id); setMobileSheet(null); }}
      onSelectTool={(tool) => { handleSelectTool(tool); setMobileSheet(null); }}
      pluginTools={pluginTools} activePluginToolKey={activePluginTool?.key ?? null}
      onSelectPluginTool={(tool, key) => { setMobileSheet(null); selectPluginTool(tool, key); }} />,
  } : panelDefs.find((p) => p.id === mobileSheet) ?? null;

  const renderToolOptions = (inPanel = false) => (
      <ToolOptionsBar
        currentTool={currentTool}
        textVertical={textEdit?.meta.vertical ?? defaultTextVertical}
        textFontFamily={textEdit?.meta.fontFamily ?? defaultTextFontFamily}
        onTextVertical={changeTextDirection}
        onTextFontFamily={changeTextFont}
        activeSubToolId={subToolState.activeSubToolId}
        compact={isTouchCanvasMode}
        inPanel={inPanel}
        onOpenOptions={isTouchCanvasMode && !inPanel ? () => openMobileSheet('toolProps') : undefined}
        brushProps={brushProps}
        onBrushProps={handleBrushPropsChange}
        canUndo={canUndoState}
        canRedo={canRedoState}
        onUndo={handleScopedUndo}
        onRedo={handleScopedRedo}
        hasSelection={hasSelectionState}
        selectionMode={selectionMode}
        onSelectionMode={setSelectionMode}
        selectionAntialias={selectionAntialias}
        onSelectionAntialias={setSelectionAntialias}
        selectionFeather={selectionFeather}
        onSelectionFeather={setSelectionFeather}
        polygonPointCount={selection.polygonPointCount}
        onPolygonFinish={selection.finishPolygonLasso}
        onPolygonCancel={selection.cancelPolygonLasso}
        onSelectionTransform={() => startTransformMode()}
        onSelectionMask={() => { if (activeLayer) void addLayerMask(activeLayer.layerType === 'mask' && activeLayer.parentId ? activeLayer.parentId : activeLayer.id); }}
        onFeatherActiveSelection={selection.featherSelection}
        selectionAdvanced={(
          <SelectionAdvancedPopover brushColor={brushProps.color} slots={selection.selectionSlots}
            onStroke={selection.strokeSelection} onSmooth={selection.smoothSelection}
            onSaveSlot={selection.saveSelectionToSlot} onLoadSlot={selection.loadSelectionFromSlot} onDeleteSlot={selection.removeSelectionSlot} />
        )}
        onColorRange={() => setIsColorRangeOpen(true)}
        quickMaskActive={selection.quickMaskActive}
        onToggleQuickMask={() => selection.toggleQuickMask()}
        lassoErase={selection.lassoErase}
        onLassoErase={selection.setLassoErase}
        eraserMode={brushProps.eraserMode === 'soft' ? 'soft' : 'hard'}
        onEraserMode={(eraserMode) => handleBrushPropsChange({ eraserMode })}
        pasteToNewLayer={selection.pasteToNewLayer}
        onPasteToNewLayer={selection.setPasteToNewLayer}
        onSelectionGrow={(px) => editSelectionFromUser('selection.grow', px)}
        onClearSelection={() => editSelectionFromUser('selection.clear')}
        onSelectionInvert={() => editSelectionFromUser('selection.invert')}
        onSelectionCopy={() => { selection.copySelection(); }}
        onSelectionCut={selection.cutSelection}
        onSelectionDelete={() => selection.deleteSelection()}
        canPaste={selection.hasClipboard}
        onPaste={pasteClipboard}
        wandTolerance={wandTolerance}
        onWandTolerance={setWandTolerance}
        wandContiguous={wandContiguous}
        onWandContiguous={setWandContiguous}
        bucketTolerance={bucketTolerance}
        onBucketTolerance={setBucketTolerance}
        bucketExpand={bucketExpand}
        onBucketExpand={setBucketExpand}
        bucketReference={bucketReference}
        onBucketReference={handleBucketReferenceChange}
        bucketRefLayerId={bucketRefLayerId}
        onBucketRefLayerId={setBucketRefLayerId}
        layers={layers}
        bucketMode={bucketMode}
        onSmartFillMode={handleSmartFillModeChange}
        lassoFillErase={lassoFillErase}
        onLassoFillErase={setLassoFillErase}
        gapClosingRadius={gapClosingRadius}
        onGapClosingRadius={setGapClosingRadius}
        expandRadius={expandRadius}
        onExpandRadius={setExpandRadius}
        confirmSoloFullFill={fill.confirmSoloFullFill}
        onConfirmSoloFullFill={OfflineSessionStore.isOfflineCanvas(canvas?.id) ? fill.updateConfirmSoloFullFill : undefined}
        outline={outlineBrush}
        onOutline={updateOutlineBrush}
        onPickOutlineColor={() => brush.armOutlinePick(currentTool, handleSelectTool)}
        gradientType={gradientType}
        onGradientType={setGradientType}
        liquifyMode={liquifyMode}
        onLiquifyMode={setLiquifyMode}
        liquifyStrength={liquifyStrength}
        onLiquifyStrength={setLiquifyStrength}
        liquifyHardness={liquifyHardness}
        onLiquifyHardness={setLiquifyHardness}
        liquifyRefAreaOnly={liquifyRefAreaOnly}
        onLiquifyRefAreaOnly={setLiquifyRefAreaOnly}
        smudgeMode={smudgeMode}
        onSmudgeMode={setSmudgeMode}
        shapeSubtype={shapeSubtype}
        onShapeSubtype={setShapeSubtype}
        shapeFillMode={shapeFillMode}
        onShapeFillMode={setShapeFillMode}
        shapeLineWidth={shapeLineWidth}
        onShapeLineWidth={setShapeLineWidth}
        shapeCornerRadius={shapeCornerRadius}
        onShapeCornerRadius={setShapeCornerRadius}
        vectorEraserMode={vectorEraserMode}
        onVectorEraserMode={setVectorEraserMode}
        vectorWidthMode={vectorWidthMode}
        onVectorWidthMode={setVectorWidthMode}
        bezierMode={bezierMode}
        onBezierMode={setBezierMode}
        bezierPointCount={penPoints.length}
        onBezierFinish={() => finishPenPath(false)}
        onBezierCancel={vector.cancelPenPath}
        vectorAnchorSelected={selectedAnchorExists}
        onVectorToggleCorner={toggleSelectedAnchorCorner}
        onVectorDeleteAnchor={deleteSelectedAnchor}
        vectorCleanup={vectorCleanup}
        onVectorCleanupChange={setVectorCleanup}
        onVectorSimplify={() => void runVectorSimplify()}
        onVectorConnect={runVectorConnect}
        onStartTransform={() => startTransformMode()}
        onStartPuppetWarp={() => startTransformMode('puppet')}
        isTransformActive={isTransformActive}
        onOpenBrushSettings={() => setIsBrushSettingsOpen(true)}
        activePluginTool={activePluginTool}
        pluginToolOptions={activePluginTool ? (pluginToolOptionsByKey[activePluginTool.key] ?? buildInitialToolOptions(activePluginTool.tool)) : undefined}
        onPluginToolOptionChange={(key, value) => {
          const cur = activePluginToolRef.current;
          if (!cur) return;
          setPluginToolOptionsByKey((prev) => ({
            ...prev,
            [cur.key]: {
              ...(prev[cur.key] ?? buildInitialToolOptions(cur.tool)),
              [key]: value,
            },
          }));
        }}
        onExitPluginTool={clearPluginTool}
      />
  );

  const adjustmentDialog = (
    <OverlayPresence open={Boolean(adjustmentEditor?.open)} kind="popover">
      {adjustmentEditor && <Suspense fallback={null}><AdjustmentLayerDialog key={adjustmentEditor.sequence}
        layer={layers.find((entry) => entry.id === adjustmentEditor.layer.id) ?? adjustmentEditor.layer}
        open={adjustmentEditor.open} embedded={!adjustmentEditor.targetWindow && filterDocked}
        editedDraft={adjustmentEditor.editedDraft} readOnly={!canManageLayer(adjustmentEditor.layer)}
        onCancel={() => closeAdjustmentDialog()}
        onCommit={(adjustment) => commitAdjustmentDialog(adjustmentEditor.sequence, adjustment)}
        getHistogram={() => readAdjustmentHistogram(adjustmentEditor.sequence)}
        getHistogramSample={() => readAdjustmentHistogramSample(adjustmentEditor.sequence)}
        onPreview={(adjustment) => {
          const layer = liveAdjustmentEditorLayer(adjustmentEditor.sequence);
          if (layer && canManageLayer(layer)) setAdjustmentPreview(layer.id, adjustment);
        }} /></Suspense>}
    </OverlayPresence>
  );

  return (
    <div ref={workspaceRef} className="atelier-workspace relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none">
      {permissionWarning && (
        <div role="status" className="pointer-events-none fixed left-1/2 top-24 z-[80] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-amber-500/70 bg-amber-950/95 px-4 py-2 text-xs text-amber-100 shadow-2xl">
          <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
          <span className="font-medium">{permissionWarning}</span>
        </div>
      )}
      {historyBusyKind && (
        <div
          role="status"
          data-history-busy={historyBusyKind}
          className={`pointer-events-none fixed left-1/2 top-24 z-[81] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-neutral-900/95 px-4 py-2 text-xs font-medium text-neutral-100 shadow-lg ${permissionWarning ? 'mt-11' : ''}`}
        >
          <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-indigo-300" />
          <span>{historyBusyKind === 'undo' ? t.common.undoing : t.common.redoing}</span>
        </div>
      )}
      {!canvasFullscreen && !simpleModeActive && renderToolOptions()}
      <div className="flex min-h-0 min-w-0 flex-1" data-dock-root="">
        {/* The size / opacity strip and the tool rail sit on the left, or on the right for left-handed painters */}
        {!canvasFullscreen && !isTouchCanvasMode && (
        <div data-workspace-entry={railRight ? 'right-tools' : 'left-tools'}
          className={`flex min-h-0 shrink-0 ${railRight ? 'order-last flex-row-reverse [&>[role=group]]:border-l [&>[role=group]]:border-r-0' : ''}`}>
          <BrushSideSliders size={sizeValue} onSize={setSizeValue} opacity={brushProps.opacity} onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
            color={brushProps.color} onSizeDrag={setSizeDragging} width={dockLayout.slidersWidth} side={railRight ? 'right' : 'left'} onResizeWidth={dockActions.setSlidersWidth} />
            <ToolRail
              orientation="vertical"
              side={railRight ? 'right' : 'left'}
              width={dockLayout.toolRailWidth}
              onResizeWidth={dockActions.setToolRailWidth}
              currentTool={currentTool}
              onSelectTool={handleSelectTool}
              railMode={subToolState.railMode}
              onChangeRailMode={subToolStore.setRailMode}
              activeCategoryId={subToolState.activeCategoryId}
              activeSubToolId={subToolState.activeSubToolId}
              lastSubToolByCategory={subToolState.lastSubToolByCategory}
              onSelectCategory={handleSelectCategory}
              onSelectSubTool={handleSelectSubTool}
              pluginTools={pluginTools}
              activePluginToolKey={activePluginTool?.key ?? null}
              onSelectPluginTool={selectPluginTool}
            />
        </div>
        )}
        {!canvasFullscreen && !isTouchCanvasMode && <DockColumn side="left" panels={panelDefs} />}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-dock-center="">
          {/* isolate: overlays inside the canvas (transform preview, rulers, mesh) can never stack above the docks */}
          <div className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden"
            onDragOver={(e) => {
              if (!isImageDrag(e.dataTransfer)) return;
              if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'none';
                if (imageDragOver) setImageDragOver(false);
                return;
              }
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (!imageDragOver) setImageDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setImageDragOver(false);
            }}
            onDrop={(e) => {
              if (!isImageDrag(e.dataTransfer)) return;
              e.preventDefault();
              setImageDragOver(false);
              if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
              void trackAutoActionEdit(importImages(readDroppedImages(e.dataTransfer), { at: { x: e.clientX, y: e.clientY } }));
            }}
          >
            {activeQuickShape && (
              <div
                role="status"
                className="pointer-events-none absolute inset-x-2 top-3 z-30 flex justify-center"
                data-testid="quickshape-badge"
                data-shape-kind={activeQuickShape.kind}
              >
                <div className="atelier-popover flex flex-wrap justify-center gap-x-2 gap-y-0.5 rounded-full px-3 py-1.5 text-center text-xs text-neutral-100 shadow-md">
                  <strong>{t.canvas.quickShapeKinds[activeQuickShape.kind]}</strong>
                  <span className="text-neutral-300">{t.canvas.quickShapeHint}</span>
                </div>
              </div>
            )}
            {imageDragOver && (
              <div aria-hidden className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400/80 bg-indigo-500/10">
                <span className="atelier-popover flex items-center gap-1.5 px-3 py-1.5 text-xs text-neutral-100"><ImagePlus className="h-4 w-4 text-indigo-400" />放開以新增圖層</span>
              </div>
            )}
            <div
              ref={containerRef}
              onPointerDownCapture={blockCanvasInputDuringAutoAction}
              onClickCapture={blockCanvasInputDuringAutoAction}
              onPointerDown={(event) => {
                if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
                lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
                contextPointerRef.current = { type: event.pointerType, rightButton: event.button === 2 || (event.buttons & 2) !== 0 };
                if (!isCanvasPresented) return;
                // Typing a text: a click elsewhere on the canvas applies it (and starts nothing else)
                if (textEdit) {
                  if (textEdit.meta.content.trim()) void commitText(textEdit.meta);
                  else endTextEdit();
                  return;
                }
                // Open during the press so the ring is available on platforms that dispatch contextmenu on release.
                if (event.button === 2 && !isPopupPointerBlocked() &&
                  !(currentTool === 'vector_bezier' && penPoints.length > 0) &&
                  canOpenDesktopPopup(event.pointerType, true)) {
                  event.preventDefault();
                  openDesktopPopupAt({ x: event.clientX, y: event.clientY });
                  return;
                }
                autoActionPointersRef.current.add(event.pointerId);
                handlePointerDown(event);
              }}
              onPointerMove={(event) => {
                if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
                lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
                handlePointerMove(event);
              }}
              onPointerUp={finishCanvasPointer}
              onPointerLeave={(event) => {
                hideBrushCursor();
                setEraserHover(false);
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) finishCanvasPointer(event);
              }}
              onPointerCancel={finishCanvasPointer}
              onLostPointerCapture={(event) => {
                autoActionPointersRef.current.delete(event.pointerId);
                if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) pointer.handleLostPointerCapture(event);
              }}
              onDoubleClick={(event) => {
                if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
                const local = viewportRef.current?.screenToCanvas(event.clientX, event.clientY);
                const hit = local && textHitAt(local);
                if (hit && !textEdit) editTextLayer(hit);
              }}
              onContextMenu={(event) => {
                if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) {
                  event.preventDefault();
                  return;
                }
                if (desktopPopupOpenRef.current) {
                  event.preventDefault();
                  return;
                }
                if (isPopupPointerBlocked()) return;
                const pointerType = event.nativeEvent instanceof PointerEvent
                  ? event.nativeEvent.pointerType
                  : (contextPointerRef.current.type || 'mouse');
                if (pointerType === 'touch') return;
                // Windows synthesizes a right-click on pen dwell, even during a primary-tip stroke.
                const hasRightButton = contextPointerRef.current.rightButton;
                if (currentTool === 'vector_bezier' && penPoints.length > 0 && (pointerType !== 'pen' || hasRightButton)) {
                  event.preventDefault();
                  finishPenPath(false);
                  return;
                }
                if (canOpenDesktopPopup(pointerType, hasRightButton)) {
                  event.preventDefault();
                  openDesktopPopupAt({ x: event.clientX, y: event.clientY });
                }
              }}
              data-brush-crosshair={showBrushCrosshair ? 'true' : 'false'}
              style={{
                touchAction: 'none',
                ...(activePluginTool?.tool.cursor ? { cursor: activePluginTool.tool.cursor } : {}),
              }}
              className={`atelier-canvas-viewport relative min-h-0 min-w-0 flex-1 overflow-hidden ${defaultCanvasCursorClass}`}
            >
              {/* Dedicated Pixi Canvas Host Layer (isolated from React DOM reconciler) */}
              <div ref={canvasMountRef} data-canvas-presented={isCanvasPresented}
                className="atelier-canvas-surface pointer-events-none absolute inset-0 z-0 select-none" />
              <WorkspaceAnimPlayingConsumer>
                {(animPlaying) => (
                  <>
                    <OverlayPresence open={Boolean(originalEditId) && !animPlaying} kind="popover">
                      <div role="status" data-original-edit
                        className="atelier-popover atelier-original-chip pointer-events-none absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 overflow-hidden whitespace-nowrap px-3 py-1.5 text-[11px]">
                        <span aria-hidden className="text-amber-300">◆</span>
                        <b className="font-semibold text-white">{t.animation.originalEdit}</b>
                        <span className="text-neutral-400">{t.animation.originalEditHint}</span>
                      </div>
                    </OverlayPresence>
                    <OverlayPresence open={isCanvasViewer} kind="popover">
                      <div
                        role="status"
                        data-viewer-readonly
                        className={`atelier-popover pointer-events-none absolute left-1/2 z-20 flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border border-sky-500/50 bg-sky-950/90 px-3 py-1 text-[11px] font-medium text-sky-100 shadow-lg ${
                          Boolean(originalEditId) && !animPlaying ? 'top-12' : 'top-3'
                        }`}
                      >
                        <Eye className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                        <span className="truncate">{t.collab.viewerReadOnlyBadge}</span>
                      </div>
                    </OverlayPresence>
                    <OverlayPresence open={Boolean(followingUserId)} kind="popover">
                      {(() => {
                        const target = members.find((m) => m.userId === followingUserId);
                        const targetName = target?.displayName || followingUserId || '';
                        return (
                          <div
                            role="status"
                            data-testid="follow-camera-banner"
                            data-following-user-id={followingUserId ?? ''}
                            className={`atelier-popover absolute left-1/2 z-30 flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2 rounded-full border border-indigo-400/70 bg-indigo-950/95 px-3 py-1 text-[11px] font-medium text-indigo-100 shadow-xl backdrop-blur-md ${
                              isCanvasViewer || (Boolean(originalEditId) && !animPlaying) ? 'top-12' : 'top-3'
                            }`}
                          >
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full animate-pulse"
                              style={{ backgroundColor: target?.color || '#818cf8' }}
                            />
                            <span className="truncate">
                              {t.collab.followingBanner.replace('{name}', targetName)}
                            </span>
                            <span className="hidden sm:inline text-[10px] text-indigo-300/80">
                              {t.collab.followingHint}
                            </span>
                            <button
                              type="button"
                              data-testid="follow-camera-stop-btn"
                              onClick={() => setFollowTarget(null)}
                              className="shrink-0 rounded-full border border-indigo-400/60 bg-indigo-700/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-indigo-600"
                            >
                              {t.collab.stopFollowing}
                            </button>
                          </div>
                        );
                      })()}
                    </OverlayPresence>
                  </>
                )}
              </WorkspaceAnimPlayingConsumer>
              <ViewportConsumer subscribe={subscribeViewportZoom} getSnapshot={getViewportZoomSnapshot}>
                {(viewportState) => (
                  <>
                    {showBrushCursor && (
                      <div ref={brushCursorRef} aria-hidden="true" className={`pointer-events-none absolute left-0 top-0 z-20 rounded-full border ${vectorCursorClass || 'border-white shadow-[0_0_0_1px_#111]'}`}
                        style={{ width: Math.max(2, brushDiameter * viewportState.zoom), height: Math.max(2, brushDiameter * viewportState.zoom) }}>
                        {showBrushSize && <span style={{ color: '#fff' }} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-xs">{brushDiameter} px</span>}
                      </div>
                    )}

                    {sizeDragging && (
                      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_#111]"
                        style={{ width: Math.max(2, brushDiameter * viewportState.zoom), height: Math.max(2, brushDiameter * viewportState.zoom) }}>
                        <span style={{ color: '#fff' }} className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-xs">{brushDiameter} px</span>
                      </div>
                    )}
                  </>
                )}
              </ViewportConsumer>

              <PerformanceStatusBar />
              <RemoteCursorsLayer
                viewport={viewportRef.current}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
                selfId={user?.id}
              />
              {canvas && (!isOffline || isP2PRoomActive) && (
                <LaserPointerOverlay
                  active={isLaserActive}
                  canvasId={canvas.id}
                  viewport={viewportRef.current}
                  selfId={laserSelfId}
                  color={getUserColor(laserSelfId).hex}
                  send={(packet) => sendLaserPointer(packet)}
                  subscribe={subscribeLaserPointer}
                  onExit={exitLaser}
                />
              )}

              <ConditionalViewportConsumer
                active={Boolean(
                  textEdit ||
                  (isTransformActive && distortMode === 'transform') ||
                  isPuppetWarpActive ||
                  isResizeModalOpen ||
                  keyframeHandlesActive ||
                  activeMotionPath ||
                  (isAnimationTimelineOpen && cameraLayer?.isVisible && cameraLayer.meta?.camera) ||
                  (isAnimationTimelineOpen && lightTable.enabled && (lightCanvasDragMode || lightTable.externalRefs.length > 0)) ||
                  (isAnimationTimelineOpen && pegEdit)
                )}
                subscribe={subscribeViewport}
                getSnapshot={getViewportSnapshot}
              >
                {(viewportState) => (
                  <>
                    {textEdit && (
                      <Suspense fallback={null}>
                        <TextCanvasEditor meta={textEdit.meta} isNew={!textEdit.layerId} viewport={viewportRef.current}
                          viewportState={
                            // The DOM editor uses one flip axis. A half-turn and the opposite
                            // horizontal flip represent the same transform as a vertical flip.
                            viewportState.mirrorY
                              ? { ...viewportState, rotation: viewportState.rotation + Math.PI, mirrorX: !viewportState.mirrorX, mirrorY: false }
                              : viewportState
                          }
                          onChange={(meta) => setTextEdit((t) => (t ? { ...t, meta } : t))}
                          onCommit={() => (textEdit.meta.content.trim() ? void commitText(textEdit.meta) : endTextEdit())}
                          onCancel={endTextEdit} />
                      </Suspense>
                    )}

                    {isTransformActive && distortMode === 'transform' && (
                      <Suspense fallback={null}>
                        <TransformOverlay
                          isActive
                          box={transformBox}
                          onChangeBox={setTransformBox}
                          // The selection moves with the pixels (a marquee left behind would clip brushes to an empty spot)
                          onApply={() => { applyTransform(); selection.refreshSelection(); }}
                          onCancel={cancelTransform}
                          onChangeMode={setDistortMode}
                          canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                          screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                          viewportZoom={viewportState.zoom}
                          previewUrl={transformPreviewUrl}
                          canvasWidth={canvas.width}
                          canvasHeight={canvas.height}
                          snapRects={transformSnapRects}
                        />
                      </Suspense>
                    )}

                    {isPuppetWarpActive && (
                      <Suspense fallback={null}>
                        <PuppetWarpOverlay
                          isActive
                          onChangeMode={setDistortMode}
                          sourceCanvas={transform.puppetSourceCanvas}
                          initialBounds={meshWarpInitialBoundsRef.current}
                          canvasWidth={canvas.width}
                          canvasHeight={canvas.height}
                          onApply={(warped, bounds) => {
                            applyMeshWarp(warped, bounds, t.puppetWarp.title);
                            selection.refreshSelection();
                          }}
                          onCancel={cancelTransform}
                          canvasToScreen={(cx, cy) => viewportRef.current?.canvasToScreen(cx, cy) ?? { x: cx, y: cy }}
                          screenToCanvas={(sx, sy) => viewportRef.current?.screenToCanvas(sx, sy) ?? { x: sx, y: sy }}
                        />
                      </Suspense>
                    )}

                    {isResizeModalOpen && (
                      <Suspense fallback={null}>
                        <CanvasResizeOverlay
                          isActive
                          oldWidth={canvas.width}
                          oldHeight={canvas.height}
                          box={resizeBox}
                          lockAspect={resizeLockAspect}
                          onChangeBox={(next, hint) => {
                            setResizeBox(next);
                            setResizeAnchor(hint);
                          }}
                          onModifiersChange={setResizeModifiers}
                          canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                          screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                        />
                      </Suspense>
                    )}

                    {(activeMotionPath || keyframeHandlesActive || (isAnimationTimelineOpen && (lightTable.enabled || pegEdit || (cameraLayer?.isVisible && cameraLayer.meta?.camera)))) && (
                      <WorkspaceAnimRuntimeConsumer>
                        {({ animFrame, animPlaying }) => (
                          <>
                            {activeMotionPath && !animPlaying && (
                              <Suspense fallback={null}>
                                <KeyframeMotionPathOverlay
                                  path={activeMotionPath}
                                  currentFrame={animFrame}
                                  canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                  onSelectFrame={(frame) => {
                                    skipSelectShownRef.current = true;
                                    animationEngine?.goTo(frame);
                                    skipSelectShownRef.current = false;
                                  }}
                                />
                              </Suspense>
                            )}

                            {keyframeHandlesActive && !animPlaying && activeLayer && (
                              <Suspense fallback={null}>
                                <KeyframeTransformOverlay
                                  isActive
                                  baseRect={activeKeyframeBaseRect}
                                  evaluated={
                                    liveKeyframePreview && liveKeyframePreview.layerId === activeLayer.id && liveKeyframePreview.frame === animFrame
                                      ? liveKeyframePreview.evaluated
                                      : evaluateTransformKeyframes(activeLayer.meta?.keyframes, animFrame, canvas.width / 2, canvas.height / 2)
                                  }
                                  parentWorld={resolveParentWorldAffine(layers, activeLayer.id, animFrame, canvas.width, canvas.height)}
                                  frame={animFrame}
                                  canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                  screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                                  onPreviewChange={handleKeyframePreviewChange}
                                  onCommit={(nextEval) => {
                                    const kfs = activeLayer.meta?.keyframes ?? [];
                                    const nextKf = buildKeyframeFromEval(kfs, animFrame, nextEval);
                                    updateLayerKeyframes(activeLayer.id, upsertTransformKeyframe(kfs, nextKf));
                                  }}
                                />
                              </Suspense>
                            )}

                            {/* Phase E2: Light Table local external reference images & interactive reference drag */}
                            {isAnimationTimelineOpen && !animPlaying && ((lightTable.enabled && (
                              lightCanvasDragMode ||
                              externalRefsFor(
                                lightTable,
                                animFolder?.id ?? null,
                                celLayerOf(animEntries[entryIndexAt(animEntries, animFrame)]),
                                { visibleOnly: true }
                              ).length > 0
                            )) || pegEdit) && (
                              <Suspense fallback={null}>
                                <LightTableOverlay
                                  lightTable={lightTable}
                                  activeFolderId={animFolder?.id ?? null}
                                  currentCelId={celLayerOf(animEntries[entryIndexAt(animEntries, animFrame)])}
                                  canvasWidth={canvas.width}
                                  canvasHeight={canvas.height}
                                  dragMode={lightCanvasDragMode}
                                  selectedRefId={selectedLightRefId}
                                  canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                  screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                                  onUpdateLightTable={updateLightTable}
                                  pegTarget={(() => {
                                    if (!pegEdit || !pegsOf(lightTable).enabled) return null;
                                    const celId = onionNeighbour(animEntries, animFrame, pegSide === 'prev' ? -1 : 1);
                                    return celId ? { celId, offset: getPegOffset(lightTable, celId) } : null;
                                  })()}
                                  pegLabel={t.animPro.pegs.handles}
                                  pivotLabel={t.animPro.pegs.pivot}
                                />
                              </Suspense>
                            )}

                            {/* Phase E1: 2D Camera framing box overlay & Look Through Camera preview matte */}
                            {isAnimationTimelineOpen && cameraLayer && cameraLayer.isVisible && cameraLayer.meta?.camera && (
                              <Suspense fallback={null}>
                                <CameraFrameOverlay
                                  cameraMeta={cameraLayer.meta.camera}
                                  keyframes={cameraLayer.meta.keyframes}
                                  currentFrame={animFrame}
                                  canvasWidth={canvas.width}
                                  canvasHeight={canvas.height}
                                  interactive={Boolean((cameraWindowOpen || activeLayer?.id === cameraLayer.id) && canManageLayer(cameraLayer) && !animPlaying)}
                                  previewActive={cameraPreviewActive}
                                  previewFrameRect={cameraPreviewRect}
                                  canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                  screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                                  onExitPreview={() => setCameraPreviewMode(false)}
                                  onSelectFrame={(frame) => {
                                    skipSelectShownRef.current = true;
                                    animationEngine?.goTo(frame);
                                    skipSelectShownRef.current = false;
                                  }}
                                  onCommitKeyframes={
                                    canManageLayer(cameraLayer)
                                      ? (nextKfs) => updateLayerKeyframes(cameraLayer.id, nextKfs)
                                      : undefined
                                  }
                                />
                              </Suspense>
                            )}
                          </>
                        )}
                      </WorkspaceAnimRuntimeConsumer>
                    )}
                  </>
                )}
              </ConditionalViewportConsumer>

              {roomGrid.enabled && (
                <ConditionalViewportConsumer active={roomGrid.enabled} subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {() => (
                    <GridSlotsOverlay
                      grid={roomGrid}
                      canvasWidth={canvas.width}
                      canvasHeight={canvas.height}
                      currentUserId={user?.id}
                      canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                      onFocusSlot={handleFocusGridSlot}
                    />
                  )}
                </ConditionalViewportConsumer>
              )}

              {!canvasFullscreen && (
                <ConditionalViewportConsumer active={stickers.length > 0} subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {(viewportState) => (
                    <CanvasStickersOverlay
                      stickers={stickers}
                      currentUserId={user?.id}
                      readOnly={isGuest || isCanvasViewer}
                      avoidBottomDock={isTouchCanvasMode && !isTouchTablet}
                      zoom={viewportState.zoom}
                      pan={{ x: viewportState.panX, y: viewportState.panY }}
                      onAddSticker={addSticker}
                      onUpdateSticker={updateSticker}
                      onRemoveSticker={removeSticker}
                    />
                  )}
                </ConditionalViewportConsumer>
              )}

              <RulerOverlay
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
              />

              <FilterSplitOverlay
                active={(filterMenuOpen && Boolean(layerFilterId)) || isColorCurvesOpen}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                canvasToScreen={(cx, cy) => viewportRef.current?.canvasToScreen(cx, cy) ?? { x: cx, y: cy }}
                screenToCanvas={(sx, sy) => viewportRef.current?.screenToCanvas(sx, sy) ?? { x: sx, y: sy }}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
              />

              <FilterPointOverlay
                canvasToScreen={(cx, cy) => viewportRef.current?.canvasToScreen(cx, cy) ?? { x: cx, y: cy }}
                screenToCanvas={(sx, sy) => viewportRef.current?.screenToCanvas(sx, sy) ?? { x: sx, y: sy }}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
              />

              {isMeshWarpActive && distortMode !== 'transform' && distortMode !== 'puppet' && (
                <Suspense fallback={null}>
                  <MeshWarpOverlay
                    isActive
                    mode={distortMode}
                    onChangeMode={setDistortMode}
                    sourceCanvas={transformSourceCanvasRef.current}
                    canvasWidth={canvas.width}
                    canvasHeight={canvas.height}
                    initialBounds={meshWarpInitialBoundsRef.current}
                    onApply={(warped, bounds, warpSource) => {
                      applyMeshWarp(warped, bounds, undefined, warpSource);
                      selection.refreshSelection();
                    }}
                    onCancel={cancelTransform}
                    canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                    screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                  />
                </Suspense>
              )}
            </div>

            <ConditionalViewportConsumer
              active={currentTool === 'comic_panel' || currentTool === 'comic_balloon'}
              subscribe={subscribeViewport}
              getSnapshot={getViewportSnapshot}
            >
              {(viewportState) => (
                <Suspense fallback={null}>
                  <ComicStudioOverlay
                    key={canvas.id}
                    currentTool={currentTool}
                    canvasWidth={canvas.width}
                    canvasHeight={canvas.height}
                    canvasToScreen={(cx, cy) => viewportRef.current?.canvasToScreen(cx, cy) ?? { x: cx, y: cy }}
                    getCanvasViewCenter={() => {
                      const center = getViewCenter();
                      return center && viewportRef.current
                        ? viewportRef.current.screenToCanvas(center.x, center.y)
                        : { x: canvas.width / 2, y: canvas.height / 2 };
                    }}
                    viewportZoom={viewportState.zoom}
                    onBakeToLayer={handleBakeComicToLayer}
                    onClose={() => handleSelectTool('brush')}
                  />
                </Suspense>
              )}
            </ConditionalViewportConsumer>

            <ConditionalViewportConsumer
              active={Boolean(activeLayer?.layerType === 'vector' || currentTool.startsWith('vector'))}
              subscribe={subscribeViewport}
              getSnapshot={getViewportSnapshot}
            >
              {(viewportState) => (
                <VectorOverlay
                  viewport={viewportRef.current}
                  viewportState={viewportState}
                  strokes={activeLayer ? (vectorEngineRef.current?.getStrokes(activeLayer.id) || vectorStrokesList) : []}
                  currentTool={currentTool}
                  isVectorLayer={activeLayer?.layerType === 'vector' || currentTool.startsWith('vector')}
                  selectedStrokeId={vectorSel?.strokeId ?? null}
                  selectedStrokeIds={selectedStrokeIds}
                  selectedAnchorIndex={vectorSel?.index ?? -1}
                  previewStroke={vectorPreview ?? penPreview}
                  penPoints={currentTool === 'vector_bezier' ? penPoints : []}
                />
              )}
            </ConditionalViewportConsumer>
            {webglRecoveryState !== 'idle' && (
              <div
                data-webgl-recovery={webglRecoveryState}
                role={webglRecoveryState === 'failed' ? 'alert' : 'status'}
                onPointerDown={(event) => event.stopPropagation()}
                className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-neutral-950/60 px-6 text-center text-sm text-neutral-100 backdrop-blur-sm"
              >
                {webglRecoveryState === 'failed' ? (
                  <>
                    <p className="font-semibold">{t.canvas.webglContextRecoverFailed}</p>
                    <button
                      type="button"
                      className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500"
                      onClick={() => {
                        setWebglRecoveryState('restoring');
                        setEngineAttempt((attempt) => attempt + 1);
                      }}
                    >
                      {t.canvas.webglContextRetry}
                    </button>
                  </>
                ) : (
                  <>
                    <Loader2 aria-hidden="true" className="h-6 w-6 text-indigo-300 motion-safe:animate-spin" />
                    <p className="font-semibold">
                      {webglRecoveryState === 'lost' ? t.canvas.webglContextLostTitle : t.canvas.webglContextRestoringTitle}
                    </p>
                    <p className="max-w-sm text-neutral-300">
                      {webglRecoveryState === 'lost' ? t.canvas.webglContextLostDesc : t.canvas.webglContextRestoringDesc}
                    </p>
                  </>
                )}
              </div>
            )}
            {engineError && (
              <div role="alert" className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-neutral-950 text-sm text-neutral-200">
                <p>無法載入畫布。</p>
                <button type="button" className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500" onClick={() => setEngineAttempt((attempt) => attempt + 1)}>
                  重新載入畫布
                </button>
              </div>
            )}
            {canvasFullscreen && (
              <button
                type="button"
                data-canvas-fullscreen-exit=""
                onClick={() => setCanvasFullscreen(false)}
                aria-label={t.touchGestures.exitFullscreen}
                title={t.touchGestures.exitFullscreen}
                onPointerDown={(e) => e.stopPropagation()}
                className="atelier-popover pointer-events-auto absolute right-3 top-3 z-40 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-neutral-100 opacity-80 transition hover:opacity-100"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span>{t.touchGestures.exitFullscreen}</span>
              </button>
            )}
            {!canvasFullscreen && isTouchCanvasMode && (
              <>
                <TouchSideIsland
                  side={resolveSliderSide(dockLayout.railSide === 'right' ? 'right' : 'left', sliderSideFlip)}
                  size={sizeValue}
                  opacity={brushProps.opacity}
                  color={brushProps.color}
                  currentTool={currentTool}
                  canUndo={canUndoState}
                  canRedo={canRedoState}
                  stylusOnlyActive={touchGestureSettings.singleFingerMode !== 'draw' || touchGestureSettings.palmRejectionMode === 'stylus-only'}
                  onSize={setSizeValue}
                  onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
                  onSizeDrag={setSizeDragging}
                  onToggleEyedropper={() => handleSelectTool(currentTool === 'eyedropper' ? 'brush' : 'eyedropper')}
                  onUndo={handleScopedUndo}
                  onRedo={handleScopedRedo}
                />
                {simpleModeActive ? (
                  <SimpleModePill
                    color={brushProps.color}
                    currentTool={currentTool}
                    onSelectTool={handleSelectTool}
                    onOpenColor={() => openMobileSheet('color')}
                    onExit={() => setSimpleMode(false)}
                  />
                ) : (
                  <TouchToolIsland
                    isTablet={isTouchTablet}
                    currentTool={currentTool}
                    color={brushProps.color}
                    activeSheet={mobileSheet}
                    showMembers={!OfflineSessionStore.isOfflineCanvas(canvas.id)}
                    onSelectTool={handleSelectTool}
                    activeCategoryId={subToolState.activeCategoryId}
                    activeSubToolId={subToolState.activeSubToolId}
                    onSelectCategory={handleSelectCategory}
                    onSelectSubTool={handleSelectSubTool}
                    onOpenSheet={openMobileSheet}
                    onOpenBrushToolset={openBrushToolset}
                    onToggleMembers={() => dockActions.toggle('members')}
                    onToggleSimpleMode={() => setSimpleMode(true)}
                  />
                )}
              </>
            )}
          </div>

          {/* Timeline sits in the layout (not over the canvas or the canvas switcher) */}
          {!canvasFullscreen && !simpleModeActive && animationEngine && (
            <Suspense fallback={null}>
              <AnimationTimelineBar
                key={canvas.id}
                engine={animationEngine}
                isOpen={isAnimationTimelineOpen}
                onClose={() => {
                  if (cameraPreviewActive) setCameraPreviewMode(false);
                  setCameraWindowOpen(false);
                  setLightWindowOpen(false);
                  setAudioWindowOpen(false);
                  setXsheetOpen(false);
                  setLightCanvasDragMode(false);
                  setIsAnimationTimelineOpen(false);
                }}
                tracks={animTracks}
                activeFolderId={animFolder?.id ?? null}
                subscribeThumbnails={subscribeThumbnails}
                getThumbnailsSnapshot={getThumbnailsSnapshot}
                activeLayer={activeLayer}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                onUpdateLayerKeyframes={activeLayer && canManageLayer(activeLayer) ? updateLayerKeyframes : undefined}
                liveKeyframeEval={liveKeyframePreview && activeLayer && liveKeyframePreview.layerId === activeLayer.id ? liveKeyframePreview.evaluated : null}
                showKeyframeHandles={showKeyframeHandles}
                onToggleKeyframeHandles={() => setShowKeyframeHandles((v) => !v)}
                showMotionPath={showMotionPath}
                onToggleMotionPath={toggleMotionPath}
                ownerNames={Object.fromEntries([
                  ...layers.filter((l) => l.ownerId).map((l) => [l.ownerId as string, l.ownerDisplayName || '畫師']),
                  ...(user ? [[user.id, `${user.displayName || user.username}（你）`]] : []),
                ])}
                can={{
                  createFolder: !isGuest && !isCanvasViewer && Boolean(onCreateLayer),
                  editFolder: Boolean(animFolder && canManageLayer(animFolder)),
                  addCel: canAddCel(animFolder),
                  editableEntryIds: new Set(animTracks.flatMap((t) => t.entries).filter((e) => { const l = layers.find((x) => x.id === e.id); return Boolean(l && canManageLayer(l)); }).map((e) => e.id)),
                  addableFolderIds: new Set(animFolders.filter((f) => canAddCel(f)).map((f) => f.id)),
                }}
                onPlaceEntries={placeAnimationEntries}
                onMoveTrackClip={moveAnimationTrackClip}
                onBatchMoveTrackClips={batchMoveAnimationTrackClips}
                onTrimTrackClip={trimAnimationTrackClip}
                onSplitTrackClip={(folderId, frame) => void splitAnimationTrackClip(folderId, frame)}
                onMergeTrackClips={mergeAnimationTrackClips}
                celPaletteColors={animCelPaletteColors}
                onCopyEntries={copyAnimationEntries}
                onPasteEntries={(folderId, frame) => void pasteAnimationEntries(folderId, frame)}
                ripple={animRipple}
                onToggleRipple={toggleAnimRipple}
                timelineLength={animTimelineLength}
                lengthIsSet={animSetLength > 0}
                onSetLength={setAnimationLength}
                lightTable={lightTable}
                onUpdateLightTable={updateLightTable}
                pegEdit={pegEdit}
                onPegEditChange={changePegEdit}
                pegSide={pegSide}
                onPegSideChange={changePegSide}
                onSetEntryHold={setEntryHold}
                onCreateFolder={() => void createAnimationFolder()}
                onAddFrame={() => void addAnimationFrame()}
                onDuplicateFrame={() => void duplicateAnimationFrame()}
                onReuseCel={(id) => void reuseAnimationCel(id)}
                onAddBlank={() => void addBlankAnimationFrame()}
                onKeyframePanelChange={setKeyframePanelOpen}
                onDeleteFrame={deleteAnimationFrame}
                onMoveFrame={moveAnimationFrame}
                onSetHold={setAnimationHold}
                onUpdateCelMeta={updateAnimationCelMeta}
                onUpdateLabels={setAnimationLabels}
                onRepeatEntries={repeatAnimationEntries}
                onRenameInOrder={renameAnimationCelsInOrder}
                onJumpKeyframe={jumpAdjacentKeyframe}
                onToggleShared={toggleAnimationShared}
                onFpsChange={setAnimationFps}
                onSelectCell={selectAnimationCell}
                planExport={planAnimationExport}
                planCelExport={planCelExport}
                cameraLayer={cameraLayer}
                cameraWindowOpen={cameraWindowOpen}
                onToggleCameraWindow={() => setCameraWindowOpen((v) => !v)}
                cameraPreviewActive={cameraPreviewActive}
                onToggleCameraPreview={() => setCameraPreviewMode(!cameraPreviewActive)}
                lightWindowOpen={lightWindowOpen}
                onToggleLightWindow={() => setLightWindowOpen((v) => !v)}
                audioLayers={audioLayers}
                audioAssetSummaries={audioAssetSummaries}
                audioWindowOpen={audioWindowOpen}
                onToggleAudioWindow={() => setAudioWindowOpen((v) => !v)}
                audioScrubEnabled={audioScrubEnabled}
                onToggleAudioScrub={() => setAudioScrubEnabled((v) => !v)}
                onToggleAudioMute={toggleAudioTrackMute}
                onUpdateAudioTrack={updateAudioTrack}
                storyboardOpen={storyboardOpen}
                storyboardCutCount={storyboardDoc.cuts.length}
                onToggleStoryboard={() => setStoryboardOpen((v) => !v)}
                xsheetOpen={xsheetOpen}
                onToggleXSheet={() => setXsheetOpen((v) => !v)}
              />
            </Suspense>
          )}
          {storyboardOpen && (
            <Suspense fallback={null}>
              <StoryboardPanel
                open={storyboardOpen}
                doc={storyboardDoc}
                onChange={updateStoryboardDoc}
                onClose={() => setStoryboardOpen(false)}
                canvasTitle={canvas.title}
                onCaptureCanvas={captureCanvasForStoryboard}
                onApplyToTimeline={applyStoryboardToTimeline}
                onStartAudio={(startFrame, fpsVal, endFrame) => {
                  const items = audioLayersRef.current
                    .filter((l) => l.isVisible && l.meta?.audio)
                    .map((l) => ({ layerId: l.id, meta: normalizeAudioTrackMeta(l.meta!.audio) }));
                  void audioPlayerRef.current?.startPlayback(items, startFrame, fpsVal, endFrame);
                }}
                onStopAudio={() => {
                  audioPlayerRef.current?.stopPlayback();
                }}
                hasAudioTracks={audioLayers.length > 0}
                onNotify={(msg) => warn(msg, 2400)}
              />
            </Suspense>
          )}
          {isAnimationTimelineOpen && (cameraWindowOpen || lightWindowOpen || audioWindowOpen || xsheetOpen) && (
            <WorkspaceAnimRuntimeConsumer>
              {({ animFrame }) => (
                <>
                  {xsheetOpen && (
                    <Suspense fallback={null}>
                      <XSheetDrawer
                        open={xsheetOpen}
                        onClose={() => setXsheetOpen(false)}
                        tracks={animTracks}
                        audioLayers={audioLayers}
                        activeFolderId={animFolder?.id ?? null}
                        currentFrame={animFrame}
                        totalFrames={animTimelineLength}
                        fps={animationEngine?.getFps() ?? 24}
                        labels={animFolder?.meta?.animation?.labels}
                        editableEntryIds={new Set(animTracks.flatMap((tr) => tr.entries).filter((e) => { const l = layers.find((x) => x.id === e.id); return Boolean(l && canManageLayer(l)); }).map((e) => e.id))}
                        onSelectCell={selectAnimationCell}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                        onUpdateCelMeta={updateAnimationCelMeta}
                        onRenameInOrder={renameAnimationCelsInOrder}
                        canvasTitle={canvas.title}
                      />
                    </Suspense>
                  )}
                  {cameraWindowOpen && (
                    <Suspense fallback={null}>
                      <CameraToolWindow
                        open={cameraWindowOpen}
                        onClose={() => setCameraWindowOpen(false)}
                        cameraLayer={cameraLayer}
                        canEdit={Boolean(!isGuest && !isCanvasViewer && (!cameraLayer || canManageLayer(cameraLayer)))}
                        currentFrame={animFrame}
                        canvasWidth={canvas.width}
                        canvasHeight={canvas.height}
                        previewActive={cameraPreviewActive}
                        onTogglePreview={() => setCameraPreviewMode(!cameraPreviewActive)}
                        onCreateCamera={(meta) => void createCameraLayer(meta)}
                        onUpdateCameraMeta={updateCameraMeta}
                        onUpdateCameraKeyframes={(kfs) => {
                          if (cameraLayer) updateLayerKeyframes(cameraLayer.id, kfs);
                        }}
                        onDeleteCamera={() => void deleteCameraLayer()}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                      />
                    </Suspense>
                  )}
                  {lightWindowOpen && (
                    <Suspense fallback={null}>
                      <LightTableWindow
                        open={lightWindowOpen}
                        onClose={() => {
                          setLightWindowOpen(false);
                          setLightCanvasDragMode(false);
                        }}
                        lightTable={lightTable}
                        activeFolderId={animFolder?.id ?? null}
                        currentCelId={celLayerOf(animEntries[entryIndexAt(animEntries, animFrame)])}
                        celOptions={animTracks.flatMap((tr) =>
                          tr.entries
                            .filter((e) => e.ref === undefined)
                            .map((e) => ({ id: e.id, label: e.label, folderId: tr.folderId, folderName: tr.name }))
                        )}
                        selectedRefId={selectedLightRefId}
                        onSelectRefId={setSelectedLightRefId}
                        canvasDragMode={lightCanvasDragMode}
                        onToggleCanvasDragMode={() => setLightCanvasDragMode((v) => !v)}
                        onUpdateLightTable={updateLightTable}
                      />
                    </Suspense>
                  )}
                  {audioWindowOpen && (
                    <Suspense fallback={null}>
                      <AudioTrackWindow
                        open={audioWindowOpen}
                        onClose={() => setAudioWindowOpen(false)}
                        audioLayers={audioLayers}
                        assetSummaries={audioAssetSummaries}
                        fps={animationEngine?.getFps() ?? 12}
                        currentFrame={animFrame}
                        canCreate={!isGuest && !isCanvasViewer && Boolean(onCreateLayer)}
                        canEditLayer={canManageLayer}
                        scrubEnabled={audioScrubEnabled}
                        onToggleScrub={() => setAudioScrubEnabled((v) => !v)}
                        onCreateAudioTrack={(name, meta) => void createAudioTrack(name, meta)}
                        onUpdateAudioTrack={updateAudioTrack}
                        onDeleteAudioTrack={(id) => void deleteAudioTrack(id)}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                      />
                    </Suspense>
                  )}
                </>
              )}
            </WorkspaceAnimRuntimeConsumer>
          )}
          {isBrushSettingsOpen && isBrushTool(currentTool) && (
            <Suspense fallback={null}>
              <BrushSettingsModal
                tool={currentTool}
                brushProps={brushProps}
                onChange={handleBrushPropsChange}
                onReset={resetBrushTool}
                onUploadTip={(file) => void handleUploadCustomBrush(file)}
                onClearTip={handleClearCustomBrush}
                onImportBrushes={() => { setIsBrushSettingsOpen(false); openBrushToolset(); }}
                renderPreview={() => brushRendererRef.current?.renderPreview() ?? null}
                onClose={() => setIsBrushSettingsOpen(false)}
              />
            </Suspense>
          )}

          {!canvasFullscreen && (
            <GridSlotsPopover
              open={isGridSlotsOpen}
              onClose={() => setIsGridSlotsOpen(false)}
              grid={roomGrid}
              canManage={isOffline || isAdmin}
              canEdit={isOffline || (!isGuest && !isCanvasViewer)}
              currentUserId={user?.id}
              onUpdateGrid={updateGridConfig}
              onClaimSlot={(slotIndex) => claimGridSlot(slotIndex)}
              onReleaseSlot={(slotIndex) => releaseGridSlot(slotIndex)}
              onFocusSlot={handleFocusGridSlot}
            />
          )}

          {!canvasFullscreen && !simpleModeActive && (
            <ViewportConsumer subscribe={subscribeViewportZoom} getSnapshot={getViewportZoomSnapshot}>
              {(viewportState) => (
                <ViewportToolbar
                  viewportState={viewportState}
                  displayScale={viewportRef.current?.getDisplayScale() ?? getTargetDisplayResolution(canvas?.width, canvas?.height)}
                  width={canvas.width}
                  height={canvas.height}
                  onZoomIn={() => zoomAtViewCenter(1.25)}
                  onZoomOut={() => zoomAtViewCenter(1 / 1.25)}
                  onResetZoom={() => {
                    const vp = viewportRef.current;
                    if (vp) zoomAtViewCenter(vp.getActualSizeZoom() / vp.getState().zoom);
                  }}
                  onFitView={() => fitViewport()}
                  onRotate={(rad) => viewportRef.current?.rotateBy(rad)}
                  onResetRotation={() => viewportRef.current?.resetRotation()}
                  onToggleMirror={() => viewportRef.current?.toggleMirrorX()}
                  wrapAroundEnabled={wrapAroundEnabled}
                  onToggleWrapAround={onToggleWrapAround}
                  gridSlotsEnabled={roomGrid.enabled}
                  onOpenGridSlots={() => setIsGridSlotsOpen((v) => !v)}
                  laserActive={isLaserActive}
                  onToggleLaser={!isOffline || isP2PRoomActive ? () => setIsLaserActive((v) => !v) : undefined}
                  onOpenRuler={() => openRulerModal()}
                  onOpenReference={() => setIsReferenceHUDOpen(true)}
                  onOpenFilters={() => openFilterRef.current()}
                  onOpenAlign={() => openAlign()}
                  onOpenResize={() => setIsResizeModalOpen(true)}
                  onOpenRadial={() => {
                    if (transformLayerIdRef.current || filterModalOpenRef.current) return;
                    setIsDesktopPopupOpen(false);
                    setRadialMenuPos(getViewCenter() ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 });
                    setIsRadialMenuOpen(true);
                  }}
                />
              )}
            </ViewportConsumer>
          )}
          {!canvasFullscreen && !isTouchCanvasMode && <DockRow panels={panelDefs} />}
        </div>

        {!canvasFullscreen && !isTouchCanvasMode && <DockColumn side="right" panels={panelDefs} />}
      </div>

      {/* Floating windows: phones & non-desktop touch tablets use frosted slide-out drawers; desktops float */}
      <FloatingPanels panels={canvasFullscreen || isTouchCanvasMode ? [] : panelDefs} popoutPanels={isTouchCanvasMode ? [] : panelDefs} />
      <ColorDropOverlay controller={colorDrop} />
      <MobilePanelSheet
        def={!canvasFullscreen && isTouchCanvasMode ? mobilePanel : null}
        placement={isTouchTablet ? 'right' : 'bottom'}
        quickTabs={[
          { id: 'toolPicker', label: t.navbar.tools, icon: <Grid2x2 /> },
          { id: 'navigator', label: getPanelDisplayTitle('navigator', t), icon: <Compass /> },
          { id: 'color', label: PANEL_TITLES.color, icon: <Palette /> },
          { id: 'subView', label: t.subView.title, icon: <ImageIcon /> },
          { id: 'autoActions', label: t.autoActions.title, icon: <ListVideo /> },
          { id: 'brushToolset', label: t.brushPreset.toolset, icon: <Paintbrush /> },
          { id: 'layers', label: PANEL_TITLES.layers, icon: <Layers /> },
          { id: 'toolProps', label: t.toolOptions.title, icon: <Sliders /> },
        ]}
        onSelectTab={openMobileSheet}
        onClose={closeMobileSheet}
      />

      {isResizeModalOpen && (
        <Suspense fallback={null}>
          <ResizeCanvasModal
            key={canvas.id}
            isOpen
            onClose={() => setIsResizeModalOpen(false)}
            currentWidth={canvas.width}
            currentHeight={canvas.height}
            currentDpi={clampDpi(canvas.dpi ?? 300)}
            currentUnit={canvas.unit || 'px'}
            box={resizeBox}
            anchor={resizeAnchor}
            lockAspect={resizeLockAspect}
            modifierState={resizeModifiers}
            onChangeBox={(next, hint) => {
              setResizeBox(next);
              setResizeAnchor(hint);
            }}
            onSelectAnchor={handleSelectResizeAnchor}
            onToggleLockAspect={() => setResizeLockAspect((prev) => !prev)}
            onReset={handleResetResizeBox}
            onResize={handleResizeCanvas}
          />
        </Suspense>
      )}

      <ColorWheelStudio
        isOpen={isColorStudioOpen}
        onClose={() => setIsColorStudioOpen(false)}
        brushProps={brushProps}
        onUpdateBrushProps={handleBrushPropsChange}
        onActivateCanvasEyedropper={() => handleSelectTool('eyedropper')}
        canvasOwnerId={canvas.ownerId}
      />

      {isRulerModalOpen && (
        <PanelWindowPortal win={rulerModalWindow}>
        <Suspense fallback={null}>
          <RulerControlsModal
            isOpen
            onClose={() => setIsRulerModalOpen(false)}
            canvasWidth={canvas.width}
            canvasHeight={canvas.height}
            activeLayer={activeLayer ?? null}
            layers={layers}
            canEditLayer={(layer) => !isCanvasViewer && canManageLayer(layer)}
            onUpdateLayerRuler={updateLayerRulerFromUi}
          />
        </Suspense>
        </PanelWindowPortal>
      )}

      {isReferenceHUDOpen && (
        <Suspense fallback={null}>
          <ReferenceViewportHUD
            isOpen
            onClose={() => setIsReferenceHUDOpen(false)}
            onPickColor={(hex) => {
              setBrushProps((prev) => ({ ...prev, color: hex, isEraser: false }));
              recordUsedColor(hex);
            }}
          />
        </Suspense>
      )}

      {touchEyedropper && <TouchEyedropperLoupe state={touchEyedropper} />}

      {isClipboardMenuOpen && (
        <TouchClipboardMenu
          isOpen
          canEdit={Boolean(activeLayer && (activeLayer.layerType === 'adjustment' || canEditPixels(activeLayer)) && !isCanvasViewer)}
          canPaste={selection.hasClipboard || hasLayerClipboard || hasPersistedClipboard}
          hasSelection={hasSelectionState}
          onClose={() => setIsClipboardMenuOpen(false)}
          onCut={handleTouchCut}
          onCopy={handleTouchCopy}
          onCopyAll={handleTouchCopyAll}
          onDuplicate={handleTouchDuplicate}
          onPaste={handleTouchPaste}
          onClearLayer={clearActiveLayerWithUndo}
        />
      )}

      {isRadialMenuOpen && (
        <TouchRadialMenu
          isOpen
          position={radialMenuPos}
          onClose={() => setIsRadialMenuOpen(false)}
          canUndo={canUndoState}
          canRedo={canRedoState}
          isEraser={brushProps.isEraser}
          currentColor={brushProps.color}
          onUndo={handleScopedUndo}
          onRedo={handleScopedRedo}
          onSelectEyedropper={() => handleSelectTool('eyedropper')}
          onToggleEraser={() => handleSelectTool(brushProps.isEraser ? 'brush' : 'eraser')}
          onFlipCanvas={() => viewportRef.current?.toggleMirrorX()}
          onToggleRuler={() => openRulerModal()}
          onToggleReference={() => setIsReferenceHUDOpen(true)}
          onClearSelection={() => editSelectionFromUser('selection.clear')}
        />
      )}

      <DesktopPopupPalette
        isOpen={isDesktopPopupOpen}
        position={desktopPopupPos}
        onClose={() => setIsDesktopPopupOpen(false)}
        currentColor={brushProps.color}
        secondaryColor={brushProps.secondaryColor || '#FFFFFF'}
        isEraser={brushProps.isEraser}
        activeSubToolId={subToolState.activeSubToolId}
        selectedBrushId={selectedBrushId}
        onSelectColor={(color) => handleBrushPropsChange({ color, isEraser: false })}
        onSelectPreset={handleApplyPreset}
        onSelectSubTool={handleSelectSubTool}
        onSelectEyedropper={() => handleSelectTool('eyedropper')}
        onToggleEraser={() => handleSelectTool(brushProps.isEraser ? 'brush' : 'eraser')}
        onSwapColors={() => handleBrushPropsChange({
          color: brushProps.secondaryColor || '#FFFFFF',
          secondaryColor: brushProps.color,
          isEraser: false,
        })}
      />

      {!alignDocked && <ToolDockSlot host={toolDockHosts.align} />}
      {!filterDocked && <ToolDockSlot host={toolDockHosts.filters} />}
      {createPortal(<OverlayPresence open={alignOpen && Boolean(canvas)} kind="popover">
        <Suspense fallback={null}><LayerAlignWindow embedded={alignDocked} targetLabel={alignTargetLabel} targetCount={alignTargetsList.length}
          blocker={alignBlockReason} hasSelection={hasSelectionState}
          guideSummary={alignGuideSummary}
          hasVectorTarget={alignHasVectorTarget}
          canTargetVectorStrokes={alignCanTargetVectorStrokes}
          vectorStrokeCount={alignVectorStrokeCount}
          selectedVectorStrokeCount={alignSelectedVectorStrokeCount}
          hasTextTarget={alignHasTextTarget}
          onOpenGuides={() => openRulerModal()}
          onAlign={runAlign} onDistribute={runDistribute} onClose={closeAlign} /></Suspense>
      </OverlayPresence>, toolDockHosts.align)}
      {createPortal(<OverlayPresence open={filterMenuOpen} kind="popover">
        <Suspense fallback={null}><LayerFilterDialog embedded={filterDocked} key={layerFilterId ?? 'list'} filterId={layerFilterId} busy={filterBusy} refining={filterRefining}
          layerName={activeLayer?.name ?? ''} layerType={activeLayer?.layerType} histogram={filterHistogram} histogramSample={filterHistogramSample} target={filterTargetOptions}
          onReadThumbnail={filterCallbacks.readThumbnail} onStartPoint={filterCallbacks.startPoint}
          onChoose={chooseFilter} onBack={() => chooseFilter(null)} onClose={closeFilters}
          onPreview={filterCallbacks.parameters} onPreviewJob={filterCallbacks.libraryPreview}
          onApply={(values) => layerFilterId ? runLayerFilter({ id: layerFilterId, values }, false) : Promise.resolve(false)}
          onApplyJob={(job) => runLayerFilter(job, false)} /></Suspense>
      </OverlayPresence>, toolDockHosts.filters)}
      {adjustmentEditor?.targetWindow
        ? <PanelWindowPortal win={adjustmentEditor.targetWindow}>{adjustmentDialog}</PanelWindowPortal>
        : createPortal(adjustmentDialog, toolDockHosts.filters)}
      {isColorCurvesOpen && <Suspense fallback={null}><ColorCurvesModal
        isOpen={isColorCurvesOpen}
        busy={filterBusy}
        target={filterTargetOptions}
        onClose={closeFilters}
        onPreview={filterCallbacks.curves}
        getHistogramSample={readActiveLayerHistogramSample}
        onApply={(options) => runLayerFilter({ id: 'curves', values: { options } }, false)}
      /></Suspense>}

      {isGradientMapOpen && <Suspense fallback={null}><GradientMapModal
        isOpen={isGradientMapOpen}
        busy={filterBusy}
        target={filterTargetOptions}
        onClose={closeFilters}
        onPreview={filterCallbacks.gradient}
        onApply={(stops, opacity) => runLayerFilter({ id: 'gradient', values: { stops, opacity } }, false)}
      /></Suspense>}

      {isColorRangeOpen && (
        <Suspense fallback={null}>
          <ColorRangeDialog
          open={isColorRangeOpen}
          initialColor={brushProps.color}
          initialFuzziness={Math.max(10, Math.min(180, wandTolerance))}
          initialCombineMode={selectionMode}
          canSampleLayer={Boolean(activeLayer && activeLayer.layerType !== 'group' && activeLayer.layerType !== 'adjustment' && activeLayer.layerType !== 'mask')}
          readSource={async (mode: ColorRangeSourceMode): Promise<ColorRangeSourceBuffer | null> => {
            const lm = layerManagerRef.current;
            if (!lm || !canvas) return null;
            if (mode === 'layer') {
              const target = activeLayerRef.current;
              if (target && lm.getLayerItem(target.id)) {
                const [pm] = await lm.readAsync(target.id, [{ x: 0, y: 0, w: canvas.width, h: canvas.height }]);
                const rgba = new Uint8ClampedArray(pm.length);
                for (let i = 0; i < pm.length; i += 4) {
                  const a = pm[i + 3];
                  if (!a) continue;
                  if (a === 255) {
                    rgba[i] = pm[i];
                    rgba[i + 1] = pm[i + 1];
                    rgba[i + 2] = pm[i + 2];
                    rgba[i + 3] = 255;
                  } else {
                    const k = 255 / a;
                    rgba[i] = Math.min(255, Math.round(pm[i] * k));
                    rgba[i + 1] = Math.min(255, Math.round(pm[i + 1] * k));
                    rgba[i + 2] = Math.min(255, Math.round(pm[i + 2] * k));
                    rgba[i + 3] = a;
                  }
                }
                return { rgba, width: canvas.width, height: canvas.height };
              }
            }
            const merged = lm.renderCompositeCanvas({ transparent: false });
            const ctx2d = merged.getContext('2d');
            if (!ctx2d) return null;
            const img = ctx2d.getImageData(0, 0, merged.width, merged.height);
            return { rgba: img.data, width: merged.width, height: merged.height };
          }}
          onApply={(mask, mode) => selection.applyColorRangeMask(mask, mode)}
          onClose={() => setIsColorRangeOpen(false)}
        />
        </Suspense>
      )}

      <OverlayPresence open={fill.fullFillLayer !== null} kind="dialog">
        <AtelierModal title={t.toolOptions.fullFillTitle} icon={<AlertCircle />} width="sm"
          onClose={() => fill.finishFullFill(false)}
          footer={<>
            <button type="button" className={modalButton.secondary} onClick={() => fill.finishFullFill(false)}>{t.common.cancel}</button>
            <button type="button" className={modalButton.primary} onClick={() => fill.finishFullFill(true)}>{t.toolOptions.applyFill}</button>
          </>}>
          <p className="break-words text-sm text-neutral-300">{t.toolOptions.fullFillMessage.replace('{layer}', () => fill.fullFillLayer ?? '')}</p>
        </AtelierModal>
      </OverlayPresence>
      <OverlayPresence open={Boolean(filterMemoryConfirm)} kind="dialog">
        <AtelierModal
          title={t.filters.newLayerConfirmTitle}
          icon={<AlertCircle />}
          width="sm"
          onClose={() => setFilterMemoryConfirm(null)}
          footer={(
            <>
              <button type="button" className={modalButton.secondary} onClick={() => setFilterMemoryConfirm(null)}>
                {filterTargetOptions.canApplyCurrent ? t.filters.stayCurrentLayer : t.common.cancel}
              </button>
              <button type="button" className={modalButton.primary} onClick={() => {
                const pending = filterMemoryConfirm;
                filterMemoryConfirmedRef.current = filterCanvasSizeKey;
                setFilterMemoryConfirm(null);
                clearFilterPreview();
                forgetFilterHistogram();
                if (pending?.openFilter) openFilterRef.current(pending.openFilter.id);
                else setFilterApplyNewLayer(true);
              }}>
                {t.filters.continueNewLayer}
              </button>
            </>
          )}
        >
          <p className="leading-relaxed text-neutral-300">
            {t.filters.newLayerConfirmBody
              .replace('{w}', String(canvas?.width ?? 0))
              .replace('{h}', String(canvas?.height ?? 0))
              .replace('{mb}', String(filterMemoryPlan.estimatedMB))}
          </p>
        </AtelierModal>
      </OverlayPresence>
    </div>
  );
};
