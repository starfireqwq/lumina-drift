import { inkOf } from './regionColor';

/** Line art as thin lines with a width: what 自動產生中割 moves about and draws again */
export interface TracedLines {
  /** Points along the lines, about `step` px apart */
  x: Float32Array;
  y: Float32Array;
  /** Half the width of the line there */
  r: Float32Array;
  /** 0–1 */
  opacity: Float32Array;
  /** r << 16 | g << 8 | b */
  color: Uint32Array;
  /** Points `from` to `to` (excluded) form one line; closed: the last point goes on to the first */
  curves: Array<{ from: number; to: number; closed: boolean }>;
  /** Points with the same number (> 0) are one place where lines meet */
  joint: Int32Array;
  step: number;
  corner?: Uint8Array;
}

export interface TraceOptions {
  threshold?: number;
  minComponentArea?: number;
  step?: number;
  /** Zero or null keeps sampling independent of the rest of the drawing. */
  maxPoints?: number | null;
  preserveCorners?: boolean;
  extractRaw?: boolean;
}

/** Points of one drawing: more take long and match no better */
const MAX_POINTS = 5000;

const D8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;

/** Wears the lines down to one pixel; `mask` keeps a border of zeros */
function thin(mask: Uint8Array, w: number, ink: number[]): number[] {
  const N = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  let list = ink;
  for (let changed = true; changed;) {
    changed = false;
    for (const odd of [0, 1]) {
      const gone: number[] = [];
      for (const p of list) {
        if (!mask[p]) continue;
        const a = mask[p + N[0]], b = mask[p + N[1]], c = mask[p + N[2]], d = mask[p + N[3]], e = mask[p + N[4]], f = mask[p + N[5]], g = mask[p + N[6]], h = mask[p + N[7]];
        const count = a + b + c + d + e + f + g + h;
        if (count < 2 || count > 6) continue;
        const turns = +(!a && b) + +(!b && c) + +(!c && d) + +(!d && e) + +(!e && f) + +(!f && g) + +(!g && h) + +(!h && a);
        if (turns !== 1) continue;
        if (odd ? (a && c && g) || (a && e && g) : (a && c && e) || (c && e && g)) continue;
        gone.push(p);
      }
      if (gone.length) { changed = true; for (const p of gone) mask[p] = 0; }
    }
    list = list.filter((p) => mask[p]);
  }
  // Steps two pixels wide are left: take the corner pixel away where the line stays whole without it
  for (const p of list) {
    const v = N.map((o) => mask[p + o]);
    const count = v.reduce((s, q) => s + q, 0);
    if (count < 2) continue;
    // Pieces of the ring around p, neighbours by side or corner
    let pieces = 0;
    for (let i = 0; i < 8; i++) if (v[i] && !v[(i + 7) % 8] && !(i % 2 === 0 && v[(i + 6) % 8])) pieces++;
    if (pieces === 1 && count < 7) {
      const spread = v.lastIndexOf(1) - v.indexOf(1);
      // An end with two pixels next to each other stays an end
      if (count === 2 && (spread === 1 || spread === 7)) { mask[p] = 0; continue; }
      if (count > 2 || spread === 2 || spread === 6) mask[p] = 0;
    }
  }
  return list.filter((p) => mask[p]);
}

/** Distance to the nearest pixel outside the ink, in px */
function depthOf(mask: Uint8Array, w: number, ink: number[]): Float32Array {
  const d = new Float32Array(mask.length);
  for (const p of ink) d[p] = 1e6;
  const S = Math.SQRT2;
  for (const p of ink) d[p] = Math.min(d[p], d[p - 1] + 1, d[p - w] + 1, d[p - w - 1] + S, d[p - w + 1] + S);
  for (let i = ink.length - 1; i >= 0; i--) { const p = ink[i]; d[p] = Math.min(d[p], d[p + 1] + 1, d[p + w] + 1, d[p + w + 1] + S, d[p + w - 1] + S); }
  return d;
}

