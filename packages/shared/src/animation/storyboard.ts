import type { TimelineLabel } from '../types/models';

export const STORYBOARD_MIN_ASPECT = 0.25;
export const STORYBOARD_MAX_ASPECT = 4.5;
export type StoryboardAspectMode = 'canvas' | 'preset' | 'ratio' | 'pixels';
export type StoryboardPdfImageFitMode = 'uniform' | 'perCut';

export interface StoryboardAspectSpec {
  mode: StoryboardAspectMode;
  width: number;
  height: number;
  presetId?: string;
  label?: string;
}

export interface StoryboardAspectPreset {
  id: string;
  width: number;
  height: number;
  mode: 'canvas' | 'preset';
}

export const STORYBOARD_ASPECT_PRESETS: readonly StoryboardAspectPreset[] = [
  { id: 'canvas', width: 16, height: 9, mode: 'canvas' },
  { id: '16:9', width: 16, height: 9, mode: 'preset' },
  { id: '21:9', width: 21, height: 9, mode: 'preset' },
  { id: '9:16', width: 9, height: 16, mode: 'preset' },
  { id: '4:3', width: 4, height: 3, mode: 'preset' },
  { id: '2.39:1', width: 2.39, height: 1, mode: 'preset' },
  { id: '2.35:1', width: 2.35, height: 1, mode: 'preset' },
  { id: '1.85:1', width: 1.85, height: 1, mode: 'preset' },
  { id: '1.66:1', width: 1.66, height: 1, mode: 'preset' },
  { id: '1:1', width: 1, height: 1, mode: 'preset' },
  { id: '4:5', width: 4, height: 5, mode: 'preset' },
];

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validAspect(value: unknown): value is number {
  return positive(value) && value >= STORYBOARD_MIN_ASPECT && value <= STORYBOARD_MAX_ASPECT;
}

export function clampStoryboardAspect(ratio: unknown, fallback = 16 / 9): number {
  const value = positive(ratio) ? ratio : positive(fallback) ? fallback : 16 / 9;
  return Math.max(STORYBOARD_MIN_ASPECT, Math.min(STORYBOARD_MAX_ASPECT, value));
}

export function normalizeStoryboardAspectSpec(raw: unknown): StoryboardAspectSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { mode, width, height, presetId, label } = raw as Record<string, unknown>;
  if (mode !== 'canvas' && mode !== 'preset' && mode !== 'ratio' && mode !== 'pixels') return undefined;
  if (!positive(width) || !positive(height) || !validAspect(width / height)) return undefined;
  const dimension = (n: number) => mode === 'pixels' ? Math.max(1, Math.min(32768, Math.round(n))) : n;
  const w = dimension(width), h = dimension(height);
  if (!validAspect(w / h)) return undefined;
  return {
    mode, width: w, height: h,
    ...(typeof presetId === 'string' && presetId.trim() ? { presetId: presetId.trim() } : {}),
    ...(typeof label === 'string' && label.trim() ? { label: label.trim() } : {}),
  };
}

export function resolveStoryboardAspect(
  spec: StoryboardAspectSpec | null | undefined, canvasWidth?: number, canvasHeight?: number,
): number {
  if ((!spec || spec.mode === 'canvas') && positive(canvasWidth) && positive(canvasHeight)) {
    return clampStoryboardAspect(canvasWidth / canvasHeight);
  }
  return clampStoryboardAspect(spec ? spec.width / spec.height : undefined);
}

export function formatStoryboardAspectLabel(spec: StoryboardAspectSpec, canvasLabel = 'Canvas'): string {
  const { mode, width, height } = spec;
  if (mode === 'canvas') return canvasLabel;
  if (mode === 'preset' && spec.presetId) return spec.presetId;
  if (mode === 'pixels') {
    return `${Math.round(width)}×${Math.round(height)} (${(width / height).toFixed(2).replace(/\.00$/, '')}:1)`;
  }
  return `${width}:${height}`;
}

export function storyboardAspectKey(spec: StoryboardAspectSpec): string {
  if (spec.mode === 'canvas') return 'canvas';
  if (spec.mode === 'pixels') return `pixels:${Math.round(spec.width)}x${Math.round(spec.height)}`;
  return `${spec.mode}:${formatStoryboardAspectLabel(spec)}`;
}

