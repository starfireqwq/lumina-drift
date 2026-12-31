import {
  AdjustmentKey,
  LayerAdjustment,
  LayerMeta,
  evaluateAdjustmentKeys,
  Affine2D,
  CameraFrameMeta,
  CameraPerspectiveConfig,
  CelMark,
  CelSpacing,
  DEFAULT_MULTIPLANE_FOCAL_LENGTH,
  DeformAnimMeta,
  IDENTITY_AFFINE,
  MotionBlurMeta,
  SkeletonRigMeta,
  TimelineLabel,
  TransformKeyframe,
  composeMultiplaneTransform,
  computeDeformedMeshPositions,
  computeDepthBlurRadius,
  computeLayerMotionVector,
  computeMultiplaneTransform,
  deformStateSignature,
  deformSkinnedMesh,
  evaluateCameraFrame,
  evaluateRigPoseAt,
  sortBoundLayerIdsByRigZOrder,
  evaluateTransformKeyframes,
  findCameraLayer,
  multiplyAffine,
  normalizeCelSpacing,
  resolveEffectiveMotionBlurMeta,
  resolveGhostFrames,
  resolveLayerDepthZ,
  rigStateSignature,
  transformToAffineMatrix,
} from '@atelier/shared';
import { getCachedDeformMesh } from './deformMeshAttachments';
import { getCachedRigSkin } from './rigSkinAttachments';
import type { RenderDeformPayload, RenderGhostCopy, RenderMotionBlurPayload } from './deformRender';
import { timelineFps, videoAt, videoOf } from './video/videoLayer';
import { loadRamProxyEnabled, saveRamProxyEnabled } from './AnimationFrameCache';

/**
 * CSP-style animation. An animation folder is a track; each child layer is an entry on it (a cel,
 * possibly a folder of layers) that stays on screen for `meta.cel.hold` timeline frames. An entry
 * with `meta.cel.ref` reuses another cel of the same folder (it is an empty group, so it costs no
 * textures). Every animation folder plays on the same clock, so several painters can each draw
 * their own track (or add cels to a shared folder) and see one animation.
 */

export { planAutoBreakInstance, planRecomputeExposure, loadAutoBreakInstance, saveAutoBreakInstance } from './celInstanceOps';

export interface CelEntry {
  /** The entry's layer id */
  id: string;
  label: string;
  /** Timeline frames it stays on screen (1 = one frame) */
  hold: number;
  /** The last cel of a `holdLast` track: past its hold it stays on screen to the end of the timeline */
  open?: boolean;
  /** Entries as shown on a timeline (shownEntries): the hold kept in the file, where `hold` runs to the end */
  ownHold?: number;
  /** Empty frames before this cel starts (shifts this clip/folder on the timeline) */
  gapBefore?: number;
  /** Explicit CSP-style clip split boundary before this cel */
  clipBreak?: boolean;
  /** A reused cel: the layer it shows ('' = nothing: a blank frame, or its cel was deleted) */
  ref?: string;
  /** A blank frame put on the timeline on purpose (meta.cel.ref = ''), not a reuse of a deleted cel */
  blank?: boolean;
  /** Key drawing (○) or inbetween (●) badge */
  mark?: CelMark;
  /** Optional short memo for this cel */
  note?: string;
  /** On a key: the spacing chart of the in-betweens after it */
  spacing?: CelSpacing;
  ownerId: string | null;
  isGroup: boolean;
}

export interface AnimationClip {
  clipIndex: number;
  startIndex: number;
  endIndex: number;
  startFrame: number;
  endFrame: number;
  firstEntryId: string;
  entryIds: string[];
}

export interface ClipMoveUpdate {
  entryId: string;
  gapBefore: number;
  ensureClipBreak?: boolean;
}

export type SplitClipPlan =
  | { kind: 'mark_break'; entryId: string }
  | {
      kind: 'split_entry';
      entryId: string;
      keepHold: number;
      rightHold: number;
      refTargetId: string;
      refName: string;
      blank: boolean;
      insertAfterId: string;
    };

export interface MergeClipPlan {
  rightFirstEntryId: string;
  /** If set, absorb the right entry into leftLast and delete the redundant right ref entry */
  absorbIntoPrevEntryId?: string;
  newPrevHold?: number;
  removeRightEntryId?: string;
}

export interface ClipTrimEntryUpdate {
  entryId: string;
  hold?: number;
  gapBefore?: number;
  ensureClipBreak?: boolean;
}

export interface ClipTrimPlan {
  clampedDelta: number;
  entryUpdates: ClipTrimEntryUpdate[];
}

export interface XSheetCell {
  folderId: string;
  kind: 'start' | 'hold' | 'blank' | 'empty';
  entryId: string | null;
  label: string;
  mark?: CelMark;
  note?: string;
  /** An in-between's place between its keys (0 to 1), from the spacing chart */
  stop?: number;
  isRef: boolean;
  hold: number;
}

export interface XSheetRow {
  frame: number;
  frameNumber: number;
  secFrame: string;
  isSecondBoundary: boolean;
  markerText: string | null;
  cells: XSheetCell[];
}

export interface AnimationTrack {
  folderId: string;
  name: string;
  ownerId: string | null;
  shared: boolean;
  entries: CelEntry[];
  /** Shared timeline frame labels stored on the folder's meta.animation.labels */
  labels?: TimelineLabel[];
  /** Effective folder palette color tag (synced with layer panel paletteColor) */
  paletteColor?: string | null;
}

/**
 * How onion skin draws the neighbouring drawings: one flat colour (`tint`), the colour shaded by the
 * drawing's own lights and darks (`shade`), or the drawing as it is, only fainter (`original`)
 */
export type OnionMode = 'tint' | 'shade' | 'original';
export const ONION_MODES: readonly OnionMode[] = ['tint', 'shade', 'original'];

export interface OnionSkinConfig {
  enabled: boolean;
  prevColor: string;
  nextColor: string;
  opacity: number; // 0.05 to 0.9
  prevFramesCount: number; // 0 to MAX_ONION
  nextFramesCount: number;
  /** Missing = 'tint' (settings saved before there was a choice) */
  mode?: OnionMode;
  /** A3: only key drawings (cels marked ○) count as onion skin; a track with no ○ marks shows every drawing */
  keysOnly?: boolean;
  /**
   * Each neighbouring drawing's own strength, 0–1 (index 0 = the nearest drawing). Missing (or shorter
   * than the count) = the even fade (1, 0.8, 0.6… of 5); 0 hides that one drawing
   */
  prevFades?: number[];
  nextFades?: number[];
}

/** Strength of the onion drawing `distance` steps away (1 = nearest) out of `count` */
export const onionFadeAt = (fades: readonly number[] | undefined, distance: number, count: number): number => {
  const own = fades?.[distance - 1];
  if (typeof own === 'number' && Number.isFinite(own)) return Math.max(0, Math.min(1, own));
  return count > 0 ? 1 - (distance - 1) / count : 1;
};

const sameFades = (a?: readonly number[], b?: readonly number[]) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));

/** Two onion skin settings show the same thing (lets a React state keep its old object) */
export const sameOnionConfig = (a: OnionSkinConfig, b: OnionSkinConfig): boolean =>
  a.enabled === b.enabled && a.prevFramesCount === b.prevFramesCount && a.nextFramesCount === b.nextFramesCount &&
  a.opacity === b.opacity && a.prevColor === b.prevColor && a.nextColor === b.nextColor && a.mode === b.mode &&
  Boolean(a.keysOnly) === Boolean(b.keysOnly) && sameFades(a.prevFades, b.prevFades) && sameFades(a.nextFades, b.nextFades);

/** The even fade written out, one value per drawing (what the per-drawing sliders start from) */
export const evenOnionFades = (count: number): number[] =>
  Array.from({ length: Math.max(0, Math.min(MAX_ONION, count)) }, (_, i) => Math.round((1 - i / Math.max(1, count)) * 100) / 100);

/** Longest timeline that can be set (250 s at 24 FPS) */
export const MAX_TIMELINE_FRAMES = 6000;
/** A cel can stay on screen for the whole timeline */
export const MAX_HOLD = MAX_TIMELINE_FRAMES;
export const MAX_ONION = 10;
/** Max frames to each side when flipbooking (hold-to-flip) */
export const MAX_FLIP_SPAN = 5;
/** Frames past the end of the longest track that the playhead can be put on (to place cels there) */
export const TIMELINE_SLACK = 24;
/** Layer name of a blank frame (the timeline draws it as ×) */
export const BLANK_CEL_NAME = '×';

type AnimLayer = {
  id: string;
  parentId: string | null;
  layerType: string;
  sortOrder: number;
  isVisible: boolean;
  opacity: number;
  name?: string;
  ownerId?: string | null;
  meta?: {
    paletteColor?: string | null;
    animation?: { fps?: number; shared?: boolean; length?: number; labels?: TimelineLabel[] } | unknown;
    cel?: { unassigned?: boolean; hold?: number; ref?: string; mark?: CelMark; note?: string; gapBefore?: number; clipBreak?: boolean; end?: number; spacing?: CelSpacing };
    keyframes?: TransformKeyframe[];
    deformAnim?: DeformAnimMeta | null;
    vectorShapeKeys?: import('@atelier/shared').VectorShapeKey[];
    rig?: SkeletonRigMeta | null;
    motionBlur?: MotionBlurMeta | null;
    depth?: { z?: number };
    camera?: CameraFrameMeta;
    audio?: unknown;
    subtitle?: unknown;
    adjustment?: LayerAdjustment;
    adjustmentKeys?: AdjustmentKey[];
  } | null;
};

/** Sanitize and sort timeline labels by frame (deduplicating same frame, last wins) */
export function normalizeTimelineLabels(list: ReadonlyArray<TimelineLabel> | undefined | null): TimelineLabel[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const byFrame = new Map<number, string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const frame = Math.round(Number(item.frame));
    if (!Number.isFinite(frame) || frame < 0 || frame >= MAX_TIMELINE_FRAMES) continue;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 40) : '';
    if (!text) continue;
    byFrame.set(frame, text);
  }
  return [...byFrame.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([frame, text]) => ({ frame, text }));
}

export function upsertTimelineLabel(
  list: ReadonlyArray<TimelineLabel> | undefined | null,
  frame: number,
  text: string,
): TimelineLabel[] {
  const f = Math.max(0, Math.min(MAX_TIMELINE_FRAMES - 1, Math.round(frame)));
  const cleaned = text.trim().slice(0, 40);
  const rest = normalizeTimelineLabels(list).filter((l) => l.frame !== f);
  if (!cleaned) return rest;
  return normalizeTimelineLabels([...rest, { frame: f, text: cleaned }]);
}

export function removeTimelineLabel(
  list: ReadonlyArray<TimelineLabel> | undefined | null,
  frame: number,
): TimelineLabel[] {
  const f = Math.round(frame);
  return normalizeTimelineLabels(list).filter((l) => l.frame !== f);
}

export interface RepeatCelPlanItem {
  /** '' for blank frame, otherwise the real cel layer id to reference */
  ref: string;
  hold: number;
  blank?: boolean;
  /** Display name for the created ref group layer */
  name: string;
}

export interface RepeatCelPlan {
  items: RepeatCelPlanItem[];
  /** Total timeline frames covered by the original selected run plus all repeated items */
  totalFrames: number;
  /** Number of extra frames added by the repeated items */
  addedFrames: number;
  /** Whether the plan was capped by maxItems */
  capped: boolean;
}

export const MAX_REPEAT_CREATED_ITEMS = 200;

/**
 * Computes the extra ref/blank entries needed to repeat a selected sequence of cels.
 * - mode 'count': total cycles including the original selection (e.g. 4 cels × count 3 = 12 frames, adding 2 cycles = 8 items).
 * - mode 'toEnd': repeats until `targetEndFrame` (timeline length), trimming the last item's hold if needed.
 */
export function planRepeatCels(
  allEntries: ReadonlyArray<CelEntry>,
  selectedIds: ReadonlyArray<string>,
  opts: { mode: 'count' | 'toEnd'; count?: number; targetEndFrame?: number; maxItems?: number },
): RepeatCelPlan {
  const idSet = new Set(selectedIds);
  const picked: Array<{ entry: CelEntry; index: number }> = [];
  allEntries.forEach((entry, index) => {
    if (idSet.has(entry.id)) picked.push({ entry, index });
  });
  if (picked.length === 0) return { items: [], totalFrames: 0, addedFrames: 0, capped: false };

  const byId = new Map(allEntries.map((e) => [e.id, e]));
  const template = picked.map(({ entry }) => {
    const targetId = celLayerOf(entry);
    if (!targetId) {
      return { ref: '', hold: entry.ownHold ?? entry.hold, blank: true, name: BLANK_CEL_NAME };
    }
    const targetLabel = byId.get(targetId)?.label || entry.label || '1';
    return { ref: targetId, hold: entry.ownHold ?? entry.hold, name: `↻ ${targetLabel}` };
  });
  const baseFrames = template.reduce((sum, item) => sum + item.hold, 0);
  const maxItems = Math.max(1, opts.maxItems ?? MAX_REPEAT_CREATED_ITEMS);
  const items: RepeatCelPlanItem[] = [];
  let addedFrames = 0;
  let capped = false;

  if (opts.mode === 'count') {
    const cycles = Math.max(1, Math.min(100, Math.round(opts.count ?? 2)));
    const extraCycles = cycles - 1;
    for (let c = 0; c < extraCycles; c++) {
      for (const tpl of template) {
        if (items.length >= maxItems) {
          capped = true;
          break;
        }
        items.push({ ...tpl });
        addedFrames += tpl.hold;
      }
      if (capped) break;
    }
  } else {
    const lastIdx = picked[picked.length - 1].index;
    const afterStart = entryStart(allEntries as CelEntry[], lastIdx) + (picked[picked.length - 1].entry.ownHold ?? picked[picked.length - 1].entry.hold);
    const targetEnd = Math.max(afterStart, Math.min(MAX_TIMELINE_FRAMES, Math.round(opts.targetEndFrame ?? afterStart)));
    let remaining = targetEnd - afterStart;
    let cursor = 0;
    while (remaining > 0) {
      if (items.length >= maxItems) {
        capped = true;
        break;
      }
      const tpl = template[cursor % template.length];
      const hold = Math.min(tpl.hold, remaining);
      items.push({ ...tpl, hold });
      addedFrames += hold;
      remaining -= hold;
      cursor++;
    }
  }

  return {
    items,
    totalFrames: baseFrames + addedFrames,
    addedFrames,
    capped,
  };
}

