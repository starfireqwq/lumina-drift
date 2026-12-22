/** A small family hatchback of no particular make. Faces +z; 1.8 m wide, 4.2 m long, wheels where the block car had them */
import { both, clamp, ellipsoid, flat, join, line, mix, net, noise, outline, roundBox, step, type Field, type P3, type Piece } from './shape';
import { finish, thin } from './bake';

const AXLE = 1.33, TYRE = 0.33;
// Side view, front to the right (z, y)
const lower = flat(outline([[2.04, 0.3], [2.1, 0.44], [2.08, 0.6], [1.98, 0.735], [1.72, 0.83], [1.3, 0.905], [0.9, 0.955], [0.3, 0.965], [-0.6, 0.975], [-1.4, 0.985], [-1.88, 0.98], [-2.03, 0.9], [-2.07, 0.7], [-2.1, 0.5], [-2.05, 0.32], [-1.9, 0.22], [-1.2, 0.2], [0, 0.195], [1.2, 0.2], [1.85, 0.22]], 6));
const cabin = flat(outline([[1.06, 0.86], [0.98, 0.955], [0.6, 1.17], [0.22, 1.35], [-0.1, 1.425], [-0.6, 1.45], [-1.15, 1.425], [-1.6, 1.345], [-1.78, 1.24], [-1.93, 1.0], [-1.97, 0.86], [-1.2, 0.8], [0.3, 0.8]], 6));

/** Half width of the lower body at a height and place along it */
const wide = (y: number, z: number) => {
  const end = Math.max(0, (Math.abs(z) - 1.0) / 1.1);
  let w = 0.895 - 0.05 * end * end - 0.05 * step(0.42, 0.2, y);
  w -= Math.max(0, y - 0.735) * 0.3; // leans in above the shoulder line
  w -= 0.016 * Math.exp(-(((y - 0.5) / 0.13) ** 2)) * step(1.05, 0.7, Math.abs(z)); // hollow along the doors
  for (const a of [AXLE, -AXLE]) { const r = Math.hypot(z - a, y - TYRE); w += 0.02 * Math.exp(-(((r - 0.41) / 0.055) ** 2)) * step(0.2, 0.32, y); }
  return w;
};
const glassWide = (y: number, z: number) => 0.8 - (y - 0.95) * 0.38 - 0.05 * Math.max(0, (Math.abs(z + 0.4) - 0.6) / 1.1) ** 2;
/** The nose and tail are rounded seen from above */
const bend = (x: number, z: number) => z + Math.sign(z) * 0.3 * Math.pow(Math.min(1, Math.abs(x) / 0.9), 2.6) * step(0.9, 2.0, Math.abs(z));
const bendCabin = (x: number, z: number) => z + 0.2 * Math.pow(Math.min(1, Math.abs(x) / 0.8), 2.2) * (z > 0 ? step(-0.2, 0.8, z) : -step(-1.0, -1.9, z) * 0.7);

const shell: Field = (x, y, z) => {
  const ax = Math.abs(x), low = both(lower(bend(x, z), y), ax - wide(y, z), 0.09), top = both(cabin(bendCabin(x, z), y), ax - glassWide(y, z), 0.13);
  return join(low, top, 0.03);
};
const mirrorOf: Field = (x, y, z) => { const ax = Math.abs(x); return join(ellipsoid([0.918, 1.0, 0.66], [0.088, 0.06, 0.05])(ax, y, z), ellipsoid([0.82, 0.968, 0.68], [0.075, 0.02, 0.026])(ax, y, z), 0.02); };
const body: Field = (x, y, z) => {
  const ax = Math.abs(x);
  let d = shell(x, y, z);
  for (const a of [AXLE, -AXLE]) d = both(d, -Math.max(Math.hypot(z - a, y - TYRE - 0.01) - 0.375, 0.6 - ax), 0.014);
  // Air intake and number-plate recesses
  const front = bend(x, z);
  d = both(d, -(roundBox([0, 0.36, 2.12], [0.52, 0.075, 0.06], 0.03)(x, y, front)), 0.012);
  d = both(d, -(roundBox([0, 0.7, -2.09], [0.3, 0.075, 0.035], 0.02)(x, y, z)), 0.012);
  return d;
};

