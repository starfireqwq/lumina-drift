import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getPropParam, type Obj3D } from './scene3d';
import type { ParametricPropController } from './parametricProps3d';

type XYZ = [number, number, number];
type Profile = [number, number][];
type Finish = T.MeshStandardMaterial;
type Motion = (read: (key: string) => number) => void;
const { PI, sin, cos } = Math;
const rad = PI / 180;
const sides = [-1, 1];

function group(parent: T.Group, name: string, x = 0, y = 0, z = 0) {
  const node = new T.Group();
  node.name = name;
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

// Box faces and cylinder caps initially occupy the same unit square.
function separateFaces(g: T.BufferGeometry) {
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    const face = Math.floor(i * 6 / uv.count);
    uv.setXY(i, (face % 3 + .02 + uv.getX(i) * .96) / 3,
      (Math.floor(face / 3) + .02 + uv.getY(i) * .96) / 2);
  }
  return g;
}

function block(w: number, h: number, d: number, bevel = 0) {
  if (!bevel) return separateFaces(new T.BoxGeometry(w, h, d));
  const radius = Math.min(bevel, w / 2, h / 2, d / 2);
  const g = new RoundedBoxGeometry(w, h, d, 1, radius);
  // Flatten the quarter arcs onto 45° chamfers so both borders survive the 25° lineart threshold.
  // Keep the original smooth shading normals and UV seams.
  const { position, normal } = g.attributes;
  const n = new T.Vector3();
  for (let i = 0; i < position.count; i++) {
    n.fromBufferAttribute(normal, i);
    const offset = radius * (1 / n.manhattanLength() - 1);
    position.setXYZ(i, position.getX(i) + n.x * offset,
      position.getY(i) + n.y * offset, position.getZ(i) + n.z * offset);
  }
  return separateFaces(g);
}

// Extrude a rounded or clipped rectangle along Z. Give the perimeter its own continuous UV strip.
function panel(w: number, h: number, d: number, r: number, steps = 8) {
  const vertices: number[] = [], uv: number[] = [], idx: number[] = [];
  const ring: Profile = [];
  for (let k = 0; k < 4; k++) for (let j = 0; j <= steps; j++) {
    const a = (k + j / steps) * PI / 2;
    ring.push([(k === 0 || k === 3 ? 1 : -1) * (w / 2 - r) + r * cos(a),
      (k < 2 ? 1 : -1) * (h / 2 - r) + r * sin(a)]);
  }
  const n = ring.length;
  for (const sign of sides) {
    const start = vertices.length / 3;
    for (const [x, y] of ring) {
      vertices.push(x, y, sign * d / 2);
      uv.push((sign > 0 ? .51 : .01) + .48 * (x / w + .5), .01 + .78 * (y / h + .5));
    }
    for (let i = 2; i < n; i++) idx.push(start, start + i - (sign > 0 ? 1 : 0), start + i - (sign > 0 ? 0 : 1));
  }
  for (let i = 0; i <= n; i++) {
    for (const s of sides) {
      vertices.push(...ring[i % n], s * d / 2);
      uv.push(i / n, .91 + .09 * s);
    }
    const a = 2 * (n + i);
    if (i < n) idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function lathe(profile: Profile, segments = 64) {
  const g = new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), segments);
  g.normalizeNormals();
  return g;
}

function tube(points: XYZ[], radius: number, count = 32, detail = 10) {
  return new T.TubeGeometry(new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p))), count, radius, detail);
}

function tint(g: T.BufferGeometry, sample: (x: number, y: number, z: number) => T.Color) {
  const p = g.getAttribute('position'), colors: number[] = [];
  for (let i = 0; i < p.count; i++) colors.push(...sample(p.getX(i), p.getY(i), p.getZ(i)).toArray());
  g.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  return g;
}

