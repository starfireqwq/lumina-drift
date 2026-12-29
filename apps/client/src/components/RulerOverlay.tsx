import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  cameraGuideFan,
  cameraHorizonPolylines,
  cameraPitchForHorizonPoint,
  cameraPitchForVerticalPoint,
  cameraRollForPoint,
  cameraRollHandle,
  cameraYawForPoint,
  normalizeCameraConfig,
  projectCameraDirection,
  resolveCameraVanishingPoints,
  worldToCamera,
  computePerspectiveGridLines,
  perspectiveInscribedEllipse,
  perspectivePlaneAxes,
  perspectivePlaneEllipseQuad,
  symmetryArrayLayout,
  sampleCurveRulerPoints,
  type PerspectiveGridPlane,
} from '@atelier/shared';
import {
  getRulerLineStyle,
  inflateRect,
  polylinesToPath,
  resolveRulerColor,
  rulerStrokeOpacity,
  segmentsToPath,
  subscribeRulerLineStyle,
  circleTouchesRect,
  DEFAULT_RULER_LINE_STYLE,
  type RulerLineStyle,
  type ScreenRect,
  type Segment,
} from '../utils/rulerLineStyle';
import { RulerManager, RulerState } from '../engine/RulerManager';
import { scene3dStore } from '../engine/reference3d/scene3dStore';
import type { ViewportState } from '../engine/Viewport';
import { Compass, Grid3x3, GripVertical, Layers, Minus, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { type GridSegment, canvasGridGeometry, gridSegmentsToPath } from '../engine/canvasGrid';

const gridKey = 'atelier_pixel_grid';
let pixelGrid = false;
try { pixelGrid = localStorage.getItem(gridKey) === '1'; } catch { /* storage unavailable */ }
const gridListeners = new Set<() => void>();
function subscribeGrid(listener: () => void) {
  gridListeners.add(listener);
  return () => { gridListeners.delete(listener); };
}
export const usePixelGrid = () => useSyncExternalStore(subscribeGrid, () => pixelGrid, () => false);
export function togglePixelGrid() {
  pixelGrid = !pixelGrid;
  try { localStorage.setItem(gridKey, pixelGrid ? '1' : '0'); } catch { /* session only */ }
  gridListeners.forEach(listener => listener());
}

interface RulerOverlayProps {
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  viewportZoom?: number;
  subscribeViewport?: (cb: () => void) => () => void;
  getViewportSnapshot?: () => ViewportState;
}

const DEFAULT_VP: ViewportState = { zoom: 1, panX: 0, panY: 0, rotation: 0, mirrorX: false };
const getDefaultVp = () => DEFAULT_VP;

type DragTarget =
  | { type: 'symmetry_center' }
  | { type: 'symmetry_angle' }
  | { type: 'symmetry_array_gap' }
  | { type: 'concentric_center' }
  | { type: 'persp_ellipse_center' }
  | { type: 'persp_ellipse_angle' }
  | { type: 'persp_ellipse_minor' }
  | { type: 'radial_center' }
  | { type: 'radial_inner_radius' }
  | { type: 'horizon' }
  | { type: 'vp1' }
  | { type: 'vp2' }
  | { type: 'vp3' }
  | { type: 'grid_origin' }
  | { type: 'fisheye_center' }
  | { type: 'fisheye_radius' }
  | { type: 'camera_center' }
  | { type: 'camera_vp'; label: 'VP1' | 'VP2' | 'VP3' }
  | { type: 'camera_horizon' }
  | { type: 'camera_roll' }
  | { type: 'curve_anchor'; id: string }
  | { type: 'curve_handle'; id: string; side: 'handleIn' | 'handleOut' }
  | { type: 'parallel_angle'; startX: number; startY: number; startAngle: number }
  | { type: 'guide'; id: string; axis: 'x' | 'y'; startClientX: number; startClientY: number; moved: boolean; additive: boolean };

const GRID_PLANE_COLORS: Record<PerspectiveGridPlane, string> = {
  xy: '#38BDF8',
  xz: '#34D399',
  yz: '#FBBF24',
};

const getDefaultLineStyle = () => DEFAULT_RULER_LINE_STYLE;

/**
 * One family of guide lines as a single path: an optional dark under-stroke for contrast, then
 * the coloured stroke. Uses stroke-opacity (never element opacity) so nothing paints offscreen.
 */
const GuidePath: React.FC<{
  d: string;
  color: string;
  lineStyle: RulerLineStyle;
  emphasis?: number;
  widthScale?: number;
  dash?: string;
  testId?: string;
}> = ({ d, color, lineStyle, emphasis = 1, widthScale = 1, dash, testId }) => {
  if (!d) return null;
  const opacity = rulerStrokeOpacity(lineStyle, emphasis);
  const width = lineStyle.width * widthScale;
  return (
    <g data-testid={testId}>
      {lineStyle.outline && (
        <path
          d={d}
          fill="none"
          stroke="#000000"
          strokeOpacity={Math.min(0.7, opacity * 0.5)}
          strokeWidth={width + 2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      <path
        d={d}
        fill="none"
        stroke={resolveRulerColor(lineStyle, color)}
        strokeOpacity={opacity}
        strokeWidth={width}
        strokeDasharray={dash}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
};

const circlePath = (cx: number, cy: number, r: number) =>
  `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(2 * r).toFixed(1)} 0a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(-2 * r).toFixed(1)} 0`;

export const RulerOverlay: React.FC<RulerOverlayProps> = ({
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  screenToCanvas,
  viewportZoom: propZoom,
  subscribeViewport,
  getViewportSnapshot,
}) => {
  const { t } = useI18n();
  const rulerMgr = RulerManager.getInstance();
  const [state, setState] = useState<RulerState>(rulerMgr.state);
  const dragTargetRef = useRef<DragTarget | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [svgSize, setSvgSize] = useState({ w: 0, h: 0 });
  const [hudOffset, setHudOffset] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = localStorage.getItem('atelier_ruler_hud_offset');
      if (raw) {
        const p = JSON.parse(raw) as { x?: number; y?: number };
        if (typeof p.x === 'number' && typeof p.y === 'number') return { x: p.x, y: p.y };
      }
    } catch { /* ignore */ }
    return { x: 0, y: 0 };
  });
  const hudDragRef = useRef<{ pointerId: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const startHudDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    hudDragRef.current = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, ox: hudOffset.x, oy: hudOffset.y };
  };
  const moveHudDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = hudDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const nx = Math.max(-520, Math.min(520, Math.round(d.ox + (e.clientX - d.sx))));
    const ny = Math.max(-4, Math.min(680, Math.round(d.oy + (e.clientY - d.sy))));
    setHudOffset({ x: nx, y: ny });
  };
  const endHudDrag = (e: React.PointerEvent<HTMLElement>) => {
    const d = hudDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    hudDragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    try { localStorage.setItem('atelier_ruler_hud_offset', JSON.stringify(hudOffset)); } catch { /* ignore */ }
  };
  const lineStyle = useSyncExternalStore(subscribeRulerLineStyle, getRulerLineStyle, getDefaultLineStyle);

  useEffect(() => {
    return rulerMgr.subscribe((newState) => setState({ ...newState }));
  }, [rulerMgr]);

  const [scene3dTick, setScene3dTick] = useState(0);
  useEffect(() => scene3dStore.subscribe(() => setScene3dTick((n) => n + 1)), []);

  const hasGuides = state.guides.visible && state.guides.items.length > 0;
  const hasGrid = state.canvasGrid.enabled;
  const pixelGridEnabled = usePixelGrid();
  const isRulerVisible = state.mode !== 'off' && state.boundSource?.enabled !== false;
  const isPerspEllipseSnapped = isRulerVisible
    && state.mode === 'persp_ellipse'
    && Boolean(state.perspEllipse.snapToPerspective)
    && Boolean(perspectivePlaneAxes(state.perspective));
  const showPerspectiveGuides = isRulerVisible && (state.mode === 'perspective' || isPerspEllipseSnapped);
  const canEdit = state.boundSource?.editable ?? true;
  const noopSub = useCallback(() => () => {}, []);
  const snap = useSyncExternalStore(
    (isRulerVisible || hasGuides || hasGrid || pixelGridEnabled) && subscribeViewport ? subscribeViewport : noopSub,
    getViewportSnapshot ?? getDefaultVp,
    getViewportSnapshot ?? getDefaultVp,
  );
  const viewportZoom = getViewportSnapshot ? snap.zoom : (propZoom ?? 1);

  const floor3DPlace = useMemo(
    () => (showPerspectiveGuides && state.perspective.mode === 'camera' && state.perspective.grid?.alignFloor3D
      ? rulerMgr.getLinkedFloorPlace()
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showPerspectiveGuides, state.perspective.mode, state.perspective.grid?.alignFloor3D, state.boundSource?.ownerLayerId, scene3dTick],
  );
  const floorKey = floor3DPlace
    ? `${floor3DPlace.x.toFixed(4)},${floor3DPlace.z.toFixed(4)},${floor3DPlace.height.toFixed(4)},${floor3DPlace.quarter ?? 0}`
    : '';

  const perspectiveGridLines = useMemo(() => {
    if (!showPerspectiveGuides || !state.perspective.grid?.enabled) return [];
    return computePerspectiveGridLines(state.perspective, canvasWidth, canvasHeight, floor3DPlace);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPerspectiveGuides, state.perspective, canvasWidth, canvasHeight, floorKey]);

  const cameraConfig = useMemo(
    () => (state.perspective.mode === 'camera' ? normalizeCameraConfig(state.perspective.camera) : null),
    [state.perspective],
  );
  const cameraGuides = useMemo(() => {
    if (!showPerspectiveGuides || !cameraConfig) return null;
    return {
      fans: (['VP1', 'VP2', 'VP3'] as const).map((label) => ({ label, lines: cameraGuideFan(cameraConfig, label) })),
      horizon: cameraHorizonPolylines(cameraConfig),
      vps: resolveCameraVanishingPoints(cameraConfig),
      horizonAnchor: projectCameraDirection(cameraConfig, worldToCamera(cameraConfig, [0, 0, 1])),
      rollHandle: cameraRollHandle(cameraConfig),
    };
  }, [showPerspectiveGuides, cameraConfig]);

  const sampledCurvePoints = useMemo(() => {
    if (!isRulerVisible || state.mode !== 'curve') return [];
    return sampleCurveRulerPoints(state.curve, 28);
  }, [isRulerVisible, state.mode, state.curve]);

  const showPixels = pixelGridEnabled && viewportZoom >= 6;
  const showSvg = isRulerVisible || hasGuides || hasGrid || pixelGridEnabled;
  useEffect(() => {
    const el = svgRef.current;
    if (!showSvg || !el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSvgSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showSvg]);

  if (!showSvg) return null;

  // Visible area (screen px) that guide lines are clipped to; generous until the SVG is measured.
  const viewRect: ScreenRect = inflateRect(
    svgSize.w > 0 ? { minX: 0, minY: 0, maxX: svgSize.w, maxY: svgSize.h } : { minX: 0, minY: 0, maxX: 4096, maxY: 4096 },
    8,
  );
  const toSeg = (ax: number, ay: number, bx: number, by: number): Segment => [ax, ay, bx, by];

  const commitIfBound = () => {
    if (rulerMgr.state.boundSource?.editable) {
      rulerMgr.commitBoundLayerRuler();
    }
  };

  const handlePointerDown = (target: DragTarget, e: React.PointerEvent) => {
    if (
      state.mode === 'perspective' &&
      state.perspective.vpLocked &&
      (target.type === 'vp1' || target.type === 'vp2' || target.type === 'vp3' || target.type === 'horizon' ||
        target.type.startsWith('camera_'))
    ) {
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    if (target.type !== 'guide' && !canEdit) return;
    dragTargetRef.current = target;

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragTargetRef.current) return;
      const canvasPt = screenToCanvas(ev.clientX, ev.clientY);

      switch (dragTargetRef.current.type) {
        case 'symmetry_center': {
          const halfW = Math.round(canvasWidth / 2);
          const halfH = Math.round(canvasHeight / 2);
          let nextX = Math.round(canvasPt.x);
          let nextY = Math.round(canvasPt.y);
          const snapTolerance = Math.max(8, 12 / Math.max(0.25, viewportZoom));
          if (ev.shiftKey || Math.abs(nextX - halfW) <= snapTolerance) nextX = halfW;
          if (ev.shiftKey || Math.abs(nextY - halfH) <= snapTolerance) nextY = halfH;
          rulerMgr.updateSymmetry({
            centerX: nextX,
            centerY: nextY,
          });
          break;
        }
        case 'symmetry_angle': {
          const { centerX, centerY } = rulerMgr.state.symmetry;
          let deg = (Math.atan2(canvasPt.y - centerY, canvasPt.x - centerX) * 180) / Math.PI;
          deg = ((deg % 360) + 360) % 360;
          if (ev.shiftKey) deg = Math.round(deg / 15) * 15 % 360;
          else deg = Math.round(deg);
          rulerMgr.updateSymmetry({ angleDeg: deg });
          break;
        }
        case 'symmetry_array_gap': {
          const sym = rulerMgr.state.symmetry;
          const dx = Math.max(4, Math.min(4096, Math.round(Math.abs(canvasPt.x - sym.centerX))));
          const dy = Math.max(4, Math.min(4096, Math.round(Math.abs(canvasPt.y - sym.centerY))));
          if (ev.shiftKey) {
            const linked = Math.max(dx, dy);
            rulerMgr.updateSymmetry({ arrayGapX: linked, arrayGapY: linked });
          } else {
            rulerMgr.updateSymmetry({ arrayGapX: dx, arrayGapY: dy });
          }
          break;
        }
        case 'concentric_center':
          rulerMgr.updateConcentric({
            centerX: Math.round(canvasPt.x),
            centerY: Math.round(canvasPt.y),
          });
          break;
        case 'persp_ellipse_center':
          rulerMgr.updatePerspEllipse({
            centerX: Math.round(canvasPt.x),
            centerY: Math.round(canvasPt.y),
          });
          break;
        case 'persp_ellipse_angle': {
          const { centerX, centerY } = rulerMgr.state.perspEllipse;
          const deg = Math.round((Math.atan2(canvasPt.y - centerY, canvasPt.x - centerX) * 180) / Math.PI);
          rulerMgr.updatePerspEllipse({ angleDeg: deg });
          break;
        }
        case 'persp_ellipse_minor': {
          const pe = rulerMgr.state.perspEllipse;
          const rad = (pe.angleDeg * Math.PI) / 180;
          const dx = canvasPt.x - pe.centerX;
          const dy = canvasPt.y - pe.centerY;
          const minorDist = Math.abs(-dx * Math.sin(rad) + dy * Math.cos(rad));
          const refMajor = Math.max(40, (pe.stepRadius || 64) * 2);
          rulerMgr.updatePerspEllipse({ minorRatio: Math.max(0.08, Math.min(1, minorDist / refMajor)) });
          break;
        }
        case 'radial_center':
          rulerMgr.updateRadialLine({
            centerX: Math.round(canvasPt.x),
            centerY: Math.round(canvasPt.y),
          });
          break;
        case 'radial_inner_radius': {
          const { centerX, centerY } = rulerMgr.state.radialLine;
          const dist = Math.round(Math.hypot(canvasPt.x - centerX, canvasPt.y - centerY));
          rulerMgr.updateRadialLine({ innerRadius: Math.max(0, Math.min(2000, dist)) });
          break;
        }
        case 'horizon':
          rulerMgr.updatePerspective({ horizonY: Math.round(canvasPt.y) });
          break;
        case 'vp1':
          rulerMgr.updatePerspective({
            vp1: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) },
          });
          break;
        case 'vp2':
          rulerMgr.updatePerspective({
            vp2: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) },
          });
          break;
        case 'vp3':
          rulerMgr.updatePerspective({
            vp3: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) },
          });
          break;
        case 'camera_center':
          rulerMgr.updateCamera({ center: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) } });
          break;
        case 'camera_vp':
        case 'camera_horizon':
        case 'camera_roll': {
          const cam = normalizeCameraConfig(rulerMgr.state.perspective.camera);
          if (!cam) break;
          const target = dragTargetRef.current;
          if (target.type === 'camera_horizon') {
            rulerMgr.updateCamera({ pitch: Math.round(cameraPitchForHorizonPoint(cam, canvasPt) * 10) / 10 });
          } else if (target.type === 'camera_roll') {
            rulerMgr.updateCamera({ roll: Math.round(cameraRollForPoint(cam, canvasPt) * 10) / 10 });
          } else if (target.label === 'VP3') {
            rulerMgr.updateCamera({ pitch: Math.round(cameraPitchForVerticalPoint(cam, canvasPt) * 10) / 10 });
          } else {
            rulerMgr.updateCamera({ yaw: Math.round(cameraYawForPoint(cam, target.label, canvasPt) * 10) / 10 });
          }
          break;
        }
        case 'grid_origin':
          rulerMgr.updatePerspectiveGrid({
            gridOrigin: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) },
          });
          break;
        case 'curve_anchor': {
          const id = dragTargetRef.current.id;
          const existing = rulerMgr.state.curve.anchors.find((a) => a.id === id);
          if (existing) {
            const nx = Math.round(canvasPt.x);
            const ny = Math.round(canvasPt.y);
            const dx = nx - existing.x;
            const dy = ny - existing.y;
            rulerMgr.updateCurveAnchor(id, {
              x: nx,
              y: ny,
              ...(existing.handleIn ? { handleIn: { x: existing.handleIn.x + dx, y: existing.handleIn.y + dy } } : {}),
              ...(existing.handleOut ? { handleOut: { x: existing.handleOut.x + dx, y: existing.handleOut.y + dy } } : {}),
            });
          }
          break;
        }
        case 'curve_handle': {
          const { id, side } = dragTargetRef.current;
          rulerMgr.updateCurveAnchor(id, {
            [side]: { x: Math.round(canvasPt.x), y: Math.round(canvasPt.y) },
          });
          break;
        }
        case 'parallel_angle': {
          const dx = ev.clientX - dragTargetRef.current.startX;
          const dy = ev.clientY - dragTargetRef.current.startY;
          let deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
          if (deg < 0) deg += 360;
          rulerMgr.updateParallel({ angleDeg: deg });
          break;
        }
        case 'guide': {
          const current = dragTargetRef.current;
          if (Math.hypot(ev.clientX - current.startClientX, ev.clientY - current.startClientY) >= 3) {
            current.moved = true;
          }
          const found = rulerMgr.state.guides.items.find((item) => item.id === current.id);
          if (current.moved && found && !found.locked) {
            const raw = current.axis === 'x' ? canvasPt.x : canvasPt.y;
            const limit = current.axis === 'x' ? canvasWidth : canvasHeight;
            rulerMgr.updateGuide(current.id, { position: Math.max(0, Math.min(limit, Math.round(raw))) });
          }
          break;
        }
      }
    };

    const onPointerUp = () => {
      const finished = dragTargetRef.current;
      dragTargetRef.current = null;
      if (finished && finished.type === 'guide' && !finished.moved) {
        rulerMgr.toggleGuideSelected(finished.id, finished.additive);
      } else if (finished && finished.type !== 'guide') {
        commitIfBound();
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const scopeLabel = (scope: 'all_layers' | 'same_folder' | 'target_layer') =>
    scope === 'all_layers'
      ? t.rulers.scopeAllLayers
      : scope === 'same_folder'
        ? t.rulers.scopeSameFolder
        : t.rulers.scopeTargetLayer;

  const activeModeLabel = () => {
    switch (state.mode) {
      case 'symmetry':
        if (state.symmetry.mode === 'array') return t.rulers.symmetryArray;
        return state.symmetry.mode === 'bilateral'
          ? t.rulers.symmetry
          : state.symmetry.mode === '2-axis'
            ? t.rulers.quadrants
            : t.rulers.radial;
      case 'parallel':
        return t.rulers.parallel;
      case 'perspective':
        if (state.perspective.mode === 'isometric') return t.rulers.isometric;
        if (state.perspective.mode === 'camera') return t.rulers.camera;
        return `${state.perspective.mode === '1-point' ? t.rulers.point1 : state.perspective.mode === '2-point' ? t.rulers.point2 : t.rulers.point3} ${t.rulers.perspective}`;
      case 'concentric':
        return t.rulers.concentricRuler;
      case 'persp_ellipse':
        return t.rulers.perspEllipseRuler;
      case 'radial_line':
        return t.rulers.radialLine;
      case 'curve':
        return t.rulers.curveRuler;
      default:
        return '';
    }
  };

  return (
    <>
      <svg
        ref={svgRef}
        className="absolute inset-0 w-full h-full pointer-events-none z-20 select-none overflow-visible"
        data-testid="ruler-overlay-svg"
      >
        {/* 0. 方格／六角網格: one path per weight keeps a dense grid cheap */}
        {showPixels && svgSize.w > 0 && svgSize.h > 0 && (() => {
          const box = svgRef.current?.getBoundingClientRect();
          if (!box) return null;
          const corners = [screenToCanvas(box.left, box.top), screenToCanvas(box.right, box.top),
            screenToCanvas(box.left, box.bottom), screenToCanvas(box.right, box.bottom)];
          const xs = corners.map(pt => pt.x);
          const ys = corners.map(pt => pt.y);
          const left = Math.max(0, Math.floor(Math.min(...xs)));
          const top = Math.max(0, Math.floor(Math.min(...ys)));
          const right = Math.min(canvasWidth, Math.ceil(Math.max(...xs)));
          const bottom = Math.min(canvasHeight, Math.ceil(Math.max(...ys)));
          if (left >= right || top >= bottom) return null;
          const lines: GridSegment[] = [];
          for (let x = left; x <= right; x++) lines.push({ x1: x, y1: top, x2: x, y2: bottom });
          for (let y = top; y <= bottom; y++) lines.push({ x1: left, y1: y, x2: right, y2: y });
          return <path data-testid="pixel-grid" d={gridSegmentsToPath(lines, canvasToScreen)}
            fill="none" stroke="#808080" strokeOpacity={0.45} strokeWidth={1} />;
        })()}
        {hasGrid && (() => {
          const grid = state.canvasGrid;
          // screenToCanvas takes client coordinates: the overlay's own box on the page
          const box = svgSize.w > 0 && svgSize.h > 0 ? svgRef.current?.getBoundingClientRect() : undefined;
          const corners = box
            ? [screenToCanvas(box.left, box.top), screenToCanvas(box.right, box.top), screenToCanvas(box.left, box.bottom), screenToCanvas(box.right, box.bottom)]
            : [{ x: 0, y: 0 }, { x: canvasWidth, y: canvasHeight }];
          const xs = corners.map((c) => c.x);
          const ys = corners.map((c) => c.y);
          const o = canvasToScreen(0, 0);
          const e = canvasToScreen(1, 0);
          const zoom = Math.hypot(e.x - o.x, e.y - o.y) || viewportZoom;
          const geo = canvasGridGeometry(grid, canvasWidth, canvasHeight, {
            x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), zoom,
          });
          const major = gridSegmentsToPath(geo.major, canvasToScreen);
          const minor = gridSegmentsToPath(geo.minor, canvasToScreen);
          return (
            <g data-testid="canvas-grid" data-grid-kind={grid.kind} data-grid-lines={geo.major.length + geo.minor.length}>
              {minor && <path d={minor} stroke={grid.color} strokeOpacity={grid.opacity * 0.45} strokeWidth={1} fill="none" />}
              {major && <path d={major} stroke={grid.color} strokeOpacity={grid.opacity} strokeWidth={1} fill="none" />}
            </g>
          );
        })()}
        {/* 1. 對稱尺 (Symmetry Ruler) Overlay */}
        {isRulerVisible && state.mode === 'symmetry' && (() => {
          const centerScreen = canvasToScreen(state.symmetry.centerX, state.symmetry.centerY);
          const canvasTopLeft = canvasToScreen(0, 0);
          const canvasBottomRight = canvasToScreen(canvasWidth, canvasHeight);
          const extent = Math.max(
            2400,
            Math.hypot(canvasBottomRight.x - canvasTopLeft.x, canvasBottomRight.y - canvasTopLeft.y) * 1.5,
          );
          const segsByColor = new Map<string, Segment[]>();
          const pushSeg = (color: string, seg: Segment) => {
            const list = segsByColor.get(color);
            if (list) list.push(seg);
            else segsByColor.set(color, [seg]);
          };
          const pushRay = (angleRad: number, stroke = '#C084FC') => {
            const dx = Math.cos(angleRad) * extent;
            const dy = Math.sin(angleRad) * extent;
            pushSeg(stroke, toSeg(centerScreen.x - dx, centerScreen.y - dy, centerScreen.x + dx, centerScreen.y + dy));
          };

          const count = Math.max(2, Math.min(32, state.symmetry.axesCount || 2));
          const isArray = state.symmetry.mode === 'array';
          const isRadial = !isArray && (state.symmetry.mode === 'radial' || count > 2);
          const isBilateral = !isRadial && (state.symmetry.mode === 'bilateral' || count === 2);
          const isTwoAxis = !isRadial && state.symmetry.mode === '2-axis';
          const rawAngleDeg = isBilateral ? (state.symmetry.angleDeg ?? 90) : (state.symmetry.angleDeg ?? 0);
          const normalizedAngleDeg = ((Math.round(rawAngleDeg) % 360) + 360) % 360;
          const axisRad = (normalizedAngleDeg * Math.PI) / 180;
          const isAtCanvasCenter =
            Math.abs(state.symmetry.centerX - Math.round(canvasWidth / 2)) <= 1 &&
            Math.abs(state.symmetry.centerY - Math.round(canvasHeight / 2)) <= 1;

          const arrayCells: React.ReactNode[] = [];
          let arrayGapHandleScreen: { x: number; y: number } | null = null;
          if (isArray) {
            // 平鋪陣列: one dashed cell per copy, the centre handle marks the first one
            const arr = symmetryArrayLayout(state.symmetry);
            arrayGapHandleScreen = canvasToScreen(state.symmetry.centerX + arr.gapX, state.symmetry.centerY + arr.gapY);
            for (let r = 0; r < arr.rows; r++) {
              for (let c = 0; c < arr.cols; c++) {
                const a = canvasToScreen(state.symmetry.centerX + c * arr.gapX, state.symmetry.centerY + r * arr.gapY);
                const b = canvasToScreen(state.symmetry.centerX + (c + 1) * arr.gapX, state.symmetry.centerY + (r + 1) * arr.gapY);
                arrayCells.push(
                  <rect key={`${r}-${c}`} x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)} width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)}
                    fill={r === 0 && c === 0 ? '#A855F7' : 'none'} fillOpacity={0.08} stroke="#C084FC" strokeOpacity={0.7} strokeWidth={1} strokeDasharray="4 4" />,
                );
              }
            }
          } else if (isBilateral) {
            pushRay(axisRad, '#E879F9');
          } else if (isTwoAxis) {
            pushRay(axisRad + Math.PI / 2, '#C084FC');
            pushRay(axisRad, '#C084FC');
          } else if (isRadial) {
            const step = (Math.PI * 2) / count;
            for (let i = 0; i < count; i++) {
              const angle = axisRad + i * step;
              pushSeg('#A855F7', toSeg(
                centerScreen.x,
                centerScreen.y,
                centerScreen.x + Math.cos(angle) * extent,
                centerScreen.y + Math.sin(angle) * extent,
              ));
            }
          }
          const lines = [...segsByColor].map(([color, segs]) => (
            <GuidePath key={color} d={segmentsToPath(segs, viewRect)} color={color} lineStyle={lineStyle} widthScale={1.4} />
          ));

          // Rotation handle positioned 92px along the primary symmetry axis in screen space
          const rotHandleRadius = 92;
          const axisScreenPt = canvasToScreen(
            state.symmetry.centerX + Math.cos(axisRad) * 100,
            state.symmetry.centerY + Math.sin(axisRad) * 100,
          );
          const dirX = axisScreenPt.x - centerScreen.x;
          const dirY = axisScreenPt.y - centerScreen.y;
          const dirLen = Math.hypot(dirX, dirY) || 1;
          const rotHandle = {
            x: centerScreen.x + (dirX / dirLen) * rotHandleRadius,
            y: centerScreen.y + (dirY / dirLen) * rotHandleRadius,
          };

          const snapCenterAction = (e: React.PointerEvent) => {
            e.stopPropagation();
            e.preventDefault();
            if (!canEdit) return;
            rulerMgr.updateSymmetry({
              centerX: Math.round(canvasWidth / 2),
              centerY: Math.round(canvasHeight / 2),
            });
          };
          const stepAxesAction = (delta: number) => (e: React.PointerEvent) => {
            e.stopPropagation();
            e.preventDefault();
            if (!canEdit) return;
            const next = Math.max(2, Math.min(32, count + delta));
            rulerMgr.updateSymmetry({
              axesCount: next,
              mode: next === 2 && !state.symmetry.kaleidoscope ? 'bilateral' : 'radial',
            });
          };
          const toggleKaleidoscopeAction = (e: React.PointerEvent) => {
            e.stopPropagation();
            e.preventDefault();
            if (!canEdit) return;
            rulerMgr.updateSymmetry({
              kaleidoscope: !state.symmetry.kaleidoscope,
              mode: isBilateral ? 'radial' : state.symmetry.mode,
            });
          };

          const pillWidth = isArray ? 176 : 238;
          const visibleW = svgSize.w > 0 ? svgSize.w : 1280;
          const visibleH = svgSize.h > 0 ? svgSize.h : 800;
          const rawPillX = centerScreen.x + 20;
          const maxPillX = Math.max(8, visibleW - pillWidth - 8);
          const pillClamped = rawPillX > maxPillX;
          const pillX = Math.max(8, Math.min(maxPillX, pillClamped ? centerScreen.x - pillWidth / 2 : rawPillX));
          const pillY = pillClamped
            ? Math.max(28, centerScreen.y - 36)
            : Math.max(20, Math.min(visibleH - 20, centerScreen.y - 14));

          return (
            <g>
              {arrayCells}
              {lines}
              {/* On-canvas rotation angle handle for bilateral / 2-axis / radial / kaleidoscope */}
              {!isArray && canEdit && (
                <g>
                  <line
                    x1={centerScreen.x}
                    y1={centerScreen.y}
                    x2={rotHandle.x}
                    y2={rotHandle.y}
                    stroke="#F0ABFC"
                    strokeOpacity="0.7"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                  />
                  <circle
                    cx={rotHandle.x}
                    cy={rotHandle.y}
                    r={11}
                    fill="#1E1B4B"
                    fillOpacity="0.92"
                    stroke="#38BDF8"
                    strokeWidth="2"
                    data-testid="ruler-symmetry-angle-handle"
                    className="pointer-events-auto cursor-grab"
                    onPointerDown={(e) => handlePointerDown({ type: 'symmetry_angle' }, e)}
                  />
                  <circle cx={rotHandle.x} cy={rotHandle.y} r={3} fill="#38BDF8" className="pointer-events-none" />
                </g>
              )}
              {/* On-canvas tile gap handle for array symmetry */}
              {isArray && arrayGapHandleScreen && canEdit && (
                <g>
                  <rect
                    x={arrayGapHandleScreen.x - 8}
                    y={arrayGapHandleScreen.y - 8}
                    width={16}
                    height={16}
                    rx={4}
                    fill="#1E1B4B"
                    fillOpacity="0.92"
                    stroke="#38BDF8"
                    strokeWidth="2"
                    data-testid="ruler-symmetry-array-gap-handle"
                    className="pointer-events-auto cursor-nwse-resize"
                    onPointerDown={(e) => handlePointerDown({ type: 'symmetry_array_gap' }, e)}
                  />
                </g>
              )}
              {/* Center pivot drag handle */}
              <circle
                cx={centerScreen.x}
                cy={centerScreen.y}
                r={14}
                fill="#7C3AED"
                fillOpacity="0.45"
                stroke={isAtCanvasCenter ? '#34D399' : '#E879F9'}
                strokeWidth="2.5"
                data-testid="ruler-symmetry-center-handle"
                className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'symmetry_center' }, e)}
              />
              <circle cx={centerScreen.x} cy={centerScreen.y} r={4} fill="#FFFFFF" className="pointer-events-none" />
              {/* Interactive HUD pill (clamped inside viewport on narrow mobile screens) */}
              <g transform={`translate(${pillX}, ${pillY})`}>
                <rect
                  x="0"
                  y="-12"
                  width={pillWidth}
                  height="24"
                  rx="6"
                  fill="#1E1B4B"
                  fillOpacity="0.92"
                  stroke="#A855F7"
                  strokeWidth="1"
                />
                <text x="8" y="4" fill="#F0ABFC" fontSize="10" fontWeight="bold" className="pointer-events-none select-none">
                  {isArray
                    ? `${t.rulers.symmetryArray} (${symmetryArrayLayout(state.symmetry).cols}×${symmetryArrayLayout(state.symmetry).rows})`
                    : state.symmetry.mode === 'bilateral'
                    ? `${t.rulers.symmetry} ${normalizedAngleDeg}°`
                    : state.symmetry.mode === '2-axis'
                      ? `${t.rulers.quadrants} ${normalizedAngleDeg}°`
                      : `${state.symmetry.kaleidoscope ? t.rulers.kaleidoscopeShort : t.rulers.radial} ${count} · ${normalizedAngleDeg}°`}
                </text>
                {canEdit && !isArray && (
                  <>
                    <g
                      data-testid="ruler-symmetry-axes-dec"
                      className="pointer-events-auto cursor-pointer"
                      onPointerDown={stepAxesAction(-1)}
                    >
                      <rect x="128" y="-9" width="20" height="18" rx="4" fill="#312E81" stroke="#818CF8" strokeWidth="1" />
                      <text x="138" y="4" textAnchor="middle" fill="#E0E7FF" fontSize="12" fontWeight="bold">−</text>
                    </g>
                    <g
                      data-testid="ruler-symmetry-axes-inc"
                      className="pointer-events-auto cursor-pointer"
                      onPointerDown={stepAxesAction(1)}
                    >
                      <rect x="151" y="-9" width="20" height="18" rx="4" fill="#312E81" stroke="#818CF8" strokeWidth="1" />
                      <text x="161" y="4" textAnchor="middle" fill="#E0E7FF" fontSize="12" fontWeight="bold">+</text>
                    </g>
                    <g
                      data-testid="ruler-symmetry-kaleidoscope-toggle"
                      className="pointer-events-auto cursor-pointer"
                      onPointerDown={toggleKaleidoscopeAction}
                    >
                      <rect
                        x="174"
                        y="-9"
                        width="24"
                        height="18"
                        rx="4"
                        fill={state.symmetry.kaleidoscope ? '#7C3AED' : '#312E81'}
                        stroke={state.symmetry.kaleidoscope ? '#E879F9' : '#818CF8'}
                        strokeWidth="1"
                      />
                      <text x="186" y="4" textAnchor="middle" fill="#FFFFFF" fontSize="10" fontWeight="bold">✦</text>
                    </g>
                    <g
                      data-testid="ruler-symmetry-snap-center"
                      className="pointer-events-auto cursor-pointer"
                      onPointerDown={snapCenterAction}
                    >
                      <rect
                        x="201"
                        y="-9"
                        width="32"
                        height="18"
                        rx="4"
                        fill={isAtCanvasCenter ? '#065F46' : '#312E81'}
                        stroke={isAtCanvasCenter ? '#34D399' : '#818CF8'}
                        strokeWidth="1"
                      />
                      <text x="217" y="4" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontWeight="bold">⌖</text>
                    </g>
                  </>
                )}
                {canEdit && isArray && (
                  <g
                    data-testid="ruler-symmetry-snap-center"
                    className="pointer-events-auto cursor-pointer"
                    onPointerDown={snapCenterAction}
                  >
                    <rect
                      x="140"
                      y="-9"
                      width="32"
                      height="18"
                      rx="4"
                      fill={isAtCanvasCenter ? '#065F46' : '#312E81'}
                      stroke={isAtCanvasCenter ? '#34D399' : '#818CF8'}
                      strokeWidth="1"
                    />
                    <text x="156" y="4" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontWeight="bold">⌖</text>
                  </g>
                )}
              </g>
            </g>
          );
        })()}

        {/* 2. 透視尺 (Perspective Ruler) + 2D 透視空間網格 (XY/XZ/YZ) / Isometric 30° Overlay */}
        {showPerspectiveGuides && (() => {
          const { mode, horizonY, vp1, vp2, vp3, grid, vpLocked } = state.perspective;
          const isIsometric = mode === 'isometric';
          const canDragVp = canEdit && !vpLocked;
          const sHorizonL = canvasToScreen(-canvasWidth * 2, horizonY);
          const sHorizonR = canvasToScreen(canvasWidth * 3, horizonY);
          const sHorizonHandle = canvasToScreen(canvasWidth * 0.5, horizonY);
          const sVP1 = canvasToScreen(vp1.x, vp1.y);
          const sVP2 = canvasToScreen(vp2.x, vp2.y);
          const sVP3 = canvasToScreen(vp3.x, vp3.y);
          const gridOrigin = grid?.gridOrigin ?? {
            x: Math.round(canvasWidth / 2),
            y: Math.round(isIsometric ? canvasHeight / 2 : Math.min(canvasHeight * 0.85, horizonY + Math.max(120, canvasHeight * 0.25))),
          };
          const sGridOrigin = canvasToScreen(gridOrigin.x, gridOrigin.y);
          const gridOpacity = grid?.opacity ?? 0.35;

          const rayLength = Math.hypot(viewRect.maxX - viewRect.minX, viewRect.maxY - viewRect.minY) + 64;
          const raysPath = (vpScreen: { x: number; y: number }) => {
            const segs: Segment[] = [];
            const numRays = 8;
            for (let i = -numRays; i < numRays; i++) {
              const angle = (i * Math.PI) / (numRays * 2);
              const dx = Math.cos(angle) * rayLength;
              const dy = Math.sin(angle) * rayLength;
              segs.push(toSeg(vpScreen.x - dx, vpScreen.y - dy, vpScreen.x + dx, vpScreen.y + dy));
            }
            return segmentsToPath(segs, viewRect);
          };
          const gridEmphasis = (gridOpacity / DEFAULT_RULER_LINE_STYLE.opacity) * 1.4;
          const gridPaths = (['xy', 'xz', 'yz'] as const).map((plane) => {
            const segs: Segment[] = [];
            for (const line of perspectiveGridLines) {
              if (line.plane !== plane) continue;
              const p1 = canvasToScreen(line.x1, line.y1);
              const p2 = canvasToScreen(line.x2, line.y2);
              segs.push(toSeg(p1.x, p1.y, p2.x, p2.y));
            }
            return { plane, d: segmentsToPath(segs, viewRect) };
          });

          if (mode === 'camera' && cameraConfig && cameraGuides) {
            const vpColors = { VP1: '#38BDF8', VP2: '#FB7185', VP3: '#34D399' } as const;
            const toPath = (lines: { x: number; y: number }[][]) =>
              polylinesToPath(lines.map((line) => line.map((pt) => canvasToScreen(pt.x, pt.y))), viewRect);
            const sCenter = canvasToScreen(cameraConfig.center.x, cameraConfig.center.y);
            const sRoll = canvasToScreen(cameraGuides.rollHandle.x, cameraGuides.rollHandle.y);
            const sHorizon = cameraGuides.horizonAnchor ? canvasToScreen(cameraGuides.horizonAnchor.x, cameraGuides.horizonAnchor.y) : null;
            const handleClass = canDragVp ? 'pointer-events-auto cursor-move touch-none' : '';
            return (
              <g data-testid="camera-ruler-overlay">
                {grid?.enabled && perspectiveGridLines.length > 0 && (
                  <g data-testid="perspective-grid-lines">
                    {gridPaths.map(({ plane, d }) => (
                      <GuidePath key={plane} d={d} color={GRID_PLANE_COLORS[plane]} lineStyle={lineStyle} emphasis={gridEmphasis} testId={`perspective-grid-${plane}`} />
                    ))}
                  </g>
                )}
                {cameraGuides.fans.map(({ label, lines }) => (
                  <GuidePath key={label} d={toPath(lines)} color={vpColors[label]} lineStyle={lineStyle} emphasis={0.45} testId={`camera-rays-${label.toLowerCase()}`} />
                ))}
                <GuidePath
                  d={toPath(cameraGuides.horizon)}
                  color="#06B6D4"
                  lineStyle={lineStyle}
                  emphasis={vpLocked ? 0.75 : 1.2}
                  widthScale={1.6}
                  dash={vpLocked ? '6 4' : undefined}
                  testId="camera-horizon"
                />
                {sHorizon && (
                  <g
                    data-testid="camera-horizon-handle"
                    transform={`translate(${sHorizon.x + 18}, ${sHorizon.y - 8})`}
                    className={handleClass}
                    onPointerDown={canDragVp ? (event) => handlePointerDown({ type: 'camera_horizon' }, event) : undefined}
                  >
                    <rect x="0" y="-12" width="128" height="18" rx="3" fill="#083344" fillOpacity="0.82" stroke="#06B6D4" strokeWidth="1" />
                    <text x="6" y="0" fill="#67E8F9" fontSize="10" fontFamily="sans-serif" fontWeight="bold">
                      {vpLocked ? `🔒 ${t.rulers.horizonEyeLevel}` : t.rulers.horizonEyeLevel}
                    </text>
                  </g>
                )}
                {(grid?.enabled) && (
                  <g
                    data-testid="perspective-grid-origin"
                    className={canEdit ? 'pointer-events-auto cursor-move touch-none' : ''}
                    onPointerDown={(e) => handlePointerDown({ type: 'grid_origin' }, e)}
                  >
                    <polygon
                      points={`${sGridOrigin.x},${sGridOrigin.y - 9} ${sGridOrigin.x + 9},${sGridOrigin.y} ${sGridOrigin.x},${sGridOrigin.y + 9} ${sGridOrigin.x - 9},${sGridOrigin.y}`}
                      fill="#065F46"
                      fillOpacity="0.72"
                      stroke="#34D399"
                      strokeWidth="2"
                    />
                    <circle cx={sGridOrigin.x} cy={sGridOrigin.y} r={2.5} fill="#FFFFFF" />
                  </g>
                )}
                {cameraGuides.vps.map((vp) => {
                  const color = vpColors[vp.label];
                  const marks: React.ReactNode[] = [];
                  if (vp.opposite) {
                    const so = canvasToScreen(vp.opposite.x, vp.opposite.y);
                    marks.push(<circle key="o" cx={so.x} cy={so.y} r={4} fill="#FFFFFF" stroke={color} strokeWidth="1.5" />);
                  }
                  if (vp.point) {
                    const sp = canvasToScreen(vp.point.x, vp.point.y);
                    marks.push(
                      <circle
                        key="h"
                        data-testid={`camera-${vp.label.toLowerCase()}-handle`}
                        cx={sp.x}
                        cy={sp.y}
                        r={12}
                        fill={color}
                        fillOpacity={vpLocked ? '0.2' : '0.4'}
                        stroke={color}
                        strokeWidth="2"
                        strokeDasharray={vpLocked ? '3 3' : undefined}
                        className={canDragVp ? 'pointer-events-auto cursor-move' : ''}
                        onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'camera_vp', label: vp.label }, e) : undefined}
                      />,
                      <circle key="d" cx={sp.x} cy={sp.y} r={4} fill="#FFFFFF" />,
                      <text key="t" x={sp.x + 12} y={sp.y - 8} fill={color} fontSize="11" fontWeight="bold">
                        {vpLocked ? `🔒 ${vp.label.replace('VP', 'VP ')}` : vp.label.replace('VP', 'VP ')}
                      </text>,
                    );
                  }
                  return <g key={vp.label}>{marks}</g>;
                })}
                <line x1={sCenter.x} y1={sCenter.y} x2={sRoll.x} y2={sRoll.y} stroke="#FBBF24" strokeOpacity="0.6" strokeWidth="1.5" strokeDasharray="4 3" />
                <circle
                  data-testid="camera-roll-handle"
                  cx={sRoll.x}
                  cy={sRoll.y}
                  r={9}
                  fill="#B45309"
                  fillOpacity={vpLocked ? '0.2' : '0.45'}
                  stroke="#FBBF24"
                  strokeWidth="2"
                  className={canDragVp ? 'pointer-events-auto cursor-grab' : ''}
                  onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'camera_roll' }, e) : undefined}
                />
                <circle
                  data-testid="camera-center-handle"
                  cx={sCenter.x}
                  cy={sCenter.y}
                  r={12}
                  fill="#B45309"
                  fillOpacity={vpLocked ? '0.2' : '0.45'}
                  stroke="#FBBF24"
                  strokeWidth="2"
                  strokeDasharray={vpLocked ? '3 3' : undefined}
                  className={canDragVp ? 'pointer-events-auto cursor-move' : ''}
                  onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'camera_center' }, e) : undefined}
                />
                <circle cx={sCenter.x} cy={sCenter.y} r={4} fill="#FFFFFF" />
                <text x={sCenter.x + 16} y={sCenter.y + 22} fill="#FDE68A" fontSize="11" fontWeight="bold">
                  {`${vpLocked ? '🔒 ' : ''}FOV ${Math.round(cameraConfig.fov)}°${Math.round(cameraConfig.roll) !== 0 ? ` · ${Math.round(cameraConfig.roll)}°` : ''}`}
                </text>
              </g>
            );
          }

          return (
            <g>
              {/* 2D Perspective Spatial Grid (XY / XZ / YZ) */}
              {grid?.enabled && perspectiveGridLines.length > 0 && (
                <g data-testid="perspective-grid-lines">
                  {gridPaths.map(({ plane, d }) => (
                    <GuidePath
                      key={plane}
                      d={d}
                      color={GRID_PLANE_COLORS[plane]}
                      lineStyle={lineStyle}
                      emphasis={gridEmphasis}
                      testId={`perspective-grid-${plane}`}
                    />
                  ))}
                </g>
              )}

              {/* Isometric 30° Reference Axes when Grid is Off */}
              {isIsometric && !grid?.enabled && (() => {
                const cos30 = Math.cos(Math.PI / 6);
                const sin30 = Math.sin(Math.PI / 6);
                const span = Math.max(canvasWidth, canvasHeight) * 2;
                const axis = (dx: number, dy: number) => {
                  const p1 = canvasToScreen(gridOrigin.x - dx * span, gridOrigin.y - dy * span);
                  const p2 = canvasToScreen(gridOrigin.x + dx * span, gridOrigin.y + dy * span);
                  return segmentsToPath([toSeg(p1.x, p1.y, p2.x, p2.y)], viewRect);
                };
                return (
                  <g>
                    <GuidePath d={axis(cos30, sin30)} color="#38BDF8" lineStyle={lineStyle} emphasis={0.8} />
                    <GuidePath d={axis(cos30, -sin30)} color="#FB7185" lineStyle={lineStyle} emphasis={0.8} />
                    <GuidePath d={axis(0, 1)} color="#34D399" lineStyle={lineStyle} emphasis={0.8} />
                  </g>
                );
              })()}

              {/* Horizon Line (non-isometric modes) */}
              {!isIsometric && (
                <>
                  {/* Rays */}
                  <GuidePath d={raysPath(sVP1)} color="#38BDF8" lineStyle={lineStyle} emphasis={0.45} testId="perspective-rays-vp1" />
                  {(mode === '2-point' || mode === '3-point') && (
                    <GuidePath d={raysPath(sVP2)} color="#F43F5E" lineStyle={lineStyle} emphasis={0.45} testId="perspective-rays-vp2" />
                  )}
                  {mode === '3-point' && (
                    <GuidePath d={raysPath(sVP3)} color="#10B981" lineStyle={lineStyle} emphasis={0.45} testId="perspective-rays-vp3" />
                  )}

                  <GuidePath
                    d={segmentsToPath([toSeg(sHorizonL.x, sHorizonL.y, sHorizonR.x, sHorizonR.y)], viewRect)}
                    color="#06B6D4"
                    lineStyle={lineStyle}
                    emphasis={vpLocked ? 0.75 : 1.2}
                    widthScale={1.6}
                    dash={vpLocked ? '6 4' : undefined}
                    testId="perspective-horizon"
                  />
                  <g
                    transform={`translate(${sHorizonHandle.x + 18}, ${sHorizonHandle.y - 8})`}
                    className={canDragVp ? 'pointer-events-auto cursor-move touch-none' : ''}
                    onPointerDown={canDragVp ? (event) => handlePointerDown({ type: 'horizon' }, event) : undefined}
                  >
                    <rect
                      x="0"
                      y="-12"
                      width="128"
                      height="18"
                      rx="3"
                      fill="#083344"
                      fillOpacity="0.82"
                      stroke="#06B6D4"
                      strokeWidth="1"
                    />
                    <text x="6" y="0" fill="#67E8F9" fontSize="10" fontFamily="sans-serif" fontWeight="bold">
                      {vpLocked ? `🔒 ${t.rulers.horizonEyeLevel}` : t.rulers.horizonEyeLevel}
                    </text>
                  </g>
                </>
              )}

              {/* Grid Origin Handle */}
              {(grid?.enabled || isIsometric) && (
                <g
                  data-testid="perspective-grid-origin"
                  className={canEdit ? 'pointer-events-auto cursor-move touch-none' : ''}
                  onPointerDown={(e) => handlePointerDown({ type: 'grid_origin' }, e)}
                >
                  <polygon
                    points={`${sGridOrigin.x},${sGridOrigin.y - 9} ${sGridOrigin.x + 9},${sGridOrigin.y} ${sGridOrigin.x},${sGridOrigin.y + 9} ${sGridOrigin.x - 9},${sGridOrigin.y}`}
                    fill="#065F46"
                    fillOpacity="0.72"
                    stroke="#34D399"
                    strokeWidth="2"
                  />
                  <circle cx={sGridOrigin.x} cy={sGridOrigin.y} r={2.5} fill="#FFFFFF" />
                </g>
              )}

              {/* VP1 Handle */}
              {!isIsometric && (
                <>
                  <circle
                    cx={sVP1.x}
                    cy={sVP1.y}
                    r={12}
                    fill="#0284C7"
                    fillOpacity={vpLocked ? '0.2' : '0.4'}
                    stroke="#38BDF8"
                    strokeWidth="2"
                    strokeDasharray={vpLocked ? '3 3' : undefined}
                    className={canDragVp ? 'pointer-events-auto cursor-move' : ''}
                    onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'vp1' }, e) : undefined}
                  />
                  <circle cx={sVP1.x} cy={sVP1.y} r={4} fill="#FFFFFF" />
                  <text x={sVP1.x + 12} y={sVP1.y - 8} fill="#38BDF8" fontSize="11" fontWeight="bold">
                    {vpLocked ? '🔒 VP 1' : 'VP 1'}
                  </text>
                </>
              )}

              {/* VP2 Handle */}
              {(mode === '2-point' || mode === '3-point') && (
                <>
                  <circle
                    cx={sVP2.x}
                    cy={sVP2.y}
                    r={12}
                    fill="#E11D48"
                    fillOpacity={vpLocked ? '0.2' : '0.4'}
                    stroke="#FB7185"
                    strokeWidth="2"
                    strokeDasharray={vpLocked ? '3 3' : undefined}
                    className={canDragVp ? 'pointer-events-auto cursor-move' : ''}
                    onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'vp2' }, e) : undefined}
                  />
                  <circle cx={sVP2.x} cy={sVP2.y} r={4} fill="#FFFFFF" />
                  <text x={sVP2.x + 12} y={sVP2.y - 8} fill="#FB7185" fontSize="11" fontWeight="bold">
                    {vpLocked ? '🔒 VP 2' : 'VP 2'}
                  </text>
                </>
              )}

              {/* VP3 Handle */}
              {mode === '3-point' && (
                <>
                  <circle
                    cx={sVP3.x}
                    cy={sVP3.y}
                    r={12}
                    fill="#059669"
                    fillOpacity={vpLocked ? '0.2' : '0.4'}
                    stroke="#34D399"
                    strokeWidth="2"
                    strokeDasharray={vpLocked ? '3 3' : undefined}
                    className={canDragVp ? 'pointer-events-auto cursor-move' : ''}
                    onPointerDown={canDragVp ? (e) => handlePointerDown({ type: 'vp3' }, e) : undefined}
                  />
                  <circle cx={sVP3.x} cy={sVP3.y} r={4} fill="#FFFFFF" />
                  <text x={sVP3.x + 12} y={sVP3.y - 8} fill="#34D399" fontSize="11" fontWeight="bold">
                    {vpLocked ? `🔒 ${t.rulers.vp3Label}` : t.rulers.vp3Label}
                  </text>
                </>
              )}
            </g>
          );
        })()}

        {/* 3. 平行線尺規 (Parallel Ruler) Overlay */}
        {isRulerVisible && state.mode === 'parallel' && (() => {
          const rad = (state.parallel.angleDeg * Math.PI) / 180;
          const center = canvasToScreen(canvasWidth / 2, canvasHeight / 2);
          const ux = Math.cos(rad);
          const uy = Math.sin(rad);
          const perpX = -uy;
          const perpY = ux;
          const minorSegs: Segment[] = [];
          let mainSeg: Segment | null = null;
          // Enough lines to cover the view at any zoom, at least 60 canvas px apart on screen.
          const gap = Math.max(60 * viewportZoom, 12);
          const reach = Math.hypot(viewRect.maxX - viewRect.minX, viewRect.maxY - viewRect.minY) + Math.hypot(center.x, center.y);
          const half = Math.min(200, Math.ceil(reach / gap));
          for (let i = -half; i <= half; i++) {
            const ox = center.x + perpX * i * gap;
            const oy = center.y + perpY * i * gap;
            const seg = toSeg(ox - ux * reach, oy - uy * reach, ox + ux * reach, oy + uy * reach);
            if (i === 0) mainSeg = seg;
            else minorSegs.push(seg);
          }
          const lines = (
            <>
              <GuidePath d={segmentsToPath(minorSegs, viewRect)} color="#34D399" lineStyle={lineStyle} emphasis={0.5} />
              <GuidePath d={mainSeg ? segmentsToPath([mainSeg], viewRect) : ''} color="#34D399" lineStyle={lineStyle} widthScale={1.6} />
            </>
          );

          const handleDist = 80;
          const hx = center.x + ux * handleDist;
          const hy = center.y + uy * handleDist;

          return (
            <g>
              {lines}
              <line x1={center.x} y1={center.y} x2={hx} y2={hy} stroke="#10B981" strokeWidth="2.5" />
              <circle cx={center.x} cy={center.y} r={5} fill="#10B981" />
              <circle
                cx={hx}
                cy={hy}
                r={10}
                fill="#065F46"
                fillOpacity="0.6"
                stroke="#34D399"
                strokeWidth="2"
                className={canEdit ? 'pointer-events-auto cursor-grab' : ''}
                onPointerDown={(e) =>
                  handlePointerDown(
                    { type: 'parallel_angle', startX: center.x, startY: center.y, startAngle: state.parallel.angleDeg },
                    e,
                  )
                }
              />
              <text x={hx + 14} y={hy + 4} fill="#34D399" fontSize="11" fontWeight="bold">
                {t.rulers.parallelAngleShort}: {state.parallel.angleDeg}°
              </text>
            </g>
          );
        })()}

        {/* 4. 同心圓尺規 (Concentric Ruler) Overlay */}
        {isRulerVisible && state.mode === 'concentric' && (() => {
          const center = canvasToScreen(state.concentric.centerX, state.concentric.centerY);
          const step = (state.concentric.stepRadius || 50) * viewportZoom;
          let circlesD = '';
          if (step > 0.5) {
            for (let i = 1; i <= 20; i++) {
              const r = i * step;
              if (circleTouchesRect(center.x, center.y, r, viewRect)) circlesD += circlePath(center.x, center.y, r);
            }
          }
          const circles = <GuidePath d={circlesD} color="#FACC15" lineStyle={lineStyle} emphasis={0.6} />;

          return (
            <g>
              {circles}
              <circle
                cx={center.x}
                cy={center.y}
                r={12}
                fill="#A16207"
                fillOpacity="0.4"
                stroke="#FACC15"
                strokeWidth="2"
                className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'concentric_center' }, e)}
              />
              <circle cx={center.x} cy={center.y} r={3} fill="#FFFFFF" />
              <text x={center.x + 16} y={center.y - 8} fill="#FACC15" fontSize="11" fontWeight="bold">
                {t.rulers.concentricCenterLabel}
              </text>
            </g>
          );
        })()}

        {/* 4.5 透視橢圓尺規 (Perspective Ellipse Ruler) Overlay */}
        {isRulerVisible && state.mode === 'persp_ellipse' && (() => {
          const pe = state.perspEllipse;
          const center = canvasToScreen(pe.centerX, pe.centerY);
          const stepCanvas = pe.stepRadius || 64;
          const step = stepCanvas * viewportZoom;

          if (isPerspEllipseSnapped) {
            const plane = pe.plane ?? 'ground';
            const planeLabel = plane === 'ground'
              ? t.rulers.perspEllipsePlaneGround
              : plane === 'left'
                ? t.rulers.perspEllipsePlaneLeft
                : t.rulers.perspEllipsePlaneRight;
            const ringSizes = [1, 2, 3, 4].map((n) => n * stepCanvas * 2);
            return (
              <g data-testid="persp-ellipse-ruler-overlay" data-persp-ellipse-mode="plane" data-persp-ellipse-plane={plane}>
                {ringSizes.map((size, idx) => {
                  const quad = perspectivePlaneEllipseQuad(state.perspective, plane, { x: pe.centerX, y: pe.centerY }, size);
                  if (!quad) return null;
                  const { points, tangents } = perspectiveInscribedEllipse(quad, 72);
                  const screenPts = points.map((p) => canvasToScreen(p.x, p.y));
                  const screenQuad = quad.map((p) => canvasToScreen(p.x, p.y));
                  const screenTangents = tangents.map((p) => canvasToScreen(p.x, p.y));
                  const ellipsePath = `M ${screenPts.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' L ')} Z`;
                  const quadPath = `M ${screenQuad.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' L ')} Z`;
                  const isMain = idx === 1;
                  return (
                    <g key={size}>
                      <path
                        d={ellipsePath}
                        fill="none"
                        stroke="#38BDF8"
                        strokeOpacity={isMain ? 0.9 : 0.45}
                        strokeWidth={isMain ? 1.6 : 1}
                        strokeDasharray={isMain ? undefined : '4 4'}
                      />
                      {pe.showTangentBox !== false && isMain && (
                        <>
                          <path
                            d={quadPath}
                            fill="none"
                            stroke="#7DD3FC"
                            strokeOpacity={0.55}
                            strokeWidth={1}
                            strokeDasharray="3 3"
                          />
                          <line x1={screenTangents[0].x} y1={screenTangents[0].y} x2={screenTangents[2].x} y2={screenTangents[2].y} stroke="#38BDF8" strokeOpacity={0.65} strokeWidth={1} />
                          <line x1={screenTangents[1].x} y1={screenTangents[1].y} x2={screenTangents[3].x} y2={screenTangents[3].y} stroke="#A78BFA" strokeOpacity={0.7} strokeWidth={1} />
                          {screenTangents.map((tp, ti) => (
                            <circle key={ti} cx={tp.x} cy={tp.y} r={3} fill="#38BDF8" fillOpacity={0.85} />
                          ))}
                        </>
                      )}
                    </g>
                  );
                })}
                <circle
                  cx={center.x}
                  cy={center.y}
                  r={11}
                  fill="#0369A1"
                  fillOpacity="0.4"
                  stroke="#38BDF8"
                  strokeWidth="2"
                  className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                  onPointerDown={(e) => handlePointerDown({ type: 'persp_ellipse_center' }, e)}
                />
                <circle cx={center.x} cy={center.y} r={3} fill="#FFFFFF" />
                <g transform={`translate(${center.x + 14}, ${center.y + 20})`}>
                  <rect x={-4} y={-11} width={Math.max(120, (t.rulers.perspEllipseRuler.length + planeLabel.length + 3) * 6.4)} height={17} rx={4} fill="#0F172A" fillOpacity={0.86} stroke="#38BDF8" strokeOpacity={0.5} strokeWidth={0.8} />
                  <text x={2} y={1} fill="#7DD3FC" fontSize="10.5" fontWeight="bold">
                    {t.rulers.perspEllipseRuler} · {planeLabel}
                  </text>
                </g>
              </g>
            );
          }

          const ratio = Math.max(0.08, Math.min(1, pe.minorRatio || 0.45));
          const screenAngle = pe.angleDeg + (snap.rotation * 180) / Math.PI;
          const rad = (screenAngle * Math.PI) / 180;
          const handleR = Math.max(48, step * 2);
          const majorHandle = { x: center.x + Math.cos(rad) * handleR, y: center.y + Math.sin(rad) * handleR };
          const minorHandle = {
            x: center.x - Math.sin(rad) * handleR * ratio,
            y: center.y + Math.cos(rad) * handleR * ratio,
          };
          const boxR = handleR;
          const boxMinor = boxR * ratio;

          return (
            <g data-testid="persp-ellipse-ruler-overlay">
              <g transform={`translate(${center.x} ${center.y}) rotate(${screenAngle})`}>
                {step > 1 && Array.from({ length: 12 }, (_, idx) => {
                  const rx = (idx + 1) * step;
                  const ry = rx * ratio;
                  return (
                    <ellipse
                      key={idx}
                      cx={0}
                      cy={0}
                      rx={rx}
                      ry={ry}
                      fill="none"
                      stroke="#38BDF8"
                      strokeOpacity={idx === 1 ? 0.85 : 0.42}
                      strokeWidth={idx === 1 ? 1.5 : 1}
                      strokeDasharray={idx === 1 ? undefined : '4 4'}
                    />
                  );
                })}
                {pe.showTangentBox !== false && (
                  <>
                    <rect
                      x={-boxR}
                      y={-boxMinor}
                      width={boxR * 2}
                      height={boxMinor * 2}
                      fill="none"
                      stroke="#7DD3FC"
                      strokeOpacity={0.45}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <line x1={-boxR * 1.15} y1={0} x2={boxR * 1.15} y2={0} stroke="#38BDF8" strokeOpacity={0.7} strokeWidth={1.1} />
                    <line x1={0} y1={-boxMinor * 1.25} x2={0} y2={boxMinor * 1.25} stroke="#A78BFA" strokeOpacity={0.75} strokeWidth={1.1} />
                  </>
                )}
              </g>
              <circle
                cx={center.x}
                cy={center.y}
                r={11}
                fill="#0369A1"
                fillOpacity="0.4"
                stroke="#38BDF8"
                strokeWidth="2"
                className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'persp_ellipse_center' }, e)}
              />
              <circle cx={center.x} cy={center.y} r={3} fill="#FFFFFF" />
              <circle
                cx={majorHandle.x}
                cy={majorHandle.y}
                r={7}
                fill="#0284C7"
                stroke="#E0F2FE"
                strokeWidth="1.8"
                className={canEdit ? 'pointer-events-auto cursor-grab' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'persp_ellipse_angle' }, e)}
              />
              <circle
                cx={minorHandle.x}
                cy={minorHandle.y}
                r={6.5}
                fill="#7C3AED"
                stroke="#EDE9FE"
                strokeWidth="1.8"
                className={canEdit ? 'pointer-events-auto cursor-ns-resize' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'persp_ellipse_minor' }, e)}
              />
              <text x={center.x + 15} y={center.y - 10} fill="#7DD3FC" fontSize="11" fontWeight="bold">
                {t.rulers.perspEllipseRuler} ({Math.round(pe.angleDeg)}° · {Math.round(ratio * 100)}%)
              </text>
            </g>
          );
        })()}

        {/* 5. 集中線／放射狀尺規 (Radial Line Ruler) Overlay */}
        {isRulerVisible && state.mode === 'radial_line' && (() => {
          const center = canvasToScreen(state.radialLine.centerX, state.radialLine.centerY);
          const rayCount = Math.max(4, Math.min(72, Math.floor(state.radialLine.rayCount ?? 24)));
          const innerRadiusCanvas = Math.max(0, state.radialLine.innerRadius ?? 0);
          const innerRadiusScreen = innerRadiusCanvas * viewportZoom;
          const extent = Math.hypot(viewRect.maxX - viewRect.minX, viewRect.maxY - viewRect.minY) +
            Math.hypot(center.x, center.y);
          const majorSegs: Segment[] = [];
          const minorSegs: Segment[] = [];
          for (let i = 0; i < rayCount; i++) {
            const angle = (i * Math.PI * 2) / rayCount;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const startR = innerRadiusScreen > 0 ? innerRadiusScreen : 16;
            (i % 4 === 0 ? majorSegs : minorSegs).push(
              toSeg(center.x + cos * startR, center.y + sin * startR, center.x + cos * extent, center.y + sin * extent),
            );
          }
          const rays = (
            <>
              <GuidePath d={segmentsToPath(minorSegs, viewRect)} color="#FB7185" lineStyle={lineStyle} emphasis={0.55} />
              <GuidePath d={segmentsToPath(majorSegs, viewRect)} color="#FB7185" lineStyle={lineStyle} emphasis={0.9} widthScale={1.3} />
            </>
          );

          const radiusHandleX = center.x + Math.max(28, innerRadiusScreen);
          const radiusHandleY = center.y;

          return (
            <g data-testid="radial-line-overlay">
              {rays}
              {innerRadiusScreen > 0 && (
                <circle
                  cx={center.x}
                  cy={center.y}
                  r={innerRadiusScreen}
                  fill="none"
                  stroke="#FDA4AF"
                  strokeWidth="1.5"
                  strokeDasharray="6 4"
                  strokeOpacity="0.75"
                />
              )}
              {/* Inner radius drag handle */}
              {innerRadiusCanvas > 0 && (
                <circle
                  cx={radiusHandleX}
                  cy={radiusHandleY}
                  r={7}
                  fill="#881337"
                  fillOpacity="0.75"
                  stroke="#FDA4AF"
                  strokeWidth="1.8"
                  className={canEdit ? 'pointer-events-auto cursor-ew-resize' : ''}
                  onPointerDown={(e) => handlePointerDown({ type: 'radial_inner_radius' }, e)}
                />
              )}
              {/* Focus center handle */}
              <circle
                cx={center.x}
                cy={center.y}
                r={13}
                fill="#BE123C"
                fillOpacity="0.45"
                stroke="#FB7185"
                strokeWidth="2.2"
                className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                onPointerDown={(e) => handlePointerDown({ type: 'radial_center' }, e)}
              />
              <line x1={center.x - 7} y1={center.y} x2={center.x + 7} y2={center.y} stroke="#FFFFFF" strokeWidth="1.5" />
              <line x1={center.x} y1={center.y - 7} x2={center.x} y2={center.y + 7} stroke="#FFFFFF" strokeWidth="1.5" />
              <text x={center.x + 18} y={center.y - 10} fill="#FDA4AF" fontSize="11" fontWeight="bold">
                {t.rulers.radialCenterLabel} ({rayCount})
              </text>
            </g>
          );
        })()}

        {/* 6. 曲線／貝茲特殊尺規 (Curve / Bezier Ruler) Overlay */}
        {isRulerVisible && state.mode === 'curve' && (() => {
          const pathD = sampledCurvePoints
            .map((pt, idx) => {
              const s = canvasToScreen(pt.x, pt.y);
              return `${idx === 0 ? 'M' : 'L'} ${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
            })
            .join(' ');
          const showHandles = state.curve.curveType === 'bezier' || state.curve.curveType === 'quadratic';

          return (
            <g data-testid="curve-ruler-overlay">
              <GuidePath d={pathD} color="#E879F9" lineStyle={lineStyle} emphasis={1.25} widthScale={1.8} />
              {state.curve.anchors.map((anchor, idx) => {
                const sAnchor = canvasToScreen(anchor.x, anchor.y);
                const sIn = showHandles && anchor.handleIn ? canvasToScreen(anchor.handleIn.x, anchor.handleIn.y) : null;
                const sOut = showHandles && anchor.handleOut ? canvasToScreen(anchor.handleOut.x, anchor.handleOut.y) : null;
                return (
                  <g key={anchor.id}>
                    {sIn && (
                      <>
                        <line x1={sAnchor.x} y1={sAnchor.y} x2={sIn.x} y2={sIn.y} stroke="#C084FC" strokeWidth="1.2" strokeOpacity="0.75" />
                        <circle
                          cx={sIn.x}
                          cy={sIn.y}
                          r={6}
                          fill="#2E1065"
                          stroke="#D8B4FE"
                          strokeWidth="1.8"
                          className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                          onPointerDown={(e) => handlePointerDown({ type: 'curve_handle', id: anchor.id, side: 'handleIn' }, e)}
                        />
                      </>
                    )}
                    {sOut && (
                      <>
                        <line x1={sAnchor.x} y1={sAnchor.y} x2={sOut.x} y2={sOut.y} stroke="#C084FC" strokeWidth="1.2" strokeOpacity="0.75" />
                        <circle
                          cx={sOut.x}
                          cy={sOut.y}
                          r={6}
                          fill="#2E1065"
                          stroke="#F0ABFC"
                          strokeWidth="1.8"
                          className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                          onPointerDown={(e) => handlePointerDown({ type: 'curve_handle', id: anchor.id, side: 'handleOut' }, e)}
                        />
                      </>
                    )}
                    <circle
                      data-testid={`curve-anchor-${anchor.id}`}
                      cx={sAnchor.x}
                      cy={sAnchor.y}
                      r={8}
                      fill="#701A75"
                      fillOpacity="0.85"
                      stroke="#F5D0FE"
                      strokeWidth="2.2"
                      className={canEdit ? 'pointer-events-auto cursor-move' : ''}
                      onPointerDown={(e) => handlePointerDown({ type: 'curve_anchor', id: anchor.id }, e)}
                    />
                    <text x={sAnchor.x + 11} y={sAnchor.y - 8} fill="#F5D0FE" fontSize="10" fontFamily="monospace" fontWeight="bold">
                      {idx + 1}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* 7. 水平／垂直輔助線 (Canvas Guides) Overlay */}
        {hasGuides && state.guides.items.map((guide) => {
          const isSelected = state.guides.selectedIds.includes(guide.id);
          const p0 = guide.axis === 'x'
            ? canvasToScreen(guide.position, 0)
            : canvasToScreen(0, guide.position);
          const p1 = guide.axis === 'x'
            ? canvasToScreen(guide.position, canvasHeight)
            : canvasToScreen(canvasWidth, guide.position);
          const strokeColor = isSelected ? '#818cf8' : '#38bdf8';
          const label = `${guide.axis === 'x' ? 'X' : 'Y'} ${Math.round(guide.position)}`;
          const tagX = guide.axis === 'x' ? p0.x + 6 : p0.x + 8;
          const tagY = guide.axis === 'x' ? p0.y + 18 : p0.y - 6;
          const onGuideDown = (e: React.PointerEvent) =>
            handlePointerDown({
              type: 'guide',
              id: guide.id,
              axis: guide.axis,
              startClientX: e.clientX,
              startClientY: e.clientY,
              moved: false,
              additive: e.shiftKey || e.ctrlKey || e.metaKey,
            }, e);

          return (
            <g key={guide.id} data-guide-id={guide.id} data-guide-selected={isSelected ? 'true' : 'false'}>
              <line
                x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y}
                stroke="#000000"
                strokeWidth={lineStyle.width * (isSelected ? 1.5 : 1) + 2}
                strokeOpacity={lineStyle.outline ? Math.min(0.85, rulerStrokeOpacity(lineStyle, 1.2) * 0.7) : 0}
              />
              <line
                x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y}
                stroke={strokeColor}
                strokeWidth={lineStyle.width * (isSelected ? 1.5 : 1)}
                strokeOpacity={rulerStrokeOpacity(lineStyle, isSelected ? 1.3 : 1.15)}
              />
              <line
                x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y}
                stroke="transparent"
                strokeWidth="12"
                className={`pointer-events-auto ${guide.locked ? 'cursor-pointer' : guide.axis === 'x' ? 'cursor-ew-resize' : 'cursor-ns-resize'}`}
                onPointerDown={onGuideDown}
              />
              <g
                className={`pointer-events-auto ${guide.locked ? 'cursor-pointer' : guide.axis === 'x' ? 'cursor-ew-resize' : 'cursor-ns-resize'}`}
                onPointerDown={onGuideDown}
              >
                <rect
                  x={tagX - 4}
                  y={tagY - 12}
                  width={Math.max(40, label.length * 6.8 + 10)}
                  height={16}
                  rx={4}
                  fill={isSelected ? '#312e81' : '#0f172a'}
                  fillOpacity="0.88"
                  stroke={strokeColor}
                  strokeWidth={isSelected ? '1.3' : '0.9'}
                />
                <text
                  x={tagX + 1}
                  y={tagY}
                  fill={isSelected ? '#e0e7ff' : '#bae6fd'}
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  fontWeight="600"
                >
                  {label}
                </text>
              </g>
            </g>
          );
        })}
      </svg>

      {/* On-canvas ruler bar: active mode, layer binding pill, quick adjuster and remove (freely draggable) */}
      {isRulerVisible && (
        <div
          data-testid="ruler-hud-bar"
          className="atelier-popover atelier-menu-in absolute left-1/2 z-30 flex select-none flex-wrap items-center gap-1.5 p-1.5 text-xs pointer-events-auto"
          style={{ top: 12 + hudOffset.y, transform: `translateX(calc(-50% + ${hudOffset.x}px))` }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span
            data-testid="ruler-hud-drag"
            title={t.dock.dragPanelHint}
            onPointerDown={startHudDrag}
            onPointerMove={moveHudDrag}
            onPointerUp={endHudDrag}
            onPointerCancel={endHudDrag}
            onDoubleClick={() => {
              setHudOffset({ x: 0, y: 0 });
              try { localStorage.removeItem('atelier_ruler_hud_offset'); } catch { /* ignore */ }
            }}
            style={{ touchAction: 'none' }}
            className="flex h-6 w-5 cursor-grab items-center justify-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          <span className="flex items-center gap-1.5 pl-0.5 pr-1 font-medium text-neutral-100">
            <Compass className="h-3.5 w-3.5 text-indigo-400" />
            {activeModeLabel()}
          </span>

          {state.boundSource && (
            <span
              data-testid="ruler-hud-bound-pill"
              className="flex items-center gap-1 rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-purple-200 ring-1 ring-purple-400/40"
              title={state.boundSource.editable ? undefined : t.rulers.layerBindingReadonly}
            >
              <Layers className="h-3 w-3" />
              <span className="max-w-[96px] truncate">{state.boundSource.ownerLayerName}</span>
              <span className="opacity-70">· {scopeLabel(state.boundSource.scope)}</span>
            </span>
          )}

          {state.mode === 'symmetry' && state.symmetry.mode !== 'array' && canEdit && (
            <div className="flex items-center">
              <button
                type="button"
                aria-label={t.rulers.decreaseAxes}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  const n = Math.max(2, (state.symmetry.axesCount || 2) - 1);
                  rulerMgr.updateSymmetry({ axesCount: n, mode: n === 2 ? 'bilateral' : 'radial' });
                  commitIfBound();
                }}
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-9 text-center font-mono tabular-nums text-neutral-100">{state.symmetry.axesCount || 2}</span>
              <button
                type="button"
                aria-label={t.rulers.increaseAxes}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  const n = Math.min(24, (state.symmetry.axesCount || 2) + 1);
                  rulerMgr.updateSymmetry({ axesCount: n, mode: n === 2 ? 'bilateral' : 'radial' });
                  commitIfBound();
                }}
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          )}

          {state.mode === 'parallel' && canEdit && (
            <div className="flex items-center">
              <button
                type="button"
                aria-label={t.rulers.angleMinus15}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  rulerMgr.updateParallel({ angleDeg: (state.parallel.angleDeg - 15 + 360) % 360 });
                  commitIfBound();
                }}
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-10 text-center font-mono tabular-nums text-neutral-100">{state.parallel.angleDeg}°</span>
              <button
                type="button"
                aria-label={t.rulers.anglePlus15}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  rulerMgr.updateParallel({ angleDeg: (state.parallel.angleDeg + 15) % 360 });
                  commitIfBound();
                }}
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          )}

          {state.mode === 'radial_line' && canEdit && (
            <div className="flex items-center">
              <button
                type="button"
                aria-label={t.rulers.decreaseRays}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  rulerMgr.updateRadialLine({ rayCount: Math.max(4, (state.radialLine.rayCount ?? 24) - 4) });
                  commitIfBound();
                }}
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-9 text-center font-mono tabular-nums text-neutral-100">{state.radialLine.rayCount ?? 24}</span>
              <button
                type="button"
                aria-label={t.rulers.increaseRays}
                className="atelier-icon-btn h-7 w-6"
                onClick={() => {
                  rulerMgr.updateRadialLine({ rayCount: Math.min(72, (state.radialLine.rayCount ?? 24) + 4) });
                  commitIfBound();
                }}
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          )}

          {state.mode === 'curve' && canEdit && (
            <button
              type="button"
              className="atelier-btn atelier-btn--ghost !h-7 !px-2 text-[11px]"
              onClick={() => {
                rulerMgr.addCurveAnchor();
                commitIfBound();
              }}
            >
              {t.rulers.curveAddNode}
            </button>
          )}

          {state.mode === 'perspective' && canEdit && (
            <button
              type="button"
              aria-pressed={Boolean(state.perspective.grid?.enabled)}
              className={`atelier-btn !h-7 !px-2 text-[11px] ${state.perspective.grid?.enabled ? 'bg-emerald-600/30 text-emerald-200 ring-1 ring-emerald-400/50' : 'atelier-btn--ghost'}`}
              onClick={() => {
                rulerMgr.updatePerspectiveGrid({ enabled: !state.perspective.grid?.enabled });
                commitIfBound();
              }}
            >
              <Grid3x3 className="h-3.5 w-3.5" />
              {t.rulers.perspectiveGridShow}
            </button>
          )}

          {canEdit && (
            <>
              <div className="mx-0.5 h-5 w-px bg-neutral-700" />
              <button
                type="button"
                onClick={() => {
                  if (state.boundSource) {
                    rulerMgr.commitBoundLayerRuler({ enabled: false });
                  } else {
                    rulerMgr.setMode('off');
                  }
                }}
                title={t.rulers.removeRuler}
                className="atelier-btn atelier-btn--ghost atelier-btn--danger"
              >
                <Trash2 />{t.rulers.removeRuler}
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
};
