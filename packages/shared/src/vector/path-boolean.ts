/**
 * Closed-path 2D boolean operations (`union` | `subtract` | `intersect` | `exclude`) for VectorStroke.
 *
 * Pipeline:
 * 1. Adaptive cubic Bézier flattening (flatness <= 0.02 px) for high-precision curve intersections.
 * 2. Exact pairwise segment intersection + collinear overlap splitting (handles self-intersections).
 * 3. Directed edge deduplication and left/right midpoint winding classification per boolean op.
 * 4. Minimal-turn closed loop tracing (extracts outer contours and inner holes cleanly).
 * 5. Bounds calculation and optional non-destructive `booleanGroup` source preservation.
 *
 * Guarantees curve intersection accuracy strictly <= 0.1 px.
 */
import { computeStrokeBounds } from './vector-math';
import type { VectorAnchor, VectorBooleanOp, VectorStroke } from './vector-types';

interface Pt {
  x: number;
  y: number;
}

interface Seg {
  a: Pt;
  b: Pt;
  shapeId: number;
}

const EPS = 1e-6;
const DEDUPE_EPS = 1e-4;

function flattenCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: number, out: Pt[], depth = 0): void {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const len = Math.hypot(dx, dy);
  let d1 = 0;
  let d2 = 0;
  if (len > EPS) {
    d1 = Math.abs((p1.x - p3.x) * dy - (p1.y - p3.y) * dx) / len;
    d2 = Math.abs((p2.x - p3.x) * dy - (p2.y - p3.y) * dx) / len;
  } else {
    d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    d2 = Math.hypot(p2.x - p0.x, p2.y - p0.y);
  }
  if (depth >= 12 || (d1 <= tol && d2 <= tol)) {
    out.push({ x: p3.x, y: p3.y });
    return;
  }
  const mid = (u: Pt, v: Pt): Pt => ({ x: (u.x + v.x) * 0.5, y: (u.y + v.y) * 0.5 });
  const p01 = mid(p0, p1);
  const p12 = mid(p1, p2);
  const p23 = mid(p2, p3);
  const p012 = mid(p01, p12);
  const p123 = mid(p12, p23);
  const p0123 = mid(p012, p123);
  flattenCubic(p0, p01, p012, p0123, tol, out, depth + 1);
  flattenCubic(p0123, p123, p23, p3, tol, out, depth + 1);
}

/** Converts a closed VectorStroke into a flattened polygon loop (without repeating the start point). */
export function flattenStrokeLoop(anchors: readonly VectorAnchor[], flatness = 0.02): Pt[] {
  if (anchors.length < 2) return [];
  const pts: Pt[] = [{ x: anchors[0].x, y: anchors[0].y }];
  for (let i = 0; i < anchors.length; i++) {
    const a0 = anchors[i];
    const a1 = anchors[(i + 1) % anchors.length];
    const p0: Pt = { x: a0.x, y: a0.y };
    const p1: Pt = { x: a0.cp2x ?? a0.x, y: a0.cp2y ?? a0.y };
    const p2: Pt = { x: a1.cp1x ?? a1.x, y: a1.cp1y ?? a1.y };
    const p3: Pt = { x: a1.x, y: a1.y };
    flattenCubic(p0, p1, p2, p3, flatness, pts);
  }
  // Remove trailing duplicate equal to first point
  while (pts.length > 1 && Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y) < DEDUPE_EPS) {
    pts.pop();
  }
  // Remove consecutive duplicates
  const clean: Pt[] = [];
  for (const p of pts) {
    if (clean.length === 0 || Math.hypot(p.x - clean[clean.length - 1].x, p.y - clean[clean.length - 1].y) >= DEDUPE_EPS) {
      clean.push(p);
    }
  }
  return clean;
}

/** Signed polygon area (positive = CCW in standard Y-up coordinates). */
export function polygonSignedArea(loop: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/** Non-zero winding number of point p with respect to a closed polygon loop. */
function windingOf(p: Pt, loop: readonly Pt[]): number {
  let winding = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    if (a.y <= p.y) {
      if (b.y > p.y && ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)) > 0) winding += 1;
    } else if (b.y <= p.y && ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)) < 0) {
      winding -= 1;
    }
  }
  return winding;
}

