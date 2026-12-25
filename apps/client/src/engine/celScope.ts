import { evaluateEasing, type FilterValues, type KeyframeEasing, type LayerModel } from '@atelier/shared';
import { celEntriesOf, celLayerOf, type CelEntry } from './AnimationEngine';

export interface RampEasingSpec {
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
}

export interface FilterParamRange {
  step?: number;
  min?: number;
  max?: number;
}

/** Evaluates ramp progress in [0, 1] using the chosen easing curve (defaults to linear). */
export function evaluateRampProgress(t: number, curve?: RampEasingSpec | null): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  if (!curve || curve.easing === 'linear') return clamped;
  return evaluateEasing(clamped, curve.easing, curve.bezier);
}

/** One layer that an edit made on several cels at once changes */
export interface CelTarget {
  layerId: string;
  /** The timeline entry it was picked through */
  entryId: string;
  /** The cel's own layer (a child of the animation folder): what onion skin shows or hides */
  celId: string;
  label: string;
  /** Frame it comes on screen */
  frame: number;
  /** Where it lies between the first cel (0) and the last one (1), by time on screen */
  t: number;
}
export type CelSkipReason = 'locked' | 'notYours' | 'blank' | 'noMatch';
export interface CelScope {
  folderId: string;
  targets: CelTarget[];
  skipped: Array<{ label: string; reason: CelSkipReason }>;
  /** Picked entries that show a drawing another picked entry already covers: changed once */
  repeats: CelEntry[];
  /** Entries left out of the pick that show one of the drawings: they change with it */
  alsoShown: CelEntry[];
}

const PIXELS = new Set<string>(['raster', 'vector']);

/** Frame each entry comes on screen */
export function entryFrames(entries: readonly CelEntry[]): number[] {
  let at = 0;
  return entries.map((entry) => {
    const start = at + (entry.gapBefore ?? 0);
    at = start + entry.hold;
    return start;
  });
}

/**
 * The layers an edit on the active layer also changes when several cels are picked: in a cel that is a folder,
 * the layer that plays the same part there (same name, else same place among the same number of layers).
 * Null when the active layer is not in one of the picked cels, or nothing else can be changed.
 */
export function resolveCelScope(
  layers: readonly LayerModel[],
  folderId: string,
  pickedIds: Iterable<string>,
  activeId: string | null | undefined,
  canEdit: (layer: LayerModel) => boolean,
): CelScope | null {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const folder = byId.get(folderId);
  const active = activeId ? byId.get(activeId) : undefined;
  if (!folder || !active) return null;
  const picked = new Set(pickedIds);
  const entries = celEntriesOf(layers as LayerModel[], folderId);
  if (entries.filter((entry) => picked.has(entry.id)).length < 2) return null;
  let activeCel: LayerModel | undefined = active;
  for (let hops = 0; activeCel && activeCel.parentId !== folderId && hops < 32; hops++) activeCel = byId.get(activeCel.parentId ?? '');
  if (!activeCel || activeCel.parentId !== folderId) return null;

  const kids = new Map<string, LayerModel[]>();
  for (const layer of layers) {
    if (!layer.parentId) continue;
    const list = kids.get(layer.parentId);
    if (list) list.push(layer);
    else kids.set(layer.parentId, [layer]);
  }
  const pixelsIn = (id: string, depth = 0): LayerModel[] => depth > 16 ? [] : [...(kids.get(id) ?? [])]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .flatMap((layer) => layer.layerType === 'group' ? pixelsIn(layer.id, depth + 1) : PIXELS.has(layer.layerType) ? [layer] : []);
  const wholeCel = active.id === activeCel.id && active.layerType === 'group';
  const activePeers = pixelsIn(activeCel.id).filter((layer) => layer.layerType === active.layerType);
  const rank = activePeers.findIndex((layer) => layer.id === active.id);
  const counterparts = (cel: LayerModel): LayerModel[] => {
    if (cel.id === activeCel!.id) return wholeCel ? pixelsIn(cel.id) : PIXELS.has(active.layerType) ? [active] : [];
    if (cel.layerType !== 'group') return PIXELS.has(cel.layerType) ? [cel] : [];
    const inside = pixelsIn(cel.id);
    if (wholeCel) return inside;
    if (active.id === activeCel!.id) return inside.length === 1 ? inside : [];
    const peers = inside.filter((layer) => layer.layerType === active.layerType);
    const named = peers.filter((layer) => layer.name === active.name);
    if (named.length === 1) return named;
    return rank >= 0 && peers.length === activePeers.length ? [peers[rank]] : [];
  };
  const lockedAt = (layer: LayerModel) => {
    let at: LayerModel | undefined = layer;
    for (let hops = 0; at && hops < 32; hops++) {
      if (at.isLocked) return true;
      at = byId.get(at.parentId ?? '');
    }
    return false;
  };

  const frames = entryFrames(entries);
  const seen = new Set<string>();
  const targets: CelTarget[] = [];
  const skipped: CelScope['skipped'] = [];
  const repeats: CelEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!picked.has(entry.id)) continue;
    const celId = celLayerOf(entry);
    const cel = celId ? byId.get(celId) : undefined;
    if (!celId || !cel) {
      skipped.push({ label: entry.label, reason: 'blank' });
      continue;
    }
    if (seen.has(celId)) {
      repeats.push(entry);
      continue;
    }
    seen.add(celId);
    const found = counterparts(cel);
    if (!found.length) {
      skipped.push({ label: entry.label, reason: 'noMatch' });
      continue;
    }
    const usable = found.filter((layer) => !lockedAt(layer) && canEdit(layer));
    if (!usable.length) {
      skipped.push({ label: entry.label, reason: found.some(lockedAt) ? 'locked' : 'notYours' });
      continue;
    }
    for (const layer of usable) targets.push({ layerId: layer.id, entryId: entry.id, celId, label: entry.label, frame: frames[index], t: 0 });
  }
  if (!targets.some((target) => target.celId === activeCel!.id)) return null;
  if (new Set(targets.map((target) => target.celId)).size < 2) return null;
  const first = targets[0].frame;
  const span = targets[targets.length - 1].frame - first;
  for (const target of targets) target.t = span > 0 ? (target.frame - first) / span : 0;
  const changed = new Set(targets.map((target) => target.celId));
  return {
    folderId, targets, skipped, repeats,
    alsoShown: entries.filter((entry) => !picked.has(entry.id) && changed.has(celLayerOf(entry) ?? '')),
  };
}

