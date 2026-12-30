import {
  VectorAnchor,
  VectorBoundingBox,
  VectorBrushSnapshot,
  VectorStroke,
  VectorTaperPreset,
} from './vector-types';
import { Point2D } from '../ruler/ruler-math';

/**
 * Computes Axis-Aligned Bounding Box for vector anchors
 */
export function computeStrokeBounds(anchors: VectorAnchor[], padding: number = 10,
  style?: Pick<VectorStroke, 'lineJoin' | 'lineCap' | 'miterLimit'>): VectorBoundingBox {
  if (anchors.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const reach = Math.max(style?.lineCap === 'square' ? Math.SQRT2 : 1,
    style?.lineJoin === 'miter' ? style.miterLimit && style.miterLimit > 0 ? style.miterLimit : 4 : 1);
  for (const a of anchors) {
    const r = Math.max(0.25, a.width || padding) * reach / 2 + 2;
    minX = Math.min(minX, a.x - r, (a.cp1x ?? a.x) - r, (a.cp2x ?? a.x) - r);
    minY = Math.min(minY, a.y - r, (a.cp1y ?? a.y) - r, (a.cp2y ?? a.y) - r);
    maxX = Math.max(maxX, a.x + r, (a.cp1x ?? a.x) + r, (a.cp2x ?? a.x) + r);
    maxY = Math.max(maxY, a.y + r, (a.cp1y ?? a.y) + r, (a.cp2y ?? a.y) + r);
  }

  return {
    minX: Math.floor(minX),
    minY: Math.floor(minY),
    maxX: Math.ceil(maxX),
    maxY: Math.ceil(maxY),
  };
}

/**
 * Ramer–Douglas–Peucker over (x, y, stroke width): a point survives if dropping it would move
 * the line, or change its thickness, by more than epsilon. Width is a dimension so that pressure
 * swells on a straight run are kept as well as bends.
 */
function simplifyStrokePoints(
  pts: Array<{ x: number; y: number; pressure: number }>,
  baseWidth: number,
  epsilon: number
): number[] {
  if (pts.length <= 2) return pts.map((_, i) => i);

  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    const ax = pts[a].x;
    const ay = pts[a].y;
    const az = pts[a].pressure * baseWidth;
    const dx = pts[b].x - ax;
    const dy = pts[b].y - ay;
    const dz = pts[b].pressure * baseWidth - az;
    const lenSq = dx * dx + dy * dy + dz * dz;

    let worst = -1;
    let worstDistSq = epsilon * epsilon;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i].x - ax;
      const py = pts[i].y - ay;
      const pz = pts[i].pressure * baseWidth - az;
      // Closest point on the chord a→b (clamped, so closed loops with a == b still work)
      const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / lenSq)) : 0;
      const ex = px - t * dx;
      const ey = py - t * dy;
      const ez = pz - t * dz;
      const distSq = ex * ex + ey * ey + ez * ez;
      if (distSq > worstDistSq) {
        worstDistSq = distSq;
        worst = i;
      }
    }

    if (worst !== -1) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }

  const indices: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i] === 1) indices.push(i);
  }
  return indices;
}

/**
 * Fits raw pointer/pen points into smooth Cubic Bézier anchors
 */
export function fitPointsToBezier(
  points: Array<{ x: number; y: number; pressure?: number }>,
  baseWidth: number = 4
): VectorAnchor[] {
  if (points.length === 0) return [];
  if (points.length === 1) {
    const p = points[0];
    const pres = p.pressure ?? 0.5;
    return [
      {
        x: p.x,
        y: p.y,
        pressure: pres,
        width: Math.max(0.25, baseWidth * pres),
      },
    ];
  }

  // 1. Simplify points that are too close (< 2.5px) to reduce jitter
  const filtered: Array<{ x: number; y: number; pressure: number }> = [
    { x: points[0].x, y: points[0].y, pressure: points[0].pressure ?? 0.5 },
  ];

  for (let i = 1; i < points.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = points[i];
    const distSq = (curr.x - prev.x) ** 2 + (curr.y - prev.y) ** 2;
    if (distSq >= 6.0 || i === points.length - 1) {
      filtered.push({
        x: curr.x,
        y: curr.y,
        pressure: curr.pressure ?? 0.5,
      });
    }
  }

  // 2. Keep only the points that carry shape: one anchor every 2.5px (what step 1 alone leaves)
  // is hundreds of anchors per stroke, unusable for editing and heavy to sync.
  // shortcut: RDP + neighbour tangents, not a least-squares curve fit; switch to Schneider
  // fitting (as Krita's freehand path does) if strokes need fewer anchors at the same accuracy.
  const epsilon = Math.min(2.5, Math.max(0.75, baseWidth * 0.1));
  const kept = simplifyStrokePoints(filtered, baseWidth, epsilon);

  const n = kept.length;
  const last = filtered.length - 1;
  const anchors: VectorAnchor[] = [];

  for (let i = 0; i < n; i++) {
    const curr = filtered[kept[i]];
    const prev = filtered[kept[Math.max(0, i - 1)]];
    const next = filtered[kept[Math.min(n - 1, i + 1)]];

    // Tangent direction from the drawn points right around the anchor (the sparse neighbours
    // are too far away to tell which way the pen was heading), handle length from each adjacent
    // segment so unevenly spaced anchors do not overshoot on the short side
    const before = filtered[Math.max(0, kept[i] - 2)];
    const after = filtered[Math.min(last, kept[i] + 2)];
    const tx = after.x - before.x;
    const ty = after.y - before.y;
    const tLen = Math.hypot(tx, ty) || 1;
    const inLen = Math.hypot(curr.x - prev.x, curr.y - prev.y) / 3;
    const outLen = Math.hypot(next.x - curr.x, next.y - curr.y) / 3;

    const cp1x = i > 0 ? curr.x - (tx / tLen) * inLen : undefined;
    const cp1y = i > 0 ? curr.y - (ty / tLen) * inLen : undefined;

    const cp2x = i < n - 1 ? curr.x + (tx / tLen) * outLen : undefined;
    const cp2y = i < n - 1 ? curr.y + (ty / tLen) * outLen : undefined;

    const p = curr.pressure;
    const width = Math.max(0.25, baseWidth * p);

    anchors.push({
      x: curr.x,
      y: curr.y,
      cp1x,
      cp1y,
      cp2x,
      cp2y,
      pressure: p,
      width,
    });
  }

  return anchors;
}

/**
 * Samples a Cubic Bézier segment into discrete points for collision testing and rendering
 */
export function sampleBezierSegment(
  p0: Point2D,
  cp1: Point2D,
  cp2: Point2D,
  p1: Point2D,
  steps: number = 10
): Point2D[] {
  const result: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;

    const x = uuu * p0.x + 3 * uu * t * cp1.x + 3 * u * tt * cp2.x + ttt * p1.x;
    const y = uuu * p0.y + 3 * uu * t * cp1.y + 3 * u * tt * cp2.y + ttt * p1.y;
    result.push({ x, y });
  }
  return result;
}

/**
 * Samples an entire VectorStroke into a continuous polyline
 */
function sameEnds(anchors: readonly VectorAnchor[]) {
  const a = anchors[0], b = anchors[anchors.length - 1];
  return anchors.length > 2 && a.x === b.x && a.y === b.y;
}

function completePath(stroke: VectorStroke) {
  const a = stroke.anchors;
  return stroke.closed && a.length > 1 && !sameEnds(a) ? [...a, a[0]] : a;
}

export function sampleVectorStroke(stroke: VectorStroke, stepsPerSegment: number = 12): Point2D[] {
  const anchors = completePath(stroke);
  if (anchors.length === 0) return [];
  if (anchors.length === 1) return [{ x: anchors[0].x, y: anchors[0].y }];

  const samples: Point2D[] = [];

  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];

    const p0 = { x: a0.x, y: a0.y };
    const cp1 = { x: a0.cp2x ?? a0.x, y: a0.cp2y ?? a0.y };
    const cp2 = { x: a1.cp1x ?? a1.x, y: a1.cp1y ?? a1.y };
    const p1 = { x: a1.x, y: a1.y };

    const segSamples = sampleBezierSegment(p0, cp1, cp2, p1, stepsPerSegment);
    if (i > 0) segSamples.shift(); // Avoid duplicate joint points
    samples.push(...segSamples);
  }

  return samples;
}

/**
 * Calculates squared distance from a point to a line segment
 */
export function distancePointToLineSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { distanceSq: number; t: number; projX: number; projY: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    const dSq = (px - x1) ** 2 + (py - y1) ** 2;
    return { distanceSq: dSq, t: 0, projX: x1, projY: y1 };
  }

  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const distanceSq = (px - projX) ** 2 + (py - projY) ** 2;

  return { distanceSq, t, projX, projY };
}

/**
 * Tests if point (px, py) is within radius of vector stroke
 */
