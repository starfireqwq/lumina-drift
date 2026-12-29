import { computeTurningSignature, turningDistance, detectCurveIntersections, interpolateCurveArcRotation,
  regularizeArapFrame, applyMotionGuides, detectSelfIntersectionAndFoldZones, mergeTweenGaps, type TweenMotionGuide } from './inbetweenV2';
export type { TweenMotionGuide } from './inbetweenV2';
import { PointIndex, type TracedLines } from './lineTrace';
import type { TweenPin } from '@atelier/shared';
import { matchRegions, type RegionMap } from './regionColor';

export type { TweenPin };

/** Where each point of one drawing lies on the other */
export interface LineMatch {
  x: Float32Array;
  y: Float32Array;
  /** The turn and size change around the point: [[a, −b], [b, a]] */
  a: Float32Array;
  b: Float32Array;
  /** Nearest point of the other drawing; −1: nothing there that fits */
  on: Int32Array;
  /** What holds the lines together on the way */
  links: LineLinks;
  /** Turn and size change of the whole drawing */
  whole: [number, number];
}

export interface TweenGap { side: 'a' | 'b'; x: number; y: number; w: number; h: number; length: number }

export interface TweenMatch {
  ab: LineMatch;
  ba: LineMatch;
  /** Share of the lines of each drawing that were found on the other */
  found: [number, number];
  /** Lines that have no counterpart, longest first */
  gaps: TweenGap[];
}

type Sim = [number, number, number, number]; // a, b, and where the centre goes
const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;

/** The closed areas of a drawing: a line between arm and body belongs to the line between arm and body */
export interface LineAreas { map: RegionMap; labels: Uint16Array; width: number; height: number }

interface Prepared {
  /** Area on either side of each point, 0 = none */
  left: Uint16Array;
  right: Uint16Array;
  lines: TracedLines;
  n: number;
  /** Direction of the line */
  tx: Float32Array;
  ty: Float32Array;
  /** 0 along a line, 1 a free end, 2 a corner */
  kind: Uint8Array;
  index: PointIndex;
  /** Only ends and corners */
  special: { ids: number[]; index: PointIndex };
}

function prepare(lines: TracedLines, size: number, areas?: LineAreas | null): Prepared {
  const n = lines.x.length;
  const tx = new Float32Array(n), ty = new Float32Array(n), kind = new Uint8Array(n);
  const degree = new Map<number, number>();
  for (const j of lines.joint) if (j) degree.set(j, (degree.get(j) ?? 0) + 1);
  for (const { from, to, closed } of lines.curves) {
    const count = to - from;
    const at = (i: number) => from + (closed ? (i + count * 4) % count : Math.max(0, Math.min(count - 1, i)));
    for (let i = 0; i < count; i++) {
      const p = at(i - 1), q = at(i + 1), dx = lines.x[q] - lines.x[p], dy = lines.y[q] - lines.y[p], len = Math.hypot(dx, dy) || 1;
      tx[from + i] = dx / len; ty[from + i] = dy / len;
      if (count > 6 && (closed || (i > 2 && i < count - 3))) {
        const u = at(i - 3), v = at(i + 3), c = from + i;
        const ax = lines.x[c] - lines.x[u], ay = lines.y[c] - lines.y[u], bx = lines.x[v] - lines.x[c], by = lines.y[v] - lines.y[c];
        if (Math.abs(Math.atan2(cross(ax, ay, bx, by), ax * bx + ay * by)) > 0.8) kind[c] = 2;
      }
      if (!closed && (i === 0 || i === count - 1) && (!lines.joint[from + i] || degree.get(lines.joint[from + i]) === 1)) kind[from + i] = 1;
    }
  }
  const left = new Uint16Array(n), right = new Uint16Array(n);
  if (areas) {
    const at = (x: number, y: number) => {
      const u = Math.round(x), v = Math.round(y);
      return u < 0 || v < 0 || u >= areas.width || v >= areas.height ? 0 : areas.labels[v * areas.width + u];
    };
    for (let i = 0; i < n; i++) {
      const d = lines.r[i] + 3;
      left[i] = at(lines.x[i] - ty[i] * d, lines.y[i] + tx[i] * d);
      right[i] = at(lines.x[i] + ty[i] * d, lines.y[i] - tx[i] * d);
    }
  }
  const ids: number[] = [];
  kind.forEach((k, i) => { if (k) ids.push(i); });
  return {
    lines, n, tx, ty, kind, left, right, index: new PointIndex(lines.x, lines.y, size * 0.015),
    special: { ids, index: new PointIndex(ids.map((i) => lines.x[i]), ids.map((i) => lines.y[i]), size * 0.03) },
  };
}

/** Weighted least squares for a turn + size + shift around (cx, cy), held near `prior` */
class SimFit {
  private readonly m = new Float64Array(16);
  private readonly v = new Float64Array(4);
  weight = 0;
  constructor(private readonly cx: number, private readonly cy: number) {}
  /** p should go to t, measured along u */
  add(px: number, py: number, tx: number, ty: number, ux: number, uy: number, w: number) {
    const x = px - this.cx, y = py - this.cy;
    const row = [ux * x + uy * y, uy * x - ux * y, ux, uy], rhs = ux * tx + uy * ty;
    for (let i = 0; i < 4; i++) { this.v[i] += w * row[i] * rhs; for (let j = 0; j < 4; j++) this.m[i * 4 + j] += w * row[i] * row[j]; }
    this.weight += w;
  }
  solve(prior: Sim, hold: number, reach: number): Sim {
    const m = Float64Array.from(this.m), v = Float64Array.from(this.v);
    const w = [hold * reach * reach, hold * reach * reach, hold, hold];
    for (let i = 0; i < 4; i++) { m[i * 5] += w[i]; v[i] += w[i] * prior[i]; }
    for (let c = 0; c < 4; c++) {
      let best = c;
      for (let r = c + 1; r < 4; r++) if (Math.abs(m[r * 4 + c]) > Math.abs(m[best * 4 + c])) best = r;
      if (Math.abs(m[best * 4 + c]) < 1e-9) return prior;
      if (best !== c) { for (let k = 0; k < 4; k++) [m[c * 4 + k], m[best * 4 + k]] = [m[best * 4 + k], m[c * 4 + k]]; [v[c], v[best]] = [v[best], v[c]]; }
      for (let r = 0; r < 4; r++) {
        if (r === c) continue;
        const f = m[r * 4 + c] / m[c * 5];
        for (let k = c; k < 4; k++) m[r * 4 + k] -= f * m[c * 4 + k];
        v[r] -= f * v[c];
      }
    }
    return [v[0] / m[0], v[1] / m[5], v[2] / m[10], v[3] / m[15]];
  }
}

