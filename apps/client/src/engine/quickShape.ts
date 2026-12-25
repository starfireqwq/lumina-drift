export type QuickShapeKind =
  | 'line' | 'arc' | 'curve' | 'polyline' | 'arrow'
  | 'circle' | 'ellipse' | 'rectangle' | 'square' | 'quadrilateral' | 'triangle' | 'polygon' | 'star' | 'heart';

/** Every kind, in the order the settings list and the candidate bar show them */
export const QUICK_SHAPE_KINDS: readonly QuickShapeKind[] = [
  'line', 'arc', 'curve', 'polyline', 'arrow',
  'circle', 'ellipse', 'rectangle', 'square', 'quadrilateral', 'triangle', 'polygon', 'star', 'heart',
];

/** Open kinds end where they start nowhere; the rest are drawn as one closed loop */
export const isClosedQuickShapeKind = (kind: QuickShapeKind) =>
  kind !== 'line' && kind !== 'arc' && kind !== 'curve' && kind !== 'polyline' && kind !== 'arrow';

export interface QuickShapePoint {
  x: number;
  y: number;
  pressure?: number;
}

export type Point = Pick<QuickShapePoint, 'x' | 'y'>;
type Triangle = [Point, Point, Point];
type Quad = [Point, Point, Point, Point];

export type QuickShapeCandidate = { score: number } & (
  | { kind: 'line'; start: Point; end: Point; length: number }
  | { kind: 'arc'; start: Point; end: Point; center: Point; radius: number; startAngle: number; endAngle: number; anticlockwise: boolean; sweep: number }
  | { kind: 'circle'; center: Point; radius: number; rotation: number }
  | { kind: 'ellipse'; center: Point; rx: number; ry: number; rotation: number }
  | { kind: 'rectangle' | 'square'; center: Point; width: number; height: number; rotation: number; corners: Quad; cornerRoundness?: number }
  | { kind: 'quadrilateral'; corners: Quad; cornerRoundness?: number }
  | { kind: 'triangle'; corners: Triangle; cornerRoundness?: number }
  | { kind: 'polygon'; corners: Point[]; cornerRoundness?: number }
  /** Straight segments through every point, left open */
  | { kind: 'polyline'; points: Point[]; cornerRoundness?: number }
  /** A smooth spline through every point (the nodes the user drags) */
  | { kind: 'curve'; points: Point[] }
  /** Shaft with directional arrowhead wings */
  | { kind: 'arrow'; start: Point; end: Point; headLength: number; headWidth: number; points: Point[] }
  /** Regular 5-point star (alternating outer/inner corners) */
  | { kind: 'star'; center: Point; outerRadius: number; innerRadius: number; pointsCount: number; rotation: number; corners: Point[]; cornerRoundness?: number }
  /** Parametric symmetrical heart */
  | {
    kind: 'heart';
    center: Point;
    rx: number;
    ry: number;
    rotation: number;
    corners: Point[];
    cornerRoundness?: number;
    bottomFullness?: number;
    axisX?: Point;
    axisY?: Point;
  }
);

export const supportsCornerRoundness = (kind: QuickShapeKind): boolean =>
  kind === 'rectangle' || kind === 'square' || kind === 'quadrilateral'
  || kind === 'triangle' || kind === 'polygon' || kind === 'polyline'
  || kind === 'star' || kind === 'heart';

export const supportsHeartFullness = (kind: QuickShapeKind): boolean => kind === 'heart';

export function heartAxes(
  shape: Pick<Extract<QuickShapeCandidate, { kind: 'heart' }>, 'rx' | 'ry' | 'rotation' | 'axisX' | 'axisY'>,
): { x: Point; y: Point } {
  if (shape.axisX && shape.axisY && finitePoint(shape.axisX) && finitePoint(shape.axisY)) {
    return { x: shape.axisX, y: shape.axisY };
  }
  const cos = Math.cos(shape.rotation);
  const sin = Math.sin(shape.rotation);
  return {
    x: { x: shape.rx * cos, y: shape.rx * sin },
    y: { x: -shape.ry * sin, y: shape.ry * cos },
  };
}

const TAU = 2 * Math.PI;
const FIT_INTERVALS = 96;
const MIN_DIMENSION = 2;
const MAX_SAMPLES = 65536;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const direction = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x);
const subtract = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const polar = (center: Point, radius: number, angle: number): Point => ({
  x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle),
});
const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
});
const rotate = (point: Point, angle: number): Point => ({
  x: point.x * Math.cos(angle) - point.y * Math.sin(angle),
  y: point.x * Math.sin(angle) + point.y * Math.cos(angle),
});
const finitePoint = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const angleStep = Math.PI / 12;
const snapAngle = (angle: number, snap: boolean) => snap ? Math.round(angle / angleStep) * angleStep : angle;
const quality = (error: number) => clamp(1 - 10 * error, 0, 1);
/**
 * How much hand wobble a fit forgives (靈敏度). 1 is the tuned default; recognizeQuickShape sets it
 * for the length of one call from its options, so every threshold below reads the same value.
 */
let tol = 1;
/** Sensitivity 0–100 (50 = default) → error tolerance factor, 0.6 (strict) … 1.6 (forgiving) */
export function quickShapeToleranceFor(sensitivity: number): number {
  if (!Number.isFinite(sensitivity)) return 1;
  const s = clamp(sensitivity, 0, 100);
  return s <= 50 ? 0.6 + 0.4 * s / 50 : 1 + 0.6 * (s - 50) / 50;
}

function meanPoint(points: readonly Point[]): Point {
  const sum = points.reduce((total, p) => ({ x: total.x + p.x, y: total.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

function cumulativeLengths(points: readonly Point[]): number[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]));
  return lengths;
}

function resample(points: readonly Point[], lengths: readonly number[], intervals: number): Point[] {
  const total = lengths[lengths.length - 1];
  let right = 1;
  return Array.from({ length: intervals + 1 }, (_, i) => {
    if (i === 0) return points[0];
    if (i === intervals) return points[points.length - 1];
    const offset = total * (i / intervals);
    while (lengths[right] < offset) right++;
    const len = lengths[right] - lengths[right - 1];
    return lerp(points[right - 1], points[right], len > 0 ? (offset - lengths[right - 1]) / len : 0);
  });
}

function pointToSegment(point: Point, a: Point, b: Point): number {
  const edge = subtract(b, a);
  const lengthSquared = dot(edge, edge);
  if (!lengthSquared) return distance(point, a);
  return distance(point, lerp(a, b, clamp(dot(subtract(point, a), edge) / lengthSquared, 0, 1)));
}

function errors(points: readonly Point[], errorAt: (point: Point) => number) {
  let sum = 0;
  let squares = 0;
  let max = 0;
  for (const point of points) {
    const error = errorAt(point);
    sum += error;
    squares += error * error;
    max = Math.max(max, error);
  }
  const rms = Math.sqrt(squares / points.length);
  return { rms, max, combined: (sum / points.length + rms) / 2 };
}

// The fit runs in bounding-box-normalized coordinates. Pivoting rejects singular traces.
function leastSquares(points: readonly Point[], terms: (p: Point) => number[], target: (p: Point) => number) {
  const count = terms(points[0]).length;
  const rows = Array.from({ length: count }, () => new Array<number>(count + 1).fill(0));
  for (const p of points) {
    const vector = terms(p);
    const value = target(p);
    for (let j = 0; j < count; j++) {
      for (let k = 0; k < count; k++) rows[j][k] += vector[j] * vector[k];
      rows[j][count] += vector[j] * value;
    }
  }
  for (let j = 0; j < count; j++) {
    let pivot = j;
    for (let k = j + 1; k < count; k++) {
      if (Math.abs(rows[k][j]) > Math.abs(rows[pivot][j])) pivot = k;
    }
    if (Math.abs(rows[pivot][j]) < 1e-9) return null;
    [rows[j], rows[pivot]] = [rows[pivot], rows[j]];
    const divisor = rows[j][j];
    for (let k = j; k <= count; k++) rows[j][k] /= divisor;
    for (let i = 0; i < count; i++) {
      if (i === j) continue;
      const factor = rows[i][j];
      for (let k = j; k <= count; k++) rows[i][k] -= factor * rows[j][k];
    }
  }
  const result = rows.map(row => row[count]);
  return result.every(Number.isFinite) ? result : null;
}

function fitCircle(points: readonly Point[]) {
  const fit = leastSquares(points, p => [p.x, p.y, 1], p => dot(p, p));
  if (!fit) return null;
  const [x, y, offset] = fit;
  const center = { x: x / 2, y: y / 2 };
  const radius = Math.sqrt(dot(center, center) + offset);
  return radius > 0 && Number.isFinite(radius) ? { center, radius } : null;
}

function angularTravel(points: readonly Point[], center: Point) {
  let net = 0;
  let absolute = 0;
  for (let i = 1; i < points.length; i++) {
    const from = subtract(points[i - 1], center);
    const to = subtract(points[i], center);
    const delta = Math.atan2(cross(from, to), dot(from, to));
    net += delta;
    absolute += Math.abs(delta);
  }
  return { net, reversal: (absolute - Math.abs(net)) / 2 };
}

function wrapsOnce(points: readonly Point[], center: Point): boolean {
  const { net, reversal } = angularTravel([...points, points[0]], center);
  return Math.abs(Math.abs(net) - TAU) < 0.01 && reversal < 0.55;
}

function recognizeOpen(points: readonly Point[], pathLength: number): QuickShapeCandidate | null {
  const start = points[0];
  const end = points[points.length - 1];
  const length = distance(start, end);
  const straight = errors(points, p => pointToSegment(p, start, end));
  if (length / pathLength >= 0.73 && straight.max < length * 0.065 * tol && straight.rms < length * 0.032 * tol) {
    const axis = subtract(end, start);
    let reversal = 0;
    for (let i = 1; i < points.length; i++) {
      reversal -= Math.min(0, dot(subtract(points[i], points[i - 1]), axis));
    }
    if (reversal < length * length * 0.042) return { kind: 'line', start, end, length, score: quality(straight.combined) };
  }

  const circle = fitCircle(points);
  if (!circle) return null;
  const { center, radius } = circle;
  const radial = errors(points, p => Math.abs(distance(p, center) - radius));
  const { net, reversal } = angularTravel(points, center);
  const sweep = Math.abs(net);
  const sagitta = 2 * radius * Math.sin(sweep / 4) ** 2;
  if (sweep < 29 * Math.PI / 180 || sweep > 326 * Math.PI / 180 || reversal > sweep * 0.09 ||
    sagitta < length * 0.062 || radial.rms > Math.min(0.024, sagitta * 0.19) * tol || radial.max > 0.065 * tol) return null;
  const startAngle = direction(center, start);
  const endAngle = startAngle + net;
  return {
    kind: 'arc', center, radius, startAngle, endAngle, anticlockwise: net < 0, sweep,
    start: polar(center, radius, startAngle), end: polar(center, radius, endAngle), score: quality(radial.combined),
  };
}

function fitEllipse(points: readonly Point[]) {
  const fit = leastSquares(points, p => [p.x * p.x, 2 * p.x * p.y, p.y * p.y, 2 * p.x, 2 * p.y], () => 1);
  if (!fit) return null;
  const [a, b, c, d, e] = fit;
  const determinant = a * c - b * b;
  if (determinant <= 0 || a <= 0) return null;
  const center = { x: (b * e - c * d) / determinant, y: (b * d - a * e) / determinant };
  const level = 1 - d * center.x - e * center.y;
  const split = Math.hypot(a - c, 2 * b);
  const rx = Math.sqrt(level / ((a + c - split) / 2));
  const ry = Math.sqrt(level / ((a + c + split) / 2));
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx > 0.8 || ry < 0.018) return null;
  return { center, rx, ry, rotation: Math.atan2(2 * b, a - c) / 2 + Math.PI / 2 };
}

