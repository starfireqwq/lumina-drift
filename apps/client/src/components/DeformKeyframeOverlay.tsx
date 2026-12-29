import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type DeformAnimMeta,
  type DeformPinRest,
  evaluateDeformKeyframeAt,
  normalizeDeformGridSize,
  upsertDeformKeyframe,
} from '@atelier/shared';
import { useI18n } from '../context/I18nContext';

export interface DeformKeyframeOverlayProps {
  meta: DeformAnimMeta;
  currentFrame: number;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  canEdit: boolean;
  onCommitMeta: (next: DeformAnimMeta) => void;
  onAddPinAt?: (x: number, y: number) => void;
  onDeletePin?: (pinId: string) => void;
  addPinMode?: boolean;
  selectedPinId?: string | null;
  onSelectPin?: (pinId: string | null) => void;
}

const EDITABLE_TARGET = 'input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
const NON_CANVAS_TARGET = `[data-deform-overlay-control], [data-tool-window], button, ${EDITABLE_TARGET}`;
const PIN_TAP_SLOP = 8;

export function shouldHandleOverlayDoubleClick(
  event: Pick<MouseEvent, 'clientX' | 'clientY' | 'composedPath'>,
  bounds: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>,
  surface: EventTarget,
): boolean {
  const { clientX, clientY } = event;
  if (clientX < bounds.left || clientX >= bounds.right || clientY < bounds.top || clientY >= bounds.bottom) return false;

  // The hit may be the viewport itself. Only inspect controls on the path inside it.
  const path = event.composedPath();
  const surfaceIndex = path.indexOf(surface);
  return surfaceIndex >= 0 && !path.slice(0, surfaceIndex).some((node) =>
    'matches' in node && typeof node.matches === 'function' && node.matches(NON_CANVAS_TARGET),
  );
}

export function computeDeleteButtonPos(center: { x: number; y: number }, rotation: number) {
  return { x: center.x - 24 * Math.cos(rotation), y: center.y - 24 * Math.sin(rotation) };
}

type DragState = { pointerId: number } & (
  | { kind: 'pin'; pinId: string; startCx: number; startCy: number; origDx: number; origDy: number }
  | { kind: 'pin-rot'; pinId: string; centerX: number; centerY: number; startAngle: number; origRot: number }
  | { kind: 'grid'; index: number; startCx: number; startCy: number; origDx: number; origDy: number }
);

