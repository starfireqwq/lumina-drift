/**
 * Where the 3D reference scene lives: the scene of the open canvas (kept per canvas in localStorage,
 * like the canvas grid, and written into .lumina on save) and the imported model files (kept once
 * per file content in IndexedDB, shared by every canvas, and packed into .lumina up to a size cap).
 */
import { cloneScene, createDefaultScene, mergeSharedScene3D, normalizeScene3D, sceneModelHashes, type ModelFormat, type Obj3D, type Scene3D } from './scene3d';
import { flushSurfacePaint, followSavedPaint } from './surfacePaintBus';
import { canvasHistory } from './canvasHistory';
import { mayEditLayer3D, tellLayer3DDenied } from './room3d';
import { snapshotFilesMention } from '../canvasSnapshots';
import { attachmentHash } from '../../services/layerAttachments';

const SCENE_KEY = 'atelier_3d_scenes_v1';
const SCENE_LIMIT = 80;
/** Biggest single model accepted on import */
export const MODEL_MAX_BYTES = 48 * 1024 * 1024;
/** Models written into one .lumina file at most (larger sets stay on this device only) */
export const MODEL_PACK_MAX_BYTES = 96 * 1024 * 1024;

type Listener = () => void;
const listeners = new Set<Listener>();
let canvasId: string | null = null;
let activeLayerId: string | null = null;
let canvasSize = { width: 2048, height: 2048 };
let scene: Scene3D | null = null;
const layerScenes = new Map<string, Scene3D>();
const layerEdited = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let revision = 0;
/** The open canvas's scene was changed this session (an untouched default scene is never saved) */
let edited = false;
/** It came from storage. Neither stored nor edited: nobody uses it, and it stays that way when the ruler's camera turns */
let stored = false;
let modelEpoch = 0;
let selectedObjectId: string | null = null;
let surfacePaintActive = false;
let jointPoseActive = false;
let magneticSnapEnabled = true;
let snapPivotEnabled = true;
let snapGridEnabled = false;
/** Up to 1.8 'false' here meant that the 3D layers do not share where the camera stands */
const SEPARATE_CAMERAS_KEY = 'atelier_scene3d_unified_perspective';
let cameraSyncRevision = 0;

function cloneCamera(cam: Scene3D['camera']): Scene3D['camera'] {
  return JSON.parse(JSON.stringify(cam)) as Scene3D['camera'];
}

function cameraSignature(cam: Scene3D['camera']): string {
  return JSON.stringify(cam);
}

type LensTest = (layerId: string | null, scene: Scene3D) => boolean;
/** Whether a scene looks through the perspective ruler's camera now (see rulerLink.ts) */
let followsRuler: LensTest = () => false;
/** The lens of the canvas's own camera ruler, null when there is none */
let rulerLens: () => Lens | null = () => null;
type Lens = Scene3D['camera']['lens'];
const lensKey = (lens: Lens) => JSON.stringify(lens);

/**
 * One camera for the canvas: the other scenes that share it stand and look the same, as part of the same undo
 * step. With `lensOnly` (the ruler was turned) each stays where it stands.
 */
function shareCamera(camera: Pick<Scene3D['camera'], 'lens'> | Scene3D['camera'], from?: string | null, lensOnly = false) {
  const withCamera = (s: Scene3D): Scene3D => ({
    ...s, camera: lensOnly ? { ...s.camera, lens: structuredClone(camera.lens) } : cloneCamera(camera as Scene3D['camera']),
  });
  const goes = (lid: string | null, s: Scene3D) => lid !== from && s.linkRuler && cameraSignature(withCamera(s).camera) !== cameraSignature(s.camera);
  let changed = false;
  if (scene && goes(null, scene)) {
    // One nobody uses comes along without becoming one in use
    if (edited || stored) {
      recordedCanvas ??= scene;
      edited = true;
      changed = true;
    }
    scene = withCamera(scene);
  }
  for (const [lid, s] of layerScenes) {
    if (!goes(lid, s)) continue;
    if (!mayEditLayer3D(lid)) {
      // Someone else's layer: one can look around in it, nothing else
      if (lid === activeLayerId) layerScenes.set(lid, withCamera(s));
      continue;
    }
    if (!recorded.has(lid)) recorded.set(lid, s);
    layerScenes.set(lid, withCamera(s));
    layerEdited.add(lid);
    changedHere(lid);
    changed = true;
  }
  if (changed) {
    cameraSyncRevision += 1;
    schedulePersist();
  }
}

