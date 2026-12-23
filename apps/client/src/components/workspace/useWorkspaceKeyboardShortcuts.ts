import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { LayerModel, LayerType, BlendMode, ToolType } from '@atelier/shared';
import { ShortcutManager } from '../../engine/ShortcutManager';
import { RulerManager } from '../../engine/RulerManager';
import { toggleGrayscaleView } from '../../engine/color/grayscaleView';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { ALL_SUB_TOOLS, ALL_TOOLS, TOOL_CATEGORIES, type ToolCategoryId } from './toolCatalog';
import { getDesktopPopupPaletteEnabled, getSpringToolKeysEnabled } from '../../engine/inputPreferences';
import { createSpringToolKey, type ToolSnapshot } from './springToolKey';
import { getBrushExperienceState, setBrushEraseMode } from '../../engine/brushExperiencePrefs';
import { currentTranslations } from '../../locales';
import { isCommandPaletteShortcut } from '../../utils/commandPaletteRegistry';
import { requestTimelineZoom } from '../../utils/timelineView';

export interface WorkspaceKeyboardShortcutActions {
  undo: () => void;
  redo: () => void;
  clearSelection: () => void;
  selectionKey: (ev: KeyboardEvent) => boolean;
  vectorKey: (ev: KeyboardEvent) => boolean;
  selection: {
    has: () => boolean;
    canPaste: () => boolean;
    invert: () => void;
    copy: () => void;
    /** 合併拷貝 (Ctrl+Shift+C): the visible canvas, clipped to the selection when there is one */
    copyMerged: () => void;
    cut: () => void;
    clear: () => void;
    paste: () => void;
  };
  toggleQuickMask: () => void;
  openLayerSearch: () => void;
  createLayer?: (name: string, blendMode?: BlendMode, layerType?: LayerType, aboveLayerId?: string) => unknown;
  groupLayers: (ids: string[]) => Promise<unknown> | void;
  copyLayers: (ids: string[]) => void;
  pasteLayers: () => Promise<unknown> | void;
  duplicateLayers: (ids: string[]) => void;
  mergeLayers: (ids: string[]) => void;
  deleteLayer: (id: string) => Promise<unknown> | void;
  transform: (mode: 'mesh' | 'puppet') => void;
  activateCategoryShortcut: (categoryId: ToolCategoryId) => void;
  selectSubTool: (subToolId: string) => void;
  selectTool: (tool: ToolType) => void;
  /** Hold Alt: temporary eyedropper (true = start, false = release). Returns whether it acted. */
  holdEyedropper?: (on: boolean) => boolean;
  /** Current tool (and its sub tool) for spring-loaded tool keys */
  getToolSnapshot?: () => ToolSnapshot;
  /** A pen / mouse stroke is in progress on the canvas */
  hasActivePointer?: () => boolean;
  stepSize: (delta: 1 | -1) => void;
  stepOpacity: (delta: 1 | -1) => void;
  /** 筆刷隨機變化 and back */
  varyBrush: () => void;
  revertBrushVariation: () => void;
  toggleTransparentColor: () => void;
  animAddCel: () => Promise<unknown> | void;
  animAddBlank: () => Promise<unknown> | void;
  animJumpKeyframe: (dir: -1 | 1) => void;
  /** Next / previous drawing of the active track (keysOnly: only ○ key drawings) */
  animJumpDrawing: (dir: -1 | 1, keysOnly: boolean) => void;
  /** Marks the drawing on screen as a ○ key drawing, or clears the mark */
  animToggleKeyMark: () => void;
  /** 多鏡頭: switch to the previous / next shot in the strip */
  stepShot: (dir: -1 | 1) => void;
}