export const DeformKeyframeOverlay: React.FC<DeformKeyframeOverlayProps> = ({
  meta,
  currentFrame,
  canvasToScreen,
  screenToCanvas,
  canEdit,
  onCommitMeta,
  onAddPinAt,
  onDeletePin,
  addPinMode = false,
  selectedPinId: controlledPinId,
  onSelectPin,
}) => {
  const { t } = useI18n();
  const [localPinId, setLocalPinId] = useState<string | null>(null);
  const selectedPinId = controlledPinId === undefined ? localPinId : controlledPinId;
  const selectPin = useCallback((pinId: string | null) => {
    if (controlledPinId === undefined) setLocalPinId(pinId);
    onSelectPin?.(pinId);
  }, [controlledPinId, onSelectPin]);
  const [draftMeta, setDraftMeta] = useState<DeformAnimMeta | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const activePointersRef = useRef(new Set<number>());
  const pinTapRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const activeMeta = draftMeta ?? meta;
  const canEditPins = canEdit && activeMeta.mode === 'puppet';
  const placingPins = canEditPins && addPinMode && Boolean(onAddPinAt);
  const pins: DeformPinRest[] = activeMeta.pins ?? [];
  const evaluated = useMemo(
    () => evaluateDeformKeyframeAt(activeMeta, currentFrame),
    [activeMeta, currentFrame]
  );

  const cols = normalizeDeformGridSize(activeMeta.gridCols, 4);
  const rows = normalizeDeformGridSize(activeMeta.gridRows, 4);

  const applyDraft = (drag: DragState, cx: number, cy: number): DeformAnimMeta => {
    const existingKf = meta.keyframes.find((k) => k.frame === currentFrame);
    const baseEval = evaluateDeformKeyframeAt(meta, currentFrame);
    if (drag.kind === 'pin') {
      const nextPins: Record<string, { dx: number; dy: number; rotation?: number }> = {};
      for (const p of meta.pins ?? []) {
        const d = baseEval.pins[p.id];
        nextPins[p.id] = { dx: d?.dx ?? 0, dy: d?.dy ?? 0, rotation: d?.rotation ?? 0 };
      }
      const prevRot = nextPins[drag.pinId]?.rotation ?? 0;
      nextPins[drag.pinId] = {
        dx: drag.origDx + (cx - drag.startCx),
        dy: drag.origDy + (cy - drag.startCy),
        rotation: prevRot,
      };
      return {
        ...meta,
        keyframes: upsertDeformKeyframe(meta.keyframes, {
          frame: currentFrame,
          easing: existingKf?.easing ?? 'easeInOut',
          ...(existingKf?.bezier ? { bezier: existingKf.bezier } : {}),
          pins: nextPins,
        }),
      };
    }
    if (drag.kind === 'pin-rot') {
      const angle = Math.atan2(cy - drag.centerY, cx - drag.centerX);
      const nextPins: Record<string, { dx: number; dy: number; rotation?: number }> = {};
      for (const p of meta.pins ?? []) {
        const d = baseEval.pins[p.id];
        nextPins[p.id] = { dx: d?.dx ?? 0, dy: d?.dy ?? 0, rotation: d?.rotation ?? 0 };
      }
      const prev = nextPins[drag.pinId] ?? { dx: 0, dy: 0, rotation: 0 };
      nextPins[drag.pinId] = { ...prev, rotation: drag.origRot + (angle - drag.startAngle) };
      return {
        ...meta,
        keyframes: upsertDeformKeyframe(meta.keyframes, {
          frame: currentFrame,
          easing: existingKf?.easing ?? 'easeInOut',
          ...(existingKf?.bezier ? { bezier: existingKf.bezier } : {}),
          pins: nextPins,
        }),
      };
    }
    const nextDeltas =
      baseEval.gridDeltas.length === (cols + 1) * (rows + 1) * 2
        ? [...baseEval.gridDeltas]
        : new Array((cols + 1) * (rows + 1) * 2).fill(0);
    nextDeltas[drag.index * 2] = drag.origDx + (cx - drag.startCx);
    nextDeltas[drag.index * 2 + 1] = drag.origDy + (cy - drag.startCy);
    return {
      ...meta,
      keyframes: upsertDeformKeyframe(meta.keyframes, {
        frame: currentFrame,
        easing: existingKf?.easing ?? 'easeInOut',
        ...(existingKf?.bezier ? { bezier: existingKf.bezier } : {}),
        gridDeltas: nextDeltas,
      }),
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    setDraftMeta(applyDraft(drag, x, y));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    setDraftMeta(null);
    if (e.type === 'pointercancel' && drag.kind !== 'grid') return;
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    const moved = drag.kind === 'pin-rot'
      ? Math.atan2(y - drag.centerY, x - drag.centerX) !== drag.startAngle
      : x !== drag.startCx || y !== drag.startCy;
    if (drag.kind === 'grid' || moved) onCommitMeta(applyDraft(drag, x, y));
  };

  useEffect(() => {
    if (!canEditPins || !onAddPinAt) return;
    const handleDoubleClick = (event: MouseEvent) => {
      const overlay = overlayRef.current;
      const surface = overlay?.closest('.atelier-canvas-viewport') ?? overlay?.parentElement;
      if (!overlay || !surface || dragRef.current || event.button !== 0) return;
      if (!shouldHandleOverlayDoubleClick(event, overlay.getBoundingClientRect(), surface)) return;
      const { x, y } = screenToCanvas(event.clientX, event.clientY);
      onAddPinAt(x, y);
    };
    window.addEventListener('dblclick', handleDoubleClick, true);
    return () => window.removeEventListener('dblclick', handleDoubleClick, true);
  }, [canEditPins, onAddPinAt, screenToCanvas]);

  useEffect(() => {
    if (!placingPins) return;
    const activePointers = activePointersRef.current;
    const onDown = (event: PointerEvent) => {
      activePointers.add(event.pointerId);
      if (activePointers.size > 1) pinTapRef.current = null;
    };
    const onEnd = (event: PointerEvent) => {
      activePointers.delete(event.pointerId);
      if (event.type === 'pointercancel' && pinTapRef.current?.pointerId === event.pointerId) pinTapRef.current = null;
    };
    const reset = () => {
      activePointers.clear();
      pinTapRef.current = null;
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      window.removeEventListener('blur', reset);
      reset();
    };
  }, [placingPins]);

  const deletePin = useCallback((pinId: string) => {
    if (!canEditPins || !onDeletePin || pins.length <= 1) return;
    onDeletePin(pinId);
    if (selectedPinId === pinId) selectPin(null);
  }, [canEditPins, onDeletePin, pins.length, selectedPinId, selectPin]);

  useEffect(() => {
    if (!canEditPins || !onDeletePin || pins.length <= 1 || !pins.some((pin) => pin.id === selectedPinId)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!selectedPinId || dragRef.current || event.defaultPrevented || event.repeat ||
        (event.key !== 'Delete' && event.key !== 'Backspace')) return;
      if (event.target instanceof Element && (event.target.closest(EDITABLE_TARGET) ||
        (event.target instanceof HTMLElement && event.target.isContentEditable))) return;
      event.preventDefault();
      event.stopPropagation();
      deletePin(selectedPinId);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [canEditPins, deletePin, onDeletePin, pins, selectedPinId]);

  const meshPoints = useMemo(() => {
    if (activeMeta.mode !== 'mesh') return [];
    const pts: Array<{ index: number; col: number; row: number; cx: number; cy: number; sx: number; sy: number }> = [];
    const b = activeMeta.bounds;
    const stride = cols + 1;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const index = r * stride + c;
        const dx = evaluated.gridDeltas[index * 2] ?? 0;
        const dy = evaluated.gridDeltas[index * 2 + 1] ?? 0;
        const cx = b.minX + (c / cols) * b.width + dx;
        const cy = b.minY + (r / rows) * b.height + dy;
        const sp = canvasToScreen(cx, cy);
        pts.push({ index, col: c, row: r, cx, cy, sx: sp.x, sy: sp.y });
      }
    }
    return pts;
  }, [activeMeta, cols, rows, evaluated.gridDeltas, canvasToScreen]);

  return (
    <div
      ref={overlayRef}
      data-testid="deform-keyframe-overlay"
      className="pointer-events-none absolute inset-0 z-[24] overflow-hidden select-none"
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg className="h-full w-full overflow-visible">
        {placingPins && (
          <rect
            data-testid="deform-add-pin-backdrop"
            data-deform-overlay-control=""
            width="100%"
            height="100%"
            fill="transparent"
            className="pointer-events-auto cursor-crosshair"
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button !== 0 || !e.isPrimary || dragRef.current || activePointersRef.current.size !== 1) return;
              pinTapRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              e.stopPropagation();
              const tap = pinTapRef.current;
              if (tap?.pointerId === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > PIN_TAP_SLOP) {
                pinTapRef.current = null;
              }
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              const tap = pinTapRef.current;
              if (tap?.pointerId !== e.pointerId) return;
              pinTapRef.current = null;
              if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > PIN_TAP_SLOP) return;
              const { x, y } = screenToCanvas(e.clientX, e.clientY);
              onAddPinAt?.(x, y);
            }}
            onPointerCancel={(e) => e.stopPropagation()}
            onLostPointerCapture={(e) => {
              e.stopPropagation();
              if (pinTapRef.current?.pointerId === e.pointerId) pinTapRef.current = null;
            }}
          />
        )}
        {activeMeta.mode === 'mesh' &&
          meshPoints.map((pt) => {
            const stride = cols + 1;
            const right = pt.col < cols ? meshPoints[pt.row * stride + pt.col + 1] : null;
            const down = pt.row < rows ? meshPoints[(pt.row + 1) * stride + pt.col] : null;
            return (
              <g key={`lines-${pt.index}`}>
                {right && (
                  <line
                    x1={pt.sx}
                    y1={pt.sy}
                    x2={right.sx}
                    y2={right.sy}
                    stroke="rgba(99,102,241,0.72)"
                    strokeWidth={1.25}
                  />
                )}
                {down && (
                  <line
                    x1={pt.sx}
                    y1={pt.sy}
                    x2={down.sx}
                    y2={down.sy}
                    stroke="rgba(99,102,241,0.72)"
                    strokeWidth={1.25}
                  />
                )}
              </g>
            );
          })}
        {activeMeta.mode === 'mesh' &&
          meshPoints.map((pt) => (
            <circle
              key={`pt-${pt.index}`}
              cx={pt.sx}
              cy={pt.sy}
              r={6}
              fill="#6366f1"
              stroke="#ffffff"
              strokeWidth={1.75}
              className={canEdit ? 'pointer-events-auto cursor-grab active:cursor-grabbing' : ''}
              data-testid={`deform-grid-pt-${pt.index}`}
              onPointerDown={(e) => {
                if (!canEdit) return;
                e.stopPropagation();
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                const start = screenToCanvas(e.clientX, e.clientY);
                dragRef.current = {
                  pointerId: e.pointerId,
                  kind: 'grid',
                  index: pt.index,
                  startCx: start.x,
                  startCy: start.y,
                  origDx: evaluated.gridDeltas[pt.index * 2] ?? 0,
                  origDy: evaluated.gridDeltas[pt.index * 2 + 1] ?? 0,
                };
              }}
            />
          ))}

        {activeMeta.mode === 'puppet' &&
          pins.map((pin) => {
            const d = evaluated.pins[pin.id] ?? { dx: 0, dy: 0, rotation: 0 };
            const cx = pin.restX + d.dx;
            const cy = pin.restY + d.dy;
            const sp = canvasToScreen(cx, cy);
            const selected = selectedPinId === pin.id;
            const rotR = 32; // Keep the two 16px touch radii tangent.
            const rx = sp.x + Math.cos(d.rotation) * rotR;
            const ry = sp.y + Math.sin(d.rotation) * rotR;
            const deletePos = computeDeleteButtonPos(sp, d.rotation);
            return (
              <g key={pin.id} data-deform-overlay-control="">
                {selected && (
                  <>
                    <line
                      x1={sp.x}
                      y1={sp.y}
                      x2={rx}
                      y2={ry}
                      stroke="#fbbf24"
                      strokeWidth={1.5}
                    />
                    <g className={canEdit ? 'pointer-events-auto cursor-alias' : ''}
                      onPointerDown={(e) => {
                        if (!canEdit) return;
                        e.stopPropagation();
                        if (e.button !== 0 || !e.isPrimary || dragRef.current) return;
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                        const start = screenToCanvas(e.clientX, e.clientY);
                        dragRef.current = {
                          pointerId: e.pointerId,
                          kind: 'pin-rot',
                          pinId: pin.id,
                          centerX: cx,
                          centerY: cy,
                          startAngle: Math.atan2(start.y - cy, start.x - cx),
                          origRot: d.rotation,
                        };
                      }}>
                      <circle cx={rx} cy={ry} r={16} fill="transparent" />
                      <circle
                        cx={rx}
                        cy={ry}
                        r={5.5}
                        fill="#fbbf24"
                        stroke="#111827"
                        strokeWidth={1.5}
                      />
                    </g>
                  </>
                )}
                <g className={canEdit ? 'pointer-events-auto cursor-grab active:cursor-grabbing' : ''}
                  data-testid={`deform-pin-${pin.id}`}
                  onPointerDown={(e) => {
                    if (!canEdit) return;
                    e.stopPropagation();
                    if (e.button !== 0 || !e.isPrimary || dragRef.current) return;
                    selectPin(pin.id);
                    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                    const start = screenToCanvas(e.clientX, e.clientY);
                    dragRef.current = {
                      pointerId: e.pointerId,
                      kind: 'pin',
                      pinId: pin.id,
                      startCx: start.x,
                      startCy: start.y,
                      origDx: d.dx,
                      origDy: d.dy,
                    };
                  }}
                  onContextMenu={(e) => {
                    if (!canEdit || !onDeletePin) return;
                    e.preventDefault();
                    e.stopPropagation();
                    deletePin(pin.id);
                  }}>
                  <circle cx={sp.x} cy={sp.y} r={16} fill="transparent" />
                  <circle
                    cx={sp.x}
                    cy={sp.y}
                    r={selected ? 9 : 7.5}
                    fill={selected ? '#f59e0b' : '#eab308'}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                </g>
                <circle className="pointer-events-none" cx={sp.x} cy={sp.y} r={2} fill="#111827" />
                {selected && canEdit && onDeletePin && pins.length > 1 && (
                  <g
                    data-testid="deform-pin-delete-btn"
                    role="button"
                    tabIndex={0}
                    aria-label={t.deformAnim.deletePin}
                    className="pointer-events-auto cursor-pointer"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (e.button === 0 && e.isPrimary) deletePin(pin.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      e.stopPropagation();
                      deletePin(pin.id);
                    }}
                  >
                    <circle cx={deletePos.x} cy={deletePos.y} r={10} fill="#b91c1c" stroke="#fff" strokeWidth={1.5} />
                    <text x={deletePos.x} y={deletePos.y} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize={15} pointerEvents="none">×</text>
                  </g>
                )}
              </g>
            );
          })}
      </svg>
    </div>
  );
};
