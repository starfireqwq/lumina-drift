// An overlay can offer its single-finger tool to the canvas recognizer without
// consuming the first finger of a possible pinch. The canvas owns capture.
export const overlayTouchTools = new WeakMap<PointerEvent, (event: PointerEvent) => void>();

/** Keep native page gestures off the drawing surface without disabling panel scrolling. */
export function bindCanvasTouchGuards(surface: HTMLElement, onEmpty: () => void) {
  const options = { passive: false, capture: true };
  const prevent = (event: Event) => {
    const target = event.target as Element | null;
    if (!event.cancelable || target?.closest?.(
      'button, input, select, textarea, [contenteditable], [role="dialog"], [role="menu"], [data-tool-window], .atelier-popover'
    )) return;
    if (event.type.startsWith('touch') && (event as TouchEvent).touches.length < 2) return;
    event.preventDefault();
  };
  const kinds = ['gesturestart', 'gesturechange', 'gestureend', 'touchstart', 'touchmove'];
  for (const kind of kinds) surface.addEventListener(kind, prevent, options);
  // A native end with an empty contact list can recover a missing pointerup. Allow
  // the corresponding pointerup to finish first, and never reset a newer session.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => clearTimeout(timer);
  const end = (event: TouchEvent) => {
    clear();
    if (!event.touches.length) timer = setTimeout(onEmpty, 0);
  };
  surface.addEventListener('pointerdown', clear, true);
  surface.addEventListener('touchend', end, true);
  surface.addEventListener('touchcancel', end, true);
  return () => {
    clear();
    for (const kind of kinds) surface.removeEventListener(kind, prevent, true);
    surface.removeEventListener('pointerdown', clear, true);
    surface.removeEventListener('touchend', end, true);
    surface.removeEventListener('touchcancel', end, true);
  };
}