/** The camera the canvas's 3D shares, as seen by a scene other than `except`; null when no scene in use has it */
function sharedCamera(except?: string | null): Scene3D['camera'] | null {
  const active = activeLayerId && activeLayerId !== except ? layerScenes.get(activeLayerId) : undefined;
  if (active?.linkRuler) return active.camera;
  const canvasScene = except !== null && scene?.linkRuler && (edited || stored) ? scene : null;
  if (canvasScene?.objects.length) return canvasScene.camera;
  for (const [lid, s] of layerScenes) if (lid !== except && s.linkRuler) return s.camera;
  return canvasScene?.camera ?? null;
}

/** Scenes kept apart by the old setting: those that stand elsewhere have a camera of their own */
function keepSeparate() {
  try { if (localStorage.getItem(SEPARATE_CAMERAS_KEY) !== 'false') return; } catch { return; }
  const camera = sharedCamera();
  if (!camera) return;
  for (const [lid, s] of layerScenes) {
    if (s.linkRuler && cameraSignature(s.camera) !== cameraSignature(camera)) layerScenes.set(lid, { ...s, linkRuler: false });
  }
}

export const layerSceneStorageKey = (cid: string, lid: string) => `${cid}::layer::${lid}`;
/** Each 3D layer's scene as the canvas's own undo list last had it (missing: not changed since it was opened) */
const recorded = new Map<string, Scene3D>();
/** Counts changes; a drag is one, and so are the other 3D layers that follow its camera */
let changeCount = 0;
/** The same for the scene that belongs to the canvas itself */
let recordedCanvas: Scene3D | null = null;
/** What a scene shows. Paint has its own undo, so it is not compared */
const sceneSignature = (s: Scene3D) => JSON.stringify(s, (key, value) => (key === 'paintTextureId' ? undefined : value));
/** Undoing a move must not bring back an older copy of the paint, which may be gone */
function keepPaint(to: Scene3D, now: Scene3D): Scene3D {
  for (const o of to.objects) {
    const same = now.objects.find((x) => x.id === o.id);
    if (same) o.paintTextureId = same.paintTextureId;
  }
  return to;
}

/** `now` with what differs between `from` and `to` put as in `to`: whole objects, and settings one by one */
export function sceneWithChange(now: Scene3D, from: Scene3D, to: Scene3D): Scene3D {
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const plain = (o: Obj3D | undefined) => (o ? { ...o, paintTextureId: undefined } : null);
  const out = cloneScene(now) as Scene3D & Record<string, unknown>;
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (key === 'objects') continue;
    if (key === 'overlay') {
      // Showing or hiding it on the canvas is a step; its style and strength are a view setting
      if (from.overlay.visible !== to.overlay.visible) out.overlay.visible = to.overlay.visible;
      continue;
    }
    const value = (to as unknown as Record<string, unknown>)[key];
    if (differs((from as unknown as Record<string, unknown>)[key], value)) (out as Record<string, unknown>)[key] = structuredClone(value);
  }
  const had = new Map(from.objects.map((o) => [o.id, o])), wanted = new Map(to.objects.map((o) => [o.id, o]));
  out.objects = out.objects.flatMap((o) => {
    if (!differs(plain(had.get(o.id)), plain(wanted.get(o.id)))) return [o];
    const back = wanted.get(o.id);
    return back ? [structuredClone(back)] : [];
  });
  to.objects.forEach((o, i) => {
    if (!had.has(o.id) && !out.objects.some((x) => x.id === o.id)) out.objects.splice(Math.min(i, out.objects.length), 0, structuredClone(o));
  });
  return out;
}

