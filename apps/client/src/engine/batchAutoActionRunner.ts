import { CANVAS_MAX_DIMENSION } from '@atelier/shared';
import {
  DEFAULT_TILE_SIZE,
  PIXEL_FILTER_RUNNERS,
  applyAdjustmentStep,
  applyLayerEffectsToRgba,
  blendAdjustmentRgb,
  compileAdjustment,
  compressTileBuffer,
  distanceField,
  normalizeHexColor,
  runPixelFilter,
  sampleBezierSegment,
  tidyLayerModels,
  withFolderBorders,
  tileToRgba,
  type CanvasModel,
  type CanvasUnit,
  type LayerModel,
  type TileData,
  type VectorStroke,
} from '@atelier/shared';
import {
  AutoActionStepError,
  acquireAutoActionPlayback,
  autoActionRecorder,
  playAutoAction,
  type AutoAction,
  type AutoActionErrorCode,
  type AutoActionHost,
  type AutoActionParams,
} from './ActionRecorder';
import type { ExportFormat } from './ExportEngine';
import type { UnpackedLuminaProject } from './LuminaProjectEngine';
import { LayerHierarchy } from './layerHierarchy';
import { filterStraightPixels, readyFilterMaskImages } from './filterMaskBake';
import {
  cropRgbaToMinimalBounds,
  decodePngToRgba,
  downsampleRgbaBox,
  encodeOraDocument,
  encodeRgbaToPng,
  type OraNodeInput,
} from './oraCodecCore';
import { listAllExportPresets, type ExportPreset } from './exportPresets';
import {
  computeExportDimensions, embedDpiInBmp, embedDpiInJpeg, embedDpiInPng, readDpiFromJpeg, readDpiFromPng,
} from './imageExportMetadata';
import { getAnchorDef, type AnchorKey } from '../utils/canvasResize';

export interface BatchLayerTarget {
  id: string;
  name: string;
  editable?: boolean;
}

export type BatchLayerItemStatus = 'success' | 'skipped' | 'failed' | 'cancelled';

export interface BatchLayerItemResult {
  layerId: string;
  layerName: string;
  status: BatchLayerItemStatus;
  executedSteps: number;
  errorCode?: AutoActionErrorCode;
  errorMessage?: string;
  durationMs: number;
}

export interface BatchLayerProgress {
  /** Zero-based position in the supplied target list. */
  currentIndex: number;
  total: number;
  completed: number;
  layerId: string;
  layerName: string;
  /** Number of enabled steps completed on the current layer. */
  stepIndex: number;
  stepTotal: number;
  percent: number;
}

export interface BatchLayerSummary {
  groupId: string | null;
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
  cancelled: number;
  aborted: boolean;
  results: BatchLayerItemResult[];
}

export interface BatchLayerExecutionAdapter {
  selectLayer(layerId: string): Promise<boolean> | boolean;
  host: AutoActionHost;
  canProcessLayer?(layerId: string): boolean;
}

export interface BatchLayerOptions {
  signal?: AbortSignal;
  rollbackOnCancel?: boolean;
  rollbackOnAllFailed?: boolean;
  continueOnError?: boolean;
  onProgress?: (progress: BatchLayerProgress) => void;
}

let batchSequence = 0;
function batchId(prefix: string): string {
  return `${prefix}_${Date.now()}_${++batchSequence}`;
}

function abortIfRequested(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AutoActionStepError('cancelled');
}

async function yieldForCancellation(signal?: AbortSignal): Promise<void> {
  if (!signal) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  abortIfRequested(signal);
}

function itemError(error: unknown): { errorCode: AutoActionErrorCode; errorMessage?: string } {
  return {
    errorCode: error instanceof AutoActionStepError ? error.code : 'unknown',
    ...(error instanceof Error && error.message ? { errorMessage: error.message } : {}),
  };
}

function itemTotals(results: readonly { status: BatchLayerItemStatus }[]) {
  const counts = { success: 0, skipped: 0, failed: 0, cancelled: 0 };
  for (const item of results) counts[item.status]++;
  return {
    total: results.length, succeeded: counts.success, skipped: counts.skipped,
    failed: counts.failed, cancelled: counts.cancelled,
  };
}

export async function runBatchAutoActionOnLayers(
  action: AutoAction,
  targets: readonly BatchLayerTarget[],
  adapter: BatchLayerExecutionAdapter,
  options: BatchLayerOptions = {},
): Promise<BatchLayerSummary> {
  const { signal, rollbackOnCancel = true, rollbackOnAllFailed = false, continueOnError = true } = options;
  const results: BatchLayerItemResult[] = [];
  const total = targets.length;
  const stepTotal = action.steps.filter((step) => step.enabled).length;
  const resultFor = (target: BatchLayerTarget, status: BatchLayerItemStatus): BatchLayerItemResult => ({
    layerId: target.id, layerName: target.name, status, durationMs: 0, executedSteps: 0,
  });
  if (total === 0 || signal?.aborted) {
    const cancelled = targets.map((target) => resultFor(target, 'cancelled'));
    return { groupId: null, ...itemTotals(cancelled), aborted: Boolean(signal?.aborted), results: cancelled };
  }
  const release = acquireAutoActionPlayback();
  if (!release) {
    const busy = targets.map((target) => ({ ...resultFor(target, 'failed'), errorCode: 'busy' as const }));
    return { groupId: null, ...itemTotals(busy), aborted: false, results: busy };
  }
  const groupId = batchId('batch_auto_action');
  let aborted = false;
  let stopped = false;
  const report = (target: BatchLayerTarget, currentIndex: number, stepIndex: number, complete = false) => {
    options.onProgress?.({
      currentIndex, total, completed: results.length,
      layerId: target.id, layerName: target.name, stepIndex, stepTotal,
      percent: 100 * (currentIndex + (complete ? 1 : stepTotal ? stepIndex / stepTotal : 0)) / total,
    });
  };
  try {
    await autoActionRecorder.runSuppressed(async () => {
      adapter.host.beginUndoGroup(groupId);
      try {
        for (const [index, target] of targets.entries()) {
          if (signal?.aborted || aborted) {
            aborted = true;
            results.push(resultFor(target, 'cancelled'));
            continue;
          }
          const result = resultFor(target, 'skipped');
          if (stopped) {
            results.push(result);
            report(target, index, 0, true);
            continue;
          }
          const started = Date.now();
          try {
            report(target, index, 0);
            abortIfRequested(signal);
            if (target.editable !== false && adapter.canProcessLayer?.(target.id) !== false) {
              abortIfRequested(signal);
              let selected = false;
              try {
                selected = await adapter.selectLayer(target.id);
              } catch (error) {
                if (isBatchCancellation(error, signal)) throw new AutoActionStepError('cancelled');
                Object.assign(result, itemError(error));
              }
              abortIfRequested(signal);
              if (selected) {
                const outcome = await playAutoAction(action, {
                  ...adapter.host,
                  async execute(step, context) {
                    await yieldForCancellation(signal);
                    await adapter.host.execute(step, context);
                    result.executedSteps++;
                  },
                }, {
                  signal, allowNested: true, manageUndoGroup: false,
                  onProgress: (stepIndex) => report(target, index, stepIndex),
                });
                if (!outcome.ok) throw new AutoActionStepError(outcome.code, outcome.message);
                result.status = 'success';
              }
            }
          } catch (error) {
            Object.assign(result, itemError(signal?.aborted ? new AutoActionStepError('cancelled') : error));
            aborted = result.errorCode === 'cancelled';
            result.status = aborted ? 'cancelled' : 'failed';
            stopped = !continueOnError;
          }
          result.durationMs = Date.now() - started;
          results.push(result);
          if (!aborted) report(target, index, result.executedSteps, true);
        }
      } finally {
        try {
          adapter.host.endUndoGroup();
        } finally {
          aborted ||= Boolean(signal?.aborted);
          if ((aborted && rollbackOnCancel)
              || (rollbackOnAllFailed && results.some((item) => item.status === 'failed')
                  && results.every((item) => item.status !== 'success'))) {
            await adapter.host.rollbackUndoGroup(groupId);
          }
        }
      }
    });
    return { groupId, ...itemTotals(results), aborted, results };
  } finally {
    release();
  }
}

export interface OffscreenBatchLayer {
  layer: LayerModel;
  /** Straight-alpha, row-major RGBA, including for imported premultiplied tiles. */
  rgba: Uint8ClampedArray;
  vectorStrokes?: VectorStroke[];
  /** Editable text was loaded without a pixel cache or a text renderer. */
  needsTextRasterization?: boolean;
}

export interface OffscreenBatchDocument {
  width: number;
  height: number;
  bgColor: string;
  dpi: number;
  unit: CanvasUnit;
  layers: OffscreenBatchLayer[];
  activeLayerId: string | null;
  selectionMask: Uint8Array | null;
  requestedExportPreset?: AutoActionParams['export.preset'] | null;
  title?: string;
  storyboard?: UnpackedLuminaProject['storyboard'];
}

