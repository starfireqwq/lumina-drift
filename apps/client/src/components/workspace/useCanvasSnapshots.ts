import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { LayerLayout, LayerModel, LayerPropsSnapshot, RemovedLayer, ScopedUndoOp, TileData, VectorStroke } from '@atelier/shared';
import type { LayerManager } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import {
  canvasSnapshotStore, remapLayerIds, samePixels, tileHash, tilesToRestore, type CanvasSnapshotEntry, type SnapshotLayer,
} from '../../engine/canvasSnapshots';
import {
  fitTiles, layoutOf, mergeLayout, planSnapshotRestore, sameData, sameLayout, type SnapshotRestorePlan, type SnapshotSkipReason,
} from '../../engine/snapshotRestore';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { flushSurfacePaint } from '../../engine/reference3d/surfacePaintBus';
import { EVENT_OPEN_CANVAS_SNAPSHOTS } from './useM4ToolsBridge';

interface ContentDiff {
  before: TileData[];
  after: TileData[];
  strokes?: { before: VectorStroke[]; after: VectorStroke[] };
  scene?: { before: unknown; after: unknown };
  /** The layer's version this was worked out from */
  version: number | undefined;
}

/** A restore that was worked out and waits for the painter's yes */
export interface PreparedRestore {
  entry: CanvasSnapshotEntry;
  plan: SnapshotRestorePlan;
  diffs: ReadonlyMap<string, ContentDiff>;
  /** The canvas had another size then */
  resized: boolean;
}

export const restoreChangesNothing = ({ plan }: PreparedRestore) => !plan.rows.length && !plan.layoutChanged;

export interface LayoutDeps {
  layersRef: RefObject<LayerModel[]>;
  canManageLayer: (layer: LayerModel) => boolean;
  onUpdateLayerProps?: (layerId: string, patch: Partial<LayerModel>) => void | Promise<void>;
  onReorderLayer?: (layerId: string, newSortOrder: number, ascendingIds?: string[]) => void | Promise<void>;
  waitForLayerState: (ready: () => boolean) => Promise<boolean>;
}

/** Puts the layers into this order and these folders; what is no longer there is passed over */
export async function applyLayerLayout(deps: LayoutDeps, wanted: LayerLayout): Promise<void> {
  const now = () => layoutOf(deps.layersRef.current ?? []);
  const target = mergeLayout(wanted, now());
  if (sameLayout(target, now())) return;
  const live = (id: string) => deps.layersRef.current?.find((l) => l.id === id);
  const moving = target.filter(({ id, parentId }) => {
    const layer = live(id);
    return layer && (layer.parentId ?? null) !== parentId && deps.canManageLayer(layer);
  });
  // A folder can go into one that is inside it now: that one comes out first
  for (const { id, parentId } of moving) {
    let inside = parentId;
    for (let depth = 0; inside && depth < 64; depth++) {
      const up: string | null = live(inside)?.parentId ?? null;
      if (up === id) await deps.onUpdateLayerProps?.(inside, { parentId: null });
      inside = up;
    }
    await deps.onUpdateLayerProps?.(id, { parentId });
  }
  await deps.waitForLayerState(() => moving.every(({ id, parentId }) => (live(id)?.parentId ?? null) === parentId));
  const ids = target.map((l) => l.id);
  if (ids.length) await deps.onReorderLayer?.(ids[0], 0, ids);
  await deps.waitForLayerState(() => sameLayout(mergeLayout(target, now()), now()));
}

export interface CanvasSnapshotDeps extends LayoutDeps {
  canvasId: string;
  canvasWidth: number;
  canvasHeight: number;
  layerManagerRef: RefObject<LayerManager | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userId: () => string;
  snapshotLayerContent: (layer: LayerModel) => Promise<{ tiles: TileData[]; strokes?: VectorStroke[] }>;
  blockedReason: (layer: LayerModel) => SnapshotSkipReason | null;
  flushEdits: () => Promise<void>;
  queueHistoryAction: <T>(action: () => Promise<T>) => Promise<T | undefined>;
  undoGroup: (groupId: string) => Promise<void>;
  recreateLayer: (
    model: LayerModel, tiles: TileData[], mask?: { model: LayerModel; tiles: TileData[] }, aboveId?: string, strokes?: VectorStroke[],
  ) => Promise<LayerModel | null>;
  deleteLayerInHistory: (layerId: string, merge?: RemovedLayer) => Promise<boolean>;
  applyLayerProps: (layerId: string, props: LayerPropsSnapshot) => Promise<boolean>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  applyVectorPayload: (layerId: string, payload: Record<string, unknown>) => void;
  commitOp: (layerId: string, opType: string, payload: Record<string, unknown>) => void;
  updateUndoRedoState: () => void;
  onCanvasDirty?: (canvasId: string) => void;
}

