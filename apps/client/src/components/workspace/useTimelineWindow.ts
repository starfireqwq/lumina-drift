import React, { useLayoutEffect, useRef, useState } from 'react';
import { startDrag } from './DockSystem';
import { claimTopZ, safeWindowPosition, useWindowBall } from './ToolWindow';
import { clampTimelinePosition, shouldSnapWindowToBall } from './toolWindowBall';

export function useTimelineWindow(root: React.RefObject<HTMLDivElement | null>, open: boolean) {
  const [floating, setFloating] = useState(false);
  const [zIndex, setZIndex] = useState(claimTopZ);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [point, setPoint] = useState<{ left: number; top: number }>();
  const dock = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.style.display = 'contents';
    return element;
  });
  const controls = useWindowBall('timeline', window, !open);
  const { ball, setBall } = controls;

  // Move a stable portal host so the grid keeps its scroll position and native input listeners.
  useLayoutEffect(() => {
    if (!open) return;
    const parent = floating ? document.body : dock.current;
    parent?.appendChild(host);
    return () => host.remove();
  }, [floating, host, open]);

  useLayoutEffect(() => {
    if (!open) {
      setBall(null);
      setFloating(false);
      return;
    }
    const el = root.current;
    if (!floating || ball || !el) return;
    const fit = () => {
      const { width, height } = el.getBoundingClientRect();
      setSize({ width, height });
      setPoint(p => clampTimelinePosition(p?.left ?? (window.innerWidth - width) / 2,
        p?.top ?? window.innerHeight - height - 88, width, height, window.innerWidth, window.innerHeight));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [root, floating, ball, open, setBall]);

  const move = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || !root.current) return;
    const { left, top, width, height } = root.current.getBoundingClientRect();
    const sx = e.clientX;
    startDrag(e, (dx, dy) => {
      setPoint(clampTimelinePosition(left + dx, top + dy, width, height, window.innerWidth, window.innerHeight));
    }, ev => {
      if (ev.type === 'pointercancel') { setPoint({ left, top }); return; }
      const dx = ev.clientX - sx;
      const side = shouldSnapWindowToBall({ x: left + dx, w: width }, window.innerWidth, ev.clientX);
      if ((side === 'left' && dx < -6) || (side === 'right' && dx > 6)) {
        setPoint({ left, top });
        setBall({ side, y: ev.clientY });
      }
    });
  };
  const bringToFront = () => setZIndex(claimTopZ());
  const style: React.CSSProperties = floating ? {
    position: 'fixed', zIndex,
    ...(point && safeWindowPosition(point.left, point.top, size.width, size.height)),
    maxWidth: 'calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px) - 16px)',
    width: 'min(880px, max(350px, 84vw), calc(100vw - 16px))',
    maxHeight: 'min(70vh, calc(100vh - 60px))',
  } : {};
  return { ...controls, dock, host, floating, setFloating, move, style, bringToFront, zIndex };
}
