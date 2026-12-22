import { useEffect, useMemo, useRef, type ComponentProps, type RefObject } from 'react';
import {
  filterTopLevelSelectedLayers, getTileBounds, type CanvasModel, type LayerAdjustment, type LayerMeta,
  type LayerModel, type LayerPropsSnapshot, type TileCoord, type TileData, type UserPayload,
} from '@atelier/shared';
import {
  autoActionRecorder, AutoActionStepError, BUILTIN_AUTO_ACTIONS, playAutoAction,
  type AutoAction, type AutoActionErrorCode, type AutoActionParams, type AutoActionPlayResult,
} from '../../engine/ActionRecorder';
import { compressTiles } from '../../engine/commitWorkers';
import { compositeLayers } from '../../engine/layerComposite';
import { readyFilterMaskItems } from '../../engine/filterMaskBake';
import { LayerHierarchy } from '../../engine/layerHierarchy';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { SelectionEngine } from '../../engine/SelectionEngine';
import type { StrokePipeline } from '../../engine/StrokePipeline';
import type { TileEngine } from '../../engine/TileEngine';
import type { Translations } from '../../locales';
import type { LayerClipboard } from '../../services/clipboardStore';
import { OfflineSessionStore } from '../../services/offlineStore';
import { getAnchorDef, type AnchorKey } from '../../utils/canvasResize';
import type { FilterJob } from '../../utils/filterRegistry';
import type { CanvasProjectAccess, CanvasWorkspace } from '../CanvasWorkspace';
import { createAutoActionHost, type AutoActionHostDeps } from './autoActionHost';
import { tilesAsync, whenToolCommitsDone } from './tools/asyncTiles';
import type { useBrushTool } from './tools/useBrushTool';
import type { useSelectionTools } from './tools/useSelectionTools';
import type { CanvasCommandPaletteBridge } from './useCommandPaletteBridge';

interface WorkspaceAutoActionsDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'folderAccess' | 'onCreateLayer' | 'onSelectLayer'
> {
  canvas: CanvasModel | null;
  t: Translations;
  activeLayerRef: RefObject<LayerModel | null>;
  layersRef: RefObject<LayerModel[]>;
  displayLayersRef: RefObject<LayerModel[]>;
  waitForLayerState: (ready: () => boolean, signal?: AbortSignal) => Promise<boolean>;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  userRef: RefObject<UserPayload | null>;
  user: UserPayload | null;
  paletteCanUpdateLayer: (layer: LayerModel, patch: Partial<LayerModel>) => boolean;
  paletteCanDeleteLayer: (layer: LayerModel) => boolean;
  paletteP2PActor: { userId: string; isHost: boolean } | null;
  applyLayerProps: AutoActionHostDeps['updateLayerProps'];
  scopedUndoRef: RefObject<ScopedUndoManager>;
  autoActionContextRef: RefObject<{
    canvasId: string;
    lm: LayerManager;
    undo: ScopedUndoManager;
    userId: string;
    signal?: AbortSignal;
  } | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileEngineRef: RefObject<TileEngine | null>;
  canManageLayer: AutoActionHostDeps['canManageLayer'];
  canEditPixels: AutoActionHostDeps['canEditPixels'];
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, desc: string) => void;
  recordLayerCreation: (layer: LayerModel, tiles?: TileData[], opts?: { desc?: string }) => void;
  deleteLayerWithUndo: (layerId: string) => Promise<boolean>;
  snapshotLayerContent: (layer: LayerModel) => Promise<{ tiles: TileData[]; mask?: { model: LayerModel; tiles: TileData[] } }>;
  projectAccessLocalRef: RefObject<CanvasProjectAccess | null>;
  closeAdjustmentDialog: () => void;
  queueHistoryAction: (action: () => Promise<void>) => Promise<void>;
  undoNow: AutoActionHostDeps['undoNow'];
  isCanvasPresented: boolean;
  isGuest: boolean;
  isCanvasViewer: boolean;
  isOffline: boolean;
  isAdmin: boolean;
  isP2PRoomActive: boolean;
  readonly handleResizeCanvas: (width: number, height: number, offsetX: number, offsetY: number) => Promise<void>;
  snapshotCopiedLayers: (ids: string[]) => Promise<LayerClipboard | null>;
  pasteCopiedLayers: (clip: LayerClipboard, duplicateAnchor: LayerModel) => Promise<string | null>;
  rejectAdjustmentPixels: (layer: LayerModel) => boolean;
  isRedrawnLayer: (layer: LayerModel) => boolean;
  getMergeBelow: (layer: LayerModel) => LayerModel | undefined;
  mergeDown: (layerId: string) => Promise<boolean>;
  applyFilterToLayer: (layerId: string, filter: FilterJob, isCurrent: () => boolean) => Promise<'ok' | 'unchanged' | AutoActionErrorCode>;
  createAdjustmentLayerWith: (adjustment: LayerAdjustment, anchor: LayerModel) => Promise<LayerModel | null>;
  selectionEngineRef: RefObject<SelectionEngine | null>;
  growSelection: (px: number) => void;
  selection: Pick<ReturnType<typeof useSelectionTools>, 'invertSelection'>;
  handleClearSelection: () => void;
  autoActionBusyRef: RefObject<boolean>;
  autoActionPointersRef: RefObject<Set<number>>;
  transformLayerIdRef: RefObject<string | null>;
  textEdit: object | null;
  undoQueueRef: RefObject<Promise<void>>;
  pendingAutoActionEditsRef: RefObject<Set<Promise<unknown>>>;
  adjustmentSavesRef: RefObject<ReadonlyMap<string, { write: Promise<void> }>>;
  strokePipelineRef: RefObject<StrokePipeline | null>;
  brush: Pick<ReturnType<typeof useBrushTool>, 'withHistory'>;
  cancelFilterWork: () => void;
  clearFilterPreview: () => void;
  updateUndoRedoState: () => void;
  requestRenderRef: RefObject<() => void>;
}

