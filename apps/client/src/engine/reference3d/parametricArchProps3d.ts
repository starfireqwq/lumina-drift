import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Obj3D, PropKind } from './scene3d';
import type { ParametricPropController } from './parametricProps3d';

type V = [number, number, number];
const { PI, sin, cos } = Math;
const sides = [-1, 1];
const limit = (v: number | undefined, min: number, max: number, fallback: number) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v!)) : fallback;

export function getStairsMetrics(stepCount = 6, railingMode = 0) {
  const count = Math.round(limit(stepCount, 3, 16, 6));
  const mode = Math.round(limit(railingMode, 0, 3, 0));
  const railingSides = sides.filter((_, i) => mode & (1 << i));
  return { stepCount: count, railingMode: mode, railingSides, width: 1, rise: .17, run: .28,
    depth: count * .28, height: count * .17, minZ: .14 - count * .28, maxZ: .14,
    totalHeight: count * .17 + (mode ? .92 : 0) };
}

const finishes = {
  plaster: [0xeeeae1, .91], oak: [0xc99561, .54], trim: [0xa67145, .55], recess: [0x68432b, .74],
  concrete: [0xbcbab4, .91], stone: [0xd8cdb8, .84], carved: [0xc0b6a3, .86], terrazzo: [0xeee5d6, .54],
  steel: [0xc3c7ca, .31, .76], zinc: [0xaeb8bf, .46, .65], iron: [0x303133, .62, .48],
  rubber: [0x222322, .83], glass: [0xb6dde5, .09], slate: [0x25463b, .96], chalk: [0xfbf7ee, .96],
  lemon: [0xfce091, .9], porcelain: [0xfffaf0, .24], crust: [0xc17a36, .73], golden: [0xe4a258, .63],
  berry: [0x9f3344, .36], cream: [0xffe5ba, .61], coffee: [0x482618, .35],
} as const;
type Finish = keyof typeof finishes;

// Local surface coordinates on TEXCOORD_1 keep the grain independent of the paint atlas.
function finish(key: Finish) {
  const [color, roughness, metalness = 0] = finishes[key];
  const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
  if (key === 'glass') {
    m.transparent = true;
    m.opacity = .18;
    m.depthWrite = false;
    m.side = THREE.DoubleSide;
  }
  const wood = key === 'oak' || key === 'trim';
  if (wood || ['terrazzo', 'stone', 'carved', 'concrete', 'steel', 'zinc'].includes(key)) {
    const data = new Uint8Array(256 * 256 * 4);
    let seed = 83;
    const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
    for (let y = 0; y < 256; y++) {
      const brush = random() * 23;
      for (let x = 0; x < 256; x++) {
        const grain = x + 2 * sin(y * .049 + x * .15) + sin(y * .025 + x * .064);
        const shade = wood ? 224 + 13 * sin(grain * .54) + 9 * sin(grain * 1.7) + 9 * random()
          : key === 'steel' ? 227 + brush + 5 * random()
          : key === 'terrazzo' && random() < .065 ? 100 + 100 * random() : 226 + 29 * random();
        data.set([shade, shade, shade, 255], (256 * y + x) * 4);
      }
    }
    const map = new THREE.DataTexture(data, 256, 256);
    map.channel = 1;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    m.map = m.bumpMap = map;
    m.bumpScale = .00055;
  }
  return m;
}

// A fixed tile order keeps paint in place as parts move or more shelves fill up.
class Assembly {
  root = new THREE.Group();
  moving = new THREE.Group();
  parent = this.root;
  cursor = 0;
  grid = 12;
  private batches = new Map<THREE.Group, Map<Finish, THREE.BufferGeometry[]>>();
  private materials = new Map<Finish, THREE.MeshStandardMaterial>();

