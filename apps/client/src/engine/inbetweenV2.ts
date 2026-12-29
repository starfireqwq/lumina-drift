import type { TracedLines } from './lineTrace';
import type { LineMatch, TweenGap } from './inbetween';

type Values = ArrayLike<number>;
type Point = { x: number; y: number };
type Geometry = { x: Values; y: Values };
export interface TweenMotionGuide {
  id: string;
  startX: number; startY: number;
  ctrlX: number; ctrlY: number;
  endX: number; endY: number;
  radius?: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const mix = (a: number, b: number, t: number) => a + t * (b - a);

function sample(points: readonly Point[], count: number) {
  const lengths = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    lengths[i] = lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  let j = 1;
  return Array.from({ length: count }, (_, i) => {
    if (!i || points.length === 1) return points[0];
    const s = lengths[lengths.length - 1] * i / (count - 1);
    while (j < points.length - 1 && lengths[j] < s) j++;
    const f = (s - lengths[j - 1]) / (lengths[j] - lengths[j - 1] || 1);
    return { x: mix(points[j - 1].x, points[j].x, f), y: mix(points[j - 1].y, points[j].y, f) };
  });
}

export function computeTurningSignature(lines: TracedLines, curveIndex: number, bins = 16): Float32Array {
  const sig = new Float32Array(bins), curve = lines.curves[curveIndex];
  if (!curve || curve.to - curve.from < 2) return sig;
  const points: Point[] = [];
  for (let i = curve.from; i < curve.to; i++) points.push({ x: lines.x[i], y: lines.y[i] });
  if (curve.closed) points.push(points[0]);
  const p = sample(points, bins + 1);
  let prev = 0, turn = 0;
  for (let i = 0; i < bins; i++) {
    const angle = Math.atan2(p[i + 1].y - p[i].y, p[i + 1].x - p[i].x);
    if (i) turn += wrap(angle - prev);
    sig[i] = turn;
    prev = angle;
  }
  return sig;
}

export function turningDistance(a: Values, b: Values, reverse = false) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (a[i] - (reverse ? b[n - 1 - i] - b[n - 1] : b[i])) ** 2;
  return Math.sqrt(sum / (n || 1));
}

type Edge = { i: number; j: number; curve: number; left: number; right: number; low: number; high: number };
function intersection(p: Geometry, a: Edge, b: Edge) {
  const { x, y } = p;
  const u = x[a.j] - x[a.i], v = y[a.j] - y[a.i], r = x[b.j] - x[b.i], s = y[b.j] - y[b.i];
  const dx = x[b.i] - x[a.i], dy = y[b.i] - y[a.i], det = u * s - v * r;
  if (!det) return null;
  const t = (dx * s - dy * r) / det, f = (dx * v - dy * u) / det;
  return t >= 0 && t <= 1 && f >= 0 && f <= 1 ? { t, f, x: x[a.i] + t * u, y: y[a.i] + t * v } : null;
}

// Sweep segment bounds, including the seam of each closed stroke.
function crossings(lines: TracedLines, p: Geometry, visit: (a: Edge, b: Edge, hit: NonNullable<ReturnType<typeof intersection>>) => void) {
  const edges: Edge[] = [], { x, y } = p;
  lines.curves.forEach(({ from, to, closed }, curve) => {
    for (let i = from; i < to - (closed ? 0 : 1); i++) {
      const j = i + 1 === to ? from : i + 1;
      edges.push({ i, j, curve, left: Math.min(x[i], x[j]), right: Math.max(x[i], x[j]), low: Math.min(y[i], y[j]), high: Math.max(y[i], y[j]) });
    }
  });
  edges.sort((a, b) => a.left - b.left);
  const active: Edge[] = [];
  for (const a of edges) {
    let n = 0;
    for (const b of active) {
      if (b.right < a.left) continue;
      active[n++] = b;
      if (b.high < a.low || a.high < b.low || a.i === b.j || a.j === b.i) continue;
      const hit = intersection(p, a, b);
      if (hit) visit(a, b, hit);
    }
    active.length = n;
    active.push(a);
  }
}

