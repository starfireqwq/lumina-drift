import JSZip from 'jszip';
import {
  DEFAULT_TILE_SIZE,
  decompressTileBuffer,
  type CanvasModel,
  type CanvasPaperTexture,
  type CmykSeparationOptions,
  type LayerModel,
  type LayerTileSnapshot,
  type TileData,
} from '@atelier/shared';
import { normalizeTileBytes } from './TileEngine';
import type { IccEmbedChoice } from './color/iccEmbed';
import {
  ExportEngine,
  type ExportFormat,
  type ExportImageFinish,
  type ExportImageTransform,
  type LayerCanvasItem,
} from './ExportEngine';
import { computeExportDimensions } from './imageExportMetadata';
import {
  isWatermarkActive,
  prepareWatermarkMark,
  type ExportProtectionSettings,
  type WatermarkRaster,
} from './exportWatermark';
import type { ExportPresetImageOptions } from './exportPresets';
import type { SvgExportMode } from './svgVectorCodec';

export type BatchExportSourceMode = 'canvases' | 'top_groups';

export type BatchExportFormat = Exclude<ExportFormat, 'lumina'>;

export interface BatchTopGroupTarget {
  id: string;
  name: string;
  isFolder: boolean;
  childCount: number;
  isVisible: boolean;
  sortOrder: number;
}

export interface BatchExportTargetInput {
  id: string;
  canvasId: string;
  canvasTitle: string;
  groupName?: string;
}

export interface BatchExportPlannedItem extends BatchExportTargetInput {
  index: number;
  filename: string;
}

export interface BatchExportConfig {
  format: ExportFormat;
  imageOpts: ExportPresetImageOptions;
  bakePaper: boolean;
  paperTexture?: Partial<CanvasPaperTexture> | null;
  icc?: IccEmbedChoice | null;
  cmykOpts?: CmykSeparationOptions;
  protection: ExportProtectionSettings;
  presetName?: string;
  svgMode?: SvgExportMode;
  namingTemplate: string;
}

export interface BatchExportCanvasBundle {
  canvas: CanvasModel;
  layers: LayerModel[];
  items: LayerCanvasItem[];
}

export interface BatchExportProgress {
  completed: number;
  total: number;
  currentFilename: string;
  percent: number;
}

export interface BatchExportManifestEntry {
  index: number;
  id: string;
  canvasId: string;
  canvasTitle: string;
  groupName?: string;
  filename: string;
  format: BatchExportFormat;
  width: number;
  height: number;
  dpi: number;
  byteLength: number;
}

export interface BatchExportResult {
  canceled: boolean;
  zipBlob: Blob | null;
  zipFilename: string;
  entries: BatchExportManifestEntry[];
}

export const DEFAULT_BATCH_NAMING_TEMPLATES: Record<BatchExportSourceMode, string> = {
  canvases: '{index}_{canvas}',
  top_groups: '{canvas}_{index}_{group}',
};

const FLAT_BATCH_FORMATS: ReadonlySet<BatchExportFormat> = new Set([
  'merged_png',
  'transparent_png',
  'jpeg',
  'webp',
  'bmp',
  'tga',
]);

export function resolveBatchFormat(format: ExportFormat): BatchExportFormat {
  return format === 'lumina' ? 'merged_png' : format;
}

export function getExtensionForBatchFormat(format: BatchExportFormat): string {
  switch (format) {
    case 'merged_png':
    case 'transparent_png':
      return 'png';
    case 'jpeg':
      return 'jpg';
    case 'webp':
      return 'webp';
    case 'bmp':
      return 'bmp';
    case 'tga':
      return 'tga';
    case 'psd':
    case 'cmyk_psd':
      return 'psd';
    case 'cmyk_tiff':
      return 'tif';
    case 'ora':
      return 'ora';
    case 'kra':
      return 'kra';
    case 'svg':
      return 'svg';
    case 'layers_zip':
      return 'zip';
    default:
      return 'png';
  }
}

