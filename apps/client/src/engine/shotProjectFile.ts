import JSZip from 'jszip';
import {
  layersInShot, shotFoldersOf, shotOfLayer,
  type CanvasModel, type LayerModel, type ShotMeta, type VectorStroke,
} from '@atelier/shared';
import type { LayerCanvasItem } from './layerComposite';
import type { ZipReadBudget } from './zipSafeGuard';
import type { LuminaProjectMeta, OnProjectProgress, UnpackedLuminaProject } from './LuminaProjectEngine';

/**
 * 多鏡頭專案 `.luminaproj` (Lumina 動畫專案): a ZIP whose project.json lists the shots, and
 * `shots/<id>/` holds each shot in the same layout as a `.lumina` file (its folder's content at the
 * top level). Layers outside every shot go to `shared/` the same way. The same layout is used as a
 * plain folder by the desktop app.
 */
export const SHOT_PROJECT_FORMAT = 'lumina-drift-shot-project';
export const SHOT_PROJECT_SCHEMA = 1;

export interface ShotProjectEntry {
  id: string;
  name: string;
  /** The shot folder itself (blend, opacity, eye, meta…) */
  folder: LayerModel;
  dir: string;
  layerCount: number;
  shot: ShotMeta;
}

export interface ShotProjectJson {
  format: typeof SHOT_PROJECT_FORMAT;
  schemaVersion: number;
  appVersion: string;
  createdAt: number;
  updatedAt: number;
  canvas: LuminaProjectMeta['canvas'];
  shots: ShotProjectEntry[];
  /** `shared/` holds layers outside every shot */
  shared: boolean;
}

