import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
  nextSwatchId, normalizeCelLook, normalizePaintPalette, paintMeta, SHADE_USES, swatchRgb, unpackPaintAreas,
  type CelLook, type LayerMeta, type LayerModel, type PaintArea, type PaintSwatch, type ShadeUse, type TileData, type UserPayload,
} from '@atelier/shared';
import { celEntriesOf, celLayerOf, entryIndexAt } from '../../engine/AnimationEngine';
import {
  celColorCels, celColorLayers, drawingKind, joinedLineArt, joinPixels, MADE_PARTS, type CelColorCel, type CelColorLayers, type DrawingKind, type MadePart,
} from '../../engine/celColorLayers';
import type { CelScope, CelSkipReason } from '../../engine/celScope';
import { REFERENCE_STEPS, type ColoredFrame } from '../../engine/regionColor';
import { printOfPixels } from '../../engine/inbetweenJob';
import { litColour } from '../../engine/celLines';
import { colourKey, runRegionWork, type RegionColorJob, type RegionColorResult } from '../../engine/regionColorJob';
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
  deleteLayerWithUndo: (layerId: string) => Promise<boolean>;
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
  /** Makes a palette entry a base colour, a shadow or a highlight; cels that use it are taken apart anew */
  setUse: (id: number, use: ShadeUse | undefined) => Promise<void>;
  /** How the line, shadow and highlight layers of all cels look */
  setLook: (patch: Partial<CelLook>) => Promise<void>;
}

/** The colours of one cel as something to match against; areas waiting for an answer count as not known */
/** Bytes of known areas to keep: about 25 cels of 2048 px, fewer on a phone */
const CUTS_KEPT = ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) >= 8 ? 220e6 : 60e6;

const frameOf = ({ map, colors, shades, states }: RegionColorResult): ColoredFrame => ({ map, colors: colors.map((c, i) => (states[i] && states[i] !== 'ask' ? colourKey(c, shades[i]) : null)) });

