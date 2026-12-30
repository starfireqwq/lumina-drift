import { type Container, Matrix, RenderTexture, type Renderer, Sprite } from 'pixi.js';
import type { LayerModel } from '@atelier/shared';
import {
  ColdTileSwapManager,
  isSwappedColdTile,
  type ColdTileSwapLayerSource,
  type ColdTileSwapStats,
  type SwappableColdTile,
  type TileSwapBackend,
} from '../ColdTileDiskSwap';

export type RenderPipelineMode = 'local' | 'multiplayer';
export const MULTIPLAYER_REMOTE_COOLDOWN_MS = 2_500;
// Two RGBA8 targets, at most 16 MiB each. Navigation reuses the lower target.
const MAX_MOBILE_PIXELS = 2048 * 2048;
const MANY_VISIBLE_LAYERS = 24;

// Only flat stacks with no live dependencies qualify. The active layer stays live during
// strokes, but its pixels are part of the signature during full-canvas navigation.
function plainRaster(item: SandwichLayerRef, host: SandwichSyncHost) {
  const d = item.display;
  return item.shown && d.visible && d.parent === host.layersContainer && !item.adjust &&
    item.model.layerType === 'raster' && !item.model.clipToBelow && item.model.blendMode === 'normal' &&
    !item.maskFilters?.size && !d.filters?.length && !d.x && !d.y && !d.rotation &&
    !d.skew.x && !d.skew.y && d.scale.x === 1 && d.scale.y === 1 && !d.pivot.x && !d.pivot.y;
}

function captureRaster(item: SandwichLayerRef) {
  return { item, version: item.version, revision: item.stackRevision, alpha: item.display.alpha,
    z: item.display.zIndex, texture: item.rt ? item.sprite.texture : null, tiles: item.gpu?.size ?? 0,
    cpu: item.cpu?.size ?? 0, cold: item.coldTiles.size, children: item.display.children.length };
}

// Grouping two fractional-alpha draws at one pixel changes RGBA8 rounding. Test
// overlap conservatively by tile, independently on each side of the active layer.
function alphaGuard(host: SandwichSyncHost) {
  const fractional = new Set<string>();
  return (item: SandwichLayerRef) => {
    if (item.display.alpha !== 1 || item.display.filters?.length || item.rt) return false;
    const cold = item.gpu ? item.coldTiles : item.cpu ?? item.coldTiles;
    if (cold.size && !host.hasCompletePreview?.(item.model.id)) return false;
    for (const key of cold.keys()) {
      if (fractional.has(key)) return false;
      fractional.add(key);
    }
    if (item.gpu) for (const [key, tile] of item.gpu) {
      if (tile.sprite && (!(tile.sprite instanceof Sprite) || tile.sprite.alpha !== 1)) return false;
      if (!tile.mixedAlpha) continue;
      if (fractional.has(key)) return false;
      fractional.add(key);
    }
    return true;
  };
}

export interface StackCacheState {
  activeId: string | null;
  belowIds: string[];
  aboveIds: string[];
  belowSig: string;
  aboveSig: string;
  viewKey: string;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  lastUsedMs: number;
  hits: number;
  rebuilds: number;
}

export interface SandwichLayerRef {
  model: LayerModel;
  display: Container;
  sprite: Sprite;
  rt: RenderTexture | null;
  gpu: Map<string, { remoteActiveUntilMs?: number; sprite?: Sprite; mixedAlpha?: boolean }> | null;
  cpu: Map<string, SwappableColdTile> | null;
  coldTiles: Map<string, SwappableColdTile>;
  shown: boolean;
  adjust: unknown;
  ppClean: boolean;
  version: number;
  stackRevision: number;
  maskFilters?: Map<string, unknown> | null;
}

