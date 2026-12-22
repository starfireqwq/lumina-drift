import React, { useMemo, useRef } from 'react';
import { spacingPathPoints, type CelSpacing } from '@atelier/shared';
import { spacingOfEntry, type CelEntry } from '../engine/AnimationEngine';
import { spacingChart, useSpacingChart } from './workspace/spacingChartStore';

interface Props {
  folderId: string | null;
  entries: ReadonlyArray<CelEntry>;
  /** The cel on screen */
  currentId: string | null;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
}

const CURVE = Array.from({ length: 33 }, (_, i) => i / 32);

/** Where each in-between goes, along the way from one key to the next. Only on this screen, never in an exported file */
export const SpacingPathOverlay: React.FC<Props> = ({ folderId, entries, currentId, canvasToScreen, screenToCanvas }) => {
  const { open, showPath } = useSpacingChart();
  const editing = open && open.folderId === folderId ? open : null;
  const saved = useMemo(() => spacingOfEntry(entries, currentId), [entries, currentId]);
  const drag = useRef<number | null>(null);
  const spacing: CelSpacing | undefined = editing ? editing.draft : saved?.spacing;
  const path = spacing?.path;
  if (!showPath || !spacing || !path) return null;

  const first = entries.findIndex((e) => e.id === (editing ? editing.firstId : saved?.firstId));
  const here = first >= 0 ? entries.findIndex((e) => e.id === currentId) - first - 1 : -1;
  const at = (p: { x: number; y: number }) => canvasToScreen(p.x, p.y);
  const line = spacingPathPoints(path, CURVE).map(at);
  const marks = spacingPathPoints(path, spacing.stops).map(at);
  const points = line.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !editing) return;
    const next = [...path] as NonNullable<CelSpacing['path']>;
    const i = drag.current;
    const to = screenToCanvas(e.clientX, e.clientY);
    // An end takes the bend along by half, so the arc keeps its shape
    if (i !== 1) next[1] = { x: next[1].x + (to.x - next[i].x) / 2, y: next[1].y + (to.y - next[i].y) / 2 };
    next[i] = to;
    spacingChart.edit({ path: next });
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-[21] select-none overflow-hidden" data-testid="spacing-path">
      <svg className="h-full w-full overflow-visible">
        <polyline points={points} fill="none" stroke="rgba(9,9,11,0.55)" strokeWidth={3.5} strokeLinecap="round" />
        <polyline points={points} fill="none" stroke="#38bdf8" strokeWidth={1.5} strokeLinecap="round" />
        {marks.map((p, i) => (
          <g key={i} transform={`translate(${p.x}, ${p.y})`} data-testid={`spacing-mark-${i}`} data-current={here === i || undefined}>
            <circle r={here === i ? 7 : 4} fill={here === i ? 'rgba(56,189,248,0.25)' : '#38bdf8'} stroke={here === i ? '#ffffff' : 'rgba(9,9,11,0.75)'} strokeWidth={here === i ? 2 : 1} />
            {here === i && <path d="M-13 0H-3M3 0H13M0 -13V-3M0 3V13" stroke="#ffffff" strokeWidth={1} />}
          </g>
        ))}
        {editing && path.map((p, i) => {
          const q = at(p);
          return (
            <g key={`h${i}`} transform={`translate(${q.x}, ${q.y})`} data-testid={`spacing-handle-${i}`}
              className="pointer-events-auto cursor-move touch-none"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = i;
              }}
              onPointerMove={move}
              onPointerUp={() => { drag.current = null; }}
              onPointerCancel={() => { drag.current = null; }}>
              <circle r={18} fill="transparent" />
              {i === 1
                ? <rect x={-5.5} y={-5.5} width={11} height={11} rx={2} fill="#0ea5e9" stroke="#ffffff" strokeWidth={1.5} />
                : <circle r={7} fill="#fbbf24" stroke="#ffffff" strokeWidth={1.5} />}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