export interface SequentialRenamePlan {
  renames: Array<{ id: string; name: string }>;
  skippedOthers: number;
}

/**
 * Plans sequential cel renames (1, 2, 3...) following timeline appearance order.
 * Applies to raster and folder cels alike; skips blank frames and ref entries for numbering,
 * while keeping editable ref labels synced (`↻ <newName>`). Other painters' cels are skipped.
 */
export function planSequentialCelRenames(
  entries: ReadonlyArray<CelEntry>,
  canEdit: (entryId: string) => boolean,
): SequentialRenamePlan {
  const renames: Array<{ id: string; name: string }> = [];
  const newNameById = new Map<string, string>();
  let skippedOthers = 0;
  let seq = 0;

  for (const e of entries) {
    if (e.ref !== undefined || e.blank) continue;
    seq += 1;
    const desired = String(seq);
    if (!canEdit(e.id)) {
      skippedOthers += 1;
      newNameById.set(e.id, e.label);
      continue;
    }
    newNameById.set(e.id, desired);
    if (e.label !== desired) renames.push({ id: e.id, name: desired });
  }

  for (const e of entries) {
    if (!e.ref || e.blank) continue;
    if (!canEdit(e.id)) continue;
    const targetName = newNameById.get(e.ref);
    if (!targetName) continue;
    const desired = `↻ ${targetName}`;
    if (e.label !== desired) renames.push({ id: e.id, name: desired });
  }

  return { renames, skippedOthers };
}

export function upsertTransformKeyframe(
  list: ReadonlyArray<TransformKeyframe> | undefined | null,
  kf: TransformKeyframe
): TransformKeyframe[] {
  const frame = Math.max(0, Math.round(kf.frame));
  const next = (list ? list.filter((k) => Math.round(k.frame) !== frame) : []).slice();
  next.push({ ...kf, frame });
  next.sort((a, b) => a.frame - b.frame);
  return next;
}

/**
 * A2 quick opacity fade: two keyframes `length` frames apart that keep the layer's motion where it is
 * and only change opacity (fade in: 0 → 1 from `frame`; fade out: 1 → 0 ending `length` frames later).
 */
export function addOpacityFade(
  list: ReadonlyArray<TransformKeyframe> | undefined | null,
  frame: number,
  length: number,
  direction: 'in' | 'out',
  defaultPivotX = 0,
  defaultPivotY = 0,
): TransformKeyframe[] {
  const start = Math.max(0, Math.round(frame));
  const end = start + Math.max(1, Math.round(length));
  const at = (f: number, opacity: number): TransformKeyframe => {
    const exact = list?.find((k) => Math.round(k.frame) === f);
    const ev = evaluateTransformKeyframes(list, f, defaultPivotX, defaultPivotY);
    return {
      frame: f,
      x: exact?.x ?? ev.x,
      y: exact?.y ?? ev.y,
      scaleX: exact?.scaleX ?? ev.scaleX,
      scaleY: exact?.scaleY ?? ev.scaleY,
      rotation: exact?.rotation ?? ev.rotation,
      pivotX: exact?.pivotX ?? ev.pivotX,
      pivotY: exact?.pivotY ?? ev.pivotY,
      opacity,
      easing: exact?.easing ?? 'easeInOut',
      ...(exact?.bezier ? { bezier: [...exact.bezier] as [number, number, number, number] } : {}),
    };
  };
  const a = at(start, direction === 'in' ? 0 : 1);
  const b = at(end, direction === 'in' ? 1 : 0);
  return upsertTransformKeyframe(upsertTransformKeyframe(list, a), b);
}

export function removeTransformKeyframe(
  list: ReadonlyArray<TransformKeyframe> | undefined | null,
  frame: number
): TransformKeyframe[] {
  if (!list?.length) return [];
  const target = Math.round(frame);
  return list.filter((k) => Math.round(k.frame) !== target);
}

/** Moves a keyframe from `fromFrame` to `toFrame`, overwriting any existing keyframe at `toFrame`. */
export function moveTransformKeyframe(
  list: ReadonlyArray<TransformKeyframe> | undefined | null,
  fromFrame: number,
  toFrame: number
): TransformKeyframe[] {
  if (!list?.length) return [];
  const src = Math.max(0, Math.round(fromFrame));
  const dst = Math.max(0, Math.round(toFrame));
  const moving = list.find((k) => Math.round(k.frame) === src);
  if (!moving || src === dst) return list.slice();
  const next = list
    .filter((k) => Math.round(k.frame) !== src && Math.round(k.frame) !== dst)
    .slice();
  next.push({ ...moving, frame: dst });
  next.sort((a, b) => a.frame - b.frame);
  return next;
}

/** Previous (-1) or next (+1) keyframe frame number strictly before/after `currentFrame`, or null */
export function adjacentKeyframeFrame(
  list: ReadonlyArray<TransformKeyframe> | undefined | null,
  currentFrame: number,
  direction: -1 | 1,
): number | null {
  if (!list?.length) return null;
  const cur = Math.round(currentFrame);
  const frames = [...new Set(list.map((k) => Math.round(k.frame)))].sort((a, b) => a - b);
  if (direction < 0) {
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i] < cur) return frames[i];
    }
    return null;
  }
  for (let i = 0; i < frames.length; i++) {
    if (frames[i] > cur) return frames[i];
  }
  return null;
}

/**
 * Finds the previous/next keyframe frame: prefers the active layer's own keyframes,
 * falling back to all keyed layers when the active layer has none.
 */
export function findAdjacentKeyframe(
  layers: ReadonlyArray<AnimLayer>,
  activeLayerId: string | null | undefined,
  currentFrame: number,
  direction: -1 | 1,
): number | null {
  const active = activeLayerId ? layers.find((l) => l.id === activeLayerId) : undefined;
  if (active?.meta?.keyframes?.length) {
    return adjacentKeyframeFrame(active.meta.keyframes, currentFrame, direction);
  }
  const all: TransformKeyframe[] = [];
  for (const l of layers) {
    if (l.meta?.keyframes?.length) all.push(...l.meta.keyframes);
  }
  return adjacentKeyframeFrame(all, currentFrame, direction);
}

/** Animated drawings can exist outside any cel track. Explicit timeline lengths still win. */
export function keyedDrawingEnd(layers: readonly AnimLayer[]): number {
  let end = 1;
  for (const { meta } of layers) {
    for (const k of meta?.vectorShapeKeys ?? []) if (Number.isFinite(k.frame)) end = Math.max(end, k.frame + 1);
    if (meta?.deformAnim?.enabled) {
      for (const k of meta.deformAnim.keyframes ?? []) if (Number.isFinite(k.frame)) end = Math.max(end, k.frame + 1);
    }
  }
  return end;
}

export const isAnimationFolder = (l: AnimLayer) => l.layerType === 'group' && Boolean(l.meta?.animation);

/** The folder is a track whose last cel stays on to the end of the timeline */
const holdsLast = (layers: ReadonlyArray<AnimLayer>, folderId: string) =>
  Boolean((layers.find((l) => l.id === folderId)?.meta?.animation as LayerMeta['animation'])?.holdLast);

/** A track's entries, bottom layer first */
export function celEntriesOf(layers: readonly AnimLayer[], folderId: string): CelEntry[] {
  const children = layers.filter((l) => l.parentId === folderId && l.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder);
  const byId = new Map(children.map((c) => [c.id, c]));
  const assigned = children.filter((l) => !l.meta?.cel?.unassigned);
  const holdLast = assigned.length > 0 && holdsLast(layers, folderId);
  return assigned.map((l, index) => {
    const cel = l.meta?.cel;
    const hold = Math.max(1, Math.min(MAX_HOLD, Math.round(Number(cel?.hold) || 1)));
    const rawGap = Math.round(Number(cel?.gapBefore) || 0);
    const gapBefore = Number.isFinite(rawGap) && rawGap > 0 ? Math.min(MAX_TIMELINE_FRAMES, rawGap) : 0;
    const clipBreak = Boolean(cel?.clipBreak);
    let ref: string | undefined;
    if (cel?.ref !== undefined) {
      const target = byId.get(cel.ref);
      // No chains: a reference to a reference (or to itself) shows nothing
      ref = target && target.id !== l.id && target.meta?.cel?.ref === undefined ? target.id : '';
    }
    const blank = cel?.ref === '' ? { blank: true } : null;
    const mark: CelMark | undefined = cel?.mark === 'key' || cel?.mark === 'inbetween' ? cel.mark : undefined;
    const note = typeof cel?.note === 'string' && cel.note.trim() ? cel.note.trim().slice(0, 120) : undefined;
    const spacing = cel?.spacing ? normalizeCelSpacing(cel.spacing) : null;
    return {
      id: l.id,
      label: l.name ?? '',
      hold,
      ...(holdLast && index === assigned.length - 1 && cel?.end !== hold ? { open: true } : null),
      ...(gapBefore > 0 ? { gapBefore } : null),
      ...(clipBreak ? { clipBreak: true } : null),
      ref,
      ...blank,
      ...(mark ? { mark } : null),
      ...(note ? { note } : null),
      ...(spacing ? { spacing } : null),
      ownerId: l.ownerId ?? null,
      isGroup: l.layerType === 'group',
    };
  });
}

/**
 * Two keys and what lies between. From one entry: the last key up to it and the next one (● in-betweens and
 * blank frames are passed over); with `toId`, exactly those two. Null when there is no such pair.
 */
export function spacingSegment(entries: ReadonlyArray<CelEntry>, fromId: string, toId?: string): { first: CelEntry; second: CelEntry; between: CelEntry[] } | null {
  const isKey = (e: CelEntry) => e.mark !== 'inbetween' && !e.blank;
  let a = entries.findIndex((e) => e.id === fromId);
  if (a < 0) return null;
  let b = toId === undefined ? -1 : entries.findIndex((e) => e.id === toId);
  if (toId === undefined) {
    while (a >= 0 && !isKey(entries[a])) a--;
    b = a < 0 ? -1 : entries.findIndex((e, i) => i > a && isKey(e));
  } else if (b < a) [a, b] = [b, a];
  if (a < 0 || b <= a || entries[a].blank || entries[b].blank) return null;
  return { first: entries[a], second: entries[b], between: entries.slice(a + 1, b) };
}

/** The chart that covers this entry (a key with a chart, or an in-between after it) and its place on it */
export function spacingOfEntry(entries: ReadonlyArray<CelEntry>, id: string | null): { firstId: string; spacing: CelSpacing; stop: number | null } | null {
  const i = entries.findIndex((e) => e.id === id);
  let k = i;
  while (k >= 0 && !entries[k].spacing) {
    if (entries[k].mark !== 'inbetween') return null;
    k--;
  }
  if (k < 0) return null;
  const spacing = entries[k].spacing!;
  return i - k > spacing.stops.length ? null : { firstId: entries[k].id, spacing, stop: i === k ? null : spacing.stops[i - k - 1] };
}

/** The layer an entry puts on screen: itself, the cel it reuses, or nothing */
export const celLayerOf = (e: CelEntry | undefined): string | null => (!e ? null : e.ref === undefined ? e.id : e.ref || null);

export interface FolderCelInfo {
  id: string;
  label: string;
  isGroup: boolean;
  unassigned: boolean;
  assignedFrames: number[];
  ownerId: string | null;
  mark?: CelMark;
}

export function folderCelsOf(layers: readonly AnimLayer[], folderId: string): FolderCelInfo[] {
  const frames = new Map<string, number[]>();
  let cursor = 0;
  for (const entry of celEntriesOf(layers, folderId)) {
    cursor += entry.gapBefore ?? 0;
    const id = celLayerOf(entry);
    if (id) {
      const starts = frames.get(id) ?? [];
      starts.push(cursor);
      frames.set(id, starts);
    }
    cursor += entry.hold;
  }
  return layers.filter((l) => l.parentId === folderId && l.layerType !== 'mask' && l.meta?.cel?.ref === undefined)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((l) => ({
      id: l.id, label: l.name ?? '', isGroup: l.layerType === 'group',
      unassigned: Boolean(l.meta?.cel?.unassigned), assignedFrames: frames.get(l.id) ?? [],
      ownerId: l.ownerId ?? null, ...(l.meta?.cel?.mark ? { mark: l.meta.cel.mark } : {}),
    }));
}

/** Frames a track takes by the holds kept in the file. What a last cel shown to the end (`open`) adds is not counted, so it never makes a timeline longer */
export const trackLength = (entries: ReadonlyArray<Pick<CelEntry, 'hold' | 'gapBefore'>>) =>
  entries.reduce((n, e) => n + (e.gapBefore ?? 0) + e.hold, 0);

/**
 * A track as a timeline of `length` frames shows it: a last cel that stays on to the end is as long as that takes.
 * For drawing and for files that need every hold spelled out; edits start from celEntriesOf.
 */
export function shownEntries(entries: CelEntry[], length: number): CelEntry[] {
  const last = entries[entries.length - 1];
  if (!last?.open) return entries;
  const hold = Math.max(1, Math.min(MAX_HOLD, Math.round(length) - entryStart(entries, entries.length - 1)));
  return [...entries.slice(0, -1), { ...last, hold, ownHold: last.ownHold ?? last.hold }];
}

/**
 * The `meta.cel` of an entry whose hold the painter sets by hand. On the last cel of a `holdLast` track an end
 * before the timeline's own is remembered (`end`); dragged to the end again, it stays on to the end as before.
 * `timeline`: its length when the painter fixed one (0 = automatic), and the folders on it.
 */
export function celHeldByHand(
  layers: AnimLayer[], entry: AnimLayer, hold: number,
  timeline: { setLength: number; folderIds: ReadonlyArray<string> },
): NonNullable<LayerMeta['cel']> {
  const { end: _end, ...rest } = entry.meta?.cel ?? {};
  const cel = { ...rest, hold };
  const folderId = entry.parentId ?? '';
  const entries = celEntriesOf(layers, folderId);
  const last = entries.length - 1;
  if (entries[last]?.id !== entry.id || !holdsLast(layers, folderId)) return cel;
  const end = entryStart(entries, last) + hold;
  const length = timeline.setLength > 0
    ? timeline.setLength
    : Math.max(end, ...timeline.folderIds.filter((id) => id !== folderId).map((id) => trackLength(celEntriesOf(layers, id))));
  return end < length ? { ...cel, end: hold } : cel;
}

