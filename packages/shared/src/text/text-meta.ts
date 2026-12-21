import type { LayerTextMeta, TextStyleRun } from '../types/models';

export const DEFAULT_LAYER_TEXT: Readonly<Omit<LayerTextMeta, 'x' | 'y'>> = Object.freeze({
  content: '',
  vertical: false,
  fontFamily: '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif',
  fontSize: 48,
  color: '#000000',
  strokeColor: '#ffffff',
  strokeWidth: 0,
  lineHeight: 1.3,
});

export const KINSOKU_NOT_AT_LINE_START: ReadonlySet<string> = new Set(
  '、。，．・：；？！ー…‥」』）】〉》〕｝］〙〛｠›»ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.!?:;)]}',
);
export const KINSOKU_NOT_AT_LINE_END: ReadonlySet<string> = new Set('「『（【〈《〔｛［〘〚｟‹«([{');

type TextStyle = Required<Omit<TextStyleRun, 'start' | 'end'>>;
type TextStylePatch = { [K in keyof TextStyle]?: TextStyle[K] | null };
const STYLE_KEYS = ['color', 'fontSize', 'bold', 'italic', 'tracking'] as const;
const MAX_CONTENT = 20_000;
const MAX_RUNS = 500;
const HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;

export const TEXT_PATH_MAX_POINTS = 512;
const TEXT_PATH_KINDS: ReadonlySet<string> = new Set(['arc', 'circle', 'ellipse', 'polygon', 'wave', 'custom']);

