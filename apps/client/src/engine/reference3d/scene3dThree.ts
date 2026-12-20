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
import { clampLensFov, lensScale, type CameraPerspectiveConfig, type LensProjection } from '@atelier/shared';
import { MANNEQUIN_JOINTS, type AmbientPresetId, type MannequinJoint, type Obj3D, type OverlayStyle, type PropKind, type Scene3D, type Scene3DLight } from './scene3d';
import { getModel, scene3dStore } from './scene3dStore';
import { AMBIENT_PRESET_PALETTES, buildCelGradientData, buildEnvironmentCanvas } from './scene3dLighting';
import { resolveSnapTargetY } from './scene3dSnap';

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

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
const unitSphere = new THREE.SphereGeometry(0.5, 32, 16);
const unitCone = new THREE.ConeGeometry(0.5, 1, 24);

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
  for (const id of MANNEQUIN_JOINTS) {
    const spec = JOINTS[id];
    const g = new THREE.Group();
    g.name = id;
    g.userData.joint = id;
    g.position.set(...spec.at);
    if (spec.box) {
      const m = block(unitBox, spec.box.size, spec.box.center, material);
      m.userData.joint = id;
      g.add(m);
    }
    if (id === 'head') {
      // A small nose block shows which way the face looks
      const nose = block(unitBox, [0.05, 0.05, 0.04], [0, 0.11, 0.13], material);
      nose.userData.joint = id;
      g.add(nose);
    }
    joints.set(id, g);
    (spec.parent ? joints.get(spec.parent)! : body).add(g);
  }
  return { body, joints };
}

// ---------------------------------------------------------------- block props

type Part = { g: 'box' | 'cyl' | 'sphere' | 'cone'; s: [number, number, number]; c: [number, number, number]; r?: [number, number, number] };
const B = (s: [number, number, number], c: [number, number, number], r?: [number, number, number]): Part => ({ g: 'box', s, c, r });
const C = (s: [number, number, number], c: [number, number, number], r?: [number, number, number]): Part => ({ g: 'cyl', s, c, r });

