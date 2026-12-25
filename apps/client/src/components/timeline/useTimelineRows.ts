import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { edgeScrollSpeed } from '../../utils/timelineView';
import {
  ROW_FOLDED, clampRowHeight, dropBeside, layoutRows, readFolded, readRowHeight, saveFolded, saveRowHeight, type CelBox,
} from '../../utils/timelineRows';

/** Videos keep their own height */
export const VIDEO_ROW = 38;
const DRAG_SLOP = 5;

export interface TimelineRow { id: string; kind: 'cels' | 'video' }

/**
 * The rows of the timeline on this device: their height, which are folded, dragging a name to
 * another place and drawing a box around cels. Heights are in px from the top of the first row.
 */
export function useTimelineRows(opts: {
  items: readonly TimelineRow[];
  isPhone: boolean;
  gridRef: RefObject<HTMLDivElement | null>;
  /** px above the first row (ruler, labels, keyframes), scrolling with it or not */
  lanesTop: number;
  labelWidth: number;
  cell: number;
  onMoveRow?: (id: string, besideId: string, side: 'above' | 'below') => void;
  /** A finger rested on this name and let go without dragging it */
  onHeldName: (id: string, x: number, y: number) => void;
  /** The box so far (null: given up); `done` when it was let go */
  onBox: (box: CelBox | null, done: boolean) => void;
  pickUpAfterHold: (e: ReactPointerEvent, pickUp: () => void) => void;
}) {
  const { items, isPhone, gridRef } = opts;
  const live = useRef(opts);
  live.current = opts;

  const [rowHeight, setRowHeight] = useState(() => readRowHeight(isPhone));
  useEffect(() => setRowHeight(readRowHeight(isPhone)), [isPhone]);
  const [folded, setFolded] = useState(readFolded);
  const layout = useMemo(() => layoutRows(items.map(({ id, kind }) => ({
    id, height: kind === 'video' ? VIDEO_ROW : folded.has(id) ? ROW_FOLDED : rowHeight,
  }))), [items, folded, rowHeight]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const changeFolded = (change: (now: Set<string>) => void) => setFolded((now) => {
    const next = new Set(now);
    change(next);
    saveFolded(next);
    return next;
  });
  const toggleFold = (id: string) => changeFolded((now) => { if (!now.delete(id)) now.add(id); });
  const foldAll = (on: boolean) => changeFolded((now) => {
    for (const { id, kind } of live.current.items) if (kind === 'cels') { if (on) now.add(id); else now.delete(id); }
  });

  /** Row that stays where it is on screen while the height changes */
  const keepRef = useRef<{ id: string; y: number } | null>(null);
  useLayoutEffect(() => {
    const keep = keepRef.current;
    const el = gridRef.current;
    if (!keep || !el) return;
    const row = layout.rows.find((r) => r.id === keep.id);
    if (row) el.scrollTop = Math.max(0, row.top - keep.y);
  }, [layout, gridRef]);
  const holdRow = (id: string | undefined) => {
    const row = layoutRef.current.rows.find((r) => r.id === id);
    keepRef.current = row ? { id: row.id, y: row.top - (gridRef.current?.scrollTop ?? 0) } : null;
  };
  const changeHeight = (px: number, save = true) => {
    const next = clampRowHeight(px);
    setRowHeight(next);
    if (save) saveRowHeight(live.current.isPhone, next);
  };

  /** Follows one pointer until it is let go; Escape, a lost pointer or `cancelRef` gives it up */
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);
  const follow = (e: ReactPointerEvent, onMove: (ev: PointerEvent) => void, onEnd: (keep: boolean) => void) => {
    cancelRef.current?.();
    const id = e.pointerId;
    const move = (ev: PointerEvent) => { if (ev.pointerId === id) onMove(ev); };
    const end = (keep: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('keydown', key, true);
      cancelRef.current = null;
      onEnd(keep);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === id) end(true); };
    const lost = (ev: PointerEvent) => { if (ev.pointerId === id) end(false); };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('keydown', key, true);
    cancelRef.current = () => end(false);
  };

  /** Dragging the lower edge of a name: that edge stays under the pointer */
  const resizeRows = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const startY = e.clientY;
    const from = rowHeight;
    let next = from;
    holdRow(id);
    follow(e, (ev) => {
      next = clampRowHeight(from + ev.clientY - startY);
      changeHeight(next, false);
    }, (keep) => {
      keepRef.current = null;
      changeHeight(keep ? next : from);
    });
  };

  /** While a drag is held near an edge the grid scrolls on, and `step` runs once per screen frame */
  const scrolling = (start: { clientX: number; clientY: number }, sideways: boolean, step: (x: number, y: number) => void) => {
    let x = start.clientX, y = start.clientY, raf = 0;
    const tick = () => {
      const el = gridRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const { labelWidth, lanesTop } = live.current;
        if (sideways) el.scrollLeft += edgeScrollSpeed(x, r.left + labelWidth, r.right);
        el.scrollTop += edgeScrollSpeed(y, r.top + lanesTop, r.bottom, 18) / 2;
        step(x, y);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return {
      to: (ev: PointerEvent) => { x = ev.clientX; y = ev.clientY; },
      stop: () => cancelAnimationFrame(raf),
    };
  };
  const rowsY = (clientY: number) => {
    const el = gridRef.current!;
    return clientY - el.getBoundingClientRect().top + el.scrollTop - live.current.lanesTop;
  };

  const [rowDrag, setRowDrag] = useState<{ id: string; line: number } | null>(null);
  /** The click after a drag of a name does not select the track */
  const movedRef = useRef(false);
  /** Held by a finger: the browser's own long press (not every system has one) is left out */
  const heldRef = useRef(false);
  const dragRow = (e: ReactPointerEvent, id: string) => {
    const touch = e.pointerType === 'touch';
    if (e.button !== 0 || (!live.current.onMoveRow && !touch)) return;
    movedRef.current = false;
    const { clientX, clientY } = e;
    const begin = (started: boolean) => {
      let on = started, moved = !started, spot: ReturnType<typeof dropBeside> = null;
      heldRef.current = started;
      let run: ReturnType<typeof scrolling> | null = null;
      const start = (at: { clientX: number; clientY: number }) => {
        on = true;
        movedRef.current = true;
        run = scrolling(at, false, (_x, y) => {
          if (moved && !live.current.onMoveRow) return;
          spot = dropBeside(layoutRef.current.rows, rowsY(y));
          const line = spot?.line ?? 0;
          setRowDrag((now) => (now?.id === id && now.line === line ? now : { id, line }));
        });
      };
      if (on) start({ clientX, clientY });
      follow(e, (ev) => {
        if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) >= DRAG_SLOP) {
          moved = true;
          if (!on) start(ev);
        }
        run?.to(ev);
      }, (keep) => {
        run?.stop();
        setRowDrag(null);
        window.setTimeout(() => { movedRef.current = heldRef.current = false; }, 0);
        if (keep && started && !moved) live.current.onHeldName(id, clientX, clientY);
        else if (keep && on && spot && spot.id !== id) live.current.onMoveRow?.(id, spot.id, spot.side);
      });
    };
    // A finger swipes over the names to scroll; resting on one picks it up
    if (touch) live.current.pickUpAfterHold(e, () => begin(true));
    else {
      e.stopPropagation();
      begin(false);
    }
  };

  const [box, setBox] = useState<CelBox | null>(null);
  const startBox = (e: ReactPointerEvent, now = false) => {
    const el = gridRef.current;
    if (!el) return;
    const at = (x: number, y: number) => {
      const r = el.getBoundingClientRect();
      return { frame: Math.max(0, (x - r.left + el.scrollLeft - live.current.labelWidth) / live.current.cell), y: Math.max(0, rowsY(y)) };
    };
    const { clientX, clientY } = e;
    const from = at(clientX, clientY);
    let last: CelBox | null = null;
    let run: ReturnType<typeof scrolling> | null = null;
    const start = (p: { clientX: number; clientY: number }) => {
      run = scrolling(p, true, (x, y) => {
        const to = at(x, y);
        if (last && last.toFrame === to.frame && last.toY === to.y) return;
        last = { fromFrame: from.frame, fromY: from.y, toFrame: to.frame, toY: to.y };
        setBox(last);
        live.current.onBox(last, false);
      });
    };
    if (now) start(e);
    follow(e, (ev) => {
      if (!run && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) >= DRAG_SLOP) start(ev);
      run?.to(ev);
    }, (keep) => {
      run?.stop();
      setBox(null);
      if (last) live.current.onBox(keep ? last : null, true);
    });
  };

  return {
    rowHeight, changeHeight, folded, toggleFold, foldAll, layout, resizeRows,
    rowDrag, dragRow, justMovedRow: () => movedRef.current, holdingName: () => heldRef.current,
    box, startBox, cancel: () => cancelRef.current?.(),
  };
}
