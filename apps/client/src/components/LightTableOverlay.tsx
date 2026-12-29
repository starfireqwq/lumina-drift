import { useI18n } from '../context/I18nContext';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { applyAffinePoint, invertAffine } from '@atelier/shared';
import {
  LightTableExternalRef,
  LightTableItemTransform,
  LightTableState,
  OnionPegOffset,
  externalRefsFor,
  getLightTableTransform,
  cleanLightTableTransform,
  lightTablePivot,
  lightTableTransformsEnabled,
  moveLightTablePivot,
  lightTableTransformToAffine,
  movePegPivot,
  FINISH_PEG_EDIT,
  pegOffsetToAffine,
  pegPivot,
  setPegOffset,
  updateLightTableTransform,
} from '../engine/lightTable';
import { getLightTableAssetUrl } from '../engine/lightTableAssets';

export interface LightTableOverlayProps {
  lightTable: LightTableState;
  activeFolderId: string | null;
  currentCelId: string | null;
  canvasWidth: number;
  canvasHeight: number;
  /** Interactive on-canvas reference drag/scale/rotate mode */
  dragMode: boolean;
  onExitDragMode?: () => void;
  selectedRefId: string | null;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  onUpdateLightTable: (fn: (s: LightTableState) => LightTableState) => void;
  /** Out-of-Pegs (離位描繪): the onion-skin drawing whose handles are shown (null = none) */
  pegTarget?: { celId: string; offset: OnionPegOffset } | null;
  /** Accessible name of the out-of-pegs handles */
  pegLabel?: string;
  pivotLabel?: string;
}

type DragKind = 'move' | 'scale' | 'rotate' | 'pivot';

interface PegDrag {
  kind: DragKind;
  pointerId: number;
  celId: string;
  start: OnionPegOffset;
  startCanvas: { x: number; y: number };
  /** Where the pivot shows (it stays put while rotating / scaling) */
  center: { x: number; y: number };
  startDist: number;
  startAngle: number;
}

interface DragState {
  kind: DragKind;
  pointerId: number;
  refId: string;
  startCanvas: { x: number; y: number };
  startTransform: LightTableItemTransform;
  centerCanvas: { x: number; y: number };
  startDist: number;
  startAngle: number;
}

/**
 * Local-only overlay for Phase E2 Light Table:
 * 1. Renders local IndexedDB external reference images aligned to canvas coordinates with full
 *    per-reference transform (position, scale, rotation, flipX/Y), opacity, and tint styling.
 * 2. When `dragMode` is active, renders interactive move/scale/rotate handles for the currently
 *    selected reference (either a canvas cel or an external image) without touching layer pixels.
 */
