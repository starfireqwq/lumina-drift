/** A house cat that can be posed: ginger tabby with a white bib and socks. Faces +z, its left is +x */
import { bar, both, clamp, ellipsoid, join, limb, line, mix, net, noise, step, type Field, type P3, type Piece } from './shape';
import { finish, thin } from './bake';

// Same joints as the block cat, a little more natural in place: the head is carried forward, the tail sweeps up
const CARRY: P3 = [0, -0.02, 0.045];
const SPINE: P3 = [0, 0.245, -0.05], NECK: P3 = [0, 0.278, 0.165], HEAD: P3 = [0, 0.35, 0.225];
const LEG = { FL: [0.052, 0.215, 0.125], FR: [-0.052, 0.215, 0.125], BL: [0.054, 0.215, -0.13], BR: [-0.054, 0.215, -0.13] } as Record<string, P3>;
const T1: P3 = [0, 0.262, -0.188];
/** The tail as a curve: how steeply it rises after `d` metres */
const rise = (d: number) => mix(-0.35, 1.35, step(0, 0.34, d));
const TAIL: P3[] = [T1];
for (let i = 1; i <= 66; i++) { const [, y, z] = TAIL[i - 1], a = rise(i * 0.005); TAIL.push([0, y + Math.sin(a) * 0.005, z - Math.cos(a) * 0.005]); }
const tail = (d: number): P3 => (d <= 0 ? [0, T1[1] + d * Math.sin(rise(0)), T1[2] - d * Math.cos(rise(0))] : TAIL[Math.min(66, Math.round(d / 0.005))]);
const thick = (d: number) => mix(0.0165, 0.0098, step(0, 0.33, d)) + 0.006 * step(0.04, -0.03, d);

const union = (k: number, ...fs: Field[]): Field => (x, y, z) => { let d = fs[0](x, y, z); for (let i = 1; i < fs.length; i++) d = join(d, fs[i](x, y, z), k); return d; };
const mirror = (f: Field): Field => (x, y, z) => f(Math.abs(x), y, z);
const only = (s: number, f: Field): Field => (x, y, z) => f(x * s, y, z);

const rump = union(0.03, ellipsoid([0, 0.243, -0.125], [0.054, 0.062, 0.078]), ellipsoid([0, 0.262, -0.165], [0.034, 0.034, 0.035]));
const trunk = union(0.045, ellipsoid([0, 0.236, 0.085], [0.056, 0.072, 0.1]), ellipsoid([0, 0.238, -0.025], [0.05, 0.057, 0.1]), ellipsoid([0, 0.246, 0.15], [0.044, 0.052, 0.045]),
  mirror(ellipsoid([0.035, 0.252, 0.115], [0.024, 0.05, 0.036])));
const neck = limb([0, 0.262, 0.14], [0, 0.348, 0.222], 0.053, 0.042);
const EYE: P3 = [0.0215, 0.395, 0.238];
const ear: Field = mirror((x, y, z) => {
  // A leaning shell: broad below, a soft point above, hollow in front
  const t = clamp((y - 0.41) / 0.05), cx = 0.031 + t * 0.0105, w = mix(0.023, 0.0032, Math.pow(t, 1.2)), cz = 0.196 - t * 0.004;
  const px = x - cx, pz = z - cz - Math.abs(px) * 0.15;
  const outer = both(Math.hypot(px, pz * 1.7) - w, Math.max(y - 0.461, 0.4 - y), 0.004) * 0.75;
  const hollow = Math.hypot(px, (pz - 0.0105) * 1.35) - w * 0.78;
  return both(outer, -hollow, 0.004);
});
const skull = union(0.018, ellipsoid([0, 0.388, 0.198], [0.049, 0.0425, 0.048]), mirror(ellipsoid([0.024, 0.375, 0.213], [0.027, 0.025, 0.027])),
  limb([0, 0.398, 0.232], [0, 0.379, 0.254], 0.014, 0.0088));
