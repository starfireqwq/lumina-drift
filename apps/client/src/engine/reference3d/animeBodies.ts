/**
 * Procedural CC0 1.0 Public Domain anime mannequins (10 body archetypes + parametric bodyShape),
 * Asaro planar head, standard anime head, 15-joint articulated hand, posable domestic cat,
 * and manga prop meshes.
 *
 * All mannequins share the exact 19-joint skeleton (`MANNEQUIN_JOINTS`) so every built-in
 * and user pose transfers cleanly across body types.
 *
 * License: CC0 1.0 Universal (Original procedural geometry authored for Lumina Drift).
 */
import * as THREE from 'three';
import {
  DEFAULT_BODY_SHAPE,
  MANNEQUIN_JOINTS,
  type MannequinBodyShape,
  type MannequinJoint,
  type MannequinPresetId,
} from './scene3d';
import { computeBoxFaceRect, computeGridTile, type UVRect } from './scene3dUvAtlas';

export interface BodyArchetypeSpec {
  id: MannequinPresetId;
  /** Approximate target standing height in metres (1m = 1 unit) */
  targetHeight: number;
  /** Approximate head-to-body ratio for UI info */
  headRatio: number;
  style: 'anime' | 'chibi' | 'block';
  /** Sculpted bust protrusion (0 = flat/masculine, 0.2..1.0 = feminine curves) */
  bustLevel: number;
  /** Sculpted pectoral & deltoid definition (0..1) */
  muscleLevel: number;
  /** Jaw taper sharpness (higher = softer/sharper anime chin) */
  chinTaper: number;
  headSize: [number, number, number];
  neckSize: [number, number]; // [radius, length]
  chestSize: [number, number, number];
  waistSize: [number, number, number];
  hipsSize: [number, number, number];
  shoulderSpan: number;
  upperArm: [number, number]; // [radius, length]
  forearm: [number, number];
  handLen: number;
  hipSpan: number;
  thigh: [number, number]; // [radius, length]
  shin: [number, number];
  footLen: number;
}