export interface OffscreenAutoActionOptions {
  /** Receives a writable copy. Return false to fall through to the built-in filter. */
  applyFilter?: (
    params: AutoActionParams['filter.apply'],
    image: BatchRasterImage,
    signal?: AbortSignal,
  ) => Promise<Uint8ClampedArray | Uint8Array | boolean | void> | Uint8ClampedArray | Uint8Array | boolean | void;
}

function assertDimensions(width: number, height: number, limit = CANVAS_MAX_DIMENSION): void {
  if (!Number.isInteger(width) || width < 1 || width > limit
      || !Number.isInteger(height) || height < 1 || height > limit) {
    throw new Error('Invalid offscreen canvas dimensions.');
  }
}

function layerModel(name: string, canvasId: string): LayerModel {
  const now = Date.now();
  return {
    id: batchId('batch_layer'), canvasId, parentId: null, ownerId: null, name,
    layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
    alphaLocked: false, clipToBelow: false, sortOrder: 0, aclMode: 'owner_only', isPublic: false,
    createdAt: now, updatedAt: now,
  };
}

function colorBytes(color: string): [number, number, number, number] {
  const hex = normalizeHexColor(color);
  const rgba = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color.trim());
  if (rgba) return [1, 2, 3, 4].map((n) => Number.parseInt(rgba[n], 16)) as ReturnType<typeof colorBytes>;
  if (!hex) return [0, 0, 0, 0];
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16), 255];
}

function compositePixel(
  target: Uint8ClampedArray, i: number, r: number, g: number, b: number, sa: number,
  mode: LayerModel['blendMode'],
): void {
  if (sa <= 0) return;
  const da = target[i + 3] / 255;
  if (da === 0 || (mode === 'normal' && sa === 1)) {
    target[i] = r;
    target[i + 1] = g;
    target[i + 2] = b;
    target[i + 3] = Math.round(sa * 255);
    return;
  }
  if (mode === 'add') {
    const alpha = Math.min(1, sa + da);
    target[i] = Math.round((r * sa + target[i] * da) / alpha);
    target[i + 1] = Math.round((g * sa + target[i + 1] * da) / alpha);
    target[i + 2] = Math.round((b * sa + target[i + 2] * da) / alpha);
    target[i + 3] = Math.round(alpha * 255);
    return;
  }
  const outAlpha = sa + da * (1 - sa);
  const dstWeight = da * (1 - sa);
  const blended = mode === 'normal' ? null : blendAdjustmentRgb(
    [r / 255, g / 255, b / 255],
    [target[i] / 255, target[i + 1] / 255, target[i + 2] / 255],
    mode,
  );
  const srcWeight = blended ? sa * (1 - da) : sa;
  const overlap = sa * da * 255;
  target[i] = Math.round((r * srcWeight + target[i] * dstWeight + (blended?.[0] ?? 0) * overlap) / outAlpha);
  target[i + 1] = Math.round((g * srcWeight + target[i + 1] * dstWeight + (blended?.[1] ?? 0) * overlap) / outAlpha);
  target[i + 2] = Math.round((b * srcWeight + target[i + 2] * dstWeight + (blended?.[2] ?? 0) * overlap) / outAlpha);
  target[i + 3] = Math.round(outAlpha * 255);
}

function rgbaBlit(
  source: Uint8ClampedArray | Uint8Array, sourceWidth: number, sourceHeight: number,
  target: Uint8ClampedArray, width: number, height: number, x: number, y: number,
): void {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(width, x + sourceWidth);
  const bottom = Math.min(height, y + sourceHeight);
  if (right <= left || bottom <= top) return;
  for (let row = top; row < bottom; row++) {
    const start = ((row - y) * sourceWidth + left - x) * 4;
    target.set(source.subarray(start, start + (right - left) * 4), (row * width + left) * 4);
  }
}

function toStraightAlpha(pixels: Uint8Array): Uint8ClampedArray {
  const output = new Uint8ClampedArray(pixels);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha === 0 || alpha === 255) continue;
    for (let channel = 0; channel < 3; channel++) output[i + channel] = Math.round(pixels[i + channel] * 255 / alpha);
  }
  return output;
}

function toPremultipliedAlpha(pixels: Uint8ClampedArray): Uint8Array {
  const output = new Uint8Array(pixels);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha === 255) continue;
    for (let channel = 0; channel < 3; channel++) output[i + channel] = Math.round(pixels[i + channel] * alpha / 255);
  }
  return output;
}

function rasterizeVectorStrokes(strokes: readonly VectorStroke[], width: number, height: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (const stroke of strokes) {
    const [r, g, b, a] = colorBytes(stroke.color);
    const opacity = Math.max(0, Math.min(1, stroke.opacity)) * a / 255;
    const coverage = new Map<number, number>();
    const drawSegment = (x: number, y: number, endX: number, endY: number, fromWidth: number, toWidth: number) => {
      const padding = Math.max(fromWidth, toWidth) / 2 + 1;
      const dx = endX - x;
      const dy = endY - y;
      const length2 = dx * dx + dy * dy;
      for (let row = Math.max(0, Math.floor(Math.min(y, endY) - padding));
        row < Math.min(height, Math.ceil(Math.max(y, endY) + padding)); row++) {
        for (let col = Math.max(0, Math.floor(Math.min(x, endX) - padding));
          col < Math.min(width, Math.ceil(Math.max(x, endX) + padding)); col++) {
          const px = col + 0.5 - x;
          const py = row + 0.5 - y;
          const t = length2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
          const radius = (fromWidth + (toWidth - fromWidth) * t) / 2;
          const amount = Math.min(1, radius + 0.5 - Math.hypot(px - t * dx, py - t * dy));
          const index = (row * width + col) * 4;
          if (amount > (coverage.get(index) ?? 0)) coverage.set(index, amount);
        }
      }
    };
    for (let index = 0; index < stroke.anchors.length; index++) {
      const from = stroke.anchors[index];
      const to = stroke.anchors[index + 1];
      if (!to) {
        if (index === 0) drawSegment(from.x, from.y, from.x, from.y, from.width, from.width);
        break;
      }
      const first = { x: from.cp2x ?? from.x, y: from.cp2y ?? from.y };
      const second = { x: to.cp1x ?? to.x, y: to.cp1y ?? to.y };
      const length = Math.hypot(from.x - first.x, from.y - first.y)
        + Math.hypot(first.x - second.x, first.y - second.y) + Math.hypot(second.x - to.x, second.y - to.y);
      const count = Math.max(2, Math.min(256, Math.ceil(length / 3)));
      const samples = sampleBezierSegment(from, first, second, to, count);
      for (let part = 0; part < samples.length - 1; part++) {
        const delta = (to.width - from.width) / count;
        drawSegment(samples[part].x, samples[part].y, samples[part + 1].x, samples[part + 1].y,
          from.width + delta * part, from.width + delta * (part + 1));
      }
    }
    for (const [index, amount] of coverage) compositePixel(pixels, index, r, g, b, opacity * amount, 'normal');
  }
  return pixels;
}

function mapVectorStrokes(
  strokes: VectorStroke[] | undefined, mapX: (x: number) => number, mapY: (y: number) => number,
): VectorStroke[] | undefined {
  return strokes?.map((stroke) => {
    const xs = [mapX(stroke.bounds.minX), mapX(stroke.bounds.maxX)];
    const ys = [mapY(stroke.bounds.minY), mapY(stroke.bounds.maxY)];
    return {
      ...stroke,
      anchors: stroke.anchors.map((anchor) => ({
        ...anchor, x: mapX(anchor.x), y: mapY(anchor.y),
        ...(anchor.cp1x === undefined ? {} : { cp1x: mapX(anchor.cp1x) }),
        ...(anchor.cp1y === undefined ? {} : { cp1y: mapY(anchor.cp1y) }),
        ...(anchor.cp2x === undefined ? {} : { cp2x: mapX(anchor.cp2x) }),
        ...(anchor.cp2y === undefined ? {} : { cp2y: mapY(anchor.cp2y) }),
      })),
      bounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
    };
  });
}

function alphaCoverage(mask: OffscreenBatchLayer | undefined, index: number): number {
  if (!mask?.layer.isVisible) return 1;
  const coverage = mask.rgba[index] * mask.rgba[index + 3] / 65025;
  return mask.layer.meta?.maskInverted ? 1 - coverage : coverage;
}