export function sanitizeExportFilenameSegment(raw: string, fallback = 'untitled'): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function formatDateStamp(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export function formatBatchExportFilename(params: {
  template: string;
  canvasTitle: string;
  groupName?: string;
  index: number;
  presetName?: string;
  ext: string;
  dateStamp?: string;
}): string {
  const ext = params.ext.replace(/^\./, '').toLowerCase() || 'png';
  const indexStr = String(Math.max(1, params.index)).padStart(2, '0');
  const safeCanvas = sanitizeExportFilenameSegment(params.canvasTitle, 'canvas');
  const safeGroup = sanitizeExportFilenameSegment(params.groupName || '', 'layer');
  const safePreset = sanitizeExportFilenameSegment(params.presetName || 'custom', 'custom');
  const dateStamp = params.dateStamp || formatDateStamp();

  const rawTemplate = (params.template || '').trim() || '{index}_{canvas}';
  let stem = rawTemplate
    .replace(/\{canvas\}/gi, safeCanvas)
    .replace(/\{group\}/gi, safeGroup)
    .replace(/\{index\}/gi, indexStr)
    .replace(/\{preset\}/gi, safePreset)
    .replace(/\{date\}/gi, dateStamp)
    .replace(/\{ext\}/gi, ext);

  const expectedSuffix = `.${ext}`;
  const hasExt = stem.toLowerCase().endsWith(expectedSuffix);
  if (hasExt) {
    stem = stem.slice(0, -expectedSuffix.length);
  }
  const safeStem = sanitizeExportFilenameSegment(stem, `${indexStr}_${safeCanvas}`);
  return `${safeStem}${expectedSuffix}`;
}

export function buildBatchExportFilePlan(
  targets: readonly BatchExportTargetInput[],
  options: {
    template: string;
    format: ExportFormat;
    presetName?: string;
    dateStamp?: string;
  },
): BatchExportPlannedItem[] {
  const ext = getExtensionForBatchFormat(resolveBatchFormat(options.format));
  const usedNames = new Map<string, number>();

  return targets.map((target, idx) => {
    const rawFilename = formatBatchExportFilename({
      template: options.template,
      canvasTitle: target.canvasTitle,
      groupName: target.groupName,
      index: idx + 1,
      presetName: options.presetName,
      ext,
      dateStamp: options.dateStamp,
    });
    const lower = rawFilename.toLowerCase();
    const count = usedNames.get(lower) ?? 0;
    usedNames.set(lower, count + 1);

    let filename = rawFilename;
    if (count > 0) {
      const dot = rawFilename.lastIndexOf('.');
      const stem = dot >= 0 ? rawFilename.slice(0, dot) : rawFilename;
      const suffix = dot >= 0 ? rawFilename.slice(dot) : '';
      let candidate = `${stem}_${count + 1}${suffix}`;
      let extra = count + 2;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${stem}_${extra}${suffix}`;
        extra += 1;
      }
      usedNames.set(candidate.toLowerCase(), 1);
      filename = candidate;
    }

    return {
      ...target,
      index: idx + 1,
      filename,
    };
  });
}

/**
 * Lists top-level layers / folder groups (parentId == null, excluding standalone mask layers)
 * sorted in UI layer-panel display order (highest sortOrder first).
 */
export function listBatchTopGroups(layers: readonly LayerModel[]): BatchTopGroupTarget[] {
  const childCounts = new Map<string, number>();
  for (const l of layers) {
    if (l.layerType === 'mask') continue;
    let cur = l.parentId ?? null;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      childCounts.set(cur, (childCounts.get(cur) ?? 0) + 1);
      const parent = layers.find((p) => p.id === cur);
      cur = parent?.parentId ?? null;
    }
  }

  return layers
    .filter((l) => !l.parentId && l.layerType !== 'mask')
    .map((l) => ({
      id: l.id,
      name: l.name || 'Layer',
      isFolder: l.layerType === 'folder' || l.layerType === 'group',
      childCount: childCounts.get(l.id) ?? 0,
      isVisible: l.isVisible !== false,
      sortOrder: l.sortOrder ?? 0,
    }))
    .sort((a, b) => b.sortOrder - a.sortOrder);
}

/**
 * Collects a top-level layer/folder and all of its descendant layers + attached mask layers,
 * forcing the chosen root to be visible so an explicitly selected hidden group still renders.
 */
export function collectLayerSubtreeItems(
  items: readonly LayerCanvasItem[],
  rootLayerId: string,
): LayerCanvasItem[] {
  const includedIds = new Set<string>();
  const byId = new Map<string, LayerCanvasItem>();
  for (const item of items) {
    byId.set(item.layer.id, item);
  }
  const root = byId.get(rootLayerId);
  if (!root) return [];

  includedIds.add(rootLayerId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (includedIds.has(item.layer.id)) continue;
      const parentId = item.layer.parentId;
      if (parentId && includedIds.has(parentId)) {
        includedIds.add(item.layer.id);
        changed = true;
      }
    }
  }

  return items
    .filter((item) => includedIds.has(item.layer.id))
    .map((item) => {
      if (item.layer.id !== rootLayerId) return item;
      return {
        ...item,
        layer: {
          ...item.layer,
          isVisible: true,
        },
      };
    });
}

function drawTileOntoContext(ctx: CanvasRenderingContext2D, tile: TileData): void {
  const w = tile.width ?? 0;
  const h = tile.height ?? 0;
  if (w <= 0 || h <= 0) return;
  const expectedLen = w * h * 4;
  const bytes = normalizeTileBytes(tile.data);
  if (!bytes || bytes.length === 0) return;
  const raw = tile.compression === 'lz4' || tile.compression === 'ltile'
    ? decompressTileBuffer(bytes, tile.compression, expectedLen)
    : bytes;
  if (!raw || raw.length < expectedLen) return;
  const clamped = new Uint8ClampedArray(expectedLen);
  clamped.set(raw.subarray(0, expectedLen));
  const imgData = new ImageData(clamped, w, h);
  ctx.putImageData(imgData, tile.col * DEFAULT_TILE_SIZE, tile.row * DEFAULT_TILE_SIZE);
}

/**
 * Reconstructs LayerCanvasItem[] from a canvas snapshot (e.g., OfflineSessionStore or API snapshot)
 * so non-active opened canvases can be batch-exported without switching the active WebGL workspace.
 */
export function decodeSnapshotToLayerCanvases(
  canvas: CanvasModel,
  layers: readonly LayerModel[],
  snapshotLayers: readonly LayerTileSnapshot[],
): LayerCanvasItem[] {
  const snapshotsByLayerId = new Map(snapshotLayers.map((snap) => [snap.layerId, snap]));
  const width = Math.max(1, Math.round(canvas.width || 1));
  const height = Math.max(1, Math.round(canvas.height || 1));

  return layers.map((layer) => {
    const el = document.createElement('canvas');
    el.width = width;
    el.height = height;
    const ctx = el.getContext('2d');
    const snapshot = snapshotsByLayerId.get(layer.id);
    const tiles = snapshot?.tiles;
    if (ctx && tiles && tiles.length > 0) {
      for (const tile of tiles) {
        drawTileOntoContext(ctx, tile);
      }
    }
    return { layer, canvas: el, vectorStrokes: snapshot?.vectorStrokes };
  });
}

const ALREADY_COMPRESSED_FORMATS: ReadonlySet<BatchExportFormat> = new Set([
  'merged_png',
  'transparent_png',
  'jpeg',
  'webp',
  'ora',
  'kra',
  'svg',
  'layers_zip',
]);

export function shouldStoreUncompressedInZip(format: BatchExportFormat): boolean {
  return ALREADY_COMPRESSED_FORMATS.has(format);
}

export async function encodeItemsWithBatchConfig(params: {
  canvas: CanvasModel;
  items: LayerCanvasItem[];
  filename: string;
  config: BatchExportConfig;
  cachedWatermarkMark?: WatermarkRaster | null;
}): Promise<{ blob: Blob; width: number; height: number; dpi: number; format: BatchExportFormat }> {
  const { canvas, items, filename, config, cachedWatermarkMark } = params;
  const format = resolveBatchFormat(config.format);
  const flat = FLAT_BATCH_FORMATS.has(format);
  const computedDims = computeExportDimensions({
    sourceWidth: canvas.width,
    sourceHeight: canvas.height,
    sourceDpi: canvas.dpi || 300,
    mode: flat ? config.imageOpts.resizeMode : 'scale',
    scalePercent: flat ? config.imageOpts.scalePercent : 100,
    targetWidthValue: config.imageOpts.widthValue,
    targetHeightValue: config.imageOpts.heightValue,
    unit: config.imageOpts.unit,
    targetDpi: config.imageOpts.dpi,
  });
  const transform: ExportImageTransform = {
    targetWidth: computedDims.width,
    targetHeight: computedDims.height,
    dpi: computedDims.dpi,
    resample: config.imageOpts.resample,
  };
  const quality = Math.max(0.1, Math.min(1, config.imageOpts.quality / 100));
  const mark =
    cachedWatermarkMark !== undefined
      ? cachedWatermarkMark
      : flat && isWatermarkActive(config.protection.watermark)
        ? await prepareWatermarkMark(config.protection.watermark, canvas.width, canvas.height)
        : null;
  let seed = 0;
  try {
    seed = crypto.getRandomValues(new Uint32Array(1))[0] | 0;
  } catch {
    seed = (Date.now() & 0x7fffffff) | 0;
  }
  const finish: ExportImageFinish = {
    paper: config.bakePaper ? (config.paperTexture ?? null) : null,
    watermark: mark ? { settings: config.protection.watermark, mark } : null,
    noise: flat && config.protection.noise !== 'off' ? { level: config.protection.noise, seed } : null,
  };
  const transparentBg =
    (format === 'merged_png' || format === 'transparent_png' || format === 'webp' || format === 'tga') &&
    config.imageOpts.transparent;
  const bg = transparentBg ? null : (canvas.bgColor || '#FFFFFF');
  const safeStem = sanitizeExportFilenameSegment(filename.replace(/\.[^.]+$/, ''), 'export');

  let blob: Blob;
  switch (format) {
    case 'merged_png':
    case 'transparent_png':
      blob = await ExportEngine.exportPng(items, canvas.width, canvas.height, bg, filename, {
        icc: config.icc ?? null,
        finish,
        transform,
      });
      break;
    case 'jpeg':
      blob = await ExportEngine.exportJpeg(
        items,
        canvas.width,
        canvas.height,
        canvas.bgColor || '#FFFFFF',
        quality,
        { icc: config.icc ?? null, finish, transform },
      );
      break;
    case 'webp':
      blob = await ExportEngine.exportWebp(items, canvas.width, canvas.height, bg, quality, {
        finish,
        transform,
      });
      break;
    case 'bmp':
      blob = await ExportEngine.exportBmp(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', {
        finish,
        transform,
      });
      break;
    case 'tga':
      blob = await ExportEngine.exportTga(items, canvas.width, canvas.height, bg, {
        bitsPerPixel: transparentBg ? 32 : 24,
        finish,
        transform,
      });
      break;
    case 'psd':
      blob = await ExportEngine.exportPhotoshopPsd(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', {
        icc: config.icc ?? null,
      });
      break;
    case 'cmyk_tiff': {
      const res = await ExportEngine.exportCmykTiff(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', {
        separation: config.cmykOpts,
        dpi: computedDims.dpi,
        compression: 'packbits',
      });
      blob = res.blob;
      break;
    }
    case 'cmyk_psd': {
      const res = await ExportEngine.exportCmykPsd(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', {
        separation: config.cmykOpts,
        dpi: computedDims.dpi,
        compression: 'rle',
        includeLayers: true,
      });
      blob = res.blob;
      break;
    }
    case 'ora':
      blob = await ExportEngine.exportOpenRaster(items, canvas.width, canvas.height, canvas.bgColor, {
        dpi: computedDims.dpi,
      });
      break;
    case 'kra':
      blob = await ExportEngine.exportKrita(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', {
        title: canvas.title || safeStem,
        dpi: computedDims.dpi,
      });
      break;
    case 'svg':
      blob = ExportEngine.exportSvg(
        items.map(({ layer }) => layer),
        Object.fromEntries(items.map(({ layer, vectorStrokes }) => [layer.id, vectorStrokes])),
        { width: canvas.width, height: canvas.height, title: canvas.title || safeStem, mode: config.svgMode },
      );
      break;
    case 'layers_zip':
      blob = await ExportEngine.exportLayersZip(items, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF', safeStem);
      break;
    default:
      throw new Error(`Unsupported batch export format: ${String(format)}`);
  }

  return {
    blob,
    width: computedDims.width,
    height: computedDims.height,
    dpi: computedDims.dpi,
    format,
  };
}

export async function runBatchExport(params: {
  sourceMode: BatchExportSourceMode;
  targets: readonly BatchExportTargetInput[];
  config: BatchExportConfig;
  archiveBaseName: string;
  loadCanvasBundle: (canvasId: string) => Promise<BatchExportCanvasBundle>;
  encodeItem?: typeof encodeItemsWithBatchConfig;
  signal?: AbortSignal;
  onProgress?: (progress: BatchExportProgress) => void;
}): Promise<BatchExportResult> {
  const {
    sourceMode,
    targets,
    config,
    archiveBaseName,
    loadCanvasBundle,
    encodeItem = encodeItemsWithBatchConfig,
    signal,
    onProgress,
  } = params;

  const zipFilename = `${sanitizeExportFilenameSegment(archiveBaseName, 'lumina_batch')}_batch.zip`;
  if (targets.length === 0) {
    return { canceled: false, zipBlob: null, zipFilename, entries: [] };
  }

  const plan = buildBatchExportFilePlan(targets, {
    template: config.namingTemplate,
    format: config.format,
    presetName: config.presetName,
  });

  const zip = new JSZip();
  const entries: BatchExportManifestEntry[] = [];
  const bundleCache = new Map<string, BatchExportCanvasBundle>();
  const watermarkCache = new Map<string, WatermarkRaster | null>();
  const resolvedFmt = resolveBatchFormat(config.format);
  const isFlat = FLAT_BATCH_FORMATS.has(resolvedFmt);
  const watermarkEnabled = isFlat && isWatermarkActive(config.protection.watermark);

  try {
    for (let i = 0; i < plan.length; i++) {
      if (signal?.aborted) {
        return { canceled: true, zipBlob: null, zipFilename, entries };
      }
      const itemPlan = plan[i];
      onProgress?.({
        completed: i,
        total: plan.length,
        currentFilename: itemPlan.filename,
        percent: Math.round((i / plan.length) * 100),
      });

      let bundle = bundleCache.get(itemPlan.canvasId);
      if (!bundle) {
        bundle = await loadCanvasBundle(itemPlan.canvasId);
        if (sourceMode === 'top_groups') {
          bundleCache.set(itemPlan.canvasId, bundle);
        }
      }

      if (signal?.aborted) {
        return { canceled: true, zipBlob: null, zipFilename, entries };
      }

      const itemsToEncode = sourceMode === 'top_groups'
        ? collectLayerSubtreeItems(bundle.items, itemPlan.id)
        : bundle.items;

      if (itemsToEncode.length === 0) {
        continue;
      }

      let cachedMark: WatermarkRaster | null | undefined;
      if (watermarkEnabled) {
        const wmKey = `${bundle.canvas.width}x${bundle.canvas.height}`;
        if (!watermarkCache.has(wmKey)) {
          watermarkCache.set(
            wmKey,
            await prepareWatermarkMark(config.protection.watermark, bundle.canvas.width, bundle.canvas.height),
          );
        }
        cachedMark = watermarkCache.get(wmKey) ?? null;
      } else {
        cachedMark = null;
      }

      const encoded = await encodeItem({
        canvas: bundle.canvas,
        items: itemsToEncode,
        filename: itemPlan.filename,
        config,
        cachedWatermarkMark: cachedMark,
      });

      if (signal?.aborted) {
        return { canceled: true, zipBlob: null, zipFilename, entries };
      }

      const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
      // Avoid wasting CPU re-deflating already compressed image/archive formats
      zip.file(itemPlan.filename, bytes, {
        compression: shouldStoreUncompressedInZip(encoded.format) ? 'STORE' : 'DEFLATE',
      });
      entries.push({
        index: itemPlan.index,
        id: itemPlan.id,
        canvasId: itemPlan.canvasId,
        canvasTitle: itemPlan.canvasTitle,
        ...(itemPlan.groupName ? { groupName: itemPlan.groupName } : {}),
        filename: itemPlan.filename,
        format: encoded.format,
        width: encoded.width,
        height: encoded.height,
        dpi: encoded.dpi,
        byteLength: bytes.byteLength,
      });

      // Yield briefly between items so busy-lock progress & cancel remain responsive
      if (i + 1 < plan.length) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      // Release temporary offscreen canvases immediately when processing multiple canvases
      if (sourceMode === 'canvases') {
        for (const layerItem of bundle.items) {
          if (layerItem.canvas && typeof layerItem.canvas.width === 'number') {
            layerItem.canvas.width = 0;
            layerItem.canvas.height = 0;
          }
        }
      }
    }

    if (signal?.aborted) {
      return { canceled: true, zipBlob: null, zipFilename, entries };
    }

    onProgress?.({
      completed: plan.length,
      total: plan.length,
      currentFilename: zipFilename,
      percent: 98,
    });

    zip.file(
      'batch_manifest.json',
      JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          sourceMode,
          presetName: config.presetName ?? null,
          namingTemplate: config.namingTemplate,
          count: entries.length,
          entries,
        },
        null,
        2,
      ),
    );

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    onProgress?.({
      completed: plan.length,
      total: plan.length,
      currentFilename: zipFilename,
      percent: 100,
    });

    return {
      canceled: false,
      zipBlob,
      zipFilename,
      entries,
    };
  } finally {
    for (const bundle of bundleCache.values()) {
      for (const layerItem of bundle.items) {
        if (layerItem.canvas && typeof layerItem.canvas.width === 'number') {
          layerItem.canvas.width = 0;
          layerItem.canvas.height = 0;
        }
      }
    }
    bundleCache.clear();
  }
}
