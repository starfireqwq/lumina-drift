import { Container, defaultFilterVert, Filter, RenderTexture, Sprite, Texture } from 'pixi.js';
import type { LayerModel } from '@atelier/shared';
import type { SwappableColdTile } from '../ColdTileDiskSwap';

export interface MaskHibernationLayerRef {
  model: LayerModel;
  rt: RenderTexture | null;
  pp: RenderTexture | null;
  ppClean: boolean;
  ppReleased: boolean;
  gpu: Map<string, unknown> | null;
  cpu: Map<string, SwappableColdTile> | null;
  coldTiles: Map<string, SwappableColdTile>;
  cleanCache: Map<string, SwappableColdTile>;
  bak: Map<string, unknown> | null;
  version: number;
  lastUsed: number;
  sprite: Sprite;
}

export interface MaskHibernationHost<T extends MaskHibernationLayerRef> {
  layers: Iterable<T>;
  activeMaskIds: ReadonlySet<string>;
  isPinned(item: T): boolean;
  keepWarm(item: T): boolean;
  dropGpuTiles(item: T): void;
  dropSparseMaskSample(item: T): void;
  rebuildDisplay(item: T): void;
}

export class AnimationCelController {
  private onionFilters = new Map<number, Filter>();
  private playbackProxySprite: Sprite | null = null;

  /**
   * Returns a cached onion-skin shader filter for the given tint colour and shaded/flat mode.
   */
  public getOnionFilter(tint: number, shade: boolean | 'ink'): Filter {
    const mode = shade === 'ink' ? 2 : shade ? 1 : 0;
    const key = tint + mode * 0x1000000;
    let filter = this.onionFilters.get(key);
    if (!filter) {
      filter = this.createOnionFilter(tint, mode);
      this.onionFilters.set(key, filter);
    }
    return filter;
  }

  public getOnionFilterCacheSize(): number {
    return this.onionFilters.size;
  }

  /**
   * uMode 0: the drawing in one flat colour.
   * uMode 1: keeps the drawing's lights and darks tinted so shading still reads.
   * uMode 2: a whole page on a light table: the darker, the stronger; white areas stay clear.
   */
  private createOnionFilter(tint: number, mode: 0 | 1 | 2): Filter {
    return Filter.from({
      gl: {
        vertex: defaultFilterVert,
        fragment: `#version 300 es
          precision highp float;
          in vec2 vTextureCoord;
          out vec4 finalColor;
          uniform sampler2D uTexture;
          uniform vec3 uTint;
          uniform float uMode;
          void main() {
            vec4 src = texture(uTexture, vTextureCoord);
            float a = src.a;
            vec3 col = uTint;
            if (uMode > 1.5) a = max(0.0, a - dot(src.rgb, vec3(0.299, 0.587, 0.114)));
            else if (uMode > 0.5 && a > 0.0) {
              float lum = dot(src.rgb / a, vec3(0.299, 0.587, 0.114));
              col = lum < 0.5 ? mix(uTint * 0.3, uTint, lum * 2.0) : mix(uTint, vec3(1.0), (lum - 0.5) * 1.5);
            }
            finalColor = vec4(col * a, a);
          }
        `,
      },
      resources: {
        onionUniforms: {
          uTint: {
            value: [((tint >> 16) & 255) / 255, ((tint >> 8) & 255) / 255, (tint & 255) / 255],
            type: 'vec3<f32>',
          },
          uMode: { value: mode, type: 'f32' },
        },
      },
    });
  }

  /**
   * Zero-readPixels instant hibernation for hidden animation cel masks under memory pressure.
   */
  public hibernateHiddenMasks<T extends MaskHibernationLayerRef>(host: MaskHibernationHost<T>): number {
    let hibernated = 0;
    for (const item of host.layers) {
      if (item.model.layerType !== 'mask') continue;
      if (host.activeMaskIds.has(item.model.id) || host.isPinned(item) || host.keepWarm(item)) continue;
      if (!item.rt && !item.gpu) continue;
      if (item.gpu) {
        if (item.cpu) {
          host.dropGpuTiles(item);
          host.rebuildDisplay(item);
          hibernated++;
          continue;
        }
        let allClean = true;
        for (const key of item.gpu.keys()) {
          if (!item.cleanCache.has(key)) {
            allClean = false;
            break;
          }
        }
        if (allClean) {
          const merged = new Map<string, SwappableColdTile>(item.coldTiles);
          for (const [key, tile] of item.cleanCache) merged.set(key, tile);
          item.coldTiles.clear();
          host.dropGpuTiles(item);
          item.cpu = merged;
          host.rebuildDisplay(item);
          hibernated++;
          continue;
        }
      }
      if (item.rt) {
        host.dropSparseMaskSample(item);
        if (item.ppClean && !item.bak?.size && (item.cleanCache.size > 0 || item.version === 0)) {
          const restored = new Map<string, SwappableColdTile>(item.cleanCache);
          item.cleanCache.clear();
          const oldRt = item.rt;
          const oldPp = item.pp;
          item.rt = null;
          item.pp = null;
          item.ppReleased = false;
          item.cpu = restored;
          item.sprite.texture = Texture.EMPTY;
          host.rebuildDisplay(item);
          oldRt.destroy(true);
          oldPp?.destroy(true);
          hibernated++;
          continue;
        }
        item.lastUsed = 0;
        hibernated++;
      }
    }
    return hibernated;
  }