export function distancePointToStroke(
  px: number,
  py: number,
  stroke: VectorStroke,
  stepsPerSegment: number = 10
): { minDistance: number; closestIndex: number; samplePoint: Point2D } {
  const samples = sampleVectorStroke(stroke, stepsPerSegment);
  if (samples.length === 0) {
    return { minDistance: Infinity, closestIndex: -1, samplePoint: { x: 0, y: 0 } };
  }
  if (samples.length === 1) {
    const samplePoint = samples[0];
    return { minDistance: Math.hypot(px - samplePoint.x, py - samplePoint.y), closestIndex: 0, samplePoint };
  }

  let minDistanceSq = Infinity;
  let closestIndex = 0;
  let samplePoint = samples[0];

  for (let i = 0; i < samples.length - 1; i++) {
    const p1 = samples[i];
    const p2 = samples[i + 1];
    const { distanceSq, projX, projY } = distancePointToLineSegment(px, py, p1.x, p1.y, p2.x, p2.y);
    if (distanceSq < minDistanceSq) {
      minDistanceSq = distanceSq;
      closestIndex = i;
      samplePoint = { x: projX, y: projY };
    }
  }

  return {
    minDistance: Math.sqrt(minDistanceSq),
    closestIndex,
    samplePoint,
  };
}

/**
 * Checks whether 2 line segments (p1-p2 and p3-p4) intersect
 */
export function lineSegmentsIntersect(
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  p4: Point2D
): { intersects: boolean; x?: number; y?: number; t1?: number; t2?: number } {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return { intersects: false };

  const t1 = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const t2 = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;

  if (t1 >= 0 && t1 <= 1 && t2 >= 0 && t2 <= 1) {
    return {
      intersects: true,
      x: p1.x + t1 * (p2.x - p1.x),
      y: p1.y + t1 * (p2.y - p1.y),
      t1,
      t2,
    };
  }

  return { intersects: false };
}

/**
 * Finds all intersection points between two vector strokes
 */
export function findIntersectionsBetweenStrokes(
  strokeA: VectorStroke,
  strokeB: VectorStroke
): Array<{ x: number; y: number; sampleIdxA: number; sampleIdxB: number }> {
  const samplesA = sampleVectorStroke(strokeA, 10);
  const samplesB = sampleVectorStroke(strokeB, 10);
  const results: Array<{ x: number; y: number; sampleIdxA: number; sampleIdxB: number }> = [];

  for (let i = 0; i < samplesA.length - 1; i++) {
    for (let j = 0; j < samplesB.length - 1; j++) {
      const hit = lineSegmentsIntersect(samplesA[i], samplesA[i + 1], samplesB[j], samplesB[j + 1]);
      if (hit.intersects && hit.x !== undefined && hit.y !== undefined) {
        results.push({
          x: hit.x,
          y: hit.y,
          sampleIdxA: i,
          sampleIdxB: j,
        });
      }
    }
  }

  return results;
}

/**
 * Vector Eraser: Mode 1 - Erase Entire Stroke
 * Tests if eraser touch circle hits any part of the stroke
 */
export function hitTestVectorStroke(
  stroke: VectorStroke,
  eraserX: number,
  eraserY: number,
  eraserRadius: number
): boolean {
  const { minDistance } = distancePointToStroke(eraserX, eraserY, stroke);
  const threshold = eraserRadius + Math.max(0.5, stroke.baseWidth / 2);
  return minDistance <= threshold;
}

type CubicBezier = [Point2D, Point2D, Point2D, Point2D];

function splitBezierCurve([p0, p1, p2, p3]: CubicBezier, t: number): [CubicBezier, CubicBezier] {
  const lerp = (a: Point2D, b: Point2D): Point2D => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const a = lerp(p0, p1);
  const b = lerp(p1, p2);
  const c = lerp(p2, p3);
  const d = lerp(a, b);
  const e = lerp(b, c);
  const midpoint = lerp(d, e);
  return [[p0, a, d, midpoint], [midpoint, e, c, p3]];
}

/** Remove the part of a stroke within the eraser circle, allowing for its base line width. */
export function eraseStrokePartial(
  stroke: VectorStroke,
  eraserX: number,
  eraserY: number,
  eraserRadius: number
): VectorStroke[] {
  const { baseWidth } = stroke;
  const anchors = completePath(stroke);
  const radius = eraserRadius + baseWidth / 2;
  if (anchors.length === 0 || radius < 0) return [stroke];
  const radiusSq = radius ** 2;
  const distanceSq = ({ x, y }: Point2D) => (x - eraserX) ** 2 + (y - eraserY) ** 2;
  if (anchors.length === 1) return distanceSq(anchors[0]) <= radiusSq ? [] : [stroke];

  const pieces: VectorAnchor[][] = [];
  let piece: VectorAnchor[] = [];
  let removed = false;

  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1];
    const b = anchors[i];
    const curve: CubicBezier = [a, { x: a.cp2x ?? a.x, y: a.cp2y ?? a.y }, { x: b.cp1x ?? b.x, y: b.cp1y ?? b.y }, b];
    const outside: Array<[number, number]> = [];
    const sample = (segment: CubicBezier, start: number, end: number) => {
      // The control polygon bounds the curve. Only subdivide where it straddles the circle.
      if (segment.every((point) => distanceSq(point) <= radiusSq)) return;
      const xs = segment.map((point) => point.x);
      const ys = segment.map((point) => point.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const dx = Math.max(0, minX - eraserX, eraserX - maxX);
      const dy = Math.max(0, minY - eraserY, eraserY - maxY);
      if (dx ** 2 + dy ** 2 < radiusSq) {
        const [left, right] = splitBezierCurve(segment, 0.5);
        if (Math.max(maxX - minX, maxY - minY) > 1 / 1024 && end - start > 2 ** -32) {
          const mid = (start + end) / 2;
          sample(left, start, mid);
          sample(right, mid, end);
          return;
        }
        // Keep the cut endpoints outside the circle so a stationary eraser doesn't recut them.
        if (Math.min(distanceSq(segment[0]), distanceSq(right[0]), distanceSq(segment[3])) < radiusSq) return;
      }

      const last = outside[outside.length - 1];
      if (last?.[1] === start) last[1] = end;
      else outside.push([start, end]);
    };
    sample(curve, 0, 1);

    if (outside.length !== 1 || outside[0][0] !== 0 || outside[0][1] !== 1) removed = true;
    if (outside[0]?.[0] !== 0 && piece.length) {
      pieces.push(piece);
      piece = [];
    }

    const styleAt = (t: number) => ({ pressure: a.pressure + (b.pressure - a.pressure) * t, width: a.width + (b.width - a.width) * t });
    for (const [start, end] of outside) {
      const head = end === 1 ? curve : splitBezierCurve(curve, end)[0];
      const [p0, p1, p2, p3] = start === 0 ? head : splitBezierCurve(head, start / end)[1];
      const outgoing = { cp2x: p1.x, cp2y: p1.y };
      if (piece.length) Object.assign(piece[piece.length - 1], outgoing);
      else piece.push({ x: p0.x, y: p0.y, ...styleAt(start), ...outgoing });
      piece.push({ x: p3.x, y: p3.y, ...styleAt(end), cp1x: p2.x, cp1y: p2.y });
      if (end < 1) {
        pieces.push(piece);
        piece = [];
      }
    }
  }

  if (!removed) return [stroke];
  if (piece.length) pieces.push(piece);
  if (stroke.closed && pieces.length > 1) {
    const first = pieces[0];
    const last = pieces[pieces.length - 1];
    const end = last[last.length - 1];
    if (end.x === first[0].x && end.y === first[0].y) {
      end.cp2x = first[0].cp2x;
      end.cp2y = first[0].cp2y;
      pieces[0] = last.concat(first.slice(1));
      pieces.pop();
    }
  }

  const editId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return pieces.map((anchors, index) => ({
    ...stroke,
    id: `vec_part_${editId}_${index}`,
    anchors,
    closed: false,
    bounds: computeStrokeBounds(anchors, baseWidth),
  }));
}

/** Steps per Bézier segment when looking for crossings; lines are cut at the exact crossing on that polyline. */
const INTERSECT_STEPS = 24;

/** A stroke as a polyline whose points carry their curve parameter u = segment index + t. */
function sampleStrokeParams(stroke: VectorStroke, steps: number): Array<Point2D & { u: number }> {
  const anchors = completePath(stroke);
  const out: Array<Point2D & { u: number }> = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const pts = sampleBezierSegment(a, { x: a.cp2x ?? a.x, y: a.cp2y ?? a.y }, { x: b.cp1x ?? b.x, y: b.cp1y ?? b.y }, b, steps);
    for (let k = i > 0 ? 1 : 0; k <= steps; k++) out.push({ ...pts[k], u: i + k / steps });
  }
  return out;
}