class Kit {
  meshes: T.Mesh[] = [];
  finishes = new Set<Finish>();
  mat(color: number, roughness = .43, metalness = 0, glow = 0) {
    const m = new T.MeshStandardMaterial({ color, roughness, metalness, emissive: glow });
    this.finishes.add(m);
    return m;
  }
  oak() {
    const m = this.mat(0xd5a576, .48);
    const data = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < 65536; i++) {
      const x = i % 256, y = i >> 8;
      const phase = y + 3 * sin(x * PI / 128 + sin(y * PI / 32)) + 1.4 * cos(x * PI / 64 + y * .1);
      const c = 225 + 12 * sin(phase * PI / 4) + 9 * sin(phase * PI / 16) + 7 * sin(i * 382.53);
      data.set([c, c, c, 255], 4 * i);
    }
    const map = new T.DataTexture(data, 256, 256);
    map.wrapS = map.wrapT = T.RepeatWrapping;
    map.repeat.set(6, 6);
    map.generateMipmaps = map.needsUpdate = true;
    map.magFilter = T.LinearFilter;
    map.minFilter = T.LinearMipmapLinearFilter;
    m.map = map;
    return m;
  }
  put(parent: T.Group, g: T.BufferGeometry, m: Finish, x = 0, y = 0, z = 0, outline?: 'fine' | true) {
    const mesh = new T.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.keepMaterial = true;
    mesh.userData.ownMaterial = m;
    if (outline) mesh.userData.smoothLineartOutline = outline;
    if (g.hasAttribute('color')) m.vertexColors = true;
    parent.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }
  box(p: T.Group, m: Finish, size: XYZ, at: XYZ, bevel = 0) {
    return this.put(p, block(...size, bevel), m, ...at);
  }
  cyl(p: T.Group, m: Finish, r: number, h: number, at: XYZ, axis: 'x' | 'y' | 'z' = 'y', n = 32) {
    const g = new T.CylinderGeometry(r, r, h, n);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      const face = i < 2 * (n + 1) ? 0 : i < 4 * n + 3 ? 1 : 2;
      uv.setXY(i, (face + .02 + .96 * uv.getX(i)) / 3, uv.getY(i));
    }
    if (axis === 'z') g.rotateX(PI / 2);
    if (axis === 'x') g.rotateZ(PI / 2);
    // Thin discs and faceted fasteners already have distinct rim edges.
    return this.put(p, g, m, ...at, n > 360 / 25 && h >= r / 2 ? 'fine' : undefined);
  }
  // Allocate once from rest dimensions, including hidden pieces. Pose changes never repack the atlas.
  pack(saya: boolean) {
    const items = this.meshes.map(mesh => {
      mesh.geometry.computeBoundingBox();
      const v = mesh.geometry.boundingBox!.getSize(new T.Vector3());
      return { mesh, weight: Math.sqrt(v.x * v.y + v.y * v.z + v.z * v.x) };
    }).sort((a, b) => b.weight - a.weight);
    function split(list: typeof items, x: number, y: number, w: number, h: number) {
      if (list.length === 1) {
        const g = list[0].mesh.geometry, uv = g.getAttribute('uv');
        list[0].mesh.userData.paintTile = { rect: [x,y,x+w,y+h], range: [0,0,1,1] };
        for (let i = 0; i < uv.count; i++) uv.setXY(i, x + w * (.025 + .95 * uv.getX(i)), y + h * (.025 + .95 * uv.getY(i)));
        if (saya) g.setAttribute('uv3', uv);
        return;
      }
      const total = list.reduce((sum, i) => sum + i.weight, 0);
      let k = 1, fraction = list[0].weight / total;
      while (k < list.length - 1 && fraction + .5 * list[k].weight / total < .5) fraction += list[k++].weight / total;
      const dx = w >= h ? w * fraction : 0, dy = w < h ? h * fraction : 0;
      split(list.slice(0, k), x, y, dx || w, dy || h);
      split(list.slice(k), x + dx, y + dy, w - dx, h - dy);
    }
    split(items, 0, saya ? .75 : 0, 1, saya ? .25 : 1);
  }
  dispose() {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.userData.celClone?.dispose();
    }
    for (const m of this.finishes) { m.map?.dispose(); m.dispose(); }
  }
}