function recognizeOval(points: readonly Point[]): QuickShapeCandidate | null {
  const ellipse = fitEllipse(points);
  if (!ellipse || !wrapsOnce(points, ellipse.center)) return null;
  const { center, rx, ry, rotation } = ellipse;
  if (ry / rx >= 0.86) {
    const circle = fitCircle(points);
    if (circle) {
      const radial = errors(points, p => Math.abs(distance(p, circle.center) - circle.radius));
      if (radial.rms < 0.024 * tol && radial.max < 0.059 * tol) {
        return { kind: 'circle', ...circle, rotation: direction(circle.center, points[0]), score: quality(radial.combined) };
      }
    }
    return null;
  }

  // Distance in pixels to a dense polyline of the ellipse, so this can compete with polygon fits.
  const perimeter = Array.from({ length: FIT_INTERVALS }, (_, i) => ellipsePoint(ellipse, i * TAU / FIT_INTERVALS));
  const error = polygonErrors(points, perimeter);
  return error.rms < 0.024 * tol && error.max < 0.065 * tol
    ? { kind: 'ellipse', ...ellipse, score: quality(error.combined) } : null;
}

function polygonErrors(points: readonly Point[], corners: readonly Point[]) {
  return errors(points, p => {
    let min = Infinity;
    for (let i = 0; i < corners.length; i++) {
      min = Math.min(min, pointToSegment(p, corners[i], corners[(i + 1) % corners.length]));
    }
    return min;
  });
}

function fitEdge(points: readonly Point[]) {
  const center = meanPoint(points);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const p of points) {
    const { x, y } = subtract(p, center);
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  return { center, axis: { x: Math.cos(angle), y: Math.sin(angle) } };
}

function fitPolygonCorners(points: readonly Point[], indices: readonly number[]) {
  const sides = indices.map((from, i) => {
    const to = indices[i + 1] ?? points.length + indices[0];
    const trim = Math.floor((to - from) * 0.13);
    const samples = [];
    for (let j = from + trim; j <= to - trim; j++) samples.push(points[j % points.length]);
    return fitEdge(samples);
  });
  const corners = indices.map((index, i) => {
    const a = sides[(i + sides.length - 1) % sides.length];
    const b = sides[i];
    const determinant = cross(a.axis, b.axis);
    if (Math.abs(determinant) < 0.16) return points[index];
    const shift = cross(subtract(b.center, a.center), b.axis) / determinant;
    const corner = { x: a.center.x + shift * a.axis.x, y: a.center.y + shift * a.axis.y };
    return distance(corner, points[index]) < 0.12 ? corner : points[index];
  });
  const edges = corners.map((p, i) => subtract(corners[(i + 1) % corners.length], p));
  const lengths = edges.map(edge => Math.hypot(edge.x, edge.y));
  if (lengths.some(length => length < 0.065)) return null;
  const turns = edges.map((edge, i) => {
    const next = (i + 1) % edges.length;
    return cross(edge, edges[next]) / (lengths[i] * lengths[next]);
  });
  const minTurn = corners.length === 4 ? 0.22 : 0.12;
  if (turns.some(turn => Math.abs(turn) < minTurn)) return null;
  const positive = turns.filter(turn => turn > 0).length;
  if (positive === 0 || positive === corners.length) return { corners, inside: meanPoint(corners) };
  if (corners.length !== 4 || positive === 2) return null;
  const reflex = (turns.findIndex(turn => (turn > 0) === (positive === 1)) + 1) % 4;
  // The diagonal from a reflex vertex to its opposite lies inside both halves.
  return { corners, inside: lerp(corners[reflex], corners[(reflex + 2) % 4], 0.5) };
}

function fitRectangle(points: readonly Point[], corners: Quad, polygonError: number): QuickShapeCandidate | null {
  const edges = corners.map((p, i) => subtract(corners[(i + 1) % 4], p));
  const lengths = edges.map(edge => Math.hypot(edge.x, edge.y));
  if (edges.some((edge, i) => {
    const next = (i + 1) % 4;
    return Math.abs(dot(edge, edges[next])) / (lengths[i] * lengths[next]) > 0.24;
  })) return null;
  if ([0, 1].some(i => Math.abs(cross(edges[i], edges[i + 2])) / (lengths[i] * lengths[i + 2]) > 0.27)) return null;
  // Average all four edge directions after rotating each into the first edge's frame.
  const sign = Math.sign(cross(edges[0], edges[1]));
  const rotation = direction({ x: 0, y: 0 }, meanPoint(edges.map((edge, i) => rotate(edge, -sign * i * Math.PI / 2))));
  const aligned = corners.map(p => rotate(p, -rotation));
  const axes = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  for (let i = 0; i < 4; i++) {
    axes[i === 0 || i === 3 ? 0 : 1].x += aligned[i].x / 2;
    axes[i < 2 ? 0 : 1].y += aligned[i].y / 2;
  }
  const width = Math.abs(axes[1].x - axes[0].x);
  const height = Math.abs(axes[1].y - axes[0].y);
  const rect: Quad = [
    rotate(axes[0], rotation),
    rotate({ x: axes[1].x, y: axes[0].y }, rotation),
    rotate(axes[1], rotation),
    rotate({ x: axes[0].x, y: axes[1].y }, rotation),
  ];
  if (Math.min(width, height) < 0.065 ||
    rect.some((p, i) => distance(p, corners[i]) > Math.min(width, height) * 0.18 + 0.006)) return null;
  const error = polygonErrors(points, rect).combined;
  return error <= polygonError + 0.0075
    ? { kind: 'rectangle', center: meanPoint(rect), width, height, rotation, corners: rect, score: quality(error) }
    : null;
}

function recognizePolygon(loop: readonly Point[], trace: readonly Point[]): QuickShapeCandidate | null {
  const evaluate = (indices: readonly number[]): QuickShapeCandidate | null => {
    const fit = fitPolygonCorners(loop, indices);
    if (!fit || !wrapsOnce(trace, fit.inside)) return null;
    const { corners } = fit;
    const error = polygonErrors(trace, corners);
    if (error.rms >= 0.032 * tol || error.max >= 0.082 * tol) return null;
    const score = quality(error.combined);
    return corners.length === 3
      ? { kind: 'triangle', corners: corners as Triangle, score }
      : fitRectangle(trace, corners as Quad, error.combined) ??
        { kind: 'quadrilateral', corners: corners as Quad, score };
  };
  const indices = loop.map((_, i) => i);
  while (indices.length > 4) {
    let remove = 0;
    let least = Infinity;
    for (let i = 0; i < indices.length; i++) {
      const a = loop[indices[(i + indices.length - 1) % indices.length]];
      const b = loop[indices[i]];
      const c = loop[indices[(i + 1) % indices.length]];
      const cost = pointToSegment(b, a, c) * distance(a, c);
      if (cost < least) {
        least = cost;
        remove = i;
      }
    }
    indices.splice(remove, 1);
  }
  // A closure gap or noisy corner can bias vertex pruning. Try turns measured over
  // several samples as a second set of seeds, then score the same fitted sides.
  const count = loop.length;
  const turns = loop.map((point, i) => {
    const a = subtract(point, loop[(i + count - 5) % count]);
    const b = subtract(loop[(i + 5) % count], point);
    return { index: i, turn: Math.abs(Math.atan2(cross(a, b), dot(a, b))) };
  }).sort((a, b) => b.turn - a.turn);
  const peaks: number[] = [];
  for (const { index } of turns) {
    if (peaks.every(p => Math.min(Math.abs(p - index), count - Math.abs(p - index)) > 6)) peaks.push(index);
    if (peaks.length === 4) break;
  }
  const sorted = (values: readonly number[]) => [...values].sort((a, b) => a - b);
  const best = (candidates: Array<QuickShapeCandidate | null>) =>
    candidates.reduce<QuickShapeCandidate | null>((a, b) => b && (!a || b.score > a.score) ? b : a, null);
  const quad = best([evaluate(indices), evaluate(sorted(peaks))]);
  const triangle = best([
    ...indices.map((_, i) => evaluate(indices.filter((_, j) => i !== j))),
    evaluate(sorted(peaks.slice(0, 3))),
  ]);
  return triangle && (!quad || triangle.score >= quad.score - 0.025) ? triangle : quad;
}

export interface QuickShapeRecognizeOptions {
  /** Error tolerance factor (see quickShapeToleranceFor); 1 = default */
  tolerance?: number;
  /** Kinds the user allows; a recognised kind outside it falls back to the best allowed fit */
  enabled?: ReadonlySet<QuickShapeKind>;
}

interface Trace {
  origin: Point;
  diagonal: number;
  /** Resampled stroke in bounding-box-normalised coordinates */
  normalized: Point[];
  pathLength: number;
  closed: boolean;
  /** Closed strokes: the trace up to where it meets its start, and that loop evenly resampled */
  trace: Point[];
  loop: Point[];
}

