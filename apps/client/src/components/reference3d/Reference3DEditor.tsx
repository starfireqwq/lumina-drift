/**
 * 3D 參考 panel body (loaded on demand with the 3D engine): a small 3D view to pose box mannequins,
 * place block props and imported models, and turn the camera that the perspective ruler shares.
 */
import { pickable } from '../../utils/webApp';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, Box, Camera, Copy, Download, Eraser, Eye, EyeOff, Layers, Lock, Magnet, ImagePlus, LassoSelect, LayoutGrid, ScanSearch, Maximize2, Minimize2, Move3d, Paintbrush, PersonStanding, Redo2, Rotate3d, RotateCw, Scaling, Trash2, Undo2, Unlock, Upload, WandSparkles } from 'lucide-react';
import { normalizeNormalTexture, normalXY } from '../../engine/reference3d/normalTexture';
import { heightToNormalEffect, CAMERA_FOV_MIN, CAMERA_PITCH_LIMIT, cameraFovMax, lensScale, type LensProjection } from '@atelier/shared';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  CurvedLensPass, Scene3DGraph, THREE, cubeSizeFor, describeSurfaceHit, orientCamera, parseModelBytes, placementFromModel, setStraightFrustum,
  type SurfaceHitInfo,
} from '../../engine/reference3d/scene3dThree';
import {
  HAND_JOINTS, HAND_POSE_IDS, MANNEQUIN_JOINTS, applyMannequinPosePreset, isVehicleProp, POSE_IDS, PROP_KINDS, applyHandPresetToFingerPose, createMannequin, createProp, isClay, loadModelPlacement, mirrorFingerPose, mirrorPose,
  newObjectId, resetHandFingerPose, saveModelPlacement, type AmbientPresetId, type HandSide, type MannequinFingerJoint, type MannequinJoint, type ModelFormat, type Obj3D, type OverlayStyle, type PropKind, type ShadingStyle, type Vec3,
} from '../../engine/reference3d/scene3d';
import { clampJointRotation } from '../../engine/reference3d/jointConstraints';
import { dollyBy, frameBall, orbitBy, panBy, type CameraState } from '../../engine/reference3d/touchCamera';
import { fingerRestCurlsOf, hasOwnColours, jointAtHit } from '../../engine/reference3d/figures';
import { MODEL_MAX_BYTES, hasModel, putModel, scene3dStore } from '../../engine/reference3d/scene3dStore';
import { useI18n } from '../../context/I18nContext';
import { CameraShareChoice, LensControls } from '../LensControls';
import { isCameraRuler } from '../../engine/RulerManager';
import { applyLensPreset, lensLocked, pushLensToRuler, useMagneticSnapSettings, useRulerState, useScene3D, useSelected3DObjectId, useSurfacePaintActive, writeLens } from './scene3dHooks';
import { findNearestObjectPivot, shiftPivotKeepInPlace } from '../../engine/reference3d/scene3dSnap';
import { renderScenePicture, snapSceneObjectToSurface } from './pictureHost';
import { LightSphereControl } from './LightSphereControl';
import { MaterialBrushControls } from './MaterialBrushControls';
import { PaintTextureControls } from './PaintTextureControls';
import type { ChannelView } from '../../engine/reference3d/channelView3d';
import { metresPerTexture, textureFiles, type PaintPixels } from '../../engine/reference3d/surfaceExport';
import { Scene3DLibrarySection, Slider, VehicleControls, PropParamControls } from './Scene3DLibrarySection';
import { materialBrushStore, useSurfaceMaterial } from '../../engine/materialBrush';
import { useCanvasHistory } from '../../engine/reference3d/canvasHistory';
import { room3d } from '../../engine/reference3d/room3d';
import { ALL_PARTS, onSurfacePaintChange, surfacePaint3d, whenCoarse, type SurfaceLook } from '../../engine/reference3d/surfacePaint3d';
import { findPaintTarget } from '../../engine/reference3d/surfacePaintBus';
import { PicturePlacer } from './PicturePlacer';
import { SurfaceMapView } from './SurfaceMapView';
import { lassoPicture, readPicture, type Point } from './surfaceTools';

const DEG = Math.PI / 180;
type GizmoMode = 'translate' | 'rotate' | 'scale';
type ViewMode = 'free' | 'camera';

