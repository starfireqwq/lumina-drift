/**
 * 3D 參考 (3D reference) scene: a few posable box mannequins, built-in block props and imported
 * models, seen through the same camera as the perspective ruler. Pure data, no three.js here, so the
 * file format, the store and the tests do not load the 3D engine.
 *
 * Units are metres. World: x right, y up, the camera looks along -z when its heading is 0.
 */
import { clampLensFov, createDefaultCameraConfig, isLensProjection, normalizeCameraConfig, type CameraPerspectiveConfig } from '@atelier/shared';

export type Vec3 = [number, number, number];

export const MANNEQUIN_JOINTS = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'forearmL', 'handL',
  'shoulderR', 'upperArmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL',
  'thighR', 'shinR', 'footR',
] as const;
export type MannequinJoint = typeof MANNEQUIN_JOINTS[number];
export type MannequinPose = Partial<Record<MannequinJoint, Vec3>>;

export const PROP_KINDS = [
  'box', 'cube', 'cylinder', 'sphere', 'cone', 'floor', 'wall', 'doorWall', 'stairs', 'pillar',
  'table', 'chair', 'bed', 'bookshelf', 'sofa', 'car',
] as const;
export type PropKind = typeof PROP_KINDS[number];

export type Obj3DKind = 'mannequin' | 'prop' | 'model';

export interface Obj3D {
  id: string;
  kind: Obj3DKind;
  name: string;
  /** Built-in block prop */
  prop?: PropKind;
  /** Imported model: SHA-256 of the file's bytes (the bytes live in the model store) */
  modelHash?: string;
  /** Imported model: file extension, glb / gltf / obj */
  modelFormat?: ModelFormat;
  /** Imported model: its bounding box before scaling, so a device without the file can show a stand-in box */
  modelBounds?: { min: Vec3; max: Vec3 };
  position: Vec3;
  /** Degrees, applied X then Y then Z */
  rotation: Vec3;
  scale: Vec3;
  color: string;
  visible: boolean;
  /** Mannequin joint rotations (degrees) */
  pose?: MannequinPose;
  /** Mannequin body build: 0.6 (child) … 1.3 (large) */
  build?: number;
}

export type ModelFormat = 'glb' | 'gltf' | 'obj';
export type OverlayStyle = 'shaded' | 'lineart' | 'silhouette';

export interface Scene3DCamera {
  /** Camera position on the ground plane and eye height */
  x: number;
  z: number;
  height: number;
  /** Extra quarter turns of the heading: the ruler's turn only spans ±90°, the 3D camera can face any way */
  quarter: number;
  /** Lens and turn used while the perspective ruler is not a camera (or not linked) */
  lens: CameraPerspectiveConfig;
}

export interface Scene3D {
  version: 1;
  objects: Obj3D[];
  camera: Scene3DCamera;
  /** Follow and drive the camera perspective ruler */
  linkRuler: boolean;
  light: { azimuth: number; elevation: number; intensity: number; shadows: boolean };
  overlay: { visible: boolean; opacity: number; style: OverlayStyle; lineColor: string };
}

const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const vec = (v: unknown, fallback: Vec3, min = -1e4, max = 1e4): Vec3 => {
  const a = Array.isArray(v) ? v : [];
  return [clamp(finite(a[0], fallback[0]), min, max), clamp(finite(a[1], fallback[1]), min, max), clamp(finite(a[2], fallback[2]), min, max)];
};
const HEX = /^#[0-9a-f]{6}$/i;
const color = (v: unknown, fallback: string) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : fallback);
const text = (v: unknown, fallback: string, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);

export const MAX_SCENE_OBJECTS = 200;
export const MANNEQUIN_COLOR = '#c8ccd4';
export const PROP_COLOR = '#b9c0cc';

