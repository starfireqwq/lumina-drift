/**
 * Where the 3D reference scene lives: the scene of the open canvas (kept per canvas in localStorage,
 * like the canvas grid, and written into .lumina on save) and the imported model files (kept once
 * per file content in IndexedDB, shared by every canvas, and packed into .lumina up to a size cap).
 */
import { cloneScene, createDefaultScene, mergeSharedScene3D, normalizeScene3D, sceneModelHashes, type ModelFormat, type Scene3D } from './scene3d';

const SCENE_KEY = 'atelier_3d_scenes_v1';
const SCENE_LIMIT = 40;
/** Biggest single model accepted on import */
export const MODEL_MAX_BYTES = 48 * 1024 * 1024;
/** Models written into one .lumina file at most (larger sets stay on this device only) */
export const MODEL_PACK_MAX_BYTES = 96 * 1024 * 1024;

type Listener = () => void;
const listeners = new Set<Listener>();
let canvasId: string | null = null;
let canvasSize = { width: 2048, height: 2048 };
let scene: Scene3D | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let revision = 0;
const UNDO_LIMIT = 60;
const undoStack: string[] = [];
const redoStack: string[] = [];
/** The open canvas's scene was changed this session (an untouched default scene is never saved) */
let edited = false;
let modelEpoch = 0;
let selectedObjectId: string | null = null;
let surfacePaintActive = false;
let magneticSnapEnabled = true;
let snapPivotEnabled = true;
let snapGridEnabled = false;

const emit = () => {
  revision += 1;
  listeners.forEach((fn) => fn());
};

function readAll(): Record<string, { scene: unknown; t: number }> {
  try {
    const raw = JSON.parse(localStorage.getItem(SCENE_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function persistNow() {
  saveTimer = null;
  if (!canvasId || !scene) return;
  try {
    const all = readAll();
    all[canvasId] = { scene, t: Date.now() };
    const ids = Object.keys(all);
    if (ids.length > SCENE_LIMIT) {
      ids.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0));
      for (const id of ids.slice(0, ids.length - SCENE_LIMIT)) delete all[id];
    }
    localStorage.setItem(SCENE_KEY, JSON.stringify(all));
  } catch {
    // Storage blocked or full: the scene still lives for this session and in the next save
  }
}

export const scene3dStore = {
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  getRevision: () => revision,
  getCanvasId: () => canvasId,
  getCanvasSize: () => canvasSize,
  /** The open canvas's scene (a default one with a mannequin until anything is saved) */
  get(): Scene3D {
    if (!scene) scene = createDefaultScene(canvasSize.width, canvasSize.height);
    return scene;
  },
  /** True once this canvas has a scene of its own (stored, or edited this session) */
  hasStored(id: string) {
    return Boolean(readAll()[id]);
  },
  open(id: string, width: number, height: number) {
    if (canvasId === id && scene) {
      canvasSize = { width, height };
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      persistNow();
    }
    canvasId = id;
    canvasSize = { width, height };
    edited = false;
    undoStack.length = 0;
    redoStack.length = 0;
    const row = readAll()[id];
    scene = row ? normalizeScene3D(row.scene, width, height) : createDefaultScene(width, height);
    emit();
  },
  /**
   * Changes the scene. `checkpoint` (default) saves the scene before the change for 復原; a drag
   * saves one checkpoint when it starts and then updates without.
   */
  update(updater: (draft: Scene3D) => Scene3D | void, opts: { checkpoint?: boolean } = {}) {
    if (opts.checkpoint !== false) scene3dStore.checkpoint();
    const draft = cloneScene(scene3dStore.get());
    const next = updater(draft) ?? draft;
    scene = normalizeScene3D(next, canvasSize.width, canvasSize.height);
    edited = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 400);
    emit();
  },
  checkpoint() {
    undoStack.push(JSON.stringify(scene3dStore.get()));
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
  },
  canUndo: () => undoStack.length > 0,
  canRedo: () => redoStack.length > 0,
  undo() {
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push(JSON.stringify(scene3dStore.get()));
    scene3dStore.update(() => JSON.parse(prev), { checkpoint: false });
  },
  redo() {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(JSON.stringify(scene3dStore.get()));
    scene3dStore.update(() => JSON.parse(next), { checkpoint: false });
  },
  /**
   * A shared room changed the scene: its objects, camera and light replace this painter's (their own
   * overlay settings and ruler link stay). Not an undo step, and the undo history is dropped, so an
   * undo never takes back what someone else did.
   */
  applyShared(id: string, raw: unknown) {
    if (canvasId === id && scene) {
      scene = mergeSharedScene3D(scene, raw, canvasSize.width, canvasSize.height);
      edited = true;
      undoStack.length = 0;
      redoStack.length = 0;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(persistNow, 400);
      emit();
      return;
    }
    // Not open yet (the room answered before the canvas finished loading): store it for open()
    try {
      const all = readAll();
      const local = all[id] ? normalizeScene3D(all[id].scene) : createDefaultScene(2048, 2048);
      all[id] = { scene: mergeSharedScene3D(local, raw), t: Date.now() };
      localStorage.setItem(SCENE_KEY, JSON.stringify(all));
    } catch { /* see persistNow */ }
  },
  /** Grows each time a model file is stored, so stand-in boxes are swapped for the model */
  getModelEpoch: () => modelEpoch,
  getSelectedObjectId(): string | null {
    const cur = scene3dStore.get();
    if (selectedObjectId && cur.objects.some((o) => o.id === selectedObjectId)) return selectedObjectId;
    return cur.objects[0]?.id ?? null;
  },
  setSelectedObjectId(id: string | null) {
    if (selectedObjectId === id) return;
    selectedObjectId = id;
    emit();
  },
  getSurfacePaintActive: () => surfacePaintActive,
  setSurfacePaintActive(active: boolean) {
    if (surfacePaintActive === active) return;
    surfacePaintActive = active;
    emit();
  },
  getMagneticSnap: () => magneticSnapEnabled,
  setMagneticSnap(enabled: boolean) {
    if (magneticSnapEnabled === enabled) return;
    magneticSnapEnabled = enabled;
    emit();
  },
  getSnapPivot: () => snapPivotEnabled,
  setSnapPivot(enabled: boolean) {
    if (snapPivotEnabled === enabled) return;
    snapPivotEnabled = enabled;
    emit();
  },
  getSnapGrid: () => snapGridEnabled,
  setSnapGrid(enabled: boolean) {
    if (snapGridEnabled === enabled) return;
    snapGridEnabled = enabled;
    emit();
  },
  /** A .lumina file brought its own scene: it replaces this canvas's scene */
  restore(id: string, raw: unknown, width: number, height: number) {
    const restored = normalizeScene3D(raw, width, height);
    if (canvasId === id || canvasId === null) {
      canvasId = id;
      canvasSize = { width, height };
      scene = restored;
      persistNow();
      emit();
      return;
    }
    try {
      const all = readAll();
      all[id] = { scene: restored, t: Date.now() };
      localStorage.setItem(SCENE_KEY, JSON.stringify(all));
    } catch { /* see persistNow */ }
  },
  /** The stored scene of a canvas for saving, or null when it never had one */
  forCanvas(id: string): Scene3D | null {
    if (canvasId === id && scene && (edited || readAll()[id])) return scene;
    const row = readAll()[id];
    return row ? normalizeScene3D(row.scene) : null;
  },
};

// ---------------------------------------------------------------- model files (IndexedDB)

export interface StoredModel { hash: string; format: ModelFormat; name: string; bytes: Uint8Array }

const DB_NAME = 'atelier-3d-models';
const STORE = 'models';
let dbPromise: Promise<IDBDatabase> | null = null;
const memoryModels = new Map<string, StoredModel>();

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'hash' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function putModel(bytes: Uint8Array, format: ModelFormat, name: string): Promise<StoredModel> {
  const hash = await hashBytes(bytes);
  const row: StoredModel = { hash, format, name: name.slice(0, 120), bytes };
  memoryModels.set(hash, row);
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Kept in memory for this session only
  }
  modelEpoch += 1;
  emit();
  return row;
}