// The cache sprites flank the live container, so only its outer runs can move.
export function findCacheableSandwichRuns<T extends SandwichLayerRef>(
  below: readonly T[],
  above: readonly T[],
  canBake: (item: T, side: 'below' | 'above') => boolean,
  options?: { activeClipToBelow?: boolean; allowAbove?: boolean },
): { belowRun: T[]; aboveRun: T[] } {
  let end = 0;
  if (!below[0]?.model.clipToBelow) {
    while (end < below.length && canBake(below[end], 'below')) end++;
    // Keep the entire base and clip chain live if any child stays live.
    while (end > 0 && (end === below.length ? options?.activeClipToBelow : below[end].model.clipToBelow)) end--;
  }
  let start = above.length;
  if (options?.allowAbove !== false) {
    while (start > 0 && canBake(above[start - 1], 'above')) start--;
    while (start < above.length && above[start].model.clipToBelow) start++;
  }
  return {
    belowRun: end >= 2 ? below.slice(0, end) : [],
    aboveRun: above.length - start >= 2 ? above.slice(start) : [],
  };
}

export interface SandwichSyncHost {
  readonly renderer: Renderer;
  readonly rootContainer: Container;
  readonly layersContainer: Container;
  readonly previewContainer: Container;
  readonly backgroundGraphic: Container;
  readonly paperCheckerGraphic: Container | null;
  readonly layersMap: ReadonlyMap<string, SandwichLayerRef>;
  readonly activeId: string | null;
  readonly destroyed: boolean;
  readonly wrapAroundEnabled: boolean;
  readonly stackCacheSuspended: number;
  readonly adjustmentCount: number;
  readonly hasFilterOverlay: boolean;
  readonly hasIsolatedGroups: boolean;
  readonly isConstrainedDevice: boolean;
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly drawing?: boolean;
  readonly infinite?: boolean;
  readonly wideColor?: boolean;
  hasCompletePreview?(id: string): boolean;
  readonly maxTextureSize: number;
  readonly magFilter: string;
  readonly lastBgColor: string;
  readonly paperVisible: boolean;
  readonly stackFilterRevision: number;
  isContextLost(): boolean;
  onStageChange(): void;
}

export interface OffscreenEvictionCandidate<TItem, TTile> {
  item: TItem;
  key: string;
  tile: TTile;
  lastSeen: number;
  clean: boolean;
  remoteProtected: boolean;
}

/**
 * Pure LRU ordering for offscreen GPU tile eviction:
 * non-protected tiles first (preserving multiplayer remote-active tile quota),
 * then clean tiles (zero GPU readPixels stall) before dirty tiles, both oldest-first.
 */
export function sortOffscreenEvictionCandidates<TItem, TTile>(
  candidates: OffscreenEvictionCandidate<TItem, TTile>[],
): OffscreenEvictionCandidate<TItem, TTile>[] {
  return candidates.sort((a, b) => {
    if (a.remoteProtected !== b.remoteProtected) return a.remoteProtected ? 1 : -1;
    if (a.clean !== b.clean) return a.clean ? -1 : 1;
    return a.lastSeen - b.lastSeen;
  });
}

export class SandwichCacheController {
  private belowCacheRT: RenderTexture | null = null;
  private belowCacheSprite: Sprite | null = null;
  private aboveCacheRT: RenderTexture | null = null;
  private aboveCacheSprite: Sprite | null = null;
  private stackHidden: Container[] = [];
  private stackFailedViewKey = '';
  private stackBelowSharp = false;
  private stackAboveSharp = false;
  private stackCache: StackCacheState = {
    activeId: null,
    belowIds: [],
    aboveIds: [],
    belowSig: '',
    aboveSig: '',
    viewKey: '',
    width: 0,
    height: 0,
    scaleX: 1,
    scaleY: 1,
    lastUsedMs: 0,
    hits: 0,
    rebuilds: 0,
  };

  private renderPipelineMode: RenderPipelineMode;
  private sandwichCacheEnabled = true;
  private remoteActiveTileQuota: number;
  private lastRemoteActivityAt = 0;
  private remoteActiveLayerIds = new Map<string, number>();

  private navigationDraftEnabled = false;
  private visibleLayerCount = 0;
  private navigationComposite = false;
  private readonly emptyDisplays = new Set<Container>();
  private flatStack: ReturnType<typeof captureRaster>[] | null = null;
  private flatSampling = '';
  private navigationDraftActive = false;
  private navigationDraftIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private navigationDraftActivations = 0;

  private coldTileSwap: ColdTileSwapManager;