/**
 * The layer in cel `celId` that plays the part `layerId` plays in its own cel (a marked line-art layer, say).
 * A layer outside this animation folder is the same for every cel; null when that cel has no such layer.
 */
export function counterpartIn(layers: readonly LayerModel[], folderId: string, layerId: string, celId: string): string | null {
  const scope = resolveCelScope(layers.map((layer) => (layer.isLocked ? { ...layer, isLocked: false } : layer)), folderId,
    celEntriesOf(layers as LayerModel[], folderId).map((entry) => entry.id), layerId, () => true);
  if (scope) return scope.targets.find((target) => target.celId === celId)?.layerId ?? null;
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  let at = byId.get(layerId);
  for (let hops = 0; at?.parentId && at.parentId !== folderId && hops < 32; hops++) at = byId.get(at.parentId);
  return at?.parentId === folderId && at.id !== celId ? null : layerId;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const HEX = /^#[0-9a-f]{6}$/i;

/** Filter settings part way from the first cel's to the last one's; settings that cannot be mixed keep the first */
export function mixFilterValues(
  first: FilterValues,
  last: FilterValues,
  t: number,
  stepOf: (key: string) => number | FilterParamRange | undefined = () => undefined,
  curve?: RampEasingSpec | null,
): FilterValues {
  if (t <= 0) return { ...first };
  if (t >= 1) return { ...last };
  const u = evaluateRampProgress(t, curve);
  const out: FilterValues = { ...first };
  for (const [key, a] of Object.entries(first)) {
    const b = last[key];
    if (typeof a === 'number' && typeof b === 'number') {
      let value = mix(a, b, u);
      const spec = stepOf(key);
      const step = typeof spec === 'number' ? spec : spec?.step;
      const min = typeof spec === 'object' && spec ? spec.min : undefined;
      const max = typeof spec === 'object' && spec ? spec.max : undefined;
      if (typeof min === 'number' && Number.isFinite(min)) value = Math.max(min, value);
      if (typeof max === 'number' && Number.isFinite(max)) value = Math.min(max, value);
      out[key] = step ? Number((Math.round(value / step) * step).toFixed(4)) : value;
    } else if (typeof a === 'string' && typeof b === 'string' && HEX.test(a) && HEX.test(b)) {
      const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16);
      out[key] = '#' + [1, 3, 5]
        .map((at) => Math.max(0, Math.min(255, Math.round(mix(channel(a, at), channel(b, at), u)))).toString(16).padStart(2, '0'))
        .join('');
    } else if (a && b && typeof a === 'object' && typeof b === 'object' && 'x' in a && 'y' in a && 'x' in b && 'y' in b) {
      const p = a as { x: number; y: number }, q = b as { x: number; y: number };
      out[key] = { x: mix(p.x, q.x, u), y: mix(p.y, q.y, u) };
    }
  }
  return out;
}

export interface MixableBox { x: number; y: number; width: number; height: number; rotation: number }

/** A transform box part way from the first cel's to the last one's, about its centre */
export function mixBox<T extends MixableBox>(first: T, last: T, t: number, curve?: RampEasingSpec | null): T {
  if (t <= 0) return first;
  if (t >= 1) return last;
  const u = evaluateRampProgress(t, curve);
  const width = Math.max(1, mix(first.width, last.width, u));
  const height = Math.max(1, mix(first.height, last.height, u));
  const cx = mix(first.x + first.width / 2, last.x + last.width / 2, u);
  const cy = mix(first.y + first.height / 2, last.y + last.height / 2, u);
  return { ...first, x: cx - width / 2, y: cy - height / 2, width, height, rotation: mix(first.rotation, last.rotation, u) };
}

/** Up to `limit` of the list, spread evenly, the first and last always among them */
export function spread<T>(list: readonly T[], limit: number): T[] {
  if (list.length <= limit) return [...list];
  if (limit < 2) return list.slice(0, Math.max(0, limit));
  return Array.from({ length: limit }, (_, i) => list[Math.round(i * (list.length - 1) / (limit - 1))]);
}
