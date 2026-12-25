import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Undo2 } from 'lucide-react';
import {
  supportsCornerRoundness,
  supportsHeartFullness,
  type QuickShapeCandidate,
  type QuickShapeKind,
} from '../engine/quickShape';
import type { QuickShapeEditInfo } from '../engine/StrokePipeline';
import {
  defaultFrameRotation, dragQuickShapeFrame, dragQuickShapeNode, frameCorners, frameHandlePoint,
  quickShapeFrame, quickShapeNodes, setQuickShapeCornerRoundness, setQuickShapeHeartFullness,
  type FrameHandle,
} from '../engine/quickShapeEdit';
import { useI18n } from '../context/I18nContext';

type Pt = { x: number; y: number };

interface QuickShapeEditOverlayProps {
  shape: QuickShapeCandidate;
  info: QuickShapeEditInfo;
  canvasToScreen: (x: number, y: number) => Pt;
  screenToCanvas: (clientX: number, clientY: number) => Pt;
  onShapeChange: (shape: QuickShapeCandidate, candidateIndex: number) => void;
  onSelectCandidate: (index: number) => void;
  onCommit: () => void;
  onRevert: () => void;
}

const FRAME_HANDLES: Array<Exclude<FrameHandle, 'rotate' | 'move'>> = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const ROTATE_OFFSET_PX = 26;
const DOUBLE_TAP_MS = 380;

/** A small outline icon per kind for the candidate bar */
function KindIcon({ kind }: { kind: QuickShapeKind }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  const paths: Record<QuickShapeKind, React.ReactNode> = {
    line: <line x1="3" y1="13" x2="13" y2="3" {...common} />,
    arc: <path d="M3 12 A7 7 0 0 1 13 12" {...common} />,
    curve: <path d="M2 12 C5 2, 9 14, 14 4" {...common} />,
    polyline: <polyline points="2,12 6,4 10,12 14,4" {...common} />,
    arrow: <path d="M2.5 13.5 L13.5 2.5 M8 2.5 H13.5 V8" {...common} />,
    circle: <circle cx="8" cy="8" r="5.5" {...common} />,
    ellipse: <ellipse cx="8" cy="8" rx="6.5" ry="4" {...common} />,
    rectangle: <rect x="2" y="4.5" width="12" height="7" {...common} />,
    square: <rect x="3" y="3" width="10" height="10" {...common} />,
    quadrilateral: <polygon points="3,4 13,3 12,13 2,11" {...common} />,
    triangle: <polygon points="8,2.5 14,13 2,13" {...common} />,
    polygon: <polygon points="8,2 14,6.5 11.5,13.5 4.5,13.5 2,6.5" {...common} />,
    star: <polygon points="8,1.8 9.9,5.8 14.2,6.4 11,9.4 11.8,13.8 8,11.7 4.2,13.8 5,9.4 1.8,6.4 6.1,5.8" {...common} />,
    heart: <path d="M8 13.8 C4 10.8 2 8.2 2 5.6 A3.1 3.1 0 0 1 8 4.4 A3.1 3.1 0 0 1 14 5.6 C14 8.2 12 10.8 8 13.8 Z" {...common} />,
  };
  return <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden>{paths[kind]}</svg>;
}

type Drag =
  | { type: 'frame'; handle: FrameHandle; start: Pt; base: QuickShapeCandidate; baseRotation: number; pointerId: number }
  | { type: 'node'; id: string; start: Pt; base: QuickShapeCandidate; pointerId: number };

/**
 * 停筆變形 after the pen lifts: a frame (scale / rotate, Alt-drag the rotate knob to turn the frame
 * alone), the shape's own nodes and a bar of alternative shapes. Tab cycles the alternatives, Enter or
 * the next stroke commits, Esc puts the stroke back as drawn.
 */
