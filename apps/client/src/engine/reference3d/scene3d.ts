/**
 * 3D 參考 (3D reference) scene: a few posable box mannequins, built-in block props and imported
 * models, seen through the same camera as the perspective ruler. Pure data, no three.js here, so the
 * file format, the store and the tests do not load the 3D engine.
 *
 * Units are metres. World: x right, y up, the camera looks along -z when its heading is 0.
 */
import { CAMERA_FOV_MIN, CAMERA_ROLL_LIMIT, cameraFovMax, clampLensFov, createDefaultCameraConfig, isLensProjection, normalizeCameraConfig, type CameraPerspectiveConfig, type LensProjection } from '@atelier/shared';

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

export const MANNEQUIN_PRESETS = [
  'anime_girl_standard',
  'anime_girl_petite',
  'anime_girl_tall',
  'anime_girl_curvy',
  'anime_boy_standard',
  'anime_boy_lean',
  'anime_boy_athletic',
  'anime_chibi_2head',
  'anime_chibi_3head',
  'block_figure',
] as const;
export type MannequinPresetId = typeof MANNEQUIN_PRESETS[number];

export interface MannequinBodyShape {
  /** Overall height scale multiplier (0.75..1.25) */
  height: number;
  /** Head proportion multiplier (0.7..1.5) */
  headScale: number;
  /** Shoulder breadth multiplier (0.7..1.4) */
  shoulderWidth: number;
  /** Bust / chest volume & depth multiplier (0.6..1.5) */
  chestDepth: number;
  /** Waist slimness / width multiplier (0.65..1.35) */
  waistWidth: number;
  /** Hip / pelvis width multiplier (0.7..1.45) */
  hipWidth: number;
  /** Arm & leg thickness multiplier (0.7..1.4) */
  limbThickness: number;
}

export const DEFAULT_BODY_SHAPE: MannequinBodyShape = {
  height: 1,
  headScale: 1,
  shoulderWidth: 1,
  chestDepth: 1,
  waistWidth: 1,
  hipWidth: 1,
  limbThickness: 1,
};

export const HAND_JOINTS = [
  'thumb1', 'thumb2', 'thumb3',
  'index1', 'index2', 'index3',
  'middle1', 'middle2', 'middle3',
  'ring1', 'ring2', 'ring3',
  'pinky1', 'pinky2', 'pinky3',
] as const;
export type HandJoint = typeof HAND_JOINTS[number];

export type HandSide = 'L' | 'R';
export const MANNEQUIN_FINGER_JOINTS = [
  'thumb1L', 'thumb2L', 'thumb3L',
  'index1L', 'index2L', 'index3L',
  'middle1L', 'middle2L', 'middle3L',
  'ring1L', 'ring2L', 'ring3L',
  'pinky1L', 'pinky2L', 'pinky3L',
  'thumb1R', 'thumb2R', 'thumb3R',
  'index1R', 'index2R', 'index3R',
  'middle1R', 'middle2R', 'middle3R',
  'ring1R', 'ring2R', 'ring3R',
  'pinky1R', 'pinky2R', 'pinky3R',
] as const;
export type MannequinFingerJoint = typeof MANNEQUIN_FINGER_JOINTS[number];
export type MannequinFingerPose = Partial<Record<MannequinFingerJoint, Vec3>>;

export const CAT_JOINTS = [
  'catSpine', 'catNeck', 'catHead',
  'catLegFL', 'catLegFR', 'catLegBL', 'catLegBR',
  'catTail1', 'catTail2', 'catTail3',
  // Only the modelled cat bends here; the block cat has stiff legs
  'catShinFL', 'catShinFR', 'catShinBL', 'catShinBR',
  'catPawFL', 'catPawFR', 'catPawBL', 'catPawBR',
] as const;
export type CatJoint = typeof CAT_JOINTS[number];

export type WallRole = 'north' | 'south' | 'east' | 'west' | 'ceiling';

export const PROP_KINDS = [
  'folded_card', 'flat_card', 'mug',
  'box', 'cube', 'sphere', 'cylinder', 'cone', 'wedge', 'plane', 'capsule', 'torus',
  'floor', 'wall', 'doorWall', 'window_wall', 'ceiling', 'stairs', 'pillar', 'arch_gate', 'fence',
  'table', 'chair', 'bed', 'bookshelf', 'sofa', 'car', 'van', 'sports_car', 'scooter', 'sportbike',
  'asaro_head', 'anime_head', 'hand_15joint', 'posable_cat', 'marble_bust', 'lion_head', 'cat_statue', 'horse_statue',
  'katana', 'camera_prop', 'coffee_cup', 'school_bag', 'laptop', 'smartphone', 'umbrella', 'guitar',
  'bench', 'street_lamp', 'school_desk', 'blackboard', 'cafe_counter', 'bar_stool',
  'book_hardcover', 'book_paperback', 'book_open', 'desk_lamp', 'drawer_cabinet',
] as const;
export type PropKind = typeof PROP_KINDS[number];

export const VEHICLE_CAR_PROPS = ['van', 'sports_car'] as const;
export const VEHICLE_BIKE_PROPS = ['scooter', 'sportbike'] as const;
export const VEHICLE_PROPS = [...VEHICLE_CAR_PROPS, ...VEHICLE_BIKE_PROPS] as const;
export type VehiclePropKind = typeof VEHICLE_PROPS[number];
const CAR_WHEELS = ['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'] as const;
const BIKE_WHEELS = ['wheelF', 'wheelR'] as const;
export const CAR_VEHICLE_JOINTS = ['steerFL', 'steerFR', ...CAR_WHEELS] as const;
export const BIKE_VEHICLE_JOINTS = ['handlebar', ...BIKE_WHEELS] as const;
export const VEHICLE_JOINTS = [...CAR_VEHICLE_JOINTS, ...BIKE_VEHICLE_JOINTS] as const;
export const isCarVehicleProp = (prop?: PropKind): boolean => prop === 'van' || prop === 'sports_car';
export const isBikeVehicleProp = (prop?: PropKind): boolean => prop === 'scooter' || prop === 'sportbike';
export const isVehicleProp = (prop?: PropKind): boolean => isCarVehicleProp(prop) || isBikeVehicleProp(prop);

export function getVehicleSteerDeg(o: Pick<Obj3D, 'prop' | 'subPose'>): number {
  if (isCarVehicleProp(o.prop)) return o.subPose?.steerFL?.[1] ?? o.subPose?.steerFR?.[1] ?? 0;
  return isBikeVehicleProp(o.prop) ? o.subPose?.handlebar?.[1] ?? 0 : 0;
}