function createBatchCompositor(source: OffscreenBatchDocument) {
  const resolved = withFolderBorders(source.layers.map(({ layer }) => layer));
  const doc = { ...source, layers: source.layers.map((entry, i) => (resolved[i] === entry.layer ? entry : { ...entry, layer: resolved[i] })) };
  const { width, height } = doc;
  const byId = new Map(doc.layers.map((entry) => [entry.layer.id, entry]));
  const masks = new Map(doc.layers
    .filter(({ layer }) => layer.layerType === 'mask' && layer.parentId !== null)
    .map((entry) => [entry.layer.parentId, entry]));
  const hierarchy = new LayerHierarchy(doc.layers.map(({ layer }) => layer));

  function composite(models: readonly LayerModel[]): Uint8ClampedArray {
    const target = new Uint8ClampedArray(width * height * 4);
    const clipAlphas = new Map<string, Uint8Array>();
    const clipBaseIds = new Set(models.map((layer) => hierarchy.clipBase(layer)?.id));
    for (const layer of models) {
      if (!layer.isVisible || layer.opacity <= 0) continue;
      const entry = byId.get(layer.id)!;
      if (entry.needsTextRasterization) throw new AutoActionStepError('rasterize_blocked', 'Text rendering requires a canvas renderer.');
      const clipBase = hierarchy.clipBase(layer);
      const clippedAlpha = clipBase && clipAlphas.get(clipBase.id);
      if (layer.clipToBelow && !clippedAlpha) continue;
      const mask = masks.get(layer.id);
      if (layer.layerType === 'adjustment') {
        const adjustment = layer.meta?.adjustment;
        if (!adjustment) continue;
        const coverage = mask || clippedAlpha ? new Uint8Array(width * height) : null;
        if (coverage) {
          for (let p = 0; p < coverage.length; p++) {
            coverage[p] = Math.round((clippedAlpha?.[p] ?? 255) * alphaCoverage(mask, p * 4));
          }
        }
        applyAdjustmentStep({ width, height, target, scope: null, coverage, opacity: layer.opacity,
          compiled: compileAdjustment(adjustment), blendMode: layer.blendMode });
        continue;
      }
      const own = layer.layerType === 'group' ? composite(hierarchy.childrenOf(layer.id)) : entry.rgba;
      const pixels = filterStraightPixels(own, layer, width, height);
      const effects = layer.meta?.effects;
      const source = effects?.enabled ? applyLayerEffectsToRgba(new Uint8ClampedArray(pixels), width, height, effects) : pixels;
      const ownAlpha = clipBaseIds.has(layer.id) ? new Uint8Array(width * height) : null;
      const opacity = Math.min(1, layer.opacity);
      for (let i = 0, p = 0; i < source.length; i += 4, p++) {
        const alpha = source[i + 3] * opacity * alphaCoverage(mask, i) * (clippedAlpha?.[p] ?? 255) / 65025;
        if (ownAlpha) ownAlpha[p] = Math.round(alpha * 255);
        compositePixel(target, i, source[i], source[i + 1], source[i + 2], alpha, layer.blendMode);
      }
      if (ownAlpha) clipAlphas.set(layer.id, ownAlpha);
    }
    return target;
  }

  return { hierarchy, composite };
}

export function compositeOffscreenBatchDocument(doc: OffscreenBatchDocument, background?: string): Uint8ClampedArray {
  const { hierarchy, composite } = createBatchCompositor(doc);
  const rgba = composite(hierarchy.childrenOf(null));
  if (!background) return rgba;
  const [r, g, b, alpha] = colorBytes(background);
  const withBackground = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    withBackground[i] = r;
    withBackground[i + 1] = g;
    withBackground[i + 2] = b;
    withBackground[i + 3] = alpha;
    compositePixel(withBackground, i, rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3] / 255, 'normal');
  }
  return withBackground;
}

const BATCH_RESIZE_ANCHORS: Record<NonNullable<AutoActionParams['canvas.resize']['anchor']>, AnchorKey> = {
  tl: 'tl', tc: 't', tr: 'tr', cl: 'l', c: 'c', cr: 'r', bl: 'bl', bc: 'b', br: 'br',
};

function resizeOffscreenDocument(doc: OffscreenBatchDocument, params: AutoActionParams['canvas.resize']): void {
  const { width, height } = params;
  assertDimensions(width, height);
  const { ax, ay } = getAnchorDef(BATCH_RESIZE_ANCHORS[params.anchor ?? 'c']);
  const x = params.offsetX ?? Math.round((width - doc.width) * ax);
  const y = params.offsetY ?? Math.round((height - doc.height) * ay);
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new AutoActionStepError('canvas_resize_failed');
  if (width === doc.width && height === doc.height && x === 0 && y === 0) return;
  const layers = doc.layers.map((entry) => {
    const { layer, rgba, vectorStrokes } = entry;
    const resized = new Uint8ClampedArray(width * height * 4);
    rgbaBlit(rgba, doc.width, doc.height, resized, width, height, x, y);
    const text = layer.meta?.text;
    return {
      ...entry,
      layer: text ? { ...layer, meta: { ...layer.meta, text: { ...text, x: text.x + x, y: text.y + y } } } : layer,
      rgba: resized, vectorStrokes: mapVectorStrokes(vectorStrokes, (point) => point + x, (point) => point + y),
    };
  });
  const oldMask = doc.selectionMask;
  let selectionMask: Uint8Array | null = null;
  if (oldMask) {
    selectionMask = new Uint8Array(width * height);
    const left = Math.max(0, x);
    const right = Math.min(width, x + doc.width);
    if (right > left) {
      for (let row = Math.max(0, y); row < Math.min(height, y + doc.height); row++) {
        const start = (row - y) * doc.width + left - x;
        selectionMask.set(oldMask.subarray(start, start + right - left), row * width + left);
      }
    }
    if (!selectionMask.some(Boolean)) selectionMask = null;
  }
  Object.assign(doc, { width, height, layers, selectionMask });
}

function flipOffscreenDocument(doc: OffscreenBatchDocument, axis: AutoActionParams['canvas.flip']['axis']): void {
  if (doc.layers.some((entry) => entry.needsTextRasterization)) {
    throw new AutoActionStepError('canvas_flip_failed', 'Text rendering requires a canvas renderer.');
  }
  const { width, height } = doc;
  const horizontal = axis === 'horizontal';
  const flipped = (p: number) => horizontal
    ? Math.floor(p / width) * width + width - 1 - (p % width)
    : (height - 1 - Math.floor(p / width)) * width + (p % width);
  doc.layers = doc.layers.map(({ layer, rgba, vectorStrokes }) => {
    const pixels = new Uint8ClampedArray(rgba.length);
    for (let i = 0; i < rgba.length; i += 4) {
      const dst = flipped(i / 4) * 4;
      for (let c = 0; c < 4; c++) pixels[dst + c] = rgba[i + c];
    }
    // Mirroring editable text requires baking its glyphs.
    const model = layer.layerType === 'text' ? rasterLayerModel(layer) : layer;
    return {
      layer: model, rgba: pixels,
      vectorStrokes: mapVectorStrokes(vectorStrokes, (x) => horizontal ? width - x : x, (y) => horizontal ? y : height - y),
    };
  });
  const mask = doc.selectionMask;
  if (mask) doc.selectionMask = mask.map((_, p) => mask[flipped(p)]);
}

function growOffscreenSelection(doc: OffscreenBatchDocument, px: number): void {
  const mask = doc.selectionMask;
  if (!mask || !px || !mask.some(Boolean)) return;
  const erode = px < 0;
  const marked = erode ? mask.map((value) => value ? 0 : 1) : mask;
  const { dist2 } = distanceField(marked, doc.width, doc.height);
  const radius2 = px * px;
  const output = mask.map((value, index) => {
    if (!erode) return dist2[index] <= radius2 ? 255 : value;
    const x = index % doc.width;
    const y = Math.floor(index / doc.width);
    const edge = Math.min(x + 1, doc.width - x, y + 1, doc.height - y);
    return dist2[index] <= radius2 || edge * edge <= radius2 ? 0 : value;
  });
  doc.selectionMask = output.some(Boolean) ? output : null;
}

function normalizeLayerOrder(doc: OffscreenBatchDocument): void {
  const byId = new Map(doc.layers.map((entry) => [entry.layer.id, entry]));
  doc.layers = tidyLayerModels(doc.layers.map(({ layer }) => layer)).layers.map((layer) => ({
    ...byId.get(layer.id)!, layer,
  }));
}

function activePaintLayer(layers: readonly OffscreenBatchLayer[]): string | null {
  const topDown = [...layers].reverse();
  const hierarchy = new LayerHierarchy(layers.map(({ layer }) => layer));
  const paint = (entry: OffscreenBatchLayer) => entry.layer.layerType === 'raster'
    || entry.layer.layerType === 'vector' || entry.layer.layerType === 'text';
  return (topDown.find((entry) => paint(entry) && hierarchy.visible(entry.layer) && !entry.layer.isLocked)
    ?? topDown.find(paint) ?? topDown.find(({ layer }) => layer.layerType !== 'mask'))?.layer.id ?? null;
}