/** The anchors of a stroke between curve parameters u0 < u1, split exactly, widths and pressure interpolated. */
function sliceStrokeAnchors(anchors: VectorAnchor[], u0: number, u1: number): VectorAnchor[] {
  const out: VectorAnchor[] = [];
  const last = anchors.length - 1;
  for (let i = Math.max(0, Math.floor(u0)); i < Math.min(last, Math.ceil(u1)); i++) {
    const start = Math.max(0, u0 - i);
    const end = Math.min(1, u1 - i);
    if (end - start <= 1e-9) continue;
    const a = anchors[i];
    const b = anchors[i + 1];
    const curve: CubicBezier = [a, { x: a.cp2x ?? a.x, y: a.cp2y ?? a.y }, { x: b.cp1x ?? b.x, y: b.cp1y ?? b.y }, b];
    const head = end === 1 ? curve : splitBezierCurve(curve, end)[0];
    const [p0, p1, p2, p3] = start === 0 ? head : splitBezierCurve(head, start / end)[1];
    const styleAt = (t: number) => ({ pressure: a.pressure + (b.pressure - a.pressure) * t, width: a.width + (b.width - a.width) * t });
    const outgoing = { cp2x: p1.x, cp2y: p1.y };
    if (out.length) Object.assign(out[out.length - 1], outgoing);
    else out.push({ x: p0.x, y: p0.y, ...(start === 0 ? { cp1x: a.cp1x, cp1y: a.cp1y } : {}), ...styleAt(start), ...outgoing });
    out.push({ x: p3.x, y: p3.y, ...styleAt(end), cp1x: p2.x, cp1y: p2.y });
  }
  if (out.length && Math.abs(u1 - last) < 1e-9) {
    out[out.length - 1].cp2x = anchors[last].cp2x;
    out[out.length - 1].cp2y = anchors[last].cp2y;
  }
  return out;
}

/** Where other strokes cross the target, as curve parameters of the target, sorted. */
export function strokeCrossingParams(target: VectorStroke, others: readonly VectorStroke[]): number[] {
  const a = sampleStrokeParams(target, INTERSECT_STEPS);
  const params: number[] = [];
  for (const other of others) {
    if (other.id === target.id || other.anchors.length < 2) continue;
    const b = sampleStrokeParams(other, INTERSECT_STEPS);
    for (let i = 0; i < a.length - 1; i++) {
      const minX = Math.min(a[i].x, a[i + 1].x);
      const maxX = Math.max(a[i].x, a[i + 1].x);
      const minY = Math.min(a[i].y, a[i + 1].y);
      const maxY = Math.max(a[i].y, a[i + 1].y);
      for (let j = 0; j < b.length - 1; j++) {
        if (Math.max(b[j].x, b[j + 1].x) < minX || Math.min(b[j].x, b[j + 1].x) > maxX
          || Math.max(b[j].y, b[j + 1].y) < minY || Math.min(b[j].y, b[j + 1].y) > maxY) continue;
        const hit = lineSegmentsIntersect(a[i], a[i + 1], b[j], b[j + 1]);
        if (hit.intersects && hit.t1 !== undefined) params.push(a[i].u + (a[i + 1].u - a[i].u) * hit.t1);
      }
    }
  }
  params.sort((x, y) => x - y);
  // One crossing can be found twice where it falls on a shared sample point.
  return params.filter((u, i) => i === 0 || u - params[i - 1] > 1e-6);
}

/**
 * Vector Eraser: Mode 2 - Erase Up To Intersection (交點消除)
 * Deletes the part of the stroke the eraser touched, between the nearest crossings with other
 * strokes on either side. The rest stays one piece on each side, cut exactly at the crossing,
 * with its curve, taper and pressure kept. A stroke that crosses nothing is deleted whole.
 */
export function eraseStrokeToIntersection(
  targetStroke: VectorStroke,
  otherStrokes: VectorStroke[],
  eraserX: number,
  eraserY: number,
  eraserRadius: number
): VectorStroke[] {
  if (!hitTestVectorStroke(targetStroke, eraserX, eraserY, eraserRadius)) return [targetStroke];
  const anchors = completePath(targetStroke);
  const last = anchors.length - 1;
  if (last < 1) return [];

  const crossings = strokeCrossingParams(targetStroke, otherStrokes).filter((u) => u > 1e-6 && u < last - 1e-6);
  // No crossings: the whole stroke goes (CSP behaviour).
  if (crossings.length === 0) return [];

  // Curve parameter of the point the eraser touched
  const samples = sampleStrokeParams(targetStroke, INTERSECT_STEPS);
  let touch = 0;
  let best = Infinity;
  for (let i = 0; i < samples.length - 1; i++) {
    const p = samples[i];
    const q = samples[i + 1];
    const { distanceSq, t } = distancePointToLineSegment(eraserX, eraserY, p.x, p.y, q.x, q.y);
    if (distanceSq < best) {
      best = distanceSq;
      touch = p.u + (q.u - p.u) * t;
    }
  }

  const before = crossings.filter((u) => u <= touch);
  const after = crossings.filter((u) => u > touch);
  const pieces: VectorAnchor[][] = [];
  if (targetStroke.closed) {
    // A loop: the touched run may wrap through the start, and what's left is one piece.
    const from = after.length ? after[0] : crossings[0];
    const to = before.length ? before[before.length - 1] : crossings[crossings.length - 1];
    if (from < to) pieces.push(sliceStrokeAnchors(anchors, from, to));
    else if (from > to) {
      const tail = sliceStrokeAnchors(anchors, from, last);
      const head = sliceStrokeAnchors(anchors, 0, to);
      if (tail.length && head.length) {
        tail[tail.length - 1].cp2x = head[0].cp2x;
        tail[tail.length - 1].cp2y = head[0].cp2y;
        pieces.push(tail.concat(head.slice(1)));
      }
    }
  } else {
    if (before.length) pieces.push(sliceStrokeAnchors(anchors, 0, before[before.length - 1]));
    if (after.length) pieces.push(sliceStrokeAnchors(anchors, after[0], last));
  }

  const editId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return pieces
    .filter((piece) => piece.length >= 2)
    .map((piece, index) => ({
      ...targetStroke,
      id: `vec_part_${editId}_${index}`,
      anchors: piece,
      closed: false,
      bounds: computeStrokeBounds(piece, targetStroke.baseWidth),
    }));
}

/**
 * Vector Reshape / Pinch Tool (修線工具 - 捏線與節點重調)
 * Deforms anchors and Bézier control handles smoothly within brush radius towards drag vector
 */
export function pinchVectorStroke(
  stroke: VectorStroke,
  pinchCenter: { x: number; y: number },
  dragDelta: { x: number; y: number },
  brushRadius: number = 40
): VectorStroke {
  let anyModified = false;
  const updatedAnchors: VectorAnchor[] = stroke.anchors.map((anchor) => {
    const dist = Math.hypot(anchor.x - pinchCenter.x, anchor.y - pinchCenter.y);
    if (dist >= brushRadius) {
      return { ...anchor };
    }

    anyModified = true;
    // Smooth cosine bell falloff: (1 - (dist / R)^2)^2
    const t = 1 - dist / brushRadius;
    const falloff = t * t * (3 - 2 * t); // smoothstep

    const dx = dragDelta.x * falloff;
    const dy = dragDelta.y * falloff;

    return {
      ...anchor,
      x: anchor.x + dx,
      y: anchor.y + dy,
      cp1x: anchor.cp1x !== undefined ? anchor.cp1x + dx : undefined,
      cp1y: anchor.cp1y !== undefined ? anchor.cp1y + dy : undefined,
      cp2x: anchor.cp2x !== undefined ? anchor.cp2x + dx : undefined,
      cp2y: anchor.cp2y !== undefined ? anchor.cp2y + dy : undefined,
    };
  });

  if (!anyModified) return stroke;

  return {
    ...stroke,
    anchors: updatedAnchors,
    bounds: computeStrokeBounds(updatedAnchors, stroke.baseWidth, stroke),
  };
}

/**
 * Vector Line Width Adjustment Tool (線寬調整工具 - 加粗 / 變細)
 * Adjusts anchor stroke width within brush radius
 */
export function adjustVectorStrokeWidth(
  stroke: VectorStroke,
  brushCenter: { x: number; y: number },
  brushRadius: number = 32,
  deltaWidth: number = 2.0 // positive for thicken, negative for thin
): VectorStroke {
  let anyModified = false;
  const updatedAnchors: VectorAnchor[] = stroke.anchors.map((anchor) => {
    const dist = Math.hypot(anchor.x - brushCenter.x, anchor.y - brushCenter.y);
    if (dist >= brushRadius) {
      return { ...anchor };
    }

    anyModified = true;
    const falloff = 1 - dist / brushRadius;
    const newWidth = Math.max(0.25, Math.min(128, anchor.width + deltaWidth * falloff));
    const newPressure = Math.min(1, newWidth / Math.max(0.25, stroke.baseWidth));

    return {
      ...anchor,
      width: newWidth,
      pressure: newPressure,
    };
  });

  if (!anyModified) return stroke;

  return {
    ...stroke,
    anchors: updatedAnchors,
    bounds: computeStrokeBounds(updatedAnchors, stroke.baseWidth, stroke),
  };
}

/**
 * Move a specific anchor point or tangent control handle
 */
