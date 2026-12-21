/**
 * 3D 參考 on the canvas: the scene seen through the perspective ruler's camera, laid over the
 * drawing as a see-through guide (never painted into a layer; 轉成圖層 does that on request).
 *
 * Uses a single persistent <canvas> + rAF coalescing for silky 60fps updates during dragging and
 * direct main-canvas 3D surface painting. Supports:
 * - Direct 3D surface painting right on the main canvas (left-drag paint, right-drag orbit)
 * - 1:1 ray-plane model dragging locked under the pointer at any canvas zoom and camera FOV
 * - Full camera orbit (360 deg yaw + +/-78 deg pitch), camera pan (left/right AND up/down), dolly & zoom
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CAMERA_PITCH_LIMIT, type ToolType } from '@atelier/shared';
import {
  ArrowDownToLine,
  ArrowUpDown,
  Box,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eraser,
  Eye,
  EyeOff,
  Grid3x3,
  GripVertical,
  Lock,
  Magnet,
  Maximize2,
  Move,
  MoveHorizontal,
  Paintbrush,
  PersonStanding,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Undo2,
  BrickWall,
  ZoomIn,
} from 'lucide-react';
import type { ViewportState } from '../../engine/Viewport';
import type { AnimationEngine } from '../../engine/AnimationEngine';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { evaluateScene3DAtFrame } from '../../engine/reference3d/scene3dKeyframes';
import { computeCameraDollyXZ, computeMagneticSnap, computePlaneMoveXZ, snapAngleDeg, type BoxBounds3D, type SnapGuide3D } from '../../engine/reference3d/scene3dSnap';
import { useI18n } from '../../context/I18nContext';
import { effectiveLens, useJointPoseActive, useMagneticSnapSettings, useRulerState, useScene3D, useSelected3DObjectId, useSurfacePaintActive, writeLens } from './scene3dHooks';
import { ensurePictureRenderer, getLoadedPictureRenderer, onPictureAsyncChange, renderScenePictureToCanvas, snapSceneObjectToSurface } from './pictureHost';
import { onSurfacePaintChange } from '../../engine/reference3d/surfacePaintBus';
import { MATERIAL_BRUSH_PRESETS, materialBrushStore, useSurfaceMaterial, type MaterialBrushPreset } from '../../engine/materialBrush';
import { OnCanvasJointOverlay, isArticulatedObject } from './OnCanvasJointOverlay';

type SurfacePaintModule = typeof import('../../engine/reference3d/surfacePaint3d');
let loadedPaintMod: SurfacePaintModule | null = null;
let paintModPromise: Promise<SurfacePaintModule> | null = null;
function ensureSurfacePaintModule(): Promise<SurfacePaintModule> {
  if (loadedPaintMod) return Promise.resolve(loadedPaintMod);
  if (!paintModPromise) {
    paintModPromise = import('../../engine/reference3d/surfacePaint3d').then((m) => {
      loadedPaintMod = m;
      return m;
    });
  }
  return paintModPromise;
}

interface Props {
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas?: (sx: number, sy: number) => { x: number; y: number };
  subscribeViewport?: (cb: () => void) => () => void;
  getViewportSnapshot?: () => ViewportState;
  currentTool?: ToolType;
  brushColor?: string;
  onOpen3DPanel?: () => void;
  onSwitchToBrush?: () => void;
  /** Optional evaluated scene override (e.g. during 3D keyframe playback) */
  sceneOverride?: import('../../engine/reference3d/scene3d').Scene3D | null;
  animationEngine?: AnimationEngine;
  /** True when the currently selected canvas layer is an independent 3D layer (renders via LayerManager cache at rest) */
  active3DLayerMode?: boolean;
}

type OverlayManipMode =
  | 'obj_plane'
  | 'obj_move'
  | 'obj_rotate_y'
  | 'obj_rotate'
  | 'obj_scale'
  | 'cam_orbit'
  | 'cam_pan'
  | 'cam_dolly'
  | 'cam_zoom';

/** Longest side of the on-screen guide at rest vs during live 60fps drag/paint (desktop vs mobile/touch) */
const OVERLAY_MAX_SIDE = 1280;
const OVERLAY_INTERACTIVE_SIDE = 768;
const MOBILE_MAX_SIDE = 768;
const MOBILE_INTERACTIVE_SIDE = 384;

function detectMobilePerf(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(pointer: coarse)').matches ||
    Math.min(window.innerWidth, window.innerHeight) < 768 ||
    (typeof navigator !== 'undefined' && (navigator.hardwareConcurrency || 8) <= 4),
  );
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

