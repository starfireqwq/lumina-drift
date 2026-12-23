import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
  nextSwatchId, normalizePaintPalette, packPaintAreas, swatchRgb, unpackPaintAreas,
  type LayerMeta, type LayerModel, type PaintArea, type PaintSwatch, type TileData, type UserPayload,
} from '@atelier/shared';
import { celEntriesOf, celLayerOf, entryIndexAt } from '../../engine/AnimationEngine';
import {
  celColorCels, celColorLayers, drawingKind, joinedLineArt, joinPixels, type CelColorCel, type CelColorLayers, type DrawingKind,
} from '../../engine/celColorLayers';
import type { CelScope, CelSkipReason } from '../../engine/celScope';
import { REFERENCE_STEPS, type ColoredFrame } from '../../engine/regionColor';
import { runRegionWork, type RegionColorJob, type RegionColorResult } from '../../engine/regionColorJob';
import { tilesToRestore } from '../../engine/canvasSnapshots';
import type { LayerManager } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { celColorStore, useCelColorStore } from './celColorStore';
import { celScopeStore } from './celScopeStore';
import type { useCelScope } from './useCelScope';
import { spacingChart } from './spacingChartStore';
import { changedTiles, tilesToFullRgba } from './useM4ToolsBridge';

interface Deps {
  readonly canvas: { id: string; width: number; height: number } | null;
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null | undefined>;
  tileSize: () => number;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  celScope: ReturnType<typeof useCelScope>;
  canEditPixels: (layer: LayerModel) => boolean;
  readonly canManageLayer: (layer: LayerModel) => boolean;
  canAddCel: (folder: LayerModel | null) => boolean;
  snapshotLayerTiles: (layer: LayerModel) => Promise<TileData[]>;
  createLayerWithUndo: (name: string, blendMode: string, layerType: 'raster', after: undefined, parentId: string, opts: { meta: LayerMeta | null; select: boolean; belowLayerId: string }) => Promise<LayerModel | null>;
  readonly groupLayers: (ids: string[], opts: { name?: string; meta?: LayerMeta }) => Promise<LayerModel | null>;
  waitForLayerModels: (ids: string[]) => Promise<void>;
  waitForLayerItem: (id: string) => Promise<unknown>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => Promise<unknown> | void;
  onSelectLayer?: (layerId: string) => void;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, desc: string) => void;
  updateUndoRedoState: () => void;
  /** Frame on screen; playing: nothing is read */
  frameNow: () => number;
  isPlaying: () => boolean;
  show: (frame: number, layerId: string) => void;
  /** Brings a point of the canvas into view if it is not */
  reveal: (x: number, y: number) => void;
  screenToCanvas: (x: number, y: number) => { x: number; y: number } | null;
  selectBucket: () => void;
}

export interface CelColorOps {
  open: (folderId: string) => void;
  isOpen: () => boolean;
  fillAt: (screenX: number, screenY: number) => void;
  answer: (x: number, y: number, color: number) => Promise<void>;
  /** From the cel on screen, or again from the one that was corrected */
  run: (fromCel?: string) => Promise<void>;
  next: () => void;
  /** Answers the marked area and goes to the next one */
  resolve: (color: number) => Promise<void>;
  /** Gives every area waiting for an answer the colour suggested for it, in all cels */
  acceptAll: () => Promise<void>;
  addSwatch: (color: string) => Promise<void>;
  editSwatch: (id: number, patch: { name?: string; color?: string }) => Promise<void>;
  removeSwatch: (id: number) => Promise<void>;
}

/** The colours of one cel as something to match against; areas waiting for an answer count as not known */
const frameOf = ({ map, colors, states }: RegionColorResult): ColoredFrame => ({ map, colors: colors.map((c, i) => (states[i] && states[i] !== 'ask' ? c : null)) });

