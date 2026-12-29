import { detectSelfIntersectionAndFoldZones, mergeTweenGaps } from './inbetweenV2';
import { computeStrokeBounds, sampleBezierSegment, type VectorAnchor, type VectorStroke } from '@atelier/shared';
import { matchLines, tweenLines, type LineAreas, type TweenGap, type TweenMatch, type TweenPin, type TweenMotionGuide } from './inbetween';
import { drawLines, scaleLines, traceLines, type TracedLines } from './lineTrace';
import { segmentLines, strengthOf } from './regionColor';

/** A line drawing: the strokes of a vector layer, or pixels (premultiplied RGBA) */
export interface TweenSource { pixels: Uint8Array; strokes?: VectorStroke[] }
export type TweenProblem = 'empty' | 'notLines';
export interface TweenPicture { gaps?: TweenGap[]; width: number; height: number; pixels: Uint8Array }
export interface TweenLoaded {
  /** Which of the two drawings cannot be used, and why */
  problem: { side: 'a' | 'b'; why: TweenProblem } | null;
  /** The two keys as they were read, for the overlay */
  a: TweenPicture; b: TweenPicture;
}
export interface TweenResult { found: [number, number]; gaps: TweenGap[] }
export type NewStroke = Omit<VectorStroke, 'id' | 'layerId' | 'createdAt'>;

/** Below this share of lines found on the other drawing nothing is made */
export const MIN_FOUND = 0.55;
/** Larger drawings are read at a smaller size; the lines are measured finer than a pixel anyway */
const READ_SIDE = 2400;
const LOOK_SIDE = 1280;

function smaller(px: Uint8Array, width: number, height: number, k: number): { px: Uint8Array; w: number; h: number } {
  if (k === 1) return { px, w: width, h: height };
  const w = Math.ceil(width / k), h = Math.ceil(height / k), out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = [0, 0, 0, 0];
    for (let v = y * k; v < Math.min(height, (y + 1) * k); v++) for (let u = x * k; u < Math.min(width, (x + 1) * k); u++) {
      const i = (v * width + u) * 4;
      s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; s[3] += px[i + 3];
    }
    for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = Math.round(s[c] / (k * k));
  }
  return { px: out, w, h };
}

const rgbOf = (hex: string) => {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})/i.exec(hex);
  if (!m) return 0;
  return parseInt(m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1], 16);
};

/** Vector strokes as lines: one stroke, one line. Ends that touch are one place */
export function strokeLines(strokes: readonly VectorStroke[], maxPoints = 5000): TracedLines {
  const ways = strokes.filter((s) => s.anchors.length).map((s) => {
    const pts: Array<[number, number, number]> = [[s.anchors[0].x, s.anchors[0].y, s.anchors[0].width / 2]];
    const ring = s.closed && s.anchors.length > 2 ? [...s.anchors, s.anchors[0]] : s.anchors;
    for (let i = 0; i + 1 < ring.length; i++) {
      const a = ring[i], b = ring[i + 1];
      const bits = Math.max(16, Math.min(400, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4)));
      const way = sampleBezierSegment(a, { x: a.cp2x ?? a.x, y: a.cp2y ?? a.y }, { x: b.cp1x ?? b.x, y: b.cp1y ?? b.y }, b, bits);
      for (let k = 1; k < way.length; k++) pts.push([way[k].x, way[k].y, (a.width + ((b.width - a.width) * k) / bits) / 2]);
    }
    const along = [0];
    for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { s, pts, along, total: along[along.length - 1], ring: ring !== s.anchors };
  });
  const step = Math.max(5, ways.reduce((n, w) => n + w.total, 0) / maxPoints);
  const X: number[] = [], Y: number[] = [], R: number[] = [], O: number[] = [], C: number[] = [], curves: TracedLines['curves'] = [];
  const ends: Array<{ i: number; r: number }> = [];
  for (const { s, pts, along, total, ring } of ways) {
    const from = X.length, parts = Math.max(ring ? 3 : 1, Math.round(total / step));
    for (let k = 0, i = 1; k < (ring ? parts : parts + 1); k++) {
      const d = (total * k) / parts;
      while (i < pts.length - 1 && along[i] < d) i++;
      const p = pts[Math.max(0, Math.min(pts.length, i) - 1)], q = pts[Math.min(pts.length - 1, i)], span = along[Math.min(pts.length - 1, i)] - along[i - 1];
      const f = span > 0 ? (d - along[i - 1]) / span : 0;
      X.push(p[0] + (q[0] - p[0]) * f); Y.push(p[1] + (q[1] - p[1]) * f); R.push(Math.max(0.4, p[2] + (q[2] - p[2]) * f)); O.push(s.opacity); C.push(rgbOf(s.color));
    }
    curves.push({ from, to: X.length, closed: ring });
    if (!ring) ends.push({ i: from, r: R[from] }, { i: X.length - 1, r: R[X.length - 1] });
  }
  const joint = new Int32Array(X.length);
  let count = 0;
  ends.forEach((e, k) => {
    for (let h = 0; h < k; h++) {
      const o = ends[h];
      if (Math.hypot(X[e.i] - X[o.i], Y[e.i] - Y[o.i]) > Math.max(2, e.r + o.r)) continue;
      joint[e.i] = joint[o.i] ||= ++count;
      break;
    }
  });
  return { x: Float32Array.from(X), y: Float32Array.from(Y), r: Float32Array.from(R), opacity: Float32Array.from(O), color: Uint32Array.from(C), curves, joint, step };
}

