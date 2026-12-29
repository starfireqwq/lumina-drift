import { useEffect, useRef, type RefObject } from 'react';
import {
  MAX_TWEEN_PINS, spacingPathPoints, type CelSpacing, type LayerModel, type TileData, type TweenPin, type UserPayload,
} from '@atelier/shared';
import { celEntriesOf, celLayerOf, type CelEntry } from '../../engine/AnimationEngine';
import { celColorLayers, drawingKind, joinedLineArt, joinPixels, type CelColorLayers, type DrawingKind } from '../../engine/celColorLayers';
import type { CelTarget } from '../../engine/celScope';
import { entryFrames } from '../../engine/celScope';
import { tilesToRestore } from '../../engine/canvasSnapshots';
import { MIN_FOUND, printOfPixels, printOfStrokes, TweenWorker, type TweenPicture, type TweenSource } from '../../engine/inbetweenJob';
import type { LayerManager } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { VectorEngine } from '../../engine/VectorEngine';
import { newVectorStrokeId } from '../../engine/vectorEditing';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { celColorStore } from './celColorStore';
import { inbetweenStore, useInbetweenStore } from './inbetweenStore';
import { spacingChart, useSpacingChart } from './spacingChartStore';
import { tilesAsync } from './tools/asyncTiles';
import type { useCelScope } from './useCelScope';
import type { CelSpacingOps } from './useCelSpacing';
import { changedTiles, tilesToFullRgba } from './useM4ToolsBridge';

interface Deps {
  readonly canvas: { id: string; width: number; height: number } | null;
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  vectorEngineRef: RefObject<VectorEngine | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null | undefined>;
  tileSize: () => number;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  celScope: ReturnType<typeof useCelScope>;
  spacing: CelSpacingOps;
  canEditPixels: (layer: LayerModel) => boolean;
  readonly canManageLayer: (layer: LayerModel) => boolean;
  snapshotLayerTiles: (layer: LayerModel) => Promise<TileData[]>;
  waitForLayerItem: (id: string) => Promise<unknown>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => Promise<unknown> | void;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, desc: string) => void;
  commitOp: (layerId: string, type: string, payload: unknown) => void;
  updateUndoRedoState: () => void;
  frameNow: () => number;
  isPlaying: () => boolean;
  show: (frame: number, layerId: string) => void;
  reveal: (x: number, y: number) => void;
  screenToCanvas: (x: number, y: number) => { x: number; y: number } | null;
}

export interface InbetweenOps {
  open: () => void;
  isOpen: () => boolean;
  /** A press on the canvas: a place on the first key, then the same place on the second */
  pickAt: (screenX: number, screenY: number) => void;
  setPins: (pins: TweenPin[]) => void;
  nextGap: () => void;
  make: () => Promise<void>;
}

/** Gaps in the lines smaller than this are bridged when the closed areas are read */
const AREA_GAP = 3;

/** How far the drawing at each stop is moved so that it follows the chart's path instead of the straight way */
function shifts({ stops, path }: CelSpacing): Array<[number, number]> {
  if (!path) return stops.map(() => [0, 0]);
  const [a, , b] = path;
  return spacingPathPoints(path, stops).map((p, i) => [p.x - a.x - (b.x - a.x) * stops[i], p.y - a.y - (b.y - a.y) * stops[i]]);
}