function coffee(k: Kit, root: T.Group): Motion {
  const china = k.mat(0xfffdf7, .14), silver = k.mat(0xe7e6e1, .16, .92);
  k.put(root, lathe([[0,.004],[.032,.004],[.033,0],[.036,0],[.037,.004],[.052,.005],
    [.064,.008],[.074,.013],[.079,.017],[.08,.019],[.079,.020],[.077,.020],
    [.072,.016],[.063,.012],[.051,.009],[.036,.008],[0,.008]], 96), china, 0, 0, 0, 'fine');
  const inside: Profile = [[.014,.017],[.020,.018],[.025,.020],[.030,.024],[.035,.031],
    [.040,.042],[.044,.056],[.047,.072],[.048,.085],[.048,.093]];
  k.put(root, lathe([[0,.010],[.022,.010],[.023,.008],[.028,.008],[.029,.012],[.035,.018],
    [.040,.026],[.045,.038],[.049,.052],[.052,.069],[.053,.085],[.053,.0925],
    [.0523,.0942],[.0505,.095],[.0488,.0943],...inside.slice().reverse(),[0,.017]], 96), china, 0, 0, 0, 'fine');
  k.put(root, tube([[.051,.079,0],[.064,.083,0],[.075,.079,0],[.078,.068,0],
    [.073,.055,0],[.060,.043,0],[.044,.035,0]], .0044, 48, 16), china, 0, 0, 0, 'fine');
  const liquid = k.put(root, lathe([[1,.00065],[.99,.00022],[.96,0],[.6,-.00012],[0,-.00015]], 96),
    k.mat(0x50230e, .17, .06));
  // Pack at serving size, before applying the animated scale.
  liquid.geometry.scale(.048, 1, .048);
  liquid.name = 'coffee';
  const spoon = group(root, 'spoon', 0, .01366, .056);
  spoon.rotation.y = .26;
  spoon.rotation.z = -.064;
  const bowl = k.put(spoon, lathe([[0,0],[.004,.0004],[.007,.0015],[.009,.0034],
    [.0092,.004],[.0088,.0042],[.0067,.0021],[.004,.001],[0,.0007]], 40), silver, -.021, 0, 0, 'fine');
  bowl.geometry.scale(1.62, 1, 1);
  const stem = k.put(spoon, tube([[-.009,.003,0],[.003,.004,0],[.026,.004,0],[.05,.007,0],
    [.071,.012,0]], .0028), silver, 0, 0, 0, 'fine');
  const pos = stem.geometry.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    pos.setZ(i, pos.getZ(i) * (1 + .7 * Math.exp(-(((x - .066) / .011) ** 2))));
    pos.setY(i, pos.getY(i) * .32 + .0024 + .006 * Math.max(0, (x - .026) / .045));
  }
  stem.geometry.computeVertexNormals();
  k.put(spoon, new T.SphereGeometry(.0044, 20, 10).scale(.84,.21,1), silver, .071,.0122,0, 'fine');
  return read => {
    spoon.visible = read('showSpoon') >= .5;
    for (const part of spoon.children) part.visible = spoon.visible;
    const f = read('fillLevel'), y = .017 + .06735 * f;
    liquid.visible = f > .02;
    const i = inside.findIndex(p => p[1] >= y + .00065);
    const [a, bottom] = inside[i - 1], [b, top] = inside[i];
    const radius = a + (b - a) * (y + .00065 - bottom) / (top - bottom);
    liquid.position.y = y;
    liquid.scale.set(radius / .048, 1, radius / .048);
  };
}