export const BODY_ARCHETYPES: Record<MannequinPresetId, BodyArchetypeSpec> = {
  anime_girl_standard: {
    id: 'anime_girl_standard',
    targetHeight: 1.58,
    headRatio: 6.5,
    style: 'anime',
    bustLevel: 0.55,
    muscleLevel: 0.1,
    chinTaper: 0.82,
    headSize: [0.175, 0.22, 0.195],
    neckSize: [0.038, 0.088],
    chestSize: [0.255, 0.22, 0.165],
    waistSize: [0.185, 0.165, 0.135],
    hipsSize: [0.28, 0.165, 0.185],
    shoulderSpan: 0.155,
    upperArm: [0.036, 0.265],
    forearm: [0.030, 0.24],
    handLen: 0.15,
    hipSpan: 0.082,
    thigh: [0.064, 0.415],
    shin: [0.044, 0.40],
    footLen: 0.215,
  },
  anime_girl_petite: {
    id: 'anime_girl_petite',
    targetHeight: 1.38,
    headRatio: 5.2,
    style: 'anime',
    bustLevel: 0.2,
    muscleLevel: 0.05,
    chinTaper: 0.72,
    headSize: [0.185, 0.228, 0.20],
    neckSize: [0.034, 0.072],
    chestSize: [0.22, 0.185, 0.142],
    waistSize: [0.175, 0.14, 0.128],
    hipsSize: [0.235, 0.14, 0.16],
    shoulderSpan: 0.132,
    upperArm: [0.032, 0.22],
    forearm: [0.027, 0.20],
    handLen: 0.132,
    hipSpan: 0.068,
    thigh: [0.054, 0.34],
    shin: [0.038, 0.33],
    footLen: 0.185,
  },
  anime_girl_tall: {
    id: 'anime_girl_tall',
    targetHeight: 1.74,
    headRatio: 7.5,
    style: 'anime',
    bustLevel: 0.62,
    muscleLevel: 0.15,
    chinTaper: 0.88,
    headSize: [0.172, 0.22, 0.192],
    neckSize: [0.038, 0.10],
    chestSize: [0.272, 0.24, 0.175],
    waistSize: [0.192, 0.185, 0.14],
    hipsSize: [0.295, 0.175, 0.195],
    shoulderSpan: 0.168,
    upperArm: [0.037, 0.295],
    forearm: [0.031, 0.27],
    handLen: 0.165,
    hipSpan: 0.088,
    thigh: [0.067, 0.475],
    shin: [0.045, 0.465],
    footLen: 0.232,
  },
  anime_girl_curvy: {
    id: 'anime_girl_curvy',
    targetHeight: 1.62,
    headRatio: 6.5,
    style: 'anime',
    bustLevel: 1.0,
    muscleLevel: 0.08,
    chinTaper: 0.80,
    headSize: [0.176, 0.222, 0.196],
    neckSize: [0.039, 0.088],
    chestSize: [0.275, 0.23, 0.185],
    waistSize: [0.18, 0.165, 0.138],
    hipsSize: [0.325, 0.185, 0.22],
    shoulderSpan: 0.158,
    upperArm: [0.041, 0.27],
    forearm: [0.034, 0.245],
    handLen: 0.152,
    hipSpan: 0.095,
    thigh: [0.076, 0.425],
    shin: [0.048, 0.405],
    footLen: 0.22,
  },
  anime_boy_standard: {
    id: 'anime_boy_standard',
    targetHeight: 1.72,
    headRatio: 7.0,
    style: 'anime',
    bustLevel: 0,
    muscleLevel: 0.35,
    chinTaper: 0.68,
    headSize: [0.182, 0.23, 0.202],
    neckSize: [0.048, 0.095],
    chestSize: [0.32, 0.255, 0.19],
    waistSize: [0.245, 0.185, 0.165],
    hipsSize: [0.285, 0.17, 0.18],
    shoulderSpan: 0.192,
    upperArm: [0.045, 0.295],
    forearm: [0.038, 0.27],
    handLen: 0.172,
    hipSpan: 0.088,
    thigh: [0.072, 0.445],
    shin: [0.052, 0.435],
    footLen: 0.25,
  },
  anime_boy_lean: {
    id: 'anime_boy_lean',
    targetHeight: 1.70,
    headRatio: 7.2,
    style: 'anime',
    bustLevel: 0,
    muscleLevel: 0.18,
    chinTaper: 0.78,
    headSize: [0.176, 0.225, 0.195],
    neckSize: [0.042, 0.10],
    chestSize: [0.285, 0.245, 0.172],
    waistSize: [0.215, 0.185, 0.148],
    hipsSize: [0.26, 0.165, 0.168],
    shoulderSpan: 0.172,
    upperArm: [0.038, 0.292],
    forearm: [0.032, 0.268],
    handLen: 0.168,
    hipSpan: 0.080,
    thigh: [0.062, 0.445],
    shin: [0.045, 0.435],
    footLen: 0.242,
  },
  anime_boy_athletic: {
    id: 'anime_boy_athletic',
    targetHeight: 1.84,
    headRatio: 7.6,
    style: 'anime',
    bustLevel: 0,
    muscleLevel: 0.95,
    chinTaper: 0.52,
    headSize: [0.188, 0.236, 0.208],
    neckSize: [0.058, 0.095],
    chestSize: [0.40, 0.285, 0.235],
    waistSize: [0.285, 0.195, 0.19],
    hipsSize: [0.33, 0.185, 0.21],
    shoulderSpan: 0.235,
    upperArm: [0.060, 0.32],
    forearm: [0.049, 0.29],
    handLen: 0.185,
    hipSpan: 0.102,
    thigh: [0.088, 0.47],
    shin: [0.062, 0.46],
    footLen: 0.27,
  },
  anime_chibi_2head: {
    id: 'anime_chibi_2head',
    targetHeight: 0.92,
    headRatio: 2.3,
    style: 'chibi',
    bustLevel: 0,
    muscleLevel: 0,
    chinTaper: 0.45,
    headSize: [0.31, 0.32, 0.295],
    neckSize: [0.045, 0.035],
    chestSize: [0.19, 0.135, 0.145],
    waistSize: [0.175, 0.09, 0.138],
    hipsSize: [0.205, 0.11, 0.155],
    shoulderSpan: 0.112,
    upperArm: [0.038, 0.12],
    forearm: [0.035, 0.105],
    handLen: 0.075,
    hipSpan: 0.058,
    thigh: [0.052, 0.14],
    shin: [0.044, 0.13],
    footLen: 0.125,
  },
  anime_chibi_3head: {
    id: 'anime_chibi_3head',
    targetHeight: 1.08,
    headRatio: 3.2,
    style: 'chibi',
    bustLevel: 0.15,
    muscleLevel: 0,
    chinTaper: 0.62,
    headSize: [0.27, 0.29, 0.26],
    neckSize: [0.042, 0.048],
    chestSize: [0.205, 0.16, 0.145],
    waistSize: [0.165, 0.115, 0.128],
    hipsSize: [0.22, 0.125, 0.155],
    shoulderSpan: 0.122,
    upperArm: [0.035, 0.165],
    forearm: [0.030, 0.148],
    handLen: 0.095,
    hipSpan: 0.064,
    thigh: [0.054, 0.215],
    shin: [0.042, 0.205],
    footLen: 0.155,
  },
  block_figure: {
    id: 'block_figure',
    targetHeight: 1.72,
    headRatio: 7.0,
    style: 'block',
    bustLevel: 0,
    muscleLevel: 0,
    chinTaper: 0,
    headSize: [0.20, 0.24, 0.22],
    neckSize: [0.045, 0.10],
    chestSize: [0.36, 0.27, 0.21],
    waistSize: [0.28, 0.20, 0.17],
    hipsSize: [0.32, 0.18, 0.20],
    shoulderSpan: 0.17,
    upperArm: [0.045, 0.30],
    forearm: [0.040, 0.27],
    handLen: 0.17,
    hipSpan: 0.095,
    thigh: [0.072, 0.44],
    shin: [0.056, 0.42],
    footLen: 0.25,
  },
};

export function resolveBodyShape(override?: Partial<MannequinBodyShape>): MannequinBodyShape {
  if (!override) return DEFAULT_BODY_SHAPE;
  return {
    height: override.height ?? 1,
    headScale: override.headScale ?? 1,
    shoulderWidth: override.shoulderWidth ?? 1,
    chestDepth: override.chestDepth ?? 1,
    waistWidth: override.waistWidth ?? 1,
    hipWidth: override.hipWidth ?? 1,
    limbThickness: override.limbThickness ?? 1,
  };
}

// ---------------------------------------------------------------- Geometry helpers

function applyUVTile(geom: THREE.BufferGeometry, tile: UVRect): THREE.BufferGeometry {
  const uv = geom.getAttribute('uv');
  if (!uv) return geom;
  const [u0, v0, u1, v1] = tile;
  const uw = u1 - u0;
  const vh = v1 - v0;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * uw, v0 + uv.getY(i) * vh);
  }
  uv.needsUpdate = true;
  return geom;
}

