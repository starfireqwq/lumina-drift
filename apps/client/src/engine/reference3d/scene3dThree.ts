/**
 * three.js side of the 3D reference: builds the box mannequins, block props and imported models,
 * keeps them in step with the scene data, and renders the scene through the perspective ruler's
 * camera (straight lenses directly, curved lenses through a cube map bent by the shared lens maths).
 *
 * Loaded only when the 3D panel or the canvas overlay is used (dynamic import), so the 3D engine
 * never slows down opening the app.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { clampLensFov, lensScale, type CameraPerspectiveConfig, type LensProjection } from '@atelier/shared';
import { MANNEQUIN_JOINTS, isClay, isVehicleProp, type AmbientPresetId, type MannequinJoint, type ModelFormat, type Obj3D, type OverlayStyle, type PropKind, type Scene3D, type Scene3DLight } from './scene3d';
import { getModel, scene3dStore } from './scene3dStore';
import { AMBIENT_PRESET_PALETTES, buildCelGradientData, buildEnvironmentCanvas } from './scene3dLighting';
import { resolveSnapTargetY, type BoxBounds3D } from './scene3dSnap';
import { computeBoxFaceRect, computeGridTile, type UVRect } from './scene3dUvAtlas';
import { createParametricPropController, isBookAtlasLoading, waitForBookAtlas, type ParametricPropController } from './parametricProps3d';
import { hitNormal, layOutModel, modelSeeds, paintUv, worldGeometry, worldPerPixel } from './surfaceTarget';
import type { PaintTarget } from './surfacePaint3d';
import { normalXY } from './normalTexture';
import { lightFoil, showFoil, type FoilLook } from './foilMaterial3d';
import { GLASS_VEIL, GlassPass, glassShadow, mixGlassShadow, showGlass, type GlassShadow, type GlassUniforms } from './glassMaterial3d';
import { SurroundingReflectionPass, buildSurroundSceneSignature, resolveSurroundStrength, type ReflectiveObjectTarget } from './envReflection3d';
import {
  buildAnimeHeadBustGroup,
  buildAnimeMannequin,
  buildAsaroHeadGroup,
  buildHand15JointGroup,
  buildPosableCatGroup,
} from './animeBodies';
import { applyFigureFingerPose, buildFigureBody, buildPropModel, getAsset, modelFileOf, requestAsset, type FigureAsset, type FigureSkin } from './figures';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- mannequin

interface JointSpec {
  parent: MannequinJoint | null;
  /** Pivot, relative to the parent's pivot (metres) */
  at: [number, number, number];
  /** Body block hanging off the pivot: size and centre */
  box?: { size: [number, number, number]; center: [number, number, number] };
}

const side = (x: number, s: 1 | -1) => x * s;
function limbs(s: 1 | -1, k: 'L' | 'R'): Partial<Record<MannequinJoint, JointSpec>> {
  return {
    [`shoulder${k}`]: { parent: 'chest', at: [side(0.17, s), 0.21, 0], box: { size: [0.13, 0.11, 0.13], center: [side(0.02, s), -0.01, 0] } },
    [`upperArm${k}`]: { parent: `shoulder${k}` as MannequinJoint, at: [side(0.05, s), -0.03, 0], box: { size: [0.09, 0.3, 0.09], center: [0, -0.15, 0] } },
    [`forearm${k}`]: { parent: `upperArm${k}` as MannequinJoint, at: [0, -0.3, 0], box: { size: [0.08, 0.27, 0.08], center: [0, -0.135, 0] } },
    [`hand${k}`]: { parent: `forearm${k}` as MannequinJoint, at: [0, -0.27, 0], box: { size: [0.055, 0.17, 0.09], center: [0, -0.085, 0] } },
    [`thigh${k}`]: { parent: 'hips', at: [side(0.095, s), -0.07, 0], box: { size: [0.14, 0.44, 0.15], center: [0, -0.22, 0] } },
    [`shin${k}`]: { parent: `thigh${k}` as MannequinJoint, at: [0, -0.44, 0], box: { size: [0.11, 0.42, 0.12], center: [0, -0.21, 0] } },
    [`foot${k}`]: { parent: `shin${k}` as MannequinJoint, at: [0, -0.42, 0], box: { size: [0.1, 0.07, 0.25], center: [0, -0.035, 0.06] } },
  } as Partial<Record<MannequinJoint, JointSpec>>;
}

const JOINTS: Record<MannequinJoint, JointSpec> = {
  hips: { parent: null, at: [0, 0.97, 0], box: { size: [0.32, 0.18, 0.2], center: [0, -0.03, 0] } },
  spine: { parent: 'hips', at: [0, 0.07, 0], box: { size: [0.28, 0.2, 0.17], center: [0, 0.1, 0] } },
  chest: { parent: 'spine', at: [0, 0.2, 0], box: { size: [0.36, 0.27, 0.21], center: [0, 0.13, 0] } },
  neck: { parent: 'chest', at: [0, 0.27, 0], box: { size: [0.09, 0.1, 0.09], center: [0, 0.05, 0] } },
  head: { parent: 'neck', at: [0, 0.09, 0], box: { size: [0.2, 0.24, 0.22], center: [0, 0.12, 0.01] } },
  ...limbs(1, 'L'),
  ...limbs(-1, 'R'),
} as Record<MannequinJoint, JointSpec>;

const unitCylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 48);
const unitSphere = new THREE.SphereGeometry(0.5, 48, 32);
const unitCone = new THREE.ConeGeometry(0.5, 1, 48);
const unitPlane = new THREE.PlaneGeometry(1, 1, 1, 1);
const unitCapsule = new THREE.CapsuleGeometry(0.32, 0.56, 12, 36);
const unitTorus = new THREE.TorusGeometry(0.38, 0.14, 20, 56);

function buildWedgeGeometry(): THREE.BufferGeometry {
  // Right-triangular ramp prism spanning x∈[-0.5,0.5], y∈[-0.5,0.5], z∈[-0.5,0.5]
  // Rises from front (+z, y=-0.5) to back (-z, y=+0.5); 5 disjoint UV tiles for 3D painting.
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[], tile: UVRect) => {
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c, ...d);
    const [u0, v0, u1, v1] = tile;
    uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const pushTri = (a: number[], b: number[], c: number[], tile: UVRect) => {
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c);
    const [u0, v0, u1, v1] = tile;
    uv.push(u0, v0, u1, v0, u0, v1);
    idx.push(base, base + 1, base + 2);
  };
  // 0: Sloped ramp face (+y/+z normal)
  pushQuad([-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5], computeGridTile(0, 5));
  // 1: Back vertical face (-z normal)
  pushQuad([0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], computeGridTile(1, 5));
  // 2: Bottom face (-y normal)
  pushQuad([-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5], computeGridTile(2, 5));
  // 3: Left triangle (-x normal)
  pushTri([-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, -0.5], computeGridTile(3, 5));
  // 4: Right triangle (+x normal)
  pushTri([0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], computeGridTile(4, 5));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const unitWedge = buildWedgeGeometry();

function createUnwrappedBoxGeometry(tile: UVRect): THREE.BoxGeometry {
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

function cloneGeometryWithUVTile(source: THREE.BufferGeometry, tile: UVRect): THREE.BufferGeometry {
  const geom = source.clone();
  const uv = geom.getAttribute('uv');
  if (uv) {
    const [u0, v0, u1, v1] = tile;
    const uw = u1 - u0;
    const vh = v1 - v0;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, u0 + uv.getX(i) * uw, v0 + uv.getY(i) * vh);
    }
    uv.needsUpdate = true;
  }
  return geom;
}

const mannequinPartGeoms = new Map<string, { geom: THREE.BoxGeometry; tile: UVRect }>();
function getMannequinPartGeom(partKey: string, partIndex: number, totalParts: number) {
  let entry = mannequinPartGeoms.get(partKey);
  if (!entry) {
    const tile = computeGridTile(partIndex, totalParts);
    entry = { geom: createUnwrappedBoxGeometry(tile), tile };
    mannequinPartGeoms.set(partKey, entry);
  }
  return entry;
}

const propPartGeomsCache = new Map<string, Array<{ geom: THREE.BufferGeometry; tile: UVRect; isBox: boolean }>>();

