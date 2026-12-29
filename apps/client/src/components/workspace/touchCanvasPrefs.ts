/**
 * v1.6.0 Phase 2.3 — personal canvas chrome preferences (local only, never synced):
 * slider bookmarks for brush size / opacity, mobile Simple Mode and the left/right-hand flip
 * of the side sliders.
 */

import { useSyncExternalStore } from 'react';
import { MAX_BRUSH_SIZE } from '@atelier/shared';

export type SliderBookmarkKind = 'size' | 'opacity';
export interface SliderBookmarks {
  size: number[];
  opacity: number[];
}

export const SLIDER_BOOKMARKS_KEY = 'atelier_slider_bookmarks_v1';
export const SIMPLE_MODE_KEY = 'atelier_touch_simple_mode_v1';
export const SLIDER_SIDE_FLIP_KEY = 'atelier_slider_side_flip_v1';
export const TOOL_STRIP_TOP_KEY = 'atelier_touch_tool_strip_top_v1';
export type ToolPopoverMode = 'click' | 'long-press' | 'off';
export const TOOL_POPOVER_MODE_KEY = 'atelier_tool_popover_mode_v1';

export function normalizeToolPopoverMode(raw: unknown): ToolPopoverMode {
  return raw === 'long-press' || raw === 'off' ? raw : 'click';
}
/** Size sliders run on a log scale (0–1), so 1–20 px stays easy to hit while the range reaches the maximum */
const LOG_MAX_SIZE = Math.log(MAX_BRUSH_SIZE);
export const sizeToSliderPos = (size: number) => Math.log(Math.max(1, Math.min(MAX_BRUSH_SIZE, size))) / LOG_MAX_SIZE;
export const sliderPosToSize = (pos: number) =>
  Math.max(1, Math.min(MAX_BRUSH_SIZE, Math.round(Math.exp(Math.max(0, Math.min(1, pos)) * LOG_MAX_SIZE))));
export const MAX_SLIDER_BOOKMARKS = 4;
export const BOOKMARK_MAX_BRUSH_SIZE = MAX_BRUSH_SIZE;

const EMPTY: SliderBookmarks = Object.freeze({ size: [], opacity: [] }) as SliderBookmarks;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function normalizeBookmarkValue(kind: SliderBookmarkKind, raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value)) return null;
  if (kind === 'size') return Math.max(1, Math.min(BOOKMARK_MAX_BRUSH_SIZE, Math.round(value)));
  return Math.max(0.01, Math.min(1, Math.round(value * 100) / 100));
}

/** Keeps insertion order (oldest first), drops duplicates and invalid values, at most four per slider. */
export function normalizeSliderBookmarks(raw: unknown): SliderBookmarks {
  const source = raw && typeof raw === 'object' ? raw as Partial<Record<SliderBookmarkKind, unknown>> : {};
  const pick = (kind: SliderBookmarkKind): number[] => {
    const list = Array.isArray(source[kind]) ? source[kind] as unknown[] : [];
    const out: number[] = [];
    for (const entry of list) {
      const value = normalizeBookmarkValue(kind, entry);
      if (value === null || out.includes(value)) continue;
      out.push(value);
    }
    return out.slice(-MAX_SLIDER_BOOKMARKS);
  };
  return { size: pick('size'), opacity: pick('opacity') };
}

const bookmarkListeners = new Set<() => void>();
let bookmarksRaw: string | null | undefined;
let bookmarks: SliderBookmarks = EMPTY;

export function getSliderBookmarks(): SliderBookmarks {
  const raw = storage()?.getItem(SLIDER_BOOKMARKS_KEY) ?? null;
  if (raw === bookmarksRaw) return bookmarks;
  bookmarksRaw = raw;
  try {
    bookmarks = raw ? normalizeSliderBookmarks(JSON.parse(raw)) : EMPTY;
  } catch {
    bookmarks = EMPTY;
  }
  return bookmarks;
}

function writeBookmarks(next: SliderBookmarks): SliderBookmarks {
  const serialized = JSON.stringify(next);
  bookmarks = next;
  bookmarksRaw = serialized;
  try {
    storage()?.setItem(SLIDER_BOOKMARKS_KEY, serialized);
  } catch {
    // Quota / private mode: the bookmarks still apply for this session.
  }
  bookmarkListeners.forEach((listener) => listener());
  return next;
}

export function isSliderBookmarked(kind: SliderBookmarkKind, value: number, list: SliderBookmarks = getSliderBookmarks()): boolean {
  const normalized = normalizeBookmarkValue(kind, value);
  return normalized !== null && list[kind].includes(normalized);
}

/**
 * Pins the value, or unpins it when it is already pinned. A fifth pin replaces the oldest one.
 * Returns whether the value is pinned afterwards.
 */
export function toggleSliderBookmark(kind: SliderBookmarkKind, value: number): boolean {
  const normalized = normalizeBookmarkValue(kind, value);
  if (normalized === null) return false;
  const current = getSliderBookmarks();
  const list = current[kind];
  if (list.includes(normalized)) {
    writeBookmarks({ ...current, [kind]: list.filter((v) => v !== normalized) });
    return false;
  }
  writeBookmarks({ ...current, [kind]: [...list, normalized].slice(-MAX_SLIDER_BOOKMARKS) });
  return true;
}

