/**
 * Turns a CC0 character (VRM 0.x or a UE-style glTF) into the app's compact figure file. Runs in a browser
 * page (needs canvas to pack the textures); `build.cjs` drives it. See `engine/reference3d/CREDITS.md`.
 *
 * File: u32 header length, JSON header, then positions (i16x3+pad), normals (i8x3+pad), uvs (u16x2),
 * joint indices (u8x4), joint weights (u8x4), triangles (u16x3), texture (webp).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
// Only needed to run this script: npm i --no-save meshoptimizer
// @ts-ignore
import { MeshoptSimplifier } from 'meshoptimizer';

const JOINTS = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'forearmL', 'handL', 'shoulderR', 'upperArmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
];
const VRM_BONES: Record<string, string> = {
  hips: 'hips', spine: 'spine', chest: 'chest', upperChest: 'chest', neck: 'neck', head: 'head',
  leftShoulder: 'shoulderL', leftUpperArm: 'upperArmL', leftLowerArm: 'forearmL', leftHand: 'handL',
  rightShoulder: 'shoulderR', rightUpperArm: 'upperArmR', rightLowerArm: 'forearmR', rightHand: 'handR',
  leftUpperLeg: 'thighL', leftLowerLeg: 'shinL', leftFoot: 'footL', rightUpperLeg: 'thighR', rightLowerLeg: 'shinR', rightFoot: 'footR',
};
const UE_BONES: Record<string, string> = {
  root: 'hips', pelvis: 'hips', spine_01: 'spine', spine_02: 'chest', spine_03: 'chest', neck_01: 'neck', Head: 'head',
  clavicle_l: 'shoulderL', upperarm_l: 'upperArmL', lowerarm_l: 'forearmL', hand_l: 'handL',
  clavicle_r: 'shoulderR', upperarm_r: 'upperArmR', lowerarm_r: 'forearmR', hand_r: 'handR',
  thigh_l: 'thighL', calf_l: 'shinL', foot_l: 'footL', thigh_r: 'thighR', calf_r: 'shinR', foot_r: 'footR',
};

interface Tile { img: CanvasImageSource | null; w: number; h: number; x: number; y: number; tint: THREE.Color; detail: boolean; solid: boolean; name: string }

/** Relaxed hand: how far each finger joint bends towards the palm */
const curlOf = (name: string) => {
  const n = name.toLowerCase();
  if (/thumb/.test(n)) return 0;
  const finger = /index/.test(n) ? 0.2 : /middle/.test(n) ? 0.28 : /ring/.test(n) ? 0.34 : /little|pinky/.test(n) ? 0.4 : 0;
  return finger;
};

