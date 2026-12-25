import { normalizeCameraConfig, resolveCameraVanishingPoints } from './camera-perspective';
import type { PerspectiveConfig, Point2D } from './ruler-math';

/**
 * Perspective planes of the active perspective ruler: the ground and the two walls. Used to lay a
 * picture onto a plane (distort to a quad whose edges run to the vanishing points) and to slide it
 * along the plane, shrinking as it recedes.
 */
export type PerspectivePlane = 'ground' | 'left' | 'right';
export const PERSPECTIVE_PLANES: readonly PerspectivePlane[] = ['ground', 'left', 'right'];

/** A family of lines on the plane: either all through a vanishing point, or all parallel. */
export type PlaneAxis = { point: Point2D; dir?: undefined } | { dir: Point2D; point?: undefined };

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = Math.sin(Math.PI / 6);

/** The two line families of each plane, or null when the ruler draws curved guides (no straight plane). */
export function perspectivePlaneAxes(config: PerspectiveConfig): Record<PerspectivePlane, [PlaneAxis, PlaneAxis]> | null {
  const vertical: PlaneAxis = { dir: { x: 0, y: 1 } };
  switch (config.mode) {
    case '1-point': {
      const depth: PlaneAxis = { point: config.vp1 };
      return { ground: [depth, { dir: { x: 1, y: 0 } }], left: [depth, vertical], right: [depth, vertical] };
    }
    case '2-point':
    case '3-point': {
      const a: PlaneAxis = { point: config.vp1 };
      const b: PlaneAxis = { point: config.vp2 };
      const v: PlaneAxis = config.mode === '3-point' ? { point: config.vp3 } : vertical;
      return { ground: [a, b], left: [a, v], right: [b, v] };
    }
    case 'isometric': {
      const a: PlaneAxis = { dir: { x: COS30, y: SIN30 } };
      const b: PlaneAxis = { dir: { x: COS30, y: -SIN30 } };
      return { ground: [a, b], left: [a, vertical], right: [b, vertical] };
    }
    case 'camera': {
      const cam = normalizeCameraConfig(config.camera);
      if (!cam || (cam.projection && cam.projection !== 'rectilinear')) return null;
      const [d, w, v] = resolveCameraVanishingPoints(cam).map((vp): PlaneAxis =>
        vp.point ? { point: vp.point } : { dir: vp.direction ?? { x: 1, y: 0 } });
      return { ground: [d, w], left: [d, v], right: [w, v] };
    }
    default:
      return null;
  }
}

function directionAt(axis: PlaneAxis, p: Point2D): Point2D | null {
  const dx = axis.point ? axis.point.x - p.x : axis.dir.x;
  const dy = axis.point ? axis.point.y - p.y : axis.dir.y;
  const l = Math.hypot(dx, dy);
  return l > 1e-9 ? { x: dx / l, y: dy / l } : null;
}

function intersect(p: Point2D, d: Point2D, q: Point2D, e: Point2D): Point2D | null {
  const det = d.x * e.y - d.y * e.x;
  if (Math.abs(det) < 1e-9) return null;
  const t = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / det;
  return { x: p.x + d.x * t, y: p.y + d.y * t };
}

/**
 * A quad on `plane` centred near `center`, `sizeU` wide and `sizeV` tall (image pixels measured
 * through the centre). Corners are [top-left, top-right, bottom-right, bottom-left] of the picture
 * laid on the plane, never mirrored.
 */
export function perspectivePlaneQuad(
  config: PerspectiveConfig,
  plane: PerspectivePlane,
  center: Point2D,
  sizeU: number,
  sizeV: number,
): [Point2D, Point2D, Point2D, Point2D] | null {
  const axes = perspectivePlaneAxes(config)?.[plane];
  if (!axes) return null;
  let [axisU, axisV] = axes;
  let dirU = directionAt(axisU, center);
  let dirV = directionAt(axisV, center);
  if (!dirU || !dirV || Math.abs(dirU.x * dirV.y - dirU.y * dirV.x) < 1e-3) return null;
  // The more horizontal family runs along the picture's width.
  if (Math.abs(dirV.x) > Math.abs(dirU.x)) {
    [axisU, axisV] = [axisV, axisU];
    [dirU, dirV] = [dirV, dirU];
  }
  if (dirU.x < 0) dirU = { x: -dirU.x, y: -dirU.y };
  if (dirU.x * dirV.y - dirU.y * dirV.x < 0) dirV = { x: -dirV.x, y: -dirV.y };
  const hu = Math.max(1, sizeU) / 2;
  const hv = Math.max(1, sizeV) / 2;
  const corner = (su: number, sv: number): Point2D => {
    const pu = { x: center.x + dirU!.x * hu * su, y: center.y + dirU!.y * hu * su };
    const pv = { x: center.x + dirV!.x * hv * sv, y: center.y + dirV!.y * hv * sv };
    const alongV = directionAt(axisV, pu);
    const alongU = directionAt(axisU, pv);
    const hit = alongV && alongU ? intersect(pu, alongV, pv, alongU) : null;
    return hit ?? { x: pu.x + pv.x - center.x, y: pu.y + pv.y - center.y };
  };
  const quad: [Point2D, Point2D, Point2D, Point2D] = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  return quad.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) ? quad : null;
}