const LEVELS = [0.5, 0.35, 0.25, 0.18, 0.13, 0.09, 0.065];
const ROUNDS = 5;

/** How well the areas on both sides of two points agree, 0–1; areas nothing is known about count as half */
type Agree = (i: number, j: number, along: boolean) => number;

/** The areas after the whole drawing has moved, so that they are compared where they belong */
function movedAreas(map: RegionMap, [cx, cy]: [number, number], [a, b, ex, ey]: Sim): RegionMap {
  const s2 = a * a + b * b;
  const small = new Uint16Array(map.small.length), k = map.smallScale;
  for (let v = 0; v < map.smallH; v++) for (let u = 0; u < map.smallW; u++) {
    const x = (u + 0.5) / k - ex, y = (v + 0.5) / k - ey;
    const p = Math.floor((((a * x + b * y) / s2) + cx) * k), q = Math.floor((((a * y - b * x) / s2) + cy) * k);
    if (p >= 0 && q >= 0 && p < map.smallW && q < map.smallH) small[v * map.smallW + u] = map.small[q * map.smallW + p];
  }
  return {
    ...map, small,
    regions: map.regions.map((r) => ({
      ...r, area: r.area * s2, cx: a * (r.cx - cx) - b * (r.cy - cy) + ex, cy: b * (r.cx - cx) + a * (r.cy - cy) + ey,
      mxx: a * a * r.mxx - 2 * a * b * r.mxy + b * b * r.myy, myy: b * b * r.mxx + 2 * a * b * r.mxy + a * a * r.myy,
      mxy: a * b * (r.mxx - r.myy) + (a * a - b * b) * r.mxy,
    })),
  };
}

/** The area at a place, 0 for the paper around the drawing: that is no part of it, whatever is pointed at beside the lines */
function solidAt({ map, labels, width, height }: LineAreas, x: number, y: number): number {
  const id = x < 0 || y < 0 || x >= width || y >= height ? 0 : labels[Math.floor(y) * width + Math.floor(x)];
  return id && !map.regions[id - 1].edge ? id : 0;
}

function agreement(A: Prepared, B: Prepared, a: LineAreas | null | undefined, b: LineAreas | null | undefined, start: { c: [number, number]; sim: Sim }, pins: readonly TweenPin[]): Agree | null {
  if (!a || !b || !a.map.regions.length || !b.map.regions.length) return null;
  const na = a.map.regions.length + 1, share = new Float32Array(na * (b.map.regions.length + 1));
  const known = new Uint8Array(na);
  const sure = pins.map(([x, y, u, v]) => [solidAt(a, x, y), solidAt(b, u, v)] as const).filter(([p, q]) => p && q).map(([p, q]) => [p - 1, q - 1] as const);
  matchRegions(movedAreas(a.map, start.c, start.sim), b.map, sure).forEach((row, to) => {
    for (const [from, v, cost] of row) { share[(to + 1) * na + from + 1] = cost < 3.2 ? v : v * 0.5; if (v > 0.5) known[from + 1] = 1; }
  });
  const one = (p: number, q: number) => (!p || !q || !known[p] ? 0.5 : share[q * na + p]);
  return (i, j, along) => (one(A.left[i], along ? B.left[j] : B.right[j]) + one(A.right[i], along ? B.right[j] : B.left[j])) / 2;
}

interface Cloud { x: ArrayLike<number>; y: ArrayLike<number>; tx: ArrayLike<number>; ty: ArrayLike<number>; index: PointIndex }

/**
 * For each point of `src` the point of `dst` it lies on. A line looks for its place as a whole: neighbours that
 * would end up far apart cost more than a place a little further away, so it does not hop between lines.
 */
function track(src: Cloud, curves: TracedLines['curves'], dst: Cloud, curveOf: Int32Array, reach: number, stride: number, agree: Agree | null): Int32Array {
  const out = new Int32Array(src.x.length).fill(-1), r2 = reach * reach;
  for (const { from, to } of curves) {
    const ids: number[] = [];
    for (let i = from; i < to; i += stride) ids.push(i);
    if (ids[ids.length - 1] !== to - 1) ids.push(to - 1);
    const steps: Array<{ to: number[]; cost: number[]; back: number[] }> = [];
    ids.forEach((i, k) => {
      const best = new Map<number, [number, number]>();
      dst.index.within(src.x[i], src.y[i], reach, (j, d2) => {
        const c = curveOf[j], now = best.get(c);
        if (now && now[1] <= d2 / r2) return;
        const dot = src.tx[i] * dst.tx[j] + src.ty[i] * dst.ty[j];
        const cost = d2 / r2 + 0.5 * (1 - Math.abs(dot)) + (agree ? 0.9 * (1 - agree(i, j, dot > 0)) : 0);
        if (!now || cost < now[1]) best.set(c, [j, cost]);
      });
      const list = [...best.values()].sort((p, q) => p[1] - q[1]).slice(0, 7);
      // Nothing fits
      const step = { to: [...list.map((e) => e[0]), -1], cost: [...list.map((e) => e[1]), 1.1], back: [] as number[] };
      const prev = steps[k - 1];
      if (prev) {
        const h = ids[k - 1], ax = src.x[i] - src.x[h], ay = src.y[i] - src.y[h], unit = (Math.hypot(ax, ay) + 0.04 * reach) ** 2;
        step.cost = step.cost.map((own, e) => {
          let low = Infinity, at = 0;
          for (let q = 0; q < prev.to.length; q++) {
            const j = step.to[e], g = prev.to[q];
            const pair = j < 0 && g < 0 ? 0 : j < 0 || g < 0 ? 1.2 : Math.min(3, 0.8 * (((dst.x[j] - dst.x[g] - ax) ** 2 + (dst.y[j] - dst.y[g] - ay) ** 2) / unit));
            if (prev.cost[q] + pair < low) { low = prev.cost[q] + pair; at = q; }
          }
          step.back.push(at);
          return own + low;
        });
      }
      steps.push(step);
    });
    for (let k = steps.length - 1, e = steps[k].cost.indexOf(Math.min(...steps[k].cost)); k >= 0; e = steps[k].back[e] ?? 0, k--) out[ids[k]] = steps[k].to[e];
  }
  return out;
}

