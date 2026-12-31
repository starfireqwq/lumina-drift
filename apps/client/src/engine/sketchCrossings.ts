import { computeStrokeBounds, type VectorAnchor as Point } from '@atelier/shared';
import type { CleanStroke as Stroke } from './sketchCleanup';

type XY = { x: number; y: number };
const key = (p: XY) => Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);
const length = (p: XY) => Math.hypot(p.x, p.y);
const sub = (a: XY, b: XY) => ({ x: a.x - b.x, y: a.y - b.y });
const dist = (a: XY, b: XY) => length(sub(a, b));
const shift = (p: XY, v: XY, t: number) => ({ x: p.x + t * v.x, y: p.y + t * v.y });
const dot = (a: XY, b: XY) => a.x * b.x + a.y * b.y;
const cross = (a: XY, b: XY) => a.x * b.y - a.y * b.x;
const unit = (v: XY) => ({ x: v.x / (length(v) || 1), y: v.y / (length(v) || 1) });
const compatible = (a: Stroke, b: Stroke) => a.color === b.color && a.opacity === b.opacity;
type Arm = { s: Stroke; start: boolean; p: Point; q: Point; dir: XY };
function graph(strokes: Stroke[]) {
  const ends = new Map<string, Arm[]>();
  for (const s of strokes) {
    const ps = s.anchors,
      n = ps.length;
    if (s.closed || n < 2) continue;
    for (const start of [false, true]) {
      const p = ps[start ? 0 : n - 1],
        q = ps[start ? 1 : n - 2];
      const delta = sub({ x: (start ? p.cp2x : p.cp1x) ?? p.x, y: (start ? p.cp2y : p.cp1y) ?? p.y }, p);
      const dir = unit(length(delta) > 0.05 ? delta : sub(q, p));
      const k = key(p);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k)!.push({ s, p, q, start, dir });
    }
  }
  return ends;
}
// Estimate the common centre of an overlap from the native ink. The three
// separable blur kernels are evaluated only near a possible crossing, without
// allocating full-frame copies or filling the space between close contours.
const kernels = [
  [1, 2, 1],
  [1, 4, 6, 4, 1],
  [1, 3, 6, 9, 10, 9, 6, 3, 1],
];
function overlapCentre(ink: Uint8Array, w: number, p: XY, q: XY) {
  const mid = shift(p, sub(q, p), 0.5);
  const axis = unit(sub(q, p));
  const height = ink.length / (w * 4);
  const alpha = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= height ? 0 : ink[(y * w + x) * 4 + 3]);
  const peaks = kernels.map((kernel) => {
    let mass = 0,
      sx = 0,
      sy = 0;
    const r = kernel.length >> 1;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++) {
        const x = Math.round(mid.x) + i,
          y = Math.round(mid.y) + j;
        let sum = 0;
        for (let v = -r; v <= r; v++)
          for (let u = -r; u <= r; u++) sum += kernel[u + r] * kernel[v + r] * alpha(x + u, y + v);
        const weight = sum ** 3;
        mass += weight;
        sx += weight * x;
        sy += weight * y;
      }
    return mass ? { x: sx / mass, y: sy / mass } : mid;
  });
  const median = (axis: 'x' | 'y') => peaks.map((v) => v[axis]).sort((a, b) => a - b)[1];
  const c = { x: median('x'), y: median('y') };
  const normal = { x: -axis.y, y: axis.x };
  const at = (v: number) => alpha(Math.round(c.x + v * normal.x), Math.round(c.y + v * normal.y));
  if (at(0) < 90 || Math.min(at(1), at(-1)) < 60 || at(0) < 0.95 * Math.max(at(-4), at(4))) return;
  return c;
}