export function parseStoryboardAspectInput(input: string, preferredMode?: 'ratio' | 'pixels'): StoryboardAspectSpec | null {
  const match = /^(\d*\.?\d+)(?:\s*([:/xX×*])\s*(\d*\.?\d+))?$/.exec(input.trim());
  if (!match) return null;
  const [, w, separator, h] = match;
  const mode = separator && /[xX×*]/.test(separator) ? 'pixels'
    : !separator && !w.includes('.') ? preferredMode ?? 'ratio' : 'ratio';
  return normalizeStoryboardAspectSpec({ mode, width: Number(w), height: Number(h ?? 1) }) ?? null;
}

export const STORYBOARD_CAMERA_HINTS = [
  'FIX',
  'PAN',
  'TILT',
  'ZOOM_IN',
  'ZOOM_OUT',
  'TRACK',
  'DOLLY',
  'SHAKE',
  'CUSTOM',
] as const;

export type StoryboardCameraHint = (typeof STORYBOARD_CAMERA_HINTS)[number];

export const STORYBOARD_COLOR_TAGS = [
  '#EF4444',
  '#F59E0B',
  '#10B981',
  '#3B82F6',
  '#8B5CF6',
  '#EC4899',
  '#64748B',
] as const;

export interface StoryboardCut {
  id: string;
  /** Cut number, e.g. C001 */
  cutNumber: string;
  /** Scene number, e.g. S01 */
  sceneNumber: string;
  /** Short cut title */
  title: string;
  /** Thumbnail or mini-sketch data URL (PNG/JPEG/WebP) */
  thumbnailDataUrl?: string | null;
  captureAspect?: number;
  /** Duration in timeline frames (positive integer, clamped 1..6000) */
  durationFrames: number;
  /** Visual action & staging direction */
  actionNotes: string;
  /** Character dialogue */
  dialogue: string;
  /** Sound effects (SE) cues */
  sfxNotes: string;
  /** Special technical / VFX / compositing cues */
  specialTechNotes?: string;
  /** Music / BGM cues */
  musicNotes?: string;
  /** Camera movement hint tag */
  cameraHint: StoryboardCameraHint;
  /** Optional extra camera instruction */
  cameraDetail?: string;
  /** Optional hex color tag (#RRGGBB) */
  colorTag?: string | null;
  /** Last applied timeline start frame reference (0-based, optional) */
  timelineStartFrame?: number;
  updatedAt: number;
}

export interface StoryboardDocument {
  aspectSpec?: StoryboardAspectSpec;
  pdfImageFitMode?: StoryboardPdfImageFitMode;
  version: 1;
  fps: number;
  title?: string;
  cuts: StoryboardCut[];
  updatedAt: number;
}

export interface StoryboardCutTiming {
  cut: StoryboardCut;
  index: number;
  startFrame: number;
  endFrame: number;
  secondsPlusFrames: string;
}

export interface StoryboardTimingSummary {
  fps: number;
  totalFrames: number;
  totalSecondsPlusFrames: string;
  entries: StoryboardCutTiming[];
}

export interface StoryboardFilter {
  scene?: string;
  query?: string;
  colorTag?: string;
}

export interface StoryboardTimelinePlan {
  fps: number;
  totalFrames: number;
  labels: TimelineLabel[];
  clips: Array<{
    cutId: string;
    cutNumber: string;
    sceneNumber: string;
    title: string;
    startFrame: number;
    durationFrames: number;
    thumbnailDataUrl: string | null;
    colorTag: string | null;
    note: string;
  }>;
}

export const STORYBOARD_MAX_DURATION_FRAMES = 6000;
export const STORYBOARD_MIN_DURATION_FRAMES = 1;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function clampStoryboardFps(fps: unknown, fallback = 24): number {
  return clampInt(fps, 1, 120, fallback);
}

export function clampStoryboardDuration(frames: unknown, fallback = 24): number {
  return clampInt(frames, STORYBOARD_MIN_DURATION_FRAMES, STORYBOARD_MAX_DURATION_FRAMES, fallback);
}

/**
 * Formats a frame count as Japanese animation "seconds + frames" notation (e.g. 60f @ 24fps => "2+12").
 */
export function formatSecondsPlusFrames(frames: number, fps: number): string {
  const safeFps = clampStoryboardFps(fps, 24);
  const safeFrames = Math.max(0, Math.round(Number.isFinite(frames) ? frames : 0));
  const secs = Math.floor(safeFrames / safeFps);
  const rem = safeFrames % safeFps;
  return `${secs}+${String(rem).padStart(2, '0')}`;
}

