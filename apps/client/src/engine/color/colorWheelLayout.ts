/**
 * 詳細色環設定: where the hue ring starts. `hueOffset` turns the ring clockwise on screen, so with 0
 * red sits on the right (the old layout) and with 270 it sits on top. Hue values never change: only
 * the angle each hue is drawn at, and the angle a pointer on the ring is read back from.
 * A per-viewer setting (localStorage): it never touches the canvas or the room.
 */
import { useSyncExternalStore } from 'react';

export interface ColorWheelLayout {
  /** Degrees 0–359, clockwise on screen from the right */
  hueOffset: number;
  /** Fun mode: the wheels are drawn in greys (display only; picked colours keep their hue) */
  grayscale: boolean;
}

export const DEFAULT_COLOR_WHEEL_LAYOUT: ColorWheelLayout = { hueOffset: 0, grayscale: false };

/** Where red sits for each quick preset (screen angle, clockwise from the right) */
export const COLOR_WHEEL_OFFSET_PRESETS = [
  { id: 'right', offset: 0 },
  { id: 'top', offset: 270 },
  { id: 'topLeft', offset: 210 },
  { id: 'left', offset: 180 },
] as const;

const wrap = (deg: number) => ((deg % 360) + 360) % 360;

export function normalizeColorWheelLayout(raw?: Partial<ColorWheelLayout> | null): ColorWheelLayout {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_COLOR_WHEEL_LAYOUT };
  const offset = typeof raw.hueOffset === 'number' && Number.isFinite(raw.hueOffset) ? wrap(Math.round(raw.hueOffset)) : 0;
  return { hueOffset: offset, grayscale: raw.grayscale === true };
}

/** Hue (degrees) → screen angle (degrees, clockwise from the right) */
export function hueToScreenAngle(hue: number, offset: number): number {
  return wrap(hue + offset);
}

/** Screen angle (degrees, clockwise from the right) → hue (degrees) */
export function screenAngleToHue(angle: number, offset: number): number {
  return wrap(angle - offset);
}

export const COLOR_WHEEL_LAYOUT_STORE_KEY = 'atelier_color_wheel_layout_v1';
const listeners = new Set<() => void>();
let cached: ColorWheelLayout | null = null;

export function loadColorWheelLayout(): ColorWheelLayout {
  try {
    return normalizeColorWheelLayout(JSON.parse(globalThis.localStorage?.getItem(COLOR_WHEEL_LAYOUT_STORE_KEY) || 'null'));
  } catch {
    return { ...DEFAULT_COLOR_WHEEL_LAYOUT };
  }
}

export function getColorWheelLayout(): ColorWheelLayout {
  cached ??= loadColorWheelLayout();
  return cached;
}

export function saveColorWheelLayout(next: Partial<ColorWheelLayout>): ColorWheelLayout {
  const value = normalizeColorWheelLayout({ ...getColorWheelLayout(), ...next });
  cached = value;
  try {
    globalThis.localStorage?.setItem(COLOR_WHEEL_LAYOUT_STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: kept for this session
  }
  for (const listener of [...listeners]) listener();
  return value;
}

export function subscribeColorWheelLayout(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useColorWheelLayout(): ColorWheelLayout {
  return useSyncExternalStore(subscribeColorWheelLayout, getColorWheelLayout, () => DEFAULT_COLOR_WHEEL_LAYOUT);
}
