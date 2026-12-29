import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { clampToolPopoverLongPressMs, LONG_PRESS_MOVE_TOLERANCE_PX } from './toolPopoverLogic';

interface ButtonOptions {
  enabled: boolean;
  delayMs?: number;
  onLongPress: (anchor: HTMLElement) => void;
  onClick: (anchor: HTMLElement) => void;
  onPointerDownExtra?: (event: PointerEvent<HTMLButtonElement>) => void;
}

interface Press {
  anchor: HTMLButtonElement;
  pointerId: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
}

export function useLongPressPopoverHandler() {
  const pending = useRef<Press | null>(null);
  const suppressed = useRef<{ anchor: HTMLElement; until: number } | null>(null);

  function cancel() {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
  }
  useEffect(() => cancel, []);

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const press = pending.current;
    if (press?.pointerId !== event.pointerId || press.anchor !== event.currentTarget) return;
    // A user may keep holding the button well past the initial delay.
    if (suppressed.current?.anchor === press.anchor) suppressed.current.until = Date.now() + 450;
    cancel();
  }

  function intercept(event: MouseEvent<HTMLButtonElement>) {
    const block = suppressed.current;
    if (!block || block.anchor !== event.currentTarget) return false;
    if (Date.now() > block.until && pending.current?.anchor !== block.anchor) {
      suppressed.current = null;
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  function bindButton({ enabled, delayMs, onLongPress, onClick, onPointerDownExtra }: ButtonOptions) {
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        cancel();
        suppressed.current = null;
        onPointerDownExtra?.(event);
        if (!enabled) return;
        const { currentTarget: anchor, clientX: x, clientY: y, pointerId } = event;
        const timer = setTimeout(() => {
          if (!anchor.isConnected || anchor.disabled) return;
          suppressed.current = { anchor, until: Date.now() + 450 };
          onLongPress(anchor);
        }, clampToolPopoverLongPressMs(delayMs));
        pending.current = { anchor, pointerId, x, y, timer };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const press = pending.current;
        if (press?.pointerId === event.pointerId &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_MOVE_TOLERANCE_PX) {
          finish(event);
        }
      },
      onPointerUp: finish,
      onPointerCancel: finish,
      onPointerLeave: finish,
      onClick(event: MouseEvent<HTMLButtonElement>) {
        if (!intercept(event)) onClick(event.currentTarget);
      },
      onContextMenu(event: MouseEvent<HTMLButtonElement>) { intercept(event); },
    };
  }

  return { bindButton };
}
