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

export interface ShotProjectGroup {
  /** Shot folder id, or null for the shared layers */
  id: string | null;
  dir: string;
  files: Array<{ path: string; data: Uint8Array }>;
  /** SHA-256 of the content (time stamps left out), so an unchanged shot isn't rewritten */
  digest: string;
}

export class ShotFolderError extends Error {
  constructor(public readonly code: 'locked' | 'not-project-folder', public readonly detail?: string) {
    super(code === 'locked' ? `This project folder is in use on ${detail || 'another computer'}.` : 'This folder is not an animation project folder.');
  }
}

export function isShotFolderProjectPath(filePath: string | null | undefined): boolean {
  return Boolean(filePath && /(^|[\\/])project\.json$/i.test(filePath));
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function sha256(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** A shot folder's digest: every file by path, with the inner project.json's time stamps left out */
export async function digestShotGroup(files: ReadonlyArray<{ path: string; data: Uint8Array }>): Promise<string> {
  const parts: string[] = [];
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    let data: Uint8Array | string = f.data;
    if (f.path === 'project.json') {
      try {
        const json = JSON.parse(new TextDecoder().decode(f.data));
        delete json.createdAt;
        delete json.updatedAt;
        data = JSON.stringify(json);
      } catch {
        // keep the bytes
      }
    }
    parts.push(`${f.path}\0${await sha256(data)}`);
  }
  return sha256(parts.join('\n'));
}

export async function packShotProjectGroups(opts: {
  canvas: CanvasModel;
  layers: LayerModel[];
  getLayerCanvases: () => Promise<LayerCanvasItem[]>;
  packOne: PackOne;
  appVersion: string;
  createdAt?: number;
  onProgress?: OnProjectProgress;
}): Promise<{ groups: ShotProjectGroup[]; previewDataUrl: string; json: ShotProjectJson }> {
  const { canvas, layers } = opts;
  const shots = shotFoldersOf(layers);
  const items = await opts.getLayerCanvases();
  const groups: ShotProjectGroup[] = [];
  const entries: ShotProjectEntry[] = [];
  let previewDataUrl = '';
  const plan: Array<{ id: string | null; dir: string }> = [
    ...shots.map((s, i) => ({ id: s.id, dir: `shots/${SAFE_ID.test(s.id) ? s.id : `shot${i + 1}`}/` })),
  ];
  const sharedLayers = shotSubLayers(layers, null);
  if (sharedLayers.length) plan.push({ id: null, dir: 'shared/' });

  for (let g = 0; g < plan.length; g += 1) {
    const { id, dir } = plan[g];
    const sub = id === null ? sharedLayers : shotSubLayers(layers, id);
    const byId = new Map(sub.map((l) => [l.id, l]));
    const subItems = items.filter((item) => byId.has(item.layer.id)).map((item) => ({ ...item, layer: byId.get(item.layer.id)! }));
    const packed = await opts.packOne(canvas, sub, async () => subItems);
    if (!previewDataUrl && id !== null) previewDataUrl = packed.previewDataUrl;
    const inner = await JSZip.loadAsync(await packed.blob.arrayBuffer());
    const files: ShotProjectGroup['files'] = [];
    for (const [path, file] of Object.entries(inner.files)) {
      if (!file.dir) files.push({ path, data: await file.async('uint8array') });
    }
    groups.push({ id, dir, files, digest: await digestShotGroup(files) });
    if (id !== null) {
      const folder = shots.find((s) => s.id === id)!;
      entries.push({
        id, name: folder.name, dir, layerCount: sub.length, shot: folder.meta?.shot ?? {},
        folder,
      });
    }
    opts.onProgress?.({ stage: 'zip', done: g + 1, total: plan.length, percent: Math.round(((g + 1) / plan.length) * 100) });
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
  return { groups, previewDataUrl, json };
}

export function previewPngBytes(previewDataUrl: string): Uint8Array | undefined {
  if (!previewDataUrl.startsWith('data:image/png')) return undefined;
  const bin = atob(previewDataUrl.slice(previewDataUrl.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export async function packShotProject(opts: Parameters<typeof packShotProjectGroups>[0]): Promise<{
  blob: Blob; uint8: Uint8Array; previewDataUrl: string; json: ShotProjectJson;
}> {
  const { groups, previewDataUrl, json } = await packShotProjectGroups(opts);
  const outer = new JSZip();
  for (const g of groups) for (const f of g.files) outer.file(`${g.dir}${f.path}`, f.data, { compression: 'STORE' });
  outer.file('project.json', JSON.stringify(json, null, 2));
  const preview = previewPngBytes(previewDataUrl);
  if (preview) outer.file('preview.png', preview, { compression: 'STORE' });
  const uint8 = await outer.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
  return { blob: new Blob([uint8 as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), uint8, previewDataUrl, json };
}

/** Desktop folder save: only the shot folders whose digest changed are sent to be written */
export async function saveShotFolder(opts: Parameters<typeof packShotProjectGroups>[0] & {
  projectPath: string;
  desktop: {
    shotFolderDigests: (p: string) => Promise<{ digests: Record<string, string> }>;
    writeShotFolder: (payload: unknown) => Promise<{ saved: boolean; filePath?: string; error?: string; lockHost?: string }>;
  };
}): Promise<{ saved: boolean; filePath?: string; previewDataUrl: string; written: number; total: number }> {
  const { groups, previewDataUrl, json } = await packShotProjectGroups(opts);
  const { digests } = await opts.desktop.shotFolderDigests(opts.projectPath).catch(() => ({ digests: {} as Record<string, string> }));
  const changed = groups.filter((g) => digests[g.dir] !== g.digest);
  opts.onProgress?.({ stage: 'write', done: 0, total: 1, percent: 0 });
  const res = await opts.desktop.writeShotFolder({
    projectPath: opts.projectPath,
    projectJson: JSON.stringify(json, null, 2),
    previewPng: previewPngBytes(previewDataUrl),
    groups: changed.map((g) => ({ dir: g.dir, digest: g.digest, files: g.files })),
    keepDirs: groups.map((g) => g.dir),
    digests,
  });
  if (!res?.saved) {
    if (res?.error === 'locked' || res?.error === 'not-project-folder') throw new ShotFolderError(res.error, res.lockHost);
    return { saved: false, previewDataUrl, written: 0, total: groups.length };
  }
  return { saved: true, filePath: res.filePath, previewDataUrl, written: changed.length, total: groups.length };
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
