import { both, join, roundBox, sheet, step, type Field, type P3 } from './shape';
import { Vehicle, led, trim, SURF_LED, SURF_CHROME, SURF_TRIM, type Finish } from './van';

const AXLE_F = 1.38, AXLE_R = -1.32, TYRE = .34, WHEEL_X = .86;
const titanium = [196, 178, 162], carbon = [19, 20, 24], black = [9, 10, 14];
const fire = [255, 21, 32], silver = [213, 217, 222];
const bow = (a: number) => 2.205 - .32 * a * a;
const stern = (a: number) => -2.09 + .18 * a * a;
const grille = roundBox([0, .308, 2.19], [.446, .101, .143], .036);
const inlet = (y: number, z: number) =>
  Math.min(.724 - .088 * z - y, y - .602 + .17 * z, z + .97, -.11 - z);
const channel = (y: number, z: number) =>
  step(-.99, -.58, z) * step(1.01, .66, z) * step(.17, .32, y) * step(.58 - .11 * z, .33 - .08 * z, y);

// A longer, narrowing rear half blends the bubble into the engine cover.
const bubble: Field = (x, y, z) => {
  const longitudinal = (z + .15) / (z < -.15 ? 1.61 : 1.32);
  const span = .754 - .219 * step(-.31, -1.68, z);
  return .421 * (Math.hypot(x / span, (y - .638) / .421, longitudinal) - 1);
};

// The crown rises independently of the centre deck, leaving a valley inside each haunch.
const shell: Field = (x, y, z) => {
  const a = Math.abs(x), front = Math.exp(-(((z - AXLE_F) / .58) ** 2));
  const rear = Math.exp(-(((z - AXLE_R) / .66) ** 2));
  const deck = .69 - .275 * step(.73, 2.24, z) - .064 * step(-1.42, -2.15, z);
  // Carry the inner shoulder above the full depth of the steering cutout.
  const ridge = step(.182, .729, a) * (1 - .24 * step(.83, 1, a));
  const crown = deck + ridge * (.241 * front + .159 * rear + .035)
    - .042 * step(1.65, 2.2, z) * step(.36, 0, a);
  const width = .862 + .126 * front + .128 * rear - .052 * step(.39, .14, y)
    - .164 * channel(y, z) - .108 * step(-.018, .054, inlet(y, z))
    - .096 * step(1.73, 2.19, z);
  const side = both(a - width, y - crown, .068);
  const ends = Math.max(z - bow(a) + .12 * Math.max(0, .36 - y), stern(a) - z);
  const hull = both(both(side, ends, .042), .146 - y, .044);

  const canopy = Math.max(bubble(x, y, z), .559 - y);
  const mouth = grille(x, y, z + .32 * a * a);
  const port = Math.max(.514 - a + .41 * (y - .25), a - .81, .212 - y,
    y - .395 - .19 * (a - .5), bow(a) - .132 - z);
  return both(join(hull, canopy, .046), -Math.min(mouth, port), .014);
};

const canopy: number[] = [];
function coupeFinish(c: number[]): Finish {
  if (c === titanium) return [.13, .58, 0];
  if (c === canopy) return [.04, .36, 0];
  if (c === carbon) return [.32, .14, 0];
  if (c === silver) return SURF_CHROME;
  if (c === led || c === fire) return SURF_LED;
  return SURF_TRIM;
}

const paint = ([x, y, z]: P3, n: P3, swatch = false) => {
  const a = Math.abs(x), h = y - .418 - .295 * (a - .44);
  if (y < .193 || (z < -1.77 && y < .503)) return carbon;
  if (z > 1.77) {
    if (a > .384 && a < .85 && Math.abs(h) < .055 && z > bow(a) - .18) return black;
    if (z > bow(a) - .176 && y < (a < .47 ? .412 : .401 + .19 * (a - .5))
      && (a < .456 || a > .49)) return n[2] > .8 && Math.cos(x * 152) > .7 ? trim : black;
  }
  if (a > .61 && (channel(y, z) > .39 || inlet(y, z) > -.005)) return black;
  if (bubble(x, y, z) < .011 && y > .702 - .039 * z && z > -.79 + .89 * (y - .71)) {
    if (swatch) return canopy;
    const glint = 28 * step(.69, .99, y) + 15 * step(.92, 1, n[1]);
    return [11 + glint, 13 + glint, 19 + glint];
  }
  if (a > .73 && y > .24 && Math.min(Math.abs(z - .932 + .17 * y),
    Math.abs(z + .42 + .76 * (.64 - y))) < .008) return trim;
  if (swatch) return titanium;
  const light = 24 * n[1] - 26 * step(.58, .28, y) + 22 * step(.93, 1, Math.abs(n[0]) * .6 + n[1] * .8);
  return titanium.map(c => c + light);
};

class Coupe extends Vehicle {
  override wheel(at: P3, bone: number, width: number) {
    super.wheel(at, bone, width, 7);
    const [x, y, z] = at, rim = TYRE * .77;
    const point = (radius: number, angle: number): P3 =>
      [x + Math.sign(x) * width * .78, y + radius * Math.cos(angle), z + radius * Math.sin(angle)];
    for (let i = 0; i < 7; i++) {
      const angle = i * 2 * Math.PI / 7;
      this.tube([point(.58 * rim, angle + .09), point(rim - .007, angle - .157)], [.012, .009], silver, bone, 5);
    }
  }
}

