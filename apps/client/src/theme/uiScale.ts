import { useSyncExternalStore } from 'react';

/**
 * 介面縮放: the whole interface (text, buttons, panels) at 50–200 %, in place of the browser's
 * Ctrl + / −. The build turns every CSS px into rem (postcss.config.js), so the root font size
 * scales all of it at once, while the canvas and pointer coordinates stay in real pixels. Panel
 * sizes are kept in pixels and follow by the same factor (onUiRescale).
 */
export const UI_SCALE_MIN = 0.5;
export const UI_SCALE_MAX = 2;
const STORAGE_KEY = 'atelier_ui_scale';

const clampScale = (v: number) => Math.round(Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, v)) * 100) / 100;

let scale = (() => {
  try {
    if (typeof localStorage === 'undefined') return 1;
    const v = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(v) && v > 0 ? clampScale(v) : 1;
  } catch {
    return 1;
  }
})();

export const UI_FONT_SCALE_MIN = 0.85;
export const UI_FONT_SCALE_MAX = 1.5;
export const UI_FONT_SCALE_DEFAULT = 1;
export const UI_FONT_SCALE_STORAGE_KEY = 'atelier_ui_font_scale';

const clampFontScale = (value: number) => Number.isFinite(value)
  ? Math.round(Math.min(UI_FONT_SCALE_MAX, Math.max(UI_FONT_SCALE_MIN, value)) * 100) / 100
  : UI_FONT_SCALE_DEFAULT;

let fontScale = (() => {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(UI_FONT_SCALE_STORAGE_KEY);
      if (raw?.trim()) return clampFontScale(Number(raw));
    }
  } catch {
    // Storage may be blocked.
  }
  return UI_FONT_SCALE_DEFAULT;
})();
const fontListeners = new Set<() => void>();
const subscribeFontScale = (listener: () => void) => {
  fontListeners.add(listener);
  return () => fontListeners.delete(listener);
};

export const getUiFontScale = () => fontScale;
export const useUiFontScale = () => useSyncExternalStore(subscribeFontScale, getUiFontScale, getUiFontScale);
export const applyUiFontScale = () => {
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--ui-font-scale', String(fontScale));
  }
};

export const setUiFontScale = (next: number) => {
  const value = clampFontScale(next);
  if (value === fontScale) return;
  fontScale = value;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(UI_FONT_SCALE_STORAGE_KEY, String(value));
  } catch {
    // Keep the in-memory setting for this session.
  }
  applyUiFontScale();
  fontListeners.forEach((listener) => listener());
};

const listeners = new Set<() => void>();
const rescaleHooks = new Set<(factor: number) => void>();

/** Sets the root font size (call once before the first paint, then on every change) */
export const applyUiScale = () => {
  if (typeof document === 'undefined') return;
  applyUiFontScale();
  document.documentElement.style.fontSize = `${16 * scale}px`;
  document.documentElement.style.setProperty('--ui-scale', String(scale));
};

export const getUiScale = () => scale;

export const setUiScale = (next: number) => {
  const v = clampScale(next);
  if (v === scale) return;
  const factor = v / scale;
  scale = v;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, String(v));
  } catch {
    // storage blocked: the scale holds for this visit only
  }
  applyUiScale();
  rescaleHooks.forEach((hook) => hook(factor));
  listeners.forEach((l) => l());
};

/** Pixel sizes kept elsewhere (dock widths, floating windows) grow / shrink with the interface */
export const onUiRescale = (hook: (factor: number) => void) => {
  rescaleHooks.add(hook);
  return () => rescaleHooks.delete(hook);
};

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export const useUiScale = () => useSyncExternalStore(subscribe, getUiScale, getUiScale);