export function detectCurveIntersections(lines: TracedLines) {
  const neighbors = lines.curves.map(() => new Set<number>());
  crossings(lines, lines, (a, b) => {
    if (a.curve === b.curve) return;
    neighbors[a.curve].add(b.curve);
    neighbors[b.curve].add(a.curve);
  });
  return neighbors;
}

/** ctrl is the point ON the quadratic at half time. Its Bézier handle is 2*ctrl - midpoint. */
export function applyMotionGuides(baseX: number, baseY: number, startX: number, startY: number, endX: number, endY: number,
  t: number, guides: readonly TweenMotionGuide[]): Point {
  if (t <= 0 || t >= 1 || !guides.length) return { x: baseX, y: baseY };
  let dx = 0, dy = 0, total = 0;
  for (const g of guides) {
    const r = Math.max(0.01, g.radius ?? Math.max(24, Math.hypot(g.endX - g.startX, g.endY - g.startY) * 0.5));
    const d = (startX - g.startX) ** 2 + (startY - g.startY) ** 2 + (endX - g.endX) ** 2 + (endY - g.endY) ** 2;
    // Gaussian odds keep the field continuous at an exact handle even with overlapping guides.
    const weight = 1 / Math.expm1(d / (4 * r * r));
    const bend = 4 * t * (1 - t);
    const ox = mix(startX, endX, t) - baseX + bend * (g.ctrlX - (g.startX + g.endX) / 2);
    const oy = mix(startY, endY, t) - baseY + bend * (g.ctrlY - (g.startY + g.endY) / 2);
    if (!d) return { x: baseX + ox, y: baseY + oy };
    dx += weight * ox; dy += weight * oy; total += weight;
  }
  return { x: baseX + dx / (1 + total), y: baseY + dy / (1 + total) };
}

export function interpolateCurveArcRotation(ptsA: readonly Point[], ptsB: readonly Point[], t: number, guideArc?: TweenMotionGuide): Point[] {
  if (!ptsA.length || !ptsB.length) return [];
  if (t <= 0 || t >= 1) return (t <= 0 ? ptsA : ptsB).map(p => ({ ...p }));
  const n = Math.max(ptsA.length, ptsB.length);
  const a = ptsA.length === n ? ptsA : sample(ptsA, n), b = ptsB.length === n ? ptsB : sample(ptsB, n);
  const start = { x: mix(a[0].x, b[0].x, t), y: mix(a[0].y, b[0].y, t) };
  const out = [guideArc ? applyMotionGuides(start.x, start.y, a[0].x, a[0].y, b[0].x, b[0].y, t, [guideArc]) : start];
  let rotation = 0;
  for (let i = 1; i < n; i++) {
    const x = a[i].x - a[i-1].x, y = a[i].y - a[i-1].y, u = b[i].x - b[i-1].x, v = b[i].y - b[i-1].y;
    const la = Math.hypot(x, y), lb = Math.hypot(u, v), len = mix(la, lb, t);
    const angle = la ? Math.atan2(y, x) : Math.atan2(v, u);
    rotation += wrap((lb ? Math.atan2(v, u) - angle : 0) - rotation);
    const theta = angle + rotation * t;
    out.push({ x: out[i-1].x + len * Math.cos(theta), y: out[i-1].y + len * Math.sin(theta) });
  }
  // Enforce the interpolated polar chord (linear Cartesian endpoints would shorten a rotating arm).
  const last = n - 1, x = a[last].x - a[0].x, y = a[last].y - a[0].y;
  const u = b[last].x - b[0].x, v = b[last].y - b[0].y;
  const theta = Math.atan2(y, x) + t * Math.atan2(x*v - y*u, x*u + y*v);
  const chord = mix(Math.hypot(x, y), Math.hypot(u, v), t);
  const dx = out[0].x + chord * Math.cos(theta) - out[last].x, dy = out[0].y + chord * Math.sin(theta) - out[last].y;
  for (let i = 1; i < n; i++) { out[i].x += dx * i / last; out[i].y += dy * i / last; }
  return out;
}

