import { useCallback, useEffect, useState, type RefObject } from 'react';
import {
  CHANNEL_KEYS,
  compressTileBuffer,
  isActiveFilterMask,
  tileToRgba,
  type ChannelSplitMode,
  type LayerFilterMask,
  type LayerModel,
  type TileData,
  type UserPayload,
} from '@atelier/shared';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import { readyFilterMaskImages, renderFilterMasksInWorker } from '../../engine/filterMaskBake';
import { folderContent, readyFilterMaskItems } from '../../engine/filterMaskBake';
import { compositeLayers, type LayerCanvasItem } from '../../engine/layerComposite';
import { runPixelJobInWorker, type PixelJob, type PixelTaskOptions } from '../../engine/pixelJobs';
import { premultipliedToStraight, straightToPremultiplied } from '../../utils/premultiply';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import { canvasSnapshotStore, tilesToRestore, type CanvasSnapshotEntry, type SnapshotLayer } from '../../engine/canvasSnapshots';
import { EVENT_BIND_NORMAL_LAYER_TO_3D, normalPreviewStore } from '../../engine/normalPreviewStore';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';

export const EVENT_OPEN_COLORIZE_MASK = 'lumina:open-colorize-mask';
export const EVENT_OPEN_PAINT_ADJUSTMENT = 'lumina:open-paint-adjustment';
export const EVENT_OPEN_CANVAS_SNAPSHOTS = 'lumina:open-canvas-snapshots';
export const EVENT_OPEN_SMART_PATCH = 'lumina:open-smart-patch';
export const EVENT_OPEN_FILTER_MASK = 'lumina:open-filter-mask';
export const EVENT_OPEN_CHANNEL_OPS = 'lumina:open-channel-ops';

export function dispatchOpenColorizeMask(layerId?: string) {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_COLORIZE_MASK, { detail: { layerId } }));
}

export function dispatchOpenPaintAdjustment() {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_PAINT_ADJUSTMENT));
}

export function dispatchOpenCanvasSnapshots() {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_CANVAS_SNAPSHOTS));
}

export function dispatchOpenSmartPatch() {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_SMART_PATCH));
}

export function dispatchOpenFilterMask(layerId?: string) {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_FILTER_MASK, { detail: { layerId } }));
}

export function dispatchOpenChannelOps() {
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_CHANNEL_OPS));
}

/** Reassemble sparse TileData[] into a full canvas straight-RGBA Uint8Array. */
export function tilesToFullRgba(
  tiles: readonly TileData[],
  canvasWidth: number,
  canvasHeight: number,
  tileSize = 256,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(canvasWidth * canvasHeight * 4);
  for (const tile of tiles) {
    const px = tileToRgba(tile);
    const ox = tile.col * tileSize;
    const oy = tile.row * tileSize;
    const tw = Math.min(tile.width, canvasWidth - ox);
    const th = Math.min(tile.height, canvasHeight - oy);
    if (tw <= 0 || th <= 0) continue;
    for (let row = 0; row < th; row++) {
      const srcOff = row * tile.width * 4;
      const dstOff = ((oy + row) * canvasWidth + ox) * 4;
      out.set(px.subarray(srcOff, srcOff + tw * 4), dstOff);
    }
  }
  return out;
}

/** One tile of a full-canvas copy; null when it is empty and `keepEmpty` is off */
function cutTile(rgba: Uint8Array, canvasWidth: number, canvasHeight: number, tileSize: number, col: number, row: number, keepEmpty: boolean): TileData | null {
  const ox = col * tileSize;
  const oy = row * tileSize;
  const tw = Math.min(tileSize, canvasWidth - ox);
  const th = Math.min(tileSize, canvasHeight - oy);
  const buf = new Uint8Array(tw * th * 4);
  let hasPixel = false;
  for (let r = 0; r < th; r++) {
    const srcOff = ((oy + r) * canvasWidth + ox) * 4;
    const slice = rgba.subarray(srcOff, srcOff + tw * 4);
    buf.set(slice, r * tw * 4);
    for (let i = 3; !hasPixel && i < slice.length; i += 4) hasPixel = slice[i] > 0;
  }
  if (!hasPixel && !keepEmpty) return null;
  const { compression, data } = compressTileBuffer(buf, 'lz4');
  return { col, row, width: tw, height: th, compression, data, byteLength: data.byteLength };
}