const muzzle = union(0.007, mirror(ellipsoid([0.0098, 0.3685, 0.251], [0.0132, 0.0112, 0.0135])), ellipsoid([0, 0.3585, 0.245], [0.012, 0.009, 0.0125]));
const face: Field = (x, y, z) => {
  let d = join(skull(x, y, z), muzzle(x, y, z), 0.008);
  // Eye sockets, with the eyeballs back in them
  const ax = Math.abs(x);
  d = both(d, -(Math.hypot((ax - EYE[0]) / 1.15, y - EYE[1], (z - EYE[2] - 0.008) * 1.1) - 0.0098), 0.006);
  d = Math.min(d, Math.hypot(ax - EYE[0] + 0.0015, y - EYE[1], z - EYE[2] + 0.0075) - 0.0128);
  // The groove under the nose and the line of the mouth
  return d;
};
const head: Field = (x, y, z) => join(face(x, y - CARRY[1], z - CARRY[2]), ear(x, y - CARRY[1], z - CARRY[2]), 0.009);

const toes = (x: number, z: number): Field => {
  const pad = ellipsoid([x, 0.0165, z], [0.0185, 0.0155, 0.022]);
  const four = [-1.5, -0.5, 0.5, 1.5].map((i) => ellipsoid([x + i * 0.0085, 0.0115, z + 0.0165 - Math.abs(i) * 0.0028], [0.0061, 0.0098, 0.0105]));
  return (a, b, c) => { let d = pad(a, b, c); for (const f of four) d = join(d, f(a, b, c), 0.0035); return Math.max(d, 0.0012 - b); };
};
const fore = union(0.02, limb([0.046, 0.222, 0.122], [0.0465, 0.137, 0.108], 0.029, 0.0195), limb([0.0465, 0.137, 0.108], [0.046, 0.045, 0.124], 0.0185, 0.0135), toes(0.046, 0.13));
const KNEE: P3 = [0.05, 0.138, -0.094], HOCK: P3 = [0.049, 0.076, -0.158];
const thigh = union(0.018, ellipsoid([0.043, 0.196, -0.128], [0.027, 0.062, 0.052], 0.35), limb([0.046, 0.185, -0.118], KNEE, 0.034, 0.025));
const shin = limb(KNEE, HOCK, 0.0235, 0.0125), foot = union(0.018, limb(HOCK, [0.049, 0.02, -0.142], 0.0122, 0.0122), toes(0.049, -0.127));
const hind = union(0.018, thigh, shin, foot);
const legs = { FL: only(1, fore), FR: only(-1, fore), BL: only(1, hind), BR: only(-1, hind) };
const seg = (a: number, b: number): Field => {
  const bits = Array.from({ length: Math.round((b - a) / 0.02) }, (_, i) => limb(tail(a + i * 0.02), tail(a + (i + 1) * 0.02), thick(a + i * 0.02), thick(a + (i + 1) * 0.02)));
  return (x, y, z) => { let d = Infinity; for (const f of bits) d = Math.min(d, f(x, y, z)); return d; };
};
const tails = [seg(-0.02, 0.12), seg(0.1, 0.22), seg(0.22, 0.32)];
/** How far along the tail a point is */
const along = (p: P3) => { let best = 0, d = Infinity; TAIL.forEach((q, i) => { const e = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); if (e < d) { d = e; best = i * 0.005; } }); return best; };

const body: Field = (x, y, z) => {
  let d = join(rump(x, y, z), trunk(x, y, z), 0.05);
  d = join(d, neck(x, y, z), 0.035);
  d = join(d, head(x, y, z), 0.02);
  d = join(d, fore(Math.abs(x), y, z), 0.02);
  d = join(d, hind(Math.abs(x), y, z), 0.022);
  return join(d, Math.min(tails[0](x, y, z), tails[1](x, y, z), tails[2](x, y, z)), 0.012);
};

const NAMES = ['catRoot', 'catSpine', 'catNeck', 'catHead', 'catLegFL', 'catLegFR', 'catLegBL', 'catLegBR', 'catTail1', 'catTail2', 'catTail3',
  'catShinFL', 'catShinFR', 'catShinBL', 'catShinBR', 'catPawFL', 'catPawFR', 'catPawBL', 'catPawBR'];