const WHEEL_W = 0.1;
/** Wheel around x, its outer face towards +x */
const wheel: Field = (x, y, z) => {
  const r = Math.hypot(y, z), a = Math.atan2(z, y);
  const tyre = roundBox([0, 0, 0], [WHEEL_W, TYRE, 1], 0.035)(x, r, 0);
  let d = both(tyre, -roundBox([WHEEL_W, 0, 0], [0.055, 0.222, 1], 0.012)(x, r, 0), 0.008);
  const n = 5, sect = (Math.PI * 2) / n, b = Math.abs(((a + sect * 50.5) % sect) - sect / 2) * r;
  const depth = WHEEL_W - 0.03 + 0.012 * step(0.02, 0.2, r), half = mix(0.03, 0.045, r / 0.22);
  const spoke = Math.max(Math.abs(x - depth) - 0.016, both(b - half, r - 0.226, 0.01), 0.03 - r);
  const hub = roundBox([depth, 0, 0], [0.024, 0.052, 1], 0.012)(x, r, 0);
  d = join(d, both(spoke, spoke, 0.008), 0.008);
  return join(d, hub, 0.012);
};

const PAINT = [196, 58, 44], GLASS = [30, 38, 46], RUBBER = [26, 27, 29], TRIM = [38, 39, 42], SILVER = [196, 199, 203];
const over = (a: number[], b: number[], t: number) => a.map((v, i) => mix(v, b[i], clamp(t)));
/** Signed distance to a rounded four-sided figure given by its corners, for drawing lamps and windows */
const patch = (corners: Array<[number, number]>, round: number) => { const f = flat(corners); return (a: number, b: number) => f(a, b) - round; };
const doorGlass = patch([[0.6, 1.02], [0.2, 1.315], [-0.42, 1.36], [-0.42, 1.015]], 0.018), rearGlass = patch([[-0.52, 1.015], [-0.52, 1.36], [-1.0, 1.345], [-1.3, 1.255], [-1.24, 1.02]], 0.018), quarter = patch([[0.7, 1.012], [0.66, 1.05], [0.73, 1.012]], 0.004);
const lamp = patch([[0.42, 0.655], [0.78, 0.735], [0.86, 0.72], [0.8, 0.6], [0.5, 0.6]], 0.02), eye = patch([[0.55, 0.64], [0.74, 0.69], [0.76, 0.63], [0.58, 0.625]], 0.012);
const tailLamp = patch([[0.42, 0.79], [0.44, 0.88], [0.84, 0.885], [0.86, 0.76], [0.6, 0.755]], 0.018);

