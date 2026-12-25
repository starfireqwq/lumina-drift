/**
 * Undo steps for the layer settings, order and folders. Every change the painter makes goes through
 * here on its way out of the workspace, so a new button cannot forget to be undoable.
 *
 * One press, drag or key makes one step: what follows from it on other layers joins it, and a slider
 * dragged through fifty values is still one step.
 */
import { convertLayerType, type LayerLayout, type LayerModel, type LayerPropsSnapshot, type ScopedUndoOp } from '@atelier/shared';
import type { ScopedUndoManager } from './ScopedUndoManager';

/** Who owns or may draw on a layer is a permission, not part of the picture: undo leaves it alone */
const PROP_KEYS = [
  'layerType', 'name', 'blendMode', 'opacity', 'isVisible', 'isLocked', 'clipToBelow', 'alphaLocked',
  'screentoneEnabled', 'screentoneLpi', 'screentoneAngle', 'screentoneDotScale',
] as const;

type Meta = Record<string, unknown>;
const isRecord = (v: unknown): v is Meta => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => Object.is(a, b) || (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/** The part of `patch` that changes the layer, as it was and as it will be; null when nothing does */
export function layerPropsChange(layer: LayerModel, patch: Partial<LayerModel>): { before: LayerPropsSnapshot; after: LayerPropsSnapshot } | null {
  const before: Meta = {}, after: Meta = {};
  const converted = convertLayerType(layer, patch.layerType, patch.meta);
  if (converted) patch = { ...patch, ...converted };
  for (const key of PROP_KEYS) {
    if (patch[key] === undefined || same(layer[key], patch[key])) continue;
    before[key] = layer[key];
    after[key] = patch[key];
  }
  if (patch.meta !== undefined) {
    const was = (layer.meta ?? {}) as Meta, next = (patch.meta ?? {}) as Meta;
    const from: Meta = {}, to: Meta = {};
    const compare = (a: Meta, b: Meta, prefix: string) => {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (same(a[key], b[key])) continue;
        // One setting inside a group of settings (`effects.border`): its neighbours stay out of it
        if (!prefix && isRecord(a[key]) && isRecord(b[key])) { compare(a[key], b[key], `${key}.`); continue; }
        from[prefix + key] = a[key];
        to[prefix + key] = b[key];
      }
    };
    compare(was, next, '');
    if (Object.keys(to).length) { before.metaPatch = from; after.metaPatch = to; }
  }
  return Object.keys(after).length ? { before: before as LayerPropsSnapshot, after: after as LayerPropsSnapshot } : null;
}

/** A saved change as a patch for the layer as it is now: settings changed since by something else stay */
export function resolveLayerProps(layer: Pick<LayerModel, 'meta'> | undefined, props: LayerPropsSnapshot): LayerPropsSnapshot {
  const { metaPatch, ...rest } = props;
  if (!metaPatch) return props;
  const meta: Meta = { ...(layer?.meta as Meta | null | undefined) };
  for (const [key, value] of Object.entries(metaPatch)) {
    const dot = key.indexOf('.');
    let into = meta, name = key;
    if (dot > 0) {
      const group = key.slice(0, dot);
      into = meta[group] = { ...(isRecord(meta[group]) ? meta[group] as Meta : {}) };
      name = key.slice(dot + 1);
    }
    if (value === undefined) delete into[name];
    else into[name] = value;
  }
  return { ...rest, meta: Object.keys(meta).length ? meta as LayerPropsSnapshot['meta'] : null };
}

/** `ids` bottom to top; layers it does not name stay above the layer they are above now */
export function reorderedLayout<T extends { id: string }>(layout: readonly T[], ids: readonly string[]): T[] {
  const entries = new Map(layout.map((l) => [l.id, l]));
  const named = ids.filter((id) => entries.has(id));
  const inIds = new Set(named);
  const out = named.map((id) => entries.get(id)!);
  layout.forEach((l, i) => {
    if (inIds.has(l.id)) return;
    const below = layout[i - 1];
    out.splice(below ? out.findIndex((x) => x.id === below.id) + 1 : 0, 0, l);
  });
  return out;
}

export interface LayerEditHistoryDeps {
  undo: () => ScopedUndoManager;
  userId: () => string;
  layers: () => readonly LayerModel[];
  layoutOf: (layers: readonly LayerModel[]) => LayerLayout;
  onChange: () => void;
  /** The active layer and the frame on screen */
  view?: () => HistoryView;
  now?: () => number;
}

export interface HistoryView { layerId: string | null; time: number; shotId?: string | null }