function phone(k: Kit, root: T.Group): Motion {
  const rim = k.mat(0x908d85,.31,.83), back = k.mat(0x55534f,.47,.28), black = k.mat(0x090a0d,.18,.26);
  const glass = k.mat(0xffffff,.19,.22), optics = k.mat(0x101b35,.09,.51);
  k.put(root, panel(.076,.155,.0075,.011), rim, 0,.0775,0);
  k.put(root, panel(.0746,.1536,.0006,.0105), back, 0,.0775,-.004);
  k.put(root, panel(.075,.154,.0006,.0107), black, 0,.0775,.004);
  const screen = panel(.072,.151,.0002,.0095);
  tint(screen, (_, y) => new T.Color(0x101724).lerp(new T.Color(0x647e99), .5 + y / .151));
  const display = k.put(root, screen, glass, 0,.0775,.0044);
  display.name = 'display';
  k.put(root, panel(.021,.005,.0002,.00249), black, 0,.146,.00455);
  k.cyl(root, optics,.00155,.0002,[.0075,.146,.0047],'z');
  for (const [s,y,h] of [[1,.099,.019],[-1,.112,.011],[-1,.098,.011],[-1,.13,.006]]) {
    k.box(root,rim,[.001,h,.0029],[s*.038,y,0],.00045);
  }
  for (const s of sides) for (const y of [.017,.138]) k.box(root,back,[.00015,.0008,.0075],[s*.038,y,0]);
  k.put(root,panel(.039,.041,.002,.008),rim,.0145,.130,-.0052);
  k.put(root,panel(.038,.040,.0003,.0075),back,.0145,.130,-.00625);
  for (const [x,y] of [[.024,.1395],[.024,.1205],[.0068,.130]]) {
    k.cyl(root,rim,.00865,.002,[x,y,-.0073],'z',48);
    k.cyl(root,black,.00785,.0005,[x,y,-.0084],'z',48);
    k.cyl(root,optics,.0059,.0003,[x,y,-.00878],'z',48);
    k.cyl(root,black,.0033,.00014,[x,y,-.00897],'z');
    k.cyl(root,optics,.0021,.00012,[x,y,-.00908],'z');
  }
  k.cyl(root,rim,.0036,.0006,[.0068,.143,-.0066],'z');
  k.cyl(root,k.mat(0xffecd4,.22),.00295,.0003,[.0068,.143,-.007],'z');
  k.cyl(root,black,.0028,.0003,[.0068,.117,-.00655],'z');
  return read => {
    const on = read('screenLit') >= .5;
    glass.color.setHex(on ? 0xffffff : 0x111111);
    display.userData.celClone?.color.copy(glass.color);
    glass.emissive.setHex(on ? 0x0c1724 : 0);
    glass.roughness = on ? .21 : .065;
  };
}

// Batch repeated details without sharing their paint coordinates.
function batch(parts: T.BufferGeometry[]) {
  const n = Math.ceil(Math.sqrt(parts.length));
  parts.forEach((g, j) => {
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (j % n + uv.getX(i)) / n, (Math.floor(j / n) + uv.getY(i)) / n);
  });
  const merged = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return merged;
}