  add(key: Finish, g: THREE.BufferGeometry, x: number, y: number, z: number) {
    const uv = g.getAttribute('uv');
    const local = uv.clone();
    const slot = this.cursor++;
    const box = g instanceof THREE.BoxGeometry;
    const cylinder = g instanceof THREE.CylinderGeometry;
    // Cylinder caps index the rim before the centre vertices.
    const starts = g.groups.map(({ start, count }) => {
      let first = Infinity;
      for (let j = start; j < start + count; j++) first = Math.min(first, g.index!.getX(j));
      return first;
    });
    let face = 0;
    for (let i = 0; i < uv.count; i++) {
      let u = uv.getX(i), v = uv.getY(i);
      // Three offsets the poles by half a longitude segment beyond [0, 1].
      if (g instanceof THREE.SphereGeometry) u = .04 + .92 * u;
      if (box || cylinder) {
        while (face + 1 < starts.length && i >= starts[face + 1]) face++;
        if (box) {
          const p = g.parameters;
          const w = face < 2 ? p.depth : p.width, h = face === 2 || face === 3 ? p.depth : p.height;
          const turn = (key === 'oak' || key === 'trim') && w > h;
          local.setXY(i, turn ? v * h : u * w, turn ? u * w : v * h);
          u = (face % 3 + .02 + .96 * u) / 3;
          v = (Math.floor(face / 3) + .02 + .96 * v) / 2;
        } else if (face) {
          u = .76 + .23 * u;
          v = (face - 1 + .02 + .96 * v) / 2;
        } else u *= .74;
      }
      uv.setXY(i, (slot % this.grid + .02 + .96 * u) / this.grid,
        (Math.floor(slot / this.grid) + .02 + .96 * v) / this.grid);
    }
    g.setAttribute('uv1', local);
    g.translate(x, y, z);
    let batch = this.batches.get(this.parent);
    if (!batch) this.batches.set(this.parent, batch = new Map());
    if (!batch.has(key)) batch.set(key, []);
    batch.get(key)!.push(g);
  }

  box(key: Finish, w: number, h: number, d: number, x: number, y: number, z: number) {
    this.add(key, new THREE.BoxGeometry(w, h, d), x, y, z);
  }
  round(key: Finish, r: number, h: number, x: number, y: number, z: number, top = r, n = 24) {
    this.add(key, new THREE.CylinderGeometry(top, r, h, n), x, y, z);
  }
  rod(key: Finish, r: number, a: V, b: V, n = 12) {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b);
    const mid = start.clone().lerp(end, .5);
    const g = new THREE.CylinderGeometry(r, r, start.distanceTo(end), n);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.sub(start).normalize()));
    this.add(key, g, mid.x, mid.y, mid.z);
  }
  oval(key: Finish, x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    this.add(key, new THREE.SphereGeometry(1, 16, 10).scale(rx, ry, rz), x, y, z);
  }
  frame(key: Finish, x: number, y: number, z: number, w: number, h: number, t: number, d: number) {
    for (const s of sides) {
      this.box(key, t, h, d, x + s * (w - t) / 2, y, z);
      this.box(key, w - 2 * t, t, d, x, y + s * (h - t) / 2, z);
    }
  }
  flush() {
    for (const [parent, batch] of this.batches) for (const [key, pieces] of batch) {
      let m = this.materials.get(key);
      if (!m) this.materials.set(key, m = finish(key));
      const mesh = new THREE.Mesh(mergeGeometries(pieces), m);
      mesh.name = key;
      mesh.userData.objectId = this.root.userData.objectId;
      mesh.userData.keepMaterial = true;
      mesh.userData.ownMaterial = m;
      mesh.castShadow = mesh.receiveShadow = key !== 'glass';
      if (key === 'glass') {
        // Skip only the depth-only body. Its line segments remain independently drawable.
        mesh.onBeforeRender = (_r, _s, _c, geometry, material) => {
          geometry.setDrawRange(0, material.colorWrite ? Infinity : 0);
        };
        mesh.onAfterRender = () => mesh.geometry.setDrawRange(0, Infinity);
      }
      parent.add(mesh);
    }
    this.batches.clear();
  }
  clear() {
    this.root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      node.userData.edges?.geometry.dispose();
      node.userData.celClone?.dispose();
      node.geometry.dispose();
    });
    this.root.clear();
    this.cursor = 0;
    this.parent = this.root;
  }
  dispose() {
    this.clear();
    this.root.removeFromParent();
    for (const m of this.materials.values()) {
      m.map?.dispose();
      m.dispose();
    }
    this.materials.clear();
  }
}

