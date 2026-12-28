import {
  BufferImageSource,
  CanvasSource,
  Container,
  Graphics,
  Rectangle,
  Renderer,
  RenderTexture,
  Sprite,
  Texture,
} from 'pixi.js';
import {
  rgba16ToBytesLE, rgba8ToRgba16, bytesLEToRgba16, isLTile16Data,
  compressTileBuffer,
  decompressTileBuffer,
  DEFAULT_TILE_SIZE,
  getDirtyTilesForBoundingBox,
  getDirtyTilesForPoints,
  getTileBoundsForMode,
  tileKey,
  TileCompression,
  TileCoord,
  TileData,
} from '@atelier/shared';

import { float32RgbaToBytesLE16, ditherRgba16ToRgba8 } from './color/highColorDepth';

export function isFloatRenderTexture(rt: RenderTexture) {
  return rt.source?.format === 'rgba16float' || rt.source?.format === 'rgba32float';
}

export function readFloatRegion16(renderer: Renderer, rt: RenderTexture, x: number, y: number, w: number, h: number) {
  const r = renderer as any;
  const gl = (r.gl ?? r.context?.gl) as WebGL2RenderingContext;
  const target = r.renderTarget;
  const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const f32 = new Float32Array(w * h * 4);
  try {
    const fb = target.getGpuRenderTarget(target.getRenderTarget(rt)).resolveTargetFramebuffer;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, f32);
  } finally {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
  }
  return float32RgbaToBytesLE16(f32);
}

/**
 * Normalizes tile data into Uint8Array from various formats (Uint8Array, ArrayBuffer, JSON Buffer, Array, Object)
 */
export function normalizeTileBytes(data: any): Uint8Array {
  if (!data) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data?.buffer instanceof ArrayBuffer) {
    return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || data.length);
  }
  if (data && data.type === 'Buffer' && Array.isArray(data.data)) {
    return new Uint8Array(data.data);
  }
  if (data && Array.isArray(data.data)) {
    return new Uint8Array(data.data);
  }
  if (Array.isArray(data)) {
    return new Uint8Array(data);
  }
  if (typeof data === 'object') {
    const vals = Object.values(data);
    if (vals.length > 0 && typeof vals[0] === 'number') {
      return new Uint8Array(vals as number[]);
    }
  }
  return new Uint8Array(0);
}

/** Pooled PBO read-back with bounded GPU submission and drain batches. */
const PBO_TILE_BYTES = 256 * 256 * 4;
const MAX_IN_FLIGHT_WAVES = 3;
const READ_WAVE_RECTS = 64;
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
const URGENT_READ_CHUNK_BYTES = 8 * 1024 * 1024;
const READ_BUDGET_MS = 6;
const URGENT_READ_BUDGET_MS = 16;
const DEFAULT_PBO_POOL_CAP = 96;
const LARGE_CANVAS_PBO_POOL_CAP = 192;

export interface TileCommitPipelineStats {
  pboPooled: number;
  pboPoolCap: number;
  pboPoolHits: number;
  pboPoolMisses: number;
  readWavesSubmitted: number;
  totalRectsRead: number;
  totalBytesRead: number;
  pendingJobs: number;
  activeWaves: number;
}

interface ReadJob {
  float?: boolean;
  gl: WebGL2RenderingContext;
  renderer: any;
  renderTexture: RenderTexture;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
  out: Uint8Array[];
  nextSubmit: number;
  remaining: number;
  resolve: (v: Uint8Array[]) => void;
}

interface ActiveWave {
  gl: WebGL2RenderingContext;
  sync: WebGLSync | null;
  entries: Array<{ job: ReadJob; idx: number; buf: WebGLBuffer; pooled: boolean }>;
  readCursor: number;
  ready: boolean;
}

export class TileEngine {
  private renderer: Renderer;
  public canvasWidth: number;
  public canvasHeight: number;
  public tileSize: number;

  // Reusable 2D canvas for extracting and encoding tile RGBA
  private scratchCanvas: HTMLCanvasElement;
  private scratchCtx: CanvasRenderingContext2D;
  private pboPool: WebGLBuffer[] = [];
  private maxPboPoolSize = DEFAULT_PBO_POOL_CAP;
  private pboPoolHits = 0;
  private pboPoolMisses = 0;
  private readWavesSubmitted = 0;
  private flushWaveCount = 0;
  private totalRectsRead = 0;
  private totalBytesRead = 0;
  private readJobs: ReadJob[] = [];
  private activeWaves: ActiveWave[] = [];
  private urgentReadDepth = 0;
  private submitScheduled = false;
  private waveDrainScheduled = false;
  private readonly waveDrainChannel: MessageChannel | null;
  private waveDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimers = new Set<ReturnType<typeof setTimeout>>();
  private destroyed = false;
  private contextLost = false;

