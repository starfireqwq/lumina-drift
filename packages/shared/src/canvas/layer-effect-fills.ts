/**
 * Gradient and pattern overlays of the layer effects: what they hold and the colour they give one
 * canvas pixel. The canvas shader (client: layerEffectsFilter) follows the same formulas.
 */
import { PAPER_TEXTURE_KINDS, type PaperTextureKind } from '../types/canvas';
import { hexToRgb01, normalizeHexColor } from './layer-color';
import { isAttachmentHash, MAX_ATTACHMENT_BYTES } from './layer-attachments';
import { paperTextureRgba, PAPER_TEXTURE_SIZE } from './paper-tile';
import { compressTileBuffer, decompressTileBuffer } from '../tiles/tile-compress';

export type LayerEffectOverlayBlendMode = 'normal' | 'multiply' | 'screen' | 'overlay';
export const LAYER_EFFECT_BLENDS: readonly LayerEffectOverlayBlendMode[] = ['normal', 'multiply', 'screen', 'overlay'];

export type LayerGradientShape = 'linear' | 'radial' | 'ellipse';
export type LayerGradientEdge = 'clamp' | 'repeat' | 'mirror' | 'none';
export const LAYER_GRADIENT_SHAPES: readonly LayerGradientShape[] = ['linear', 'radial', 'ellipse'];
export const LAYER_GRADIENT_EDGES: readonly LayerGradientEdge[] = ['clamp', 'repeat', 'mirror', 'none'];
export const MAX_LAYER_GRADIENT_STOPS = 16;

export interface LayerGradientStop { offset: number; color: string; opacity: number }
export interface LayerGradientOverlayEffect {
  enabled: boolean;
  opacity: number;
  blendMode: LayerEffectOverlayBlendMode;
  shape: LayerGradientShape;
  edgeMode: LayerGradientEdge;
  /** In order, 2 to 16 */
  stops: LayerGradientStop[];
  /** Where it runs from and to, as shares of the canvas width and height (may lie outside) */
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export const LAYER_PATTERN_SHAPES = ['dots', 'lines', 'grid', 'checker', 'waves', 'scales', 'bricks', 'hatch'] as const;
export type LayerPatternShape = (typeof LAYER_PATTERN_SHAPES)[number];
export type LayerPatternId = LayerPatternShape | PaperTextureKind;
export const LAYER_PATTERN_MAX_SIDE = 1024;
export interface LayerPatternImageRef { hash: string; width: number; height: number }
export interface LayerPatternOverlayEffect {
  enabled: boolean;
  opacity: number;
  blendMode: LayerEffectOverlayBlendMode;
  /** One of the built-in patterns, used when there is no image of one's own */
  pattern: LayerPatternId;
  image?: LayerPatternImageRef | null;
  /** Of the built-in shapes (papers and images have their own colours) */
  color: string;
  /** 1: one pattern pixel on one canvas pixel */
  scale: number;
  /** Degrees, clockwise */
  angle: number;
}

/** A pattern tile, premultiplied RGBA */
export interface LayerPatternTile { width: number; height: number; data: Uint8Array }

export const DEFAULT_LAYER_GRADIENT_OVERLAY_EFFECT: LayerGradientOverlayEffect = {
  enabled: false, opacity: 1, blendMode: 'normal', shape: 'linear', edgeMode: 'clamp',
  stops: [{ offset: 0, color: '#6366F1', opacity: 1 }, { offset: 1, color: '#F472B6', opacity: 1 }],
  start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 },
};
export const DEFAULT_LAYER_PATTERN_OVERLAY_EFFECT: LayerPatternOverlayEffect = {
  enabled: false, opacity: 0.6, blendMode: 'normal', pattern: 'dots', color: '#111827', scale: 1, angle: 0,
};

const round = (value: number, steps: number) => Math.round(value * steps) / steps;
const num = (value: unknown, fallback: number, min: number, max: number): number | null => {
  const n = value ?? fallback;
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null;
};
export const effectBlend = (value: unknown, fallback: LayerEffectOverlayBlendMode): LayerEffectOverlayBlendMode | null =>
  (value === undefined ? fallback : LAYER_EFFECT_BLENDS.includes(value as LayerEffectOverlayBlendMode) ? value as LayerEffectOverlayBlendMode : null);