function createUnwrappedBox(tile: UVRect): THREE.BoxGeometry {
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const uv = geom.getAttribute('uv');
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      const faceIdx = Math.floor(i / 4);
      const [u0, v0, u1, v1] = computeBoxFaceRect(tile, faceIdx);
      uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
    uv.needsUpdate = true;
  }
  return geom;
}

/** Smooth tapered limb segment (Y from 0 down to -length) with organic muscle contour */
function createTaperedLimbGeometry(
  topR: number,
  midR: number,
  botR: number,
  length: number,
  tile: UVRect,
): THREE.BufferGeometry {
  const pts = [
    new THREE.Vector2(0.001, 0.012),
    new THREE.Vector2(topR * 0.82, 0.004),
    new THREE.Vector2(topR, -length * 0.08),
    new THREE.Vector2(midR, -length * 0.36),
    new THREE.Vector2((midR + botR) * 0.5, -length * 0.72),
    new THREE.Vector2(botR, -length * 0.96),
    new THREE.Vector2(botR * 0.78, -length),
    new THREE.Vector2(0.001, -length - 0.008),
  ];
  const geom = new THREE.LatheGeometry(pts, 18);
  geom.computeVertexNormals();
  return applyUVTile(geom, tile);
}

/** Sculpted oval torso section (Y from 0 up to height) */
function createTorsoSectionGeometry(
  botRx: number,
  botRz: number,
  topRx: number,
  topRz: number,
  height: number,
  tile: UVRect,
): THREE.BufferGeometry {
  const geom = new THREE.CylinderGeometry(1, 1, height, 20, 4, false);
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = (y + height * 0.5) / Math.max(1e-4, height); // 0 at bottom, 1 at top
    // Smooth S-curve taper
    const s = t * t * (3 - 2 * t);
    const rx = botRx + (topRx - botRx) * s;
    const rz = botRz + (topRz - botRz) * s;
    // Slight front rib/back contour flattening
    const zSculpt = z < 0 ? z * rz * 0.92 : z * rz;
    pos.setXYZ(i, x * rx, y + height * 0.5, zSculpt);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return applyUVTile(geom, tile);
}

/** Sculpted anime cranium + tapered jaw + subtle eye socket depression & nose ridge */
function createAnimeHeadGeometry(
  rx: number,
  ry: number,
  rz: number,
  chinTaper: number,
  tile: UVRect,
): THREE.BufferGeometry {
  const geom = new THREE.SphereGeometry(1, 24, 18);
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Lower half tapers into an anime V-line chin (stronger for female/lean, softer for chibi/athletic)
    if (y < 0) {
      const below = -y; // 0..1
      const taperX = 1 - chinTaper * 0.48 * Math.pow(below, 1.35);
      const taperZ = 1 - chinTaper * 0.34 * Math.pow(below, 1.5);
      x *= taperX;
      z *= taperZ;
      // Gently pull chin slightly forward and down
      if (z > 0.15 && below > 0.45) {
        z += 0.08 * chinTaper * (below - 0.45);
      }
    } else {
      // Back of cranium gently fuller
      if (z < 0) z *= 1.06;
    }

    // Subtle facial plane flattening on the front
    if (z > 0.55) {
      z = 0.55 + (z - 0.55) * 0.78;
    }

    // Subtle eye socket indentations around y in [-0.1, 0.16], |x| in [0.18, 0.55]
    if (z > 0.4 && y > -0.14 && y < 0.18) {
      const ax = Math.abs(x);
      const eyeD = Math.hypot((ax - 0.36) / 0.22, (y - 0.02) / 0.16);
      if (eyeD < 1) {
        z -= 0.065 * (1 - eyeD * eyeD);
      }
    }

    // Delicate anime nose bridge along x ≈ 0, y in [-0.28, 0.04], z > 0.5
    if (z > 0.5 && Math.abs(x) < 0.12 && y > -0.32 && y < 0.08) {
      const nx = 1 - Math.abs(x) / 0.12;
      const ny = 1 - Math.abs((y + 0.14) / 0.2);
      if (ny > 0) z += 0.11 * nx * nx * ny;
    }

    pos.setXYZ(i, x * rx, (y + 1) * ry * 0.5, z * rz);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return applyUVTile(geom, tile);
}

/**
 * Classic Asaro Planar Head (CC0 procedural sculpture):
 * Asymmetric planar construction — simplified large lighting planes on viewer-right (-x),
 * detailed anatomical planes (brow, orbit, zygomatic arch, muzzle, jaw angle) on +x.
 */