function laptop(k: Kit, root: T.Group): Motion {
  const shell = k.mat(0x33353a,.34,.66), trim = k.mat(0x55575b,.32,.72), black = k.mat(0x101115,.52,.23);
  const deck = (w: number, d: number, h: number, y: number, z: number, m: Finish) =>
    k.put(root,panel(w,d,h,.009,1).rotateX(-PI/2),m,0,y,z);
  deck(.349,.246,.004,.002,0,black);
  deck(.355,.250,.014,.011,0,shell);
  deck(.353,.231,.001,.0185,.009,trim);
  // Raised palm rest and surrounds form a recessed keyboard well.
  deck(.353,.094,.002,.020,.0775,shell);
  deck(.353,.026,.002,.020,-.0935,shell);
  for (const s of sides) {
    k.box(root,shell,[.012,.002,.111],[s*.1705,.020,-.025]);
    k.box(root,black,[.125,.012,.005],[s*.094,.011,-.126]);
    const fins = Array.from({length: 31}, (_, i) => block(.0016,.011,.006).translate(s*.094+(i-15)*.004,.011,-.127));
    k.put(root,batch(fins),trim);
    for (const z of [-.069,-.043,.014]) {
      k.box(root,black,[.0005,.005,.015],[s*.1776,.011,z],.0002);
      k.box(root,trim,[.0006,.001,.011],[s*.1777,.012,z]);
    }
    k.cyl(root,black,.0036,.0007,[s*.1776,.011,-.089],'x');
    k.cyl(root,black,.005,.049,[s*.116,.022,-.105],'x');
    for (const end of sides) k.cyl(root,trim,.0051,.002,[s*.116+end*.023,.022,-.105],'x');
  }
  k.box(root,k.mat(0x640508,.42,.15,0x970005),[.329,.0004,.111],[0,.0192,-.025]);
  const caps: T.BufferGeometry[] = [], hot: T.BufferGeometry[] = [];
  const rows = [
    [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
    [1,1,1,1,1,1,1,1,1,1,1,1,1,2],
    [1.5,1,1,1,1,1,1,1,1,1,1,1,1,1.5],
    [1.75,1,1,1,1,1,1,1,1,1,1,1,2.25],
    [2.25,1,1,1,1,1,1,1,1,1,1,1,1.75],
    [1.25,1,1,1.25,5,1.5,1,1,1,1],
  ];
  rows.forEach((widths, row) => {
    const z = -.071 + row * .0184;
    let x = -.164;
    widths.forEach((w, col) => {
      const lit = (row === 2 && col === 2) || (row === 3 && col >= 1 && col <= 3);
      (lit ? hot : caps).push(block(w*.017-.00135,.002,.0169).translate(x+w*.0085,.0204,z));
      x += w*.017;
    });
    for (let j = 0; j < 4; j++) caps.push(block(.01565,.002,.0169).translate(.104+j*.017,.0204,z));
  });
  k.put(root,batch(caps),black);
  k.put(root,batch(hot),k.mat(0x9f171b,.4,.18,0x760004));
  k.box(root,trim,[.127,.0003,.077],[0,.02112,.076],.00014);
  k.box(root,k.mat(0x292c32,.48,.4),[.124,.00025,.074],[0,.02136,.076]);
  const lid = group(root,'lid',0,.022,-.105);
  k.put(lid,panel(.353,.224,.006,.008,1),shell,0,.118,-.003);
  for (const s of sides) k.box(lid,shell,[.041,.011,.004],[s*.116,.005,-.002]);
  k.put(lid,panel(.350,.220,.0003,.007,1),black,0,.118,.00015);
  const display = new T.PlaneGeometry(.342,.200,96,48);
  tint(display,(x,y) => {
    const t = x + y*.28;
    return new T.Color(0x727680).lerp(new T.Color(0xe2e3e6), .5+.28*cos(t*32)+.15*cos(t*193)+.06*cos(t*392));
  });
  k.put(lid,display,k.mat(0xffffff,.27,.11,0x151619),0,.123,.0004);
  k.cyl(lid,black,.0014,.0003,[0,.2255,.00036],'z');
  return read => { lid.rotation.x = (90 - read('lidAngle')) * rad; };
}

// Fit the measured blade centreline, including the slight recurve above the habaki.
const bend = (y: number) => .108*y*y - .036*y;
function sheath(k: Kit, root: T.Group): Motion {
  const saya = group(root,'saya');
  const lacquer = k.mat(0x111114,.135,.32), brass = k.mat(0xb09a6d,.31,.81), silk = k.mat(0x1b2843,.71);
  function sweep(profile: Profile, m: Finish) {
    const g = lathe(profile,48), p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      p.setXYZ(i,bend(y)+p.getX(i),y,p.getZ(i)*.021/.044);
    }
    g.computeVertexNormals();
    // The two poles of the closed end have a degenerate seam triangle.
    const normals = g.getAttribute('normal');
    for (let i = 0; i < normals.count; i++) {
      if (normals.getX(i) === 0 && normals.getY(i) === 0 && normals.getZ(i) === 0) {
        normals.setXYZ(i,0,p.getY(i) > .78 ? 1 : -1,0);
      }
    }
    k.put(saya,g,m, 0, 0, 0, 'fine');
  }
  const wall: Profile = [];
  for (let i = 0; i <= 48; i++) wall.push([.022,.78*i/48]);
  wall.push([.021,.783],[.017,.785],[0,.785],[0,.778]);
  for (let i = 48; i >= 0; i--) wall.push([.0208,.778*i/48]);
  wall.push([.022,0]);
  sweep(wall,lacquer);
  // The actual guard reaches y=.329, so extend the lip past it even when fully seated.
  sweep([[.0207,0],[.0228,0],[.0228,.026],[.0207,.026],[.0207,0]],brass);
  sweep([[.0219,.772],[.0223,.772],[.0223,.778],[.0219,.778]],brass);
  k.box(saya,brass,[.012,.017,.009],[bend(.168),.168,.012],.003);
  for (let j = -7; j <= 7; j++) {
    if (Math.abs(j) < 2) continue;
    const y = .168+j*.004;
    k.put(saya,new T.TorusGeometry(.022,.0022,8,40).rotateX(PI/2).scale(1,1,.55),silk,bend(y),y,0, 'fine');
  }
  for (const s of sides) k.put(saya,tube([[-.004,.168,.016],[-.019,.168+s*.018,.016],
    [-.033,.168+s*.051,.012],[-.021,.168+s*.045,.013],[-.012,.168+s*.016,.016],
    [.004,.168,.015],[.012,.168+s*.026,.013]],.0021,48),silk, 0, 0, 0, 'fine');
  k.put(saya,new T.SphereGeometry(.007,20,12).scale(1,1.4,.68),silk,-.004,.168,.017, 'fine');
  return read => {
    saya.visible = read('showScabbard') >= .5;
    for (const part of saya.children) part.visible = saya.visible;
    const t = read('drawProgress');
    // Clear the tip before swinging the rigid sheath out to its display position.
    const lift = t <= .5 ? .76*t : .38 + .39*T.MathUtils.clamp((t-.5)/.24,0,1);
    const swing = T.MathUtils.smoothstep(t,.74,.84), settle = T.MathUtils.smoothstep(t,.84,1);
    saya.position.set(T.MathUtils.lerp(bend(lift),-.095,swing),T.MathUtils.lerp(.312+lift,.02,settle),0);
    saya.rotation.z = -Math.atan(.216*lift)*(1-swing);
  };
}


