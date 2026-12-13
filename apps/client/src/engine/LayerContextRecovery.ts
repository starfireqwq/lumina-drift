import { Container, Filter, RenderTexture, Renderer, Sprite, Texture } from 'pixi.js';
import type { StoredTileCompression, TileData } from '@atelier/shared';

export interface LayerContextRecoverySnapshot {
  tilesByLayer: Map<string, TileData[]>;
  dirtyLayerIds: Set<string>;
}

export interface RecoverableCpuTile {
  data: Uint8Array;
  compression: StoredTileCompression;
  w: number;
  h: number;
}

export interface RecoverableLayerItem {
  display: Container;
  sprite: Sprite;
  rt: RenderTexture | null;
  pp: RenderTexture | null;
  gpu: Map<string, unknown> | null;
  cpu: Map<string, RecoverableCpuTile> | null;
  coldTiles: Map<string, RecoverableCpuTile>;
  cleanCache: Map<string, RecoverableCpuTile>;
  bak: Map<string, unknown> | null;
  bakClean: Map<string, RecoverableCpuTile | null> | null;
  layerColorFilter?: { destroy(): void } | null;
  layerEffectsFilter?: { destroy(): void } | null;
  blendFilter: { mode: string; filter: Filter } | null;
  screentoneFilter?: Filter | null;
  onionFilter?: Filter | null;
  maskFilters?: Map<string, { destroy(): void }>;
  adjust: { filter?: { destroy(): void } } | null;
}

/**
 * Encapsulates Phase 0.3 WebGL Context Lost / Restored recovery bookkeeping for `LayerManager`.
 * Captures surviving CPU/clean/cold/backup tiles before releasing stale GPU/filter references so
 * the renderer can rebuild cleanly after `webglcontextrestored` with zero data loss.
 */
export class LayerContextRecovery {
  private contextLost = false;
  private lostTexture: RenderTexture | null = null;

  public get lost(): boolean {
    return this.contextLost;
  }

  public isContextLost(renderer: Renderer): boolean {
    return this.contextLost || Boolean((renderer as { gl?: WebGLRenderingContext }).gl?.isContextLost());
  }

  /** Placeholder returned by non-nullable texture getters after context loss; never submitted to the retired renderer. */
  public inactiveTexture(): RenderTexture {
    return (this.lostTexture ??= RenderTexture.create({ width: 1, height: 1, resolution: 1 }));
  }

  public releaseItemResources(item: RecoverableLayerItem): void {
    const filters: Array<{ destroy(): void } | null | undefined> = [
      item.layerColorFilter,
      item.layerEffectsFilter,
      item.blendFilter?.filter,
      item.screentoneFilter,
      item.onionFilter,
      item.adjust?.filter,
      ...(item.maskFilters?.values() ?? []),
    ];
    item.display.filters = null;
    for (const filter of filters) {
      try {
        filter?.destroy();
      } catch {
        // Ignore errors from filters owned by an already-lost WebGL context.
      }
    }
    item.layerColorFilter = item.layerEffectsFilter = item.blendFilter = null;
    item.screentoneFilter = item.onionFilter = null;
    item.maskFilters = undefined;
    item.gpu = item.rt = item.pp = item.bak = item.bakClean = item.adjust = null;
    item.sprite.texture = Texture.EMPTY;
    // Tile sprites and adjustment scopes still reference the old renderer's textures.
    item.display.removeChildren();
  }

  public captureAndRelease(
    layersMap: ReadonlyMap<string, RecoverableLayerItem>,
    preview: RecoverableLayerItem,
    callbacks: {
      stopBackgroundWork: () => void;
      releaseStackCache: () => void;
      onMipsLost: () => void;
      onAtlasLost: () => void;
    },
  ): LayerContextRecoverySnapshot {
    this.contextLost = true;
    callbacks.stopBackgroundWork();

    const tilesByLayer = new Map<string, TileData[]>();
    const dirtyLayerIds = new Set<string>();

    for (const [layerId, item] of layersMap) {
      const tiles = new Map<string, TileData>();
      for (const cache of [item.cleanCache, item.coldTiles, item.cpu, item.bakClean]) {
        for (const [key, tile] of cache ?? []) {
          if (!tile || tiles.has(key)) continue;
          const [col, row] = key.split('_').map(Number);
          // Cache entries own their payload; clearing the maps leaves these buffers valid.
          tiles.set(key, {
            col,
            row,
            width: tile.w,
            height: tile.h,
            compression: tile.compression,
            data: tile.data,
            byteLength: tile.data.byteLength,
          });
        }
      }
      tilesByLayer.set(layerId, [...tiles.values()]);
      const hadUncachedGpu =
        Boolean(item.rt) ||
        (item.gpu ? Array.from(item.gpu.keys()).some((key) => !item.cleanCache.has(key)) : false);
      if (hadUncachedGpu || item.bak?.size) dirtyLayerIds.add(layerId);
      this.releaseItemResources(item);
    }

    this.releaseItemResources(preview);
    callbacks.releaseStackCache();
    callbacks.onMipsLost();
    callbacks.onAtlasLost();

    return { tilesByLayer, dirtyLayerIds };
  }

  public resetOnDestroy(): void {
    this.lostTexture = null;
  }
}