// A thinning pass can turn a broad X into two three-way forks with a
// spurious shared segment. Route each arm through the intersection only
// when all four approach directions independently support the pairing.
function openCrossings(strokes: Stroke[], ink: Uint8Array, w: number, scale: number) {
  const ends = graph(strokes),
    used = new Set<Stroke>();
  const changed = new Set<Stroke>();
  for (const s of strokes) {
    if (s.closed || s.anchors.length !== 2 || changed.has(s)) continue;
    const [a, b] = s.anchors,
      d = dist(a, b);
    if (d < 7 * scale || d > 23 * scale) continue;
    const arms = (p: Point) => ends.get(key(p))?.filter((e) => e.s !== s) ?? [];
    const left = arms(a),
      right = arms(b);
    if (left.length !== 2 || right.length !== 2) continue;
    const group = [...left, ...right];
    if (
      new Set(group.map((e) => e.s)).size !== 4 ||
      group.some((e) => used.has(e.s) || !compatible(s, e.s) || dist(e.q, e.p) < Math.max(7 * scale, d * 0.58))
    )
      continue;
    const centre = overlapCentre(ink, w, a, b);
    if (!centre) continue;
    const ray = (e: Arm) => {
      const reach = Math.min(14 * scale, dist(e.q, e.p));
      const anchor = shift(e.p, e.dir, reach);
      return unit(sub(anchor, centre));
    };
    const [u, v] = left.map(ray);
    if (Math.abs(cross(u, v)) < 0.49 || dot(u, v) < -0.55) continue;
    if (dot(u, ray(right[0])) > dot(u, ray(right[1]))) right.reverse();
    const dirs = left.map((arm, i) => unit(sub(ray(arm), ray(right[i]))));
    if (
      left.some(
        (arm, i) =>
          dot(ray(arm), ray(right[i])) > -0.935 || dot(arm.dir, dirs[i]) < 0.8 || dot(right[i].dir, dirs[i]) > -0.8,
      )
    )
      continue;
    // Verify both diagonal routes in the unblurred draft.
    const onInk = (p: XY) => {
      const x = Math.round(p.x),
        y = Math.round(p.y);
      return (
        x > 0 &&
        x < w - 1 &&
        y > 0 &&
        y < ink.length / (4 * w) - 1 &&
        [0, 1, -1, w, -w].some((j) => ink[4 * (y * w + x + j) + 3] >= 52)
      );
    };
    if (
      dirs.some((dir) =>
        [-1, 1].some((sign) =>
          [0.25, 0.5, 0.75, 1].some((t) => !onInk(shift(centre, dir, sign * t * (d * 0.5 + 3 * scale)))),
        ),
      )
    )
      continue;
    for (let i = 0; i < 2; i++)
      for (const arm of [left[i], right[i]]) {
        const { p, q, start } = arm;
        const side = arm === left[i] ? 1 : -1;
        const h = shift(centre, dirs[i], (side * dist(q, centre)) / 3);
        const k = start ? 'cp2' : 'cp1';
        Object.assign(p, centre, { [k + 'x']: h.x, [k + 'y']: h.y });
        changed.add(arm.s);
      }
    used.add(s);
  }
  for (const s of changed) s.bounds = computeStrokeBounds(s.anchors, s.baseWidth, s);
  return strokes.filter((s) => !used.has(s));
}

// Recover a single cubic only if splitting it again reproduces every
// original control point within tolerance. The convex hull property bounds
// the entire curve error, including positions between the samples.
function compact(points: Point[], locks: Set<string>, scale: number) {
  const mix = (a: XY, b: XY, t: number) => shift(a, sub(b, a), t);
  const cp = (a: Point, start: boolean) => ({
    x: (start ? a.cp2x : a.cp1x) ?? a.x,
    y: (start ? a.cp2y : a.cp1y) ?? a.y,
  });
  const result: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1],
      b = points[i],
      c = points[i + 1];
    const u = dist(a, b),
      v = dist(b, c),
      t = u / (u + v);
    if (
      locks.has(key(b)) ||
      !(t > 0.1 && t < 0.9) ||
      Math.abs(b.width - a.width - (c.width - a.width) * t) > 0.2 * scale ||
      dot(unit(sub(b, a)), unit(sub(c, b))) < 0.94
    ) {
      result.push(b);
      continue;
    }
    const p = mix(a, cp(a, true), 1 / t),
      q = mix(c, cp(c, false), 1 / (1 - t));
    const d = mix(p, q, t),
      left = mix(cp(a, true), d, t),
      right = mix(d, cp(c, false), t);
    if (Math.max(dist(mix(left, right, t), b), dist(left, cp(b, false)), dist(right, cp(b, true))) > 0.42 * scale) {
      result.push(b);
      continue;
    }
    a.cp2x = p.x;
    a.cp2y = p.y;
    c.cp1x = q.x;
    c.cp1y = q.y;
    result.push(c);
    i++;
  }
  if (result[result.length - 1] !== points[points.length - 1]) result.push(points[points.length - 1]);
  return result;
}
function localSpan(ps: Point[], next: Point[], scale: number) {
  const a = ps[0],
    b = next[next.length - 1],
    chord = sub(b, a),
    d = length(chord);
  if (d < 4 * scale || d > 190 * scale) return false;
  const within = (p: Point) =>
    [p, { x: p.cp1x ?? p.x, y: p.cp1y ?? p.y }, { x: p.cp2x ?? p.x, y: p.cp2y ?? p.y }].every(
      (v) => Math.abs(cross(chord, sub(v, a))) <= d * 14 * scale,
    );
  return ps.every(within) && next.every(within);
}