export function buildAsaroHeadGroup(material: THREE.Material, tile: UVRect = [0, 0, 1, 1]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'asaro_head';

  // Build faceted planar base head from sculpted low-poly sphere converted to non-indexed flat planes
  const base = new THREE.SphereGeometry(1, 12, 9);
  const pos = base.getAttribute('position');
  const rx = 0.095;
  const ry = 0.125;
  const rz = 0.11;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Side planes (temples) flattened crisply
    if (Math.abs(x) > 0.72) x = Math.sign(x) * (0.72 + (Math.abs(x) - 0.72) * 0.35);

    // Lower jaw & chin wedge
    if (y < 0) {
      const below = -y;
      x *= 1 - 0.42 * Math.pow(below, 1.3);
      z *= 1 - 0.25 * Math.pow(below, 1.4);
      // Angular jaw corner around y = -0.55
      if (Math.abs(x) > 0.35 && y < -0.3 && y > -0.75) {
        x *= 1.08;
      }
    }

    // Brow ridge plane
    if (z > 0.35 && y > 0.12 && y < 0.36) {
      z += 0.12;
    }

    // Orbit recess (deeper on detailed +x side, cleaner single plane on -x side)
    if (z > 0.3 && y > -0.14 && y < 0.16 && Math.abs(x) > 0.14 && Math.abs(x) < 0.65) {
      z -= x >= 0 ? 0.14 : 0.09;
    }

    // Cheekbone / zygomatic plane (more sculpted on +x side)
    if (z > 0.15 && y > -0.32 && y < -0.04 && Math.abs(x) > 0.38) {
      const boost = x >= 0 ? 0.13 : 0.06;
      x += Math.sign(x) * boost;
      z += boost * 0.5;
    }

    // Muzzle / barrel of the mouth
    if (z > 0.35 && y > -0.62 && y < -0.22 && Math.abs(x) < 0.42) {
      z += 0.11 * (1 - Math.abs(x) / 0.45);
    }

    // Back of skull
    if (z < -0.2 && y > 0) z *= 1.08;

    pos.setXYZ(i, x * rx, (y + 1.0) * ry + 0.08, z * rz);
  }
  pos.needsUpdate = true;
  const faceted = base.toNonIndexed();
  faceted.computeVertexNormals();
  applyUVTile(faceted, tile);
  const headMesh = new THREE.Mesh(faceted, material);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  group.add(headMesh);

  // Planar nose wedge (crisp 3-plane bridge + underside)
  const noseGeom = new THREE.ConeGeometry(0.022, 0.068, 4);
  noseGeom.rotateY(Math.PI / 4);
  const noseFlat = noseGeom.toNonIndexed();
  noseFlat.computeVertexNormals();
  const nose = new THREE.Mesh(noseFlat, material);
  nose.scale.set(0.85, 1, 1.15);
  nose.position.set(0, 0.195, 0.108);
  nose.rotation.x = 0.22;
  nose.castShadow = true;
  nose.receiveShadow = true;
  group.add(nose);

  // Sculpted planar ears (left/right)
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(createUnwrappedBox(tile), material);
    ear.scale.set(0.018, 0.058, 0.032);
    ear.position.set(s * 0.088, 0.19, -0.005);
    ear.rotation.z = s * -0.14;
    ear.castShadow = true;
    ear.receiveShadow = true;
    group.add(ear);
  }

  // Planar neck pedestal (classic sculpture bust cut)
  const neckGeom = new THREE.CylinderGeometry(0.044, 0.056, 0.10, 8).toNonIndexed();
  neckGeom.computeVertexNormals();
  const neck = new THREE.Mesh(neckGeom, material);
  neck.position.set(0, 0.05, -0.008);
  neck.castShadow = true;
  neck.receiveShadow = true;
  group.add(neck);

  // Pedestal collar
  const collarGeom = new THREE.CylinderGeometry(0.078, 0.092, 0.03, 8).toNonIndexed();
  collarGeom.computeVertexNormals();
  const collar = new THREE.Mesh(collarGeom, material);
  collar.position.set(0, 0.015, -0.006);
  collar.castShadow = true;
  collar.receiveShadow = true;
  group.add(collar);

  return group;
}

/** Standard Anime Head bust (with subtle face guideline relief + neck) */
export function buildAnimeHeadBustGroup(material: THREE.Material, tile: UVRect = [0, 0, 1, 1]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'anime_head';
  const headGeom = createAnimeHeadGeometry(0.095, 0.24, 0.105, 0.84, tile);
  const head = new THREE.Mesh(headGeom, material);
  head.position.set(0, 0.09, 0);
  head.castShadow = true;
  head.receiveShadow = true;
  group.add(head);

  // Subtle ears
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), material);
    ear.scale.set(0.55, 1.5, 0.85);
    ear.position.set(s * 0.092, 0.195, -0.006);
    ear.castShadow = true;
    ear.receiveShadow = true;
    group.add(ear);
  }

  // Slender neck + shoulder collar
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.046, 0.105, 16), material);
  neck.position.set(0, 0.052, -0.008);
  neck.castShadow = true;
  neck.receiveShadow = true;
  group.add(neck);

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.095, 0.025, 18), material);
  base.position.set(0, 0.012, -0.008);
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  return group;
}

/**
 * 15-joint articulated 5-finger hand model (wrist + 5 fingers × 3 phalanges).
 * Returns the group AND a map of `subJoint` name → pivot THREE.Group for direct posing.
 */