function analyzeTrace(points: ReadonlyArray<QuickShapePoint>): Trace | null {
  if (points.length < 5 || !points.every(finitePoint)) return null;
  const lengths = cumulativeLengths(points);
  const length = lengths[lengths.length - 1];
  if (!Number.isFinite(length) || length < 24) return null;
  const samples = resample(points, lengths, FIT_INTERVALS);
  const xs = samples.map(p => p.x);
  const ys = samples.map(p => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  const diagonal = Math.hypot(width, height);
  if (!Number.isFinite(diagonal) || diagonal < 4) return null;
  const origin = { x: minX + width / 2, y: minY + height / 2 };
  const normalized = samples.map(p => ({ x: (p.x - origin.x) / diagonal, y: (p.y - origin.y) / diagonal }));
  const start = normalized[0];
  // Near the end, a short overshoot may pass the start and continue onto the first edge.
  let closingIndex = normalized.length - 1;
  let gap = distance(start, normalized[closingIndex]);
  const pathLength = length / diagonal;
  for (let i = Math.ceil(FIT_INTERVALS * 0.82); i < normalized.length - 1; i++) {
    const candidateGap = distance(start, normalized[i]);
    if (candidateGap < 0.065 && candidateGap < gap * 0.8) {
      gap = candidateGap;
      closingIndex = i;
    }
  }
  const closed = gap <= Math.min(0.22, pathLength * 0.10);
  const trace = closed ? normalized.slice(0, closingIndex + 1) : normalized;
  const ring = [...trace, start];
  const loop = closed ? resample(ring, cumulativeLengths(ring), FIT_INTERVALS).slice(0, -1) : [];
  return { origin, diagonal, normalized, pathLength, closed, trace, loop };
}

const toCanvasShape = (shape: QuickShapeCandidate, t: Trace) =>
  transformQuickShape(shape, { a: t.diagonal, b: 0, c: 0, d: t.diagonal, e: t.origin.x, f: t.origin.y });

/* ---------- Open strokes: polyline and smooth curve ---------- */

/** Douglas–Peucker on an open path; returns the kept indices */
function simplifyIndices(points: readonly Point[], epsilon: number, from = 0, to = points.length - 1): number[] {
  let worst = -1;
  let worstError = epsilon;
  for (let i = from + 1; i < to; i++) {
    const error = pointToSegment(points[i], points[from], points[to]);
    if (error > worstError) {
      worstError = error;
      worst = i;
    }
  }
  if (worst < 0) return [from, to];
  const left = simplifyIndices(points, epsilon, from, worst);
  return [...left.slice(0, -1), ...simplifyIndices(points, epsilon, worst, to)];
}

/** Drops vertices whose turn is too gentle to be a corner */
function sharpCorners(points: Point[], minTurn: number, closed: boolean): Point[] {
  const result = [...points];
  let changed = true;
  while (changed && result.length > (closed ? 3 : 2)) {
    changed = false;
    let weakest = -1;
    let weakestTurn = minTurn;
    for (let i = closed ? 0 : 1; i < (closed ? result.length : result.length - 1); i++) {
      const a = subtract(result[i], result[(i + result.length - 1) % result.length]);
      const b = subtract(result[(i + 1) % result.length], result[i]);
      const turn = Math.abs(Math.atan2(cross(a, b), dot(a, b)));
      if (turn < weakestTurn) {
        weakestTurn = turn;
        weakest = i;
      }
    }
    if (weakest >= 0) {
      result.splice(weakest, 1);
      changed = true;
    }
  }
  return result;
}

function polylineErrors(points: readonly Point[], vertices: readonly Point[]) {
  return errors(points, p => {
    let min = Infinity;
    for (let i = 1; i < vertices.length; i++) min = Math.min(min, pointToSegment(p, vertices[i - 1], vertices[i]));
    return min;
  });
}

function fitPolyline(points: readonly Point[], strict: boolean): QuickShapeCandidate | null {
  const kept = simplifyIndices(points, 0.03).map(i => points[i]);
  const vertices = sharpCorners(kept, (strict ? 32 : 12) * Math.PI / 180, false);
  if (vertices.length < 3 || vertices.length > 9) return null;
  const segments = vertices.slice(1).map((p, i) => distance(vertices[i], p));
  if (strict && segments.some(length => length < 0.06)) return null;
  const error = polylineErrors(points, vertices);
  if (strict && (error.rms >= 0.016 * tol || error.max >= 0.045 * tol)) return null;
  return { kind: 'polyline', points: vertices, score: quality(error.combined) };
}

/** Uniform Catmull–Rom through the nodes, as one cubic Bézier per span */
export function curveSpans(nodes: readonly Point[]): Array<[Point, Point, Point, Point]> {
  const spans: Array<[Point, Point, Point, Point]> = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const p1 = nodes[i];
    const p2 = nodes[i + 1];
    const p0 = nodes[i - 1] ?? { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y };
    const p3 = nodes[i + 2] ?? { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y };
    spans.push([
      p1,
      { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p2,
    ]);
  }
  return spans;
}

function bezierPoint([a, b, c, d]: readonly [Point, Point, Point, Point], t: number): Point {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return { x: w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x, y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y };
}

/** A dense polyline along the curve through the nodes */
export function curvePolyline(nodes: readonly Point[], perSpan = 24): Point[] {
  if (nodes.length < 2) return [...nodes];
  const result: Point[] = [nodes[0]];
  for (const span of curveSpans(nodes)) {
    for (let i = 1; i <= perSpan; i++) result.push(bezierPoint(span, i / perSpan));
  }
  return result;
}

function fitCurve(points: readonly Point[], strict: boolean): QuickShapeCandidate | null {
  // A light moving average keeps a node off a single jittery sample
  const smooth = points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const window = points.slice(Math.max(0, i - 2), Math.min(points.length, i + 3));
    return meanPoint(window);
  });
  const lengths = cumulativeLengths(smooth);
  let best: { nodes: Point[]; error: ReturnType<typeof errors> } | null = null;
  for (let count = 3; count <= 7; count++) {
    const nodes = resample(smooth, lengths, count - 1);
    const error = polylineErrors(points, curvePolyline(nodes));
    if (!best || error.combined < best.error.combined) best = { nodes, error };
    if (error.rms < 0.008 * tol && error.max < 0.024 * tol) break;
  }
  if (!best) return null;
  if (strict && (best.error.rms >= 0.02 * tol || best.error.max >= 0.06 * tol)) return null;
  return { kind: 'curve', points: best.nodes, score: quality(best.error.combined) * 0.9 };
}

/* ---------- Closed strokes: polygons with five or more corners ---------- */

function fitManyGon(loop: readonly Point[], trace: readonly Point[], strict: boolean): QuickShapeCandidate | null {
  // Start the simplification at the point farthest from the centre, which is always a corner
  const centre = meanPoint(loop);
  let far = 0;
  loop.forEach((p, i) => { if (distance(p, centre) > distance(loop[far], centre)) far = i; });
  const rotated = [...loop.slice(far), ...loop.slice(0, far), loop[far]];
  const kept = simplifyIndices(rotated, 0.025).slice(0, -1).map(i => rotated[i]);
  const corners = sharpCorners(kept, (strict ? 22 : 10) * Math.PI / 180, true);
  if (corners.length < 5 || corners.length > 10) return null;
  const error = polygonErrors(trace, corners);
  // Sides must be straight: a wobbly circle cut into arcs bulges by a tenth of each side
  const meanSide = corners.reduce((sum, p, i) => sum + distance(p, corners[(i + 1) % corners.length]), 0) / corners.length;
  if (strict && (error.rms >= 0.028 * tol || error.max >= Math.min(0.075, meanSide * 0.07) * tol)) return null;
  return { kind: 'polygon', corners, score: quality(error.combined) };
}

/* ---------- Forced fits: what the candidate bar offers even when the stroke is not that shape ---------- */

function forcedLine(points: readonly Point[]): QuickShapeCandidate | null {
  const start = points[0];
  const end = points[points.length - 1];
  const length = distance(start, end);
  if (length < 0.02) return null;
  return { kind: 'line', start, end, length, score: quality(errors(points, p => pointToSegment(p, start, end)).combined) };
}

/** The circular arc through three points, or null when they are (nearly) in a line */
export function arcThroughPoints(start: Point, mid: Point, end: Point): Extract<QuickShapeCandidate, { kind: 'arc' }> | null {
  const d = 2 * (start.x * (mid.y - end.y) + mid.x * (end.y - start.y) + end.x * (start.y - mid.y));
  const chord = distance(start, end);
  if (!chord || Math.abs(d) < 1e-9 * Math.max(1, chord * chord)) return null;
  const sq = (p: Point) => p.x * p.x + p.y * p.y;
  const center = {
    x: (sq(start) * (mid.y - end.y) + sq(mid) * (end.y - start.y) + sq(end) * (start.y - mid.y)) / d,
    y: (sq(start) * (end.x - mid.x) + sq(mid) * (start.x - end.x) + sq(end) * (mid.x - start.x)) / d,
  };
  const radius = distance(center, start);
  if (!finitePoint(center) || !Number.isFinite(radius) || radius > chord * 1e4) return null;
  const startAngle = direction(center, start);
  const toMid = (direction(center, mid) - startAngle + 2 * TAU) % TAU;
  const toEnd = (direction(center, end) - startAngle + 2 * TAU) % TAU;
  const net = toMid <= toEnd ? toEnd : toEnd - TAU;
  return {
    kind: 'arc', center, radius, startAngle, endAngle: startAngle + net, anticlockwise: net < 0, sweep: Math.abs(net),
    start, end, score: 0,
  };
}

/** The point halfway along an arc */
export function arcMidpoint(shape: Extract<QuickShapeCandidate, { kind: 'arc' }>): Point {
  return polar(shape.center, shape.radius, (shape.startAngle + shape.endAngle) / 2);
}

function forcedArc(points: readonly Point[]): QuickShapeCandidate | null {
  const mid = resample(points, cumulativeLengths(points), 2)[1];
  const arc = arcThroughPoints(points[0], mid, points[points.length - 1]);
  if (!arc || arc.sweep < 0.2) return null;
  return { ...arc, score: quality(errors(points, p => Math.abs(distance(p, arc.center) - arc.radius)).combined) };
}

/** Smallest-area bounding rectangle over rotations (1° steps), centred on the stroke */
function boundingRectangle(points: readonly Point[]) {
  let best = { area: Infinity, rotation: 0, min: { x: 0, y: 0 }, max: { x: 0, y: 0 } };
  for (let degree = 0; degree < 90; degree++) {
    const rotation = degree * Math.PI / 180;
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const p of points) {
      const r = rotate(p, -rotation);
      minX = Math.min(minX, r.x); maxX = Math.max(maxX, r.x);
      minY = Math.min(minY, r.y); maxY = Math.max(maxY, r.y);
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area < best.area - 1e-12) best = { area, rotation, min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
  }
  const { rotation, min, max } = best;
  return {
    center: rotate({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }, rotation),
    width: max.x - min.x, height: max.y - min.y, rotation,
  };
}

export function rectangleCorners(center: Point, width: number, height: number, rotation: number): Quad {
  const local: Quad = [
    { x: -width / 2, y: -height / 2 }, { x: width / 2, y: -height / 2 },
    { x: width / 2, y: height / 2 }, { x: -width / 2, y: height / 2 },
  ];
  return local.map(p => {
    const r = rotate(p, rotation);
    return { x: center.x + r.x, y: center.y + r.y };
  }) as Quad;
}

export function buildStarCorners(
  center: Point,
  outerRadius: number,
  innerRadius: number,
  rotation: number,
  pointsCount = 5,
): Point[] {
  const count = Math.max(3, Math.round(pointsCount));
  const total = count * 2;
  const corners: Point[] = [];
  for (let i = 0; i < total; i++) {
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    const angle = rotation + (i * TAU) / total;
    corners.push(polar(center, r, angle));
  }
  return corners;
}

export interface HeartBuildOptions {
  bottomFullness?: number;
  cornerRoundness?: number;
  axisX?: Point;
  axisY?: Point;
}

type CubicSeg = [Point, Point, Point, Point];