const HOLD: Array<{ f: Field; soft: number }> = [
  { f: rump, soft: 0.03 }, { f: trunk, soft: 0.03 }, { f: neck, soft: 0.022 }, { f: head, soft: 0.016 },
  { f: legs.FL, soft: 0.017 }, { f: legs.FR, soft: 0.017 }, { f: legs.BL, soft: 0.017 }, { f: legs.BR, soft: 0.017 },
  { f: tails[0], soft: 0.05 }, { f: tails[1], soft: 0.05 }, { f: tails[2], soft: 0.05 },
];
/** Each part holds the skin near it, letting go smoothly */
const weights = (p: P3): Array<[number, number]> => {
  const w = HOLD.map(({ f, soft }, i) => [i, Math.exp(-Math.pow(Math.max(0, f(...p)) / soft, 1.4) * 2.2)] as [number, number]);
  // The body only holds the tops of the legs, and each leg only its own side
  const low = step(0.215, 0.15, p[1]);
  w[0][1] *= 1 - low; w[1][1] *= 1 - low * step(0.03, 0.05, Math.abs(p[0]));
  for (const [i, s] of [[4, 1], [5, -1], [6, 1], [7, -1]] as const) w[i][1] *= step(-0.004, 0.014, p[0] * s) * step(0.262, 0.2, p[1]) * (i < 6 ? step(0.0, 0.05, p[2]) : step(-0.02, -0.07, p[2]));
  w[0][1] *= step(0.03, -0.09, p[2]); w[1][1] *= step(-0.12, -0.02, p[2]);
  const back = step(-0.165, -0.205, p[2]); w[0][1] *= 1 - back; for (const i of [8, 9, 10]) w[i][1] *= step(-0.15, -0.195, p[2]);
  // Along the tail and the neck the hand-over is by place, not by distance
  const run = p[2] < -0.17 ? along(p) : 0;
  w[8][1] *= 1 - step(0.075, 0.145, run); w[9][1] *= step(0.075, 0.145, run) * (1 - step(0.185, 0.255, run)); w[10][1] *= step(0.185, 0.255, run);
  const upNeck = (p[1] - NECK[1]) * 0.75 + (p[2] - NECK[2]) * 0.66;
  w[3][1] *= step(0.045, 0.085, upNeck); w[2][1] *= step(-0.03, 0.02, upNeck) * (1 - step(0.055, 0.09, upNeck)); w[1][1] *= 1 - step(0.0, 0.05, upNeck);
  // Down each leg: upper part, lower part, paw
  const ax = Math.abs(p[0]), q: P3 = [ax, p[1], p[2]];
  const low2 = p[2] > -0.02 ? step(0.153, 0.121, p[1]) : step(-0.011, 0.011, thigh(...q) - shin(...q)) * step(0.2, 0.16, p[1]);
  const paw = p[2] > -0.02 ? step(0.055, 0.036, p[1]) : step(-0.008, 0.008, shin(...q) - foot(...q)) * step(0.1, 0.085, p[1]);
  const held = [4, 5, 6, 7].map((i) => w[i][1]), down = Math.max(low2, paw);
  held.forEach((all, i) => { w[i + 4][1] = all * (1 - down); w.push([i + 11, all * down * (1 - paw)]); });
  held.forEach((all, i) => w.push([i + 15, all * down * paw]));
  return w.some(([, q]) => q > 0.004) ? w : [[p[2] > -0.05 ? 1 : 0, 1]];
};

