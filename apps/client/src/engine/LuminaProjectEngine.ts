import JSZip from 'jszip';
import {
  CanvasModel,
  DEFAULT_TILE_SIZE,
  LayerModel,
  StoryboardDocument,
  TileData,
  VectorStroke,
  computeTidiedAscendingNonMaskIds,
  normalizeStoryboardDocument,
  sanitizeLayerMetaForType,
} from '@atelier/shared';
import { ApiService } from '../services/api';
import { OfflineSessionStore } from '../services/offlineStore';
import { getProjectSavePicker, pickProjectFile, writeProjectFile } from '../services/projectFileHandles';
import { StoryboardStore } from '../services/storyboardStore';
import { compressTiles } from './commitWorkers';
import { compositeLayers, type LayerCanvasItem } from './layerComposite';
import { projectIoWorkerClient } from './projectIoWorkerClient';
import { loadSafeZipArchive, ZipSafetyError } from './zipSafeGuard';
import { ORA_MIMETYPE } from './oraCodec';
import type { CroppedLayerPixels } from './LayerManager';
import type { ClipImportSummary } from './clipProjectImporter';
import type { ProcreateImportSummary } from './procreateImporter';
import type { SvgImportSummary } from './svgVectorCodec';
import type { XdtsImportSummary } from './xdtsCodec';

import { detectProjectSaveFormat, type ProjectSaveFormat } from '../utils/projectFileFormat';
import { projectFileFingerprint } from '../utils/projectOpenGuard';

export { detectProjectSaveFormat, type ProjectSaveFormat };

export const LUMINA_MIMETYPE = 'application/x-lumina-drift-project';
// Adjustment metadata fits schema 1. Older apps will see an unknown layer type.
export const LUMINA_SCHEMA_VERSION = 1;
export const LUMINA_APP_VERSION = '1.6.6';

export function projectFilename(canvas: CanvasModel, format: ProjectSaveFormat = 'lumina'): string {
  const title = (canvas.title || 'artwork').replace(/[\\/:*?"<>|]/g, '_');
  return title.toLowerCase().endsWith(`.${format}`) ? title : `${title.replace(/\.(lumina|psd|ora)$/i, '')}.${format}`;
}

export interface LuminaProjectMeta {
  schemaVersion: number;
  appVersion: string;
  format: 'lumina-drift-project';
  pixelEncoding?: 'png' | 'ltiles-v1';
  createdAt: number;
  updatedAt: number;
  canvas: {
    id: string;
    title: string;
    width: number;
    height: number;
    bgColor: string;
    dpi: number;
  };
  layerCount: number;
  checksum: string;
}

export interface UnpackedLuminaProject {
  meta: LuminaProjectMeta;
  layers: LayerModel[];
  /** layerId -> PNG data URL */
  layerPngDataUrls: Record<string, string>;
  /** layerId -> deferred tile decode */
  layerTileProviders?: Record<string, () => Promise<TileData[]>>;
  vectorStrokes: Record<string, VectorStroke[]>;
  previewDataUrl: string | null;
  filePath?: string;
  /** Optional Storyboard metadata stored in animation.json (backward compatible with legacy .lumina) */
  storyboard?: StoryboardDocument;
  /** PSD import: adjustment layers left out (unsupported type) / converted only in part, as "name（type）" */
  adjustmentNotes?: { skipped: string[]; partial: string[] };
  /** .clip import summary: 3D-to-raster layers, cache-rasterized fallback layers, and skipped items */
  clipImportSummary?: ClipImportSummary;
  procreateImportSummary?: ProcreateImportSummary;
  svgImportSummary?: SvgImportSummary;
  xdtsImportSummary?: XdtsImportSummary;
}

async function computeSha256Hex(text: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const bytes = new TextEncoder().encode(text);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode canvas to Blob'));
      },
      type,
      quality
    );
  });
}

