import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ViewportState } from '../engine/Viewport';
import { filterSplit, splitLineInView, useFilterSplit, visibleSplitX, type SplitArea } from '../engine/filterSplit';
import { useI18n } from '../context/I18nContext';
import { OverlayPresence } from './OverlayPresence';

interface Props {
  /** A filter is open and previewing */
  active: boolean;
  canvasWidth: number;
  canvasHeight: number;
  /** The selection's box in canvas px; null = the whole canvas is filtered */
  getSelectionArea: () => SplitArea | null;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  subscribeViewport: (cb: () => void) => () => void;
  getViewportSnapshot: () => ViewportState;
}

const noopSub = () => () => {};
/** The view has to rest this long before a line that went off screen comes back to its middle */
const VIEW_SETTLE_MS = 140;

/** The part of the overlay in sight: on a phone the filter window is a sheet over the bottom of the canvas */
function roomFor(root: HTMLElement) {
  const box = root.getBoundingClientRect();
  let h = root.clientHeight;
  for (const sheet of document.querySelectorAll('[data-tool-window]')) {
    const over = sheet.getBoundingClientRect();
    if (over.width >= box.width * 0.85 && over.bottom >= box.bottom - 1 && over.top > box.top + 60) h = Math.min(h, Math.round(over.top - box.top));
  }
  return { w: root.clientWidth, h };
}

/**
 * The before | after line of the filter preview: drawn across the filtered area (it turns with the
 * view), dragged by its knob or moved with the arrow keys. The knob stays on the part of the line
 * that is on screen, and a line left behind by zooming, panning or selecting elsewhere moves to the
 * middle of what is visible. Labels mark which side is which.
 */
export function FilterSplitOverlay({ active, canvasWidth, canvasHeight, getSelectionArea, canvasToScreen, screenToCanvas, subscribeViewport, getViewportSnapshot }: Props) {
  const { t } = useI18n();
  const s = t.filterSplit;
  const split = useFilterSplit();
  const open = active && split.enabled;
  useSyncExternalStore(open ? subscribeViewport : noopSub, getViewportSnapshot, getViewportSnapshot);

  const rootRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const [dragging, setDragging] = useState(false);
  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const next = roomFor(root);
    setView((old) => (old.w === next.w && old.h === next.h ? old : next));
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!open || !root) return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [open, measure]);
  // Each time around: the filter window may have opened, changed height or gone since
  useLayoutEffect(() => {
    if (open) measure();
  });

  const area = (open ? getSelectionArea() : null) ?? { x: 0, y: 0, w: canvasWidth, h: canvasHeight };
  const x = split.ratio * canvasWidth;
  const measured = view.w > 0 && view.h > 0;
  const line = open && measured ? splitLineInView(x, area, canvasToScreen, view.w, view.h) : null;
  const percent = Math.round(Math.max(0, Math.min(1, (x - area.x) / Math.max(1, area.w))) * 100);

  // Off screen (or outside the selection): back to the middle of what shows, once the view rests
  const middle = open && measured && !line && !dragging ? visibleSplitX(area, canvasToScreen, view.w, view.h) : null;
  useEffect(() => {
    if (middle === null) return;
    const timer = setTimeout(() => filterSplit.set({ ratio: middle / Math.max(1, canvasWidth) }), VIEW_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [middle, canvasWidth]);

  /** Never past the filtered area: there is nothing to compare out there */
  const moveTo = (cx: number) => filterSplit.set({ ratio: Math.max(area.x, Math.min(area.x + area.w, cx)) / Math.max(1, canvasWidth) });

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    setDragging(true);
    const move = (e: PointerEvent) => {
      const box = rootRef.current?.getBoundingClientRect();
      if (!box) return;
      moveTo(screenToCanvas(Math.max(box.left, Math.min(box.right, e.clientX)), Math.max(box.top, Math.min(box.bottom, e.clientY))).x);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      setDragging(false);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const nudge = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = (event.shiftKey ? 0.1 : 0.01) * area.w;
    const to = { ArrowLeft: x - step, ArrowRight: x + step, Home: area.x, End: area.x + area.w }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    moveTo(to);
  };

  return (
    <OverlayPresence open={open} kind="popover">
      <div ref={rootRef} className="atelier-split-overlay pointer-events-none absolute inset-0 z-20 overflow-hidden" data-testid="filter-split-overlay">
        {line && <>
          <svg aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
            <line x1={line.knob.x} y1={line.knob.y} x2={(line.from.x + line.to.x) / 2} y2={(line.from.y + line.to.y) / 2} stroke="rgb(var(--a-400) / .6)" strokeWidth={1.5} />
            <line x1={line.from.x} y1={line.from.y} x2={line.to.x} y2={line.to.y} stroke="rgb(0 0 0 / .55)" strokeWidth={3} />
            <line className="atelier-split-line" x1={line.from.x} y1={line.from.y} x2={line.to.x} y2={line.to.y} stroke="rgb(var(--a-400) / .95)" strokeWidth={1.5} />
          </svg>
          <div className="absolute flex -translate-x-1/2 gap-2 whitespace-nowrap text-[10px] font-semibold text-white"
            style={{ left: line.label.x, top: line.label.y }}>
            <span className="rounded bg-neutral-950/80 px-1.5 py-0.5 shadow" data-testid="filter-split-before-label">{s.before}</span>
            <span className="rounded bg-indigo-600/90 px-1.5 py-0.5 shadow" data-testid="filter-split-after-label">{s.after}</span>
          </div>
          <button type="button" role="slider" aria-label={s.handle} title={s.handle} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
            aria-valuetext={`${percent}%`} data-testid="filter-split-handle"
            className="pointer-events-auto absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            style={{ left: line.knob.x, top: line.knob.y }} onPointerDown={startDrag} onKeyDown={nudge}>
            <span aria-hidden className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-indigo-400 bg-neutral-950/85 text-[10px] text-white shadow-[0_0_0_1.5px_rgb(0_0_0/.6)]">⇆</span>
          </button>
        </>}
      </div>
    </OverlayPresence>
  );
}