/** 跨格自動上色: carries the flat colours of one cel to the others and asks where it is not sure */
export function useCelColor(deps: Deps): CelColorOps {
  const ref = useRef(deps);
  ref.current = deps;
  const { folderId, gap, lineName } = useCelColorStore();

  const layerOf = (id: string) => ref.current.layersRef.current.find((l) => l.id === id);
  const paletteOf = (id: string): PaintSwatch[] => normalizePaintPalette(layerOf(id)?.meta?.animation?.palette);
  const readPixels = async (layer: LayerModel) => {
    const { canvas, snapshotLayerTiles, tileSize } = ref.current;
    return tilesToFullRgba(await snapshotLayerTiles(layer), canvas!.width, canvas!.height, tileSize());
  };
  /** The cel's layers; one coloured by hand before counts as its colour layer */
  const kinds = useRef(new Map<string, DrawingKind>());
  const versionOf = (l: LayerModel) => `${l.id}@${ref.current.layerManagerRef.current?.getLayerItem(l.id)?.version ?? 0}`;
  const layersIn = async (celId: string, name = celColorStore.get().lineName): Promise<(CelColorLayers & { lines: LayerModel[] }) | null> => {
    const { layersRef, canvas } = ref.current;
    const found = celColorLayers(layersRef.current, celId, name);
    if (!found) return null;
    const read = async (l: LayerModel) => {
      const key = versionOf(l);
      if (!kinds.current.has(key)) kinds.current.set(key, drawingKind(await readPixels(l), canvas!.width, canvas!.height));
      return kinds.current.get(key)!;
    };
    // No layer picked: everything drawn in the cel is its line art, however many layers it is on
    if (!name && found.drawings.length > 1) {
      let drawn = false;
      for (const l of found.drawings) if (await read(l) !== 'empty') drawn = true;
      // An empty cel has nothing to colour, and its line layers stay line layers
      if (!drawn && !found.paint) return null;
      const joined = joinedLineArt(layersRef.current, found, (l) => kinds.current.get(versionOf(l)) ?? 'empty');
      if (joined.lines.length) return joined;
    }
    const one = { ...found, lines: [found.line] };
    await read(found.line);
    return found.under && !['line', 'page'].includes(await read(found.under)) ? { ...one, paint: found.under } : one;
  };
  /** The areas of the last few line arts: finding them is most of the work of one answer */
  const cuts = useRef(new Map<string, NonNullable<RegionColorJob['cut']>>());
  const cels = (id: string) => celColorCels(ref.current.layersRef.current, id);
  const celNow = (id: string): CelColorCel | null => {
    const frame = ref.current.frameNow();
    const list = cels(id);
    // A repeat shows a drawing listed at its first place
    const entries = celEntriesOf(ref.current.layersRef.current, id);
    const shown = celLayerOf(entries[entryIndexAt(entries, frame)]);
    return list.find((c) => c.celId === shown) ?? null;
  };

  const analyse = async (cel: CelColorCel, extra: Partial<RegionColorJob>, palette: PaintSwatch[], signal?: AbortSignal) => {
    const { canvas } = ref.current;
    const found = await layersIn(cel.celId);
    if (!canvas || !found) return null;
    const { gap: bridge } = celColorStore.get();
    const key = `${found.lines.map(versionOf).join()}/${bridge}/${canvas.width}x${canvas.height}`;
    const cut = cuts.current.get(key);
    const pictures: Uint8Array[] = [];
    if (!cut) for (const l of found.lines) pictures.push(await readPixels(l));
    const line = joinPixels(pictures, canvas.width, canvas.height);
    const paint = found.paint ? await readPixels(found.paint) : null;
    const result = await runRegionWork({
      kind: 'color', width: canvas.width, height: canvas.height, line, cut, paint, gap: bridge, palette,
      saved: unpackPaintAreas(found.paint?.meta?.celPaint), ...extra,
    }, signal);
    cuts.current.delete(key);
    cuts.current.set(key, { map: result.map, labels: result.labels });
    if (cuts.current.size > 2) cuts.current.delete(cuts.current.keys().next().value!);
    return { ...found, result };
  };

  const showLook = (celId: string, { labels, step, colors, states }: RegionColorResult) => {
    const { width, height } = ref.current.canvas!;
    celColorStore.set({ look: { celId, width, height, labels, step, across: Math.ceil(width / step), colors, states } });
  };

  /** Makes sure the cel has a colour layer under its line art. A cel that is one layer becomes a folder first. */
  const colourLayer = async (celId: string): Promise<{ celId: string; paint: LayerModel } | CelSkipReason> => {
    const { layersRef, t, groupLayers, onUpdateLayerProps, createLayerWithUndo, waitForLayerModels, waitForLayerItem, onSelectLayer, canManageLayer } = ref.current;
    let found = await layersIn(celId);
    if (!found) return 'noMatch';
    if (found.paint) return found.paint.isLocked ? 'locked' : ref.current.canEditPixels(found.paint) ? { celId, paint: found.paint } : 'notYours';
    if (found.cel.layerType !== 'group') {
      const { cel } = found;
      const { cel: timing, paletteColor, ...own } = cel.meta ?? {};
      const repeats = layersRef.current.filter((l) => l.parentId === cel.parentId && l.meta?.cel?.ref === cel.id);
      if (!canManageLayer(cel) || repeats.some((l) => !canManageLayer(l))) return 'notYours';
      const group = await groupLayers([cel.id], { name: cel.name, meta: { ...(timing ? { cel: timing } : {}), ...(paletteColor ? { paletteColor } : {}) } });
      if (!group) return 'notYours';
      await waitForLayerModels([group.id]);
      await onUpdateLayerProps?.(cel.id, { name: t.celColor.lineLayer, meta: Object.keys(own).length ? own : null });
      for (const l of repeats) await onUpdateLayerProps?.(l.id, { meta: { ...l.meta, cel: { ...l.meta?.cel, ref: group.id } } });
      onSelectLayer?.(cel.id);
      for (let i = 0; i < 80 && layerOf(cel.id)?.parentId !== group.id; i++) await new Promise((r) => setTimeout(r, 25));
      celId = group.id;
      const alone = celColorLayers(layersRef.current, celId, null);
      found = alone && { ...alone, lines: [alone.line] };
      if (!found) throw new Error('the cel did not become a folder');
    }
    // White paper would hide the colours under it
    const scans = found.lines.filter((l) => l.blendMode === 'normal' && kinds.current.get(versionOf(l)) === 'page');
    for (const l of scans) await onUpdateLayerProps?.(l.id, { blendMode: 'multiply' });
    const paint = await createLayerWithUndo(t.celColor.colorLayer, 'normal', 'raster', undefined, found.line.parentId ?? celId,
      { meta: { celPaint: { areas: [] } }, select: false, belowLayerId: found.line.id });
    if (!paint) return 'notYours';
    await waitForLayerModels([paint.id]);
    await waitForLayerItem(paint.id);
    return { celId, paint: layerOf(paint.id) ?? paint };
  };

  const write = async (paint: LayerModel, pixels: Uint8Array | null, areas: PaintArea[]) => {
    const { canvas, snapshotLayerTiles, tileSize, layerManagerRef, scopedUndoRef, userRef, commitTilePatch, onUpdateLayerProps, updateUndoRedoState, t } = ref.current;
    if (pixels && canvas) {
      const before = await snapshotLayerTiles(paint);
      const after = await changedTiles(pixels, canvas.width, canvas.height, tileSize(), before);
      if (after.length) {
        const touched = new Set(after.map(({ col, row }) => `${col},${row}`));
        layerManagerRef.current?.applyTiles(paint.id, after);
        scopedUndoRef.current.push({
          opId: `op_cel_color_${crypto.randomUUID()}`, userId: userRef.current?.id || 'guest', layerId: paint.id, opType: 'STROKE',
          beforeTiles: tilesToRestore(before.filter(({ col, row }) => touched.has(`${col},${row}`)), after),
          afterTiles: after, timestamp: Date.now(), desc: t.celColor.title,
        });
        commitTilePatch(paint.id, after, false, t.celColor.title);
        updateUndoRedoState();
      }
    }
    const packed = packPaintAreas(areas);
    const meta = layerOf(paint.id)?.meta ?? paint.meta;
    if (JSON.stringify(meta?.celPaint?.areas) !== JSON.stringify(packed)) await onUpdateLayerProps?.(paint.id, { meta: { ...meta, celPaint: { areas: packed } } });
  };
  const savePalette = async (id: string, palette: PaintSwatch[]) => {
    const folder = layerOf(id);
    if (!folder?.meta?.animation || JSON.stringify(folder.meta.animation.palette ?? []) === JSON.stringify(palette)) return;
    await ref.current.onUpdateLayerProps?.(id, { meta: { ...folder.meta, animation: { ...folder.meta.animation, palette } } });
  };

  const blocked = (cel: CelColorCel): CelSkipReason | null => {
    const found = celColorLayers(ref.current.layersRef.current, cel.celId, celColorStore.get().lineName);
    if (!found) return 'noMatch';
    if (found.cel.isLocked || found.paint?.isLocked) return 'locked';
    const folder = layerOf(celColorStore.get().folderId ?? '') ?? null;
    if (found.paint ? !ref.current.canEditPixels(found.paint) : !ref.current.canManageLayer(found.cel) || !ref.current.canAddCel(folder)) return 'notYours';
    return null;
  };
  const mayEditPalette = (id: string) => { const folder = layerOf(id); return Boolean(folder && ref.current.canManageLayer(folder)); };

  /** One or many cels, one after another, as a single undo step with progress and a cancel button */
  const over = async (list: CelColorCel[], step: (cel: CelColorCel) => Promise<'done' | 'same' | CelSkipReason>) => {
    const skipped: CelScope['skipped'] = [];
    const targets = list.filter((cel) => {
      const reason = blocked(cel);
      if (reason) skipped.push({ label: cel.label, reason });
      return !reason;
    });
    celColorStore.set({ working: true });
    try {
      return await ref.current.celScope.run(
        { folderId: celColorStore.get().folderId!, targets, skipped, repeats: [], alsoShown: [] }, (target) => step(target as CelColorCel), { quiet: true },
      );
    } finally { celColorStore.set({ working: false }); }
  };

  const colourCel = async (cel: CelColorCel, extra: Partial<RegionColorJob>, palette: PaintSwatch[]) => {
    const layer = await colourLayer(cel.celId);
    if (typeof layer === 'string') return layer;
    const done = await analyse({ ...cel, celId: layer.celId }, extra, palette);
    if (!done) return 'noMatch' as const;
    await write(layer.paint, done.result.paint, done.result.areas);
    palette.splice(0, palette.length, ...done.result.palette);
    return { celId: layer.celId, result: done.result };
  };

  const busy = () => celColorStore.get().working || canvasBusyLock.isLocked() || ref.current.isPlaying();

  const answer: CelColorOps['answer'] = async (x, y, color) => {
    const { folderId: id } = celColorStore.get();
    const cel = id ? celNow(id) : null;
    if (!id || !cel || busy()) return;
    const reason = blocked(cel);
    if (reason) return ref.current.warn(ref.current.t.celScope.reasons[reason], 3000);
    const palette = paletteOf(id);
    let missed = 0;
    let shown: { celId: string; result: RegionColorResult } | null = null;
    const ran = await over([cel], async () => {
      const out = await colourCel(cel, { set: [{ x, y, color }] }, palette);
      if (typeof out === 'string') return out;
      shown = out;
      missed = out.result.missed;
      if (mayEditPalette(id)) await savePalette(id, palette);
      return 'done';
    });
    const now = shown as { celId: string; result: RegionColorResult } | null;
    if (!ran.ok || !now) return;
    if (missed) return ref.current.warn(ref.current.t.celColor.missed, 2500);
    showLook(now.celId, now.result);
    const { focus } = celColorStore.get();
    const inside = focus && now.result.labels[Math.floor(focus.y / now.result.step) * Math.ceil(ref.current.canvas!.width / now.result.step) + Math.floor(focus.x / now.result.step)];
    const order = cels(id).map((c) => c.celId), before = celColorStore.get().stale;
    const earliest = before && order.indexOf(before) >= 0 && order.indexOf(before) < order.indexOf(now.celId) ? before : now.celId;
    celColorStore.set({ stale: earliest, ...(focus && inside && now.result.states[inside - 1] !== 'ask' ? { focus: null } : null) });
  };

  const run: CelColorOps['run'] = async (fromCel) => {
    const { t, warn, frameNow, show } = ref.current;
    const { folderId: id, pickedOnly } = celColorStore.get();
    const base = id ? (fromCel ? cels(id).find((c) => c.celId === fromCel) : celNow(id)) : null;
    if (!id || !base || busy()) return;
    const all = cels(id);
    const from = all.findIndex((c) => c.celId === base.celId);
    const picked = pickedOnly ? new Set(celScopeStore.get().picked?.ids ?? []) : null;
    const wanted = (c: CelColorCel) => !picked || picked.has(c.entryId);
    const after = all.slice(from + 1).filter(wanted);
    // Cels before it only when they were picked; they are matched backwards from here
    const before = picked ? all.slice(0, from).filter(wanted).reverse() : [];
    if (!after.length && !before.length) return warn(t.celColor.nothingAfter, 3000);
    const palette = paletteOf(id);
    const frame = frameNow();
    // Nothing coloured to start from: say so before anything is made
    celColorStore.set({ working: true });
    const seen = await analyse(base, { whole: true }, palette).finally(() => celColorStore.set({ working: false }));
    if (!seen?.result.colors.some((c) => c)) return warn(t.celColor.noColours, 5000);
    let first: ColoredFrame | null = null;
    let way: ColoredFrame[] = [];
    // Starting in the middle: the coloured cels right before it know the figure too
    celColorStore.set({ working: true });
    try {
      for (const cel of all.slice(Math.max(0, from - 3), from)) {
        const known = cel.areas.length && after.length ? await analyse(cel, {}, [...palette]) : null;
        way = known ? [...way, frameOf(known.result)] : [];
      }
    } finally { celColorStore.set({ working: false }); }
    let asks = 0, coloured = 0, baseCel = base.celId;
    const ran = await over([base, ...after, ...before], async (cel) => {
      if (cel === before[0]) way = [first!];
      const refs = first ? [...new Set([...REFERENCE_STEPS.map((n) => way[way.length - n]).filter(Boolean), first])] : undefined;
      const out = await colourCel(cel, first ? { refs } : { whole: true }, palette);
      if (typeof out === 'string') return out;
      if (mayEditPalette(id)) await savePalette(id, palette);
      const frameColours = frameOf(out.result);
      if (!first) {
        first = frameColours;
        way.push(frameColours);
        baseCel = out.celId;
        return 'same';
      }
      way.push(frameColours);
      coloured++;
      asks += out.result.states.filter((s) => s === 'ask').length;
      return 'done';
    });
    if (!ran.ok) return;
    const line = celColorLayers(ref.current.layersRef.current, baseCel)?.line;
    if (line) show(frame, line.id);
    celColorStore.set({ stale: null, focus: null });
    warn((asks ? t.celColor.doneAsk : t.celColor.doneAll).replace('{n}', String(coloured)).replace('{ask}', String(asks)), 5000);
  };

  const next = (answered?: { celId: string; x: number; y: number }) => {
    const { folderId: id, focus } = celColorStore.get();
    if (!id || busy()) return;
    const all = cels(id);
    const at = Math.max(0, all.findIndex((c) => c.celId === (celNow(id)?.celId ?? '')));
    const asks = all.flatMap((cel, i) => cel.areas.filter((a) => a.state === 'ask').map((a) => ({ cel, i, a })))
      .filter(({ cel, a }) => !(answered && answered.celId === cel.celId && answered.x === a.x && answered.y === a.y));
    if (!asks.length) return ref.current.warn(ref.current.t.celColor.noneLeft, 2500);
    const current = asks.findIndex(({ cel, a }) => focus?.celId === cel.celId && focus.x === a.x && focus.y === a.y);
    const pick = current >= 0 ? asks[(current + 1) % asks.length] : asks.find(({ i }) => i >= at) ?? asks[0];
    const line = celColorLayers(ref.current.layersRef.current, pick.cel.celId, celColorStore.get().lineName)?.line;
    ref.current.show(pick.cel.frame, line?.id ?? pick.cel.celId);
    ref.current.reveal(pick.a.x, pick.a.y);
    celColorStore.set({ focus: { celId: pick.cel.celId, x: pick.a.x, y: pick.a.y } });
  };

  const resolve: CelColorOps['resolve'] = async (color) => {
    const { focus } = celColorStore.get();
    if (!focus) return;
    await answer(focus.x, focus.y, color);
    if (!celColorStore.get().focus) next(focus);
  };

  const acceptAll: CelColorOps['acceptAll'] = async () => {
    const { folderId: id } = celColorStore.get();
    if (!id || busy()) return;
    const open = (cel: CelColorCel) => cel.areas.flatMap((a) => (a.state === 'ask' && a.color !== null ? [{ x: a.x, y: a.y, color: a.color }] : []));
    const list = cels(id).filter((cel) => open(cel).length);
    const palette = paletteOf(id);
    let filled = 0;
    const ran = await over(list, async (cel) => {
      const set = open(cel);
      const out = await colourCel(cel, { set }, palette);
      if (typeof out === 'string') return out;
      filled += set.length - out.result.missed;
      return 'done';
    });
    if (!ran.ok) return;
    lookKey.current = '';
    celColorStore.set({ focus: null });
    ref.current.warn(ref.current.t.celColor.acceptedAll.replace('{n}', String(filled)), 4000);
  };

  const editPaletteNow = async (change: (palette: PaintSwatch[]) => PaintSwatch[] | null) => {
    const { folderId: id } = celColorStore.get();
    if (!id || busy()) return;
    if (!mayEditPalette(id)) return ref.current.warn(ref.current.t.celColor.paletteNotYours, 3000);
    const palette = change(paletteOf(id));
    if (!palette) return;
    const before = layerOf(id);
    await savePalette(id, palette);
    // The next change reads the palette from the layer: wait until this one is there
    for (let i = 0; i < 60 && layerOf(id) === before; i++) await new Promise((resolve) => setTimeout(resolve, 16));
  };
  /** One change after the other, or quick ones would each start from the same palette and overwrite each other */
  const paletteQueue = useRef<Promise<unknown>>(Promise.resolve());
  const editPalette = (change: (palette: PaintSwatch[]) => PaintSwatch[] | null): Promise<void> => {
    const turn = paletteQueue.current.then(() => editPaletteNow(change));
    paletteQueue.current = turn.catch(() => undefined);
    return turn;
  };
  const addSwatch: CelColorOps['addSwatch'] = (color) => editPalette((palette) => {
    const same = palette.find((s) => s.color === color.toLowerCase());
    const id = same?.id ?? nextSwatchId(palette);
    celColorStore.set({ active: id });
    return same ? null : [...palette, { id, color: color.toLowerCase() }];
  });
  const removeSwatch: CelColorOps['removeSwatch'] = (id) => editPalette((palette) => {
    celColorStore.set({ active: null });
    return palette.filter((s) => s.id !== id);
  });
  const editSwatch: CelColorOps['editSwatch'] = async (swatchId, patch) => {
    const { folderId: id } = celColorStore.get();
    const old = id ? paletteOf(id).find((s) => s.id === swatchId) : undefined;
    const change = (palette: PaintSwatch[]) => normalizePaintPalette(palette.map((s) => (s.id === swatchId ? { ...s, ...patch } : s)));
    if (!id || !old || !patch.color || patch.color.toLowerCase() === old.color) return editPalette(change);
    if (busy()) return;
    if (!mayEditPalette(id)) return ref.current.warn(ref.current.t.celColor.paletteNotYours, 3000);
    const from = swatchRgb(old.color), to = swatchRgb(patch.color);
    const list = cels(id).filter((c) => c.areas.some((a) => a.color === swatchId));
    if (!list.length) return editPalette(change);
    const last = list[list.length - 1];
    const ran = await over(list, async (cel) => {
      const paint = celColorLayers(ref.current.layersRef.current, cel.celId, celColorStore.get().lineName)?.paint;
      const pixels = paint && await runRegionWork({ kind: 'recolor', pixels: await readPixels(paint), from, to });
      if (paint && pixels) await write(paint, pixels, cel.areas);
      if (cel === last) await savePalette(id, change(paletteOf(id)));
      return pixels ? 'done' : 'same';
    });
    if (ran.ok) ref.current.warn(ref.current.t.celColor.recoloured.replace('{n}', String(ran.changed)), 3000);
  };

  const fillAt: CelColorOps['fillAt'] = (sx, sy) => {
    const { canvas, screenToCanvas, warn, t } = ref.current;
    const at = screenToCanvas(sx, sy);
    if (!canvas || !at || at.x < 0 || at.y < 0 || at.x >= canvas.width || at.y >= canvas.height) return;
    const { active } = celColorStore.get();
    if (active === null) return warn(t.celColor.pickColour, 3000);
    void answer(at.x, at.y, active).catch((error) => { console.warn('[cel-color]', error); warn(t.celScope.failed, 3500); });
  };

  /** Keeps the areas of the cel on screen known, so the ones waiting for an answer can be marked */
  const lookKey = useRef('');
  const refresh = useCallback(async (signal: AbortSignal) => {
    const { folderId: id, gap: g, lineName: name } = celColorStore.get();
    const { layerManagerRef, canvas } = ref.current;
    if (!id || !canvas || busy()) return;
    if (!layerOf(id)) return celColorStore.close();
    const cel = celNow(id);
    const found = cel && await layersIn(cel.celId, name);
    const lm = layerManagerRef.current;
    if (!cel || !found || !lm) { if (celColorStore.get().look) celColorStore.set({ look: null }); lookKey.current = ''; return; }
    const version = (l: LayerModel | null) => (l ? `${l.id}@${lm.getLayerItem(l.id)?.version ?? 0}` : '-');
    const key = [cel.celId, found.lines.map(version).join(), version(found.paint), g, JSON.stringify(found.paint?.meta?.celPaint?.areas ?? []).length, paletteOf(id).map((s) => s.color).join()].join('|');
    if (key === lookKey.current) return;
    lookKey.current = key;
    if (celColorStore.get().look?.celId !== cel.celId) celColorStore.set({ look: null });
    const done = await analyse(cel, {}, paletteOf(id), signal);
    if (done && !signal.aborted && lookKey.current === key) showLook(cel.celId, done.result);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!folderId) return;
    const stop = new AbortController();
    let reading = false;
    lookKey.current = '';
    const tick = () => {
      if (reading) return;
      reading = true;
      void refresh(stop.signal).catch((error) => { if (!stop.signal.aborted) console.warn('[cel-color] could not read the cel:', error); }).finally(() => { reading = false; });
    };
    tick();
    const timer = setInterval(tick, 300);
    return () => { clearInterval(timer); stop.abort(); };
  }, [folderId, gap, lineName, refresh]);
  useEffect(() => () => celColorStore.close(), []);

  return {
    open: (id) => {
      // Both windows open in the same place: the one asked for last stays
      spacingChart.close();
      const palette = paletteOf(id);
      celColorStore.set({ folderId: id, look: null, focus: null, stale: null, active: palette[0]?.id ?? null });
      ref.current.selectBucket();
    },
    isOpen: () => celColorStore.get().folderId !== null,
    fillAt, answer, run, next: () => next(), resolve, acceptAll, addSwatch, editSwatch, removeSwatch,
  };
}
