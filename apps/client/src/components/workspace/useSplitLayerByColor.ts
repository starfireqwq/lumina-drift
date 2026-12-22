import { useRef, type ComponentProps, type RefObject } from 'react';
import { compressTileBuffer, tileToRgba, type LayerModel, type TileData, type UserPayload } from '@atelier/shared';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import {
  addPixelsToHistogram, colorKeyToHex, colorSortKey, createColorHistogram, groupColors, splitPixelsByGroup, swatchNameFor,
  type ColorHistogram, type ColorGroups,
} from '../../engine/splitByColor';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { colorHistoryStore } from '../../services/colorHistoryStore';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { useLayerEditHistory } from './useLayerEditHistory';

export interface SplitByColorSettings {
  tolerance: number;
  lockAlpha: boolean;
  intoFolder: boolean;
  hideOriginal: boolean;
  order: 'area' | 'color';
  swatchNames: boolean;
}

export const DEFAULT_SPLIT_BY_COLOR: SplitByColorSettings = {
  tolerance: 12, lockAlpha: true, intoFolder: true, hideOriginal: true, order: 'area', swatchNames: true,
};

interface SplitDeps extends Pick<ComponentProps<typeof CanvasWorkspace>, 'onCreateLayer' | 'onUpdateLayerProps' | 'onReorderLayer' | 'onSelectLayer'> {
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null>;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  snapshotLayerTiles: (layer: LayerModel) => Promise<TileData[]>;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  updateUndoRedoState: () => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  trackAutoActionEdit: <T>(work: Promise<T>) => Promise<T>;
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The named swatches of every pinned palette */
const namedSwatches = () => colorHistoryStore.getState().pinnedSets.flatMap((set) => set.colors).filter((s) => s.name);

/** Layer names for each group: the palette name when one matches, else the hex code */
export function splitLayerNames(baseName: string, groups: ColorGroups, tolerance: number, useSwatchNames: boolean, swatches = namedSwatches()): string[] {
  const used = new Map<string, number>();
  return groups.colors.map((color) => {
    const label = (useSwatchNames && swatchNameFor(color, swatches, tolerance)) || colorKeyToHex(color);
    const n = (used.get(label) ?? 0) + 1;
    used.set(label, n);
    return `${baseName} · ${label}${n > 1 ? ` ${n}` : ''}`;
  });
}

/** 依顏色拆分: reads a raster layer once for the dialog's preview, then makes one layer per colour group */
export function useSplitLayerByColor(deps: SplitDeps) {
  const cacheRef = useRef<{ layerId: string; tiles: TileData[]; histogram: ColorHistogram } | null>(null);

  const analyze = async (layerId: string): Promise<ColorHistogram | null> => {
    const layer = deps.layersRef.current?.find((l) => l.id === layerId);
    if (!layer || layer.layerType !== 'raster') return null;
    const tiles = await deps.snapshotLayerTiles(layer);
    const histogram = createColorHistogram();
    for (let i = 0; i < tiles.length; i++) {
      addPixelsToHistogram(histogram, tileToRgba(tiles[i]));
      if (i % 16 === 15) await yieldToUi();
    }
    cacheRef.current = { layerId, tiles, histogram };
    return histogram;
  };

  const forget = () => { cacheRef.current = null; };

  const split = (layerId: string, settings: SplitByColorSettings): Promise<number> => deps.trackAutoActionEdit(deps.asOneStep(async () => {
    const { t, onCreateLayer } = deps;
    const layer = deps.layersRef.current?.find((l) => l.id === layerId);
    const lm = deps.layerManagerRef.current;
    if (!layer || !lm || !onCreateLayer || canvasBusyLock.isLocked()) return 0;
    const cached = cacheRef.current?.layerId === layerId ? cacheRef.current : null;
    const histogram = cached?.histogram ?? await analyze(layerId);
    const tiles = cached?.tiles ?? cacheRef.current?.tiles ?? [];
    if (!histogram || histogram.total === 0) {
      deps.warn(t.layers.splitByColor.empty);
      return 0;
    }
    const groups = groupColors(histogram, { tolerance: settings.tolerance });
    if (groups.colors.length < 2) {
      deps.warn(t.layers.splitByColor.oneColor);
      return 0;
    }

    // Each group's tiles, compressed as they are made so a big layer is never held twice unpacked
    const parts: TileData[][] = groups.colors.map(() => []);
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const pieces = splitPixelsByGroup(tileToRgba(tile), groups);
      pieces.forEach((pixels, g) => {
        if (!pixels) return;
        const { compression, data } = compressTileBuffer(pixels, 'lz4');
        parts[g].push({ col: tile.col, row: tile.row, width: tile.width, height: tile.height, compression, data, byteLength: data.byteLength });
      });
      if (i % 8 === 7) await yieldToUi();
    }

    const names = splitLayerNames(layer.name, groups, settings.tolerance, settings.swatchNames);
    // Bottom first: the biggest area under the rest, or greys then hues
    const order = groups.colors.map((_, i) => i).sort((a, b) => (settings.order === 'color'
      ? colorSortKey(groups.colors[a]) - colorSortKey(groups.colors[b])
      : groups.counts[b] - groups.counts[a]));

    const layers = deps.layersRef.current ?? [];
    const mask = layers.find((l) => l.layerType === 'mask' && l.parentId === layer.id);
    const top = mask && mask.sortOrder > layer.sortOrder ? mask : layer;
    let parentId = layer.parentId ?? null;
    let anchor: string = top.id;
    const folder = settings.intoFolder
      ? await onCreateLayer(t.layers.splitByColor.folderName.replace('{name}', () => layer.name), 'normal', 'group', top.id, parentId, { select: false })
      : null;
    if (folder) { parentId = folder.id; anchor = folder.id; }

    const userId = deps.userRef.current?.id || 'guest';
    let prev: string | null = null;
    let made = 0;
    for (const g of order) {
      const created = await onCreateLayer(names[g], layer.blendMode, 'raster', prev ?? anchor, parentId, { select: false });
      if (!created) continue;
      const item = await deps.waitForLayerItem(created.id);
      if (item && parts[g].length) {
        lm.applyTiles(created.id, parts[g]);
        deps.commitTilePatch(created.id, parts[g], false, t.layers.splitByColor.action);
      }
      deps.scopedUndoRef.current?.push({
        opId: `op_split_color_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId,
        layerId: created.id,
        opType: 'STROKE',
        beforeTiles: [],
        afterTiles: parts[g],
        timestamp: Date.now(),
        desc: t.layers.splitByColor.action,
        layerCreated: { model: created },
      });
      const props: Partial<LayerModel> = {};
      if (settings.lockAlpha) props.alphaLocked = true;
      if (layer.opacity !== created.opacity) props.opacity = layer.opacity;
      if (Object.keys(props).length) await deps.onUpdateLayerProps?.(created.id, props);
      prev = created.id;
      made++;
    }
    // The folder sits above its content, as everywhere else
    if (folder && prev) {
      const asc = [...(deps.layersRef.current ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id).filter((id) => id !== folder.id);
      asc.splice(asc.indexOf(prev) + 1, 0, folder.id);
      await deps.onReorderLayer?.(folder.id, 0, asc);
    }
    deps.updateUndoRedoState();
    if (made && settings.hideOriginal && layer.isVisible) await deps.onUpdateLayerProps?.(layer.id, { isVisible: false });
    if (made) deps.onSelectLayer?.(folder?.id ?? prev ?? layer.id);
    cacheRef.current = null;
    deps.warn(t.layers.splitByColor.done.replace('{count}', String(made)), 2500);
    return made;
  })());

  return { analyze, split, forget };
}
