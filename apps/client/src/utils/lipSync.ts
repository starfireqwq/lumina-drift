/**
 * Lip-sync mouth switching: a track holds one drawing per mouth shape (A I U E O, closed), and the
 * timeline shows them again as reuses on the frames where the mouth changes (by hand at the
 * playhead, or from the audio track's cue markers).
 */
import type { AudioCueMarker, AudioCueMouthShape } from '@atelier/shared';
import { celLayerOf, entryIndexAt, entryStart, type CelEntry } from '../engine/AnimationEngine';

export type LipShape = Exclude<AudioCueMouthShape, 'note'>;
export { analyzeAudioLipSync, lipSyncResultsToCueMarkers } from '../engine/autoLipSync';
export const LIP_SHAPES: readonly LipShape[] = ['A', 'I', 'U', 'E', 'O', 'closed'];
export type LipSyncMap = Partial<Record<LipShape, string>>;

const NAMES: Record<LipShape, string[]> = {
  A: ['a', 'あ', 'ア', '啊', 'ㄚ'],
  I: ['i', 'い', 'イ', '咿', '伊', 'ㄧ'],
  U: ['u', 'う', 'ウ', '嗚', '呜', 'ㄨ'],
  E: ['e', 'え', 'エ', '欸', '诶', 'ㄝ'],
  O: ['o', 'お', 'オ', '喔', '哦', 'ㄛ'],
  closed: ['closed', 'close', 'n', 'm', 'x', 'ん', 'ン', '閉', '闭', '閉口', '闭口', '閉嘴', '闭嘴'],
};

const norm = (s: string) => s.trim().toLowerCase().replace(/^(mouth|口型|口)[\s_\-:：]*/u, '').replace(/[\s_\-]*(mouth|口型)$/u, '');

/** A mouth shape a cel's name stands for ("A", "mouth_a", "あ", "閉" …), if any */
export function lipShapeOfName(name: string): LipShape | null {
  const n = norm(name);
  for (const shape of LIP_SHAPES) if (NAMES[shape].some((x) => x.toLowerCase() === n)) return shape;
  return null;
}

/** The saved choice for each shape where that cel still exists, else a cel named after the shape */
export function resolveLipSyncMap(cels: ReadonlyArray<{ id: string; label: string }>, saved: LipSyncMap = {}): LipSyncMap {
  const ids = new Set(cels.map((c) => c.id));
  const out: LipSyncMap = {};
  for (const shape of LIP_SHAPES) {
    const keep = saved[shape];
    if (keep && ids.has(keep)) out[shape] = keep;
    else {
      const named = cels.find((c) => lipShapeOfName(c.label) === shape);
      if (named) out[shape] = named.id;
    }
  }
  return out;
}

/** Mouth cues of the audio tracks, by frame (a later track wins a shared frame) */
export function lipSyncCues(markerLists: ReadonlyArray<ReadonlyArray<AudioCueMarker> | undefined>): Array<{ frame: number; shape: LipShape }> {
  const byFrame = new Map<number, LipShape>();
  for (const list of markerLists) {
    for (const cue of list ?? []) {
      const shape = cue.mouthShape;
      if (!shape || shape === 'note') continue;
      const frame = Math.max(0, Math.round(cue.frame));
      byFrame.set(frame, shape);
    }
  }
  return [...byFrame.entries()].sort((a, b) => a[0] - b[0]).map(([frame, shape]) => ({ frame, shape }));
}

export interface MouthPlan {
  /** Reuse (or blank) entries starting on a cue's frame: they show the new mouth instead */
  retarget: Array<{ entryId: string; ref: string }>;
  /** New reuses to put on these frames */
  add: Array<{ frame: number; celId: string }>;
}

/**
 * What it takes to show `celId` from each frame on: nothing where that mouth already shows (or the
 * previous cue had the same mouth), a new target for a reuse that starts right there, else a new
 * reuse on that frame. A drawn cel is never changed.
 */
export function planMouthPlacement(entries: ReadonlyArray<CelEntry>, items: ReadonlyArray<{ frame: number; celId: string }>): MouthPlan {
  const plan: MouthPlan = { retarget: [], add: [] };
  const sorted = [...items].sort((a, b) => a.frame - b.frame);
  let previous: { frame: number; celId: string } | null = null;
  for (const it of sorted) {
    const i = entryIndexAt(entries, it.frame);
    const entry = i >= 0 ? entries[i] : undefined;
    // Past the track's end (or in a gap) the last thing put down keeps showing
    const start = entry ? entryStart(entries, i) : -1;
    const startsHere = entry !== undefined && start === it.frame;
    const shown = previous && previous.frame >= start ? previous.celId : celLayerOf(entry);
    previous = { frame: it.frame, celId: it.celId };
    if (shown === it.celId) continue;
    if (startsHere && entry!.ref !== undefined) plan.retarget.push({ entryId: entry!.id, ref: it.celId });
    else plan.add.push({ frame: it.frame, celId: it.celId });
  }
  return plan;
}