function school(k: Kit, root: T.Group): Motion {
  const wood = k.oak(), steel = k.mat(0x858b8e,.39,.61), rubber = k.mat(0x282d33,.76);
  const blue = k.mat(0x263f5c,.44,.12);
  k.box(root,wood,[.65,.032,.45],[0,.714,0],.007);
  k.box(root,steel,[.538,.013,.379],[0,.573,-.018],.003);
  k.box(root,steel,[.538,.119,.012],[0,.638,-.201],.003);
  for (const s of sides) {
    k.box(root,steel,[.012,.119,.375],[s*.263,.638,-.018],.003);
    for (const z of [-.17,.17]) {
      k.cyl(root,steel,.016,.681,[s*.286,.3575,z]);
      k.cyl(root,rubber,.018,.024,[s*.286,.012,z]);
    }
    k.cyl(root,steel,.012,.34,[s*.286,.275,0],'z');
    k.box(root,steel,[.033,.04,.39],[s*.286,.678,0],.004);
  }
  k.put(root,tube([[.293,.662,.08],[.315,.661,.08],[.317,.611,.08],[.339,.61,.08],[.343,.63,.08]],.004),steel, 0, 0, 0, 'fine');
  const chair = group(root,'chair');
  for (const s of sides) {
    for (const z of [-.144,.144]) {
      k.cyl(chair,steel,.013,.387,[s*.167,.2095,z]);
      k.cyl(chair,rubber,.015,.022,[s*.167,.011,z]);
    }
    k.cyl(chair,steel,.012,.32,[s*.167,.399,0],'z');
    k.put(chair,tube([[s*.167,.35,.144],[s*.167,.39,.17],[s*.167,.438,.19],
      [s*.167,.60,.216],[s*.167,.774,.23]],.012),steel, 0, 0, 0, 'fine');
  }
  for (const z of [-.144,.144]) k.cyl(chair,steel,.01,.334,[0,.365,z],'x');
  function curved(seat: boolean) {
    const g = seat ? new T.BoxGeometry(.393,.022,.366,32,1,10) : new T.BoxGeometry(.397,.159,.023,32,6,1);
    // Unequal subdivisions need face group ranges rather than six equal vertex spans.
    const p = g.getAttribute('position'), uv = g.getAttribute('uv');
    g.groups.forEach(({start,count}, face) => {
      const vertices = new Set<number>();
      for (let j = start; j < start+count; j++) vertices.add(g.index!.getX(j));
      for (const i of vertices) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        if (seat) p.setY(i,y+.28*x*x-.008*Math.pow(z/.183,6));
        else p.setZ(i,z-.72*x*x+.1*y);
        uv.setXY(i,(face%3+.02+.96*uv.getX(i))/3,(Math.floor(face/3)+.02+.96*uv.getY(i))/2);
      }
    });
    g.computeVertexNormals();
    k.put(chair,g,blue,0,seat ? .419 : .704,seat ? 0 : .225);
  }
  curved(true);
  curved(false);
  return read => { chair.position.z = .20 + read('chairSlide'); };
}