function block(geometry: THREE.BufferGeometry, size: [number, number, number], center: [number, number, number], material: THREE.Material) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.scale.set(size[0], size[1], size[2]);
  mesh.position.set(center[0], center[1], center[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function buildMannequin(material: THREE.Material): { body: THREE.Group; joints: Map<MannequinJoint, THREE.Group> } {
  const body = new THREE.Group();
  body.name = 'body';
  const joints = new Map<MannequinJoint, THREE.Group>();
  const boxedJoints = MANNEQUIN_JOINTS.filter((id) => Boolean(JOINTS[id].box));
  const totalParts = boxedJoints.length + 1; // +1 for nose
  let partCursor = 0;

  for (const id of MANNEQUIN_JOINTS) {
    const spec = JOINTS[id];
    const g = new THREE.Group();
    g.name = id;
    g.userData.joint = id;
    g.position.set(...spec.at);
    if (spec.box) {
      const { geom, tile } = getMannequinPartGeom(id, partCursor++, totalParts);
      const m = block(geom, spec.box.size, spec.box.center, material);
      m.userData.joint = id;
      m.userData.uvBoxTile = tile;
      g.add(m);
    }
    if (id === 'head') {
      // A small nose block shows which way the face looks
      const { geom, tile } = getMannequinPartGeom('nose', totalParts - 1, totalParts);
      const nose = block(geom, [0.05, 0.05, 0.04], [0, 0.11, 0.13], material);
      nose.userData.joint = id;
      nose.userData.uvBoxTile = tile;
      g.add(nose);
    }
    joints.set(id, g);
    (spec.parent ? joints.get(spec.parent)! : body).add(g);
  }
  return { body, joints };
}

// ---------------------------------------------------------------- block props

type Part = { g: 'box' | 'cyl' | 'sphere' | 'cone' | 'wedge' | 'plane' | 'capsule' | 'torus'; s: [number, number, number]; c: [number, number, number]; r?: [number, number, number] };
const B = (s: [number, number, number], c: [number, number, number], r?: [number, number, number]): Part => ({ g: 'box', s, c, r });
const C = (s: [number, number, number], c: [number, number, number], r?: [number, number, number]): Part => ({ g: 'cyl', s, c, r });

function propParts(kind: PropKind): Part[] {
  switch (kind) {
    case 'cube': return [B([0.5, 0.5, 0.5], [0, 0.25, 0])];
    case 'cylinder': return [C([0.8, 1, 0.8], [0, 0.5, 0])];
    case 'sphere': return [{ g: 'sphere', s: [1, 1, 1], c: [0, 0.5, 0] }];
    case 'cone': return [{ g: 'cone', s: [0.9, 1, 0.9], c: [0, 0.5, 0] }];
    case 'wedge': return [{ g: 'wedge', s: [1, 0.8, 1], c: [0, 0.4, 0] }];
    case 'plane': return [{ g: 'plane', s: [1.2, 1.2, 1], c: [0, 0.6, 0] }];
    case 'capsule': return [{ g: 'capsule', s: [1, 1, 1], c: [0, 0.6, 0] }];
    case 'torus': return [{ g: 'torus', s: [1, 1, 1], c: [0, 0.52, 0] }];
    case 'floor': return [B([6, 0.02, 6], [0, 0.01, 0])];
    case 'wall': return [B([4, 2.6, 0.15], [0, 1.3, 0])];
    case 'doorWall': return [
      B([1.55, 2.6, 0.15], [-1.225, 1.3, 0]), B([1.55, 2.6, 0.15], [1.225, 1.3, 0]), B([0.9, 0.55, 0.15], [0, 2.325, 0]),
    ];
    case 'stairs': return Array.from({ length: 6 }, (_, i) => B([1, 0.17 * (i + 1), 0.28], [0, (0.17 * (i + 1)) / 2, -0.28 * i]));
    case 'pillar': return [B([0.5, 0.12, 0.5], [0, 0.06, 0]), B([0.36, 2.76, 0.36], [0, 1.5, 0]), B([0.5, 0.12, 0.5], [0, 2.94, 0])];
    case 'table': return [
      B([1.2, 0.04, 0.75], [0, 0.73, 0]),
      ...[[-0.55, -0.32], [0.55, -0.32], [-0.55, 0.32], [0.55, 0.32]].map(([x, z]) => B([0.05, 0.71, 0.05], [x, 0.355, z])),
    ];
    case 'chair': return [
      B([0.45, 0.04, 0.45], [0, 0.45, 0]), B([0.45, 0.45, 0.04], [0, 0.69, -0.205]),
      ...[[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]].map(([x, z]) => B([0.04, 0.43, 0.04], [x, 0.215, z])),
    ];
    case 'bed': return [B([1.0, 0.3, 2.0], [0, 0.15, 0]), B([0.96, 0.18, 1.94], [0, 0.39, 0.01]), B([1.0, 0.75, 0.06], [0, 0.375, -1.0]), B([0.6, 0.1, 0.35], [0, 0.53, -0.75])];
    case 'bookshelf': return [
      B([0.9, 1.8, 0.03], [0, 0.9, -0.135]), B([0.03, 1.8, 0.3], [-0.435, 0.9, 0]), B([0.03, 1.8, 0.3], [0.435, 0.9, 0]),
      ...[0.015, 0.45, 0.9, 1.35, 1.785].map((y) => B([0.84, 0.03, 0.3], [0, y, 0])),
    ];
    case 'sofa': return [B([1.9, 0.42, 0.85], [0, 0.21, 0]), B([1.9, 0.45, 0.2], [0, 0.645, -0.325]), B([0.2, 0.25, 0.85], [-0.85, 0.545, 0]), B([0.2, 0.25, 0.85], [0.85, 0.545, 0])];
    case 'van':
    case 'sports_car': {
      const van = kind === 'van';
      return [
        B([1.88, 0.56, van ? 4.8 : 4.4], [0, 0.56, 0]),
        van ? B([1.8, 1.14, 3.96], [0, 1.41, -0.38]) : B([1.56, 0.42, 2.05], [0, 1.05, -0.16]),
        ...[-0.86, 0.86].flatMap(x => [-1, 1].map(z => C([0.68, 0.24, 0.68], [x, 0.34, z * (van ? 1.56 : 1.4)], [0, 0, 90]))),
      ];
    }
    case 'scooter':
    case 'sportbike': {
      const scooter = kind === 'scooter';
      const radius = scooter ? 0.24 : 0.31;
      return [
        ...[-0.68, 0.68].map(z => C([2 * radius, 0.14, 2 * radius], [0, radius, z], [0, 0, 90])),
        B([0.42, 0.16, 1.24], [0, 0.31, 0]),
        B([0.44, 0.4, scooter ? 0.7 : 1.02], [0, 0.56, scooter ? -0.31 : -0.1]),
        B([0.38, 0.1, 0.62], [0, 0.77, -0.27]),
        B([0.16, 0.76, 0.16], [0, 0.65, 0.56], [-16, 0, 0]),
        B([0.72, 0.05, 0.05], [0, 1.02, 0.46]),
      ];
    }
    case 'car': return [
      B([1.8, 0.62, 4.2], [0, 0.6, 0]), B([1.6, 0.52, 2.1], [0, 1.17, -0.2]),
      ...[[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]].map(([x, z]) => C([0.66, 0.24, 0.66], [x, 0.33, z], [0, 0, 90])),
    ];
    case 'window_wall': return [
      B([4.0, 0.85, 0.16], [0, 0.425, 0]), // lower wall
      B([4.0, 0.45, 0.16], [0, 2.575, 0]), // upper lintel
      B([0.55, 1.5, 0.16], [-1.725, 1.6, 0]), // left pillar
      B([0.55, 1.5, 0.16], [1.725, 1.6, 0]),  // right pillar
      B([0.08, 1.5, 0.12], [-0.45, 1.6, 0]),  // mullion L
      B([0.08, 1.5, 0.12], [0.45, 1.6, 0]),   // mullion R
      B([2.9, 0.06, 0.14], [0, 0.88, 0]),     // sill
      B([2.9, 0.05, 0.08], [0, 1.72, 0]),     // transom
    ];
    case 'ceiling': return [B([6.4, 0.12, 6.4], [0, 0.06, 0])];
    case 'arch_gate': return [
      B([0.55, 2.6, 0.55], [-1.25, 1.3, 0]),
      B([0.55, 2.6, 0.55], [1.25, 1.3, 0]),
      B([0.7, 0.18, 0.7], [-1.25, 0.09, 0]),
      B([0.7, 0.18, 0.7], [1.25, 0.09, 0]),
      B([3.3, 0.42, 0.62], [0, 2.81, 0]),
      B([0.55, 0.75, 0.55], [-0.88, 2.48, 0], [0, 0, -28]),
      B([0.55, 0.75, 0.55], [0.88, 2.48, 0], [0, 0, 28]),
    ];
    case 'fence': return [
      B([4.0, 0.05, 0.05], [0, 0.05, 0]),
      B([4.0, 0.05, 0.05], [0, 1.15, 0]),
      B([4.0, 0.05, 0.05], [0, 2.15, 0]),
      ...[-1.95, -0.65, 0.65, 1.95].map((x) => C([0.06, 2.2, 0.06], [x, 1.1, 0])),
      ...[-1.3, 0, 1.3].map((x) => B([0.03, 2.1, 0.02], [x, 1.1, 0])),
    ];
    case 'katana': return [
      B([0.024, 0.78, 0.008], [0, 0.68, 0]), // blade
      B([0.09, 0.012, 0.075], [0, 0.29, 0]), // tsuba handguard
      C([0.026, 0.28, 0.034], [0, 0.14, 0]), // tsuka handle
    ];
    case 'camera_prop': return [
      B([0.15, 0.10, 0.07], [0, 0.06, 0]),
      B([0.065, 0.032, 0.055], [0, 0.125, -0.005]), // viewfinder prism
      C([0.068, 0.085, 0.068], [0.01, 0.058, 0.072], [90, 0, 0]), // lens barrel
      B([0.035, 0.09, 0.06], [-0.065, 0.055, 0.01]), // grip
    ];
    case 'coffee_cup': return [
      C([0.16, 0.016, 0.16], [0, 0.008, 0]), // saucer
      C([0.092, 0.082, 0.092], [0, 0.055, 0]), // cup
      { g: 'torus', s: [0.045, 0.045, 0.045], c: [0.052, 0.058, 0] }, // handle
    ];
    case 'school_bag': return [
      B([0.38, 0.27, 0.13], [0, 0.14, 0]),
      B([0.36, 0.05, 0.135], [0, 0.26, 0.005]),
      B([0.14, 0.11, 0.03], [-0.09, 0.11, 0.075]),
      { g: 'torus', s: [0.16, 0.14, 0.04], c: [0, 0.30, 0.04] },
      { g: 'torus', s: [0.16, 0.14, 0.04], c: [0, 0.30, -0.04] },
    ];
    case 'laptop': return [
      B([0.34, 0.016, 0.24], [0, 0.008, 0]),
      B([0.34, 0.22, 0.012], [0, 0.115, -0.118], [-16, 0, 0]),
    ];
    case 'smartphone': return [
      B([0.076, 0.155, 0.010], [0, 0.08, 0]),
      B([0.028, 0.032, 0.006], [-0.018, 0.132, -0.007]),
    ];
    case 'umbrella': return [
      C([0.016, 0.88, 0.016], [0, 0.44, 0]),
      { g: 'cone', s: [1.02, 0.28, 1.02], c: [0, 0.82, 0] },
      { g: 'torus', s: [0.07, 0.07, 0.07], c: [0.035, 0.03, 0] },
    ];
    case 'guitar': return [
      C([0.38, 0.10, 0.38], [0, 0.22, 0], [90, 0, 0]),
      C([0.28, 0.10, 0.28], [0, 0.44, 0], [90, 0, 0]),
      B([0.055, 0.48, 0.032], [0, 0.78, 0]),
      B([0.085, 0.15, 0.028], [0, 1.08, -0.01], [-10, 0, 0]),
    ];
    case 'bench': return [
      B([1.65, 0.06, 0.46], [0, 0.44, 0]),
      B([1.65, 0.42, 0.05], [0, 0.68, -0.21], [-10, 0, 0]),
      B([0.08, 0.44, 0.42], [-0.72, 0.22, 0]),
      B([0.08, 0.44, 0.42], [0.72, 0.22, 0]),
    ];
    case 'street_lamp': return [
      C([0.22, 0.35, 0.22], [0, 0.175, 0]),
      C([0.09, 3.3, 0.09], [0, 1.95, 0]),
      B([0.65, 0.06, 0.06], [0.32, 3.55, 0]),
      B([0.28, 0.12, 0.18], [0.62, 3.48, 0]),
    ];
    case 'school_desk': return [
      // Standard Japanese classroom desk (0.65m × 0.45m, height 0.73m) + tucked chair
      B([0.65, 0.035, 0.45], [0, 0.72, 0]),
      B([0.60, 0.09, 0.39], [0, 0.65, 0]), // under-desk book shelf
      ...[[-0.28, -0.18], [0.28, -0.18], [-0.28, 0.18], [0.28, 0.18]].map(([x, z]) => C([0.028, 0.70, 0.028], [x, 0.35, z])),
      // Student chair behind desk (+z)
      B([0.39, 0.03, 0.38], [0, 0.43, 0.42]),
      B([0.39, 0.34, 0.03], [0, 0.64, 0.59]),
      ...[[-0.17, 0.26], [0.17, 0.26], [-0.17, 0.58], [0.17, 0.58]].map(([x, z]) => C([0.024, 0.42, 0.024], [x, 0.21, z])),
    ];
    case 'blackboard': return [
      B([3.6, 1.25, 0.05], [0, 1.55, 0]),
      B([3.64, 0.06, 0.12], [0, 0.91, 0.04]), // chalk tray
      B([3.64, 0.05, 0.07], [0, 2.18, 0.01]), // top frame
    ];
    case 'cafe_counter': return [
      B([2.8, 1.02, 0.65], [0, 0.51, 0]),
      B([2.92, 0.06, 0.78], [0, 1.05, 0.03]), // counter overhang
      B([0.48, 0.38, 0.42], [-0.75, 1.26, -0.05]), // espresso machine body
      B([0.75, 0.42, 0.48], [0.65, 1.28, 0]), // pastry showcase
    ];
    case 'bar_stool': return [
      C([0.36, 0.05, 0.36], [0, 0.74, 0]),
      C([0.05, 0.72, 0.05], [0, 0.36, 0]),
      C([0.34, 0.03, 0.34], [0, 0.015, 0]),
      { g: 'torus', s: [0.32, 0.32, 0.05], c: [0, 0.24, 0], r: [90, 0, 0] },
    ];
    default: return [B([1, 1, 1], [0, 0.5, 0])];
  }
}

function buildFoldedCardGeometry(): THREE.BufferGeometry {
  // Open greeting card: left page (-x) and right page (+x) hinged along x=0, clean UV [0..1] across full spread
  const halfW = 0.96;
  const h = 1.36;
  const foldRad = 15 * DEG;
  const zEdge = Math.sin(foldRad) * halfW;
  const xEdge = Math.cos(foldRad) * halfW;
  const positions = new Float32Array([
    // Left page (u: 0 -> 0.5)
    -xEdge, 0, zEdge,
    0, 0, 0,
    0, h, 0,
    -xEdge, h, zEdge,
    // Right page (u: 0.5 -> 1.0)
    0, 0, 0,
    xEdge, 0, zEdge,
    xEdge, h, zEdge,
    0, h, 0,
  ]);
  const uvs = new Float32Array([
    0, 0, 0.5, 0, 0.5, 1, 0, 1,
    0.5, 0, 1, 0, 1, 1, 0.5, 1,
  ]);
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

const foldedCardGeom = buildFoldedCardGeometry();
const flatCardGeom = new THREE.PlaneGeometry(1.4, 1.8, 1, 1);
const mugBodyTile: UVRect = [0.01, 0.01, 0.78, 0.99];
const mugHandleTile: UVRect = [0.80, 0.01, 0.99, 0.99];
const mugBodyGeom = cloneGeometryWithUVTile(new THREE.CylinderGeometry(0.36, 0.33, 0.88, 56, 1, false), mugBodyTile);
const mugHandleGeom = cloneGeometryWithUVTile(new THREE.TorusGeometry(0.22, 0.045, 16, 32, Math.PI), mugHandleTile);

export const HOLLOW_MUG_TILES = {
  outer: [0.01, 0.52, 0.75, 0.99],
  inner: [0.01, 0.01, 0.75, 0.49],
  rim: [0.78, 0.52, 0.99, 0.99],
  handle: [0.78, 0.01, 0.99, 0.49],
} satisfies Record<string, UVRect>;

type MugRing = [radius: number, y: number, radialNormal: number, verticalNormal: number];

// Keep float32 UV endpoints strictly inside the paint region.
function mugInset([u0, v0, u1, v1]: UVRect): UVRect {
  return [u0 + 0.001, v0 + 0.001, u1 - 0.001, v1 - 0.001];
}

// Follow the profile from under the base up the outside, then down into the cup.
// Arc length gives the walls their share of the texture even with many bevel rings.
function mugSurface(profile: MugRing[], tile: UVRect) {
  const [u0, v0, u1, v1] = mugInset(tile);
  const distance = [0];
  for (let i = 1; i < profile.length; i++) {
    const [r, y] = profile[i];
    distance.push(distance[i - 1] + Math.hypot(r - profile[i - 1][0], y - profile[i - 1][1]));
  }
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const segments = 56;
  profile.forEach(([r, y, nr, ny], i) => {
    const v = v0 + (v1 - v0) * distance[i] / distance[profile.length - 1];
    for (let j = 0; j <= segments; j++) {
      const angle = (j % segments) * 2 * Math.PI / segments;
      const x = Math.sin(angle), z = Math.cos(angle);
      positions.push(r * x, y, r * z);
      normals.push(nr * x, ny, nr * z);
      uvs.push(u0 + (u1 - u0) * j / segments, v);
      if (!i || !j) continue;
      const b = i * (segments + 1) + j, a = b - segments - 1;
      // Only one triangle per sector at the axis.
      if (profile[i - 1][0] > 0) indices.push(a - 1, a, b - 1);
      if (r > 0) indices.push(a, b, b - 1);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

export function buildHollowMugGeometries() {
  const outer: MugRing[] = [[0, 0, 0, -1]];
  const inner: MugRing[] = [];
  const rim: MugRing[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i * Math.PI / 12;
    const s = Math.sin(t), c = Math.cos(t);
    outer.push([0.305 + 0.025 * s, 0.025 * (1 - c), s, -c]);
    inner.unshift([0.258 + 0.030 * s, 0.09 - 0.030 * c, -s, c]);
  }
  inner.push([0, 0.06, 0, 1]);
  for (let i = 0; i <= 12; i++) {
    const t = i * Math.PI / 12;
    const c = Math.cos(t), s = Math.sin(t);
    rim.push([0.339 + 0.021 * c, 0.859 + 0.021 * s, c, s]);
  }
  outer.push(rim[0]);
  inner.unshift(rim[rim.length - 1]);

  // Horizontal end tangents bury both complete tube ends inside the wall.
  const path = new THREE.CubicBezierCurve3(
    new THREE.Vector3(0.333, 0.68, 0), new THREE.Vector3(0.65, 0.68, 0),
    new THREE.Vector3(0.65, 0.24, 0), new THREE.Vector3(0.318, 0.24, 0),
  );
  return {
    outer: mugSurface(outer, HOLLOW_MUG_TILES.outer),
    inner: mugSurface(inner, HOLLOW_MUG_TILES.inner),
    rim: mugSurface(rim, HOLLOW_MUG_TILES.rim),
    handle: cloneGeometryWithUVTile(new THREE.TubeGeometry(path, 32, 0.040, 16), mugInset(HOLLOW_MUG_TILES.handle)),
  };
}

const hollowMugGeometries = buildHollowMugGeometries();

function getPropPartGeometries(kind: PropKind, parts: Part[]) {
  let cached = propPartGeomsCache.get(kind);
  if (!cached) {
    cached = parts.map((p, idx) => {
      const tile = computeGridTile(idx, parts.length);
      if (p.g === 'box') return { geom: createUnwrappedBoxGeometry(tile), tile, isBox: true };
      const base =
        p.g === 'cyl' ? unitCylinder
        : p.g === 'sphere' ? unitSphere
        : p.g === 'cone' ? unitCone
        : p.g === 'wedge' ? unitWedge
        : p.g === 'plane' ? unitPlane
        : p.g === 'capsule' ? unitCapsule
        : unitTorus;
      const geom = parts.length === 1 ? base : cloneGeometryWithUVTile(base, tile);
      return { geom, tile, isBox: false };
    });
    propPartGeomsCache.set(kind, cached);
  }
  return cached;
}

function buildProp(kind: PropKind, material: THREE.Material, modelled = false): { group: THREE.Group; subJoints?: Map<string, THREE.Group> } {
  const g = new THREE.Group();
  if (kind === 'asaro_head') {
    return { group: buildAsaroHeadGroup(material) };
  }
  if (kind === 'anime_head') {
    return { group: buildAnimeHeadBustGroup(material) };
  }
  if (kind === 'hand_15joint') {
    return buildHand15JointGroup(material);
  }
  if (kind === 'posable_cat') {
    return buildPosableCatGroup(material);
  }
  if (kind === 'folded_card') {
    const m = new THREE.Mesh(foldedCardGeom, material);
    m.position.set(0, 0.15, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return { group: g };
  }
  if (kind === 'flat_card') {
    const m = new THREE.Mesh(flatCardGeom, material);
    m.position.set(0, 0.95, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return { group: g };
  }
  if (kind === 'mug') {
    if (modelled) {
      for (const part of Object.keys(hollowMugGeometries) as (keyof typeof HOLLOW_MUG_TILES)[]) {
        const mesh = new THREE.Mesh(hollowMugGeometries[part], material);
        mesh.name = `mug_${part}`;
        if (part === 'outer' || part === 'rim' || part === 'handle') mesh.userData.smoothLineartOutline = true;
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.userData.uvTile = HOLLOW_MUG_TILES[part];
        g.add(mesh);
      }
      return { group: g };
    }
    const body = new THREE.Mesh(mugBodyGeom, material);
    body.position.set(0, 0.44, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    body.userData.uvTile = mugBodyTile;
    const handle = new THREE.Mesh(mugHandleGeom, material);
    handle.position.set(0.35, 0.46, 0);
    handle.rotation.z = -Math.PI / 2;
    handle.castShadow = true;
    handle.receiveShadow = true;
    handle.userData.uvTile = mugHandleTile;
    g.add(body, handle);
    return { group: g };
  }
  const parts = propParts(kind);
  const geoms = getPropPartGeometries(kind, parts);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const entry = geoms[i];
    const m = block(entry.geom, p.s, p.c, material);
    if (entry.isBox) m.userData.uvBoxTile = entry.tile;
    else m.userData.uvTile = entry.tile;
    if (p.r) m.rotation.set(p.r[0] * DEG, p.r[1] * DEG, p.r[2] * DEG);
    g.add(m);
  }
  return { group: g };
}

// ---------------------------------------------------------------- imported models

const modelCache = new Map<string, Promise<THREE.Object3D | null>>();
/** The ones that have been read, so a scene can wear them at once */
const readModels = new Map<string, THREE.Object3D>();

export async function parseModelBytes(bytes: Uint8Array, format: ModelFormat): Promise<THREE.Object3D> {
  if (format === 'obj') {
    const obj = new OBJLoader().parse(new TextDecoder().decode(bytes));
    layOutModel(obj);
    return obj;
  }
  const data = format === 'gltf' ? new TextDecoder().decode(bytes) : bytes.slice().buffer;
  const gltf = await new GLTFLoader().parseAsync(data as ArrayBuffer | string, '');
  // Our own export of one object: where it stood goes to the scene, not into the model as well
  const placed: THREE.Object3D[] = [];
  gltf.scene.traverse((child) => { if (child.userData?.luminaPlacement?.onNode) placed.push(child); });
  if (placed.length === 1) {
    placed[0].position.set(0, 0, 0);
    placed[0].rotation.set(0, 0, 0);
    placed[0].scale.set(1, 1, 1);
  }
  layOutModel(gltf.scene);
  return gltf.scene;
}

function loadModelTemplate(hash: string): Promise<THREE.Object3D | null> {
  let p = modelCache.get(hash);
  if (!p) {
    p = getModel(hash).then(async (m) => (m ? parseModelBytes(m.bytes, m.format as ModelFormat) : null)).catch((error) => {
      console.warn('[3d] model could not be read:', error);
      return null;
    });
    modelCache.set(hash, p);
    // A file this device does not have yet may be imported later: ask again then
    void p.then((template) => {
      if (template) readModels.set(hash, template);
      else if (modelCache.get(hash) === p) modelCache.delete(hash);
    });
  }
  return p;
}

/**
 * The box shown for an imported model this device does not have (someone else's room, or a file
 * opened without its models): the model's own bounds when known, else a 1 m cube on the ground.
 */
function buildStandIn(o: Obj3D, material: THREE.Material): THREE.Mesh {
  const min = o.modelBounds?.min ?? [-0.5, 0, -0.5];
  const max = o.modelBounds?.max ?? [0.5, 1, 0.5];
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.standIn = true;
  return mesh;
}

// ---------------------------------------------------------------- scene graph

import { getSurfacePaintTextures, paintBeforeDraw, registerPaintTargets } from './surfacePaintBus';
import { makeChannelMaterial, showChannel, type ChannelView } from './channelView3d';
import { metresPerTexture, normalPixels, RELIEF_DEPTH, type PaintPixels } from './surfaceExport';

export interface SurfacePaintTextures {
  albedoMap: THREE.Texture;
  /** Red = rainbow, green = roughness, blue = metal */
  mrMap: THREE.Texture;
  /** Red = height, green = creases, blue = foil or not */
  bumpMap: THREE.Texture;
  bumpScale: number;
  foil?: FoilLook;
  normalMap?: THREE.Texture | null;
  glowMap?: THREE.Texture | null;
  /** Red = how much light goes through */
  glassMap?: THREE.Texture | null;
  revision: number;
}

function buildFigureEmissiveCanvas(albedo: HTMLCanvasElement, pbr: HTMLCanvasElement): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  const size = Math.min(512, pbr.width);
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(pbr, 0, 0, size, size);
  const mask = ctx.getImageData(0, 0, size, size).data;
  let max = 0;
  for (let i = 0; i < mask.length; i += 4) max = Math.max(max, mask[i]);
  if (max < 8) return null;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(albedo, 0, 0, size, size);
  const image = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < mask.length; i += 4) {
    const strength = mask[i] / 255;
    for (let c = 0; c < 3; c++) image.data[i + c] *= strength;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

interface Entry {
  parametric?: ParametricPropController;
  propParamsKey?: string;
  clayMode?: boolean;
  root: THREE.Group;
  /** Offset by -pivot inside root so root's origin acts as the live rotation/scale pivot */
  pivotHolder: THREE.Group;
  signature: string;
  material: THREE.MeshStandardMaterial;
  toonMaterial: THREE.MeshToonMaterial;
  unlitMaterial: THREE.MeshBasicMaterial;
  /** Made when one part of the paint is looked at on its own */
  channelMaterial?: THREE.MeshBasicMaterial;
  paint?: SurfacePaintTextures | null;
  /** While part of it is glass */
  glass?: { uniforms: GlassUniforms; shadow: GlassShadow };
  joints?: Map<MannequinJoint, THREE.Group>;
  fingerJoints?: Map<string, { group: THREE.Group; restQuat: THREE.Quaternion }>;
  subJoints?: Map<string, { group: THREE.Group; rest: [number, number, number] }>;
  subPoseKey?: string;
  bones?: Map<string, { bone: THREE.Bone; rest: [number, number, number] }>;
  bonePoseKey?: string;
  body?: THREE.Group;
  poseKey?: string;
  paintRevision?: number;
  paintFile?: string;
  paintChannel?: number;
  /** The materials before any paint was put on them */
  unpainted?: Array<{ side: THREE.Side; alphaTest: number; flatShading: boolean; roughness: number; metalness: number }>;
  color?: string;
  /** Built-in model: its skin follows the joints; `clay` is the look its texture was made for */
  figure?: FigureSkin & { asset: FigureAsset; clay?: boolean; texture: THREE.CanvasTexture | null;
    mrTexture: THREE.CanvasTexture | null; emissiveTexture: THREE.CanvasTexture | null;
    outline: THREE.MeshBasicMaterial; flat: THREE.MeshBasicMaterial; depth: THREE.MeshBasicMaterial; print: THREE.Mesh | null };
  /** Model file still loading: the simple shape stands in */
  waitingFor?: string;
  /** Imported model whose file is not on this device: a stand-in box, rebuilt when a file arrives */
  standIn?: { epoch: number };
}

const signatureOf = (o: Obj3D) =>
  `${o.kind}|${o.prop ?? ''}${o.modelled ? '+' : ''}|${o.modelHash ?? ''}|${o.build ?? 1}|${o.mannequinPreset ?? ''}|${o.bodyShape ? JSON.stringify(o.bodyShape) : ''}`;

/** Outline for smooth figures: the back faces, pushed out along the surface */
function hullMaterial(color: THREE.Color, thickness = 0) {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  const width = { value: thickness };
  m.userData.width = width;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.hullWidth = width;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float hullWidth;')
      .replace('#include <begin_vertex>', 'vec3 transformed = position + normal * hullWidth;');
    // Its colour is the line colour; the texture only cuts the shape out
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#ifdef USE_MAP\ndiffuseColor.a *= texture2D( map, vMapUv ).a;\n#endif');
  };
  return m;
}

/** Widest area (metres from the camera's spot, each way) one shadow map covers */
const SHADOW_REACH = 12;
const SHADOW_DEPTH = 80;

export class Scene3DGraph {
  readonly scene = new THREE.Scene();
  readonly objects = new THREE.Group();
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x8a8f99, 0.7);
  readonly ambient = new THREE.AmbientLight(0xdbeafe, 0.45);
  readonly sun = new THREE.DirectionalLight(0xffffff, 2.2);
  readonly shadowCatcher: THREE.Mesh;
  readonly floorGrid: THREE.GridHelper;
  private entries = new Map<string, Entry>();
  private style: OverlayStyle = 'shaded';
  private lineColor = new THREE.Color('#1f2937');
  private onAsyncChange: () => void;
  /** What the scene shown last is still loading (models, bodies, a surroundings picture) */
  readonly loading = new Set<Promise<unknown>>();
  private celKey = '';
  private celTexture: THREE.DataTexture | null = null;
  private envKey = '';
  private envTexture: THREE.Texture | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private pmrem: THREE.PMREMGenerator | null = null;
  private lastLight: Scene3DLight | null = null;
  /** Shows only this part of the paint (null = everything, as usual) */
  channelView: ChannelView | null = null;
  private smoothLineartMat = hullMaterial(this.lineColor, 0.0075);
  private fineLineartMat = hullMaterial(this.lineColor, 0.00035);
  private outlineMat = new THREE.MeshBasicMaterial({ color: 0x111827, side: THREE.BackSide });

  private waitFor(job: Promise<unknown>) {
    const settled: Promise<unknown> = job.catch(() => undefined).then(() => { this.loading.delete(settled); });
    this.loading.add(settled);
  }

  attachRenderer(renderer: THREE.WebGLRenderer) {
    this.pmrem?.dispose();
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.envKey = '';
  }

  disposeResources() {
    this.grayModel.dispose();
    this.fineLineartMat.dispose();
    this.forgetPaintTargets();
    this.surroundPass?.dispose();
    this.surroundPass = null;
    this.glassPass?.dispose();
    this.glassPass = null;
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.envTexture?.dispose();
    this.envTexture = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.celTexture?.dispose();
    this.celTexture = null;
  }

  private forgetPaintTargets = registerPaintTargets((id) => this.paintTarget(id));

  /** What the painter needs to know about an object: its triangles as they stand, and what it wore before */
  paintTarget(id: string): PaintTarget | null {
    const e = this.entries.get(id);
    if (!e || e.standIn || e.waitingFor) return null;
    const own = e.figure?.texture;
    const seeds = e.bones || (e.parametric && !e.clayMode) ? modelSeeds(e.root) : [];
    if (own) seeds.push({ image: own.image as CanvasImageSource, color: '#ffffff',
      rect: [0, 0, 1, e.figure?.mesh.geometry.hasAttribute('uv3') ? .75 : 1] });
    return { objId: id, savedId: e.paintFile, baseColor: e.color ?? '#c8ccd4', seeds, geometry: worldGeometry(e.pivotHolder) };
  }

  constructor(onAsyncChange: () => void = () => {}) {
    this.onAsyncChange = onAsyncChange;
    this.scene.add(this.objects, this.hemi, this.ambient, this.sun, this.sun.target, this.veil, this.veil.target);
    this.veil.castShadow = true;
    this.veil.visible = false;
    this.veil.shadow.mapSize.set(1024, 1024);
    this.veil.shadow.radius = 1.6;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048); // fitShadows() keeps it on the objects, so phones get the same edge
    this.sun.shadow.camera.near = 0.5;
    this.sun.shadow.camera.far = SHADOW_DEPTH;
    this.sun.shadow.radius = 1.6;
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), mixGlassShadow(new THREE.ShadowMaterial({ opacity: 0.32 })));
    this.shadowCatcher.rotation.x = -Math.PI / 2;
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.userData.helper = true;
    this.scene.add(this.shadowCatcher);
    this.floorGrid = new THREE.GridHelper(40, 40, 0x6366f1, 0x64748b);
    this.floorGrid.position.y = 0.002;
    this.floorGrid.visible = false;
    this.floorGrid.userData.helper = true;
    this.floorGrid.raycast = () => {};
    const gm = this.floorGrid.material;
    if (Array.isArray(gm)) gm.forEach((m) => { m.transparent = true; m.opacity = 0.36; });
    else { gm.transparent = true; gm.opacity = 0.36; }
    this.scene.add(this.floorGrid);
  }

  getEntryRoot(id: string) {
    return this.entries.get(id)?.root ?? null;
  }

  getJoint(id: string, joint: MannequinJoint) {
    return this.entries.get(id)?.joints?.get(joint) ?? null;
  }

  /**
   * Compute the exact Y position so `targetId`'s lowest world-space point rests flush on either
   * an underlying 3D mesh surface (e.g. a building floor, stairs, or table) or the default floor plane (Y = 0).
   */
  computeSnapY(targetId: string, scene: Scene3D): number | null {
    this.sync(scene);
    this.objects.updateMatrixWorld(true);
    const entry = this.entries.get(targetId);
    if (!entry) return null;
    const targetObj = scene.objects.find((o) => o.id === targetId);
    if (!targetObj) return null;

    // Measure tight world bounding box of the target object (excluding edge/outline helper meshes)
    const box = new THREE.Box3();
    entry.root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.edgeOf || mesh.userData.outlineOf || mesh.userData.helper) return;
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        const mb = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
        box.union(mb);
      }
    });
    if (box.isEmpty()) return 0;

    // Collect candidate supporting meshes from all OTHER visible 3D objects
    const otherMeshes: THREE.Object3D[] = [];
    for (const [id, other] of this.entries) {
      if (id === targetId || !other.root.visible) continue;
      other.root.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh && mesh.visible && !mesh.userData.edgeOf && !mesh.userData.outlineOf && !mesh.userData.helper) {
          otherMeshes.push(mesh);
        }
      });
    }

    const hitYs: number[] = [];
    if (otherMeshes.length > 0) {
      const cx = (box.min.x + box.max.x) * 0.5;
      const cz = (box.min.z + box.max.z) * 0.5;
      const rx = Math.max(0.02, (box.max.x - box.min.x) * 0.35);
      const rz = Math.max(0.02, (box.max.z - box.min.z) * 0.35);
      const samplePoints: Array<[number, number]> = [
        [cx, cz],
        [cx - rx, cz - rz],
        [cx + rx, cz - rz],
        [cx - rx, cz + rz],
        [cx + rx, cz + rz],
      ];
      const raycaster = new THREE.Raycaster();
      const down = new THREE.Vector3(0, -1, 0);
      const startY = Math.max(box.max.y + 0.5, 50);
      for (const [sx, sz] of samplePoints) {
        raycaster.set(new THREE.Vector3(sx, startY, sz), down);
        const hits = raycaster.intersectObjects(otherMeshes, false);
        for (const h of hits) {
          hitYs.push(h.point.y);
        }
      }
    }

    return resolveSnapTargetY({
      currentPosY: targetObj.position[1],
      worldMinY: box.min.y,
      worldMaxY: box.max.y,
      hitYs,
      floorY: 0,
    });
  }

  private ensureCelTexture(light: Scene3DLight): THREE.DataTexture | null {
    if (light.shading === 'smooth') return null;
    // Higher light intensity (> 1) pushes the terminator backward (smaller threshold -> wider 2/3-tone lit area);
    // lower intensity (< 1) pulls it forward so shadows grow naturally.
    const effectiveThreshold = Math.max(0.04, Math.min(0.96, light.celThreshold + (1.0 - light.intensity) * 0.24));
    const key = `${light.shading}|${light.sharpness.toFixed(3)}|${effectiveThreshold.toFixed(3)}|${light.shadowColor}`;
    if (key === this.celKey && this.celTexture) return this.celTexture;
    this.celKey = key;
    this.celTexture?.dispose();
    const data = buildCelGradientData(light.shading, light.sharpness, effectiveThreshold, light.shadowColor, 256);
    const tex = new THREE.DataTexture(data, 256, 1, THREE.RGBAFormat);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.celTexture = tex;
    return tex;
  }

  private applyEnvTexture(rawTex: THREE.Texture) {
    rawTex.mapping = THREE.EquirectangularReflectionMapping;
    rawTex.colorSpace = THREE.SRGBColorSpace;
    rawTex.needsUpdate = true;
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.envTexture?.dispose();
    if (this.pmrem) {
      const rt = this.pmrem.fromEquirectangular(rawTex);
      rawTex.dispose();
      this.envRenderTarget = rt;
      this.envTexture = rt.texture;
      this.scene.environment = rt.texture;
    } else {
      this.envTexture = rawTex;
      this.scene.environment = rawTex;
    }
  }

  private ensureEnvironment(light: Scene3DLight) {
    const amb = light.ambient;
    const key = amb.mode === 'image'
      ? `image|${amb.imageDataUrl ?? ''}`
      : amb.mode === 'preset'
        ? `preset|${amb.preset}`
        : `color|${amb.color}`;
    if (key === this.envKey && this.envTexture) return;
    this.envKey = key;
    if (amb.mode === 'image' && amb.imageDataUrl && typeof Image !== 'undefined') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const targetKey = key;
      img.onload = () => {
        if (this.envKey !== targetKey) return;
        this.applyEnvTexture(new THREE.Texture(img));
        this.onAsyncChange();
      };
      this.waitFor(new Promise((done) => { img.addEventListener('load', done); img.addEventListener('error', done); }));
      img.src = amb.imageDataUrl;
      return;
    }
    if (typeof document === 'undefined') return;
    const preset: AmbientPresetId = amb.mode === 'preset' ? amb.preset : 'metallicStudio';
    const canvas = buildEnvironmentCanvas(preset, amb.mode === 'color' ? amb.color : undefined);
    this.applyEnvTexture(new THREE.CanvasTexture(canvas));
  }

  sync(scene: Scene3D) {
    const light = scene.light;
    this.lastLight = light;
    const celTex = this.ensureCelTexture(light);
    this.ensureEnvironment(light);

    const seen = new Set<string>();
    for (const o of scene.objects) {
      seen.add(o.id);
      let e = this.entries.get(o.id);
      const signature = signatureOf(o);
      if (!e || e.signature !== signature || (e.standIn && e.standIn.epoch !== scene3dStore.getModelEpoch())
        || (e.waitingFor && getAsset(e.waitingFor))) {
        if (e) this.dispose(o.id);
        e = this.build(o, signature);
        this.entries.set(o.id, e);
      }
      e.root.position.set(...o.position);
      e.root.rotation.set(o.rotation[0] * DEG, o.rotation[1] * DEG, o.rotation[2] * DEG, 'XYZ');
      e.root.scale.set(...o.scale);
      e.root.visible = this.computeObjectVisibility(o, scene);
      const pv = o.pivot ?? [0, 0, 0];
      e.pivotHolder.position.set(-pv[0], -pv[1], -pv[2]);

      if (e.figure) this.dressFigure(e, isClay(o));
      let restyle = false;
      if (e.parametric) {
        const pKey = JSON.stringify({ p: o.propParams ?? null, clay: isClay(o) });
        if (e.propParamsKey !== pKey) {
          const geoChanged = e.parametric.update(o, isClay(o));
          e.propParamsKey = pKey;
          restyle = e.clayMode !== isClay(o) || geoChanged;
          e.clayMode = isClay(o);
          if (geoChanged) {
            const stale: THREE.LineSegments[] = [];
            e.root.traverse(mesh => {
              if (!mesh.userData.keepMaterial || !mesh.userData.edges) return;
              stale.push(mesh.userData.edges);
              delete mesh.userData.edges;
            });
            for (const line of stale) {
              line.removeFromParent();
              line.geometry.dispose();
            }
          }
        }
      }
      e.color = o.color;
      e.paintFile = o.paintTextureId;
      const paint = (getSurfacePaintTextures(o.id, o.paintTextureId) as SurfacePaintTextures | null) ?? null;
      e.paint = paint;
      const paintChanged = (paint?.revision ?? -1) !== (e.paintRevision ?? -1);
      if (paintChanged) {
        const hadPaint = (e.paintRevision ?? -1) > 0;
        const nowHasPaint = (paint?.revision ?? -1) > 0;
        e.paintRevision = paint?.revision ?? -1;
        this.bindPaintTextures(e, paint, o.color);
        if ((o.kind === 'model' || e.parametric) && hadPaint !== nowHasPaint) restyle = true;
      }
      const normal = o.normalDisabled ? null : paint?.normalMap ?? null;
      for (const material of [e.material, e.toonMaterial]) {
        if (material.normalMap !== normal) {
          material.normalMap = normal;
          material.needsUpdate = true;
        }
        material.normalScale.set(...normalXY(o));
      }
      if (restyle) this.applyStyleTo(e.root, e);
      if (!paint) {
        const tint = e.figure?.texture && !isClay(o) ? '#ffffff' : o.color;
        e.material.color.set(tint);
        e.toonMaterial.color.set(tint);
        e.unlitMaterial.color.set(tint);
      } else {
        e.material.color.set('#ffffff');
        e.toonMaterial.color.set('#ffffff');
        e.unlitMaterial.color.set('#ffffff');
      }
      if (e.toonMaterial.gradientMap !== celTex) {
        e.toonMaterial.gradientMap = celTex;
        e.toonMaterial.needsUpdate = true;
      }
      const envBoost = light.ambient.mode === 'preset'
        ? AMBIENT_PRESET_PALETTES[light.ambient.preset].envIntensity
        : 1.35;
      lightFoil(e.material, light.azimuth, light.elevation);
      lightFoil(e.toonMaterial, light.azimuth, light.elevation);
      e.material.envMapIntensity = Math.max(0.35, envBoost * (0.9 + light.ambient.intensity * 1.15));
      if (e.figure?.mrTexture && !e.figure.clay && !(e.paintRevision && e.paintRevision > 0)) {
        e.material.envMapIntensity = Math.max(1.25, e.material.envMapIntensity);
      }

      if (o.kind === 'mannequin') this.applyPose(e, o);
      if (o.kind === 'prop' && e.subJoints && e.subJoints.size > 0) this.applySubPose(e, o);
      if (o.kind === 'model' && e.bones && e.bones.size > 0) this.applyModelBonePose(e, o);
    }
    for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.dispose(id);

    const el = light.elevation * DEG;
    const az = light.azimuth * DEG;
    this.sun.target.position.set(0, 0, 0); // fitShadows() moves both; the direction is what counts
    this.sun.position.set(Math.cos(el) * Math.sin(az) * 30, Math.sin(el) * 30, Math.cos(el) * Math.cos(az) * 30);
    this.sun.color.set(light.color);
    this.sunPower = light.receiveLight ? 2.4 * light.intensity : 0;
    this.sun.intensity = this.sunPower;
    this.sun.castShadow = light.shadows && light.receiveLight;
    this.shadowCatcher.visible = light.shadows && this.style === 'shaded';

    const amb = light.ambient;
    const isCel = light.shading !== 'smooth';
    // In cel mode, keep diffuse ambient restrained so 2-tone / 3-tone hard shadow splits stay crisp and dramatic
    const celAmbScale = isCel ? 0.24 : 1.0;
    if (amb.mode === 'preset') {
      const pal = AMBIENT_PRESET_PALETTES[amb.preset];
      this.hemi.color.set(pal.sky);
      this.hemi.groundColor.set(pal.ground);
      this.hemi.intensity = light.receiveLight ? (0.45 + amb.intensity * 0.95) * celAmbScale : 0;
      this.ambient.color.set(pal.sky);
      this.ambient.intensity = light.receiveLight ? amb.intensity * 0.35 * celAmbScale : 0;
    } else {
      this.hemi.color.set(amb.color);
      this.hemi.groundColor.set(light.shadowColor);
      this.hemi.intensity = light.receiveLight ? (0.35 + amb.intensity * 0.7) * celAmbScale : 0;
      this.ambient.color.set(amb.color);
      this.ambient.intensity = light.receiveLight ? amb.intensity * 0.55 * celAmbScale : 0;
    }

    this.lineColor.set(scene.overlay.lineColor);
    this.outlineMat.color.set(scene.overlay.lineColor);
    for (const e of this.entries.values()) this.applyStyleTo(e.root, e);
    paintBeforeDraw(this);
    const lightSig = `${light.azimuth.toFixed(1)},${light.elevation.toFixed(1)},${light.intensity.toFixed(2)},${light.color},${light.shading},${light.shadows ? 1 : 0},${light.ambient.mode}:${light.ambient.preset}:${light.ambient.color}:${light.ambient.intensity.toFixed(2)}`;
    this.lastSurroundSceneSignature = buildSurroundSceneSignature(
      scene.objects.map((obj) => {
        const entry = this.entries.get(obj.id);
        return {
          id: obj.id,
          visible: entry?.root.visible ?? obj.visible,
          position: obj.position,
          rotation: obj.rotation,
          scale: obj.scale,
          color: obj.color,
          paintRevision: entry?.paintRevision ?? -1,
          poseKey: entry?.poseKey ?? entry?.subPoseKey,
        };
      }),
      lightSig,
    );
  }

  private surroundPass: SurroundingReflectionPass | null = null;
  private lastSurroundSceneSignature = '';

  /**
   * Captures surrounding-scene CubeMaps for metal/foil/glass objects whose `foil.surround > 0`.
   * Reuses cached maps during interactive drags (`interactive: true`) and re-captures when idle.
   */
  prepareSurroundings(renderer: THREE.WebGLRenderer, eye: THREE.Vector3, o: { size: number; phone?: boolean; interactive?: boolean; force?: boolean }) {
    const light = this.lastLight;
    const enabled = this.style === 'shaded' && !this.channelView && light?.receiveLight !== false && light?.surroundReflections !== false;
    const targets: ReflectiveObjectTarget[] = [];
    let anyActive = false;
    for (const [id, e] of this.entries.entries()) {
      const rawStrength = e.paint?.foil?.surround ?? 0;
      const strength = resolveSurroundStrength(rawStrength, enabled);
      if (strength > 0.0005 && e.root.visible) anyActive = true;
      if (e.paint?.foil || e.glass) {
        targets.push({
          id,
          root: e.root,
          materials: [e.material, e.toonMaterial],
          glassUniforms: e.glass?.uniforms,
          strength,
        });
      }
    }
    if (!anyActive && !this.surroundPass) return;
    this.surroundPass ??= new SurroundingReflectionPass();
    const groundColor = light?.ambient.mode === 'preset'
      ? AMBIENT_PRESET_PALETTES[light.ambient.preset].ground
      : (light?.shadowColor ?? '#64748b');
    this.surroundPass.prepare(renderer, this.scene, eye, targets, {
      size: o.size,
      phone: o.phone,
      interactive: o.interactive,
      force: o.force,
      groundColor,
      sceneSignature: this.lastSurroundSceneSignature,
    });
  }

  private glassPass: GlassPass | null = null;
  /**
   * Glass objects need to see what is behind them first. Call after `sync` and `setStyle`, before drawing.
   * `backdrop`: the colour already on screen, when the picture is not transparent.
   */
  prepareGlass(renderer: THREE.WebGLRenderer, eye: THREE.Vector3, o: { size: number; phone?: boolean; final?: boolean; backdrop?: THREE.Color | null }) {
    if (this.style !== 'shaded' || this.channelView || this.lastLight?.receiveLight === false) return;
    const objects = [...this.entries.values()].flatMap((e) => (e.glass && e.root.visible ? [{ root: e.root, uniforms: e.glass.uniforms }] : []));
    if (!objects.length) return;
    const sun = this.sun.position.clone().sub(this.sun.target.position);
    this.glassPass ??= new GlassPass();
    this.glassPass.prepare(renderer, this.scene, eye, objects, { ...o, steps: o.final ? 110 : o.phone ? 32 : 60, turn: Math.atan2(sun.x, sun.z) / (2 * Math.PI) });
  }

  private bindGlass(e: Entry, paint: SurfacePaintTextures | null) {
    const map = paint?.glassMap ?? null;
    const uniforms = showGlass({ smooth: e.material, cel: e.toonMaterial }, map, paint, e.glass?.uniforms);
    if (!uniforms) {
      e.glass?.shadow.dispose();
      e.glass = undefined;
      return;
    }
    e.glass ??= { uniforms, shadow: glassShadow(this.sun.shadow.camera) };
    e.glass.shadow.glass.value = map;
  }

  private bindPaintTextures(e: Entry, paint: SurfacePaintTextures | null, baseColor: string) {
    const materials = [e.material, e.toonMaterial, e.unlitMaterial];
    if (paint) {
      e.unpainted ??= materials.map(({ side, alphaTest }) => ({ side, alphaTest, flatShading: e.material.flatShading, roughness: e.material.roughness, metalness: e.material.metalness }));
      const foil = paint.foil;
      if (foil) {
        showFoil(e.material, foil);
        showFoil(e.toonMaterial, foil, { leaf: paint.bumpMap, surf: paint.mrMap });
      }
      const channel = e.bones || e.figure?.mesh.geometry.hasAttribute('uv3') ? 3 : 0;
      for (const map of [paint.albedoMap, paint.mrMap, paint.bumpMap, paint.normalMap, paint.glowMap, paint.glassMap]) if (map) map.channel = channel;
      this.bindGlass(e, paint);
      const nextNormal = paint.normalMap ?? null;
      const nextGlow = paint.glowMap ?? null;
      const structureChanged = e.material.map !== paint.albedoMap || e.material.normalMap !== nextNormal || e.material.emissiveMap !== nextGlow || e.paintChannel !== channel;
      if (e.bones && e.paintChannel !== channel) {
        // Hair and leaves cut out of flat sheets stay cut out
        let cutOut = 0;
        e.root.traverse((n) => {
          const own = [(n as THREE.Mesh).userData.ownMaterial ?? (n as THREE.Mesh).material].flat()[0] as THREE.Material | undefined;
          if (own && (own.alphaTest > 0 || (own.transparent && (own as THREE.MeshStandardMaterial).map))) cutOut = own.alphaTest || 0.5;
        });
        for (const m of [e.material, e.toonMaterial, e.unlitMaterial]) m.alphaTest = cutOut;
      }
      e.paintChannel = channel;
      e.material.emissiveIntensity = 1;
      e.material.map = paint.albedoMap;
      e.material.roughnessMap = paint.mrMap;
      e.material.metalnessMap = e.glass ? null : paint.mrMap; // glass reads both from one: there are 16 textures at most
      e.material.bumpMap = paint.bumpMap;
      e.material.bumpScale = paint.bumpScale;
      e.material.normalMap = nextNormal;
      for (const m of [e.material, e.toonMaterial]) {
        // Figures: a little of their colour on the shaded side, see dressFigure
        const soft = !nextGlow && m === e.material && e.figure?.texture && !e.figure.clay && !e.figure.asset.pbr;
        m.emissiveMap = soft ? paint.albedoMap : nextGlow;
        m.emissive.set(nextGlow ? '#ffffff' : soft ? '#3c3c3c' : '#000000');
      }
      e.material.roughness = 1.0;
      e.material.metalness = 1.0;
      e.material.flatShading = false;
      e.material.side = THREE.DoubleSide;
      e.toonMaterial.map = paint.albedoMap;
      e.toonMaterial.side = THREE.DoubleSide;
      e.unlitMaterial.map = paint.albedoMap;
      e.unlitMaterial.side = THREE.DoubleSide;
      // Only trigger GPU shader recompile when first binding textures; subsequent paint dabs upload via texture.needsUpdate!
      if (structureChanged) {
        e.material.needsUpdate = true;
        e.toonMaterial.needsUpdate = true;
        e.unlitMaterial.needsUpdate = true;
      }
    } else if (e.material.map !== (e.figure?.texture ?? null) || e.material.normalMap !== null) {
      this.bindGlass(e, null);
      const own = e.figure?.texture ?? null;
      materials.forEach((m, i) => Object.assign(m, e.unpainted && { side: e.unpainted[i].side, alphaTest: e.unpainted[i].alphaTest }));
      if (e.unpainted) {
        const { flatShading, roughness, metalness } = e.unpainted[0];
        Object.assign(e.material, { flatShading, roughness, metalness });
      }
      e.paintChannel = undefined;
      e.material.map = own;
      e.material.roughnessMap = null;
      e.material.metalnessMap = null;
      e.material.bumpMap = null;
      e.material.normalMap = null;
      for (const m of [e.material, e.toonMaterial]) {
        const soft = m === e.material && own && !e.figure?.clay;
        m.emissiveMap = soft ? own : null;
        m.emissive.set(soft ? '#3c3c3c' : '#000000');
      }
      if (e.figure?.asset.pbr) this.applyFigurePbr(e);
      e.material.color.set(baseColor);
      e.toonMaterial.map = own;
      e.unlitMaterial.map = own;
      e.material.needsUpdate = true;
      e.toonMaterial.needsUpdate = true;
      e.unlitMaterial.needsUpdate = true;
    }
  }

  /**
   * Wraps the shadow map around the visible objects as the light sees them, so its pixels are spent on
   * them and not on empty floor (a lone figure used to get a few dozen, which showed as blocks). Big
   * scenes keep a `SHADOW_REACH` window in front of the camera at (x, z). Call after `sync`.
   */
  fitShadows(x: number, z: number) {
    const sun = this.sun;
    const cam = sun.shadow.camera;
    const offset = sun.position.clone().sub(sun.target.position);
    sun.target.position.set(x, 0, z - 4);
    sun.position.copy(sun.target.position).add(offset);
    const view = new THREE.Matrix4().lookAt(sun.position, sun.target.position, sun.up).setPosition(sun.position).invert();
    this.objects.updateMatrixWorld(true);
    const area = new THREE.Box3();
    const sphere = new THREE.Sphere();
    const reach = new THREE.Vector3();
    this.objects.traverseVisible((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry || mesh.userData.edgeOf || mesh.userData.outlineOf || mesh.userData.helper) return;
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld).applyMatrix4(view);
      if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) return;
      // Bones can carry a posed mesh outside its resting bounds
      reach.setScalar(sphere.radius * ((mesh as THREE.SkinnedMesh).isSkinnedMesh ? 1.35 : 1));
      area.expandByPoint(sphere.center.clone().add(reach));
      area.expandByPoint(sphere.center.sub(reach));
    });
    const side = (min: number, max: number): [number, number] => {
      if (!(max > min)) return [-1, 1];
      const pad = (max - min) * 0.02 + 0.02;
      const lo = Math.max(-SHADOW_REACH, min - pad), hi = Math.min(SHADOW_REACH, max + pad);
      return hi - lo > 0.05 ? [lo, hi] : [-SHADOW_REACH, SHADOW_REACH];
    };
    [cam.left, cam.right] = side(area.min.x, area.max.x);
    [cam.bottom, cam.top] = side(area.min.y, area.max.y);
    cam.updateProjectionMatrix();
    // Offsets follow the pixel size: large enough to stop a surface shadowing itself, small enough to keep contact
    const pixel = Math.max(cam.right - cam.left, cam.top - cam.bottom) / sun.shadow.mapSize.x;
    sun.shadow.bias = -(0.0015 + pixel) / (SHADOW_DEPTH - cam.near);
    sun.shadow.normalBias = 0.002 + pixel * 1.5;
    this.fitVeil();
  }

  /**
   * Glass throws a dark rim and a pale middle. One shadow cannot be both, so with glass in the scene a part of
   * the sun's light comes from a second sun at the same place: glass blocks all of that one, and only its rim blocks the first.
   */
  private veil = new THREE.DirectionalLight();
  private sunPower = 0;
  private fitVeil() {
    const { sun, veil } = this;
    veil.visible = sun.castShadow && this.style === 'shaded' && !this.channelView && [...this.entries.values()].some((e) => e.glass && e.root.visible);
    sun.intensity = this.sunPower * (veil.visible ? 1 - GLASS_VEIL : 1);
    if (!veil.visible) return;
    veil.intensity = this.sunPower * GLASS_VEIL;
    veil.color.copy(sun.color);
    veil.position.copy(sun.position);
    veil.target.position.copy(sun.target.position);
    const { left, right, top, bottom, near, far } = sun.shadow.camera;
    Object.assign(veil.shadow.camera, { left, right, top, bottom, near, far }).updateProjectionMatrix();
    veil.shadow.bias = sun.shadow.bias * 2;
    veil.shadow.normalBias = sun.shadow.normalBias * 2;
  }

  private wearModel(figure: FigureSkin, asset: FigureAsset): NonNullable<Entry['figure']> {
    let print: THREE.Mesh | null = null;
    if (asset.lines) {
      const map = new THREE.CanvasTexture(asset.lines);
      map.anisotropy = 4;
      print = new THREE.Mesh(figure.mesh.geometry, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      print.userData.edgeOf = true;
      print.raycast = () => {};
      print.renderOrder = 2;
      print.visible = false;
      figure.mesh.add(print);
    }
    return {
      mesh: figure.mesh, updateSkin: figure.updateSkin, asset, texture: null, mrTexture: null, emissiveTexture: null, print,
      outline: hullMaterial(this.outlineMat.color), flat: hullMaterial(this.lineColor),
      depth: new THREE.MeshBasicMaterial({
        colorWrite: false, side: THREE.DoubleSide,
        ...(figure.mesh.userData.hardEdges ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}),
      }),
    };
  }

  private applyFigurePbr(e: Entry) {
    const f = e.figure!, m = e.material;
    const mr = f.clay ? null : f.mrTexture;
    const glow = mr ? f.emissiveTexture : null;
    m.roughnessMap = m.metalnessMap = mr;
    m.roughness = mr ? 1 : .68;
    m.metalness = mr ? 1 : .04;
    m.emissiveMap = glow;
    m.emissive.set(glow ? '#ffffff' : '#000000');
    m.emissiveIntensity = glow ? .85 : 1;
  }

  /** Gives a figure its own colours, or the pale clay look */
  private dressFigure(e: Entry, clay: boolean) {
    const f = e.figure!;
    if (f.clay === clay) return;
    f.clay = clay;
    const picture = clay ? f.asset.clay : f.asset.texture;
    if (!picture) return;
    const old = f.texture;
    f.texture = clay && f.mesh.geometry.hasAttribute('uv3') ? null : new THREE.CanvasTexture(picture);
    if (f.texture) {
      f.texture.colorSpace = THREE.SRGBColorSpace;
      f.texture.anisotropy = 4;
    }
    if (!clay && f.asset.pbr && !f.mrTexture) {
      f.mrTexture = new THREE.CanvasTexture(f.asset.pbr);
      f.mrTexture.colorSpace = THREE.NoColorSpace;
      f.mrTexture.anisotropy = 4;
      const glow = buildFigureEmissiveCanvas(picture, f.asset.pbr);
      if (glow) {
        f.emissiveTexture = new THREE.CanvasTexture(glow);
        f.emissiveTexture.colorSpace = THREE.SRGBColorSpace;
      }
    }
    // Keep the underlying figure ready for undo, even when paint owns the visible maps.
    const painted = e.paintRevision !== undefined && e.paintRevision > 0;
    const visible = painted ? [] : [e.material, e.toonMaterial, e.unlitMaterial];
    for (const m of [...visible, f.outline, f.flat, f.depth]) {
      if (m.map === old || !m.map) m.map = f.texture;
      m.alphaTest = 0.45; // clothes and hair are cut out of their texture
      m.side = m === f.outline ? THREE.BackSide : THREE.DoubleSide;
      m.needsUpdate = true;
    }
    old?.dispose();
    if (painted) return;
    if (f.asset.pbr) this.applyFigurePbr(e);
    else {
      // A little of its own colour on the shaded side, so faces stay readable
      e.material.emissive.set(clay ? '#000000' : '#3c3c3c');
      e.material.emissiveMap = clay ? null : f.texture;
    }
  }

  /** Computes object visibility including one-click hide walls and automatic camera-side wall culling */
  private computeObjectVisibility(o: Obj3D, scene: Scene3D): boolean {
    if (!o.visible) return false;
    if (!o.wallRole) return true;
    if (scene.wallsHidden) return false;
    if (!scene.autoHideWalls) return true;
    // Camera position in world space
    const camX = scene.camera.x;
    const camY = scene.camera.height;
    const camZ = scene.camera.z;
    // Determine wall inward-facing normal by role (rotated by object's Y rotation if any)
    if (o.wallRole === 'ceiling') {
      return camY < o.position[1] - 0.15;
    }
    const inward: [number, number, number] =
      o.wallRole === 'north' ? [0, 0, 1]
      : o.wallRole === 'south' ? [0, 0, -1]
      : o.wallRole === 'west' ? [1, 0, 0]
      : [-1, 0, 0];
    // Vector from wall anchor to camera; if dot(inward, cam - wall) < 0, camera is behind this wall -> cull it!
    const dx = camX - o.position[0];
    const dz = camZ - o.position[2];
    const dot = inward[0] * dx + inward[2] * dz;
    return dot >= -0.15;
  }

  private applySubPose(e: Entry, o: Obj3D) {
    if (!e.subJoints) return;
    const key = JSON.stringify(o.subPose ?? {});
    if (e.subPoseKey === key) return;
    e.subPoseKey = key;
    for (const [name, { group, rest }] of e.subJoints.entries()) {
      const delta = o.subPose?.[name];
      if (delta) {
        group.rotation.set(rest[0] + delta[0] * DEG, rest[1] + delta[1] * DEG, rest[2] + delta[2] * DEG, 'XYZ');
      } else {
        group.rotation.set(rest[0], rest[1], rest[2], 'XYZ');
      }
    }
    if (e.figure) {
      e.root.updateMatrixWorld(true);
      e.figure.updateSkin();
      // An animal sits and lies on the ground, whatever the pose
      if (o.prop === 'posable_cat') e.figure.mesh.parent!.position.y = -e.figure.mesh.geometry.boundingBox!.min.y;
    }
  }

  private build(o: Obj3D, signature: string): Entry {
    const smoothMannequin = o.kind === 'mannequin' && (o.mannequinPreset ?? 'block_figure') !== 'block_figure';
    const smoothSurface =
      smoothMannequin || o.modelled || isVehicleProp(o.prop) || o.prop === 'desk_lamp' || o.prop === 'drawer_cabinet' ||
      o.prop === 'folded_card' || o.prop === 'flat_card' || o.prop === 'plane' ||
      o.prop === 'mug' || o.prop === 'sphere' || o.prop === 'cylinder' ||
      o.prop === 'cone' || o.prop === 'capsule' || o.prop === 'torus' ||
      o.prop === 'anime_head' || o.prop === 'hand_15joint' || o.prop === 'posable_cat' ||
      o.prop === 'coffee_cup' || o.prop === 'umbrella' || o.prop?.startsWith('book_');
    const doubleSide = o.prop === 'folded_card' || o.prop === 'flat_card' || o.prop === 'plane';
    const material = new THREE.MeshStandardMaterial({
      color: o.color,
      roughness: smoothSurface ? 0.68 : 0.85,
      metalness: 0.04,
      flatShading: !smoothSurface,
      side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    });
    const toonMaterial = new THREE.MeshToonMaterial({
      color: o.color,
      gradientMap: this.celTexture,
      side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    });
    const unlitMaterial = new THREE.MeshBasicMaterial({
      color: o.color,
      side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    });
    const root = new THREE.Group();
    root.userData.objectId = o.id;
    const pivotHolder = new THREE.Group();
    pivotHolder.userData.objectId = o.id;
    root.add(pivotHolder);
    const entry: Entry = { root, pivotHolder, signature, material, toonMaterial, unlitMaterial };
    const file = modelFileOf(o);
    const asset = file ? getAsset(file) : null;
    if (file && !asset) {
      entry.waitingFor = file;
      this.waitFor(requestAsset(file).then((got) => { if (got) this.onAsyncChange(); }));
    }
    if (o.kind === 'mannequin') {
      const preset = o.mannequinPreset ?? 'block_figure';
      const figure = asset && buildFigureBody(preset, asset, o.bodyShape, material);
      const { body, joints } = figure ?? buildAnimeMannequin(preset, o.bodyShape, material);
      if (figure) {
        entry.figure = this.wearModel(figure, asset!);
        if (figure.fingerJoints.size > 0) entry.fingerJoints = figure.fingerJoints;
      }
      body.scale.setScalar(o.build ?? 1);
      pivotHolder.add(body);
      entry.body = body;
      entry.joints = joints;
    } else if (o.kind === 'prop') {
      const model = asset && buildPropModel(asset, material);
      if (model) entry.figure = this.wearModel(model, asset!);
      const parts = new THREE.Group();
      entry.parametric = createParametricPropController(o, parts, material, Boolean(model));
      if (entry.parametric) {
        if (isBookAtlasLoading() && (o.prop === 'bookshelf' || o.prop === 'book_hardcover'
          || o.prop === 'book_paperback' || o.prop === 'book_open')) {
          this.waitFor(waitForBookAtlas().then(() => this.onAsyncChange()));
        }
        entry.clayMode = isClay(o);
        entry.propParamsKey = JSON.stringify({ p: o.propParams ?? null, clay: entry.clayMode });
        if (o.prop === 'bookshelf') pivotHolder.add(parts);
        if (model && o.prop === 'katana') {
          // Keep the original skin UVs intact. Reserve the upper quarter of the paint atlas for the saya.
          const uv = model.mesh.geometry.getAttribute('uv').clone();
          for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * .75);
          model.mesh.geometry.setAttribute('uv3', uv);
          pivotHolder.add(parts);
        }
      }
      const built: { group: THREE.Group; subJoints?: Map<string, THREE.Group> } = model ??
        (entry.parametric && o.prop !== 'bookshelf' ? { group: parts } : buildProp(o.prop ?? 'box', material, o.modelled === true));
      pivotHolder.add(built.group);
      if (built.subJoints && built.subJoints.size > 0) {
        const subMap = new Map<string, { group: THREE.Group; rest: [number, number, number] }>();
        for (const [k, grp] of built.subJoints.entries()) {
          subMap.set(k, { group: grp, rest: [grp.rotation.x, grp.rotation.y, grp.rotation.z] });
        }
        entry.subJoints = subMap;
      }
    } else if (o.modelHash) {
      const wear = (template: THREE.Object3D) => {
        const copy = SkeletonUtils.clone(template);
        const bones = new Map<string, { bone: THREE.Bone; rest: [number, number, number] }>();
        let boneIdx = 0;
        copy.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.userData.keepMaterial = true;
          }
          const bone = child as THREE.Bone;
          if (bone.isBone) {
            const rawName = (bone.name || `Bone_${boneIdx}`).trim();
            const uniqueName = bones.has(rawName) ? `${rawName}_${boneIdx}` : rawName;
            boneIdx += 1;
            bones.set(uniqueName, { bone, rest: [bone.rotation.x, bone.rotation.y, bone.rotation.z] });
            bone.userData.modelBoneName = uniqueName;
          }
        });
        entry.bones = bones;
        entry.bonePoseKey = undefined;
        entry.paintRevision = undefined; // saved paint now goes on the model instead of the stand-in
        pivotHolder.add(copy);
        if (o.bonePose) this.applyModelBonePose(entry, o);
      };
      const ready = readModels.get(o.modelHash);
      if (ready) wear(ready);
      else {
        const standIn = buildStandIn(o, material);
        pivotHolder.add(standIn);
        entry.standIn = { epoch: scene3dStore.getModelEpoch() };
        this.waitFor(loadModelTemplate(o.modelHash).then((template) => {
          if (!template || this.entries.get(o.id) !== entry) return;
          pivotHolder.remove(standIn);
          standIn.geometry.dispose();
          (standIn.userData.edges as THREE.LineSegments | undefined)?.geometry.dispose();
          entry.standIn = undefined;
          wear(template);
          root.traverse((child) => { child.userData.objectId = o.id; });
          this.applyStyleTo(root, entry);
          this.onAsyncChange();
        }));
      }
    }
    root.traverse((child) => { child.userData.objectId = o.id; });
    this.objects.add(root);
    this.applyStyleTo(root, entry);
    return entry;
  }

  private applyPose(e: Entry, o: Obj3D) {
    const key = JSON.stringify(o.pose ?? {}) + '|' + JSON.stringify(o.fingerPose ?? {}) + '|' + (o.build ?? 1);
    if (!e.joints || !e.body || e.poseKey === key) return;
    e.poseKey = key;
    for (const id of MANNEQUIN_JOINTS) {
      const r = o.pose?.[id] ?? [0, 0, 0];
      e.joints.get(id)!.rotation.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ');
    }
    if (e.fingerJoints) applyFigureFingerPose(e.fingerJoints, o.fingerPose);
    // Set the figure down: its lowest point touches the ground, whatever the pose
    e.body.position.set(0, 0, 0);
    const saved = { p: e.root.position.clone(), r: e.root.rotation.clone(), s: e.root.scale.clone() };
    e.root.position.set(0, 0, 0);
    e.root.rotation.set(0, 0, 0);
    e.root.scale.set(1, 1, 1);
    e.root.updateMatrixWorld(true);
    e.figure?.updateSkin();
    const parentInverse = new THREE.Matrix4();
    if (e.root.parent) parentInverse.copy(e.root.parent.matrixWorld).invert();
    const box = new THREE.Box3();
    e.body.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.computeBoundingBox();
      const b = mesh.geometry.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(parentInverse, mesh.matrixWorld));
      box.union(b);
    });
    if (!box.isEmpty()) e.body.position.y = -box.min.y;
    e.root.position.copy(saved.p);
    e.root.rotation.copy(saved.r);
    e.root.scale.copy(saved.s);
  }

  private applyModelBonePose(e: Entry, o: Obj3D) {
    if (!e.bones || e.bones.size === 0) return;
    const key = JSON.stringify(o.bonePose ?? {});
    if (e.bonePoseKey === key) return;
    e.bonePoseKey = key;
    for (const [name, info] of e.bones) {
      const delta = o.bonePose?.[name];
      if (delta) {
        info.bone.rotation.set(
          info.rest[0] + delta[0] * DEG,
          info.rest[1] + delta[1] * DEG,
          info.rest[2] + delta[2] * DEG,
          'XYZ',
        );
      } else {
        info.bone.rotation.set(info.rest[0], info.rest[1], info.rest[2], 'XYZ');
      }
    }
  }

  getModelBoneNames(id: string): string[] {
    const bones = this.entries.get(id)?.bones;
    return bones ? [...bones.keys()] : [];
  }

  getModelBone(id: string, boneName: string): THREE.Bone | null {
    return this.entries.get(id)?.bones?.get(boneName)?.bone ?? null;
  }

  getModelBoneDeltaDeg(id: string, boneName: string): [number, number, number] | null {
    const info = this.entries.get(id)?.bones?.get(boneName);
    if (!info) return null;
    const r = (rad: number) => Math.round((rad / DEG) * 10) / 10;
    return [
      r(info.bone.rotation.x - info.rest[0]),
      r(info.bone.rotation.y - info.rest[1]),
      r(info.bone.rotation.z - info.rest[2]),
    ];
  }

  private dispose(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.objects.remove(e.root);
    e.material.dispose();
    e.toonMaterial.dispose();
    e.unlitMaterial.dispose();
    e.channelMaterial?.dispose();
    if (e.figure) {
      e.figure.mesh.geometry.dispose();
      e.figure.texture?.dispose();
      e.figure.mrTexture?.dispose();
      e.figure.emissiveTexture?.dispose();
      e.figure.outline.dispose();
      e.figure.flat.dispose();
      e.figure.depth.dispose();
      const print = e.figure.print?.material as THREE.MeshBasicMaterial | undefined;
      print?.map?.dispose();
      print?.dispose();
    }
    e.root.traverse((child) => {
      const edges = child.userData.edges as THREE.LineSegments | undefined;
      edges?.geometry.dispose();
    });
    e.parametric?.dispose();
    this.entries.delete(id);
  }

  // ---------------------------------------------------------------- styles

  setStyle(style: OverlayStyle) {
    if (this.style === style) return;
    this.style = style;
    for (const e of this.entries.values()) this.applyStyleTo(e.root, e);
  }

  private depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  private grayModel = new THREE.MeshStandardMaterial({ color: 0xbcbec4, roughness: 0.84, side: THREE.DoubleSide });
  private flat = new THREE.MeshBasicMaterial({ color: 0x1f2937 });
  private lineMaterial = new THREE.LineBasicMaterial({ color: 0x1f2937 });

  private applyStyleTo(root: THREE.Object3D, entry?: Entry) {
    this.flat.color.copy(this.lineColor);
    this.lineMaterial.color.copy(this.lineColor);
    this.smoothLineartMat.color.copy(this.lineColor);
    this.fineLineartMat.color.copy(this.lineColor);
    const light = this.lastLight;
    const useCel = Boolean(light && light.receiveLight && light.shading !== 'smooth');
    const useUnlit = Boolean(light && !light.receiveLight);
    const showOutline = Boolean(this.style === 'shaded' && light?.outlineEnabled && (light?.outlineWidth ?? 0) > 0);
    const outlineScale = 1 + (light?.outlineWidth ?? 0) * 0.0045;

    const meshes: THREE.Mesh[] = [];
    root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && !mesh.userData.edgeOf && !mesh.userData.outlineOf) meshes.push(mesh);
    });
    for (const mesh of meshes) {
      if (!mesh.userData.ownMaterial) mesh.userData.ownMaterial = mesh.material;
      let edges = mesh.userData.edges as THREE.LineSegments | undefined;
      if (this.style === 'lineart' && !edges && (!mesh.userData.figure || mesh.userData.hardEdges)) {
        edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 25), this.lineMaterial);
        edges.userData.edgeOf = true;
        edges.raycast = () => {};
        edges.renderOrder = 1; // after every depth-only body, or the far side shows through
        mesh.add(edges);
        mesh.userData.edges = edges;
      }
      if (edges) edges.visible = this.style === 'lineart';

      let outline = mesh.userData.outline as THREE.Mesh | undefined;
      // A rounded figure has few hard edges, so its line art is an outline
      const figure = mesh.userData.figure ? entry?.figure : undefined;
      if (figure?.print) figure.print.visible = this.style === 'lineart';
      const outlined = showOutline || Boolean((figure || mesh.userData.smoothLineartOutline) && this.style === 'lineart');
      if (outlined && !outline) {
        outline = new THREE.Mesh(mesh.geometry, figure?.outline ?? this.outlineMat);
        outline.userData.outlineOf = true;
        outline.raycast = () => {};
        mesh.add(outline);
        mesh.userData.outline = outline;
      }
      if (outline) {
        outline.geometry = mesh.geometry;
        outline.visible = outlined;
        outline.renderOrder = this.style === 'lineart' ? 1 : 0; // after every depth-only body
        if (figure) {
          figure.outline.color.copy(this.lineColor);
          figure.outline.userData.width.value = this.style === 'lineart' ? 0.0021 : (light?.outlineWidth ?? 0) * 0.0006;
        } else {
          const smoothLineart = mesh.userData.smoothLineartOutline && this.style === 'lineart';
          outline.material = !smoothLineart ? this.outlineMat
            : mesh.userData.smoothLineartOutline === 'fine' ? this.fineLineartMat : this.smoothLineartMat;
          outline.scale.setScalar(smoothLineart ? 1 : outlineScale);
        }
      }

      const hasPaint = Boolean(entry && entry.paintRevision !== undefined && entry.paintRevision > 0);
      if (entry && this.channelView) {
        if (outline) outline.visible = false;
        mesh.material = this.channelMaterialOf(entry);
      } else if (this.style === 'lineart') {
        mesh.material = figure?.depth ?? this.depthOnly;
        (figure?.print?.material as THREE.MeshBasicMaterial | undefined)?.color.copy(this.lineColor);
      } else if (this.style === 'silhouette') {
        figure?.flat.color.copy(this.lineColor);
        mesh.material = figure?.flat ?? this.flat;
      } else if (light?.grayModel && light.receiveLight) {
        mesh.material = this.grayModel;
      } else if (entry && (!mesh.userData.keepMaterial || hasPaint || entry.clayMode)) {
        mesh.material = useUnlit ? entry.unlitMaterial : useCel ? entry.toonMaterial : entry.material;
      } else if (mesh.userData.keepMaterial && useCel) {
        if (!mesh.userData.celClone) {
          const src = Array.isArray(mesh.userData.ownMaterial) ? mesh.userData.ownMaterial[0] : mesh.userData.ownMaterial;
          const toon = new THREE.MeshToonMaterial({
            color: (src as THREE.MeshStandardMaterial)?.color?.clone?.() ?? new THREE.Color('#ffffff'),
            map: (src as THREE.MeshStandardMaterial)?.map ?? null,
            vertexColors: src?.vertexColors ?? false,
            side: src?.side ?? THREE.FrontSide,
            gradientMap: this.celTexture,
          });
          mesh.userData.celClone = toon;
        }
        const toon = mesh.userData.celClone as THREE.MeshToonMaterial;
        if (toon.gradientMap !== this.celTexture) {
          toon.gradientMap = this.celTexture;
          toon.needsUpdate = true;
        }
        mesh.material = toon;
      } else {
        mesh.material = mesh.userData.ownMaterial;
      }
      mesh.castShadow = this.style === 'shaded' && (light?.shadows !== false);
      mesh.customDepthMaterial = entry?.glass?.shadow;
      mesh.onBeforeShadow = entry?.glass?.shadow.onBeforeShadow ?? THREE.Object3D.prototype.onBeforeShadow;
    }
    if (this.style !== 'shaded') this.shadowCatcher.visible = false;
  }

  private channelMaterialOf(e: Entry): THREE.MeshBasicMaterial {
    const m = (e.channelMaterial ??= makeChannelMaterial());
    showChannel(m, this.channelView!, e.paint ?? null, e.color ?? '#c8ccd4', e.figure?.texture ?? null, e.material.alphaTest);
    return m;
  }

  /** The paint as an ordinary material: relief becomes a normal map, the only kind every program reads */
  private async exportMaterial(e: Entry, px: PaintPixels): Promise<THREE.MeshStandardMaterial> {
    const as = (data: Uint8ClampedArray, srgb = false) => {
      const tex = new THREE.DataTexture(data as unknown as Uint8Array<ArrayBuffer>, px.size, px.size, THREE.RGBAFormat);
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      return tex;
    };
    const normal = await normalPixels(px, metresPerTexture(worldGeometry(e.pivotHolder)));
    // Our rows start at v = 0, the file's at the top: its green points the other way
    if (normal) for (let i = 1; i < normal.length; i += 4) normal[i] = 255 - normal[i];
    const surf = new Uint8ClampedArray(px.look.length);
    for (let i = 0; i < surf.length; i += 4) { surf[i] = 255; surf[i + 1] = px.look[i + 1]; surf[i + 2] = px.look[i + 2]; surf[i + 3] = 255; }
    const both = as(surf);
    const glass = px.glass?.some((v, i) => i % 4 === 0 && v > 0) ? as(px.glass) : null;
    const thick = glass && new THREE.Box3().setFromObject(e.root).getSize(new THREE.Vector3());
    const Material = glass ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
    return new Material({
      ...(glass ? { transmission: 1, transmissionMap: glass, ior: 1.5, thickness: Math.min(thick!.x, thick!.y, thick!.z) } : {}),
      map: as(px.albedo, true), roughnessMap: both, metalnessMap: both, roughness: 1, metalness: 1, side: THREE.DoubleSide, alphaTest: e.material.alphaTest,
      ...(normal ? { normalMap: as(normal) } : {}), ...(px.glow ? { emissive: 0xffffff, emissiveMap: as(px.glow, true) } : {}),
    });
  }

  /** Exports the given objects (or all) as binary glTF; each object's place is kept in its extras. `paintOf`: their paint */
  async exportGlb(ids?: string[], paintOf: (id: string) => PaintPixels | null = () => null): Promise<Uint8Array> {
    const group = new THREE.Group();
    const made: THREE.MeshStandardMaterial[] = [];
    for (const [id, e] of this.entries) {
      if (ids && !ids.includes(id)) continue;
      const px = paintOf(id);
      const painted = px && await this.exportMaterial(e, px);
      if (painted) made.push(painted);
      // Copying turns user data into text, whole materials and pictures included: put aside meanwhile
      const parts: THREE.Object3D[] = [];
      e.root.traverse((part) => { parts.push(part); });
      const notes = parts.map((part) => part.userData);
      for (const part of parts) part.userData = {};
      const copy = e.root.clone(true);
      parts.forEach((part, i) => { part.userData = notes[i]; });
      const copies: THREE.Object3D[] = [];
      copy.traverse((part) => { copies.push(part); });
      copies.forEach((child, i) => {
        const mesh = child as THREE.Mesh, note = notes[i];
        if (note.edgeOf || note.outlineOf || parts[i] === e.figure?.print) child.removeFromParent();
        else if (mesh.isMesh && painted) {
          mesh.material = painted;
          // The painter's own texture layout becomes the model's only one
          const layout = mesh.geometry.getAttribute('uv3');
          if (layout) {
            mesh.geometry = mesh.geometry.clone().setAttribute('uv', layout);
            for (const name of ['uv1', 'uv2', 'uv3']) mesh.geometry.deleteAttribute(name);
          }
        }
        else if (mesh.isMesh && note.ownMaterial) mesh.material = e.clayMode && note.keepMaterial ? e.material : note.ownMaterial;
        // glTF always multiplies COLOR_0 into the exported material, even
        // when Three's vertexColors switch is off for paint or clay.
        if (mesh.isMesh && e.parametric && note.keepMaterial && (painted || e.clayMode) && mesh.geometry.hasAttribute('color')) {
          mesh.geometry = mesh.geometry.clone().deleteAttribute('color');
        }
      });
      copy.userData = { luminaPlacement: { onNode: true, position: copy.position.toArray(), rotation: [copy.rotation.x / DEG, copy.rotation.y / DEG, copy.rotation.z / DEG], scale: copy.scale.toArray() } };
      group.add(copy);
    }
    group.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry.getAttribute('uv3')) mesh.geometry = mesh.geometry.clone().deleteAttribute('uv3');
    });
    const result = await new GLTFExporter().parseAsync(group, { binary: true });
    for (const m of made) {
      for (const map of [m.map, m.roughnessMap, m.normalMap, m.emissiveMap, (m as THREE.MeshPhysicalMaterial).transmissionMap]) map?.dispose();
      m.dispose();
    }
    return new Uint8Array(result as ArrayBuffer);
  }
}