function door(a: Assembly) {
  for (const s of sides) {
    a.box('plaster', 1.55, 2.6, .15, s * 1.225, 1.3, 0);
    for (const f of sides) {
      a.box('trim', 1.48, .109, .016, s * 1.26, .0545, f * .083);
      a.box('oak', .07, 2.12, .018, s * .485, 1.06, f * .084);
      a.box('trim', .012, 2.1, .009, s * .503, 1.05, f * .0975);
    }
    a.box('oak', .014, 2.05, .15, s * .443, 1.025, 0);
    a.box('trim', .016, 2.032, .021, s * .428, 1.016, -.01);
    a.box('oak', .9, .07, .018, 0, 2.085, s * .084);
    a.box('trim', .994, .012, .009, 0, 2.103, s * .0975);
  }
  a.box('plaster', .9, .55, .15, 0, 2.325, 0);
  a.box('oak', .872, .018, .15, 0, 2.041, 0);
  a.moving.name = 'doorPivot';
  a.moving.position.set(-.43, 0, .06);
  a.root.add(a.moving);
  for (const y of [.21, 1.02, 1.83]) {
    a.round('steel', .007, .108, -.43, y, .06);
    a.box('steel', .02, .09, .004, -.44, y, .063);
  }
  a.parent = a.moving;
  a.box('oak', .85, 2.014, .039, .43, 1.017, -.034);
  for (const s of sides) {
    for (const [y, h] of [[.47, .68], [1.4, 1.03]]) {
      a.frame('trim', .43, y, -.034 + s * .021, .646, h, .026, .005);
      a.frame('oak', .43, y, -.034 + s * .024, .63, h - .016, .015, .006);
    }
    const z = -.034 + s * .08;
    a.box('steel', .043, .153, .009, .784, .99, -.034 + s * .024);
    a.rod('steel', .018, [.784, 1.025, -.034 + s * .027], [.784, 1.025, z]);
    a.rod('steel', .012, [.784, 1.025, z], [.655, 1.025, z + s * .008]);
    a.rod('iron', .008, [.784, .956, -.034 + s * .028], [.784, .956, -.034 + s * .031]);
  }
}

function windowWall(a: Assembly) {
  a.box('plaster', 4, .85, .16, 0, .425, 0);
  a.box('plaster', 4, .45, .16, 0, 2.575, 0);
  a.box('oak', 3.01, .042, .28, 0, .871, 0);
  for (const s of sides) {
    a.box('plaster', .55, 1.5, .16, 1.725 * s, 1.6, 0);
    a.box('oak', .042, 1.458, .193, s * 1.429, 1.621, 0);
    for (const y of [.904, 2.296]) {
      a.box('steel', 2.816, .024, .066, 0, y, s * .036);
      a.box('zinc', 2.816, .038, .009, 0, y, s * .064);
    }
  }
  a.box('oak', 2.816, .042, .193, 0, 2.329, 0);
  a.moving.name = 'slidingSash';
  a.root.add(a.moving);
  for (const s of sides) {
    a.parent = s > 0 ? a.moving : a.root;
    const x = s * .694, z = s * .036;
    a.frame('steel', x, 1.6, z, 1.428, 1.368, .04, .044);
    a.box('glass', 1.348, 1.288, .006, x, 1.6, z);
    a.box('zinc', .026, .135, .016, s * 1.388, 1.55, z + s * .03);
    a.box('iron', .012, .092, .004, s * 1.388, 1.55, z + s * .039);
    a.box('steel', .014, .064, .018, s * 1.388, 1.55, z + s * .049);
  }
}

