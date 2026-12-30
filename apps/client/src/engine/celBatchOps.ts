import {
  computeTidiedAscendingNonMaskIds, filterTopLevelSelectedLayers, tidyLayerModels, type LayerModel,
} from '@atelier/shared';
import { folderCelsOf, isAnimationFolder, MAX_HOLD, MAX_TIMELINE_FRAMES, type CelEntry } from './AnimationEngine';

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'accent' });
export function compareNaturalNames(a: string, b: string): number {
  return natural.compare(a, b);
}

function integer(value: number | undefined, fallback: number, min: number, max: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
}

/** Keep drawing metadata on the original layer. Timing belongs to its new parent. */
export function planCelConversion(layers: readonly LayerModel[], id: string) {
  const source = layers.find(l => l.id === id);
  if (!source || source.meta?.cel?.ref !== undefined ||
      !layers.some(l => l.id === source.parentId && isAnimationFolder(l))) return null;
  const { cel, ...drawing } = source.meta ?? {};
  const refs = layers.filter(l => l.meta?.cel?.ref === id);
  const remap = (replacement: string) => refs.map(l => ({
    id: l.id, meta: { ...l.meta, cel: { ...l.meta?.cel, ref: replacement } },
  }));
  return { drawing, cel, refs, remap };
}

export function planImageSequence<T extends { name: string }>(files: readonly T[], frames = 1) {
  const hold = integer(frames, 1, 1, MAX_HOLD);
  return files.filter(f => /\.(png|jpe?g|webp)$/i.test(f.name))
    .sort((a, b) => compareNaturalNames(a.name, b.name))
    .map((file, i) => ({ file, name: file.name.replace(/\.[^.]+$/, ''), hold, frame: i * hold }));
}

type LayerOrder = 'bottomToTop' | 'topToBottom' | 'nameAsc' | 'nameDesc';
interface Numbering {
  prefix?: string;
  suffix?: string;
  start?: number;
  step?: number;
  padDigits?: number;
}

function numberedName(o: Numbering, index: number): string {
  const n = integer(o.start, 1, 0, Number.MAX_SAFE_INTEGER) + index * integer(o.step, 1, 1, 100);
  return (o.prefix ?? '') + String(n).padStart(integer(o.padDigits, 0, 0, 4), '0') + (o.suffix ?? '');
}

function orderLayers(items: LayerModel[], order: LayerOrder): void {
  if (order === 'nameAsc' || order === 'nameDesc') {
    items.sort((a, b) => compareNaturalNames(a.name, b.name) * (order === 'nameAsc' ? 1 : -1));
  } else {
    items.sort((a, b) => (a.sortOrder - b.sortOrder) * (order === 'bottomToTop' ? 1 : -1));
  }
}

export interface BatchRenameOptions extends Numbering {
  folderId?: string | null;
  orderBasis: LayerOrder | 'keep' | 'timeline' | 'reverse';
  applyOrderToStack: boolean;
  renameMode: 'keep' | 'sequential' | 'findReplace';
  find?: string;
  replace?: string;
  canEdit?: (id: string) => boolean;
}

// Exchange only selected sibling slots. Tidying moves each group's entire subtree with it.
function reorderedStack(layers: readonly LayerModel[], ordered: LayerModel[]): string[] {
  const stack = tidyLayerModels(layers).layers;
  const parents = new Map(stack.map((l) => [l.id, l.parentId]));
  const siblings = new Map<string | null, string[]>();
  const selected = new Set(ordered.map((l) => l.id));
  for (const l of ordered) {
    const parent = parents.get(l.id) ?? null;
    const ids = siblings.get(parent) ?? [];
    ids.push(l.id);
    siblings.set(parent, ids);
  }
  const slots = new Map<string, number>();
  for (let i = stack.length - 1; i >= 0; i--) {
    const l = stack[i];
    if (selected.has(l.id)) slots.set(siblings.get(l.parentId)!.pop()!, l.sortOrder);
  }
  return computeTidiedAscendingNonMaskIds(stack.map((l) =>
    slots.has(l.id) ? { ...l, sortOrder: slots.get(l.id)! } : l));
}