export interface WorkspaceKeyboardContext {
  canvasId: string;
  renderBlocked: () => boolean;
  webglRecoveryCanvasIdRef: MutableRefObject<string | null>;
  autoActionBusyRef: MutableRefObject<boolean>;
  filterModalOpenRef: MutableRefObject<boolean>;
  radialMenuOpenRef: MutableRefObject<boolean>;
  desktopPopupOpenRef: MutableRefObject<boolean>;
  clipboardMenuOpenRef: MutableRefObject<boolean>;
  resizeModalOpenRef: MutableRefObject<boolean>;
  followingUserIdRef: MutableRefObject<string | null>;
  setFollowTargetRef: MutableRefObject<(userId: string | null) => void>;
  transformLayerIdRef: MutableRefObject<string | null>;
  currentToolRef: MutableRefObject<ToolType>;
  activeLayerRef: MutableRefObject<LayerModel | null>;
  selectedLayerIdsRef: MutableRefObject<Set<string>>;
  layersRef: MutableRefObject<LayerModel[]>;
  containerRef: MutableRefObject<HTMLDivElement | null>;
  lastPointerPosRef: MutableRefObject<{ x: number; y: number } | null>;
  activePluginToolRef: MutableRefObject<{ tool: { cursor?: string } } | null>;
  toggleWrapAroundRef: MutableRefObject<(() => void) | null | undefined>;
  viewportRef: MutableRefObject<{
    rotateBy: (rad: number) => void;
    toggleMirrorX: () => void;
  } | null>;
  animEngineRef: MutableRefObject<{
    goToPrevFrame: () => void;
    goToNextFrame: () => void;
    togglePlay: () => void;
    getOnionSkinConfig: () => { enabled: boolean };
    setOnionSkinConfig: (patch: { enabled: boolean }) => void;
    goToStart: () => void;
    goToEnd: () => void;
    startFlipLoop: () => void;
    endFlip: () => void;
    isFlipping: () => boolean;
  } | null>;
  animProKeysRef: MutableRefObject<{
    startScrub: (code: string) => void;
    endScrub: (code?: string) => void;
    togglePegs: () => void;
  }>;
  pointer: {
    isSpacePressedRef: MutableRefObject<boolean>;
  };
  transform: {
    applyingGroupRef: MutableRefObject<boolean>;
    cancelPendingTransform: () => boolean;
  };
  shortcutActionsRef: MutableRefObject<WorkspaceKeyboardShortcutActions>;
  dockActions: {
    toggle: (id: 'subView' | 'history' | 'mirrorView' | 'navigator') => void;
  };
  isTypingTarget: (target: EventTarget | null) => boolean;
  setIsResizeModalOpen: Dispatch<SetStateAction<boolean>>;
  openResize: () => void;
  setIsDesktopPopupOpen: Dispatch<SetStateAction<boolean>>;
  setIsRulerModalOpen: Dispatch<SetStateAction<boolean>>;
  setIsAnimationTimelineOpen: Dispatch<SetStateAction<boolean>>;
  setIsColorStudioOpen: Dispatch<SetStateAction<boolean>>;
  cancelTransform: () => void;
  openFilterFromShortcut: (kind: 'curves' | 'gradient' | 'colorAdjust') => void;
  rejectAdjustmentPixels: (layer: LayerModel | null | undefined) => boolean;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => unknown;
  onToggleVisibility?: (layer: LayerModel) => unknown;
  onToggleLock?: (layer: LayerModel) => unknown;
  onSelectLayer?: (layerId: string) => unknown;
  openDesktopPopupAt: (pos: { x: number; y: number }) => void;
  getViewCenter: () => { x: number; y: number } | null | undefined;
  fitViewport: (animate: boolean) => void;
  zoomAtViewCenter: (factor: number) => void;
  toggleVoiceMute: () => void;
  warn: (msg: string, ms?: number) => void;
  getActiveFlipKeyCode: () => string | null;
  setActiveFlipKeyCode: (code: string | null) => void;
}

