import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { filterTopLevelSelectedLayers, type AdjustmentKind, type CanvasModel, type LayerModel } from '@atelier/shared';
import { planLayerMerge } from './layerMergePlan';
import type { BatchLayerTarget } from '../../engine/batchAutoActionRunner';
import type { LayerManager } from '../../engine/LayerManager';
import { canP2PDeleteLayer, canP2PUpdateLayer, resolveP2PLayerAcl } from '../../engine/p2p/p2pLayerAcl';
import type { SelectionEngine } from '../../engine/SelectionEngine';
import { setCanvasFullscreen } from '../../engine/touchGestures';
import type { CanvasViewport } from '../../engine/Viewport';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import type { FilterCompositeMemoryPlan } from '../../utils/filterMemoryGuard';
import type { BatchAutoActionModalProps } from '../BatchAutoActionModal';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { MobilePanelDef } from './DockSystem';
import { dockActions, type PanelId } from './dockStore';
import { setSimpleMode } from './touchCanvasPrefs';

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

interface CommandPaletteBridgeDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'onCreateLayer' | 'onRegisterCommandPaletteBridge' | 'onToggleLock' | 'onToggleVisibility'
> {
  canvas: CanvasModel | null;
  isCanvasPresented: boolean;
  isEngineReady: boolean;
  activeLayerRef: RefObject<LayerModel | null>;
  selectedLayerIdsRef: RefObject<Set<string>>;
  autoActionBusyRef: RefObject<boolean>;
  layersRef: RefObject<LayerModel[]>;
  isGuest: boolean;
  isCanvasViewer: boolean;
  p2pLayerAcl: {
    myUserId: string;
    isHost: boolean;
    request: (layerId: string, action: 'unlock' | 'lock') => void;
  } | undefined;
  canManageLayer: (layer: LayerModel) => boolean;
  canEditPixels: (layer: LayerModel) => boolean;
  filterMenuOpen: boolean;
  isColorCurvesOpen: boolean;
  isGradientMapOpen: boolean;
  adjustmentEditor: { open: boolean } | null;
  readonly runBatchLayers: CanvasCommandPaletteBridge['runBatchLayers'];
  selectionEngineRef: RefObject<SelectionEngine | null>;
  getMergeBelow: (top: LayerModel) => LayerModel | undefined;
  isRedrawnLayer: (layer: LayerModel) => boolean;
  canUndoState: boolean;
  canRedoState: boolean;
  isOffline: boolean;
  isAdmin: boolean;
  getFilterLayer: () => ReturnType<LayerManager['getLayerItem']> | null;
  canCreateFilterLayer: boolean;
  filterMemoryPlan: FilterCompositeMemoryPlan;
  canUseFilterTool: (tool: 'liquify' | 'mesh') => boolean;
  alignOpen: boolean;
  isTouchCanvasMode: boolean;
  mobileSheet: MobilePanelDef['id'] | null;
  shortcutActionsRef: RefObject<{
    undo: () => void;
    redo: () => void;
    duplicateLayers: (layerIds: string[]) => void;
    mergeLayers: (layerIds: string[]) => void;
    deleteLayer: (layerId: string) => void;
    selection: { invert: () => void; copyMerged: () => void };
    clearSelection: () => void;
    toggleQuickMask: () => void;
  }>;
  viewportRef: RefObject<CanvasViewport | null>;
  fitViewport: (fit: boolean) => void;
  zoomAtViewCenter: (factor: number) => void;
  readonly createLayerFromDock: (type: 'raster' | 'vector') => void;
  openMobileSheet: (id: MobilePanelDef['id']) => void;
  closeMobileSheet: () => void;
  groupLayers: (ids: string[]) => Promise<void>;
  updateLayerPropsFromPanel: (layerId: string, props: Partial<LayerModel>) => void;
  isAnimationTimelineOpen: boolean;
  simpleModeActive: boolean;
  setIsAnimationTimelineOpen: Dispatch<SetStateAction<boolean>>;
  setIsColorStudioOpen: Dispatch<SetStateAction<boolean>>;
  setRulerModalWindow: (win: null) => void;
  setIsRulerModalOpen: Dispatch<SetStateAction<boolean>>;
  closeFilters: () => void;
  closeAdjustmentDialog: () => void;
  openFilterRef: RefObject<(id?: string) => void>;
  setAlignOpen: (open: boolean) => void;
  readonly openAlign: () => void;
  createAdjustmentLayer: (kind: AdjustmentKind) => Promise<void>;
}

