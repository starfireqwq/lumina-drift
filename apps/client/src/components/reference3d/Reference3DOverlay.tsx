/**
 * 3D 參考 on the canvas: the scene seen through the perspective ruler's camera, laid over the
 * drawing as a see-through guide (never painted into a layer; 轉成圖層 does that on request).
 * Renders only when the scene, the camera or the canvas size change; panning and zooming just move it.
 * When the user switches to `object_select` mode on the left toolbar, this overlay becomes interactive
 * with a floating top manipulator bar (move/rotate/scale object, move/orbit/zoom camera, snap to floor).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ToolType } from '@atelier/shared';
import {
  ArrowDownToLine,
  ArrowUpDown,
  Box,
  Camera,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  Grid3x3,
  Maximize2,
  Move,
  MoveHorizontal,
  Paintbrush,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  ZoomIn,
} from 'lucide-react';
import type { ViewportState } from '../../engine/Viewport';
import type { AnimationEngine } from '../../engine/AnimationEngine';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { evaluateScene3DAtFrame } from '../../engine/reference3d/scene3dKeyframes';
import { computeCameraDollyXZ, computePlaneMoveXZ, snapAngleDeg } from '../../engine/reference3d/scene3dSnap';
import { useI18n } from '../../context/I18nContext';
import { effectiveLens, useRulerState, useScene3D, useSelected3DObjectId, writeLens } from './scene3dHooks';
import { onPictureAsyncChange, renderScenePicture, snapSceneObjectToSurface } from './pictureHost';
import { onSurfacePaintChange } from '../../engine/reference3d/surfacePaintBus';
import { useSurfaceMaterial } from '../../engine/materialBrush';

interface Props {
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  subscribeViewport?: (cb: () => void) => () => void;
  getViewportSnapshot?: () => ViewportState;
  currentTool?: ToolType;
  onOpen3DPanel?: () => void;
  onSwitchToBrush?: () => void;
  /** Optional evaluated scene override (e.g. during 3D keyframe playback) */
  sceneOverride?: import('../../engine/reference3d/scene3d').Scene3D | null;
  animationEngine?: AnimationEngine;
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

/** Longest side of the on-screen guide (the layer version renders at full size) */
const OVERLAY_MAX_SIDE = 1800;

