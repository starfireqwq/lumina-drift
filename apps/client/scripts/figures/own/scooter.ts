import { sheet, type P3 } from './shape';
import { finish } from './bake';
import { Vehicle, joint, led, red, steel, trim, SURF_METAL, SURF_RUBBER, SURF_LIGHT, SURF_MIRROR, SURF_LEATHER, type Finish } from './van';

const TYRE_F = .24, TYRE_R = .24, AXLE_F = .62, AXLE_R = -.60;
const RAKE = 21 * Math.PI / 180, STEER_PIVOT: P3 = [0, .78, .45];
const pearl = [241, 240, 246], satin = [194, 199, 211], leather = [46, 46, 53];
const carbon = [19, 21, 27], graphite = [59, 64, 74], amber = [255, 157, 47];

const scooterMirror = [170, 190, 207], mirror = [149, 178, 194];
const switchRed = [...red], screen = [115, 151, 162], display = [83, 132, 146], tailLens = [103, 14, 28];
const darkRim: Finish = [.32, .72, 0];
function scooterFinish(c: number[]): Finish {
  if (c === pearl || c === satin) return [.15, .18, 0];
  if (c === leather) return SURF_LEATHER;
  if (c === scooterMirror || c === mirror) return SURF_MIRROR;
  if (c === screen || c === display) return [.08, .10, .55];
  if (c === steel) return SURF_METAL;
  if (c === led || c === amber || c === red || c === tailLens) return SURF_LIGHT;
  return [.54, .08, 0];
}

export class Motorcycle extends Vehicle {
  // The fork crown, controls and mudguard all move in the inclined steering frame.
  controls(pivot: P3, front: P3, sport: boolean, paint: number[]) {
    const [, y, z] = pivot, [, radius, axle] = front;
    const handX = sport ? .29 : .30, handY = sport ? .86 : .96, handZ = sport ? .38 : .34;
    const slope = Math.tan((sport ? 12 : 6) * Math.PI / 180);
    const half = sport ? .098 : .079;
    this.tube([[-half, y, z], [half, y, z]], .035, trim, 1);
    for (const s of [-1, 1]) {
      const grip = (x: number): P3 => [s * x, handY, handZ - slope * (x - handX)];
      const inner = sport ? .20 : .22, outer = sport ? .35 : .36;
      this.tube([[s * half, y, z], [s * .135, handY, handZ + .047], grip(inner)], .015, steel, 1);
      this.tube([grip(inner), grip(handX), grip(outer)], .017,
        ([x]) => Math.abs(Math.abs(x) - handX) < .047 ? [35, 37, 41] : [19, 21, 24], 1, 12, SURF_RUBBER);
      this.tube([grip(inner - .031), grip(inner)], .029, trim, 1);
      this.tube([grip(inner - .016), [s * inner, handY, handZ + .084],
        [s * (outer - .015), handY - .013, handZ + .052]], [.009, .007, .006], steel, 1);
      const foot: P3 = [s * half, radius, axle];
      const mid: P3 = [s * half, radius + (y - radius) * .43, axle + (z - axle) * .43];
      this.tube([foot, mid], sport ? .024 : .029, sport ? steel : trim, 1, 12);
      this.tube([mid, [s * half, y, z]], sport ? .032 : .018, sport ? [208, 153, 62] : steel, 1, 12, SURF_METAL);
      this.tube([[0, radius, axle], foot], .019, steel, 1);
      this.tube([mid, [s * half, radius * 1.97, axle - .053]], [.012, .009], trim, 1);
      if (!sport) {
        this.tube([grip(.186), [s * .194, 1.035, .386], [s * .307, 1.118, .389]], .007, carbon, 1);
        this.panel([[.365, 1.099, 1.164, .065], [.373, 1.091, 1.172, .074],
          [.405, 1.105, 1.164, .061], [.419, 1.12, 1.15, .032]],
          ([x, h, q]) => q < .368 && Math.abs(Math.abs(x) - .321) < .059 &&
            h > 1.104 && h < 1.159 ? scooterMirror : carbon, 1, s * .321, .61, 6);
        this.tube([grip(.194), grip(.215)], .031, ([, h, q]) =>
          q < .328 && h > .958 ? (s > 0 ? switchRed : steel) : graphite, 1);
        this.tube([foot, [s * .099, radius, axle]], .014, steel, 1);
        continue;
      }
      const my = 1.046, mz = .525;
      this.tube([grip(inner - .035), [s * .225, my - .048, mz], [s * .278, my, mz]], .008, trim, 1);
      this.panel([[mz - .018, my - .05, my + .05, .067],
        [mz, my - .056, my + .056, .076], [mz + .036, my - .031, my + .031, .034]],
        ([,, q]) => q < mz - .013 ? mirror : trim, 1, s * .28, 1);
    }
    this.add(sheet(14, 8, (i, j) => {
      const a = -1.21 + i * .146, t = (j - 4) / 4, r = radius + .038 - .044 * t ** 4 - (sport ? 0 : .016 * Math.abs(t));
      return { p: [half * t, radius + r * Math.cos(a), axle + r * Math.sin(a)], uv: [i * .045, j * .024] };
    }), paint, 1);
    this.panel([[handZ - .036, handY - .012, handY + .044, .083],
      [handZ + .056, handY - .042, handY + .054, .108], [handZ + (sport ? .124 : .09), handY - .054, handY + .018, .071]],
      ([x, h, q]) => q < handZ - .031 && Math.abs(x) < .071 && h > handY ? display : trim, 1);
  }