  constructor(
    renderer: Renderer,
    canvasWidth: number,
    canvasHeight: number,
    tileSize: number = DEFAULT_TILE_SIZE,
    public infiniteMode = false,
  ) {
    this.renderer = renderer;
    this.canvasWidth = canvasWidth;
    this.canvasHeight = canvasHeight;
    this.tileSize = tileSize;
    this.maxPboPoolSize =
      canvasWidth * canvasHeight >= 4096 * 4096 ? LARGE_CANVAS_PBO_POOL_CAP : DEFAULT_PBO_POOL_CAP;

    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = tileSize;
    this.scratchCanvas.height = tileSize;
    this.scratchCtx = this.scratchCanvas.getContext('2d', { willReadFrequently: true })!;
    this.waveDrainChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
    if (this.waveDrainChannel) this.waveDrainChannel.port1.onmessage = this.pumpWaveDrain;
  }

  public updateDimensions(width: number, height: number, tileSize?: number, infiniteMode = this.infiniteMode) {
    this.infiniteMode = infiniteMode;
    this.canvasWidth = width;
    this.canvasHeight = height;
    if (tileSize && tileSize > 0) this.tileSize = tileSize;
    this.maxPboPoolSize =
      width * height >= 4096 * 4096 ? LARGE_CANVAS_PBO_POOL_CAP : DEFAULT_PBO_POOL_CAP;
  }

  public getPipelineStats(): TileCommitPipelineStats {
    return {
      pboPooled: this.pboPool.length,
      pboPoolCap: this.maxPboPoolSize,
      pboPoolHits: this.pboPoolHits,
      pboPoolMisses: this.pboPoolMisses,
      readWavesSubmitted: this.readWavesSubmitted,
      totalRectsRead: this.totalRectsRead,
      totalBytesRead: this.totalBytesRead,
      pendingJobs: this.readJobs.length,
      activeWaves: this.activeWaves.length,
    };
  }

  /**
   * Identifies all dirty tiles touched by a set of points with radius
   */
  public getDirtyTilesForPoints(
    points: Array<{ x: number; y: number; radius?: number }>,
    defaultRadius: number = 12
  ): TileCoord[] {
    return getDirtyTilesForPoints(
      points,
      defaultRadius,
      this.tileSize,
      this.canvasWidth,
      this.canvasHeight, this.infiniteMode
    );
  }

  /**
   * Identifies dirty tiles in a bounding box
   */
  public getDirtyTilesForBounds(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
  ): TileCoord[] {
    return getDirtyTilesForBoundingBox(
      minX,
      minY,
      maxX,
      maxY,
      this.tileSize,
      this.canvasWidth,
      this.canvasHeight, this.infiniteMode
    );
  }

  public getAllTileCoords(): TileCoord[] {
    return this.getDirtyTilesForBounds(0, 0, this.canvasWidth - 1, this.canvasHeight - 1);
  }

  /**
   * Reads a sub-rectangle of a layer as premultiplied RGBA (exactly what the GPU stores).
   * Pixi's extract.pixels ignores `frame` for texture targets and returns the whole texture,
   * so a framed view of the same source is read instead. Callers pass integer, in-bounds rects.
   */
  public readRegion16(rt: RenderTexture, x: number, y: number, w: number, h: number): Uint8Array {
    if (this.destroyed || this.isContextLost()) return new Uint8Array(0);
    if (w * h > 33_554_432) throw new RangeError('Float readback too large');
    if (isFloatRenderTexture(rt)) return readFloatRegion16(this.renderer, rt, x, y, w, h);
    return rgba16ToBytesLE(rgba8ToRgba16(this.readRegion(rt, x, y, w, h)));
  }

  public readRegion(renderTexture: RenderTexture, x: number, y: number, width: number, height: number): Uint8Array {
    if (this.destroyed || this.isContextLost()) return new Uint8Array(0);
    if (width * height > 134_217_728) throw new RangeError('讀取像素過多，請分區讀取。');
    if (isFloatRenderTexture(renderTexture)) {
      return ditherRgba16ToRgba8(bytesLEToRgba16(this.readRegion16(renderTexture, x, y, width, height)), width, height);
    }
    const view = new Texture({ source: renderTexture.source, frame: new Rectangle(x, y, width, height) });
    const { pixels } = this.renderer.extract.pixels({ target: view });
    view.destroy(false);
    return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  }

