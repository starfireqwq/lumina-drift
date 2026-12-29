import type { CelEntry } from './AnimationEngine';

const AUTO_BREAK_KEY = 'atelier_anim_auto_break';
export function loadAutoBreakInstance(): boolean {
  try { return localStorage.getItem(AUTO_BREAK_KEY) === 'true'; } catch { return false; }
}
export function saveAutoBreakInstance(enabled: boolean) {
  try { localStorage.setItem(AUTO_BREAK_KEY, String(enabled)); } catch { /* Session state stays with the caller. */ }
}

/** Zero-based timeline. The caller allocates real layer ids and clones sourceId before painting.
 * Keep the original layer on one side so other references still resolve to its untouched pixels. */
export function planAutoBreakInstance(entries: readonly CelEntry[], targetFrame: number, folderId: string) {
  if (!Number.isSafeInteger(targetFrame) || targetFrame < 0 || !folderId) return null;
  let start = 0;
  for (const [index, entry] of entries.entries()) {
    start += entry.gapBefore ?? 0;
    if (targetFrame < start) return null;
    const before = targetFrame - start;
    if (before >= entry.hold) {
      start += entry.hold;
      continue;
    }
    const sourceId = entry.ref ?? entry.id;
    if (!sourceId || entry.blank || (entry.ref === undefined && entry.hold === 1)) return null;
    const after = entry.hold - before - 1;
    const parts: Array<{ kind: 'keep' | 'clone' | 'ref'; hold: number; ref?: string;
      gapBefore?: number; clipBreak?: boolean; open?: boolean }> = [];
    if (before) parts.push({ kind: 'keep', hold: before });
    parts.push({ kind: 'clone', hold: 1 });
    if (after) parts.push(before ? { kind: 'ref', hold: after, ref: sourceId } : { kind: 'keep', hold: after });
    parts[0].gapBefore = entry.gapBefore;
    parts[0].clipBreak = entry.clipBreak;
    parts[parts.length - 1].open = entry.open;
    return { folderId, index, entryId: entry.id, sourceId, targetFrame, before, after, parts };
  }
  return null;
}

type Bytes = Uint8Array | Uint8ClampedArray;
type Pixels = Bytes | Pick<ImageData, 'width' | 'height' | 'data'>;
type Frames = ReadonlyMap<string, Pixels> | Readonly<Record<string, Pixels>> | readonly Pixels[];

function pixelsAt(frames: Frames, id: string, index: number): Pixels | undefined {
  if (Array.isArray(frames)) return frames[index];
  if ('get' in frames && typeof frames.get === 'function') return frames.get(id);
  return Object.prototype.hasOwnProperty.call(frames, id)
    ? (frames as Readonly<Record<string, Pixels>>)[id] : undefined;
}

function identical(a: Pixels, b: Pixels) {
  if (('data' in a) !== ('data' in b)) return false;
  if ('data' in a && 'data' in b && (a.width !== b.width || a.height !== b.height)) return false;
  const x = 'data' in a ? a.data : a;
  const y = 'data' in b ? b.data : b;
  if (!x.length || x.length !== y.length) return false;
  // One comparison per adjacent pair. Early exit and no hash collisions.
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** Apply the entire before/after pair in one history transaction. Retain the original
 * layers for undo and redirect existing instances to avoid reference chains. */
export function planRecomputeExposure(framesPixels: Frames, entries: readonly CelEntry[]) {
  const merges: { entryId: string; sourceId: string; index: number }[] = [];
  const redirect = new Map<string, string>();
  let previous: { id: string; pixels: Pixels } | undefined;
  for (const [index, entry] of entries.entries()) {
    const pixels = pixelsAt(framesPixels, entry.id, index);
    if (entry.ref !== undefined || entry.blank || entry.isGroup || !pixels) {
      previous = undefined;
      continue;
    }
    if (previous && !entry.gapBefore && !entry.clipBreak && identical(previous.pixels, pixels)) {
      redirect.set(entry.id, previous.id);
      merges.push({ entryId: entry.id, sourceId: previous.id, index });
    } else previous = { id: entry.id, pixels };
  }
  const before = entries.map(entry => ({ ...entry }));
  const after = before.map(entry => {
    const ref = redirect.get(entry.ref ?? entry.id);
    return ref ? { ...entry, ref, isGroup: true } : { ...entry };
  });
  return { merges, savedFrames: merges.length, before, after };
}