  constructor(options: {
    renderPipelineMode: RenderPipelineMode;
    remoteActiveTileQuota: number;
    coldTileRamBudgetBytes: number;
    coldTileSwapBackend?: TileSwapBackend;
  }) {
    this.renderPipelineMode = options.renderPipelineMode;
    this.remoteActiveTileQuota = options.remoteActiveTileQuota;
    this.coldTileSwap = new ColdTileSwapManager({
      ramBudgetBytes: options.coldTileRamBudgetBytes,
      ...(options.coldTileSwapBackend ? { backend: options.coldTileSwapBackend } : {}),
    });
  }

  public getOverlaySprites(): Array<Sprite | null> {
    return [this.belowCacheSprite, this.aboveCacheSprite];
  }

  public getStackHidden(): readonly Container[] {
    return this.stackHidden;
  }

  public getColdTileSwap(): ColdTileSwapManager {
    return this.coldTileSwap;
  }

  public getRemoteActiveTileQuota(): number {
    return this.remoteActiveTileQuota;
  }

  public setRemoteActiveTileQuota(quota: number): void {
    this.remoteActiveTileQuota = quota;
  }

  public deactivate(): void {
    this.flatStack = null;
    for (const display of this.emptyDisplays) display.renderable = true;
    this.emptyDisplays.clear();
    for (const display of this.stackHidden) display.renderable = true;
    this.stackHidden.length = 0;
    if (this.belowCacheSprite) this.belowCacheSprite.visible = false;
    if (this.aboveCacheSprite) this.aboveCacheSprite.visible = false;
    this.stackCache.activeId = null;
  }

  public release(contextLost: boolean): void {
    this.deactivate();
    if (contextLost) {
      try {
        this.belowCacheSprite?.destroy();
      } catch {
        // ignore lost context errors
      }
      try {
        this.aboveCacheSprite?.destroy();
      } catch {
        // ignore lost context errors
      }
    } else {
      this.belowCacheSprite?.destroy();
      this.aboveCacheSprite?.destroy();
      this.belowCacheRT?.destroy(true);
      this.aboveCacheRT?.destroy(true);
    }
    this.belowCacheSprite = this.aboveCacheSprite = null;
    this.belowCacheRT = this.aboveCacheRT = null;
    this.stackCache.belowSig = this.stackCache.aboveSig = '';
  }

  public releaseIfIdle(now: number, idleMs: number, contextLost: boolean): void {
    if ((this.belowCacheRT || this.aboveCacheRT) && now - this.stackCache.lastUsedMs > idleMs) {
      this.release(contextLost);
    }
  }

  public getStats() {
    const cachedBelowCount = this.belowCacheSprite?.visible ? this.stackCache.belowIds.length : 0;
    const cachedAboveCount = this.aboveCacheSprite?.visible ? this.stackCache.aboveIds.length : 0;
    return {
      active: cachedBelowCount + cachedAboveCount > 0,
      cachedBelowCount,
      cachedAboveCount,
      belowRunCount: this.stackCache.belowIds.length,
      aboveRunCount: this.stackCache.aboveIds.length,
      hits: this.stackCache.hits,
      rebuilds: this.stackCache.rebuilds,
      mode: this.renderPipelineMode,
      enabled: this.sandwichCacheEnabled,
      width: this.stackCache.width,
      height: this.stackCache.height,
    };
  }

  public setRenderPipelineMode(mode: RenderPipelineMode): void {
    if (this.renderPipelineMode === mode) return;
    this.renderPipelineMode = mode;
    if (mode === 'multiplayer') this.deactivate();
  }

  public getRenderPipelineMode(): RenderPipelineMode {
    return this.renderPipelineMode;
  }

  public setSandwichCacheEnabled(enabled: boolean): void {
    this.sandwichCacheEnabled = Boolean(enabled);
    if (!this.sandwichCacheEnabled) this.deactivate();
  }

  public markRemoteActivity(
    layerId: string,
    item: SandwichLayerRef | undefined,
    tiles?: ReadonlyArray<{ col: number; row: number }>,
    keyOf?: (col: number, row: number) => string,
  ): void {
    const now = performance.now();
    const ttl = 8000;
    this.lastRemoteActivityAt = now;
    this.remoteActiveLayerIds.set(layerId, now + ttl);
    if (this.renderPipelineMode === 'multiplayer') {
      this.deactivate();
    }
    if (tiles?.length && item?.gpu && keyOf) {
      for (const t of tiles) {
        const g = item.gpu.get(keyOf(t.col, t.row));
        if (g) g.remoteActiveUntilMs = now + ttl;
      }
    }
  }

