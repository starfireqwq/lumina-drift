import React, { useMemo, useRef } from 'react';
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
  function move(e: React.PointerEvent<SVGSVGElement>) {
    const target = drag.current, matrix = e.currentTarget.getScreenCTM();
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
        if (!editable || !active || e.button !== 0 || drag.current) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        const dot = (e.target as Element).closest('circle');
        drag.current = { pointer: e.pointerId, id: dot?.getAttribute('data-track') ?? active.track.id,
          frame: dot ? Number(dot.getAttribute('data-frame')) : currentFrame };
        if (!dot) move(e);
      }}
      onPointerMove={e => { e.stopPropagation(); move(e); }}
      onPointerUp={e => { e.stopPropagation(); if (drag.current?.pointer === e.pointerId) drag.current = null; }}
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
