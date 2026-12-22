import { isPageFolder, type PageMeta } from '../canvas/pages';

/**
 * 多鏡頭專案: every shot is a top-level group (鏡頭資料夾) whose meta carries `shot`. Only the
 * current shot is listed, composited and played; layers outside every shot stay shared by all.
 */
export interface ShotMeta {
  /** Shown number; empty = its position (1, 2, 3…). Free text such as "S01-C003" */
  number?: string;
  /** Hex color tag (the storyboard's colors) */
  color?: string | null;
  note?: string;
  /** Skipped by whole-film playback and export */
  disabled?: boolean;
  /** Storyboard cut this shot was made from (kept linked) */
  storyboardCutId?: string | null;
  /** Folder name under shots/ in a saved project, kept so a reopened project saves into the same folders */
  folderKey?: string;
}

export const SHOT_NUMBER_MAX = 24;
export const SHOT_NOTE_MAX = 500;
const HEX = /^#[0-9a-f]{6}$/i;

type ShotLayerLike = {
  id: string;
  parentId: string | null;
  layerType: string;
  sortOrder: number;
  isVisible: boolean;
  name?: string;
  meta?: { shot?: ShotMeta | null; page?: PageMeta | null } | null;
};

export function normalizeShotMeta(raw: unknown): ShotMeta | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: ShotMeta = {};
  if (typeof r.number === 'string' && r.number.trim()) out.number = r.number.trim().slice(0, SHOT_NUMBER_MAX);
  if (typeof r.color === 'string' && HEX.test(r.color)) out.color = r.color.toUpperCase();
  if (typeof r.note === 'string' && r.note) out.note = r.note.slice(0, SHOT_NOTE_MAX);
  if (r.disabled === true) out.disabled = true;
  if (typeof r.storyboardCutId === 'string' && r.storyboardCutId) out.storyboardCutId = r.storyboardCutId.slice(0, 80);
  if (typeof r.folderKey === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(r.folderKey)) out.folderKey = r.folderKey;
  return out;
}

export function isShotFolder(layer: ShotLayerLike): boolean {
  return !layer.parentId && layer.layerType === 'group' && Boolean(layer.meta?.shot);
}

/** Shots in strip order (top of the layer list first, like the panel) */
export function shotFoldersOf<T extends ShotLayerLike>(layers: readonly T[]): T[] {
  return layers.filter(isShotFolder).sort((a, b) => b.sortOrder - a.sortOrder);
}

/** A folder shown one at a time: a shot of an animation, or a page of a book */
export function isSoloFolder(layer: ShotLayerLike): boolean {
  return isShotFolder(layer) || isPageFolder(layer);
}

/** The shots or pages of a canvas, in order */
export function soloFoldersOf<T extends ShotLayerLike>(layers: readonly T[]): T[] {
  return layers.filter(isSoloFolder).sort((a, b) => b.sortOrder - a.sortOrder);
}

/** The shot (or page) to show: the wanted one when it still exists, else the first; null = the canvas has none */
export function resolveCurrentShot(layers: readonly ShotLayerLike[], wanted: string | null | undefined): string | null {
  const shots = soloFoldersOf(layers);
  if (!shots.length) return null;
  return shots.some((s) => s.id === wanted) ? wanted! : shots[0].id;
}

/** Which shot (or page) folder a layer lives in (null = outside every shot) */
export function shotOfLayer(layers: readonly ShotLayerLike[], layerId: string): string | null {
  const byId = new Map(layers.map((l) => [l.id, l]));
  let cur = byId.get(layerId);
  for (let depth = 0; cur && depth < 64; depth += 1) {
    if (isSoloFolder(cur)) return cur.id;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return null;
}

/**
 * The current shot's (or page's) layers plus everything outside every shot (what the panel and
 * timeline see); a page can leave those shared layers out.
 */
export function layersInShot<T extends ShotLayerLike>(layers: readonly T[], shotId: string | null): T[] {
  if (!shotId) return [...layers];
  const shots = new Set(soloFoldersOf(layers).map((s) => s.id));
  if (!shots.size) return [...layers];
  const byId = new Map(layers.map((l) => [l.id, l]));
  const memo = new Map<string, string | null>();
  const rootShot = (l: T): string | null => {
    const known = memo.get(l.id);
    if (known !== undefined) return known;
    let res: string | null = null;
    if (shots.has(l.id)) res = l.id;
    else if (l.parentId) {
      const parent = byId.get(l.parentId);
      res = parent ? rootShot(parent) : null;
    }
    memo.set(l.id, res);
    return res;
  };
  const withShared = !byId.get(shotId)?.meta?.page?.hideShared;
  return layers.filter((l) => {
    const owner = rootShot(l);
    return owner === null ? withShared : owner === shotId;
  });
}

/** Display list: every other shot's (or page's) folder is hidden, its contents go with it */
export function hideOtherShots<T extends ShotLayerLike>(layers: T[], shotId: string | null): T[] {
  if (!shotId) return layers;
  let changed = false;
  const hideShared = Boolean(layers.find((l) => l.id === shotId)?.meta?.page?.hideShared);
  const out = layers.map((l) => {
    if (l.id !== shotId && l.isVisible && !l.parentId && (hideShared || isSoloFolder(l))) {
      changed = true;
      return { ...l, isVisible: false };
    }
    return l;
  });
  return changed ? out : layers;
}

/** The label on the strip: its own number, else its position */
export function shotLabel(shot: Pick<ShotLayerLike, 'meta'>, index: number): string {
  return shot.meta?.shot?.number || String(index + 1);
}

/**
 * The layer panel of a multi-shot canvas lists one shot, so its reorder covers only those layers:
 * they take the same places in the whole order (bottom first) and every other layer stays put.
 */
export function mergeShotOrder(allAscending: readonly string[], shownAscending: readonly string[]): string[] {
  const shown = new Set(shownAscending);
  const slots: number[] = [];
  allAscending.forEach((id, index) => { if (shown.has(id)) slots.push(index); });
  const moving = shownAscending.filter((id) => allAscending.includes(id));
  if (moving.length !== slots.length) return [...allAscending];
  const out = [...allAscending];
  slots.forEach((slot, k) => { out[slot] = moving[k]; });
  return out;
}
