import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { dockActions, type SlidersDock } from './dockStore';

export const SLIDERS_DOCK_OPTIONS = [
  { edge: 'top', slot: 'outer', label: 'top' },
  { edge: 'bottom', slot: 'outer', label: 'bottom' },
  { edge: 'left', slot: 'outer', label: 'leftOuter' },
  { edge: 'left', slot: 'betweenRailAndDock', label: 'leftBetween' },
  { edge: 'left', slot: 'inner', label: 'leftInner' },
  { edge: 'right', slot: 'outer', label: 'rightOuter' },
  { edge: 'right', slot: 'betweenRailAndDock', label: 'rightBetween' },
  { edge: 'right', slot: 'inner', label: 'rightInner' },
] as const satisfies readonly (SlidersDock & { label: string })[];

export const slidersDockKey = ({ edge, slot }: SlidersDock) => `${edge}:${slot}`;

export interface SlidersDropTarget {
  dock: SlidersDock;
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;
}

/** The closest point can be anywhere along an indicator, including its ends. */
export function nearestSlidersDrop(x: number, y: number, targets: readonly SlidersDropTarget[]): SlidersDropTarget | null {
  let nearest: SlidersDropTarget | null = null;
  let best = Infinity;
  for (const target of targets) {
    const { left, top, right, bottom } = target.rect;
    const dx = Math.max(0, left - x, x - right);
    const dy = Math.max(0, top - y, y - bottom);
    const distance = dx * dx + dy * dy;
    if (distance < best) {
      nearest = target;
      best = distance;
    }
  }
  return nearest;
}

function measureDropTargets(root: HTMLElement): SlidersDropTarget[] {
  const bounds = root.getBoundingClientRect();
  const halfThickness = 2;
  const gap = 14;
  const sideInset = { left: halfThickness - gap, right: halfThickness - gap };
  const targets: SlidersDropTarget[] = [];
  for (const { edge, slot } of SLIDERS_DOCK_OPTIONS) {
    const anchor = root.querySelector<HTMLElement>(`[data-sliders-anchor="${edge}:${slot}"]`);
    if (!anchor) continue;
    const rect = anchor.getBoundingClientRect();
    if (edge === 'top' || edge === 'bottom') {
      const y = Math.max(bounds.top + halfThickness, Math.min(bounds.bottom - halfThickness, (rect.top + rect.bottom) / 2));
      targets.push({ dock: { edge, slot }, rect: { left: rect.left, top: y - halfThickness, right: rect.right, bottom: y + halfThickness } });
    } else {
      const center = (rect.left + rect.right) / 2;
      const inset = edge === 'left' ? center - bounds.left : bounds.right - center;
      // A hidden rail or panel column can leave adjacent anchors at the same x position.
      sideInset[edge] = Math.max(sideInset[edge] + gap, inset);
      const x = edge === 'left' ? bounds.left + sideInset[edge] : bounds.right - sideInset[edge];
      targets.push({
        dock: { edge, slot },
        rect: { left: x - halfThickness, top: bounds.top + 8, right: x + halfThickness, bottom: bounds.bottom - 8 },
      });
    }
  }
  return targets;
}

interface Drag {
  button: HTMLButtonElement;
  pointerId: number;
  startX: number;
  startY: number;
  targets: SlidersDropTarget[];
  moved: boolean;
}

export function useBrushSlidersDock() {
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<{
    root: HTMLElement;
    targets: SlidersDropTarget[];
    nearest: SlidersDropTarget | null;
  } | null>(null);

  const finishDrag = useCallback((ignoreClick: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    suppressClick.current = ignoreClick;
    setPreview(null);
    if (drag.button.hasPointerCapture(drag.pointerId)) drag.button.releasePointerCapture(drag.pointerId);
  }, []);

  const ownerWindow = preview?.root.ownerDocument.defaultView;
  useEffect(() => {
    if (!ownerWindow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      finishDrag(true);
    };
    const cancel = () => finishDrag(true);
    ownerWindow.addEventListener('keydown', onKeyDown, true);
    ownerWindow.addEventListener('blur', cancel);
    ownerWindow.addEventListener('resize', cancel);
    return () => {
      ownerWindow.removeEventListener('keydown', onKeyDown, true);
      ownerWindow.removeEventListener('blur', cancel);
      ownerWindow.removeEventListener('resize', cancel);
    };
  }, [finishDrag, ownerWindow]);

  const updateDrag = (e: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return null;
    drag.moved ||= Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= 5;
    return drag;
  };

  return {
    preview,
    suppressClick,
    gripDrag: {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0 || dragRef.current) return;
        suppressClick.current = false;
        const button = e.currentTarget;
        const root = button.closest<HTMLElement>('[data-dock-root]');
        if (!root) return;
        e.stopPropagation();
        try { button.setPointerCapture(e.pointerId); } catch { return; }
        const targets = measureDropTargets(root);
        dragRef.current = { button, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, targets, moved: false };
        setPreview({ root, targets, nearest: null });
      },
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
        const drag = updateDrag(e);
        if (!drag?.moved) return;
        const nearest = nearestSlidersDrop(e.clientX, e.clientY, drag.targets);
        setPreview((current) => current && current.nearest !== nearest ? { ...current, nearest } : current);
      },
      onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
        const drag = updateDrag(e);
        if (!drag) return;
        const nearest = drag.moved ? nearestSlidersDrop(e.clientX, e.clientY, drag.targets) : null;
        finishDrag(drag.moved);
        if (nearest) dockActions.setSlidersDock(nearest.dock);
      },
      onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => {
        if (dragRef.current?.pointerId === e.pointerId) finishDrag(true);
      },
      onLostPointerCapture: (e: PointerEvent<HTMLButtonElement>) => {
        if (dragRef.current?.pointerId === e.pointerId) finishDrag(true);
      },
    },
  };
}
