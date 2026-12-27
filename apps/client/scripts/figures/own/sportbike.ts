import { sheet, type P3, type Piece } from './shape';
import { finish } from './bake';
import { Vehicle, joint, led, red, steel, trim, SURF_METAL, SURF_RUBBER, SURF_LED, SURF_MIRROR, SURF_LEATHER, SURF_TRIM, type Finish } from './van';

const front: P3 = [0, .30, .70], rear: P3 = [0, .30, -.70];
const pivot: P3 = [0, .82, .46], rake = 24 * Math.PI / 180;
const headlamp = [206, 232, 255], mirror = [121, 149, 163];
const engineMetal: Finish = [.32, .80, 0];
function bikeFinish(c: number[]): Finish {
  if (c === pearl || c === blue || c === navy || c === red) return [.14, .24, 0];
  if (c === carbon) return [.32, .12, 0];
  if (c === gunmetal) return engineMetal;
  if (c === steel || c === alloy) return SURF_METAL;
  if (c === led || c === headlamp) return SURF_LED;
  if (c === mirror) return SURF_MIRROR;
  return SURF_TRIM;
}

const pearl = [243, 244, 247], blue = [15, 92, 196], navy = [18, 40, 85];
const carbon = [22, 24, 29], alloy = [180, 182, 177], gunmetal = [82, 87, 94];
const tau = 2 * Math.PI;

function runningGear(v: Vehicle, axle: P3, isFront: boolean) {
  const [, y, z] = axle, bone = isFront ? 2 : 3, width = isFront ? .06 : .101;
  const at = (x: number, r: number, a: number): P3 => [x, y + r * Math.cos(a), z + r * Math.sin(a)];
  // The tread crown passes through the ground at sample 24.
  const profile = [[-1, .227], [-1, .253], [-.85, .275], [-.52, .293], [0, .30],
    [.52, .293], [.85, .275], [1, .253], [1, .227], [.94, .211], [-.94, .211], [-1, .227]];
  v.add(sheet(48, profile.length - 1, (i, j) => ({
    p: at(width * profile[j][0], profile[j][1], tau * i / 48), uv: [i * .039, j * .039],
  })), ([, h, q]) => {
    const r = Math.hypot(h - y, q - z);
    if (r > .232) return [21, 22, 25];
    const arc = Math.sin(3 * Math.atan2(q - z, h - y));
    return r > .219 && r < .226 && Math.abs(arc) > .42 ? (arc > 0 ? blue : red) : trim;
  }, bone, 1, ([, h, q]) => Math.hypot(h - y, q - z) > .232 ? SURF_RUBBER : engineMetal);
  v.tube([at(-width, 0, 0), at(width, 0, 0)], .038, gunmetal, bone, 12);
  for (let i = 0; i < 6; i++) {
    const a = tau * i / 6, branch = at(0, .124, a + .13);
    v.tube([axle, branch, at(0, .22, a + .32)], [.021, .014, .011], trim, bone, 6, engineMetal);
    v.tube([branch, at(0, .22, a - .07)], .01, trim, bone, 5, engineMetal);
  }

  // Cut slots through both faces of each floating rotor. The carriers leave the spokes visible.
  const radius = isFront ? .164 : .12;
  for (const s of isFront ? [-1, 1] : [1]) {
    const x = s * (isFront ? .056 : .086);
    for (const side of [-1, 1]) {
      const face = sheet(48, 3, (i, j) => {
        const a = (Math.floor(i / 2) + .26 * (i % 2)) * tau / 24;
        const r = radius * [.71, .825, .895, 1][j];
        return { p: at(x + side * .003, r, a), uv: [a * radius, r] };
      }, side > 0);
      face.tri = face.tri.filter((_, k) => {
        const cell = Math.floor(k / 6);
        return Math.floor(cell / 48) !== 1 || cell % 2 === 1;
      });
      face.island = new Array(face.tri.length / 3).fill(0);
      v.add(face, alloy, bone);
    }
    v.add(sheet(48, 1, (i, j) => ({
      p: at(x + (j ? .003 : -.003), radius, tau * i / 48), uv: [i * .021, j * .006],
    })), steel, bone);
    for (let i = 0; i < 6; i++) {
      const a = tau * i / 6;
      v.tube([at(x, .024, a), at(x, radius * .77, a + .23)], [.015, .01], gunmetal, bone, 5);
    }
  }
}

