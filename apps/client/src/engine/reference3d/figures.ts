/**
 * The figures behind the mannequin presets: CC0 characters and anatomy bases (see CREDITS.md), converted by
 * `scripts/figures/`. A figure keeps the mannequin's 19 joints, so every pose, keyframe and joint handle
 * works on it. Its skin is worked out here on the CPU when the pose changes, so outlines, line art,
 * shadows, picking and "stand on the floor" all see an ordinary mesh in its real shape.
 */
import * as THREE from 'three';
import { resolveBodyShape } from './animeBodies';
import { MANNEQUIN_JOINTS, REMODELLED, type MannequinFingerPose, type MannequinBodyShape, type MannequinJoint, type MannequinPresetId, type PropKind } from './scene3d';

interface FigureSpec {
  file: string;
  /** Standing height in metres */
  height: number;
  /** Plain clay only: the model has no colours of its own */
  clay?: boolean;
  /** Proportions on top of the model's own */
  head?: number;
  legs?: number;
  torso?: number;
  arms?: number;
  limbs?: number;
}

export const FIGURES: Partial<Record<MannequinPresetId, FigureSpec>> = {
  anime_girl_standard: { file: 'shino', height: 1.58 },
  anime_girl_petite: { file: 'shibu', height: 1.42, head: 1.1, legs: 0.94 },
  anime_girl_tall: { file: 'vita', height: 1.72, head: 0.92, legs: 1.06 },
  anime_girl_curvy: { file: 'female', height: 1.7, clay: true },
  anime_boy_standard: { file: 'fumiriya', height: 1.74 },
  anime_boy_lean: { file: 'hoodie', height: 1.7 },
  anime_boy_athletic: { file: 'male', height: 1.84, clay: true },
  anime_chibi_2head: { file: 'twintail', height: 0.92, head: 2.5, legs: 0.6, torso: 0.72, arms: 0.66, limbs: 1.2 },
  anime_chibi_3head: { file: 'vivi', height: 1.08, head: 1.7, legs: 0.72, torso: 0.84, arms: 0.78, limbs: 1.12 },
};

/** Props with a real model; the others stay the simple shapes built in code */
export const PROP_MODELS: Partial<Record<PropKind, string>> = {
  anime_head: 'head', hand_15joint: 'hand', katana: 'katana', camera_prop: 'camera', guitar: 'guitar', laptop: 'laptop',
  bench: 'bench', street_lamp: 'street_lamp', school_desk: 'school_desk', bar_stool: 'bar_stool', chair: 'chair', table: 'table',
  bed: 'bed', bookshelf: 'bookshelf', sofa: 'sofa', marble_bust: 'marble_bust', lion_head: 'lion_head', cat_statue: 'cat_statue', horse_statue: 'horse_statue',
  // Made here (`scripts/figures/own`)
  van: 'van', sports_car: 'sports_car', scooter: 'scooter', sportbike: 'sportbike',
  posable_cat: 'cat', car: 'car', school_bag: 'school_bag', umbrella: 'umbrella',
};

/** A joint of a prop or mannequin finger: where it is, which way it points at rest, and optional natural rest curl (deg) */
export interface PropJoint { name: string; parent: number; pos: [number, number, number]; quat: [number, number, number, number]; restCurl?: number }

export interface FigureAsset {
  height: number;
  /** Characters: joint positions in the T-pose, in `ORDER` */
  joints: THREE.Vector3[];
  /** Characters: optional 30 finger joints (15 left + 15 right, parent indices into 0..48) */
  fingers: PropJoint[];
  /** Props with moving parts */
  parts: PropJoint[];
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  skinIndex: Uint8Array;
  skinWeight: Uint8Array;
  triangles: Uint16Array;
  /** The model's own colours, and the same picture faded to pale clay, face still drawn */
  texture: HTMLCanvasElement | null;
  pbr: HTMLCanvasElement | null;
  clay: HTMLCanvasElement | null;
  /** What is drawn on the model (eyes, seams, trimmings) as lines, for the line-art style */
  lines: HTMLCanvasElement | null;
  /** Rounded all over: its line art is an outline and the drawn lines, not the edges between its triangles */
  soft?: boolean;
}

