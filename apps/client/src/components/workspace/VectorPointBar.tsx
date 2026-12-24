import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { VectorStroke } from '@atelier/shared';
import type { CanvasViewport } from '../../engine/Viewport';
import type { VectorBox, VectorPoint, VectorPreviewStore } from '../../engine/vectorEditing';
import type { Translations } from '../../locales';

interface VectorPointBarProps {
  t: Translations;
  viewport: CanvasViewport | null;
  viewportState: unknown; // changes with the view; only used to follow it
  strokes: readonly VectorStroke[];
  points: readonly VectorPoint[];
  many: boolean;
  onMany: (on: boolean) => void;
  onToggleCorner: () => void;
  onDelete: () => void;
  /** Hidden while either is on show: the bar must not cover what is being dragged */
  preview: VectorPreviewStore<readonly VectorStroke[]>;
  box: VectorPreviewStore<VectorBox>;
}

const GAP = 26; // clear of the points and their handles
const EDGE = 8;
const CLEAR = 16;

/** What can be done with the picked control points, next to them: fingers and pens have no Shift or Delete key */
export const VectorPointBar: React.FC<VectorPointBarProps> = ({ t, viewport, viewportState, strokes, points, many, onMany, onToggleCorner, onDelete, preview, box }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  /** The button the press began on */
  const pressed = useRef<Element | null>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const dragging = useSyncExternalStore(preview.subscribe, preview.get) !== null;
  const boxing = useSyncExternalStore(box.subscribe, box.get) !== null;

  useLayoutEffect(() => {
    const el = ref.current;
    const area = el?.parentElement;
    if (!el || !area || !viewport) return;
    const byId = new Map(strokes.map((s) => [s.id, s]));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of points) {
      const a = byId.get(p.strokeId)?.anchors[p.index];
      if (!a) continue;
      const s = viewport.canvasToScreen(a.x, a.y);
      x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x);
      y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
    }
    if (x0 > x1) { setAt(null); return; }
    const w = el.offsetWidth, h = el.offsetHeight;
    const fit = (v: number, room: number) => Math.max(EDGE, Math.min(room - EDGE, v));
    const middle = fit((x0 + x1) / 2 - w / 2, area.clientWidth - w);
    // Next to the points, on the spot that covers the fewest others: they stay in reach of a finger
    const spots = [
      [middle, y0 - GAP - h], [middle, y1 + GAP], [x1 + GAP, (y0 + y1 - h) / 2], [x0 - GAP - w, (y0 + y1 - h) / 2],
      [middle, EDGE], [middle, area.clientHeight - h - EDGE],
    ].map(([left, top]) => ({ left: fit(left, area.clientWidth - w), top: fit(top, area.clientHeight - h), covers: 0 }));
    for (const { anchors } of strokes) {
      for (const a of anchors) {
        const s = viewport.canvasToScreen(a.x, a.y);
        for (const spot of spots) {
          if (s.x > spot.left - CLEAR && s.x < spot.left + w + CLEAR && s.y > spot.top - CLEAR && s.y < spot.top + h + CLEAR) spot.covers++;
        }
      }
    }
    const { left, top } = spots.reduce((best, spot) => (spot.covers < best.covers ? spot : best));
    setAt({ left, top });
  }, [viewport, viewportState, strokes, points, dragging, boxing]);

  if (dragging || boxing) return null;
  const button = 'min-h-[40px] shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition';
  return (
    <div
      ref={ref}
      data-testid="vector-point-bar"
      onPointerDown={(e) => {
        e.stopPropagation();
        pressed.current = (e.target as Element).closest('button');
      }}
      // Touch screens hand a tap that just misses a button to that button: a point next to the bar must not delete the others
      onClickCapture={(e) => {
        const on = (e.target as Element).closest('button');
        if (e.detail > 0 && on !== pressed.current) e.stopPropagation();
        pressed.current = null;
      }}
      style={at ?? { left: 0, top: 0, visibility: 'hidden' }}
      className="absolute z-30 flex items-center gap-1 rounded-xl border border-neutral-700 bg-neutral-900/95 p-1 shadow-lg"
    >
      <button type="button" data-testid="vector-pick-many" aria-pressed={many} title={t.animPro.vector.pickManyTooltip} onClick={() => onMany(!many)}
        className={`${button} ${many ? 'bg-sky-600 text-white' : 'text-neutral-200 hover:bg-neutral-800'}`}>
        {t.animPro.vector.pickMany}{points.length > 1 ? ` ${points.length}` : ''}
      </button>
      <button type="button" onClick={onToggleCorner} className={`${button} text-neutral-200 hover:bg-neutral-800`}>{t.toolOptions.vectorToggleCorner}</button>
      <button type="button" data-testid="vector-point-delete" onClick={onDelete} className={`${button} text-rose-300 hover:bg-rose-950/40`}>{t.toolOptions.vectorDeleteAnchor}</button>
    </div>
  );
};
