import { Container, Sprite, type Texture } from 'pixi.js';

/**
 * v1.6.0 Phase 2.2 — predicted stroke overlay.
 *
 * Chromium reports up to a few `getPredictedEvents()` samples ahead of the latest real pointer
 * position. Drawing the first (at most two) of them on a purely local PixiJS container hides about
 * one frame of input latency. The overlay never touches layer tiles, undo history or multiplayer
 * packets: it is cleared after two animation ticks and redrawn from the next real pointer event.
 */

export const PREDICTED_STROKE_KEY = 'atelier_predicted_stroke_v1';
export const MAX_PREDICTED_POINTS = 2;
/** A prediction further than this from the last real sample is an overshoot and is dropped. */
export const MAX_PREDICTION_DISTANCE_PX = 160;
/** Heavier smoothing intentionally trails the pen; a prediction would detach from the stroke. */
export const MAX_PREDICTION_STABILIZER_LEVEL = 3;

export interface PredictionSample {
  clientX: number;
  clientY: number;
  pressure?: number;
  timeStamp?: number;
}

export interface PredictionFilterOptions {
  max?: number;
  maxDistancePx?: number;
}

/**
 * Keeps at most two usable predicted samples ahead of the last real sample: finite coordinates,
 * not older than the real sample, not duplicates, and no overshoot beyond `maxDistancePx`.
 */
export function filterPredictedSamples(
  last: PredictionSample | null | undefined,
  predicted: readonly PredictionSample[] | null | undefined,
  options: PredictionFilterOptions = {},
): PredictionSample[] {
  if (!last || !predicted || predicted.length === 0) return [];
  if (!Number.isFinite(last.clientX) || !Number.isFinite(last.clientY)) return [];
  const max = Math.max(0, Math.min(MAX_PREDICTED_POINTS, Math.floor(options.max ?? MAX_PREDICTED_POINTS)));
  const maxDistance = options.maxDistancePx ?? MAX_PREDICTION_DISTANCE_PX;
  const out: PredictionSample[] = [];
  let previous = last;
  for (const sample of predicted) {
    if (out.length >= max) break;
    if (!sample || !Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY)) continue;
    if (sample.timeStamp !== undefined && last.timeStamp !== undefined && sample.timeStamp < last.timeStamp) continue;
    if (Math.hypot(sample.clientX - last.clientX, sample.clientY - last.clientY) > maxDistance) break;
    if (Math.hypot(sample.clientX - previous.clientX, sample.clientY - previous.clientY) < 0.5) continue;
    out.push(sample);
    previous = sample;
  }
  return out;
}

/** `PointerEvent.getPredictedEvents()` where available (Chromium); an empty list elsewhere. */
export function readPredictedEvents(event: unknown): PredictionSample[] {
  const source = event as { getPredictedEvents?: () => PredictionSample[] } | null | undefined;
  if (!source || typeof source.getPredictedEvents !== 'function') return [];
  try {
    return source.getPredictedEvents() ?? [];
  } catch {
    return [];
  }
}

// ---------- Setting (local only) ----------

const listeners = new Set<() => void>();
let cachedEnabled: boolean | undefined;

function readEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(PREDICTED_STROKE_KEY);
    return raw === null ? true : raw !== '0';
  } catch {
    return true;
  }
}

export function getPredictedStrokeEnabled(): boolean {
  if (cachedEnabled === undefined) cachedEnabled = readEnabled();
  return cachedEnabled;
}

export function setPredictedStrokeEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  if (next === getPredictedStrokeEnabled()) return next;
  cachedEnabled = next;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PREDICTED_STROKE_KEY, next ? '1' : '0');
  } catch {
    // Storage may be unavailable (private mode); the session value still applies.
  }
  listeners.forEach((listener) => listener());
  return next;
}