export function setVehicleSteerDeg(o: Obj3D, deg: number): void {
  if (isCarVehicleProp(o.prop)) {
    const angle = clamp(deg, -38, 38);
    o.subPose ??= {};
    o.subPose.steerFL = [0, angle, 0];
    o.subPose.steerFR = [0, angle, 0];
  } else if (isBikeVehicleProp(o.prop)) {
    o.subPose ??= {};
    o.subPose.handlebar = [0, clamp(deg, -42, 42), 0];
  }
}

export function getVehicleWheelSpinDeg(o: Pick<Obj3D, 'prop' | 'subPose'>): number {
  if (isCarVehicleProp(o.prop)) return o.subPose?.wheelFL?.[0] ?? 0;
  return isBikeVehicleProp(o.prop) ? o.subPose?.wheelF?.[0] ?? 0 : 0;
}

export function setVehicleWheelSpinDeg(o: Obj3D, deg: number): void {
  if (!isVehicleProp(o.prop)) return;
  const angle = clamp(deg, -360, 360);
  o.subPose ??= {};
  for (const wheel of isCarVehicleProp(o.prop) ? CAR_WHEELS : BIKE_WHEELS) {
    o.subPose[wheel] = [angle, 0, 0];
  }
}

export function resetVehicleSubPose(o: Obj3D): void {
  delete o.subPose;
}


/** Simple shapes that got a real model in 1.9. Scenes saved before keep the shape (and the paint laid out for it) */
export const REMODELLED: readonly PropKind[] = ['posable_cat', 'car', 'school_bag'];
export const PROCEDURAL_REMODELLED: readonly PropKind[] = [
  'mug', 'coffee_cup', 'smartphone', 'cafe_counter', 'blackboard', 'arch_gate', 'pillar', 'fence',
  'doorWall', 'window_wall', 'stairs', 'laptop', 'katana', 'school_desk', 'umbrella',
];
export const isRemodelledProp = (prop: PropKind): boolean => REMODELLED.includes(prop) || PROCEDURAL_REMODELLED.includes(prop);

export interface PropParamDef {
  key: string;
  min: number;
  max: number;
  step: number;
  default: number;
  /** Seeds, switches, counts and modes hold their value until the next keyframe. */
  discrete?: boolean;
  unit?: '%' | 'deg' | 'm' | '';
  /** Option keys indexed by the parameter value. */
  options?: readonly string[];
}

export const PROP_PARAM_DEFS: Partial<Record<PropKind, readonly PropParamDef[]>> = {
  umbrella: [
    { key: 'open', min: 0, max: 1, step: 0.01, default: 1, unit: '%' },
  ],
  bookshelf: [
    { key: 'bookDensity', min: 0, max: 1, step: 0.01, default: 0, unit: '%' },
    { key: 'bookSeed', min: 1, max: 999, step: 1, default: 1, discrete: true },
  ],
  book_open: [
    { key: 'openAngle', min: 15, max: 180, step: 1, default: 150, unit: 'deg' },
  ],
  coffee_cup: [
    { key: 'fillLevel', min: 0, max: 1, step: 0.05, default: 0.7, unit: '%' },
    { key: 'showSpoon', min: 0, max: 1, step: 1, default: 1, discrete: true },
  ],
  smartphone: [
    { key: 'screenLit', min: 0, max: 1, step: 1, default: 1, discrete: true },
  ],
  cafe_counter: [
    { key: 'displayDensity', min: 0, max: 1, step: 0.05, default: 0.65, unit: '%' },
  ],
  laptop: [
    { key: 'lidAngle', min: 0, max: 145, step: 1, default: 110, unit: 'deg' },
  ],
  doorWall: [
    { key: 'doorAngle', min: 0, max: 120, step: 1, default: 0, unit: 'deg' },
  ],
  window_wall: [
    { key: 'windowOpen', min: 0, max: 1, step: 0.02, default: 0, unit: '%' },
  ],
  katana: [
    { key: 'showScabbard', min: 0, max: 1, step: 1, default: 1, discrete: true },
    { key: 'drawProgress', min: 0, max: 1, step: 0.01, default: 1, unit: '%' },
  ],
  school_desk: [
    { key: 'chairSlide', min: 0, max: 0.45, step: 0.01, default: 0, unit: 'm' },
  ],
  stairs: [
    { key: 'stepCount', min: 3, max: 16, step: 1, default: 6, discrete: true },
    { key: 'railingMode', min: 0, max: 3, step: 1, default: 0, discrete: true, options: ['none', 'left', 'right', 'both'] },
  ],
  desk_lamp: [
    { key: 'lowerArmAngle', min: -35, max: 45, step: 1, default: 15, unit: 'deg' },
    { key: 'upperArmAngle', min: -60, max: 75, step: 1, default: 25, unit: 'deg' },
    { key: 'headTilt', min: -60, max: 60, step: 1, default: -15, unit: 'deg' },
  ],
  drawer_cabinet: [
    { key: 'drawerTop', min: 0, max: 1, step: 0.02, default: 0, unit: '%' },
    { key: 'drawerMid', min: 0, max: 1, step: 0.02, default: 0, unit: '%' },
    { key: 'drawerBottom', min: 0, max: 1, step: 0.02, default: 0, unit: '%' },
  ],
};

export type Obj3DKind = 'mannequin' | 'prop' | 'model';

export interface Obj3D {
  id: string;
  kind: Obj3DKind;
  name: string;
  /** Built-in block prop */
  prop?: PropKind;
  /** Use the updated geometry and paint layout for this prop. */
  modelled?: boolean;
  propParams?: Record<string, number>;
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
  /** Optional local rotation/scale pivot offset (metres, default [0, 0, 0] = base center) */
  pivot?: Vec3;
  /** When true, prevents accidental selection/dragging on canvas while still acting as a snap target */
  locked?: boolean;
  color: string;
  visible: boolean;
  /** Mannequin joint rotations (degrees) */
  pose?: MannequinPose;
  /** Optional 30-joint mannequin finger rotations (15 left + 15 right, degrees; omitted = relaxed rest pose) */
  fingerPose?: MannequinFingerPose;
  /** Imported rigged model bone rotation offsets from rest pose (degrees, keyed by bone name) */
  bonePose?: Record<string, Vec3>;
  /** Mannequin body build: 0.6 (child) … 1.3 (large) */
  build?: number;
  /** Mannequin body type preset (unified skeleton across all anime & block archetypes) */
  mannequinPreset?: MannequinPresetId;
  /** Built-in models: their own colours, or pale clay in `color`. People start coloured, props start as clay */
  look?: 'color' | 'clay';
  /** Optional parametric body proportion overrides */
  bodyShape?: Partial<MannequinBodyShape>;
  /** Sub-articulated prop joint rotations (15-joint hand / posable cat) */
  subPose?: Record<string, Vec3>;
  /** Scene group identifier for decomposable built-in / imported scenes */
  sceneGroupId?: string;
  /** Wall/ceiling orientation for one-click hide & automatic camera-side wall culling */
  wallRole?: WallRole;
  /** Paint on the object: SHA-256 of its file in the model store */
  paintTextureId?: string;
  normalDisabled?: boolean;
  normalStrength?: number;
  normalFlipY?: boolean;
}