function propParts(kind: PropKind): Part[] {
  switch (kind) {
    case 'cube': return [B([0.5, 0.5, 0.5], [0, 0.25, 0])];
    case 'cylinder': return [C([0.8, 1, 0.8], [0, 0.5, 0])];
    case 'sphere': return [{ g: 'sphere', s: [1, 1, 1], c: [0, 0.5, 0] }];
    case 'cone': return [{ g: 'cone', s: [0.9, 1, 0.9], c: [0, 0.5, 0] }];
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
    case 'car': return [
      B([1.8, 0.62, 4.2], [0, 0.6, 0]), B([1.6, 0.52, 2.1], [0, 1.17, -0.2]),
      ...[[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]].map(([x, z]) => C([0.66, 0.24, 0.66], [x, 0.33, z], [0, 0, 90])),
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
const mugBodyGeom = new THREE.CylinderGeometry(0.36, 0.33, 0.88, 36, 1, false);
const mugHandleGeom = new THREE.TorusGeometry(0.22, 0.045, 14, 24, Math.PI);

function buildProp(kind: PropKind, material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  if (kind === 'folded_card') {
    const m = new THREE.Mesh(foldedCardGeom, material);
    m.position.set(0, 0.15, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return g;
  }
  if (kind === 'flat_card') {
    const m = new THREE.Mesh(flatCardGeom, material);
    m.position.set(0, 0.95, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return g;
  }
  if (kind === 'mug') {
    const body = new THREE.Mesh(mugBodyGeom, material);
    body.position.set(0, 0.44, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    const handle = new THREE.Mesh(mugHandleGeom, material);
    handle.position.set(0.35, 0.46, 0);
    handle.rotation.z = -Math.PI / 2;
    handle.castShadow = true;
    handle.receiveShadow = true;
    g.add(body, handle);
    return g;
  }
  for (const p of propParts(kind)) {
    const geom = p.g === 'cyl' ? unitCylinder : p.g === 'sphere' ? unitSphere : p.g === 'cone' ? unitCone : unitBox;
    const m = block(geom, p.s, p.c, material);
    if (p.r) m.rotation.set(p.r[0] * DEG, p.r[1] * DEG, p.r[2] * DEG);
    g.add(m);
  }
  return g;
}

// ---------------------------------------------------------------- imported models

const modelCache = new Map<string, Promise<THREE.Object3D | null>>();

export async function parseModelBytes(bytes: Uint8Array, format: 'glb' | 'gltf' | 'obj'): Promise<THREE.Object3D> {
  if (format === 'obj') {
    return new OBJLoader().parse(new TextDecoder().decode(bytes));
  }
  const data = format === 'gltf' ? new TextDecoder().decode(bytes) : bytes.slice().buffer;
  const gltf = await new GLTFLoader().parseAsync(data as ArrayBuffer | string, '');
  return gltf.scene;
}

function loadModelTemplate(hash: string): Promise<THREE.Object3D | null> {
  let p = modelCache.get(hash);
  if (!p) {
    p = getModel(hash).then(async (m) => (m ? parseModelBytes(m.bytes, m.format) : null)).catch((error) => {
      console.warn('[3d] model could not be read:', error);
      return null;
    });
    modelCache.set(hash, p);
    // A file this device does not have yet may be imported later: ask again then
    void p.then((template) => { if (!template && modelCache.get(hash) === p) modelCache.delete(hash); });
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

import { getSurfacePaintTextures } from './surfacePaintBus';

export interface SurfacePaintTextures {
  albedoMap: THREE.CanvasTexture;
  mrMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  bumpScale: number;
  revision: number;
}

interface Entry {
  root: THREE.Group;
  signature: string;
  material: THREE.MeshStandardMaterial;
  toonMaterial: THREE.MeshToonMaterial;
  unlitMaterial: THREE.MeshBasicMaterial;
  joints?: Map<MannequinJoint, THREE.Group>;
  body?: THREE.Group;
  poseKey?: string;
  paintRevision?: number;
  /** Imported model whose file is not on this device: a stand-in box, rebuilt when a file arrives */
  standIn?: { epoch: number };
}

const signatureOf = (o: Obj3D) => `${o.kind}|${o.prop ?? ''}|${o.modelHash ?? ''}|${o.build ?? 1}`;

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
  private celKey = '';
  private celTexture: THREE.DataTexture | null = null;
  private envKey = '';
  private envTexture: THREE.Texture | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private pmrem: THREE.PMREMGenerator | null = null;
  private lastLight: Scene3DLight | null = null;
  private outlineMat = new THREE.MeshBasicMaterial({ color: 0x111827, side: THREE.BackSide });

  attachRenderer(renderer: THREE.WebGLRenderer) {
    this.pmrem?.dispose();
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.envKey = '';
  }

  disposeResources() {
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.envTexture?.dispose();
    this.envTexture = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.celTexture?.dispose();
    this.celTexture = null;
  }

  constructor(onAsyncChange: () => void = () => {}) {
    this.onAsyncChange = onAsyncChange;
    this.scene.add(this.objects, this.hemi, this.ambient, this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -12; sc.right = 12; sc.top = 12; sc.bottom = -12; sc.near = 0.5; sc.far = 80;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.32 }));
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
    const key = `${light.shading}|${light.sharpness.toFixed(3)}|${light.celThreshold.toFixed(3)}|${light.shadowColor}`;
    if (key === this.celKey && this.celTexture) return this.celTexture;
    this.celKey = key;
    this.celTexture?.dispose();
    const data = buildCelGradientData(light.shading, light.sharpness, light.celThreshold, light.shadowColor, 256);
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
      if (!e || e.signature !== signature || (e.standIn && e.standIn.epoch !== scene3dStore.getModelEpoch())) {
        if (e) this.dispose(o.id);
        e = this.build(o, signature);
        this.entries.set(o.id, e);
      }
      e.root.position.set(...o.position);
      e.root.rotation.set(o.rotation[0] * DEG, o.rotation[1] * DEG, o.rotation[2] * DEG, 'XYZ');
      e.root.scale.set(...o.scale);
      e.root.visible = o.visible;

      const paint = (getSurfacePaintTextures(o.id) as SurfacePaintTextures | null) ?? null;
      const paintChanged = (paint?.revision ?? -1) !== (e.paintRevision ?? -1);
      if (paintChanged) {
        e.paintRevision = paint?.revision ?? -1;
        this.bindPaintTextures(e, paint, o.color);
      }
      if (!paint) {
        e.material.color.set(o.color);
        e.toonMaterial.color.set(o.color);
        e.unlitMaterial.color.set(o.color);
      } else {
        e.material.color.set('#ffffff');
        e.toonMaterial.color.set('#ffffff');
        e.unlitMaterial.color.set('#ffffff');
      }
      e.toonMaterial.gradientMap = celTex;
      e.toonMaterial.needsUpdate = true;
      const envBoost = light.ambient.mode === 'preset'
        ? AMBIENT_PRESET_PALETTES[light.ambient.preset].envIntensity
        : 1.35;
      e.material.envMapIntensity = Math.max(0.35, envBoost * (0.9 + light.ambient.intensity * 1.15));

      if (o.kind === 'mannequin') this.applyPose(e, o);
    }
    for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.dispose(id);

    const el = light.elevation * DEG;
    const az = light.azimuth * DEG;
    this.sun.position.set(Math.cos(el) * Math.sin(az) * 30, Math.sin(el) * 30, Math.cos(el) * Math.cos(az) * 30);
    this.sun.color.set(light.color);
    this.sun.intensity = light.receiveLight ? 2.4 * light.intensity : 0;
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
  }

  private bindPaintTextures(e: Entry, paint: SurfacePaintTextures | null, baseColor: string) {
    if (paint) {
      e.material.map = paint.albedoMap;
      e.material.roughnessMap = paint.mrMap;
      e.material.metalnessMap = paint.mrMap;
      e.material.bumpMap = paint.bumpMap;
      e.material.bumpScale = paint.bumpScale;
      e.material.roughness = 1.0;
      e.material.metalness = 1.0;
      e.material.flatShading = false;
      e.material.side = THREE.DoubleSide;
      e.toonMaterial.map = paint.albedoMap;
      e.toonMaterial.side = THREE.DoubleSide;
      e.unlitMaterial.map = paint.albedoMap;
      e.unlitMaterial.side = THREE.DoubleSide;
    } else {
      e.material.map = null;
      e.material.roughnessMap = null;
      e.material.metalnessMap = null;
      e.material.bumpMap = null;
      e.material.roughness = 0.82;
      e.material.metalness = 0.04;
      e.material.color.set(baseColor);
      e.toonMaterial.map = null;
      e.unlitMaterial.map = null;
    }
    e.material.needsUpdate = true;
    e.toonMaterial.needsUpdate = true;
    e.unlitMaterial.needsUpdate = true;
  }

  /** Keeps the shadow box around the camera so shadows stay sharp wherever it stands */
  centreShadowsOn(x: number, z: number) {
    const offset = this.sun.position.clone().sub(this.sun.target.position);
    this.sun.target.position.set(x, 0, z - 4);
    this.sun.position.copy(this.sun.target.position).add(offset);
  }

  private build(o: Obj3D, signature: string): Entry {
    const smoothSurface = o.prop === 'folded_card' || o.prop === 'flat_card' || o.prop === 'mug' || o.prop === 'sphere' || o.prop === 'cylinder';
    const doubleSide = o.prop === 'folded_card' || o.prop === 'flat_card';
    const material = new THREE.MeshStandardMaterial({
      color: o.color,
      roughness: smoothSurface ? 0.72 : 0.85,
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
    const entry: Entry = { root, signature, material, toonMaterial, unlitMaterial };
    if (o.kind === 'mannequin') {
      const { body, joints } = buildMannequin(material);
      body.scale.setScalar(o.build ?? 1);
      root.add(body);
      entry.body = body;
      entry.joints = joints;
    } else if (o.kind === 'prop') {
      root.add(buildProp(o.prop ?? 'box', material));
    } else if (o.modelHash) {
      const standIn = buildStandIn(o, material);
      root.add(standIn);
      entry.standIn = { epoch: scene3dStore.getModelEpoch() };
      void loadModelTemplate(o.modelHash).then((template) => {
        if (!template || this.entries.get(o.id) !== entry) return;
        root.remove(standIn);
        standIn.geometry.dispose();
        (standIn.userData.edges as THREE.LineSegments | undefined)?.geometry.dispose();
        entry.standIn = undefined;
        const copy = template.clone(true);
        copy.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.userData.keepMaterial = true;
          }
        });
        root.add(copy);
        this.applyStyleTo(root, entry);
        this.onAsyncChange();
      });
    }
    root.traverse((child) => { child.userData.objectId = o.id; });
    this.objects.add(root);
    this.applyStyleTo(root, entry);
    return entry;
  }

  private applyPose(e: Entry, o: Obj3D) {
    const key = JSON.stringify(o.pose ?? {}) + (o.build ?? 1);
    if (!e.joints || !e.body || e.poseKey === key) return;
    e.poseKey = key;
    for (const id of MANNEQUIN_JOINTS) {
      const r = o.pose?.[id] ?? [0, 0, 0];
      e.joints.get(id)!.rotation.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ');
    }
    // Set the figure down: its lowest point touches the ground, whatever the pose
    e.body.position.set(0, 0, 0);
    const saved = { p: e.root.position.clone(), r: e.root.rotation.clone(), s: e.root.scale.clone() };
    e.root.position.set(0, 0, 0);
    e.root.rotation.set(0, 0, 0);
    e.root.scale.set(1, 1, 1);
    e.root.updateMatrixWorld(true);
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

  private dispose(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.objects.remove(e.root);
    e.material.dispose();
    e.toonMaterial.dispose();
    e.unlitMaterial.dispose();
    e.root.traverse((child) => {
      const edges = child.userData.edges as THREE.LineSegments | undefined;
      edges?.geometry.dispose();
    });
    this.entries.delete(id);
  }

  // ---------------------------------------------------------------- styles

  setStyle(style: OverlayStyle) {
    if (this.style === style) return;
    this.style = style;
    for (const e of this.entries.values()) this.applyStyleTo(e.root, e);
  }

  private depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  private flat = new THREE.MeshBasicMaterial({ color: 0x1f2937 });
  private lineMaterial = new THREE.LineBasicMaterial({ color: 0x1f2937 });

  private applyStyleTo(root: THREE.Object3D, entry?: Entry) {
    this.flat.color.copy(this.lineColor);
    this.lineMaterial.color.copy(this.lineColor);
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
      if (this.style === 'lineart' && !edges) {
        edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 25), this.lineMaterial);
        edges.userData.edgeOf = true;
        edges.raycast = () => {};
        mesh.add(edges);
        mesh.userData.edges = edges;
      }
      if (edges) edges.visible = this.style === 'lineart';

      let outline = mesh.userData.outline as THREE.Mesh | undefined;
      if (showOutline && !outline) {
        outline = new THREE.Mesh(mesh.geometry, this.outlineMat);
        outline.userData.outlineOf = true;
        outline.raycast = () => {};
        mesh.add(outline);
        mesh.userData.outline = outline;
      }
      if (outline) {
        outline.visible = showOutline;
        outline.scale.setScalar(outlineScale);
      }

      if (this.style === 'lineart') {
        mesh.material = this.depthOnly;
      } else if (this.style === 'silhouette') {
        mesh.material = this.flat;
      } else if (entry && !mesh.userData.keepMaterial) {
        mesh.material = useUnlit ? entry.unlitMaterial : useCel ? entry.toonMaterial : entry.material;
      } else if (mesh.userData.keepMaterial && useCel) {
        if (!mesh.userData.celClone) {
          const src = Array.isArray(mesh.userData.ownMaterial) ? mesh.userData.ownMaterial[0] : mesh.userData.ownMaterial;
          const toon = new THREE.MeshToonMaterial({
            color: (src as THREE.MeshStandardMaterial)?.color?.clone?.() ?? new THREE.Color('#ffffff'),
            map: (src as THREE.MeshStandardMaterial)?.map ?? null,
            gradientMap: this.celTexture,
          });
          mesh.userData.celClone = toon;
        }
        const toon = mesh.userData.celClone as THREE.MeshToonMaterial;
        toon.gradientMap = this.celTexture;
        toon.needsUpdate = true;
        mesh.material = toon;
      } else {
        mesh.material = mesh.userData.ownMaterial;
      }
      mesh.castShadow = this.style === 'shaded' && (light?.shadows !== false);
    }
    if (this.style !== 'shaded') this.shadowCatcher.visible = false;
  }

  /** Exports the given objects (or all) as binary glTF; each object's place is kept in its extras */
  async exportGlb(ids?: string[]): Promise<Uint8Array> {
    const group = new THREE.Group();
    for (const [id, e] of this.entries) {
      if (ids && !ids.includes(id)) continue;
      const copy = e.root.clone(true);
      copy.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.userData.edgeOf || mesh.userData.outlineOf) child.removeFromParent();
        else if (mesh.isMesh && mesh.userData.ownMaterial) mesh.material = mesh.userData.ownMaterial;
      });
      copy.userData = { luminaPlacement: { position: copy.position.toArray(), rotation: [copy.rotation.x / DEG, copy.rotation.y / DEG, copy.rotation.z / DEG], scale: copy.scale.toArray() } };
      group.add(copy);
    }
    const result = await new GLTFExporter().parseAsync(group, { binary: true });
    return new Uint8Array(result as ArrayBuffer);
  }
}