/** In / out points from the frame on screen (playback panel): setting one never leaves the range inside out */
export function markPlaybackRange(range: { start: number; end: number } | null, frame: number, side: 'in' | 'out', length: number) {
  const last = Math.max(0, length - 1);
  const f = Math.max(0, Math.min(last, Math.round(frame)));
  if (side === 'in') return { start: f, end: Math.max(f, range?.end ?? last) };
  return { start: Math.min(f, range?.start ?? 0), end: f };
}

/**
 * Drawing steps: the frame where the next (dir 1) or previous (dir -1) drawing of a track
 * starts, seen from frame `t`. Inside a held drawing, going back lands on its own first frame.
 * `keysOnly`: only drawings marked ○ (key) count. Null when there is none that way.
 */
export function adjacentDrawingFrame(
  entries: ReadonlyArray<Pick<CelEntry, 'hold' | 'gapBefore' | 'mark'>>,
  t: number,
  dir: -1 | 1,
  keysOnly = false,
): number | null {
  let cursor = 0;
  let found: number | null = null;
  for (const e of entries) {
    const start = cursor + (e.gapBefore ?? 0);
    cursor = start + e.hold;
    if (keysOnly && e.mark !== 'key') continue;
    if (dir > 0 && start > t) return start;
    if (dir < 0 && start < t) found = start;
  }
  return dir < 0 ? found : null;
}

/** Timeline frame where entry i starts */
export function entryStart(entries: ReadonlyArray<Pick<CelEntry, 'hold' | 'gapBefore'>>, i: number): number {
  let t = 0;
  for (let k = 0; k <= i && k < entries.length; k++) {
    t += entries[k].gapBefore ?? 0;
    if (k === i) return t;
    t += entries[k].hold;
  }
  return t;
}

/** The entry on screen at frame t (an `open` last one from its start on), -1 inside a clip gap or past the end of the track */
export function entryIndexAt(entries: ReadonlyArray<Pick<CelEntry, 'hold' | 'gapBefore' | 'open'>>, t: number): number {
  if (t < 0) return -1;
  let cursor = 0;
  for (let i = 0; i < entries.length; i++) {
    const start = cursor + (entries[i].gapBefore ?? 0);
    const end = start + entries[i].hold;
    if (t < start) return -1;
    if (t < end || (entries[i].open && i === entries.length - 1)) return i;
    cursor = end;
  }
  return -1;
}

/**
 * Derives contiguous CSP-style track clips from a track's cel entries.
 * A new clip begins at entry 0, at any entry with `clipBreak: true`, or after any positive `gapBefore`.
 */
export function trackClipsOf(entries: ReadonlyArray<CelEntry>): AnimationClip[] {
  if (entries.length === 0) return [];
  const clips: AnimationClip[] = [];
  let clipStartIdx = 0;
  let cursor = 0;
  let clipStartFrame = entries[0].gapBefore ?? 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const gap = e.gapBefore ?? 0;
    const isNewClip = i > 0 && (Boolean(e.clipBreak) || gap > 0);
    if (isNewClip) {
      clips.push({
        clipIndex: clips.length,
        startIndex: clipStartIdx,
        endIndex: i - 1,
        startFrame: clipStartFrame,
        endFrame: cursor,
        firstEntryId: entries[clipStartIdx].id,
        entryIds: entries.slice(clipStartIdx, i).map((x) => x.id),
      });
      clipStartIdx = i;
      clipStartFrame = cursor + gap;
    }
    cursor += gap + e.hold;
  }

  clips.push({
    clipIndex: clips.length,
    startIndex: clipStartIdx,
    endIndex: entries.length - 1,
    startFrame: clipStartFrame,
    endFrame: cursor,
    firstEntryId: entries[clipStartIdx].id,
    entryIds: entries.slice(clipStartIdx).map((x) => x.id),
  });
  return clips;
}

/**
 * Plans dragging an entire animation folder clip (or the whole unsplit animation folder)
 * horizontally on the timeline by `rawDelta` frames without overlapping adjacent clips.
 */
export function planMoveTrackClip(
  entries: ReadonlyArray<CelEntry>,
  clipIndex: number,
  rawDelta: number,
): { clampedDelta: number; updates: ClipMoveUpdate[] } | null {
  const clips = trackClipsOf(entries);
  if (clipIndex < 0 || clipIndex >= clips.length) return null;
  const clip = clips[clipIndex];
  const firstEntry = entries[clip.startIndex];
  const origGap = firstEntry.gapBefore ?? 0;
  const rounded = Math.round(rawDelta);
  if (!Number.isFinite(rounded) || rounded === 0) return null;

  const minDelta = -origGap;
  const maxDelta = Math.max(0, MAX_TIMELINE_FRAMES - clip.endFrame);
  const clampedDelta = Math.max(minDelta, Math.min(maxDelta, rounded));
  if (clampedDelta === 0) return null;

  const updates: ClipMoveUpdate[] = [];
  const nextClip = clips[clipIndex + 1];

  if (clampedDelta < 0) {
    updates.push({ entryId: firstEntry.id, gapBefore: origGap + clampedDelta });
    if (nextClip) {
      const nextEntry = entries[nextClip.startIndex];
      const nextGap = nextEntry.gapBefore ?? 0;
      updates.push({
        entryId: nextEntry.id,
        gapBefore: nextGap - clampedDelta,
        ensureClipBreak: true,
      });
    }
    return { clampedDelta, updates };
  }

  // Moving right
  updates.push({ entryId: firstEntry.id, gapBefore: origGap + clampedDelta });
  if (nextClip) {
    const nextEntry = entries[nextClip.startIndex];
    const nextGap = nextEntry.gapBefore ?? 0;
    if (nextGap > 0) {
      const consumed = Math.min(nextGap, clampedDelta);
      updates.push({
        entryId: nextEntry.id,
        gapBefore: nextGap - consumed,
        ensureClipBreak: true,
      });
    }
  }
  return { clampedDelta, updates };
}

/**
 * Plans splitting a track clip at `frame` (CSP-style "Split Clip").
 * - If `frame` lands on the start of an interior cel, marks `clipBreak: true` on that cel.
 * - If `frame` lands inside a multi-frame cel, splits its hold and inserts a ref/blank entry with `clipBreak: true`.
 */
export function planSplitTrackClip(
  entries: ReadonlyArray<CelEntry>,
  frame: number,
): SplitClipPlan | null {
  const idx = entryIndexAt(entries, frame);
  if (idx < 0) return null;
  const entry = entries[idx];
  const start = entryStart(entries, idx);

  if (frame === start) {
    if (idx === 0 || entry.clipBreak || (entry.gapBefore ?? 0) > 0) return null;
    return { kind: 'mark_break', entryId: entry.id };
  }

  const end = start + entry.hold;
  if (frame <= start || frame >= end) return null;
  const keepHold = frame - start;
  const rightHold = end - frame;
  const targetId = celLayerOf(entry);
  if (!targetId) {
    return {
      kind: 'split_entry',
      entryId: entry.id,
      keepHold,
      rightHold,
      refTargetId: '',
      refName: BLANK_CEL_NAME,
      blank: true,
      insertAfterId: entry.id,
    };
  }
  const targetEntry = entries.find((e) => e.id === targetId);
  const baseLabel = targetEntry?.label || entry.label.replace(/^↻\s*/, '') || '1';
  return {
    kind: 'split_entry',
    entryId: entry.id,
    keepHold,
    rightHold,
    refTargetId: targetId,
    refName: `↻ ${baseLabel}`,
    blank: false,
    insertAfterId: entry.id,
  };
}

/**
 * Plans merging clip `rightClipIndex` with the preceding clip `rightClipIndex - 1`.
 */
export function planMergeTrackClips(
  entries: ReadonlyArray<CelEntry>,
  rightClipIndex: number,
): MergeClipPlan | null {
  const clips = trackClipsOf(entries);
  if (rightClipIndex < 1 || rightClipIndex >= clips.length) return null;
  const leftClip = clips[rightClipIndex - 1];
  const rightClip = clips[rightClipIndex];
  const leftLast = entries[leftClip.endIndex];
  const rightFirst = entries[rightClip.startIndex];
  const gap = rightFirst.gapBefore ?? 0;

  const sameDrawingRef =
    gap === 0 &&
    rightFirst.ref !== undefined &&
    ((Boolean(rightFirst.blank) && Boolean(leftLast.blank)) ||
      (celLayerOf(rightFirst) !== null && celLayerOf(rightFirst) === celLayerOf(leftLast)));

  if (sameDrawingRef) {
    return {
      rightFirstEntryId: rightFirst.id,
      absorbIntoPrevEntryId: leftLast.id,
      newPrevHold: Math.min(MAX_HOLD, leftLast.hold + rightFirst.hold),
      removeRightEntryId: rightFirst.id,
    };
  }

  return {
    rightFirstEntryId: rightFirst.id,
    ...(gap > 0
      ? {
          absorbIntoPrevEntryId: leftLast.id,
          newPrevHold: Math.min(MAX_HOLD, leftLast.hold + gap),
        }
      : null),
  };
}

/**
 * Plans batch-moving multiple selected track clips on the same track horizontally by `rawDelta` frames.
 * Preserves relative spacing within contiguous selected clip runs and avoids overlapping unselected clips.
 */
export function planBatchMoveTrackClips(
  entries: ReadonlyArray<CelEntry>,
  clipIndices: ReadonlyArray<number>,
  rawDelta: number,
): { clampedDelta: number; updates: ClipMoveUpdate[] } | null {
  const clips = trackClipsOf(entries);
  if (clips.length === 0) return null;
  const uniqueSorted = [...new Set(clipIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < clips.length))].sort(
    (a, b) => a - b,
  );
  if (uniqueSorted.length === 0) return null;
  if (uniqueSorted.length === 1) {
    return planMoveTrackClip(entries, uniqueSorted[0], rawDelta);
  }
  const rounded = Math.round(rawDelta);
  if (!Number.isFinite(rounded) || rounded === 0) return null;

  // Group contiguous selected clip indices into runs
  const runs: Array<{ start: number; end: number }> = [];
  for (const idx of uniqueSorted) {
    const prev = runs[runs.length - 1];
    if (prev && idx === prev.end + 1) prev.end = idx;
    else runs.push({ start: idx, end: idx });
  }

  let clampedDelta = rounded;
  if (clampedDelta < 0) {
    let minAllowed = -MAX_TIMELINE_FRAMES;
    for (const run of runs) {
      const origGap = entries[clips[run.start].startIndex].gapBefore ?? 0;
      minAllowed = Math.max(minAllowed, -origGap);
    }
    clampedDelta = Math.max(minAllowed, clampedDelta);
  } else {
    const lastEnd = clips[clips.length - 1].endFrame;
    const slack = Math.max(0, MAX_TIMELINE_FRAMES - lastEnd);
    // Count how many runs could push the tail when right gaps are smaller than delta
    const maxPerRun = runs.length > 0 ? Math.floor(slack / runs.length) : slack;
    let maxAllowed = slack;
    if (runs.length > 1) {
      // Exact upper bound: sum of max(0, d - nextGap_i) <= slack
      let d = clampedDelta;
      while (d > 0) {
        let addedSpan = 0;
        for (const run of runs) {
          const nextClip = clips[run.end + 1];
          const nextGap = nextClip ? (entries[nextClip.startIndex].gapBefore ?? 0) : 0;
          addedSpan += Math.max(0, d - nextGap);
        }
        if (addedSpan <= slack) break;
        d = Math.max(maxPerRun, d - Math.ceil((addedSpan - slack) / runs.length));
        if (d <= 0) {
          d = 0;
          break;
        }
      }
      maxAllowed = d;
    }
    clampedDelta = Math.min(clampedDelta, maxAllowed);
  }

  if (clampedDelta === 0) return null;

  const updatesById = new Map<string, ClipMoveUpdate>();
  const setUpdate = (u: ClipMoveUpdate) => {
    const existing = updatesById.get(u.entryId);
    if (existing) {
      existing.gapBefore = u.gapBefore;
      if (u.ensureClipBreak) existing.ensureClipBreak = true;
    } else {
      updatesById.set(u.entryId, { ...u });
    }
  };

  for (const run of runs) {
    const firstEntry = entries[clips[run.start].startIndex];
    const origGap = firstEntry.gapBefore ?? 0;
    const nextClip = clips[run.end + 1];

    if (clampedDelta < 0) {
      setUpdate({ entryId: firstEntry.id, gapBefore: Math.max(0, origGap + clampedDelta) });
      if (nextClip) {
        const nextEntry = entries[nextClip.startIndex];
        const nextGap = nextEntry.gapBefore ?? 0;
        setUpdate({
          entryId: nextEntry.id,
          gapBefore: nextGap - clampedDelta,
          ensureClipBreak: true,
        });
      }
    } else {
      setUpdate({ entryId: firstEntry.id, gapBefore: origGap + clampedDelta });
      if (nextClip) {
        const nextEntry = entries[nextClip.startIndex];
        const nextGap = nextEntry.gapBefore ?? 0;
        if (nextGap > 0) {
          const consumed = Math.min(nextGap, clampedDelta);
          setUpdate({
            entryId: nextEntry.id,
            gapBefore: nextGap - consumed,
            ensureClipBreak: true,
          });
        }
      }
    }
  }

  return { clampedDelta, updates: [...updatesById.values()] };
}

/**
 * Plans non-destructively trimming the start or end of a track clip by `rawDelta` frames.
 * - `edge === 'start'`: adjusts first cel's `gapBefore` and `hold` without shifting later cels/clips.
 * - `edge === 'end'`: adjusts last cel's `hold` and compensates following clip's `gapBefore` when present.
 */