interface Chain { pts: Array<[number, number]>; a: number; b: number; closed: boolean }

export function traceLines(px: Uint8Array | Uint8ClampedArray, width: number, height: number, options: TraceOptions = {}): TracedLines {
  const threshold = options.threshold ?? 96;
  const density = inkOf(px, width * height);
  const w = width + 2;
  const mask = new Uint8Array(w * (height + 2));
  let ink: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (density((y * width + x) * 4) >= threshold) { const p = (y + 1) * w + x + 1; mask[p] = 1; ink.push(p); }
  // Specks are dirt
  const seen = new Uint8Array(mask.length), keep: number[] = [];
  for (const start of ink) {
    if (seen[start]) continue;
    const piece = [start];
    seen[start] = 1;
    for (let i = 0; i < piece.length; i++) for (const [dx, dy] of D8) { const q = piece[i] + dy * w + dx; if (mask[q] && !seen[q]) { seen[q] = 1; piece.push(q); } }
    if (piece.length >= (options.minComponentArea ?? 6)) for (const p of piece) keep.push(p); else for (const p of piece) mask[p] = 0;
  }
  ink = keep.sort((a, b) => a - b);
  const depth = depthOf(mask, w, ink);
  const bones = thin(mask, w, ink);

  const raw = options.extractRaw || options.preserveCorners;
  // A diagonal shortcut across an orthogonal bend creates a spurious branch.
  const near = (p: number) => D8.filter(([dx, dy]) =>
    !raw || !dx || !dy || (!mask[p + dx] && !mask[p + dy * w])
  ).map(([dx, dy]) => p + dy * w + dx).filter((q) => mask[q]);
  const nodeOf = new Int32Array(mask.length);
  const nodes: Array<{ x: number; y: number; r: number }> = [{ x: 0, y: 0, r: 0 }];
  for (const start of bones) {
    if (nodeOf[start] || near(start).length === 2) continue;
    const id = nodes.length, group = [start];
    nodeOf[start] = id;
    for (let i = 0; i < group.length; i++) for (const q of near(group[i])) if (!nodeOf[q] && near(q).length !== 2) { nodeOf[q] = id; group.push(q); }
    nodes.push({
      x: group.reduce((s, p) => s + (p % w) - 1, 0) / group.length, y: group.reduce((s, p) => s + Math.floor(p / w) - 1, 0) / group.length,
      r: group.reduce((r, p) => Math.max(r, depth[p]), 0),
    });
  }
  const at = (p: number): [number, number] => [(p % w) - 1, Math.floor(p / w) - 1];
  const used = new Uint8Array(mask.length);
  let chains: Chain[] = [];
  const walk = (from: number, first: number) => {
    const pts = [at(first)];
    used[first] = 1;
    let last = from, p = first;
    for (;;) {
      const next = near(p).filter((q) => q !== last && !(used[q] && !nodeOf[q]));
      const node = next.find((q) => nodeOf[q] && (nodeOf[q] !== nodeOf[from] || pts.length > 2));
      if (node !== undefined) return { pts, end: nodeOf[node] };
      const on = next.find((q) => !nodeOf[q]);
      if (on === undefined) return { pts, end: 0 };
      last = p; p = on; used[p] = 1; pts.push(at(p));
    }
  };
  const touched = new Set<number>();
  for (const p of bones) {
    if (!nodeOf[p]) continue;
    for (const q of near(p)) {
      if (nodeOf[q] || used[q]) continue;
      const { pts, end } = walk(p, q);
      const a = nodeOf[p];
      chains.push({ pts: [[nodes[a].x, nodes[a].y], ...pts, ...(end ? [[nodes[end].x, nodes[end].y] as [number, number]] : [])], a, b: end, closed: false });
      touched.add(a).add(end);
    }
  }
  nodes.forEach((n, i) => { if (i && !touched.has(i)) chains.push({ pts: [[n.x, n.y], [n.x + 0.01, n.y]], a: i, b: 0, closed: false }); }); // a dot
  for (const p of bones) if (!nodeOf[p] && !used[p]) { const { pts } = walk(p, p); if (pts.length > 3) chains.push({ pts, a: 0, b: 0, closed: true }); }

  // Little side branches come from the shape of the line's edge, not from the drawing
  const lengthOf = (c: Chain) => c.pts.reduce((s, [x, y], i) => (i ? s + Math.hypot(x - c.pts[i - 1][0], y - c.pts[i - 1][1]) : 0), 0);
  for (let round = 0; round < 2; round++) {
    const degree = new Int32Array(nodes.length);
    for (const c of chains) { if (c.a) degree[c.a]++; if (c.b) degree[c.b]++; }
    const spur = (c: Chain) => {
      const joint = c.a && degree[c.a] > 2 && (!c.b || degree[c.b] === 1) ? c.a : c.b && degree[c.b] > 2 && (!c.a || degree[c.a] === 1) ? c.b : 0;
      return joint > 0 && lengthOf(c) < nodes[joint].r * 1.5 + 2;
    };
    chains = chains.filter((c) => { if (!spur(c)) return true; if (c.a) degree[c.a]--; if (c.b) degree[c.b]--; return false; });
    // Two lines left at a place are one
    for (let n = 1; n < nodes.length; n++) {
      if (degree[n] !== 2) continue;
      const pair = chains.filter((c) => c.a === n || c.b === n);
      if (pair.length !== 2) { if (pair.length === 1 && pair[0].a === n && pair[0].b === n) Object.assign(pair[0], { closed: true, a: 0, b: 0, pts: pair[0].pts.slice(0, -1) }); degree[n] = 0; continue; }
      const [p, q] = pair;
      if (p.a === n) { p.pts.reverse(); [p.a, p.b] = [p.b, p.a]; }
      if (q.b === n) { q.pts.reverse(); [q.a, q.b] = [q.b, q.a]; }
      for (let i = 1; i < q.pts.length; i++) p.pts.push(q.pts[i]);
      p.b = q.b;
      chains.splice(chains.indexOf(q), 1);
      degree[n] = 0;
      if (p.a && p.a === p.b && degree[p.a] === 2) { p.closed = true; p.pts.pop(); degree[p.a] = 0; p.a = p.b = 0; }
    }
  }

  // Smooth away the pixel steps, then points at even distances. A drawing of very many lines gets fewer points
  const budget = options.maxPoints === undefined ? MAX_POINTS : options.maxPoints;
  const step = raw ? 1 : Math.max(0.25, options.step ?? 5, budget && budget > 0
    ? chains.reduce((s, c) => s + lengthOf(c), 0) / budget : 0);
  const X: number[] = [], Y: number[] = [], J: number[] = [];
  const curves: TracedLines['curves'] = [];
  for (const c of chains) {
    if (raw) {
      const from = X.length;
      for (const [x, y] of c.pts) { X.push(x); Y.push(y); J.push(0); }
      if (!c.closed) { J[from] = c.a; J[X.length - 1] = c.b; }
      curves.push({ from, to: X.length, closed: c.closed });
      continue;
    }
    let pts = c.pts;
    for (let pass = 0; pass < 4 && pts.length > 2; pass++) {
      const n = pts.length;
      pts = pts.map(([x, y], i) => {
        if (!c.closed && (i === 0 || i === n - 1)) return [x, y];
        const p = pts[(i + n - 1) % n], q = pts[(i + 1) % n];
        return [(p[0] + 2 * x + q[0]) / 4, (p[1] + 2 * y + q[1]) / 4];
      });
    }
    if (c.closed) pts = [...pts, pts[0]];
    const along = [0];
    for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = along[along.length - 1], parts = Math.max(1, Math.round(total / step)), from = X.length;
    for (let k = 0, i = 1; k < (c.closed ? Math.max(3, parts) : parts + 1); k++) {
      const d = (total * k) / (c.closed ? Math.max(3, parts) : parts);
      while (i < pts.length - 1 && along[i] < d) i++;
      const f = along[i] > along[i - 1] ? (d - along[i - 1]) / (along[i] - along[i - 1]) : 0;
      X.push(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f);
      Y.push(pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f);
      J.push(0);
    }
    if (!c.closed) { J[from] = c.a; J[J.length - 1] = c.b; }
    curves.push({ from, to: X.length, closed: c.closed });
  }
  const n = X.length;
  const lines: TracedLines = {
    x: Float32Array.from(X), y: Float32Array.from(Y), r: new Float32Array(n), opacity: new Float32Array(n), color: new Uint32Array(n),
    curves, joint: Int32Array.from(J), step,
  };
  if (!n) return lines;

  // Width, strength and colour from the pixels each point is the nearest one to
  const index = new PointIndex(lines.x, lines.y, Math.max(8, step * 2));
  const sum = new Float64Array(n), top = new Float64Array(n), cr = new Float64Array(n), cg = new Float64Array(n), cb = new Float64Array(n), deep = new Float32Array(n);
  const measure = (p: number) => {
    const [x, y] = at(p);
    const i = (y * width + x) * 4, v = density(i) / 255;
    if (v <= 0.02) return;
    const k = index.nearest(x, y, 400);
    if (k < 0) return;
    sum[k] += v; top[k] = Math.max(top[k], v); deep[k] = Math.max(deep[k], depth[p]);
    const a = px[i + 3] || 1;
    cr[k] += v * Math.min(255, (px[i] * 255) / a); cg[k] += v * Math.min(255, (px[i + 1] * 255) / a); cb[k] += v * Math.min(255, (px[i + 2] * 255) / a);
  };
  const fringe = new Uint8Array(mask.length);
  for (const p of ink) {
    measure(p);
    for (const [dx, dy] of D8) {
      const q = p + dy * w + dx;
      if (depth[q] || fringe[q]) continue;
      fringe[q] = 1;
      const x = (q % w) - 1, y = Math.floor(q / w) - 1;
      if (x >= 0 && y >= 0 && x < width && y < height) measure(q);
    }
  }
  for (const { from, to, closed } of curves) {
    const count = to - from;
    const wide: number[] = [];
    for (let i = from; i < to; i++) {
      const share = count === 1 || (!closed && (i === from || i === to - 1)) ? 0.5 : 1;
      const len = Math.max(1, share * step), r = Math.max(0.5, deep[i]);
      wide.push(Math.max(r - 1, Math.min(r + 0.6, sum[i] / Math.max(0.05, top[i]) / len / 2)));
      if (!sum[i]) wide[wide.length - 1] = NaN;
    }
    // A line end also counts the pixels of its cap, a joint those of the other lines
    for (const [end, inner] of closed || count < 3 ? [] : [[0, 1], [count - 1, count - 2]]) if (wide[inner] > 0) wide[end] = Math.min(Number.isNaN(wide[end]) ? Infinity : wide[end], wide[inner]);
    for (let i = 0; i < count; i++) {
      let s = 0, v = 0, o = 0;
      for (let k = -2; k <= 2; k++) {
        const j = closed ? (i + k + count) % count : i + k;
        if (j < 0 || j >= count || Number.isNaN(wide[j])) continue;
        const f = 3 - Math.abs(k);
        s += f; v += f * wide[j]; o += f * top[from + j];
      }
      const q = from + i, all = sum[q] || 1;
      lines.r[q] = s ? Math.max(0.4, v / s) : 1;
      lines.opacity[q] = s ? o / s : 1;
      lines.color[q] = (Math.round(cr[q] / all) << 16) | (Math.round(cg[q] / all) << 8) | Math.round(cb[q] / all);
    }
  }
  return lines;
}

