import { useSyncExternalStore } from 'react';
import { dockActions, getDockLayout, type FloatPillPos, type PanelId } from './dockStore';

/**
 * 懸浮視窗 in the touch layouts (phone, tablet, 口袋, 平板極簡). Those have no docks: a panel opens in the
 * drawer until it is pulled out, and then stays on the canvas as a window or ball of its own. The
 * list tells the two apart, since a desktop layout may place panels as floating by default.
 */
export const TOUCH_FLOATS_KEY = 'atelier_touch_float_panels_v1';

const read = (): readonly PanelId[] => {
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(TOUCH_FLOATS_KEY) ?? '[]');
    const known = getDockLayout().panels;
    return Array.isArray(raw) ? raw.filter((id): id is PanelId => typeof id === 'string' && id in known) : [];
  } catch {
    return [];
  }
};

let ids: readonly PanelId[] = read();
const listeners = new Set<() => void>();

function commit(next: readonly PanelId[]) {
  if (next.length === ids.length && next.every((id, i) => id === ids[i])) return;
  ids = next;
  try { globalThis.localStorage?.setItem(TOUCH_FLOATS_KEY, JSON.stringify(ids)); } catch { /* kept for this session */ }
  listeners.forEach((listener) => listener());
}

export const getTouchFloats = () => ids;
export const subscribeTouchFloats = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const useTouchFloats = () => useSyncExternalStore(subscribeTouchFloats, getTouchFloats, getTouchFloats);

/** Pulled out and still open (closing the window puts the panel back into the drawer) */
export const isTouchFloating = (id: PanelId) => ids.includes(id) && getDockLayout().panels[id].visible;

/**
 * A window that leaves most of a small screen free, with its title bar under the finger. Without a
 * finger (the drawer's button) each further window sits lower, so no title bar gets covered.
 */
export function touchFloatRect(at: { x: number; y: number } | null, view: { width: number; height: number }, others = 0) {
  const w = Math.round(Math.min(340, Math.max(220, view.width * 0.7)));
  const h = Math.round(Math.min(420, Math.max(200, view.height * 0.42)));
  const x = at ? at.x - w / 2 : (view.width - w) / 2;
  const y = at ? at.y - 16 : view.height * 0.14 + (others % 4) * 48;
  return {
    x: Math.round(Math.max(8, Math.min(view.width - w - 8, x))),
    y: Math.round(Math.max(56, Math.min(view.height - h - 72, y))),
    w, h,
  };
}

/** How close to a side edge a dragged window turns into a ball */
export const EDGE_BALL_PX = 30;
export const isAtSideEdge = (x: number, width: number) => x < EDGE_BALL_PX || x > width - EDGE_BALL_PX;

/** Large enough for the place each panel has of its own */
export const hasRoomForOwnPlaces = (view: { width: number; height: number }) => view.width >= 900 && view.height >= 600;

export function floatFromDrawer(id: PanelId, at: { x: number; y: number } | null = null) {
  const view = { width: window.innerWidth, height: window.innerHeight };
  if (!at && hasRoomForOwnPlaces(view)) dockActions.moveTo(id, 'float');
  else dockActions.floatAt(id, touchFloatRect(at, view, ids.filter((p) => p !== id && isTouchFloating(p)).length));
  commit([...ids.filter((p) => p !== id), id]);
}

export function ballFromDrawer(id: PanelId, pos?: FloatPillPos) {
  const balls = ids.filter((p) => p !== id && isTouchFloating(p)).length;
  floatFromDrawer(id);
  // Without a finger: down the right edge, clear of the windows
  dockActions.minimizePanelToPill(id, pos ?? { x: window.innerWidth - 64, y: 112 + (balls % 6) * 56 });
}

export const forgetTouchFloat = (id: PanelId) => commit(ids.filter((p) => p !== id));