/** Joint order inside the files */
const ORDER: MannequinJoint[] = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'forearmL', 'handL', 'shoulderR', 'upperArmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
];
const PARENT: Record<MannequinJoint, MannequinJoint | null> = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  shoulderL: 'chest', upperArmL: 'shoulderL', forearmL: 'upperArmL', handL: 'forearmL',
  shoulderR: 'chest', upperArmR: 'shoulderR', forearmR: 'upperArmR', handR: 'forearmR',
  thighL: 'hips', shinL: 'thighL', footL: 'shinL', thighR: 'hips', shinR: 'thighR', footR: 'shinR',
};
/** Arms at rest hang a little away from the body, so sleeves clear it */
const ARM_DROP = 80 * (Math.PI / 180);

export function parseFigure(buffer: ArrayBuffer) {
  const headLength = new Uint32Array(buffer, 0, 1)[0];
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength)));
  if (head.v !== 1 || !Array.isArray(head.joints) || (head.joints.length && head.joints.length !== ORDER.length)) throw new Error('unknown figure file');
  const n = head.verts as number;
  let at = 4 + headLength;
  const p = new Int16Array(buffer, at, n * 4); at += n * 8;
  const q = new Int8Array(buffer, at, n * 4); at += n * 4;
  const u = new Uint16Array(buffer, at, n * 2); at += n * 4;
  const skinIndex = new Uint8Array(buffer, at, n * 4); at += n * 4;
  const skinWeight = new Uint8Array(buffer, at, n * 4); at += n * 4;
  const triangles = new Uint16Array(buffer, at, head.tris * 3); at += (head.tris * 3 + (head.tris % 2)) * 2;
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) { positions[i * 3 + k] = p[i * 4 + k] * head.scale; normals[i * 3 + k] = q[i * 4 + k] / 127; }
    uvs[i * 2] = u[i * 2] / 65535;
    uvs[i * 2 + 1] = 1 - u[i * 2 + 1] / 65535; // the app's textures have v up
  }
  const image = new Uint8Array(buffer, at, head.image as number);
  const pbrLen = typeof head.pbrImage === 'number' ? head.pbrImage : 0;
  return {
    height: head.height as number,
    parts: (head.parts ?? []) as PropJoint[],
    fingers: (head.fingers ?? []) as PropJoint[],
    /** How much of the picture the clay look hides; props have no line picture (their edges are drawn) */
    fade: (head.fade ?? 0.72) as number,
    printed: head.printed !== false,
    soft: head.soft === true,
    joints: (head.joints as number[][]).map((j) => new THREE.Vector3(j[0], j[1], j[2])),
    positions, normals, uvs, skinIndex, skinWeight, triangles,
    image,
    pbrImage: pbrLen ? new Uint8Array(buffer, at + image.length, pbrLen) : new Uint8Array(0),
    details: head.details as Array<[number, number, number, number]>,
  };
}

function clayPicture(source: HTMLCanvasElement, details: Array<[number, number, number, number]>, fade: number) {
  const c = document.createElement('canvas');
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext('2d')!;
  // Nearly white, with just enough of the drawing left to tell clothes from skin
  ctx.filter = 'grayscale(1)';
  ctx.drawImage(source, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = `rgba(255,255,255,${fade})`;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'grayscale(1) contrast(0.9)';
  for (const [x, y, w, h] of details) {
    ctx.clearRect(x, y, w, h);
    ctx.drawImage(source, x, y, w, h, x, y, w, h);
  }
  return c;
}

function linePicture(source: HTMLCanvasElement, details: Array<[number, number, number, number]>) {
  const size = Math.min(1024, source.width);
  const k = size / source.width;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, size, size);
  const px = ctx.getImageData(0, 0, size, size);
  const light = new Float32Array(size * size), solid = new Uint8Array(size * size);
  for (let i = 0; i < light.length; i++) {
    light[i] = (px.data[i * 4] * 0.3 + px.data[i * 4 + 1] * 0.59 + px.data[i * 4 + 2] * 0.11) / 255;
    solid[i] = px.data[i * 4 + 3] > 120 ? 1 : 0;
  }
  const face = new Uint8Array(size * size);
  for (const [x, y, w, h] of details) {
    for (let v = Math.ceil(y * k); v < Math.floor((y + h) * k); v++) face.fill(1, v * size + Math.ceil(x * k), v * size + Math.floor((x + w) * k));
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    let ink = 0;
    if (!solid[i] || x < 1 || y < 1 || x > size - 2 || y > size - 2) ink = 0;
    else if (face[i]) ink = Math.min(1, Math.max(0, (0.62 - light[i]) * 2.4)); // lashes, brows and pupils as they are
    else if (solid[i - 1] && solid[i + 1] && solid[i - size] && solid[i + size]) {
      ink = Math.min(1, Math.max(0, (Math.hypot(light[i + 1] - light[i - 1], light[i + size] - light[i - size]) - 0.14) * 5));
    }
    px.data[i * 4] = px.data[i * 4 + 1] = px.data[i * 4 + 2] = 255;
    px.data[i * 4 + 3] = ink * 255;
  }
  ctx.putImageData(px, 0, 0);
  return c;
}