const curvesOf = (lines: TracedLines) => { const out = new Int32Array(lines.x.length); lines.curves.forEach(({ from, to }, c) => out.fill(c, from, to)); return out; };

/** What holds a drawing together: every line, the places where lines meet, and what lies side by side */
interface LineLinks { from: Int32Array; to: Int32Array; weight: Float32Array }

function linksOf(lines: TracedLines, size: number): LineLinks {
  const n = lines.x.length;
  const pairs: Array<[number, number, number]> = [];
  const curve = curvesOf(lines), joints = new Map<number, number>();
  const root = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  const link = (i: number, j: number, w: number) => { pairs.push([i, j, w]); root[find(i)] = find(j); };
  for (const { from, to, closed } of lines.curves) {
    for (let i = from; i + 1 < to; i++) link(i, i + 1, 1);
    if (closed && to - from > 2) link(to - 1, from, 1);
  }
  lines.joint.forEach((id, i) => { if (!id) return; const first = joints.get(id); if (first === undefined) joints.set(id, i); else link(first, i, 4); });
  const index = new PointIndex(lines.x, lines.y, size * 0.03, 2);
  for (let i = 0; i < n; i += 3) {
    // The nearest point of another line, in each quarter
    const best = [-1, -1, -1, -1], cost = [Infinity, Infinity, Infinity, Infinity];
    index.within(lines.x[i], lines.y[i], size * 0.12, (j, d) => {
      if (curve[j] === curve[i] || d <= 1) return;
      const q = (lines.x[j] > lines.x[i] ? 1 : 0) + (lines.y[j] > lines.y[i] ? 2 : 0);
      if (d < cost[q]) { cost[q] = d; best[q] = j; }
    });
    for (const j of best) if (j >= 0) link(i, j, 0.08);
  }
  // Pieces still on their own hang on what is nearest
  for (;;) {
    const groups = new Map<number, number[]>();
    for (let i = 0; i < n; i++) { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); }
    if (groups.size < 2) break;
    const small = [...groups.values()].sort((p, q) => p.length - q.length)[0], own = find(small[0]);
    let at: [number, number] = [small[0], -1], d = Infinity;
    for (const i of small.filter((_, k) => k % Math.ceil(small.length / 40) === 0)) for (let j = 0; j < n; j++) {
      if (find(j) === own) continue;
      const e = (lines.x[j] - lines.x[i]) ** 2 + (lines.y[j] - lines.y[i]) ** 2;
      if (e < d) { d = e; at = [i, j]; }
    }
    if (at[1] < 0) break;
    link(at[0], at[1], 0.3);
  }
  return { from: Int32Array.from(pairs, (e) => e[0]), to: Int32Array.from(pairs, (e) => e[1]), weight: Float32Array.from(pairs, (e) => e[2]) };
}

/**
 * Distances along the lines. Crossing the paper to another line counts for more, so what an arm does says
 * little about the body behind it.
 */
class LineWays {
  private readonly start: Int32Array;
  private readonly next: Int32Array;
  private readonly cost: Float32Array;
  private readonly far: Float32Array;
  constructor(lines: TracedLines, { from, to, weight }: LineLinks) {
    const n = lines.x.length, count = new Int32Array(n + 1);
    for (let k = 0; k < from.length; k++) { count[from[k] + 1]++; count[to[k] + 1]++; }
    for (let i = 0; i < n; i++) count[i + 1] += count[i];
    this.start = count;
    this.next = new Int32Array(from.length * 2);
    this.cost = new Float32Array(from.length * 2);
    const at = Int32Array.from(count);
    for (let k = 0; k < from.length; k++) {
      const d = Math.hypot(lines.x[from[k]] - lines.x[to[k]], lines.y[from[k]] - lines.y[to[k]]) * (weight[k] >= 1 ? 1 : 2.5) + 0.01;
      this.next[at[from[k]]] = to[k]; this.cost[at[from[k]]++] = d;
      this.next[at[to[k]]] = from[k]; this.cost[at[to[k]]++] = d;
    }
    this.far = new Float32Array(n).fill(Infinity);
  }

  /** Points within `reach` of the nearest of `seeds`, with their distance */
  around(seeds: readonly number[], reach: number): { ids: number[]; d: number[] } {
    const heap: Array<[number, number]> = [], ids: number[] = [], d: number[] = [], touched: number[] = [];
    const push = (e: [number, number]) => {
      let i = heap.push(e) - 1;
      while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= e[0]) break; heap[i] = heap[p]; i = p; }
      heap[i] = e;
    };
    const pop = () => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[c][0] >= last[0]) break; heap[i] = heap[c]; i = c; }
        heap[i] = last;
      }
      return top;
    };
    for (const i of seeds) if (this.far[i]) { this.far[i] = 0; touched.push(i); push([0, i]); }
    while (heap.length) {
      const [now, i] = pop();
      if (now > this.far[i]) continue;
      ids.push(i); d.push(now);
      for (let k = this.start[i]; k < this.start[i + 1]; k++) {
        const j = this.next[k], to = now + this.cost[k];
        if (to > reach || to >= this.far[j]) continue;
        if (this.far[j] === Infinity) touched.push(j);
        this.far[j] = to; push([to, j]);
      }
    }
    for (const i of touched) this.far[i] = Infinity;
    return { ids, d };
  }
}

