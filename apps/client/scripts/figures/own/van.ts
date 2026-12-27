import { bar, both, flat, net, outline, sheet, step, type Field, type P3, type Piece } from './shape';
import { finish, thin } from './bake';

const AXLE_F = 1.40, AXLE_R = -1.34, TYRE = 0.34, WHEEL_X = 0.78;
const WHITE = [236, 238, 240];
export const trim = [31, 35, 42], steel = [163, 174, 185], led = [232, 251, 255], red = [221, 29, 39];
export const glass = (y: number, z: number) => {
  const light = 22 * y + 18 * step(.72, .75, y + .32 * z) + 7 * Math.cos(9 * y + z);
  return [8 + light, 19 + light, 32 + light];
};
export const joint = (name: string, parent: number, pos: P3, rake = 0) =>
  ({ name, parent, pos, quat: [Math.sin(rake / 2), 0, 0, Math.cos(rake / 2)] });

// Shared rigid pieces. All positions stay in model space, including child pivots.
type Paint = number[] | Piece['colour'];
export type Finish = [number, number, number];
export type Surface = Finish | NonNullable<Piece['surface']>;
export const SURF_RUBBER: Finish = [.90, 0, 0], SURF_MIRROR: Finish = [.04, .96, 0];
export const SURF_METAL: Finish = [.18, .92, 0], SURF_LEATHER: Finish = [.54, .02, 0];
export const SURF_LIGHT: Finish = [.08, .05, .88], SURF_LED: Finish = [.08, .05, .92];
export const SURF_TRIM: Finish = [.62, .04, 0], SURF_CHROME: Finish = [.16, .94, 0];
const rimMetal: Finish = [.20, .90, 0], discHole: Finish = [.60, .06, 0];

export class Vehicle {
  // Resolve named swatches by identity so procedural colour boundaries stay in sync.
  private readonly finishFor: (swatch: number[]) => Finish;
  constructor(finishFor = vanFinish) { this.finishFor = finishFor; }

  pieces: Piece[] = [];
  add(mesh: Pick<Piece, 'pos' | 'nor' | 'tri' | 'uv' | 'island'>, paint: Paint, bone = 0, detail = 1, surface?: Surface) {
    const colour = typeof paint === 'function' ? paint : () => paint;
    const material = surface ?? (typeof paint === 'function'
      ? (p: P3, n: P3) => this.finishFor(colour(p, n)) : this.finishFor(paint));
    this.pieces.push({ ...mesh, colour, surface: typeof material === 'function' ? material : () => material,
      weights: () => [[bone, 1]], detail });
  }
  tube(path: P3[], radius: number | number[], paint: Paint, bone = 0, sides = 8, surface?: Surface) {
    this.add(bar(path, radius, sides), paint, bone, .83, surface);
  }
  // Superelliptic stations from tail to nose: z, lower edge, upper edge, half breadth.
  panel(rows: [number, number, number, number][], paint: Paint, bone = 0, x = 0, power = .66, sides = 16, surface?: Surface) {
    const profile = (v: number) => Math.sign(v) * Math.abs(v) ** power;
    const span = Math.max(...rows.map(([, a, b, w]) => Math.max(w, (b - a) / 2)));
    const run = [0];
    rows.forEach(([z, a, b, w], j) => {
      if (!j) return;
      const [p, l, h, r] = rows[j - 1];
      run.push(run[j - 1] + Math.hypot(z - p, (a - l) / 2, (b - h) / 2, w - r));
    });
    this.add(sheet(sides, rows.length + 1, (i, j) => {
      const k = Math.max(0, Math.min(rows.length - 1, j - 1)), [z, a, b, w] = rows[k];
      const angle = i * 2 * Math.PI / sides, cap = j === 0 || j > rows.length;
      return { p: [x + (cap ? 0 : w * profile(Math.cos(angle))),
        (a + b) / 2 + (cap ? 0 : (b - a) / 2 * profile(Math.sin(angle))), z],
        uv: [i / sides * 2 * Math.PI * span, run[k] + (cap ? (j ? span : -span) : 0)] };
    }), paint, bone, 1, surface);
  }