  /**
   * Replaces a sub-rectangle with premultiplied RGBA bytes. No blending: pixels a tool moved
   * away must really disappear instead of showing through from underneath.
   */
  public writeRegion(
    renderTexture: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    premultiplied: Uint8Array
  ) {
    if (this.destroyed || this.isContextLost()) return;
    const high = premultiplied.length === width * height * 8;
    const words = high ? bytesLEToRgba16(premultiplied) : null;
    const asFloat = high && isFloatRenderTexture(renderTexture);
    const source = new BufferImageSource({
      resource: words ? (asFloat ? Float32Array.from(words, v => v / 65535)
        : ditherRgba16ToRgba8(words, width, height)) : premultiplied,
      width,
      height,
      format: asFloat ? 'rgba32float' : 'rgba8unorm',
      alphaMode: 'premultiplied-alpha',
      scaleMode: 'nearest',
    });
    const texture = new Texture({ source });
    const sprite = new Sprite(texture);
    sprite.position.set(x, y);
    sprite.blendMode = 'none';
    // The sprite must be a child: Pixi ignores blendMode on the root handed to render(), so a
    // root sprite is alpha-blended over the old pixels and transparent ones never replace them
    const holder = new Container();
    holder.addChild(sprite);
    this.renderer.render({ container: holder, target: renderTexture, clear: false });
    texture.destroy(true);
    holder.destroy({ children: true });
  }

  /** Erases a sub-rectangle to fully transparent */
  public clearRegion(renderTexture: RenderTexture, x: number, y: number, width: number, height: number) {
    if (this.destroyed || this.isContextLost()) return;
    if (width * height > 16_777_216) {
      const side = Math.min(this.tileSize, 2048);
      for (let dy = 0; dy < height; dy += side) {
        for (let dx = 0; dx < width; dx += 2048) {
          this.clearRegion(renderTexture, x + dx, y + dy, Math.min(2048, width - dx), Math.min(side, height - dy));
        }
      }
      return;
    }
    this.writeRegion(renderTexture, x, y, width, height, new Uint8Array(width * height * 4));
  }