export function moveVectorAnchor(
  stroke: VectorStroke,
  anchorIndex: number,
  newPos: { x: number; y: number },
  handle: 'anchor' | 'cp1' | 'cp2' = 'anchor'
): VectorStroke {
  if (anchorIndex < 0 || anchorIndex >= stroke.anchors.length) return stroke;

  const anchors = [...stroke.anchors];
  const target = { ...anchors[anchorIndex] };

  if (handle === 'anchor') {
    const dx = newPos.x - target.x;
    const dy = newPos.y - target.y;
    target.x = newPos.x;
    target.y = newPos.y;
    if (target.cp1x !== undefined) target.cp1x += dx;
    if (target.cp1y !== undefined) target.cp1y += dy;
    if (target.cp2x !== undefined) target.cp2x += dx;
    if (target.cp2y !== undefined) target.cp2y += dy;
  } else if (handle === 'cp1') {
    target.cp1x = newPos.x;
    target.cp1y = newPos.y;
  } else if (handle === 'cp2') {
    target.cp2x = newPos.x;
    target.cp2y = newPos.y;
  }

  if (stroke.closed && sameEnds(anchors) && (anchorIndex === 0 || anchorIndex === anchors.length - 1)) {
    const other = anchors.length - 1 - anchorIndex;
    anchors[other] = handle === 'anchor'
      ? shiftAnchor(anchors[other], target.x - anchors[anchorIndex].x, target.y - anchors[anchorIndex].y)
      : { ...anchors[other], [handle + 'x']: newPos.x, [handle + 'y']: newPos.y };
  }
  anchors[anchorIndex] = target;

  return {
    ...stroke,
    anchors,
    bounds: computeStrokeBounds(anchors, stroke.baseWidth, stroke),
  };
}

/**
 * The whole line as one shape, filled once: pieces painted one by one would darken a see-through
 * line wherever they overlap. Every part is wound the same way, so overlaps count once.
 */
function fillStrokeShape(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, anchors: VectorAnchor[]) {
  const xs: number[] = [];
  const ys: number[] = [];
  const radii: number[] = [];
  const add = (x: number, y: number, width: number) => {
    const last = xs.length - 1;
    if (last >= 0 && Math.hypot(x - xs[last], y - ys[last]) < 0.05) return;
    xs.push(x);
    ys.push(y);
    radii.push(Math.max(0.25, width) / 2);
  };
  add(anchors[0].x, anchors[0].y, anchors[0].width);
  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];
    const cp1 = { x: a0.cp2x ?? a0.x, y: a0.cp2y ?? a0.y };
    const cp2 = { x: a1.cp1x ?? a1.x, y: a1.cp1y ?? a1.y };
    const length = Math.hypot(cp1.x - a0.x, cp1.y - a0.y) + Math.hypot(cp2.x - cp1.x, cp2.y - cp1.y) +
      Math.hypot(a1.x - cp2.x, a1.y - cp2.y);
    const steps = Math.min(256, Math.max(2, Math.ceil(length / 3)));
    const points = sampleBezierSegment(a0, cp1, cp2, a1, steps);
    for (let k = 1; k <= steps; k++) add(points[k].x, points[k].y, a0.width + (a1.width - a0.width) * (k / steps));
  }

  ctx.beginPath();
  const disc = (k: number) => {
    ctx.moveTo(xs[k] + radii[k], ys[k]);
    ctx.arc(xs[k], ys[k], radii[k], 0, Math.PI * 2);
  };
  // Both edges of the line, from one round spot (an end, a sharp bend or a sudden swell) to the next
  let left: number[] = [];
  let right: number[] = [];
  const edge = (k: number, nx: number, ny: number) => {
    left.push(xs[k] - nx * radii[k], ys[k] - ny * radii[k]);
    right.push(xs[k] + nx * radii[k], ys[k] + ny * radii[k]);
  };
  const close = () => {
    ctx.moveTo(left[0], left[1]);
    for (let k = 2; k < left.length; k += 2) ctx.lineTo(left[k], left[k + 1]);
    for (let k = right.length - 2; k >= 0; k -= 2) ctx.lineTo(right[k], right[k + 1]);
    ctx.closePath();
    left = [];
    right = [];
  };
  const last = xs.length - 1;
  const closed = sameEnds(anchors);
  // Offset edges meet at the intersection of the two tangent lines. Fill once
  // so translucent variable-width joins do not accumulate extra opacity.
  const join = (k: number, nx: number, ny: number, mx: number, my: number) => {
    if (ctx.lineJoin === 'round') return disc(k);
    const sign = nx * my - ny * mx > 0 ? -1 : 1;
    const r = radii[k] * sign, d = 1 + nx * mx + ny * my;
    const tip = ctx.lineJoin === 'miter' && d > 0 && 2 <= d * ctx.miterLimit ** 2;
    const x = xs[k], y = ys[k];
    ctx.moveTo(x, y);
    // Keep the winding of all patches consistent with the body of the stroke.
    if (sign > 0) { [nx, mx] = [mx, nx]; [ny, my] = [my, ny]; }
    ctx.lineTo(x + nx * r, y + ny * r);
    if (tip) ctx.lineTo(x + (nx + mx) * r / d, y + (ny + my) * r / d);
    ctx.lineTo(x + mx * r, y + my * r);
    ctx.closePath();
  };
  if (last > 0 && !closed) for (const k of [0, last]) {
    if (ctx.lineCap === 'round') disc(k);
    if (ctx.lineCap === 'square') {
      const j = k ? k - 1 : 1, dx = xs[k] - xs[j], dy = ys[k] - ys[j];
      const t = radii[k] / Math.hypot(dx, dy);
      xs[k] += dx * t; ys[k] += dy * t;
    }
  }
  if (!last) disc(0);
  let nx = 0;
  let ny = 0;
  let span = 0;
  for (let k = 0; k < last; k++) {
    const nextSpan = Math.hypot(xs[k + 1] - xs[k], ys[k + 1] - ys[k]);
    const mx = -(ys[k + 1] - ys[k]) / nextSpan;
    const my = (xs[k + 1] - xs[k]) / nextSpan;
    if (k > 0) {
      const turn = Math.abs(Math.atan2(nx * my - ny * mx, nx * mx + ny * my));
      const swell = Math.max(Math.abs(radii[k] - radii[k - 1]) / span, Math.abs(radii[k + 1] - radii[k]) / nextSpan);
      if (turn < 0.5 && swell + radii[k] * turn / Math.min(span, nextSpan) < 0.6) {
        const size = Math.hypot(nx + mx, ny + my);
        edge(k, (nx + mx) / size, (ny + my) / size);
      } else {
        // The inner edge would fold back over itself here: end this piece and round the spot
        edge(k, nx, ny);
        close();
        join(k, nx, ny, mx, my);
        edge(k, mx, my);
      }
    } else edge(0, mx, my);
    nx = mx;
    ny = my;
    span = nextSpan;
  }
  if (last > 0) {
    edge(last, nx, ny);
    close();
    if (closed) {
      const d = Math.hypot(xs[1] - xs[0], ys[1] - ys[0]);
      join(0, nx, ny, -(ys[1] - ys[0]) / d, (xs[1] - xs[0]) / d);
    }
  }
  ctx.fill();
}

/**
 * High-quality 2D vector rasterization of Cubic Bézier strokes onto a CanvasRenderingContext2D.
 * `area` (in the stroke's coordinates): only these pixels are wanted, pieces that miss them are skipped.
 */
