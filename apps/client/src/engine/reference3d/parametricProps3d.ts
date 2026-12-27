import * as THREE from 'three';
import { createArchPropController } from './parametricArchProps3d';
import { createFurnitureController } from './parametricFurnitureProps3d';
import type { Obj3D } from './scene3d';

export interface ParametricPropController {
  /** True when vertex changes invalidate cached linework. */
  update(o: Obj3D, clay: boolean): boolean;
  dispose(): void;
}

type V = [number, number, number];
type Tile = [number, number, number, number];
type Surface = (u: number, v: number) => V;
const { sin, cos, PI, hypot } = Math;
const clamp = (n: number | undefined, low: number, high: number, fallback: number) =>
  Number.isFinite(n) ? Math.min(high, Math.max(low, n!)) : fallback;

// Allocate indices and the paint atlas once. Deformation only touches positions and normals.
function grid(cols: number, rows: number, [x, y, w, h]: Tile, flip = false, layout: 'flat' | 'polar' | 'tube' = 'flat') {
  const geometry = new THREE.BufferGeometry(), indices: number[] = [], uv: number[] = [];
  const count = (cols + 1) * (rows + 1), capped = layout === 'tube';
  const pos = new THREE.BufferAttribute(new Float32Array((count + (capped ? cols * 2 : 0)) * 3), 3);
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const u = i / cols, v = j / rows, a = j * (cols + 1) + i, b = a + cols + 1;
    const r = .01 + .49 * v;
    if (layout === 'polar') uv.push(x + w * (.5 + r * sin(2 * PI * u)), y + h * (.5 + r * cos(2 * PI * u)));
    else uv.push(x + w * (capped ? .8 : 1) * u, y + h * v);
    if (i < cols && j < rows) {
      if (flip) indices.push(a, b, a + 1, b, b + 1, a + 1);
      else indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  // Separate vertices keep tube ends flat and independently paintable.
  if (capped) for (let end = 0; end < 2; end++) {
    const first = count + end * cols;
    for (let i = 0; i < cols; i++) {
      const a = i * 2 * PI / cols;
      uv.push(x + w * (.85 + .1 * end + .044 * cos(a)), y + h * (.5 + .45 * sin(a)));
      if (i >= 2) indices.push(first, first + (end ? i - 1 : i), first + (end ? i : i - 1));
    }
  }
  geometry.setIndex(indices);
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('position', pos);
  return { geometry, write(point: Surface) {
    let k = 0;
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) pos.setXYZ(k++, ...point(i / cols, j / rows));
    if (capped) for (let end = 0; end < 2; end++) for (let i = 0; i < cols; i++) {
      pos.copyAt(k++, pos, end * rows * (cols + 1) + i);
    }
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  } };
}

class Parts implements ParametricPropController {
  private meshes: THREE.Mesh[] = [];
  private materials = new Set<THREE.MeshStandardMaterial>();
  private group: THREE.Group;
  constructor(group: THREE.Group) { this.group = group; }
  // Deterministic microrelief, independent of the user's paint maps.
  grain(mat: THREE.MeshStandardMaterial, woven: boolean) {
    const data = new Uint8Array(128 * 128 * 4);
    const random = mulberry32(53);
    for (let i = 0; i < 128 * 128; i++) {
      const x = i % 128, y = i >> 7;
      const pattern = woven ? sin(x * PI / 2) * cos(y * PI / 2)
        : sin(.49 * y + 2 * sin(x * .098) + sin(.15 * y));
      const height = 115 + 55 * pattern + random() * 60;
      data.set([height, height, height, 255], i * 4);
    }
    const map = new THREE.DataTexture(data, 128, 128, THREE.RGBAFormat);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(woven ? 18 : 2, woven ? 18 : 28);
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    mat.bumpMap = map;
    mat.bumpScale = woven ? .00012 : .00032;
  }
  finish(color: string, roughness = .78, metalness = 0) {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    this.materials.add(m);
    return m;
  }
  add(g: THREE.BufferGeometry, m: THREE.Material) {
    const mesh = new THREE.Mesh(g, m);
    mesh.userData.keepMaterial = true;
    mesh.userData.ownMaterial = m;
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }
  update: ParametricPropController['update'] = () => false;
  dispose() {
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      mesh.userData.celClone?.dispose();
      mesh.removeFromParent();
    }
    for (const m of this.materials) {
      // Only the procedural bump belongs to this instance. The atlas is shared.
      m.bumpMap?.dispose();
      m.dispose();
    }
  }
}