function insertLayer(doc: OffscreenBatchDocument, entry: OffscreenBatchLayer, anchor?: LayerModel): void {
  const parentId = anchor?.layerType === 'mask'
    ? doc.layers.find(({ layer }) => layer.id === anchor.parentId)?.layer.parentId ?? null
    : anchor?.parentId ?? null;
  const order = anchor?.sortOrder ?? doc.layers.at(-1)?.layer.sortOrder ?? 0;
  entry.layer = { ...entry.layer, parentId, sortOrder: order + 1 };
  doc.layers.push(entry);
  normalizeLayerOrder(doc);
  doc.activeLayerId = entry.layer.id;
}

function layerSubtree(doc: OffscreenBatchDocument, id: string): OffscreenBatchLayer[] {
  const hierarchy = new LayerHierarchy(doc.layers.map(({ layer }) => layer));
  return doc.layers.filter(({ layer }) =>
    layer.id === id || [...hierarchy.ancestors(layer)].some((parent) => parent.id === id));
}

function duplicateLayer(doc: OffscreenBatchDocument, entry: OffscreenBatchLayer): void {
  const source = layerSubtree(doc, entry.layer.id);
  const ids = new Map(source.map(({ layer }) => [layer.id, batchId('batch_layer')]));
  const duplicated = source.map((original) => {
    const id = ids.get(original.layer.id)!;
    const isRoot = original === entry;
    const parent = original.layer.parentId;
    const now = Date.now();
    const copy = structuredClone(original);
    copy.layer = {
      ...copy.layer, id, parentId: parent ? ids.get(parent) ?? parent : null,
      name: isRoot ? `${copy.layer.name} copy` : copy.layer.name,
      sortOrder: copy.layer.sortOrder + 1, createdAt: now, updatedAt: now,
    };
    if (copy.vectorStrokes) {
      copy.vectorStrokes = copy.vectorStrokes.map((stroke) => ({ ...stroke, id: batchId('batch_stroke'), layerId: id }));
    }
    return copy;
  });
  doc.layers.push(...duplicated);
  normalizeLayerOrder(doc);
  doc.activeLayerId = ids.get(entry.layer.id)!;
}

function rasterLayerModel(layer: LayerModel): LayerModel {
  const meta = { ...layer.meta };
  delete meta.adjustment;
  delete meta.animation;
  delete meta.text;
  return { ...layer, layerType: 'raster', meta, updatedAt: Date.now() };
}

function rasterizeLayer(doc: OffscreenBatchDocument, entry: OffscreenBatchLayer): void {
  const { layer } = entry;
  if (layer.layerType === 'raster') return;
  if (layer.layerType === 'mask' || layer.layerType === 'adjustment' || entry.needsTextRasterization) {
    throw new AutoActionStepError('rasterize_blocked');
  }
  if (layer.layerType === 'group') {
    const { hierarchy, composite } = createBatchCompositor(doc);
    const descendants = new Set([...hierarchy.descendants(layer.id)].map((child) => child.id));
    entry.rgba = composite(hierarchy.childrenOf(layer.id));
    doc.layers = doc.layers.filter(({ layer: child }) => !descendants.has(child.id) && !descendants.has(child.parentId ?? ''));
  } else if (layer.layerType === 'vector' && entry.vectorStrokes?.length && !entry.rgba.some(Boolean)) {
    entry.rgba = rasterizeVectorStrokes(entry.vectorStrokes, doc.width, doc.height);
  }
  entry.layer = rasterLayerModel(layer);
  delete entry.vectorStrokes;
}

function mergeDown(doc: OffscreenBatchDocument, entry: OffscreenBatchLayer): void {
  if (entry.layer.layerType !== 'raster') throw new AutoActionStepError('merge_blocked');
  const { hierarchy, composite } = createBatchCompositor(doc);
  const siblings = hierarchy.childrenOf(entry.layer.parentId);
  const index = siblings.indexOf(entry.layer);
  const below = siblings[index - 1];
  if (!below) throw new AutoActionStepError('no_layer_below');
  if (below.layerType !== 'raster' || below.isLocked || below.clipToBelow) {
    throw new AutoActionStepError('merge_blocked');
  }
  const destination = doc.layers.find(({ layer }) => layer === below)!;
  const pixels = composite([below, entry.layer]);
  doc.layers = doc.layers.filter(({ layer }) => layer !== entry.layer
    && !(layer.layerType === 'mask' && (layer.parentId === entry.layer.id || layer.parentId === below.id)));
  const meta = { ...below.meta };
  delete meta.effects;
  delete meta.filterMasks;
  destination.layer = {
    ...below, meta, opacity: 1, blendMode: 'normal', isVisible: below.isVisible || entry.layer.isVisible, updatedAt: Date.now(),
  };
  destination.rgba = pixels;
  doc.activeLayerId = below.id;
}

function flattenVisibleLayers(doc: OffscreenBatchDocument): void {
  const { hierarchy, composite } = createBatchCompositor(doc);
  const ordered = [...hierarchy.descendants(null)];
  const visible = new Set(ordered.filter((layer) => hierarchy.visible(layer)).map(({ id }) => id));
  if (!visible.size) throw new AutoActionStepError('flatten_blocked');
  const rgba = composite(hierarchy.childrenOf(null));
  // Keep groups that still contain hidden layers so their stacking and visibility stay intact.
  const keep = new Set<string>();
  for (const layer of ordered) {
    if (visible.has(layer.id)) continue;
    keep.add(layer.id);
    for (const ancestor of hierarchy.ancestors(layer)) keep.add(ancestor.id);
  }
  const canvasId = doc.layers[0]?.layer.canvasId ?? batchId('batch_canvas');
  doc.layers = doc.layers.filter(({ layer }) => keep.has(layer.id)
    || (layer.layerType === 'mask' && layer.parentId !== null && keep.has(layer.parentId)));
  insertLayer(doc, { layer: layerModel('Flattened', canvasId), rgba });
}

async function applyOffscreenFilter(
  doc: OffscreenBatchDocument, entry: OffscreenBatchLayer, params: AutoActionParams['filter.apply'],
  options: OffscreenAutoActionOptions, signal?: AbortSignal,
): Promise<void> {
  if (entry.layer.layerType !== 'raster' && entry.layer.layerType !== 'mask') {
    throw new AutoActionStepError('not_editable');
  }
  const { width, height, selectionMask } = doc;
  if (options.applyFilter) {
    const rgba = new Uint8ClampedArray(entry.rgba);
    const result = await options.applyFilter(params, { width, height, rgba }, signal);
    abortIfRequested(signal);
    if (result !== false) {
      const filtered = typeof result === 'object' ? new Uint8ClampedArray(result) : rgba;
      if (filtered.length !== rgba.length) throw new AutoActionStepError('filter_failed');
      finishOffscreenFilter(entry.rgba, filtered, selectionMask, entry.layer.alphaLocked);
      entry.rgba = filtered;
      return;
    }
  }
  const runner = Object.hasOwn(PIXEL_FILTER_RUNNERS, params.filterId) ? PIXEL_FILTER_RUNNERS[params.filterId] : undefined;
  if (!runner) throw new AutoActionStepError('filter_unavailable');
  const premultiplied = toPremultipliedAlpha(entry.rgba);
  const filtered = toStraightAlpha(runPixelFilter(runner, premultiplied, width, height, params.values));
  finishOffscreenFilter(entry.rgba, filtered, selectionMask, entry.layer.alphaLocked);
  entry.rgba = filtered;
}

/** Blends straight RGBA through a coverage mask while preserving the layer's alpha lock. */
function finishOffscreenFilter(
  source: Uint8ClampedArray, filtered: Uint8ClampedArray, mask: Uint8Array | null, alphaLocked: boolean,
): void {
  if (!mask && !alphaLocked) return;
  for (let i = 0, pixel = 0; i < filtered.length; i += 4, pixel++) {
    const amount = mask ? mask[pixel] / 255 : 1;
    const oldAlpha = source[i + 3];
    const newAlpha = filtered[i + 3];
    if (!amount || (alphaLocked && (!oldAlpha || !newAlpha))) {
      filtered.set(source.subarray(i, i + 4), i);
    } else if (alphaLocked) {
      for (let c = 0; c < 3; c++) filtered[i + c] = Math.round(source[i + c] * (1 - amount) + filtered[i + c] * amount);
      filtered[i + 3] = oldAlpha;
    } else if (amount < 1) {
      const from = oldAlpha * (1 - amount);
      const to = newAlpha * amount;
      const alpha = from + to;
      for (let c = 0; c < 3; c++) {
        filtered[i + c] = alpha ? Math.round((source[i + c] * from + filtered[i + c] * to) / alpha) : 0;
      }
      filtered[i + 3] = Math.round(alpha);
    }
  }
}

