import { CanvasSource, Container, RenderTexture, Renderer, Sprite, Texture } from 'pixi.js';
import { DEFAULT_TILE_SIZE, type StoredTileCompression } from '@atelier/shared';
import { computeProportionalThumbSize } from './layerThumb';
import { hasCommitWorkers, sampleTiles } from './commitWorkers';
import { composeTileSample, paintTileSample, tileSampleBounds, type TileSample, type TileSampleView } from './tileSample';

const TS = DEFAULT_TILE_SIZE;
const LOCAL_THUMB_INTERVAL_MS = 20;
const REMOTE_THUMB_INTERVAL_MS = 6000;

export function computeThumbDrainDelayMs(options: {
  local: boolean;
  activelyDrawing: boolean;
  msSinceLastDraw: number;
  msSinceLastInteraction: number;
  pendingReads: number;
  hasActiveBackup: boolean;
  msSinceLastRemoteThumb: number;
  defaultLocalDelayMs: number;
  defaultRemoteIntervalMs: number;
}): number | null {
  if (options.activelyDrawing) return options.local ? 120 : 600;
  if (options.local) {
    return options.msSinceLastDraw < 180 || options.pendingReads > 0
      ? Math.max(options.defaultLocalDelayMs, 120) : null;
  }
  if (options.msSinceLastDraw < 1000 || options.msSinceLastInteraction < 900 ||
      options.pendingReads > 0 || options.hasActiveBackup) return 600;
  const remaining = options.defaultRemoteIntervalMs - options.msSinceLastRemoteThumb;
  return remaining > 0 ? remaining : null;
}

export type ThumbSize = ReturnType<typeof computeProportionalThumbSize>;
export type ThumbVersion = ThumbSize & { version: number };

export interface ThumbnailCpuTile {
  data: Uint8Array;
  compression: StoredTileCompression;
  w: number;
  h: number;
}

export interface ThumbnailGpuTile {
  sprite: Sprite;
}

export interface ThumbnailTilePreview {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export interface ThumbnailLayerItem {
  rt: RenderTexture | null;
  gpu: Map<string, ThumbnailGpuTile> | null;
  cpu: Map<string, ThumbnailCpuTile> | null;
  coldTiles: Map<string, ThumbnailCpuTile>;
  bak: Map<string, unknown> | null;
  adjust: unknown | null;
  version: number;
  thumb: (ThumbVersion & { url: string }) | null;
  thumbPending: ThumbVersion | null;
}

export type AsyncTileReader = (
  tex: RenderTexture,
  rects: { x: number; y: number; w: number; h: number }[],
) => Promise<Uint8Array[]>;

export interface LayerThumbnailHost {
  getCanvasSize(): { width: number; height: number };
  getLayersMap(): ReadonlyMap<string, ThumbnailLayerItem>;
  getActiveLayerId?(): string | null;
  getRenderer(): Renderer;
  getReader(): AsyncTileReader | null;
  decodeTile(tile: ThumbnailCpuTile, scratch?: Uint8Array): Uint8Array | null;
  getScratchBuffer(): Uint8Array;
  isDestroyed(): boolean;
  isContextLost(): boolean;
  isActivelyDrawing(windowMs?: number): boolean;
  getActivityTimestamps(): { lastLocalDrawAt: number; lastInteractionAt: number };
  getPendingReadCount(): number;
  isHydrating?(): boolean;
  hasHydrateBudget?(): boolean;
  /** The canvas is still filling in low-resolution layers: it goes first */
  isLoadingPreviews?(): boolean;
  /** The layer's stored tiles already shrunk to a canvas-shaped picture, when all of them are in it */
  getColdPicture?(item: ThumbnailLayerItem): HTMLCanvasElement | null;
  emitThumbnail(layerId: string, url: string): void;
  /** Brings tiles kept on disk back into memory before they are read */
  restoreColdTiles?(tiles: ThumbnailCpuTile[]): Promise<unknown>;
}

/**
 * Asynchronous layer thumbnail scheduling, Blob URL lifecycle management, CPU 2D tile
 * rasterization, and WebGL downsampling extracted from `LayerManager`.
 */
export class LayerThumbnailService {
  private readonly thumbQueue = new Map<string, ThumbSize & { local: boolean; inPanel: boolean }>();
  private thumbTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbTimerLocal = false;
  private thumbIdle: number | null = null;
  private lastRemoteThumbExtractAt = -Infinity;
  private readonly thumbBlobUrls = new Set<string>();
  private thumbsPaused = false;
  private thumbRT: RenderTexture | null = null;
  /** One layer's stored tiles are read at a time: thumbnails never fill the workers strokes need */
  private samplingCold = false;
  private drainingLargeStack = false;