  wheel(at: P3, bone: number, width: number, spokes: number, bike = false) {
    const [x, r, z] = at, alloy = spokes === 6 ? [66, 73, 84] : [201, 208, 215];
    const rim = r * (spokes === 5 ? .64 : .77), face = Math.sign(x) || 1;
    const point = (dx: number, radius: number, angle: number): P3 =>
      [x + face * dx, r + radius * Math.cos(angle), z + radius * Math.sin(angle)];
    // Closed tyre and recessed rim barrel. 32 samples include exactly pi.
    const section = [[-1, rim], [-1, r * .85], [-.78, r * .96], [0, r], [.78, r * .96],
      [1, r * .85], [1, rim], [.95, rim - .018], [-.95, rim - .018], [-1, rim]];
    this.add(sheet(32, section.length - 1, (i, j) => {
      const [u, h] = section[j];
      return { p: point(u * width, h, i * Math.PI / 16), uv: [i * Math.PI * r / 16, j * .048] };
    }, face < 0), ([, y, q]) => {
      const d = Math.hypot(y - r, q - z);
      if (d < rim + .005) return d < rim - .012 ? [69, 76, 85] : alloy;
      return Math.abs(d - rim - .023) < .004 ? [47, 49, 52] : [24, 26, 30];
    }, bone, .74, ([, y, q]) => Math.hypot(y - r, q - z) < rim + .005 ? rimMetal : SURF_RUBBER);
    const disc = rim * .72, offset = bike ? -.65 * width : .32 * width;
    const hole = ([, y, q]: P3) => {
      const d = Math.hypot(y - r, q - z) / disc, a = Math.atan2(q - z, y - r);
      return d < .58 || Math.hypot((d - .83) * 10, Math.sin(a * 9)) < .48;
    };
    const metal = spokes === 7 ? SURF_CHROME : rimMetal;
    this.tube([point(offset - .006, 0, 0), point(offset + .006, 0, 0)], disc,
      p => hole(p) ? trim : steel, bone, 24, p => hole(p) ? discHole : metal);
    const depth = bike ? 0 : width * .78;
    for (let i = 0; i < spokes; i++) {
      const a = 2 * Math.PI * i / spokes;
      const fork = point(depth, rim * .58, a + .09);
      this.tube([point(depth, .024, a), fork, point(depth, rim - .008, a + .23)],
        spokes === 5 ? [.032, .026, .034] : [.023, .016, .013], alloy, bone, 6, metal);
      if (spokes === 6) this.tube([fork, point(depth, rim - .008, a - .14)], .012, alloy, bone, 5, metal);
    }
    this.tube([point(-width, 0, 0), point(width, 0, 0)], bike ? .037 : .055, steel, bone, 12, rimMetal);
    if (spokes === 7) this.tube([point(.49 * width, disc, -1.18), point(.49 * width, disc, -1.92)], .027, red, bone, 8, [.22, .42, 0]);
  }

  async car(body: Field, paint: Piece['colour'], w: number, r: number, front: number, rear: number, sport: boolean, surface: Surface) {
    const skin: Field = (x, y, z) => {
      const lateral = Math.abs(x), f = Math.hypot(z - front, y - r), b = Math.hypot(z - rear, y - r);
      // Front swept envelope at 30 degrees reaches 0.26 m inboard.
      return both(body(x, y, z), Math.max(Math.min(r + .046 - f, lateral - w + .29),
        Math.min(r + .033 - b, lateral - w + .15)), .012);
    };
    const lining = ([x, y, z]: P3) => {
      const d = Math.min(Math.hypot(z - front, y - r) - .046, Math.hypot(z - rear, y - r) - .033);
      return Math.abs(x) > w - .31 && d < r + .008;
    };
    this.add(await thin(skin, net(skin, [-1.03, .04, -2.32], [1.03, sport ? 1.3 : 2, 2.32], .023), 6800, .004),
      (p, n) => lining(p) ? trim : paint(p, n), 0, 1,
      (p, n) => lining(p) ? SURF_TRIM : typeof surface === 'function' ? surface(p, n) : surface);
    const parts = [joint('vehicleRoot', -1, [0, 0, 0])];
    for (const z of [front, rear]) for (const s of [1, -1]) {
      const at: P3 = [s * w, r, z], label = (z === front ? 'F' : 'R') + (s > 0 ? 'L' : 'R');
      if (z === front) parts.push(joint('steer' + label, 0, at));
      this.wheel(at, parts.length, sport ? .108 : .094, sport ? 7 : 5);
      parts.push(joint('wheel' + label, z === front ? parts.length - 1 : 0, at));
    }
    return finish(this.pieces, { parts, size: 1536, quality: .82, field: skin, shade: .28, reach: .12 });
  }
}

