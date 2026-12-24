import { useSyncExternalStore } from 'react';

/**
 * The room bar (code, members, leave) floats just under the menus. With the tools in the row above the
 * canvas it would lie on top of them, so the workspace then offers it a line of its own below the tools.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

export const setRoomBarSlot = (element: HTMLElement | null): void => {
  if (element === slot) return;
  slot = element;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSlot = () => slot;

export const useRoomBarSlot = () => useSyncExternalStore(subscribe, getSlot, getSlot);
