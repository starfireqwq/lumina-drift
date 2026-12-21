import { useCallback, useEffect, useState, type RefObject } from 'react';
import {
  compressTileBuffer,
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
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import { canvasSnapshotStore, type CanvasSnapshotEntry, type SnapshotLayerPixels } from '../../engine/canvasSnapshots';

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
): Uint8Array {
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

/** Slice a full canvas straight-RGBA Uint8Array into non-empty LZ4-compressed TileData[]. */
export function fullRgbaToTiles(
  rgba: Uint8Array,
  canvasWidth: number,
  canvasHeight: number,
  tileSize = 256,
  includeEmpty = false,
): TileData[] {
  const tiles: TileData[] = [];
  const cols = Math.ceil(canvasWidth / tileSize);
  const rows = Math.ceil(canvasHeight / tileSize);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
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
        if (!hasPixel) {
          for (let i = 3; i < slice.length; i += 4) {
            if (slice[i] > 0) { hasPixel = true; break; }
          }
        }
      }
      if (!hasPixel && !includeEmpty) continue;
      const encoded = compressTileBuffer(buf, 'lz4');
      tiles.push({
        col,
        row,
        width: tw,
        height: th,
        compression: encoded.compression,
        data: encoded.data,
        byteLength: encoded.data.byteLength,
      });
    }
  }
  return tiles;
}

function renderCompositePreview(
  layers: readonly SnapshotLayerPixels[],
  canvasWidth: number,
  canvasHeight: number,
  maxSide = 480,
): string {
  const scale = Math.min(1, maxSide / Math.max(1, canvasWidth, canvasHeight));
  const w = Math.max(16, Math.round(canvasWidth * scale));
  const h = Math.max(16, Math.round(canvasHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  const tmp = document.createElement('canvas');
  tmp.width = canvasWidth;
  tmp.height = canvasHeight;
  const tctx = tmp.getContext('2d');
  if (tctx) {
    for (const l of layers) {
      if (l.rgba.length !== canvasWidth * canvasHeight * 4) continue;
      tctx.putImageData(new ImageData(new Uint8ClampedArray(l.rgba), canvasWidth, canvasHeight), 0, 0);
      ctx.drawImage(tmp, 0, 0, w, h);
    }
  }
  return canvas.toDataURL('image/png');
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
    const layer = deps.layersRef.current?.find((l) => l.id === layerId);
    if (!layer || layer.layerType !== 'raster') return null;
    const tiles = await deps.snapshotLayerTiles(layer);
    return tilesToFullRgba(tiles, deps.canvasWidth, deps.canvasHeight, deps.tileSize());
  }, [deps]);

  const refreshLivePreview = useCallback(async () => {
    const layers = [...(deps.layersRef.current ?? [])]
      .filter((l) => l.layerType === 'raster' && l.isVisible)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const items: SnapshotLayerPixels[] = [];
    for (const l of layers) {
      const tiles = await deps.snapshotLayerTiles(l);
      items.push({
        layerId: l.id,
        layerName: l.name,
        width: deps.canvasWidth,
        height: deps.canvasHeight,
        rgba: tilesToFullRgba(tiles, deps.canvasWidth, deps.canvasHeight, deps.tileSize()),
      });
    }
    const url = renderCompositePreview(items, deps.canvasWidth, deps.canvasHeight);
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
    window.addEventListener(EVENT_OPEN_COLORIZE_MASK, onColorize);
    window.addEventListener(EVENT_OPEN_PAINT_ADJUSTMENT, onPaintAdj);
    window.addEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onSnapshots);
    window.addEventListener(EVENT_OPEN_SMART_PATCH, onSmartPatch);
    window.addEventListener(EVENT_OPEN_FILTER_MASK, onFilterMask);
    window.addEventListener(EVENT_OPEN_CHANNEL_OPS, onChannelOps);
    return () => {
      window.removeEventListener(EVENT_OPEN_COLORIZE_MASK, onColorize);
      window.removeEventListener(EVENT_OPEN_PAINT_ADJUSTMENT, onPaintAdj);
      window.removeEventListener(EVENT_OPEN_CANVAS_SNAPSHOTS, onSnapshots);
      window.removeEventListener(EVENT_OPEN_SMART_PATCH, onSmartPatch);
      window.removeEventListener(EVENT_OPEN_FILTER_MASK, onFilterMask);
      window.removeEventListener(EVENT_OPEN_CHANNEL_OPS, onChannelOps);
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
    const { items, url } = await refreshLivePreview();
    canvasSnapshotStore.capture({
      canvasId: deps.canvasId,
      name,
      width: deps.canvasWidth,
      height: deps.canvasHeight,
      previewDataUrl: url,
      layers: items,
    });
  }, [deps.canvasId, deps.canvasWidth, deps.canvasHeight, refreshLivePreview]);

  const restoreSnapshot = useCallback(async (entry: CanvasSnapshotEntry) => {
    const lm = deps.layerManagerRef.current;
    if (!lm) return;
    const userId = deps.userRef.current?.id || 'guest';
    for (const snapLayer of entry.layers) {
      const liveLayer = deps.layersRef.current?.find((l) => l.id === snapLayer.layerId && l.layerType === 'raster');
      if (!liveLayer) continue;
      const beforeTiles = await deps.snapshotLayerTiles(liveLayer);
      const afterTiles = fullRgbaToTiles(snapLayer.rgba, deps.canvasWidth, deps.canvasHeight, deps.tileSize(), true);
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
  };
}
