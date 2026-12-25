import type { StoryboardDocument } from './storyboard';
import { computeStoryboardTiming } from './storyboard';

export type SubtitlePosition = 'bottom' | 'middle' | 'top';
export type SubtitleAlign = 'left' | 'center' | 'right';

export interface SubtitleStyle {
  fontFamily: string;
  fontSize: number;
  color: string;
  outlineColor: string;
  outlineWidth: number;
  backgroundColor: string;
  backgroundOpacity: number;
  position: SubtitlePosition;
  align: SubtitleAlign;
  bold: boolean;
  italic: boolean;
  /** Ratio from each canvas edge reserved as margin (0.1 => 80% safe box) */
  safeMarginRatio: number;
  showSafeBox?: boolean;
}

export interface SubtitleCue {
  id: string;
  /** Zero-based inclusive start frame */
  startFrame: number;
  /** Zero-based inclusive end frame */
  endFrame: number;
  text: string;
  speaker?: string;
  /** Optional linked storyboard cut ID */
  cutId?: string;
}

export interface SubtitleTrackMeta {
  cues: SubtitleCue[];
  style: SubtitleStyle;
  /** Optional source file label */
  sourceFileName?: string;
}

export interface SubtitleLikeLayer {
  id: string;
  layerType: string;
  name?: string;
  isVisible?: boolean;
  meta?: {
    subtitle?: SubtitleTrackMeta;
  } | null;
}

export const MAX_SUBTITLE_CUES = 600;
export const MAX_SUBTITLE_FRAME = 6000;

export const DEFAULT_SUBTITLE_FONT_STACK =
  '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", system-ui, -apple-system, sans-serif';

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontFamily: DEFAULT_SUBTITLE_FONT_STACK,
  fontSize: 42,
  color: '#FFFFFF',
  outlineColor: '#000000',
  outlineWidth: 4,
  backgroundColor: '#000000',
  backgroundOpacity: 0.55,
  position: 'bottom',
  align: 'center',
  bold: true,
  italic: false,
  safeMarginRatio: 0.1,
  showSafeBox: true,
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function isSubtitleLayer(layer: SubtitleLikeLayer | null | undefined): boolean {
  return Boolean(layer && layer.layerType === 'group' && layer.meta?.subtitle);
}

export function findSubtitleLayers<T extends SubtitleLikeLayer>(
  layers: ReadonlyArray<T>,
  opts?: { visibleOnly?: boolean }
): T[] {
  return layers.filter((l) => isSubtitleLayer(l) && (!opts?.visibleOnly || l.isVisible !== false));
}

export function normalizeSubtitleStyle(raw?: Partial<SubtitleStyle> | null): SubtitleStyle {
  const src = raw ?? {};
  const color = typeof src.color === 'string' && HEX_COLOR_RE.test(src.color) ? src.color : DEFAULT_SUBTITLE_STYLE.color;
  const outlineColor =
    typeof src.outlineColor === 'string' && HEX_COLOR_RE.test(src.outlineColor)
      ? src.outlineColor
      : DEFAULT_SUBTITLE_STYLE.outlineColor;
  const backgroundColor =
    typeof src.backgroundColor === 'string' && HEX_COLOR_RE.test(src.backgroundColor)
      ? src.backgroundColor
      : DEFAULT_SUBTITLE_STYLE.backgroundColor;
  const position: SubtitlePosition =
    src.position === 'top' || src.position === 'middle' || src.position === 'bottom'
      ? src.position
      : DEFAULT_SUBTITLE_STYLE.position;
  const align: SubtitleAlign =
    src.align === 'left' || src.align === 'center' || src.align === 'right'
      ? src.align
      : DEFAULT_SUBTITLE_STYLE.align;
  const fontFamily =
    typeof src.fontFamily === 'string' && src.fontFamily.trim().length > 0
      ? src.fontFamily.trim().slice(0, 240)
      : DEFAULT_SUBTITLE_STYLE.fontFamily;

  return {
    fontFamily,
    fontSize: Math.round(clampNum(src.fontSize, 12, 160, DEFAULT_SUBTITLE_STYLE.fontSize)),
    color,
    outlineColor,
    outlineWidth: Math.round(clampNum(src.outlineWidth, 0, 16, DEFAULT_SUBTITLE_STYLE.outlineWidth) * 10) / 10,
    backgroundColor,
    backgroundOpacity: Math.round(clampNum(src.backgroundOpacity, 0, 1, DEFAULT_SUBTITLE_STYLE.backgroundOpacity) * 100) / 100,
    position,
    align,
    bold: src.bold !== undefined ? Boolean(src.bold) : DEFAULT_SUBTITLE_STYLE.bold,
    italic: Boolean(src.italic),
    safeMarginRatio: Math.round(clampNum(src.safeMarginRatio, 0.05, 0.25, DEFAULT_SUBTITLE_STYLE.safeMarginRatio) * 100) / 100,
    showSafeBox: src.showSafeBox !== false,
  };
}