  public pruneExpiredRemoteLayers(now = performance.now()): void {
    for (const [lid, exp] of this.remoteActiveLayerIds) {
      if (exp <= now) this.remoteActiveLayerIds.delete(lid);
    }
  }

  public isLayerRemoteActive(layerId: string): boolean {
    return this.remoteActiveLayerIds.has(layerId);
  }

  public setVisibleLayerCount(count: number) {
    this.visibleLayerCount = count;
  }

  public isLargeCanvasForNavigationDraft(canvasWidth: number, canvasHeight: number): boolean {
    return canvasWidth * canvasHeight >= 16_000_000 || this.visibleLayerCount >= MANY_VISIBLE_LAYERS;
  }

  public setNavigationDraftEnabled(
    enabled: boolean,
    canvasWidth: number,
    canvasHeight: number,
    isActivelyDrawing: boolean,
    onSnapBack: () => void,
  ): void {
    this.navigationDraftEnabled = Boolean(enabled);
    if (!this.navigationDraftEnabled) {
      this.setNavigationDraftActive(false, canvasWidth, canvasHeight, isActivelyDrawing, onSnapBack);
    }
  }

  public isNavigationDraftEnabled(): boolean {
    return this.navigationDraftEnabled;
  }

  public isNavigationDraftActiveRaw(): boolean {
    return this.navigationDraftActive || this.navigationComposite;
  }

  public isNavigationDraftActive(
    canvasWidth: number,
    canvasHeight: number,
    isActivelyDrawing: boolean,
  ): boolean {
    return (
      this.navigationDraftEnabled &&
      this.navigationDraftActive &&
      this.isLargeCanvasForNavigationDraft(canvasWidth, canvasHeight) &&
      !isActivelyDrawing
    );
  }

  public setNavigationDraftActive(
    active: boolean,
    canvasWidth: number,
    canvasHeight: number,
    isActivelyDrawing: boolean,
    onSnapBack: () => void,
  ): void {
    if (this.navigationDraftIdleTimer !== null) {
      clearTimeout(this.navigationDraftIdleTimer);
      this.navigationDraftIdleTimer = null;
    }
    const next =
      Boolean(active) &&
      this.navigationDraftEnabled &&
      this.isLargeCanvasForNavigationDraft(canvasWidth, canvasHeight) &&
      !isActivelyDrawing;
    const wasComposite = this.navigationComposite;
    this.navigationComposite = false;
    if (this.navigationDraftActive === next && !wasComposite) return;
    this.navigationDraftActive = next;
    if (next) {
      this.navigationDraftActivations++;
    } else {
      onSnapBack();
    }
  }

  public pulseNavigationDraft(
    idleMs: number,
    canvasWidth: number,
    canvasHeight: number,
    isActivelyDrawing: () => boolean,
    onSnapBack: () => void,
  ): void {
    // A full-resolution composite does not require opting into reduced-detail mips.
    const composite = this.renderPipelineMode === 'local' && this.visibleLayerCount >= MANY_VISIBLE_LAYERS &&
      canvasWidth * canvasHeight <= MAX_MOBILE_PIXELS;
    if ((!this.navigationDraftEnabled && !composite) ||
      !this.isLargeCanvasForNavigationDraft(canvasWidth, canvasHeight) || isActivelyDrawing()) {
      if (this.isNavigationDraftActiveRaw()) {
        this.setNavigationDraftActive(false, canvasWidth, canvasHeight, isActivelyDrawing(), onSnapBack);
      }
      return;
    }
    this.navigationComposite = composite;
    if (this.navigationDraftEnabled && !this.navigationDraftActive) {
      this.navigationDraftActive = true;
      this.navigationDraftActivations++;
    }
    if (this.navigationDraftIdleTimer !== null) clearTimeout(this.navigationDraftIdleTimer);
    this.navigationDraftIdleTimer = setTimeout(() => {
      this.navigationDraftIdleTimer = null;
      this.setNavigationDraftActive(false, canvasWidth, canvasHeight, isActivelyDrawing(), onSnapBack);
    }, Math.max(40, idleMs));
  }