function align(A: Prepared, B: Prepared, size: number, pins: readonly TweenPin[], start: { c: [number, number]; sim: Sim }, agree: Agree | null, inside?: (x: number, y: number) => number): LineMatch {
  const { lines: la, n } = A, { lines: lb } = B;
  const curveA = curvesOf(la), curveB = curvesOf(lb);
  const back: Agree | null = agree && ((j, i, along) => agree(i, j, along));
  const qx = new Float32Array(n), qy = new Float32Array(n), ma = new Float32Array(n).fill(start.sim[0]), mb = new Float32Array(n).fill(start.sim[1]);
  const put = (px: number, py: number, [a, b, ex, ey]: Sim, cx: number, cy: number): [number, number] => [a * (px - cx) - b * (py - cy) + ex, b * (px - cx) + a * (py - cy) + ey];
  for (let i = 0; i < n; i++) [qx[i], qy[i]] = put(la.x[i], la.y[i], start.sim, ...start.c);
  const cloudB = (every: number): Cloud => ({ x: lb.x, y: lb.y, tx: B.tx, ty: B.ty, index: every > 1 ? new PointIndex(lb.x, lb.y, size * 0.03, every) : B.index });
  /** The first drawing as moved so far */
  const moved = (every: number): Cloud => {
    const tx = new Float32Array(n), ty = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const ux = ma[i] * A.tx[i] - mb[i] * A.ty[i], uy = mb[i] * A.tx[i] + ma[i] * A.ty[i], len = Math.hypot(ux, uy) || 1;
      tx[i] = ux / len; ty[i] = uy / len;
    }
    return { x: qx, y: qy, tx, ty, index: new PointIndex(qx, qy, size * (every > 1 ? 0.03 : 0.015), every) };
  };

  const links = linksOf(la, size), ways = new LineWays(la, links);
  // What a named place belongs to: the point of a line it is on, or the outline of the part it is in
  const held = pins.map(([px, py]) => {
    const close = A.index.nearest(px, py, size * 0.012);
    if (close >= 0) return [close];
    const area = inside?.(px, py) ?? 0, around: number[] = [];
    if (area) for (let i = 0; i < n; i++) if (A.left[i] === area || A.right[i] === area) around.push(i);
    if (around.length) return around;
    const any = A.index.nearest(px, py, size);
    return any < 0 ? [] : [any];
  });
  /** Neighbours on a line move alike: each point is drawn to where its neighbours would put it */
  const calm = (passes: number) => {
    const w = new Float32Array(n), sx = new Float32Array(n), sy = new Float32Array(n), sa = new Float32Array(n), sb = new Float32Array(n);
    for (let pass = 0; pass < passes; pass++) {
      for (const v of [w, sx, sy, sa, sb]) v.fill(0);
      for (let k = 0; k < links.from.length; k++) {
        if (links.weight[k] < 1) continue;
        const i = links.from[k], j = links.to[k], a = (ma[i] + ma[j]) / 2, b = (mb[i] + mb[j]) / 2;
        const dx = la.x[j] - la.x[i], dy = la.y[j] - la.y[i], ex = a * dx - b * dy, ey = b * dx + a * dy;
        w[i]++; sx[i] += qx[j] - ex; sy[i] += qy[j] - ey; sa[i] += ma[j]; sb[i] += mb[j];
        w[j]++; sx[j] += qx[i] + ex; sy[j] += qy[i] + ey; sa[j] += ma[i]; sb[j] += mb[i];
      }
      for (let i = 0; i < n; i++) {
        if (!w[i]) continue;
        const f = 0.6 / w[i];
        qx[i] = 0.4 * qx[i] + f * sx[i]; qy[i] = 0.4 * qy[i] + f * sy[i]; ma[i] = 0.4 * ma[i] + f * sa[i]; mb[i] = 0.4 * mb[i] + f * sb[i];
      }
    }
  };
  for (const level of LEVELS) {
    const R = level * size, reach = Math.max(0.5 * R, 0.035 * size), sigma = reach * 0.5;
    const stride = Math.max(1, Math.min(4, Math.floor((reach * 0.12) / la.step)));
    const whereB = cloudB(stride);
    // Places that carry their own turn and shift, starting from what is known so far
    const covered = new Uint8Array(n);
    const nodes: Array<{ x: number; y: number; sim: Sim; ids: number[]; d: number[]; pins: number[] }> = [];
    const pinsNear = held.map((ids) => { const near = ways.around(ids, 1.6 * Math.max(R, 0.1 * size)); return new Map(near.ids.map((i, k) => [i, near.d[k]])); });
    for (let i = 0; i < n; i++) {
      if (covered[i]) continue;
      const near = ways.around([i], 1.5 * R);
      near.ids.forEach((j, k) => { if (near.d[k] <= 0.5 * R) covered[j] = 1; });
      nodes.push({ x: la.x[i], y: la.y[i], sim: [ma[i], mb[i], qx[i], qy[i]], ...near, pins: pinsNear.map((m) => m.get(i) ?? Infinity) });
    }
    for (let round = 0; round < ROUNDS; round++) {
      const now = moved(stride);
      const pairs: Array<[number, number, number][] | undefined> = new Array(n); // per point: j, weight, special
      const add = (i: number, j: number, k: number, special: number) => (pairs[i] ??= []).push([j, k * Math.exp(-((lb.x[j] - qx[i]) ** 2 + (lb.y[j] - qy[i]) ** 2) / (2 * sigma * sigma)), special]);
      const there = track(now, la.curves, whereB, curveB, reach, stride, agree);
      there.forEach((j, i) => { if (j >= 0) add(i, j, 1, 0); });
      track(whereB, lb.curves, now, curveA, reach, stride, back).forEach((i, j) => { if (i >= 0) add(i, j, 1, 0); });
      for (const i of A.special.ids) {
        const j = B.special.index.nearest(qx[i], qy[i], reach, (s) => {
          const k = B.special.ids[s], dot = now.tx[i] * B.tx[k] + now.ty[i] * B.ty[k];
          return reach * reach * ((B.kind[k] === A.kind[i] ? 0 : 0.6) + 0.3 * (1 - Math.abs(dot)) + (agree ? 0.9 * (1 - agree(i, k, dot > 0)) : 0) + (there[i] >= 0 && curveB[there[i]] !== curveB[k] ? 0.3 : 0));
        });
        if (j >= 0) add(i, B.special.ids[j], 4, 1);
      }
      const g2 = 2 * (0.55 * R) ** 2, w2 = 2 * (0.4 * R) ** 2, h2 = 2 * Math.max(0.5 * R, 0.06 * size) ** 2;
      const sum = new Float32Array(n), sx = new Float32Array(n), sy = new Float32Array(n), sa = new Float32Array(n), sb = new Float32Array(n);
      for (const node of nodes) {
        const fit = new SimFit(node.x, node.y);
        node.ids.forEach((i, k) => {
          const list = pairs[i];
          if (!list) return;
          const g = Math.exp(-(node.d[k] ** 2) / g2), px = la.x[i], py = la.y[i];
          for (const [j, own, special] of list) {
            const w = own * g, tx = lb.x[j], ty = lb.y[j];
            if (special) { fit.add(px, py, tx, ty, 1, 0, w); fit.add(px, py, tx, ty, 0, 1, w); } else {
              // A point on a line may slide along it
              fit.add(px, py, tx, ty, -B.ty[j], B.tx[j], w);
              fit.add(px, py, tx, ty, B.tx[j], B.ty[j], w * 0.12);
            }
          }
        });
        const all = fit.weight + 4;
        pins.forEach(([px, py, tx, ty], k) => {
          const w = 2 * all * Math.exp(-(node.pins[k] ** 2) / h2);
          if (w > 0.01) { fit.add(px, py, tx, ty, 1, 0, w); fit.add(px, py, tx, ty, 0, 1, w); }
        });
        const sim = fit.solve(node.sim, 2 / stride + all * 0.08, R * 0.5), s = Math.hypot(sim[0], sim[1]);
        if (s > 0.25 && s < 4) node.sim = sim;
        node.ids.forEach((i, k) => {
          const g = Math.exp(-(node.d[k] ** 2) / w2), [u, v] = put(la.x[i], la.y[i], node.sim, node.x, node.y);
          sum[i] += g; sx[i] += g * u; sy[i] += g * v; sa[i] += g * node.sim[0]; sb[i] += g * node.sim[1];
        });
      }
      for (let i = 0; i < n; i++) { qx[i] = sx[i] / sum[i]; qy[i] = sy[i] / sum[i]; ma[i] = sa[i] / sum[i]; mb[i] = sb[i] / sum[i]; }
      calm(8);
    }
  }

  // Onto the other drawing's lines
  const on = track(moved(1), la.curves, cloudB(1), curveB, 0.025 * size, 1, agree);
  const rx = new Float32Array(n), ry = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = on[i];
    if (j < 0) continue;
    let bx = lb.x[j], by = lb.y[j];
    const { from, to, closed } = lb.curves[curveB[j]];
    let best = (bx - qx[i]) ** 2 + (by - qy[i]) ** 2;
    for (const k of [j - 1, j + 1]) {
      const m = closed ? from + ((k - from + (to - from)) % (to - from)) : k;
      if (m < from || m >= to) continue;
      const ex = lb.x[m] - lb.x[j], ey = lb.y[m] - lb.y[j], f = Math.max(0, Math.min(1, ((qx[i] - lb.x[j]) * ex + (qy[i] - lb.y[j]) * ey) / (ex * ex + ey * ey || 1)));
      const x = lb.x[j] + ex * f, y = lb.y[j] + ey * f, d = (x - qx[i]) ** 2 + (y - qy[i]) ** 2;
      if (d < best) { best = d; bx = x; by = y; }
    }
    rx[i] = bx - qx[i]; ry[i] = by - qy[i];
  }
  const x = new Float32Array(n), y = new Float32Array(n);
  for (const { from, to, closed } of la.curves) {
    const count = to - from;
    for (let i = 0; i < count; i++) {
      let w = 0, sx = 0, sy = 0;
      for (let k = -4; k <= 4; k++) {
        const j = from + (closed ? (i + k + count * 4) % count : i + k);
        if (j < from || j >= to) continue;
        const f = (5 - Math.abs(k)) * (on[j] >= 0 ? 1 : 0.4);
        w += f; sx += f * rx[j]; sy += f * ry[j];
      }
      x[from + i] = qx[from + i] + sx / w; y[from + i] = qy[from + i] + sy / w;
    }
  }
  const joints = new Map<number, number[]>();
  la.joint.forEach((id, i) => { if (id) joints.set(id, [...(joints.get(id) ?? []), i]); });
  for (const ids of joints.values()) {
    const mx = ids.reduce((s, i) => s + x[i], 0) / ids.length, my = ids.reduce((s, i) => s + y[i], 0) / ids.length;
    for (const i of ids) { x[i] = mx; y[i] = my; }
  }
  return { x, y, a: ma, b: mb, on, links, whole: [start.sim[0], start.sim[1]] };
}

