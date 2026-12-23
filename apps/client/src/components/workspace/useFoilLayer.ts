import { useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import {
  compressTileBuffer, DEFAULT_LAYER_FOIL_EFFECT, DEFAULT_TILE_SIZE, normalizeHexColor, turnedFoilLight,
  type LayerEffectsMeta, type LayerFoilEffect, type LayerModel, type SelectionMaskData, type TileData, type UserPayload,
} from '@atelier/shared';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { useLayerEditHistory } from './useLayerEditHistory';

/** Whether the window for looking at the foil from different sides is open */
let looking = false;
const listeners = new Set<() => void>();
export const foilLook = {
  get: () => looking,
  set: (open: boolean) => {
    if (open === looking) return;
    looking = open;
    listeners.forEach((l) => l());
  },
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
};
export const useFoilLook = () => useSyncExternalStore(foilLook.subscribe, foilLook.get, foilLook.get);

/** The foil a layer shows, if any */
export const foilOf = (layer: Pick<LayerModel, 'meta'>) => {
  const effects = layer.meta?.effects;
  return effects?.enabled && effects.foil?.enabled && effects.foil.opacity > 0 ? effects.foil : null;
};

/** The selected area painted in one colour, as tiles of a new layer */
export async function selectionTiles(mask: Pick<SelectionMaskData, 'width' | 'height' | 'data' | 'bounds'>, hex: string): Promise<TileData[]> {
  const size = DEFAULT_TILE_SIZE, { width, height, data, bounds } = mask, out: TileData[] = [];
  const rgb = parseInt((normalizeHexColor(hex) ?? '#000000').slice(1), 16);
  const colour = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
  const last = { col: Math.floor(Math.min(width - 1, bounds.maxX) / size), row: Math.floor(Math.min(height - 1, bounds.maxY) / size) };
  for (let row = Math.floor(Math.max(0, bounds.minY) / size); row <= last.row; row++) {
    for (let col = Math.floor(Math.max(0, bounds.minX) / size); col <= last.col; col++) {
      const w = Math.min(size, width - col * size), h = Math.min(size, height - row * size), pixels = new Uint8Array(w * h * 4);
      let any = false;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const alpha = data[(row * size + y) * width + col * size + x];
        if (!alpha) continue;
        any = true;
        const at = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) pixels[at + c] = Math.round((colour[c] * alpha) / 255);
        pixels[at + 3] = alpha;
      }
      if (!any) continue;
      const { compression, data: packed } = compressTileBuffer(pixels, 'lz4');
      out.push({ col, row, width: w, height: h, compression, data: packed, byteLength: packed.byteLength });
      if (out.length % 8 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return out;
}

interface FoilDeps extends Pick<ComponentProps<typeof CanvasWorkspace>, 'onCreateLayer' | 'onSelectLayer'> {
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null>;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  selectionMask: () => SelectionMaskData | null;
  canManageLayer: (layer: LayerModel) => boolean;
  /** Records its own undo step */
  updateLayerProps: (id: string, props: Partial<LayerModel>) => Promise<unknown> | unknown;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  updateUndoRedoState: () => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  trackAutoActionEdit: <T>(work: Promise<T>) => Promise<T>;
}

export function useFoilLayer(deps: FoilDeps) {
  const make = (foil: Partial<LayerFoilEffect>, filled: boolean): Promise<LayerModel | null> => deps.trackAutoActionEdit(deps.asOneStep(async () => {
    const { t, onCreateLayer } = deps, labels = t.layers.effects, lm = deps.layerManagerRef.current, mask = filled ? deps.selectionMask() : null;
    if (!lm || !onCreateLayer || canvasBusyLock.isLocked()) return null;
    if (filled && !mask?.activePixelCount) {
      deps.warn(t.selectionPlus.noSelection);
      return null;
    }
    const effects: LayerEffectsMeta = { enabled: true, foil: { ...DEFAULT_LAYER_FOIL_EFFECT, ...foil, enabled: true } };
    const tiles = mask ? await selectionTiles(mask, effects.foil!.color) : [], desc = mask ? labels.foilFromSelection : labels.foil;
    const active = deps.activeLayerRef.current, under = active?.layerType === 'mask' ? deps.layersRef.current.find((l) => l.id === active.parentId) : active;
    const created = await onCreateLayer(labels.foil, 'normal', 'raster', active?.id ?? null, under?.parentId ?? null, { meta: { effects } });
    if (!created) return null;
    const item = await deps.waitForLayerItem(created.id);
    if (item && tiles.length) {
      lm.applyTiles(created.id, tiles);
      deps.commitTilePatch(created.id, tiles, false, desc);
    }
    deps.scopedUndoRef.current.push({
      opId: `op_foil_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: deps.userRef.current?.id || 'guest', layerId: created.id,
      opType: 'STROKE', beforeTiles: [], afterTiles: tiles, timestamp: Date.now(), desc, layerCreated: { model: created },
    });
    deps.updateUndoRedoState();
    deps.onSelectLayer?.(created.id);
    return created;
  })());
  /** 把選取範圍做成燙金圖層: a new layer filled with the selection, with foil on it */
  const fromSelection = () => make({}, true);
  /** A new empty layer to paint foil on */
  const add = (foil: Partial<LayerFoilEffect>) => make(foil, false);

  /** Keeps the light as it falls on a card leaning `x` to the right and `y` up, on every foil the user may change */
  const keepLook = deps.asOneStep(async (x: number, y: number) => {
    const targets = deps.layersRef.current.filter((l) => foilOf(l) && deps.canManageLayer(l));
    if (!targets.length) return false;
    await Promise.all(targets.map((l) => {
      const effects = l.meta!.effects!, foil = effects.foil!;
      return deps.updateLayerProps(l.id, { meta: { ...l.meta, effects: { ...effects, foil: { ...foil, ...turnedFoilLight(foil, x, y) } } } });
    }));
    return true;
  });

  return { fromSelection, add, keepLook };
}