export function buildHand15JointGroup(material: THREE.Material): {
  group: THREE.Group;
  subJoints: Map<string, THREE.Group>;
} {
  const group = new THREE.Group();
  group.name = 'hand_15joint';
  const subJoints = new Map<string, THREE.Group>();

  // Wrist cuff
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.035, 0.06, 16), material);
  wrist.position.set(0, 0.03, 0);
  wrist.castShadow = true;
  wrist.receiveShadow = true;
  group.add(wrist);

  // Sculpted palm (metatarsal wedge)
  const palmGeom = new THREE.BoxGeometry(0.092, 0.098, 0.028, 2, 2, 1);
  const palm = new THREE.Mesh(palmGeom, material);
  palm.position.set(0, 0.108, 0);
  palm.castShadow = true;
  palm.receiveShadow = true;
  group.add(palm);

  // Thenar (thumb pad) muscle mound
  const pad = new THREE.Mesh(new THREE.SphereGeometry(0.024, 12, 10), material);
  pad.scale.set(0.85, 1.3, 0.72);
  pad.position.set(0.034, 0.088, 0.012);
  pad.castShadow = true;
  group.add(pad);

  const buildFinger = (
    prefix: string,
    basePos: [number, number, number],
    baseRot: [number, number, number],
    lens: [number, number, number],
    rads: [number, number, number],
  ) => {
    let parent: THREE.Object3D = group;
    for (let i = 0; i < 3; i++) {
      const jointName = `${prefix}${i + 1}`;
      const pivot = new THREE.Group();
      pivot.name = jointName;
      pivot.userData.subJoint = jointName;
      if (i === 0) {
        pivot.position.set(...basePos);
        pivot.rotation.set(...baseRot);
      } else {
        pivot.position.set(0, lens[i - 1], 0);
      }
      // Joint knuckle sphere
      const knuckle = new THREE.Mesh(new THREE.SphereGeometry(rads[i] * 1.06, 10, 8), material);
      knuckle.userData.subJoint = jointName;
      knuckle.castShadow = true;
      pivot.add(knuckle);

      // Phalanx bone segment going +Y
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(rads[i] * 0.88, rads[i], lens[i], 12), material);
      seg.position.set(0, lens[i] * 0.5, 0);
      seg.userData.subJoint = jointName;
      seg.castShadow = true;
      seg.receiveShadow = true;
      pivot.add(seg);

      if (i === 2) {
        // Rounded fingertip
        const tip = new THREE.Mesh(new THREE.SphereGeometry(rads[2] * 0.88, 10, 8), material);
        tip.position.set(0, lens[2], 0);
        tip.userData.subJoint = jointName;
        pivot.add(tip);
      }

      parent.add(pivot);
      subJoints.set(jointName, pivot);
      parent = pivot;
    }
  };

  // Thumb (+X side)
  buildFinger('thumb', [0.046, 0.085, 0.012], [0.15, -0.45, -0.58], [0.036, 0.030, 0.024], [0.0115, 0.010, 0.0085]);
  // Index, Middle, Ring, Pinky
  buildFinger('index', [0.033, 0.156, 0], [0, 0, -0.05], [0.044, 0.028, 0.022], [0.010, 0.0088, 0.0076]);
  buildFinger('middle', [0.011, 0.160, 0], [0, 0, 0], [0.048, 0.032, 0.024], [0.0102, 0.009, 0.0078]);
  buildFinger('ring', [-0.012, 0.156, 0], [0, 0, 0.04], [0.044, 0.029, 0.022], [0.0096, 0.0085, 0.0074]);
  buildFinger('pinky', [-0.034, 0.148, 0], [0, 0, 0.09], [0.035, 0.024, 0.019], [0.0084, 0.0074, 0.0064]);

  // Scale slightly larger (2.2x) so as a standalone study hand it is immediately comfortable to inspect/pose
  group.scale.setScalar(2.2);
  return { group, subJoints };
}

/**
 * Posable domestic cat model (spine, neck, head + ears, 4 articulated legs, 3-segment tail).
 */