export function renderVectorStrokeToCanvas(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  stroke: VectorStroke,
  area?: { x: number; y: number; w: number; h: number }
) {
  const { color, opacity } = stroke;
  const anchors = completePath(stroke);
  if (anchors.length === 0) return;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.globalAlpha = opacity;
  ctx.lineCap = stroke.lineCap ?? 'round';
  ctx.lineJoin = stroke.lineJoin ?? 'round';
  ctx.miterLimit = stroke.miterLimit && stroke.miterLimit > 0 ? stroke.miterLimit : 4;

  if (stroke.closed && (stroke.fillColor || (stroke.holes && stroke.holes.length > 0))) {
    ctx.save();
    ctx.fillStyle = stroke.fillColor ?? color;
    ctx.beginPath();
    traceAnchorLoopOnCanvas(ctx, anchors);
    if (stroke.holes) {
      for (const hole of stroke.holes) traceAnchorLoopOnCanvas(ctx, hole);
    }
    ctx.fill('evenodd');
    ctx.restore();
    if (stroke.fillColor && stroke.baseWidth <= 0.25) {
      ctx.restore();
      return;
    }
  }

  if (anchors.length === 1) {
    const a = anchors[0];
    ctx.beginPath();
    ctx.arc(a.x, a.y, Math.max(0.25, a.width) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Keep adjacent cubics in a single subpath so the join also covers the seam.
  if (anchors.every(a => a.width === anchors[0].width)) {
    ctx.lineWidth = Math.max(0.25, anchors[0].width);
    ctx.beginPath();
    ctx.moveTo(anchors[0].x, anchors[0].y);
    for (let i = 1; i < anchors.length; i++) {
      const a = anchors[i - 1], b = anchors[i];
      ctx.bezierCurveTo(a.cp2x ?? a.x, a.cp2y ?? a.y, b.cp1x ?? b.x, b.cp1y ?? b.y, b.x, b.y);
    }
    if (sameEnds(anchors)) ctx.closePath();
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (opacity < 1 || ctx.lineJoin !== 'round' || ctx.lineCap !== 'round') {
    fillStrokeShape(ctx, anchors);
    ctx.restore();
    return;
  }

  const misses = (minX: number, minY: number, maxX: number, maxY: number, width: number) => {
    if (!area) return false;
    const r = Math.max(0.25, width) / 2 + 2; // and the anti-aliased edge
    return maxX + r < area.x || minX - r > area.x + area.w || maxY + r < area.y || minY - r > area.y + area.h;
  };

  // Draw segment by segment with variable stroke widths
  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];

    const cp1x = a0.cp2x ?? a0.x;
    const cp1y = a0.cp2y ?? a0.y;
    const cp2x = a1.cp1x ?? a1.x;
    const cp2y = a1.cp1y ?? a1.y;

    if (misses(Math.min(a0.x, cp1x, cp2x, a1.x), Math.min(a0.y, cp1y, cp2y, a1.y),
      Math.max(a0.x, cp1x, cp2x, a1.x), Math.max(a0.y, cp1y, cp2y, a1.y), Math.max(a0.width, a1.width))) continue;

    const widthDelta = a1.width - a0.width;
    if (Math.abs(widthDelta) < 0.75) {
      ctx.lineWidth = Math.max(0.25, (a0.width + a1.width) / 2);
      ctx.beginPath();
      ctx.moveTo(a0.x, a0.y);
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, a1.x, a1.y);
      ctx.stroke();
      continue;
    }

    // The width changes along this segment. Anchors are sparse now, so one flat width per
    // segment would turn a taper into visible steps: draw it in short pieces instead.
    const approxLength =
      Math.hypot(cp1x - a0.x, cp1y - a0.y) +
      Math.hypot(cp2x - cp1x, cp2y - cp1y) +
      Math.hypot(a1.x - cp2x, a1.y - cp2y);
    const steps = Math.min(256, Math.max(2, Math.ceil(approxLength / 3)));
    const pieces = sampleBezierSegment(
      { x: a0.x, y: a0.y },
      { x: cp1x, y: cp1y },
      { x: cp2x, y: cp2y },
      { x: a1.x, y: a1.y },
      steps
    );
    for (let k = 0; k < steps; k++) {
      const p = pieces[k], q = pieces[k + 1];
      if (misses(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y), Math.max(a0.width, a1.width))) continue;
      ctx.lineWidth = Math.max(0.25, a0.width + widthDelta * ((k + 0.5) / steps));
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }
  }

  ctx.restore();
}


// ── Simplify (線條簡化) and Connect lines (自動接線) ─────────────────────────────────────────────

export type VectorSimplifyStrength = 'low' | 'medium' | 'high';

/** Interior anchors whose handles turn by more than this are corners: never merged away */
export const VECTOR_CORNER_ANGLE_DEG = 28;
/**
 * ...or where the line itself turns this much between the neighbouring anchors (a freehand tip
 * gets smooth handles from the pen, but it is still a corner of the drawing)
 */
export const VECTOR_CORNER_CHORD_DEG = 65;

/**
 * How far (canvas px) a simplified line may move from the original: about a fifth of the line
 * width (0.8–3 px), scaled by the strength.
 */
export function vectorSimplifyTolerance(baseWidth: number, strength: VectorSimplifyStrength = 'medium'): number {
  const base = Math.max(0.8, Math.min(3, (Number(baseWidth) || 4) * 0.2));
  return base * (strength === 'low' ? 0.6 : strength === 'high' ? 1.8 : 1);
}

export interface SimplifyVectorOptions {
  /** Max distance (canvas px) between the new line and the original */
  tolerance: number;
  /** Max change of the drawn width (px) anywhere along it: pressure swells are kept */
  widthTolerance?: number;
  cornerAngleDeg?: number;
  /** Stop as soon as this few anchors are left (least visible ones go first) */
  maxAnchors?: number;
}

interface WSample { x: number; y: number; w: number }

const bezierAt = (p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D => {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
};

const segmentOf = (a0: VectorAnchor, a1: VectorAnchor): [Point2D, Point2D, Point2D, Point2D] => [
  { x: a0.x, y: a0.y },
  { x: a0.cp2x ?? a0.x, y: a0.cp2y ?? a0.y },
  { x: a1.cp1x ?? a1.x, y: a1.cp1y ?? a1.y },
  { x: a1.x, y: a1.y },
];

/** The anchor turns (its two handles are not opposite) or lacks a handle in the middle of a line */
export function isVectorCorner(anchors: VectorAnchor[], i: number, cornerAngleDeg = VECTOR_CORNER_ANGLE_DEG): boolean {
  const a = anchors[i];
  if (i === 0 || i === anchors.length - 1) return true;
  {
    const p = anchors[i - 1];
    const n = anchors[i + 1];
    const ax = a.x - p.x;
    const ay = a.y - p.y;
    const bx = n.x - a.x;
    const by = n.y - a.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la > 1e-6 && lb > 1e-6) {
      const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))) * (180 / Math.PI);
      if (turn > Math.max(cornerAngleDeg, VECTOR_CORNER_CHORD_DEG)) return true;
    }
  }
  if (a.cp1x === undefined || a.cp1y === undefined || a.cp2x === undefined || a.cp2y === undefined) return true;
  const inX = a.x - a.cp1x;
  const inY = a.y - a.cp1y;
  const outX = a.cp2x - a.x;
  const outY = a.cp2y - a.y;
  const li = Math.hypot(inX, inY);
  const lo = Math.hypot(outX, outY);
  if (li < 1e-6 || lo < 1e-6) {
    // A zero handle: the direction comes from the neighbouring anchors
    const p = anchors[i - 1];
    const n = anchors[i + 1];
    const ax = a.x - p.x;
    const ay = a.y - p.y;
    const bx = n.x - a.x;
    const by = n.y - a.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) return false;
    const cos = (ax * bx + ay * by) / (la * lb);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * (180 / Math.PI) > cornerAngleDeg;
  }
  const cos = (inX * outX + inY * outY) / (li * lo);
  return Math.acos(Math.max(-1, Math.min(1, cos))) * (180 / Math.PI) > cornerAngleDeg;
}

/** Dense samples of one original segment with the width drawn there (linear along it, as rendered) */
function sampleSegmentWidths(a0: VectorAnchor, a1: VectorAnchor, steps: number): WSample[] {
  const [p0, p1, p2, p3] = segmentOf(a0, a1);
  const out: WSample[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const p = bezierAt(p0, p1, p2, p3, t);
    out.push({ x: p.x, y: p.y, w: a0.width + (a1.width - a0.width) * t });
  }
  return out;
}

/**
 * One cubic from p0 to p3 through `pts` with fixed end tangents (unit t1 out of p0, unit t2 into
 * p3 pointing back): least-squares handle lengths (Schneider), chord-length parameters.
 */