export function planTrimTrackClip(
  entries: ReadonlyArray<CelEntry>,
  clipIndex: number,
  edge: 'start' | 'end',
  rawDelta: number,
): ClipTrimPlan | null {
  const clips = trackClipsOf(entries);
  if (clipIndex < 0 || clipIndex >= clips.length) return null;
  const rounded = Math.round(rawDelta);
  if (!Number.isFinite(rounded) || rounded === 0) return null;
  const clip = clips[clipIndex];

  if (edge === 'start') {
    const firstEntry = entries[clip.startIndex];
    const origGap = firstEntry.gapBefore ?? 0;
    const minDelta = -Math.min(origGap, MAX_HOLD - firstEntry.hold);
    const maxDelta = Math.max(0, firstEntry.hold - 1);
    const clampedDelta = Math.max(minDelta, Math.min(maxDelta, rounded));
    if (clampedDelta === 0) return null;
    return {
      clampedDelta,
      entryUpdates: [
        {
          entryId: firstEntry.id,
          hold: firstEntry.hold - clampedDelta,
          gapBefore: origGap + clampedDelta,
        },
      ],
    };
  }

  // edge === 'end'
  const lastEntry = entries[clip.endIndex];
  const nextClip = clips[clipIndex + 1];
  const minDelta = -(lastEntry.hold - 1);
  const maxDelta = Math.min(MAX_HOLD - lastEntry.hold, Math.max(0, MAX_TIMELINE_FRAMES - clip.endFrame));
  const clampedDelta = Math.max(minDelta, Math.min(maxDelta, rounded));
  if (clampedDelta === 0) return null;

  const entryUpdates: ClipTrimEntryUpdate[] = [
    {
      entryId: lastEntry.id,
      hold: lastEntry.hold + clampedDelta,
    },
  ];

  if (nextClip) {
    const nextEntry = entries[nextClip.startIndex];
    const nextGap = nextEntry.gapBefore ?? 0;
    if (clampedDelta < 0) {
      entryUpdates.push({
        entryId: nextEntry.id,
        gapBefore: nextGap - clampedDelta,
        ensureClipBreak: true,
      });
    } else if (nextGap > 0) {
      const consumed = Math.min(nextGap, clampedDelta);
      entryUpdates.push({
        entryId: nextEntry.id,
        gapBefore: nextGap - consumed,
        ensureClipBreak: true,
      });
    }
  }

  return { clampedDelta, entryUpdates };
}

/**
 * Builds vertical Exposure Sheet (X-Sheet) rows synchronized with timeline tracks and shot markers.
 */
export function buildXSheetRows(
  tracks: ReadonlyArray<AnimationTrack>,
  totalFrames: number,
  fps: number,
  labels?: ReadonlyArray<TimelineLabel>,
): XSheetRow[] {
  const safeFps = Math.max(1, Math.round(fps || 24));
  const safeTotal = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(totalFrames || 1)));
  const markerMap = new Map<number, string>();
  for (const label of normalizeTimelineLabels(labels)) {
    markerMap.set(label.frame, label.text);
  }

  // Precompute frame -> cell lookup per track in O(totalEntries + totalFrames)
  const trackFrameMaps = tracks.map((track) => {
    const map = new Map<number, XSheetCell>();
    let cursor = 0;
    for (const entry of shownEntries(track.entries, safeTotal)) {
      cursor += entry.gapBefore ?? 0;
      const start = cursor;
      const end = Math.min(safeTotal, start + entry.hold);
      const stop = entry.mark === 'inbetween' ? spacingOfEntry(track.entries, entry.id)?.stop : null;
      for (let f = start; f < end; f++) {
        const isFirst = f === start;
        const kind: XSheetCell['kind'] = entry.blank
          ? isFirst
            ? 'blank'
            : 'hold'
          : isFirst
            ? 'start'
            : 'hold';
        map.set(f, {
          folderId: track.folderId,
          kind,
          entryId: entry.id,
          label: isFirst ? (entry.blank ? BLANK_CEL_NAME : entry.label) : '│',
          mark: isFirst ? entry.mark : undefined,
          note: isFirst ? entry.note : undefined,
          ...(isFirst && stop != null ? { stop } : null),
          isRef: entry.ref !== undefined && !entry.blank,
          hold: entry.hold,
        });
      }
      cursor += entry.hold;
    }
    return map;
  });

  const rows: XSheetRow[] = [];
  for (let f = 0; f < safeTotal; f++) {
    const sec = Math.floor(f / safeFps);
    const rem = f % safeFps;
    const secFrame = `${sec}+${String(rem).padStart(2, '0')}`;
    const cells: XSheetCell[] = tracks.map((track, tIdx) => {
      const hit = trackFrameMaps[tIdx].get(f);
      if (hit) return hit;
      return {
        folderId: track.folderId,
        kind: 'empty',
        entryId: null,
        label: '',
        isRef: false,
        hold: 0,
      };
    });
    rows.push({
      frame: f,
      frameNumber: f + 1,
      secFrame,
      isSecondBoundary: rem === 0,
      markerText: markerMap.get(f) ?? null,
      cells,
    });
  }
  return rows;
}

/**
 * Exports a UTF-8 CSV Exposure Sheet (X-Sheet) from timeline tracks.
 */