/**
 * Parses "2+12", "2.5s", or raw frame integer "60" into a clamped frame count.
 */
export function parseSecondsPlusFrames(input: string, fps: number): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const safeFps = clampStoryboardFps(fps, 24);

  const plusMatch = /^(\d+)\s*\+\s*(\d+)$/.exec(trimmed);
  if (plusMatch) {
    const secs = Number(plusMatch[1]);
    const rem = Number(plusMatch[2]);
    const total = secs * safeFps + rem;
    return clampStoryboardDuration(total, 1);
  }

  const secMatch = /^(\d+(?:\.\d+)?)\s*s$/i.exec(trimmed);
  if (secMatch) {
    const total = Math.round(Number(secMatch[1]) * safeFps);
    return clampStoryboardDuration(total, 1);
  }

  if (/^\d+$/.test(trimmed)) {
    return clampStoryboardDuration(Number(trimmed), 1);
  }

  return null;
}

export function formatCutNumber(index: number, prefix = 'C', pad = 3): string {
  const safeIndex = Math.max(1, Math.floor(index) + 1);
  const safePrefix = (prefix || 'C').trim().slice(0, 8) || 'C';
  const safePad = Math.max(1, Math.min(5, Math.floor(pad)));
  return `${safePrefix}${String(safeIndex).padStart(safePad, '0')}`;
}