function steering(v: Vehicle) {
  v.tube([[-.098, .82, .46], [.098, .82, .46]], .034, trim, 1);
  for (const s of [-1, 1]) {
    const grip = (x: number): P3 => [s * x, .86, .38 - (x - .29) * Math.tan(Math.PI / 15)];
    v.tube([[s * .098, .82, .46], grip(.18), grip(.23)], .016, steel, 1);
    v.tube([grip(.23), grip(.29), grip(.35)], .017, carbon, 1, 12, SURF_RUBBER);
    v.tube([grip(.18), grip(.222)], .028, trim, 1);
    v.tube([grip(.20), [s * .225, .86, .46], [s * .34, .847, .432]], [.009, .007, .006], alloy, 1);
    const foot: P3 = [s * .098, .30, .70], collar: P3 = [s * .098, .52, .5985];
    v.tube([front, foot], .019, steel, 1);
    v.tube([foot, collar], .022, steel, 1, 12);
    v.tube([collar, [s * .098, .82, .46]], .031, [197, 147, 61], 1, 12, SURF_METAL);
    v.tube([foot, [s * .098, .39, .658]], [.034, .027], trim, 1);
    v.tube([[s * .098, .37, .667], [s * .081, .354, .568]], .015, gunmetal, 1);
    v.tube([[s * .068, .30, .55], [s * .068, .365, .565], [s * .068, .402, .60]],
      [.027, .034, .023], blue, 1, 8, [.22, .45, 0]);
    v.tube([[s * .098, .49, .61], [s * .075, .586, .68]], [.019, .028], carbon, 1);
  }
  v.panel([[.404, .85, .917, .085], [.49, .823, .89, .098]], trim, 1);
}

