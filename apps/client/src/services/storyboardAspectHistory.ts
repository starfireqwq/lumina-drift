import { normalizeStoryboardAspectSpec, storyboardAspectKey, type StoryboardAspectSpec } from '@atelier/shared';

export const STORYBOARD_ASPECT_HISTORY_KEY = 'lumina_storyboard_aspect_history_v1';
const MAX_HISTORY = 12;
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getStorage(storage?: StorageLike | null) {
  return storage === undefined ? globalThis.localStorage : storage;
}

export function loadStoryboardAspectHistory(storage?: StorageLike | null): StoryboardAspectSpec[] {
  try {
    const raw: unknown = JSON.parse(getStorage(storage)?.getItem(STORYBOARD_ASPECT_HISTORY_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const history = new Map<string, StoryboardAspectSpec>();
    for (const item of raw) {
      const spec = normalizeStoryboardAspectSpec(item);
      if (!spec || spec.mode === 'canvas') continue;
      const key = storyboardAspectKey(spec);
      if (!history.has(key)) history.set(key, spec);
      if (history.size === MAX_HISTORY) break;
    }
    return [...history.values()];
  } catch {
    return [];
  }
}

function saveHistory(history: StoryboardAspectSpec[], storage?: StorageLike | null) {
  try {
    getStorage(storage)?.setItem(STORYBOARD_ASPECT_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Keep the updated list usable even if persistent storage is unavailable.
  }
  return history;
}

export function recordStoryboardAspectHistory(spec: StoryboardAspectSpec, storage?: StorageLike | null): StoryboardAspectSpec[] {
  const history = loadStoryboardAspectHistory(storage);
  const normalized = normalizeStoryboardAspectSpec(spec);
  if (!normalized || normalized.mode === 'canvas') return history;
  const key = storyboardAspectKey(normalized);
  return saveHistory([normalized, ...history.filter(item => storyboardAspectKey(item) !== key)].slice(0, MAX_HISTORY), storage);
}

export function removeStoryboardAspectHistory(key: string, storage?: StorageLike | null): StoryboardAspectSpec[] {
  return saveHistory(loadStoryboardAspectHistory(storage).filter(item => storyboardAspectKey(item) !== key), storage);
}

export function clearStoryboardAspectHistory(storage?: StorageLike | null): void {
  try {
    getStorage(storage)?.removeItem(STORYBOARD_ASPECT_HISTORY_KEY);
  } catch {
    // Storage may be disabled.
  }
}