export function normalizeSubtitleCues(raw: unknown): SubtitleCue[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SubtitleCue[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_SUBTITLE_CUES; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<SubtitleCue>;
    const text = typeof obj.text === 'string' ? obj.text.replace(/\r\n?/g, '\n').trim().slice(0, 400) : '';
    const startRaw = Number(obj.startFrame);
    const endRaw = Number(obj.endFrame);
    if (!Number.isFinite(startRaw)) continue;
    const startFrame = Math.max(0, Math.min(MAX_SUBTITLE_FRAME, Math.round(startRaw)));
    const endFrame = Number.isFinite(endRaw)
      ? Math.max(startFrame, Math.min(MAX_SUBTITLE_FRAME, Math.round(endRaw)))
      : startFrame;
    let id =
      typeof obj.id === 'string' && obj.id.trim().length > 0
        ? obj.id.trim().slice(0, 64)
        : `sub_${startFrame}_${i}`;
    while (seen.has(id)) id = `${id}_${out.length}`;
    seen.add(id);
    const speaker = typeof obj.speaker === 'string' && obj.speaker.trim() ? obj.speaker.trim().slice(0, 48) : undefined;
    const cutId = typeof obj.cutId === 'string' && obj.cutId.trim() ? obj.cutId.trim().slice(0, 64) : undefined;
    out.push({
      id,
      startFrame,
      endFrame,
      text,
      ...(speaker ? { speaker } : {}),
      ...(cutId ? { cutId } : {}),
    });
  }
  out.sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame || a.id.localeCompare(b.id));
  return out;
}

export function normalizeSubtitleMeta(raw?: Partial<SubtitleTrackMeta> | null): SubtitleTrackMeta {
  const sourceFileName =
    typeof raw?.sourceFileName === 'string' && raw.sourceFileName.trim()
      ? raw.sourceFileName.trim().slice(0, 160)
      : undefined;
  return {
    cues: normalizeSubtitleCues(raw?.cues),
    style: normalizeSubtitleStyle(raw?.style),
    ...(sourceFileName ? { sourceFileName } : {}),
  };
}

function parseTimestampSec(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
    return Math.max(0, h * 3600 + m * 60 + s);
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s)) return null;
    return Math.max(0, m * 60 + s);
  }
  return null;
}