  // ── Animation RAM Proxy (播放預快取) ───────────────────────────────────────────

  public buildPlaybackProxyContextKey(params: {
    canvasWidth: number;
    canvasHeight: number;
    lastBgColor: string;
    paperVisible: boolean;
    localLayerColors: Record<string, unknown>;
    layerEffectsPreviewIds: Iterable<string>;
  }): string {
    let acc = `${params.canvasWidth}x${params.canvasHeight}:${params.lastBgColor}:${params.paperVisible}`;
    for (const [id, color] of Object.entries(params.localLayerColors)) {
      acc += `|c:${id}:${color ? JSON.stringify(color) : '-'}`;
    }
    for (const id of params.layerEffectsPreviewIds) {
      acc += `|fx:${id}`;
    }
    return acc;
  }

  public renderPlaybackProxy(params: {
    width: number;
    height: number;
    maxTextureSize: number;
    canvasWidth: number;
    canvasHeight: number;
    paperVisible: boolean;
    updateAdjustmentScopes: (force: boolean) => void;
    renderCompositeChunk: (
      rt: RenderTexture,
      rect: { x: number; y: number; w: number; h: number },
      includePaper: boolean,
    ) => void;
  }): RenderTexture | null {
    const w = Math.max(1, Math.min(params.maxTextureSize, Math.round(params.width)));
    const h = Math.max(1, Math.min(params.maxTextureSize, Math.round(params.height)));
    const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
    try {
      params.updateAdjustmentScopes(true);
      params.renderCompositeChunk(
        rt,
        { x: 0, y: 0, w: params.canvasWidth, h: params.canvasHeight },
        params.paperVisible,
      );
      return rt;
    } catch (err) {
      console.warn('[LayerManager] RAM proxy frame failed:', err);
      rt.destroy(true);
      return null;
    }
  }

  public setPlaybackProxy(params: {
    texture: Texture | null;
    canvasWidth: number;
    canvasHeight: number;
    rootContainer: Container;
    layersContainer: Container;
    onStageChange?: (() => void) | null;
  }): void {
    const { texture, canvasWidth, canvasHeight, rootContainer, layersContainer, onStageChange } = params;
    if (!texture) {
      if (this.playbackProxySprite?.visible) {
        this.playbackProxySprite.visible = false;
        onStageChange?.();
      }
      return;
    }
    let sprite = this.playbackProxySprite;
    if (!sprite || sprite.destroyed) {
      sprite = new Sprite(texture);
      sprite.label = 'atelier-ram-proxy';
      sprite.renderable = false;
      this.playbackProxySprite = sprite;
      rootContainer.addChildAt(sprite, rootContainer.getChildIndex(layersContainer) + 1);
    } else if (sprite.texture !== texture) {
      sprite.texture = texture;
    }
    sprite.width = canvasWidth;
    sprite.height = canvasHeight;
    sprite.visible = true;
    onStageChange?.();
  }

  public releasePlaybackProxyTexture(texture: Texture, onStageChange?: (() => void) | null): void {
    const sprite = this.playbackProxySprite;
    if (!sprite || sprite.destroyed || sprite.texture !== texture) return;
    sprite.texture = Texture.EMPTY;
    if (sprite.visible) {
      sprite.visible = false;
      onStageChange?.();
    }
  }

  public isPlaybackProxyShown(): boolean {
    return Boolean(
      this.playbackProxySprite && !this.playbackProxySprite.destroyed && this.playbackProxySprite.visible,
    );
  }

  public presentPlaybackProxy(params: {
    layersContainer: Container;
    backgroundGraphic: Container;
    paperVisible: boolean;
  }): (() => void) | null {
    const sprite = this.playbackProxySprite;
    if (!sprite || sprite.destroyed || !sprite.visible) return null;
    sprite.renderable = true;
    const layersWere = params.layersContainer.renderable;
    const paperWas = params.backgroundGraphic.renderable;
    params.layersContainer.renderable = false;
    if (params.paperVisible) params.backgroundGraphic.renderable = false;
    return () => {
      params.layersContainer.renderable = layersWere;
      params.backgroundGraphic.renderable = paperWas;
      sprite.renderable = false;
    };
  }

  public resetOnDestroy(): void {
    this.playbackProxySprite = null;
    this.onionFilters.clear();
  }
}
