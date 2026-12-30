import JSZip from 'jszip';
import {
  CANVAS_MIN_DIMENSION, CANVAS_MAX_DIMENSION, INFINITE_WORLD_COORD_LIMIT, type CanvasMode, type InfiniteExportFrame,
  isLTile16Data, type CanvasColorDepth, type CanvasColorSpace,
  attachmentHashesOf,
  CanvasModel,
  DEFAULT_TILE_SIZE,
  LayerModel,
  StoryboardDocument,
  TileData,
  VectorStroke,
  computeTidiedAscendingNonMaskIds,
  normalizeStoryboardDocument,
  sanitizeLayerMetaForType,
  normalizeLayerComps,
  remapLayerComps,
  type LayerComp,
  shotFoldersOf,
} from '@atelier/shared';
import { ApiService } from '../services/api';
import { OfflineSessionStore } from '../services/offlineStore';
import { getProjectSavePicker, pickProjectFile, writeProjectFile } from '../services/projectFileHandles';
import { StoryboardStore } from '../services/storyboardStore';
import { loadCanvasGrid, normalizeCanvasGrid, saveCanvasGrid, type CanvasGridConfig } from './canvasGrid';
import { loadCanvasRuler, normalizeCanvasRuler, saveCanvasRuler, type CanvasRuler } from './canvasRuler';
import { layerCompsMeta, saveLayerComps } from './layerCompsStore';
import { savedSelections, type SavedSelectionFile } from './savedSelections';
import { projectPaperVisible, savePaperVisibility } from '../utils/layerColorDisplay';
import { canvasPinRefStore, type CanvasPinRefItem } from './canvasPinRefs';
import { getProjectHistoryInFile, getProjectHistoryResolution } from '../services/projectHistorySettings';
import { compressTiles } from './commitWorkers';
import { compositeLayers, type LayerCanvasItem } from './layerComposite';
import { readyFilterMaskItems } from './filterMaskBake';
import {
  canvasSnapshotStore, decodeSnapshotIndex, parseSnapshotPackFile, SNAPSHOT_INDEX_FILE, snapshotSceneFiles, type CanvasSnapshotEntry,
} from './canvasSnapshots';
import { layerAttachments } from '../services/layerAttachments';
import { isProjectCloneError, projectIoWorkerClient } from './projectIoWorkerClient';
import { decodeLayerTilesBinary, UnsupportedLuminaTileVersionError } from './luminaTilePack';
import { assertSafeCanvasSize } from './imageExportMetadata';
import { pageTurns } from './filterArea';
import { loadSafeZipArchive, ZipInPlace, ZipSafetyError, zipText } from './zipSafeGuard';
import { ORA_MIMETYPE } from './oraCodec';
import type { CroppedLayerPixels } from './LayerManager';
import type { ClipImportSummary } from './clipProjectImporter';
import type { ProcreateImportSummary } from './procreateImporter';
import type { SvgImportSummary } from './svgVectorCodec';
import type { XdtsImportSummary } from './xdtsCodec';

import { detectProjectSaveFormat, type ProjectSaveFormat } from '../utils/projectFileFormat';
import { projectFileFingerprint } from '../utils/projectOpenGuard';
import type { VideoExportResolution } from './videoExport';
import { historyTilesFromWebp, historyTilesToWebp } from './luminaHistoryWebp';
import {
  LUMINA_SCENE3D_FILE,
  collectScene3DForPack,
  getModel,
  layerSceneEntryName,
  modelEntryName,
  parseLayerSceneEntryName,
  parseModelEntryName,
  putModel,
  scene3dStore,
  type StoredModel,
} from './reference3d/scene3dStore';
import {
  decodeLuminaHistory,
  encodeLuminaHistory,
  HISTORY_MAX_BYTES,
  historyScaleFor,
  LUMINA_HISTORY_INDEX,
  scaleHistoryOps,
  type LuminaHistoryEntry,
  type LuminaHistoryOp,
} from './luminaHistory';

async function pinRefsMeta(canvasId: string): Promise<{ pinRefs?: CanvasPinRefItem[] }> {
  const pinRefs = await canvasPinRefStore.exportPayload(canvasId);
  return pinRefs.length ? { pinRefs } : {};
}

async function savedSelectionsMeta(canvasId: string): Promise<{ savedSelections?: SavedSelectionFile[] }> {
  const items = await savedSelections.exportPayload(canvasId);
  return items.length ? { savedSelections: items } : {};
}

export { detectProjectSaveFormat, type ProjectSaveFormat };

export const LUMINA_MIMETYPE = 'application/x-lumina-drift-project';
// Adjustment metadata fits schema 1. Older apps will see an unknown layer type.
export const LUMINA_SCHEMA_VERSION = 1;
export const LUMINA_APP_VERSION = '1.10.7';
/** Room kept free in the 512 MB budget for vectors.json, the mimetype and archive headers */
const HISTORY_FILE_OVERHEAD_BYTES = 8 * 1024 * 1024;

// Paths a canvas keeps saving back to: project files, packed animation projects and a project folder's project.json
function remembersProjectPath(filePath: string): boolean {
  return /\.(luminaproj|lumina|psd|ora)$/i.test(filePath) || /(^|[\\/])project\.json$/i.test(filePath);
}