const GINGER = [222, 150, 84], DARK = [181, 103, 48], CREAM = [250, 243, 232], PINK = [226, 150, 146];
const over = (a: number[], b: number[], t: number) => a.map((v, i) => mix(v, b[i], clamp(t)));
const colour = (p: P3, n: P3): number[] => {
  const onHead = p[1] > 0.3 && head(...p) < 0.0025;
  // The face is drawn where it was modelled, before the head was carried forward
  const x = p[0], y = p[1] - (onHead ? CARRY[1] : 0), z = p[2] - (onHead ? CARRY[2] : 0), ax = Math.abs(x), s = Math.sign(x) || 1;
  const fur = noise(x * 420, y * 260, z * 150) - 0.5, patch = noise(x * 30 + 7, y * 30, z * 30) - 0.5;
  let c = over(GINGER, DARK, 0.1 + patch * 0.25);
  const run = z < -0.185 && y > 0.2 ? along(p) : 0;
  let stripe = 0;
  if (onHead) {
    // The M on the forehead, stripes from the eyes over the cheeks, bars on top of the head
    const top = step(0.405, 0.418, y);
    stripe = Math.max(top * line(ax - 0.0075 - Math.max(0, 0.232 - z) * 0.05, 0.0022, 0.0022), top * line(ax - 0.021, 0.0021, 0.0022) * step(0.45, 0.42, y - (z < 0.19 ? 0.02 : 0)),
      line(y - 0.392 + (ax - 0.036) * 0.35, 0.0018, 0.002) * step(0.034, 0.04, ax), line(y - 0.378 + (ax - 0.036) * 0.45, 0.0018, 0.002) * step(0.037, 0.043, ax));
  } else if (run > 0.01) stripe = step(0.1, 0.55, Math.sin(run * 165 + 0.8)) + step(0.295, 0.305, run);
  else if (y > 0.13 || z < -0.05) {
    const wob = patch * 0.022, bars = Math.sin((z + wob + (0.25 - y) * 0.22) * 205);
    stripe = step(0.35, 0.8, bars) * step(0.185, 0.225, y) * step(0.2, 0.31, z < 0.14 ? 0.5 : 0) + line(ax, 0.006, 0.004) * step(0.27, 0.285, y);
    if (y < 0.2) stripe = step(0.4, 0.85, Math.sin((y + wob * 0.6) * 230)) * 0.9 * step(0.075, 0.1, y);
  } else stripe = step(0.4, 0.85, Math.sin(y * 230)) * 0.9 * step(0.075, 0.1, y);
  c = over(c, DARK, stripe * 0.82);
  // White: muzzle and blaze, bib, belly, socks, tip of the tail
  let white = 0;
  if (onHead) {
    const blaze = step(0.012, 0.006, ax - Math.max(0, 0.392 - y) * 1.25) * step(0.418, 0.4, y) * step(0.2, 0.22, z);
    white = Math.max(blaze, step(0.031, 0.022, Math.hypot(ax * 0.85, (y - 0.361) * 1.1)) * step(0.21, 0.225, z), step(0.03, 0.018, ax) * step(0.362, 0.352, y) * step(0.19, 0.215, z));
  } else {
    white = Math.max(step(0.04, 0.026, ax + Math.max(0, y - 0.27) * 0.12 + patch * 0.01) * step(0.1, 0.15, z) * step(-0.25, 0.2, n[2]) * step(0.1, 0.12, y), step(-0.45, -0.75, n[1] + patch * 0.3) * step(0.13, 0.15, y) * step(0.05, 0.03, ax));
    white = Math.max(white, step(z > 0 ? 0.062 : 0.056, z > 0 ? 0.05 : 0.044, y + patch * 0.012));
  }
  c = over(c, CREAM, white);
  c = c.map((v) => v * (1 + fur * 0.075));
  let drawn = 0;
  if (onHead) {
    if (y > 0.415) { // inside of the ears
      const t = clamp((y - 0.41) / 0.05), cx = 0.031 + t * 0.0105, w = mix(0.023, 0.0032, Math.pow(t, 1.2));
      const inn = step(0.1, 0.45, n[2]) * step(w * 0.86, w * 0.62, Math.abs(ax - cx)) * step(0.418, 0.426, y);
      c = over(c, over(PINK, CREAM, 0.25 + step(0.004, 0, Math.abs(ax - cx + w * 0.55)) * 0.5), inn);
    }
    if (z > 0.215) {
      // Eyes: almond, tilted up at the outside
      const ex = (ax - EYE[0]), ey = y - EYE[1], a = 0.2, u = ex * Math.cos(a) + ey * Math.sin(a), v = -ex * Math.sin(a) + ey * Math.cos(a);
      const lid = 0.0092 * (1 - Math.pow(clamp(Math.abs(u) / 0.0122), 2)) - 0.0002, open = Math.abs(v) - (v > 0 ? lid : lid * 0.86);
      const e = Math.abs(u) < 0.0135 ? open : 0.01;
      const rim = step(0.0024, 0.0008, e);
      c = over(c, [58, 36, 26], rim * (v > -0.004 ? 1 : 0.75));
      if (e < 0.0004) {
        const r = Math.hypot(u, v), iris = over([196, 205, 92], [98, 138, 62], step(0.003, 0.0095, r) * 0.8 + step(0.002, 0.008, v) * 0.45);
        let eye = over(iris, [22, 20, 24], step(0.0006, -0.0003, Math.hypot(u / 0.0036, v / 0.0077) * 0.0036 - 0.0036));
        eye = over(eye, [255, 255, 255], step(0.0021, 0.0014, Math.hypot(u + 0.0028 * s, v - 0.0034)));
        eye = over(eye, [225, 240, 215], 0.7 * step(0.0013, 0.0007, Math.hypot(u - 0.0032 * s, v + 0.0034)));
        c = over(c, eye, step(0.0004, -0.0005, e));
      }
      if (e < 0.004) drawn = 1;
      // Nose, the line under it, and the smile
      const nose = Math.max(ax * 0.78 - 0.0052 - (y - 0.3785) * 0.5, y - 0.3815, 0.3735 - y - (0.0045 - ax) * 0.45);
      if (z > 0.25) {
        c = over(c, [206, 116, 112], step(0.0006, -0.0004, nose));
        c = over(c, [120, 60, 58], 0.8 * step(0.0011, 0.0004, Math.hypot(ax - 0.0028, y - 0.3765)));
      }
      if (nose < 0.002 && z > 0.245) drawn = 1;
      if (z > 0.24) {
        const mouth = Math.max(line(x, 0.0005, 0.0006) * step(0.3625, 0.3635, y) * step(0.3745, 0.3735, y), line(y - (0.3632 - Math.sin(clamp(ax / 0.0125) * Math.PI) * 0.0026), 0.0005, 0.0006) * step(0.0132, 0.012, ax));
        c = over(c, [110, 62, 50], mouth * 0.9);
        for (const [a2, b2] of [[0.0095, 0.3715], [0.0135, 0.3695], [0.0115, 0.3672], [0.0155, 0.3728], [0.0165, 0.3665]]) c = over(c, [150, 104, 78], 0.7 * step(0.0009, 0.0004, Math.hypot(ax - a2, y - b2)));
        if (mouth > 0.5) drawn = 1;
      }
    }
  } else if (y < 0.03 && n[1] < -0.55) c = over(c, PINK, 0.55); // pads
  return drawn ? [...c, 1] : c;
};