function evalCubic(seg: CubicSeg, t: number): Point {
  const s = 1 - t;
  const s2 = s * s;
  const t2 = t * t;
  return {
    x: s2 * s * seg[0].x + 3 * s2 * t * seg[1].x + 3 * s * t2 * seg[2].x + t2 * t * seg[3].x,
    y: s2 * s * seg[0].y + 3 * s2 * t * seg[1].y + 3 * s * t2 * seg[2].y + t2 * t * seg[3].y,
  };
}

function splitCubic(seg: CubicSeg, t: number): [CubicSeg, CubicSeg] {
  const p01 = lerp(seg[0], seg[1], t);
  const p12 = lerp(seg[1], seg[2], t);
  const p23 = lerp(seg[2], seg[3], t);
  const p012 = lerp(p01, p12, t);
  const p123 = lerp(p12, p23, t);
  const p0123 = lerp(p012, p123, t);
  return [[seg[0], p01, p012, p0123], [p0123, p123, p23, seg[3]]];
}

function evalCubicTangent(seg: CubicSeg, t: number): Point {
  const s = 1 - t;
  return {
    x: 3 * s * s * (seg[1].x - seg[0].x) + 6 * s * t * (seg[2].x - seg[1].x) + 3 * t * t * (seg[3].x - seg[2].x),
    y: 3 * s * s * (seg[1].y - seg[0].y) + 6 * s * t * (seg[2].y - seg[1].y) + 3 * t * t * (seg[3].y - seg[2].y),
  };
}

function evalQuad(a: Point, b: Point, c: Point, t: number): Point {
  const s = 1 - t;
  return {
    x: s * s * a.x + 2 * s * t * b.x + t * t * c.x,
    y: s * s * a.y + 2 * s * t * b.y + t * t * c.y,
  };
}

/**
 * Generates a smooth, strictly symmetric heart outline in normalized [-1, 1] x [-1, 1] space
 * (clockwise from top cleft, bottom tip at exact midpoint of the closed loop).
 */
function buildNormalizedHeartCurve(
  bottomFullness = 0,
  cornerRoundness = 0,
  segments = 96,
): Point[] {
  const f = clamp(Number.isFinite(bottomFullness) ? bottomFullness : 0, 0, 1);
  const r = clamp(Number.isFinite(cornerRoundness) ? cornerRoundness : 0, 0, 1);

  const p0: Point = { x: 0, y: -0.52 };
  const p1: Point = { x: 1.0, y: -0.34 };
  const p2: Point = { x: 0, y: 1.0 };

  const upperRaw: CubicSeg = [p0, { x: 0.14, y: -1.10 }, { x: 1.0, y: -1.12 }, p1];
  // Match upper segment's incoming curvature direction & handle length for smoother G1/G2 blend at P1
  const lowerRaw: CubicSeg = [p1, { x: 1.0, y: 0.36 + 0.32 * f }, { x: 0.28 + 0.64 * f, y: 0.56 + 0.40 * f }, p2];

  // Baseline vertical normalization from the unrounded (r=0) curve so bounding height stays fixed as r changes
  let minY = p0.y;
  for (let i = 0; i <= 64; i++) {
    const py = evalCubic(upperRaw, i / 64).y;
    if (py < minY) minY = py;
  }
  const maxY = p2.y;
  const cy = (minY + maxY) / 2;
  const halfH = Math.max(1e-6, (maxY - minY) / 2);
  const norm = (p: Point): Point => ({ x: p.x, y: (p.y - cy) / halfH });
  const normSeg = (seg: CubicSeg): CubicSeg => [norm(seg[0]), norm(seg[1]), norm(seg[2]), norm(seg[3])];

  const p0n = norm(p0);
  const p2n = norm(p2);
  let upper = normSeg(upperRaw);
  let lower = normSeg(lowerRaw);

  const halfPts: Point[] = [];
  const totalSegs = Math.max(8, Math.round(segments));
  const halfCount = Math.max(4, Math.floor(totalSegs / 2));

  if (r > 1e-4) {
    const tTop = 0.24 * r;
    const tBot = 0.30 * r;
    const [, upperTrimmed] = splitCubic(upper, tTop);
    const [lowerTrimmed] = splitCubic(lower, 1 - tBot);
    const q = upperTrimmed[0];
    const tTopVec = evalCubicTangent(upper, tTop);
    const mTopY = clamp(q.y - q.x * (tTopVec.y / Math.max(1e-5, Math.abs(tTopVec.x))), p0n.y - 0.35, p0n.y);
    const mTop: Point = { x: 0, y: mTopY };

    const rPt = lowerTrimmed[3];
    const tBotVec = evalCubicTangent(lower, 1 - tBot);
    const rawMBotY = rPt.y + rPt.x * (tBotVec.y / Math.max(1e-5, Math.abs(tBotVec.x)));
    const mBotY = clamp(rawMBotY, rPt.y, p2n.y);
    const mBot: Point = { x: 0, y: mBotY };

    upper = upperTrimmed;
    lower = lowerTrimmed;

    const topSteps = Math.max(2, Math.round(halfCount * 0.16));
    const upperSteps = Math.max(3, Math.round(halfCount * 0.36));
    const lowerSteps = Math.max(3, Math.round(halfCount * 0.32));
    const botSteps = Math.max(2, halfCount - topSteps - upperSteps - lowerSteps);

    const qMirror: Point = { x: -q.x, y: q.y };
    const rMirror: Point = { x: -rPt.x, y: rPt.y };

    // From top cleft midpoint (t=0.5) to Q (t=1)
    for (let i = 0; i < topSteps; i++) {
      const t = 0.5 + 0.5 * (i / topSteps);
      halfPts.push(evalQuad(qMirror, mTop, q, t));
    }
    for (let i = 0; i < upperSteps; i++) {
      halfPts.push(evalCubic(upper, i / upperSteps));
    }
    for (let i = 0; i < lowerSteps; i++) {
      halfPts.push(evalCubic(lower, i / lowerSteps));
    }
    // From R (t=0) to bottom tip midpoint (t=0.5, inclusive)
    for (let i = 0; i <= botSteps; i++) {
      const t = 0.5 * (i / botSteps);
      halfPts.push(evalQuad(rPt, mBot, rMirror, t));
    }
  } else {
    const upperSteps = Math.max(2, Math.round(halfCount * 0.5));
    const lowerSteps = Math.max(2, halfCount - upperSteps);
    for (let i = 0; i < upperSteps; i++) {
      halfPts.push(evalCubic(upper, i / upperSteps));
    }
    for (let i = 0; i <= lowerSteps; i++) {
      halfPts.push(evalCubic(lower, i / lowerSteps));
    }
  }

  // Build clockwise closed loop: [0] = top cleft midpoint, [halfPts.length - 1] = bottom tip midpoint
  const full: Point[] = [];
  for (let i = 0; i < halfPts.length; i++) {
    full.push(halfPts[i]);
  }
  for (let i = halfPts.length - 2; i >= 1; i--) {
    full.push({ x: -halfPts[i].x, y: halfPts[i].y });
  }
  return full;
}

export function buildHeartCorners(
  center: Point,
  rx: number,
  ry: number,
  rotation: number,
  segments = 96,
  options: HeartBuildOptions = {},
): Point[] {
  const axes = heartAxes({ rx, ry, rotation, axisX: options.axisX, axisY: options.axisY });
  const unit = buildNormalizedHeartCurve(options.bottomFullness ?? 0, options.cornerRoundness ?? 0, segments);
  return unit.map((p) => ({
    x: center.x + p.x * axes.x.x + p.y * axes.y.x,
    y: center.y + p.x * axes.x.y + p.y * axes.y.y,
  }));
}

export function buildArrowPoints(
  start: Point,
  end: Point,
  headLength?: number,
  headWidth?: number,
): Point[] {
  const shaft = distance(start, end);
  if (shaft < 1e-6) return [start, end];
  const ang = direction(start, end);
  const hLen = headLength ?? clamp(shaft * 0.28, 0.06, shaft * 0.45);
  const hWid = headWidth ?? hLen * 0.72;
  const base = polar(end, -hLen, ang);
  const perpX = -Math.sin(ang) * hWid;
  const perpY = Math.cos(ang) * hWid;
  const leftWing = { x: base.x + perpX, y: base.y + perpY };
  const rightWing = { x: base.x - perpX, y: base.y - perpY };
  return [start, end, leftWing, end, rightWing];
}

function fitStar(loop: readonly Point[], trace: readonly Point[], strict: boolean): Extract<QuickShapeCandidate, { kind: 'star' }> | null {
  if (loop.length < 16) return null;
  const center = meanPoint(loop);
  const radii = loop.map((p) => distance(p, center));
  let maxR = 0;
  let minR = Infinity;
  let maxIdx = 0;
  for (let i = 0; i < radii.length; i++) {
    if (radii[i] > maxR) { maxR = radii[i]; maxIdx = i; }
    if (radii[i] < minR) minR = radii[i];
  }
  if (maxR < 0.08) return null;
  const ratio = minR / maxR;
  if (strict && (ratio > 0.72 || ratio < 0.14)) return null;

  const baseAngle = direction(center, loop[maxIdx]);
  const innerRatio = clamp(strict ? ratio : 0.42, 0.28, 0.56);
  let bestScore = -1;
  let best: Extract<QuickShapeCandidate, { kind: 'star' }> | null = null;
  const stepCount = strict ? 12 : 6;
  for (let k = 0; k < stepCount; k++) {
    const rot = baseAngle + ((k - stepCount / 2) * (TAU / 5)) / stepCount;
    const corners = buildStarCorners(center, maxR * 0.96, maxR * innerRatio, rot, 5);
    const err = polygonErrors(trace, corners);
    // Bidirectional coverage check: every star tip must be reasonably close to the drawn trace
    let tipErr = 0;
    for (let i = 0; i < corners.length; i += 2) {
      let dMin = Infinity;
      for (let j = 0; j < trace.length; j++) {
        const d = distance(corners[i], trace[j]);
        if (d < dMin) dMin = d;
      }
      tipErr += dMin;
    }
    const meanTipErr = tipErr / 5;
    const combined = err.combined * 0.65 + meanTipErr * 0.65;
    const sc = quality(combined);
    if (sc > bestScore) {
      bestScore = sc;
      best = {
        kind: 'star',
        center,
        outerRadius: maxR * 0.96,
        innerRadius: maxR * innerRatio,
        pointsCount: 5,
        rotation: rot,
        corners,
        score: sc,
      };
    }
  }
  if (!best) return null;
  if (strict && best.score < 1 - 0.145 * tol) return null;
  return best;
}