  public clearNavigationDraftTimer(): void {
    this.navigationComposite = false;
    if (this.navigationDraftIdleTimer !== null) clearTimeout(this.navigationDraftIdleTimer);
    this.navigationDraftIdleTimer = null;
    this.navigationDraftActive = false;
  }

  public getRenderPipelineStats(
    layersMap: ReadonlyMap<string, SandwichLayerRef>,
    canvasWidth: number,
    canvasHeight: number,
    isActivelyDrawing: boolean,
  ) {
    const now = performance.now();
    let protectedRemoteTiles = 0;
    for (const item of layersMap.values()) {
      for (const t of item.gpu?.values() ?? []) {
        if ((t.remoteActiveUntilMs ?? 0) > now) protectedRemoteTiles++;
      }
    }
    return {
      mode: this.renderPipelineMode,
      sandwichCache: this.getStats(),
      remoteActiveTileQuota: this.remoteActiveTileQuota,
      protectedRemoteTiles,
      lastRemoteActivityAt: this.lastRemoteActivityAt,
      navigationDraftEnabled: this.navigationDraftEnabled,
      navigationDraftActive: this.isNavigationDraftActive(canvasWidth, canvasHeight, isActivelyDrawing),
      navigationDraftActivations: this.navigationDraftActivations,
    };
  }

  private segmentSignature(
    items: readonly SandwichLayerRef[],
    layersMap: ReadonlyMap<string, SandwichLayerRef>,
    stackFilterRevision: number,
  ): string {
    return JSON.stringify(
      items.map((item) => {
        const d = item.display;
        const masks = Array.from(item.maskFilters?.keys() ?? [], (key) => {
          const dependency = layersMap.get(key.slice(key.indexOf(':') + 1));
          return [key, dependency?.version, dependency?.stackRevision, dependency?.sprite.texture.uid];
        });
        return [
          item.model.id,
          item.version,
          item.stackRevision,
          d.alpha,
          item.model.blendMode,
          item.model.clipToBelow,
          d.visible,
          item.rt ? item.sprite.texture.uid : 0,
          item.gpu?.size ?? 0,
          d.x,
          d.y,
          d.scale.x,
          d.scale.y,
          d.rotation,
          d.skew.x,
          d.skew.y,
          d.filters?.length ? stackFilterRevision : 0,
          masks,
        ];
      }),
    );
  }

  private unchangedFlatStack(host: SandwichSyncHost, navigation: boolean, sampling: string): boolean {
    const snapshot = this.flatStack;
    if (!snapshot || snapshot.length !== host.layersMap.size || sampling !== this.flatSampling ||
        this.stackCache.activeId !== host.activeId) return false;
    let index = 0;
    for (const item of host.layersMap.values()) {
      const prev = snapshot[index++];
      if (prev.item !== item || !plainRaster(item, host) || prev.z !== item.display.zIndex) return false;
      if (!navigation && item.model.id === host.activeId) continue;
      if (prev.version !== item.version || prev.revision !== item.stackRevision || prev.alpha !== item.display.alpha ||
          (item.rt && !item.ppClean) || prev.texture !== (item.rt ? item.sprite.texture : null) ||
          prev.tiles !== (item.gpu?.size ?? 0) || prev.cpu !== (item.cpu?.size ?? 0) ||
          prev.cold !== item.coldTiles.size || prev.children !== item.display.children.length) return false;
    }
    return true;
  }