export function buildXSheetCsv(
  tracks: ReadonlyArray<AnimationTrack>,
  totalFrames: number,
  fps: number,
  labels?: ReadonlyArray<TimelineLabel>,
  includeBom = true,
): string {
  const rows = buildXSheetRows(tracks, totalFrames, fps, labels);
  const esc = (v: string) => {
    const s = /^[=+\-@\t]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Frame', 'Time (s+f)', 'Marker', ...tracks.map((tr) => tr.name)];
  const lines = [header.map(esc).join(',')];
  for (const row of rows) {
    const line = [
      String(row.frameNumber),
      row.secFrame,
      row.markerText ?? '',
      ...row.cells.map((c) => {
        if (c.kind === 'empty') return '';
        const markBadge = c.mark === 'key' ? ' ○' : c.mark === 'inbetween' ? ' ●' : '';
        return `${c.label}${markBadge}`;
      }),
    ];
    lines.push(line.map(esc).join(','));
  }
  const body = lines.join('\r\n');
  return includeBom ? `\uFEFF${body}` : body;
}

/** The animation cel holding a layer (the layer itself, or the cel folder it sits in) */
export function celOfLayer(layers: AnimLayer[], layerId: string): { folderId: string; celId: string } | null {
  const byId = new Map(layers.map((l) => [l.id, l]));
  let cur = byId.get(layerId);
  if (cur?.layerType === 'mask' && cur.parentId) cur = byId.get(cur.parentId);
  for (let depth = 0; cur && cur.parentId && depth < 16; depth++) {
    const parent = byId.get(cur.parentId);
    if (!parent) return null;
    if (isAnimationFolder(parent)) return { folderId: parent.id, celId: cur.id };
    cur = parent;
  }
  return null;
}

/**
 * Krita / OpenToonz timing on top of holds: a cel sits on a frame and shows until the next one, so
 * the empty frames after a drawing keep showing it. `starts` puts entries (moved, or `added` from
 * elsewhere) on frames; every other entry keeps its frame. Returns the track in order with the
 * holds that give those frames (the last entry keeps its own). An entry put on a taken frame takes
 * it and pushes the rest along by one; a track always starts on its first frame.
 *
 * Empty frames left on purpose (`gapBefore`, from moving a clip) stay empty, less what is put on them:
 * entries that have such a gap come back with the one they need now. `start` on an entry is the frame it
 * is on, for a list with entries taken out.
 */
export function placeEntries(
  entries: ReadonlyArray<{ id: string; hold: number; gapBefore?: number; start?: number }>,
  starts: ReadonlyMap<string, number>,
  added: ReadonlyArray<{ id: string; hold: number; gapBefore?: number }> = []
): Array<{ id: string; start: number; hold: number; gapBefore?: number }> {
  /** gapFrom: first of the empty frames before it (undefined = no gap) */
  const items: Array<{ id: string; start: number; hold: number; placed: boolean; order: number; gapFrom?: number; hadGap: boolean }> = [];
  let t = 0;
  entries.forEach((e, i) => {
    const s = starts.get(e.id);
    const gap = e.gapBefore ?? 0;
    const now = e.start ?? t + gap;
    items.push({
      id: e.id, start: Math.max(0, Math.round(s ?? now)), hold: e.hold, placed: s !== undefined, order: i,
      hadGap: gap > 0, ...(gap > 0 ? { gapFrom: now - gap } : null),
    });
    t = now + e.hold;
  });
  added.forEach((e, i) => {
    items.push({
      id: e.id, start: Math.max(0, Math.round(starts.get(e.id) ?? t)), hold: e.hold, placed: true, order: entries.length + i,
      hadGap: Boolean(e.gapBefore),
    });
  });
  items.sort((a, b) => a.start - b.start || Number(b.placed) - Number(a.placed) || a.order - b.order);
  const out: Array<{ id: string; start: number; hold: number; gapBefore?: number }> = [];
  let at = items[0]?.gapFrom !== undefined ? items[0].start : 0;
  let gap = at;
  items.forEach((it, i) => {
    const next = items[i + 1];
    // Starts strictly increase (a taken frame pushes the rest along)
    if (next) next.start = Math.max(next.start, it.start + 1);
    // Up to the next cel's frame (the first cel also covers any lead-in before where it was put)
    const room = next ? next.start - at : it.hold;
    const upTo = next?.gapFrom === undefined ? room : Math.min(room, Math.max(it.placed ? it.hold : 1, next.gapFrom - at));
    const hold = Math.max(1, Math.min(MAX_HOLD, upTo));
    out.push({ id: it.id, start: at, hold, ...(it.hadGap ? { gapBefore: gap } : null) });
    gap = room - upTo;
    at += hold + gap;
  });
  return out;
}

/**
 * The holds of a track once these cels are deleted, so that the others keep their frames: the cel
 * before a deleted one shows on in its place (the first one kept also takes over what was before it).
 */
export function holdsWithout(
  entries: ReadonlyArray<{ id: string; hold: number; gapBefore?: number }>,
  gone: ReadonlySet<string>
): Array<{ id: string; hold: number; gapBefore?: number }> {
  let at = 0;
  let after = 0;
  const kept: Array<{ id: string; hold: number; gapBefore?: number; start: number }> = [];
  for (const e of entries) {
    const start = at + (e.gapBefore ?? 0);
    at = start + e.hold;
    if (gone.has(e.id)) after = at;
    else {
      kept.push({ ...e, start });
      after = 0;
    }
  }
  const placed = placeEntries(kept, new Map()).map(({ id, hold, gapBefore }) => ({ id, hold, ...(gapBefore === undefined ? null : { gapBefore }) }));
  const last = kept.at(-1);
  if (after && last) placed[placed.length - 1].hold = Math.min(MAX_HOLD, after - last.start);
  return placed;
}

/** First timeline frame showing this cel, or -1 */
export function timeOfCel(entries: CelEntry[], celId: string): number {
  const i = entries.findIndex((e) => celLayerOf(e) === celId);
  return i < 0 ? -1 : entryStart(entries, i);
}

/**
 * CSP-style in-between: where a cel added at frame `time` goes while later cels keep their frames.
 * Inside a cel it splits that cel at the playhead (the new cel starts there and runs up to the next
 * cel); on a cel's first frame it starts one frame later. null when there is no frame to take (a
 * one-frame cel under the playhead) or the playhead is past the track.
 */
export function celInsertAt(
  entries: ReadonlyArray<Pick<CelEntry, 'hold' | 'gapBefore' | 'open'>>,
  time: number
): { index: number; keep: number; hold: number; start: number } | null {
  if (time < 0) return null;
  let cursor = 0;
  for (let i = 0; i < entries.length; i++) {
    const start = cursor + (entries[i].gapBefore ?? 0);
    // A last cel that stays on to the end always has a frame to give
    const open = Boolean(entries[i].open) && i === entries.length - 1;
    const end = open ? Math.max(start + entries[i].hold, time + 1, start + 2) : start + entries[i].hold;
    if (time < start) return null;
    if (time < end) {
      const at = time > start ? time : start + 1;
      return at < end ? { index: i, keep: at - start, hold: end - at, start: at } : null;
    }
    cursor = end;
  }
  return null;
}

export type TimecodeMode = 'sf' | 'frames';

/** A timeline frame (0-based) as CSP shows it: seconds + frame of that second ("1+5"), or the frame number */
export function formatTimecode(frame: number, fps: number, mode: TimecodeMode): string {
  const n = Math.max(0, Math.round(frame) || 0);
  if (mode === 'frames') return String(n + 1);
  const f = Math.max(1, Math.round(fps) || 1);
  return `${Math.floor(n / f)}+${(n % f) + 1}`;
}

/** Reads "1+5" (seconds + frame) or "29" (frame number) back as a 0-based frame; null if unreadable */
export function parseTimecode(text: string, fps: number): number | null {
  const s = text.trim();
  const f = Math.max(1, Math.round(fps) || 1);
  const sf = /^(\d{1,5})\s*\+\s*(\d{1,5})$/.exec(s);
  if (sf) return Number(sf[2]) >= 1 ? Number(sf[1]) * f + Number(sf[2]) - 1 : null;
  return /^\d{1,6}$/.test(s) && Number(s) >= 1 ? Number(s) - 1 : null;
}

/**
 * Where playback is `elapsedMs` after it left `startFrame`, counted from the clock rather than from
 * timer ticks: a late tick skips to where the animation should be instead of drifting behind.
 * Plays `first`–`last` (both included); `ended` = a play that does not loop reached `last`.
 */
export function playbackFrame(
  startFrame: number,
  elapsedMs: number,
  fps: number,
  first: number,
  last: number,
  loop: boolean
): { frame: number; ended: boolean } {
  const steps = Math.max(0, Math.floor((elapsedMs * Math.max(1, fps)) / 1000 + 1e-6));
  const target = startFrame + steps;
  if (target <= last) return { frame: target, ended: false };
  if (!loop) return { frame: last, ended: true };
  const span = Math.max(1, last - first + 1);
  return { frame: first + ((((target - first) % span) + span) % span), ended: false };
}

export interface LightTableDisplayItem {
  opacity: number;
  transform?: Affine2D;
  tint?: number;
  tintMode?: 'shade';
}

export interface AnimationView {
  /** Timeline frame on screen */
  time: number;
  /** The timeline's frames per second, for video objects (absent = as the layers say) */
  fps?: number;
  /** The folder being edited: only it gets onion skin */
  activeFolderId: string | null;
  onion: OnionSkinConfig | null;
  /** Export: only these animation folders' layers are shown (null = everything) */
  only?: Set<string> | null;
  /** Light table: these cels are shown faded (`opacity` of their own) as a reference while drawing */
  light?: {
    opacity: number;
    ids: ReadonlySet<string>;
    /** Phase E2: per-cel transform, opacity multiplier, and optional tint/shade styling */
    items?: ReadonlyMap<string, LightTableDisplayItem>;
  } | null;
  /**
   * Drawing on this layer: it and the groups around it are shown where they were drawn (their own
   * keyframes left out), so a stroke lands under the pen; playback and export still move them
   */
  original?: string | null;
  /** Out-of-Pegs (離位描繪): cel id → where it shows while it is onion skin (never on its own frame) */
  pegs?: ReadonlyMap<string, Affine2D> | null;
  /** Optional P1 shared 3D camera lens when multiplane camera opts into `followShared3DCamera` */
  shared3DLens?: CameraPerspectiveConfig | null;
  /** True while rendering final export frames (forces full-resolution DOF blur) */
  exporting?: boolean;
  /** True during motion-blur subframe accumulation (disables single-frame directional filter) */
  subframeAccumulating?: boolean;
  /** Optional export-time motion blur override */
  disableMotionBlur?: boolean;
}

/** The layer, or a group around it, has keyframes: on screen it may sit somewhere else than where it is drawn */
export function movedByKeyframes(layers: ReadonlyArray<AnimLayer>, layerId: string | null | undefined): boolean {
  const byId = new Map<string, AnimLayer>();
  for (const l of layers) byId.set(l.id, l);
  let cur = layerId ? byId.get(layerId) : undefined;
  for (let depth = 0; cur && depth < 32; depth++) {
    if (cur.meta?.keyframes?.length || cur.meta?.deformAnim?.enabled || cur.meta?.rig?.enabled) return true;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return false;
}

/**
 * What the animation puts on screen at one frame: in every animation folder only the cel at that
 * frame is visible (onion skin adds tinted neighbours in the edited folder).
 */
export function animationDisplay<T extends AnimLayer>(
  layers: T[],
  view: AnimationView | null,
  canvasWidth = 0,
  canvasHeight = 0
): Array<T & { onionTint?: number; onionMode?: 'shade'; guideOnly?: boolean; renderTransform?: Affine2D; renderOpacityApplied?: boolean; renderAdjustmentKey?: string; renderVideoTime?: number; renderDepthBlur?: number; renderDepthZ?: number; renderDepthLowRes?: boolean; renderShapeFrame?: number; renderDeform?: RenderDeformPayload; renderMotionBlur?: RenderMotionBlurPayload; renderGhosts?: RenderGhostCopy[] }> {
  if (view && layers.some(videoOf)) {
    const fps = view.fps ?? timelineFps(layers, view.activeFolderId);
    layers = layers.map((l) => videoAt(l, view.time, fps));
  }
  const folders = layers.filter(isAnimationFolder);
  let hasKeyframes = false;
  let hasAdjustmentKeys = false;
  let hasDepthLayers = false;
  let hasDeformLayers = false;
  let hasShapes = false;
  let hasRigGroups = false;
  let hasMotionBlur = false;
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l.meta?.keyframes?.length) {
      hasKeyframes = true;
      if (l.meta.keyframes.some((k) => typeof k.z === 'number' && k.z !== 0)) hasDepthLayers = true;
    }
    if (l.meta?.vectorShapeKeys?.length) hasShapes = true;
    if (l.meta?.adjustmentKeys?.length) hasAdjustmentKeys = true;
    if (l.meta?.depth?.z) hasDepthLayers = true;
    if (l.meta?.deformAnim?.enabled && l.meta.deformAnim.meshHash) hasDeformLayers = true;
    if (l.meta?.rig?.enabled && l.meta.rig.bones.length > 0) hasRigGroups = true;
    if (!view?.disableMotionBlur && (l.meta?.motionBlur?.enabled || l.meta?.motionBlur?.ghosting?.enabled)) hasMotionBlur = true;
  }
  const activeCameraLayer = findCameraLayer(layers, { visibleOnly: true });
  const multiplaneMeta = activeCameraLayer?.meta?.camera?.multiplane;
  const multiplaneActive = Boolean(
    multiplaneMeta?.enabled || hasDepthLayers || multiplaneMeta?.dof?.enabled
  );
  if (folders.length === 0 && !view?.only && !hasKeyframes && !hasAdjustmentKeys && !multiplaneActive && !hasShapes && !hasDeformLayers && !hasRigGroups && !hasMotionBlur) return layers;
  const time = view?.time ?? 0;
  // Keyed adjustment layers: their parameters at this frame (the string tells frames apart)
  const adjustedAt = (l: T): T & { renderAdjustmentKey?: string } => {
    const evaluated = l.meta?.adjustmentKeys?.length ? evaluateAdjustmentKeys(l.meta.adjustmentKeys, time) : null;
    return evaluated ? { ...l, meta: { ...l.meta, adjustment: evaluated }, renderAdjustmentKey: JSON.stringify(evaluated.params) } : l;
  };
  if (hasAdjustmentKeys) layers = layers.map(adjustedAt);
  const tint = (hex: string) => parseInt(hex.replace('#', ''), 16) || 0;
  const byId = new Map<string, T>();
  const children = new Map<string, T[]>();
  for (const l of layers) {
    byId.set(l.id, l);
    if (l.parentId) {
      let arr = children.get(l.parentId);
      if (!arr) children.set(l.parentId, (arr = []));
      arr.push(l);
    }
  }

  // Evaluate hierarchical transform & opacity keyframes (parent groups cascade cleanly onto children)
  const worldTransforms = hasKeyframes ? new Map<string, Affine2D>() : null;
  const localOpacities = hasKeyframes ? new Map<string, number>() : null;
  if (worldTransforms) {
    const defaultPx = canvasWidth / 2;
    const defaultPy = canvasHeight / 2;
    const localMap = new Map<string, Affine2D>();
    // Drawing on a layer: its own keyframes and those of the groups around it are left out
    const unmoved = new Set<string>();
    for (let id = view?.original ?? null, depth = 0; id && depth < 32; depth++) {
      unmoved.add(id);
      id = byId.get(id)?.parentId ?? null;
    }
    for (const l of layers) {
      const kfs = l.meta?.keyframes;
      if (kfs && kfs.length > 0 && !unmoved.has(l.id)) {
        const evaluated = evaluateTransformKeyframes(kfs, time, defaultPx, defaultPy);
        localMap.set(l.id, transformToAffineMatrix(evaluated));
        if (evaluated.opacity !== 1) localOpacities!.set(l.id, evaluated.opacity);
      }
    }
    const resolveWorld = (id: string, depth = 0): Affine2D => {
      const cached = worldTransforms.get(id);
      if (cached) return cached;
      const layer = byId.get(id);
      if (!layer || depth > 16) return IDENTITY_AFFINE;
      const local = localMap.get(id) ?? IDENTITY_AFFINE;
      const res = layer.parentId && byId.has(layer.parentId)
        ? multiplyAffine(resolveWorld(layer.parentId, depth + 1), local)
        : local;
      worldTransforms.set(id, res);
      return res;
    };
    for (const l of layers) resolveWorld(l.id);
  }

  // Per cel layer: shown, tinted, on the light table, or (default) hidden. `fade` scales the onion opacity
  const celState = new Map<
    string,
    { tint?: number; tintShade?: boolean; fade?: number; light?: number; lightTransform?: Affine2D }
  >();
  const hidden = new Set<string>();
  const lightIds = view?.light?.ids;
  const unassigned: string[] = [];
  const lightItems = view?.light?.items;
  for (const folder of folders) {
    const entries = celEntriesOf(layers, folder.id);
    for (const child of children.get(folder.id) ?? []) {
      if (child.layerType === 'mask') continue;
      hidden.add(child.id);
      if (child.meta?.cel?.unassigned) unassigned.push(child.id);
    }
    const idx = entryIndexAt(entries, time);
    const shown = celLayerOf(entries[idx]);
    if (shown) celState.set(shown, {});
    // Light table cels the painter picked come before onion skin (an explicit choice)
    if (lightIds?.size) {
      for (const child of children.get(folder.id) ?? []) {
        if (child.layerType === 'mask' || child.meta?.cel?.ref !== undefined) continue;
        const id = child.id;
        if (id && lightIds.has(id) && !celState.has(id)) {
          const item = lightItems?.get(id);
          const effectiveLightOpacity = Math.max(
            0.01,
            Math.min(1, view!.light!.opacity * (item ? item.opacity : 1))
          );
          celState.set(id, {
            light: effectiveLightOpacity,
            lightTransform: item?.transform && !item.transform.isIdentity ? item.transform : undefined,
            tint: item?.tint,
            tintShade: item?.tintMode === 'shade',
          });
        }
      }
    }
    const onion = folder.id === view?.activeFolderId ? view?.onion : null;
    if (!onion?.enabled || idx < 0) continue;
    const keysOnly = Boolean(onion.keysOnly) && entries.some((e) => e.mark === 'key');
    const walk = (step: -1 | 1, count: number, color: string, fades: number[] | undefined) => {
      const seen = new Set<string>(shown ? [shown] : []);
      let distance = 0;
      for (let i = idx + step; i >= 0 && i < entries.length && distance < count; i += step) {
        const id = celLayerOf(entries[i]);
        if (!id || seen.has(id)) continue;
        if (keysOnly && entries[i].mark !== 'key') continue;
        seen.add(id);
        distance++;
        // The nearest drawing at the set opacity, each one further away fainter (1, 0.8, 0.6… of 5),
        // or each drawing's own strength from the onion skin window. 'original' only fades it: no colour, so no filter to run
        const fade = onionFadeAt(fades, distance, count);
        if (fade <= 0) continue;
        if (!celState.has(id)) {
          const peg = view?.pegs?.get(id);
          celState.set(id, {
            tint: onion.mode === 'original' ? undefined : tint(color),
            tintShade: onion.mode === 'shade',
            fade,
            ...(peg && !peg.isIdentity ? { lightTransform: peg } : {}),
          });
        }
      }
    };
    walk(-1, onion.prevFramesCount, onion.prevColor, onion.prevFades);
    walk(1, onion.nextFramesCount, onion.nextColor, onion.nextFades);
  }

  // Flat consumers also need descendants hidden, even under a nested active track.
  const pending = unassigned.filter((id) => {
    const state = celState.get(id);
    return !state || (view?.exporting && (state.light !== undefined || state.fade !== undefined));
  });
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    hidden.add(id);
    celState.delete(id);
    for (const child of children.get(id) ?? []) pending.push(child.id);
  }

  // A tinted or light-transformed cel folder cascades its tint and light transform to everything inside it
  const tintOf = new Map<string, { tint: number; shade: boolean }>();
  const lightTransformOf = new Map<string, Affine2D>();
  const tintTree = (id: string, entry: { tint: number; shade: boolean }) => {
    for (const c of children.get(id) ?? []) {
      tintOf.set(c.id, entry);
      tintTree(c.id, entry);
    }
  };
  const lightTransformTree = (id: string, tr: Affine2D) => {
    lightTransformOf.set(id, tr);
    for (const c of children.get(id) ?? []) {
      lightTransformTree(c.id, tr);
    }
  };
  for (const [id, s] of celState) {
    if (s.tint !== undefined) tintTree(id, { tint: s.tint, shade: Boolean(s.tintShade) });
    if (s.lightTransform) lightTransformTree(id, s.lightTransform);
  }

  // Onion skin and light table are only guides: whoever reads the picture (fills, copies of the visible layers) leaves them out
  const guides = new Set<string>();
  const guideTree = (id: string) => {
    guides.add(id);
    for (const c of children.get(id) ?? []) guideTree(c.id);
  };
  for (const [id, s] of celState) if (s.light !== undefined || s.fade !== undefined) guideTree(id);

  // Export scope: layers outside the chosen folders are hidden
  let allowed: Set<string> | null = null;
  if (view?.only) {
    allowed = new Set();
    const add = (id: string) => {
      allowed!.add(id);
      for (const c of children.get(id) ?? []) add(c.id);
    };
    for (const id of view.only) add(id);
  }

  // Evaluate multiplane depth parallax & DOF focus blur when any layer has depth or camera enables multiplane
  const multiplaneMatrices = multiplaneActive ? new Map<string, Affine2D>() : null;
  const multiplaneBlurs = multiplaneActive ? new Map<string, number>() : null;
  const multiplaneDepths = multiplaneActive ? new Map<string, number>() : null;
  const multiplaneLowRes = Boolean(multiplaneMeta?.mobileLowResPreview && !view?.exporting);
  if (multiplaneActive) {
    const evaluatedCam = activeCameraLayer?.meta?.camera
      ? evaluateCameraFrame(
          activeCameraLayer.meta.camera,
          activeCameraLayer.meta.keyframes,
          time,
          canvasWidth,
          canvasHeight
        )
      : null;
    const focalLen = multiplaneMeta?.focalLength ?? DEFAULT_MULTIPLANE_FOCAL_LENGTH;
    const shared3DLens = multiplaneMeta?.followShared3DCamera ? (view?.shared3DLens ?? null) : null;
    const dofFocusOverride = evaluatedCam?.transform.focusDistance;
    for (const l of layers) {
      if (l.layerType === 'adjustment' || l.meta?.camera || l.meta?.audio || l.meta?.subtitle) continue;
      if (l.id === view?.original) continue;
      const worldZ = resolveLayerDepthZ(l, byId, time);
      if (worldZ !== 0) multiplaneDepths!.set(l.id, worldZ);
      if (l.layerType !== 'group') {
        const mpMat = computeMultiplaneTransform(worldZ, evaluatedCam, canvasWidth, canvasHeight, focalLen, shared3DLens);
        if (!mpMat.isIdentity) multiplaneMatrices!.set(l.id, mpMat);
        const blurR = computeDepthBlurRadius(worldZ, multiplaneMeta?.dof, dofFocusOverride);
        if (blurR > 0) multiplaneBlurs!.set(l.id, blurR);
      }
    }
  }

  // Evaluate A3.2 skeleton rigs (rigid bindings cascade to child cels/switchable parts; skinned bindings reuse GPU `renderDeform`)
  const rigRigidTransforms = hasRigGroups ? new Map<string, Affine2D>() : null;
  const rigSkinPayloads = hasRigGroups ? new Map<string, RenderDeformPayload>() : null;
  const rigEvaluations = hasRigGroups ? new Map<string, ReturnType<typeof evaluateRigPoseAt>>() : null;
  if (hasRigGroups && rigRigidTransforms && rigSkinPayloads && rigEvaluations) {
    const propagateRigid = (id: string, m: Affine2D, depth = 0) => {
      if (depth > 24) return;
      const prev = rigRigidTransforms.get(id);
      rigRigidTransforms.set(id, prev ? multiplyAffine(m, prev) : m);
      for (const child of children.get(id) ?? []) {
        propagateRigid(child.id, m, depth + 1);
      }
    };
    for (const l of layers) {
      const rig = l.meta?.rig;
      if (!rig?.enabled || rig.bones.length === 0) continue;
      const ev = evaluateRigPoseAt(rig, time);
      rigEvaluations.set(l.id, ev);
      const rigSig = rigStateSignature(rig, time);
      for (const bd of rig.bindings ?? []) {
        if (bd.layerId === view?.original) continue;
        if (bd.mode === 'rigid' && bd.boneId) {
          const wb = ev.pose.get(bd.boneId);
          if (wb && !wb.deltaMatrix.isIdentity) {
            propagateRigid(bd.layerId, wb.deltaMatrix);
          }
        } else if (bd.mode === 'skinned' && bd.skinHash) {
          const cached = getCachedRigSkin(bd.skinHash);
          if (cached) {
            rigSkinPayloads.set(bd.layerId, {
              hash: bd.skinHash,
              key: `s:${bd.skinHash.slice(0, 8)}:${rigSig}`,
              positions: deformSkinnedMesh(cached, ev.rest, ev.pose, rig.bones),
              uvs: cached.uvs,
              indices: cached.indices,
              kind: 'skin',
            });
          } else {
            rigSkinPayloads.set(bd.layerId, {
              hash: bd.skinHash,
              key: `s:${bd.skinHash.slice(0, 8)}:${rigSig}`,
              kind: 'skin',
            });
          }
        }
      }
    }
  }

  // Evaluate A3.1 deform keyframe meshes when enabled (skip active layer being hand-drawn via `view.original`)
  const deformPayloads = hasDeformLayers ? new Map<string, RenderDeformPayload>() : null;
  if (deformPayloads) {
    for (const l of layers) {
      const dm = l.meta?.deformAnim;
      if (!dm?.enabled || !dm.meshHash || l.layerType === 'group' || l.layerType === 'adjustment' || l.layerType === 'mask') continue;
      if (l.id === view?.original) continue;
      const sig = deformStateSignature(dm, time);
      if (!sig) continue;
      const cached = getCachedDeformMesh(dm.meshHash);
      if (cached) {
        deformPayloads.set(l.id, {
          hash: dm.meshHash,
          key: sig,
          positions: computeDeformedMeshPositions(cached, dm, time),
          uvs: cached.uvs,
          indices: cached.indices,
          kind: 'deform',
        });
      } else {
        deformPayloads.set(l.id, { hash: dm.meshHash, key: sig, kind: 'deform' });
      }
    }
  }

  // Evaluate A3.3 motion blur vectors & trailing afterimage ghost copies
  const motionBlurMap = hasMotionBlur && !view?.subframeAccumulating ? new Map<string, RenderMotionBlurPayload>() : null;
  const ghostMap = hasMotionBlur ? new Map<string, RenderGhostCopy[]>() : null;
  if (hasMotionBlur) {
    const defaultPx = canvasWidth * 0.5;
    const defaultPy = canvasHeight * 0.5;
    for (const l of layers) {
      if (!l.isVisible || l.layerType === 'group' || l.layerType === 'adjustment' || l.layerType === 'mask') continue;
      if (l.id === view?.original) continue;
      const mb = resolveEffectiveMotionBlurMeta(l, byId, activeCameraLayer);
      if (!mb) continue;
      if (motionBlurMap && mb.enabled && mb.shutterAngle > 0) {
        const mv = computeLayerMotionVector(l, byId, time, canvasWidth, canvasHeight, activeCameraLayer, {
          exporting: Boolean(view?.exporting),
        });
        if (mv.active) {
          motionBlurMap.set(l.id, {
            vx: mv.vx,
            vy: mv.vy,
            angularDelta: mv.angularDelta,
            pivotX: mv.pivotX,
            pivotY: mv.pivotY,
            samples: mv.samples,
          });
        }
      }
      if (ghostMap && mb.ghosting?.enabled) {
        const specs = resolveGhostFrames(mb, time);
        if (specs.length > 0) {
          const copies: RenderGhostCopy[] = [];
          for (const sp of specs) {
            // Evaluate ghost transform from own & ancestor keyframes + rigid rig binding
            let gm = IDENTITY_AFFINE;
            const chain: T[] = [];
            let cur: T | undefined = l;
            for (let d = 0; cur && d < 32; d++) {
              chain.unshift(cur);
              cur = cur.parentId ? byId.get(cur.parentId) : undefined;
            }
            let deformPositions: Float32Array | undefined;
            let deformUvs: Float32Array | undefined;
            let deformIndices: Uint32Array | undefined;
            for (const node of chain) {
              if (node.meta?.keyframes?.length) {
                const ev = evaluateTransformKeyframes(node.meta.keyframes, sp.frame, defaultPx, defaultPy);
                gm = multiplyAffine(gm, transformToAffineMatrix(ev));
              }
              const rig = node.meta?.rig;
              if (rig?.enabled && rig.bindings?.length) {
                const bd = rig.bindings.find((b) => chain.some((c) => c.id === b.layerId));
                if (bd) {
                  const rigEv = evaluateRigPoseAt(rig, sp.frame);
                  if (bd.mode === 'rigid' && bd.boneId) {
                    const wb = rigEv.pose.get(bd.boneId);
                    if (wb) gm = multiplyAffine(gm, wb.deltaMatrix);
                  } else if (bd.mode === 'skinned' && bd.skinHash && bd.layerId === l.id) {
                    const skin = getCachedRigSkin(bd.skinHash);
                    if (skin) {
                      deformPositions = deformSkinnedMesh(skin, rigEv.rest, rigEv.pose, rig.bones);
                      deformUvs = skin.uvs;
                      deformIndices = skin.indices;
                    }
                  }
                }
              }
            }
            const dm = l.meta?.deformAnim;
            if (!deformPositions && dm?.enabled && dm.meshHash) {
              const mesh = getCachedDeformMesh(dm.meshHash);
              if (mesh) {
                deformPositions = computeDeformedMeshPositions(mesh, dm, sp.frame);
                deformUvs = mesh.uvs;
                deformIndices = mesh.indices;
              }
            }
            copies.push({
              step: sp.step,
              opacity: sp.opacity,
              ...(sp.tintColor !== undefined ? { tintColor: sp.tintColor } : {}),
              ...(!gm.isIdentity ? { transform: gm } : {}),
              ...(deformPositions && deformUvs && deformIndices
                ? { deformPositions, deformUvs, deformIndices }
                : {}),
            });
          }
          if (copies.length > 0) ghostMap.set(l.id, copies);
        }
      }
    }
  }

  const opacity = view?.onion?.opacity ?? 0.35;
  // Reuse only the direct children's original slots, never mutate project layers.
  let rigOrder: Map<string, number> | undefined;
  if (rigEvaluations) for (const [id, ev] of rigEvaluations) {
    if (!Object.keys(ev.zOrder).length || byId.get(id)?.layerType !== 'group') continue;
    const slots = [...(children.get(id) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const ids = sortBoundLayerIdsByRigZOrder(slots.map(child => child.id), ev.zOrder);
    ids.forEach((childId, i) => {
      if (childId !== slots[i].id) (rigOrder ??= new Map()).set(childId, slots[i].sortOrder);
    });
  }
  const shown = layers.map((layer) => {
    const order = rigOrder?.get(layer.id);
    const l = order === undefined ? layer : { ...layer, sortOrder: order, renderRigOrder: order };
    const baseM = worldTransforms?.get(l.id) ?? IDENTITY_AFFINE;
    const rigM = rigRigidTransforms?.get(l.id);
    const withRig = rigM ? multiplyAffine(rigM, baseM) : baseM;
    const mpM = multiplaneMatrices?.get(l.id);
    const withMp = mpM ? composeMultiplaneTransform(withRig, mpM) : withRig;
    const ltM = lightTransformOf.get(l.id);
    const m = ltM ? multiplyAffine(ltM, withMp) : withMp;
    const kfOpacity = localOpacities?.get(l.id);
    const baseOpacity = kfOpacity === undefined ? l.opacity : Math.max(0, Math.min(1, l.opacity * kfOpacity));
    const depthBlur = multiplaneBlurs?.get(l.id);
    const depthZ = multiplaneDepths?.get(l.id);
    const rd = rigSkinPayloads?.get(l.id) ?? deformPayloads?.get(l.id);
    const rmb = motionBlurMap?.get(l.id);
    const rgh = ghostMap?.get(l.id);
    const withTransform = m && !m.isIdentity ? { renderTransform: m } : null;
    const withOpacity = kfOpacity === undefined ? null : { opacity: baseOpacity, renderOpacityApplied: true as const };
    const withDepth =
      depthBlur !== undefined || depthZ !== undefined
        ? {
            ...(depthBlur !== undefined ? { renderDepthBlur: depthBlur, renderDepthLowRes: multiplaneLowRes } : {}),
            ...(depthZ !== undefined ? { renderDepthZ: depthZ } : {}),
          }
        : null;
    const withDeform = rd ? { renderDeform: rd } : null;
    const shape = l.meta?.vectorShapeKeys?.length ? { renderShapeFrame: time } : null;
    const withBlur = rmb ? { renderMotionBlur: rmb } : null;
    const withGhosts = rgh ? { renderGhosts: rgh } : null;
    const withKf = shape || withTransform || withOpacity || withDepth || withDeform || withBlur || withGhosts
      ? { ...shape, ...withTransform, ...withOpacity, ...withDepth, ...withDeform, ...withBlur, ...withGhosts }
      : null;
    if (allowed && !allowed.has(l.id) && l.layerType !== 'group') {
      return withKf ? { ...l, isVisible: false, ...withKf } : { ...l, isVisible: false };
    }
    const state = celState.get(l.id);
    if (hidden.has(l.id) && !state) {
      return withKf ? { ...l, isVisible: false, ...withKf } : { ...l, isVisible: false };
    }
    if (state?.light !== undefined) {
      if (!l.isVisible) return withKf ? { ...l, ...withKf } : l;
      const lightShade = state.tintShade ? ({ onionMode: 'shade' } as const) : null;
      return l.layerType === 'group' || state.tint === undefined
        ? { ...l, ...withKf, opacity: baseOpacity * state.light }
        : { ...l, ...withKf, opacity: baseOpacity * state.light, onionTint: state.tint, ...lightShade };
    }
    if (state?.fade !== undefined) {
      if (!l.isVisible) return withKf ? { ...l, ...withKf } : l;
      const faded = opacity * state.fade * (kfOpacity ?? 1);
      const onionShade = state.tintShade ? ({ onionMode: 'shade' } as const) : null;
      return l.layerType === 'group' || state.tint === undefined
        ? { ...l, ...withKf, opacity: faded }
        : { ...l, ...withKf, opacity: faded, onionTint: state.tint, ...onionShade };
    }
    const inherited = tintOf.get(l.id);
    if (inherited !== undefined && l.layerType !== 'group' && l.layerType !== 'mask') {
      const inhShade = inherited.shade ? ({ onionMode: 'shade' } as const) : null;
      return { ...l, onionTint: inherited.tint, ...inhShade, ...withKf };
    }
    return withKf ? { ...l, ...withKf } : l;
  });
  return guides.size ? shown.map((l) => (guides.has(l.id) ? { ...l, guideOnly: true } : l)) : shown;
}

/**
 * One frame's picture as a string, for telling frames apart: every layer really on screen (it and
 * every group around it shown) with its opacity and keyframe transform. Same string = same picture.
 */
export function frameSignature(
  list: ReadonlyArray<AnimLayer & { renderTransform?: Affine2D; renderAdjustmentKey?: string; renderVideoTime?: number; renderDepthBlur?: number; renderShapeFrame?: number; renderDeform?: RenderDeformPayload; renderMotionBlur?: RenderMotionBlurPayload; renderGhosts?: RenderGhostCopy[]; renderRigOrder?: number }>,
  /** More per shown layer (RAM Proxy: its pixel version), so a repaint changes the string too */
  extra?: (layer: AnimLayer) => string
): string {
  const byId = new Map<string, AnimLayer>();
  for (const l of list) byId.set(l.id, l);
  const shown = new Map<string, boolean>();
  const isShown = (l: AnimLayer, depth: number): boolean => {
    const known = shown.get(l.id);
    if (known !== undefined) return known;
    const parent = l.parentId ? byId.get(l.parentId) : undefined;
    const on = l.isVisible && (!parent || depth > 32 || isShown(parent, depth + 1));
    shown.set(l.id, on);
    return on;
  };
  let s = '';
  for (const l of list) {
    if (!isShown(l, 0)) continue;
    s += `${l.id}:${l.opacity.toFixed(3)}`;
    if (l.renderRigOrder !== undefined) s += `^z${l.renderRigOrder}`;
    const m = l.renderTransform;
    if (m && !m.isIdentity) s += `@${m.a.toFixed(4)},${m.b.toFixed(4)},${m.c.toFixed(4)},${m.d.toFixed(4)},${m.tx.toFixed(2)},${m.ty.toFixed(2)}`;
    if (l.renderAdjustmentKey) s += `~${l.renderAdjustmentKey}`;
    if (l.renderVideoTime !== undefined) s += `>${l.renderVideoTime}`;
    if (l.renderDepthBlur !== undefined && l.renderDepthBlur > 0) s += `*b${l.renderDepthBlur.toFixed(2)}`;
    if (l.renderShapeFrame !== undefined) s += '^v' + l.renderShapeFrame;
    if (l.renderDeform) s += `^d${l.renderDeform.hash}:${l.renderDeform.key}${l.renderDeform.positions ? "" : "?"}`;
    if (l.renderMotionBlur) s += `!m${l.renderMotionBlur.vx.toFixed(1)},${l.renderMotionBlur.vy.toFixed(1)}`;
    if (l.renderGhosts?.length) s += `!g${l.renderGhosts.length}`;
    if (extra) s += `#${extra(l)}`;
    s += '|';
  }
  return s;
}

/**
 * GIF / video frames from `start` to `end`: one segment per distinct picture, so a held drawing is
 * one longer frame, while a drawing that only moves by keyframes gets a frame for every step.
 * `only`: the animation folders being exported (null = everything).
 */
export function exportSegments<T extends AnimLayer>(
  layers: T[],
  start: number,
  end: number,
  only: Set<string> | null,
  canvasWidth: number,
  canvasHeight: number,
  /** Frames per second: what a video shows depends on it */
  fps?: number,
): Array<{ time: number; hold: number }> {
  const segments: Array<{ time: number; hold: number }> = [];
  let keyAt: (t: number) => string;
  if (layers.some((l) => l.meta?.vectorShapeKeys?.length || l.meta?.keyframes?.length || l.meta?.adjustmentKeys?.length || l.meta?.depth?.z || l.meta?.deformAnim?.enabled || l.meta?.rig?.enabled || l.meta?.motionBlur?.enabled || l.meta?.motionBlur?.ghosting?.enabled || l.meta?.camera?.multiplane?.enabled || l.meta?.camera?.multiplane?.dof?.enabled || videoOf(l))) {
    keyAt = (t) => frameSignature(animationDisplay(layers, { time: t, activeFolderId: null, onion: null, only, fps, exporting: true }, canvasWidth, canvasHeight));
  } else {
    // Nothing moves by keyframes: the picture changes only where a track's drawing does, so the
    // drawings on screen are the key (a long timeline plans in a few ms, also on a phone)
    const tracks = layers.filter((l) => isAnimationFolder(l) && (!only || only.has(l.id))).map((f) => celEntriesOf(layers, f.id));
    keyAt = (t) => tracks.map((entries) => celLayerOf(entries[entryIndexAt(entries, t)]) ?? '-').join('|');
  }
  let last: string | null = null;
  for (let t = start; t <= end; t++) {
    const key = keyAt(t);
    if (key === last) segments[segments.length - 1].hold++;
    else segments.push({ time: t, hold: 1 });
    last = key;
  }
  return segments;
}

/** 高速翻頁: drawings on each side of the frame being drawn that a scrub flips through */
export const FLIP_SCRUB_SPAN = 3;
/** Horizontal pointer travel (CSS px) from one drawing to the next while scrubbing */
export const FLIP_SCRUB_STEP_PX = 24;

/**
 * The frames a drawing-aware flip stops on: where each drawing of the track starts (blank frames
 * and the rest of a hold skipped, a drawing repeated right after itself counted once), up to
 * `span` drawings on each side of the one at `time`. `origin` is that drawing's index in `frames`.
 */
export function drawingStops(entries: ReadonlyArray<CelEntry>, time: number, span = FLIP_SCRUB_SPAN): { frames: number[]; origin: number } {
  const stops: Array<{ start: number; end: number }> = [];
  let start = 0;
  let last: string | null = null;
  for (const e of entries) {
    const gap = e.gapBefore ?? 0;
    if (gap > 0) {
      start += gap;
      last = null;
    }
    const id = celLayerOf(e);
    if (id && id === last && stops.length) stops[stops.length - 1].end = start + e.hold - 1;
    else if (id) stops.push({ start, end: start + e.hold - 1 });
    last = id;
    start += e.hold;
  }
  if (!stops.length) return { frames: [], origin: -1 };
  let at = stops.findIndex((s) => time >= s.start && time <= s.end);
  if (at < 0) {
    // On a blank frame (or past the end): the drawing before it, else the first one after
    for (let i = stops.length - 1; i >= 0; i--) if (stops[i].start <= time) { at = i; break; }
    if (at < 0) at = 0;
  }
  const lo = Math.max(0, at - Math.max(0, span));
  const hi = Math.min(stops.length - 1, at + Math.max(0, span));
  return { frames: stops.slice(lo, hi + 1).map((s) => s.start), origin: at - lo };
}

/** The stop a scrub has reached after `dx` CSS px of horizontal travel (clamped to the ends) */
export function scrubStopIndex(origin: number, dx: number, count: number, stepPx = FLIP_SCRUB_STEP_PX): number {
  if (count <= 0) return -1;
  const steps = Math.trunc(dx / Math.max(1, stepPx));
  return Math.max(0, Math.min(count - 1, origin + steps));
}

/** The nearest other drawing before (-1) or after (1) the frame (the first onion skin on that side) */
export function onionNeighbour(entries: ReadonlyArray<CelEntry>, time: number, step: -1 | 1): string | null {
  const idx = entryIndexAt(entries as CelEntry[], time);
  if (idx < 0) return null;
  const shown = celLayerOf(entries[idx]);
  for (let i = idx + step; i >= 0 && i < entries.length; i += step) {
    const id = celLayerOf(entries[i]);
    if (id && id !== shown) return id;
  }
  return null;
}

const ONION_KEY = 'atelier_onion_skin';
/** Per-drawing onion strengths as saved: up to 10 values 0–1, anything else dropped (= the even fade) */
const cleanFades = (v: unknown): number[] | undefined => {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out = v.slice(0, MAX_ONION).map((n) => {
    const x = Number(n);
    return Number.isFinite(x) ? Math.round(Math.max(0, Math.min(1, x)) * 100) / 100 : 1;
  });
  return out;
};
const LOOP_KEY = 'atelier_anim_loop';
const FLIP_SPAN_KEY = 'atelier_anim_flip_span';
const PLAYBACK_KEY = 'atelier_anim_playback_v1';
/** Frame rates offered by the timeline and the playback panel (3 to 30) */
export const ANIMATION_FPS_CHOICES = [3, 6, 8, 10, 12, 15, 24, 25, 30] as const;
/** Playback speed choices (this viewer's own; the frame rate of the animation stays as it is) */
export const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
export const clampPlaybackSpeed = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(PLAYBACK_SPEEDS[0], Math.min(PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1], n)) : 1;
};
/** A gap between ticks longer than this (a hidden tab gets none) restarts the count instead of jumping ahead */
const RESYNC_AFTER_MS = 500;
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
// Display-synced ticks in the app; a timer where there is no screen (scripts)
const requestFrame = (cb: (now: number) => void): number =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (setTimeout(() => cb(nowMs()), 16) as unknown as number);
const cancelFrame = (id: number) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