/** Nearest-point lookup */
export class PointIndex {
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly x: ArrayLike<number>, private readonly y: ArrayLike<number>, private readonly size: number, every = 1) {
    for (let i = 0; i < x.length; i += every) {
      const key = this.key(Math.floor(x[i] / size), Math.floor(y[i] / size));
      const cell = this.cells.get(key);
      if (cell) cell.push(i); else this.cells.set(key, [i]);
    }
  }
  private key(cx: number, cy: number) { return (cx + 32768) * 65536 + (cy + 32768); }

  /** Every point within `reach` */
  within(px: number, py: number, reach: number, visit: (i: number, d2: number) => void) {
    const x0 = Math.floor((px - reach) / this.size), x1 = Math.floor((px + reach) / this.size), y0 = Math.floor((py - reach) / this.size), y1 = Math.floor((py + reach) / this.size);
    for (let v = y0; v <= y1; v++) for (let u = x0; u <= x1; u++) for (const i of this.cells.get(this.key(u, v)) ?? []) {
      const d = (this.x[i] - px) ** 2 + (this.y[i] - py) ** 2;
      if (d <= reach * reach) visit(i, d);
    }
  }

  /** Index of the point that costs least within `reach`, −1 when there is none; `extra` adds to the squared distance */
  nearest(px: number, py: number, reach: number, extra?: (i: number) => number): number {
    const cx = Math.floor(px / this.size), cy = Math.floor(py / this.size), rings = Math.ceil(reach / this.size);
    let best = -1, cost = reach * reach;
    for (let ring = 0; ring <= rings; ring++) {
      const inner = Math.max(0, ring - 1) * this.size;
      if (inner * inner > cost) break;
      for (let v = -ring; v <= ring; v++) {
        for (let u = -ring; u <= ring; u += Math.abs(v) === ring ? 1 : 2 * ring || 1) {
          for (const i of this.cells.get(this.key(cx + u, cy + v)) ?? []) {
            let d = (this.x[i] - px) ** 2 + (this.y[i] - py) ** 2;
            if (d >= cost) continue;
            if (extra) d += extra(i);
            if (d < cost) { cost = d; best = i; }
          }
        }
      }
    }
    return best;
  }
}