export function buildPosableCatGroup(material: THREE.Material): {
  group: THREE.Group;
  subJoints: Map<string, THREE.Group>;
} {
  const group = new THREE.Group();
  group.name = 'posable_cat';
  const subJoints = new Map<string, THREE.Group>();

  // Rear haunches / pelvis root at y = 0.25m
  const haunch = new THREE.Mesh(new THREE.SphereGeometry(0.088, 16, 12), material);
  haunch.scale.set(0.88, 0.92, 1.25);
  haunch.position.set(0, 0.24, -0.11);
  haunch.castShadow = true;
  haunch.receiveShadow = true;
  group.add(haunch);

  // Spine pivot (extends forward +Z)
  const spine = new THREE.Group();
  spine.name = 'catSpine';
  spine.userData.subJoint = 'catSpine';
  spine.position.set(0, 0.245, -0.05);
  group.add(spine);
  subJoints.set('catSpine', spine);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.072, 0.22, 8, 16), material);
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, 0, 0.10);
  torso.userData.subJoint = 'catSpine';
  torso.castShadow = true;
  torso.receiveShadow = true;
  spine.add(torso);

  // Neck + Head
  const neck = new THREE.Group();
  neck.name = 'catNeck';
  neck.userData.subJoint = 'catNeck';
  neck.position.set(0, 0.04, 0.21);
  spine.add(neck);
  subJoints.set('catNeck', neck);

  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.048, 0.08, 14), material);
  neckMesh.position.set(0, 0.04, 0.015);
  neckMesh.rotation.x = 0.25;
  neckMesh.userData.subJoint = 'catNeck';
  neckMesh.castShadow = true;
  neck.add(neckMesh);

  const head = new THREE.Group();
  head.name = 'catHead';
  head.userData.subJoint = 'catHead';
  head.position.set(0, 0.085, 0.03);
  neck.add(head);
  subJoints.set('catHead', head);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.064, 16, 12), material);
  skull.scale.set(1.06, 0.94, 1.0);
  skull.position.set(0, 0.01, 0.02);
  skull.userData.subJoint = 'catHead';
  skull.castShadow = true;
  skull.receiveShadow = true;
  head.add(skull);

  const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 10), material);
  muzzle.scale.set(1.1, 0.78, 0.95);
  muzzle.position.set(0, -0.008, 0.075);
  muzzle.userData.subJoint = 'catHead';
  head.add(muzzle);

  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.056, 4), material);
    ear.position.set(s * 0.042, 0.066, 0.012);
    ear.rotation.z = s * -0.22;
    ear.rotation.y = s * 0.3;
    ear.userData.subJoint = 'catHead';
    ear.castShadow = true;
    head.add(ear);
  }

  // 4 Legs
  const makeLeg = (name: string, parent: THREE.Object3D, pos: [number, number, number]) => {
    const leg = new THREE.Group();
    leg.name = name;
    leg.userData.subJoint = name;
    leg.position.set(...pos);
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.16, 6, 12), material);
    upper.position.set(0, -0.10, 0);
    upper.userData.subJoint = name;
    upper.castShadow = true;
    upper.receiveShadow = true;
    leg.add(upper);
    const paw = new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 8), material);
    paw.scale.set(0.95, 0.6, 1.25);
    paw.position.set(0, -0.20, 0.015);
    paw.userData.subJoint = name;
    leg.add(paw);
    parent.add(leg);
    subJoints.set(name, leg);
  };

  makeLeg('catLegFL', spine, [0.052, -0.03, 0.175]);
  makeLeg('catLegFR', spine, [-0.052, -0.03, 0.175]);
  makeLeg('catLegBL', group, [0.054, 0.215, -0.13]);
  makeLeg('catLegBR', group, [-0.054, 0.215, -0.13]);

  // 3-segment articulated tail extending -Z
  let tailParent: THREE.Object3D = group;
  const tailLens = [0.11, 0.11, 0.10];
  for (let i = 0; i < 3; i++) {
    const name = `catTail${i + 1}`;
    const segPivot = new THREE.Group();
    segPivot.name = name;
    segPivot.userData.subJoint = name;
    if (i === 0) {
      segPivot.position.set(0, 0.27, -0.19);
      segPivot.rotation.x = 0.55;
    } else {
      segPivot.position.set(0, 0, -tailLens[i - 1]);
    }
    const seg = new THREE.Mesh(new THREE.CapsuleGeometry(0.015 - i * 0.002, tailLens[i], 6, 10), material);
    seg.rotation.x = Math.PI / 2;
    seg.position.set(0, 0, -tailLens[i] * 0.5);
    seg.userData.subJoint = name;
    seg.castShadow = true;
    segPivot.add(seg);
    tailParent.add(segPivot);
    subJoints.set(name, segPivot);
    tailParent = segPivot;
  }

  return { group, subJoints };
}

// ---------------------------------------------------------------- Unified 19-joint Mannequin Builder