/** The turn, size and place of the whole drawing that brings it closest to the other */
function wholeStart(A: Prepared, B: Prepared, size: number, pins: readonly TweenPin[]): { c: [number, number]; sim: Sim } {
  const mean = (v: Float32Array) => v.reduce((s, q) => s + q, 0) / Math.max(1, v.length);
  const c: [number, number] = [mean(A.lines.x), mean(A.lines.y)], to: [number, number] = [mean(B.lines.x), mean(B.lines.y)];
  const spreadOf = (P: Prepared, [cx, cy]: [number, number]) => Math.sqrt(P.lines.x.reduce((s, x, i) => s + (x - cx) ** 2 + (P.lines.y[i] - cy) ** 2, 0) / Math.max(1, P.n));
  const ratio = Math.max(0.3, Math.min(3, spreadOf(B, to) / Math.max(1, spreadOf(A, c))));
  const some = (n: number, max: number) => Array.from({ length: Math.min(n, max) }, (_, k) => Math.floor((k * n) / Math.min(n, max)));
  const ia = some(A.n, 350), ib = some(B.n, 350);
  const reach = 0.12 * size;
  const score = (sim: Sim) => {
    const [a, b, ex, ey] = sim;
    let s = 0;
    const qx = new Float32Array(A.n), qy = new Float32Array(A.n);
    for (let i = 0; i < A.n; i++) { const x = A.lines.x[i] - c[0], y = A.lines.y[i] - c[1]; qx[i] = a * x - b * y + ex; qy[i] = b * x + a * y + ey; }
    const cost = (j: number, x: number, y: number, P: Pick<Prepared, 'lines'> | null) => (j < 0 ? 1 : Math.min(1, Math.hypot((P ? P.lines.x[j] : qx[j]) - x, (P ? P.lines.y[j] : qy[j]) - y) / reach));
    for (const i of ia) {
      const ux = a * A.tx[i] - b * A.ty[i], uy = b * A.tx[i] + a * A.ty[i], len = Math.hypot(ux, uy) || 1;
      s += cost(B.index.nearest(qx[i], qy[i], reach, (k) => 0.4 * reach * reach * (1 - Math.abs(ux * B.tx[k] + uy * B.ty[k]) / len)), qx[i], qy[i], B) / ia.length;
    }
    const index = new PointIndex(qx, qy, size * 0.02);
    for (const j of ib) s += cost(index.nearest(B.lines.x[j], B.lines.y[j], reach), B.lines.x[j], B.lines.y[j], null) / ib.length;
    return s;
  };
  const settle = (sim: Sim): Sim => {
    for (let round = 0; round < 6; round++) {
      const fit = new SimFit(...c), wide = size * (0.16 - round * 0.02);
      for (const i of ia) {
        const x = A.lines.x[i] - c[0], y = A.lines.y[i] - c[1], qx = sim[0] * x - sim[1] * y + sim[2], qy = sim[1] * x + sim[0] * y + sim[3];
        const ux = sim[0] * A.tx[i] - sim[1] * A.ty[i], uy = sim[1] * A.tx[i] + sim[0] * A.ty[i], len = Math.hypot(ux, uy) || 1;
        const j = B.index.nearest(qx, qy, wide, (k) => 0.6 * wide * wide * (1 - Math.abs(ux * B.tx[k] + uy * B.ty[k]) / len));
        if (j < 0) continue;
        fit.add(A.lines.x[i], A.lines.y[i], B.lines.x[j], B.lines.y[j], -B.ty[j], B.tx[j], 1);
        fit.add(A.lines.x[i], A.lines.y[i], B.lines.x[j], B.lines.y[j], B.tx[j], B.ty[j], 0.25);
      }
      sim = fit.solve(sim, 1 + fit.weight * 0.05, size * 0.3);
    }
    return sim;
  };
  /** How far the places the painter named are off */
  const missed = ([a, b, ex, ey]: Sim) => (pins.length ? pins.reduce((s, [x, y, u, v]) => {
    const px = x - c[0], py = y - c[1];
    return s + Math.min(1, Math.hypot(a * px - b * py + ex - u, b * px + a * py + ey - v) / (0.2 * size));
  }, 0) / pins.length : 0);
  const tries: Array<{ sim: Sim; cost: number }> = [];
  const attempt = (sim: Sim) => { const s = settle(sim); tries.push({ sim: s, cost: score(s) + 0.5 * missed(s) + 0.1 * (1 - Math.cos(Math.atan2(s[1], s[0]))) + 0.06 * Math.abs(Math.log(Math.hypot(s[0], s[1]))) }); };
  attempt([1, 0, c[0], c[1]]);
  if (pins.length >= 2) {
    const fit = new SimFit(...c);
    for (const [px, py, tx, ty] of pins) { fit.add(px, py, tx, ty, 1, 0, 1); fit.add(px, py, tx, ty, 0, 1, 1); }
    const sim = fit.solve([1, 0, c[0], c[1]], 1e-4, size), s = Math.hypot(sim[0], sim[1]);
    if (s > 0.25 && s < 4) attempt(sim);
  }
  for (const degrees of [0, 15, -15, 30, -30, 45, -45, 60, -60, 80, -80]) {
    for (const size of Math.abs(ratio - 1) > 0.12 ? [1, ratio] : [1]) attempt([Math.cos((degrees * Math.PI) / 180) * size, Math.sin((degrees * Math.PI) / 180) * size, to[0], to[1]]);
  }
  return { c, sim: tries.sort((p, q) => p.cost - q.cost)[0].sim };
}

