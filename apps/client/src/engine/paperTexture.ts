/**
 * 非破壞性用紙紋理 (v1.6 Phase 4.2).
 *
 * Six procedural paper grains, each a seamless 256×256 grey tile built from periodic noise (the
 * lattice wraps at the tile edge, so the tile repeats without a seam at any scale). The main view
 * lays the tile over the whole picture with a blend mode (see PaperTextureOverlay); no layer pixel
 * ever changes. Flat exports can bake the same blend on the CPU (bakePaperTexture).
 * The setting is per viewer and per canvas (localStorage): teammates in a room never see it.
 */
import { BufferImageSource, Container, Texture, TilingSprite } from 'pixi.js';
import 'pixi.js/advanced-blend-modes';
import { useSyncExternalStore } from 'react';
import {
  DEFAULT_PAPER_TEXTURE,
  PAPER_TEXTURE_KINDS,
  PAPER_TEXTURE_SIZE,
  generatePaperTexture,
  paperTextureRgba,
  isPaperTextureVisible,
  normalizePaperTexture,
  type CanvasPaperTexture,
  type PaperTextureBlendMode,
  type PaperTextureKind,
} from '@atelier/shared';

export { generatePaperTexture, paperTextureRgba, PAPER_TEXTURE_SIZE };

const mod = (v: number, n: number) => ((v % n) + n) % n;

/** One channel of the blend (base and texture 0..1), W3C compositing formulas */
export function blendPaperChannel(base: number, tex: number, mode: PaperTextureBlendMode): number {
  switch (mode) {
    case 'multiply':
      return base * tex;
    case 'overlay':
      return base <= 0.5 ? 2 * base * tex : 1 - 2 * (1 - base) * (1 - tex);
    case 'soft-light': {
      if (tex <= 0.5) return base - (1 - 2 * tex) * base * (1 - base);
      const d = base <= 0.25 ? ((16 * base - 12) * base + 4) * base : Math.sqrt(base);
      return base + (2 * tex - 1) * (d - base);
    }
    case 'linear-burn':
      return Math.max(0, base + tex - 1);
  }
}

/**
 * Bakes the paper grain into straight-alpha RGBA pixels in place, exactly as the main view lays it
 * over the picture: texture texel (x / scale, y / scale), bilinear and wrapping, blended with the
 * mode and mixed in by the strength. Alpha never changes. `originY` places a band of a larger image.
 */
export function bakePaperTexture(
  data: Uint8ClampedArray, width: number, height: number, settings: Partial<CanvasPaperTexture>,
  originY = 0,
): boolean {
  const cfg = normalizePaperTexture(settings);
  if (!isPaperTextureVisible(cfg)) return false;
  const tile = generatePaperTexture(cfg.kind);
  const size = PAPER_TEXTURE_SIZE;
  const rowTex = new Float32Array(width);
  // result byte for every (texture level, base byte): the blend is done once per pair, not per pixel
  const lut = new Float32Array(256 * 256);
  for (let t = 0; t < 256; t++) {
    for (let b = 0; b < 256; b++) {
      const base = b / 255;
      lut[t * 256 + b] = (base + (blendPaperChannel(base, t / 255, cfg.blendMode) - base) * cfg.strength) * 255;
    }
  }
  for (let y = 0; y < height; y++) {
    const ty = ((y + originY + 0.5) / cfg.scale) - 0.5;
    const y0 = Math.floor(ty);
    const fy = ty - y0;
    const r0 = mod(y0, size) * size;
    const r1 = mod(y0 + 1, size) * size;
    for (let x = 0; x < width; x++) {
      const tx = ((x + 0.5) / cfg.scale) - 0.5;
      const x0 = Math.floor(tx);
      const fx = tx - x0;
      const c0 = mod(x0, size);
      const c1 = mod(x0 + 1, size);
      const top = tile[r0 + c0] + (tile[r0 + c1] - tile[r0 + c0]) * fx;
      const bottom = tile[r1 + c0] + (tile[r1 + c1] - tile[r1 + c0]) * fx;
      rowTex[x] = top + (bottom - top) * fy;
    }
    let p = y * width * 4;
    for (let x = 0; x < width; x++, p += 4) {
      if (data[p + 3] === 0) continue;
      const t = rowTex[x];
      const t0 = Math.floor(t);
      const t1 = Math.min(255, t0 + 1);
      const ft = t - t0;
      for (let c = 0; c < 3; c++) {
        const b = data[p + c];
        const lo = lut[t0 * 256 + b];
        data[p + c] = Math.round(lo + (lut[t1 * 256 + b] - lo) * ft);
      }
    }
  }
  return true;
}

/** Bakes the texture into a flat export canvas, a band of rows at a time (huge canvases included) */
export function bakePaperTextureIntoCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, settings: Partial<CanvasPaperTexture>): boolean {
  if (!isPaperTextureVisible(settings)) return false;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return false;
  const band = Math.max(1, Math.floor((16 * 1024 * 1024) / Math.max(1, canvas.width * 4)));
  for (let y = 0; y < canvas.height; y += band) {
    const rows = Math.min(band, canvas.height - y);
    const image = ctx.getImageData(0, y, canvas.width, rows);
    bakePaperTexture(image.data, canvas.width, rows, settings, y);
    ctx.putImageData(image, 0, y);
  }
  return true;
}