  /** Layers shown larger somewhere (tall timeline rows): every request for them is answered at that size */
  private readonly wantedSide = new Map<string, number>();

  constructor(private readonly host: LayerThumbnailHost) {}

  public wantThumbnail(layerId: string, side: number): string | null {
    if (side > 64) this.wantedSide.set(layerId, side);
    else if (!this.wantedSide.delete(layerId)) return null;
    return this.getLayerThumbnail(layerId, side);
  }

  public getLayerThumbnail(layerId: string, maxSide = 64, fromRemote = false, inPanel = false): string | null {
    if (this.host.isContextLost()) return null;
    const item = this.host.getLayersMap().get(layerId);
    // Adjustment layers have no pixels: the layer panel shows their kind's icon
    if (!item || item.adjust) return null;
    const { width: canvasWidth, height: canvasHeight } = this.host.getCanvasSize();
    const size = computeProportionalThumbSize(canvasWidth, canvasHeight, Math.max(maxSide, this.wantedSide.get(layerId) ?? 0));
    const thumb = item.thumb;
    if (thumb?.version === item.version && thumb.width === size.width && thumb.height === size.height) return thumb.url;
    if (!item.rt && !item.gpu?.size && !item.cpu?.size && !item.coldTiles.size) {
      this.publishThumb(layerId, item, { ...size, version: item.version }, '');
      return null;
    }
    const pending = item.thumbPending;
    if (pending?.version === item.version && pending.width === size.width && pending.height === size.height) {
      return thumb?.url || null;
    }
    const prev = this.thumbQueue.get(layerId);
    // Always render thumbnails asynchronously on the queue so WebSocket/op handlers and active drawing never block
    const local = Boolean(prev?.local || !fromRemote);
    this.thumbQueue.set(layerId, { ...size, local, inPanel: inPanel || Boolean(prev?.inPanel) });
    this.scheduleThumbDrain(local);
    return thumb?.url || null;
  }

  public setThumbnailsPaused(paused: boolean): void {
    this.thumbsPaused = paused;
    if (paused) this.cancelThumbDrain();
    if (!paused && this.thumbQueue.size) this.scheduleThumbDrain(this.hasLocalThumbsQueued());
  }

  private cancelThumbDrain(): void {
    if (this.thumbTimer !== null) clearTimeout(this.thumbTimer);
    if (this.thumbIdle !== null) globalThis.cancelIdleCallback(this.thumbIdle);
    this.thumbTimer = null;
    this.thumbIdle = null;
  }

  public stop(): void {
    this.cancelThumbDrain();
    this.thumbQueue.clear();
  }

  public destroy(contextLost: boolean): void {
    this.stop();
    for (const url of this.thumbBlobUrls) URL.revokeObjectURL(url);
    this.thumbBlobUrls.clear();
    if (contextLost) {
      this.thumbRT = null;
    } else {
      this.thumbRT?.destroy(true);
      this.thumbRT = null;
    }
  }

  private publishThumb(id: string, item: ThumbnailLayerItem, thumb: ThumbVersion, url: string) {
    const old = item.thumb?.url;
    item.thumb = { ...thumb, url };
    this.host.emitThumbnail(id, url);
    if (old && old.startsWith('blob:') && old !== url) {
      setTimeout(() => {
        URL.revokeObjectURL(old);
        this.thumbBlobUrls.delete(old);
      }, 2000);
    }
  }

  private hasLocalThumbsQueued(): boolean {
    for (const entry of this.thumbQueue.values()) if (entry.local) return true;
    return false;
  }