/** Keys and wheels have no "let go": presses this close together on the same setting are one step */
const REPEAT_MS = 700;

export class LayerEditHistory {
  private gesture = 0;
  private byPointer = false;
  private view: HistoryView | null = null;
  private views = new Map<string, HistoryView>();
  private made = new Map<string, { gesture: number; model: LayerModel }>();
  private last: { groupId: string; gesture: number; at: number; keys: string } | null = null;

  constructor(private readonly deps: LayerEditHistoryDeps) {}

  /** The painter pressed something: what changes from here on is a new step */
  beginGesture(kind: 'pointer' | 'key'): void {
    this.gesture += 1;
    this.byPointer = kind === 'pointer';
    this.view = this.deps.view?.() ?? null;
  }

  /**
   * A layer just made. The action that made it may record it better (with its pixels): that op takes
   * the place of this one. How the layer is set up right after belongs to making it.
   */
  recordCreated(model: LayerModel): void {
    for (const [id, { gesture }] of this.made) if (gesture < this.gesture - 20) this.made.delete(id);
    this.made.set(model.id, { gesture: this.gesture, model });
    this.push(this.step('create').groupId, { layerId: model.id, opType: 'LAYER_CREATE', layerCreated: { model }, provisional: true });
    this.deps.onChange();
  }

  /** What the painter was looking at when they pressed for this step */
  /** A layer came back under a new id */
  remapLayer(oldId: string, newId: string): void {
    for (const view of [this.view, ...this.views.values()]) {
      if (view?.layerId === oldId) view.layerId = newId;
      if (view?.shotId === oldId) view.shotId = newId;
    }
  }

  viewOf(groupId: string | undefined): HistoryView | null {
    return (groupId && this.views.get(groupId)) || null;
  }

  private remember(groupId: string): void {
    if (!this.view || this.views.has(groupId)) return;
    this.views.set(groupId, this.view);
    if (this.views.size > 300) this.views.delete(this.views.keys().next().value!);
  }

  /** The group for an op recorded elsewhere that belongs to what the painter just pressed */
  currentGroup(): string {
    return this.step('other').groupId;
  }

  /** An action that makes, moves and sets up several layers: one step */
  async asOneStep<T>(run: () => Promise<T>): Promise<T> {
    const undo = this.deps.undo();
    const gesture = this.gesture;
    const groupId = undo.getActiveGroup() ?? this.newGroup();
    undo.beginGroup(groupId);
    this.remember(groupId);
    try { return await run(); } finally {
      undo.endGroup();
      // What still follows from the same press (an order sent once a layer has moved) joins it
      if (gesture === this.gesture) this.last = { groupId, gesture, at: this.now(), keys: '' };
      this.deps.onChange();
    }
  }

  private newGroup() { return `op_layer_edit_${this.now()}_${Math.random().toString(36).slice(2, 8)}`; }

  recordProps(layerId: string, patch: Partial<LayerModel>): void {
    const layer = this.deps.layers().find((l) => l.id === layerId);
    if (!layer || this.made.get(layerId)?.gesture === this.gesture) return;
    if (patch.parentId !== undefined && (patch.parentId ?? null) !== (layer.parentId ?? null) && layer.layerType !== 'mask') {
      this.recordLayout((layout) => layout.map((l) => (l.id === layerId ? { ...l, parentId: patch.parentId ?? null } : l)));
    }
    const change = layerPropsChange(layer, patch);
    if (!change) return;
    const keys = [layerId, ...Object.keys(change.after), ...Object.keys(change.after.metaPatch ?? {})].join();
    const step = this.step(keys);
    const open = step.ops.find((op) => op.opType === 'LAYER_PROPS' && op.layerId === layerId && op.propsAfter);
    if (open) {
      // Later values of the same drag; the first "before" stays
      open.propsBefore = { ...change.before, ...open.propsBefore, ...mergeMeta(change.before, open.propsBefore) };
      open.propsAfter = { ...open.propsAfter, ...change.after, ...mergeMeta(open.propsAfter, change.after) };
      open.timestamp = this.now();
      this.deps.undo().touch(open);
    } else this.push(step.groupId, { layerId, opType: 'LAYER_PROPS', propsBefore: change.before, propsAfter: change.after });
    this.deps.onChange();
  }

  recordPaper(before: string, after: string): void {
    const step = this.step('paper');
    const open = step.ops.find((op) => op.opType === 'PAPER');
    if (open) { open.paperAfter = after; this.deps.undo().touch(open); }
    else if (before !== after) this.push(step.groupId, { layerId: '', opType: 'PAPER', paperBefore: before, paperAfter: after });
    this.deps.onChange();
  }