function stairs(a: Assembly, metrics: ReturnType<typeof getStairsMetrics>) {
  const { stepCount, run, rise, railingSides } = metrics;
  a.grid = 16;
  for (let i = 0; i < stepCount; i++) {
    a.cursor = i * 12;
    const y = (i + 1) * rise, z = -run * i;
    a.box('concrete', 1, y - .026, run - .015, 0, (y - .026) / 2, z - .0075);
    if (i) a.box('concrete', 1, y - rise, .015, 0, (y - rise) / 2, z + .1325);
    a.box('oak', .85, .026, run - .009, 0, y - .013, z - .0045);
    a.box('zinc', .85, .026, .009, 0, y - .013, z + .1355);
    for (const s of sides) a.box('concrete', .075, .026, run, s * .4625, y - .013, z);
    for (const s of railingSides) {
      a.cursor = i * 12 + (s < 0 ? 6 : 9);
      const x = s * .4625, front = z + .056;
      a.round('iron', .032, .012, x, y + .006, front);
      a.round('iron', .011, .888, x, y + .456, front);
    }
  }
  for (const s of railingSides) {
    a.cursor = s < 0 ? 192 : 202;
    const x = s * .4625, last = stepCount - 1;
    const lo: V = [x, rise + .9, .056], hi: V = [x, rise * stepCount + .9, .056 - last * run];
    a.rod('iron', .02, lo, hi, 20);
    for (const p of [lo, hi]) {
      const end: V = [x, p[1], p === lo ? .12 : metrics.minZ + .02];
      a.rod('iron', .02, p, end, 20);
      for (const q of [p, end]) a.oval('iron', ...q, .02, .02, .02);
    }
  }
}

function blackboard(a: Assembly) {
  a.box('slate', 3.55, 1.17, .05, 0, 1.54, 0);
  a.frame('oak', 0, 1.54, .009, 3.64, 1.26, .045, .078);
  a.frame('trim', 0, 1.54, .049, 3.57, 1.19, .01, .007);
  a.box('steel', 3.64, .012, .132, 0, .886, .05);
  for (const z of [-.012, .112]) a.box('steel', 3.64, .026, .008, 0, .905, z);
  for (const s of sides) a.box('steel', .01, .026, .116, 1.815 * s, .905, .05);
  a.box('rubber', .208, .021, .068, -.84, .9025, .064);
  a.box('oak', .216, .022, .072, -.84, .924, .064);
  for (const [i, x] of [-1.41, -1.24, -.36, .61, .83, 1.32].entries()) {
    a.rod(i === 3 || i === 4 ? 'lemon' : 'chalk', .008, [x, .9, .078], [x + .105, .9, .069]);
  }
  for (const x of [-1.45, 0, 1.45]) {
    a.add('steel', new THREE.TorusGeometry(.021, .004, 8, 24), x, 2.195, -.015);
    a.box('steel', .032, .024, .027, x, 2.169, -.015);
  }
}

// Bend all six faces of a subdivided block so the intrados and extrados share radial joints.
function arch(a: Assembly) {
  for (const x of [-1.25, 1.25]) {
    a.box('stone', .51, 1.04, .5, x, .8, 0);
    for (const f of sides) {
      a.frame('carved', x, .8, f * .26, .405, .957, .026, .02);
      a.frame('stone', x, .8, f * .271, .371, .923, .012, .01);
    }
    for (const [y, h, w, d] of [[0, .16, .8, .68], [.16, .043, .72, .62], [.203, .05, .64, .57],
      [.253, .027, .57, .54], [1.32, .04, .565, .535], [1.36, .056, .63, .57],
      [1.416, .036, .72, .62], [1.452, .028, .78, .66]]) {
      a.box(h < .05 ? 'carved' : 'stone', w, h, d, x, y + h / 2, 0);
    }
  }
  const sector = (key: Finish, i: number, inner: number, outer: number, depth: number) => {
    const g = new THREE.BoxGeometry(1, 1, depth, 6);
    const p = g.getAttribute('position');
    for (let j = 0; j < p.count; j++) {
      const theta = (i + .5) * PI / 17 - p.getX(j) * (PI / 17 - .002);
      const radius = inner + (p.getY(j) + .5) * (outer - inner);
      p.setXYZ(j, radius * cos(theta), radius * sin(theta), p.getZ(j));
    }
    g.computeVertexNormals();
    a.add(key, g, 0, 1.48, 0);
  };
  for (let i = 0; i < 17; i++) {
    if (i === 8) {
      sector('stone', i, .91, 1.54, .666);
      sector('carved', i, .98, 1.49, .68);
    } else {
      sector('stone', i, 1.01, 1.49, .5);
      sector('carved', i, 1.045, 1.087, .55);
      sector('stone', i, 1.395, 1.45, .56);
    }
  }
}

