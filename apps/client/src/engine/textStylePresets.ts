import type { LayerTextMeta } from '@atelier/shared';

/**
 * 文字樣式預設: one click sets font, size, line spacing, alignment and colours (dialogue,
 * narration, title, sound effect, plus the viewer's own saved styles). Applying a style replaces
 * the per-character overrides so the whole block takes it.
 */

export const TEXT_STYLE_KEYS = [
  'fontFamily', 'fontSize', 'lineHeight', 'align', 'bold', 'italic', 'color', 'strokeColor', 'strokeWidth', 'letterSpacing', 'vertical',
] as const;
export type TextStyleKey = typeof TEXT_STYLE_KEYS[number];
export type TextStyleValues = Partial<Pick<LayerTextMeta, TextStyleKey>>;

export type BuiltInTextStyleId = 'dialogue' | 'narration' | 'title' | 'sfx';
export interface TextStylePreset {
  id: string;
  /** Built-ins show a translated name; saved styles their own */
  builtIn?: BuiltInTextStyleId;
  name: string;
  style: TextStyleValues;
}

export const TEXT_STYLE_PRESETS_STORAGE_KEY = 'atelier_text_style_presets_v1';
export const TEXT_STYLE_MAX_SAVED = 40;

const COMIC = '"GenJyuuGothic", "M PLUS Rounded 1c", "PingFang TC", "Microsoft JhengHei", "Comic Sans MS", sans-serif';
const SERIF = '"Noto Serif TC", "Songti TC", "PMingLiU", "MingLiU", serif';
const DISPLAY = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei UI", "Hiragino Kaku Gothic Std", "Impact", "Arial Black", sans-serif';

export const BUILT_IN_TEXT_STYLES: TextStylePreset[] = [
  { id: 'builtin-dialogue', builtIn: 'dialogue', name: 'dialogue', style: { fontFamily: COMIC, fontSize: 28, lineHeight: 1.35, align: 'center', bold: false, italic: false, color: '#111111', strokeWidth: 0, letterSpacing: 0 } },
  { id: 'builtin-narration', builtIn: 'narration', name: 'narration', style: { fontFamily: SERIF, fontSize: 24, lineHeight: 1.6, align: 'start', bold: false, italic: false, color: '#222222', strokeWidth: 0, letterSpacing: 50 } },
  { id: 'builtin-title', builtIn: 'title', name: 'title', style: { fontFamily: DISPLAY, fontSize: 72, lineHeight: 1.1, align: 'center', bold: true, italic: false, color: '#FFFFFF', strokeColor: '#111111', strokeWidth: 6, letterSpacing: 0 } },
  { id: 'builtin-sfx', builtIn: 'sfx', name: 'sfx', style: { fontFamily: DISPLAY, fontSize: 64, lineHeight: 1, align: 'center', bold: true, italic: true, color: '#111111', strokeColor: '#FFFFFF', strokeWidth: 5, letterSpacing: -50 } },
];

/** The style fields of a text block, ready to save */
export function captureTextStyle(meta: LayerTextMeta): TextStyleValues {
  const style: TextStyleValues = {};
  for (const key of TEXT_STYLE_KEYS) {
    const value = meta[key];
    if (value !== undefined) (style as Record<string, unknown>)[key] = value;
  }
  return style;
}

/** The patch that puts a style on a block: its own values, and no per-character overrides */
export function textStylePatch(preset: TextStylePreset): Partial<LayerTextMeta> {
  return { ...preset.style, runs: undefined };
}

export function normalizeTextStylePreset(raw: unknown, index = 0): TextStylePreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const styleRaw = r.style && typeof r.style === 'object' ? r.style as Record<string, unknown> : null;
  if (!styleRaw) return null;
  const style: TextStyleValues = {};
  const num = (key: 'fontSize' | 'lineHeight' | 'strokeWidth' | 'letterSpacing', min: number, max: number) => {
    const v = styleRaw[key];
    if (typeof v === 'number' && Number.isFinite(v)) style[key] = Math.min(max, Math.max(min, v));
  };
  num('fontSize', 4, 1000);
  num('lineHeight', 0.5, 5);
  num('strokeWidth', 0, 100);
  num('letterSpacing', -200, 1000);
  if (typeof styleRaw.fontFamily === 'string' && styleRaw.fontFamily.trim()) style.fontFamily = styleRaw.fontFamily;
  if (styleRaw.align === 'start' || styleRaw.align === 'center' || styleRaw.align === 'end') style.align = styleRaw.align;
  for (const key of ['bold', 'italic', 'vertical'] as const) if (typeof styleRaw[key] === 'boolean') style[key] = styleRaw[key] as boolean;
  for (const key of ['color', 'strokeColor'] as const) {
    const v = styleRaw[key];
    if (typeof v === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(v)) style[key] = v;
  }
  if (Object.keys(style).length === 0) return null;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 24) : '';
  return { id: typeof r.id === 'string' && r.id ? r.id : `style-${index}`, name: name || `${index + 1}`, style };
}

export function normalizeSavedTextStyles(raw: unknown): TextStylePreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TextStylePreset[] = [];
  for (const [i, item] of raw.entries()) {
    if (out.length >= TEXT_STYLE_MAX_SAVED) break;
    const preset = normalizeTextStylePreset(item, i);
    if (!preset || seen.has(preset.id)) continue;
    seen.add(preset.id);
    out.push(preset);
  }
  return out;
}

let saved: TextStylePreset[] | null = null;
const listeners = new Set<() => void>();

export function getSavedTextStyles(): TextStylePreset[] {
  if (!saved) {
    try {
      saved = normalizeSavedTextStyles(JSON.parse(localStorage.getItem(TEXT_STYLE_PRESETS_STORAGE_KEY) || '[]'));
    } catch {
      saved = [];
    }
  }
  return saved;
}

function setSaved(next: TextStylePreset[]) {
  saved = next;
  try {
    localStorage.setItem(TEXT_STYLE_PRESETS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // kept for this session
  }
  listeners.forEach((fn) => fn());
}

export function subscribeSavedTextStyles(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function saveTextStyle(name: string, meta: LayerTextMeta): TextStylePreset | null {
  const list = getSavedTextStyles();
  if (list.length >= TEXT_STYLE_MAX_SAVED) return null;
  const preset = normalizeTextStylePreset({ id: `style-${Date.now().toString(36)}-${list.length}`, name, style: captureTextStyle(meta) }, list.length);
  if (!preset) return null;
  setSaved([...list, preset]);
  return preset;
}

export function deleteTextStyle(id: string) {
  setSaved(getSavedTextStyles().filter((p) => p.id !== id));
}
