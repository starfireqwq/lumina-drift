import { useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ViewportState } from '../engine/Viewport';
import { filterSplit, useFilterSplit } from '../engine/filterSplit';
import { useI18n } from '../context/I18nContext';
import { OverlayPresence } from './OverlayPresence';

interface Props {
  /** A filter is open and previewing */
  active: boolean;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  subscribeViewport: (cb: () => void) => () => void;
  getViewportSnapshot: () => ViewportState;
}

const noopSub = () => () => {};

/**
 * The before | after line of the filter preview: drawn across the canvas (it turns with the view),
 * dragged by its knob or moved with the arrow keys. Labels mark which side is which.
 */
export function FilterSplitOverlay({ active, canvasWidth, canvasHeight, canvasToScreen, screenToCanvas, subscribeViewport, getViewportSnapshot }: Props) {
  const { t } = useI18n();
  const s = t.filterSplit;
  const split = useFilterSplit();
  const open = active && split.enabled;
  useSyncExternalStore(open ? subscribeViewport : noopSub, getViewportSnapshot, getViewportSnapshot);

  const x = split.ratio * canvasWidth;
  const top = canvasToScreen(x, 0);
  const bottom = canvasToScreen(x, canvasHeight);
  const mid = { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2 };
  const percent = Math.round(split.ratio * 100);

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      const at = screenToCanvas(e.clientX, e.clientY);
      filterSplit.set({ ratio: at.x / Math.max(1, canvasWidth) });
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const nudge = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 0.1 : 0.01;
    const delta = { ArrowLeft: -step, ArrowRight: step, Home: -1, End: 1 }[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    filterSplit.set({ ratio: split.ratio + delta });
  };

  return (
    <OverlayPresence open={open} kind="popover">
      <div className="atelier-split-overlay pointer-events-none absolute inset-0 z-20 overflow-hidden" data-testid="filter-split-overlay">
        <svg aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
          <line x1={top.x} y1={top.y} x2={bottom.x} y2={bottom.y} stroke="rgb(0 0 0 / .55)" strokeWidth={3} />
          <line className="atelier-split-line" x1={top.x} y1={top.y} x2={bottom.x} y2={bottom.y} stroke="rgb(var(--a-400) / .95)" strokeWidth={1.5} />
        </svg>
        <div className="absolute flex -translate-x-1/2 gap-2 text-[10px] font-semibold text-white"
          style={{ left: mid.x, top: Math.max(6, Math.min(top.y, bottom.y) + 6) }}>
          <span className="rounded bg-neutral-950/80 px-1.5 py-0.5 shadow" data-testid="filter-split-before-label">{s.before}</span>
          <span className="rounded bg-indigo-600/90 px-1.5 py-0.5 shadow" data-testid="filter-split-after-label">{s.after}</span>
        </div>
        <button type="button" role="slider" aria-label={s.handle} title={s.handle} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
          aria-valuetext={`${percent}%`} data-testid="filter-split-handle"
          className="pointer-events-auto absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          style={{ left: mid.x, top: mid.y }} onPointerDown={startDrag} onKeyDown={nudge}>
          <span aria-hidden className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-indigo-400 bg-neutral-950/85 text-[10px] text-white shadow-[0_0_0_1.5px_rgb(0_0_0/.6)]">⇆</span>
        </button>
      </div>
    </OverlayPresence>
  );
}