const paint = (p: P3, n: P3): number[] => {
  const [x, y, z] = p, ax = Math.abs(x), px = 0.0035;
  const fill = (d: number, soft = px) => step(soft * 0.5, -soft * 0.5, d);
  if (mirrorOf(...p) < 0.004 && ax > 0.84) return z < 0.645 && n[2] < -0.6 ? over([150, 168, 180], TRIM, fill(-0.045 + Math.hypot((ax - 0.925) * 0.62, y - 1.0), 0.006) < 0.5 ? 1 : 0) : over(PAINT, TRIM, step(0.985, 0.975, y));
  let c = PAINT.map((v) => v * (1 + (noise(x * 3, y * 3, z * 3) - 0.5) * 0.02));
  // Inside the wheel arches: where the surface looks at the axle
  let lining = 0;
  for (const a of [AXLE, -AXLE]) { const u = z - a, v = y - TYRE - 0.01, r = Math.hypot(u, v); if (r < 0.42) lining = Math.max(lining, step(0.3, 0.42, -(n[2] * u + n[1] * v) / r), step(0.374, 0.372, r)); }
  if (lining > 0.99 || n[1] < -0.75 && y < 0.3) return TRIM.map((v) => v * 0.7);
  const side = Math.abs(n[0]), roof = y > 0.985;
  const gap = (d: number) => { c = over(c, c.map((v) => v * 0.22), line(d, 0.0028, 0.004)); };
  // Black sills and lower bumpers
  c = over(c, TRIM, step(0.292, 0.284, y - 0.05 * step(1.7, 1.95, Math.abs(z))));
  if (side > 0.55 && Math.abs(z) < 1.95) {
    // Doors
    const y0 = 0.3, down = (d: number, from: number, to: number) => { if (y > from && y < to) gap(d); };
    down(z - 0.86 - (y - 0.9) * 0.1 + step(0.55, 0.32, y) * 0.04, y0, 0.968); down(z + 0.47, y0, 1.0);
    const arch = Math.hypot(z + AXLE, y - TYRE) - 0.44;
    if (y < 0.64) { if (z > -1.2 && y > y0) gap(arch); } else down(z + 1.26 + (y - 0.64) * 0.05, 0.64, 1.0);
    if (z < 0.86 && z > (y < 0.62 ? -0.93 : -1.26)) gap(y - y0);
    for (const h of [-0.26, -1.03]) { // handles
      const d = roundBox([h, 0.845, 0], [0.085, 0.013, 1], 0.012)(z, y, 0);
      c = over(c, c.map((v) => v * 0.45), step(0.012, 0.0, Math.hypot(Math.max(0, Math.abs(z - h) - 0.055), y - 0.835) - 0.026) * 0.75);
      c = over(c, PAINT.map((v) => Math.min(255, v * 1.12)), fill(d));
    }
    if (x < 0) gap(roundBox([-1.52, 0.8, 0], [0.075, 0.065, 1], 0.02)(z, y, 0)); // filler flap
    c = over(c, TRIM, line(y - 0.4, 0.016, 0.004) * step(0.86, 0.84, Math.abs(z)) * 0.9);
  }
  // Glass, set in a black surround
  const glass = (d: number, surround = 0.022) => {
    c = over(c, [24, 25, 28], fill(d - surround));
    const sky = clamp((y - 1.0) / 0.4), sheen = step(0.02, 0.1, Math.abs(((z * 0.9 + x * 0.6 + y * 0.8 + 10) % 0.9) - 0.45));
    c = over(c, over(GLASS, [92, 112, 126], sky * 0.55 + (1 - sheen) * 0.12), fill(d));
  };
  if (roof) {
    if (side > 0.6) { glass(Math.min(doorGlass(z, y), rearGlass(z, y), quarter(z, y))); c = over(c, [24, 25, 28], line(z + 0.47, 0.045, 0.004) * step(1.0, 1.01, y) * step(1.375, 1.365, y)); }
    else {
      const w = glassWide(y, z) - 0.095;
      if (z > 0 && n[2] > 0.25) glass(Math.max(ax - w, y - 1.335, 1.0 - y + (0.7 - ax) * 0.03), 0.02);
      if (z < -1.3 && n[2] < -0.3) glass(Math.max(ax - w, y - 1.3, 1.04 - y), 0.02);
      if (z < -1.0 && z > -1.62 && y > 1.36) gap(z + 1.6);
    }
  }
  const front = bend(x, z);
  if (z > 0.7) {
    // Bonnet
    if (n[1] > 0.3 && y < 0.99) { if (z < 1.86) gap(ax - 0.71 + (z - 0.9) * 0.1); if (ax < 0.63) gap(front - 1.93); if (y > 0.93) c = over(c, TRIM, step(1.01, 0.985, bendCabin(x, z))); }
    if (z > 1.5) {
      c = over(c, TRIM, fill(Math.max(Math.abs(y - 0.662 - ax * 0.05) - 0.022, ax - 0.44)) * step(0.25, 0.45, n[2]));
      const d = lamp(ax, y);
      if (d < 0.03 && n[1] < 0.9) {
        c = over(c, [30, 32, 36], fill(d - 0.006));
        c = over(c, [70, 78, 86], fill(d + 0.004));
        c = over(c, [206, 220, 230], fill(eye(ax, y)));
        c = over(c, [250, 252, 255], fill(Math.hypot((ax - 0.66) * 0.9, y - 0.655) - 0.022));
        c = over(c, [252, 252, 246], line(y - 0.612 - Math.max(0, ax - 0.7) * 0.7, 0.007, 0.003) * step(0.5, 0.52, ax) * step(0.82, 0.8, ax));
      }
      if (y < 0.5) {
        const air = roundBox([0, 0.36, 0], [0.53, 0.082, 1], 0.03)(x, y, 0);
        c = over(c, [20, 21, 23], fill(air));
        if (air < -0.01) c = over(c, [58, 60, 64], line(((y - 0.3 + 0.0175) % 0.035) - 0.0175, 0.0035, 0.003));
        const fog = Math.hypot((ax - 0.68) * 0.8, y - 0.38);
        c = over(c, TRIM, fill(fog - 0.06)); c = over(c, [214, 222, 226], fill(fog - 0.032));
      }
      const plate = roundBox([0, 0.47, 0], [0.26, 0.055, 1], 0.012)(x, y, 0);
      c = over(c, [40, 40, 42], fill(plate - 0.006)); c = over(c, [238, 239, 236], fill(plate));
    }
  }
  if (z < -1.7) {
    const t = tailLamp(ax, y);
    if (n[2] < 0.1 && y < 1.0) {
      if (y > 0.5) gap(ax - 0.73 + (y - 0.6) * 0.06); if (ax < 0.7) gap(y - 0.545);
      c = over(c, [66, 10, 12], fill(t - 0.006)); c = over(c, over([176, 20, 24], [232, 62, 54], step(0.79, 0.87, y)), fill(t + 0.002));
      c = over(c, [238, 226, 220], fill(roundBox([0.52, 0.795, 0], [0.05, 0.014, 1], 0.01)(ax, y, 0)));
      c = over(c, [255, 128, 108], line(y - 0.84, 0.008, 0.004) * fill(t + 0.018));
    }
    const plate = roundBox([0, 0.7, 0], [0.26, 0.055, 1], 0.012)(x, y, 0);
    if (n[2] < -0.5) { c = over(c, TRIM, fill(roundBox([0, 0.7, 0], [0.31, 0.085, 1], 0.025)(x, y, 0)) * 0.85); c = over(c, [238, 239, 236], fill(plate)); }
    if (y < 0.46) { c = over(c, TRIM, step(0.43, 0.42, y) * step(0.72, 0.7, ax)); c = over(c, [170, 24, 26], fill(roundBox([0.62, 0.45, 0], [0.09, 0.014, 1], 0.012)(ax, y, 0))); }
  }
  return over(c, TRIM.map((v) => v * 0.7), lining);
};