export function isShotProjectJson(raw: unknown): raw is ShotProjectJson {
  return Boolean(raw && typeof raw === 'object' && (raw as { format?: unknown }).format === SHOT_PROJECT_FORMAT);
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** One shot's (or the shared) layers as a stand-alone layer list: its folder's children move to the top */
export function shotSubLayers(layers: readonly LayerModel[], shotId: string | null): LayerModel[] {
  if (shotId === null) return layers.filter((l) => shotOfLayer(layers, l.id) === null && !(l.parentId === null && shotFoldersOf([l]).length));
  return layersInShot(layers, shotId)
    .filter((l) => l.id !== shotId && shotOfLayer(layers, l.id) === shotId)
    .map((l) => (l.parentId === shotId ? { ...l, parentId: null } : l));
}

type PackOne = (
  canvas: CanvasModel, layers: LayerModel[], read: () => Promise<LayerCanvasItem[]>,
) => Promise<{ blob: Blob; previewDataUrl: string; meta: LuminaProjectMeta }>;

export async function packShotProject(opts: {
  canvas: CanvasModel;
  layers: LayerModel[];
  getLayerCanvases: () => Promise<LayerCanvasItem[]>;
  packOne: PackOne;
  appVersion: string;
  createdAt?: number;
  onProgress?: OnProjectProgress;
}): Promise<{ blob: Blob; uint8: Uint8Array; previewDataUrl: string; json: ShotProjectJson }> {
  const { canvas, layers } = opts;
  const shots = shotFoldersOf(layers);
  const items = await opts.getLayerCanvases();
  const outer = new JSZip();
  const entries: ShotProjectEntry[] = [];
  let previewDataUrl = '';
  const groups: Array<{ id: string | null; dir: string }> = [
    ...shots.map((s, i) => ({ id: s.id, dir: `shots/${SAFE_ID.test(s.id) ? s.id : `shot${i + 1}`}/` })),
  ];
  const sharedLayers = shotSubLayers(layers, null);
  if (sharedLayers.length) groups.push({ id: null, dir: 'shared/' });

  for (let g = 0; g < groups.length; g += 1) {
    const { id, dir } = groups[g];
    const sub = id === null ? sharedLayers : shotSubLayers(layers, id);
    const byId = new Map(sub.map((l) => [l.id, l]));
    const subItems = items.filter((item) => byId.has(item.layer.id)).map((item) => ({ ...item, layer: byId.get(item.layer.id)! }));
    const packed = await opts.packOne(canvas, sub, async () => subItems);
    if (!previewDataUrl && id !== null) previewDataUrl = packed.previewDataUrl;
    const inner = await JSZip.loadAsync(await packed.blob.arrayBuffer());
    for (const [path, file] of Object.entries(inner.files)) {
      if (file.dir) continue;
      outer.file(`${dir}${path}`, await file.async('uint8array'), { compression: 'STORE' });
    }
    if (id !== null) {
      const folder = shots.find((s) => s.id === id)!;
      entries.push({
        id, name: folder.name, dir, layerCount: sub.length, shot: folder.meta?.shot ?? {},
        folder,
      });
    }
    opts.onProgress?.({ stage: 'zip', done: g + 1, total: groups.length, percent: Math.round(((g + 1) / groups.length) * 100) });
  }
  const now = Date.now();
  const json: ShotProjectJson = {
    format: SHOT_PROJECT_FORMAT,
    schemaVersion: SHOT_PROJECT_SCHEMA,
    appVersion: opts.appVersion,
    createdAt: opts.createdAt ?? now,
    updatedAt: now,
    canvas: { id: canvas.id, title: canvas.title, width: canvas.width, height: canvas.height, bgColor: canvas.bgColor || '#FFFFFF', dpi: canvas.dpi || 300 },
    shots: entries,
    shared: sharedLayers.length > 0,
  };
  outer.file('project.json', JSON.stringify(json, null, 2));
  if (previewDataUrl.startsWith('data:image/')) {
    const comma = previewDataUrl.indexOf(',');
    outer.file('preview.png', previewDataUrl.slice(comma + 1), { base64: true, compression: 'STORE' });
  }
  const uint8 = await outer.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
  return { blob: new Blob([uint8 as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), uint8, previewDataUrl, json };
}

type UnpackOne = (bytes: Uint8Array) => Promise<UnpackedLuminaProject>;

/** Rebuilds one canvas from a `.luminaproj`: every shot comes back as a top-level shot folder */
export async function unpackShotProject(
  zip: JSZip, budget: ZipReadBudget, json: ShotProjectJson, unpackOne: UnpackOne, filePath?: string,
): Promise<UnpackedLuminaProject> {
  if (json.schemaVersion > SHOT_PROJECT_SCHEMA) throw new Error('This project needs a newer version of Lumina Drift.');
  const read = async (dir: string): Promise<UnpackedLuminaProject | null> => {
    const inner = new JSZip();
    let any = false;
    for (const [path, file] of Object.entries(zip.files)) {
      if (file.dir || !path.startsWith(dir)) continue;
      inner.file(path.slice(dir.length), await budget.readUint8Array(file), { compression: 'STORE' });
      any = true;
    }
    if (!any) return null;
    return unpackOne(await inner.generateAsync({ type: 'uint8array', compression: 'STORE' }));
  };

  const layers: LayerModel[] = [];
  const layerPngDataUrls: Record<string, string> = {};
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = {};
  const vectorStrokes: Record<string, VectorStroke[]> = {};
  let storyboard: UnpackedLuminaProject['storyboard'];
  let firstMeta: LuminaProjectMeta | null = null;
  let order = 0;
  const take = (part: UnpackedLuminaProject, parentId: string | null) => {
    firstMeta ??= part.meta;
    storyboard ??= part.storyboard;
    const sorted = [...part.layers].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const l of sorted) {
      order += 10;
      layers.push({ ...l, sortOrder: order, parentId: l.parentId ?? parentId });
    }
    Object.assign(layerPngDataUrls, part.layerPngDataUrls);
    if (part.layerTileProviders) Object.assign(layerTileProviders, part.layerTileProviders);
    Object.assign(vectorStrokes, part.vectorStrokes);
  };

  // Bottom of the layer list first: the shared layers, then the shots from the last to the first
  if (json.shared) {
    const shared = await read('shared/');
    if (shared) take(shared, null);
  }
  for (const entry of [...json.shots].reverse()) {
    if (typeof entry?.id !== 'string' || typeof entry.dir !== 'string' || !/^shots\/[A-Za-z0-9_-]+\/$/.test(entry.dir)) continue;
    const part = await read(entry.dir);
    if (part) take(part, entry.id);
    order += 10;
    const meta = { ...(entry.folder?.meta ?? {}), shot: entry.shot ?? {} };
    const now = Date.now();
    const defaults: Partial<LayerModel> = {
      canvasId: json.canvas.id, ownerId: null, isLocked: false, alphaLocked: false, clipToBelow: false,
      aclMode: 'owner_only', isPublic: false, blendMode: 'normal', opacity: 1, isVisible: true, createdAt: now, updatedAt: now,
    };
    layers.push({
      ...defaults,
      ...(entry.folder ?? {}),
      id: entry.id, parentId: null, name: entry.folder?.name || entry.name, layerType: 'group', sortOrder: order, meta,
    } as LayerModel);
  }

  const previewEntry = zip.file('preview.png');
  const previewDataUrl = previewEntry ? `data:image/png;base64,${await previewEntry.async('base64')}` : null;
  const base = firstMeta as LuminaProjectMeta | null;
  return {
    meta: {
      ...(base ?? { schemaVersion: 1, format: 'lumina-drift-project', checksum: '', pixelEncoding: 'ltiles-v1' }),
      appVersion: json.appVersion,
      createdAt: json.createdAt,
      updatedAt: json.updatedAt,
      canvas: json.canvas,
      layerCount: layers.length,
    } as LuminaProjectMeta,
    layers,
    layerPngDataUrls,
    layerTileProviders,
    vectorStrokes,
    previewDataUrl,
    filePath,
    storyboard,
  };
}