/**
 * Signed distance from `p` to the plane's vanishing line (the horizon for the ground). Sizes on a
 * plane scale with this distance, so moving a picture along the plane keeps size / distance fixed.
 * Null when the vanishing line is at infinity (parallel projection: sizes stay the same).
 */
export function perspectivePlaneDepth(config: PerspectiveConfig, plane: PerspectivePlane, p: Point2D): number | null {
  const axes = perspectivePlaneAxes(config)?.[plane];
  if (!axes) return null;
  const [a, b] = axes;
  let origin: Point2D;
  let dir: Point2D;
  if (a.point && b.point) {
    origin = a.point;
    dir = { x: b.point.x - a.point.x, y: b.point.y - a.point.y };
  } else if (a.point || b.point) {
    origin = (a.point ?? b.point)!;
    dir = (a.dir ?? b.dir)!;
  } else {
    return null;
  }
  const l = Math.hypot(dir.x, dir.y);
  if (l < 1e-9) return null;
  return ((p.x - origin.x) * dir.y - (p.y - origin.y) * dir.x) / l;
}

/**
 * Moves `center` off the plane's vanishing line when a picture of `size` would not fit there
 * (a picture on the horizon would collapse to a line). The ground keeps to the side below the
 * horizon; walls keep the side they are on.
 */
export function perspectivePlaneFitCenter(config: PerspectiveConfig, plane: PerspectivePlane, center: Point2D, size: number): Point2D {
  const depth = perspectivePlaneDepth(config, plane, center);
  if (depth === null) return center;
  const n = {
    x: (perspectivePlaneDepth(config, plane, { x: center.x + 1, y: center.y }) ?? depth) - depth,
    y: (perspectivePlaneDepth(config, plane, { x: center.x, y: center.y + 1 }) ?? depth) - depth,
  };
  const minDepth = Math.max(8, size * 0.8);
  let side = Math.sign(depth) || 1;
  // Below the horizon is where the ground is seen from above.
  if (plane === 'ground' && Math.abs(n.y) > 1e-6) side = Math.sign(n.y);
  const target = side * Math.max(minDepth, side === Math.sign(depth) ? Math.abs(depth) : 0);
  if (target === depth) return center;
  return { x: center.x + n.x * (target - depth), y: center.y + n.y * (target - depth) };
}

type Quad = [Point2D, Point2D, Point2D, Point2D];

function interiorMinSin(q: Quad): number {
  let min = Infinity;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p = q[(i + 3) % 4];
    const c = q[i];
    const n = q[(i + 1) % 4];
    const ax = p.x - c.x, ay = p.y - c.y, bx = n.x - c.x, by = n.y - c.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) return 0;
    const cr = (ax * by - ay * bx) / (la * lb);
    if (sign === 0) sign = Math.sign(cr);
    else if (Math.sign(cr) !== sign) return 0; // not convex
    min = Math.min(min, Math.abs(cr));
  }
  return min;
}

/** Orders a convex quad clockwise on screen, starting at the top-left-most corner. */
function orderQuad(q: Quad): Quad {
  const area = q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0);
  const cw: Quad = area < 0 ? [q[0], q[3], q[2], q[1]] : q;
  let start = 0;
  for (let i = 1; i < 4; i++) if (cw[i].x + cw[i].y < cw[start].x + cw[start].y) start = i;
  return [cw[start], cw[(start + 1) % 4], cw[(start + 2) % 4], cw[(start + 3) % 4]];
}