function fitHandleLengths(pts: WSample[], t1: Point2D, t2: Point2D): { a1: number; a2: number; params: number[] } {
  const n = pts.length;
  const params = [0];
  for (let i = 1; i < n; i++) params.push(params[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = params[n - 1] || 1;
  for (let i = 0; i < n; i++) params[i] /= total;
  const p0 = pts[0];
  const p3 = pts[n - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < n; i++) {
    const u = params[i];
    const v = 1 - u;
    const b0 = v * v * v;
    const b1 = 3 * u * v * v;
    const b2 = 3 * u * u * v;
    const b3 = u * u * u;
    const A1x = t1.x * b1, A1y = t1.y * b1;
    const A2x = t2.x * b2, A2y = t2.y * b2;
    c00 += A1x * A1x + A1y * A1y;
    c01 += A1x * A2x + A1y * A2y;
    c11 += A2x * A2x + A2y * A2y;
    const tx = pts[i].x - (p0.x * (b0 + b1) + p3.x * (b2 + b3));
    const ty = pts[i].y - (p0.y * (b0 + b1) + p3.y * (b2 + b3));
    x0 += A1x * tx + A1y * ty;
    x1 += A2x * tx + A2y * ty;
  }
  const det = c00 * c11 - c01 * c01;
  const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  let a1 = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0;
  let a2 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
  const eps = 1e-6 * Math.max(1, chord);
  if (!(a1 > eps) || !(a2 > eps) || !Number.isFinite(a1) || !Number.isFinite(a2)) a1 = a2 = chord / 3;
  return { a1, a2, params };
}

const unit = (x: number, y: number): Point2D | null => {
  const l = Math.hypot(x, y);
  return l > 1e-9 ? { x: x / l, y: y / l } : null;
};

/** Squared distance from p to the polyline */
function distSqToPolyline(p: Point2D, line: Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const ex = p.x - (a.x + t * dx);
    const ey = p.y - (a.y + t * dy);
    const d = ex * ex + ey * ey;
    if (d < best) best = d;
  }
  return best;
}

interface MergeFit { cp2: Point2D; cp1: Point2D; error: number; widthError: number }

/**
 * Simplify (線條簡化): merges neighbouring Bézier segments while the merged curve stays within
 * `tolerance` of the original and its width within `widthTolerance` of the drawn width, so bends
 * (curvature) and pressure swells keep their anchors. Corners and both ends are never removed; the
 * kept anchors keep their handle directions (smooth joins stay smooth). Returns a new stroke (same
 * id: the caller decides) or the original when nothing could go.
 */
export function simplifyVectorStroke(stroke: VectorStroke, opts: SimplifyVectorOptions): VectorStroke {
  const src = stroke.anchors;
  if (src.length <= 2) return stroke;
  const tol = Math.max(0.05, opts.tolerance);
  const wTol = Math.max(0.05, opts.widthTolerance ?? Math.max(0.5, tol * 0.75));
  const cornerDeg = opts.cornerAngleDeg ?? VECTOR_CORNER_ANGLE_DEG;
  // Original samples per original segment (the reference every merge is measured against)
  const STEPS = opts.maxAnchors === undefined ? 10 : Math.max(3, Math.min(10, Math.round(600 / src.length)));
  const segSamples: WSample[][] = [];
  for (let i = 0; i < src.length - 1; i++) segSamples.push(sampleSegmentWidths(src[i], src[i + 1], STEPS));
  const samplesBetween = (from: number, to: number): WSample[] => {
    const out: WSample[] = [];
    for (let s = from; s < to; s++) {
      const part = segSamples[s];
      for (let k = s === from ? 0 : 1; k < part.length; k++) out.push(part[k]);
    }
    return out;
  };
  const anchors = src.map((a) => ({ ...a }));
  const corner = src.map((_, i) => isVectorCorner(src, i, cornerDeg));
  // A tip the pen split over two close anchors (each turning less than a corner, together more)
  const signedTurn = (i: number) => {
    const p = src[i - 1];
    const a = src[i];
    const n = src[i + 1];
    const ax = a.x - p.x;
    const ay = a.y - p.y;
    const bx = n.x - a.x;
    const by = n.y - a.y;
    return Math.hypot(ax, ay) > 1e-6 && Math.hypot(bx, by) > 1e-6 ? Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * (180 / Math.PI) : 0;
  };
  const near = Math.max(6, (stroke.baseWidth || 4) * 2.5);
  for (let i = 1; i + 2 < src.length; i++) {
    if (Math.hypot(src[i + 1].x - src[i].x, src[i + 1].y - src[i].y) > near) continue;
    const t1 = signedTurn(i);
    const t2 = signedTurn(i + 1);
    if (Math.sign(t1) === Math.sign(t2) && Math.abs(t1 + t2) > VECTOR_CORNER_CHORD_DEG) corner[i] = corner[i + 1] = true;
  }
  // Linked list of the anchors still there
  const prev = src.map((_, i) => i - 1);
  const next = src.map((_, i) => (i + 1 < src.length ? i + 1 : -1));
  const alive = src.map(() => true);

  const tryMerge = (i: number): MergeFit | null => {
    const l = prev[i];
    const r = next[i];
    if (l < 0 || r < 0 || corner[i]) return null;
    const A = anchors[l];
    const B = anchors[r];
    const pts = samplesBetween(l, r);
    if (pts.length < 3) return null;
    const t1 = unit((A.cp2x ?? A.x) - A.x, (A.cp2y ?? A.y) - A.y) ?? unit(pts[1].x - A.x, pts[1].y - A.y);
    const t2 = unit((B.cp1x ?? B.x) - B.x, (B.cp1y ?? B.y) - B.y) ?? unit(pts[pts.length - 2].x - B.x, pts[pts.length - 2].y - B.y);
    if (!t1 || !t2) return null;
    const { a1, a2, params } = fitHandleLengths(pts, t1, t2);
    const p0 = { x: A.x, y: A.y };
    const p3 = { x: B.x, y: B.y };
    const cp2 = { x: A.x + t1.x * a1, y: A.y + t1.y * a1 };
    const cp1 = { x: B.x + t2.x * a2, y: B.y + t2.y * a2 };
    const line: Point2D[] = [];
    const steps = Math.min(64, Math.max(16, pts.length * 2));
    for (let k = 0; k <= steps; k++) line.push(bezierAt(p0, cp2, cp1, p3, k / steps));
    let err = 0;
    let wErr = 0;
    for (let k = 0; k < pts.length; k++) {
      err = Math.max(err, distSqToPolyline(pts[k], line));
      wErr = Math.max(wErr, Math.abs(pts[k].w - (A.width + (B.width - A.width) * params[k])));
    }
    // ...and the merged curve may not stray from the original either (a loop of handles)
    for (let k = 0; k < line.length; k += 2) err = Math.max(err, distSqToPolyline(line[k], pts));
    return { cp2, cp1, error: Math.sqrt(err), widthError: wErr };
  };

  const cost = new Map<number, MergeFit>();
  const refresh = (i: number) => {
    if (i < 0 || !alive[i]) return;
    const fit = tryMerge(i);
    if (fit && fit.error <= tol && fit.widthError <= wTol) cost.set(i, fit);
    else cost.delete(i);
  };
  for (let i = 1; i < src.length - 1; i++) refresh(i);
  let left = src.length;
  while (cost.size && left > (opts.maxAnchors ?? 0)) {
    left--;
    let best = -1;
    let bestErr = Infinity;
    for (const [i, fit] of cost) {
      const e = fit.error / tol + fit.widthError / wTol;
      if (e < bestErr) { bestErr = e; best = i; }
    }
    const fit = cost.get(best)!;
    const l = prev[best];
    const r = next[best];
    anchors[l].cp2x = fit.cp2.x;
    anchors[l].cp2y = fit.cp2.y;
    anchors[r].cp1x = fit.cp1.x;
    anchors[r].cp1y = fit.cp1.y;
    alive[best] = false;
    cost.delete(best);
    next[l] = r;
    prev[r] = l;
    refresh(l);
    refresh(r);
  }
  const kept = anchors.filter((_, i) => alive[i]);
  if (kept.length === src.length) return stroke;
  return { ...stroke, anchors: kept, bounds: computeStrokeBounds(kept) };
}

/** Adds an anchor on segment `seg` (between anchors seg and seg + 1) at t; the line keeps its shape */
export function insertVectorAnchor(stroke: VectorStroke, seg: number, t = 0.5): VectorStroke {
  const a0 = stroke.anchors[seg];
  const a1 = stroke.anchors[seg + 1];
  if (!a0 || !a1) return stroke;
  const [p0, p1, p2, p3] = segmentOf(a0, a1);
  const mix = (a: Point2D, b: Point2D): Point2D => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const p01 = mix(p0, p1);
  const p12 = mix(p1, p2);
  const p23 = mix(p2, p3);
  const l = mix(p01, p12);
  const r = mix(p12, p23);
  const m = mix(l, r);
  const anchors = stroke.anchors.slice();
  anchors.splice(seg, 2,
    { ...a0, cp2x: p01.x, cp2y: p01.y },
    { x: m.x, y: m.y, cp1x: l.x, cp1y: l.y, cp2x: r.x, cp2y: r.y, pressure: a0.pressure + (a1.pressure - a0.pressure) * t, width: a0.width + (a1.width - a0.width) * t },
    { ...a1, cp1x: p23.x, cp1y: p23.y });
  return { ...stroke, anchors };
}

/** Rough length of segment `seg` */
export function vectorSegmentLength(stroke: VectorStroke, seg: number): number {
  const a0 = stroke.anchors[seg];
  const a1 = stroke.anchors[seg + 1];
  if (!a0 || !a1) return 0;
  const [p0, p1, p2, p3] = segmentOf(a0, a1);
  return (Math.hypot(p3.x - p0.x, p3.y - p0.y) + Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y)) / 2;
}

/**
 * The line with (about) `count` anchors. Fewer: the ones that shape it least go first, corners and
 * ends always stay. More: the longest stretches are divided, which leaves the shape as it is.
 */
export function setVectorAnchorCount(stroke: VectorStroke, count: number): VectorStroke {
  const n = stroke.anchors.length;
  if (count === n || n < 2) return stroke;
  if (count < n) return simplifyVectorStroke(stroke, { tolerance: 1e6, widthTolerance: 1e6, maxAnchors: Math.max(2, count) });
  let out = stroke;
  const lengths = stroke.anchors.slice(1).map((_, i) => vectorSegmentLength(stroke, i));
  while (out.anchors.length < count) {
    const seg = lengths.indexOf(Math.max(...lengths));
    out = insertVectorAnchor(out, seg, 0.5);
    lengths.splice(seg, 1, vectorSegmentLength(out, seg), vectorSegmentLength(out, seg + 1));
  }
  return out;
}