/** Converts a straight-alpha layer PNG data URL into premultiplied 256×256 LZ4 tiles */
export async function pngDataUrlToTiles(url: string, width: number, height: number): Promise<TileData[]> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const ts = DEFAULT_TILE_SIZE;
  const strip = document.createElement('canvas');
  strip.width = width;
  strip.height = ts;
  const ctx = strip.getContext('2d', { willReadFrequently: true })!;
  const raw: TileData[] = [];
  for (let y = 0; y < height; y += ts) {
    const h = Math.min(ts, height - y);
    ctx.clearRect(0, 0, width, ts);
    ctx.drawImage(img, 0, -y);
    const row = ctx.getImageData(0, 0, width, h).data;
    for (let x = 0; x < width; x += ts) {
      const w = Math.min(ts, width - x);
      const px = new Uint8Array(w * h * 4);
      let any = false;
      for (let yy = 0; yy < h; yy++) {
        for (let xx = 0; xx < w; xx++) {
          const s = (yy * width + x + xx) * 4;
          const a = row[s + 3];
          if (!a) continue;
          any = true;
          const d = (yy * w + xx) * 4;
          px[d] = Math.round((row[s] * a) / 255);
          px[d + 1] = Math.round((row[s + 1] * a) / 255);
          px[d + 2] = Math.round((row[s + 2] * a) / 255);
          px[d + 3] = a;
        }
      }
      if (any) raw.push({ col: x / ts, row: y / ts, width: w, height: h, compression: 'raw', data: px });
    }
  }
  return compressTiles(raw);
}

/**
 * Schema migration pipeline for forward/backward compatibility of .lumina project metadata.
 */
export function migrateLuminaProject(raw: any): LuminaProjectMeta {
  if (!raw || typeof raw !== 'object') {
    throw new Error('無效的 .lumina 專案中繼資料 (project.json)');
  }
  const now = Date.now();
  const c = raw.canvas || {};
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : LUMINA_SCHEMA_VERSION,
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : LUMINA_APP_VERSION,
    format: 'lumina-drift-project',
    ...(raw.pixelEncoding === 'png' || raw.pixelEncoding === 'ltiles-v1' ? { pixelEncoding: raw.pixelEncoding } : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
    canvas: {
      id: typeof c.id === 'string' ? c.id : `local_${now}`,
      title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : '未命名畫布',
      width: Math.max(64, Math.min(16384, Number(c.width) || 2048)),
      height: Math.max(64, Math.min(16384, Number(c.height) || 2048)),
      bgColor: typeof c.bgColor === 'string' ? c.bgColor : '#FFFFFF',
      dpi: Number(c.dpi) || 300,
    },
    layerCount: typeof raw.layerCount === 'number' ? raw.layerCount : 0,
    checksum: typeof raw.checksum === 'string' ? raw.checksum : '',
  };
}

export function normalizeLuminaLayers(layers: LayerModel[]): LayerModel[] {
  const dropped = new Set<string>();
  const normalized = layers.flatMap((layer) => {
    const result = sanitizeLayerMetaForType(layer.layerType, layer.meta);
    if (!result.ok) {
      dropped.add(layer.id);
      return [];
    }
    return [result.meta === layer.meta ? layer : { ...layer, meta: result.meta }];
  });
  return normalized.filter((layer) =>
    layer.layerType !== 'mask' || !layer.parentId || !dropped.has(layer.parentId)
  );
}

export interface LuminaProjectProgress {
  stage: 'prepare' | 'layers' | 'preview' | 'zip' | 'write';
  done: number;
  total: number;
  percent: number;
}

type OnProjectProgress = (progress: LuminaProjectProgress) => void;

interface TilePackAccess {
  readLayerTiles: (layerId: string) => Promise<TileData[]>;
  readVectorStrokes?: (layerId: string) => VectorStroke[] | undefined;
  renderPreviewDataUrl?: (maxSide: number) => Promise<string | null>;
}

export interface ProjectFastAccess extends TilePackAccess {
  readLayerCroppedPixels?: (layerId: string) => Promise<CroppedLayerPixels | null>;
  readExportLayers?: () => LayerModel[];
}

interface SaveProjectOptions {
  saveAs?: boolean;
  onlyExisting?: boolean;
  onProgress?: OnProjectProgress;
  fastAccess?: ProjectFastAccess;
  preferredFormat?: ProjectSaveFormat;
  targetFilePath?: string;
  prepare?: () => Promise<void>;
  signal?: AbortSignal;
}