/** More points where they lie far apart, on a smooth way through them; corners stay corners */
function closer(lines: TracedLines, gap: number): TracedLines {
  const parts = Math.ceil(lines.step / gap);
  if (parts < 2) return lines;
  const X: number[] = [], Y: number[] = [], R: number[] = [], O: number[] = [], C: number[] = [], curves: TracedLines['curves'] = [];
  for (const { from, to, closed } of lines.curves) {
    const n = to - from, start = X.length;
    const at = (i: number) => from + (closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i)));
    const corner = (i: number) => {
      const p = at(i - 1), c = at(i), q = at(i + 1);
      if (p === c || q === c) return true;
      const ax = lines.x[c] - lines.x[p], ay = lines.y[c] - lines.y[p], bx = lines.x[q] - lines.x[c], by = lines.y[q] - lines.y[c];
      return ax * bx + ay * by < 0.7 * Math.hypot(ax, ay) * Math.hypot(bx, by);
    };
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = at(i), b = at(i + 1), p = at(i - 1), q = at(i + 2), sharpA = corner(i), sharpB = corner(i + 1);
      const way = (v: Float32Array, f: number) => {
        const d = v[b] - v[a], m0 = sharpA ? d : (v[b] - v[p]) / 2, m1 = sharpB ? d : (v[q] - v[a]) / 2, f2 = f * f, f3 = f2 * f;
        return (2 * f3 - 3 * f2 + 1) * v[a] + (f3 - 2 * f2 + f) * m0 + (3 * f2 - 2 * f3) * v[b] + (f3 - f2) * m1;
      };
      for (let k = 0; k < parts; k++) {
        const f = k / parts;
        X.push(way(lines.x, f)); Y.push(way(lines.y, f)); R.push(lines.r[a] + (lines.r[b] - lines.r[a]) * f); O.push(lines.opacity[a] + (lines.opacity[b] - lines.opacity[a]) * f); C.push(lines.color[a]);
      }
    }
    if (!closed) { const e = to - 1; X.push(lines.x[e]); Y.push(lines.y[e]); R.push(lines.r[e]); O.push(lines.opacity[e]); C.push(lines.color[e]); }
    curves.push({ from: start, to: X.length, closed });
  }
  return { x: Float32Array.from(X), y: Float32Array.from(Y), r: Float32Array.from(R), opacity: Float32Array.from(O), color: Uint32Array.from(C), curves, joint: new Int32Array(X.length), step: lines.step / parts };
}