export interface ConnectVectorOptions {
  /** Ends closer than this (canvas px) are joined */
  tolerance: number;
  /** Only joins that involve one of these strokes (or a line already joined) — default: any */
  onlyIds?: ReadonlySet<string>;
  /** Close a line whose own two ends meet (default true) */
  closeLoops?: boolean;
  /** Id for a joined line (default: the first line's id + a suffix) */
  newId?: (base: VectorStroke) => string;
}

export interface ConnectVectorResult {
  /** The whole list after joining */
  strokes: VectorStroke[];
  removedIds: string[];
  added: VectorStroke[];
  joins: number;
  closed: number;
}

const reverseAnchors = (anchors: VectorAnchor[]): VectorAnchor[] =>
  anchors.slice().reverse().map((a) => ({ ...a, cp1x: a.cp2x, cp1y: a.cp2y, cp2x: a.cp1x, cp2y: a.cp1y }));

const shiftAnchor = (a: VectorAnchor, dx: number, dy: number): VectorAnchor => ({
  ...a,
  x: a.x + dx,
  y: a.y + dy,
  ...(a.cp1x !== undefined && a.cp1y !== undefined ? { cp1x: a.cp1x + dx, cp1y: a.cp1y + dy } : {}),
  ...(a.cp2x !== undefined && a.cp2y !== undefined ? { cp2x: a.cp2x + dx, cp2y: a.cp2y + dy } : {}),
});

const sameInk = (a: VectorStroke, b: VectorStroke) =>
  a.color.toLowerCase() === b.color.toLowerCase() && Math.abs(a.opacity - b.opacity) < 1e-3 && a.layerId === b.layerId;

/**
 * Connect lines (自動接線): open lines of the same colour whose ends lie within `tolerance` are
 * joined into one line (the nearest pair first), meeting halfway with both handles kept; a line
 * whose own ends meet is closed. Joined lines get new ids.
 */
export function connectVectorStrokes(strokes: VectorStroke[], opts: ConnectVectorOptions): ConnectVectorResult {
  const tol = Math.max(0, opts.tolerance);
  const closeLoops = opts.closeLoops !== false;
  let serial = 0;
  const makeId = opts.newId ?? ((base: VectorStroke) => base.id + '_join' + Date.now().toString(36) + (serial++).toString(36));
  const list = strokes.slice();
  const originalIds = new Set(strokes.map((s) => s.id));
  const removed = new Set<string>();
  let joins = 0;
  let closed = 0;
  const eligible = (s: VectorStroke) => !s.closed && s.anchors.length >= 2;
  // Which ends may be joined: both ends of a chosen line; a joined line keeps what its two free ends had
  // (so joining a new line to an old one never goes on to join two old lines)
  const wantedEnds = new Map<VectorStroke, [boolean, boolean]>();
  const wantedEnd = (s: VectorStroke, end: 0 | 1) => wantedEnds.get(s)?.[end] ?? (!opts.onlyIds || opts.onlyIds.has(s.id));
  for (let guard = 0; guard < 4096; guard++) {
    let best: { i: number; j: number; ei: 0 | 1; ej: 0 | 1; d: number } | null = null;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!eligible(a)) continue;
      const ends: Point2D[] = [a.anchors[0], a.anchors[a.anchors.length - 1]];
      // Its own two ends
      if (closeLoops && a.anchors.length >= 3) {
        const d = Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y);
        let length = 0;
        for (let k = 1; k < a.anchors.length; k++) length += Math.hypot(a.anchors[k].x - a.anchors[k - 1].x, a.anchors[k].y - a.anchors[k - 1].y);
        if ((wantedEnd(a, 0) || wantedEnd(a, 1)) && d <= tol && length > tol * 4 && (!best || d < best.d)) best = { i, j: i, ei: 1, ej: 0, d };
      }
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!eligible(b) || !sameInk(a, b)) continue;
        const bEnds: Point2D[] = [b.anchors[0], b.anchors[b.anchors.length - 1]];
        for (const ei of [0, 1] as const) {
          for (const ej of [0, 1] as const) {
            if (!wantedEnd(a, ei) && !wantedEnd(b, ej)) continue;
            const d = Math.hypot(ends[ei].x - bEnds[ej].x, ends[ei].y - bEnds[ej].y);
            if (d <= tol && (!best || d < best.d)) best = { i, j, ei, ej, d };
          }
        }
      }
    }
    if (!best) break;
    const a = list[best.i];
    if (best.i === best.j) {
      // Close: both ends meet halfway, the last anchor lands on the first
      const first = a.anchors[0];
      const last = a.anchors[a.anchors.length - 1];
      const mx = (first.x + last.x) / 2;
      const my = (first.y + last.y) / 2;
      const anchors = a.anchors.slice();
      anchors[0] = shiftAnchor(first, mx - first.x, my - first.y);
      anchors[anchors.length - 1] = shiftAnchor(last, mx - last.x, my - last.y);
      const joined: VectorStroke = { ...a, id: makeId(a), anchors, closed: true, bounds: computeStrokeBounds(anchors) };
      if (originalIds.has(a.id)) removed.add(a.id);
      list[best.i] = joined;
      closed++;
      continue;
    }
    const b = list[best.j];
    // a ... → joint → ... b
    const aAnchors = best.ei === 1 ? a.anchors.slice() : reverseAnchors(a.anchors);
    const bAnchors = best.ej === 0 ? b.anchors.slice() : reverseAnchors(b.anchors);
    const aEnd = aAnchors[aAnchors.length - 1];
    const bStart = bAnchors[0];
    const mx = (aEnd.x + bStart.x) / 2;
    const my = (aEnd.y + bStart.y) / 2;
    const left = shiftAnchor(aEnd, mx - aEnd.x, my - aEnd.y);
    const right = shiftAnchor(bStart, mx - bStart.x, my - bStart.y);
    const joint: VectorAnchor = {
      x: mx,
      y: my,
      ...(left.cp1x !== undefined ? { cp1x: left.cp1x, cp1y: left.cp1y } : {}),
      ...(right.cp2x !== undefined ? { cp2x: right.cp2x, cp2y: right.cp2y } : {}),
      pressure: (left.pressure + right.pressure) / 2,
      width: (left.width + right.width) / 2,
    };
    const anchors = [...aAnchors.slice(0, -1), joint, ...bAnchors.slice(1)];
    const keep = a.anchors.length >= b.anchors.length ? a : b;
    const joined: VectorStroke = { ...keep, id: makeId(keep), anchors, closed: false, bounds: computeStrokeBounds(anchors) };
    for (const s of [a, b]) if (originalIds.has(s.id)) removed.add(s.id);
    wantedEnds.set(joined, [wantedEnd(a, best.ei === 1 ? 0 : 1), wantedEnd(b, best.ej === 0 ? 1 : 0)]);
    list.splice(best.j, 1);
    list[best.i] = joined;
    joins++;
  }
  const added = list.filter((s) => !originalIds.has(s.id));
  return { strokes: list, removedIds: [...removed], added, joins, closed };
}

/* ───────────────────── 順序 20：起收筆預設、局部粗細與筆刷相容性 ───────────────────── */

export const VECTOR_TAPER_PRESETS: readonly VectorTaperPreset[] = ['none', 'both', 'start', 'end', 'bullet', 'brush'];

export const VECTOR_ANCHOR_WIDTH_MIN = 0.2;
export const VECTOR_ANCHOR_WIDTH_MAX = 500;

/** Evaluates a normalized width multiplier (0..1+) along normalized arc length t in [0, 1]. */
export function evaluateVectorTaperFactor(t: number, preset: VectorTaperPreset): number {
  const u = Math.max(0, Math.min(1, t));
  switch (preset) {
    case 'none':
      return 1;
    case 'start': {
      const k = Math.min(1, u / 0.35);
      return 0.12 + 0.88 * (1 - Math.pow(1 - k, 2.2));
    }
    case 'end': {
      const k = Math.min(1, (1 - u) / 0.35);
      return 0.12 + 0.88 * (1 - Math.pow(1 - k, 2.2));
    }
    case 'both': {
      const s = Math.min(1, u / 0.25);
      const e = Math.min(1, (1 - u) / 0.25);
      return 0.12 + 0.88 * Math.min(1 - Math.pow(1 - s, 2), 1 - Math.pow(1 - e, 2));
    }
    case 'bullet': {
      const s = Math.min(1, u / 0.18);
      const e = Math.min(1, (1 - u) / 0.18);
      return 0.45 + 0.55 * Math.sqrt(Math.min(s, e));
    }
    case 'brush': {
      // Quick entry, full swell around 35%, long calligraphic tail
      if (u < 0.35) {
        const k = u / 0.35;
        return 0.2 + 0.95 * Math.sin((k * Math.PI) / 2);
      }
      const k = (u - 0.35) / 0.65;
      return 1.15 * Math.pow(1 - k, 1.45) + 0.08 * k;
    }
  }
}

/**
 * Applies a start/end taper preset along a stroke's true arc length using `baseWidth` so switching
 * presets repeatedly never degrades or compounds previous tapers.
 */