export type ModelFormat = 'glb' | 'gltf' | 'obj';
export type OverlayStyle = 'shaded' | 'lineart' | 'silhouette';
export type ShadingStyle = 'smooth' | 'cel2' | 'cel3';
export type AmbientLightMode = 'color' | 'preset' | 'image';
export type AmbientPresetId = 'studio' | 'warmSun' | 'coolNight' | 'metallicStudio';

export interface Scene3DAmbient {
  mode: AmbientLightMode;
  color: string;
  intensity: number;
  preset: AmbientPresetId;
  /** Optional custom environment image / panorama data URL */
  imageDataUrl?: string;
}

export interface Scene3DLight {
  azimuth: number;
  elevation: number;
  intensity: number;
  color: string;
  shadows: boolean;
  receiveLight: boolean;
  shading: ShadingStyle;
  grayModel?: boolean;
  /** 0 = soft gradient, 1 = crisp hard cel edge */
  sharpness: number;
  /** 0..1 shadow terminator threshold for cel shading */
  celThreshold: number;
  shadowColor: string;
  outlineEnabled: boolean;
  outlineWidth: number;
  ambient: Scene3DAmbient;
  /** Capture nearby scene objects & floor into metal/foil/glass reflections (default true when omitted) */
  surroundReflections?: boolean;
}

export interface Scene3DObjectPoseSnapshot {
  propParams?: Record<string, number>;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  pose?: MannequinPose;
  fingerPose?: MannequinFingerPose;
  subPose?: Record<string, Vec3>;
}

export interface Scene3DKeyframe {
  frame: number;
  easing: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold' | 'cubicBezier';
  bezier?: [number, number, number, number];
  objects: Record<string, Scene3DObjectPoseSnapshot>;
  camera?: {
    x: number;
    z: number;
    height: number;
    quarter: number;
    yaw?: number;
    pitch?: number;
    fov?: number;
    roll?: number;
    projection?: LensProjection;
  };
  light?: {
    azimuth: number;
    elevation: number;
    intensity: number;
    color?: string;
  };
}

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
  light: Scene3DLight;
  overlay: { visible: boolean; opacity: number; style: OverlayStyle; lineColor: string };
  /** Automatically hide walls/ceilings between the camera and the interior scene */
  autoHideWalls?: boolean;
  /** One-click toggle to hide all scene wall/ceiling nodes */
  wallsHidden?: boolean;
  keyframes?: Scene3DKeyframe[];
}

const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function getPropParamDefs(prop?: PropKind): readonly PropParamDef[] {
  return prop && Object.prototype.hasOwnProperty.call(PROP_PARAM_DEFS, prop) ? PROP_PARAM_DEFS[prop]! : [];
}

export function hasPropParams(o: Pick<Obj3D, 'kind' | 'prop' | 'modelled'>): boolean {
  return o.kind === 'prop' && !!o.prop && getPropParamDefs(o.prop).length > 0
    && (!PROCEDURAL_REMODELLED.includes(o.prop) || o.modelled === true);
}

function propParamValue(def: PropParamDef, raw: unknown): number {
  const value = finite(raw, def.default);
  return clamp(def.discrete ? Math.round(value) : value, def.min, def.max);
}

export function getPropParam(o: Pick<Obj3D, 'prop' | 'propParams'>, key: string): number {
  const def = getPropParamDefs(o.prop).find((d) => d.key === key);
  return def ? propParamValue(def, o.propParams?.[key]) : 0;
}

export function normalizePropParams(prop: PropKind | undefined, raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  let params: Record<string, number> | undefined;
  for (const def of getPropParamDefs(prop)) {
    if (!Object.prototype.hasOwnProperty.call(raw, def.key)) continue;
    const value = propParamValue(def, (raw as Record<string, unknown>)[def.key]);
    if (value !== def.default) (params ??= {})[def.key] = value;
  }
  return params;
}

export function setPropParam(o: Obj3D, key: string, value: number): void {
  if (o.kind !== 'prop' || !getPropParamDefs(o.prop).some((d) => d.key === key)) return;
  const params = normalizePropParams(o.prop, { ...o.propParams, [key]: value });
  if (params) o.propParams = params;
  else delete o.propParams;
}

export function randomizeBookshelfSeed(o: Obj3D): number {
  if (o.kind !== 'prop' || o.prop !== 'bookshelf') return 0;
  const current = getPropParam(o, 'bookSeed');
  const seed = (current + Math.floor(Math.random() * 998)) % 999 + 1;
  setPropParam(o, 'bookSeed', seed);
  return seed;
}

export function resetPropParams(o: Obj3D): void {
  delete o.propParams;
}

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

export function createMannequin(
  position: Vec3 = [0, 0, -4],
  name = 'Mannequin',
  mannequinPreset: MannequinPresetId = 'anime_girl_standard',
): Obj3D {
  return {
    id: newObjectId(),
    kind: 'mannequin',
    name,
    position,
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    color: MANNEQUIN_COLOR,
    visible: true,
    pose: {},
    build: 1,
    mannequinPreset,
  };
}

export function createProp(prop: PropKind, position: Vec3 = [1.2, 0, -4.5], name: string = prop): Obj3D {
  return { id: newObjectId(), kind: 'prop', prop, ...(isRemodelledProp(prop) ? { modelled: true } : {}), name, position, rotation: [0, 0, 0], scale: [1, 1, 1], color: PROP_COLOR, look: 'color', visible: true };
}

/** Whether a built-in model is drawn as clay */
export const isClay = (o: Pick<Obj3D, 'kind' | 'look'>) => (o.look ?? (o.kind === 'mannequin' ? 'color' : 'clay')) === 'clay';

export const DEFAULT_SCENE3D_AMBIENT: Scene3DAmbient = {
  mode: 'color',
  color: '#dbeafe',
  intensity: 0.5,
  preset: 'studio',
};