export function subscribePredictedStroke(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test hook: forget the cached value so the next read comes from storage. */
export function resetPredictedStrokeCache(): void {
  cachedEnabled = undefined;
}

// ---------- Overlay ----------

export interface PredictedStrokeStyle {
  /** CSS hex color of the brush */
  color: string;
  /** Head dab diameter in canvas pixels */
  size: number;
  /** 0..1 brush opacity */
  opacity: number;
}

export interface CanvasPoint {
  x: number;
  y: number;
}

type FrameScheduler = (callback: () => void) => unknown;

const MAX_OVERLAY_SPRITES = 48;

function parseHexColor(color: string): number {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return 0xffffff;
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
  return parseInt(full, 16);
}

/** Dab centres along the polyline `from → points`, spaced by a quarter of the dab size. */
export function predictedDabPositions(from: CanvasPoint, points: readonly CanvasPoint[], size: number, limit = MAX_OVERLAY_SPRITES): CanvasPoint[] {
  const spacing = Math.max(1, size * 0.25);
  const out: CanvasPoint[] = [];
  let start = from;
  for (const end of points) {
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(length / spacing));
    for (let i = 1; i <= steps && out.length < limit; i++) {
      const t = i / steps;
      out.push({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t });
    }
    start = end;
  }
  return out;
}

/**
 * Local-only PixiJS overlay (`predictedStrokeContainer`) in canvas coordinates. Each `show()`
 * replaces the previous prediction and schedules a clear after two animation ticks.
 */
export class PredictedStrokeOverlay {
  readonly container = new Container();
  private readonly sprites: Sprite[] = [];
  private clearPending = false;
  private clearTicksRemaining = 0;
  private visibleCount = 0;
  private destroyed = false;

  constructor(
    private readonly getTipTexture: () => Texture,
    private readonly requestRender: () => void = () => {},
    private readonly scheduleFrame: FrameScheduler = (cb) =>
      (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16)),
  ) {
    this.container.label = 'predictedStrokeContainer';
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  get isVisible(): boolean {
    return this.container.visible && this.visibleCount > 0;
  }

  get dabCount(): number {
    return this.visibleCount;
  }

  show(from: CanvasPoint, points: readonly CanvasPoint[], style: PredictedStrokeStyle): void {
    if (this.destroyed) return;
    const size = Math.max(1, style.size);
    const positions = predictedDabPositions(from, points, size);
    if (!positions.length) {
      this.clear();
      return;
    }
    const texture = this.getTipTexture();
    const tint = parseHexColor(style.color);
    // A tentative look: clearly lighter than the committed stroke underneath.
    const alpha = Math.max(0.12, Math.min(0.6, style.opacity * 0.55));
    for (let i = 0; i < positions.length; i++) {
      let sprite = this.sprites[i];
      if (!sprite) {
        sprite = new Sprite(texture);
        sprite.anchor.set(0.5);
        this.sprites.push(sprite);
        this.container.addChild(sprite);
      }
      if (sprite.texture !== texture) sprite.texture = texture;
      sprite.visible = true;
      sprite.position.set(positions[i].x, positions[i].y);
      sprite.width = size;
      sprite.height = size;
      sprite.tint = tint;
      sprite.alpha = alpha;
    }
    for (let i = positions.length; i < this.visibleCount; i++) this.sprites[i].visible = false;
    this.visibleCount = positions.length;
    this.container.visible = true;
    // Allow one paint before expiry. A new prediction renews the same pending tick.
    this.clearTicksRemaining = 2;
    if (!this.clearPending) {
      this.clearPending = true;
      this.scheduleFrame(this.tickClear);
    }
    this.requestRender();
  }

  private readonly tickClear = () => {
    if (this.clearTicksRemaining > 0 && --this.clearTicksRemaining > 0) {
      this.scheduleFrame(this.tickClear);
      return;
    }
    this.clearPending = false;
    if (!this.destroyed) this.clear();
  };

  clear(): void {
    this.clearTicksRemaining = 0;
    if (!this.container.visible && this.visibleCount === 0) return;
    for (const sprite of this.sprites) sprite.visible = false;
    this.visibleCount = 0;
    this.container.visible = false;
    this.requestRender();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTicksRemaining = 0;
    this.visibleCount = 0;
    this.container.destroy({ children: true });
    this.sprites.length = 0;
  }
}