const side = flat(outline([[-2.23, .29], [-2.25, .86], [-2.19, 1.76], [-2.05, 1.89],
  [-1.34, 1.915], [.52, 1.91], [.97, 1.84], [1.57, 1.08], [2.12, .92],
  [2.24, .77], [2.24, .29], [2.04, .19], [0, .19], [-2.02, .19]], 4));
const bend = (x: number, z: number) => z + Math.sign(z) * .115 * x * x * step(1, 2, Math.abs(z));
const shell: Field = (x, y, z) => both(side(bend(x, z), y),
  Math.abs(x) - .88 + .105 * Math.max(0, y - 1.02) + .038 * step(.42, .2, y), .082);

const windowPane: number[] = [], darkRed = [144, 14, 26], plate = [215, 220, 226];
const vanSteel: Finish = [.16, .92, 0];
function vanFinish(c: number[]): Finish {
  if (c === WHITE || c === plate) return [.15, .14, 0];
  if (c === windowPane) return [.05, .34, 0];
  if (c === steel) return vanSteel;
  if (c === led || c === red || c === darkRed) return SURF_LIGHT;
  return [.58, .05, 0];
}

const paint = ([x, y, z]: P3, n: P3, swatch = false) => {
  const a = Math.abs(x), end = bend(x, z);
  if (y < .39) return y < .31 ? trim : [96, 104, 113];
  if (Math.abs(n[0]) > .68) {
    const window = Math.min(y - 1.04, 1.765 - y, z + 2.04, 1.47 - .78 * (y - 1.04) - z,
      Math.abs(z - .34) - .043, Math.abs(z + .95) - .046);
    if (window > -.022) return window < .012 ? trim : swatch ? windowPane : glass(y, z);
    if (Math.min(Math.abs(z - .34), Math.abs(z + .95), Math.abs(z - 1.47)) < .008 && y < 1.79) return trim;
    if (z < -.96 && Math.abs(y - .915) < .018) return trim;
    if (Math.abs(y - .48) < .025) return steel;
  }
  if (n[2] > .43 && y > 1.06 && y < 1.795 && a < .765)
    return a > .729 || y < 1.1 || y > 1.76 ? trim : swatch ? windowPane : glass(y, x);
  if (end > 2.12) {
    if (y > .61 && y < .835 && a > .49) {
      const d = Math.hypot(a - .645, y - .723);
      return y < .648 || d < .052 ? led : d < .078 ? steel : trim;
    }
    if (a < .48 && y < .82) return y < .55 && a < .23 ? WHITE : Math.cos(87 * y) > .45 ? steel : trim;
  }
  if (end < -2.11) {
    if (a > .691 && y > .54 && y < 1.69) return y > 1.18 && y < 1.28 ? led : Math.cos(y * 44) > .3 ? red : darkRed;
    if (a < .69 && y > 1.025 && y < 1.78) return y > 1.72 && a < .24 ? red : swatch ? windowPane : glass(y, x);
    if (Math.abs(a - .68) < .009 || Math.abs(y - .46) < .01 || (a < .13 && Math.abs(y - .9) < .022)) return trim;
    if (y < .79 && y > .65 && a < .235) return plate;
  }
  return WHITE;
};

export async function makeVan() {
  const v = new Vehicle();
  for (const s of [-1, 1]) {
    for (const z of [.51, .13]) v.tube([[s * .875, .937, z - .079], [s * .901, .937, z], [s * .875, .937, z + .079]], .019, trim, 0, 8, vanSteel);
    v.tube([[s * .83, 1.052, 1.25], [s * .967, 1.145, 1.22]], .028, trim);
    v.panel([[1.174, 1.079, 1.255, .085], [1.21, 1.06, 1.27, .102], [1.292, 1.1, 1.234, .07]],
      ([,, z]) => z < 1.18 ? steel : trim, 0, s * .97, .66, 16, ([,, z]) => z < 1.18 ? SURF_MIRROR : vanFinish(trim));
  }
  v.tube([[-.56, .18, -2], [-.56, .17, -2.25]], .037, ([,, z]) => z < -2.245 ? trim : steel);
  return v.car(shell, paint, WHEEL_X, TYRE, AXLE_F, AXLE_R, false, (p, n) => vanFinish(paint(p, n, true)));
}
