/**
 * Shapes for the models made here: distance functions (negative inside, metres), a mesher that lays an even
 * net over them, and small helpers for surfaces drawn directly (tubes, sheets).
 */
export type P3 = [number, number, number];
export type Field = (x: number, y: number, z: number) => number;

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const step = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
/** 1 within `half` of zero, soft over `soft` */
export const line = (d: number, half: number, soft: number) => 1 - step(half, half + soft, Math.abs(d));

/** Union with a rounded join of about `k` metres */
export const join = (a: number, b: number, k: number) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
/** What two shapes share, with a rounded edge */
export const both = (a: number, b: number, k: number) => -join(-a, -b, k);

export function ellipsoid(c: P3, r: P3, tilt = 0): Field {
  const co = Math.cos(tilt), si = Math.sin(tilt);
  return (x, y, z) => {
    const px = x - c[0], qy = y - c[1], qz = z - c[2];
    const py = qy * co + qz * si, pz = -qy * si + qz * co;
    const k0 = Math.hypot(px / r[0], py / r[1], pz / r[2]);
    const k1 = Math.hypot(px / (r[0] * r[0]), py / (r[1] * r[1]), pz / (r[2] * r[2]));
    return k1 < 1e-9 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
  };
}

/** A limb: a ball at each end and the straight skin between them */
export function limb(a: P3, b: P3, r1: number, r2: number): Field {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const l2 = bx * bx + by * by + bz * bz, rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const t = px * bx + py * by + pz * bz, u = t - l2;
    const qx = px * l2 - bx * t, qy = py * l2 - by * t, qz = pz * l2 - bz * t;
    const x2 = qx * qx + qy * qy + qz * qz, y2 = t * t * l2, z2 = u * u * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(u) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(t) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + t * rr) * il2 - r1;
  };
}

export function roundBox(c: P3, half: P3, r: number): Field {
  return (x, y, z) => {
    const qx = Math.abs(x - c[0]) - half[0] + r, qy = Math.abs(y - c[1]) - half[1] + r, qz = Math.abs(z - c[2]) - half[2] + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
}

/** A smooth closed outline through the points */
export function outline(points: Array<[number, number]>, per = 8): Array<[number, number]> {
  const out: Array<[number, number]> = [], n = points.length;
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    for (let s = 0; s < per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3)) as [number, number]);
    }
  }
  return out;
}

/** Distance to a flat outline, negative inside */
export function flat(poly: Array<[number, number]>) {
  const n = poly.length;
  return (x: number, y: number) => {
    let d = Infinity, inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = poly[i][0], ay = poly[i][1], ex = poly[j][0] - ax, ey = poly[j][1] - ay, wx = x - ax, wy = y - ay;
      const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey)), dx = wx - ex * t, dy = wy - ey * t;
      d = Math.min(d, dx * dx + dy * dy);
      if ((ay > y) !== (poly[j][1] > y) && x < (ex * (y - ay)) / ey + ax) inside = !inside;
    }
    return (inside ? -1 : 1) * Math.sqrt(d);
  };
}

const hash = (x: number, y: number, z: number) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
export function noise(x: number, y: number, z: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const s = (t: number) => t * t * (3 - 2 * t), fx = s(x - ix), fy = s(y - iy), fz = s(z - iz);
  const at = (a: number, b: number, c: number) => hash(ix + a, iy + b, iz + c);
  return mix(mix(mix(at(0, 0, 0), at(1, 0, 0), fx), mix(at(0, 1, 0), at(1, 1, 0), fx), fy), mix(mix(at(0, 0, 1), at(1, 0, 1), fx), mix(at(0, 1, 1), at(1, 1, 1), fx), fy), fz);
}

/** Part of a model: triangles, and optionally its own flat layout in metres (`uv`, and which island each triangle is on) */
export interface Piece {
  pos: number[]; nor: number[]; tri: number[];
  uv?: number[]; island?: number[];
  /** How finely its picture is drawn compared with the rest */
  detail?: number;
  /** Colour of a point on it, 0–255; a fourth number marks a drawn detail (a face) to keep in the clay look */
  colour: (p: P3, n: P3) => number[];
  /** Linear channels in [0, 1]. */
  surface?: (p: P3, n: P3) => [roughness: number, metalness: number, emissive: number];
  /** Joints that move a point: [joint, weight] */
  weights?: (p: P3) => Array<[number, number]>;
}

export function slope(f: Field, x: number, y: number, z: number, e = 4e-4): P3 {
  const gx = f(x + e, y, z) - f(x - e, y, z), gy = f(x, y + e, z) - f(x, y - e, z), gz = f(x, y, z + e) - f(x, y, z - e);
  const l = Math.hypot(gx, gy, gz) || 1;
  return [gx / l, gy / l, gz / l];
}