function formatTimestamp(sec: number, separator: ',' | '.'): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${separator}${String(ms).padStart(3, '0')}`;
}

function stripBomAndNormalize(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function parseCueBlocks(text: string, fps: number, skipWebVttHeader: boolean): SubtitleCue[] {
  const safeFps = Math.max(1, Math.min(120, Number.isFinite(fps) ? fps : 24));
  const normalized = stripBomAndNormalize(text);
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (let i = 0; i < blocks.length && cues.length < MAX_SUBTITLE_CUES; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trimEnd());
    while (lines.length && !lines[0].trim()) lines.shift();
    if (!lines.length) continue;

    if (skipWebVttHeader) {
      const head = lines[0].trim();
      if (head.startsWith('WEBVTT') || head.startsWith('NOTE') || head.startsWith('STYLE') || head.startsWith('REGION')) {
        continue;
      }
    }

    let timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx < 0) continue;

    const timeLine = lines[timeLineIdx];
    const arrowParts = timeLine.split('-->');
    if (arrowParts.length < 2) continue;
    const startSec = parseTimestampSec(arrowParts[0]);
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const endSec = parseTimestampSec(endToken);
    if (startSec === null || endSec === null) continue;

    const bodyLines = lines
      .slice(timeLineIdx + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').trim())
      .filter((l) => l.length > 0);
    if (bodyLines.length === 0) continue;

    let fullText = bodyLines.join('\n');
    let speaker: string | undefined;
    const speakerMatch = /^([^:\n：]{1,16})[：:]\s*(.+)$/s.exec(fullText);
    if (speakerMatch) {
      speaker = speakerMatch[1].trim();
      fullText = speakerMatch[2].trim();
    }

    const startFrame = Math.max(0, Math.min(MAX_SUBTITLE_FRAME, Math.round(startSec * safeFps)));
    const rawEndFrame = Math.max(startFrame, Math.min(MAX_SUBTITLE_FRAME, Math.round(endSec * safeFps) - (endSec > startSec ? 1 : 0)));
    cues.push({
      id: `sub_${startFrame}_${cues.length}`,
      startFrame,
      endFrame: Math.max(startFrame, rawEndFrame),
      text: fullText,
      ...(speaker ? { speaker } : {}),
    });
  }

  return normalizeSubtitleCues(cues);
}

export function parseSrt(text: string, fps: number): SubtitleCue[] {
  return parseCueBlocks(text, fps, false);
}

export function parseVtt(text: string, fps: number): SubtitleCue[] {
  return parseCueBlocks(text, fps, true);
}

export function parseSubtitleContent(text: string, fps: number, fileName?: string): SubtitleCue[] {
  const clean = stripBomAndNormalize(text).trimStart();
  const isVtt = clean.startsWith('WEBVTT') || Boolean(fileName && /\.vtt$/i.test(fileName));
  return isVtt ? parseVtt(text, fps) : parseSrt(text, fps);
}

export function formatSrt(cues: ReadonlyArray<SubtitleCue>, fps: number, frameOffset = 0): string {
  const safeFps = Math.max(1, Math.min(120, Number.isFinite(fps) ? fps : 24));
  const sorted = normalizeSubtitleCues(cues);
  const blocks: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const startSec = Math.max(0, (c.startFrame + frameOffset) / safeFps);
    const endSec = Math.max(startSec + 1 / safeFps, (c.endFrame + 1 + frameOffset) / safeFps);
    const lineText = c.speaker ? `${c.speaker}: ${c.text}` : c.text;
    blocks.push(`${i + 1}\n${formatTimestamp(startSec, ',')} --> ${formatTimestamp(endSec, ',')}\n${lineText}`);
  }
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}

export function formatVtt(cues: ReadonlyArray<SubtitleCue>, fps: number, frameOffset = 0): string {
  const safeFps = Math.max(1, Math.min(120, Number.isFinite(fps) ? fps : 24));
  const sorted = normalizeSubtitleCues(cues);
  const blocks: string[] = ['WEBVTT'];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const startSec = Math.max(0, (c.startFrame + frameOffset) / safeFps);
    const endSec = Math.max(startSec + 1 / safeFps, (c.endFrame + 1 + frameOffset) / safeFps);
    const lineText = c.speaker ? `${c.speaker}: ${c.text}` : c.text;
    blocks.push(`${formatTimestamp(startSec, '.')} --> ${formatTimestamp(endSec, '.')}\n${lineText}`);
  }
  return blocks.join('\n\n') + '\n';
}

export function findActiveSubtitlesAtFrame(cues: ReadonlyArray<SubtitleCue>, frame: number): SubtitleCue[] {
  const f = Math.round(frame);
  return cues.filter((c) => f >= c.startFrame && f <= c.endFrame && c.text.trim().length > 0);
}

/** Shifts all subtitle cues by `deltaFrames` while clamping into valid timeline range. */
export function shiftSubtitleCues(cues: ReadonlyArray<SubtitleCue>, deltaFrames: number): SubtitleCue[] {
  const delta = Math.round(deltaFrames);
  if (!delta) return normalizeSubtitleCues(cues);
  return normalizeSubtitleCues(
    cues.map((c) => {
      const dur = Math.max(0, c.endFrame - c.startFrame);
      const nextStart = Math.max(0, Math.min(MAX_SUBTITLE_FRAME, c.startFrame + delta));
      return {
        ...c,
        startFrame: nextStart,
        endFrame: Math.max(nextStart, Math.min(MAX_SUBTITLE_FRAME, nextStart + dur)),
      };
    })
  );
}

/** Generates subtitle cues from non-empty storyboard cut dialogues using storyboard timing. */
export function buildSubtitlesFromStoryboard(doc: StoryboardDocument): SubtitleCue[] {
  const summary = computeStoryboardTiming(doc.cuts, doc.fps);
  const out: SubtitleCue[] = [];
  for (const entry of summary.entries) {
    const rawDialogue = (entry.cut.dialogue || '').trim();
    if (!rawDialogue) continue;
    let speaker: string | undefined;
    let text = rawDialogue;
    const m = /^([^:\n：]{1,16})[：:]\s*(.+)$/s.exec(rawDialogue);
    if (m) {
      speaker = m[1].trim();
      text = m[2].trim();
    }
    out.push({
      id: `sub_cut_${entry.cut.id}`,
      startFrame: entry.startFrame,
      endFrame: Math.max(entry.startFrame, entry.endFrame - 1),
      text,
      ...(speaker ? { speaker } : {}),
      cutId: entry.cut.id,
    });
  }
  return normalizeSubtitleCues(out);
}

/** Maps subtitle cues back into matching storyboard cuts' `dialogue` field by cutId or frame overlap. */
export function applySubtitlesToStoryboard(doc: StoryboardDocument, cues: ReadonlyArray<SubtitleCue>): StoryboardDocument {
  const summary = computeStoryboardTiming(doc.cuts, doc.fps);
  const sortedCues = normalizeSubtitleCues(cues);
  const updatedCuts = doc.cuts.map((cut) => {
    const entry = summary.entries.find((e) => e.cut.id === cut.id);
    if (!entry) return cut;
    const matched = sortedCues.filter((c) => {
      if (c.cutId && c.cutId === cut.id) return true;
      const overlapStart = Math.max(c.startFrame, entry.startFrame);
      const overlapEnd = Math.min(c.endFrame + 1, entry.endFrame);
      return overlapEnd > overlapStart;
    });
    if (matched.length === 0) return cut;
    const combined = matched
      .map((c) => (c.speaker ? `${c.speaker}: ${c.text}` : c.text))
      .join('\n');
    return { ...cut, dialogue: combined, updatedAt: Date.now() };
  });
  return { ...doc, cuts: updatedCuts, updatedAt: Date.now() };
}
