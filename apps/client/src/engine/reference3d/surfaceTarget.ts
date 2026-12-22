/**
 * Gets an object ready to be painted: one texture for the whole object, the pictures it already wears,
 * and its triangles in world space. Every texture here has v = 1 at the top, like a picture.
 */
import * as THREE from 'three';
import type { PaintSeed } from './surfacePaint3d';
import type { PaintGeometry } from './surfaceRaster';

type Rect = [number, number, number, number];

const materialOf = (mesh: THREE.Mesh, own = false) => {
  const m = (own && mesh.userData.ownMaterial) || mesh.material;
  return (Array.isArray(m) ? m[0] : m) as THREE.MeshStandardMaterial;
};

/** Triangles spread over six sides of a box, for files that come without a texture layout */
function boxLayout(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!;
  const size = max.clone().sub(min);
  const pos = g.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    n.copy(b).sub(a).cross(c.clone().sub(a));
    const w = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    const axis = w[0] >= w[1] && w[0] >= w[2] ? 0 : w[1] >= w[2] ? 1 : 2;
    const side = axis * 2 + (n.getComponent(axis) < 0 ? 1 : 0);
    const [p, q] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1];
    [a, b, c].forEach((v, k) => {
      const u = (v.getComponent(p) - min.getComponent(p)) / (size.getComponent(p) || 1);
      const t = (v.getComponent(q) - min.getComponent(q)) / (size.getComponent(q) || 1);
      uv[(i + k) * 2] = ((side % 3) + 0.03 + u * 0.94) / 3;
      uv[(i + k) * 2 + 1] = (Math.floor(side / 3) + 0.03 + t * 0.94) / 2;
    });
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/**
 * Imported models: every material gets its own part of one texture, as `uv3`, and notes what it wore there.
 * Run once on a freshly loaded file.
 */
export function layOutModel(root: THREE.Object3D) {
  const meshes: THREE.Mesh[] = [];
  root.traverse((n) => { if ((n as THREE.Mesh).isMesh) meshes.push(n as THREE.Mesh); });
  const materials = [...new Set(meshes.map((m) => materialOf(m)))];
  const across = Math.ceil(Math.sqrt(materials.length));
  const gap = across > 1 ? 0.004 : 0;
  const seen = new Map<THREE.BufferGeometry, Map<THREE.Material, THREE.BufferGeometry>>();
  const ranges = new Map<THREE.Material, Rect>();
  const layouts: Array<{ mesh: THREE.Mesh; uv: Float32Array; material: THREE.MeshStandardMaterial }> = [];

  for (const mesh of meshes) {
    const material = materialOf(mesh);
    const done = seen.get(mesh.geometry) ?? new Map<THREE.Material, THREE.BufferGeometry>();
    seen.set(mesh.geometry, done);
    const same = done.get(material);
    if (same) { mesh.geometry = same; continue; }
    const original = mesh.geometry;
    if (!original.getAttribute('position')) continue;
    if (!original.getAttribute('uv')) mesh.geometry = boxLayout(original);
    else if (done.size > 0) mesh.geometry = original.clone();
    done.set(material, mesh.geometry);
    const from = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    const uv = new Float32Array(from.count * 2);
    const p = new THREE.Vector2();
    const map = material.map;
    map?.updateMatrix();
    const range = ranges.get(material) ?? [0, 0, 1, 1];
    for (let i = 0; i < from.count; i++) {
      p.fromBufferAttribute(from, i);
      if (map) p.applyMatrix3(map.matrix);
      if (map && !map.flipY) p.y = 1 - p.y;
      uv[i * 2] = p.x;
      uv[i * 2 + 1] = p.y;
      if (p.x < range[0] - 1e-3) range[0] = Math.floor(p.x);
      if (p.y < range[1] - 1e-3) range[1] = Math.floor(p.y);
      if (p.x > range[2] + 1e-3) range[2] = Math.ceil(p.x);
      if (p.y > range[3] + 1e-3) range[3] = Math.ceil(p.y);
    }
    ranges.set(material, range);
    layouts.push({ mesh, uv, material });
  }
  for (const { mesh, uv, material } of layouts) {
    const at = materials.indexOf(material);
    const x = at % across, y = Math.floor(at / across);
    const rect: Rect = [x / across + gap, y / across + gap, (x + 1) / across - gap, (y + 1) / across - gap];
    const [u0, v0, u1, v1] = ranges.get(material)!;
    for (let i = 0; i < uv.length; i += 2) {
      uv[i] = rect[0] + ((uv[i] - u0) / (u1 - u0)) * (rect[2] - rect[0]);
      uv[i + 1] = rect[1] + ((uv[i + 1] - v0) / (v1 - v0)) * (rect[3] - rect[1]);
    }
    mesh.geometry.setAttribute('uv3', new THREE.BufferAttribute(uv, 2));
    mesh.userData.paintTile = { rect, range: [u0, v0, u1, v1] };
  }
}