const wheelPaint = (p: P3, n: P3): number[] => {
  const [x, y, z] = p, r = Math.hypot(y, z), a = Math.atan2(z, y);
  if (r > 0.226 || x < 0) {
    let c = RUBBER.map((v) => v * (1 + (noise(x * 40, y * 40, z * 40) - 0.5) * 0.12));
    if (r > 0.31) c = over(c, [12, 12, 13], Math.max(line(Math.abs(x) - 0.03, 0.005, 0.004), step(0.6, 0.8, Math.sin(a * 72 + Math.abs(x) * 40)) * step(0.04, 0.05, Math.abs(x)) * 0.8));
    if (x > 0) { c = over(c, [48, 49, 52], line(r - 0.285, 0.0018, 0.002)); c = over(c, SILVER, step(0.23, 0.2265, r)); }
    return c;
  }
  const deep = step(0.062, 0.05, x);
  let c = over(SILVER, [34, 35, 38], Math.max(deep, step(0.75, 0.4, n[0]) * 0.35));
  for (let i = 0; i < 5; i++) { const b = (i + 0.5) * (Math.PI * 2 / 5); c = over(c, [70, 72, 76], step(0.0075, 0.005, Math.hypot(y - Math.cos(b) * 0.036, z - Math.sin(b) * 0.036))); }
  return over(c, [88, 91, 96], line(r - 0.021, 0.0012, 0.0014));
};

export async function makeCar() {
  const main = await thin(body, net(body, [-1.0, 0.12, -2.24], [1.0, 1.52, 2.24], 0.0235), 9000, 0.0016);
  const pieces: Piece[] = [{ ...main, colour: paint }];
  const mirrors = await thin(mirrorOf, net(mirrorOf, [-1.06, 0.9, 0.58], [1.06, 1.08, 0.75], 0.011), 700, 0.01);
  pieces.push({ ...mirrors, colour: paint, });
  const one = await thin(wheel, net(wheel, [-0.12, -0.35, -0.35], [0.12, 0.35, 0.35], 0.0105), 2300, 0.004);
  const places: Array<[number, number]> = [[1, AXLE], [-1, AXLE], [1, -AXLE], [-1, -AXLE]];
  for (const [s, z] of places) {
    const turn = (v: number[], at: P3) => v.map((q, i) => (i % 3 === 0 ? q * s + at[0] : i % 3 === 1 ? q + at[1] : q * s + at[2]));
    const at: P3 = [s * 0.775, TYRE, z];
    pieces.push({ pos: turn(one.pos, at), nor: turn(one.nor, [0, 0, 0]), tri: one.tri, detail: 0.8, colour: (p, n) => wheelPaint([(p[0] - at[0]) * s, p[1] - at[1], (p[2] - at[2]) * s], [n[0] * s, n[1], n[2] * s]) });
  }
  const around: Field = (x, y, z) => { const ax = Math.abs(x); let d = Math.min(body(x, y, z), y); for (const a of [AXLE, -AXLE]) d = Math.min(d, wheel(ax - 0.775, y - TYRE, z - a)); return d; };
  return finish(pieces, { size: 2048, field: around, shade: 0.4, reach: 0.22, fade: 0.8, quality: 0.84 });
}