/** Lines as vector strokes: as few anchors as keep the curve within half a pixel of the line */
export function linesToStrokes(lines: TracedLines): NewStroke[] {
  return lines.curves.map(({ from, to, closed }) => {
    const n = to - from, last = closed ? n : n - 1;
    const id = (k: number) => from + (closed ? (k + n) % n : Math.max(0, Math.min(n - 1, k)));
    /** The way the line goes at a point, from the points around it; at a corner before and after it apart */
    const way = (k: number, side: -1 | 1): [number, number] => {
      const p = id(k - 1), c = id(k), q = id(k + 1);
      const ax = lines.x[c] - lines.x[p], ay = lines.y[c] - lines.y[p], bx = lines.x[q] - lines.x[c], by = lines.y[q] - lines.y[c];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      const corner = la > 0 && lb > 0 && ax * bx + ay * by < 0.8 * la * lb;
      const x = (corner && side > 0) || !la ? bx : (corner || !lb ? ax : ax / la + bx / lb), y = (corner && side > 0) || !la ? by : (corner || !lb ? ay : ay / la + by / lb);
      const l = Math.hypot(x, y) || 1;
      return [x / l, y / l];
    };
    const along = [0];
    for (let k = 1; k <= last; k++) along.push(along[k - 1] + Math.hypot(lines.x[id(k)] - lines.x[id(k - 1)], lines.y[id(k)] - lines.y[id(k - 1)]));
    const curve = (a: number, b: number) => {
      const third = (along[b] - along[a]) / 3, [ux, uy] = way(a, 1), [vx, vy] = way(b, -1), p = id(a), q = id(b);
      return { a: { x: lines.x[p], y: lines.y[p] }, c: { x: lines.x[p] + ux * third, y: lines.y[p] + uy * third }, d: { x: lines.x[q] - vx * third, y: lines.y[q] - vy * third }, b: { x: lines.x[q], y: lines.y[q] } };
    };
    const kept = new Set([0, last]);
    const todo: Array<[number, number]> = [];
    if (closed && n > 3) { const h = n >> 1; kept.add(h); todo.push([0, h], [h, n]); } else todo.push([0, last]);
    while (todo.length) {
      const [a, b] = todo.pop()!;
      if (b - a < 2) continue;
      const { a: s, c, d, b: e } = curve(a, b), pts = sampleBezierSegment(s, c, d, e, Math.min(64, (b - a) * 2));
      let far = 0.5, at = -1;
      for (let k = a + 1; k < b; k++) {
        const x = lines.x[id(k)], y = lines.y[id(k)], f = (along[k] - along[a]) / (along[b] - along[a] || 1);
        let near = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) {
          const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y, u = Math.max(0, Math.min(1, ((x - pts[i].x) * dx + (y - pts[i].y) * dy) / (dx * dx + dy * dy || 1)));
          near = Math.min(near, Math.hypot(pts[i].x + dx * u - x, pts[i].y + dy * u - y));
        }
        const off = Math.max(near, Math.abs(lines.r[id(k)] - lines.r[id(a)] - (lines.r[id(b)] - lines.r[id(a)]) * f));
        if (off > far) { far = off; at = k; }
      }
      if (at > 0) { kept.add(at); todo.push([a, at], [at, b]); }
    }
    const order = [...kept].sort((a, b) => a - b), count = closed ? order.length - 1 : order.length;
    const width = Math.max(...order.map((k) => lines.r[id(k)] * 2), 0.8);
    const anchors = Array.from({ length: count }, (_, i): VectorAnchor => {
      const k = order[i], own = lines.r[id(k)] * 2, before = i > 0 ? curve(order[i - 1], k) : closed ? curve(order[count - 1], last) : null, after = i + 1 < order.length ? curve(k, order[i + 1]) : null;
      return {
        x: lines.x[id(k)], y: lines.y[id(k)], width: own, pressure: Math.min(1, own / width),
        ...(before ? { cp1x: before.d.x, cp1y: before.d.y } : null), ...(after ? { cp2x: after.c.x, cp2y: after.c.y } : null),
      };
    });
    const mid = from + (n >> 1);
    return {
      color: `#${lines.color[mid].toString(16).padStart(6, '0')}`, opacity: Math.round(lines.opacity[mid] * 100) / 100, baseWidth: width, anchors,
      bounds: computeStrokeBounds(anchors, width), ...(closed ? { closed } : null),
    };
  });
}

