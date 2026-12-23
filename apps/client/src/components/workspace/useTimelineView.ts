import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { AnimationEngine } from '../../engine/AnimationEngine';
import { isReducedMotion } from '../../theme/motion';
import { CELL_KEY, clampCell, readCellWidth } from '../../utils/timelineZoom';
import {
  TIMELINE_ZOOM_EVENT, clampTimelineHeight, edgeScrollSpeed, fitCellWidth, flingVelocity, frameAtOffset, panAxis, readTimelineHeight,
  saveTimelineHeight, scrollForAnchor, timelineWheelAction, wheelFrameSteps, wheelPixels, type TimelineZoomRequest,
} from '../../utils/timelineView';

/** px a finger, pen or mouse travels before a press becomes a drag */
const DRAG_SLOP = 6;
/** A finger resting this long on a cel or clip picks it up; moving sooner drags the tracks */
const TOUCH_HOLD_MS = 260;

/** What a drag along the time does; frames are fractional, the caller floors or rounds them */
export interface TimeDragHandlers {
  onMove: (frame: number) => void;
  /** Released (committed) or taken over by a second finger / the system (not committed) */
  onEnd?: (committed: boolean) => void;
}

/**
 * Moving around the timeline with a wheel, a mouse, a pen or fingers: scrolling, zooming about the
 * pointer, dragging the tracks, scrubbing with the edges scrolling on, and the timeline's height.
 */