export function useCommandPaletteBridge(deps: CommandPaletteBridgeDeps) {
  const {
    canvas, isCanvasPresented, isEngineReady, activeLayerRef, selectedLayerIdsRef, autoActionBusyRef,
    layersRef, isGuest, isCanvasViewer, p2pLayerAcl, canManageLayer, canEditPixels, filterMenuOpen,
    isColorCurvesOpen, isGradientMapOpen, adjustmentEditor, onRegisterCommandPaletteBridge,
    selectionEngineRef, getMergeBelow, isRedrawnLayer, canUndoState, canRedoState, onCreateLayer,
    isOffline, isAdmin, getFilterLayer, canCreateFilterLayer, filterMemoryPlan, canUseFilterTool,
    alignOpen, isTouchCanvasMode, mobileSheet, shortcutActionsRef, viewportRef, fitViewport,
    zoomAtViewCenter, openMobileSheet, closeMobileSheet, groupLayers, updateLayerPropsFromPanel,
    onToggleVisibility, onToggleLock, isAnimationTimelineOpen, simpleModeActive, setIsAnimationTimelineOpen,
    setIsColorStudioOpen, setRulerModalWindow, setIsRulerModalOpen, closeFilters, closeAdjustmentDialog,
    openFilterRef, setAlignOpen, createAdjustmentLayer,
  } = deps;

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
      runBatchLayers: deps.runBatchLayers,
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
        const mergePlan = planLayerMerge(layersRef.current, paletteLayerIds(),
          (target) => canManageLayer(target) && (!paletteP2PActor || target.ownerId === paletteP2PActor.userId),
          () => true);
        const mergeTarget = mergePlan.kind === 'down' ? mergePlan.target : null;
        const below = mergeTarget && getMergeBelow(mergeTarget);
        const groupTargets = selectedLayerIdsRef.current.size
          ? filterTopLevelSelectedLayers(layersRef.current, selectedLayerIdsRef.current)
          : layer && layer.layerType !== 'mask' ? [layer] : [];
        const canUsePixelFilter = layer?.layerType !== 'adjustment';
        return {
          canUndo: canUndoState,
          canRedo: canRedoState,
          canDuplicateLayer: Boolean(layer && layer.layerType !== 'mask' && onCreateLayer),
          canMergeLayerDown: paletteCanEdit() && (mergePlan.kind === 'flatten' ? Boolean(onCreateLayer) :
            Boolean(mergeTarget && below && !isRedrawnLayer(below) && below.layerType !== 'group'
              && below.layerType !== 'adjustment' && paletteCanDeleteLayer(mergeTarget) && canManageLayer(below)
              && (!paletteP2PActor || canEditPixels(below)))),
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
      addRasterLayer: () => { if (paletteCanEdit()) deps.createLayerFromDock('raster'); },
      addVectorLayer: () => { if (paletteCanEdit()) deps.createLayerFromDock('vector'); },
      duplicateLayer: () => {
        const layer = activeLayerRef.current;
        if (layer && paletteCanEdit()) shortcutActionsRef.current.duplicateLayers([layer.id]);
      },
      mergeLayerDown: () => {
        if (paletteBridgeRef.current?.getAvailability().canMergeLayerDown) shortcutActionsRef.current.mergeLayers(paletteLayerIds());
      },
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
          else deps.openAlign();
        } else if (id === 'celStudio' || !isTouchCanvasMode) {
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

  return { paletteCanUpdateLayer, paletteCanDeleteLayer, paletteP2PActor };
}