export function createDefaultScene(canvasWidth: number, canvasHeight: number): Scene3D {
  const lens = { ...createDefaultCameraConfig(canvasWidth, canvasHeight), yaw: 0 };
  return {
    version: 1,
    objects: [createMannequin([0, 0, -4])],
    camera: { x: 0, z: 0, height: 1.5, quarter: 0, lens },
    linkRuler: true,
    light: {
      azimuth: 45,
      elevation: 50,
      intensity: 1,
      color: '#ffffff',
      shadows: true,
      receiveLight: true,
      shading: 'smooth',
      sharpness: 0.85,
      celThreshold: 0.48,
      shadowColor: '#3b4358',
      outlineEnabled: false,
      outlineWidth: 10,
      ambient: { ...DEFAULT_SCENE3D_AMBIENT },
    },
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

export function normalizeFingerPose(raw: unknown): MannequinFingerPose | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: MannequinFingerPose = {};
  let count = 0;
  for (const joint of MANNEQUIN_FINGER_JOINTS) {
    const v = (raw as Record<string, unknown>)[joint];
    if (!Array.isArray(v)) continue;
    const r = vec(v, [0, 0, 0], -180, 180);
    if (r[0] !== 0 || r[1] !== 0 || r[2] !== 0) {
      out[joint] = r;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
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
  if (kind === 'prop') {
    obj.prop = prop;
    if (o.modelled === true && isRemodelledProp(prop)) obj.modelled = true;
    const params = normalizePropParams(prop, o.propParams);
    if (params) obj.propParams = params;
  }
  if (kind !== 'model' && (o.look === 'color' || o.look === 'clay')) obj.look = o.look;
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
    const fp = normalizeFingerPose(o.fingerPose);
    if (fp) obj.fingerPose = fp;
    obj.build = clamp(finite(o.build, 1), 0.6, 1.3);
    if ((MANNEQUIN_PRESETS as readonly string[]).includes(o.mannequinPreset as string)) {
      obj.mannequinPreset = o.mannequinPreset as MannequinPresetId;
    } else {
      // Legacy scenes without mannequinPreset keep classic block_figure appearance unless explicitly upgraded
      obj.mannequinPreset = o.mannequinPreset === undefined ? 'block_figure' : 'anime_girl_standard';
    }
    if (o.bodyShape && typeof o.bodyShape === 'object' && !Array.isArray(o.bodyShape)) {
      const bs = o.bodyShape as Record<string, unknown>;
      const clean: Partial<MannequinBodyShape> = {};
      if (typeof bs.height === 'number') clean.height = clamp(finite(bs.height, 1), 0.75, 1.25);
      if (typeof bs.headScale === 'number') clean.headScale = clamp(finite(bs.headScale, 1), 0.7, 1.5);
      if (typeof bs.shoulderWidth === 'number') clean.shoulderWidth = clamp(finite(bs.shoulderWidth, 1), 0.7, 1.4);
      if (typeof bs.chestDepth === 'number') clean.chestDepth = clamp(finite(bs.chestDepth, 1), 0.6, 1.5);
      if (typeof bs.waistWidth === 'number') clean.waistWidth = clamp(finite(bs.waistWidth, 1), 0.65, 1.35);
      if (typeof bs.hipWidth === 'number') clean.hipWidth = clamp(finite(bs.hipWidth, 1), 0.7, 1.45);
      if (typeof bs.limbThickness === 'number') clean.limbThickness = clamp(finite(bs.limbThickness, 1), 0.7, 1.4);
      if (Object.keys(clean).length > 0) obj.bodyShape = clean;
    }
  }
  if (o.subPose && typeof o.subPose === 'object' && !Array.isArray(o.subPose)) {
    const sp: Record<string, Vec3> = {};
    let count = 0;
    for (const [k, rawRot] of Object.entries(o.subPose as Record<string, unknown>)) {
      if (count >= 40 || !/^[\w-]{1,32}$/.test(k) || !Array.isArray(rawRot)) continue;
      sp[k] = vec(rawRot, [0, 0, 0], -360, 360);
      count += 1;
    }
    if (count > 0) obj.subPose = sp;
  }
  if (typeof o.sceneGroupId === 'string' && /^[\w-]{1,64}$/.test(o.sceneGroupId)) {
    obj.sceneGroupId = o.sceneGroupId;
  }
  if (o.wallRole === 'north' || o.wallRole === 'south' || o.wallRole === 'east' || o.wallRole === 'west' || o.wallRole === 'ceiling') {
    obj.wallRole = o.wallRole;
  }
  if (o.normalDisabled === true) obj.normalDisabled = true;
  if (o.normalFlipY === true) obj.normalFlipY = true;
  if (typeof o.normalStrength === 'number') obj.normalStrength = clamp(finite(o.normalStrength,1),0,3);
  if (typeof o.paintTextureId === 'string' && /^[\w-]{1,64}$/.test(o.paintTextureId)) {
    obj.paintTextureId = o.paintTextureId;
  }
  if (Array.isArray(o.pivot)) {
    const pv = vec(o.pivot, [0, 0, 0], -50, 50);
    if (pv[0] !== 0 || pv[1] !== 0 || pv[2] !== 0) obj.pivot = pv;
  }
  if (o.locked === true) obj.locked = true;
  if (o.bonePose && typeof o.bonePose === 'object' && !Array.isArray(o.bonePose)) {
    const bp: Record<string, Vec3> = {};
    let count = 0;
    for (const [boneName, rawRot] of Object.entries(o.bonePose as Record<string, unknown>)) {
      if (count >= 120 || !boneName || boneName.length > 80 || !Array.isArray(rawRot)) continue;
      const r = vec(rawRot, [0, 0, 0], -360, 360);
      if (r[0] !== 0 || r[1] !== 0 || r[2] !== 0) {
        bp[boneName] = r;
        count += 1;
      }
    }
    if (count > 0) obj.bonePose = bp;
  }
  return obj;
}

function normalizeAmbient(raw: unknown): Scene3DAmbient {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode: AmbientLightMode = a.mode === 'preset' || a.mode === 'image' ? a.mode : 'color';
  const preset: AmbientPresetId =
    a.preset === 'warmSun' || a.preset === 'coolNight' || a.preset === 'metallicStudio'
      ? a.preset
      : 'studio';
  const out: Scene3DAmbient = {
    mode,
    color: color(a.color, DEFAULT_SCENE3D_AMBIENT.color),
    intensity: clamp(finite(a.intensity, DEFAULT_SCENE3D_AMBIENT.intensity), 0, 2),
    preset,
  };
  if (typeof a.imageDataUrl === 'string' && a.imageDataUrl.startsWith('data:image/') && a.imageDataUrl.length < 2_500_000) {
    out.imageDataUrl = a.imageDataUrl;
  }
  return out;
}

function normalizeKeyframes(raw: unknown, sceneObjects: Obj3D[]): Scene3DKeyframe[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const props = new Map(sceneObjects.map((o) => [o.id, o.prop]));
  const out: Scene3DKeyframe[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const k = item as Record<string, unknown>;
    const frame = Math.max(0, Math.round(finite(k.frame, -1)));
    if (frame < 0) continue;
    const easing: Scene3DKeyframe['easing'] =
      k.easing === 'linear' || k.easing === 'easeIn' || k.easing === 'easeOut' || k.easing === 'easeInOut' || k.easing === 'hold' || k.easing === 'cubicBezier'
        ? k.easing
        : 'easeInOut';
    const objects: Record<string, Scene3DObjectPoseSnapshot> = {};
    if (k.objects && typeof k.objects === 'object') {
      for (const [id, snapRaw] of Object.entries(k.objects as Record<string, unknown>)) {
        if (!/^[\w-]{1,40}$/.test(id) || !snapRaw || typeof snapRaw !== 'object') continue;
        const sr = snapRaw as Record<string, unknown>;
        const snap: Scene3DObjectPoseSnapshot = {
          position: vec(sr.position, [0, 0, -4]),
          rotation: vec(sr.rotation, [0, 0, 0], -3600, 3600),
          scale: vec(sr.scale, [1, 1, 1], 0.001, 1000),
        };
        if (sr.pose && typeof sr.pose === 'object') snap.pose = normalizePose(sr.pose);
        const sfp = normalizeFingerPose(sr.fingerPose);
        if (sfp) snap.fingerPose = sfp;
        if (sr.subPose && typeof sr.subPose === 'object' && !Array.isArray(sr.subPose)) {
          const joints: Record<string, Vec3> = {};
          for (const [key, value] of Object.entries(sr.subPose)) {
            if (!/^[\w-]{1,40}$/.test(key) || key === '__proto__') continue;
            const rotation = vec(value, [0, 0, 0], -360, 360);
            if (rotation.some(Boolean)) joints[key] = rotation;
          }
          if (Object.keys(joints).length) snap.subPose = joints;
        }
        const params = normalizePropParams(props.get(id), sr.propParams);
        if (params) snap.propParams = params;
        objects[id] = snap;
      }
    }
    const kf: Scene3DKeyframe = { frame, easing, objects };
    if (Array.isArray(k.bezier) && k.bezier.length === 4) {
      kf.bezier = [
        clamp(finite(k.bezier[0], 0.42), 0, 1),
        clamp(finite(k.bezier[1], 0), -2, 2),
        clamp(finite(k.bezier[2], 0.58), 0, 1),
        clamp(finite(k.bezier[3], 1), -2, 2),
      ];
    }
    if (k.camera && typeof k.camera === 'object') {
      const c = k.camera as Record<string, unknown>;
      kf.camera = {
        x: clamp(finite(c.x, 0), -1e4, 1e4),
        z: clamp(finite(c.z, 0), -1e4, 1e4),
        height: clamp(finite(c.height, 1.5), -1e3, 1e4),
        quarter: ((Math.round(finite(c.quarter, 0)) % 4) + 4) % 4,
        ...(typeof c.yaw === 'number' && Number.isFinite(c.yaw) ? { yaw: clamp(c.yaw, -89, 89) } : {}),
        ...(typeof c.pitch === 'number' && Number.isFinite(c.pitch) ? { pitch: clamp(c.pitch, -80, 80) } : {}),
        ...(typeof c.fov === 'number' && Number.isFinite(c.fov) ? { fov: clamp(c.fov, CAMERA_FOV_MIN, cameraFovMax('stereographic')) } : {}),
        ...(typeof c.roll === 'number' && Number.isFinite(c.roll) ? { roll: clamp(c.roll, -CAMERA_ROLL_LIMIT, CAMERA_ROLL_LIMIT) } : {}),
        ...(isLensProjection(c.projection) ? { projection: c.projection } : {}),
      };
    }
    if (k.light && typeof k.light === 'object') {
      const l = k.light as Record<string, unknown>;
      kf.light = {
        azimuth: clamp(finite(l.azimuth, 45), -360, 360),
        elevation: clamp(finite(l.elevation, 50), -90, 90),
        intensity: clamp(finite(l.intensity, 1), 0, 3),
        ...(typeof l.color === 'string' && HEX.test(l.color) ? { color: l.color.toLowerCase() } : {}),
      };
    }
    out.push(kf);
  }
  if (!out.length) return undefined;
  out.sort((a, b) => a.frame - b.frame);
  return out.slice(0, 600);
}

export function normalizeScene3D(raw: unknown, canvasWidth = 2048, canvasHeight = 2048): Scene3D {
  const base = createDefaultScene(canvasWidth, canvasHeight);
  if (!raw || typeof raw !== 'object') return base;
  const s = raw as Record<string, unknown>;
  const objects = Array.isArray(s.objects)
    ? (s.objects.map(normalizeObject).filter(Boolean) as Obj3D[]).slice(0, MAX_SCENE_OBJECTS)
    : base.objects;
  const keyframes = normalizeKeyframes(s.keyframes, objects);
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
      elevation: clamp(finite(light.elevation, 50), -90, 90),
      intensity: clamp(finite(light.intensity, 1), 0, 3),
      color: color(light.color, '#ffffff'),
      shadows: light.shadows !== false,
      receiveLight: light.receiveLight !== false,
      ...(light.grayModel === true ? { grayModel: true } : {}),
      shading: light.shading === 'cel2' || light.shading === 'cel3' ? light.shading : 'smooth',
      sharpness: clamp(finite(light.sharpness, 0.85), 0, 1),
      celThreshold: clamp(finite(light.celThreshold, 0.48), 0.05, 0.95),
      shadowColor: color(light.shadowColor, '#3b4358'),
      outlineEnabled: light.outlineEnabled === true,
      outlineWidth: clamp(finite(light.outlineWidth, 10), 0, 30),
      ambient: normalizeAmbient(light.ambient),
      ...(light.surroundReflections === false ? { surroundReflections: false } : {}),
    },
    overlay: {
      visible: overlay.visible === true,
      opacity: clamp(finite(overlay.opacity, 0.6), 0.05, 1),
      style,
      lineColor: color(overlay.lineColor, '#1f2937'),
    },
    ...(s.autoHideWalls === true ? { autoHideWalls: true } : {}),
    ...(s.wallsHidden === true ? { wallsHidden: true } : {}),
    ...(keyframes ? { keyframes } : {}),
  };
}