// Reuse an endpoint at a smooth continuation. A crossing still consists of
// two independent strokes, so moving the hair doesn't pull the eyelid.
export function simplifySketchJunctions(input: Stroke[], ink: Uint8Array, w: number, scale: number) {
  const strokes = openCrossings(input, ink, w, scale);
  const mates = new Map<Point, Arm>(),
    locks = new Set<string>();
  for (const arms of graph(strokes).values()) {
    if (arms.length > 2) locks.add(key(arms[0].p));
    if (arms.length < 2 || arms.length > 4) continue;
    const opposite = (a: Arm) => arms.filter((b) => b.s !== a.s && dot(a.dir, b.dir) < -0.96);
    for (const a of arms) {
      const bs = opposite(a);
      if (bs.length !== 1) continue;
      const b = bs[0];
      if (opposite(b).length !== 1 || !compatible(a.s, b.s) || Math.abs(a.p.width - b.p.width) > 0.52 * scale) continue;
      if (dot(unit(sub(a.q, a.p)), unit(sub(b.q, b.p))) > -0.76) continue;
      mates.set(a.p, b);
    }
  }
  const used = new Set<Stroke>(),
    out: Stroke[] = [];
  const flip = (p: Point): Point => ({ ...p, cp2x: p.cp1x, cp2y: p.cp1y, cp1x: p.cp2x, cp1y: p.cp2y });
  for (const s of strokes) {
    if (used.has(s)) continue;
    const first = s.anchors[0],
      last = s.anchors[s.anchors.length - 1];
    if (!mates.has(first) && !mates.has(last)) {
      out.push(s);
      continue;
    }
    if (mates.has(first) && mates.has(last)) continue;
    let forward = !mates.has(first),
      cur = s;
    let points: Point[] = [];
    let pointed = false;
    let only: Stroke | undefined;
    const flush = () => {
      // Unmerged strokes keep the original direction, control points and style.
      if (only) {
        out.push(only);
        points = [];
        pointed = false;
        only = undefined;
        return;
      }
      const anchors = compact(points, locks, scale);
      const width = anchors.reduce((n, p) => Math.max(n, p.width), 0.25);
      for (const p of anchors) p.pressure = p.width / width;
      const style = { lineJoin: pointed ? ('miter' as const) : ('round' as const), miterLimit: 4 };
      out.push({ ...s, ...style, baseWidth: width, anchors, bounds: computeStrokeBounds(anchors, width, style) });
      points = [];
      pointed = false;
    };
    while (!used.has(cur)) {
      used.add(cur);
      const ps = cur.anchors;
      const seq = forward ? ps.map((p) => ({ ...p })) : ps.slice().reverse().map(flip);
      if (points.length && !localSpan(points, seq, scale)) flush();
      only = points.length ? undefined : cur;
      pointed ||= cur.lineJoin === 'miter';
      if (points.length) {
        const p = seq.shift()!,
          end = points[points.length - 1];
        end.cp2x = p.cp2x;
        end.cp2y = p.cp2y;
        end.width = Math.max(end.width, p.width);
      }
      for (const p of seq) points.push(p);
      const next: Arm | undefined = mates.get(forward ? ps[ps.length - 1] : ps[0]);
      if (!next) break;
      cur = next.s;
      forward = next.start;
    }
    if (points.length) flush();
  }
  // Preserve loops verbatim, including their closure handles.
  for (const s of strokes)
    if (!used.has(s) && mates.has(s.anchors[0]) && mates.has(s.anchors[s.anchors.length - 1])) out.push(s);
  return out;
}