function fitHeart(loop: readonly Point[], trace: readonly Point[], strict: boolean): Extract<QuickShapeCandidate, { kind: 'heart' }> | null {
  if (loop.length < 16) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of loop) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const rx = (maxX - minX) / 2;
  const ry = (maxY - minY) / 2;
  if (rx < 0.08 || ry < 0.08) return null;
  const aspect = Math.max(rx, ry) / Math.min(rx, ry);
  if (strict && aspect > 1.85) return null;
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };

  let best: Extract<QuickShapeCandidate, { kind: 'heart' }> | null = null;
  const angles = strict ? [-0.35, -0.18, 0, 0.18, 0.35] : [0];
  for (const rot of angles) {
    const corners = buildHeartCorners(center, rx, ry, rot, 40);
    const err = polygonErrors(trace, corners);
    // Check top cleft & bottom tip presence in strict mode so circles/triangles don't trigger heart
    if (strict) {
      const topCleft = corners[0];
      const bottomTip = corners[20];
      let dTop = Infinity;
      let dBot = Infinity;
      for (const p of trace) {
        const dt = distance(p, topCleft);
        const db = distance(p, bottomTip);
        if (dt < dTop) dTop = dt;
        if (db < dBot) dBot = db;
      }
      if (dTop > Math.max(rx, ry) * 0.28 || dBot > Math.max(rx, ry) * 0.28) continue;
    }
    const sc = quality(err.combined);
    if (!best || sc > best.score) {
      best = { kind: 'heart', center, rx, ry, rotation: rot, corners, score: sc };
    }
  }
  if (!best) return null;
  if (strict && best.score < 1 - 0.125 * tol) return null;
  return best;
}

/* ---------- Hearts and stars by hand: found by their build, not by how close they are to a template ---------- */

/** Corners of a closed loop: positions the outline turns sharply at, with the signed turn (window ≈ 4 % each side) */
function loopTurns(loop: readonly Point[]): number[] {
  const n = loop.length;
  const reach = 4;
  return loop.map((p, i) => {
    const a = subtract(p, loop[(i - reach + n) % n]);
    const b = subtract(loop[(i + reach) % n], p);
    return Math.atan2(cross(a, b), dot(a, b));
  });
}

/** Indices of the strongest turns in one direction, at least `apart` samples from each other */
function turnPeaks(turns: readonly number[], sign: number, minTurn: number, apart: number): number[] {
  const n = turns.length;
  const order = turns.map((_, i) => i).filter(i => turns[i] * sign >= minTurn).sort((a, b) => turns[b] * sign - turns[a] * sign);
  const kept: number[] = [];
  for (const i of order) {
    if (kept.every(k => Math.min(Math.abs(k - i), n - Math.abs(k - i)) >= apart)) kept.push(i);
  }
  return kept.sort((a, b) => a - b);
}

/** Five tips spread evenly around: their centre, reach and direction, or null */
function fiveTips(tips: readonly Point[]) {
  if (tips.length !== 5) return null;
  const center = meanPoint(tips);
  const reaches = tips.map(p => distance(p, center));
  const outerRadius = reaches.reduce((a, b) => a + b, 0) / 5;
  if (outerRadius < 0.1 || Math.min(...reaches) < outerRadius * 0.68 || Math.max(...reaches) > outerRadius * 1.36) return null;
  const angles = tips.map(p => direction(center, p)).sort((a, b) => a - b);
  const gaps = angles.map((a, i) => (i === 4 ? angles[0] + TAU : angles[i + 1]) - a);
  if (gaps.some(g => g < TAU / 5 * 0.62 || g > TAU / 5 * 1.4)) return null;
  const sum = angles.reduce((s, a) => ({ x: s.x + Math.cos(5 * a), y: s.y + Math.sin(5 * a) }), { x: 0, y: 0 });
  return { center, outerRadius, rotation: Math.atan2(sum.y, sum.x) / 5 };
}

function drawnStar(loop: readonly Point[], trace: readonly Point[]): Extract<QuickShapeCandidate, { kind: 'star' }> | null {
  const turns = loopTurns(loop);
  const total = turns.reduce((a, b) => a + b, 0);
  const sign = total < 0 ? -1 : 1;
  const tips = turnPeaks(turns, sign, 1.05 / Math.max(0.8, tol), 6);
  const star = fiveTips(tips.map(i => loop[i]));
  if (!star) return null;
  const build = (innerRadius: number, corners: Point[], error: number): Extract<QuickShapeCandidate, { kind: 'star' }> => ({
    kind: 'star', ...star, innerRadius, pointsCount: 5, corners, score: quality(error),
  });
  // Drawn in one go with five crossing lines: the outline goes round twice, straight from tip to tip
  if (Math.abs(Math.abs(angularTravel([...loop, loop[0]], star.center).net) - 2 * TAU) < 0.5) {
    const drawn = tips.map(i => loop[i]);
    const error = polygonErrors(trace, drawn).combined;
    if (error > 0.03 * tol) return null;
    const innerRadius = star.outerRadius * 0.382;
    return build(innerRadius, buildStarCorners(star.center, star.outerRadius, innerRadius, star.rotation), error);
  }
  // Drawn along the outline: between two tips there is one notch, clearly closer to the centre
  const notches = tips.map((from, i) => {
    const to = tips[(i + 1) % 5];
    let nearest = loop[from];
    for (let k = from; k !== to; k = (k + 1) % loop.length) {
      if (distance(loop[k], star.center) < distance(nearest, star.center)) nearest = loop[k];
    }
    return nearest;
  });
  const depths = notches.map(p => distance(p, star.center) / star.outerRadius);
  // A straight side between the tips would pass at cos(36°) = 0.81
  if (Math.max(...depths) > 0.72) return null;
  const drawn = tips.flatMap((i, k) => [loop[i], notches[k]]);
  const error = polygonErrors(trace, drawn).combined;
  if (error > 0.032 * tol) return null;
  const innerRadius = star.outerRadius * clamp(depths.reduce((a, b) => a + b, 0) / 5, 0.28, 0.66);
  return build(innerRadius, buildStarCorners(star.center, star.outerRadius, innerRadius, star.rotation), error);
}

