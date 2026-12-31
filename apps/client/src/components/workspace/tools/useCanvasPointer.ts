import { bindCanvasTouchGuards, overlayTouchTools } from '../../../engine/canvasTouchGuards';
import { Matrix } from 'pixi.js';
import { useI18n } from '../../../context/I18nContext';
import {
  createObjectFeedback, normalizeMarqueeRect, objectSelectStore, resolveObjectClickSelection,
  resolveObjectMarqueeSelection, shouldStartObjectDrag, unionObjectBounds,
} from './objectSelectLogic';
import { startHoldTimer } from '../../../engine/holdTimer';
import { useEffect, useRef } from 'react';
import type React from 'react';
import type { LayerModel, ToolType } from '@atelier/shared';
import { RulerManager } from '../../../engine/RulerManager';
import { scene3dStore } from '../../../engine/reference3d/scene3dStore';
import type { BrushProperties } from '../../../engine/BrushRenderer';
import type { OutlineSettings } from '../../../engine/colorOutline';
import { eraserStrokeProperties, loadBrushTool } from '../../../engine/brushToolSettings';
import { hasDrawingContact, isPressureTouchAsStylus, isTabletEraser } from '../../../engine/tabletInput';
import { getHeldPenAction, getPenPointerAction } from '../../../engine/input/tabletExpressKeys';
import { getSpringToolKeysEnabled } from '../../../engine/inputPreferences';
import {
  multiFingerTapCount,
  touchTapAction,
  type TouchTapAction,
  detectThreeFingerSwipeDown,
  getTouchGestureSettings,
  palmRejector,
  QuickPinchTracker,
  ThreeFingerScrubDetector,
  RAPID_UNDO_HOLD_DELAY_MS,
  RAPID_UNDO_REPEAT_MS,
} from '../../../engine/touchGestures';
import type { TouchEyedropperState } from '../../TouchEyedropperLoupe';
import type { Point, ToolContext } from './toolContext';
import { LIQUIFY_TOOLS, useLiquifyTool } from './useLiquifyTool';
import { SHAPE_TOOLS, useShapeTools } from './useShapeTools';
import type { useSelectionTools } from './useSelectionTools';
import type { useFillTools } from './useFillTools';
import type { useVectorTools } from './useVectorTools';
import type { useBrushTool } from './useBrushTool';
import type { useTransformTool } from './useTransformTool';

/** A two-finger twist turns the view only past this (~8°): a pinch never tilts it by accident */
const TOUCH_ROTATE_ENGAGE = (8 * Math.PI) / 180;
/** Within this (~5°) of a right angle the twisted view snaps to it */
const TOUCH_ROTATE_SNAP = (5 * Math.PI) / 180;
const TOUCH_TAP_SLOP = 12; // CSS pixels from each touch origin

/** The same angle in (−π, π] */
function wrapAngle(a: number) {
  const t = (a + Math.PI) % (Math.PI * 2);
  return (t < 0 ? t + Math.PI * 2 : t) - Math.PI;
}

function snapRightAngle(a: number) {
  const q = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(a - q) < TOUCH_ROTATE_SNAP ? q : a;
}

interface TouchTwist {
  /** The two pointers it follows (another pair restarts it) */
  a: number;
  b: number;
  /** Angle of the line between the fingers at the last move */
  last: number;
  /** Turned so far before engaging */
  twist: number;
  engaged: boolean;
  /** The view's rotation without snapping */
  raw: number;
}

export interface CanvasTools {
  brush: ReturnType<typeof useBrushTool>;
  liquify: ReturnType<typeof useLiquifyTool>;
  shapes: ReturnType<typeof useShapeTools>;
  selection: ReturnType<typeof useSelectionTools>;
  fill: ReturnType<typeof useFillTools>;
  vector: ReturnType<typeof useVectorTools>;
  transform: ReturnType<typeof useTransformTool>;
}

interface PointerDeps {
  selectedLayerIdsRef: { current: Set<string> };
  setSelectedLayerIds: (ids: Set<string>) => void;
  prepareAnimationStroke?: (target: LayerModel) => Promise<LayerModel | null> | undefined;
  containerRef: React.RefObject<HTMLDivElement | null>;
  lassoOutline?: OutlineSettings;
  /** While a filter dialog or a palette is open the canvas ignores the pointer */
  filterModalOpenRef: React.MutableRefObject<boolean>;
  radialMenuOpenRef: React.MutableRefObject<boolean>;
  desktopPopupOpenRef: React.MutableRefObject<boolean>;
  clipboardMenuOpenRef?: React.MutableRefObject<boolean>;
  /** While the canvas resize frame is open, prevent accidental strokes while still allowing pan/zoom */
  resizeModalOpenRef?: React.MutableRefObject<boolean>;
  updateBrushCursor: (clientX: number, clientY: number) => void;
  hideBrushCursor: () => void;
  setEraserHover: (active: boolean) => void;
  openRadialMenu: (pos: Point) => void;
  onOpenClipboardMenu?: (pos: Point) => void;
  onThreeFingerScrubClear?: () => void;
  onQuickFitCanvas?: () => void;
  onToggleFullscreen?: () => void;
  /** 觸控手勢自訂: the other multi-finger tap actions (undo / redo / fullscreen are handled here) */
  onTouchTapAction?: (action: TouchTapAction) => void;
  onTouchEyedropperChange?: (state: TouchEyedropperState | null) => void;
  onTouchEyedropperCommit?: (hex: string) => void;
  emitCursor: (x: number, y: number, isDrawing: boolean, brushSize?: number) => void;
  undo: () => void;
  redo: () => void;
  setCurrentTool: (tool: ToolType) => void;
  /** Tool to return to after an eyedropper pick; null stays on the eyedropper (Alt is still held) */
  eyedropperReturnTool?: () => ToolType | null;
  onSelectLayer?: (layerId: string) => void;
  /** Ctrl+Shift+click on the canvas: switch to the layer whose ink is under the pointer */
  onPickLayer?: (clientX: number, clientY: number) => void;
  onRequestCreateMyLayer?: () => void;
  /** Text tool click: edit the text layer under the point, or start a new one there */
  onTextTool?: (local: Point) => void;
  /** Optional v2.5 custom plugin tool pointer hook */
  pluginTool?: {
    isActive: () => boolean;
    onDown: (e: PointerEvent, local: Point) => boolean;
    onMove: (e: PointerEvent, local: Point) => boolean;
    onUp: (e: PointerEvent, local: Point | null, cancelled: boolean) => boolean;
    onCancel: () => void;
  };
}

/** Tools where Ctrl+Shift+click picks the layer under the pointer */
const LAYER_PICK_TOOLS: ReadonlySet<string> = new Set([
  'brush', 'pencil', 'eraser', 'bucket', 'smart_fill', 'paint_unfilled', 'eyedropper', 'gradient',
  'transform', 'mesh_warp', 'liquify', 'blur', 'smudge',
]);

/**
 * Pointer input on the canvas: picks the layer to work on (and checks it may be edited), routes
 * the press / drag / release to the active tool, and owns the navigation gestures (space / middle
 * button / hand pan, pinch zoom, two-finger undo, three-finger redo, long-press radial menu).
 */