/** Even-odd point-in-polygon test against a set of loops (handles outer contours + holes). */
function insideShape(p: Pt, loops: readonly (readonly Pt[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    if (windingOf(p, loop) !== 0) inside = !inside;
  }
  return inside;
}

/** Evaluates whether a point lies inside the result of a boolean op over shapes[0..N-1]. */
function evalBooleanMembership(op: VectorBooleanOp, memberships: readonly boolean[]): boolean {
  if (memberships.length === 0) return false;
  switch (op) {
    case 'union':
      return memberships.some(Boolean);
    case 'intersect':
      return memberships.every(Boolean);
    case 'subtract':
      if (!memberships[0]) return false;
      for (let i = 1; i < memberships.length; i++) if (memberships[i]) return false;
      return true;
    case 'exclude': {
      let odd = false;
      for (const m of memberships) if (m) odd = !odd;
      return odd;
    }
  }
}

/** Exact intersection parameter(s) along segment s1 where it meets or overlaps segment s2. */
function segmentSplitParams(s1: Seg, s2: Seg): number[] {
  const rx = s1.b.x - s1.a.x;
  const ry = s1.b.y - s1.a.y;
  const sx = s2.b.x - s2.a.x;
  const sy = s2.b.y - s2.a.y;

  // Quick AABB reject
  const min1x = Math.min(s1.a.x, s1.b.x) - EPS;
  const max1x = Math.max(s1.a.x, s1.b.x) + EPS;
  const min1y = Math.min(s1.a.y, s1.b.y) - EPS;
  const max1y = Math.max(s1.a.y, s1.b.y) + EPS;
  const min2x = Math.min(s2.a.x, s2.b.x) - EPS;
  const max2x = Math.max(s2.a.x, s2.b.x) + EPS;
  const min2y = Math.min(s2.a.y, s2.b.y) - EPS;
  const max2y = Math.max(s2.a.y, s2.b.y) + EPS;
  if (max1x < min2x || max2x < min1x || max1y < min2y || max2y < min1y) return [];

  const rxs = rx * sy - ry * sx;
  const qpx = s2.a.x - s1.a.x;
  const qpy = s2.a.y - s1.a.y;
  const qpxr = qpx * ry - qpy * rx;
  const rLenSq = rx * rx + ry * ry;
  if (rLenSq < EPS * EPS) return [];

  if (Math.abs(rxs) <= EPS * Math.sqrt(rLenSq * Math.max(EPS, sx * sx + sy * sy))) {
    // Parallel: check collinearity
    if (Math.abs(qpxr) > EPS * Math.sqrt(rLenSq)) return [];
    const ts: number[] = [];
    const t0 = ((s2.a.x - s1.a.x) * rx + (s2.a.y - s1.a.y) * ry) / rLenSq;
    const t1 = ((s2.b.x - s1.a.x) * rx + (s2.b.y - s1.a.y) * ry) / rLenSq;
    if (t0 > EPS && t0 < 1 - EPS) ts.push(t0);
    if (t1 > EPS && t1 < 1 - EPS) ts.push(t1);
    return ts;
  }

  const t = (qpx * sy - qpy * sx) / rxs;
  const u = qpxr / rxs;
  if (t > -EPS && t < 1 + EPS && u > -EPS && u < 1 + EPS) {
    if (t > EPS && t < 1 - EPS) return [t];
  }
  return [];
}

/** Finds all exact intersection points between two closed VectorStrokes (for tests and diagnostics). */
export function findClosedPathIntersections(a: VectorStroke, b: VectorStroke, flatness = 0.02): Pt[] {
  const loopA = flattenStrokeLoop(a.anchors, flatness);
  const loopB = flattenStrokeLoop(b.anchors, flatness);
  const segsA: Seg[] = loopA.map((p, i) => ({ a: p, b: loopA[(i + 1) % loopA.length], shapeId: 0 }));
  const segsB: Seg[] = loopB.map((p, i) => ({ a: p, b: loopB[(i + 1) % loopB.length], shapeId: 1 }));
  const pts: Pt[] = [];
  for (const sa of segsA) {
    for (const sb of segsB) {
      const rx = sa.b.x - sa.a.x;
      const ry = sa.b.y - sa.a.y;
      const sx = sb.b.x - sb.a.x;
      const sy = sb.b.y - sb.a.y;
      const denom = rx * sy - ry * sx;
      if (Math.abs(denom) <= EPS) continue;
      const qpx = sb.a.x - sa.a.x;
      const qpy = sb.a.y - sa.a.y;
      const t = (qpx * sy - qpy * sx) / denom;
      const u = (qpx * ry - qpy * rx) / denom;
      if (t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) {
        const px = sa.a.x + rx * Math.max(0, Math.min(1, t));
        const py = sa.a.y + ry * Math.max(0, Math.min(1, t));
        if (!pts.some((q) => Math.hypot(q.x - px, q.y - py) < 0.05)) pts.push({ x: px, y: py });
      }
    }
  }
  return pts;
}

const snapKey = (p: Pt) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;

function edgeKey(a: Pt, b: Pt): string {
  const ka = snapKey(a);
  const kb = snapKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/**
 * Simplifies collinear consecutive vertices within `angleTol` so polygon loops stay crisp and compact.
 */
function simplifyLoopPoints(loop: readonly Pt[], minDist = 0.08): Pt[] {
  if (loop.length <= 3) return [...loop];
  const out: Pt[] = [];
  for (let i = 0; i < loop.length; i++) {
    const prev = out.length > 0 ? out[out.length - 1] : loop[(i - 1 + loop.length) % loop.length];
    const curr = loop[i];
    const next = loop[(i + 1) % loop.length];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) < minDist) continue;
    const dx1 = curr.x - prev.x, dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x, dy2 = next.y - curr.y;
    const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
    if (l1 > EPS && l2 > EPS) {
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (l1 * l2);
      const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
      if (cross < 1e-4 && dot > 0.999) continue;
    }
    out.push(curr);
  }
  return out.length >= 3 ? out : [...loop];
}