  build(pivot: P3, rake: number, front: P3, rear: P3, sport: boolean) {
    const axle = sport ? .13 : .093;
    this.tube([[-axle, rear[1], rear[2]], [axle, rear[1], rear[2]]], .018, steel);
    this.wheel(front, 2, sport ? .061 : .052, sport ? 6 : 5, true);
    this.wheel(rear, 3, sport ? .094 : .058, sport ? 6 : 5, true);
    const parts = [joint('vehicleRoot', -1, [0, 0, 0]), joint('handlebar', 0, pivot, rake),
      joint('wheelF', 1, front), joint('wheelR', 0, rear)];
    return finish(this.pieces, { parts, size: 1536, quality: .82 });
  }
}

// Paired edge points define each crease. Keep hard folds as separate strips.
type Rib = [P3, P3];
class Scooter extends Motorcycle {
  skin(s: number, ribs: Rib[], colour: number[], reverse = false, bone = 0) {
    const length = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const run = [0];
    for (let i = 1; i < ribs.length; i++) {
      const [a, b] = ribs[i - 1], [c, d] = ribs[i];
      run.push(run[i - 1] + Math.max(length(a, c), length(b, d)));
    }
    const width = Math.max(...ribs.map(([a, b]) => length(a, b)));
    this.add(sheet(ribs.length - 1, 1, (i, j) => {
      const [x, y, z] = ribs[i][j];
      return { p: [s * x, y, z], uv: [run[i], j * width] };
    }, (s < 0) !== reverse), colour, bone);
  }

  override wheel(at: P3, bone: number, width: number, spokes: number) {
    const [, r, z] = at;
    const point = (x: number, radius: number, a: number): P3 =>
      [x, r + radius * Math.cos(a), z + radius * Math.sin(a)];
    const profile = [[-1, .154], [-1, .198], [-.84, .225], [-.5, .236], [0, r],
      [.5, .236], [.84, .225], [1, .198], [1, .154], [.93, .142], [-.93, .142], [-1, .154]];
    this.add(sheet(48, profile.length - 1, (i, j) => ({
      p: point(width * profile[j][0], profile[j][1], i * Math.PI / 24),
      uv: [i * Math.PI * r / 24, j * .031],
    })), ([x, y, q]) => {
      const d = Math.hypot(y - r, q - z), u = Math.abs(x) / width;
      if (d < .158) return d > .15 ? graphite : trim;
      if (d < .209) return Math.abs(d - .179) < .003 ? graphite : carbon;
      const phase = 16 * Math.atan2(q - z, y - r) + 1.9 * u + 1.4 * u * u;
      return Math.abs(Math.sin(phase)) < .22 || Math.abs(u - .36) < .038 ? [9, 10, 13] : [43, 44, 48];
    }, bone, 1.6, ([, y, q]) => Math.hypot(y - r, q - z) < .158 ? darkRim : SURF_RUBBER);
    for (let i = 0; i < spokes; i++) {
      const a = i * 2 * Math.PI / spokes;
      const split = point(0, .085, a + .14);
      this.tube([point(0, .02, a), split, point(0, .15, a + .32)], [.024, .015, .012], trim, bone, 6, darkRim);
      this.tube([split, point(0, .15, a - .09)], .009, graphite, bone, 5, darkRim);
    }
    this.tube([[-width, r, z], [width, r, z]], .036, graphite, bone, 12, SURF_METAL);
    if (bone === 2) {
      // Annular rotor with two staggered rows of drilled ports.
      const port = ([, y, q]: P3) => {
        const d = Math.hypot(y - r, q - z), a = Math.atan2(q - z, y - r);
        return Math.hypot(d - .112, .006 * Math.sin(16 * a)) < .004 ||
          Math.hypot(d - .096, .008 * Math.cos(16 * a)) < .004;
      };
      this.add(sheet(48, 4, (i, j) => ({
        p: point(j < 2 || j === 4 ? .049 : .042, j === 0 || j >= 3 ? .071 : .124, i * Math.PI / 24),
        uv: [i * .016, [0, .053, .06, .113, .12][j]],
      }), true), p => port(p) ? carbon : steel, bone, 1.8, p => port(p) ? [.60, .06, 0] : SURF_METAL);
      for (let i = 0; i < 5; i++) {
        const a = i * Math.PI * .4;
        this.tube([point(.044, .026, a), point(.044, .081, a + .29)], .01, graphite, bone, 5, darkRim);
      }
    }
  }
}

