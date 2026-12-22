/**
 * 畫布快照: named points in time of a whole canvas: every layer with its order, folders, settings,
 * vector strokes and paint. They stay on this device (IndexedDB) and travel in the .lumina file; in
 * a shared room nobody else sees them.
 *
 * Paint is kept as `.ltiles` packs, the format layers have in a .lumina file. A pack holds the tiles
 * of one layer that were new when a snapshot was taken; a tile that did not change since an earlier
 * snapshot is only referred to, so more snapshots of a big canvas cost little.
 */
import {
  compressTileBuffer, tileToRgba, type LayerModel, type TileData, type VectorStroke,
} from '@atelier/shared';
import { decodeLayerTilesBinary, encodeLayerTilesBinaryV2Async } from './luminaTilePack';

export const MAX_CANVAS_SNAPSHOTS = 16;

export interface SnapshotTile {
  col: number;
  row: number;
  /** What the tile holds (see tileHash) */
  hash: string;
  pack: string;
}

export interface SnapshotLayer {
  model: LayerModel;
  /** Only the tiles with paint; every other tile was empty */
  tiles: SnapshotTile[];
  strokes?: VectorStroke[];
  /** The scene of a 3D layer */
  scene?: unknown;
}

export interface CanvasSnapshotEntry {
  id: string;
  canvasId: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  /** The canvas as it looked, for the list and the comparison */
  previewDataUrl: string;
  layers: SnapshotLayer[];
}

export interface SnapshotInput extends Omit<CanvasSnapshotEntry, 'id' | 'createdAt' | 'layers'> {
  layers: Array<Omit<SnapshotLayer, 'tiles'> & { tiles: TileData[] }>;
}

/** full: the canvas has the most snapshots it can have; storage: this device could not save them */
export class CanvasSnapshotError extends Error {
  constructor(public readonly code: 'full' | 'storage', cause?: unknown) {
    super(`snapshot-${code}`, { cause });
  }
}

const tileKey = (t: Pick<TileData, 'col' | 'row'>) => `${t.col},${t.row}`;

