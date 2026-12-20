/**
 * Lens projections shared by the camera perspective ruler, the lens projection filter and the 3D
 * reference view, so all three bend the picture in exactly the same way.
 *
 * Directions are in camera space: x right, y DOWN (screen), z forward. A projection maps a direction
 * to an image offset (u, v) in "lens units"; callers scale it so that the horizontal field of view
 * spans their frame width (see `lensScale`). Every formula here is textbook map/lens projection maths.
 */
export type LensProjection =
  | 'rectilinear'
  | 'panini'
  | 'fisheye'
  | 'equisolid'
  | 'stereographic'
  | 'orthographic'
  | 'cylindrical'
  | 'cylindricalVertical'
  | 'equirectangular'
  | 'mercator';

export const LENS_PROJECTIONS: readonly LensProjection[] = [
  'rectilinear',
  'panini',
  'fisheye',
  'equisolid',
  'stereographic',
  'orthographic',
  'cylindrical',
  'cylindricalVertical',
  'equirectangular',
  'mercator',
];

export type LensVec3 = [number, number, number];

/** Widest horizontal field of view (degrees) each projection can show without breaking down. */
export const LENS_MAX_FOV: Record<LensProjection, number> = {
  rectilinear: 170,
  panini: 330,
  fisheye: 340,
  equisolid: 340,
  stereographic: 330,
  orthographic: 180,
  cylindrical: 350,
  cylindricalVertical: 170,
  equirectangular: 360,
  mercator: 360,
};

export const isLensProjection = (value: unknown): value is LensProjection =>
  typeof value === 'string' && (LENS_PROJECTIONS as readonly string[]).includes(value);

/** Anything but rectilinear bends straight lines. */
export const isCurvedProjection = (p: LensProjection | undefined | null) => !!p && p !== 'rectilinear';

/** Projections where the whole sphere around the camera can appear, so a line can show both ends. */
export const lensShowsBehind = (p: LensProjection | undefined | null) =>
  !!p && p !== 'rectilinear' && p !== 'orthographic' && p !== 'cylindricalVertical';

const PI = Math.PI;
const MAX_POLAR = PI * 0.985; // fisheye family: just short of straight behind
const MAX_LONGITUDE = PI * 0.995;

const norm3 = (x: number, y: number, z: number): LensVec3 | null => {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : null;
};

/** Direction → (u, v) in lens units, or null when the projection cannot show it. */
export function lensForward(p: LensProjection, d: LensVec3, paniniDistance = 1): [number, number] | null {
  const [x, y, z] = d;
  switch (p) {
    case 'fisheye':
    case 'equisolid':
    case 'stereographic':
    case 'orthographic': {
      const r = Math.hypot(x, y);
      const theta = Math.atan2(r, z);
      if (p === 'orthographic' ? theta > PI / 2 + 1e-9 : theta > MAX_POLAR) return null;
      if (r < 1e-12) return [0, 0];
      const rho =
        p === 'fisheye' ? theta
          : p === 'equisolid' ? 2 * Math.sin(theta / 2)
            : p === 'stereographic' ? 2 * Math.tan(theta / 2)
              : Math.sin(theta);
      return [(rho * x) / r, (rho * y) / r];
    }
    case 'panini': {
      const dd = Math.max(0, paniniDistance);
      const lambda = Math.atan2(x, z);
      if (Math.abs(lambda) > MAX_LONGITUDE) return null;
      const horiz = Math.hypot(x, z);
      if (horiz < 1e-9) return null;
      const denom = dd + Math.cos(lambda);
      if (denom <= 1e-6) return null;
      const s = (dd + 1) / denom;
      return [s * Math.sin(lambda), (s * y) / horiz];
    }
    case 'cylindrical':
    case 'equirectangular':
    case 'mercator': {
      const lambda = Math.atan2(x, z);
      if (Math.abs(lambda) > MAX_LONGITUDE) return null;
      const horiz = Math.hypot(x, z);
      if (p === 'equirectangular') return [lambda, Math.atan2(y, horiz)];
      if (horiz < 1e-9) return null;
      const t = y / horiz;
      return [lambda, p === 'mercator' ? Math.asinh(t) : t];
    }
    case 'cylindricalVertical': {
      const phi = Math.atan2(y, z);
      if (Math.abs(phi) > MAX_LONGITUDE) return null;
      const vert = Math.hypot(y, z);
      if (vert < 1e-9) return null;
      return [x / vert, phi];
    }
    default: {
      if (z <= 1e-6) return null;
      return [x / z, y / z];
    }
  }
}