export const scaleLines = (lines: TracedLines, k: number): TracedLines =>
  (k === 1 ? lines : { ...lines, x: lines.x.map((v) => v * k), y: lines.y.map((v) => v * k), r: lines.r.map((v) => v * k), step: lines.step * k });

/** Draws the lines again: premultiplied RGBA with soft edges */
export function drawLines(source: TracedLines, width: number, height: number, mode: 'smooth' | 'crisp' | 'hard' = 'smooth'): Uint8Array {
  const lines = closer(source, 5);
  const out = new Uint8Array(width * height * 4);
  const dab = (i: number, j: number) => {
    const ax = lines.x[i], ay = lines.y[i], bx = lines.x[j] - ax, by = lines.y[j] - ay, ra = lines.r[i], rb = lines.r[j];
    // Visit each major-axis pixel exactly once; do not threshold two half-covered rows.
    if (mode === 'hard' && Math.max(ra, rb) <= 0.75) {
      const horizontal = Math.abs(bx) >= Math.abs(by);
      const start = horizontal ? ax : ay, run = horizontal ? bx : by;
      const first = Math.max(0, Math.round(Math.min(start, start + run)));
      const last = Math.min((horizontal ? width : height) - 1, Math.round(Math.max(start, start + run)));
      for (let k = first; k <= last; k++) {
        const t = run ? Math.max(0, Math.min(1, (k - start) / run)) : 0;
        const x = horizontal ? k : Math.round(ax + t * bx), y = horizontal ? Math.round(ay + t * by) : k;
        if (x < 0 || y < 0 || x >= width || y >= height || lines.opacity[i] + t * (lines.opacity[j] - lines.opacity[i]) <= 0) continue;
        const p = (y * width + x) * 4, c = lines.color[t < 0.5 ? i : j];
        out[p] = c >> 16; out[p + 1] = c >> 8; out[p + 2] = c; out[p + 3] = 255;
      }
      return;
    }
    const len = bx * bx + by * by, reach = Math.max(ra, rb) + 1;
    const x0 = Math.max(0, Math.floor(Math.min(ax, ax + bx) - reach)), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, ax + bx) + reach));
    const y0 = Math.max(0, Math.floor(Math.min(ay, ay + by) - reach)), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, ay + by) + reach));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const f = len > 1e-6 ? Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by) / len)) : 0;
        const cover = ra + (rb - ra) * f + 0.5 - Math.hypot(x - ax - bx * f, y - ay - by * f);
        if (cover <= 0) continue;
        const alpha = lines.opacity[i] + (lines.opacity[j] - lines.opacity[i]) * f;
        const coverage = mode === 'crisp' ? Math.max(0, (cover - 0.5) * 3 + 0.5) : cover;
        const a = mode === 'hard' ? (cover >= 0.5 && alpha > 0 ? 255 : 0) : Math.round(Math.min(1, coverage) * alpha * 255);
        const p = (y * width + x) * 4;
        if (a <= out[p + 3]) continue;
        const c = lines.color[f < 0.5 ? i : j];
        out[p] = Math.round((((c >> 16) & 255) * a) / 255); out[p + 1] = Math.round((((c >> 8) & 255) * a) / 255); out[p + 2] = Math.round(((c & 255) * a) / 255); out[p + 3] = a;
      }
    }
  };
  for (const { from, to, closed } of lines.curves) {
    if (to - from === 1) dab(from, from);
    for (let i = from; i + 1 < to; i++) dab(i, i + 1);
    if (closed && to - from > 2) dab(to - 1, from);
  }
  return out;
}
