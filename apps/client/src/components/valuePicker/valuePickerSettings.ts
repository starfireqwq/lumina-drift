/**
 * 固定灰度取色板 settings and 臨時色板 (per viewer, localStorage). Also the eyedropper's sample
 * radius, which the panel shows and the eyedropper tool reads.
 */
import { useSyncExternalStore } from 'react';
import { GRAY_MODELS, HARMONY_KINDS, type GrayModel, type HarmonyKind } from '../../engine/color/constantGray';

export const SLIDER_SETS = ['rgb', 'hsl', 'oklch'] as const;
/**
 * Where the eyedropper reads: every visible layer as shown (reference layers too), only the layers
 * marked as reference (light bulb, as the paint bucket uses them), or the active layer alone
 */
export const SAMPLE_SOURCES = ['canvas', 'reference', 'layer'] as const;
export type SampleSource = (typeof SAMPLE_SOURCES)[number];
export type SliderSet = (typeof SLIDER_SETS)[number];
export const EYEDROPPER_RADIUS_MAX = 50;
export const TEMP_PALETTE_MAX = 24;

export interface ValuePickerSettings {
  grayModel: GrayModel;
  /** Draw the slice in grey (checks that every colour on it reads the same) */
  grayPreview: boolean;
  harmony: HarmonyKind;
  sliderSet: SliderSet;
  /** 範圍取色: canvas pixels around the point (0 = one pixel) */
  sampleRadius: number;
  /** Weight the centre more (Gaussian) instead of a flat average */
  sampleGaussian: boolean;
  /** 取樣範圍: the visible canvas, the marked reference layers, or only the active layer's own pixels */
  sampleSource: SampleSource;
  /** Canvas picks draw every layer and folder as Normal (色彩增值 etc. do not tint the pick) */
  sampleIgnoreBlend: boolean;
  /** Canvas picks draw every layer and folder at 100% opacity */
  sampleIgnoreOpacity: boolean;
  /** 臨時色板: #RRGGBB, newest first */
  tempColors: string[];
}

export const DEFAULT_VALUE_PICKER_SETTINGS: ValuePickerSettings = {
  grayModel: 'luminance',
  grayPreview: false,
  harmony: 'complementary',
  sliderSet: 'rgb',
  sampleRadius: 0,
  sampleGaussian: true,
  sampleSource: 'canvas',
  sampleIgnoreBlend: false,
  sampleIgnoreOpacity: false,
  tempColors: [],
};

const HEX = /^#[0-9A-F]{6}$/;

export function normalizeValuePickerSettings(raw?: Partial<ValuePickerSettings> | null): ValuePickerSettings {
  const d = DEFAULT_VALUE_PICKER_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d, tempColors: [] };
  const radius = typeof raw.sampleRadius === 'number' && Number.isFinite(raw.sampleRadius)
    ? Math.max(0, Math.min(EYEDROPPER_RADIUS_MAX, Math.round(raw.sampleRadius))) : d.sampleRadius;
  const colors = Array.isArray(raw.tempColors)
    ? [...new Set(raw.tempColors.filter((c): c is string => typeof c === 'string').map((c) => c.toUpperCase()).filter((c) => HEX.test(c)))].slice(0, TEMP_PALETTE_MAX)
    : [];
  return {
    grayModel: GRAY_MODELS.includes(raw.grayModel as GrayModel) ? raw.grayModel as GrayModel : d.grayModel,
    grayPreview: raw.grayPreview === true,
    harmony: (HARMONY_KINDS as readonly string[]).includes(raw.harmony as string) ? raw.harmony as HarmonyKind : d.harmony,
    sliderSet: (SLIDER_SETS as readonly string[]).includes(raw.sliderSet as string) ? raw.sliderSet as SliderSet : d.sliderSet,
    sampleRadius: radius,
    sampleGaussian: raw.sampleGaussian !== false,
    sampleSource: (SAMPLE_SOURCES as readonly string[]).includes(raw.sampleSource as string) ? raw.sampleSource as SampleSource : d.sampleSource,
    sampleIgnoreBlend: raw.sampleIgnoreBlend === true,
    sampleIgnoreOpacity: raw.sampleIgnoreOpacity === true,
    tempColors: colors,
  };
}

/** Put a colour first in the temporary palette (moves it if already there, drops the oldest past the cap) */
export function withTempColor(colors: readonly string[], hex: string): string[] {
  const c = hex.toUpperCase();
  if (!HEX.test(c)) return [...colors];
  return [c, ...colors.filter((x) => x !== c)].slice(0, TEMP_PALETTE_MAX);
}

export const VALUE_PICKER_STORE_KEY = 'atelier_value_picker_v1';
const listeners = new Set<() => void>();
let cached: ValuePickerSettings | null = null;

export function getValuePickerSettings(): ValuePickerSettings {
  if (!cached) {
    try {
      cached = normalizeValuePickerSettings(JSON.parse(globalThis.localStorage?.getItem(VALUE_PICKER_STORE_KEY) || 'null'));
    } catch {
      cached = normalizeValuePickerSettings(null);
    }
  }
  return cached;
}

export function updateValuePickerSettings(next: Partial<ValuePickerSettings>): ValuePickerSettings {
  const value = normalizeValuePickerSettings({ ...getValuePickerSettings(), ...next });
  cached = value;
  try {
    globalThis.localStorage?.setItem(VALUE_PICKER_STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: kept for this session
  }
  for (const listener of [...listeners]) listener();
  return value;
}

export function subscribeValuePickerSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useValuePickerSettings(): ValuePickerSettings {
  return useSyncExternalStore(subscribeValuePickerSettings, getValuePickerSettings, () => DEFAULT_VALUE_PICKER_SETTINGS);
}

/* ───────────────────────── 範圍取色 ───────────────────────── */

/**
 * Average a premultiplied RGBA block (w × h, centre at cx, cy inside it) within a circle of `radius`.
 * Gaussian weighting uses σ = radius / 2. Returns straight #RRGGBB, or null when it is all transparent.
 */
export function averageSampleBlock(
  px: ArrayLike<number>, w: number, h: number, cx: number, cy: number, radius: number, gaussian: boolean,
): string | null {
  if (px.length < w * h * 4) return null;
  const r = Math.max(0, radius);
  const sigma2 = Math.max(0.25, (r / 2) ** 2);
  let sr = 0, sg = 0, sb = 0, sa = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d2 = (x - cx) ** 2 + (y - cy) ** 2;
      if (d2 > r * r + 0.5) continue;
      const k = gaussian && r > 0 ? Math.exp(-d2 / (2 * sigma2)) : 1;
      const i = (y * w + x) * 4;
      sr += px[i] * k; sg += px[i + 1] * k; sb += px[i + 2] * k; sa += px[i + 3] * k;
    }
  }
  if (sa <= 1e-6) return null;
  return '#' + [sr, sg, sb].map((c) => Math.min(255, Math.round((c * 255) / sa)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** The block to read around a canvas point, clipped to the canvas */
export function sampleRect(x: number, y: number, radius: number, canvasW: number, canvasH: number) {
  const r = Math.max(0, Math.round(radius));
  const ix = Math.max(0, Math.min(canvasW - 1, Math.round(x)));
  const iy = Math.max(0, Math.min(canvasH - 1, Math.round(y)));
  const x0 = Math.max(0, ix - r);
  const y0 = Math.max(0, iy - r);
  const x1 = Math.min(canvasW - 1, ix + r);
  const y1 = Math.min(canvasH - 1, iy + r);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: ix - x0, cy: iy - y0 };
}