export function normalizeGradientOverlay(input: unknown): LayerGradientOverlayEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>, def = DEFAULT_LAYER_GRADIENT_OVERLAY_EFFECT;
  if (typeof r.enabled !== 'boolean') return null;
  const opacity = num(r.opacity, def.opacity, 0, 1), blendMode = effectBlend(r.blendMode, def.blendMode);
  const shape = (r.shape ?? def.shape) as LayerGradientShape, edgeMode = (r.edgeMode ?? def.edgeMode) as LayerGradientEdge;
  if (opacity === null || !blendMode || !LAYER_GRADIENT_SHAPES.includes(shape) || !LAYER_GRADIENT_EDGES.includes(edgeMode)) return null;
  const point = (value: unknown, fallback: { x: number; y: number }) => {
    const p = (value ?? fallback) as { x?: unknown; y?: unknown };
    const x = num(p.x, fallback.x, -4, 5), y = num(p.y, fallback.y, -4, 5);
    return x === null || y === null ? null : { x: round(x, 1e5), y: round(y, 1e5) };
  };
  const start = point(r.start, def.start), end = point(r.end, def.end);
  const raw = r.stops ?? def.stops;
  if (!start || !end || !Array.isArray(raw) || raw.length < 2 || raw.length > MAX_LAYER_GRADIENT_STOPS) return null;
  const stops: LayerGradientStop[] = [];
  for (const stop of raw as Array<Partial<LayerGradientStop> | null>) {
    const offset = num(stop?.offset, 0, 0, 1), color = normalizeHexColor(stop?.color), alpha = num(stop?.opacity, 1, 0, 1);
    if (offset === null || !color || alpha === null) return null;
    stops.push({ offset: round(offset, 1e4), color, opacity: round(alpha, 1000) });
  }
  stops.sort((a, b) => a.offset - b.offset);
  return { enabled: r.enabled, opacity: round(opacity, 1000), blendMode, shape, edgeMode, stops, start, end };
}

export function normalizePatternOverlay(input: unknown): LayerPatternOverlayEffect | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>, def = DEFAULT_LAYER_PATTERN_OVERLAY_EFFECT;
  if (typeof r.enabled !== 'boolean') return null;
  const opacity = num(r.opacity, def.opacity, 0, 1), blendMode = effectBlend(r.blendMode, def.blendMode);
  const pattern = (r.pattern ?? def.pattern) as LayerPatternId, color = normalizeHexColor(r.color ?? def.color);
  const scale = num(r.scale, def.scale, 0.05, 10), angle = num(r.angle, def.angle, -180, 180);
  const known = (LAYER_PATTERN_SHAPES as readonly string[]).includes(pattern) || (PAPER_TEXTURE_KINDS as readonly string[]).includes(pattern);
  if (opacity === null || !blendMode || !known || !color || scale === null || angle === null) return null;
  const image = r.image as LayerPatternImageRef | null | undefined;
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= LAYER_PATTERN_MAX_SIDE;
  if (image != null && (!isAttachmentHash(image.hash) || !side(image.width) || !side(image.height))) return null;
  return {
    enabled: r.enabled, opacity: round(opacity, 1000), blendMode, pattern, color, scale: round(scale, 1000), angle: round(angle, 10),
    ...(image ? { image: { hash: image.hash, width: image.width, height: image.height } } : {}),
  };
}

/* ---------- Gradient ---------- */

export interface GradientSampler { (px: number, py: number, out: Float32Array): void }

/** Colour (0..1, not premultiplied) and strength of the gradient at a canvas position */
export function gradientSampler(effect: LayerGradientOverlayEffect, canvasWidth: number, canvasHeight: number): GradientSampler {
  const sx = effect.start.x * canvasWidth, sy = effect.start.y * canvasHeight;
  const dx = effect.end.x * canvasWidth - sx, dy = effect.end.y * canvasHeight - sy;
  const length2 = Math.max(1e-6, dx * dx + dy * dy);
  const stops = effect.stops.map((stop) => [stop.offset, ...hexToRgb01(stop.color), stop.opacity]);
  const { shape, edgeMode } = effect;
  return (px, py, out) => {
    const x = px - sx, y = py - sy;
    // Along the line and across it, in line lengths; an ellipse is half as wide as it is long
    const u = (x * dx + y * dy) / length2, v = (y * dx - x * dy) / length2 * (shape === 'ellipse' ? 2 : 1);
    let t = shape === 'linear' ? u : Math.hypot(u, v);
    if (edgeMode === 'none' && (t < 0 || t > 1)) { out.fill(0); return; }
    if (edgeMode === 'repeat') t -= Math.floor(t);
    else if (edgeMode === 'mirror') t = 1 - Math.abs(t - 2 * Math.floor(t / 2) - 1);
    let from = stops[0], to = from;
    for (const stop of stops) {
      to = stop;
      if (t < stop[0]) break;
      from = stop;
    }
    const span = to[0] - from[0], f = span > 1e-6 ? Math.max(0, Math.min(1, (t - from[0]) / span)) : 0;
    for (let c = 0; c < 4; c++) out[c] = from[c + 1] + (to[c + 1] - from[c + 1]) * f;
  };
}