export interface WorkspaceKeyboardHandlers {
  handleKeyDown: (ev: KeyboardEvent) => void;
  handleKeyUp: (ev: KeyboardEvent) => void;
  handleWindowBlur: () => void;
}

/**
 * Creates keyboard shortcut dispatchers (keydown, keyup, window blur) for CanvasWorkspace,
 * keeping Phase 0 `canvasBusyLock`, modal guards, transform mode, tool/layer/filter/animation
 * shortcuts and Space-pan handling in a dedicated testable module.
 */
export function createWorkspaceKeyboardHandlers(
  ctx: WorkspaceKeyboardContext,
): WorkspaceKeyboardHandlers {
  // Spring-loaded tool keys: hold a tool shortcut to use that tool, release to go back
  const spring = createSpringToolKey();
  // Spring-loaded transparent brush erase hold (short tap toggles; hold >= 220ms or painting while held reverts on release)
  let eraseHold: { code: string; pressedAt: number; prevErase: boolean; painted: boolean } | null = null;
  const markEraseHoldPainted = () => {
    if (eraseHold) eraseHold.painted = true;
  };
  const stopWatchingEraseHold = () => window.removeEventListener('pointerdown', markEraseHoldPainted, true);
  const finishEraseHold = (forceRevert = false) => {
    if (!eraseHold) return;
    const held = eraseHold;
    eraseHold = null;
    stopWatchingEraseHold();
    const shouldRevert = forceRevert || held.painted || (performance.now() - held.pressedAt >= 220);
    if (!shouldRevert) return;
    const restore = () => setBrushEraseMode(held.prevErase);
    if (!ctx.shortcutActionsRef.current.hasActivePointer?.()) {
      restore();
      return;
    }
    const done = () => {
      window.removeEventListener('pointerup', done, true);
      window.removeEventListener('pointercancel', done, true);
      setTimeout(restore, 0);
    };
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
  };
  const markSpringUsed = () => spring.markUsed();
  const stopWatchingSpring = () => window.removeEventListener('pointerdown', markSpringUsed, true);
  const restoreSpring = (result: { back: ToolSnapshot; target: ToolSnapshot } | null) => {
    stopWatchingSpring();
    if (!result) return;
    const restore = () => {
      const actions = ctx.shortcutActionsRef.current;
      // The user picked another tool meanwhile: leave it
      if (actions.getToolSnapshot?.().tool !== result.target.tool) return;
      if (result.back.subToolId) actions.selectSubTool(result.back.subToolId);
      else actions.selectTool(result.back.tool as ToolType);
    };
    if (!ctx.shortcutActionsRef.current.hasActivePointer?.()) {
      restore();
      return;
    }
    // Released mid-stroke: finish the stroke with the temporary tool first
    const done = () => {
      window.removeEventListener('pointerup', done, true);
      window.removeEventListener('pointercancel', done, true);
      setTimeout(restore, 0);
    };
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
  };
  const switchTool = (ev: KeyboardEvent, run: () => void) => {
    const actions = ctx.shortcutActionsRef.current;
    const springable = !ev.repeat && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ctx.transformLayerIdRef.current &&
      getSpringToolKeysEnabled() && Boolean(actions.getToolSnapshot);
    const back = springable ? actions.getToolSnapshot?.() : undefined;
    run();
    if (ev.repeat) return;
    const target = ctx.shortcutActionsRef.current.getToolSnapshot?.();
    if (!back || !target) {
      spring.cancel();
      stopWatchingSpring();
      return;
    }
    const wasActive = spring.isActive();
    spring.press(ev.code, performance.now(), back, target);
    if (spring.isActive() && !wasActive) window.addEventListener('pointerdown', markSpringUsed, true);
    else if (!spring.isActive()) stopWatchingSpring();
  };

  const handleKeyDown = (ev: KeyboardEvent) => {
    if (isCommandPaletteShortcut(ev)) return;
    if (
      ctx.renderBlocked() ||
      ctx.webglRecoveryCanvasIdRef.current === ctx.canvasId ||
      ctx.autoActionBusyRef.current ||
      canvasBusyLock.isLocked()
    ) {
      return;
    }
    if (document.querySelector('[aria-modal="true"]')) return;

    if (
      ev.code === 'Space' &&
      !ctx.filterModalOpenRef.current &&
      !ctx.radialMenuOpenRef.current &&
      !ctx.desktopPopupOpenRef.current &&
      !ctx.isTypingTarget(ev.target) &&
      !(ev.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="menu"]')
    ) {
      ev.preventDefault();
      if (!ev.repeat) {
        (document.activeElement as HTMLElement | null)?.blur?.();
        ctx.pointer.isSpacePressedRef.current = true;
        if (ctx.containerRef.current) ctx.containerRef.current.style.cursor = 'grab';
      }
      return;
    }

    const textEditingTarget = (ev.target as HTMLElement | null)?.closest?.(
      'textarea, [contenteditable], input:not([type]), input[type="text"], input[type="search"], input[type="number"], input[type="email"], input[type="password"], input[type="url"]',
    );
    if (ctx.filterModalOpenRef.current || ctx.radialMenuOpenRef.current || textEditingTarget) return;

    // Hold Alt = temporary eyedropper; preventDefault also keeps Windows / Electron from focusing the menu bar
    if (ev.key === 'Alt' && !ev.repeat && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey &&
      ctx.shortcutActionsRef.current.holdEyedropper?.(true)) {
      ev.preventDefault();
      return;
    }

    if (ctx.resizeModalOpenRef.current) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ctx.setIsResizeModalOpen(false);
      }
      return;
    }

    if (ev.key === 'Escape' && ctx.followingUserIdRef.current) {
      ev.preventDefault();
      ctx.setFollowTargetRef.current(null);
      return;
    }

    const shortcutMgr = ShortcutManager.getInstance();
    const hit = (id: string) => shortcutMgr.matchesEvent(shortcutMgr.getComboForAction(id), ev);

    if (ctx.desktopPopupOpenRef.current) {
      if (!ctx.transformLayerIdRef.current && getDesktopPopupPaletteEnabled() && hit('action_studio_popup_palette')) {
        ev.preventDefault();
        if (!ev.repeat) ctx.setIsDesktopPopupOpen(false);
      }
      return;
    }

    const categoryHit = TOOL_CATEGORIES.find(
      (category) => category.shortcutId && shortcutMgr.matchesEvent(shortcutMgr.getComboForAction(category.shortcutId), ev),
    );

    if (ctx.transformLayerIdRef.current) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        if (ctx.transform.applyingGroupRef.current) ctx.shortcutActionsRef.current.undo();
        else ctx.cancelTransform();
      } else if (
        ctx.transform.applyingGroupRef.current &&
        (hit('action_redo') ||
          ((ev.ctrlKey || ev.metaKey) &&
            (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey))))
      ) {
        ev.preventDefault();
        ctx.shortcutActionsRef.current.redo();
      } else if (hit('action_filter_puppet_warp')) {
        ev.preventDefault();
        if (!ev.repeat) ctx.shortcutActionsRef.current.transform('puppet');
      } else if (
        ctx.currentToolRef.current === 'transform' &&
        (categoryHit?.id === 'transform' || hit('action_filter_free_transform'))
      ) {
        ev.preventDefault();
        if (!ev.repeat) ctx.shortcutActionsRef.current.activateCategoryShortcut('transform');
      }
      return;
    }

    if (ev.key === 'Escape' && ctx.transform.cancelPendingTransform()) {
      ev.preventDefault();
      return;
    }

    if (ctx.shortcutActionsRef.current.selectionKey(ev) || ctx.shortcutActionsRef.current.vectorKey(ev)) {
      ev.preventDefault();
      return;
    }

    if (
      shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_undo'), ev) ||
      ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey)
    ) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.undo();
      return;
    }

    if (
      shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_redo'), ev) ||
      ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey)))
    ) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.redo();
      return;
    }

    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_clear_selection'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.clearSelection();
      return;
    }

    const sel = ctx.shortcutActionsRef.current.selection;
    const selectionCommand =
      hit('action_selection_invert')
        ? sel.invert
        : hit('action_copy_merged')
          ? sel.copyMerged
        : sel.has() && hit('action_selection_copy')
          ? sel.copy
          : sel.has() && hit('action_selection_cut')
            ? sel.cut
            : sel.has() && hit('action_selection_delete')
              ? sel.clear
              : sel.canPaste() && hit('action_selection_paste')
                ? sel.paste
                : null;
    if (selectionCommand) {
      ev.preventDefault();
      selectionCommand();
      return;
    }

    const targetTag = (ev.target as HTMLElement)?.tagName?.toLowerCase();
    if (targetTag === 'input' || targetTag === 'textarea') return;

    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_toggle_quick_mask'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.toggleQuickMask();
      return;
    }

    // --- 1. Layer & Group Management Hotkeys ---
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_search'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.openLayerSearch();
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_rename'), ev) || ev.code === 'F2') {
      ev.preventDefault();
      window.dispatchEvent(new CustomEvent('atelier:rename-layer', { detail: { layerId: ctx.activeLayerRef.current?.id } }));
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_new_raster'), ev)) {
      ev.preventDefault();
      const currentLayers = ctx.layersRef.current || [];
      const count = currentLayers.filter((l) => l.layerType !== 'vector' && l.layerType !== 'group').length + 1;
      const name = currentTranslations().layers.defaultRasterName.replace('{n}', String(count));
      ctx.shortcutActionsRef.current.createLayer?.(name, 'normal', 'raster', ctx.activeLayerRef.current?.id);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_new_vector'), ev)) {
      ev.preventDefault();
      const currentLayers = ctx.layersRef.current || [];
      const count = currentLayers.filter((l) => l.layerType === 'vector').length + 1;
      const name = currentTranslations().layers.defaultVectorName.replace('{n}', String(count));
      ctx.shortcutActionsRef.current.createLayer?.(name, 'normal', 'vector', ctx.activeLayerRef.current?.id);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_new_group'), ev)) {
      ev.preventDefault();
      const handled = !window.dispatchEvent(new CustomEvent('atelier:group-layers', { cancelable: true }));
      if (!handled && ctx.activeLayerRef.current) void ctx.shortcutActionsRef.current.groupLayers([ctx.activeLayerRef.current.id]);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_copy'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) ctx.shortcutActionsRef.current.copyLayers([ctx.activeLayerRef.current.id]);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_paste'), ev)) {
      ev.preventDefault();
      void ctx.shortcutActionsRef.current.pasteLayers();
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_duplicate'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) ctx.shortcutActionsRef.current.duplicateLayers([ctx.activeLayerRef.current.id]);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_merge_down'), ev)) {
      ev.preventDefault();
      const active = ctx.activeLayerRef.current;
      const ids = ctx.selectedLayerIdsRef.current.size ? [...ctx.selectedLayerIdsRef.current] : active ? [active.id] : [];
      if (ids.length) ctx.shortcutActionsRef.current.mergeLayers(ids);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_toggle_clip'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) {
        ctx.onUpdateLayerProps?.(ctx.activeLayerRef.current.id, { clipToBelow: !ctx.activeLayerRef.current.clipToBelow });
      }
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_toggle_alpha'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) {
        ctx.onUpdateLayerProps?.(ctx.activeLayerRef.current.id, { alphaLocked: !ctx.activeLayerRef.current.alphaLocked });
      }
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_toggle_vis'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) ctx.onToggleVisibility?.(ctx.activeLayerRef.current);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_toggle_lock'), ev)) {
      ev.preventDefault();
      if (ctx.activeLayerRef.current) ctx.onToggleLock?.(ctx.activeLayerRef.current);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_delete'), ev)) {
      ev.preventDefault();
      const cur = ctx.activeLayerRef.current;
      if (cur && (cur.layerType === 'mask' || ctx.layersRef.current.filter((l) => l.layerType !== 'mask').length > 1)) {
        void ctx.shortcutActionsRef.current.deleteLayer(cur.id);
      }
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_select_above'), ev)) {
      ev.preventDefault();
      const sorted = [...(ctx.layersRef.current || [])].sort((a, b) => b.sortOrder - a.sortOrder);
      const idx = sorted.findIndex((l) => l.id === ctx.activeLayerRef.current?.id);
      if (idx > 0) ctx.onSelectLayer?.(sorted[idx - 1].id);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_layer_select_below'), ev)) {
      ev.preventDefault();
      const sorted = [...(ctx.layersRef.current || [])].sort((a, b) => b.sortOrder - a.sortOrder);
      const idx = sorted.findIndex((l) => l.id === ctx.activeLayerRef.current?.id);
      if (idx !== -1 && idx < sorted.length - 1) ctx.onSelectLayer?.(sorted[idx + 1].id);
      return;
    }

    // --- 2. Advanced Filters & Tone Hotkeys ---
    if (hit('action_filter_color_adjust')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.openFilterFromShortcut('colorAdjust');
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_filter_curves'), ev)) {
      ev.preventDefault();
      ctx.openFilterFromShortcut('curves');
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_filter_gradient_map'), ev)) {
      ev.preventDefault();
      ctx.openFilterFromShortcut('gradient');
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_filter_mesh_warp'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.transform('mesh');
      return;
    }
    if (hit('action_filter_puppet_warp')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.transform('puppet');
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_filter_screentone'), ev)) {
      ev.preventDefault();
      if (ctx.rejectAdjustmentPixels(ctx.activeLayerRef.current)) return;
      if (ctx.activeLayerRef.current) {
        ctx.onUpdateLayerProps?.(ctx.activeLayerRef.current.id, {
          screentoneEnabled: !ctx.activeLayerRef.current.screentoneEnabled,
        });
      }
      return;
    }

    // --- 3. Studio & Auxiliary Views ---
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_studio_ruler'), ev)) {
      ev.preventDefault();
      ctx.setIsRulerModalOpen((prev) => !prev);
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_studio_timeline'), ev)) {
      ev.preventDefault();
      ctx.setIsAnimationTimelineOpen((prev) => !prev);
      return;
    }
    if (hit('action_color_toggle_transparent')) {
      ev.preventDefault();
      if (!ev.repeat) {
        const prevErase = getBrushExperienceState().brushEraseMode;
        ctx.shortcutActionsRef.current.toggleTransparentColor();
        if (getSpringToolKeysEnabled()) {
          eraseHold = { code: ev.code, pressedAt: performance.now(), prevErase, painted: false };
          window.addEventListener('pointerdown', markEraseHoldPainted, true);
        }
      }
      return;
    }
    if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_studio_color_wheel'), ev)) {
      ev.preventDefault();
      ctx.setIsColorStudioOpen((prev) => !prev);
      return;
    }
    if (hit('action_studio_subview')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.dockActions.toggle('subView');
      return;
    }
    if (hit('action_studio_history_panel')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.dockActions.toggle('history');
      return;
    }
    if (hit('action_studio_mirror_view')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.dockActions.toggle('mirrorView');
      return;
    }
    if (hit('action_studio_navigator')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.dockActions.toggle('navigator');
      return;
    }
    if (hit('action_studio_popup_palette') && getDesktopPopupPaletteEnabled() && !ctx.clipboardMenuOpenRef.current) {
      ev.preventDefault();
      if (!ev.repeat) {
        ctx.openDesktopPopupAt(
          ctx.lastPointerPosRef.current ?? ctx.getViewCenter() ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 },
        );
      }
      return;
    }

    // --- 4. Toolbox Tools & Navigation / Animation ---
    if (categoryHit) {
      ev.preventDefault();
      if (!ev.repeat) switchTool(ev, () => ctx.shortcutActionsRef.current.activateCategoryShortcut(categoryHit.id));
      return;
    }
    const subToolHit = ALL_SUB_TOOLS.find(
      (sub) => sub.shortcutId && shortcutMgr.matchesEvent(shortcutMgr.getComboForAction(sub.shortcutId), ev),
    );
    if (subToolHit) {
      ev.preventDefault();
      switchTool(ev, () => ctx.shortcutActionsRef.current.selectSubTool(subToolHit.id));
      return;
    }
    const toolHit = ALL_TOOLS.find(
      (tool) => tool.shortcutId && shortcutMgr.matchesEvent(shortcutMgr.getComboForAction(tool.shortcutId), ev),
    );
    if (toolHit) {
      ev.preventDefault();
      switchTool(ev, () => ctx.shortcutActionsRef.current.selectTool(toolHit.id));
    } else if (hit('action_filter_free_transform')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.activateCategoryShortcut('transform');
    } else if (hit('action_filter_liquify')) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.selectSubTool('liquify');
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('tool_resize'), ev)) {
      ev.preventDefault();
      ctx.openResize();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_brush_larger'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepSize(1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_brush_smaller'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepSize(-1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_brush_opacity_up'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepOpacity(1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_brush_opacity_down'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepOpacity(-1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_view_rotate_left'), ev)) {
      ev.preventDefault();
      ctx.viewportRef.current?.rotateBy(-Math.PI / 12);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_view_rotate_right'), ev)) {
      ev.preventDefault();
      ctx.viewportRef.current?.rotateBy(Math.PI / 12);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_view_flip'), ev)) {
      ev.preventDefault();
      ctx.viewportRef.current?.toggleMirrorX();
    } else if (hit('action_brush_vary')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.varyBrush();
    } else if (hit('action_brush_vary_revert')) {
      ev.preventDefault();
      if (!ev.repeat) ctx.shortcutActionsRef.current.revertBrushVariation();
    } else if (hit('action_view_grid')) {
      ev.preventDefault();
      if (!ev.repeat) RulerManager.getInstance().toggleCanvasGrid();
    } else if (hit('action_view_grayscale')) {
      ev.preventDefault();
      if (!ev.repeat) toggleGrayscaleView();
    } else if (hit('action_view_wrap_around') && ctx.toggleWrapAroundRef.current) {
      ev.preventDefault();
      if (!ev.repeat) ctx.toggleWrapAroundRef.current();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_prev_frame'), ev)) {
      ev.preventDefault();
      ctx.animEngineRef.current?.goToPrevFrame();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_next_frame'), ev)) {
      ev.preventDefault();
      ctx.animEngineRef.current?.goToNextFrame();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_play'), ev)) {
      ev.preventDefault();
      ctx.animEngineRef.current?.togglePlay();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_onion'), ev)) {
      ev.preventDefault();
      const engine = ctx.animEngineRef.current;
      if (engine) {
        const on = !engine.getOnionSkinConfig().enabled;
        engine.setOnionSkinConfig({ enabled: on });
        ctx.warn(on ? '洋蔥皮：開' : '洋蔥皮：關', 1200);
      }
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_add_cel'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) void ctx.shortcutActionsRef.current.animAddCel();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_add_blank'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) void ctx.shortcutActionsRef.current.animAddBlank();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_first_frame'), ev)) {
      ev.preventDefault();
      ctx.animEngineRef.current?.goToStart();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_last_frame'), ev)) {
      ev.preventDefault();
      ctx.animEngineRef.current?.goToEnd();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_prev_keyframe'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpKeyframe(-1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_next_keyframe'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpKeyframe(1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_prev_drawing'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpDrawing(-1, false);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_next_drawing'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpDrawing(1, false);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_prev_key_drawing'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpDrawing(-1, true);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_next_key_drawing'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animJumpDrawing(1, true);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_shot_prev'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepShot(-1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_shot_next'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.stepShot(1);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_mark_key'), ev)) {
      ev.preventDefault();
      ctx.shortcutActionsRef.current.animToggleKeyMark();
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_flip'), ev)) {
      ev.preventDefault();
      if (!ev.repeat && ctx.animEngineRef.current) {
        ctx.setActiveFlipKeyCode(ev.code);
        ctx.animEngineRef.current.startFlipLoop();
      }
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_flip_scrub'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) ctx.animProKeysRef.current.startScrub(ev.code);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_anim_toggle_pegs'), ev)) {
      ev.preventDefault();
      if (!ev.repeat) ctx.animProKeysRef.current.togglePegs();
    } else if (hit('action_anim_zoom_in')) {
      ev.preventDefault();
      requestTimelineZoom('in');
    } else if (hit('action_anim_zoom_out')) {
      ev.preventDefault();
      requestTimelineZoom('out');
    } else if (hit('action_anim_zoom_fit')) {
      ev.preventDefault();
      requestTimelineZoom('fit');
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_reset_view'), ev)) {
      ctx.fitViewport(false);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_zoom_in'), ev)) {
      ev.preventDefault();
      ctx.zoomAtViewCenter(1.2);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_zoom_out'), ev)) {
      ev.preventDefault();
      ctx.zoomAtViewCenter(1 / 1.2);
    } else if (shortcutMgr.matchesEvent(shortcutMgr.getComboForAction('action_toggle_mic'), ev)) {
      ctx.toggleVoiceMute();
    } else if (!ev.repeat) {
      const pluginHit = shortcutMgr.findPluginActionForEvent(ev);
      if (pluginHit) {
        ev.preventDefault();
        window.dispatchEvent(new CustomEvent('atelier:plugin-shortcut', { detail: pluginHit }));
      }
    }
  };

  const handleKeyUp = (ev: KeyboardEvent) => {
    if (eraseHold && ev.code === eraseHold.code) {
      finishEraseHold(false);
    }
    if (spring.isActive()) {
      const result = spring.release(ev.code, performance.now());
      if (!spring.isActive()) restoreSpring(result);
    }
    if (ev.key === 'Alt' && ctx.shortcutActionsRef.current.holdEyedropper?.(false)) ev.preventDefault();
    if (ev.code === 'Space') {
      if (ctx.pointer.isSpacePressedRef.current) ev.preventDefault();
      ctx.pointer.isSpacePressedRef.current = false;
      if (ctx.containerRef.current) {
        ctx.containerRef.current.style.cursor = ctx.activePluginToolRef.current?.tool.cursor ?? '';
      }
    }
    const activeFlipKeyCode = ctx.getActiveFlipKeyCode();
    if (activeFlipKeyCode && ev.code === activeFlipKeyCode) {
      ctx.setActiveFlipKeyCode(null);
      ctx.animEngineRef.current?.endFlip();
    }
    ctx.animProKeysRef.current.endScrub(ev.code);
  };

  const handleWindowBlur = () => {
    if (eraseHold) finishEraseHold(true);
    if (spring.isActive()) restoreSpring(spring.blur(performance.now()));
    ctx.shortcutActionsRef.current.holdEyedropper?.(false);
    ctx.animProKeysRef.current.endScrub();
    if (ctx.getActiveFlipKeyCode() || ctx.animEngineRef.current?.isFlipping()) {
      ctx.setActiveFlipKeyCode(null);
      ctx.animEngineRef.current?.endFlip();
    }
  };

  return { handleKeyDown, handleKeyUp, handleWindowBlur };
}