/** Model hashes the scene uses (each stored once, however many copies are placed). */
export function sceneModelHashes(scene: Scene3D): string[] {
  return [...new Set(scene.objects.flatMap((o) => [o.kind === 'model' ? o.modelHash : undefined, o.paintTextureId]).filter((h): h is string => Boolean(h)))];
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
  sword_slash: P({
    hips: [0, -25, 0], spine: [12, 18, 0], chest: [8, 22, -6], head: [-6, -24, 4],
    upperArmR: [-95, -20, -35], forearmR: [-42, 0, -15], handR: [-18, 0, -12],
    upperArmL: [-68, 35, 22], forearmL: [-65, 25, 0],
    thighL: [-38, 12, 10], shinL: [34, 0, 0], thighR: [28, -10, -12], shinR: [22, 0, 0],
  }),
  combat_stance: P({
    hips: [6, -22, 0], spine: [10, 12, 0], chest: [6, 15, 0], head: [-8, -18, 0],
    upperArmL: [-58, 22, 24], forearmL: [-95, 15, 0],
    upperArmR: [-42, -15, -28], forearmR: [-105, -10, 0],
    thighL: [-34, 8, 12], shinL: [38, 0, 0], thighR: [22, -8, -14], shinR: [28, 0, 0],
  }),
  look_back: P({
    hips: [0, 15, 0], spine: [-4, 18, 0], chest: [-4, 24, 0], neck: [0, 26, 0], head: [4, 34, -6],
    upperArmL: [10, 0, 12], forearmL: [-22, 0, 0], upperArmR: [-18, 0, -14], forearmR: [-36, 0, 0],
    thighL: [-10, 0, 4], thighR: [12, 0, -4], shinR: [14, 0, 0],
  }),
  cute_peace: P({
    spine: [-4, 6, 4], chest: [-2, 8, 4], head: [6, -12, 12],
    upperArmR: [-52, -12, -28], forearmR: [-118, 15, 12], handR: [0, 20, -10],
    upperArmL: [12, 0, 26], forearmL: [-42, 0, 18],
    thighL: [-8, 10, 6], shinL: [12, 0, 0], thighR: [6, -12, -4], shinR: [26, 0, 0],
  }),
  floating: P({
    hips: [-14, 0, 4], spine: [-10, 0, 0], chest: [-12, 0, 0], head: [-14, 6, -6],
    upperArmL: [-20, 0, 52], forearmL: [-28, 0, 12], upperArmR: [-26, 0, -48], forearmR: [-32, 0, -10],
    thighL: [-24, 0, 8], shinL: [46, 0, 0], footL: [28, 0, 0],
    thighR: [8, 0, -8], shinR: [32, 0, 0], footR: [30, 0, 0],
  }),
  ride_scooter: P({
    spine: [17, 0, 0], chest: [12, 0, 0], neck: [-14, 0, 0], head: [-11, 0, 0],
    thighL: [-82, -3, 11], thighR: [-82, 3, -11], shinL: [78, 0, 0], shinR: [78, 0, 0],
    footL: [4, -7, -5], footR: [4, 7, 5], shoulderL: [-4.1, -30, -6.7], shoulderR: [-4.1, 30, 6.7],
    upperArmL: [-50.8, 10.7, 59.5], upperArmR: [-50.8, -10.7, -59.5],
    forearmL: [-35.8, -49, -5.9], forearmR: [-35.8, 49, 5.9], handL: [-17.7, -15, 29.2], handR: [-17.7, 15, -29.2],
  }),
  ride_sportbike: P({
    hips: [10, 0, 0], spine: [30, 0, 0], chest: [24, 0, 0], neck: [-34, 0, 0], head: [-28, 0, 0],
    thighL: [-67, -15, 17], thighR: [-67, 15, -17], shinL: [139, 0, 0], shinR: [139, 0, 0],
    footL: [-45, -9, -17], footR: [-45, 9, 17], shoulderL: [0.9, -30, 3.5], shoulderR: [0.9, 30, -3.5],
    upperArmL: [-68.2, 1.8, 63.4], upperArmR: [-68.2, -1.8, -63.4],
    forearmL: [-48.5, -53, -5.9], forearmR: [-48.5, 53, 5.9], handL: [-2.8, 3.3, 33.1], handR: [-2.8, -3.3, -33.1],
  }),
  lean_wall: P({
    hips: [8, 0, -6], spine: [-8, 6, 4], chest: [-6, 8, 4], head: [4, -14, -8],
    upperArmL: [-14, 0, 16], forearmL: [-78, 35, 0], upperArmR: [-16, 0, -18], forearmR: [-82, -35, 0],
    thighL: [-18, 8, 6], shinL: [12, 0, 0], thighR: [-36, -12, -8], shinR: [68, 0, 0],
  }),
};
export type PoseId = keyof typeof MANNEQUIN_POSES;
export const POSE_IDS = Object.keys(MANNEQUIN_POSES) as PoseId[];