export function createOffscreenAutoActionHost(
  doc: OffscreenBatchDocument, options: OffscreenAutoActionOptions = {},
): AutoActionHost {
  let snapshot: { groupId: string; doc: OffscreenBatchDocument } | undefined;
  const getActive = () => doc.layers.find(({ layer }) => layer.id === doc.activeLayerId);
  const addLayer = (name: string, props: Partial<LayerModel> = {}) => {
    const active = getActive()?.layer;
    const layer = layerModel(name, active?.canvasId ?? doc.layers[0]?.layer.canvasId ?? batchId('batch_canvas'));
    insertLayer(doc, { layer: { ...layer, ...props }, rgba: new Uint8ClampedArray(doc.width * doc.height * 4) }, active);
  };
  return {
    beginUndoGroup: (groupId) => { snapshot = { groupId, doc: structuredClone(doc) }; },
    endUndoGroup: () => {},
    async rollbackUndoGroup(groupId) {
      if (snapshot?.groupId !== groupId) return;
      const { doc: original } = snapshot;
      Object.assign(doc, { requestedExportPreset: undefined, ...original });
      snapshot = undefined;
    },
    async execute(step, { signal }) {
      abortIfRequested(signal);
      switch (step.kind) {
        case 'canvas.flip':
          return flipOffscreenDocument(doc, step.params.axis);
        case 'canvas.resize':
          try {
            return resizeOffscreenDocument(doc, step.params);
          } catch (error) {
            throw new AutoActionStepError('canvas_resize_failed', error instanceof Error ? error.message : undefined);
          }
        case 'selection.grow':
          return growOffscreenSelection(doc, step.params.px);
        case 'selection.invert': {
          const inverted = doc.selectionMask?.map((value) => 255 - value) ?? new Uint8Array(doc.width * doc.height).fill(255);
          doc.selectionMask = inverted.some(Boolean) ? inverted : null;
          return;
        }
        case 'selection.clear':
          doc.selectionMask = null;
          return;
        case 'layer.flatten_visible':
          return flattenVisibleLayers(doc);
        case 'export.preset':
          doc.requestedExportPreset = { ...step.params };
          return;
        case 'layer.new': {
          const { name, nameKey, blendMode, opacity, clipToBelow } = step.params;
          const names = { shadow: 'Shadows', light: 'Highlights', glow: 'Glow', outline: 'Outline' };
          return addLayer(name ?? (nameKey ? names[nameKey] : `Layer ${doc.layers.length + 1}`), {
            blendMode: (blendMode ?? 'normal') as LayerModel['blendMode'],
            opacity: opacity ?? 1, clipToBelow: clipToBelow ?? false,
          });
        }
        case 'adjustment.create':
          return addLayer(step.params.adjustment.kind, {
            layerType: 'adjustment', meta: { adjustment: structuredClone(step.params.adjustment) },
          });
      }

      const entry = getActive();
      if (!entry) throw new AutoActionStepError('no_layer');
      const { layer } = entry;
      if (layer.isLocked) throw new AutoActionStepError('not_editable');
      switch (step.kind) {
        case 'layer.duplicate':
          return duplicateLayer(doc, entry);
        case 'layer.merge_down':
          return mergeDown(doc, entry);
        case 'layer.delete': {
          const removed = new Set(layerSubtree(doc, layer.id));
          doc.layers = doc.layers.filter((item) => !removed.has(item));
          const siblings = doc.layers.filter((item) => item.layer.parentId === layer.parentId);
          doc.activeLayerId = ([...siblings].reverse().find((item) => item.layer.sortOrder < layer.sortOrder)
            ?? siblings[0])?.layer.id ?? activePaintLayer(doc.layers);
          return;
        }
        case 'layer.set_blend':
          layer.blendMode = step.params.blendMode as LayerModel['blendMode'];
          return;
        case 'layer.set_opacity':
          layer.opacity = step.params.opacity;
          return;
        case 'layer.set_clip':
          layer.clipToBelow = step.params.clipToBelow;
          return;
        case 'layer.rename':
          layer.name = step.params.name;
          return;
        case 'layer.set_palette_color':
          layer.meta = { ...layer.meta, paletteColor: step.params.color };
          return;
        case 'layer.rasterize':
          return rasterizeLayer(doc, entry);
        case 'filter.apply':
          try {
            await applyOffscreenFilter(doc, entry, step.params, options, signal);
          } catch (error) {
            if (error instanceof AutoActionStepError) throw error;
            throw new AutoActionStepError('filter_failed', error instanceof Error ? error.message : undefined);
          }
      }
    },
  };
}

export const BATCH_AUTO_ACTION_SUPPORTED_EXTENSIONS = [
  '.lumina', '.psd', '.kra', '.ora', '.png', '.jpg', '.jpeg', '.webp',
] as const;

export type BatchRasterSourceFormat = 'png' | 'jpg' | 'webp';
export type BatchAutoActionSourceFormat = 'lumina' | 'psd' | 'kra' | 'ora' | BatchRasterSourceFormat;

export function detectBatchActionSourceFormat(fileName: string): BatchAutoActionSourceFormat | null {
  const ext = /\.[a-z]+$/i.exec(fileName.trim())?.[0].toLowerCase();
  const supported = BATCH_AUTO_ACTION_SUPPORTED_EXTENSIONS.find((extension) => extension === ext);
  if (!supported) return null;
  if (supported === '.jpeg') return 'jpg';
  return supported.slice(1) as BatchAutoActionSourceFormat;
}

export function isBatchActionSourceFileName(fileName: string): boolean {
  return detectBatchActionSourceFormat(fileName) !== null;
}

export function allocateUniqueBatchOutputName(sourceName: string, extension: string, usedLowerNames: Set<string>): string {
  const leaf = sourceName.split(/[\\/]/).at(-1) ?? '';
  const cleaned = leaf.trim().replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '');
  const base = Array.from(cleaned || 'output').slice(0, 120).join('');
  const stem = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(base) ? `_${base}` : base;
  const ext = extension.trim().replace(/^\.+/, '').toLowerCase();
  if (!/^[a-z0-9]+$/.test(ext)) throw new Error('Invalid batch output extension.');
  let candidate = `${stem}.${ext}`;
  for (let suffix = 2; usedLowerNames.has(candidate.toLowerCase()); suffix++) {
    candidate = `${stem} (${suffix}).${ext}`;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

export interface BatchRasterImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray | Uint8Array;
  dpi?: number;
}