export async function convertFigure(bytes: ArrayBuffer, opts: { atlas: number; dropTextures?: boolean; shorts?: boolean; headOnly?: number }) {
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  const json = gltf.parser.json;
  const vrm = json.extensions?.VRM;
  if (vrm && vrm.meta?.licenseName !== 'CC0') throw new Error('not CC0');
  const scene = gltf.scene;
  if (vrm) scene.rotation.y = Math.PI; // VRM 0.x faces away
  scene.updateMatrixWorld(true);

  // Which of the app's joints each bone follows
  const jointOfBone = new Map<THREE.Object3D, number>();
  const named = new Map<THREE.Object3D, string>();
  if (vrm) {
    for (const { bone, node } of vrm.humanoid.humanBones) {
      const obj = await gltf.parser.getDependency('node', node);
      if (VRM_BONES[bone]) named.set(obj, VRM_BONES[bone]);
      (obj as THREE.Object3D).userData.human = bone;
    }
  } else scene.traverse((o) => { if (UE_BONES[o.name]) named.set(o, UE_BONES[o.name]); });
  const positions: Record<string, number[]> = {};
  const p = new THREE.Vector3();
  scene.traverse((o) => {
    let at: THREE.Object3D | null = o;
    while (at && !named.has(at)) at = at.parent;
    jointOfBone.set(o, at ? JOINTS.indexOf(named.get(at)!) : 0);
    const name = named.get(o);
    if (name && !positions[name] && !(name === 'hips' && o.name === 'root')) positions[name] = o.getWorldPosition(p).toArray();
  });
  for (const j of JOINTS) if (!positions[j]) throw new Error(`no ${j}`);

  // Bend the fingers a little: each finger bone turns about the character's front axis, away from the T-pose line
  scene.traverse((o) => {
    const human: string = o.userData.human ?? o.name;
    const bend = curlOf(human);
    const left = /^left|_l$/.test(human), right = /^right|_r$/.test(human);
    if (!bend || !(left || right) || /metacarpal/i.test(human)) return;
    const world = o.getWorldQuaternion(new THREE.Quaternion());
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), left ? -bend : bend);
    const parent = o.parent!.getWorldQuaternion(new THREE.Quaternion());
    o.quaternion.copy(parent.invert().multiply(turn).multiply(world));
    o.updateMatrixWorld(true);
  });

  // Gather triangles, one tile per texture
  const tiles: Tile[] = [];
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], ji: number[] = [], jw: number[] = [], tri: number[] = [], tileOf: number[] = [];
  const vp = new THREE.Vector3(), vn = new THREE.Vector3(), acc = new THREE.Vector3(), accN = new THREE.Vector3(), tmp = new THREE.Vector3();
  let outside = 0;
  const seen = new Set<string>();
  const meshes: THREE.SkinnedMesh[] = [];
  scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isMesh) meshes.push(o as THREE.SkinnedMesh); });
  for (const mesh of meshes) {
    const mat = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
    const matIndex = json.materials.findIndex((m: any) => m.name === mat.name);
    const vm = vrm?.materialProperties?.[matIndex];
    const c = vm?.vectorProperties?._Color ?? [1, 1, 1, 1];
    const img = opts.dropTextures ? null : ((mat.map?.image as CanvasImageSource) ?? null);
    const tint = opts.dropTextures ? new THREE.Color(1, 1, 1) : new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
    const detail = /Eye|Brow|Mouth/i.test(mat.name);
    let t = tiles.findIndex((x) => x.img === img && x.tint.equals(tint) && x.name === mat.name);
    if (t < 0) { t = tiles.length; tiles.push({ img, w: 0, h: 0, x: 0, y: 0, tint, detail, solid: json.materials[matIndex]?.alphaMode === undefined || json.materials[matIndex]?.alphaMode === 'OPAQUE', name: mat.name }); }
    const g = mesh.geometry;
    const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
    const bones = mesh.skeleton.bones, inv = mesh.skeleton.boneInverses;
    const mats = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, inv[i]).multiply(mesh.bindMatrix));
    const idx = g.index!;
    const map = new Map<number, number>();
    for (let k = 0; k < idx.count; k += 3) {
      const abc = [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)];
      const key = `${t}:${abc.map((v) => [P.getX(v), P.getY(v), P.getZ(v)].map((n) => n.toFixed(5)).join()).sort().join('|')}`;
      if (vrm && seen.has(key)) continue; // some files draw the same surface twice
      seen.add(key);
      for (const v of abc) {
        let at = map.get(v);
        if (at === undefined) {
          at = pos.length / 3;
          map.set(v, at);
          vp.fromBufferAttribute(P, v); vn.fromBufferAttribute(N, v); acc.set(0, 0, 0); accN.set(0, 0, 0);
          const sums = new Map<number, number>();
          for (let s = 0; s < 4; s++) {
            const w = SW.getComponent(v, s);
            if (!w) continue;
            const b = SI.getComponent(v, s);
            acc.addScaledVector(tmp.copy(vp).applyMatrix4(mats[b]), w);
            accN.addScaledVector(tmp.copy(vn).transformDirection(mats[b]), w);
            const j = jointOfBone.get(bones[b])!;
            sums.set(j, (sums.get(j) ?? 0) + w);
          }
          accN.normalize();
          pos.push(acc.x, acc.y, acc.z); nor.push(accN.x, accN.y, accN.z);
          const u = U.getX(v), w = U.getY(v);
          if (u < -0.001 || u > 1.001 || w < -0.001 || w > 1.001) outside++;
          uv.push(THREE.MathUtils.clamp(u, 0, 1), THREE.MathUtils.clamp(w, 0, 1));
          tileOf.push(t);
          const best = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 4);
          const total = best.reduce((a, b) => a + b[1], 0);
          const q = best.map(([, w2]) => Math.round((w2 / total) * 255));
          q[0] += 255 - q.reduce((a, b) => a + b, 0);
          for (let s = 0; s < 4; s++) { ji.push(best[s]?.[0] ?? 0); jw.push(q[s] ?? 0); }
        }
        tri.push(at);
      }
    }
  }

  if (opts.headOnly) {
    const neck = positions.neck[1] - 0.01;
    const own = (v: number) => !/Tops|Accessory/.test(tiles[tileOf[v]].name) && (JOINTS[ji[v * 4]] === 'head' || (JOINTS[ji[v * 4]] === 'neck' && pos[v * 3 + 1] > neck));
    for (let k = tri.length - 3; k >= 0; k -= 3) if (![tri[k], tri[k + 1], tri[k + 2]].every(own)) tri.splice(k, 3);
  }

  // Clothes hide skin with see-through texture: drop triangles that would never be drawn
  const alphaOf = new Map<Tile, { d: Uint8ClampedArray; s: number }>();
  for (const t of tiles) {
    if (!t.img || t.solid) continue;
    const s = 512, c = document.createElement('canvas'); c.width = c.height = s;
    const x = c.getContext('2d', { willReadFrequently: true })!; x.drawImage(t.img, 0, 0, s, s);
    alphaOf.set(t, { d: x.getImageData(0, 0, s, s).data, s });
  }
  for (let k = tri.length - 3; k >= 0; k -= 3) {
    const a = alphaOf.get(tiles[tileOf[tri[k]]]);
    if (!a) continue;
    let shown = false;
    for (let i = 0; i <= 6 && !shown; i++) for (let j = 0; j <= 6 - i && !shown; j++) {
      const w = [i / 6, j / 6, (6 - i - j) / 6];
      const at = (o: number) => w[0] * uv[tri[k] * 2 + o] + w[1] * uv[tri[k + 1] * 2 + o] + w[2] * uv[tri[k + 2] * 2 + o];
      const px = Math.min(a.s - 1, Math.floor(at(0) * a.s)), py = Math.min(a.s - 1, Math.floor(at(1) * a.s));
      shown = a.d[(py * a.s + px) * 4 + 3] > 110;
    }
    if (!shown) tri.splice(k, 3);
  }

  // Pack the textures: body and clothes get the big squares
  const A = opts.atlas, pad = 4;
  const size = (t: Tile) => /Body|Tops|Onepiece/i.test(t.name) ? 0.5 : /Face_00_SKIN|Bottoms|Hair|HAIR/.test(t.name) ? 0.25 : t.detail ? 0.125 : 0.25;
  const order = tiles.map((_, i) => i).sort((a, b) => size(tiles[b]) - size(tiles[a]));
  const pack = (shrink: number) => {
    const used: Array<[number, number, number, number]> = [];
    for (const i of order) {
      const s = Math.floor(A * size(tiles[i]) * shrink);
      let placed = false;
      for (let y = 0; y + s <= A && !placed; y += Math.max(8, s / 4)) for (let x = 0; x + s <= A && !placed; x += Math.max(8, s / 4)) {
        if (used.some(([a, b, c, d]) => x < a + c && x + s > a && y < b + d && y + s > b)) continue;
        used.push([x, y, s, s]); Object.assign(tiles[i], { x, y, w: s, h: s }); placed = true;
      }
      if (!placed) return false;
    }
    return true;
  };
  let shrink = 1;
  while (!pack(shrink)) shrink *= 0.94;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = A;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  for (const t of tiles) {
    const c = document.createElement('canvas'); c.width = t.w; c.height = t.h;
    const x = c.getContext('2d', { willReadFrequently: true })!; x.imageSmoothingQuality = 'high';
    if (t.img) {
      x.drawImage(t.img, 0, 0, t.w, t.h); // edge strips, then the picture inside the padding
      x.clearRect(pad, pad, t.w - 2 * pad, t.h - 2 * pad);
      x.drawImage(t.img, pad, pad, t.w - 2 * pad, t.h - 2 * pad);
    } else { x.fillStyle = '#fff'; x.fillRect(0, 0, t.w, t.h); }
    const d = x.getImageData(0, 0, t.w, t.h);
    const [r, g, b] = t.tint.toArray().map((n) => THREE.MathUtils.clamp(new THREE.Color(n, n, n).convertLinearToSRGB().r, 0, 1));
    for (let i = 0; i < d.data.length; i += 4) { d.data[i] *= r; d.data[i + 1] *= g; d.data[i + 2] *= b; if (t.solid) d.data[i + 3] = 255; }
    x.putImageData(d, 0, 0);
    ctx.drawImage(c, t.x, t.y);
  }
  const n = pos.length / 3;
  // Plain dark shorts under the skirts
  const skin = tiles.findIndex((t) => /Body_00_SKIN/.test(t.name));
  if (vrm && opts.shorts && skin >= 0) {
    const t = tiles[skin], hip = positions.hips[1], knee = positions.shinL[1];
    const inside = (v: number) => pos[v * 3 + 1] < hip + (hip - knee) * 0.32 && pos[v * 3 + 1] > hip - (hip - knee) * 0.42 && Math.abs(pos[v * 3]) < (hip - knee) * 0.62;
    ctx.fillStyle = ctx.strokeStyle = '#262933';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    for (let k = 0; k < tri.length; k += 3) {
      const abc = [tri[k], tri[k + 1], tri[k + 2]];
      if (tileOf[abc[0]] !== skin || !abc.every(inside)) continue;
      ctx.beginPath();
      abc.forEach((v, i) => ctx[i ? 'lineTo' : 'moveTo'](t.x + pad + uv[v * 2] * (t.w - 2 * pad), t.y + pad + uv[v * 2 + 1] * (t.h - 2 * pad)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  for (let i = 0; i < n; i++) {
    const t = tiles[tileOf[i]];
    uv[i * 2] = (t.x + pad + uv[i * 2] * (t.w - 2 * pad)) / A;
    uv[i * 2 + 1] = (t.y + pad + uv[i * 2 + 1] * (t.h - 2 * pad)) / A;
  }
  if (opts.headOnly) {
    const map = new Map<number, number>();
    const kept: number[][] = [[], [], [], [], []];
    tri.forEach((v, i) => {
      if (!map.has(v)) {
        map.set(v, map.size);
        kept[0].push(...pos.slice(v * 3, v * 3 + 3)); kept[1].push(...nor.slice(v * 3, v * 3 + 3)); kept[2].push(...uv.slice(v * 2, v * 2 + 2));
        kept[3].push(0, 0, 0, 0); kept[4].push(255, 0, 0, 0);
      }
      tri[i] = map.get(v)!;
    });
    let low = Infinity, high = -Infinity;
    for (let i = 1; i < kept[0].length; i += 3) { low = Math.min(low, kept[0][i]); high = Math.max(high, kept[0][i]); }
    const k = opts.headOnly / (high - low), z = positions.head[2];
    for (let i = 0; i < kept[0].length; i += 3) { kept[0][i] *= k; kept[0][i + 1] = (kept[0][i + 1] - low) * k; kept[0][i + 2] = (kept[0][i + 2] - z) * k; }
    const out = await encode({ pos: kept[0], nor: kept[1], uv: kept[2], ji: kept[3], jw: kept[4], tri }, canvas, 0.86, { details: tiles.filter((t) => t.detail).map((t) => [t.x, t.y, t.w, t.h]) });
    return { out, info: { n: map.size, tris: tri.length / 3, outside, shrink, bytes: out.length } };
  }
  // Feet on the ground
  let min = Infinity;
  for (let i = 0; i < n; i++) min = Math.min(min, pos[i * 3 + 1]);
  for (let i = 0; i < n; i++) pos[i * 3 + 1] -= min;
  const out = await encode({ pos, nor, uv, ji, jw, tri }, opts.dropTextures ? null : canvas, 0.86, {
    joints: JOINTS.map((j) => positions[j].map((c, k) => +(k === 1 ? c - min : c).toFixed(5))),
    /** Face parts the clay look keeps as they are */
    details: tiles.filter((t) => t.detail && !opts.dropTextures).map((t) => [t.x, t.y, t.w, t.h]),
  });
  return { out, info: { n, tris: tri.length / 3, outside, shrink, bytes: out.length } };
}

export interface Raw { pos: number[]; nor: number[]; uv: number[]; ji: number[]; jw: number[]; tri: number[] }

export async function encode(raw: Raw, canvas: HTMLCanvasElement | null, quality: number, extra: Record<string, unknown>, pbrCanvas?: HTMLCanvasElement | null) {
  const { pos, nor, uv, ji, jw, tri } = raw;
  const n = pos.length / 3;
  if (n > 65535) throw new Error('too many vertices');
  let top = 0, reach = 0;
  for (let i = 0; i < n; i++) { top = Math.max(top, pos[i * 3 + 1]); for (let k = 0; k < 3; k++) reach = Math.max(reach, Math.abs(pos[i * 3 + k])); }
  const scale = reach / 32767;
  const image = canvas ? new Uint8Array(await (await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/webp', quality))).arrayBuffer()) : new Uint8Array(0);
  const pbrBytes = pbrCanvas ? new Uint8Array(await (await new Promise<Blob>((resolve, reject) =>
    pbrCanvas.toBlob(b => b ? resolve(b) : reject(new Error('PBR encoding failed')), 'image/webp', .85))).arrayBuffer()) : null;
  let head = JSON.stringify({ v: 1, verts: n, tris: tri.length / 3, scale, height: top, image: image.length, joints: [], details: [], ...extra, ...(pbrBytes ? { pbrImage: pbrBytes.length } : {}) });
  while ((head.length + 4) % 4) head += ' ';
  const parts: Uint8Array[] = [new Uint8Array(new Uint32Array([head.length]).buffer), new TextEncoder().encode(head)];
  const P16 = new Int16Array(n * 4), N8 = new Int8Array(n * 4), U16 = new Uint16Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) { P16[i * 4 + k] = Math.round(pos[i * 3 + k] / scale); N8[i * 4 + k] = Math.round(nor[i * 3 + k] * 127); }
    U16[i * 2] = Math.round(uv[i * 2] * 65535); U16[i * 2 + 1] = Math.round(uv[i * 2 + 1] * 65535);
  }
  const T16 = new Uint16Array(tri.length + (tri.length % 2));
  T16.set(tri);
  for (const a of [P16, N8, U16, new Uint8Array(ji), new Uint8Array(jw), T16]) parts.push(new Uint8Array(a.buffer));
  parts.push(image);
  if (pbrBytes) parts.push(pbrBytes);
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
}

export interface PropSource { bytes: ArrayBuffer; at?: [number, number, number]; yaw?: number; pitch?: number; roll?: number }

/** One still object from one or more glTF files, resized so that `axis` measures `size` metres */
export async function convertProp(sources: PropSource[], opts: { axis: 'x' | 'y' | 'z'; size: number; tris: number; atlas: number; erase?: Record<string, Array<[x: number, y: number, w: number, h: number, colour: string]>> }) {
  const all = new THREE.Group();
  for (const s of sources) {
    const g = (await new GLTFLoader().parseAsync(s.bytes, '')).scene;
    g.rotation.set(THREE.MathUtils.degToRad(s.pitch ?? 0), THREE.MathUtils.degToRad(s.yaw ?? 0), THREE.MathUtils.degToRad(s.roll ?? 0), 'YXZ');
    const holder = new THREE.Group();
    holder.add(g);
    holder.position.set(...(s.at ?? [0, 0, 0]));
    all.add(holder);
  }
  all.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(all, true), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const k = opts.size / size[opts.axis];
  const raw: Raw = { pos: [], nor: [], uv: [], ji: [], jw: [], tri: [] };
  const images: CanvasImageSource[] = [], imageOf: number[] = [], names: string[] = [];
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let total = 0;
  const meshes: THREE.Mesh[] = [];
  all.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { meshes.push(m); total += m.geometry.index!.count / 3; } });
  await MeshoptSimplifier.ready;
  for (const m of meshes) {
    m.geometry.deleteAttribute('tangent');
    const g = mergeVertices(m.geometry, 1e-5), img = (m.material as THREE.MeshStandardMaterial).map?.image as CanvasImageSource;
    let at = images.indexOf(img); if (at < 0) { at = images.length; images.push(img); names.push((m.material as THREE.Material).name); }
    const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    let index: ArrayLike<number> = g.index!.array;
    if (total > opts.tris) {
      const p = new Float32Array(P.count * 3); for (let i = 0; i < P.count; i++) p.set([P.getX(i), P.getY(i), P.getZ(i)], i * 3);
      const at6 = new Float32Array(P.count * 5); for (let i = 0; i < P.count; i++) at6.set([N.getX(i), N.getY(i), N.getZ(i), U.getX(i), U.getY(i)], i * 5);
      index = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(index), p, 3, at6, 5, [0.4, 0.4, 0.4, 0.6, 0.6], null, Math.floor((index.length * opts.tris) / total / 3) * 3, 0.03)[0];
    }
    nm.getNormalMatrix(m.matrixWorld);
    const map = new Map<number, number>();
    for (let i = 0; i < index.length; i++) {
      const s = index[i];
      let to = map.get(s);
      if (to === undefined) {
        to = raw.pos.length / 3; map.set(s, to);
        v.fromBufferAttribute(P, s).applyMatrix4(m.matrixWorld);
        raw.pos.push((v.x - mid.x) * k, (v.y - box.min.y) * k, (v.z - mid.z) * k);
        v.fromBufferAttribute(N, s).applyMatrix3(nm).normalize(); raw.nor.push(v.x, v.y, v.z);
        raw.uv.push(U.getX(s), U.getY(s)); imageOf.push(at); raw.ji.push(0, 0, 0, 0); raw.jw.push(255, 0, 0, 0);
      }
      raw.tri.push(to);
    }
  }
  const side = images.length > 1 ? 2 : 1, cell = opts.atlas / side;
  const canvas = document.createElement('canvas'); canvas.width = opts.atlas; canvas.height = images.length > 2 || side === 1 ? opts.atlas : cell;
  const ctx = canvas.getContext('2d')!; ctx.imageSmoothingQuality = 'high';
  images.forEach((img, i) => {
    if (!img) return;
    const x = (i % side) * cell, y = Math.floor(i / side) * cell, k = cell / 1024;
    ctx.drawImage(img, x, y, cell, cell);
    // Maker's marks are painted over (picked on the 1024 px texture)
    for (const [ex, ey, w, h, colour] of opts.erase?.[names[i]] ?? []) { ctx.fillStyle = colour; ctx.fillRect(x + ex * k, y + ey * k, w * k, h * k); }
  });
  let outside = 0;
  for (let i = 0; i < imageOf.length; i++) {
    let [x, y] = [raw.uv[i * 2], raw.uv[i * 2 + 1]];
    if (x < -0.01 || x > 1.01 || y < -0.01 || y > 1.01) outside++;
    x = THREE.MathUtils.clamp(x, 0.002, 0.998); y = THREE.MathUtils.clamp(y, 0.002, 0.998);
    raw.uv[i * 2] = ((imageOf[i] % side) + x) * cell / canvas.width;
    raw.uv[i * 2 + 1] = (Math.floor(imageOf[i] / side) + y) * cell / canvas.height;
  }
  const out = await encode(raw, canvas, 0.8, { fade: 0.9, printed: false });
  return { out, info: { from: total, tris: raw.tri.length / 3, n: imageOf.length, images: images.length, outside, bytes: out.length, size: size.toArray().map((x) => +(x * k).toFixed(3)) } };
}