function drawnHeart(loop: readonly Point[], trace: readonly Point[]): Extract<QuickShapeCandidate, { kind: 'heart' }> | null {
  const turns = loopTurns(loop);
  const sign = turns.reduce((a, b) => a + b, 0) < 0 ? -1 : 1;
  const inward = turnPeaks(turns, -sign, 0.6 / Math.max(0.8, tol), 8);
  if (inward.length !== 1) return null;
  const n = loop.length;
  const cleft = inward[0];
  // The tip is the sharpest outward corner on the far side of the cleft
  let tip = -1;
  for (let k = Math.round(n * 0.32); k <= Math.round(n * 0.68); k++) {
    const i = (cleft + k) % n;
    if (tip < 0 || turns[i] * sign > turns[tip] * sign) tip = i;
  }
  if (turns[tip] * sign < 0.7 / Math.max(0.8, tol)) return null;
  const axis = direction(loop[tip], loop[cleft]);
  // Heart-local frame: x to the right, y down from the cleft to the tip
  const rotation = wrapAngle(axis + Math.PI / 2);
  const origin = loop[cleft];
  const local = loop.map(p => rotate(subtract(p, origin), -rotation));
  const side = (step: number) => {
    const points: Point[] = [];
    for (let i = cleft; i !== tip; i = (i + step + n) % n) points.push(local[i]);
    return [...points, local[tip]];
  };
  const [a, b] = [side(1), side(-1)].map(points => ({
    points,
    out: points.reduce((best, p) => Math.abs(p.x) > Math.abs(best.x) ? p : best),
    top: points.reduce((best, p) => p.y < best.y ? p : best),
  }));
  if (a.out.x * b.out.x >= 0) return null;
  const width = Math.abs(a.out.x - b.out.x);
  const height = local[tip].y - Math.min(a.top.y, b.top.y);
  if (width < 0.16 || height < 0.16 || width / height > 2.2 || height / width > 2) return null;
  // Both lobes rise above the cleft, and the two halves are roughly each other's mirror
  if (-a.top.y < height * 0.04 || -b.top.y < height * 0.04) return null;
  if (Math.min(Math.abs(a.out.x), Math.abs(b.out.x)) < width * 0.3) return null;
  const even = (points: Point[]) => resample(points, cumulativeLengths(points), 24);
  const [left, right] = [even(a.points), even(b.points)];
  const mirror = left.reduce((sum, p, i) => sum + Math.hypot(p.x + right[i].x, p.y - right[i].y), 0) / left.length;
  if (mirror > 0.13 * tol) return null;
  // Straight edges with a pointed shoulder on each side are a chevron, not lobes
  const shoulders = turnPeaks(turns, sign, 1.15, 6).filter(i => Math.min(Math.abs(i - tip), n - Math.abs(i - tip)) > 5);
  if (shoulders.length >= 2) return null;
  // Nearly everybody means an upright heart: a slight lean is the hand, not the shape
  const lean = Math.abs(rotation) < 14 * Math.PI / 180 ? 0 : rotation;
  const framed = loop.map(p => rotate(p, -lean));
  const xs = framed.map(p => p.x);
  const ys = framed.map(p => p.y);
  const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  const center = rotate({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, lean);
  const rx = (box.maxX - box.minX) / 2;
  const ry = (box.maxY - box.minY) / 2;
  const corners = buildHeartCorners(center, rx, ry, lean, 96);
  return { kind: 'heart', center, rx, ry, rotation: lean, corners, score: quality(polygonErrors(trace, corners).combined) };
}

function forcedArrow(points: readonly Point[]): Extract<QuickShapeCandidate, { kind: 'arrow' }> | null {
  if (points.length < 2) return null;
  const start = points[0];
  const end = points[points.length - 1];
  const shaft = distance(start, end);
  if (shaft < 0.05) return null;
  const headLength = clamp(shaft * 0.26, 0.06, shaft * 0.42);
  const headWidth = headLength * 0.7;
  const arrowPts = buildArrowPoints(start, end, headLength, headWidth);
  const score = quality(errors(points, (p) => {
    let best = Infinity;
    for (let i = 0; i < arrowPts.length - 1; i++) {
      const d = pointToSegment(p, arrowPts[i], arrowPts[i + 1]);
      if (d < best) best = d;
    }
    return best;
  }).combined);
  return { kind: 'arrow', start, end, headLength, headWidth, points: arrowPts, score };
}

function recognizeArrow(points: readonly Point[]): Extract<QuickShapeCandidate, { kind: 'arrow' }> | null {
  if (points.length < 6) return null;
  const start = points[0];
  // Find the farthest point from start (the candidate arrow tip)
  let tipIdx = 0;
  let maxDist = 0;
  for (let i = 1; i < points.length; i++) {
    const d = distance(start, points[i]);
    if (d > maxDist) {
      maxDist = d;
      tipIdx = i;
    }
  }
  // Tip must occur after at least 40% of the stroke, with a non-trivial head segment remaining after it
  if (maxDist < 0.25 || tipIdx < Math.floor(points.length * 0.35) || tipIdx > points.length - 3) return null;
  const end = points[tipIdx];
  const shaftSlice = points.slice(0, tipIdx + 1);
  const headSlice = points.slice(tipIdx);
  const shaftErr = errors(shaftSlice, (p) => pointToSegment(p, start, end));
  if (shaftErr.combined > 0.08 * tol) return null;

  const shaftAngle = direction(start, end);
  // Head segment must fold back along the shaft (angle between shaft forward and tip->wing vector > 110 deg)
  let maxWingDist = 0;
  let wingOk = false;
  for (let i = 1; i < headSlice.length; i++) {
    const d = distance(end, headSlice[i]);
    if (d > maxWingDist) maxWingDist = d;
    if (d > maxDist * 0.1) {
      const wAng = Math.abs(wrapAngle(direction(end, headSlice[i]) - shaftAngle));
      if (wAng > 1.85 && wAng < 2.98) wingOk = true;
    }
  }
  if (!wingOk || maxWingDist < maxDist * 0.12 || maxWingDist > maxDist * 0.65) return null;

  const headLength = clamp(maxWingDist * 0.85, maxDist * 0.14, maxDist * 0.42);
  const headWidth = headLength * 0.72;
  const arrowPts = buildArrowPoints(start, end, headLength, headWidth);
  const headErr = errors(headSlice, (p) => Math.min(
    pointToSegment(p, arrowPts[1], arrowPts[2]),
    pointToSegment(p, arrowPts[3], arrowPts[4]),
  ));
  const combined = shaftErr.combined * 0.55 + headErr.combined * 0.45;
  if (combined > 0.11 * tol) return null;
  return { kind: 'arrow', start, end, headLength, headWidth, points: arrowPts, score: quality(combined) };
}

function forcedClosed(trace: readonly Point[], loop: readonly Point[], primary: QuickShapeCandidate | null) {
  const result: QuickShapeCandidate[] = [];
  const box = primary && (primary.kind === 'rectangle' || primary.kind === 'square')
    ? { center: primary.center, width: primary.width, height: primary.height, rotation: primary.rotation }
    : boundingRectangle(loop);
  const score = (corners: readonly Point[]) => quality(polygonErrors(trace, corners).combined);
  if (box.width > 0.02 && box.height > 0.02) {
    const corners = rectangleCorners(box.center, box.width, box.height, box.rotation);
    result.push({ kind: 'rectangle', ...box, corners, score: score(corners) });
    const side = (box.width + box.height) / 2;
    const square = rectangleCorners(box.center, side, side, box.rotation);
    result.push({ kind: 'square', center: box.center, width: side, height: side, rotation: box.rotation, corners: square, score: score(square) });
  }
  const ellipse = fitEllipse(trace);
  if (ellipse) {
    const perimeter = Array.from({ length: FIT_INTERVALS }, (_, i) => ellipsePoint(ellipse, i * TAU / FIT_INTERVALS));
    result.push({ kind: 'ellipse', ...ellipse, score: quality(polygonErrors(trace, perimeter).combined) });
  } else if (box.width > 0.02 && box.height > 0.02) {
    result.push({ kind: 'ellipse', center: box.center, rx: box.width / 2, ry: box.height / 2, rotation: box.rotation, score: 0 });
  }
  const centre = meanPoint(loop);
  const radius = loop.reduce((sum, p) => sum + distance(p, centre), 0) / loop.length;
  if (radius > 0.01) {
    result.push({
      kind: 'circle', center: centre, radius, rotation: direction(centre, trace[0]),
      score: quality(errors(trace, p => Math.abs(distance(p, centre) - radius)).combined),
    });
  }
  const polygon = recognizePolygon(loop, trace);
  if (polygon) {
    result.push(polygon);
    // A drawn rectangle can still be kept as the free four-corner shape it was drawn as
    if (polygon.kind === 'rectangle' || polygon.kind === 'square') result.push({ kind: 'quadrilateral', corners: polygon.corners, score: polygon.score });
  }
  else if (box.width > 0.02 && box.height > 0.02) {
    const corners = rectangleCorners(box.center, box.width, box.height, box.rotation);
    result.push({ kind: 'quadrilateral', corners, score: score(corners) });
  }
  const many = fitManyGon(loop, trace, false);
  if (many) result.push(many);
  const star = fitStar(loop, trace, false);
  if (star) result.push(star);
  const heart = fitHeart(loop, trace, false);
  if (heart) result.push(heart);
  return result;
}

function preferred(primary: QuickShapeCandidate | null, options?: QuickShapeRecognizeOptions) {
  return primary && (!options?.enabled || options.enabled.has(primary.kind)) ? primary : null;
}

function recognizeNormalized(t: Trace): QuickShapeCandidate | null {
  if (t.closed) {
    const drawn = drawnHeart(t.loop, t.trace) ?? drawnStar(t.loop, t.trace);
    if (drawn) return drawn;
    const star = fitStar(t.loop, t.trace, true);
    const heart = fitHeart(t.loop, t.trace, true);
    const polygon = recognizePolygon(t.loop, t.trace);
    const oval = recognizeOval(t.trace);
    const shape = polygon && (!oval || polygon.score >= oval.score + 0.025) ? polygon : oval;
    if (star && (!shape || star.score >= shape.score + 0.015)) return star;
    if (heart && (!shape || heart.score >= shape.score + 0.02)) return heart;
    // Five or more real corners fit far better as a polygon than as an oval
    const many = fitManyGon(t.loop, t.trace, true);
    if (many && (!shape || (shape.kind !== 'triangle' && shape.kind !== 'quadrilateral' &&
      shape.kind !== 'rectangle' && many.score >= shape.score + 0.03))) return many;
    return shape;
  }
  const arrow = recognizeArrow(t.normalized);
  if (arrow) return arrow;
  return recognizeOpen(t.normalized, t.pathLength) ?? fitPolyline(t.normalized, true) ?? fitCurve(t.normalized, true);
}

function withTolerance<T>(options: QuickShapeRecognizeOptions | undefined, run: () => T): T {
  const previous = tol;
  tol = Number.isFinite(options?.tolerance) ? clamp(options!.tolerance!, 0.3, 3) : 1;
  try {
    return run();
  } finally {
    tol = previous;
  }
}

/**
 * The shape a held stroke snaps to, or null. With options.enabled, a recognised kind the user turned
 * off gives way to the best allowed alternative that still fits the stroke reasonably.
 */
export function recognizeQuickShape(
  points: ReadonlyArray<QuickShapePoint>, options?: QuickShapeRecognizeOptions,
): QuickShapeCandidate | null {
  return quickShapeCandidates(points, options).primary;
}

/**
 * The recognised shape plus every alternative the candidate bar offers for this stroke, in canvas
 * coordinates. Alternatives are forced fits (a line between the ends, the bounding rectangle, …).
 */
export function quickShapeCandidates(
  points: ReadonlyArray<QuickShapePoint>, options?: QuickShapeRecognizeOptions,
): { primary: QuickShapeCandidate | null; candidates: QuickShapeCandidate[] } {
  return withTolerance(options, () => {
    const t = analyzeTrace(points);
    if (!t) return { primary: null, candidates: [] };
    const recognised = recognizeNormalized(t);
    const alternatives = t.closed
      ? forcedClosed(t.trace, t.loop, recognised)
      : [forcedLine(t.normalized), forcedArrow(t.normalized), forcedArc(t.normalized), fitCurve(t.normalized, false), fitPolyline(t.normalized, false)]
        .filter((c): c is QuickShapeCandidate => c !== null);
    const allowed = (c: QuickShapeCandidate) => !options?.enabled || options.enabled.has(c.kind);
    let primary = preferred(recognised, options);
    if (!primary && recognised) {
      // The recognised kind is turned off: take the closest allowed alternative if it still fits
      const fallback = alternatives.filter(allowed).sort((a, b) => b.score - a.score)[0];
      primary = fallback && fallback.score >= 0.55 ? fallback : null;
    }
    const seen = new Set<QuickShapeKind>();
    const candidates: QuickShapeCandidate[] = [];
    for (const c of [primary, ...alternatives]) {
      if (!c || seen.has(c.kind) || !allowed(c)) continue;
      seen.add(c.kind);
      candidates.push(c);
    }
    return {
      primary: primary ? toCanvasShape(primary, t) : null,
      candidates: candidates.map(c => toCanvasShape(c, t)),
    };
  });
}

/** x' = a·x + c·y + e, y' = b·x + d·y + f (the canvas / DOMMatrix convention) */
export interface Affine { a: number; b: number; c: number; d: number; e: number; f: number }

export const applyAffine = (m: Affine, p: Point): Point => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });

/** Singular values and the angles of an affine's linear part: m = R(θ)·diag(s1, s2)·R(φ)ᵀ */
function decompose2x2(a: number, b: number, c: number, d: number) {
  // Columns are the images of the x and y axes
  const e = (a + d) / 2; const f = (a - d) / 2; const g = (b + c) / 2; const h = (b - c) / 2;
  const q = Math.hypot(e, h); const r = Math.hypot(f, g);
  const a1 = Math.atan2(g, f); const a2 = Math.atan2(h, e);
  return { s1: q + r, s2: q - r, theta: (a2 + a1) / 2, phi: (a2 - a1) / 2 };
}

/** The ellipse (or circle) an affine maps a rotated ellipse onto */
function transformEllipse(center: Point, rx: number, ry: number, rotation: number, m: Affine) {
  // A = M·R(rotation)·diag(rx, ry), the matrix whose columns are the conjugate semi-axes
  const cos = Math.cos(rotation); const sin = Math.sin(rotation);
  const ux = { x: m.a * cos * rx + m.c * sin * rx, y: m.b * cos * rx + m.d * sin * rx };
  const uy = { x: (-m.a * sin + m.c * cos) * ry, y: (-m.b * sin + m.d * cos) * ry };
  const { s1, s2, theta } = decompose2x2(ux.x, ux.y, uy.x, uy.y);
  return { center: applyAffine(m, center), rx: Math.abs(s1), ry: Math.abs(s2), rotation: theta };
}

const isSimilarity = (m: Affine) =>
  Math.abs(m.a - m.d) < 1e-9 * (Math.abs(m.a) + Math.abs(m.d) + 1) && Math.abs(m.b + m.c) < 1e-9 * (Math.abs(m.b) + Math.abs(m.c) + 1);

/**
 * The shape mapped by an affine (move / scale / rotate / skew). A kind that cannot survive the map
 * changes: a skewed rectangle becomes a quadrilateral, a stretched circle an ellipse; an arc keeps
 * its ends and midpoint and passes through them again.
 */
