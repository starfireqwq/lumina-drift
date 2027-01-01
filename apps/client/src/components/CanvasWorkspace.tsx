import { ArcTrackerOverlay } from './ArcTrackerOverlay';
import { scrubFlipFrame, type ArcTrack } from '../engine/flippingAndArcs';
import { cleanScannedLineArt } from '../engine/scanCleaner';
import { computeCleanupPreviewScale, type CleanupSource, type CleanupResult, type SketchCleanupParams } from '../engine/sketchCleanup';
import { cleanupBatchAdapter } from './workspace/cleanupBatchAdapter';
import type { CleanupBatchControls } from '../engine/sketchCleanupBatch';
import { sampleFinishedLines, type LineSampleSource } from '../engine/sketchLineSample';
import { renderSquiggleFillLayer, type SquiggleLayerMeta } from '../engine/squiggleFill';
import { loadAutoBreakInstance, saveAutoBreakInstance, planAutoBreakInstance, planRecomputeExposure } from '../engine/celInstanceOps';
import { useAutoSwitchAnimationWorkspace, workspaceActions } from './workspace/dockStore';
import { pickable } from '../utils/webApp';
import 'pixi.js/unsafe-eval';
import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { AnimReferenceTab } from './LightTableWindow';
import type { PluginAction, PluginManifestModern } from '../plugins/pluginApi';
import type { PluginV2Result } from '../plugins/pluginRpc';
import { PluginCanvasTransaction } from '../plugins/pluginCanvasBridge';
import type { ColorRangeSourceBuffer, ColorRangeSourceMode } from './ColorRangeDialog';
import { getPluginLabels } from '../plugins/pluginLabels';
import { getPlugins, subscribePlugins } from '../plugins/pluginStore';
import {
  buildInitialToolOptions,
  collectEnabledPluginTools,
  makePluginToolKey,
  PluginToolPointerController,
  type RawPointerSample,
  type RegisteredPluginTool,
} from '../plugins/pluginTools';
import { startPluginToolSessionInWorkerLazy } from '../plugins/lazyPluginToolSession';
import { Application, Container, TexturePool, type Filter, Graphics, MaskFilter, Rectangle, RenderTexture, Sprite, Texture } from 'pixi.js';
import { computeSafeDisplayResolution, computeSafeTextureScale, detectConstrainedDevice, queryMaxTextureSize } from '../engine/gpuProfile';
import { installBackTextureCopyFix } from '../engine/pixiBackTextureFix';
import { useFoilLayer, useFoilLook } from './workspace/useFoilLayer';
import { useSplitLayerByColor } from './workspace/useSplitLayerByColor';
import { useM4ToolsBridge } from './workspace/useM4ToolsBridge';
import { useFrequencySeparation } from './workspace/useFrequencySeparation';
import { applyLayerLayout, useCanvasSnapshots } from './workspace/useCanvasSnapshots';
import { canvasSnapshotStore } from '../engine/canvasSnapshots';
import { isDrivenLiveLayer, useLiveLayers } from './workspace/useLiveLayers';
import { useVideoObjects } from './workspace/useVideoObjects';
import { isTimelineAnimationFolder, timelineFps, timelineScopeLayers, videoOf, videosEnd } from '../engine/video/videoLayer';
import { transformBoxAffine } from '../utils/transformProjection';
import { loadCanvasGrid } from '../engine/canvasGrid';
import { loadCanvasRuler } from '../engine/canvasRuler';
import { BrushVariationSession, loadBrushVariation, normalizeBrushVariation, saveBrushVariation, type BrushVariationAmounts } from '../engine/brushVariation';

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
  getCanvasCursorStyle,
  canvasCursorCss,
} from '../engine/inputPreferences';
import {
  AtelierBrushPreset,
  CanvasModel,
  DEFAULT_TILE_SIZE,
  computeSmartEncloseFillMask,
  evaluateTransformKeyframes,
  type EvaluatedTransform,
  expandSelectionMask,
  floodFillMagicWand,
  hexToRgb,
  getTileBounds, getTileBoundsForMode, isValidTileCoord, CANVAS_MAX_DIMENSION, type CanvasMode, type InfiniteExportFrame,
  hitTestVectorStroke,
  LayerMeta,
  LayerModel,
  type LayerColorMeta,
  type LayerRulerMeta,
  type PaletteColorDisplayMode,
  resolveEffectivePaletteColor,
  tileToRgba,
  UnconfirmedTileEdits,
  type TransformKeyframe,
  rasterizeLassoMask,
  OpBroadcastPacket,
  PreviewDabPacket,
  ScopedUndoOp,
  TileData,
  TilePatchPacket,
  ToolType,
  CanvasUnit,
  clampDpi,
  computeGroupedAscendingNonMaskIds,
  computeTidiedAscendingNonMaskIds,
  filterTopLevelSelectedLayers,
  findTopAnchorForParent,
  orderLayersForReparenting,
  tidyLayerModels,
  ADJUSTMENT_KINDS,
  createDefaultAdjustment,
  normalizeAdjustment,
  toneHistogram,
  type AdjustmentKind,
  type AdjustmentKey,
  hideOtherShots,
  SHOT_NOTE_MAX,
  SHOT_NUMBER_MAX,
  shotLabel,
  layersInShot,
  mergeShotOrder,
  resolveCurrentShot,
  shotFoldersOf,
  shotOfLayer,
  soloFoldersOf,
  type ShotMeta,
  type LayerAdjustment,
  type LayerPropsSnapshot,
  cameraToViewportState,
  computeColorStats,
  getGridSlotCamera,
  viewportStateToCamera,
  type ViewportCameraState,
  withFolderBorders,
  hasActiveLayerEffects,
  normalizeLayerEffectsMeta,
  type LayerEffectsMeta,
} from '@atelier/shared';
import { adjustmentParamsKey, buildAdjustmentEditUndo, buildAdjustmentKeysUndo, nextAdjustmentLayerName } from './workspace/adjustmentEditing';
import { autoActionRecorder, AutoActionStepError, type AutoActionErrorCode } from '../engine/ActionRecorder';
import { useAuth } from '../context/AuthContext';
import { probeWorkspaceRgba16f, useSocket } from '../context/SocketContext';
import { OnboardingInviteBanner, OnboardingTourOverlay } from './onboarding/OnboardingTourOverlay';
import { onboardingEvents } from './onboarding/onboardingEngine';
import { useI18n, type Translations } from '../context/I18nContext';
import { CanvasViewport, ViewportState } from '../engine/Viewport';
import { LayerManager, type CroppedLayerPixels, type LayerContextRecoverySnapshot, type Rect, type TileConcurrencyContext } from '../engine/LayerManager';
import { shouldPixelate } from '../engine/viewMagnification';
import { changedFilterTiles, cutPixels, filterArea, filterReach, filterUsesLocalPixels, preserveFilteredAlpha, sameRect, type FilterArea } from '../engine/filterArea';
import { layerAreaIs, maskOver, paintPreviewArea, readLayerArea } from '../engine/filterLayerIo';
import { buildTiledFilterPatch, readFilterMask, scaleFilterJob } from '../engine/tiledLayerFilter';
import { compressTiles, decodeSnapshotTiles, decodeTiles, warmUpCommitWorkers } from '../engine/commitWorkers';
import { warmUpShaders } from '../engine/shaderWarmUp';
import { commitInOrder, diffTilesAsync, tilesAsync, whenToolCommitsDone } from './workspace/tools/asyncTiles';
import { BrushProperties, BrushRenderer } from '../engine/BrushRenderer';
import {
  getBrushExperienceState,
  subscribeBrushExperience,
  toggleBrushEraseMode,
} from '../engine/brushExperiencePrefs';
import {
  BrushOutlineCursor,
  BrushSliderCenterHud,
  computeCursorRotationDeg,
} from './workspace/BrushOutlineCursor';
import { CanvasPinRefOverlay } from './workspace/CanvasPinRefOverlay';
import { canvasPinRefStore } from '../engine/canvasPinRefs';
import { getReferenceDisplayState, setReferenceDisplayModeState } from '../services/referenceDisplayMode';
import { SplitCanvasViewport } from './workspace/SplitCanvasViewport';
import { StrokePipeline } from '../engine/StrokePipeline';
import { PredictedStrokeOverlay } from '../engine/predictedStroke';
import type { QuickShapeCandidate } from '../engine/quickShape';
import type { QuickShapeEditInfo } from '../engine/StrokePipeline';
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
import { recordBrushUse } from '../services/brushUsage';
import { useWorkspaceBusyLockGuard } from './workspace/useWorkspaceBusyLockGuard';
import { useWorkspacePluginBridge } from './workspace/useWorkspacePluginBridge';
import { useCommandPaletteBridge, type CanvasCommandPaletteBridge } from './workspace/useCommandPaletteBridge';
import { isVideoLayer, layerMergeBlockerKeys, planLayerMerge } from './workspace/layerMergePlan';
import { useWorkspaceAutoActions } from './workspace/useWorkspaceAutoActions';
import { useLayerClipboard } from './workspace/useLayerClipboard';
import { useCanvasImageDropTarget } from './workspace/useCanvasImageDropTarget';
import { useWorkspaceTextLayers } from './workspace/useWorkspaceTextLayers';
import { useWorkspaceAlign, useWorkspaceAlignTargets } from './workspace/useWorkspaceAlign';
import { planCelConversion } from '../engine/celBatchOps';
import { ConvertToAnimModal, BatchRenameOrderModal } from './timeline/CelWorkflowModals';
import { useTimelineClipOps } from './workspace/useTimelineClipOps';
import { animationTrackAfterDeletion, animationTrackDeleteBlock, confirmAnimationTrackDeletion } from './workspace/animationTrackDelete';
import { useClipLinkedVideos, type PendingClipVideos } from './workspace/useClipLinkedVideos';
import { aclSubject, madeInRoomBy, ownedByOther } from '../engine/p2p/p2pLayerAcl';
import { useCelScope } from './workspace/useCelScope';
import { planLayerMove, type MultiLayerMove } from '../utils/layerMove';
import { celScopeStore } from './workspace/celScopeStore';
import { CelScopeBar } from './CelScopeBar';
import { mixFilterValues } from '../engine/celScope';
import { useCelSpacing } from './workspace/useCelSpacing';
import { spacingChart, useSpacingChart } from './workspace/spacingChartStore';
import { SpacingPathOverlay } from './SpacingPathOverlay';
import { useCelColor, type CelColorOps } from './workspace/useCelColor';
import { useCelColorStore } from './workspace/celColorStore';
import { CelColorOverlay } from './CelColorOverlay';
import { useInbetween, type InbetweenOps } from './workspace/useInbetween';
import { useInbetweenStore } from './workspace/inbetweenStore';
import { InbetweenOverlay } from './InbetweenOverlay';
import { noteRender } from './workspace/renderProbe';
import { createWorkspaceKeyboardHandlers } from './workspace/useWorkspaceKeyboardShortcuts';
import {
  readLayerItems,
  useWorkspaceClipboardImagePaste,
  useWorkspaceImageImportBridge,
  useWorkspaceProjectAccessBridge,
} from './workspace/useWorkspaceProjectBridge';
import { OfflineSessionStore, type StorageQuotaWarning } from '../services/offlineStore';
import { ClipboardStore } from '../services/clipboardStore';
import { recordUsedColor } from '../services/colorHistoryStore';
import { SelectionEngine } from '../engine/SelectionEngine';
import { WebGLFilterEngine } from '../engine/WebGLFilterEngine';
import { ShortcutManager } from '../engine/ShortcutManager';
import { FloatingStudioPanel } from './FloatingStudioPanel';
import type { FolderAccess } from './workspace/useFolderAccess';
import { roomMemberCards } from '../utils/roomMembers';
import {
  BRUSH_TOOL_DEFAULTS, clearBrushPresetAdjustments, isBrushTool, loadBrushPresetAdjustments, loadBrushTool,
  loadSelectedBrushPreset, saveBrushPresetState, saveBrushTool,
} from '../engine/brushToolSettings';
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
import { ColorHistoryPanel } from './color/ColorHistoryPanel';
import { SwatchesPanel } from './color/SwatchesPanel';
import { slotColor, useColorKeys } from './color/activeColorSlot';
import { pickedColor } from './color/grayLock';
import { useSwatchHistory } from './workspace/useSwatchHistory';
import { InfiniteCanvasToolbar, InfiniteExportFrameOverlay, computeConvertToFixedParams, fitWorldRect, useInfiniteExportFrame } from './workspace/InfiniteCanvasControls';
import { NavigatorPanel } from './NavigatorPanel';
import { CanvasMirrorViewPanel } from './CanvasMirrorViewPanel';
import { HistoryPanel } from './HistoryPanel';
import { runHistoryJump, type HistoryJumpPlan } from './workspace/historyTimeline';
import { maxZoomForCanvas } from '@atelier/shared';
import { bindNavigatorZoomLimit, type WorldRect, computeWheelRotationRadians, getWheelRotationSettings } from '../utils/navigatorMath';
import { createSmoothZoomController, wheelZoomFactor } from '../utils/smoothWheelZoom';
import { getMotionMode, getSystemPrefersReducedMotion, resolveEffectiveMotion } from '../theme/motion';
import { UserListPanel } from './UserListPanel';
import { ToolRail } from './workspace/ToolRail';
import { BrushSideSliders, MobileBrushSliders } from './workspace/BrushSideSliders';
import { BezierMode, SelectionMode, ToolOptionsBar } from './workspace/ToolOptionsBar';
import { LayerPropertiesDock } from './LayerPropertiesDock';
import { layerGradientEdit, sharedLightAngle, withLightAngle, type GradientEdit } from '../engine/layerStyles';
import { LayerMetaEdits } from '../utils/layerMetaEdits';
import { layerPropsChange, resolveLayerProps, ordersWithLaterLayers } from '../engine/layerEditHistory';
import { useLayerEditHistory } from './workspace/useLayerEditHistory';
import type { HistoryView } from '../engine/layerEditHistory';
import { setCanvasHistory, type PaintStep } from '../engine/reference3d/canvasHistory';
import { ballFromDrawer, floatFromDrawer, forgetTouchFloat, useTouchFloats } from './workspace/touchFloatStore';
import { DockColumn, DockRow, FloatingPanels, MobilePanelSheet, type MobilePanelDef, PanelDef, ToolDockSlot } from './workspace/DockSystem';
import { resolveToolDockSync } from './workspace/toolDockVisibilitySync';
import { dialogPopoutWindow, getPanelPopout, isPanelPoppedOut } from './workspace/panelPopout';
import { PanelWindowPortal } from './workspace/PanelWindowPortal';
import {
  dockActions, PANEL_TITLES, subscribeWorkspaceApplied, TIMELINE_WORKSPACE_IDS, useDockLayout, useFloatsAllowed,
  usePhoneLayout, useTouchTabletLayout, type SlidersDock, type SlidersSlot,
} from './workspace/dockStore';
import { getPanelDisplayTitle, renderPanelIcon } from './workspace/panelIcons';
import { brushPresetFromProps, brushPropsFromPreset, brushToolForPreset, offerStartBrush } from '../utils/brushPresetSnapshot';
import { ColorDropOverlay, TouchSelectionBar, TouchSideIsland } from './workspace/TouchCanvasChrome';
import { TouchFloatingBarsOverlay } from './workspace/TouchFloatingBarsOverlay';
import { updateTouchFloatingBar, useTouchFloatingBars, visibleTouchFloatingBars } from './workspace/touchFloatingBars';
import { QuickCapsuleBar } from './workspace/QuickCapsuleBar';
import { PocketChrome } from './workspace/PocketChrome';
import {
  BUILTIN_DESKTOP_MINIMAL_PRESETS,
  resolveWorkspaceChromeVisibility,
  registerClearCommand, useWorkspaceModeState,
  workspaceModeActions,
} from './workspace/workspaceModeStore';
import { ColorDropController, registerColorDropController } from './workspace/ColorDropController';
import { getColorDropSettings, pickColorDropReference } from './workspace/colorDropSettings';
import {
  getLandscapeBars,
  getSimpleMode,
  getSliderSideFlip,
  publishSimpleModeActive,
  resolveSliderSide,
  setSimpleMode,
  setLandscapeBars,
  subscribeLandscapeBars,
  getToolPopoverMode,
  getToolStripTop,
  setToolStripTop,
  subscribeToolStripTop,
  subscribeSimpleMode,
  subscribeSliderSideFlip,
} from './workspace/touchCanvasPrefs';
import { useShortLandscape } from './workspace/touchSidePosition';
import { setRoomBarSlot } from './workspace/roomBarSlot';
import { ALL_SUB_TOOLS, ALL_TOOLS, TOOL_CATEGORIES, findCategoryForTool, findSubTool, getLocalizedCategoryLabel, getLocalizedSubTool, MAX_BRUSH_SIZE, MAX_PIXEL_TOOL_SIZE, nextSizeStep } from './workspace/toolCatalog';
import { cloneGradientConfig, defaultGradientConfig, normalizeGradientConfig } from '../engine/gradientTool';
import type { SubToolDef, SubToolId, SubToolParams, ToolCategoryId } from './workspace/toolCatalog';
import { subToolStore, useSubToolStore } from './workspace/subToolStore';
import { SubToolPanel } from './workspace/SubToolPanel';
import { BrushPickerContent } from './workspace/BrushPicker';
import { AnchoredToolPopover } from './workspace/AnchoredToolPopover';
import { getToolPopoverTabs, isToolPopoverPanelTarget, type ToolPopoverTarget, type ToolPopoverTabId } from './workspace/toolPopoverLogic';
import { RulerToolPropertiesPanel } from './workspace/RulerToolPropertiesPanel';
import { RemoteCursorsLayer } from './workspace/RemoteCursorsLayer';
import { OpLogPanel } from './workspace/OpLogPanel';
import { QuickKeysPanel } from './workspace/QuickActions';
import { ValuePickerPanel } from './valuePicker/ValuePickerPanel';
import { Reference3DPanel } from './reference3d/Reference3DPanel';
import { Reference3DOverlay } from './reference3d/Reference3DOverlay';
import { ObjectSelectOverlay } from './workspace/ObjectSelectOverlay';
import { useWorkspace3DLayers } from './workspace/useWorkspace3DLayers';
import { MaterialLibraryPanel } from './MaterialLibraryPanel';
import { scene3dStore } from '../engine/reference3d/scene3dStore';
import { setLayer3DGate } from '../engine/reference3d/room3d';
import type { Scene3D } from '../engine/reference3d/scene3d';
import { createMannequin, createProp, newObjectId } from '../engine/reference3d/scene3d';
import { evaluateScene3DAtFrame } from '../engine/reference3d/scene3dKeyframes';
import { renderScenePicture } from './reference3d/pictureHost';
import { applyLensPreset } from './reference3d/scene3dHooks';
import { VpLockedToast } from './VpLockedNote';
import { materialLayerFoil } from '../engine/materialBrush';
import {
  MATERIAL_DRAG_MIME,
  materialLibraryStore,
  renderProceduralTextureCanvas,
  type MaterialItem,
} from '../services/materialLibrary';
import { wholeMaterial } from '../services/materialStorage';
import { setDiagnosticsSource } from '../services/diagnostics';
import { GamepadLayer } from './gamepad/GamepadLayer';
import { WorkspaceBackdrop } from '../engine/workspaceBackdrop';
import { workspacePicture } from '../theme/workspacePicture';
import { penTwist } from '../engine/input/androidNativeBridge';
import { TabletExpressKeysLayer } from './tablet/TabletExpressKeysLayer';
import { playWorkspaceEntrance } from './workspace/workspaceEntrance';
import { resolveRigOriginalEditState } from './workspace/toolWindowBall';
import type { ToolContext } from './workspace/tools/toolContext';
import { LIQUIFY_TOOLS, useLiquifyTool } from './workspace/tools/useLiquifyTool';
import { SHAPE_TOOLS, useShapeTools } from './workspace/tools/useShapeTools';
import { resolveClearLayerTargets, type AnimationFolderClearScope } from './workspace/clearLayerTargets';
import { useSelectionTools } from './workspace/tools/useSelectionTools';
import { useFillTools } from './workspace/tools/useFillTools';
import { useVectorTools } from './workspace/tools/useVectorTools';
import { useBrushTool } from './workspace/tools/useBrushTool';
import { useTransformTool } from './workspace/tools/useTransformTool';
import { readContent, useLayerAlign } from './workspace/tools/useLayerAlign';
import { SelectionAdvancedPopover } from './workspace/SelectionAdvancedPopover';
import type { SnapRect } from '../utils/transformSnap';
import { selectionFrame } from '../utils/layerAlign';
import { useCanvasPointer } from './workspace/tools/useCanvasPointer';
import { isPressureTouchAsStylus, isTabletEraser } from '../engine/tabletInput';
import { findContentBounds } from '../utils/pixelBounds';
import { VectorEditResult } from '../engine/VectorEngine';
import {
  buildPenStroke,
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
import { onlyCameraTurned, RulerManager } from '../engine/RulerManager';
import { RulerOverlay } from './RulerOverlay';
import { FilterPointOverlay } from './FilterPointOverlay';
import { DesktopPopupPalette } from './DesktopPopupPalette';
import { registerWorkflowHost, type WorkflowHost } from '../engine/workflowPresets';
import { getBrushLibrary, subscribeBrushLibrary, updateBrushLibrary, withBrushPictures } from '../services/brushLibrary';
import { brushDisplayName } from '../services/brushDisplayNames';
import { TouchClipboardMenu } from './TouchClipboardMenu';
import { TouchEyedropperLoupe, type TouchEyedropperState } from './TouchEyedropperLoupe';
import {
  getCanvasFullscreen,
  getTouchGestureSettings,
  multiFingerTapCount,
  touchTapAction,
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
import { hideReferenceOnly3D, type LayerCanvasItem } from '../engine/layerComposite';
import { confirm3DExport } from '../utils/export3DNotice';
import { needsFilterMaskBake } from '../engine/filterMaskBake';
import { LayerPanel } from './LayerPanel';
import { PaperTextureControls } from './PaperTextureControls';
import { savedSelections } from '../engine/savedSelections';
import { LayerCompsPopover } from './workspace/LayerCompsPopover';
import { ShotStripPanel } from './workspace/ShotStripPanel';
import { usePages } from './workspace/usePages';
import { childrenByParent, thumbStack, type ShotThumbSource } from './workspace/useShotThumbnails';
import { layerToPaintIn } from '../engine/shotEntry';
import { setPaperOnScreen } from './workspace/windowPlacement';
import type { StoryboardPictureSource } from './workspace/useStoryboardPictures';
import { loadCurrentShot, saveCurrentShot, subscribeCurrentShot } from '../services/shotStore';
import { AdjustmentKeysSyncPrompt } from './workspace/AdjustmentKeysSyncPrompt';
import { exportLayerCompsZip } from '../engine/layerCompsExport';
import { sanitizeFileNameSegment } from '../engine/animationExport';
import { FilterSplitOverlay } from './FilterSplitOverlay';
import { FilterSplitView, filterSplit } from '../engine/filterSplit';
import { sampleHistogramSource, type HistogramSample } from '../engine/color/histogram';
import { loadPaperTexture, usePaperTexture } from '../engine/paperTexture';
import {
  createEmptyStoryboard,
  isPaperTextureVisible,
  normalizeStoryboardDocument,
  planStoryboardToMultiShotProject,
  updateStoryboardCut,
  type StoryboardAspectSpec,
  type StoryboardDocument,
} from '@atelier/shared';
import { StoryboardStore } from '../services/storyboardStore';
import { getEffectivePaperColor, readLayerColorPreferences, resolveInheritedCelColorMeta, savePaperVisibility, updateColorOverrides } from '../utils/layerColorDisplay';
import { getUserColor } from '../utils/userColors';
import {
  AnimationEngine, AnimationTrack, animationDisplay, keyedDrawingEnd, BLANK_CEL_NAME, folderCelsOf, celEntriesOf, celHeldByHand, celInsertAt, celLayerOf, celOfLayer, entryIndexAt, entryStart, exportSegments, shownEntries, findAdjacentKeyframe, adjacentDrawingFrame, frameSignature, isAnimationFolder, MAX_HOLD, MAX_TIMELINE_FRAMES, movedByKeyframes,
  normalizeTimelineLabels, placeEntries, planSequentialCelRenames, trackLength, upsertTransformKeyframe,
  drawingStops, FLIP_SCRUB_SPAN, FLIP_SCRUB_STEP_PX, onionNeighbour, scrubStopIndex,
  type LightTableDisplayItem,
} from '../engine/AnimationEngine';
import {
  AnimationFrameCache,
  computeSlidingWindowPlan,
  prerenderOrder,
  proxyFrameSize,
  ramProxyBudgetBytes,
} from '../engine/AnimationFrameCache';
import {
  AnimationDiskFrameCache,
  loadDiskCacheLimitMb,
  pickIdleNextShotFrame,
  saveDiskCacheLimitMb,
  shouldPrewarmNextShot,
} from '../engine/AnimationDiskFrameCache';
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
  lightTableTransformsEnabled,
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
import type { CompositeExportRequest } from './AnimationExportModal';
import {
  AudioTrackPlayer,
  getStoredAudioAsset,
  loadAudioAssetSummaries,
  subscribeAudioAssets,
  type AudioAssetSummary,
} from '../engine/AudioTrackEngine';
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
  computeDepthCompensationScale,
  clampDepthZ,
  createHumanoidRigTemplate,
  createQuadrupedRigTemplate,
  type DeformAnimMeta,
  type DeformAnimMode,
  type DeformPinRest,
  detectDeformShapeChange,
  evaluateCameraFrame,
  type MotionBlurMeta,
  resolveOwnLayerDepthZ,
  type SkeletonRigMeta,
  type FilterValues,
  findCameraLayer,
  GradientPresetName,
  GradientStop,
  isAudioLayer,
  isSubtitleLayer,
  type LayerTileSnapshot,
  LayerType,
  normalizeAudioTrackMeta,
  normalizeCameraMeta,
  normalizeSubtitleMeta,
  type SubtitleTrackMeta,
  RemovedLayer,
  VectorEraserMode,
  VectorStroke,
  VectorWidthMode,
} from '@atelier/shared';
import { probeDeformShape } from '../engine/deformShapeProbe';
import { vectorShapePictures } from '../engine/vectorShapePicture';
import { VectorOverlay } from './VectorOverlay';
import { VectorPointBar } from './workspace/VectorPointBar';
import { VectorEngine } from '../engine/VectorEngine';
import { applyCanvasDisplayColorSpace, BlueNoiseDitherFilter } from '../engine/color/highColorDepth';
import { getDisplayGamutSnapshot, subscribeDisplayGamut } from '../engine/color/displayGamutStore';
import { SoftProofController } from '../engine/color/SoftProofController';
import { colorViewFilterStyle, toggleGrayscaleView, useColorViewState } from '../engine/color/grayscaleView';
import { getSubViewItemBlob, getSubViewState } from '../services/subViewStore';
import { filterDraftFactor, filterFitsLayer, filterLabel, filterPointParam, getFilter, type FilterJob } from '../utils/filterRegistry';
import { collectFilterTargetLayers } from '../utils/filterTargets';
import { collectGroupTransformLayers } from './workspace/tools/groupTransform';
import { filterPoint } from '../utils/filterPoint';
import { FilterWorkerClient, type FilterSource } from '../engine/filterWorkerClient';
import { PluginFilterError, PluginFilterWorkerClient } from '../plugins/pluginFilterClient';
import { FilterTooLargeError, windowAround, type FilterRegion } from '../plugins/pluginShaderRunner';
import { assessFilterCompositeMemory, filterNewLayerPlacement } from '../utils/filterMemoryGuard';
import type { FilterTargetOptions } from './FilterTargetBar';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierConfirm } from './atelierDialogStore';
import { AlertCircle, Box, Clock, Layers2, Sparkles, SwatchBook, Compass, Eye, Grid2x2, Image as ImageIcon, ImagePlus, Layers, ListVideo, Loader2, Minimize2, Paintbrush, Palette, Sliders } from 'lucide-react';
import { captureLayersForChat } from '../utils/layerChatCapture';
import { LaserPointerOverlay } from './LaserPointerOverlay';
import { type DroppedImages, type ImageDropTarget, ImageImportError, imageEntries, isImageDrag, loadImageEntry, MEDIA_IMPORT_ACCEPT, readDroppedImages, splitMediaFiles } from '../utils/imageImport';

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

/** The ends of the gradient of the layer whose settings are open */
function LayerGradientHandles({ children }: { children: (edit: GradientEdit) => React.ReactNode }) {
  const edit = useSyncExternalStore(layerGradientEdit.subscribe, layerGradientEdit.get);
  return edit ? <>{children(edit)}</> : null;
}

// Opened rarely and heavy (WebGL filter editors, brush packs, timeline, modals): loaded on first use
const SplitLayerByColorModal = lazy(() => import('./SplitLayerByColorModal').then((m) => ({ default: m.SplitLayerByColorModal })));
const SketchCleanupWindow = lazy(() => import('./SketchCleanupWindow').then(m => ({ default: m.SketchCleanupWindow })));
const ColorizeMaskModal = lazy(() => import('./ColorizeMaskModal').then((m) => ({ default: m.ColorizeMaskModal })));
const PaintOnAdjustmentModal = lazy(() => import('./PaintOnAdjustmentModal').then((m) => ({ default: m.PaintOnAdjustmentModal })));
const CanvasSnapshotsModal = lazy(() => import('./CanvasSnapshotsModal').then((m) => ({ default: m.CanvasSnapshotsModal })));
const SmartPatchModal = lazy(() => import('./SmartPatchModal').then((m) => ({ default: m.SmartPatchModal })));
const FilterMaskModal = lazy(() => import('./FilterMaskModal').then((m) => ({ default: m.FilterMaskModal })));
const ChannelSplitMergeModal = lazy(() => import('./ChannelSplitMergeModal').then((m) => ({ default: m.ChannelSplitMergeModal })));
const BrushSettingsModal = lazy(() => import('./BrushSettingsModal').then((m) => ({ default: m.BrushSettingsModal })));
const ResizeCanvasModal = lazy(() => import('./ResizeCanvasModal').then((m) => ({ default: m.ResizeCanvasModal })));
const CanvasResizeOverlay = lazy(() => import('./CanvasResizeOverlay').then((m) => ({ default: m.CanvasResizeOverlay })));
const RulerControlsModal = lazy(() => import('./RulerControlsModal').then((m) => ({ default: m.RulerControlsModal })));
const TransformOverlay = lazy(() => import('./TransformOverlay').then((m) => ({ default: m.TransformOverlay })));
const KeyframeTransformOverlay = lazy(() => import('./KeyframeTransformOverlay').then((m) => ({ default: m.KeyframeTransformOverlay })));
const QuickShapeEditOverlay = lazy(() => import('./QuickShapeEditOverlay').then((m) => ({ default: m.QuickShapeEditOverlay })));
const CelColorWindow = lazy(() => import('./CelColorWindow').then((m) => ({ default: m.CelColorWindow })));
const FoilLookWindow = lazy(() => import('./FoilLookWindow').then((m) => ({ default: m.FoilLookWindow })));
const InbetweenWindow = lazy(() => import('./InbetweenWindow').then((m) => ({ default: m.InbetweenWindow })));
const SpacingChartWindow = lazy(() => import('./SpacingChartWindow').then((m) => ({ default: m.SpacingChartWindow })));
const KeyframeMotionPathOverlay = lazy(() => import('./KeyframeMotionPathOverlay').then((m) => ({ default: m.KeyframeMotionPathOverlay })));
const MeshWarpOverlay = lazy(() => import('./MeshWarpOverlay').then((m) => ({ default: m.MeshWarpOverlay })));
const LayerGradientHandlesOverlay = lazy(() => import('./LayerGradientHandlesOverlay').then((m) => ({ default: m.LayerGradientHandlesOverlay })));
const LiveFillHandlesOverlay = lazy(() => import('./LiveFillHandlesOverlay').then((m) => ({ default: m.LiveFillHandlesOverlay })));
const PuppetWarpOverlay = lazy(() => import('./PuppetWarpOverlay').then((m) => ({ default: m.PuppetWarpOverlay })));
const TextCanvasEditor = lazy(() => import('./TextCanvasEditor').then((m) => ({ default: m.TextCanvasEditor })));
const ComicStudioOverlay = lazy(() => import('./ComicStudioOverlay').then((m) => ({ default: m.ComicStudioOverlay })));
const AnimationTimelineBar = lazy(() => import('./AnimationTimelineBar').then((m) => ({ default: m.AnimationTimelineBar })));
const StoryboardCaptureOverlay = lazy(() => import('./StoryboardCaptureOverlay').then((m) => ({ default: m.StoryboardCaptureOverlay })));
const StoryboardPanel = lazy(() => import('./StoryboardPanel').then((m) => ({ default: m.StoryboardPanel })));
const AnimationCelStudio = lazy(() => import('./AnimationCelStudio').then(m => ({ default: m.AnimationCelStudio })));
const XSheetDrawer = lazy(() => import('./XSheetDrawer').then((m) => ({ default: m.XSheetDrawer })));
const CameraFrameOverlay = lazy(() => import('./CameraFrameOverlay').then((m) => ({ default: m.CameraFrameOverlay })));
const CameraToolWindow = lazy(() => import('./CameraToolWindow').then((m) => ({ default: m.CameraToolWindow })));
const LightTableWindow = lazy(() => import('./LightTableWindow').then((m) => ({ default: m.LightTableWindow })));
const PlaybackPanelWindow = lazy(() => import('./PlaybackPanelWindow').then((m) => ({ default: m.PlaybackPanelWindow })));
const OnionSkinPanel = lazy(() => import('./OnionSkinPanel').then((m) => ({ default: m.OnionSkinPanel })));
const LightTableOverlay = lazy(() => import('./LightTableOverlay').then((m) => ({ default: m.LightTableOverlay })));
const AudioTrackWindow = lazy(() => import('./AudioTrackWindow').then((m) => ({ default: m.AudioTrackWindow })));
const SubtitleTrackWindow = lazy(() => import('./SubtitleTrackWindow').then((m) => ({ default: m.SubtitleTrackWindow })));
const SubtitlePreviewOverlay = lazy(() => import('./SubtitlePreviewOverlay').then((m) => ({ default: m.SubtitlePreviewOverlay })));
const DeformAnimationWindow = lazy(() => import('./DeformAnimationWindow').then((m) => ({ default: m.DeformAnimationWindow })));
const DeformKeyframeOverlay = lazy(() => import('./DeformKeyframeOverlay').then((m) => ({ default: m.DeformKeyframeOverlay })));
const SkeletonRigWindow = lazy(() => import('./SkeletonRigWindow').then((m) => ({ default: m.SkeletonRigWindow })));
const SkeletonRigOverlay = lazy(() => import('./SkeletonRigOverlay').then((m) => ({ default: m.SkeletonRigOverlay })));
const MotionBlurWindow = lazy(() => import('./MotionBlurWindow').then((m) => ({ default: m.MotionBlurWindow })));
import { buildAndStoreDeformAttachment, loadDeformMesh, rebuildPuppetWeightsAndStore } from '../engine/deformMeshAttachments';
import { bakeDeformFrames, rgbaToCanvas } from '../engine/deformBake';
import { buildAndStoreRigSkin, getCachedRigSkin, recomputeAndStoreRigSkinWeights } from '../engine/rigSkinAttachments';
import { bakeRigFrames } from '../engine/rigBake';
import { accumulateSubframes, resolveFrameMotionBlurAccumulation } from '../engine/motionBlurExport';
import type { RigToolMode, RigWeightBrushState } from './SkeletonRigWindow';
const LayerFilterDialog = lazy(() => import('./LayerFilterDialog').then((m) => ({ default: m.LayerFilterDialog })));
const AdjustmentLayerDialog = lazy(() => import('./AdjustmentLayerDialog').then((m) => ({ default: m.AdjustmentLayerDialog })));
const LayerAlignWindow = lazy(() => import('./LayerAlignWindow'));
const ColorCurvesModal = lazy(() => import('./ColorCurvesModal').then((m) => ({ default: m.ColorCurvesModal })));
const GradientMapModal = lazy(() => import('./GradientMapModal').then((m) => ({ default: m.GradientMapModal })));
const ColorReferenceModal = lazy(() => import('./ColorReferenceModal').then((m) => ({ default: m.ColorReferenceModal })));
const ColorRangeDialog = lazy(() => import('./ColorRangeDialog').then((m) => ({ default: m.ColorRangeDialog })));
const SubViewPanel = lazy(() => import('./SubViewPanel').then((m) => ({ default: m.SubViewPanel })));
const AutoActionsPanel = lazy(() => import('./AutoActionsPanel').then((m) => ({ default: m.AutoActionsPanel })));

type CanvasSizeStep = NonNullable<ScopedUndoOp['canvasSize']> & {
  convertToFixed?: boolean;
  restoreInfinite?: Awaited<ReturnType<typeof ApiService.captureInfiniteCanvas>>;
};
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
/** Longest side of a cut's automatic picture: sharp on a card and on an A4 sheet */
const STORYBOARD_PICTURE_SIDE = 720;
/** After a draft preview shows, the full one starts if the settings stay put this long */
const FILTER_DRAFT_SETTLE_MS = 100;

type FilterLayerItem = NonNullable<ReturnType<LayerManager['getLayerItem']>>;
/** A finished full-size filter preview of one layer, kept for Apply (see filterResultRef) */
type FilterPreviewResult = {
  item: FilterLayerItem;
  version: number;
  key: string;
  mask: Uint8Array | null | undefined;
  alphaLocked: boolean;
  area: FilterArea;
  /** Covers area.input */
  source: FilterSource;
  /** Covers area.rect */
  output: Uint8Array;
};
/** Touch screens (phones, tablets) are slower: their draft previews start on smaller layers */
/** A plugin's filter says which plugin stopped and why; the built-in ones have one message */
function filterFailure(error: unknown, t: Translations) {
  if (!(error instanceof PluginFilterError)) return t.filters.failed;
  return (error.tooLarge ? t.filters.pluginTooLarge : t.filters.pluginFailed)
    .replace('{name}', error.pluginName).replace('{reason}', error.reason);
}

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

export interface CanvasProjectAccess {
  getContentBounds?: () => WorldRect | null;
  getInfiniteExportFrame?: () => InfiniteExportFrame | null;
  renderRegionCanvas?: (region: WorldRect, transparent: boolean) => HTMLCanvasElement;
  canvasId: string;
  ready: boolean;
  readLayers: () => Promise<LayerCanvasItem[]>;
  readExportLayers: () => LayerModel[];
  readLayerTiles: (layerId: string) => Promise<TileData[]>;
  getLayerVersions?: () => Record<string, number>;
  readLayerCroppedPixels: (layerId: string) => Promise<CroppedLayerPixels | null>;
  readVectorStrokes: (layerId: string) => VectorStroke[] | undefined;
  renderPreviewDataUrl: (maxSide?: number) => Promise<string | null>;
  renderFlatCompositeCanvas?: (includeBg: boolean, onProgress?: (fraction: number) => void) => Promise<HTMLCanvasElement | null>;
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

export type { CanvasCommandPaletteBridge } from './workspace/useCommandPaletteBridge';

type MergeLayerCreation = NonNullable<ScopedUndoOp['layerCreated']> & { mergeSelection?: boolean };

interface CanvasWorkspaceProps {
  canvas: CanvasModel | null;
  wrapAroundEnabled?: boolean;
  onToggleWrapAround?: () => void;
  activeLayer: LayerModel | null;
  layers: LayerModel[];
  layersLoaded: boolean;
  onCanvasResized?: (width: number, height: number, dpi?: number, unit?: CanvasUnit, canvasMode?: CanvasMode) => void;
  onUpdateCanvasBgColor?: (bgColor: string) => void | Promise<void>;
  /** External videos of a .clip that was just opened */
  /** A canvas just opened from a file with an animation in it */
  animatedFileId?: string | null;
  onTimelineShown?: () => void;
  clipVideos?: PendingClipVideos | null;
  onClipVideosDone?: () => void;
  /** Small composite preview of the canvas, for the canvas switcher */
  onCanvasThumbnail?: (canvasId: string, dataUrl: string) => void;
  onOpenSettings?: (tab?: string) => void;
  hasInviteLink?: boolean;
  onboardingModalOpen?: boolean;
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
    extra?: { meta?: LayerMeta | null; select?: boolean; belowLayerId?: string; autoClip?: boolean; asPlaced?: boolean }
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

/** Tools where holding Alt turns into a temporary eyedropper (Alt has no other meaning for them) */
const ALT_EYEDROPPER_TOOLS = new Set<ToolType>(['brush', 'pencil', 'eraser', 'blur', 'smudge', 'bucket', 'smart_fill', 'paint_unfilled', 'vector_pen']);

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  canvas,
  wrapAroundEnabled = false,
  onToggleWrapAround,
  activeLayer,
  layers,
  layersLoaded,
  onCanvasResized,
  onUpdateCanvasBgColor,
  animatedFileId,
  onTimelineShown,
  clipVideos,
  onClipVideosDone,
  onCanvasThumbnail,
  onOpenSettings,
  hasInviteLink = false,
  onboardingModalOpen = false,
  onCanvasDirty,
  resizeRequest = 0,
  importImagesRequest = null,
  onRegisterPluginAccess,
  onRegisterCommandPaletteBridge,
  onActivePluginToolChange,
  onRequestCreateMyLayer,
  onSelectLayer,
  onCreateLayer: sendCreateLayer,
  onToggleLock: sendToggleLock,
  onToggleVisibility: sendToggleVisibility,
  onDeleteLayer,
  onReleaseLayer,
  onClaimLayer,
  onTransferLayer,
  roomMembers = [],
  folderAccess,
  onReorderLayer: sendLayerOrder,
  onUpdateLayerProps: sendProps,
  onRegisterGetLayerCanvases,
  onRegisterBakeScreentone,
  onRegisterRecordLayerCreation,
  onQuickEnterCanvas,
  onQuickCreateCanvas,
  onOpenChat,
  onOpenAuth,
  onThumbnailsChange,
}) => {
  noteRender('CanvasWorkspace');
  const { isGuest, user } = useAuth();

  const {
    members,
    roomHighColorDepthEditable,
    emitCursor,
    emitPreviewDab,
    commitOp: emitOp,
    commitTilePatch: emitTilePatch,
    takeBroadcastOps,
    subscribeOps,
    subscribePreviewDabs,
    getLatestSeq,
    getTileOrder,
    subscribeOwnOpSeq,
    canvasResizedEvent,
    stickers,
    updateSticker,
    removeSticker,
    voiceState,
    leaveVoice,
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
  const isInfiniteCanvas = canvas?.canvasMode === 'infinite';
  const [infiniteGridVisible, setInfiniteGridVisible] = useState(true);
  const { store: frameStore, save: saveLocalFrame } = useInfiniteExportFrame(
    canvas?.id, (canvas as (CanvasModel & { exportFrame?: InfiniteExportFrame | null }) | null)?.exportFrame,
  );
  const exportFrame = frameStore.frame;
  const saveFrame = (frame: InfiniteExportFrame | null) => {
    if (!canvas) return;
    saveLocalFrame(frame);
    onCanvasDirty?.(canvas.id);
    if (isOffline) void OfflineSessionStore.updateCanvas(canvas.id, { exportFrame: frame }).catch(() => warn(t.infiniteCanvas.failed));
  };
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
  // Whoever changes a file object is the one who sends the others its new pixels
  const sendLayerProps = useMemo(() => sendProps && ((...[layerId, props]: Parameters<typeof sendProps>) => {
    if (props.meta?.live) liveLayersRef.current?.fileObject.claim(layerId, props.meta);
    return sendProps(layerId, props);
  }), [sendProps]);
  /** A painter in someone else's room works at the size the host chose */
  const canResizeCanvas = isP2PRoomActive ? p2pRoom.role === 'host' : isOffline || isAdmin;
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
    const onion = document.createElement('div');
    align.className = 'contents';
    filters.className = 'contents';
    onion.className = 'contents';
    const celStudio = document.createElement('div');
    celStudio.className = 'contents';
    return { align, filters, onion, celStudio };
  });
  const railRight = !isTouchCanvasMode && dockLayout.railSide === 'right';
  const [mobileSheet, setMobileSheet] = useState<MobilePanelDef['id'] | null>(null);
  const touchFloats = useTouchFloats();
  const [toolPopover, setToolPopover] = useState<{
    target: ToolPopoverTarget; anchor: HTMLElement; initialTab?: ToolPopoverTabId;
  } | null>(null);
  const closeToolPopover = useCallback(() => setToolPopover(null), []);
  const openMobileSheet = (id: MobilePanelDef['id']) => {
    closeToolPopover();
    if (id !== 'toolPicker' && touchFloats.includes(id)) {
      // Already out as a window or ball: bring that one up instead of a second copy in the drawer
      if (dockLayout.panels[id].visible) {
        setMobileSheet(null);
        dockActions.activate(id);
        return;
      }
      forgetTouchFloat(id);
    }
    for (const other of ['members', 'oplog', 'subView', 'autoActions', 'mirrorView', 'history'] as const) {
      if (other === id && other !== 'members' && other !== 'oplog') dockActions.show(other);
      else if (dockLayout.panels[other].visible && !touchFloats.includes(other)) dockActions.hide(other);
    }
    setMobileSheet(id);
  };
  const closeMobileSheet = () => {
    if (mobileSheet === 'members' || mobileSheet === 'oplog' || mobileSheet === 'subView' || mobileSheet === 'autoActions'
      || mobileSheet === 'mirrorView' || mobileSheet === 'history') dockActions.hide(mobileSheet);
    setMobileSheet(null);
  };
  const openToolPopover = (target: ToolPopoverTarget, anchor: HTMLElement, initialTab?: ToolPopoverTabId) => {
    if (getToolPopoverMode() === 'off') return;
    if (mobileSheet) closeMobileSheet();
    // A long press may already have switched tools in this event, before React renders.
    const tool = currentToolRef.current;
    if (!isToolPopoverPanelTarget(target) && tool !== target && !(target === 'brush' && tool === 'pencil')) {
      handleSelectTool(target);
    }
    setToolPopover({ target, anchor, initialTab });
  };
  const toggleBrushPicker = (anchor: HTMLElement) => {
    if (getToolPopoverMode() === 'off') return;
    if (toolPopover?.target === 'brush') closeToolPopover();
    else openToolPopover('brush', anchor, 'brushes');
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
    if (membersPanelVisible && !touchFloats.includes('members')) setMobileSheet('members');
    else setMobileSheet((curr) => (curr === 'members' ? null : curr));
  }, [isTouchCanvasMode, membersPanelVisible, touchFloats]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (oplogPanelVisible && !touchFloats.includes('oplog')) setMobileSheet('oplog');
    else setMobileSheet((curr) => (curr === 'oplog' ? null : curr));
  }, [isTouchCanvasMode, oplogPanelVisible, touchFloats]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (subViewPanelVisible && !touchFloats.includes('subView')) setMobileSheet('subView');
    else setMobileSheet((curr) => (curr === 'subView' ? null : curr));
  }, [isTouchCanvasMode, subViewPanelVisible, touchFloats]);
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (autoActionsPanelVisible && !touchFloats.includes('autoActions')) setMobileSheet('autoActions');
    else setMobileSheet((curr) => (curr === 'autoActions' ? null : curr));
  }, [isTouchCanvasMode, autoActionsPanelVisible, touchFloats]);
  const historyPanelVisible = dockLayout.panels.history.visible;
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (historyPanelVisible && !touchFloats.includes('history')) setMobileSheet('history');
    else setMobileSheet((curr) => (curr === 'history' ? null : curr));
  }, [isTouchCanvasMode, historyPanelVisible, touchFloats]);
  const mirrorViewPanelVisible = dockLayout.panels.mirrorView.visible;
  useEffect(() => {
    if (!isTouchCanvasMode) return;
    if (mirrorViewPanelVisible && !touchFloats.includes('mirrorView')) setMobileSheet('mirrorView');
    else setMobileSheet((curr) => (curr === 'mirrorView' ? null : curr));
  }, [isTouchCanvasMode, mirrorViewPanelVisible, touchFloats]);

  const workspaceRef = useRef<HTMLDivElement>(null);
  const hasCanvas = Boolean(canvas);
  useLayoutEffect(() => {
    if (hasCanvas && workspaceRef.current) return playWorkspaceEntrance(workspaceRef.current);
  }, [hasCanvas]);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasMountRef = useRef<HTMLDivElement>(null);
  const colorViewState = useColorViewState();
  const grayscaleView = colorViewState.mode === 'grayscale';
  const pixiAppRef = useRef<Application | null>(null);
  const viewportRef = useRef<CanvasViewport | null>(null);
  const wheelZoomRef = useRef<ReturnType<typeof createSmoothZoomController> | null>(null);
  const layerManagerRef = useRef<LayerManager | null>(null);
  const [degradedCanvasId, setDegradedCanvasId] = useState<string | null>(null);
  const highDepthLocked = canvas?.colorDepth === 16 && !isOffline &&
    (degradedCanvasId === canvas.id || roomHighColorDepthEditable === false);
  const highDepthLockedRef = useRef(highDepthLocked);
  highDepthLockedRef.current = highDepthLocked;
  const wrapAroundRef = useRef(wrapAroundEnabled);
  const toggleWrapAroundRef = useRef(onToggleWrapAround);
  toggleWrapAroundRef.current = onToggleWrapAround;
  const brushRendererRef = useRef<BrushRenderer | null>(null);
  const strokePipelineRef = useRef<StrokePipeline | null>(null);
  const [activeQuickShape, setActiveQuickShape] = useState<QuickShapeCandidate | null>(null);
  const [quickShapeInfo, setQuickShapeInfo] = useState<QuickShapeEditInfo | null>(null);
  const remoteQuickShapePreviews = useRef(new Map<string, { received?: number; shown?: number; committed?: number }>());
  const tileEngineRef = useRef<TileEngine | null>(null);
  const undoByCanvasRef = useRef(new Map<string, ScopedUndoManager>());
  const selectionEngineRef = useRef<SelectionEngine | null>(null);
  const webglFilterEngineRef = useRef<WebGLFilterEngine | null>(null);
  const vectorEngineRef = useRef<VectorEngine | null>(null);
  const lastReplayedCanvasIdRef = useRef<string | null>(null);
  /** 第四批 即時圖層 (clone / transform / fill / linked image), set once its hook is created below */
  const liveLayersRef = useRef<ReturnType<typeof useLiveLayers> | null>(null);
  const videoObjectsRef = useRef<ReturnType<typeof useVideoObjects> | null>(null);
  const videoPictureRef = useRef<(() => void) | null>(null);
  const [isEngineReady, setIsEngineReady] = useState<boolean>(false);
  const [isCanvasPresented, setIsCanvasPresented] = useState(false);
  const requestRenderRef = useRef<() => void>(() => pixiAppRef.current?.render());
  const navigatorSubsRef = useRef(new Set<() => void>());
  const splitViewSubsRef = useRef(new Set<() => void>());
  const subscribeNavigatorTick = useCallback((refresh: () => void) => {
    navigatorSubsRef.current.add(refresh);
    return () => { navigatorSubsRef.current.delete(refresh); };
  }, []);
  const subscribeSplitViewTick = useCallback((refresh: () => void) => {
    splitViewSubsRef.current.add(refresh);
    return () => { splitViewSubsRef.current.delete(refresh); };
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
  const readContentBounds = useCallback(() => layerManagerRef.current?.getContentBounds() ?? null, []);
  const navigatorBounds = useMemo(() => isInfiniteCanvas && isCanvasPresented ? readContentBounds() : null,
    [isInfiniteCanvas, isCanvasPresented, canvas?.id, readContentBounds]);
  const renderNavigatorPreview = useCallback((target: HTMLCanvasElement, maxSide: number, options?: { paper?: boolean }) =>
    layerManagerRef.current?.renderNavigatorPreview(target, maxSide, options) ?? false, []);
  const renderViewportRegion = useCallback((target: HTMLCanvasElement, region: { x: number; y: number; w: number; h: number }, options?: { paper?: boolean; includePreview?: boolean }) =>
    layerManagerRef.current?.renderViewportRegion(target, region, options) ?? false, []);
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
  /** A file is loading behind the progress window: redrawing the half-loaded stack each frame only slows it down */
  const holdStageRef = useRef(false);
  const prepareLayerViewRef = useRef<(() => void) | null>(null);
  const presentCanvas = useCallback(() => {
    holdStageRef.current = false;
    if (prepareLayerViewRef.current) prepareLayerViewRef.current();
    else layerManagerRef.current?.refreshWrapAroundView();
    pixiAppRef.current?.render();
    requestRenderRef.current?.();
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

  const retryWebglRecovery = useCallback(() => {
    setWebglRecoveryState('restoring');
    setEngineAttempt((attempt) => attempt + 1);
  }, []);

  // Leaving the app: a snapped shape still being adjusted is not part of the artwork yet, and a phone may
  // close the app in the background without a word. Runs before the writes are flushed (see App).
  useEffect(() => {
    const keep = () => { strokePipelineRef.current?.commitQuickShapeEdit(); };
    const hidden = () => { if (document.hidden) keep(); };
    document.addEventListener('visibilitychange', hidden, true);
    window.addEventListener('lumina-app-pause', keep, true);
    return () => {
      document.removeEventListener('visibilitychange', hidden, true);
      window.removeEventListener('lumina-app-pause', keep, true);
    };
  }, []);

  useEffect(() => {
    if (webglRecoveryState !== 'failed') return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') retryWebglRecovery();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [webglRecoveryState, retryWebglRecovery]);

  // References to keep callbacks fresh and avoid stale closures
  const activeLayerRef = useRef(activeLayer);
  activeLayerRef.current = activeLayer;
  const userRef = useRef(user);
  userRef.current = user;
  const brushPropsRef = useRef<BrushProperties | null>(null);
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const syncChangedLayerVersionsRef = useRef<() => void>(() => {});
  useEffect(() => {
    syncChangedLayerVersionsRef.current();
  }, [layers]);
  const [selectedLayerIds, setSelectedLayerIds] = useState<Set<string>>(new Set());
  const selectedLayerIdsRef = useRef(selectedLayerIds);
  selectedLayerIdsRef.current = selectedLayerIds;
  const [adjustmentEditor, setAdjustmentEditor] = useState<{
    layer: LayerModel; sequence: number; open: boolean;
    targetWindow: (Window & typeof globalThis) | null;
    editedDraft: { current: LayerAdjustment | null };
    /** Timeline frame when the window opened: where a keyframe goes */
    frame: number;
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
    const fallback = isOffline ? (canvas as { paperVisible?: boolean } | null)?.paperVisible : undefined;
    return { key: colorPreferencesKey, values: readLayerColorPreferences(isOffline, saved, fallback) };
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
      if (canvas) recordPaper(canvas.bgColor, color);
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
  // Light table (透光台): reference cels this viewer picked, per canvas (like onion skin, never in the file)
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
    const { ghosts } = celScopeStore.get();
    if (ghosts?.size) {
      const onion = animEngineRef.current?.getOnionSkinConfig();
      const colour = (hex: string | undefined, fallback: number) => parseInt((hex ?? '').replace('#', ''), 16) || fallback;
      const before = colour(onion?.prevColor, 0xef4444), after = colour(onion?.nextColor, 0x22c55e);
      return {
        // Stacked together they cover about half of the cel being edited, however many there are
        opacity: Math.max(0.14, 1 - 0.45 ** (1 / ghosts.size)), ids: new Set(ghosts.keys()),
        items: new Map<string, LightTableDisplayItem>([...ghosts].map(([id, side]) => [id, { opacity: 1, tint: side === 'before' ? before : after }])),
      };
    }
    if (!state.enabled || !folderId) return null;
    const entries = celEntriesOf(ls, folderId);
    const ids = lightIdsFor(state, folderId, celLayerOf(entries[entryIndexAt(entries, time)]));
    if (!ids.size) return null;
    const cw = canvas?.width ?? 0;
    const ch = canvas?.height ?? 0;
    const items = new Map<string, LightTableDisplayItem>();
    for (const id of ids) {
      const tr = getLightTableTransform(state, id);
      const affine = lightTableTransformToAffine(tr, cw, ch, lightTableTransformsEnabled(state));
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
  /** Which tab the onion skin & light table window shows */
  const [animRefTab, setAnimRefTab] = useState<AnimReferenceTab>('light');
  /** The floating playback panel (播放面板) */
  const [playbackWindowOpen, setPlaybackWindowOpen] = useState(false);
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
  const [subtitleWindowOpen, setSubtitleWindowOpen] = useState(false);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioSolo, setStudioSolo] = useState(false);
  const soloRef = useRef(false);
  soloRef.current = studioOpen && studioSolo;
  const [exposure, setExposure] = useState(1);
  const sequenceInput = useRef<HTMLInputElement>(null);
  const pickSequence = () => sequenceInput.current?.click();
  const [xsheetOpen, setXsheetOpen] = useState(false);
  const [deformWindowOpen, setDeformWindowOpen] = useState(false);
  const [deformAddPinMode, setDeformAddPinMode] = useState(false);
  const [deformSelectedPinId, setDeformSelectedPinId] = useState<string | null>(null);
  const deformPinSessionRef = useRef(0);
  const deformPinEditsRef = useRef(new Map<string, Promise<void>>());
  const [rigWindowOpen, setRigWindowOpen] = useState(false);
  const [motionBlurWindowOpen, setMotionBlurWindowOpen] = useState(false);
  const [rigMode, setRigMode] = useState<RigToolMode>('pose');
  const [rigSelectedBoneId, setRigSelectedBoneId] = useState<string | null>(null);
  const [rigWeightBrush, setRigWeightBrush] = useState<RigWeightBrushState>({ mode: 'add', radius: 48, strength: 0.7, targetLayerId: null });
  const [deformShapeChangedIds, setDeformShapeChangedIds] = useState<Set<string>>(() => new Set());
  const [deformBakeProgress, setDeformBakeProgress] = useState<{ current: number; total: number } | null>(null);
  const [rigBakeProgress, setRigBakeProgress] = useState<{ current: number; total: number } | null>(null);
  const spacingOpen = useSpacingChart().open !== null;
  const celColorOpen = useCelColorStore().folderId !== null;
  const celColorRef = useRef<CelColorOps | null>(null);
  const inbetweenOpen = useInbetweenStore().on;
  const foilLookOpen = useFoilLook();
  const inbetweenRef = useRef<InbetweenOps | null>(null);
  const [storyboardDoc, setStoryboardDoc] = useState<StoryboardDocument>(() =>
    createEmptyStoryboard(24, canvas?.title || ''),
  );
  const storyboardDocRef = useRef(storyboardDoc);
  storyboardDocRef.current = storyboardDoc;
  const [storyboardCaptureTarget, setStoryboardCaptureTarget] = useState<{
    cutId: string; cutLabel: string; aspectSpec?: StoryboardAspectSpec;
  } | null>(null);
  useEffect(() => {
    setStoryboardCaptureTarget(null);
    const activeCanvasId = canvas?.id;
    const activeCanvasTitle = canvas?.title || '';
    if (!activeCanvasId) return;
    let active = true;
    const defaultFps = timelineFps(layersRef.current, currentShotIdRef.current);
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
  const applyStoryboardDocLocally = useCallback(
    (next: StoryboardDocument) => {
      storyboardDocRef.current = next;
      setStoryboardDoc(next);
      if (canvas?.id) void StoryboardStore.save(canvas.id, next);
    },
    [canvas?.id],
  );
  const updateStoryboardDoc = (next: StoryboardDocument) => {
    const prev = storyboardDocRef.current;
    // Avoid serializing thumbnail data on every keystroke. Ignore timestamp-only edits.
    if (prev === next || (prev.title === next.title && prev.fps === next.fps &&
      prev.pdfImageFitMode === next.pdfImageFitMode && JSON.stringify(prev.aspectSpec) === JSON.stringify(next.aspectSpec) &&
      prev.cuts.length === next.cuts.length && prev.cuts.every((cut, index) => {
        const after = next.cuts[index];
        return cut === after || (Object.keys({ ...cut, ...after }) as (keyof typeof cut)[])
          .every(key => key === 'updatedAt' || cut[key] === after[key]);
      }))) return;
    applyStoryboardDocLocally(next);
    scopedUndoRef.current.push({
      opId: `sb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId: '', opType: 'STORYBOARD', storyboard: { before: prev, after: next },
      beforeTiles: [], afterTiles: [], timestamp: Date.now(), desc: 'Storyboard',
    });
    updateUndoRedoState();
  };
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
  const subtitleLayers = useMemo(() => layers.filter(isSubtitleLayer), [layers]);
  audioLayersRef.current = audioLayers;
  const isAudioLayerActiveInCurrentViewRef = useRef<(layer: LayerModel) => boolean>(() => false);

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

  const setCameraPreviewMode = useCallback((update: React.SetStateAction<boolean>) => {
    const next = typeof update === 'function' ? update(cameraPreviewActiveRef.current) : update;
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
  // 多鏡頭專案: the shot this viewer is on; the layer panel, timeline and picture only see it
  const shotPref = useSyncExternalStore(subscribeCurrentShot, () => loadCurrentShot(canvas?.id));
  const shotFolders = useMemo(() => shotFoldersOf(layers), [layers]);
  // 多頁作品 shows its pages the same way: one at a time
  const soloFolders = useMemo(() => soloFoldersOf(layers), [layers]);
  const currentShotId = soloFolders.length ? resolveCurrentShot(layers, shotPref) : null;
  const currentShotIdRef = useRef(currentShotId);
  currentShotIdRef.current = currentShotId;
  const shotLayers = useMemo(() => (currentShotId ? layersInShot(layers, currentShotId) : layers), [layers, currentShotId]);
  /**
   * What this viewer's screen shows: the personal eyes, and in every animation folder the cel at
   * the current frame (the edited folder plus onion skin). `time` renders one frame for export;
   * `only` keeps just those animation folders (solo / team export).
   */
  // The keyframed layer being drawn on (set below once the tool and the timeline are known)
  const originalEditRef = useRef<string | null>(null);
  const liveKeyframePreviewRef = useRef<{ layerId: string; frame: number; evaluated: EvaluatedTransform } | null>(null);
  const displayLayersFor = (ls: LayerModel[], opts: { personal?: boolean; time?: number; only?: Set<string> | null; shot?: string | null; subframeAccumulating?: boolean; disableMotionBlur?: boolean } = {}) => {
    const vis = localVisibilityRef.current;
    let local = opts.personal === false ? ls : ls.map((l) => (l.id in vis ? { ...l, isVisible: vis[l.id] } : l));
    const shotId = opts.shot ?? currentShotIdRef.current;
    local = hideOtherShots(local, shotId);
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
        only: opts.only ?? (!exporting && soloRef.current && animTimelineOpenRef.current && animFolderIdRef.current ? new Set([animFolderIdRef.current]) : null),
        light: aids ? lightViewFor(local, engine.getTime()) : null,
        // Out-of-Pegs: onion-skin drawings this viewer moved off their pegs
        pegs: aids ? pegTransformsFor(lightTableRef.current, canvas?.width ?? 0, canvas?.height ?? 0) : null,
        // Drawing on a keyframed layer: shown where it is drawn (never in playback or in files)
        original: !exporting && !engine?.getIsPlaying() ? originalEditRef.current : null,
        fps: timelineFps(ls, shotId),
        shared3DLens: scene3dStore.sharedLens((_lid, sc) => sc.linkRuler),
        exporting,
        subframeAccumulating: Boolean(opts.subframeAccumulating),
        disableMotionBlur: Boolean(opts.disableMotionBlur),
      },
      canvas?.width ?? 0,
      canvas?.height ?? 0
    );
  };
  const displayLayersRef = useRef(layers);
  // Ordinary paintings have no time-dependent display state. Keep animation, video,
  // camera and live transform previews on the frame-by-frame path.
  const staticDisplay = useMemo(() => {
    if (layers.some(l => isAnimationFolder(l) || videoOf(l) || l.meta?.camera || l.meta?.vectorShapeKeys?.length || l.meta?.keyframes?.length ||
      l.meta?.adjustmentKeys?.length || l.meta?.depth?.z || l.meta?.deformAnim?.enabled ||
      l.meta?.rig?.enabled || l.meta?.motionBlur?.enabled || l.meta?.motionBlur?.ghosting?.enabled)) return null;
    const visible = Object.keys(localVisibility).length
      ? layers.map(l => l.id in localVisibility ? { ...l, isVisible: localVisibility[l.id] } : l) : layers;
    return hideOtherShots(visible, currentShotId);
  }, [layers, localVisibility, currentShotId]);
  displayLayersRef.current = staticDisplay && !liveKeyframePreviewRef.current ? staticDisplay : displayLayersFor(layers);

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
      void lm.getCanvasThumbnailAsync(480).then((url) => {
        if (!isCurrent()) return;
        if (busy() || lm.getVisibleCompositeVersion() !== version) scheduleCanvasThumbnail();
        else if (url) onCanvasThumbnailRef.current?.(canvasId, url);
      });
    }, 600);
  }, [canvas?.id]);

  // 關閉視窗或卸載畫布時若有尚未落地的縮圖更新，立即同步擷取一次
  useEffect(() => {
    const flushNow = () => {
      if (!canvasThumbTimerRef.current) return;
      clearTimeout(canvasThumbTimerRef.current);
      canvasThumbTimerRef.current = null;
      const lm = layerManagerRef.current;
      const canvasId = canvas?.id;
      if (!lm || !canvasId) return;
      const url = lm.getCanvasThumbnail(480);
      if (url) onCanvasThumbnailRef.current?.(canvasId, url);
    };
    window.addEventListener('pagehide', flushNow);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      flushNow();
    };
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
  const wantThumbnail = useCallback((id: string, side: number) => {
    const thumb = layerManagerRef.current?.wantThumbnail(id, side);
    if (thumb) publishThumbnail(id, thumb);
  }, [publishThumbnail]);
  const requestLayerPanelThumbnail = useCallback((id: string) => {
    if (isReplayingRef.current) return;
    const thumb = layerManagerRef.current?.getLayerThumbnail(id, 64, false, true);
    if (thumb) publishThumbnail(id, thumb);
  }, [publishThumbnail]);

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
  /** Applied from a painter directly, not seen from the server yet: client op id → layer */
  const unconfirmedDirectOpsRef = useRef<Map<string, string>>(new Map());
  const rememberOpId = (set: Set<string>, id: string) => {
    set.add(id);
    if (set.size > 500) {
      const first = set.values().next().value;
      if (first !== undefined) set.delete(first);
    }
  };
  useEffect(() => {
    recentLocalCommitsRef.current = [];
    tileOrderRef.current = null;
    pendingRecoveryOpsRef.current = [];
    localClientOpsRef.current.clear();
    appliedClientOpsRef.current.clear();
    appliedVectorOpsRef.current.clear();
    appliedFootprintOpsRef.current.clear();
    speculativeConcurrencyOpsRef.current.clear();
    unconfirmedDirectOpsRef.current.clear();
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

  // In a room that merges edits made at once: the own edits it has not confirmed, and per layer the last edit in
  // the room's order that is on screen
  const tileOrderRef = useRef<{
    room: string; canvasId: string; baseSeq: number; shown: Map<string, number>; edits: UnconfirmedTileEdits;
  } | null>(null);
  const tileOrder = () => {
    const order = getTileOrder(canvas?.id);
    if (!order || !canvas) return tileOrderRef.current = null;
    const current = tileOrderRef.current;
    if (current?.room === order.room && current.canvasId === canvas.id) return current;
    return tileOrderRef.current = { ...order, canvasId: canvas.id, shown: new Map(), edits: new UnconfirmedTileEdits() };
  };
  const shownSeq = (order: NonNullable<ReturnType<typeof tileOrder>>, layerId: string) => Math.max(
    order.baseSeq, order.shown.get(layerId) ?? 0,
    // A direct room counts apart from the stored canvas
    OfflineSessionStore.isOfflineCanvas(order.canvasId) ? 0 : replayedSeqRef.current,
  );
  /** The tiles before the edit that is being committed, if that is what this undo step holds */
  const tilesBefore = (tiles: readonly TileData[], step: ScopedUndoOp | undefined) =>
    step?.beforeTiles?.length && tiles.every((tile) => step.afterTiles.includes(tile)) ? step.beforeTiles : undefined;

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
  const commitOp = (layerId: string, opType: string, payload: unknown, alreadySynced = false, explicitBefore?: TileData[]) => {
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
    const room = tileOrder();
    const baseSeq = room ? shownSeq(room, layerId) : (typeof pObj?.baseSeq === 'number' ? pObj.baseSeq : getLatestSeq());
    const tiles = Array.isArray(pObj?.tiles) ? (pObj!.tiles as TileData[]) : null;
    if (tiles?.length) liveLayersRef.current?.noteTiles(layerId, tiles);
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
    const before = room && tiles ? explicitBefore ?? tilesBefore(tiles, scopedUndoRef.current.peekLatestForLayer(layerId)) : undefined;
    if (room && tiles?.length) room.edits.add(layerId, clientOpId, before, tiles, pObj?.isUndo === true);
    emitOp(layerId, opType, pObj ? { ...pObj, ...layerMeta, baseSeq, clientOpId } : payload, before);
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
    const room = tileOrder();
    const baseSeq = room ? shownSeq(room, layerId) : getLatestSeq();
    if (tiles?.length) liveLayersRef.current?.noteTiles(layerId, tiles);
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
    const before = room ? explicitBeforeTiles ?? tilesBefore(tiles, scopedUndoRef.current.peekLatestForLayer(layerId)) : undefined;
    if (room && tiles?.length) room.edits.add(layerId, clientOpId, before, tiles, isUndo);
    emitTilePatch(layerId, tiles, isUndo, actionDesc, {
      baseSeq,
      clientOpId,
      before,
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
  const [isColorRefOpen, setIsColorRefOpen] = useState<boolean>(false);
  const [isColorRangeOpen, setIsColorRangeOpen] = useState<boolean>(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [cleanup, setCleanup] = useState<{
    id: string; canvasId: string; name: string; hasSelection: boolean;
    batch?: CleanupBatchControls; startFolder:boolean; sampleSource:LineSampleSource;
    read: (full: boolean, params: SketchCleanupParams) => Promise<CleanupSource>;
    preview: (source: CleanupSource, pixels: Uint8Array) => void;
    apply: (result: CleanupResult, params: SketchCleanupParams) => Promise<void>;
    clear: () => void;
  } | null>(null);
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
    /** Each layer's sprite shows a texture that is the layer with `rect` filtered */
    | { kind: 'layers'; rect: Rect; entries: Array<{ item: FilterLayerItem; texture: RenderTexture }> }
    | { kind: 'overlay'; texture: RenderTexture; rect?: Rect; beforePixels?: Uint8Array; before?: RenderTexture }
    | null
  >(null);
  /**
   * The layers' (or visible composite's) pixels as read for the last preview, kept while their
   * versions show nothing has changed since: the next preview skips reading back from the GPU.
   */
  const filterSourceRef = useRef<
    | { kind: 'layers'; input: Rect; mask: Uint8Array | null | undefined; entries: Array<{ item: FilterLayerItem; version: number; source: FilterSource }> }
    | { kind: 'composite'; input: Rect; mask: Uint8Array | null | undefined; version: string; includeBg: boolean; source: FilterSource }
    | null
  >(null);
  /**
   * The last full-size preview of a layer filter (not a draft): Apply with the same settings uses it
   * instead of working the filter out a second time (a big blur took as long again).
   */
  const filterResultRef = useRef<FilterPreviewResult[]>([]);

  // Tools & Properties State
  const [currentTool, setCurrentTool] = useState<ToolType>('brush');
  const subToolState = useSubToolStore();
  const applyingSubToolRef = useRef(false);
  const restoredSubToolRef = useRef(false);
  const [appliedSubToolId, setAppliedSubToolId] = useState<SubToolId | null>(null);
  const currentToolRef = useRef(currentTool);
  currentToolRef.current = currentTool;
  // After a pick the eyedropper goes back to the tool it was chosen from (not always the brush)
  const toolBeforeEyedropperRef = useRef<ToolType>('brush');
  // Holding Alt: a temporary eyedropper; releasing Alt returns to this tool
  const altEyedropperBackRef = useRef<ToolType | null>(null);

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

  useLayoutEffect(() => bindNavigatorZoomLimit(maxZoomForCanvas(canvas?.width, canvas?.height) * 100),
    [canvas?.width, canvas?.height]);

  const [isResizeModalOpen, setIsResizeModalOpen] = useState<boolean>(false);
  const openResize = () => (canResizeCanvas ? setIsResizeModalOpen(true) : warn(t.navbar.resizeNotYours, 3000));
  const resizeModalOpenRef = useRef<boolean>(false);
  resizeModalOpenRef.current = isResizeModalOpen;
  const lastSameSizeReloadAtRef = useRef<number>(0);
  const canvasNowRef = useRef(canvas);
  canvasNowRef.current = canvas;
  /** The engine is being made again at a new size */
  const resizingRef = useRef<Promise<void>>(Promise.resolve());
  const ownResizeRef = useRef({ width: 0, height: 0, at: 0 });
  useEffect(() => {
    // Another painter moved or cropped the picture: the older steps no longer lie where they were made
    if (!canvasResizedEvent) return;
    const own = ownResizeRef.current;
    if (own.width === canvasResizedEvent.width && own.height === canvasResizedEvent.height && Date.now() - own.at < 15_000) return;
    // This painter's own ruler lies on the picture too
    if (canvasResizedEvent.canvasId === canvasNowRef.current?.id) RulerManager.getInstance().moveOwn(canvasResizedEvent.offsetX ?? 0, canvasResizedEvent.offsetY ?? 0);
    if (!canvasResizedEvent.shifted) return;
    undoByCanvasRef.current.get(canvasResizedEvent.canvasId)?.clear();
    updateUndoRedoState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasResizedEvent]);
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
    setResizeBox(isInfiniteCanvas && frameStore.frame ? frameStore.frame : { x: 0, y: 0, width: canvas.width, height: canvas.height });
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
  // The library brush each brush tool last used is remembered across restarts
  const [selectedBrushId, setSelectedBrushId] = useState<string | null>(() => {
    offerStartBrush();
    return loadSelectedBrushPreset('brush');
  });
  const libraryBrushes = useSyncExternalStore(subscribeBrushLibrary, getBrushLibrary).brushes;
  const [isColorStudioOpen, setIsColorStudioOpen] = useState<boolean>(false);

  // Shape / gradient / vector-pen preview graphic (above the layers)
  const shapeGraphicRef = useRef<Graphics | null>(null);

  // Hand-drawn animation state
  const [isAnimationTimelineOpen, setIsAnimationTimelineOpen] = useState<boolean>(false);
  const layerOwnerNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const l of layers) if (l.ownerId) names[l.ownerId] = l.ownerDisplayName || '畫師';
    if (user) names[user.id] = `${user.displayName || user.username}（你）`;
    return names;
  }, [layers, user]);
  // 動畫模式 workspace: applying it opens the timeline and the onion skin window too
  useEffect(() => subscribeWorkspaceApplied((id) => {
    if (!TIMELINE_WORKSPACE_IDS.has(id)) return;
    setIsAnimationTimelineOpen(true);
    setAnimRefTab('onion');
    setLightWindowOpen(true);
  }), []);
  useEffect(() => {
    if (!animatedFileId || canvas?.id !== animatedFileId) return;
    setIsAnimationTimelineOpen(true);
    onTimelineShown?.();
  }, [animatedFileId, canvas?.id]);
  useEffect(() => {
    const onToggleTimeline = () => setIsAnimationTimelineOpen((v) => !v);
    window.addEventListener('atelier:toggle-timeline', onToggleTimeline);
    return () => window.removeEventListener('atelier:toggle-timeline', onToggleTimeline);
  }, []);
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
  const [forceOriginalEdit, setForceOriginalEdit] = useState(false);
  const [manualPreview, setManualPreview] = useState(false);
  useLayoutEffect(() => {
    setForceOriginalEdit(false);
    setManualPreview(false);
  }, [activeLayer?.id, rigWindowOpen, deformWindowOpen, rigMode, isAnimationTimelineOpen]);
  const { originalEditId, rigOrDeformInteractive } = resolveRigOriginalEditState({
    layerId: activeLayer?.id, moved: activeMovedByKeyframes && !activeLayer?.meta?.camera,
    originalTool: ORIGINAL_POSITION_TOOLS.has(currentTool),
    keyframeEditing: isAnimationTimelineOpen && keyframePanelOpen,
    rigOpen: isAnimationTimelineOpen && rigWindowOpen, build: rigMode === 'build',
    deformOpen: isAnimationTimelineOpen && deformWindowOpen, forceOriginalEdit, livePreview: manualPreview,
  });
  const previewLocked = rigOrDeformInteractive || manualPreview;
  const showEditChip = Boolean(originalEditId) || previewLocked || forceOriginalEdit;
  const blockCanvasPaintForOverlayRef = useRef(false);
  blockCanvasPaintForOverlayRef.current = previewLocked || lightCanvasDragMode || !!cleanup;
  originalEditRef.current = originalEditId;
  const animationByCanvasRef = useRef(new Map<string, AnimationEngine>());
  const [timelineState, setTimelineState] = useState<{ canvasId: string; engine: AnimationEngine } | null>(null);
  const animationEngine = timelineState?.canvasId === canvas?.id ? timelineState?.engine : undefined;
  animEngineRef.current = animationEngine ?? null;
  // Every animation folder is a track (top of the layer list first). The edited one holds the
  // active layer, else it is the last one edited, else the first.
  const lastAnimFolderRef = useRef<string | null>(null);
  // In a direct room this painter goes by another id than their account
  const madeByMe = (l: LayerModel) => (isP2PRoomActive
    ? madeInRoomBy(l, p2pStarSession.getLocalUserId(), p2pRoom.role === 'host') : isOffline || l.ownerId === user?.id);
  const animFolders = shotLayers.filter((layer) =>
    isAnimationFolder(layer) && (folderAccess.canAdd(layer) || madeByMe(layer) || layer.meta?.animation?.shared === true)
  ).sort((a, b) => b.sortOrder - a.sortOrder);
  const autoSwitchWorkspace = useAutoSwitchAnimationWorkspace();
  const checkedCanvas = useRef<string | null>(null);
  const [autoBreakInstance, setAutoBreakInstance] = useState(loadAutoBreakInstance);
  const [arcTrackerOpen, setArcTrackerOpen] = useState(false);
  const [arcMarking, setArcMarking] = useState(false);
  const [arcTracks, setArcTracks] = useState<ArcTrack[]>([]);
  useEffect(() => {
    checkedCanvas.current = null;
    setArcTrackerOpen(false);
    setArcMarking(false);
    setArcTracks([{ id: 'arc', name: '1', color: '#36cafa', visible: true, points: [] }]);
  }, [canvas?.id]);
  useEffect(() => {
    if (!canvas || !isCanvasPresented || checkedCanvas.current === canvas.id || !layers.some(isAnimationFolder)) return;
    checkedCanvas.current = canvas.id;
    if (autoSwitchWorkspace) {
      workspaceActions.apply('animation');
      setIsAnimationTimelineOpen(true);
    }
  }, [canvas?.id, layers, isCanvasPresented, autoSwitchWorkspace]);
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
  // Sorted by folder in one pass: looking through every layer once per track is slow with many tracks
  const animCelsByFolder = new Map(animFolders.map((f) => [f.id, [f]]));
  for (const l of layers) if (l.parentId) animCelsByFolder.get(l.parentId)?.push(l);
  const animTracks: AnimationTrack[] = animFolders.map((f) => ({
    folderId: f.id,
    name: f.name,
    ownerId: f.ownerId,
    shared: Boolean(f.meta?.animation?.shared),
    entries: celEntriesOf(animCelsByFolder.get(f.id)!, f.id),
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
  const animFps = useMemo(() => timelineFps(layers, currentShotId), [layers, currentShotId]);
  const animAutoLength = Math.min(MAX_TIMELINE_FRAMES, Math.max(keyedDrawingEnd(shotLayers), videosEnd(shotLayers, animFps), ...animTracks.map((t) => trackLength(t.entries))));
  const animSetLength = Number(animFolder?.meta?.animation?.length ?? animFolders.find((f) => f.meta?.animation?.length)?.meta?.animation?.length) || 0;
  const animTimelineLength = animSetLength > 0 ? Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(animSetLength))) : animAutoLength;
  // As the timeline shows them: a last cel that stays on reaches the end
  const animShownTracks = animTracks.map((t) => ({ ...t, entries: shownEntries(t.entries, animTimelineLength) }));
  const animTrackKey = animTracks
    .map((t) => `${t.folderId}:${t.shared}:${t.entries.map((e) => `${e.id}/${e.hold}${e.open ? '+' : ''}/${e.gapBefore ?? 0}/${e.clipBreak ? 1 : 0}/${e.ref ?? ''}`).join(',')}`)
    .join('|');


  // Ruler & Guidelines Modal
  const [isRulerModalOpen, setIsRulerModalOpen] = useState<boolean>(false);
  /** Opened from a panel window (the layers panel in its own window): the dialog shows there */
  const [rulerModalWindow, setRulerModalWindow] = useState<(Window & typeof globalThis) | null>(null);
  const openRulerModal = (win: (Window & typeof globalThis) | null = null) => { setRulerModalWindow(win); setIsRulerModalOpen(true); };

  // Gesture Radial Pie Menu
  const [isRadialMenuOpen, setIsRadialMenuOpen] = useState<boolean>(false);
  const radialMenuOpenRef = useRef(isRadialMenuOpen);
  radialMenuOpenRef.current = isRadialMenuOpen;
  const [radialMenuPos, setRadialMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDesktopPopupOpen, setIsDesktopPopupOpen] = useState(false);
  const [popupTriggerSource, setPopupTriggerSource] = useState<'desktop' | 'touch'>('desktop');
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
  const floatingBars = useTouchFloatingBars();
  const [touchHeader, setTouchHeader] = useState<HTMLDivElement | null>(null);
  const sliderSide = resolveSliderSide(dockLayout.railSide === 'right' ? 'right' : 'left', sliderSideFlip);
  // Keep the existing Window menu shortcut in sync with the primary bar.
  useEffect(() => {
    setToolStripTop(floatingBars[0].edge === 'top');
    return subscribeToolStripTop(() => {
      const top = getToolStripTop();
      if (top !== (floatingBars[0].edge === 'top')) {
        updateTouchFloatingBar('primary', { edge: top ? 'top' : 'left', offsetPct: top ? 50 : 24, customEdge: top });
      }
    });
  }, [floatingBars]);
  const workspaceModeState = useWorkspaceModeState();
  const simpleModeActive = simpleModePref && isTouchCanvasMode && workspaceModeState.mode === 'professional' && !canvasFullscreen;
  const shortLandscape = useShortLandscape() && isPhone;
  const landscapeBars = useSyncExternalStore(subscribeLandscapeBars, getLandscapeBars, getLandscapeBars);
  const chrome = resolveWorkspaceChromeVisibility({
    barsFolded: shortLandscape && !landscapeBars,
    mode: workspaceModeState.mode,
    canvasFullscreen,
    simpleModeActive,
    isPhone,
    isTouchTablet,
    desktopMinimal: workspaceModeState.desktopMinimal,
    edgeToEdgeCanvas: workspaceModeState.edgeToEdgeCanvas,
  });
  useEffect(() => {
    publishSimpleModeActive(simpleModeActive);
  }, [simpleModeActive]);
  useEffect(() => () => publishSimpleModeActive(false), []);
  useEffect(() => {
    const id = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => cancelAnimationFrame(id);
  }, [workspaceModeState.mode, workspaceModeState.edgeToEdgeCanvas, workspaceModeState.desktopMinimal.modules]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      if (e.code === 'KeyM') {
        e.preventDefault();
        workspaceModeActions.toggleMinimalMode(isPhone);
      } else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') {
        const presetIdx = Number(e.code.slice(-1)) - 1;
        const preset = BUILTIN_DESKTOP_MINIMAL_PRESETS[presetIdx];
        if (preset) {
          e.preventDefault();
          if (workspaceModeState.mode !== 'desktop-minimal' && !isPhone) workspaceModeActions.setMode('desktop-minimal');
          workspaceModeActions.applyDesktopMinimalPreset(preset.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPhone, workspaceModeState.mode]);

  // Undo / Redo availability
  const [historyCanUndo, setCanUndoState] = useState<boolean>(false);
  // A lifted 停筆變形 shape is not in the history yet, but undo takes it back like any stroke
  const canUndoState = historyCanUndo || Boolean(quickShapeInfo?.editing);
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
    createLayer: sendCreateLayer,
    deleteLayer: (_layerId: string) => {},
    selectTool: (_tool: ToolType) => {},
    holdEyedropper: (_on: boolean): boolean => false,
    getToolSnapshot: (): { tool: ToolType; subToolId?: string } => ({ tool: 'brush' }),
    hasActivePointer: (): boolean => false,
    selectSubTool: (_subToolId: SubToolId) => {},
    activateCategoryShortcut: (_categoryId: ToolCategoryId) => {},
    undo: () => {},
    redo: () => {},
    transform: (_mode?: DistortMode) => {},
    stepSize: (_direction: 1 | -1) => {},
    stepOpacity: (_direction: 1 | -1) => {},
    varyBrush: () => {},
    revertBrushVariation: () => {},
    toggleTransparentColor: () => {},
    vectorKey: (_ev: KeyboardEvent): boolean => false,
    selectionKey: (_ev: KeyboardEvent): boolean => false,
    mergeLayers: (_layerIds: string[]) => {},
    groupLayers: async (_ids: string[]) => {},
    copyLayers: (_ids: string[]) => {},
    pasteLayers: () => {},
    duplicateLayers: (_ids: string[]) => {},
    clearSelection: () => {},
    toggleQuickMask: () => {},
    animAddCel: async () => {},
    animAddBlank: async () => {},
    animJumpKeyframe: (_dir: -1 | 1) => {},
    animJumpDrawing: (_dir: -1 | 1, _keysOnly: boolean) => {},
    animToggleKeyMark: () => {},
    stepShot: (_dir: -1 | 1) => {},
    openLayerSearch: () => {},
    selection: { has: (): boolean => false, canPaste: (): boolean => false, invert: () => {}, copy: () => {}, copyMerged: () => {}, cut: () => {}, clear: () => {}, paste: () => {} },
  });
  /** Bumped by the 圖層搜尋 shortcut (LayerPanel toggles its search bar on each change) */
  const [layerSearchSignal, setLayerSearchSignal] = useState(0);
  const brushCursorRef = useRef<HTMLDivElement>(null);
  const brushPointerRef = useRef<{ x: number; y: number; clientX: number; clientY: number; inside: boolean; rotDeg: number } | null>(null);
  const brushExperience = useSyncExternalStore(subscribeBrushExperience, getBrushExperienceState, getBrushExperienceState);
  const brushExperienceRef = useRef(brushExperience);
  brushExperienceRef.current = brushExperience;
  const [showBrushSize, setShowBrushSize] = useState(false);
  // The side size/opacity slider is being dragged: the canvas centre shows the real on-screen ring HUD
  const [sizeDragging, setSizeDragging] = useState(false);
  const [opacityDragging, setOpacityDragging] = useState(false);
  const [splitViewOpen, setSplitViewOpen] = useState(false);
  const [splitViewPct, setSplitViewPct] = useState(32);
  useEffect(() => { setSizeDragging(false); setOpacityDragging(false); }, [isPhone, mobileSheet]);
  const brushSizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Each brush tool (筆刷／鉛筆／橡皮擦) remembers its own settings on this device
  const [brushProps, setBrushProps] = useState<BrushProperties>(() => ({ ...loadBrushTool('brush'), color: '#000000' } as BrushProperties));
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
  useEffect(() => {
    if (isInfiniteCanvas) {
      layerManagerRef.current?.setInfiniteGridVisible(infiniteGridVisible);
      requestRenderRef.current();
    }
  }, [isInfiniteCanvas, infiniteGridVisible, isEngineReady]);
  useEffect(() => {
    if (isInfiniteCanvas && isAnimationTimelineOpen) warn(t.infiniteCanvas.timeline, 4500);
  }, [isInfiniteCanvas, isAnimationTimelineOpen, warn, t]);
  useEffect(() => {
    if (isInfiniteCanvas && (currentTool === 'bucket' || currentTool === 'magic_wand') && !selectionEngineRef.current?.hasSelection())
      warn(t.infiniteCanvas.tool, 4500);
  }, [isInfiniteCanvas, currentTool, warn, t]);
  useEffect(() => materialLibraryStore.onSaveFailed(() => warn(t.materials.saveFailed, 5000)), [t, warn]);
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
  // What the painter changes about layers goes out through these and can be undone. Undo itself, and what
  // records a step of its own, uses the `send…` ones.
  const {
    onCreateLayer, onUpdateLayerProps, onReorderLayer, onToggleLock, onToggleVisibility, asOneStep, currentGroup, beginLayerEditStep, recordLayerProps, recordPaper, viewOf: historyViewOf, remapViews,
  } = useLayerEditHistory({
    layersRef, scopedUndoRef,
    sendCreateLayer, sendLayerProps, sendLayerOrder, sendToggleLock, sendToggleVisibility,
    canManageLayer: (layer) => canManageLayer(layer),
    userId: () => userRef.current?.id || user?.id || 'guest',
    onChange: () => updateUndoRedoState(),
    view: () => historyView(),
  });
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

  const playbackCacheBytesRef = useRef((): number => 0);
  const syncMemoryTelemetry = useCallback((includeStorage = false) => {
    const undoStats = scopedUndoRef.current.getMemoryStats();
    const texStats = layerManagerRef.current?.getTextureStats();
    publishMemoryTelemetry({
      gpuVramBytes: texStats?.gpuBytes ?? 0,
      gpuVramBudgetBytes: texStats?.lruBudgetBytes ?? 0,
      gpuActiveTiles: texStats?.tiles ?? 0,
      gpuBudgetTiles: texStats?.lruBudgetTiles ?? 0,
      gpuColdTiles: texStats?.coldTiles ?? 0,
      cacheBytes: (texStats?.spareBytes ?? 0) + playbackCacheBytesRef.current(),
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

  useEffect(() => {
    setDiagnosticsSource(() => {
      const kinds: Record<string, number> = {};
      for (const layer of layersRef.current) kinds[layer.layerType ?? 'raster'] = (kinds[layer.layerType ?? 'raster'] ?? 0) + 1;
      return {
        size: canvas && [canvas.width, canvas.height],
        layers: kinds,
        room: isP2PRoomActive ? 'p2p' : isOffline ? 'none' : 'server',
        frames: animTimelineLength,
        tool: currentTool,
        textures: layerManagerRef.current?.getTextureStats(),
        graphicsRestarts: webglRecoveryCountRef.current,
      };
    });
    return () => setDiagnosticsSource(null);
  });

  const { recordSwatchChange, applySwatchChange } = useSwatchHistory(
    (op) => { scopedUndoRef.current.push(op); updateUndoRedoState(); },
    () => userRef.current?.id || user?.id || 'guest',
  );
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
      selectionEngineRef.current?.setAntsAnimationEnabled(perf.animateSelectionAnts);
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
      if (detail?.trimHistory !== false) {
        for (const mgr of new Set([...undoByCanvasRef.current.values(), scopedUndoRef.current])) mgr.emergencyTrim(ratio);
      }
      layerManagerRef.current?.hibernateHiddenMasksNow();
      void layerManagerRef.current?.releaseUnseenTiles();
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
  /** Also refuses live layers, which are drawn from their recipe; a file object asks what to do */
  const rejectPixelEdit = (layer: LayerModel | null | undefined) => {
    if (rejectAdjustmentPixels(layer)) return true;
    const live = liveLayersRef.current;
    const blocked = live?.paintBlockMessage(layer);
    if (!layer || !live || !blocked) return false;
    if (live.fileObject.corners(layer)) void live.fileObject.ask(layer, 'edit');
    else warn(blocked, 3500);
    return true;
  };
  const canEditPixels = (raw: LayerModel) => {
    if (highDepthLockedRef.current || (canvas?.colorDepth === 16 && !isOffline && layerManagerRef.current?.is16BitDegraded)) return false;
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

  // 3D layers follow the same rules as pixels; a layer that was just made is not in the list yet
  useEffect(() => {
    setLayer3DGate((layerId) => {
      const layer = layersRef.current.find((l) => l.id === layerId);
      return !layer || layerManagerRef.current?.isContextLost() || canEditPixels(layer);
    }, () => warn(t.reference3d.notYours, 3500));
  });
  useEffect(() => () => setLayer3DGate(() => true, () => {}), []);

  // Canvas tools (components/workspace/tools) share the engines and the commit plumbing through this
  const celScope = useCelScope({
    layersRef, activeLayerRef, scopedUndoRef, canEditPixels, updateUndoRedoState, warn, t,
    isTimelineReady: () => animTimelineOpenRef.current && !animEngineRef.current?.getIsPlaying(),
    frameNow: () => animEngineRef.current?.getTime() ?? 0,
    show: (frame, layerId) => {
      animEngineRef.current?.goTo(frame);
      layerManagerRef.current?.syncLayers(displayLayersFor(layersRef.current));
      onSelectLayer?.(layerId);
    },
    undoNow: (groupId) => undoNow(groupId),
  });
  const toolCtx: ToolContext = {
    blockCanvasPaintForOverlayRef,
    canvas,
    celScope,
    canvasPick: { isOpen: () => animTimelineOpenRef.current && Boolean(inbetweenRef.current?.isOpen()), pickAt: (x, y) => inbetweenRef.current?.pickAt(x, y) },
    celColor: { isOpen: () => animTimelineOpenRef.current && Boolean(celColorRef.current?.isOpen()), fillAt: (x, y) => celColorRef.current?.fillAt(x, y) },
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
    pickDrawingColor: hex => pickDrawingColor(hex),
    userRef,
    currentToolRef,
    scopedUndoRef,
    updateUndoRedoState,
    commitOp,
    commitTilePatch,
    refreshLayerThumbnail,
    canEditPixels,
    rejectAdjustmentPixels,
    rejectPixelEdit,
    fileObject: {
      corners: (layer) => liveLayersRef.current?.fileObject.corners(layer) ?? null,
      ask: async (layer, why) => await liveLayersRef.current?.fileObject.ask(layer, why) ?? null,
      follow: (layerId, matrix) => liveLayersRef.current?.fileObject.follow(layerId, matrix) ?? null,
      drawn: async (layerId) => { await liveLayersRef.current?.fileObject.drawn(layerId); },
      hold: (layerId, release) => { liveLayersRef.current?.fileObject.hold(layerId, release); },
      claim: (layerId, meta) => { liveLayersRef.current?.fileObject.claim(layerId, meta); },
    },
    livePaintBlock: (layer) => liveLayersRef.current?.paintBlockMessage(layer) ?? null,
    liveTransform: (layerId, step) => liveLayersRef.current?.handleTransform(layerId, step) ?? null,
    warn,
    selectTool: (tool) => handleSelectTool(tool),
    requestRender: () => requestRenderRef.current(),
  };
  const liquify = useLiquifyTool(toolCtx, selectedLayerIdsRef);
  const shapes = useShapeTools(toolCtx);
  const { shapeSubtype, setShapeSubtype, shapeFillMode, setShapeFillMode, shapeLineWidth, setShapeLineWidth, shapeCornerRadius, setShapeCornerRadius, shapePolygonSides, setShapePolygonSides, gradientConfig, setGradientConfig } = shapes;
  const selection = useSelectionTools(toolCtx, () => clearActiveLayerWithUndo());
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
    if (s.reference === 'bucket') return { gap: s.gapClosing, expand: s.expand };
    // Marked reference layers win; otherwise a layer named like line art, else every visible layer.
    const marked = f.referenceLayerIds.filter((id) => id !== layerId && layersRef.current.some((l) => l.id === id));
    if (s.reference === 'auto' && marked.length) return { gap: s.gapClosing, expand: s.expand, reference: { kind: 'reference' as const } };
    const refId = s.reference === 'auto' ? pickColorDropReference(layersRef.current, null, layerId) : null;
    return {
      gap: s.gapClosing,
      expand: s.expand,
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
      if (layer && deps.canEditPixels(layer)) deps.fill.previewBucketFill(x, y, layer, {
        color, tolerance, ...colorDropFillOptions(layer.id), onWorking: () => colorDrop.beginFill(x, y, color),
      });
    },
    clearPreview: (committing) => colorDropDepsRef.current.fill.clearBucketPreview(committing),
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
  const { bucketReference, setBucketReference, bucketTolerance, setBucketTolerance, bucketExpand, setBucketExpand, bucketGap, setBucketGap, bucketMode, setBucketMode, smartFillReference, setSmartFillReference, gapClosingRadius, setGapClosingRadius, expandRadius, setExpandRadius } = fill;
  const { lassoFillErase, setLassoFillErase } = fill;
  const vector = useVectorTools(toolCtx, {
    frame: () => animEngineRef.current?.getTime() ?? 0,
    playing: () => !!animEngineRef.current?.getIsPlaying(),
    text: t.vectorShape,
    commit: (id, keys) => { commitLayerMetaUndo(id, { vectorShapeKeys: keys }, t.vectorShape.title); },
  });
  const {
    vectorEraserMode, setVectorEraserMode, vectorIntersectOtherLayers, setVectorIntersectOtherLayers, vectorWidthMode, setVectorWidthMode, vectorStrokesList, setVectorStrokesList,
    bezierMode, setBezierMode, penPoints, vectorSel, selectedStrokeIds, selectedStrokeIdsRef, setSelectedStrokeIds, selectedAnchorExists,
    applyVectorPayload, finishPenPath, toggleSelectedAnchorCorner, deleteSelectedAnchor, handleVectorKey,
  } = vector;
  // Tile compression completes after the layer transaction closes. Attach only
  // the first committed stroke on the new layer to the split's undo step.
  const firstStrokeGroup = useRef<{ id: string; group: string } | null>(null);
  const brush = useBrushTool({ ...toolCtx, updateUndoRedoState: () => {
    const first = firstStrokeGroup.current;
    if (first) {
      const op = scopedUndoRef.current.latestStep().ops.at(-1);
      if (op?.layerId === first.id && (op.opType === 'STROKE' || op.opType === 'ERASE')) {
        op.groupId = first.group;
        firstStrokeGroup.current = null;
      }
    }
    updateUndoRedoState();
  } });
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
  const transform = useTransformTool(toolCtx, selection.refreshSelection, applyVectorPayload, selectedLayerIdsRef,
    (id, meta) => { void sendLayerProps?.(id, { meta }); });
  const {
    isTransformActive, transformPreviewUrl, transformBox, setTransformBox, distortMode, setDistortMode, isMeshWarpActive, isPuppetWarpActive,
    transformLayerIdRef, transformTargetIdsRef, transformSourceCanvasRef, transformInitialBoxRef, meshWarpInitialBoundsRef, startTransformMode, startFloatingPaste, applyTransform, cancelTransform, applyMeshWarp,
  } = transform;
  const inFreeTransform = isTransformActive && distortMode === 'transform';
  const inFreeTransformRef = useRef(inFreeTransform);
  inFreeTransformRef.current = inFreeTransform;
  const effectiveCanUndo = inFreeTransform ? transform.canUndoTransformStep : canUndoState;
  const effectiveCanRedo = inFreeTransform ? transform.canRedoTransformStep : canRedoState;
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
    updateLayerMeta: (layerId, meta) => { void sendLayerProps?.(layerId, { meta }); },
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
    : currentTool === 'blur' || currentTool === 'smudge' ? Math.min(MAX_PIXEL_TOOL_SIZE, brushProps.size) * 2
    : vectorCursorClass ? brushProps.size * 2
    : brushProps.size;
  const showBrushCrosshair = useSyncExternalStore(subscribeShowBrushCrosshair, getShowBrushCrosshair, getShowBrushCrosshair);
  const showBrushCursor = !activePluginTool && (eraserHover || Boolean(vectorCursorClass) || ['brush', 'pencil', 'eraser', 'liquify', 'blur', 'smudge', 'select_brush', 'select_eraser', 'paint_unfilled'].includes(currentTool));
  const defaultCanvasCursorClass = !activePluginTool && currentTool === 'hand'
    ? 'cursor-grab'
    : showBrushCursor && !showBrushCrosshair
      ? 'cursor-none'
      : 'cursor-crosshair';
  const canvasCursorStyle = useSyncExternalStore(subscribeShowBrushCrosshair, getCanvasCursorStyle, getCanvasCursorStyle);
  // 游標樣式: arrow, dot or circle instead of the crosshair (a plugin tool's own cursor still wins)
  const canvasCursorOverride = defaultCanvasCursorClass === 'cursor-crosshair' ? canvasCursorCss(canvasCursorStyle) : null;
  // Selecting tools: a +, − or × beside the crosshair says what the next selection does to the current one.
  // Set on the element itself, so holding a key does not redraw the workspace.
  const selectionModeForRef = useRef(selection.selectionModeFor);
  selectionModeForRef.current = selection.selectionModeFor;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !['lasso', 'magic_wand', 'select_rect', 'select_ellipse', 'select_polygon'].includes(currentTool)) return;
    const marquee = currentTool === 'select_rect' || currentTool === 'select_ellipse';
    const show = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) => {
      el.dataset.selectOp = selectionModeForRef.current(e, { isMarquee: marquee });
    };
    const none = () => show({ shiftKey: false, ctrlKey: false, metaKey: false, altKey: false });
    none();
    window.addEventListener('keydown', show);
    window.addEventListener('keyup', show);
    window.addEventListener('blur', none);
    return () => {
      window.removeEventListener('keydown', show);
      window.removeEventListener('keyup', show);
      window.removeEventListener('blur', none);
      delete el.dataset.selectOp;
    };
  }, [currentTool, selection.selectionMode]);

  // The number the options bar / [ ] keys edit: liquify keeps its own radius, the rest the brush size
  const sizeValue = currentTool === 'liquify' ? liquifyRadius : brushProps.size;
  const setSizeValue = (value: number) => {
    // Liquify, blur and smudge work through their pixels on the CPU: their tip stays within what that can keep up with
    const max = ['liquify', 'blur', 'smudge'].includes(currentToolRef.current) ? MAX_PIXEL_TOOL_SIZE : MAX_BRUSH_SIZE;
    const n = Math.max(1, Math.min(max, Math.round(value)));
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
  const updateBrushCursor = (x: number, y: number, pe?: PointerEvent) => {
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
    const curProps = brushPropsRef.current;
    const exp = brushExperienceRef.current;
    const dx = previous ? lx - previous.x : 0;
    const dy = previous ? ly - previous.y : 0;
    const strokeAngleRad = Math.hypot(dx, dy) > 1.5 ? Math.atan2(dy, dx) : undefined;
    const rotDeg = computeCursorRotationDeg({
      baseAngleDeg: curProps?.tipAngle ?? 0,
      showTilt: exp.cursorShowTilt,
      tiltX: pe?.tiltX ?? 0,
      tiltY: pe?.tiltY ?? 0,
      twist: pe ? penTwist(pe) : 0,
      strokeAngleRad,
      angleMode: curProps?.angleMode,
    });
    if (previous?.inside && previous.x === lx && previous.y === ly && previous.clientX === x &&
      previous.clientY === y && Math.abs(previous.rotDeg - rotDeg) < 0.25) return;
    brushPointerRef.current = { x: lx, y: ly, clientX: x, clientY: y, inside: true, rotDeg };
    if (brushCursorFrameRef.current) return;
    brushCursorFrameRef.current = requestAnimationFrame(() => {
      brushCursorFrameRef.current = 0;
      const cursor = brushCursorRef.current;
      const pointer = brushPointerRef.current;
      if (!pointer?.inside) return;
      if (viewportRef.current) {
        const local = viewportRef.current.screenToCanvas(pointer.clientX, pointer.clientY);
        const x = Math.round(local.x), y = Math.round(local.y);
        const current = workspaceRuntimeStore.getCursorTelemetry();
        if (!current.visible || current.x !== x || current.y !== y) {
          workspaceRuntimeStore.setCursorTelemetry({ x, y, visible: true });
        }
      }
      if (!cursor) return;
      cursor.style.transform = `translate3d(${pointer.x}px, ${pointer.y}px, 0) translate(-50%, -50%) rotate(${pointer.rotDeg.toFixed(1)}deg)`;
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
      if (pe.clientX || pe.clientY) updateBrushCursor(pe.clientX, pe.clientY, pe);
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
    const rot = last?.rotDeg ?? (brushProps.tipAngle ?? 0);
    cursor.style.transform = `translate3d(${lx}px, ${ly}px, 0) translate(-50%, -50%) rotate(${rot.toFixed(1)}deg)`;
    cursor.style.visibility = last?.inside || showBrushSize ? 'visible' : 'hidden';
  }, [showBrushCursor, showBrushSize, brushDiameter, brushProps.tipAngle, brushExperience.cursorStyle, canvas?.id]);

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
    // The virtual list requests intersecting rows. Avoid queueing the entire file on open.
    if (layersRef.current.length <= 48 || layersRef.current.some(isAnimationFolder)) {
      for (const layer of visibleLayers) if (layer.id !== activeLayerId) refreshLayerThumbnail(layer.id, false);
    }
    if (activeLayerId) setVectorStrokesList(vectorEngineRef.current?.getStrokes(activeLayerId) ?? []);
  };

  // Load Checkpoint Snapshot & Replay Ops
  const loadCheckpointAndReplay = async (
    canvasId: string,
    layerManager: LayerManager
  ) => {
    const isCurrent = () => layerManagerRef.current === layerManager && !layerManager.isContextLost();
    isReplayingRef.current = true;
    holdStageRef.current = true;
    replayedSeqRef.current = 0;
    // The room's copy is loaded afresh, perhaps at another canvas size
    if (!OfflineSessionStore.isOfflineCanvas(canvasId)) tileOrderRef.current = null;
    layerManager.setReplaying(true);
    layerManager.setThumbnailsPaused(true);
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
        const decodeBatchSize = constrainedProfile ? 64 : 256;
        const decodeBatch = (batch: TileData[]) => {
          if (layerManager.requestedColorDepth === 16) return Promise.resolve(undefined);
          const compressed = batch.filter((tile) => tile && tile.width > 0 && tile.height > 0 && (tile.compression === 'lz4' || tile.compression === 'ltile'));
          if (compressed.length < 4 && !compressed.some((tile) => tile.compression === 'ltile')) return Promise.resolve<WeakMap<TileData, Uint8Array | number | null> | undefined>(undefined);
          return decodeSnapshotTiles(compressed.map((tile) => ({
            data: normalizeTileBytes(tile.data),
            compression: tile.compression === 'ltile' ? 'ltile' as const : 'lz4' as const,
            w: tile.width,
            h: tile.height,
          }))).then((pixels) => new WeakMap(compressed.map((tile, idx) => [tile, pixels[idx]])));
        };

        type ResidentBatch = { layerId: string; tiles: TileData[]; blank: boolean; lastOfLayer: boolean; allTiles: TileData[] };
        const residentBatches: ResidentBatch[] = [];
        let layersDone = 0;

        const multiShotLayers = layersRef.current;
        const multiShotFolders = soloFoldersOf(multiShotLayers);
        const activeShotForLoad = multiShotFolders.length > 1
          ? (currentShotIdRef.current ?? resolveCurrentShot(multiShotLayers, null))
          : null;

        for (let i = 0; i < snapRes.bundle.layers.length; i++) {
          if (!isCurrent()) return;
          const layerSnap = snapRes.bundle.layers[i];
          // The checkpoint replaces the ops that carried these, so restore them from it
          for (const vectorStroke of layerSnap.vectorStrokes || []) {
            vectorEngineRef.current?.addStroke(layerSnap.layerId, vectorStroke);
          }
          if (layerSnap.tiles?.length) {
            const layerShotId = activeShotForLoad ? shotOfLayer(multiShotLayers, layerSnap.layerId) : null;
            const belongsToInactiveShot = Boolean(activeShotForLoad && layerShotId && layerShotId !== activeShotForLoad);
            if (!belongsToInactiveShot && layerManager.isResident(layerSnap.layerId)) {
              const blank = layerManager.isBlankResident(layerSnap.layerId);
              for (let off = 0; off < layerSnap.tiles.length; off += decodeBatchSize) {
                const slice = layerSnap.tiles.slice(off, off + decodeBatchSize);
                residentBatches.push({
                  layerId: layerSnap.layerId,
                  tiles: slice,
                  blank,
                  lastOfLayer: off + decodeBatchSize >= layerSnap.tiles.length,
                  allTiles: layerSnap.tiles,
                });
              }
              continue;
            }
            // Non-resident or inactive-shot layers keep compressed cold tile references until switched to
            layerManager.ingestSnapshotTiles(layerSnap.layerId, layerSnap.tiles);
          }
          layersDone++;
          hydrateBusyRef.current?.update({
            progress: 25 + Math.round((layersDone / totalSnapLayers) * 45),
          });
        }

        // Decode resident layers' compressed tiles off the main thread in pipelined worker batches
        if (residentBatches.length > 0) {
          let nextDecode = decodeBatch(residentBatches[0].tiles);
          for (let b = 0; b < residentBatches.length; b++) {
            const predecoded = await nextDecode;
            if (!isCurrent()) return;
            if (b + 1 < residentBatches.length) {
              nextDecode = decodeBatch(residentBatches[b + 1].tiles);
            }
            const job = residentBatches[b];
            layerManager.ingestSnapshotTiles(job.layerId, job.tiles, predecoded, job.blank);
            if (job.lastOfLayer) {
              // Seed exportTileCache so first Ctrl+S skips 200MB/layer GPU readPixels on unedited layers
              layerManager.seedExportTileCache(job.layerId, job.allTiles);
              layersDone++;
              hydrateBusyRef.current?.update({
                progress: 25 + Math.round((layersDone / totalSnapLayers) * 45),
              });
            }
          }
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
        layerManager.setThumbnailsPaused(false);
        layerManager.setReplaying(false);
        isReplayingRef.current = false;
        for (const op of takeBroadcastOps()) applyRemoteOp(op);
        // Hydrate all visible in-viewport cold tiles before unlocking drawing so tiles never pop in mid-stroke
        await layerManager.hydrateViewportNow((done, total) => {
          hydrateBusyRef.current?.update({
            progress: 90 + Math.round((done / Math.max(1, total)) * 9),
          });
        });
        if (!isCurrent()) return;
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
    wheelZoomRef.current?.cancel();
    const rect = containerRef.current?.getBoundingClientRect();
    const viewport = viewportRef.current;
    if (!rect?.width || !rect.height || !viewport) return;
    if (!isInfiniteCanvas || !canvas) return viewport.centerInView(rect.width, rect.height, fit);
    const bounds = fit ? layerManagerRef.current?.getContentBounds() : null;
    fitWorldRect(viewport, canvas, rect, bounds ?? null);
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

  const jumpToOrigin = () => { wheelZoomRef.current?.cancel(); panNavigator(0, 0); };

  const openDesktopPopupAt = (position: { x: number; y: number }, source: 'desktop' | 'touch' = 'desktop') => {
    setIsRadialMenuOpen(false);
    setPopupTriggerSource(source);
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

  const colorSpaceRef = useRef(canvas?.colorSpace);
  const updateDisplayRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    colorSpaceRef.current = canvas?.colorSpace;
    updateDisplayRef.current?.();
  }, [canvas?.colorSpace]);

  // The room bar floats over the canvas: the rows of buttons above it take one or two lines
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      const { top, left, width } = container.getBoundingClientRect();
      root.setProperty('--atelier-canvas-top', `${top}px`);
      root.setProperty('--atelier-canvas-middle', `${left + width / 2}px`);
      root.setProperty('--atelier-canvas-width', `${width}px`);
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      for (const name of ['top', 'middle', 'width']) root.removeProperty(`--atelier-canvas-${name}`);
    };
  }, []);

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
      picture: isOfflineCanvas ? OfflineSessionStore.keptThumbnail(canvas.id) : undefined,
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
    let stopWatchingPicture: (() => void) | null = null;
    let softProof: SoftProofController | null = null;
    let disposeColor: (() => void) | undefined;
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
    const renderDisplay = () => {
      if (layerManagerRef.current?.effectiveColorDepth !== 16) return app.render();
      // FilterSystem borrows its input and ping-pong targets from this pool. Keep
      // the synchronous pass in half precision until the final display shader.
      const options = TexturePool.textureOptions;
      const previous = options.format;
      try {
        options.format = 'rgba16float';
        app.render();
      } finally {
        options.format = previous;
      }
    };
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

    const wheelZoom = createSmoothZoomController({
      getZoom: () => viewportRef.current?.getState().zoom ?? 1,
      zoomTo: (x, y, zoom) => {
        if (renderBlocked() || webglRecoveryCanvasIdRef.current === canvas.id || canvasBusyLock.isLocked()) return;
        viewportRef.current?.zoomToAt(x, y, zoom);
      },
      snapTarget: (startZoom, targetZoom) => viewportRef.current?.snapWheelTarget(startZoom, targetZoom) ?? targetZoom,
      now: () => performance.now(),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (id) => cancelAnimationFrame(id),
    });
    wheelZoomRef.current = wheelZoom;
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
      const { deltaMode, deltaY, clientX, clientY, ctrlKey } = event;
      if (!deltaY || !viewportRef.current) return;
      const reduceMotion = resolveEffectiveMotion(getMotionMode(), getSystemPrefersReducedMotion()) === 'off';
      wheelZoom.zoomBy(clientX, clientY, wheelZoomFactor(deltaY, deltaMode, ctrlKey), reduceMotion);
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
      installBackTextureCopyFix(renderer);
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
      const backdrop = new WorkspaceBackdrop();
      app.stage.addChild(backdrop.sprite);
      const scheduleRender = () => {
        if (renderBlocked() || renderRaf || holdStageRef.current) return;
        renderRaf = requestAnimationFrame(() => {
          renderRaf = 0;
          if (renderBlocked()) return;
          syncViewportPending?.();
          backdrop.update(app.screen.width, app.screen.height);
          pipelineForRender?.renderFrame();
          prepareLayerView?.();
          // RAM Proxy: a cached frame's picture stands in for the layers on this draw only
          const restoreProxy = layerManagerRef.current?.presentPlaybackProxy() ?? null;
          try {
            renderDisplay();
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
          if (splitViewSubsRef.current.size) {
            splitViewSubsRef.current.forEach((refresh) => refresh());
          }
          if (pipelineForRender?.hasPendingWork()) scheduleRender();
        });
      };
      requestRenderRef.current = scheduleRender;
      holdStageRef.current = false;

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
        selectionEngineRef.current?.setDisplayResolution(resolution);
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
        } else if (workspacePicture.get()) scheduleRender();
      };
      stopWatchingPicture = workspacePicture.subscribe(scheduleRender);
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
      else if (isInfiniteCanvas) viewport.panToCanvasPoint(0, 0, viewWidth, viewHeight);
      else viewport.centerInView(viewWidth, viewHeight, true);

      // 2. Layer Manager
      const { effectivePaperColor, paperVisible, localLayerColors } = colorPreviewRef.current;
      const layerManager = new LayerManager(
        app.renderer,
        canvas.width,
        canvas.height,
        effectivePaperColor,
        isOffline,
        isInfiniteCanvas,
        canvas.colorDepth ?? 8,
      );
      probeWorkspaceRgba16f(app.renderer, canvas.colorDepth === 16);
      setDegradedCanvasId(layerManager.is16BitDegraded ? canvas.id : null);
      if (layerManager.is16BitDegraded) warn(t.colorDepth.degradedNotice, 7000);
      layerManager.setInfiniteGridVisible(infiniteGridVisible);
      layerManagerRef.current = layerManager;
      layerManager.setPaperVisible(paperVisible);
      layerManager.setLocalLayerColors(isOffline ? {} : localLayerColors);
      layerManager.setWrapAround(wrapAroundRef.current);
      layerManager.setRenderPipelineMode(isOffline ? 'local' : 'multiplayer');
      layerManager.setNavigationDraftEnabled(getPerformanceSettings().navigationDraftPreview);
      prepareLayerView = () => {
        const deviceScale = viewport.getState().zoom * app.renderer.resolution;
        layerManager.setPixelated(shouldPixelate(deviceScale), false);
        layerManager.prepareView(deviceScale);
        layerManager.refreshWrapAroundView();
      };
      prepareLayerViewRef.current = prepareLayerView;
      const syncViewportBounds = () => {
        if (renderBlocked()) return;
        const w = app.screen.width || viewWidth;
        const h = app.screen.height || viewHeight;
        const bounds = computeViewportBounds(viewport, w, h);
        layerManager.setViewportBounds(bounds);
        selectionEngineRef.current?.setViewportBounds(bounds ? {
          minX: bounds.x0, minY: bounds.y0, maxX: bounds.x1, maxY: bounds.y1,
        } : null);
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
        if (selectionEngineRef.current?.hasSelection()) selectionEngineRef.current.markInteractive();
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
      selectionEngine.setDisplayResolution(app.renderer.resolution);
      selectionEngine.setViewScale(viewport.getState().zoom);
      selectionEngine.setAntsAnimationEnabled(getPerformanceSettings().animateSelectionAnts);
      syncViewportBounds();
      viewport.canvasContainer.addChild(selectionEngine.rootContainer);

      // 3.5. Shape & Vector Preview Overlay
      const shapeGraphic = new Graphics();
      shapeGraphicRef.current = shapeGraphic;
      viewport.canvasContainer.addChild(shapeGraphic);

      // 4. Tile Engine
      const tileEngine = new TileEngine(app.renderer, canvas.width, canvas.height, 256, isInfiniteCanvas);
      tileEngineRef.current = tileEngine;
      // Sparse layers are read tile by tile from their atlas pages, with the same non-blocking read-back
      layerManager.setReader(
        (texture, rects) => layerManager.effectiveColorDepth === 16 && texture.source.format === 'rgba16float'
          ? tileEngine.readRegions16Async(texture, rects) : tileEngine.readRegionsAsync(texture, rects),
        () => tileEngine.flushReads()
      );
      warmUpCommitWorkers();
      setTimeout(() => { if (!destroyed) void warmUpShaders(app.renderer, () => destroyed); }, 1500);

      // 5. Brush Renderer
      const brushRenderer = new BrushRenderer(app.renderer);
      brushRenderer.setColorDepth(layerManager.effectiveColorDepth);
      brushRenderer.setCanvasDimensions(canvas.width, canvas.height, isInfiniteCanvas);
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
      blurSmudgeEngine.setInfiniteMode(isInfiniteCanvas);
      blurSmudgeEngine.setWrapAround(wrapAroundRef.current);
      blurSmudgeEngineRef.current = blurSmudgeEngine;

      const vectorEngine = new VectorEngine(tileEngine, canvas.width, canvas.height);
      vectorEngine.setInfiniteMode(isInfiniteCanvas);
      vectorEngineRef.current = vectorEngine;
      layerManager.vectorPictureFor = vectorShapePictures(layerManager, vectorEngine);
      // Soft proofing (view only): recolours this screen, never the layers, exports or other painters
      softProof = new SoftProofController({ target: viewport.rootContainer, requestRender: scheduleRender });
      const root = viewport.rootContainer;
      const dither = layerManager.effectiveColorDepth === 16 ? new BlueNoiseDitherFilter() : null;
      if (dither) root.filters = [...(root.filters ?? []), dither];
      const applyDisplayColorSpace = () => {
        const space = applyCanvasDisplayColorSpace((app.renderer as any).gl,
          colorSpaceRef.current ?? 'srgb', getDisplayGamutSnapshot().enabled);
        scheduleRender();
        return space;
      };
      updateDisplayRef.current = applyDisplayColorSpace;
      const unsubscribe = subscribeDisplayGamut(applyDisplayColorSpace);
      disposeColor = () => {
        unsubscribe();
        if (updateDisplayRef.current === applyDisplayColorSpace) updateDisplayRef.current = null;
        if (dither) {
          const rest = (root.filters ?? []).filter(f => f !== dither);
          root.filters = rest.length ? rest : null;
          dither.destroy();
        }
      };
      applyDisplayColorSpace();
      // Test hooks: the undo history (ops carry their foreign-pixel masks) lets browser checks explain an undo
      (window as any).__debugPixi = {
        canvasMode: canvas.canvasMode ?? 'fixed', getContentBounds: () => layerManager.getContentBounds(),
        jumpToOrigin, fitContent: () => fitViewport(true), convertToFixed: (rect?: WorldRect) => convertInfiniteToFixed(rect),
        app, viewport, layerManager, tileEngine, selectionEngine, vectorEngine, animationEngine: timeline,
        audioPlayer: audioPlayerRef.current,
        brushRenderer,
        softProof, colorDepthInfo: () => layerManager.getColorDepthInfo(), applyDisplayColorSpace,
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
      RulerManager.getInstance().loadCanvasGrid(canvas.id, loadCanvasGrid(canvas.id));
      // 3D 參考: this canvas's own scene (stored per canvas and in .lumina)
      scene3dStore.open(canvas.id, canvas.width, canvas.height);
      RulerManager.getInstance().loadCanvasRuler(canvas.id, loadCanvasRuler(canvas.id));

      // 6.1 Pulled-string stabilizer delay ring overlay (above layers, local view only)
      const pulledStringGraphic = new Graphics();
      pulledStringGraphic.label = 'pulled-string-overlay';
      viewport.canvasContainer.addChild(pulledStringGraphic);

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
        onQuickShapeChange: (shape, info) => {
          setActiveQuickShape(shape);
          setQuickShapeInfo(info ?? null);
          if (shape) brush.refreshOutlinePreview();
        },
        onPulledStringChange: (rope) => {
          pulledStringGraphic.clear();
          if (rope && rope.active && rope.radiusCanvasPx > 0.5) {
            const zoom = Math.max(0.1, viewport.getState().zoom);
            const ringW = 1.5 / zoom;
            const haloW = 3.2 / zoom;
            pulledStringGraphic.circle(rope.anchorX, rope.anchorY, rope.radiusCanvasPx)
              .stroke({ width: haloW, color: 0x0b1020, alpha: 0.45 });
            pulledStringGraphic.circle(rope.anchorX, rope.anchorY, rope.radiusCanvasPx)
              .stroke({ width: ringW, color: 0x38bdf8, alpha: 0.85 });
            pulledStringGraphic.beginPath();
            pulledStringGraphic.moveTo(rope.anchorX, rope.anchorY);
            pulledStringGraphic.lineTo(rope.cursorX, rope.cursorY);
            pulledStringGraphic.stroke({ width: ringW, color: 0xfef08a, alpha: 0.92, cap: 'round' });
            pulledStringGraphic.circle(rope.anchorX, rope.anchorY, 2.6 / zoom)
              .fill({ color: 0x38bdf8, alpha: 0.95 });
          }
          scheduleRender();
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
        selectionEngineRef.current?.setDisplayResolution(targetRendererRes);
        if (resChanged) {
          viewport.setDisplayScale(editingResolution);
        }
        applyingFollowCameraRef.current = true;
        try {
          if (wasFit && !isInfiniteCanvas) {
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
        renderDisplay();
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
        selectedLayerIdsRef,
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
        openResize,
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
      // The default transform shortcut cancels the session. Route history keys first.
      handleKeyDown = (ev) => {
        const key = ev.key.toLowerCase();
        if (inFreeTransformRef.current && (ev.ctrlKey || ev.metaKey) && (key === 'z' || key === 'y')) {
          if (ev.defaultPrevented || isTypingTarget(ev.target) || renderBlocked() ||
              webglRecoveryCanvasIdRef.current === canvas.id || autoActionBusyRef.current ||
              canvasBusyLock.isLocked() || filterModalOpenRef.current || radialMenuOpenRef.current ||
              desktopPopupOpenRef.current || document.querySelector('[aria-modal="true"]')) return;
          ev.preventDefault();
          if (key === 'y' || ev.shiftKey) shortcutActionsRef.current.redo();
          else shortcutActionsRef.current.undo();
          return;
        }
        keyboardHandlers.handleKeyDown(ev);
      };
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
      stopWatchingPicture?.();
      requestRenderRef.current = () => pixiAppRef.current?.render();
      prepareLayerViewRef.current = null;
      setPlaybackResolutionRef.current = () => {};
      syncDisplayResolution = null;
      unbindDprWatcher?.();
      unbindDprWatcher = null;
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('scroll', invalidateContainerRect, true);
      container.removeEventListener('wheel', handleWheel);
      wheelZoom.cancel();
      wheelZoomRef.current = null;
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
      disposeColor?.();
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
  }, [canvas?.id, canvas?.width, canvas?.height, canvas?.colorDepth, isInfiniteCanvas, engineAttempt]);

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
  }, [canvas?.id, canvas?.width, canvas?.height, isInfiniteCanvas]);

  // Sync Layers whenever layers list changes or engine becomes ready & Trigger Op Replay
  useEffect(() => {
    if (isEngineReady && layerManagerRef.current) {
      layerManagerRef.current.syncLayers(displayLayersRef.current);

      // Trigger Op Replay only after layers are fully initialized in layerManager
      if (canvas && layers.length > 0 && tileEngineRef.current && lastReplayedCanvasIdRef.current !== canvas.id) {
        lastReplayedCanvasIdRef.current = canvas.id;
        void loadCheckpointAndReplay(canvas.id, layerManagerRef.current);
      } else if (!isReplayingRef.current) {
        const deferUnseen = layers.length > 48 && !layers.some(isAnimationFolder);
        for (const l of layers) {
          if (deferUnseen && l.id !== activeLayerRef.current?.id && thumbnailsRef.current[l.id] === undefined) continue;
          const thumb = layerManagerRef.current.getLayerThumbnail(l.id);
          if (thumb) publishThumbnail(l.id, thumb);
        }
        scheduleCanvasThumbnail();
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

  // Straight to the stage: dragging the line must not re-render this whole component at every step
  const syncFilterSplitRef = useRef<() => void>(() => {});
  useEffect(() => {
    const unsubscribe = filterSplit.subscribe(() => syncFilterSplitRef.current());
    return () => { unsubscribe(); };
  }, []);

  useEffect(() => {
    if (isEngineReady) layerManagerRef.current?.setLocalLayerColors(isOffline ? {} : localLayerColors);
  }, [isEngineReady, isOffline, localLayerColors]);

  // A personal-eye click (or opening / closing the timeline: onion skin) only changes what this viewer renders
  useEffect(() => {
    // Computed now: this render's displayLayersRef was made before animTimelineOpenRef caught up
    if (isEngineReady) layerManagerRef.current?.syncLayers(displayLayersFor(layersRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localVisibility, isEngineReady, isAnimationTimelineOpen, studioSolo, studioOpen, animFolder?.id]);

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
    if (!sendLayerProps) return false;
    if (props.metaPatch) {
      const props_ = resolveLayerProps(layersRef.current.find((layer) => layer.id === layerId), props);
      await sendLayerProps(layerId, props_ as Partial<LayerModel>);
      const landed = () => {
        const live = layersRef.current.find((layer) => layer.id === layerId);
        return Boolean(live) && !layerPropsChange(live!, props_ as Partial<LayerModel>);
      };
      // A room may tidy the settings it is sent, so a difference that stays is not a failure
      for (let i = 0; i < 30 && !landed(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      return layersRef.current.some((layer) => layer.id === layerId);
    }
    await sendLayerProps(layerId, props as Partial<LayerModel>);
    return waitForLayerState(() => {
      const live = layersRef.current.find((layer) => layer.id === layerId);
      return Boolean(live && Object.entries(props).every(([key, value]) => key === 'meta'
        ? (live.meta?.paletteColor ?? null) === (props.meta?.paletteColor ?? null)
        : live[key as keyof LayerModel] === value));
    });
  };

  // Keep this workspace's own handle on the project access (傳送至聊天室 composites from it)
  const projectAccessLocalRef = useRef<CanvasProjectAccess | null>(null);
  const registerProjectAccess = useCallback((access: CanvasProjectAccess | null) => {
    if (access && isInfiniteCanvas) {
      access.getContentBounds = () => layerManagerRef.current?.getContentBounds() ?? null;
      access.getInfiniteExportFrame = () => frameStore.frame;
      access.renderRegionCanvas = ({ x, y, width: w, height: h }, transparent) => {
        const manager = layerManagerRef.current;
        if (!manager) throw new Error(t.navbar.projectLoading);
        return manager.renderCompositeCanvas({ rect: { x, y, w, h }, transparent });
      };
    }
    projectAccessLocalRef.current = access;
    onRegisterGetLayerCanvases?.(access);
  }, [onRegisterGetLayerCanvases, isInfiniteCanvas, frameStore, t.navbar.projectLoading]);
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
    // A lifted 停筆變形 shape is written before another tool can touch the layer
    strokePipelineRef.current?.commitQuickShapeEdit();
    if (!applyingSubToolRef.current) {
      const previousToolForSync = currentToolRef.current;
      const sub = subToolStore.syncFromToolType(tool, { bucketMode, bucketReference });
      if (sub?.categoryId === 'fill' || sub?.categoryId === 'select' || sub?.categoryId === 'vector' ||
        sub?.categoryId === 'blend' || sub?.categoryId === 'comic' ||
        (sub?.categoryId === 'gradient' && previousToolForSync !== 'gradient') ||
        (sub?.categoryId === 'shape' && previousToolForSync !== 'shape')) {
        applySubTool(sub, preset);
        return;
      }
    }
    if (activePluginToolRef.current) clearPluginTool();
    const previousTool = currentToolRef.current;
    if (tool === 'eyedropper' && previousTool !== 'eyedropper') toolBeforeEyedropperRef.current = previousTool;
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
    if (tool !== previousTool) setSelectedBrushId(isBrushTool(tool) ? loadSelectedBrushPreset(tool) : null);
    if (preset) {
      applyBrushProps(preset);
      return;
    }
    // Only the eraser erases: a stale flag made the vector pen erase on vector layers.
    // The fill tools keep the Transparent Color: the bucket and smart fill then erase.
    const currentBrushProps = brushPropsRef.current ?? brushProps;
    const keepsTransparent = tool === 'pencil' || tool === 'brush' ||
      ((tool === 'bucket' || tool === 'smart_fill' || tool === 'shape' || tool === 'gradient') && previousTool !== 'eraser');
    if (tool !== 'eraser' && currentBrushProps.isEraser && !keepsTransparent) {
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
      const keepTransparent = tool !== 'eraser' && previousTool !== 'eraser' && Boolean(currentBrushProps.isEraser);
      applyBrushProps({ ...currentBrushProps, ...loadBrushTool(tool), color: currentBrushProps.color, ...(keepTransparent ? { isEraser: true } : {}) } as BrushProperties);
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
  useColorKeys({ brushProps, onUpdateBrushProps: handleBrushPropsChange });
  /** A drawing colour picked from the canvas or a picture; returns the colour it became */
  const pickDrawingColor = (hex: string): string => {
    const color = pickedColor(hex, slotColor(brushPropsRef.current ?? brushProps, 'fg'));
    handleBrushPropsChange({ color, isEraser: false });
    recordUsedColor(color);
    return color;
  };

  // 筆刷隨機變化: nudge the current brush and colour; every press starts from the same base, revert goes back
  const brushVariationSessionRef = useRef<BrushVariationSession | null>(null);
  const [brushVariation, setBrushVariationState] = useState<BrushVariationAmounts>(() => loadBrushVariation());
  const [brushVariationRevertable, setBrushVariationRevertable] = useState(false);
  const setBrushVariation = (amounts: BrushVariationAmounts) => {
    const next = normalizeBrushVariation(amounts);
    setBrushVariationState(next);
    saveBrushVariation(next);
  };
  // Alt+X starts with Alt, which already swapped in the held eyedropper: go back to the brush first
  const leaveAltEyedropper = () => {
    const back = altEyedropperBackRef.current;
    if (!back) return;
    altEyedropperBackRef.current = null;
    if (currentToolRef.current === 'eyedropper') handleSelectTool(back);
  };
  const varyBrush = () => {
    leaveAltEyedropper();
    if (!isBrushTool(currentToolRef.current)) return;
    const session = (brushVariationSessionRef.current ??= new BrushVariationSession());
    const current = brushPropsRef.current ?? brushProps;
    const varied = session.vary(current, brushVariation, {
      maxSize: MAX_BRUSH_SIZE,
      keepColor: Boolean(current.isEraser) || currentToolRef.current === 'eraser',
    });
    handleBrushPropsChange(varied);
    setBrushVariationRevertable(true);
  };
  const revertBrushVariation = () => {
    leaveAltEyedropper();
    const session = brushVariationSessionRef.current;
    const base = session?.revert(brushPropsRef.current ?? brushProps);
    setBrushVariationRevertable(false);
    if (base) handleBrushPropsChange(base);
  };
  const canRevertBrushVariation = brushVariationRevertable
    && Boolean(brushVariationSessionRef.current?.canRevert(brushProps));

  function applySubTool(sub: SubToolDef, preset?: BrushProperties) {
    const params = subToolStore.getSubToolParams(sub.id);
    applyingSubToolRef.current = true;
    try {
      if (params.bucketMode !== undefined) setBucketMode(params.bucketMode);
      // The reference choice (marked layers / visible / current) is global: switching tools keeps it.
      if (params.bucketTolerance !== undefined) setBucketTolerance(params.bucketTolerance);
      if (params.bucketExpand !== undefined) setBucketExpand(params.bucketExpand);
      if (sub.id === 'fill_bucket') setBucketGap(params.bucketGap ?? 0);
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
      if (sub.categoryId === 'shape') {
        // The shape is the sub tool's own (圖形 sub tools); the rest is remembered per sub tool
        const subtype = sub.defaultParams?.shapeSubtype;
        if (subtype) setShapeSubtype(subtype);
        if (params.shapeFillMode !== undefined) setShapeFillMode(params.shapeFillMode);
        if (params.shapeLineWidth !== undefined) setShapeLineWidth(params.shapeLineWidth);
        if (params.shapeCornerRadius !== undefined) setShapeCornerRadius(params.shapeCornerRadius);
        if (params.shapePolygonSides !== undefined) setShapePolygonSides(params.shapePolygonSides);
      }
      if (sub.categoryId === 'gradient') {
        const fallback = defaultGradientConfig(sub.id);
        const nextCfg = normalizeGradientConfig(params.gradientConfig ?? sub.defaultParams?.gradientConfig ?? fallback, sub.id);
        if (!params.gradientConfig && params.gradientType !== undefined) {
          setGradientConfig({ ...nextCfg, shape: params.gradientType });
        } else {
          setGradientConfig(nextCfg);
        }
      }
      if (sub.categoryId === 'ruler') {
        const lens = sub.id.slice('ruler_'.length);
        if (lens === 'wide' || lens === 'fisheye' || lens === 'planet') applyLensPreset(lens, true);
        else RulerManager.getInstance().activateRulerSubTool(sub.id);
      }
      if (sub.categoryId === 'vector') {
        if (params.vectorEraserMode !== undefined) setVectorEraserMode(params.vectorEraserMode);
        if (params.vectorIntersectOtherLayers !== undefined) setVectorIntersectOtherLayers(params.vectorIntersectOtherLayers);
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

  const handleBucketReferenceChange = (reference: typeof bucketReference) => setBucketReference(reference);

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
        params = { bucketMode, bucketTolerance, bucketExpand, bucketGap };
        break;
      case 'fill_enclose':
        params = {
          smartFillMode: currentTool === 'paint_unfilled' ? 'paint' : 'enclose',
          gapClosingRadius,
          expandRadius,
          brushSize: brushProps.size,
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
  }, [subToolState.activeSubToolId, appliedSubToolId, currentTool, bucketMode, bucketTolerance, bucketExpand, bucketGap,
    gapClosingRadius, expandRadius, brushProps.antiAlias, brushProps.eraserMode, brushProps.opacity, brushProps.minSize, brushProps.dynamics, lassoOutlineEnabled, lassoFillErase, brushProps.size]);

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
    if (id !== appliedSubToolId || id !== subToolStore.getState().activeSubToolId) return;
    const shapeSub = findSubTool(id);
    if (shapeSub?.categoryId === 'shape') {
      if (currentTool !== 'shape' || shapeSub.defaultParams?.shapeSubtype !== shapeSubtype) return;
      const shapeParams: SubToolParams = { shapeFillMode, shapeLineWidth, shapeCornerRadius };
      if (shapeSubtype === 'polygon') shapeParams.shapePolygonSides = shapePolygonSides;
      const savedShape = subToolStore.getSubToolParams(id);
      if (Object.entries(shapeParams).some(([key, value]) => !Object.is(value, savedShape[key]))) {
        subToolStore.updateSubToolParams(id, shapeParams);
      }
      return;
    }
    if (shapeSub?.categoryId === 'gradient') {
      if (currentTool !== 'gradient') return;
      const savedGrad = subToolStore.getSubToolParams(id);
      if (savedGrad.gradientType !== gradientConfig.shape || JSON.stringify(savedGrad.gradientConfig) !== JSON.stringify(gradientConfig)) {
        subToolStore.updateSubToolParams(id, {
          gradientType: gradientConfig.shape,
          gradientConfig: cloneGradientConfig(gradientConfig),
        });
      }
      return;
    }
    if (currentTool !== id) return;
    const brushSize = brushProps.size;
    let params: SubToolParams;
    switch (id) {
      case 'vector_pen':
      case 'vector_reshape': params = { brushSize }; break;
      case 'vector_bezier': params = { brushSize, bezierMode }; break;
      case 'vector_width': params = { brushSize, vectorWidthMode }; break;
      case 'vector_eraser': params = { brushSize, vectorEraserMode, vectorIntersectOtherLayers }; break;
      case 'smudge': params = { brushSize, brushStrength: brushProps.flow, smudgeMode }; break;
      case 'blur': params = { brushSize, brushStrength: brushProps.flow }; break;
      case 'liquify':
        params = { brushSize: liquifyRadius, liquifyMode, liquifyStrength, liquifyHardness, liquifyRefAreaOnly };
        break;
      default: return;
    }
    const saved = subToolStore.getSubToolParams(id);
    if (Object.entries(params).some(([key, value]) => !Object.is(value, saved[key]))) {
      subToolStore.updateSubToolParams(id, params);
    }
  }, [subToolState.activeSubToolId, appliedSubToolId, currentTool, brushProps.size, bezierMode, vectorWidthMode, vectorEraserMode, vectorIntersectOtherLayers,
    brushProps.flow, smudgeMode, liquifyRadius, liquifyMode, liquifyStrength, liquifyHardness, liquifyRefAreaOnly,
    shapeSubtype, shapeFillMode, shapeLineWidth, shapeCornerRadius, shapePolygonSides, gradientConfig]);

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
    if (!isBrushTool(currentTool)) return;
    saveBrushTool(currentTool, brushProps);
    saveBrushPresetState(currentTool, selectedBrushId, brushProps);
  }, [brushProps, currentTool, selectedBrushId]);
  const resetBrushTool = () => {
    if (!isBrushTool(currentTool)) return;
    if (selectedBrushId) clearBrushPresetAdjustments(selectedBrushId);
    const picked = getBrushLibrary().brushes.find((brush) => brush.id === selectedBrushId);
    if (picked && brushToolForPreset(picked) === currentTool) {
      // A library brush goes back to its own values and stays the chosen one
      withBrushPictures(picked, (preset) => resetBrushRef.current(preset));
      return;
    }
    setSelectedBrushId(null);
    applyBrushProps({ ...brushProps, ...BRUSH_TOOL_DEFAULTS[currentTool], color: brushProps.color } as BrushProperties);
  };

  /** 選取範圍轉筆尖: the selection becomes the brush tip (switching to the brush when another tool is active) */
  const handleTipFromSelection = async (keepColor = false) => {
    const url = await selection.selectionToBrushTip(keepColor);
    if (!url) return;
    const current = brushPropsRef.current ?? brushProps;
    const next = { ...current, customBrushUrl: url, tipKeepColor: keepColor };
    if (isBrushTool(currentToolRef.current) && !current.isEraser) applyBrushProps(next);
    else handleSelectTool('brush', { ...next, isEraser: false });
    warn(t.selectionPlus.brushTipDone, 1800);
  };

  const handleClearCustomBrush = () => {
    if (brushRendererRef.current) {
      brushRendererRef.current.clearCustomBrush();
      setBrushProps(brushRendererRef.current.getProperties());
    }
  };

  // A brush's pictures may have to be read first: by then this has to work with the state of that moment
  const brushPickSeqRef = useRef(0);
  const pickBrushRef = useRef<(preset: AtelierBrushPreset) => void>(() => {});
  const resetBrushRef = useRef<(preset: AtelierBrushPreset) => void>(() => {});
  const handleApplyPreset = (picked: AtelierBrushPreset, then?: () => void) => {
    const seq = ++brushPickSeqRef.current;
    withBrushPictures(picked, (preset) => {
      if (seq !== brushPickSeqRef.current) return;
      pickBrushRef.current(preset);
      then?.();
    });
  };
  resetBrushRef.current = (preset) =>
    applyBrushProps(brushPropsFromPreset(preset, { color: brushProps.color, secondaryColor: brushProps.secondaryColor }));
  pickBrushRef.current = (preset) => {
    recordBrushUse(preset.id);
    handleSelectTool(brushToolForPreset(preset), {
      ...brushPropsFromPreset(preset, { color: brushProps.color, secondaryColor: brushProps.secondaryColor }),
      // The size / stabilizer / anti-aliasing last used with this brush win over its stored defaults
      ...loadBrushPresetAdjustments(preset.id),
    });
    setSelectedBrushId(preset.id);
  };

  // 工作流按鈕: the buttons read and put back tool + brush + colour through this host
  const workflowHostRef = useRef<WorkflowHost | null>(null);
  const finishWorkflowRef = useRef<WorkflowHost['apply']>(() => {});
  finishWorkflowRef.current = (preset) => {
    const patch: Partial<BrushProperties> = {};
    if (preset.color) patch.color = preset.color;
    if (preset.opacity !== null) patch.opacity = preset.opacity;
    if (Object.keys(patch).length) handleBrushPropsChange(patch);
    if (preset.size !== null && isBrushTool(currentToolRef.current)) setSizeValue(preset.size);
    if (preset.color) recordUsedColor(preset.color);
  };
  workflowHostRef.current = {
    capture: () => {
      const props = brushPropsRef.current ?? brushProps;
      const subToolId = subToolState.activeSubToolId;
      const brush = selectedBrushId && isBrushTool(currentToolRef.current)
        ? getBrushLibrary().brushes.find((item) => item.id === selectedBrushId) ?? null
        : null;
      const sub = findSubTool(subToolId);
      const name = brush ? brushDisplayName(brush, t) : sub ? getLocalizedSubTool(sub.id, t).label : subToolId;
      return { name, subToolId, brushId: brush?.id ?? null, color: props.color, size: props.size, opacity: props.opacity };
    },
    apply: (preset) => {
      const brush = preset.brushId ? getBrushLibrary().brushes.find((item) => item.id === preset.brushId) : undefined;
      if (brush) {
        handleApplyPreset(brush, () => finishWorkflowRef.current(preset));
        return;
      }
      if (findSubTool(preset.subToolId as SubToolId)) handleSelectSubTool(preset.subToolId as SubToolId);
      if (preset.brushId) warn(t.quickActions.workflowMissingBrush, 2000);
      finishWorkflowRef.current(preset);
    },
  };
  useEffect(() => registerWorkflowHost({
    capture: () => workflowHostRef.current!.capture(),
    apply: (preset) => workflowHostRef.current?.apply(preset),
  }), []);

  const [savePreset, setSavePreset] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!isBrushSettingsOpen || !selectedBrushId) {
      setSavePreset(null);
      return;
    }
    const updateName = () => {
      const brush = getBrushLibrary().brushes.find((item) => item.id === selectedBrushId);
      setSavePreset((previous) => {
        if (!brush) return null;
        const name = brushDisplayName(brush, t);
        if (previous?.id === brush.id && previous.name === name) return previous;
        return { id: brush.id, name };
      });
    };
    const unsubscribe = subscribeBrushLibrary(updateName);
    updateName();
    return () => {
      unsubscribe();
    };
  }, [isBrushSettingsOpen, selectedBrushId, t]);

  const handleSaveBrushToPreset = async () => {
    if (!selectedBrushId) return false;
    try {
      if (!getBrushLibrary().brushes.some((brush) => brush.id === selectedBrushId)) return false;
      await updateBrushLibrary((library) => {
        const current = library.brushes.find((brush) => brush.id === selectedBrushId);
        if (!current) throw new Error('Brush preset no longer exists');
        const snapshot = brushPresetFromProps(brushProps, current);
        return { ...library, brushes: library.brushes.map((brush) => brush.id === snapshot.id ? snapshot : brush) };
      });
      clearBrushPresetAdjustments(selectedBrushId);
      return true;
    } catch {
      return false;
    }
  };

  // Screentone Permanent Baking
  const handleBakeScreentone = (
    layerId: string,
    params: { density: number; angleRad: number; dotScale: number }
  ) => {
    if (rejectPixelEdit(layersRef.current.find((layer) => layer.id === layerId))) return;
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
    if (rejectPixelEdit(activeLayerRef.current)) return false;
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
    filterResultRef.current = [];
    filterSplitViewRef.current?.detach();
    if (layerManagerRef.current) layerManagerRef.current.comparedTexture = null;
    const preview = filterPreviewRef.current;
    if (!preview) return;
    filterPreviewRef.current = null;
    if (preview.kind === 'overlay' && preview.before) preview.before.destroy(true);
    if (layerManagerRef.current?.isContextLost()) return;
    if (preview.kind === 'layers') {
      for (const entry of preview.entries) {
        if (!entry.item.sprite.destroyed) entry.item.sprite.texture = entry.item.renderTexture;
        entry.texture.destroy(true);
      }
    } else {
      layerManagerRef.current?.setFilterOverlay(null);
      preview.texture.destroy(true);
    }
    requestRenderRef.current();
  };

  /** Puts one layer's own texture back (its filter has been applied); the other previewed layers stay as they are */
  const endLayerPreview = (item: FilterLayerItem) => {
    const preview = filterPreviewRef.current;
    if (preview?.kind !== 'layers' || !preview.entries.some((entry) => entry.item === item)) return;
    if (preview.entries.length === 1) {
      clearFilterPreview();
      return;
    }
    filterPreviewRef.current = { ...preview, entries: preview.entries.filter((entry) => entry.item !== item) };
    if (layerManagerRef.current?.isContextLost()) return;
    if (!item.sprite.destroyed) item.sprite.texture = item.renderTexture;
    preview.entries.find((entry) => entry.item === item)?.texture.destroy(true);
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
    if (lm) lm.comparedTexture = null;
    if (!lm || lm.isContextLost() || !preview || (preview.kind === 'layers' && preview.entries.length > 1) || !split.enabled) {
      if (view.attached) {
        view.detach();
        requestRenderRef.current();
      }
      return;
    }
    const after = preview.kind === 'layers' ? preview.entries[0].item.sprite : lm.getFilterOverlaySprite();
    if (!after || after.destroyed) {
      view.detach();
      return;
    }
    let before: RenderTexture | null = null;
    if (preview.kind === 'layers') {
      // Asked for as `rt`: taking renderTexture counts as a change, and the next preview would read it all again
      const { item } = preview.entries[0];
      before = item.rt ?? item.renderTexture;
      lm.comparedTexture = before;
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

  syncFilterSplitRef.current = syncFilterSplit;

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
    filterWorkerRef.current?.release();
    showFilterRefining(false);
    setFilterBusy(false);
    clearFilterPreview();
    filterPoint.clear();
    forgetFilterHistogram();
    setFilterMenuOpen(false);
    setIsColorCurvesOpen(false);
    setIsGradientMapOpen(false);
    setIsColorRefOpen(false);
  };

  const chooseFilter = (id: string | null, applyToNewLayer = filterApplyNewLayerRef.current) => {
    const def = getFilter(id);
    const filterTargets = getFilterLayers(def);
    if (id && !applyToNewLayer && filterTargets.length === 0 && rejectAdjustmentPixels(activeLayerRef.current)) return;
    if (def?.tool) {
      // Liquify and mesh warp are tools of their own: the menu only opens them
      closeFilters();
      if (def.tool === 'liquify') shortcutActionsRef.current.selectTool('liquify');
      else shortcutActionsRef.current.transform('mesh');
      return;
    }
    const layer = filterTargets[0]?.model ?? activeLayerRef.current;
    if (def && !applyToNewLayer && filterTargets.length === 0 && !filterFitsLayer(def, activeLayerRef.current?.layerType)) {
      setPermissionWarning(t.filters.lineartNotOnMask);
      setTimeout(() => setPermissionWarning(null), 3000);
      return;
    }
    cancelFilterWork();
    filterWorkerRef.current?.release();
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
    setIsColorRefOpen(def?.dialog === 'colorTransfer');
  };

  /** Text, vector, and independent 3D layers are redrawn from their structured source */
  const isRedrawnLayer = (layer: LayerModel | null | undefined) =>
    layer?.layerType === 'text' || layer?.layerType === 'vector' || layer?.layerType === 'scene3d' || isDrivenLiveLayer(layer);

  const getFilterLayers = (def?: ReturnType<typeof getFilter>) => {
    if (!canvas || !isEngineReady || transformLayerIdRef.current) return [];
    const lm = layerManagerRef.current;
    if (!lm) return [];
    const models = collectFilterTargetLayers(
      layersRef.current, activeLayerRef.current, selectedLayerIdsRef.current, canEditPixels, def,
    );
    const items: Array<NonNullable<ReturnType<LayerManager['getLayerItem']>>> = [];
    for (const model of models) {
      const item = lm.getLayerItem(model.id);
      if (item) items.push(item);
    }
    return items;
  };

  const getFilterLayer = (def?: ReturnType<typeof getFilter>) => {
    const items = getFilterLayers(def);
    if (!items.length) return null;
    const activeId = activeLayerRef.current?.id;
    return (activeId && items.find((entry) => entry.model.id === activeId)) || items[0];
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
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    if (cleanup) setCleanup(null);
    const def = getFilter(id);
    if (id && !def) return;
    if (def?.tool) {
      if (rejectAdjustmentPixels(activeLayerRef.current)) return;
      if (canUseFilterTool(def.tool)) openFilterUI(id, false);
      return;
    }
    if (isInfiniteCanvas && !selectionEngineRef.current?.hasSelection()) {
      warn(t.infiniteCanvas.filter, 4500);
      return;
    }
    const targets = getFilterLayers(def);
    if (targets.length > 0) {
      setFilterApplyNewLayer(false);
      openFilterUI(id, false);
      return;
    }
    if (rejectAdjustmentPixels(activeLayerRef.current)) return;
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
  function openFilterFromShortcut(id: 'curves' | 'gradient' | 'colorAdjust') { openFilterRef.current(id); }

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

  const currentFilterTargets = getFilterLayers(getFilter(layerFilterId));
  const filterTargetOptions: FilterTargetOptions = {
    applyToNewLayer: filterApplyNewLayer,
    canApplyCurrent: currentFilterTargets.length > 0,
    canCreateNewLayer: canCreateFilterLayer,
    includeBackground: filterIncludeBg,
    targetLayerCount: currentFilterTargets.length,
    celCount: selectedLayerIds.size < 2 ? new Set(celScope.resolve(activeLayer?.id)?.targets.map((target) => target.celId)).size : 0,
    // A new selection changes what the filter works on as much as another layer does
    targetKey: `${currentFilterTargets.map((entry) => entry.model.id).join(',')}|${selection.selectionRevision}`,
    memoryPlan: filterMemoryPlan,
    onToggleNewLayer: handleToggleFilterNewLayer,
    onToggleBackground: handleToggleFilterIncludeBg,
  };

  const computeLayerFilter = async (
    filter: FilterJob, source: Uint8Array, width: number, height: number, mask: Uint8Array | null | undefined,
    options: { draft: number; previewOnly: boolean; histogram: boolean; region?: FilterRegion },
  ) => {
    const def = getFilter(filter.id);
    const values = { ...filter.values, currentColor: brushPropsRef.current?.color ?? brushProps.color };
    if (def?.source === 'plugin') {
      const client = pluginFilterWorkerRef.current ??= new PluginFilterWorkerClient();
      const result = await client.run(def, new Uint8Array(source), width, height, values, mask, {
        draft: options.draft, previewOnly: options.previewOnly, isTouch: coarsePointer(), region: options.region,
      });
      return result ? { output: result.output, histogram: undefined } : null;
    }
    const client = filterWorkerRef.current ??= new FilterWorkerClient();
    return client.run(filter.id, new Uint8Array(source), width, height, values, mask, options);
  };

  /** The part of the canvas a filter reads and the part it can change with the current selection */
  const filterAreaFor = (filter: FilterJob, mask: Uint8Array | null | undefined, tileSize: number): FilterArea => {
    // Measured with the sliders at their widest, so moving one never needs another read
    const widest = { ...filter.values };
    for (const param of getFilter(filter.id)?.params ?? []) {
      if (param.kind === 'range') widest[param.key] = Math.max(Math.abs(param.min), Math.abs(param.max));
    }
    const reach = filterReach(filter.id, widest);
    return filterArea(reach === null ? null : Math.max(reach, filterReach(filter.id, filter.values) ?? 0),
      mask ? selectionEngineRef.current?.getSelection()?.bounds : null, canvas?.width ?? 0, canvas?.height ?? 0, tileSize);
  };

  /** Runs a filter on pixels covering area.input; the output covers area.rect */
  const computeFilterArea = async (
    filter: FilterJob, source: FilterSource, area: FilterArea,
    options: { draft: number; previewOnly: boolean; histogram: boolean; keepAlpha: boolean },
  ): Promise<{ output: Uint8Array; histogram?: Uint32Array; draft: boolean } | null> => {
    const { keepAlpha, histogram } = options;
    if (getFilter(filter.id)?.source === 'plugin') {
      const result = await computeLayerFilter(filter, source.pixels, source.width, source.height, keepAlpha ? undefined : source.mask, options);
      if (!result) return null;
      if (keepAlpha) preserveFilteredAlpha(source.pixels, result.output, source.mask);
      return { output: cutPixels(result.output, area.input, area.rect), draft: options.draft > 0 };
    }
    const client = filterWorkerRef.current ??= new FilterWorkerClient();
    const values = { ...filter.values, currentColor: brushPropsRef.current?.color ?? brushProps.color };
    const result = await client.runOn(source, filter.id, values, {
      histogram, keepAlpha, draft: options.draft || undefined,
      part: sameRect(area.input, area.rect) ? undefined : { ...area.rect, x: area.rect.x - area.input.x, y: area.rect.y - area.input.y },
    });
    return result && { output: result.output, histogram: result.histogram, draft: Boolean(result.draft) };
  };

  const computeLargeFilterPatch = async (
    lm: LayerManager, filter: FilterJob, layerId: string | null, includeBg: boolean, current: () => boolean,
    mask: Uint8Array | null | undefined, alphaLocked: boolean,
  ) => {
    if (!canvas) return null;
    const { width, height } = canvas;
    const bounds = selectionEngineRef.current?.getSelection()?.bounds;
    const options = { draft: 0, previewOnly: false, histogram: false };
    const def = getFilter(filter.id);
    const plugin = def?.source === 'plugin';
    const local = plugin || filterUsesLocalPixels(filter.id);
    const sample = local ? null : await lm.readFilterThumbnailPixels(layerId, includeBg, lm.deviceProfile.isConstrained ? 1536 : 2048);
    if (!current() || (!local && !sample)) return null;
    const overview = sample && await computeLayerFilter(
      scaleFilterJob(filter, width, height, sample.width / width, sample.height / height),
      sample.pixels, sample.width, sample.height, null, options,
    );
    if (!current() || (sample && !overview)) return null;
    // A shader that has to see everything at once gets one area around the selection, in full detail
    let whole: { rect: Rect; output: Uint8Array } | null = null;
    if (plugin && def.wholeImage) {
      const rect = windowAround(
        bounds ?? { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 }, width, height, lm.deviceProfile.isConstrained ? 2048 : 4096,
      );
      if (!rect) throw new PluginFilterError(def.pluginName ?? filter.id, new FilterTooLargeError());
      const [source] = layerId ? await lm.readAsync(layerId, [rect]) : await lm.readCompositeRegionsAsync([rect], includeBg);
      if (!current()) return null;
      const result = await computeLayerFilter(filter, source, rect.w, rect.h, null, {
        ...options, region: { ...rect, canvasWidth: width, canvasHeight: height },
      });
      if (!current() || !result) return null;
      whole = { rect, output: result.output };
    }
    return buildTiledFilterPatch({
      filter, width, height, newLayer: layerId === null, current, bounds,
      pad: plugin ? (whole ? 0 : def.tilePadding ?? 0) : undefined,
      budget: (lm.deviceProfile.isConstrained ? 96 : 384) * 1048576,
      read: async (rect) => (layerId ? await lm.readAsync(layerId, [rect]) : await lm.readCompositeRegionsAsync([rect], includeBg))[0],
      compute: async (source, rect) => {
        const localMask = readFilterMask(mask, width, rect);
        if (whole) {
          const output = new Uint8Array(source);
          for (let y = Math.max(rect.y, whole.rect.y); y < Math.min(rect.y + rect.h, whole.rect.y + whole.rect.h); y++) {
            for (let x = Math.max(rect.x, whole.rect.x); x < Math.min(rect.x + rect.w, whole.rect.x + whole.rect.w); x++) {
              const from = ((y - whole.rect.y) * whole.rect.w + x - whole.rect.x) * 4;
              const to = ((y - rect.y) * rect.w + x - rect.x) * 4;
              const coverage = alphaLocked ? 1 : (localMask?.[to / 4] ?? 255) / 255;
              for (let c = 0; c < 4; c++) output[to + c] = Math.round(source[to + c] * (1 - coverage) + whole.output[from + c] * coverage);
            }
          }
          if (alphaLocked) preserveFilteredAlpha(source, output, localMask);
          return output;
        }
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
        const result = await computeLayerFilter(filter, source, rect.w, rect.h, alphaLocked ? undefined : localMask, {
          ...options, region: { ...rect, canvasWidth: width, canvasHeight: height },
        });
        if (!result) return null;
        if (alphaLocked) preserveFilteredAlpha(source, result.output, localMask);
        return result.output;
      },
    });
  };

  /** Settings that make two runs of a filter the same (the painting colour is one of them) */
  const filterResultKey = (filter: FilterJob) =>
    JSON.stringify([filter.id, filter.values, brushPropsRef.current?.color ?? brushProps.color]);

  /** The finished preview of `item`, if it still matches the layer, the selection and these settings */
  const takeFilterResult = (item: FilterPreviewResult['item'], filter: FilterJob) => {
    const list = filterResultRef.current;
    filterResultRef.current = [];
    const key = filterResultKey(filter);
    const mask = selectionEngineRef.current?.getMaskArray();
    const kept = list.find((entry) => entry.item === item);
    if (!kept || kept.version !== item.version || kept.key !== key ||
      kept.mask !== mask || kept.alphaLocked !== Boolean(item.model.alphaLocked)) return null;
    return kept;
  };

  /** Finished previews matching every layer in `items` for the same filter, selection and alpha lock */
  const takeFilterResults = (items: ReadonlyArray<FilterPreviewResult['item']>, filter: FilterJob) => {
    const list = filterResultRef.current;
    filterResultRef.current = [];
    const out = new Map<string, FilterPreviewResult>();
    const key = filterResultKey(filter);
    const mask = selectionEngineRef.current?.getMaskArray();
    for (const item of items) {
      const kept = list.find((entry) => entry.item === item);
      if (kept && kept.version === item.version && kept.key === key &&
        kept.mask === mask && kept.alphaLocked === Boolean(item.model.alphaLocked)) {
        out.set(item.model.id, kept);
      }
    }
    return out;
  };

  const applyFilterToLayer = async (
    layerId: string, filter: FilterJob, isCurrent = () => true, reuse: FilterPreviewResult | null = null,
    /** Called right after the layer holds the result (its preview can go, without the old picture flashing by) */
    written?: () => void,
  ): Promise<'ok' | 'unchanged' | AutoActionErrorCode> => {
    const layer = layersRef.current.find((entry) => entry.id === layerId);
    if (!layer) return 'no_layer';
    if (rejectAdjustmentPixels(layer) || isRedrawnLayer(layer) || !canEditPixels(layer)) return 'not_editable';
    const def = getFilter(filter.id);
    if (!def) return 'filter_unavailable';
    if (isInfiniteCanvas && !selectionEngineRef.current?.hasSelection()) {
      warn(t.infiniteCanvas.filter, 4500);
      return 'unchanged';
    }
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
    // The finished preview already is this filter's result (checked against a fresh read below)
    const kept = reuse?.item === item && reuse.mask === mask && reuse.alphaLocked === Boolean(layer.alphaLocked) ? reuse : null;
    const area = kept?.area ?? filterAreaFor(filter, mask, engine.tileSize);
    const { input, rect } = area;
    let source = kept?.source;
    if (!source) {
      const pixels = await readLayerArea(lm, layerId, input, isStale);
      if (!pixels) return 'filter_failed';
      source = { pixels, width: input.w, height: input.h, mask: maskOver(mask, width, height, input) };
    }
    const result = kept ?? await computeFilterArea(filter, source, area, {
      draft: 0, previewOnly: false, histogram: false, keepAlpha: Boolean(layer.alphaLocked),
    });
    if (!result || isStale()) return 'filter_failed';

    const { output } = result;
    const version = item.version;
    const untouched = await layerAreaIs(lm, layerId, input, source.pixels, isStale);
    if (untouched === null) return 'filter_failed';
    if (!untouched) {
      warn(t.filters.layerChanged, 3500);
      return 'filter_failed';
    }
    const changed = await changedFilterTiles(cutPixels(source.pixels, input, rect), output, rect, engine.tileSize, isStale);
    if (!changed) return 'filter_failed';
    if (!changed.after.length) return 'unchanged';
    const [beforeTiles, afterTiles] = await Promise.all([compressTiles(changed.before), compressTiles(changed.after)]);
    if (isStale()) return 'filter_failed';
    const live = layersRef.current.find((entry) => entry.id === layerId);
    if (!live || !canEditPixels(live) || isRedrawnLayer(live) || live.alphaLocked !== layer.alphaLocked) return 'not_editable';
    if (item.version !== version) {
      warn(t.filters.layerChanged, 3500);
      return 'filter_failed';
    }

    const label = filterLabel(def, t, language);
    // A whole layer is copied from its finished preview on the GPU; sending it up again would hold the page
    const preview = kept && filterPreviewRef.current?.kind === 'layers'
      ? filterPreviewRef.current.entries.find((entry) => entry.item === item)?.texture : undefined;
    if (!preview || rect.w !== width || rect.h !== height || !lm.writeLayerFromTexture(layerId, preview)) {
      lm.writeRegion(layerId, rect.x, rect.y, rect.w, rect.h, output);
    }
    written?.();
    scopedUndoRef.current.push({
      opId: `op_filter_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId, opType: 'FILTER', beforeTiles, afterTiles, timestamp: Date.now(), desc: label,
    });
    updateUndoRedoState();
    commitTilePatch(layerId, afterTiles, false, label);
    return 'ok';
  };

  /** Shows a filter on one or more layers; the finished results are kept for Apply */
  const previewFilterOnLayers = async (
    filter: FilterJob, targets: readonly FilterLayerItem[], main: FilterLayerItem, request: number,
  ): Promise<boolean> => {
    const lm = layerManagerRef.current;
    const engine = tileEngineRef.current;
    const def = getFilter(filter.id);
    if (!lm || !engine || !canvas) return false;
    const { width, height } = canvas;
    const mask = selectionEngineRef.current?.getMaskArray();
    const area = filterAreaFor(filter, mask, engine.tileSize);
    const { input, rect } = area;
    const ids = targets.map((entry) => entry.model.id).join(',');
    const stale = () => request !== filterRequestRef.current || tileEngineRef.current !== engine || layerManagerRef.current !== lm ||
      filterApplyNewLayerRef.current || getFilterLayers(def).map((entry) => entry.model.id).join(',') !== ids;
    const kept = filterSourceRef.current;
    const reads = kept?.kind === 'layers' && kept.mask === mask && sameRect(kept.input, input) ? kept.entries : [];
    // Texture on screen from the last preview: fine to paint over while nothing outside `rect` can differ from the layer
    let current = targets.every((item) => reads.some((read) => read.item === item && read.version === item.version));
    /** `version`: the layer as read; null once something else has changed it */
    const entries: Array<{ item: FilterLayerItem; version: number | null; alphaLocked: boolean; source: FilterSource }> = [];
    for (const item of targets) {
      const { version } = item;
      let source = reads.find((read) => read.item === item && read.version === version)?.source;
      if (!source) {
        const pixels = await readLayerArea(lm, item.model.id, input, stale);
        if (!pixels) return false;
        source = { pixels, width: input.w, height: input.h, mask: maskOver(mask, width, height, input) };
      }
      entries.push({ item, version, alphaLocked: Boolean(item.model.alphaLocked), source });
    }

    let wantHistogram = def?.source !== 'plugin' && Boolean(def?.histogram) && !filterHistogramRef.current;
    const compute = async (draft: number) => {
      const outputs: Uint8Array[] = [];
      let drafted = false;
      for (const { item, source, alphaLocked } of entries) {
        const result = await computeFilterArea(filter, source, area, {
          histogram: wantHistogram && item === main, draft, previewOnly: true, keepAlpha: alphaLocked,
        });
        if (!result || stale()) return null;
        if (result.histogram) {
          wantHistogram = false;
          filterHistogramRef.current = result.histogram;
          setFilterHistogram(result.histogram);
          setFilterHistogramSample(sampleHistogramSource(source.pixels, source.width, source.height, source.mask));
        }
        drafted ||= result.draft;
        outputs.push(result.output);
      }
      return { outputs, drafted };
    };

    const show = async (outputs: readonly Uint8Array[]) => {
      filterResultRef.current = []; // it went with what is on the preview texture now
      const old = filterPreviewRef.current?.kind === 'layers' ? filterPreviewRef.current : null;
      const sameLayers = old?.entries.length === entries.length && old.entries.every((entry, index) => entry.item === entries[index].item);
      if (!sameLayers) clearFilterPreview();
      const whole = rect.w === width && rect.h === height;
      const reuse = old && sameLayers && sameRect(old.rect, rect) && (whole || current) ? old.entries : null;
      const next: Array<{ item: FilterLayerItem; texture: RenderTexture }> = [];
      for (const [index, entry] of entries.entries()) {
        const unchanged = entry.version !== null && entry.item.version === entry.version;
        // Resident while previewing (its one sprite shows the preview texture). Taking the texture counts as
        // a possible change, so the version after it is the one that goes with the read.
        const own = entry.item.renderTexture;
        entry.version = unchanged ? entry.item.version : null;
        // The kept reads stay good if this preview is given up half-way
        const read = filterSourceRef.current?.kind === 'layers' && filterSourceRef.current.entries.find((old) => old.source === entry.source);
        if (read && unchanged) read.version = entry.item.version;
        const texture = reuse?.[index].texture ?? (whole ? RenderTexture.create({ width, height, resolution: 1 }) : lm.copyTexture(own));
        next.push({ item: entry.item, texture });
        if (await paintPreviewArea(lm, texture, rect, outputs[index], stale)) continue;
        if (!reuse) for (const made of next) if (!made.texture.destroyed) made.texture.destroy(true);
        return false;
      }
      if (!reuse && filterPreviewRef.current?.kind === 'overlay') clearFilterPreview();
      const replaced = reuse || filterPreviewRef.current?.kind !== 'layers' ? [] : filterPreviewRef.current.entries;
      filterPreviewRef.current = { kind: 'layers', rect, entries: next };
      for (const { item, texture } of next) item.sprite.texture = texture;
      for (const { texture } of replaced) texture.destroy(true);
      const untouched = entries.flatMap(({ item, version, source }) => (version !== null && item.version === version ? [{ item, version, source }] : []));
      current = untouched.length === entries.length;
      // Once something else has changed a layer, the reads are not kept
      filterSourceRef.current = current ? { kind: 'layers', input, mask, entries: untouched } : null;
      syncFilterSplit();
      requestRenderRef.current();
      return true;
    };

    // A slow filter on a big layer: a draft from a shrunk copy first, then (unless the settings
    // change again meanwhile) the full preview, which also is what Apply uses
    let result = await compute(filterDraftFactor(def, input.w, input.h, coarsePointer()));
    if (!result) return false;
    if (result.drafted) {
      if (!await show(result.outputs)) return false;
      await new Promise((resolve) => setTimeout(resolve, FILTER_DRAFT_SETTLE_MS));
      if (stale()) return false;
      result = await compute(0);
      if (!result) return false;
    }
    if (!await show(result.outputs)) return false;
    const key = filterResultKey(filter);
    const { outputs } = result;
    filterResultRef.current = current
      ? entries.map(({ item, alphaLocked, source }, index) => ({ item, version: item.version, key, mask, alphaLocked, area, source, output: outputs[index] }))
      : [];
    return true;
  };

  const computeLayerFilterDialog = async (filter: FilterJob | null, previewOnly: boolean): Promise<boolean> => {
    if (autoActionBusyRef.current) return false;
    cancelFilterWork();
    if (!filter) { clearFilterPreview(); showFilterRefining(false); return true; }
    const request = filterRequestRef.current;
    const toNewLayer = filterApplyNewLayerRef.current;
    const includeBg = filterIncludeBgRef.current;
    const defForTargets = getFilter(filter.id);
    const targets = toNewLayer ? [] : getFilterLayers(defForTargets);
    const item = targets.length
      ? ((activeLayerRef.current && targets.find((entry) => entry.model.id === activeLayerRef.current!.id)) ?? targets[0])
      : null;
    if (!targets.length && activeLayerRef.current?.layerType === 'adjustment') {
      if (!previewOnly) rejectAdjustmentPixels(activeLayerRef.current);
      return false;
    }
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
      const cels = !previewOnly && !toNewLayer && selectedLayerIdsRef.current.size < 2 ? celScope.resolve(activeLayerRef.current?.id) : null;
      if (cels) {
        clearFilterPreview();
        const last = filter.last;
        const { easing: rampEasing, bezier: rampBezier } = celScopeStore.get();
        const rampCurve = { easing: rampEasing, bezier: rampBezier };
        const paramRanges = new Map((defForTargets?.params ?? []).map((param) => [
          param.key,
          param.kind === 'range'
            ? { step: param.step ?? 1, min: param.min, max: param.max }
            : ('step' in param ? { step: (param as { step?: number }).step } : undefined),
        ]));
        const { ok } = await celScope.run(cels, async (target) => {
          const model = layersRef.current.find((entry) => entry.id === target.layerId);
          if (!model) throw new Error('layer is gone');
          if (defForTargets && !filterFitsLayer(defForTargets, model.layerType)) return 'noMatch';
          const result = await applyFilterToLayer(target.layerId, last
            ? { id: filter.id, values: mixFilterValues(filter.values, last, target.t, (key) => paramRanges.get(key), rampCurve) } : filter);
          if (result === 'ok') return 'done';
          if (result === 'unchanged') return 'same';
          if (result === 'not_editable') return 'notYours';
          throw new Error(result);
        });
        return ok;
      }
      if (!previewOnly && targets.length > 1) {
        const reuseMap = takeFilterResults(targets, filter);
        const groupOpId = `op_filter_group_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        let appliedAny = false;
        scopedUndoRef.current.beginGroup(groupOpId);
        try {
          for (const targetItem of targets) {
            if (request !== filterRequestRef.current || filterApplyNewLayerRef.current) break;
            const result = await applyFilterToLayer(
              targetItem.model.id,
              filter,
              () => request === filterRequestRef.current && !filterApplyNewLayerRef.current &&
                layerManagerRef.current?.getLayerItem(targetItem.model.id) === targetItem,
              reuseMap.get(targetItem.model.id) ?? null,
              () => endLayerPreview(targetItem),
            );
            if (result === 'ok' || result === 'unchanged') appliedAny = true;
          }
        } finally {
          scopedUndoRef.current.endGroup();
          if (request === filterRequestRef.current) clearFilterPreview();
        }
        if (appliedAny) {
          updateUndoRedoState();
          requestRenderRef.current();
          const values = { ...filter.values };
          delete values.currentColor;
          autoActionRecorder.record({ kind: 'filter.apply', params: { filterId: filter.id, values } });
        }
        return appliedAny;
      }
      if (!previewOnly && item) {
        // The preview stays up until the layer holds the result (putting the layer's own texture back counts as a change)
        const reuse = takeFilterResult(item, filter);
        const result = await applyFilterToLayer(item.model.id, filter, () =>
          request === filterRequestRef.current && !filterApplyNewLayerRef.current && getFilterLayer(defForTargets) === item, reuse, () => endLayerPreview(item));
        if (request === filterRequestRef.current) clearFilterPreview();
        if (result === 'ok' || result === 'unchanged') {
          const values = { ...filter.values };
          delete values.currentColor;
          autoActionRecorder.record({ kind: 'filter.apply', params: { filterId: filter.id, values } });
        }
        return result === 'ok' || result === 'unchanged';
      }
      const mask = selectionEngineRef.current?.getMaskArray();
      if (previewOnly && !toNewLayer && lm.allowFullCanvasTextures) return await previewFilterOnLayers(filter, targets, item!, request);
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
          // A plugin shader is told the real canvas size and keeps its values; other filters get theirs scaled
          const shader = def.pluginFilterEngine === 'glsl';
          const pixelKeys = def.source === 'plugin' ? def.params.filter((p) => p.kind === 'range' && p.unit === 'px').map((p) => p.key) : [];
          const result = await computeLayerFilter(
            shader ? filter : scaleFilterJob(filter, width, height, sx, sy, pixelKeys), sample.pixels, sample.width, sample.height,
            item?.model.alphaLocked ? undefined : localMask, {
              draft: 0, previewOnly: true, histogram: Boolean(def.histogram) && !filterHistogramRef.current,
              region: shader ? { x: 0, y: 0, w: width, h: height, canvasWidth: width, canvasHeight: height } : undefined,
            });
          if (!result || !current()) return false;
          if (result.histogram) {
            filterHistogramRef.current = result.histogram;
            setFilterHistogram(result.histogram);
            setFilterHistogramSample(sampleHistogramSource(sample.pixels, sample.width, sample.height, item?.model.alphaLocked ? undefined : localMask));
          }
          if (item?.model.alphaLocked) preserveFilteredAlpha(sample.pixels, result.output, localMask);
          const existing = filterPreviewRef.current;
          const existingOverlayTex = existing?.kind === 'overlay' ? existing.texture : null;
          const texture = existingOverlayTex && existingOverlayTex.width === sample.width && existingOverlayTex.height === sample.height
            ? existingOverlayTex : RenderTexture.create({ width: sample.width, height: sample.height, resolution: 1 });
          if (texture !== existingOverlayTex) clearFilterPreview();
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
      // What is left: a filter of the visible picture, for a new layer
      const cached = filterSourceRef.current;
      const compVersion = lm.getVisibleCompositeVersion();
      const area = filterAreaFor(filter, mask, engine.tileSize);
      const { input, rect } = area;
      let source: FilterSource;
      if (previewOnly && cached?.kind === 'composite' && cached.version === compVersion && cached.includeBg === includeBg &&
        cached.mask === mask && sameRect(cached.input, input)) {
        source = cached.source;
      } else {
        const pixels = input.w === width && input.h === height
          ? await lm.readVisibleCompositeAsync(includeBg, Boolean(memoryPlan?.releaseCompositeAfterRead))
          : (await lm.readCompositeRegionsAsync([input], includeBg))[0];
        source = { pixels, width: input.w, height: input.h, mask: maskOver(mask, width, height, input) };
      }
      if (request !== filterRequestRef.current) return false;
      const def = getFilter(filter.id);
      let wantHistogram = previewOnly && Boolean(def?.histogram) && !filterHistogramRef.current;
      const stale = () => request !== filterRequestRef.current || tileEngineRef.current !== engine ||
        filterApplyNewLayerRef.current !== toNewLayer || filterIncludeBgRef.current !== includeBg;
      const compute = async (draft: number) => {
        const result = await computeFilterArea(filter, source, area, { histogram: wantHistogram, draft, previewOnly, keepAlpha: false });
        if (result?.histogram && request === filterRequestRef.current) {
          wantHistogram = false;
          filterHistogramRef.current = result.histogram;
          setFilterHistogram(result.histogram);
          setFilterHistogramSample(sampleHistogramSource(source.pixels, source.width, source.height, source.mask));
        }
        return result;
      };
      const showPreview = async (output: Uint8Array) => {
        const old = filterPreviewRef.current;
        const reuse = old?.kind === 'overlay' && old.rect && sameRect(old.rect, rect) ? old.texture : null;
        const texture = reuse ?? RenderTexture.create({ width, height, resolution: 1 });
        const painted = await paintPreviewArea(lm, texture, rect, output, stale);
        if (!painted) {
          if (!reuse && !texture.destroyed) texture.destroy(true);
          return false;
        }
        if (!reuse) clearFilterPreview();
        filterPreviewRef.current = { kind: 'overlay', texture, rect };
        const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
        lm.setFilterOverlay(texture, placement.overlayZIndex);
        syncFilterSplit();
        filterSourceRef.current = { kind: 'composite', input, mask, version: compVersion, includeBg, source };
        requestRenderRef.current();
        return true;
      };

      // A slow filter on a big picture: a draft from a shrunk copy first, then (unless the settings
      // change again meanwhile) the full preview
      let draft = previewOnly ? filterDraftFactor(def, input.w, input.h, coarsePointer()) : 0;
      if (previewOnly && memoryPlan?.forceDraft && !draft && def?.draft && input.w * input.h > 1_500_000) {
        draft = Math.max(2, Math.ceil(Math.sqrt((input.w * input.h) / 1_500_000)));
      }
      let result = await compute(draft);
      if (!result || stale()) return false;
      if (result.draft) {
        if (!await showPreview(result.output)) return false;
        await new Promise((resolve) => setTimeout(resolve, FILTER_DRAFT_SETTLE_MS));
        if (stale()) return false;
        result = await compute(0);
        if (!result || stale()) return false;
      }
      if (previewOnly) return await showPreview(result.output);

      clearFilterPreview();
      if (mask !== selectionEngineRef.current?.getMaskArray()) return false;
      const label = def ? filterLabel(def, t, language) : filter.id;
      const painted = await changedFilterTiles(null, result.output, rect, engine.tileSize, stale);
      if (!painted) return false;
      const afterTiles = await compressTiles(painted.after);
      if (stale() || layerManagerRef.current !== lm || mask !== selectionEngineRef.current?.getMaskArray()) return false;
      const placement = filterNewLayerPlacement(activeLayerRef.current, layersRef.current);
      const baseName = activeLayerRef.current?.name;
      const newName = baseName ? `${baseName} · ${label}` : label;
      const created = await onCreateLayer!(newName, 'normal', 'raster', placement.afterLayerId, placement.parentId);
      if (!created || !(await waitForLayerItem(created.id))) return false;
      if (afterTiles.length) lm.writeRegion(created.id, rect.x, rect.y, rect.w, rect.h, result.output);
      recordLayerCreation(created, afterTiles, { desc: `${label} (${t.filters.newLayerBadge})` });
      if (afterTiles.length) commitTilePatch(created.id, afterTiles, false, label);
      return true;
    } catch (error) {
      if (request !== filterRequestRef.current) return false;
      clearFilterPreview();
      console.error('[CanvasWorkspace] Layer filter failed:', error);
      setPermissionWarning(filterFailure(error, t));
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
    colorTransfer: (values: FilterValues | null) =>
      filterRunnerRef.current(values ? { id: 'colorTransfer', values } : null, true),
    /** Lab statistics of a layer (or the visible canvas for null), from a small render */
    colorStats: async (layerId: string | null) => {
      const lm = layerManagerRef.current;
      const thumb = lm ? await lm.readFilterThumbnailPixels(layerId, false, 256) : null;
      return thumb ? computeColorStats(thumb.pixels, true) : null;
    },
    /** Statistics of what the filter changes: the active layer, or the canvas when applying to a new layer */
    colorSourceStats: async () => {
      const lm = layerManagerRef.current;
      const toNewLayer = filterApplyNewLayerRef.current;
      const thumb = lm ? await lm.readFilterThumbnailPixels(toNewLayer ? null : (activeLayerRef.current?.id ?? null),
        toNewLayer ? filterIncludeBgRef.current : false, 256) : null;
      return thumb ? computeColorStats(thumb.pixels, true) : null;
    },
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
      const b = getTileBoundsForMode(t.col, t.row, te.tileSize, te.canvasWidth, te.canvasHeight, te.infiniteMode);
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
        const b = getTileBoundsForMode(t.col, t.row, te.tileSize, te.canvasWidth, te.canvasHeight, te.infiniteMode);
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
          (source.compression === 'raw' || source.compression === 'lz4' || source.compression === 'ltile') ? normalize(source) : undefined;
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
      if (lm.requestedColorDepth === 16) return;
      const compressed = tiles.filter((tile) => tile.compression === 'lz4' || tile.compression === 'ltile');
      if (compressed.length < 16 && !compressed.some((tile) => tile.compression === 'ltile')) return;
      return decodeTiles(compressed.map((tile) => ({
        data: normalizeTileBytes(tile.data), compression: tile.compression === 'ltile' ? 'ltile' : 'lz4', w: tile.width, h: tile.height,
      }))).then((pixels) => new WeakMap(compressed.map((tile, i) => [tile, pixels[i]])));
    };
    if (OfflineSessionStore.isOfflineCanvas(canvas?.id) && !tileOrder()) {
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
    const shotId = shotOfLayer(layersRef.current, layerId);
    if (canvas && shotId && shotId !== currentShotIdRef.current) saveCurrentShot(canvas.id, shotId);
    const engine = animEngineRef.current;
    const cel = engine ? celOfLayer(layersRef.current, layerId) : null;
    if (!engine || !cel) return;
    const entries = celEntriesOf(layersRef.current, cel.folderId);
    if (celLayerOf(entries[entryIndexAt(entries, engine.getTime())]) === cel.celId) return;
    const i = entries.findIndex((e) => e.id === cel.celId);
    if (i >= 0) engine.goTo(entryStart(entries, i));
  };

  /** For one undo step: goes to the first changed cel, or nowhere when a changed cel is already on screen */
  const frameShower = (ops: readonly ScopedUndoOp[]) => {
    const engine = animEngineRef.current;
    let shown = ops.length > 1 && Boolean(engine) && ops.some((op) => {
      const cel = celOfLayer(layersRef.current, op.layerId);
      const shotId = shotOfLayer(layersRef.current, op.layerId);
      if (!cel || (shotId && shotId !== currentShotIdRef.current)) return false;
      const entries = celEntriesOf(layersRef.current, cel.folderId);
      return celLayerOf(entries[entryIndexAt(entries, engine!.getTime())]) === cel.celId;
    });
    return (layerId: string) => {
      if (!shown) showFrameOf(layerId);
      shown = true;
    };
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

  const layoutDeps = { layersRef, canManageLayer: (l: LayerModel) => canManageLayer(l), onUpdateLayerProps: sendLayerProps, onReorderLayer: sendLayerOrder, waitForLayerState };
  /** A layer came back under a new id: its undo history and the snapshots follow it */
  const followNewLayerId = (oldId: string, newId: string) => {
    scopedUndoRef.current.remapLayer(oldId, newId);
    remapViews(oldId, newId);
    if (canvas) canvasSnapshotStore.remapLayer(canvas.id, oldId, newId);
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
    const wantedParent = place && place.parentId !== undefined ? place.parentId : model.parentId;
    // The folder it was in can be gone
    const parentId = model.layerType === 'mask' || layersRef.current.some((l) => l.id === wantedParent) ? wantedParent : null;
    const created = await sendCreateLayer?.(model.name, model.blendMode, model.layerType, belowId, parentId, {
      meta: model.meta ?? null,
      select: false,
      asPlaced: true,
      ...(place?.under ? { belowLayerId: place.under } : {}),
    });
    if (!created || !te) return null;
    if (model.layerType === 'scene3d' && canvas) scene3dStore.copyLayerScene(canvas.id, model.id, created.id, canvas.width, canvas.height);
    const item = model.layerType === 'adjustment' || model.layerType === 'group' ? null : await waitForLayerItem(created.id);
    if (model.layerType === 'group') await waitForLayerState(() => layersRef.current.some(({ id }) => id === created.id));
    if (aboveSibling && layersRef.current.some((l) => l.id === aboveSibling.id)) {
      const asc = [...layersRef.current].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id).filter((id) => id !== created.id);
      const idx = asc.indexOf(aboveSibling.id);
      if (idx >= 0) {
        asc.splice(idx, 0, created.id);
        await sendLayerOrder?.(created.id, 0, asc);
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
    const restoreProps = async (before: LayerModel, after: LayerModel) => {
      const props: Partial<LayerModel> = {};
      for (const k of ['opacity', 'isVisible', 'clipToBelow', 'alphaLocked', 'isLocked', 'isPublic', 'aclMode', 'screentoneEnabled', 'screentoneLpi', 'screentoneAngle', 'screentoneDotScale'] as const) {
        if (after[k] !== before[k]) Object.assign(props, { [k]: before[k] });
      }
      if (Object.keys(props).length) await sendLayerProps?.(after.id, props);
    };
    await restoreProps(model, created);
    if (mask) {
      const m = await sendCreateLayer?.(mask.model.name, mask.model.blendMode, 'mask', created.id, created.id, { meta: mask.model.meta ?? null, select: false });
      const mItem = m && (await waitForLayerItem(m.id));
      if (m && mItem) {
        if (mask.tiles.length) {
          lm?.applyTiles(m.id, mask.tiles);
          commitTilePatch(m.id, mask.tiles, false, '復原：蒙版回來了');
        } else {
          refreshLayerThumbnail(m.id);
        }
        lm?.syncPingPong(m.id);
        await restoreProps(mask.model, m);
        followNewLayerId(mask.model.id, m.id);
      }
    }
    followNewLayerId(model.id, created.id);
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
      if (to && to !== meta.cel.ref) await sendLayerProps?.(id, { meta: { ...meta, cel: { ...meta.cel, ref: to } } });
    }
    // Repeats elsewhere (a single cel deleted and brought back)
    for (const l of layersRef.current) {
      const ref = l.meta?.cel?.ref;
      if (ref && idMap.has(ref) && !relinked.has(l.id) && canManageLayer(l)) await sendLayerProps?.(l.id, { meta: { ...l.meta, cel: { ...l.meta?.cel, ref: idMap.get(ref) } } });
    }
    return created;
  };
  /** A layer as undo needs it; a group with everything inside it (bottom first) */
  const snapshotLayerTree = async (l: LayerModel, ancestors: ReadonlySet<string> = new Set()): Promise<RemovedLayer> => {
    const base = await snapshotLayerContent(l);
    if (l.layerType !== 'group') return base;
    const path = new Set([...ancestors, l.id]);
    const inside = layersRef.current.filter((c) => c.parentId === l.id && c.layerType !== 'mask' && !path.has(c.id))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    return { ...base, children: await Promise.all(inside.map((c) => snapshotLayerTree(c, path))) };
  };
  /** The layer that sat right below this one (it goes back above that one) */
  const findLayerBelow = (model: LayerModel) =>
    [...layersRef.current].filter((l) => l.sortOrder < model.sortOrder && l.layerType !== 'mask' && !undoneLayerIdsRef.current.has(l.id)).sort((a, b) => b.sortOrder - a.sortOrder)[0]?.id ?? null;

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
  /** A 3D change of a moment ago is still on its way into the list */
  const settleHistory = async () => {
    await resizingRef.current;
    RulerManager.getInstance().settle();
    await settle3DChanges();
    await new Promise<void>(whenToolCommitsDone);
  };
  /** A vector line still being adjusted: the point count counts as done, a held node lets go */
  const settleVectorEdit = () => {
    vector.commitPointCount();
    vector.cancelLiveEdit();
  };
  const handleScopedUndo = () => {
    if (inFreeTransform) {
      transform.undoTransformStep();
      return;
    }
    settleVectorEdit();
    if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) return queueHistoryAction(async () => { await settleHistory(); await undoNow(); }, 'undo');
  };
  const handleScopedRedo = () => {
    if (inFreeTransform) {
      transform.redoTransformStep();
      return;
    }
    settleVectorEdit();
    if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) return queueHistoryAction(async () => { await settleHistory(); await redoNow(); }, 'redo');
  };
  /** 歷史紀錄: undo / redo step by step up to the clicked row (each step checked, see runHistoryJump) */
  const handleHistoryJump = (plan: HistoryJumpPlan) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || plan.direction === 'none' || plan.steps <= 0) return;
    settleVectorEdit();
    const userId = userRef.current?.id || user?.id || 'guest';
    void queueHistoryAction(async () => {
      await runHistoryJump(plan, () => scopedUndoRef.current.getHistorySnapshot(userId),
        (direction, expectedId) => (direction === 'undo' ? undoNow(undefined, expectedId) : redoNow(expectedId)));
    }, plan.direction);
  };
  setCanvasHistory({
    canUndo: inFreeTransform ? transform.canUndoTransformStep : historyCanUndo, canRedo: effectiveCanRedo, undo: handleScopedUndo, redo: handleScopedRedo,
    paint: (paint3d) => {
      const undo = scopedUndoRef.current;
      const op = {
        opId: `op_paint3d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: userRef.current?.id || user?.id || 'guest',
        layerId: scene3dStore.layerOf(paint3d.objId) ?? '', opType: 'PAINT3D' as const, beforeTiles: [], afterTiles: [], timestamp: Date.now(), paint3d,
      };
      afterScene(() => { undo.push(op); updateUndoRedoState(); });
    },
    mentions: (quoted) => [scopedUndoRef.current, ...undoByCanvasRef.current.values()].some((undo) => undo.scenesMention(quoted)),
  });
  const deleteLayerInHistory = async (layerId: string, merge?: RemovedLayer, stillAllowed?: () => boolean): Promise<boolean> => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !onDeleteLayer || (stillAllowed && !stillAllowed())) return false;
    // A direct room has its own ids and no accounts to sign in to
    const isOwner = madeByMe(target);
    /** Layers inside a deleted group that were not this painter's to delete stay, moved up out of it */
    const tellLifted = (result: unknown) => {
      const lifted = (result as DeletedLayers | undefined)?.lifted?.length ?? 0;
      if (lifted) warn(`圖層組裡有 ${lifted} 個別人的（或鎖定的）圖層沒有刪除，已移到圖層組外面。`, 4000);
    };
    const isLocalCanvas = isOffline && !isP2PRoomActive;
    if ((isGuest && !isP2PRoomActive) || (!isLocalCanvas && !isOwner && !isAdmin) || !layerManagerRef.current || !tileEngineRef.current) {
      if (merge || stillAllowed) return false;
      const result = await onDeleteLayer(layerId);
      tellLifted(result);
      return result !== false;
    }
    // Merge replacements keep anchors among siblings so nested sources return to the same slots.
    const flat = layersRef.current.filter((l) => l.layerType !== 'mask' && (!merge || l.parentId === target.parentId))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const removed = merge ?? await snapshotLayerTree(target);
    if (!layersRef.current.some((l) => l.id === layerId) || (stillAllowed && !stillAllowed())) return false;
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
      groupId: currentGroup(),
      opType: 'LAYER_DELETE',
      beforeTiles: [],
      afterTiles: [],
      timestamp: Date.now(),
      desc: inside > 0 ? `刪除圖層組「${target.name}」（含 ${inside} 個圖層）` : `刪除圖層「${target.name}」`,
      layerRemoved: {
        ...onlyGone(removed),
        below: at.length ? flat[at[0] - 1]?.id ?? null : null,
        above: at.length ? flat[at[at.length - 1] + 1]?.id ?? (merge ? target.parentId : null) : null,
      },
    });
    updateUndoRedoState();
    return !merge || !(result && typeof result === 'object' && result.lifted.length);
  };
  const deleteLayerWithUndo = async (layerId: string, stillAllowed?: () => boolean): Promise<boolean> =>
    (await queueHistoryAction(() => deleteLayerInHistory(layerId, undefined, stillAllowed))) ?? false;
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
  /** Undo and redo of a stroke on a 3D object */
  const swap3DPaint = async (op: ScopedUndoOp) => {
    const step = op.paint3d as PaintStep;
    const { surfacePaint3d } = await import('../engine/reference3d/surfacePaint3d');
    await surfacePaint3d.swap(step, scene3dStore.paintFileOf(step.objId));
    scopedUndoRef.current.resize(op);
    const layer = op.layerId ? layersRef.current.find((l) => l.id === op.layerId && l.layerType === 'scene3d') : undefined;
    if (layer) await bake3DLayerToCache(layer);
  };
  /** Gives the canvas a size; resolves to the step back, before the engine is ready at the new size (see resizingRef) */
  const changeCanvasSize = async (to: CanvasSizeStep): Promise<CanvasSizeStep | null> => {
    const now = canvasNowRef.current;
    if (!now) return null;
    const modeChanged = !!(to.convertToFixed || to.restoreInfinite);
    const sameSize = !modeChanged && to.width === now.width && to.height === now.height;
    const moves = to.offsetX !== 0 || to.offsetY !== 0;
    if (isOffline && (!sameSize || moves)) await OfflineSessionStore.flushPendingWrites();
    const restoreInfinite = to.convertToFixed && isOffline ? await ApiService.captureInfiniteCanvas(now.id) : undefined;
    const old = layerManagerRef.current;
    ownResizeRef.current = { width: to.width, height: to.height, at: Date.now() };
    const inP2PRoom = p2pRoom.active && p2pRoom.canvasId === now.id;
    if (inP2PRoom) p2pStarSession.holdForResize();
    const { cut, cutId, canvas: resized } = await (to.restoreInfinite
      ? to.restoreInfinite.restore(to.offsetX, to.offsetY, frameStore.frame)
      : ApiService.resizeCanvas(now.id, to.width, to.height, to.offsetX, to.offsetY, to.dpi, to.unit, to, to.convertToFixed)
    ).catch((error) => {
      if (inP2PRoom) void p2pStarSession.resendCanvas(); // painters were held back
      throw error;
    });
    ownResizeRef.current.at = Date.now();
    // What the rulers and the 3D cameras point at moves with the pixels
    RulerManager.getInstance().moveOwn(to.offsetX, to.offsetY);
    scene3dStore.moveWithCanvas(to.offsetX, to.offsetY);
    // The new size reaches the engine through the canvas prop (see the engine init effect)
    onCanvasResized?.(to.width, to.height, to.dpi, to.unit, resized.canvasMode);
    if (sameSize && moves) {
      lastSameSizeReloadAtRef.current = Date.now();
      setEngineAttempt((attempt) => attempt + 1);
    }
    resizingRef.current = (async () => {
      for (let i = 0; i < 1200 && (!sameSize || moves) && canvasNowRef.current?.id === now.id; i++) {
        const lm = layerManagerRef.current;
        if (lm && lm !== old && !isReplayingRef.current && (lastReplayedCanvasIdRef.current === now.id || !layersRef.current.length)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    return {
      width: now.width, height: now.height, offsetX: -to.offsetX || 0, offsetY: -to.offsetY || 0,
      ...(restoreInfinite ? { restoreInfinite, cut: restoreInfinite.cut } : to.restoreInfinite ? { convertToFixed: true } : { cut, cutId }),
      ...(to.dpi !== undefined ? { dpi: clampDpi(now.dpi ?? 300) } : {}), ...(to.unit !== undefined ? { unit: now.unit ?? 'px' } : {}),
    };
  };
  const swapCanvasSize = async (op: ScopedUndoOp) => {
    const back = await changeCanvasSize(op.canvasSize!);
    if (back) op.canvasSize = back;
    scopedUndoRef.current.resize(op);
    await resizingRef.current;
  };
  const historyView = (): HistoryView => ({ layerId: activeLayerRef.current?.id ?? null, time: animEngineRef.current?.getTime() ?? 0, shotId: currentShotIdRef.current });
  /** After a step on the layers or the timeline: the frame, and the layer when some came or went, from before it */
  const showHistoryView = (view: HistoryView | null | undefined, ops: ScopedUndoOp[]) => {
    if (!view || ops.some((op) => op.beforeTiles.length && !op.layerCreated)) return; // strokes show their own frame
    if (canvas && view.shotId && view.shotId !== currentShotIdRef.current && layersRef.current.some((l) => l.id === view.shotId)) {
      saveCurrentShot(canvas.id, view.shotId);
      onSelectLayer?.(topLayerOfShot(view.shotId));
    }
    const engine = animEngineRef.current;
    if (engine && !engine.getIsPlaying() && engine.getTime() !== view.time) {
      skipSelectShownRef.current = true;
      engine.goTo(view.time);
      skipSelectShownRef.current = false;
    }
    if (view.layerId && ops.some((op) => op.layerCreated || op.layerRemoved) && layersRef.current.some((l) => l.id === view.layerId)) onSelectLayer?.(view.layerId);
  };
  const undoNow = async (requiredGroupId?: string, expectedStepId?: string) => {
    const effectiveUserId = userRef.current?.id || user?.id || 'guest';
    const ops = scopedUndoRef.current.undoGroup(effectiveUserId, (layerId, candidate, group) => {
      if (candidate?.layoutBefore) return !isGuest && !isCanvasViewer;
      if (candidate?.savedSelections || candidate?.swatches || candidate?.storyboard) return true;
      if (candidate?.paperBefore !== undefined || candidate?.canvasSize) return isOffline || isAdmin;
      if (!layerId && (candidate?.opType === 'SCENE3D' || candidate?.opType === 'PAINT3D' || candidate?.opType === 'RULER')) return true;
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
      return Boolean(target && ((isP2PRoomActive ? madeByMe(target) : target.ownerId === effectiveUserId) || (candidate?.layerCreated && isAdmin) ||
        (isOffline && !isP2PRoomActive && candidate?.opType === 'LAYER_DELETE') || canEditPixels(target)));
    }, requiredGroupId, expectedStepId);

    if (ops[0]) ops[0].viewAfter = historyView();
    let totalConflicts = 0;
    const showFrame = frameShower(ops);
    const undoSingleOp = async (op: ScopedUndoOp) => {
      if (op.ruler) return RulerManager.getInstance().restoreOwn(op.ruler.before);
      if (op.selectionBefore !== undefined) {
        selectionEngineRef.current?.restoreSnapshot(op.selectionBefore);
        selection.refreshSelection();
      }

      if (op.layoutBefore) return applyLayerLayout(layoutDeps, op.layoutBefore);
      if (op.storyboard) { applyStoryboardDocLocally(op.storyboard.before); return; }
      if (op.savedSelections) return void (canvas && await savedSelections.replace(canvas.id, op.savedSelections.before));
      if (op.swatches) return applySwatchChange(op.swatches, 'undo');
      if (op.paperBefore !== undefined) return void await onUpdateCanvasBgColor?.(op.paperBefore);
      if (op.paint3d) return swap3DPaint(op);
      if (op.canvasSize) return swapCanvasSize(op);
      if (op.opType === 'SCENE3D' && !op.layerId) {
        if (canvas) scene3dStore.applyCanvasChange(canvas.id, op.sceneAfter as Scene3D, op.sceneBefore as Scene3D);
        return;
      }
      if (op.opType === 'SCENE3D') {
        // What was changed in the scene since comes back with redo
        if (op.sceneBefore && canvas) op.sceneAfter = await scene3dStore.swapLayerScene(canvas.id, op.layerId, op.sceneBefore, canvasNowRef.current!.width, canvasNowRef.current!.height, op.sceneKeepsPaint) ?? op.sceneAfter;
        return;
      }

      if (op.propsBefore !== undefined && isPropsOnlyOp(op)) {
        if (!await applyLayerProps(op.layerId, op.propsBefore)) throw new AutoActionStepError('not_editable');
        return;
      }

      // Undo of a new layer (text / pasted / mask too): the layer goes away (redo makes it again).
      // A new group that layers were put into since: only the group goes, its layers stay
      if (op.layerCreated) {
        const live = layersRef.current.find((layer) => layer.id === op.layerId);
        // Whatever the action put on it without an op of its own
        const content = live && !op.afterTiles.length && live.layerType !== 'group' && live.layerType !== 'adjustment'
          ? await snapshotLayerContent(live) : null;
        const over = live && live.layerType !== 'mask' ? findLayerBelow(live) : null;
        const deleted = await onDeleteLayer?.(op.layerId, { keepContents: true });
        if (deleted === false) scopedUndoRef.current.rollbackGroup([op], true);
        else {
          if (live) {
            op.layerCreated.model = live;
            // Sort orders are given out anew by then: its neighbour tells where it goes back
            op.layerCreated.over = over ?? undefined;
          }
          if (content) {
            op.afterTiles = content.tiles;
            if (content.strokes?.length) op.vectorAddedStrokes = content.strokes;
            op.provisional = false;
            scopedUndoRef.current.resize(op);
          }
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
          await sendLayerProps?.(op.layerId, { meta: op.metaBefore });
        } else sendLayerProps?.(op.layerId, { meta: op.metaBefore });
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
          showFrame(op.layerId);
          const lm = layerManagerRef.current;
          await mergeForUndo(op, op.beforeTiles, op.afterTiles, (undoTiles, conflicts, before, historyTiles, decoded) => {
            totalConflicts += conflicts;
            if (op.metaBefore !== undefined) sendLayerProps?.(op.layerId, { meta: op.metaBefore });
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
              commitOp(op.layerId, 'VECTOR_EDIT', payload, false, before);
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
        // A step over many layers: let the page take part now and then
        if (index % 16 === 15) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      } catch (error) {
        scopedUndoRef.current.rollbackGroup(ops.slice(index), true);
        updateUndoRedoState();
        throw error;
      }
    }
    showHistoryView(historyViewOf(ops[0]?.groupId), ops);
    warnUndoConflicts(totalConflicts);
    updateUndoRedoState();
  };

  // Personal Scoped Redo
  const redoNow = async (expectedStepId?: string) => {
    const effectiveUserId = userRef.current?.id || user?.id || 'guest';
    const ops = scopedUndoRef.current.redoGroup(effectiveUserId, (layerId, candidate) => {
      if (candidate?.layoutAfter) return !isGuest && !isCanvasViewer;
      if (candidate?.savedSelections || candidate?.swatches || candidate?.storyboard) return true;
      if (candidate?.paperAfter !== undefined || candidate?.canvasSize) return isOffline || isAdmin;
      if (!layerId && (candidate?.opType === 'SCENE3D' || candidate?.opType === 'PAINT3D' || candidate?.opType === 'RULER')) return true;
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
      return Boolean(target && ((isP2PRoomActive ? madeByMe(target) : target.ownerId === effectiveUserId) || (candidate?.layerCreated && isAdmin) ||
        (isOffline && !isP2PRoomActive && candidate?.opType === 'LAYER_DELETE') || canEditPixels(target)));
    }, expectedStepId);

    let totalConflicts = 0;
    const isMergeStep = ops.some(({ layerCreated }) => (layerCreated as MergeLayerCreation | undefined)?.mergeSelection);
    const showFrame = frameShower(ops);
    const redoSingleOp = async (op: ScopedUndoOp) => {
      if (op.ruler) return RulerManager.getInstance().restoreOwn(op.ruler.after);
      if (op.selectionAfter !== undefined) {
        selectionEngineRef.current?.restoreSnapshot(op.selectionAfter);
        selection.refreshSelection();
      }

      if (op.layoutAfter) return applyLayerLayout(layoutDeps, op.layoutAfter);
      if (op.storyboard) { applyStoryboardDocLocally(op.storyboard.after); return; }
      if (op.savedSelections) return void (canvas && await savedSelections.replace(canvas.id, op.savedSelections.after));
      if (op.swatches) return applySwatchChange(op.swatches, 'redo');
      if (op.paperAfter !== undefined) return void await onUpdateCanvasBgColor?.(op.paperAfter);
      if (op.paint3d) return swap3DPaint(op);
      if (op.canvasSize) return swapCanvasSize(op);
      if (op.opType === 'SCENE3D' && !op.layerId) {
        if (canvas) scene3dStore.applyCanvasChange(canvas.id, op.sceneBefore as Scene3D, op.sceneAfter as Scene3D);
        return;
      }
      if (op.opType === 'SCENE3D') {
        if (op.sceneAfter && canvas) {
          const before = await scene3dStore.swapLayerScene(canvas.id, op.layerId, op.sceneAfter, canvasNowRef.current!.width, canvasNowRef.current!.height, op.sceneKeepsPaint);
          if (op.sceneBefore && before) op.sceneBefore = before;
          // Made ordinary pixels in the same step: no scene goes with it any more
          if (ops.some((o) => o.propsAfter?.layerType === 'raster' && o.layerId === op.layerId)) scene3dStore.deleteLayer(op.layerId);
        }
        return;
      }

      if (op.propsAfter !== undefined && isPropsOnlyOp(op)) {
        if (!await applyLayerProps(op.layerId, op.propsAfter)) throw new AutoActionStepError('not_editable');
        return;
      }

      // Redo of a new text / pasted / mask layer: it is made again with its text and pixels
      if (op.layerCreated) {
        const oldId = op.layerId;
        const isMerge = (op.layerCreated as MergeLayerCreation).mergeSelection;
        let anchor: string | undefined;
        if (isMerge) {
          const ids = ops.filter(({ opType }) => opType === 'LAYER_DELETE').map(({ layerId }) => layerId);
          const plan = planLayerMerge(layersRef.current, ids, canMergeLayerRef.current, () => true,
            Boolean(op.layerCreated.model.meta?.cel));
          if (plan.kind !== 'flatten' || plan.sources.length + 1 !== ids.length) throw new AutoActionStepError('not_editable');
          anchor = plan.anchorId;
        }
        // Made right under a layer: there again, once that one is back in its folder
        const { under, over, model } = op.layerCreated;
        if (over && anchor === undefined && layersRef.current.some((l) => l.id === over)) anchor = over;
        const above = under ? layersRef.current.find((l) => l.id === under) : undefined;
        if (above && model.parentId && above.parentId !== model.parentId && canManageLayer(above) && layersRef.current.some((l) => l.id === model.parentId)) {
          await sendLayerProps?.(above.id, { parentId: model.parentId });
          await waitForLayerState(() => layersRef.current.find((l) => l.id === above.id)?.parentId === model.parentId);
        }
        const created = await recreateLayer(model, op.afterTiles, undefined, anchor, op.vectorAddedStrokes, above && !isMerge ? { under: above.id } : undefined);
        if (created) {
          undoneLayerIdsRef.current.delete(oldId);
          onSelectLayer?.(created.id);
        } else if (isMerge) throw new AutoActionStepError('not_editable');
        else scopedUndoRef.current.rollbackGroup([op], false);
        return;
      }
      // Redo of a deleted layer: delete the restored layer again
      if (op.opType === 'LAYER_DELETE' && op.layerRemoved) {
        const id = op.layerRemoved.model.id;
        const deleted = await onDeleteLayer?.(id);
        if (isMergeStep && (deleted === false || (deleted && typeof deleted === 'object' && !deleted.deleted.includes(id)))) {
          throw new AutoActionStepError('not_editable');
        }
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
          await sendLayerProps?.(op.layerId, { meta: op.metaAfter });
        } else sendLayerProps?.(op.layerId, { meta: op.metaAfter });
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
          showFrame(op.layerId);
          const lm = layerManagerRef.current;
          await mergeForUndo(op, op.afterTiles, op.beforeTiles, (redoTiles, conflicts, before, historyTiles, decoded) => {
            totalConflicts += conflicts;
            if (op.metaAfter !== undefined) sendLayerProps?.(op.layerId, { meta: op.metaAfter });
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
              commitOp(op.layerId, 'VECTOR_EDIT', payload, false, before);
            } else {
              commitTilePatch(op.layerId, redoTiles, false, 'REDO', false, before,
                op.seq ? { targetOpSeq: op.seq, historyTiles } : undefined);
            }
          });
        }
      }
    };

    // The order of the whole step is kept in one op: layers the step makes later have to be there first.
    // A folder that goes in the same step still needs its layers moved out before it does.
    const lastMade = ops.reduce((last, op, i) => (op.layerCreated ? i : last), -1);
    const orderLater = ordersWithLaterLayers(ops);
    const orderNow = ops.some((op) => op.layerRemoved);
    for (const [index, op] of ops.entries()) {
      try {
        if (orderNow || !orderLater.includes(op)) await redoSingleOp(op);
        if (index === lastMade) for (const order of orderLater) await redoSingleOp(order);
        // A step over many layers: let the page take part now and then
        if (index % 16 === 15) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      } catch (error) {
        scopedUndoRef.current.rollbackGroup(ops.slice(index), false);
        if (isMergeStep && index > 0) await undoNow(op.groupId);
        updateUndoRedoState();
        throw error;
      }
    }
    showHistoryView(ops.find((op) => op.viewAfter)?.viewAfter, ops);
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
  const recordLayerCreation = (created: LayerModel, afterTiles: TileData[] = [], opts?: {
    groupId?: string; desc?: string; strokes?: VectorStroke[]; mergeSelection?: boolean; under?: string;
  }) => {
    const layerCreated: MergeLayerCreation = { model: created, ...(opts?.under && { under: opts.under }), ...(opts?.mergeSelection && { mergeSelection: true }) };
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
      layerCreated,
      ...(opts?.strokes?.length ? { vectorAddedStrokes: opts.strokes } : {}),
    });
    updateUndoRedoState();
  };

  const createLayerWithUndo = async (...args: Parameters<NonNullable<typeof onCreateLayer>>): Promise<LayerModel | null> => {
    const created = await onCreateLayer?.(...args);
    if (!created) return null;
    recordLayerCreation(created, [], { under: args[5]?.belowLayerId });
    return created;
  };

  const createLayerFromUser = (...args: Parameters<NonNullable<typeof onCreateLayer>>) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    args[5] = { ...args[5], autoClip: true };
    void trackAutoActionEdit(createLayerWithUndo(...args)).then((created) => {
      if (created?.layerType === 'raster') {
        autoActionRecorder.record({ kind: 'layer.new', params: {
          blendMode: created.blendMode, opacity: created.opacity, ...(created.clipToBelow ? { clipToBelow: true } : {}),
        } });
      }
    }).catch((error) => console.warn('[layers] Could not create layer:', error));
  };

  const layerMetaEditsRef = useRef<LayerMetaEdits | null>(null);
  layerMetaEditsRef.current ??= new LayerMetaEdits();
  const updateLayerPropsFromPanel = (layerId: string, props: Partial<LayerModel>, record = true) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || !sendLayerProps) return;
    const layer = layersRef.current.find((entry) => entry.id === layerId);
    if (record) recordLayerProps(layerId, props);
    const edit = props.meta ? layerMetaEditsRef.current!.begin(layerId, layer?.meta, props.meta) : null;
    const result = sendLayerProps(layerId, edit ? { ...props, meta: edit.meta as LayerModel['meta'] } : props);
    if (edit) void Promise.resolve(result).then(edit.done, edit.done);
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

  const updateLayerRulerRef = useRef<(layerId: string, ruler: LayerRulerMeta | null, quiet?: boolean) => void>(() => {});
  const canEditLayerRulerRef = useRef<(layer: LayerModel) => boolean>(() => false);
  canEditLayerRulerRef.current = (layer) => !isCanvasViewer && canManageLayer(layer);
  updateLayerRulerRef.current = (layerId, ruler, quiet = false) => {
    const target = layersRef.current.find((entry) => entry.id === layerId);
    if (!target || !canEditLayerRulerRef.current(target)) return;
    // The turn of a camera shared with the 3D scene is undone with the scene
    void updateLayerPropsFromPanel(layerId, { meta: { ...(target.meta ?? {}), ruler } }, !(quiet && onlyCameraTurned(target.meta?.ruler, ruler)));
  };

  const updateLayerRulerFromUi = (layerId: string, ruler: LayerRulerMeta | null) => {
    updateLayerRulerRef.current(layerId, ruler);
  };

  useEffect(() => {
    RulerManager.getInstance().syncLayerContext(activeLayer?.id ?? null, layers, {
      canEditLayer: (layer) => canEditLayerRulerRef.current(layer),
      onCommitLayerRuler: (layerId, ruler, quiet) => updateLayerRulerRef.current(layerId, ruler, quiet),
    });
  }, [activeLayer?.id, layers, isCanvasViewer, isAdmin, user?.id]);

  useEffect(() => {
    const mgr = RulerManager.getInstance();
    mgr.onStep = (before, after, stepId) => {
      scopedUndoRef.current.push({
        opId: `op_ruler_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: userRef.current?.id || user?.id || 'guest', layerId: '', groupId: stepId,
        opType: 'RULER', beforeTiles: [], afterTiles: [], timestamp: Date.now(), ruler: { before, after },
      });
      updateUndoRedoState();
    };
    return () => { mgr.onStep = null; };
  }, [user?.id]);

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
    holdEyedropper: (on: boolean) => {
      if (on) {
        const tool = currentToolRef.current;
        if (altEyedropperBackRef.current || !ALT_EYEDROPPER_TOOLS.has(tool) || activePluginToolRef.current || pointer.hasActivePointer()) return false;
        // Alt is the frame-only rotate modifier while a lifted 停筆變形 shape is being edited
        if (strokePipelineRef.current?.isEditingQuickShape()) return false;
        altEyedropperBackRef.current = tool;
        handleSelectTool('eyedropper');
        return true;
      }
      const back = altEyedropperBackRef.current;
      if (!back) return false;
      altEyedropperBackRef.current = null;
      if (currentToolRef.current === 'eyedropper') handleSelectTool(back);
      return true;
    },
    getToolSnapshot: () => {
      const tool = currentToolRef.current;
      const subToolId = subToolStore.getState().activeSubToolId;
      // Only remember the sub tool when it is the one actually driving the current tool
      return findSubTool(subToolId)?.tool === tool && !activePluginToolRef.current ? { tool, subToolId } : { tool };
    },
    hasActivePointer: () => pointer.hasActivePointer(),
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
    varyBrush,
    revertBrushVariation,
    // C: flip between the drawing colour and brush-preserving transparent erase mode
    toggleTransparentColor: () => { toggleBrushEraseMode(); },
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
  const wasCheckpointReplayed = (op: OpBroadcastPacket) => {
    // The order of a direct room is not the one of the stored canvas
    const seq = op.storedSeq ?? ((op.payload as { roomOrdered?: boolean } | null)?.roomOrdered ? 0 : op.seq);
    return seq > 0 && seq <= Math.max(replayedSeqRef.current, op.layerId ? recoveredSeqByLayerRef.current.get(op.layerId) ?? 0 : 0);
  };

  /** The payload of someone's edit or of a confirmation, with our own unconfirmed edits on top of its tiles */
  const placeInOrder = (op: OpBroadcastPacket): unknown => {
    const payload = op.payload as {
      tiles?: TileData[]; roomOrdered?: boolean; ackOf?: string; part?: Array<{ col: number; row: number }>;
    } | null;
    const direct = OfflineSessionStore.isOfflineCanvas(op.canvasId);
    if (!op.layerId || !Array.isArray(payload?.tiles) || (direct && !payload.roomOrdered)) return op.payload;
    const room = tileOrder();
    if (!room) return op.payload;
    if (op.seq > 0) room.shown.set(op.layerId, Math.max(room.shown.get(op.layerId) ?? 0, op.seq));
    const received = payload.tiles.every((tile) => tile.data instanceof Uint8Array)
      ? payload.tiles
      : payload.tiles.map((tile) => ({ ...tile, data: normalizeTileBytes(tile.data) }));
    const tiles = payload.ackOf
      ? room.edits.settle(op.layerId, payload.ackOf, received, payload.part)
      : room.edits.receive(op.layerId, received);
    // Stored without our edits on arrival
    const changed = direct ? tiles.filter((tile, i) => tile !== received[i]) : [];
    if (changed.length) {
      void OfflineSessionStore.writeLayerTiles(op.canvasId, op.layerId, changed)
        .catch((err) => console.warn('[P2P] Merged tiles not stored:', err));
    }
    return { ...payload, tiles };
  };

  /**
   * A copy that came straight from a painter, ahead of the server's version. Left out when we have drawn something
   * the painter had not seen: the server's version, a moment later, has both.
   */
  const isStaleDirectCopy = (op: OpBroadcastPacket) => {
    const payload = op.payload as { tiles?: TileData[]; ackOf?: string; baseSeq?: number } | null;
    if (op.seq !== 0 || !op.layerId || !Array.isArray(payload?.tiles) || payload.ackOf || OfflineSessionStore.isOfflineCanvas(op.canvasId)) return false;
    const room = tileOrder();
    return Boolean(room && (room.edits.covers(op.layerId, payload.tiles) || (payload.baseSeq ?? 0) < shownSeq(room, op.layerId)));
  };

  const applyRemoteOp = (latestBroadcastOp: OpBroadcastPacket, predecoded?: WeakMap<TileData, Uint8Array | null>) => {
    if (latestBroadcastOp.canvasId !== canvas?.id || !layerManagerRef.current || !brushRendererRef.current ||
        layerManagerRef.current.isContextLost() || isStaleDirectCopy(latestBroadcastOp)) return;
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
    if (wasCheckpointReplayed(latestBroadcastOp)) {
      placeInOrder(latestBroadcastOp);
      return;
    }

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
      const payload = placeInOrder(latestBroadcastOp) as any;
      if (payload?.ackOf && !payload.tiles.length) return;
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
      if ((transformLayerIdRef.current === latestBroadcastOp.layerId ||
          transformTargetIdsRef.current.includes(latestBroadcastOp.layerId)) && !transform.movesFile(latestBroadcastOp.layerId)) {
        // Restore the lifted pixels before applying a patch based on the committed layer.
        cancelTransform();
        setPermissionWarning('其他裝置更新了此圖層，已取消變形。');
        setTimeout(() => setPermissionWarning(null), 3000);
      }
      vector.cancelLiveEdit(latestBroadcastOp.layerId); // before its pixels land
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
        // A merged patch holds several edits: it is old news only when every one of them was applied
        const ids: string[] = Array.isArray(payload.coalescedClientOpIds) ? payload.coalescedClientOpIds : [clientOpId];
        if (ids.every((id) => appliedClientOpsRef.current.has(id)) && !isAuthoritativeResync && !latestBroadcastOp.tilesMerged) return;
        for (const id of ids) rememberOpId(appliedClientOpsRef.current, id);
        if (isAuthoritativeResync) speculativeConcurrencyOpsRef.current.delete(clientOpId);
        // Edits that came straight from a painter and are still on their way through the server: one the
        // server ordered before them lands on top of them now, so they go on once more when they arrive
        const early = unconfirmedDirectOpsRef.current;
        for (const id of ids) early.delete(id);
        if (incomingSeq === 0) early.set(clientOpId, latestBroadcastOp.layerId);
        else for (const [id, layerId] of early) if (layerId === latestBroadcastOp.layerId) rememberOpId(speculativeConcurrencyOpsRef.current, id);
        if (early.size > 200) early.delete(early.keys().next().value!);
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
      // A room that merges has already put both edits together
      for (const rec of tileOrder() ? [] : recentLocalCommitsRef.current) {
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
            if (!te || !isValidTileCoord(from.col, from.row, Math.ceil(te.canvasWidth / te.tileSize), Math.ceil(te.canvasHeight / te.tileSize), te.infiniteMode)) continue;
            const bounds = getTileBoundsForMode(from.col, from.row, te.tileSize, te.canvasWidth, te.canvasHeight, te.infiniteMode);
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
        liveLayersRef.current?.noteTiles(latestBroadcastOp.layerId, payload.tiles);
        if (isDrivenLiveLayer(layersRef.current.find((l) => l.id === latestBroadcastOp.layerId))) liveLayersRef.current?.noteForeignEdit(latestBroadcastOp.layerId);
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
          const decodeReqs: Array<{ data: Uint8Array; compression: 'lz4' | 'raw' | 'ltile'; w: number; h: number }> = [];
          for (const op of batch) {
            if (op.canvasId !== canvas?.id || wasCheckpointReplayed(op)) continue;
            const payload = op.payload as { tiles?: TileData[] } | undefined;
            if ((op.opType === 'TILE_PATCH' || payload?.tiles) && Array.isArray(payload?.tiles)) {
              for (const t of payload.tiles) {
                if (t && t.bitDepth !== 16 && (t.compression === 'lz4' || t.compression === 'ltile') && t.width > 0 && t.height > 0) {
                  tilesToDecode.push(t);
                  decodeReqs.push({
                    data: normalizeTileBytes(t.data),
                    compression: t.compression,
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
    animationEngine.setFps(animFps);
    animationEngine.setLength(animTimelineLength);
  }, [animationEngine, animFps, animTimelineLength]);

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
      if (soloRef.current && animFolderIdRef.current) return displayLayersFor(layersRef.current, { time, only: new Set([animFolderIdRef.current]) });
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
      if (!displayed.some(l => l.renderDeform && !l.renderDeform.positions)) playbackFrames.set(time, displayed);
      return displayed;
    };
    const videoStage = () => liveLayersRef.current?.stageRef.current ?? null;
    let lastSyncSig = '';
    let lastPrefetchSig = '';
    // Use the same pose identity for live playback, proxy misses and encoded frames.
    const buildDisplaySig = (list: ReturnType<typeof displayLayersFor>) =>
      frameSignature(list, l => String((l as { onionTint?: number }).onionTint ?? ''));
    // RAM Proxy + LZ4 Disk Overflow Cache (A4.2): keeps RAM strictly bounded (64 MB constrained /
    // 256 MB desktop), spills evicted proxy frames to disk (OPFS / IndexedDB), prefetches along
    // playback direction, invalidates only affected frames by layer version, and prewarms next shot.
    const constrainedDevice = detectConstrainedDevice().isConstrained;
    const initialDiskLimitMb = loadDiskCacheLimitMb(constrainedDevice);
    engine.setDiskCacheLimitMb(initialDiskLimitMb);
    const MIB_BYTES = 1024 * 1024;
    let currentAnchorFrame = engine.getTime();
    let activeRestoreCount = 0;
    const pendingRestores = new Set<string>();
    const pendingSpills = new Set<string>();
    let lastPrewarmedShotId: string | null = null;
    const nextShotFrameCacheKeys = new Map<string, Map<number, string>>();

    const diskCache = new AnimationDiskFrameCache({
      budgetBytes: initialDiskLimitMb * MIB_BYTES,
      onDegraded: () => {
        publishCacheState();
      },
    });

    const proxyCache = new AnimationFrameCache<RenderTexture>({
      budgetBytes: ramProxyBudgetBytes({ isConstrained: constrainedDevice }),
      onEvict: (key, rt, _bytes, frames, layerVersions) => {
        if (!diskCache.isEnabled || diskCache.has(key) || pendingSpills.has(key)) return;
        const lm = layerManagerRef.current;
        if (!lm || rt.destroyed) return;
        const extracted = lm.extractPlaybackProxyPixels(rt);
        if (!extracted) return;
        pendingSpills.add(key);
        void diskCache
          .spill(key, extracted.width, extracted.height, extracted.rgba, {
            frames,
            layerVersions,
            anchorFrame: currentAnchorFrame,
          })
          .finally(() => {
            pendingSpills.delete(key);
          });
      },
      dispose: (rt) => {
        layerManagerRef.current?.releasePlaybackProxyTexture(rt);
        if (!rt.destroyed) rt.destroy(true);
      },
    });
    playbackCacheBytesRef.current = () => proxyCache.stats().bytes;
    const dropProxyPictures = () => {
      if (engine.getIsPlaying() || !proxyCache.size) return;
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
    };
    window.addEventListener(LUMINA_MEMORY_PRESSURE_EVENT, dropProxyPictures);
    const debugHandle = (window as unknown as { __debugPixi?: Record<string, unknown> }).__debugPixi;
    if (debugHandle) {
      debugHandle.ramProxy = proxyCache;
      debugHandle.diskProxyCache = diskCache;
    }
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
        if (proxyDims) {
          proxyCache.clear(); // zoomed: pictures of the new size from now on
          void diskCache.clear();
          nextShotFrameCacheKeys.clear();
        }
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
    const lastSeenLayerVersions = new Map<string, string>();
    const syncChangedLayerVersions = () => {
      const lm = layerManagerRef.current;
      if (!lm) return;
      const list = layersRef.current;
      let anyInvalidated = false;
      const seenIds = new Set<string>();
      for (const l of list) {
        seenIds.add(l.id);
        const nextVer = `${lm.getLayerVersion(l.id)}.${serialOf(l)}`;
        const prevVer = lastSeenLayerVersions.get(l.id);
        if (prevVer !== undefined && prevVer !== nextVer) {
          if (proxyCache.invalidateByLayer(l.id, nextVer) > 0) anyInvalidated = true;
          void diskCache.invalidateByLayer(l.id, nextVer);
          nextShotFrameCacheKeys.clear();
        }
        lastSeenLayerVersions.set(l.id, nextVer);
      }
      for (const oldId of [...lastSeenLayerVersions.keys()]) {
        if (!seenIds.has(oldId)) {
          lastSeenLayerVersions.delete(oldId);
          if (proxyCache.invalidateByLayer(oldId) > 0) anyInvalidated = true;
          void diskCache.invalidateByLayer(oldId);
          nextShotFrameCacheKeys.clear();
        }
      }
      if (anyInvalidated) publishCacheState();
    };
    syncChangedLayerVersionsRef.current = syncChangedLayerVersions;
    syncChangedLayerVersions();
    const layerVersionsFor = (displayed: ReturnType<typeof displayLayersFor>): Map<string, string> => {
      const lm = layerManagerRef.current!;
      if (proxySourceFor !== layersRef.current) {
        proxySourceFor = layersRef.current;
        proxySourceById = new Map(proxySourceFor.map((l) => [l.id, l]));
      }
      const map = new Map<string, string>();
      for (const l of displayed) {
        if (!l.isVisible) continue;
        map.set(l.id, `${lm.getLayerVersion(l.id)}.${serialOf(proxySourceById.get(l.id) ?? l)}`);
      }
      return map;
    };
    const proxyKeyFor = (displayed: ReturnType<typeof displayLayersFor>, size: { width: number; height: number }) => {
      const lm = layerManagerRef.current!;
      if (proxySourceFor !== layersRef.current) {
        proxySourceFor = layersRef.current;
        proxySourceById = new Map(proxySourceFor.map((l) => [l.id, l]));
      }
      // A changed layer model (blend, mask, effects…) is a new object: a new serial
      const sig = frameSignature(displayed, (l) => `${lm.getLayerVersion(l.id)}.${serialOf(proxySourceById.get(l.id) ?? l)}`);
      return `${size.width}x${size.height}|${lm.getPlaybackProxyContextKey()}|${sig}${videoStage()?.missing(displayed) ?? ''}`;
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
        direction: engine.getPlaybackDirection(),
        constrained: constrainedDevice,
      });
    };
    const restoreFromDiskAsync = (
      frame: number,
      key: string,
      size: { width: number; height: number; bytes: number },
      protectedKeys?: ReadonlySet<string>,
      anchorFrame?: number,
    ) => {
      if (activeRestoreCount >= 2 || pendingRestores.has(key) || proxyCache.has(key)) return;
      if (!diskCache.has(key)) return;
      pendingRestores.add(key);
      activeRestoreCount++;
      void diskCache
        .restore(key)
        .then((decoded) => {
          if (!decoded || proxyDisposed || !proxyOn()) return;
          const lm = layerManagerRef.current;
          if (!lm) return;
          const rt = lm.createPlaybackProxyFromPixels(decoded.width, decoded.height, decoded.rgba);
          if (!rt) return;
          const stored = protectedKeys
            ? proxyCache.putWithWindow(key, rt, size.bytes, protectedKeys, anchorFrame, decoded.layerVersions)
            : proxyCache.put(key, rt, size.bytes, decoded.layerVersions);
          if (stored) {
            proxyCache.bindFrame(frame, key);
            if (decoded.frames.length) proxyCache.bindFrames(decoded.frames, key);
          }
        })
        .finally(() => {
          pendingRestores.delete(key);
          activeRestoreCount = Math.max(0, activeRestoreCount - 1);
        });
    };
    const findNextPlayableShot = () => {
      const playable = shotFoldersOf(layersRef.current).filter((s) => !s.meta?.shot?.disabled);
      if (playable.length < 2) return null;
      const idx = playable.findIndex((s) => s.id === currentShotIdRef.current);
      if (idx < 0 || idx + 1 >= playable.length) return null;
      return playable[idx + 1];
    };
    const captureProxy = (
      frame: number,
      key: string,
      size: { width: number; height: number; bytes: number },
      protectedKeys?: ReadonlySet<string>,
      anchorFrame?: number,
      layerVersions?: ReadonlyMap<string, string>,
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
        ? proxyCache.putWithWindow(key, rt, size.bytes, protectedKeys, anchorFrame, layerVersions)
        : (proxyCache.usedBytes + size.bytes <= proxyCache.budgetBytes && proxyCache.put(key, rt, size.bytes, layerVersions));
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
    const publishCacheState = () => {
      if (publishTimer !== null) return;
      publishTimer = setTimeout(() => {
        publishTimer = null;
        const on = engine.getRamProxyEnabled();
        const ramFrames = on ? proxyCache.cachedFrames() : [];
        const diskFrames = on ? diskCache.cachedFrames() : [];
        const ramStats = proxyCache.stats();
        const diskStats = diskCache.getStats();
        engine.setPlaybackCacheSummary({
          ramFrames: ramFrames.length,
          ramBytes: ramStats.bytes,
          ramBudgetBytes: ramStats.budgetBytes,
          diskFrames: diskFrames.length,
          diskBytes: diskStats.usedBytes,
          diskBudgetBytes: diskStats.budgetBytes,
          diskDegraded: diskStats.degraded,
          diskDegradedReason: diskStats.degradedReason,
        });
        engine.setCachedFrames(ramFrames);
        engine.setDiskCachedFrames(diskFrames);
      }, 140);
    };
    const unsubProxyCache = proxyCache.subscribe(publishCacheState);
    const unsubDiskCache = diskCache.subscribe(publishCacheState);
    const unsubProxySwitch = engine.onCacheChange(() => {
      if (engine.getRamProxyEnabled() || (!proxyCache.size && !diskCache.getStats().entries)) return;
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
    });
    const unsubDiskLimit = engine.onDiskCacheLimitChange((mb) => {
      saveDiskCacheLimitMb(mb);
      diskCache.setBudgetBytes(mb * MIB_BYTES);
      publishCacheState();
    });
    const unsubCacheClear = engine.onCacheClearRequest(() => {
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
      nextShotFrameCacheKeys.clear();
      lastSeenLayerVersions.clear();
      lastPrewarmedShotId = null;
      void diskCache.clear().finally(publishCacheState);
    });
    const unsubDiskRetry = engine.onDiskRetryRequest(() => {
      diskCache.resetDegraded();
      publishCacheState();
    });
    const show = () => {
      const lm = layerManagerRef.current;
      if (!lm) return;
      syncChangedLayerVersions();
      const playing = engine.getIsPlaying();
      videoStage()?.setAhead(playing ? 4 : 0);
      const displayed = solo && playing && !liveKeyframePreviewRef.current
        ? playbackDisplay(engine.getTime()) : displayLayersFor(layersRef.current);
      let proxied = false;
      if (playing && proxyOn()) {
        const t = engine.getTime();
        currentAnchorFrame = t;
        const size = proxySize();
        const key = proxyKeyFor(displayed, size);
        const hit = proxyCache.get(key);
        const win = getPlayheadWindow(t);
        const protectedKeys = proxyCache.keysForFrames(win.windowFrames);
        protectedKeys.add(key);
        if (hit) {
          proxyCache.bindFrame(t, key);
          lm.setPlaybackProxy(hit);
          proxied = true;
          // Warm upcoming disk-cached frames along playback direction into RAM ahead of playhead
          const dir = engine.getPlaybackDirection();
          const range = engine.getRange();
          const start = range?.start ?? 0;
          const last = range?.end ?? engine.getLength() - 1;
          for (let k = 1; k <= 12; k++) {
            const nf = t + k * dir;
            if (nf < start || nf > last) break;
            if (proxyCache.isFrameCached(nf)) continue;
            const dk = diskCache.frameKey(nf);
            if (dk) {
              restoreFromDiskAsync(nf, dk, size, protectedKeys, t);
              continue;
            }
            videoStage()?.warm(playbackDisplay(nf));
            break;
          }
        } else {
          // If this frame is cached on disk, trigger async restore for upcoming scrub/loop
          if (diskCache.has(key)) {
            restoreFromDiskAsync(t, key, size, protectedKeys, t);
          }
          lm.setPlaybackProxy(null);
          const sig = buildDisplaySig(displayed);
          if (sig !== lastSyncSig) {
            lastSyncSig = sig;
            lm.syncLayers(displayed);
          }
          proxyCache.revalidateFrames([t], () => key); // its old picture (before an edit) is freed
          if (videoStage()?.isExact() ?? true) {
            captureProxy(t, key, size, protectedKeys, t, layerVersionsFor(displayed));
          }
          proxied = true;
        }
        // Continuous film playback: prewarm the next shot right before switching
        const nextShot = findNextPlayableShot();
        if (
          shouldPrewarmNextShot({
            isPlayingFilm: engine.isPlayingFilm(),
            currentFrame: t,
            shotEndFrame: engine.getRange()?.end ?? engine.getLength() - 1,
            fps: engine.getFps(),
            hasNextShot: Boolean(nextShot),
            alreadyPrewarmedShotId: lastPrewarmedShotId,
            nextShotId: nextShot?.id ?? null,
          }) &&
          nextShot
        ) {
          lastPrewarmedShotId = nextShot.id;
          const nextIds = new Set<string>();
          for (let f = 0; f < Math.min(8, engine.getLength()); f++) {
            for (const l of displayLayersFor(layersRef.current, { shot: nextShot.id, time: f, personal: false })) {
              if (l.isVisible) nextIds.add(l.id);
            }
          }
          if (nextIds.size) lm.prefetch([...nextIds]);
          const preMap = nextShotFrameCacheKeys.get(nextShot.id);
          if (preMap) {
            for (const [f, pk] of preMap) {
              if (f < 8 && diskCache.has(pk) && !proxyCache.has(pk)) {
                restoreFromDiskAsync(f, pk, size);
              }
            }
          }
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
      // An adjustment layer outside the tracks stays picked: its keys are edited while the frame moves
      if (active.layerType === 'adjustment' && !celOfLayer(layersRef.current, active.id)) return;
      onSelectLayer?.(shown);
    };
    // RAM Proxy in the background: while paused with the timeline open and nobody touching the
    // canvas, idle time renders the next frames into the cache (one per idle slice), then puts
    // the frame being edited back before anything is painted. Known frames are re-checked too.
    let proxyDisposed = false;
    let idleId = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let revalidateCursor = 0;
    let videoWaits = 0;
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
    window.addEventListener('scroll', onKeyInput, { capture: true, passive: true });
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
      syncChangedLayerVersions();
      const size = proxySize();
      proxyCache.trimFrames(engine.getLength());
      const known = proxyCache.knownFrames();
      if (known.length) {
        // A few at a time: with tens of thousands of cels each check takes a while
        const since = performance.now();
        for (let i = 0; i < Math.min(8, known.length) && (i === 0 || performance.now() - since < 8); i++) {
          revalidateCursor = (revalidateCursor + 1) % known.length;
          proxyCache.revalidateFrames([known[revalidateCursor]], (f) => proxyKeyFor(playbackDisplay(f), size));
        }
      }
      const range = engine.getRange();
      const start = range?.start ?? 0;
      const end = range?.end ?? engine.getLength() - 1;
      if (end <= start) return idleWait('single-frame', 1500);
      const anchor = engine.getTime();
      currentAnchorFrame = anchor;
      const winPlan = computeSlidingWindowPlan({
        currentFrame: anchor,
        start,
        end,
        loop: engine.getLoop(),
        direction: engine.getPlaybackDirection(),
        constrained: constrainedDevice,
        maxUniquePictures: Math.max(2, Math.floor(proxyCache.budgetBytes / Math.max(1, size.bytes))),
        isCached: (f) => proxyCache.isFrameCached(f),
        limit: 1,
      });
      const inSlidingWindow = winPlan.prefetchOrder.length > 0;
      const next = inSlidingWindow
        ? winPlan.prefetchOrder[0]
        : prerenderOrder(anchor, start, end, true, 1, (f) => proxyCache.isFrameCached(f) || diskCache.isFrameCached(f))[0];
      if (next === undefined) {
        // Idle prewarm: prepare opening frames of the next shot when current shot is cached
        const nextShot = findNextPlayableShot();
        if (nextShot && diskCache.isEnabled) {
          let preMap = nextShotFrameCacheKeys.get(nextShot.id);
          if (!preMap) {
            preMap = new Map();
            nextShotFrameCacheKeys.set(nextShot.id, preMap);
          }
          const preFrame = pickIdleNextShotFrame({
            nextShotFrameCount: Math.max(1, engine.getLength()),
            constrained: constrainedDevice,
            isCached: (f) => {
              const k = preMap!.get(f);
              return Boolean(k && (proxyCache.has(k) || diskCache.has(k)));
            },
          });
          if (preFrame !== null) {
            const shotDisp = displayLayersFor(layersRef.current, { shot: nextShot.id, time: preFrame, personal: false });
            const shotKey = proxyKeyFor(shotDisp, size);
            preMap.set(preFrame, shotKey);
            if (!proxyCache.has(shotKey) && !diskCache.has(shotKey)) {
              lm.syncLayers(shotDisp);
              const shotRt = lm.renderPlaybackProxy(size.width, size.height);
              show();
              if (shotRt) {
                const pixels = lm.extractPlaybackProxyPixels(shotRt);
                shotRt.destroy(true);
                if (pixels) {
                  void diskCache.spill(shotKey, pixels.width, pixels.height, pixels.rgba, {
                    layerVersions: layerVersionsFor(shotDisp),
                  });
                }
                return idleWait('next-shot-prewarm', 180);
              }
            }
          }
        }
        return idleWait('all-cached', 1000);
      }
      const displayed = playbackDisplay(next);
      const key = proxyKeyFor(displayed, size);
      if (proxyCache.has(key)) {
        proxyCache.bindFrame(next, key); // a held cel: same picture as a frame already cached
        return idleWait('shared', 16);
      }
      const protectedKeys = proxyCache.keysForFrames(winPlan.windowFrames);
      if (inSlidingWindow) protectedKeys.add(key);
      // If already on disk, promote back into RAM instead of re-rendering
      if (diskCache.has(key)) {
        restoreFromDiskAsync(next, key, size, inSlidingWindow ? protectedKeys : undefined, anchor);
        return idleWait('disk-restore', 40);
      }
      if (!inSlidingWindow && proxyCache.usedBytes + size.bytes > proxyCache.budgetBytes && !diskCache.isEnabled) {
        return idleWait('full', 2000);
      }
      // Decoded first, away from the screen
      const decoding = videoWaits < 3 ? videoStage()?.prepareToShow(displayed) : null;
      if (decoding) {
        videoWaits++;
        void decoding.then(() => idleWait('video', 0));
        return;
      }
      const stuck = videoWaits >= 3;
      videoWaits = 0;
      const t0 = performance.now();
      lm.syncLayers(displayed);
      if (stuck && !(videoStage()?.isExact() ?? true)) {
        show();
        return idleWait('video-late', 2000);
      }
      const ok = captureProxy(next, key, size, inSlidingWindow ? protectedKeys : undefined, anchor, layerVersionsFor(displayed));
      show(); // the frame being edited again, before the next paint
      if (!ok) return idleWait('full', 2000);
      idleWait('rendered', performance.now() - t0 > 40 ? 250 : 30);
    };
    scheduleIdle(1000);
    let prevPlayFrame = engine.getTime();
    let wasPlaying = engine.getIsPlaying();
    let lastPlaybackKey = '';
    let lastPlaybackAt = 0;
    let slowFrames = 0;
    let reducedPreview = false;
    const isAudioLayerActive = (layer: LayerModel): boolean => {
      if (!layer.isVisible || !layer.meta?.audio) return false;
      const all = layersRef.current;
      const byId = new Map(all.map((l) => [l.id, l]));
      let parentId = layer.parentId ?? null;
      const seen = new Set<string>([layer.id]);
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) break;
        if (!parent.isVisible) return false;
        parentId = parent.parentId ?? null;
      }
      const activeShot = currentShotIdRef.current;
      if (activeShot) {
        const ownerShot = shotOfLayer(all, layer.id);
        if (ownerShot && ownerShot !== activeShot) return false;
      }
      return true;
    };
    isAudioLayerActiveInCurrentViewRef.current = isAudioLayerActive;
    const playableAudioItems = () =>
      audioLayersRef.current
        .filter(isAudioLayerActive)
        .map((l) => ({ layerId: l.id, meta: normalizeAudioTrackMeta(l.meta!.audio) }));
    // 非 ×1 變速或不掉格慢播時將音訊靜音，避免音畫脫節
    const playingAudioItems = () =>
      engine.getPlaybackSpeed() === 1 && engine.getDropFrames() ? playableAudioItems() : [];
    const audioLoopConfig = () => {
      if (engine.isPlayingFilm()) {
        return { rangeStart: 0, rangeEnd: Math.max(0, engine.getLength() - 1), loop: false };
      }
      const r = engine.getRange();
      return {
        rangeStart: r?.start ?? 0,
        rangeEnd: r?.end ?? Math.max(0, engine.getLength() - 1),
        loop: engine.getLoop(),
      };
    };
    const playbackConfigKey = () => {
      const cfg = audioLoopConfig();
      return `${engine.getPlaybackSpeed()}|${engine.getDropFrames() ? 1 : 0}|${engine.getFps()}|${cfg.rangeStart}-${cfg.rangeEnd}|${engine.isPlayingFilm() ? 1 : 0}`;
    };
    engine.setExternalClock(() => audioPlayerRef.current?.getPlaybackClock() ?? null);
    // Dragging along the timeline: each frame is decoded in the workers and shown when it is ready, then
    // the frame the pointer reached meanwhile. The layer list follows once the pointer rests.
    let seeking = 0; // the decode being waited for (0: none)
    let seekCount = 0;
    let lastSeekAt = -Infinity;
    let selectTimer: ReturnType<typeof setTimeout> | null = null;
    let seekDisposed = false;
    const showSeek = () => {
      if (seeking) return;
      const lm = layerManagerRef.current;
      const frame = engine.getTime(), models = layersRef.current;
      const displayed = lm ? displayLayersFor(models) : [];
      const waits = [lm?.prepareToShow(displayed.filter((l) => l.isVisible).map((l) => l.id)), videoStage()?.prepareToShow(displayed)].filter(Boolean);
      const wait = waits.length ? Promise.race([Promise.all(waits), new Promise((resolve) => setTimeout(resolve, 600))]) : null;
      if (!wait) return show();
      const turn = seeking = ++seekCount;
      void wait.then(() => {
        if (seeking !== turn) return; // shown on the spot meanwhile
        seeking = 0;
        if (seekDisposed || engine.getIsPlaying()) return;
        const moved = engine.getTime() !== frame;
        if (moved && layersRef.current === models && layerManagerRef.current === lm) {
          lm!.syncLayers(displayed);
          showSeek();
        } else show();
      });
    };
    const resampleMeshes = () => {
      playbackFrames.clear();
      lastSyncSig = '';
      if (!seekDisposed) show();
    };
    if (layerManagerRef.current) layerManagerRef.current.onMeshReady = resampleMeshes;
    videoPictureRef.current = () => {
      lastSyncSig = '';
      if (!seeking) show();
    };
    const settleSeek = () => {
      if (selectTimer !== null) {
        clearTimeout(selectTimer);
        selectTimer = null;
        flushSync(selectShown); // before the stroke or shortcut that comes next reads the active layer
      }
      if (seeking) {
        seeking = 0;
        show();
      }
    };
    // Anything done next is done on the frame and layer the timeline points to
    window.addEventListener('pointerdown', settleSeek, true);
    window.addEventListener('keydown', settleSeek, true);
    const unsubFrame = engine.onFrameChange((t, byUser) => {
      if (byUser && !engine.getIsPlaying()) showSeek();
      else {
        seeking = 0;
        show();
      }
      if (cameraPreviewActiveRef.current) syncCameraPreviewViewportRef.current(t);
      if (engine.getIsPlaying()) {
        if (adaptiveResolution && !reducedPreview) {
          const now = performance.now();
          const slow = lastPlaybackAt && !byUser && now - lastPlaybackAt > 1600 / (engine.getFps() * engine.getPlaybackSpeed());
          slowFrames = slow ? slowFrames + 1 : Math.max(0, slowFrames - 1);
          lastPlaybackAt = now;
          if (slowFrames >= 3) {
            reducedPreview = true;
            setPlaybackResolutionRef.current(true);
          }
        }
        // 僅在手動跳格，或未由音訊主時鐘接管的循環折返／切鏡時才重啟音訊
        if (byUser) {
          const cfg = audioLoopConfig();
          void audioPlayerRef.current?.startPlayback(playingAudioItems(), t, engine.getFps(), cfg.rangeEnd, cfg);
        } else if (t < prevPlayFrame && (engine.isPlayingFilm() || !audioPlayerRef.current?.isMasterClockActive())) {
          const cfg = audioLoopConfig();
          void audioPlayerRef.current?.startPlayback(playingAudioItems(), t, engine.getFps(), cfg.rangeEnd, cfg);
        }
        prevPlayFrame = t;
      } else {
        workspaceRuntimeStore.setAnimFrame(t);
        if (byUser) {
          const now = performance.now(), quick = now - lastSeekAt < 150;
          lastSeekAt = now;
          if (selectTimer !== null) clearTimeout(selectTimer);
          selectTimer = null;
          if (quick) selectTimer = setTimeout(() => { selectTimer = null; selectShown(); }, 120);
          else selectShown();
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
        const cfg = audioLoopConfig();
        const nextKey = playbackConfigKey();
        if (wasPlaying && nextKey === lastPlaybackKey) {
          // 僅切換循環開關時原地更新排程，不中斷正在播放的聲音
          audioPlayerRef.current?.updateLoopConfig(cfg.loop, cfg.rangeStart, cfg.rangeEnd);
        } else {
          lastPlaybackKey = nextKey;
          void audioPlayerRef.current?.startPlayback(
            playingAudioItems(),
            engine.getTime(),
            engine.getFps(),
            cfg.rangeEnd,
            cfg
          );
        }
      } else {
        lastPlaybackKey = '';
        audioPlayerRef.current?.stopPlayback();
        if (reducedPreview) setPlaybackResolutionRef.current(false);
        lastPlaybackAt = 0;
        slowFrames = 0;
        reducedPreview = false;
        lastSyncSig = '';
        workspaceRuntimeStore.setAnimFrame(engine.getTime());
      }
      wasPlaying = playing;
      show();
      // Navigator / mirror view: one redraw for the frame playback stopped on
      if (!playing && navigatorPendingRef.current) notifyNavigatorDirty();
      if (cameraPreviewActiveRef.current) syncCameraPreviewViewportRef.current(engine.getTime());
      if (!playing) selectShown();
    });
    return () => {
      engine.setExternalClock(null);
      unsubFrame();
      unsubPlay();
      seekDisposed = true;
      if (layerManagerRef.current?.onMeshReady === resampleMeshes) layerManagerRef.current.onMeshReady = null;
      videoPictureRef.current = null;
      window.removeEventListener('pointerdown', settleSeek, true);
      window.removeEventListener('keydown', settleSeek, true);
      if (selectTimer !== null) {
        clearTimeout(selectTimer);
        selectShown();
      }
      if (reducedPreview) setPlaybackResolutionRef.current(false);
      proxyDisposed = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (idleId) idleApi.cancelIdleCallback?.(idleId);
      if (publishTimer !== null) clearTimeout(publishTimer);
      window.removeEventListener('pointerdown', onInputDown, true);
      window.removeEventListener('pointerup', onInputUp, true);
      window.removeEventListener('pointercancel', onInputUp, true);
      window.removeEventListener('keydown', onKeyInput, true);
      window.removeEventListener('scroll', onKeyInput, true);
      unsubProxyCache();
      unsubDiskCache();
      unsubProxySwitch();
      unsubDiskLimit();
      unsubCacheClear();
      unsubDiskRetry();
      syncChangedLayerVersionsRef.current = () => {};
      window.removeEventListener(LUMINA_MEMORY_PRESSURE_EVENT, dropProxyPictures);
      playbackCacheBytesRef.current = () => 0;
      layerManagerRef.current?.setPlaybackProxy(null);
      proxyCache.clear();
      void diskCache.clear();
      engine.setCachedFrames([]);
      engine.setDiskCachedFrames([]);
      if (debugHandle?.ramProxy === proxyCache) delete debugHandle.ramProxy;
      if (debugHandle?.diskProxyCache === diskCache) delete debugHandle.diskProxyCache;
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
    const used = new Set(animFolder ? folderCelsOf(layersRef.current, animFolder.id).map(c => c.label) : []);
    let n = animEntries.filter((e) => e.ref === undefined).length + 1;
    while (used.has(String(n))) n++;
    return String(n);
  };
  const canCreateAnimFolder = (!isGuest || isP2PRoomActive) && !isCanvasViewer && Boolean(onCreateLayer);
  const canAddCel = (folder: LayerModel | null) => Boolean(folder && (!isGuest || isP2PRoomActive) && !isCanvasViewer && folderAccess.canAdd(folder));
  const createAnimationFolder = asOneStep(async () => {
    if (!onCreateLayer || canvasBusyLock.isLocked()) return;
    const fps = timelineFps(layersRef.current, currentShotIdRef.current);
    const folder = await onCreateLayer(`動畫 ${animFolders.length + 1}`, 'normal', 'group', null, null, { meta: { animation: { fps, holdLast: true } }, select: false });
    if (!folder) return;
    await onCreateLayer('1', 'normal', 'raster', folder.id, folder.id);
    setIsAnimationTimelineOpen(true);
  });

  const convertGroupToAnimationFolder = asOneStep(async (folderId: string) => {
    const folder = layersRef.current.find((l) => l.id === folderId);
    if (!folder || folder.layerType !== 'group' || folder.meta?.animation || !canManageLayer(folder)
      || canvasBusyLock.isLocked() || !onUpdateLayerProps) return;
    const fps = timelineFps(layersRef.current, folder.id);
    await onUpdateLayerProps(folder.id, { meta: { ...folder.meta, animation: { fps, holdLast: true } } });
    if (!layersRef.current.some((l) => l.parentId === folder.id && l.layerType !== 'mask')) {
      await onCreateLayer?.('1', 'normal', 'raster', folder.id, folder.id);
    }
    onSelectLayer?.(folder.id);
    setIsAnimationTimelineOpen(true);
  });
  /**
   * A new track with the same timing as `folderId` and nothing drawn: one empty cel for each cel
   * (same holds, gaps and clip breaks), reuses pointing at the new track's own cels, blank frames
   * kept. For colour, shadow or effect passes over a finished animation. One undo step.
   */
  const duplicateTrackAsBlank = asOneStep(async (folderId: string) => {
    const source = layersRef.current.find((l) => l.id === folderId);
    if (!onCreateLayer || !source || canvasBusyLock.isLocked()) return;
    const entries = celEntriesOf(layersRef.current, folderId);
    const groupId = `blank_track_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const desc = t.animation.duplicateTrackBlank;
    const make = async (...args: Parameters<NonNullable<typeof onCreateLayer>>) => {
      const created = await onCreateLayer(...args);
      if (created) recordLayerCreation(created, [], { groupId, desc });
      return created || null;
    };
    const animation = { fps: timelineFps(layersRef.current, source.id), ...(source.meta?.animation?.length ? { length: source.meta.animation.length } : {}), ...(source.meta?.animation?.holdLast ? { holdLast: true } : {}) };
    const folder = await make(t.animation.blankTrackName.replace('{name}', source.name), 'normal', 'group', source.id, source.parentId ?? null, { meta: { animation }, select: false });
    if (!folder) return;
    const copies = new Map<string, string>();
    const laterRefs: Array<{ id: string; ref: string }> = [];
    let above = folder.id;
    for (const e of entries) {
      const timing: NonNullable<LayerMeta['cel']> = {
        ...(e.hold > 1 ? { hold: e.hold } : {}),
        ...(e.gapBefore ? { gapBefore: e.gapBefore } : {}),
        ...(e.clipBreak ? { clipBreak: true } : {}),
        // Ended by the painter: the copy ends there too
        ...(source.meta?.animation?.holdLast && e === entries[entries.length - 1] && !e.open ? { hold: e.hold, end: e.hold } : {}),
      };
      let created: LayerModel | null;
      if (e.ref !== undefined) {
        const target = e.ref ? copies.get(e.ref) : '';
        created = await make(e.blank || !e.ref ? BLANK_CEL_NAME : e.label, 'normal', 'group', above, folder.id, { meta: { cel: { ...timing, ref: target ?? '' } }, select: false });
        if (created && target === undefined && e.ref) laterRefs.push({ id: created.id, ref: e.ref });
      } else {
        created = await make(e.label, 'normal', 'raster', above, folder.id, { meta: buildNewCelMeta(folder, null, Object.keys(timing).length ? timing : null), select: false });
        if (created) copies.set(e.id, created.id);
      }
      if (!created) return;
      above = created.id;
    }
    if (entries.length === 0) {
      const first = await make('1', 'normal', 'raster', folder.id, folder.id, { select: false });
      if (first) copies.set('', first.id);
    }
    // A reuse of a cel that comes later on the track points at it once it exists
    await waitForLayerModels(laterRefs.map((r) => r.id));
    for (const r of laterRefs) {
      const layer = entryLayer(r.id);
      const to = copies.get(r.ref);
      if (layer && to) onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, cel: { ...layer.meta?.cel, ref: to } } });
    }
    const firstCel = copies.values().next().value;
    if (firstCel) onSelectLayer?.(firstCel);
  });
  // 順移 (ripple): on, a new / deleted cel moves everything after it; off (the default, as in CSP),
  // its neighbours give or take the frames so later cels keep their timing. A viewer's own setting.
  const [animRipple, setAnimRipple] = useState(() => {
    try {
      return localStorage.getItem('atelier_anim_ripple') === '1';
    } catch {
      return false;
    }
  });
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
    const focused = activeLayerRef.current;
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
        // Made from the drawing by 跨格自動上色: the new cel gets its own once it is coloured
        if (k.meta?.celPart && k.meta.celPart !== 'source') continue;
        const isVisible = k.isVisible || k.meta?.celPart === 'source';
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
        if (k.opacity !== made.opacity || isVisible !== made.isVisible || k.clipToBelow) await onUpdateLayerProps?.(made.id, { opacity: k.opacity, isVisible, ...(k.clipToBelow ? { clipToBelow: true } : {}) });
        if (group) await copyInto(k.id, made.id, depth + 1);
      }
    };
    await copyInto(template.id, root.id, 0);
    const sameName = focused && all.find(l => l.name === focused.name && l.layerType === focused.layerType && copies.has(l.id));
    onSelectLayer?.(copies.get(focused?.id ?? '') ?? copies.get(sameName?.id ?? '') ?? drawable ?? root.id);
    return root;
  };
  const makeAnimationFrame = asOneStep(async (plain = false): Promise<LayerModel | null | undefined> => {
    if (!animFolder) {
      if (canCreateAnimFolder) await createAnimationFolder();
      return;
    }
    if (!onCreateLayer) return;
    if (!canAddCel(animFolder)) return void warn('這個動畫資料夾沒有共用，只有建立者能加格。');
    const time = animationEngine?.getTime() ?? 0;
    const folderId = animFolder.id;
    // A folder cel (the one on screen, else the last one) is copied as a whole structure
    const here = currentAnimEntry().entry;
    const templateId = celLayerOf(here ?? animEntries[animEntries.length - 1]);
    const sourceLayer = templateId ? layersRef.current.find((l) => l.id === templateId) : undefined;
    const template = !plain && sourceLayer && sourceLayer.layerType === 'group' && sourceLayer.meta?.cel?.ref === undefined ? sourceLayer : undefined;
    const make = async (after: string, hold: number | null) => {
      const meta = buildNewCelMeta(animFolder, sourceLayer, hold && hold > 1 ? { hold } : null);
      const created = template
        ? await createCelLike(template, nextCelName(), after, folderId, meta)
        : await createLayerWithUndo(nextCelName(), 'normal', !plain && sourceLayer?.layerType === 'vector' ? 'vector' : 'raster', after, folderId, { meta });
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
      return created;
    }
    const after = here?.id ?? animEntries[animEntries.length - 1]?.id ?? folderId;
    const hold = animRipple ? null : roomWithoutRipple();
    return make(after, hold);
  });
  // Pressed again before the last cel is there: wait for it, or both get the same number and swap places
  const makeAnimationFrameRef = useRef(makeAnimationFrame);
  makeAnimationFrameRef.current = makeAnimationFrame;
  const newCelsRef = useRef({ waiting: 0, last: Promise.resolve() });
  const addAnimationFrame = (plain = false) => {
    const queue = newCelsRef.current;
    if (queue.waiting >= 6) return queue.last;
    queue.waiting++;
    queue.last = queue.last.then(async () => {
      const created = await makeAnimationFrameRef.current(plain);
      if (created) await waitForLayerModels([created.id]);
      await new Promise((done) => setTimeout(done, 30));
    }).catch((error) => console.warn('[animation] Could not add a cel:', error)).finally(() => { queue.waiting--; });
    return queue.last;
  };
  const duplicateAnimationFrame = async () => {
    const { entry, index } = currentAnimEntry();
    if (!entry || !animFolder) return;
    const time = animationEngine?.getTime() ?? 0;
    const split = !animRipple && celInsertAt(animEntries, time);
    const frame = split ? split.start : Math.max(time, entryStart(animEntries, index) + entry.hold);
    await celWorkflow.duplicateSpecificCelToFrame(animFolder.id, entry.id, frame, true);
  };
  /** Shows a cel again without copying it (an empty group pointing at it: editing the cel changes every repeat) */
  const reuseAnimationCel = async (celId: string) => {
    if (animFolder) await celWorkflow.specifyCelAtFrame(animFolder.id, celId, animationEngine?.getTime() ?? 0);
  };
  /**
   * A blank frame: an empty group with ref '' (no textures), so this track shows nothing there, in
   * playback and in exported files alike. Placed like a new cel (at the playhead, or past the end).
   */
  const addBlankAnimationFrame = asOneStep(async () => {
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
  });
  const entryLayer = (id: string | undefined) => (id ? layersRef.current.find((l) => l.id === id) : undefined);
  /** `ended`: a last cel that ends there instead of staying on to the end of the timeline */
  const setEntryHold = (entryId: string | undefined, hold: number, ended = false) => {
    const layer = entryLayer(entryId);
    if (!layer) return;
    if (!canManageLayer(layer)) return warn('這一格是其他畫師的，只有他能改停留格數。');
    const { end: _end, ...cel } = layer.meta?.cel ?? {};
    onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, cel: { ...cel, hold, ...(ended ? { end: hold } : {}) } } });
  };
  const heldByHand = (layer: LayerModel, hold: number) =>
    celHeldByHand(layersRef.current, layer, hold, { setLength: animSetLength, folderIds: animTracks.map((t) => t.folderId) });
  /** The painter set this hold (dragged an edge, typed frames) */
  const setEntryHoldByHand = (entryId: string | undefined, hold: number) => {
    const layer = entryLayer(entryId);
    if (layer) setEntryHold(entryId, hold, heldByHand(layer, hold).end !== undefined);
  };
  const setAnimationHold = (hold: number) => setEntryHoldByHand(currentAnimEntry().entry?.id, hold);
  /** The last cel of a track stays on to the end of the timeline, or ends after its own hold */
  const setLastCelStaysOn = (folderId: string, on: boolean) => {
    const folder = entryLayer(folderId);
    const last = celEntriesOf(layersRef.current, folderId).at(-1);
    const layer = entryLayer(last?.id);
    if (!folder || !last || !layer || Boolean(last.open) === on) return;
    // A track from before this was there gets it with the first use
    if (on && !folder.meta?.animation?.holdLast) {
      if (!canManageLayer(folder)) return;
      onUpdateLayerProps?.(folder.id, { meta: { ...folder.meta, animation: { ...folder.meta?.animation, fps: timelineFps(layersRef.current, folder.id), holdLast: true } } });
      if (layer.meta?.cel?.end === undefined) return;
    }
    // Ended: after its own hold, never past the end the timeline shows
    const shown = shownEntries(celEntriesOf(layersRef.current, folderId), animTimelineLength).at(-1)!;
    setEntryHold(last.id, on ? last.hold : Math.min(last.hold, shown.hold), !on);
  };
  /** Layers just created through onCreateLayer reach layersRef a render later */
  const waitForLayerModels = async (ids: string[]) => {
    for (let i = 0; i < 80 && !ids.every((id) => layersRef.current.some((l) => l.id === id)); i++) await new Promise((r) => setTimeout(r, 50));
  };
  const {
    celWorkflow, convertLayersToAnimation, applyBatchRenameAndOrder,
    commitAnimationPlacement, placeAnimationEntries, shiftPickedCels, holdPickedCels, deletePickedCels, copyAnimationEntries, pasteAnimationEntries,
    moveAnimationTrackClip, batchMoveAnimationTrackClips, trimAnimationTrackClip,
    captureCanvasForStoryboard, applyStoryboardToTimeline, splitAnimationTrackClip, mergeAnimationTrackClips,
    updateAnimationCelMeta, setAnimationLabels, repeatAnimationEntries, setAnimationEntriesHold, placeMouthShapes, importVideoFrames,
  } = useTimelineClipOps({
    shotLayers, shotId: currentShotId, fps: animFps, canCreateAnimFolder, waitForLayerState,
    get snapshotCopiedLayers() { return snapshotCopiedLayers; },
    get pasteCopiedLayers() { return pasteCopiedLayers; },
    get reorderShownLayers() { return reorderShownLayers; },
    canvas, layersRef, layerManagerRef, tileEngineRef, animEngineRef, animFolder, animTimelineLength, t, warn,
    canAddCel, entryLayer, celHeldByHand: heldByHand, setEntryHoldByHand,
    buildNewCelMeta, mirrorPersonalCelColor, createLayerWithUndo, deleteLayerWithUndo,
    recordLayerCreation, asOneStep, waitForLayerItem, waitForLayerModels, commitTilePatch, setIsAnimationTimelineOpen, ripple: animRipple,
    onCreateLayer, onReorderLayer, onSelectLayer, onUpdateLayerProps,
    // Timeline handlers read these callbacks after the workspace has rendered.
    get canManageLayer() { return canManageLayer; },
    get stampImportedImage() { return stampImportedImage; },
  });
  useClipLinkedVideos({ pending: clipVideos, onDone: onClipVideosDone, canvas, ready: isCanvasPresented, layersRef, t, importVideoFrames,
    addVideo: async (file, opts) => Boolean(await videoObjectsRef.current?.add(file, opts)),
  });
  const celSpacing = useCelSpacing({
    canvas, layersRef, layerManagerRef, t, warn, canAddCel, buildNewCelMeta, mirrorPersonalCelColor, createCelLike,
    createLayerWithUndo, deleteLayerWithUndo, asOneStep, waitForLayerModels, onUpdateLayerProps, onSelectLayer,
    isMine: madeByMe,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    get canManageLayer() { return canManageLayer; },
  });
  /** Brings a point of the canvas into the part a window leaves free */
  const revealBeside = (windowId: string) => (x: number, y: number) => {
    const at = viewportRef.current?.canvasToScreen(x, y), view = containerRef.current?.getBoundingClientRect();
    if (!at || !view) return;
    const win = document.querySelector(`[data-testid="${windowId}"]`)?.getBoundingClientRect();
    const free = { left: 0, top: 0, right: view.width, bottom: view.height };
    if (win && isPhone) free.bottom = Math.min(free.bottom, win.top - view.top);
    else if (win && win.left < view.right && win.right > view.left) {
      if (win.left - view.left > view.right - win.right) free.right = Math.min(free.right, win.left - view.left);
      else free.left = Math.max(0, win.right - view.left);
    }
    const w = free.right - free.left, h = free.bottom - free.top, room = Math.min(w, h) * 0.15;
    if (w < 40 || h < 40) return panNavigator(x, y);
    if (at.x < free.left + room || at.x > free.right - room || at.y < free.top + room || at.y > free.bottom - room) {
      viewportRef.current?.panBy(free.left + w / 2 - at.x, free.top + h / 2 - at.y);
    }
  };
  const inbetween = useInbetween({
    canvas, layersRef, layerManagerRef, vectorEngineRef, scopedUndoRef, userRef, t, warn, celScope, canEditPixels, spacing: celSpacing,
    waitForLayerItem, onUpdateLayerProps, commitTilePatch, commitOp, updateUndoRedoState,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    snapshotLayerTiles: async (l) => (await snapshotLayerContent(l)).tiles,
    get canManageLayer() { return canManageLayer; },
    frameNow: () => animEngineRef.current?.getTime() ?? 0,
    isPlaying: () => Boolean(animEngineRef.current?.getIsPlaying()),
    show: (frame, layerId) => { animEngineRef.current?.goTo(frame); onSelectLayer?.(layerId); },
    reveal: revealBeside('inbetween'),
    screenToCanvas: (x, y) => viewportRef.current?.screenToCanvas(x, y) ?? null,
  });
  inbetweenRef.current = inbetween;
  const celColor = useCelColor({
    canvas, layersRef, layerManagerRef, scopedUndoRef, userRef, t, warn, celScope, canEditPixels, canAddCel, createLayerWithUndo, deleteLayerWithUndo,
    waitForLayerModels, waitForLayerItem, onUpdateLayerProps, onSelectLayer, commitTilePatch, updateUndoRedoState,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    snapshotLayerTiles: async (l) => (await snapshotLayerContent(l)).tiles,
    get canManageLayer() { return canManageLayer; },
    get groupLayers() { return groupLayers; },
    frameNow: () => animEngineRef.current?.getTime() ?? 0,
    isPlaying: () => Boolean(animEngineRef.current?.getIsPlaying()),
    show: (frame, layerId) => { animEngineRef.current?.goTo(frame); onSelectLayer?.(layerId); },
    reveal: revealBeside('cel-color'),
    screenToCanvas: (x, y) => viewportRef.current?.screenToCanvas(x, y) ?? null,
    selectBucket: () => { setBucketMode('click'); setCurrentTool('bucket'); },
  });
  celColorRef.current = celColor;
  const deleteAnimationFrame = asOneStep(async () => {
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
      const gone = liveEntries[liveIndex];
      // The last cel gone: the one before it ends where that one was ended, if it was
      const endedHere = liveIndex === liveEntries.length - 1 && !gone.open && Boolean(liveFolder.meta?.animation?.holdLast);
      if (heir) setEntryHold(heir.id, Math.min(MAX_HOLD, heir.hold + gone.hold), endedHere);
      else warn('前後的格是別人的，沒辦法接手格數：後面的格往前移。', 3000);
    }
    await deleteLayerWithUndo(entry.id);
  });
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
    const animation = { ...animFolder.meta?.animation, fps: animFps };
    onUpdateLayerProps?.(animFolder.id, { meta: { ...animFolder.meta, animation: { ...animation, shared: !animation.shared } } });
  };
  /** For files: the canvas shows these layers once every video is at its exact picture */
  const showExactly = async (shown: LayerModel[]) => {
    await liveLayersRef.current?.stageRef.current?.prepare(shown);
    layerManagerRef.current?.syncLayers(shown);
  };
  const setAnimationFps = asOneStep(async (fps: number) => {
    if (!onUpdateLayerProps || !Number.isInteger(fps) || fps < 1 || fps > 60) return;
    const scope = timelineScopeLayers(layersRef.current, currentShotIdRef.current);
    const folders = scope.filter(isTimelineAnimationFolder);
    if (!folders.every(canManageLayer)) return;
    for (const folder of folders) {
      if (folder.meta?.animation?.fps === fps) continue;
      await onUpdateLayerProps(folder.id, { meta: { ...folder.meta, animation: { ...folder.meta?.animation, fps } } });
    }
    await videoObjectsRef.current?.fpsChanged(scope, fps, !folders.length);
  });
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
      const animation: NonNullable<LayerMeta['animation']> = { ...f.meta?.animation, fps: timelineFps(layersRef.current, f.id) };
      if (length) animation.length = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(length)));
      else delete animation.length;
      onUpdateLayerProps?.(f.id, { meta: { ...f.meta, animation } });
    };
    if (frames) return withLength(animFolder, frames);
    // Back to automatic: every length this painter may change goes
    for (const f of animFolders) if (f.meta?.animation?.length && canManageLayer(f)) withLength(f, null);
  };
  const topLayerOfShot = (shotId: string) => layerToPaintIn(layersRef.current, shotId) ?? shotId;
  // Another shot picked: its picture now, and the active layer follows into it
  useEffect(() => {
    const lm = layerManagerRef.current;
    if (lm && isEngineReady) lm.syncLayers(displayLayersFor(layersRef.current));
    const active = activeLayerRef.current;
    if (currentShotId && active) {
      const owner = shotOfLayer(layersRef.current, active.id);
      // The shot's top layer, never the shot folder itself (a folder can't be painted on)
      if (owner && owner !== currentShotId) onSelectLayer?.(topLayerOfShot(currentShotId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentShotId]);
  // The light table changed: show (or hide) its cels now
  useEffect(() => {
    const lm = layerManagerRef.current;
    if (lm && animationEngine) lm.syncLayers(displayLayersFor(layersRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightTable, animationEngine, celScope.store.ghosts]);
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
    if (on) setLightCanvasDragMode(false);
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
  useEffect(() => {
    if (!lightCanvasDragMode) return;
    if (!isAnimationTimelineOpen || !lightTable.enabled || !selectedLightRefId || !lightTableTransformsEnabled(lightTable)) {
      setLightCanvasDragMode(false);
      return;
    }
    const exitDrag = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setLightCanvasDragMode(false);
    };
    window.addEventListener('keydown', exitDrag, true);
    return () => window.removeEventListener('keydown', exitDrag, true);
  }, [isAnimationTimelineOpen, lightCanvasDragMode, lightTable.enabled, lightTable.transformsEnabled, selectedLightRefId]);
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

  const trackDeleteBlock = (folder: LayerModel) => animationTrackDeleteBlock(folder, layersRef.current, {
    readOnly: isCanvasViewer || (isP2PRoomActive ? p2pRoom.myPermission === 'viewer' : isGuest),
    canDelete: (layer) => Boolean(onDeleteLayer && madeByMe(layer)),
    roomActor: p2pLayerAcl,
  });
  const trackDeleteBlockRef = useRef(trackDeleteBlock);
  trackDeleteBlockRef.current = trackDeleteBlock;
  const trackDeletePending = useRef(false);
  const [deletedActiveTrack, setDeletedActiveTrack] = useState<{ canvasId: string; shotId: string | null; folderId: string } | null>(null);
  const deleteAnimationTrack = async (folderId: string) => {
    if (!canvas || trackDeletePending.current) return;
    const canvasId = canvas.id;
    const shotId = currentShotId;
    const sameView = () => containerRef.current && canvasMetaRef.current?.id === canvasId &&
      currentShotIdRef.current === shotId && userRef.current?.id === user?.id;
    const getDeletableFolder = () => {
      if (!sameView() || canvasBusyLock.isLocked() || autoActionBusyRef.current) return;
      const live = layersRef.current;
      const folder = (shotId ? layersInShot(live, shotId) : live).find((layer) => layer.id === folderId);
      if (folder && !trackDeleteBlockRef.current(folder)) return folder;
    };
    trackDeletePending.current = true;
    try {
      const deleted = await confirmAnimationTrackDeletion(folderId, getDeletableFolder, async (id, stillAllowed) => {
        const wasActive = animFolderIdRef.current === id;
        const applied = await deleteLayerWithUndo(id, stillAllowed);
        if (applied && wasActive && sameView()) setDeletedActiveTrack({ canvasId, shotId, folderId: id });
        return applied;
      }, t.animation);
      return deleted;
    } catch {
      if (sameView()) warn(t.layers.cannotDelete);
    } finally {
      trackDeletePending.current = false;
    }
  };
  useEffect(() => {
    if (!deletedActiveTrack) return;
    if (deletedActiveTrack.canvasId !== canvas?.id || deletedActiveTrack.shotId !== currentShotId) {
      setDeletedActiveTrack(null);
      return;
    }
    if (layers.some(({ id }) => id === deletedActiveTrack.folderId)) return;
    setDeletedActiveTrack(null);
    const next = animationTrackAfterDeletion(animFolders, activeAnimFolderId);
    if (next && next !== activeAnimFolderId) selectAnimationCell(next, animEngineRef.current?.getTime() ?? 0);
  }, [deletedActiveTrack, canvas?.id, currentShotId, layers, animFolders, activeAnimFolderId, selectAnimationCell]);
  const deleteTrackBlock = isAnimationTimelineOpen && animFolder ? trackDeleteBlock(animFolder) : null;
  const deleteTrackReason = deleteTrackBlock ? {
    readOnly: t.animation.deleteTrackReadOnly,
    locked: t.animation.deleteTrackLocked,
    denied: t.animation.deleteTrackDenied,
    lastLayer: t.animation.deleteTrackLastLayer,
  }[deleteTrackBlock] : null;

  /** GIF / video / sequence frames: one segment per distinct picture (held cels become one longer frame, keyframed moves get every step) */
  const planAnimationExport = (req: AnimationExportPlanRequest): AnimationExportPlan | null => {
    if (req.film || req.shotId) return planShotsExport(req);
    const { scope, useRange, range: explicitRange, transparent, useCamera } = req;
    const lm = layerManagerRef.current;
    const engine = animationEngine;
    if (
      !lm ||
      !engine ||
      !canvas ||
      !(
        animFolder ||
        layersRef.current.some(videoOf) ||
        layersRef.current.some(
          (l) =>
            l.meta?.vectorShapeKeys?.length || l.meta?.keyframes?.length ||
            l.meta?.deformAnim?.enabled ||
            l.meta?.rig?.enabled ||
            l.meta?.motionBlur?.enabled ||
            l.meta?.motionBlur?.ghosting?.enabled
        )
      )
    ) {
      return null;
    }
    const range = explicitRange ?? (useRange ? engine.getRange() : null);
    const maxFrame = Math.max(0, animTimelineLength - 1);
    const start = Math.max(0, Math.min(maxFrame, range?.start ?? 0));
    const end = Math.max(start, Math.min(maxFrame, range?.end ?? maxFrame));
    const only = scope === 'folder' && animFolder ? new Set([animFolder.id]) : scope === 'folders' ? new Set(animFolders.map((f) => f.id)) : null;
    const activeCam = useCamera ? findCameraLayer(layersRef.current, { visibleOnly: true }) : null;
    const camMeta = activeCam?.meta?.camera
      ? normalizeCameraMeta(activeCam.meta.camera, canvas.width, canvas.height)
      : null;
    const segments = exportSegments(layersRef.current, start, end, only, canvas.width, canvas.height, animFps);
    const bgColor = canvas.bgColor || '#FFFFFF';
    return {
      width: camMeta ? camMeta.width : canvas.width,
      height: camMeta ? camMeta.height : canvas.height,
      bgColor,
      segments,
      render: async (time) => {
        const renderOne = async (sampleTime: number): Promise<HTMLCanvasElement> => {
          // Personal eyes and onion skin never go into a file
          await showExactly(displayLayersFor(hideReferenceOnly3D(layersRef.current), {
            personal: false,
            time: sampleTime,
            only,
            subframeAccumulating: true,
            disableMotionBlur: req.disableMotionBlur,
          }));
          const fullCanvas = lm.renderCompositeCanvas({ transparent: Boolean(transparent) });
          if (!camMeta || !activeCam) return fullCanvas;
          const evCam = evaluateCameraFrame(
            camMeta,
            activeCam.meta?.keyframes,
            sampleTime,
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
        };
        const mbPlan = resolveFrameMotionBlurAccumulation(
          hideReferenceOnly3D(layersRef.current),
          time,
          canvas.width,
          canvas.height,
          { disableMotionBlur: req.disableMotionBlur, overrideSamples: req.motionBlurSamples }
        );
        if (mbPlan) {
          return accumulateSubframes(time, mbPlan.offsets, renderOne);
        }
        return renderOne(time);
      },
      done: () => {
        lm.syncLayers(displayLayersFor(layersRef.current));
        requestRenderRef.current();
      },
    };
  };

  /**
   * 多鏡頭 export: one shot, or the whole film (every shot not marked skip, one after another).
   * Each shot is the whole picture from its first frame to its last; the film's frame numbers run on
   * across shots. The camera is left out (each shot may frame differently).
   */
  const planShotsExport = ({ film, shotId, transparent }: AnimationExportPlanRequest): AnimationExportPlan | null => {
    const lm = layerManagerRef.current;
    if (!lm || !canvas) return null;
    const all = layersRef.current;
    const order = film
      ? shotFoldersOf(all).filter((s) => !s.meta?.shot?.disabled)
      : shotFoldersOf(all).filter((s) => s.id === shotId);
    if (!order.length) return null;
    const parts: Array<{ id: string; offset: number; length: number }> = [];
    const segments: Array<{ time: number; hold: number }> = [];
    let offset = 0;
    for (const shot of order) {
      const length = Math.max(1, shotFrames.get(shot.id) ?? 0);
      const sub = hideOtherShots(layersInShot(all, shot.id), shot.id);
      for (const seg of exportSegments(sub, 0, length - 1, null, canvas.width, canvas.height, timelineFps(all, shot.id))) {
        segments.push({ time: offset + seg.time, hold: seg.hold });
      }
      parts.push({ id: shot.id, offset, length });
      offset += length;
    }
    return {
      width: canvas.width,
      height: canvas.height,
      bgColor: canvas.bgColor || '#FFFFFF',
      segments,
      render: async (time) => {
        const part = parts.find((p) => time >= p.offset && time < p.offset + p.length) ?? parts[parts.length - 1];
        await showExactly(displayLayersFor(hideReferenceOnly3D(layersRef.current), { personal: false, time: time - part.offset, only: null, shot: part.id }));
        return lm.renderCompositeCanvas({ transparent: Boolean(transparent) });
      },
      done: () => {
        lm.syncLayers(displayLayersFor(layersRef.current));
        requestRenderRef.current();
      },
    };
  };
  const exportShots = useMemo(
    () => (shotFolders.length ? shotFolders.map((s, i) => ({ id: s.id, label: `${shotLabel(s, i)} ${s.name}`.trim(), disabled: Boolean(s.meta?.shot?.disabled) })) : undefined),
    [shotFolders],
  );

  /**
   * 合成腳本: every layer (and every distinct drawing of each animation folder) on its own as a PNG,
   * plus a script that rebuilds the comps in a compositing app. Pictures are drawn untransformed;
   * keyframed moves, opacity and blend go to the comp layers.
   */
  const exportComposite = async (req: CompositeExportRequest) => {
    const lm = layerManagerRef.current;
    if (!lm || !canvas) throw new Error('Canvas is not ready');
    const [{ planCompositeExport, soloClipRoots }, { buildCompositeScript }, { default: JSZip }, { ExportEngine }] = await Promise.all([
      import('../engine/compositeExport/plan'), import('../engine/compositeExport/script'), import('jszip'), import('../engine/ExportEngine'),
    ]);
    const all = withFolderBorders(hideReferenceOnly3D(layersRef.current)) as LayerModel[];
    const plan = planCompositeExport(all, canvas, {
      scope: req.scope, currentShotId: loadCurrentShot(canvas.id), fullSequence: req.fullSequence,
      flattenFolders: req.flattenFolders, clipMode: req.clipMode,
    });
    const byId = new Map(all.map((l) => [l.id, l]));
    const kids = new Map<string, LayerModel[]>();
    for (const l of all) if (l.parentId) { const list = kids.get(l.parentId) ?? []; list.push(l); kids.set(l.parentId, list); }
    type Unit = (typeof plan.renders)[number]['unit'];
    const plainOf = (l: LayerModel): LayerModel => (l.meta?.keyframes ? { ...l, meta: { ...l.meta, keyframes: undefined } } : l);
    const renderUnit = async (unit: Unit): Promise<HTMLCanvasElement> => {
      // The unit and everything inside it as it is; the folders around it shown, plain; the rest hidden
      const inside = new Set<string>();
      const walk = (id: string) => { inside.add(id); for (const c of kids.get(id) ?? []) walk(c.id); };
      unit.show.forEach(walk);
      const around = new Set<string>();
      for (const id of unit.show) for (let p = byId.get(id)?.parentId; p; p = byId.get(p)?.parentId ?? null) around.add(p);
      const roots = new Set(unit.show);
      const neutral = new Set(unit.neutral);
      const keep = new Set(unit.keep ?? []);
      const solo = soloClipRoots(all, unit.show);
      const renderLayers = solo.size ? all.map((l) => (solo.has(l.id) ? { ...l, clipToBelow: false } : l)) : all;
      const plainShown = (l: LayerModel): LayerModel => ({ ...plainOf(l), isVisible: true, opacity: 1, blendMode: 'normal' });
      if (unit.frame !== undefined) {
        // As the canvas shows it at that frame; folders whose opacity, blend and keys belong to the comp layer are plain
        const prepared = renderLayers.map((l) => ((around.has(l.id) && !keep.has(l.id)) || neutral.has(l.id) ? plainShown(l) : l));
        const shown = displayLayersFor(prepared, { personal: false, time: unit.frame, shot: unit.shot ?? undefined }).map((l) => {
          if (inside.has(l.id) || around.has(l.id)) return l;
          if (l.layerType === 'mask' && l.parentId && around.has(l.parentId)) return l;
          return { ...l, isVisible: false };
        });
        await showExactly(shown as LayerModel[]);
        return lm.renderCompositeCanvas({ transparent: !unit.paper });
      }
      const isolated = renderLayers.map((l) => {
        const plain = plainOf(l);
        if (around.has(l.id)) return plainShown(l);
        if (roots.has(l.id)) return neutral.has(l.id) ? plainShown(l) : { ...plain, isVisible: true };
        if (inside.has(l.id)) return plain;
        // A mask on a folder around the unit still cuts it
        if (l.layerType === 'mask' && l.parentId && around.has(l.parentId)) return plain;
        return { ...l, isVisible: false };
      });
      lm.syncLayers(isolated as LayerModel[]);
      return lm.renderCompositeCanvas({ transparent: true });
    };
    const toPng = (c: HTMLCanvasElement) => new Promise<Uint8Array>((resolve, reject) => c.toBlob((b) => {
      c.width = 0; c.height = 0;
      if (!b) { reject(new Error('PNG encode failed')); return; }
      void b.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, 'image/png'));
    const zip = new JSZip();
    const done = new Map<string, Uint8Array>();
    const total = plan.renders.length;
    try {
      for (let i = 0; i < total; i += 1) {
        if (req.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const job = plan.renders[i];
        let bytes = done.get(job.unit.key);
        if (!bytes) {
          bytes = await toPng(await renderUnit(job.unit));
          done.set(job.unit.key, bytes);
        }
        zip.file(job.path, bytes, { compression: 'STORE' });
        req.onProgress(i + 1, total);
        if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      lm.syncLayers(displayLayersFor(layersRef.current));
      requestRenderRef.current();
    }
    const lines: string[] = [];
    for (const job of plan.audio) {
      const asset = await getStoredAudioAsset(job.assetId).catch(() => null);
      if (asset?.blob) zip.file(job.path, asset.blob, { compression: 'STORE' });
      else lines.push(t.compositeExport.noteAudio.replace('{name}', job.path.split('/').pop() ?? job.path));
    }
    const tc = t.compositeExport;
    zip.file('build-comps.jsx', buildCompositeScript(plan.doc, {
      noProject: tc.noProject, missing: tc.missing, undo: tc.undo, precomps: tc.precomps, footage: tc.footage, done: tc.done, settingsWarn: tc.settingsWarn,
    }));
    for (const n of plan.notes) {
      if (n.kind === 'merged') {
        const why = { adjustment: tc.whyAdjustment, blend: tc.whyBlend, clip: tc.whyClip, folder: tc.whyFolder }[n.cause];
        lines.push(tc.noteMerged.replace('{name}', n.name).replace('{why}', why).replace('{count}', String(n.count)).replace('{into}', n.into));
      } else lines.push(tc.noteEmpty);
    }
    zip.file('README.txt', [tc.hint, '', ...(lines.length ? [`${tc.notesTitle}:`, ...lines.map((l) => `- ${l}`)] : [])].join('\r\n'));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const stem = sanitizeFileNameSegment(plan.doc.name) || 'lumina';
    await ExportEngine.saveExportBlob(blob, `${stem}_composite.zip`, { extension: 'zip', filterName: 'ZIP', title: tc.mode });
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
    const metaBefore: LayerMeta | null = cameraLayer.meta ?? null;
    const metaAfter: LayerMeta = { ...(cameraLayer.meta ?? {}), camera: norm };
    scopedUndoRef.current.push({
      opId: `op_cam_meta_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId: cameraLayer.id,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: t.animation.camera,
    });
    updateUndoRedoState();
    sendLayerProps?.(cameraLayer.id, { meta: metaAfter });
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
    if (videoObjectsRef.current?.changeSound(target, patch.meta)) return;
    const norm = normalizeAudioTrackMeta(patch.meta);
    const metaBefore: LayerMeta | null = target.meta ?? null;
    const metaAfter: LayerMeta = { ...(target.meta ?? {}), audio: norm };
    scopedUndoRef.current.push({
      opId: `op_audio_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: t.animation.audioTrack,
    });
    updateUndoRedoState();
    if (patch.name !== undefined) {
      onUpdateLayerProps?.(layerId, { name: patch.name, meta: metaAfter });
    } else {
      sendLayerProps?.(layerId, { meta: metaAfter });
    }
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
  const createSubtitleTrack = async (name: string, meta: SubtitleTrackMeta) => {
    if (isGuest || isCanvasViewer) return;
    const norm = normalizeSubtitleMeta(meta);
    await createLayerWithUndo(name || t.animation.subtitleTrack, 'normal', 'group', null, null, {
      meta: { subtitle: norm },
      select: false,
    });
  };
  const updateSubtitleTrack = (layerId: string, patch: { name?: string; meta: SubtitleTrackMeta }) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    const norm = normalizeSubtitleMeta(patch.meta);
    const metaBefore: LayerMeta | null = target.meta ?? null;
    const metaAfter: LayerMeta = { ...(target.meta ?? {}), subtitle: norm };
    scopedUndoRef.current.push({
      opId: `op_sub_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: t.animation.subtitleTrack,
    });
    updateUndoRedoState();
    if (patch.name !== undefined) {
      onUpdateLayerProps?.(layerId, { name: patch.name, meta: metaAfter });
    } else {
      sendLayerProps?.(layerId, { meta: metaAfter });
    }
  };
  const deleteSubtitleTrack = async (layerId: string) => {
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
  const canManageLayer = (l: LayerModel) => (isP2PRoomActive
    ? p2pRoom.role === 'host' || !ownedByOther(aclSubject(layersRef.current, l), p2pStarSession.getLocalUserId())
    : isOffline || (!isGuest && !isCanvasViewer && l.ownerId === user?.id));
  const [layerWorkflow, setLayerWorkflow] = useState<{ kind: 'convert' | 'rename'; ids: string[]; folderId?: string } | null>(null);
  const openBatchRename = (ids: string[]) => {
    const folder = ids.length === 1 ? entryLayer(ids[0]) : undefined;
    if (folder && isAnimationFolder(folder)) {
      setLayerWorkflow({ kind: 'rename', folderId: folder.id, ids: folderCelsOf(shotLayers, folder.id).map(c => c.id) });
    } else setLayerWorkflow({ kind: 'rename', ids });
  };
  const canManageLayerRef = useRef(canManageLayer);
  canManageLayerRef.current = canManageLayer;
  // Merging never takes in someone else's layer: in a P2P room the layer must also be claimed by this artist
  const canMergeLayer = (l: LayerModel) => canManageLayer(l) && (!p2pLayerAcl || l.ownerId === p2pLayerAcl.myUserId);
  const canMergeLayerRef = useRef(canMergeLayer);
  canMergeLayerRef.current = canMergeLayer;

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
      frame: Math.max(0, Math.round(animEngineRef.current?.getTime() ?? 0)),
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
      meta: { adjustment }, autoClip: true,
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

  const commitAdjustmentDialog = (sequence: number, adjustment: LayerAdjustment, addKey = false) => {
    if (autoActionBusyRef.current || adjustmentEditorRef.current?.sequence !== sequence) return;
    const layer = liveAdjustmentEditorLayer(sequence);
    if (!layer || !canManageLayer(layer) || !sendLayerProps) return closeAdjustmentDialog();
    const op = buildAdjustmentEditUndo(layer, adjustment, userRef.current?.id ?? user?.id ?? 'guest',
      t.layers.adjustment.undo, `op_adjustment_${crypto.randomUUID()}`, Date.now(),
      { frame: adjustmentEditorRef.current.frame, force: addKey });
    if (!op) return closeAdjustmentDialog();
    const recordingStep = autoActionRecorder.getSnapshot().steps.at(-1);
    if (recordingStep && adjustmentRecordingIdsRef.current.get(recordingStep) === layer.id) {
      recordAdjustmentCreation(layer.id, adjustment);
    }
    setAdjustmentPreview(layer.id, adjustment);
    scopedUndoRef.current.push(op);
    updateUndoRedoState();
    const saves = adjustmentSavesRef.current;
    const write = Promise.resolve().then(() => sendLayerProps(layer.id, { meta: op.metaAfter })).catch(() => {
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

  const updateLayerDepthWithUndo = (
    layerId: string,
    nextZRaw: number,
    options: { keepVisualSize: boolean; asKeyframe: boolean }
  ) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target) || !canvas) return;
    const nextZ = clampDepthZ(nextZRaw);
    const frame = workspaceRuntimeStore.getAnimFrame();
    const oldZ = resolveOwnLayerDepthZ(target, frame);
    const metaBefore: LayerMeta | null = target.meta ?? null;
    const focalLength = cameraLayerRef.current?.meta?.camera?.multiplane?.focalLength ?? 1000;
    const scaleMult = options.keepVisualSize ? computeDepthCompensationScale(oldZ, nextZ, focalLength, 1) : 1;
    let nextKeyframes = target.meta?.keyframes ? [...target.meta.keyframes] : undefined;
    if (options.asKeyframe || (nextKeyframes && nextKeyframes.some((k) => typeof k.z === 'number')) || (options.keepVisualSize && Math.abs(scaleMult - 1) > 1e-4)) {
      const kfs = nextKeyframes ?? [];
      const ev = evaluateTransformKeyframes(kfs, frame, canvas.width / 2, canvas.height / 2);
      const existing = kfs.find((k) => Math.round(k.frame) === Math.round(frame));
      const updatedKf: TransformKeyframe = {
        frame: Math.round(frame),
        x: ev.x,
        y: ev.y,
        scaleX: Math.round(ev.scaleX * scaleMult * 10000) / 10000,
        scaleY: Math.round(ev.scaleY * scaleMult * 10000) / 10000,
        rotation: ev.rotation,
        pivotX: ev.pivotX,
        pivotY: ev.pivotY,
        opacity: ev.opacity,
        z: nextZ,
        easing: existing?.easing ?? 'easeInOut',
        ...(existing?.bezier ? { bezier: existing.bezier } : {}),
        ...(existing?.focusDistance !== undefined ? { focusDistance: existing.focusDistance } : {}),
      };
      nextKeyframes = upsertTransformKeyframe(kfs, updatedKf);
    }
    const metaAfter: LayerMeta = {
      ...(target.meta ?? {}),
      depth: { ...(target.meta?.depth ?? {}), z: nextZ },
      ...(nextKeyframes ? { keyframes: nextKeyframes } : {}),
    };
    scopedUndoRef.current.push({
      opId: `op_depth_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: t.animation.multiplaneTitle,
    });
    updateUndoRedoState();
    sendLayerProps?.(layerId, { meta: metaAfter });
  };

  // A3.1-A3.3 helper: read a full canvas RGBA buffer for mesh/skin building & shape-change checks
  const readLayerFullRgba = async (layerId: string): Promise<Uint8ClampedArray | null> => {
    const lm = layerManagerRef.current;
    if (!lm || !canvas) return null;
    const cropped = await lm.readLayerCroppedPixelsAsync(layerId);
    const full = new Uint8ClampedArray(canvas.width * canvas.height * 4);
    if (!cropped) return full;
    const { data, width: cw, height: ch, left: ox, top: oy } = cropped;
    for (let y = 0; y < ch; y++) {
      const dy = oy + y;
      if (dy < 0 || dy >= canvas.height) continue;
      for (let x = 0; x < cw; x++) {
        const dx = ox + x;
        if (dx < 0 || dx >= canvas.width) continue;
        const si = (y * cw + x) * 4;
        const di = (dy * canvas.width + dx) * 4;
        full[di] = data[si];
        full[di + 1] = data[si + 1];
        full[di + 2] = data[si + 2];
        full[di + 3] = data[si + 3];
      }
    }
    return full;
  };

  const activeDeformMeta = activeLayer?.meta?.deformAnim;
  const deformPinLayerId = !forceOriginalEdit && deformWindowOpen && isAnimationTimelineOpen && !canvasFullscreen &&
    activeLayer && activeDeformMeta?.enabled && activeDeformMeta.mode === 'puppet' && canManageLayer(activeLayer)
    ? activeLayer.id : null;

  useLayoutEffect(() => {
    setDeformAddPinMode(false);
    setDeformSelectedPinId(null);
    return () => { deformPinSessionRef.current++; };
  }, [canvas?.id, deformPinLayerId]);

  const activeDeformPins = activeDeformMeta?.pins;
  useEffect(() => {
    setDeformSelectedPinId((id) => id && activeDeformPins?.some((pin) => pin.id === id) ? id : null);
  }, [activeDeformPins]);

  useEffect(() => {
    if (!deformAddPinMode) return;
    const exitPinPlacement = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setDeformAddPinMode(false);
    };
    window.addEventListener('keydown', exitPinPlacement, true);
    return () => window.removeEventListener('keydown', exitPinPlacement, true);
  }, [deformAddPinMode]);

  const commitLayerMetaUndo = (layerId: string, patch: Partial<LayerMeta>, desc: string, groupId?: string) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    const metaBefore: LayerMeta | null = target.meta ?? null;
    const metaAfter: LayerMeta = { ...(target.meta ?? {}), ...patch };
    scopedUndoRef.current.push({
      opId: `op_a3_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      userId: userRef.current?.id || user?.id || 'guest',
      layerId,
      opType: 'TRANSFORM',
      beforeTiles: [],
      afterTiles: [],
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc,
      ...(groupId ? { groupId } : {}),
    });
    updateUndoRedoState();
    return sendLayerProps?.(layerId, { meta: metaAfter });
  };

  const handleEnableOrRebuildDeform = async (
    layerId: string,
    mode: DeformAnimMode,
    opts: { gridCols?: number; gridRows?: number; preservePins?: boolean }
  ) => {
    if (!canvas) return;
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || !canManageLayer(target)) return;
    const rgba = await readLayerFullRgba(layerId);
    if (!rgba) return;
    const prev = target.meta?.deformAnim;
    const preservePins = Boolean(opts.preservePins && prev && prev.mode === mode && mode === 'puppet');
    const built = await buildAndStoreDeformAttachment({
      rgba,
      width: canvas.width,
      height: canvas.height,
      mode,
      gridCols: opts.gridCols ?? prev?.gridCols ?? 4,
      gridRows: opts.gridRows ?? prev?.gridRows ?? 4,
      pins: preservePins ? prev?.pins : undefined,
    });
    const nextMeta: DeformAnimMeta = {
      enabled: true,
      mode,
      meshHash: built.meshHash,
      gridCols: mode === 'mesh' ? (opts.gridCols ?? prev?.gridCols ?? 4) : undefined,
      gridRows: mode === 'mesh' ? (opts.gridRows ?? prev?.gridRows ?? 4) : undefined,
      bounds: built.bounds,
      contentSig: built.contentSig,
      pins: mode === 'puppet' ? built.pins : undefined,
      keyframes: preservePins && prev ? prev.keyframes : [],
    };
    commitLayerMetaUndo(layerId, { deformAnim: nextMeta }, t.deformAnim.title);
    setDeformShapeChangedIds((prevSet) => {
      if (!prevSet.has(layerId)) return prevSet;
      const next = new Set(prevSet);
      next.delete(layerId);
      return next;
    });
  };

  const queueDeformPinEdit = (
    layerId: string,
    edit: (pins: DeformPinRest[]) => DeformPinRest[] | null,
    updateSelection: (selected: string | null) => string | null,
  ) => {
    const session = deformPinSessionRef.current;
    const canvasId = canvas?.id;
    const pendingEdits = deformPinEditsRef.current;
    const pending = (pendingEdits.get(layerId) ?? Promise.resolve()).then(async () => {
      if (!sendLayerProps || canvasMetaRef.current?.id !== canvasId) return;
      const target = layersRef.current.find((layer) => layer.id === layerId);
      const meta = target?.meta?.deformAnim;
      if (!target || !meta?.enabled || meta.mode !== 'puppet' || !canManageLayerRef.current(target)) return;
      const nextPins = edit(meta.pins ?? []);
      if (!nextPins) return;
      const mesh = await loadDeformMesh(meta.meshHash);
      if (!mesh) return;
      const { meshHash } = await rebuildPuppetWeightsAndStore(mesh, nextPins, meta.bounds);

      const latestLayer = layersRef.current.find((layer) => layer.id === layerId);
      const latest = latestLayer?.meta?.deformAnim;
      if (canvasMetaRef.current?.id !== canvasId || !latestLayer || !canManageLayerRef.current(latestLayer) ||
        !latest?.enabled || latest.mode !== 'puppet' || latest.meshHash !== meta.meshHash) return;
      await commitLayerMetaUndo(layerId, { deformAnim: { ...latest, meshHash, pins: nextPins } }, t.deformAnim.title);

      // The next edit must read the saved pins, including in rooms that receive updates asynchronously.
      const applied = await waitForLayerState(() => {
        const saved = layersRef.current.find((layer) => layer.id === layerId)?.meta?.deformAnim;
        const savedPins = saved?.pins;
        return saved?.meshHash === meshHash && savedPins?.length === nextPins.length &&
          savedPins.every((pin, index) => pin.id === nextPins[index].id);
      });
      if (applied && session === deformPinSessionRef.current) setDeformSelectedPinId(updateSelection);
    }).catch((error: unknown) => {
      console.error('Deform pin edit failed:', error);
    }).finally(() => {
      if (pendingEdits.get(layerId) === pending) pendingEdits.delete(layerId);
    });
    pendingEdits.set(layerId, pending);
  };

  const handleAddDeformPin = (layerId: string, x: number, y: number) => {
    const id = `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    queueDeformPinEdit(layerId, (pins) => [...pins, { id, restX: x, restY: y, weight: 1 }], () => id);
  };

  const handleDeleteDeformPin = (layerId: string, pinId: string) => {
    queueDeformPinEdit(layerId, (pins) => {
      if (pins.length <= 1 || !pins.some((pin) => pin.id === pinId)) return null;
      return pins.filter((pin) => pin.id !== pinId);
    }, (selected) => selected === pinId ? null : selected);
  };

  const createBakedTrack = async (name: string, holdLast: boolean, source?: LayerModel) => {
    const folder = await createLayerWithUndo(name, 'normal', 'group', source?.id ?? null, source?.parentId ?? null, {
      meta: { animation: { fps: animFps, holdLast } }, select: false, asPlaced: Boolean(source),
    });
    if (!folder) return null;
    await waitForLayerModels([folder.id]);
    return layersRef.current.some((layer) => layer.id === folder.id) ? folder : null;
  };

  const writeBakedCel = async (folderId: string, aboveId: string, name: string, hold: number, picture: HTMLCanvasElement, desc: string) => {
    try {
      const lm = layerManagerRef.current;
      const te = tileEngineRef.current;
      if (!lm || !te || !onCreateLayer) return null;
      const cel = await onCreateLayer(name, 'normal', 'raster', aboveId, folderId, { meta: { cel: { hold } }, select: false });
      if (!cel || !(await waitForLayerItem(cel.id)) || layerManagerRef.current !== lm) return null;

      const coords = te.getDirtyTilesForBounds(0, 0, picture.width, picture.height);
      let stamped = false;
      const { beforeTiles, afterTiles } = await diffTilesAsync(lm, cel.id, coords, () => {
        stamped = lm.stampCanvasOnLayer(cel.id, picture, 0, 0);
      });
      if (!stamped || layerManagerRef.current !== lm || lm.isContextLost()) return null;
      recordLayerCreation(cel, afterTiles, { desc });
      commitTilePatch(cel.id, afterTiles, false, desc, false, beforeTiles);
      return cel;
    } finally {
      picture.width = 0;
      picture.height = 0;
    }
  };

  const handleBakeDeformToCels = async (layerId: string, startFrame: number, endFrame: number) => {
    if (!canvas || !onCreateLayer || !layerManagerRef.current || canvasBusyLock.isLocked()) return;
    const target = layersRef.current.find((l) => l.id === layerId);
    const meta = target?.meta?.deformAnim;
    if (!target || !meta?.enabled || !canManageLayer(target)) return;
    const busy = canvasBusyLock.acquire({ reason: 'export-critical', messageKey: 'celEdit', timeoutMs: 600_000 });
    setDeformBakeProgress({ current: 0, total: Math.max(1, endFrame - startFrame + 1) });
    try {
      const rgba = await readLayerFullRgba(layerId);
      if (!rgba) return;
      const frames = await bakeDeformFrames({
        sourceRgba: rgba,
        width: canvas.width,
        height: canvas.height,
        meta,
        startFrame,
        endFrame,
        onProgress: (current, total) => setDeformBakeProgress({ current, total }),
      });
      const desc = t.deformAnim.bakeToCels;
      await asOneStep(async () => {
        const folder = await createBakedTrack(`${target.name} ${t.deformAnim.bakedFolderSuffix}`, false, target);
        if (!folder) return;
        let prevId = folder.id;
        for (let i = 0; i < frames.length;) {
          const f = frames[i];
          let next = i + 1;
          while (frames[next]?.reusedFromFrame === f.frame) next++;
          const cel = await writeBakedCel(folder.id, prevId, String(f.frame + 1), next - i, rgbaToCanvas(f.rgba, f.width, f.height), desc);
          if (!cel) return;
          prevId = cel.id;
          i = next;
        }
        await commitLayerMetaUndo(layerId, { deformAnim: { ...meta, enabled: false } }, desc);
        await onUpdateLayerProps?.(layerId, { isVisible: false });
        setIsAnimationTimelineOpen(true);
      })();
    } finally {
      setDeformBakeProgress(null);
      busy.release();
    }
  };

  // Detect drastic silhouette changes on deformed layers after layer edits
  useEffect(() => {
    const deformedLayers = layers.filter((l) => l.meta?.deformAnim?.enabled && l.meta.deformAnim.contentSig);
    if (!canvas) return;
    if (!deformedLayers.length) {
      setDeformShapeChangedIds(prev => prev.size ? new Set() : prev);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const lm = layerManagerRef.current;
      if (!lm) return;
      const current = () => !cancelled && layerManagerRef.current === lm;
      void (async () => {
        const nextChanged = new Set<string>();
        for (const l of deformedLayers) {
          const sig = await probeDeformShape(lm, l.id, canvas.width, canvas.height, current);
          if (!current()) return;
          if (!sig) {
            if (deformShapeChangedIds.has(l.id)) nextChanged.add(l.id);
          } else if (detectDeformShapeChange(l.meta!.deformAnim!.contentSig, sig).changed) {
            nextChanged.add(l.id);
          }
        }
        setDeformShapeChangedIds(nextChanged);
      })().catch(error => {
        if (current()) console.warn('[deform] Could not inspect layer bounds', error);
      });
    }, 1200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas?.id, canvas?.width, canvas?.height, layers.length, activeLayer?.id, historyCanUndo, activeLayer?.updatedAt]);

  // A3.2 Skeleton Rig handlers
  const activeRigGroupLayer = useMemo(() => {
    if (activeLayer?.meta?.rig?.enabled) return activeLayer;
    if (activeLayer?.parentId) {
      const parent = layers.find((l) => l.id === activeLayer.parentId);
      if (parent?.meta?.rig?.enabled) return parent;
    }
    return layers.find((l) => l.meta?.rig?.enabled) ?? (activeLayer?.layerType === 'group' ? activeLayer : null);
  }, [activeLayer, layers]);

  const handleCreateRigGroup = async (template: 'humanoid' | 'quadruped' | 'empty') => {
    if (!onCreateLayer || !canvas) return;
    const bounds = { minX: canvas.width * 0.25, minY: canvas.height * 0.1, width: canvas.width * 0.5, height: canvas.height * 0.8 };
    const tpl = template === 'humanoid' ? createHumanoidRigTemplate(bounds) : template === 'quadruped' ? createQuadrupedRigTemplate(bounds) : { bones: [], ikChains: [] };
    const rig: SkeletonRigMeta = {
      enabled: true,
      template: template === 'empty' ? 'custom' : template,
      bones: tpl.bones,
      ikChains: tpl.ikChains,
      bindings: [],
      keyframes: [],
      showBones: true,
    };
    const created = await createLayerWithUndo(t.skeletonRig.title, 'normal', 'group', null, null, { meta: { rig }, select: true });
    if (created) {
      onSelectLayer?.(created.id);
      if (tpl.bones.length) setRigSelectedBoneId(tpl.bones[0].id);
    }
  };

  const handleBindLayerRigid = (rigGroupId: string, layerId: string, boneId: string) => {
    const grp = layersRef.current.find((l) => l.id === rigGroupId);
    const rig = grp?.meta?.rig;
    if (!grp || !rig) return;
    const rest = (rig.bindings ?? []).filter((b) => b.layerId !== layerId);
    commitLayerMetaUndo(rigGroupId, { rig: { ...rig, bindings: [...rest, { layerId, mode: 'rigid', boneId }] } }, t.skeletonRig.bindRigid);
  };

  const handleBindLayerSkinned = async (rigGroupId: string, layerId: string) => {
    if (!canvas) return;
    const grp = layersRef.current.find((l) => l.id === rigGroupId);
    const rig = grp?.meta?.rig;
    if (!grp || !rig || rig.bones.length === 0) return;
    const rgba = await readLayerFullRgba(layerId);
    if (!rgba) return;
    const { skinHash } = await buildAndStoreRigSkin({ rgba, width: canvas.width, height: canvas.height, bones: rig.bones });
    const rest = (rig.bindings ?? []).filter((b) => b.layerId !== layerId);
    commitLayerMetaUndo(rigGroupId, { rig: { ...rig, bindings: [...rest, { layerId, mode: 'skinned', skinHash }] } }, t.skeletonRig.bindSkinned);
  };

  const handleRecomputeRigWeights = async (rigGroupId: string, layerId: string) => {
    const grp = layersRef.current.find((l) => l.id === rigGroupId);
    const rig = grp?.meta?.rig;
    const bd = rig?.bindings.find((b) => b.layerId === layerId && b.mode === 'skinned');
    if (!grp || !rig || !bd?.skinHash) return;
    const cached = getCachedRigSkin(bd.skinHash);
    if (!cached) return;
    const { skinHash } = await recomputeAndStoreRigSkinWeights(cached, rig.bones);
    commitLayerMetaUndo(
      rigGroupId,
      { rig: { ...rig, bindings: rig.bindings.map((b) => (b.layerId === layerId ? { ...b, skinHash } : b)) } },
      t.skeletonRig.recomputeWeights
    );
  };

  const handleBakeRigToCels = async (rigGroupId: string, startFrame: number, endFrame: number) => {
    if (!canvas || !onCreateLayer || !layerManagerRef.current || canvasBusyLock.isLocked()) return;
    const grp = layersRef.current.find((l) => l.id === rigGroupId);
    const rig = grp?.meta?.rig;
    if (!grp || !rig?.enabled || !canManageLayer(grp)) return;
    const lm = layerManagerRef.current;
    const onlyIds = new Set<string>([rigGroupId]);
    const busy = canvasBusyLock.acquire({ reason: 'export-critical', messageKey: 'celEdit', timeoutMs: 600_000 });
    setRigBakeProgress({ current: 0, total: Math.max(1, endFrame - startFrame + 1) });
    try {
      const frames = await bakeRigFrames({
        startFrame,
        endFrame,
        renderFrame: async (frame) => {
          await showExactly(displayLayersFor(hideReferenceOnly3D(layersRef.current), { personal: false, time: frame, only: onlyIds }));
          return lm.renderCompositeCanvas({ transparent: true });
        },
        onProgress: (current, total) => setRigBakeProgress({ current, total }),
      });
      const desc = t.skeletonRig.bakeToCels;
      await asOneStep(async () => {
        const folder = await createBakedTrack(`${grp.name} ${t.skeletonRig.bakedFolderSuffix}`, false, grp);
        if (!folder) return;
        let prevId = folder.id;
        for (const f of frames) {
          const cel = await writeBakedCel(folder.id, prevId, String(f.frame + 1), 1, f.canvas, desc);
          if (!cel) return;
          prevId = cel.id;
        }
        await onUpdateLayerProps?.(rigGroupId, { isVisible: false });
        setIsAnimationTimelineOpen(true);
      })();
    } finally {
      lm.syncLayers(displayLayersFor(layersRef.current));
      requestRenderRef.current();
      setRigBakeProgress(null);
      busy.release();
    }
  };

  // A3.3 Motion Blur handler
  const handleUpdateMotionBlur = (layerId: string, next: MotionBlurMeta | null) => {
    commitLayerMetaUndo(layerId, { motionBlur: next }, t.motionBlur.title);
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
    sendLayerProps?.(layerId, { meta: metaAfter });
  };

  /** Timeline edits of an adjustment layer's keys (move, easing, delete); `adjustment` follows the current frame */
  const updateAdjustmentKeys = (layerId: string, keys: AdjustmentKey[]) => {
    const target = layersRef.current.find((l) => l.id === layerId);
    if (!target || target.layerType !== 'adjustment' || !canManageLayer(target) || !sendLayerProps) return;
    const op = buildAdjustmentKeysUndo(target, keys, workspaceRuntimeStore.getAnimFrame(), userRef.current?.id || user?.id || 'guest',
      t.layers.adjustment.keysUndo, `op_adjkeys_${crypto.randomUUID()}`, Date.now());
    if (!op) return;
    scopedUndoRef.current.push(op);
    updateUndoRedoState();
    sendLayerProps(layerId, { meta: op.metaAfter });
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
    if (isVideoLayer(top) || isVideoLayer(below)) {
      warn(t.layers.mergeBlockVideo);
      return false;
    }
    if (!canMergeLayer(top) || !canMergeLayer(below)) {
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
      const isFilterBlend = !['normal', 'multiply', 'screen', 'add', 'erase'].includes(mode);
      const render = (source: RenderTexture, target: RenderTexture, mask?: RenderTexture, clip?: RenderTexture) => {
        const holder = new Container();
        const sprite = new Sprite(source);
        sprite.alpha = Math.max(0, Math.min(1, top.opacity));
        sprite.blendMode = isFilterBlend ? 'normal' : mode;
        const filters: Filter[] = [];
        const helper = (texture: Texture) => {
          const s = new Sprite(texture);
          s.renderable = false;
          holder.addChild(s);
          return s;
        };
        if (mask && topMask?.isVisible) filters.push(new MaskFilter({ sprite: helper(mask), inverse: Boolean(topMask.meta?.maskInverted) }));
        if (clip && top.clipToBelow) filters.push(new MaskFilter({ sprite: helper(clip), channel: 'alpha' }));
        if ((filters.length || isFilterBlend) && mode !== 'normal') {
          filters.push(lm.createBlendFilter(mode, true));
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
        // The picture below is an ordinary layer from now on
        ...liveLayersRef.current?.fileObject.follow(below.id, null),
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
  const mergePlanFor = (ids: string[], folderCel = false) => planLayerMerge(layersRef.current, ids,
    canMergeLayer,
    (layer) => Boolean(layerManagerRef.current?.getLayerItem(layer.id) && (layer.layerType !== 'vector' || vectorEngineRef.current)), folderCel);

  /** Puts a whole style on several layers; the shared light of the canvas stays as it is */
  const applyLayerStyle = asOneStep(async (ids: readonly string[], effects: LayerEffectsMeta | null) => {
    const live = layersRef.current;
    const targets = live.filter((l) => ids.includes(l.id) && l.layerType !== 'mask' && l.layerType !== 'adjustment' && canManageLayer(l));
    if (!targets.length) {
      warn(t.layers.effects.styleNoTarget);
      return;
    }
    const light = sharedLightAngle(live);
    const styled = effects && normalizeLayerEffectsMeta((light !== null && withLightAngle(effects, light)) || effects);
    await Promise.all(targets.map((l) => updateLayerPropsFromPanel(l.id, { meta: { ...(l.meta ?? {}), effects: styled } })));
  });

  /** Turns the light every effect that follows it is drawn with */
  const saveLayerLight = asOneStep(async (lit: ReadonlyArray<readonly [LayerModel, LayerEffectsMeta]>) => {
    await Promise.all(lit.map(([l, effects]) => updateLayerPropsFromPanel(l.id, { meta: { ...(l.meta ?? {}), effects } })));
  });
  const turnLayerLight = (angle: number, commit: boolean) => {
    const lit = layersRef.current.flatMap((l) => {
      const next = l.meta?.effects && canManageLayer(l) ? withLightAngle(l.meta.effects, angle) : null;
      return next ? [[l, next] as const] : [];
    });
    layerManagerRef.current?.setLayerEffectsPreviews(lit.map(([l, effects]) => [l.id, commit ? null : effects] as const));
    if (commit) void saveLayerLight(lit.filter(([l, effects]) => JSON.stringify(l.meta?.effects) !== JSON.stringify(effects)));
  };

  const convertStudioCel = (id: string) => void celWorkflow.convertCel(id, ids => mergeLayersFromUser(ids, true), groupLayers);
  const mergeLayersFromUser = async (ids: string[], folderCel = false, fromMcp = false) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    return queueHistoryAction(async () => {
      if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
      const conversion = folderCel && ids.length === 1 ? planCelConversion(layersRef.current, ids[0]) : null;
      if (folderCel && (!conversion || entryLayer(ids[0])?.layerType !== 'group' ||
          conversion.refs.some(ref => ref.isLocked || !canManageLayer(ref)))) return warn(t.celWorkflow.denied);
      let plan = mergePlanFor(ids, Boolean(conversion));
      if (plan.kind === 'down') {
        // Drawing the layer straight into the one below would lose its filters, effects and tone, or put
        // it under the lower layer's filters: merge both as they look instead
        const top = plan.target;
        const below = getMergeBelow(top);
        if (below && top.isVisible && below.isVisible && below.layerType !== 'group' &&
          (needsFilterMaskBake(top) || needsFilterMaskBake(below) || hasActiveLayerEffects(top.meta?.effects) || top.screentoneEnabled)) {
          plan = mergePlanFor([top.id, below.id]);
        }
      }
      if (plan.kind === 'blocked') {
        if (plan.reason !== 'empty') warn(t.layers[layerMergeBlockerKeys[plan.reason]]);
        return;
      }
      if (plan.kind === 'down') {
        if (await mergeDown(plan.target.id)) autoActionRecorder.record({ kind: 'layer.merge_down' });
        return;
      }
      const lm = layerManagerRef.current;
      const te = tileEngineRef.current;
      if (!lm || !te || !onCreateLayer || !onDeleteLayer || isCanvasViewer || (isGuest && !(conversion && isP2PRoomActive)) || isTransformActive) return;
      if (animEngineRef.current?.getIsPlaying() || lm.isPlaybackProxyShown()) return warn(t.layers.mergeBlockAppearance);
      const original = layersRef.current;
      const parent = original.find(({ id }) => id === plan.parentId);
      if (parent && (isOffline && !isP2PRoomActive ? parent.isLocked : !folderAccess.canAdd(parent))) {
        return warn(t.layers[parent.isLocked ? 'layerLocked' : 'mergeBlockOtherOwner']);
      }
      if (original.some((layer) => plan.removedIds.has(layer.id) && (
          (layer.id in localVisibilityRef.current && localVisibilityRef.current[layer.id] !== layer.isVisible) ||
          (!isOffline && colorPreviewRef.current.localLayerColors[layer.id] != null)))) {
        return warn(t.layers.mergeBlockAppearance);
      }
      const sameWorkspace = () => original === layersRef.current && layerManagerRef.current === lm &&
        !lm.isContextLost() && !canvasBusyLock.isLocked();
      // Text/vector display pixels are rasterized in the same render pass as the other sources.
      // The LAYER_DELETE snapshots keep the editable originals, including vector strokes and masks.
      const singleGroupBlend = plan.sources.length === 0 && plan.target.layerType === 'group' &&
        plan.target.blendMode !== 'normal' && plan.target.blendMode !== 'pass_through'
        ? plan.target.blendMode
        : 'normal';
      const captureMerge = async () => {
        if (!sameWorkspace()) return;
        const revision = lm.getVisibleCompositeVersion();
        const versions = new Map([...plan.removedIds].map(id => [id, lm.getLayerItem(id)?.version]));
        const stillCurrent = () => sameWorkspace() && lm.getVisibleCompositeVersion() === revision &&
          [...versions].every(([id, version]) => lm.getLayerItem(id)?.version === version);
        const tiles = await lm.readLayerMergeTiles(plan, te.getAllTileCoords(), singleGroupBlend !== 'normal');
        if (!stillCurrent()) return { changed: true } as const;
        if (!tiles) return;
        const snapshots: RemovedLayer[] = [];
        for (const root of [...plan.sources, plan.target]) snapshots.push(await snapshotLayerTree(root));
        if (!stillCurrent()) return { changed: true } as const;
        return { changed: false, tiles, snapshots, versions } as const;
      };
      let captured = await captureMerge();
      // A preceding MCP timeline edit may still be refreshing the displayed frame.
      if (fromMcp && captured?.changed && sameWorkspace()) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        captured = await captureMerge();
      }
      if (!captured || captured.changed) return warn(t.layers.mergeBlockAppearance);
      const { tiles, snapshots, versions } = captured;

      const label = plan.sources.length ? t.layers.mergeSelected.replace('{count}', String(plan.sources.length + 1)) : t.layers.mergeGroup;
      const history = scopedUndoRef.current;
      const groupId = history.getActiveGroup() ?? `op_merge_selection_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const created = await onCreateLayer(plan.target.name, singleGroupBlend, 'raster', plan.anchorId, plan.parentId,
        { select: false, ...(conversion?.cel ? { meta: { cel: conversion.cel } } : {}) });
      if (!created) return warn(t.layers.mergeFailed);
      let complete = false;
      history.beginGroup(groupId);
      try {
        recordLayerCreation(created, tiles, { desc: label, mergeSelection: true });
        if (!await waitForLayerItem(created.id) || layerManagerRef.current !== lm) return;
        if ([...versions].some(([id, version]) => lm.getLayerItem(id)?.version !== version) ||
            layersRef.current.some((layer) => plan.removedIds.has(layer.id) &&
              (!canMergeLayerRef.current(layer) || (layer.layerType !== 'mask' && layer.isLocked)))) return;
        if (conversion) {
          const latest = planCelConversion(layersRef.current, ids[0]);
          if (!latest || !onUpdateLayerProps || latest.refs.some(ref => ref.isLocked || !canManageLayer(ref))) return;
          for (const ref of latest.remap(created.id)) await onUpdateLayerProps(ref.id, { meta: ref.meta });
        }
        for (const snapshot of snapshots) {
          const id = snapshot.model.id;
          if (!await deleteLayerInHistory(id, snapshot)) return;
          if (!await waitForLayerState(() => !layersRef.current.some((layer) => layer.id === id))) return;
        }
        if (layerManagerRef.current !== lm || lm.isContextLost()) return;
        if (tiles.length) {
          lm.applyTiles(created.id, tiles);
          commitTilePatch(created.id, tiles, false, label);
        }
        setSelectedLayerIds(new Set());
        onSelectLayer?.(created.id);
        requestRenderRef.current();
        complete = true;
        return created;
      } finally {
        history.endGroup();
        if (!complete && !fromMcp && layerManagerRef.current === lm) {
          await undoNow(groupId);
          history.discardRedoGroup(groupId);
          warn(t.layers.mergeFailed);
        }
      }
    }).catch(() => warn(t.layers.mergeFailed));
  };
  /** 群組: a new group (inside the layers' common group, so groups nest) holding these layers */
  const groupLayers = asOneStep(async (ids: string[], opts?: { name?: string; meta?: LayerMeta }): Promise<LayerModel | null> => {
    const current = tidyLayerModels(layersRef.current).layers;
    const ls = filterTopLevelSelectedLayers(current, ids);
    if (!ls.length || !onCreateLayer) return null;
    const blocked = ls.filter((l) => !canManageLayer(l));
    if (blocked.length) { warn(`不能群組別人的圖層：${blocked.map((b) => b.name).join('、')}`); return null; }
    const parents = new Set(ls.map((l) => l.parentId ?? null));
    const parent = parents.size === 1 ? [...parents][0] : null;
    const top = ls[ls.length - 1];
    const anchor = findTopAnchorForParent(current, top, parent);
    // Ctrl+Z ungroups (the group goes, the layers stay)
    const group = await createLayerWithUndo(opts?.name ?? nextGroupName(current, t.layers.defaultGroupName), 'normal', 'group', anchor.id, parent,
      { select: false, ...(opts?.meta ? { meta: opts.meta } : {}) });
    if (!group) return null;
    const selectedRootIds = new Set(ls.map((l) => l.id));
    const ascendingIds = computeGroupedAscendingNonMaskIds(current, group, anchor.id, parent, selectedRootIds);
    const preLoopWithGroup = [...current, { ...group, parentId: parent, sortOrder: anchor.sortOrder + 5 }];
    for (const l of orderLayersForReparenting(preLoopWithGroup, ls, group.id)) {
      await Promise.resolve(onUpdateLayerProps?.(l.id, { parentId: group.id }));
    }
    await Promise.resolve(onReorderLayer?.(group.id, 0, ascendingIds));
    onSelectLayer?.(group.id);
    return group;
  });

  // ---------- 多鏡頭專案: shot strip actions ----------
  const canEditShots = !isCanvasViewer && !isGuest;
  const shotName = (n: number) => t.shots.defaultName.replace('{n}', String(n));
  const duplicateShotRef = useRef<(id: string) => Promise<void>>(async () => {});
  const audioSyncKey = useMemo(
    () =>
      audioLayers
        .map((l) => {
          const a = l.meta?.audio;
          if (!a) return '';
          return `${l.id}:${l.isVisible ? 1 : 0}:${l.parentId ?? ''}:${a.localAssetId}:${a.startFrame}:${a.endFrame ?? ''}:${a.trimStartSec ?? 0}:${a.volume}:${a.muted ? 1 : 0}:${a.speed ?? 1}`;
        })
        .join('|'),
    [audioLayers],
  );
  useEffect(() => {
    const engine = animEngineRef.current;
    const player = audioPlayerRef.current;
    if (!engine || !player || !engine.getIsPlaying()) return;
    if (engine.getPlaybackSpeed() !== 1 || !engine.getDropFrames()) {
      player.stopPlayback();
      return;
    }
    const items = audioLayersRef.current
      .filter((l) => isAudioLayerActiveInCurrentViewRef.current(l))
      .map((l) => ({ layerId: l.id, meta: normalizeAudioTrackMeta(l.meta!.audio) }));
    if (items.length === 0) {
      player.stopPlayback();
      return;
    }
    if (player.syncTrackGains(items)) return;
    const cfg = engine.isPlayingFilm()
      ? { rangeStart: 0, rangeEnd: Math.max(0, engine.getLength() - 1), loop: false }
      : (() => {
          const r = engine.getRange();
          return {
            rangeStart: r?.start ?? 0,
            rangeEnd: r?.end ?? Math.max(0, engine.getLength() - 1),
            loop: engine.getLoop(),
          };
        })();
    void player.startPlayback(items, engine.getTime(), engine.getFps(), cfg.rangeEnd, cfg);
  }, [audioSyncKey, currentShotId]);

  const switchShot = (shotId: string) => {
    if (!canvas) return;
    currentShotIdRef.current = shotId;
    saveCurrentShot(canvas.id, shotId);
    onSelectLayer?.(topLayerOfShot(shotId));
    if (shotFolders.some((s) => s.id === shotId)) animEngineRef.current?.goTo(0);
  };
  const convertToShots = async () => {
    if (!canvas || !canEditShots || autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    if (soloFolders.length) { warn(t.pages.shotsNotHere, 4000); return; }
    const top = layersRef.current.filter((l) => !l.parentId && l.layerType !== 'mask' && !shotFoldersOf([l]).length).map((l) => l.id);
    const shot = top.length
      ? await trackAutoActionEdit(groupLayers(top, { name: shotName(1), meta: { shot: {} } }))
      : await trackAutoActionEdit(createLayerWithUndo(shotName(1), 'normal', 'group', undefined, null, { meta: { shot: {} }, select: false }));
    if (shot) switchShot(shot.id);
  };
  const addShot = async () => {
    if (!canvas || !canEditShots || autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    const all = layersRef.current;
    const shots = shotFoldersOf(all);
    const last = shots[shots.length - 1];
    // Below everything the last shot holds, so it lands at the end of the strip
    const bottom = last ? layersInShot(all, last.id).filter((l) => shotOfLayer(all, l.id) === last.id).sort((a, b) => a.sortOrder - b.sortOrder)[0] : null;
    const created = await trackAutoActionEdit(createLayerWithUndo(shotName(shots.length + 1), 'normal', 'group', undefined, null,
      { meta: { shot: {} }, select: false, ...(bottom ? { belowLayerId: bottom.id } : {}) }));
    if (created) switchShot(created.id);
  };
  const moveShot = async (shotId: string, dir: -1 | 1) => {
    const all = tidyLayerModels(layersRef.current).layers.filter((l) => l.layerType !== 'mask');
    const shots = shotFoldersOf(all);
    const at = shots.findIndex((s) => s.id === shotId);
    if (at < 0) return;
    await reorderShot(shotId, at + dir);
  };
  const reorderShot = async (shotId: string, toIndex: number) => {
    if (!canEditShots || canvasBusyLock.isLocked()) return;
    const all = tidyLayerModels(layersRef.current).layers.filter((l) => l.layerType !== 'mask');
    const shots = soloFoldersOf(all);
    const fromIndex = shots.findIndex((s) => s.id === shotId);
    const clampedTo = Math.max(0, Math.min(shots.length - 1, toIndex));
    if (fromIndex < 0 || clampedTo === fromIndex) return;
    const target = shots[clampedTo];
    const descending = [...all].sort((a, b) => b.sortOrder - a.sortOrder);
    const block = descending.filter((l) => shotOfLayer(all, l.id) === shotId);
    const rest = descending.filter((l) => shotOfLayer(all, l.id) !== shotId);
    const targetBlock = rest.filter((l) => shotOfLayer(all, l.id) === target.id);
    if (!targetBlock.length) return;
    // Earlier in the strip = higher in the layer list
    const insertAt = clampedTo < fromIndex ? rest.indexOf(targetBlock[0]) : rest.indexOf(targetBlock[targetBlock.length - 1]) + 1;
    rest.splice(insertAt, 0, ...block);
    await Promise.resolve(onReorderLayer?.(shotId, 0, [...rest].reverse().map((l) => l.id)));
  };
  const updateShotMeta = (shotId: string, patch: ShotMeta) => {
    const shot = layersRef.current.find((l) => l.id === shotId);
    if (!shot || !canEditShots) return;
    updateLayerPropsFromPanel(shotId, { meta: { ...(shot.meta ?? {}), shot: patch } });
  };
  // 全片播放: every shot not marked skip, one after another; the strip follows the shot on screen
  const [filmPlaying, setFilmPlaying] = useState(false);
  useEffect(() => {
    const engine = animationEngine;
    if (!engine) return;
    return engine.onPlaybackStateChange(() => setFilmPlaying(engine.isPlayingFilm()));
  }, [animationEngine]);
  const playFilm = () => {
    const engine = animEngineRef.current;
    if (!engine) return;
    if (engine.isPlayingFilm()) {
      engine.pause();
      return;
    }
    const playable = () => shotFoldersOf(layersRef.current).filter((s) => !s.meta?.shot?.disabled);
    const first = playable()[0];
    if (!first) return;
    engine.pause();
    switchShot(first.id);
    engine.playFilm(() => {
      const order = playable();
      const at = order.findIndex((s) => s.id === currentShotIdRef.current);
      const next = order[at + 1];
      if (!next) return false;
      switchShot(next.id);
      return true;
    });
  };
  const shotThumbSource = useMemo<ShotThumbSource | null>(() => (canvas && soloFolders.length ? {
    getLayers: () => layersRef.current,
    getLayerThumb: (id) => layerManagerRef.current?.getLayerThumbnail(id, 64) ?? null,
    subscribe: (cb) => {
      thumbListenersRef.current.add(cb);
      return () => { thumbListenersRef.current.delete(cb); };
    },
    width: canvas.width,
    height: canvas.height,
    bgColor: canvas.bgColor || '#FFFFFF',
  } : null), [canvas, soloFolders.length, layers]);
  // Tool windows open beside the drawing where there is room for that
  useEffect(() => setPaperOnScreen(() => {
    const vp = viewportRef.current, view = containerRef.current?.getBoundingClientRect(), size = canvasNowRef.current;
    if (!vp || !view || !size) return null;
    const corners = [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]].map(([x, y]) => vp.canvasToScreen(x, y));
    const left = Math.min(...corners.map((c) => c.x)), top = Math.min(...corners.map((c) => c.y));
    return { x: view.x + left, y: view.y + top, w: Math.max(...corners.map((c) => c.x)) - left, h: Math.max(...corners.map((c) => c.y)) - top };
  }), []);
  // 分鏡表: the pictures of the cuts that have none of their own
  const storyboardPictureSource = useMemo<StoryboardPictureSource | null>(() => (canvas && storyboardOpen && isEngineReady ? {
    getLayers: () => hideReferenceOnly3D(layersRef.current),
    getLayerThumb: (id) => layerManagerRef.current?.getLayerThumbnail(id, 64) ?? null,
    subscribe: (cb) => {
      thumbListenersRef.current.add(cb);
      return () => { thumbListenersRef.current.delete(cb); };
    },
    render: async ({ time, shot }) => {
      const lm = layerManagerRef.current;
      if (!lm) return null;
      // In one go: the screen never shows the other frame
      await showExactly(displayLayersFor(hideReferenceOnly3D(layersRef.current), { personal: false, time, only: null, shot }));
      try {
        return lm.getCanvasThumbnail(STORYBOARD_PICTURE_SIDE, { mimeType: 'image/webp', quality: 0.9, coldTiles: true });
      } finally {
        lm.syncLayers(displayLayersFor(layersRef.current));
        requestRenderRef.current();
      }
    },
    busy: () => Boolean(strokePipelineRef.current?.getIsDrawing() || animEngineRef.current?.getIsPlaying()
      || animEngineRef.current?.isFlipping() || canvasBusyLock.isLocked() || autoActionBusyRef.current),
    width: canvas.width,
    height: canvas.height,
    bgColor: canvas.bgColor || '#FFFFFF',
    // eslint-disable-next-line react-hooks/exhaustive-deps
  } : null), [canvas, storyboardOpen, isEngineReady, layers]);
  const shotFrames = useMemo(() => {
    const out = new Map<string, number>();
    for (const folder of layers) {
      if (!isAnimationFolder(folder)) continue;
      const shot = shotOfLayer(layers, folder.id);
      if (!shot) continue;
      const set = Number(folder.meta?.animation?.length) || 0;
      const len = set > 0 ? set : trackLength(celEntriesOf(layers, folder.id));
      out.set(shot, Math.max(out.get(shot) ?? 0, len));
    }
    return out;
  }, [layers]);

  // 多格一起修改: what the bar on the canvas says
  const pickedCels = celScope.store.picked;
  const celScopeNow = useMemo(() => (pickedCels && isAnimationTimelineOpen ? celScope.inspect(activeLayer?.id) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pickedCels, isAnimationTimelineOpen, layers, activeLayer?.id]);
  const celScopeShown = Boolean(pickedCels && isAnimationTimelineOpen && !canvasFullscreen && !cameraPreviewActive && activeLayer
    && celOfLayer(layers, activeLayer.id)?.folderId === pickedCels.folderId);
  /** 分開處理: repeats of a drawing become drawings of their own, in the same places */
  const splitCelRepeats = asOneStep(async (entryIds: string[]) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    const made = new Map<string, string>();
    const active = activeLayerRef.current?.id;
    for (const entryId of entryIds) {
      const entry = layersRef.current.find((l) => l.id === entryId);
      const source = entry?.meta?.cel?.ref;
      if (!entry || !source || !entry.parentId || !canManageLayer(entry)) continue;
      const clip = await snapshotCopiedLayers([source]);
      if (!clip) continue;
      const { ref: _ref, ...cel } = entry.meta!.cel!;
      clip.items = clip.items.map((copied) => ({ ...copied, model: { ...copied.model, meta: { ...copied.model.meta, cel } } }));
      const created = await pasteCopiedLayers(clip, undefined, { above: entryId, parentId: entry.parentId });
      if (!created) continue;
      await waitForLayerModels([created]);
      // Before the repeat goes: the timeline drops entries that no longer exist from the pick
      celScopeStore.replace(new Map([[entryId, created]]));
      if (await deleteLayerWithUndo(entryId)) made.set(entryId, created);
    }
    if (!made.size) return;
    if (active) onSelectLayer?.(active);
    warn(t.celScope.splitDone.replace('{count}', String(made.size)), 2500);
  });

  const {
    snapshotCopiedLayers,
    keepLayerClipboard, hasLayerClipboard, hasPersistedClipboard, toggleKeepLayerClipboard,
    copyLayers, pasteCopiedLayers, pasteLayers, duplicateLayersFromUser,
    handleTouchCut, handleTouchCopy, handleTouchCopyAll, handleTouchDuplicate, handleTouchPaste,
  } = useLayerClipboard({
    canvas, layersRef, activeLayerRef, layerManagerRef, tileEngineRef, scopedUndoRef, userRef, user,
    autoActionBusyRef, selectionEngineRef, selection, t, isGuest: isGuest && !isP2PRoomActive, isCanvasViewer, warn,
    onCreateLayer, onUpdateLayerProps, onReorderLayer, onSelectLayer, snapshotLayerContent,
    recordLayerCreation, applyLayerProps, waitForLayerItem, applyVectorPayload, commitOp,
    commitTilePatch, updateUndoRedoState, trackAutoActionEdit, rejectAdjustmentPixels, pasteClipboard,
    // Touch cut reads the clear handler after the workspace has rendered.
    get clearActiveLayerWithUndo() {
      return () => {
        if (activeLayer && activeLayerRef.current?.id === activeLayer.id && !selectionEngineRef.current?.hasSelection()) {
          clearActiveLayerWithUndo({ targetLayerId: activeLayer.id });
        }
      };
    },
  });

  /** Ctrl+drag on a free-transform corner hands the box over to 遠近歪斜 */
  const [perspectiveHandoff, setPerspectiveHandoff] = useState<{ affine: { a: number; b: number; c: number; d: number; e: number; f: number }; corner: number; clientX: number; clientY: number; at: number } | null>(null);

  // ---------- 依顏色拆分圖層 ----------
  const [splitColorLayerId, setSplitColorLayerId] = useState<string | null>(null);
  const splitByColor = useSplitLayerByColor({
    layersRef, layerManagerRef, scopedUndoRef, userRef, t, warn,
    onCreateLayer, onUpdateLayerProps, onReorderLayer, onSelectLayer,
    snapshotLayerTiles: async (l) => (await snapshotLayerContent(l)).tiles,
    waitForLayerItem, commitTilePatch, updateUndoRedoState, trackAutoActionEdit, asOneStep,
  });
  const foilLayer = useFoilLayer({
    layersRef, activeLayerRef, layerManagerRef, scopedUndoRef, userRef, t, warn, onCreateLayer, onSelectLayer, canManageLayer, isMine: madeByMe,
    selectionMask: () => {
      const engine = selectionEngineRef.current;
      const mask = engine?.getMaskData();
      return mask?.sparse ? { ...mask, data: engine!.getMaskArray()! } : mask ?? null;
    },
    updateLayerProps: updateLayerPropsFromPanel, waitForLayerItem, commitTilePatch, updateUndoRedoState, asOneStep, trackAutoActionEdit,
  });
  const m4Tools = useM4ToolsBridge({
    canvasId: canvas?.id ?? 'default',
    canvasWidth: canvas?.width ?? 1024,
    canvasHeight: canvas?.height ?? 1024,
    layersRef,
    activeLayerRef,
    layerManagerRef,
    scopedUndoRef,
    userRef,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    snapshotLayerTiles: async (l) => (await snapshotLayerContent(l)).tiles,
    readLayerItems: () => readLayerItems({ canvas: canvas ?? { width: 1024, height: 1024 }, layers: layersRef.current, displayLayersFor, animEngineRef, layerManagerRef, vectorEngineRef }),
    editBlockedReason: (l) => (canEditPixels(l) ? liveLayersRef.current?.paintBlockMessage(l) ?? null : t.toolsM6.layerLocked),
    waitForLayerItem,
    commitTilePatch,
    updateUndoRedoState,
    onCreateLayer,
    onSelectLayer,
    onUpdateLayerProps,
    sendLayerProps,
  });
  const freqSep = useFrequencySeparation({
    canvasWidth: canvas?.width ?? 1024,
    canvasHeight: canvas?.height ?? 1024,
    layersRef,
    activeLayerRef,
    layerManagerRef,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    snapshotLayerTiles: async (l) => (await snapshotLayerContent(l)).tiles,
    waitForLayerItem,
    commitTilePatch,
    updateUndoRedoState,
    asOneStep,
    onCreateLayer,
    onUpdateLayerProps,
  });

  // Order 22: Sample clean canvas or active reference image pixels for palette role extraction
  useEffect(() => {
    const decodeToRgba = async (src: string | Blob): Promise<Uint8ClampedArray | null> => {
      try {
        const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
        const bitmap = await createImageBitmap(blob);
        try {
          const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
          const w = Math.max(1, Math.round(bitmap.width * scale));
          const h = Math.max(1, Math.round(bitmap.height * scale));
          const off = document.createElement('canvas');
          off.width = w;
          off.height = h;
          const ctx = off.getContext('2d', { willReadFrequently: true });
          if (!ctx) return null;
          ctx.drawImage(bitmap, 0, 0, w, h);
          return ctx.getImageData(0, 0, w, h).data;
        } finally {
          bitmap.close();
        }
      } catch {
        return null;
      }
    };
    const onSampleCanvas = (ev: Event) => {
      const resolve = (ev as CustomEvent<{ resolve: (px: Uint8ClampedArray | null) => void }>).detail?.resolve;
      if (!resolve) return;
      const thumb = layerManagerRef.current?.getCanvasThumbnail(256, { mimeType: 'image/png' });
      if (!thumb) { resolve(null); return; }
      void decodeToRgba(thumb).then(resolve);
    };
    const onSampleRef = (ev: Event) => {
      const resolve = (ev as CustomEvent<{ resolve: (px: Uint8ClampedArray | null) => void }>).detail?.resolve;
      if (!resolve) return;
      const sv = getSubViewState();
      const item = sv.items[sv.activeIndex] ?? sv.items[0];
      if (!item) { resolve(null); return; }
      void getSubViewItemBlob(item.id)
        .then((blob) => (blob ? decodeToRgba(blob) : item.objectUrl ? decodeToRgba(item.objectUrl) : null))
        .then(resolve);
    };
    window.addEventListener('lumina:sample-canvas-pixels', onSampleCanvas);
    window.addEventListener('lumina:sample-reference-pixels', onSampleRef);
    return () => {
      window.removeEventListener('lumina:sample-canvas-pixels', onSampleCanvas);
      window.removeEventListener('lumina:sample-reference-pixels', onSampleRef);
    };
  }, []);
  const snapshots = useCanvasSnapshots({
    ...layoutDeps,
    canvasId: canvas?.id ?? 'default',
    canvasWidth: canvas?.width ?? 1024,
    canvasHeight: canvas?.height ?? 1024,
    layerManagerRef,
    scopedUndoRef,
    userId: () => userRef.current?.id || user?.id || 'guest',
    snapshotLayerContent,
    blockedReason: (layer) => {
      const owner = (layer.layerType === 'mask' && layersRef.current.find((l) => l.id === layer.parentId)) || layer;
      if (layer.isLocked || owner.isLocked) return 'locked';
      return canMergeLayer(owner) ? null : 'permission';
    },
    flushEdits: async () => { await projectAccessLocalRef.current?.flushEdits(); },
    queueHistoryAction,
    undoGroup: (groupId) => undoNow(groupId),
    recreateLayer,
    deleteLayerInHistory,
    applyLayerProps,
    commitTilePatch,
    applyVectorPayload,
    commitOp,
    updateUndoRedoState,
    onCanvasDirty,
  });
  const liveLayers = useLiveLayers({
    canvasId: canvas?.id ?? null,
    canvasWidth: canvas?.width ?? 0,
    canvasHeight: canvas?.height ?? 0,
    dpi: canvas?.dpi,
    layers,
    layersRef,
    layerManagerRef,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    scopedUndoRef,
    userId: () => userRef.current?.id || user?.id || 'guest',
    t,
    warn,
    isEngineReady,
    isLoaded: () => isEngineReady && !isReplayingRef.current && lastReplayedCanvasIdRef.current === canvas?.id,
    isRoom: !isOffline || isP2PRoomActive,
    readOnly: isGuest || isCanvasViewer,
    canEditPixels,
    canManageLayer,
    isTransforming: (id) => transformLayerIdRef.current === id,
    onCreateLayer: onCreateLayer ? (...args) => onCreateLayer(...args) : undefined,
    asOneStep,
    // It records its own steps, and bakes in the background
    onUpdateLayerProps: sendLayerProps,
    onSelectLayer,
    deleteLayer: (id) => deleteLayerWithUndo(id),
    addMaskFromSelection: async (id) => {
      await addLayerMask(id);
      return layersRef.current.some((l) => l.layerType === 'mask' && l.parentId === id);
    },
    hasSelection: () => Boolean(selectionEngineRef.current?.hasSelection()),
    commitTilePatch: (id, tiles, isUndo, desc) => commitTilePatch(id, tiles, isUndo, desc),
    waitForLayerItem,
    requestRender: () => requestRenderRef.current(),
    updateUndoRedoState,
    onVideoPicture: () => {
      if (videoPictureRef.current) videoPictureRef.current();
      else layerManagerRef.current?.syncLayers(displayLayersFor(layersRef.current));
      requestRenderRef.current();
    },
    videoToCels: async (layer) => await videoObjectsRef.current?.toCels(layer) ?? false,
    videoMenu: (layer, blocked) => videoObjectsRef.current?.menu(layer, blocked) ?? [],
    addLayerAbove: (layer) => {
      // Right inside an animation folder it would be a cel of its own
      if (!onCreateLayer || layersRef.current.some((l) => l.id === layer.parentId && isAnimationFolder(l))) return null;
      const n = layersRef.current.filter((l) => l.layerType !== 'vector' && l.layerType !== 'group').length + 1;
      return () => createLayerWithUndo(t.layers.defaultRasterName.replace('{n}', String(n)), 'normal', 'raster', layer.id, layer.parentId ?? null);
    },
  });
  liveLayersRef.current = liveLayers;
  const videoObjects = useVideoObjects({
    canvasId: canvas?.id ?? null,
    width: canvas?.width ?? 0,
    height: canvas?.height ?? 0,
    tileSize: () => tileEngineRef.current?.tileSize ?? 256,
    layers,
    layersRef,
    stageRef: liveLayers.stageRef,
    readVideo: liveLayers.readVideo,
    activeLayerId: () => activeLayerRef.current?.id ?? null,
    fps: (layerId = currentShotIdRef.current) => timelineFps(layersRef.current, layerId),
    hasTracks: () => timelineScopeLayers(layersRef.current, currentShotIdRef.current).some((l) => isTimelineAnimationFolder(l) || videoOf(l)),
    setLength: () => animSetLength,
    onSetLength: setAnimationLength,
    time: () => animEngineRef.current?.getTime() ?? 0,
    isTimelineOpen: () => animTimelineOpenRef.current,
    openTimeline: () => setIsAnimationTimelineOpen(true),
    isRoom: !isOffline || isP2PRoomActive,
    readOnly: isGuest || isCanvasViewer,
    canManageLayer,
    t,
    warn,
    asOneStep,
    createLayer: (...args) => createLayerWithUndo(...args),
    createBare: async (...args) => await onCreateLayer?.(...args) ?? null,
    deleteLayer: deleteLayerWithUndo,
    updateLayer: (id, props) => onUpdateLayerProps?.(id, props),
    selectLayer: (id) => onSelectLayer?.(id),
    claim: (id, meta) => liveLayers.fileObject.claim(id, meta ?? undefined),
    waitForLayerItem,
    stamp: (layer, source, x, y) => stampImportedImage(layer, source, x, y),
  });
  videoObjectsRef.current = videoObjects;
  const fpsScope = timelineScopeLayers(layers, currentShotId);
  const fpsFolders = fpsScope.filter(isTimelineAnimationFolder);
  const canEditAnimationFps = Boolean(onUpdateLayerProps) && (fpsFolders.length
    ? fpsFolders.every(canManageLayer)
    : fpsScope.some((layer) => Boolean(videoOf(layer)) && canManageLayer(layer)));
  const timelineVideos = shotLayers.filter(videoOf).sort((a, b) => b.sortOrder - a.sortOrder).map((layer) => ({
    layer,
    canEdit: !isGuest && !isCanvasViewer && canManageLayer(layer),
    linked: Boolean(videoObjects.soundFor(layer)),
    canLink: Boolean(videoObjects.looseSound(layer)),
  }));
  const celStackRef = useRef<{ layers: LayerModel[]; children: ReturnType<typeof childrenByParent>; stacks: Map<string, ReturnType<typeof thumbStack>> } | null>(null);
  /** The layers in a cel that is a folder, looked up once per change of the layers */
  const celStack = (celId: string) => {
    if (animLayersById.get(celId)?.layerType !== 'group') return null;
    if (celStackRef.current?.layers !== layers) celStackRef.current = { layers, children: childrenByParent(layers), stacks: new Map() };
    const { children, stacks } = celStackRef.current;
    let stack = stacks.get(celId);
    if (!stack) stacks.set(celId, stack = thumbStack(children, celId));
    return stack;
  };
  /** Tracks and videos on the timeline from the top of the layer list down */
  const timelineRowOrder = [...animFolders, ...timelineVideos.map((v) => v.layer)].sort((a, b) => b.sortOrder - a.sortOrder).map((l) => l.id);
  const reorderShownLayers = (layerId: string, newSortOrder: number, ascendingIds?: string[]) => {
    if (canvasBusyLock.isLocked()) return;
    // One shot listed: its new order slots into the whole canvas' order
    const ids = ascendingIds && currentShotIdRef.current
      ? mergeShotOrder(tidyLayerModels(layersRef.current).layers.filter((l) => l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id), ascendingIds)
      : ascendingIds;
    return onReorderLayer?.(layerId, newSortOrder, ids);
  };
  const applyLayerMove = async (current: LayerModel[], plan: MultiLayerMove) => {
    if (isCanvasViewer || canvasBusyLock.isLocked() || !onReorderLayer || !plan.movedRootIds.length) return;
    const target = current.find((l) => l.id === plan.parentId);
    if (plan.parentId !== null && (!target || target.layerType !== 'group' ||
      (isOffline && !isP2PRoomActive ? target.isLocked : !folderAccess.canAdd(target)))) {
      return warn(t.layers.cannotAddToFolder);
    }
    const roots = filterTopLevelSelectedLayers(current, plan.movedRootIds);
    if (roots.length !== plan.movedRootIds.length || roots.some((l) => !canManageLayer(l))) {
      return warn(t.layers.cannotMoveOthers);
    }
    if (plan.parentChangedIds.length && !onUpdateLayerProps) return;
    const changed = new Set(plan.parentChangedIds);
    for (const layer of orderLayersForReparenting(current, roots, plan.parentId)) {
      if (changed.has(layer.id)) await onUpdateLayerProps?.(layer.id, { parentId: plan.parentId });
    }
    await reorderShownLayers(plan.movedRootIds[0], plan.sortOrder, plan.ascendingIds);
    if (target && isAnimationFolder(target)) setIsAnimationTimelineOpen(true);
  };
  const moveLayersToGroup = asOneStep(async (ids: string[], targetGroupId: string | null) => {
    const current = tidyLayerModels(shotLayers).layers;
    const selected = filterTopLevelSelectedLayers(current, ids);
    const roots = selected.filter(canManageLayer);
    if (roots.length !== selected.length) warn(t.layers.cannotMoveOthers);
    if (!roots.length) return;
    const moved = new Set(roots.map((l) => l.id));
    const parents = new Map(current.map((l) => [l.id, l.parentId]));
    for (let id = targetGroupId; id; id = parents.get(id) ?? null) {
      if (moved.has(id)) return;
    }
    const patched = current.map((l) => moved.has(l.id) ? { ...l, parentId: targetGroupId } : l);
    await applyLayerMove(current, {
      parentId: targetGroupId, movedRootIds: [...moved],
      parentChangedIds: roots.filter((l) => (l.parentId ?? null) !== targetGroupId).map((l) => l.id),
      ascendingIds: computeTidiedAscendingNonMaskIds(patched), sortOrder: 0,
    });
  });
  const reorderMultipleLayers = asOneStep(async (plan: MultiLayerMove) => {
    await applyLayerMove(shotLayers, plan);
  });
  /** A track or video dropped beside another one on the timeline: the same as dropping its layer there */
  const moveTimelineRow = (id: string, besideId: string, side: 'above' | 'below') => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    const shown = shotLayers.filter((l) => l.layerType !== 'mask');
    const plan = planLayerMove(shown, id, besideId, side);
    const layer = shown.find((l) => l.id === id);
    if (!plan || !layer) return;
    if (!plan.parentChanges) {
      const now = tidyLayerModels(shown).layers.map((l) => l.id);
      if (now.join() !== plan.ascendingIds.join()) void reorderShownLayers(id, plan.sortOrder, plan.ascendingIds);
      return;
    }
    const parent = plan.parentId ? shown.find((l) => l.id === plan.parentId) : undefined;
    if (!canManageLayer(layer) || (parent && !(isOffline ? !parent.isLocked : folderAccess.canAdd(parent)))) return warn(t.layers.cannotMoveOthers, 3000);
    void Promise.resolve(onUpdateLayerProps?.(id, { parentId: plan.parentId })).then(() => reorderShownLayers(id, plan.sortOrder, plan.ascendingIds));
  };
  const openSplitByColor = (layerId: string) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked() || isGuest || isCanvasViewer) return;
    setSplitColorLayerId(layerId);
  };

  shortcutActionsRef.current.mergeLayers = mergeLayersFromUser;
  shortcutActionsRef.current.groupLayers = async (ids: string[]) => { await groupLayers(ids); };
  shortcutActionsRef.current.copyLayers = copyLayers;
  shortcutActionsRef.current.pasteLayers = pasteLayers;
  shortcutActionsRef.current.duplicateLayers = duplicateLayersFromUser;
  shortcutActionsRef.current.animAddCel = addAnimationFrame;
  shortcutActionsRef.current.animAddBlank = addBlankAnimationFrame;
  shortcutActionsRef.current.animJumpKeyframe = jumpAdjacentKeyframe;
  shortcutActionsRef.current.animJumpDrawing = (direction, keysOnly) => {
    const engine = animEngineRef.current;
    if (!engine) return;
    const target = adjacentDrawingFrame(animEntries, engine.getTime(), direction, keysOnly);
    if (target !== null) engine.goTo(target);
  };
  const pages = usePages({
    canvas, layers, layersRef, activeLayerRef, currentId: currentShotId, canEdit: canEditShots && Boolean(onCreateLayer), selfId: user?.id ?? null,
    isEngineReady, layerManagerRef, viewportRef, containerRef, animEngineRef, requestRenderRef,
    isBusy: () => autoActionBusyRef.current,
    toolHoldsPixels: isTransformActive || Boolean(adjustmentEditor?.open) || filterMenuOpen || !!cleanup,
    wrapAround: wrapAroundEnabled, paper: paperVisible ? effectivePaperColor : null, thumbSource: shotThumbSource,
    displayLayersFor, displayLayersRef, localVisibilityRef, asOneStep, showExactly,
    createLayer: (...args) => trackAutoActionEdit(createLayerWithUndo(...args)),
    groupLayers: (ids, opts) => trackAutoActionEdit(groupLayers(ids, { name: opts.name, meta: opts.meta ?? undefined })),
    deleteLayer: (id) => trackAutoActionEdit(deleteLayerWithUndo(id)),
    updateLayer: updateLayerPropsFromPanel, reorder: reorderShot, duplicate: (id) => duplicateShotRef.current(id),
    selectLayer: (id) => onSelectLayer?.(id), go: switchShot, fitView: () => fitViewport(), warn,
  });
  shortcutActionsRef.current.stepShot = (dir) => {
    const next = soloFolders[soloFolders.findIndex((s) => s.id === currentShotId) + dir];
    if (next) pages.go(next.id);
  };
  shortcutActionsRef.current.animToggleKeyMark = () => {
    const engine = animEngineRef.current;
    if (!engine) return;
    const current = animEntries[entryIndexAt(animEntries, engine.getTime())];
    if (current) updateAnimationCelMeta(current.id, { mark: current.mark === 'key' ? null : 'key' });
  };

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
  const { stampImportedImage, replace3DPicture, importImages } = useWorkspaceImageImportBridge<ImageDropTarget>({
    canvas,
    isGuest,
    isCanvasViewer,
    viewerReadOnlyWarn: t.collab.viewerReadOnlyWarn,
    // Image imports read text editing state after the workspace has rendered.
    isTextEditing: () => Boolean(textEdit),
    importImagesRequest,
    onImportMediaFiles: handleImportMediaFiles,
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
    onFileObject: (layer) => liveLayersRef.current?.fileObject.claim(layer.id, layer.meta),
    fileObjectText: { step: t.liveLayers.importStep, tooBig: t.liveLayers.originalTooBig },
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

  const mediaImportInputRef = useRef<HTMLInputElement>(null);
  const openMediaImportPicker = () => {
    if (!isGuest && !isCanvasViewer && !canvasBusyLock.isLocked()) mediaImportInputRef.current?.click();
  };

  function handleImportMediaFiles(files: File[], url: string | null = null, at?: { x: number; y: number }) {
    if (isGuest) return warn('訪客不能匯入圖片或影片，請先登入。');
    if (isCanvasViewer) return warn(t.collab.viewerReadOnlyWarn);
    if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
    const { images, videos, unsupported } = splitMediaFiles(files);
    return trackAutoActionEdit((async () => {
      if (images.length || !videos.length) {
        // Keep URL drops and the existing warning for unsupported-only selections.
        await importImages({ files: images.length ? images : unsupported, url }, { at });
      }
      if (videos.length) setIsAnimationTimelineOpen(true);
      for (const file of videos) await videoObjects.add(file);
    })());
  }

  const {
    create3DLayer,
    toggle3DLayerExport,
    rasterize3DLayer,
    split3DToLayers,
    settle3DChanges, afterScene, bake3DLayerToCache,
  } = useWorkspace3DLayers({
    asOneStep,
    onSceneChange: (change) => {
      const same = scopedUndoRef.current.latestStep();
      const open = same.groupId === change.id ? same.ops.find((op) => op.opType === 'SCENE3D' && !op.layerId) : undefined;
      if (open) { open.sceneAfter = change.after; scopedUndoRef.current.touch(open); } // the same drag, longer
      else scopedUndoRef.current.push({
        opId: `${change.id}_${Math.random().toString(36).slice(2, 6)}`, userId: userRef.current?.id || user?.id || 'guest', layerId: '', groupId: change.id,
        opType: 'SCENE3D', beforeTiles: [], afterTiles: [], timestamp: Date.now(), sceneBefore: change.before, sceneAfter: change.after,
      });
      updateUndoRedoState();
    },
    canvas,
    layers,
    activeLayer,
    layersRef,
    layerManagerRef,
    t,
    onCreateLayer,
    onUpdateLayerProps: updateLayerPropsFromPanel,
    isMine: madeByMe,
    waitForLayerItem,
    stampImportedImage,
    replace3DPicture,
    onRasterized: (layerId, scene) => scopedUndoRef.current.push({
      opId: `op_raster3d_${Date.now()}`, userId: userRef.current?.id || user?.id || 'guest', layerId, groupId: currentGroup(),
      opType: 'SCENE3D', labelKey: 'layerProps', beforeTiles: [], afterTiles: [], timestamp: Date.now(), sceneBefore: scene, sceneAfter: scene, sceneKeepsPaint: true,
    }),
    onOpen3DPanel: () => openPanelOrDrawer('reference3d'),
  });

  const { createPluginHostAdapter } = useWorkspacePluginBridge({
    canvas,
    beginLayerEditStep,
    onUndo: handleScopedUndo,
    onRedo: handleScopedRedo,
    rollbackMcpHistory: async (groupId) => {
      const history = scopedUndoRef.current;
      await queueHistoryAction(async () => { await undoNow(groupId); });
      if (history.countGroupOps(groupId)) throw new Error('Could not roll back the MCP workspace edit.');
      history.discardRedoGroup(groupId);
      updateUndoRedoState();
    },
    isWorkspaceBusy: () => autoActionBusyRef.current || canvasBusyLock.isLocked(),
    layerManagerRef,
    tileEngineRef,
    vectorEngineRef,
    transformLayerIdRef,
    // Text editing state is declared below and only read when a plugin runs.
    get textEdit() { return textEdit; },
    importingRef,
    currentTool,
    handleBrushPropsChange,
    isGuest,
    isCanvasViewer,
    onCreateLayer,
    sendCreateLayer,
    waitForLayerItem,
    waitForLayerModels,
    waitForLayerState,
    recordLayerCreation,
    applyVectorPayload,
    commitOp,
    get addLayerMask() { return addLayerMask; },
    get parentForCelSibling() { return parentForCelSibling; },
    celWorkflow,
    convertLayersToAnimation,
    applyBatchRenameAndOrder,
    mergeCel: ids => mergeLayersFromUser(ids, true, true),
    groupLayers,
    stampImportedImage,
    layersRef,
    resolveCurrentCanvasRole,
    userRef,
    user,
    animEngineRef,
    currentShotIdRef,
    animTimelineLength,
    brushPropsRef,
    brushProps,
    activeLayerRef,
    onSelectLayer,
    onUpdateLayerProps,
    onReorderLayer,
    onDeleteLayer,
    recreateLayer,
    requestRenderRef,
    commitTilePatch,
    scopedUndoRef,
    updateUndoRedoState,
    selectionEngineRef,
    selection,
    selectPluginTool,
    clearPluginTool,
    isEngineReady,
    isCanvasPresented,
    onRegisterPluginAccess,
  });

  const { paletteCanUpdateLayer, paletteCanDeleteLayer, paletteP2PActor } = useCommandPaletteBridge({
    canvas,
    isCanvasPresented,
    isEngineReady,
    activeLayerRef,
    selectedLayerIdsRef,
    autoActionBusyRef,
    layersRef,
    isGuest,
    isCanvasViewer,
    p2pLayerAcl,
    canManageLayer,
    canEditPixels,
    filterMenuOpen,
    isColorCurvesOpen,
    isGradientMapOpen,
    adjustmentEditor,
    onRegisterCommandPaletteBridge,
    // The layout effect reads the batch action after the auto actions hook runs.
    get runBatchLayers(): CanvasCommandPaletteBridge['runBatchLayers'] { return runBatchLayers; },
    selectionEngineRef,
    getMergeBelow,
    isRedrawnLayer,
    canUndoState: effectiveCanUndo,
    canRedoState: effectiveCanRedo,
    onCreateLayer,
    isOffline,
    isAdmin,
    getFilterLayer,
    canCreateFilterLayer,
    filterMemoryPlan,
    canUseFilterTool,
    alignOpen,
    isTouchCanvasMode,
    mobileSheet,
    shortcutActionsRef,
    viewportRef,
    fitViewport,
    zoomAtViewCenter,
    get createLayerFromDock() { return createLayerFromDock; },
    openMobileSheet,
    closeMobileSheet,
    groupLayers: async (ids: string[]) => { await groupLayers(ids); },
    updateLayerPropsFromPanel,
    onToggleVisibility,
    onToggleLock,
    isAnimationTimelineOpen,
    simpleModeActive,
    setIsAnimationTimelineOpen,
    setIsColorStudioOpen,
    setRulerModalWindow,
    setIsRulerModalOpen,
    closeFilters,
    closeAdjustmentDialog,
    openFilterRef,
    setAlignOpen,
    // The command handler reads the alignment callback after the workspace has rendered.
    get openAlign() { return openAlign; },
    createAdjustmentLayer,
  });

  const { imageDragOver, setImageDragOver } = useCanvasImageDropTarget({ eventTarget: globalThis.window });

  // ---------- Layer masks ----------
  /** A real layer mask (a 'mask' layer, synced and saved): from the selection if there is one, else showing everything */
  const addLayerMask = async (layerId: string, cleanupMask?: Uint8Array) => {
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
    const sel = cleanupMask ?? (selectionEngineRef.current?.hasSelection() ? selectionEngineRef.current.getMaskArray() : null);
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
    if (cleanupMask) return true;
    if (sel) handleClearSelection();
    onSelectLayer?.(mask.id);
    warn('已加圖層蒙版：現在畫在蒙版上（黑色或橡皮擦隱藏、白色顯示）。點圖層縮圖回到圖層。', 4000);
  };

  const {
    textEdit, setTextEdit, defaultTextVertical, defaultTextFontFamily, changeTextDirection, changeTextFont,
    textHitAt, editTextLayer, handleTextTool, endTextEdit, commitText,
  } = useWorkspaceTextLayers({
    canvas, layersRef, displayLayersRef, activeLayerRef, layerManagerRef, tileEngineRef, scopedUndoRef,
    userRef, user, transformLayerIdRef, currentCanvasRole, isGuest, isCanvasViewer, brushProps, t,
    warn, canEditPixels, cancelTransform, waitForLayerItem, updateUndoRedoState, commitTilePatch,
    onCreateLayer, onSelectLayer, onUpdateLayerProps: sendLayerProps,
  });

  const { alignTargetsList, alignBusy } = useWorkspaceAlignTargets({
    layers, activeLayer, selectedLayerIds, isTransformActive, textEdit, filterModalOpenRef,
  });

  const keyframeHandlesActive = Boolean(
    isAnimationTimelineOpen &&
    keyframePanelOpen &&
    showKeyframeHandles &&
    !isTransformActive &&
    !textEdit &&
    !isResizeModalOpen &&
    !filterModalOpenRef.current &&
    activeLayer &&
    !Boolean(activeLayer.meta?.camera) &&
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
      Boolean(activeLayer.meta?.camera && cameraLayer?.id === activeLayer.id && cameraLayer.isVisible) ||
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
    cameraLayer,
    layers,
    liveKeyframePreview,
  ]);
  const {
    alignBlockReason, alignGuideSummary, alignHasVectorTarget, alignHasTextTarget, alignVectorStrokeCount,
    alignSelectedVectorStrokeCount, alignCanTargetVectorStrokes, runAlign, runDistribute, openAlign, alignTargetLabel,
  } = useWorkspaceAlign({
    alignTargetsList, alignBusy, alignOpen, alignGuidesVersion, layers, activeLayer, filterModalOpenRef,
    layersRef, activeLayerRef, selectedLayerIdsRef, selectedStrokeIds, selectedStrokeIdsRef,
    transformLayerIdRef, vectorEngineRef, vectorStrokesList, t, canEditPixels, rejectAdjustmentPixels,
    setSelectedLayerIds, setAlignOpen, onSelectLayer, alignTargets, distributeTargets,
  });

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

  type ClearOptions = { targetLayerId?: string; animationScope?: AnimationFolderClearScope };
  const [clearDialog, setClearDialog] = useState<{
    canvasId: string; ids: Set<string>; frame: number; count: number;
    mask: ReturnType<SelectionEngine['getMaskData']>; signature: string;
  } | null>(null);

  const clearActiveLayerWithUndo = (options: ClearOptions = {}) => {
    if (!canvas || canvasBusyLock.isLocked() || autoActionBusyRef.current || transformLayerIdRef.current) {
      warn(t.layers.clearChanged);
      return;
    }
    const pending = options.animationScope ? clearDialog : null;
    if (pending) setClearDialog(null);
    const layers = layersRef.current;
    const engine = selectionEngineRef.current;
    const mask = engine?.hasSelection() ? engine.getMaskData() : null;
    const selected = selectedLayerIdsRef.current;
    const active = activeLayerRef.current;
    const ids = pending?.ids ?? (options.targetLayerId ? new Set([options.targetLayerId])
      : selected.size ? new Set(selected) : new Set(active ? [active.id] : []));
    const frame = pending?.frame ?? animEngineRef.current?.getTime() ?? 0;
    const signature = () => JSON.stringify(layers.map(l => [l.id, l.parentId, l.layerType, l.sortOrder, l.meta?.animation, l.meta?.cel]));
    if (pending && (pending.canvasId !== canvas.id || pending.mask !== mask || pending.signature !== signature())) {
      warn(t.layers.clearChanged);
      return;
    }
    const { targets, animationFolders, skippedCount } = resolveClearLayerTargets({
      layers, selectedLayerIds: ids, canEditPixels, animationScope: options.animationScope, currentFrame: frame,
      resolveCurrentCelLayer: (folder, time) => {
        const entries = celEntriesOf(layers, folder.id);
        const id = celLayerOf(entries[entryIndexAt(entries, time)]);
        return layers.find(l => l.id === id);
      },
    });
    if (animationFolders.length) {
      const count = animationFolders.reduce((sum, folder) => sum + celEntriesOf(layers, folder.id).length, 0);
      setClearDialog({ canvasId: canvas.id, ids, frame, count, mask, signature: signature() });
      return;
    }
    const report = (changed: number, extraSkipped: number) => {
      const skipped = skippedCount + extraSkipped;
      const message = !changed ? (!targets.length || extraSkipped ? t.layers.clearNothingEditable : t.layers.clearAlreadyEmpty)
        : mask ? t.layers.clearedSelection : changed === 1 ? t.layers.clearedSingle : t.layers.clearedMultiple;
      warn([message.replace('{count}', String(changed)), skipped ? t.layers.clearedSkipped.replace('{count}', String(skipped)) : '']
        .filter(Boolean).join(' · '), skipped || !changed ? 3200 : 1800);
    };
    if (!targets.length) return report(0, 0);
    selection.clearLayerContents(targets, mask ? t.layers.clearSelectionContent : t.layers.clearContent,
      Boolean(mask), applyVectorPayload, report);
  };
  const clearCommandRef = useRef(clearActiveLayerWithUndo);
  clearCommandRef.current = clearActiveLayerWithUndo;
  useEffect(() => {
    if (!canvas?.id || !isCanvasPresented) return;
    return registerClearCommand(canvas.id, { hasSelection: hasSelectionState, onClearLayer: () => clearCommandRef.current() });
  }, [canvas?.id, isCanvasPresented, hasSelectionState]);
  useEffect(() => { setClearDialog(null); }, [canvas?.id]);

  const { runBatchLayers, autoActionsDebug } = useWorkspaceAutoActions({
    canvas,
    t,
    activeLayerRef,
    layersRef,
    displayLayersRef,
    waitForLayerState,
    waitForLayerItem,
    userRef,
    user,
    folderAccess,
    paletteCanUpdateLayer,
    paletteCanDeleteLayer,
    paletteP2PActor,
    applyLayerProps,
    scopedUndoRef,
    autoActionContextRef,
    layerManagerRef,
    tileEngineRef,
    canManageLayer,
    canEditPixels,
    commitTilePatch,
    onCreateLayer,
    recordLayerCreation,
    deleteLayerWithUndo,
    onSelectLayer,
    snapshotLayerContent,
    projectAccessLocalRef,
    closeAdjustmentDialog,
    queueHistoryAction,
    undoNow,
    isCanvasPresented,
    isGuest,
    isCanvasViewer,
    isOffline,
    isAdmin,
    isP2PRoomActive,
    get handleResizeCanvas() { return handleResizeCanvas; },
    snapshotCopiedLayers,
    pasteCopiedLayers,
    rejectAdjustmentPixels,
    isRedrawnLayer,
    getMergeBelow,
    mergeDown,
    applyFilterToLayer,
    createAdjustmentLayerWith,
    selectionEngineRef,
    growSelection,
    selection,
    handleClearSelection,
    autoActionBusyRef,
    autoActionPointersRef,
    transformLayerIdRef,
    textEdit,
    undoQueueRef,
    pendingAutoActionEditsRef,
    adjustmentSavesRef,
    strokePipelineRef,
    brush,
    cancelFilterWork,
    clearFilterPreview,
    updateUndoRedoState,
    requestRenderRef,
  });

  // Pointer & touch input: layer checks, tool routing and navigation gestures (workspace/tools/useCanvasPointer)
  // Ctrl+Shift+click (or a long press set to it): switch to the topmost layer with ink under the pointer
  const pickLayerUnder = async (clientX: number, clientY: number) => {
    const lm = layerManagerRef.current;
    const at = viewportRef.current?.screenToCanvas(clientX, clientY);
    if (!lm || !at) return;
    const id = await lm.pickLayerAt(at.x, at.y);
    const layer = id ? layersRef.current.find((l) => l.id === id) : undefined;
    if (!layer) {
      warn(t.layers.layerPickNone, 1400);
      return;
    }
    if (layer.id !== activeLayerRef.current?.id) onSelectLayer?.(layer.id);
    warn(t.layers.layerPicked.replace('{name}', layer.name), 1400);
  };

  // a tap that switched to the eraser switches back to the tool it came from
  const touchEraserBackRef = useRef<ToolType>('brush');
  const animationEditBusy = useRef(false);
  const runAnimationEdit = async (edit: () => Promise<unknown>) => {
    if (animationEditBusy.current || canvasBusyLock.isLocked() || autoActionBusyRef.current) return;
    animationEditBusy.current = true;
    try { await edit(); }
    catch { warn(t.animation.operationFailed); }
    finally { animationEditBusy.current = false; }
  };

  // Keep the source version through asynchronous reads and compression.
  const readAnimationPixels = async (layer: LayerModel) => {
    const lm = layerManagerRef.current;
    const item = lm?.getLayerItem(layer.id);
    if (!canvas || !lm || !item) throw new Error('Missing layer');
    const rect = { x: 0, y: 0, w: canvas.width, h: canvas.height };
    const version = lm.getLayerVersion(layer.id);
    const stale = () => layerManagerRef.current !== lm || lm.getLayerItem(layer.id) !== item ||
      lm.getLayerVersion(layer.id) !== version;
    const pixels = await readLayerArea(lm, layer.id, rect, stale);
    if (!pixels || stale()) throw new Error('Layer changed');
    return { layer, lm, rect, pixels, stale };
  };
  const writeAnimationPixels = async (source: Awaited<ReturnType<typeof readAnimationPixels>>,
    output: Uint8Array, desc: string, otherStale?: () => boolean) => {
    const { layer, rect, pixels, lm, stale } = source;
    const changed = await changedFilterTiles(pixels, output, rect, tileEngineRef.current!.tileSize, stale);
    if (!changed) throw new Error('Layer changed');
    if (!changed.after.length) return;
    const [beforeTiles, afterTiles] = await Promise.all([compressTiles(changed.before), compressTiles(changed.after)]);
    const live = entryLayer(layer.id);
    if (stale() || otherStale?.() || !live || !canEditPixels(live) || live.alphaLocked) throw new Error('Layer changed');
    lm.writeRegion(layer.id, 0, 0, rect.w, rect.h, output);
    scopedUndoRef.current.push({ opId: crypto.randomUUID(), userId: userRef.current?.id || 'guest',
      layerId: layer.id, opType: 'FILTER', beforeTiles, afterTiles, timestamp: Date.now(), desc });
    updateUndoRedoState();
    commitTilePatch(layer.id, afterTiles, false, desc);
  };
  const editableAnimationRaster = () => {
    const layer = activeLayerRef.current;
    if (layer?.layerType === 'raster' && !layer.alphaLocked && canEditPixels(layer) && !isRedrawnLayer(layer)) return layer;
    warn(t.animation.needRaster);
    return null;
  };

  const handleRecomputeExposure = async () => {
    if (!animFolder || !onUpdateLayerProps) return;
    // Compare adjacent pairs so full-size tracks need at most two pixel buffers.
    const redirects = new Map<string, string>();
    const checks: Array<() => boolean> = [];
    let previous: Uint8Array | undefined;
    for (const [i, entry] of animEntries.entries()) {
      const layer = entryLayer(entry.id);
      if (entry.ref !== undefined || layer?.layerType !== 'raster' || isRedrawnLayer(layer)) {
        previous = undefined;
        continue;
      }
      const { pixels, stale } = await readAnimationPixels(layer);
      checks.push(stale);
      if (previous) {
        const plan = planRecomputeExposure([previous, pixels], [animEntries[i-1], entry]);
        for (const { entryId, sourceId } of plan.merges) redirects.set(entryId, redirects.get(sourceId) ?? sourceId);
      }
      previous = pixels;
    }
    if (!redirects.size) return warn(t.animation.noDuplicates, 2500);
    const changes = animEntries.flatMap(entry => {
      const ref = redirects.get(entry.ref ?? entry.id);
      if (!ref) return [];
      const layer = entryLayer(entry.id);
      if (!layer || !canManageLayer(layer)) throw new Error('Cannot edit reference');
      return [{ layer, ref }];
    });
    if (checks.some(stale => stale()) || animFolderIdRef.current !== animFolder.id ||
      JSON.stringify(animEntriesRef.current) !== JSON.stringify(animEntries)) throw new Error('Track changed');
    await asOneStep(async () => {
      for (const { layer, ref } of changes) {
        await onUpdateLayerProps(layer.id, { meta: { ...layer.meta, cel: { ...layer.meta?.cel, ref } } });
      }
    })();
    const shown = currentAnimEntry().entry;
    const target = shown && redirects.get(shown.ref ?? shown.id);
    if (target) onSelectLayer?.(target);
    warn(t.animation.exposureMerged.replace('{n}', String(redirects.size)), 2500);
  };

  // A direct sibling inside an animation folder would insert another frame.
  const parentForCelSibling = async (layer: LayerModel) => {
    const parent = layer.parentId;
    if (!parent || !entryLayer(parent)?.meta?.animation) return parent ?? null;
    const { cel, paletteColor, ...rest } = layer.meta ?? {};
    const repeats = layersRef.current.filter(l => l.parentId === parent && l.meta?.cel?.ref === layer.id);
    if (!onUpdateLayerProps || !canManageLayer(layer) || repeats.some(l => !canManageLayer(l))) throw new Error('Cannot group');
    const group = await groupLayers([layer.id], { name: layer.name, meta: { cel, paletteColor } });
    if (!group) throw new Error('Cannot group');
    await waitForLayerModels([group.id]);
    await onUpdateLayerProps(layer.id, { meta: rest });
    for (const l of repeats) await onUpdateLayerProps(l.id, { meta: { ...l.meta, cel: { ...l.meta?.cel, ref: group.id } } });
    return group.id;
  };

  const cleanupAccess=useRef({canEditPixels,canAddCel,canCreateAnimFolder});
  cleanupAccess.current={canEditPixels,canAddCel,canCreateAnimFolder};
  const openCleanup = (id: string | null | undefined = activeLayerRef.current?.id) => {
    const target=entryLayer(id ?? undefined);
    const cel=target && celOfLayer(layersRef.current,target.id);
    const startFolder=!!target && (isAnimationFolder(target) || target.meta?.cel?.ref==='');
    const folder=target && isAnimationFolder(target)?target:entryLayer(cel?.folderId);
    const first=folder && celEntriesOf(layersRef.current,folder.id).find(e=>e.ref===undefined);
    const layer=startFolder?entryLayer(first?.id):entryLayer(target?.meta?.cel?.ref ?? target?.id);
    const groupCel=layer?.layerType==='group' && folder && layer.parentId===folder.id;
    const editable=(l:LayerModel)=>!l.isLocked && (l.layerType==='group'?canManageLayerRef.current(l):
      (l.layerType==='raster' || l.layerType==='vector') && cleanupAccess.current.canEditPixels(l) && !isDrivenLiveLayer(l));
    const lm = layerManagerRef.current, te = tileEngineRef.current;
    if (!layer || !canvas || !lm || !te || !onCreateLayer || !isEngineReady || isCanvasViewer ||
        !editable(layer) || (layer.layerType==='group' && !groupCel) ||
        isDrivenLiveLayer(layer) || layer.meta?.cel?.ref !== undefined || transformLayerIdRef.current ||
        canvasBusyLock.isLocked() || autoActionBusyRef.current || filterBusy || adjustmentEditor?.open) {
      warn(t.sketchCleanup.invalid);
      return;
    }
    closeFilters();
    closeMobileSheet();
    closeToolPopover();
    const { width, height } = canvas;
    const version = lm.getLayerVersion(layer.id);
    const selection = selectionEngineRef.current?.getMaskArray() ?? null;
    const stale = () => {
      const live = entryLayer(layer.id);
      return layerManagerRef.current !== lm || !live || !editable(live) || live.parentId !== layer.parentId ||
        lm.getLayerVersion(layer.id) !== version || (selectionEngineRef.current?.getMaskArray() ?? null) !== selection;
    };
    const rect = {x:0,y:0,w:width,h:height};
    const read = async (full: boolean, params: SketchCleanupParams): Promise<CleanupSource> => {
      if (stale()) throw new Error('Source changed');
      const factor = full ? 1 : computeCleanupPreviewScale(width,height,lm.deviceProfile.isConstrained,lm.maxTextureSize);
      const sample = factor < 1 && !groupCel ? await lm.readFilterThumbnailPixels(layer.id,false,Math.floor(Math.max(width,height)*factor)) : null;
      if (factor < 1 && !sample && !groupCel) throw new Error('Preview unavailable');
      const w = sample?.width ?? Math.max(1,Math.floor(width*factor)), h = sample?.height ?? Math.max(1,Math.floor(height*factor));
      const sx = w/width, sy = h/height, scale = Math.min(sx,sy);
      const vectors = layer.layerType === 'vector' ? vectorEngineRef.current?.getStrokes(layer.id) : undefined;
      // The thumbnail is only for comparing the original and for pixel cleanup. Trace the actual vector paths.
      const rgba = groupCel ? await lm.readCleanupCel(layer.id,layersRef.current,rect,stale,w,h) :
        sample?.pixels ?? (full && vectors && params.mode === 'retrace' ? undefined :
        await readLayerArea(lm,layer.id,rect,stale));
      if (rgba === null || stale()) throw new Error('Source changed');
      const strokes = scale === 1 ? vectors : vectors?.map(s => ({
        ...s, baseWidth:s.baseWidth*scale, anchors:s.anchors.map(a => ({
          ...a,x:a.x*sx,y:a.y*sy,width:a.width*scale,
          cp1x:a.cp1x == null ? undefined : a.cp1x*sx, cp1y:a.cp1y == null ? undefined : a.cp1y*sy,
          cp2x:a.cp2x == null ? undefined : a.cp2x*sx, cp2y:a.cp2y == null ? undefined : a.cp2y*sy,
        })),
      }));
      return { sourceFingerprint:layer.id+'@'+version, width:w,height:h,scale,rgba,strokes,
        mask:readFilterMask(selection,width,{x:0,y:0,w,h},sx,sy) };
    };
    let texture: RenderTexture | undefined;
    const clear = () => {
      const current = filterPreviewRef.current;
      if (current?.kind === 'overlay' && current.texture === texture) clearFilterPreview();
      texture = undefined;
    };
    const preview = (source: CleanupSource, pixels: Uint8Array) => {
      if (stale()) throw new Error('Source changed');
      const {width:w,height:h} = source;
      if (!texture || texture.destroyed) {
        clearFilterPreview();
        texture = RenderTexture.create({width:w,height:h,resolution:1});
        filterPreviewRef.current = {kind:'overlay',texture,beforePixels:source.rgba};
      }
      te.writeRegion(texture,0,0,w,h,pixels);
      lm.setFilterOverlay(texture,layer.sortOrder,layer.id);
      syncFilterSplit();
      requestRenderRef.current();
    };
    const apply = async (result: CleanupResult, params: SketchCleanupParams) => {
      if (stale() || canvasBusyLock.isLocked()) throw new Error('Source changed');
      const painted = await changedFilterTiles(null,result.rgba,rect,te.tileSize,stale);
      if (!painted?.after.length) throw new Error('No ink');
      const tiles = await compressTiles(painted.after);
      if (stale()) throw new Error('Source changed');
      clear();
      await asOneStep(async () => {
        const parent = await parentForCelSibling(layer);
        const name = layer.name + ' (' + t.sketchCleanup.suffix + ')';
        const created = await onCreateLayer(name,'normal',result.outputFormat,layer.id,parent,{select:false});
        if (!created || !await waitForLayerItem(created.id) || lm !== layerManagerRef.current) throw new Error('Cannot create layer');
        const strokes = result.strokes.map(s => ({...s,id:crypto.randomUUID(),layerId:created.id,createdAt:Date.now()}));
        lm.writeRegion(created.id,0,0,width,height,result.rgba);
        const desc = t.sketchCleanup.title;
        recordLayerCreation(created,tiles,{desc,strokes});
        if (strokes.length) {
          const payload = {tiles,vectorRemovedIds:[],vectorAdded:strokes};
          applyVectorPayload(created.id,payload);
          commitOp(created.id,'VECTOR_EDIT',payload);
          // Preserve the exact selection even when the vector engine later redraws a crossing stroke.
          if (selection && params.scope === 'selection' && !await addLayerMask(created.id,selection)) throw new Error('Missing mask');
        } else commitTilePatch(created.id,tiles,false,desc);
        onSelectLayer?.(created.id);
      })();
    };
    const picked=celScopeStore.get();
    const batch=folder && sendCreateLayer && onDeleteLayer ? cleanupBatchAdapter({
      lm,rect,tileSize:te.tileSize,suffix:t.sketchCleanup.suffix,clear,editable,
      layers:()=>layersRef.current,vectors:id=>vectorEngineRef.current?.getStrokes(id),
      valid:()=>{
        const live=entryLayer(folder.id);
        return !stale() && !!live && isAnimationFolder(live) && !live.isLocked && canManageLayerRef.current(live) &&
          cleanupAccess.current.canCreateAnimFolder && (!live.parentId || cleanupAccess.current.canAddCel(entryLayer(live.parentId) ?? null));
      },
      oneStep:run=>asOneStep(run)(),
      create:async spec=>sendCreateLayer(spec.name,'normal',spec.layerType,spec.above,spec.parentId,
        {meta:spec.meta,select:false,asPlaced:true}),
      ready:async id=>!!await waitForLayerItem(id),
      remove:async id=>{
        await waitForLayerModels([id]);
        const result=await onDeleteLayer(id);
        if(result===false || (result && typeof result==='object' && !result.deleted.includes(id))) throw new Error('Rollback failed');
      },
      commit:(id,tiles,strokes)=>{
        if(strokes?.length) {
          const payload={tiles,vectorAdded:strokes,vectorRemovedIds:[]};
          applyVectorPayload(id,payload);
          commitOp(id,'VECTOR_EDIT',payload);
        } else if(tiles.length) commitTilePatch(id,tiles,false,t.sketchCleanup.title);
      },
      publish:records=>{
        for(const {model,tiles,strokes} of records) recordLayerCreation(model,tiles,{strokes,desc:t.sketchCleanup.title});
      },
      discard:ids=>{scopedUndoRef.current.discardCreations(ids); updateUndoRedoState();},
    },folder,layer.id,!picked.off && picked.picked?.folderId===folder.id?picked.picked.ids:undefined):undefined;
    if(groupCel && !batch?.current) return warn(t.sketchCleanup.invalid);
    // Only inspect a separate layer or original drawing the artist can access.
    // Read at native size so that preview downsampling cannot thicken hairlines.
    const canSample=(l:LayerModel)=>l.id!==layer.id && l.id!==cel?.celId && l.parentId!==layer.id &&
      l.meta?.cel?.ref===undefined && !isDrivenLiveLayer(l) && canManageLayerRef.current(l) &&
      (l.layerType==='raster' || l.layerType==='vector' || (l.layerType==='group' && !!l.meta?.cel));
    const names=new Map(layersRef.current.map(l=>[l.id,l.name]));
    const sampleSource:LineSampleSource={
      choices:layersRef.current.filter(canSample).map(l=>({id:l.id,name:[l.parentId && names.get(l.parentId),l.name].filter(Boolean).join(' / ')})),
      read:async id=>{
        const other=entryLayer(id);
        if(!other || !canSample(other) || stale())return null;
        const rev=lm.getLayerVersion(id);
        const expired=()=>{
          const live=entryLayer(id);
          return stale() || !live || !canSample(live) || rev!==lm.getLayerVersion(id);
        };
        // For large canvases, bound the extra native-resolution read.
        const side=lm.deviceProfile.isConstrained?2048:4096;
        const w=Math.min(width,side),h=Math.min(height,side);
        const bounds={x:Math.floor((width-w)/2),y:Math.floor((height-h)/2),w,h};
        const pixels=other.layerType==='group'?await lm.readCleanupCel(id,layersRef.current,bounds,expired):
          await readLayerArea(lm,id,bounds,expired);
        return pixels && !expired()?sampleFinishedLines(pixels,w,h):null;
      },
    };
    setCleanup({id:crypto.randomUUID(),canvasId:canvas.id,name:layer.name,hasSelection:!!selection && !groupCel,sampleSource,
      read,preview,clear,apply,batch,startFolder});
  };
  const cleanupOpener = useRef(openCleanup);
  cleanupOpener.current = openCleanup;
  useEffect(() => {
    const open = (event: Event) => cleanupOpener.current((event as CustomEvent).detail?.layerId);
    window.addEventListener('lumina:sketch-cleanup',open);
    return () => window.removeEventListener('lumina:sketch-cleanup',open);
  },[]);
  useEffect(() => { setCleanup(null); },[canvas?.id]);

  const handleCleanScan = asOneStep(async () => {
    const layer = editableAnimationRaster();
    if (!layer || !canvas) return;
    const source = await readAnimationPixels(layer);
    const rgba = source.pixels.slice();
    for (let i = 0; i < rgba.length; i += 4) {
      const alpha = rgba[i+3];
      if (alpha && alpha < 255) for (let j = i; j < i+3; j++) rgba[j] = Math.min(255, Math.round(rgba[j]*255/alpha));
    }
    const result = cleanScannedLineArt(rgba, canvas.width, canvas.height, { separateColorLines: true, denoiseSpecks: true });
    const colors = (['redLines', 'blueLines', 'greenLines'] as const).filter(key => result[key].some(Boolean));
    const parent = colors.length ? await parentForCelSibling(layer) : layer.parentId;
    for (const key of colors) {
      const created = await createLayerWithUndo(t.animation[key], 'normal', 'raster', undefined, parent ?? null,
        { select: false, belowLayerId: layer.id });
      if (!created || !await waitForLayerItem(created.id)) throw new Error('Cannot create color layer');
      await writeAnimationPixels(await readAnimationPixels(created), result[key], t.animation.scanCleaner);
    }
    await writeAnimationPixels(source, result.mainLines, t.animation.scanCleaner);
    onSelectLayer?.(layer.id);
  });

  const handleSquiggleFill = asOneStep(async () => {
    const layer = editableAnimationRaster();
    if (!layer || !canvas) return;
    const meta = layer.meta as (LayerMeta & { squiggleFill?: SquiggleLayerMeta }) | null;
    const settings = meta?.squiggleFill;
    const above = layersRef.current.filter(l => l.parentId === layer.parentId && l.layerType === 'raster' &&
      l.sortOrder > layer.sortOrder && l.isVisible).sort((a,b) => a.sortOrder - b.sortOrder);
    const lines = settings?.sourceLineLayerIds?.length
      ? above.filter(l => settings.sourceLineLayerIds.includes(l.id)) : above.slice(0, 1);
    if (!lines.length || (layer.parentId && entryLayer(layer.parentId)?.meta?.animation)) return warn(t.animation.needLines);
    const source = await readAnimationPixels(layer);
    const { width, height } = canvas;
    const strokes = settings?.strokes?.slice() ?? [];
    if (!strokes.length) {
      // A separate stroke per horizontal run avoids connecting disjoint marks across walls.
      const px = source.pixels;
      for (let p = 0; p < width * height; p++) {
        const i = 4*p, alpha = px[i+3];
        if (alpha < 128) continue;
        const x = p % width, y = Math.floor(p / width);
        while (p % width < width-1 && px[4*p+7] === alpha && px[4*p+4] === px[i] &&
          px[4*p+5] === px[i+1] && px[4*p+6] === px[i+2]) p++;
        const color = '#' + [0,1,2].map(k => Math.min(255, Math.round(px[i+k]*255/alpha)).toString(16).padStart(2, '0')).join('');
        strokes.push({ id: String(i), color, points: [{ x, y }, { x: p % width, y }] });
      }
    }
    if (!strokes.length) return warn(t.animation.needLines);
    const ink = new Uint8Array(source.pixels.length);
    const checks: Array<() => boolean> = [];
    for (const line of lines) {
      const { pixels, stale } = await readAnimationPixels(line);
      checks.push(stale);
      for (let i = 0; i < ink.length; i += 4) {
        const inv = 1 - pixels[i+3]/255;
        for (let k = i; k < i+4; k++) ink[k] = Math.min(255, pixels[k] + Math.round(ink[k]*inv));
      }
    }
    const out = renderSquiggleFillLayer(ink, width, height, strokes, { gapPx: settings?.gapPx });
    if (!settings && !out.some(Boolean)) return warn(t.animation.needLines);
    await writeAnimationPixels(source, out, t.animation.squiggleFill, () => checks.some(stale => stale()));
  });

  const prepareAnimationStroke = (target: LayerModel): Promise<LayerModel | null> | undefined => {
    const engine = animEngineRef.current;
    if (!autoBreakInstance || !engine || engine.getIsPlaying() || !animFolder) return;
    const entries = shownEntries(animEntries, animTimelineLength);
    const plan = planAutoBreakInstance(entries, engine.getTime(), animFolder.id);
    if (!plan || (plan.sourceId !== target.id && celOfLayer(layersRef.current, target.id)?.celId !== plan.sourceId)) return;
    const entry = entryLayer(plan.entryId);
    const source = entryLayer(plan.sourceId);
    const lm = layerManagerRef.current;
    if (!entry || !source || !lm || !canAddCel(animFolder) || !canManageLayer(entry) || !onUpdateLayerProps ||
        animationEditBusy.current || canvasBusyLock.isLocked()) {
      warn(t.animation.operationFailed);
      return Promise.resolve(null);
    }
    animationEditBusy.current = true;
    return asOneStep(async () => {
      const siblings = (parent: string) => layersRef.current.filter(l => l.parentId === parent && l.layerType !== 'mask')
        .sort((a,b) => a.sortOrder-b.sortOrder);
      // Remember the brush layer's path inside a multi-layer cel before cloning it.
      const path: number[] = [];
      let partLayer = target;
      while (partLayer.id !== source.id) {
        const parent = entryLayer(partLayer.parentId ?? undefined);
        if (!parent || path.length > 64) throw new Error('Missing parent');
        path.unshift(siblings(parent.id).findIndex(l => l.id === partLayer.id));
        partLayer = parent;
      }
      const clip = await snapshotCopiedLayers([source.id]);
      if (!clip || lm !== layerManagerRef.current || engine.getTime() !== plan.targetFrame ||
          animFolderIdRef.current !== plan.folderId) throw new Error('Track changed');
      const timing = (part: typeof plan.parts[number]) => ({
        hold: part.hold, gapBefore: part.gapBefore, clipBreak: part.clipBreak,
        end: !part.open && part === plan.parts.at(-1) && entry.meta?.cel?.end ? part.hold : undefined,
      });
      const clone = plan.parts.find(part => part.kind === 'clone')!;
      const keep = plan.parts.find(part => part.kind === 'keep');
      const repeat = plan.parts.find(part => part.kind === 'ref');
      const root = clip.items[0];
      root.model = { ...root.model, name: nextCelName(), meta: { ...root.model.meta, cel: {
        ...(!plan.before ? entry.meta?.cel : {}), ref: undefined, ...timing(clone),
      } } };
      const created = await pasteCopiedLayers(clip, source, { above: entry.id, parentId: plan.folderId, keepNames: true });
      if (!created) throw new Error('Clone failed');
      await waitForLayerModels([created]);
      if (keep) {
        if (!plan.before) {
          // Move the entire clone below the retained tail, including its descendants.
          const all = [...layersRef.current].sort((a,b) => a.sortOrder-b.sortOrder);
          const belongs = (l: LayerModel, id: string) => l.id === id || celOfLayer(all, l.id)?.celId === id;
          const ordered = all.filter(l => !belongs(l, created));
          const first = ordered.findIndex(l => belongs(l, entry.id));
          if (!onReorderLayer || first < 0) throw new Error('Missing entry');
          ordered.splice(first, 0, ...all.filter(l => belongs(l, created)));
          await onReorderLayer(created, (first+1)*10, ordered.map(l => l.id));
        }
        await onUpdateLayerProps(entry.id, { meta: { ...entry.meta, cel: { ...entry.meta?.cel, ...timing(keep) } } });
      } else if (!await deleteLayerWithUndo(entry.id)) throw new Error('Cannot replace instance');
      if (repeat && !await createLayerWithUndo('↻ ' + source.name, 'normal', 'group', created, plan.folderId,
        { select: false, meta: { cel: { ...timing(repeat), ref: source.id } } })) throw new Error('Cannot preserve tail');
      let painted = entryLayer(created);
      for (const index of path) painted = painted && siblings(painted.id)[index];
      if (!painted || !canEditPixels(painted) || !await waitForLayerItem(painted.id) || lm !== layerManagerRef.current)
        throw new Error('Clone unavailable');
      onSelectLayer?.(painted.id);
      const group = scopedUndoRef.current.getActiveGroup();
      if (group) firstStrokeGroup.current = { id: painted.id, group };
      return painted;
    })().catch(() => { warn(t.animation.operationFailed); return null; })
      .finally(() => { animationEditBusy.current = false; });
  };

  const pointer = useCanvasPointer(toolCtx, { brush, liquify, shapes, selection, fill, vector, transform }, {
    selectedLayerIdsRef, setSelectedLayerIds,
    prepareAnimationStroke,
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
      openDesktopPopupAt(pos, 'touch');
    },
    onOpenClipboardMenu: () => {
      setIsClipboardMenuOpen(true);
    },
    onThreeFingerScrubClear: () => {
      clearActiveLayerWithUndo();
    },
    onQuickFitCanvas: () => {
      fitViewport(true);
    },
    onTouchTapAction: (action) => {
      const names = t.touchGestures.tapActionNames;
      if (action === 'deselect') shortcutActionsRef.current.clearSelection();
      else if (action === 'layerAbove' || action === 'layerBelow') {
        const sorted = [...(layersRef.current || [])].sort((a, b) => b.sortOrder - a.sortOrder);
        const idx = sorted.findIndex((l) => l.id === activeLayerRef.current?.id);
        const next = action === 'layerAbove' ? sorted[idx - 1] : idx === -1 ? undefined : sorted[idx + 1];
        if (next) onSelectLayer?.(next.id);
      } else if (action === 'eraser') {
        if (currentToolRef.current === 'eraser') handleSelectTool(touchEraserBackRef.current);
        else {
          if (isBrushTool(currentToolRef.current)) touchEraserBackRef.current = currentToolRef.current;
          handleSelectTool('eraser');
        }
      } else if (action === 'eyedropper') handleSelectTool('eyedropper');
      else if (action === 'grayscale') toggleGrayscaleView();
      warn(names[action], 1200);
    },
    onToggleFullscreen: () => {
      const next = toggleCanvasFullscreen();
      warn(next ? t.touchGestures.fullscreenEntered : t.touchGestures.fullscreenExited, 1800);
    },
    onTouchEyedropperChange: (state) => {
      setTouchEyedropper(state && { ...state, pickedColor: pickedColor(state.pickedColor, state.previousColor) });
    },
    onTouchEyedropperCommit: (hex) => {
      warn(`💧 ${t.subView.pickedColor} ${pickDrawingColor(hex)}`, 1400);
    },
    emitCursor,
    undo: () => handleScopedUndo(),
    redo: () => handleScopedRedo(),
    // Every tool change goes through handleSelectTool: it swaps in the brush tools' own settings
    setCurrentTool: (tool) => handleSelectTool(tool),
    // Holding Alt keeps the eyedropper until Alt is released; otherwise go back to the tool it came from
    eyedropperReturnTool: () => (altEyedropperBackRef.current ? null : toolBeforeEyedropperRef.current),
    onSelectLayer,
    onPickLayer: (clientX, clientY) => { void pickLayerUnder(clientX, clientY); },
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
  const deformCanvasPressRef = useRef<{
    down: React.PointerEvent<HTMLDivElement>;
    timer?: number;
    touchTapDeadline: number | null;
  } | null>(null);
  const clearDeformCanvasPress = useCallback(() => {
    const press = deformCanvasPressRef.current;
    window.clearTimeout(press?.timer);
    deformCanvasPressRef.current = null;
    return press;
  }, []);
  useLayoutEffect(() => {
    const cancelDeferredPress = () => {
      if (deformCanvasPressRef.current?.touchTapDeadline === null) clearDeformCanvasPress();
    };
    window.addEventListener('blur', cancelDeferredPress);
    return () => {
      window.removeEventListener('blur', cancelDeferredPress);
      cancelDeferredPress();
    };
  }, [canvas?.id, deformPinLayerId, deformAddPinMode, currentTool, activePluginToolKey, isCanvasPresented, clearDeformCanvasPress]);

  const deferDeformCanvasPress = (event: React.PointerEvent<HTMLDivElement>) => {
    const isTouch = event.pointerType === 'touch';
    const pending = deformCanvasPressRef.current;
    if (pending && pending.down.pointerId !== event.pointerId) {
      clearDeformCanvasPress();
      if (isTouch && pending.down.pointerType === 'touch' && pending.touchTapDeadline === null) {
        // Register the first pressure contact before the second enters the pinch recognizer.
        handlePointerDown(pending.down);
      }
      return false;
    }
    if (!deformPinLayerId || deformAddPinMode || event.button !== 0 || pointer.isSpacePressedRef.current ||
      currentTool === 'hand' || isPopupPointerBlocked() || toolCtx.canvasPick?.isOpen() ||
      (isTouch && (!event.isPrimary || pointer.hasActivePointer()))) return false;

    const pixelTool = isBrushTool(currentTool) || LIQUIFY_TOOLS.includes(currentTool) ||
      currentTool === 'bucket' || currentTool === 'paint_unfilled' || currentTool === 'gradient';
    if (pixelTool && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !isTouch) return false;
    if (!pixelTool && !activePluginTool && !SHAPE_TOOLS.includes(currentTool) &&
      currentTool !== 'vector_pen' && currentTool !== 'vector_eraser' &&
      !isTabletEraser(event.nativeEvent, true)) return false;
    const control = (event.target as Element | null)?.closest?.(
      '[data-deform-overlay-control], [data-tool-window], [data-transform-overlay], [data-canvas-resize-overlay], button, input, select, textarea, [contenteditable], [role="textbox"], [role="dialog"], [role="menu"]',
    );
    if (control && event.currentTarget.contains(control)) return false;

    const touchGestures = isTouch && !isPressureTouchAsStylus(event.nativeEvent) ? getTouchGestureSettings() : null;
    if (touchGestures && touchGestures.singleFingerMode !== 'draw') return false;

    const press: NonNullable<typeof deformCanvasPressRef.current> = {
      // React clears currentTarget after dispatch. Retain the original coordinates and native pressure sample.
      down: { ...event, currentTarget: event.currentTarget, preventDefault: () => {} },
      touchTapDeadline: touchGestures ? event.timeStamp + touchGestures.longPressDelayMs : null,
    };
    deformCanvasPressRef.current = press;
    // Finger drawing already waits for movement inside the touch gesture recognizer.
    if (touchGestures) return false;

    if (isTouch || event.pointerType === 'pen') event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    press.timer = window.setTimeout(() => {
      if (deformCanvasPressRef.current !== press) return;
      clearDeformCanvasPress();
      if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
      handlePointerDown(press.down);
    }, 550);
    return true;
  };

  const moveCanvasPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const press = deformCanvasPressRef.current;
    if (press?.down.pointerId === event.pointerId) {
      const touchGesture = press.touchTapDeadline !== null;
      const distance = Math.hypot(event.clientX - press.down.clientX, event.clientY - press.down.clientY);
      const moved = touchGesture ? distance > 10 : distance >= 5;
      if (moved) {
        clearDeformCanvasPress();
        if (!touchGesture && (event.buttons & 1)) handlePointerDown(press.down);
      } else if (!touchGesture) {
        updateBrushCursor(event.clientX, event.clientY);
        return;
      }
    }
    handlePointerMove(event);
  };

  const finishCanvasPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.type === 'pointerup') onboardingEvents.dispatchEvent(new Event('canvas-pointer-up'));
    autoActionPointersRef.current.delete(event.pointerId);
    const press = deformCanvasPressRef.current?.down.pointerId === event.pointerId ? clearDeformCanvasPress() : null;
    if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
    const shortTap = press && event.type === 'pointerup' &&
      (press.touchTapDeadline === null || event.timeStamp < press.touchTapDeadline);
    if (shortTap) setDeformSelectedPinId(null);
    if (press?.touchTapDeadline === null) return;
    // Retire a short finger tap without triggering the recognizer's paint-on-release path.
    const cancelTouchTap = press && (shortTap || event.type !== 'pointerup');
    handlePointerUp(cancelTouchTap ? { ...event, type: 'pointercancel' } : event);
  };
  // Canvas gestures skip active transforms. Capture taps here, including touches on box handles.
  const transformTapRef = useRef({
    starts: new Map<number, { x: number; y: number }>(),
    maxPointers: 0, startTime: 0, hasMoved: false, cancelled: false, initial: transformBox,
  });
  const trackTransformTap = (event: React.PointerEvent) => {
    if (event.pointerType !== 'touch' || (event.type === 'pointerdown' && isPressureTouchAsStylus(event.nativeEvent))) return;
    const tap = transformTapRef.current;
    const { pointerId, clientX: x, clientY: y } = event;
    if (event.type === 'pointerdown') {
      if ((event.target as Element).closest('button, select, input, textarea, [role="dialog"], [role="menu"]')) return;
      if (!tap.starts.size || event.isPrimary) {
        tap.starts.clear();
        tap.startTime = event.timeStamp;
        tap.maxPointers = 0;
        tap.hasMoved = tap.cancelled = false;
        tap.initial = transformBox;
      }
      tap.starts.set(pointerId, { x, y });
      // Discard any wobble from the first finger before the second landed.
      if (tap.starts.size === 2 && tap.maxPointers === 1) setTransformBox(tap.initial);
      tap.maxPointers = Math.max(tap.maxPointers, tap.starts.size);
      return;
    }
    const start = tap.starts.get(pointerId);
    if (!start) return;
    if (Math.hypot(x - start.x, y - start.y) > (tap.starts.size >= 2 ? 18 : 10)) tap.hasMoved = true;
    if (event.type === 'pointermove') return;
    if (event.type === 'pointercancel') tap.cancelled = true;
    tap.starts.delete(pointerId);
    if (tap.starts.size || tap.maxPointers < 2 || tap.maxPointers > 3) return;
    const fingers = multiFingerTapCount({
      maxPointers: tap.maxPointers, hasMoved: tap.hasMoved, cancelled: tap.cancelled,
      durationMs: event.timeStamp - tap.startTime,
      rapidTriggered: false, swipeTriggered: false, quickPinchTriggered: false,
    });
    const action = touchTapAction(fingers, getTouchGestureSettings());
    if (action === 'undo') handleScopedUndo();
    if (action === 'redo') handleScopedRedo();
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
      clearDeformCanvasPress();
      autoActionPointersRef.current.clear();
      setIsDesktopPopupOpen(false);
      setIsRadialMenuOpen(false);
      animProKeysRef.current.endScrub();
      animEngineRef.current?.pause();
      setImageDragOver(false);
    }, [pointer, clearDeformCanvasPress]),
  });

  const convertingRef = useRef(false);
  const convertInfiniteToFixed = async (rect?: WorldRect) => {
    if (!isInfiniteCanvas || convertingRef.current || canvasBusyLock.isLocked()) return;
    const frame = rect ?? frameStore.frame;
    const target = frame ?? layerManagerRef.current?.getContentBounds();
    if (!target) return warn(t.infiniteCanvas.empty);
    const padding = frame ? 0 : 64;
    if (Math.max(target.width, target.height) + padding * 2 > CANVAS_MAX_DIMENSION)
      return warn(t.infiniteCanvas.tooLarge, 4500);
    const { width, height, offsetX, offsetY } = computeConvertToFixedParams(target, padding);
    convertingRef.current = true;
    try { await handleResizeCanvas(width, height, offsetX, offsetY); }
    catch (error) { warn(error instanceof Error ? error.message : t.infiniteCanvas.failed, 4500); }
    finally { convertingRef.current = false; }
  };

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
    if (!canResizeCanvas) return warn(t.navbar.resizeNotYours, 3000);
    if (isInfiniteCanvas && !isOffline && !await atelierConfirm(t.infiniteCanvas.roomConfirm, { confirmLabel: t.infiniteCanvas.convert })) return;
    const sameSize = !isInfiniteCanvas && width === canvas.width && height === canvas.height;
    await projectAccessLocalRef.current?.flushEdits(); // waits for running undo steps too
    await settleHistory();
    if (canvasNowRef.current?.id !== canvas.id || canvasNowRef.current.canvasMode !== canvas.canvasMode) return;
    const back = await changeCanvasSize({ width, height, offsetX, offsetY, dpi, unit, convertToFixed: isInfiniteCanvas });
    if (isInfiniteCanvas && !isOffline) {
      scopedUndoRef.current.clear();
      updateUndoRedoState();
      return;
    }
    if (back && (!sameSize || offsetX || offsetY || (back.dpi !== undefined && back.dpi !== dpi) || (back.unit !== undefined && back.unit !== unit))) {
      scopedUndoRef.current.push({
        opId: `op_size_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: userRef.current?.id || user?.id || 'guest',
        layerId: '', opType: 'CANVAS_SIZE', beforeTiles: [], afterTiles: [], timestamp: Date.now(), canvasSize: back,
      });
      updateUndoRedoState();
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
    if (resizeRequest > 0) openResize();
  }, [resizeRequest]);

  // 多鏡頭 ↔ 分鏡表: a shot per cut, linked by the cut id
  const storyboardShotLinks = useMemo(() => {
    const out: Record<string, string> = {};
    for (const s of shotFolders) {
      const cutId = s.meta?.shot?.storyboardCutId;
      if (cutId && !out[cutId]) out[cutId] = s.id;
    }
    return out;
  }, [shotFolders]);

  const adjustmentInMainWindow = adjustmentEditor?.open && !adjustmentEditor.targetWindow;
  const toolDockSync = useRef({
    initialized: false,
    align: { dock: false, open: false },
    filters: { dock: false, open: false },
    celStudio: { dock: false, open: false },
    onion: { dock: false, open: false },
  });
  useEffect(() => {
    const previous = toolDockSync.current;
    const sync = (id: 'align' | 'filters' | 'onion' | 'celStudio', open: boolean, setOpen: (value: boolean) => void) => {
      const dock = dockLayout.panels[id].visible;
      const action = resolveToolDockSync({
        initialized: previous.initialized,
        prevDockVisible: previous[id].dock, dockVisible: dock,
        prevOpen: previous[id].open, open,
      });
      // Record the expected pair before notifying either side so the update cannot echo back.
      previous[id] = {
        dock: action.kind === 'set-dock' ? action.visible : dock,
        open: action.kind === 'set-open' ? action.open : open,
      };
      if (action.kind === 'set-open') setOpen(action.open);
      if (action.kind === 'set-dock') {
        if (action.visible) dockActions.show(id);
        else dockActions.hide(id);
      }
    };
    sync('align', alignOpen, setAlignOpen);
    sync('filters', filterMenuOpen || Boolean(adjustmentInMainWindow), (open) => {
      if (open) {
        if (!adjustmentInMainWindow) setFilterMenuOpen(true);
      } else {
        if (filterMenuOpen) closeFilters();
        if (adjustmentInMainWindow) closeAdjustmentDialog();
      }
    });
    sync('celStudio', studioOpen && isAnimationTimelineOpen, open => {
      if (open) setIsAnimationTimelineOpen(true);
      setStudioOpen(open);
    });
    sync('onion', lightWindowOpen && isAnimationTimelineOpen, (open) => {
      if (open) setIsAnimationTimelineOpen(true);
      setLightWindowOpen(open);
      if (!open) setLightCanvasDragMode(false);
    });
    previous.initialized = true;
  }, [
    dockLayout.panels.align.visible, dockLayout.panels.filters.visible, dockLayout.panels.onion.visible, dockLayout.panels.celStudio.visible, studioOpen,
    alignOpen, filterMenuOpen, adjustmentInMainWindow, lightWindowOpen, isAnimationTimelineOpen,
  ]);

  // Every hook must run before this return: the canvas can arrive after the first render.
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
      createLayerFromUser(nextGroupName(layers, t.layers.defaultGroupName), 'normal', 'group', activeLayer?.id || null, inAnimation ? undefined : null);
    } else if (type === 'vector') {
      const n = layers.filter((l) => l.layerType === 'vector').length + 1;
      createLayerFromUser(t.layers.defaultVectorName.replace('{n}', String(n)), 'normal', 'vector', activeLayer?.id || null);
    } else {
      const n = layers.filter((l) => l.layerType !== 'vector' && l.layerType !== 'group').length + 1;
      createLayerFromUser(t.layers.defaultRasterName.replace('{n}', String(n)), 'normal', 'raster', activeLayer?.id || null);
    }
  };

  const applyMaterialItem = async (listed: MaterialItem) => {
    const item = await wholeMaterial(listed);
    if (!item) {
      warn(t.materials.imageMissing, 4000);
      return;
    }
    const p = item.payload;
    if (p.kind === 'image') {
      if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = p.dataUrl;
      });
      if (!img || !img.naturalWidth) return;
      const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight, 1);
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(img.naturalWidth * scale));
      off.height = Math.max(1, Math.round(img.naturalHeight * scale));
      off.getContext('2d')?.drawImage(img, 0, 0, off.width, off.height);
      const created = await onCreateLayer?.(item.name, 'normal', 'raster', activeLayerRef.current?.id ?? null);
      if (!created || !(await waitForLayerItem(created.id))) return;
      await stampImportedImage(created, off, Math.round((canvas.width - off.width) / 2), Math.round((canvas.height - off.height) / 2));
      return;
    }
    if (p.kind === 'texture') {
      if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
      const off = renderProceduralTextureCanvas(p.pattern, canvas.width, canvas.height);
      const blend = p.pattern === 'watercolor_paper' ? 'multiply' : 'normal';
      const created = await onCreateLayer?.(item.name, blend, 'raster', activeLayerRef.current?.id ?? null);
      if (!created || !(await waitForLayerItem(created.id))) return;
      await stampImportedImage(created, off, 0, 0);
      return;
    }
    if (p.kind === 'brush') {
      if (p.suggestedColor) handleBrushPropsChange({ color: p.suggestedColor, isEraser: false });
      handleSelectTool('brush');
      // Everything painted on its new layer turns to that foil
      if (p.materialPreset && p.materialPreset !== 'matte') await foilLayer.add(materialLayerFoil(p.materialPreset, p.suggestedColor));
      return;
    }
    if (p.kind === 'gradient') {
      setGradientConfig({
        ...gradientConfig,
        stops: p.stops.map((s, idx) => ({
          id: `mat_stop_${idx}`,
          offset: Math.max(0, Math.min(1, s.pos)),
          colorSource: 'custom',
          color: s.color,
          opacity: 1,
        })),
      });
      handleSelectTool('gradient');
      return;
    }
    if (p.kind === 'model3d') {
      let createdId: string | null = null;
      scene3dStore.update((d) => {
        if (p.mannequin) {
          const obj = createMannequin([0, 0, -4], item.name);
          d.objects.push(obj);
          createdId = obj.id;
        } else if (p.prop) {
          const obj = createProp(p.prop, [0, 0, -3.5], item.name);
          if (p.color) obj.color = p.color;
          d.objects.push(obj);
          createdId = obj.id;
        } else if (p.modelHash) {
          const obj = {
            id: newObjectId(),
            kind: 'model' as const,
            name: item.name,
            modelHash: p.modelHash,
            modelFormat: p.modelFormat ?? ('glb' as const),
            position: [0, 0, -4] as [number, number, number],
            rotation: [0, 0, 0] as [number, number, number],
            scale: [1, 1, 1] as [number, number, number],
            color: p.color ?? '#c8ccd4',
            visible: true,
          };
          d.objects.push(obj);
          createdId = obj.id;
        }
        d.overlay.visible = true;
        if (d.overlay.opacity < 0.85) d.overlay.opacity = 1;
      });
      if (createdId) scene3dStore.setSelectedObjectId(createdId);
      dockActions.show('reference3d');
      handleSelectTool('object_select');
      return;
    }
    if (p.kind === 'pose3d') {
      scene3dStore.update((d) => {
        const selId = scene3dStore.getSelectedObjectId();
        let target = d.objects.find((o) => o.id === selId && o.kind === 'mannequin')
          ?? d.objects.find((o) => o.kind === 'mannequin');
        if (!target) {
          target = createMannequin([0, 0, -4]);
          d.objects.push(target);
        }
        target.pose = JSON.parse(JSON.stringify(p.pose));
        d.overlay.visible = true;
      });
      dockActions.show('reference3d');
      return;
    }
    if (p.kind === 'panorama') {
      scene3dStore.update((d) => {
        if (p.imageDataUrl) {
          d.light.ambient.mode = 'image';
          d.light.ambient.imageDataUrl = p.imageDataUrl;
        } else if (p.preset) {
          d.light.ambient.mode = 'preset';
          d.light.ambient.preset = p.preset;
        }
      });
      dockActions.show('reference3d');
    }
  };

  const registerCurrentLayerToMaterials = async () => {
    const layer = activeLayerRef.current;
    if (!layer || !layerManagerRef.current) return;
    const cropped = await layerManagerRef.current.readLayerCroppedPixelsAsync(layer.id);
    if (!cropped || cropped.width <= 0 || cropped.height <= 0) return;
    const src = document.createElement('canvas');
    src.width = cropped.width;
    src.height = cropped.height;
    src.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(cropped.data), cropped.width, cropped.height), 0, 0);
    const thumb = document.createElement('canvas');
    const maxSide = 512;
    const scale = Math.min(1, maxSide / Math.max(cropped.width, cropped.height));
    thumb.width = Math.max(1, Math.round(cropped.width * scale));
    thumb.height = Math.max(1, Math.round(cropped.height * scale));
    thumb.getContext('2d')?.drawImage(src, 0, 0, thumb.width, thumb.height);
    const dataUrl = thumb.toDataURL('image/png');
    materialLibraryStore.addItem({
      name: layer.name || t.materials.catImage,
      category: 'image',
      folderId: 'user_custom',
      tags: [t.materials.catImage],
      thumbnail: dataUrl,
      payload: { kind: 'image', dataUrl },
    });
  };

  const registerCurrentBrushToMaterials = () => {
    const colorHex = brushProps.color || '#f5c542';
    const thumb = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><path d="M18 66 C34 26 58 70 78 30" fill="none" stroke="${colorHex}" stroke-width="14" stroke-linecap="round"/></svg>`)}`;
    materialLibraryStore.addItem({
      name: `${t.materials.catBrush} (${colorHex})`,
      category: 'brush',
      folderId: 'user_custom',
      tags: [t.materials.catBrush],
      thumbnail: thumb,
      payload: {
        kind: 'brush',
        suggestedColor: colorHex,
      },
    });
  };

  const registerCurrent3DPoseToMaterials = () => {
    const sc = scene3dStore.get();
    const selId = scene3dStore.getSelectedObjectId();
    const man = sc.objects.find((o) => o.id === selId && o.kind === 'mannequin')
      ?? sc.objects.find((o) => o.kind === 'mannequin');
    if (!man?.pose) return;
    const thumb = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="24" r="8" fill="#a5b4fc"/><path d="M48 34v24M48 40l16 8M48 40l-16 8M48 58l-10 22M48 58l10 22" stroke="#e0e7ff" stroke-width="5" stroke-linecap="round"/></svg>`)}`;
    materialLibraryStore.addItem({
      name: `${man.name} - ${t.materials.cat3DPose}`,
      category: 'pose3d',
      folderId: 'user_custom',
      tags: ['3D', t.materials.cat3DPose],
      thumbnail: thumb,
      payload: { kind: 'pose3d', pose: JSON.parse(JSON.stringify(man.pose)) },
    });
  };

  const bake3DKeyframesToTrack = asOneStep(async (): Promise<boolean> => {
    const baseScene = scene3dStore.get();
    const kfs = baseScene.keyframes;
    if (!kfs || kfs.length === 0 || !onCreateLayer || canvasBusyLock.isLocked()) return false;
    const sorted = [...kfs].sort((a, b) => a.frame - b.frame);
    const startF = Math.max(0, Math.round(sorted[0].frame));
    const endF = Math.max(startF, Math.min(startF + 240, Math.round(sorted[sorted.length - 1].frame)));
    const total = endF - startF + 1;
    const busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 2, detail: `0/${total}`, timeoutMs: 120_000 });
    try {
      const name = `${t.reference3d.layerName} 3D`;
      const folder = await createBakedTrack(name, true);
      if (!folder) return false;
      let prevId = folder.id;
      for (let f = startF; f <= endF; f++) {
        busy.update({ progress: Math.round(((f - startF + 0.5) / total) * 95) + 2, detail: `${f - startF + 1}/${total}` });
        const evalScene = evaluateScene3DAtFrame(baseScene, f);
        const { lens } = evalScene.camera;
        const picture = await renderScenePicture({
          scene: evalScene,
          lens,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
          outWidth: canvas.width,
          outHeight: canvas.height,
          style: evalScene.overlay.style,
        });
        const created = await writeBakedCel(folder.id, prevId, String(f - startF + 1), 1, picture, name);
        if (!created) return false;
        prevId = created.id;
      }
      setIsAnimationTimelineOpen(true);
      return true;
    } finally {
      busy.release();
    }
  });

  const alignDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.align.place !== 'float');
  const filterDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.filters.place !== 'float');
  const studioDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.celStudio.place !== 'float');
  const onionDocked = !isTouchCanvasMode && (!floatsAllowed || dockLayout.panels.onion.place !== 'float');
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
                infiniteMode={isInfiniteCanvas}
                contentBounds={navigatorBounds}
                readContentBounds={isInfiniteCanvas ? readContentBounds : undefined}
                onJumpToOrigin={jumpToOrigin}
                onFitContent={() => fitViewport(true)}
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
            onActivateCanvasEyedropper={() => handleSelectTool('eyedropper')} embedded />
          {/* A sheet shows one panel at a time: there the history and the swatches stay with the wheel */}
          {!showDesktopDocks && (
            <div className="mt-2 flex flex-col gap-2">
              <ColorHistoryPanel brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange} onChange={recordSwatchChange} inline />
              <SwatchesPanel brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange} onChange={recordSwatchChange} canvasOwnerId={canvas.ownerId} inline />
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'swatches',
      title: getPanelDisplayTitle('swatches', t),
      icon: renderPanelIcon('swatches'),
      render: () => <SwatchesPanel brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange} onChange={recordSwatchChange} canvasOwnerId={canvas.ownerId} />,
    },
    {
      id: 'colorHistory',
      title: getPanelDisplayTitle('colorHistory', t),
      icon: renderPanelIcon('colorHistory'),
      render: () => <ColorHistoryPanel brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange} onChange={recordSwatchChange} />,
    },
    {
      id: 'subView',
      title: getPanelDisplayTitle('subView', t),
      icon: renderPanelIcon('subView'),
      render: () => (
        <Suspense fallback={null}>
          <SubViewPanel
            embedded
            canvasOwnerId={canvas.ownerId}
            canvasId={canvas.id}
            getViewportContext={() => {
              const vp = viewportRef.current?.getState();
              const box = containerRef.current?.getBoundingClientRect();
              return {
                viewport: vp ? { x: vp.panX, y: vp.panY, zoom: vp.zoom, rotation: vp.rotation } : { x: 0, y: 0, zoom: 1 },
                viewW: box?.width ?? 1000,
                viewH: box?.height ?? 700,
              };
            }}
            canPopout={chrome.showPopoutPanels}
            isTouchMode={isTouchCanvasMode || isPhone}
            onCloseMobileSheet={() => setMobileSheet((curr) => (curr === 'subView' ? null : curr))}
            onPickColor={pickDrawingColor}
          />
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
          currentBrushProps={brushProps} selectedBrushId={selectedBrushId} onApplyPreset={handleApplyPreset}
          activeGradientConfig={currentTool === 'gradient' ? gradientConfig : undefined} />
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
              <MobileBrushSliders size={sizeValue} onSize={setSizeValue} opacity={brushProps.opacity} color={brushProps.color}
                onOpacity={(opacity) => handleBrushPropsChange({ opacity })} onSizeDrag={setSizeDragging} onOpacityDrag={setOpacityDragging} />
              {renderToolOptions(true)}
            </>
          )}
          {currentTool === 'object_select' ? (!isTouchCanvasMode && renderToolOptions(true)) : currentTool === 'ruler' ? (
            <RulerToolPropertiesPanel
              canvasWidth={canvas?.width ?? 2048}
              canvasHeight={canvas?.height ?? 2048}
              onOpenFullRulerModal={() => setIsRulerModalOpen(true)}
              onOpen3DPanel={() => dockActions.show('reference3d')}
            />
          ) : (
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
            gradientConfig={gradientConfig}
            onChangeGradientConfig={setGradientConfig}
            bucketMode={bucketMode}
            bucketReference={bucketReference}
            onChangeBucketReference={handleBucketReferenceChange}
            bucketTolerance={bucketTolerance}
            onChangeBucketTolerance={setBucketTolerance}
            bucketExpand={bucketExpand}
            onChangeBucketExpand={setBucketExpand}
            bucketGap={bucketGap}
            onChangeBucketGap={setBucketGap}
            onSmartFillMode={handleSmartFillModeChange}
            layers={layers}
            smartFillReference={smartFillReference}
            onChangeSmartFillReference={setSmartFillReference}
            markedReferenceCount={fill.referenceLayerIds.filter((id) => layers.some((l) => l.id === id)).length}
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
            shapePolygonSides={shapePolygonSides}
            onChangeShapePolygonSides={setShapePolygonSides}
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
          )}
          {isBrushTool(currentTool) && (
            <>
              {!isPhone && (
                <button type="button" onClick={() => setIsBrushSettingsOpen(true)}
                  className="mt-2 w-full rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-2 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-600/30">
                  {t.studio.brushDetailSettings}
                </button>
              )}
            </>
          )}
        </div>
      ),
    },
    {
      id: 'layerProps',
      title: getPanelDisplayTitle('layerProps', t),
      icon: renderPanelIcon('layerProps'),
      render: () => (
        <LayerPropertiesDock
          key={canvas.id}
          layers={layers}
          activeLayerId={activeLayer?.id ?? null}
          isOffline={isOffline}
          readOnly={isCanvasViewer}
          userId={user?.id}
          localLayerColors={localLayerColors}
          onChangeLocalLayerColor={(id: string, config: LayerColorMeta | null | undefined) => setColorPreferences((prev) => ({
            ...prev, values: { ...prev.values, localLayerColors: updateColorOverrides(prev.values.localLayerColors, [id], config) },
          }))}
          onUpdateLayerProps={updateLayerPropsFromPanel}
          onPreviewLayerEffects={(layerId, effects) => layerManagerRef.current?.setLayerEffectsPreview(layerId, effects)}
          onBakeScreentone={(layerId, params) => handleBakeScreentone(layerId, params)}
          onEditAdjustmentLayer={(id) => openAdjustmentDialog(id, dialogPopoutWindow())}
          selectedLayerIds={selectedLayerIds}
          onTurnLight={turnLayerLight}
          onApplyLayerStyle={(ids, effects) => void applyLayerStyle(ids, effects)}
        />
      ),
    },
    {
      id: 'layers',
      title: getPanelDisplayTitle('layers', t),
      icon: renderPanelIcon('layers'),
      badge: activeLayer ? <span className="ml-1 truncate text-[10px] font-normal text-neutral-400">{activeLayer.name}</span> : undefined,
      render: () => (
        <LayerPanel
          onClearLayer={(targetLayerId) => clearActiveLayerWithUndo({ targetLayerId })}
          hasSelection={hasSelectionState}
          key={canvas.id}
          layers={shotLayers}
          canvasWidth={canvas.width}
          canvasHeight={canvas.height}
          activeLayerId={activeLayer?.id || null}
          referenceLayerIds={fill.referenceLayerIds}
          onToggleReferenceLayer={fill.toggleReferenceLayer}
          subscribeThumbnails={subscribeThumbnails}
          getThumbnailsSnapshot={getThumbnailsSnapshot}
          onRequestThumbnail={isEngineReady && isCanvasPresented ? requestLayerPanelThumbnail : undefined}
          onSelectLayer={(id) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) onSelectLayer?.(id); }}
          onCreateLayer={onCreateLayer ? createLayerFromUser : (() => {})}
          onCreateRaster={() => createLayerFromDock('raster')}
          onCreateVector={() => createLayerFromDock('vector')}
          onCreateGroup={() => createLayerFromDock('group')}
          onCreateAnimationFolder={() => void createAnimationFolder()}
          onDropLayersToTimeline={celWorkflow.dropLayersToTimeline}
          onConvertLayers={canCreateAnimFolder ? ids => setLayerWorkflow({ kind: 'convert', ids }) : undefined}
          onBatchRename={isCanvasViewer || (isGuest && !isP2PRoomActive) ? undefined : openBatchRename}
          onConvertToAnimationFolder={(id) => void convertGroupToAnimationFolder(id)}
          onCreate3DLayer={() => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void create3DLayer(); }}
          onToggle3DLayerExport={(layer) => { if (!canvasBusyLock.isLocked()) void toggle3DLayerExport(layer); }}
          onRasterize3DLayer={(layer) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void rasterize3DLayer(layer); }}
          onSplit3DLayer={(layer) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void split3DToLayers(layer); }}
          onOpen3DPanel={() => openPanelOrDrawer('reference3d')}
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
          onReorderLayer={reorderShownLayers}
          onMoveLayersToGroup={moveLayersToGroup}
          onReorderMultipleLayers={reorderMultipleLayers}
          onMoveDenied={(reason) => warn(reason === 'folder' ? t.layers.cannotAddToFolder : t.layers.cannotMoveOthers)}
          onUpdateLayerProps={updateLayerPropsFromPanel}
          localVisibility={localVisibility}
          onToggleLocalVisibility={toggleLocalVisibility}
          onAddMask={(id) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void trackAutoActionEdit(addLayerMask(id)); }}
          onConvertCel={convertStudioCel}
          onMergeLayers={mergeLayersFromUser}
          onOpenAlign={openAlign}
          onSplitByColor={openSplitByColor}
          liveMenuItems={liveLayers.menuItems}
          selectedLayerIds={selectedLayerIds}
          onSelectedLayerIdsChange={setSelectedLayerIds}
          onGroupLayers={(ids) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) void trackAutoActionEdit(groupLayers(ids)); }}
          onCopyLayers={copyLayers}
          onPasteLayerStyle={(ids, effects) => void applyLayerStyle(ids, effects)}
          onPasteLayers={() => { if (!canvasBusyLock.isLocked()) void pasteLayers(); }}
          onDuplicateLayers={duplicateLayersFromUser}
          onImportMedia={openMediaImportPicker}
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
          layerCompsSlot={(
            <LayerCompsPopover
              canvasId={canvas.id}
              layers={layers}
              canChange={canManageLayer}
              disabled={isCanvasViewer}
              onApply={async (patches) => {
                // One undo step for the whole comp (each layer's props before / after, grouped)
                const groupId = `op_layer_comp_${crypto.randomUUID()}`;
                const userId = userRef.current?.id || user?.id || 'guest';
                const applied = await Promise.all(patches.map(async (patch) => {
                  const layer = layersRef.current.find((entry) => entry.id === patch.layerId);
                  if (!layer || !canManageLayer(layer)) return null;
                  const after = patch.props as LayerPropsSnapshot;
                  const before: LayerPropsSnapshot = {};
                  if (after.isVisible !== undefined) before.isVisible = layer.isVisible;
                  if (after.opacity !== undefined) before.opacity = layer.opacity;
                  if (after.blendMode !== undefined) before.blendMode = layer.blendMode;
                  if (after.meta !== undefined) before.meta = layer.meta ?? null;
                  return await applyLayerProps(layer.id, after) ? { layerId: layer.id, before, after } : null;
                }));
                for (const done of applied) {
                  if (!done) continue;
                  scopedUndoRef.current.push({
                    opId: crypto.randomUUID(), opType: 'LAYER_PROPS', userId, layerId: done.layerId, groupId,
                    beforeTiles: [], afterTiles: [], propsBefore: done.before, propsAfter: done.after,
                    timestamp: Date.now(), desc: t.layerComps.title,
                  });
                }
                updateUndoRedoState();
              }}
              onExportAll={async (comps) => {
                const access = projectAccessLocalRef.current;
                if (!access) throw new Error('Layers are not ready');
                if (!await confirm3DExport(layersRef.current, 'flat', t)) return false;
                const blob = await exportLayerCompsZip({
                  comps, readLayers: () => access.readLayers(), width: canvas.width, height: canvas.height,
                  bgColor: canvas.bgColor || '#FFFFFF', stem: canvas.title || 'lumina',
                });
                const { ExportEngine } = await import('../engine/ExportEngine');
                return (await ExportEngine.saveExportBlob(blob, `${sanitizeFileNameSegment(canvas.title || 'lumina') || 'lumina'}_comps.zip`, { extension: 'zip', filterName: 'ZIP', title: t.layerComps.exportAll })).saved;
              }}
            />
          )}
          paperTextureActiveLabel={isPaperTextureVisible(paperTexture) ? t.paperTexture.activeBadge : null}
          onTogglePaperVisible={() => {
            const visible = !paperVisible;
            setColorPreferences(prev => ({ ...prev, values: { ...prev.values, paperVisible: visible } }));
            if (isOffline) {
              savePaperVisibility(canvas.id, visible);
              onCanvasDirty?.(canvas.id);
              void OfflineSessionStore.updateCanvas(canvas.id, { paperVisible: visible }).catch(error =>
                console.warn('[canvas] Could not save paper visibility', error));
            }
          }}
          localPaperColor={localPaperColor}
          onChangePaperColor={changePaperColor}
          paletteColorMode={isOffline ? 'shared' : paletteColorMode}
          onChangePaletteColorMode={setPaletteColorMode}
          localPaletteColors={localPaletteColors}
          onChangeLocalPaletteColor={(ids: string[], color: string | null | undefined) => setColorPreferences((prev) => ({
            ...prev, values: { ...prev.values, localPaletteColors: updateColorOverrides(prev.values.localPaletteColors, ids, color) },
          }))}
          localLayerColors={localLayerColors}
          onOpenProperties={() => openPanelOrDrawer('layerProps')}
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
      id: 'valuePicker',
      title: getPanelDisplayTitle('valuePicker', t),
      icon: renderPanelIcon('valuePicker'),
      render: () => (
        <ValuePickerPanel
          brushProps={brushProps}
          onUpdateBrushProps={handleBrushPropsChange}
          onSwatchChange={recordSwatchChange}
          onEyedropper={() => handleSelectTool('eyedropper')}
        />
      ),
    },
    {
      id: 'reference3d',
      title: getPanelDisplayTitle('reference3d', t),
      icon: renderPanelIcon('reference3d'),
      render: () => (
        <Reference3DPanel
          canvasWidth={canvas.width}
          canvasHeight={canvas.height}
          brushColor={brushProps.color || '#f5c542'}
          active3DLayerName={activeLayer?.layerType === 'scene3d' ? activeLayer.name : null}
          onCreate3DLayer={async () => {
            if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
            await create3DLayer({ openPanel: false });
          }}
          onSplit3DLayers={async () => {
            if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
            await split3DToLayers(activeLayer?.layerType === 'scene3d' ? activeLayer : null);
          }}
          onPickBrushColor={(hex) => {
            handleBrushPropsChange({ color: hex, isEraser: false });
            recordUsedColor(hex);
          }}
          onOpenMaterials={() => dockActions.show('materials')}
          readActiveLayer={() => (activeLayerRef.current ? layerManagerRef.current?.layerToCanvas(activeLayerRef.current.id) ?? null : null)}
          onRasterize={async (picture, name) => {
            if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
            const created = await onCreateLayer?.(name, 'normal', 'raster', activeLayerRef.current?.id ?? null);
            if (!created || !(await waitForLayerItem(created.id))) return;
            await stampImportedImage(created, picture, 0, 0);
          }}
        />
      ),
    },
    {
      id: 'materials',
      title: getPanelDisplayTitle('materials', t),
      icon: renderPanelIcon('materials'),
      render: () => (
        <MaterialLibraryPanel
          onApplyMaterial={applyMaterialItem}
          onRegisterCurrentLayer={registerCurrentLayerToMaterials}
          onRegisterCurrentBrush={registerCurrentBrushToMaterials}
          onRegisterCurrent3DPose={registerCurrent3DPoseToMaterials}
        />
      ),
    },
    {
      id: 'info',
      title: getPanelDisplayTitle('info', t),
      icon: renderPanelIcon('info'),
      render: () => (
        <InfoPanel createdAt={canvas.createdAt} updatedAt={canvas.updatedAt} layers={layers}
          canvasId={canvas.id} canvasWidth={canvas.width} canvasHeight={canvas.height} dpi={canvas.dpi}
          userId={user?.id ?? null} isOffline={isOffline} onRefreshMemory={syncMemoryTelemetry} />
      ),
    },
  ];
  const createShotsFromStoryboard = asOneStep(async (project: ReturnType<typeof planStoryboardToMultiShotProject>) => {
    if (!canvas || !canEditShots || !onCreateLayer || autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    const pending = project.shots.filter(shot => !storyboardShotLinks[shot.cutId]).map(shot => ({
      id: shot.cutId, title: shot.name, sceneNumber: shot.sceneNumber, cutNumber: shot.shot.number,
      actionNotes: shot.notes, durationFrames: shot.durationFrames, colorTag: shot.shot.color,
    }));
    if (!pending.length) return;
    // The cuts are timed in frames of the storyboard's own rate
    const fps = project.fps;
    /** A track as long as the cut, ready to draw on */
    const addTrack = async (cut: (typeof pending)[number], shotId: string, onTop?: LayerModel) => {
      const folder = await createLayerWithUndo(t.animation.newTrack, 'normal', 'group', onTop?.id, shotId,
        { meta: { animation: { fps, holdLast: true, length: Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(cut.durationFrames) || 1)) } }, select: false, ...(onTop ? {} : { belowLayerId: shotId }) });
      if (folder) await createLayerWithUndo('1', 'normal', 'raster', folder.id, folder.id, { select: false });
    };
    const metaFor = (cut: (typeof pending)[number]): ShotMeta => ({
      storyboardCutId: cut.id,
      ...([cut.sceneNumber, cut.cutNumber].filter(Boolean).join('-') ? { number: [cut.sceneNumber, cut.cutNumber].filter(Boolean).join('-').slice(0, SHOT_NUMBER_MAX) } : {}),
      ...(cut.colorTag ? { color: cut.colorTag } : {}),
      ...(cut.actionNotes ? { note: cut.actionNotes.slice(0, SHOT_NOTE_MAX) } : {}),
    });
    const nameFor = (cut: (typeof pending)[number], n: number) => (cut.title || cut.cutNumber || shotName(n)).slice(0, 80);
    let made = 0;
    let firstId: string | null = null;
    // The picture drawn so far becomes the first cut's shot
    if (!shotFoldersOf(layersRef.current).length) {
      const top = layersRef.current.filter((l) => !l.parentId && l.layerType !== 'mask').map((l) => l.id);
      if (top.length) {
        const cut = pending.shift()!;
        const shot = await trackAutoActionEdit(groupLayers(top, { name: nameFor(cut, 1), meta: { shot: metaFor(cut) } }));
        if (shot) {
          made += 1;
          firstId = shot.id;
          const inside = layersInShot(layersRef.current, shot.id);
          if (!inside.some((l) => l.meta?.animation)) {
            await addTrack(cut, shot.id, inside.filter((l) => l.parentId === shot.id && l.layerType !== 'mask').sort((a, b) => b.sortOrder - a.sortOrder)[0]);
          }
        }
      }
    }
    for (const cut of pending) {
      const all = layersRef.current;
      const shots = shotFoldersOf(all);
      const last = shots[shots.length - 1];
      const bottom = last ? layersInShot(all, last.id).filter((l) => shotOfLayer(all, l.id) === last.id).sort((a, b) => a.sortOrder - b.sortOrder)[0] : null;
      const shot = await trackAutoActionEdit(createLayerWithUndo(nameFor(cut, shots.length + 1), 'normal', 'group', undefined, null,
        { meta: { shot: metaFor(cut) }, select: false, ...(bottom ? { belowLayerId: bottom.id } : {}) }));
      if (!shot) continue;
      made += 1;
      firstId ??= shot.id;
      await addTrack(cut, shot.id);
    }
    if (firstId) switchShot(firstId);
    warn(t.shots.madeFromStoryboard.replace('{n}', String(made)), 3000);
  });

  // 多鏡頭 ↔ 一般 .lumina
  const exportShotAsLumina = async (shotId: string) => {
    const access = projectAccessLocalRef.current;
    const shot = layersRef.current.find((l) => l.id === shotId);
    if (!access || !canvas || !shot) return;
    try {
      await access.flushEdits?.();
      const { packShotAsLumina } = await import('../engine/shotInterop');
      const blob = await packShotAsLumina({ canvas, layers: layersRef.current, shotId, readLayers: () => access.readLayers() });
      const index = shotFoldersOf(layersRef.current).findIndex((s) => s.id === shotId);
      const stem = `${sanitizeFileNameSegment(canvas.title || 'lumina') || 'lumina'}_${sanitizeFileNameSegment(shotLabel(shot, index)) || index + 1}`;
      const { ExportEngine } = await import('../engine/ExportEngine');
      await ExportEngine.saveExportBlob(blob, `${stem}.lumina`, { extension: 'lumina', filterName: 'Lumina Drift Project', title: t.shots.exportLumina });
    } catch (err) {
      warn(err instanceof Error ? err.message : String(err), 4000);
    }
  };
  /** Puts a shot (with everything in it) right after `afterId` in the strip, or at the end */
  const moveShotToEnd = async (shotId: string, afterId?: string) => {
    const all = tidyLayerModels(layersRef.current).layers.filter((l) => l.layerType !== 'mask');
    const shots = soloFoldersOf(all);
    const last = (afterId && shots.find((s) => s.id === afterId)) || shots[shots.length - 1];
    if (!last || last.id === shotId) return;
    const descending = [...all].sort((a, b) => b.sortOrder - a.sortOrder);
    const block = descending.filter((l) => shotOfLayer(all, l.id) === shotId);
    const rest = descending.filter((l) => shotOfLayer(all, l.id) !== shotId);
    const lastBlock = rest.filter((l) => shotOfLayer(all, l.id) === last.id);
    rest.splice(rest.indexOf(lastBlock[lastBlock.length - 1]) + 1, 0, ...block);
    await Promise.resolve(onReorderLayer?.(shotId, 0, [...rest].reverse().map((l) => l.id)));
  };
  const duplicateShot = asOneStep(async (shotId: string) => {
    const shot = layersRef.current.find((l) => l.id === shotId);
    if (!shot || !canEditShots || autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    try {
      const clip = await snapshotCopiedLayers([shotId]);
      if (!clip?.items.length) return;
      const top = clip.items[0];
      const { storyboardCutId: _link, folderKey: _folder, ...shotMeta } = shot.meta?.shot ?? {};
      top.model = { ...top.model, name: t.shots.copyName.replace('{name}', shot.name).slice(0, 80), meta: { ...(top.model.meta ?? {}), ...(shot.meta?.shot ? { shot: shotMeta } : {}) } };
      const first = soloFoldersOf(layersRef.current)[0];
      const created = await trackAutoActionEdit(pasteCopiedLayers(clip, undefined, { above: first?.id ?? null, parentId: null, keepNames: true }));
      if (!created) return;
      await moveShotToEnd(created, shotId);
      switchShot(created);
    } catch (err) {
      warn(err instanceof Error ? err.message : String(err), 4000);
    }
  });
  duplicateShotRef.current = duplicateShot;
  const importLuminaAsShot = () => {
    if (!canvas || !canEditShots || canvasBusyLock.isLocked()) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = pickable('.lumina') ?? '';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const { LuminaProjectEngine } = await import('../engine/LuminaProjectEngine');
        const { isShotProjectJson } = await import('../engine/shotProjectFile');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const project = await LuminaProjectEngine.unpackProject(bytes);
        if (isShotProjectJson(project.meta) || shotFoldersOf(project.layers).length) {
          warn(t.shots.importNotLumina, 4000);
          return;
        }
        const src = project.meta.canvas;
        let mode: 'center' | 'fit' = 'center';
        if (src.width !== canvas.width || src.height !== canvas.height) {
          const fit = await atelierConfirm(
            t.shots.importSizeAsk.replace('{src}', `${src.width}×${src.height}`).replace('{dst}', `${canvas.width}×${canvas.height}`),
            { title: t.shots.importSizeTitle, confirmLabel: t.shots.importScale, cancelLabel: t.shots.importCenter },
          );
          mode = fit ? 'fit' : 'center';
        }
        const name = (file.name.replace(/\.lumina$/i, '') || src.title || '').slice(0, 80) || shotName(shotFoldersOf(layersRef.current).length + 1);
        const { luminaAsShotClipboard } = await import('../engine/shotInterop');
        const now = Date.now();
        const clip = await luminaAsShotClipboard({
          project, width: canvas.width, height: canvas.height, mode, name, shot: {},
          shotModel: {
            id: 'shot', canvasId: canvas.id, parentId: null, name, layerType: 'group', blendMode: 'normal', opacity: 1, isVisible: true,
            isLocked: false, alphaLocked: false, clipToBelow: false, sortOrder: 0, ownerId: null, aclMode: 'owner_only', isPublic: false,
            createdAt: now, updatedAt: now, meta: {},
          } as unknown as LayerModel,
        });
        const top = shotFoldersOf(layersRef.current)[0];
        const created = await pasteCopiedLayers(clip, undefined, { above: top?.id ?? null, parentId: null, keepNames: true });
        if (!created) return;
        await moveShotToEnd(created);
        switchShot(created);
        warn(t.shots.imported.replace('{name}', name), 3000);
      } catch (err) {
        warn(err instanceof Error ? err.message : String(err), 4000);
      }
    };
    input.click();
  };
  panelDefs.push({
    id: 'shots', title: getPanelDisplayTitle('shots', t), icon: renderPanelIcon('shots'),
    render: () => (
      <ShotStripPanel shots={shotFolders} currentId={currentShotId} framesOf={(id) => shotFrames.get(id) ?? 0} thumbSource={shotThumbSource} selfId={user?.id ?? null}
        filmPlaying={filmPlaying} onPlayFilm={playFilm}
        onImportLumina={importLuminaAsShot} onExportLumina={(id) => void exportShotAsLumina(id)} onDuplicate={(id) => void duplicateShot(id)}
        canEdit={canEditShots} onSelect={switchShot} onConvert={() => void convertToShots()} onAdd={() => void addShot()}
        onDelete={(id) => deleteLayerFromUser(id)} onMove={(id, dir) => void moveShot(id, dir)}
        onReorder={(id, toIndex) => void reorderShot(id, toIndex)}
        onRename={(id, name) => updateLayerPropsFromPanel(id, { name })} onUpdateShot={updateShotMeta} />
    ),
  });
  if (studioDocked && studioOpen && isAnimationTimelineOpen) panelDefs.push({
    id: 'celStudio', title: getPanelDisplayTitle('celStudio', t), icon: renderPanelIcon('celStudio'),
    onClose: () => setStudioOpen(false), render: () => <ToolDockSlot host={toolDockHosts.celStudio} />,
  });
  if (onionDocked && lightWindowOpen && isAnimationTimelineOpen) panelDefs.push({
    id: 'onion', title: getPanelDisplayTitle('onion', t), icon: renderPanelIcon('onion'),
    onClose: () => { setLightWindowOpen(false); setLightCanvasDragMode(false); },
    render: () => <ToolDockSlot host={toolDockHosts.onion} />,
  });
  if (alignDocked && alignOpen) panelDefs.push({
    id: 'align', title: getPanelDisplayTitle('align', t), icon: renderPanelIcon('align'), onClose: closeAlign,
    render: () => <ToolDockSlot host={toolDockHosts.align} />,
  });
  if (filterDocked && (filterMenuOpen || adjustmentInMainWindow)) panelDefs.push({
    id: 'filters', title: adjustmentInMainWindow ? t.layers.adjustment.title : getPanelDisplayTitle('filters', t), icon: renderPanelIcon('filters'),
    onClose: adjustmentInMainWindow ? () => closeAdjustmentDialog() : closeFilters,
    render: () => <ToolDockSlot host={toolDockHosts.filters} />,
  });
  const closeToolPicker = () => {
    setMobileSheet(null);
    closeToolPopover();
  };
  const toolPickerPanel: MobilePanelDef = {
    id: 'toolPicker',
    title: t.navbar.tools,
    icon: <Grid2x2 />,
    render: () => <ToolRail orientation="grid" currentTool={currentTool}
      railMode={subToolState.railMode} onChangeRailMode={subToolStore.setRailMode}
      activeCategoryId={subToolState.activeCategoryId} activeSubToolId={subToolState.activeSubToolId}
      lastSubToolByCategory={subToolState.lastSubToolByCategory} onSelectCategory={handleSelectCategory}
      onSelectSubTool={(id) => { handleSelectSubTool(id); closeToolPicker(); }}
      onSelectTool={(tool) => { handleSelectTool(tool); closeToolPicker(); }}
      pluginTools={pluginTools} activePluginToolKey={activePluginTool?.key ?? null}
      onSelectPluginTool={(tool, key) => { closeToolPicker(); selectPluginTool(tool, key); }} />,
  };
  const mobilePanel: MobilePanelDef | null = mobileSheet === 'toolPicker' ? toolPickerPanel
    : panelDefs.find((p) => p.id === mobileSheet) ?? null;

  const brushInHand = selectedBrushId && isBrushTool(currentTool) ? libraryBrushes.find((brush) => brush.id === selectedBrushId) : undefined;
  const activeBrushName = brushInHand && brushDisplayName(brushInHand, t);
  const visibleBars = visibleTouchFloatingBars(floatingBars, simpleModeActive, sliderSide);
  const toolsInTopRow = chrome.showLegacyTouchChrome && visibleBars.some(b => b.edge === 'top');
  const touchKeepTop = (isTransformActive || (!simpleModeActive && hasSelectionState) ? 48 : 0)
    + (celScopeShown ? 46 : 0);
  const touchKeepBottom = visibleBars.some(b => b.edge === 'bottom') ? 60 : 0;
  const closeTouchCanvas = () => {
    if (simpleModeActive) return setSimpleMode(false);
    // Delegate to the tab's normal close path, including unsaved-work prompts.
    const closeTab = () => {
      const id = CSS.escape(canvas.id);
      const selector = `[data-close-offline-canvas="${id}"], [data-close-online-canvas="${id}"]`;
      const tab = document.querySelector<HTMLButtonElement>(selector);
      if (tab) tab.click();
      else if (canvas.group) {
        const toggle = document.querySelector<HTMLButtonElement>(
          `[data-canvas-group-toggle="${CSS.escape(canvas.group.id)}"][aria-expanded="false"]`,
        );
        if (toggle) {
          toggle.click();
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(selector)?.click());
        }
      }
    };
    if (shortLandscape && !landscapeBars) {
      setLandscapeBars(true);
      requestAnimationFrame(closeTab);
    } else closeTab();
  };
  const renderToolOptions = (inPanel = false) => (
      <ToolOptionsBar
        objectSelectionCount={selectedLayerIds.size}
        clearObjectSelection={() => setSelectedLayerIds(new Set())}
        currentTool={currentTool}
        brushName={activeBrushName}
        markedReferenceCount={fill.referenceLayerIds.filter((id) => layers.some((l) => l.id === id)).length}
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
        canUndo={effectiveCanUndo}
        canRedo={effectiveCanRedo}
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
          <SelectionAdvancedPopover hasSelection={hasSelectionState} brushColor={brushProps.color} slots={selection.selectionSlots}
            onStroke={selection.strokeSelection} onSmooth={selection.smoothSelection}
            onSaveSlot={selection.saveSelectionToSlot} onLoadSlot={selection.loadSelectionFromSlot} onDeleteSlot={selection.removeSelectionSlot}
            onRenameSlot={selection.renameSelectionSlot} onMoveSlot={selection.moveSelectionSlot}
            onMakeBrushTip={() => void handleTipFromSelection()}
            onMakeColorStamp={() => void handleTipFromSelection(true)}
            onMakeFoil={() => void foilLayer.fromSelection()} />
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
        bucketGap={bucketGap}
        onBucketGap={setBucketGap}
        bucketReference={bucketReference}
        onBucketReference={handleBucketReferenceChange}
        layers={layers}
        bucketMode={bucketMode}
        onSmartFillMode={handleSmartFillModeChange}
        lassoFillErase={lassoFillErase}
        onLassoFillErase={setLassoFillErase}
        gapClosingRadius={gapClosingRadius}
        onGapClosingRadius={setGapClosingRadius}
        expandRadius={expandRadius}
        onExpandRadius={setExpandRadius}
        bucketFillSlivers={fill.bucketFillSlivers}
        onBucketFillSlivers={fill.setBucketFillSlivers}
        confirmSoloFullFill={fill.confirmSoloFullFill}
        onConfirmSoloFullFill={OfflineSessionStore.isOfflineCanvas(canvas?.id) ? fill.updateConfirmSoloFullFill : undefined}
        outline={outlineBrush}
        onOutline={updateOutlineBrush}
        onPickOutlineColor={() => brush.armOutlinePick(currentTool, handleSelectTool)}
        gradientConfig={gradientConfig}
        onGradientConfig={setGradientConfig}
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
        shapePolygonSides={shapePolygonSides}
        onShapePolygonSides={setShapePolygonSides}
        shapeFillMode={shapeFillMode}
        onShapeFillMode={setShapeFillMode}
        shapeLineWidth={shapeLineWidth}
        onShapeLineWidth={setShapeLineWidth}
        shapeCornerRadius={shapeCornerRadius}
        onShapeCornerRadius={setShapeCornerRadius}
        vectorEraserMode={vectorEraserMode}
        onVectorEraserMode={setVectorEraserMode}
        vectorIntersectOtherLayers={vectorIntersectOtherLayers}
        onVectorIntersectOtherLayers={setVectorIntersectOtherLayers}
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
        drawsVectorLine={currentTool === 'vector_pen' || (activeLayer?.layerType === 'vector' && (currentTool === 'brush' || currentTool === 'pencil'))}
        vectorPoints={vector.vectorPoints}
        onVectorPointCount={vector.changePointCount}
        onVectorPointCountDone={vector.commitPointCount}
        onVectorAddPoint={vector.addVectorPoint}
        onVectorEvenWidth={vector.evenVectorWidth}
        onVectorApplyBrush={(brush, allInLayer) => { void vector.applyBrushToVectors(brush, allInLayer); }}
        onVectorApplyTaper={vector.applyTaperToVectors}
        onVectorBooleanOp={(op) => { vector.applyBooleanToVectors(op); }}
        vectorBooleanGroupSelected={Boolean(vector.selectedBooleanGroupId)}
        onVectorBooleanExpand={() => { vector.expandSelectedBooleanGroup(); }}
        onVectorBooleanCommit={() => { vector.commitSelectedBooleanGroup(); }}
        vectorSplitHandles={vector.splitHandles}
        onVectorSplitHandles={vector.setSplitHandles}
        vectorPickMany={vector.pickMany}
        onVectorPickMany={vector.setPickMany}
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
      {!isCanvasViewer && <AdjustmentKeysSyncPrompt layers={layers} canChange={canManageLayer}
        onResolve={(layer, keepKeys) => updateAdjustmentKeys(layer.id, keepKeys ? [...(layer.meta?.adjustmentKeys ?? [])] : [])} />}
      {adjustmentEditor && <Suspense fallback={null}><AdjustmentLayerDialog key={adjustmentEditor.sequence}
        layer={layers.find((entry) => entry.id === adjustmentEditor.layer.id) ?? adjustmentEditor.layer}
        open={adjustmentEditor.open} embedded={!adjustmentEditor.targetWindow && filterDocked}
        editedDraft={adjustmentEditor.editedDraft} readOnly={!canManageLayer(adjustmentEditor.layer)}
        onCancel={() => closeAdjustmentDialog()}
        onCommit={(adjustment) => commitAdjustmentDialog(adjustmentEditor.sequence, adjustment)}
        keyFrame={isAnimationTimelineOpen || adjustmentEditor.layer.meta?.adjustmentKeys?.length ? adjustmentEditor.frame : undefined}
        onAddKey={(adjustment) => commitAdjustmentDialog(adjustmentEditor.sequence, adjustment, true)}
        getHistogram={() => readAdjustmentHistogram(adjustmentEditor.sequence)}
        getHistogramSample={() => readAdjustmentHistogramSample(adjustmentEditor.sequence)}
        onPreview={(adjustment) => {
          const layer = liveAdjustmentEditorLayer(adjustmentEditor.sequence);
          if (layer && canManageLayer(layer)) setAdjustmentPreview(layer.id, adjustment);
        }} /></Suspense>}
    </OverlayPresence>
  );

  const showDesktopDocks = chrome.showDesktopDocks;
  const railSide = railRight ? 'right' : 'left';
  const slidersDock = dockLayout.slidersDock;
  const renderSlidersSlot = (edge: SlidersDock['edge'], slot: SlidersSlot = 'outer') => chrome.showSideSliders && !workspaceModeState.floatingSliders.enabled && (
    <div className="flex shrink-0" data-sliders-anchor={`${edge}:${slot}`}>
      {slidersDock.edge === edge && slidersDock.slot === slot && (
        <BrushSideSliders size={sizeValue} onSize={setSizeValue} opacity={brushProps.opacity} onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
          color={brushProps.color} onSizeDrag={setSizeDragging} onOpacityDrag={setOpacityDragging} width={dockLayout.slidersWidth} dock={slidersDock}
          orientation={edge === 'top' || edge === 'bottom' ? 'horizontal' : 'vertical'} onResizeWidth={dockActions.setSlidersWidth} />
      )}
    </div>
  );

  const openPanelOrDrawer = (id: MobilePanelDef['id']) => {
    if (workspaceModeState.mode === 'tablet-minimal' || workspaceModeState.mode === 'pocket' || workspaceModeState.mode === 'desktop-minimal' || isTouchCanvasMode) {
      openMobileSheet(id);
    } else if (id !== 'toolPicker') {
      dockActions.activate(id);
    }
  };

  const popoverTriggers = {
    activePopoverTarget: toolPopover?.target ?? null,
    onOpenToolPopover: openToolPopover,
    onCloseToolPopover: closeToolPopover,
    longPressDelayMs: touchGestureSettings.longPressDelayMs,
  };
  const popoverLabels = t.touchUi.toolPopover;
  const popoverPanelId = (id: ToolPopoverTabId): MobilePanelDef['id'] =>
    id === 'brushes' || id === 'subTools' ? 'brushToolset' : id;
  const hasMultipleSubTools = toolPopover && !isToolPopoverPanelTarget(toolPopover.target)
    && (findCategoryForTool(toolPopover.target)?.subTools.length ?? 0) > 1;
  const popoverTabs = toolPopover ? getToolPopoverTabs(toolPopover.target, !!hasMultipleSubTools).map(id => {
    const Icon = {
      brushes: Paintbrush, subTools: Layers2, toolProps: Sliders, layers: Layers, layerProps: Sparkles,
      color: Palette, swatches: SwatchBook, colorHistory: Clock, reference3d: Box, toolPicker: Grid2x2,
    }[id];
    return {
      id, label: popoverLabels.tabs[id], icon: <Icon size={15} />,
      render: () => {
        switch (id) {
          case 'brushes':
            return <BrushPickerContent selectedId={selectedBrushId} onPick={handleApplyPreset}
              onOpenSettings={() => { closeToolPopover(); setIsBrushSettingsOpen(true); }} />;
          case 'color':
            return <div className="p-2">
              <ColorWheelStudio isOpen onClose={() => {}} brushProps={brushProps} onUpdateBrushProps={handleBrushPropsChange}
                onActivateCanvasEyedropper={() => handleSelectTool('eyedropper')} embedded />
            </div>;
          case 'toolPicker': return toolPickerPanel.render();
          default: return panelDefs.find(panel => panel.id === popoverPanelId(id))?.render();
        }
      },
    };
  }) : [];

  const openUnifiedReference = () => {
    const popped = getPanelPopout('subView');
    if (popped && !popped.win.closed) {
      popped.win.focus();
      setReferenceDisplayModeState('popout');
      return;
    }
    if (isPanelPoppedOut('subView')) {
      setReferenceDisplayModeState('floating');
    }
    if (isTouchCanvasMode || workspaceModeState.mode === 'tablet-minimal' || workspaceModeState.mode === 'pocket' || workspaceModeState.mode === 'desktop-minimal') {
      openPanelOrDrawer('subView');
      return;
    }
    const mode = getReferenceDisplayState().mode;
    if (mode === 'canvas') {
      const pinSnap = canvasPinRefStore.getSnapshot();
      if (pinSnap.items.length > 0 && !pinSnap.visible) {
        canvasPinRefStore.setVisible(true);
        return;
      }
      dockActions.moveTo('subView', 'float');
      dockActions.activate('subView');
      return;
    }
    setReferenceDisplayModeState('floating');
    dockActions.moveTo('subView', 'float');
    dockActions.activate('subView');
  };

  return (
    <div
      ref={workspaceRef}
      data-workspace-mode={workspaceModeState.mode}
      data-edge-to-edge={chrome.edgeToEdgeCanvas ? 'true' : 'false'}
      data-spring-motion={workspaceModeState.springMotion ? 'on' : 'off'}
      className={`atelier-workspace relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none ${chrome.edgeToEdgeCanvas ? 'atelier-workspace--edge-to-edge' : ''}`}
    >
      <input
        ref={mediaImportInputRef}
        type="file"
        data-testid="canvas-media-import-input"
        accept={pickable(MEDIA_IMPORT_ACCEPT)}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void handleImportMediaFiles(files);
        }}
      />
      {canvas && <OnboardingTourOverlay />}
      <OnboardingInviteBanner isOfflineCanvas={Boolean(canvas && isCanvasPresented && isOffline && !isP2PRoomActive)}
        hasInviteLink={hasInviteLink} isModalOpen={onboardingModalOpen || isBrushSettingsOpen || isRulerModalOpen}
        onTopics={() => onOpenSettings?.('onboarding')} />
      <VpLockedToast />
      {permissionWarning && (
        <div role="status" className={`pointer-events-none fixed left-1/2 ${toolsInTopRow ? 'top-44' : 'top-24'} z-[80] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-amber-500/70 bg-amber-950/95 px-4 py-2 text-xs text-amber-100 shadow-2xl`}>
          <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
          <span className="font-medium">{permissionWarning}</span>
        </div>
      )}
      {historyBusyKind && (
        <div
          role="status"
          data-history-busy={historyBusyKind}
          className={`pointer-events-none fixed left-1/2 ${toolsInTopRow ? 'top-44' : 'top-24'} z-[81] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-neutral-900/95 px-4 py-2 text-xs font-medium text-neutral-100 shadow-lg ${permissionWarning ? 'mt-11' : ''}`}
        >
          <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-indigo-300" />
          <span>{historyBusyKind === 'undo' ? t.common.undoing : t.common.redoing}</span>
        </div>
      )}
      {fill.fillBusy && !historyBusyKind && (
        <div
          role="status"
          data-fill-busy={fill.fillBusy.kind}
          className={`pointer-events-none fixed left-1/2 ${toolsInTopRow ? 'top-44' : 'top-24'} z-[81] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-neutral-900/95 px-4 py-2 text-xs font-medium text-neutral-100 shadow-lg ${permissionWarning ? 'mt-11' : ''}`}
        >
          <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-indigo-300" />
          <span>
            {fill.fillBusy.kind === 'smartFill' ? t.common.smartFillWorking : t.common.bucketFillWorking}
          </span>
          {fill.fillBusy.progress !== null && <span className="tabular-nums text-neutral-400">{Math.round(fill.fillBusy.progress * 100)}%</span>}
        </div>
      )}
      {chrome.showToolOptionsBar && !chrome.showLegacyTouchChrome && renderToolOptions()}
      {chrome.showLegacyTouchChrome && <>
        <div ref={setRoomBarSlot} className="atelier-chrome shrink-0 empty:hidden" />
        <div ref={setTouchHeader} className="shrink-0" />
      </>}
      <div className="flex min-h-0 min-w-0 flex-1" data-dock-root="">
        {/* The tool rail sits on the left, or on the right for left-handed painters */}
        {(chrome.showLeftToolRail || chrome.showSideSliders) && (
        <div data-workspace-entry={`${railSide}-tools`}
          className={`flex min-h-0 shrink-0 ${railRight ? 'order-last flex-row-reverse' : ''}`}>
            {renderSlidersSlot(railSide)}
            {chrome.showLeftToolRail && (
            <ToolRail
              orientation="vertical"
              side={railSide}
              width={dockLayout.toolRailWidth}
              onResizeWidth={dockActions.setToolRailWidth}
              currentTool={currentTool}
              onSelectTool={handleSelectTool}
              onPickBrush={isTouchCanvasMode ? toggleBrushPicker : undefined}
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
            )}
            {renderSlidersSlot(railSide, 'betweenRailAndDock')}
        </div>
        )}
        {railRight && renderSlidersSlot('left')}
        {railRight && renderSlidersSlot('left', 'betweenRailAndDock')}
        {showDesktopDocks && <DockColumn side="left" panels={panelDefs} />}
        {renderSlidersSlot('left', 'inner')}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-dock-center="">
          {renderSlidersSlot('top')}
          {/* isolate: overlays inside the canvas (transform preview, rulers, mesh) can never stack above the docks */}
          <div className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden"
            onDragOver={(e) => {
              const isMaterial = Array.from(e.dataTransfer?.types ?? []).includes(MATERIAL_DRAG_MIME);
              if (!isMaterial && !isImageDrag(e.dataTransfer)) return;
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
              const matId = e.dataTransfer?.getData(MATERIAL_DRAG_MIME);
              if (matId) {
                e.preventDefault();
                setImageDragOver(false);
                const matItem = materialLibraryStore.getItem(matId);
                if (matItem) void applyMaterialItem(matItem);
                return;
              }
              if (!isImageDrag(e.dataTransfer)) return;
              e.preventDefault();
              setImageDragOver(false);
              const { files, url } = readDroppedImages(e.dataTransfer);
              void handleImportMediaFiles(files, url, { x: e.clientX, y: e.clientY });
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
                  <span className="text-neutral-300">{quickShapeInfo?.editing ? t.canvas.quickShapeEditHint : t.canvas.quickShapeHint}</span>
                </div>
              </div>
            )}
            {canvas?.colorDepth === 16 && (highDepthLocked || degradedCanvasId === canvas.id) && (
              <div role="status" data-testid="high-color-depth-notice" className="pointer-events-none absolute inset-x-2 top-2 z-40 rounded bg-amber-950/95 px-3 py-2 text-center text-xs text-amber-100">
                {highDepthLocked ? t.colorDepth.roomLockedNotice : t.colorDepth.degradedNotice}
              </div>
            )}
            {imageDragOver && (
              <div aria-hidden className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400/80 bg-indigo-500/10">
                <span className="atelier-popover flex items-center gap-1.5 px-3 py-1.5 text-xs text-neutral-100"><ImagePlus className="h-4 w-4 text-indigo-400" />放開以新增圖層</span>
              </div>
            )}
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div
              ref={containerRef}
              onPointerDownCapture={(event) => {
                blockCanvasInputDuringAutoAction(event);
                if (inFreeTransform && !event.isPropagationStopped()) trackTransformTap(event);
              }}
              onPointerMoveCapture={inFreeTransform ? trackTransformTap : undefined}
              onPointerUpCapture={inFreeTransform ? trackTransformTap : undefined}
              onPointerCancelCapture={inFreeTransform ? trackTransformTap : undefined}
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
                wheelZoomRef.current?.cancel();
                if (selectionEngineRef.current?.hasSelection()) selectionEngineRef.current.markInteractive();
                if (!previewLocked && isInfiniteCanvas && (currentTool === 'bucket' || currentTool === 'magic_wand')) {
                  const p = viewportRef.current?.screenToCanvas(event.clientX, event.clientY);
                  if (!selectionEngineRef.current?.hasSelection() || (p && canvas && (p.x < 0 || p.y < 0 || p.x >= canvas.width || p.y >= canvas.height)))
                    warn(t.infiniteCanvas.tool, 4500);
                }
                if (!deferDeformCanvasPress(event)) handlePointerDown(event);
              }}
              onPointerMove={(event) => {
                if (autoActionBusyRef.current || webglRecoveryCanvasIdRef.current || canvasBusyLock.isLocked()) return;
                lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
                if (event.buttons && selectionEngineRef.current?.hasSelection()) selectionEngineRef.current.markInteractive();
                moveCanvasPointer(event);
              }}
              onPointerUp={finishCanvasPointer}
              onPointerLeave={(event) => {
                hideBrushCursor();
                setEraserHover(false);
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) finishCanvasPointer(event);
              }}
              onPointerCancel={finishCanvasPointer}
              onLostPointerCapture={(event) => {
                if (deformCanvasPressRef.current?.down.pointerId === event.pointerId) finishCanvasPointer(event);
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
                ...(canvasCursorOverride ? { cursor: canvasCursorOverride } : {}),
                ...(activePluginTool?.tool.cursor ? { cursor: activePluginTool.tool.cursor } : {}),
              }}
              className={`atelier-canvas-viewport relative min-h-0 min-w-0 flex-1 overflow-hidden ${defaultCanvasCursorClass}`}
            >
              {canvas && isInfiniteCanvas && isCanvasPresented && (
                <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {state => {
                    const position = viewportRef.current?.canvasContainer.position;
                    const props = {
                      state: position ? { ...state, panX: position.x, panY: position.y } : state,
                      width: canvas.width, height: canvas.height, onFrame: saveFrame,
                    };
                    const screen = pixiAppRef.current?.screen;
                    return <>
                      <InfiniteCanvasToolbar {...props} topRowOccupied={!!(activeQuickShape || showEditChip || isTouchCanvasMode)} onFrame={next => {
                        saveFrame(next);
                        const viewport = viewportRef.current;
                        if (!viewport || !screen) return;
                        fitWorldRect(viewport, canvas, screen, next, true);
                      }} viewWidth={screen?.width ?? 0} viewHeight={screen?.height ?? 0}
                        grid={infiniteGridVisible} onGrid={() => setInfiniteGridVisible(value => !value)}
                        onOrigin={jumpToOrigin} onFit={() => fitViewport(true)} frame={exportFrame}
                        onDisableFrame={() => saveFrame(null)} onConvert={() => void convertInfiniteToFixed()} />
                      {exportFrame && <InfiniteExportFrameOverlay {...props} frame={exportFrame} />}
                    </>;
                  }}
                </ViewportConsumer>
              )}
              {/* Dedicated Pixi Canvas Host Layer (isolated from React DOM reconciler) */}
              <div ref={canvasMountRef} data-canvas-presented={isCanvasPresented}
                data-grayscale-view={grayscaleView || undefined}
                data-color-view-mode={colorViewState.mode !== 'normal' ? colorViewState.mode : undefined}
                style={{ filter: colorViewFilterStyle(colorViewState) }}
                className="atelier-canvas-surface pointer-events-none absolute inset-0 z-0 select-none" />
              {canvas && (
                <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {(vpState) => (
                    <CanvasPinRefOverlay
                      canvasId={canvas.id}
                      viewport={{ x: vpState.panX, y: vpState.panY, zoom: vpState.zoom, rotation: vpState.rotation }}
                      containerRef={containerRef}
                      onPickColor={pickDrawingColor}
                      canPopout={chrome.showPopoutPanels}
                      isTouchMode={isTouchCanvasMode || isPhone}
                      onOpenMobileSheet={() => openPanelOrDrawer('subView')}
                    />
                  )}
                </ViewportConsumer>
              )}
              {activeQuickShape && quickShapeInfo && (
                <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {() => (
                    <Suspense fallback={null}>
                      <QuickShapeEditOverlay
                        shape={activeQuickShape}
                        info={quickShapeInfo}
                        canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                        screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                        onShapeChange={(shape, index) => strokePipelineRef.current?.setQuickShapeEditShape(shape, index)}
                        onSelectCandidate={(index) => strokePipelineRef.current?.selectQuickShapeCandidate(index)}
                        onCommit={() => strokePipelineRef.current?.commitQuickShapeEdit()}
                        onRevert={() => strokePipelineRef.current?.revertQuickShapeEdit()}
                      />
                    </Suspense>
                  )}
                </ViewportConsumer>
              )}
              <WorkspaceAnimPlayingConsumer>
                {(animPlaying) => (
                  <>
                    <OverlayPresence open={showEditChip && !animPlaying} kind="popover">
                      <div role="status" data-original-edit={Boolean(originalEditId) || undefined}
                        onPointerDown={e => e.stopPropagation()}
                        className="atelier-popover atelier-original-chip pointer-events-auto absolute left-1/2 top-3 z-[28] flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2 overflow-hidden px-3 py-1 text-[11px]">
                        <b className="min-w-0 font-semibold text-white">{previewLocked ? t.toolOptions.liveDeform : t.animation.originalEdit}</b>
                        {!previewLocked && <span className="hidden text-neutral-400 md:inline">{t.animation.originalEditHint}</span>}
                        <button type="button" className="shrink-0 rounded-md bg-indigo-500/30 px-2 py-1.5 text-indigo-100"
                          data-testid={previewLocked ? 'toggle-original-edit-mode' : 'toggle-live-deform-preview'}
                          onClick={() => {
                            setForceOriginalEdit(rigOrDeformInteractive);
                            setManualPreview(!previewLocked && !forceOriginalEdit);
                          }}>
                          {previewLocked ? t.toolOptions.editOriginal : t.toolOptions.previewLive}
                        </button>
                      </div>
                    </OverlayPresence>
                    <OverlayPresence open={isCanvasViewer} kind="popover">
                      <div
                        role="status"
                        data-viewer-readonly
                        className={`atelier-popover pointer-events-none absolute left-1/2 z-20 flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border border-sky-500/50 bg-sky-950/90 px-3 py-1 text-[11px] font-medium text-sky-100 shadow-lg ${
                          showEditChip && !animPlaying ? 'top-12' : 'top-3'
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
                              isCanvasViewer || (showEditChip && !animPlaying) ? 'top-12' : 'top-3'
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
              <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                {() => pages.facingButton((x, y) => viewportRef.current?.canvasToScreen(x, y) ?? { x, y })}
              </ViewportConsumer>
              <ViewportConsumer subscribe={subscribeViewportZoom} getSnapshot={getViewportZoomSnapshot}>
                {(viewportState) => (
                  <>
                    {showBrushCursor && (
                      <BrushOutlineCursor
                        cursorRef={brushCursorRef}
                        diameterPx={Math.max(4, brushDiameter * viewportState.zoom)}
                        brushProps={brushProps}
                        cursorStyle={brushExperience.cursorStyle}
                        transparentErase={brushExperience.brushEraseMode && (currentTool === 'brush' || currentTool === 'pencil')}
                        vectorCursorClass={vectorCursorClass}
                        showSizeBadge={showBrushSize && !sizeDragging && !opacityDragging}
                        brushDiameterLabel={brushDiameter}
                        eraseBadgeLabel={t.brushM5.eraseBadge}
                      />
                    )}

                    <BrushSliderCenterHud
                      visible={sizeDragging || opacityDragging}
                      mode={opacityDragging && !sizeDragging ? 'opacity' : 'size'}
                      diameterPx={Math.max(6, brushDiameter * viewportState.zoom)}
                      sizeValue={brushDiameter}
                      opacityValue={brushProps.opacity}
                      color={brushProps.color}
                      transparentErase={brushExperience.brushEraseMode && (currentTool === 'brush' || currentTool === 'pencil')}
                      sizeLabel={t.toolOptions.size}
                      opacityLabel={t.toolOptions.opacity}
                    />
                  </>
                )}
              </ViewportConsumer>

              <PerformanceStatusBar showSaveProgress={chrome.showStatusBar} atTop={isTouchCanvasMode || !chrome.showStatusBar}
                onShowInfo={() => openPanelOrDrawer('info')} />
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
                  isMeshWarpActive ||
                  isPuppetWarpActive ||
                  isResizeModalOpen ||
                  keyframeHandlesActive ||
                  activeMotionPath ||
                  (isAnimationTimelineOpen && cameraLayer?.isVisible && cameraLayer.meta?.camera) ||
                  (isAnimationTimelineOpen && lightTable.enabled && (lightCanvasDragMode || lightTable.externalRefs.length > 0)) ||
                  (isAnimationTimelineOpen && (pegEdit || arcTrackerOpen))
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
                          liftedBox={transformInitialBoxRef.current}
                          onChangeBox={setTransformBox}
                          onCommitBoxStep={transform.commitTransformBoxStep}
                          canUndoStep={transform.canUndoTransformStep}
                          canRedoStep={transform.canRedoTransformStep}
                          onUndoStep={transform.undoTransformStep}
                          onRedoStep={transform.redoTransformStep}
                          isMultiTouch={() => transformTapRef.current.maxPointers > 1}
                          // The selection moves with the pixels (a marquee left behind would clip brushes to an empty spot)
                          onApply={() => { applyTransform(); selection.refreshSelection(); }}
                          onCancel={cancelTransform}
                          onChangeMode={setDistortMode}
                          onPerspectiveCornerDrag={(corner, clientX, clientY) => {
                            // The box so far becomes the starting corners; rows top to bottom, then left to right
                            const affine = transformBoxAffine(transformInitialBoxRef.current, transformBox);
                            setPerspectiveHandoff({ affine, corner: { nw: 0, ne: 1, sw: 2, se: 3 }[corner], clientX, clientY, at: Date.now() });
                            setDistortMode('perspective');
                          }}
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
                          isTimelineOpen={isAnimationTimelineOpen}
                          onSwitchToDeformAnimation={() => {
                            cancelTransform();
                            setDeformWindowOpen(true);
                            if (activeLayer && canManageLayer(activeLayer) && !activeLayer.meta?.deformAnim?.enabled) {
                              void handleEnableOrRebuildDeform(activeLayer.id, 'puppet', {});
                            }
                          }}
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

                    {isAnimationTimelineOpen && celColorOpen && (
                      <WorkspaceAnimRuntimeConsumer>
                        {({ animPlaying }) => !animPlaying && (
                          <CelColorOverlay canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })} />
                        )}
                      </WorkspaceAnimRuntimeConsumer>
                    )}

                    {isAnimationTimelineOpen && inbetweenOpen && canvas && (
                      <WorkspaceAnimRuntimeConsumer>
                        {({ animPlaying }) => !animPlaying && (
                          <InbetweenOverlay
                            canvas={canvas}
                            setPins={inbetween.setPins}
                            canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                            screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                          />
                        )}
                      </WorkspaceAnimRuntimeConsumer>
                    )}

                    {isAnimationTimelineOpen && arcTrackerOpen && (
                      <WorkspaceAnimRuntimeConsumer>
                        {({ animFrame, animPlaying }) => {
                          const vp = viewportRef.current;
                          if (!vp || animPlaying) return null;
                          const o = vp.canvasToScreen(0, 0), x = vp.canvasToScreen(canvas.width, 0), y = vp.canvasToScreen(0, canvas.height);
                          const matrix = [(x.x-o.x)/canvas.width, (x.y-o.y)/canvas.width,
                            (y.x-o.x)/canvas.height, (y.y-o.y)/canvas.height, o.x, o.y];
                          return <div style={{ position: 'absolute', left: 0, top: 0, width: canvas.width, height: canvas.height,
                            transformOrigin: '0 0', transform: `matrix(${matrix.join(',')})`, pointerEvents: 'none' }}>
                            <ArcTrackerOverlay width={canvas.width} height={canvas.height} currentFrame={animFrame}
                              tracks={arcTracks} marking={arcMarking} onPointChange={(id, point) =>
                                setArcTracks(list => list.map(track => track.id !== id ? track : { ...track,
                                  points: [...track.points.filter(p => p.frame !== point.frame), point].sort((a, b) => a.frame - b.frame),
                                }))} />
                          </div>;
                        }}
                      </WorkspaceAnimRuntimeConsumer>
                    )}
                    {isAnimationTimelineOpen && !inbetweenOpen && (spacingOpen || animEntries.some((e) => e.spacing)) && (
                      <WorkspaceAnimRuntimeConsumer>
                        {({ animFrame, animPlaying }) => !animPlaying && (
                          <SpacingPathOverlay
                            folderId={animFolder?.id ?? null}
                            entries={animEntries}
                            currentId={animEntries[entryIndexAt(animEntries, animFrame)]?.id ?? null}
                            canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                            screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                          />
                        )}
                      </WorkspaceAnimRuntimeConsumer>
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
                                  onExitDragMode={() => setLightCanvasDragMode(false)}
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
                                  compactViewport={isTouchCanvasMode}
                                  onTogglePreview={() => setCameraPreviewMode((v) => !v)}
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

              {!canvasFullscreen && stickers.length > 0 && (
                <ConditionalViewportConsumer active={stickers.length > 0} subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {(viewportState) => (
                    <CanvasStickersOverlay
                      stickers={stickers}
                      readOnly={isGuest || isCanvasViewer}
                      zoom={viewportState.zoom}
                      pan={{ x: viewportState.panX, y: viewportState.panY }}
                      onUpdateSticker={updateSticker}
                      onRemoveSticker={removeSticker}
                    />
                  )}
                </ConditionalViewportConsumer>
              )}

              {!canvasFullscreen && subtitleLayers.some((l) => l.isVisible !== false) && (
                <WorkspaceAnimRuntimeConsumer>
                  {({ animFrame }) => (
                    <ConditionalViewportConsumer active={true} subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                      {() => (
                        <Suspense fallback={null}>
                          <SubtitlePreviewOverlay
                            subtitleLayers={subtitleLayers}
                            currentFrame={animFrame}
                            canvasWidth={canvas.width}
                            canvasHeight={canvas.height}
                            canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                            showSafeBoxGuide={subtitleWindowOpen}
                          />
                        </Suspense>
                      )}
                    </ConditionalViewportConsumer>
                  )}
                </WorkspaceAnimRuntimeConsumer>
              )}

              {!forceOriginalEdit && !canvasFullscreen && isAnimationTimelineOpen && (deformWindowOpen || rigWindowOpen) && (
                <WorkspaceAnimRuntimeConsumer>
                  {({ animFrame }) => (
                    <ConditionalViewportConsumer active={true} subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                      {() => (
                        <>
                          {deformWindowOpen && activeLayer?.meta?.deformAnim?.enabled && (
                            <Suspense fallback={null}>
                              <DeformKeyframeOverlay
                                key={activeLayer.id}
                                meta={activeLayer.meta.deformAnim}
                                currentFrame={animFrame}
                                canvasWidth={canvas.width}
                                canvasHeight={canvas.height}
                                canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                                canEdit={canManageLayer(activeLayer)}
                                addPinMode={deformAddPinMode}
                                selectedPinId={deformSelectedPinId}
                                onSelectPin={setDeformSelectedPinId}
                                onCommitMeta={(next) => commitLayerMetaUndo(activeLayer.id, { deformAnim: next }, t.deformAnim.title)}
                                onAddPinAt={(x, y) => void handleAddDeformPin(activeLayer.id, x, y)}
                                onDeletePin={(pinId) => void handleDeleteDeformPin(activeLayer.id, pinId)}
                              />
                            </Suspense>
                          )}
                          {rigWindowOpen && activeRigGroupLayer?.meta?.rig?.enabled && (
                            <Suspense fallback={null}>
                              <SkeletonRigOverlay
                                rig={activeRigGroupLayer.meta.rig}
                                currentFrame={animFrame}
                                mode={rigMode}
                                selectedBoneId={rigSelectedBoneId}
                                onSelectBone={setRigSelectedBoneId}
                                weightBrush={rigWeightBrush}
                                canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                                screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                                canEdit={canManageLayer(activeRigGroupLayer)}
                                onCommitRig={(next) => commitLayerMetaUndo(activeRigGroupLayer.id, { rig: next }, t.skeletonRig.title)}
                              />
                            </Suspense>
                          )}
                        </>
                      )}
                    </ConditionalViewportConsumer>
                  )}
                </WorkspaceAnimRuntimeConsumer>
              )}

              {currentTool === 'object_select' && (
                <ViewportConsumer subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                  {() => <ObjectSelectOverlay lm={layerManagerRef.current} layers={layers} selected={selectedLayerIds}
                    active3D={activeLayer?.layerType === 'scene3d'} feedback={pointer.objectFeedback}
                    project={(x, y) => viewportRef.current?.canvasToScreen(x, y) ?? { x, y }} />}
                </ViewportConsumer>
              )}
              <Reference3DOverlay
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
                currentTool={currentTool}
                brushColor={brushProps.color || '#f5c542'}
                animationEngine={animationEngine}
                active3DLayerMode={activeLayer?.layerType === 'scene3d'}
                onOpen3DPanel={() => openPanelOrDrawer('reference3d')}
                onSwitchToBrush={() => handleSelectTool('brush')}
              />

              <RulerOverlay
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                subscribeViewport={subscribeViewport}
                getViewportSnapshot={getViewportSnapshot}
              />

              <FilterSplitOverlay
                active={!!cleanup || (filterMenuOpen && Boolean(layerFilterId)) || isColorCurvesOpen}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                getSelectionArea={() => {
                  const engine = selectionEngineRef.current;
                  const bounds = engine?.hasSelection() ? engine.getSelection()?.bounds : null;
                  return bounds ? { x: bounds.minX, y: bounds.minY, w: bounds.maxX + 1 - bounds.minX, h: bounds.maxY + 1 - bounds.minY } : null;
                }}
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
                <ConditionalViewportConsumer
                  active
                  subscribe={subscribeViewport}
                  getSnapshot={getViewportSnapshot}
                >
                  {(viewportState) => (
                    <Suspense fallback={null}>
                      <MeshWarpOverlay
                        isActive
                        mode={distortMode}
                        onChangeMode={setDistortMode}
                        sourceCanvas={transformSourceCanvasRef.current}
                        canvasWidth={canvas.width}
                        canvasHeight={canvas.height}
                        initialBounds={meshWarpInitialBoundsRef.current}
                        viewportKey={`${viewportState.zoom}:${viewportState.panX}:${viewportState.panY}:${viewportState.rotation}:${viewportState.mirrorX}:${viewportState.mirrorY}`}
                        onApply={(warped, bounds, warpSource, warp) => {
                          applyMeshWarp(warped, bounds, undefined, warpSource, warp);
                          selection.refreshSelection();
                        }}
                        onCancel={cancelTransform}
                        canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                        screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                        // A hand-over not picked up within a few seconds (the lift failed) is dropped
                        handoff={distortMode === 'perspective' && perspectiveHandoff && Date.now() - perspectiveHandoff.at < 4000 ? perspectiveHandoff : null}
                        onHandoffUsed={() => setPerspectiveHandoff(null)}
                      />
                    </Suspense>
                  )}
                </ConditionalViewportConsumer>
              )}
              {canvas && (
                <LayerGradientHandles>
                  {(edit) => (
                    <ConditionalViewportConsumer active subscribe={subscribeViewport} getSnapshot={getViewportSnapshot}>
                      {() => (
                        <Suspense fallback={null}>
                          <LayerGradientHandlesOverlay
                            edit={edit}
                            canvasWidth={canvas.width}
                            canvasHeight={canvas.height}
                            canvasToScreen={(x, y) => (viewportRef.current ? viewportRef.current.canvasToScreen(x, y) : { x, y })}
                            screenToCanvas={(x, y) => (viewportRef.current ? viewportRef.current.screenToCanvas(x, y) : { x, y })}
                          />
                        </Suspense>
                      )}
                    </ConditionalViewportConsumer>
                  )}
                </LayerGradientHandles>
              )}
              {liveLayers.fillEdit && canvas && (
                <ConditionalViewportConsumer
                  active
                  subscribe={subscribeViewport}
                  getSnapshot={getViewportSnapshot}
                >
                  {(viewportState) => (
                    <Suspense fallback={null}>
                      <LiveFillHandlesOverlay
                        value={liveLayers.fillEdit!.value}
                        canvasWidth={canvas.width}
                        canvasHeight={canvas.height}
                        viewportKey={`${viewportState.zoom}:${viewportState.panX}:${viewportState.panY}:${viewportState.rotation}:${viewportState.mirrorX}:${viewportState.mirrorY}`}
                        canvasToScreen={(cx, cy) => (viewportRef.current ? viewportRef.current.canvasToScreen(cx, cy) : { x: cx, y: cy })}
                        screenToCanvas={(sx, sy) => (viewportRef.current ? viewportRef.current.screenToCanvas(sx, sy) : { x: sx, y: sy })}
                        onChange={liveLayers.changeFill}
                      />
                    </Suspense>
                  )}
                </ConditionalViewportConsumer>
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
              {(viewportState) => (<WorkspaceAnimRuntimeConsumer>
                {({ animFrame, animPlaying }) => animPlaying ? null : <>
                <VectorOverlay
                  viewport={viewportRef.current}
                  viewportState={viewportState}
                  strokes={activeLayer ? vector.editStrokes(activeLayer, animFrame) : []}
                  currentTool={currentTool}
                  isVectorLayer={activeLayer?.layerType === 'vector' || currentTool.startsWith('vector')}
                  selectedStrokeId={vectorSel?.strokeId ?? null}
                  selectedStrokeIds={selectedStrokeIds}
                  selectedAnchorIndex={vectorSel?.index ?? -1}
                  pickedPoints={vector.pickedPoints}
                  preview={vector.preview}
                  box={vector.box}
                  penPoints={currentTool === 'vector_bezier' ? penPoints : []}
                />
                {activeLayer && vector.byHand && vector.pickedPoints.length > 0 && (
                  <VectorPointBar
                    t={t}
                    viewport={viewportRef.current}
                    viewportState={viewportState}
                    strokes={vector.editStrokes(activeLayer, animFrame)}
                    points={vector.pickedPoints}
                    many={vector.pickMany}
                    onMany={vector.setPickMany}
                    onToggleCorner={toggleSelectedAnchorCorner}
                    onDelete={deleteSelectedAnchor}
                    preview={vector.preview}
                    box={vector.box}
                  />
                )}
                </>}
              </WorkspaceAnimRuntimeConsumer>)}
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
                    <p className="max-w-sm text-neutral-300">{t.canvas.webglContextRecoverHint}</p>
                    <button
                      type="button"
                      className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500"
                      onClick={retryWebglRecovery}
                    >
                      {t.canvas.webglContextRetry}
                    </button>
                    {!isOffline && (
                      <button
                        type="button"
                        className="rounded border border-neutral-500 bg-transparent px-3 py-1.5 text-neutral-100 hover:bg-white/10"
                        onClick={() => window.location.reload()}
                      >
                        {t.canvas.webglContextReloadPage}
                      </button>
                    )}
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
                <p>{t.canvas.engineLoadFailed}</p>
                <p className="max-w-sm px-6 text-center text-neutral-300">{t.canvas.webglContextRecoverHint}</p>
                <button type="button" className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500" onClick={() => setEngineAttempt((attempt) => attempt + 1)}>
                  {t.canvas.engineLoadRetry}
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
            {celScopeShown && (
              <CelScopeBar scope={celScopeNow} canRamp={(isTransformActive && distortMode === 'transform') || Boolean(filterMenuOpen && layerFilterId && !filterApplyNewLayer)}
                belowBar={isTransformActive || (hasSelectionState && (chrome.showLegacyTouchChrome || chrome.showTabletMinimalChrome))}
                onSplitRepeats={(ids) => void splitCelRepeats(ids)} />
            )}
            {chrome.showLegacyTouchChrome && (
              <>
                {hasSelectionState && !isTransformActive && !simpleModeActive && (
                  <TouchSelectionBar
                    onTransform={() => startTransformMode()}
                    onInvert={() => editSelectionFromUser('selection.invert')}
                    onDelete={() => selection.deleteSelection()}
                    onDeselect={() => editSelectionFromUser('selection.clear')}
                  />
                )}
                <TouchSideIsland
                  compact
                  keepTop={touchKeepTop}
                  keepBottom={touchKeepBottom}
                  side={sliderSide}
                  size={sizeValue}
                  opacity={brushProps.opacity}
                  color={brushProps.color}
                  currentTool={currentTool}
                  canUndo={effectiveCanUndo}
                  canRedo={effectiveCanRedo}
                  stylusOnlyActive={touchGestureSettings.singleFingerMode !== 'draw' || touchGestureSettings.palmRejectionMode === 'stylus-only'}
                  onSize={setSizeValue}
                  onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
                  onSizeDrag={setSizeDragging}
                  onToggleEyedropper={() => handleSelectTool(currentTool === 'eyedropper' ? 'brush' : 'eyedropper')}
                  onUndo={handleScopedUndo}
                  onRedo={handleScopedRedo}
                />
                <TouchFloatingBarsOverlay
                  {...popoverTriggers}
                  header={touchHeader}
                  bars={visibleBars}
                  simpleModeActive={simpleModeActive}
                  keepTop={touchKeepTop}
                  currentTool={currentTool}
                  color={brushProps.color}
                  canUndo={effectiveCanUndo}
                  canRedo={effectiveCanRedo}
                  onSelectTool={handleSelectTool}
                  onPickBrush={toggleBrushPicker}
                  onClose={closeTouchCanvas}
                  onOpenOptions={() => openMobileSheet('toolProps')}
                  barsShown={shortLandscape ? landscapeBars : undefined}
                  onToggleBars={shortLandscape && !simpleModeActive ? () => setLandscapeBars(!landscapeBars) : undefined}
                  actions={{
                    importMedia: openMediaImportPicker,
                    color: () => openMobileSheet('color'),
                    brushes: openBrushToolset,
                    toolPicker: () => openMobileSheet('toolPicker'),
                    layers: () => openMobileSheet('layers'),
                    undo: handleScopedUndo,
                    redo: handleScopedRedo,
                    mirrorX: () => viewportRef.current?.toggleMirrorX(),
                    grayscale: toggleGrayscaleView,
                    timeline: () => {
                      if (simpleModeActive) setSimpleMode(false);
                      setIsAnimationTimelineOpen(v => simpleModeActive || !v);
                    },
                    reference3d: () => openPanelOrDrawer('reference3d'),
                    settings: () => onOpenSettings?.(),
                    simpleMode: () => setSimpleMode(!simpleModeActive),
                  }}
                />
              </>
            )}
            {chrome.showTabletMinimalChrome && (
              <>
                {hasSelectionState && !isTransformActive && (
                  <TouchSelectionBar
                    onTransform={() => startTransformMode()}
                    onInvert={() => editSelectionFromUser('selection.invert')}
                    onDelete={() => selection.deleteSelection()}
                    onDeselect={() => editSelectionFromUser('selection.clear')}
                  />
                )}
                <QuickCapsuleBar
                  hasSelection={hasSelectionState}
                  onToggleTimeline={() => setIsAnimationTimelineOpen(v => !v)}
                  isTransformActive={isTransformActive}
                  onImportMedia={openMediaImportPicker}
                  {...popoverTriggers}
                  variant="tablet"
                  isPhone={isPhone}
                  onOpenSettings={onOpenSettings}
                  containerRef={containerRef}
                  currentTool={currentTool}
                  color={brushProps.color}
                  canUndo={effectiveCanUndo}
                  canRedo={effectiveCanRedo}
                  mirrorX={viewportStateRef.current.mirrorX}
                  onSelectTool={handleSelectTool}
                  onUndo={handleScopedUndo}
                  onRedo={handleScopedRedo}
                  onOpenColor={() => openPanelOrDrawer('color')}
                  onOpenLayers={() => openPanelOrDrawer('layers')}
                  onOpenBrushes={() => openPanelOrDrawer('brushToolset')}
                  onPickBrush={toggleBrushPicker}
                  onToggle3D={() => openPanelOrDrawer('reference3d')}
                  onOpenMixPad={() => openPanelOrDrawer('color')}
                  onOpenFilters={() => openFilterRef.current()}
                  onToggleMirrorX={() => viewportRef.current?.toggleMirrorX()}
                  onFitView={() => fitViewport()}
                  onClearLayer={clearActiveLayerWithUndo}
                  onOpenPlugins={() => openPanelOrDrawer('quickKeys')}
                  onToggleFullscreen={() => setCanvasFullscreen(!canvasFullscreen)}
                />
                <TouchSideIsland
                  keepTop={56}
                  side={resolveSliderSide(dockLayout.railSide === 'right' ? 'right' : 'left', sliderSideFlip)}
                  size={sizeValue}
                  opacity={brushProps.opacity}
                  color={brushProps.color}
                  currentTool={currentTool}
                  canUndo={effectiveCanUndo}
                  canRedo={effectiveCanRedo}
                  stylusOnlyActive={touchGestureSettings.singleFingerMode !== 'draw' || touchGestureSettings.palmRejectionMode === 'stylus-only'}
                  onSize={setSizeValue}
                  onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
                  onSizeDrag={setSizeDragging}
                  onToggleEyedropper={() => handleSelectTool(currentTool === 'eyedropper' ? 'brush' : 'eyedropper')}
                  onUndo={handleScopedUndo}
                  onRedo={handleScopedRedo}
                />
              </>
            )}
            {chrome.showPocketChrome && (
              <PocketChrome
                onClearLayer={clearActiveLayerWithUndo}
                hasSelection={hasSelectionState}
                onImportMedia={openMediaImportPicker}
                {...popoverTriggers}
                currentTool={currentTool}
                color={brushProps.color}
                size={sizeValue}
                opacity={brushProps.opacity}
                layerCount={layers.length}
                canUndo={effectiveCanUndo}
                canRedo={effectiveCanRedo}
                sliderSide={resolveSliderSide(dockLayout.railSide === 'right' ? 'right' : 'left', sliderSideFlip)}
                onSelectTool={handleSelectTool}
                onPickBrush={toggleBrushPicker}
                onSize={setSizeValue}
                onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
                onUndo={handleScopedUndo}
                onRedo={handleScopedRedo}
                onOpenSheet={openMobileSheet}
                onOpenMixPad={() => openMobileSheet('color')}
                onOpenSettings={onOpenSettings}
              />
            )}
            {chrome.showSideSliders && workspaceModeState.floatingSliders.enabled && (
              <BrushSideSliders
                floating
                containerRef={containerRef}
                size={sizeValue}
                onSize={setSizeValue}
                opacity={brushProps.opacity}
                onOpacity={(opacity) => handleBrushPropsChange({ opacity })}
                color={brushProps.color}
                onSizeDrag={setSizeDragging}
                onOpacityDrag={setOpacityDragging}
                width={dockLayout.slidersWidth}
                dock={slidersDock}
                orientation="vertical"
              />
            )}
            {chrome.showDesktopMinimalCapsule && (
              <QuickCapsuleBar
                hasSelection={hasSelectionState}
                onToggleTimeline={() => setIsAnimationTimelineOpen(v => !v)}
                isTransformActive={isTransformActive}
                onImportMedia={openMediaImportPicker}
                {...popoverTriggers}
                variant="desktop"
                isPhone={isPhone}
                onOpenSettings={onOpenSettings}
                containerRef={containerRef}
                currentTool={currentTool}
                color={brushProps.color}
                canUndo={effectiveCanUndo}
                canRedo={effectiveCanRedo}
                mirrorX={viewportStateRef.current.mirrorX}
                onSelectTool={handleSelectTool}
                onUndo={handleScopedUndo}
                onRedo={handleScopedRedo}
                onOpenColor={() => openPanelOrDrawer('color')}
                onOpenLayers={() => openPanelOrDrawer('layers')}
                onOpenBrushes={() => openPanelOrDrawer('brushToolset')}
                onPickBrush={toggleBrushPicker}
                onToggle3D={() => openPanelOrDrawer('reference3d')}
                onOpenMixPad={() => openPanelOrDrawer('color')}
                onOpenFilters={() => openFilterRef.current()}
                onToggleMirrorX={() => viewportRef.current?.toggleMirrorX()}
                onFitView={() => fitViewport()}
                onClearLayer={clearActiveLayerWithUndo}
                onOpenPlugins={() => openPanelOrDrawer('quickKeys')}
                onToggleFullscreen={() => setCanvasFullscreen(!canvasFullscreen)}
              />
            )}
            </div>
            {splitViewOpen && !isPhone && (
              <SplitCanvasViewport
                renderPreview={renderNavigatorPreview}
                subscribePreview={subscribeSplitViewTick}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                renderRegion={renderViewportRegion}
                retainResolution={retainPreviewResolution}
                widthPercent={splitViewPct}
                onResizePercent={setSplitViewPct}
                onClose={() => setSplitViewOpen(false)}
              />
            )}
          </div>

          {!canvasFullscreen && pages.bar}
          {layerWorkflow?.kind === 'convert' && <ConvertToAnimModal layers={shotLayers} ids={layerWorkflow.ids}
            onClose={() => setLayerWorkflow(null)} onConfirm={opts => void convertLayersToAnimation(layerWorkflow.ids, opts)} />}
          {layerWorkflow?.kind === 'rename' && <BatchRenameOrderModal layers={shotLayers} ids={layerWorkflow.ids} folderId={layerWorkflow.folderId}
            canEdit={id => { const l = entryLayer(id); return Boolean(l && canManageLayer(l)); }}
            onClose={() => setLayerWorkflow(null)} onConfirm={opts => void applyBatchRenameAndOrder(layerWorkflow.ids, opts)} />}
          <input hidden ref={sequenceInput} type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) void celWorkflow.importImageSequence(files, exposure);
          }} />
          {pages.dialog}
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
                  setStudioOpen(false);
                  setXsheetOpen(false);
                  setLightCanvasDragMode(false);
                  spacingChart.close();
                  setIsAnimationTimelineOpen(false);
                }}
                autoBreakInstance={autoBreakInstance}
                onToggleAutoBreak={enabled => { setAutoBreakInstance(enabled); saveAutoBreakInstance(enabled); }}
                onRecomputeExposure={() => runAnimationEdit(handleRecomputeExposure)}
                arcTrackerOpen={arcTrackerOpen} arcMarking={arcMarking}
                onToggleArc={() => { setArcTrackerOpen(v => !v); setArcMarking(false); }}
                onToggleMark={() => setArcMarking(v => !v)}
                onClearArc={() => setArcTracks(list => list.map(track => ({ ...track, points: [] })))}
                onFlip={direction => {
                  const engine = animEngineRef.current;
                  if (engine) engine.goTo(scrubFlipFrame(engine.getTime(), direction, 1, animTimelineLength));
                }}
                onCleanScan={() => runAnimationEdit(handleCleanScan)}
                onSketchCleanup={() => {
                  const shown = celLayerOf(currentAnimEntry().entry);
                  const selected = activeLayerRef.current;
                  openCleanup(shown && selected && celOfLayer(layersRef.current, selected.id)?.celId === shown ? selected.id : shown ?? animFolder?.id);
                }}
                onSquiggleFill={() => runAnimationEdit(handleSquiggleFill)}
                tracks={animShownTracks}
                activeFolderId={animFolder?.id ?? null}
                subscribeThumbnails={subscribeThumbnails}
                getThumbnailsSnapshot={getThumbnailsSnapshot}
                celStack={celStack}
                onWantThumbnail={wantThumbnail}
                activeLayer={activeLayer}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                shapeControls={activeLayer?.layerType === 'vector' ? {
                  stroke: selectedStrokeIds.length > 1 ? undefined : vectorEngineRef.current?.getStrokes(activeLayer.id)
                    .find(s => s.id === (vectorSel?.strokeId ?? selectedStrokeIds[0])),
                  keys: activeLayer.meta?.vectorShapeKeys ?? [],
                  supported: !!layerManagerRef.current?.allowFullCanvasTextures,
                  update: canManageLayer(activeLayer) ? keys => {
                    commitLayerMetaUndo(activeLayer.id, { vectorShapeKeys: keys }, t.vectorShape.title);
                  } : undefined,
                } : undefined}
                onUpdateLayerKeyframes={activeLayer && canManageLayer(activeLayer) ? updateLayerKeyframes : undefined}
                onUpdateAdjustmentKeys={activeLayer && canManageLayer(activeLayer) ? updateAdjustmentKeys : undefined}
                liveKeyframeEval={liveKeyframePreview && activeLayer && liveKeyframePreview.layerId === activeLayer.id ? liveKeyframePreview.evaluated : null}
                showKeyframeHandles={showKeyframeHandles}
                onToggleKeyframeHandles={() => setShowKeyframeHandles((v) => !v)}
                showMotionPath={showMotionPath}
                onToggleMotionPath={toggleMotionPath}
                ownerNames={layerOwnerNames}
                can={{
                  createFolder: canCreateAnimFolder,
                  editFolder: Boolean(animFolder && canManageLayer(animFolder)),
                  editFps: canEditAnimationFps,
                  addCel: canAddCel(animFolder) || (!animFolder && canCreateAnimFolder),
                  editableEntryIds: new Set(animTracks.flatMap((t) => t.entries).filter((e) => { const l = animLayersById.get(e.id); return Boolean(l && canManageLayer(l)); }).map((e) => e.id)),
                  addableFolderIds: new Set(animFolders.filter((f) => canAddCel(f)).map((f) => f.id)),
                  staysOnFolderIds: new Set(animFolders.filter((f) => f.meta?.animation?.holdLast || canManageLayer(f)).map((f) => f.id)),
                }}
                onPlaceEntries={placeAnimationEntries}
                onShiftPicked={shiftPickedCels}
                onHoldPicked={holdPickedCels}
                onDeletePicked={(groups) => void deletePickedCels(groups)}
                rowOrder={timelineRowOrder}
                onMoveRow={isCanvasViewer ? undefined : moveTimelineRow}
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
                currentShotId={currentShotId}
                onSelectShot={switchShot}
                timelineLength={animTimelineLength}
                lengthIsSet={animSetLength > 0}
                onSetLength={setAnimationLength}
                lightTable={lightTable}
                onUpdateLightTable={updateLightTable}
                pegEdit={pegEdit}
                onPegEditChange={changePegEdit}
                pegSide={pegSide}
                onPegSideChange={changePegSide}
                onSetEntryHold={setEntryHoldByHand}
                onSetLastCelStaysOn={setLastCelStaysOn}
                onSetEntriesHold={(folderId, ids, n) => { setExposure(n); setAnimationEntriesHold(folderId, ids, n); }}
                onPlaceMouthShapes={(folderId, items) => void placeMouthShapes(folderId, items)}
                videos={timelineVideos}
                onChangeVideo={(id, video) => videoObjects.change(id, video)}
                onLinkVideoSound={(id, on) => void videoObjects.setLinked(id, on)}
                soundOfVideo={(id) => { const l = layersRef.current.find((x) => x.id === id); return (l && videoObjects.soundFor(l)?.id) ?? null; }}
                onSelectLayer={(id) => onSelectLayer?.(id)}
                onAddVideo={async (file, part) => Boolean(await videoObjects.add(file, part))}
                onImportVideoFrames={importVideoFrames}
                onBake3DKeyframes={bake3DKeyframesToTrack}
                onCreateFolder={() => void createAnimationFolder()}
                onDeleteTrack={(folderId) => void deleteAnimationTrack(folderId)}
                deleteTrackReason={deleteTrackReason}
                onDuplicateTrackBlank={(folderId) => void duplicateTrackAsBlank(folderId)}
                onAddFrame={() => void addAnimationFrame()}
                onDuplicateFrame={() => void duplicateAnimationFrame()}
                onReuseCel={(id) => void reuseAnimationCel(id)}
                onAddBlank={() => void addBlankAnimationFrame()}
                onKeyframePanelChange={setKeyframePanelOpen}
                onDeleteFrame={deleteAnimationFrame}
                onMoveFrame={moveAnimationFrame}
                onSetHold={n => { setExposure(n); setAnimationHold(n); }}
                onUpdateCelMeta={updateAnimationCelMeta}
                onUpdateLabels={setAnimationLabels}
                onRepeatEntries={repeatAnimationEntries}
                onOpenSpacing={(folderId, ids, currentId) => void celSpacing.open(folderId, ids, currentId)}
                onOpenCelColor={celColor.open}
                workflow={celWorkflow}
                onDropLayersToTimeline={celWorkflow.dropLayersToTimeline}
                onRenameInOrder={id => openBatchRename([id])}
                onJumpKeyframe={jumpAdjacentKeyframe}
                onToggleShared={toggleAnimationShared}
                onFpsChange={setAnimationFps}
                onSelectCell={selectAnimationCell}
                planExport={planAnimationExport}
                exportShots={exportShots}
                onExportComposite={exportComposite}
                planCelExport={planCelExport}
                confirmExport={() => confirm3DExport(layersRef.current, 'flat', t)}
                cameraLayer={cameraLayer}
                cameraWindowOpen={cameraWindowOpen}
                onToggleCameraWindow={() => setCameraWindowOpen((v) => !v)}
                cameraPreviewActive={cameraPreviewActive}
                onToggleCameraPreview={() => setCameraPreviewMode(!cameraPreviewActive)}
                lightWindowOpen={lightWindowOpen}
                onToggleLightWindow={() => {
                  if (lightWindowOpen && animRefTab !== 'light') return setAnimRefTab('light');
                  setAnimRefTab('light');
                  setLightWindowOpen((v) => !v);
                }}
                onOpenOnionWindow={() => { setAnimRefTab('onion'); setLightWindowOpen(true); }}
                playbackWindowOpen={playbackWindowOpen}
                onTogglePlaybackWindow={() => setPlaybackWindowOpen((v) => !v)}
                audioLayers={audioLayers}
                audioAssetSummaries={audioAssetSummaries}
                audioWindowOpen={audioWindowOpen}
                subtitleLayers={subtitleLayers}
                subtitleWindowOpen={subtitleWindowOpen}
                onToggleSubtitleWindow={() => setSubtitleWindowOpen((v) => !v)}
                onToggleAudioWindow={() => setAudioWindowOpen((v) => !v)}
                audioScrubEnabled={audioScrubEnabled}
                onToggleAudioScrub={() => setAudioScrubEnabled((v) => !v)}
                onToggleAudioMute={toggleAudioTrackMute}
                onUpdateAudioTrack={updateAudioTrack}
                storyboardOpen={storyboardOpen}
                storyboardCutCount={storyboardDoc.cuts.length}
                onToggleStoryboard={() => setStoryboardOpen((v) => !v)}
                studioOpen={studioOpen} onToggleStudio={() => setStudioOpen(v => !v)}
                onImportSequence={pickSequence}
                xsheetOpen={xsheetOpen}
                onToggleXSheet={() => setXsheetOpen((v) => !v)}
                deformWindowOpen={deformWindowOpen}
                onToggleDeformWindow={() => setDeformWindowOpen((v) => !v)}
                rigWindowOpen={rigWindowOpen}
                onToggleRigWindow={() => setRigWindowOpen((v) => !v)}
                motionBlurWindowOpen={motionBlurWindowOpen}
                onToggleMotionBlurWindow={() => setMotionBlurWindowOpen((v) => !v)}
                allLayers={layers}
              />
            </Suspense>
          )}
          {storyboardOpen && (
            <Suspense fallback={null}>
              {storyboardCaptureTarget && (
                <StoryboardCaptureOverlay
                  open
                  cutLabel={storyboardCaptureTarget.cutLabel}
                  canvasWidth={canvas.width}
                  canvasHeight={canvas.height}
                  storyboardAspectSpec={storyboardCaptureTarget.aspectSpec}
                  cameraRect={cameraLayer?.meta?.camera ? (() => {
                    const { corners } = evaluateCameraFrame(cameraLayer.meta.camera, cameraLayer.meta.keyframes,
                      animEngineRef.current?.getTime() ?? 0, canvas.width, canvas.height);
                    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
                    const x = Math.min(...xs), y = Math.min(...ys);
                    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
                  })() : null}
                  canvasToScreen={(x, y) => {
                    const p = viewportRef.current?.canvasToScreen(x, y) ?? { x, y };
                    const bounds = pixiAppRef.current?.canvas.getBoundingClientRect();
                    return { x: p.x + (bounds?.left ?? 0), y: p.y + (bounds?.top ?? 0) };
                  }}
                  screenToCanvas={(x, y) => viewportRef.current?.screenToCanvas(x, y) ?? { x, y }}
                  onCancel={() => setStoryboardCaptureTarget(null)}
                  onConfirm={async ({ cropRect, aspect }) => {
                    const dataUrl = await captureCanvasForStoryboard(cropRect);
                    if (canvasMetaRef.current?.id !== canvas.id) return;
                    if (dataUrl) updateStoryboardDoc(updateStoryboardCut(storyboardDocRef.current,
                      storyboardCaptureTarget.cutId, { thumbnailDataUrl: dataUrl, captureAspect: aspect }));
                    setStoryboardCaptureTarget(null);
                  }}
                />
              )}
              <StoryboardPanel
                open={storyboardOpen && !storyboardCaptureTarget}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                onStartInteractiveCapture={(cutId, cutLabel, aspectSpec) => setStoryboardCaptureTarget({ cutId, cutLabel, aspectSpec })}
                doc={storyboardDoc}
                onChange={updateStoryboardDoc}
                onClose={() => setStoryboardOpen(false)}
                canvasTitle={canvas.title}
                onCaptureCanvas={captureCanvasForStoryboard}
                pictureSource={storyboardPictureSource}
                shotLinks={storyboardShotLinks}
                onConvertToShots={canEditShots ? project => runAnimationEdit(() => createShotsFromStoryboard(project)) : undefined}
                onJumpToShot={switchShot}
                onApplyToTimeline={applyStoryboardToTimeline}
                onStartAudio={(startFrame, fpsVal, endFrame, loop) => {
                  const items = audioLayersRef.current
                    .filter((l) => isAudioLayerActiveInCurrentViewRef.current(l))
                    .map((l) => ({ layerId: l.id, meta: normalizeAudioTrackMeta(l.meta!.audio) }));
                  void audioPlayerRef.current?.startPlayback(items, startFrame, fpsVal, endFrame, {
                    rangeStart: 0,
                    rangeEnd: endFrame,
                    loop: Boolean(loop),
                  });
                }}
                onStopAudio={() => {
                  audioPlayerRef.current?.stopPlayback();
                }}
                hasAudioTracks={audioLayers.length > 0}
                onNotify={(msg) => warn(msg, 2400)}
              />
            </Suspense>
          )}
          {foilLookOpen && canvas && (
            <Suspense fallback={null}>
              <FoilLookWindow layers={layers} layerManagerRef={layerManagerRef} canvasWidth={canvas.width} canvasHeight={canvas.height} canKeep={canManageLayer} isMine={foilLayer.mayHoldMotion} onKeep={foilLayer.keepLook} onMotion={foilLayer.setMotion} title={canvas.title} />
            </Suspense>
          )}
          {cleanup && cleanup.canvasId === canvas.id && (
            <Suspense fallback={null}>
              <SketchCleanupWindow key={cleanup.id} {...cleanup} surface={containerRef.current}
                toCanvas={(x,y)=>viewportRef.current?.screenToCanvas(x,y)}
                foreground={brushProps.color || '#000000'} onClose={() => setCleanup(null)} />
            </Suspense>
          )}
          {isAnimationTimelineOpen && celColorOpen && (
            <Suspense fallback={null}>
              <CelColorWindow layers={layers} ops={celColor} brushColor={brushProps.color || '#000000'} />
            </Suspense>
          )}
          {isAnimationTimelineOpen && spacingOpen && (
            <Suspense fallback={null}>
              {inbetweenOpen ? <InbetweenWindow ops={inbetween} /> : <SpacingChartWindow tracks={animTracks} ops={celSpacing} onDraw={inbetween.open} />}
            </Suspense>
          )}
          {isAnimationTimelineOpen && (studioOpen || cameraWindowOpen || lightWindowOpen || audioWindowOpen || subtitleWindowOpen || xsheetOpen || playbackWindowOpen || deformWindowOpen || rigWindowOpen || motionBlurWindowOpen) && (
            <WorkspaceAnimRuntimeConsumer>
              {({ animFrame, animPlaying }) => (
                <>
                  {studioOpen && animationEngine && createPortal(
                    <Suspense fallback={null}>
                      <AnimationCelStudio embedded={studioDocked} layers={shotLayers} tracks={animTracks} activeFolderId={animFolder?.id ?? null}
                        engine={animationEngine} frame={animFrame} length={animTimelineLength} playing={animPlaying}
                        pictures={{ thumbnails: {}, celStack, subscribeThumbnails, getThumbnailsSnapshot, onWant: wantThumbnail }}
                        workflow={celWorkflow} ripple={animRipple} onRipple={toggleAnimRipple} autoBreak={autoBreakInstance}
                        onAutoBreak={() => { setAutoBreakInstance(!autoBreakInstance); saveAutoBreakInstance(!autoBreakInstance); }}
                        solo={studioSolo} onSolo={() => setStudioSolo(v => !v)} onClose={() => setStudioOpen(false)}
                        onTrack={id => selectAnimationCell(id, animFrame)} onConvert={convertStudioCel}
                        onNew={plain => void addAnimationFrame(plain)} onRename={() => animFolder && openBatchRename([animFolder.id])}
                        onImport={pickSequence} onHold={setAnimationHold} exposure={exposure} setExposure={setExposure} />
                    </Suspense>, toolDockHosts.celStudio)}
                  {deformWindowOpen && (
                    <Suspense fallback={null}>
                      <DeformAnimationWindow
                        open={deformWindowOpen}
                        onClose={() => setDeformWindowOpen(false)}
                        activeLayer={activeLayer ?? null}
                        canEdit={Boolean(activeLayer && canManageLayer(activeLayer))}
                        addPinMode={deformAddPinMode}
                        onToggleAddPinMode={deformPinLayerId ? setDeformAddPinMode : undefined}
                        selectedPinId={deformSelectedPinId}
                        onDeleteSelectedPin={deformPinLayerId && deformSelectedPinId
                          ? () => handleDeleteDeformPin(deformPinLayerId, deformSelectedPinId)
                          : undefined}
                        currentFrame={animFrame}
                        timelineEndFrame={Math.max(0, animTimelineLength - 1)}
                        shapeChanged={Boolean(activeLayer && deformShapeChangedIds.has(activeLayer.id))}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                        onEnableOrRebuild={(mode, opts) =>
                          activeLayer ? handleEnableOrRebuildDeform(activeLayer.id, mode, opts) : Promise.resolve()
                        }
                        onUpdateDeformMeta={(next) => {
                          if (activeLayer) commitLayerMetaUndo(activeLayer.id, { deformAnim: next }, t.deformAnim.title);
                        }}
                        onBakeToCels={(s, e) =>
                          activeLayer ? handleBakeDeformToCels(activeLayer.id, s, e) : Promise.resolve()
                        }
                        bakeProgress={deformBakeProgress}
                      />
                    </Suspense>
                  )}
                  {rigWindowOpen && (
                    <Suspense fallback={null}>
                      <SkeletonRigWindow
                        open={rigWindowOpen}
                        onClose={() => setRigWindowOpen(false)}
                        rigGroupLayer={activeRigGroupLayer}
                        childLayers={activeRigGroupLayer ? layers.filter((l) => l.parentId === activeRigGroupLayer.id) : []}
                        canEdit={Boolean(!isGuest && !isCanvasViewer && (!activeRigGroupLayer || canManageLayer(activeRigGroupLayer)))}
                        currentFrame={animFrame}
                        timelineEndFrame={Math.max(0, animTimelineLength - 1)}
                        canvasWidth={canvas.width}
                        canvasHeight={canvas.height}
                        mode={rigMode}
                        onModeChange={setRigMode}
                        selectedBoneId={rigSelectedBoneId}
                        onSelectBone={setRigSelectedBoneId}
                        weightBrush={rigWeightBrush}
                        onWeightBrushChange={setRigWeightBrush}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                        onCreateRigGroup={(tpl) => void handleCreateRigGroup(tpl)}
                        onUpdateRigMeta={(next) => {
                          if (activeRigGroupLayer) commitLayerMetaUndo(activeRigGroupLayer.id, { rig: next }, t.skeletonRig.title);
                        }}
                        onBindLayerRigid={(lid, bid) => {
                          if (activeRigGroupLayer) handleBindLayerRigid(activeRigGroupLayer.id, lid, bid);
                        }}
                        onBindLayerSkinned={(lid) =>
                          activeRigGroupLayer ? handleBindLayerSkinned(activeRigGroupLayer.id, lid) : Promise.resolve()
                        }
                        onUnbindLayer={(lid) => {
                          if (!activeRigGroupLayer?.meta?.rig) return;
                          const rig = activeRigGroupLayer.meta.rig;
                          commitLayerMetaUndo(activeRigGroupLayer.id, { rig: { ...rig, bindings: rig.bindings.filter((b) => b.layerId !== lid) } }, t.skeletonRig.unbind);
                        }}
                        onRecomputeWeights={(lid) =>
                          activeRigGroupLayer ? handleRecomputeRigWeights(activeRigGroupLayer.id, lid) : Promise.resolve()
                        }
                        onBakeToCels={(s, e) =>
                          activeRigGroupLayer ? handleBakeRigToCels(activeRigGroupLayer.id, s, e) : Promise.resolve()
                        }
                        bakeProgress={rigBakeProgress}
                      />
                    </Suspense>
                  )}
                  {motionBlurWindowOpen && (
                    <Suspense fallback={null}>
                      <MotionBlurWindow
                        open={motionBlurWindowOpen}
                        onClose={() => setMotionBlurWindowOpen(false)}
                        targetLayer={activeLayer ?? null}
                        cameraLayer={cameraLayer}
                        canEdit={Boolean(!isGuest && !isCanvasViewer && (!activeLayer || canManageLayer(activeLayer)))}
                        onUpdateMotionBlur={handleUpdateMotionBlur}
                      />
                    </Suspense>
                  )}
                  {xsheetOpen && (
                    <Suspense fallback={null}>
                      <XSheetDrawer
                        open={xsheetOpen} layers={shotLayers} workflow={celWorkflow}
                        onClose={() => setXsheetOpen(false)}
                        tracks={animTracks}
                        audioLayers={audioLayers}
                        activeFolderId={animFolder?.id ?? null}
                        currentFrame={animFrame}
                        totalFrames={animTimelineLength}
                        fps={animationEngine?.getFps() ?? 24}
                        labels={animFolder?.meta?.animation?.labels}
                        editableEntryIds={new Set(animTracks.flatMap((tr) => tr.entries).filter((e) => { const l = animLayersById.get(e.id); return Boolean(l && canManageLayer(l)); }).map((e) => e.id))}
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
                        layers={layers}
                        onUpdateLayerDepth={updateLayerDepthWithUndo}
                      />
                    </Suspense>
                  )}
                  {lightWindowOpen && createPortal(
                    <Suspense fallback={null}>
                      <LightTableWindow
                        open={lightWindowOpen}
                        embedded={onionDocked}
                        tab={animRefTab}
                        onTabChange={setAnimRefTab}
                        onionPanel={animationEngine ? <OnionSkinPanel engine={animationEngine} /> : null}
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
                        pegEdit={pegEdit}
                        onPegEditChange={changePegEdit}
                        pegSide={pegSide}
                        onPegSideChange={changePegSide}
                        onToggleCanvasDragMode={() => {
                          if (!lightCanvasDragMode) changePegEdit(false);
                          setLightCanvasDragMode((v) => !v);
                        }}
                        onUpdateLightTable={updateLightTable}
                      />
                    </Suspense>,
                    toolDockHosts.onion,
                  )}
                  {playbackWindowOpen && animationEngine && (
                    <Suspense fallback={null}>
                      <PlaybackPanelWindow engine={animationEngine} canEditFps={canEditAnimationFps}
                        onFpsChange={setAnimationFps} onClose={() => setPlaybackWindowOpen(false)}
                        onPlayFilm={shotFolders.length ? playFilm : undefined} />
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
                        onStartPlaybackAtFrame={(f) => {
                          if (!animationEngine) return;
                          animationEngine.goTo(f);
                          if (!animationEngine.getIsPlaying()) animationEngine.play();
                        }}
                        onStopPlayback={() => {
                          if (animationEngine?.getIsPlaying()) animationEngine.pause();
                        }}
                        isInVoiceChat={Boolean(voiceState?.isInVoice)}
                        onLeaveVoiceChat={() => leaveVoice?.()}
                      />
                    </Suspense>
                  )}
                  {subtitleWindowOpen && (
                    <Suspense fallback={null}>
                      <SubtitleTrackWindow
                        open={subtitleWindowOpen}
                        onClose={() => setSubtitleWindowOpen(false)}
                        subtitleLayers={subtitleLayers}
                        fps={animationEngine?.getFps() ?? 24}
                        currentFrame={animFrame}
                        canCreate={!isGuest && !isCanvasViewer && Boolean(onCreateLayer)}
                        canEditLayer={canManageLayer}
                        storyboardDoc={storyboardDoc}
                        onUpdateStoryboard={updateStoryboardDoc}
                        onCreateSubtitleTrack={(name, meta) => void createSubtitleTrack(name, meta)}
                        onUpdateSubtitleTrack={updateSubtitleTrack}
                        onDeleteSubtitleTrack={(id) => void deleteSubtitleTrack(id)}
                        onGoToFrame={(f) => animationEngine?.goTo(f)}
                      />
                    </Suspense>
                  )}
                </>
              )}
            </WorkspaceAnimRuntimeConsumer>
          )}
          {liveLayers.dialogs}
          {m4Tools.colorizeOpen && (
            <Suspense fallback={null}>
              <ColorizeMaskModal
                isOpen={m4Tools.colorizeOpen}
                onClose={() => m4Tools.setColorizeOpen(false)}
                layers={layers.filter((l) => l.layerType === 'raster').map((l) => ({ id: l.id, name: l.name }))}
                activeLayerId={m4Tools.colorizeLayerId ?? activeLayer?.id ?? null}
                currentColor={brushProps.color}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                readLayerRgba={m4Tools.readLayerRgba}
                onColorize={m4Tools.colorizeLayer}
              />
            </Suspense>
          )}
          {m4Tools.paintAdjOpen && activeLayer?.layerType === 'raster' && (
            <Suspense fallback={null}>
              <PaintOnAdjustmentModal
                isOpen={m4Tools.paintAdjOpen}
                onClose={() => m4Tools.setPaintAdjOpen(false)}
                layerName={activeLayer.name}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                readActiveLayerRgba={() => m4Tools.readLayerRgba(activeLayer.id)}
                onApplyAdjustment={(job, label, options) => m4Tools.applyPixelJob(activeLayer.id, label, { type: 'adjust', ...job }, options)}
              />
            </Suspense>
          )}
          {snapshots.open && canvas && (
            <Suspense fallback={null}>
              <CanvasSnapshotsModal
                onClose={() => snapshots.setOpen(false)}
                canvasId={canvas.id}
                canvasWidth={canvas.width}
                canvasHeight={canvas.height}
                isRoom={!isOffline || isP2PRoomActive}
                readOnly={isGuest || isCanvasViewer}
                currentPreview={snapshots.currentPreview}
                onCapture={snapshots.capture}
                onPrepareRestore={snapshots.prepare}
                onRestore={snapshots.restore}
              />
            </Suspense>
          )}
          {m4Tools.smartPatchOpen && m4Tools.smartPatchRgba && activeLayer?.layerType === 'raster' && (
            <Suspense fallback={null}>
              <SmartPatchModal
                sourceRgba={m4Tools.smartPatchRgba}
                width={canvas.width}
                height={canvas.height}
                layerName={activeLayer.name}
                onApply={(job, options) => m4Tools.applyPixelJob(activeLayer.id, t.toolsM6.smartPatchTitle, { type: 'patch', ...job }, options)}
                onClose={() => m4Tools.setSmartPatchOpen(false)}
              />
            </Suspense>
          )}
          {m4Tools.filterMaskOpen && m4Tools.filterMaskRgba && (() => {
            const target = layers.find((l) => l.id === (m4Tools.filterMaskLayerId ?? activeLayer?.id));
            if (!target) return null;
            return (
              <Suspense fallback={null}>
                <FilterMaskModal
                  key={target.id}
                  sourceRgba={m4Tools.filterMaskRgba}
                  width={canvas.width}
                  height={canvas.height}
                  layerName={target.name}
                  initialMasks={target.meta?.filterMasks}
                  onSaveMasks={(masks) => m4Tools.saveLayerFilterMasks(target.id, masks)}
                  bakeBlockedReason={target.layerType !== 'raster' ? t.toolsM6.bakeNeedsRaster
                    : canEditPixels(target) && canManageLayer(target) ? null : t.toolsM6.bakeLocked}
                  onBake={(masks, options) => m4Tools.bakeFilterMasks(target.id, masks, t.toolsM6.filterMaskTitle, options)}
                  onClose={() => m4Tools.setFilterMaskOpen(false)}
                />
              </Suspense>
            );
          })()}
          {m4Tools.channelOpsOpen && activeLayer?.layerType === 'raster' && (
            <Suspense fallback={null}>
              <ChannelSplitMergeModal
                activeLayerName={activeLayer.name}
                rasterLayers={layers.filter((l) => l.layerType === 'raster')}
                onSplit={m4Tools.splitActiveLayerChannels}
                onMerge={m4Tools.mergeChannelsIntoLayer}
                onClose={() => m4Tools.setChannelOpsOpen(false)}
              />
            </Suspense>
          )}
          {freqSep.modal}
          {splitColorLayerId && (() => {
            const target = layers.find((l) => l.id === splitColorLayerId);
            if (!target) return null;
            return (
              <Suspense fallback={null}>
                <SplitLayerByColorModal
                  key={target.id}
                  layerName={target.name}
                  analyze={() => splitByColor.analyze(target.id)}
                  onSplit={(settings) => splitByColor.split(target.id, settings)}
                  onClose={() => { splitByColor.forget(); setSplitColorLayerId(null); }}
                />
              </Suspense>
            );
          })()}
          {isBrushSettingsOpen && isBrushTool(currentTool) && (
            <Suspense fallback={null}>
              <BrushSettingsModal
                key={selectedBrushId}
                tool={currentTool}
                brushProps={brushProps}
                onChange={handleBrushPropsChange}
                onReset={resetBrushTool}
                onUploadTip={(file) => void handleUploadCustomBrush(file)}
                onClearTip={handleClearCustomBrush}
                onTipFromSelection={hasSelectionState ? () => void handleTipFromSelection() : undefined}
                onImportBrushes={() => { setIsBrushSettingsOpen(false); openBrushToolset(); }}
                renderPreview={() => brushRendererRef.current?.renderPreview() ?? null}
                onClose={() => setIsBrushSettingsOpen(false)}
                savePresetName={savePreset && savePreset.id === selectedBrushId ? savePreset.name : null}
                onSaveToPreset={handleSaveBrushToPreset}
                variation={brushVariation}
                onChangeVariation={setBrushVariation}
                onVary={varyBrush}
                onRevertVary={revertBrushVariation}
                canRevertVary={canRevertBrushVariation}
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

          {chrome.showStatusBar && !chrome.showLegacyTouchChrome && (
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
                  grayscaleView={grayscaleView}
                  onToggleGrayscaleView={toggleGrayscaleView}
                  wrapAroundEnabled={wrapAroundEnabled}
                  onToggleWrapAround={onToggleWrapAround}
                  gridSlotsEnabled={roomGrid.enabled}
                  onOpenGridSlots={() => setIsGridSlotsOpen((v) => !v)}
                  laserActive={isLaserActive}
                  onToggleLaser={!isOffline || isP2PRoomActive ? () => setIsLaserActive((v) => !v) : undefined}
                  onOpenRuler={() => openRulerModal()}
                  onOpenReference={openUnifiedReference}
                  splitViewEnabled={splitViewOpen}
                  onToggleSplitView={!isPhone ? () => setSplitViewOpen((v) => !v) : undefined}
                  onOpenFilters={() => openFilterRef.current()}
                  onOpenAlign={() => openAlign()}
                  onOpenResize={openResize}
                  onOpenRadial={() => {
                    if (transformLayerIdRef.current || filterModalOpenRef.current) return;
                    openDesktopPopupAt(getViewCenter() ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 }, 'touch');
                  }}
                />
              )}
            </ViewportConsumer>
          )}
          {renderSlidersSlot('bottom')}
          {showDesktopDocks && <DockRow panels={panelDefs} />}
        </div>

        {renderSlidersSlot('right', 'inner')}
        {showDesktopDocks && <DockColumn side="right" panels={panelDefs} />}
        {!railRight && renderSlidersSlot('right', 'betweenRailAndDock')}
        {!railRight && renderSlidersSlot('right')}
      </div>

      {/* Floating windows: seamlessly available in professional desktop, tablet-minimal, and desktop-minimal modes */}
      <FloatingPanels docks={showDesktopDocks} popoutPanels={chrome.showPopoutPanels ? panelDefs : []}
        panels={!chrome.showFloatingPanels ? []
          : isTouchCanvasMode || workspaceModeState.mode === 'pocket' ? panelDefs.filter((def) => touchFloats.includes(def.id))
            : showDesktopDocks ? panelDefs : panelDefs.filter((def) => def.id !== mobileSheet)} />
      <ColorDropOverlay controller={colorDrop} />
      <MobilePanelSheet
        def={!canvasFullscreen && (isTouchCanvasMode || workspaceModeState.mode !== 'professional') ? mobilePanel : null}
        placement={chrome.drawerPlacement}
        canFloat={chrome.showFloatingPanels}
        onDetachFloat={(id, at) => {
          closeMobileSheet();
          floatFromDrawer(id, at);
        }}
        onMinimizePill={(id, at) => {
          closeMobileSheet();
          ballFromDrawer(id, at);
        }}
        quickTabs={[
          { id: 'toolPicker', label: t.navbar.tools, icon: <Grid2x2 /> },
          ...(!OfflineSessionStore.isOfflineCanvas(canvas.id) && chrome.showLegacyTouchChrome
            ? [{ id: 'members' as const, label: getPanelDisplayTitle('members', t), icon: renderPanelIcon('members') }] : []),
          { id: 'navigator', label: getPanelDisplayTitle('navigator', t), icon: <Compass /> },
          { id: 'color', label: getPanelDisplayTitle('color', t), icon: <Palette /> },
          { id: 'subView', label: t.subView.title, icon: <ImageIcon /> },
          { id: 'autoActions', label: t.autoActions.title, icon: <ListVideo /> },
          { id: 'brushToolset', label: t.brushPreset.toolset, icon: <Paintbrush /> },
          { id: 'layers', label: getPanelDisplayTitle('layers', t), icon: <Layers /> },
          { id: 'layerProps', label: getPanelDisplayTitle('layerProps', t), icon: renderPanelIcon('layerProps') },
          { id: 'reference3d', label: getPanelDisplayTitle('reference3d', t), icon: renderPanelIcon('reference3d') },
          { id: 'toolProps', label: t.toolOptions.title, icon: <Sliders /> },
        ]}
        onSelectTab={openMobileSheet}
        onClose={closeMobileSheet}
      />

      <AnchoredToolPopover anchor={toolPopover?.anchor ?? null} target={toolPopover?.target ?? null}
        initialTab={toolPopover?.initialTab} tabs={popoverTabs} title={popoverLabels.title}
        expandLabel={popoverLabels.expandPanel} closeLabel={t.common.close} onClose={closeToolPopover}
        onExpand={id => {
          closeToolPopover();
          openPanelOrDrawer(popoverPanelId(id));
        }} />
      <GamepadLayer />
      <TabletExpressKeysLayer />

      {isResizeModalOpen && (
        <Suspense fallback={null}>
          <ResizeCanvasModal
            convertFromInfinite={isInfiniteCanvas}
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

      <DesktopPopupPalette
        isOpen={isDesktopPopupOpen}
        position={desktopPopupPos}
        triggerSource={popupTriggerSource}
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
        quickActions={{
          canUndo: effectiveCanUndo,
          canRedo: effectiveCanRedo,
          onUndo: handleScopedUndo,
          onRedo: handleScopedRedo,
          onFlipCanvas: () => viewportRef.current?.toggleMirrorX(),
          onToggleRuler: () => openRulerModal(),
          onToggleReference: openUnifiedReference,
          onToggle3D: () => openPanelOrDrawer('reference3d'),
          onClearSelection: () => editSelectionFromUser('selection.clear'),
          onClearLayer: clearActiveLayerWithUndo,
          onFitView: () => fitViewport(),
          onToggleMinimal: () => workspaceModeActions.toggleMinimalMode(isPhone),
          onOpenMixPad: () => openPanelOrDrawer('color'),
        }}
        brush={{ size: sizeValue, opacity: brushProps.opacity, flow: brushProps.flow, tipAngle: brushProps.tipAngle ?? 0, color: brushProps.color }}
        onBrushChange={({ size, ...rest }) => {
          if (size !== undefined) setSizeValue(size);
          if (Object.keys(rest).length) handleBrushPropsChange(rest);
        }}
        layers={isDesktopPopupOpen ? layers : undefined}
        activeLayerId={activeLayer?.id ?? null}
        onSelectLayer={(id) => { if (!autoActionBusyRef.current && !canvasBusyLock.isLocked()) onSelectLayer?.(id); }}
        onToggleLayerVisible={(layer) => {
          if (canvasBusyLock.isLocked()) return;
          if (isOffline) updateLayerPropsFromPanel(layer.id, { isVisible: !layer.isVisible });
          else onToggleVisibility?.(layer);
        }}
        onLayerOpacity={(id, opacity) => { if (!canvasBusyLock.isLocked()) updateLayerPropsFromPanel(id, { opacity }); }}
      />

      {!alignDocked && <ToolDockSlot host={toolDockHosts.align} />}
      {!filterDocked && <ToolDockSlot host={toolDockHosts.filters} />}
      {!studioDocked && <ToolDockSlot host={toolDockHosts.celStudio} />}
      {!onionDocked && <ToolDockSlot host={toolDockHosts.onion} />}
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
          layerName={currentFilterTargets.length > 1
            ? `${activeLayer?.name ?? currentFilterTargets[0].model.name} (+${currentFilterTargets.length - 1})`
            : (activeLayer?.name ?? '')}
          layerType={currentFilterTargets.some((entry) => entry.model.layerType === 'raster') ? 'raster' : activeLayer?.layerType}
          histogram={filterHistogram} histogramSample={filterHistogramSample} target={filterTargetOptions}
          onReadThumbnail={filterCallbacks.readThumbnail} onStartPoint={filterCallbacks.startPoint}
          onChoose={chooseFilter} onBack={() => chooseFilter(null)} onClose={closeFilters}
          onPreview={filterCallbacks.parameters} onPreviewJob={filterCallbacks.libraryPreview}
          onApply={(values, last) => layerFilterId ? runLayerFilter({ id: layerFilterId, values, ...(last ? { last } : null) }, false) : Promise.resolve(false)}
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

      {isColorRefOpen && <Suspense fallback={null}><ColorReferenceModal
        isOpen={isColorRefOpen}
        busy={filterBusy}
        target={filterTargetOptions}
        layers={layers.filter((l) => l.id !== activeLayer?.id && l.layerType !== 'adjustment' && l.layerType !== 'mask')
          .map((l) => ({ id: l.id, name: l.name }))}
        readStats={filterCallbacks.colorStats}
        readSourceStats={filterCallbacks.colorSourceStats}
        onClose={closeFilters}
        onPreview={filterCallbacks.colorTransfer}
        onApply={(values) => runLayerFilter({ id: 'colorTransfer', values }, false)}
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

      {clearDialog && clearDialog.canvasId === canvas?.id && (
        <AtelierModal title={t.layers.clearAnimFolderTitle} icon={<AlertCircle />} width="sm" dialogKind="confirm"
          onClose={() => setClearDialog(null)}>
          <div data-testid="clear-anim-folder-dialog" className="flex flex-col gap-3">
            <p className="text-sm text-neutral-300">{t.layers.clearAnimFolderDesc}</p>
            <button type="button" autoFocus data-testid="clear-anim-current-frame" className={modalButton.primary}
              onClick={() => clearActiveLayerWithUndo({ animationScope: 'current-frame' })}>
              {clearDialog.mask ? t.layers.clearAnimCurrentSelection : t.layers.clearAnimCurrentFrame}
            </button>
            <button type="button" data-testid="clear-anim-all-frames" className={modalButton.danger}
              onClick={() => clearActiveLayerWithUndo({ animationScope: 'all-frames' })}>
              {(clearDialog.mask ? t.layers.clearAnimAllSelection : t.layers.clearAnimAllFrames).replace('{count}', String(clearDialog.count))}
            </button>
            <button type="button" data-testid="clear-anim-cancel" className={modalButton.secondary}
              onClick={() => setClearDialog(null)}>{t.common.cancel}</button>
          </div>
        </AtelierModal>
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