export const QuickShapeEditOverlay: React.FC<QuickShapeEditOverlayProps> = ({
  shape, info, canvasToScreen, screenToCanvas, onShapeChange, onSelectCandidate, onCommit, onRevert,
}) => {
  const { t } = useI18n();
  const labels = t.canvas.quickShapeKinds;
  const rootRef = useRef<HTMLDivElement>(null);
  const [frameRotation, setFrameRotation] = useState(() => defaultFrameRotation(shape));
  const [centerAnchor, setCenterAnchor] = useState(false);
  const dragRef = useRef<Drag | null>(null);
  const lastTapRef = useRef<{ id: string; time: number } | null>(null);
  const frameRotationRef = useRef(frameRotation);
  frameRotationRef.current = frameRotation;

  // A new candidate (bar / Tab) or a new edit session starts with the frame along that shape
  const sessionKey = `${info.editing ? 1 : 0}:${info.index}:${info.index >= 0 ? info.candidates[info.index]?.kind : ''}`;
  const lastSessionRef = useRef(sessionKey);
  useEffect(() => {
    if (lastSessionRef.current === sessionKey || info.index < 0) return;
    lastSessionRef.current = sessionKey;
    if (!dragRef.current) setFrameRotation(defaultFrameRotation(shape));
    setCenterAnchor(false);
  }, [sessionKey, shape, info.index]);

  const callbacks = useRef({ onCommit, onRevert, onSelectCandidate, info });
  callbacks.current = { onCommit, onRevert, onSelectCandidate, info };

  // Keys and clicks outside the overlay while editing: Tab / Esc / Enter, anything else commits first
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { info: current } = callbacks.current;
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const count = current.candidates.length;
        if (count) callbacks.current.onSelectCandidate(((current.index < 0 ? 0 : current.index) + (e.shiftKey ? -1 : 1) + count) % count);
        return;
      }
      if (!current.editing) return; // pen still down: only Tab
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        callbacks.current.onRevert();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        callbacks.current.onCommit();
        return;
      }
      if (['Shift', 'Alt', 'Control', 'Meta', 'CapsLock', ' '].includes(e.key)) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement
        && rootRef.current?.contains(active)
        && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)
      ) {
        return;
      }
      callbacks.current.onCommit();
    };
    const onDown = (e: PointerEvent) => {
      if (!callbacks.current.info.editing) return;
      if (e.pointerType === 'touch') return; // a pinch keeps editing; a drawn stroke commits on its own
      if (rootRef.current && e.target instanceof Node && rootRef.current.contains(e.target)) return;
      callbacks.current.onCommit();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, []);

  const frame = useMemo(() => quickShapeFrame(shape, frameRotation), [shape, frameRotation]);
  const nodes = useMemo(() => quickShapeNodes(shape), [shape]);
  const corners = frameCorners(frame).map(p => canvasToScreen(p.x, p.y));
  const topMid = canvasToScreen(frameHandlePoint(frame, 'n').x, frameHandlePoint(frame, 'n').y);
  const centre = canvasToScreen(frame.center.x, frame.center.y);
  const up = { x: topMid.x - centre.x, y: topMid.y - centre.y };
  const upLength = Math.hypot(up.x, up.y);
  // A flat frame (a horizontal line) has no "up": use the frame's own normal on screen
  const normal = upLength > 1e-3 ? { x: up.x / upLength, y: up.y / upLength } : (() => {
    const east = canvasToScreen(frameHandlePoint(frame, 'e').x, frameHandlePoint(frame, 'e').y);
    const dx = east.x - centre.x; const dy = east.y - centre.y; const l = Math.hypot(dx, dy) || 1;
    return { x: dy / l, y: -dx / l };
  })();
  const knob = { x: topMid.x + normal.x * ROTATE_OFFSET_PX, y: topMid.y + normal.y * ROTATE_OFFSET_PX };
  const handleScreen = (h: Exclude<FrameHandle, 'rotate' | 'move'>) => {
    const p = frameHandlePoint(frame, h);
    return canvasToScreen(p.x, p.y);
  };

  const begin = (drag: Drag, e: React.PointerEvent<Element>) => {
    e.stopPropagation();
    e.preventDefault();
    if (!info.editing) return;
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* keep going */ }
    dragRef.current = drag;
  };

  const onMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const point = screenToCanvas(e.clientX, e.clientY);
    if (drag.type === 'node') {
      onShapeChange(dragQuickShapeNode(drag.base, drag.id, point, { centerAnchor }), -1);
      return;
    }
    const result = dragQuickShapeFrame(drag.base, drag.baseRotation, drag.handle, drag.start, point, {
      keepAspect: e.shiftKey && drag.handle !== 'rotate',
      fromCenter: e.altKey && drag.handle !== 'rotate',
      frameOnly: e.altKey && drag.handle === 'rotate',
      snapAngle: e.shiftKey && drag.handle === 'rotate',
    });
    if (result.frameRotation !== frameRotationRef.current) setFrameRotation(result.frameRotation);
    if (result.shape !== drag.base || drag.handle !== 'rotate') onShapeChange(result.shape, drag.handle === 'move' ? info.index : -1);
  };

  const onUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    try { (e.target as Element).releasePointerCapture?.(e.pointerId); } catch { /* released */ }
  };

  const onNodeDown = (id: string, e: React.PointerEvent<Element>) => {
    if (id === 'center' && (shape.kind === 'ellipse' || shape.kind === 'circle')) {
      // Double-click / double-tap the centre: the centre stays put while an axis is dragged
      const now = performance.now();
      const last = lastTapRef.current;
      lastTapRef.current = { id, time: now };
      if (last?.id === id && now - last.time < DOUBLE_TAP_MS) {
        lastTapRef.current = null;
        setCenterAnchor(v => !v);
        e.stopPropagation();
        e.preventDefault();
        return;
      }
    }
    begin({ type: 'node', id, start: screenToCanvas(e.clientX, e.clientY), base: shape, pointerId: e.pointerId }, e);
  };

  const onFrameDown = (handle: FrameHandle, e: React.PointerEvent<Element>) =>
    begin({ type: 'frame', handle, start: screenToCanvas(e.clientX, e.clientY), base: shape, baseRotation: frameRotation, pointerId: e.pointerId }, e);

  const highest = Math.min(...corners.map(p => p.y), knob.y);
  const lowest = Math.max(...corners.map(p => p.y), knob.y);
  const interactive = info.editing;
  const showRoundness = interactive && supportsCornerRoundness(shape.kind);
  const showHeartFullness = interactive && supportsHeartFullness(shape.kind);
  const showAdjustBar = showRoundness || showHeartFullness;
  const roundnessPct = showRoundness && 'cornerRoundness' in shape
    ? Math.round((shape.cornerRoundness ?? 0) * 100)
    : 0;
  const fullnessPct = showHeartFullness && shape.kind === 'heart'
    ? Math.round((shape.bottomFullness ?? 0) * 100)
    : 0;
  const viewWidth = rootRef.current?.clientWidth ?? 0;
  const viewHeight = rootRef.current?.clientHeight ?? 0;
  const estimatedBarHeight = showAdjustBar ? 88 : 44;
  const belowTop = lowest + 14;
  const barTop = viewHeight > 0
    ? (belowTop + estimatedBarHeight <= viewHeight - 8
      ? Math.max(8, belowTop)
      : highest - estimatedBarHeight - 14 >= 8
        ? highest - estimatedBarHeight - 14
        : Math.max(8, viewHeight - estimatedBarHeight - 8))
    : Math.max(8, belowTop);
  const estimatedHalfW = Math.min(viewWidth > 0 ? Math.max(120, (viewWidth - 16) / 2) : 210, 210);
  const barX = viewWidth > 0
    ? Math.max(8 + estimatedHalfW, Math.min(viewWidth - 8 - estimatedHalfW, centre.x))
    : centre.x;
  const quad = corners.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const nodeScreen = nodes.map(n => ({ ...n, screen: canvasToScreen(n.point.x, n.point.y) }));

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute inset-0 z-[24] select-none overflow-hidden"
      data-testid="quickshape-edit-overlay"
      data-editing={interactive ? 'true' : 'false'}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {interactive && (
        <svg className="absolute inset-0 h-full w-full overflow-visible">
          <polygon points={quad} fill="rgba(56,189,248,0.04)" stroke="#38bdf8" strokeWidth={1.25}
            className="pointer-events-auto cursor-move" data-testid="quickshape-frame"
            onPointerDown={(e) => onFrameDown('move', e)} />
          <line x1={topMid.x} y1={topMid.y} x2={knob.x} y2={knob.y} stroke="#38bdf8" strokeWidth={1.25} />
          <circle cx={knob.x} cy={knob.y} r={6} fill="#0c4a6e" stroke="#38bdf8" strokeWidth={1.5}
            className="pointer-events-auto cursor-grab" data-testid="quickshape-rotate"
            onPointerDown={(e) => onFrameDown('rotate', e)}>
            <title>{t.canvas.quickShapeRotateHint}</title>
          </circle>
          {FRAME_HANDLES.map(h => {
            const p = handleScreen(h);
            return (
              <circle key={h} cx={p.x} cy={p.y} r={5} fill="#38bdf8" stroke="#0b1220" strokeWidth={1}
                className="pointer-events-auto cursor-pointer" data-testid={`quickshape-handle-${h}`}
                onPointerDown={(e) => onFrameDown(h, e)} />
            );
          })}
          {nodeScreen.map(n => n.role === 'center' ? (
            <g key={n.id} className="pointer-events-auto cursor-move" data-testid="quickshape-node-center"
              data-anchored={centerAnchor ? 'true' : 'false'}
              onPointerDown={(e) => onNodeDown(n.id, e)}>
              <circle cx={n.screen.x} cy={n.screen.y} r={9} fill="transparent" />
              <circle cx={n.screen.x} cy={n.screen.y} r={4.5} fill={centerAnchor ? '#f97316' : 'rgba(15,23,42,0.6)'} stroke="#f97316" strokeWidth={1.5} />
              <line x1={n.screen.x - 7} y1={n.screen.y} x2={n.screen.x + 7} y2={n.screen.y} stroke="#f97316" strokeWidth={1} />
              <line x1={n.screen.x} y1={n.screen.y - 7} x2={n.screen.x} y2={n.screen.y + 7} stroke="#f97316" strokeWidth={1} />
            </g>
          ) : (
            <rect key={n.id} x={n.screen.x - 4.5} y={n.screen.y - 4.5} width={9} height={9}
              fill={n.role === 'edge' || n.role === 'mid' ? '#fff' : 'rgba(15,23,42,0.65)'} stroke="#ef4444" strokeWidth={1.5}
              className="pointer-events-auto cursor-crosshair" data-testid={`quickshape-node-${n.id}`}
              onPointerDown={(e) => onNodeDown(n.id, e)} />
          ))}
        </svg>
      )}
      {(info.candidates.length > 0 || showAdjustBar) && (
        <div
          className={`absolute flex max-w-[calc(100%-16px)] -translate-x-1/2 flex-col items-center gap-1.5 ${interactive ? 'pointer-events-auto' : 'pointer-events-none opacity-90'}`}
          style={{ left: barX, top: barTop }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {info.candidates.length > 0 && (
            <div
              role="toolbar"
              aria-label={t.canvas.quickShapeCandidates}
              data-testid="quickshape-candidates"
              className="atelier-popover flex max-w-full items-center gap-0.5 rounded-full px-1.5 py-1 text-xs text-neutral-100 shadow-lg"
            >
              <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {info.candidates.map((c, i) => (
                  <button
                    key={c.kind}
                    type="button"
                    data-testid={`quickshape-candidate-${c.kind}`}
                    aria-pressed={i === info.index}
                    title={labels[c.kind]}
                    onClick={() => onSelectCandidate(i)}
                    className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-1 transition-colors ${i === info.index ? 'bg-sky-500/25 text-sky-300' : 'hover:bg-white/10'}`}
                  >
                    <KindIcon kind={c.kind} />
                    <span className="hidden sm:inline">{labels[c.kind]}</span>
                  </button>
                ))}
              </div>
              {interactive && (
                <>
                  <span className="mx-0.5 h-4 w-px shrink-0 bg-white/15" aria-hidden />
                  <button type="button" title={t.canvas.quickShapeRevert} aria-label={t.canvas.quickShapeRevert}
                    data-testid="quickshape-revert" onClick={onRevert}
                    className="shrink-0 rounded-full p-1.5 hover:bg-white/10"><Undo2 className="h-3.5 w-3.5" /></button>
                  <button type="button" title={t.canvas.quickShapeCommit} aria-label={t.canvas.quickShapeCommit}
                    data-testid="quickshape-commit" onClick={onCommit}
                    className="shrink-0 rounded-full p-1.5 text-emerald-300 hover:bg-white/10"><Check className="h-3.5 w-3.5" /></button>
                </>
              )}
            </div>
          )}
          {showAdjustBar && (
            <div
              data-testid="quickshape-adjust-bar"
              className="atelier-popover flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-2xl px-3 py-1.5 text-[11px] text-neutral-100 shadow-lg"
            >
              {showRoundness && (
                <label className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="text-neutral-300">{t.canvas.quickShapeCornerRoundness}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={roundnessPct}
                    aria-label={t.canvas.quickShapeCornerRoundness}
                    data-testid="quickshape-corner-roundness"
                    onChange={(e) => onShapeChange(setQuickShapeCornerRoundness(shape, Number(e.target.value) / 100), info.index)}
                    className="h-1.5 w-20 cursor-pointer accent-sky-400"
                  />
                  <span className="w-8 text-right tabular-nums text-neutral-300">{roundnessPct}%</span>
                </label>
              )}
              {showHeartFullness && (
                <label className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="text-neutral-300">{t.canvas.quickShapeHeartFullness}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={fullnessPct}
                    aria-label={t.canvas.quickShapeHeartFullness}
                    data-testid="quickshape-heart-fullness"
                    onChange={(e) => onShapeChange(setQuickShapeHeartFullness(shape, Number(e.target.value) / 100), info.index)}
                    className="h-1.5 w-20 cursor-pointer accent-rose-400"
                  />
                  <span className="w-8 text-right tabular-nums text-neutral-300">{fullnessPct}%</span>
                </label>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default QuickShapeEditOverlay;