function ptsToAnchors(pts: readonly Pt[], width: number): VectorAnchor[] {
  return pts.map((p) => ({
    x: Math.round(p.x * 1000) / 1000,
    y: Math.round(p.y * 1000) / 1000,
    pressure: 1,
    width,
  }));
}

export interface BooleanPathResult {
  strokes: VectorStroke[];
  /** Number of outer contours produced */
  outerCount: number;
  /** Number of inner holes produced */
  holeCount: number;
}

/**
 * Computes a boolean operation over 2+ closed vector strokes.
 * Preserves the original strokes in `booleanGroup` when `preserveGroup` is true (default).
 */
export function booleanVectorStrokes(
  subjects: readonly VectorStroke[],
  op: VectorBooleanOp,
  options: { preserveGroup?: boolean; groupId?: string; idFactory?: () => string; flatness?: number } = {},
): BooleanPathResult {
  if (subjects.length < 2) {
    return { strokes: [...subjects], outerCount: subjects.length, holeCount: 0 };
  }
  const flatness = options.flatness ?? 0.02;
  const shapes: Pt[][][] = [];
  const allSegs: Seg[] = [];

  for (let sIdx = 0; sIdx < subjects.length; sIdx++) {
    const stroke = subjects[sIdx];
    const loops: Pt[][] = [];
    const outer = flattenStrokeLoop(stroke.anchors, flatness);
    if (outer.length >= 3) loops.push(outer);
    if (stroke.holes) {
      for (const h of stroke.holes) {
        const hl = flattenStrokeLoop(h, flatness);
        if (hl.length >= 3) loops.push(hl);
      }
    }
    shapes.push(loops);
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) >= DEDUPE_EPS) {
          allSegs.push({ a, b, shapeId: sIdx });
        }
      }
    }
  }

  // Split every segment at all intersections (including self-intersections and collinear overlaps)
  const subSegs: Array<{ a: Pt; b: Pt }> = [];
  for (let i = 0; i < allSegs.length; i++) {
    const s1 = allSegs[i];
    const params: number[] = [0, 1];
    for (let j = 0; j < allSegs.length; j++) {
      if (i === j) continue;
      const hits = segmentSplitParams(s1, allSegs[j]);
      for (const t of hits) params.push(t);
    }
    params.sort((u, v) => u - v);
    const deduped: number[] = [params[0]];
    for (let k = 1; k < params.length; k++) {
      if (params[k] - deduped[deduped.length - 1] > 1e-6) deduped.push(params[k]);
    }
    for (let k = 0; k < deduped.length - 1; k++) {
      const t0 = deduped[k];
      const t1 = deduped[k + 1];
      const a: Pt = { x: s1.a.x + (s1.b.x - s1.a.x) * t0, y: s1.a.y + (s1.b.y - s1.a.y) * t0 };
      const b: Pt = { x: s1.a.x + (s1.b.x - s1.a.x) * t1, y: s1.a.y + (s1.b.y - s1.a.y) * t1 };
      if (Math.hypot(b.x - a.x, b.y - a.y) >= DEDUPE_EPS) {
        subSegs.push({ a, b });
      }
    }
  }

  // Deduplicate undirected edges and classify left/right regions relative to boolean result
  const seenUndirected = new Set<string>();
  const keptEdges: Array<{ a: Pt; b: Pt }> = [];

  for (const seg of subSegs) {
    const ek = edgeKey(seg.a, seg.b);
    if (seenUndirected.has(ek)) continue;
    seenUndirected.add(ek);

    const mx = (seg.a.x + seg.b.x) * 0.5;
    const my = (seg.a.y + seg.b.y) * 0.5;
    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;
    const len = Math.hypot(dx, dy);
    if (len < DEDUPE_EPS) continue;
    // Left normal in standard coords
    const nx = -dy / len;
    const ny = dx / len;
    const probe = Math.min(0.01, Math.max(1e-4, len * 0.05));
    const pLeft: Pt = { x: mx + nx * probe, y: my + ny * probe };
    const pRight: Pt = { x: mx - nx * probe, y: my - ny * probe };

    const leftIn = evalBooleanMembership(op, shapes.map((loops) => insideShape(pLeft, loops)));
    const rightIn = evalBooleanMembership(op, shapes.map((loops) => insideShape(pRight, loops)));

    if (leftIn && !rightIn) {
      keptEdges.push({ a: seg.a, b: seg.b });
    } else if (rightIn && !leftIn) {
      keptEdges.push({ a: seg.b, b: seg.a });
    }
  }

  // Build adjacency map and trace closed loops (leftmost turn keeps interior on the left)
  const outgoing = new Map<string, number[]>();
  const edgeUsed = new Uint8Array(keptEdges.length);
  keptEdges.forEach((e, idx) => {
    const k = snapKey(e.a);
    const list = outgoing.get(k);
    if (list) list.push(idx);
    else outgoing.set(k, [idx]);
  });

  const rawLoops: Pt[][] = [];
  for (let startIdx = 0; startIdx < keptEdges.length; startIdx++) {
    if (edgeUsed[startIdx]) continue;
    const loop: Pt[] = [];
    let curIdx = startIdx;
    let guard = 0;
    while (curIdx !== -1 && !edgeUsed[curIdx] && guard < keptEdges.length + 5) {
      guard += 1;
      edgeUsed[curIdx] = 1;
      const edge = keptEdges[curIdx];
      loop.push(edge.a);
      const nextList = outgoing.get(snapKey(edge.b)) ?? [];
      const unused = nextList.filter((i) => !edgeUsed[i]);
      if (unused.length === 0) break;
      if (unused.length === 1) {
        curIdx = unused[0];
        continue;
      }
      // Choose edge with sharpest left turn relative to incoming direction
      const inAngle = Math.atan2(edge.b.y - edge.a.y, edge.b.x - edge.a.x);
      let best = unused[0];
      let bestTurn = Infinity;
      for (const cand of unused) {
        const ce = keptEdges[cand];
        const outAngle = Math.atan2(ce.b.y - ce.a.y, ce.b.x - ce.a.x);
        let turn = outAngle - inAngle;
        while (turn <= -Math.PI) turn += Math.PI * 2;
        while (turn > Math.PI) turn -= Math.PI * 2;
        if (turn < bestTurn) {
          bestTurn = turn;
          best = cand;
        }
      }
      curIdx = best;
    }
    const simplified = simplifyLoopPoints(loop);
    if (simplified.length >= 3 && Math.abs(polygonSignedArea(simplified)) > 0.05) {
      rawLoops.push(simplified);
    }
  }

  // Classify loops into outers (positive signed area) and holes (negative signed area)
  const outers = rawLoops.filter((l) => polygonSignedArea(l) > 0);
  const holes = rawLoops.filter((l) => polygonSignedArea(l) < 0);
  if (outers.length === 0 && holes.length === 0) {
    return { strokes: [], outerCount: 0, holeCount: 0 };
  }

  const base = subjects[0];
  const preserve = options.preserveGroup !== false;
  const groupId = options.groupId ?? `bool_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const mkId = options.idFactory ?? (() => `${base.id}_b_${Math.random().toString(36).slice(2, 8)}`);

  const results: VectorStroke[] = [];
  const usedHoles = new Set<number>();

  for (let oi = 0; oi < outers.length; oi++) {
    const outer = outers[oi];
    const outerAnchors = ptsToAnchors(outer, base.baseWidth);
    const attachedHoles: VectorAnchor[][] = [];
    holes.forEach((h, hi) => {
      if (usedHoles.has(hi)) return;
      if (windingOf(h[0], outer) !== 0) {
        usedHoles.add(hi);
        attachedHoles.push(ptsToAnchors(h, base.baseWidth));
      }
    });
    results.push({
      id: mkId(),
      layerId: base.layerId,
      color: base.color,
      opacity: base.opacity,
      baseWidth: base.baseWidth,
      anchors: outerAnchors,
      bounds: computeStrokeBounds(outerAnchors, base.baseWidth),
      closed: true,
      createdAt: Date.now(),
      fillColor: base.fillColor ?? base.color,
      ...(attachedHoles.length > 0 ? { holes: attachedHoles } : {}),
      ...(preserve && oi === 0 ? { booleanGroup: { groupId, op, sources: subjects.map((s) => ({ ...s })) } } : {}),
    });
  }

  return { strokes: results, outerCount: outers.length, holeCount: holes.length };
}