const sizeOf = (lines: TracedLines) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < lines.x.length; i++) { x0 = Math.min(x0, lines.x[i]); x1 = Math.max(x1, lines.x[i]); y0 = Math.min(y0, lines.y[i]); y1 = Math.max(y1, lines.y[i]); }
  return lines.x.length ? Math.hypot(x1 - x0, y1 - y0) : 0;
};

function features(lines: TracedLines) {
  const adjacency = detectCurveIntersections(lines);
  return { curve: curvesOf(lines), turns: lines.curves.map((_, i) => computeTurningSignature(lines, i)),
    topology: adjacency.map(group => [group.size, [...group].reduce((sum, j) => sum + adjacency[j].size, 0)]) };
}

function withFeatures(a: ReturnType<typeof features>, b: ReturnType<typeof features>, regions: Agree | null): Agree {
  const cache = new Map<number, number>();
  return (i, j, along) => {
    const u = a.curve[i], v = b.curve[j], key = (u*b.turns.length + v)*2 + Number(along);
    let penalty = cache.get(key);
    if (penalty === undefined) {
      const distance = turningDistance(a.turns[u], b.turns[v], !along);
      const [degree, peers] = a.topology[u], [other, adjacent] = b.topology[v];
      penalty = 0.19 * Math.min(1, distance / 1.5) + 0.11 * Math.min(1, Math.abs(degree-other) + 0.2*Math.abs(peers-adjacent));
      cache.set(key, penalty);
    }
    return (regions ? regions(i,j,along) : 1) * (1-penalty);
  };
}

