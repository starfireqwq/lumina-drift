import React, { useRef } from 'react';
import type { GradientEdit } from '../engine/layerStyles';
import { snapGradientEndpoint } from '../engine/gradientTool';

type Point = { x: number; y: number };

/** The two ends of a layer's gradient on the canvas. Drag the line between them to move both */
export const LayerGradientHandlesOverlay: React.FC<{
  edit: GradientEdit;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (x: number, y: number) => Point;
  screenToCanvas: (x: number, y: number) => Point;
}> = ({ edit, canvasWidth, canvasHeight, canvasToScreen, screenToCanvas }) => {
  const latest = useRef(edit);
  latest.current = edit;
  const drag = useRef<{ part: 'start' | 'end' | 'both'; from: Point; start: Point; end: Point } | null>(null);
  const inPixels = (p: Point): Point => ({ x: p.x * canvasWidth, y: p.y * canvasHeight });
  const inShares = (p: Point): Point => ({ x: Math.max(-4, Math.min(5, p.x / canvasWidth)), y: Math.max(-4, Math.min(5, p.y / canvasHeight)) });
  const start = inPixels(edit.start), end = inPixels(edit.end);
  const a = canvasToScreen(start.x, start.y), b = canvasToScreen(end.x, end.y);

  const down = (part: 'start' | 'end' | 'both') => (event: React.PointerEvent<SVGElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { part, from: screenToCanvas(event.clientX, event.clientY), start, end };
  };
  const move = (event: React.PointerEvent<SVGElement>) => {
    const from = drag.current;
    if (!from || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const at = screenToCanvas(event.clientX, event.clientY), dx = at.x - from.from.x, dy = at.y - from.from.y;
    const by = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
    let from1 = from.part === 'end' ? from.start : by(from.start), to1 = from.part === 'start' ? from.end : by(from.end);
    if (event.shiftKey && from.part === 'end') to1 = snapGradientEndpoint(from1, to1, 15);
    if (event.shiftKey && from.part === 'start') from1 = snapGradientEndpoint(to1, from1, 15);
    // Two ends on one spot would leave no direction
    if (Math.hypot(to1.x - from1.x, to1.y - from1.y) < 2) return;
    latest.current.move(inShares(from1), inShares(to1));
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    latest.current.done();
  };
  const handlers = { onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const end1 = (p: Point, part: 'start' | 'end', fill: string) => (
    <g className="pointer-events-auto cursor-move touch-none" data-testid={`layer-gradient-${part}`} onPointerDown={down(part)} {...handlers}>
      <circle cx={p.x} cy={p.y} r={20} fill="transparent" />
      <circle cx={p.x} cy={p.y} r={8} fill={fill} stroke="#0f172a" strokeWidth={2} />
    </g>
  );
  return (
    <svg data-testid="layer-gradient-handles" className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible">
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#0f172a" strokeOpacity={0.6} strokeWidth={4} />
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#ffffff" strokeWidth={1.5} />
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={14} className="pointer-events-auto cursor-grab touch-none" onPointerDown={down('both')} {...handlers} />
      {end1(b, 'end', '#f472b6')}
      {end1(a, 'start', '#ffffff')}
    </svg>
  );
};