/**
 * A rectangle on a perspective plane spanned by the opposite corners `a` and `c`. With 'auto' the
 * plane giving the least skewed quad is used. Returns the plane and the corners as
 * [top-left, top-right, bottom-right, bottom-left], or null when no plane fits.
 */
export function perspectiveRectFromCorners(
  config: PerspectiveConfig,
  a: Point2D,
  c: Point2D,
  plane: PerspectivePlane | 'auto' = 'auto',
): { plane: PerspectivePlane; quad: Quad } | null {
  const all = perspectivePlaneAxes(config);
  if (!all) return null;
  const diag = Math.hypot(c.x - a.x, c.y - a.y);
  if (diag < 1) return null;
  // Auto: a flat drag lies on the ground, a tall one on the wall that fits best.
  const tall = Math.abs(c.y - a.y) > Math.abs(c.x - a.x) * 0.6;
  const order: readonly PerspectivePlane[] = plane !== 'auto' ? [plane] : tall ? ['left', 'right'] : ['ground'];
  const pick = (names: readonly PerspectivePlane[]) => {
    let best: { plane: PerspectivePlane; quad: Quad; score: number } | null = null;
    for (const name of names) {
      const [u, v] = all[name];
      const du = directionAt(u, a), dv = directionAt(v, a);
      const eu = directionAt(u, c), ev = directionAt(v, c);
      if (!du || !dv || !eu || !ev) continue;
      const b = intersect(a, du, c, ev);
      const d = intersect(a, dv, c, eu);
      if (!b || !d) continue;
      const quad: Quad = [a, b, c, d];
      if (quad.some((p) => Math.hypot(p.x - a.x, p.y - a.y) > diag * 20)) continue;
      const score = interiorMinSin(quad);
      if (score <= 0.02) continue;
      if (!best || score > best.score) best = { plane: name, quad, score };
    }
    return best;
  };
  const best = pick(order) ?? (plane === 'auto' ? pick(PERSPECTIVE_PLANES) : null);
  return best ? { plane: best.plane, quad: orderQuad(best.quad) } : null;
}

/** Projective map of the unit square onto `quad` ([tl, tr, br, bl]): (0,0)→tl, (1,0)→tr, (1,1)→br. */
export function quadMapper(quad: Quad): (u: number, v: number) => Point2D {
  const [p0, p1, p2, p3] = quad;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = Math.abs(den) < 1e-12 ? 0 : (sx * dy2 - dx2 * sy) / den;
  const h = Math.abs(den) < 1e-12 ? 0 : (dx1 * sy - sx * dy1) / den;
  const A = p1.x - p0.x + g * p1.x, B = p3.x - p0.x + h * p3.x, C = p0.x;
  const D = p1.y - p0.y + g * p1.y, E = p3.y - p0.y + h * p3.y, F = p0.y;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return { x: (A * u + B * v + C) / w, y: (D * u + E * v + F) / w };
  };
}

/** Outline of a rectangle or ellipse drawn on a perspective quad. */
export function perspectiveShapeOutline(quad: Quad, kind: 'rect' | 'ellipse', segments = 72): Point2D[] {
  if (kind === 'rect') return quad.map((p) => ({ ...p }));
  const map = quadMapper(quad);
  return Array.from({ length: segments }, (_, i) => {
    const t = (i / segments) * Math.PI * 2;
    return map(0.5 + 0.5 * Math.cos(t), 0.5 + 0.5 * Math.sin(t));
  });
}

/**
 * Inverse projective map from canvas point back to the unit square [0,1]x[0,1] of `quad`.
 */
export function inverseQuadMapper(quad: Quad): (pt: Point2D) => { u: number; v: number } | null {
  const [p0, p1, p2, p3] = quad;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = Math.abs(den) < 1e-12 ? 0 : (sx * dy2 - dx2 * sy) / den;
  const h = Math.abs(den) < 1e-12 ? 0 : (dx1 * sy - sx * dy1) / den;
  const A = p1.x - p0.x + g * p1.x, B = p3.x - p0.x + h * p3.x, C = p0.x;
  const D = p1.y - p0.y + g * p1.y, E = p3.y - p0.y + h * p3.y, F = p0.y;
  // Cofactor inverse of 3x3 homography [[A, B, C], [D, E, F], [g, h, 1]]
  const m00 = E - F * h, m01 = C * h - B, m02 = B * F - C * E;
  const m10 = F * g - D, m11 = A - C * g, m12 = C * D - A * F;
  const m20 = D * h - E * g, m21 = B * g - A * h, m22 = A * E - B * D;
  const det = A * m00 + B * m10 + C * m20;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return () => null;
  return (pt) => {
    const w = m20 * pt.x + m21 * pt.y + m22;
    if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return null;
    const u = (m00 * pt.x + m01 * pt.y + m02) / w;
    const v = (m10 * pt.x + m11 * pt.y + m12) / w;
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    return { u, v };
  };
}