  private scheduleThumbDrain(local: boolean, delay = local ? LOCAL_THUMB_INTERVAL_MS : 0) {
    if (this.drainingLargeStack || this.thumbsPaused || this.host.isDestroyed() || this.host.isContextLost()) return;
    if (this.thumbTimer !== null || this.thumbIdle !== null) {
      if (this.thumbTimerLocal || !local) return;
      this.cancelThumbDrain();
    }
    this.thumbTimerLocal = local;
    if (!local && typeof globalThis.requestIdleCallback === 'function' &&
        typeof globalThis.cancelIdleCallback === 'function') {
      const requestIdle = () => {
        this.thumbTimer = null;
        this.thumbIdle = globalThis.requestIdleCallback(this.drainThumbs, { timeout: 250 });
      };
      if (delay > 0) this.thumbTimer = setTimeout(requestIdle, delay);
      else requestIdle();
    } else {
      this.thumbTimer = setTimeout(this.drainThumbs, delay || LOCAL_THUMB_INTERVAL_MS);
    }
  }

  private drainThumbs = () => {
    this.thumbTimer = null;
    this.thumbIdle = null;
    if (this.host.isDestroyed() || this.host.isContextLost()) return;
    if (this.thumbsPaused) return;
    const now = performance.now();
    const layersMap = this.host.getLayersMap();
    const largeStack = layersMap.size > 48;
    if (largeStack && (this.host.isActivelyDrawing(0) || now - this.host.getActivityTimestamps().lastInteractionAt < 120)) {
      this.scheduleThumbDrain(this.hasLocalThumbsQueued(), 120);
      return;
    }
    const deferCold = Boolean(this.host.isHydrating?.() && this.host.hasHydrateBudget?.());
    const isColdOnly = (id: string) => {
      const it = layersMap.get(id);
      return Boolean(it && !it.rt && !it.gpu?.size && (it.cpu?.size || it.coldTiles.size));
    };
    // Pick a local/active item first so user feedback stays snappy while remote thumbs yield.
    // While progressive hydration is actively moving cold tiles onto the GPU atlas, prefer layers
    // already on the GPU so thumbnails don't CPU-decompress hundreds of cold tiles on the main thread.
    let picked: [string, ThumbSize & { local: boolean; inPanel: boolean }] | undefined;
    let best = -1;
    const active = this.host.getActiveLayerId?.();
    let deferredCold = false;
    const hasCold = (id: string) => {
      const it = layersMap.get(id);
      return Boolean(it && !it.rt && (it.cpu?.size || it.coldTiles.size));
    };
    const coldWaits = this.samplingCold || Boolean(this.host.isLoadingPreviews?.());
    for (const entry of this.thumbQueue) {
      if (coldWaits ? hasCold(entry[0]) : deferCold && isColdOnly(entry[0])) {
        deferredCold = true;
        continue;
      }
      const score = !entry[1].local ? 0 : entry[0] === active ? 3 : entry[1].inPanel ? 2 : 1;
      if (score > best) { picked = entry; best = score; }
      if (score === 3) break;
    }
    if (!picked && deferredCold) {
      this.scheduleThumbDrain(this.hasLocalThumbsQueued(), 120);
      return;
    }
    if (picked) {
      const { local } = picked[1];
      const { lastLocalDrawAt, lastInteractionAt } = this.host.getActivityTimestamps();
      const delay = computeThumbDrainDelayMs({
        local, activelyDrawing: this.host.isActivelyDrawing(0),
        msSinceLastDraw: now - lastLocalDrawAt,
        msSinceLastInteraction: now - lastInteractionAt,
        pendingReads: this.host.getPendingReadCount(),
        hasActiveBackup: !local && [...layersMap.values()].some(l => (l.bak?.size ?? 0) > 0),
        msSinceLastRemoteThumb: now - this.lastRemoteThumbExtractAt,
        defaultLocalDelayMs: LOCAL_THUMB_INTERVAL_MS,
        defaultRemoteIntervalMs: REMOTE_THUMB_INTERVAL_MS,
      });
      if (delay !== null) {
        this.scheduleThumbDrain(local, delay);
        return;
      }
      const [id, size] = picked;
      this.thumbQueue.delete(id);
      const item = this.host.getLayersMap().get(id);
      if (item && (item.thumb?.version !== item.version || item.thumb.width !== size.width || item.thumb.height !== size.height)) {
        if (!size.local) this.lastRemoteThumbExtractAt = now;
        this.drainingLargeStack = largeStack;
        const job = this.generateThumbnail(id, item, { width: size.width, height: size.height, version: item.version });
        if (largeStack) {
          // Let the encoder finish and yield a frame before starting another readback.
          void job.finally(() => {
            this.drainingLargeStack = false;
            if (this.thumbQueue.size) this.scheduleThumbDrain(this.hasLocalThumbsQueued(), 32);
          });
          return;
        }
      }
    }
    if (this.thumbQueue.size) this.scheduleThumbDrain(this.hasLocalThumbsQueued());
  };

