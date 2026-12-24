import JSZip from 'jszip';
import { zipText } from './zipSafeGuard';
import {
  layersInShot, shotFoldersOf, shotOfLayer,
  type CanvasModel, type LayerModel, type ShotMeta, type VectorStroke,
} from '@atelier/shared';
import { layerCompsMeta } from './layerCompsStore';
import type { LayerCanvasItem } from './layerComposite';
import type { ZipReadBudget } from './zipSafeGuard';
import type { LuminaProjectMeta, OnProjectProgress, UnpackedLuminaProject } from './LuminaProjectEngine';

/**
 * 多鏡頭專案 `.luminaproj` (Lumina 動畫專案): a ZIP whose project.json lists the shots, and
 * `shots/<id>/` holds each shot in the same layout as a `.lumina` file (its folder's content at the
 * top level). Layers outside every shot go to `shared/` the same way, and the canvas's snapshots with
 * the files only they need to `snapshots/`. The same layout is used as a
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
  constructor(public readonly code: 'locked' | 'not-project-folder', public readonly detail?: string, public readonly sameComputer = false) {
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

/** Each shot keeps the folder it was opened from; a new or clashing one gets its id (or its position) */
export function shotFolderKeys(shots: ReadonlyArray<{ id: string; meta?: { shot?: { folderKey?: string } | null } | null }>): string[] {
  const used = new Set<string>();
  const keys = shots.map((s) => {
    const key = s.meta?.shot?.folderKey;
    if (key && SAFE_ID.test(key) && !used.has(key)) { used.add(key); return key; }
    return null;
  });
  return keys.map((key, i) => {
    if (key) return key;
    let next = SAFE_ID.test(shots[i].id) ? shots[i].id : `shot${i + 1}`;
    for (let n = 2; used.has(next); n += 1) next = `${shots[i].id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 70) || 'shot'}_${n}`;
    used.add(next);
    return next;
  });
}

const VOLATILE_LAYER_KEYS = ['createdAt', 'updatedAt', 'sortOrder', 'canvasId', 'ownerId', 'ownerDisplayName'];

/**
 * A shot folder's digest. Opening a project gives every layer a new id, new time stamps and new sort
 * numbers, so those are swapped for stable stand-ins (layer position, canvas, shot) before hashing:
 * a shot that was opened and saved unchanged keeps its digest and its folder is not rewritten.
 */
export async function digestShotGroup(files: ReadonlyArray<{ path: string; data: Uint8Array }>, groupId?: string | null): Promise<string> {
  const decoder = new TextDecoder();
  const ids = new Map<string, string>();
  const hierarchy = files.find((f) => f.path === 'layers/hierarchy.json');
  let hierarchyLayers: Array<Record<string, unknown>> | null = null;
  if (hierarchy) {
    try {
      const parsed = JSON.parse(decoder.decode(hierarchy.data));
      if (Array.isArray(parsed)) hierarchyLayers = parsed;
    } catch {
      // hash the bytes as they are
    }
  }
  if (hierarchyLayers) {
    const ordered = hierarchyLayers
      .map((l, i) => ({ l, i }))
      .sort((a, b) => (Number(a.l.sortOrder) || 0) - (Number(b.l.sortOrder) || 0) || a.i - b.i);
    ordered.forEach(({ l }, i) => { if (typeof l.id === 'string' && l.id) ids.set(l.id, `@L${i}`); });
    const canvasId = hierarchyLayers.find((l) => typeof l.canvasId === 'string')?.canvasId;
    if (typeof canvasId === 'string' && canvasId) ids.set(canvasId, '@C');
    hierarchyLayers = ordered.map(({ l }) => {
      const copy = { ...l };
      for (const k of VOLATILE_LAYER_KEYS) delete copy[k];
      return copy;
    });
  }
  if (groupId) ids.set(groupId, '@S');
  const swapList = [...ids.entries()].sort((a, b) => b[0].length - a[0].length);
  const swap = (text: string) => swapList.reduce((t, [id, stand]) => t.split(id).join(stand), text);

  const parts: string[] = [];
  const entries = files.map((f) => ({ f, path: swap(f.path) }));
  for (const { f, path } of entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    let data: Uint8Array | string = f.data;
    if (f.path === 'layers/hierarchy.json' && hierarchyLayers) {
      data = swap(JSON.stringify(hierarchyLayers));
    } else if (f.path === 'project.json') {
      try {
        const json = JSON.parse(decoder.decode(f.data));
        delete json.createdAt;
        delete json.updatedAt;
        delete json.checksum;
        if (json.canvas && typeof json.canvas === 'object') delete json.canvas.id;
        data = swap(JSON.stringify(json));
      } catch {
        // keep the bytes
      }
    } else if (f.path.endsWith('.json') && ids.size) {
      data = swap(decoder.decode(f.data));
    }
    parts.push(`${path}\0${await sha256(data)}`);
  }
  return sha256(parts.join('\n'));
}