export interface BatchFileSource {
  name: string;
  bytes?: Uint8Array | ArrayBuffer;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export type BatchFileOutputFormat = ExportFormat | 'png' | 'jpg';
export type BatchFileStage = 'read' | 'decode' | 'play' | 'encode' | 'write' | 'done';
export type BatchFileItemStatus = BatchLayerItemStatus;

export interface BatchFileItemResult {
  sourceName: string;
  sourceFormat: BatchAutoActionSourceFormat | null;
  status: BatchFileItemStatus;
  outputName?: string;
  outputFormat?: ExportFormat;
  outputBytes?: Uint8Array;
  executedSteps: number;
  failedStage?: Exclude<BatchFileStage, 'done'>;
  errorCode?: AutoActionErrorCode;
  errorMessage?: string;
  durationMs: number;
}

export interface BatchFileAutoActionSummary {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: number;
  aborted: boolean;
  results: BatchFileItemResult[];
}

export interface BatchFileProgress {
  currentIndex: number;
  total: number;
  completed: number;
  sourceName: string;
  stage: BatchFileStage;
  stepIndex: number;
  stepTotal: number;
  percent: number;
}

export interface BatchFileOutput {
  format: ExportFormat;
  extension: string;
  presetId?: string;
  preset?: ExportPreset;
}

export interface BatchFileOptions extends OffscreenAutoActionOptions {
  signal?: AbortSignal;
  /** Explicit format overrides the selected preset format. Omit or use follow_action to use the action as a fallback. */
  outputFormat?: BatchFileOutputFormat | 'follow_action';
  /** A selected preset overrides any preset requested by the action. */
  exportPreset?: ExportPreset | string;
  resolveExportPreset?: (id: string) => ExportPreset | undefined;
  usedLowerNames?: Set<string>;
  onProgress?: (progress: BatchFileProgress) => void;
  decodeRasterImage?: (
    bytes: Uint8Array, format: BatchRasterSourceFormat, source: BatchFileSource, signal?: AbortSignal,
  ) => BatchRasterImage | Promise<BatchRasterImage>;
  /** Return undefined to fall through to the built-in encoder. */
  encodeOutput?: (
    doc: OffscreenBatchDocument, output: BatchFileOutput, source: BatchFileSource, signal?: AbortSignal,
  ) => Uint8Array | undefined | Promise<Uint8Array | undefined>;
  writeOutput?: (fileName: string, bytes: Uint8Array, source: BatchFileSource, signal?: AbortSignal) => void | Promise<void>;
}

const OUTPUT_EXTENSIONS: Record<ExportFormat, string> = {
  lumina: '.lumina', merged_png: '.png', transparent_png: '.png', jpeg: '.jpg', webp: '.webp',
  bmp: '.bmp', tga: '.tga', psd: '.psd', cmyk_tiff: '.tiff', cmyk_psd: '.psd',
  ora: '.ora', kra: '.kra', svg: '.svg', layers_zip: '.zip',
};

function resolveBatchOutput(doc: OffscreenBatchDocument, options: BatchFileOptions): BatchFileOutput {
  const request = doc.requestedExportPreset;
  const rawFormat = options.outputFormat;
  const explicit = rawFormat === 'png' ? 'merged_png' : rawFormat === 'jpg' ? 'jpeg'
    : rawFormat === 'follow_action' ? undefined : rawFormat;
  const selected = options.exportPreset;
  const presetId = typeof selected === 'string' ? selected : selected?.id ?? request?.presetId;
  const preset = typeof selected === 'object' ? selected : presetId
    ? options.resolveExportPreset?.(presetId) ?? listAllExportPresets().find((item) => item.id === presetId)
    : undefined;
  if (presetId && !preset && (typeof selected === 'string' || (!request?.format && !explicit))) {
    throw new AutoActionStepError('export_failed', `Unknown export preset: ${presetId}`);
  }
  const format = explicit ?? (selected ? preset?.format : request?.format ?? preset?.format) ?? 'merged_png';
  return { format, extension: OUTPUT_EXTENSIONS[format], presetId, preset };
}

function createRasterSurface(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document === 'undefined') throw new Error('This image format requires a canvas codec.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function decodeBrowserRaster(bytes: Uint8Array, format: BatchRasterSourceFormat): Promise<BatchRasterImage> {
  const mime = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  const readPixels = (image: ImageBitmap | HTMLImageElement, width: number, height: number): BatchRasterImage => {
    assertDimensions(width, height);
    const canvas = createRasterSurface(width, height);
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not open a 2D image decoder.');
      ctx.drawImage(image, 0, 0);
      return { width, height, rgba: ctx.getImageData(0, 0, width, height).data };
    } finally {
      canvas.width = canvas.height = 0;
    }
  };
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob).catch((error: unknown) => {
      if (typeof Image === 'undefined') throw error;
      return null;
    });
    if (bitmap) {
      try {
        return readPixels(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    }
  }
  if (typeof Image === 'undefined') throw new Error(`No decoder is available for ${format}.`);
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(`Could not decode ${format}.`));
      image.src = url;
    });
    return readPixels(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeRaster(bytes: Uint8Array, format: BatchRasterSourceFormat): Promise<BatchRasterImage> {
  if (format === 'png') {
    try {
      return { ...await decodePngToRgba(bytes), dpi: readDpiFromPng(bytes) ?? undefined };
    } catch (error) {
      if (typeof createImageBitmap === 'undefined' && typeof Image === 'undefined') throw error;
    }
  }
  const image = await decodeBrowserRaster(bytes, format);
  if (format === 'jpg') image.dpi = readDpiFromJpeg(bytes) ?? undefined;
  return image;
}

function decodeBase64Bytes(value: string): Uint8Array {
  const comma = value.indexOf(',');
  return Uint8Array.from(atob(comma >= 0 ? value.slice(comma + 1) : value), (char) => char.charCodeAt(0));
}

async function readBatchTile(tile: TileData): Promise<Uint8ClampedArray> {
  if (tile.compression === 'png' || tile.compression === 'webp') {
    const bytes = typeof tile.data === 'string' ? decodeBase64Bytes(tile.data) : tile.data;
    const decoded = await decodeRaster(bytes, tile.compression);
    if (decoded.width !== tile.width || decoded.height !== tile.height) throw new Error('Invalid image tile dimensions.');
    return new Uint8ClampedArray(decoded.rgba);
  }
  const raw = tileToRgba(typeof tile.data === 'string' ? { ...tile, data: decodeBase64Bytes(tile.data) } : tile);
  if (raw.length !== tile.width * tile.height * 4) throw new Error('Invalid RGBA tile data.');
  return toStraightAlpha(raw);
}

async function fromUnpackedProject(project: UnpackedLuminaProject, signal?: AbortSignal): Promise<OffscreenBatchDocument> {
  const { width, height, bgColor, dpi, title } = project.meta.canvas;
  assertDimensions(width, height);
  const layers: OffscreenBatchLayer[] = [];
  for (const layer of tidyLayerModels(project.layers).layers) {
    abortIfRequested(signal);
    let rgba: Uint8ClampedArray = new Uint8ClampedArray(width * height * 4);
    const providers = project.layerTileProviders;
    const provider = providers && Object.hasOwn(providers, layer.id) ? providers[layer.id] : undefined;
    const png = Object.hasOwn(project.layerPngDataUrls, layer.id) ? project.layerPngDataUrls[layer.id] : undefined;
    const strokes = Object.hasOwn(project.vectorStrokes, layer.id) ? project.vectorStrokes[layer.id] : undefined;
    const vectorStrokes = Array.isArray(strokes) ? strokes : undefined;
    const text = layer.layerType === 'text' ? layer.meta?.text : undefined;
    let needsTextRasterization = false;
    if (vectorStrokes?.length && layer.layerType === 'vector') {
      rgba = rasterizeVectorStrokes(vectorStrokes, width, height);
    } else if (provider) {
      const tiles = await provider();
      abortIfRequested(signal);
      for (const tile of tiles) {
        abortIfRequested(signal);
        const pixels = await readBatchTile(tile);
        rgbaBlit(pixels, tile.width, tile.height, rgba, width, height,
          tile.col * DEFAULT_TILE_SIZE, tile.row * DEFAULT_TILE_SIZE);
      }
      if (!tiles.length && text?.content) needsTextRasterization = true;
    } else if (png) {
      const decoded = await decodeRaster(decodeBase64Bytes(png), 'png');
      rgbaBlit(decoded.rgba, decoded.width, decoded.height, rgba, width, height, 0, 0);
    } else if (text?.content) {
      needsTextRasterization = true;
    }
    if (needsTextRasterization && text && typeof document !== 'undefined') {
      const { renderText } = await import('./textLayer');
      const rendered = renderText(text);
      try {
        const { canvas, x, y } = rendered;
        if (canvas.width && canvas.height) {
          const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
          rgbaBlit(pixels, canvas.width, canvas.height, rgba, width, height, Math.round(x), Math.round(y));
        }
        needsTextRasterization = false;
      } finally {
        rendered.canvas.width = rendered.canvas.height = 0;
      }
    }
    layers.push({ layer, rgba, ...(vectorStrokes ? { vectorStrokes } : {}), ...(needsTextRasterization ? { needsTextRasterization } : {}) });
  }
  abortIfRequested(signal);
  return { width, height, bgColor, dpi, unit: 'px', layers, activeLayerId: activePaintLayer(layers),
    title, storyboard: project.storyboard, selectionMask: null, requestedExportPreset: null };
}

async function decodeBatchDocument(
  source: BatchFileSource, bytes: Uint8Array, format: BatchAutoActionSourceFormat, options: BatchFileOptions,
): Promise<OffscreenBatchDocument> {
  const { signal } = options;
  switch (format) {
    case 'lumina': {
      const { LuminaProjectEngine } = await import('./LuminaProjectEngine');
      abortIfRequested(signal);
      const project = await LuminaProjectEngine.unpackProject(bytes, undefined, signal);
      await readyFilterMaskImages(project.layers, 0);
      return fromUnpackedProject(project, signal);
    }
    case 'psd':
    case 'kra':
    case 'ora': {
      const { unpackSupportedProject } = await import('./ExternalProjectImporter');
      abortIfRequested(signal);
      const { project } = await unpackSupportedProject(bytes, source.name, undefined, signal);
      return fromUnpackedProject(project, signal);
    }
    default: {
      const image = options.decodeRasterImage
        ? await options.decodeRasterImage(bytes, format, source, signal)
        : await decodeRaster(bytes, format);
      abortIfRequested(signal);
      const { width, height, rgba, dpi } = image;
      assertDimensions(width, height);
      if (rgba.length !== width * height * 4) throw new Error('Invalid decoded RGBA length.');
      const title = source.name.replace(/\.[^.]+$/, '');
      const layer = layerModel(title || 'Image', batchId('batch_canvas'));
      return {
        width, height, bgColor: '#FFFFFF', dpi: dpi ?? 300, unit: 'px', selectionMask: null, requestedExportPreset: null, title,
        activeLayerId: layer.id, layers: [{ layer, rgba: new Uint8ClampedArray(rgba) }],
      };
    }
  }
}

function packBatchTiles(entry: OffscreenBatchLayer, width: number, height: number, signal?: AbortSignal): TileData[] {
  const tiles: TileData[] = [];
  const pixels = entry.rgba;
  for (let y = 0; y < height; y += DEFAULT_TILE_SIZE) {
    abortIfRequested(signal);
    const tileHeight = Math.min(DEFAULT_TILE_SIZE, height - y);
    for (let x = 0; x < width; x += DEFAULT_TILE_SIZE) {
      const tileWidth = Math.min(DEFAULT_TILE_SIZE, width - x);
      let nonEmpty = false;
      for (let row = y; row < y + tileHeight && !nonEmpty; row++) {
        for (let column = x; column < x + tileWidth; column++) {
          if (pixels[(row * width + column) * 4 + 3] === 0) continue;
          nonEmpty = true;
          break;
        }
      }
      if (!nonEmpty) continue;
      const tileRgba = new Uint8ClampedArray(tileWidth * tileHeight * 4);
      rgbaBlit(pixels, width, height, tileRgba, tileWidth, tileHeight, -x, -y);
      tiles.push({
        col: x / DEFAULT_TILE_SIZE, row: y / DEFAULT_TILE_SIZE,
        width: tileWidth, height: tileHeight, ...compressTileBuffer(toPremultipliedAlpha(tileRgba)),
      });
    }
  }
  return tiles;
}

function pngDataUrl(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return `data:image/png;base64,${btoa(parts.join(''))}`;
}

async function packBatchLumina(doc: OffscreenBatchDocument, signal?: AbortSignal): Promise<Uint8Array> {
  const { LuminaProjectEngine } = await import('./LuminaProjectEngine');
  abortIfRequested(signal);
  const now = Date.now();
  const canvas: CanvasModel = {
    id: doc.layers[0]?.layer.canvasId ?? batchId('batch_canvas'), title: doc.title || 'Batch action',
    width: doc.width, height: doc.height, dpi: doc.dpi, unit: doc.unit, bgColor: doc.bgColor,
    ownerId: '', accessMode: 'invite', inviteCode: null, roomPassHash: null, latestSeq: 0, createdAt: now, updatedAt: now,
  };
  const byId = new Map(doc.layers.map((entry) => [entry.layer.id, entry]));
  const renderPreviewDataUrl = doc.layers.some((entry) => entry.needsTextRasterization) ? undefined : async (maxSide: number) => {
    abortIfRequested(signal);
    const merged = compositeOffscreenBatchDocument(doc, doc.bgColor);
    const { width, height, data } = downsampleRgbaBox(merged, doc.width, doc.height, maxSide);
    return pngDataUrl(await encodeRgbaToPng(data, width, height));
  };
  const { uint8 } = await LuminaProjectEngine.packProject(canvas, doc.layers.map(({ layer }) => layer), async () => [],
    undefined, {
      readLayerTiles: async (id) => packBatchTiles(byId.get(id)!, doc.width, doc.height, signal),
      readVectorStrokes: (id) => byId.get(id)?.vectorStrokes,
      renderPreviewDataUrl,
    }, signal, doc.storyboard ?? null);
  return uint8;
}

async function encodeBatchOra(doc: OffscreenBatchDocument, signal?: AbortSignal): Promise<Uint8Array> {
  const { width, height, dpi, bgColor } = doc;
  const { hierarchy, composite } = createBatchCompositor(doc);
  const byId = new Map(doc.layers.map((entry) => [entry.layer.id, entry]));
  const masks = new Map(doc.layers.filter(({ layer }) => layer.layerType === 'mask').map((entry) => [entry.layer.parentId, entry]));
  const buildNodes = (parent: string | null): OraNodeInput[] => {
    const nodes: OraNodeInput[] = [];
    // OpenRaster stores its topmost node first.
    for (const layer of [...hierarchy.childrenOf(parent)].reverse()) {
      if (layer.layerType === 'adjustment') continue;
      const properties = { name: layer.name, opacity: layer.opacity, visible: layer.isVisible,
        locked: layer.isLocked, blendMode: layer.blendMode };
      if (layer.layerType === 'group') {
        nodes.push({ kind: 'group', ...properties, children: buildNodes(layer.id) });
        continue;
      }
      const readCropped = async () => {
        abortIfRequested(signal);
        const rgba = filterStraightPixels(byId.get(layer.id)!.rgba, layer, width, height);
        const applicableMasks = [layer, ...hierarchy.ancestors(layer)]
          .map(({ id }) => masks.get(id)).filter((mask) => mask?.layer.isVisible);
        const base = hierarchy.clipBase(layer);
        const basePixels = base?.isVisible
          ? base.layerType === 'group' ? composite(hierarchy.childrenOf(base.id)) : byId.get(base.id)?.rgba
          : undefined;
        const effects = layer.meta?.effects;
        if (!applicableMasks.length && !layer.clipToBelow && !effects?.enabled) {
          return cropRgbaToMinimalBounds(rgba, width, height);
        }
        const masked = new Uint8ClampedArray(rgba);
        for (let i = 0; i < masked.length; i += 4) {
          let alpha = masked[i + 3];
          for (const mask of applicableMasks) alpha *= alphaCoverage(mask, i);
          if (layer.clipToBelow) alpha *= (basePixels?.[i + 3] ?? 0) / 255 * alphaCoverage(masks.get(base?.id ?? null), i);
          masked[i + 3] = Math.round(alpha);
        }
        const pixels = effects?.enabled ? applyLayerEffectsToRgba(masked, width, height, effects) : masked;
        return cropRgbaToMinimalBounds(pixels, width, height);
      };
      nodes.push({ kind: 'paint', ...properties, readCropped });
    }
    return nodes;
  };
  const merged = compositeOffscreenBatchDocument(doc, bgColor);
  const mergedPng = await encodeRgbaToPng(merged, width, height);
  abortIfRequested(signal);
  return encodeOraDocument({ width, height, dpi, bgColor, roots: buildNodes(null), mergedPng });
}

async function encodeBatchPsd(doc: OffscreenBatchDocument, signal?: AbortSignal): Promise<Uint8Array> {
  const { exportPhotoshopPsdFromTiles } = await import('./psdTileExporter');
  abortIfRequested(signal);
  const { width, height, bgColor } = doc;
  const byId = new Map(doc.layers.map((entry) => [entry.layer.id, entry]));
  const { uint8 } = await exportPhotoshopPsdFromTiles({
    layers: doc.layers.map(({ layer }) => layer), width, height, bgColor,
    readLayerCropped: async (id) => {
      abortIfRequested(signal);
      const entry = byId.get(id);
      if (!entry) return null;
      if (entry.needsTextRasterization) throw new AutoActionStepError('rasterize_blocked', 'Text rendering requires a canvas renderer.');
      const crop = cropRgbaToMinimalBounds(entry.rgba, width, height);
      return crop && { ...crop, right: crop.left + crop.width, bottom: crop.top + crop.height,
        data: new Uint8ClampedArray(crop.data) };
    },
    options: { signal },
  });
  return uint8;
}

function resampleBatchRgba(
  source: Uint8ClampedArray, sourceWidth: number, sourceHeight: number,
  width: number, height: number, nearest: boolean,
): Uint8ClampedArray {
  if (width === sourceWidth && height === sourceHeight) return source;
  const output = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(sourceHeight - 1, Math.max(0, (y + 0.5) * sourceHeight / height - 0.5));
    const top = Math.floor(sy);
    const bottom = Math.min(top + 1, sourceHeight - 1);
    const fy = sy - top;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sourceWidth - 1, Math.max(0, (x + 0.5) * sourceWidth / width - 0.5));
      const i = (y * width + x) * 4;
      if (nearest) {
        const at = (Math.round(sy) * sourceWidth + Math.round(sx)) * 4;
        for (let c = 0; c < 4; c++) output[i + c] = source[at + c];
        continue;
      }
      const left = Math.floor(sx);
      const right = Math.min(left + 1, sourceWidth - 1);
      const fx = sx - left;
      const indices = [
        (top * sourceWidth + left) * 4, (top * sourceWidth + right) * 4,
        (bottom * sourceWidth + left) * 4, (bottom * sourceWidth + right) * 4,
      ];
      const weights = [(1 - fy) * (1 - fx), (1 - fy) * fx, fy * (1 - fx), fy * fx];
      let alpha = 0, r = 0, g = 0, b = 0;
      for (let j = 0; j < 4; j++) {
        const offset = indices[j];
        const weight = source[offset + 3] * weights[j];
        alpha += weight;
        r += source[offset] * weight;
        g += source[offset + 1] * weight;
        b += source[offset + 2] * weight;
      }
      if (!alpha) continue;
      output[i] = Math.round(r / alpha);
      output[i + 1] = Math.round(g / alpha);
      output[i + 2] = Math.round(b / alpha);
      output[i + 3] = Math.round(alpha);
    }
  }
  return output;
}