function apron(v: Scooter) {
  v.tube([[0, .79, .449], [0, .921, .399]], [.068, .078], carbon, 1, 10);
  v.panel([[.306, .923, 1.007, .129], [.39, .884, .994, .185],
    [.443, .889, .956, .143], [.479, .899, .934, .072]], trim, 1, 0, .52, 10);
  v.panel([[.291, .951, 1.007, .087], [.318, .94, 1.013, .099]],
    ([x, y, z]) => z < .295 && Math.abs(x) < .073 && y > .96 && y < .999 ? screen : carbon, 1, 0, .22);
  v.panel([[.309, .273, .398, .147], [.365, .235, .551, .177], [.416, .414, .827, .18],
    [.481, .524, .815, .179], [.58, .539, .751, .186], [.668, .552, .665, .143],
    [.718, .561, .61, .034]], trim, 0, 0, .58, 12);
  // Open pocket lip and ignition bezel on the rider side.
  v.panel([[.32, .568, .663, .078], [.351, .539, .669, .086], [.419, .542, .67, .086]],
    ([, y]) => y > .651 ? carbon : graphite, 0, .086, .32);
  v.tube([[-.099, .72, .379], [-.099, .72, .412]], .033,
    ([x, y]) => Math.hypot(x + .099, y - .72) > .023 ? steel : carbon, 0, 12);
  v.tube([[.063, .276, .528], [.073, .336, .562]], .026, graphite, 1);
  for (const s of [-1, 1]) {
    v.skin(s, [[[0, 1.024, .432], [0, 1.002, .373]], [[.085, 1.006, .442], [.092, .997, .377]],
      [[.16, .972, .451], [.155, .981, .396]]], satin, false, 1);
    v.skin(s, [[[0, .889, .523], [0, 1.024, .432]], [[.075, .938, .507], [.085, 1.006, .442]],
      [[.161, .957, .454], [.16, .972, .451]]], pearl, false, 1);
    // Central prow, shoulder return and upper fold.
    const nose: Rib = [[0, .61, .75], [0, .823, .562]];
    const ridge: Rib = [[.117, .69, .706], [.139, .858, .462]];
    const wing: Rib = [[.205, .764, .59], [.185, .864, .439]];
    v.skin(s, [nose, ridge], pearl);
    v.skin(s, [ridge, wing], satin);
    v.skin(s, [wing, [[.185, .722, .462], [.162, .827, .413]]], pearl);
    v.skin(s, [[[0, .823, .562], [0, .845, .467]], [[.139, .858, .462], [.185, .864, .439]]], satin);
    v.skin(s, [[[0, .541, .727], nose[0]], [[.117, .558, .697], ridge[0]],
      [[.205, .615, .594], wing[0]]], carbon);
    v.skin(s, [[[.024, .572, .731], [.027, .61, .747]], [[.113, .592, .714], [.12, .673, .716]],
      [[.196, .682, .624], [.2, .746, .611]]], graphite);
    v.tube([[s * .032, .61, .75], [s * .118, .67, .72], [s * .197, .739, .62]], [.004, .008, .003], led);
    v.tube([[s * .095, .627, .699], [s * .103, .627, .726]], .029,
      ([x, y]) => Math.hypot(Math.abs(x) - .103, y - .627) < .019 ? led : steel, 0, 12);
    v.skin(s, [[[.17, .576, .573], [.165, .747, .553]], [[.215, .604, .592], [.204, .753, .568]]], carbon, true);
    v.tube([[s * .207, .604, .592], [s * .215, .683, .582], [s * .2, .751, .566]],
      [.004, .012, .003], amber);
    v.skin(s, [[[.196, .446, .429], [.188, .744, .422]], [[.223, .565, .537], [.212, .73, .555]],
      [[.202, .622, .608], [.206, .753, .595]]], graphite, true);
    v.skin(s, [[[.204, .709, .443], [.204, .717, .443]], [[.228, .592, .54], [.228, .621, .54]],
      [[.214, .653, .585], [.215, .661, .585]]], red, true);
  }
}