export function matchLines(a: TracedLines, b: TracedLines, named: readonly TweenPin[] = [], areas?: { a: LineAreas; b: LineAreas } | null): TweenMatch | null {
  if (a.x.length < 2 || b.x.length < 2) return null;
  const size = Math.max(40, (sizeOf(a) + sizeOf(b)) / 2);
  const A = prepare(a, size, areas?.a), B = prepare(b, size, areas?.b);
  // A finger never hits a line exactly: both ends of a pair go to an end or corner nearby, else to the line
  const pins = named.map((pin): TweenPin => {
    const [x, y, u, v] = pin, reach = size * 0.015;
    const p = A.special.index.nearest(x, y, reach), q = B.special.index.nearest(u, v, reach);
    if (p >= 0 && q >= 0) { const i = A.special.ids[p], j = B.special.ids[q]; return [a.x[i], a.y[i], b.x[j], b.y[j]]; }
    const i = A.index.nearest(x, y, reach), j = B.index.nearest(u, v, reach);
    return i >= 0 && j >= 0 ? [a.x[i], a.y[i], b.x[j], b.y[j]] : pin;
  });
  const start = wholeStart(A, B, size, pins);
  const [m, k, ex, ey] = start.sim, det = m * m + k * k;
  const back = pins.map(([x, y, u, v]) => [u, v, x, y] as TweenPin);
  const fa = features(a), fb = features(b);
  const ab = align(A, B, size, pins, start, withFeatures(fa, fb, agreement(A, B, areas?.a, areas?.b, start, pins)), areas ? (x, y) => solidAt(areas.a, x, y) : undefined);
  const home: typeof start = { c: [ex, ey], sim: [m / det, -k / det, start.c[0], start.c[1]] };
  const ba = align(B, A, size, back, home, withFeatures(fb, fa, agreement(B, A, areas?.b, areas?.a, home, back)), areas ? (x, y) => solidAt(areas.b, x, y) : undefined);
  // Found only when the way back leads to where it came from, and the line there keeps its shape
  const zones = [...detectSelfIntersectionAndFoldZones(a, ab, ab, size, ba, 'b'),
    ...detectSelfIntersectionAndFoldZones(b, ba, ba, size, ab, 'a')];
  const bent = [bentOf(a, ab), bentOf(b, ba)];
  const check = (one: LineMatch, two: LineMatch, from: TracedLines, bend: Uint8Array) => {
    const ok = Uint8Array.from(one.on, (j, i) => (j >= 0 && !bend[i] && Math.hypot(two.x[j] - from.x[i], two.y[j] - from.y[i]) < 0.05 * size ? 1 : 0));
    ok.forEach((v, i) => { if (!v) one.on[i] = -1; });
    return ok.reduce((s, v) => s + v, 0) / Math.max(1, ok.length);
  };
  const on = Int32Array.from(ab.on);
  const found: [number, number] = [check(ab, ba, a, bent[0]), check(ba, { ...ab, on }, b, bent[1])];
  return { ab, ba, found, gaps: mergeTweenGaps([...gapsOf(a, ab.on, 'a', size), ...gapsOf(b, ba.on, 'b', size), ...zones], size*0.002) };
}

/** Points where the line would be pulled long or folded: more than a drawing does between two keys */
function bentOf(lines: TracedLines, match: LineMatch): Uint8Array {
  const out = new Uint8Array(lines.x.length), whole = Math.hypot(...match.whole) || 1, SPAN = 6;
  for (const { from, to } of lines.curves) {
    for (let i = from; i + SPAN < to; i++) {
      const j = i + SPAN, m = i + SPAN / 2;
      const was = Math.hypot(lines.x[j] - lines.x[i], lines.y[j] - lines.y[i]), now = Math.hypot(match.x[j] - match.x[i], match.y[j] - match.y[i]) / whole;
      const turn = (x: Float32Array, y: Float32Array) => { const ax = x[m] - x[i], ay = y[m] - y[i], bx = x[j] - x[m], by = y[j] - y[m]; return Math.atan2(cross(ax, ay, bx, by), ax * bx + ay * by); };
      const fold = Math.abs(turn(match.x, match.y) - turn(lines.x, lines.y));
      if (now > was * 2.2 + lines.step || (fold > 1 && fold < 5.2)) out.fill(1, i, j + 1);
    }
  }
  return out;
}

/** Runs of points without a counterpart, those close together as one place */
function gapsOf(lines: TracedLines, on: Int32Array, side: 'a' | 'b', size: number): TweenGap[] {
  const lost: number[] = [];
  on.forEach((j, i) => { if (j < 0) lost.push(i); });
  if (!lost.length) return [];
  const reach = Math.max(lines.step * 1.6, size * 0.03);
  const group = new Int32Array(lost.length).fill(-1), out: TweenGap[] = [];
  const cells = new Map<string, number[]>();
  lost.forEach((i, k) => { const key = `${Math.floor(lines.x[i] / reach)},${Math.floor(lines.y[i] / reach)}`; cells.set(key, [...(cells.get(key) ?? []), k]); });
  for (let s = 0; s < lost.length; s++) {
    if (group[s] >= 0) continue;
    const list = [s];
    group[s] = s;
    for (let h = 0; h < list.length; h++) {
      const i = lost[list[h]], cx = Math.floor(lines.x[i] / reach), cy = Math.floor(lines.y[i] / reach);
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) for (const k of cells.get(`${cx + u},${cy + v}`) ?? []) {
        if (group[k] < 0 && Math.hypot(lines.x[lost[k]] - lines.x[i], lines.y[lost[k]] - lines.y[i]) <= reach) { group[k] = s; list.push(k); }
      }
    }
    const length = list.length * lines.step;
    if (length < size * 0.03) continue;
    const xs = list.map((k) => lines.x[lost[k]]), ys = list.map((k) => lines.y[lost[k]]);
    const x = Math.min(...xs), y = Math.min(...ys);
    out.push({ side, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, length });
  }
  return out;
}

