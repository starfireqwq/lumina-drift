/** A school bag with two long handles, a front pocket and a zip along the top. Front is +z */
import { clamp, join, line, mix, net, noise, roundBox, step, type Field, type P3, type Piece } from './shape';
import { finish, thin } from './bake';

const W = 0.19, H = 0.275, D = 0.062, FOOT = 0.006;
/** The filled bag: flat below, drawn together towards the zip, its sides a little slack */
const sack: Field = (x, y, z) => {
  const t = clamp((y - FOOT) / H), full = 1 - 0.72 * Math.pow(t, 2.6), sag = 0.006 * Math.sin(clamp((x / W + 1) / 2) * Math.PI) * step(0.6, 1, t);
  const w = W - 0.012 * Math.pow(t, 2) + 0.004 * Math.sin(t * Math.PI), crease = 0.0016 * Math.sin(x * 60 + y * 34) * step(0.5, 0.95, t) + 0.0014 * Math.sin(y * 90 + x * 25) * step(0.7, 1, Math.abs(x) / W);
  const mid = FOOT + H / 2;
  return (roundBox([0, 0, 0], [w, H / 2, D * full + 0.003], 0.022)(x, y - mid + sag, z) + crease) * 0.85;
};
/** Front at a height: how far out the cloth is */
const front = (y: number) => D * (1 - 0.72 * Math.pow(clamp((y - FOOT) / H), 2.6)) + 0.003;
const PY = 0.098, PW = 0.142, PH = 0.072;
const pocket: Field = (x, y, z) => roundBox([0, PY, 0], [PW, PH, 0.013], 0.011)(x, y, z - front(y) + 0.001 + 0.003 * ((x / PW) ** 2));
const zip: Field = (x, y, z) => roundBox([0, FOOT + H - 0.004, 0], [W - 0.03, 0.006, 0.011], 0.004)(x, y + 0.006 * Math.sin(clamp((x / W + 1) / 2) * Math.PI), z);
const feet: Field = (x, y, z) => roundBox([W - 0.03, 0.005, D - 0.022], [0.009, 0.005, 0.009], 0.004)(Math.abs(x), y, Math.abs(z));
const body: Field = (x, y, z) => join(join(join(sack(x, y, z), pocket(x, y, z), 0.005), zip(x, y, z), 0.006), feet(x, y, z), 0.003);

const HX = 0.088, TOP = 0.47;
/** Handles run up the bag, loop above it, and come down again */
const loop = (s: 1 | -1) => {
  const path: P3[] = [];
  for (let i = 0; i <= 10; i++) { const y = 0.105 + i * 0.0165; path.push([-HX, y, s * (front(y) + (s > 0 && y < PY + PH + 0.006 ? 0.0145 : 0.0025))]); }
  const y0 = path[10][1], z0 = path[10][2];
  for (let i = 1; i < 24; i++) { const a = (i / 24) * Math.PI; path.push([-HX * Math.cos(a) * (1 + 0.16 * Math.sin(a) * Math.abs(Math.cos(a))), y0 + (TOP - y0) * Math.pow(Math.sin(a), 0.72), z0 + s * 0.012 * Math.sin(a)]); }
  return [...path, ...path.slice(0, 11).reverse().map(([x, y, z]) => [-x, y, z] as P3)];
};
/** A flat strap with soft edges along the path, as its own strip of the flat map */
const strap = (path: P3[], s: 1 | -1): Piece => {
  const n = path.length, wide = 0.0125, thick = 0.0028, ring: Array<[number, number, number]> = [];
  for (const [a, b] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) for (const k of [0, 1, 2]) { const t = ((k / 2) * Math.PI) / 2, c = [Math.cos(t), Math.sin(t)]; const [p, q] = a * b > 0 ? [c[1], c[0]] : [c[0], c[1]]; ring.push([a * (wide - thick + thick * p), b * thick * q, 0]); }
  ring.push(ring[0]);
  const pos: number[] = [], uv: number[] = [], tri: number[] = [], nor: number[] = [], m = ring.length;
  let run = 0; const round: number[] = [0]; for (let i = 1; i < m; i++) round.push(round[i - 1] + Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]));
  const unit = (v: P3): P3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  path.forEach((p, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)], dir = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    if (i) run += Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1], p[2] - path[i - 1][2]);
    // Its flat side lies on the bag and turns to the hand at the top of the loop
    const t = i > 10 && i < n - 11 ? Math.sin(((i - 10) / (n - 21)) * Math.PI) : 0;
    const face = unit([0, mix(0, 1, step(0.75, 1, t)), s * mix(1, 0.35, step(0.75, 1, t))]);
    const side = unit(cross(dir, face)), out = unit(cross(side, dir));
    ring.forEach(([u, v], j) => {
      const end = i === 0 || i === n - 1 ? 0.2 : 1;
      pos.push(...[0, 1, 2].map((k) => p[k] + side[k] * u + out[k] * v * end)); uv.push(round[j], run);
      const nu = Math.sign(u) * Math.max(0, Math.abs(u) - (wide - thick)), nv = v; const l = Math.hypot(nu, nv) || 1;
      nor.push(...unit([0, 1, 2].map((k) => (side[k] * nu + out[k] * nv) / l) as P3));
    });
  });
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j; tri.push(a, a + 1, a + m + 1, a, a + m + 1, a + m); }
  for (const e of [0, (n - 1) * m]) for (let j = 1; j < m - 2; j++) tri.push(...(e ? [e, e + j, e + j + 1] : [e, e + j + 1, e + j]));
  // Which way round the ring runs decides which side is out
  const g = (i: number) => pos.slice(tri[i] * 3, tri[i] * 3 + 3), [A, B, C] = [g(0), g(1), g(2)];
  const f = cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]), q = tri[0] * 3;
  if (f[0] * nor[q] + f[1] * nor[q + 1] + f[2] * nor[q + 2] < 0) for (let i = 0; i < tri.length; i += 3) [tri[i + 1], tri[i + 2]] = [tri[i + 2], tri[i + 1]];
  return { pos, nor, tri, uv, island: new Array(tri.length / 3).fill(0), detail: 1.1, colour: strapPaint };
};