function chassis(v: Scooter) {
  v.panel([[-.283, .202, .305, .144], [-.07, .171, .278, .202], [.298, .171, .278, .208],
    [.359, .225, .337, .185]], trim, 0, 0, .23);
  v.panel([[-.897, .648, .769, .065], [-.733, .585, .747, .137], [-.48, .502, .703, .185],
    [-.375, .407, .697, .19], [-.273, .24, .679, .18], [-.091, .219, .666, .161],
    [-.035, .278, .639, .138], [.022, .303, .355, .109]], trim, 0, 0, .54);
  v.panel([[-.794, .727, .78, .084], [-.708, .717, .828, .173], [-.51, .69, .811, .197],
    [-.356, .666, .765, .184], [-.18, .646, .76, .164], [-.074, .636, .772, .145],
    [-.013, .61, .738, .109], [.012, .602, .677, .077]],
    ([, y, z]) => y < .672 - .11 * z ? carbon : leather, 0, 0, .56, 24);
  for (const s of [-1, 1]) {
    for (const x of [.075, .114, .153]) {
      v.tube([[s * x, .278, .026], [s * x, .278, .287]], .003, graphite, 0, 5);
    }
    v.skin(s, [[[.181, .207, -.24], [.185, .291, -.24]], [[.206, .173, -.063], [.209, .218, -.063]],
      [[.212, .177, .251], [.212, .181, .251]]], carbon, true);
    v.skin(s, [[[.185, .291, -.24], [.185, .298, -.24]], [[.209, .218, -.063], [.209, .277, -.063]],
      [[.212, .177, .251], [.212, .237, .251]], [[.205, .219, .335], [.205, .223, .335]]], pearl, true);
    v.tube([[s * .102, .775, -.779], [s * .175, .79, -.708], [s * .198, .756, -.51],
      [s * .185, .708, -.356], [s * .165, .694, -.18], [s * .146, .7, -.075]], .0026, steel, 0, 5);
    const tail: Rib = [[.106, .749, -.9], [.098, .779, -.9]];
    const hip: Rib = [[.209, .598, -.573], [.199, .712, -.573]];
    const knee: Rib = [[.202, .514, -.366], [.19, .673, -.366]];
    const tip: Rib = [[.164, .633, -.066], [.163, .643, -.066]];
    const sweep: Rib = [[.18, .665, -.743], [.168, .754, -.743]];
    v.skin(s, [[tail[1], [.067, .752, -.874]], [sweep[1], [.126, .737, -.743]],
      [hip[1], [.172, .706, -.573]], [knee[1], [.154, .671, -.366]], [tip[1], [.121, .641, -.066]]], satin, true);
    v.skin(s, [tail, sweep, hip, knee, tip], pearl, true);
    v.skin(s, [[[.092, .677, -.88], tail[0]], [[.157, .598, -.743], sweep[0]], [[.184, .518, -.573], hip[0]],
      [[.185, .441, -.366], knee[0]], [[.151, .358, -.066], tip[0]]], graphite, true);
    v.skin(s, [[[.164, .686, -.721], [.164, .691, -.721]], [[.214, .616, -.55], [.214, .638, -.55]],
      [[.209, .587, -.411], [.209, .591, -.411]]], red, true);
    v.skin(s, [[[.214, .599, -.53], [.214, .611, -.53]], [[.207, .558, -.366], [.207, .578, -.366]],
      [[.19, .603, -.212], [.19, .605, -.212]]], graphite, true);
    v.tube([[s * .174, .689, -.494], [s * .212, .744, -.592], [s * .181, .793, -.775],
      [s * .105, .812, -.885], [s * .088, .757, -.835]], [.014, .018, .017, .012, .013], carbon);
    v.tube([[s * .094, .24, -.6], [s * .096, .294, -.221]], .029, trim);
    v.tube([[s * .092, .24, -.6], [s * .153, .245, -.663]], .022, graphite);
    const shock = (t: number): P3 => [s * .153, .245 + .353 * t, -.663 - .049 * t];
    v.tube([shock(0), shock(.46), shock(1)], [.018, .014, .012], steel);
    v.tube([shock(.07), shock(.34)], .025, carbon);
    v.tube(Array.from({ length: 73 }, (_, i): P3 => {
      const [x, y, z] = shock(.3 + .63 * i / 72), a = i * Math.PI / 4;
      return [x + .025 * Math.cos(a), y + .006 * Math.sin(a), z + .025 * Math.sin(a)];
    }), .006, trim, 0, 5);
    v.tube([shock(.91), shock(1)], .031, graphite);
    v.skin(s, [[[.012, .65, -.913], [.012, .692, -.913]], [[.085, .671, -.913], [.095, .753, -.913]],
      [[.17, .693, -.796], [.171, .746, -.796]]], tailLens, true);
    v.tube([[s * .019, .68, -.918], [s * .091, .722, -.919], [s * .167, .735, -.8]],
      [.004, .013, .004], red);
  }
  // Rear splash guard, plate carrier and plain inset plate.
  v.panel([[-.91, .651, .732, .091], [-.857, .621, .751, .121], [-.778, .608, .735, .158]], carbon);
  v.panel([[-.959, .178, .373, .049], [-.936, .221, .493, .083],
    [-.879, .474, .622, .08], [-.784, .537, .663, .087]], trim, 0, 0, .51);
  v.panel([[-.966, .394, .538, .12], [-.951, .391, .541, .124], [-.889, .48, .554, .078]],
    ([, y, z]) => z < -.962 && y > .4 && y < .532 ? graphite : carbon, 0, 0, .13);
  v.panel([[-.966, .311, .342, .048], [-.95, .31, .343, .049]], red, 0, 0, .22);
}

