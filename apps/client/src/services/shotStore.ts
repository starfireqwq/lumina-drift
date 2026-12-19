/**
 * Which shot of a multi-shot canvas this viewer is on (每個人各自選目前鏡頭). Kept per canvas in
 * local storage, so reopening the project comes back to the same shot.
 */
const KEY = 'atelier_current_shot_v1';
const LIMIT = 80;
let cache: Record<string, string> | null = null;
const listeners = new Set<() => void>();

function readAll(): Record<string, string> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    cache = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>
      : {};
  } catch {
    cache = {};
  }
  return cache;
}

export function loadCurrentShot(canvasId: string | null | undefined): string | null {
  if (!canvasId) return null;
  return readAll()[canvasId] ?? null;
}

export function saveCurrentShot(canvasId: string, shotId: string | null): void {
  const all = { ...readAll() };
  delete all[canvasId];
  if (shotId) all[canvasId] = shotId;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - LIMIT))) delete all[k];
  cache = all;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage full: this session still remembers */ }
  for (const fn of listeners) fn();
}

export function subscribeCurrentShot(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