function lamp(k: Kit, root: T.Group): Motion {
  const coal = k.mat(0x303035,.41,.63), brass = k.mat(0xc19b61,.34,.78);
  const steel = k.mat(0xb7b5af,.3,.82), inner = k.mat(0xffebc7,.37,.17,0x503517);
  k.put(root,lathe([[0,0],[.075,0],[.078,.003],[.078,.021],[.076,.024],[.067,.026],[0,.026]]),coal, 0, 0, 0, 'fine');
  k.cyl(root,brass,.011,.034,[0,.043,0]);
  const lower = group(root,'lower',0,.061);
  const upper = group(lower,'elbow',0,.247);
  const head = group(upper,'head',0,.232);
  for (const node of [lower,upper,head]) {
    k.cyl(node,brass,.018,.032,[0,0,0],'z');
    for (const s of sides) {
      k.cyl(node,steel,.006,.004,[0,0,s*.017],'z');
      k.cyl(node,coal,.0026,.001,[0,0,s*.019],'z',6);
    }
  }
  for (const s of sides) {
    k.box(lower,coal,[.009,.247,.013],[s*.011,.1235,0],.001);
    k.box(upper,coal,[.009,.232,.013],[s*.011,.116,0],.001);
    k.box(lower,brass,[.032,.027,.002],[0,.009,s*.013],.001);
    k.box(upper,brass,[.031,.026,.002],[0,.009,s*.013],.001);
    const coil: XYZ[] = [];
    for (let i = 0; i <= 192; i++) {
      const t = i/192, a = t*48*PI;
      coil.push([-.01+.02*t+.0032*cos(a),.017+.095*t,s*.012+.0032*sin(a)]);
    }
    k.put(lower,tube(coil,.00078,192,6),steel, 0, 0, 0, 'fine');
    k.cyl(lower,steel,.0026,.014,[.01,.112,s*.011],'z');
  }
  k.box(head,brass,[.052,.011,.013],[.021,0,0],.002);
  const shade = group(head,'shade',.052,0);
  k.cyl(shade,coal,.023,.018,[0,.019,0]);
  k.cyl(shade,coal,.023,.012,[0,-.016,0]);
  k.cyl(shade,k.mat(0x141414,.7),.017,.023,[0,0,0]);
  // Interrupted collar leaves real openings between the ribs.
  const ribs = Array.from({length: 14}, (_,i) =>
    block(.0069,.021,.0025).translate(0,0,.0217).rotateY(i*PI/7));
  k.put(shade,batch(ribs),coal);
  k.put(shade,lathe([[.072,-.099],[.073,-.097],[.068,-.076],[.061,-.058],
    [.051,-.042],[.038,-.03],[.023,-.021],[0,-.021]]),coal, 0, 0, 0, 'fine');
  k.put(shade,lathe([[0,-.024],[.022,-.024],[.036,-.032],[.049,-.044],
    [.059,-.060],[.066,-.077],[.070,-.097],[.072,-.099]]),inner, 0, 0, 0, 'fine');
  k.cyl(shade,brass,.014,.023,[0,-.034,0]);
  k.put(shade,new T.SphereGeometry(.027,32,20),k.mat(0xfff3dc,.22,0,0xffd699),0,-.067,0, 'fine');
  k.put(head,tube([[0,0,-.01],[.003,.043,0],[.030,.052,0],[.052,.028,0]],.0022),coal, 0, 0, 0, 'fine');
  return read => {
    lower.rotation.z = read('lowerArmAngle')*rad;
    upper.rotation.z = -read('upperArmAngle')*rad - lower.rotation.z;
    head.rotation.z = (15-read('headTilt'))*rad - upper.rotation.z - lower.rotation.z;
  };
}