interface Props {
  /** 轉成圖層: receives the full-size picture */
  onRasterize: (picture: HTMLCanvasElement, name: string) => Promise<void> | void;
  onCreate3DLayer?: () => Promise<void> | void;
  onSplit3DLayers?: () => Promise<void> | void;
  active3DLayerName?: string | null;
  canvasWidth: number;
  canvasHeight: number;
  onOpenMaterials?: () => void;
  brushColor?: string;
  onPickBrushColor?: (hex: string) => void;
  readActiveLayer?: () => HTMLCanvasElement | null;
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const toVec = (v: THREE.Vector3): Vec3 => [round(v.x), round(v.y), round(v.z)];
const toDeg = (e: THREE.Euler): Vec3 => [round(e.x / DEG, 1), round(e.y / DEG, 1), round(e.z / DEG, 1)];

/** The roughness of the material in hand, next to the wand so the tapped part can be tuned at once */
function WandRoughness({ label }: { label: string }) {
  const { smoothness } = useSurfaceMaterial();
  return (
    <label className="flex min-w-[9rem] flex-1 items-center gap-2">
      <span className="shrink-0 whitespace-nowrap">{label}</span>
      <input type="range" data-testid="r3d-wand-roughness" min={0} max={1} step={0.02} value={1 - smoothness} onChange={(e) => materialBrushStore.update({ enabled: true, presetId: 'custom', smoothness: 1 - Number(e.target.value) })} className="min-w-0 flex-1 accent-amber-400" />
      <span className="w-8 shrink-0 text-right text-neutral-400">{Math.round((1 - smoothness) * 100)}%</span>
    </label>
  );
}

/** What the wand's part follows: everything about the material except where the light is */
const materialKey = () => {
  const { lightAngle: _angle, lightTilt: _tilt, ...rest } = materialBrushStore.get();
  return JSON.stringify(rest);
};

export default function Reference3DEditor({
  onRasterize,
  onCreate3DLayer,
  onSplit3DLayers,
  active3DLayerName,
  canvasWidth,
  canvasHeight,
  onOpenMaterials,
  brushColor = '#f5c542',
  onPickBrushColor,
  readActiveLayer,
}: Props) {
  const { t } = useI18n();
  const r3 = t.reference3d;
  const scene = useScene3D();
  const sharedSelectedId = useSelected3DObjectId();
  const ruler = useRulerState();
  const { lens } = scene.camera;
  const locked = lensLocked(scene, ruler);
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [viewportPct, setViewportPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('atelier_3d_viewport_pct'));
      if (Number.isFinite(saved) && saved >= 22 && saved <= 85) return saved;
    } catch { /* ignore */ }
    // Fingers need a bigger picture to aim at
    return window.matchMedia('(pointer: coarse)').matches ? 58 : 44;
  });
  const viewportDragRef = useRef<{ pointerId: number; startY: number; startPct: number; rootH: number } | null>(null);
  const startViewportResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rootH = Math.max(260, rootRef.current?.getBoundingClientRect().height ?? 600);
    e.currentTarget.setPointerCapture(e.pointerId);
    viewportDragRef.current = { pointerId: e.pointerId, startY: e.clientY, startPct: viewportPct, rootH };
  };
  const moveViewportResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = viewportDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const next = Math.max(22, Math.min(84, Math.round(d.startPct + ((e.clientY - d.startY) / d.rootH) * 100)));
    setViewportPct(next);
  };
  const endViewportResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = viewportDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    viewportDragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    try { localStorage.setItem('atelier_3d_viewport_pct', String(viewportPct)); } catch { /* ignore */ }
  };
  const [selectedId, setSelectedIdRaw] = useState<string | null>(sharedSelectedId ?? scene.objects[0]?.id ?? null);
  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIdRaw(id);
    scene3dStore.setSelectedObjectId(id);
  }, []);
  useEffect(() => {
    if (sharedSelectedId && sharedSelectedId !== selectedId && scene.objects.some((o) => o.id === sharedSelectedId)) {
      setSelectedIdRaw(sharedSelectedId);
    }
  }, [sharedSelectedId, selectedId, scene.objects]);
  const [joint, setJoint] = useState<MannequinJoint | null>(null);
  const [expandedHand, setExpandedHand] = useState<HandSide | null>(null);
  const [fingerJoint, setFingerJoint] = useState<MannequinFingerJoint | null>(null);
  const [modelBone, setModelBone] = useState<string | null>(null);
  const [modelBoneNames, setModelBoneNames] = useState<string[]>([]);
  const [poseMode, setPoseMode] = useState(false);
  const paint3DActive = useSurfacePaintActive();
  const snapCfg = useMagneticSnapSettings();
  const [keepPivotInPlace, setKeepPivotInPlace] = useState(true);
  const setPaint3DActive = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(scene3dStore.getSurfacePaintActive()) : next;
    scene3dStore.setSurfacePaintActive(resolved);
    if (resolved && !scene3dStore.get().overlay.visible) {
      scene3dStore.update((d) => { d.overlay.visible = true; });
    }
  }, []);
  const [paint3DEraser, setPaint3DEraser] = useState(false);
  const [paint3DRadius, setPaint3DRadius] = useState(26);
  const [paintTick, setPaintTick] = useState(0);
  const history = useCanvasHistory();
  const [lasso, setLasso] = useState(false);
  const [wand, setWand] = useState(false);
  const [wandRange, setWandRange] = useState(0.1);
  const [wandJoined, setWandJoined] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [picture, setPicture] = useState<HTMLCanvasElement | null>(null);
  const [wide, setWide] = useState(false);
  const pictureFileRef = useRef<HTMLInputElement>(null);
  const normalFileRef = useRef<HTMLInputElement>(null);
  const lassoRef = useRef<SVGPolylineElement>(null);
  const brushRingRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 520));
    observer.observe(rootRef.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (!paint3DActive) { setLasso(false); setWand(false); setMapOpen(false); setPicture(null); } }, [paint3DActive]);
  const [gizmo, setGizmo] = useState<GizmoMode>('translate');
  const [view, setView] = useState<ViewMode>('camera');
  const [busy, setBusy] = useState(false);
  const [channelView, setChannelView] = useState<ChannelView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [coarse] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  const missingModels = useMissingModels(scene);
  const [frame, setFrame] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const envFileRef = useRef<HTMLInputElement>(null);
  const selected = scene.objects.find((o) => o.id === selectedId) ?? null;

  const paintLook = (): SurfaceLook => {
    const material = materialBrushStore.get();
    return { color: brushColor, opacity: 1, eraser: paint3DEraser, parts: material.parts3D, material };
  };
  const lookRef = useRef(paintLook);
  lookRef.current = paintLook;

  /** The part the wand dressed last: it follows the material sliders until something else changes the paint */
  const dressed = useRef<{ objId: string; area: Uint8Array; revision: number } | null>(null);
  const dressWand = (objId: string, at?: { u: number; v: number }) => {
    const target = findPaintTarget(objId);
    if (!target) return;
    const area = at ? surfacePaint3d.sameColour(target, at, wandRange, wandJoined) : dressed.current?.area;
    if (!area) return;
    surfacePaint3d.dress(target, area, { ...paintLook(), eraser: false });
    dressed.current = { objId, area, revision: surfacePaint3d.revision(objId) };
    setPaintTick((n) => n + 1);
  };
  const dressRef = useRef(dressWand);
  dressRef.current = dressWand;
  useEffect(() => {
    dressed.current = null;
    if (!wand) return;
    let timer = 0, was = materialKey();
    const off = materialBrushStore.subscribe(() => {
      if (materialKey() === was) return;
      was = materialKey();
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const last = dressed.current;
        if (last && surfacePaint3d.revision(last.objId) === last.revision) dressRef.current(last.objId);
        else dressed.current = null;
      }, 220);
    });
    return () => { clearTimeout(timer); off(); };
  }, [wand]);

  // Live values the three.js callbacks read without re-creating the view
  const live = useRef({ scene, lens, view, selectedId, joint, modelBone, poseMode, gizmo, canvasWidth, canvasHeight, paint3DActive, paint3DEraser, paint3DRadius, brushColor, lasso, wand, channelView: paint3DActive ? channelView : null });
  live.current = { scene, lens, view, selectedId, joint, modelBone, poseMode, gizmo, canvasWidth, canvasHeight, paint3DActive, paint3DEraser, paint3DRadius, brushColor, lasso, wand, channelView: paint3DActive ? channelView : null };
  const api = useRef<{ redraw: () => void; attach: () => void; resize: () => void; focusOn: (target: Vec3, dist?: number) => void; frameSelected: () => void; project: (objId: string, image: ImageData, ownColours: boolean, throughCanvas?: boolean) => void; getBoneNames: (id: string) => string[] } | null>(null);

  useEffect(() => { api.current?.redraw(); }, [channelView, paint3DActive]);

  // ---------------------------------------------------------------- the 3D view
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ownerWin = host.ownerDocument.defaultView ?? window;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(2, ownerWin.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.2;
    renderer.setClearColor(0x22262e, 1);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.dataset.testid = 'reference3d-view';
    host.appendChild(renderer.domElement);

    let frameId = 0;
    const redraw = () => {
      if (!frameId) frameId = requestAnimationFrame(draw);
    };
    const graph = new Scene3DGraph(redraw);
    graph.attachRenderer(renderer);
    const grid = new THREE.GridHelper(40, 40, 0x5b6474, 0x3a414d);
    grid.userData.helper = true;
    graph.scene.add(grid);
    graph.scene.background = new THREE.Color(0x22262e);

    const freeCam = new THREE.PerspectiveCamera(45, 1, 0.05, 2000);
    freeCam.position.set(4.5, 3.2, 3.5);
    const viewCam = new THREE.PerspectiveCamera();
    const orbit = new OrbitControls(freeCam, renderer.domElement);
    orbit.target.set(0, 1, -4);
    orbit.enableDamping = false;
    orbit.update();
    let draggingViewport = false;
    orbit.addEventListener('start', () => { draggingViewport = true; });
    orbit.addEventListener('end', () => { draggingViewport = false; redraw(); });
    orbit.addEventListener('change', redraw);

    // Where the ruler camera stands, drawn as a small frustum in the free view
    const markerCam = new THREE.PerspectiveCamera();
    const marker = new THREE.CameraHelper(markerCam);
    marker.userData.helper = true;
    graph.scene.add(marker);

    const transform = new TransformControls(freeCam, renderer.domElement);
    const setGizmoSize = (touch: boolean) => transform.setSize(touch ? 1.25 : 0.8);
    setGizmoSize(ownerWin.matchMedia('(pointer: coarse)').matches);
    const gizmoRoot = transform.getHelper();
    graph.scene.add(gizmoRoot);
    let dragCheckpoint = false;
    transform.addEventListener('dragging-changed', (e) => {
      const dragging = Boolean((e as unknown as { value: boolean }).value);
      draggingViewport = dragging;
      orbit.enabled = !dragging && live.current.view === 'free';
      if (dragging && !dragCheckpoint) {
        scene3dStore.checkpoint();
        dragCheckpoint = true;
      }
      if (!dragging) {
        dragCheckpoint = false;
        redraw();
      }
    });
    transform.addEventListener('change', redraw);
    transform.addEventListener('objectChange', () => {
      const target = transform.object;
      const { selectedId: id, joint: j } = live.current;
      if (!target || !id) return;
      scene3dStore.update((d) => {
        const o = d.objects.find((x) => x.id === id);
        if (!o) return;
        const { modelBone: mb } = live.current;
        if (j && o.kind === 'mannequin') {
          o.pose = { ...(o.pose ?? {}), [j]: toDeg(target.rotation) };
        } else if (mb && o.kind === 'model') {
          const delta = graph.getModelBoneDeltaDeg(o.id, mb);
          if (delta) o.bonePose = { ...(o.bonePose ?? {}), [mb]: delta };
        } else {
          o.position = toVec(target.position);
          o.rotation = toDeg(target.rotation);
          o.scale = toVec(target.scale);
          if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, { position: o.position, rotation: o.rotation, scale: o.scale });
        }
      }, { checkpoint: false });
    });

    let curved: CurvedLensPass | null = null;
    let curvedSize = 0;
    let size = { w: 1, h: 1 };

    const cameraRegion = () => {
      const { canvasWidth: W, canvasHeight: H } = live.current;
      const s = Math.min(size.w / W, size.h / H) * 0.94;
      const offX = (size.w - W * s) / 2;
      const offY = (size.h - H * s) / 2;
      return { s, offX, offY, region: { x0: -offX / s, y0: -offY / s, x1: (size.w - offX) / s, y1: (size.h - offY) / s } };
    };

    const backdrop = new THREE.Color();
    // The handles are part of the scene: neither surrounding reflections nor glass see them
    const prepareGlass = (eye: THREE.Vector3) => {
      const tools = [gizmoRoot, marker].filter((x) => x.visible);
      for (const x of tools) x.visible = false;
      const phone = window.matchMedia?.('(pointer: coarse)').matches;
      graph.prepareSurroundings(renderer, eye, { size: phone ? 128 : 256, phone, interactive: draggingViewport });
      graph.prepareGlass(renderer, eye, { size: phone ? 512 : 1024, phone, backdrop: renderer.getClearColor(backdrop) });
      for (const x of tools) x.visible = true;
    };

    function draw() {
      frameId = 0;
      const { scene: s, lens: l, view: v } = live.current;
      graph.channelView = live.current.channelView;
      graph.sync(s);
      // A frame can come before the effect that follows the scene: never draw a gizmo on a replaced object
      let held: THREE.Object3D | null | undefined = transform.object;
      while (held && held !== graph.scene) held = held.parent;
      if (transform.object && !held) attach();
      graph.setStyle('shaded');
      graph.shadowCatcher.visible = s.light.shadows;
      graph.fitShadows(s.camera.x, s.camera.z);
      orientCamera(viewCam, l, s.camera);
      orientCamera(markerCam, l, s.camera);
      setStraightFrustum(markerCam, { ...l, fov: Math.min(l.fov, 150) }, { x0: 0, y0: 0, x1: live.current.canvasWidth, y1: live.current.canvasHeight }, 0.05, 1.2);
      marker.update();
      const isCurved = (l.projection ?? 'rectilinear') !== 'rectilinear';
      if (v === 'free') {
        marker.visible = !live.current.paint3DActive;
        grid.visible = true;
        prepareGlass(freeCam.position);
        renderer.render(graph.scene, freeCam);
        return;
      }
      marker.visible = false;
      grid.visible = true;
      const { region } = cameraRegion();
      prepareGlass(viewCam.position);
      if (isCurved) {
        gizmoRoot.visible = false;
        const want = cubeSizeFor(l, size.w * renderer.getPixelRatio(), Math.min(2048, renderer.capabilities.maxCubemapSize));
        if (!curved || curvedSize !== want) {
          curved?.dispose();
          curved = new CurvedLensPass(want);
          curvedSize = want;
        }
        const bg = graph.scene.background;
        graph.scene.background = null;
        renderer.setClearColor(0x22262e, 1);
        curved.render(renderer, graph.scene, viewCam, l, region);
        graph.scene.background = bg;
        gizmoRoot.visible = true;
      } else {
        setStraightFrustum(viewCam, l, region);
        renderer.render(graph.scene, viewCam);
      }
    }

    const resize = () => {
      const rect = host.getBoundingClientRect();
      size = { w: Math.max(1, Math.round(rect.width)), h: Math.max(1, Math.round(rect.height)) };
      renderer.setSize(size.w, size.h, false);
      renderer.domElement.style.width = `${size.w}px`;
      renderer.domElement.style.height = `${size.h}px`;
      freeCam.aspect = size.w / size.h;
      freeCam.updateProjectionMatrix();
      const { s, offX, offY } = cameraRegion();
      setFrame({ x: offX, y: offY, w: live.current.canvasWidth * s, h: live.current.canvasHeight * s });
      redraw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const attach = () => {
      const { selectedId: id, joint: j, modelBone: mb, gizmo: g, view: v, scene: s, lens: l, paint3DActive: painting } = live.current;
      transform.camera = v === 'free' ? freeCam : viewCam;
      orbit.enabled = v === 'free';
      orbit.mouseButtons = painting
        ? { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
        : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      orbit.touches = painting
        ? { ONE: null as unknown as THREE.TOUCH, TWO: THREE.TOUCH.DOLLY_ROTATE }
        : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
      const curvedView = v === 'camera' && (l.projection ?? 'rectilinear') !== 'rectilinear';
      // Build the scene first, so the gizmo holds the object that will be drawn (not one just replaced)
      graph.sync(s);
      const o = s.objects.find((x) => x.id === id);
      if (o && o.kind === 'model') {
        const names = graph.getModelBoneNames(o.id);
        setModelBoneNames((prev) => (prev.length === names.length && prev.every((x, idx) => x === names[idx]) ? prev : names));
      } else {
        setModelBoneNames((prev) => (prev.length === 0 ? prev : []));
      }
      const boneObj = mb && o?.kind === 'model' ? graph.getModelBone(o.id, mb) : null;
      const isBoneTarget = Boolean((j && o?.kind === 'mannequin') || boneObj);
      const target = painting || !o || !o.visible || o.locked || curvedView
        ? null
        : j && o.kind === 'mannequin'
          ? graph.getJoint(o.id, j)
          : boneObj ?? graph.getEntryRoot(o.id);
      if (target) {
        transform.attach(target);
        transform.setMode(isBoneTarget ? 'rotate' : g);
        transform.setSpace(isBoneTarget ? 'local' : 'world');
      } else transform.detach();
      redraw();
    };
    const focusOn = (target: Vec3, dist = 2.4) => {
      orbit.target.set(target[0], target[1], target[2]);
      freeCam.position.set(target[0] + dist * 0.12, target[1] + dist * 0.14, target[2] + dist);
      orbit.update();
      redraw();
    };
    /** Middle and size of the selected object, else of everything, else a spot in front of the camera */
    const subject = () => {
      const { selectedId: id, scene: s, lens: l } = live.current;
      const box = new THREE.Box3();
      const shown = s.objects.filter((o) => o.visible);
      for (const o of shown.some((x) => x.id === id) ? shown.filter((x) => x.id === id) : shown) {
        const root = graph.getEntryRoot(o.id);
        if (root) box.expandByObject(root);
      }
      if (box.isEmpty()) {
        const turn = (l.yaw + 90 * s.camera.quarter) * DEG;
        return { centre: new THREE.Vector3(s.camera.x + Math.sin(turn) * 4, 1, s.camera.z - Math.cos(turn) * 4), radius: 1 };
      }
      return { centre: box.getCenter(new THREE.Vector3()), radius: Math.max(0.1, box.getSize(new THREE.Vector3()).length() / 2) };
    };
    const cameraState = (): CameraState => {
      const { scene: s, lens: l } = live.current;
      return { x: s.camera.x, z: s.camera.z, height: s.camera.height, quarter: s.camera.quarter, yaw: l.yaw, pitch: l.pitch };
    };
    const setCameraState = (c: CameraState) => {
      scene3dStore.update((d) => {
        Object.assign(d.camera, { x: round(c.x, 3), z: round(c.z, 3), height: round(c.height, 3), quarter: c.quarter });
      }, { checkpoint: false });
      writeLens({ yaw: round(c.yaw, 1), pitch: round(c.pitch, 1) });
    };
    /** Focal length of the camera view in screen pixels */
    const focal = () => {
      const l = live.current.lens;
      return lensScale('rectilinear', Math.min(l.fov, 150), l.frameWidth) * cameraRegion().s;
    };
    const frameSelected = () => {
      const { centre, radius } = subject();
      if (live.current.view === 'free') {
        const dir = freeCam.position.clone().sub(orbit.target).normalize();
        orbit.target.copy(centre);
        freeCam.position.copy(centre).addScaledVector(dir, (radius / Math.sin((freeCam.fov * DEG) / 2)) * Math.max(1, 1 / freeCam.aspect));
        orbit.update();
        redraw();
        return;
      }
      const { canvasWidth: W, canvasHeight: H } = live.current;
      scene3dStore.checkpoint();
      setCameraState(frameBall(cameraState(), centre, radius, focal(), (Math.min(W, H) * cameraRegion().s) / 2, CAMERA_PITCH_LIMIT));
    };
    /** Lays a picture on the object as seen in this view, or (`throughCanvas`) as the canvas camera sees it */
    const project = (objId: string, image: ImageData, ownColours: boolean, throughCanvas = false) => {
      const target = graph.paintTarget(objId);
      if (!target) return;
      let cam: THREE.PerspectiveCamera = live.current.view === 'free' ? freeCam : viewCam;
      if (throughCanvas) {
        const { lens: l, scene: s, canvasWidth: w, canvasHeight: h } = live.current;
        cam = new THREE.PerspectiveCamera();
        orientCamera(cam, l, s.camera);
        setStraightFrustum(cam, l, { x0: 0, y0: 0, x1: w, y1: h });
      }
      cam.updateMatrixWorld(true);
      const viewProj = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      surfacePaint3d.project(target, image, viewProj.elements, lookRef.current(), ownColours);
      setPaintTick((n) => n + 1);
    };
    api.current = { redraw, attach, resize, focusOn, frameSelected, project, getBoneNames: (id: string) => graph.getModelBoneNames(id) };

    // ---------------------------------------------------------------- pointer: pick, 3D surface paint, and camera controls
    const ray = new THREE.Raycaster();
    let down: { x: number; y: number; button: number; shift: boolean; lens: typeof lens; cam: { x: number; z: number; height: number; quarter: number } } | null = null;
    let moved = false;
    /** `shape`: the outline being drawn round an area, instead of a brush stroke */
    let paintStroke: { objId: string; pointerId: number; since: number; shape?: Point[]; tap?: { x: number; y: number; uv: { u: number; v: number } } } | null = null;
    const drawShape = () => {
      const at = renderer.domElement;
      lassoRef.current?.setAttribute('points', (paintStroke?.shape ?? []).map((p) => `${p.x * at.clientWidth},${p.y * at.clientHeight}`).join(' '));
    };
    const dropStroke = () => {
      if (paintStroke && !paintStroke.shape && !paintStroke.tap) surfacePaint3d.end();
      paintStroke = null;
      drawShape();
    };
    const penPressure = (e: PointerEvent) => (e.pointerType === 'pen' ? 0.25 + 0.75 * e.pressure : 1);
    const placeOn = (e: PointerEvent): Point => {
      const r = renderer.domElement.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    const moveRing = (e: PointerEvent | null) => {
      const ring = brushRingRef.current;
      if (!ring) return;
      const show = e && live.current.paint3DActive && !live.current.lasso && !live.current.wand && e.pointerType !== 'touch';
      ring.style.display = show ? 'block' : 'none';
      if (!show) return;
      const p = placeOn(e), d = live.current.paint3DRadius * 2;
      Object.assign(ring.style, { width: `${d}px`, height: `${d}px`, left: `${p.x * 100}%`, top: `${p.y * 100}%` });
    };
    let blockWindowContextUntil = 0;
    const blockContextDuringDrag = (ev: MouseEvent) => {
      if (down?.button === 2 || Date.now() < blockWindowContextUntil) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    ownerWin.addEventListener('contextmenu', blockContextDuringDrag, true);
    const hitSurface = (e: PointerEvent): SurfaceHitInfo | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const { view: v, lens: l } = live.current;
      if (v === 'camera' && (l.projection ?? 'rectilinear') !== 'rectilinear') return null;
      ray.setFromCamera(ndc, v === 'free' ? freeCam : viewCam);
      return describeSurfaceHit(ray.intersectObjects(graph.objects.children, true), v === 'free' ? freeCam : viewCam, rect.height);
    };
    // ---------------------------------------------------------------- fingers and pens: drag the selected object, circle it, or walk with two
    const touches = new Map<number, { x: number; y: number }>();
    let grab: { pointerId: number; x: number; y: number; id: string; joint: MannequinJoint | null; base: Obj3D; from: THREE.Vector3; angle: number; moved: boolean } | null = null;
    let walk: { cam: CameraState; pivot: THREE.Vector3; focal: number; x: number; y: number; gap: number; fingers: number; moved: boolean } | null = null;
    const isTouch = (e: PointerEvent) => e.pointerType !== 'mouse' && e.button <= 0 && !e.shiftKey && !e.altKey;
    const rayTo = (x: number, y: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), live.current.view === 'free' ? freeCam : viewCam);
      return ray;
    };
    const toScreen = (p: THREE.Vector3) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const v = p.clone().project(live.current.view === 'free' ? freeCam : viewCam);
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
    };
    const jointPlace = (id: string, j: MannequinJoint) => graph.getJoint(id, j)?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3();
    const fingers = () => {
      const p = [...touches.values()];
      const x = p.reduce((a, b) => a + b.x, 0) / p.length, y = p.reduce((a, b) => a + b.y, 0) / p.length;
      return { x, y, gap: p.length > 1 ? Math.max(12, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)) : 1, fingers: p.length };
    };
    const startWalk = () => {
      if (live.current.view !== 'camera') { walk = null; return; }
      walk = { cam: cameraState(), pivot: subject().centre, focal: focal(), ...fingers(), moved: walk?.moved ?? false };
    };
    const dropGrab = (undo: boolean) => {
      if (!grab) return;
      const { id, base, moved: changed } = grab;
      grab = null;
      orbit.enabled = live.current.view === 'free';
      if (undo && changed) scene3dStore.update((d) => {
        const o = d.objects.find((x) => x.id === id);
        if (o) Object.assign(o, { position: base.position, rotation: base.rotation, scale: base.scale, pose: base.pose });
      }, { checkpoint: false });
    };
    /** Returns true when the finger is dealt with here */
    const touchDown = (e: PointerEvent): boolean => {
      if (transform.dragging) return true;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const { view: v, lens: l, selectedId: id, poseMode: posing, paint3DActive: painting, scene: s } = live.current;
      if (touches.size === 1) walk = null;
      if (v === 'camera') renderer.domElement.setPointerCapture(e.pointerId);
      if (touches.size > 1) {
        dropGrab(true);
        startWalk();
        if (walk) walk.moved = true;
        return true;
      }
      const flat = v === 'free' || (l.projection ?? 'rectilinear') === 'rectilinear';
      const hitAt = (dx: number, dy: number) => rayTo(e.clientX + dx, e.clientY + dy).intersectObjects(graph.objects.children, true).find((h) => h.object.visible && !h.object.userData.edgeOf);
      let hit = flat && !painting ? hitAt(0, 0) : undefined;
      // A fingertip is wide: just beside a thin arm still counts
      if (flat && !painting) for (let i = 0; !hit && i < 6; i++) hit = hitAt(Math.cos(i * 60 * DEG) * 12, Math.sin(i * 60 * DEG) * 12);
      const o = s.objects.find((x) => x.id === hit?.object.userData.objectId);
      const j = posing && o?.kind === 'mannequin' ? jointAtHit(hit) ?? null : null;
      if (hit && o && !o.locked && (j || o.id === id)) {
        const at = j ? toScreen(jointPlace(o.id, j)) : null;
        grab = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, id: o.id, joint: j, base: JSON.parse(JSON.stringify(o)) as Obj3D, from: hit.point.clone(), angle: at ? Math.atan2(e.clientY - at.y, e.clientX - at.x) : 0, moved: false };
        orbit.enabled = false;
        return true;
      }
      startWalk();
      return true;
    };
    const dragGrabbed = (g: NonNullable<typeof grab>, x: number, y: number) => {
      const camera = live.current.view === 'free' ? freeCam : viewCam;
      const { base } = g;
      if (g.joint) {
        const pivot = graph.getJoint(g.id, g.joint);
        if (!pivot?.parent) return;
        const at = toScreen(jointPlace(g.id, g.joint));
        if (Math.hypot(x - at.x, y - at.y) < 6) return;
        const now = Math.atan2(y - at.y, x - at.x);
        const axis = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
        const parent = pivot.parent.getWorldQuaternion(new THREE.Quaternion());
        const turned = parent.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, now - g.angle)).multiply(parent)
          .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...((base.pose?.[g.joint] ?? [0, 0, 0]).map((v) => v * DEG) as Vec3), 'XYZ')));
        const pose = toDeg(new THREE.Euler().setFromQuaternion(turned, 'XYZ'));
        const j = g.joint;
        scene3dStore.update((d) => {
          const o = d.objects.find((q) => q.id === g.id);
          if (o) o.pose = { ...(o.pose ?? {}), [j]: pose };
        }, { checkpoint: false });
        return;
      }
      const mode = live.current.gizmo;
      scene3dStore.update((d) => {
        const o = d.objects.find((q) => q.id === g.id);
        if (!o) return;
        if (mode === 'rotate') o.rotation = [base.rotation[0], round(base.rotation[1] + (x - g.x) * 0.6, 1), base.rotation[2]];
        else if (mode === 'scale') {
          const k = Math.exp((g.y - y) * 0.006);
          o.scale = base.scale.map((v) => round(Math.max(0.05, Math.min(20, v * k)), 3)) as Vec3;
        } else {
          // The point under the finger's foot slides over the ground
          const foot = new THREE.Vector3(g.from.x, base.position[1], g.from.z);
          const p = toScreen(foot);
          const on = rayTo(p.x + x - g.x, p.y + y - g.y).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -base.position[1]), new THREE.Vector3());
          if (on && on.distanceTo(camera.position) < 40) o.position = [round(base.position[0] + on.x - foot.x, 3), base.position[1], round(base.position[2] + on.z - foot.z, 3)];
        }
      }, { checkpoint: false });
      const o = scene3dStore.get().objects.find((q) => q.id === g.id);
      if (o?.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o);
    };
    const touchMove = (e: PointerEvent) => {
      const p = touches.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX;
      p.y = e.clientY;
      if (grab) {
        if (e.pointerId !== grab.pointerId) return;
        if (!grab.moved) {
          if (Math.hypot(p.x - grab.x, p.y - grab.y) < 6) return;
          grab.moved = true;
          scene3dStore.checkpoint();
          if (grab.joint) { setSelectedId(grab.id); setJoint(grab.joint); }
        }
        dragGrabbed(grab, p.x, p.y);
        return;
      }
      if (!walk) return;
      const f = fingers();
      if (!walk.moved && Math.hypot(f.x - walk.x, f.y - walk.y) < 6) return;
      if (!walk.moved) { walk.moved = true; scene3dStore.checkpoint(); }
      const dx = f.x - walk.x, dy = f.y - walk.y;
      setCameraState(f.fingers > 1
        ? panBy(dollyBy(walk.cam, walk.pivot, f.gap / walk.gap), walk.pivot, dx, dy, walk.focal)
        : orbitBy(walk.cam, walk.pivot, -dx * 0.4, -dy * 0.3, CAMERA_PITCH_LIMIT));
    };
    const touchUp = (e: PointerEvent) => {
      if (!touches.delete(e.pointerId)) return;
      if (grab?.pointerId === e.pointerId) {
        const tapped = !grab.moved;
        dropGrab(false);
        if (tapped && e.type === 'pointerup') pick(e);
        return;
      }
      if (touches.size > 0) {
        // Fingers rarely lift together: what is left of the gesture does nothing
        walk = null;
        touchStrayed = true;
        return;
      }
      if (!walk?.moved && e.type === 'pointerup' && !touchStrayed) pick(e);
      walk = null;
    };
    let touchStrayed = false;
    let touchFrom = { x: 0, y: 0 };
    const onDown = (e: PointerEvent) => {
      setGizmoSize(e.pointerType !== 'mouse');
      if (e.button === 2) {
        // Prevent canvas radial menu from popping up if the user drags outside the 3D panel and releases right-click
        blockWindowContextUntil = Date.now() + 60_000;
      }
      if (paintStroke && isTouch(e) && paintStroke.pointerId !== e.pointerId) {
        // A second finger means moving the view: the first one's dab goes away if it only just landed
        if (!paintStroke.shape && !paintStroke.tap && e.timeStamp - paintStroke.since < 250) surfacePaint3d.cancel();
        dropStroke();
        touchDown(e);
        return;
      }
      if (live.current.paint3DActive && e.button === 0 && !e.altKey && touches.size === 0) {
        const hit = hitSurface(e);
        const objId = hit?.objId ?? (live.current.lasso ? live.current.selectedId : null);
        const target = objId ? graph.paintTarget(objId) : null;
        if (target) {
          e.preventDefault();
          renderer.domElement.setPointerCapture(e.pointerId);
          setSelectedId(target.objId);
          paintStroke = { objId: target.objId, pointerId: e.pointerId, since: e.timeStamp };
          if (live.current.wand && hit) paintStroke.tap = { x: e.clientX, y: e.clientY, uv: hit.uv };
          else if (live.current.lasso) paintStroke.shape = [placeOn(e)];
          else if (hit) {
            surfacePaint3d.begin(target, lookRef.current(), live.current.paint3DRadius * hit.pixel);
            surfacePaint3d.strokeTo(hit.point, hit.normal, penPressure(e));
          }
          if (isTouch(e)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          setPaintTick((n) => n + 1);
          redraw();
          return;
        }
      }
      if (transform.dragging || (transform.axis && e.button === 0)) return;
      if (isTouch(e)) {
        if (touches.size === 0) { touchStrayed = false; touchFrom = { x: e.clientX, y: e.clientY }; }
        touchDown(e);
        return;
      }
      down = {
        x: e.clientX,
        y: e.clientY,
        button: e.button,
        shift: e.shiftKey,
        lens: live.current.lens,
        cam: {
          x: live.current.scene.camera.x,
          z: live.current.scene.camera.z,
          height: live.current.scene.camera.height,
          quarter: live.current.scene.camera.quarter,
        },
      };
      moved = false;
      if (live.current.view === 'camera') {
        renderer.domElement.setPointerCapture(e.pointerId);
        scene3dStore.checkpoint();
      }
    };
    const onMove = (e: PointerEvent) => {
      moveRing(e);
      if (paintStroke && paintStroke.pointerId === e.pointerId) {
        if (paintStroke.tap) return;
        if (paintStroke.shape) {
          paintStroke.shape.push(placeOn(e));
          drawShape();
          return;
        }
        const hit = hitSurface(e);
        if (hit?.objId === paintStroke.objId) surfacePaint3d.strokeTo(hit.point, hit.normal, penPressure(e));
        return;
      }
      if (touches.has(e.pointerId)) {
        if (Math.hypot(e.clientX - touchFrom.x, e.clientY - touchFrom.y) > 6) touchStrayed = true;
        touchMove(e);
        return;
      }
      if (!down) return;
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (Math.hypot(dx, dy) > 4) moved = true;
      if (!moved || live.current.view !== 'camera') return;
      if (down.button === 2 || down.button === 1 || down.shift) {
        const heading = -(down.lens.yaw + 90 * down.cam.quarter) * DEG;
        const step = 0.012;
        const fx = -Math.sin(heading);
        const fz = -Math.cos(heading);
        const rx = Math.cos(heading);
        const rz = -Math.sin(heading);
        if (down.shift) {
          // Shift + drag: walk forward/back & strafe along ground plane
          scene3dStore.update((d) => {
            d.camera.x = round(down!.cam.x - dx * step * rx + dy * step * fx, 3);
            d.camera.z = round(down!.cam.z - dx * step * rz + dy * step * fz, 3);
          }, { checkpoint: false });
        } else {
          // Right/Middle drag: pan camera left/right AND up/down (height)
          scene3dStore.update((d) => {
            d.camera.x = round(down!.cam.x - dx * step * rx, 3);
            d.camera.z = round(down!.cam.z - dx * step * rz, 3);
            d.camera.height = Math.max(-20, Math.min(40, round(down!.cam.height + dy * step, 3)));
          }, { checkpoint: false });
        }
        return;
      }
      // Turn: the ruler's turn is ±90°, extra quarter turns keep going round
      let yaw = down.lens.yaw + dx * 0.25;
      let quarter = down.cam.quarter;
      while (yaw > 45) { yaw -= 90; quarter += 1; }
      while (yaw < -45) { yaw += 90; quarter -= 1; }
      const pitch = Math.max(-CAMERA_PITCH_LIMIT, Math.min(CAMERA_PITCH_LIMIT, down.lens.pitch - dy * 0.25));
      quarter = ((quarter % 4) + 4) % 4;
      if (quarter !== live.current.scene.camera.quarter) scene3dStore.update((d) => { d.camera.quarter = quarter; }, { checkpoint: false });
      writeLens({ yaw: round(yaw, 1), pitch: round(pitch, 1) });
    };
    const pick = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const { view: v, lens: l } = live.current;
      if (v === 'camera' && (l.projection ?? 'rectilinear') !== 'rectilinear') return;
      ray.setFromCamera(ndc, v === 'free' ? freeCam : viewCam);
      const hit = ray.intersectObjects(graph.objects.children, true).find((h) => h.object.visible && !h.object.userData.edgeOf);
      const id = (hit?.object.userData.objectId as string | undefined) ?? null;
      setSelectedId(id);
      const j = id && live.current.poseMode ? jointAtHit(hit) ?? null : null;
      setJoint(j);
    };
    const onUp = (e: PointerEvent) => {
      if (e.button === 2) {
        blockWindowContextUntil = Date.now() + 180;
      }
      if (paintStroke && paintStroke.pointerId === e.pointerId) {
        const { objId, shape, tap } = paintStroke;
        dropStroke();
        if (tap && e.type === 'pointerup' && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 10) dressRef.current(objId, tap.uv);
        if (shape && e.type === 'pointerup') {
          const at = renderer.domElement;
          const mask = lassoPicture(shape, at.clientWidth / at.clientHeight);
          if (mask) api.current?.project(objId, mask, false);
        }
        setPaintTick((n) => n + 1);
        touches.delete(e.pointerId);
        try { renderer.domElement.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        return;
      }
      if (touches.has(e.pointerId)) { touchUp(e); return; }
      if (!down) return;
      const wasMoved = moved;
      down = null;
      if (!wasMoved && e.button === 0) pick(e);
    };
    const onWheel = (e: WheelEvent) => {
      if (live.current.view !== 'camera') return;
      e.preventDefault();
      const l = live.current.lens;
      const projection = (l.projection ?? 'rectilinear') as LensProjection;
      const fov = Math.max(CAMERA_FOV_MIN, Math.min(cameraFovMax(projection), l.fov * (e.deltaY > 0 ? 1.05 : 1 / 1.05)));
      writeLens({ fov: round(fov, 1) });
    };
    const onContext = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerup', onUp);
    renderer.domElement.addEventListener('pointercancel', onUp);
    const onLeave = () => moveRing(null);
    renderer.domElement.addEventListener('pointerleave', onLeave);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
    renderer.domElement.addEventListener('contextmenu', onContext);

    const unsubPaint = onSurfacePaintChange(() => {
      // Directly schedule WebGL redraw without triggering a full React re-render per dab!
      redraw();
    });

    return () => {
      unsubPaint();
      dropStroke();
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      ownerWin.removeEventListener('contextmenu', blockContextDuringDrag, true);
      cancelAnimationFrame(frameId);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointercancel', onUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.domElement.removeEventListener('contextmenu', onContext);
      transform.detach();
      transform.dispose();
      orbit.dispose();
      curved?.dispose();
      graph.disposeResources();
      renderer.dispose();
      renderer.domElement.remove();
      api.current = null;
    };
  }, []);

  // Redraw / re-attach the gizmo whenever what it shows changes
  const lensKey = JSON.stringify(lens);
  const sceneKey = JSON.stringify(scene);
  // A model file arriving swaps a stand-in box for the model: the gizmo follows the new object
  const modelEpoch = scene3dStore.getModelEpoch();
  useEffect(() => {
    setModelBone(null);
  }, [selectedId]);
  useEffect(() => { api.current?.attach(); }, [sceneKey, lensKey, view, selectedId, joint, modelBone, gizmo, poseMode, paint3DActive, paintTick, modelEpoch]);
  useEffect(() => { api.current?.resize(); }, [canvasWidth, canvasHeight]);

  // ---------------------------------------------------------------- actions
  const update = (fn: (o: Obj3D) => void, checkpoint = true) => {
    if (!selectedId) return;
    scene3dStore.update((d) => {
      const o = d.objects.find((x) => x.id === selectedId);
      if (o) fn(o);
    }, { checkpoint });
  };

  /** A spot on the ground in front of the camera, so new things show up in view */
  const inFront = useCallback((distance = 4, sideways = 0): Vec3 => {
    const heading = -(lens.yaw + 90 * scene.camera.quarter) * DEG;
    const x = scene.camera.x - Math.sin(heading) * distance + Math.cos(heading) * sideways;
    const z = scene.camera.z - Math.cos(heading) * distance - Math.sin(heading) * sideways;
    return [round(x, 2), 0, round(z, 2)];
  }, [lens.yaw, scene.camera]);

  const add = (o: Obj3D) => {
    scene3dStore.update((d) => { d.objects.push(o); });
    setSelectedId(o.id);
    setJoint(null);
  };

  const importModel = async (file: File) => {
    setNotice(null);
    const ext = file.name.toLowerCase().split('.').pop();
    const format: ModelFormat | null = ext === 'glb' || ext === 'gltf' || ext === 'obj' ? ext : null;
    if (!format) { setNotice(r3.importUnsupported); return; }
    if (file.size > MODEL_MAX_BYTES) { setNotice(r3.importTooBig.replace('{mb}', String(Math.round(MODEL_MAX_BYTES / 1048576)))); return; }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseModelBytes(bytes, format);
      const stored = await putModel(bytes, format, file.name);
      // The shared scene already places this file (someone in the room brought it): it appears there
      const placed = scene3dStore.get().objects.find((o) => o.kind === 'model' && o.modelHash === stored.hash);
      if (placed) {
        setSelectedId(placed.id);
        setJoint(null);
        setNotice(r3.importLinked);
        return;
      }
      const remembered = loadModelPlacement(stored.hash);
      const carried = remembered ? null : placementFromModel(parsed);
      let scale: Vec3 = [1, 1, 1];
      if (!remembered && !carried) {
        // Models made in centimetres (or tiny ones) come in at a drawable size
        const box = new THREE.Box3().setFromObject(parsed);
        const h = box.isEmpty() ? 1 : box.max.y - box.min.y;
        const f = h > 30 ? 0.01 : h < 0.05 ? 10 : 1;
        scale = [f, f, f];
      }
      const place = remembered ?? carried;
      const bounds = new THREE.Box3().setFromObject(parsed);
      const modelBounds = bounds.isEmpty() ? undefined : { min: bounds.min.toArray() as Vec3, max: bounds.max.toArray() as Vec3 };
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'model';
      add({
        id: newObjectId(), kind: 'model', name, modelHash: stored.hash, modelFormat: format, modelBounds,
        position: place?.position ?? inFront(4), rotation: place?.rotation ?? [0, 0, 0], scale: place?.scale ?? scale,
        color: '#c8ccd4', visible: true,
      });
      setNotice(remembered ? r3.importRemembered : carried ? r3.importCarried : null);
    } catch (error) {
      console.warn('[3d] import failed:', error);
      setNotice(r3.importFailed);
    } finally {
      setBusy(false);
    }
  };

  const saveFile = async (data: BlobPart, name: string, extension: string, type: string) => {
    const { ExportEngine } = await import('../../engine/ExportEngine');
    await ExportEngine.saveExportBlob(new Blob([data], { type }), `${name.replace(/[\\/:*?"<>|]/g, '_') || 'model'}.${extension}`, { extension });
  };
  /** Paint of these objects, saved paint included */
  const paintOf = async (objects: Obj3D[]) => {
    const all = new Map<string, PaintPixels>();
    for (const o of objects) {
      const px = await surfacePaint3d.read(o.id, o.paintTextureId);
      if (px) all.set(o.id, !px.normal ? px : {
        ...px, normal: o.normalDisabled ? undefined : normalizeNormalTexture(px.normal.slice(), ...normalXY(o)),
      });
    }
    return all;
  };
  useEffect(() => {
    whenCoarse(() => setNotice(r3.tooFine));
    room3d.onRefused = (why) => setNotice(why === 'full' ? r3.roomFull : r3.roomTooSmall);
    return () => { whenCoarse(null); room3d.onRefused = null; };
  }, [r3]);

  const exporting = async (run: () => Promise<string | null | void>) => {
    setBusy(true);
    try {
      surfacePaint3d.end();
      setNotice((await run()) || null);
    } catch (error) {
      console.warn('[3d] export failed:', error);
      setNotice(r3.exportFailed);
    } finally {
      setBusy(false);
    }
  };

  const exportGlb = (onlySelected: boolean) => exporting(async () => {
    const mod = await import('../../engine/reference3d/scene3dThree');
    const graph = new mod.Scene3DGraph();
    try {
      graph.sync(scene3dStore.get());
      // Imported models load on their own; give them a moment before exporting
      for (let i = 0; i < 40 && graph.loading.size; i++) await Promise.race([Promise.all(graph.loading), new Promise((r) => setTimeout(r, 250))]);
      const paint = await paintOf(scene3dStore.get().objects);
      const bytes = await graph.exportGlb(onlySelected && selectedId ? [selectedId] : undefined, (id) => paint.get(id) ?? null);
      await saveFile(bytes as unknown as BlobPart, onlySelected && selected ? selected.name : 'scene', 'glb', 'model/gltf-binary');
    } finally {
      graph.disposeResources();
    }
  });

  /** Every texture as a picture: of the selected object, or of all painted ones in folders */
  const exportTextures = () => exporting(async () => {
    const objects = scene3dStore.get().objects.filter((o) => !selectedId || o.id === selectedId);
    const paint = await paintOf(objects);
    if (!paint.size) return r3.nothingPainted;
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    const names = new Set<string>();
    for (const o of objects) {
      const px = paint.get(o.id);
      if (!px) continue;
      const base = o.name.replace(/[\\/:*?"<>|]/g, '_') || 'model';
      let name = base;
      for (let n = 2; names.has(name); n++) name = `${base}_${n}`;
      names.add(name);
      const target = findPaintTarget(o.id);
      for (const [file, bytes] of await textureFiles(name, px, target ? metresPerTexture(target.geometry) : 1)) zip.file(paint.size > 1 ? `${name}/${file}` : file, bytes);
    }
    await saveFile(await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }), `${paint.size > 1 ? 'scene' : [...names][0]}_textures`, 'zip', 'application/zip');
  });

  /** The foil as it is on the canvas, black on white, for making a stamping plate */
  const exportFoilMask = () => exporting(async () => {
    const picture = await renderScenePicture({ scene: scene3dStore.get(), lens, canvasWidth, canvasHeight, outWidth: canvasWidth, outHeight: canvasHeight, style: 'shaded', channelView: 'foil' });
    const ctx = picture.getContext('2d')!;
    let any = false;
    for (let y = 0; y < picture.height; y += 512) {
      const strip = ctx.getImageData(0, y, picture.width, Math.min(512, picture.height - y)), { data } = strip;
      for (let i = 0; i < data.length; i += 4) {
        const foil = data[i] * data[i + 3] >= 128 * 255;
        any ||= foil;
        data[i] = data[i + 1] = data[i + 2] = foil ? 0 : 255;
        data[i + 3] = 255;
      }
      ctx.putImageData(strip, 0, y);
      await new Promise((r) => setTimeout(r));
    }
    if (!any) return r3.noFoil;
    const blob = await new Promise<Blob | null>((done) => picture.toBlob(done, 'image/png'));
    if (!blob) throw new Error('picture could not be written');
    await saveFile(blob, 'foil_mask', 'png', 'image/png');
  });

  const rasterize = async () => {
    setBusy(true);
    try {
      const picture = await renderScenePicture({
        scene: scene3dStore.get(), lens, canvasWidth, canvasHeight, outWidth: canvasWidth, outHeight: canvasHeight, style: scene.overlay.style,
      });
      await onRasterize(picture, r3.layerName);
    } catch (error) {
      console.warn('[3d] rasterize failed:', error);
      setNotice(r3.rasterizeFailed);
    } finally {
      setBusy(false);
    }
  };

  // Keys inside the panel. Undo and redo go on to the canvas, whose list the 3D steps are in
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const mod = e.ctrlKey || e.metaKey;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
      e.preventDefault(); e.stopPropagation();
      scene3dStore.update((d) => { d.objects = d.objects.filter((o) => o.id !== selectedId); });
      setSelectedId(null);
    } else if (!mod && ['w', 'e', 'r'].includes(e.key.toLowerCase())) {
      e.stopPropagation();
      setGizmo(e.key.toLowerCase() === 'w' ? 'translate' : e.key.toLowerCase() === 'e' ? 'rotate' : 'scale');
      setJoint(null);
    }
  };

  const propLabel = (k: PropKind) => r3.props[k];
  /** Untouched default names (stored language-neutral) show in the current language */
  const displayName = (o: Obj3D) =>
    o.kind === 'mannequin' && /^mannequin$/i.test(o.name) ? r3.mannequin
      : o.kind === 'prop' && o.prop && o.name === o.prop ? propLabel(o.prop) : o.name;
  const poseLabel = (id: string) => (r3.poses as Record<string, string>)[id] ?? id;
  const jointLabel = (j: MannequinJoint) => r3.joints[j];
  const jointRot: Vec3 = (selected?.kind === 'mannequin' && joint ? selected.pose?.[joint] : null) ?? [0, 0, 0];
  const rulerIsCamera = isCameraRuler(ruler);

  const modeBtn = (active: boolean) =>
    `inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] transition [@media(pointer:coarse)]:h-9 ${active ? 'bg-indigo-600 text-white' : 'bg-black/15 opacity-85 hover:bg-black/25 hover:opacity-100'}`;

  /** In a narrow panel only the button in use shows its name */
  const barLabel = (text: string, active: boolean) => <span className={active ? '' : '[@container_(max-width:470px)]:hidden'}>{text}</span>;

  const stylesOptions = useMemo<{ id: OverlayStyle; label: string }[]>(() => [
    { id: 'shaded', label: r3.styleShaded }, { id: 'lineart', label: r3.styleLineart }, { id: 'silhouette', label: r3.styleSilhouette },
  ], [r3]);

  const onSelected = (run: (target: NonNullable<ReturnType<typeof findPaintTarget>>) => void) => {
    const target = selected && findPaintTarget(selected.id);
    if (!target) { setNotice(t.materialBrush.pickObjectFirst); return; }
    setNotice(null);
    run(target);
    setPaintTick((n) => n + 1);
  };
  const applyNormal = async (file?: File, fromHeight = false) => {
    if (!selected) { setNotice(t.materialBrush.pickObjectFirst); return; }
    const target = findPaintTarget(selected.id);
    if (!target?.geometry.uv.length) { setNotice(r3.normalNoUv); return; }
    let bitmap: ImageBitmap | undefined;
    try {
      const source = file ? (bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none' })) : readActiveLayer?.();
      if (!source) { setNotice(t.materialBrush.pasteLayerNone); return; }
      const image = document.createElement('canvas');
      const k = Math.min(1,4096/Math.max(source.width,source.height));
      image.width = Math.max(1,Math.round(source.width*k));
      image.height = Math.max(1,Math.round(source.height*k));
      const context = image.getContext('2d',{willReadFrequently:true})!;
      context.drawImage(source,0,0,image.width,image.height);
      const rgba = context.getImageData(0,0,image.width,image.height).data;
      await surfacePaint3d.load(selected.id, selected.paintTextureId);
      if (live.current.selectedId !== selected.id || !scene3dStore.get().objects.some(o => o.id === selected.id)) return;
      const data = fromHeight ? heightToNormalEffect(rgba,image.width,image.height,60,false) : rgba;
      surfacePaint3d.setNormalMapFromRgba(selected.id,selected.color,data,image.width,image.height);
      update(o => { delete o.normalDisabled; });
      setPaintTick(n=>n+1);
      setNotice(null);
    } catch {
      setNotice(r3.importFailed);
    } finally { bitmap?.close(); }
  };
  const pickPicture = () => onSelected(() => pictureFileRef.current?.click());
  const pasteLayer = () => onSelected((target) => {
    const layer = readActiveLayer?.();
    if (!layer) { setNotice(t.materialBrush.pasteLayerNone); return; }
    const k = Math.min(1, 2048 / Math.max(layer.width, layer.height));
    const small = document.createElement('canvas');
    small.width = Math.round(layer.width * k);
    small.height = Math.round(layer.height * k);
    const ctx = small.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(layer, 0, 0, small.width, small.height);
    api.current?.project(target.objId, ctx.getImageData(0, 0, small.width, small.height), true, true);
  });
  const paintTool = (id: string, icon: ReactNode, label: string, on: boolean, run: () => void, disabled = false) => (
    <button
      key={id}
      type="button"
      data-testid={`r3d-tool-${id}`}
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={run}
      className={`flex h-6 w-6 items-center justify-center rounded border backdrop-blur-sm disabled:opacity-35 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9 ${on ? 'border-amber-400/70 bg-amber-500/35 text-amber-100' : 'border-neutral-700/80 bg-neutral-950/75 text-neutral-300 hover:bg-neutral-800 hover:text-white'}`}
    >
      {icon}
    </button>
  );
  const materialSection = (
        <Section title={t.materialBrush.sectionTitle}>
          <details className="rounded border border-neutral-700 p-1.5 text-[11px]">
            <summary data-testid="r3d-normal-panel" className="cursor-pointer">{r3.normalMap} · {selected?.name ?? t.materialBrush.pickObjectFirst}</summary>
            {selected && <div className="mt-2 space-y-2">
              <div className="flex flex-wrap gap-1">
                <input type="file" accept="image/*" hidden ref={normalFileRef} data-testid="r3d-normal-file"
                  onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void applyNormal(file);}}/>
                <button type="button" className="atelier-btn" onClick={()=>normalFileRef.current?.click()}>{r3.normalFile}</button>
                {readActiveLayer && <>
                  <button type="button" className="atelier-btn" onClick={()=>void applyNormal()}>{r3.normalLayer}</button>
                  <button type="button" className="atelier-btn" onClick={()=>void applyNormal(undefined,true)}>{r3.normalHeight}</button>
                </>}
              </div>
              {surfacePaint3d.about(selected.id)?.parts.includes('normal') && <>
                <label className="flex gap-1"><input data-testid="r3d-normal-enabled" type="checkbox" checked={!selected.normalDisabled}
                  onChange={e=>update(o=>{o.normalDisabled=!e.target.checked;})}/>{r3.normalMap}</label>
                <Slider label={t.brushM9.normalStrength} value={selected.normalStrength ?? 1} min={0} max={3} step={0.05}
                  format={v=>v.toFixed(2)} onChange={v=>update(o=>{o.normalStrength=v;},false)}/>
                <label className="flex gap-1"><input data-testid="r3d-normal-y" type="checkbox" checked={!!selected.normalFlipY}
                  onChange={e=>update(o=>{o.normalFlipY=e.target.checked;})}/>{t.filters.params.normalInvertY}</label>
              </>}
            </div>}
          </details>
          <MaterialBrushControls color={brushColor}
            paint3DActive={paint3DActive}
            onTogglePaint3D={(active) => {
              setPaint3DActive(active);
              if (active) {
                setPoseMode(false);
                setJoint(null);
              }
            }}
            paint3DEraser={paint3DEraser}
            onTogglePaint3DEraser={setPaint3DEraser}
            paint3DRadius={paint3DRadius}
            onChangePaint3DRadius={setPaint3DRadius}
            history={history}
            textureControls={<PaintTextureControls objId={selected?.id ?? null} view={channelView} onView={setChannelView} />}
            onClear3DPaint={() => onSelected((target) => surfacePaint3d.clear(target))}
            onPastePicture={pickPicture}
            onPasteLayer={readActiveLayer ? pasteLayer : undefined}
            onFill3D={() => onSelected((target) => surfacePaint3d.fill(target, paintLook()))}
            onMaterial3D={() => onSelected((target) => surfacePaint3d.fill(target, { ...paintLook(), eraser: false, parts: { ...ALL_PARTS, ...materialBrushStore.get().parts3D, color: false } }))}
            onIridescenceBlurStart={() => { if (selected) surfacePaint3d.setIridescenceBlur(selected.id, materialBrushStore.get().iridescenceBlur, { begin: true, commit: false }); }}
            onIridescenceBlurChange={(v) => { if (selected) surfacePaint3d.setIridescenceBlur(selected.id, v, { commit: false }); }}
            onIridescenceBlurEnd={(v) => { if (selected) surfacePaint3d.setIridescenceBlur(selected.id, v, { commit: true }); }}
            onSurroundReflectStart={() => { if (selected) surfacePaint3d.setSurroundReflect(selected.id, materialBrushStore.get().surroundReflect, { begin: true, commit: false }); }}
            onSurroundReflectChange={(v) => { if (selected) surfacePaint3d.setSurroundReflect(selected.id, v, { commit: false }); }}
            onSurroundReflectEnd={(v) => { if (selected) surfacePaint3d.setSurroundReflect(selected.id, v, { commit: true }); }}
            onApplySuggestedColor={onPickBrushColor}
            onCreateFoilCardDemo={() => {
              const card = createProp('folded_card', [0, 0.52, -2.2], r3.props.folded_card);
              card.color = '#f1ede4';
              scene3dStore.update((d) => {
                d.objects = [card];
                d.light.shading = 'smooth';
                d.light.azimuth = 38;
                d.light.elevation = 42;
                d.light.ambient.mode = 'preset';
                d.light.ambient.preset = 'metallicStudio';
                d.light.ambient.intensity = 1.15;
                d.light.intensity = 1.45;
                d.overlay.visible = true;
                d.overlay.opacity = 1;
              });
              setSelectedId(card.id);
              setView('free');
              setPoseMode(false);
              setPaint3DActive(true);
              const preset = materialBrushStore.applyPreset('gold_foil', true);
              if (preset) onPickBrushColor?.(preset.suggestedColor);
              window.setTimeout(() => api.current?.focusOn([0, 1.32, -2.2], 2.25), 60);
            }}
          />
        </Section>
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col text-[11px]" tabIndex={-1} onKeyDown={onKeyDown} data-testid="reference3d-editor">
      {/* Independent 3D layer status bar */}
      <div className="flex items-center justify-between gap-1.5 border-b border-neutral-800 bg-black/10 px-2 py-1 text-[10px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <Box className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span className="truncate font-medium" data-testid="r3d-active-layer-badge">
            {active3DLayerName ? `${r3.editing3DLayer}: ${active3DLayerName}` : r3.globalOverlayMode}
          </span>
        </div>
        {onCreate3DLayer && (
          <button
            type="button"
            data-testid="r3d-create-3d-layer-btn"
            onClick={() => void onCreate3DLayer()}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-indigo-500/20 px-2 text-[10px] font-medium text-indigo-300 ring-1 ring-indigo-400/40 hover:bg-indigo-500/35"
          >
            <Layers className="h-3 w-3" />
            {r3.new3DLayer}
          </button>
        )}
      </div>

      {/* toolbar */}
      <div className="flex items-center gap-1 border-b border-neutral-800 p-1.5 [container-type:inline-size]">
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [&>*]:shrink-0">
        <button type="button" className={modeBtn(view === 'camera')} onClick={() => setView('camera')} title={r3.viewCameraHint} data-testid="r3d-view-camera">
          <Camera className="h-3.5 w-3.5" />{barLabel(r3.viewCamera, view === 'camera')}
        </button>
        <button type="button" className={modeBtn(view === 'free')} onClick={() => setView('free')} title={r3.viewFreeHint} data-testid="r3d-view-free">
          <Rotate3d className="h-3.5 w-3.5" />{barLabel(r3.viewFree, view === 'free')}
        </button>
        <span className="mx-0.5 h-5 w-px bg-neutral-800" />
        <button type="button" className={modeBtn(!joint && gizmo === 'translate')} onClick={() => { setGizmo('translate'); setJoint(null); }} title={`${r3.move} (W)`}><Move3d className="h-3.5 w-3.5" /></button>
        <button type="button" className={modeBtn(!joint && gizmo === 'rotate')} onClick={() => { setGizmo('rotate'); setJoint(null); }} title={`${r3.rotate} (E)`}><RotateCw className="h-3.5 w-3.5" /></button>
        <button type="button" className={modeBtn(!joint && gizmo === 'scale')} onClick={() => { setGizmo('scale'); setJoint(null); }} title={`${r3.scale} (R)`}><Scaling className="h-3.5 w-3.5" /></button>
        <button
          type="button"
          className={modeBtn(poseMode)}
          onClick={() => {
            const next = !poseMode;
            setPoseMode(next);
            scene3dStore.setJointPoseActive(next);
            setPaint3DActive(false);
            setJoint(null);
          }}
          title={r3.poseModeHint}
          data-testid="r3d-pose-mode"
        >
          <PersonStanding className="h-3.5 w-3.5" />{barLabel(r3.poseMode, poseMode)}
        </button>
        <button
          type="button"
          className={modeBtn(paint3DActive)}
          onClick={() => {
            const next = !paint3DActive;
            setPaint3DActive(next);
            if (next) {
              setPoseMode(false);
              setJoint(null);
              if (!materialBrushStore.get().enabled) materialBrushStore.update({ enabled: true });
            }
          }}
          title={t.materialBrush.paintOn3DHint}
          data-testid="r3d-toolbar-paint-mode"
        >
          <Paintbrush className="h-3.5 w-3.5" />{barLabel(t.materialBrush.paintOn3DShort, paint3DActive)}
        </button>
        </div>
        <button type="button" className="atelier-icon-btn h-7 w-7 shrink-0" title={r3.undo} disabled={!history.canUndo} onClick={history.undo}><Undo2 className="h-3.5 w-3.5" /></button>
        <button type="button" className="atelier-icon-btn h-7 w-7 shrink-0" title={r3.redo} disabled={!history.canRedo} onClick={history.redo}><Redo2 className="h-3.5 w-3.5" /></button>
      </div>

      {/* viewport */}
      <div className="relative flex min-h-[150px] shrink-0" style={{ height: `${viewportPct}%` }}>
      <div className="relative min-w-0 flex-1 overflow-hidden bg-neutral-950" ref={hostRef}>
        {paint3DActive && (
          <>
            <svg className="pointer-events-none absolute inset-0 h-full w-full"><polyline ref={lassoRef} fill="rgba(252,211,77,0.12)" stroke="#fcd34d" strokeWidth="1.5" strokeDasharray="5 4" /></svg>
            <div ref={brushRingRef} className="pointer-events-none absolute hidden -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/90 mix-blend-difference" />
            <div className="absolute left-1.5 top-1.5 z-10 flex max-h-[calc(100%-26px)] flex-col flex-wrap content-start gap-1" data-testid="r3d-paint-tools">
              {paintTool('brush', <Paintbrush className="h-3.5 w-3.5" />, t.materialBrush.paintOn3DShort, !paint3DEraser && !lasso && !wand, () => { setPaint3DEraser(false); setLasso(false); setWand(false); })}
              {paintTool('eraser', <Eraser className="h-3.5 w-3.5" />, t.materialBrush.eraser3D, paint3DEraser && !wand, () => { setPaint3DEraser((v) => wand || !v); setWand(false); })}
              {paintTool('lasso', <LassoSelect className="h-3.5 w-3.5" />, t.materialBrush.lasso3D, lasso, () => { setLasso((v) => !v); setWand(false); })}
              {paintTool('wand', <WandSparkles className="h-3.5 w-3.5" />, t.materialBrush.wand3D, wand, () => { setWand((v) => !v); setLasso(false); setPaint3DEraser(false); })}
              {paintTool('picture', <ImagePlus className="h-3.5 w-3.5" />, t.materialBrush.pastePicture, Boolean(picture), pickPicture)}
              {paintTool('undo', <Undo2 className="h-3.5 w-3.5" />, r3.undo, false, history.undo, !history.canUndo)}
              {paintTool('redo', <Redo2 className="h-3.5 w-3.5" />, r3.redo, false, history.redo, !history.canRedo)}
              {paintTool('map', <LayoutGrid className="h-3.5 w-3.5" />, t.materialBrush.surfaceMap, mapOpen, () => setMapOpen((v) => !v))}
            </div>
          </>
        )}
        {picture && !mapOpen && selected && (
          <PicturePlacer
            picture={picture}
            onCancel={() => setPicture(null)}
            onPlace={(paint) => {
              const at = hostRef.current!;
              api.current?.project(selected.id, paint({ x: 0, y: 0, w: at.clientWidth, h: at.clientHeight }, 2048), true);
              setPicture(null);
            }}
          />
        )}
        {view === 'camera' && frame && (
          <div
            className="pointer-events-none absolute border border-indigo-400/70"
            style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, boxShadow: '0 0 0 9999px rgba(0,0,0,0.35)' }}
          />
        )}
        <button
          type="button"
          data-testid="r3d-viewport-expand-btn"
          onClick={() => {
            const next = viewportPct >= 70 ? 44 : 78;
            setViewportPct(next);
            try { localStorage.setItem('atelier_3d_viewport_pct', String(next)); } catch { /* ignore */ }
          }}
          title={viewportPct >= 70 ? r3.shrinkView : r3.enlargeView}
          className="absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded border border-neutral-700/80 bg-neutral-950/75 text-neutral-300 backdrop-blur-sm hover:bg-neutral-800 hover:text-white [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
        >
          {viewportPct >= 70 ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          data-testid="r3d-frame-selected"
          onClick={() => api.current?.frameSelected()}
          title={r3.frameSelected}
          aria-label={r3.frameSelected}
          className="absolute right-10 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded border border-neutral-700/80 bg-neutral-950/75 text-neutral-300 backdrop-blur-sm hover:bg-neutral-800 hover:text-white [@media(pointer:coarse)]:right-12 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
        >
          <ScanSearch className="h-3.5 w-3.5" />
        </button>
        <div className="pointer-events-none absolute bottom-1.5 left-2 right-2 truncate rounded bg-neutral-950/70 px-1.5 py-0.5 text-[10px] leading-tight text-neutral-300 backdrop-blur-[2px]">
          {paint3DActive ? (wand ? '' : t.materialBrush.paintOn3DHint) : coarse ? (poseMode ? r3.touchPoseHint : r3.touchHint) : view === 'camera' ? r3.viewCameraHint : r3.viewFreeHint}
        </div>
      </div>

      {paint3DActive && mapOpen && (
        <SurfaceMapView
          objId={selected?.id ?? null}
          modelKey={`${selected?.prop ?? ''}|${selected?.mannequinPreset ?? ''}|${selected?.modelHash ?? ''}|${modelEpoch}`}
          lasso={lasso}
          onPick={wand && selected ? (at) => dressWand(selected.id, at) : undefined}
          radiusPx={paint3DRadius}
          look={paintLook}
          picture={picture}
          onPictureDone={() => setPicture(null)}
          onPainted={() => setPaintTick((n) => n + 1)}
          onClose={() => setMapOpen(false)}
          className={wide ? 'relative w-1/2 shrink-0 border-l border-neutral-800' : 'absolute inset-0 z-20'}
        />
      )}
      </div>

      {paint3DActive && wand && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-neutral-800 bg-neutral-900/70 px-2 py-1.5 text-[10px] text-neutral-300" data-testid="r3d-wand-options">
          <span className="w-full leading-snug text-neutral-400">{t.materialBrush.wandHint}</span>
          <label className="flex min-w-[9rem] flex-1 items-center gap-2">
            <span className="shrink-0 whitespace-nowrap">{t.materialBrush.wandRange}</span>
            <input type="range" data-testid="r3d-wand-range" min={0} max={0.6} step={0.01} value={wandRange} onChange={(e) => setWandRange(Number(e.target.value))} className="min-w-0 flex-1 accent-amber-400" />
          </label>
          <WandRoughness label={t.materialBrush.roughnessLabel} />
          <label className="flex cursor-pointer items-center gap-1 whitespace-nowrap">
            <input type="checkbox" data-testid="r3d-wand-joined" checked={wandJoined} onChange={(e) => setWandJoined(e.target.checked)} className="accent-amber-400" />
            {t.materialBrush.wandJoined}
          </label>
        </div>
      )}

      {/* draggable divider to resize 3D viewport height */}
      <div
        role="separator"
        aria-orientation="horizontal"
        data-testid="r3d-viewport-resize-handle"
        title={r3.resizeView}
        onPointerDown={startViewportResize}
        onPointerMove={moveViewportResize}
        onPointerUp={endViewportResize}
        onPointerCancel={endViewportResize}
        onDoubleClick={() => {
          setViewportPct(44);
          try { localStorage.removeItem('atelier_3d_viewport_pct'); } catch { /* ignore */ }
        }}
        style={{ touchAction: 'none' }}
        className="group flex h-2 shrink-0 cursor-ns-resize [@media(pointer:coarse)]:h-5 items-center justify-center border-y border-neutral-800 bg-neutral-900/80 hover:bg-indigo-500/30"
      >
        <span className="h-0.5 w-10 rounded-full bg-neutral-600 transition group-hover:bg-indigo-300" />
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2">
        <input ref={pictureFileRef} type="file" accept="image/*" className="hidden" data-testid="r3d-picture-file" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) readPicture(file).then(setPicture, () => setNotice(t.materialBrush.pictureFailed));
        }} />
        {paint3DActive && materialSection}
        {notice && <p className="rounded bg-amber-500/10 px-2 py-1 text-amber-200" data-testid="r3d-notice">{notice}</p>}

        {/* M3 Dual-Track CC0 Body Archetypes, Study Heads/Hands/Cat & Architectural Scene Library */}
        <Scene3DLibrarySection
          scene={scene}
          selected={selected}
          inFront={inFront}
          onAddObject={add}
          onUpdateSelected={update}
          onNotice={setNotice}
        />

        {/* add */}
        <Section title={r3.add}>
          <div className="flex flex-wrap gap-1">
            <button type="button" className="atelier-btn !h-7 !px-2 text-[11px]" data-testid="r3d-add-mannequin" onClick={() => add(createMannequin(inFront(4)))}>
              <PersonStanding className="mr-1 h-3.5 w-3.5" />{r3.mannequin}
            </button>
            <select
              className="h-7 rounded border border-neutral-800 bg-neutral-900 px-1.5 text-[11px]"
              value=""
              aria-label={r3.addBlock}
              data-testid="r3d-add-prop"
              onChange={(e) => { if (e.target.value) add(createProp(e.target.value as PropKind, inFront(5, 1.4))); }}
            >
              <option value="">{r3.addBlock}</option>
              {PROP_KINDS.map((k) => <option key={k} value={k}>{propLabel(k)}</option>)}
            </select>
            <button type="button" className="atelier-btn !h-7 !px-2 text-[11px]" disabled={busy} onClick={() => fileRef.current?.click()} title={r3.importHint}>
              <Upload className="mr-1 h-3.5 w-3.5" />{r3.importModel}
            </button>
            <input ref={fileRef} type="file" accept={pickable('.glb,.gltf,.obj')} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importModel(f); }} />
          </div>
        </Section>

        {/* objects */}
        <Section title={r3.objects}>
          <div className="max-h-28 space-y-0.5 overflow-y-auto" data-testid="r3d-object-list">
            {scene.objects.length === 0 && <p className="text-neutral-500">{r3.empty}</p>}
            {scene.objects.map((o) => (
              <div key={o.id} className={`flex items-center gap-1 rounded px-1 ${o.id === selectedId ? 'bg-indigo-600/25' : 'hover:bg-neutral-800/60'}`}>
                <button type="button" className="min-w-0 flex-1 truncate py-0.5 text-left" onClick={() => { setSelectedId(o.id); setJoint(null); }}>
                  {o.kind === 'mannequin' ? <PersonStanding className="mr-1 inline h-3 w-3" /> : <Box className="mr-1 inline h-3 w-3" />}{displayName(o)}
                </button>
                <button
                  type="button"
                  className={`atelier-icon-btn h-5 w-5 ${o.locked ? 'text-amber-300' : ''}`}
                  title={o.locked ? r3.unlockObject : r3.lockObject}
                  data-testid={`r3d-lock-${o.id}`}
                  onClick={() => scene3dStore.update((d) => { const x = d.objects.find((y) => y.id === o.id); if (x) x.locked = x.locked ? undefined : true; })}
                >
                  {o.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3 opacity-60" />}
                </button>
                <button type="button" className="atelier-icon-btn h-5 w-5" title={o.visible ? r3.hide : r3.show}
                  onClick={() => scene3dStore.update((d) => { const x = d.objects.find((y) => y.id === o.id); if (x) x.visible = !x.visible; })}>
                  {o.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </button>
              </div>
            ))}
          </div>
          {selected && (
            <div className="mt-1.5 space-y-1.5">
              <div className="flex items-center gap-1">
                <input
                  className="h-6 min-w-0 flex-1 rounded border border-neutral-800 bg-neutral-900 px-1.5"
                  value={displayName(selected)}
                  aria-label={r3.name}
                  onChange={(e) => update((o) => { o.name = e.target.value || o.name; }, false)}
                />
                <input type="color" className="h-6 w-7" value={selected.color} aria-label={r3.color} onChange={(e) => update((o) => { o.color = e.target.value; if (hasOwnColours(o)) o.look = 'clay'; }, false)} />
                <button
                  type="button"
                  className="atelier-icon-btn h-6 w-6"
                  title={r3.snapToFloor}
                  data-testid="r3d-snap-surface"
                  onClick={() => {
                    void snapSceneObjectToSurface(scene3dStore.get(), selected.id).then((targetY) => {
                      if (targetY === null) return;
                      update((o) => {
                        o.position[1] = targetY;
                        if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o);
                      });
                    });
                  }}
                >
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                </button>
                <button type="button" className="atelier-icon-btn h-6 w-6" title={r3.duplicate}
                  onClick={() => {
                    const id = newObjectId();
                    surfacePaint3d.copy(selected.id, id);
                    add({ ...JSON.parse(JSON.stringify(selected)), id, position: [selected.position[0] + 0.6, selected.position[1], selected.position[2]] });
                  }}>
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button type="button" className="atelier-icon-btn h-6 w-6" title={r3.remove} data-testid="r3d-remove"
                  onClick={() => { scene3dStore.update((d) => { d.objects = d.objects.filter((o) => o.id !== selected.id); }); setSelectedId(null); }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {hasOwnColours(selected) && (
                <div className="flex gap-0.5 rounded-lg bg-black/15 p-0.5" role="group" aria-label={r3.color}>
                  {(['color', 'clay'] as const).map((look) => (
                    <button
                      key={look}
                      type="button"
                      data-testid={`r3d-look-${look}`}
                      aria-pressed={isClay(selected) === (look === 'clay')}
                      onClick={() => update((o) => { o.look = look; })}
                      className={`h-6 flex-1 rounded-md px-1 text-[10px] font-medium transition ${isClay(selected) === (look === 'clay') ? 'bg-indigo-500 text-white shadow-sm' : 'opacity-75 hover:bg-black/15 hover:opacity-100'}`}
                    >
                      {look === 'color' ? r3.lookColour : r3.lookClay}
                    </button>
                  ))}
                </div>
              )}
              {selected.kind === 'model' && selected.modelHash && missingModels.includes(selected.modelHash) && (
                <p className="rounded bg-sky-500/10 px-2 py-1 text-sky-200" data-testid="r3d-missing-model">{r3.modelMissing}</p>
              )}
              <VecRow label={r3.position} value={selected.position} step={0.05} onChange={(v) => update((o) => { o.position = v; if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o); })} />
              <VecRow label={r3.rotation} value={selected.rotation} step={5} onChange={(v) => update((o) => { o.rotation = v; if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o); })} />
              <Slider label={r3.size} value={selected.scale[1]} min={0.05} max={5} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) => update((o) => { const k = v / (o.scale[1] || 1); o.scale = [round(o.scale[0] * k), round(v), round(o.scale[2] * k)]; if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o); }, false)} />
              {selected.kind !== 'mannequin' && (
                <VecRow
                  label={r3.dimensions}
                  value={selected.scale}
                  step={0.05}
                  onChange={(v) => update((o) => {
                    o.scale = [
                      Math.max(0.05, Math.min(20, round(v[0]))),
                      Math.max(0.05, Math.min(20, round(v[1]))),
                      Math.max(0.05, Math.min(20, round(v[2]))),
                    ];
                    if (o.kind === 'model' && o.modelHash) saveModelPlacement(o.modelHash, o);
                  })}
                />
              )}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <label className="flex items-center gap-1 text-[10px] text-neutral-400">
                    <input
                      type="checkbox"
                      checked={keepPivotInPlace}
                      onChange={(e) => setKeepPivotInPlace(e.target.checked)}
                    />
                    {r3.keepPivotInPlace}
                  </label>
                  <button
                    type="button"
                    data-testid="r3d-snap-pivot-nearest"
                    title={r3.snapPivotToNearestHint}
                    onClick={() => {
                      const others = scene.objects.filter((o) => o.visible && o.id !== selected.id);
                      const nearest = findNearestObjectPivot(selected.position, others);
                      if (!nearest) return;
                      update((o) => {
                        o.position = [...nearest.position];
                      });
                    }}
                    className="flex items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <Magnet className="h-3 w-3" />
                    {r3.snapPivotToNearest}
                  </button>
                </div>
                <VecRow
                  label={r3.pivot}
                  value={selected.pivot ?? [0, 0, 0]}
                  step={0.05}
                  onChange={(v) => update((o) => {
                    const next: Vec3 = [round(v[0]), round(v[1]), round(v[2])];
                    if (keepPivotInPlace) {
                      const shifted = shiftPivotKeepInPlace({
                        position: o.position,
                        rotation: o.rotation,
                        scale: o.scale,
                        currentPivot: o.pivot,
                        nextPivot: next,
                      });
                      o.position = shifted.position;
                      o.pivot = shifted.pivot;
                    } else {
                      o.pivot = next[0] === 0 && next[1] === 0 && next[2] === 0 ? undefined : next;
                    }
                  })}
                />
                <div className="flex gap-1 pl-10">
                  <button
                    type="button"
                    onClick={() => update((o) => {
                      if (keepPivotInPlace) {
                        const shifted = shiftPivotKeepInPlace({ position: o.position, rotation: o.rotation, scale: o.scale, currentPivot: o.pivot, nextPivot: [0, 0, 0] });
                        o.position = shifted.position;
                        o.pivot = shifted.pivot;
                      } else {
                        o.pivot = undefined;
                      }
                    })}
                    className="flex-1 rounded border border-neutral-700/80 bg-neutral-900/80 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800"
                  >
                    {r3.pivotBottom}
                  </button>
                  <button
                    type="button"
                    onClick={() => update((o) => {
                      const midY = o.kind === 'mannequin' ? 0.85 : o.prop === 'cube' ? 0.25 : o.prop === 'wedge' ? 0.4 : 0.5;
                      const next: Vec3 = [0, midY, 0];
                      if (keepPivotInPlace) {
                        const shifted = shiftPivotKeepInPlace({ position: o.position, rotation: o.rotation, scale: o.scale, currentPivot: o.pivot, nextPivot: next });
                        o.position = shifted.position;
                        o.pivot = shifted.pivot;
                      } else {
                        o.pivot = next;
                      }
                    })}
                    className="flex-1 rounded border border-neutral-700/80 bg-neutral-900/80 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800"
                  >
                    {r3.pivotCenter}
                  </button>
                  <button
                    type="button"
                    onClick={() => update((o) => {
                      const edgeX = o.prop === 'cube' ? -0.25 : o.prop === 'wall' ? -2 : -0.5;
                      const next: Vec3 = [edgeX, 0, 0];
                      if (keepPivotInPlace) {
                        const shifted = shiftPivotKeepInPlace({ position: o.position, rotation: o.rotation, scale: o.scale, currentPivot: o.pivot, nextPivot: next });
                        o.position = shifted.position;
                        o.pivot = shifted.pivot;
                      } else {
                        o.pivot = next;
                      }
                    })}
                    className="flex-1 rounded border border-neutral-700/80 bg-neutral-900/80 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800"
                  >
                    {r3.pivotEdge}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 rounded border border-neutral-800/80 bg-neutral-900/50 px-2 py-1 text-[10px] text-neutral-300">
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={snapCfg.magneticSnap} onChange={(e) => scene3dStore.setMagneticSnap(e.target.checked)} />
                    {r3.magneticFaceSnap}
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={snapCfg.snapPivot} onChange={(e) => scene3dStore.setSnapPivot(e.target.checked)} />
                    {r3.magneticPivotSnap}
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={snapCfg.snapGrid} onChange={(e) => scene3dStore.setSnapGrid(e.target.checked)} />
                    {r3.magneticGridSnap}
                  </label>
                </div>
              </div>
              {selected.kind === 'model' && modelBoneNames.length > 0 && (
                <div className="space-y-1 rounded border border-indigo-500/30 bg-indigo-500/10 p-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium text-indigo-200">{r3.modelSkeleton} ({modelBoneNames.length})</span>
                    <button
                      type="button"
                      className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800"
                      onClick={() => {
                        setModelBone(null);
                        update((o) => { o.bonePose = undefined; });
                      }}
                    >
                      {r3.resetSkeleton}
                    </button>
                  </div>
                  <select
                    className="h-6 w-full rounded border border-neutral-800 bg-neutral-900 px-1.5 text-[11px]"
                    value={modelBone ?? ''}
                    aria-label={r3.modelSkeleton}
                    data-testid="r3d-model-bone"
                    onChange={(e) => setModelBone(e.target.value || null)}
                  >
                    <option value="">{r3.modelBoneNone}</option>
                    {modelBoneNames.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                  {modelBone && (
                    <div className="space-y-1">
                      {(['X', 'Y', 'Z'] as const).map((axis, i) => {
                        const curRot = selected.bonePose?.[modelBone] ?? [0, 0, 0];
                        return (
                          <Slider
                            key={axis}
                            label={`${r3.bend} ${axis}`}
                            value={curRot[i]}
                            min={-180}
                            max={180}
                            step={1}
                            format={(v) => `${Math.round(v)}°`}
                            onChange={(v) => update((o) => {
                              const next = [...(o.bonePose?.[modelBone] ?? [0, 0, 0])] as Vec3;
                              next[i] = v;
                              o.bonePose = { ...(o.bonePose ?? {}), [modelBone]: next };
                            }, false)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <PropParamControls selected={selected} onUpdateSelected={update} testPrefix="r3d-object-prop" />
              {selected.kind === 'prop' && isVehicleProp(selected.prop) && (
                <VehicleControls selected={selected} onUpdateSelected={update} testPrefix="r3d-object-vehicle" />
              )}
              {selected.kind === 'mannequin' && (
                <>
                  <div className="flex items-center gap-1">
                    <select
                      className="h-6 min-w-0 flex-1 rounded border border-neutral-800 bg-neutral-900 px-1.5"
                      value=""
                      aria-label={r3.pose}
                      data-testid="r3d-pose"
                      onChange={(e) => { const id = e.target.value; if (id) update((o) => applyMannequinPosePreset(o, id, fingerRestCurlsOf(o.mannequinPreset))); }}
                    >
                      <option value="">{r3.pose}</option>
                      {POSE_IDS.map((id) => <option key={id} value={id}>{poseLabel(id)}</option>)}
                    </select>
                    <button type="button" className="atelier-btn !h-6 !px-2 text-[11px]" onClick={() => update((o) => { o.pose = mirrorPose(o.pose ?? {}); o.fingerPose = mirrorFingerPose(o.fingerPose); })}>{r3.mirrorPose}</button>
                  </div>
                  <Slider label={r3.build} value={selected.build ?? 1} min={0.6} max={1.3} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update((o) => { o.build = v; }, false)} />
                  <select
                    className="h-6 w-full rounded border border-neutral-800 bg-neutral-900 px-1.5"
                    value={joint ?? ''}
                    aria-label={r3.joint}
                    data-testid="r3d-joint"
                    onChange={(e) => {
                      const next = (e.target.value || null) as MannequinJoint | null;
                      setJoint(next);
                      if (next === 'handL') setExpandedHand('L');
                      else if (next === 'handR') setExpandedHand('R');
                    }}
                  >
                    <option value="">{r3.jointNone}</option>
                    {MANNEQUIN_JOINTS.map((j) => <option key={j} value={j}>{jointLabel(j)}</option>)}
                  </select>
                  {joint && (
                    <div className="space-y-1">
                      {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                        <Slider key={axis} label={`${r3.bend} ${axis}`} value={jointRot[i]} min={-180} max={180} step={1} format={(v) => `${Math.round(v)}°`}
                          onChange={(v) => update((o) => { const cur = [...(o.pose?.[joint] ?? [0, 0, 0])] as Vec3; cur[i] = v; o.pose = { ...(o.pose ?? {}), [joint]: cur }; }, false)} />
                      ))}
                    </div>
                  )}
                  {(selected.mannequinPreset ?? 'block_figure') !== 'block_figure' && (
                    <div className="space-y-1.5 rounded-md border border-neutral-800/80 bg-neutral-900/40 p-1.5" data-testid="r3d-finger-section">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-medium text-neutral-300">{r3.fingers}</span>
                        <div className="flex items-center gap-1">
                          {(['L', 'R'] as const).map((side) => (
                            <button
                              key={side}
                              type="button"
                              data-testid={`r3d-panel-hand-${side}`}
                              onClick={() => {
                                const nextSide = expandedHand === side ? null : side;
                                setExpandedHand(nextSide);
                                if (!nextSide || (fingerJoint && !fingerJoint.endsWith(nextSide))) setFingerJoint(null);
                              }}
                              className={`h-6 rounded border px-2 text-[10px] transition [@media(pointer:coarse)]:h-8 ${
                                expandedHand === side
                                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                                  : 'border-neutral-700 bg-neutral-800 text-neutral-300 hover:border-neutral-500'
                              }`}
                            >
                              {side === 'L' ? r3.leftHand : r3.rightHand}
                            </button>
                          ))}
                        </div>
                      </div>
                      {expandedHand && (
                        <div className="space-y-1.5 pt-0.5">
                          <div className="grid grid-cols-3 gap-1">
                            {HAND_POSE_IDS.map((pid) => (
                              <button
                                key={pid}
                                type="button"
                                data-testid={`r3d-panel-gesture-${expandedHand}-${pid}`}
                                onClick={() => update((o) => {
                                  o.fingerPose = pid === 'relaxed'
                                    ? resetHandFingerPose(o.fingerPose, expandedHand)
                                    : applyHandPresetToFingerPose(o.fingerPose, pid, expandedHand, fingerRestCurlsOf(o.mannequinPreset));
                                })}
                                className="h-6 truncate rounded border border-neutral-700 bg-neutral-800/90 px-1.5 text-[10px] text-neutral-200 hover:border-emerald-400/60 hover:text-emerald-200 [@media(pointer:coarse)]:h-8"
                              >
                                {(r3.handPoses as Record<string, string> | undefined)?.[pid] ?? pid}
                              </button>
                            ))}
                          </div>
                          <select
                            className="h-6 w-full rounded border border-neutral-800 bg-neutral-900 px-1.5 text-[10px]"
                            value={fingerJoint ?? ''}
                            aria-label={r3.fingers}
                            data-testid="r3d-finger-joint-select"
                            onChange={(e) => setFingerJoint((e.target.value || null) as MannequinFingerJoint | null)}
                          >
                            <option value="">{r3.jointNone}</option>
                            {HAND_JOINTS.map((hj) => {
                              const full = `${hj}${expandedHand}` as MannequinFingerJoint;
                              const m = /^(thumb|index|middle|ring|pinky)([123])$/.exec(hj);
                              const fLabel = m ? `${(r3.fingerJointNames as Record<string, string>)[m[1]] ?? m[1]} ${m[2]}` : hj;
                              return <option key={full} value={full}>{fLabel}</option>;
                            })}
                          </select>
                          {fingerJoint && (
                            <div className="space-y-1">
                              {(['X', 'Y', 'Z'] as const).map((axis, i) => {
                                const rot = selected.fingerPose?.[fingerJoint] ?? [0, 0, 0];
                                return (
                                  <Slider
                                    key={axis}
                                    label={`${r3.bend} ${axis}`}
                                    value={rot[i]}
                                    min={-90}
                                    max={110}
                                    step={1}
                                    format={(v) => `${Math.round(v)}°`}
                                    onChange={(v) => update((o) => {
                                      const cur = [...(o.fingerPose?.[fingerJoint] ?? [0, 0, 0])] as Vec3;
                                      cur[i] = v;
                                      o.fingerPose = { ...(o.fingerPose ?? {}), [fingerJoint]: clampJointRotation(fingerJoint, cur, true) };
                                    }, false)}
                                  />
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </Section>

        {/* camera */}
        <Section title={t.rulers.camera}>
          <CameraShareChoice />
          {scene.linkRuler && !rulerIsCamera && (
            <button type="button" className="atelier-btn !h-6 w-full !px-2 text-[11px]" data-testid="r3d-push-ruler" onClick={() => pushLensToRuler()}>{r3.setRulerCamera}</button>
          )}
          <LensControls id="r3d" camera={lens} canvasWidth={canvasWidth} canvasHeight={canvasHeight} locked={locked}
            onStart={() => scene3dStore.checkpoint()} onChange={writeLens} onPreset={(id) => applyLensPreset(id)} />
          <Slider label={r3.eyeHeight} value={scene.camera.height} min={-10} max={30} step={0.05} format={(v) => `${v.toFixed(2)} m`} onChange={(v) => scene3dStore.update((d) => { d.camera.height = v; }, { checkpoint: false })} />
          <button type="button" className="atelier-btn !h-6 w-full !px-2 text-[11px]" onClick={() => scene3dStore.update((d) => { d.camera.x = 0; d.camera.z = 0; d.camera.quarter = 0; d.camera.height = 1.5; })}>{r3.resetCamera}</button>
        </Section>

        {/* 3D surface painting & plain-language material brush */}
        {!paint3DActive && materialSection}

        {/* light */}
        <Section title={r3.light}>
          <div className="flex items-start gap-2.5">
            <LightSphereControl
              light={scene.light}
              size={104}
              onStartDrag={() => scene3dStore.checkpoint()}
              onChangeDirection={(azimuth, elevation) => {
                scene3dStore.update((d) => {
                  d.light.azimuth = azimuth;
                  d.light.elevation = elevation;
                }, { checkpoint: false });
              }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[10px] text-neutral-400">{r3.lightSphereHint}</span>
              <div className="grid grid-cols-2 gap-1">
                {([
                  [r3.lightPresetFront, 15, 35],
                  [r3.lightPresetTopLeft, -45, 52],
                  [r3.lightPresetTopRight, 48, 52],
                  [r3.lightPresetRim, 155, 25],
                ] as const).map(([label, az, el]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => scene3dStore.update((d) => { d.light.azimuth = az; d.light.elevation = el; })}
                    className="rounded border border-neutral-800 bg-neutral-900/90 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:border-neutral-600 hover:text-white"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between text-[10px] text-neutral-500">
                <span>{Math.round(scene.light.azimuth)}° / {Math.round(scene.light.elevation)}°</span>
              </div>
            </div>
          </div>

          <div className="space-y-1 pt-0.5">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={scene.light.receiveLight} onChange={(e) => scene3dStore.update((d) => { d.light.receiveLight = e.target.checked; })} />
              <span>{r3.receiveLight}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={scene.light.shadows} onChange={(e) => scene3dStore.update((d) => { d.light.shadows = e.target.checked; })} />
              <span>{r3.shadows}</span>
            </label>
          </div>

          <label className="flex items-center gap-2">
            <span className="text-neutral-400">{r3.directLightColor}</span>
            <input
              type="color"
              className="h-5 flex-1 cursor-pointer rounded border border-neutral-700 bg-neutral-900"
              value={scene.light.color}
              onChange={(e) => scene3dStore.update((d) => { d.light.color = e.target.value; }, { checkpoint: false })}
            />
          </label>
          <Slider label={r3.lightIntensity} value={scene.light.intensity} min={0} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => scene3dStore.update((d) => { d.light.intensity = v; }, { checkpoint: false })} />

          {/* Shading style: smooth vs cel 2-tone / 3-tone */}
          <div className="space-y-1.5 rounded-md border border-neutral-800/90 bg-neutral-900/50 p-1.5">
            <div className="flex items-center justify-between text-[10px] text-neutral-400">
              <span>{r3.shadingStyle}</span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {([
                ['smooth', r3.shadingSmooth],
                ['cel2', r3.shadingCel2],
                ['cel3', r3.shadingCel3],
              ] as [ShadingStyle, string][]).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`r3d-shading-${id}`}
                  onClick={() => scene3dStore.update((d) => { d.light.shading = id; d.light.receiveLight = true; delete d.light.grayModel; })}
                  className={`${modeBtn(!scene.light.grayModel && scene.light.receiveLight && scene.light.shading === id)} justify-center !px-1.5 !py-1 text-[10px]`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {([['unlit',r3.unlitStyle],['gray',r3.grayStyle],['toon',r3.toonStyle]] as const).map(([id,label])=>(
                <button type="button" data-testid={'r3d-style-'+id} key={id}
                  aria-pressed={id==='unlit' ? !scene.light.receiveLight : id==='gray' ? !!scene.light.grayModel && scene.light.receiveLight :
                    scene.light.receiveLight && !scene.light.grayModel && scene.light.shading==='cel3' && scene.light.outlineEnabled}
                  className="rounded bg-neutral-800 px-1 py-1 text-[10px] aria-pressed:bg-indigo-600"
                  onClick={()=>scene3dStore.update(d=>{
                    d.light.receiveLight=id!=='unlit';
                    d.light.grayModel=id==='gray';
                    d.light.shading=id==='toon'?'cel3':'smooth';
                    d.light.outlineEnabled=id==='toon';
                    if(id==='toon' && !d.light.outlineWidth) d.light.outlineWidth=8;
                  })}>{label}</button>
              ))}
            </div>
            {scene.light.shading !== 'smooth' && (
              <>
                <Slider
                  label={r3.lightSharpness}
                  value={scene.light.sharpness}
                  min={0}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => scene3dStore.update((d) => { d.light.sharpness = v; }, { checkpoint: false })}
                />
                <Slider
                  label={r3.celThreshold}
                  value={scene.light.celThreshold}
                  min={0.1}
                  max={0.9}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => scene3dStore.update((d) => { d.light.celThreshold = v; }, { checkpoint: false })}
                />
                <label className="flex items-center gap-2">
                  <span className="text-[10px] text-neutral-400">{r3.shadowTint}</span>
                  <input
                    type="color"
                    className="h-5 flex-1 cursor-pointer rounded border border-neutral-700 bg-neutral-900"
                    value={scene.light.shadowColor}
                    onChange={(e) => scene3dStore.update((d) => { d.light.shadowColor = e.target.value; }, { checkpoint: false })}
                  />
                </label>
              </>
            )}
            <div className="flex items-center gap-1.5 pt-0.5">
              <input
                type="checkbox"
                checked={scene.light.outlineEnabled}
                onChange={(e) => scene3dStore.update((d) => { d.light.outlineEnabled = e.target.checked; })}
              />
              <span className="text-[10px]">{r3.outlineWidth}</span>
              <input
                type="range"
                min={0}
                max={30}
                step={1}
                disabled={!scene.light.outlineEnabled}
                value={scene.light.outlineWidth}
                onChange={(e) => scene3dStore.update((d) => { d.light.outlineWidth = Number(e.target.value); }, { checkpoint: false })}
                className="flex-1 accent-indigo-500"
              />
              <span className="w-6 text-right text-[10px] text-neutral-400">{Math.round(scene.light.outlineWidth)}</span>
            </div>
          </div>

          {/* Ambient light & environment reflection */}
          <div className="space-y-1.5 rounded-md border border-neutral-800/90 bg-neutral-900/50 p-1.5">
            <span className="text-[10px] text-neutral-400">{r3.ambientLight}</span>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() => scene3dStore.update((d) => { d.light.ambient.mode = 'color'; })}
                className={`${modeBtn(scene.light.ambient.mode === 'color')} justify-center !px-1 text-[10px]`}
              >
                {r3.ambientSolid}
              </button>
              <button
                type="button"
                onClick={() => scene3dStore.update((d) => { d.light.ambient.mode = 'preset'; })}
                className={`${modeBtn(scene.light.ambient.mode === 'preset')} justify-center !px-1 text-[10px]`}
              >
                {r3.ambientPanorama}
              </button>
              <button
                type="button"
                onClick={() => envFileRef.current?.click()}
                className={`${modeBtn(scene.light.ambient.mode === 'image')} justify-center !px-1 text-[10px]`}
              >
                {r3.ambientImage}
              </button>
              <input
                ref={envFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === 'string') {
                      scene3dStore.update((d) => {
                        d.light.ambient.mode = 'image';
                        d.light.ambient.imageDataUrl = reader.result as string;
                      });
                    }
                  };
                  reader.readAsDataURL(file);
                }}
              />
            </div>

            {scene.light.ambient.mode === 'color' && (
              <label className="flex items-center gap-2">
                <span className="text-[10px] text-neutral-400">{r3.ambientColor}</span>
                <input
                  type="color"
                  className="h-5 flex-1 cursor-pointer rounded border border-neutral-700 bg-neutral-900"
                  value={scene.light.ambient.color}
                  onChange={(e) => scene3dStore.update((d) => { d.light.ambient.color = e.target.value; }, { checkpoint: false })}
                />
              </label>
            )}

            {scene.light.ambient.mode === 'preset' && (
              <div className="grid grid-cols-2 gap-1">
                {([
                  ['studio', r3.envStudio],
                  ['warmSun', r3.envWarmSun],
                  ['coolNight', r3.envCoolNight],
                  ['metallicStudio', r3.envMetallic],
                ] as [AmbientPresetId, string][]).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => scene3dStore.update((d) => { d.light.ambient.mode = 'preset'; d.light.ambient.preset = id; })}
                    className={`${modeBtn(scene.light.ambient.preset === id)} justify-center !px-1.5 text-[10px]`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {onOpenMaterials && (
              <button
                type="button"
                onClick={onOpenMaterials}
                className="w-full rounded border border-neutral-800 bg-neutral-900/90 py-1 text-[10px] text-neutral-300 hover:border-indigo-500/50 hover:text-indigo-200"
              >
                {r3.pickFromMaterials}
              </button>
            )}

            <Slider
              label={r3.ambientIntensity}
              value={scene.light.ambient.intensity}
              min={0}
              max={2}
              step={0.05}
              format={(v) => v.toFixed(2)}
              onChange={(v) => scene3dStore.update((d) => { d.light.ambient.intensity = v; }, { checkpoint: false })}
            />
            <label className="flex items-center gap-1.5 pt-0.5 text-[10px]">
              <input
                type="checkbox"
                data-testid="r3d-surround-reflections-toggle"
                checked={scene.light.surroundReflections !== false}
                onChange={(e) => scene3dStore.update((d) => { d.light.surroundReflections = e.target.checked; })}
              />
              <span>{r3.surroundReflections}</span>
            </label>
          </div>
        </Section>

        {/* on the canvas */}
        <Section title={r3.onCanvas}>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={scene.overlay.visible} data-testid="r3d-overlay" onChange={(e) => scene3dStore.update((d) => { d.overlay.visible = e.target.checked; })} />
            <span>{r3.showOnCanvas}</span>
          </label>
          <div className="flex gap-1">
            {stylesOptions.map((s) => (
              <button key={s.id} type="button" className={`${modeBtn(scene.overlay.style === s.id)} flex-1 justify-center`} data-testid={`r3d-style-${s.id}`}
                onClick={() => scene3dStore.update((d) => { d.overlay.style = s.id; })}>{s.label}</button>
            ))}
          </div>
          {scene.overlay.style !== 'shaded' && (
            <label className="flex items-center gap-1.5">
              <span className="flex-1">{r3.lineColor}</span>
              <input type="color" className="h-6 w-7" value={scene.overlay.lineColor} onChange={(e) => scene3dStore.update((d) => { d.overlay.lineColor = e.target.value; }, { checkpoint: false })} />
            </label>
          )}
          <Slider label={r3.opacity} value={scene.overlay.opacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => scene3dStore.update((d) => { d.overlay.opacity = v; }, { checkpoint: false })} />
          <div className="flex flex-wrap gap-1">
            <button type="button" className="atelier-btn atelier-btn--primary !h-7 flex-1 !px-2 text-[11px]" disabled={busy} data-testid="r3d-rasterize" onClick={() => void rasterize()}>
              <Layers className="mr-1 h-3.5 w-3.5" />{r3.rasterize}
            </button>
            {onSplit3DLayers && (
              <button
                type="button"
                className="atelier-btn !h-7 flex-1 !px-2 text-[11px]"
                disabled={busy}
                data-testid="r3d-split-3layers"
                title={r3.split3LayersHint}
                onClick={async () => {
                  setBusy(true);
                  try { await onSplit3DLayers(); } finally { setBusy(false); }
                }}
              >
                <Layers className="mr-1 h-3.5 w-3.5" />{r3.split3Layers}
              </button>
            )}
            <button type="button" className="atelier-btn !h-7 !px-2 text-[11px]" disabled={busy} title={r3.exportHint} onClick={() => void exportGlb(Boolean(selected?.kind === 'model'))}>
              <Download className="mr-1 h-3.5 w-3.5" />{r3.exportGlb}
            </button>
            {([[exportTextures, r3.exportTextures, r3.exportTexturesHint, 'r3d-export-textures'], [exportFoilMask, r3.exportFoil, r3.exportFoilHint, 'r3d-export-foil']] as const).map(([run, label, hint, id]) => (
              <button key={id} type="button" className="atelier-btn !h-7 flex-auto !px-2 text-[11px]" disabled={busy} title={hint} data-testid={id} onClick={() => void run()}>
                <Download className="mr-1 h-3.5 w-3.5" />{label}
              </button>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}

/** Model files the scene places that this device does not have (the scene came from someone else) */
function useMissingModels(scene: { objects: Obj3D[] }): string[] {
  const epoch = scene3dStore.getModelEpoch();
  const key = [...new Set(scene.objects.filter((o) => o.kind === 'model' && o.modelHash).map((o) => o.modelHash as string))].sort().join(',');
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const hashes = key ? key.split(',') : [];
    void Promise.all(hashes.map(async (h) => ((await hasModel(h)) ? null : h))).then((list) => {
      if (live) setMissing(list.filter((h): h is string => Boolean(h)));
    });
    return () => { live = false; };
  }, [key, epoch]);
  return missing;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-black/10 p-2">
      <div className="text-[11px] font-medium opacity-90">{title}</div>
      {children}
    </div>
  );
}

function VecRow({ label, value, step, onChange }: { label: string; value: Vec3; step: number; onChange: (v: Vec3) => void }) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-12 shrink-0 opacity-75">{label}</span>
      {value.map((v, i) => (
        <input key={i} type="number" step={step} value={Math.round(v * 1000) / 1000} aria-label={`${label} ${'XYZ'[i]}`}
          className="h-6 min-w-0 flex-1 rounded border border-current/20 bg-black/15 px-1 font-mono text-[10px]"
          onChange={(e) => {
            const n = parseFloat(e.target.value);
            if (!Number.isFinite(n)) return;
            const next = [...value] as Vec3;
            next[i] = n;
            onChange(next);
          }} />
      ))}
    </div>
  );
}
