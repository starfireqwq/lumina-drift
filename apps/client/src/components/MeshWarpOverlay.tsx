import { resampleChoice, resampleTriangles } from '../engine/resample';
import { warpVertices } from '../engine/liveLayer/liveTransform';
import { ResampleSelect } from './workspace/ResampleSelect';
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isCurvedProjection, perspectivePlaneAxes, perspectivePlaneDepth, perspectivePlaneFitCenter, perspectivePlaneQuad, type PerspectivePlane } from '@atelier/shared';
import { isCameraRuler, RulerManager } from '../engine/RulerManager';
import { Frame, RefreshCw } from 'lucide-react';
import { BarSelect, CanvasActionBar } from './workspace/CanvasActionBar';
import { Segmented } from './workspace/ToolOptionsBar';
import { DISTORT_MODES, getDistortModeOptions, type DistortMode } from '../utils/distortModes';
import { useI18n } from '../context/I18nContext';

export { DISTORT_MODES, type DistortMode };

export interface MeshWarpNode {
  x: number; // In canvas coordinates
  y: number; // In canvas coordinates
  u: number; // Normalized [0..1]
  v: number; // Normalized [0..1]
}

interface MeshWarpOverlayProps {
  isActive: boolean;
  mode: Exclude<DistortMode, 'puppet'>;
  onChangeMode: (mode: DistortMode | 'transform') => void;
  sourceCanvas: HTMLCanvasElement | null;
  initialBounds: { minX: number; minY: number; width: number; height: number };
  canvasWidth: number;
  canvasHeight: number;
  onApply: (
    warpedCanvas: HTMLCanvasElement,
    bounds: { minX: number; minY: number; width: number; height: number },
    warpSource: (source: HTMLCanvasElement) => HTMLCanvasElement,
    warp: { mode: 'mesh' | 'perspective'; bounds: { x: number; y: number; width: number; height: number }; grid: number; points: number[]; uv: number[] },
  ) => void;
  onCancel: () => void;
  viewportKey?: string;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  /**
   * Ctrl+drag on a free-transform corner: the transform so far (an affine map in canvas units) as
   * the starting corners, and the corner (0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right)
   * that keeps following the pointer, moved freely.
   */
  handoff?: { affine: { a: number; b: number; c: number; d: number; e: number; f: number }; corner: number; clientX: number; clientY: number } | null;
  onHandoffUsed?: () => void;
}