  private async generateThumbnail(id: string, item: ThumbnailLayerItem, thumb: ThumbVersion) {
    item.thumbPending = thumb;
    const current = () =>
      !this.host.isDestroyed() &&
      !this.host.isContextLost() &&
      this.host.getLayersMap().get(id) === item &&
      item.thumbPending === thumb &&
      (item.thumb?.version ?? -1) <= thumb.version;
    try {
      const canvas = await this.renderThumbAsync(item, thumb.width, thumb.height, current);
      if (!canvas || !current()) return;
      if (typeof canvas.toBlob === 'function') {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.8));
        if (!blob || !current()) return;
        const url = URL.createObjectURL(blob);
        this.thumbBlobUrls.add(url);
        this.publishThumb(id, item, thumb, url);
      } else {
        const url = canvas.toDataURL('image/webp', 0.8) || canvas.toDataURL('image/png');
        if (url) this.publishThumb(id, item, thumb, url);
      }
    } catch (error) {
      console.warn('[LayerThumbnailService] Thumbnail encoding failed:', error);
    } finally {
      if (item.thumbPending === thumb) item.thumbPending = null;
    }
  }

  public getThumbPlacement(width: number, height: number): { scale: number; x: number; y: number } {
    const { width: canvasWidth, height: canvasHeight } = this.host.getCanvasSize();
    const scale = Math.min(width / canvasWidth, height / canvasHeight);
    return {
      scale,
      x: (width - canvasWidth * scale) / 2,
      y: (height - canvasHeight * scale) / 2,
    };
  }

  public populateThumbContainer(
    item: ThumbnailLayerItem,
    holder: Container,
    temporary: Texture[],
    thumbWidth: number,
    thumbHeight: number,
    coldCanvas?: HTMLCanvasElement | null,
  ) {
    const { scale, x, y } = this.getThumbPlacement(thumbWidth, thumbHeight);
    const scaled = new Container();
    scaled.scale.set(scale);
    scaled.position.set(x, y);
    if (item.rt) {
      scaled.addChild(new Sprite(item.rt));
      holder.addChild(scaled);
      return;
    }
    const cold = item.cpu?.size ? item.cpu : item.coldTiles;
    if (cold.size) {
      const canvas = coldCanvas ?? this.rasterizeCpuTilesToCanvas(cold, thumbWidth, thumbHeight, true);
      if (canvas) {
        const texture = new Texture({ source: new CanvasSource({ resource: canvas }) });
        temporary.push(texture);
        holder.addChild(new Sprite(texture));
      }
    }
    for (const tile of item.gpu?.values() ?? []) {
      const sprite = new Sprite(tile.sprite.texture);
      sprite.position.copyFrom(tile.sprite.position);
      scaled.addChild(sprite);
    }
    holder.addChild(scaled);
  }

  public drawThumb(item: ThumbnailLayerItem, target: RenderTexture, thumbWidth: number, thumbHeight: number, coldCanvas?: HTMLCanvasElement | null) {
    const holder = new Container();
    const temporary: Texture[] = [];
    try {
      this.populateThumbContainer(item, holder, temporary, thumbWidth, thumbHeight, coldCanvas);
      this.host.getRenderer().render({ container: holder, target, clear: true, clearColor: [0, 0, 0, 0] });
    } finally {
      holder.destroy({ children: true });
      temporary.forEach((t) => t.destroy(true));
    }
  }

  /** Pure CPU 2D thumbnail rasterizer for CPU tiles: 0 texImage2D, 0 readPixels */
  public rasterizeCpuTilesToCanvas(
    entries: Iterable<[string, ThumbnailCpuTile]>,
    thumbWidth: number,
    thumbHeight: number,
    fit = false,
  ): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = thumbWidth;
    c.height = thumbHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return c;
    const img = ctx.createImageData(thumbWidth, thumbHeight);
    const placement = fit ? this.getThumbPlacement(thumbWidth, thumbHeight) : null;
    const scratch = this.host.getScratchBuffer();
    for (const [key, t] of entries) {
      const raw = this.host.decodeTile(t, scratch);
      if (!raw) continue;
      const [col, row] = key.split('_').map(Number);
      this.rasterizePreviewTile(img, col, row, t, raw, placement);
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /** The layout of a small canvas picture (see TileSampleView) */
  public sampleView(width: number, height: number, placement: TileSampleView['placement'] = null): TileSampleView {
    const { width: canvasWidth, height: canvasHeight } = this.host.getCanvasSize();
    return { canvasWidth, canvasHeight, width, height, placement };
  }

  public tilePreviewBounds(col: number, row: number, w: number, h: number, width: number, height: number) {
    return tileSampleBounds(this.sampleView(width, height), col, row, w, h);
  }

  public clearTilePreview(preview: ThumbnailTilePreview, col: number, row: number, w: number, h: number): void {
    const { left, top, right, bottom } = this.tilePreviewBounds(
      col,
      row,
      w,
      h,
      preview.canvas.width,
      preview.canvas.height,
    );
    preview.ctx.clearRect(left, top, right - left, bottom - top);
  }

  public rasterizePreviewTile(
    image: ImageData,
    col: number,
    row: number,
    tile: ThumbnailCpuTile,
    raw: Uint8Array,
    placement: { x: number; y: number; scale: number } | null = null,
  ): void {
    const { width, height, data } = image;
    paintTileSample(this.sampleView(width, height, placement), { col, row, w: tile.w, h: tile.h }, raw, data, width);
  }

  private shrinkColdPicture(item: ThumbnailLayerItem, thumbWidth: number, thumbHeight: number): HTMLCanvasElement | null {
    const picture = this.host.getColdPicture?.(item);
    if (!picture) return null;
    const { scale, x, y } = this.getThumbPlacement(thumbWidth, thumbHeight);
    const { width, height } = this.host.getCanvasSize();
    if (picture.width < width * scale) return null;
    const canvas = document.createElement('canvas');
    canvas.width = thumbWidth;
    canvas.height = thumbHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture, x, y, width * scale, height * scale);
    return canvas;
  }

  /**
   * The layer's stored tiles as a thumbnail-sized picture, decoded off the main thread. Tiles that
   * moved to or from the GPU meanwhile are caught up with, so each one is drawn exactly once.
   */
  private async sampleColdTiles(item: ThumbnailLayerItem, thumbWidth: number, thumbHeight: number, current: () => boolean): Promise<HTMLCanvasElement | null> {
    const view = this.sampleView(thumbWidth, thumbHeight, this.getThumbPlacement(thumbWidth, thumbHeight));
    const done = new Map<ThumbnailCpuTile, TileSample | null>();
    const coldNow = () => (item.cpu?.size ? item.cpu : item.coldTiles);
    this.samplingCold = true;
    try {
      for (let pass = 0; pass < 4; pass++) {
        const missing = [...coldNow()].filter(([, tile]) => !done.has(tile));
        if (!missing.length) break;
        await this.host.restoreColdTiles?.(missing.map(([, tile]) => tile));
        if (!current()) return null;
        const samples = await sampleTiles(missing.map(([key, { data, compression, w, h }]) => {
          const [col, row] = key.split('_').map(Number);
          return { data, compression, w, h, col, row };
        }), view);
        if (!current()) return null;
        missing.forEach(([, tile], i) => done.set(tile, samples[i]));
      }
    } finally {
      this.samplingCold = false;
      if (this.thumbQueue.size) this.scheduleThumbDrain(this.hasLocalThumbsQueued());
    }
    const canvas = document.createElement('canvas');
    canvas.width = thumbWidth;
    canvas.height = thumbHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const image = ctx.createImageData(thumbWidth, thumbHeight);
    for (const tile of coldNow().values()) {
      const sample = done.get(tile);
      if (sample) composeTileSample(image, sample);
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  private async renderThumbAsync(item: ThumbnailLayerItem, thumbWidth: number, thumbHeight: number, current: () => boolean): Promise<HTMLCanvasElement | null> {
    const cold = item.cpu?.size ? item.cpu : item.coldTiles;
    let coldCanvas: HTMLCanvasElement | null = null;
    if (!item.rt && cold.size) {
      if (hasCommitWorkers() && typeof document !== 'undefined') {
        coldCanvas = this.shrinkColdPicture(item, thumbWidth, thumbHeight)
          ?? await this.sampleColdTiles(item, thumbWidth, thumbHeight, current);
        if (!coldCanvas || !current()) return null;
        if (!item.rt && !item.gpu?.size) return coldCanvas;
      } else if (!item.gpu?.size) {
        return this.rasterizeCpuTilesToCanvas(cold, thumbWidth, thumbHeight, true);
      }
    }
    const reader = this.host.getReader();
    if (!reader) return this.renderThumbCanvas(item, thumbWidth, thumbHeight, coldCanvas);
    let rt: RenderTexture | null = null;
    try {
      rt = RenderTexture.create({ width: thumbWidth, height: thumbHeight, resolution: 1 });
      this.drawThumb(item, rt, thumbWidth, thumbHeight, coldCanvas);
      const read = reader(rt, [{ x: 0, y: 0, w: thumbWidth, h: thumbHeight }]);
      const own = rt;
      return read
        .then(([px]) => {
          if (this.host.isContextLost()) return null;
          own.destroy(true);
          if (typeof document === 'undefined') return null;
          const out = new Uint8ClampedArray(thumbWidth * thumbHeight * 4);
          for (let i = 0; i < out.length; i += 4) {
            const a = px[i + 3];
            if (!a) continue;
            out[i] = Math.min(255, Math.round((px[i] * 255) / a));
            out[i + 1] = Math.min(255, Math.round((px[i + 1] * 255) / a));
            out[i + 2] = Math.min(255, Math.round((px[i + 2] * 255) / a));
            out[i + 3] = a;
          }
          const canvas = document.createElement('canvas');
          canvas.width = thumbWidth;
          canvas.height = thumbHeight;
          canvas.getContext('2d', { willReadFrequently: true })?.putImageData(new ImageData(out, thumbWidth, thumbHeight), 0, 0);
          return canvas;
        })
        .catch((err) => {
          if (this.host.isContextLost()) return null;
          console.warn('[LayerThumbnailService] Thumbnail read error:', err);
          if (!own.destroyed) own.destroy(true);
          return null;
        });
    } catch (err) {
      console.warn('[LayerThumbnailService] Thumbnail generation error:', err);
      rt?.destroy(true);
      return null;
    }
  }

  /** Fast WebGL downsample of the layer (whichever form it is in) straight to the thumbnail size */
  private renderThumbCanvas(item: ThumbnailLayerItem, thumbWidth: number, thumbHeight: number, coldCanvas?: HTMLCanvasElement | null): HTMLCanvasElement | null {
    try {
      if (!this.thumbRT || this.thumbRT.width !== thumbWidth || this.thumbRT.height !== thumbHeight) {
        this.thumbRT?.destroy(true);
        this.thumbRT = RenderTexture.create({ width: thumbWidth, height: thumbHeight, resolution: 1 });
      }
      this.drawThumb(item, this.thumbRT, thumbWidth, thumbHeight, coldCanvas);

      const extracted = this.host.getRenderer().extract.canvas({
        target: this.thumbRT,
      });

      let realCanvas: HTMLCanvasElement;
      if (typeof HTMLCanvasElement !== 'undefined' && extracted instanceof HTMLCanvasElement) {
        realCanvas = extracted;
      } else {
        realCanvas = document.createElement('canvas');
        realCanvas.width = thumbWidth;
        realCanvas.height = thumbHeight;
        const ctx = realCanvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(extracted as any, 0, 0);
        }
      }

      return realCanvas;
    } catch (err) {
      console.warn('[LayerThumbnailService] Thumbnail generation error:', err);
      return null;
    }
  }
}