/* ───────────────────────── per-viewer setting (localStorage) ───────────────────────── */

export const PAPER_TEXTURE_STORE_KEY = 'atelier_paper_texture_v1';
const MAX_STORED_CANVASES = 64;
type StoredMap = Record<string, CanvasPaperTexture & { at: number }>;
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, CanvasPaperTexture>();
const isUnsafeKey = (id: string) => id === '__proto__' || id === 'constructor' || id === 'prototype';

function readMap(): StoredMap {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(PAPER_TEXTURE_STORE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as StoredMap : {};
  } catch {
    return {};
  }
}

export function loadPaperTexture(canvasId: string | null | undefined): CanvasPaperTexture {
  if (!canvasId || isUnsafeKey(canvasId)) return { ...DEFAULT_PAPER_TEXTURE };
  const map = readMap();
  return normalizePaperTexture(Object.hasOwn(map, canvasId) ? map[canvasId] : null);
}

export function savePaperTexture(canvasId: string, settings: Partial<CanvasPaperTexture>): CanvasPaperTexture {
  const next = normalizePaperTexture(settings);
  if (!canvasId || isUnsafeKey(canvasId)) return next;
  const map = readMap();
  map[canvasId] = { ...next, at: Date.now() };
  const ids = Object.keys(map);
  if (ids.length > MAX_STORED_CANVASES) {
    ids.sort((a, b) => (map[a].at ?? 0) - (map[b].at ?? 0));
    for (const id of ids.slice(0, ids.length - MAX_STORED_CANVASES)) delete map[id];
  }
  try {
    globalThis.localStorage?.setItem(PAPER_TEXTURE_STORE_KEY, JSON.stringify(map));
  } catch {
    // Storage full or blocked: the setting lasts for this session only
  }
  snapshotCache.set(canvasId, next);
  for (const listener of [...listeners]) listener();
  return next;
}

export function subscribePaperTexture(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(canvasId: string | null | undefined): CanvasPaperTexture {
  const key = canvasId ?? '';
  let value = snapshotCache.get(key);
  if (!value) {
    value = loadPaperTexture(canvasId);
    snapshotCache.set(key, value);
  }
  return value;
}

/** React: this viewer's paper texture for the canvas (re-renders when it changes) */
export function usePaperTexture(canvasId: string | null | undefined): CanvasPaperTexture {
  return useSyncExternalStore(subscribePaperTexture, () => snapshot(canvasId), () => DEFAULT_PAPER_TEXTURE);
}

/* ───────────────────────── main-view overlay (Pixi) ───────────────────────── */

const textureCache = new Map<PaperTextureKind, Texture>();
function pixiPaperTexture(kind: PaperTextureKind): Texture {
  let texture = textureCache.get(kind);
  if (!texture || texture.destroyed) {
    const source = new BufferImageSource({
      resource: paperTextureRgba(kind), width: PAPER_TEXTURE_SIZE, height: PAPER_TEXTURE_SIZE,
      format: 'rgba8unorm', addressMode: 'repeat', scaleMode: 'linear',
    });
    texture = new Texture({ source });
    textureCache.set(kind, texture);
  }
  return texture;
}

/**
 * The grain laid over the picture on the main view. It lives in its own container, added to the
 * viewport right above the layers (never inside the layer composite), so colour picking,
 * thumbnails, the navigator and every export read the picture without it.
 */
export class PaperTextureOverlay {
  readonly container = new Container();
  private sprite: TilingSprite | null = null;
  private current: CanvasPaperTexture = { ...DEFAULT_PAPER_TEXTURE };

  constructor() {
    this.container.eventMode = 'none';
    this.container.label = 'paper-texture';
  }

  get settings(): CanvasPaperTexture {
    return this.current;
  }

  get visible(): boolean {
    return Boolean(this.sprite?.visible);
  }

  /** Returns true when what is shown changed */
  apply(settings: Partial<CanvasPaperTexture>, width: number, height: number): boolean {
    const next = normalizePaperTexture(settings);
    const prev = this.current;
    this.current = next;
    if (!isPaperTextureVisible(next)) {
      if (!this.sprite?.visible) return false;
      this.sprite.visible = false;
      return true;
    }
    if (!this.sprite) {
      this.sprite = new TilingSprite({ texture: pixiPaperTexture(next.kind), width, height });
      this.sprite.eventMode = 'none';
      this.container.addChild(this.sprite);
    } else if (prev.kind !== next.kind || this.sprite.texture.destroyed) {
      this.sprite.texture = pixiPaperTexture(next.kind);
    }
    const sprite = this.sprite;
    sprite.width = width;
    sprite.height = height;
    sprite.tileScale.set(next.scale, next.scale);
    sprite.alpha = next.strength;
    sprite.blendMode = next.blendMode;
    sprite.visible = true;
    return true;
  }

  destroy() {
    this.sprite?.destroy();
    this.sprite = null;
    this.container.destroy({ children: true });
  }
}

export const PAPER_TEXTURE_KIND_LIST: readonly PaperTextureKind[] = PAPER_TEXTURE_KINDS;
