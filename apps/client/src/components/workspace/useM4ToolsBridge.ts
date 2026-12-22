import { useCallback, useEffect, useState, type RefObject } from 'react';
import {
  compressTileBuffer,
  isActiveFilterMask,
  mergeChannelsToRgba,
  splitRgbaIntoChannels,
  tileToRgba,
  type ChannelSplitMode,
  type LayerFilterMask,
  type LayerModel,
  type TileData,
  type UserPayload,
} from '@atelier/shared';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import { readyFilterMaskImages, renderFilterMasksInWorker } from '../../engine/filterMaskBake';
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

/** The same, giving the screen a turn between tiles; empty tiles are kept only where `before` had one */
async function changedTiles(rgba: Uint8Array, canvasWidth: number, canvasHeight: number, tileSize: number, before: readonly TileData[]) {
  const had = new Set(before.map(({ col, row }) => `${col},${row}`));
  const tiles: TileData[] = [];
  let turn = performance.now();
  for (let row = 0; row * tileSize < canvasHeight; row++) {
    for (let col = 0; col * tileSize < canvasWidth; col++) {
      const tile = cutTile(rgba, canvasWidth, canvasHeight, tileSize, col, row, had.has(`${col},${row}`));
      if (tile) tiles.push(tile);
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
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  updateUndoRedoState: () => void;
  onCreateLayer?: (
    name: string,
    blendMode?: LayerModel['blendMode'],
    layerType?: LayerModel['layerType'],
    afterLayerId?: string | null,
    parentId?: string | null,
    opts?: { select?: boolean },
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

  const readLayerRgba = useCallback(async (layerId: string): Promise<Uint8Array | null> => {
    const allLayers = deps.layersRef.current ?? [];
    const layer = allLayers.find((l) => l.id === layerId);
    if (!layer) return null;
    if (layer.layerType === 'group') {
      // Composite all visible raster descendants of this folder in ascending sortOrder
      const groupIds = new Set<string>([layer.id]);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const candidate of allLayers) {
          if (candidate.parentId && groupIds.has(candidate.parentId) && !groupIds.has(candidate.id)) {
            groupIds.add(candidate.id);
            expanded = true;
          }
        }
      }
      const children = allLayers
        .filter((l) => l.id !== layer.id && groupIds.has(l.id) && l.layerType === 'raster' && l.isVisible)
        .sort((a, b) => a.sortOrder - b.sortOrder);
      const out = new Uint8Array(deps.canvasWidth * deps.canvasHeight * 4);
      for (const child of children) {
        const tiles = await deps.snapshotLayerTiles(child);
        const src = tilesToFullRgba(tiles, deps.canvasWidth, deps.canvasHeight, deps.tileSize());
        const alphaScale = Math.max(0, Math.min(1, child.opacity ?? 1));
        for (let i = 0; i < out.length; i += 4) {
          const sa = (src[i + 3] / 255) * alphaScale;
          if (sa <= 0.0001) continue;
          const da = out[i + 3] / 255;
          const outA = sa + da * (1 - sa);
          if (outA <= 0.0001) continue;
          out[i] = Math.round((src[i] * sa + out[i] * da * (1 - sa)) / outA);
          out[i + 1] = Math.round((src[i + 1] * sa + out[i + 1] * da * (1 - sa)) / outA);
          out[i + 2] = Math.round((src[i + 2] * sa + out[i + 2] * da * (1 - sa)) / outA);
          out[i + 3] = Math.round(outA * 255);
        }
      }
      return out;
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
          rgba,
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

  const createColorizedLayer = useCallback(async (
    name: string,
    rgba: Uint8Array,
    width: number,
    height: number,
    belowLayerId: string,
  ) => {
    const lm = deps.layerManagerRef.current;
    if (!lm || !deps.onCreateLayer) return;
    const sourceLayer = deps.layersRef.current?.find((l) => l.id === belowLayerId);
    const created = await Promise.resolve(deps.onCreateLayer(
      name,
      'normal',
      'raster',
      null,
      sourceLayer?.parentId ?? null,
      { select: true },
    ));
    if (!created) return;
    const item = await deps.waitForLayerItem(created.id);
    const tiles = fullRgbaToTiles(rgba, width, height, deps.tileSize(), false);
    if (item && tiles.length > 0) {
      lm.applyTiles(created.id, tiles);
      deps.commitTilePatch(created.id, tiles, false, name);
    }
    deps.scopedUndoRef.current?.push({
      opId: `op_colorize_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: deps.userRef.current?.id || 'guest',
      layerId: created.id,
      opType: 'STROKE',
      beforeTiles: [],
      afterTiles: tiles,
      timestamp: Date.now(),
      desc: name,
      layerCreated: { model: created },
    });
    deps.updateUndoRedoState();
    deps.onSelectLayer?.(created.id);
  }, [deps]);

  const commitActiveLayerRgba = useCallback(async (rgba: Uint8Array, label: string) => {
    const lm = deps.layerManagerRef.current;
    const layer = deps.activeLayerRef.current;
    if (!lm || !layer || layer.layerType !== 'raster') return;
    const beforeTiles = await deps.snapshotLayerTiles(layer);
    const afterTiles = fullRgbaToTiles(rgba, deps.canvasWidth, deps.canvasHeight, deps.tileSize(), true);
    lm.applyTiles(layer.id, afterTiles);
    deps.scopedUndoRef.current?.push({
      opId: `op_paint_adj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: deps.userRef.current?.id || 'guest',
      layerId: layer.id,
      opType: 'STROKE',
      beforeTiles,
      afterTiles,
      timestamp: Date.now(),
      desc: label,
    });
    deps.commitTilePatch(layer.id, afterTiles, false, label);
    deps.updateUndoRedoState();
  }, [deps]);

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

  const splitActiveLayerChannels = useCallback(async (mode: ChannelSplitMode) => {
    const layer = deps.activeLayerRef.current;
    if (!layer || layer.layerType !== 'raster') return;
    const rgba = await readLayerRgba(layer.id);
    if (!rgba) return;
    const parts = splitRgbaIntoChannels(rgba, deps.canvasWidth, deps.canvasHeight, mode);
    for (const part of parts) {
      const label = `${layer.name} [${part.key.toUpperCase()}]`;
      await createColorizedLayer(label, part.rgba, deps.canvasWidth, deps.canvasHeight, layer.id);
    }
  }, [createColorizedLayer, deps, readLayerRgba]);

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
  ) => {
    const readOpt = async (id?: string) => (id ? await readLayerRgba(id) : null);
    const merged = mergeChannelsToRgba(
      {
        mode,
        r: await readOpt(sources.r),
        g: await readOpt(sources.g),
        b: await readOpt(sources.b),
        a: await readOpt(sources.a),
        c: await readOpt(sources.c),
        m: await readOpt(sources.m),
        y: await readOpt(sources.y),
        k: await readOpt(sources.k),
      },
      deps.canvasWidth,
      deps.canvasHeight,
    );
    const anchorId = deps.activeLayerRef.current?.id ?? '';
    await createColorizedLayer(`Merged ${mode.toUpperCase()}`, merged, deps.canvasWidth, deps.canvasHeight, anchorId);
  }, [createColorizedLayer, deps, readLayerRgba]);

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
    createColorizedLayer,
    commitActiveLayerRgba,
    captureSnapshot,
    restoreSnapshot,
    splitActiveLayerChannels,
    mergeChannelsIntoLayer,
    saveLayerFilterMasks,
    bakeFilterMasks,
  };
}