/** Per 3D layer, grows with changes made here: its picture is drawn again for those. Others send theirs */
const ownRevisions = new Map<string, number>();
const changedHere = (lid: string) => { ownRevisions.set(lid, (ownRevisions.get(lid) ?? 0) + 1); };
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
  if (!canvasId) return;
  try {
    const all = readAll();
    const now = Date.now();
    if (scene && edited) {
      all[canvasId] = { scene, t: now };
    }
    for (const [lid, lScene] of layerScenes.entries()) {
      if (layerEdited.has(lid)) {
        all[layerSceneStorageKey(canvasId, lid)] = { scene: lScene, t: now };
      }
    }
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

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 400);
}

export const scene3dStore = {
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  getRevision: () => revision,
  getOwnRevision: (layerId: string) => ownRevisions.get(layerId) ?? 0,
  getCanvasId: () => canvasId,
  getActiveLayerId: () => activeLayerId,
  getCanvasSize: () => canvasSize,
  /** Switch active editing target to an independent 3D layer (or null for legacy canvas overlay) */
  setActiveLayer(layerId: string | null, seedScene?: unknown) {
    if (activeLayerId === layerId) return;
    activeLayerId = layerId;
    if (layerId && !layerScenes.has(layerId)) {
      const storageKey = canvasId ? layerSceneStorageKey(canvasId, layerId) : null;
      const stored = storageKey ? readAll()[storageKey] : undefined;
      if (stored) {
        layerScenes.set(layerId, normalizeScene3D(stored.scene, canvasSize.width, canvasSize.height));
      } else if (seedScene) {
        layerScenes.set(layerId, normalizeScene3D(seedScene, canvasSize.width, canvasSize.height));
        layerEdited.add(layerId);
        schedulePersist();
      } else {
        const created = createDefaultScene(canvasSize.width, canvasSize.height);
        created.overlay.visible = true;
        layerScenes.set(layerId, created);
      }
    }
    selectedObjectId = null;
    emit();
  },
  /** Read a specific independent 3D layer's scene (loading from storage or seed if needed) */
  getForLayer(layerId: string, seedScene?: unknown): Scene3D {
    let existing = layerScenes.get(layerId);
    if (!existing) {
      const storageKey = canvasId ? layerSceneStorageKey(canvasId, layerId) : null;
      const stored = storageKey ? readAll()[storageKey] : undefined;
      if (stored) {
        existing = normalizeScene3D(stored.scene, canvasSize.width, canvasSize.height);
      } else if (seedScene) {
        existing = normalizeScene3D(seedScene, canvasSize.width, canvasSize.height);
      } else {
        existing = createDefaultScene(canvasSize.width, canvasSize.height);
        existing.overlay.visible = true;
      }
      layerScenes.set(layerId, existing);
    }
    return existing;
  },
  /** Seed or overwrite a specific 3D layer's scene (e.g. creating a new 3D layer or migrating legacy scene) */
  setLayerScene(layerId: string, raw: unknown, opts: { persist?: boolean } = {}) {
    const normalized = normalizeScene3D(raw, canvasSize.width, canvasSize.height);
    layerScenes.set(layerId, normalized);
    recorded.delete(layerId);
    layerEdited.add(layerId);
    changedHere(layerId);
    if (opts.persist !== false) schedulePersist();
    emit();
    return normalized;
  },
  /** Update a specific 3D layer's scene directly */
  updateLayer(layerId: string, updater: (draft: Scene3D) => Scene3D | void, opts: { checkpoint?: boolean } = {}) {
    const current = scene3dStore.getForLayer(layerId);
    const prevCamSig = cameraSignature(current.camera);
    const draft = cloneScene(current);
    const next = updater(draft) ?? draft;
    const normalized = normalizeScene3D(next, canvasSize.width, canvasSize.height);
    // Someone else's layer, or a locked one: one can look around in it, nothing else
    if (!mayEditLayer3D(layerId)) {
      const rest = ({ camera: _camera, ...s }: Scene3D) => JSON.stringify(s);
      if (rest(normalized) !== rest(current)) { tellLayer3DDenied(); return current; }
      layerScenes.set(layerId, normalized);
      emit();
      return normalized;
    }
    if (!recorded.has(layerId)) recorded.set(layerId, current);
    if (opts.checkpoint !== false) changeCount += 1;
    layerScenes.set(layerId, normalized);
    layerEdited.add(layerId);
    changedHere(layerId);
    if (cameraSignature(normalized.camera) !== prevCamSig) {
      if (normalized.linkRuler) shareCamera(normalized.camera, layerId);
    }
    schedulePersist();
    emit();
    return normalized;
  },
  /** Remove a deleted 3D layer's stored scene */
  deleteLayer(layerId: string) {
    layerScenes.delete(layerId);
    layerEdited.delete(layerId);
    recorded.delete(layerId);
    if (activeLayerId === layerId) activeLayerId = null;
    if (canvasId) {
      const key = layerSceneStorageKey(canvasId, layerId);
      try {
        const all = readAll();
        if (all[key]) {
          delete all[key];
          localStorage.setItem(SCENE_KEY, JSON.stringify(all));
        }
      } catch { /* ignore */ }
    }
    emit();
  },
  /** The active scene (selected independent 3D layer if active, otherwise canvas default scene) */
  get(): Scene3D {
    if (activeLayerId) return scene3dStore.getForLayer(activeLayerId);
    if (!scene) scene = createDefaultScene(canvasSize.width, canvasSize.height);
    return scene;
  },
  /** True once this canvas has a scene of its own (stored, or edited this session) */
  hasStored(id: string) {
    const all = readAll();
    if (all[id]) return true;
    const prefix = `${id}::layer::`;
    return Object.keys(all).some((k) => k.startsWith(prefix));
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
    activeLayerId = null;
    canvasSize = { width, height };
    edited = false;
    layerScenes.clear();
    layerEdited.clear();
    recorded.clear();
    recordedCanvas = null;
    const all = readAll();
    const row = all[id];
    stored = Boolean(row);
    scene = row ? normalizeScene3D(row.scene, width, height) : createDefaultScene(width, height);
    const prefix = `${id}::layer::`;
    for (const [k, v] of Object.entries(all)) {
      if (k.startsWith(prefix) && v?.scene) {
        const lid = k.slice(prefix.length);
        layerScenes.set(lid, normalizeScene3D(v.scene, width, height));
      }
    }
    keepSeparate();
    emit();
  },
  /**
   * Changes the active scene (either the active independent 3D layer or legacy canvas scene).
   * `checkpoint` (default) saves the scene before the change for 復原; a drag saves one checkpoint
   * when it starts and then updates without.
   */
  update(updater: (draft: Scene3D) => Scene3D | void, opts: { checkpoint?: boolean } = {}) {
    if (activeLayerId) {
      scene3dStore.updateLayer(activeLayerId, updater, opts);
      return;
    }
    if (opts.checkpoint !== false) scene3dStore.checkpoint();
    const cur = scene3dStore.get();
    recordedCanvas ??= cur;
    const prevCamSig = cameraSignature(cur.camera);
    const draft = cloneScene(cur);
    const next = updater(draft) ?? draft;
    scene = normalizeScene3D(next, canvasSize.width, canvasSize.height);
    edited = true;
    if (cameraSignature(scene.camera) !== prevCamSig) {
      if (scene.linkRuler) shareCamera(scene.camera, null);
    }
    schedulePersist();
    emit();
  },
  setRulerTest(test: LensTest, lens: () => Lens | null) {
    followsRuler = test;
    rulerLens = lens;
  },
  /** The lens of the canvas's camera: of the scene in use that passes `test`, null when nothing 3D goes with it */
  sharedLens(test: LensTest): Lens | null {
    const active = activeLayerId ? layerScenes.get(activeLayerId) : undefined;
    if (active && test(activeLayerId, active)) return active.camera.lens;
    const canvasScene = scene && (edited || stored) && test(null, scene) ? scene : null;
    if (canvasScene?.objects.length) return canvasScene.camera.lens;
    for (const [lid, s] of layerScenes) if (test(lid, s)) return s.camera.lens;
    return canvasScene?.camera.lens ?? null;
  },
  /** The 3D camera placement (x, z, height, quarter) matching `sharedLens(test)`. */
  sharedCameraPlace(test: LensTest): { x: number; z: number; height: number; quarter?: number } | null {
    const pick = (s: Scene3D) => ({ x: s.camera.x, z: s.camera.z, height: s.camera.height, quarter: s.camera.quarter });
    const active = activeLayerId ? layerScenes.get(activeLayerId) : undefined;
    if (active && test(activeLayerId, active)) return pick(active);
    const canvasScene = scene && (edited || stored) && test(null, scene) ? scene : null;
    if (canvasScene?.objects.length) return pick(canvasScene);
    for (const [lid, s] of layerScenes) if (test(lid, s)) return pick(s);
    return canvasScene ? pick(canvasScene) : null;
  },
  /** The perspective ruler's camera was turned: every scene that follows it turns along */
  turnLens(lens: Lens) {
    let inUse = Boolean(scene && (edited || stored) && followsRuler(null, scene));
    for (const [lid, s] of layerScenes) inUse ||= followsRuler(lid, s);
    if (!inUse && !(scene && followsRuler(null, scene))) return;
    shareCamera({ lens }, undefined, true);
    emit();
  },
  /** A scene nobody uses yet starts with the ruler's camera */
  startWithLens(lens: Lens) {
    if (!scene || edited || stored || lensKey(scene.camera.lens) === lensKey(lens)) return;
    scene = { ...scene, camera: { ...scene.camera, lens: structuredClone(lens) } };
  },
  /** Nobody has used the canvas's own scene, and no 3D layer is active */
  unused: () => !activeLayerId && !edited && !stored,
  /** Sets up the canvas's own scene for when it is first used, without using it */
  prepare(updater: (draft: Scene3D) => void) {
    const draft = cloneScene(scene3dStore.get());
    updater(draft);
    scene = normalizeScene3D(draft, canvasSize.width, canvasSize.height);
    emit();
  },
  /** Undo steps made from now on, until the next checkpoint, belong together under this id */
  stepId: () => `op_scene3d_${changeCount}`,
  /** The canvas grew or was cut: what the cameras see moves with the pixels. Belongs to the step of the canvas size */
  moveWithCanvas(dx: number, dy: number) {
    if (!dx && !dy) return;
    const moved = (s: Scene3D): Scene3D => {
      const { lens } = s.camera;
      return { ...s, camera: { ...s.camera, lens: { ...lens, center: { x: lens.center.x + dx, y: lens.center.y + dy } } } };
    };
    if (scene) scene = moved(scene);
    if (recordedCanvas) recordedCanvas = moved(recordedCanvas);
    if (stored) edited = true;
    for (const [lid, s] of layerScenes) { layerScenes.set(lid, moved(s)); layerEdited.add(lid); }
    for (const [lid, s] of recorded) recorded.set(lid, moved(s));
    schedulePersist();
    emit();
  },
  /** Colour of an object in the open scenes, null when it is in none */
  colorOf(objId: string): string | null {
    for (const s of [scene, ...layerScenes.values()]) {
      const o = s?.objects.find((x) => x.id === objId);
      if (o) return o.color;
    }
    return null;
  },
  /** Whether text (an object id, a file's hash) is in any scene, open or stored, or can come back with undo */
  mentions(text: string): boolean {
    const quoted = `"${text}"`;
    const open = [scene, ...layerScenes.values()].some((s) => s && JSON.stringify(s.objects).includes(quoted));
    if (open || [recordedCanvas, ...recorded.values()].some((s) => s && JSON.stringify(s.objects).includes(quoted)) || canvasHistory().mentions(quoted)) return true;
    try { return (localStorage.getItem(SCENE_KEY) ?? '').includes(quoted); } catch { return false; }
  },
  /** Links an object to its saved paint, in whichever scene it is. Not an undo step: paint has its own undo */
  setPaintFile(objId: string, hash: string | undefined, quiet = false): boolean {
    const link = (s: Scene3D): Scene3D | null => (s.objects.some((o) => o.id === objId)
      ? { ...s, objects: s.objects.map((o) => (o.id === objId ? { ...o, paintTextureId: hash } : o)) }
      : null);
    let found = false;
    const own = scene && link(scene);
    if (own) { scene = own; edited = found = true; }
    for (const [lid, s] of layerScenes) {
      const next = link(s);
      if (next) { layerScenes.set(lid, next); layerEdited.add(lid); found = true; if (!quiet) changedHere(lid); }
    }
    if (found) {
      schedulePersist();
      emit();
      return true;
    }
    // The canvas was closed in the meantime
    try {
      const all = readAll();
      for (const entry of Object.values(all)) {
        const next = Array.isArray((entry.scene as Scene3D | null)?.objects) ? link(entry.scene as Scene3D) : null;
        if (next) { entry.scene = next; found = true; }
      }
      if (found) localStorage.setItem(SCENE_KEY, JSON.stringify(all));
    } catch { return false; }
    return found;
  },
  /** A drag starts here: what `update` changes from now on (without checkpoints of its own) is one step */
  checkpoint() {
    changeCount += 1;
  },
  /**
   * A shared room changed the scene: its objects, camera and light replace this painter's (their own
   * overlay settings and ruler link stay). Not an undo step: undo only takes back what this painter changed
   * themself, see applyCanvasChange.
   */
  applyShared(id: string, raw: unknown) {
    if (canvasId === id && scene) {
      scene = keepPaint(mergeSharedScene3D(scene, raw, canvasSize.width, canvasSize.height), scene);
      edited = stored = true;
      recordedCanvas = null;
      schedulePersist();
      emit();
      return;
    }
    // Not open yet (the room answered before the canvas finished loading): store it for open()
    try {
      const all = readAll();
      const local = all[id] ? normalizeScene3D(all[id].scene) : createDefaultScene(2048, 2048);
      all[id] = { scene: keepPaint(mergeSharedScene3D(local, raw), local), t: Date.now() };
      localStorage.setItem(SCENE_KEY, JSON.stringify(all));
    } catch { /* see persistNow */ }
  },
  /** The same for a 3D layer: someone else in the room changed it */
  applySharedLayer(cid: string, lid: string, raw: unknown) {
    const open = canvasId === cid;
    const had = open ? layerScenes.get(lid) : scene3dStore.layerScenesForCanvas(cid)[lid];
    const shared = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const next = normalizeScene3D({ ...shared, linkRuler: had?.linkRuler ?? false }, canvasSize.width, canvasSize.height);
    if (had) keepPaint(next, had);
    if (!open) {
      scene3dStore.restoreLayer(cid, lid, next, canvasSize.width, canvasSize.height);
      return;
    }
    layerScenes.set(lid, next);
    layerEdited.add(lid);
    recorded.delete(lid);
    schedulePersist();
    emit();
  },
  /** The canvas's own scene, whichever 3D layer is selected */
  canvasScene: () => scene,
  /** Scenes of the open canvas's 3D layers; a changed scene is another object */
  openLayers: (): ReadonlyMap<string, Scene3D> => layerScenes,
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
    if (active) jointPoseActive = false;
    emit();
  },
  getJointPoseActive: () => jointPoseActive,
  setJointPoseActive(active: boolean) {
    if (jointPoseActive === active) return;
    jointPoseActive = active;
    if (active) surfacePaintActive = false;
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
  getCameraSyncRevision: () => cameraSyncRevision,
  /** The active scene looks through the canvas's camera (and takes it over), or keeps this one for itself */
  setCameraShared(shared: boolean) {
    if (scene3dStore.get().linkRuler === shared) return;
    const camera = shared ? sharedCamera(activeLayerId) : null;
    scene3dStore.update((d) => {
      d.linkRuler = shared;
      if (camera) d.camera = cloneCamera(camera);
      const lens = shared ? rulerLens() : null;
      if (lens) d.camera.lens = structuredClone(lens);
    });
  },
  /** The camera a new 3D layer starts with, null when the canvas has none yet */
  sharedCamera: (): Scene3D['camera'] | null => {
    const camera = sharedCamera();
    return camera && cloneCamera(camera);
  },
  /** A .lumina file brought its own scene: it replaces this canvas's scene */
  restore(id: string, raw: unknown, width: number, height: number) {
    const restored = normalizeScene3D(raw, width, height);
    if (canvasId === id || canvasId === null) {
      canvasId = id;
      canvasSize = { width, height };
      scene = restored;
      edited = true;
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
  /** Restore a single independent 3D layer's scene (from .lumina or embedded meta.scene3d.sceneData) */
  restoreLayer(cid: string, lid: string, raw: unknown, width: number, height: number) {
    const restored = normalizeScene3D(raw, width, height);
    if (canvasId === cid) {
      layerScenes.set(lid, restored);
      recorded.delete(lid);
      layerEdited.add(lid);
      persistNow();
      emit();
      return;
    }
    try {
      const all = readAll();
      all[layerSceneStorageKey(cid, lid)] = { scene: restored, t: Date.now() };
      localStorage.setItem(SCENE_KEY, JSON.stringify(all));
    } catch { /* see persistNow */ }
  },
  /**
   * What changed in a 3D layer since this was last asked, for the canvas's undo list; null when nothing did
   * (undo itself put this scene there, or only the paint changed). Steps with the same id belong together.
   */
  takeLayerChange(layerId: string): { before: Scene3D; after: Scene3D; id: string } | null {
    const before = recorded.get(layerId);
    const now = layerScenes.get(layerId);
    if (!before || !now) return null;
    recorded.delete(layerId);
    if (sceneSignature(before) === sceneSignature(now)) return null;
    return { before: cloneScene(before), after: cloneScene(now), id: `op_scene3d_${changeCount}` };
  },
  /** The same for the canvas's own scene. Whether it shows over the canvas is part of it, in what style is not */
  takeCanvasChange(): { before: Scene3D; after: Scene3D; id: string } | null {
    const before = recordedCanvas;
    recordedCanvas = null;
    if (!before || !scene || sceneSignature({ ...before, overlay: { ...scene.overlay, visible: before.overlay.visible } }) === sceneSignature(scene)) return null;
    return { before: cloneScene(before), after: cloneScene(scene), id: `op_scene3d_${changeCount}` };
  },
  /** Undo or redo of such a change: only what it changed goes from `from` to `to`, whatever others did since stays */
  applyCanvasChange(id: string, from: Scene3D, to: Scene3D): void {
    if (canvasId !== id || !scene) return;
    const now = scene;
    scene = normalizeScene3D(keepPaint(sceneWithChange(now, from, to), now), canvasSize.width, canvasSize.height);
    recordedCanvas = null;
    edited = true;
    for (const o of scene.objects) followSavedPaint(o.id, o.paintTextureId);
    schedulePersist();
    emit();
  },
  /** The 3D layer an object is in, null for the canvas's own scene */
  layerOf(objId: string): string | null {
    for (const [lid, s] of layerScenes) if (s.objects.some((o) => o.id === objId)) return lid;
    return null;
  },
  paintFileOf(objId: string): string | undefined {
    for (const s of [scene, ...layerScenes.values()]) {
      const o = s?.objects.find((x) => x.id === objId);
      if (o) return o.paintTextureId;
    }
    return undefined;
  },
  /** A deleted 3D layer came back under a new id: it gets the scene it had */
  copyLayerScene(cid: string, from: string, to: string, width: number, height: number) {
    const had = scene3dStore.layerScenesForCanvas(cid)[from];
    if (had) scene3dStore.restoreLayer(cid, to, cloneScene(had), width, height);
  },
  /** Puts another version of a 3D layer's scene in place, with its paint or (keepsPaint) the paint there is now; gives back the one it had */
  async swapLayerScene(cid: string, lid: string, raw: unknown, width: number, height: number, keepsPaint = false): Promise<Scene3D | null> {
    await flushSurfacePaint().catch(() => undefined);
    const had = scene3dStore.layerScenesForCanvas(cid)[lid];
    const before = had ? cloneScene(had) : null;
    scene3dStore.restoreLayer(cid, lid, keepsPaint && before ? keepPaint(cloneScene(raw as Scene3D), before) : raw, width, height);
    for (const o of scene3dStore.layerScenesForCanvas(cid)[lid]?.objects ?? []) followSavedPaint(o.id, o.paintTextureId);
    return before;
  },
  /** The stored scene of a canvas for saving, or null when it never had one */
  forCanvas(id: string): Scene3D | null {
    if (canvasId === id && scene && (edited || readAll()[id])) return scene;
    const row = readAll()[id];
    return row ? normalizeScene3D(row.scene) : null;
  },
  /** All stored independent 3D layer scenes belonging to a canvas */
  layerScenesForCanvas(id: string): Record<string, Scene3D> {
    const out: Record<string, Scene3D> = {};
    const all = readAll();
    const prefix = `${id}::layer::`;
    for (const [k, v] of Object.entries(all)) {
      if (k.startsWith(prefix) && v?.scene) {
        out[k.slice(prefix.length)] = normalizeScene3D(v.scene);
      }
    }
    if (canvasId === id) {
      for (const [lid, s] of layerScenes.entries()) {
        out[lid] = s;
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------- model files (IndexedDB)

/** 'paint' is the paint on one object, see surfacePaint3d */
export type StoredFormat = ModelFormat | 'paint';
export interface StoredModel { hash: string; format: StoredFormat; name: string; bytes: Uint8Array }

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

/** Also works on pages opened over plain http, where the browser's own hashing is missing */
export const hashBytes = attachmentHash;

export async function putModel(bytes: Uint8Array, format: StoredFormat, name: string): Promise<StoredModel> {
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

/** Deletes a file nothing refers to any more; false when something still does */
export async function dropModel(hash: string): Promise<boolean> {
  if (scene3dStore.mentions(hash) || snapshotFilesMention(hash)) return false;
  memoryModels.delete(hash);
  try {
    const db = await openDb();
    db.transaction(STORE, 'readwrite').objectStore(STORE).delete(hash);
  } catch { /* it only takes up room */ }
  return true;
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
export const LUMINA_SCENE3D_LAYER_DIR = 'scene3d/layers/';
export const LUMINA_MODEL_DIR = 'scene3d/models/';

export const layerSceneEntryName = (layerId: string) => `${LUMINA_SCENE3D_LAYER_DIR}${layerId}.json`;

export function parseLayerSceneEntryName(name: string): string | null {
  const m = /^scene3d\/layers\/([^/]+)\.json$/.exec(name);
  return m ? m[1] : null;
}

/** What a save writes: the canvas scene, all independent 3D layer scenes, and their models up to the cap. */
export async function collectScene3DForPack(id: string, wantedLayers?: ReadonlySet<string>): Promise<{
  scene: Scene3D | null;
  layerScenes: Record<string, Scene3D>;
  models: StoredModel[];
  skipped: string[];
} | null> {
  await flushSurfacePaint().catch(() => undefined);
  const s = scene3dStore.forCanvas(id);
  const perLayer = Object.fromEntries(Object.entries(scene3dStore.layerScenesForCanvas(id)).filter(([lid]) => !wantedLayers || wantedLayers.has(lid)));
  const layerIds = Object.keys(perLayer);
  if (!s && layerIds.length === 0) return null;
  const hashSet = new Set<string>();
  if (s) for (const h of sceneModelHashes(s)) hashSet.add(h);
  for (const lid of layerIds) {
    for (const h of sceneModelHashes(perLayer[lid])) hashSet.add(h);
  }
  const models: StoredModel[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const hash of hashSet) {
    const m = await getModel(hash);
    if (!m) continue;
    if (total + m.bytes.byteLength > MODEL_PACK_MAX_BYTES) {
      skipped.push(m.name);
      continue;
    }
    total += m.bytes.byteLength;
    models.push(m);
  }
  return { scene: s, layerScenes: perLayer, models, skipped };
}

export const modelEntryName = (m: Pick<StoredModel, 'hash' | 'format'>) => `${LUMINA_MODEL_DIR}${m.hash}.${m.format}`;

/** Reads a model entry name back to hash + format (null for anything else). */
export function parseModelEntryName(name: string): { hash: string; format: StoredFormat } | null {
  const m = /^scene3d\/models\/([0-9a-f]{64})\.(glb|gltf|obj|paint)$/.exec(name);
  return m ? { hash: m[1], format: m[2] as StoredFormat } : null;
}