function cabinet(k: Kit, root: T.Group): Motion {
  const oak = k.oak(), rail = k.mat(0x9da0a3,.31,.74), dark = k.mat(0x302e2c,.42,.55);
  k.box(root,oak,[.462,.05,.38],[0,.025,-.01],.003);
  for (const y of [.060,.710]) k.box(root,oak,[.52,.020,.44],[0,y,0],.002);
  k.box(root,oak,[.48,.63,.012],[0,.385,-.214]);
  for (const s of sides) k.box(root,oak,[.02,.63,.44],[s*.25,.385,0],.0015);
  for (const y of [.28,.49]) k.box(root,oak,[.48,.014,.043],[0,y,.168]);
  const drawers = ['drawerTop','drawerMid','drawerBottom'].map((key,i) => {
    const y = .595-.21*i, drawer = group(root,key,0,y);
    k.box(drawer,oak,[.474,.204,.022],[0,0,.209],.002);
    k.box(drawer,oak,[.452,.012,.386],[0,-.082,.005],.001);
    k.box(drawer,oak,[.424,.148,.014],[0,-.002,-.181],.001);
    for (const s of sides) {
      k.box(drawer,oak,[.014,.148,.386],[s*.219,-.002,.005],.001);
      k.box(root,rail,[.007,.029,.379],[s*.2365,y-.047,.003]);
      k.box(drawer,rail,[.007,.022,.374],[s*.2295,-.047,.005]);
      k.box(drawer,dark,[.001,.004,.342],[s*.233,-.047,.005]);
      for (const z of [-.161,.004,.169]) k.cyl(drawer,dark,.003,.001,[s*.233,-.047,z],'x',12);
      k.box(drawer,dark,[.012,.012,.028],[s*.073,0,.234],.001);
    }
    k.box(drawer,dark,[.159,.013,.012],[0,0,.248],.002);
    return { key, drawer };
  });
  return read => { for (const {key,drawer} of drawers) drawer.position.z = .28*read(key); };
}

export function createFurnitureController(o: Obj3D, parent: T.Group, hasModel: boolean): ParametricPropController | undefined {
  if (o.kind !== 'prop' || !o.prop) return;
  if (o.modelled !== true && o.prop !== 'desk_lamp' && o.prop !== 'drawer_cabinet') return;
  if (hasModel !== (o.prop === 'katana')) return;
  const builders = { coffee_cup: coffee, smartphone: phone, laptop, katana: sheath,
    school_desk: school, desk_lamp: lamp, drawer_cabinet: cabinet };
  if (!Object.prototype.hasOwnProperty.call(builders,o.prop)) return;
  const k = new Kit(), root = group(parent,o.prop);
  const move = builders[o.prop as keyof typeof builders](k,root);
  k.pack(o.prop === 'katana');
  function update(obj: Obj3D) {
    move(key => getPropParam(obj,key));
    return false; // Rigid transforms and visibility preserve local edge geometry.
  }
  update(o);
  return { update, dispose() { k.dispose(); root.removeFromParent(); } };
}