function record(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(value: object, key: PropertyKey): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function number(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function offset(value: unknown, length: number): number {
  return Math.trunc(number(value, 0, 0, length));
}

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value : fallback;
}

function sameStyle(a: Partial<TextStyle>, b: Partial<TextStyle>): boolean {
  return STYLE_KEYS.every((key) => a[key] === b[key]);
}

function appendRun(runs: TextStyleRun[], start: number, end: number, style: Partial<TextStyle>): void {
  if (start >= end || !STYLE_KEYS.some((key) => style[key] !== undefined)) return;
  const last = runs.at(-1);
  if (last?.end === start && sameStyle(last, style)) last.end = end;
  else if (runs.length < MAX_RUNS) runs.push({ ...style, start, end });
}

function normalizeRuns(raw: unknown, length: number, defaultColor: string, defaultSize: number): TextStyleRun[] {
  if (!Array.isArray(raw) || length === 0) return [];
  const spans: TextStyleRun[] = [];
  for (const key of Object.keys(raw)) {
    if (!/^(?:0|[1-9]\d*)$/.test(key) || +key >= raw.length) continue;
    const candidate = own(raw, key);
    if (!record(candidate)) continue;
    const start = offset(own(candidate, 'start'), length);
    const end = offset(own(candidate, 'end'), length);
    if (start >= end) continue;
    const span: TextStyleRun = { start, end };
    const runColor = own(candidate, 'color');
    const fontSize = own(candidate, 'fontSize');
    const bold = own(candidate, 'bold');
    const italic = own(candidate, 'italic');
    if (runColor !== undefined && runColor !== null) span.color = color(runColor, defaultColor);
    if (typeof fontSize === 'number') span.fontSize = number(fontSize, defaultSize, 4, 1000);
    if (typeof bold === 'boolean') span.bold = bold;
    if (typeof italic === 'boolean') span.italic = italic;
    const tracking = own(candidate, 'tracking');
    if (typeof tracking === 'number' && Number.isFinite(tracking)) span.tracking = number(tracking, 0, -1000, 1000);
    if (STYLE_KEYS.some((key) => span[key] !== undefined)) spans.push(span);
  }

  // Later starts win per property. Equal starts keep the input order.
  spans.sort((a, b) => a.start - b.start);
  const boundaries = [...new Set(spans.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  const active: Record<keyof TextStyle, TextStyleRun[]> = { color: [], fontSize: [], bold: [], italic: [], tracking: [] };
  const result: TextStyleRun[] = [];
  let next = 0;
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const start = boundaries[i];
    while (next < spans.length && spans[next].start === start) {
      const span = spans[next++];
      for (const key of STYLE_KEYS) if (span[key] !== undefined) active[key].push(span);
    }
    const style: Partial<TextStyle> = {};
    const readActive = <K extends keyof TextStyle>(key: K) => {
      const stack = active[key];
      while (stack.length && stack[stack.length - 1].end <= start) stack.pop();
      const value = stack.at(-1)?.[key];
      if (value !== undefined) style[key] = value;
    };
    for (const key of STYLE_KEYS) readActive(key);
    appendRun(result, start, boundaries[i + 1], style);
  }
  return result;
}

export function normalizeTextMeta(raw: unknown): LayerTextMeta | null {
  if (!record(raw)) return null;
  const content = own(raw, 'content');
  const fontFamily = own(raw, 'fontFamily');
  const meta: LayerTextMeta = {
    content: typeof content === 'string' ? content.slice(0, MAX_CONTENT) : DEFAULT_LAYER_TEXT.content,
    x: number(own(raw, 'x'), 0),
    y: number(own(raw, 'y'), 0),
    vertical: own(raw, 'vertical') === true,
    fontFamily: typeof fontFamily === 'string' && fontFamily.trim() ? fontFamily : DEFAULT_LAYER_TEXT.fontFamily,
    fontSize: number(own(raw, 'fontSize'), DEFAULT_LAYER_TEXT.fontSize, 4, 1000),
    color: color(own(raw, 'color'), DEFAULT_LAYER_TEXT.color),
    strokeColor: color(own(raw, 'strokeColor'), DEFAULT_LAYER_TEXT.strokeColor),
    strokeWidth: number(own(raw, 'strokeWidth'), DEFAULT_LAYER_TEXT.strokeWidth, 0, 100),
    lineHeight: number(own(raw, 'lineHeight'), DEFAULT_LAYER_TEXT.lineHeight, 0.5, 5),
  };
  for (const key of ['bold', 'italic', 'kinsoku'] as const) {
    const value = own(raw, key);
    if (typeof value === 'boolean') meta[key] = value;
  }
  const letterSpacing = own(raw, 'letterSpacing');
  if (typeof letterSpacing === 'number') meta.letterSpacing = number(letterSpacing, 0, -200, 1000);
  const align = own(raw, 'align');
  if (align === 'start' || align === 'center' || align === 'end' || align === 'justify' || align === 'distribute') meta.align = align;
  for (const key of ['scaleX', 'scaleY'] as const) {
    const value = own(raw, key);
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value - 1) > 1e-4) meta[key] = number(value, 1, 0.1, 10);
  }
  const paintOrder = own(raw, 'paintOrder');
  if (paintOrder === 'stroke-behind' || paintOrder === 'stroke-front') meta.paintOrder = paintOrder;
  const box = own(raw, 'box');
  if (box === null) meta.box = null;
  else if (record(box)) {
    meta.box = { width: number(own(box, 'width'), 1, 1, 20_000), height: number(own(box, 'height'), 1, 1, 20_000) };
  }
  const shadow = own(raw, 'shadow');
  if (shadow === null) meta.shadow = null;
  else if (record(shadow)) {
    meta.shadow = {
      color: color(own(shadow, 'color'), DEFAULT_LAYER_TEXT.color),
      offsetX: number(own(shadow, 'offsetX'), 0, -1000, 1000),
      offsetY: number(own(shadow, 'offsetY'), 0, -1000, 1000),
      blur: number(own(shadow, 'blur'), 0, 0, 200),
      opacity: number(own(shadow, 'opacity'), 1, 0, 1),
    };
  }
  normalizeTextExtras(raw, meta);
  const runs = normalizeRuns(own(raw, 'runs'), meta.content.length, meta.color, meta.fontSize);
  if (runs.length) meta.runs = runs;
  return meta;
}

const WARP_STYLES = new Set(['none', 'arc', 'wave', 'flag']);