type Links = { from: Values; to: Values; weight: Values };
function neighborhoods(n: number, links: Links) {
  const edges = Array.from({ length: n }, () => new Map<number, number>());
  for (let k = 0; k < links.from.length; k++) {
    const i = links.from[k], j = links.to[k], w = links.weight[k];
    edges[i].set(j, w); edges[j].set(i, w);
  }
  return edges;
}

function area(p: Geometry, i: number, j: number, k: number) {
  return (p.x[j]-p.x[i])*(p.y[k]-p.y[i]) - (p.y[j]-p.y[i])*(p.x[k]-p.x[i]);
}

function triangles(rest: Geometry, edges: Map<number, number>[]) {
  const faces: Array<[number, number, number, number]> = [];
  edges.forEach((neighbors, i) => {
    for (const j of neighbors.keys()) if (j > i) {
      for (const k of edges[j].keys()) if (k > j && neighbors.has(k)) {
        const det = area(rest, i, j, k);
        if (Math.abs(det) > 1e-6) faces.push([i, j, k, det]);
      }
    }
  });
  return faces;
}

export function regularizeArapFrame(restX: Values, restY: Values, initX: Values, initY: Values, links: Links, iterations = 6) {
  const x = Float64Array.from(initX), y = Float64Array.from(initY), n = x.length;
  const c = new Float64Array(n), s = new Float64Array(n), edges = neighborhoods(n, links);
  const faces = triangles({ x: restX, y: restY }, edges);
  for (let pass = 0; pass < iterations; pass++) {
    // SO(2) polar factor: maximize trace(R^T H) over proper rotations only.
    edges.forEach((neighbors, i) => {
      let dot = 0, cross = 0;
      for (const [j, w] of neighbors) {
        const u = restX[j]-restX[i], v = restY[j]-restY[i], dx = x[j]-x[i], dy = y[j]-y[i];
        dot += w * (u*dx + v*dy); cross += w * (u*dy - v*dx);
      }
      const len = Math.hypot(dot, cross);
      c[i] = len ? dot / len : 1; s[i] = len ? cross / len : 0;
    });
    // Gauss-Seidel on the weighted Poisson system with soft positional anchors.
    for (let sweep = 0; sweep < 4; sweep++) edges.forEach((neighbors, i) => {
      let sum = 0.12, ax = sum * initX[i], ay = sum * initY[i];
      for (const [j, w] of neighbors) {
        const u = restX[i]-restX[j], v = restY[i]-restY[j], a = (c[i]+c[j])/2, b = (s[i]+s[j])/2;
        ax += w * (x[j] + a*u - b*v); ay += w * (y[j] + b*u + a*v); sum += w;
      }
      x[i] = ax/sum; y[i] = ay/sum;
    });
    // Project inverted triangles along the signed-area gradient, preserving their centroid.
    for (let sweep = 0; sweep < 6; sweep++) {
      let changed = false;
      for (const [i,j,k,det] of faces) {
        const now = area({ x, y }, i,j,k);
        if (now/det >= 0.08) continue;
        const a = y[j]-y[k], b = x[k]-x[j], d = y[k]-y[i], e = x[i]-x[k];
        const f = (0.15*det-now)/(a*a+b*b+d*d+e*e+(a+d)**2+(b+e)**2 || 1);
        x[i] += f*a; y[i] += f*b; x[j] += f*d; y[j] += f*e; x[k] -= f*(a+d); y[k] -= f*(b+e);
        changed = true;
      }
      if (!changed) break;
    }
  }
  return { x, y };
}