export function removeSliderBookmark(kind: SliderBookmarkKind, value: number): void {
  const normalized = normalizeBookmarkValue(kind, value);
  const current = getSliderBookmarks();
  if (normalized === null || !current[kind].includes(normalized)) return;
  writeBookmarks({ ...current, [kind]: current[kind].filter((v) => v !== normalized) });
}

/** Bookmarks sorted for display along a track (low → high). */
export function sortedBookmarks(kind: SliderBookmarkKind, list: SliderBookmarks = getSliderBookmarks()): number[] {
  return [...list[kind]].sort((a, b) => a - b);
}

export function subscribeSliderBookmarks(listener: () => void): () => void {
  bookmarkListeners.add(listener);
  return () => {
    bookmarkListeners.delete(listener);
  };
}

// ---------- Local canvas preferences ----------

function localPreference<T>(key: string, decode: (raw: string | null) => T, encode: (value: T) => string) {
  const listeners = new Set<() => void>();
  let cached: T | undefined;
  const get = (): T => {
    if (cached === undefined) {
      let raw: string | null = null;
      try { raw = storage()?.getItem(key) ?? null; } catch { /* storage unavailable */ }
      cached = decode(raw);
    }
    return cached;
  };
  const set = (value: T): T => {
    const serialized = encode(value);
    const next = decode(serialized);
    if (next === get()) return next;
    cached = next;
    try {
      storage()?.setItem(key, serialized);
    } catch {
      // ignore storage failures
    }
    listeners.forEach((listener) => listener());
    return next;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const reset = () => {
    cached = undefined;
  };
  return { get, set, subscribe, reset };
}

function booleanPreference(key: string) {
  return localPreference(key, (raw) => raw === '1', (value) => value ? '1' : '0');
}

const popoverMode = localPreference<ToolPopoverMode>(TOOL_POPOVER_MODE_KEY, normalizeToolPopoverMode, normalizeToolPopoverMode);
export const getToolPopoverMode = popoverMode.get;
export const setToolPopoverMode = popoverMode.set;
export const subscribeToolPopoverMode = popoverMode.subscribe;
export const useToolPopoverMode = () => useSyncExternalStore(subscribeToolPopoverMode, getToolPopoverMode, getToolPopoverMode);

const simpleMode = booleanPreference(SIMPLE_MODE_KEY);
const sliderSideFlip = booleanPreference(SLIDER_SIDE_FLIP_KEY);
const landscapeBars = booleanPreference('atelier_touch_landscape_bars');
const toolStripTop = booleanPreference(TOOL_STRIP_TOP_KEY);

/** A phone held sideways in the professional layout: keep the bars above and below the canvas. */
export const getLandscapeBars = landscapeBars.get;
export const setLandscapeBars = landscapeBars.set;
export const subscribeLandscapeBars = landscapeBars.subscribe;

/** Touch layouts, professional mode: the tools sit in the row above the canvas instead of floating over it. */
export const getToolStripTop = toolStripTop.get;
export const setToolStripTop = toolStripTop.set;
export const subscribeToolStripTop = toolStripTop.subscribe;
export const useToolStripTop = () => useSyncExternalStore(subscribeToolStripTop, getToolStripTop, getToolStripTop);

/** Simple Mode: the touch canvas keeps only the side sliders and a small pill (canvas > 90% visible). */
export const getSimpleMode = simpleMode.get;
export const setSimpleMode = simpleMode.set;
export const subscribeSimpleMode = simpleMode.subscribe;
export const toggleSimpleMode = () => simpleMode.set(!simpleMode.get());

/** Left/right-hand flip: the touch side sliders move to the other edge. */
export const getSliderSideFlip = sliderSideFlip.get;
export const setSliderSideFlip = sliderSideFlip.set;
export const subscribeSliderSideFlip = sliderSideFlip.subscribe;

export function resolveSliderSide(base: 'left' | 'right', flipped: boolean): 'left' | 'right' {
  if (!flipped) return base;
  return base === 'left' ? 'right' : 'left';
}

// Simple Mode is shown only on the touch canvas; App reads this to hide its own bars too.
const simpleActiveListeners = new Set<() => void>();
let simpleActive = false;
export const getSimpleModeActive = (): boolean => simpleActive;
export function publishSimpleModeActive(active: boolean): void {
  if (simpleActive === active) return;
  simpleActive = active;
  simpleActiveListeners.forEach((listener) => listener());
}
export function subscribeSimpleModeActive(listener: () => void): () => void {
  simpleActiveListeners.add(listener);
  return () => {
    simpleActiveListeners.delete(listener);
  };
}

/** Test hook: forget cached values so the next reads come from storage. */
export function resetTouchCanvasPrefsCache(): void {
  bookmarksRaw = undefined;
  bookmarks = EMPTY;
  simpleMode.reset();
  sliderSideFlip.reset();
  toolStripTop.reset();
  popoverMode.reset();
  simpleActive = false;
}