export function applyVectorTaperPreset(stroke: VectorStroke, preset: VectorTaperPreset): VectorStroke {
  const anchors = completePath(stroke);
  if (anchors.length === 0) return stroke;
  const baseW = Math.max(VECTOR_ANCHOR_WIDTH_MIN, Number.isFinite(stroke.baseWidth) ? stroke.baseWidth : 2);
  if (anchors.length === 1) {
    const width = Math.max(VECTOR_ANCHOR_WIDTH_MIN, Math.min(VECTOR_ANCHOR_WIDTH_MAX, baseW * evaluateVectorTaperFactor(0.5, preset)));
    const nextAnchors = [{ ...anchors[0], width }];
    return { ...stroke, taperPreset: preset, anchors: nextAnchors, bounds: computeStrokeBounds(nextAnchors, baseW) };
  }
  const path = anchors === stroke.anchors ? stroke : { ...stroke, anchors };
  const cum: number[] = [0];
  let total = 0;
  for (let i = 0; i < anchors.length - 1; i++) {
    total += Math.max(1e-4, vectorSegmentLength(path, i));
    cum.push(total);
  }
  const nextAnchors = anchors.map((a, i) => {
    const t = stroke.closed && i === anchors.length - 1 ? 0 : total > 1e-4 ? cum[i] / total : i / (anchors.length - 1);
    const factor = evaluateVectorTaperFactor(t, preset);
    const width = Math.max(VECTOR_ANCHOR_WIDTH_MIN, Math.min(VECTOR_ANCHOR_WIDTH_MAX, baseW * factor));
    return { ...a, width: Math.round(width * 100) / 100, pressure: Math.max(0.05, Math.min(1, factor)) };
  });
  return {
    ...stroke,
    taperPreset: preset,
    anchors: nextAnchors,
    bounds: computeStrokeBounds(nextAnchors, baseW, stroke),
  };
}

/** Sets a single anchor's local stroke width, optionally blending smoothly onto neighbouring anchors. */
export function setVectorAnchorWidth(
  stroke: VectorStroke,
  anchorIndex: number,
  width: number,
  falloffAnchors = 0,
): VectorStroke {
  const anchors = completePath(stroke);
  if (anchorIndex < 0 || anchorIndex >= anchors.length || !Number.isFinite(width)) return stroke;
  const clamped = Math.round(Math.max(VECTOR_ANCHOR_WIDTH_MIN, Math.min(VECTOR_ANCHOR_WIDTH_MAX, width)) * 100) / 100;
  const baseW = Math.max(VECTOR_ANCHOR_WIDTH_MIN, stroke.baseWidth || clamped);
  const nextAnchors = anchors.map((a, i) => {
    const direct = Math.abs(i - anchorIndex);
    const dist = stroke.closed && sameEnds(anchors) ? Math.min(direct, anchors.length - 1 - direct) : direct;
    if (dist === 0) {
      return { ...a, width: clamped, pressure: Math.max(0.05, Math.min(1, clamped / baseW)) };
    }
    if (falloffAnchors > 0 && dist <= falloffAnchors) {
      const k = 1 - dist / (falloffAnchors + 1);
      const blended = Math.round((a.width + (clamped - a.width) * k * k) * 100) / 100;
      return { ...a, width: Math.max(VECTOR_ANCHOR_WIDTH_MIN, Math.min(VECTOR_ANCHOR_WIDTH_MAX, blended)) };
    }
    return a;
  });
  return {
    ...stroke,
    anchors: nextAnchors,
    bounds: computeStrokeBounds(nextAnchors, baseW, stroke),
  };
}

export type VectorBrushIncompatibleReason = 'reads_under_color' | 'eraser_mode';

export interface VectorBrushCompatibility {
  supported: boolean;
  reason?: VectorBrushIncompatibleReason;
}

const UNDER_COLOR_ENGINES = new Set(['color_smudge', 'clone', 'filter']);

/** Checks whether a brush preset can be deterministically baked onto a vector path. */
export function checkVectorBrushCompatibility(brush: {
  isEraser?: boolean;
  isBlendBrush?: boolean;
  colorMixing?: number;
  wetMix?: number;
  smudge?: number;
  paintEngine?: string;
  engineV3?: { mode?: string; kubelkaWetPaint?: { enabled?: boolean; wetMix?: number } };
  mixMode?: string;
}): VectorBrushCompatibility {
  if (brush.isEraser) return { supported: false, reason: 'eraser_mode' };
  const mode = brush.paintEngine ?? brush.engineV3?.mode;
  if (mode && UNDER_COLOR_ENGINES.has(mode)) {
    return { supported: false, reason: 'reads_under_color' };
  }
  if (brush.isBlendBrush) return { supported: false, reason: 'reads_under_color' };
  if (typeof brush.colorMixing === 'number' && brush.colorMixing > 0.05) {
    return { supported: false, reason: 'reads_under_color' };
  }
  if (typeof brush.wetMix === 'number' && brush.wetMix > 0.05) {
    return { supported: false, reason: 'reads_under_color' };
  }
  if (typeof brush.smudge === 'number' && brush.smudge > 0.05) {
    return { supported: false, reason: 'reads_under_color' };
  }
  if (brush.engineV3?.kubelkaWetPaint?.enabled && (brush.engineV3.kubelkaWetPaint.wetMix ?? 0) > 0.05) {
    return { supported: false, reason: 'reads_under_color' };
  }
  return { supported: true };
}

/** Builds a compact deterministic VectorBrushSnapshot from a brush preset's properties. */
export function buildVectorBrushSnapshot(props: {
  hardness?: number;
  spacing?: number;
  scatter?: number;
  scatterBoth?: boolean;
  roundness?: number;
  tipAngle?: number;
  angleMode?: 'direction' | 'pen' | 'fixed';
  flow?: number;
  dabCount?: number;
  textureDensity?: number;
  textureScale?: number;
  brushType?: string;
  engineV3?: { mode?: string; bristle?: { bristleCount?: number; count?: number }; impasto?: { depth?: number } };
}): VectorBrushSnapshot {
  const paintEngine = props.engineV3?.mode;
  let tipShape: VectorBrushSnapshot['tipShape'] = 'round';
  if (paintEngine === 'bristle') tipShape = 'bristle';
  else if (props.brushType === 'pencil') tipShape = 'diamond';
  else if ((props.roundness ?? 1) < 0.72) tipShape = 'flat';
  return {
    hardness: typeof props.hardness === 'number' ? Math.max(0.05, Math.min(1, props.hardness)) : 0.85,
    spacing: typeof props.spacing === 'number' ? Math.max(0.04, Math.min(1.5, props.spacing)) : 0.12,
    scatter: typeof props.scatter === 'number' ? Math.max(0, Math.min(3, props.scatter)) : 0,
    scatterBoth: Boolean(props.scatterBoth),
    sizeJitter: props.brushType === 'pencil' ? 0.12 : 0,
    opacityJitter: props.brushType === 'pencil' ? 0.2 : 0,
    angleJitter: props.brushType === 'pencil' ? 0.15 : 0,
    roundness: typeof props.roundness === 'number' ? Math.max(0.15, Math.min(1, props.roundness)) : 1,
    angle: typeof props.tipAngle === 'number' ? props.tipAngle : 0,
    angleMode: props.angleMode ?? 'direction',
    tipShape,
    grainStrength: typeof props.textureDensity === 'number' ? Math.max(0, Math.min(1, props.textureDensity)) : 0,
    grainScale: typeof props.textureScale === 'number' ? Math.max(0.25, Math.min(4, props.textureScale)) : 1,
    paintEngine: paintEngine && paintEngine !== 'standard' ? paintEngine : props.brushType,
    bristleCount: props.engineV3?.bristle?.bristleCount ?? props.engineV3?.bristle?.count ?? (paintEngine === 'bristle' ? 7 : undefined),
    edgeDarkening: props.brushType === 'watercolor' ? 0.35 : 0,
    flow: typeof props.flow === 'number' ? Math.max(0.05, Math.min(1, props.flow)) : 1,
    dabCount: typeof props.dabCount === 'number' ? Math.max(1, Math.min(16, Math.round(props.dabCount))) : 1,
  };
}

/** Traces a closed anchor loop onto a CanvasRenderingContext2D without calling beginPath. */
export function traceAnchorLoopOnCanvas(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  anchors: readonly VectorAnchor[],
): void {
  if (anchors.length === 0) return;
  ctx.moveTo(anchors[0].x, anchors[0].y);
  const count = anchors.length - Number(sameEnds(anchors));
  for (let i = 0; i < count; i++) {
    const a0 = anchors[i];
    const a1 = anchors[(i + 1) % anchors.length];
    const cp1x = a0.cp2x ?? a0.x;
    const cp1y = a0.cp2y ?? a0.y;
    const cp2x = a1.cp1x ?? a1.x;
    const cp2y = a1.cp1y ?? a1.y;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, a1.x, a1.y);
  }
  ctx.closePath();
}