const TOP = .955, R = .51, DROP = .225, RIBS = 8, RUN = .62;
const radial = (a: number, r: number, y: number): V => [r * sin(a), y, r * cos(a)];
function profile(open: number, t: number) {
  // Interpolate the chord angle, retaining the crown's camber as it unfolds.
  const angle = Math.asin(.023 / .56) * (1 - open) + Math.atan2(R - .009, DROP) * open;
  const length = .56 + (hypot(R - .009, DROP) - .56) * open;
  const r = .009 + length * sin(angle) * t;
  const y = TOP - length * cos(angle) * t + DROP * .68 * open * (t - t ** 2.35);
  const slope = Math.atan2(length * cos(angle) - DROP * .68 * open * (1 - 2.35 * t ** 1.35), length * sin(angle));
  return { r, y, slope };
}

export function buildDynamicUmbrellaGeometry(initial = 1) {
  const outer = grid(96, 32, [.005, .505, .49, .49], true, 'polar');
  const inner = grid(96, 32, [.005, .005, .49, .49], false, 'polar');
  for (const { geometry } of [outer, inner]) {
    const colors: number[] = [];
    for (let j = 0; j <= 32; j++) for (let i = 0; i <= 96; i++) {
      const c = new THREE.Color(j >= 31 ? '#fff2d5' : geometry === outer.geometry ? '#efb34f' : '#d99239');
      colors.push(...c.multiplyScalar(i % 12 === 0 ? .91 : 1).toArray());
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  function updateDynamicUmbrella(value: number) {
    const open = clamp(value, 0, 1, 1), fold = 1 - open;
    for (const layer of [outer, inner]) layer.write((u, v) => {
      const t = v <= 30 / 32 ? v * 1.04 : v === 1 ? 1 : .989;
      const { r, y, slope } = profile(open, t);
      const s = u * RIBS % 1, wave = sin(PI * s) ** 2;
      const a = (u + .5 / RIBS) * 2 * PI + .15 * fold * t * wave;
      const offset = layer === outer || v === 1 ? .003 : .0022;
      const pleat = fold * (.019 + .012 * t ** 6) * wave * (1.45 * wave - .45) * (1 - Math.exp(-8 * t));
      const scallop = open * wave * (.127 * r * t ** 3);
      return radial(a, r + offset * sin(slope) + pleat - scallop,
        y + offset * cos(slope) + wave * (.012 * t ** 3 - .017 * open * sin(.75 * PI * t)));
    });
  }
  updateDynamicUmbrella(initial);
  return { outer: outer.geometry, inner: inner.geometry, updateDynamicUmbrella };
}

function tube(cols: number, rows: number, tile: Tile) {
  return grid(cols, rows, tile, false, 'tube');
}
// Sweep a circular section along a planar curve; its binormal stays fixed.
function sweep(shape: ReturnType<typeof grid>, path: V[], angle: number, radius: number) {
  const lateral = new THREE.Vector3(cos(angle), 0, -sin(angle));
  const axes = path.map((_, i) => new THREE.Vector3(...path[Math.min(path.length - 1, i + 1)])
    .sub(new THREE.Vector3(...path[Math.max(0, i - 1)])).normalize().cross(lateral));
  shape.write((u, v) => {
    const i = Math.round(v * (path.length - 1));
    return new THREE.Vector3(...path[i]).addScaledVector(lateral, radius * cos(2 * PI * u))
      .addScaledVector(axes[i], radius * sin(2 * PI * u)).toArray();
  });
}

function umbrella(p: Parts, initial: number) {
  const cloth = p.finish('#ffffff', .65), metal = p.finish('#b5b6b8', .29, .78);
  const dark = p.finish('#393735', .4, .5), wood = p.finish('#70442f', .42);
  cloth.vertexColors = true;
  p.grain(wood, false);
  p.grain(cloth, true);
  const canopy = buildDynamicUmbrellaGeometry(initial);
  p.add(canopy.outer, cloth);
  p.add(canopy.inner, cloth);
  let slot = 0;
  const tile = (): Tile => [.51, .005 + .041 * slot++, .48, .036];
  function rod(bottom: number, top: number, radius: number, mat: THREE.Material) {
    const g = new THREE.CylinderGeometry(radius, radius, top - bottom, 20);
    const uv = g.getAttribute('uv'), [x, y, w, h] = tile();
    for (let i = 0; i < uv.count; i++) {
      const cap = i < 42 ? 0 : i < 83 ? 1 : 2;
      uv.setXY(i, x + w * ([0, .8, .905][cap] + uv.getX(i) * (cap ? .09 : .79)), y + h * uv.getY(i));
    }
    const mesh = p.add(g, mat);
    mesh.userData.smoothLineartOutline = 'fine';
    mesh.position.y = (bottom + top) / 2;
    return mesh;
  }
  rod(.185, 1.024, .0058, metal);
  rod(.18, .199, .012, metal);
  rod(.948, .96, .0125, dark);
  const runner = rod(-.022, .004, .013, dark);
  const handle = tube(20, 26, tile());
  const path: V[] = [[0, .185, 0]];
  for (let i = 0; i <= 24; i++) path.push([.047 * (1 - cos(i * PI / 24)), .059 - .047 * sin(i * PI / 24), 0]);
  path.push([.090, .082, 0]);
  sweep(handle, path, PI / 2, .012);
  p.add(handle.geometry, wood).userData.smoothLineartOutline = 'fine';
  const end = new THREE.SphereGeometry(.012, 20, 12), uv = end.getAttribute('uv');
  const [x, y, w, h] = tile();
  for (let i = 0; i < uv.count; i++) uv.setXY(i, x + w * (.03 + .94 * uv.getX(i)), y + h * uv.getY(i));
  const handleEnd = p.add(end, wood);
  handleEnd.userData.smoothLineartOutline = 'fine';
  handleEnd.position.set(...path[path.length - 1]);
  const ribs = Array.from({ length: RIBS }, (_, i) => {
    const main = tube(8, 26, tile()), brace = tube(8, 1, tile());
    p.add(main.geometry, metal);
    p.add(brace.geometry, dark);
    return { main, brace, a: (i + .5) * 2 * PI / RIBS };
  });
  let last = NaN;
  p.update = o => {
    const open = clamp(o.propParams?.open, 0, 1, 1);
    if (open === last) return false;
    if (!Number.isNaN(last) || initial !== open) canopy.updateDynamicUmbrella(open);
    last = open;
    runner.position.y = .34 + (RUN - .34) * open;
    for (const { main, brace, a } of ribs) {
      const points = Array.from({ length: 27 }, (_, j) => {
        const { r, y } = profile(open, j === 26 ? 1.057 - .034 * open : j / 25);
        return radial(a, r, y);
      });
      sweep(main, points, a, .00135);
      sweep(brace, [radial(a, .013, runner.position.y), points[12]], a, .00115);
    }
    return true;
  };
}

let bookAtlasTexture: THREE.Texture | undefined;
let atlasLoading: Promise<void> | undefined;
export const isBookAtlasLoading = () => atlasLoading !== undefined;
export function getBookAtlasTexture(): THREE.Texture {
  if (bookAtlasTexture) return bookAtlasTexture;
  const tex: THREE.Texture = typeof Image === 'undefined'
    ? new THREE.DataTexture(new Uint8Array([238, 226, 203, 255]), 1, 1)
    : new THREE.Texture();
  if (typeof Image !== 'undefined' && typeof document !== 'undefined') {
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const ctx = pixel.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#eee2cb';
      ctx.fillRect(0, 0, 1, 1);
    }
    tex.image = pixel;
  }
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.channel = 1;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.flipY = true;
  bookAtlasTexture = tex;
  if (typeof Image !== 'undefined') {
    atlasLoading = new Promise<void>(resolve => {
      const img = new Image();
      img.onload = () => {
        tex.image = img;
        tex.needsUpdate = true;
        resolve();
      };
      img.onerror = () => resolve();
      img.src = `${import.meta.env?.BASE_URL ?? './'}figures/textures/books_atlas.webp`;
    }).finally(() => { atlasLoading = undefined; });
  }
  return tex;
}

export function waitForBookAtlas(): Promise<void> {
  getBookAtlasTexture();
  return atlasLoading ?? Promise.resolve();
}

// Pixel bounds include the sampling inset. Local coordinates start at bottom left.
function atlasRegion(left: number, right: number, top: number, bottom: number) {
  return (u: number, v: number): [number, number] =>
    [(left + (right - left) * u) / 1024, (1024 - bottom + (bottom - top) * v) / 1024];
}
const jackets = Array.from({ length: 12 }, (_, i) => {
  const left = Math.round(i * 1024 / 12) + 3, right = Math.round((i + 1) * 1024 / 12) - 3;
  return { spine: atlasRegion(left, right, 3, 509), cloth: atlasRegion(left, right, 515, 541) };
});
const pageEdges = atlasRegion(515, 1021, 963, 1021);
const leftPage = atlasRegion(515, 767, 547, 957), rightPage = atlasRegion(768, 1021, 547, 957);

function bookUV(g: THREE.BufferGeometry, sample: (i: number) => [number, number]) {
  const count = g.getAttribute('position').count;
  const uv1 = new THREE.BufferAttribute(new Float32Array(count * 2), 2);
  for (let i = 0; i < count; i++) uv1.setXY(i, ...sample(i));
  g.setAttribute('uv1', uv1);
}

function book(p: Parts, kind: Obj3D['prop']) {
  const soft = kind === 'book_paperback';
  const cover = p.finish('#ffffff', soft ? .84 : .82);
  const paper = p.finish('#ffffff', .90), binding = p.finish('#ffffff', .82);
  cover.map = paper.map = binding.map = getBookAtlasTexture();
  const { spine: spinePrint, cloth } = jackets[soft ? 5 : 0];
  const title = soft ? atlasRegion(259, 509, 547, 1021) : atlasRegion(3, 253, 547, 1021);
  if (!soft) p.grain(cover, true);
  // Each face occupies its own island, including the narrow page cuts.
  let slot = 0;
  const tile = (): Tile => {
    const i = slot++;
    return [(i % 5) * .2 + .003, Math.floor(i / 5) / 6 + .003, .194, .160];
  };
  function board(size: V, center: V, mat: THREE.Material, bevel: number, print?: 'title' | 'spine') {
    const g = new THREE.BoxGeometry(...size, 4, 4, 4);
    const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
    const islands = Array.from({ length: 6 }, tile);
    for (let i = 0; i < pos.count; i++) {
      const [x, y, w, h] = islands[Math.floor(i / 25)];
      uv.setXY(i, x + w * uv.getX(i), y + h * uv.getY(i));
      const v = new THREE.Vector3().fromBufferAttribute(pos, i);
      const core = v.clone();
      for (let k = 0; k < 3; k++) {
        const limit = size[k] / 2 - bevel;
        const d = v.getComponent(k);
        core.setComponent(k, Math.sign(d) * (Math.abs(d) > size[k] * .1 ? limit : 0));
        v.setComponent(k, Math.abs(d) > size[k] * .4 ? d : core.getComponent(k));
      }
      v.sub(core).normalize().multiplyScalar(bevel).add(core);
      pos.setXYZ(i, ...v.toArray());
    }
    // Project after beveling: the intermediate vertices now sit near the edges.
    bookUV(g, i => {
      const face = Math.floor(i / 25);
      const x = .5 + pos.getX(i) / size[0], y = .5 + pos.getY(i) / size[1], z = .5 + pos.getZ(i) / size[2];
      if (print === 'title' && face === 2) return title(x, 1 - z);
      if (print === 'spine' && face === 1) return spinePrint(y, 1 - z);
      return (mat === paper ? pageEdges : cloth)(face < 2 ? z : x, face === 2 || face === 3 ? 1 - z : y);
    });
    g.computeVertexNormals();
    g.translate(...center);
    return p.add(g, mat);
  }
  if (kind === 'book_open') {
    const hinge = grid(12, 1, tile());
    bookUV(hinge.geometry, i => spinePrint(1 - (i % 13) / 12, 1 - Math.floor(i / 13)));
    p.add(hinge.geometry, binding);
    const sides = [-1, 1].map(sign => {
      const base = board([.158, .003, .235], [sign * .079, .0015, 0], cover, .00045);
      function sheet(n: number, m: number, reverse: boolean, printed = false) {
        const shape = grid(n, m, tile(), reverse !== (sign < 0));
        bookUV(shape.geometry, i => {
          const u = (i % (n + 1)) / n, v = Math.floor(i / (n + 1)) / m;
          if (!printed) return pageEdges(u, v);
          return sign < 0 ? leftPage(1 - u, 1 - v) : rightPage(u, 1 - v);
        });
        p.add(shape.geometry, paper);
        return shape;
      }
      return { sign, base, top: sheet(40, 1, true, true), bottom: sheet(40, 1, false),
        front: sheet(40, 6, false), back: sheet(40, 6, true), cut: sheet(1, 6, true), gutter: sheet(1, 6, false) };
    });
    let last = NaN;
    p.update = o => {
      const angle = clamp(o.propParams?.openAngle, 15, 180, 150);
      if (last === angle) return false;
      last = angle;
      const a = (180 - angle) * PI / 360, c = cos(a), s = sin(a);
      hinge.write((u, v) => {
        const turn = (2 * u - 1) * a;
        return [.003 * sin(turn) + (2 * u - 1) * .0002, .003 * (1 - cos(turn)), (v - .5) * .235];
      });
      // Separate the hinges by the projected cover thickness. Taper the
      // gutter at acute angles so neither page block crosses the spine.
      for (const { sign, base, top, bottom, front, back, cut, gutter } of sides) {
        base.rotation.z = sign * a;
        base.position.set(sign * (.003 * s + .0002), .003 * (1 - c), 0);
        const point = (u: number, v: number, layer: number): V => {
          const d = .0004 + (.1546 - .001 * layer) * u;
          const arch = .003 + .015 * (1 - (1 - u) ** 3) + .029 * u * (1 - u) ** 2 - .005 * u ** 3;
          const thick = layer * Math.min(arch, d * c / Math.max(.001, s) * .97);
          return [sign * (.0002 + d * c - thick * s), d * s + .003 + thick * c, (v - .5) * (.229 - .001 * layer)];
        };
        top.write((u, v) => point(u, v, 1));
        bottom.write((u, v) => point(u, v, 0));
        front.write((u, l) => point(u, 1, l));
        back.write((u, l) => point(u, 0, l));
        cut.write((v, l) => point(1, v, l));
        gutter.write((v, l) => point(0, v, l));
      }
      return true;
    };
    return;
  }
  const h = soft ? .022 : .036, d = soft ? .195 : .235, t = soft ? .00065 : .003;
  const width = soft ? .135 : .153, x = soft ? 0 : .006;
  board([width, t, d], [x, t / 2, 0], cover, t * .22);
  board([width, t, d], [x, h - t / 2, 0], cover, t * .22, 'title');
  board([width - (soft ? .001 : .003), h - 2 * t, d - (soft ? .0006 : .006)],
    [x - (soft ? -.0004 : .0015), h / 2, 0], paper, .00014);
  if (soft) {
    board([.0008, h - 2 * t, d], [-.0671, h / 2, 0], cover, .00012, 'spine');
    return;
  }
  // One continuous binding surface, including the four raised bands.
  const sections = [[-d / 2, 0]];
  for (const z of [-.082, -.04, .04, .082]) {
    for (let j = 0; j <= 6; j++) sections.push([z - .002 + .004 * j / 6, .0012 * sin(PI * j / 6)]);
  }
  sections.push([d / 2, 0]);
  const spine = grid(24, sections.length - 1, tile(), true);
  spine.write((u, v) => {
    const [z, lift] = sections[Math.round(v * (sections.length - 1))];
    return [-.0705 - (.012 + lift) * sin(PI * u), .018 * (1 - cos(PI * u)), z];
  });
  // The raised bands have closely spaced rows. Keep print proportional to length.
  bookUV(spine.geometry, i => spinePrint((i % 25) / 24, .5 - sections[Math.floor(i / 25)][0] / d));
  p.add(spine.geometry, cover);
  // Endpapers close the two semicircular ends of the binding.
  for (const sign of [-1, 1]) {
    const cap = new THREE.BufferGeometry(), points: number[] = [], uv: number[] = [], indices: number[] = [];
    const [tx, ty, tw, th] = tile();
    for (let i = 0; i <= 24; i++) {
      const a = PI * i / 24;
      points.push(-.0705 - .012 * sin(a), .018 * (1 - cos(a)), sign * d / 2);
      uv.push(tx + tw * sin(a), ty + th * .5 * (1 - cos(a)));
      if (i >= 2) indices.push(0, sign > 0 ? i : i - 1, sign > 0 ? i - 1 : i);
    }
    cap.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    cap.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    bookUV(cap, i => cloth(sin(PI * i / 24), .5 * (1 - cos(PI * i / 24))));
    cap.setIndex(indices);
    cap.computeVertexNormals();
    p.add(cap, binding);
  }
  const ribbon = grid(1, 18, tile(), true);
  ribbon.write((u, v) => [-.049 + .009 * u + .006 * v * v,
    .0003 + .0177 * (1 - v) ** 2, .1145 + .041 * v + .001 * u]);
  ribbon.geometry.setAttribute('uv1', ribbon.geometry.getAttribute('uv').clone());
  const satin = p.finish('#cbb590', .47);
  satin.side = THREE.DoubleSide;
  p.add(ribbon.geometry, satin);
}

export interface ShelfBookPlacement {
  layer: number;
  kind: 'upright' | 'lean' | 'stack';
  position: V;
  size: V;
  rotation: V; // XYZ Euler radians, dimensions in local book space
  corners: V[];
  color: string;
}
const palette = ['#96594a', '#414f60', '#697864', '#c4ab87', '#915f42', '#484643', '#748898', '#746151', '#a67a59'];
const shelves = [[.0738, .215], [.3412, .192], [.5851, .200], [.8372, .224], [1.1129, .282], [1.4503, .292]];
const fallbackShelves = [.03, .465, .915, 1.365].map(y => [y, .38]);

function mulberry32(seed: number) {
  return () => {
    let t = seed += 0x6d2b79f5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function computeBookshelfLayout(density: number, seed: number, useModelledShelves = true): ShelfBookPlacement[] {
  const books: ShelfBookPlacement[] = [], fill = clamp(density, 0, 1, 0);
  if (fill <= .001) return books;
  const random = mulberry32(Math.round(clamp(seed, 1, 999, 1)));
  const bin = useModelledShelves, limit = bin ? .512 : .40, gap = .00125;
  const rows = bin ? shelves : fallbackShelves;
  rows.forEach(([rest, maxH], layer) => {
    // Reserve disjoint x intervals for groups. A stack shares an interval
    // but has disjoint y intervals, including the clearance between books.
    const groups = fill > .65 ? 3 : fill > .28 ? 2 : 1;
    const span = 2 * limit / groups;
    for (let group = 0; group < groups; group++) {
      const start = -limit + group * span;
      const width = Math.min(span - gap, Math.max(.044, span * fill));
      let left = start + random() * (span - width - gap);
      const right = left + width;
      function candidate(kind: ShelfBookPlacement['kind'], y: number, x: number) {
        const size: V = [.016 + .028 * random(), maxH * (.68 + .30 * random()), .14 + .07 * random()];
        const rotation: V = [0, kind === 'stack' ? (random() * 8 - 4) * PI / 180 : 0,
          kind === 'stack' ? PI / 2 : kind === 'lean' ? (10 + 14 * random()) * PI / 180 : 0];
        const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rotation));
        const offsets = Array.from({ length: 8 }, (_, i) => new THREE.Vector3(
          (i & 1 ? .5 : -.5) * size[0], (i & 2 ? .5 : -.5) * size[1], (i & 4 ? .5 : -.5) * size[2]
        ).applyMatrix4(matrix));
        const { max } = new THREE.Box3().setFromPoints(offsets);
        const front = bin ? .13 + random() * .075 : .13 - random() * Math.min(.012, .24 - 2 * max.z);
        const center = new THREE.Vector3(x + max.x, y + max.y, front - max.z);
        const corners = offsets.map(v => v.add(center).toArray());
        if (corners.some(([cx, cy, cz]) => cx < x - 1e-10 || cx > right || cy < rest - 1e-10 ||
          cy > rest + maxH || cz < (bin ? -.21 : -.11) || cz > (bin ? .21 : .13))) return;
        const item: ShelfBookPlacement = { layer, kind, size, rotation, position: center.toArray(), corners,
          color: palette[Math.floor(random() * palette.length)] };
        return { item, end: x + 2 * max.x, top: y + 2 * max.y };
      }
      if (group === 1 && random() < .58) {
        const pile: ShelfBookPlacement[] = [];
        let y = rest, end = left;
        const count = 2 + Math.floor(random() * 3);
        for (let i = 0; i < count; i++) {
          const next = candidate('stack', y, left + .006 * random());
          if (!next) break;
          pile.push(next.item);
          y = next.top + gap;
          end = Math.max(end, next.end);
        }
        if (pile.length >= 2) {
          books.push(...pile);
          left = end + gap;
        }
      }
      const lean = random() < .58;
      while (left + .016 <= right) {
        const tilted = lean && right - left < .135 ? candidate('lean', rest, left) : undefined;
        const next = tilted ?? candidate('upright', rest, left);
        if (!next) break;
        books.push(next.item);
        left = next.end + gap;
        if (tilted) break;
      }
    }
  });
  return books;
}

function shelfGeometry(books: ShelfBookPlacement[], bin: boolean, seed = 1) {
  const geometry = new THREE.BufferGeometry(), positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = [];
  // Corner bits denote positive local X, Y and Z respectively. Spines face +Z.
  const faces = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  const uv1: number[] = [], random = mulberry32(Math.round(clamp(seed, 1, 999, 1)) ^ 0x51ab);
  let previous = -1;
  books.forEach(({ corners }, i) => {
    let index = Math.floor(random() * (i ? 11 : 12));
    if (i && index >= previous) index++;
    previous = index;
    const jacket = jackets[index], shade = .93 + .07 * random();
    faces.forEach((face, f) => {
      const base = positions.length / 3, c = f >= 2 && f <= 4 ? 1 : shade;
      for (const [j, k] of face.entries()) {
        positions.push(...corners[k]);
        colors.push(c, c, c);
        // Local X is thickness even for stacked books. Stripes run along Y or Z.
        const x = k & 1, y = (k >> 1) & 1, z = (k >> 2) & 1;
        uv1.push(...(f === 5 ? jacket.spine(x, y) : f < 2 ? jacket.cloth(z, y) : pageEdges(f === 4 ? y : z, x)));
        const cell = i * 6 + f;
        // Unoccupied upper-left rectangle of bookshelf.bin, or the ninth
        // tile of the eight-part fallback. Never rescale the cabinet UVs.
        const u = (cell % 48 + (j === 1 || j === 2 ? .96 : .04)) / 48;
        const v = (Math.floor(cell / 48) + (j >= 2 ? .96 : .04)) / 48;
        uv.push((bin ? .005 : .675) + .316 * u, bin ? .88 + .115 * v : .675 + .316 * v);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    });
  });
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

class BookshelfParametricController extends Parts {
  constructor(group: THREE.Group, bin: boolean, material: THREE.Material) {
    super(group);
    const finish = this.finish('#ffffff', .78, .04);
    finish.map = getBookAtlasTexture();
    const mesh = this.add(shelfGeometry([], bin), finish);
    mesh.name = 'Shelf books';
    let last = '';
    this.update = (o, clay) => {
      if (finish.vertexColors !== !clay) {
        finish.vertexColors = !clay;
        finish.needsUpdate = true;
      }
      if (clay && 'color' in material) finish.color.copy(material.color as THREE.Color);
      else finish.color.set('#ffffff');
      const density = o.propParams?.bookDensity ?? 0, seed = o.propParams?.bookSeed ?? 1;
      const key = density + '/' + seed;
      if (key === last) return false;
      last = key;
      const books = computeBookshelfLayout(density, seed, bin);
      mesh.visible = books.length > 0;
      mesh.geometry.dispose();
      mesh.geometry = shelfGeometry(books, bin, seed);
      return true;
    };
  }
}

export function createParametricPropController(o: Obj3D, group: THREE.Group, material: THREE.Material,
  hasModelAsset: boolean): ParametricPropController | undefined {
  if (o.kind !== 'prop') return;
  const furniture = createFurnitureController(o, group, hasModelAsset);
  if (furniture) return furniture;
  if (!hasModelAsset && o.modelled === true && o.prop) {
    const arch = createArchPropController(o.prop, group, material, o);
    if (arch) return arch;
  }
  let controller: Parts;
  if (o.prop === 'bookshelf') controller = new BookshelfParametricController(group, hasModelAsset, material);
  else if (o.prop === 'umbrella' && o.modelled) {
    controller = new Parts(group);
    umbrella(controller, clamp(o.propParams?.open, 0, 1, 1));
  } else if (o.prop === 'book_hardcover' || o.prop === 'book_paperback' || o.prop === 'book_open') {
    controller = new Parts(group);
    book(controller, o.prop);
  } else return;
  controller.update(o, o.look !== 'color');
  return controller;
}