export function transformQuickShape(shape: QuickShapeCandidate, m: Affine): QuickShapeCandidate {
  const map = (p: Point) => applyAffine(m, p);
  const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  switch (shape.kind) {
    case 'line': {
      const start = map(shape.start); const end = map(shape.end);
      return { ...shape, start, end, length: distance(start, end) };
    }
    case 'arc': {
      const arc = arcThroughPoints(map(shape.start), map(arcMidpoint(shape)), map(shape.end));
      return arc ? { ...arc, score: shape.score } : { kind: 'line', start: map(shape.start), end: map(shape.end), length: distance(map(shape.start), map(shape.end)), score: shape.score };
    }
    case 'curve':
    case 'polyline':
      return { ...shape, points: shape.points.map(map) };
    case 'arrow': {
      const start = map(shape.start);
      const end = map(shape.end);
      const headLength = shape.headLength * scale;
      const headWidth = shape.headWidth * scale;
      return { ...shape, start, end, headLength, headWidth, points: buildArrowPoints(start, end, headLength, headWidth) };
    }
    case 'star': {
      const corners = shape.corners.map(map);
      const center = map(shape.center);
      return {
        ...shape,
        center,
        outerRadius: shape.outerRadius * scale,
        innerRadius: shape.innerRadius * scale,
        rotation: shape.rotation + Math.atan2(m.b, m.a),
        corners,
      };
    }
    case 'heart': {
      const axes = heartAxes(shape);
      const mapVec = (v: Point): Point => ({ x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y });
      const nx = mapVec(axes.x);
      const ny = mapVec(axes.y);
      const center = map(shape.center);
      const rx = Math.max(MIN_DIMENSION, Math.hypot(nx.x, nx.y));
      const ry = Math.max(MIN_DIMENSION, Math.hypot(ny.x, ny.y));
      const rotation = Math.atan2(nx.y, nx.x);
      const orthoRightHanded = cross(nx, ny) > 0 && Math.abs(dot(nx, ny)) / Math.max(1e-9, rx * ry) < 1e-4;
      const axisX = orthoRightHanded ? undefined : nx;
      const axisY = orthoRightHanded ? undefined : ny;
      const corners = buildHeartCorners(center, rx, ry, rotation, 96, {
        bottomFullness: shape.bottomFullness,
        cornerRoundness: shape.cornerRoundness,
        axisX,
        axisY,
      });
      const next: Extract<QuickShapeCandidate, { kind: 'heart' }> = {
        ...shape,
        center,
        rx,
        ry,
        rotation,
        corners,
      };
      if (axisX && axisY) {
        next.axisX = axisX;
        next.axisY = axisY;
      } else {
        delete next.axisX;
        delete next.axisY;
      }
      return next;
    }
    case 'polygon':
      return { ...shape, corners: shape.corners.map(map) };
    case 'triangle':
      return { ...shape, corners: shape.corners.map(map) as Triangle };
    case 'quadrilateral':
      return { ...shape, corners: shape.corners.map(map) as Quad };
    case 'circle':
      if (isSimilarity(m)) {
        return { ...shape, center: map(shape.center), radius: shape.radius * scale, rotation: shape.rotation + Math.atan2(m.b, m.a) };
      }
      return { kind: 'ellipse', ...transformEllipse(shape.center, shape.radius, shape.radius, shape.rotation, m), score: shape.score };
    case 'ellipse':
      return { ...shape, ...transformEllipse(shape.center, shape.rx, shape.ry, shape.rotation, m) };
    case 'rectangle':
    case 'square': {
      const corners = shape.corners.map(map) as Quad;
      const e0 = subtract(corners[1], corners[0]);
      const e1 = subtract(corners[2], corners[1]);
      const width = Math.hypot(e0.x, e0.y);
      const height = Math.hypot(e1.x, e1.y);
      if (!width || !height || Math.abs(dot(e0, e1)) / (width * height) > 1e-6) {
        return { kind: 'quadrilateral', corners, score: shape.score, ...(shape.cornerRoundness !== undefined ? { cornerRoundness: shape.cornerRoundness } : {}) };
      }
      const kind = shape.kind === 'square' && Math.abs(width - height) <= 1e-6 * Math.max(width, height) ? 'square' : 'rectangle';
      return { ...shape, kind, corners, width, height, center: meanPoint(corners), rotation: direction(corners[0], corners[1]) };
    }
  }
}

/** Points that outline the shape (for bounding boxes and hit tests), in canvas coordinates */
export function quickShapeOutline(shape: QuickShapeCandidate): Point[] {
  switch (shape.kind) {
    case 'line': return [shape.start, shape.end];
    case 'polyline': case 'arrow': return [...shape.points];
    case 'curve': return curvePolyline(shape.points, 16);
    case 'triangle': case 'quadrilateral': case 'polygon': case 'rectangle': case 'square': case 'star': case 'heart':
      return [...shape.corners];
    default: {
      // Arcs, circles and ellipses: sample the curve itself
      return sampleQuickShapePoints(shape, Math.max(1, quickShapeSize(shape) / 48)).map(({ x, y }) => ({ x, y }));
    }
  }
}

/** A rough size (largest extent) of the shape, for spacing and handle tolerances */
export function quickShapeSize(shape: QuickShapeCandidate): number {
  switch (shape.kind) {
    case 'line': return shape.length;
    case 'arc': return 2 * shape.radius;
    case 'circle': return 2 * shape.radius;
    case 'ellipse': return 2 * Math.max(shape.rx, shape.ry);
    default: {
      const pts = shape.kind === 'curve' || shape.kind === 'polyline' || shape.kind === 'arrow' ? shape.points : shape.corners;
      const xs = pts.map(p => p.x); const ys = pts.map(p => p.y);
      return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    }
  }
}

function polygonCentroid(corners: readonly Point[]): Point {
  const origin = corners[0];
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 1; i < corners.length - 1; i++) {
    const a = subtract(corners[i], origin);
    const b = subtract(corners[i + 1], origin);
    const weight = cross(a, b);
    area += weight;
    x += (a.x + b.x) * weight;
    y += (a.y + b.y) * weight;
  }
  return area ? { x: origin.x + x / (3 * area), y: origin.y + y / (3 * area) } : meanPoint(corners);
}

export function adjustQuickShapeByPointer(
  initial: QuickShapeCandidate, anchor: Point, pointer: Point, snapAngle15 = false,
): QuickShapeCandidate {
  if (!finitePoint(pointer) || !finitePoint(anchor)) return initial;
  if (initial.kind === 'curve' || initial.kind === 'polyline') {
    // Like a line: the start stays, the far end follows the pointer, the rest scales and turns along
    const start = initial.points[0];
    const end = initial.points[initial.points.length - 1];
    const chord = distance(start, end);
    const dragLength = distance(start, pointer);
    if (!chord || !Number.isFinite(dragLength) || dragLength > Number.MAX_SAFE_INTEGER) return initial;
    const oldAngle = direction(start, end);
    const angle = snapAngle(dragLength > 0 ? direction(start, pointer) : oldAngle, snapAngle15);
    const scale = Math.max(MIN_DIMENSION, dragLength) / chord;
    const turn = angle - oldAngle;
    const cos = Math.cos(turn) * scale;
    const sin = Math.sin(turn) * scale;
    return transformQuickShape(initial, {
      a: cos, b: sin, c: -sin, d: cos,
      e: start.x - cos * start.x + sin * start.y, f: start.y - sin * start.x - cos * start.y,
    });
  }
  if (initial.kind === 'line' || initial.kind === 'arc' || initial.kind === 'arrow') {
    const { start } = initial;
    const dragLength = distance(start, pointer);
    if (!Number.isFinite(dragLength) || dragLength > Number.MAX_SAFE_INTEGER) return initial;
    const oldAngle = direction(start, initial.end);
    const angle = snapAngle(dragLength > 0 ? direction(start, pointer) : oldAngle, snapAngle15);
    if (initial.kind === 'line') {
      const length = Math.max(MIN_DIMENSION, dragLength);
      return { ...initial, length, end: polar(start, length, angle) };
    }
    if (initial.kind === 'arrow') {
      const length = Math.max(MIN_DIMENSION, dragLength);
      const end = polar(start, length, angle);
      const ratio = initial.headLength / Math.max(1, distance(initial.start, initial.end));
      const headLength = clamp(length * ratio, 4, length * 0.45);
      const headWidth = headLength * (initial.headWidth / Math.max(1, initial.headLength));
      return { ...initial, end, headLength, headWidth, points: buildArrowPoints(start, end, headLength, headWidth) };
    }
    const chord = distance(start, initial.end);
    if (!chord || !initial.radius) return initial;
    const length = Math.max(MIN_DIMENSION, MIN_DIMENSION * chord / initial.radius, dragLength);
    const scale = length / chord;
    const turn = angle - oldAngle;
    const offset = rotate(subtract(initial.center, start), turn);
    const center = { x: start.x + offset.x * scale, y: start.y + offset.y * scale };
    const radius = initial.radius * scale;
    if (!finitePoint(center) || !Number.isFinite(radius)) return initial;
    return {
      ...initial, center, radius, end: polar(start, length, angle),
      startAngle: initial.startAngle + turn, endAngle: initial.endAngle + turn,
    };
  }

  const center = 'center' in initial ? initial.center : polygonCentroid(initial.corners);
  const before = distance(center, anchor);
  const after = distance(center, pointer);
  if (!Number.isFinite(before) || !Number.isFinite(after) || after > Number.MAX_SAFE_INTEGER) return initial;
  if (initial.kind === 'circle') {
    const rotation = snapAngle(after ? direction(center, pointer) : initial.rotation, snapAngle15);
    return { ...initial, radius: Math.max(MIN_DIMENSION, after), rotation };
  }
  const minDimension = initial.kind === 'ellipse' ? Math.min(initial.rx, initial.ry)
    : Math.min(...initial.corners.map((p, i, corners) => distance(p, corners[(i + 1) % corners.length])));
  if (!minDimension) return initial;
  const baseline = before >= 1 ? before : initial.kind === 'ellipse' ? initial.rx : Math.max(...initial.corners.map(p => distance(center, p)));
  const scale = Math.max(MIN_DIMENSION / minDimension, after / baseline);
  const originalAngle = 'rotation' in initial ? initial.rotation : direction(center, initial.corners[0]);
  const turn = before >= 1 && after ? wrapAngle(direction(center, pointer) - direction(center, anchor)) : 0;
  const rotation = snapAngle(originalAngle + turn, snapAngle15);
  if (initial.kind === 'ellipse') {
    const rx = initial.rx * scale;
    const ry = initial.ry * scale;
    return Number.isFinite(rx) && Number.isFinite(ry) ? { ...initial, rx, ry, rotation } : initial;
  }
  if (initial.kind === 'heart') {
    const delta = rotation - originalAngle;
    const axes = heartAxes(initial);
    const nx = rotate({ x: axes.x.x * scale, y: axes.x.y * scale }, delta);
    const ny = rotate({ x: axes.y.x * scale, y: axes.y.y * scale }, delta);
    const rx = Math.max(MIN_DIMENSION, Math.hypot(nx.x, nx.y));
    const ry = Math.max(MIN_DIMENSION, Math.hypot(ny.x, ny.y));
    const orthoRightHanded = cross(nx, ny) > 0 && Math.abs(dot(nx, ny)) / Math.max(1e-9, rx * ry) < 1e-4;
    const axisX = orthoRightHanded ? undefined : nx;
    const axisY = orthoRightHanded ? undefined : ny;
    if (!finitePoint(nx) || !finitePoint(ny)) return initial;
    const next: Extract<QuickShapeCandidate, { kind: 'heart' }> = {
      ...initial,
      rx,
      ry,
      rotation: Math.atan2(nx.y, nx.x),
      corners: buildHeartCorners(center, rx, ry, Math.atan2(nx.y, nx.x), 96, {
        bottomFullness: initial.bottomFullness,
        cornerRoundness: initial.cornerRoundness,
        axisX,
        axisY,
      }),
    };
    if (axisX && axisY) {
      next.axisX = axisX;
      next.axisY = axisY;
    } else {
      delete next.axisX;
      delete next.axisY;
    }
    return next;
  }
  if (initial.kind === 'star') {
    const outerRadius = initial.outerRadius * scale;
    const innerRadius = initial.innerRadius * scale;
    const corners = initial.corners.map(p => {
      const offset = rotate(subtract(p, center), rotation - originalAngle);
      return { x: center.x + offset.x * scale, y: center.y + offset.y * scale };
    });
    if (!corners.every(finitePoint) || !Number.isFinite(outerRadius) || !Number.isFinite(innerRadius)) return initial;
    return { ...initial, outerRadius, innerRadius, rotation, corners };
  }
  const corners = initial.corners.map(p => {
    const offset = rotate(subtract(p, center), rotation - originalAngle);
    return { x: center.x + offset.x * scale, y: center.y + offset.y * scale };
  });
  if (!corners.every(finitePoint)) return initial;
  if (initial.kind === 'rectangle' || initial.kind === 'square') {
    return { ...initial, corners: corners as Quad, rotation, width: initial.width * scale, height: initial.height * scale };
  }
  return { ...initial, corners } as typeof initial;
}