/** 自動產生中割: draws the lines of the in-betweens from the two keys of the spacing chart */
export function useInbetween(deps: Deps): InbetweenOps {
  const ref = useRef(deps);
  ref.current = deps;
  const worker = useRef<TweenWorker | null>(null);
  const looks = useRef(new Map<number, TweenPicture>());
  const { open } = useSpacingChart();
  const { on, loaded, result, index, playing, lineName, guides, guideMode } = useInbetweenStore();
  const draft = open?.draft;
  const pinKey = JSON.stringify(draft?.pins ?? []);
  const activeGuides = guideMode ? guides : undefined;
  const shapeKey = JSON.stringify([draft?.stops, draft?.path, activeGuides]);

  const layerOf = (id: string) => ref.current.layersRef.current.find((l) => l.id === id);
  const readPixels = async (layer: LayerModel) => {
    const { canvas, snapshotLayerTiles, tileSize } = ref.current;
    return tilesToFullRgba(await snapshotLayerTiles(layer), canvas!.width, canvas!.height, tileSize());
  };
  const linesOf = (celId: string | null, name = inbetweenStore.get().lineName) => (celId ? celColorLayers(ref.current.layersRef.current, celId, name) : null);
  /** The line art of the two keys; the second one's by the name it has in the first */
  const keys = () => {
    const at = spacingChart.get().open;
    if (!at) return null;
    const entries = celEntriesOf(ref.current.layersRef.current, at.folderId);
    const a = linesOf(celLayerOf(entries.find((e) => e.id === at.firstId)));
    const b = linesOf(celLayerOf(entries.find((e) => e.id === at.secondId)), a?.line.name);
    return a && b ? { ...at, entries, a: a.line, b: b.line, first: a, second: b, names: [...new Set(a.drawings.map((l) => l.name))] } : null;
  };
  const versionOf = (l: LayerModel) => `${l.id}@${ref.current.layerManagerRef.current?.getLayerItem(l.id)?.version ?? 0}`;
  const kinds = useRef(new Map<string, DrawingKind>());
  /** No layer picked: outline, hair, coloured lines… on layers of their own are read as one drawing */
  const sourceOf = async (found: CelColorLayers): Promise<TweenSource> => {
    const { width, height } = ref.current.canvas!;
    let lines = [found.line];
    if (!inbetweenStore.get().lineName && found.drawings.length > 1) {
      for (const l of found.drawings) if (!kinds.current.has(versionOf(l))) kinds.current.set(versionOf(l), drawingKind(await readPixels(l), width, height));
      const joined = joinedLineArt(ref.current.layersRef.current, found, (l) => kinds.current.get(versionOf(l)) ?? 'empty').lines;
      if (joined.length) lines = joined;
    }
    const pictures: Uint8Array[] = [];
    for (const l of lines) pictures.push(await readPixels(l));
    return { pixels: joinPixels(pictures, width, height, false), strokes: lines.every((l) => l.layerType === 'vector') ? lines.flatMap(strokesOf) : [] };
  };
  const between = (): CelEntry[] => {
    const at = spacingChart.get().open;
    if (!at) return [];
    const entries = celEntriesOf(ref.current.layersRef.current, at.folderId);
    return entries.slice(entries.findIndex((e) => e.id === at.firstId) + 1, Math.max(0, entries.findIndex((e) => e.id === at.secondId)));
  };
  const strokesOf = (layer: LayerModel) => (layer.layerType === 'vector' ? ref.current.vectorEngineRef.current?.getStrokes(layer.id) ?? [] : []);
  const printOf = async (layer: LayerModel) => printOfStrokes(strokesOf(layer)) || printOfPixels(await readPixels(layer));

  /** Empty, as it was made here, or something of somebody's own */
  const stateOf = async (celId: string): Promise<'empty' | 'made' | 'hand'> => {
    const cel = layerOf(celId), line = linesOf(celId, keys()?.a.name)?.line;
    if (!cel || !line || cel.meta?.cel?.ref !== undefined) return 'hand';
    const print = await printOf(line);
    return !print ? 'empty' : print === cel.meta?.cel?.drawn ? 'made' : 'hand';
  };
  /** A cel made here can be given up or drawn again, unless there is more on it than its lines */
  const mayRedraw = async (celId: string) => {
    if (await stateOf(celId) !== 'made') return false;
    const found = linesOf(celId, keys()?.a.name);
    if (!found || !ref.current.canManageLayer(found.cel) || found.cel.meta?.cel?.note) return false;
    const others = [...found.drawings.filter((l) => l !== found.line), ...(found.paint ? [found.paint] : [])];
    return others.every((l) => !ref.current.layerManagerRef.current?.occupiedTiles(l.id)?.length);
  };

  const fail = (error: unknown) => {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    console.warn('[inbetween]', error);
    inbetweenStore.set({ finding: false });
    ref.current.warn(ref.current.t.celScope.failed, 3500);
  };

  // The keys are read again when one of them (or the choice of line art) changes
  const readKey = useRef('');
  useEffect(() => {
    if (!on || !open) return;
    let live = true, reading = false;
    readKey.current = '';
    const tick = async () => {
      const { canvas } = ref.current;
      const now = keys();
      if (reading || !canvas || canvasBusyLock.isLocked()) return;
      if (!now) return inbetweenStore.close();
      const version = versionOf;
      const all = (f: CelColorLayers) => (lineName ? version(f.line) : f.drawings.map((l) => version(l) + (l.isVisible ? '' : '-')).join('+'));
      const key = [all(now.first), all(now.second), ...between().map((e) => { const l = linesOf(e.id, now.a.name)?.line; return l ? version(l) : e.id; })].join();
      if (key === readKey.current) return;
      const sameKeys = key.split(',').slice(0, 2).join() === readKey.current.split(',').slice(0, 2).join();
      reading = true;
      readKey.current = key;
      try {
        const hand: Array<{ id: string; label: string }> = [];
        for (const e of between()) if (!e.blank && await stateOf(e.id) === 'hand') hand.push({ id: e.id, label: e.label });
        if (!live) return;
        inbetweenStore.set({ hand, lineNames: now.names });
        if (sameKeys) return;
        inbetweenStore.set({ loaded: null, result: null, look: null, finding: true });
        worker.current ??= new TweenWorker();
        const got = await worker.current.ask({
          do: 'load', width: canvas.width, height: canvas.height, gap: AREA_GAP,
          a: await sourceOf(now.first), b: await sourceOf(now.second),
        });
        if (live) inbetweenStore.set({ loaded: got, finding: !got.problem });
      } catch (error) { if (live) fail(error); } finally { reading = false; }
    };
    void tick();
    const timer = setInterval(() => void tick(), 400);
    return () => { live = false; clearInterval(timer); worker.current?.stop(); worker.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, open?.folderId, open?.firstId, open?.secondId, lineName]);

  useEffect(() => {
    if (!on || !loaded || loaded.problem) return;
    let live = true;
    inbetweenStore.set({ finding: true });
    worker.current?.ask({ do: 'find', pins: spacingChart.get().open?.draft.pins ?? [] })
      .then((found) => { if (live) { looks.current.clear(); inbetweenStore.set({ result: found, finding: false, gap: null }); } }, (error) => { if (live) fail(error); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, loaded, pinKey]);

  useEffect(() => { looks.current.clear(); }, [shapeKey]);
  useEffect(() => {
    if (!on || !loaded || !result || !draft) return;
    inbetweenStore.set({ gap: null });
    const n = draft.stops.length;
    if (index > n + 1) return inbetweenStore.set({ index: n + 1 });
    if (index === 0 || index === n + 1) return inbetweenStore.set({ look: index ? loaded.b : loaded.a });
    const known = looks.current.get(index);
    if (known) return inbetweenStore.set({ look: known });
    let live = true;
    const timer = setTimeout(() => {
      worker.current?.ask({ do: 'look', guides: activeGuides, t: draft.stops[index - 1], shift: shifts(draft)[index - 1] })
        .then((look) => { if (live) { looks.current.set(index, look); inbetweenStore.set({ look }); } }, (error) => { if (live) fail(error); });
    }, playing ? 0 : 30);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, loaded, result, index, shapeKey]);
  useEffect(() => {
    if (!playing || !result) return;
    const timer = setInterval(() => {
      const n = spacingChart.get().open?.draft.stops.length ?? 0, now = inbetweenStore.get();
      const next = (now.index + 1) % (n + 2);
      // A drawing not worked out yet stays until it is there
      if (now.index === 0 || now.index === n + 1 || looks.current.has(now.index)) inbetweenStore.set({ index: next });
    }, 125);
    return () => clearInterval(timer);
  }, [playing, result]);
  useEffect(() => { if (on && !open) inbetweenStore.close(); }, [on, open]);
  useEffect(() => () => { inbetweenStore.close(); worker.current?.stop(); }, []);

  const setPins: InbetweenOps['setPins'] = (pins) => spacingChart.edit({ pins: pins.length ? pins : undefined });

  const pickAt: InbetweenOps['pickAt'] = (sx, sy) => {
    const { canvas, screenToCanvas, warn, t } = ref.current;
    const at = screenToCanvas(sx, sy), { start, loaded: ready } = inbetweenStore.get();
    if (!canvas || !at || !ready || at.x < 0 || at.y < 0 || at.x >= canvas.width || at.y >= canvas.height) return;
    const state = inbetweenStore.get();
    if (state.addingGuide) {
      if (!start) return inbetweenStore.set({ start: at, playing: false });
      return inbetweenStore.editGuides([...state.guides, {
        id: crypto.randomUUID(), startX: start.x, startY: start.y, endX: at.x, endY: at.y,
        ctrlX: (start.x+at.x)/2, ctrlY: (start.y+at.y)/2,
      }]);
    }
    const pins = spacingChart.get().open?.draft.pins ?? [];
    if (pins.length >= MAX_TWEEN_PINS) return warn(t.inbetween.pinsFull, 3000);
    if (!start) return inbetweenStore.set({ start: at, playing: false });
    inbetweenStore.set({ start: null });
    setPins([...pins, [start.x, start.y, at.x, at.y].map((v) => Math.round(v * 10) / 10) as TweenPin]);
  };

  const nextGap = () => {
    const { result: now, gap, look } = inbetweenStore.get();
    const gaps = look?.gaps ?? now?.gaps;
    if (!gaps?.length) return;
    const next = gap === null ? 0 : (gap + 1) % gaps.length, g = gaps[next];
    inbetweenStore.set({ gap: next });
    ref.current.reveal(g.x + g.w / 2, g.y + g.h / 2);
  };

  /** Puts the lines of one in-between on its layer: strokes on a vector layer, else pixels */
  const write = async (layer: LayerModel, t: number, shift: [number, number]) => {
    const { canvas, layerManagerRef, vectorEngineRef, scopedUndoRef, userRef, snapshotLayerTiles, tileSize, commitTilePatch, commitOp, updateUndoRedoState, t: text } = ref.current;
    const lm = layerManagerRef.current, desc = text.inbetween.title;
    if (!canvas || !lm || !worker.current) throw new Error('canvas is gone');
    const undo = { opId: `op_inbetween_${crypto.randomUUID()}`, userId: userRef.current?.id || 'guest', layerId: layer.id, opType: 'STROKE' as const, timestamp: Date.now(), desc };
    if (layer.layerType === 'vector') {
      const engine = vectorEngineRef.current!;
      const added = (await worker.current.ask({ do: 'strokes', t, shift, guides: activeGuides })).map((s) => ({ ...s, id: newVectorStrokeId(), layerId: layer.id, createdAt: Date.now() }));
      const edit = engine.replaceStrokes(engine.targetForLayer(lm, layer.id), layer.id, engine.getStrokes(layer.id).map((s) => s.id), added);
      commitOp(layer.id, 'VECTOR_EDIT', { tiles: edit.dirtyTiles, vectorRemovedIds: edit.removed.map((s) => s.id), vectorAdded: edit.added, actionDesc: desc });
      const afterTiles = await tilesAsync(lm, layer.id, edit.beforeTiles);
      scopedUndoRef.current.push({ ...undo, beforeTiles: edit.beforeTiles, afterTiles, vectorRemovedStrokes: edit.removed, vectorAddedStrokes: edit.added });
      updateUndoRedoState();
      return;
    }
    const pixels = await worker.current.ask({ do: 'draw', t, shift, guides: activeGuides });
    const before = await snapshotLayerTiles(layer);
    const after = await changedTiles(pixels, canvas.width, canvas.height, tileSize(), before);
    if (!after.length) return;
    const touched = new Set(after.map(({ col, row }) => `${col},${row}`));
    lm.applyTiles(layer.id, after);
    scopedUndoRef.current.push({ ...undo, beforeTiles: tilesToRestore(before.filter(({ col, row }) => touched.has(`${col},${row}`)), after), afterTiles: after });
    commitTilePatch(layer.id, after, false, desc);
    updateUndoRedoState();
  };

  const make: InbetweenOps['make'] = async () => {
    const { t, warn, celScope, spacing, waitForLayerItem, canEditPixels, onUpdateLayerProps, show } = ref.current;
    const at = spacingChart.get().open, { result: found, redoHand, finding } = inbetweenStore.get(), lineOf = keys()?.a.name;
    if (!at || !found || finding || Math.min(...found.found) < MIN_FOUND || canvasBusyLock.isLocked() || ref.current.isPlaying()) return;
    inbetweenStore.set({ playing: false, start: null });
    const { stops } = at.draft, move = shifts(at.draft);
    const target = (label: string): CelTarget => ({ layerId: at.firstId, entryId: at.firstId, celId: label, label, frame: 0, t: 0 });
    let cels: string[] = [], drawn = 0, kept = 0;
    const made: string[] = [];
    const ran = await celScope.run(
      { folderId: at.folderId, targets: [target(t.spacingChart.title), ...stops.map((_, i) => target(`${t.spacingChart.drawing} ${i + 1}`))], skipped: [], repeats: [], alsoShown: [] },
      async (_, step) => {
        if (step === 0) {
          const placed = await spacing.place(at.folderId, at.firstId, at.secondId, at.draft, { mayRedraw });
          // The reason has been shown; nothing was changed
          if (!placed) return 'same';
          cels = placed;
          return 'done';
        }
        const id = cels[step - 1];
        if (!id) return 'same';
        const line = linesOf(id, lineOf)?.line;
        if (!line) return 'noMatch';
        await waitForLayerItem(line.id);
        if (!redoHand && await stateOf(id) === 'hand') { kept++; return 'same'; }
        if (line.isLocked) return 'locked';
        if (!canEditPixels(line)) return 'notYours';
        await write(line, stops[step - 1], move[step - 1]);
        const cel = layerOf(id), print = await printOf(layerOf(line.id) ?? line);
        if (cel && ref.current.canManageLayer(cel) && cel.meta?.cel?.drawn !== print) await onUpdateLayerProps?.(id, { meta: { ...cel.meta, cel: { ...cel.meta?.cel, drawn: print } } });
        made.push(id);
        drawn++;
        return 'done';
      }, { quiet: true },
    );
    if (!ran.ok || !cels.length) return;
    warn((kept ? t.inbetween.doneKept : t.inbetween.done).replace('{n}', String(drawn)).replace('{kept}', String(kept)), 4000);
    inbetweenStore.close();
    const entries = celEntriesOf(ref.current.layersRef.current, at.folderId), i = entries.findIndex((e) => e.id === made[0]);
    const line = linesOf(made[0] ?? null, lineOf)?.line;
    if (line && i >= 0) show(entryFrames(entries)[i], line.id);
  };

  return {
    open: () => { celColorStore.close(); inbetweenStore.open(); },
    isOpen: () => inbetweenStore.get().on,
    pickAt, setPins, nextGap, make: () => make().catch(fail),
  };
}