export const MANNEQUIN_POSE_HAND_GESTURES: Partial<Record<PoseId, string>> = {
  ride_scooter: 'grip', ride_sportbike: 'grip',
};
export const VEHICLE_RIDER_OFFSETS: Record<'scooter' | 'sportbike', { poseId: PoseId; offset: Vec3 }> = {
  scooter: { poseId: 'ride_scooter', offset: [0, 0.294, -0.131] },
  sportbike: { poseId: 'ride_sportbike', offset: [0, 0.351, -0.183] },
};

export function applyMannequinPosePreset(obj: Obj3D, poseId: string, restCurls?: Record<string, number>): void {
  if (!Object.prototype.hasOwnProperty.call(MANNEQUIN_POSES, poseId)) return;
  obj.pose = normalizePose(MANNEQUIN_POSES[poseId]);
  const gesture = MANNEQUIN_POSE_HAND_GESTURES[poseId];
  if (gesture) {
    const left = applyHandPresetToFingerPose(obj.fingerPose, gesture, 'L', restCurls);
    obj.fingerPose = applyHandPresetToFingerPose(left, gesture, 'R', restCurls);
  }
}

// Fingers point up with the palm to the viewer: x bends them, z spreads them (minus = towards the thumb)
export const HAND_POSES: Record<string, Record<string, Vec3>> = {
  grip: {
    thumb1: [42, -38, 10], thumb2: [32, 0, 0], thumb3: [24, 0, 0],
    index1: [58, 0, -2], index2: [68, 0, 0], index3: [44, 0, 0],
    middle1: [62, 0, 0], middle2: [72, 0, 0], middle3: [46, 0, 0],
    ring1: [64, 0, 2], ring2: [74, 0, 0], ring3: [48, 0, 0],
    pinky1: [66, 0, 4], pinky2: [76, 0, 0], pinky3: [50, 0, 0],
  },
  relaxed: {
    thumb1: [12, -22, 18], thumb2: [14, 0, 0], thumb3: [12, 0, 0],
    index1: [14, 0, -4], index2: [22, 0, 0], index3: [16, 0, 0],
    middle1: [18, 0, 0], middle2: [28, 0, 0], middle3: [18, 0, 0],
    ring1: [24, 0, 3], ring2: [34, 0, 0], ring3: [22, 0, 0],
    pinky1: [30, 0, 6], pinky2: [38, 0, 0], pinky3: [26, 0, 0],
  },
  open: {
    thumb1: [-14, 0, 0], thumb2: [0, 0, 0], thumb3: [0, 0, 0],
    index1: [-4, 0, -12], index2: [0, 0, 0], index3: [0, 0, 0],
    middle1: [-4, 0, -2], middle2: [0, 0, 0], middle3: [0, 0, 0],
    ring1: [-4, 0, 8], ring2: [0, 0, 0], ring3: [0, 0, 0],
    pinky1: [-4, 0, 18], pinky2: [0, 0, 0], pinky3: [0, 0, 0],
  },
  fist: {
    thumb1: [36, -45, -10], thumb2: [45, 0, 0], thumb3: [38, 0, 0],
    index1: [84, 0, 0], index2: [92, 0, 0], index3: [68, 0, 0],
    middle1: [88, 0, 0], middle2: [94, 0, 0], middle3: [70, 0, 0],
    ring1: [88, 0, 0], ring2: [94, 0, 0], ring3: [70, 0, 0],
    pinky1: [86, 0, 0], pinky2: [90, 0, 0], pinky3: [68, 0, 0],
  },
  peace: {
    thumb1: [38, -42, -8], thumb2: [42, 0, 0], thumb3: [32, 0, 0],
    index1: [-4, 0, -14], index2: [4, 0, 0], index3: [2, 0, 0],
    middle1: [-4, 0, 10], middle2: [4, 0, 0], middle3: [2, 0, 0],
    ring1: [86, 0, 0], ring2: [92, 0, 0], ring3: [68, 0, 0],
    pinky1: [86, 0, 0], pinky2: [90, 0, 0], pinky3: [66, 0, 0],
  },
  point: {
    thumb1: [34, -36, -4], thumb2: [38, 0, 0], thumb3: [28, 0, 0],
    index1: [-2, 0, 0], index2: [2, 0, 0], index3: [2, 0, 0],
    middle1: [84, 0, 0], middle2: [92, 0, 0], middle3: [68, 0, 0],
    ring1: [86, 0, 0], ring2: [94, 0, 0], ring3: [68, 0, 0],
    pinky1: [84, 0, 0], pinky2: [90, 0, 0], pinky3: [66, 0, 0],
  },
  hold_pen: {
    thumb1: [28, -34, 8], thumb2: [24, 0, 0], thumb3: [18, 0, 0],
    index1: [46, 0, -4], index2: [42, 0, 0], index3: [24, 0, 0],
    middle1: [52, 0, 0], middle2: [48, 0, 0], middle3: [30, 0, 0],
    ring1: [70, 0, 4], ring2: [76, 0, 0], ring3: [54, 0, 0],
    pinky1: [76, 0, 6], pinky2: [80, 0, 0], pinky3: [58, 0, 0],
  },
};