export function projectFilename(canvas: CanvasModel, format: ProjectSaveFormat = 'lumina'): string {
  // Emoji in a canvas title (the solo canvas is "🎨 …") make awkward file and folder names
  const title = ((canvas.title || '').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').trim() || 'artwork').replace(/[\\/:*?"<>|]/g, '_');
  return title.toLowerCase().endsWith(`.${format}`) ? title : `${title.replace(/\.(luminaproj|lumina|psd|ora)$/i, '')}.${format}`;
}

export interface LuminaProjectMeta {
  schemaVersion: number;
  appVersion: string;
  format: 'lumina-drift-project';
  pixelEncoding?: 'png' | 'ltiles-v1' | 'ltiles-v2' | 'ltiles-v3' | 'ltiles-v4';
  createdAt: number;
  updatedAt: number;
  canvas: {
    colorDepth?: CanvasColorDepth;
    colorSpace?: CanvasColorSpace;
    canvasMode?: CanvasMode;
    exportFrame?: InfiniteExportFrame | null;
    id: string;
    title: string;
    width: number;
    height: number;
    bgColor: string;
    paperVisible?: boolean;
    dpi: number;
  };
  layerCount: number;
  checksum: string;
  /** 方格／六角網格 of this canvas (older versions ignore it) */
  canvasGrid?: CanvasGridConfig;
  /** The canvas's own ruler (older versions ignore it) */
  canvasRuler?: CanvasRuler;
  /** 圖層組合 of this canvas, keyed by the layer ids in this file (older versions ignore it) */
  layerComps?: LayerComp[];
  pinRefs?: CanvasPinRefItem[];
  /** 專案選區 of this canvas (older versions ignore it) */
  savedSelections?: SavedSelectionFile[];
}

/** What a save did with the canvas's replay history */
export interface LuminaHistoryReport {
  /** false: the history could not fit even merged, so the file has none */
  written: boolean;
  /** The oldest part was merged into coarser steps to stay under the size limit */
  thinned: boolean;
  opCount: number;
  tileBytes: number;
  resolution: VideoExportResolution;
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
  adjustmentNotes?: { skipped: string[]; partial: string[]; effects?: string[] };
  /** .clip import summary: 3D-to-raster layers, cache-rasterized fallback layers, and skipped items */
  clipImportSummary?: ClipImportSummary;
  procreateImportSummary?: ProcreateImportSummary;
  svgImportSummary?: SvgImportSummary;
  xdtsImportSummary?: XdtsImportSummary;
  /** 3D reference scene (scene3d/scene.json), independent 3D layer scenes (scene3d/layers/*.json) and models */
  scene3d?: { scene?: unknown; layerScenes?: Record<string, unknown>; models: StoredModel[] };
  /** 畫布快照: the layer ids are those in this file, the paint is still packed */
  snapshots?: { entries: CanvasSnapshotEntry[]; packs: Map<string, Uint8Array> };
  /** Replay history stored in the file, read only when the canvas is restored (null: none or unreadable) */
  historyProvider?: () => Promise<LuminaHistoryOp[] | null>;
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
  return drawableToTiles(img, width, height);
}

/** Any straight-alpha picture (image, canvas) drawn at 0,0 into premultiplied 256×256 LZ4 tiles */
export async function drawableToTiles(img: CanvasImageSource, width: number, height: number): Promise<TileData[]> {
  const ts = DEFAULT_TILE_SIZE;
  // Keep the strip below the browser's one-dimensional backing-store limit.
  const stripWidth = Math.min(width, 8192);
  const strip = document.createElement('canvas');
  strip.width = stripWidth;
  strip.height = ts;
  const ctx = strip.getContext('2d', { willReadFrequently: true })!;
  const raw: TileData[] = [];
  for (let y = 0; y < height; y += ts) {
    const h = Math.min(ts, height - y);
    for (let start = 0; start < width; start += stripWidth) {
      const span = Math.min(stripWidth, width - start);
      ctx.clearRect(0, 0, span, ts);
      ctx.drawImage(img, -start, -y);
      const row = ctx.getImageData(0, 0, span, h).data;
      for (let x = 0; x < span; x += ts) {
        const w = Math.min(ts, span - x);
        const px = new Uint8Array(w * h * 4);
        let any = false;
        for (let yy = 0; yy < h; yy++) {
          for (let xx = 0; xx < w; xx++) {
            const s = (yy * span + x + xx) * 4;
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
        if (any) raw.push({ col: (start + x) / ts, row: y / ts, width: w, height: h, compression: 'raw', data: px });
      }
    }
  }
  return compressTiles(raw);
}

/**
 * Schema migration pipeline for forward/backward compatibility of .lumina project metadata.
 */
/** The canvas's grid goes into project.json once it has been set up */
/** The 3D reference scene and its model files, written as extra archive entries (older versions ignore them) */
async function scene3dEntries(canvasId: string, layers: readonly LayerModel[]): Promise<LuminaHistoryEntry[]> {
  try {
    const packed = await collectScene3DForPack(canvasId, new Set(layers.map((l) => l.id)));
    if (!packed) return [];
    const entries: LuminaHistoryEntry[] = [];
    if (packed.scene) {
      entries.push({ name: LUMINA_SCENE3D_FILE, data: JSON.stringify(packed.scene), compression: 'DEFLATE' });
    }
    for (const [layerId, lScene] of Object.entries(packed.layerScenes)) {
      entries.push({ name: layerSceneEntryName(layerId), data: JSON.stringify(lScene), compression: 'DEFLATE' });
    }
    for (const m of packed.models) {
      entries.push({ name: modelEntryName(m), data: m.bytes, compression: 'DEFLATE' });
    }
    return entries;
  } catch (error) {
    console.warn('[lumina] 3D reference scene left out of the file:', error);
    return [];
  }
}

const ATTACHMENT_ENTRY = /^attachments\/([0-9a-f]{64})\.bin$/;

/** The attachments the layers refer to, one entry each */
async function attachmentEntries(layers: readonly LayerModel[]): Promise<LuminaHistoryEntry[]> {
  const entries: LuminaHistoryEntry[] = [];
  for (const hash of attachmentHashesOf(layers)) {
    const data = await layerAttachments.waitFor(hash, 8000);
    if (data) entries.push({ name: `attachments/${hash}.bin`, data, compression: 'STORE' });
    else console.warn('[lumina] Layer attachment left out of the file, it never arrived:', hash);
  }
  return entries;
}

/** Snapshots never take more of a project file than this; the oldest stay on this device only */
const SNAPSHOT_MAX_BYTES = 160 * 1024 * 1024;

/** The canvas's snapshots with the attachments and 3D files only they need; `have` is in the file already */
async function snapshotEntries(canvasId: string, have: readonly LuminaHistoryEntry[] = []): Promise<{ entries: LuminaHistoryEntry[]; leftOut: number }> {
  try {
    const { files, entries: snapshots, leftOut } = await canvasSnapshotStore.exportFiles(canvasId, SNAPSHOT_MAX_BYTES);
    const entries = await attachmentEntries(snapshots.flatMap((s) => s.layers.map((l) => l.model)));
    for (const hash of snapshotSceneFiles(snapshots)) {
      const model = await getModel(hash);
      if (model) entries.push({ name: modelEntryName(model), data: model.bytes, compression: 'DEFLATE' });
    }
    for (const [name, data] of files) entries.push({ name, data, compression: typeof data === 'string' ? 'DEFLATE' : 'STORE' });
    const names = new Set(have.map((e) => e.name));
    return { entries: entries.filter((e) => !names.has(e.name)), leftOut };
  } catch (error) {
    console.warn('[lumina] Snapshots left out of the file:', error);
    return { entries: [], leftOut: canvasSnapshotStore.list(canvasId).length };
  }
}

/** Everything a canvas keeps beside its layers: 3D scenes, attachments and snapshots, each file once */
async function linkedEntries(canvasId: string, layers: readonly LayerModel[], withSnapshots = true): Promise<{
  entries: LuminaHistoryEntry[]; bytes: number; snapshotsLeftOut: number;
}> {
  const own = [...(await scene3dEntries(canvasId, layers)), ...(await attachmentEntries(layers))];
  const snapshots = withSnapshots ? await snapshotEntries(canvasId, own) : { entries: [], leftOut: 0 };
  const entries = [...own, ...snapshots.entries];
  return {
    entries, snapshotsLeftOut: snapshots.leftOut,
    bytes: entries.reduce((sum, e) => sum + (typeof e.data === 'string' ? e.data.length : e.data.byteLength), 0),
  };
}

/** The snapshots in a file, their paint still packed */
export async function readSnapshots(
  names: readonly string[], read: (name: string) => Uint8Array | Promise<Uint8Array>,
): Promise<UnpackedLuminaProject['snapshots']> {
  if (!names.includes(SNAPSHOT_INDEX_FILE)) return undefined;
  try {
    const packs = new Map<string, Uint8Array>();
    for (const name of names) {
      const id = parseSnapshotPackFile(name);
      if (id) packs.set(id, await read(name));
    }
    const entries = decodeSnapshotIndex(new TextDecoder().decode(await read(SNAPSHOT_INDEX_FILE)), (id) => packs.has(id));
    return entries.length ? { entries, packs } : undefined;
  } catch (error) {
    if (error instanceof ZipSafetyError) throw error;
    console.warn('[lumina] Snapshots in this file could not be read; opening without them:', error);
    return undefined;
  }
}

async function restoreSnapshots(canvasId: string, { snapshots }: UnpackedLuminaProject, idMap: ReadonlyMap<string, string>) {
  if (!snapshots) return;
  await canvasSnapshotStore.importFiles(canvasId, snapshots.entries, snapshots.packs, idMap)
    .catch((error) => console.warn('[lumina] Could not keep the snapshots of this file:', error));
}

/** Reads those entries back: attachments go straight into this device's store, 3D scenes and models are returned */
export async function readLinkedFiles(
  names: readonly string[], read: (name: string) => Uint8Array | Promise<Uint8Array>, layers: readonly LayerModel[],
): Promise<UnpackedLuminaProject['scene3d']> {
  const used = new Set(attachmentHashesOf(layers));
  for (const name of names) {
    const hash = ATTACHMENT_ENTRY.exec(name)?.[1];
    if (!hash || !used.has(hash)) continue;
    if (!(await layerAttachments.accept(hash, await read(name)))) {
      console.warn('[lumina] Damaged layer attachment in this file:', hash);
    }
  }
  try {
    const json = async (name: string) => JSON.parse(new TextDecoder().decode(await read(name)));
    const scene = names.includes(LUMINA_SCENE3D_FILE) ? await json(LUMINA_SCENE3D_FILE) : undefined;
    const layerScenes: Record<string, unknown> = {};
    const models: StoredModel[] = [];
    for (const name of names) {
      const layerId = parseLayerSceneEntryName(name);
      if (layerId) layerScenes[layerId] = await json(name);
      const model = parseModelEntryName(name);
      if (model) models.push({ ...model, name: model.hash.slice(0, 12), bytes: await read(name) });
    }
    const ownScenes = Object.keys(layerScenes).length > 0;
    // Models may be there for the snapshots alone
    if (scene === undefined && !ownScenes && !models.length) return undefined;
    return { ...(scene !== undefined ? { scene } : {}), ...(ownScenes ? { layerScenes } : {}), models };
  } catch (error) {
    if (error instanceof ZipSafetyError) throw error;
    console.warn('[lumina] 3D reference scene in this file could not be read:', error);
    return undefined;
  }
}

const withSnapshotLayers = (layers: readonly LayerModel[], snapshots: UnpackedLuminaProject['snapshots']) =>
  [...layers, ...(snapshots?.entries.flatMap((s) => s.layers.map((l) => l.model)) ?? [])];

/** Puts a file's 3D reference scene, independent 3D layer scenes and models back for the restored canvas */
async function restoreScene3D(
  canvasId: string,
  unpacked: UnpackedLuminaProject,
  width: number,
  height: number,
  idMap?: Map<string, string>,
) {
  if (!unpacked.scene3d) return;
  for (const m of unpacked.scene3d.models) await putModel(m.bytes, m.format, m.name).catch(() => undefined);
  if (unpacked.scene3d.scene) {
    scene3dStore.restore(canvasId, unpacked.scene3d.scene, width, height);
  }
  if (unpacked.scene3d.layerScenes) {
    for (const [oldLayerId, rawScene] of Object.entries(unpacked.scene3d.layerScenes)) {
      const targetId = idMap?.get(oldLayerId) ?? oldLayerId;
      scene3dStore.restoreLayer(canvasId, targetId, rawScene, width, height);
    }
  }
  // Fallback: restore any embedded sceneData stored in scene3d layer metadata
  for (const layer of unpacked.layers) {
    if (layer.layerType === 'scene3d' && layer.meta?.scene3d?.sceneData) {
      const targetId = idMap?.get(layer.id) ?? layer.id;
      const alreadyRestored = unpacked.scene3d.layerScenes && Object.prototype.hasOwnProperty.call(unpacked.scene3d.layerScenes, layer.id);
      if (!alreadyRestored) {
        scene3dStore.restoreLayer(canvasId, targetId, layer.meta.scene3d.sceneData, width, height);
      }
    }
  }
}

function canvasGridMeta(canvasId: string): Pick<LuminaProjectMeta, 'canvasGrid' | 'canvasRuler'> {
  const grid = loadCanvasGrid(canvasId);
  const ruler = loadCanvasRuler(canvasId);
  return { ...(grid ? { canvasGrid: grid } : {}), ...(ruler ? { canvasRuler: ruler } : {}) };
}

type ProjectCanvas = CanvasModel & { exportFrame?: InfiniteExportFrame | null };

function canvasFields(canvas: Pick<ProjectCanvas, 'colorDepth' | 'colorSpace' | 'canvasMode' | 'exportFrame'>) {
  const mode = canvas.canvasMode;
  const frame = canvas.exportFrame;
  const limit = INFINITE_WORLD_COORD_LIMIT;
  const valid = frame && [frame.x, frame.y, frame.width, frame.height].every(Number.isSafeInteger)
    && frame.width > 0 && frame.height > 0 && frame.x >= -limit && frame.y >= -limit
    && frame.x + frame.width <= limit && frame.y + frame.height <= limit;
  return {
    ...(canvas.colorDepth === 16 ? { colorDepth: 16 as const } : {}),
    ...(canvas.colorSpace === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
    ...(mode === 'infinite' || mode === 'fixed' ? { canvasMode: mode } : {}),
    ...(frame === null ? { exportFrame: null } : valid && frame
      ? { exportFrame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height } } : {}),
  };
}

function decodeProjectTiles(bytes: Uint8Array) {
  try { return decodeLayerTilesBinary(bytes); }
  catch (error) {
    if (error instanceof UnsupportedLuminaTileVersionError) {
      throw new Error('LUMINA_UNSUPPORTED_TILE_VERSION: 此檔案包含新版流光的高色深／無限畫布／圖塊資料，請更新流光至最新版本。');
    }
    throw error;
  }
}

function noteSignedTiles(meta: LuminaProjectMeta, tiles: TileData[]) {
  if (tiles.some(t => t.bitDepth === 16 || (t.compression === 'ltile' && t.data instanceof Uint8Array && isLTile16Data(t.data)))) {
    meta.pixelEncoding = 'ltiles-v4';
    meta.canvas.colorDepth = 16;
  }
  if (tiles.some(t => t.col < 0 || t.row < 0)) {
    if (meta.pixelEncoding !== 'ltiles-v4') meta.pixelEncoding = 'ltiles-v3';
    meta.canvas.canvasMode = 'infinite';
  }
}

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
    ...(raw.pixelEncoding === 'png' || raw.pixelEncoding === 'ltiles-v1' || raw.pixelEncoding === 'ltiles-v2' || raw.pixelEncoding === 'ltiles-v3' || raw.pixelEncoding === 'ltiles-v4'
      ? { pixelEncoding: raw.pixelEncoding }
      : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
    canvas: {
      ...canvasFields(c),
      id: typeof c.id === 'string' ? c.id : `local_${now}`,
      title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : '未命名畫布',
      width: Math.max(CANVAS_MIN_DIMENSION, Math.min(CANVAS_MAX_DIMENSION, Math.round(Number(c.width) || 2048))),
      height: Math.max(CANVAS_MIN_DIMENSION, Math.min(CANVAS_MAX_DIMENSION, Math.round(Number(c.height) || 2048))),
      bgColor: typeof c.bgColor === 'string' ? c.bgColor : '#FFFFFF',
      paperVisible: typeof c.paperVisible === 'boolean' ? c.paperVisible : true,
      dpi: Number(c.dpi) || 300,
    },
    layerCount: typeof raw.layerCount === 'number' ? raw.layerCount : 0,
    checksum: typeof raw.checksum === 'string' ? raw.checksum : '',
    ...(raw.canvasGrid && typeof raw.canvasGrid === 'object' ? { canvasGrid: normalizeCanvasGrid(raw.canvasGrid) } : {}),
    ...(normalizeCanvasRuler(raw.canvasRuler) ? { canvasRuler: normalizeCanvasRuler(raw.canvasRuler)! } : {}),
    ...(Array.isArray(raw.layerComps) && raw.layerComps.length ? { layerComps: normalizeLayerComps(raw.layerComps) } : {}),
    ...(Array.isArray(raw.pinRefs) && raw.pinRefs.length ? { pinRefs: raw.pinRefs } : {}),
    ...(Array.isArray(raw.savedSelections) && raw.savedSelections.length ? { savedSelections: raw.savedSelections } : {}),
  };
}

/** The layer's settings that can be read; one this version does not understand must not cost the whole layer */
function readableMeta(layer: LayerModel): ReturnType<typeof sanitizeLayerMetaForType> {
  const whole = sanitizeLayerMetaForType(layer.layerType, layer.meta);
  if (whole.ok || !layer.meta || typeof layer.meta !== 'object' || layer.layerType === 'adjustment') return whole;
  const kept = Object.entries(layer.meta).filter(([key, value]) => sanitizeLayerMetaForType(layer.layerType, { [key]: value }).ok);
  return sanitizeLayerMetaForType(layer.layerType, Object.fromEntries(kept));
}

export function normalizeLuminaLayers(layers: LayerModel[]): LayerModel[] {
  const dropped = new Set<string>();
  const normalized = layers.flatMap((layer) => {
    const result = readableMeta(layer);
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

export type OnProjectProgress = (progress: LuminaProjectProgress) => void;

interface TilePackAccess {
  readLayerTiles: (layerId: string) => Promise<TileData[]>;
  getLayerVersions?: () => Record<string, number>;
  readVectorStrokes?: (layerId: string) => VectorStroke[] | undefined;
  renderPreviewDataUrl?: (maxSide: number) => Promise<string | null>;
}

export interface NativeParsedLuminaInput {
  projectJson: string;
  hierarchyJson: string;
  vectorsJson: string | null;
  animationJson: string | null;
  previewPngBytes: Uint8Array | null;
  layerTileBlobs: Record<string, Uint8Array>;
  layerPngBlobs: Record<string, Uint8Array>;
  historyIndexJson: string | null;
  historyChunks: Record<string, Uint8Array>;
  /** 3D scenes, models and layer attachments, by their name in the file */
  linkedFiles?: Record<string, Uint8Array>;
  fingerprint: string;
  byteLength: number;
}

interface SavedLuminaSnapshotRef {
  filePath: string;
  fingerprint: string;
  width: number;
  height: number;
  layerVersions: Record<string, number>;
  nonEmptyLayerIds: Set<string>;
}

const savedLuminaSnapshots = new Map<string, SavedLuminaSnapshotRef>();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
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
  /** File name offered in the save dialog / download instead of the canvas title (save incremental) */
  defaultName?: string;
  prepare?: () => Promise<void>;
  /** Asked once the file's format is known, before anything is written; false stops the save */
  confirmFormat?: (format: ProjectSaveFormat) => Promise<boolean>;
  signal?: AbortSignal;
  /** 打包: write a packed .luminaproj copy and keep saving to the current file or folder */
  packedCopy?: boolean;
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

/** Maps the file's history onto the restored layers; layers that no longer exist are left out, as in a replay */
export function remapHistoryOps(ops: readonly LuminaHistoryOp[], idMap: ReadonlyMap<string, string>): LuminaHistoryOp[] {
  const out: LuminaHistoryOp[] = [];
  for (const op of ops) {
    const layerId = idMap.get(op.layerId);
    if (layerId) out.push({ ...op, layerId });
  }
  return out;
}

async function restoreReplayHistory(
  canvasId: string,
  historyProvider: UnpackedLuminaProject['historyProvider'],
  idMap: ReadonlyMap<string, string>,
): Promise<boolean> {
  const fileOps = historyProvider ? await historyProvider() : null;
  // Keep WebP history tiles as WebP in IndexedDB instead of transcoding thousands of ops to LZ4 on open;
  // TimeLapseEngine decodes WebP lazily only when the user opens replay, and re-saving reuses WebP directly.
  const ops = fileOps ? remapHistoryOps(fileOps, idMap) : [];
  if (ops.length) await OfflineSessionStore.importHistoryOps(canvasId, ops);
  else OfflineSessionStore.deferBaseSnapshotOps(canvasId);
  return ops.length > 0;
}

export class LuminaProjectEngine {
  /**
   * Packages the current canvas, layer hierarchy, layer pixels, masks, vectors, animation metadata,
   * and a 512px composite `preview.png` into an open-source `.lumina` ZIP container.
   */
  public static async packProject(
    canvas: ProjectCanvas,
    layers: LayerModel[],
    getLayerCanvases: () => Promise<LayerCanvasItem[]>,
    onProgress?: OnProjectProgress,
    fastAccess?: TilePackAccess,
    signal?: AbortSignal,
    storyboardOverride?: StoryboardDocument | null,
    packOptions?: {
      includeHistory?: boolean;
      historyResolution?: VideoExportResolution;
      /** false: this is one part of the canvas, its snapshots go elsewhere or nowhere */
      snapshots?: boolean;
    },
  ): Promise<{
    blob: Blob;
    uint8: Uint8Array;
    filename: string;
    previewDataUrl: string;
    meta: LuminaProjectMeta;
    history?: LuminaHistoryReport;
    snapshotsLeftOut?: number;
  }> {
    if (!fastAccess && (canvas.colorDepth === 16 || canvas.canvasMode === 'infinite' || canvas.width > 32767 || canvas.height > 32767 || canvas.width * canvas.height > 268_435_456)) {
      if (!OfflineSessionStore.isOfflineCanvas(canvas.id)) {
        throw new Error(canvas.colorDepth === 16 ? '高色深畫布需要圖塊資料才能完整儲存。' : '大型或無限畫布需要圖塊資料才能完整儲存。');
      }
      const { bundle } = await OfflineSessionStore.getSnapshot(canvas.id);
      const snapshots = new Map(bundle.layers.map(layer => [layer.layerId, layer]));
      fastAccess = {
        readLayerTiles: async id => snapshots.get(id)?.tiles ?? [],
        readVectorStrokes: id => snapshots.get(id)?.vectorStrokes,
      };
    }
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
      ...(fastAccess ? { pixelEncoding: canvas.colorDepth === 16 ? 'ltiles-v4' as const : canvas.canvasMode === 'infinite' ? 'ltiles-v3' as const : 'ltiles-v2' as const } : {}),
      createdAt: canvas.createdAt || now,
      updatedAt: now,
      canvas: {
        ...canvasFields(canvas),
        id: canvas.id,
        title: canvas.title || '未命名畫布',
        width: canvas.width,
        height: canvas.height,
        bgColor: canvas.bgColor || '#FFFFFF',
        paperVisible: projectPaperVisible(canvas),
        dpi: canvas.dpi || 300,
      },
      layerCount: orderedLayers.length,
      checksum,
      ...canvasGridMeta(canvas.id),
      ...layerCompsMeta(canvas.id),
      ...(await pinRefsMeta(canvas.id)),
      ...(await savedSelectionsMeta(canvas.id)),
    };
    const projectJson = JSON.stringify(meta, null, 2);

    // Replay history of a solo canvas, so the drawing process travels with the file. Built once the
    // layers are known: the whole file has to stay inside a phone's 512 MB archive budget.
    let history: LuminaHistoryReport | undefined;
    const linked = await linkedEntries(canvas.id, layers, packOptions?.snapshots);
    const snapshotNote = linked.snapshotsLeftOut ? { snapshotsLeftOut: linked.snapshotsLeftOut } : {};
    const buildHistoryEntries = async (layerBytes: number): Promise<LuminaHistoryEntry[]> => {
      if (!packOptions?.includeHistory || !OfflineSessionStore.isOfflineCanvas(canvas.id)) return [];
      const ops = await OfflineSessionStore.getHistoryOpsForExport(canvas.id);
      assertNotAborted();
      if (!ops.length) return [];
      const resolution = packOptions.historyResolution ?? '1080p';
      const scale = historyScaleFor(canvas.width, canvas.height, resolution);
      // Only decode stored WebP tiles if the chosen export resolution is smaller than their stored scale
      const needsWebpDecode = scale < 1 && ops.some((op) =>
        Array.isArray(op?.payload?.tiles) && op.payload.tiles.some((t: any) =>
          t?.compression === 'webp' && ((t.scale && t.scale > 0 ? t.scale : 1) > scale)));
      const readyForScale = needsWebpDecode ? await historyTilesFromWebp(ops) : ops;
      assertNotAborted();
      const scaled = await scaleHistoryOps(readyForScale, scale, canvas.width, canvas.height);
      assertNotAborted();
      const compact = await historyTilesToWebp(scaled);
      assertNotAborted();
      const budget = HISTORY_MAX_BYTES - HISTORY_FILE_OVERHEAD_BYTES - layerBytes - linked.bytes
        - hierarchyJson.length - animationJson.length - projectJson.length;
      const encoded = budget > 0 ? encodeLuminaHistory(compact, budget) : null;
      history = encoded
        ? { written: true, thinned: encoded.thinned, opCount: encoded.opCount, tileBytes: encoded.tileBytes, resolution }
        : { written: false, thinned: false, opCount: 0, tileBytes: 0, resolution };
      return encoded?.entries ?? [];
    };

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
        noteSignedTiles(meta, tiles);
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
      let layerBytes = vectorsJson.length + (previewPngBytes?.byteLength ?? 0);
      for (const { tiles } of layersTiles) for (const t of tiles) layerBytes += (typeof t.data === "string" ? t.data.length : t.data?.byteLength ?? 0) + 32;
      const historyEntries = await buildHistoryEntries(layerBytes);
      const uint8 = await projectIoWorkerClient.packLuminaZip(
        {
          mimetype: LUMINA_MIMETYPE,
          previewPngBytes,
          layersTiles,
          hierarchyJson,
          vectorsJson,
          animationJson,
          projectJson: JSON.stringify(meta, null, 2),
          extraEntries: [...historyEntries, ...linked.entries],
        },
        {
          signal,
          onProgress: (p) => {
            if (p.stage === 'zip') onProgress?.({ stage: 'zip', done: p.done, total: p.total, percent: p.percent });
          },
        },
      );
      const blob = new Blob([uint8 as unknown as BlobPart], { type: LUMINA_MIMETYPE });
      return { blob, uint8, filename: projectFilename(canvas), previewDataUrl, meta, ...(history ? { history } : {}), ...snapshotNote };
    }

    const zip = new JSZip();
    zip.file('mimetype', LUMINA_MIMETYPE, { compression: 'STORE' });
    assertSafeCanvasSize(canvas.width, canvas.height);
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
      const full = compositeLayers(await readyFilterMaskItems(layerCanvases, canvas.width, canvas.height), canvas.width, canvas.height, canvas.bgColor || '#FFFFFF');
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

    zip.folder('layers')!.file('hierarchy.json', zipText(hierarchyJson), { compression: 'DEFLATE' });
    zip.file('vectors.json', zipText(JSON.stringify(vectorStrokes, null, 2)), { compression: 'DEFLATE' });
    zip.file('animation.json', zipText(animationJson), { compression: 'DEFLATE' });
    zip.file('project.json', zipText(projectJson), { compression: 'DEFLATE' });
    {
      // PNG layers: the archive's own uncompressed sizes so far
      let layerBytes = 0;
      zip.forEach((_path, file) => {
        const data = (file as unknown as { _data?: unknown })._data;
        if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) layerBytes += data.byteLength;
        else if (typeof data === 'string') layerBytes += data.length;
        else layerBytes += Number((data as { uncompressedSize?: number } | undefined)?.uncompressedSize) || 0;
      });
      for (const entry of await buildHistoryEntries(layerBytes)) zip.file(entry.name, typeof entry.data === 'string' ? zipText(entry.data) : entry.data, { compression: entry.compression });
      for (const entry of linked.entries) {
        zip.file(entry.name, typeof entry.data === 'string' ? zipText(entry.data) : entry.data, { compression: entry.compression });
      }
    }

    const uint8 = await zip.generateAsync({
      type: 'uint8array',
      compressionOptions: { level: 6 },
    }, (metadata) => {
      const percent = Math.round(metadata.percent);
      onProgress?.({ stage: 'zip', done: percent, total: 100, percent });
    });
    const blob = new Blob([uint8 as unknown as BlobPart], { type: LUMINA_MIMETYPE });
    return { blob, uint8, filename: projectFilename(canvas), previewDataUrl, meta, ...(history ? { history } : {}), ...snapshotNote };
  }

  /**
   * Unpacks a `.lumina` archive that was already parsed natively in Electron's main process
   * (zero JSZip overhead, zero main-thread SHA-256, zero per-layer worker round-trips).
   */
  public static async unpackParsedLumina(
    parsed: NativeParsedLuminaInput,
    filePath?: string,
  ): Promise<UnpackedLuminaProject> {
    const rawMeta = JSON.parse(parsed.projectJson);
    const meta = migrateLuminaProject(rawMeta);
    const layers = normalizeLuminaLayers(JSON.parse(parsed.hierarchyJson));

    let vectorStrokes: Record<string, VectorStroke[]> = {};
    if (parsed.vectorsJson) {
      try {
        vectorStrokes = JSON.parse(parsed.vectorsJson) || {};
      } catch {
        vectorStrokes = {};
      }
    }

    const layerPngDataUrls: Record<string, string> = {};
    const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);
    for (const layer of layers) {
      if (layer.layerType === 'adjustment') continue;
      const tileBlob = parsed.layerTileBlobs[layer.id];
      if (tileBlob && tileBlob.byteLength > 0) {
        layerTileProviders[layer.id] = async () => decodeProjectTiles(tileBlob);
        continue;
      }
      const pngBlob = parsed.layerPngBlobs[layer.id];
      if (pngBlob && pngBlob.byteLength > 0) {
        layerPngDataUrls[layer.id] = `data:image/png;base64,${bytesToBase64(pngBlob)}`;
      }
    }

    const previewDataUrl = parsed.previewPngBytes && parsed.previewPngBytes.byteLength > 0
      ? `data:image/png;base64,${bytesToBase64(parsed.previewPngBytes)}`
      : null;

    let storyboard: StoryboardDocument | undefined;
    if (parsed.animationJson) {
      try {
        const parsedAnim = JSON.parse(parsed.animationJson);
        const normalized = normalizeStoryboardDocument(parsedAnim?.storyboard);
        if (normalized) storyboard = normalized;
      } catch {
        storyboard = undefined;
      }
    }

    const historyProvider: UnpackedLuminaProject['historyProvider'] = parsed.historyIndexJson
      ? async () => decodeLuminaHistory(
          async () => parsed.historyIndexJson,
          async (name) => parsed.historyChunks[name] ?? null,
        )
      : undefined;

    const linked = parsed.linkedFiles ?? {};
    const snapshots = await readSnapshots(Object.keys(linked), (name) => linked[name]);
    const scene3d = await readLinkedFiles(Object.keys(linked), (name) => linked[name], withSnapshotLayers(layers, snapshots));

    return {
      meta,
      layers,
      layerPngDataUrls,
      ...(scene3d ? { scene3d } : {}),
      ...(snapshots ? { snapshots } : {}),
      ...(Object.keys(layerTileProviders).length ? { layerTileProviders } : {}),
      vectorStrokes,
      previewDataUrl,
      ...(storyboard ? { storyboard } : {}),
      ...(historyProvider ? { historyProvider } : {}),
      filePath,
    };
  }

  /**
   * Unpacks and validates a `.lumina` ZIP archive from disk or drag-and-drop.
   */
  public static async unpackProject(
    input: Blob | ArrayBuffer | Uint8Array,
    filePath?: string,
    signal?: AbortSignal,
  ): Promise<UnpackedLuminaProject> {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input instanceof ArrayBuffer ? input : await input.arrayBuffer());
    const zip = new ZipInPlace(bytes);
    if (!zip.has('project.json')) {
      throw new Error('此檔案不包含 project.json，不是有效的 .lumina 專案檔。');
    }
    const rawMeta = JSON.parse(await zip.readString('project.json'));
    const { isShotProjectJson, unpackShotProject } = await import('./shotProjectFile');
    if (isShotProjectJson(rawMeta)) {
      const whole = await loadSafeZipArchive(bytes);
      return unpackShotProject(whole.zip, whole.budget, rawMeta, (bytes) => LuminaProjectEngine.unpackProject(bytes, undefined, signal), filePath);
    }
    const meta = migrateLuminaProject(rawMeta);

    if (!zip.has('layers/hierarchy.json')) {
      throw new Error('此 .lumina 專案檔缺少 layers/hierarchy.json 圖層結構資料。');
    }
    const layers = normalizeLuminaLayers(JSON.parse(await zip.readString('layers/hierarchy.json')));

    let vectorStrokes: Record<string, VectorStroke[]> = {};
    if (zip.has('vectors.json')) {
      try {
        vectorStrokes = JSON.parse(await zip.readString('vectors.json')) || {};
      } catch (error) {
        if (error instanceof ZipSafetyError) throw error;
        vectorStrokes = {};
      }
    }

    const layerPngDataUrls: Record<string, string> = {};
    const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);
    for (const layer of layers) {
      if (layer.layerType === 'adjustment') continue;
      const tileEntry = `tiles/layer_${layer.id}.ltiles`;
      if (zip.has(tileEntry)) {
        // Read when the layer is restored; unpacking only copies its tiles out of the file
        layerTileProviders[layer.id] = async () => {
          signal?.throwIfAborted();
          return decodeProjectTiles(await zip.read(tileEntry));
        };
        continue;
      }
      const pngEntry = `layers/layer_${layer.id}.png`;
      if (zip.has(pngEntry)) {
        layerPngDataUrls[layer.id] = `data:image/png;base64,${await zip.readBase64(pngEntry)}`;
      }
    }

    let previewDataUrl: string | null = null;
    if (zip.has('preview.png')) {
      try {
        previewDataUrl = `data:image/png;base64,${await zip.readBase64('preview.png')}`;
      } catch (error) {
        if (error instanceof ZipSafetyError) throw error;
        previewDataUrl = null;
      }
    }

    let storyboard: StoryboardDocument | undefined;
    if (zip.has('animation.json')) {
      try {
        const parsedAnim = JSON.parse(await zip.readString('animation.json'));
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

    const readEntry = (name: string) => zip.read(name).then((data) => data.slice());
    const snapshots = await readSnapshots(zip.names, readEntry);
    const scene3d = await readLinkedFiles(zip.names, readEntry, withSnapshotLayers(layers, snapshots));

    // Read last, when the canvas is restored: the layers come first in the archive's size budget
    const historyProvider = zip.has(LUMINA_HISTORY_INDEX)
      ? async () => {
        try {
          return await decodeLuminaHistory(
            () => zip.readString(LUMINA_HISTORY_INDEX),
            async (name) => (zip.has(name) ? (await zip.read(name)).slice() : null),
          );
        } catch (error) {
          console.warn('[lumina] Replay history in this file could not be read; opening without it:', error);
          return null;
        }
      }
      : undefined;

    return {
      meta,
      layers,
      layerPngDataUrls,
      ...(historyProvider ? { historyProvider } : {}),
      ...(Object.keys(layerTileProviders).length ? { layerTileProviders } : {}),
      vectorStrokes,
      previewDataUrl,
      filePath,
      ...(storyboard ? { storyboard } : {}),
      ...(scene3d ? { scene3d } : {}),
      ...(snapshots ? { snapshots } : {}),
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

    // Fast single-pass offline restore: eliminates 70+ sequential createLayer / 220+ writeLayerTiles / 62 setTimeout(0) yields
    if (offline && !shareEditableLayers && !groupId && layers.length > 0) {
      const byId = new Map(layers.map((l) => [l.id, l]));
      const pixelIds = new Set([...Object.keys(layerPngDataUrls), ...Object.keys(layerTileProviders ?? {})]);
      const pixelEntries = [...pixelIds].filter((id) => {
        const layer = byId.get(id);
        return layer && layer.layerType !== 'adjustment';
      });
      const total = Math.max(1, pixelEntries.length + 1);
      const tilesByOldLayerId = new Map<string, TileData[]>();
      const turn = pageTurns();
      let done = 0;
      for (const oldId of pixelEntries) {
        const provider = layerTileProviders && Object.hasOwn(layerTileProviders, oldId)
          ? layerTileProviders[oldId]
          : undefined;
        const tiles = provider
          ? await provider()
          : await pngDataUrlToTiles(layerPngDataUrls[oldId], src.width, src.height);
        if (tiles.length) tilesByOldLayerId.set(oldId, tiles);
        onProgress?.(++done, total);
        await turn();
      }
      const { canvas, idMap } = await OfflineSessionStore.bulkRestoreProject({
        canvas: { ...canvasFields(src), title: src.title, width: src.width, height: src.height, dpi: src.dpi, bgColor: src.bgColor, paperVisible: src.paperVisible },
        layers,
        tilesByOldLayerId,
        vectorsByOldLayerId: vectorStrokes,
      });
      onProgress?.(total, total);
      if (typeof src.paperVisible === 'boolean') savePaperVisibility(canvas.id, src.paperVisible);
      if (unpacked.storyboard) {
        await StoryboardStore.save(canvas.id, unpacked.storyboard).catch(() => undefined);
      }
      if (unpacked.meta.canvasGrid) saveCanvasGrid(canvas.id, unpacked.meta.canvasGrid);
      if (unpacked.meta.canvasRuler) saveCanvasRuler(canvas.id, unpacked.meta.canvasRuler);
      if (unpacked.meta.layerComps?.length) saveLayerComps(canvas.id, remapLayerComps(unpacked.meta.layerComps, idMap));
      if (unpacked.meta.pinRefs?.length) await canvasPinRefStore.importPayload(canvas.id, unpacked.meta.pinRefs);
      if (unpacked.meta.savedSelections?.length) await savedSelections.importPayload(canvas.id, unpacked.meta.savedSelections);
      await restoreScene3D(canvas.id, unpacked, unpacked.meta.canvas.width, unpacked.meta.canvas.height, idMap);
      await restoreSnapshots(canvas.id, unpacked, idMap);
      let historyCameWithFile = false;
      const fileHadHistory = await restoreReplayHistory(canvas.id, unpacked.historyProvider, idMap).catch((error) => {
        console.warn('[lumina] Could not restore the replay history:', error);
        return false;
      });
      historyCameWithFile = fileHadHistory;
      if (filePath && remembersProjectPath(filePath)) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, filePath);
        OfflineSessionStore.setCanvasFileHasHistory(canvas.id, historyCameWithFile);
      }
      return canvas;
    }

    const { canvas, layers: defaults } = await ApiService.createCanvas({
      title: src.title,
      ...canvasFields(src),
      width: src.width,
      height: src.height,
      dpi: src.dpi,
      bgColor: src.bgColor,
      groupId,
    });
    const defaultIds = (defaults ?? []).map((d) => d.id);
    const isOfflineTarget = OfflineSessionStore.isOfflineCanvas(canvas.id);
    if (isOfflineTarget) OfflineSessionStore.beginBulkImport(canvas.id);

    try {
      if (isOfflineTarget && typeof src.paperVisible === 'boolean') {
        savePaperVisibility(canvas.id, src.paperVisible);
        await OfflineSessionStore.updateCanvas(canvas.id, { paperVisible: src.paperVisible });
      }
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
      if (unpacked.meta.canvasGrid) saveCanvasGrid(canvas.id, unpacked.meta.canvasGrid);
      if (unpacked.meta.canvasRuler) saveCanvasRuler(canvas.id, unpacked.meta.canvasRuler);
      if (unpacked.meta.layerComps?.length) saveLayerComps(canvas.id, remapLayerComps(unpacked.meta.layerComps, idMap));
      if (unpacked.meta.pinRefs?.length) await canvasPinRefStore.importPayload(canvas.id, unpacked.meta.pinRefs);
      if (unpacked.meta.savedSelections?.length) await savedSelections.importPayload(canvas.id, unpacked.meta.savedSelections);
      await restoreScene3D(canvas.id, unpacked, unpacked.meta.canvas.width, unpacked.meta.canvas.height, idMap);
      await restoreSnapshots(canvas.id, unpacked, idMap);

      let historyCameWithFile = false;
      // Solo canvas: carry on the file's replay history, or start the replay from what the file holds
      if (OfflineSessionStore.isOfflineCanvas(canvas.id)) {
        const fileHadHistory = await restoreReplayHistory(canvas.id, unpacked.historyProvider, idMap).catch((error) => {
          console.warn('[lumina] Could not restore the replay history:', error);
          return false;
        });
        historyCameWithFile = fileHadHistory;
      }

      if (filePath && remembersProjectPath(filePath) && !shareEditableLayers) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, filePath);
        OfflineSessionStore.setCanvasFileHasHistory(canvas.id, historyCameWithFile);
      }
      return canvas;
    } catch (error) {
      if (serverUrl === ApiService.getServerUrl() && offline === OfflineSessionStore.isOfflineMode()) {
        await ApiService.deleteCanvas(canvas.id).catch((cleanupError) => {
          console.warn('Failed to remove the unfinished Lumina import:', canvas.id, cleanupError);
        });
      }
      throw error;
    } finally {
      if (isOfflineTarget) OfflineSessionStore.endBulkImport(canvas.id);
    }
  }

  /** What packing a canvas with shots needs: how to pack one shot, and what is kept once for the whole canvas */
  public static async shotPackParts(canvas: CanvasModel, signal?: AbortSignal) {
    const { entries, leftOut } = await snapshotEntries(canvas.id);
    return {
      parts: {
        packOne: (c: CanvasModel, ls: LayerModel[], read: () => Promise<LayerCanvasItem[]>) =>
          this.packProject(c, ls, read, undefined, undefined, signal, undefined, { snapshots: false }),
        snapshotFiles: entries.map(({ name, data }) => ({ path: name, data: typeof data === 'string' ? new TextEncoder().encode(data) : data })),
      },
      snapshotsLeftOut: leftOut,
    };
  }

  /**
   * Saves the active canvas to its associated project format or a newly selected destination.
   */
  public static async saveProject(
    canvas: ProjectCanvas,
    layers: LayerModel[],
    getLayerCanvases: () => Promise<LayerCanvasItem[]>,
    options?: SaveProjectOptions,
  ): Promise<{
    saved: boolean;
    filename?: string;
    filePath?: string;
    previewDataUrl?: string;
    format?: ProjectSaveFormat;
    history?: LuminaHistoryReport;
    /** Snapshots that were too big for the file */
    snapshotsLeftOut?: number;
    /** A packed copy: the canvas keeps its own file */
    copy?: boolean;
  }> {
    const desktop = typeof window !== 'undefined' ? ((window as any).atelierDesktop ?? (window as any).atelierMobile) : undefined;
    const previousPath = OfflineSessionStore.getCanvasFilePath(canvas.id);
    // "Keep the replay in the .lumina file": the first save of a file that doesn't hold it yet goes to a new
    // file (save as), so the file it came from stays exactly as it was; later saves go to the new file.
    const wantHistory = getProjectHistoryInFile() && OfflineSessionStore.isOfflineCanvas(canvas.id);
    const historySaveAs = wantHistory && !options?.saveAs && !options?.targetFilePath && Boolean(previousPath)
      && detectProjectSaveFormat(previousPath) === 'lumina' && !OfflineSessionStore.getCanvasFileHasHistory(canvas.id);
    // A save that can't ask for a new file (onlyExisting) keeps writing the old one, without the replay
    const includeHistory = wantHistory && !(historySaveAs && options?.onlyExisting);
    const existingPath = options?.saveAs || (historySaveAs && !options?.onlyExisting) ? null : previousPath;
    let targetPath = options?.targetFilePath || existingPath || undefined;
    if (options?.onlyExisting && (!desktop?.saveLuminaFile || !targetPath)) return { saved: false };
    let format = targetPath ? detectProjectSaveFormat(targetPath)
      : options?.preferredFormat ?? detectProjectSaveFormat(previousPath);
    // 多鏡頭: a canvas with shots is an animation project (.luminaproj); a .lumina it came from stays as it was
    if (format === 'lumina' && shotFoldersOf(layers).length) {
      format = 'luminaproj';
      if (targetPath && detectProjectSaveFormat(targetPath) !== 'luminaproj') targetPath = undefined;
    }
    const { isShotFolderProjectPath } = await import('./shotProjectFile');
    if (options?.packedCopy) {
      if (options.onlyExisting) return { saved: false };
      format = 'luminaproj';
      targetPath = undefined;
    }
    const { onProgress, fastAccess } = options ?? {};
    const nameFor = (f: ProjectSaveFormat) => options?.defaultName
      ? `${options.defaultName.replace(/[\\/:*?"<>|]/g, '_').replace(/\.(luminaproj|lumina|psd|ora)$/i, '')}.${f}`
      : projectFilename(canvas, f);
    const pickName = (f: ProjectSaveFormat) => historySaveAs && f === 'lumina'
      ? nameFor(f).replace(/\.lumina$/i, '-replay.lumina')
      : nameFor(f);
    const reportWrite = () => onProgress?.({ stage: 'write', done: 0, total: 1, percent: 0 });

    // 動畫專案資料夾: on the desktop a multi-shot project is a folder unless it is a packed .luminaproj
    if (format === 'luminaproj' && desktop?.writeShotFolder && !options?.packedCopy && (!targetPath || isShotFolderProjectPath(targetPath))) {
      if (!targetPath) {
        if (options?.onlyExisting) return { saved: false };
        const picked = await desktop.pickShotFolder({ defaultName: nameFor(format) });
        if (picked?.error === 'not-project-folder') {
          const { ShotFolderError } = await import('./shotProjectFile');
          throw new ShotFolderError('not-project-folder');
        }
        if (picked?.canceled || !picked?.filePath) return { saved: false };
        targetPath = picked.filePath as string;
      }
      await options?.prepare?.();
      const { saveShotFolder } = await import('./shotProjectFile');
      const { parts, snapshotsLeftOut } = await this.shotPackParts(canvas, options?.signal);
      const res = await saveShotFolder({
        canvas, layers, getLayerCanvases, onProgress, appVersion: LUMINA_APP_VERSION, createdAt: canvas.createdAt,
        ...parts,
        projectPath: targetPath,
        desktop,
      });
      if (!res.saved) return { saved: false };
      if (res.filePath) OfflineSessionStore.setCanvasFilePath(canvas.id, res.filePath);
      return { saved: true, filename: nameFor(format), filePath: res.filePath, previewDataUrl: res.previewDataUrl, format, snapshotsLeftOut };
    }

    if (desktop?.saveLuminaFile && desktop.pickProjectSavePath && !targetPath && !options?.onlyExisting) {
      const picked = await desktop.pickProjectSavePath({ defaultName: pickName(format), preferredFormat: format, onlyFormat: !!options?.packedCopy });
      if (picked?.canceled || !picked?.filePath) return { saved: false };
      targetPath = picked.filePath;
      format = detectProjectSaveFormat(targetPath);
      if (options?.packedCopy && format !== 'luminaproj') return { saved: false };
    }

    if (options?.confirmFormat && !(await options.confirmFormat(format))) return { saved: false };

    const picker = desktop?.saveLuminaFile || options?.packedCopy ? undefined : getProjectSavePicker();
    let handle: Awaited<ReturnType<typeof pickProjectFile>> | undefined;
    if (picker) {
      try {
        // The browser needs user activation to open a picker, so choose the file
        // before asynchronous canvas extraction and archive compression.
        handle = await pickProjectFile(picker, canvas.id, pickName(format), Boolean(existingPath), format);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return { saved: false };
        throw error;
      }
    }

    await options?.prepare?.();
    const filename = nameFor(format);
    let packed: { blob?: Blob; uint8: Uint8Array; previewDataUrl?: string; history?: LuminaHistoryReport; snapshotsLeftOut?: number };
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
    } else if (format === 'lumina' && desktop?.saveLuminaNative && fastAccess) {
      const assertNotAborted = () => {
        if (options?.signal?.aborted) {
          throw typeof DOMException !== 'undefined'
            ? new DOMException('Project packing aborted.', 'AbortError')
            : Object.assign(new Error('Project packing aborted.'), { name: 'AbortError' });
        }
      };
      assertNotAborted();
      onProgress?.({ stage: 'prepare', done: 0, total: 1, percent: 0 });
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
        (await StoryboardStore.load(canvas.id)) ??
        normalizeStoryboardDocument(
          orderedLayers.find((l) => l.layerType === 'group' && l.meta?.animation?.storyboard)?.meta?.animation?.storyboard,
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
      const checksum = await computeSha256Hex(`${canvas.width}x${canvas.height}:${orderedLayers.length}:${hierarchyJson}`);
      const meta: LuminaProjectMeta = {
        schemaVersion: LUMINA_SCHEMA_VERSION,
        appVersion: LUMINA_APP_VERSION,
        format: 'lumina-drift-project',
        pixelEncoding: canvas.colorDepth === 16 ? 'ltiles-v4' : canvas.canvasMode === 'infinite' ? 'ltiles-v3' : 'ltiles-v2',
        createdAt: canvas.createdAt || now,
        updatedAt: now,
        canvas: {
          ...canvasFields(canvas),
          id: canvas.id,
          title: canvas.title || '未命名畫布',
          width: canvas.width,
          height: canvas.height,
          bgColor: canvas.bgColor || '#FFFFFF',
          paperVisible: projectPaperVisible(canvas),
          dpi: canvas.dpi || 300,
        },
        layerCount: orderedLayers.length,
        checksum,
        ...canvasGridMeta(canvas.id),
        ...layerCompsMeta(canvas.id),
      ...(await pinRefsMeta(canvas.id)),
      ...(await savedSelectionsMeta(canvas.id)),
      };
      const projectJson = JSON.stringify(meta, null, 2);

      onProgress?.({ stage: 'preview', done: 0, total: 1, percent: 0 });
      let previewDataUrl = '';
      let previewPngBytes: Uint8Array | undefined;
      const previewUrl = await fastAccess.renderPreviewDataUrl?.(512);
      const pngMatch = /^data:image\/png;base64,(.+)$/i.exec(previewUrl ?? '');
      if (previewUrl && pngMatch) {
        previewDataUrl = previewUrl;
        previewPngBytes = Uint8Array.from(atob(pngMatch[1]), (ch) => ch.charCodeAt(0));
      }
      onProgress?.({ stage: 'preview', done: 1, total: 1, percent: 100 });
      assertNotAborted();

      const pixelLayers = layers.filter(({ layerType }) => layerType !== 'group' && layerType !== 'adjustment');
      const currentVersions = fastAccess.getLayerVersions?.() ?? {};
      const savedRef = savedLuminaSnapshots.get(canvas.id);
      const currentFingerprint = OfflineSessionStore.getCanvasFileFingerprint(canvas.id);
      const canIncremental = Boolean(
        targetPath &&
        !options?.saveAs &&
        savedRef &&
        savedRef.filePath === targetPath &&
        savedRef.width === canvas.width &&
        savedRef.height === canvas.height &&
        currentFingerprint &&
        savedRef.fingerprint === currentFingerprint &&
        Object.keys(currentVersions).length > 0,
      );

      const vectorStrokes: Record<string, VectorStroke[]> = {};
      const reuseLayerIds: string[] = [];
      const changedLayers: Array<{ layerId: string; tiles: TileData[] }> = [];
      const nextNonEmptyIds = new Set<string>();
      const layersToRead: LayerModel[] = [];

      for (const layer of pixelLayers) {
        if (layer.layerType === 'vector') {
          const strokes = fastAccess.readVectorStrokes?.(layer.id);
          if (strokes?.length) vectorStrokes[layer.id] = strokes;
        }
        if (
          canIncremental &&
          savedRef &&
          currentVersions[layer.id] !== undefined &&
          currentVersions[layer.id] === savedRef.layerVersions[layer.id]
        ) {
          if (savedRef.nonEmptyLayerIds.has(layer.id)) {
            reuseLayerIds.push(layer.id);
            nextNonEmptyIds.add(layer.id);
          }
          continue;
        }
        layersToRead.push(layer);
      }

      const readTotal = Math.max(1, layersToRead.length);
      onProgress?.({ stage: 'layers', done: 0, total: readTotal, percent: 0 });
      for (const [idx, layer] of layersToRead.entries()) {
        assertNotAborted();
        const tiles = await fastAccess.readLayerTiles(layer.id);
        noteSignedTiles(meta, tiles);
        if (tiles.length) {
          changedLayers.push({ layerId: layer.id, tiles });
          nextNonEmptyIds.add(layer.id);
        }
        onProgress?.({ stage: 'layers', done: idx + 1, total: readTotal, percent: Math.round((100 * (idx + 1)) / readTotal) });
      }
      assertNotAborted();

      const vectorsJson = JSON.stringify(vectorStrokes, null, 2);
      let history: LuminaHistoryReport | undefined;
      let extraEntries: LuminaHistoryEntry[] = [];
      const linked = await linkedEntries(canvas.id, layers);
      assertNotAborted();
      if (includeHistory && OfflineSessionStore.isOfflineCanvas(canvas.id)) {
        const ops = await OfflineSessionStore.getHistoryOpsForExport(canvas.id);
        assertNotAborted();
        if (ops.length) {
          const resolution = getProjectHistoryResolution();
          const scale = historyScaleFor(canvas.width, canvas.height, resolution);
          const needsWebpDecode = scale < 1 && ops.some((op) =>
            Array.isArray(op?.payload?.tiles) && op.payload.tiles.some((t: any) =>
              t?.compression === 'webp' && ((t.scale && t.scale > 0 ? t.scale : 1) > scale)));
          const readyForScale = needsWebpDecode ? await historyTilesFromWebp(ops) : ops;
          assertNotAborted();
          const scaled = await scaleHistoryOps(readyForScale, scale, canvas.width, canvas.height);
          assertNotAborted();
          const compact = await historyTilesToWebp(scaled);
          assertNotAborted();
          let layerBytes = vectorsJson.length + (previewPngBytes?.byteLength ?? 0);
          for (const { tiles } of changedLayers) for (const t of tiles) layerBytes += (typeof t.data === 'string' ? t.data.length : t.data?.byteLength ?? 0) + 32;
          const budget = HISTORY_MAX_BYTES - HISTORY_FILE_OVERHEAD_BYTES - layerBytes - linked.bytes - hierarchyJson.length - animationJson.length - projectJson.length;
          const encoded = budget > 0 ? encodeLuminaHistory(compact, budget) : null;
          history = encoded
            ? { written: true, thinned: encoded.thinned, opCount: encoded.opCount, tileBytes: encoded.tileBytes, resolution }
            : { written: false, thinned: false, opCount: 0, tileBytes: 0, resolution };
          extraEntries = encoded?.entries ?? [];
        }
      }

      extraEntries = [...extraEntries, ...linked.entries];

      const toNativeTiles = (items: Array<{ layerId: string; tiles: TileData[] }>) =>
        items.map(({ layerId, tiles }) => ({
          layerId,
          tiles: tiles
            .filter((t) => t && t.width > 0 && t.height > 0 && t.data instanceof Uint8Array && (t.compression === 'raw' || t.compression === 'lz4' || t.compression === 'ltile'))
            .map((t) => ({
              col: t.col,
              row: t.row,
              width: t.width,
              height: t.height,
              ...(t.bitDepth === 16 ? { bitDepth: 16 as const } : {}),
              compression: t.compression as 'raw' | 'lz4' | 'ltile',
              data: t.data as Uint8Array,
            })),
        }));

      onProgress?.({ stage: 'write', done: 0, total: 1, percent: 0 });
      // Retry only a rejected IPC clone, before any bytes could reach disk.
      // Use the existing full archive path and the already chosen destination.
      const writeNative = async (payload: unknown) => {
        try {
          return await desktop.saveLuminaNative(payload);
        } catch (error) {
          if (!isProjectCloneError(error) || !desktop.saveLuminaFile || !targetPath) throw error;
          const archive = await this.packProject(canvas, layers, getLayerCanvases, onProgress, fastAccess,
            options?.signal, undefined, { includeHistory, historyResolution: getProjectHistoryResolution() });
          savedLuminaSnapshots.delete(canvas.id);
          const written = await desktop.saveLuminaFile({ defaultName: filename, existingFilePath: targetPath,
            onlyExisting: options?.onlyExisting, format: 'lumina', data: new Uint8Array(archive.uint8) });
          return { ...written, fingerprint: undefined };
        }
      };
      let res = await writeNative({
        defaultName: filename,
        existingFilePath: targetPath,
        onlyExisting: options?.onlyExisting,
        mimetype: LUMINA_MIMETYPE,
        previewPngBytes,
        hierarchyJson,
        vectorsJson,
        animationJson,
        projectJson: JSON.stringify(meta, null, 2),
        changedLayers: toNativeTiles(changedLayers),
        reuseLayerIds: reuseLayerIds.length ? reuseLayerIds : undefined,
        expectedSourceFingerprint: canIncremental && savedRef ? savedRef.fingerprint : undefined,
        extraEntries: extraEntries.length ? extraEntries : undefined,
      });

      if (res?.needsFullSave) {
        // Source file changed or was legacy v1: read the remaining layers and write a full v2 archive
        const fullLayers = [...changedLayers];
        for (const [idx, layerId] of reuseLayerIds.entries()) {
          assertNotAborted();
          const tiles = await fastAccess.readLayerTiles(layerId);
          noteSignedTiles(meta, tiles);
          if (tiles.length) fullLayers.push({ layerId, tiles });
          onProgress?.({ stage: 'layers', done: idx + 1, total: Math.max(1, reuseLayerIds.length), percent: Math.round((100 * (idx + 1)) / Math.max(1, reuseLayerIds.length)) });
        }
        onProgress?.({ stage: 'write', done: 0, total: 1, percent: 0 });
        res = await writeNative({
          defaultName: filename,
          existingFilePath: targetPath,
          onlyExisting: options?.onlyExisting,
          mimetype: LUMINA_MIMETYPE,
          previewPngBytes,
          hierarchyJson,
          vectorsJson,
          animationJson,
          projectJson: JSON.stringify(meta, null, 2),
          changedLayers: toNativeTiles(fullLayers),
          extraEntries: extraEntries.length ? extraEntries : undefined,
        });
      }

      if (!res?.saved) return { saved: false };
      if (res.filePath) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, res.filePath);
        if (res.fingerprint) {
          OfflineSessionStore.setCanvasFileFingerprint(canvas.id, res.fingerprint);
          savedLuminaSnapshots.set(canvas.id, {
            filePath: res.filePath,
            fingerprint: res.fingerprint,
            width: canvas.width,
            height: canvas.height,
            layerVersions: fastAccess.getLayerVersions?.() ?? currentVersions,
            nonEmptyLayerIds: nextNonEmptyIds,
          });
        }
        OfflineSessionStore.setCanvasFileHasHistory(canvas.id, Boolean(history?.written));
      }
      return { saved: true, filename, filePath: res.filePath, previewDataUrl, format, history, ...(linked.snapshotsLeftOut ? { snapshotsLeftOut: linked.snapshotsLeftOut } : {}) };
    } else if (format === 'luminaproj') {
      const { packShotProject } = await import('./shotProjectFile');
      const { parts, snapshotsLeftOut } = await this.shotPackParts(canvas, options?.signal);
      packed = { snapshotsLeftOut, ...await packShotProject({
        canvas, layers, getLayerCanvases, onProgress, appVersion: LUMINA_APP_VERSION, createdAt: canvas.createdAt,
        ...parts,
      }) };
    } else {
      packed = await this.packProject(canvas, layers, getLayerCanvases, onProgress, fastAccess, options?.signal, undefined, {
        includeHistory,
        historyResolution: getProjectHistoryResolution(),
      });
    }
    const { previewDataUrl, history, snapshotsLeftOut } = packed;
    const recordFileHistory = () => {
      if (format === 'lumina') OfflineSessionStore.setCanvasFileHasHistory(canvas.id, Boolean(history?.written));
    };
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
      if (options?.packedCopy) return { saved: true, filename, filePath: res.filePath, previewDataUrl, format, copy: true };
      if (res.filePath) {
        OfflineSessionStore.setCanvasFilePath(canvas.id, res.filePath);
        OfflineSessionStore.setCanvasFileFingerprint(canvas.id, await projectFileFingerprint(packed.uint8));
        recordFileHistory();
      }
      return { saved: true, filename, filePath: res.filePath, previewDataUrl, format, history, snapshotsLeftOut };
    }

    const mime = { lumina: LUMINA_MIMETYPE, luminaproj: 'application/x-lumina-drift-shot-project', psd: 'image/vnd.adobe.photoshop', ora: ORA_MIMETYPE }[format];
    const blob = packed.blob ?? new Blob([packed.uint8 as BlobPart], { type: mime });
    if (handle && !options?.packedCopy) {
      await writeProjectFile(canvas.id, handle, blob);
      OfflineSessionStore.setCanvasFilePath(canvas.id, handle.name);
      OfflineSessionStore.setCanvasFileFingerprint(canvas.id, await projectFileFingerprint(packed.uint8));
      recordFileHistory();
      return { saved: true, filename: handle.name, filePath: handle.name, previewDataUrl, format, history, snapshotsLeftOut };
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

    return { saved: true, filename, previewDataUrl, format, history, snapshotsLeftOut };
  }
}