  /** Copies a sub-rectangle into a 2D canvas, un-premultiplied as canvas ImageData expects */
  public regionToCanvas(
    renderTexture: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number
  ): HTMLCanvasElement {
    const src = this.readRegion(renderTexture, x, y, width, height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(width, height);
    const dst = img.data; // Uint8ClampedArray rounds and clamps the divisions below
    for (let i = 0; i < src.length; i += 4) {
      const a = src[i + 3];
      if (a === 0) continue;
      const k = 255 / a;
      dst[i] = src[i] * k;
      dst[i + 1] = src[i + 1] * k;
      dst[i + 2] = src[i + 2] * k;
      dst[i + 3] = a;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /** Composites a 2D canvas onto a layer at (x, y) with normal alpha blending */
  public stampCanvas(renderTexture: RenderTexture, canvas: HTMLCanvasElement, x: number, y: number) {
    if (this.destroyed || this.isContextLost()) return;
    // Not Texture.from: it caches per canvas, and the destroy below would poison that cache
    const texture = new Texture({ source: new CanvasSource({ resource: canvas }) });
    const sprite = new Sprite(texture);
    sprite.position.set(x, y);
    this.renderer.render({ container: sprite, target: renderTexture, clear: false });
    texture.destroy(true);
  }

  public extractTileData(
    renderTexture: RenderTexture,
    col: number,
    row: number,
    compression: TileCompression = 'lz4'
  ): TileData {
    return this.extractTilesBatch(renderTexture, [{ col, row }], compression)[0] ??
      { col, row, width: 0, height: 0, compression: 'raw', data: new Uint8Array(0) };
  }

  /** Packs one tile's premultiplied RGBA */
  private packTile(col: number, row: number, width: number, height: number, rgba: Uint8Array, compression: TileCompression): TileData {
    if (rgba.length === width * height * 8 && rgba.length) {
      const packed = compressTileBuffer(rgba, compression === 'lz4' ? 'lz4' : 'raw');
      return { col, row, width, height, ...packed, bitDepth: 16, byteLength: packed.data.byteLength };
    }
    if (compression === 'lz4') {
      const { data } = compressTileBuffer(rgba, 'lz4');
      return { col, row, width, height, compression: 'lz4', data, byteLength: data.byteLength };
    }
    return { col, row, width, height, compression: 'raw', data: rgba, byteLength: rgba.byteLength };
  }

  /**
   * Tiles of a layer. Reads back only what is needed: per tile row, one strip spanning the wanted
   * columns. (It used to read the whole texture for every call: 305 MB per stroke on a 10000×8000
   * canvas, a freeze of half a second or more after each stroke.)
   */
  public extractTilesBatch(
    renderTexture: RenderTexture,
    coords: TileCoord[],
    compression: TileCompression = 'lz4'
  ): TileData[] {
    if (this.destroyed || this.isContextLost() || coords.length === 0) return [];
    const ts = this.tileSize;
    const out = new Map<string, TileData>();
    if (coords.length * ts * ts > 134_217_728) throw new RangeError('圖塊資料過大，請分批讀取。');
    const byRow = new Map<string | number, TileCoord[]>();
    for (const c of coords) {
      // Widely separated signed tiles must never require a world-wide readback strip.
      const key = this.infiniteMode ? `${c.row}:${Math.floor(c.col / 8)}` : c.row;
      const cells = byRow.get(key);
      if (cells) cells.push(c);
      else byRow.set(key, [c]);
    }

    for (const cs of byRow.values()) {
      const row = cs[0].row;
      const valid = cs.filter((c) => {
        const b = getTileBoundsForMode(c.col, c.row, ts, this.canvasWidth, this.canvasHeight, this.infiniteMode);
        if (b.width > 0 && b.height > 0) return true;
        out.set(`${c.col}_${c.row}`, { col: c.col, row: c.row, width: 0, height: 0, compression: 'raw', data: new Uint8Array(0) });
        return false;
      });
      if (!valid.length) continue;
      const minCol = Math.min(...valid.map((c) => c.col));
      const maxCol = Math.max(...valid.map((c) => c.col));
      const x0 = minCol * ts;
      const y0 = row * ts;
      const x1 = Math.min(this.infiniteMode ? Infinity : this.canvasWidth, (maxCol + 1) * ts);
      const y1 = Math.min(this.infiniteMode ? Infinity : this.canvasHeight, y0 + ts);
      const stripW = x1 - x0;
      const stride = isFloatRenderTexture(renderTexture) ? 8 : 4;
      const strip = stride === 8 ? this.readRegion16(renderTexture, x0, y0, stripW, y1 - y0)
        : this.readRegion(renderTexture, x0, y0, stripW, y1 - y0);
      for (const c of valid) {
        const b = getTileBoundsForMode(c.col, c.row, ts, this.canvasWidth, this.canvasHeight, this.infiniteMode);
        const tileRgba = new Uint8Array(b.width * b.height * stride);
        for (let y = 0; y < b.height; y++) {
          const src = (y * stripW + (b.x - x0)) * stride;
          tileRgba.set(strip.subarray(src, src + b.width * stride), y * b.width * stride);
        }
        out.set(`${c.col}_${c.row}`, this.packTile(c.col, c.row, b.width, b.height, tileRgba, compression));
      }
    }
    return coords.map((c) => out.get(`${c.col}_${c.row}`)!);
  }

  /**
   * Reads rectangles back without stalling the page (WebGL2 pixel-pack buffers + a fence): the copies
   * are queued in order with the drawing, so they hold the pixels as of this call even if the layer
   * is drawn on before they arrive. Each synchronous readRegion waits for the GPU (~1.4 ms on
   * Windows/ANGLE); a long stroke's commit made ~150 of them. WebGL1 falls back to readRegion.
   */
  public async readRegions16Async(rt: RenderTexture, rects: Array<{ x: number; y: number; w: number; h: number }>) {
    if (isFloatRenderTexture(rt)) return this.queueReads(rt, rects, true);
    const bytes = await this.readRegionsAsync(rt, rects);
    return bytes.map(px => rgba16ToBytesLE(rgba8ToRgba16(px)));
  }

  public readRegionsAsync(renderTexture: RenderTexture, rects: Array<{ x: number; y: number; w: number; h: number }>): Promise<Uint8Array[]> {
    if (isFloatRenderTexture(renderTexture)) {
      return this.readRegions16Async(renderTexture, rects).then(rows => rows.map((px, i) =>
        px.length ? ditherRgba16ToRgba8(bytesLEToRgba16(px), rects[i].w, rects[i].h) : px));
    }
    return this.queueReads(renderTexture, rects, false);
  }

  private queueReads(renderTexture: RenderTexture, rects: Array<{ x: number; y: number; w: number; h: number }>, float: boolean): Promise<Uint8Array[]> {
    if (this.isContextLost()) {
      this.handleContextLost();
      return Promise.resolve(rects.map(() => new Uint8Array(0)));
    }
    if (rects.reduce((sum, r) => sum + Math.max(0, r.w * r.h), 0) > (float ? 33_554_432 : 134_217_728)) {
      return Promise.reject(new RangeError('圖塊讀取範圍過大，請分區讀取。'));
    }
    if (this.destroyed || !rects.length || renderTexture.destroyed) {
      return Promise.resolve(rects.map((r) => new Uint8Array(Math.max(0, r.w * r.h * (float ? 8 : 4)))));
    }
    const renderer = this.renderer as any;
    const gl = renderer.gl as WebGL2RenderingContext | undefined;
    if (!gl || typeof gl.fenceSync !== 'function' || !renderer.gc || !renderer.texture?._boundTextures) {
      if (float) return Promise.resolve(rects.map(r => this.readRegion16(renderTexture, r.x, r.y, r.w, r.h)));
      return Promise.resolve(rects.map((r) => this.readRegion(renderTexture, r.x, r.y, r.w, r.h)));
    }
    return new Promise((resolve) => {
      this.readJobs.push({
        float,
        gl,
        renderer,
        renderTexture,
        rects,
        out: new Array<Uint8Array>(rects.length),
        nextSubmit: 0,
        remaining: rects.length,
        resolve,
      });
      if (!this.submitScheduled) {
        this.submitScheduled = true;
        queueMicrotask(() => {
          this.submitScheduled = false;
          if (!this.destroyed) this.tryStartWave();
        });
      }
    });
  }

  /** Submits any remaining unqueued GPU reads before a subsequent tool mutates atlas slots */
  public flushReads() {
    if (this.isContextLost()) this.handleContextLost();
    // Ignore the background in-flight cap here: all source pixels must be queued before return.
    while (!this.destroyed && !this.contextLost && this.readJobs.length > 0) {
      const before = this.readJobs.length;
      const nextBefore = this.readJobs[0]?.nextSubmit ?? 0;
      const submitted = this.readWavesSubmitted;
      this.submitWave(READ_WAVE_RECTS);
      this.flushWaveCount += this.readWavesSubmitted - submitted;
      if (this.readJobs.length === before && (this.readJobs[0]?.nextSubmit ?? 0) === nextBefore) break;
    }
  }

  public getReadStats() {
    return {
      pboPoolHits: this.pboPoolHits,
      pboPoolMisses: this.pboPoolMisses,
      pendingJobs: this.readJobs.length,
      activeWaves: this.activeWaves.length,
      flushWaveCount: this.flushWaveCount,
    } as const;
  }

  public setUrgentReads(active: boolean): void {
    const wasUrgent = this.urgentReadDepth > 0;
    this.urgentReadDepth = Math.max(0, this.urgentReadDepth + (active ? 1 : -1));
    if (!wasUrgent && this.urgentReadDepth > 0 && (this.readJobs.length > 0 || this.activeWaves.length > 0)) {
      this.tryStartWave();
      this.scheduleWaveDrain();
    }
  }

  private allocPbo(gl: WebGL2RenderingContext, bytes: number): { buf: WebGLBuffer; pooled: boolean } {
    const canPool = bytes <= PBO_TILE_BYTES;
    if (canPool && this.pboPool.length > 0) {
      this.pboPoolHits++;
      return { buf: this.pboPool.pop()!, pooled: true };
    }
    this.pboPoolMisses++;
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, canPool ? PBO_TILE_BYTES : bytes, gl.STREAM_READ);
    return { buf, pooled: canPool };
  }

  private releasePbo(gl: WebGL2RenderingContext, buf: WebGLBuffer, pooled: boolean) {
    if (pooled && !this.destroyed && this.pboPool.length < this.maxPboPoolSize && !gl.isContextLost()) {
      this.pboPool.push(buf);
    } else if (!gl.isContextLost()) {
      gl.deleteBuffer(buf);
    }
  }

  private tryStartWave() {
    while (!this.destroyed && !this.contextLost && this.activeWaves.length < MAX_IN_FLIGHT_WAVES && this.readJobs.length > 0) {
      this.submitWave(READ_WAVE_RECTS);
    }
  }

  private submitWave(maxRects: number) {
    if (this.destroyed || this.contextLost || !this.readJobs.length) return;
    const entries: ActiveWave['entries'] = [];
    const gl = this.readJobs[0].gl;
    if (gl.isContextLost()) {
      this.handleContextLost();
      return;
    }
    let boundTex: RenderTexture | null = null;
    while (this.readJobs.length > 0 && entries.length < maxRects) {
      const job = this.readJobs[0];
      // Disarm safely if Pixi tore down the renderer or target while the microtask/wave was queued.
      if (job.renderTexture.destroyed || !job.renderer?.gc || !job.renderer.texture?._boundTextures) {
        for (let idx = job.nextSubmit; idx < job.rects.length; idx++) {
          const { w, h } = job.rects[idx];
          job.out[idx] = new Uint8Array(Math.max(0, w * h * (job.float ? 8 : 4)));
        }
        job.remaining -= job.rects.length - job.nextSubmit;
        if (job.remaining === 0) job.resolve(job.out);
        this.readJobs.shift();
        continue;
      }
      if (job.renderTexture !== boundTex) {
        const glTarget = job.renderer.renderTarget.getGpuRenderTarget(job.renderer.renderTarget.getRenderTarget(job.renderTexture));
        job.renderer.renderTarget.adaptor.bindFramebuffer(glTarget.resolveTargetFramebuffer);
        boundTex = job.renderTexture;
      }
      while (job.nextSubmit < job.rects.length && entries.length < maxRects) {
        const idx = job.nextSubmit++;
        const r = job.rects[idx];
        const { buf, pooled } = this.allocPbo(gl, r.w * r.h * (job.float ? 16 : 4));
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
        gl.readPixels(r.x, r.y, r.w, r.h, gl.RGBA, job.float ? gl.FLOAT : gl.UNSIGNED_BYTE, 0);
        entries.push({ job, idx, buf, pooled });
      }
      if (job.nextSubmit >= job.rects.length) this.readJobs.shift();
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    if (!entries.length) return;
    this.readWavesSubmitted++;
    this.totalRectsRead += entries.length;
    const sync = gl.isContextLost() ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    const wave: ActiveWave = { gl, sync, entries, readCursor: 0, ready: false };
    this.activeWaves.push(wave);
    if (gl.isContextLost()) {
      this.handleContextLost();
      return;
    }
    gl.flush();
    if (!sync) {
      // Without a fence, getBufferSubData will wait for the queued readbacks.
      wave.ready = true;
      this.scheduleWaveDrain();
      return;
    }
    let timerId: ReturnType<typeof setTimeout>;
    const poll = () => {
      this.pollTimers.delete(timerId);
      if (this.destroyed) return;
      if (gl.isContextLost()) {
        this.handleContextLost();
        return;
      }
      const status = gl.clientWaitSync(sync, 0, 0);
      if (gl.isContextLost()) {
        this.handleContextLost();
        return;
      }
      if (status === gl.TIMEOUT_EXPIRED) {
        timerId = setTimeout(poll, 1);
        this.pollTimers.add(timerId);
        return;
      }
      gl.deleteSync(sync);
      wave.ready = true;
      this.scheduleWaveDrain();
    };
    timerId = setTimeout(poll, 1);
    this.pollTimers.add(timerId);
  }

  private scheduleWaveDrain() {
    if (this.destroyed || this.contextLost || this.waveDrainScheduled || !this.activeWaves[0]?.ready) return;
    this.waveDrainScheduled = true;
    if (this.waveDrainChannel) {
      this.waveDrainChannel.port2.postMessage(null);
    } else {
      this.waveDrainTimer = setTimeout(this.pumpWaveDrain, 0);
    }
  }

  private pumpWaveDrain = () => {
    this.waveDrainScheduled = false;
    this.waveDrainTimer = null;
    const urgent = this.urgentReadDepth > 0;
    const chunkBytes = urgent ? URGENT_READ_CHUNK_BYTES : READ_CHUNK_BYTES;
    const budgetMs = urgent ? URGENT_READ_BUDGET_MS : READ_BUDGET_MS;
    const t0 = performance.now();
    let bytes = 0;
    while (!this.destroyed && this.activeWaves[0]?.ready) {
      const wave = this.activeWaves[0];
      const { gl, entries } = wave;
      if (gl.isContextLost()) {
        this.handleContextLost();
        return;
      }
      while (wave.readCursor < entries.length) {
        if (bytes > 0 && (bytes >= chunkBytes || performance.now() - t0 >= budgetMs)) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.scheduleWaveDrain();
          return;
        }
        const entry = entries[wave.readCursor++];
        const r = entry.job.rects[entry.idx];
        const px = entry.job.float ? new Float32Array(r.w * r.h * 4) : new Uint8Array(r.w * r.h * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, entry.buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
        this.releasePbo(gl, entry.buf, entry.pooled);
        entry.job.out[entry.idx] = px instanceof Float32Array ? float32RgbaToBytesLE16(px) : px;
        bytes += px.byteLength;
        this.totalBytesRead += px.byteLength;
        if (--entry.job.remaining === 0) entry.job.resolve(entry.job.out);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.activeWaves.shift();
      this.tryStartWave();
    }
  };

  public isContextLost(): boolean {
    return this.contextLost || Boolean((this.renderer as { gl?: WebGLRenderingContext }).gl?.isContextLost());
  }

  public handleContextLost(): void {
    if (this.contextLost) return;
    this.contextLost = true;
    this.cancelReads();
  }

  /** Cancels pending async GPU readbacks before the Pixi renderer is destroyed. */
  public destroy() {
    if (this.destroyed) return;
    this.contextLost = this.isContextLost();
    this.destroyed = true;
    this.cancelReads();
  }

  private cancelReads() {
    if (this.waveDrainChannel) {
      this.waveDrainChannel.port1.close();
      this.waveDrainChannel.port2.close();
    }
    this.submitScheduled = false;
    this.waveDrainScheduled = false;
    if (this.waveDrainTimer !== null) {
      clearTimeout(this.waveDrainTimer);
      this.waveDrainTimer = null;
    }
    for (const timer of this.pollTimers) clearTimeout(timer);
    this.pollTimers.clear();
    const gl = (this.renderer as any)?.gl as WebGL2RenderingContext | undefined;
    const pendingJobs = new Set<ReadJob>(this.readJobs);
    for (const wave of this.activeWaves) {
      try { if (!this.contextLost && !wave.ready && wave.sync && !wave.gl.isContextLost()) wave.gl.deleteSync(wave.sync); } catch {}
      for (let idx = wave.readCursor; idx < wave.entries.length; idx++) {
        const entry = wave.entries[idx];
        pendingJobs.add(entry.job);
        try { if (!this.contextLost && !wave.gl.isContextLost()) wave.gl.deleteBuffer(entry.buf); } catch {}
      }
    }
    this.activeWaves.length = 0;
    this.readJobs.length = 0;
    for (const job of pendingJobs) {
      if (job.remaining > 0) {
        job.remaining = 0;
        job.resolve(this.contextLost ? job.rects.map(() => new Uint8Array(0)) :
          job.rects.map((r, i) => job.out[i] ?? new Uint8Array(Math.max(0, r.w * r.h * (job.float ? 8 : 4)))));
      }
    }
    for (const buf of this.pboPool) {
      try { if (!this.contextLost && gl && !gl.isContextLost()) gl.deleteBuffer(buf); } catch {}
    }
    this.pboPool.length = 0;
  }

  /** extractTilesBatch(…, 'raw') read with readRegionsAsync: one strip per tile row, cut into tiles */
  public async extractTilesRawAsync(renderTexture: RenderTexture, coords: TileCoord[]): Promise<TileData[]> {
    if (this.destroyed || this.isContextLost()) return [];
    const ts = this.tileSize;
    if (coords.length * ts * ts > 134_217_728) throw new RangeError('圖塊資料過大，請分批讀取。');
    const byRow = new Map<string | number, TileCoord[]>();
    for (const c of coords) {
      // Widely separated signed tiles must never require a world-wide readback strip.
      const key = this.infiniteMode ? `${c.row}:${Math.floor(c.col / 8)}` : c.row;
      const cells = byRow.get(key);
      if (cells) cells.push(c);
      else byRow.set(key, [c]);
    }
    const strips: Array<{ x: number; y: number; w: number; h: number; tiles: TileCoord[] }> = [];
    for (const cs of byRow.values()) {
      const row = cs[0].row;
      const valid = cs.filter((c) => {
        const b = getTileBoundsForMode(c.col, c.row, ts, this.canvasWidth, this.canvasHeight, this.infiniteMode);
        return b.width > 0 && b.height > 0;
      });
      if (!valid.length) continue;
      const x = Math.min(...valid.map((c) => c.col)) * ts;
      const y = row * ts;
      strips.push({ x, y, w: Math.min(this.infiniteMode ? Infinity : this.canvasWidth, (Math.max(...valid.map((c) => c.col)) + 1) * ts) - x, h: Math.min(this.infiniteMode ? Infinity : this.canvasHeight, y + ts) - y, tiles: valid });
    }
    const stride = isFloatRenderTexture(renderTexture) ? 8 : 4;
    const data = stride === 8 ? await this.readRegions16Async(renderTexture, strips)
      : await this.readRegionsAsync(renderTexture, strips);
    if (this.destroyed || this.isContextLost()) return [];
    const out = new Map<string, TileData>();
    strips.forEach((s, i) => {
      for (const c of s.tiles) {
        const b = getTileBoundsForMode(c.col, c.row, ts, this.canvasWidth, this.canvasHeight, this.infiniteMode);
        const px = new Uint8Array(b.width * b.height * stride);
        for (let y = 0; y < b.height; y++) {
          const src = (y * s.w + (b.x - s.x)) * stride;
          px.set(data[i].subarray(src, src + b.width * stride), y * b.width * stride);
        }
        out.set(`${c.col}_${c.row}`, this.packTile(c.col, c.row, b.width, b.height, px, 'raw'));
      }
    });
    return coords.map((c) => out.get(`${c.col}_${c.row}`) ?? { col: c.col, row: c.row, width: 0, height: 0, compression: 'raw', data: new Uint8Array(0) });
  }

  /**
   * Extracts all tiles covering the specified coords
   */
  public extractMultipleTiles(
    renderTexture: RenderTexture,
    coords: TileCoord[],
    compression: TileCompression = 'lz4'
  ): TileData[] {
    return this.extractTilesBatch(renderTexture, coords, compression);
  }

  /**
   * Extracts a tile directly from an in-memory full RGBA canvas buffer
   */
  public extractTileFromBuffer(
    buffer: Uint8Array,
    col: number,
    row: number,
    compression: TileCompression = 'lz4',
    origin = { x: 0, y: 0 },
  ): TileData {
    const bounds = getTileBoundsForMode(col, row, this.tileSize, this.canvasWidth, this.canvasHeight, this.infiniteMode);
    if (bounds.width <= 0 || bounds.height <= 0) {
      return {
        col,
        row,
        width: 0,
        height: 0,
        compression: 'raw',
        data: new Uint8Array(0),
      };
    }

    const tileRgba = new Uint8Array(bounds.width * bounds.height * 4);
    const sx = bounds.x - origin.x;
    const skip = Math.max(0, -sx);
    const count = Math.min(bounds.width - skip, this.canvasWidth - Math.max(0, sx));
    for (let y = 0; y < bounds.height; y++) {
      const sy = bounds.y + y - origin.y;
      if (this.infiniteMode && (sy < 0 || sy >= this.canvasHeight || sx >= this.canvasWidth || sx + bounds.width <= 0)) continue;
      const srcOffset = (sy * this.canvasWidth + Math.max(0, sx)) * 4;
      const dstOffset = y * bounds.width * 4;
      tileRgba.set(buffer.subarray(srcOffset, srcOffset + count * 4), dstOffset + skip * 4);
    }

    if (compression === 'lz4') {
      const { data } = compressTileBuffer(tileRgba, 'lz4');
      return {
        col,
        row,
        width: bounds.width,
        height: bounds.height,
        compression: 'lz4',
        data,
        byteLength: data.byteLength,
      };
    }

    return {
      col,
      row,
      width: bounds.width,
      height: bounds.height,
      compression: 'raw',
      data: tileRgba,
      byteLength: tileRgba.byteLength,
    };
  }

  /**
   * Extracts multiple tiles from an in-memory full RGBA canvas buffer
   */
  public extractMultipleTilesFromBuffer(
    buffer: Uint8Array,
    coords: TileCoord[],
    compression: TileCompression = 'lz4',
    origin = { x: 0, y: 0 },
  ): TileData[] {
    return coords.map((c) => this.extractTileFromBuffer(buffer, c.col, c.row, compression, origin));
  }

  /** Tile bytes as a Uint8Array, whatever form the transport delivered them in */
  public normalizeTileData(data: any): Uint8Array {
    return normalizeTileBytes(data);
  }

  /**
   * Stitches/restores a tile back onto a layer's RenderTexture
   */
  public applyTileData(renderTexture: RenderTexture, tile: TileData) {
    if (this.destroyed || this.isContextLost()) return;
    // One code path: rendering the tile sprite as the root (as this used to) ignores its
    // 'none' blend mode, so transparent pixels never replaced what was underneath
    this.applyTileBatch(renderTexture, [tile]);
  }

  /**
   * Applies a full batch of tile updates onto a layer's RenderTexture with zero glitching
   */
  public applyTileBatch(renderTexture: RenderTexture, tiles: TileData[]) {
    if (this.destroyed || this.isContextLost()) return;
    if (!tiles || tiles.length === 0) return;

    const batchContainer = new Container();
    const texturesToDestroy: Texture[] = [];

    for (const tile of tiles) {
      if (!tile || tile.width <= 0 || tile.height <= 0) continue;

      const bounds = getTileBoundsForMode(
        tile.col,
        tile.row,
        this.tileSize,
        this.canvasWidth,
        this.canvasHeight, this.infiniteMode
      );
      if (!bounds.width || !bounds.height) continue;

      const rawBytes = this.normalizeTileData(tile.data);
      let rawRgba: Uint8Array;
      const high = tile.bitDepth === 16 || (tile.compression === 'ltile' && isLTile16Data(rawBytes)) ||
        (tile.compression === 'raw' && rawBytes.length === tile.width * tile.height * 8);
      const expectedLen = tile.width * tile.height * (high ? 8 : 4);

      if (tile.compression === 'lz4' || tile.compression === 'ltile') {
        rawRgba = decompressTileBuffer(rawBytes, tile.compression, expectedLen);
      } else {
        rawRgba = rawBytes;
      }

      if (!rawRgba || rawRgba.length < expectedLen) continue;

      const asFloat = high && isFloatRenderTexture(renderTexture);
      const words = high ? bytesLEToRgba16(rawRgba) : null;
      const source = new BufferImageSource({
        resource: words ? (asFloat ? Float32Array.from(words, v => v / 65535)
          : ditherRgba16ToRgba8(words, tile.width, tile.height)) : rawRgba,
        width: tile.width,
        height: tile.height,
        format: asFloat ? 'rgba32float' : 'rgba8unorm',
        // Tiles hold premultiplied RGBA (GPU readback). Premultiplying again on upload darkened
        // every soft edge a little more on each sync, undo and reload.
        alphaMode: 'premultiplied-alpha',
        scaleMode: 'nearest',
      });
      const tileTexture = new Texture({ source });
      texturesToDestroy.push(tileTexture);

      const tileSprite = new Sprite(tileTexture);
      tileSprite.position.set(bounds.x, bounds.y);
      tileSprite.blendMode = 'none';
      batchContainer.addChild(tileSprite);
    }

    if (batchContainer.children.length > 0) {
      this.renderer.render({
        container: batchContainer,
        target: renderTexture,
        clear: false,
      });
    }

    for (const tex of texturesToDestroy) {
      tex.destroy(true);
    }
    batchContainer.destroy({ children: true });
  }
}