  /** The new order of the layers (bottom to top) */
  recordOrder(ids: readonly string[]): void {
    this.recordLayout((layout) => reorderedLayout(layout, ids));
  }

  private recordLayout(change: (layout: LayerLayout) => LayerLayout): void {
    const step = this.step('layout');
    const open = step.ops.find((op) => op.layoutAfter);
    // The layers on screen lag behind: a second change in the step builds on the first
    const before = open?.layoutAfter ? withNewLayers(open.layoutAfter, this.liveLayout()) : this.liveLayout();
    const after = change(before);
    if (after.length === before.length && after.every((l, i) => l.id === before[i].id && l.parentId === before[i].parentId)) return;
    if (open) { open.layoutAfter = after; this.deps.undo().touch(open); }
    else this.push(step.groupId, { layerId: after[0]?.id ?? '', opType: 'LAYER_ORDER', layoutBefore: before.map((l) => ({ ...l })), layoutAfter: after.map((l) => ({ ...l })) });
    this.deps.onChange();
  }

  /** Where the layers are, with those just made that have not reached the layer list yet */
  private liveLayout(): LayerLayout {
    const layers = this.deps.layers();
    const known = new Set(layers.map((l) => l.id));
    const late = [...this.made.values()].filter(({ gesture, model }) => gesture === this.gesture && !known.has(model.id));
    // Its number is the place it was put in; the layers from there on have moved up without telling yet
    return this.deps.layoutOf(late.reduce<readonly LayerModel[]>((list, { model }) =>
      [...list.map((l) => (l.sortOrder >= model.sortOrder ? { ...l, sortOrder: l.sortOrder + 1 } : l)), model], layers));
  }

  private now() { return this.deps.now?.() ?? Date.now(); }

  /** The step this change goes into, with what is in it already */
  private step(keys: string): { groupId: string; ops: ScopedUndoOp[] } {
    const undo = this.deps.undo();
    const active = undo.getActiveGroup();
    const top = undo.latestStep();
    if (active) return { groupId: active, ops: top.groupId === active ? top.ops : [] };
    const last = this.last;
    const now = this.now();
    const goesOn = last && top.groupId === last.groupId
      && (last.gesture === this.gesture || (!this.byPointer && last.keys === keys && now - last.at < REPEAT_MS));
    const groupId = goesOn ? last.groupId : this.newGroup();
    this.last = { groupId, gesture: this.gesture, at: now, keys };
    this.remember(groupId);
    return { groupId, ops: goesOn ? top.ops : [] };
  }

  private push(groupId: string, op: Pick<ScopedUndoOp, 'layerId' | 'opType'> & Partial<ScopedUndoOp>): void {
    this.deps.undo().push({
      opId: `op_layer_${Math.random().toString(36).slice(2, 10)}`, userId: this.deps.userId(), groupId,
      beforeTiles: [], afterTiles: [], timestamp: this.now(), ...op,
    });
  }
}

/**
 * Redo of a step: the orders that name a layer the step makes only after them, to be applied once it is there.
 * Any other order goes in its place: a layer made later finds its own, and this order would not know about it.
 */
export function ordersWithLaterLayers<T extends Pick<ScopedUndoOp, 'layoutAfter' | 'layerCreated'>>(ops: readonly T[]): T[] {
  return ops.filter((op, i) => {
    if (!op.layoutAfter) return false;
    const named = new Set(op.layoutAfter.map((l) => l.id));
    return ops.some((later, k) => k > i && later.layerCreated && named.has(later.layerCreated.model.id));
  });
}

/** `layout` with the layers of `now` it does not know (made later in the same step), each above the layer it is above now */
function withNewLayers(layout: LayerLayout, now: LayerLayout): LayerLayout {
  const known = new Set(layout.map((l) => l.id));
  if (now.every((l) => known.has(l.id))) return layout;
  const out = [...layout];
  now.forEach((l, i) => {
    if (!known.has(l.id)) out.splice(i ? out.findIndex((x) => x.id === now[i - 1].id) + 1 : 0, 0, l);
  });
  return out;
}

/** `over` wins */
function mergeMeta(under?: LayerPropsSnapshot, over?: LayerPropsSnapshot): Pick<LayerPropsSnapshot, 'metaPatch'> {
  return under?.metaPatch || over?.metaPatch ? { metaPatch: { ...under?.metaPatch, ...over?.metaPatch } } : {};
}