/* ---------- Pattern ---------- */

const SHAPE_SIZE = 64;

/** How much of the pattern covers a spot of its tile, both from 0 to 64 */
function shapeAt(id: LayerPatternShape, x: number, y: number): number {
  /** Soft over one pixel; `d` below 0 is inside */
  const edge = (d: number) => Math.max(0, Math.min(1, 0.5 - d));
  const near = (v: number, period: number) => Math.abs(v - period * Math.round(v / period));
  switch (id) {
    case 'dots': return Math.max(edge(Math.hypot(near(x, 32), near(y, 32)) - 7), edge(Math.hypot(near(x - 16, 32), near(y - 16, 32)) - 7));
    case 'lines': return edge(near(x, 16) - 4);
    case 'grid': return edge(Math.min(near(x, 32), near(y, 32)) - 1.5);
    case 'checker': {
      const a = edge(near(x, 64) - 16), b = edge(near(y, 64) - 16);
      return a * b + (1 - a) * (1 - b);
    }
    case 'waves': return edge((Math.abs(near(y - 5 * Math.sin((x / 32) * Math.PI), 16)) - 2) * 0.72);
    case 'scales': {
      // Rows of overlapping discs; the lowest one that covers the spot is in front
      for (let row = Math.floor(y / 16) + 2; row >= Math.floor(y / 16) - 1; row--) {
        const d = Math.hypot(near(x - (row % 2 ? 16 : 0), 32), y - row * 16);
        if (y <= row * 16 + 0.5 && d < 17.5) return edge(Math.abs(d - 16) - 1.5);
      }
      return 0;
    }
    case 'bricks': {
      const row = Math.floor(y / 16);
      return edge(Math.min(near(y, 16), near(x - (row % 2 ? 16 : 0), 32)) - 1.25);
    }
    case 'hatch': return Math.max(edge((near(x + y, 16) - 1.6) * Math.SQRT1_2), edge((near(x - y, 16) - 1.6) * Math.SQRT1_2));
  }
}

const images = new Map<string, LayerPatternTile>();
const imageListeners = new Set<(hash: string) => void>();
/** Hands over a pattern image once it is loaded. Until then the overlay is left out */
export function provideLayerPatternImage(hash: string, tile: LayerPatternTile): void {
  images.delete(hash);
  images.set(hash, tile);
  // Large tiles add up: the ones not used for longest go first
  while (images.size > 24) images.delete(images.keys().next().value!);
  for (const listener of [...imageListeners]) listener(hash);
}
export const hasLayerPatternImage = (hash: string): boolean => images.has(hash);
export function onLayerPatternImage(listener: (hash: string) => void): () => void {
  imageListeners.add(listener);
  return () => { imageListeners.delete(listener); };
}

/** A pattern image as a layer attachment: straight RGBA behind one byte saying how it is packed */
export function packPatternImage(rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const raw = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const { compression, data } = compressTileBuffer(raw, 'lz4');
  const smaller = compression === 'lz4' && data.length < raw.length;
  const out = new Uint8Array((smaller ? data : raw).length + 1);
  out[0] = smaller ? 1 : 0;
  out.set(smaller ? data : raw, 1);
  return out;
}
export function unpackPatternImage(ref: LayerPatternImageRef, bytes: Uint8Array): LayerPatternTile | null {
  const size = ref.width * ref.height * 4;
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) return null;
  const body = bytes.subarray(1);
  let rgba: Uint8Array;
  try { rgba = bytes[0] === 1 ? decompressTileBuffer(body, 'lz4', size) : body; } catch { return null; }
  if (rgba.length !== size) return null;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 4) {
    const a = data[i + 3] = rgba[i + 3];
    for (let c = 0; c < 3; c++) data[i + c] = Math.round((rgba[i + c] * a) / 255);
  }
  return { width: ref.width, height: ref.height, data };
}