export function generateStoryboardCutId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `cut_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function isValidCameraHint(value: unknown): value is StoryboardCameraHint {
  return typeof value === 'string' && (STORYBOARD_CAMERA_HINTS as readonly string[]).includes(value);
}

export function sanitizeStoryboardDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function createStoryboardCut(
  partial: Partial<StoryboardCut> = {},
  index = 0,
  defaultFps = 24,
): StoryboardCut {
  const now = Date.now();
  const colorTag =
    typeof partial.colorTag === 'string' && HEX_COLOR_RE.test(partial.colorTag.trim())
      ? partial.colorTag.trim().toUpperCase()
      : null;
  const safeFps = clampStoryboardFps(defaultFps, 24);
  return {
    id: typeof partial.id === 'string' && partial.id.trim() ? partial.id.trim() : generateStoryboardCutId(),
    cutNumber:
      typeof partial.cutNumber === 'string' && partial.cutNumber.trim()
        ? partial.cutNumber.trim().slice(0, 24)
        : formatCutNumber(index),
    sceneNumber:
      typeof partial.sceneNumber === 'string' && partial.sceneNumber.trim()
        ? partial.sceneNumber.trim().slice(0, 24)
        : 'S01',
    title: typeof partial.title === 'string' ? partial.title.slice(0, 120) : '',
    thumbnailDataUrl: sanitizeStoryboardDataUrl(partial.thumbnailDataUrl),
    ...(validAspect(partial.captureAspect) ? { captureAspect: partial.captureAspect } : {}),
    durationFrames: clampStoryboardDuration(partial.durationFrames, safeFps * 2),
    actionNotes: typeof partial.actionNotes === 'string' ? partial.actionNotes.slice(0, 1000) : '',
    dialogue: typeof partial.dialogue === 'string' ? partial.dialogue.slice(0, 1000) : '',
    sfxNotes: typeof partial.sfxNotes === 'string' ? partial.sfxNotes.slice(0, 500) : '',
    specialTechNotes: typeof partial.specialTechNotes === 'string' ? partial.specialTechNotes.slice(0, 500) : '',
    musicNotes: typeof partial.musicNotes === 'string' ? partial.musicNotes.slice(0, 500) : '',
    cameraHint: isValidCameraHint(partial.cameraHint) ? partial.cameraHint : 'FIX',
    cameraDetail:
      typeof partial.cameraDetail === 'string' && partial.cameraDetail.trim()
        ? partial.cameraDetail.trim().slice(0, 120)
        : undefined,
    colorTag,
    ...(typeof partial.timelineStartFrame === 'number' && Number.isFinite(partial.timelineStartFrame)
      ? { timelineStartFrame: Math.max(0, Math.round(partial.timelineStartFrame)) }
      : {}),
    updatedAt: typeof partial.updatedAt === 'number' && Number.isFinite(partial.updatedAt) ? partial.updatedAt : now,
  };
}

export function createEmptyStoryboard(fps = 24, title = ''): StoryboardDocument {
  const safeFps = clampStoryboardFps(fps, 24);
  return {
    version: 1,
    fps: safeFps,
    ...(title.trim() ? { title: title.trim().slice(0, 120) } : {}),
    cuts: [],
    updatedAt: Date.now(),
  };
}

/**
 * Safely normalizes an unknown JSON payload into a valid StoryboardDocument.
 * Returns null if the input is missing/invalid (ensuring legacy .lumina projects load cleanly).
 */
export function normalizeStoryboardDocument(
  raw: unknown,
  fallbackFps = 24,
): StoryboardDocument | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.cuts)) return null;

  const fps = clampStoryboardFps(obj.fps, fallbackFps);
  const aspectSpec = normalizeStoryboardAspectSpec(obj.aspectSpec);
  const seenIds = new Set<string>();
  const cuts: StoryboardCut[] = [];
  for (let i = 0; i < obj.cuts.length; i++) {
    const item = obj.cuts[i];
    if (!item || typeof item !== 'object') continue;
    const cut = createStoryboardCut(item as Partial<StoryboardCut>, cuts.length, fps);
    if (seenIds.has(cut.id)) {
      cut.id = generateStoryboardCutId();
    }
    seenIds.add(cut.id);
    cuts.push(cut);
  }

  return {
    version: 1,
    fps,
    ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim().slice(0, 120) } : {}),
    ...(aspectSpec ? { aspectSpec } : {}),
    ...(obj.pdfImageFitMode === 'uniform' || obj.pdfImageFitMode === 'perCut'
      ? { pdfImageFitMode: obj.pdfImageFitMode } : {}),
    cuts,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  };
}

export function insertStoryboardCut(
  doc: StoryboardDocument,
  partial: Partial<StoryboardCut> = {},
  atIndex?: number,
): { doc: StoryboardDocument; cut: StoryboardCut } {
  const targetIndex =
    atIndex === undefined
      ? doc.cuts.length
      : Math.max(0, Math.min(doc.cuts.length, Math.floor(atIndex)));
  const prevCut = targetIndex > 0 ? doc.cuts[targetIndex - 1] : doc.cuts[0];
  const cut = createStoryboardCut(
    {
      sceneNumber: prevCut?.sceneNumber ?? 'S01',
      durationFrames: doc.fps * 2,
      ...partial,
    },
    targetIndex,
    doc.fps,
  );
  const cuts = [...doc.cuts.slice(0, targetIndex), cut, ...doc.cuts.slice(targetIndex)];
  return {
    cut,
    doc: {
      ...doc,
      cuts,
      updatedAt: Date.now(),
    },
  };
}

export function updateStoryboardCut(
  doc: StoryboardDocument,
  cutId: string,
  patch: Partial<Omit<StoryboardCut, 'id'>>,
): StoryboardDocument {
  let changed = false;
  const cuts = doc.cuts.map((cut, index) => {
    if (cut.id !== cutId) return cut;
    changed = true;
    return createStoryboardCut({ ...cut, ...patch, id: cut.id, updatedAt: Date.now() }, index, doc.fps);
  });
  if (!changed) return doc;
  return { ...doc, cuts, updatedAt: Date.now() };
}

export function duplicateStoryboardCut(
  doc: StoryboardDocument,
  cutId: string,
): { doc: StoryboardDocument; cut: StoryboardCut | null } {
  const idx = doc.cuts.findIndex((c) => c.id === cutId);
  if (idx < 0) return { doc, cut: null };
  const source = doc.cuts[idx];
  const copy = createStoryboardCut(
    {
      ...source,
      id: generateStoryboardCutId(),
      cutNumber: `${source.cutNumber}B`,
      updatedAt: Date.now(),
    },
    idx + 1,
    doc.fps,
  );
  const cuts = [...doc.cuts.slice(0, idx + 1), copy, ...doc.cuts.slice(idx + 1)];
  return {
    cut: copy,
    doc: { ...doc, cuts, updatedAt: Date.now() },
  };
}

export function deleteStoryboardCut(doc: StoryboardDocument, cutId: string): StoryboardDocument {
  const cuts = doc.cuts.filter((c) => c.id !== cutId);
  if (cuts.length === doc.cuts.length) return doc;
  return { ...doc, cuts, updatedAt: Date.now() };
}

export function reorderStoryboardCuts(
  doc: StoryboardDocument,
  fromIndex: number,
  toIndex: number,
): StoryboardDocument {
  const len = doc.cuts.length;
  if (len <= 1) return doc;
  const from = Math.max(0, Math.min(len - 1, Math.floor(fromIndex)));
  const to = Math.max(0, Math.min(len - 1, Math.floor(toIndex)));
  if (from === to) return doc;
  const cuts = [...doc.cuts];
  const [moved] = cuts.splice(from, 1);
  cuts.splice(to, 0, moved);
  return { ...doc, cuts, updatedAt: Date.now() };
}

export function renumberStoryboardCuts(
  doc: StoryboardDocument,
  prefix = 'C',
  pad = 3,
): StoryboardDocument {
  const now = Date.now();
  const cuts = doc.cuts.map((cut, index) => ({
    ...cut,
    cutNumber: formatCutNumber(index, prefix, pad),
    updatedAt: now,
  }));
  return { ...doc, cuts, updatedAt: now };
}

export function listStoryboardScenes(cuts: ReadonlyArray<StoryboardCut>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cut of cuts) {
    const s = cut.sceneNumber.trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export function filterStoryboardCuts(
  cuts: ReadonlyArray<StoryboardCut>,
  filter: StoryboardFilter,
): StoryboardCut[] {
  const scene = filter.scene?.trim();
  const colorTag = filter.colorTag?.trim().toUpperCase();
  const query = filter.query?.trim().toLowerCase();

  return cuts.filter((cut) => {
    if (scene && scene !== 'ALL' && cut.sceneNumber.trim() !== scene) return false;
    if (colorTag && colorTag !== 'ALL' && (cut.colorTag?.toUpperCase() ?? '') !== colorTag) return false;
    if (query) {
      const hay = [
        cut.cutNumber,
        cut.sceneNumber,
        cut.title,
        cut.actionNotes,
        cut.dialogue,
        cut.sfxNotes,
        cut.specialTechNotes ?? '',
        cut.musicNotes ?? '',
        cut.cameraHint,
        cut.cameraDetail ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

export function computeStoryboardTiming(
  cuts: ReadonlyArray<StoryboardCut>,
  fps: number,
): StoryboardTimingSummary {
  const safeFps = clampStoryboardFps(fps, 24);
  let cursor = 0;
  const entries: StoryboardCutTiming[] = cuts.map((cut, index) => {
    const duration = clampStoryboardDuration(cut.durationFrames, safeFps);
    const startFrame = cursor;
    const endFrame = cursor + duration;
    cursor = endFrame;
    return {
      cut,
      index,
      startFrame,
      endFrame,
      secondsPlusFrames: formatSecondsPlusFrames(duration, safeFps),
    };
  });
  return {
    fps: safeFps,
    totalFrames: cursor,
    totalSecondsPlusFrames: formatSecondsPlusFrames(cursor, safeFps),
    entries,
  };
}

/** End frames and seconds are exclusive. Longer audio holds the last image. */
export function planAnimaticPlayback(doc: StoryboardDocument, audioDurationFrames = 0) {
  const { fps, entries, totalFrames: pictureFrames } = computeStoryboardTiming(doc.cuts, doc.fps);
  const audioFrames = Number.isSafeInteger(audioDurationFrames) ? Math.max(0, audioDurationFrames) : 0;
  const totalFrames = Math.max(pictureFrames, audioFrames);
  const cuts = entries.map(({ cut, index, startFrame, endFrame }) => ({
    cut, index, cutId: cut.id, startFrame, endFrame,
    startSeconds: startFrame / fps, endSeconds: endFrame / fps,
  }));
  const markers = cuts.map(({ cut, startFrame, startSeconds }) => ({
    frame: startFrame, seconds: startSeconds, cutId: cut.id, cameraHint: cut.cameraHint,
    cameraDetail: cut.cameraDetail, cutNumber: cut.cutNumber,
  }));
  return { fps, cuts, markers, pictureFrames, audioFrames, totalFrames, totalSeconds: totalFrames / fps };
}

export function planStoryboardToMultiShotProject(doc: StoryboardDocument) {
  const { fps, cuts, totalFrames } = planAnimaticPlayback(doc);
  const shots = cuts.map(({ cut, index, startFrame, endFrame }) => {
    const number = cut.cutNumber.trim() || formatCutNumber(index);
    const notes = [cut.actionNotes, cut.dialogue, cut.sfxNotes, cut.musicNotes,
      cut.specialTechNotes, cut.cameraDetail].filter(Boolean).join('\n');
    return {
      cutId: cut.id, name: [number, cut.title.trim()].filter(Boolean).join(' '),
      sceneNumber: cut.sceneNumber, startFrame, durationFrames: endFrame - startFrame, fps, notes,
      cameraHint: cut.cameraHint,
      shot: { storyboardCutId: cut.id, number, color: cut.colorTag ?? null, note: notes },
      background: cut.thumbnailDataUrl ? {
        dataUrl: cut.thumbnailDataUrl, aspect: cut.captureAspect, fit: 'contain' as const,
      } : null,
    };
  });
  return { title: doc.title ?? '', fps, totalFrames, shots };
}

export function findCutAtFrame(
  cuts: ReadonlyArray<StoryboardCut>,
  frame: number,
  fps = 24,
): StoryboardCutTiming | null {
  if (cuts.length === 0) return null;
  const timing = computeStoryboardTiming(cuts, fps);
  const clamped = Math.max(0, Math.min(Math.max(0, timing.totalFrames - 1), Math.floor(frame)));
  for (const entry of timing.entries) {
    if (clamped >= entry.startFrame && clamped < entry.endFrame) {
      return entry;
    }
  }
  return timing.entries[timing.entries.length - 1] ?? null;
}

/**
 * Generates deterministic Timeline Shot Markers and cel clip specs from a StoryboardDocument.
 */
export function planApplyStoryboardToTimeline(doc: StoryboardDocument): StoryboardTimelinePlan {
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  const labels: TimelineLabel[] = [];
  const clips: StoryboardTimelinePlan['clips'] = [];

  for (const entry of timing.entries) {
    const { cut, startFrame } = entry;
    const labelText = [cut.cutNumber, cut.title.trim()].filter(Boolean).join(' ').slice(0, 32) || cut.cutNumber;
    labels.push({
      frame: startFrame,
      text: labelText,
    });
    const noteParts = [cut.sceneNumber, cut.cameraHint !== 'FIX' ? cut.cameraHint : '', cut.actionNotes.trim()]
      .filter(Boolean)
      .join(' · ');
    clips.push({
      cutId: cut.id,
      cutNumber: cut.cutNumber,
      sceneNumber: cut.sceneNumber,
      title: cut.title,
      startFrame,
      durationFrames: cut.durationFrames,
      thumbnailDataUrl: cut.thumbnailDataUrl ?? null,
      colorTag: cut.colorTag ?? null,
      note: noteParts.slice(0, 120),
    });
  }

  return {
    fps: timing.fps,
    totalFrames: timing.totalFrames,
    labels,
    clips,
  };
}

function escapeCsvCell(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const safe = /^[=+\-@\t]/.test(normalized) ? `'${normalized}` : normalized;
  if (/[",\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export interface StoryboardCsvHeaders {
  cutNumber: string;
  sceneNumber: string;
  title: string;
  startFrame: string;
  endFrame: string;
  durationFrames: string;
  timecode: string;
  camera: string;
  action: string;
  specialTech: string;
  dialogue: string;
  sfx: string;
  music: string;
  colorTag: string;
}

const DEFAULT_CSV_HEADERS: StoryboardCsvHeaders = {
  cutNumber: 'Cut',
  sceneNumber: 'Scene',
  title: 'Title',
  startFrame: 'Start Frame',
  endFrame: 'End Frame',
  durationFrames: 'Frames',
  timecode: 'Time (s+f)',
  camera: 'Camera',
  action: 'Action / Visual',
  specialTech: 'Special Tech / VFX',
  dialogue: 'Dialogue',
  sfx: 'SFX (SE)',
  music: 'Music (BGM)',
  colorTag: 'Color Tag',
};

/**
 * Exports a UTF-8 CSV (with BOM optional) storyboard / X-sheet schedule.
 */
export function buildStoryboardCsv(
  doc: StoryboardDocument,
  options?: { headers?: Partial<StoryboardCsvHeaders>; includeBom?: boolean },
): string {
  const headers: StoryboardCsvHeaders = { ...DEFAULT_CSV_HEADERS, ...options?.headers };
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  const rows: string[][] = [
    [
      headers.cutNumber,
      headers.sceneNumber,
      headers.title,
      headers.startFrame,
      headers.endFrame,
      headers.durationFrames,
      headers.timecode,
      headers.camera,
      headers.action,
      headers.specialTech,
      headers.dialogue,
      headers.sfx,
      headers.music,
      headers.colorTag,
    ],
  ];

  for (const entry of timing.entries) {
    const c = entry.cut;
    const cameraText = c.cameraDetail ? `${c.cameraHint} (${c.cameraDetail})` : c.cameraHint;
    rows.push([
      c.cutNumber,
      c.sceneNumber,
      c.title,
      String(entry.startFrame + 1),
      String(entry.endFrame),
      String(c.durationFrames),
      entry.secondsPlusFrames,
      cameraText,
      c.actionNotes,
      c.specialTechNotes ?? '',
      c.dialogue,
      c.sfxNotes,
      c.musicNotes ?? '',
      c.colorTag ?? '',
    ]);
  }

  const csvBody = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  return options?.includeBom === false ? csvBody : `\uFEFF${csvBody}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface StoryboardPrintLabels {
  documentTitle?: string;
  cutCol?: string;
  pictureCol?: string;
  actionCol?: string;
  dialogueCol?: string;
  specialTechCol?: string;
  audioCol?: string;
  timeCol?: string;
  fpsLabel?: string;
  totalLabel?: string;
  sfxPrefix?: string;
  musicPrefix?: string;
  noImage?: string;
}

/**
 * Generates a print-ready Japanese-style Storyboard HTML document (suitable for printing / Save as PDF).
 */
export function buildStoryboardPrintableHtml(
  doc: StoryboardDocument,
  labels: StoryboardPrintLabels = {},
): string {
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  const title = labels.documentTitle || doc.title || 'Lumina Drift Storyboard';
  const cutCol = labels.cutCol || 'CUT';
  const pictureCol = labels.pictureCol || 'PICTURE';
  const actionCol = labels.actionCol || 'ACTION / CAMERA';
  const dialogueCol = labels.dialogueCol || 'DIALOGUE';
  const specialTechCol = labels.specialTechCol || 'SPECIAL TECH';
  const audioCol = labels.audioCol || 'AUDIO (SE/BGM)';
  const timeCol = labels.timeCol || 'TIME';
  const fpsLabel = labels.fpsLabel || 'FPS';
  const totalLabel = labels.totalLabel || 'TOTAL';
  const sfxPrefix = labels.sfxPrefix || 'SE';
  const musicPrefix = labels.musicPrefix || 'BGM';
  const noImage = labels.noImage || 'No Sketch';

  const rowsHtml = timing.entries
    .map((entry) => {
      const c = entry.cut;
      const safeThumb = sanitizeStoryboardDataUrl(c.thumbnailDataUrl);
      const badgeStyle = c.colorTag ? `border-left: 5px solid ${escapeHtml(c.colorTag)};` : '';
      const camText = c.cameraDetail ? `${c.cameraHint} · ${c.cameraDetail}` : c.cameraHint;
      const thumbHtml = safeThumb
        ? `<img src="${safeThumb}" alt="${escapeHtml(c.cutNumber)}" />`
        : `<div class="placeholder">${escapeHtml(noImage)}</div>`;
      const techText = (c.specialTechNotes ?? '').trim();
      const sfxText = c.sfxNotes.trim();
      const musicText = (c.musicNotes ?? '').trim();
      const audioParts: string[] = [];
      if (sfxText) {
        audioParts.push(`<div class="audio-item"><strong>${escapeHtml(sfxPrefix)}:</strong> ${escapeHtml(sfxText).replace(/\n/g, '<br/>')}</div>`);
      }
      if (musicText) {
        audioParts.push(`<div class="audio-item music"><strong>${escapeHtml(musicPrefix)}:</strong> ${escapeHtml(musicText).replace(/\n/g, '<br/>')}</div>`);
      }
      const audioHtml = audioParts.length > 0 ? audioParts.join('') : '—';
      return `
      <tr class="cut-row">
        <td class="col-cut" style="${badgeStyle}">
          <div class="cut-num">${escapeHtml(c.cutNumber)}</div>
          <div class="scene-num">${escapeHtml(c.sceneNumber)}</div>
          ${c.title ? `<div class="cut-title">${escapeHtml(c.title)}</div>` : ''}
        </td>
        <td class="col-pic">${thumbHtml}</td>
        <td class="col-action">
          <div class="cam-badge">${escapeHtml(camText)}</div>
          <div class="notes">${escapeHtml(c.actionNotes || '—').replace(/\n/g, '<br/>')}</div>
        </td>
        <td class="col-dialogue">
          <div class="dialogue">${escapeHtml(c.dialogue || '—').replace(/\n/g, '<br/>')}</div>
        </td>
        <td class="col-tech">
          <div class="notes tech">${escapeHtml(techText || '—').replace(/\n/g, '<br/>')}</div>
        </td>
        <td class="col-audio">
          ${audioHtml}
        </td>
        <td class="col-time">
          <div class="time-main">${escapeHtml(entry.secondsPlusFrames)}</div>
          <div class="time-sub">${c.durationFrames}f</div>
          <div class="time-range">F${entry.startFrame + 1}–${entry.endFrame}</div>
        </td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Noto Sans TC", "Noto Sans JP", "Segoe UI", sans-serif; color: #111827; margin: 0; padding: 14px; background: #ffffff; }
  .header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #111827; padding-bottom: 8px; margin-bottom: 12px; }
  .header h1 { font-size: 18px; margin: 0; }
  .header .meta { font-size: 12px; color: #374151; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #374151; padding: 5px 6px; vertical-align: top; font-size: 11px; }
  th { background: #f3f4f6; text-align: left; font-weight: 700; font-size: 10px; letter-spacing: 0.03em; }
  .cut-row { break-inside: avoid; page-break-inside: avoid; }
  .col-cut { width: 8%; }
  .col-pic { width: 25%; text-align: center; }
  .col-pic img { max-width: 100%; max-height: 110px; object-fit: contain; display: block; margin: 0 auto; border: 1px solid #d1d5db; background: #f9fafb; }
  .col-pic .placeholder { height: 84px; display: flex; align-items: center; justify-content: center; background: #f9fafb; border: 1px dashed #d1d5db; color: #9ca3af; font-size: 10px; }
  .col-action { width: 19%; }
  .col-dialogue { width: 14%; }
  .col-tech { width: 13%; }
  .col-audio { width: 13%; }
  .col-time { width: 8%; text-align: center; font-variant-numeric: tabular-nums; }
  .cut-num { font-size: 13px; font-weight: 700; }
  .scene-num { font-size: 10px; color: #4b5563; margin-top: 2px; }
  .cut-title { font-size: 10px; color: #111827; margin-top: 4px; word-break: break-word; }
  .cam-badge { display: inline-block; font-size: 9px; font-weight: 700; padding: 1px 5px; border-radius: 4px; background: #e0e7ff; color: #3730a3; margin-bottom: 4px; }
  .notes, .dialogue { white-space: pre-wrap; word-break: break-word; line-height: 1.45; }
  .tech { color: #4c1d95; }
  .audio-item { line-height: 1.4; word-break: break-word; font-size: 10.5px; color: #1f2937; }
  .audio-item.music { margin-top: 5px; padding-top: 4px; border-top: 1px dashed #d1d5db; color: #0f766e; }
  .time-main { font-size: 13px; font-weight: 700; }
  .time-sub { font-size: 10px; color: #4b5563; margin-top: 2px; }
  .time-range { font-size: 9px; color: #6b7280; margin-top: 2px; }
  @media print {
    body { padding: 0; }
  }
</style>
</head>
<body>
  <div class="header">
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">${escapeHtml(fpsLabel)}: ${timing.fps} &nbsp;|&nbsp; ${escapeHtml(totalLabel)}: ${escapeHtml(timing.totalSecondsPlusFrames)} (${timing.totalFrames}f, ${timing.entries.length} cuts)</div>
  </div>
  <table>
    <thead>
      <tr>
        <th class="col-cut">${escapeHtml(cutCol)}</th>
        <th class="col-pic">${escapeHtml(pictureCol)}</th>
        <th class="col-action">${escapeHtml(actionCol)}</th>
        <th class="col-dialogue">${escapeHtml(dialogueCol)}</th>
        <th class="col-tech">${escapeHtml(specialTechCol)}</th>
        <th class="col-audio">${escapeHtml(audioCol)}</th>
        <th class="col-time">${escapeHtml(timeCol)}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
}
