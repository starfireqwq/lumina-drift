import React, { Suspense, useCallback, useEffect, useState, type RefObject } from 'react';
import {
  compressTileBuffer,
  computeFrequencySeparation,
  type LayerModel,
  type LayerType,
  type TileData,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import type { LayerManager } from '../../engine/LayerManager';
import { tilesToFullRgba } from './useM4ToolsBridge';

const FrequencySeparationModal = React.lazy(() =>
  import('../FrequencySeparationModal').then((m) => ({ default: m.FrequencySeparationModal }))
);

interface FrequencySeparationDeps {
  canvasWidth: number;
  canvasHeight: number;
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileSize: () => number;
  snapshotLayerTiles: (layer: LayerModel) => Promise<TileData[]>;
  waitForLayerItem: (layerId: string) => Promise<unknown>;
  commitTilePatch: (
    layerId: string,
    tiles: TileData[],
    isUndo?: boolean,
    actionDesc?: string,
    alreadySynced?: boolean,
    explicitBeforeTiles?: TileData[],
  ) => void;
  updateUndoRedoState: () => void;
  asOneStep: <A extends unknown[], R>(run: (...args: A) => Promise<R>) => (...args: A) => Promise<R>;
  onCreateLayer?: (
    name: string,
    blendMode?: string,
    layerType?: LayerType,
    aboveLayerId?: string | null,
    parentId?: string | null,
    extra?: { meta?: LayerModel['meta']; select?: boolean; belowLayerId?: string },
  ) => void | Promise<LayerModel | null>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => void;
}

function rgbaToCompressedTiles(rgba: Uint8Array, width: number, height: number, tileSize: number): TileData[] {
  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const tiles: TileData[] = [];
  for (let row = 0; row < rows; row++) {
    const ty = row * tileSize;
    const th = Math.min(tileSize, height - ty);
    for (let col = 0; col < cols; col++) {
      const tx = col * tileSize;
      const tw = Math.min(tileSize, width - tx);
      const raw = new Uint8Array(tw * th * 4);
      let hasInk = false;
      for (let y = 0; y < th; y++) {
        const srcStart = ((ty + y) * width + tx) * 4;
        const dstStart = y * tw * 4;
        const slice = rgba.subarray(srcStart, srcStart + tw * 4);
        raw.set(slice, dstStart);
        if (!hasInk) {
          for (let i = 3; i < slice.length; i += 4) {
            if (slice[i] > 0) { hasInk = true; break; }
          }
        }
      }
      if (!hasInk) continue;
      const packed = compressTileBuffer(raw);
      tiles.push({
        col,
        row,
        width: tw,
        height: th,
        compression: packed.compression,
        data: packed.data,
      });
    }
  }
  return tiles;
}

function makePreviewImage(
  rgba: Uint8Array,
  width: number,
  height: number,
  maxSide = 320,
): { width: number; height: number; data: Uint8ClampedArray } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const pw = Math.max(1, Math.round(width * scale));
  const ph = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) / scale));
      const si = (sy * width + sx) * 4;
      const di = (y * pw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return { width: pw, height: ph, data: out };
}

export function useFrequencySeparation(deps: FrequencySeparationDeps) {
  const { t } = useI18n();
  const [targetLayerId, setTargetLayerId] = useState<string | null>(null);
  const [sourceRgba, setSourceRgba] = useState<Uint8Array | null>(null);
  const [previewImage, setPreviewImage] = useState<{ width: number; height: number; data: Uint8ClampedArray } | null>(null);
  const [busy, setBusy] = useState(false);

  const openForLayer = useCallback(async (layerId: string) => {
    const layer = deps.layersRef.current?.find((l) => l.id === layerId) ?? deps.activeLayerRef.current;
    if (!layer || layer.layerType !== 'raster') return;
    const tiles = await deps.snapshotLayerTiles(layer);
    const rgba = tilesToFullRgba(tiles, deps.canvasWidth, deps.canvasHeight, deps.tileSize());
    setTargetLayerId(layer.id);
    setSourceRgba(rgba);
    setPreviewImage(makePreviewImage(rgba, deps.canvasWidth, deps.canvasHeight));
  }, [deps]);

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ layerId?: string }>).detail;
      const id = detail?.layerId ?? deps.activeLayerRef.current?.id;
      if (id) void openForLayer(id);
    };
    window.addEventListener('lumina:open-freq-sep', handler);
    return () => window.removeEventListener('lumina:open-freq-sep', handler);
  }, [deps.activeLayerRef, openForLayer]);

  const close = useCallback(() => {
    setTargetLayerId(null);
    setSourceRgba(null);
    setPreviewImage(null);
    setBusy(false);
  }, []);

  const apply = useCallback(async (radius: number) => {
    if (!targetLayerId || !sourceRgba || !deps.onCreateLayer) return;
    const sourceLayer = deps.layersRef.current?.find((l) => l.id === targetLayerId);
    if (!sourceLayer) return;
    setBusy(true);
    try {
      await deps.asOneStep(async () => {
        await new Promise<void>((r) => setTimeout(r, 0));
        const { low, high } = computeFrequencySeparation(sourceRgba, deps.canvasWidth, deps.canvasHeight, radius);
        const tSize = deps.tileSize();
        const lowTiles = rgbaToCompressedTiles(low, deps.canvasWidth, deps.canvasHeight, tSize);
        const highTiles = rgbaToCompressedTiles(high, deps.canvasWidth, deps.canvasHeight, tSize);
        const fsLabels = t.studio.freqSep;
        const groupName = `${sourceLayer.name} · ${fsLabels.groupName}`;

        const group = await deps.onCreateLayer!(groupName, 'normal', 'group', sourceLayer.id, sourceLayer.parentId ?? null);
        if (!group) return;
        const lowLayer = await deps.onCreateLayer!(fsLabels.lowLayerName, 'normal', 'raster', undefined, group.id);
        if (!lowLayer) return;
        const highLayer = await deps.onCreateLayer!(fsLabels.highLayerName, 'linear_light', 'raster', lowLayer.id, group.id);
        if (!highLayer) return;

        await deps.waitForLayerItem(lowLayer.id);
        await deps.waitForLayerItem(highLayer.id);
        deps.layerManagerRef.current?.applyTiles(lowLayer.id, lowTiles);
        deps.layerManagerRef.current?.applyTiles(highLayer.id, highTiles);
        deps.commitTilePatch(lowLayer.id, lowTiles, false, fsLabels.title, false, []);
        deps.commitTilePatch(highLayer.id, highTiles, false, fsLabels.title, false, []);

        if (sourceLayer.isVisible && deps.onUpdateLayerProps) {
          deps.onUpdateLayerProps(sourceLayer.id, { isVisible: false });
        }
        deps.updateUndoRedoState();
      })();
      close();
    } finally {
      setBusy(false);
    }
  }, [close, deps, sourceRgba, t.studio.freqSep, targetLayerId]);

  const targetLayer = targetLayerId ? deps.layersRef.current?.find((l) => l.id === targetLayerId) : null;
  const modal = targetLayerId && targetLayer ? (
    <Suspense fallback={null}>
      <FrequencySeparationModal
        layerName={targetLayer.name}
        previewImage={previewImage}
        busy={busy}
        onApply={(r) => { void apply(r); }}
        onClose={close}
      />
    </Suspense>
  ) : null;

  return { modal, openForLayer };
}
