import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type React from 'react';
import { useMediaQuery } from './useMediaQuery';

/**
 * Where the touch size / opacity strip stands. It is dragged by its grip to anywhere on the
 * canvas, sticks to the left or right edge when let go near one, and always stays on screen.
 */

export type SideEdge = 'left' | 'right';

export interface SidePosition {
  /** 0 = left edge … 1 = right edge; null = the edge picked in the settings */
  x: number | null;
  /** Middle of the strip, in percent of the canvas height */
  y: number;
}

export interface SideBox { width: number; height: number }

const X_KEY = 'atelier_touch_side_x';
const Y_KEY = 'atelier_touch_side_y_pct';
const COLLAPSED_KEY = 'atelier_touch_side_collapsed';
export const SIDE_MARGIN = 8;
const SNAP_PX = 28;
const DEFAULT_Y = 72;

/** The strip as one column, and the least a track may shrink to */
const COLUMN_REST = 254;
const COLUMNS_REST = 146;
const TRACK = 96;
const TRACK_WIDE = 120;
const TRACK_MIN = 40;
/** Room the two-column strip takes from the tool dock beside it */
export const SIDE_DOCK_INSET = 100;

function readNumber(key: string, min: number, max: number): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  } catch {
    return null;
  }
}

let position: SidePosition = { x: readNumber(X_KEY, 0, 1), y: readNumber(Y_KEY, 0, 100) ?? DEFAULT_Y };
const listeners = new Set<() => void>();

export const getSidePosition = () => position;

export function subscribeSidePosition(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function setSidePosition(next: SidePosition, save = true) {
  position = next;
  if (save) {
    try {
      if (next.x === null) localStorage.removeItem(X_KEY);
      else localStorage.setItem(X_KEY, String(Math.round(next.x * 1000) / 1000));
      localStorage.setItem(Y_KEY, String(Math.round(next.y)));
    } catch {
      // ignore
    }
  }
  listeners.forEach((fn) => fn());
}

let collapsed = readNumber(COLLAPSED_KEY, 0, 1) === 1;
export const getSideCollapsed = () => collapsed;
export function setSideCollapsed(next: boolean) {
  collapsed = next;
  try { localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
}

/** The edge the strip belongs to: bubbles open away from it and it folds towards it. */
export const sideEdge = (x: number | null, side: SideEdge): SideEdge =>
  x === null ? side : x > 0.5 ? 'right' : 'left';

/** Standing at an edge, not free on the canvas */
export const isAtEdge = (x: number | null) => x === null || x === 0 || x === 1;

/** Top-left corner of the strip, kept inside the area whatever was saved. */
export function placeSide(
  { x, y }: SidePosition, side: SideEdge, area: SideBox, box: SideBox, keep: { top?: number; bottom?: number } = {},
): { left: number; top: number } {
  const ratio = x ?? (side === 'right' ? 1 : 0);
  const free = Math.max(0, area.width - box.width - SIDE_MARGIN * 2);
  const top = SIDE_MARGIN + (keep.top ?? 0);
  const last = area.height - SIDE_MARGIN - (keep.bottom ?? 0) - box.height;
  return {
    left: Math.round(SIDE_MARGIN + free * ratio),
    top: Math.round(Math.max(top, Math.min(last, (area.height * y) / 100 - box.height / 2))),
  };
}

/** The place for a strip dragged to `left`, `top`; near an edge it sticks to it. */
export function sideFromDrag(left: number, top: number, area: SideBox, box: SideBox, snap = false): SidePosition {
  const free = Math.max(1, area.width - box.width - SIDE_MARGIN * 2);
  const px = Math.max(0, Math.min(free, left - SIDE_MARGIN));
  const x = snap && px <= SNAP_PX ? 0 : snap && px >= free - SNAP_PX ? 1 : px / free;
  const y = area.height > 0 ? ((top + box.height / 2) / area.height) * 100 : DEFAULT_Y;
  return { x, y: Math.max(0, Math.min(100, y)) };
}

/** One column when it fits; otherwise the tracks stand side by side and shrink to the height left. */
export function sideLayout(height: number, extra = 0): { columns: 1 | 2; track: number } {
  const room = height - SIDE_MARGIN * 2;
  if (room <= 0 || room >= COLUMN_REST + extra + TRACK * 2) return { columns: 1, track: TRACK };
  return { columns: 2, track: Math.max(TRACK_MIN, Math.min(TRACK_WIDE, room - COLUMNS_REST)) };
}

/** A phone held sideways: little height, so bars fold away and the strip stands beside the dock. */
export const useShortLandscape = () =>
  useMediaQuery('(orientation: landscape) and (max-height: 499px) and (min-width: 560px)');

/** Drag and placement of a strip inside its positioned parent. */
export function useSidePosition(side: SideEdge, keep: { top?: number; bottom?: number } = {}, extra = 0, compact = false) {
  const pos = useSyncExternalStore(subscribeSidePosition, getSidePosition, getSidePosition);
  const short = useShortLandscape();
  // State, not a ref: the strip and its folded tab are different elements
  const [host, hostRef] = useState<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const [area, setArea] = useState<SideBox>({ width: 0, height: 0 });
  const [box, setBox] = useState<SideBox>({ width: 0, height: 0 });
  const lastSide = useRef(side);

  // Switching sides in the settings puts the strip back at that edge
  useLayoutEffect(() => {
    if (lastSide.current === side) return;
    lastSide.current = side;
    setSidePosition({ ...getSidePosition(), x: null });
  }, [side]);

  useLayoutEffect(() => {
    const parent = host?.offsetParent as HTMLElement | null;
    if (!host || !parent) return;
    const measure = () => {
      setArea((a) => (a.width === parent.clientWidth && a.height === parent.clientHeight ? a
        : { width: parent.clientWidth, height: parent.clientHeight }));
      setBox((b) => (b.width === host.offsetWidth && b.height === host.offsetHeight ? b
        : { width: host.offsetWidth, height: host.offsetHeight }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [host]);

  // At an edge of a short screen the bars leave room beside the strip instead of above or below it
  const kept = !compact && short && isAtEdge(pos.x) ? {} : keep;
  const place = placeSide(pos, side, area, box, kept);
  const available = area.height - (kept.top ?? 0) - (kept.bottom ?? 0);
  // Keep the upper part of a portrait canvas available for the tool bar.
  const layout = !compact ? sideLayout(available, extra)
    : available >= 452 + extra
      ? { columns: 1, track: Math.min(152, Math.max(76, Math.floor((available - 522 - extra) / 2))) }
      : { columns: 2, track: Math.max(40, Math.min(138, available - 134)) };

  const end = (e: React.PointerEvent, snap: boolean) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    if (snap) setSidePosition(sideFromDrag(place.left, place.top, area, box, true));
  };
  const grip = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      drag.current = { id: e.pointerId, dx: e.clientX - place.left, dy: e.clientY - place.top };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      setSidePosition(sideFromDrag(e.clientX - d.dx, e.clientY - d.dy, area, box), false);
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => end(e, true),
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => end(e, true),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const dx = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
      const dy = e.key === 'ArrowUp' ? -16 : e.key === 'ArrowDown' ? 16 : 0;
      if (!dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      setSidePosition(sideFromDrag(place.left + dx, place.top + dy, area, box));
    },
  };
  return { hostRef, place, edge: sideEdge(pos.x, side), layout, grip, measured: box.height > 0 };
}