const NAVY = [44, 56, 92], LEATHER = [104, 62, 38], BRASS = [206, 176, 104], THREAD = [150, 160, 190];
const over = (a: number[], b: number[], t: number) => a.map((v, i) => mix(v, b[i], clamp(t)));
const cloth = (x: number, y: number, z: number) => { const w = (Math.sin((x + z) * 2600) * Math.sin(y * 2600)) * 0.05 + (noise(x * 60, y * 60, z * 60) - 0.5) * 0.1; return NAVY.map((v) => v * (1 + w)); };
const strapPaint = (p: P3): number[] => {
  const [x, y, z] = p;
  let c = y > TOP - 0.045 ? over(LEATHER, [70, 40, 24], noise(x * 90, y * 90, z * 90) * 0.5) : cloth(x * 1.4, y, z).map((v) => v * 0.86);
  if (y > TOP - 0.049 && y < TOP - 0.045) c = [70, 42, 26];
  if (y < TOP - 0.05) { c = over(c, THREAD, line(Math.abs(Math.abs(x) - HX) - 0.0095, 0.0005, 0.0005) * step(0.2, 0.4, Math.sin(y * 1500)) * (y < 0.27 ? 0.8 : 0)); const q = Math.max(Math.abs(Math.abs(x) - HX) - 0.0085, Math.abs(y - 0.245) - 0.008); c = over(c, THREAD, line(q, 0.0005, 0.0005) * (y < 0.26 ? 0.8 : 0)); }
  return c;
};
const paint = (p: P3, n: P3): number[] => {
  const [x, y, z] = p, ax = Math.abs(x);
  let c = cloth(x, y, z);
  const fr = n[2] > 0.3, stitch = (d: number, along: number) => { c = over(c, THREAD, line(d, 0.0005, 0.0006) * step(0.1, 0.4, Math.sin(along * 1500)) * 0.85); };
  // Piping round the front and back
  const w = W - 0.012 * clamp((y - FOOT) / H) ** 2;
  c = over(c, [28, 34, 58], line(roundBox([0, FOOT + H / 2, 0], [w - 0.006, H / 2 - 0.004, 1], 0.02)(x, y, 0), 0.0024, 0.001) * step(0.25, 0.45, Math.abs(n[2])));
  if (y < 0.03) { c = over(c, LEATHER, step(0.026, 0.0252, y)); stitch(y - 0.0225, x + z); }
  if (pocket(...p) < 0.0022 && z > 0) {
    const d = roundBox([0, PY, 0], [PW, PH, 1], 0.011)(x, y, 0);
    if (fr) { stitch(d + 0.006, ax > PW - 0.012 ? y : x);
      const zy = PY + PH - 0.019; // the pocket's zip
      c = over(c, [24, 28, 46], step(0.0052, 0.0046, Math.abs(y - zy)) * step(PW - 0.012, PW - 0.013, ax));
      c = over(c, BRASS, step(0.0016, 0.0011, Math.abs(y - zy)) * step(-0.1, 0.2, Math.sin(x * 1900)) * step(PW - 0.014, PW - 0.015, ax));
      c = over(c, BRASS, step(0.0005, 0, roundBox([-PW + 0.022, zy - 0.006, 0], [0.003, 0.0095, 1], 0.002)(x, y, 0)));
      // A plain leather patch to letter as you like
      const tag = roundBox([0, 0.086, 0], [0.03, 0.017, 1], 0.004)(x, y, 0);
      c = over(c, over(LEATHER, [126, 78, 48], noise(x * 200, y * 200, 3) * 0.6), step(0.0004, -0.0002, tag)); if (tag < 0) c = over(c, [214, 184, 146], line(tag + 0.0028, 0.0004, 0.0004) * step(0.1, 0.4, Math.sin((x + y) * 1500)));
    } else c = c.map((v) => v * 0.9);
  }
  if (zip(...p) < 0.003 && y > H - 0.02) {
    c = over(c, [24, 28, 46], step(0.0098, 0.0092, Math.abs(z)) * step(0.2, 0.5, n[1]));
    c = over(c, BRASS, step(0.0022, 0.0016, Math.abs(z)) * step(-0.1, 0.2, Math.sin(x * 1500)) * step(W - 0.034, W - 0.036, ax));
  }
  // Rings on the sides for a charm or a long strap
  if (Math.abs(n[0]) > 0.6) { const t = roundBox([0, 0.232, 0], [0.011, 0.014, 1], 0.003)(z, y, 0); c = over(c, LEATHER, step(0.0004, -0.0002, t)); }
  if (n[1] < -0.7 && y < 0.02) c = over([40, 38, 40], BRASS, step(0.004, 0.002, y) * 0.6);
  return c;
};