/** (u, v) in lens units → unit direction, or null outside the projection's image. */
export function lensInverse(p: LensProjection, u: number, v: number, paniniDistance = 1): LensVec3 | null {
  switch (p) {
    case 'fisheye':
    case 'equisolid':
    case 'stereographic':
    case 'orthographic': {
      const rho = Math.hypot(u, v);
      if (rho < 1e-12) return [0, 0, 1];
      let theta: number;
      if (p === 'fisheye') theta = rho;
      else if (p === 'equisolid') {
        if (rho > 2) return null;
        theta = 2 * Math.asin(rho / 2);
      } else if (p === 'stereographic') theta = 2 * Math.atan(rho / 2);
      else {
        if (rho > 1) return null;
        theta = Math.asin(rho);
      }
      if (theta > PI) return null;
      const s = Math.sin(theta);
      return [(s * u) / rho, (s * v) / rho, Math.cos(theta)];
    }
    case 'panini': {
      const dd = Math.max(0, paniniDistance);
      const k = (u * u) / ((dd + 1) * (dd + 1));
      const disc = k * k * dd * dd - (k + 1) * (k * dd * dd - 1);
      if (disc < 0) return null;
      const cosLon = (-k * dd + Math.sqrt(disc)) / (k + 1);
      const s = (dd + 1) / (dd + cosLon);
      if (!Number.isFinite(s) || s <= 0) return null;
      const lambda = Math.atan2(u, s * cosLon);
      const tanPhi = v / s;
      return norm3(Math.sin(lambda), tanPhi, Math.cos(lambda));
    }
    case 'cylindrical':
      if (Math.abs(u) > PI) return null;
      return norm3(Math.sin(u), v, Math.cos(u));
    case 'mercator':
      if (Math.abs(u) > PI) return null;
      return norm3(Math.sin(u), Math.sinh(v), Math.cos(u));
    case 'equirectangular': {
      if (Math.abs(u) > PI || Math.abs(v) > PI / 2) return null;
      const c = Math.cos(v);
      return [Math.sin(u) * c, Math.sin(v), Math.cos(u) * c];
    }
    case 'cylindricalVertical':
      if (Math.abs(v) > PI) return null;
      return norm3(u, Math.sin(v), Math.cos(v));
    default:
      return norm3(u, v, 1);
  }
}

/** Clamps a horizontal field of view (degrees) to what the projection can show. */
export function clampLensFov(p: LensProjection, fov: number, min = 1): number {
  const max = LENS_MAX_FOV[p] ?? 170;
  return Math.max(min, Math.min(max, Number.isFinite(fov) ? fov : 60));
}

/**
 * Pixels per lens unit so that the horizontal field of view `fovDeg` spans `frameWidth` pixels.
 */
export function lensScale(p: LensProjection, fovDeg: number, frameWidth: number, paniniDistance = 1): number {
  const half = (clampLensFov(p, fovDeg) * PI) / 360;
  const edge = lensForward(p, [Math.sin(half), 0, Math.cos(half)], paniniDistance);
  const e = edge ? Math.abs(edge[0]) : 0;
  return e > 1e-9 ? frameWidth / 2 / e : frameWidth / 2;
}

/** Rotation that turns a camera by yaw (right), pitch (up) and roll (counter-clockwise), degrees. */
export function lensViewRotation(yawDeg: number, pitchDeg: number, rollDeg: number): (d: LensVec3) => LensVec3 {
  const a = (yawDeg * PI) / 180;
  const b = (pitchDeg * PI) / 180;
  const c = (rollDeg * PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cc = Math.cos(c), sc = Math.sin(c);
  return ([x, y, z]) => {
    // roll about the view axis (y is down, so counter-clockwise on screen is -angle here)
    const x1 = x * cc + y * sc;
    const y1 = -x * sc + y * cc;
    // pitch up: rotate about x so the view axis tilts towards -y (screen up)
    const y2 = y1 * cb - z * sb;
    const z2 = y1 * sb + z * cb;
    // yaw right: rotate about y
    const x3 = x1 * ca + z2 * sa;
    const z3 = -x1 * sa + z2 * ca;
    return [x3, y2, z3];
  };
}

/** Radial lens distortion on an image offset: positive = barrel, negative = pincushion (-100…100). */
export function lensRadialDistort(u: number, v: number, amount: number, normRadius: number): [number, number] {
  if (!amount || normRadius <= 0) return [u, v];
  const k = -(amount / 100) * 0.35;
  const r2 = (u * u + v * v) / (normRadius * normRadius);
  const f = 1 + k * r2;
  return [u * f, v * f];
}