const loaded = new Map<string, FigureAsset>();
const loading = new Map<string, Promise<FigureAsset | null>>();

async function decodePicture(image: Uint8Array) {
  if (!image.length) return null;
  const bitmap = await createImageBitmap(new Blob([image as BlobPart], { type: 'image/webp' }));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
}

async function load(file: string): Promise<FigureAsset | null> {
  try {
    const base = import.meta.env?.BASE_URL || './';
    const res = await fetch(`${base}figures/${file}.bin`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { image, pbrImage, details, fade, printed, ...rest } = parseFigure(await res.arrayBuffer());
    const [texture, pbr] = await Promise.all([decodePicture(image), decodePicture(pbrImage)]);
    const asset: FigureAsset = { ...rest, texture, pbr, clay: texture && clayPicture(texture, details, fade), lines: texture && printed ? linePicture(texture, details) : null };
    loaded.set(file, asset);
    return asset;
  } catch (err) {
    console.warn('[3D] figure not loaded, using the simple mannequin:', file, err);
    loading.delete(file); // try again the next time one is built
    return null;
  }
}

/** The model file behind an object, if it has one */
export function modelFileOf(o: { kind: string; prop?: PropKind; modelled?: boolean; mannequinPreset?: MannequinPresetId }): string | null {
  if (o.kind === 'mannequin') return FIGURES[o.mannequinPreset ?? 'block_figure']?.file ?? null;
  if (o.kind !== 'prop' || !o.prop || (REMODELLED.includes(o.prop) && !o.modelled)) return null;
  if (o.prop === 'umbrella') return null;
  if (o.modelled === true && (o.prop === 'laptop' || o.prop === 'school_desk')) return null;
  return PROP_MODELS[o.prop] ?? null;
}

/** Whether an object has colours of its own to switch back to */
export function hasOwnColours(o: { kind: string; prop?: PropKind; modelled?: boolean; mannequinPreset?: MannequinPresetId }): boolean {
  if (o.kind === 'prop' && (o.modelled === true ||
    ['book_hardcover', 'book_paperback', 'book_open', 'desk_lamp', 'drawer_cabinet'].includes(o.prop ?? ''))) return true;
  return modelFileOf(o) !== null && o.prop !== 'hand_15joint' && !(o.kind === 'mannequin' && FIGURES[o.mannequinPreset ?? 'block_figure']?.clay);
}

/** Small picture of a body or prop for the library */
export const thumbnailOf = (id: string) => `${import.meta.env?.BASE_URL ?? './'}figures/thumbs/${id}.webp`;

export const getAsset = (file: string): FigureAsset | null => loaded.get(file) ?? null;

/** Returns per-finger natural rest curl angles (degrees, keyed by base joint name e.g. 'index2') for a loaded mannequin preset. */
export function fingerRestCurlsOf(preset: MannequinPresetId | undefined): Record<string, number> | undefined {
  if (!preset) return undefined;
  const file = FIGURES[preset]?.file;
  const asset = file ? loaded.get(file) : null;
  if (!asset?.fingers?.length) return undefined;
  const out: Record<string, number> = {};
  for (let i = 0; i < Math.min(15, asset.fingers.length); i++) {
    const f = asset.fingers[i];
    if (typeof f.restCurl === 'number' && Number.isFinite(f.restCurl)) {
      out[f.name.replace(/[LR]$/, '')] = f.restCurl;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function requestAsset(file: string): Promise<FigureAsset | null> {
  let job = loading.get(file);
  if (!job) loading.set(file, (job = load(file)));
  return job;
}

export interface FigureSkin {
  mesh: THREE.Mesh;
  /** Reshapes the skin to where the joints are now (their world matrices must be current) */
  updateSkin: () => void;
}

/** Restore bind orientation before applying an intrinsic XYZ delta in the digit's own frame. */
export function applyFigureFingerPose(joints: FigureBody['fingerJoints'], pose?: MannequinFingerPose) {
  const angles = new THREE.Euler();
  const qDelta = new THREE.Quaternion();
  const deg = Math.PI / 180;
  for (const [name, { group, restQuat }] of joints) {
    const delta = pose?.[name as keyof MannequinFingerPose];
    group.quaternion.copy(restQuat);
    if (delta) {
      angles.set(delta[0] * deg, delta[1] * deg, delta[2] * deg, 'XYZ');
      group.quaternion.multiply(qDelta.setFromEuler(angles));
    }
  }
}

export interface FigureBody extends FigureSkin {
  body: THREE.Group;
  joints: Map<MannequinJoint, THREE.Group>;
  fingerJoints: Map<string, { group: THREE.Group; restQuat: THREE.Quaternion }>;
}

/** The joint that moves most of the triangle a ray hit */
export function jointAtHit(hit: THREE.Intersection | undefined): MannequinJoint | undefined {
  const skin = hit?.object.userData.jointOfVertex as Uint8Array | undefined;
  if (skin && hit?.face) {
    const idx = skin[hit.face.a];
    if (idx >= 19 && idx < 34) return 'handL';
    if (idx >= 34 && idx < 49) return 'handR';
    return ORDER[idx];
  }
  return hit?.object.userData.joint as MannequinJoint | undefined;
}

export function buildFigureBody(
  preset: MannequinPresetId,
  asset: FigureAsset,
  override: Partial<MannequinBodyShape> | undefined,
  material: THREE.Material,
): FigureBody {
  const spec = FIGURES[preset]!;
  const shape = resolveBodyShape(override);
  const legs = (spec.legs ?? 1) * shape.height;
  const torso = (spec.torso ?? 1) * shape.height;
  const arms = (spec.arms ?? 1) * shape.height;
  const limb = (spec.limbs ?? 1) * shape.limbThickness;
  const head = (spec.head ?? 1) * shape.headScale;
  const depth = (width: number) => 0.5 + 0.5 * width;

  // How far each joint sits from its parent, and how much the flesh around it grows (T-pose: arms along x)
  const reach: Record<string, [number, number, number]> = {
    hips: [1, legs, 1], spine: [1, torso, 1], chest: [1, torso, 1], neck: [1, torso, 1], head: [1, torso, 1],
    shoulder: [shape.shoulderWidth, torso, 1], upperArm: [shape.shoulderWidth, 1, 1], forearm: [arms, 1, 1], hand: [arms, 1, 1],
    thigh: [shape.hipWidth, 1, 1], shin: [1, legs, 1], foot: [1, legs, 1],
  };
  const grow: Record<string, [number, number, number]> = {
    hips: [shape.hipWidth, torso, depth(shape.hipWidth)],
    spine: [shape.waistWidth, torso, depth(shape.waistWidth)],
    chest: [shape.shoulderWidth, torso, shape.chestDepth],
    neck: [limb, torso, limb], head: [head, head, head],
    shoulder: [shape.shoulderWidth, torso, limb], upperArm: [arms, limb, limb], forearm: [arms, limb, limb], hand: [arms, arms, arms],
    thigh: [limb, legs, limb], shin: [limb, legs, limb], foot: [limb, limb, limb],
  };
  const part = (j: MannequinJoint) => j.replace(/[LR]$/, '');
  const from = asset.joints;
  const to: THREE.Vector3[] = [];
  ORDER.forEach((j, i) => {
    const parent = PARENT[j];
    const r = new THREE.Vector3(...reach[part(j)]);
    if (!parent) { to.push(from[i].clone().multiply(r)); return; }
    const pi = ORDER.indexOf(parent);
    to.push(from[i].clone().sub(from[pi]).multiply(r).add(to[pi]));
  });
  const sizes = ORDER.map((j) => grow[part(j)]);

  // Scale finger rest positions with the same arm/hand proportion transform as their parent hand
  const fingerCount = asset.fingers.length;
  const fingerFrom: THREE.Vector3[] = [];
  const fingerTo: THREE.Vector3[] = [];
  const fingerGrow: [number, number, number][] = [];
  for (let fi = 0; fi < fingerCount; fi++) {
    const fp = asset.fingers[fi];
    const handIdx = fi < 15 ? 8 : 12; // handL = 8, handR = 12
    const fPos = new THREE.Vector3(...fp.pos);
    const g = sizes[handIdx];
    const tPos = fPos.clone().sub(from[handIdx]).multiply(new THREE.Vector3(g[0], g[1], g[2])).add(to[handIdx]);
    fingerFrom.push(fPos);
    fingerTo.push(tPos);
    fingerGrow.push(g);
  }

  const n = asset.positions.length / 3;
  const bind = new Float32Array(n * 3);
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < n; i++) {
    let x = 0, y = 0, z = 0;
    const px = asset.positions[i * 3], py = asset.positions[i * 3 + 1], pz = asset.positions[i * 3 + 2];
    for (let s = 0; s < 4; s++) {
      const w = asset.skinWeight[i * 4 + s] / 255;
      if (!w) continue;
      const j = asset.skinIndex[i * 4 + s];
      const f = j < ORDER.length ? from[j] : fingerFrom[j - ORDER.length];
      const t = j < ORDER.length ? to[j] : fingerTo[j - ORDER.length];
      const g = j < ORDER.length ? sizes[j] : fingerGrow[j - ORDER.length];
      if (!f || !t || !g) continue;
      x += w * (t.x + (px - f.x) * g[0]); y += w * (t.y + (py - f.y) * g[1]); z += w * (t.z + (pz - f.z) * g[2]);
    }
    bind[i * 3] = x; bind[i * 3 + 1] = y; bind[i * 3 + 2] = z;
    low = Math.min(low, y); high = Math.max(high, y);
  }
  // Preset size (hair and ears included); the height slider then makes the figure taller or shorter
  const size = (spec.height * shape.height) / Math.max(0.01, high - low);
  for (let i = 0; i < bind.length; i++) bind[i] *= size;
  for (const t of to) t.multiplyScalar(size);
  for (const t of fingerTo) t.multiplyScalar(size);

  const body = new THREE.Group();
  body.name = 'body';
  const joints = new Map<MannequinJoint, THREE.Group>();
  const unbind: THREE.Matrix4[] = [];
  const turn = ORDER.map((j) => {
    const arm = /^(upperArm|forearm|hand)/.test(j);
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), arm ? (j.endsWith('L') ? ARM_DROP : -ARM_DROP) : 0);
  });
  ORDER.forEach((j, i) => {
    const group = new THREE.Group();
    group.name = j;
    group.userData.joint = j;
    const parent = PARENT[j];
    const pi = parent ? ORDER.indexOf(parent) : -1;
    if (parent) group.position.copy(to[i]).sub(to[pi]).applyQuaternion(turn[pi].clone().invert());
    else group.position.copy(to[i]);
    (parent ? joints.get(parent)! : body).add(group);
    joints.set(j, group);
    unbind.push(new THREE.Matrix4().compose(to[i], turn[i], new THREE.Vector3(1, 1, 1)).invert());
  });

  const allPivots: THREE.Group[] = ORDER.map((j) => joints.get(j)!);
  const fingerJoints = new Map<string, { group: THREE.Group; restQuat: THREE.Quaternion }>();
  for (let fi = 0; fi < fingerCount; fi++) {
    const fp = asset.fingers[fi];
    const pivot = new THREE.Group();
    pivot.name = fp.name;
    pivot.userData.subJoint = fp.name;
    pivot.userData.fingerSide = fi < 15 ? 'L' : 'R';
    const worldM = new THREE.Matrix4().compose(fingerTo[fi], new THREE.Quaternion(...fp.quat).normalize(), new THREE.Vector3(1, 1, 1));
    unbind.push(worldM.clone().invert());
    const localM = worldM.clone().premultiply(unbind[fp.parent]);
    localM.decompose(pivot.position, pivot.quaternion, pivot.scale);
    pivot.quaternion.normalize();
    allPivots[fp.parent].add(pivot);
    allPivots.push(pivot);
    fingerJoints.set(fp.name, { group: pivot, restQuat: pivot.quaternion.clone() });
  }

  const skin = makeSkin(asset, bind, allPivots, unbind, body, material);
  const main = new Uint8Array(n);
  for (let i = 0; i < n; i++) main[i] = asset.skinIndex[i * 4]; // weights are stored strongest first
  skin.mesh.userData.jointOfVertex = main;
  return { body, joints, fingerJoints, ...skin };
}

/** A prop's model; its moving parts (if any) come back as named pivots */
export function buildPropModel(asset: FigureAsset, material: THREE.Material): FigureSkin & { group: THREE.Group; subJoints: Map<string, THREE.Group> } {
  const group = new THREE.Group();
  const pivots: THREE.Group[] = [];
  const unbind: THREE.Matrix4[] = [];
  const subJoints = new Map<string, THREE.Group>();
  for (const part of asset.parts) {
    const pivot = new THREE.Group();
    pivot.name = part.name;
    const at = new THREE.Matrix4().compose(new THREE.Vector3(...part.pos), new THREE.Quaternion(...part.quat), new THREE.Vector3(1, 1, 1));
    unbind.push(at.clone().invert());
    if (part.parent >= 0) at.premultiply(unbind[part.parent]);
    at.decompose(pivot.position, pivot.quaternion, pivot.scale);
    (part.parent >= 0 ? pivots[part.parent] : group).add(pivot);
    pivots.push(pivot);
    if (part.parent >= 0) {
      pivot.userData.subJoint = part.name;
      subJoints.set(part.name, pivot);
    }
  }
  const skin = makeSkin(asset, asset.positions, pivots, unbind, group, material);
  if (pivots.length === 0 && !asset.soft) skin.mesh.userData.hardEdges = true;
  return { group, subJoints, ...skin };
}

function makeSkin(asset: FigureAsset, bind: Float32Array, pivots: THREE.Group[], unbind: THREE.Matrix4[], body: THREE.Group, material: THREE.Material): FigureSkin {
  const n = bind.length / 3;
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(bind.slice(), 3).setUsage(THREE.DynamicDrawUsage);
  const normal = new THREE.BufferAttribute(asset.normals.slice(), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', normal);
  geometry.setAttribute('uv', new THREE.BufferAttribute(asset.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(asset.triangles, 1));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.figure = true;
  body.add(mesh);

  const toBody = new THREE.Matrix4();
  const m = new THREE.Matrix4();
  const bones = new Float32Array(pivots.length * 12);
  const updateSkin = () => {
    if (!pivots.length) return;
    toBody.copy(body.matrixWorld).invert();
    pivots.forEach((pivot, i) => {
      const e = m.multiplyMatrices(toBody, pivot.matrixWorld).multiply(unbind[i]).elements;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) bones[i * 12 + c * 3 + r] = e[c * 4 + r];
    });
    const P = position.array as Float32Array, N = normal.array as Float32Array;
    const { normals, skinIndex, skinWeight } = asset;
    for (let i = 0; i < n; i++) {
      const a = i * 3, x = bind[a], y = bind[a + 1], z = bind[a + 2], nx = normals[a], ny = normals[a + 1], nz = normals[a + 2];
      let X = 0, Y = 0, Z = 0, U = 0, V = 0, W = 0;
      for (let s = i * 4, end = s + 4; s < end; s++) {
        const w = skinWeight[s] / 255;
        if (w === 0) break;
        const b = skinIndex[s] * 12;
        X += w * (bones[b] * x + bones[b + 3] * y + bones[b + 6] * z + bones[b + 9]);
        Y += w * (bones[b + 1] * x + bones[b + 4] * y + bones[b + 7] * z + bones[b + 10]);
        Z += w * (bones[b + 2] * x + bones[b + 5] * y + bones[b + 8] * z + bones[b + 11]);
        U += w * (bones[b] * nx + bones[b + 3] * ny + bones[b + 6] * nz);
        V += w * (bones[b + 1] * nx + bones[b + 4] * ny + bones[b + 7] * nz);
        W += w * (bones[b + 2] * nx + bones[b + 5] * ny + bones[b + 8] * nz);
      }
      P[a] = X; P[a + 1] = Y; P[a + 2] = Z;
      N[a] = U; N[a + 1] = V; N[a + 2] = W;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
  };
  return { mesh, updateSkin };
}

if (ORDER.length !== MANNEQUIN_JOINTS.length) throw new Error('figure joints do not match the mannequin');