function drivetrain(v: Scooter) {
  v.panel([[-.692, .215, .274, .035], [-.62, .156, .319, .067], [-.485, .166, .315, .058],
    [-.293, .172, .349, .073], [-.188, .224, .307, .039]], trim, 0, .119, .68, 12);
  v.panel([[-.65, .213, .273, .013], [-.583, .185, .293, .025], [-.361, .208, .304, .026],
    [-.295, .246, .31, .016]], graphite, 0, .174, .58, 10);
  v.panel([[-.621, .339, .422, .04], [-.575, .326, .471, .071], [-.421, .337, .447, .075],
    [-.302, .323, .38, .039]], carbon, 0, .129, .51, 10);
  for (let i = 0; i < 3; i++) {
    v.tube([[.203, .357 + i * .021, -.574], [.207, .36 + i * .021, -.461],
      [.191, .34 + i * .014, -.372]], .005, graphite, 0, 5);
    const z = -.54 + i * .061;
    v.tube([[.199, .207, z], [.201, .274, z + .047]], .004, trim, 0, 5);
  }
  v.tube([[-.07, .267, -.283], [-.174, .267, -.283]], .096, graphite, 0, 16);
  v.tube([[-.175, .267, -.283], [-.182, .267, -.283]], .082, carbon, 0, 16);
  for (let i = 0; i < 9; i++) {
    const a = i * Math.PI * 2 / 9;
    v.tube([[-.184, .267 + .024 * Math.cos(a), -.283 + .024 * Math.sin(a)],
      [-.184, .267 + .08 * Math.cos(a + .48), -.283 + .08 * Math.sin(a + .48)]], .006, graphite, 0, 5);
  }
  v.tube([[-.18, .267, -.283], [-.192, .267, -.283]], .027, trim);
  v.tube([[-.116, .225, -.183], [-.14, .154, -.31], [-.184, .222, -.462]], .023, graphite, 0, 8, SURF_METAL);
  v.tube([[-.184, .213, -.392], [-.191, .245, -.489], [-.202, .36, -.793],
    [-.202, .38, -.846]], [.035, .071, .086, .064], carbon, 0, 10);
  v.panel([[-.826, .337, .407, .014], [-.773, .294, .424, .033], [-.499, .202, .297, .032],
    [-.423, .204, .239, .012]], graphite, 0, -.257, .52, 8, SURF_METAL);
  for (const [y, z] of [[.356, -.746], [.254, -.528]]) {
    v.tube([[-.286, y, z], [-.293, y, z]], .008, steel);
  }
  v.tube([[-.202, .377, -.84], [-.202, .389, -.872]], .042, graphite, 0, 12, SURF_METAL);
  v.tube([[-.202, .388, -.871], [-.202, .39, -.875]], .031, [7, 8, 11], 0, 12);
}

export async function makeScooter() {
  const v = new Scooter(scooterFinish), front: P3 = [0, TYRE_F, AXLE_F];
  v.controls(STEER_PIVOT, front, false, trim);
  apron(v);
  chassis(v);
  drivetrain(v);
  return v.build(STEER_PIVOT, RAKE, front, [0, TYRE_R, AXLE_R], false);
}