export function Reference3DOverlay({
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  screenToCanvas,
  subscribeViewport,
  currentTool,
  brushColor = '#f5c542',
  onOpen3DPanel,
  onSwitchToBrush,
  sceneOverride,
  animationEngine,
  active3DLayerMode = false,
  getViewportSnapshot,
}: Props) {
  const { t } = useI18n();
  const storeScene = useScene3D();
  const surfacePaintActive = useSurfacePaintActive();
  const [animFrame, setAnimFrame] = useState<number>(() => animationEngine?.getTime() ?? 0);
  const [isPlayingAnim, setIsPlayingAnim] = useState<boolean>(() => animationEngine?.getIsPlaying() ?? false);
  const [frameSyncRev, setFrameSyncRev] = useState<number>(() => scene3dStore.getRevision());
  useEffect(() => {
    if (!animationEngine) return;
    setAnimFrame(animationEngine.getTime());
    setIsPlayingAnim(animationEngine.getIsPlaying());
    const u1 = animationEngine.onFrameChange((f) => {
      setAnimFrame(f);
      setFrameSyncRev(scene3dStore.getRevision());
    });
    const u2 = animationEngine.onPlaybackStateChange((p) => {
      setIsPlayingAnim(p);
      if (p) setFrameSyncRev(scene3dStore.getRevision());
    });
    return () => { u1(); u2(); };
  }, [animationEngine]);

  const has3DKeyframes = (storeScene.keyframes?.length ?? 0) > 0;
  const editedSinceFrame = scene3dStore.getRevision() !== frameSyncRev;
  const evaluatedScene = useMemo(() => {
    if (sceneOverride) return sceneOverride;
    if (has3DKeyframes && (isPlayingAnim || !editedSinceFrame)) {
      return evaluateScene3DAtFrame(storeScene, animFrame);
    }
    return storeScene;
  }, [sceneOverride, has3DKeyframes, isPlayingAnim, editedSinceFrame, storeScene, animFrame]);

  const scene = evaluatedScene;
  const surfaceMat = useSurfaceMaterial();
  const selectedId = useSelected3DObjectId();
  const snapCfg = useMagneticSnapSettings();
  const [activeSnapGuides, setActiveSnapGuides] = useState<Array<{ x: number; y: number; kind: SnapGuide3D['kind']; label: string }>>([]);
  const ruler = useRulerState();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toScreenRef = useRef(canvasToScreen);
  toScreenRef.current = canvasToScreen;
  const toCanvasRef = useRef(screenToCanvas);
  toCanvasRef.current = screenToCanvas;

  const [manipMode, setManipMode] = useState<OverlayManipMode>('obj_plane');
  const jointPoseMode = useJointPoseActive();
  const setJointPoseMode = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(scene3dStore.getJointPoseActive()) : next;
    scene3dStore.setJointPoseActive(resolved);
  }, []);
  const [viewportTick, setViewportTick] = useState(0);
  const [showFloorGrid, setShowFloorGrid] = useState(true);
  const [paintRadius, setPaintRadius] = useState(26);
  const [paintEraser, setPaintEraser] = useState(false);
  const [, setUndoTick] = useState(0);
  const snapBusyRef = useRef(false);

  // Draggable position offset for the 3D floating toolbar & paint bar (plus auto-offset below Ruler HUD when active!)
  const [barOffset, setBarOffset] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = localStorage.getItem('atelier_3d_hud_offset');
      if (raw) {
        const p = JSON.parse(raw) as { x?: number; y?: number };
        if (typeof p.x === 'number' && typeof p.y === 'number') return { x: p.x, y: p.y };
      }
    } catch { /* ignore */ }
    return { x: 0, y: 0 };
  });
  const barDragRef = useRef<{ pointerId: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const startBarDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    barDragRef.current = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, ox: barOffset.x, oy: barOffset.y };
  };
  const moveBarDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = barDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const nx = Math.max(-520, Math.min(520, Math.round(d.ox + (e.clientX - d.sx))));
    const ny = Math.max(-44, Math.min(680, Math.round(d.oy + (e.clientY - d.sy))));
    setBarOffset({ x: nx, y: ny });
  };
  const endBarDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = barDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    barDragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    try { localStorage.setItem('atelier_3d_hud_offset', JSON.stringify(barOffset)); } catch { /* ignore */ }
  };
  const rulerHudVisible = ruler.mode !== 'off' && ruler.boundSource?.enabled !== false;
  const barBaseTop = rulerHudVisible ? 58 : 12;
  const barStyle: React.CSSProperties = {
    top: Math.max(8, barBaseTop + barOffset.y),
    transform: `translateX(calc(-50% + ${barOffset.x}px))`,
  };

  const isObjectMode = currentTool === 'object_select' || active3DLayerMode;
  const visible = (scene.overlay.visible || active3DLayerMode) && scene.objects.some((o) => o.visible);
  const isInteractivePaint = surfacePaintActive && visible;
  const isInteractive = visible && (isObjectMode || isInteractivePaint);
  const showLiveOverlayCanvas = visible && (!active3DLayerMode || jointPoseMode || isInteractivePaint || currentTool === 'object_select');
  const lens = effectiveLens(scene, ruler);
  const hasWalls = useMemo(() => scene.objects.some((o) => Boolean(o.wallRole)), [scene.objects]);

  const visibleObjects = useMemo(() => scene.objects.filter((o) => o.visible), [scene.objects]);
  const selectedObj = useMemo(
    () => visibleObjects.find((o) => o.id === selectedId) ?? visibleObjects[0] ?? null,
    [visibleObjects, selectedId],
  );

  // Preload paint module as soon as 3D paint mode is turned on
  useEffect(() => {
    if (surfacePaintActive) {
      void ensureSurfacePaintModule();
      void ensurePictureRenderer();
    }
  }, [surfacePaintActive]);

  const dragRef = useRef<{
    pointerId: number;
    kind: 'manip' | 'paint' | 'orbit_right';
    startX: number;
    startY: number;
    startCanvasX: number;
    startCanvasY: number;
    mode: OverlayManipMode;
    objId: string | null;
    startPos: [number, number, number];
    startRot: [number, number, number];
    startScale: [number, number, number];
    startPlaneHit: [number, number, number] | null;
    startCamX: number;
    startCamZ: number;
    startCamH: number;
    startCamQuarter: number;
    startYaw: number;
    startPitch: number;
    startFov: number;
    camBasis: { right: [number, number, number]; up: [number, number, number]; dist: number } | null;
    snapOffset?: { minOffset: [number, number, number]; maxOffset: [number, number, number] } | null;
    snapOthers?: BoxBounds3D[];
    paintStroke?: { objId: string; baseColor: string; prevUV: { u: number; v: number }; meshUuid: string; faceGroup: number };
  } | null>(null);

  const blockContextUntilRef = useRef(0);
  useEffect(() => {
    const onWinContext = (ev: MouseEvent) => {
      if (dragRef.current?.kind === 'orbit_right' || Date.now() < blockContextUntilRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    window.addEventListener('contextmenu', onWinContext, true);
    return () => window.removeEventListener('contextmenu', onWinContext, true);
  }, []);

  // Latest render parameters kept in ref so rAF coalescing never triggers extra React state renders
  const liveRenderRef = useRef({ scene, lens, canvasWidth, canvasHeight, isObjectMode, showFloorGrid, visible: showLiveOverlayCanvas });
  liveRenderRef.current = { scene, lens, canvasWidth, canvasHeight, isObjectMode, showFloorGrid, visible: showLiveOverlayCanvas };

  const rafIdRef = useRef(0);
  const sharpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInteractiveRenderRef = useRef(0);

  const flushRender = useCallback((highQuality: boolean) => {
    const el = canvasRef.current;
    const cur = liveRenderRef.current;
    if (!el || !cur.visible) return;
    const mobilePerf = detectMobilePerf();
    const maxSide = mobilePerf
      ? (highQuality ? MOBILE_MAX_SIDE : MOBILE_INTERACTIVE_SIDE)
      : (highQuality ? OVERLAY_MAX_SIDE : OVERLAY_INTERACTIVE_SIDE);
    const fit = Math.min(1, maxSide / Math.max(cur.canvasWidth, cur.canvasHeight));
    const opts = {
      scene: cur.scene,
      lens: cur.lens,
      canvasWidth: cur.canvasWidth,
      canvasHeight: cur.canvasHeight,
      outWidth: Math.max(1, Math.round(cur.canvasWidth * fit)),
      outHeight: Math.max(1, Math.round(cur.canvasHeight * fit)),
      style: cur.scene.overlay.style,
      showFloorGrid: cur.isObjectMode && cur.showFloorGrid,
      interactive: !highQuality,
      mobilePerf,
    };
    const loaded = getLoadedPictureRenderer();
    if (loaded) {
      loaded.renderToCanvas(opts, el);
    } else {
      void renderScenePictureToCanvas(opts, el).catch((error) => console.warn('[3d] overlay render failed:', error));
    }
  }, []);

  const scheduleRender = useCallback((interactive = false) => {
    if (sharpenTimerRef.current) {
      clearTimeout(sharpenTimerRef.current);
      sharpenTimerRef.current = null;
    }
    if (!rafIdRef.current) {
      rafIdRef.current = requestAnimationFrame((now) => {
        rafIdRef.current = 0;
        const activeDrag = Boolean(dragRef.current) || interactive;
        const mobilePerf = detectMobilePerf();
        // On mobile/touch devices, pace interactive curved/3D frames to ~30fps budget so touch input stays responsive
        if (activeDrag && mobilePerf && now - lastInteractiveRenderRef.current < 32) {
          sharpenTimerRef.current = setTimeout(() => {
            sharpenTimerRef.current = null;
            flushRender(!dragRef.current);
          }, 36);
          return;
        }
        if (activeDrag) lastInteractiveRenderRef.current = now;
        flushRender(!activeDrag);
        if (activeDrag) {
          sharpenTimerRef.current = setTimeout(() => {
            sharpenTimerRef.current = null;
            if (!dragRef.current) flushRender(true);
          }, mobilePerf ? 180 : 140);
        }
      });
    }
  }, [flushRender]);

  // Trigger rAF render whenever scene/lens/visibility/grid changes
  useEffect(() => {
    if (!visible) return;
    scheduleRender(Boolean(dragRef.current));
  }, [visible, scene, lens, canvasWidth, canvasHeight, isObjectMode, showFloorGrid, scheduleRender]);

  // Subscribe to async model loads and 3D surface paint dabs (directly via rAF — zero React re-renders!)
  useEffect(() => {
    const u1 = onPictureAsyncChange(() => scheduleRender(false));
    const u2 = onSurfacePaintChange(() => scheduleRender(true));
    return () => {
      u1();
      u2();
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      if (sharpenTimerRef.current) clearTimeout(sharpenTimerRef.current);
    };
  }, [scheduleRender]);

  // Follow pan / zoom / rotate / mirror with a CSS matrix from three canvas corners
  useEffect(() => {
    if (!visible) return;
    const place = () => {
      const el = canvasRef.current;
      if (el) {
        const canvasToScreenFn = toScreenRef.current;
        const o = canvasToScreenFn(0, 0);
        const x = canvasToScreenFn(canvasWidth, 0);
        const y = canvasToScreenFn(0, canvasHeight);
        const a = (x.x - o.x) / canvasWidth;
        const b = (x.y - o.y) / canvasWidth;
        const c = (y.x - o.x) / canvasHeight;
        const d = (y.y - o.y) / canvasHeight;
        el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${o.x}, ${o.y})`;
      }
      if (jointPoseMode) setViewportTick((n) => n + 1);
    };
    place();
    const unsubscribe = subscribeViewport?.(place);
    window.addEventListener('resize', place);
    return () => {
      unsubscribe?.();
      window.removeEventListener('resize', place);
    };
  }, [visible, subscribeViewport, canvasWidth, canvasHeight, jointPoseMode]);

  const toCanvasPoint = (clientX: number, clientY: number): { x: number; y: number } => {
    if (toCanvasRef.current) return toCanvasRef.current(clientX, clientY);
    // Fallback invert from canvasToScreen
    const o = toScreenRef.current(0, 0);
    const ex = toScreenRef.current(canvasWidth, 0);
    const ey = toScreenRef.current(0, canvasHeight);
    const sx = (ex.x - o.x) / Math.max(1, canvasWidth) || 1;
    const sy = (ey.y - o.y) / Math.max(1, canvasHeight) || 1;
    return { x: (clientX - o.x) / sx, y: (clientY - o.y) / sy };
  };

  const cycleObject = (delta: -1 | 1) => {
    if (!visibleObjects.length) return;
    const idx = selectedObj ? visibleObjects.findIndex((o) => o.id === selectedObj.id) : 0;
    const next = visibleObjects[(idx + delta + visibleObjects.length) % visibleObjects.length];
    if (next) scene3dStore.setSelectedObjectId(next.id);
  };

  const snapToSurface = async (objId = selectedObj?.id, checkpoint = true) => {
    if (!objId || snapBusyRef.current) return;
    snapBusyRef.current = true;
    try {
      const current = scene3dStore.get();
      const targetY = await snapSceneObjectToSurface(current, objId);
      if (targetY === null) return;
      scene3dStore.update((d) => {
        const target = d.objects.find((o) => o.id === objId);
        if (target) target.position[1] = targetY;
      }, { checkpoint });
    } finally {
      snapBusyRef.current = false;
    }
  };

  const resetSelectedTransform = () => {
    if (!selectedObj) return;
    scene3dStore.update((d) => {
      const target = d.objects.find((o) => o.id === selectedObj.id);
      if (target) {
        target.position = [0, 0, -4];
        target.rotation = [0, 0, 0];
        target.scale = [1, 1, 1];
      }
    });
  };

  const onOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInteractive) return;
    const cPt = toCanvasPoint(e.clientX, e.clientY);

    // Right-drag in 3D paint or object mode orbits the 3D camera right on the main canvas (suppresses canvas radial menu)
    if (e.button === 2 && (isInteractivePaint || isObjectMode)) {
      e.preventDefault();
      e.stopPropagation();
      blockContextUntilRef.current = Date.now() + 60_000;
      e.currentTarget.setPointerCapture(e.pointerId);
      scene3dStore.checkpoint();
      dragRef.current = {
        pointerId: e.pointerId,
        kind: 'orbit_right',
        startX: e.clientX,
        startY: e.clientY,
        startCanvasX: cPt.x,
        startCanvasY: cPt.y,
        mode: 'cam_orbit',
        objId: selectedObj?.id ?? null,
        startPos: selectedObj ? [...selectedObj.position] : [0, 0, -4],
        startRot: selectedObj ? [...selectedObj.rotation] : [0, 0, 0],
        startScale: selectedObj ? [...selectedObj.scale] : [1, 1, 1],
        startPlaneHit: null,
        startCamX: storeScene.camera.x,
        startCamZ: storeScene.camera.z,
        startCamH: storeScene.camera.height,
        startCamQuarter: storeScene.camera.quarter,
        startYaw: lens.yaw,
        startPitch: lens.pitch,
        startFov: lens.fov,
        camBasis: null,
      };
      return;
    }

    if (e.button !== 0) return;

    // 1. Direct 3D Surface Painting RIGHT ON THE MAIN CANVAS
    if (isInteractivePaint && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const renderer = getLoadedPictureRenderer();
      const paintMod = loadedPaintMod;
      if (renderer && paintMod) {
        const hit = renderer.pickSurfaceAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y);
        if (hit) {
          e.currentTarget.setPointerCapture(e.pointerId);
          scene3dStore.setSelectedObjectId(hit.objId);
          const mat = materialBrushStore.get();
          paintMod.surfacePaint3d.beginStroke(hit.objId, hit.baseColor, hit.seedImage);
          paintMod.surfacePaint3d.paintDab(hit.objId, hit.baseColor, hit.uv, {
            color: brushColor,
            radiusPx: paintRadius,
            opacity: 0.95,
            eraser: paintEraser,
            material: mat,
            clipRect: hit.clipRect,
            uvScale: hit.uvScale,
          });
          setUndoTick((n) => n + 1);
          dragRef.current = {
            pointerId: e.pointerId,
            kind: 'paint',
            startX: e.clientX,
            startY: e.clientY,
            startCanvasX: cPt.x,
            startCanvasY: cPt.y,
            mode: manipMode,
            objId: hit.objId,
            startPos: [0, 0, -4],
            startRot: [0, 0, 0],
            startScale: [1, 1, 1],
            startPlaneHit: null,
            startCamX: storeScene.camera.x,
            startCamZ: storeScene.camera.z,
            startCamH: storeScene.camera.height,
            startCamQuarter: storeScene.camera.quarter,
            startYaw: lens.yaw,
            startPitch: lens.pitch,
            startFov: lens.fov,
            camBasis: null,
            paintStroke: {
              objId: hit.objId,
              baseColor: hit.baseColor,
              prevUV: hit.uv,
              meshUuid: hit.meshUuid,
              faceGroup: hit.faceGroup,
            },
          };
          scheduleRender(true);
          return;
        }
      } else {
        void Promise.all([ensurePictureRenderer(), ensureSurfacePaintModule()]);
      }
      // Clicked empty background while in 3D paint mode: don't fall through to 2D canvas
      return;
    }

    if (!isObjectMode) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    scene3dStore.checkpoint();

    const renderer = getLoadedPictureRenderer();
    let targetObj = selectedObj;
    // Clicking directly on another unlocked 3D object in object modes auto-selects it
    if (renderer && manipMode.startsWith('obj_')) {
      const hit = renderer.pickSurfaceAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y);
      if (hit) {
        const found = visibleObjects.find((o) => o.id === hit.objId);
        if (found && !found.locked) {
          targetObj = found;
          if (found.id !== selectedId) scene3dStore.setSelectedObjectId(found.id);
        }
      }
    }

    // Refuse object transform drags when the target object is locked
    if (manipMode.startsWith('obj_') && targetObj?.locked) {
      return;
    }

    const startPos: [number, number, number] = targetObj ? [...targetObj.position] : [0, 0, -4];
    let startPlaneHit: [number, number, number] | null = null;
    let camBasis: { right: [number, number, number]; up: [number, number, number]; dist: number } | null = null;
    let snapOffset: { minOffset: [number, number, number]; maxOffset: [number, number, number] } | null = null;
    let snapOthers: BoxBounds3D[] | undefined;
    if (renderer) {
      if (manipMode === 'obj_plane') {
        startPlaneHit = renderer.intersectPlaneAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y, startPos, [0, 1, 0]);
      } else if (manipMode === 'obj_move') {
        startPlaneHit = renderer.intersectPlaneAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y, startPos, 'camera');
      }
      if ((manipMode === 'obj_plane' || manipMode === 'obj_move') && targetObj) {
        snapOffset = renderer.getObjectWorldBoundsOffset(scene, targetObj.id);
        snapOthers = renderer.collectSnapBoxes(scene, targetObj.id);
      }
      const basis = renderer.cameraBasis({ scene, lens, canvasWidth, canvasHeight });
      const dist = Math.max(
        1.2,
        Math.hypot(startPos[0] - basis.pos[0], startPos[1] - basis.pos[1], startPos[2] - basis.pos[2]),
      );
      camBasis = { right: basis.right, up: basis.up, dist };
    }

    dragRef.current = {
      pointerId: e.pointerId,
      kind: 'manip',
      startX: e.clientX,
      startY: e.clientY,
      startCanvasX: cPt.x,
      startCanvasY: cPt.y,
      mode: manipMode,
      objId: targetObj?.id ?? null,
      startPos,
      startRot: targetObj ? [...targetObj.rotation] : [0, 0, 0],
      startScale: targetObj ? [...targetObj.scale] : [1, 1, 1],
      startPlaneHit,
      startCamX: storeScene.camera.x,
      startCamZ: storeScene.camera.z,
      startCamH: storeScene.camera.height,
      startCamQuarter: storeScene.camera.quarter,
      startYaw: lens.yaw,
      startPitch: lens.pitch,
      startFov: lens.fov,
      camBasis,
      snapOffset,
      snapOthers,
    };
  };

  const onOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();

    const cPt = toCanvasPoint(e.clientX, e.clientY);

    // 1. Live main-canvas 3D surface painting
    if (d.kind === 'paint' && d.paintStroke) {
      const renderer = getLoadedPictureRenderer();
      const paintMod = loadedPaintMod;
      if (renderer && paintMod) {
        const hit = renderer.pickSurfaceAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y);
        if (hit && hit.objId === d.paintStroke.objId) {
          const mat = materialBrushStore.get();
          const opts = {
            color: brushColor,
            radiusPx: paintRadius,
            opacity: 0.95,
            eraser: paintEraser,
            material: mat,
            clipRect: hit.clipRect,
            uvScale: hit.uvScale,
          };
          const sameFace = hit.meshUuid === d.paintStroke.meshUuid && hit.faceGroup === d.paintStroke.faceGroup;
          if (sameFace) {
            paintMod.surfacePaint3d.paintSegment(d.paintStroke.objId, d.paintStroke.baseColor, d.paintStroke.prevUV, hit.uv, opts);
          } else {
            paintMod.surfacePaint3d.paintDab(d.paintStroke.objId, d.paintStroke.baseColor, hit.uv, opts);
          }
          d.paintStroke.prevUV = hit.uv;
          d.paintStroke.meshUuid = hit.meshUuid;
          d.paintStroke.faceGroup = hit.faceGroup;
        }
      }
      return;
    }

    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    // Canvas-space delta: completely independent of 2D canvas zoom level!
    const dcx = cPt.x - d.startCanvasX;
    const dcy = cPt.y - d.startCanvasY;
    const renderer = getLoadedPictureRenderer();

    // Right-drag orbit OR cam_orbit mode: full 360° yaw (with quarter turns) + full pitch
    if (d.kind === 'orbit_right' || d.mode === 'cam_orbit') {
      let yaw = d.startYaw + dx * 0.25;
      let quarter = d.startCamQuarter;
      while (yaw > 45) { yaw -= 90; quarter += 1; }
      while (yaw < -45) { yaw += 90; quarter -= 1; }
      quarter = ((quarter % 4) + 4) % 4;
      const pitch = Math.max(-CAMERA_PITCH_LIMIT, Math.min(CAMERA_PITCH_LIMIT, d.startPitch - dy * 0.25));
      if (quarter !== scene3dStore.get().camera.quarter) {
        scene3dStore.update((draft) => { draft.camera.quarter = quarter; }, { checkpoint: false });
      }
      writeLens({ yaw: round(yaw, 1), pitch: round(pitch, 1) });
      return;
    }

    const applyMagnetic = (
      cand: [number, number, number],
      lockY: boolean,
      forceSnap: boolean,
    ): [number, number, number] => {
      const useSnap = forceSnap || snapCfg.magneticSnap || snapCfg.snapPivot || snapCfg.snapGrid;
      if (!useSnap || !d.snapOffset) {
        if (activeSnapGuides.length > 0) setActiveSnapGuides([]);
        return cand;
      }
      const res = computeMagneticSnap({
        candidatePos: cand,
        minOffset: d.snapOffset.minOffset,
        maxOffset: d.snapOffset.maxOffset,
        others: d.snapOthers ?? [],
        snapFace: forceSnap || snapCfg.magneticSnap,
        snapPivot: snapCfg.snapPivot,
        snapGrid: snapCfg.snapGrid,
        preventPenetration: forceSnap || snapCfg.magneticSnap,
        lockY,
      });
      if (renderer && res.guides.length > 0) {
        const projected: Array<{ x: number; y: number; kind: SnapGuide3D['kind']; label: string }> = [];
        for (const g of res.guides.slice(0, 3)) {
          const cp = renderer.projectWorldPoint({ scene, lens, canvasWidth, canvasHeight }, g.point);
          if (!cp) continue;
          const sp = canvasToScreen(cp.x, cp.y);
          const prefix = g.kind === 'pivot' ? t.reference3d.snapPivotBadge : g.kind === 'grid' ? t.reference3d.snapGridBadge : t.reference3d.snapFaceBadge;
          projected.push({
            x: sp.x,
            y: sp.y,
            kind: g.kind,
            label: g.targetName ? `${prefix} · ${g.targetName}` : prefix,
          });
        }
        setActiveSnapGuides(projected);
      } else if (activeSnapGuides.length > 0) {
        setActiveSnapGuides([]);
      }
      return res.position;
    };

    if (d.mode === 'obj_plane' && d.objId) {
      let nx: number;
      let nz: number;
      const curHit = renderer && d.startPlaneHit
        ? renderer.intersectPlaneAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y, d.startPos, [0, 1, 0])
        : null;
      if (curHit && d.startPlaneHit) {
        nx = round(d.startPos[0] + (curHit[0] - d.startPlaneHit[0]), 3);
        nz = round(d.startPos[2] + (curHit[2] - d.startPlaneHit[2]), 3);
      } else {
        // Grazing horizon fallback scaled in canvas space (zoom-independent)
        const worldPerCanvasPx = d.camBasis
          ? (2 * d.camBasis.dist * Math.tan((d.startFov * Math.PI) / 360)) / Math.max(1, canvasHeight)
          : 0.006;
        const [fx, fz] = computePlaneMoveXZ({
          startPos: d.startPos,
          dx: dcx,
          dy: dcy,
          cameraYawDeg: d.startYaw,
          cameraQuarter: d.startCamQuarter,
          sensitivity: worldPerCanvasPx,
        });
        nx = fx;
        nz = fz;
      }
      const snapped = applyMagnetic([nx, d.startPos[1], nz], true, e.shiftKey);
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj || obj.locked) return;
        obj.position[0] = snapped[0];
        obj.position[2] = snapped[2];
      }, { checkpoint: false });
      if (e.shiftKey) void snapToSurface(d.objId, false);
    } else if (d.mode === 'obj_move' && d.objId) {
      const curHit = renderer && d.startPlaneHit
        ? renderer.intersectPlaneAt({ scene, lens, canvasWidth, canvasHeight }, cPt.x, cPt.y, d.startPos, 'camera')
        : null;
      let cx = d.startPos[0];
      let cy = d.startPos[1];
      let cz = d.startPos[2];
      if (curHit && d.startPlaneHit) {
        cx = round(d.startPos[0] + (curHit[0] - d.startPlaneHit[0]), 3);
        if (!e.shiftKey) cy = round(d.startPos[1] + (curHit[1] - d.startPlaneHit[1]), 3);
        cz = round(d.startPos[2] + (curHit[2] - d.startPlaneHit[2]), 3);
      } else {
        const worldPerCanvasPx = d.camBasis
          ? (2 * d.camBasis.dist * Math.tan((d.startFov * Math.PI) / 360)) / Math.max(1, canvasHeight)
          : 0.006;
        cx = round(d.startPos[0] + dcx * worldPerCanvasPx, 3);
        if (!e.shiftKey) cy = round(d.startPos[1] - dcy * worldPerCanvasPx, 3);
      }
      const snapped = applyMagnetic([cx, cy, cz], e.shiftKey, e.shiftKey);
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj || obj.locked) return;
        obj.position[0] = snapped[0];
        if (!e.shiftKey) obj.position[1] = snapped[1];
        obj.position[2] = snapped[2];
      }, { checkpoint: false });
      if (e.shiftKey) void snapToSurface(d.objId, false);
    } else if (d.mode === 'obj_rotate_y' && d.objId) {
      const rawY = d.startRot[1] + dx * 0.7;
      const nextY = e.shiftKey ? snapAngleDeg(rawY, 15) : round(rawY, 1);
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (obj) obj.rotation[1] = nextY;
      }, { checkpoint: false });
    } else if (d.mode === 'obj_rotate' && d.objId) {
      const rawY = d.startRot[1] + dx * 0.65;
      const rawX = d.startRot[0] + dy * 0.5;
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj) return;
        obj.rotation[1] = e.shiftKey ? snapAngleDeg(rawY, 15) : round(rawY, 1);
        obj.rotation[0] = e.shiftKey ? snapAngleDeg(rawX, 15) : round(rawX, 1);
      }, { checkpoint: false });
    } else if (d.mode === 'obj_scale' && d.objId) {
      const factor = Math.max(0.15, Math.min(8, Math.pow(2, (dx - dy) / 180)));
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj) return;
        obj.scale = [
          round(d.startScale[0] * factor, 3),
          round(d.startScale[1] * factor, 3),
          round(d.startScale[2] * factor, 3),
        ];
      }, { checkpoint: false });
    } else if (d.mode === 'cam_pan') {
      // Zoom-accurate camera pan along camera Right & World/Camera Up (supports smooth Up/Down movement!)
      const dist = d.camBasis?.dist ?? 4;
      const worldPerCanvasPx = (2 * dist * Math.tan((d.startFov * Math.PI) / 360)) / Math.max(1, canvasHeight);
      const rx = d.camBasis?.right[0] ?? 1;
      const rz = d.camBasis?.right[2] ?? 0;
      scene3dStore.update((draft) => {
        draft.camera.x = round(d.startCamX - dcx * worldPerCanvasPx * rx, 3);
        draft.camera.z = round(d.startCamZ - dcx * worldPerCanvasPx * rz, 3);
        draft.camera.height = Math.max(-20, Math.min(40, round(d.startCamH + dcy * worldPerCanvasPx, 3)));
      }, { checkpoint: false });
    } else if (d.mode === 'cam_dolly') {
      const dist = d.camBasis?.dist ?? 4;
      const sensitivity = (2 * dist * Math.tan((d.startFov * Math.PI) / 360)) / Math.max(1, canvasHeight);
      const [cx, cz] = computeCameraDollyXZ({
        startCamX: d.startCamX,
        startCamZ: d.startCamZ,
        dy: dcy,
        cameraYawDeg: d.startYaw,
        cameraQuarter: d.startCamQuarter,
        sensitivity,
      });
      scene3dStore.update((draft) => {
        draft.camera.x = cx;
        draft.camera.z = cz;
      }, { checkpoint: false });
    } else if (d.mode === 'cam_zoom') {
      const nextFov = Math.max(15, Math.min(180, Math.round(d.startFov * Math.pow(2, dy / 220))));
      writeLens({ fov: nextFov });
    }
  };

  const onOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (activeSnapGuides.length > 0) setActiveSnapGuides([]);
    if (d.kind === 'orbit_right') {
      blockContextUntilRef.current = Date.now() + 180;
    }
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    // Sharpen back to full quality right after drag/stroke completes
    scheduleRender(false);
  };

  const show2DSheen = surfaceMat.enabled && surfaceMat.preview2D;
  if (!visible && !isObjectMode && !show2DSheen) return null;

  const manipBtn = (id: OverlayManipMode, title: string, icon: React.ReactNode) => (
    <button
      key={id}
      type="button"
      title={title}
      data-testid={`overlay-3d-mode-${id}`}
      onClick={() => {
        if (surfacePaintActive) scene3dStore.setSurfacePaintActive(false);
        setManipMode(id);
      }}
      className={`flex h-7 w-7 items-center justify-center rounded-md border transition ${
        !surfacePaintActive && manipMode === id
          ? 'border-indigo-400/70 bg-indigo-500/30 text-indigo-100'
          : 'border-transparent text-neutral-300 hover:bg-neutral-800 hover:text-white'
      }`}
    >
      {icon}
    </button>
  );

  const canUndoPaint = Boolean(selectedObj && loadedPaintMod?.surfacePaint3d.canUndo(selectedObj.id));

  return (
    <div
      className={`absolute inset-0 z-[5] overflow-hidden ${
        isInteractivePaint
          ? 'pointer-events-auto cursor-crosshair'
          : isObjectMode && visible
            ? 'pointer-events-auto cursor-grab active:cursor-grabbing'
            : 'pointer-events-none'
      }`}
      style={isInteractive ? { touchAction: 'none' } : undefined}
      data-testid="reference3d-overlay"
      onPointerDown={onOverlayPointerDown}
      onPointerMove={onOverlayPointerMove}
      onPointerUp={onOverlayPointerUp}
      onPointerCancel={onOverlayPointerUp}
      onContextMenu={(e) => {
        if (isInteractivePaint || isObjectMode) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {show2DSheen && (
        <div
          className="pointer-events-none absolute inset-0"
          data-testid="material-2d-sheen-overlay"
          style={{
            mixBlendMode: 'overlay',
            opacity: Math.max(0.18, Math.min(0.75, surfaceMat.metallic * 0.5 + surfaceMat.smoothness * 0.25)),
            background: `linear-gradient(${Math.round(surfaceMat.lightAngle + 125)}deg, rgba(12,10,8,0.42) ${Math.round(14 + surfaceMat.lightTilt * 22)}%, rgba(255,252,232,0.92) ${Math.round(46 + surfaceMat.lightTilt * 22)}%, rgba(250,204,21,0.28) ${Math.round(58 + surfaceMat.lightTilt * 22)}%, rgba(10,12,20,0.48) ${Math.round(84 + surfaceMat.lightTilt * 22)}%)`,
          }}
        />
      )}
      {showLiveOverlayCanvas && (
        <canvas
          ref={canvasRef}
          className="pointer-events-none absolute left-0 top-0 block origin-top-left"
          style={{ width: canvasWidth, height: canvasHeight, opacity: active3DLayerMode ? 0.92 : scene.overlay.opacity }}
        />
      )}

      {/* Screen-adaptive direct-drag joint handles + floating Joint Fine-Tune Drawer */}
      <OnCanvasJointOverlay
        active={visible && isObjectMode && jointPoseMode && !isInteractivePaint}
        scene={scene}
        lens={lens}
        selectedObj={selectedObj}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        canvasToScreen={canvasToScreen}
        viewportZoom={getViewportSnapshot?.().zoom ?? 1}
        viewportTick={viewportTick}
        onSceneMutated={(interactive) => scheduleRender(interactive)}
        onClose={() => setJointPoseMode(false)}
      />

      {/* Main-canvas floating 3D Surface Paint bar (works on ANY tool when 3D Paint is active, freely draggable!) */}
      {isInteractivePaint && (
        <div
          className="atelier-popover pointer-events-auto absolute left-1/2 z-[22] flex flex-wrap items-center gap-1.5 rounded-xl border-amber-400/50 px-2.5 py-1.5 text-[11px] shadow-2xl"
          style={barStyle}
          data-testid="reference3d-canvas-paint-bar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span
            data-testid="reference3d-bar-drag"
            title={t.dock.dragPanelHint}
            onPointerDown={startBarDrag}
            onPointerMove={moveBarDrag}
            onPointerUp={endBarDrag}
            onPointerCancel={endBarDrag}
            onDoubleClick={() => {
              setBarOffset({ x: 0, y: 0 });
              try { localStorage.removeItem('atelier_3d_hud_offset'); } catch { /* ignore */ }
            }}
            style={{ touchAction: 'none' }}
            className="flex h-6 w-4 cursor-grab items-center justify-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          <span className="flex items-center gap-1 font-medium text-amber-300">
            <Paintbrush className="h-3.5 w-3.5" />
            {t.materialBrush.paintingOn3DActive}
          </span>
          <div className="h-4 w-px bg-neutral-700/80" />
          <div className="flex items-center gap-1">
            {MATERIAL_BRUSH_PRESETS.map((p: MaterialBrushPreset) => {
              const active = surfaceMat.presetId === p.id && !paintEraser;
              const label = p.id === 'matte' ? t.materialBrush.presetMatte
                : p.id === 'gold_foil' ? t.materialBrush.presetGoldFoil
                  : p.id === 'glossy_silver' ? t.materialBrush.presetSilver
                    : p.id === 'lacquer' ? t.materialBrush.presetLacquer
                      : p.id === 'brushed_metal' ? t.materialBrush.presetBrushedMetal
                        : t.materialBrush.presetEmboss;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={label}
                  onClick={() => {
                    setPaintEraser(false);
                    materialBrushStore.applyPreset(p.id);
                  }}
                  className={`h-5 w-5 rounded-full border transition ${
                    active ? 'scale-110 border-amber-300 ring-2 ring-amber-400/40' : 'border-neutral-600 hover:border-neutral-300'
                  }`}
                  style={{ background: p.previewGradient }}
                />
              );
            })}
          </div>
          <div className="h-4 w-px bg-neutral-700/80" />
          <label className="flex items-center gap-1 text-[10px] text-neutral-300">
            <span>{paintRadius}px</span>
            <input
              type="range"
              min={6}
              max={64}
              value={paintRadius}
              onChange={(e) => setPaintRadius(Number(e.target.value))}
              className="w-16 accent-amber-400"
            />
          </label>
          <button
            type="button"
            onClick={() => setPaintEraser((v) => !v)}
            title={t.materialBrush.eraser3D}
            className={`flex h-6 w-6 items-center justify-center rounded border ${
              paintEraser ? 'border-rose-400/70 bg-rose-500/25 text-rose-200' : 'border-transparent text-neutral-300 hover:bg-neutral-800'
            }`}
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canUndoPaint}
            onClick={() => {
              if (selectedObj && loadedPaintMod?.surfacePaint3d.undo(selectedObj.id)) {
                setUndoTick((n) => n + 1);
                scheduleRender(false);
              }
            }}
            title={t.materialBrush.undo3DPaint}
            className="flex h-6 w-6 items-center justify-center rounded text-neutral-300 hover:bg-neutral-800 disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="overlay-3d-paint-done"
            onClick={() => scene3dStore.setSurfacePaintActive(false)}
            className="ml-0.5 flex h-6 items-center gap-1 rounded-md border border-emerald-400/50 bg-emerald-500/20 px-2 text-[11px] text-emerald-100 hover:bg-emerald-500/30"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{t.common.done}</span>
          </button>
        </div>
      )}

      {isObjectMode && !isInteractivePaint && (
        <div
          className="atelier-popover pointer-events-auto absolute left-1/2 z-[20] flex max-w-[calc(100%-16px)] flex-wrap items-center gap-1 rounded-xl px-2 py-1.5 text-[11px] shadow-2xl"
          style={barStyle}
          data-testid="reference3d-object-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span
            data-testid="reference3d-bar-drag"
            title={t.dock.dragPanelHint}
            onPointerDown={startBarDrag}
            onPointerMove={moveBarDrag}
            onPointerUp={endBarDrag}
            onPointerCancel={endBarDrag}
            onDoubleClick={() => {
              setBarOffset({ x: 0, y: 0 });
              try { localStorage.removeItem('atelier_3d_hud_offset'); } catch { /* ignore */ }
            }}
            style={{ touchAction: 'none' }}
            className="flex h-6 w-4 cursor-grab items-center justify-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          {!visible ? (
            <>
              <Box className="h-3.5 w-3.5 text-indigo-400" />
              <span className="text-neutral-300">{t.reference3d.objectModeHiddenHint}</span>
              <button
                type="button"
                data-testid="reference3d-enable-overlay-btn"
                onClick={() => scene3dStore.update((d) => { d.overlay.visible = true; })}
                className="flex items-center gap-1 rounded-md border border-indigo-500/50 bg-indigo-500/20 px-2 py-1 text-indigo-100 hover:bg-indigo-500/30"
              >
                <Eye className="h-3.5 w-3.5" />
                {t.reference3d.showOnCanvas}
              </button>
              {onOpen3DPanel && (
                <button
                  type="button"
                  onClick={onOpen3DPanel}
                  className="flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1 text-neutral-200 hover:bg-neutral-700"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {t.reference3d.title}
                </button>
              )}
            </>
          ) : (
            <>
              <div className="flex items-center gap-0.5 pr-1">
                <button
                  type="button"
                  onClick={() => cycleObject(-1)}
                  title={t.reference3d.prevObject}
                  className="flex h-6 w-6 items-center justify-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-white"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <select
                  value={selectedObj?.id ?? ''}
                  onChange={(e) => scene3dStore.setSelectedObjectId(e.target.value)}
                  className="h-6 max-w-[110px] rounded border border-neutral-700 bg-neutral-900 px-1.5 text-[11px] text-neutral-100 outline-none"
                >
                  {visibleObjects.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => cycleObject(1)}
                  title={t.reference3d.nextObject}
                  className="flex h-6 w-6 items-center justify-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-white"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="h-4 w-px bg-neutral-700/80" />

              {manipBtn('obj_plane', t.reference3d.manipMovePlane, <MoveHorizontal className="h-3.5 w-3.5" />)}
              {manipBtn('obj_move', t.reference3d.manipMoveObject, <Move className="h-3.5 w-3.5" />)}
              {manipBtn('obj_rotate_y', t.reference3d.manipRotateYaw, <Compass className="h-3.5 w-3.5" />)}
              {manipBtn('obj_rotate', t.reference3d.manipRotateObject, <RotateCw className="h-3.5 w-3.5" />)}
              {manipBtn('obj_scale', t.reference3d.manipScaleObject, <Maximize2 className="h-3.5 w-3.5" />)}

              <div className="h-4 w-px bg-neutral-700/80" />

              {manipBtn('cam_orbit', t.reference3d.manipOrbitCamera, <Camera className="h-3.5 w-3.5" />)}
              {manipBtn('cam_pan', t.reference3d.manipPanCamera, <Box className="h-3.5 w-3.5" />)}
              {manipBtn('cam_dolly', t.reference3d.manipDollyCamera, <ArrowUpDown className="h-3.5 w-3.5" />)}
              {manipBtn('cam_zoom', t.reference3d.manipZoomCamera, <ZoomIn className="h-3.5 w-3.5" />)}

              <div className="h-4 w-px bg-neutral-700/80" />

              {isArticulatedObject(selectedObj) && (
                <button
                  type="button"
                  data-testid="overlay-3d-joint-pose-toggle"
                  onClick={() => setJointPoseMode((v) => !v)}
                  title={t.reference3d.directJointPoseHint}
                  className={`flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] transition ${
                    jointPoseMode
                      ? 'border-indigo-400 bg-indigo-500 text-white shadow-sm'
                      : 'border-indigo-400/40 bg-indigo-500/15 hover:bg-indigo-500/25'
                  }`}
                >
                  <PersonStanding className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.reference3d.directJointPose}</span>
                </button>
              )}

              {hasWalls && (
                <>
                  <button
                    type="button"
                    data-testid="overlay-3d-auto-walls"
                    onClick={() => scene3dStore.update((d) => { d.autoHideWalls = !d.autoHideWalls; })}
                    title={t.reference3d.autoHideWallsHint}
                    className={`flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] transition ${
                      scene.autoHideWalls
                        ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200'
                        : 'border-transparent opacity-75 hover:bg-black/15 hover:opacity-100'
                    }`}
                  >
                    <BrickWall className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">{t.reference3d.autoHideWalls}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="overlay-3d-hide-walls"
                    onClick={() => scene3dStore.update((d) => { d.wallsHidden = !d.wallsHidden; })}
                    title={t.reference3d.hideWallsHint}
                    className={`flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] transition ${
                      scene.wallsHidden
                        ? 'border-amber-400/60 bg-amber-500/25 text-amber-200'
                        : 'border-transparent opacity-75 hover:bg-black/15 hover:opacity-100'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">{t.reference3d.hideWalls}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                data-testid="overlay-3d-paint-toggle"
                onClick={() => scene3dStore.setSurfacePaintActive(true)}
                title={t.materialBrush.paintOn3DHint}
                className="flex h-7 items-center gap-1 rounded-md border border-amber-400/50 bg-amber-500/20 px-2 text-[11px] text-amber-100 hover:bg-amber-500/30"
              >
                <Paintbrush className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.materialBrush.paintOn3DShort}</span>
              </button>
              <button
                type="button"
                data-testid="overlay-3d-magnetic-snap"
                onClick={() => scene3dStore.setMagneticSnap(!snapCfg.magneticSnap)}
                title={t.reference3d.magneticFaceSnapHint}
                className={`flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] transition ${
                  snapCfg.magneticSnap
                    ? 'border-cyan-400/60 bg-cyan-500/25 text-cyan-100'
                    : 'border-transparent text-neutral-400 hover:bg-neutral-800 hover:text-white'
                }`}
              >
                <Magnet className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.reference3d.magneticSnapShort}</span>
              </button>
              <button
                type="button"
                data-testid="overlay-3d-snap-surface"
                onClick={() => void snapToSurface()}
                title={t.reference3d.snapToFloor}
                className="flex h-7 items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-1.5 text-[10px] text-emerald-200 hover:bg-emerald-500/25"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.reference3d.snapShort}</span>
              </button>
              {selectedObj?.locked && (
                <span
                  data-testid="overlay-3d-locked-badge"
                  title={t.reference3d.lockObject}
                  className="flex h-7 items-center gap-1 rounded-md border border-amber-400/50 bg-amber-500/20 px-1.5 text-[10px] text-amber-200"
                >
                  <Lock className="h-3 w-3" />
                </span>
              )}
              <button
                type="button"
                data-testid="overlay-3d-floor-grid"
                onClick={() => setShowFloorGrid((v) => !v)}
                title={t.reference3d.floorGridToggle}
                className={`flex h-7 w-7 items-center justify-center rounded-md border transition ${
                  showFloorGrid
                    ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100'
                    : 'border-transparent text-neutral-400 hover:bg-neutral-800 hover:text-white'
                }`}
              >
                <Grid3x3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-testid="overlay-3d-hide-btn"
                onClick={() => {
                  scene3dStore.setSurfacePaintActive(false);
                  scene3dStore.update((d) => { d.overlay.visible = false; }, { checkpoint: false });
                }}
                title={`${t.reference3d.hide} 3D`}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-neutral-300 hover:bg-neutral-800 hover:text-white"
              >
                <EyeOff className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetSelectedTransform}
                title={t.reference3d.resetTransform}
                className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-300 hover:bg-neutral-800 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>

              {onOpen3DPanel && (
                <button
                  type="button"
                  onClick={onOpen3DPanel}
                  title={t.reference3d.title}
                  className="ml-0.5 flex h-7 items-center gap-1 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 text-[11px] text-neutral-200 hover:bg-neutral-700"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>3D</span>
                </button>
              )}
              {onSwitchToBrush && (
                <button
                  type="button"
                  onClick={onSwitchToBrush}
                  title={t.tools.brush}
                  className="flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/20 px-2 text-[11px] text-indigo-100 hover:bg-indigo-500/30"
                >
                  <Paintbrush className="h-3 w-3" />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {activeSnapGuides.map((g, idx) => (
        <div
          key={idx}
          className="pointer-events-none fixed z-[25] -translate-x-1/2 -translate-y-1/2"
          style={{ left: g.x, top: g.y }}
          data-testid="reference3d-snap-guide"
        >
          <div
            className={`h-4 w-4 rounded-full border-2 shadow-lg ${
              g.kind === 'pivot'
                ? 'border-amber-300 bg-amber-400/35'
                : g.kind === 'grid'
                ? 'border-indigo-300 bg-indigo-400/30'
                : 'border-cyan-300 bg-cyan-400/35'
            }`}
          />
          <div className="mt-1 whitespace-nowrap rounded bg-neutral-950/90 px-1.5 py-0.5 text-[10px] font-medium text-cyan-100 shadow">
            {g.label}
          </div>
        </div>
      ))}
    </div>
  );
}