function ellipsePoint(shape: { center: Point; rx: number; ry: number; rotation: number }, angle: number): Point {
  const offset = rotate({ x: shape.rx * Math.cos(angle), y: shape.ry * Math.sin(angle) }, shape.rotation);
  return { x: shape.center.x + offset.x, y: shape.center.y + offset.y };
}

function sampleStraightPath(vertices: readonly Point[], closed: boolean, spacing: number): Point[] {
  const countVerts = vertices.length;
  if (countVerts === 0) return [];
  if (countVerts === 1) return [vertices[0]];
  const points: Point[] = [];
  const segCount = closed ? countVerts : countVerts - 1;
  for (let i = 0; i < segCount; i++) {
    const start = vertices[i];
    const end = vertices[(i + 1) % countVerts];
    const count = clamp(Math.ceil(distance(start, end) / spacing), 1, MAX_SAMPLES);
    for (let j = 0; j < count; j++) points.push(lerp(start, end, j / count));
  }
  points.push(closed ? points[0] : vertices[countVerts - 1]);
  return points;
}

function sampleRoundedPath(vertices: readonly Point[], closed: boolean, roundness: number, spacing: number): Point[] {
  const r = clamp(Number.isFinite(roundness) ? roundness : 0, 0, 1);
  const n = vertices.length;
  if (r <= 1e-4 || n < 3) return sampleStraightPath(vertices, closed, spacing);

  const steps = (length: number) => clamp(Math.ceil(length / spacing), 1, MAX_SAMPLES);
  const corners: Array<{ a: Point; b: Point; arc: Point[] }> = [];

  for (let i = 0; i < n; i++) {
    const p = vertices[i];
    if (!closed && (i === 0 || i === n - 1)) {
      corners.push({ a: p, b: p, arc: [p] });
      continue;
    }
    const prev = vertices[(i - 1 + n) % n];
    const next = vertices[(i + 1) % n];
    const u = subtract(prev, p);
    const v = subtract(next, p);
    const l1 = Math.hypot(u.x, u.y);
    const l2 = Math.hypot(v.x, v.y);
    const d = r * 0.5 * Math.min(l1, l2);
    if (l1 < 1e-6 || l2 < 1e-6 || d < 1e-4) {
      corners.push({ a: p, b: p, arc: [p] });
      continue;
    }
    const uHat = { x: u.x / l1, y: u.y / l1 };
    const vHat = { x: v.x / l2, y: v.y / l2 };
    const a = { x: p.x + uHat.x * d, y: p.y + uHat.y * d };
    const b = { x: p.x + vHat.x * d, y: p.y + vHat.y * d };
    const theta = Math.acos(clamp(dot(uHat, vHat), -1, 1));
    let arc: Point[];
    if (theta > 0.01 && Math.PI - theta > 0.01) {
      const halfTheta = theta / 2;
      const radius = d * Math.tan(halfTheta);
      const distCenter = d / Math.cos(halfTheta);
      const bis = { x: uHat.x + vHat.x, y: uHat.y + vHat.y };
      const bisLen = Math.hypot(bis.x, bis.y);
      if (bisLen > 1e-6 && Number.isFinite(radius) && Number.isFinite(distCenter)) {
        const cx = p.x + (bis.x / bisLen) * distCenter;
        const cy = p.y + (bis.y / bisLen) * distCenter;
        const startAng = Math.atan2(a.y - cy, a.x - cx);
        const endAng = Math.atan2(b.y - cy, b.x - cx);
        const sweep = wrapAngle(endAng - startAng);
        const count = Math.max(2, steps(radius * Math.abs(sweep)));
        arc = Array.from({ length: count + 1 }, (_, k) => polar({ x: cx, y: cy }, radius, startAng + sweep * (k / count)));
        arc[0] = a;
        arc[count] = b;
      } else {
        const count = Math.max(2, steps(distance(a, p) + distance(p, b)));
        arc = Array.from({ length: count + 1 }, (_, k) => evalQuad(a, p, b, k / count));
      }
    } else {
      const count = Math.max(2, steps(distance(a, p) + distance(p, b)));
      arc = Array.from({ length: count + 1 }, (_, k) => evalQuad(a, p, b, k / count));
    }
    corners.push({ a, b, arc });
  }

  const points: Point[] = [];
  const pushStraight = (from: Point, to: Point) => {
    const dist = distance(from, to);
    if (dist <= 1e-6) return;
    const count = steps(dist);
    for (let j = 1; j < count; j++) points.push(lerp(from, to, j / count));
  };

  for (let i = 0; i < n; i++) {
    const arc = corners[i].arc;
    for (let j = 0; j < arc.length; j++) {
      if (points.length && distance(points[points.length - 1], arc[j]) <= 1e-6) continue;
      points.push(arc[j]);
    }
    if (closed || i < n - 1) {
      pushStraight(corners[i].b, corners[(i + 1) % n].a);
    }
  }
  if (closed && points.length > 0) {
    points.push(points[0]);
  }
  return points;
}

export function sampleQuickShapePoints(
  shape: QuickShapeCandidate, spacingPx: number, pressure = 0.7,
): Array<{ x: number; y: number; pressure: number }> {
  const spacing = Number.isFinite(spacingPx) ? Math.max(1, spacingPx) : 1;
  const steps = (length: number) => clamp(Math.ceil(length / spacing), 1, MAX_SAMPLES);
  let points: Point[];
  if (shape.kind === 'line') {
    const count = steps(shape.length);
    points = Array.from({ length: count + 1 }, (_, i) => lerp(shape.start, shape.end, i / count));
  } else if (shape.kind === 'circle' || shape.kind === 'arc') {
    const sweep = shape.kind === 'circle' ? TAU : shape.anticlockwise ? -shape.sweep : shape.sweep;
    const angle = shape.kind === 'circle' ? shape.rotation : shape.startAngle;
    const count = Math.max(shape.kind === 'circle' ? 4 : 1, steps(shape.radius * Math.abs(sweep)));
    points = Array.from({ length: count + 1 }, (_, i) => polar(shape.center, shape.radius, angle + sweep * (i / count)));
    points[count] = shape.kind === 'circle' ? points[0] : shape.end;
    if (shape.kind === 'arc') points[0] = shape.start;
  } else if (shape.kind === 'ellipse') {
    const estimate = Math.PI * (3 * (shape.rx + shape.ry) - Math.sqrt((3 * shape.rx + shape.ry) * (shape.rx + 3 * shape.ry)));
    const divisions = clamp(steps(estimate) * 2, FIT_INTERVALS, MAX_SAMPLES);
    const path = Array.from({ length: divisions }, (_, i) => ellipsePoint(shape, i * TAU / divisions));
    path.push(path[0]);
    const lengths = cumulativeLengths(path);
    points = resample(path, lengths, Math.max(4, steps(lengths[lengths.length - 1])));
  } else if (shape.kind === 'heart') {
    const axes = heartAxes(shape);
    const estLen = Math.PI * (3 * (Math.hypot(axes.x.x, axes.x.y) + Math.hypot(axes.y.x, axes.y.y)));
    const divisions = clamp(Math.max(256, steps(estLen) * 2), 256, Math.min(MAX_SAMPLES, 4096));
    const unit = buildNormalizedHeartCurve(shape.bottomFullness ?? 0, shape.cornerRoundness ?? 0, divisions);
    const path = unit.map((p) => ({
      x: shape.center.x + p.x * axes.x.x + p.y * axes.y.x,
      y: shape.center.y + p.x * axes.x.y + p.y * axes.y.y,
    }));
    path.push(path[0]);
    const lengths = cumulativeLengths(path);
    const total = lengths[lengths.length - 1];
    const desired = Math.max(8, steps(total));
    // Resample each symmetric half independently from top cleft (0) to bottom tip (tipIdx)
    // so both halves keep uniform arc spacing and exact sharp/rounded apex preservation.
    const tipIdx = Math.floor(unit.length / 2);
    const rightPath = path.slice(0, tipIdx + 1);
    const leftPath = path.slice(tipIdx);
    const rightLens = cumulativeLengths(rightPath);
    const leftLens = cumulativeLengths(leftPath);
    const halfIntervals = Math.max(4, Math.ceil(desired / 2));
    const rightPts = resample(rightPath, rightLens, halfIntervals);
    const leftPts = resample(leftPath, leftLens, halfIntervals);
    points = [...rightPts.slice(0, -1), ...leftPts];
    points[points.length - 1] = points[0];
  } else if (shape.kind === 'curve') {
    const path = curvePolyline(shape.points, 48);
    const lengths = cumulativeLengths(path);
    points = resample(path, lengths, steps(lengths[lengths.length - 1]));
  } else if (shape.kind === 'polyline') {
    points = sampleRoundedPath(shape.points, false, shape.cornerRoundness ?? 0, spacing);
  } else if (shape.kind === 'arrow') {
    points = sampleStraightPath(shape.points, false, spacing);
  } else {
    points = sampleRoundedPath(shape.corners, true, shape.cornerRoundness ?? 0, spacing);
  }
  const p = Number.isFinite(pressure) ? clamp(pressure, 0, 1) : 0.7;
  return points.map(({ x, y }) => ({ x, y, pressure: p }));
}

export function buildQuickShapeDabs(
  points: ReadonlyArray<{ x: number; y: number; pressure: number }>, size: number, alpha: number, angleRad?: number,
): Float32Array {
  const dabs = new Float32Array(points.length * 7);
  const last = points.length - 1;
  const closed = last > 1 && distance(points[0], points[last]) === 0;
  points.forEach((p, i) => {
    const prev = points[i - 1] ?? points[closed ? last - 1 : i];
    const next = points[i + 1] ?? points[closed ? 1 : i];
    dabs.set([p.x, p.y, size, p.pressure, alpha, angleRad ?? direction(prev, next), 0], i * 7);
  });
  return dabs;
}
