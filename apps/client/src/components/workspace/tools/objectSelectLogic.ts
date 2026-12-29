import { useSyncExternalStore } from 'react';

export type ObjectSelectMode = 'click' | 'marquee';
export type ObjectSelectTarget = 'auto' | '2d' | '3d';
export interface ObjectSelectSettings {
  mode: ObjectSelectMode;
  pierceThrough: boolean;
  target: ObjectSelectTarget;
}

const defaults: ObjectSelectSettings = { mode: 'click', pierceThrough: false, target: 'auto' };
let settings = defaults;
const listeners = new Set<() => void>();
function update(patch: Partial<ObjectSelectSettings>) {
  const next = { ...settings, ...patch };
  if (next.mode === settings.mode && next.target === settings.target && next.pierceThrough === settings.pierceThrough) return;
  settings = next;
  listeners.forEach(fn => fn());
}
export const objectSelectStore = {
  get: () => settings, update, set: update, reset: () => update(defaults),
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
};
export function useObjectSelectSettings() {
  return useSyncExternalStore(objectSelectStore.subscribe, objectSelectStore.get, objectSelectStore.get);
}

type SelectionInput = { hits: readonly string[]; currentSelectedIds: ReadonlySet<string>; shiftKey: boolean };
type Selection = { activeId: string | null; selectedIds: string[] };
export function resolveObjectClickSelection({
  hits, currentActiveId, currentSelectedIds, pierceThrough, shiftKey,
}: SelectionInput & { currentActiveId: string | null; pierceThrough: boolean }): Selection & {
  mode: 'selected' | 'keep-multi' | 'empty';
} {
  const keep = () => ({ activeId: currentActiveId, selectedIds: [...currentSelectedIds], mode: 'keep-multi' as const });
  if (!hits.length) return shiftKey ? keep() : { activeId: null, selectedIds: [], mode: 'empty' };
  if (pierceThrough) return {
    activeId: hits[0], selectedIds: shiftKey ? [...new Set([...currentSelectedIds, ...hits])] : [...hits], mode: 'selected',
  };
  if (!shiftKey && currentSelectedIds.size > 1 && hits.some(id => currentSelectedIds.has(id))) return keep();
  if (!shiftKey) return { activeId: hits[0], selectedIds: [hits[0]], mode: 'selected' };
  const ids = new Set(currentSelectedIds);
  const removed = ids.delete(hits[0]);
  if (!removed) ids.add(hits[0]);
  const selectedIds = [...ids];
  return { activeId: removed ? selectedIds[0] ?? null : hits[0], selectedIds, mode: selectedIds.length ? 'selected' : 'empty' };
}

export function resolveObjectMarqueeSelection({ hits, currentSelectedIds, shiftKey }: SelectionInput): Selection {
  const selectedIds = shiftKey ? [...new Set([...currentSelectedIds, ...hits])] : [...hits];
  return { activeId: selectedIds[0] ?? null, selectedIds };
}

type Point = { x: number; y: number };
export function normalizeMarqueeRect(a: Point, b: Point) {
  const minX = Math.min(a.x, b.x), minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x, b.x), maxY = Math.max(a.y, b.y);
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}
export function shouldStartObjectDrag(start: Point, current: Point, thresholdPx = 3) {
  return Math.hypot(current.x - start.x, current.y - start.y) >= thresholdPx;
}

export type ObjectBounds = Pick<ReturnType<typeof normalizeMarqueeRect>, 'minX' | 'minY' | 'maxX' | 'maxY'>;
export function unionObjectBounds(boxes: ObjectBounds[]) {
  return boxes.reduce<ObjectBounds | null>((a, b) => a ? ({
    minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
  }) : b, null);
}
export type ObjectFeedback = { marquee?: ObjectBounds; dragOffset?: { ids: readonly string[]; dx: number; dy: number } };

// Per workspace, only the SVG subscribes to high-frequency feedback.
export function createObjectFeedback() {
  let value: ObjectFeedback = {};
  const subscribers = new Set<() => void>();
  return {
    get: () => value,
    set(next: ObjectFeedback) {
      value = next;
      subscribers.forEach(fn => fn());
    },
    subscribe(fn: () => void) {
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    },
  };
}