const pictureOf = (t: THREE.Texture | null | undefined) => (t?.image as CanvasImageSource | undefined) ?? null;

/** What an imported model wore before it was painted */
export function modelSeeds(root: THREE.Object3D): PaintSeed[] {
  const seeds = new Map<string, PaintSeed>();
  root.traverse((n) => {
    const mesh = n as THREE.Mesh;
    const tile = mesh.userData.paintTile as { rect: Rect; range: Rect } | undefined;
    if (!mesh.isMesh || !tile || mesh.userData.edgeOf || mesh.userData.outlineOf) return;
    const m = materialOf(mesh, true);
    const gloss = m.roughnessMap ?? m.metalnessMap;
    seeds.set(tile.rect.join(), {
      image: pictureOf(m.map), color: m.color ? `#${m.color.getHexString()}` : '#ffffff', ...tile,
      look: { image: pictureOf(gloss), roughness: m.roughness ?? 0.9, metalness: m.metalness ?? 0 },
    });
  });
  return [...seeds.values()];
}

export const paintUv = (mesh: THREE.Mesh) => mesh.geometry.getAttribute('uv3') ?? mesh.geometry.getAttribute('uv');

/** The object's visible triangles as they stand now: moved, scaled and posed */
export function worldGeometry(root: THREE.Object3D): PaintGeometry {
  root.updateWorldMatrix(true, true);
  const meshes: THREE.Mesh[] = [];
  root.traverseVisible((n) => {
    const mesh = n as THREE.Mesh;
    if (mesh.isMesh && !mesh.userData.edgeOf && !mesh.userData.outlineOf && paintUv(mesh)) meshes.push(mesh);
  });
  let verts = 0, corners = 0;
  for (const m of meshes) {
    verts += m.geometry.getAttribute('position').count;
    corners += m.geometry.index?.count ?? m.geometry.getAttribute('position').count;
  }
  const pos = new Float32Array(verts * 3), uv = new Float32Array(verts * 2), index = new Uint32Array(corners);
  const p = new THREE.Vector3();
  let v = 0, c = 0;
  for (const mesh of meshes) {
    const count = mesh.geometry.getAttribute('position').count, from = paintUv(mesh);
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld);
      pos[(v + i) * 3] = p.x;
      pos[(v + i) * 3 + 1] = p.y;
      pos[(v + i) * 3 + 2] = p.z;
      uv[(v + i) * 2] = from.getX(i);
      uv[(v + i) * 2 + 1] = from.getY(i);
    }
    const idx = mesh.geometry.index;
    const n = idx?.count ?? count;
    for (let i = 0; i < n; i++) index[c + i] = v + (idx ? idx.getX(i) : i);
    v += count;
    c += n;
  }
  return { pos, uv, index };
}

const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
/** Which way the hit triangle faces, from the same corners the brush works with */
export function hitNormal(hit: THREE.Intersection): [number, number, number] {
  const mesh = hit.object as THREE.Mesh, f = hit.face!;
  mesh.getVertexPosition(f.a, A).applyMatrix4(mesh.matrixWorld);
  mesh.getVertexPosition(f.b, B).applyMatrix4(mesh.matrixWorld);
  mesh.getVertexPosition(f.c, C).applyMatrix4(mesh.matrixWorld);
  B.sub(A).cross(C.sub(A)).normalize();
  return [B.x, B.y, B.z];
}

/** How big one screen pixel is at `point` */
export function worldPerPixel(camera: THREE.Camera, point: THREE.Vector3, heightPx: number): number {
  const depth = -A.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
  return (2 * Math.max(0.01, depth)) / (camera.projectionMatrix.elements[5] * Math.max(1, heightPx));
}