/** A square quad on `plane` centered at `center` with side length `size` (canvas px through center). */
export function perspectivePlaneEllipseQuad(
  config: PerspectiveConfig,
  plane: PerspectivePlane,
  center: Point2D,
  size: number,
): Quad | null {
  return perspectivePlaneQuad(config, plane, center, Math.max(2, size), Math.max(2, size));
}

/** Inscribed ellipse points and exact mid-edge tangent points for a perspective square quad. */
export function perspectiveInscribedEllipse(
  quad: Quad,
  segments = 96,
): { points: Point2D[]; tangents: [Point2D, Point2D, Point2D, Point2D] } {
  const map = quadMapper(quad);
  const points = Array.from({ length: segments }, (_, i) => {
    const t = (i / segments) * Math.PI * 2;
    return map(0.5 + 0.5 * Math.cos(t), 0.5 + 0.5 * Math.sin(t));
  });
  return {
    points,
    tangents: [map(0.5, 0), map(1, 0.5), map(0.5, 1), map(0, 0.5)],
  };
}

/**
 * Solves the side length `size` of the concentric perspective square on `plane` around `center`
 * whose inscribed ellipse passes through `pt`.
 */
export function perspectivePlaneEllipseSizeForPoint(
  pt: Point2D,
  config: PerspectiveConfig,
  plane: PerspectivePlane,
  center: Point2D,
): number | null {
  const baseDist = Math.hypot(pt.x - center.x, pt.y - center.y);
  if (!Number.isFinite(baseDist) || baseDist < 1) return 2;
  const evalRadius = (size: number): number | null => {
    const quad = perspectivePlaneEllipseQuad(config, plane, center, size);
    if (!quad) return null;
    const uv = inverseQuadMapper(quad)(pt);
    if (!uv) return null;
    return Math.hypot(uv.u - 0.5, uv.v - 0.5);
  };
  // Fixed-point refinement converges quickly for well-behaved perspective quads
  let size = Math.max(4, baseDist * 2);
  let r = evalRadius(size);
  if (r === null) return null;
  for (let i = 0; i < 6; i++) {
    if (r < 1e-4) break;
    const nextSize = Math.max(2, Math.min(20000, size * (r / 0.5)));
    const nextR = evalRadius(nextSize);
    if (nextR === null) break;
    size = nextSize;
    r = nextR;
    if (Math.abs(r - 0.5) < 1e-4) return size;
  }
  // Bracket + bisection polish for steep foreshortening
  let lo = Math.max(2, size * 0.4);
  let hi = Math.min(20000, size * 2.2);
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    const mr = evalRadius(mid);
    if (mr === null) break;
    if (mr > 0.5) lo = mid;
    else hi = mid;
    if (Math.abs(mr - 0.5) < 1e-4) return mid;
  }
  return (lo + hi) * 0.5;
}

/**
 * Snaps `pt` onto the ellipse inscribed inside a perspective square on `plane` centered at `center`.
 * Guaranteed mathematically tangent to all 4 edges of the returned `quad`.
 */
export function snapPointToPerspectivePlaneEllipse(
  pt: Point2D,
  config: PerspectiveConfig,
  plane: PerspectivePlane,
  center: Point2D,
  lockedSize?: number | null,
): { point: Point2D; size: number; quad: Quad } | null {
  const size = lockedSize != null && lockedSize > 0
    ? lockedSize
    : perspectivePlaneEllipseSizeForPoint(pt, config, plane, center);
  if (!size || !Number.isFinite(size)) return null;
  const quad = perspectivePlaneEllipseQuad(config, plane, center, size);
  if (!quad) return null;
  const uv = inverseQuadMapper(quad)(pt);
  if (!uv) return null;
  const theta = Math.atan2(uv.v - 0.5, uv.u - 0.5);
  const map = quadMapper(quad);
  return {
    point: map(0.5 + 0.5 * Math.cos(theta), 0.5 + 0.5 * Math.sin(theta)),
    size,
    quad,
  };
}