export function planBatchRenameAndOrder(
  layers: readonly LayerModel[], targetIds: readonly string[], options: BatchRenameOptions,
) {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const folder = options.folderId ? byId.get(options.folderId) : undefined;
  const track = folder && isAnimationFolder(folder) ? folder.id : null;
  const ordered: LayerModel[] = [];
  let skippedOthers = 0;
  function editable(id: string) {
    if (!options.canEdit || options.canEdit(id)) return true;
    skippedOthers++;
    return false;
  }
  for (const id of new Set(targetIds)) {
    const l = byId.get(id);
    if (!l || l.layerType === 'mask') continue;
    if (track && (l.parentId !== track || l.meta?.cel?.ref !== undefined)) continue;
    if (editable(id)) ordered.push(l);
  }
  const basis = options.orderBasis;
  if (basis === 'timeline') {
    if (track) {
      const first = new Map(folderCelsOf(layers, track).map((c) =>
        [c.id, c.unassigned ? Infinity : (c.assignedFrames[0] ?? Infinity)]));
      ordered.sort((a, b) => first.get(a.id)! - first.get(b.id)!);
    }
  } else if (basis === 'reverse') ordered.reverse();
  else if (basis !== 'keep') orderLayers(ordered, basis);

  const renames: Array<{ id: string; oldName: string; newName: string }> = [];
  const renamed = new Map<string, string>();
  ordered.forEach((l, i) => {
    let name = l.name;
    if (options.renameMode === 'sequential') name = numberedName(options, i);
    if (options.renameMode === 'findReplace' && options.find) name = name.split(options.find).join(options.replace ?? '');
    if (name === l.name) return;
    renamed.set(l.id, name);
    renames.push({ id: l.id, oldName: l.name, newName: name });
  });
  if (track && renamed.size) {
    for (const l of layers) {
      const ref = l.meta?.cel?.ref;
      if (l.parentId !== track || l.layerType === 'mask' || !ref || !renamed.has(ref)) continue;
      const newName = '↻ ' + renamed.get(ref);
      if (l.name !== newName && editable(l.id)) renames.push({ id: l.id, oldName: l.name, newName });
    }
  }
  return {
    orderedIds: ordered.map((l) => l.id), renames, skippedOthers,
    ascendingIds: options.applyOrderToStack ? reorderedStack(layers, ordered) : null,
  };
}

export interface ConvertLayersOptions extends Numbering {
  order: LayerOrder;
  hold: number;
  renameMode: 'keep' | 'sequential';
}

export function planConvertLayersToAnimation(
  layers: readonly LayerModel[], selectedIds: readonly string[], options: ConvertLayersOptions,
) {
  const roots = filterTopLevelSelectedLayers(layers, selectedIds).filter((l) => !isAnimationFolder(l));
  orderLayers(roots, options.order);
  const hold = integer(options.hold, 1, 1, MAX_HOLD);
  return { items: roots.map((l, i) => ({
    sourceId: l.id, oldName: l.name, isGroup: l.layerType === 'group', hold,
    newName: options.renameMode === 'keep' ? l.name : numberedName(options, i),
  })) };
}

export interface BatchSpecifyOptions {
  direction: 'forward' | 'reverse' | 'pingpong';
  holdMode: 'fixed' | 'fitTotal';
  hold: number;
  totalFrames?: number;
  repeatMode: 'count' | 'fillToLength';
  repeatCount?: number;
  targetLength?: number;
}

const MAX_BATCH = 2000;

/** fitTotal applies to one cycle, bounded by the legal holds of its nodes. */
export function planBatchSpecifyCels(celIds: readonly string[], options: BatchSpecifyOptions) {
  const result: Array<{ celId: string; hold: number }> = [];
  const n = celIds.length;
  if (!n) return result;
  const cycle = options.direction === 'pingpong' && n > 2 ? n * 2 - 2 : n;
  const fixed = integer(options.hold, 1, 1, MAX_HOLD);
  const total = options.holdMode === 'fitTotal'
    ? integer(options.totalFrames, fixed * cycle, cycle, MAX_HOLD * cycle) : fixed * cycle;
  const fill = options.repeatMode === 'fillToLength';
  let remaining = fill ? integer(options.targetLength, total, 0, Number.MAX_SAFE_INTEGER) : Infinity;
  const limit = fill ? MAX_BATCH : Math.min(MAX_BATCH, cycle * integer(options.repeatCount, 1, 1, MAX_BATCH));
  for (let i = 0; i < limit && remaining > 0; i++) {
    const pos = i % cycle;
    const index = options.direction === 'reverse' ? n - 1 - pos : pos < n ? pos : cycle - pos;
    const hold = Math.min(remaining, Math.floor(total / cycle) + (pos < total % cycle ? 1 : 0));
    result.push({ celId: celIds[index], hold });
    remaining -= hold;
  }
  return result;
}

/** Delete only within the requested half-open range. Protected single frames stay in place. */
export function planInsertRemoveFrames(entries: ReadonlyArray<CelEntry>, frame: number, deltaFrames: number) {
  const affectedIds: string[] = [];
  let appliedDelta = 0;
  let cursor = 0;
  const at = Number.isFinite(frame) && frame >= 0 ? Math.trunc(frame) : Infinity;
  const delta = Number.isFinite(deltaFrames) ? Math.trunc(deltaFrames) : 0;
  function adjust(size: number, min: number, max: number) {
    const start = cursor;
    cursor += size;
    if (delta > 0 && start <= at && at < cursor) return Math.min(max, size + delta);
    if (delta >= 0 || cursor <= at || start >= at - delta) return size;
    const overlap = Math.min(cursor, at - delta) - Math.max(start, at);
    return Math.max(min, size - overlap);
  }
  const next = entries.map((e) => {
    const gap = e.gapBefore ?? 0;
    const gapBefore = adjust(gap, 0, MAX_TIMELINE_FRAMES);
    const hold = adjust(e.hold, 1, MAX_HOLD);
    if (gapBefore !== gap || hold !== e.hold) {
      affectedIds.push(e.id);
      appliedDelta += gapBefore - gap + hold - e.hold;
    }
    return { id: e.id, hold, ...(e.gapBefore !== undefined ? { gapBefore } : {}) };
  });
  return { entries: next, affectedIds, changed: appliedDelta !== 0, appliedDelta };
}