/** 跨格自動上色: carries the flat colours of one cel to the others and asks where it is not sure */
export function useCelColor(deps: Deps): CelColorOps {
  const ref = useRef(deps);
  ref.current = deps;
  const { folderId, gap, lineName, borderId } = useCelColorStore();

  const layerOf = (id: string) => ref.current.layersRef.current.find((l) => l.id === id);
  const paletteOf = (id: string): PaintSwatch[] => normalizePaintPalette(layerOf(id)?.meta?.animation?.palette);
  /** While a new look is being given to the cels: the folder gets it with the last one */
  const newLook = useRef<CelLook | null>(null);
  const lookOf = () => normalizeCelLook(newLook.current ?? layerOf(celColorStore.get().folderId ?? '')?.meta?.animation?.celLook);
  /** What a layer holds, read once while it stays the same: one cel is read, compared and written several times */
  const tilesRead = useRef(new Map<string, TileData[]>());
  const readTiles = async (layer: LayerModel): Promise<TileData[]> => {
    const key = versionOf(layer), known = tilesRead.current.get(key);
    if (known) return known;
    const tiles = await ref.current.snapshotLayerTiles(layer);
    if (versionOf(layer) !== key) return tiles;
    tilesRead.current.set(key, tiles);
    if (tilesRead.current.size > 6) tilesRead.current.delete(tilesRead.current.keys().next().value!);
    return tiles;
  };
  const readPixels = async (layer: LayerModel) => {
    const { canvas, tileSize } = ref.current;
    return tilesToFullRgba(await readTiles(layer), canvas!.width, canvas!.height, tileSize());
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
  /** The areas of the last line arts: finding them is most of the work of one answer, and of a new look for all cels */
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

  /** Whether a layer made here has been drawn on since */
  const prints = useRef(new Map<string, string>());
  const handMade = async (layer: LayerModel) => {
    if (!layer.meta?.celPrint) return false;
    const key = versionOf(layer);
    if (!prints.current.has(key)) {
      if (prints.current.size > 64) prints.current.clear();
      prints.current.set(key, printOfPixels(await readPixels(layer)) || 'none');
    }
    return prints.current.get(key) !== layer.meta.celPrint;
  };
  const borderLayer = () => { const { borderId } = celColorStore.get(); return borderId ? layerOf(borderId) ?? null : null; };

  const analyse = async (cel: CelColorCel, extra: Partial<RegionColorJob>, palette: PaintSwatch[], signal?: AbortSignal) => {
    const { canvas } = ref.current;
    const found = await layersIn(cel.celId);
    if (!canvas || !found) return null;
    const { gap: bridge } = celColorStore.get();
    // Lines mended on the outline layer close areas too, and so does a layer outside the cel (the picture frame)
    const mended = found.parts.ink && await handMade(found.parts.ink) ? [found.parts.ink] : [];
    const border = borderLayer();
    const from = [...found.lines, ...mended, ...(border ? [border] : [])];
    const key = `${from.map(versionOf).join()}/${bridge}/${canvas.width}x${canvas.height}`;
    const cut = cuts.current.get(key);
    const pictures: Uint8Array[] = [];
    if (!cut) for (const l of from) pictures.push(await readPixels(l));
    const line = joinPixels(pictures, canvas.width, canvas.height);
    const paint = found.paint ? await readPixels(found.paint) : null;
    const shade: NonNullable<RegionColorJob['shade']> = {};
    for (const use of SHADE_USES) if (found.parts[use]) shade[use] = await readPixels(found.parts[use]!);
    const result = await runRegionWork({
      kind: 'color', width: canvas.width, height: canvas.height, line, cut, paint, shade, gap: bridge, palette,
      saved: unpackPaintAreas(found.paint?.meta?.celPaint), ...extra,
    }, signal);
    cuts.current.delete(key);
    cuts.current.set(key, { map: result.map, labels: result.labels });
    let kept = 0;
    for (const cutOf of cuts.current.values()) kept += cutOf.labels.byteLength;
    for (const [old, cutOf] of cuts.current) {
      if (kept <= CUTS_KEPT || cuts.current.size <= 2) break;
      cuts.current.delete(old);
      kept -= cutOf.labels.byteLength;
    }
    return { ...found, result };
  };

  const showLook = (celId: string, { labels, step, colors, shades, states }: RegionColorResult) => {
    const { width, height } = ref.current.canvas!;
    celColorStore.set({ look: { celId, width, height, labels, step, across: Math.ceil(width / step), colors, shades, states } });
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
      // The same pixels under another version: known already what kind of drawing it is
      if (found && !kinds.current.has(versionOf(found.line))) kinds.current.set(versionOf(found.line), drawingKind(await readPixels(found.line), ref.current.canvas!.width, ref.current.canvas!.height));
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

  const writePixels = async (layer: LayerModel, pixels: Uint8Array) => {
    const { canvas, tileSize, layerManagerRef, scopedUndoRef, userRef, commitTilePatch, updateUndoRedoState, t } = ref.current;
    if (!canvas) return;
    const before = await readTiles(layer);
    const after = await changedTiles(pixels, canvas.width, canvas.height, tileSize(), before);
    if (!after.length) return;
    const touched = new Set(after.map(({ col, row }) => `${col},${row}`));
    layerManagerRef.current?.applyTiles(layer.id, after);
    scopedUndoRef.current.push({
      opId: `op_cel_color_${crypto.randomUUID()}`, userId: userRef.current?.id || 'guest', layerId: layer.id, opType: 'STROKE',
      beforeTiles: tilesToRestore(before.filter(({ col, row }) => touched.has(`${col},${row}`)), after),
      afterTiles: after, timestamp: Date.now(), desc: t.celColor.title,
    });
    commitTilePatch(layer.id, after, false, t.celColor.title);
    updateUndoRedoState();
  };
  const write = async (paint: LayerModel, pixels: Uint8Array | null, areas: PaintArea[]) => {
    if (pixels) await writePixels(paint, pixels);
    const celPaint = paintMeta(areas);
    const meta = layerOf(paint.id)?.meta ?? paint.meta;
    if (JSON.stringify(meta?.celPaint) !== JSON.stringify(celPaint)) await ref.current.onUpdateLayerProps?.(paint.id, { meta: { ...meta, celPaint } });
  };

  /** The shadow, highlight or line layer of a cel; made in its place the first time, with the look all cels have */
  const partLayer = async (celId: string, part: MadePart): Promise<LayerModel> => {
    const { layersRef, t, createLayerWithUndo, waitForLayerModels, waitForLayerItem, onUpdateLayerProps } = ref.current;
    const found = (await layersIn(celId))!;
    if (found.parts[part]) return found.parts[part]!;
    const above = MADE_PARTS.slice(MADE_PARTS.indexOf(part) + 1).map((p) => found.parts[p]).find(Boolean) ?? found.line;
    const blend = part === 'ink' ? { mode: 'normal', opacity: found.lines.length === 1 ? found.line.opacity : 1 } : lookOf().blend[part];
    const made = await createLayerWithUndo(t.celColor.parts[part], blend.mode, 'raster', undefined, above.parentId ?? celId, { meta: { celPart: part }, select: false, belowLayerId: above.id });
    if (!made) throw new Error(`no ${part} layer`);
    await waitForLayerModels([made.id]);
    await waitForLayerItem(made.id);
    const clip = part === 'shadow' || part === 'light';
    if (clip || blend.opacity !== 1) await onUpdateLayerProps?.(made.id, { ...(clip ? { clipToBelow: true } : {}), ...(blend.opacity !== 1 ? { opacity: blend.opacity } : {}) });
    return layerOf(made.id) ?? made;
  };

  /** Outline and coloured lines on layers of their own; the drawing itself is only hidden. false: they were changed by hand and stay */
  const splitLines = async (celId: string, result: RegionColorResult, palette: PaintSwatch[]): Promise<boolean> => {
    const { canvas, layersRef, onUpdateLayerProps } = ref.current;
    const found = await layersIn(celId);
    if (!found || !canvas) return true;
    for (const part of ['ink', 'lines'] as const) if (found.parts[part] && await handMade(found.parts[part]!)) return false;
    const pictures: Uint8Array[] = [];
    for (const l of found.lines) pictures.push(await readPixels(l));
    const look = lookOf(), swatch = new Map(palette.map((s) => [s.id, s]));
    const rgb = (id: number | null) => { const s = id ? swatch.get(id) : undefined; return s ? swatchRgb(s.color) : null; };
    const flat = result.colors.map((c, i) => {
      const use = swatch.get(result.shades[i])?.use, shade = use ? rgb(result.shades[i]) : null;
      return shade ? litColour(rgb(c), shade, look.blend[use!]) : rgb(c);
    });
    const out = await runRegionWork({
      kind: 'lines', width: canvas.width, height: canvas.height, pictures, labels: result.labels, step: result.step, flat,
      open: result.states.map((s) => !s || s === 'ask'), mode: look.mode, color: swatchRgb(look.color),
    });
    if (!out) return true;
    for (const [part, pixels] of [['ink', out.ink], ['lines', out.lines]] as const) {
      const print = printOfPixels(pixels) || 'none';
      if (print === 'none' && !(await layersIn(celId))?.parts[part]) continue;
      const layer = await partLayer(celId, part);
      await writePixels(layer, pixels);
      prints.current.set(versionOf(layer), print);
      const meta = layerOf(layer.id)?.meta ?? layer.meta;
      if (meta?.celPrint !== print) await onUpdateLayerProps?.(layer.id, { meta: { ...meta, celPart: part, celPrint: print } });
    }
    for (const l of found.lines) {
      const live = layersRef.current.find((x) => x.id === l.id) ?? l;
      if (live.meta?.celPart !== 'source' || live.isVisible) await onUpdateLayerProps?.(l.id, { isVisible: false, meta: { ...live.meta, celPart: 'source' } });
    }
    return true;
  };
  const joinLines = async (celId: string) => {
    const { deleteLayerWithUndo, onUpdateLayerProps } = ref.current;
    const found = await layersIn(celId);
    if (!found) return;
    for (const l of found.drawings.filter((x) => x.meta?.celPart === 'source')) {
      const { celPart: _part, ...rest } = l.meta ?? {};
      await onUpdateLayerProps?.(l.id, { isVisible: true, meta: Object.keys(rest).length ? rest : null });
    }
    for (const part of ['ink', 'lines'] as const) if (found.parts[part]) await deleteLayerWithUndo(found.parts[part]!.id);
  };
  const savePalette = async (id: string, palette: PaintSwatch[], celLook?: CelLook) => {
    const folder = layerOf(id);
    if (!folder?.meta?.animation) return;
    const { animation } = folder.meta;
    if (JSON.stringify(animation.palette ?? []) === JSON.stringify(palette) && (!celLook || JSON.stringify(animation.celLook) === JSON.stringify(celLook))) return;
    await ref.current.onUpdateLayerProps?.(id, { meta: { ...folder.meta, animation: { ...animation, palette, ...(celLook ? { celLook } : {}) } } });
  };

  const blocked = (cel: CelColorCel): CelSkipReason | null => {
    const found = celColorLayers(ref.current.layersRef.current, cel.celId, celColorStore.get().lineName);
    if (!found) return 'noMatch';
    const made = MADE_PARTS.flatMap((part) => found.parts[part] ?? []);
    if (found.cel.isLocked || found.paint?.isLocked || made.some((l) => l.isLocked)) return 'locked';
    if (made.some((l) => !ref.current.canEditPixels(l)) || (lookOf().split && found.drawings.some((l) => !ref.current.canManageLayer(l)))) return 'notYours';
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
    } finally { celColorStore.set({ working: false }); tilesRead.current.clear(); }
  };

  const colourCel = async (cel: CelColorCel, extra: Partial<RegionColorJob>, palette: PaintSwatch[]) => {
    const layer = await colourLayer(cel.celId);
    if (typeof layer === 'string') return layer;
    const { split } = lookOf();
    const done = await analyse({ ...cel, celId: layer.celId }, { soft: split, ...extra }, palette);
    if (!done) return 'noMatch' as const;
    const { result } = done;
    await write(layer.paint, result.paint, result.areas);
    for (const use of SHADE_USES) if (result.shade[use]) await writePixels(await partLayer(layer.celId, use), result.shade[use]!);
    palette.splice(0, palette.length, ...result.palette);
    const kept = split && result.areas.some((a) => a.color) ? await splitLines(layer.celId, result, palette) : true;
    return { celId: layer.celId, result, kept };
  };

  const busy = () => celColorStore.get().working || canvasBusyLock.isLocked() || ref.current.isPlaying();

  const answer = async (x: number, y: number, color: number, whole?: PaintArea) => {
    const { folderId: id } = celColorStore.get();
    const cel = id ? celNow(id) : null;
    if (!id || !cel || busy()) return;
    const reason = blocked(cel);
    if (reason) return ref.current.warn(ref.current.t.celScope.reasons[reason], 3000);
    const palette = paletteOf(id);
    let missed = 0;
    let shown: { celId: string; result: RegionColorResult } | null = null;
    const ran = await over([cel], async () => {
      const out = await colourCel(cel, whole ? { answers: [whole] } : { set: [{ x, y, color }] }, palette);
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
    const areaAt = (px: number, py: number) => now.result.labels[Math.floor(py / now.result.step) * Math.ceil(ref.current.canvas!.width / now.result.step) + Math.floor(px / now.result.step)] - 1;
    // Clipped to the base colour: without one there is nothing to see
    if (now.result.shades[areaAt(x, y)] && !now.result.colors[areaAt(x, y)]) ref.current.warn(ref.current.t.celColor.needBase, 4000);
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
    if (!seen?.result.colors.some((c, i) => c || seen.result.shades[i])) return warn(t.celColor.noColours, 5000);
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
    const made = celColorLayers(ref.current.layersRef.current, baseCel);
    if (made) show(frame, (made.parts.ink ?? made.line).id);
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
    const made = celColorLayers(ref.current.layersRef.current, pick.cel.celId, celColorStore.get().lineName);
    ref.current.show(pick.cel.frame, (made?.parts.ink ?? made?.line)?.id ?? pick.cel.celId);
    ref.current.reveal(pick.a.x, pick.a.y);
    celColorStore.set({ focus: { celId: pick.cel.celId, x: pick.a.x, y: pick.a.y } });
  };

  const resolve: CelColorOps['resolve'] = async (color) => {
    const { focus } = celColorStore.get();
    if (!focus) return;
    // The suggestion may be a shadow on a base colour: taken as it is
    const guess = cels(celColorStore.get().folderId ?? '').find((c) => c.celId === focus.celId)?.areas.find((a) => a.x === focus.x && a.y === focus.y);
    await answer(focus.x, focus.y, color, guess?.shade && color === guess.color ? guess : undefined);
    if (!celColorStore.get().focus) next(focus);
  };

  const acceptAll: CelColorOps['acceptAll'] = async () => {
    const { folderId: id } = celColorStore.get();
    if (!id || busy()) return;
    const open = (cel: CelColorCel) => cel.areas.flatMap((a) => (a.state === 'ask' && a.color !== null ? [a] : []));
    const list = cels(id).filter((cel) => open(cel).length);
    const palette = paletteOf(id);
    let filled = 0;
    const ran = await over(list, async (cel) => {
      const set = open(cel);
      const out = await colourCel(cel, { answers: set }, palette);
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
    const list = cels(id).filter((c) => c.areas.some((a) => a.color === swatchId || a.shade === swatchId));
    if (!list.length) return editPalette(change);
    const last = list[list.length - 1], { split } = lookOf();
    const ran = await over(list, async (cel) => {
      const found = celColorLayers(ref.current.layersRef.current, cel.celId, celColorStore.get().lineName);
      const layer = old.use ? found?.parts[old.use] : found?.paint;
      const pixels = layer && await runRegionWork({ kind: 'recolor', pixels: await readPixels(layer), from, to });
      if (layer && pixels) await writePixels(layer, pixels);
      if (pixels && split) await colourCel(cel, { was: from }, change(paletteOf(id)));
      if (cel === last) await savePalette(id, change(paletteOf(id)));
      return pixels ? 'done' : 'same';
    });
    if (ran.ok) ref.current.warn(ref.current.t.celColor.recoloured.replace('{n}', String(ran.changed)), 3000);
  };

  const setUse: CelColorOps['setUse'] = async (swatchId, use) => {
    const { folderId: id } = celColorStore.get();
    if (!id || busy()) return;
    if (!mayEditPalette(id)) return ref.current.warn(ref.current.t.celColor.paletteNotYours, 3000);
    const change = (palette: PaintSwatch[]) => normalizePaintPalette(palette.map(({ use: _use, ...s }) => (s.id === swatchId ? { ...s, use } : { ...s, use: _use })));
    const list = cels(id).filter((c) => c.areas.some((a) => a.color === swatchId || a.shade === swatchId));
    if (!list.length) return editPalette(change);
    const palette = change(paletteOf(id)), last = list[list.length - 1];
    await over(list, async (cel) => {
      const out = await colourCel(cel, {}, palette);
      if (cel === last) await savePalette(id, palette);
      return typeof out === 'string' ? out : 'done';
    });
    lookKey.current = '';
  };

  const setLook: CelColorOps['setLook'] = async (patch) => {
    const { folderId: id } = celColorStore.get();
    if (!id || busy()) return;
    const { t, warn } = ref.current;
    if (!mayEditPalette(id)) return warn(t.celColor.paletteNotYours, 3000);
    const before = lookOf(), after = normalizeCelLook({ ...before, ...patch, blend: { ...before.blend, ...patch.blend } });
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const blended = (Object.keys(patch.blend ?? {}) as Array<keyof typeof after.blend>).filter((k) => JSON.stringify(before.blend[k]) !== JSON.stringify(after.blend[k]));
    const relined = before.split !== after.split || (after.split && (before.mode !== after.mode || (after.mode === 'fixed' && before.color !== after.color)
      || (after.mode === 'near' && blended.some((k) => k !== 'lines'))));
    const list = cels(id).filter((c) => (relined && c.areas.length) || blended.some((k) => celColorLayers(ref.current.layersRef.current, c.celId)?.parts[k]));
    if (!list.length) return savePalette(id, paletteOf(id), after);
    const palette = paletteOf(id), last = list[list.length - 1];
    let kept = 0;
    newLook.current = after;
    try {
      await over(list, async (cel) => {
        const parts = celColorLayers(ref.current.layersRef.current, cel.celId)?.parts ?? {};
        for (const k of blended) if (parts[k]) await ref.current.onUpdateLayerProps?.(parts[k]!.id, { blendMode: after.blend[k].mode as LayerModel['blendMode'], opacity: after.blend[k].opacity });
        if (relined && !after.split) await joinLines(cel.celId);
        else if (relined) {
          const out = await colourCel(cel, {}, palette);
          if (typeof out === 'string') return out;
          if (!out.kept) kept++;
        }
        if (cel === last) await savePalette(id, palette, after);
        return 'done';
      });
    } finally { newLook.current = null; }
    lookKey.current = '';
    if (kept) warn(t.celColor.linesKept.replace('{n}', String(kept)), 5000);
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
    const key = [cel.celId, found.lines.map(version).join(), version(found.paint), ...MADE_PARTS.map((part) => version(found.parts[part] ?? null)), version(borderLayer()), g,
      JSON.stringify(found.paint?.meta?.celPaint ?? []).length, paletteOf(id).map((s) => `${s.color}${s.use ?? ''}`).join()].join('|');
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
  }, [folderId, gap, lineName, borderId, refresh]);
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
    fillAt, answer: (x, y, color) => answer(x, y, color), setUse, setLook, run, next: () => next(), resolve, acceptAll, addSwatch, editSwatch, removeSwatch,
  };
}