async function encodeBrowserImage(
  rgba: Uint8ClampedArray, width: number, height: number, type: 'image/jpeg' | 'image/webp', quality: number,
): Promise<Uint8Array> {
  const canvas = createRasterSurface(width, height);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not open a 2D image encoder.');
    const image = ctx.createImageData(width, height);
    image.data.set(rgba);
    ctx.putImageData(image, 0, 0);
    const blob = 'convertToBlob' in canvas ? await canvas.convertToBlob({ type, quality })
      : await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) =>
          result ? resolve(result) : reject(new Error(`Could not encode ${type}.`)), type, quality));
    if (blob.type !== type) throw new Error(`No encoder is available for ${type}.`);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function encodeBatchDocument(doc: OffscreenBatchDocument, output: BatchFileOutput, signal?: AbortSignal): Promise<Uint8Array> {
  const { format, preset } = output;
  if (format === 'lumina') return packBatchLumina(doc, signal);
  if (format === 'ora') return encodeBatchOra(doc, signal);
  if (format === 'psd') return encodeBatchPsd(doc, signal);
  if (format !== 'merged_png' && format !== 'transparent_png' && format !== 'jpeg'
      && format !== 'webp' && format !== 'bmp' && format !== 'tga') {
    throw new AutoActionStepError('export_failed', `This format requires an output encoder: ${format}`);
  }
  const image = preset?.imageOpts;
  const dimensions = image ? computeExportDimensions({
    sourceWidth: doc.width, sourceHeight: doc.height, sourceDpi: doc.dpi,
    mode: image.resizeMode, scalePercent: image.scalePercent, targetWidthValue: image.widthValue,
    targetHeightValue: image.heightValue, unit: image.unit, targetDpi: image.dpi,
  }) : { width: doc.width, height: doc.height, dpi: doc.dpi };
  const { width, height, dpi } = dimensions;
  const transparent = format === 'transparent_png' || (format !== 'jpeg' && format !== 'bmp' && image?.transparent);
  const merged = compositeOffscreenBatchDocument(doc, transparent ? undefined : doc.bgColor);
  const pixels = resampleBatchRgba(merged, doc.width, doc.height, width, height, image?.resample === 'pixelated');
  abortIfRequested(signal);
  switch (format) {
    case 'merged_png':
    case 'transparent_png':
      return embedDpiInPng(await encodeRgbaToPng(pixels, width, height), dpi);
    case 'jpeg':
      // Fill any remaining transparency (e.g. a transparent project background) before JPEG encoding.
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3] / 255;
        if (alpha === 1) continue;
        for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(pixels[i + c] * alpha + 255 * (1 - alpha));
        pixels[i + 3] = 255;
      }
      return embedDpiInJpeg(await encodeBrowserImage(pixels, width, height, 'image/jpeg', (image?.quality ?? 92) / 100), dpi);
    case 'webp':
      return encodeBrowserImage(pixels, width, height, 'image/webp', (image?.quality ?? 92) / 100);
    case 'bmp':
      return embedDpiInBmp((await import('./animationExport')).encodeBmp24(pixels, width, height), dpi);
    case 'tga':
      return (await import('./animationExport')).encodeTga(pixels, width, height, transparent ? 32 : 24);
  }
}