  public sync(host: SandwichSyncHost, useMips: boolean, fastMip: boolean): void {
    const active = host.activeId ? host.layersMap.get(host.activeId) : undefined;
    const multiplayerBypass =
      this.renderPipelineMode === 'multiplayer' &&
      performance.now() - this.lastRemoteActivityAt < MULTIPLAYER_REMOTE_COOLDOWN_MS;
    if (
      !this.sandwichCacheEnabled ||
      multiplayerBypass ||
      host.destroyed ||
      host.isContextLost() ||
      host.wrapAroundEnabled ||
      host.stackCacheSuspended ||
      host.adjustmentCount ||
      host.hasFilterOverlay ||
      host.hasIsolatedGroups ||
      !active?.shown ||
      active.adjust ||
      active.display.parent !== host.layersContainer ||
      host.rootContainer.getGlobalAlpha() !== 1 ||
      host.rootContainer.getGlobalTint() !== 0xffffff
    ) {
      return this.deactivate();
    }

    const { width: screenW, height: screenH } = host.renderer.screen;
    const resolution = host.renderer.resolution;
    const viewportW = Math.max(1, Math.round(screenW * resolution));
    const viewportH = Math.max(1, Math.round(screenH * resolution));
    const cw = host.canvasWidth ?? 0, ch = host.canvasHeight ?? 0;
    const bounded = this.renderPipelineMode === 'local' && !host.infinite && !host.wideColor &&
      cw > 0 && ch > 0 && cw * ch <= MAX_MOBILE_PIXELS;
    const world = host.rootContainer.getGlobalTransform();
    const { a, b, c, d, tx, ty } = world;
    if (!screenW || !screenH || !Number.isFinite(a * d - b * c) || a * d === b * c) return this.deactivate();
    const viewportKey = `${a},${b},${c},${d},${tx},${ty}:${screenW},${screenH},${resolution}`;
    const canvasKey = `canvas:${cw},${ch}`;
    const moving = this.navigationComposite && bounded && host.isConstrainedDevice && !host.drawing &&
      cw <= host.maxTextureSize && ch <= host.maxTextureSize;
    const cache = this.stackCache;
    const sampleKey = `${moving ? canvasKey : viewportKey}:${useMips}:${host.magFilter}:${host.stackFilterRevision}`;
    if (bounded && host.isConstrainedDevice && this.flatStack &&
        (!useMips || fastMip || (this.stackBelowSharp && this.stackAboveSharp)) &&
        this.unchangedFlatStack(host, moving, sampleKey)) {
      cache.hits++;
      cache.lastUsedMs = performance.now();
      return;
    }
    this.flatStack = null;
    const visible: SandwichLayerRef[] = [];
    for (const item of host.layersMap.values()) {
      if (item.shown && item.display.visible && !item.adjust && item.display.parent === host.layersContainer) visible.push(item);
    }
    this.visibleLayerCount = visible.length;
    const minLayerCount = this.renderPipelineMode === 'local' ? 4 : 5;
    if (visible.length < minLayerCount) return this.deactivate();
    visible.sort((a, b) => a.display.zIndex - b.display.zIndex);
    const empty: Container[] = [];
    const layers = visible.filter((item, i) => {
      if (item !== active && item.model.layerType === 'raster' && !item.model.clipToBelow &&
          !visible[i + 1]?.model.clipToBelow && !item.rt && !item.gpu?.size && !item.cpu?.size &&
          !item.coldTiles.size && !item.maskFilters?.size && !item.display.filters?.length &&
          !item.display.children.length && !item.model.meta?.text && !item.model.meta?.scene3d && !item.model.meta?.live) {
        empty.push(item.display);
        return false;
      }
      return true;
    });
    if (this.emptyDisplays.size !== empty.length || empty.some(d => !this.emptyDisplays.has(d))) this.deactivate();
    const cullEmpty = () => {
      for (const d of empty) if (d.renderable) {
        d.renderable = false;
        this.emptyDisplays.add(d);
      }
    };
    const index = layers.indexOf(active);
    if (index < 0) return this.deactivate();
    const canBake = (item: SandwichLayerRef) =>
      (!item.rt || item.ppClean) && item.model.blendMode === 'normal' && !item.model.clipToBelow &&
      !item.maskFilters?.size && item.model.layerType !== 'mask';
    const guard = host.isConstrainedDevice && bounded && visible.length >= 16;
    const navigation = moving && layers.length >= MANY_VISIBLE_LAYERS &&
      layers.every(item => canBake(item) && plainRaster(item, host)) && layers.every(alphaGuard(host));
    const below = navigation ? layers : layers.slice(0, index);
    const above = navigation ? [] : layers.slice(index + 1);
    const safe = guard && !navigation ? { below: alphaGuard(host), above: alphaGuard(host) } : null;
    const eligible = (item: SandwichLayerRef, side: 'below' | 'above') => canBake(item) && (!safe || safe[side](item));
    const { belowRun, aboveRun } = findCacheableSandwichRuns(below, above, eligible, {
      activeClipToBelow: active.model.clipToBelow,
      allowAbove: !host.isConstrainedDevice || (bounded && layers.length >= 16 && viewportW * viewportH <= MAX_MOBILE_PIXELS),
    });
    const hasBelow = belowRun.length > 0;
    const hasAbove = aboveRun.length > 0;
    if (!hasBelow && !hasAbove) {
      if (this.stackHidden.length) this.deactivate();
      return cullEmpty();
    }

    const viewKey = navigation ? canvasKey : viewportKey;
    if (viewKey === this.stackFailedViewKey) return this.deactivate();
    if (viewKey !== cache.viewKey) {
      cache.viewKey = viewKey;
      this.deactivate();
      if (!navigation) {
        host.onStageChange();
        return;
      }
    }

    const width = navigation ? cw : viewportW;
    const height = navigation ? ch : viewportH;
    if (!Number.isFinite(width * height) || width > host.maxTextureSize || height > host.maxTextureSize ||
        (host.isConstrainedDevice && width * height > MAX_MOBILE_PIXELS)) {
      return this.release(host.isContextLost());
    }
    if (width !== cache.width || height !== cache.height) this.release(host.isContextLost());
    cache.width = width;
    cache.height = height;
    cache.scaleX = width / screenW;
    cache.scaleY = height / screenH;

    const sampling = `${viewKey}:${useMips}:${host.magFilter}`;
    const belowSig = hasBelow
      ? `${sampling}:${this.segmentSignature(belowRun, host.layersMap, host.stackFilterRevision)}`
      : '';
    const aboveSig = hasAbove
      ? `${sampling}:${this.segmentSignature(aboveRun, host.layersMap, host.stackFilterRevision)}`
      : '';
    const rebuildBelow =
      hasBelow && (cache.belowSig !== belowSig || (useMips && !fastMip && !this.stackBelowSharp));
    const rebuildAbove =
      hasAbove && (cache.aboveSig !== aboveSig || (useMips && !fastMip && !this.stackAboveSharp));
    if (
      rebuildBelow ||
      rebuildAbove ||
      cache.activeId !== host.activeId ||
      hasBelow !== !!this.belowCacheSprite?.visible ||
      hasAbove !== !!this.aboveCacheSprite?.visible
    ) {
      this.deactivate();
      const transform = navigation ? new Matrix() : world.clone().scale(cache.scaleX, cache.scaleY);
      try {
        if (rebuildBelow) {
          this.bakeSegment(host, belowRun, true, transform, navigation);
          this.stackBelowSharp = !fastMip;
        }
        if (rebuildAbove) {
          this.bakeSegment(host, aboveRun, false, transform);
          this.stackAboveSharp = !fastMip;
        }
      } catch (error) {
        this.stackFailedViewKey = viewKey;
        this.release(host.isContextLost());
        console.warn('[LayerManager] Viewport stack cache failed:', error);
        return;
      }

      const hide = (display: Container) => {
        if (!display.renderable) return;
        display.renderable = false;
        this.stackHidden.push(display);
      };
      if (hasBelow) {
        // Keep backgroundGraphic & paperCheckerGraphic permanently renderable beneath belowCacheSprite
        // so paper background can never flash or disappear across zoom/cache transitions.
        for (const item of belowRun) hide(item.display);
        this.belowCacheSprite!.visible = true;
      }
      if (hasAbove) {
        for (const item of aboveRun) hide(item.display);
        this.aboveCacheSprite!.visible = true;
      }
      cache.activeId = host.activeId;
      cache.belowIds = belowRun.map((item) => item.model.id);
      cache.aboveIds = aboveRun.map((item) => item.model.id);
      cache.belowSig = belowSig;
      cache.aboveSig = aboveSig;
    }
    cullEmpty();
    if (bounded && host.isConstrainedDevice && moving === navigation && layers.length >= 16 &&
        layers.length === host.layersMap.size && layers.every(item => plainRaster(item, host))) {
      this.flatStack = Array.from(host.layersMap.values(), captureRaster);
      this.flatSampling = sampleKey;
    }
    if (!rebuildBelow && !rebuildAbove) cache.hits++;
    cache.lastUsedMs = performance.now();
  }

