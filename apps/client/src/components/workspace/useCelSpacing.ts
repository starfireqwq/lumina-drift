import { useRef, type RefObject } from 'react';
import {
  normalizeCelSpacing, planSpacing, spacingStops, type CelSpacing, type LayerMeta, type LayerModel, type SpacingSegmentCel,
} from '@atelier/shared';
import { celEntriesOf, spacingSegment, type CelEntry } from '../../engine/AnimationEngine';
import type { LayerManager } from '../../engine/LayerManager';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { celColorStore } from './celColorStore';
import { readContent } from './tools/useLayerAlign';
import { spacingChart } from './spacingChartStore';
import type { useLayerEditHistory } from './useLayerEditHistory';

interface CelSpacingDeps {
  readonly canvas: { width: number; height: number } | null;
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileSize: () => number;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  readonly canManageLayer: (layer: LayerModel) => boolean;
  /** Made by this person, not by someone else in the room */
  isMine: (layer: LayerModel) => boolean;
  canAddCel: (folder: LayerModel | null) => boolean;
  buildNewCelMeta: (folder: LayerModel, sourceLayer: LayerModel | null | undefined, celMeta?: LayerMeta['cel'] | null) => LayerMeta | null;
  mirrorPersonalCelColor: (ids: string[], folder: LayerModel, sourceLayer?: LayerModel | null) => void;
  createLayerWithUndo: (name: string, blendMode: string, layerType: 'raster' | 'vector', after: string, parentId: string, opts: { meta: LayerMeta | null; select: boolean }) => Promise<LayerModel | null>;
  readonly createCelLike: (template: LayerModel, name: string, after: string, folderId: string, meta: LayerMeta | null) => Promise<LayerModel | null>;
  deleteLayerWithUndo: (layerId: string) => Promise<boolean>;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  waitForLayerModels: (ids: string[]) => Promise<void>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => Promise<unknown> | void;
  onSelectLayer?: (layerId: string) => void;
}

export interface SpacingSegmentState {
  keyHold: number;
  cels: SpacingSegmentCel[];
  /** The stops the cels were made for, when the chart is still the one they follow */
  was?: number[];
  /** Blank frames between the keys: nothing can be drawn on them, so a cel takes their place */
  blanks: string[];
  mayEdit: boolean;
}

export interface SpacingInspectOptions {
  /** True for a cel whose content may be drawn over: it counts as empty */
  mayRedraw?: (celId: string) => Promise<boolean>;
}

export interface CelSpacingOps {
  open: (folderId: string, entryIds: string[], currentId: string | null) => Promise<void>;
  inspect: (folderId: string, firstId: string, secondId: string, options?: SpacingInspectOptions) => Promise<SpacingSegmentState | null>;
  apply: (folderId: string, firstId: string, secondId: string, spacing: CelSpacing) => Promise<boolean>;
  /** The work of `apply` as a part of a larger step: the in-betweens in order, or null when it cannot be done */
  place: (folderId: string, firstId: string, secondId: string, spacing: CelSpacing, options?: SpacingInspectOptions) => Promise<string[] | null>;
}

