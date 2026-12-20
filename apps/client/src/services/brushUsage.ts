/**
 * Brush library usage: which brushes were picked, how often and when, plus the list's sort order.
 * Kept per device in localStorage (it is a personal habit, not part of any document).
 */
export const BRUSH_USAGE_KEY = 'atelier_brush_usage_v1';
export const BRUSH_SORT_KEY = 'atelier_brush_sort_v1';
export const RECENT_BRUSH_LIMIT = 8;
const MAX_TRACKED = 200;

export type BrushSortMode = 'manual' | 'name' | 'recent' | 'usage' | 'newest';
export const BRUSH_SORT_MODES: readonly BrushSortMode[] = ['manual', 'name', 'recent', 'usage', 'newest'];

export interface BrushUsageEntry { count: number; last: number }
export type BrushUsage = Record<string, BrushUsageEntry>;

interface SortableBrush { id: string; createdAt?: number }

let usage: BrushUsage | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

export function parseBrushUsage(raw: unknown): BrushUsage {
  const out: BrushUsage = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.length > 200 || !value || typeof value !== 'object') continue;
    const { count, last } = value as Record<string, unknown>;
    if (typeof count !== 'number' || typeof last !== 'number' || !Number.isFinite(count) || !Number.isFinite(last)) continue;
    out[id] = { count: Math.max(0, Math.min(1e9, Math.floor(count))), last: Math.max(0, last) };
  }
  return out;
}

export function getBrushUsage(): BrushUsage {
  if (usage) return usage;
  try { usage = parseBrushUsage(JSON.parse(storage()?.getItem(BRUSH_USAGE_KEY) ?? 'null')); } catch { usage = parseBrushUsage(null); }
  return usage;
}

export function subscribeBrushUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Adds one use; keeps only the most recently used MAX_TRACKED brushes. */
export function withBrushUse(current: BrushUsage, id: string, now: number): BrushUsage {
  const next: BrushUsage = { ...current, [id]: { count: (current[id]?.count ?? 0) + 1, last: now } };
  const ids = Object.keys(next);
  if (ids.length <= MAX_TRACKED) return next;
  ids.sort((a, b) => next[b].last - next[a].last);
  const trimmed: BrushUsage = Object.create(null);
  for (const key of ids.slice(0, MAX_TRACKED)) trimmed[key] = next[key];
  return trimmed;
}

export function recordBrushUse(id: string | null | undefined): void {
  if (!id) return;
  usage = withBrushUse(getBrushUsage(), id, Date.now());
  try { storage()?.setItem(BRUSH_USAGE_KEY, JSON.stringify(usage)); } catch { /* storage full or private mode */ }
  for (const listener of listeners) listener();
}

export function loadBrushSort(): BrushSortMode {
  const value = storage()?.getItem(BRUSH_SORT_KEY);
  return BRUSH_SORT_MODES.includes(value as BrushSortMode) ? value as BrushSortMode : 'manual';
}

export function saveBrushSort(mode: BrushSortMode): void {
  try { storage()?.setItem(BRUSH_SORT_KEY, mode); } catch { /* ignore */ }
}

/** Returns a new array in the chosen order; 'manual' keeps the library order. Ties keep library order. */
export function sortBrushes<T extends SortableBrush>(brushes: readonly T[], mode: BrushSortMode, stats: BrushUsage, nameOf: (brush: T) => string): T[] {
  const indexed = brushes.map((brush, index) => ({ brush, index }));
  const by = (score: (brush: T) => number) => indexed.sort((a, b) => score(b.brush) - score(a.brush) || a.index - b.index);
  switch (mode) {
    case 'name': {
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      indexed.sort((a, b) => collator.compare(nameOf(a.brush), nameOf(b.brush)) || a.index - b.index);
      break;
    }
    case 'recent': by((brush) => stats[brush.id]?.last ?? 0); break;
    case 'usage': by((brush) => stats[brush.id]?.count ?? 0); break;
    case 'newest': by((brush) => brush.createdAt ?? 0); break;
    default: break;
  }
  return indexed.map(({ brush }) => brush);
}

/** The most recently used brushes that still exist, newest first. */
export function recentBrushes<T extends SortableBrush>(brushes: readonly T[], stats: BrushUsage, limit = RECENT_BRUSH_LIMIT): T[] {
  return brushes
    .filter((brush) => stats[brush.id]?.last)
    .sort((a, b) => stats[b.id].last - stats[a.id].last)
    .slice(0, limit);
}