/** The two keys of one stretch of in-betweens. Lives in a worker while the window is open */
export class TweenSession {
  private a!: TracedLines;
  private b!: TracedLines;
  private areas: { a: LineAreas; b: LineAreas } | null = null;
  private match: TweenMatch | null = null;
  private k = 1;
  constructor(private readonly width: number, private readonly height: number) {}

  load(a: TweenSource, b: TweenSource, gap: number): TweenLoaded {
    const { width, height } = this;
    const k = this.k = Math.max(1, Math.ceil(Math.max(width, height) / READ_SIDE));
    const strokes = Boolean(a.strokes?.length && b.strokes?.length);
    let problem: TweenLoaded['problem'] = null;
    const read = (source: TweenSource, side: 'a' | 'b') => {
      const { px, w, h } = smaller(source.pixels, width, height, k);
      const strength = strengthOf(px, w, h), painted = !strokes && strength.painted;
      if (painted) problem ??= { side, why: 'notLines' };
      const lines = strokes ? scaleLines(strokeLines(source.strokes!), 1 / k) : traceLines(painted ? new Uint8Array(w * h * 4) : px, w, h, { threshold: strength.from });
      const wide = Float32Array.from(lines.r).sort()[lines.r.length >> 1] ?? 0;
      if (painted) { /* said already */ } else if (!lines.x.length) problem ??= { side, why: 'empty' };
      // A painted picture has no lines to follow
      else if (wide > Math.hypot(w, h) * 0.012) problem ??= { side, why: 'notLines' };
      return { lines, areas: { ...segmentLines(px, w, h, { gap: gap / k, threshold: strength.from * 0.67 }), width: w, height: h } };
    };
    const one = read(a, 'a'), two = read(b, 'b');
    this.a = one.lines; this.b = two.lines;
    this.areas = { a: one.areas, b: two.areas };
    return { problem, a: this.picture(this.a), b: this.picture(this.b) };
  }

  find(pins: readonly TweenPin[]): TweenResult {
    const { k } = this;
    this.match = matchLines(this.a, this.b, pins.map((p) => p.map((v) => v / k) as TweenPin), this.areas);
    if (!this.match) return { found: [0, 0], gaps: [] };
    return { found: this.match.found, gaps: this.match.gaps.map((g) => ({ ...g, x: g.x * k, y: g.y * k, w: g.w * k, h: g.h * k, length: g.length * k })) };
  }

  /** The lines at `t`, moved by `shift` canvas px, at canvas size */
  private at(t: number, shift: readonly [number, number], guides: readonly TweenMotionGuide[] = []): TracedLines {
    const { k, match } = this;
    if (!match) throw new Error('nothing matched yet');
    const scaled = guides.map(g => ({ ...g, startX: g.startX/k, startY: g.startY/k,
      ctrlX: g.ctrlX/k, ctrlY: g.ctrlY/k, endX: g.endX/k, endY: g.endY/k,
      radius: (g.radius ?? Math.max(24, Math.hypot(g.endX-g.startX, g.endY-g.startY)/2))/k }));
    return scaleLines(tweenLines(this.a, this.b, match, t, [shift[0] / k, shift[1] / k], scaled), k);
  }

  private picture(lines: TracedLines): TweenPicture {
    const f = Math.min(1, LOOK_SIDE / Math.max(this.width, this.height));
    const width = Math.max(1, Math.round(this.width * f)), height = Math.max(1, Math.round(this.height * f));
    // Only where the lines are matters here: thin and faint ones would hardly be seen
    const small = scaleLines(lines, this.k * f);
    return { width, height, pixels: drawLines({ ...small, r: small.r.map((v) => Math.max(0.6, v)), opacity: small.opacity.map(() => 1) }, width, height) };
  }