let idCounter = 0;
export const newObjectId = () => `o${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function createMannequin(position: Vec3 = [0, 0, -4], name = 'Mannequin'): Obj3D {
  return { id: newObjectId(), kind: 'mannequin', name, position, rotation: [0, 0, 0], scale: [1, 1, 1], color: MANNEQUIN_COLOR, visible: true, pose: {}, build: 1 };
}

export function createProp(prop: PropKind, position: Vec3 = [1.2, 0, -4.5], name: string = prop): Obj3D {
  return { id: newObjectId(), kind: 'prop', prop, name, position, rotation: [0, 0, 0], scale: [1, 1, 1], color: PROP_COLOR, visible: true };
}

export function createDefaultScene(canvasWidth: number, canvasHeight: number): Scene3D {
  const lens = { ...createDefaultCameraConfig(canvasWidth, canvasHeight), yaw: 0 };
  return {
    version: 1,
    objects: [createMannequin([0, 0, -4])],
    camera: { x: 0, z: 0, height: 1.5, quarter: 0, lens },
    linkRuler: true,
    light: { azimuth: 45, elevation: 50, intensity: 1, shadows: true },
    overlay: { visible: false, opacity: 0.6, style: 'shaded', lineColor: '#1f2937' },
  };
}

function normalizePose(raw: unknown): MannequinPose {
  const out: MannequinPose = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const joint of MANNEQUIN_JOINTS) {
    const v = (raw as Record<string, unknown>)[joint];
    if (Array.isArray(v)) out[joint] = vec(v, [0, 0, 0], -360, 360);
  }
  return out;
}

export function normalizeObject(raw: unknown): Obj3D | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const kind: Obj3DKind = o.kind === 'mannequin' || o.kind === 'model' ? o.kind : 'prop';
  const prop = (PROP_KINDS as readonly string[]).includes(o.prop as string) ? (o.prop as PropKind) : 'box';
  if (kind === 'model' && (typeof o.modelHash !== 'string' || !/^[0-9a-f]{16,64}$/.test(o.modelHash))) return null;
  const format: ModelFormat = o.modelFormat === 'gltf' || o.modelFormat === 'obj' ? o.modelFormat : 'glb';
  const obj: Obj3D = {
    id: typeof o.id === 'string' && /^[\w-]{1,40}$/.test(o.id) ? o.id : newObjectId(),
    kind,
    name: text(o.name, kind === 'prop' ? prop : kind),
    position: vec(o.position, [0, 0, -4]),
    rotation: vec(o.rotation, [0, 0, 0], -3600, 3600),
    scale: vec(o.scale, [1, 1, 1], 0.001, 1000),
    color: color(o.color, kind === 'mannequin' ? MANNEQUIN_COLOR : PROP_COLOR),
    visible: o.visible !== false,
  };
  if (kind === 'prop') obj.prop = prop;
  if (kind === 'model') {
    obj.modelHash = o.modelHash as string;
    obj.modelFormat = format;
    const b = o.modelBounds as { min?: unknown; max?: unknown } | undefined;
    if (b && typeof b === 'object' && Array.isArray(b.min) && Array.isArray(b.max)) {
      const min = vec(b.min, [-0.5, 0, -0.5], -1e5, 1e5);
      const max = vec(b.max, [0.5, 1, 0.5], -1e5, 1e5);
      if (max[0] > min[0] && max[1] > min[1] && max[2] > min[2]) obj.modelBounds = { min, max };
    }
  }
  if (kind === 'mannequin') {
    obj.pose = normalizePose(o.pose);
    obj.build = clamp(finite(o.build, 1), 0.6, 1.3);
  }
  return obj;
}

export function normalizeScene3D(raw: unknown, canvasWidth = 2048, canvasHeight = 2048): Scene3D {
  const base = createDefaultScene(canvasWidth, canvasHeight);
  if (!raw || typeof raw !== 'object') return base;
  const s = raw as Record<string, unknown>;
  const objects = Array.isArray(s.objects)
    ? (s.objects.map(normalizeObject).filter(Boolean) as Obj3D[]).slice(0, MAX_SCENE_OBJECTS)
    : base.objects;
  const cam = (s.camera && typeof s.camera === 'object' ? s.camera : {}) as Record<string, unknown>;
  const lens = normalizeCameraConfig(cam.lens, base.camera.lens) ?? base.camera.lens;
  const light = (s.light && typeof s.light === 'object' ? s.light : {}) as Record<string, unknown>;
  const overlay = (s.overlay && typeof s.overlay === 'object' ? s.overlay : {}) as Record<string, unknown>;
  const style: OverlayStyle = overlay.style === 'lineart' || overlay.style === 'silhouette' ? overlay.style : 'shaded';
  return {
    version: 1,
    objects,
    camera: {
      x: clamp(finite(cam.x, 0), -1e4, 1e4),
      z: clamp(finite(cam.z, 0), -1e4, 1e4),
      height: clamp(finite(cam.height, 1.5), -1e3, 1e4),
      quarter: ((Math.round(finite(cam.quarter, 0)) % 4) + 4) % 4,
      lens: isLensProjection(lens.projection) ? { ...lens, fov: clampLensFov(lens.projection, lens.fov) } : lens,
    },
    linkRuler: s.linkRuler !== false,
    light: {
      azimuth: clamp(finite(light.azimuth, 45), -360, 360),
      elevation: clamp(finite(light.elevation, 50), 1, 90),
      intensity: clamp(finite(light.intensity, 1), 0, 3),
      shadows: light.shadows !== false,
    },
    overlay: {
      visible: overlay.visible === true,
      opacity: clamp(finite(overlay.opacity, 0.6), 0.05, 1),
      style,
      lineColor: color(overlay.lineColor, '#1f2937'),
    },
  };
}

/** Model hashes the scene uses (each stored once, however many copies are placed). */
export function sceneModelHashes(scene: Scene3D): string[] {
  return [...new Set(scene.objects.filter((o) => o.kind === 'model' && o.modelHash).map((o) => o.modelHash as string))];
}

// ---------------------------------------------------------------- poses

const P = (pose: MannequinPose) => pose;

/**
 * Built-in poses, written joint by joint (degrees, X then Y then Z). The figure faces +z; its left is
 * +x. X: limbs swing back (+) / forward (−), the spine leans forward (+). Z on a left limb lifts it
 * outwards (+); the right side mirrors that (−). The figure is always set down so its lowest point
 * touches the ground.
 */
export const MANNEQUIN_POSES: Record<string, MannequinPose> = {
  stand: P({}),
  relaxed: P({ upperArmL: [0, 0, 8], upperArmR: [0, 0, -8], forearmL: [-10, 0, 0], forearmR: [-10, 0, 0], thighL: [0, 0, 3], thighR: [0, 0, -3] }),
  tpose: P({ upperArmL: [0, 0, 85], upperArmR: [0, 0, -85] }),
  walk: P({
    thighL: [-25, 0, 0], shinL: [10, 0, 0], thighR: [20, 0, 0], shinR: [25, 0, 0], footR: [-10, 0, 0],
    upperArmL: [20, 0, 6], upperArmR: [-22, 0, -6], forearmL: [-15, 0, 0], forearmR: [-20, 0, 0], spine: [3, 0, 0],
  }),
  run: P({
    spine: [14, 0, 0], chest: [6, 0, 0], thighL: [-60, 0, 0], shinL: [70, 0, 0], thighR: [35, 0, 0], shinR: [80, 0, 0],
    upperArmL: [45, 0, 10], forearmL: [-80, 0, 0], upperArmR: [-50, 0, -10], forearmR: [-80, 0, 0],
  }),
  sit: P({
    thighL: [-90, 0, 4], thighR: [-90, 0, -4], shinL: [90, 0, 0], shinR: [90, 0, 0],
    upperArmL: [-12, 0, 6], upperArmR: [-12, 0, -6], forearmL: [-40, 0, 0], forearmR: [-40, 0, 0],
  }),
  kneel: P({ thighL: [-90, 0, 0], shinL: [90, 0, 0], shinR: [90, 0, 0], footR: [40, 0, 0] }),
  wave: P({ upperArmR: [0, 0, -150], forearmR: [0, 0, -20], upperArmL: [0, 0, 6], head: [0, -10, 0] }),
  jump: P({
    thighL: [-70, 0, 0], shinL: [100, 0, 0], thighR: [-40, 0, 0], shinR: [60, 0, 0],
    upperArmL: [0, 0, 150], upperArmR: [0, 0, -150], spine: [-8, 0, 0],
  }),
  point: P({ upperArmR: [-85, 0, -10], forearmR: [-5, 0, 0], head: [0, -20, 0], chest: [0, -15, 0] }),
  think: P({ upperArmR: [-40, 0, -20], forearmR: [-130, 0, 0], head: [10, 0, -8], upperArmL: [-10, 0, 4], forearmL: [-70, 30, 0] }),
  lie: P({ hips: [-90, 0, 0], upperArmL: [0, 0, 12], upperArmR: [0, 0, -12] }),
};
export type PoseId = keyof typeof MANNEQUIN_POSES;
export const POSE_IDS = Object.keys(MANNEQUIN_POSES) as PoseId[];

const MIRROR: Partial<Record<MannequinJoint, MannequinJoint>> = {
  shoulderL: 'shoulderR', upperArmL: 'upperArmR', forearmL: 'forearmR', handL: 'handR',
  shoulderR: 'shoulderL', upperArmR: 'upperArmL', forearmR: 'forearmL', handR: 'handL',
  thighL: 'thighR', shinL: 'shinR', footL: 'footR', thighR: 'thighL', shinR: 'shinL', footR: 'footL',
};

/** Left ↔ right mirror of a pose (y and z rotations flip sign across the body's middle plane). */
export function mirrorPose(pose: MannequinPose): MannequinPose {
  const out: MannequinPose = {};
  for (const joint of MANNEQUIN_JOINTS) {
    const v = pose[joint];
    if (!v) continue;
    out[MIRROR[joint] ?? joint] = [v[0], -v[1] || 0, -v[2] || 0];
  }
  return out;
}

// ---------------------------------------------------------------- remembered model placements

const PLACEMENT_KEY = 'atelier_3d_model_placements_v1';
const PLACEMENT_LIMIT = 300;
export interface ModelPlacement { position: Vec3; rotation: Vec3; scale: Vec3; t: number }

function readPlacements(): Record<string, ModelPlacement> {
  try {
    const raw = JSON.parse(localStorage.getItem(PLACEMENT_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Where this model was last placed (same file bytes = same model), if anywhere. */
export function loadModelPlacement(hash: string): ModelPlacement | null {
  const row = readPlacements()[hash];
  if (!row) return null;
  return { position: vec(row.position, [0, 0, -4]), rotation: vec(row.rotation, [0, 0, 0], -3600, 3600), scale: vec(row.scale, [1, 1, 1], 0.001, 1000), t: finite(row.t, 0) };
}

export function saveModelPlacement(hash: string, placement: Omit<ModelPlacement, 't'>): void {
  try {
    const all = readPlacements();
    all[hash] = { ...placement, t: Date.now() };
    const ids = Object.keys(all);
    if (ids.length > PLACEMENT_LIMIT) {
      ids.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0));
      for (const id of ids.slice(0, ids.length - PLACEMENT_LIMIT)) delete all[id];
    }
    localStorage.setItem(PLACEMENT_KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the model is simply placed in front next time
  }
}

export function cloneScene(scene: Scene3D): Scene3D {
  return JSON.parse(JSON.stringify(scene)) as Scene3D;
}

// ---------------------------------------------------------------- shared rooms

/**
 * What everyone in a shared room sees the same: the objects (poses, blocks, where imported models
 * stand), the camera and the light. Each painter keeps their own overlay settings and ruler link.
 * Imported model files are not part of it: a painter who has the same file sees the model, others
 * a stand-in box.
 */
export interface SharedScene3D {
  objects: Obj3D[];
  camera: Scene3DCamera;
  light: Scene3D['light'];
}

/** The shared part of a scene, looking through `lens` (the ruler's camera when the scene follows it) */
export function sharedScene3D(scene: Scene3D, lens: CameraPerspectiveConfig = scene.camera.lens): SharedScene3D {
  return { objects: scene.objects, camera: { ...scene.camera, lens }, light: scene.light };
}

/** A room's shared scene laid over this painter's own scene (overlay and ruler link stay theirs) */
export function mergeSharedScene3D(local: Scene3D, raw: unknown, canvasWidth = 2048, canvasHeight = 2048): Scene3D {
  const shared = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return normalizeScene3D({ ...shared, linkRuler: local.linkRuler, overlay: local.overlay }, canvasWidth, canvasHeight);
}

/** Biggest shared scene sent to a room (JSON characters): a full scene of 200 posed objects is ~150 KB */
export const SHARED_SCENE3D_MAX_CHARS = 256 * 1024;