/** The right hand of a UE-style figure as a posable prop: fingers up, palm to the viewer, thumb on the right */
export async function convertHand(bytes: ArrayBuffer, height: number) {
  const scene = (await new GLTFLoader().parseAsync(bytes, '')).scene;
  scene.updateMatrixWorld(true);
  const names = ['hand_r', ...['thumb', 'index', 'middle', 'ring', 'pinky'].flatMap((f) => [1, 2, 3].map((i) => `${f}_0${i}_r`))];
  const turn = new THREE.Matrix4().set(0, 0, 1, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  const bones = names.map((n) => { const b = scene.getObjectByName(n); if (!b) throw new Error(n); return b; });
  const at = bones.map((b) => b.getWorldPosition(new THREE.Vector3()).applyMatrix4(turn));
  let mesh!: THREE.SkinnedMesh;
  scene.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && (!mesh || m.geometry.attributes.position.count > mesh.geometry.attributes.position.count)) mesh = m; });
  const g = mesh.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const jointOf = mesh.skeleton.bones.map((b) => { let o: THREE.Object3D | null = b; while (o && !bones.includes(o)) o = o.parent; return o ? bones.indexOf(o) : 0; });
  const cut = at[0].y - 0.05;
  const p = Array.from({ length: P.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(P, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(turn));
  const near = p.map((q) => q.y > cut && Math.abs(q.x - at[0].x) < 0.25);
  const top = Math.max(...p.filter((_, i) => near[i]).map((q) => q.y));
  const k = height / (top - cut);
  const raw: Raw = { pos: [], nor: [], uv: [], ji: [], jw: [], tri: [] };
  const map = new Map<number, number>(), v = new THREE.Vector3(), base = at[0].clone();
  const place = (q: THREE.Vector3) => [(q.x - base.x) * k, (q.y - cut) * k, (q.z - base.z) * k];
  for (let i = 0; i < g.index!.count; i += 3) {
    const abc = [0, 1, 2].map((o) => g.index!.getX(i + o));
    if (!abc.every((s) => near[s])) continue;
    for (const s of abc) {
      let to = map.get(s);
      if (to === undefined) {
        to = raw.pos.length / 3; map.set(s, to);
        raw.pos.push(...place(p[s]));
        v.fromBufferAttribute(N, s).transformDirection(mesh.matrixWorld).transformDirection(turn); raw.nor.push(v.x, v.y, v.z);
        raw.uv.push(THREE.MathUtils.clamp(U.getX(s), 0, 1), THREE.MathUtils.clamp(U.getY(s), 0, 1));
        const sums = new Map<number, number>();
        for (let c = 0; c < 4; c++) { const w = SW.getComponent(s, c); if (w) { const j = jointOf[SI.getComponent(s, c)]; sums.set(j, (sums.get(j) ?? 0) + w); } }
        const best = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = best.reduce((a, b) => a + b[1], 0);
        const q = best.map(([, w]) => Math.round((w / sum) * 255)); q[0] += 255 - q.reduce((a, b) => a + b, 0);
        for (let c = 0; c < 4; c++) { raw.ji.push(best[c]?.[0] ?? 0); raw.jw.push(q[c] ?? 0); }
      }
      raw.tri.push(to);
    }
  }
  let low = Infinity;
  for (let i = 1; i < raw.pos.length; i += 3) low = Math.min(low, raw.pos[i]);
  for (let i = 1; i < raw.pos.length; i += 3) raw.pos[i] -= low;
  // Each finger joint points along its bone, with the palm side towards +z, so turning it about x bends it
  const parts = names.map((name, i) => {
    const finger = i > 0, last = finger && (i - 1) % 3 === 2, first = finger && (i - 1) % 3 === 0;
    const q = new THREE.Quaternion();
    if (finger) {
      const along = last ? at[i].clone().sub(at[i - 1]) : at[i + 1].clone().sub(at[i]);
      const palm = i <= 3 ? new THREE.Vector3(-1, 0, 0.45) : new THREE.Vector3(0, 0, 1);
      const y = along.normalize(), x = new THREE.Vector3().crossVectors(y, palm).normalize(), z = new THREE.Vector3().crossVectors(x, y);
      q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    }
    return { name: finger ? `${name.split('_')[0]}${((i - 1) % 3) + 1}` : 'wrist', parent: finger ? (first ? 0 : i - 1) : -1, pos: place(at[i]).map((c, a) => +(a === 1 ? c - low : c).toFixed(5)), quat: q.toArray().map((c) => +c.toFixed(6)) };
  });
  const out = await encode(raw, null, 1, { parts });
  return { out, info: { tris: raw.tri.length / 3, n: raw.pos.length / 3, bytes: out.length } };
}