export async function makeSportbike() {
  const v = new Vehicle(bikeFinish);
  steering(v);
  runningGear(v, front, true);
  runningGear(v, rear, false);
  for (const [axle, half, start, end, bone] of [[.7, .082, -1.17, .82, 1], [-.7, .112, -.18, 1.33, 0]]) {
    v.add(sheet(16, 8, (i, j) => {
      const a = start + (end - start) * i / 16, t = (j - 4) / 4, r = .324 - .044 * t ** 4;
      return { p: [half * t, .30 + r * Math.cos(a), axle + r * Math.sin(a)], uv: [i * .04, j * half / 4] };
    }), carbon, bone);
  }

  // Compact inline engine, stepped sump and underslung collector.
  v.panel([[-.185, .35, .545, .132], [-.085, .26, .64, .18], [.12, .265, .69, .17],
    [.245, .38, .635, .125]], ([, y]) => y > .50 && Math.sin(250 * y) > .1 ? gunmetal : trim);
  v.panel([[-.12, .145, .235, .13], [.09, .136, .316, .19], [.32, .151, .423, .18],
    [.39, .215, .47, .129]], carbon);
  v.panel([[-.377, .17, .214, .096], [-.31, .116, .23, .145], [-.124, .115, .215, .158],
    [.035, .155, .22, .114]], ([, y, z]) => z < -.364 || Math.abs(y - .18) < .006 ? trim : alloy);
  v.tube([[-.16, .30, -.70], [.16, .30, -.70]], .019, alloy);
  for (const s of [-1, 1]) {
    const x = s * .139;
    v.panel([[-.746, .284, .321, .018], [-.69, .267, .341, .023], [-.48, .277, .39, .029],
      [-.235, .33, .454, .035], [-.124, .388, .465, .033]],
      ([, y, z]) => z > -.65 && z < -.32 && Math.abs(y - .49 - .304 * z) < .019 ? gunmetal : alloy, 0, x, .46, 10);
    v.tube([[x, .30, -.69], [x, .222, -.43], [x, .254, -.32], [x, .395, -.18]], .016, alloy);
    v.tube([[x, .38, -.45], [s * .10, .515, -.49]], .013, trim);
    v.tube([[x, .416, -.16], [s * .166, .62, -.042], [s * .15, .716, .27], [s * .07, .79, .46]],
      [.046, .046, .043, .035], trim);
    v.tube([[x, .44, -.155], [s * .18, .35, -.22]], .021, steel);
    v.tube([[s * .17, .35, -.22], [s * .245, .35, -.22]], .014, trim, 0, 8, SURF_METAL);
    v.tube([[x, .418, -.035], [s * .206, .418, -.035]], .106,
      ([, y, z]) => Math.abs(Math.hypot(y - .418, z + .035) - .085) < .005 ? steel : gunmetal, 0, 24);
    v.tube([[s * .20, .418, -.035], [s * .216, .418, -.035]], .062, trim, 0, 16);
    v.tube([[x, .355, .14], [x, .19, .089], [x, .168, -.16]], .022, gunmetal, 0, 8, SURF_METAL);

    // Open triangular bays below the saddle and upswept tail.
    const low: P3 = [x, .548, -.114], mid: P3 = [s * .116, .64, -.437];
    const top: P3 = [s * .13, .742, -.414], tip: P3 = [s * .081, .856, -.755];
    v.tube([[x, .672, -.084], top, tip], .015, alloy);
    v.tube([low, mid, tip], .016, alloy);
    v.tube([low, top, mid], .012, steel);
    v.tube([mid, [s * .103, .796, -.58]], .012, steel);

    // Staggered fairing edges leave an open extractor behind the shoulder.
    v.panel([[-.075, .665, .689, .016], [.13, .546, .744, .049], [.354, .567, .819, .076],
      [.538, .634, .855, .067], [.755, .702, .827, .046], [.88, .76, .80, .012]],
      ([, y, z]) => {
        const stripe = y - .655 - .14 * z;
        if (stripe > 0 && stripe < Math.min(.054, .19 * (z - .06)) && z < .60 - stripe * 2) return red;
        if (stripe > -.049 && stripe < .054 && z > .627 - stripe * 2 && z < .797 - stripe) return blue;
        return pearl;
      }, 0, s * .205, .55, 12);
    v.panel([[.056, .425, .449, .015], [.21, .249, .532, .041], [.345, .223, .64, .063],
      [.473, .446, .69, .054], [.611, .654, .704, .022]],
      ([, y, z]) => y < .222 + .59 * z ? carbon : y > .434 + .47 * z ? navy : pearl, 0, s * .184, .55, 12);
  }

  // Narrow waist, recessed grip pads and a broad tank crown.
  v.panel([[-.135, .699, .792, .105], [-.045, .66, .856, .123], [.058, .656, .949, .177],
    [.154, .664, .981, .213], [.235, .677, .979, .216], [.315, .711, .932, .192],
    [.388, .757, .826, .118]], ([x, y, z]) => {
      if (y < .724) return carbon;
      return Math.abs(x) > .104 && Math.hypot((z - .078) / .163, (y - .749 - .31 * z) / .094) < 1 ? trim : pearl;
    }, 0, 0, .86, 24);
  v.tube([[0, .968, .188], [0, .983, .188]], .041, steel, 0, 16);
  v.panel([[-.984, .94, .967, .042], [-.834, .856, .958, .117], [-.659, .78, .911, .142],
    [-.475, .729, .842, .145], [-.224, .671, .755, .14], [-.057, .661, .759, .103]],
    ([, y, z]) => {
      const h = y - .576 + .393 * z;
      if (h < -.02 || z > -.49) return trim;
      return h < .007 && z < -.725 - h * 2 ? blue : pearl;
    });
  v.panel([[-.524, .797, .866, .131], [-.392, .741, .821, .154], [-.22, .728, .80, .146],
    [-.101, .731, .814, .108]], [40, 39, 43], 0, 0, .66, 16, SURF_LEATHER);
  v.panel([[-.887, .921, .96, .078], [-.753, .872, .966, .128], [-.573, .836, .917, .137],
    [-.516, .811, .876, .118]], carbon);
  v.panel([[-.991, .92, .944, .058], [-.916, .881, .936, .094], [-.857, .862, .893, .096]], red, 0, 0, .66, 16, SURF_LED);
  v.tube([[0, .90, -.89], [0, .855, -.986], [0, .656, -1.082]], [.024, .014, .011], carbon);
  v.panel([[-1.11, .584, .61, .091], [-1.064, .69, .707, .091]], [9, 9, 10], 0, 0, .25, 12);

  // Ram-air inlet, paired optical recesses and swept blades, lofted outwards from the nose.
  v.panel([[.508, .715, .865, .168], [.678, .672, .953, .234], [.806, .69, .924, .249],
    [.901, .716, .873, .208], [.96, .735, .821, .128], [.984, .747, .807, .067]],
    ([, y, z]) => y < .645 + .108 * z ? trim : pearl, 0, 0, .66, 24);
  v.panel([[.932, .754, .84, .074], [.986, .752, .83, .067], [.994, .757, .825, .061]],
    ([x, y]) => Math.abs(x) < .053 && y > .765 && y < .818 ? [6, 9, 13] : gunmetal, 0, 0, .32, 12);
  for (const s of [-1, 1]) {
    // Stations are lateral distance, height, depth and the two section radii.
    const blade = (rows: [number, number, number, number, number][], paint: number[] | Piece['colour']) => {
      v.add(sheet(8, rows.length + 1, (i, j) => {
        const [x, y, z, h, d] = rows[Math.max(0, Math.min(rows.length - 1, j - 1))];
        const a = tau * i / 8, cap = j === 0 || j > rows.length;
        return { p: [s * x, y + (cap ? 0 : h * Math.cos(a)), z + (cap ? 0 : d * Math.sin(a))],
          uv: [i * .041, j * .081] };
      }, s < 0), paint);
    };
    blade([[.061, .781, .964, .022, .024], [.117, .79, .952, .038, .031],
      [.189, .821, .906, .032, .032], [.236, .862, .824, .005, .018]], carbon);
    blade([[.074, .79, .985, .004, .005], [.12, .81, .977, .007, .009],
      [.188, .84, .931, .006, .009], [.229, .86, .845, .002, .004]], led);
    blade([[.092, .778, .981, .004, .006], [.127, .786, .978, .014, .009],
      [.174, .808, .947, .005, .007]], headlamp);
    blade([[.149, .732, .868, .033, .071], [.252, .697, .829, .021, .099],
      [.348, .716, .799, .013, .087], [.359, .777, .747, .008, .061]],
      ([x, y]) => Math.abs(x) > .345 ? navy : y < .698 ? carbon : pearl);
    blade([[.199, .647, .757, .014, .076], [.302, .655, .733, .01, .071],
      [.348, .713, .753, .009, .062]], carbon);
    v.tube([[s * .17, .895, .721], [s * .245, .994, .661], [s * .305, 1.015, .632]],
      [.019, .011, .014], trim);
    v.panel([[.608, .992, 1.047, .062], [.632, .986, 1.054, .074], [.688, 1.005, 1.037, .036]],
      ([,, z]) => z < .612 ? mirror : carbon, 0, s * .319, .79, 12);
  }
  // Thin arched screen with an open trailing edge. The atlas stores RGB only.
  v.add(sheet(20, 10, (i, j) => {
    const u = (i - 10) / 10, t = j / 10;
    return { p: [u * (.105 + .084 * Math.sin(t * 2.6)), .855 + t * .282 - u * u * (.019 + .282 * t),
      .899 - .394 * t + (.10 * t - .023) * u * u], uv: [i * .022, j * .05] };
  }), ([x, y, z]) => {
    const light = 15 + 68 * (y - .84) + 29 * Math.exp(-((Math.abs(x) - .115 + .08 * (z - .6)) ** 2) / .00015);
    return [light, light + 9, light + 21];
  }, 0, 1, [.05, .32, 0]);
  const parts = [joint('vehicleRoot', -1, [0, 0, 0]), joint('handlebar', 0, pivot, rake),
    joint('wheelF', 1, front), joint('wheelR', 0, rear)];
  return finish(v.pieces, { parts, size: 1536, quality: .82 });
}