/** Lays an even net over the surface of `f` and pulls it onto the surface */
export function net(f: Field, min: P3, max: P3, cell: number): { pos: number[]; tri: number[] } {
  const n = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / cell) + 1);
  const [nx, ny, nz] = n, at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const v = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[at(i, j, k)] = f(min[0] + i * cell, min[1] + j * cell, min[2] + k * cell);
  const vert = new Int32Array(v.length).fill(-1), pos: number[] = [], tri: number[] = [];
  const edges: number[][] = [];
  for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) if (!(a & bit)) edges.push([a, a | bit]);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let sx = 0, sy = 0, sz = 0, c = 0;
    for (const [a, b] of edges) {
      const va = v[at(i + (a & 1), j + ((a >> 1) & 1), k + (a >> 2))], vb = v[at(i + (b & 1), j + ((b >> 1) & 1), k + (b >> 2))];
      if (va < 0 === vb < 0) continue;
      const t = va / (va - vb);
      sx += mix(a & 1, b & 1, t); sy += mix((a >> 1) & 1, (b >> 1) & 1, t); sz += mix(a >> 2, b >> 2, t); c++;
    }
    if (!c) continue;
    let x = min[0] + (i + sx / c) * cell, y = min[1] + (j + sy / c) * cell, z = min[2] + (k + sz / c) * cell;
    const from = [x, y, z];
    for (let s = 0; s < 6; s++) {
      const d = f(x, y, z), g = slope(f, x, y, z);
      x -= g[0] * d * 0.8; y -= g[1] * d * 0.8; z -= g[2] * d * 0.8;
    }
    if (Math.hypot(x - from[0], y - from[1], z - from[2]) > cell * 1.2) [x, y, z] = from;
    vert[at(i, j, k)] = pos.length / 3;
    pos.push(x, y, z);
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = v[at(i, j, k)] < 0;
    const quad = (o: number, a: number, b: number, c: number, d: number) => {
      const out = v[o] < 0;
      if (s === out) return;
      const q = [vert[a], vert[b], vert[c], vert[d]];
      if (!s) q.reverse();
      tri.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    };
    quad(at(i + 1, j, k), at(i, j - 1, k - 1), at(i, j, k - 1), at(i, j, k), at(i, j - 1, k));
    quad(at(i, j + 1, k), at(i - 1, j, k - 1), at(i - 1, j, k), at(i, j, k), at(i, j, k - 1));
    quad(at(i, j, k + 1), at(i - 1, j - 1, k), at(i, j - 1, k), at(i, j, k), at(i - 1, j, k));
  }
  return { pos, tri };
}

type Side = (i: number, j: number) => { p: P3; uv: [number, number] };
/** A grid of points as a sheet; `turn` flips which side is out */
export function sheet(nu: number, nv: number, at: Side, turn = false): Pick<Piece, 'pos' | 'nor' | 'tri' | 'uv' | 'island'> {
  const pos: number[] = [], uv: number[] = [], tri: number[] = [], w = nu + 1;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const s = at(i, j); pos.push(...s.p); uv.push(...s.uv); }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * w + i, q = [a, a + 1, a + 1 + w, a + w];
    if (turn) q.reverse();
    tri.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  return { pos, nor: facing(pos, tri), tri, uv, island: new Array(tri.length / 3).fill(0) };
}

/** Smooth normals; points in the same place share one */
export function facing(pos: number[], tri: number[]): number[] {
  const sum = new Map<string, P3>(), key = (i: number) => [0, 1, 2].map((k) => Math.round(pos[i * 3 + k] * 2e4)).join();
  for (let t = 0; t < tri.length; t += 3) {
    const [a, b, c] = [tri[t] * 3, tri[t + 1] * 3, tri[t + 2] * 3];
    const u = [0, 1, 2].map((k) => pos[b + k] - pos[a + k]), w = [0, 1, 2].map((k) => pos[c + k] - pos[a + k]);
    const g = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    for (const i of [a / 3, b / 3, c / 3]) { const s = sum.get(key(i)) ?? [0, 0, 0]; for (let k = 0; k < 3; k++) s[k] += g[k]; sum.set(key(i), s); }
  }
  const out: number[] = [];
  for (let i = 0; i < pos.length / 3; i++) { const s = sum.get(key(i)) ?? [0, 1, 0], l = Math.hypot(...s) || 1; out.push(s[0] / l, s[1] / l, s[2] / l); }
  return out;
}

/** A round bar along a path. `r` is its radius (or one per point); the ends are closed */
export function bar(path: P3[], r: number | number[], sides = 8): Pick<Piece, 'pos' | 'nor' | 'tri' | 'uv' | 'island'> {
  const n = path.length, R = (i: number) => (typeof r === 'number' ? r : r[i]);
  const dir = path.map((_, i) => { const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)], d = [0, 1, 2].map((k) => b[k] - a[k]), l = Math.hypot(...d) || 1; return d.map((x) => x / l) as P3; });
  let up: P3 = Math.abs(dir[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a: P3): P3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const rings: P3[][] = [];
  let run = 0;
  const runs: number[] = [];
  path.forEach((p, i) => {
    if (i) run += Math.hypot(...[0, 1, 2].map((k) => p[k] - path[i - 1][k]));
    runs.push(run);
    const side = unit(cross(up, dir[i])); up = unit(cross(dir[i], side));
    rings.push(Array.from({ length: sides + 1 }, (_, s) => { const a = (s / sides) * Math.PI * 2, c = Math.cos(a) * R(i), d = Math.sin(a) * R(i); return [0, 1, 2].map((k) => p[k] + side[k] * c + up[k] * d) as P3; }));
  });
  const wide = 2 * Math.PI * Math.max(...path.map((_, i) => R(i)));
  // Ends: a ring drawn together to one point
  const all = [rings[0].map(() => path[0]), ...rings, rings[n - 1].map(() => path[n - 1])], along = [-R(0), ...runs, run + R(n - 1)];
  return sheet(sides, all.length - 1, (i, j) => ({ p: all[j][i], uv: [(i / sides) * wide, along[j]] }));
}