export function useCelSpacing(deps: CelSpacingDeps): CelSpacingOps {
  const layerOf = (id: string) => deps.layersRef.current.find((l) => l.id === id);
  const contentOf = async (id: string) => {
    const lm = deps.layerManagerRef.current;
    if (!lm || !deps.canvas) return null;
    return readContent(lm, id, deps.canvas.width, deps.canvas.height, deps.tileSize());
  };

  // Reading a whole cel back is slow, and the window asks again after every change: once for each state of a layer
  const drawn = useRef(new WeakMap<object, { version: number; has: Promise<boolean> }>());
  const hasDrawing = (id: string): Promise<boolean> => {
    const item = deps.layerManagerRef.current?.getLayerItem(id);
    if (!item) return contentOf(id).then(Boolean);
    const known = drawn.current.get(item);
    if (known?.version === item.version) return known.has;
    const has = contentOf(id).then(Boolean);
    drawn.current.set(item, { version: item.version, has });
    has.catch(() => drawn.current.delete(item));
    return has;
  };

  /** Anything that must not be lost: a drawing (hidden ones too), a note, a reuse, or someone else's cel */
  const isKept = async (entry: CelEntry, entries: CelEntry[]): Promise<boolean> => {
    const layer = layerOf(entry.id);
    if (!layer || !deps.isMine(layer) || !deps.canManageLayer(layer) || entry.note) return true;
    if (entry.ref !== undefined || entries.some((e) => e.ref === entry.id)) return true;
    const parts = [layer];
    for (let i = 0; i < parts.length; i++) parts.push(...deps.layersRef.current.filter((l) => l.parentId === parts[i].id));
    for (const l of parts) {
      if (l.layerType === 'group' || l.layerType === 'mask') continue;
      if (l.layerType !== 'raster' && l.layerType !== 'vector') return true;
      const tiles = deps.layerManagerRef.current?.occupiedTiles(l.id);
      if (!tiles || (tiles.length && await hasDrawing(l.id))) return true;
    }
    return false;
  };

  const inspect: CelSpacingOps['inspect'] = async (folderId, firstId, secondId, options) => {
    const entries = celEntriesOf(deps.layersRef.current, folderId);
    const segment = spacingSegment(entries, firstId, secondId);
    const key = layerOf(firstId);
    if (!segment || !key) return null;
    const blanks = segment.between.filter((e) => e.blank);
    const real = segment.between.filter((e) => !e.blank);
    const cels: SpacingSegmentCel[] = [];
    for (const e of real) cels.push({ id: e.id, hold: e.hold + (e.gapBefore ?? 0), keep: await isKept(e, entries) && !(await options?.mayRedraw?.(e.id)) });
    const was = normalizeCelSpacing(key.meta?.cel?.spacing)?.stops;
    return {
      keyHold: segment.first.hold + blanks.reduce((sum, e) => sum + e.hold + (e.gapBefore ?? 0), 0),
      cels,
      ...(was?.length === cels.length ? { was } : null),
      blanks: blanks.map((e) => e.id),
      mayEdit: deps.canManageLayer(key) && blanks.every((e) => { const l = layerOf(e.id); return Boolean(l && deps.canManageLayer(l)); }),
    };
  };

  /** From the middle of one drawing to the middle of the other */
  const pathBetween = async (firstId: string, secondId: string): Promise<NonNullable<CelSpacing['path']>> => {
    const { width, height } = deps.canvas ?? { width: 0, height: 0 };
    const middle = async (id: string, x: number) => {
      const layer = layerOf(id);
      const rect = layer && layer.layerType !== 'group' ? (await contentOf(id))?.rect : undefined;
      return rect ? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } : { x: width * x, y: height / 2 };
    };
    const a = await middle(firstId, 0.3);
    let b = await middle(secondId, 0.7);
    // Two drawings in one place would hide the handles behind each other
    if (Math.hypot(a.x - b.x, a.y - b.y) < width / 50) b = { x: a.x + width / 6, y: a.y };
    return [a, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, b];
  };

  const open: CelSpacingOps['open'] = async (folderId, entryIds, currentId) => {
    const entries = celEntriesOf(deps.layersRef.current, folderId);
    const picked = entries.filter((e) => entryIds.includes(e.id));
    const segment = picked.length > 1
      ? spacingSegment(entries, picked[0].id, picked[picked.length - 1].id)
      : spacingSegment(entries, picked[0]?.id ?? currentId ?? '');
    if (!segment) return deps.warn(deps.t.spacingChart.pickKeys, 3500);
    const saved = normalizeCelSpacing(layerOf(segment.first.id)?.meta?.cel?.spacing);
    const drawings = segment.between.filter((e) => !e.blank).length;
    const draft: CelSpacing = saved ?? { stops: spacingStops('even', drawings || 3) };
    celColorStore.close();
    spacingChart.open({
      folderId, firstId: segment.first.id, secondId: segment.second.id,
      draft: { ...draft, path: draft.path ?? await pathBetween(segment.first.id, segment.second.id) },
    });
  };

  const place: CelSpacingOps['place'] = async (folderId, firstId, secondId, raw, options) => {
    const { t, warn } = deps;
    const spacing = normalizeCelSpacing(raw);
    if (!spacing) return null;
    const folder = layerOf(folderId);
    const key = layerOf(firstId);
    const segment = await inspect(folderId, firstId, secondId, options);
    if (!folder || !key || !segment) return null;
    if (!segment.mayEdit) { warn(t.spacingChart.notYours, 3500); return null; }
    const plan = planSpacing(segment.keyHold, segment.cels, spacing, segment.was);
    if (!plan) return null;
    const entries = new Map(celEntriesOf(deps.layersRef.current, folderId).map((e) => [e.id, e]));
    if (plan.cels.includes(null) && !deps.canAddCel(folder)) { warn(t.spacingChart.notShared, 3500); return null; }
    const fixed = plan.cels.some((id, i) => {
      const layer = id && layerOf(id);
      return layer && !deps.canManageLayer(layer) && (entries.get(layer.id)?.hold !== plan.holds[i + 1] || Boolean(entries.get(layer.id)?.gapBefore));
    });
    if (fixed) { warn(t.spacingChart.othersCel, 3500); return null; }

    const used = new Set([...entries.values()].map((e) => e.label));
    let n = [...entries.values()].filter((e) => e.ref === undefined).length + 1;
    const nextName = () => {
      while (used.has(String(n))) n++;
      used.add(String(n));
      return String(n);
    };
    const like = key.layerType === 'group' && key.meta?.cel?.ref === undefined ? key : null;
    const made: string[] = [];
    const order: string[] = [];
    let after = firstId;
    for (const [i, id] of plan.cels.entries()) {
      if (id) { after = id; order.push(id); continue; }
      const hold = plan.holds[i + 1];
      const meta = deps.buildNewCelMeta(folder, key, { mark: 'inbetween', ...(hold > 1 ? { hold } : null) });
      const created = like
        ? await deps.createCelLike(like, nextName(), after, folderId, meta)
        : await deps.createLayerWithUndo(nextName(), 'normal', key.layerType === 'vector' ? 'vector' : 'raster', after, folderId, { meta, select: false });
      if (!created) return null;
      made.push(created.id);
      order.push(created.id);
      after = created.id;
    }
    await deps.waitForLayerModels(made);
    for (const id of [...plan.remove, ...segment.blanks]) await deps.deleteLayerWithUndo(id);

    const change = (id: string, cel: (now: NonNullable<LayerMeta['cel']>) => NonNullable<LayerMeta['cel']>) => {
      const layer = layerOf(id);
      if (!layer || !deps.canManageLayer(layer)) return;
      const next = cel({ ...layer.meta?.cel });
      if (JSON.stringify(next) !== JSON.stringify(layer.meta?.cel ?? {})) void deps.onUpdateLayerProps?.(id, { meta: { ...layer.meta, cel: next } });
    };
    change(firstId, (cel) => ({ ...cel, mark: cel.mark ?? 'key', hold: plan.holds[0], spacing }));
    plan.cels.forEach((id, i) => {
      if (id) change(id, ({ gapBefore: _gap, ...cel }) => ({ ...cel, mark: 'inbetween', hold: plan.holds[i + 1] }));
    });
    change(secondId, (cel) => (cel.ref === undefined ? { ...cel, mark: cel.mark ?? 'key' } : cel));
    deps.mirrorPersonalCelColor(made, folder, key);
    return order;
  };
  const apply = deps.asOneStep(async (folderId: string, firstId: string, secondId: string, spacing: CelSpacing): Promise<boolean> =>
    !canvasBusyLock.isLocked() && (await place(folderId, firstId, secondId, spacing)) !== null);

  return { open, inspect, apply, place };
}