export async function makeCat() {
  const m = net(body, [-0.09, -0.004, -0.5], [0.09, 0.48, 0.33], 0.0034);
  const skin = await thin(body, m, 11000, 0.003);
  const piece: Piece = { ...skin, colour, weights };
  // Whiskers belong to the head
  const hairs: Piece[] = [];
  for (const s of [-1, 1]) for (const [dy, tilt] of [[0.0015, 0.18], [-0.0005, 0], [-0.0028, -0.16]]) {
    const from: P3 = [s * 0.017, 0.369 + dy + CARRY[1], 0.2545 + CARRY[2]];
    const path = Array.from({ length: 6 }, (_, i) => { const t = i / 5; return [from[0] + s * 0.052 * t, from[1] + 0.052 * tilt * t - 0.011 * t * t, from[2] - 0.006 * t - 0.01 * t * t] as P3; });
    hairs.push({ ...bar(path, path.map((_, i) => 0.00042 * (1 - i * 0.15)), 4), detail: 0.7, colour: () => [250, 248, 244], weights: () => [[3, 1]] });
  }
  const at = (p: P3, parent: number, quat = [0, 0, 0, 1]) => ({ parent, pos: p, quat });
  const lean = (d: number) => [Math.sin(rise(d) / 2), 0, 0, Math.cos(rise(d) / 2)].map((v) => +v.toFixed(6));
  const parts = [at([0, 0.24, -0.11], -1), at(SPINE, 0), at(NECK, 1), at(HEAD, 2), at(LEG.FL, 1), at(LEG.FR, 1), at(LEG.BL, 0), at(LEG.BR, 0), at(tail(0), 0, lean(0.04)), at(tail(0.11), 8, lean(0.15)), at(tail(0.22), 9, lean(0.26)),
    ...[[0.0465, 0.137, 0.108], [-0.0465, 0.137, 0.108], KNEE, [-KNEE[0], KNEE[1], KNEE[2]]].map((p, i) => at(p as P3, i + 4)),
    ...[[0.046, 0.045, 0.124], [-0.046, 0.045, 0.124], HOCK, [-HOCK[0], HOCK[1], HOCK[2]]].map((p, i) => at(p as P3, i + 11))]
    .map((p, i) => ({ name: NAMES[i], ...p, pos: p.pos.map((v) => +v.toFixed(5)) }));
  return finish([piece, ...hairs], { size: 1024, field: body, shade: 0.22, reach: 0.03, parts, fade: 0.88 });
}