/** Whether this device has the model file (the scene may come from someone else's room) */
export async function hasModel(hash: string): Promise<boolean> {
  return Boolean(await getModel(hash));
}

export async function getModel(hash: string): Promise<StoredModel | null> {
  const cached = memoryModels.get(hash);
  if (cached) return cached;
  try {
    const db = await openDb();
    const row = await new Promise<StoredModel | undefined>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(hash);
      req.onsuccess = () => resolve(req.result as StoredModel | undefined);
      req.onerror = () => reject(req.error);
    });
    if (row) memoryModels.set(hash, row);
    return row ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- .lumina bridge

export const LUMINA_SCENE3D_FILE = 'scene3d/scene.json';
export const LUMINA_MODEL_DIR = 'scene3d/models/';

/** What a save writes: the scene and as many of its models as fit under the cap. */
export async function collectScene3DForPack(id: string): Promise<{ scene: Scene3D; models: StoredModel[]; skipped: string[] } | null> {
  const s = scene3dStore.forCanvas(id);
  if (!s) return null;
  const models: StoredModel[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const hash of sceneModelHashes(s)) {
    const m = await getModel(hash);
    if (!m) continue;
    if (total + m.bytes.byteLength > MODEL_PACK_MAX_BYTES) {
      skipped.push(m.name);
      continue;
    }
    total += m.bytes.byteLength;
    models.push(m);
  }
  return { scene: s, models, skipped };
}

export const modelEntryName = (m: Pick<StoredModel, 'hash' | 'format'>) => `${LUMINA_MODEL_DIR}${m.hash}.${m.format}`;

/** Reads a model entry name back to hash + format (null for anything else). */
export function parseModelEntryName(name: string): { hash: string; format: ModelFormat } | null {
  const m = /^scene3d\/models\/([0-9a-f]{64})\.(glb|gltf|obj)$/.exec(name);
  return m ? { hash: m[1], format: m[2] as ModelFormat } : null;
}