  private bakeSegment(
    host: SandwichSyncHost,
    items: readonly SandwichLayerRef[],
    below: boolean,
    transform: Matrix,
    fullCanvas = false,
  ): void {
    let rt = below ? this.belowCacheRT : this.aboveCacheRT;
    let sprite = below ? this.belowCacheSprite : this.aboveCacheSprite;
    if (!rt || !sprite) {
      rt = RenderTexture.create({ width: this.stackCache.width, height: this.stackCache.height, resolution: 1 });
      sprite = new Sprite(rt);
      sprite.eventMode = 'none';
      sprite.visible = false;
      host.rootContainer.addChildAt(
        sprite,
        host.rootContainer.getChildIndex(host.layersContainer) + (below ? 0 : 1),
      );
      if (below) {
        this.belowCacheRT = rt;
        this.belowCacheSprite = sprite;
      } else {
        this.aboveCacheRT = rt;
        this.aboveCacheSprite = sprite;
      }
    }
    const members = new Set(items.map((item) => item.display));
    const excluded = host.layersContainer.children.filter((display) => !members.has(display) && display.renderable);
    for (const display of excluded) display.renderable = false;
    const culled: Sprite[] = [];
    try {
      // A navigation texture outlives the viewport it was built in. Include offscreen
      // warm tiles without touching the paper, checker, cold storage or masks.
      if (fullCanvas) for (const item of items) {
        if (!item.gpu) continue;
        for (const { sprite } of item.gpu.values()) if (sprite && !sprite.visible) {
          culled.push(sprite);
          sprite.visible = true;
        }
      }
      // Render layersContainer directly instead of rootContainer so we never force a nested
      // RenderGroup on rootContainer and always keep paper background/checker independent.
      host.renderer.render({
        container: host.layersContainer,
        target: rt,
        clear: true,
        clearColor: [0, 0, 0, 0],
        transform,
      });
      sprite.setFromMatrix(transform.clone().invert());
      rt.source.scaleMode = fullCanvas && host.magFilter === 'nearest' ? 'nearest' : 'linear';
      this.stackCache.rebuilds++;
    } finally {
      for (const tile of culled) tile.visible = false;
      for (const display of excluded) display.renderable = true;
    }
  }