function pillar(a: Assembly) {
  a.box('stone', .5, .12, .5, 0, .06, 0);
  a.box('carved', .457, .085, .457, 0, .1625, 0);
  a.round('stone', .172, 2.24, 0, 1.5, 0, .149, 40);
  for (const s of sides) {
    const y = (n: number) => s < 0 ? n : 3 - n;
    for (const [level, r, h] of [[.232, .223, .054], [.292, .19, .066], [.352, .205, .054], [.389, .181, .02]]) {
      a.round('stone', r, h, 0, y(level), 0, r, 40);
      a.add('carved', new THREE.TorusGeometry(r - .011, .016, 10, 40).rotateX(PI / 2), 0, y(level), 0);
    }
  }
  a.box('carved', .425, .095, .425, 0, 2.8425, 0);
  a.box('stone', .47, .055, .47, 0, 2.9175, 0);
  a.box('stone', .5, .055, .5, 0, 2.9725, 0);
}

function fence(a: Assembly) {
  a.grid = 16;
  for (const x of [-1.865, 1.865]) {
    a.box('concrete', .27, .134, .28, x, .067, 0);
    a.round('zinc', .087, .018, x, .143, 0);
    a.round('zinc', .045, 2.008, x, 1.156, 0);
    a.round('steel', .054, .02, x, 2.17, 0);
    a.oval('zinc', x, 2.18, 0, .054, .02, .054);
    for (const y of [.238, 1.15, 2.114]) {
      a.round('steel', .053, .088, x, y, 0);
      a.rod('steel', .012, [x, y, -.06], [x, y, .06], 6);
    }
  }
  for (const y of [.238, 1.15, 2.114]) a.rod('zinc', y === 1.15 ? .039 : .029, [-1.865, y, 0], [1.865, y, 0], 20);
  // Clip each diagonal to the rail rectangle. Both families share one indexed mesh.
  const w = 3.73, h = 1.876;
  for (const s of sides) for (let i = -18; i <= 37; i++) {
    const offset = .1 * i, left = Math.max(0, offset), right = Math.min(w, offset + h);
    const at = (u: number): V => [s * (u - w / 2), .238 + u - offset, s * .0027];
    a.rod('steel', .0027, at(left), at(right), 6);
  }
}

function cup(a: Assembly, x: number, y: number, z: number, full: boolean) {
  a.round('porcelain', .029, .059, x, y + .0295, z, .04);
  a.add('porcelain', new THREE.TorusGeometry(.021, .005, 8, 16), x + .042, y + .033, z);
  a.add('porcelain', new THREE.TorusGeometry(.037, .003, 8, 20).rotateX(PI / 2), x, y + .059, z);
  if (full) a.round('coffee', .035, .001, x, y + .06, z);
}