export function mergeTweenGaps(gaps: readonly TweenGap[], pad: number) {
  const result: TweenGap[] = [];
  for (const gap of gaps) {
    const next = { ...gap };
    for (let i = result.length - 1; i >= 0; i--) {
      const g = result[i];
      if (g.side !== next.side || g.x > next.x+next.w+pad || next.x > g.x+g.w+pad ||
          g.y > next.y+next.h+pad || next.y > g.y+g.h+pad) continue;
      const x = Math.min(g.x,next.x), y = Math.min(g.y,next.y);
      next.w = Math.max(g.x+g.w,next.x+next.w)-x; next.h = Math.max(g.y+g.h,next.y+next.h)-y;
      next.x = x; next.y = y; next.length = Math.max(next.length, g.length);
      result.splice(i,1);
    }
    result.push(next);
  }
  const score = (g: TweenGap) => g.length + Math.sqrt(g.w*g.h);
  return result.sort((a,b) => score(b)-score(a));
}

/** moved uses the rest vertex order. Optional reverse maps target samples back into rest space. */
export function detectSelfIntersectionAndFoldZones(rest: TracedLines, moved: Geometry, match: LineMatch, size: number,
  reverse?: LineMatch, side: TweenGap['side'] = 'a'): TweenGap[] {
  const gaps: TweenGap[] = [], pad = Math.max(1, rest.step, size*0.003);
  function flag(x: number, y: number, severity: number) {
    gaps.push({ side, x: x-pad, y: y-pad, w: 2*pad, h: 2*pad, length: pad * severity });
  }
  function check(i: number, j: number, k: number, det: number) {
    const scale = Math.hypot(rest.x[j]-rest.x[i],rest.y[j]-rest.y[i]) * Math.hypot(rest.x[k]-rest.x[i],rest.y[k]-rest.y[i]);
    if (Math.abs(det) <= scale * 0.12) return;
    const ratio = area(moved,i,j,k) / det;
    if (ratio <= 0.05) flag(moved.x[j], moved.y[j], 3 + Math.min(5, -ratio));
  }
  for (const face of triangles(rest, neighborhoods(rest.x.length, match.links))) check(...face);
  for (const { from, to, closed } of rest.curves) {
    for (let j = from; j < to; j++) {
      const i = j === from ? to-1 : j-1, k = j+1 === to ? from : j+1;
      if (closed || (j > from && j+1 < to)) {
        check(i,j,k,area(rest,i,j,k));
        // A straight rest stroke has no triangle area. Catch fresh hairpin reversals separately.
        const cosine = (p: Geometry) => {
          const u = p.x[j]-p.x[i], v = p.y[j]-p.y[i], a = p.x[k]-p.x[j], b = p.y[k]-p.y[j];
          return (u*a+v*b)/(Math.hypot(u,v)*Math.hypot(a,b) || 1);
        };
        if (cosine(rest) > 0.8 && cosine(moved) < -0.5) flag(moved.x[j],moved.y[j],4);
      }
      if (j+1 < to || closed) {
        const len = Math.hypot(rest.x[k]-rest.x[j],rest.y[k]-rest.y[j]);
        const now = Math.hypot(moved.x[k]-moved.x[j],moved.y[k]-moved.y[j]);
        if (len && (now < len*0.05 || now > len*4)) flag(moved.x[j],moved.y[j],3);
      }
      const q = match.on[j];
      if (reverse && q >= 0 && Math.hypot(reverse.x[q]-rest.x[j], reverse.y[q]-rest.y[j]) > Math.max(size*0.035, pad*3))
        flag(moved.x[j], moved.y[j], 2);
    }
  }
  crossings(rest, moved, (a,b,hit) => {
    if (intersection(rest,a,b)) return;
    const interior = (edge: Edge, t: number) => {
      const { from, to, closed } = rest.curves[edge.curve];
      return closed || ((t > 0 || edge.i !== from) && (t < 1 || edge.j !== to-1));
    };
    if (interior(a,hit.t) || interior(b,hit.f)) flag(hit.x,hit.y,5);
  });
  return mergeTweenGaps(gaps, pad);
}