export function useCanvasPointer(ctx: ToolContext, tools: CanvasTools, deps: PointerDeps) {
  const { brush, liquify, shapes, selection, fill, vector, transform } = tools;
  const {
    currentTool, activeLayer, layers, user, brushProps, canEditPixels,
    viewportRef, layerManagerRef, strokePipelineRef, selectionEngineRef, shapeGraphicRef, activeLayerRef, warn, requestRender,
  } = ctx;
  const {
    containerRef, filterModalOpenRef, radialMenuOpenRef, desktopPopupOpenRef, clipboardMenuOpenRef, resizeModalOpenRef, updateBrushCursor, hideBrushCursor,
    openRadialMenu, onOpenClipboardMenu, onThreeFingerScrubClear, onQuickFitCanvas, onToggleFullscreen, onTouchTapAction, onTouchEyedropperChange, onTouchEyedropperCommit,
    emitCursor, setEraserHover, undo, redo, setCurrentTool, eyedropperReturnTool, onSelectLayer, onPickLayer, onRequestCreateMyLayer, onTextTool, pluginTool, lassoOutline,
  } = deps;
  const isLassoErase = () => currentTool === 'eraser' && selection.lassoErase;
  const isTransformActive = transform.isTransformActive;
  const pendingStroke = useRef<{ id: number; moves: PointerEvent[]; up?: PointerEvent; after?: () => void } | null>(null);
  const paintUnfilledPointerRef = useRef<number | null>(null);
  const marqueePointerRef = useRef<number | null>(null);
  const selectionMovePointerRef = useRef<number | null>(null);
  const selectionMoveHoverRef = useRef(false);
  const cancelMarquee = () => {
    marqueePointerRef.current = null;
    selection.cancelMarquee();
    selectionMovePointerRef.current = null;
    selection.cancelSelectionMove();
  };
  /** Selection tools whose drag on the marching ants moves the selection outline */
  const canDragSelectionEdge = (tool: string) =>
    tool === 'select_rect' || tool === 'select_ellipse' || tool === 'select_polygon' || tool === 'lasso';
  /** Mouse / pen hover over the outline shows the move cursor */
  const updateSelectionMoveHover = (e: React.PointerEvent<HTMLDivElement>, local: Point) => {
    if (e.pointerType === 'touch') return;
    const over =
      e.buttons === 0 &&
      !isSpacePressedRef.current &&
      ((selection.isQuickMaskActive() && currentTool === 'transform' && Boolean(selectionEngineRef.current?.hasSelection())) ||
        (canDragSelectionEdge(currentTool) &&
          selection.isOnSelectionEdge(local, viewportRef.current?.getState().zoom ?? 1, e.pointerType)));
    if (over === selectionMoveHoverRef.current) return;
    selectionMoveHoverRef.current = over;
    if (containerRef.current) containerRef.current.style.cursor = over ? 'move' : '';
  };
  const cancelPaintUnfilled = () => {
    paintUnfilledPointerRef.current = null;
    fill.cancelPaintUnfilled();
  };

  const lastCursorEmitTimeRef = useRef<number>(0);
  // Multi-finger gestures, deferred one-finger painting and long press.
  const isMultiTouchGestureRef = useRef<boolean>(false);
  const touchSessionRef = useRef<{
    startTime: number;
    startPos: Point;
    /** Where each finger touched down: a tap is "no finger moved from its own start" */
    starts: Map<number, Point>;
    maxPointers: number;
    hasMoved: boolean;
    toolStarted: boolean;
    overlayTool?: (event: PointerEvent) => void;
    pendingBucketTarget: LayerModel | 'celColor' | 'pick' | null;
    rapidTriggered: boolean;
    swipeTriggered: boolean;
    quickPinchTriggered: boolean;
  } | null>(null);
  // Long press opens the radial menu or live eyedropper loupe; the press is held back until it moves or lifts
  const radialLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingTouchDownRef = useRef<PointerEvent | null>(null);
  /** Touch pointers smart palm rejection kept from painting (they may still join multi-finger gestures) */
  const palmPointersRef = useRef<Set<number>>(new Set());
  const pendingSingleFingerPanRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const radialTouchRef = useRef<number | null>(null);
  const eyedropperTouchRef = useRef<{
    pointerId: number;
    previousColor: string;
    pickedColor: string;
    sampledAt?: Point;
    sampling: boolean;
    queued: Point | null;
  } | null>(null);
  // 2/3-finger hold rapid undo/redo timers
  const rapidHoldTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rapidRepeatIntervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  // Quick inward pinch-to-fit tracker
  const quickPinchRef = useRef<QuickPinchTracker | null>(null);
  const threeFingerScrubRef = useRef(new ThreeFingerScrubDetector());
  // Latest undo/redo refs so rapid interval always invokes fresh callbacks
  const undoRef = useRef(undo);
  const redoRef = useRef(redo);
  undoRef.current = undo;
  redoRef.current = redo;

  const clearRapidTimers = () => {
    if (rapidHoldTimerRef.current !== undefined) {
      clearTimeout(rapidHoldTimerRef.current);
      rapidHoldTimerRef.current = undefined;
    }
    if (rapidRepeatIntervalRef.current !== undefined) {
      clearInterval(rapidRepeatIntervalRef.current);
      rapidRepeatIntervalRef.current = undefined;
    }
  };

  const armRapidUndoRedo = (fingerCount: 2 | 3) => {
    clearRapidTimers();
    if (!getTouchGestureSettings().rapidUndoRedoHold || isTransformActive) return;
    const session = touchSessionRef.current;
    if (!session || session.hasMoved || session.swipeTriggered) return;
    rapidHoldTimerRef.current = setTimeout(() => {
      rapidHoldTimerRef.current = undefined;
      const cur = touchSessionRef.current;
      if (!cur || cur.hasMoved || cur.swipeTriggered || activePointersRef.current.size !== fingerCount) return;
      cur.rapidTriggered = true;
      quickPinchRef.current = null;
      const run = () => {
        if (fingerCount === 2) undoRef.current();
        else redoRef.current();
      };
      run();
      try { navigator.vibrate?.(18); } catch {}
      warn(fingerCount === 2 ? '↩️ 雙指長按：連續復原中' : '↪️ 三指長按：連續重做中', 1200);
      rapidRepeatIntervalRef.current = setInterval(() => {
        const s = touchSessionRef.current;
        if (!s || s.hasMoved || activePointersRef.current.size !== fingerCount) {
          clearRapidTimers();
          return;
        }
        run();
      }, RAPID_UNDO_REPEAT_MS);
    }, RAPID_UNDO_HOLD_DELAY_MS);
  };

  const sampleTouchEyedropper = (clientX: number, clientY: number) => {
    const ed = eyedropperTouchRef.current;
    if (!ed) return;
    onTouchEyedropperChange?.({
      active: true,
      clientX,
      clientY,
      pickedColor: ed.pickedColor,
      previousColor: ed.previousColor,
    });
    if (ed.sampling) {
      ed.queued = { x: clientX, y: clientY };
      return;
    }
    const local = viewportRef.current?.screenToCanvas(clientX, clientY);
    if (!local) return;
    ed.sampling = true;
    ed.sampledAt = undefined;
    void brush.sampleColorAt(local).then((hex) => {
      const cur = eyedropperTouchRef.current;
      if (!cur || cur !== ed) return;
      cur.sampling = false;
      if (hex) {
        cur.pickedColor = hex;
        cur.sampledAt = local;
        onTouchEyedropperChange?.({
          active: true,
          clientX: cur.queued?.x ?? clientX,
          clientY: cur.queued?.y ?? clientY,
          pickedColor: cur.pickedColor,
          previousColor: cur.previousColor,
        });
      }
      if (cur.queued) {
        const next = cur.queued;
        cur.queued = null;
        sampleTouchEyedropper(next.x, next.y);
      }
    }).catch(() => {
      if (eyedropperTouchRef.current === ed) ed.sampling = false;
    });
  };
  // Panning (space / middle button / hand tool) and pinch zoom
  const isPanningRef = useRef<boolean>(false);
  const lastPanPosRef = useRef<Point>({ x: 0, y: 0 });
  const isSpacePressedRef = useRef<boolean>(false);
  const overlayBlockedPointers = useRef(new Set<number>());
  // Only fingers contribute to a gesture. Pens and mice have their own tool lifetimes.
  const activePointersRef = useRef<Map<number, Point>>(new Map());
  const toolPointers = useRef(new Set<number>());
  const isTracked = (id: number) => activePointersRef.current.has(id) || toolPointers.current.has(id);
  const tailRef = useRef<{ id: number; props: BrushProperties; vector?: boolean } | null>(null);
  const touchInitialDistRef = useRef<number | null>(null);
  const touchLastMidRef = useRef<Point | null>(null);
  const touchTwistRef = useRef<TouchTwist | null>(null);

  const finishTail = (pointerId: number, event?: PointerEvent) => {
    const tail = tailRef.current;
    if (tail?.id !== pointerId) return false;
    tailRef.current = null;
    toolPointers.current.delete(pointerId);
    setEraserHover(false);
    if (tail.vector) vector.finishDrag(true);
    else if (event?.type === 'pointerup') brush.finish(event);
    else brush.interrupt(pointerId);
    return true;
  };
  const clearTouches = () => {
    clearTimeout(radialLongPressTimerRef.current);
    clearRapidTimers();
    for (const id of activePointersRef.current.keys()) overlayBlockedPointers.current.delete(id);
    activePointersRef.current.clear();
    palmPointersRef.current.clear();
    radialTouchRef.current = null;
    if (eyedropperTouchRef.current) onTouchEyedropperChange?.(null);
    eyedropperTouchRef.current = null;
    pendingTouchDownRef.current = null;
    pendingSingleFingerPanRef.current = null;
    touchSessionRef.current = null;
    isMultiTouchGestureRef.current = false;
    touchInitialDistRef.current = null;
    touchLastMidRef.current = null;
    touchTwistRef.current = null;
    quickPinchRef.current = null;
    threeFingerScrubRef.current.reset();
    if (!toolPointers.current.size) isPanningRef.current = false;
  };
  const blurRef = useRef(() => {});
  const emptyRef = useRef(() => {});
  emptyRef.current = () => {
    if (touchSessionRef.current?.toolStarted) {
      for (const id of activePointersRef.current.keys()) brush.interrupt(id);
    }
    clearTouches();
  };
  blurRef.current = () => {
    if (tailRef.current) finishTail(tailRef.current.id);
    for (const id of toolPointers.current) brush.interrupt(id);
    toolPointers.current.clear();
    palmRejector.endContact();
    emptyRef.current();
    overlayBlockedPointers.current.clear();
    if (!pendingStroke.current?.up) pendingStroke.current = null;
    pluginTool?.onCancel();
    setEraserHover(false);
    hideBrushCursor();
  };
  const guards = useRef<{ node: HTMLElement; dispose: () => void } | null>(null);
  useEffect(() => {
    const node = containerRef.current;
    if (guards.current?.node === node) return;
    guards.current?.dispose();
    guards.current = node ? { node, dispose: bindCanvasTouchGuards(node, () => emptyRef.current()) } : null;
  });
  useEffect(() => {
    const onBlur = () => blurRef.current();
    const onVisibility = () => { if (document.hidden) onBlur(); };
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      guards.current?.dispose();
      guards.current = null;
      clearRapidTimers();
      clearTimeout(radialLongPressTimerRef.current);
      palmRejector.endContact();
    };
  }, []);

  const { t: { tools: labels } } = useI18n();
  const feedback = useRef<ReturnType<typeof createObjectFeedback> | null>(null);
  const objectFeedback = feedback.current ??= createObjectFeedback();
  const objectGesture = useRef<{
    id: number; released: boolean; update: (event: PointerEvent, end: boolean) => void; cancel: () => void;
  } | null>(null);
  const cancelObject = () => objectGesture.current?.cancel();
  useEffect(() => {
    window.addEventListener('blur', cancelObject);
    const unsubscribe = objectSelectStore.subscribe(cancelObject);
    return () => {
      unsubscribe();
      window.removeEventListener('blur', cancelObject);
      cancelObject();
    };
  }, [currentTool, ctx.canvas?.id]);

  const startObject = (down: PointerEvent) => {
    const lm = layerManagerRef.current, vp = viewportRef.current;
    const { mode, pierceThrough, target } = objectSelectStore.get();
    if (!lm || !vp || target === '3d' || transform.objectBusy.current) return;
    cancelObject();
    const start = vp.screenToCanvas(down.clientX, down.clientY);
    const screen = { x: down.clientX, y: down.clientY };
    const currentSelectedIds = deps.selectedLayerIdsRef.current;
    const currentActiveId = activeLayerRef.current?.id ?? null;
    const shiftKey = down.shiftKey;
    const box = mode === 'marquee' && !shiftKey && unionObjectBounds([...currentSelectedIds].flatMap(id =>
      lm.isLayerShown(id) ? lm.getLayerContentBoundsFast(id) ?? [] : []));
    const inside = box && start.x >= box.minX && start.x < box.maxX && start.y >= box.minY && start.y < box.maxY;
    const marquee = mode === 'marquee' && !inside;
    let ids: string[] | undefined = inside ? [...currentSelectedIds] : undefined;
    let dragIds: string[] | undefined;
    const versions = new Map<string, number>();
    let at = start, moved = false, preview = false;
    const current = () => objectGesture.current === gesture && layerManagerRef.current === lm;
    const finish = () => {
      if (objectGesture.current !== gesture) return;
      objectGesture.current = null;
      if (preview) lm.setTransformPreview(null);
      objectFeedback.set({});
    };
    const fail = () => {
      if (current()) warn(labels.objectFailed, 3000);
      finish();
    };
    const select = (result: { selectedIds: string[]; activeId: string | null }) => {
      const next = new Set(result.selectedIds);
      deps.selectedLayerIdsRef.current = next;
      deps.setSelectedLayerIds(next);
      if (result.activeId && result.activeId !== currentActiveId) onSelectLayer?.(result.activeId);
    };
    const advance = () => {
      if (!current() || !ids) return;
      if (!moved || !ids.length) {
        if (gesture.released) finish();
        return;
      }
      if (!dragIds) {
        dragIds = transform.movableObjectIds(ids);
        for (const id of dragIds) versions.set(id, lm.getLayerVersion(id));
      }
      if (!dragIds.length) {
        warn(labels.objectLocked, 3000);
        finish();
        return;
      }
      if (gesture.released && dragIds.some(id => lm.getLayerVersion(id) !== versions.get(id))) {
        fail();
        return;
      }
      const dx = Math.round(at.x - start.x), dy = Math.round(at.y - start.y);
      preview = true;
      lm.setTransformPreview(new Map(dragIds.map(id => [id, new Matrix().translate(dx, dy)])));
      objectFeedback.set({ dragOffset: { ids: dragIds, dx, dy } });
      if (gesture.released) {
        objectGesture.current = null;
        void transform.commitObjectDrag(dragIds, dx, dy).finally(() => objectFeedback.set({}));
      }
    };
    const click = async () => {
      const hits = await lm.pickLayersAt(start.x, start.y);
      if (!current()) return;
      const result = resolveObjectClickSelection({ hits, currentSelectedIds, currentActiveId, shiftKey, pierceThrough });
      select(result);
      if (pierceThrough && hits.length > 1) warn(labels.objectPierced.replace('{n}', String(hits.length)), 1400);
      ids = hits.length && (!shiftKey || result.selectedIds.includes(hits[0])) ? result.selectedIds : [];
      advance();
    };
    const gesture = {
      id: down.pointerId, released: false, cancel: finish,
      update(event: PointerEvent, end: boolean) {
        if (gesture.released) return;
        gesture.released = end;
        at = vp.screenToCanvas(event.clientX, event.clientY);
        moved ||= shouldStartObjectDrag(screen, { x: event.clientX, y: event.clientY });
        if (mode === 'marquee' && !moved) {
          if (end) void click().catch(fail);
        } else if (marquee) {
          const rect = normalizeMarqueeRect(start, at);
          objectFeedback.set({ marquee: rect });
          if (end) void lm.pickLayersInRect(rect).then(hits => {
            if (current()) select(resolveObjectMarqueeSelection({ hits, currentSelectedIds, shiftKey }));
            finish();
          }).catch(fail);
        } else advance();
      },
    };
    objectGesture.current = gesture;
    if (mode === 'click') void click().catch(fail);
  };

  const cancelFingerTool = () => {
    const session = touchSessionRef.current;
    if (!session?.toolStarted) return;
    session.toolStarted = false;
    if (pendingStroke.current && activePointersRef.current.has(pendingStroke.current.id)) pendingStroke.current = null;
    const pipeline = strokePipelineRef.current;
    const layer = activeLayerRef.current;
    if (pipeline?.getIsDrawing() || brush.isHolding() || liquify.isActive()) {
      // A held stroke never reached the layer: reverting would wipe the stroke before it
      const drawn = brush.cancel();
      if (layer && (drawn || liquify.isActive())) layerManagerRef.current?.revertToPingPong(layer.id);
    }
    pluginTool?.onCancel();
    RulerManager.getInstance().onStrokeEnd();
    selectionEngineRef.current?.clearDraft();
    shapeGraphicRef.current?.clear();
    requestRender();
    vector.cancelDrag();
    shapes.cancel();
    liquify.cancel();
  };

  const beginPair = () => {
    const [[a, first], [b, second]] = activePointersRef.current;
    const dist = Math.hypot(first.x - second.x, first.y - second.y);
    touchInitialDistRef.current = dist;
    viewportRef.current?.beginPinch();
    touchLastMidRef.current = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    touchTwistRef.current = {
      a, b, last: Math.atan2(second.y - first.y, second.x - first.x),
      twist: 0, engaged: false, raw: viewportRef.current?.getState().rotation ?? 0,
    };
    quickPinchRef.current = new QuickPinchTracker(dist, Date.now());
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const touch = e.pointerType === 'touch';
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    if (!touch && (pendingStroke.current || isMultiTouchGestureRef.current)) return;
    if (filterModalOpenRef.current || radialMenuOpenRef.current || desktopPopupOpenRef.current || clipboardMenuOpenRef?.current) return;
    if ((e.target as HTMLElement | null)?.closest?.('[data-transform-overlay], [data-canvas-resize-overlay], button, select, input, textarea, [role="dialog"], [role="menu"]')) return;
    if (((isTransformActive && !touch) || resizeModalOpenRef?.current) && e.button !== 1 && !isSpacePressedRef.current && currentTool !== 'hand') return;
    if (e.pointerType === 'mouse' && e.button === 2) return;
    if (e.pointerType === 'pen' && e.button !== 0 && e.button !== 5 && !hasDrawingContact(e)) return;
    if (e.pointerType === 'pen') palmRejector.noteStylus(e.nativeEvent, 'down');
    const penAction = getPenPointerAction(e);
    if (penAction && (!penAction.startsWith('tool_') || penAction === 'tool_resize')) {
      e.preventDefault();
      return;
    }
    // The pen event can arrive before the shortcut's tool selection has rendered.
    const penTool = penAction === 'tool_eyedropper' ? 'eyedropper' : penAction === 'tool_eraser' ? 'eraser' : undefined;
    const pointerTool = penTool ?? currentTool;
    const tail = tailRef.current;
    if (tail && !touch) finishTail(tail.id);
    if (e.button === 0 || e.button === 5) updateBrushCursor(e.clientX, e.clientY);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    // Prevent mobile gesture scrolling, zoom jumping, and touch cancellation
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      try {
        e.preventDefault();
      } catch {}
    }

    // A second contact can also be primary. Only a reused live ID proves a missed release.
    if (touch) {
      if (activePointersRef.current.has(e.pointerId)) emptyRef.current();
      if (palmRejector.isPalm(e.nativeEvent, getTouchGestureSettings().palmRejectionMode)) return;
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    } else {
      if (activePointersRef.current.size) {
        cancelFingerTool();
        if (touchSessionRef.current) touchSessionRef.current.overlayTool = undefined;
        clearTimeout(radialLongPressTimerRef.current);
        pendingTouchDownRef.current = null;
        pendingSingleFingerPanRef.current = null;
        isPanningRef.current = false;
        for (const id of activePointersRef.current.keys()) palmPointersRef.current.add(id);
      }
      toolPointers.current.add(e.pointerId);
    }

    if (e.pointerType === 'touch') {
      if (!touchSessionRef.current) {
        touchSessionRef.current = {
          startTime: Date.now(),
          startPos: { x: e.clientX, y: e.clientY },
          starts: new Map([[e.pointerId, { x: e.clientX, y: e.clientY }]]),
          maxPointers: activePointersRef.current.size,
          hasMoved: false,
          toolStarted: false,
          pendingBucketTarget: null,
          rapidTriggered: false,
          swipeTriggered: false,
          quickPinchTriggered: false,
        };
      } else {
        touchSessionRef.current.starts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        touchSessionRef.current.maxPointers = Math.max(
          touchSessionRef.current.maxPointers,
          activePointersRef.current.size
        );
        touchSessionRef.current.pendingBucketTarget = null;
        touchSessionRef.current.overlayTool = undefined;
      }
    }

    // Multi-touch gestures (Pinch-zoom / Quick-pinch fit / 2-finger Undo / 3-finger Redo / 3-finger Swipe / 4-finger Fullscreen)
    if (e.pointerType === 'touch' && activePointersRef.current.size >= 2) {
      cancelObject();
      isMultiTouchGestureRef.current = true;
      cancelPaintUnfilled();
      cancelMarquee();
      clearTimeout(radialLongPressTimerRef.current);
      pendingTouchDownRef.current = null;
      pendingSingleFingerPanRef.current = null;
      isPanningRef.current = false;
      if (eyedropperTouchRef.current) {
        eyedropperTouchRef.current = null;
        onTouchEyedropperChange?.(null);
      }
      cancelFingerTool();

      if (activePointersRef.current.size === 2) {
        beginPair();
        armRapidUndoRedo(2);
      } else if (activePointersRef.current.size === 3) {
        quickPinchRef.current = null;
        armRapidUndoRedo(3);
      } else {
        quickPinchRef.current = null;
        clearRapidTimers();
      }
      return;
    }

    if (touch && (isMultiTouchGestureRef.current || toolPointers.current.size || pendingStroke.current || isTransformActive)) {
      palmPointersRef.current.add(e.pointerId);
      return;
    }

    overlayBlockedPointers.current.delete(e.pointerId);
    const overlayTool = touch && overlayTouchTools.get(e.nativeEvent);
    if (overlayTool && touchSessionRef.current) {
      touchSessionRef.current.overlayTool = overlayTool;
      return;
    }
    // Middle click, Spacebar or the hand tool = Pan
    if ((!penTool && e.button === 1) || isSpacePressedRef.current || (pointerTool === 'hand' && e.button === 0)) {
      isPanningRef.current = true;
      lastPanPosRef.current = { x: e.clientX, y: e.clientY };
      if (containerRef.current) containerRef.current.style.cursor = 'grabbing';
      return;
    }

    if (e.button !== 0 && (e.buttons & 1) === 0 && e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    if (isTransformActive) return;

    // Keep touch registration above this guard so a second finger can still pinch or twist.
    if (ctx.blockCanvasPaintForOverlayRef?.current) {
      overlayBlockedPointers.current.add(e.pointerId);
      if (e.pointerType === 'touch' && !isPressureTouchAsStylus(e.nativeEvent) &&
          getTouchGestureSettings().singleFingerMode === 'pan') {
        pendingSingleFingerPanRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      }
      return;
    }

    // Ctrl+Shift+click: pick the layer under the pointer instead of using the tool (selection and vector
    // tools keep their own Ctrl / Shift meanings).
    if (onPickLayer && e.pointerType !== 'touch' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
      && LAYER_PICK_TOOLS.has(pointerTool)) {
      onPickLayer(e.clientX, e.clientY);
      return;
    }

    if (e.pointerType === 'touch' && !isPressureTouchAsStylus(e.nativeEvent)) {
      const gestures = getTouchGestureSettings();
      // Stylus-only mode: ignore single-finger touch completely (multi-finger gestures still work above)
      if (gestures.singleFingerMode === 'ignore') {
        return;
      }
      // Palm rejection (smart: within 650 ms of stylus activity; stylus-only: always). The finger stays
      // listed, so a second finger still turns it into a two-finger undo / pinch.
      if (gestures.singleFingerMode !== 'pan' && palmRejector.decide(e.nativeEvent, gestures.palmRejectionMode) !== 'allow') {
        palmPointersRef.current.add(e.pointerId);
        return;
      }
      if (currentTool === 'object_select' && gestures.singleFingerMode !== 'pan') {
        startCanvasTool(e.nativeEvent);
        return;
      }
      const down = e.nativeEvent;
      if (gestures.singleFingerMode === 'pan') {
        pendingSingleFingerPanRef.current = { pointerId: down.pointerId, x: down.clientX, y: down.clientY };
      } else {
        pendingTouchDownRef.current = down;
      }
      clearTimeout(radialLongPressTimerRef.current);
      startHoldTimer(gestures.longPressDelayMs, () => {
        if (gestures.singleFingerMode === 'pan') {
          if (pendingSingleFingerPanRef.current?.pointerId !== down.pointerId) return;
          pendingSingleFingerPanRef.current = null;
        } else {
          if (pendingTouchDownRef.current !== down) return;
          pendingTouchDownRef.current = null;
        }
        hideBrushCursor();
        if (gestures.longPressAction === 'layerPick' && onPickLayer) {
          try { navigator.vibrate?.(22); } catch {}
          onPickLayer(down.clientX, down.clientY);
        } else if (gestures.longPressAction === 'eyedropper') {
          brush.pendingPick.current = null;
          eyedropperTouchRef.current = {
            pointerId: down.pointerId,
            previousColor: brushProps.color,
            pickedColor: brushProps.color,
            sampling: false,
            queued: null,
          };
          try { navigator.vibrate?.(22); } catch {}
          sampleTouchEyedropper(down.clientX, down.clientY);
        } else {
          radialTouchRef.current = down.pointerId;
          openRadialMenu({ x: down.clientX, y: down.clientY });
        }
      }, (timer) => { radialLongPressTimerRef.current = timer; });
      return;
    }

    const eraserTail = penTool ? penTool === 'eraser' && currentTool !== 'eraser' : isTabletEraser(e.nativeEvent, true);
    setEraserHover(eraserTail || penTool === 'eraser');
    startCanvasTool(e.nativeEvent, eraserTail, penTool);
  };

  const startCanvasTool = (e: PointerEvent, eraserTail = false, penTool?: 'eraser' | 'eyedropper') => {
    const currentTool = penTool ?? (eraserTail ? 'eraser' : ctx.currentTool);
    if (ctx.blockCanvasPaintForOverlayRef?.current) return;
    if (e.pointerType === 'touch' && touchSessionRef.current) touchSessionRef.current.toolStarted = true;
    if (ctx.canvasPick?.isOpen()) {
      if (e.pointerType !== 'touch') ctx.canvasPick.pickAt(e.clientX, e.clientY);
      else if (touchSessionRef.current && activePointersRef.current.size === 1) touchSessionRef.current.pendingBucketTarget = 'pick';
      return;
    }
    // Active v2.5 custom plugin tool intercepts single-pointer canvas strokes
    if (!penTool && !eraserTail && pluginTool?.isActive()) {
      const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (at) pluginTool.onDown(e, at);
      return;
    }
    // Quick Mask (快速遮色片): Transform/Move tool drags the ruby red mask directly with real-time live preview
    if (selection.isQuickMaskActive() && currentTool === 'transform') {
      const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (at && selection.beginQuickMaskMove(at)) {
        selectionMovePointerRef.current = e.pointerId;
        return;
      }
    }
    // Quick Mask (快速遮色片): brush/pencil/eraser paint the ruby red selection mask directly
    if (selection.isQuickMaskActive() && (
      eraserTail ||
      currentTool === 'brush' ||
      currentTool === 'pencil' ||
      currentTool === 'eraser' ||
      currentTool === 'select_brush' ||
      currentTool === 'select_eraser'
    )) {
      const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (at) {
        const isEraser = eraserTail || currentTool === 'eraser' || currentTool === 'select_eraser';
        selection.startQuickMaskStroke(at, isEraser, e);
      }
      return;
    }
    // The text tool makes or edits a text layer of its own, whatever layer is active
    if (currentTool === 'text') {
      const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (at) onTextTool?.(at);
      return;
    }
    // Selection pen / eraser only change the selection, like the lasso
    if (currentTool === 'select_brush' || currentTool === 'select_eraser') {
      const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (at) selection.startSelectBrush(at, currentTool === 'select_brush');
      return;
    }
    // Object select, ruler tool, or active 3D surface painting interacts with overlays directly (never paints 2D pixels)
    if (currentTool === 'object_select') {
      startObject(e);
      return;
    }
    if (currentTool === 'ruler' || (scene3dStore.getSurfacePaintActive() && scene3dStore.get().overlay.visible)) return;
    if (currentTool === 'bucket' && ctx.celColor?.isOpen()) {
      if (e.pointerType !== 'touch') ctx.celColor.fillAt(e.clientX, e.clientY);
      else if (touchSessionRef.current && activePointersRef.current.size === 1) touchSessionRef.current.pendingBucketTarget = 'celColor';
      return;
    }
    // Check & Auto-select Active Layer (Always allow seamless painting on reconnect)
    const isReadOnlyTool = ['eyedropper', 'lasso', 'magic_wand', 'select_rect', 'select_ellipse', 'select_polygon', 'ruler'].includes(currentTool);
    const returnFromEyedropper = () => {
      if (penTool && (ctx.currentTool !== 'eyedropper' ||
          (getSpringToolKeysEnabled() && getHeldPenAction() === 'tool_eyedropper'))) return;
      const back = eyedropperReturnTool ? eyedropperReturnTool() : 'brush';
      if (back && back !== 'eyedropper') setCurrentTool(back);
    };
    let targetLayer = activeLayer;
    if (!isReadOnlyTool && ctx.rejectAdjustmentPixels(targetLayer)) return;
    if (targetLayer?.layerType === 'group') {
      if (currentTool === 'transform') {
        const point = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        if (point) transform.startGroupDrag(targetLayer, e.pointerId, point);
        else void transform.startTransformMode('transform', targetLayer);
        return;
      }
      if (currentTool === 'mesh_warp') {
        void transform.startTransformMode('mesh', targetLayer);
        return;
      }
      // Liquify warps every editable layer of the folder together
      if (currentTool === 'liquify') {
        const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        if (at) liquify.start(targetLayer, at);
        return;
      }
      // The eyedropper samples the canvas as shown, so a folder being active does not matter.
      if (currentTool === 'eyedropper') {
        const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        if (at) brush.pickColor(at, targetLayer);
        returnFromEyedropper();
        return;
      }
      // The magic wand can sample a folder's merged picture (e.g. a lineart folder).
      if (currentTool === 'magic_wand') {
        const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        if (at) selection.selectWand(e, at, targetLayer);
        return;
      }
      warn('圖層組是資料夾。請選取組內的圖層再作畫。', 3000);
      return;
    }
    if (!targetLayer && layers.length > 0) {
      targetLayer = layers.find((l) => l.layerType !== 'group' && l.layerType !== 'adjustment' && !l.isLocked) ?? null;
      if (targetLayer && onSelectLayer) {
        onSelectLayer(targetLayer.id);
      }
    }

    if (!targetLayer) {
      if (onRequestCreateMyLayer) {
        onRequestCreateMyLayer();
      }
      warn('🎨 畫布中尚無可用圖層，請先建立新圖層！', 3000);
      return;
    }

    // Keep pipeline active layer synchronized immediately
    strokePipelineRef.current?.setActiveLayer(targetLayer.id);

    // Check Layer Lock: if locked, smoothly auto-switch to any available unlocked layer
    if (targetLayer.isLocked && currentTool !== 'eyedropper') {
      const unlocked = layers.find((l) => l.layerType !== 'group' && l.layerType !== 'adjustment' && !l.isLocked);
      if (unlocked) {
        targetLayer = unlocked;
        activeLayerRef.current = unlocked;
        if (onSelectLayer) onSelectLayer(unlocked.id);
        strokePipelineRef.current?.setActiveLayer(unlocked.id);
        warn(`💡 已為您切換至未鎖定圖層：「${unlocked.name}」`, 2500);
      } else {
        warn('⚠️ 此圖層目前已被鎖定，無法繪製或編輯！', 3000);
        return;
      }
    }

    if (!isReadOnlyTool && !canEditPixels(targetLayer)) {
      warn(
        ctx.isCanvasViewer
          ? (ctx.viewerReadOnlyWarn || '目前為旁觀模式，無法編輯畫布')
          : (ctx.p2pEditDeniedMessage?.(targetLayer) ?? '請先選擇自己的圖層、接管圖層，或請擁有者共用圖層。'),
        3500
      );
      return;
    }
    const local = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
    // A text layer's pixels come from its text: only selections and the eyedropper act on it
    if (targetLayer.layerType === 'text' && !isReadOnlyTool) {
      warn('這是文字圖層：用「文字」工具點它就能編輯；要用筆刷畫，請在圖層面板按「點陣化」或新增圖層。', 3500);
      return;
    }
    // A live layer (clone, fill, linked image) is redrawn from its recipe: only selections, the
    // eyedropper and the transform tools act on it
    const liveBlock = isReadOnlyTool || currentTool === 'transform' || currentTool === 'mesh_warp' ? null : ctx.livePaintBlock?.(targetLayer);
    if (liveBlock) {
      if (targetLayer && ctx.fileObject?.corners(targetLayer)) void ctx.fileObject.ask(targetLayer, 'paint');
      else warn(liveBlock, 3500);
      return;
    }
    if (currentTool === 'eraser' && !eraserTail && isLassoErase()) {
      if (local) selection.startLasso(e, local, currentTool);
      return;
    }
    // Eyedropper
    if (currentTool === 'eyedropper') {
      if (local) brush.pickColor(local, targetLayer);
      returnFromEyedropper();
      return;
    }

    // Paint bucket: lasso fill draws an outline; a click fills (on touch deferred to pointerup so a pinch never fills)
    if (currentTool === 'bucket') {
      if (fill.bucketMode === 'lasso') {
        if (local) selection.startLasso(e, local, currentTool);
      } else if (e.pointerType !== 'touch') {
        fill.handleBucketFill(e.clientX, e.clientY, targetLayer);
      } else if (touchSessionRef.current && activePointersRef.current.size === 1) {
        touchSessionRef.current.pendingBucketTarget = targetLayer;
      }
      return;
    }

    if (currentTool === 'paint_unfilled') {
      if (local && fill.startPaintUnfilled(local, targetLayer)) paintUnfilledPointerRef.current = e.pointerId;
      return;
    }

    // Transform Tool
    if (currentTool === 'transform' || currentTool === 'mesh_warp') {
      transform.startTransformMode(currentTool === 'mesh_warp' ? 'mesh' : 'transform', targetLayer);
      return;
    }

    // Liquify, Blur, and Smudge Tools
    if (LIQUIFY_TOOLS.includes(currentTool)) {
      if (local) liquify.start(targetLayer, local);
      return;
    }

    // Shapes and the gradient
    if (SHAPE_TOOLS.includes(currentTool) || currentTool === 'gradient') {
      if (local) shapes.start(local);
      return;
    }

    // Dragging the marching ants (no modifier: Shift / Alt / Ctrl still add or cut) moves the selection
    if (local && canDragSelectionEdge(currentTool) && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
      selection.beginSelectionMove(local, viewportRef.current?.getState().zoom ?? 1, e.pointerType)) {
      selectionMovePointerRef.current = e.pointerId;
      return;
    }
    if (currentTool === 'select_rect' || currentTool === 'select_ellipse') {
      if (local) {
        marqueePointerRef.current = e.pointerId;
        selection.startMarquee(currentTool === 'select_rect' ? 'rect' : 'ellipse', e, local);
      }
      return;
    }
    if (currentTool === 'select_polygon') {
      if (local) selection.handlePolygonPointerDown(e, local, viewportRef.current?.getState().zoom ?? 1);
      return;
    }
    // The magic wand selects at once. The lasso and smart fill draw an outline.
    if (currentTool === 'magic_wand') {
      if (local) selection.selectWand(e, local, targetLayer);
      return;
    }
    if (currentTool === 'lasso' || currentTool === 'smart_fill') {
      if (local) selection.startLasso(e, local, currentTool);
      return;
    }

    // Vector tools: Bézier pen points, node editing, and the drag tools (pen, eraser, pinch, width)
    const eraserProps = currentTool === 'eraser' ? eraserStrokeProperties(eraserTail && ctx.currentTool !== 'eraser'
      ? { ...brushProps, ...loadBrushTool('eraser') } : brushProps) : undefined;
    if (currentTool === 'vector_bezier') {
      if (local) vector.penPointerDown(local, e, targetLayer);
      return;
    }
    if (currentTool === 'vector_edit') {
      if (local) vector.vectorEditPointerDown(local, targetLayer, e.shiftKey || e.ctrlKey || e.metaKey, e.pointerType);
      return;
    }
    if (vector.isVectorDragTool(currentTool, targetLayer)) {
      if (local) {
        const tailSize = eraserTail ? eraserProps?.size : undefined;
        if (eraserTail && eraserProps) tailRef.current = { id: e.pointerId, props: eraserProps, vector: true };
        vector.startDrag(e, local, targetLayer, tailSize);
      }
      return;
    }

    // Brush, pencil, eraser
    if (local) {
      if (eraserTail && eraserProps) tailRef.current = { id: e.pointerId, props: eraserProps };
      const animation = deps.prepareAnimationStroke?.(targetLayer);
      // Buffer the first stroke (including its release) if the pick is still reading pixels.
      const pendingColor = brush.pendingPick.current;
      const preparing = pendingColor
        ? Promise.all([animation ?? targetLayer, pendingColor]).then(([layer]) => layer)
        : animation;
      if (!preparing) {
        brush.start(e, local, targetLayer, eraserProps);
        return;
      }
      const down = e;
      const queued: NonNullable<typeof pendingStroke.current> = { id: e.pointerId, moves: [] };
      pendingStroke.current = queued;
      void preparing.then(layer => {
        if (pendingStroke.current !== queued) return;
        pendingStroke.current = null;
        if (!layer) return;
        strokePipelineRef.current?.setActiveLayer(layer.id);
        brush.start(down, local, layer, eraserProps);
        for (const move of queued.moves) {
          const point = viewportRef.current?.screenToCanvas(move.clientX, move.clientY);
          if (point) brush.trackTiles(move, point, eraserProps?.size);
          brush.move(move);
        }
        if (queued.up) {
          brush.finish(queued.up);
          queued.after?.();
        }
      }, error => {
        if (pendingStroke.current === queued) pendingStroke.current = null;
        console.error('Could not prepare animation stroke', error);
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // A hover sample after contact is also a release when the platform omitted pointerup.
    if (e.pointerType === 'pen' && !hasDrawingContact(e) && toolPointers.current.has(e.pointerId)) {
      if (pendingStroke.current?.id === e.pointerId) pendingStroke.current.up = e.nativeEvent;
      else if (!finishTail(e.pointerId)) brush.interrupt(e.pointerId);
      toolPointers.current.delete(e.pointerId);
      overlayBlockedPointers.current.delete(e.pointerId);
      isPanningRef.current = false;
      palmRejector.noteStylus(e.nativeEvent, 'up');
      return;
    }
    if (pendingStroke.current?.id === e.pointerId) {
      if (!pendingStroke.current.up) pendingStroke.current.moves.push(e.nativeEvent);
      return;
    }
    // Pen hover and contact both arm smart palm rejection
    if (e.pointerType === 'pen') {
      palmRejector.noteStylus(e.nativeEvent, 'move');
      if (activePointersRef.current.size && !toolPointers.current.has(e.pointerId)) return;
    }
    if (e.pointerType === 'touch' && (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY))) return;
    const tail = tailRef.current;
    if (tail?.id === e.pointerId) {
      if (!hasDrawingContact(e) || filterModalOpenRef.current || radialMenuOpenRef.current || desktopPopupOpenRef.current) {
        finishTail(e.pointerId);
        return;
      }
      updateBrushCursor(e.clientX, e.clientY);
      const local = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (tail.vector) {
        if (local) vector.moveDrag(e.nativeEvent, local, tail.props.size);
      } else {
        if (local) brush.trackTiles(e, local, tail.props.size);
        brush.move(e.nativeEvent);
      }
      return;
    }
    if (radialTouchRef.current === e.pointerId) return;
    if (filterModalOpenRef.current || radialMenuOpenRef.current || desktopPopupOpenRef.current) return;
    if (e.pointerType === 'touch' && !activePointersRef.current.has(e.pointerId)) return;
    if (!tail) setEraserHover(e.pointerType === 'pen' && isTabletEraser(e.nativeEvent));
    updateBrushCursor(e.clientX, e.clientY);
    if (e.pointerType === 'touch') {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // Live touch long-press eyedropper dragging
      if (eyedropperTouchRef.current?.pointerId === e.pointerId) {
        sampleTouchEyedropper(e.clientX, e.clientY);
        return;
      }

      if (touchSessionRef.current) {
        // Each finger against its own touch-down point (the second finger is never near the
        // first one's, so comparing with that made every two-finger tap look like a drag)
        const start = touchSessionRef.current.starts.get(e.pointerId) ?? touchSessionRef.current.startPos;
        const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
        // Keep the same slop while the second finger lands and after the first one lifts.
        if (dist > TOUCH_TAP_SLOP) {
          touchSessionRef.current.hasMoved = true;
          touchSessionRef.current.pendingBucketTarget = null;
          clearRapidTimers();
        }
      }

      // If in multi-touch gesture mode (pinch-to-zoom / quick-pinch / 2-finger pan / 3-finger swipe / multi-finger undo-redo)
      if (isMultiTouchGestureRef.current || activePointersRef.current.size >= 2) {
        // 3-finger horizontal scrub: clear active layer (undoable)
        if (
          activePointersRef.current.size === 3 &&
          touchSessionRef.current &&
          !touchSessionRef.current.swipeTriggered &&
          !touchSessionRef.current.rapidTriggered &&
          getTouchGestureSettings().threeFingerScrubClear
        ) {
          if (threeFingerScrubRef.current.record(activePointersRef.current, Date.now())) {
            clearRapidTimers();
            touchSessionRef.current.swipeTriggered = true;
            touchSessionRef.current.hasMoved = true;
            try { navigator.vibrate?.([20, 30, 20]); } catch {}
            onThreeFingerScrubClear?.();
            return;
          }
        }

        // 3-finger swipe down: open Copy & Paste menu
        if (
          activePointersRef.current.size === 3 &&
          touchSessionRef.current &&
          !touchSessionRef.current.swipeTriggered &&
          !touchSessionRef.current.rapidTriggered &&
          getTouchGestureSettings().threeFingerSwipeCopyPaste
        ) {
          const swipe = detectThreeFingerSwipeDown(touchSessionRef.current.starts, activePointersRef.current);
          if (swipe.triggered) {
            clearRapidTimers();
            touchSessionRef.current.swipeTriggered = true;
            touchSessionRef.current.hasMoved = true;
            try { navigator.vibrate?.(25); } catch {}
            onOpenClipboardMenu?.(swipe.centroid);
            return;
          }
        }

        if (activePointersRef.current.size === 2 && viewportRef.current) {
          // Do not both transform the view and fire a tap for the same small wobble.
          if (!touchSessionRef.current?.hasMoved) return;
          const pts = Array.from(activePointersRef.current.values());
          const currentDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          const currentMid = {
            x: (pts[0].x + pts[1].x) / 2,
            y: (pts[0].y + pts[1].y) / 2,
          };

          if (currentDist <= 10 || !touchInitialDistRef.current || touchInitialDistRef.current <= 10) {
            beginPair();
            return;
          }
          quickPinchRef.current?.record(currentDist, Date.now());

          const viewport = viewportRef.current;
          viewport.batchTransform(() => {
            if (touchInitialDistRef.current && touchInitialDistRef.current > 10) {
              const zoomDelta = currentDist / touchInitialDistRef.current;
              const anchor = touchLastMidRef.current ?? currentMid;
              viewport.pinchAt(anchor.x, anchor.y, zoomDelta);
              touchInitialDistRef.current = currentDist;
            }

            // Twisting the fingers turns the view about them (after a small dead zone; snaps near right angles)
            const [idA, idB] = Array.from(activePointersRef.current.keys());
            const angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
            const twist = touchTwistRef.current;
            if (!twist || twist.a !== idA || twist.b !== idB) {
              touchTwistRef.current = {
                a: idA, b: idB, last: angle, twist: 0,
                engaged: twist?.engaged ?? false,
                raw: viewport.getState().rotation,
              };
            } else {
              const d = wrapAngle(angle - twist.last);
              twist.last = angle;
              if (!twist.engaged) {
                twist.twist += d;
                if (Math.abs(twist.twist) > TOUCH_ROTATE_ENGAGE) {
                  twist.engaged = true;
                  if (touchSessionRef.current) touchSessionRef.current.hasMoved = true; // not a two-finger tap
                  clearRapidTimers();
                }
              }
              if (twist.engaged) {
                twist.raw += d;
                const anchor = touchLastMidRef.current ?? currentMid;
                const current = viewport.getState().rotation;
                viewport.rotateAt(anchor.x, anchor.y, wrapAngle(snapRightAngle(twist.raw) - current));
              }
            }

            if (touchLastMidRef.current) {
              const panX = currentMid.x - touchLastMidRef.current.x;
              const panY = currentMid.y - touchLastMidRef.current.y;
              viewport.panBy(panX, panY);
            }
          });
          touchLastMidRef.current = currentMid;
        }
        return;
      }

      // A finger kept from painting by palm rejection never drives a tool (lasso points, strokes…)
      if (palmPointersRef.current.has(e.pointerId)) return;
      if (touchSessionRef.current?.overlayTool) {
        if (touchSessionRef.current.hasMoved) touchSessionRef.current.overlayTool(e.nativeEvent);
        return;
      }

      // Stylus-only single-finger pan mode: promote to pan once moved past slop
      const pendingPan = pendingSingleFingerPanRef.current;
      if (pendingPan?.pointerId === e.pointerId) {
        if (!touchSessionRef.current?.hasMoved) return;
        clearTimeout(radialLongPressTimerRef.current);
        pendingSingleFingerPanRef.current = null;
        isPanningRef.current = true;
        lastPanPosRef.current = { x: pendingPan.x, y: pendingPan.y };
      }

      // Stylus-only ignore mode: do not route single-finger touch to drawing tools
      if (!isPanningRef.current && getTouchGestureSettings().singleFingerMode === 'ignore') {
        return;
      }
    }

    const touchDown = pendingTouchDownRef.current;
    if (touchDown?.pointerId === e.pointerId) {
      if (!touchSessionRef.current?.hasMoved) return;
      clearTimeout(radialLongPressTimerRef.current);
      pendingTouchDownRef.current = null;
      startCanvasTool(touchDown);
    }

    if (overlayBlockedPointers.current.has(e.pointerId) && !isPanningRef.current) return;

    if (objectGesture.current?.id === e.pointerId && !objectGesture.current.released) {
      objectGesture.current.update(e.nativeEvent, false);
      return;
    }

    // Active Liquify / Blur / Smudge brush execution
    if (viewportRef.current && liquify.move(viewportRef.current.screenToCanvas(e.clientX, e.clientY))) return;

    // Pan via spacebar or middle click
    if (isPanningRef.current) {
      const dx = e.clientX - lastPanPosRef.current.x;
      const dy = e.clientY - lastPanPosRef.current.y;
      lastPanPosRef.current = { x: e.clientX, y: e.clientY };
      viewportRef.current?.panBy(dx, dy);
      return;
    }

    // Broadcast cursor with 35ms throttle to eliminate websocket flooding
    if (viewportRef.current) {
      const local = viewportRef.current.screenToCanvas(e.clientX, e.clientY);
      if (isTracked(e.pointerId) && transform.moveGroupDrag(e.pointerId, local)) return;
      const now = performance.now();
      if (now - lastCursorEmitTimeRef.current > 35) {
        lastCursorEmitTimeRef.current = now;
        emitCursor(
          Math.round(local.x),
          Math.round(local.y),
          Boolean((e.buttons & 1) && activeLayer && canEditPixels(activeLayer)),
          brushProps.size
        );
      }

      if (pluginTool?.isActive() && pluginTool.onMove(e.nativeEvent, local)) {
        return;
      }

      if (selectionMovePointerRef.current === e.pointerId) {
        selection.updateSelectionMove(local);
        return;
      }
      updateSelectionMoveHover(e, local);
      if (currentTool === 'select_rect' || currentTool === 'select_ellipse') {
        if (marqueePointerRef.current === e.pointerId) selection.updateMarquee(e, local);
        return;
      }
      if (currentTool === 'select_polygon') {
        selection.updatePolygonHover(local);
        return;
      }

      if (currentTool === 'paint_unfilled') {
        if (paintUnfilledPointerRef.current === e.pointerId && ((e.buttons & 1) !== 0 || e.pointerType === 'touch')) {
          fill.movePaintUnfilled(local);
        }
        return;
      }

      if (currentTool === 'vector_bezier') {
        vector.penPointerMove(local);
        return;
      }
      if (currentTool === 'vector_edit') {
        vector.vectorEditPointerMove(local, e.altKey);
        return;
      }
      if (vector.moveDrag(e.nativeEvent, local)) return;

      // Tiles the stroke crosses (undo restores all of them); no GPU read here
      if (selection.moveQuickMaskStroke(local, e.nativeEvent)) return;
      if (selection.moveSelectBrush(local)) return;
      if (currentTool !== 'lasso' && currentTool !== 'magic_wand') brush.trackTiles(e, local);

      // Lasso outline (selection, bucket lasso, smart fill, lasso erase) — only on active contact, never pen hover
      if ((currentTool === 'lasso' || fill.isLassoFill(currentTool) || isLassoErase()) && ((e.buttons & 1) !== 0 || e.pointerType === 'touch')) {
        selection.addLassoPoint(local);
        return;
      }

      // Shape / gradient live preview (Shift = square / circle / 45°, Alt = from the centre)
      if (shapes.move(e, local)) return;
    }

    // Stroke pipeline (brush, pencil, eraser), with the live outline preview
    brush.move(e.nativeEvent);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'pen') palmRejector.noteStylus(e.nativeEvent, 'up');
    palmPointersRef.current.delete(e.pointerId);
    if (pendingStroke.current?.id === e.pointerId) {
      if (e.type !== 'pointerup') pendingStroke.current = null;
      else pendingStroke.current.up = e.nativeEvent;
      if (tailRef.current?.id === e.pointerId) tailRef.current = null;
    } else if (finishTail(e.pointerId, e.nativeEvent)) return;
    if (!isTracked(e.pointerId)) return;
    const cancelled = e.type !== 'pointerup';
    if (e.pointerType === 'touch' && isMultiTouchGestureRef.current && touchSessionRef.current) {
      const start = touchSessionRef.current.starts.get(e.pointerId);
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > TOUCH_TAP_SLOP) touchSessionRef.current.hasMoved = true;
    }
    if (cancelled && e.pointerType === 'touch' && isMultiTouchGestureRef.current) {
      clearTouches();
      return;
    }
    const object = objectGesture.current;
    if (object?.id === e.pointerId) {
      if (cancelled) object.cancel();
      else object.update(e.nativeEvent, true);
    }
    if (cancelled && paintUnfilledPointerRef.current === e.pointerId) cancelPaintUnfilled();
    if (cancelled && marqueePointerRef.current === e.pointerId) cancelMarquee();
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    if (e.pointerType === 'touch') {
      clearTimeout(radialLongPressTimerRef.current);
      clearRapidTimers();
      hideBrushCursor();
    }

    // Finish touch long-press eyedropper
    const activeEyedropper = eyedropperTouchRef.current;
    if (activeEyedropper?.pointerId === e.pointerId) {
      eyedropperTouchRef.current = null;
      activePointersRef.current.delete(e.pointerId);
      touchSessionRef.current = null;
      onTouchEyedropperChange?.(null);
      if (!cancelled && onTouchEyedropperCommit) {
        const at = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        const sampled = activeEyedropper.sampledAt;
        // A move may still be queued behind the loupe's GPU read. Only commit the release point.
        if (at && sampled && sampled.x === at.x && sampled.y === at.y) {
          onTouchEyedropperCommit(activeEyedropper.pickedColor);
        } else if (at) {
          brush.pickColor(at, ctx.activeLayerRef.current, onTouchEyedropperCommit);
        }
      }
      return;
    }

    if (pendingSingleFingerPanRef.current?.pointerId === e.pointerId) {
      pendingSingleFingerPanRef.current = null;
    }

    const touchDown = pendingTouchDownRef.current;
    if (touchDown?.pointerId === e.pointerId) {
      pendingTouchDownRef.current = null;
      if (!cancelled) startCanvasTool(touchDown);
    }
    transform.endGroupDrag(e.pointerId);
    const overlayBlocked = overlayBlockedPointers.current.delete(e.pointerId);
    const prevCount = activePointersRef.current.size;
    if (e.pointerType === 'touch') {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size === 2) beginPair();
    } else toolPointers.current.delete(e.pointerId);
    if (radialTouchRef.current === e.pointerId) {
      radialTouchRef.current = null;
      touchSessionRef.current = null;
      return;
    }

    // Check quick inward pinch-to-fit as the 2-finger pair parts
    if (e.pointerType === 'touch' && prevCount === 2 && activePointersRef.current.size < 2 && quickPinchRef.current) {
      const tracker = quickPinchRef.current;
      quickPinchRef.current = null;
      if (
        !cancelled &&
        !isTransformActive &&
        getTouchGestureSettings().quickPinchToFit &&
        tracker.shouldFitOnRelease(Date.now())
      ) {
        if (touchSessionRef.current) touchSessionRef.current.quickPinchTriggered = true;
        onQuickFitCanvas?.();
        try { navigator.vibrate?.(25); } catch {}
        warn('🔍 雙指快捏：已符合畫面', 1400);
      }
    }

    // Process touch gestures: 2-finger Undo, 3-finger Redo, 4-finger Fullscreen, and single-finger Paint Bucket
    if (e.pointerType === 'touch') {
      if (isMultiTouchGestureRef.current) {
        if (activePointersRef.current.size === 0) {
          const session = touchSessionRef.current;
          const duration = session ? Date.now() - session.startTime : 0;
          const fingers = session && !isTransformActive
            ? multiFingerTapCount({
                maxPointers: session.maxPointers,
                hasMoved: session.hasMoved,
                durationMs: duration,
                cancelled,
                rapidTriggered: session.rapidTriggered,
                swipeTriggered: session.swipeTriggered,
                quickPinchTriggered: session.quickPinchTriggered,
              })
            : null;
          const action = touchTapAction(fingers, getTouchGestureSettings());
          if (action === 'undo') {
            // Preparation precedes the normal history queue. Let it submit the lifted stroke first.
            if (pendingStroke.current?.up) pendingStroke.current.after = () => undoRef.current();
            else undo();
            try { navigator.vibrate?.(35); } catch {}
            warn('↩️ 雙指輕點：已撤銷 (Undo)', 1500);
          } else if (action === 'redo') {
            redo();
            try { navigator.vibrate?.(35); } catch {}
            warn('↪️ 三指輕點：已重做 (Redo)', 1500);
          } else if (action === 'fullscreen') {
            onToggleFullscreen?.();
            try { navigator.vibrate?.(30); } catch {}
          } else if (action === 'fitView') {
            onQuickFitCanvas?.();
          } else if (action !== 'none') {
            onTouchTapAction?.(action);
            try { navigator.vibrate?.(30); } catch {}
          }
          clearTouches();
        }
        return;
      }

      if (touchSessionRef.current && activePointersRef.current.size === 0) {
        const session = touchSessionRef.current;
        const duration = Date.now() - session.startTime;
        if (!cancelled) session.overlayTool?.(e.nativeEvent);
        if (!cancelled && !session.hasMoved && duration < 400 && session.pendingBucketTarget) {
          if (session.pendingBucketTarget === 'pick') ctx.canvasPick?.pickAt(session.startPos.x, session.startPos.y);
          else if (session.pendingBucketTarget === 'celColor') ctx.celColor?.fillAt(session.startPos.x, session.startPos.y);
          else fill.handleBucketFill(session.startPos.x, session.startPos.y, session.pendingBucketTarget);
        }
        touchSessionRef.current = null;
        if (!session.toolStarted && !isPanningRef.current) return;
      }
    }

    if (e.pointerType === 'touch' && activePointersRef.current.size < 2) {
      touchInitialDistRef.current = null;
      touchLastMidRef.current = null;
      touchTwistRef.current = null;
    }

    if (object?.id === e.pointerId) return;
    if (overlayBlocked && !isPanningRef.current) return;

    if (paintUnfilledPointerRef.current === e.pointerId) {
      paintUnfilledPointerRef.current = null;
      const local = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
      if (local) fill.movePaintUnfilled(local);
      if (fill.finishPaintUnfilled()) return;
    }

    if (currentTool === 'vector_bezier' && !isPanningRef.current) {
      vector.endPenDrag();
      return;
    }
    if (currentTool === 'vector_edit' && !isPanningRef.current) {
      vector.vectorEditPointerUp();
      return;
    }

    // Vector pen stroke / vector edit drag
    if (vector.finishDrag()) return;

    // Finalize Liquify / Blur / Smudge Tool
    if (liquify.finish()) return;

    if (isPanningRef.current) {
      isPanningRef.current = false;
      if (containerRef.current) {
        containerRef.current.style.cursor = isSpacePressedRef.current ? 'grab' : '';
      }
      return;
    }

    if (selectionMovePointerRef.current === e.pointerId) {
      selectionMovePointerRef.current = null;
      if (cancelled) selection.cancelSelectionMove();
      else {
        const moveLocal = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
        if (moveLocal) selection.updateSelectionMove(moveLocal);
        selection.finishSelectionMove();
      }
      return;
    }
    const pluginUpLocal = viewportRef.current?.screenToCanvas(e.clientX, e.clientY) ?? null;
    if (pluginTool?.onUp(e.nativeEvent, pluginUpLocal, cancelled)) return;

    if (currentTool === 'select_rect' || currentTool === 'select_ellipse') {
      if (marqueePointerRef.current === e.pointerId) {
        marqueePointerRef.current = null;
        if (pluginUpLocal) selection.updateMarquee(e, pluginUpLocal);
        selection.finishMarquee();
      }
      return;
    }
    if (currentTool === 'select_polygon') return;

    // Lasso outline tools: fill the shape (bucket lasso / smart fill) or make the selection
    if (currentTool === 'smart_fill') {
      fill.executeSmartFill();
      return;
    }
    if (currentTool === 'bucket' && fill.bucketMode === 'lasso') {
      if (cancelled) selectionEngineRef.current?.clearDraft();
      else fill.executeLassoFill(lassoOutline);
      return;
    }
    if (currentTool === 'lasso') {
      selection.finishLasso();
      return;
    }
    if (selection.finishQuickMaskStroke()) return;
    if (selection.finishSelectBrush()) return;
    if (isLassoErase()) {
      selection.eraseLasso();
      return;
    }

    // Shapes / gradient: paint what was previewed
    const upLocal = viewportRef.current?.screenToCanvas(e.clientX, e.clientY);
    if (upLocal && shapes.finish(e, upLocal)) return;

    if (pendingStroke.current?.id !== e.pointerId) brush.finish(e.nativeEvent);
  };

  const handleLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTracked(e.pointerId) || e.currentTarget.hasPointerCapture?.(e.pointerId)) return;
    if (e.pointerType === 'pen') palmRejector.noteStylus(e.nativeEvent, 'up');
    if (objectGesture.current?.id === e.pointerId && !objectGesture.current.released) cancelObject();
    if (pendingStroke.current?.id === e.pointerId && !pendingStroke.current.up) pendingStroke.current = null;
    if (finishTail(e.pointerId)) return;
    transform.endGroupDrag(e.pointerId);
    if (paintUnfilledPointerRef.current === e.pointerId) cancelPaintUnfilled();
    if (marqueePointerRef.current === e.pointerId) cancelMarquee();
    if (e.pointerType === 'touch') emptyRef.current();
    else {
      toolPointers.current.delete(e.pointerId);
      overlayBlockedPointers.current.delete(e.pointerId);
      isPanningRef.current = false;
      brush.interrupt(e.pointerId);
    }
  };

  /** Canvas switch / engine rebuild: forget every pointer, gesture and pan in progress */
  const reset = () => {
    cancelObject();
    pendingStroke.current = null;
    pluginTool?.onCancel();
    cancelPaintUnfilled();
    cancelMarquee();
    selection.cancelPolygonLasso();
    clearTouches();
    toolPointers.current.clear();
    palmRejector.endContact();
    overlayBlockedPointers.current.clear();
    tailRef.current = null;
    setEraserHover(false);
    isSpacePressedRef.current = false;
    isPanningRef.current = false;
  };

  const hasActivePointer = () => activePointersRef.current.size > 0 || toolPointers.current.size > 0;
  return { objectFeedback, handlePointerDown, handlePointerMove, handlePointerUp, handleLostPointerCapture, isSpacePressedRef, reset, hasActivePointer };
}