export interface ExternalPlaybackClockSample {
  frame: number;
  ended: boolean;
}

export type ExternalPlaybackClock = () => ExternalPlaybackClockSample | null;

/**
 * This viewer's player: the frame on screen, playback, playback range and onion skin are their
 * own (as in CSP); the cels and their timing are layers, synced like any layer.
 */
export class AnimationEngine {
  private fps = 12;
  private playing = false;
  private loop = true;
  private time = 0;
  private length = 1;
  private range: { start: number; end: number } | null = null;
  /** Pending animation-frame callback while playing (0 = none) */
  private rafId = 0;
  /** Playback counts frames from here: when it (re)started and the frame it was on */
  private clock = { at: 0, frame: 0, lastTick: 0, shown: 0 };
  /** 外部硬體時鐘（例如音訊主時鐘）；啟用時在 ×1 且允許掉格模式下接管影格推進 */
  private externalClock: ExternalPlaybackClock | null = null;
  /** Playback speed ×, and whether a slow screen may skip frames to keep the timing (off: every frame shows, slower) */
  private speed = 1;
  private dropFrames = true;
  /** Flipbook (手翻書): frame to return to on release, span N to each side, and active timer */
  private flipOrigin: number | null = null;
  private flipSpan = 2;
  private flipTimer: ReturnType<typeof setInterval> | null = null;
  /** RAM Proxy & Disk Cache (A4.2): personal switches, direction & cached frames */
  private ramProxy = loadRamProxyEnabled();
  private playDirection: 1 | -1 = 1;
  private cachedFrames: readonly number[] = [];
  private diskCachedFrames: readonly number[] = [];
  private cacheSummary = {
    ramFrames: 0,
    ramBytes: 0,
    ramBudgetBytes: 0,
    diskFrames: 0,
    diskBytes: 0,
    diskBudgetBytes: 0,
    diskDegraded: false,
    diskDegradedReason: null as string | null,
  };
  private diskCacheLimitMb = 1024;
  private onCacheChangeListeners: Array<(frames: readonly number[]) => void> = [];
  private onDiskCacheChangeListeners: Array<(frames: readonly number[]) => void> = [];
  private onDiskCacheLimitListeners: Array<(mb: number) => void> = [];
  private onCacheClearListeners: Array<() => void> = [];
  private onDiskRetryListeners: Array<() => void> = [];