// Elliptical sections follow a swept centreline. Stations run from tail to nose.
type Station = [x: number, y: number, z: number, halfWidth: number, halfHeight: number];
function blade(v: Vehicle, s: number, rows: Station[], colour: number[]) {
  const run = [0];
  rows.forEach(([x, y, z], j) => {
    if (j) {
      const [u, h, w] = rows[j - 1];
      run.push(run[j - 1] + Math.hypot(x - u, y - h, z - w));
    }
  });
  const span = Math.max(...rows.map(r => Math.max(r[3], r[4])));
  v.add(sheet(8, rows.length + 1, (i, j) => {
    const k = Math.max(0, Math.min(rows.length - 1, j - 1));
    const [x, y, z, w, h] = rows[k], t = i * Math.PI / 4;
    const cap = j === 0 || j > rows.length;
    return { p: [s * x + (cap ? 0 : w * Math.cos(t)), y + (cap ? 0 : h * Math.sin(t)), z],
      uv: [i * Math.PI / 4 * span, run[k] + (cap ? (j ? span : -span) : 0)] };
  }), colour);
}

function tail(v: Vehicle, s: number) {
  blade(v, s, [[.84, .994, -2.23, .014, .012], [.731, .824, -2.077, .045, .162],
    [.566, .787, -1.78, .064, .117], [.422, .709, -1.29, .081, .024]], trim);
  blade(v, s, [[.981, .656, -2.216, .009, .009], [.677, .626, -2.118, .309, .028],
    [.51, .619, -1.875, .443, .047]], titanium);
  blade(v, s, [[.94, .147, -2.233, .014, .012], [.801, .273, -2.123, .05, .115],
    [.691, .386, -2.01, .062, .152], [.62, .366, -1.805, .101, .136]], carbon);
  v.tube([[s * .84, .989, -2.24], [s * .731, .662, -2.09], [s * .688, .634, -2.114]], .016, fire);
  v.tube([[0, .583, -2.112], [s * .39, .611, -2.127], [s * .681, .629, -2.131],
    [s * .981, .656, -2.216]], [.009, .014, .016, .007], fire);
  v.tube([[s * .691, .538, -2.023], [s * .801, .388, -2.136], [s * .94, .153, -2.243]], .016, fire);
  for (const x of [.19, .41, .602])
    v.panel([[-2.213, .113, .282, .009], [-1.788, .098, .177, .016]], carbon, 0, s * x, .48, 8);
}

export async function makeSportsCar() {
  const v = new Coupe(coupeFinish);
  v.panel([[1.782, .096, .151, .872], [2.043, .089, .128, .944], [2.25, .103, .129, .48]], carbon);
  v.panel([[1.808, .174, .205, .842], [2.047, .164, .197, .894], [2.224, .171, .19, .417]], titanium);
  v.panel([[-1.714, .677, .714, .031], [-.945, .781, .919, .103], [-.485, .96, 1.091, .119],
    [-.194, 1.027, 1.14, .128], [-.133, 1.043, 1.129, .116]],
    ([x, y, z]) => z > -.139 && Math.hypot(x / .101, (y - 1.086) / .034) < 1 ? black : titanium);
  v.panel([[-2.171, .158, .338, .548], [-2.072, .131, .503, .736], [-1.812, .128, .415, .672]], carbon);
  // Recessed hexagonal exhaust with a rolled metal lip.
  const pipe = [[-2.054, .16], [-2.199, .146], [-2.205, .122], [-2.128, .109], [-2.128, 0]];
  v.add(sheet(6, pipe.length - 1, (i, j) => {
    const [z, r] = pipe[j], t = i * Math.PI / 3;
    return { p: [r * Math.cos(t), .398 + .704 * r * Math.sin(t), z], uv: [i * .144, j * .068] };
  }, true), ([,, z]) => z < -2.19 ? silver : z < -2.133 ? trim : black);

  for (const s of [-1, 1]) {
    tail(v, s);
    blade(v, s, [[.767, .208, -1.075, .062, .037], [.826, .169, -.63, .114, .042],
      [.89, .16, .481, .097, .036], [.87, .255, .916, .064, .11]], carbon);
    blade(v, s, [[.935, .161, .057, .034, .014], [.9, .262, .683, .074, .099],
      [.856, .431, .932, .051, .122]], titanium);
    blade(v, s, [[.86, .21, 1.803, .044, .116], [.897, .167, 2.016, .046, .082],
      [.771, .123, 2.128, .042, .014]], titanium);
    // Sweep both rays over the curved nose so the outer tips follow the fenders.
    const ray = (a: number, h = 0): P3 => {
      const y = .418 + .295 * (a - .44) + h;
      let z = bow(a);
      while (z > 1.76 && shell(a, y, z) > 0) z -= .002;
      return [s * a, y, z + .009];
    };
    v.tube([ray(.387), ray(.51), ray(.606), ray(.712), ray(.818)], [.004, .014, .018, .012, .003], led);
    v.tube([ray(.511, -.112), ray(.606), ray(.701, .072)], [.004, .015, .003], led);
  }
  return v.car(shell, paint, WHEEL_X, TYRE, AXLE_F, AXLE_R, true, (p, n) => coupeFinish(paint(p, n, true)));
}