/** Placement a model file carries from an earlier export (root node extras), if any */
export function placementFromModel(root: THREE.Object3D): { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } | null {
  const all: Array<{ onNode?: boolean }> = [];
  root.traverse((child) => { if (child.userData?.luminaPlacement) all.push(child.userData.luminaPlacement); });
  const found = all.length > 1 && all[0].onNode ? null : all[0]; // several objects keep their places inside the file
  const p = found as { position?: unknown; rotation?: unknown; scale?: unknown } | null;
  const ok = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  if (!p || !ok(p.position) || !ok(p.rotation) || !ok(p.scale)) return null;
  return { position: p.position, rotation: p.rotation, scale: p.scale };
}

// ---------------------------------------------------------------- camera

export interface CameraPlace { x: number; z: number; height: number; quarter?: number }

/**
 * Points a camera like the perspective ruler: heading from the ruler's turn (yaw turns the scene
 * the other way), tilt up and horizon roll. Euler YXZ = heading, then tilt, then roll.
 */
export function orientCamera(camera: THREE.Camera, lens: CameraPerspectiveConfig, place: CameraPlace) {
  camera.position.set(place.x, place.height, place.z);
  camera.rotation.set(lens.pitch * DEG, -(lens.yaw + 90 * (place.quarter ?? 0)) * DEG, -lens.roll * DEG, 'YXZ');
  camera.updateMatrixWorld(true);
}