/** Small metal rings, and the pull of the zip */
const ringAt = (c: P3, r: number, thick: number, turn: 'yz' | 'xy'): Piece => {
  const A = 20, B = 7, pos: number[] = [], nor: number[] = [], uv: number[] = [], tri: number[] = [];
  for (let i = 0; i <= A; i++) for (let j = 0; j <= B; j++) {
    const a = (i / A) * Math.PI * 2, b = (j / B) * Math.PI * 2, k = r + Math.cos(b) * thick, u = Math.cos(a), v = Math.sin(a), h = Math.sin(b);
    const at = (d: number, e: number, f: number): P3 => (turn === 'yz' ? [f, e, d] : [d, e, f]);
    const q = at(u * k, v * k, h * thick); pos.push(c[0] + q[0], c[1] + q[1], c[2] + q[2]); nor.push(...at(u * Math.cos(b), v * Math.cos(b), h)); uv.push(a * r, b * thick);
  }
  for (let i = 0; i < A; i++) for (let j = 0; j < B; j++) { const s = i * (B + 1) + j, q = [s, s + B + 1, s + B + 2, s + 1]; if (turn === 'yz') q.reverse(); tri.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  return { pos, nor, tri, uv, island: new Array(tri.length / 3).fill(0), detail: 0.7, colour: () => BRASS };
};

export async function makeBag() {
  const main = await thin(body, net(body, [-0.215, -0.012, -0.095], [0.215, 0.31, 0.11], 0.0042), 7000, 0.003);
  const straps = [strap(loop(1), 1), strap(loop(-1), -1)];
  const rings = [ringAt([W + 0.001, 0.214, 0], 0.0095, 0.0016, 'yz'), ringAt([-W - 0.001, 0.214, 0], 0.0095, 0.0016, 'yz'), ringAt([-W + 0.034, H + 0.002, 0.014], 0.006, 0.0013, 'xy')];
  return finish([{ ...main, colour: paint }, ...straps, ...rings], { size: 1024, field: (x, y, z) => Math.min(body(x, y, z), y + 0.0005), shade: 0.3, reach: 0.03, fade: 0.85 });
}