/** 雙重描邊 / 旋轉 / 底線・刪除線 / 底框 / 漸層 / 變形: optional, absent keys stay absent (old text renders as before) */
function normalizeTextExtras(raw: object, meta: LayerTextMeta): void {
  const outerWidth = own(raw, 'outerStrokeWidth');
  if (typeof outerWidth === 'number') meta.outerStrokeWidth = number(outerWidth, 0, 0, 100);
  const outerColor = own(raw, 'outerStrokeColor');
  if (outerColor !== undefined) meta.outerStrokeColor = color(outerColor, '#000000');
  const rotation = own(raw, 'rotationDeg');
  if (typeof rotation === 'number' && Number.isFinite(rotation)) {
    let deg = rotation % 360;
    if (deg > 180) deg -= 360;
    if (deg <= -180) deg += 360;
    meta.rotationDeg = Math.round(deg * 100) / 100;
  }
  for (const key of ['underline', 'strikethrough'] as const) {
    const value = own(raw, key);
    if (typeof value === 'boolean') meta[key] = value;
  }
  const background = own(raw, 'background');
  if (background === null) meta.background = null;
  else if (record(background)) {
    meta.background = {
      color: color(own(background, 'color'), '#ffffff'),
      opacity: number(own(background, 'opacity'), 1, 0, 1),
      padding: number(own(background, 'padding'), 8, 0, 500),
      radius: number(own(background, 'radius'), 0, 0, 500),
    };
  }
  const gradient = own(raw, 'gradientFill');
  if (gradient === null) meta.gradientFill = null;
  else if (record(gradient)) {
    meta.gradientFill = {
      from: color(own(gradient, 'from'), meta.color),
      to: color(own(gradient, 'to'), '#ffffff'),
      angle: number(own(gradient, 'angle'), 90, -360, 360),
    };
  }
  const warp = own(raw, 'warp');
  if (warp === null) meta.warp = null;
  else if (record(warp)) {
    const style = own(warp, 'style');
    meta.warp = {
      style: typeof style === 'string' && WARP_STYLES.has(style) ? style as NonNullable<LayerTextMeta['warp']>['style'] : 'none',
      amount: number(own(warp, 'amount'), 0, -100, 100),
    };
  }
  const path = own(raw, 'path');
  if (path === null) meta.path = null;
  else if (record(path)) {
    const kind = own(path, 'kind');
    const rawPoints = own(path, 'points');
    const points = Array.isArray(rawPoints)
      ? rawPoints.slice(0, TEXT_PATH_MAX_POINTS * 2).map((v) => number(v, 0, -1e6, 1e6))
      : undefined;
    meta.path = {
      kind: typeof kind === 'string' && TEXT_PATH_KINDS.has(kind) ? kind as NonNullable<LayerTextMeta['path']>['kind'] : 'arc',
      bend: number(own(path, 'bend'), 50, -100, 100),
      offset: number(own(path, 'offset'), 0, -1e5, 1e5),
      shift: number(own(path, 'shift'), 0, -1e4, 1e4),
      ...(points && points.length >= 4 ? { points: points.length % 2 ? points.slice(0, -1) : points } : {}),
    };
    const radius = number(own(path, 'radius'), 0, 0, 1e5);
    if (radius > 0) meta.path.radius = radius;
    if (own(path, 'aspect') !== undefined) meta.path.aspect = number(own(path, 'aspect'), 0.6, 0.2, 5);
    if (own(path, 'sides') !== undefined) meta.path.sides = Math.round(number(own(path, 'sides'), 6, 3, 12));
    if (meta.path.kind === 'custom' && !meta.path.points) meta.path = null;
  }
  const shapeBox = own(raw, 'shapeBox');
  if (shapeBox === null) meta.shapeBox = null;
  else if (record(shapeBox)) {
    const rawShape = own(shapeBox, 'shape');
    const shape =
      rawShape === 'rect' || rawShape === 'ellipse' || rawShape === 'speech' || rawShape === 'thought' || rawShape === 'spiky'
        ? rawShape
        : 'speech';
    meta.shapeBox = {
      shape,
      padding: number(own(shapeBox, 'padding'), 20, 0, 200),
      showOutline: typeof own(shapeBox, 'showOutline') === 'boolean' ? Boolean(own(shapeBox, 'showOutline')) : true,
      fillColor: color(own(shapeBox, 'fillColor'), '#ffffff'),
      fillOpacity: number(own(shapeBox, 'fillOpacity'), 0.94, 0, 1),
      strokeColor: color(own(shapeBox, 'strokeColor'), '#111827'),
      strokeWidth: number(own(shapeBox, 'strokeWidth'), 2.5, 0, 40),
    };
  }
}