/** Names a tile's stored bytes. The same paint stored another way gets another name: compare the pixels then */
export function tileHash(tile: TileData): string {
  const data = typeof tile.data === 'string' ? new TextEncoder().encode(tile.data) : tile.data;
  const words = data.byteLength >> 2;
  const aligned = data.byteOffset % 4 === 0 ? data : data.slice();
  const view = new Uint32Array(aligned.buffer, aligned.byteOffset, words);
  let a = 0x9e3779b1 ^ data.byteLength, b = 0x85ebca6b ^ (tile.width << 16 | tile.height);
  const mix = (w: number) => {
    a = Math.imul(a ^ w, 0x9e3779b1);
    a ^= a >>> 15;
    b = Math.imul(b ^ w, 0xc2b2ae35);
    b = (b << 13) | (b >>> 19);
  };
  for (let i = 0; i < words; i++) mix(view[i]);
  for (let i = words * 4; i < data.byteLength; i++) mix(data[i]);
  return `${tile.compression}-${data.byteLength.toString(36)}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

export function samePixels(a: TileData, b: TileData): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.height !== b.height) return false;
  const one = tileToRgba(a), two = tileToRgba(b);
  for (let i = 0; i < one.length; i++) if (one[i] !== two[i]) return false;
  return true;
}

export function sameTile(a: TileData, b: TileData): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.height !== b.height || a.compression !== b.compression) return false;
  if (typeof a.data === 'string' || typeof b.data === 'string') return a.data === b.data;
  if (a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

/** What to write to bring a layer from `now` back to `kept`: changed tiles, and blanks over paint added since */
export function tilesToRestore(kept: readonly TileData[], now: readonly TileData[]): TileData[] {
  const current = new Map(now.map((t) => [tileKey(t), t]));
  const out: TileData[] = [];
  for (const tile of kept) {
    const live = current.get(tileKey(tile));
    current.delete(tileKey(tile));
    if (!live || !sameTile(tile, live)) out.push(tile);
  }
  for (const { col, row, width, height } of current.values()) {
    const { compression, data } = compressTileBuffer(new Uint8Array(width * height * 4), 'lz4');
    out.push({ col, row, width, height, compression, data, byteLength: data.byteLength });
  }
  return out;
}

// ---------------------------------------------------------------- storage

export interface SnapshotStorage {
  load(canvasId: string): Promise<CanvasSnapshotEntry[]>;
  pack(canvasId: string, id: string): Promise<Uint8Array | null>;
  /** All of it is written, or none */
  write(canvasId: string, change: {
    put?: readonly CanvasSnapshotEntry[]; remove?: readonly string[];
    putPacks?: ReadonlyMap<string, Uint8Array>; removePacks?: readonly string[];
  }): Promise<void>;
}

export function memorySnapshotStorage(): SnapshotStorage {
  const entries = new Map<string, CanvasSnapshotEntry>();
  const packs = new Map<string, Uint8Array>();
  return {
    load: async (canvasId) => [...entries.values()].filter((e) => e.canvasId === canvasId),
    pack: async (canvasId, id) => packs.get(`${canvasId}/${id}`) ?? null,
    write: async (canvasId, { put = [], remove = [], putPacks, removePacks = [] }) => {
      for (const entry of put) entries.set(entry.id, entry);
      for (const id of remove) entries.delete(id);
      for (const [id, bytes] of putPacks ?? []) packs.set(`${canvasId}/${id}`, bytes);
      for (const id of removePacks) packs.delete(`${canvasId}/${id}`);
    },
  };
}

const DB_NAME = 'LuminaDrift_CanvasSnapshots';

function indexedDbSnapshotStorage(): SnapshotStorage {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('snapshots', { keyPath: 'id' }).createIndex('canvasId', 'canvasId');
      req.result.createObjectStore('packs');
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); opening = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((error) => {
    opening = null;
    throw error;
  }));
  const read = async <T,>(store: string, ask: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const req = ask(db.transaction(store).objectStore(store));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  };
  return {
    load: (canvasId) => read('snapshots', (s) => s.index('canvasId').getAll(canvasId)),
    pack: async (canvasId, id) => (await read<Uint8Array | undefined>('packs', (s) => s.get(`${canvasId}/${id}`))) ?? null,
    write: async (canvasId, { put = [], remove = [], putPacks, removePacks = [] }) => {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['snapshots', 'packs'], 'readwrite');
        const snapshots = tx.objectStore('snapshots'), packs = tx.objectStore('packs');
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
        for (const [id, bytes] of putPacks ?? []) packs.put(bytes, `${canvasId}/${id}`);
        for (const entry of put) snapshots.put(entry);
        for (const id of remove) snapshots.delete(id);
        for (const id of removePacks) packs.delete(`${canvasId}/${id}`);
      });
    },
  };
}

// ---------------------------------------------------------------- store

const FILES_KEY = 'lumina_snapshot_3d_files_v1';

/** 3D files (models, paint) the scenes in snapshots use, kept where dropping such a file can ask at once */
function readSnapshotFiles(): Record<string, string[]> {
  try { return JSON.parse(localStorage.getItem(FILES_KEY) ?? '{}') ?? {}; } catch { return {}; }
}

export const snapshotFilesMention = (hash: string): boolean => Object.values(readSnapshotFiles()).some((list) => list.includes(hash));

/** Names of the 3D files the scenes in these snapshots use */
export const snapshotSceneFiles = (entries: readonly CanvasSnapshotEntry[]): string[] => [...new Set(entries.flatMap((e) => e.layers.flatMap(({ scene }) =>
  ((scene as { objects?: Array<{ modelHash?: string; paintTextureId?: string }> } | undefined)?.objects ?? [])
    .flatMap((o) => [o.modelHash, o.paintTextureId].filter((h): h is string => typeof h === 'string')))))];

function rememberSnapshotFiles(canvasId: string, entries: readonly CanvasSnapshotEntry[]) {
  const files = snapshotSceneFiles(entries), all = readSnapshotFiles();
  if (!files.length && !all[canvasId]) return;
  if (files.length) all[canvasId] = files;
  else delete all[canvasId];
  try { localStorage.setItem(FILES_KEY, JSON.stringify(all)); } catch { /* only 3D paint that was painted over is at stake */ }
}

const newId = (kind: string) => `${kind}_${crypto.randomUUID()}`;
/** An archive may only hold so many files */
const MAX_PACK_FILES = 4000;
const packsOf = (entries: readonly CanvasSnapshotEntry[]) =>
  new Set(entries.flatMap((e) => e.layers.flatMap((l) => l.tiles.map((t) => t.pack))));
const newestFirst = (a: CanvasSnapshotEntry, b: CanvasSnapshotEntry) => b.createdAt - a.createdAt;
const EMPTY: readonly CanvasSnapshotEntry[] = [];

/** A layer's model after ids changed: its own, its folder's and the repeated animation cel's */
export function remapLayerIds(model: LayerModel, idMap: ReadonlyMap<string, string>): LayerModel {
  const ref = model.meta?.cel?.ref;
  const id = idMap.get(model.id) ?? model.id;
  const parentId = model.parentId ? idMap.get(model.parentId) ?? model.parentId : model.parentId;
  const nextRef = ref ? idMap.get(ref) ?? ref : ref;
  if (id === model.id && parentId === model.parentId && nextRef === ref) return model;
  return { ...model, id, parentId, ...(nextRef !== ref ? { meta: { ...model.meta, cel: { ...model.meta!.cel!, ref: nextRef } } } : {}) };
}

function remapStrokes(strokes: VectorStroke[] | undefined, layerId: string): VectorStroke[] | undefined {
  return strokes?.map((s) => (s.layerId === layerId ? s : { ...s, layerId }));
}

function remapEntry(entry: CanvasSnapshotEntry, idMap: ReadonlyMap<string, string>): CanvasSnapshotEntry {
  let changed = false;
  const layers = entry.layers.map((layer) => {
    const model = remapLayerIds(layer.model, idMap);
    if (model === layer.model) return layer;
    changed = true;
    return { ...layer, model, ...(layer.strokes ? { strokes: remapStrokes(layer.strokes, model.id) } : {}) };
  });
  return changed ? { ...entry, layers } : entry;
}

export class CanvasSnapshotStore {
  private byCanvas = new Map<string, readonly CanvasSnapshotEntry[]>();
  private listeners = new Set<() => void>();
  private rev = 0;
  /** Writes of every canvas, one after the other */
  private queue: Promise<unknown> = Promise.resolve();
  private remapped = new Set<string>();
  private remapTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly storage: SnapshotStorage,
    private readonly encode: (tiles: TileData[]) => Promise<Uint8Array> = encodeLayerTilesBinaryV2Async,
  ) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getRevision = (): number => this.rev;

  private set(canvasId: string, entries: readonly CanvasSnapshotEntry[]) {
    this.byCanvas.set(canvasId, [...entries].sort(newestFirst));
    rememberSnapshotFiles(canvasId, entries);
    this.rev += 1;
    this.listeners.forEach((fn) => fn());
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** What is known of a canvas; empty until load() is done */
  list(canvasId: string): readonly CanvasSnapshotEntry[] {
    return this.byCanvas.get(canvasId) ?? EMPTY;
  }

  load(canvasId: string): Promise<readonly CanvasSnapshotEntry[]> {
    return this.inTurn(() => this.loaded(canvasId));
  }

  private async loaded(canvasId: string): Promise<readonly CanvasSnapshotEntry[]> {
    if (!this.byCanvas.has(canvasId)) {
      const entries = await this.storage.load(canvasId).catch((error) => { throw new CanvasSnapshotError('storage', error); });
      this.set(canvasId, entries);
    }
    return this.list(canvasId);
  }

  private async write(...args: Parameters<SnapshotStorage['write']>) {
    await this.storage.write(...args).catch((error) => { throw new CanvasSnapshotError('storage', error); });
  }

  /** Saves a snapshot. Nothing changes when that fails */
  capture(input: SnapshotInput): Promise<CanvasSnapshotEntry> {
    return this.inTurn(async () => {
      const older = await this.loaded(input.canvasId);
      if (older.length >= MAX_CANVAS_SNAPSHOTS) throw new CanvasSnapshotError('full');
      const known = new Map<string, Map<string, SnapshotTile>>();
      for (const entry of older) for (const layer of entry.layers) {
        const tiles = known.get(layer.model.id) ?? new Map<string, SnapshotTile>();
        for (const t of layer.tiles) tiles.set(`${tileKey(t)}/${t.hash}`, t);
        known.set(layer.model.id, tiles);
      }
      const packs = new Map<string, Uint8Array>();
      const layers: SnapshotLayer[] = [];
      for (const { tiles, ...layer } of input.layers) {
        const pack = newId('pack');
        const fresh: TileData[] = [];
        const refs = tiles.map((t): SnapshotTile => {
          const hash = tileHash(t);
          const same = known.get(layer.model.id)?.get(`${tileKey(t)}/${hash}`);
          if (same) return same;
          fresh.push(t);
          return { col: t.col, row: t.row, hash, pack };
        });
        if (fresh.length) packs.set(pack, await this.encode(fresh));
        layers.push({ ...layer, tiles: refs });
      }
      // Two in the same millisecond still have an order
      const createdAt = Math.max(Date.now(), (older[0]?.createdAt ?? 0) + 1);
      const entry: CanvasSnapshotEntry = { ...input, id: newId('snap'), createdAt, layers };
      await this.write(input.canvasId, { put: [entry], putPacks: packs });
      this.set(input.canvasId, [entry, ...this.list(input.canvasId)]);
      return entry;
    });
  }

  /** The paint of one snapshot layer, only the tiles asked for when `wanted` is given */
  async readTiles(canvasId: string, layer: SnapshotLayer, wanted?: (tile: SnapshotTile) => boolean): Promise<TileData[]> {
    const refs = wanted ? layer.tiles.filter(wanted) : layer.tiles;
    const out: TileData[] = [];
    for (const pack of new Set(refs.map((t) => t.pack))) {
      const bytes = await this.storage.pack(canvasId, pack);
      if (!bytes) throw new CanvasSnapshotError('storage');
      const here = new Set(refs.filter((t) => t.pack === pack).map(tileKey));
      // A tile the pack does not have was fully transparent
      for (const tile of decodeLayerTilesBinary(bytes)) if (here.has(tileKey(tile))) out.push(tile);
    }
    return out;
  }

  rename(canvasId: string, snapshotId: string, name: string): Promise<boolean> {
    return this.inTurn(async () => {
      const trimmed = name.trim().slice(0, 60);
      const entry = (await this.loaded(canvasId)).find((e) => e.id === snapshotId);
      if (!trimmed || !entry) return false;
      const next = { ...entry, name: trimmed };
      await this.write(canvasId, { put: [next] });
      this.set(canvasId, this.list(canvasId).map((e) => (e.id === snapshotId ? next : e)));
      return true;
    });
  }

  remove(canvasId: string, snapshotId: string): Promise<boolean> {
    return this.inTurn(async () => {
      const all = await this.loaded(canvasId);
      const left = all.filter((e) => e.id !== snapshotId);
      if (left.length === all.length) return false;
      const used = packsOf(left);
      await this.write(canvasId, { remove: [snapshotId], removePacks: [...packsOf(all)].filter((p) => !used.has(p)) });
      this.set(canvasId, left);
      return true;
    });
  }

  deleteCanvas(canvasId: string): Promise<void> {
    return this.inTurn(async () => {
      const all = await this.loaded(canvasId);
      if (all.length) await this.write(canvasId, { remove: all.map((e) => e.id), removePacks: [...packsOf(all)] });
      this.byCanvas.delete(canvasId);
      rememberSnapshotFiles(canvasId, []);
    });
  }

  /** A layer came back under a new id (undo of a deletion): the snapshots know it as that one from now on */
  remapLayer(canvasId: string, oldId: string, newId: string): void {
    const idMap = new Map([[oldId, newId]]);
    const all = this.byCanvas.get(canvasId);
    if (!all?.length) return;
    const next = all.map((e) => remapEntry(e, idMap));
    if (next.every((e, i) => e === all[i])) return;
    this.set(canvasId, next);
    // A folder brings many layers back at once: saved together
    this.remapped.add(canvasId);
    clearTimeout(this.remapTimer);
    this.remapTimer = setTimeout(() => void this.flush(), 400);
  }

  /** Saves what remapLayer changed */
  flush(): Promise<void> {
    clearTimeout(this.remapTimer);
    return this.inTurn(async () => {
      const canvasIds = [...this.remapped];
      this.remapped.clear();
      for (const id of canvasIds) {
        await this.write(id, { put: this.list(id) }).catch((error) => console.warn('[Snapshots] New layer ids were not saved:', error));
      }
    });
  }

  /**
   * What a project file keeps: the newest snapshots that fit into `maxBytes`. The file has its own
   * layer ids, which are those of the canvas it was saved from.
   */
  exportFiles(canvasId: string, maxBytes = Infinity): Promise<{ files: Map<string, Uint8Array | string>; entries: CanvasSnapshotEntry[]; leftOut: number }> {
    return this.inTurn(async () => {
      const files = new Map<string, Uint8Array | string>();
      const entries: CanvasSnapshotEntry[] = [];
      const all = await this.loaded(canvasId);
      let bytes = 0;
      for (const entry of all) {
        const more = new Map<string, Uint8Array>();
        let size = entry.previewDataUrl.length;
        for (const pack of packsOf([entry])) {
          if (files.has(snapshotPackFile(pack))) continue;
          const data = await this.storage.pack(canvasId, pack);
          if (!data) { size = Infinity; break; }
          more.set(snapshotPackFile(pack), data);
          size += data.byteLength;
        }
        if (bytes + size > maxBytes || files.size + more.size > MAX_PACK_FILES) break;
        bytes += size;
        for (const [name, data] of more) files.set(name, data);
        entries.push(entry);
      }
      if (entries.length) files.set(SNAPSHOT_INDEX_FILE, encodeSnapshotIndex(entries));
      return { files, entries, leftOut: all.length - entries.length };
    });
  }

  /** Puts a project file's snapshots on the canvas it was opened as */
  importFiles(
    canvasId: string, entries: readonly CanvasSnapshotEntry[], packs: ReadonlyMap<string, Uint8Array>, idMap: ReadonlyMap<string, string>,
  ): Promise<void> {
    return this.inTurn(async () => {
      if (!entries.length) return;
      await this.loaded(canvasId);
      const put = entries.map((e) => ({ ...remapEntry(e, idMap), id: newId('snap'), canvasId }));
      const used = packsOf(put);
      const putPacks = new Map([...packs].filter(([id]) => used.has(id)));
      await this.write(canvasId, { put, putPacks });
      this.set(canvasId, [...put, ...this.list(canvasId)]);
    });
  }

  /** A copy of the canvas gets copies of its snapshots */
  async copyCanvas(fromId: string, toId: string, idMap: ReadonlyMap<string, string>): Promise<void> {
    const entries = await this.load(fromId);
    const packs = new Map<string, Uint8Array>();
    for (const id of packsOf(entries)) {
      const bytes = await this.storage.pack(fromId, id);
      if (bytes) packs.set(id, bytes);
    }
    await this.importFiles(toId, entries, packs, idMap);
  }
}

// ---------------------------------------------------------------- in a .lumina file

export const SNAPSHOT_INDEX_FILE = 'snapshots/index.json';
const PACK_FILE = /^snapshots\/(pack_[\w-]{1,80})\.ltiles$/;
export const snapshotPackFile = (pack: string) => `snapshots/${pack}.ltiles`;
export const parseSnapshotPackFile = (name: string): string | null => PACK_FILE.exec(name)?.[1] ?? null;

/** Snapshots that share most tiles would repeat long lists: each different list is written once */
function encodeSnapshotIndex(entries: readonly CanvasSnapshotEntry[]): string {
  const packs: string[] = [];
  const lists: string[] = [];
  const at = (list: string[], value: string) => {
    const i = list.indexOf(value);
    return i >= 0 ? i : list.push(value) - 1;
  };
  const snapshots = entries.map(({ canvasId: _canvas, layers, ...entry }) => ({
    ...entry,
    layers: layers.map(({ tiles, ...layer }) => ({
      ...layer,
      tiles: at(lists, tiles.map((t) => [t.col, t.row, t.hash, at(packs, t.pack)].join(',')).join(';')),
    })),
  }));
  return JSON.stringify({ version: 1, packs, tiles: lists, snapshots });
}

/** The snapshots a file holds; anything that cannot be read is left out */
export function decodeSnapshotIndex(text: string, hasPack: (id: string) => boolean): CanvasSnapshotEntry[] {
  const raw = JSON.parse(text) as { version?: unknown; packs?: unknown; tiles?: unknown; snapshots?: unknown };
  if (raw?.version !== 1 || !Array.isArray(raw.packs) || !Array.isArray(raw.tiles) || !Array.isArray(raw.snapshots)) return [];
  const packs = raw.packs as unknown[];
  const lists = raw.tiles.map((list): SnapshotTile[] | null => {
    if (typeof list !== 'string') return null;
    const tiles = !list ? [] : list.split(';').map((part) => {
      const [col, row, hash, pack] = part.split(',');
      return { col: Number(col), row: Number(row), hash, pack: String(packs[Number(pack)] ?? '') };
    });
    const ok = tiles.every((t) => Number.isInteger(t.col) && Number.isInteger(t.row) && t.col >= 0 && t.row >= 0 && t.hash && hasPack(t.pack));
    return ok ? tiles : null;
  });
  const out: CanvasSnapshotEntry[] = [];
  for (const s of raw.snapshots.slice(0, MAX_CANVAS_SNAPSHOTS) as Array<Record<string, any>>) {
    if (!s || typeof s.name !== 'string' || !Array.isArray(s.layers) || !(s.width > 0) || !(s.height > 0)) continue;
    const layers = s.layers.map((l: Record<string, any>): SnapshotLayer | null => {
      const tiles = lists[l?.tiles];
      if (!tiles || typeof l.model?.id !== 'string' || typeof l.model.layerType !== 'string') return null;
      return {
        model: l.model as LayerModel, tiles,
        ...(Array.isArray(l.strokes) ? { strokes: l.strokes } : {}),
        ...(l.scene && typeof l.scene === 'object' ? { scene: l.scene } : {}),
      };
    });
    if (layers.some((l) => !l)) continue;
    out.push({
      id: String(s.id), canvasId: '', name: s.name.slice(0, 60), createdAt: Number(s.createdAt) || Date.now(),
      width: s.width, height: s.height,
      previewDataUrl: /^data:image\/(png|webp|jpeg);base64,/.test(s.previewDataUrl) ? s.previewDataUrl : '',
      layers: layers as SnapshotLayer[],
    });
  }
  return out;
}

const canSave = typeof indexedDB !== 'undefined';
export const canvasSnapshotStore = new CanvasSnapshotStore(
  canSave ? indexedDbSnapshotStorage() : memorySnapshotStorage(),
  async (tiles) => (await import('./projectIoWorkerClient')).projectIoWorkerClient.encodeLuminaTiles(tiles),
);
if (typeof window !== 'undefined') window.addEventListener?.('pagehide', () => void canvasSnapshotStore.flush());