async function packPngLayers(
  zip: JSZip, layerCanvases: LayerCanvasItem[], vectorStrokes: Record<string, VectorStroke[]>,
  reportLayers: (done: number, total: number) => void,
) {
  const pngLayers: { id: string; canvas: HTMLCanvasElement }[] = [];
  for (const item of layerCanvases) {
    if (item.layer.layerType !== 'group' && item.layer.layerType !== 'adjustment') {
      pngLayers.push({ id: item.layer.id, canvas: item.canvas });
    }
    if (item.layer.layerType === 'vector' && item.vectorStrokes?.length) {
      vectorStrokes[item.layer.id] = item.vectorStrokes;
    }
    if (item.mask?.id && item.mask.canvas) pngLayers.push({ id: item.mask.id, canvas: item.mask.canvas });
  }
  reportLayers(0, pngLayers.length);
  for (const [index, layer] of pngLayers.entries()) {
    const pngBlob = await canvasToBlob(layer.canvas, 'image/png');
    zip.file(`layers/layer_${layer.id}.png`, await pngBlob.arrayBuffer(), { compression: 'STORE' });
    reportLayers(index + 1, pngLayers.length);
    if ((index + 1) % 2 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

export class LuminaProjectEngine {
  /**
   * Packages the current canvas, layer hierarchy, layer pixels, masks, vectors, animation metadata,
   * and a 512px composite `preview.png` into an open-source `.lumina` ZIP container.
   */
  public static async packProject(
    canvas: CanvasModel,
    layers: LayerModel[],
    getLayerCanvases: () => Promise<LayerCanvasItem[]>,
    onProgress?: OnProjectProgress,
    fastAccess?: TilePackAccess,
    signal?: AbortSignal,
    storyboardOverride?: StoryboardDocument | null,
  ): Promise<{
    blob: Blob;
    uint8: Uint8Array;
    filename: string;
    previewDataUrl: string;
    meta: LuminaProjectMeta;
  }> {
    const assertNotAborted = () => {
      if (signal?.aborted) {
        throw typeof DOMException !== 'undefined'
          ? new DOMException('Project packing aborted.', 'AbortError')
          : Object.assign(new Error('Project packing aborted.'), { name: 'AbortError' });
      }
    };
    assertNotAborted();

    const orderedLayers = [...layers].sort((a, b) => a.sortOrder - b.sortOrder);
    const hierarchyJson = JSON.stringify(orderedLayers, null, 2);
    const animFolders = orderedLayers
      .filter((l) => l.layerType === 'group' && l.meta?.animation)
      .map((l) => ({
        folderId: l.id,
        name: l.name,
        animation: l.meta?.animation,
        cels: orderedLayers
          .filter((c) => c.parentId === l.id)
          .map((c) => ({ id: c.id, name: c.name, cel: c.meta?.cel })),
      }));
    const resolvedStoryboard =
      storyboardOverride !== undefined
        ? normalizeStoryboardDocument(storyboardOverride)
        : (await StoryboardStore.load(canvas.id)) ??
          normalizeStoryboardDocument(
            orderedLayers.find((l) => l.layerType === 'group' && l.meta?.animation?.storyboard)?.meta?.animation
              ?.storyboard,
          );
    const animationJson = JSON.stringify(
      {
        tracks: animFolders,
        ...(resolvedStoryboard ? { storyboard: resolvedStoryboard } : {}),
      },
      null,
      2,
    );
    const now = Date.now();
    const checksum = await computeSha256Hex(
      `${canvas.width}x${canvas.height}:${orderedLayers.length}:${hierarchyJson}`
    );
    const meta: LuminaProjectMeta = {
      schemaVersion: LUMINA_SCHEMA_VERSION,
      appVersion: LUMINA_APP_VERSION,
      format: 'lumina-drift-project',
      ...(fastAccess ? { pixelEncoding: 'ltiles-v1' as const } : {}),
      createdAt: canvas.createdAt || now,
      updatedAt: now,
      canvas: {
        id: canvas.id,
        title: canvas.title || '未命名畫布',
        width: canvas.width,
        height: canvas.height,
        bgColor: canvas.bgColor || '#FFFFFF',
        dpi: canvas.dpi || 300,
      },
      layerCount: orderedLayers.length,
      checksum,
    };
    const projectJson = JSON.stringify(meta, null, 2);

    onProgress?.({ stage: 'prepare', done: 0, total: 1, percent: 0 });
    if (onProgress) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assertNotAborted();

    const vectorStrokes: Record<string, VectorStroke[]> = {};
    let previewDataUrl = '';
    const reportPreview = (done: 0 | 1) =>
      onProgress?.({ stage: 'preview', done, total: 1, percent: done * 100 });
    const reportLayers = (done: number, total: number) =>
      onProgress?.({ stage: 'layers', done, total, percent: total ? Math.round(100 * done / total) : 100 });

    if (fastAccess) {
      reportPreview(0);
      if (onProgress) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assertNotAborted();
      let previewPngBytes: Uint8Array | undefined;
      const url = await fastAccess.renderPreviewDataUrl?.(512);
      const png = /^data:image\/png;base64,(.+)$/i.exec(url ?? '');
      if (url && png) {
        previewDataUrl = url;
        previewPngBytes = Uint8Array.from(atob(png[1]), (ch) => ch.charCodeAt(0));
      }
      reportPreview(1);

      const pixelLayers = layers.filter(({ layerType }) => layerType !== 'group' && layerType !== 'adjustment');
      const layersTiles: Array<{ layerId: string; tiles: TileData[] }> = [];
      reportLayers(0, pixelLayers.length);
      for (const [index, layer] of pixelLayers.entries()) {
        assertNotAborted();
        const tiles = await fastAccess.readLayerTiles(layer.id);
        if (tiles.length) layersTiles.push({ layerId: layer.id, tiles });
        if (layer.layerType === 'vector') {
          const strokes = fastAccess.readVectorStrokes?.(layer.id);
          if (strokes?.length) vectorStrokes[layer.id] = strokes;
        }
        reportLayers(index + 1, pixelLayers.length);
        if ((index + 1) % 2 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      assertNotAborted();

      const vectorsJson = JSON.stringify(vectorStrokes, null, 2);
      const uint8 = await projectIoWorkerClient.packLuminaZip(
        {
          mimetype: LUMINA_MIMETYPE,
          previewPngBytes,
          layersTiles,
          hierarchyJson,
          vectorsJson,
          animationJson,
          projectJson,
        },
        {
          signal,
          onProgress: (p) => {
            if (p.stage === 'zip') onProgress?.({ stage: 'zip', done: p.done, total: p.total, percent: p.percent });
          },
        },
      );
      const blob = new Blob([uint8 as unknown as BlobPart], { type: LUMINA_MIMETYPE });
      return { blob, uint8, filename: projectFilename(canvas), previewDataUrl, meta };
    }

    const zip = new JSZip();
    zip.file('mimetype', LUMINA_MIMETYPE, { compression: 'STORE' });
    const layerCanvases = await getLayerCanvases();
    if (layerCanvases) {
      zip.folder('layers');
      await packPngLayers(zip, layerCanvases, vectorStrokes, reportLayers);

      reportPreview(0);
      if (onProgress) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const scale = Math.min(1, 512 / Math.max(canvas.width, canvas.height));
      const thumb = document.createElement('canvas');
      thumb.width = Math.max(1, Math.round(canvas.width * scale));
      thumb.height = Math.max(1, Math.round(canvas.height * scale));
      const full = compositeLayers(layerCanvases, canvas.width, canvas.height, canvas.bgColor || '#FFFFFF');
      try {
        thumb.getContext('2d')!.drawImage(full, 0, 0, thumb.width, thumb.height);
        const preview = await canvasToBlob(thumb, 'image/png');
        previewDataUrl = thumb.toDataURL('image/png');
        zip.file('preview.png', await preview.arrayBuffer(), { compression: 'STORE' });
      } finally {
        thumb.width = thumb.height = full.width = full.height = 0;
      }
      reportPreview(1);
    }

    zip.folder('layers')!.file('hierarchy.json', hierarchyJson, { compression: 'DEFLATE' });
    zip.file('vectors.json', JSON.stringify(vectorStrokes, null, 2), { compression: 'DEFLATE' });
    zip.file('animation.json', animationJson, { compression: 'DEFLATE' });
    zip.file('project.json', projectJson, { compression: 'DEFLATE' });

    const uint8 = await zip.generateAsync({
      type: 'uint8array',
      compressionOptions: { level: 6 },
    }, (metadata) => {
      const percent = Math.round(metadata.percent);
      onProgress?.({ stage: 'zip', done: percent, total: 100, percent });
    });
    const blob = new Blob([uint8 as unknown as BlobPart], { type: LUMINA_MIMETYPE });
    return { blob, uint8, filename: projectFilename(canvas), previewDataUrl, meta };
  }

  /**
   * Unpacks and validates a `.lumina` ZIP archive from disk or drag-and-drop.
   */
  public static async unpackProject(
    input: Blob | ArrayBuffer | Uint8Array,
    filePath?: string,
    signal?: AbortSignal,
  ): Promise<UnpackedLuminaProject> {
    const { zip, budget } = await loadSafeZipArchive(input);

    const projectFile = zip.file('project.json');
    if (!projectFile) {
      throw new Error('此檔案不包含 project.json，不是有效的 .lumina 專案檔。');
    }
    const rawMeta = JSON.parse(await budget.readString(projectFile));
    const meta = migrateLuminaProject(rawMeta);

    const hierarchyFile = zip.file('layers/hierarchy.json');
    if (!hierarchyFile) {
      throw new Error('此 .lumina 專案檔缺少 layers/hierarchy.json 圖層結構資料。');
    }
    const layers = normalizeLuminaLayers(JSON.parse(await budget.readString(hierarchyFile)));

    let vectorStrokes: Record<string, VectorStroke[]> = {};
    const vectorsFile = zip.file('vectors.json');
    if (vectorsFile) {
      try {
        vectorStrokes = JSON.parse(await budget.readString(vectorsFile)) || {};
      } catch (error) {
        if (error instanceof ZipSafetyError) throw error;
        vectorStrokes = {};
      }
    }

    const layerPngDataUrls: Record<string, string> = {};
    const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);
    for (const layer of layers) {
      if (layer.layerType === 'adjustment') continue;
      const tileEntry = zip.file(`tiles/layer_${layer.id}.ltiles`);
      if (tileEntry) {
        layerTileProviders[layer.id] = async () =>
          projectIoWorkerClient.decodeLuminaTiles(await budget.readUint8Array(tileEntry), signal);
        continue;
      }
      const pngEntry = zip.file(`layers/layer_${layer.id}.png`);
      if (pngEntry) {
        layerPngDataUrls[layer.id] = `data:image/png;base64,${await budget.readBase64(pngEntry)}`;
      }
    }

    let previewDataUrl: string | null = null;
    const previewEntry = zip.file('preview.png');
    if (previewEntry) {
      try {
        previewDataUrl = `data:image/png;base64,${await budget.readBase64(previewEntry)}`;
      } catch (error) {
        if (error instanceof ZipSafetyError) throw error;
        previewDataUrl = null;
      }
    }

    let storyboard: StoryboardDocument | undefined;
    const animationFile = zip.file('animation.json');
    if (animationFile) {
      try {
        const parsedAnim = JSON.parse(await budget.readString(animationFile));
        const normalized = normalizeStoryboardDocument(parsedAnim?.storyboard);
        if (normalized) storyboard = normalized;
      } catch (error) {
        if (error instanceof ZipSafetyError) throw error;
      }
    }
    if (!storyboard) {
      const folderStoryboard = layers.find((l) => l.layerType === 'group' && l.meta?.animation?.storyboard)
        ?.meta?.animation?.storyboard;
      const normalized = normalizeStoryboardDocument(folderStoryboard);
      if (normalized) storyboard = normalized;
    }

    return {
      meta,
      layers,
      layerPngDataUrls,
      ...(Object.keys(layerTileProviders).length ? { layerTileProviders } : {}),
      vectorStrokes,
      previewDataUrl,
      filePath,
      ...(storyboard ? { storyboard } : {}),
    };
  }

  /**
   * Restores an unpacked `.lumina` project into a new canvas (offline or online depending on active mode).
   */
  public static async restoreToCanvas(
    unpacked: UnpackedLuminaProject,
    onProgress?: (done: number, total: number) => void,
    { shareEditableLayers = false, groupId }: { shareEditableLayers?: boolean; groupId?: string } = {},
  ): Promise<CanvasModel> {
    const { meta, layerPngDataUrls, layerTileProviders, vectorStrokes, filePath } = unpacked;
    const layers = normalizeLuminaLayers(unpacked.layers);
    const src = meta.canvas;
    const offline = OfflineSessionStore.isOfflineMode();
    const serverUrl = ApiService.getServerUrl();
    const { canvas, layers: defaults } = await ApiService.createCanvas({
      title: src.title,
      width: src.width,
      height: src.height,
      dpi: src.dpi,
      bgColor: src.bgColor,
      groupId,
    });
    const defaultIds = (defaults ?? []).map((d) => d.id);

    try {
      const byId = new Map(layers.map((l) => [l.id, l]));
      const depth = (l: LayerModel) => {
        let d = 0;
        for (let p = l.parentId; p && d < 32; p = byId.get(p)?.parentId ?? null) d++;
        return d;
      };

      const ordered = [...layers].sort((a, b) => depth(a) - depth(b) || a.sortOrder - b.sortOrder);
      const idMap = new Map<string, string>();
      const pixelIds = new Set([...Object.keys(layerPngDataUrls), ...Object.keys(layerTileProviders ?? {})]);
      const pixelEntries = [...pixelIds].filter((id) => {
        const layer = byId.get(id);
        return layer && layer.layerType !== 'adjustment';
      });
      const vectors = ordered.filter(
        (layer) => layer.layerType === 'vector' && vectorStrokes?.[layer.id]?.length
      );
      const total = ordered.length + pixelEntries.length + vectors.length;
      let done = 0;

      for (const l of ordered) {
        const shared = shareEditableLayers && !l.isLocked && l.layerType !== 'group' && l.layerType !== 'mask';
        const created = await ApiService.createLayer(canvas.id, {
          name: l.name,
          layerType: l.layerType,
          blendMode: l.blendMode,
          opacity: l.opacity,
          parentId: l.parentId ? idMap.get(l.parentId) ?? null : null,
          sortOrder: l.sortOrder,
          meta: l.meta ?? null,
          isPublic: shared,
          aclMode: shared ? 'shared_all' : undefined,
          screentoneEnabled: l.screentoneEnabled,
          screentoneLpi: l.screentoneLpi,
          screentoneAngle: l.screentoneAngle,
          screentoneDotScale: l.screentoneDotScale,
        });
        idMap.set(l.id, created.id);
        onProgress?.(++done, total);
      }

      // Remap cel.ref if any animation cel references another layer ID
      for (const l of ordered) {
        if (l.meta?.cel?.ref && idMap.has(l.meta.cel.ref)) {
          const newLayerId = idMap.get(l.id)!;
          const newRefId = idMap.get(l.meta.cel.ref)!;
          await ApiService.updateLayer(canvas.id, newLayerId, {
            meta: {
              ...l.meta,
              cel: { ...l.meta.cel, ref: newRefId },
            },
          });
        }
      }

      for (const oldId of pixelEntries) {
        const provider = layerTileProviders && Object.hasOwn(layerTileProviders, oldId)
          ? layerTileProviders[oldId]
          : undefined;
        const tiles = provider
          ? await provider()
          : await pngDataUrlToTiles(layerPngDataUrls[oldId], src.width, src.height);
        const targetLayerId = idMap.get(oldId)!;
        for (let i = 0; i < tiles.length; i += 48) {
          await ApiService.writeLayerTiles(
            canvas.id,
            targetLayerId,
            tiles.slice(i, i + 48),
            '載入 .lumina 專案'
          );
        }
        onProgress?.(++done, total);
        if (provider) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      for (const layer of vectors) {
        const layerId = idMap.get(layer.id)!;
        const strokes = vectorStrokes[layer.id];
        for (let i = 0; i < strokes.length; i += 48) {
          await ApiService.writeLayerVectors(
            canvas.id,
            layerId,
            strokes.slice(i, i + 48).map((stroke) => ({ ...stroke, layerId }))
          );
        }
        onProgress?.(++done, total);
      }

      for (const l of layers) {
        const id = idMap.get(l.id);
        const patch: Partial<Record<'isVisible' | 'clipToBelow' | 'alphaLocked' | 'isLocked', boolean>> = {};
        if (!l.isVisible) patch.isVisible = false;
        if (l.clipToBelow) patch.clipToBelow = true;
        if (l.alphaLocked) patch.alphaLocked = true;
        if (l.isLocked) patch.isLocked = true;
        if (id && Object.keys(patch).length) {
          await ApiService.updateLayer(canvas.id, id, patch);
        }
      }

      // Remove the default initial layer created with the canvas
      if (idMap.size) {
        const importedIds = new Set(idMap.values());
        for (const id of defaultIds) {
          if (importedIds.has(id)) continue;
          await ApiService.updateLayer(canvas.id, id, { isLocked: false }).catch(() => undefined);
          await ApiService.deleteLayer(canvas.id, id).catch(() => undefined);
        }
      }

      // Enforce exact tidied bottom-to-top order on server and offline store
      const ascendingOldIds = computeTidiedAscendingNonMaskIds(layers);
      const ascendingNewIds = ascendingOldIds
        .map((oldId) => idMap.get(oldId))
        .filter((id): id is string => Boolean(id));
      if (ascendingNewIds.length > 1) {
        await ApiService.reorderLayers(canvas.id, ascendingNewIds).catch(() => undefined);
      }

      if (unpacked.storyboard) {
        await StoryboardStore.save(canvas.id, unpacked.storyboard).catch(() => undefined);
      }

      if (filePath && /\.(lumina|psd|ora)$/i.test(filePath) && !shareEditableLayers) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, filePath);
      }
      return canvas;
    } catch (error) {
      if (serverUrl === ApiService.getServerUrl() && offline === OfflineSessionStore.isOfflineMode()) {
        await ApiService.deleteCanvas(canvas.id).catch((cleanupError) => {
          console.warn('Failed to remove the unfinished Lumina import:', canvas.id, cleanupError);
        });
      }
      throw error;
    }
  }

  /**
   * Saves the active canvas to its associated project format or a newly selected destination.
   */
  public static async saveProject(
    canvas: CanvasModel,
    layers: LayerModel[],
    getLayerCanvases: () => Promise<LayerCanvasItem[]>,
    options?: SaveProjectOptions,
  ): Promise<{ saved: boolean; filename?: string; filePath?: string; previewDataUrl?: string; format?: ProjectSaveFormat }> {
    const desktop = typeof window !== 'undefined' ? ((window as any).atelierDesktop ?? (window as any).atelierMobile) : undefined;
    const previousPath = OfflineSessionStore.getCanvasFilePath(canvas.id);
    const existingPath = options?.saveAs ? null : previousPath;
    let targetPath = options?.targetFilePath || existingPath || undefined;
    if (options?.onlyExisting && (!desktop?.saveLuminaFile || !targetPath)) return { saved: false };
    let format = targetPath ? detectProjectSaveFormat(targetPath)
      : options?.preferredFormat ?? detectProjectSaveFormat(previousPath);
    const { onProgress, fastAccess } = options ?? {};
    const reportWrite = () => onProgress?.({ stage: 'write', done: 0, total: 1, percent: 0 });

    if (desktop?.saveLuminaFile && desktop.pickProjectSavePath && !targetPath && !options?.onlyExisting) {
      const picked = await desktop.pickProjectSavePath({ defaultName: projectFilename(canvas, format), preferredFormat: format });
      if (picked?.canceled || !picked?.filePath) return { saved: false };
      targetPath = picked.filePath;
      format = detectProjectSaveFormat(targetPath);
    }

    const picker = desktop?.saveLuminaFile ? undefined : getProjectSavePicker();
    let handle: Awaited<ReturnType<typeof pickProjectFile>> | undefined;
    if (picker) {
      try {
        // The browser needs user activation to open a picker, so choose the file
        // before asynchronous canvas extraction and archive compression.
        handle = await pickProjectFile(picker, canvas.id, projectFilename(canvas, format), Boolean(existingPath), format);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return { saved: false };
        throw error;
      }
    }

    await options?.prepare?.();
    const filename = projectFilename(canvas, format);
    let packed: { blob?: Blob; uint8: Uint8Array; previewDataUrl?: string };
    if (format === 'psd') {
      onProgress?.({ stage: 'prepare', done: 0, total: 1, percent: 0 });
      const { ExportEngine } = await import('./ExportEngine');
      const bgColor = canvas.bgColor || '#FFFFFF';
      if (fastAccess?.readLayerCroppedPixels) {
        const { uint8, previewDataUrl } = await ExportEngine.exportPhotoshopPsdFromTiles({
          layers: fastAccess.readExportLayers?.() ?? layers,
          width: canvas.width,
          height: canvas.height,
          bgColor,
          readLayerCropped: fastAccess.readLayerCroppedPixels,
          options: {
            signal: options?.signal,
            onProgress: ({ stage, ...progress }) => onProgress?.({
              ...progress, stage: stage === 'layers' ? 'layers' : stage === 'composite' ? 'preview' : 'zip',
            }),
          },
        });
        packed = { uint8, previewDataUrl };
      } else {
        let previewDataUrl: string | undefined;
        const blob = await ExportEngine.exportPhotoshopPsd(await getLayerCanvases(), canvas.width, canvas.height, bgColor, {
          onPreview: (url) => { previewDataUrl = url; },
        });
        packed = { blob, uint8: new Uint8Array(await blob.arrayBuffer()), previewDataUrl };
      }
    } else if (format === 'ora') {
      onProgress?.({ stage: 'prepare', done: 0, total: 1, percent: 0 });
      const { ExportEngine } = await import('./ExportEngine');
      const { width, height, bgColor, dpi } = canvas;
      if (fastAccess?.readLayerCroppedPixels) {
        packed = await ExportEngine.exportOpenRasterFromTiles({
          layers: fastAccess.readExportLayers?.() ?? layers,
          width, height, bgColor, dpi,
          readLayerCropped: fastAccess.readLayerCroppedPixels,
          renderPreviewDataUrl: fastAccess.renderPreviewDataUrl,
          signal: options?.signal,
        });
      } else {
        let previewDataUrl: string | undefined;
        const blob = await ExportEngine.exportOpenRaster(await getLayerCanvases(), width, height, bgColor, {
          dpi, onPreview: (url) => { previewDataUrl = url; },
        });
        packed = { blob, uint8: new Uint8Array(await blob.arrayBuffer()), previewDataUrl };
      }
    } else {
      packed = await this.packProject(canvas, layers, getLayerCanvases, onProgress, fastAccess, options?.signal);
    }
    const { previewDataUrl } = packed;
    reportWrite();
    if (desktop?.saveLuminaFile) {
      const res = await desktop.saveLuminaFile({
        defaultName: filename,
        existingFilePath: targetPath,
        onlyExisting: options?.onlyExisting,
        format,
        data: packed.uint8,
        // Android streams the file to a native loopback receiver and reports transfer + SAF write
        // progress (Electron IPC payloads must stay structured-cloneable, so no callback there).
        ...(desktop.isAndroid && onProgress ? {
          onProgress: (p: { done: number; total: number; percent: number }) =>
            onProgress({ stage: 'write', done: p.done, total: p.total, percent: p.percent }),
        } : {}),
      });
      if (!res?.saved) return { saved: false };
      if (res.filePath) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, res.filePath);
        OfflineSessionStore.setCanvasFileFingerprint(canvas.id, await projectFileFingerprint(packed.uint8));
      }
      return { saved: true, filename, filePath: res.filePath, previewDataUrl, format };
    }

    const mime = { lumina: LUMINA_MIMETYPE, psd: 'image/vnd.adobe.photoshop', ora: ORA_MIMETYPE }[format];
    const blob = packed.blob ?? new Blob([packed.uint8 as BlobPart], { type: mime });
    if (handle) {
      await writeProjectFile(canvas.id, handle, blob);
      OfflineSessionStore.setCanvasFilePath(canvas.id, handle.name);
      OfflineSessionStore.setCanvasFileFingerprint(canvas.id, await projectFileFingerprint(packed.uint8));
      return { saved: true, filename: handle.name, filePath: handle.name, previewDataUrl, format };
    }

    // Web browser download fallback
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    return { saved: true, filename, previewDataUrl, format };
  }
}
