/**
 * 專案選區: named selections of a canvas. They stay on this device (IndexedDB) and travel in the
 * .lumina file; in a shared room nobody else sees them.
 */
import type { SelectionSnapshot } from '@atelier/shared';
import { clearSelectionSlots, loadSelectionSlots } from '../utils/selectionSlots';

export interface SavedSelection {
  id: string;
  name: string;
  savedAt: string;
  snapshot: SelectionSnapshot;
}

export const MAX_SAVED_SELECTIONS = 64;
/** The most one selection may take, compressed */
export const MAX_SAVED_SELECTION_BYTES = 6 * 1024 * 1024;
const NAME_LENGTH = 40;

const newId = () => `sel_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const cleanName = (name: unknown) => (typeof name === 'string' ? name.trim().slice(0, NAME_LENGTH) : '') || 'Selection';

/** What a project file holds: the same, its coverage as base64 */
export type SavedSelectionFile = Omit<SavedSelection, 'id' | 'snapshot'> & Omit<SelectionSnapshot, 'data'> & { data: string };

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const packSavedSelections = (items: readonly SavedSelection[]): SavedSelectionFile[] =>
  items.map(({ name, savedAt, snapshot }) => ({ name, savedAt, ...snapshot, bounds: { ...snapshot.bounds }, data: toBase64(snapshot.data) }));

/** Reads them from a file; whatever is damaged is left out. They get new ids: a file can be opened twice */
export function unpackSavedSelections(raw: unknown): SavedSelection[] {
  if (!Array.isArray(raw)) return [];
  const size = (n: unknown) => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 65_536;
  return raw.slice(0, MAX_SAVED_SELECTIONS).flatMap((v: Partial<SavedSelectionFile>) => {
    const b = v?.bounds;
    if (!size(v?.width) || !size(v.height) || !b || !Number.isInteger(v.activePixelCount) || v.activePixelCount! <= 0 ||
      ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isInteger) || b.minX < 0 || b.minY < 0 || b.maxX < b.minX || b.maxY < b.minY ||
      b.maxX >= v.width! || b.maxY >= v.height! || (v.compression !== 'lz4' && v.compression !== 'raw') ||
      typeof v.data !== 'string' || v.data.length > MAX_SAVED_SELECTION_BYTES * 1.4) return [];
    try {
      const data = Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0));
      if (v.compression === 'raw' && data.length !== (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1)) return [];
      return [{
        id: newId(), name: cleanName(v.name), savedAt: typeof v.savedAt === 'string' ? v.savedAt : '',
        snapshot: {
          width: v.width!, height: v.height!, activePixelCount: v.activePixelCount!, compression: v.compression, data,
          bounds: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY },
        },
      }];
    } catch {
      return [];
    }
  });
}

export interface SavedSelectionStorage {
  /** null: nothing was ever saved for this canvas */
  get: (canvasId: string) => Promise<SavedSelection[] | null>;
  put: (canvasId: string, items: readonly SavedSelection[]) => Promise<void>;
  remove: (canvasId: string) => Promise<void>;
}

const DB_NAME = 'LuminaDrift_SavedSelections';
const STORE = 'canvases';
let opening: Promise<IDBDatabase> | null = null;

const openDb = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'canvasId' });
  request.onsuccess = () => {
    // Lets a newer version of the app in another window upgrade
    request.result.onversionchange = () => { request.result.close(); opening = null; };
    resolve(request.result);
  };
  request.onerror = () => reject(request.error);
}).catch((error) => { opening = null; throw error; }));

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

const deviceStorage: SavedSelectionStorage = {
  get: async (canvasId) => (await transact<{ items: SavedSelection[] } | undefined>('readonly', (s) => s.get(canvasId)))?.items ?? null,
  put: async (canvasId, items) => { await transact('readwrite', (s) => s.put({ canvasId, items })); },
  remove: async (canvasId) => { await transact('readwrite', (s) => s.delete(canvasId)); },
};

export type SavedSelectionProblem = 'empty' | 'too_large' | 'full' | 'storage';
export interface SavedSelectionChange { before: SavedSelection[]; after: SavedSelection[] }

const NONE: SavedSelection[] = [];

export class SavedSelectionStore {
  private lists = new Map<string, SavedSelection[]>();
  private loading = new Map<string, Promise<SavedSelection[]>>();
  private listeners = new Set<() => void>();
  /** One change at a time: each works on the list the last one left */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: SavedSelectionStorage = deviceStorage,
    /** Selections older versions kept for the canvas, and what drops them once they are here */
    private readonly old = { load: (id: string): SavedSelection[] => loadSelectionSlots(id), clear: (id: string) => clearSelectionSlots(id) },
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** The canvas's list as far as it is loaded (see load) */
  list = (canvasId: string | null | undefined): SavedSelection[] => (canvasId && this.lists.get(canvasId)) || NONE;

  load(canvasId: string): Promise<SavedSelection[]> {
    const known = this.lists.get(canvasId);
    if (known) return Promise.resolve(known);
    let run = this.loading.get(canvasId);
    if (!run) {
      run = this.read(canvasId).finally(() => this.loading.delete(canvasId));
      this.loading.set(canvasId, run);
    }
    return run;
  }

  private async read(canvasId: string): Promise<SavedSelection[]> {
    let stored: SavedSelection[] = [];
    let readable = true;
    try {
      stored = await this.storage.get(canvasId) ?? [];
    } catch (error) {
      readable = false;
      console.warn('[Selections] Could not read the saved selections:', error);
    }
    const old = this.old.load(canvasId);
    const list = [...stored, ...old].slice(0, MAX_SAVED_SELECTIONS);
    // The old copy goes only once the new one is written
    if (old.length && readable) {
      await this.storage.put(canvasId, list).then(() => this.old.clear(canvasId))
        .catch((error) => console.warn('[Selections] Older saved selections stay where they are:', error));
    }
    this.set(canvasId, list);
    return list;
  }

  private set(canvasId: string, items: SavedSelection[]) {
    this.lists.set(canvasId, items);
    for (const listener of [...this.listeners]) listener();
  }

  /** Changes the list; null when nothing changed. Throws when it could not be saved, and then keeps the old list */
  private change(canvasId: string, edit: (items: SavedSelection[]) => SavedSelection[]): Promise<SavedSelectionChange | null> {
    const run = this.queue.then(async () => {
      const before = await this.load(canvasId);
      const after = edit(before);
      if (after === before) return null;
      await this.storage.put(canvasId, after);
      this.set(canvasId, after);
      return { before, after };
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Puts a selection at the top of the list */
  async add(canvasId: string, name: string, snapshot: SelectionSnapshot | null): Promise<SavedSelectionChange | SavedSelectionProblem> {
    if (!snapshot || snapshot.activePixelCount <= 0) return 'empty';
    if (snapshot.data.byteLength > MAX_SAVED_SELECTION_BYTES) return 'too_large';
    try {
      const item: SavedSelection = { id: newId(), name: cleanName(name), savedAt: new Date().toISOString(), snapshot };
      return await this.change(canvasId, (items) => (items.length >= MAX_SAVED_SELECTIONS ? items : [item, ...items])) ?? 'full';
    } catch (error) {
      console.warn('[Selections] Not saved:', error);
      return 'storage';
    }
  }

  rename(canvasId: string, id: string, name: string) {
    const next = cleanName(name);
    return this.change(canvasId, (items) => (items.some((s) => s.id === id && s.name !== next)
      ? items.map((s) => (s.id === id ? { ...s, name: next } : s)) : items));
  }

  /** Moves one up (-1) or down (1) */
  move(canvasId: string, id: string, by: -1 | 1) {
    return this.change(canvasId, (items) => {
      const from = items.findIndex((s) => s.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= items.length) return items;
      const next = [...items];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  remove(canvasId: string, id: string) {
    return this.change(canvasId, (items) => (items.some((s) => s.id === id) ? items.filter((s) => s.id !== id) : items));
  }

  /** The whole list at once (undo, redo) */
  replace(canvasId: string, items: SavedSelection[]) {
    return this.change(canvasId, () => items);
  }

  async exportPayload(canvasId: string): Promise<SavedSelectionFile[]> {
    return packSavedSelections(await this.load(canvasId));
  }

  /** Puts a project file's selections on the canvas it was opened as */
  async importPayload(canvasId: string, raw: unknown): Promise<void> {
    const items = unpackSavedSelections(raw);
    if (!items.length) return;
    await this.replace(canvasId, items).catch((error) => {
      console.warn('[Selections] Kept until the app closes only:', error);
      this.set(canvasId, items);
    });
  }

  async copyCanvas(fromId: string, toId: string): Promise<void> {
    const items = await this.load(fromId);
    if (items.length) await this.replace(toId, items.map((s) => ({ ...s, id: newId() })));
  }

  async deleteCanvas(canvasId: string): Promise<void> {
    this.lists.delete(canvasId);
    this.old.clear(canvasId);
    await this.storage.remove(canvasId);
  }
}

export const savedSelections = new SavedSelectionStore();