export function useTimelineView(opts: {
  engine: AnimationEngine;
  isOpen: boolean;
  isPhone: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  gridRef: RefObject<HTMLDivElement | null>;
  labelWidth: number;
  time: number;
  length: number;
  /** Drops the cel / clip / keyframe drag in progress without applying it (a second finger came down) */
  abortDrag: () => void;
  /** The grid scrolled or its frames changed width */
  onViewChange: (el: HTMLDivElement, cell: number) => void;
}) {
  const { engine, isOpen, isPhone, rootRef, gridRef, labelWidth, time } = opts;
  const live = useRef(opts);
  live.current = opts;

  // An object, so asking for a width always renders and the scroll position below is always applied
  const [view, setView] = useState(() => ({ cell: readCellWidth() }));
  const cellRef = useRef(view.cell);
  /** Scroll position that belongs to a width React has not rendered yet */
  const pendingLeftRef = useRef<number | null>(null);
  /** A finger or the mouse holds the view: the playhead does not pull it back */
  const holdingRef = useRef(false);
  const flingRef = useRef(0);
  /** A finger resting on something it could pick up */
  const holdRef = useRef<{ id: number; timer: number } | null>(null);
  const releasePanRef = useRef<() => void>(() => {});
  const dropHold = () => {
    if (holdRef.current) window.clearTimeout(holdRef.current.timer);
    holdRef.current = null;
  };
  const timeDragRef = useRef<{ stop: (committed: boolean) => void } | null>(null);

  const [height, setHeight] = useState<number | null>(() => readTimelineHeight(isPhone));
  const [resizing, setResizing] = useState(false);
  useEffect(() => setHeight(readTimelineHeight(isPhone)), [isPhone]);

  const stopFling = () => {
    cancelAnimationFrame(flingRef.current);
    flingRef.current = 0;
  };

  /** Zoom so that `frame` (default: whatever is there now) sits `offset` px from the grid's left edge */
  const zoomAbout = (next: number, offset: number, frame?: number) => {
    const el = gridRef.current;
    const cell = clampCell(next);
    const lw = live.current.labelWidth;
    const anchor = frame ?? frameAtOffset(pendingLeftRef.current ?? el?.scrollLeft ?? 0, offset, lw, cellRef.current);
    const left = scrollForAnchor(anchor, offset, lw, cell);
    if (cell === cellRef.current) {
      if (frame === undefined || !el) return;
      if (pendingLeftRef.current !== null) pendingLeftRef.current = left;
      else el.scrollLeft = left;
      return;
    }
    cellRef.current = cell;
    pendingLeftRef.current = left;
    try { localStorage.setItem(CELL_KEY, String(cell)); } catch { /* private mode */ }
    setView({ cell });
  };
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    if (pendingLeftRef.current !== null) {
      el.scrollLeft = pendingLeftRef.current;
      pendingLeftRef.current = null;
    }
    live.current.onViewChange(el, view.cell);
  }, [view, gridRef]);

  /** Buttons and shortcuts: about the playhead while it is on screen, else about the middle */
  const zoomBy = (factor: number) => {
    const el = gridRef.current;
    const lw = live.current.labelWidth;
    const width = el?.clientWidth ?? 0;
    const playhead = lw + live.current.time * cellRef.current - (el?.scrollLeft ?? 0);
    zoomAbout(cellRef.current * factor, playhead >= lw && playhead <= width ? playhead : (lw + width) / 2);
  };
  /** The whole animation (or the playback range) across the visible width */
  const zoomToFit = () => {
    const el = gridRef.current;
    if (!el) return;
    const range = engine.getRange();
    const first = range?.start ?? 0;
    const frames = range ? range.end - range.start + 1 : live.current.length;
    // Rounded down, so the last frame is not cut off
    zoomAbout(Math.floor(fitCellWidth(frames, el.clientWidth, live.current.labelWidth) * 10) / 10, live.current.labelWidth, first);
  };
  const zoomRef = useRef({ zoomAbout, zoomBy, zoomToFit });
  zoomRef.current = { zoomAbout, zoomBy, zoomToFit };

  useEffect(() => {
    if (!isOpen) return;
    const onZoom = (e: Event) => {
      const kind = (e as CustomEvent<TimelineZoomRequest>).detail;
      if (kind === 'fit') zoomRef.current.zoomToFit();
      else zoomRef.current.zoomBy(kind === 'in' ? 1.25 : 0.8);
    };
    window.addEventListener(TIMELINE_ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(TIMELINE_ZOOM_EVENT, onZoom);
  }, [isOpen]);

  // Keep the playhead in view (playback, keyboard stepping), unless the view is being held
  useEffect(() => {
    const el = gridRef.current;
    if (!isOpen || !el || holdingRef.current) return;
    const cell = cellRef.current;
    const x = labelWidth + time * cell;
    if (x < el.scrollLeft + labelWidth || x + cell > el.scrollLeft + el.clientWidth) {
      stopFling();
      el.scrollLeft = Math.max(0, x - labelWidth - cell * 2);
    }
  }, [time, isOpen, labelWidth, gridRef]);

  // Wheel, two fingers and drags. On the timeline's root: the grid only mounts once there is a track.
  // Native listeners, because React's wheel is passive and a second finger must be caught before a cel gets it.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !isOpen) return;
    const inGrid = (target: EventTarget | null) => target instanceof Node && Boolean(gridRef.current?.contains(target));

    let stepRest = 0;
    const onWheel = (e: WheelEvent) => {
      const turn = wheelPixels(e);
      const delta = Math.abs(turn.x) > Math.abs(turn.y) ? turn.x : turn.y;
      if (!inGrid(e.target)) {
        // The button rows have no scrollbar: the wheel runs them sideways
        const row = e.target instanceof Element && !e.ctrlKey && !e.metaKey ? e.target.closest<HTMLElement>('.overflow-x-auto') : null;
        if (!row || !root.contains(row) || row.scrollWidth <= row.clientWidth) return;
        e.preventDefault();
        row.scrollLeft += delta;
        return;
      }
      e.preventDefault();
      stopFling();
      const el = gridRef.current!;
      const offset = e.clientX - el.getBoundingClientRect().left;
      switch (timelineWheelAction(e, offset < live.current.labelWidth)) {
        case 'zoom':
          zoomRef.current.zoomAbout(cellRef.current * Math.exp(-Math.max(-60, Math.min(60, delta)) * 0.006), Math.max(offset, live.current.labelWidth));
          break;
        case 'step': {
          const { steps, rest } = wheelFrameSteps(stepRest, delta);
          stepRest = rest;
          if (!steps) break;
          const eng = live.current.engine;
          if (eng.getIsPlaying()) eng.pause();
          eng.goTo(Math.max(0, Math.min(live.current.length - 1, eng.getTime() + steps)));
          break;
        }
        case 'tracks':
          el.scrollTop += delta;
          break;
        default:
          if (pendingLeftRef.current !== null) pendingLeftRef.current = Math.max(0, pendingLeftRef.current + delta);
          else el.scrollLeft += delta;
      }
    };

    const touches = new Map<number, { x: number; y: number }>();
    let pan: null | { id: number; x: number; y: number; left: number; top: number; moved: boolean; axis: 'x' | 'y' | 'both'; samples: { t: number; x: number; y: number }[] } = null;
    let pinch: null | { a: number; b: number; distance: number; cell: number; frame: number; midY: number; top: number } = null;
    let swallowTimer = 0;
    /** The click / long-press menu that follows a drag of the view is not a pick */
    let swallow = false;
    const swallowNext = () => {
      swallow = true;
      window.clearTimeout(swallowTimer);
      swallowTimer = window.setTimeout(() => { swallow = false; }, 80);
    };
    const capture = (id: number) => {
      try { gridRef.current?.setPointerCapture(id); } catch { /* already gone */ }
    };
    const beginPan = (id: number, x: number, y: number, moved = false) => {
      const el = gridRef.current;
      if (!el) return;
      pan = { id, x, y, left: el.scrollLeft, top: el.scrollTop, moved, axis: 'both', samples: [{ t: performance.now(), x, y }] };
    };
    releasePanRef.current = () => { pan = null; };
    const beginPinch = () => {
      const el = gridRef.current;
      const [[a, p], [b, q]] = [...touches];
      if (!el) return;
      const r = el.getBoundingClientRect();
      pan = null;
      dropHold();
      timeDragRef.current?.stop(false);
      live.current.abortDrag();
      const offset = Math.max(live.current.labelWidth, (p.x + q.x) / 2 - r.left);
      pinch = {
        a, b, distance: Math.max(24, Math.hypot(p.x - q.x, p.y - q.y)), cell: cellRef.current,
        frame: frameAtOffset(pendingLeftRef.current ?? el.scrollLeft, offset, live.current.labelWidth, cellRef.current),
        midY: (p.y + q.y) / 2, top: el.scrollTop,
      };
      holdingRef.current = true;
      capture(a);
      capture(b);
    };

    const onDownCapture = (e: PointerEvent) => {
      if (!inGrid(e.target)) return;
      stopFling();
      swallow = false;
      if (e.pointerType !== 'touch') return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size < 2) return;
      // The second finger zooms: it must not pick, drag or scrub anything under it
      e.stopPropagation();
      e.preventDefault();
      if (touches.size === 2) beginPinch();
    };
    const onDown = (e: PointerEvent) => {
      if (!inGrid(e.target) || pinch) return;
      const middle = e.pointerType === 'mouse' && e.button === 1;
      if (!middle && (e.pointerType === 'mouse' || e.button !== 0)) return;
      beginPan(e.pointerId, e.clientX, e.clientY);
    };
    const onMove = (e: PointerEvent) => {
      const el = gridRef.current;
      if (!el) return;
      const touch = touches.get(e.pointerId);
      if (touch) { touch.x = e.clientX; touch.y = e.clientY; }
      if (pinch) {
        if (e.pointerId !== pinch.a && e.pointerId !== pinch.b) return;
        const p = touches.get(pinch.a), q = touches.get(pinch.b);
        if (!p || !q) return;
        const distance = Math.max(24, Math.hypot(p.x - q.x, p.y - q.y));
        const offset = (p.x + q.x) / 2 - el.getBoundingClientRect().left;
        zoomRef.current.zoomAbout(pinch.cell * (distance / pinch.distance), offset, pinch.frame);
        el.scrollTop = pinch.top - ((p.y + q.y) / 2 - pinch.midY);
        return;
      }
      if (!pan || e.pointerId !== pan.id) return;
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (!pan.moved) {
        if (Math.hypot(dx, dy) < DRAG_SLOP) return;
        pan.moved = true;
        dropHold();
        pan.axis = e.pointerType === 'mouse' ? 'both' : panAxis(dx, dy);
        holdingRef.current = true;
        capture(e.pointerId);
      }
      pan.samples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
      if (pan.samples.length > 12) pan.samples.shift();
      if (pan.axis !== 'y') el.scrollLeft = pan.left - dx;
      if (pan.axis !== 'x') el.scrollTop = pan.top - dy;
    };
    const fling = (v: { x: number; y: number }) => {
      const el = gridRef.current;
      if (!el || isReducedMotion() || Math.hypot(v.x, v.y) < 0.15) return;
      let { x, y } = v;
      // Kept here: scrollLeft may round to whole px, which would eat a slow glide
      let left = el.scrollLeft, top = el.scrollTop, last = performance.now();
      const tick = (now: number) => {
        const dt = Math.min(40, Math.max(0, now - last));
        last = now;
        left -= x * dt;
        top -= y * dt;
        el.scrollLeft = left;
        el.scrollTop = top;
        const decay = Math.exp(-dt / 300);
        x *= decay;
        y *= decay;
        const stuck = left < -1 || left > el.scrollWidth - el.clientWidth + 1;
        flingRef.current = Math.hypot(x, y) > 0.03 && !(stuck && Math.abs(y) < 0.03) ? requestAnimationFrame(tick) : 0;
      };
      flingRef.current = requestAnimationFrame(tick);
    };
    const onUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (holdRef.current?.id === e.pointerId) dropHold();
      if (pinch && (e.pointerId === pinch.a || e.pointerId === pinch.b)) {
        pinch = null;
        swallowNext();
        // The finger still down keeps dragging the tracks from here
        const rest = [...touches][0];
        if (rest) beginPan(rest[0], rest[1].x, rest[1].y, true);
        else holdingRef.current = false;
        return;
      }
      if (!pan || e.pointerId !== pan.id) return;
      const done = pan;
      pan = null;
      if (!done.moved) return;
      holdingRef.current = false;
      swallowNext();
      if (e.type === 'pointercancel' || e.pointerType === 'mouse') return;
      const v = flingVelocity(done.samples, performance.now());
      fling({ x: done.axis === 'y' ? 0 : v.x, y: done.axis === 'x' ? 0 : v.y });
    };
    const onClickCapture = (e: MouseEvent) => {
      if (!inGrid(e.target) || !(swallow || pinch || pan?.moved)) return;
      e.stopPropagation();
      e.preventDefault();
    };
    // The middle button drags the tracks instead of starting the browser's own auto-scroll
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1 && inGrid(e.target)) e.preventDefault();
    };

    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('pointerdown', onDownCapture, true);
    root.addEventListener('mousedown', onMouseDown);
    root.addEventListener('click', onClickCapture, true);
    root.addEventListener('contextmenu', onClickCapture, true);
    // On the window, after React's handlers: a press that a cel, a handle or the ruler took stops before it
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      stopFling();
      dropHold();
      window.clearTimeout(swallowTimer);
      holdingRef.current = false;
      timeDragRef.current?.stop(false);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('pointerdown', onDownCapture, true);
      root.removeEventListener('mousedown', onMouseDown);
      root.removeEventListener('click', onClickCapture, true);
      root.removeEventListener('contextmenu', onClickCapture, true);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isOpen, rootRef, gridRef]);

  /**
   * Drag along the time from a press on the ruler or one of its handles. Held near either side the
   * grid scrolls on, and `onMove` runs at most once per screen frame.
   */
  const startTimeDrag = (e: ReactPointerEvent<HTMLElement>, handlers: TimeDragHandlers) => {
    const grid = gridRef.current;
    if (!grid || e.button !== 0) return;
    e.stopPropagation(); // not a drag of the tracks
    timeDragRef.current?.stop(false);
    const target = e.currentTarget;
    const id = e.pointerId;
    const startX = e.clientX;
    let x = startX, moved = false, raf = 0, last: number | null = null;
    const at = () => frameAtOffset(grid.scrollLeft, x - grid.getBoundingClientRect().left, live.current.labelWidth, cellRef.current);
    const tick = () => {
      const r = grid.getBoundingClientRect();
      grid.scrollLeft += edgeScrollSpeed(x, r.left + live.current.labelWidth, r.right);
      const frame = at();
      if (frame !== last) {
        last = frame;
        handlers.onMove(frame);
      }
      raf = requestAnimationFrame(tick);
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      x = ev.clientX;
      if (moved || Math.abs(x - startX) < 3) return;
      moved = true;
      holdingRef.current = true;
      raf = requestAnimationFrame(tick);
    };
    const stop = (committed: boolean) => {
      if (timeDragRef.current?.stop !== stop) return;
      timeDragRef.current = null;
      cancelAnimationFrame(raf);
      holdingRef.current = false;
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (moved && committed) {
        const frame = at();
        if (frame !== last) handlers.onMove(frame);
      }
      handlers.onEnd?.(committed && moved);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (ev.type === 'pointerup') x = ev.clientX;
      stop(ev.type === 'pointerup');
    };
    timeDragRef.current = { stop };
    try { target.setPointerCapture(id); } catch { /* released already */ }
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  /** Touch: a swipe over a cel drags the tracks, resting on it first picks it up */
  const pickUpAfterHold = (e: ReactPointerEvent, pickUp: () => void) => {
    dropHold();
    const id = e.pointerId;
    holdRef.current = {
      id,
      timer: window.setTimeout(() => {
        holdRef.current = null;
        releasePanRef.current();
        try { navigator.vibrate?.(12); } catch { /* not allowed */ }
        pickUp();
      }, TOUCH_HOLD_MS),
    };
  };

  const applyHeight = (px: number | null, save: boolean) => {
    const next = px === null ? null : clampTimelineHeight(px, window.innerHeight);
    setHeight(next);
    if (save) saveTimelineHeight(isPhone, next);
  };
  /** The bar along the top edge: drag it, or use the arrow keys; a double click brings the usual height back */
  const heightHandle = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const root = rootRef.current;
      if (!root || e.button !== 0) return;
      e.stopPropagation();
      const target = e.currentTarget;
      const id = e.pointerId;
      const startY = e.clientY;
      const from = root.getBoundingClientRect().height;
      let next: number | null = null;
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== id || (next === null && Math.abs(ev.clientY - startY) < 3)) return;
        if (next === null) setResizing(true);
        next = from + startY - ev.clientY;
        applyHeight(next, false);
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        target.removeEventListener('pointermove', onMove);
        target.removeEventListener('pointerup', onUp);
        target.removeEventListener('pointercancel', onUp);
        setResizing(false);
        if (next !== null) applyHeight(next, true);
      };
      try { target.setPointerCapture(id); } catch { /* released already */ }
      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onUp);
    },
    onDoubleClick: () => applyHeight(null, true),
    onKeyDown: (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      e.stopPropagation();
      applyHeight((rootRef.current?.getBoundingClientRect().height ?? 200) + (e.key === 'ArrowUp' ? 20 : -20), true);
    },
  };

  return { cellWidth: view.cell, zoomBy, zoomToFit, startTimeDrag, pickUpAfterHold, height, resizing, heightHandle };
}