/** Last packed files of each shot, by folder and shot id (autosave keeps one per canvas) */
export type ShotPackCache = Map<string, { signature: string; files: ShotProjectGroup['files']; digest: string; previewDataUrl: string }>;

export async function packShotProjectGroups(opts: {
  canvas: CanvasModel;
  layers: LayerModel[];
  getLayerCanvases: () => Promise<LayerCanvasItem[]>;
  packOne: PackOne;
  /** The canvas's snapshots, kept once for all shots */
  snapshotFiles?: ShotProjectGroup['files'];
  appVersion: string;
  createdAt?: number;
  onProgress?: OnProjectProgress;
  /**
   * Autosave: a shot whose signature (its layers, their pixel versions…) is the same as last time
   * reuses last time's files instead of being packed again. Null signature = always pack.
   */
  reuse?: { cache: ShotPackCache; signatureOf: (sub: LayerModel[], id: string | null) => string | null };
}): Promise<{ groups: ShotProjectGroup[]; previewDataUrl: string; json: ShotProjectJson }> {
  const { canvas, layers } = opts;
  const shots = shotFoldersOf(layers);
  const items = await opts.getLayerCanvases();
  const groups: ShotProjectGroup[] = [];
  const entries: ShotProjectEntry[] = [];
  let previewDataUrl = '';
  const plan: Array<{ id: string | null; dir: string }> = [
    ...shotFolderKeys(shots).map((key, i) => ({ id: shots[i].id, dir: `shots/${key}/` })),
  ];
  const sharedLayers = shotSubLayers(layers, null);
  if (sharedLayers.length) plan.push({ id: null, dir: 'shared/' });

  for (let g = 0; g < plan.length; g += 1) {
    const { id, dir } = plan[g];
    const sub = id === null ? sharedLayers : shotSubLayers(layers, id);
    const sig = opts.reuse ? opts.reuse.signatureOf(sub, id) : null;
    const cacheKey = `${dir}|${id ?? ''}`;
    const hit = sig !== null ? opts.reuse!.cache.get(cacheKey) : undefined;
    if (hit && hit.signature === sig) {
      if (!previewDataUrl && id !== null) previewDataUrl = hit.previewDataUrl;
      groups.push({ id, dir, files: hit.files, digest: hit.digest });
    } else {
      const byId = new Map(sub.map((l) => [l.id, l]));
      const subItems = items.filter((item) => byId.has(item.layer.id)).map((item) => ({ ...item, layer: byId.get(item.layer.id)! }));
      const packed = await opts.packOne(canvas, sub, async () => subItems);
      if (!previewDataUrl && id !== null) previewDataUrl = packed.previewDataUrl;
      const inner = await JSZip.loadAsync(await packed.blob.arrayBuffer());
      const files: ShotProjectGroup['files'] = [];
      for (const [path, file] of Object.entries(inner.files)) {
        if (!file.dir) files.push({ path, data: await file.async('uint8array') });
      }
      const digest = await digestShotGroup(files, id);
      groups.push({ id, dir, files, digest });
      if (sig !== null) opts.reuse!.cache.set(cacheKey, { signature: sig, files, digest, previewDataUrl: packed.previewDataUrl });
    }
    if (id !== null) {
      const folder = shots.find((s) => s.id === id)!;
      entries.push({
        id, name: folder.name, dir, layerCount: sub.length, shot: folder.meta?.shot ?? {},
        folder,
      });
    }
    opts.onProgress?.({ stage: 'zip', done: g + 1, total: plan.length, percent: Math.round(((g + 1) / plan.length) * 100) });
  }
  if (opts.snapshotFiles?.length) {
    const files = opts.snapshotFiles;
    groups.push({ id: null, dir: SNAPSHOT_DIR, files, digest: await digestShotGroup(files) });
  }
  // Snapshots and layer comps name layers by id, so a shot can't be left with the ids of an earlier session
  if (opts.snapshotFiles?.length || layerCompsMeta(canvas.id).layerComps?.length) {
    for (const group of groups) {
      if (group.dir === SNAPSHOT_DIR) continue;
      const ids = (group.id === null ? sharedLayers : shotSubLayers(layers, group.id)).map((l) => l.id).sort().join(' ');
      group.digest += `:${await sha256(ids)}`;
    }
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

const SNAPSHOT_DIR = 'snapshots/';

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
  outer.file('project.json', zipText(JSON.stringify(json, null, 2)));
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
    writeShotFolder: (payload: unknown) => Promise<{ saved: boolean; filePath?: string; error?: string; lockHost?: string; lockSameComputer?: boolean }>;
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
    if (res?.error === 'locked' || res?.error === 'not-project-folder') throw new ShotFolderError(res.error, res.lockHost, Boolean(res.lockSameComputer));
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
  let scene3d: UnpackedLuminaProject['scene3d'];
  let firstMeta: LuminaProjectMeta | null = null;
  let order = 0;
  const take = (part: UnpackedLuminaProject, parentId: string | null) => {
    firstMeta ??= part.meta;
    storyboard ??= part.storyboard;
    if (part.scene3d) {
      const { scene, layerScenes, models } = part.scene3d;
      scene3d = {
        ...(scene3d?.scene ?? scene ? { scene: scene3d?.scene ?? scene } : {}),
        layerScenes: { ...scene3d?.layerScenes, ...layerScenes },
        models: [...new Map([...(scene3d?.models ?? []), ...models].map((m) => [m.hash, m])).values()],
      };
    }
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
    const meta = { ...(entry.folder?.meta ?? {}), shot: { ...(entry.shot ?? {}), folderKey: entry.dir.slice(6, -1) } };
    const now = Date.now();
    const defaults: Partial<LayerModel> = {
      canvasId: json.canvas.id, ownerId: null, isLocked: false, alphaLocked: false, clipToBelow: false,
      aclMode: 'owner_only', isPublic: true, blendMode: 'normal', opacity: 1, isVisible: true, createdAt: now, updatedAt: now,
    };
    layers.push({
      ...defaults,
      ...(entry.folder ?? {}),
      id: entry.id, parentId: null, name: entry.folder?.name || entry.name, layerType: 'group', sortOrder: order, meta,
    } as LayerModel);
  }

  const { readLinkedFiles, readSnapshots } = await import('./LuminaProjectEngine');
  const extraNames = Object.keys(zip.files).filter((name) => name.startsWith(SNAPSHOT_DIR) && !zip.files[name].dir).map((name) => name.slice(SNAPSHOT_DIR.length));
  const readExtra = (name: string) => budget.readUint8Array(zip.file(SNAPSHOT_DIR + name)!);
  const snapshots = await readSnapshots(extraNames, readExtra);
  const forSnapshots = snapshots && await readLinkedFiles(extraNames, readExtra, snapshots.entries.flatMap((s) => s.layers.map((l) => l.model)));
  if (forSnapshots) scene3d = { ...scene3d, models: [...(scene3d?.models ?? []), ...forSnapshots.models] };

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
    ...(scene3d ? { scene3d } : {}),
    ...(snapshots ? { snapshots } : {}),
  };
}