export function useWorkspaceAutoActions(deps: WorkspaceAutoActionsDeps) {
  const {
    canvas, t, activeLayerRef, layersRef, displayLayersRef, waitForLayerState, waitForLayerItem,
    userRef, user, folderAccess, paletteCanUpdateLayer, paletteCanDeleteLayer, paletteP2PActor,
    applyLayerProps, scopedUndoRef, autoActionContextRef, layerManagerRef, tileEngineRef,
    canManageLayer, canEditPixels, commitTilePatch, onCreateLayer, recordLayerCreation,
    deleteLayerWithUndo, onSelectLayer, snapshotLayerContent, projectAccessLocalRef,
    closeAdjustmentDialog, queueHistoryAction, undoNow, isCanvasPresented, isGuest, isCanvasViewer,
    isOffline, isAdmin, isP2PRoomActive, snapshotCopiedLayers, pasteCopiedLayers, rejectAdjustmentPixels,
    isRedrawnLayer, getMergeBelow, mergeDown, applyFilterToLayer, createAdjustmentLayerWith,
    selectionEngineRef, growSelection, selection, handleClearSelection, autoActionBusyRef,
    autoActionPointersRef, transformLayerIdRef, textEdit, undoQueueRef, pendingAutoActionEditsRef,
    adjustmentSavesRef, strokePipelineRef, brush, cancelFilterWork, clearFilterPreview,
    updateUndoRedoState, requestRenderRef,
  } = deps;

  const waitForSelectedLayer = (id: string, signal?: AbortSignal) =>
    waitForLayerState(() => activeLayerRef.current?.id === id && layersRef.current.some((layer) => layer.id === id), signal);
  const autoActionUserId = () => userRef.current?.id || user?.id || 'guest';
  const canInsertNextTo = (anchor: LayerModel) => {
    if (!anchor.parentId) return true;
    const parent = layersRef.current.find((layer) => layer.id === anchor.parentId);
    return Boolean(parent && folderAccess.canAdd(parent));
  };

  const updateAutoActionLayerProps = async (layer: LayerModel, before: LayerPropsSnapshot, after: LayerPropsSnapshot) => {
    if (!paletteCanUpdateLayer(layer, after) || !await applyLayerProps(layer.id, after)) return false;
    scopedUndoRef.current.push({
      opId: crypto.randomUUID(), opType: 'LAYER_PROPS', userId: autoActionUserId(), layerId: layer.id,
      beforeTiles: [], afterTiles: [], propsBefore: before, propsAfter: after, timestamp: Date.now(),
    });
    return true;
  };

  const checkAutoActionCancellation = () => {
    if (autoActionContextRef.current?.signal?.aborted) throw new AutoActionStepError('cancelled');
  };

  const flipAutoActionCanvas = async (axis: AutoActionParams['canvas.flip']['axis']) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te || !canvas) return false;
    const { width, height } = canvas;
    const horizontal = axis === 'horizontal';
    const layersToFlip = layersRef.current.filter((layer) => layer.layerType === 'raster' && canEditPixels(layer));
    const flipped: Array<{ layerId: string; beforeTiles: TileData[]; afterTiles: TileData[]; isCurrent: () => boolean }> = [];
    for (const layer of layersToFlip) {
      const item = lm.getLayerItem(layer.id);
      if (!item) return false;
      const version = item.version;
      const isCurrent = () => layerManagerRef.current === lm && lm.getLayerItem(layer.id) === item &&
        item.version === version && canEditPixels(item.model);
      const occupied = lm.occupiedTiles(layer.id);
      const coords = new Map<string, TileCoord>();
      for (const coord of occupied ?? te.getAllTileCoords()) {
        coords.set(`${coord.col}_${coord.row}`, coord);
        if (!occupied) continue;
        const rect = getTileBounds(coord.col, coord.row, te.tileSize, width, height);
        const x = horizontal ? width - rect.x - rect.width : rect.x;
        const y = horizontal ? rect.y : height - rect.y - rect.height;
        const mirrored = te.getDirtyTilesForBounds(x, y, x + rect.width - 1, y + rect.height - 1);
        for (const next of mirrored) coords.set(`${next.col}_${next.row}`, next);
      }
      const batch = [...coords.values()];
      const beforeTiles: TileData[] = [];
      const afterTiles: TileData[] = [];
      for (let index = 0; index < batch.length; index += 32) {
        checkAutoActionCancellation();
        const chunk = batch.slice(index, index + 32);
        const rects = chunk.map(({ col, row }) => {
          const rect = getTileBounds(col, row, te.tileSize, width, height);
          return {
            x: horizontal ? width - rect.x - rect.width : rect.x,
            y: horizontal ? rect.y : height - rect.y - rect.height,
            w: rect.width, h: rect.height,
          };
        });
        const [before, source] = await Promise.all([tilesAsync(lm, layer.id, chunk), lm.readAsync(layer.id, rects)]);
        if (!isCurrent()) return false;
        const after = chunk.map(({ col, row }, i): TileData => {
          const { w, h } = rects[i];
          const pixels = source[i];
          if (pixels.length !== w * h * 4) throw new AutoActionStepError('canvas_flip_failed');
          const data = new Uint8Array(pixels.length);
          for (let y = 0; y < h; y++) {
            const srcY = horizontal ? y : h - y - 1;
            for (let x = 0; x < w; x++) {
              const srcX = horizontal ? w - x - 1 : x;
              const from = (srcY * w + srcX) * 4;
              const to = (y * w + x) * 4;
              data[to] = pixels[from];
              data[to + 1] = pixels[from + 1];
              data[to + 2] = pixels[from + 2];
              data[to + 3] = pixels[from + 3];
            }
          }
          return { col, row, width: w, height: h, compression: 'raw', data };
        });
        beforeTiles.push(...before);
        afterTiles.push(...await compressTiles(after));
      }
      flipped.push({ layerId: layer.id, beforeTiles, afterTiles, isCurrent });
    }
    checkAutoActionCancellation();
    if (!flipped.length || !flipped.every(({ isCurrent }) => isCurrent())) return false;
    const desc = t.autoActions.steps['canvas.flip'];
    for (const { layerId, beforeTiles, afterTiles } of flipped) {
      if (!afterTiles.length) continue;
      lm.applyTiles(layerId, afterTiles);
      scopedUndoRef.current.push({
        opId: crypto.randomUUID(), layerId, opType: 'STROKE', userId: autoActionUserId(),
        beforeTiles, afterTiles, timestamp: Date.now(), desc,
      });
      commitTilePatch(layerId, afterTiles, false, desc);
    }
    return true;
  };

  const canBakeAutoActionLayer = (layer: LayerModel) => {
    const owner = layer.layerType === 'mask' ? layersRef.current.find(({ id }) => id === layer.parentId) : layer;
    return Boolean(owner && !layer.isLocked && !owner.isLocked && canManageLayer(owner) && paletteCanDeleteLayer(layer)
      && (!paletteP2PActor || !owner.ownerId || owner.ownerId === paletteP2PActor.userId));
  };

  const visibleBakeTargets = (source: readonly LayerModel[], hierarchy: LayerHierarchy) => {
    const visible = source.filter((layer) => hierarchy.visible(layer));
    const removable = visible.filter((layer) => layer.layerType !== 'group' ||
      [...hierarchy.descendants(layer.id)].every((child) => hierarchy.visible(child)));
    const affected = new Set(removable.map(({ id }) => id));
    const masks = layersRef.current.filter((layer) => layer.layerType === 'mask' && layer.parentId && affected.has(layer.parentId));
    if (![...removable, ...masks].every(canBakeAutoActionLayer)) return null;
    return filterTopLevelSelectedLayers(layersRef.current, affected);
  };

  const readAutoActionCompositeTiles = async (
    read: (rects: { x: number; y: number; w: number; h: number }[]) => Promise<Uint8Array[]>,
    isCurrent: () => boolean,
  ) => {
    const te = tileEngineRef.current;
    if (!canvas || !te) return null;
    const coords = te.getAllTileCoords();
    const tiles: TileData[] = [];
    for (let index = 0; index < coords.length; index += 32) {
      checkAutoActionCancellation();
      const chunk = coords.slice(index, index + 32);
      const rects = chunk.map(({ col, row }) => {
        const { x, y, width, height } = getTileBounds(col, row, te.tileSize, canvas.width, canvas.height);
        return { x, y, w: width, h: height };
      });
      const pixels = await read(rects);
      if (!isCurrent() || pixels.some((data, i) => data.length !== rects[i].w * rects[i].h * 4)) return null;
      const raw = chunk.flatMap(({ col, row }, i): TileData[] => pixels[i].some(Boolean) ? [{
        col, row, width: rects[i].w, height: rects[i].h, compression: 'raw', data: pixels[i],
      }] : []);
      tiles.push(...await compressTiles(raw));
    }
    checkAutoActionCancellation();
    return isCurrent() ? tiles : null;
  };

  const bakeAutoActionLayers = async (
    lm: LayerManager, anchor: LayerModel, targets: readonly LayerModel[], tiles: TileData[],
    options: { desc: string; name?: string; parentId: string | null; preserveLayer?: boolean; mask?: { model: LayerModel; tiles: TileData[] } },
  ) => {
    const { desc, parentId, preserveLayer, mask } = options;
    const isDeletableNow = ({ id }: LayerModel) => {
      const current = layersRef.current.find((layer) => layer.id === id);
      return Boolean(current && canBakeAutoActionLayer(current));
    };
    checkAutoActionCancellation();
    if (layerManagerRef.current !== lm || !targets.every(isDeletableNow)) return false;
    const meta: LayerMeta = preserveLayer ? { ...anchor.meta } : { paletteColor: anchor.meta?.paletteColor };
    delete meta.text;
    delete meta.adjustment;
    const created = await onCreateLayer?.(options.name ?? desc,
      preserveLayer ? anchor.blendMode : 'normal', 'raster', anchor.id, parentId, { meta, select: false });
    if (!created) return false;
    const props = preserveLayer
      ? { opacity: anchor.opacity, isVisible: anchor.isVisible, clipToBelow: anchor.clipToBelow, alphaLocked: anchor.alphaLocked }
      : { isVisible: anchor.layerType !== 'adjustment' || anchor.isVisible };
    recordLayerCreation(created, tiles, { desc });
    if (!(await waitForLayerItem(created.id)) || layerManagerRef.current !== lm) return false;
    if (!await applyLayerProps(created.id, props)) return false;
    if (mask) {
      const replacementMask = await onCreateLayer?.(mask.model.name, 'normal', 'mask', created.id, created.id,
        { meta: mask.model.meta, select: false });
      if (!replacementMask) return false;
      recordLayerCreation({ ...replacementMask, isVisible: mask.model.isVisible }, mask.tiles, { desc });
      if (!(await waitForLayerItem(replacementMask.id)) || layerManagerRef.current !== lm ||
        !await applyLayerProps(replacementMask.id, { isVisible: mask.model.isVisible })) return false;
      if (mask.tiles.length) {
        lm.applyTiles(replacementMask.id, mask.tiles);
        commitTilePatch(replacementMask.id, mask.tiles, false, desc);
      }
    }
    for (const target of targets) {
      checkAutoActionCancellation();
      if (!isDeletableNow(target) || !await deleteLayerWithUndo(target.id)) return false;
    }
    if (layerManagerRef.current !== lm || !lm.getLayerItem(created.id)) return false;
    if (tiles.length) {
      lm.applyTiles(created.id, tiles);
      commitTilePatch(created.id, tiles, false, desc);
    }
    onSelectLayer?.(created.id);
    return waitForSelectedLayer(created.id);
  };

  const rasterizeAutoActionLayer = async (layer: LayerModel) => {
    if (!canBakeAutoActionLayer(layer)) return false;
    if (layer.layerType === 'raster') return true;
    const lm = layerManagerRef.current;
    if (!lm || !canvas || !onSelectLayer || !canInsertNextTo(layer)) return false;
    const desc = t.autoActions.steps['layer.rasterize'];
    const parentId = layer.parentId ?? null;
    if (layer.layerType === 'text' || layer.layerType === 'vector') {
      const item = lm.getLayerItem(layer.id);
      const version = item?.version;
      const saved = await snapshotLayerContent(layer);
      if (!item || lm.getLayerItem(layer.id) !== item || item.version !== version ||
        (saved.mask && !canBakeAutoActionLayer(saved.mask.model))) return false;
      return bakeAutoActionLayers(lm, layer, [layer], saved.tiles, { desc, name: layer.name, parentId, preserveLayer: true, mask: saved.mask });
    }
    if (layer.layerType !== 'adjustment') return false;
    const access = projectAccessLocalRef.current;
    if (!access?.ready) return false;
    const models = access.readExportLayers();
    const hierarchy = new LayerHierarchy(models);
    const shown = hierarchy.byId.get(layer.id);
    if (!shown) return false;
    const scope = hierarchy.adjustmentScope(shown);
    const siblings = hierarchy.childrenOf(parentId);
    const position = siblings.findIndex(({ id }) => id === layer.id);
    if (position < 0) return false;
    let start = 0;
    if (scope.kind === 'clip') {
      start = siblings.findIndex(({ id }) => id === scope.baseId);
      if (start < 0 || start >= position || siblings[start].blendMode !== 'normal') return false;
    }
    const roots = hierarchy.visible(shown) ? siblings.slice(start, position + 1) : [shown];
    const source = roots.flatMap((root) => [root, ...hierarchy.descendants(root.id)]);
    const targets = visibleBakeTargets(source, hierarchy);
    const mask = layersRef.current.find((candidate) => candidate.layerType === 'mask' && candidate.parentId === layer.id);
    if (!targets || (mask && !canBakeAutoActionLayer(mask))) return false;
    if (!hierarchy.visible(shown)) return bakeAutoActionLayers(lm, layer, [layer], [], { desc, name: layer.name, parentId, preserveLayer: true });
    const revision = lm.getVisibleCompositeVersion();
    const isCurrent = () => layerManagerRef.current === lm && lm.getVisibleCompositeVersion() === revision;
    const ids = new Set(source.map(({ id }) => id));
    const items = await readyFilterMaskItems((await access.readLayers()).flatMap((item) => {
      if (!ids.has(item.layer.id)) return [];
      const model = item.layer;
      return [{ ...item, layer: model.parentId === parentId ? { ...model, parentId: null } : model }];
    }), canvas.width, canvas.height);
    if (!isCurrent()) return false;
    const baked = compositeLayers(items, canvas.width, canvas.height, null);
    const ctx = baked.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    const tiles = await readAutoActionCompositeTiles(async (rects) => rects.map(({ x, y, w, h }) => {
      const straight = ctx.getImageData(x, y, w, h).data;
      const data = new Uint8Array(straight);
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        data[i] = Math.round(data[i] * alpha);
        data[i + 1] = Math.round(data[i + 1] * alpha);
        data[i + 2] = Math.round(data[i + 2] * alpha);
      }
      return data;
    }), isCurrent);
    baked.width = baked.height = 0;
    return Boolean(tiles && await bakeAutoActionLayers(lm, layer, targets, tiles, { desc, name: layer.name, parentId }));
  };

  const flattenAutoActionLayers = async () => {
    const lm = layerManagerRef.current;
    if (!lm || !onSelectLayer) return false;
    const hierarchy = new LayerHierarchy(displayLayersRef.current);
    const source = [...hierarchy.descendants(null)];
    const targets = visibleBakeTargets(source, hierarchy);
    const anchor = [...hierarchy.childrenOf(null)].reverse().find((layer) => hierarchy.visible(layer));
    if (!targets?.length || !anchor || !source.some((layer) => layer.layerType !== 'group' && hierarchy.visible(layer))) return false;
    const revision = lm.getVisibleCompositeVersion();
    const tiles = await readAutoActionCompositeTiles((rects) => lm.readCompositeRegionsAsync(rects),
      () => layerManagerRef.current === lm && lm.getVisibleCompositeVersion() === revision);
    return Boolean(tiles && await bakeAutoActionLayers(lm, anchor, targets, tiles, {
      desc: t.autoActions.steps['layer.flatten_visible'], parentId: null,
    }));
  };

  const autoActionDeps: AutoActionHostDeps = {
    undo: scopedUndoRef.current,
    undoNow: async (groupId) => {
      const context = autoActionContextRef.current;
      if (context && (context.lm !== layerManagerRef.current || context.userId !== autoActionUserId())) return;
      closeAdjustmentDialog();
      await queueHistoryAction(() => undoNow(groupId));
    },
    getUserId: () => autoActionContextRef.current?.userId ?? autoActionUserId(),
    isReadOnly: () => {
      const context = autoActionContextRef.current;
      return !canvas || !isCanvasPresented || isGuest || isCanvasViewer ||
        Boolean(context && (context.lm !== layerManagerRef.current || context.userId !== autoActionUserId()));
    },
    getActiveLayer: () => activeLayerRef.current,
    canManageLayer,
    canEditPixels: (layer) => layer.layerType === 'adjustment' ? canBakeAutoActionLayer(layer) : canEditPixels(layer),
    flipCanvas: flipAutoActionCanvas,
    resizeCanvas: async ({ width, height, anchor, offsetX, offsetY }) => {
      if (!canvas || !(isOffline || isAdmin) || isP2PRoomActive) return false;
      const anchorKey: AnchorKey = anchor === 'tc' ? 't' : anchor === 'cl' ? 'l' : anchor === 'cr' ? 'r' : anchor === 'bc' ? 'b' : (anchor ?? 'c');
      const { ax, ay } = getAnchorDef(anchorKey);
      const x = offsetX ?? Math.round((width - canvas.width) * ax);
      const y = offsetY ?? Math.round((height - canvas.height) * ay);
      if (width === canvas.width && height === canvas.height && !x && !y) return true;
      const context = autoActionContextRef.current;
      await projectAccessLocalRef.current?.flushEdits();
      if (isOffline) await OfflineSessionStore.flushPendingWrites();
      checkAutoActionCancellation();
      await deps.handleResizeCanvas(width, height, x, y);
      if (!context) return true;
      for (let attempt = 0; attempt < 400; attempt++) {
        if (context.userId !== autoActionUserId()) return false;
        const next = layerManagerRef.current;
        const access = projectAccessLocalRef.current;
        if (next && next !== context.lm && access?.ready) {
          if (access.canvasId !== context.canvasId) return false;
          context.lm = next;
          return !autoActionDepsRef.current.isReadOnly();
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    },
    renameLayer: async (layer, name) => layer.name === name ||
      updateAutoActionLayerProps(layer, { name: layer.name }, { name }),
    setLayerPaletteColor: (layer, color) =>
      updateAutoActionLayerProps(layer, { meta: layer.meta ?? null }, { meta: { ...layer.meta, paletteColor: color } }),
    rasterizeLayer: rasterizeAutoActionLayer,
    flattenVisibleLayers: flattenAutoActionLayers,
    exportWithPreset: (params) => new Promise<boolean>((complete) => {
      const event = new CustomEvent('atelier:auto-action-export-preset', {
        cancelable: true, detail: { ...params, complete, signal: autoActionContextRef.current?.signal },
      });
      if (window.dispatchEvent(event)) complete(false);
    }),
    resolveLayerName: (key) => t.autoActions.layerNames[key],
    createLayer: async (anchor, { name, blendMode, opacity, clipToBelow }) => {
      if (!canInsertNextTo(anchor)) return false;
      const count = layersRef.current.filter((layer) => layer.layerType !== 'vector' && layer.layerType !== 'group').length + 1;
      const created = await onCreateLayer?.(name ?? `${t.layers.rasterLayer} ${count}`, blendMode ?? 'normal', 'raster', anchor.id, anchor.parentId);
      if (!created) return false;
      const props = { opacity: opacity ?? created.opacity, clipToBelow: clipToBelow ?? created.clipToBelow };
      recordLayerCreation({ ...created, ...props });
      if ((opacity !== undefined || clipToBelow !== undefined) && !await applyLayerProps(created.id, props)) return false;
      if (!await waitForLayerItem(created.id)) return false;
      onSelectLayer?.(created.id);
      return waitForSelectedLayer(created.id);
    },
    duplicateLayer: async (layer) => {
      if (!canInsertNextTo(layer)) return false;
      const clip = await snapshotCopiedLayers([layer.id]);
      const id = clip && await pasteCopiedLayers(clip, layer);
      return Boolean(id && await waitForSelectedLayer(id));
    },
    mergeDown: async (layer) => {
      if (rejectAdjustmentPixels(layer) || isRedrawnLayer(layer) || layer.layerType === 'mask' ||
        !canManageLayer(layer) || !canEditPixels(layer)) return false;
      const below = getMergeBelow(layer);
      if (!below) return 'no_layer_below';
      if (below.isLocked) return false;
      return await mergeDown(layer.id) && await waitForLayerState(() =>
        activeLayerRef.current?.id === below.id && !layersRef.current.some((entry) => entry.id === layer.id));
    },
    deleteLayer: async (layer) => {
      if (!await deleteLayerWithUndo(layer.id)) return false;
      return waitForLayerState(() => !layersRef.current.some((entry) => entry.id === layer.id) && activeLayerRef.current?.id !== layer.id);
    },
    updateLayerProps: applyLayerProps,
    applyFilter: async (layer, { filterId, values }) => {
      try {
        return await applyFilterToLayer(layer.id, { id: filterId, values }, () => !autoActionDepsRef.current.isReadOnly());
      } catch (error) {
        console.warn('[CanvasWorkspace] Layer filter failed:', error);
        return 'filter_failed';
      }
    },
    createAdjustmentLayer: async (anchor, adjustment) => {
      if (!canInsertNextTo(anchor)) return false;
      const layer = await createAdjustmentLayerWith(adjustment, anchor);
      if (!layer) return false;
      onSelectLayer?.(layer.id);
      return waitForSelectedLayer(layer.id);
    },
    getSelection: () => {
      const engine = selectionEngineRef.current;
      return engine ? { hasSelection: () => engine.hasSelection(), grow: growSelection, invert: selection.invertSelection, clear: handleClearSelection } : null;
    },
  };
  const autoActionDepsRef = useRef(autoActionDeps);
  autoActionDepsRef.current = autoActionDeps;
  const autoActionHost = useMemo(() => createAutoActionHost(new Proxy({} as AutoActionHostDeps, {
    get: (_target, key: keyof AutoActionHostDeps) => key === 'undo'
      ? autoActionContextRef.current?.undo ?? scopedUndoRef.current
      : autoActionDepsRef.current[key],
  })), []);

  const withAutoActionWorkspace = async <T,>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (autoActionBusyRef.current || autoActionPointersRef.current.size || transformLayerIdRef.current || textEdit) {
      throw new AutoActionStepError('busy');
    }
    const lm = layerManagerRef.current;
    if (!lm || !canvas || autoActionDepsRef.current.isReadOnly()) throw new AutoActionStepError('read_only');
    autoActionBusyRef.current = true;
    const context = { canvasId: canvas.id, lm, undo: scopedUndoRef.current, userId: autoActionUserId(), signal };
    autoActionContextRef.current = context;
    try {
      await undoQueueRef.current;
      await Promise.allSettled(pendingAutoActionEditsRef.current);
      await Promise.allSettled([...adjustmentSavesRef.current.values()].map(({ write }) => write));
      strokePipelineRef.current?.finishPendingRelease();
      await brush.withHistory(() => new Promise<void>(whenToolCommitsDone));
      if (lm !== layerManagerRef.current) throw new AutoActionStepError('cancelled');
      if (autoActionDepsRef.current.isReadOnly()) throw new AutoActionStepError('read_only');
      cancelFilterWork();
      clearFilterPreview();
      return await run();
    } finally {
      autoActionContextRef.current = null;
      autoActionBusyRef.current = false;
      updateUndoRedoState();
      requestRenderRef.current();
    }
  };

  const runAutoAction = async (action: AutoAction, opts?: Parameters<typeof playAutoAction>[2]): Promise<AutoActionPlayResult> => {
    try {
      return await withAutoActionWorkspace(() => playAutoAction(action, autoActionHost, opts), opts?.signal);
    } catch (error) {
      if (!(error instanceof AutoActionStepError)) console.warn('[CanvasWorkspace] Auto action failed:', error);
      return { ok: false, groupId: null, failedIndex: -1, code: error instanceof AutoActionStepError ? error.code : 'unknown' };
    }
  };
  const runBatchLayers: CanvasCommandPaletteBridge['runBatchLayers'] = ({ action, targets, signal, onProgress }) =>
    withAutoActionWorkspace(async () => {
      const { runBatchAutoActionOnLayers } = await import('../../engine/batchAutoActionRunner');
      const previousLayerId = activeLayerRef.current?.id;
      const appliedCanvasSteps = new Set<number>();
      try {
        return await runBatchAutoActionOnLayers(action, targets, {
          host: {
            ...autoActionHost,
            async execute(step, context) {
              const canvasStep = step.kind === 'canvas.flip' || step.kind === 'canvas.resize' || step.kind === 'layer.flatten_visible';
              if (canvasStep && appliedCanvasSteps.has(context.index)) return;
              await autoActionHost.execute(step, context);
              if (canvasStep) appliedCanvasSteps.add(context.index);
            },
          },
          canProcessLayer: (id) => {
            const layer = layersRef.current.find((entry) => entry.id === id);
            const deps = autoActionDepsRef.current;
            return Boolean(layer && !deps.isReadOnly() && (deps.canManageLayer(layer) || deps.canEditPixels(layer)));
          },
          selectLayer: (id) => {
            onSelectLayer?.(id);
            return waitForSelectedLayer(id, signal);
          },
        }, { signal, onProgress, rollbackOnAllFailed: true });
      } finally {
        if (previousLayerId && !autoActionDepsRef.current.isReadOnly() &&
          layersRef.current.some(({ id }) => id === previousLayerId)) onSelectLayer?.(previousLayerId);
      }
    }, signal);
  const runAutoActionRef = useRef(runAutoAction);
  runAutoActionRef.current = runAutoAction;
  const autoActionsDebug = useMemo(() => ({
    recorder: autoActionRecorder,
    host: autoActionHost,
    play: async (actionOrBuiltinKey: AutoAction | string): Promise<AutoActionPlayResult> => {
      const action = typeof actionOrBuiltinKey === 'string'
        ? BUILTIN_AUTO_ACTIONS.find((entry) => entry.builtinKey === actionOrBuiltinKey)
        : actionOrBuiltinKey;
      return action ? runAutoActionRef.current(action) : { ok: false, groupId: null, failedIndex: -1, code: 'unknown' };
    },
  }), [autoActionHost]);

  // Dock requests use atelier:run-auto-action { action, requestId }.
  // Completion emits atelier:auto-action-result { requestId, result }.
  useEffect(() => {
    const handleRequest = async (event: Event) => {
      const detail = (event as CustomEvent<{ action: AutoAction; requestId: string }>).detail;
      if (!detail?.action) return;
      const result = await runAutoActionRef.current(detail.action, {
        onProgress: (index, total) => window.dispatchEvent(new CustomEvent('atelier:auto-action-progress', {
          detail: { requestId: detail.requestId, index, total },
        })),
      });
      window.dispatchEvent(new CustomEvent('atelier:auto-action-result', { detail: { requestId: detail.requestId, result } }));
    };
    window.addEventListener('atelier:run-auto-action', handleRequest);
    return () => window.removeEventListener('atelier:run-auto-action', handleRequest);
  }, []);

  return { runBatchLayers, autoActionsDebug };
}