  // ── Cold-tile disk swap coordination ─────────────────────────────────────────

  public setColdTileSwapBudget(ramBudgetBytes: number): void {
    this.coldTileSwap.setRamBudgetBytes(ramBudgetBytes);
  }

  public setColdTileSwapBackendForTesting(backend: TileSwapBackend, ramBudgetBytes?: number): void {
    void this.coldTileSwap.dispose();
    this.coldTileSwap = new ColdTileSwapManager({
      backend,
      ramBudgetBytes: ramBudgetBytes ?? this.coldTileSwap.budgetBytes,
    });
  }

  public getColdTileSwapStats(): ColdTileSwapStats {
    return this.coldTileSwap.getStats();
  }

  public async enforceColdTileRamBudget(
    layers: Iterable<SandwichLayerRef>,
    isProtected: (item: SandwichLayerRef) => boolean,
    force = false,
  ): Promise<number> {
    const sources: ColdTileSwapLayerSource[] = [];
    for (const item of layers) {
      if ((!item.cpu || item.cpu.size === 0) && item.coldTiles.size === 0) continue;
      sources.push({
        layerId: item.model.id,
        version: item.version,
        protected: isProtected(item),
        maps: [item.cpu, item.coldTiles],
      });
    }
    return this.coldTileSwap.enforceBudget(sources, { force });
  }

  public async ensureLayerColdTilesResident(item: SandwichLayerRef | undefined): Promise<number> {
    if (!item) return 0;
    const swapped: SwappableColdTile[] = [];
    for (const t of item.cpu?.values() ?? []) if (isSwappedColdTile(t)) swapped.push(t);
    for (const t of item.coldTiles.values()) if (isSwappedColdTile(t)) swapped.push(t);
    if (!swapped.length) return 0;
    return this.coldTileSwap.restoreTiles(swapped);
  }

  public async disposeSwap(): Promise<void> {
    await this.coldTileSwap.dispose();
  }
}