export const LightTableOverlay: React.FC<LightTableOverlayProps> = ({
  lightTable,
  activeFolderId,
  currentCelId,
  canvasWidth,
  canvasHeight,
  dragMode,
  onExitDragMode,
  selectedRefId,
  canvasToScreen,
  screenToCanvas,
  onUpdateLightTable,
  pegTarget = null,
  pegLabel,
  pivotLabel,
}) => {
  const visibleExternalRefs = useMemo(
    () => externalRefsFor(lightTable, activeFolderId, currentCelId, { visibleOnly: true }),
    [lightTable, activeFolderId, currentCelId]
  );

  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const dragRef = useRef<DragState | null>(null);
  const { t } = useI18n();
  const transformsEnabled = lightTableTransformsEnabled(lightTable);
  const pegDragRef = useRef<PegDrag | null>(null);
  useEffect(() => {
    const cancel = () => { dragRef.current = null; pegDragRef.current = null; };
    window.addEventListener('blur', cancel);
    return () => { cancel(); window.removeEventListener('blur', cancel); };
  }, [pegTarget?.celId, dragMode, selectedRefId, transformsEnabled, lightTable.enabled]);

  useEffect(() => {
    let cancelled = false;
    const missing = visibleExternalRefs.filter((r) => !assetUrls[r.id]);
    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async (ref) => [ref.id, await getLightTableAssetUrl(ref.id)] as const)
    ).then((pairs) => {
      if (cancelled) return;
      const patch: Record<string, string> = {};
      for (const [id, url] of pairs) {
        if (url) patch[id] = url;
      }
      if (Object.keys(patch).length > 0) {
        setAssetUrls((prev) => ({ ...prev, ...patch }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visibleExternalRefs, assetUrls]);

  useEffect(() => {
    const onPegMove = (e: PointerEvent) => {
      const drag = pegDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return false;
      const cur = screenToCanvas(e.clientX, e.clientY);
      const base = drag.start;
      let next: OnionPegOffset = base;
      if (drag.kind === 'move') {
        next = {
          ...base,
          x: Math.round((base.x + cur.x - drag.startCanvas.x) * 10) / 10,
          y: Math.round((base.y + cur.y - drag.startCanvas.y) * 10) / 10,
        };
      } else if (drag.kind === 'scale') {
        const dist = Math.hypot(cur.x - drag.center.x, cur.y - drag.center.y);
        const factor = Math.max(0.05, dist / Math.max(12, drag.startDist));
        next = { ...base, scale: Math.max(0.1, Math.min(5, Math.round(base.scale * factor * 100) / 100)) };
      } else if (drag.kind === 'rotate') {
        const angle = Math.atan2(cur.y - drag.center.y, cur.x - drag.center.x);
        let deg = base.rotation + ((angle - drag.startAngle) * 180) / Math.PI;
        while (deg > 180) deg -= 360;
        while (deg < -180) deg += 360;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        next = { ...base, rotation: Math.round(deg * 10) / 10 };
      } else {
        // The pivot goes where the pointer is, on the drawing as it shows: the drawing stays put
        const m = pegOffsetToAffine(base, canvasWidth, canvasHeight);
        const inv = m.isIdentity ? null : invertAffine(m);
        const local = inv ? applyAffinePoint(inv, cur.x, cur.y) : cur;
        next = movePegPivot(base, { x: Math.round(local.x * 10) / 10, y: Math.round(local.y * 10) / 10 }, canvasWidth, canvasHeight);
      }
      onUpdateLightTable((s) => setPegOffset(s, drag.celId, next));
      return true;
    };
    const onMove = (e: PointerEvent) => {
      if (onPegMove(e)) return;
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      const cur = screenToCanvas(e.clientX, e.clientY);
      const base = drag.startTransform;
      if (drag.kind === 'pivot') {
        const m = lightTableTransformToAffine(base, canvasWidth, canvasHeight);
        const inv = invertAffine(m);
        if (!inv) return;
        const local = applyAffinePoint(inv, drag.centerCanvas.x + cur.x - drag.startCanvas.x,
          drag.centerCanvas.y + cur.y - drag.startCanvas.y);
        const moved = moveLightTablePivot(base, local.x, local.y, canvasWidth, canvasHeight);
        const { x, y, pivotX, pivotY } = cleanLightTableTransform(moved);
        // Stop at the storage limits instead of clamping the pin and compensation independently.
        if (x !== moved.x || y !== moved.y || pivotX !== moved.pivotX || pivotY !== moved.pivotY) return;
        onUpdateLightTable((s) => updateLightTableTransform(s, drag.refId, { x, y, pivotX, pivotY }));
      } else if (drag.kind === 'move') {
        const dx = cur.x - drag.startCanvas.x;
        const dy = cur.y - drag.startCanvas.y;
        onUpdateLightTable((s) =>
          updateLightTableTransform(s, drag.refId, {
            x: Math.round((base.x + dx) * 10) / 10,
            y: Math.round((base.y + dy) * 10) / 10,
          })
        );
      } else if (drag.kind === 'scale') {
        const dist = Math.hypot(cur.x - drag.centerCanvas.x, cur.y - drag.centerCanvas.y);
        const factor = dist / Math.max(1e-6, drag.startDist);
        const nextScale = Math.max(0.1, Math.min(5, Math.round(base.scale * factor * 100) / 100));
        onUpdateLightTable((s) => updateLightTableTransform(s, drag.refId, { scale: nextScale }));
      } else if (drag.kind === 'rotate') {
        const angle = Math.atan2(cur.y - drag.centerCanvas.y, cur.x - drag.centerCanvas.x);
        let deg = base.rotation + ((angle - drag.startAngle) * 180) / Math.PI;
        while (deg > 180) deg -= 360;
        while (deg < -180) deg += 360;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        onUpdateLightTable((s) =>
          updateLightTableTransform(s, drag.refId, { rotation: Math.round(deg * 10) / 10 })
        );
      }
    };
    const onUp = (e: PointerEvent) => {
      if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
        dragRef.current = null;
      }
      if (pegDragRef.current && pegDragRef.current.pointerId === e.pointerId) pegDragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [screenToCanvas, onUpdateLightTable, canvasWidth, canvasHeight]);

  const showRefs = lightTable.enabled && (visibleExternalRefs.length > 0 || (dragMode && Boolean(selectedRefId)));
  if (!showRefs && !pegTarget) return null;

  // Compute canvas->screen 2D affine matrix from 3 basis points (0,0), (1,0), (0,1)
  const o = canvasToScreen(0, 0);
  const ex = canvasToScreen(1, 0);
  const ey = canvasToScreen(0, 1);
  const c2s = {
    a: ex.x - o.x,
    b: ex.y - o.y,
    c: ey.x - o.x,
    d: ey.y - o.y,
    tx: o.x,
    ty: o.y,
  };

  const renderExternalRef = (ref: LightTableExternalRef) => {
    const url = assetUrls[ref.id];
    if (!url) return null;
    const tr = getLightTableTransform(lightTable, ref.id);
    const m = lightTableTransformToAffine(tr, canvasWidth, canvasHeight, transformsEnabled);
    // Fit external image initially centered inside canvas bounds
    const fitScale = Math.min(1, canvasWidth / Math.max(1, ref.width), canvasHeight / Math.max(1, ref.height));
    const drawW = ref.width * fitScale;
    const drawH = ref.height * fitScale;
    const left = (canvasWidth - drawW) / 2;
    const top = (canvasHeight - drawH) / 2;
    const opacity = Math.max(0.02, Math.min(1, lightTable.opacity * tr.opacity));
    const filterId = `lt-tint-${ref.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const hasTint = tr.tintMode !== 'original' && Boolean(tr.tint);

    return (
      <g
        key={ref.id}
        transform={`matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.tx} ${m.ty})`}
        opacity={opacity}
      >
        {hasTint && (
          <defs>
            <filter id={filterId} colorInterpolationFilters="sRGB">
              <feFlood floodColor={tr.tint!} floodOpacity={tr.tintMode === 'shade' ? 0.65 : 0.9} result="flood" />
              <feComposite in="flood" in2="SourceAlpha" operator="in" result="colored" />
              {tr.tintMode === 'shade' ? (
                <feBlend in="SourceGraphic" in2="colored" mode="multiply" />
              ) : (
                <feMerge>
                  <feMergeNode in="colored" />
                </feMerge>
              )}
            </filter>
          </defs>
        )}
        <image
          href={url}
          x={left}
          y={top}
          width={drawW}
          height={drawH}
          preserveAspectRatio="none"
          filter={hasTint ? `url(#${filterId})` : undefined}
        />
      </g>
    );
  };

  // Out-of-Pegs handles: the moved onion-skin drawing's box, rotate dot, scale corners and pivot
  let pegNode: React.ReactNode = null;
  if (pegTarget) {
    const off = pegTarget.offset;
    const m = pegOffsetToAffine(off, canvasWidth, canvasHeight);
    const corners = [[0, 0], [canvasWidth, 0], [canvasWidth, canvasHeight], [0, canvasHeight]]
      .map(([x, y]) => applyAffinePoint(m, x, y))
      .map((p) => canvasToScreen(p.x, p.y));
    const piv = pegPivot(off, canvasWidth, canvasHeight);
    const centerCanvas = { x: piv.x + off.x, y: piv.y + off.y };
    const center = canvasToScreen(centerCanvas.x, centerCanvas.y);
    const topMid = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 };
    const midCanvas = applyAffinePoint(m, canvasWidth / 2, canvasHeight / 2);
    const boxMid = canvasToScreen(midCanvas.x, midCanvas.y);
    const dx = topMid.x - boxMid.x;
    const dy = topMid.y - boxMid.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const rot = { x: topMid.x + (dx / len) * 26, y: topMid.y + (dy / len) * 26 };
    const begin = (kind: PegDrag['kind']) => (e: React.PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      const startCanvas = screenToCanvas(e.clientX, e.clientY);
      if (pegDragRef.current || e.button !== 0) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pegDragRef.current = {
        kind,
        pointerId: e.pointerId,
        celId: pegTarget.celId,
        start: { ...off },
        startCanvas,
        center: centerCanvas,
        startDist: Math.hypot(startCanvas.x - centerCanvas.x, startCanvas.y - centerCanvas.y),
        startAngle: Math.atan2(startCanvas.y - centerCanvas.y, startCanvas.x - centerCanvas.x),
      };
    };
    const poly = corners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    pegNode = (
      <g data-testid="onion-pegs-handles" data-peg-cel={pegTarget.celId} aria-label={pegLabel} className="atelier-pegs-handles">
        <polygon points={poly} fill="rgba(56, 189, 248, 0.05)" stroke="#38bdf8" strokeWidth={1.75} strokeDasharray="7 4"
          data-testid="onion-pegs-move" className="pointer-events-auto cursor-move touch-none" onPointerDown={begin('move')} />
        <line x1={topMid.x} y1={topMid.y} x2={rot.x} y2={rot.y} stroke="#38bdf8" strokeWidth={1.5} />
        <g transform={`translate(${rot.x}, ${rot.y})`} data-testid="onion-pegs-rotate" className="pointer-events-auto cursor-grab touch-none" onPointerDown={begin('rotate')}>
          <circle r={17} fill="transparent" />
          <circle r={10} fill="#0f172a" stroke="#38bdf8" strokeWidth={2} />
          <path d="M5 0a5 5 0 1 1-2-4L5-2M5-6v4H1" fill="none" stroke="white" strokeWidth={1.6} />
        </g>
        {corners.map((pt, idx) => {
          const angle = Math.atan2(pt.y - boxMid.y, pt.x - boxMid.x);
          const x = pt.x + 36 * Math.cos(angle);
          const y = pt.y + 36 * Math.sin(angle);
          return (
            <g key={idx} data-testid={`onion-pegs-rotate-${idx}`} className="pointer-events-auto cursor-grab touch-none"
              onPointerDown={begin('rotate')}>
              <line x1={pt.x} y1={pt.y} x2={x} y2={y} stroke="#38bdf8" strokeDasharray="3 3" />
              <circle cx={x} cy={y} r={17} fill="transparent" />
              <circle cx={x} cy={y} r={10} fill="#0f172a" stroke="#38bdf8" strokeWidth={2} />
              <path transform={`translate(${x}, ${y})`} d="M5 0a5 5 0 1 1-2-4L5-2M5-6v4H1" fill="none" stroke="white" strokeWidth={1.6} />
            </g>
          );
        })}
        {corners.map((pt, idx) => (
          <g key={`peg-c-${idx}`} transform={`translate(${pt.x}, ${pt.y})`} data-testid={`onion-pegs-scale-${idx}`}
            className="pointer-events-auto cursor-nwse-resize touch-none" onPointerDown={begin('scale')}>
            <circle r={17} fill="transparent" />
            <rect x={-5} y={-5} width={10} height={10} rx={2} fill="#0f172a" stroke="#38bdf8" strokeWidth={2} />
          </g>
        ))}
        <g transform={`translate(${center.x}, ${center.y})`} data-testid="onion-pegs-pivot" aria-label={pivotLabel}
          className="pointer-events-auto cursor-crosshair touch-none" onPointerDown={begin('pivot')}>
          <circle r={14} fill="transparent" />
          <circle r={7} fill="rgba(15, 23, 42, 0.65)" stroke="#f472b6" strokeWidth={2} />
          <line x1={-11} y1={0} x2={11} y2={0} stroke="#f472b6" strokeWidth={1.5} />
          <line x1={0} y1={-11} x2={0} y2={11} stroke="#f472b6" strokeWidth={1.5} />
        </g>
      </g>
    );
  }

  // Interactive reference handle box when dragMode is enabled
  let handleNode: React.ReactNode = null;
  if (showRefs && dragMode && selectedRefId && transformsEnabled && !pegTarget) {
    const tr = getLightTableTransform(lightTable, selectedRefId);
    const m = lightTableTransformToAffine(tr, canvasWidth, canvasHeight);
    const ext = visibleExternalRefs.find((r) => r.id === selectedRefId);
    const fitScale = ext
      ? Math.min(1, canvasWidth / Math.max(1, ext.width), canvasHeight / Math.max(1, ext.height))
      : 1;
    const boxW = ext ? ext.width * fitScale : canvasWidth;
    const boxH = ext ? ext.height * fitScale : canvasHeight;
    const left = (canvasWidth - boxW) / 2;
    const top = (canvasHeight - boxH) / 2;
    const canvasCorners = [
      applyAffinePoint(m, left, top),
      applyAffinePoint(m, left + boxW, top),
      applyAffinePoint(m, left + boxW, top + boxH),
      applyAffinePoint(m, left, top + boxH),
    ];
    const pivot = lightTablePivot(tr, canvasWidth, canvasHeight);
    const centerCanvas = { x: pivot.x + tr.x, y: pivot.y + tr.y };
    const pin = canvasToScreen(centerCanvas.x, centerCanvas.y);
    const screenCorners = canvasCorners.map((p) => canvasToScreen(p.x, p.y));
    const screenCenter = {
      x: (screenCorners[0].x + screenCorners[2].x) / 2,
      y: (screenCorners[0].y + screenCorners[2].y) / 2,
    };
    const poly = screenCorners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const topMid = {
      x: (screenCorners[0].x + screenCorners[1].x) / 2,
      y: (screenCorners[0].y + screenCorners[1].y) / 2,
    };
    const dx = topMid.x - screenCenter.x;
    const dy = topMid.y - screenCenter.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const rotHandle = { x: topMid.x + (dx / len) * 24, y: topMid.y + (dy / len) * 24 };

    const begin = (kind: DragKind) => (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const startCanvas = screenToCanvas(e.clientX, e.clientY);
      dragRef.current = {
        kind,
        pointerId: e.pointerId,
        refId: selectedRefId,
        startCanvas,
        startTransform: { ...tr },
        centerCanvas,
        startDist: Math.hypot(startCanvas.x - centerCanvas.x, startCanvas.y - centerCanvas.y),
        startAngle: Math.atan2(startCanvas.y - centerCanvas.y, startCanvas.x - centerCanvas.x),
      };
    };

    handleNode = (
      <g data-testid="light-table-drag-handles">
        <polygon
          points={poly}
          fill="rgba(245, 158, 11, 0.04)"
          stroke="#f59e0b"
          strokeWidth={1.75}
          strokeDasharray="6 4"
          className="pointer-events-auto cursor-move touch-none"
          onPointerDown={begin('move')}
        />
        <line x1={topMid.x} y1={topMid.y} x2={rotHandle.x} y2={rotHandle.y} stroke="#f59e0b" strokeWidth={1.5} />
        <g
          transform={`translate(${rotHandle.x}, ${rotHandle.y})`}
          className="pointer-events-auto cursor-grab touch-none"
          onPointerDown={begin('rotate')}
        >
          <circle r={12} fill="transparent" />
          <circle r={5.5} fill="#0f172a" stroke="#f59e0b" strokeWidth={2} />
        </g>
        {screenCorners.map((pt, idx) => {
          const angle = Math.atan2(pt.y - screenCenter.y, pt.x - screenCenter.x);
          const x = pt.x + 36 * Math.cos(angle);
          const y = pt.y + 36 * Math.sin(angle);
          return (
            <g key={idx} data-testid={`light-table-rotate-${idx}`} className="pointer-events-auto cursor-grab touch-none"
              onPointerDown={begin('rotate')}>
              <line x1={pt.x} y1={pt.y} x2={x} y2={y} stroke="#f59e0b" strokeDasharray="3 3" />
              <circle cx={x} cy={y} r={17} fill="transparent" />
              <circle cx={x} cy={y} r={10} fill="#0f172a" stroke="#f59e0b" strokeWidth={2} />
              <path transform={`translate(${x}, ${y})`} d="M5 0a5 5 0 1 1-2-4L5-2M5-6v4H1" fill="none" stroke="white" strokeWidth={1.6} />
            </g>
          );
        })}
        {screenCorners.map((pt, idx) => (
          <g
            key={`lt-c-${idx}`}
            transform={`translate(${pt.x}, ${pt.y})`}
            className="pointer-events-auto cursor-nwse-resize touch-none"
            onPointerDown={begin('scale')}
          >
            <circle r={12} fill="transparent" />
            <rect x={-5} y={-5} width={10} height={10} rx={2} fill="#0f172a" stroke="#f59e0b" strokeWidth={2} />
          </g>
        ))}
        <g transform={`translate(${pin.x}, ${pin.y})`} data-testid="light-table-drag-pivot"
          aria-label={t.animation.lightPivotLabel} className="pointer-events-auto cursor-crosshair touch-none"
          onPointerDown={begin('pivot')}>
          <circle r={17} fill="transparent" />
          <circle r={8} fill="#0f172a" stroke="#f59e0b" strokeWidth={2} />
          <path d="M-12 0H12M0-12V12" stroke="#f9a8d4" strokeWidth={2} />
        </g>
      </g>
    );
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[20] select-none overflow-hidden"
      data-testid="light-table-overlay"
    >
      <svg className="h-full w-full overflow-visible">
        {showRefs && (
          <g transform={`matrix(${c2s.a} ${c2s.b} ${c2s.c} ${c2s.d} ${c2s.tx} ${c2s.ty})`}>
            {visibleExternalRefs.map(renderExternalRef)}
          </g>
        )}
        {handleNode}
        {pegNode}
      </svg>
      {showRefs && dragMode && selectedRefId && !pegTarget && (
        <button type="button" data-testid="light-table-drag-done"
          className="pointer-events-auto absolute right-3 top-3 min-h-9 rounded-md bg-amber-800 px-3 text-sm text-white"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); dragRef.current = null; onExitDragMode?.(); }}>
          {t.animation.lightFinishDrag} · Esc
        </button>
      )}
      {pegTarget && (
        <button type="button" data-testid="onion-pegs-done"
          className="pointer-events-auto absolute right-3 top-3 min-h-9 rounded-md bg-sky-800 px-3 text-sm text-white"
          onPointerDown={e => e.stopPropagation()}
          onClick={() => { pegDragRef.current = null; window.dispatchEvent(new Event(FINISH_PEG_EDIT)); }}>
          {t.animation.finishPegs} · Esc
        </button>
      )}
    </div>
  );
};