  look(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): TweenPicture {
    const moved = scaleLines(this.at(t, shift, guides), 1 / this.k);
    const picture = this.picture(moved);
    const { match, k } = this;
    if (match && t > 0 && t < 1) {
      const size = Math.max(this.width, this.height)/k;
      const zones = detectSelfIntersectionAndFoldZones(t <= 0.5 ? this.a : this.b, moved,
        t <= 0.5 ? match.ab : match.ba, size, undefined, t <= 0.5 ? 'a' : 'b');
      picture.gaps = mergeTweenGaps([...match.gaps, ...zones], size*0.002).map(g => ({
        ...g, x: g.x*k, y: g.y*k, w: g.w*k, h: g.h*k, length: g.length*k,
      }));
    }
    return picture;
  }
  draw(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): Uint8Array { return drawLines(this.at(t, shift, guides), this.width, this.height); }
  strokes(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): NewStroke[] { return linesToStrokes(this.at(t, shift, guides)); }
}

export type TweenAsk =
  | { do: 'load'; width: number; height: number; a: TweenSource; b: TweenSource; gap: number }
  | { do: 'find'; pins: TweenPin[] }
  | { do: 'look' | 'draw' | 'strokes'; t: number; shift: [number, number]; guides?: readonly TweenMotionGuide[] };
export type TweenAnswer<A extends TweenAsk> = A extends { do: 'load' } ? TweenLoaded : A extends { do: 'find' } ? TweenResult
  : A extends { do: 'look' } ? TweenPicture : A extends { do: 'draw' } ? Uint8Array : NewStroke[];

/** Answers in a worker, or here where there are none (tests) */
export function tweenDesk(): (ask: TweenAsk) => unknown {
  let session: TweenSession | null = null;
  return (ask) => {
    if (ask.do === 'load') { session = new TweenSession(ask.width, ask.height); return session.load(ask.a, ask.b, ask.gap); }
    if (!session) throw new Error('no keys loaded');
    if (ask.do === 'find') return session.find(ask.pins);
    return session[ask.do](ask.t, ask.shift, ask.guides);
  };
}

export class TweenWorker {
  private worker: Worker | null = null;
  private desk: ReturnType<typeof tweenDesk> | null = null;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: unknown) => void }>();
  private last = 0;

  ask<A extends TweenAsk>(ask: A): Promise<TweenAnswer<A>> {
    if (typeof Worker === 'undefined') { this.desk ??= tweenDesk(); return Promise.resolve(this.desk(ask) as TweenAnswer<A>); }
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/inbetween.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
        const one = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error) one?.reject(new Error(data.error)); else one?.resolve(data.result as never);
      };
      this.worker.onerror = (event) => this.stop(new Error(event.message || 'inbetween worker failed'));
    }
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker!.postMessage({ id, ask }, ask.do === 'load' ? [ask.a.pixels.buffer, ask.b.pixels.buffer] as Transferable[] : []);
    });
  }

  stop(why: unknown = new DOMException('stopped', 'AbortError')) {
    this.worker?.terminate();
    this.worker = null;
    for (const { reject } of this.waiting.values()) reject(why);
    this.waiting.clear();
  }
}

/** A short print of what was drawn: tells later whether somebody changed it by hand */
export function printOfPixels(px: Uint8Array): string {
  let h = 0x811c9dc5, some = false;
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    some = true;
    h = Math.imul(h ^ i, 0x01000193);
    h = Math.imul(h ^ (px[i] | (px[i + 1] << 8) | (px[i + 2] << 16) | (px[i + 3] << 24)), 0x01000193);
  }
  return some ? (h >>> 0).toString(36) : '';
}
export function printOfStrokes(strokes: ReadonlyArray<Pick<VectorStroke, 'color' | 'opacity' | 'anchors'>>): string {
  let h = 0x811c9dc5;
  const add = (v: number) => { h = Math.imul(h ^ Math.round(v * 8), 0x01000193); };
  for (const s of strokes) {
    add(rgbOf(s.color)); add(s.opacity * 100);
    for (const a of s.anchors) for (const v of [a.x, a.y, a.width, a.cp1x ?? 0, a.cp1y ?? 0, a.cp2x ?? 0, a.cp2y ?? 0]) add(v);
  }
  return strokes.length ? `v${(h >>> 0).toString(36)}` : '';
}