/** Makes a tile smaller by averaging, so that a shrunken pattern does not glitter */
function shrink(tile: LayerPatternTile, scale: number): LayerPatternTile {
  const width = Math.max(1, Math.ceil(tile.width * scale)), height = Math.max(1, Math.ceil(tile.height * scale));
  if (width >= tile.width && height >= tile.height) return tile;
  const data = new Uint8Array(width * height * 4);
  const sum = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    const y0 = (y * tile.height) / height, y1 = ((y + 1) * tile.height) / height;
    for (let x = 0; x < width; x++) {
      const x0 = (x * tile.width) / width, x1 = ((x + 1) * tile.width) / width;
      sum.fill(0);
      for (let sy = Math.floor(y0); sy < y1; sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < x1; sx++) {
          const w = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx)), i = (sy * tile.width + sx) * 4;
          for (let c = 0; c < 4; c++) sum[c] += tile.data[i + c] * w;
        }
      }
      for (let c = 0; c < 4; c++) data[(y * width + x) * 4 + c] = Math.round(sum[c] / ((x1 - x0) * (y1 - y0)));
    }
  }
  return { width, height, data };
}

const tiles = new Map<string, LayerPatternTile>();
/** The tile ready to be laid, already shrunk for scales below 1. null: its image has not arrived */
export function layerPatternTile(effect: LayerPatternOverlayEffect): LayerPatternTile | null {
  const shape = !effect.image && (LAYER_PATTERN_SHAPES as readonly string[]).includes(effect.pattern);
  const scale = Math.min(1, effect.scale);
  const key = `${effect.image?.hash ?? effect.pattern}|${shape ? effect.color : ''}|${scale}`;
  let tile = tiles.get(key);
  if (tile) return tile;
  let base: LayerPatternTile | undefined;
  if (effect.image) base = images.get(effect.image.hash);
  else if (shape) {
    const rgb = hexToRgb01(effect.color);
    const data = new Uint8Array(SHAPE_SIZE * SHAPE_SIZE * 4);
    for (let i = 0; i < SHAPE_SIZE * SHAPE_SIZE; i++) {
      const cover = shapeAt(effect.pattern as LayerPatternShape, (i % SHAPE_SIZE) + 0.5, Math.floor(i / SHAPE_SIZE) + 0.5);
      for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(rgb[c] * cover * 255);
      data[i * 4 + 3] = Math.round(cover * 255);
    }
    base = { width: SHAPE_SIZE, height: SHAPE_SIZE, data };
  } else base = { width: PAPER_TEXTURE_SIZE, height: PAPER_TEXTURE_SIZE, data: paperTextureRgba(effect.pattern as PaperTextureKind) };
  if (!base) return null;
  tile = shrink(base, scale);
  tiles.set(key, tile);
  if (tiles.size > 24) tiles.delete(tiles.keys().next().value!);
  return tile;
}

/** Size of one repeat in canvas pixels */
export function layerPatternPeriod(effect: LayerPatternOverlayEffect): { width: number; height: number } {
  const base = effect.image ?? ((LAYER_PATTERN_SHAPES as readonly string[]).includes(effect.pattern)
    ? { width: SHAPE_SIZE, height: SHAPE_SIZE } : { width: PAPER_TEXTURE_SIZE, height: PAPER_TEXTURE_SIZE });
  return { width: base.width * effect.scale, height: base.height * effect.scale };
}

/** Colour (0..1, not premultiplied) and strength of the pattern at a canvas position */
export function patternSampler(effect: LayerPatternOverlayEffect): GradientSampler | null {
  const tile = layerPatternTile(effect);
  if (!tile) return null;
  const { width, height, data } = tile, period = layerPatternPeriod(effect);
  const turn = (effect.angle * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
  const wrap = (v: number, n: number) => ((v % n) + n) % n;
  return (px, py, out) => {
    const u = ((px * cos + py * sin) / period.width) * width - 0.5, v = ((py * cos - px * sin) / period.height) * height - 0.5;
    const x = Math.floor(u), y = Math.floor(v), fx = u - x, fy = v - y;
    const x0 = wrap(x, width), x1 = wrap(x + 1, width), y0 = wrap(y, height) * width, y1 = wrap(y + 1, height) * width;
    for (let c = 0; c < 4; c++) {
      const top = data[(y0 + x0) * 4 + c] * (1 - fx) + data[(y0 + x1) * 4 + c] * fx;
      const bottom = data[(y1 + x0) * 4 + c] * (1 - fx) + data[(y1 + x1) * 4 + c] * fx;
      out[c] = (top * (1 - fy) + bottom * fy) / 255;
    }
    if (out[3] > 0) for (let c = 0; c < 3; c++) out[c] = Math.min(1, out[c] / out[3]);
  };
}