async function readBatchSource(source: BatchFileSource): Promise<Uint8Array> {
  if (source.bytes) return source.bytes instanceof Uint8Array ? source.bytes : new Uint8Array(source.bytes);
  if (source.arrayBuffer) return new Uint8Array(await source.arrayBuffer());
  throw new Error('Missing batch source bytes.');
}

function isBatchCancellation(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof AutoActionStepError && error.code === 'cancelled')
    || (error instanceof Error && error.name === 'AbortError');
}

export async function runBatchAutoActionOnFiles(
  action: AutoAction,
  sources: readonly BatchFileSource[],
  options: BatchFileOptions = {},
): Promise<BatchFileAutoActionSummary> {
  const { signal } = options;
  const total = sources.length;
  const stepTotal = action.steps.filter((step) => step.enabled).length;
  const results: BatchFileItemResult[] = [];
  const usedLowerNames = options.usedLowerNames ?? new Set<string>();
  const sourceResult = (source: BatchFileSource, status: BatchFileItemStatus): BatchFileItemResult => ({
    sourceName: source.name, sourceFormat: detectBatchActionSourceFormat(source.name),
    status, durationMs: 0, executedSteps: 0,
  });
  if (!total || signal?.aborted) {
    const cancelled = sources.map((source) => sourceResult(source, 'cancelled'));
    return { ...itemTotals(cancelled), aborted: Boolean(signal?.aborted), results: cancelled };
  }
  const release = acquireAutoActionPlayback();
  if (!release) {
    const busy = sources.map((source) => ({ ...sourceResult(source, 'failed'), errorCode: 'busy' as const }));
    return { ...itemTotals(busy), aborted: false, results: busy };
  }
  let aborted = false;
  const report = (currentIndex: number, sourceName: string, stage: BatchFileStage, stepIndex = 0) => {
    const stageUnits = { read: 0, decode: 1, play: 2, encode: 3, write: 4, done: 5 };
    const stepFraction = stage === 'play' && stepTotal ? stepIndex / stepTotal : 0;
    const percent = 100 * (currentIndex + (stageUnits[stage] + stepFraction) / 5) / total;
    options.onProgress?.({ currentIndex, total, completed: results.length, sourceName, stage, stepIndex, stepTotal, percent });
  };
  try {
    for (const [index, source] of sources.entries()) {
      if (signal?.aborted || aborted) {
        aborted = true;
        results.push(sourceResult(source, 'cancelled'));
        continue;
      }
      const result = sourceResult(source, 'skipped');
      const started = Date.now();
      let writingOutput = false;
      let allocatedName: string | undefined;
      let stage: Exclude<BatchFileStage, 'done'> = 'read';
      try {
        if (result.sourceFormat) {
          report(index, source.name, 'read');
          abortIfRequested(signal);
          const bytes = await readBatchSource(source);
          abortIfRequested(signal);
          stage = 'decode';
          report(index, source.name, stage);
          abortIfRequested(signal);
          const doc = await decodeBatchDocument(source, bytes, result.sourceFormat, options);
          abortIfRequested(signal);
          stage = 'play';
          const host = createOffscreenAutoActionHost(doc, options);
          const outcome = await playAutoAction(action, {
            ...host,
            async execute(step, context) {
              await yieldForCancellation(signal);
              await host.execute(step, context);
              result.executedSteps++;
            },
          }, {
            signal, allowNested: true, manageUndoGroup: false,
            onProgress: (stepIndex) => report(index, source.name, 'play', stepIndex),
          });
          if (!outcome.ok) throw new AutoActionStepError(outcome.code, outcome.message);
          stage = 'encode';
          const output = resolveBatchOutput(doc, options);
          report(index, source.name, stage, result.executedSteps);
          abortIfRequested(signal);
          const custom = await options.encodeOutput?.(doc, output, source, signal);
          abortIfRequested(signal);
          const encoded = custom ?? await encodeBatchDocument(doc, output, signal);
          abortIfRequested(signal);
          allocatedName = allocateUniqueBatchOutputName(source.name, output.extension, usedLowerNames);
          if (options.writeOutput) {
            stage = 'write';
            report(index, source.name, stage, result.executedSteps);
            abortIfRequested(signal);
            writingOutput = true;
            await options.writeOutput(allocatedName, encoded, source, signal);
          } else {
            result.outputBytes = encoded;
          }
          result.outputName = allocatedName;
          result.outputFormat = output.format;
          result.status = 'success';
        }
      } catch (error) {
        if (allocatedName && !writingOutput) usedLowerNames.delete(allocatedName.toLowerCase());
        const cancelled = isBatchCancellation(error, signal);
        const failure = cancelled ? new AutoActionStepError('cancelled')
          : (stage === 'encode' || stage === 'write') && !(error instanceof AutoActionStepError)
            ? new AutoActionStepError('export_failed', error instanceof Error ? error.message : undefined)
            : error;
        Object.assign(result, itemError(failure));
        result.status = cancelled ? 'cancelled' : 'failed';
        if (!cancelled) result.failedStage = stage;
        aborted = cancelled;
      }
      aborted ||= Boolean(signal?.aborted);
      result.durationMs = Date.now() - started;
      results.push(result);
      if (result.status !== 'cancelled') report(index, source.name, 'done', result.executedSteps);
    }
    return { ...itemTotals(results), aborted: aborted || Boolean(signal?.aborted), results };
  } finally {
    release();
  }
}