export const CAT_POSES: Record<string, Record<string, Vec3>> = {
  stand: {},
  sit: {
    catSpine: [-24, 0, 0], catNeck: [22, 0, 0], catHead: [6, 8, 0],
    catLegBL: [-58, 0, 0], catLegBR: [-58, 0, 0],
    catTail1: [20, 26, 0], catTail2: [12, 24, 0], catTail3: [8, 18, 0],
  },
  stretch: {
    catSpine: [20, 0, 0], catNeck: [-18, 0, 0], catHead: [-12, 0, 0],
    catLegFL: [-42, 0, 0], catLegFR: [-42, 0, 0], catLegBL: [24, 0, 0], catLegBR: [24, 0, 0],
    catTail1: [-48, 0, 0], catTail2: [-24, 0, 0], catTail3: [12, 0, 0],
  },
  loaf: {
    catSpine: [6, 0, 0], catNeck: [10, 0, 0], catHead: [6, -6, 4],
    catLegFL: [72, 0, 0], catLegFR: [72, 0, 0], catLegBL: [-72, 0, 0], catLegBR: [-72, 0, 0],
    catTail1: [12, 42, 0], catTail2: [6, 36, 0], catTail3: [4, 28, 0],
  },
  pounce: {
    catSpine: [-14, 0, 0], catNeck: [-10, 0, 0], catHead: [8, 0, 0],
    catLegFL: [-54, 0, 8], catLegFR: [-54, 0, -8], catLegBL: [48, 0, 0], catLegBR: [48, 0, 0],
    catTail1: [-18, 0, 0], catTail2: [-10, 0, 0], catTail3: [-6, 0, 0],
  },
};

const bothLegs = (end: 'F' | 'B', leg: number, shin: number, paw: number, apart = 0): Record<string, Vec3> =>
  Object.fromEntries(['L', 'R'].flatMap((s) => [[`catLeg${end}${s}`, [leg, 0, s === 'L' ? apart : -apart]], [`catShin${end}${s}`, [shin, 0, 0]], [`catPaw${end}${s}`, [paw, 0, 0]]]));

/** The same poses for the modelled cat, whose legs bend at the elbow, knee and ankle */
const CAT_MODEL_POSES: Record<string, Record<string, Vec3>> = {
  stand: {},
  sit: {
    catSpine: [-58, 0, 0], catNeck: [26, 0, 0], catHead: [28, 10, 0],
    ...bothLegs('F', 54, 4, 0), ...bothLegs('B', -84, 98, -72, 13),
    catTail1: [-8, 30, 0], catTail2: [-46, 52, 0], catTail3: [-52, 52, 0],
  },
  stretch: {
    catSpine: [34, 0, 0], catNeck: [-34, 0, 0], catHead: [-16, 0, 0],
    ...bothLegs('F', -98, -12, 24), ...bothLegs('B', 10, -14, 6),
    catTail1: [34, 0, 0], catTail2: [12, 0, 0], catTail3: [-12, 0, 0],
  },
  loaf: {
    catSpine: [3, 0, 0], catNeck: [4, 0, 0], catHead: [6, -6, 2],
    ...bothLegs('F', 52, -132, 68), ...bothLegs('B', -84, 98, -72, 13),
    catTail1: [-10, 44, 0], catTail2: [-46, 54, 0], catTail3: [-52, 50, 0],
  },
  pounce: {
    catSpine: [-12, 0, 0], catNeck: [2, 0, 0], catHead: [10, 0, 0],
    catLegFL: [-62, 0, 6], catShinFL: [-22, 0, 0], catPawFL: [26, 0, 0],
    catLegFR: [-44, 0, -6], catShinFR: [-34, 0, 0], catPawFR: [30, 0, 0],
    ...bothLegs('B', 52, -18, 34),
    catTail1: [14, 0, 0], catTail2: [-6, 0, 0], catTail3: [-20, 0, 0],
  },
};

/** The poses that suit a cat: the modelled one or the old block one */
export const catPoses = (o: Pick<Obj3D, 'modelled'>) => (o.modelled ? CAT_MODEL_POSES : CAT_POSES);

const MIRROR: Partial<Record<MannequinJoint, MannequinJoint>> = {
  shoulderL: 'shoulderR', upperArmL: 'upperArmR', forearmL: 'forearmR', handL: 'handR',
  shoulderR: 'shoulderL', upperArmR: 'upperArmL', forearmR: 'forearmL', handR: 'handL',
  thighL: 'thighR', shinL: 'shinR', footL: 'footR', thighR: 'thighL', shinR: 'shinL', footR: 'footL',
};

export const HAND_POSE_IDS = ['relaxed', 'open', 'fist', 'point', 'hold_pen', 'peace', 'grip'] as const;