export const MeshWarpOverlay: React.FC<MeshWarpOverlayProps> = ({
  isActive,
  mode,
  onChangeMode,
  sourceCanvas,
  initialBounds,
  canvasWidth,
  canvasHeight,
  onApply,
  onCancel,
  viewportKey,
  canvasToScreen,
  screenToCanvas,
  handoff,
  onHandoffUsed,
}) => {
  const { t } = useI18n();
  const handoffRef = useRef(handoff);
  handoffRef.current = handoff;
  const [meshSize, setGridSize] = useState(4);
  const gridSize = mode === 'mesh' ? meshSize : 2;
  const [nodes, setNodes] = useState<MeshWarpNode[]>([]);
  const [selectedNodeIdx, setSelectedNodeIdx] = useState<number | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingNodeIdxRef = useRef<number | null>(null);
  const dragNodesRef = useRef<MeshWarpNode[]>([]);
  const dragPointRef = useRef<{ x: number; y: number } | null>(null);
  /** The grid's frame angle (radians): turned alone, the grid sits slanted over the picture */
  const [frameRotation, setFrameRotation] = useState(0);
  const [frameOnly, setFrameOnly] = useState(false);
  const restNodesRef = useRef<MeshWarpNode[]>([]);
  // 透視平面: the picture laid on a plane of the perspective ruler, slid along it by dragging inside
  const rulerMgr = RulerManager.getInstance();
  const rulerState = useSyncExternalStore(
    useCallback((fn: () => void) => rulerMgr.subscribe(fn), [rulerMgr]),
    () => rulerMgr.state,
  );
  const curvedRuler = isCameraRuler(rulerState) && isCurvedProjection(rulerState.perspective.camera?.projection);
  const planeRuler = rulerState.mode === 'perspective' && perspectivePlaneAxes(rulerState.perspective) ? rulerState.perspective : null;
  const [plane, setPlane] = useState<PerspectivePlane | null>(null);
  const planeRef = useRef<{ sizeU: number; sizeV: number; depth: number | null } | null>(null);
  const planeDragRef = useRef<{ start: { x: number; y: number }; centre: { x: number; y: number } } | null>(null);
  const rotateDragRef = useRef<{ start: number; centre: { x: number; y: number }; nodes: MeshWarpNode[]; rotation: number } | null>(null);

  // Initialize grid nodes on a frame at `rotation` that holds the picture. Each node keeps the source
  // position (u, v) it starts on, so a slanted grid at rest shows the picture unchanged.
  const initGrid = useCallback(
    (size: number, rotation = 0) => {
      const newNodes: MeshWarpNode[] = [];
      const { minX, minY, width, height } = initialBounds;
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      const corners = [[minX, minY], [minX + width, minY], [minX + width, minY + height], [minX, minY + height]]
        .map(([x, y]) => ({ x: x * cos + y * sin, y: -x * sin + y * cos }));
      const fx = Math.min(...corners.map(p => p.x));
      const fy = Math.min(...corners.map(p => p.y));
      const fw = Math.max(...corners.map(p => p.x)) - fx;
      const fh = Math.max(...corners.map(p => p.y)) - fy;

      for (let r = 0; r < size; r++) {
        const gv = r / (size - 1);
        for (let c = 0; c < size; c++) {
          const gu = c / (size - 1);
          const lx = fx + gu * fw;
          const ly = fy + gv * fh;
          const x = lx * cos - ly * sin;
          const y = lx * sin + ly * cos;
          newNodes.push({ x, y, u: (x - minX) / (width || 1), v: (y - minY) / (height || 1) });
        }
      }
      // Coming from the free transform: start where its box is now, and keep dragging the corner
      const start = mode === 'perspective' && size === 2 ? handoffRef.current : null;
      if (start) {
        const { a, b, c, d, e, f } = start.affine;
        for (const node of newNodes) {
          const { x, y } = node;
          node.x = a * x + c * y + e;
          node.y = b * x + d * y + f;
        }
      }
      restNodesRef.current = newNodes;
      setNodes(newNodes);
      setSelectedNodeIdx(start ? start.corner : null);
      if (start) {
        draggingNodeIdxRef.current = start.corner;
        dragNodesRef.current = newNodes;
        dragPointRef.current = screenToCanvas(start.clientX, start.clientY);
        freeDragRef.current = true;
        onHandoffUsed?.();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialBounds, mode]
  );
  /** The handed-off drag runs on window events: the press began on the transform box */
  const freeDragRef = useRef(false);
  useEffect(() => {
    if (!isActive) return;
    const move = (e: PointerEvent) => {
      if (!freeDragRef.current) return;
      if (e.buttons === 0) { end(); return; }
      moveNodeTo(e.clientX, e.clientY, e.altKey, true);
    };
    const end = () => {
      if (!freeDragRef.current) return;
      freeDragRef.current = false;
      draggingNodeIdxRef.current = null;
      dragPointRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  });

  useEffect(() => {
    if (isActive) {
      initGrid(gridSize, frameRotation);
    }
    // frameRotation is applied by the knob itself (it re-grids as it turns)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, mode, gridSize, initGrid]);
  useEffect(() => { setFrameRotation(0); }, [initialBounds]);

  // Keyboard Enter, Escape & Arrow-key precision nudge (1px / Shift+Arrow 10px)
  useEffect(() => {
    if (!isActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, select, textarea')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && !(e.target as HTMLElement)?.closest('button')) {
        e.preventDefault();
        handleApply();
      } else if (
        selectedNodeIdx !== null &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        setNodes((prev) =>
          prev.map((entry, idx) =>
            idx === selectedNodeIdx
              ? {
                  ...entry,
                  x: Math.min(canvasWidth * 2, Math.max(-canvasWidth, entry.x + dx)),
                  y: Math.min(canvasHeight * 2, Math.max(-canvasHeight, entry.y + dy)),
                }
              : entry
          )
        );
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, nodes, selectedNodeIdx, canvasWidth, canvasHeight, onApply, onCancel]);

  // Helper to draw a textured triangle with affine transform
  const drawTriangle = (
    ctx: CanvasRenderingContext2D,
    im: HTMLCanvasElement,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number
  ) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.clip();

    // Source coordinates in pixels
    const sx0 = u0 * im.width;
    const sy0 = v0 * im.height;
    const sx1 = u1 * im.width;
    const sy1 = v1 * im.height;
    const sx2 = u2 * im.width;
    const sy2 = v2 * im.height;

    // Affine transformation matrix calculation
    const sxA = sx1 - sx0, syA = sy1 - sy0;
    const sxB = sx2 - sx0, syB = sy2 - sy0;
    const denom = sxA * syB - sxB * syA;
    if (Math.abs(denom) > 0.0001) {
      const m11 = ((x1 - x0) * syB - (x2 - x0) * syA) / denom;
      const m12 = ((y1 - y0) * syB - (y2 - y0) * syA) / denom;
      const m21 = ((x2 - x0) * sxA - (x1 - x0) * sxB) / denom;
      const m22 = ((y2 - y0) * sxA - (y1 - y0) * sxB) / denom;
      const dx = x0 - m11 * sx0 - m21 * sy0;
      const dy = y0 - m12 * sx0 - m22 * sy0;

      ctx.transform(m11, m12, m21, m22, dx, dy);
      ctx.drawImage(im, 0, 0);
    }

    ctx.restore();
  };

  // Render the warped mesh into canvas
  const renderMesh = useCallback(
    (targetCanvas: HTMLCanvasElement, project: (x: number, y: number) => { x: number; y: number }, source = sourceCanvas) => {
      const ctx = targetCanvas.getContext('2d');
      if (!ctx || !source || nodes.length < gridSize * gridSize) return;

      ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);

      const subDiv = mode === 'mesh' ? 2 : 6;
      const size = gridSize;

      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const n00 = nodes[r * size + c];
          const n10 = nodes[r * size + (c + 1)];
          const n01 = nodes[(r + 1) * size + c];
          const n11 = nodes[(r + 1) * size + (c + 1)];
          const ax = n10.x - n11.x, ay = n10.y - n11.y;
          const bx = n01.x - n11.x, by = n01.y - n11.y;
          const cx = n00.x - n10.x - n01.x + n11.x, cy = n00.y - n10.y - n01.y + n11.y;
          const denominator = ax * by - ay * bx;
          const projective = mode === 'perspective' && Math.abs(denominator) > 1e-7;
          const g = projective ? (cx * by - cy * bx) / denominator : 0;
          const h = projective ? (ax * cy - ay * cx) / denominator : 0;

          // Subdivide quad using bilinear interpolation
          for (let sr = 0; sr < subDiv; sr++) {
            const sv0 = sr / subDiv;
            const sv1 = (sr + 1) / subDiv;

            for (let sc = 0; sc < subDiv; sc++) {
              const su0 = sc / subDiv;
              const su1 = (sc + 1) / subDiv;

              // Bilinear interpolate 4 corners
              const interp = (u: number, v: number) => {
                if (projective) {
                  const w = 1 + g * u + h * v;
                  // Source position: bilinear in the cell's own parameters (exact for a slanted frame too)
                  return {
                    ...project((n00.x + (n10.x * (1 + g) - n00.x) * u + (n01.x * (1 + h) - n00.x) * v) / w,
                      (n00.y + (n10.y * (1 + g) - n00.y) * u + (n01.y * (1 + h) - n00.y) * v) / w),
                    u: n00.u * (1 - u) * (1 - v) + n10.u * u * (1 - v) + n01.u * (1 - u) * v + n11.u * u * v,
                    v: n00.v * (1 - u) * (1 - v) + n10.v * u * (1 - v) + n01.v * (1 - u) * v + n11.v * u * v,
                  };
                }
                const w00 = (1 - u) * (1 - v);
                const w10 = u * (1 - v);
                const w01 = (1 - u) * v;
                const w11 = u * v;

                return {
                  ...project(n00.x * w00 + n10.x * w10 + n01.x * w01 + n11.x * w11,
                    n00.y * w00 + n10.y * w10 + n01.y * w01 + n11.y * w11),
                  u: n00.u * w00 + n10.u * w10 + n01.u * w01 + n11.u * w11,
                  v: n00.v * w00 + n10.v * w10 + n01.v * w01 + n11.v * w11,
                };
              };

              const p00 = interp(su0, sv0);
              const p10 = interp(su1, sv0);
              const p01 = interp(su0, sv1);
              const p11 = interp(su1, sv1);

              // 2 Triangles per micro-cell
              drawTriangle(
                ctx,
                source,
                p00.x,
                p00.y,
                p10.x,
                p10.y,
                p11.x,
                p11.y,
                p00.u,
                p00.v,
                p10.u,
                p10.v,
                p11.u,
                p11.v
              );
              drawTriangle(
                ctx,
                source,
                p00.x,
                p00.y,
                p11.x,
                p11.y,
                p01.x,
                p01.y,
                p00.u,
                p00.v,
                p11.u,
                p11.v,
                p01.u,
                p01.v
              );
            }
          }
        }
      }
    },
    [nodes, gridSize, sourceCanvas, mode]
  );

  // Redraw preview canvas whenever nodes, viewport zoom/pan/rotation, or container size updates
  useEffect(() => {
    if (!isActive || !previewCanvasRef.current || !sourceCanvas) return;
    const canvas = previewCanvasRef.current;
    const redraw = () => {
      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      renderMesh(canvas, canvasToScreen);
    };
    redraw();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [isActive, renderMesh, sourceCanvas, canvasToScreen, viewportKey]);

  const handleApply = () => {
    if (!sourceCanvas || nodes.length === 0) {
      onCancel();
      return;
    }
    if (nodes.every((node, i) => node.x === restNodesRef.current[i]?.x && node.y === restNodesRef.current[i]?.y) &&
      Math.abs(Math.sin(frameRotation)) < 1e-9) {
      onCancel();
      return;
    }

    // Determine final bounding box of warped nodes
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const node of nodes) {
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x > maxX) maxX = node.x;
      if (node.y > maxY) maxY = node.y;
    }

    minX = Math.min(canvasWidth, Math.max(0, Math.floor(minX)));
    minY = Math.min(canvasHeight, Math.max(0, Math.floor(minY)));
    maxX = Math.max(0, Math.min(canvasWidth, Math.ceil(maxX)));
    maxY = Math.max(0, Math.min(canvasHeight, Math.ceil(maxY)));

    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);

    const recipe = {
      mode: mode === 'perspective' ? 'perspective' as const : 'mesh' as const,
      bounds: { x: initialBounds.minX, y: initialBounds.minY, width: initialBounds.width, height: initialBounds.height },
      grid: gridSize,
      points: nodes.flatMap((n) => [n.x, n.y]),
      uv: nodes.flatMap((n) => [n.u, n.v]),
    };
    const warpSource = (source: HTMLCanvasElement) => {
      const sampled = resampleTriangles(source, warpVertices({ kind: 'warp', ...recipe }, { x: minX, y: minY },
        (u, v) => ({ x: u * source.width, y: v * source.height })), w, h, resampleChoice('warp'));
      if (sampled) return sampled;
      const outputCanvas = document.createElement('canvas');
      outputCanvas.width = w;
      outputCanvas.height = h;
      renderMesh(outputCanvas, (x, y) => ({ x: x - minX, y: y - minY }), source);
      return outputCanvas;
    };
    onApply(warpSource(sourceCanvas), { minX, minY, width: w, height: h }, warpSource, recipe);
  };

  const startDrag = (index: number, event: React.PointerEvent<SVGGElement>) => {
    event.stopPropagation();
    setPlane(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectedNodeIdx(index);
    draggingNodeIdxRef.current = index;
    dragNodesRef.current = nodes;
    dragPointRef.current = screenToCanvas(event.clientX, event.clientY);
  };

  const moveNode = (event: React.PointerEvent<SVGGElement>) => {
    if (draggingNodeIdxRef.current === null || !dragPointRef.current) return;
    event.stopPropagation();
    // Ctrl / ⌘ in 遠近歪斜: this corner moves on its own (free perspective)
    moveNodeTo(event.clientX, event.clientY, event.altKey, event.ctrlKey || event.metaKey);
  };

  const moveNodeTo = (clientX: number, clientY: number, altKey: boolean, freeCorner: boolean) => {
    const index = draggingNodeIdxRef.current;
    const start = dragPointRef.current;
    if (index === null || !start) return;
    const point = screenToCanvas(clientX, clientY);
    const original = dragNodesRef.current;
    const node = original[index];
    const x = Math.min(canvasWidth * 2, Math.max(-canvasWidth, node.x + point.x - start.x));
    const y = Math.min(canvasHeight * 2, Math.max(-canvasHeight, node.y + point.y - start.y));
    const dx = x - node.x;
    const dy = y - node.y;
    // Parallel / perspective edges move along the frame's own axes (the frame may be turned)
    const fcos = Math.cos(frameRotation);
    const fsin = Math.sin(frameRotation);
    const ldx = dx * fcos + dy * fsin;
    const ldy = -dx * fsin + dy * fcos;
    const row = Math.floor(index / gridSize);
    const col = index % gridSize;
    const along = (entry: MeshWarpNode, k: number, horizontal: boolean) => horizontal
      ? { ...entry, x: entry.x + k * ldx * fcos, y: entry.y + k * ldx * fsin }
      : { ...entry, x: entry.x - k * ldy * fsin, y: entry.y + k * ldy * fcos };

    // Alt-key symmetric counterpart drag (mirrors horizontal opposite node; falls back to vertical opposite on center column)
    let mirrorIdx = -1;
    let mirrorSignX = -1;
    let mirrorSignY = 1;
    if (altKey && (mode === 'mesh' || mode === 'free')) {
      const r = Math.floor(index / gridSize);
      const c = index % gridSize;
      const oppositeC = gridSize - 1 - c;
      if (oppositeC !== c) {
        mirrorIdx = r * gridSize + oppositeC;
        mirrorSignX = -1;
        mirrorSignY = 1;
      } else {
        const oppositeR = gridSize - 1 - r;
        if (oppositeR !== r) {
          mirrorIdx = oppositeR * gridSize + c;
          mirrorSignX = 1;
          mirrorSignY = -1;
        }
      }
    }

    setNodes(original.map((entry, i) => {
      const entryRow = Math.floor(i / gridSize);
      const entryCol = i % gridSize;
      if (mode === 'parallel') {
        const horizontal = Math.abs(ldx) >= Math.abs(ldy);
        if (horizontal && entryRow === row) return along(entry, 1, true);
        if (!horizontal && entryCol === col) return along(entry, 1, false);
        return entry;
      }
      if (mode === 'perspective' && freeCorner) return i === index ? { ...entry, x, y } : entry;
      if (mode === 'perspective') {
        const horizontal = Math.abs(ldx) >= Math.abs(ldy);
        const rest = restNodesRef.current;
        const frameW = Math.hypot(rest[gridSize - 1].x - rest[0].x, rest[gridSize - 1].y - rest[0].y) || initialBounds.width;
        const frameH = Math.hypot(rest[gridSize * (gridSize - 1)].x - rest[0].x, rest[gridSize * (gridSize - 1)].y - rest[0].y) || initialBounds.height;
        if (horizontal && entryRow === row) {
          const maxInward = frameW / 2 - 1;
          const bounded = col === 0 ? Math.min(ldx, maxInward) : Math.max(ldx, -maxInward);
          const k = (i === index ? 1 : -1) * (ldx ? bounded / ldx : 0);
          return along(entry, k, true);
        }
        if (!horizontal && entryCol === col) {
          const maxInward = frameH / 2 - 1;
          const bounded = row === 0 ? Math.min(ldy, maxInward) : Math.max(ldy, -maxInward);
          const k = (i === index ? 1 : -1) * (ldy ? bounded / ldy : 0);
          return along(entry, k, false);
        }
        return entry;
      }
      if (i === index) return { ...entry, x, y };
      if (i === mirrorIdx) {
        return {
          ...entry,
          x: Math.min(canvasWidth * 2, Math.max(-canvasWidth, entry.x + dx * mirrorSignX)),
          y: Math.min(canvasHeight * 2, Math.max(-canvasHeight, entry.y + dy * mirrorSignY)),
        };
      }
      return entry;
    }));
  };

  const endDrag = (event: React.PointerEvent<SVGGElement>) => {
    event.stopPropagation();
    draggingNodeIdxRef.current = null;
    dragPointRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  // Rotate knob: turns the grid with the picture; with Alt (or 只轉外框) the frame alone (re-grids)
  const gridCentre = () => {
    const corners = [0, gridSize - 1, gridSize * gridSize - 1, gridSize * (gridSize - 1)].map(i => nodes[i]).filter(Boolean);
    return { x: corners.reduce((a, p) => a + p.x, 0) / corners.length, y: corners.reduce((a, p) => a + p.y, 0) / corners.length };
  };
  /** Lay the 4 corners on `target` around `centre`; sizes are image pixels through the centre. */
  const placeOnPlane = (target: PerspectivePlane, centre: { x: number; y: number }, sizeU: number, sizeV: number, base = nodes) => {
    if (!planeRuler || gridSize !== 2 || base.length !== 4) return false;
    const quad = perspectivePlaneQuad(planeRuler, target, centre, sizeU, sizeV);
    if (!quad) return false;
    const [tl, tr, br, bl] = quad;
    const order = [tl, tr, bl, br];
    setNodes(base.map((node, i) => ({ ...node, x: order[i].x, y: order[i].y })));
    return true;
  };
  const choosePlane = (next: PerspectivePlane | null) => {
    if (!next) {
      setPlane(null);
      planeRef.current = null;
      return;
    }
    if (!planeRuler || nodes.length !== 4) return;
    const d = (a: MeshWarpNode, b: MeshWarpNode) => Math.hypot(a.x - b.x, a.y - b.y);
    const sizeU = (d(nodes[0], nodes[1]) + d(nodes[2], nodes[3])) / 2;
    const sizeV = (d(nodes[0], nodes[2]) + d(nodes[1], nodes[3])) / 2;
    const centre = perspectivePlaneFitCenter(planeRuler, next, gridCentre(), Math.max(sizeU, sizeV));
    if (!placeOnPlane(next, centre, sizeU, sizeV)) return;
    planeRef.current = { sizeU, sizeV, depth: perspectivePlaneDepth(planeRuler, next, centre) };
    setPlane(next);
  };
  const startPlaneDrag = (event: React.PointerEvent<SVGPolygonElement>) => {
    if (!plane) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    planeDragRef.current = { start: screenToCanvas(event.clientX, event.clientY), centre: gridCentre() };
    dragNodesRef.current = nodes;
  };
  const movePlaneDrag = (event: React.PointerEvent<SVGPolygonElement>) => {
    const drag = planeDragRef.current;
    const info = planeRef.current;
    if (!drag || !info || !plane || !planeRuler) return;
    event.stopPropagation();
    const p = screenToCanvas(event.clientX, event.clientY);
    const centre = { x: drag.centre.x + p.x - drag.start.x, y: drag.centre.y + p.y - drag.start.y };
    const depth = perspectivePlaneDepth(planeRuler, plane, centre);
    let scale = 1;
    if (info.depth !== null && depth !== null) {
      // Past the vanishing line the plane is behind the viewer: stop there.
      if (Math.sign(depth) !== Math.sign(info.depth) || Math.abs(depth) < 2) return;
      scale = Math.abs(depth) / Math.abs(info.depth);
    }
    placeOnPlane(plane, centre, info.sizeU * scale, info.sizeV * scale, dragNodesRef.current);
  };
  const endPlaneDrag = (event: React.PointerEvent<SVGPolygonElement>) => {
    event.stopPropagation();
    planeDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => {
    if (mode !== 'perspective' || !planeRuler) {
      setPlane(null);
      planeRef.current = null;
    }
  }, [mode, planeRuler]);
  const startRotate = (event: React.PointerEvent<SVGGElement>) => {
    event.stopPropagation();
    setPlane(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    const centre = gridCentre();
    const p = screenToCanvas(event.clientX, event.clientY);
    rotateDragRef.current = { start: Math.atan2(p.y - centre.y, p.x - centre.x), centre, nodes, rotation: frameRotation };
  };
  const moveRotate = (event: React.PointerEvent<SVGGElement>) => {
    const drag = rotateDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const p = screenToCanvas(event.clientX, event.clientY);
    let turn = Math.atan2(p.y - drag.centre.y, p.x - drag.centre.x) - drag.start;
    if (event.shiftKey) {
      const step = Math.PI / 12;
      turn = Math.round((drag.rotation + turn) / step) * step - drag.rotation;
    }
    setFrameRotation(drag.rotation + turn);
    if (event.altKey || frameOnly) {
      initGrid(gridSize, drag.rotation + turn);
      return;
    }
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    setNodes(drag.nodes.map((n) => {
      const ox = n.x - drag.centre.x;
      const oy = n.y - drag.centre.y;
      return { ...n, x: drag.centre.x + ox * cos - oy * sin, y: drag.centre.y + ox * sin + oy * cos };
    }));
  };
  const endRotate = (event: React.PointerEvent<SVGGElement>) => {
    event.stopPropagation();
    rotateDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  if (!isActive) return null;

  const knob = (() => {
    const a = nodes[0];
    const b = nodes[gridSize - 1];
    if (!a || !b) return null;
    const sa = canvasToScreen(a.x, a.y);
    const sb = canvasToScreen(b.x, b.y);
    const c = gridCentre();
    const sc = canvasToScreen(c.x, c.y);
    const mid = { x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2 };
    const out = { x: mid.x - sc.x, y: mid.y - sc.y };
    const len = Math.hypot(out.x, out.y) || 1;
    return { mid, at: { x: mid.x + out.x / len * 28, y: mid.y + out.y / len * 28 } };
  })();

  return (
    <div className="absolute inset-0 z-30 pointer-events-none select-none">
      {/* Real-time Warped Canvas Preview */}
      <canvas ref={previewCanvasRef} className="absolute inset-0 h-full w-full pointer-events-none" />

      {/* SVG Control Wireframe & Node Handles */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible">
        {/* Grid lines */}
        {(() => {
          const lines = [];
          const size = gridSize;
          // Horizontal lines
          for (let r = 0; r < size; r++) {
            for (let c = 0; c < size - 1; c++) {
              const pA = canvasToScreen(nodes[r * size + c]?.x || 0, nodes[r * size + c]?.y || 0);
              const pB = canvasToScreen(nodes[r * size + c + 1]?.x || 0, nodes[r * size + c + 1]?.y || 0);
              lines.push(
                <line
                  key={`h-${r}-${c}`}
                  x1={pA.x}
                  y1={pA.y}
                  x2={pB.x}
                  y2={pB.y}
                  stroke="#6366F1"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                  opacity="0.8"
                />
              );
            }
          }
          // Vertical lines
          for (let c = 0; c < size; c++) {
            for (let r = 0; r < size - 1; r++) {
              const pA = canvasToScreen(nodes[r * size + c]?.x || 0, nodes[r * size + c]?.y || 0);
              const pB = canvasToScreen(nodes[(r + 1) * size + c]?.x || 0, nodes[(r + 1) * size + c]?.y || 0);
              lines.push(
                <line
                  key={`v-${c}-${r}`}
                  x1={pA.x}
                  y1={pA.y}
                  x2={pB.x}
                  y2={pB.y}
                  stroke="#6366F1"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                  opacity="0.8"
                />
              );
            }
          }
          return lines;
        })()}

        {plane && nodes.length === 4 && (() => {
          const pts = [nodes[0], nodes[1], nodes[3], nodes[2]].map((n) => canvasToScreen(n.x, n.y));
          return (
            <polygon
              data-testid="mesh-warp-plane-body"
              points={pts.map((pt) => `${pt.x},${pt.y}`).join(' ')}
              fill="#34D399"
              fillOpacity="0.08"
              stroke="#34D399"
              strokeWidth="1.5"
              className="pointer-events-auto touch-none cursor-move"
              onPointerDown={startPlaneDrag}
              onPointerMove={movePlaneDrag}
              onPointerUp={endPlaneDrag}
              onPointerCancel={endPlaneDrag}
            />
          );
        })()}

        {knob && (
          <g data-testid="mesh-warp-rotate" className="pointer-events-auto touch-none cursor-grab"
            onPointerDown={startRotate} onPointerMove={moveRotate} onPointerUp={endRotate} onPointerCancel={endRotate}>
            <title>{t.transformPlus.rotateKnobTitle}</title>
            <line x1={knob.mid.x} y1={knob.mid.y} x2={knob.at.x} y2={knob.at.y} stroke="#6366F1" strokeWidth="1.5" />
            <circle cx={knob.at.x} cy={knob.at.y} r={14} fill="transparent" />
            <circle cx={knob.at.x} cy={knob.at.y} r={7} fill="#6366F1" stroke="#fff" strokeWidth="2" />
          </g>
        )}

        {/* Nodes with enlarged >=28px touch hit targets & selected highlight */}
        {nodes.map((node, idx) => {
          const sPos = canvasToScreen(node.x, node.y);
          const isCorner =
            idx === 0 ||
            idx === gridSize - 1 ||
            idx === gridSize * (gridSize - 1) ||
            idx === gridSize * gridSize - 1;
          const isSelected = selectedNodeIdx === idx;

          return (
            <g
              key={`node-${idx}`}
              data-testid={`mesh-warp-node-${idx}`}
              data-selected={isSelected ? 'true' : 'false'}
              className="pointer-events-auto touch-none cursor-grab active:cursor-grabbing"
              onPointerDown={(e) => startDrag(idx, e)}
              onPointerMove={moveNode}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              {/* Invisible 32px (>=28px) hit zone for tablet/touch ergonomics */}
              <circle cx={sPos.x} cy={sPos.y} r={16} fill="transparent" />
              {isSelected && (
                <circle
                  cx={sPos.x}
                  cy={sPos.y}
                  r={isCorner ? 12 : 10}
                  fill="none"
                  stroke="#38BDF8"
                  strokeWidth="2.5"
                  opacity="0.95"
                />
              )}
              <circle
                cx={sPos.x}
                cy={sPos.y}
                r={isCorner ? 7 : 5}
                fill={isSelected ? '#38BDF8' : isCorner ? '#818CF8' : '#C7D2FE'}
                stroke={isSelected ? '#FFFFFF' : '#312E81'}
                strokeWidth="2"
              />
            </g>
          );
        })}
      </svg>

      <CanvasActionBar onApply={handleApply} onCancel={onCancel}>
        <BarSelect label={t.puppetWarp.mode} value={mode}
          options={getDistortModeOptions(t)} onChange={onChangeMode} />
        <ResampleSelect tool="warp" />
        {mode === 'mesh' && (
          <Segmented label="網格密度" value={String(gridSize)} onChange={(v) => setGridSize(Number(v))}
            options={[3, 4, 5].map((n) => ({ id: String(n), label: `${n}×${n}` }))} />
        )}
        {mode === 'perspective' && (planeRuler ? (
          <span title={t.transformPlus.perspectivePlaneHint} data-testid="mesh-warp-plane">
            <Segmented
              label={t.transformPlus.perspectivePlane}
              value={plane ?? 'none'}
              onChange={(v) => choosePlane(v === 'none' ? null : (v as PerspectivePlane))}
              options={[
                { id: 'none', label: t.transformPlus.perspectivePlaneNone },
                { id: 'ground', label: t.transformPlus.perspectivePlaneGround },
                { id: 'left', label: t.transformPlus.perspectivePlaneLeft },
                { id: 'right', label: t.transformPlus.perspectivePlaneRight },
              ]}
            />
          </span>
        ) : (
          <span className="text-[11px] text-neutral-500" data-testid="mesh-warp-plane-off">{curvedRuler ? t.transformPlus.perspectivePlaneCurved : t.transformPlus.perspectivePlaneNeedsRuler}</span>
        ))}
        <button type="button" data-testid="mesh-warp-frame-only" aria-pressed={frameOnly} onClick={() => setFrameOnly(v => !v)}
          title={t.transformPlus.rotateFrameOnlyTitle} className={`atelier-btn ${frameOnly ? 'atelier-btn--primary' : 'atelier-btn--ghost'}`}>
          <Frame />{t.transformPlus.rotateFrameOnly}
        </button>
        <button type="button" onClick={() => { setFrameRotation(0); initGrid(gridSize, 0); }} title="重設所有控制點" className="atelier-btn atelier-btn--ghost">
          <RefreshCw />重設
        </button>
      </CanvasActionBar>
    </div>
  );
};