/** Placement a model file carries from an earlier export (root node extras), if any */
export function placementFromModel(root: THREE.Object3D): { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } | null {
  let found: unknown = null;
  root.traverse((child) => {
    if (!found && child.userData?.luminaPlacement) found = child.userData.luminaPlacement;
  });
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
  /** Optional perspective floor reference grid shown only in interactive object select mode */
  showFloorGrid?: boolean;
}

/**
 * Off-screen renderer for the canvas overlay and for 轉成圖層: renders in tiles so any canvas size
 * works, and returns a 2D canvas of the requested size with a clear background.
 */
export class PictureRenderer {
  private renderer: THREE.WebGLRenderer;
  readonly graph: Scene3DGraph;
  private camera = new THREE.PerspectiveCamera();
  private curved: CurvedLensPass | null = null;
  private curvedSize = 0;
  readonly maxTile: number;

  constructor(onAsyncChange: () => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.maxTile = Math.min(2048, this.renderer.capabilities.maxTextureSize);
    this.graph = new Scene3DGraph(onAsyncChange);
    this.graph.attachRenderer(this.renderer);
  }

  render(o: RenderPictureOptions): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(o.outWidth));
    out.height = Math.max(1, Math.round(o.outHeight));
    const ctx = out.getContext('2d')!;
    const sx = o.canvasWidth / out.width;
    const sy = o.canvasHeight / out.height;
    this.graph.sync(o.scene);
    this.graph.setStyle(o.style);
    this.graph.floorGrid.visible = Boolean(o.showFloorGrid);
    this.graph.centreShadowsOn(o.scene.camera.x, o.scene.camera.z);
    orientCamera(this.camera, o.lens, o.scene.camera);
    const curved = (o.lens.projection ?? 'rectilinear') !== 'rectilinear';
    if (curved) {
      const size = cubeSizeFor(o.lens, out.width * sx, Math.min(4096, this.renderer.capabilities.maxCubemapSize));
      if (!this.curved || this.curvedSize !== size) {
        this.curved?.dispose();
        this.curved = new CurvedLensPass(size);
        this.curvedSize = size;
      }
    }
    const tile = this.maxTile;
    for (let ty = 0; ty < out.height; ty += tile) {
      for (let tx = 0; tx < out.width; tx += tile) {
        const w = Math.min(tile, out.width - tx);
        const h = Math.min(tile, out.height - ty);
        const region = { x0: tx * sx, y0: ty * sy, x1: (tx + w) * sx, y1: (ty + h) * sy };
        this.renderer.setSize(w, h, false);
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
    return out;
  }

  dispose() {
    this.curved?.dispose();
    this.graph.disposeResources();
    this.renderer.dispose();
  }
}

export { THREE };
