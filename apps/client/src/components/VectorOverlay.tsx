import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { VectorStroke, ToolType } from '@atelier/shared';
import { CanvasViewport } from '../engine/Viewport';
import { anchorWidthHandles, isCornerAnchor, PenPoint, pointsInBox, shownHandles, type VectorBox, type VectorPoint, type VectorPreviewStore } from '../engine/vectorEditing';
import { MIN_HANDLE_PX } from './workspace/tools/useVectorTools';

interface VectorOverlayProps {
  viewport: CanvasViewport | null;
  viewportState: unknown; // changes on every zoom / pan / rotate; only used to trigger a redraw
  strokes: VectorStroke[];
  currentTool: ToolType;
  isVectorLayer: boolean;
  /** vector_edit: the stroke whose handles are shown, and its selected anchor (-1 = none) */
  selectedStrokeId?: string | null;
  /** Additional / multi-selected strokes highlighted for batch alignment or editing */
  selectedStrokeIds?: readonly string[];
  selectedAnchorIndex?: number;
  /** vector_edit: every picked point */
  pickedPoints?: readonly VectorPoint[];
  /** Strokes being dragged (node edit) or the pen path in progress, drawn as guide lines */
  preview: VectorPreviewStore<readonly VectorStroke[]>;
  /** The selection box being pulled open */
  box: VectorPreviewStore<VectorBox>;
  /** vector_bezier: the points placed so far */
  penPoints?: PenPoint[];
}

const NODE_TOOLS: ToolType[] = ['vector_reshape', 'vector_width', 'vector_eraser', 'vector_edit', 'vector_bezier'];