  private onionSkinConfig: OnionSkinConfig = {
    enabled: true,
    prevColor: '#ef4444',
    nextColor: '#10b981',
    opacity: 0.35,
    prevFramesCount: 1,
    nextFramesCount: 1,
    mode: 'tint',
  };

  // byUser: the viewer moved (timeline, playback); false when the timeline changed under them
  private onFrameChangeListeners: Array<(time: number, byUser: boolean) => void> = [];
  private onPlaybackStateChangeListeners: Array<(isPlaying: boolean) => void> = [];

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(ONION_KEY) || 'null');
      if (saved && typeof saved === 'object') this.onionSkinConfig = AnimationEngine.cleanOnion({ ...this.onionSkinConfig, ...saved });
      this.loop = localStorage.getItem(LOOP_KEY) !== '0';
      const playback = JSON.parse(localStorage.getItem(PLAYBACK_KEY) || 'null');
      if (playback && typeof playback === 'object') {
        this.speed = clampPlaybackSpeed(playback.speed);
        this.dropFrames = playback.dropFrames !== false;
      }
      const savedFlip = Number(localStorage.getItem(FLIP_SPAN_KEY));
      if (Number.isFinite(savedFlip) && savedFlip >= 1) {
        this.flipSpan = Math.max(1, Math.min(MAX_FLIP_SPAN, Math.round(savedFlip)));
      }
    } catch {
      // storage blocked: defaults
    }
  }

  private static cleanOnion(c: OnionSkinConfig): OnionSkinConfig {
    const count = (n: number) => Math.max(0, Math.min(MAX_ONION, Math.round(Number(n) || 0)));
    return {
      enabled: Boolean(c.enabled),
      prevColor: /^#[0-9a-f]{6}$/i.test(c.prevColor) ? c.prevColor : '#ef4444',
      nextColor: /^#[0-9a-f]{6}$/i.test(c.nextColor) ? c.nextColor : '#10b981',
      opacity: Math.max(0.05, Math.min(0.9, Number(c.opacity) || 0.35)),
      prevFramesCount: count(c.prevFramesCount),
      nextFramesCount: count(c.nextFramesCount),
      mode: ONION_MODES.includes(c.mode as OnionMode) ? c.mode : 'tint',
      keysOnly: Boolean(c.keysOnly),
      ...(cleanFades(c.prevFades) ? { prevFades: cleanFades(c.prevFades) } : {}),
      ...(cleanFades(c.nextFades) ? { nextFades: cleanFades(c.nextFades) } : {}),
    };
  }

  public getFps(): number {
    return this.fps;
  }

  /** 綁定或解除外部播放主時鐘（如 Web Audio 硬體時鐘）。 */
  public setExternalClock(clock: ExternalPlaybackClock | null) {
    this.externalClock = clock;
  }

  public setFps(fps: number) {
    const next = Math.max(1, Math.min(60, Math.round(fps) || 12));
    if (next === this.fps) return;
    this.fps = next;
    // Keeps playing: the new speed counts from the frame on screen
    if (this.playing) {
      this.startClock(nowMs());
      this.notifyPlaybackState();
    }
  }

  /** Timeline length in frames (the longest track); keeps the frame on screen where possible */
  public setLength(frames: number) {
    const next = Math.max(1, Math.round(frames) || 1);
    if (next === this.length) return;
    this.length = next;
    if (this.range && this.range.start >= next) this.range = null;
    else if (this.range) this.range = { start: this.range.start, end: Math.min(this.range.end, next - 1) };
    if (this.time >= next + TIMELINE_SLACK) {
      this.time = next - 1;
      this.notifyFrameChange(false);
    }
  }

  public getLength(): number {
    return this.length;
  }

  public getTime(): number {
    return this.time;
  }

  public getIsPlaying(): boolean {
    return this.playing;
  }

  /** Playback loops inside the range (both ends included); null = the whole timeline */
  public getRange() {
    return this.range ? { ...this.range } : null;
  }

  public setRange(range: { start: number; end: number } | null) {
    if (!range) this.range = null;
    else {
      const a = Math.max(0, Math.min(this.length - 1, Math.round(range.start)));
      const b = Math.max(0, Math.min(this.length - 1, Math.round(range.end)));
      this.range = { start: Math.min(a, b), end: Math.max(a, b) };
      if (this.playing && this.time > this.range.end) {
        const span = Math.max(1, this.range.end - this.range.start + 1);
        this.time = this.loop
          ? this.range.start + ((((this.time - this.range.start) % span) + span) % span)
          : this.range.end;
      } else if (this.playing && this.time < this.range.start) {
        this.time = this.range.start;
      }
    }
    this.notifyFrameChange(false);
    if (this.playing) {
      this.startClock(nowMs());
      this.notifyPlaybackState();
    }
  }

  public getOnionSkinConfig(): OnionSkinConfig {
    return { ...this.onionSkinConfig };
  }

  public setOnionSkinConfig(config: Partial<OnionSkinConfig>) {
    this.onionSkinConfig = AnimationEngine.cleanOnion({ ...this.onionSkinConfig, ...config });
    try {
      localStorage.setItem(ONION_KEY, JSON.stringify(this.onionSkinConfig));
    } catch {
      // storage blocked: kept for this session
    }
    this.notifyFrameChange(false); // the canvas redraws the neighbouring cels
  }

  public togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }

  public getPlaybackSpeed(): number {
    return this.speed;
  }

  public getDropFrames(): boolean {
    return this.dropFrames;
  }

  /** Speed × and frame dropping are this viewer's own (saved on this device), never the animation's timing */
  public setPlaybackOptions(opts: { speed?: number; dropFrames?: boolean }) {
    const speed = opts.speed === undefined ? this.speed : clampPlaybackSpeed(opts.speed);
    const dropFrames = opts.dropFrames ?? this.dropFrames;
    if (speed === this.speed && dropFrames === this.dropFrames) return;
    this.speed = speed;
    this.dropFrames = dropFrames;
    try {
      localStorage.setItem(PLAYBACK_KEY, JSON.stringify({ speed, dropFrames }));
    } catch {
      // storage blocked: kept for this session
    }
    if (this.playing) this.startClock(nowMs());
    this.notifyPlaybackState();
  }

  /**
   * 全片播放: plays from frame 0 to the end of the timeline without the range or looping; at the end
   * `next` moves on (it switches the shot and returns true) or ends the film (false).
   */
  private film: (() => boolean) | null = null;

  public playFilm(next: () => boolean) {
    this.film = next;
    this.goTo(0);
    this.playing = true;
    this.notifyPlaybackState();
    this.startClock(nowMs());
    this.scheduleTick();
  }

  public isPlayingFilm(): boolean {
    return this.playing && this.film !== null;
  }

  public play() {
    this.film = null;
    const span = this.range ? this.range.end - this.range.start + 1 : this.length;
    if (this.playing || span < 2) return;
    if (this.range && (this.time < this.range.start || this.time > this.range.end)) this.goTo(this.range.start);
    else if (this.time >= (this.range?.end ?? this.length - 1)) this.goTo(this.range?.start ?? 0); // from the top again
    this.playing = true;
    this.notifyPlaybackState();
    this.startClock(nowMs());
    this.scheduleTick();
  }

  public pause() {
    this.film = null;
    if (!this.playing) return;
    this.playing = false;
    if (this.rafId) {
      cancelFrame(this.rafId);
      this.rafId = 0;
    }
    this.notifyPlaybackState();
  }

  /** Playback counts frames from the frame on screen, now */
  private startClock(now: number) {
    this.clock = { at: now, frame: this.time, lastTick: now, shown: this.time };
  }

  private scheduleTick() {
    if (!this.rafId) this.rafId = requestFrame((now) => {
      this.rafId = 0;
      if (!this.playing) return;
      this.tick(now);
      if (this.playing) this.scheduleTick();
    });
  }

  /**
   * Shows the frame the clock is on. A slow screen skips frames to keep the timing; after a pause
   * in the ticks (a background tab) or a move by hand, playback goes on from the frame on screen.
   */
  private tick(now: number) {
    const film = this.film;
    const start = film ? 0 : this.range?.start ?? 0;
    const end = film ? this.length - 1 : this.range?.end ?? this.length - 1;
    const loop = film ? false : this.loop;
    const manualSeek = this.time !== this.clock.shown;
    const extSample = !manualSeek && this.dropFrames && this.speed === 1 && this.externalClock
      ? this.externalClock()
      : null;

    let next: { frame: number; ended: boolean };
    if (extSample) {
      // 由硬體音訊主時鐘決定影格，不做 RESYNC_AFTER_MS 重置，卡頓後立刻跳回與聲音對齊
      next = { frame: extSample.frame, ended: extSample.ended };
      this.clock = { at: now, frame: extSample.frame, lastTick: now, shown: extSample.frame };
    } else {
      if (now - this.clock.lastTick > RESYNC_AFTER_MS || manualSeek) this.startClock(now);
      this.clock.lastTick = now;
      // A shot in a film ends once its last frame has had its time, like a play that doesn't loop
      if (this.dropFrames) {
        next = playbackFrame(this.clock.frame, (now - this.clock.at) * this.speed, this.fps, start, end, loop);
      } else {
        // Every frame shows: one step per due tick; a slow screen plays slower instead of skipping
        const stepMs = 1000 / (this.fps * this.speed);
        if (now - this.clock.at < stepMs) return;
        next = playbackFrame(this.time, 1000 / this.fps, this.fps, start, end, loop);
        this.clock.at = Math.max(this.clock.at + stepMs, now - stepMs);
      }
    }
    const { frame, ended } = next;
    if (frame !== this.time) this.setFrameInternal(frame, false);
    this.clock.shown = this.time;
    if (ended && film) {
      if (film()) {
        this.setFrameInternal(0, false);
        this.startClock(now);
      } else {
        this.pause();
      }
      return;
    }
    if (ended) this.pause(); // played once: stays on the last frame
  }

  /** Loop playback (CSP 重複播放); off, playback stops on the last frame. This viewer's own */
  public getLoop(): boolean {
    return this.loop;
  }

  public setLoop(loop: boolean) {
    this.loop = loop;
    try {
      localStorage.setItem(LOOP_KEY, loop ? '1' : '0');
    } catch {
      // storage blocked: kept for this session
    }
    this.notifyPlaybackState();
  }

  /** First / last frame of the playback range (the whole timeline without one) */
  public goToStart() {
    this.goTo(this.range?.start ?? 0);
  }

  public goToEnd() {
    this.goTo(this.range?.end ?? this.length - 1);
  }

  public goToNextFrame() {
    this.goTo(this.time + 1 >= this.length ? 0 : this.time + 1);
  }

  public goToPrevFrame() {
    this.goTo(this.time - 1 < 0 ? this.length - 1 : this.time - 1);
  }

  private setFrameInternal(time: number, byUser: boolean) {
    const next = Math.max(0, Math.min(Math.round(time) || 0, this.length - 1 + TIMELINE_SLACK));
    if (next !== this.time) this.playDirection = next > this.time ? 1 : -1;
    this.time = next;
    this.notifyFrameChange(byUser);
  }

  /** Also past the end (up to TIMELINE_SLACK frames): a frame to put a cel on. Playback stays inside the length */
  public goTo(time: number) {
    const next = Math.max(0, Math.min(Math.round(time) || 0, this.length - 1 + TIMELINE_SLACK));
    if (next !== this.time) this.playDirection = next > this.time ? 1 : -1;
    this.time = next;
    this.notifyFrameChange(true);
  }

  public getPlaybackDirection(): 1 | -1 {
    if (this.speed < 0) return -1;
    return this.playDirection;
  }

  /** Personal flipbook span N (1..MAX_FLIP_SPAN frames on each side of the current frame) */
  public getFlipSpan(): number {
    return this.flipSpan;
  }

  public setFlipSpan(span: number) {
    const next = Math.max(1, Math.min(MAX_FLIP_SPAN, Math.round(Number(span) || 1)));
    if (next === this.flipSpan) return;
    this.flipSpan = next;
    try {
      localStorage.setItem(FLIP_SPAN_KEY, String(next));
    } catch {
      // storage blocked: kept for this session
    }
    this.notifyFrameChange(false);
  }

  public isFlipping(): boolean {
    return this.flipOrigin !== null;
  }

  /** Peek at `origin + offset` while holding a flip key; call `endFlip()` on release to snap back */
  public flip(offset: number) {
    if (this.playing) this.pause();
    if (this.flipOrigin === null) this.flipOrigin = this.time;
    const target = Math.max(0, Math.min(this.length - 1, this.flipOrigin + Math.round(offset)));
    if (target !== this.time) {
      this.time = target;
      this.notifyFrameChange(true);
    }
  }

  /** Hold-to-flip ping-pong loop between [origin - N, origin + N]; release via `endFlip()` snaps back */
  public startFlipLoop() {
    if (this.flipTimer !== null) return;
    if (this.playing) this.pause();
    if (this.flipOrigin === null) this.flipOrigin = this.time;
    const origin = Math.max(0, Math.min(this.length - 1, this.flipOrigin));
    const lo = Math.max(0, origin - this.flipSpan);
    const hi = Math.min(this.length - 1, origin + this.flipSpan);
    if (lo >= hi) return;
    const seq: number[] = [];
    for (let f = lo; f <= hi; f++) seq.push(f);
    for (let f = hi - 1; f > lo; f--) seq.push(f);
    // Start immediately on a neighbour so holding feels instant
    let idx = seq.indexOf(origin);
    if (idx < 0) idx = 0;
    const step = () => {
      idx = (idx + 1) % seq.length;
      const next = seq[idx];
      if (next !== this.time) {
        this.time = next;
        this.notifyFrameChange(true);
      }
    };
    step();
    const intervalMs = Math.max(40, Math.round(1000 / Math.max(1, this.fps)));
    this.flipTimer = setInterval(step, intervalMs);
  }

  /**
   * 高速翻頁: shows `frame` while a flip key or the flip button is held (a running flip loop
   * stops); `endFlip()` returns to the frame flipping started on.
   */
  public flipTo(frame: number) {
    if (this.flipTimer !== null) {
      clearInterval(this.flipTimer);
      this.flipTimer = null;
    }
    if (this.playing) this.pause();
    if (this.flipOrigin === null) this.flipOrigin = this.time;
    const target = Math.max(0, Math.min(Math.round(frame) || 0, this.length - 1 + TIMELINE_SLACK));
    if (target !== this.time) {
      this.time = target;
      this.notifyFrameChange(true);
    }
  }

  /** The frame flipping started on (null when not flipping) */
  public getFlipOrigin(): number | null {
    return this.flipOrigin;
  }

  /** End flipbook preview and snap playhead back to where flipping started (no undo record) */
  public endFlip() {
    if (this.flipTimer !== null) {
      clearInterval(this.flipTimer);
      this.flipTimer = null;
    }
    if (this.flipOrigin === null) return;
    const origin = this.flipOrigin;
    this.flipOrigin = null;
    if (this.time !== origin) {
      this.time = Math.max(0, Math.min(origin, this.length - 1 + TIMELINE_SLACK));
      this.notifyFrameChange(true);
    }
  }

  /** RAM Proxy (播放預快取) on for this viewer: playback reuses finished frames' pictures */
  public getRamProxyEnabled(): boolean {
    return this.ramProxy;
  }

  public setRamProxyEnabled(on: boolean) {
    if (on === this.ramProxy) return;
    this.ramProxy = on;
    saveRamProxyEnabled(on);
    if (!on) this.cachedFrames = [];
    for (const cb of [...this.onCacheChangeListeners]) cb(this.cachedFrames);
  }

  /** Frames whose picture is in the RAM Proxy cache now (ascending), for the ruler's green bar */
  public getCachedFrames(): readonly number[] {
    return this.cachedFrames;
  }

  public setCachedFrames(frames: readonly number[]) {
    const prev = this.cachedFrames;
    if (prev.length === frames.length && prev.every((f, i) => f === frames[i])) return;
    this.cachedFrames = frames.slice();
    for (const cb of [...this.onCacheChangeListeners]) cb(this.cachedFrames);
  }

  public onCacheChange(cb: (frames: readonly number[]) => void) {
    this.onCacheChangeListeners.push(cb);
    return () => {
      this.onCacheChangeListeners = this.onCacheChangeListeners.filter((l) => l !== cb);
    };
  }

  public getDiskCachedFrames(): readonly number[] {
    return this.diskCachedFrames;
  }

  public setDiskCachedFrames(frames: readonly number[]) {
    const prev = this.diskCachedFrames;
    if (prev.length === frames.length && prev.every((f, i) => f === frames[i])) return;
    this.diskCachedFrames = frames.slice();
    for (const cb of [...this.onDiskCacheChangeListeners]) cb(this.diskCachedFrames);
  }

  public onDiskCacheChange(cb: (frames: readonly number[]) => void) {
    this.onDiskCacheChangeListeners.push(cb);
    return () => {
      this.onDiskCacheChangeListeners = this.onDiskCacheChangeListeners.filter((l) => l !== cb);
    };
  }

  public getDiskCacheLimitMb(): number {
    return this.diskCacheLimitMb;
  }

  public setDiskCacheLimitMb(mb: number) {
    const next = Math.max(0, Math.round(Number(mb) || 0));
    if (next === this.diskCacheLimitMb) return;
    this.diskCacheLimitMb = next;
    for (const cb of [...this.onDiskCacheLimitListeners]) cb(next);
  }

  public onDiskCacheLimitChange(cb: (mb: number) => void) {
    this.onDiskCacheLimitListeners.push(cb);
    return () => {
      this.onDiskCacheLimitListeners = this.onDiskCacheLimitListeners.filter((l) => l !== cb);
    };
  }

  public getPlaybackCacheSummary() {
    return { ...this.cacheSummary };
  }

  public setPlaybackCacheSummary(summary: typeof this.cacheSummary) {
    this.cacheSummary = { ...summary };
  }

  public requestClearPlaybackCache() {
    this.cachedFrames = [];
    this.diskCachedFrames = [];
    for (const cb of [...this.onCacheClearListeners]) cb();
    for (const cb of [...this.onCacheChangeListeners]) cb(this.cachedFrames);
    for (const cb of [...this.onDiskCacheChangeListeners]) cb(this.diskCachedFrames);
  }

  public onCacheClearRequest(cb: () => void) {
    this.onCacheClearListeners.push(cb);
    return () => {
      this.onCacheClearListeners = this.onCacheClearListeners.filter((l) => l !== cb);
    };
  }

  public requestRetryDiskCache() {
    for (const cb of [...this.onDiskRetryListeners]) cb();
  }

  public onDiskRetryRequest(cb: () => void) {
    this.onDiskRetryListeners.push(cb);
    return () => {
      this.onDiskRetryListeners = this.onDiskRetryListeners.filter((l) => l !== cb);
    };
  }

  public onFrameChange(cb: (time: number, byUser: boolean) => void) {
    this.onFrameChangeListeners.push(cb);
    return () => {
      this.onFrameChangeListeners = this.onFrameChangeListeners.filter((l) => l !== cb);
    };
  }

  public onPlaybackStateChange(cb: (isPlaying: boolean) => void) {
    this.onPlaybackStateChangeListeners.push(cb);
    return () => {
      this.onPlaybackStateChangeListeners = this.onPlaybackStateChangeListeners.filter((l) => l !== cb);
    };
  }

  private notifyFrameChange(byUser: boolean) {
    for (const cb of this.onFrameChangeListeners) cb(this.time, byUser);
  }

  private notifyPlaybackState() {
    for (const cb of this.onPlaybackStateChangeListeners) cb(this.playing);
  }

  public destroy() {
    this.endFlip();
    this.pause();
    this.onFrameChangeListeners = [];
    this.onPlaybackStateChangeListeners = [];
    this.onCacheChangeListeners = [];
    this.onDiskCacheChangeListeners = [];
    this.onDiskCacheLimitListeners = [];
    this.onCacheClearListeners = [];
    this.onDiskRetryListeners = [];
  }
}