export function resolveTextStyleAt(meta: LayerTextMeta, index: number): TextStyle {
  const style: TextStyle = { color: meta.color, fontSize: meta.fontSize, bold: meta.bold ?? false, italic: meta.italic ?? false, tracking: 0 };
  const latest = { color: -Infinity, fontSize: -Infinity, bold: -Infinity, italic: -Infinity, tracking: -Infinity };
  for (const run of meta.runs ?? []) {
    if (index < run.start || index >= run.end) continue;
    for (const key of STYLE_KEYS) {
      const value = run[key];
      if (value === undefined || run.start < latest[key]) continue;
      latest[key] = run.start;
      Object.assign(style, { [key]: value });
    }
  }
  return style;
}

export function applyTextStyleToRange(meta: LayerTextMeta, start: number, end: number, patch: TextStylePatch): LayerTextMeta {
  const next = normalizeTextMeta(meta)!;
  const a = offset(Math.min(start, end), next.content.length);
  const b = offset(Math.max(start, end), next.content.length);
  const changed = STYLE_KEYS.filter((key) => own(patch, key) !== undefined);
  if (!changed.length) return next;
  const apply = (style: object, whole: boolean) => {
    for (const key of changed) {
      const value = own(patch, key);
      if (whole || value !== null) Object.assign(style, { [key]: value });
      else Reflect.deleteProperty(style, key);
    }
  };
  if (start === end) {
    apply(next, true);
    for (const run of next.runs ?? []) for (const key of changed) delete run[key];
  } else if (a < b) {
    const runs = next.runs ?? [];
    const boundaries = [...new Set([a, b, ...runs.flatMap((run) => [run.start, run.end])])].sort((x, y) => x - y);
    next.runs = [];
    let ri = 0;
    for (let i = 0; i + 1 < boundaries.length; i++) {
      const start = boundaries[i];
      const end = boundaries[i + 1];
      while (ri < runs.length && runs[ri].end <= start) ri++;
      const run = runs[ri];
      const span = run && run.start <= start ? { ...run, start, end } : { start, end };
      if (start >= a && start < b) apply(span, false);
      next.runs.push(span);
    }
  }
  return normalizeTextMeta(next)!;
}

export function remapTextRuns(runs: readonly TextStyleRun[] = [], oldContent: string, newContent: string): TextStyleRun[] {
  const oldLength = Math.min(oldContent.length, MAX_CONTENT);
  const newLength = Math.min(newContent.length, MAX_CONTENT);
  const current = normalizeRuns(runs, oldLength, DEFAULT_LAYER_TEXT.color, DEFAULT_LAYER_TEXT.fontSize);
  let start = 0;
  while (start < Math.min(oldLength, newLength) && oldContent[start] === newContent[start]) start++;
  let oldEnd = oldLength;
  let newEnd = newLength;
  while (oldEnd > start && newEnd > start && oldContent[oldEnd - 1] === newContent[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const result: TextStyleRun[] = [];
  for (const run of current) appendRun(result, run.start, Math.min(run.end, start), run);
  const inheritedAt = start > 0 ? start - 1 : oldEnd;
  const inherited = current.find((run) => run.start <= inheritedAt && inheritedAt < run.end);
  if (inherited) appendRun(result, start, newEnd, inherited);
  const delta = newEnd - oldEnd;
  for (const run of current) appendRun(result, Math.max(run.start, oldEnd) + delta, run.end + delta, run);
  return result;
}
