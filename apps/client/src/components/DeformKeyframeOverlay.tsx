import React, { useMemo, useRef, useState } from 'react';
import {
  type DeformAnimMeta,
  type DeformPinRest,
  evaluateDeformKeyframeAt,
  normalizeDeformGridSize,
  upsertDeformKeyframe,
} from '@atelier/shared';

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
}

type DragState =
  | { kind: 'pin'; pinId: string; startCx: number; startCy: number; origDx: number; origDy: number }
  | { kind: 'pin-rot'; pinId: string; centerX: number; centerY: number; startAngle: number; origRot: number }
  | { kind: 'grid'; index: number; startCx: number; startCy: number; origDx: number; origDy: number };

export const DeformKeyframeOverlay: React.FC<DeformKeyframeOverlayProps> = ({
  meta,
  currentFrame,
  canvasToScreen,
  screenToCanvas,
  canEdit,
  onCommitMeta,
  onAddPinAt,
  onDeletePin,
}) => {
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [draftMeta, setDraftMeta] = useState<DeformAnimMeta | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const activeMeta = draftMeta ?? meta;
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
    if (!drag) return;
    e.stopPropagation();
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    setDraftMeta(applyDraft(drag, x, y));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    const committed = applyDraft(drag, x, y);
    dragRef.current = null;
    setDraftMeta(null);
    onCommitMeta(committed);
  };

  const handleBackdropDoubleClick = (e: React.MouseEvent) => {
    if (!canEdit || activeMeta.mode !== 'puppet' || !onAddPinAt) return;
    e.stopPropagation();
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    onAddPinAt(x, y);
  };

  const pins: DeformPinRest[] = activeMeta.pins ?? [];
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
      data-testid="deform-keyframe-overlay"
      className="pointer-events-none absolute inset-0 z-[24] overflow-hidden select-none"
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleBackdropDoubleClick}
    >
      <svg className="h-full w-full overflow-visible">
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
            const rotR = 26;
            const rx = sp.x + Math.cos(d.rotation) * rotR;
            const ry = sp.y + Math.sin(d.rotation) * rotR;
            return (
              <g key={pin.id}>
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
                    <circle
                      cx={rx}
                      cy={ry}
                      r={5.5}
                      fill="#fbbf24"
                      stroke="#111827"
                      strokeWidth={1.5}
                      className={canEdit ? 'pointer-events-auto cursor-alias' : ''}
                      onPointerDown={(e) => {
                        if (!canEdit) return;
                        e.stopPropagation();
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                        const start = screenToCanvas(e.clientX, e.clientY);
                        dragRef.current = {
                          kind: 'pin-rot',
                          pinId: pin.id,
                          centerX: cx,
                          centerY: cy,
                          startAngle: Math.atan2(start.y - cy, start.x - cx),
                          origRot: d.rotation,
                        };
                      }}
                    />
                  </>
                )}
                <circle
                  cx={sp.x}
                  cy={sp.y}
                  r={selected ? 9 : 7.5}
                  fill={selected ? '#f59e0b' : '#eab308'}
                  stroke="#ffffff"
                  strokeWidth={2}
                  className={canEdit ? 'pointer-events-auto cursor-grab active:cursor-grabbing' : ''}
                  data-testid={`deform-pin-${pin.id}`}
                  onPointerDown={(e) => {
                    if (!canEdit) return;
                    e.stopPropagation();
                    setSelectedPinId(pin.id);
                    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                    const start = screenToCanvas(e.clientX, e.clientY);
                    dragRef.current = {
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
                    onDeletePin(pin.id);
                  }}
                />
                <circle cx={sp.x} cy={sp.y} r={2} fill="#111827" />
              </g>
            );
          })}
      </svg>
    </div>
  );
};