function espresso(a: Assembly) {
  const x = -.78;
  for (const s of sides) for (const f of sides) a.round('rubber', .032, .037, x + s * .299, 1.0985, -.023 + f * .218);
  a.box('steel', .714, .072, .55, x, 1.153, -.023);
  a.box('iron', .647, .008, .254, x, 1.193, .111);
  for (let i = 0; i < 20; i++) a.box('steel', .022, .006, .25, x - .304 + .032 * i, 1.2, .111);
  const body = new THREE.BoxGeometry(.69, .292, .28);
  const p = body.getAttribute('position');
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0 && p.getZ(i) > 0) p.setZ(i, .218);
  body.computeVertexNormals();
  a.add('steel', body, x, 1.335, -.157);
  a.box('steel', .752, .15, .533, x, 1.556, -.031);
  a.box('zinc', .71, .029, .478, x, 1.6455, -.035);
  for (const s of sides) {
    const head = x + s * .153;
    a.round('iron', .076, .036, head, 1.463, .122);
    a.round('steel', .064, .057, head, 1.4165, .122, .074);
    a.round('zinc', .025, .025, head, 1.3755, .122);
    a.rod('steel', .012, [head, 1.414, .167], [head + .022, 1.4, .22]);
    a.rod('rubber', .019, [head + .022, 1.4, .22], [head + .091, 1.365, .366]);
    a.rod('iron', .043, [x + s * .052, 1.555, .235], [x + s * .052, 1.555, .251], 28);
    a.rod('porcelain', .036, [x + s * .052, 1.555, .251], [x + s * .052, 1.555, .254], 28);
    a.rod('iron', .002, [x + s * .052, 1.555, .255], [x + s * .066, 1.577, .255]);
    a.box('iron', .136, .041, .014, x + s * .193, 1.573, .241);
    for (let i = 0; i < 4; i++) {
      const bx = x + s * (.148 + .03 * i);
      a.rod('steel', .009, [bx, 1.573, .248], [bx, 1.573, .256]);
    }
    const end = x + s * .322;
    a.rod('rubber', .029, [end, 1.54, .235], [end, 1.54, .292]);
    a.rod('steel', .008, [end, 1.481, .124], [end + s * .047, 1.41, .24]);
    a.rod('steel', .008, [end + s * .047, 1.41, .24], [end + s * .047, 1.277, .27]);
  }
  for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) cup(a, x - .27 + .126 * i, 1.66 + j * .062, -.106, false);
}

function pastry(a: Assembly, type: number, x: number, y: number, z: number) {
  if (type === 0) {
    for (let i = -3; i <= 3; i++) {
      const scale = 1 - .16 * Math.abs(i);
      a.oval(i % 2 ? 'crust' : 'golden', x + i * .026, y + .032 * scale, z + i * i * .004,
        .031 * scale, .032 * scale, .051 * scale);
    }
  } else if (type === 1) {
    a.round('crust', .061, .027, x, y + .0135, z, .073);
    a.round('berry', .066, .004, x, y + .029, z);
    a.round('cream', .063, .005, x, y + .0335, z);
    for (const i of [-1, 0, 1]) a.oval('berry', x + i * .026, y + .046, z + i * i * .02, .016, .015, .016);
  } else if (type === 2) {
    for (let j = 0; j < 4; j++) {
      const g = new THREE.BoxGeometry(.118, .019, .148);
      const p = g.getAttribute('position');
      for (let k = 0; k < p.count; k++) if (p.getZ(k) > 0) p.setX(k, p.getX(k) * .05);
      g.computeVertexNormals();
      a.add(j % 2 ? 'cream' : 'golden', g, x, y + .0095 + .019 * j, z);
    }
    a.oval('berry', x, y + .088, z - .031, .02, .017, .02);
  } else {
    a.round('porcelain', .073, .007, x, y + .0035, z);
    cup(a, x, y + .007, z, true);
  }
}

