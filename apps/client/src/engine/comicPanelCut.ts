/**
 * 漫畫分格切割／合併: panels are convex polygons (a preset rectangle is the 4-point case).
 * A drag across panels cuts each one it crosses along that line, leaving a gutter; a drag across
 * the gutter between two panels joins them again when the two together make one convex panel.
 */

export interface PanelPoint { x: number; y: number }
export type PanelPolygon = PanelPoint[];

export interface PanelGutters {
  /** gap left by a mostly horizontal cut (manga: the wider one) */
  horizontal: number;
  /** gap left by a mostly vertical cut */
  vertical: number;
}

export const DEFAULT_PANEL_GUTTERS: PanelGutters = { horizontal: 48, vertical: 20 };
export const PANEL_GUTTER_MAX = 400;
/** a cut that would leave a piece smaller than this (px²) is not made */
export const MIN_PANEL_AREA = 900;

export function rectPolygon(x: number, y: number, w: number, h: number): PanelPolygon {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

export function polygonArea(poly: readonly PanelPoint[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function polygonBounds(poly: readonly PanelPoint[]) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of poly) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The gutter a cut along a→b leaves */
export function gutterForCut(a: PanelPoint, b: PanelPoint, gutters: PanelGutters): number {
  return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? gutters.horizontal : gutters.vertical;
}

/** Signed distance from the line a→b (positive on its left in screen coordinates) */
function sideOf(p: PanelPoint, a: PanelPoint, nx: number, ny: number) {
  return (p.x - a.x) * nx + (p.y - a.y) * ny;
}

/** Keeps the part of a convex polygon where side ≥ offset (Sutherland–Hodgman, one plane) */
function clipHalfPlane(poly: readonly PanelPoint[], a: PanelPoint, nx: number, ny: number, offset: number): PanelPolygon {
  const out: PanelPolygon = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dp = sideOf(p, a, nx, ny) - offset;
    const dq = sideOf(q, a, nx, ny) - offset;
    if (dp >= 0) out.push(p);
    if ((dp >= 0) !== (dq >= 0)) {
      const t = dp / (dp - dq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return dedupe(out);
}

function dedupe(poly: PanelPolygon): PanelPolygon {
  const out: PanelPolygon = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 1e-6) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-6) out.pop();
  return out;
}

/** Does the segment a→b pass through the polygon's inside? */
export function segmentCrossesPolygon(poly: readonly PanelPoint[], a: PanelPoint, b: PanelPoint): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-6) return false;
  // sample the segment: enough for panels, which are never thinner than a few px
  const steps = Math.max(8, Math.ceil(len / 4));
  let inside = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (pointInConvex(poly, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) inside++;
  }
  // it has to go all the way through: both ends outside, something inside
  return inside > 0 && !pointInConvex(poly, a) && !pointInConvex(poly, b);
}

export function pointInConvex(poly: readonly PanelPoint[], p: PanelPoint): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(c) < 1e-9) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Cuts a convex panel along the infinite line through a and b, each piece pulled back half the
 * gutter from the line. null when the line misses or a piece would be too small.
 */
export function cutPanel(poly: readonly PanelPoint[], a: PanelPoint, b: PanelPoint, gutter: number): [PanelPolygon, PanelPolygon] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const half = Math.max(0, gutter) / 2;
  const left = clipHalfPlane(poly, a, nx, ny, half);
  const right = clipHalfPlane(poly, a, -nx, -ny, half);
  if (left.length < 3 || right.length < 3) return null;
  if (polygonArea(left) < MIN_PANEL_AREA || polygonArea(right) < MIN_PANEL_AREA) return null;
  return [left, right];
}

export function convexHull(points: readonly PanelPoint[]): PanelPolygon {
  const pts = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  if (pts.length < 3) return pts;
  const cross = (o: PanelPoint, a: PanelPoint, b: PanelPoint) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: PanelPoint[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: PanelPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function distToSegment(p: PanelPoint, a: PanelPoint, b: PanelPoint) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

export function distanceToPolygon(poly: readonly PanelPoint[], p: PanelPoint): number {
  if (pointInConvex(poly, p)) return 0;
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

/**
 * Two panels joined into one: the convex hull of both, allowed only when everything the hull adds
 * lies within `maxGap` of both panels (the gutter between them). An L-shaped pair is refused.
 */
export function mergePanels(a: readonly PanelPoint[], b: readonly PanelPoint[], maxGap: number): PanelPolygon | null {
  const hull = convexHull([...a, ...b]);
  if (hull.length < 3) return null;
  const box = polygonBounds(hull);
  const n = 72;
  const tol = maxGap + 1.5;
  let touching = false;
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n; ix++) {
      const p = { x: box.x + ((ix + 0.5) / n) * box.width, y: box.y + ((iy + 0.5) / n) * box.height };
      if (!pointInConvex(hull, p) || pointInConvex(a, p) || pointInConvex(b, p)) continue;
      if (distanceToPolygon(a, p) > tol || distanceToPolygon(b, p) > tol) return null;
      touching = true;
    }
  }
  // two panels far apart have a big hull full of points near neither; panels already touching are fine too
  if (!touching && Math.min(...a.map((p) => distanceToPolygon(b, p))) > tol) return null;
  return simplifyPolygon(hull);
}

/** Drops vertices on a straight run */
export function simplifyPolygon(poly: readonly PanelPoint[]): PanelPolygon {
  const out: PanelPolygon = [];
  for (let i = 0; i < poly.length; i++) {
    const prev = poly[(i + poly.length - 1) % poly.length];
    const p = poly[i];
    const next = poly[(i + 1) % poly.length];
    const c = (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x);
    if (Math.abs(c) > 1e-6 * Math.max(1, Math.hypot(next.x - prev.x, next.y - prev.y))) out.push(p);
  }
  return out.length >= 3 ? out : [...poly];
}

/** Snaps a cut to the nearest 45° when Shift is held */
export function snapCutAngle(a: PanelPoint, b: PanelPoint): PanelPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}