/**
 * The lines part of the way (0–1) to where they were found on the other drawing. Every piece turns while it
 * moves, so an arm swings on an arc and keeps its length instead of cutting across.
 */
export function moveLines(lines: TracedLines, match: LineMatch, other: TracedLines, t: number, shift: readonly [number, number] = [0, 0], guides: readonly TweenMotionGuide[] = []): TracedLines {
  const n = lines.x.length;
  // Start: the whole drawing on its arc. The middle of the drawing stays on it
  const angle = Math.atan2(match.whole[1], match.whole[0]), grow = Math.log(Math.hypot(match.whole[0], match.whole[1]) || 1);
  const exp = (s: number): [number, number] => [Math.exp(grow * s) * Math.cos(angle * s), Math.exp(grow * s) * Math.sin(angle * s)];
  const [pr, pi] = exp(t), [fr, fi] = exp(1);
  const dr = fr - 1, d2 = dr * dr + fi * fi;
  const kr = d2 < 1e-6 ? t : ((pr - 1) * dr + pi * fi) / d2, ki = d2 < 1e-6 ? 0 : (pi * dr - (pr - 1) * fi) / d2;
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dx = match.x[i] - lines.x[i], dy = match.y[i] - lines.y[i];
    x[i] = lines.x[i] + kr * dx - ki * dy; y[i] = lines.y[i] + ki * dx + kr * dy;
  }
  // Then every link takes its own turn and length: least squares by conjugate gradients
  const { from, to, weight } = match.links, m = from.length, wx = new Float64Array(m), wy = new Float64Array(m);
  // linksOf puts ordered stroke edges before the joints and cross-stroke constraints.
  let edge = 0;
  for (const { from: first, to: end, closed } of lines.curves) {
    const ids = Array.from({ length: end-first }, (_, i) => first+i);
    if (closed && ids.length > 2) ids.push(first);
    const points = (p: Pick<TracedLines, 'x' | 'y'>) => ids.map(i => ({ x: p.x[i], y: p.y[i] }));
    const curve = interpolateCurveArcRotation(points(lines), points(match), t);
    for (let i = 1; i < curve.length; i++, edge++) {
      wx[edge] = curve[i].x - curve[i-1].x;
      wy[edge] = curve[i].y - curve[i-1].y;
    }
  }
  // Joints and soft links across strokes follow the fitted neighborhood rotation.
  for (let k = edge; k < m; k++) {
    const i = from[k], j = to[k];
    const turn = Math.atan2(match.b[i]+match.b[j], match.a[i]+match.a[j]);
    const a = turn*t, b = turn*(t-1);
    const dx = lines.x[j]-lines.x[i], dy = lines.y[j]-lines.y[i];
    const ex = match.x[j]-match.x[i], ey = match.y[j]-match.y[i];
    wx[k] = (1-t)*(Math.cos(a)*dx-Math.sin(a)*dy) + t*(Math.cos(b)*ex-Math.sin(b)*ey);
    wy[k] = (1-t)*(Math.sin(a)*dx+Math.cos(a)*dy) + t*(Math.sin(b)*ex+Math.cos(b)*ey);
  }
  for (const [v, want] of [[x, wx], [y, wy]] as const) {
    const r = new Float64Array(n), q = new Float64Array(n);
    for (let k = 0; k < m; k++) { const e = weight[k] * (want[k] - (v[to[k]] - v[from[k]])); r[to[k]] += e; r[from[k]] -= e; }
    const p = Float64Array.from(r);
    let rr = r.reduce((s, e) => s + e * e, 0);
    for (let round = 0; round < 500 && rr > n * 1e-6; round++) {
      q.fill(0);
      for (let k = 0; k < m; k++) { const e = weight[k] * (p[to[k]] - p[from[k]]); q[to[k]] += e; q[from[k]] -= e; }
      let pq = 0;
      for (let i = 0; i < n; i++) pq += p[i] * q[i];
      if (pq <= 0) break;
      const alpha = rr / pq;
      let next = 0;
      for (let i = 0; i < n; i++) { v[i] += alpha * p[i]; r[i] -= alpha * q[i]; next += r[i] * r[i]; }
      const beta = next / rr;
      for (let i = 0; i < n; i++) p[i] = r[i] + beta * p[i];
      rr = next;
    }
  }
  if (t > 0 && t < 1) {
    const scale = 1 + t * (Math.exp(grow) - 1);
    const rest = (v: Float32Array) => Float64Array.from(v, z => z * scale);
    const rigid = regularizeArapFrame(rest(lines.x), rest(lines.y), x, y, match.links);
    const blend = 4 * t * (1-t);
    for (let i = 0; i < n; i++) {
      x[i] += blend * (rigid.x[i] - x[i]);
      y[i] += blend * (rigid.y[i] - y[i]);
      if (guides.length) {
        const p = applyMotionGuides(x[i], y[i], lines.x[i], lines.y[i], match.x[i], match.y[i], t, guides);
        x[i] = p.x; y[i] = p.y;
      }
    }
  }
  const r = Float32Array.from(lines.r, (v, i) => (match.on[i] >= 0 ? v + (other.r[match.on[i]] - v) * t : v));
  const opacity = Float32Array.from(lines.opacity, (v, i) => (match.on[i] >= 0 ? v + (other.opacity[match.on[i]] - v) * t : v));
  return { ...lines, x: Float32Array.from(x, (v) => v + shift[0]), y: Float32Array.from(y, (v) => v + shift[1]), r, opacity };
}

/** The drawing at `t`: the first one's lines up to halfway, the second one's after that */
export function tweenLines(a: TracedLines, b: TracedLines, match: TweenMatch, t: number, shift?: readonly [number, number], guides: readonly TweenMotionGuide[] = []): TracedLines {
  if (t <= 0.5) return moveLines(a, match.ab, b, t, shift, guides);
  return moveLines(b, match.ba, a, 1-t, shift, guides.map(g => ({ ...g,
    startX: g.endX, startY: g.endY, endX: g.startX, endY: g.startY })));
}
