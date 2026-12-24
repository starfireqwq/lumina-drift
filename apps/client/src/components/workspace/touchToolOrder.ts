import { useSyncExternalStore } from 'react';
import type { ToolCategoryId } from './toolCatalog';

/** 觸控工具列: which tools the touch strip shows and in what order (local only, never synced). */
export interface TouchToolOrder {
  order: readonly ToolCategoryId[];
  hidden: readonly ToolCategoryId[];
}

export const TOUCH_TOOL_ORDER_KEY = 'atelier_touch_tool_order_v1';

const EVERY_TOOL = [
  'object', 'paint', 'eraser', 'blend', 'fill', 'gradient', 'eyedropper', 'select', 'transform',
  'vector', 'shape', 'ruler', 'text', 'comic', 'animation', 'hand',
] as const satisfies readonly ToolCategoryId[];

/** Drops what this version does not know; a tool newer than the saved list goes after its usual neighbour. */
export function normalizeTouchToolOrder(raw: unknown, all: readonly ToolCategoryId[] = EVERY_TOOL): TouchToolOrder {
  const source = raw && typeof raw === 'object' ? raw as { order?: unknown; hidden?: unknown } : {};
  const known = (list: unknown): ToolCategoryId[] =>
    Array.isArray(list) ? [...new Set(list)].filter((id): id is ToolCategoryId => all.includes(id as ToolCategoryId)) : [];
  const order = known(source.order);
  all.forEach((id, index) => {
    if (order.includes(id)) return;
    order.splice(index === 0 ? 0 : order.indexOf(all[index - 1]) + 1, 0, id);
  });
  const hidden = known(source.hidden);
  return { order, hidden: hidden.length < all.length ? hidden : [] };
}

/** The tools of the strip. The one in hand is always there, or nothing would tell which tool draws. */
export const shownTouchTools = ({ order, hidden }: TouchToolOrder, inHand?: ToolCategoryId): ToolCategoryId[] =>
  order.filter((id) => id === inHand || !hidden.includes(id));

export function moveTouchTool(state: TouchToolOrder, id: ToolCategoryId, to: number): TouchToolOrder {
  const order = state.order.filter((other) => other !== id);
  order.splice(Math.max(0, Math.min(order.length, to)), 0, id);
  return { ...state, order };
}

/** The last tool left cannot be hidden */
export function toggleTouchTool(state: TouchToolOrder, id: ToolCategoryId): TouchToolOrder {
  if (state.hidden.includes(id)) return { ...state, hidden: state.hidden.filter((other) => other !== id) };
  return state.hidden.length + 1 < state.order.length ? { ...state, hidden: [...state.hidden, id] } : state;
}

const read = (): TouchToolOrder => {
  try {
    return normalizeTouchToolOrder(JSON.parse(globalThis.localStorage?.getItem(TOUCH_TOOL_ORDER_KEY) ?? 'null'));
  } catch {
    return normalizeTouchToolOrder(null);
  }
};

let current = read();
const listeners = new Set<() => void>();

export const getTouchToolOrder = () => current;
export function setTouchToolOrder(next: TouchToolOrder): void {
  if (next === current) return;
  current = next;
  try { globalThis.localStorage?.setItem(TOUCH_TOOL_ORDER_KEY, JSON.stringify(next)); } catch { /* kept for this session */ }
  listeners.forEach((listener) => listener());
}
export const resetTouchToolOrder = () => setTouchToolOrder(normalizeTouchToolOrder(null));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const useTouchToolOrder = () => useSyncExternalStore(subscribe, getTouchToolOrder, getTouchToolOrder);