function counter(a: Assembly, count: number) {
  a.grid = 20;
  a.box('recess', 2.71, .09, .59, 0, .045, 0);
  a.box('recess', 2.78, .93, .075, 0, .555, .2825);
  for (const s of sides) a.box('trim', .055, .93, .645, 1.3625 * s, .555, -.0025);
  for (const y of [.11, .55, .995]) a.box('oak', 2.67, .04, .57, 0, y, -.04);
  for (let i = 0; i < 64; i++) a.box(i % 4 ? 'oak' : 'trim', .036, .93, .032, (i - 31.5) * .0435, .555, .336);
  a.box('terrazzo', 2.92, .06, .78, 0, 1.05, .03);
  espresso(a);

  const x = .738;
  a.box('iron', 1.058, .038, .573, x, 1.099, .047);
  a.box('glass', 1.012, .589, .006, x, 1.4125, -.223);
  a.box('glass', 1.012, .006, .332, x, 1.707, -.057);
  // Quarter-round canopy tangent to the top and the vertical display front.
  const curve = (t: number): [number, number] => [1.497 + .21 * sin(t), .109 + .21 * cos(t)];
  const pane = new THREE.PlaneGeometry(1.012, 1, 1, 20);
  const p = pane.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i), ...curve((p.getY(i) + .5) * PI / 2));
  pane.computeVertexNormals();
  a.add('glass', pane, x, 0, 0);
  a.box('glass', 1.012, .379, .006, x, 1.3075, .319);
  for (const s of sides) {
    const end = x + s * .516;
    for (const z of [-.223, .319]) {
      const h = z < 0 ? .589 : .379;
      a.box('zinc', .02, h, .023, end, 1.118 + h / 2, z);
    }
    a.box('zinc', .02, .023, .332, end, 1.707, -.057);
    const side = new THREE.PlaneGeometry(1, 1, 21, 1);
    const pos = side.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const j = i % 22;
      const [y, z] = curve((21 - j) * PI / 40);
      pos.setXYZ(i, 0, i < 22 ? j ? y : 1.707 : 1.118, j ? z : -.223);
    }
    side.computeVertexNormals();
    a.add('glass', side, end, 0, 0);
    const rim = new THREE.BoxGeometry(.02, .023, 1, 1, 1, 20);
    const r = rim.getAttribute('position');
    for (let i = 0; i < r.count; i++) {
      const t = (.5 - r.getZ(i)) * PI / 2, radius = .21 + r.getY(i);
      r.setXYZ(i, r.getX(i), 1.497 + radius * sin(t), .109 + radius * cos(t));
    }
    rim.computeVertexNormals();
    a.add('zinc', rim, end, 0, 0);
  }
  for (const y of [1.126, 1.407]) {
    a.box('steel', 1.012, .012, .465, x, y, .027);
    a.box('zinc', 1.012, .018, .012, x, y, .259);
  }
  for (let i = 0; i < count; i++) {
    const slot = (i * 7) % 20;
    pastry(a, i % 4, x + (slot % 5 - 2) * .198, slot < 10 ? 1.132 : 1.413,
      Math.floor(slot / 5) % 2 ? -.073 : .138);
  }
}

const builders = { doorWall: door, window_wall: windowWall, stairs, cafe_counter: counter,
  blackboard, arch_gate: arch, pillar, fence };
type ArchKind = keyof typeof builders;

export function createArchPropController(kind: PropKind, group: THREE.Group, material: THREE.Material,
  o: Obj3D): ParametricPropController | undefined {
  if (o.modelled !== true || !Object.prototype.hasOwnProperty.call(builders, kind)) return;
  const a = new Assembly();
  a.root.name = kind;
  a.root.userData.objectId = o.id;
  group.add(a.root);
  let previous = '';
  let wasClay: boolean | undefined;
  const controller: ParametricPropController = {
    update(next, clay) {
      const params = next.propParams;
      const metrics = getStairsMetrics(params?.stepCount, params?.railingMode);
      const count = Math.round(limit(params?.displayDensity, 0, 1, .65) * 20);
      const key = kind === 'stairs' ? metrics.stepCount + '/' + metrics.railingMode
        : kind === 'cafe_counter' ? String(count) : kind;
      const changed = previous !== key;
      if (changed) {
        a.clear();
        const prop = kind as ArchKind;
        if (prop === 'stairs') stairs(a, metrics);
        else if (prop === 'cafe_counter') counter(a, count);
        else builders[prop](a);
        a.flush();
        previous = key;
      }
      if (kind === 'doorWall') a.moving.rotation.y = -limit(params?.doorAngle, 0, 120, 0) * PI / 180;
      if (kind === 'window_wall') a.moving.position.x = -1.388 * limit(params?.windowOpen, 0, 1, 0);
      if (changed || clay !== wasClay) {
        a.root.traverse(node => {
          if (node instanceof THREE.Mesh) node.material = clay ? material : node.userData.ownMaterial;
        });
        wasClay = clay;
      }
      return changed;
    },
    dispose() { a.dispose(); },
  };
  controller.update(o, o.look !== 'color');
  return controller;
}

export function buildArchProp(kind: PropKind, material: THREE.Material, o: Obj3D) {
  const group = new THREE.Group();
  const controller = createArchPropController(kind, group, material, o);
  return controller ? { group, controller } : undefined;
}
