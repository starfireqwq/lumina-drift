/** The rows of the timeline: how tall they are, which ones are folded, what a point or a box hits */

export const ROW_DEFAULT = 58;
export const ROW_MIN = 40;
export const ROW_MAX = 180;
/** A folded track: its name and how long each cel is */
export const ROW_FOLDED = 22;
/** Heights offered in the track menu */
export const ROW_PRESETS = { small: 42, medium: ROW_DEFAULT, large: 104 } as const;

export const clampRowHeight = (px: number) => Math.round(Math.max(ROW_MIN, Math.min(ROW_MAX, px)));

const heightKey = (phone: boolean) => (phone ? 'atelier_timeline_row_height_phone' : 'atelier_timeline_row_height');
export function readRowHeight(phone: boolean): number {
  try {
    const saved = Number(localStorage.getItem(heightKey(phone)));
    return saved > 0 ? clampRowHeight(saved) : ROW_DEFAULT;
  } catch {
    return ROW_DEFAULT;
  }
}
export function saveRowHeight(phone: boolean, px: number) {
  try { localStorage.setItem(heightKey(phone), String(clampRowHeight(px))); } catch { /* private mode */ }
}

const FOLDED_KEY = 'atelier_timeline_folded';
/** Folded tracks are remembered on this device; the oldest ones are forgotten */
const FOLDED_KEPT = 400;
export function readFolded(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}
export function saveFolded(ids: ReadonlySet<string>) {
  try { localStorage.setItem(FOLDED_KEY, JSON.stringify([...ids].slice(-FOLDED_KEPT))); } catch { /* private mode */ }
}

export interface RowSpot { id: string; top: number; height: number }

/** Rows one below the other */
export function layoutRows(rows: ReadonlyArray<{ id: string; height: number }>): { rows: RowSpot[]; height: number } {
  let top = 0;
  const out = rows.map(({ id, height }) => {
    const spot = { id, top, height };
    top += height;
    return spot;
  });
  return { rows: out, height: top };
}

/** First row whose bottom lies below `y` (rows.length when there is none) */
function firstBelow(rows: ReadonlyArray<RowSpot>, y: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].top + rows[mid].height > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The row at `y`; above the first and below the last it is that one */
export const rowAt = (rows: ReadonlyArray<RowSpot>, y: number): RowSpot | null =>
  rows.length ? rows[Math.min(rows.length - 1, firstBelow(rows, Math.max(0, y)))] : null;

/** Rows that show between two heights, `slack` px more on both sides: [first, end) */
export function rowsBetween(rows: ReadonlyArray<RowSpot>, from: number, to: number, slack = 0): [number, number] {
  const first = firstBelow(rows, from - slack);
  let end = first;
  while (end < rows.length && rows[end].top < to + slack) end++;
  return [first, end];
}

/** Where a dragged row lands: beside the row under the pointer, on the half the pointer is in */
export function dropBeside(rows: ReadonlyArray<RowSpot>, y: number): { id: string; side: 'above' | 'below'; line: number } | null {
  const row = rowAt(rows, y);
  if (!row) return null;
  const side = y < row.top + row.height / 2 ? 'above' : 'below';
  return { id: row.id, side, line: side === 'above' ? row.top : row.top + row.height };
}

export interface CelBox { fromFrame: number; toFrame: number; fromY: number; toY: number }

/** The cels a box touches, per track, in track order; a cel that may not be edited is left out */
export function celsInBox(
  rows: ReadonlyArray<RowSpot>,
  entriesOf: (rowId: string) => ReadonlyArray<{ id: string; hold: number; gapBefore?: number }> | null,
  box: CelBox,
  editable: (entryId: string) => boolean = () => true
): Map<string, string[]> {
  const left = Math.min(box.fromFrame, box.toFrame), right = Math.max(box.fromFrame, box.toFrame);
  const top = Math.min(box.fromY, box.toY), bottom = Math.max(box.fromY, box.toY);
  const out = new Map<string, string[]>();
  const [first, end] = rowsBetween(rows, top, bottom);
  for (let r = first; r < end; r++) {
    const entries = entriesOf(rows[r].id);
    if (!entries) continue;
    const ids: string[] = [];
    let at = 0;
    for (const e of entries) {
      const start = at + (e.gapBefore ?? 0);
      if (start >= right) break;
      at = start + e.hold;
      if (at > left && editable(e.id)) ids.push(e.id);
    }
    if (ids.length) out.set(rows[r].id, ids);
  }
  return out;
}

/** Cels picked on the timeline: on one track, or (`more`) on others as well */
export interface CelPick { folderId: string; ids: Set<string>; more?: ReadonlyMap<string, ReadonlySet<string>> }

export const pickedOn = (pick: CelPick | null, folderId: string): ReadonlySet<string> | null =>
  !pick ? null : pick.folderId === folderId ? pick.ids : pick.more?.get(folderId) ?? null;

export const pickGroups = (pick: CelPick | null): Array<{ folderId: string; ids: ReadonlySet<string> }> =>
  pick ? [{ folderId: pick.folderId, ids: pick.ids }, ...[...(pick.more ?? [])].map(([folderId, ids]) => ({ folderId, ids }))] : [];

export const pickCount = (pick: CelPick | null) => pickGroups(pick).reduce((n, g) => n + g.ids.size, 0);

/** `first`: the track that leads (the tools and the colouring work on it), when it is among them */
export function makePick(groups: ReadonlyMap<string, Iterable<string>>, first?: string | null): CelPick | null {
  const filled = [...groups].map(([folderId, ids]) => [folderId, new Set(ids)] as const).filter(([, ids]) => ids.size);
  if (!filled.length) return null;
  const lead = filled.find(([id]) => id === first) ?? filled[0];
  const more = filled.filter((g) => g !== lead);
  return { folderId: lead[0], ids: lead[1], ...(more.length ? { more: new Map(more) } : {}) };
}

/** Pixels of the cel pictures at this row height: the usual small ones, or larger ones for tall rows */
export function thumbSideFor(rowHeight: number, dpr = globalThis.devicePixelRatio || 1): number {
  if (rowHeight <= ROW_DEFAULT + 6) return 64;
  return (rowHeight - 38) * 1.8 * dpr > 140 ? 256 : 128;
}