const PREVIEW_SIDE = 1280;
const hasPixels = (l: LayerModel) => l.layerType !== 'group' && l.layerType !== 'adjustment';
const keyOf = (t: { col: number; row: number }) => `${t.col},${t.row}`;

export function useCanvasSnapshots(deps: CanvasSnapshotDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [open, setOpen] = useState(false);
  const [currentPreview, setCurrentPreview] = useState<string | null>(null);

  /** The canvas as it shows now, drawn by the canvas itself */
  const renderPreview = useCallback(async (): Promise<string> => {
    // Null when something was painted meanwhile
    for (let i = 0; i < 4; i++) {
      const url = await depsRef.current.layerManagerRef.current?.getCanvasThumbnailAsync(PREVIEW_SIDE, { mimeType: 'image/webp', quality: 0.9 });
      if (url) return url;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return '';
  }, []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onOpen);
    return () => window.removeEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    let here = true;
    void renderPreview().then((url) => { if (here) setCurrentPreview(url || null); });
    return () => { here = false; };
  }, [open, deps.canvasId, renderPreview]);

  const sceneOf = (layer: LayerModel) =>
    layer.layerType === 'scene3d' ? scene3dStore.layerScenesForCanvas(depsRef.current.canvasId)[layer.id] : undefined;

  const capture = useCallback(async (name: string): Promise<void> => {
    await depsRef.current.flushEdits();
    await depsRef.current.queueHistoryAction(async () => {
      const d = depsRef.current;
      await flushSurfacePaint().catch(() => undefined);
      const layers = [];
      for (const model of [...(d.layersRef.current ?? [])].sort((a, b) => a.sortOrder - b.sortOrder)) {
        const { tiles, strokes } = hasPixels(model) ? await d.snapshotLayerContent(model) : { tiles: [], strokes: undefined };
        const scene = sceneOf(model);
        layers.push({ model, tiles, ...(strokes?.length ? { strokes } : {}), ...(scene ? { scene: structuredClone(scene) } : {}) });
      }
      const previewDataUrl = await renderPreview();
      setCurrentPreview(previewDataUrl || null);
      await canvasSnapshotStore.capture({ canvasId: d.canvasId, name, width: d.canvasWidth, height: d.canvasHeight, previewDataUrl, layers });
      d.onCanvasDirty?.(d.canvasId);
    });
  }, [renderPreview]);

  /** What differs between a layer now and then, null when nothing does */
  const compareContent = async (entry: CanvasSnapshotEntry, then: SnapshotLayer, now: LayerModel): Promise<ContentDiff | null> => {
    const d = depsRef.current;
    const version = d.layerManagerRef.current?.getLayerVersions()[now.id];
    const { tiles, strokes = [] } = await d.snapshotLayerContent(now);
    const live = new Map(tiles.map((t) => [keyOf(t), t]));
    const resized = entry.width !== d.canvasWidth || entry.height !== d.canvasHeight;
    const same = new Set<string>();
    if (!resized) for (const ref of then.tiles) {
      const t = live.get(keyOf(ref));
      if (t && tileHash(t) === ref.hash) same.add(keyOf(ref));
    }
    const kept = fitTiles(await canvasSnapshotStore.readTiles(entry.canvasId, then, (ref) => !same.has(keyOf(ref))), d.canvasWidth, d.canvasHeight)
      .filter((tile) => {
        // The same paint can be stored in more than one way
        const t = live.get(keyOf(tile));
        if (!t || !samePixels(t, tile)) return true;
        same.add(keyOf(tile));
        return false;
      });
    const changed = tiles.filter((t) => !same.has(keyOf(t)));
    const strokesThen = then.strokes ?? [];
    const redraw = now.layerType === 'vector' && JSON.stringify(strokesThen) !== JSON.stringify(strokes) && !sameData(strokesThen, strokes);
    const sceneNow = sceneOf(now);
    const rebuild = then.scene !== undefined && !sameData(then.scene, sceneNow);
    if (!kept.length && !changed.length && !redraw && !rebuild) return null;
    return {
      version, before: tilesToRestore(changed, kept), after: tilesToRestore(kept, changed),
      ...(redraw ? { strokes: { before: strokes, after: strokesThen } } : {}),
      ...(rebuild ? { scene: { before: sceneNow ? structuredClone(sceneNow) : null, after: then.scene } } : {}),
    };
  };

  /** Works out what restoring would change, without touching the canvas */
  const prepare = useCallback(async (entry: CanvasSnapshotEntry): Promise<PreparedRestore> => {
    await depsRef.current.flushEdits();
    const prepared = await depsRef.current.queueHistoryAction(async () => {
      const d = depsRef.current;
      await flushSurfacePaint().catch(() => undefined);
      const live = [...(d.layersRef.current ?? [])];
      const diffs = new Map<string, ContentDiff>();
      for (const then of entry.layers) {
        const now = live.find((l) => l.id === then.model.id);
        if (!now || !hasPixels(now)) continue;
        const diff = await compareContent(entry, then, now);
        if (diff) diffs.set(now.id, diff);
      }
      const plan = planSnapshotRestore({ then: entry.layers, live, changedContent: new Set(diffs.keys()), blocked: d.blockedReason });
      return { entry, plan, diffs, resized: entry.width !== d.canvasWidth || entry.height !== d.canvasHeight };
    });
    if (!prepared) throw new Error('canvas-changed');
    return prepared;
  }, []);

  /** Carries it out as one undo step; when something goes wrong the canvas is put back as it was */
  const restore = useCallback(async ({ entry, plan, diffs }: PreparedRestore): Promise<void> => {
    await depsRef.current.queueHistoryAction(async () => {
      const d = depsRef.current;
      const history = d.scopedUndoRef.current!;
      const groupId = `op_snapshot_${crypto.randomUUID()}`;
      const userId = d.userId();
      const push = (op: Partial<ScopedUndoOp> & Pick<ScopedUndoOp, 'layerId' | 'opType'>) => history.push({
        opId: `op_snapshot_${crypto.randomUUID()}`, userId, beforeTiles: [], afterTiles: [], timestamp: Date.now(),
        desc: entry.name, labelKey: 'snapshot', ...op,
      });
      const live = (id: string) => d.layersRef.current?.find((l) => l.id === id);
      const idMap = new Map<string, string>();
      const idNow = (id: string) => idMap.get(id) ?? id;
      const readFitted = async (layer: SnapshotLayer) =>
        fitTiles(await canvasSnapshotStore.readTiles(entry.canvasId, layer), d.canvasWidth, d.canvasHeight);
      let complete = false;
      history.beginGroup(groupId);
      try {
        const masks = plan.create.filter((l) => l.model.layerType === 'mask');
        for (const layer of plan.create) {
          if (layer.model.layerType === 'mask') continue;
          const tiles = await readFitted(layer);
          const mask = masks.find((m) => m.model.parentId === layer.model.id);
          const maskTiles = mask ? await readFitted(mask) : [];
          // Folders and order follow below, once every layer is there. A locked layer could not be undone
          const created = await d.recreateLayer({ ...remapLayerIds(layer.model, idMap), parentId: null, isLocked: false }, tiles,
            mask && { model: mask.model, tiles: maskTiles }, undefined, layer.strokes);
          if (!created) throw new Error('layer-not-created');
          idMap.set(layer.model.id, created.id);
          push({
            layerId: created.id, opType: 'LAYER_CREATE', afterTiles: tiles, layerCreated: { model: live(created.id) ?? created },
            ...(layer.strokes?.length ? { vectorAddedStrokes: layer.strokes.map((s) => ({ ...s, layerId: created.id })) } : {}),
          });
          if (mask) {
            await d.waitForLayerState(() => Boolean(d.layersRef.current?.some((l) => l.layerType === 'mask' && l.parentId === created.id)));
            const madeMask = d.layersRef.current?.find((l) => l.layerType === 'mask' && l.parentId === created.id);
            if (!madeMask) throw new Error('mask-not-created');
            idMap.set(mask.model.id, madeMask.id);
            push({ layerId: madeMask.id, opType: 'LAYER_CREATE', afterTiles: maskTiles, layerCreated: { model: madeMask } });
          }
          if (layer.scene !== undefined) {
            await scene3dStore.swapLayerScene(d.canvasId, created.id, layer.scene, d.canvasWidth, d.canvasHeight);
            push({ layerId: created.id, opType: 'SCENE3D', sceneBefore: null, sceneAfter: layer.scene });
          }
        }
        for (const mask of masks) {
          if (idMap.has(mask.model.id)) continue;
          const tiles = await readFitted(mask);
          const created = await d.recreateLayer(remapLayerIds(mask.model, idMap), tiles);
          if (!created) throw new Error('mask-not-created');
          idMap.set(mask.model.id, created.id);
          push({ layerId: created.id, opType: 'LAYER_CREATE', afterTiles: tiles, layerCreated: { model: created } });
        }
        // A repeated animation cel may show one that came back after it did
        for (const { model } of plan.create) {
          const ref = model.meta?.cel?.ref, layer = live(idNow(model.id));
          if (ref && layer && layer.meta?.cel && layer.meta.cel.ref !== idNow(ref)) {
            await d.applyLayerProps(layer.id, { meta: { ...layer.meta, cel: { ...layer.meta.cel, ref: idNow(ref) } } });
          }
        }

        if (plan.layoutChanged || plan.create.length || plan.remove.length) {
          const layoutBefore = layoutOf(d.layersRef.current ?? []);
          const layoutAfter = plan.layout.map((l) => ({ id: idNow(l.id), parentId: l.parentId && idNow(l.parentId) }));
          push({ layerId: layoutAfter[0]?.id ?? '', opType: 'LAYER_ORDER', layoutBefore, layoutAfter });
          await applyLayerLayout(d, layoutAfter);
        }
        for (const { id } of plan.remove) {
          if (!live(id)) continue;
          if (!await d.deleteLayerInHistory(id)) throw new Error('layer-not-deleted');
          await d.waitForLayerState(() => !live(id));
        }

        for (const { layerId, before, after } of plan.props) {
          if (!live(layerId)) continue;
          const target = after.meta === undefined ? after
            : { ...after, meta: remapLayerIds({ ...live(layerId)!, meta: after.meta }, idMap).meta };
          push({ layerId, opType: 'LAYER_PROPS', propsBefore: before, propsAfter: target });
          if (!await d.applyLayerProps(layerId, target)) throw new Error('props-not-saved');
        }
        for (const layerId of plan.content) {
          const model = live(layerId), then = entry.layers.find((l) => l.model.id === layerId);
          if (!model || !then) continue;
          // Another painter may have gone on since the list was made
          const known = diffs.get(layerId);
          const diff = known && known.version === d.layerManagerRef.current?.getLayerVersions()[layerId]
            ? known : await compareContent(entry, then, model);
          if (!diff) continue;
          if (diff.scene) {
            push({ layerId, opType: 'SCENE3D', sceneBefore: diff.scene.before, sceneAfter: diff.scene.after });
            await scene3dStore.swapLayerScene(d.canvasId, layerId, diff.scene.after, d.canvasWidth, d.canvasHeight);
          }
          if (diff.after.length) d.layerManagerRef.current?.applyTiles(layerId, diff.after);
          if (diff.strokes) {
            const payload = {
              tiles: diff.after, actionDesc: entry.name,
              vectorRemovedIds: diff.strokes.before.map((s) => s.id), vectorAdded: diff.strokes.after,
            };
            push({
              layerId, opType: 'VECTOR_EDIT', beforeTiles: diff.before, afterTiles: diff.after,
              vectorRemovedStrokes: diff.strokes.before, vectorAddedStrokes: diff.strokes.after,
            });
            d.applyVectorPayload(layerId, payload);
            d.commitOp(layerId, 'VECTOR_EDIT', payload);
          } else if (diff.after.length) {
            push({ layerId, opType: 'STROKE', beforeTiles: diff.before, afterTiles: diff.after });
            d.commitTilePatch(layerId, diff.after, false, entry.name);
          }
        }
        complete = true;
      } finally {
        history.endGroup();
        if (!complete && history.countGroupOps(groupId)) {
          await d.undoGroup(groupId);
          history.discardRedoGroup(groupId);
        }
        d.updateUndoRedoState();
      }
    });
    setCurrentPreview(await renderPreview() || null);
  }, [renderPreview]);

  return { open, setOpen, currentPreview, capture, prepare, restore };
}
