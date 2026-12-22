import {
  buildTextShapeOutlinePoints, DEFAULT_LAYER_TEXT, KINSOKU_NOT_AT_LINE_END,
  KINSOKU_NOT_AT_LINE_START, normalizeTextMeta, resolveTextStyleAt, shapeSafeChordAt, shapeTextPadding,
  type LayerTextMeta, type TextShapeBoxMeta, type TextWarpMeta, type TextWarpStyle,
} from '@atelier/shared';
import { textPathMapper, type PathPlacement } from './textPath';

type TextFontPreset = {
  id: string;
  label: string;
  category?: 'sans' | 'rounded' | 'serif' | 'kai' | 'handwriting' | 'display' | 'comic' | 'mono';
  sample?: string;
};

const fontPresets = {
  system: { id: DEFAULT_LAYER_TEXT.fontFamily, label: '系統黑體', category: 'sans' },
  traditionalSans: { id: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Heiti TC", sans-serif', label: '繁中黑體', category: 'sans' },
  rounded: { id: '"HunInn", "jf-openhuninn-2.0", "Kosugi Maru", "Hiragino Maru Gothic ProN", "YouYuan", "Arial Rounded MT Bold", sans-serif', label: '圓體', category: 'rounded' },
  traditionalSerif: { id: '"Noto Serif TC", "Songti TC", "PMingLiU", "MingLiU", serif', label: '繁中明體', category: 'serif' },
  kai: { id: '"DFKai-SB", "BiauKai", "Kaiti TC", "STKaiti", cursive, serif', label: '楷體', category: 'kai' },
  display: { id: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei UI", "Hiragino Kaku Gothic Std", "Impact", "Arial Black", sans-serif', label: '標題粗黑', category: 'display' },
  comic: { id: '"GenJyuuGothic", "M PLUS Rounded 1c", "PingFang TC", "Microsoft JhengHei", "Comic Sans MS", sans-serif', label: '漫畫字型', category: 'comic' },
  handwriting: { id: '"Segoe Print", "Bradley Hand", "Comic Sans MS", "Comic Neue", "Klee One", cursive', label: '手寫字型', category: 'handwriting' },
  japaneseSans: { id: '"Noto Sans JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif', label: '日系黑體', category: 'sans', sample: '漫画の文字 Aa' },
  japaneseSerif: { id: '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", "MS PMincho", serif', label: '日系明體', category: 'serif', sample: '漫画の文字 Aa' },
  simplifiedSans: { id: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", "SimHei", sans-serif', label: '簡體黑體', category: 'sans', sample: '漫画新篇章 Aa' },
  simplifiedSerif: { id: '"Noto Serif SC", "Songti SC", "SimSun", "STSong", serif', label: '簡體宋體', category: 'serif', sample: '漫画新篇章 Aa' },
  englishSerif: { id: '"Georgia", "Times New Roman", "Palatino Linotype", serif', label: '英文襯線', category: 'serif', sample: 'The next chapter' },
  mono: { id: '"JetBrains Mono", "Cascadia Mono", "SF Mono", "Consolas", "Noto Sans Mono CJK TC", monospace', label: '等寬字型', category: 'mono', sample: 'Aa 0123456789' },
} satisfies Record<string, TextFontPreset>;

export type TextFontPresetKey = keyof typeof fontPresets;
export const TEXT_FONTS: TextFontPreset[] = Object.values(fontPresets);
const presetKeysByFamily = new Map(Object.entries(fontPresets).map(([key, { id }]) => [id, key as TextFontPresetKey]));

export function getTextFontPresetKey(fontFamily: string): TextFontPresetKey | undefined {
  return presetKeysByFamily.get(fontFamily);
}

export function getFontLabel(fontFamily: string): string {
  const key = getTextFontPresetKey(fontFamily);
  if (key) return fontPresets[key].label;
  const family = fontFamily.trim();
  const quoted = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/.exec(family);
  return quoted
    ? (quoted[1] ?? quoted[2]).replace(/\\(.)/g, '$1')
    : family.split(',', 1)[0].trim();
}
export const DEFAULT_TEXT: Omit<LayerTextMeta, 'x' | 'y'> = { ...DEFAULT_LAYER_TEXT };

const VERTICAL_FORMS: Record<string, string> = {
  '「': '﹁', '」': '﹂', '『': '﹃', '』': '﹄', '（': '︵', '）': '︶', '(': '︵', ')': '︶',
  '【': '︻', '】': '︼', '《': '︽', '》': '︾', '〈': '︿', '〉': '﹀', '［': '﹇', '］': '﹈',
  '｛': '︷', '｝': '︸', '〔': '︹', '〕': '︺', '…': '︙', '‥': '︰',
  '，': '︐', '、': '︑', '。': '︒', '．': '︒', '：': '︓', '；': '︔', '！': '︕', '？': '︖',
};
const ROTATED = new Set('〘〙〚〛｟｠‹›«»ー～〜~‐‑‒–—―－');
const SMALL_KANA = new Set('ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ');
const PRINTABLE_ASCII = /^[!-~]$/;
const WORD_CHAR = /^[a-z0-9]$/i;
const SPACE = /^[\t ]$/;

export interface TextFontSpec { size: number; family: string; bold: boolean; italic: boolean }
export interface TextMeasurer {
  measure(text: string, font: TextFontSpec): number;
  /** Glyph scale along the reading direction (set by the layout for 長體 / 平體) */
  flowScale?: number;
}
export interface PositionedGlyph {
  index: number; length: number; text: string; x: number; y: number; w: number; h: number;
  font: TextFontSpec; color: string; mode: 'upright' | 'sideways' | 'tcy' | 'rotated'; scaleX?: number; line: number;
  /** Horizontal and vertical glyph scale when not 100 % */
  stretch?: [number, number];
}
type Rect = { x: number; y: number; w: number; h: number };
type TextLine = Rect & { start: number; end: number };
export interface TextLayout {
  width: number;
  height: number;
  glyphs: PositionedGlyph[];
  lines: TextLine[];
  /** Text in a frame was drawn this much smaller to stay inside it */
  fitScale?: number;
  /** Text in a frame that sticks out even at the smallest size */
  overflows?: boolean;
}
export interface RenderedText { canvas: HTMLCanvasElement; x: number; y: number }
export type VerticalRun = { kind: 'glyph'; text: string } | { kind: 'sideways'; text: string } | { kind: 'tcy'; text: string };

function fontString({ size, family, bold, italic }: TextFontSpec): string {
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${family}`;
}

export function createCanvasMeasurer(): TextMeasurer {
  const contexts = new Map<string, CanvasRenderingContext2D>();
  return {
    measure(text, font) {
      const css = fontString(font);
      let ctx = contexts.get(css);
      if (!ctx) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        ctx = canvas.getContext('2d')!;
        ctx.font = css;
        contexts.set(css, ctx);
      }
      return ctx.measureText(text).width;
    },
  };
}

type Mode = PositionedGlyph['mode'];
type VerticalSpan = { start: number; end: number; mode: Mode; text: string };

function isSidewaysAscii(char: string): boolean {
  return PRINTABLE_ASCII.test(char) && !VERTICAL_FORMS[char] && !ROTATED.has(char);
}

function* verticalSpans(chars: string[]): Generator<VerticalSpan> {
  for (let start = 0; start < chars.length;) {
    const char = chars[start];
    let end = start + 1;
    if (isSidewaysAscii(char)) {
      while (end < chars.length && (isSidewaysAscii(chars[end]) || (chars[end] === ' ' && PRINTABLE_ASCII.test(chars[end + 1] ?? '')))) end++;
      const text = chars.slice(start, end).join('');
      yield { start, end, text, mode: /^\d{1,2}$/.test(text) ? 'tcy' : 'sideways' };
    } else {
      yield { start, end, text: VERTICAL_FORMS[char] ?? char, mode: ROTATED.has(char) ? 'rotated' : 'upright' };
    }
    start = end;
  }
}

export function verticalRuns(line: string): VerticalRun[] {
  return [...verticalSpans(Array.from(line))].map(({ mode, text }) => ({
    kind: mode === 'sideways' || mode === 'tcy' ? mode : 'glyph', text,
  }));
}

type GlyphStyle = { font: TextFontSpec; color: string; /** em after the character */ tracking?: number };
type Character = GlyphStyle & { index: number; text: string };
type Unit = GlyphStyle & {
  chars: Character[];
  text: string;
  mode: Mode;
  extent: number;
  scaleX?: number;
  tcyParts?: { char: Character; width: number }[];
};
type LinePlan = {
  start: number; end: number; size: number; flow: number; stops: number[];
  flowBeforeHanging?: number;
  /** Last line of its paragraph (justify leaves it unspread) */
  paragraphEnd?: boolean;
  offset(index: number): number;
  units?: { unit: Unit; offset: number; extent: number }[];
  whole?: { text: string; style: GlyphStyle };
};
type LayoutDetails = { meta: LayerTextMeta; plans: LinePlan[] };
const detailsByLayout = new WeakMap<TextLayout, LayoutDetails>();

function stylePicker(meta: LayerTextMeta): (index: number) => GlyphStyle {
  const runs = meta.runs ?? [];
  let runIndex = 0;
  let lastRun: (NonNullable<LayerTextMeta['runs']>[number]) | undefined;
  const convert = (index: number) => {
    const style = resolveTextStyleAt(meta, index);
    const tracking = (style.tracking ?? 0) / 1000;
    return { font: { size: style.fontSize, family: meta.fontFamily, bold: style.bold, italic: style.italic }, color: style.color,
      ...(tracking ? { tracking } : {}) };
  };
  let current = convert(-1);
  return (index) => {
    while (runIndex < runs.length && runs[runIndex].end <= index) runIndex++;
    const run = runs[runIndex]?.start <= index ? runs[runIndex] : undefined;
    if (run !== lastRun) {
      current = convert(index);
      lastRun = run;
    }
    return current;
  };
}

function characters(text: string, start: number, pickStyle: (index: number) => GlyphStyle): Character[] {
  const result: Character[] = [];
  let index = start;
  for (const char of text) {
    result.push({ index, text: char, ...pickStyle(index) });
    index += char.length;
  }
  return result;
}

function wholeHorizontalLine(text: string, start: number, end: number, style: GlyphStyle, blank: boolean, measurer: TextMeasurer): LinePlan {
  const stops = [start];
  let index = start;
  for (const char of text) {
    index += char.length;
    stops.push(index);
  }
  const flow = measurer.measure(blank ? ' ' : text, style.font);
  const cache = new Map<number, number>([[start, 0]]);
  if (end > start) cache.set(end, flow);
  return {
    start, end, size: style.font.size, flow, stops, whole: { text, style },
    offset(index) {
      // Measure prefixes on demand so whole-line shaping keeps the old caret without quadratic layout work.
      let x = cache.get(index);
      if (x === undefined) {
        x = measurer.measure(text.slice(0, index - start), style.font);
        cache.set(index, x);
      }
      return x;
    },
  };
}

function unitFor(chars: Character[], text: string, mode: Mode, vertical: boolean, measurer: TextMeasurer): Unit {
  const { font, color } = chars[0];
  if (mode === 'tcy') {
    const mixed = chars.some((char) => char.font !== font || char.color !== color);
    const tcyParts = mixed ? chars.map((char) => ({ char, width: measurer.measure(char.text, char.font) })) : undefined;
    const largest = chars.reduce((a, b) => a.font.size >= b.font.size ? a : b);
    const width = tcyParts?.reduce((sum, part) => sum + part.width, 0) ?? measurer.measure(text, font);
    return { chars, text, mode, color, font: largest.font, extent: largest.font.size * (measurer.flowScale ?? 1),
      scaleX: Math.min(1, largest.font.size * 0.95 / Math.max(1, width)), tcyParts };
  }
  const extent = mode === 'sideways' ? Math.max(font.size * 0.5, measurer.measure(text, font))
    : vertical ? font.size * (measurer.flowScale ?? 1) : measurer.measure(text, font);
  return { chars, text, mode, color, font, extent };
}

function verticalUnits(chars: Character[], meta: LayerTextMeta, measurer: TextMeasurer): Unit[] {
  const units: Unit[] = [];
  for (const { start, end, mode, text } of verticalSpans(chars.map((char) => char.text))) {
    if (mode !== 'sideways') {
      units.push(unitFor(chars.slice(start, end), text, mode, true, measurer));
      continue;
    }
    for (let a = start; a < end;) {
      let b = a + 1;
      while (b < end && !meta.letterSpacing && chars[a].font === chars[b].font && chars[a].color === chars[b].color) b++;
      const group = chars.slice(a, b);
      const unit = unitFor(group, group.map((char) => char.text).join(''), mode, true, measurer);
      if (meta.box && unit.extent > meta.box.height && group.length > 1) {
        for (const char of group) units.push(unitFor([char], char.text, mode, true, measurer));
      } else units.push(unit);
      a = b;
    }
  }
  return units;
}

const firstChar = (unit: Unit) => unit.chars[0].text;
const lastChar = (unit: Unit) => unit.chars[unit.chars.length - 1].text;
const step = (unit: Unit, spacing: number) =>
  Math.max(0, unit.extent + unit.font.size * (spacing + (unit.chars[unit.chars.length - 1].tracking ?? 0)));

function breakAfter(units: Unit[], start: number, fit: number, flow: number, limit: number, spacing: number, kinsoku: boolean): number {
  const legal = (end: number) => end === units.length || !kinsoku || (
    !KINSOKU_NOT_AT_LINE_END.has(lastChar(units[end - 1])) && !KINSOKU_NOT_AT_LINE_START.has(firstChar(units[end]))
  );
  if (kinsoku && KINSOKU_NOT_AT_LINE_START.has(firstChar(units[fit])) && legal(fit + 1)) {
    const hanging = flow - units[fit - 1].extent + step(units[fit - 1], spacing) + units[fit].extent;
    if (flow <= limit && hanging <= limit + units[fit].font.size) return fit + 1;
  }
  let emergency: number | undefined;
  for (let end = fit; end > start; end--) {
    if (!legal(end)) continue;
    emergency ??= end;
    if (!WORD_CHAR.test(lastChar(units[end - 1])) || !WORD_CHAR.test(firstChar(units[end]))) return end;
  }
  return emergency ?? fit;
}

function unitEnd(unit: Unit): number {
  const last = unit.chars[unit.chars.length - 1];
  return last.index + last.text.length;
}

function planUnits(units: Unit[], start: number, end: number, size: number, spacing: number, measurer: TextMeasurer, trimAt = Infinity, limit = Infinity,
  gap = 0, gapUntil = 0): LinePlan {
  const stops: number[] = [];
  const offsets = new Map<number, number>();
  let distance = 0;
  let flow = 0;
  const positions = units.map((unit, i) => {
    const offset = i >= trimAt ? Math.min(limit, distance) : distance;
    const extent = i >= trimAt ? Math.min(unit.extent, limit - offset) : unit.extent;
    unit.chars.forEach((char, j) => {
      stops.push(char.index);
      if (j === 0) offsets.set(char.index, offset);
      else if (unit.mode === 'tcy') offsets.set(char.index, offset + extent * j / unit.chars.length);
    });
    distance += step(unit, spacing) + (i < gapUntil ? gap : 0);
    flow = offset + extent;
    return { unit, offset, extent };
  });
  stops.push(end);
  offsets.set(end, flow);
  return {
    start, end, stops, flow, units: positions,
    size: units.length ? units.reduce((largest, unit) => Math.max(largest, unit.font.size), 0) : size,
    offset(index) {
      const stop = stops[lastAtMost(stops, index)];
      const cached = offsets.get(stop);
      if (cached !== undefined) return cached;
      const { unit, offset } = positions[lastAtMost(positions, stop, (position) => position.unit.chars[0].index)];
      const x = offset + measurer.measure(unit.text.slice(0, stop - unit.chars[0].index), unit.font);
      offsets.set(stop, x);
      return x;
    },
  };
}

function paragraphPlans(
  units: Unit[],
  start: number,
  end: number,
  meta: LayerTextMeta,
  measurer: TextMeasurer,
  limitForLine?: (lineIdxInRun: number) => number,
): LinePlan[] {
  const spacing = (meta.letterSpacing ?? 0) / 1000;
  if (!meta.box || !units.length) return [planUnits(units, start, end, meta.fontSize, spacing, measurer)];
  const defaultLimit = meta.vertical ? meta.box.height : meta.box.width;
  const lines: LinePlan[] = [];
  for (let a = 0; a < units.length;) {
    const limit = Math.max(meta.fontSize, limitForLine ? limitForLine(lines.length) : defaultLimit);
    let fit = a;
    let offset = 0;
    let flow = 0;
    for (; fit < units.length; fit++) {
      const next = offset + units[fit].extent;
      if (fit > a && next > limit) break;
      flow = next;
      offset += step(units[fit], spacing);
    }
    let b = fit;
    let trimAt = Infinity;
    if (fit < units.length) {
      const endsWithOpener = meta.kinsoku !== false && KINSOKU_NOT_AT_LINE_END.has(lastChar(units[fit - 1]));
      if (!meta.vertical && !endsWithOpener && !SPACE.test(lastChar(units[a])) && SPACE.test(firstChar(units[fit]))) {
        trimAt = fit - a;
        while (b < units.length && SPACE.test(firstChar(units[b]))) b++;
      } else b = breakAfter(units, a, fit, flow, limit, spacing, meta.kinsoku !== false);
    }
    const line = planUnits(units.slice(a, b), units[a].chars[0].index, unitEnd(units[b - 1]), meta.fontSize, spacing, measurer, trimAt, limit);
    if (b > fit && trimAt === Infinity) line.flowBeforeHanging = flow;
    lines.push(line);
    a = b;
  }
  return lines;
}

function alignedOffset(space: number, align: LayerTextMeta['align']): number {
  return align === 'center' ? space / 2 : align === 'end' ? space : 0;
}

/** 左右對齊 / 均分: the gaps between characters grow so the line fills `target` (trailing spaces excluded). */
function spreadPlan(plan: LinePlan, target: number, spacing: number, measurer: TextMeasurer): LinePlan | null {
  const positions = plan.units;
  if (!positions || positions.length < 2) return null;
  let last = positions.length - 1;
  while (last > 0 && SPACE.test(firstChar(positions[last].unit))) last--;
  if (last < 1) return null;
  const used = positions[last].offset + positions[last].extent;
  const gap = (target - used) / last;
  if (!(gap > 0.01)) return null;
  const spread = planUnits(positions.map((p) => p.unit), plan.start, plan.end, plan.size, spacing, measurer, Infinity, Infinity, gap, last);
  spread.paragraphEnd = plan.paragraphEnd;
  return spread;
}

function appendGlyphs(glyphs: PositionedGlyph[], plan: LinePlan, line: TextLine, n: number, vertical: boolean, center: number,
  stretch?: [number, number]): void {
  const [sx, sy] = stretch ?? [1, 1];
  const cross = vertical ? sx : sy;
  if (plan.whole) {
    const { text, style } = plan.whole;
    for (let i = 0; i + 1 < plan.stops.length; i++) {
      const index = plan.stops[i];
      const end = plan.stops[i + 1];
      glyphs.push({ ...style, index, length: end - index, text: text.slice(index - line.start, end - line.start),
        get x() { return line.x + plan.offset(index); }, y: line.y,
        get w() { return plan.offset(end) - plan.offset(index); }, h: plan.size * cross, mode: 'upright', line: n,
        ...(stretch ? { stretch } : {}) });
    }
    return;
  }
  for (const { unit, offset, extent } of plan.units ?? []) {
    const { font, color, text, mode, scaleX } = unit;
    const index = unit.chars[0].index;
    if (!vertical) {
      // Approximate a common baseline when multiple font sizes share a line.
      glyphs.push({ index, length: unitEnd(unit) - index, text, font, color, mode, line: n,
        x: line.x + offset, y: line.y + (plan.size - font.size) * 0.8 * cross, w: extent, h: font.size * cross,
        ...(stretch ? { stretch } : {}) });
      continue;
    }
    const top = line.y + offset;
    if (unit.tcyParts) {
      const scale = scaleX ?? 1;
      let x = center - unit.tcyParts.reduce((sum, part) => sum + part.width, 0) * scale / 2;
      for (const { char, width } of unit.tcyParts) {
        const w = width * scale;
        glyphs.push({ ...char, length: char.text.length, mode, scaleX, line: n,
          x, y: top + (font.size - char.font.size) * 0.8, w, h: char.font.size, ...(stretch ? { stretch } : {}) });
        x += w;
      }
    } else {
      const kanaShift = SMALL_KANA.has(text) ? font.size * 0.1 : 0;
      glyphs.push({ index, length: unitEnd(unit) - index, text, font, color, mode, scaleX, line: n,
        x: center - font.size * sx / 2 + kanaShift * sx, y: top - kanaShift * sy, w: font.size * sx, h: extent,
        ...(stretch ? { stretch } : {}) });
    }
  }
}

function isLegacy(meta: LayerTextMeta): boolean {
  return meta.runs === undefined && meta.bold === undefined && meta.italic === undefined && meta.letterSpacing === undefined &&
    meta.align === undefined && meta.box === undefined && meta.paintOrder === undefined && meta.shadow === undefined && meta.kinsoku === undefined &&
    meta.scaleX === undefined && meta.scaleY === undefined && meta.shapeBox === undefined;
}

/** Text in a frame is never made smaller than this to fit */
const SMALLEST_FITTED_TEXT = 6;

/** The largest size (in steps of 4%) at which the text stays inside its frame, or null when even the smallest does not */
function shrinkToShape(meta: LayerTextMeta, measurer: TextMeasurer): TextLayout | null {
  const steps = Math.floor(Math.log(SMALLEST_FITTED_TEXT / meta.fontSize) / Math.log(0.96));
  let best: TextLayout | null = null;
  let low = 1;
  let high = steps;
  while (low <= high) {
    const step = (low + high) >> 1;
    const scale = 0.96 ** step;
    const layout = layoutText({
      ...meta,
      fontSize: meta.fontSize * scale,
      runs: meta.runs?.map((run) => (run.fontSize === undefined ? run : { ...run, fontSize: Math.max(4, run.fontSize * scale) })),
    }, measurer, true);
    if (layout.overflows) low = step + 1;
    else {
      best = { ...layout, fitScale: scale };
      detailsByLayout.set(best, detailsByLayout.get(layout)!);
      high = step - 1;
    }
  }
  return best;
}

export function layoutText(meta: LayerTextMeta, baseMeasurer: TextMeasurer, fitting = false): TextLayout {
  const legacy = isLegacy(meta);
  const source = legacy ? { ...meta, content: meta.content || '', fontSize: Math.max(4, meta.fontSize), lineHeight: Math.max(0.5, meta.lineHeight) }
    : normalizeTextMeta(meta)!;
  // 長體 / 平體: advances scale along the reading direction, line pitch across it
  const sx = source.scaleX ?? 1;
  const sy = source.scaleY ?? 1;
  const stretch: [number, number] | undefined = sx !== 1 || sy !== 1 ? [sx, sy] : undefined;
  const flowScale = source.vertical ? sy : sx;
  const crossScale = source.vertical ? sx : sy;
  const measurer: TextMeasurer = flowScale === 1 ? baseMeasurer
    : { flowScale, measure: (text, font) => baseMeasurer.measure(text, font) * flowScale };
  const spread = source.align === 'justify' || source.align === 'distribute';
  const pickStyle = stylePicker(source);
  const shapeBox = source.box && source.shapeBox ? source.shapeBox : null;
  const whole = !source.vertical && !source.box && !shapeBox && !source.letterSpacing && !source.runs?.length && !spread;
  const paragraphs = source.content.split('\n');

  const buildPlans = (limitAtGlobalLine?: (globalIndex: number) => number): LinePlan[] => {
    const out: LinePlan[] = [];
    let start = 0;
    for (const text of paragraphs) {
      const end = start + text.length;
      if (whole) out.push(wholeHorizontalLine(text, start, end, pickStyle(start), !source.content, measurer));
      else {
        const chars = characters(text, start, pickStyle);
        const units = source.vertical ? verticalUnits(chars, source, measurer)
          : chars.map((char) => unitFor([char], char.text, 'upright', false, measurer));
        const baseIdx = out.length;
        out.push(
          ...paragraphPlans(
            units,
            start,
            end,
            source,
            measurer,
            limitAtGlobalLine ? (localIdx) => limitAtGlobalLine(baseIdx + localIdx) : undefined,
          ),
        );
      }
      out[out.length - 1].paragraphEnd = true;
      start = end + 1;
    }
    return out;
  };

  let plans: LinePlan[];
  let shapeCrossStart = 0;
  let overflows = false;
  let shapeChords: Array<{ start: number; span: number }> | null = null;
  if (shapeBox && source.box) {
    const bw = source.box.width;
    const bh = source.box.height;
    const crossTotal = source.vertical ? bw : bh;
    const flowTotal = source.vertical ? bh : bw;
    const pad = shapeTextPadding(bw, bh, shapeBox.padding);
    const advanceOf = (plan: { size: number }) => plan.size * source.lineHeight * crossScale;

    /** Lays the block out as `sizes.length` lines and gives each line the room the outline leaves there */
    const place = (sizes: readonly number[]) => {
      const advances = sizes.map((size) => advanceOf({ size }));
      const total = advances.reduce((sum, advance) => sum + advance, 0);
      // Horizontal letters sit at the top of their line, so the last line's spacing is not part of the block
      const last = sizes.length - 1;
      const tail = source.vertical ? 0 : advances[last] - sizes[last] * crossScale;
      const start = (crossTotal - (total - tail)) / 2;
      let at = start;
      const chords = sizes.map((size, i) => {
        const glyph = size * crossScale;
        const low = source.vertical ? crossTotal - at - (advances[i] + glyph) / 2 : at;
        at += advances[i];
        return shapeSafeChordAt(shapeBox.shape, bw, bh, shapeBox.padding, low, glyph, source.vertical);
      });
      return { start, chords };
    };
    const inside = (list: readonly LinePlan[], chords: ReadonlyArray<{ span: number }>) => list.every((plan, i) => {
      const flow = plan.flowBeforeHanging ?? plan.flow;
      return i < chords.length && flow <= chords[i].span + 0.01 && plan.flow - flow <= pad + 0.01;
    });

    const single = buildPlans(() => Infinity);
    const longest = single.reduce((sum, plan) => sum + Math.max(1, Math.ceil(plan.flow / flowTotal)), 0);
    // More lines than the frame is tall (or a word wider than it) can never fit
    const most = Math.ceil(crossTotal / (source.fontSize * source.lineHeight * crossScale));
    let sizes = Array<number>(longest).fill(source.fontSize);
    let placed = place(sizes);
    plans = single;
    let fits = false;
    for (let count = longest; count <= most && !fits; count++) {
      sizes = Array<number>(count).fill(source.fontSize);
      // The second go uses the lines' own sizes, for text that mixes them
      for (let pass = 0; pass < 2 && !fits; pass++) {
        placed = place(sizes);
        plans = buildPlans((lineIdx) => placed.chords[lineIdx]?.span ?? 0);
        const own = plans.map((plan) => plan.size);
        if (own.length > count) break;
        const exact = place(own);
        if (inside(plans, exact.chords)) {
          placed = exact;
          fits = true;
        } else if (own.length === count && own.some((size, i) => size !== sizes[i])) {
          sizes = own;
        } else {
          // Fewer lines than there is room for: keep the places they were measured at
          fits = inside(plans, placed.chords) && own.every((size) => size <= source.fontSize);
          break;
        }
      }
    }
    if (!fits) {
      const smaller = fitting ? null : shrinkToShape(source, baseMeasurer);
      if (smaller) return smaller;
      // Too much text: wrap it like a plain box so it can still be read and edited
      const room = { start: pad, span: Math.max(1, flowTotal - pad * 2) };
      plans = buildPlans(() => room.span);
      const total = plans.reduce((sum, plan) => sum + advanceOf(plan), 0);
      placed = { start: Math.max(pad, (crossTotal - total) / 2), chords: plans.map(() => ({ ...room, center: flowTotal / 2 })) };
      overflows = true;
    }
    shapeCrossStart = placed.start;
    shapeChords = placed.chords;
  } else {
    plans = buildPlans();
  }

  const longest = plans.reduce((max, plan) => Math.max(max, plan.flow), source.vertical && !source.content ? source.fontSize : 1);
  const advances = plans.map((plan) => plan.size * source.lineHeight * crossScale);
  const crossSize = legacy ? advances.length * advances[0] : advances.reduce((total, advance) => total + advance, 0);
  const width = source.box?.width ?? (source.vertical ? crossSize : longest);
  const height = source.box?.height ?? (source.vertical ? longest : crossSize);
  if (spread) {
    const spacing = (source.letterSpacing ?? 0) / 1000;
    plans.forEach((plan, i) => {
      if (source.align === 'justify' && plan.paragraphEnd) return;
      const target = shapeChords ? shapeChords[i].span : (source.vertical ? height : width);
      const next = spreadPlan(plan, target, spacing, measurer);
      if (next) plans[i] = next;
    });
  }
  const lineAlign = (plan: LinePlan): LayerTextMeta['align'] =>
    !spread ? (source.align ?? (shapeBox ? 'center' : 'start')) : source.align === 'distribute' && (plan.units?.length ?? 0) < 2 ? 'center' : 'start';
  const glyphs: PositionedGlyph[] = [];
  let cross = shapeChords ? shapeCrossStart : 0;
  const lines = plans.map((plan, i) => {
    const advance = advances[i];
    const chordStart = shapeChords ? shapeChords[i].start : 0;
    const chordSpan = shapeChords ? shapeChords[i].span : (source.vertical ? height : width);
    const flow = chordStart + alignedOffset(chordSpan - (plan.flowBeforeHanging ?? plan.flow), lineAlign(plan));
    const line: TextLine = source.vertical
      ? { start: plan.start, end: plan.end, x: width - cross - advance, y: flow, w: advance, h: plan.flow }
      : { start: plan.start, end: plan.end, x: flow, y: cross, w: plan.flow, h: advance };
    const center = legacy ? width - (i + 0.5) * advance : line.x + line.w / 2;
    appendGlyphs(glyphs, plan, line, i, source.vertical, center, stretch);
    cross = legacy ? (i + 1) * advance : cross + advance;
    return line;
  });
  const layout: TextLayout = { width, height, glyphs, lines, ...(overflows ? { overflows } : {}) };
  detailsByLayout.set(layout, { meta: source, plans });
  return layout;
}

function lastAtMost<T>(items: readonly T[], value: number, key: (item: T) => number = (item) => Number(item)): number {
  let a = 0;
  let b = items.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (key(items[mid]) <= value) a = mid + 1;
    else b = mid;
  }
  return Math.max(0, a - 1);
}

export function caretRectFromLayout(layout: TextLayout, meta: LayerTextMeta, index: number): Rect {
  const { plans, meta: source } = detailsByLayout.get(layout)!;
  const at = Math.max(0, Math.min(source.content.length, Math.trunc(index) || 0));
  const n = lastAtMost(layout.lines, at, (line) => line.start);
  const line = layout.lines[n];
  const plan = plans[n];
  const thickness = Math.max(1.5, plan.size / 24);
  const legacyVertical = meta.vertical && isLegacy(meta);
  let position = at;
  if (legacyVertical) {
    // The old vertical caret counted a partial surrogate pair as one character.
    const stop = lastAtMost(plan.stops, at);
    if (plan.stops[stop] !== at) position = plan.stops[stop + 1];
  }
  const along = plan.offset(position);
  const center = legacyVertical ? layout.width - (n + 0.5) * line.w : line.x + line.w / 2;
  return meta.vertical
    ? { x: center - plan.size / 2, y: line.y + along, w: plan.size, h: thickness }
    : { x: line.x + along, y: line.y, w: thickness, h: line.h };
}

export function selectionRectsFromLayout(layout: TextLayout, start: number, end: number): Rect[] {
  const { meta, plans } = detailsByLayout.get(layout)!;
  const lower = Math.min(start, end);
  const upper = Math.max(start, end);
  const rects: Rect[] = [];
  layout.lines.forEach((line, i) => {
    const a = Math.max(lower, line.start);
    const b = Math.min(upper, line.end);
    if (a >= b) return;
    const from = plans[i].offset(a);
    const to = plans[i].offset(b);
    if (meta.vertical) rects.push({ x: line.x, y: line.y + from, w: line.w, h: to - from });
    else rects.push({ x: line.x + from, y: line.y, w: to - from, h: line.h });
  });
  return rects;
}

export function indexAtPoint(layout: TextLayout, meta: LayerTextMeta, x: number, y: number): number {
  const { plans } = detailsByLayout.get(layout)!;
  const cross = meta.vertical ? x : y;
  let n = 0;
  let distance = Infinity;
  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i];
    const start = meta.vertical ? line.x : line.y;
    const size = meta.vertical ? line.w : line.h;
    const gap = Math.max(start - cross, 0, cross - start - size);
    if (gap < distance || (gap === distance && cross >= start && cross < start + size)) {
      distance = gap;
      n = i;
    }
  }
  const line = layout.lines[n];
  const plan = plans[n];
  const along = meta.vertical ? y - line.y : x - line.x;
  const i = lastAtMost(plan.stops, along, (at) => plan.offset(at));
  const left = plan.stops[i];
  const right = plan.stops[i + 1];
  return right !== undefined && along - plan.offset(left) > plan.offset(right) - along ? right : left;
}

function drawGlyph(ctx: CanvasRenderingContext2D, glyph: PositionedGlyph, vertical: boolean, stroke: boolean, fill: CanvasGradient | null = null): void {
  const { text, x, y, w, h, mode } = glyph;
  const draw = (left: number, top: number) => stroke ? ctx.strokeText(text, left, top) : ctx.fillText(text, left, top);
  ctx.font = fontString(glyph.font);
  if (!stroke) ctx.fillStyle = fill ?? glyph.color;
  ctx.textAlign = vertical ? 'center' : 'left';
  ctx.textBaseline = 'top';
  const [sx, sy] = glyph.stretch ?? [1, 1];
  if (mode === 'sideways' || mode === 'rotated') {
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(Math.PI / 2);
    // Turned a quarter: local x runs down the column, local y across it
    if (glyph.stretch) ctx.scale(sy, sx);
    ctx.textBaseline = 'middle';
    if (mode === 'sideways') ctx.textAlign = 'left';
    draw(mode === 'sideways' ? -h / 2 : 0, 0);
    ctx.restore();
  } else if (mode === 'tcy') {
    ctx.save();
    ctx.translate(x + w / 2, y);
    ctx.scale((glyph.scaleX ?? 1) * sx, sy);
    draw(0, 0);
    ctx.restore();
  } else if (glyph.stretch) {
    ctx.save();
    ctx.translate(vertical ? x + w / 2 : x, y);
    ctx.scale(sx, sy);
    draw(0, 0);
    ctx.restore();
  } else draw(vertical ? x + w / 2 : x, y);
}

function shadowColor(shadow: NonNullable<LayerTextMeta['shadow']>): string {
  let hex = shadow.color.slice(1);
  if (hex.length === 3) hex = Array.from(hex, (digit) => digit + digit).join('');
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return `rgba(${rgb.join(', ')}, ${alpha * shadow.opacity})`;
}

function rgba(hex: string, opacity: number): string {
  let h = hex.slice(1);
  if (h.length === 3) h = Array.from(h, (digit) => digit + digit).join('');
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const alpha = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return `rgba(${rgb.join(', ')}, ${alpha * opacity})`;
}

type StrokePass = { kind: 'stroke'; width: number; color: string } | { kind: 'fill' };

/** The paint passes in order: 外描邊, then the inner stroke behind or in front of the fill */
export function textPaintPasses(meta: LayerTextMeta): StrokePass[] {
  const inner = meta.strokeWidth;
  const outer = meta.outerStrokeWidth && meta.outerStrokeWidth > 0 ? meta.outerStrokeWidth : 0;
  const front = meta.paintOrder === 'stroke-front';
  const passes: StrokePass[] = [];
  // The outer ring starts where the inner stroke ends (a front stroke only reaches half its width out)
  if (outer > 0) passes.push({ kind: 'stroke', width: front ? inner + outer * 2 : (inner + outer) * 2, color: meta.outerStrokeColor ?? '#000000' });
  if (inner > 0 && !front) passes.push({ kind: 'stroke', width: inner * 2, color: meta.strokeColor });
  passes.push({ kind: 'fill' });
  if (inner > 0 && front) passes.push({ kind: 'stroke', width: inner, color: meta.strokeColor });
  return passes;
}

/** Offset of each 1px slice across the block for a warp style; t runs 0..1 along the text */
export function textWarpOffset(style: TextWarpStyle, amplitude: number, t: number): number {
  switch (style) {
    case 'arc': return -amplitude * (1 - (2 * t - 1) ** 2);
    case 'wave': return amplitude * Math.sin(2 * Math.PI * t);
    case 'flag': return amplitude * Math.sin(2 * Math.PI * t) * (0.25 + 0.75 * t);
    default: return 0;
  }
}

function warpCanvas(src: HTMLCanvasElement, warp: TextWarpMeta, vertical: boolean) {
  const along = vertical ? src.height : src.width;
  const across = vertical ? src.width : src.height;
  const amplitude = (warp.amount / 100) * across * 0.5;
  const margin = Math.ceil(Math.abs(amplitude)) + 1;
  const out = document.createElement('canvas');
  out.width = vertical ? src.width + margin * 2 : src.width;
  out.height = vertical ? src.height : src.height + margin * 2;
  const ctx = out.getContext('2d')!;
  for (let i = 0; i < along; i++) {
    const d = margin + textWarpOffset(warp.style, amplitude, along > 1 ? i / (along - 1) : 0.5);
    if (vertical) ctx.drawImage(src, 0, i, src.width, 1, d, i, src.width, 1);
    else ctx.drawImage(src, i, 0, 1, src.height, i, d, 1, src.height);
  }
  return { canvas: out, offX: vertical ? -margin : 0, offY: vertical ? 0 : -margin };
}

/**
 * 路徑文字: cuts the flat text into one strip per character (full line height, so outlines and
 * shadows go along) and stands each strip upright on the path at its centre. Lines below the
 * first keep their distance under it. Returns the new canvas and where its (0, 0) sits relative
 * to the text's x / y.
 */
function pathCanvas(src: HTMLCanvasElement, layout: TextLayout, meta: LayerTextMeta, originX: number, originY: number) {
  const mapper = textPathMapper(meta, layout);
  const base0 = mapper.base0;
  type Slice = { sx: number; sy: number; sw: number; sh: number; cx: number; place: PathPlacement };
  const slices: Slice[] = [];
  const srcRight = originX + src.width;
  const srcBottom = originY + src.height;
  layout.lines.forEach((textLine, li) => {
    const top = li === 0 ? originY : textLine.y;
    const bottom = li === layout.lines.length - 1 ? srcBottom : layout.lines[li + 1].y;
    const glyphs = layout.glyphs.filter((g) => g.line === li && g.w > 0).sort((a, b) => a.x - b.x);
    const cuts = glyphs.length ? glyphs.map((g, i) => (i === 0 ? originX : g.x)) : [originX];
    cuts.push(srcRight);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const g = glyphs[i];
      const cx = g ? g.x + g.w / 2 : (cuts[i] + cuts[i + 1]) / 2;
      const sx = Math.max(originX, Math.floor(cuts[i]));
      const ex = Math.min(srcRight, Math.ceil(cuts[i + 1]));
      if (ex <= sx || bottom <= top) continue;
      slices.push({ sx, sy: top, sw: ex - sx, sh: bottom - top, cx, place: mapper.placeAt(cx) });
    }
  });
  // Bounds of every placed strip
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { sx, sy, sw, sh, cx, place } of slices) {
    const cos = Math.cos(place.angle);
    const sin = Math.sin(place.angle);
    for (const [lx, ly] of [[sx - cx, sy - base0], [sx + sw - cx, sy - base0], [sx - cx, sy + sh - base0], [sx + sw - cx, sy + sh - base0]]) {
      const x = place.x + lx * cos - ly * sin;
      const y = place.y + lx * sin + ly * cos;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!slices.length) return { canvas: src, offX: originX, offY: originY };
  minX = Math.floor(minX) - 1;
  minY = Math.floor(minY) - 1;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.ceil(maxX) + 1 - minX);
  out.height = Math.max(1, Math.ceil(maxY) + 1 - minY);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  for (const { sx, sy, sw, sh, cx, place } of slices) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(place.x - minX, place.y - minY);
    ctx.rotate(place.angle);
    ctx.drawImage(src, sx - originX, sy - originY, sw, sh, sx - cx, sy - base0, sw, sh);
  }
  return { canvas: out, offX: minX, offY: minY };
}

/** Rotates `src` about (px, py) (its own pixels); returns the new canvas and where its (0, 0) moved */
function rotateCanvas(src: HTMLCanvasElement, deg: number, px: number, py: number) {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const pts = [[0, 0], [src.width, 0], [0, src.height], [src.width, src.height]].map(([x, y]) => [
    px + (x - px) * cos - (y - py) * sin,
    py + (x - px) * sin + (y - py) * cos,
  ]);
  const minX = Math.floor(Math.min(...pts.map((p) => p[0])));
  const minY = Math.floor(Math.min(...pts.map((p) => p[1])));
  const maxX = Math.ceil(Math.max(...pts.map((p) => p[0])));
  const maxY = Math.ceil(Math.max(...pts.map((p) => p[1])));
  const out = document.createElement('canvas');
  out.width = Math.max(1, maxX - minX);
  out.height = Math.max(1, maxY - minY);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(px - minX, py - minY);
  ctx.rotate(a);
  ctx.drawImage(src, -px, -py);
  return { canvas: out, offX: minX, offY: minY };
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function renderText(meta: LayerTextMeta): RenderedText {
  const layout = layoutText(meta, createCanvasMeasurer());
  const { meta: source, plans } = detailsByLayout.get(layout)!;
  const outer = source.outerStrokeWidth && source.outerStrokeWidth > 0 ? source.outerStrokeWidth : 0;
  const background = source.background && source.background.opacity > 0 ? source.background : null;
  const shapeBox: TextShapeBoxMeta | null = source.box && source.shapeBox ? source.shapeBox : null;
  const shapeOutlinePts = shapeBox && shapeBox.showOutline !== false
    ? buildTextShapeOutlinePoints(shapeBox.shape, source.box!.width, source.box!.height)
    : null;
  const shapeStrokePad = shapeBox && shapeBox.showOutline !== false ? Math.ceil((shapeBox.strokeWidth ?? 2.5) + 4) : 0;
  const pad = Math.ceil(Math.max(source.strokeWidth + outer + 2 + (background ? background.padding : 0), shapeStrokePad));
  let left = 0;
  let top = 0;
  let right = layout.width;
  let bottom = layout.height;
  if (shapeOutlinePts) {
    for (const pt of shapeOutlinePts) {
      left = Math.min(left, pt.x);
      top = Math.min(top, pt.y);
      right = Math.max(right, pt.x);
      bottom = Math.max(bottom, pt.y);
    }
  }
  if (source.box) {
    for (const line of layout.lines) {
      left = Math.min(left, line.x);
      top = Math.min(top, line.y);
      right = Math.max(right, line.x + line.w);
      bottom = Math.max(bottom, line.y + line.h);
    }
  }
  if (source.vertical || !plans[0].whole) {
    const legacy = isLegacy(meta);
    for (const glyph of layout.glyphs) {
      if (legacy && !SMALL_KANA.has(glyph.text)) continue;
      left = Math.min(left, glyph.x);
      top = Math.min(top, glyph.y);
      right = Math.max(right, glyph.x + glyph.w);
      bottom = Math.max(bottom, glyph.y + glyph.h);
    }
  }
  const originX = Math.floor(left) - pad;
  const originY = Math.floor(top) - pad;
  let canvas = document.createElement('canvas');
  canvas.width = Math.ceil(right + (pad - originX));
  canvas.height = Math.ceil(bottom + (pad - originY));
  const ctx = canvas.getContext('2d')!;
  ctx.translate(-originX, -originY);
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  // Same starting line width as the single-stroke renderer had
  if (source.strokeWidth > 0) ctx.lineWidth = source.strokeWidth * (source.paintOrder === 'stroke-front' ? 1 : 2);

  if (shapeBox && shapeOutlinePts && shapeOutlinePts.length >= 3) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(shapeOutlinePts[0].x, shapeOutlinePts[0].y);
    for (let i = 1; i < shapeOutlinePts.length; i++) {
      ctx.lineTo(shapeOutlinePts[i].x, shapeOutlinePts[i].y);
    }
    ctx.closePath();
    const fillOpacity = shapeBox.fillOpacity ?? 0.94;
    if (fillOpacity > 0) {
      ctx.fillStyle = rgba(shapeBox.fillColor ?? '#ffffff', fillOpacity);
      ctx.fill();
    }
    const sw = shapeBox.strokeWidth ?? 2.5;
    if (sw > 0) {
      ctx.lineWidth = sw;
      ctx.strokeStyle = shapeBox.strokeColor ?? '#111827';
      ctx.stroke();
    }
    ctx.restore();
  }

  if (background) {
    const p = background.padding;
    ctx.fillStyle = rgba(background.color, background.opacity);
    roundedRect(ctx, left - p, top - p, right - left + p * 2, bottom - top + p * 2, background.radius);
    ctx.fill();
  }

  let fillOverride: CanvasGradient | null = null;
  if (source.gradientFill) {
    const a = (source.gradientFill.angle * Math.PI) / 180;
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const half = (Math.abs((right - left) * Math.cos(a)) + Math.abs((bottom - top) * Math.sin(a))) / 2 || 1;
    fillOverride = ctx.createLinearGradient(cx - Math.cos(a) * half, cy - Math.sin(a) * half, cx + Math.cos(a) * half, cy + Math.sin(a) * half);
    fillOverride.addColorStop(0, source.gradientFill.from);
    fillOverride.addColorStop(1, source.gradientFill.to);
  }

  const decorate = () => {
    if (!source.underline && !source.strikethrough) return;
    const size = source.fontSize;
    const thick = Math.max(1, Math.round(size / 14));
    ctx.fillStyle = fillOverride ?? source.color;
    for (const line of layout.lines) {
      if (!(line.w > 0 && line.h > 0)) continue;
      if (source.vertical) {
        const mid = line.x + line.w / 2;
        if (source.underline) ctx.fillRect(mid + size * 0.55, line.y, thick, line.h);
        if (source.strikethrough) ctx.fillRect(mid - thick / 2, line.y, thick, line.h);
      } else {
        if (source.underline) ctx.fillRect(line.x, line.y + size * 0.96, line.w, thick);
        if (source.strikethrough) ctx.fillRect(line.x, line.y + size * 0.55 - thick / 2, line.w, thick);
      }
    }
  };

  for (const pass of textPaintPasses(source)) {
    const stroke = pass.kind === 'stroke';
    if (pass.kind === 'stroke') {
      ctx.lineWidth = pass.width;
      ctx.strokeStyle = pass.color;
    }
    if (plans[0].whole) {
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      plans.forEach(({ whole }, i) => {
        const line = layout.lines[i];
        const { text, style } = whole!;
        ctx.font = fontString(style.font);
        if (stroke) ctx.strokeText(text, line.x, line.y);
        else {
          ctx.fillStyle = fillOverride ?? style.color;
          ctx.fillText(text, line.x, line.y);
        }
      });
    } else for (const glyph of layout.glyphs) drawGlyph(ctx, glyph, source.vertical, stroke, fillOverride);
    if (!stroke) decorate();
  }

  // Position of the canvas's (0, 0) on the page, carried through warp and rotation
  let posX = source.x + originX;
  let posY = source.y + originY;
  if (source.path && !source.vertical) {
    const pathed = pathCanvas(canvas, layout, source, originX, originY);
    canvas = pathed.canvas;
    posX = source.x + pathed.offX;
    posY = source.y + pathed.offY;
  } else if (source.warp && source.warp.style !== 'none' && source.warp.amount !== 0) {
    const warped = warpCanvas(canvas, source.warp, source.vertical);
    canvas = warped.canvas;
    posX += warped.offX;
    posY += warped.offY;
  }
  if (source.rotationDeg) {
    // Pivot: the centre of the text block (its box, or the laid-out glyphs)
    const pivotX = source.x + (left + right) / 2 - posX;
    const pivotY = source.y + (top + bottom) / 2 - posY;
    const rotated = rotateCanvas(canvas, source.rotationDeg, pivotX, pivotY);
    canvas = rotated.canvas;
    posX += rotated.offX;
    posY += rotated.offY;
  }

  const { shadow } = source;
  if (!shadow || shadow.opacity === 0) return { canvas, x: Math.round(posX), y: Math.round(posY) };
  const blurMargin = 2 * shadow.blur;
  const margin = (offset: number) => Math.max(0, Math.ceil(blurMargin + offset));
  const padLeft = margin(-shadow.offsetX);
  const padTop = margin(-shadow.offsetY);
  const output = document.createElement('canvas');
  output.width = canvas.width + padLeft + margin(shadow.offsetX);
  output.height = canvas.height + padTop + margin(shadow.offsetY);
  const composite = output.getContext('2d')!;
  composite.shadowColor = shadowColor(shadow);
  composite.shadowBlur = shadow.blur;
  composite.shadowOffsetX = shadow.offsetX;
  composite.shadowOffsetY = shadow.offsetY;
  composite.drawImage(canvas, padLeft, padTop);
  return { canvas: output, x: Math.round(posX - padLeft), y: Math.round(posY - padTop) };
}

export function caretRect(meta: LayerTextMeta, index: number): Rect {
  return caretRectFromLayout(layoutText(meta, createCanvasMeasurer()), meta, index);
}

export function textBounds(meta: LayerTextMeta) {
  const r = renderText(meta);
  return { x: r.x, y: r.y, width: r.canvas.width, height: r.canvas.height };
}

export function textBoxRect(meta: LayerTextMeta): Rect {
  const layout = layoutText(meta, createCanvasMeasurer());
  const { meta: source } = detailsByLayout.get(layout)!;
  // Both orientations anchor at the box's top-left. Vertical flow starts at its right edge.
  if (source.box) return { x: source.x, y: source.y, w: source.box.width, h: source.box.height };
  return { x: Math.round(source.x), y: Math.round(source.y), w: Math.max(1, Math.ceil(layout.width)), h: Math.max(1, Math.ceil(layout.height)) };
}
