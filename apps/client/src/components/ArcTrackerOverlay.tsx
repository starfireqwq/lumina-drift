import React, { useMemo, useRef } from 'react';
import { overlayTouchTools } from '../engine/canvasTouchGuards';
import { analyzeArcSpacing, sampleArcCurve, type ArcTrack, type ArcTrackPoint } from '../engine/flippingAndArcs';

export interface ArcTrackerOverlayProps {
  width: number;
  height: number;
  currentFrame: number;
  tracks: readonly ArcTrack[];
  marking?: boolean;
  activeTrackId?: string;
  onPointChange?: (trackId: string, point: ArcTrackPoint) => void;
}

/** Mount inside the canvas transform. The parent upserts by track id and frame. */
export function ArcTrackerOverlay({ width, height, currentFrame, tracks, marking, activeTrackId,
  onPointChange }: ArcTrackerOverlayProps) {
  const drag = useRef<{ pointer: number; id: string; frame: number } | null>(null);
  const curves = useMemo(() => tracks.filter(t => t.visible).map(track => ({
    track,
    path: sampleArcCurve(track.points).map(p => p.x + ',' + p.y).join(' '),
    warnings: new Set(analyzeArcSpacing(track.points).filter(p => p.anomalous).map(p => p.frame)),
  })), [tracks]);
  const active = curves.find(c => !activeTrackId || c.track.id === activeTrackId);
  const editable = Boolean(marking && active && onPointChange);
  function move(e: PointerEvent, svg: SVGSVGElement, target = drag.current) {
    const matrix = svg.getScreenCTM();
    if (!editable || !target || target.pointer !== e.pointerId || !matrix) return;
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    onPointChange?.(target.id, { frame: target.frame, x: Math.max(0, Math.min(width-1, x)),
      y: Math.max(0, Math.min(height-1, y)) });
  }
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%',
        pointerEvents: editable ? 'auto' : 'none', touchAction: 'none', cursor: editable ? 'crosshair' : undefined }}
      onPointerDown={e => {
        if (!editable || !active || e.button !== 0) return;
        const dot = (e.target as Element).closest('circle');
        const target = { pointer: e.pointerId, id: dot?.getAttribute('data-track') ?? active.track.id,
          frame: dot ? Number(dot.getAttribute('data-frame')) : currentFrame };
        if (e.pointerType === 'touch') {
          const svg = e.currentTarget;
          overlayTouchTools.set(e.nativeEvent, event => move(event, svg, target));
          return;
        }
        e.stopPropagation();
        if (drag.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = target;
        if (!dot) move(e.nativeEvent, e.currentTarget);
      }}
      onPointerMove={e => {
        if (drag.current?.pointer !== e.pointerId) return;
        e.stopPropagation();
        move(e.nativeEvent, e.currentTarget);
      }}
      onPointerUp={e => { if (drag.current?.pointer === e.pointerId) { e.stopPropagation(); drag.current = null; } }}
      onLostPointerCapture={e => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}>
      {curves.map(({ track, path, warnings }) => (
        <g key={track.id}>
          <polyline fill="none" stroke={track.color} strokeWidth={2} points={path} pointerEvents="none" />
          {track.points.map(p => (
            <circle key={p.frame} data-track={track.id} data-frame={p.frame} cx={p.x} cy={p.y}
              r={p.frame === currentFrame ? 7 : 4} fill={p.frame === currentFrame ? '#ffed65' : track.color}
              stroke={warnings.has(p.frame) ? '#ff234f' : '#fff'} strokeWidth={warnings.has(p.frame) ? 3 : 1} />
          ))}
        </g>
      ))}
    </svg>
  );
}