export function Reference3DOverlay({
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  subscribeViewport,
  currentTool,
  onOpen3DPanel,
  onSwitchToBrush,
  sceneOverride,
  animationEngine,
}: Props) {
  const { t } = useI18n();
  const storeScene = useScene3D();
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
  const ruler = useRulerState();
  const holderRef = useRef<HTMLDivElement>(null);
  const toScreenRef = useRef(canvasToScreen);
  toScreenRef.current = canvasToScreen;
  const [asyncTick, setAsyncTick] = useState(0);
  const [manipMode, setManipMode] = useState<OverlayManipMode>('obj_plane');
  const [showFloorGrid, setShowFloorGrid] = useState(true);
  const snapBusyRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    mode: OverlayManipMode;
    objId: string | null;
    startPos: [number, number, number];
    startRot: [number, number, number];
    startScale: [number, number, number];
    startCamX: number;
    startCamZ: number;
    startCamH: number;
    startCamQuarter: number;
    startYaw: number;
    startPitch: number;
    startFov: number;
  } | null>(null);

  const isObjectMode = currentTool === 'object_select';
  const visible = scene.overlay.visible && scene.objects.some((o) => o.visible);
  const lens = effectiveLens(scene, ruler);
  const lensKey = JSON.stringify(lens);
  const sceneKey = JSON.stringify(scene);

  const visibleObjects = useMemo(() => scene.objects.filter((o) => o.visible), [scene.objects]);
  const selectedObj = useMemo(
    () => visibleObjects.find((o) => o.id === selectedId) ?? visibleObjects[0] ?? null,
    [visibleObjects, selectedId],
  );

  useEffect(() => {
    const u1 = onPictureAsyncChange(() => setAsyncTick((n) => n + 1));
    const u2 = onSurfacePaintChange(() => setAsyncTick((n) => n + 1));
    return () => { u1(); u2(); };
  }, []);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const delay = dragRef.current ? 16 : 45;
    const timer = setTimeout(() => {
      const fit = Math.min(1, OVERLAY_MAX_SIDE / Math.max(canvasWidth, canvasHeight));
      void renderScenePicture({
        scene,
        lens,
        canvasWidth,
        canvasHeight,
        outWidth: Math.round(canvasWidth * fit),
        outHeight: Math.round(canvasHeight * fit),
        style: scene.overlay.style,
        showFloorGrid: isObjectMode && showFloorGrid,
      }).then((picture) => {
        const holder = holderRef.current;
        if (!alive || !holder) return;
        picture.style.width = '100%';
        picture.style.height = '100%';
        picture.style.display = 'block';
        holder.replaceChildren(picture);
      }).catch((error) => console.warn('[3d] overlay render failed:', error));
    }, delay);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, sceneKey, lensKey, canvasWidth, canvasHeight, asyncTick, isObjectMode, showFloorGrid]);

  // Follow pan / zoom / rotate / mirror with a CSS matrix from three canvas corners
  useEffect(() => {
    if (!visible) return;
    const place = () => {
      const el = holderRef.current;
      if (!el) return;
      const canvasToScreen = toScreenRef.current;
      const o = canvasToScreen(0, 0);
      const x = canvasToScreen(canvasWidth, 0);
      const y = canvasToScreen(0, canvasHeight);
      const a = (x.x - o.x) / canvasWidth;
      const b = (x.y - o.y) / canvasWidth;
      const c = (y.x - o.x) / canvasHeight;
      const d = (y.y - o.y) / canvasHeight;
      el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${o.x}, ${o.y})`;
    };
    place();
    const unsubscribe = subscribeViewport?.(place);
    window.addEventListener('resize', place);
    return () => {
      unsubscribe?.();
      window.removeEventListener('resize', place);
    };
  }, [visible, subscribeViewport, canvasWidth, canvasHeight]);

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
    if (!isObjectMode || !visible || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    scene3dStore.checkpoint();
    const obj = selectedObj;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      mode: manipMode,
      objId: obj?.id ?? null,
      startPos: obj ? [...obj.position] : [0, 0, -4],
      startRot: obj ? [...obj.rotation] : [0, 0, 0],
      startScale: obj ? [...obj.scale] : [1, 1, 1],
      startCamX: storeScene.camera.x,
      startCamZ: storeScene.camera.z,
      startCamH: storeScene.camera.height,
      startCamQuarter: storeScene.camera.quarter,
      startYaw: lens.yaw,
      startPitch: lens.pitch,
      startFov: lens.fov,
    };
  };

  const onOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (d.mode === 'obj_plane' && d.objId) {
      const [nx, nz] = computePlaneMoveXZ({
        startPos: d.startPos,
        dx,
        dy,
        cameraYawDeg: d.startYaw,
        cameraQuarter: d.startCamQuarter,
      });
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj) return;
        obj.position[0] = nx;
        obj.position[2] = nz;
      }, { checkpoint: false });
      if (e.shiftKey) void snapToSurface(d.objId, false);
    } else if (d.mode === 'obj_move' && d.objId) {
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj) return;
        obj.position[0] = Math.round((d.startPos[0] + dx * 0.015) * 1000) / 1000;
        if (!e.shiftKey) {
          obj.position[1] = Math.round((d.startPos[1] - dy * 0.015) * 1000) / 1000;
        }
      }, { checkpoint: false });
      if (e.shiftKey) void snapToSurface(d.objId, false);
    } else if (d.mode === 'obj_rotate_y' && d.objId) {
      const rawY = d.startRot[1] + dx * 0.7;
      const nextY = e.shiftKey ? snapAngleDeg(rawY, 15) : Math.round(rawY * 10) / 10;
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
        obj.rotation[1] = e.shiftKey ? snapAngleDeg(rawY, 15) : Math.round(rawY * 10) / 10;
        obj.rotation[0] = e.shiftKey ? snapAngleDeg(rawX, 15) : Math.round(rawX * 10) / 10;
      }, { checkpoint: false });
    } else if (d.mode === 'obj_scale' && d.objId) {
      const factor = Math.max(0.15, Math.min(8, Math.pow(2, (dx - dy) / 180)));
      scene3dStore.update((draft) => {
        const obj = draft.objects.find((o) => o.id === d.objId);
        if (!obj) return;
        obj.scale = [
          Math.round(d.startScale[0] * factor * 1000) / 1000,
          Math.round(d.startScale[1] * factor * 1000) / 1000,
          Math.round(d.startScale[2] * factor * 1000) / 1000,
        ];
      }, { checkpoint: false });
    } else if (d.mode === 'cam_orbit') {
      const nextYaw = Math.max(-89, Math.min(89, d.startYaw + dx * 0.25));
      const nextPitch = Math.max(-65, Math.min(65, d.startPitch - dy * 0.25));
      writeLens({ yaw: Math.round(nextYaw * 10) / 10, pitch: Math.round(nextPitch * 10) / 10 });
    } else if (d.mode === 'cam_pan') {
      scene3dStore.update((draft) => {
        draft.camera.x = Math.round((d.startCamX - dx * 0.015) * 1000) / 1000;
        draft.camera.height = Math.max(0.1, Math.min(20, Math.round((d.startCamH + dy * 0.015) * 1000) / 1000));
      }, { checkpoint: false });
    } else if (d.mode === 'cam_dolly') {
      const [cx, cz] = computeCameraDollyXZ({
        startCamX: d.startCamX,
        startCamZ: d.startCamZ,
        dy,
        cameraYawDeg: d.startYaw,
        cameraQuarter: d.startCamQuarter,
      });
      scene3dStore.update((draft) => {
        draft.camera.x = cx;
        draft.camera.z = cz;
      }, { checkpoint: false });
    } else if (d.mode === 'cam_zoom') {
      const nextFov = Math.max(15, Math.min(120, Math.round(d.startFov * Math.pow(2, dy / 220))));
      writeLens({ fov: nextFov });
    }
  };

  const onOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  const show2DSheen = surfaceMat.enabled && surfaceMat.preview2D;
  if (!visible && !isObjectMode && !show2DSheen) return null;

  const manipBtn = (id: OverlayManipMode, title: string, icon: React.ReactNode) => (
    <button
      key={id}
      type="button"
      title={title}
      data-testid={`overlay-3d-mode-${id}`}
      onClick={() => setManipMode(id)}
      className={`flex h-7 w-7 items-center justify-center rounded-md border transition ${
        manipMode === id
          ? 'border-indigo-400/70 bg-indigo-500/30 text-indigo-100'
          : 'border-transparent text-neutral-300 hover:bg-neutral-800 hover:text-white'
      }`}
    >
      {icon}
    </button>
  );

  return (
    <div
      className={`absolute inset-0 z-[5] overflow-hidden ${isObjectMode && visible ? 'pointer-events-auto cursor-grab active:cursor-grabbing' : 'pointer-events-none'}`}
      data-testid="reference3d-overlay"
      onPointerDown={onOverlayPointerDown}
      onPointerMove={onOverlayPointerMove}
      onPointerUp={onOverlayPointerUp}
      onPointerCancel={onOverlayPointerUp}
    >
      {show2DSheen && (
        <div
          className="pointer-events-none absolute inset-0"
          data-testid="material-2d-sheen-overlay"
          style={{
            mixBlendMode: 'overlay',
            opacity: Math.max(0.12, Math.min(0.65, surfaceMat.metallic * 0.45 + surfaceMat.smoothness * 0.2)),
            background: `linear-gradient(${Math.round(scene.light.azimuth + 125)}deg, rgba(255,255,255,0) 22%, rgba(255,248,220,0.85) 48%, rgba(255,255,255,0.12) 56%, rgba(15,23,42,0.35) 82%)`,
          }}
        />
      )}
      {visible && (
        <div
          ref={holderRef}
          className="pointer-events-none absolute left-0 top-0 origin-top-left"
          style={{ width: canvasWidth, height: canvasHeight, opacity: scene.overlay.opacity }}
        />
      )}

      {isObjectMode && (
        <div
          className="pointer-events-auto absolute left-1/2 top-3 z-[20] flex -translate-x-1/2 flex-wrap items-center gap-1 rounded-xl border border-neutral-700/90 bg-neutral-950/90 px-2.5 py-1.5 text-[11px] text-neutral-200 shadow-2xl backdrop-blur-md"
          data-testid="reference3d-object-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
        >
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
    </div>
  );
}