/**
 * Straight-lens frustum so canvas pixel (px, py) lands where the ruler would draw it.
 * `region` is the part of the canvas rendered (a tile, or the whole frame).
 */
export function setStraightFrustum(
  camera: THREE.PerspectiveCamera,
  lens: CameraPerspectiveConfig,
  region: { x0: number; y0: number; x1: number; y1: number },
  near = 0.05,
  far = 3000,
) {
  const k = lensScale('rectilinear', clampLensFov('rectilinear', lens.fov), lens.frameWidth);
  const { x: cx, y: cy } = lens.center;
  camera.near = near;
  camera.far = far;
  camera.projectionMatrix.makePerspective(
    ((region.x0 - cx) / k) * near,
    ((region.x1 - cx) / k) * near,
    ((cy - region.y0) / k) * near,
    ((cy - region.y1) / k) * near,
    near,
    far,
  );
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

const PROJECTION_IDS: Record<LensProjection, number> = {
  rectilinear: 0, panini: 1, fisheye: 2, equisolid: 3, stereographic: 4, orthographic: 5,
  cylindrical: 6, cylindricalVertical: 7, equirectangular: 8, mercator: 9,
};

/** GLSL twin of lensInverse() in the shared lens maths (camera space, y down, z forward) */
const LENS_GLSL = /* glsl */ `
const float PI = 3.141592653589793;
bool lensInverse(int p, vec2 uv, out vec3 d) {
  float u = uv.x; float v = uv.y;
  if (p == 0) { d = normalize(vec3(u, v, 1.0)); return true; }
  if (p >= 2 && p <= 5) {
    float rho = length(uv);
    if (rho < 1e-9) { d = vec3(0.0, 0.0, 1.0); return true; }
    float theta;
    if (p == 2) theta = rho;
    else if (p == 3) { if (rho > 2.0) return false; theta = 2.0 * asin(rho / 2.0); }
    else if (p == 4) theta = 2.0 * atan(rho / 2.0);
    else { if (rho > 1.0) return false; theta = asin(rho); }
    if (theta > PI) return false;
    float s = sin(theta);
    d = vec3(s * u / rho, s * v / rho, cos(theta));
    return true;
  }
  if (p == 1) {
    float k = u * u / 4.0;
    float disc = k * k - (k + 1.0) * (k - 1.0);
    if (disc < 0.0) return false;
    float cosLon = (-k + sqrt(disc)) / (k + 1.0);
    float s = 2.0 / (1.0 + cosLon);
    float lambda = atan(u, s * cosLon);
    d = normalize(vec3(sin(lambda), v / s, cos(lambda)));
    return true;
  }
  if (p == 6 || p == 9) {
    if (abs(u) > PI) return false;
    float t = p == 9 ? (exp(v) - exp(-v)) * 0.5 : v;
    d = normalize(vec3(sin(u), t, cos(u)));
    return true;
  }
  if (p == 8) {
    if (abs(u) > PI || abs(v) > PI * 0.5) return false;
    d = vec3(sin(u) * cos(v), sin(v), cos(u) * cos(v));
    return true;
  }
  if (p == 7) {
    if (abs(v) > PI) return false;
    d = normalize(vec3(u, sin(v), cos(v)));
    return true;
  }
  return false;
}
`;

/** Bends a cube map rendered around the camera into a curved lens image. */
export class CurvedLensPass {
  readonly cubeTarget: THREE.WebGLCubeRenderTarget;
  readonly cubeCamera: THREE.CubeCamera;
  private material: THREE.ShaderMaterial;
  private quadScene = new THREE.Scene();
  private quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(size: number) {
    this.cubeTarget = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeTarget.texture.colorSpace = THREE.SRGBColorSpace;
    this.cubeCamera = new THREE.CubeCamera(0.05, 3000, this.cubeTarget);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        cube: { value: this.cubeTarget.texture },
        projection: { value: 0 },
        scale: { value: 1 },
        center: { value: new THREE.Vector2() },
        region: { value: new THREE.Vector4(0, 0, 1, 1) },
        camRot: { value: new THREE.Matrix3() },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform samplerCube cube;
        uniform int projection;
        uniform float scale;
        uniform vec2 center;
        uniform vec4 region;
        uniform mat3 camRot;
        varying vec2 vUv;
        ${LENS_GLSL}
        void main() {
          vec2 px = vec2(mix(region.x, region.z, vUv.x), mix(region.w, region.y, vUv.y));
          vec3 d;
          if (!lensInverse(projection, (px - center) / scale, d)) { gl_FragColor = vec4(0.0); return; }
          vec3 world = camRot * vec3(d.x, -d.y, -d.z);
          gl_FragColor = textureCube(cube, world);
          #include <colorspace_fragment>
        }
      `,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      premultipliedAlpha: false,
    });
    this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lens: CameraPerspectiveConfig, region: { x0: number; y0: number; x1: number; y1: number }) {
    const projection = lens.projection ?? 'rectilinear';
    this.cubeCamera.position.copy(camera.position);
    this.cubeCamera.updateMatrixWorld(true);
    const clear = renderer.getClearAlpha();
    renderer.setClearAlpha(0);
    this.cubeCamera.update(renderer, scene);
    const u = this.material.uniforms;
    u.projection.value = PROJECTION_IDS[projection];
    u.scale.value = lensScale(projection, clampLensFov(projection, lens.fov), lens.frameWidth);
    u.center.value.set(lens.center.x, lens.center.y);
    u.region.value.set(region.x0, region.y0, region.x1, region.y1);
    u.camRot.value.setFromMatrix4(camera.matrixWorld);
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);
    renderer.setClearAlpha(clear);
  }

  dispose() {
    this.cubeTarget.dispose();
    this.material.dispose();
  }
}

/** Cube face size that keeps a curved lens about as sharp as the output */
export function cubeSizeFor(lens: CameraPerspectiveConfig, outputWidth: number, maxSize: number) {
  const projection = lens.projection ?? 'rectilinear';
  const k = lensScale(projection, clampLensFov(projection, lens.fov), lens.frameWidth) * (outputWidth / Math.max(1, lens.frameWidth));
  const wanted = Math.ceil(k * 1.6);
  const pow = 2 ** Math.ceil(Math.log2(Math.max(128, wanted)));
  return Math.min(maxSize, pow);
}

// ---------------------------------------------------------------- picture renderer

export interface RenderPictureOptions {
  scene: Scene3D;
  lens: CameraPerspectiveConfig;
  canvasWidth: number;
  canvasHeight: number;
  /** Output size (≤ canvas size for a preview, = canvas size for 轉成圖層) */
  outWidth: number;
  outHeight: number;
  style: OverlayStyle;
  /** One part of the paint only, or where the foil is in black and white */
  channelView?: ChannelView | null;
  /** Optional perspective floor reference grid shown only in interactive object select mode */
  showFloorGrid?: boolean;
  /** True during active pointer drag/paint: uses faster interactive cubemap/shadow budget, sharpens on release */
  interactive?: boolean;
  /** True on touch/mobile/low-power devices: tightens interactive cubemap budget to keep dragging smooth */
  mobilePerf?: boolean;
}

export interface SurfaceHitInfo {
  objId: string;
  /** World position, the way the surface faces there, and the world size of one screen pixel */
  point: [number, number, number];
  normal: [number, number, number];
  pixel: number;
  /** Place on the object's texture, v = 1 at the top */
  uv: { u: number; v: number };
}

const _bary = new THREE.Vector3(), _local = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

/** The nearest surface among a ray's hits, as the painter needs it */
export function describeSurfaceHit(hits: THREE.Intersection[], camera: THREE.Camera, heightPx: number): SurfaceHitInfo | null {
  const hit = hits.find((h) => h.object.visible && !h.object.userData.edgeOf && !h.object.userData.outlineOf && h.face && h.object.userData.objectId);
  if (!hit?.face) return null;
  const mesh = hit.object as THREE.Mesh;
  const uv = paintUv(mesh);
  if (!uv) return null;
  const { a, b, c } = hit.face;
  mesh.worldToLocal(_local.copy(hit.point));
  THREE.Triangle.getBarycoord(_local, mesh.getVertexPosition(a, _a), mesh.getVertexPosition(b, _b), mesh.getVertexPosition(c, _c), _bary);
  return {
    objId: mesh.userData.objectId as string,
    point: [hit.point.x, hit.point.y, hit.point.z],
    normal: hitNormal(hit),
    pixel: worldPerPixel(camera, hit.point, heightPx),
    uv: {
      u: uv.getX(a) * _bary.x + uv.getX(b) * _bary.y + uv.getX(c) * _bary.z,
      v: uv.getY(a) * _bary.x + uv.getY(b) * _bary.y + uv.getY(c) * _bary.z,
    },
  };
}

/**
 * Off-screen renderer for the canvas overlay and for 轉成圖層: renders in tiles so any canvas size
 * works, and returns a 2D canvas of the requested size with a clear background.
 */
export class PictureRenderer {
  private renderer: THREE.WebGLRenderer;
  readonly graph: Scene3DGraph;
  private camera = new THREE.PerspectiveCamera();
  private raycaster = new THREE.Raycaster();
  private curved: CurvedLensPass | null = null;
  private curvedSize = 0;
  private lastW = 0;
  private lastH = 0;
  readonly maxTile: number;

  constructor(onAsyncChange: () => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.maxTile = Math.min(2048, this.renderer.capabilities.maxTextureSize);
    this.graph = new Scene3DGraph(onAsyncChange);
    this.graph.attachRenderer(this.renderer);
  }

  private setupRay(o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>, canvasX: number, canvasY: number) {
    this.graph.sync(o.scene);
    this.graph.objects.updateMatrixWorld(true);
    orientCamera(this.camera, o.lens, o.scene.camera);
    setStraightFrustum(this.camera, o.lens, { x0: 0, y0: 0, x1: o.canvasWidth, y1: o.canvasHeight });
    this.camera.updateMatrixWorld(true);
    const ndcX = (canvasX / Math.max(1, o.canvasWidth)) * 2 - 1;
    const ndcY = 1 - (canvasY / Math.max(1, o.canvasHeight)) * 2;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
  }

  /** Pick a 3D object surface right from main canvas pixel coordinates (for direct 3D painting & object selection). */
  pickSurfaceAt(
    o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>,
    canvasX: number,
    canvasY: number,
  ): SurfaceHitInfo | null {
    this.setupRay(o, canvasX, canvasY);
    return describeSurfaceHit(this.raycaster.intersectObjects(this.graph.objects.children, true), this.camera, o.canvasHeight);
  }

  /** Intersect main-canvas pointer ray with a 3D plane (for 1:1 zoom-locked model dragging). */
  intersectPlaneAt(
    o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>,
    canvasX: number,
    canvasY: number,
    planePoint: [number, number, number],
    planeNormal: [number, number, number] | 'camera',
  ): [number, number, number] | null {
    this.setupRay(o, canvasX, canvasY);
    const origin = new THREE.Vector3(planePoint[0], planePoint[1], planePoint[2]);
    const normal = planeNormal === 'camera'
      ? new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize()
      : new THREE.Vector3(planeNormal[0], planeNormal[1], planeNormal[2]).normalize();
    const denom = Math.abs(this.raycaster.ray.direction.dot(normal));
    if (denom < 0.035) return null; // avoid infinite projection near exact horizon grazing
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const out = new THREE.Vector3();
    const ok = this.raycaster.ray.intersectPlane(plane, out);
    if (!ok) return null;
    // Clamp extreme projections to keep model sane
    if (out.distanceTo(origin) > 120) return null;
    return [out.x, out.y, out.z];
  }

  /** Return world-space camera basis vectors for zoom-accurate panning (left/right + up/down). */
  cameraBasis(o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>) {
    orientCamera(this.camera, o.lens, o.scene.camera);
    this.camera.updateMatrixWorld(true);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    return {
      pos: [this.camera.position.x, this.camera.position.y, this.camera.position.z] as [number, number, number],
      right: [right.x, right.y, right.z] as [number, number, number],
      up: [up.x, up.y, up.z] as [number, number, number],
      forward: [forward.x, forward.y, forward.z] as [number, number, number],
    };
  }

  /** Compute an object's world AABB relative to its `position` (pivot), for face-to-face magnetic snapping. */
  getObjectWorldBoundsOffset(scene: Scene3D, objId: string): { minOffset: [number, number, number]; maxOffset: [number, number, number] } | null {
    this.graph.sync(scene);
    this.graph.objects.updateMatrixWorld(true);
    const obj = scene.objects.find((o) => o.id === objId);
    const root = this.graph.objects.children.find((c) => c.userData.objectId === objId);
    if (!obj || !root) return null;
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return null;
    return {
      minOffset: [box.min.x - obj.position[0], box.min.y - obj.position[1], box.min.z - obj.position[2]],
      maxOffset: [box.max.x - obj.position[0], box.max.y - obj.position[1], box.max.z - obj.position[2]],
    };
  }

  /** Collect solid world bounding boxes of all other visible objects (including locked walls/floors) for snapping. */
  collectSnapBoxes(scene: Scene3D, excludeObjId: string): BoxBounds3D[] {
    this.graph.sync(scene);
    this.graph.objects.updateMatrixWorld(true);
    const out: BoxBounds3D[] = [];
    for (const o of scene.objects) {
      if (!o.visible || o.id === excludeObjId) continue;
      const root = this.graph.objects.children.find((c) => c.userData.objectId === o.id);
      if (!root) continue;
      const pivotWorld: [number, number, number] = [o.position[0], o.position[1], o.position[2]];
      const meshes: THREE.Mesh[] = [];
      root.traverse((child) => {
        const m = child as THREE.Mesh;
        if (m.isMesh && m.visible && !m.userData.edgeOf && !m.userData.outlineOf) meshes.push(m);
      });
      if (meshes.length > 0 && meshes.length <= 16) {
        for (const m of meshes) {
          const box = new THREE.Box3().setFromObject(m);
          if (box.isEmpty()) continue;
          out.push({
            objId: o.id,
            name: o.name,
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
            pivotWorld,
          });
        }
      } else {
        const box = new THREE.Box3().setFromObject(root);
        if (!box.isEmpty()) {
          out.push({
            objId: o.id,
            name: o.name,
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
            pivotWorld,
          });
        }
      }
    }
    return out;
  }

  /** Project a 3D world point to main-canvas pixel coordinates for live snap contact indicators. */
  projectWorldPoint(
    o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>,
    worldPoint: [number, number, number],
  ): { x: number; y: number } | null {
    orientCamera(this.camera, o.lens, o.scene.camera);
    setStraightFrustum(this.camera, o.lens, { x0: 0, y0: 0, x1: o.canvasWidth, y1: o.canvasHeight });
    this.camera.updateMatrixWorld(true);
    const v = new THREE.Vector3(worldPoint[0], worldPoint[1], worldPoint[2]).project(this.camera);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || v.z > 1) return null;
    return {
      x: ((v.x + 1) * 0.5) * o.canvasWidth,
      y: ((1 - v.y) * 0.5) * o.canvasHeight,
    };
  }

  /** Project all articulated joints (mannequin 19-joint + 30 finger joints, or articulated hand/cat subJoints) to main-canvas pixels, sorted near-first */
  projectObjectJoints(
    o: Pick<RenderPictureOptions, 'scene' | 'lens' | 'canvasWidth' | 'canvasHeight'>,
    objId: string,
  ): Array<{ id: string; kind: 'mannequin' | 'sub'; canvasX: number; canvasY: number; depth: number; worldPos: [number, number, number]; fingerSide?: 'L' | 'R' }> {
    this.graph.sync(o.scene);
    this.graph.objects.updateMatrixWorld(true);
    orientCamera(this.camera, o.lens, o.scene.camera);
    setStraightFrustum(this.camera, o.lens, { x0: 0, y0: 0, x1: o.canvasWidth, y1: o.canvasHeight });
    this.camera.updateMatrixWorld(true);
    const root = this.graph.objects.children.find((c) => c.userData.objectId === objId);
    if (!root) return [];
    const results: Array<{ id: string; kind: 'mannequin' | 'sub'; canvasX: number; canvasY: number; depth: number; worldPos: [number, number, number]; fingerSide?: 'L' | 'R' }> = [];
    const seen = new Set<string>();
    const tmp = new THREE.Vector3();
    const camSpace = new THREE.Vector3();
    const invCam = this.camera.matrixWorldInverse;
    root.traverse((node) => {
      const isMannequinJoint = typeof node.userData.joint === 'string' && node.type === 'Group';
      const isSubJoint = typeof node.userData.subJoint === 'string' && node.type === 'Group';
      if (!isMannequinJoint && !isSubJoint) return;
      const id = (isMannequinJoint ? node.userData.joint : node.userData.subJoint) as string;
      const key = `${isMannequinJoint ? 'm' : 's'}:${id}`;
      if (seen.has(key)) return;
      seen.add(key);
      node.getWorldPosition(tmp);
      camSpace.copy(tmp).applyMatrix4(invCam);
      const depth = -camSpace.z;
      if (!Number.isFinite(depth) || depth <= 0.05) return;
      const ndc = tmp.clone().project(this.camera);
      if (!Number.isFinite(ndc.x) || !Number.isFinite(ndc.y) || ndc.z > 1) return;
      const fingerSide = node.userData.fingerSide === 'L' || node.userData.fingerSide === 'R' ? (node.userData.fingerSide as 'L' | 'R') : undefined;
      results.push({
        id,
        kind: isMannequinJoint ? 'mannequin' : 'sub',
        canvasX: ((ndc.x + 1) * 0.5) * o.canvasWidth,
        canvasY: ((1 - ndc.y) * 0.5) * o.canvasHeight,
        depth,
        worldPos: [tmp.x, tmp.y, tmp.z],
        ...(fingerSide ? { fingerSide } : {}),
      });
    });
    // Near-first sort: overlapping joint handles prioritize the joint closest to the camera
    results.sort((a, b) => a.depth - b.depth);
    return results;
  }

  /** Fast render directly into an existing persistent `<canvas>` (avoids DOM churn & WebGL resize stalls). */
  renderToCanvas(o: RenderPictureOptions, target: HTMLCanvasElement): HTMLCanvasElement {
    const outW = Math.max(1, Math.round(o.outWidth));
    const outH = Math.max(1, Math.round(o.outHeight));
    if (target.width !== outW) target.width = outW;
    if (target.height !== outH) target.height = outH;
    const ctx = target.getContext('2d')!;
    ctx.clearRect(0, 0, outW, outH);
    const sx = o.canvasWidth / outW;
    const sy = o.canvasHeight / outH;
    this.graph.channelView = o.channelView ?? null;
    this.graph.sync(o.scene);
    this.graph.setStyle(o.style);
    if (o.channelView) this.graph.shadowCatcher.visible = false;
    this.graph.floorGrid.visible = Boolean(o.showFloorGrid);
    this.graph.fitShadows(o.scene.camera.x, o.scene.camera.z);
    orientCamera(this.camera, o.lens, o.scene.camera);
    const curved = (o.lens.projection ?? 'rectilinear') !== 'rectilinear';
    if (curved) {
      const maxCubeCap = o.interactive
        ? (o.mobilePerf ? 256 : 512)
        : (o.mobilePerf ? 1024 : Math.min(4096, this.renderer.capabilities.maxCubemapSize));
      const size = cubeSizeFor(o.lens, outW * sx, maxCubeCap);
      if (!this.curved || this.curvedSize !== size) {
        this.curved?.dispose();
        this.curved = new CurvedLensPass(size);
        this.curvedSize = size;
      }
    }
    this.graph.prepareSurroundings(this.renderer, this.camera.position, {
      size: o.mobilePerf ? 128 : 256,
      phone: o.mobilePerf,
      interactive: o.interactive,
    });
    this.graph.prepareGlass(this.renderer, this.camera.position, { size: o.mobilePerf ? (o.interactive ? 512 : 1024) : o.interactive ? 1024 : 2048, phone: o.mobilePerf, final: !o.interactive });
    const tile = this.maxTile;
    for (let ty = 0; ty < outH; ty += tile) {
      for (let tx = 0; tx < outW; tx += tile) {
        const w = Math.min(tile, outW - tx);
        const h = Math.min(tile, outH - ty);
        const region = { x0: tx * sx, y0: ty * sy, x1: (tx + w) * sx, y1: (ty + h) * sy };
        if (this.lastW !== w || this.lastH !== h) {
          this.renderer.setSize(w, h, false);
          this.lastW = w;
          this.lastH = h;
        }
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.clear();
        if (curved) this.curved!.render(this.renderer, this.graph.scene, this.camera, o.lens, region);
        else {
          setStraightFrustum(this.camera, o.lens, region);
          this.renderer.render(this.graph.scene, this.camera);
        }
        ctx.drawImage(this.renderer.domElement, 0, 0, w, h, tx, ty, w, h);
      }
    }
    return target;
  }

  render(o: RenderPictureOptions): HTMLCanvasElement {
    const out = document.createElement('canvas');
    return this.renderToCanvas(o, out);
  }

  /** The picture once everything in the scene has loaded, for pictures that are kept (15 s at most) */
  async renderComplete(o: RenderPictureOptions): Promise<HTMLCanvasElement> {
    const until = Date.now() + 15_000;
    for (;;) {
      const picture = this.render(o);
      const left = until - Date.now();
      if (!this.graph.loading.size || left <= 0) return picture;
      picture.width = picture.height = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(this.graph.loading), new Promise((done) => { timer = setTimeout(done, left); })]);
      clearTimeout(timer);
    }
  }

  dispose() {
    this.curved?.dispose();
    this.graph.disposeResources();
    this.renderer.dispose();
  }
}

export { THREE };