export function buildAnimeMannequin(
  presetId: MannequinPresetId,
  bodyShapeOverride: Partial<MannequinBodyShape> | undefined,
  material: THREE.Material,
): { body: THREE.Group; joints: Map<MannequinJoint, THREE.Group> } {
  const spec = BODY_ARCHETYPES[presetId] ?? BODY_ARCHETYPES.anime_girl_standard;
  const shape = resolveBodyShape(bodyShapeOverride);

  const body = new THREE.Group();
  body.name = 'body';
  const joints = new Map<MannequinJoint, THREE.Group>();

  const totalParts = MANNEQUIN_JOINTS.length + 4;
  let partCursor = 0;
  const nextTile = () => computeGridTile(partCursor++, totalParts);

  const addMesh = (parent: THREE.Group, joint: MannequinJoint, geom: THREE.BufferGeometry, tile: UVRect) => {
    const mesh = new THREE.Mesh(geom, material);
    mesh.userData.joint = joint;
    mesh.userData.uvBoxTile = tile;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // Resolved parametric dimensions
  const hMul = shape.height;
  const headM = shape.headScale;
  const shM = shape.shoulderWidth;
  const chM = shape.chestDepth;
  const waM = shape.waistWidth;
  const hiM = shape.hipWidth;
  const lmM = shape.limbThickness;

  const thighLen = spec.thigh[1] * hMul;
  const shinLen = spec.shin[1] * hMul;
  const footH = Math.max(0.045, spec.footLen * 0.27);
  const hipsY = thighLen + shinLen + footH;

  const chestW = spec.chestSize[0] * shM;
  const chestH = spec.chestSize[1] * hMul;
  const chestD = spec.chestSize[2] * chM;
  const waistW = spec.waistSize[0] * waM;
  const waistH = spec.waistSize[1] * hMul;
  const waistD = spec.waistSize[2] * (0.5 + 0.5 * waM);
  const hipsW = spec.hipsSize[0] * hiM;
  const hipsH = spec.hipsSize[1] * hMul;
  const hipsD = spec.hipsSize[2] * (0.5 + 0.5 * hiM);

  const isBlock = spec.style === 'block';

  const makeJoint = (id: MannequinJoint, parent: MannequinJoint | null, at: [number, number, number]) => {
    const g = new THREE.Group();
    g.name = id;
    g.userData.joint = id;
    g.position.set(at[0], at[1], at[2]);
    joints.set(id, g);
    (parent ? joints.get(parent)! : body).add(g);
    return g;
  };

  // --- Core Spine Chain ---
  const hips = makeJoint('hips', null, [0, hipsY, 0]);
  {
    const tile = nextTile();
    if (isBlock) {
      const m = addMesh(hips, 'hips', createUnwrappedBox(tile), tile);
      m.scale.set(hipsW, hipsH, hipsD);
      m.position.set(0, -hipsH * 0.16, 0);
    } else {
      const g = createTorsoSectionGeometry(hipsW * 0.48, hipsD * 0.48, waistW * 0.48, waistD * 0.46, hipsH, tile);
      const m = addMesh(hips, 'hips', g, tile);
      m.position.set(0, -hipsH * 0.55, 0);
    }
  }

  const spine = makeJoint('spine', 'hips', [0, hipsH * 0.4, 0]);
  {
    const tile = nextTile();
    if (isBlock) {
      const m = addMesh(spine, 'spine', createUnwrappedBox(tile), tile);
      m.scale.set(waistW, waistH, waistD);
      m.position.set(0, waistH * 0.5, 0);
    } else {
      const g = createTorsoSectionGeometry(waistW * 0.47, waistD * 0.45, chestW * 0.44, chestD * 0.46, waistH, tile);
      addMesh(spine, 'spine', g, tile);
    }
  }

  const chest = makeJoint('chest', 'spine', [0, waistH, 0]);
  {
    const tile = nextTile();
    if (isBlock) {
      const m = addMesh(chest, 'chest', createUnwrappedBox(tile), tile);
      m.scale.set(chestW, chestH, chestD);
      m.position.set(0, chestH * 0.5, 0);
    } else {
      const g = createTorsoSectionGeometry(chestW * 0.44, chestD * 0.47, chestW * 0.52, chestD * 0.44, chestH, tile);
      addMesh(chest, 'chest', g, tile);

      // Sculpted feminine bust silhouette when bustLevel > 0
      const bustAmt = spec.bustLevel * chM;
      if (bustAmt > 0.12) {
        const bRad = Math.min(0.068, 0.030 + bustAmt * 0.032) * (chestW / 0.26);
        for (const s of [-1, 1]) {
          const bTile = computeGridTile(totalParts - 3, totalParts);
          const bGeom = applyUVTile(new THREE.SphereGeometry(bRad, 14, 12), bTile);
          const bm = addMesh(chest, 'chest', bGeom, bTile);
          bm.scale.set(1.0, 0.92, 0.88 + bustAmt * 0.22);
          bm.position.set(s * chestW * 0.21, chestH * 0.44, chestD * 0.36 + bRad * 0.25);
        }
      }

      // Sculpted athletic pectoral plates when muscleLevel > 0.4
      if (spec.muscleLevel > 0.4) {
        const pTile = computeGridTile(totalParts - 3, totalParts);
        for (const s of [-1, 1]) {
          const pGeom = applyUVTile(new THREE.SphereGeometry(0.068, 12, 10), pTile);
          const pm = addMesh(chest, 'chest', pGeom, pTile);
          pm.scale.set(1.25 * shM, 0.72, 0.55 * chM);
          pm.position.set(s * chestW * 0.21, chestH * 0.58, chestD * 0.38);
        }
      }
    }
  }

  const neckLen = spec.neckSize[1] * hMul;
  const neck = makeJoint('neck', 'chest', [0, chestH, 0]);
  {
    const tile = nextTile();
    if (isBlock) {
      const m = addMesh(neck, 'neck', createUnwrappedBox(tile), tile);
      m.scale.set(spec.neckSize[0] * 2, neckLen, spec.neckSize[0] * 2);
      m.position.set(0, neckLen * 0.5, 0);
    } else {
      const nr = spec.neckSize[0] * lmM;
      const g = applyUVTile(new THREE.CylinderGeometry(nr * 0.92, nr * 1.12, neckLen * 1.15, 14), tile);
      const m = addMesh(neck, 'neck', g, tile);
      m.position.set(0, neckLen * 0.48, 0);
    }
  }

  const head = makeJoint('head', 'neck', [0, neckLen * 0.88, 0]);
  {
    const tile = nextTile();
    const hw = spec.headSize[0] * headM;
    const hh = spec.headSize[1] * headM;
    const hd = spec.headSize[2] * headM;
    if (isBlock) {
      const m = addMesh(head, 'head', createUnwrappedBox(tile), tile);
      m.scale.set(hw, hh, hd);
      m.position.set(0, hh * 0.5, 0.01);
      const noseTile = computeGridTile(totalParts - 1, totalParts);
      const nose = addMesh(head, 'head', createUnwrappedBox(noseTile), noseTile);
      nose.scale.set(0.05 * headM, 0.05 * headM, 0.04 * headM);
      nose.position.set(0, hh * 0.46, hd * 0.5 + 0.015);
    } else {
      const g = createAnimeHeadGeometry(hw * 0.5, hh, hd * 0.5, spec.chinTaper, tile);
      addMesh(head, 'head', g, tile);
      // Small ears so head yaw is immediately readable from every angle
      const earTile = computeGridTile(totalParts - 1, totalParts);
      for (const s of [-1, 1]) {
        const earGeom = applyUVTile(new THREE.SphereGeometry(0.016 * headM, 8, 6), earTile);
        const ear = addMesh(head, 'head', earGeom, earTile);
        ear.scale.set(0.55, 1.4, 0.8);
        ear.position.set(s * hw * 0.49, hh * 0.46, -0.004);
      }
    }
  }

  // --- Symmetric Limbs (L = +x, R = -x) ---
  for (const [s, k] of [[1, 'L'], [-1, 'R']] as const) {
    const shX = spec.shoulderSpan * shM * s;
    const shoulderId = `shoulder${k}` as MannequinJoint;
    const upperArmId = `upperArm${k}` as MannequinJoint;
    const forearmId = `forearm${k}` as MannequinJoint;
    const handId = `hand${k}` as MannequinJoint;

    const shoulder = makeJoint(shoulderId, 'chest', [shX, chestH * 0.82, 0]);
    {
      const tile = nextTile();
      const deltoidR = spec.upperArm[0] * (1.2 + spec.muscleLevel * 0.35) * lmM;
      if (isBlock) {
        const m = addMesh(shoulder, shoulderId, createUnwrappedBox(tile), tile);
        m.scale.set(0.13 * lmM, 0.11 * lmM, 0.13 * lmM);
        m.position.set(s * 0.02, -0.01, 0);
      } else {
        const g = applyUVTile(new THREE.SphereGeometry(deltoidR, 12, 10), tile);
        const m = addMesh(shoulder, shoulderId, g, tile);
        m.scale.set(1.05, 0.95, 0.95);
        m.position.set(s * deltoidR * 0.32, -0.008, 0);
      }
    }

    const uaLen = spec.upperArm[1] * hMul;
    const uaR = spec.upperArm[0] * lmM;
    const upperArm = makeJoint(upperArmId, shoulderId, [s * Math.max(0.025, uaR * 0.9), -0.02, 0]);
    {
      const tile = nextTile();
      if (isBlock) {
        const m = addMesh(upperArm, upperArmId, createUnwrappedBox(tile), tile);
        m.scale.set(uaR * 2, uaLen, uaR * 2);
        m.position.set(0, -uaLen * 0.5, 0);
      } else {
        const g = createTaperedLimbGeometry(uaR * 1.04, uaR * (0.96 + spec.muscleLevel * 0.18), uaR * 0.82, uaLen, tile);
        addMesh(upperArm, upperArmId, g, tile);
      }
    }

    const faLen = spec.forearm[1] * hMul;
    const faR = spec.forearm[0] * lmM;
    const forearm = makeJoint(forearmId, upperArmId, [0, -uaLen, 0]);
    {
      const tile = nextTile();
      if (isBlock) {
        const m = addMesh(forearm, forearmId, createUnwrappedBox(tile), tile);
        m.scale.set(faR * 2, faLen, faR * 2);
        m.position.set(0, -faLen * 0.5, 0);
      } else {
        const g = createTaperedLimbGeometry(faR * 1.05, faR * 0.95, faR * 0.72, faLen, tile);
        addMesh(forearm, forearmId, g, tile);
      }
    }

    const handLen = spec.handLen * hMul;
    const hand = makeJoint(handId, forearmId, [0, -faLen, 0]);
    {
      const tile = nextTile();
      const hw = Math.max(0.022, faR * 0.82);
      const hd = Math.max(0.042, handLen * 0.48);
      if (isBlock) {
        const m = addMesh(hand, handId, createUnwrappedBox(tile), tile);
        m.scale.set(0.055 * lmM, handLen, 0.09 * lmM);
        m.position.set(0, -handLen * 0.5, 0);
      } else {
        // Tapered mitten/blade hand silhouette with thumb indicator (+z forward)
        const m = addMesh(hand, handId, createUnwrappedBox(tile), tile);
        m.scale.set(hw, handLen * 0.86, hd);
        m.position.set(0, -handLen * 0.45, 0.005);
        const thumbTile = computeGridTile(totalParts - 2, totalParts);
        const thumb = addMesh(hand, handId, applyUVTile(new THREE.CapsuleGeometry(hw * 0.34, handLen * 0.25, 4, 8), thumbTile), thumbTile);
        thumb.position.set(0, -handLen * 0.32, hd * 0.46);
        thumb.rotation.x = 0.42;
      }
    }

    // Legs
    const thighId = `thigh${k}` as MannequinJoint;
    const shinId = `shin${k}` as MannequinJoint;
    const footId = `foot${k}` as MannequinJoint;

    const thR = spec.thigh[0] * lmM * (0.75 + 0.25 * hiM);
    const thigh = makeJoint(thighId, 'hips', [spec.hipSpan * hiM * s, -hipsH * 0.35, 0]);
    {
      const tile = nextTile();
      if (isBlock) {
        const m = addMesh(thigh, thighId, createUnwrappedBox(tile), tile);
        m.scale.set(thR * 1.95, thighLen, thR * 2.05);
        m.position.set(0, -thighLen * 0.5, 0);
      } else {
        const g = createTaperedLimbGeometry(thR * 1.06, thR * 0.96, thR * 0.72, thighLen, tile);
        addMesh(thigh, thighId, g, tile);
      }
    }

    const shR = spec.shin[0] * lmM;
    const shin = makeJoint(shinId, thighId, [0, -thighLen, 0]);
    {
      const tile = nextTile();
      if (isBlock) {
        const m = addMesh(shin, shinId, createUnwrappedBox(tile), tile);
        m.scale.set(shR * 1.95, shinLen, shR * 2.1);
        m.position.set(0, -shinLen * 0.5, 0);
      } else {
        // Classic anime calf curve (slightly fuller upper-mid calf, slender ankle)
        const g = createTaperedLimbGeometry(shR * 1.02, shR * 1.12, shR * 0.68, shinLen, tile);
        addMesh(shin, shinId, g, tile);
      }
    }

    const footLen = spec.footLen * hMul;
    const foot = makeJoint(footId, shinId, [0, -shinLen, 0]);
    {
      const tile = nextTile();
      const fw = Math.max(0.055, shR * 1.65);
      const m = addMesh(foot, footId, createUnwrappedBox(tile), tile);
      m.scale.set(fw, footH, footLen);
      m.position.set(0, -footH * 0.5, footLen * 0.26);
    }
  }

  return { body, joints };
}