/** Anchors, handles and guide paths for the vector tools, in screen space over the canvas. */
export const VectorOverlay: React.FC<VectorOverlayProps> = ({
  viewport,
  viewportState,
  strokes,
  currentTool,
  isVectorLayer,
  selectedStrokeId = null,
  selectedStrokeIds = [],
  selectedAnchorIndex = -1,
  pickedPoints = [],
  preview,
  box,
  penPoints = [],
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewStrokes = useSyncExternalStore(preview.subscribe, preview.get);
  const pulled = useSyncExternalStore(box.subscribe, box.get);

  const show = isVectorLayer && NODE_TOOLS.includes(currentTool);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !viewport || !show) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { clientWidth, clientHeight } = canvas;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(clientWidth * ratio);
    const pixelHeight = Math.round(clientHeight * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, clientWidth, clientHeight);
    const S = (x: number, y: number) => viewport.canvasToScreen(x, y);

    const tracePath = (s: VectorStroke) => {
      const a = s.anchors;
      if (a.length === 0) return;
      ctx.beginPath();
      const p0 = S(a[0].x, a[0].y);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 0; i < a.length - 1; i++) {
        const c1 = S(a[i].cp2x ?? a[i].x, a[i].cp2y ?? a[i].y);
        const c2 = S(a[i + 1].cp1x ?? a[i + 1].x, a[i + 1].cp1y ?? a[i + 1].y);
        const p = S(a[i + 1].x, a[i + 1].y);
        ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
      }
    };

    const drawHandle = (ax: number, ay: number, hx: number | undefined, hy: number | undefined) => {
      if (hx === undefined || hy === undefined || Math.hypot(hx - ax, hy - ay) < 0.5) return;
      const a = S(ax, ay);
      const h = S(hx, hy);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(h.x, h.y);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.8)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(h.x, h.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    const drawAnchor = (x: number, y: number, corner: boolean, selected: boolean, size = 7) => {
      const p = S(x, y);
      if (p.x < -20 || p.y < -20 || p.x > clientWidth + 20 || p.y > clientHeight + 20) return;
      ctx.beginPath();
      if (corner) ctx.rect(p.x - size / 2, p.y - size / 2, size, size);
      else ctx.arc(p.x, p.y, size / 2 + 0.5, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#fbbf24' : '#0ea5e9';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    ctx.save();
    ctx.setLineDash([]);

    // Outline of selected stroke(s), so it is clear which line(s) are targeted
    const multiSelected = new Set<string>(selectedStrokeIds);
    if (selectedStrokeId) multiSelected.add(selectedStrokeId);
    if (multiSelected.size > 0 && !previewStrokes) {
      for (const s of strokes) {
        if (!multiSelected.has(s.id)) continue;
        tracePath(s);
        ctx.strokeStyle = s.id === selectedStrokeId ? 'rgba(14, 165, 233, 0.92)' : 'rgba(129, 140, 248, 0.85)';
        ctx.lineWidth = s.id === selectedStrokeId ? 1.8 : 1.5;
        ctx.stroke();
      }
    }

    // Guide lines of the strokes being edited or drawn with the pen
    for (const line of previewStrokes ?? []) {
      tracePath(line);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = '#0ea5e9';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (currentTool === 'vector_bezier') {
      penPoints.forEach((p, i) => {
        if (p.hx !== undefined && p.hy !== undefined && !p.corner) {
          drawHandle(p.x, p.y, p.hx, p.hy);
          drawHandle(p.x, p.y, 2 * p.x - p.hx, 2 * p.y - p.hy);
        }
        // The first point is where a click closes the path
        drawAnchor(p.x, p.y, true, i === 0 && penPoints.length >= 3, i === 0 ? 9 : 7);
      });
    } else {
      const edited = new Map((currentTool === 'vector_edit' && previewStrokes ? previewStrokes : []).map((s) => [s.id, s]));
      const inBox = pulled ? pointsInBox(strokes, pulled, S) : [];
      const picks = new Set([...pickedPoints, ...inBox].map((p) => `${p.strokeId} ${p.index}`));
      for (const stroke of strokes) {
        const s = edited.get(stroke.id) ?? stroke;
        const isSel = s.id === selectedStrokeId;
        const isMulti = multiSelected.has(s.id);
        if ((currentTool === 'vector_edit' || currentTool === 'vector_width') && isSel) {
          const zoom = viewport.getState().zoom || 1;
          if (currentTool === 'vector_edit') {
            for (const h of shownHandles(s, pickedPoints.length > 1 ? -1 : selectedAnchorIndex, MIN_HANDLE_PX / zoom)) {
              drawHandle(s.anchors[h.index].x, s.anchors[h.index].y, h.x, h.y);
            }
          }
          // Order 20: Local width drag handles along the selected anchor's normal
          const widthIdx = pickedPoints.length === 1 && pickedPoints[0].strokeId === s.id
            ? pickedPoints[0].index
            : selectedAnchorIndex;
          if (widthIdx >= 0 && widthIdx < s.anchors.length) {
            const wHandles = anchorWidthHandles(s, widthIdx, 16 / zoom);
            const anc = S(s.anchors[widthIdx].x, s.anchors[widthIdx].y);
            for (const wh of wHandles) {
              const p = S(wh.x, wh.y);
              ctx.save();
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(anc.x, anc.y);
              ctx.lineTo(p.x, p.y);
              ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
              ctx.lineWidth = 1.2;
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.translate(p.x, p.y);
              ctx.rotate(Math.PI / 4);
              ctx.fillStyle = '#f472b6';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.4;
              ctx.fillRect(-4, -4, 8, 8);
              ctx.strokeRect(-4, -4, 8, 8);
              ctx.restore();
            }
          }
        }
        s.anchors.forEach((a, i) => {
          const picked = picks.has(`${s.id} ${i}`);
          drawAnchor(a.x, a.y, isCornerAnchor(a), picked, picked ? 11 : isMulti ? 8 : 5);
        });
      }
    }
    if (pulled) {
      const a = S(pulled.from.x, pulled.from.y);
      const b = S(pulled.to.x, pulled.to.y);
      ctx.beginPath();
      ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.fillStyle = 'rgba(14, 165, 233, 0.12)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();
    // viewportState is a dependency on purpose: the viewport object itself never changes on
    // zoom / pan, so without it the anchors stayed where they were drawn before the view moved
  }, [viewport, viewportState, strokes, currentTool, show, selectedStrokeId, selectedStrokeIds, selectedAnchorIndex, pickedPoints, previewStrokes, pulled, penPoints]);

  if (!show) return null;

  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 z-20 h-full w-full" />;
};
