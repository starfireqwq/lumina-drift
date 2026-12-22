/** An open umbrella with eight panels, ribs and stretchers inside, and a wooden crook. It stands on its handle, like the old one */
import { bar, clamp, facing, line, mix, noise, step, type P3, type Piece } from './shape';
import { finish } from './bake';

const RIBS = 8, R = 0.51, TOP = 0.955, DROP = 0.225;
const TAU = Math.PI * 2, rib = (i: number) => ((i + 0.5) / RIBS) * TAU;
/** Height of the cloth `t` of the way out along a rib */
const fall = (t: number) => DROP * (0.32 * t + 0.68 * Math.pow(t, 2.35));
/** The cloth: taut between the ribs, so it dips a little there and its hem curves in */
const canopy = (t: number, a: number): P3 => {
  const s = (((a / TAU) * RIBS - 0.5) % 1 + 1) % 1, mid = 4 * s * (1 - s);
  const r = R * t * (1 - 0.075 * mid * Math.pow(t, 3)) , flat = Math.cos((s - 0.5) * (TAU / RIBS)), chord = Math.cos(Math.PI / RIBS) / flat;
  const out = r * mix(1, chord, 0.75), y = TOP - fall(t) - 0.017 * mid * Math.sin(t * Math.PI * 0.75) + 0.012 * mid * t * t * t;
  return [Math.sin(a) * out, y, Math.cos(a) * out];
};

const CLOTH = [236, 178, 60], HEM = [250, 244, 232], METAL = [186, 190, 196], DARK = [62, 64, 70], WOOD = [142, 92, 54];
const over = (a: number[], b: number[], t: number) => a.map((v, i) => mix(v, b[i], clamp(t)));

function cloth(inside: boolean): Piece {
  const N = 14, M = RIBS * 8, pos: number[] = [], uv: number[] = [], tri: number[] = [], shift = inside ? -0.0022 : 0;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= M; i++) {
    const t = 0.012 + 0.988 * (j / N), a = (i / M) * TAU + rib(0), p = canopy(t, a), r = Math.hypot(p[0], p[2]) + 0.35 * fall(t);
    // The two sides meet at the hem
    pos.push(p[0], p[1] + (j === N ? shift / 2 : shift), p[2]);
    uv.push(Math.sin(a) * r * (inside ? -1 : 1), -Math.cos(a) * r);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < M; i++) { const a = j * (M + 1) + i, q = [a, a + M + 1, a + M + 2, a + 1]; if (inside) q.reverse(); tri.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  const nor = facing(pos, tri);
  const colour = (p: P3): number[] => {
    const a = Math.atan2(p[0], p[2]), r = Math.hypot(p[0], p[2]), s = (((a / TAU) * RIBS - 0.5) % 1 + 1) % 1, off = Math.min(s, 1 - s) * (TAU / RIBS) * r, mid = 4 * s * (1 - s);
    const edge = canopy(1, a), e = Math.hypot(edge[0], edge[2]) - r;
    let c = CLOTH.map((v) => v * (1 + (noise(p[0] * 220, p[1] * 60, p[2] * 220) - 0.5) * 0.05 - 0.05 * mid));
    if (inside) c = over(c, [190, 140, 50], 0.35);
    c = over(c, HEM, step(0.034, 0.0325, e) * (inside ? 0.75 : 1));
    c = over(c, c.map((v) => v * 0.72), line(e - 0.034, 0.0007, 0.0008)); c = over(c, c.map((v) => v * 0.7), line(e - 0.004, 0.0006, 0.0007));
    c = over(c, c.map((v) => v * 0.68), line(off, 0.0009, 0.001)); // seams along the ribs
    return over(c, DARK, step(0.021, 0.02, r) * (inside ? 0 : 1));
  };
  return { pos, nor, tri, uv, island: new Array(tri.length / 3).fill(0), detail: inside ? 0.62 : 1, colour };
}

export async function makeUmbrella() {
  const metal = () => METAL, pieces: Piece[] = [cloth(false), cloth(true)];
  const RUN = 0.62; // the runner on the shaft
  for (let i = 0; i < RIBS; i++) {
    const a = rib(i), dir: P3 = [Math.sin(a), 0, Math.cos(a)];
    const under = (t: number): P3 => { const p = canopy(t, a); return [p[0], p[1] - 0.0048, p[2]]; };
    pieces.push({ ...bar(Array.from({ length: 9 }, (_, k) => under(0.02 + 0.98 * (k / 8))), 0.0021, 5), detail: 0.55, colour: metal });
    const to = under(0.5); to[1] -= 0.002;
    pieces.push({ ...bar([[dir[0] * 0.012, RUN + 0.012, dir[2] * 0.012], [mix(dir[0] * 0.012, to[0], 0.5), mix(RUN + 0.012, to[1], 0.5) - 0.003, mix(dir[2] * 0.012, to[2], 0.5)], to], 0.0021, 5), detail: 0.55, colour: metal });
    const tip = canopy(1, a), out = (d: number): P3 => [tip[0] + dir[0] * d, tip[1] - 0.004 - d * 0.55, tip[2] + dir[2] * d];
    pieces.push({ ...bar([out(-0.006), out(0.006), out(0.011)], [0.0032, 0.0034, 0.0024], 6), detail: 0.6, colour: () => [240, 238, 232] });
  }
  pieces.push({ ...bar([[0, 0.15, 0], [0, 0.45, 0], [0, 0.75, 0], [0, TOP - 0.004, 0]], 0.0058, 12), detail: 0.8, colour: metal });
  pieces.push({ ...bar([[0, RUN - 0.03, 0], [0, RUN - 0.027, 0], [0, RUN + 0.006, 0], [0, RUN + 0.007, 0], [0, RUN + 0.018, 0], [0, RUN + 0.019, 0]], [0.009, 0.0095, 0.0095, 0.0135, 0.0135, 0.01], 14), detail: 0.8, colour: () => DARK });
  pieces.push({ ...bar([[0, TOP - 0.012, 0], [0, TOP + 0.001, 0], [0, TOP + 0.006, 0], [0, TOP + 0.03, 0], [0, TOP + 0.04, 0]], [0.021, 0.02, 0.0085, 0.0065, 0.0045], 16), detail: 0.8, colour: (p) => (p[1] > TOP + 0.028 ? METAL : DARK) });
  // The crook, a closed curve resting on the ground
  const grip: P3[] = [[0, 0.2, 0], [0, 0.196, 0]], C = 0.036, r = 0.0105;
  for (let i = 0; i <= 5; i++) grip.push([0, mix(0.19, C + r, i / 5), 0]);
  for (let i = 1; i <= 14; i++) { const a = (i / 14) * Math.PI * 1.06; grip.push([C - Math.cos(a) * C, C + r - Math.sin(a) * C, 0]); }
  const last = grip[grip.length - 1]; grip.push([last[0] - 0.001, last[1] + 0.012, 0]);
  pieces.push({ ...bar(grip, grip.map((_, i) => (i === 0 ? 0.008 : i === grip.length - 1 ? 0.009 : r)), 16), detail: 1.2, colour: (p) => {
    const g = Math.sin(p[1] * 90 + noise(p[0] * 60, p[1] * 25, p[2] * 160) * 9) * 0.5 + 0.5;
    return over(over(WOOD, [98, 58, 32], g * 0.45), METAL, step(0.187, 0.189, p[1]));
  } });
  return finish(pieces, { size: 1024, fade: 0.8 });
}