/** Slice a full canvas RGBA Uint8Array (premultiplied, like the layer) into LZ4-compressed TileData[]. */
export function fullRgbaToTiles(
  rgba: Uint8Array,
  canvasWidth: number,
  canvasHeight: number,
  tileSize = 256,
  includeEmpty = false,
): TileData[] {
  const tiles: TileData[] = [];
  for (let row = 0; row * tileSize < canvasHeight; row++) {
    for (let col = 0; col * tileSize < canvasWidth; col++) {
      const tile = cutTile(rgba, canvasWidth, canvasHeight, tileSize, col, row, includeEmpty);
      if (tile) tiles.push(tile);
    }
  }
  return tiles;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Only the tiles that differ from `before` (blank where paint went away), giving the screen a turn between them */
async function changedTiles(rgba: Uint8Array, canvasWidth: number, canvasHeight: number, tileSize: number, before: readonly TileData[]) {
  const had = new Map(before.map((tile) => [`${tile.col},${tile.row}`, tile]));
  const tiles: TileData[] = [];
  let turn = performance.now();
  for (let row = 0; row * tileSize < canvasHeight; row++) {
    for (let col = 0; col * tileSize < canvasWidth; col++) {
      const live = had.get(`${col},${row}`);
      const tile = cutTile(rgba, canvasWidth, canvasHeight, tileSize, col, row, Boolean(live));
      if (tile && !(live && sameBytes(tileToRgba(live), tileToRgba(tile)))) tiles.push(tile);
      if (performance.now() - turn > 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        turn = performance.now();
      }
    }
  }
  return tiles;
}

/** Paints small previews layer by layer, one tile at a time, so no full-size copy of the canvas is needed */
function previewPainter(canvasWidth: number, canvasHeight: number, tileSize: number, maxSide = 480) {
  const scale = Math.min(1, maxSide / Math.max(1, canvasWidth, canvasHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(16, Math.round(canvasWidth * scale));
  canvas.height = Math.max(16, Math.round(canvasHeight * scale));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const cell = document.createElement('canvas');
  const cellCtx = cell.getContext('2d');
  return {
    layer(layer: LayerModel, tiles: readonly TileData[]) {
      if (!ctx || !cellCtx) return;
      ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity ?? 1));
      ctx.globalCompositeOperation = 'source-over';
      // Blend modes the browser does not know leave this at normal
      ctx.globalCompositeOperation = (layer.blendMode ?? 'source-over') as GlobalCompositeOperation;
      for (const tile of tiles) {
        cell.width = tile.width;
        cell.height = tile.height;
        cellCtx.putImageData(new ImageData(new Uint8ClampedArray(tileToRgba(tile)), tile.width, tile.height), 0, 0);
        // Whole preview pixels, or the tiles' edges show as lines
        const x = Math.round(tile.col * tileSize * scale), y = Math.round(tile.row * tileSize * scale);
        const right = Math.round((tile.col * tileSize + tile.width) * scale), bottom = Math.round((tile.row * tileSize + tile.height) * scale);
        ctx.drawImage(cell, x, y, Math.max(1, right - x), Math.max(1, bottom - y));
      }
    },
    url: () => canvas.toDataURL('image/png'),
  };
}

/** Omit that keeps a union apart */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface UseM4ToolsBridgeDeps {
  canvasId: string;
  canvasWidth: number;
  canvasHeight: number;
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null>;
  tileSize: () => number;
  snapshotLayerTiles: (layer: LayerModel) => Promise<TileData[]>;
  /** Every layer as it shows now, ready for compositeLayers */
  readLayerItems: () => LayerCanvasItem[];
  /** Null when this painter may change the layer's pixels, else why not */
  editBlockedReason: (layer: LayerModel) => string | null;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  updateUndoRedoState: () => void;
  onCreateLayer?: (
    name: string,
    blendMode?: LayerModel['blendMode'],
    layerType?: LayerModel['layerType'],
    afterLayerId?: string | null,
    parentId?: string | null,
    opts?: { select?: boolean; belowLayerId?: string; autoClip?: boolean },
  ) => void | Promise<LayerModel | null>;
  onSelectLayer?: (layerId: string) => void;
  onUpdateLayerProps?: (layerId: string, patch: Partial<LayerModel>) => void;
}

export function useM4ToolsBridge(deps: UseM4ToolsBridgeDeps) {
  const [colorizeOpen, setColorizeOpen] = useState(false);
  const [colorizeLayerId, setColorizeLayerId] = useState<string | null>(null);
  const [paintAdjOpen, setPaintAdjOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [smartPatchOpen, setSmartPatchOpen] = useState(false);
  const [smartPatchRgba, setSmartPatchRgba] = useState<Uint8Array | null>(null);
  const [filterMaskOpen, setFilterMaskOpen] = useState(false);
  const [filterMaskLayerId, setFilterMaskLayerId] = useState<string | null>(null);
  const [filterMaskRgba, setFilterMaskRgba] = useState<Uint8Array | null>(null);
  const [channelOpsOpen, setChannelOpsOpen] = useState(false);
  const [currentSnapshotPreview, setCurrentSnapshotPreview] = useState<string | null>(null);

  /** A layer's (or folder's) pixels, premultiplied like its tiles */
  const readLayerRgba = useCallback(async (layerId: string): Promise<Uint8Array | null> => {
    const allLayers = deps.layersRef.current ?? [];
    const layer = allLayers.find((l) => l.id === layerId);
    if (!layer) return null;
    if (layer.layerType === 'group') {
      // Put together the way the canvas does it, without the folder's own filters, blending and mask
      const { canvasWidth, canvasHeight } = deps;
      const items = await readyFilterMaskItems(deps.readLayerItems(), canvasWidth, canvasHeight);
      const byId = new Map(items.map((item) => [item.layer.id, item]));
      const content = folderContent(layer, items.map((item) => item.layer)).flatMap((model) => {
        const item = byId.get(model.id);
        return item ? [model.id === layerId ? { ...item, layer: { ...model, meta: null }, mask: undefined } : { ...item, layer: model }] : [];
      });
      const merged = compositeLayers(content, canvasWidth, canvasHeight, null);
      return straightToPremultiplied(merged.getContext('2d')!.getImageData(0, 0, canvasWidth, canvasHeight).data);
    }
    if (layer.layerType !== 'raster' && layer.layerType !== 'vector' && layer.layerType !== 'text' && layer.layerType !== 'scene3d') {
      return null;
    }
    const tiles = await deps.snapshotLayerTiles(layer);
    return tilesToFullRgba(tiles, deps.canvasWidth, deps.canvasHeight, deps.tileSize());
  }, [deps]);

  const refreshLivePreview = useCallback(async (keep = false) => {
    const layers = [...(deps.layersRef.current ?? [])]
      .filter((l) => l.layerType === 'raster' && l.isVisible)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const items: SnapshotLayer[] = [];
    const preview = previewPainter(deps.canvasWidth, deps.canvasHeight, deps.tileSize());
    for (const l of layers) {
      const tiles = await deps.snapshotLayerTiles(l);
      preview.layer(l, tiles);
      if (keep) items.push({ layerId: l.id, layerName: l.name, tiles });
    }
    const url = preview.url();
    setCurrentSnapshotPreview(url);
    return { items, url };
  }, [deps]);

  useEffect(() => {
    const onColorize = (e: Event) => {
      const detail = (e as CustomEvent<{ layerId?: string }>).detail;
      setColorizeLayerId(detail?.layerId ?? deps.activeLayerRef.current?.id ?? null);
      setColorizeOpen(true);
    };
    const onPaintAdj = () => setPaintAdjOpen(true);
    const onSnapshots = () => {
      setSnapshotsOpen(true);
      void refreshLivePreview();
    };
    const onSmartPatch = () => {
      const layer = deps.activeLayerRef.current;
      if (!layer || layer.layerType !== 'raster') return;
      void readLayerRgba(layer.id).then((rgba) => {
        if (!rgba) return;
        setSmartPatchRgba(rgba);
        setSmartPatchOpen(true);
      });
    };
    const onFilterMask = (e: Event) => {
      const detail = (e as CustomEvent<{ layerId?: string }>).detail;
      const targetId = detail?.layerId ?? deps.activeLayerRef.current?.id ?? null;
      if (!targetId) return;
      void readLayerRgba(targetId).then((rgba) => {
        if (!rgba) return;
        setFilterMaskLayerId(targetId);
        setFilterMaskRgba(rgba);
        setFilterMaskOpen(true);
      });
    };
    const onChannelOps = () => setChannelOpsOpen(true);
    const onBindNormalTo3D = (e: Event) => {
      const detail = (e as CustomEvent<{ layerId?: string }>).detail;
      const sourceId = detail?.layerId ?? deps.activeLayerRef.current?.id ?? null;
      if (!sourceId) return;
      void (async () => {
        const rgba = await readLayerRgba(sourceId);
        if (!rgba) return;
        const mod = await import('../../engine/reference3d/surfacePaint3d');
        const scene = scene3dStore.get();
        const selId = scene3dStore.getSelectedObjectId();
        const targetObj = scene.objects.find((o) => o.id === selId) ?? scene.objects[0];
        if (!targetObj) return;
        mod.surfacePaint3d.setNormalMapFromRgba(
          targetObj.id,
          targetObj.color || '#cbd5e1',
          premultipliedToStraight(rgba),
          deps.canvasWidth,
          deps.canvasHeight,
          1.0,
        );
        // Nudge 3D scene store revision so independent 3D layer cache rebakes with the new normalMap
        scene3dStore.update((d) => d, { checkpoint: false });
      })();
    };
    const syncNormalPreview = () => {
      deps.layerManagerRef.current?.setNormalLightingPreview(
        normalPreviewStore.get(),
        deps.activeLayerRef.current?.id ?? null,
      );
    };
    const unsubNormal = normalPreviewStore.subscribe(syncNormalPreview);
    syncNormalPreview();
    window.addEventListener(EVENT_OPEN_COLORIZE_MASK, onColorize);
    window.addEventListener(EVENT_OPEN_PAINT_ADJUSTMENT, onPaintAdj);
    window.addEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onSnapshots);
    window.addEventListener(EVENT_OPEN_SMART_PATCH, onSmartPatch);
    window.addEventListener(EVENT_OPEN_FILTER_MASK, onFilterMask);
    window.addEventListener(EVENT_OPEN_CHANNEL_OPS, onChannelOps);
    window.addEventListener(EVENT_BIND_NORMAL_LAYER_TO_3D, onBindNormalTo3D);
    return () => {
      unsubNormal();
      window.removeEventListener(EVENT_OPEN_COLORIZE_MASK, onColorize);
      window.removeEventListener(EVENT_OPEN_PAINT_ADJUSTMENT, onPaintAdj);
      window.removeEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onSnapshots);
      window.removeEventListener(EVENT_OPEN_SMART_PATCH, onSmartPatch);
      window.removeEventListener(EVENT_OPEN_FILTER_MASK, onFilterMask);
      window.removeEventListener(EVENT_OPEN_CHANNEL_OPS, onChannelOps);
      window.removeEventListener(EVENT_BIND_NORMAL_LAYER_TO_3D, onBindNormalTo3D);
    };
  }, [deps, readLayerRgba, refreshLivePreview]);

  /** Runs a job on a layer's own pixels and writes back what changed: one undo step, nothing when it is cancelled */
  const applyPixelJob = useCallback(async (
    layerId: string, label: string, job: DistributiveOmit<PixelJob, 'width' | 'height' | 'pixels'>, options: PixelTaskOptions,
  ) => {
    const { canvasWidth: width, canvasHeight: height } = deps;
    const findLayer = () => {
      const layer = deps.layersRef.current?.find((l) => l.id === layerId);
      if (!layer || layer.layerType !== 'raster') throw new Error('not_raster');
      const blocked = deps.editBlockedReason(layer);
      if (blocked) throw new Error(blocked);
      return layer;
    };
    const before = await deps.snapshotLayerTiles(findLayer());
    const pixels = tilesToFullRgba(before, width, height, deps.tileSize());
    const [result] = await runPixelJobInWorker({ ...job, pixels, width, height } as PixelJob, options);
    const afterTiles = await changedTiles(result, width, height, deps.tileSize(), before);
    options.signal.throwIfAborted();
    if (!afterTiles.length) return;
    findLayer();
    const touched = new Set(afterTiles.map(({ col, row }) => `${col},${row}`));
    deps.layerManagerRef.current?.applyTiles(layerId, afterTiles);
    deps.scopedUndoRef.current?.push({
      opId: `op_pixel_job_${crypto.randomUUID()}`,
      userId: deps.userRef.current?.id || 'guest',
      layerId,
      opType: 'STROKE',
      beforeTiles: tilesToRestore(before.filter(({ col, row }) => touched.has(`${col},${row}`)), afterTiles),
      afterTiles,
      timestamp: Date.now(),
      desc: label,
    });
    deps.commitTilePatch(layerId, afterTiles, false, label);
    deps.updateUndoRedoState();
  }, [deps]);

  /** Adds a raster layer holding `pixels` (premultiplied) next to another one, in the same folder and clipping chain */
  const addLayerWithPixels = useCallback(async (
    name: string, pixels: Uint8Array, place: { below: string } | { above: string }, desc: string, groupId?: string,
  ): Promise<LayerModel | null> => {
    const { canvasWidth: width, canvasHeight: height } = deps;
    const anchorId = 'below' in place ? place.below : place.above;
    const anchor = deps.layersRef.current?.find((l) => l.id === anchorId);
    const tiles = await changedTiles(pixels, width, height, deps.tileSize(), []);
    const created = await deps.onCreateLayer?.(name, 'normal', 'raster', 'above' in place ? anchorId || null : null, anchor?.parentId ?? null,
      { select: true, autoClip: true, ...('below' in place ? { belowLayerId: anchorId } : {}) });
    if (!created) return null;
    if (await deps.waitForLayerItem(created.id) && tiles.length > 0) {
      deps.layerManagerRef.current?.applyTiles(created.id, tiles);
      deps.commitTilePatch(created.id, tiles, false, desc);
    }
    deps.scopedUndoRef.current?.push({
      opId: `op_new_pixels_${crypto.randomUUID()}`,
      userId: deps.userRef.current?.id || 'guest',
      layerId: created.id,
      opType: 'STROKE',
      beforeTiles: [],
      afterTiles: tiles,
      timestamp: Date.now(),
      desc,
      layerCreated: { model: created },
      ...(groupId ? { groupId } : {}),
    });
    deps.updateUndoRedoState();
    return created;
  }, [deps]);

  const colorizeLayer = useCallback(async (
    lineartId: string, name: string, job: Pick<Extract<PixelJob, { type: 'colorize' }>, 'strokes' | 'options'>, options: PixelTaskOptions,
  ) => {
    const pixels = await readLayerRgba(lineartId);
    if (!pixels) throw new Error('not_raster');
    const [filled] = await runPixelJobInWorker({ type: 'colorize', pixels, width: deps.canvasWidth, height: deps.canvasHeight, ...job }, options);
    await addLayerWithPixels(name, filled, { below: lineartId }, name);
  }, [addLayerWithPixels, deps, readLayerRgba]);

  const captureSnapshot = useCallback(async (name: string) => {
    const { items, url } = await refreshLivePreview(true);
    canvasSnapshotStore.capture({
      canvasId: deps.canvasId,
      name,
      width: deps.canvasWidth,
      height: deps.canvasHeight,
      tileSize: deps.tileSize(),
      previewDataUrl: url,
      layers: items,
    });
  }, [deps, refreshLivePreview]);

  const restoreSnapshot = useCallback(async (entry: CanvasSnapshotEntry) => {
    const lm = deps.layerManagerRef.current;
    if (!lm) return;
    const userId = deps.userRef.current?.id || 'guest';
    for (const snapLayer of entry.layers) {
      const liveLayer = deps.layersRef.current?.find((l) => l.id === snapLayer.layerId && l.layerType === 'raster');
      if (!liveLayer) continue;
      const nowTiles = await deps.snapshotLayerTiles(liveLayer);
      const size = deps.tileSize();
      // A canvas resized since then has other tiles
      const kept = entry.width === deps.canvasWidth && entry.height === deps.canvasHeight && entry.tileSize === size
        ? snapLayer.tiles
        : fullRgbaToTiles(tilesToFullRgba(snapLayer.tiles, deps.canvasWidth, deps.canvasHeight, entry.tileSize), deps.canvasWidth, deps.canvasHeight, size);
      const afterTiles = tilesToRestore(kept, nowTiles);
      if (afterTiles.length === 0) continue;
      const beforeTiles = tilesToRestore(nowTiles, kept); // the same tiles as they are now, blanks included, for undo
      lm.applyTiles(liveLayer.id, afterTiles);
      deps.scopedUndoRef.current?.push({
        opId: `op_snap_restore_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId,
        layerId: liveLayer.id,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        timestamp: Date.now(),
        desc: entry.name,
      });
      deps.commitTilePatch(liveLayer.id, afterTiles, false, entry.name);
    }
    deps.updateUndoRedoState();
    await refreshLivePreview();
  }, [deps, refreshLivePreview]);

  const splitActiveLayerChannels = useCallback(async (mode: ChannelSplitMode, options: PixelTaskOptions) => {
    const layer = deps.activeLayerRef.current;
    const pixels = layer?.layerType === 'raster' ? await readLayerRgba(layer.id) : null;
    if (!layer || !pixels) throw new Error('not_raster');
    const parts = await runPixelJobInWorker({ type: 'split', pixels, mode, width: deps.canvasWidth, height: deps.canvasHeight }, options);
    const groupId = `op_split_channels_${crypto.randomUUID()}`;
    const desc = `${layer.name} → ${CHANNEL_KEYS[mode].map((key) => key.toUpperCase()).join(' ')}`;
    let above = layer.id;
    for (const [i, part] of parts.entries()) {
      const created = await addLayerWithPixels(`${layer.name} [${CHANNEL_KEYS[mode][i].toUpperCase()}]`, part, { above }, desc, groupId);
      if (!created) throw new Error('layer_not_created');
      above = created.id;
    }
  }, [addLayerWithPixels, deps, readLayerRgba]);

  const mergeChannelsIntoLayer = useCallback(async (
    mode: 'rgba' | 'cmyk',
    sources: {
      r?: string;
      g?: string;
      b?: string;
      a?: string;
      c?: string;
      m?: string;
      y?: string;
      k?: string;
    },
    options: PixelTaskOptions,
  ) => {
    const readOpt = async (id?: string) => (id ? await readLayerRgba(id) : null);
    const read: Record<string, Uint8Array | null> = {};
    for (const [key, id] of Object.entries(sources)) read[key] = await readOpt(id);
    const [merged] = await runPixelJobInWorker({ type: 'merge', mode, sources: read, width: deps.canvasWidth, height: deps.canvasHeight }, options);
    const name = `Merged ${mode.toUpperCase()}`;
    await addLayerWithPixels(name, merged, { above: deps.activeLayerRef.current?.id ?? '' }, name);
  }, [addLayerWithPixels, deps, readLayerRgba]);

  const saveLayerFilterMasks = useCallback((layerId: string, masks: LayerFilterMask[]) => {
    const existing = deps.layersRef.current?.find((l) => l.id === layerId);
    deps.onUpdateLayerProps?.(layerId, {
      meta: { ...(existing?.meta ?? {}), filterMasks: masks },
    });
  }, [deps]);

  /**
   * Writes the active masks into the layer's pixels and takes them off the layer: one undo step
   * that brings both back. Nothing changes when it is cancelled or fails.
   */
  const bakeFilterMasks = useCallback(async (
    layerId: string, masks: LayerFilterMask[], label: string,
    { signal, onProgress }: { signal: AbortSignal; onProgress: (done: number) => void },
  ) => {
    const { canvasWidth: width, canvasHeight: height } = deps;
    const findLayer = () => deps.layersRef.current?.find((l) => l.id === layerId);
    const layer = findLayer();
    if (!deps.layerManagerRef.current || !layer || layer.layerType !== 'raster') throw new Error('not_raster');
    const active = masks.filter(isActiveFilterMask);
    const metaBefore = layer.meta ?? null;
    const metaAfter = { ...layer.meta, filterMasks: masks.filter((mask) => !active.includes(mask)) };
    const beforeTiles = await deps.snapshotLayerTiles(layer);
    await readyFilterMaskImages([{ ...layer, meta: { filterMasks: active } }]);
    const pixels = tilesToFullRgba(beforeTiles, width, height, deps.tileSize());
    const baked = await renderFilterMasksInWorker(pixels, width, height, active, { signal, onProgress });
    const afterTiles = await changedTiles(baked, width, height, deps.tileSize(), beforeTiles);
    signal.throwIfAborted();
    // The masks come off first: pixels with the filter in them under a live filter would show it twice
    await deps.onUpdateLayerProps?.(layerId, { meta: metaAfter });
    const applied = new Set(active.map(({ id }) => id));
    const until = Date.now() + 3000;
    while (findLayer()?.meta?.filterMasks?.some(({ id }) => applied.has(id))) {
      if (Date.now() > until) throw new Error('layer_not_saved');
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    deps.layerManagerRef.current?.applyTiles(layerId, afterTiles);
    deps.scopedUndoRef.current?.push({
      opId: `op_bake_filter_${crypto.randomUUID()}`,
      userId: deps.userRef.current?.id || 'guest',
      layerId,
      opType: 'STROKE',
      beforeTiles,
      afterTiles,
      metaBefore,
      metaAfter,
      timestamp: Date.now(),
      desc: label,
    });
    deps.commitTilePatch(layerId, afterTiles, false, label);
    deps.updateUndoRedoState();
  }, [deps]);

  return {
    colorizeOpen,
    setColorizeOpen,
    colorizeLayerId,
    paintAdjOpen,
    setPaintAdjOpen,
    snapshotsOpen,
    setSnapshotsOpen,
    smartPatchOpen,
    setSmartPatchOpen,
    smartPatchRgba,
    filterMaskOpen,
    setFilterMaskOpen,
    filterMaskLayerId,
    filterMaskRgba,
    channelOpsOpen,
    setChannelOpsOpen,
    currentSnapshotPreview,
    readLayerRgba,
    colorizeLayer,
    applyPixelJob,
    captureSnapshot,
    restoreSnapshot,
    splitActiveLayerChannels,
    mergeChannelsIntoLayer,
    saveLayerFilterMasks,
    bakeFilterMasks,
  };
}