/**
 * Calibrated absolute anatomical finger gesture targets (degrees, right-hand convention; 0° = straight finger)
 * authored for the 30-joint mannequin hand rig where thumb +X is pure cross-palm opposition and 4-finger +X is pure palm curl.
 * When applied to any mannequin archetype, each joint subtracts that archetype's measured `restCurl` so every body type
 * (anime or realistic) forms crisp, anatomically accurate gestures without hollow fists or half-bent peace signs.
 */
export const MANNEQUIN_HAND_GESTURES: Record<string, Record<string, Vec3>> = {
  grip: {
    thumb1: [89, -16, -49], thumb2: [30, 0, 27], thumb3: [20, 0, 0],
    index1: [61, 0, -1], index2: [41, 0, 0], index3: [44, 0, 0],
    middle1: [63, 0, 0], middle2: [41, 0, 0], middle3: [46, 0, 0],
    ring1: [57, 0, 1], ring2: [44, 0, 0], ring3: [48, 0, 0],
    pinky1: [49, 0, 2], pinky2: [41, 0, 0], pinky3: [50, 0, 0],
  },
  relaxed: {},
  open: {
    thumb1: [2, 0, 0], thumb2: [3, 0, 0], thumb3: [2, 0, 0],
    index1: [1, 0, -8], index2: [2, 0, 0], index3: [1, 0, 0],
    middle1: [0, 0, -1], middle2: [2, 0, 0], middle3: [1, 0, 0],
    ring1: [2, 0, 4], ring2: [3, 0, 0], ring3: [2, 0, 0],
    pinky1: [3, 0, 10], pinky2: [4, 0, 0], pinky3: [2, 0, 0],
  },
  fist: {
    thumb1: [64, 0, 0], thumb2: [31, 0, 0], thumb3: [25, 0, 0],
    index1: [85, 0, 1], index2: [96, 0, 0], index3: [68, 0, 0],
    middle1: [88, 0, 0], middle2: [99, 0, 0], middle3: [71, 0, 0],
    ring1: [91, 0, -1], ring2: [102, 0, 0], ring3: [74, 0, 0],
    pinky1: [94, 0, -2], pinky2: [105, 0, 0], pinky3: [77, 0, 0],
  },
  point: {
    thumb1: [67, -5, 0], thumb2: [35, 0, 0], thumb3: [13, 0, 0],
    index1: [0, 0, -2], index2: [2, 0, 0], index3: [1, 0, 0],
    middle1: [88, 0, 0], middle2: [99, 0, 0], middle3: [71, 0, 0],
    ring1: [91, 0, -1], ring2: [102, 0, 0], ring3: [74, 0, 0],
    pinky1: [94, 0, -2], pinky2: [105, 0, 0], pinky3: [77, 0, 0],
  },
  hold_pen: {
    thumb1: [49, 19, -3], thumb2: [12, 0, 0], thumb3: [18, 0, 0],
    index1: [49, 0, -2], index2: [55, 0, 0], index3: [22, 0, 0],
    middle1: [52, 0, 1], middle2: [57, 0, 0], middle3: [34, 0, 0],
    ring1: [74, 0, -1], ring2: [84, 0, 0], ring3: [56, 0, 0],
    pinky1: [81, 0, -2], pinky2: [91, 0, 0], pinky3: [63, 0, 0],
  },
  peace: {
    thumb1: [85, 6, 4], thumb2: [17, 0, 0], thumb3: [8, 0, 0],
    index1: [0, 0, -13], index2: [1, 0, 0], index3: [0, 0, 0],
    middle1: [0, 0, 11], middle2: [1, 0, 0], middle3: [0, 0, 0],
    ring1: [91, 0, -1], ring2: [102, 0, 0], ring3: [74, 0, 0],
    pinky1: [94, 0, -2], pinky2: [105, 0, 0], pinky3: [77, 0, 0],
  },
};

/** Default fallback rest curl (degrees) when a figure asset has not been loaded yet */
const DEFAULT_MANNEQUIN_REST_CURL: Record<string, number> = {
  thumb1: 0, thumb2: 0, thumb3: 0,
  index1: 12, index2: 10, index3: 7,
  middle1: 17, middle2: 13, middle3: 8,
  ring1: 17, ring2: 17, ring3: 9,
  pinky1: 22, pinky2: 18, pinky3: 10,
};

/**
 * Apply a calibrated anatomical hand gesture preset onto left or right mannequin fingers.
 * Subtracts each joint's measured `restCurl` so every body type reaches the exact target posture,
 * and mirrors Y/Z for left hand so L and R hands form strictly symmetric gestures.
 */
export function applyHandPresetToFingerPose(
  current: MannequinFingerPose | undefined,
  presetId: string,
  side: HandSide,
  restCurls?: Record<string, number>,
): MannequinFingerPose | undefined {
  if (presetId === 'relaxed') return resetHandFingerPose(current, side);
  const preset = MANNEQUIN_HAND_GESTURES[presetId];
  if (!preset) return current;
  const rcMap = restCurls ?? DEFAULT_MANNEQUIN_REST_CURL;
  const next: MannequinFingerPose = { ...(current ?? {}) };
  for (const j of HAND_JOINTS) {
    const key = `${j}${side}` as MannequinFingerJoint;
    const target = preset[j];
    if (!target) {
      delete next[key];
      continue;
    }
    const rest = rcMap[j] ?? 0;
    const rx = Math.round((target[0] - rest) * 10) / 10;
    const ry = side === 'R' ? target[1] : (-target[1] || 0);
    const rz = side === 'R' ? target[2] : (-target[2] || 0);
    if (Math.abs(rx) < 0.05 && Math.abs(ry) < 0.05 && Math.abs(rz) < 0.05) {
      delete next[key];
    } else {
      next[key] = [rx, ry, rz];
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Reset one hand's fingers back to the relaxed rest pose (omitting zeroed entries). */
export function resetHandFingerPose(current: MannequinFingerPose | undefined, side: HandSide): MannequinFingerPose | undefined {
  if (!current) return undefined;
  const next: MannequinFingerPose = { ...current };
  for (const j of HAND_JOINTS) delete next[`${j}${side}` as MannequinFingerJoint];
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Left ↔ right mirror of mannequin finger rotations. */
export function mirrorFingerPose(fingerPose: MannequinFingerPose | undefined): MannequinFingerPose | undefined {
  if (!fingerPose) return undefined;
  const out: MannequinFingerPose = {};
  for (const joint of MANNEQUIN_FINGER_JOINTS) {
    const v = fingerPose[joint];
    if (!v) continue;
    const twin = (joint.endsWith('L') ? `${joint.slice(0, -1)}R` : `${joint.slice(0, -1)}L`) as MannequinFingerJoint;
    out[twin] = [v[0], -v[1] || 0, -v[2] || 0];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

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
