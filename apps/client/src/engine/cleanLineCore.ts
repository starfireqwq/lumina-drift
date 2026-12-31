import { computeStrokeBounds, sampleBezierSegment, type VectorAnchor, type VectorStroke } from '@atelier/shared';
import { drawLines, traceLines, type TracedLines, type TraceOptions } from './lineTrace';

type CleanStroke = Omit<VectorStroke, 'id' | 'layerId' | 'createdAt'>;
export const rgbOf = (hex: string) => {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})/i.exec(hex);
  if (!m) return 0;
  return parseInt(m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1], 16);
};

/** Lines as vector strokes: as few anchors as keep the curve within half a pixel of the line */
export function fitCornerPreservingStrokes(input: TracedLines | readonly Centerline[], strength=0): CleanStroke[] {
  const lines = 'curves' in input ? input : packCenterlines(input);
  return lines.curves.map(({ from, to, closed }) => {
    const n = to - from, last = closed ? n : n - 1;
    const id = (k: number) => from + (closed ? (k + n) % n : Math.max(0, Math.min(n - 1, k)));
    const sharp = (k: number) => {
      if (!closed && (k === 0 || k === last)) return false;
      if (lines.corner) return !!lines.corner[id(k)];
      const p = id(k - 1), c = id(k), q = id(k + 1);
      const x = lines.x[c] - lines.x[p], y = lines.y[c] - lines.y[p];
      const u = lines.x[q] - lines.x[c], v = lines.y[q] - lines.y[c];
      return x * u + y * v < 0.8 * Math.hypot(x, y) * Math.hypot(u, v);
    };
    const along = [0];
    for (let k=1;k<=last;k++) along.push(along[k-1]+Math.hypot(lines.x[id(k)]-lines.x[id(k-1)],lines.y[id(k)]-lines.y[id(k-1)]));
    const tolerance = 0.5 + 3 * strength;
    // Regress the tangent on signed arc length, stopping at locked vertices.
    const way = (k:number, side:number) => {
      let x=0,y=0;
      for(const dir of [-1,1]) {
        if((sharp(k)||lines.joint[id(k)]) && side!==dir) continue;
        for(let j=1;j<=Math.min(n-1,strength?4+Math.round(6*strength):1);j++){
          const l=k+dir*j;
          if(!closed && (l<0||l>last)) break;
          const i=id(l), dx=lines.x[i]-lines.x[id(k)],dy=lines.y[i]-lines.y[id(k)];
          const d=Math.hypot(dx,dy),w=dir*d/(1+d*d/32);
          x+=dx*w;y+=dy*w;
          if(d>=4+6*strength || sharp(l)||lines.joint[i])break;
        }
      }
      const len=Math.hypot(x,y)||1;
      return [x/len,y/len];
    };
    const curve = (a:number,b:number) => {
      const p={x:lines.x[id(a)],y:lines.y[id(a)]}, q={x:lines.x[id(b)],y:lines.y[id(b)]};
      const x=q.x-p.x,y=q.y-p.y,L=Math.hypot(x,y),span=along[b]-along[a]||1;
      // A two-pixel deviation is a meaningful curve on a short eyelid.
      const flatness=Math.min(tolerance,.56+.04*span);
      let straight=L>0 && span<L*1.15;
      for(let k=a+1;straight && k<b;k++) straight=Math.abs((lines.x[id(k)]-p.x)*y-(lines.y[id(k)]-p.y)*x)<=flatness*L;
      // At a smooth subdivision both segments must share the tangent.
      // Flatten only a full contour or a span bounded by hard corners.
      if(straight && (!strength || ((a===0 && !closed || sharp(a)) && (b===last && !closed || sharp(b)))))return {a:p,b:q,c:{x:p.x+x/3,y:p.y+y/3},d:{x:q.x-x/3,y:q.y-y/3}};
      const [ux,uy]=way(a,1),[vx,vy]=way(b,-1);
      let left=span/3,right=left;
      const ts=Array.from({length:b-a+1},(_,j)=>(along[a+j]-along[a])/span);
      for(let iter=0;strength && iter<4;iter++){
        let aa=0,ab=0,bb=0,ar=0,br=0;
        for(let j=1;j<b-a;j++){
          const i=id(a+j);
          let t=ts[j],s=1-t;
          const rx=lines.x[i]-p.x,ry=lines.y[i]-p.y;
          if(iter){
            const ex=t*t*(3-2*t)*x+3*s*t*(s*left*ux-t*right*vx)-rx;
            const ey=t*t*(3-2*t)*y+3*s*t*(s*left*uy-t*right*vy)-ry;
            const dx=6*s*t*x+3*s*(1-3*t)*left*ux+3*t*(3*t-2)*right*vx;
            const dy=6*s*t*y+3*s*(1-3*t)*left*uy+3*t*(3*t-2)*right*vy;
            const ddx=6*(1-2*t)*x+6*(3*t-2)*left*ux+6*(3*t-1)*right*vx;
            const ddy=6*(1-2*t)*y+6*(3*t-2)*left*uy+6*(3*t-1)*right*vy;
            const den=dx*dx+dy*dy+ex*ddx+ey*ddy;
            if(den>1e-6)t=ts[j]=Math.max(ts[j-1],Math.min(ts[j+1],t-(ex*dx+ey*dy)/den));
            s=1-t;
          }
          const A=3*s*s*t,B=-3*s*t*t,X=rx-t*t*(3-2*t)*x,Y=ry-t*t*(3-2*t)*y;
          aa+=A*A;bb+=B*B;ab+=A*B*(ux*vx+uy*vy);ar+=A*(ux*X+uy*Y);br+=B*(vx*X+vy*Y);
        }
        const det=aa*bb-ab*ab;
        if(det<1e-8)break;
        left=Math.max(span*.04,Math.min(span*.7,(ar*bb-br*ab)/det));
        right=Math.max(span*.04,Math.min(span*.7,(br*aa-ar*ab)/det));
      }
      return {a:p,b:q,c:{x:p.x+ux*left,y:p.y+uy*left},d:{x:q.x-vx*right,y:q.y-vy*right}};
    };
    const kept = new Set([0, last]);
    const todo: Array<[number, number]> = [];
    for (let k = 1; k < last; k++) if (sharp(k)) kept.add(k);
    if (closed && kept.size < 4) { kept.add(Math.floor(n / 3)); kept.add(Math.floor(2 * n / 3)); }
    for (let k = 1; k < last; k++) if (lines.joint[id(k)]) kept.add(k);
    const cuts = [...kept].sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) todo.push([cuts[i - 1], cuts[i]]);
    while (todo.length) {
      const [a, b] = todo.pop()!;
      if (b - a < 2) continue;
      const { a: s, c, d, b: e } = curve(a, b), pts = sampleBezierSegment(s, c, d, e, Math.min(64, (b - a) * 2));
      let far = Math.min(tolerance,.82+.055*(along[b]-along[a])), at = -1;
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
    const width = order.reduce((w, k) => Math.max(w, lines.r[id(k)] * 2), 0.25);
    const anchors = Array.from({ length: count }, (_, i): VectorAnchor => {
      const k = order[i], own = lines.r[id(k)] * 2, before = i > 0 ? curve(order[i - 1], k) : closed ? curve(order[count - 1], last) : null, after = i + 1 < order.length ? curve(k, order[i + 1]) : null;
      return {
        x: lines.x[id(k)], y: lines.y[id(k)], width: own, pressure: Math.min(1, own / width),
        ...(before ? { cp1x: before.d.x, cp1y: before.d.y } : null), ...(after ? { cp2x: after.c.x, cp2y: after.c.y } : null),
      };
    });
    if (closed) anchors.push({ ...anchors[0] });
    const pointed = order.some(sharp);
    const style = { lineJoin: pointed ? 'miter' : 'round', miterLimit: 4 } as const;
    const mid = from + (n >> 1);
    return {
      ...style,
      color: `#${lines.color[mid].toString(16).padStart(6, '0')}`, opacity: Math.round(lines.opacity[mid] * 100) / 100, baseWidth: width, anchors,
      bounds: computeStrokeBounds(anchors, width, style), ...(closed ? { closed } : null),
    };
  });
}

export interface CenterPoint {
  x: number; y: number; halfWidth: number; baseRelWidth: number; corner: boolean;
  r?: number; g?: number; b?: number; a?: number; joint?: number;
}
export interface Centerline { points: CenterPoint[]; closed: boolean }
export interface CleanOptions extends TraceOptions {
  cornerSensitivity?: number;
  minTurnDegrees?: number;
  smoothStrength?: number;
  minStep?: number;
  chordError?: number;
}
type XY = { x: number; y: number };
const distance = (p: XY, q: XY) => Math.hypot(p.x - q.x, p.y - q.y);
const unit = (p: XY, q: XY) => {
  const d = distance(p, q) || 1;
  return { x: (q.x - p.x) / d, y: (q.y - p.y) / d };
};
const dot = (p: XY, q: XY) => p.x * q.x + p.y * q.y;
const cross = (p: XY, q: XY) => p.x * q.y - p.y * q.x;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mixPoint = (p: CenterPoint, q: CenterPoint, t: number): CenterPoint => ({
  x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), halfWidth: lerp(p.halfWidth, q.halfWidth, t),
  baseRelWidth: lerp(p.baseRelWidth, q.baseRelWidth, t), corner: false,
  r: lerp(p.r ?? 0, q.r ?? 0, t), g: lerp(p.g ?? 0, q.g ?? 0, t),
  b: lerp(p.b ?? 0, q.b ?? 0, t), a: lerp(p.a ?? 1, q.a ?? 1, t),
});

function along(line: Centerline, i: number, delta: number, stopAtCorners = false): CenterPoint {
  const { points: p, closed } = line, n = p.length, sign = Math.sign(delta);
  let left = Math.abs(delta);
  for (let k = 1; k < n; k++) {
    if (!closed && (i + sign < 0 || i + sign >= n)) break;
    const j = (i + sign + n) % n, d = distance(p[i], p[j]);
    if (d >= left && d) return mixPoint(p[i], p[j], left / d);
    left -= d;
    i = j;
    if (stopAtCorners && p[i].corner) break;
  }
  return p[i];
}

/** Estimate a corner hidden by thinning from the two undisturbed shoulders. */
function refineTip(line: Centerline, i: number) {
  const p = line.points[i];
  const ray = (sign: number) => {
    const samples = Array.from({ length: 21 }, (_, k) => along(line, i, sign * (k + 4)));
    const mean = samples.reduce((s, a) => ({ x: s.x + a.x / samples.length, y: s.y + a.y / samples.length }), { x: 0, y: 0 });
    const d = samples.reduce((s, a, k) => ({ x: s.x + a.x * (k - 10), y: s.y + a.y * (k - 10) }), { x: 0, y: 0 });
    const u = unit({ x: 0, y: 0 }, d);
    return { mean, u, straight: samples.every(a => Math.abs(cross(u, { x: a.x - mean.x, y: a.y - mean.y })) < 0.85) };
  };
  const a = ray(-1), b = ray(1), den = cross(a.u, b.u);
  if (!a.straight || !b.straight || Math.abs(den) < 0.2) return p;
  const t = cross({ x: b.mean.x - a.mean.x, y: b.mean.y - a.mean.y }, b.u) / den;
  const hit = { x: a.mean.x + t * a.u.x, y: a.mean.y + t * a.u.y };
  return distance(hit, p) <= Math.min(12, 2 + p.halfWidth * 4) ? { ...p, ...hit } : p;
}

export function detectCornersMultiScale(line: Centerline, options: CleanOptions = {}): Centerline {
  const { points: p, closed } = line, n = p.length;
  const threshold = options.minTurnDegrees ?? 72 - 38 * Math.min(1, Math.max(0, options.cornerSensitivity ?? 0.5));
  const scores = p.map((v, i) => {
    if (v.corner || (!closed && (!i || i === n - 1))) return Infinity;
    const [short, mid, long] = [2, 4, 8].map(s => {
      const u = unit(along(line, i, -s), v), w = unit(v, along(line, i, s));
      return Math.acos(Math.max(-1, Math.min(1, dot(u, w)))) * 180 / Math.PI;
    });
    return mid >= threshold && long >= threshold && (short >= threshold * 0.6 || mid > 95)
      ? short * 0.25 + mid * 0.45 + long * 0.3 : 0;
  });
  return { closed, points: p.map((v, i) => {
    let corner = scores[i] > 0;
    if (corner && Number.isFinite(scores[i])) {
      for (const sign of [-1, 1]) for (let k = 1; k < n; k++) {
        const j = (i + sign * k + n) % n;
        if ((!closed && j !== i + sign * k) || distance(p[j], v) > 4) break;
        if (scores[j] > scores[i] || (scores[j] === scores[i] && j < i)) { corner = false; break; }
      }
    }
    return { ...(corner && Number.isFinite(scores[i]) ? refineTip(line, i) : v), corner };
  }) };
}

export function smoothPreservingCorners(line: Centerline, smoothStrength = 0.7, multiScale=false): Centerline {
  const amount = Math.min(1, Math.max(0, smoothStrength));
  let result = line;
  for (let pass = 0; pass < 3 && amount; pass++) {
    const points = result.points.map((v, i) => {
      if (v.corner || v.joint || (!line.closed && (!i || i === line.points.length - 1))) return v;
      const window = !multiScale || line.closed ? 2 : 2 + amount * (pass === 0 ? 4 : 12);
      const a = along(result, i, -window, true), b = along(result, i, window, true);
      const t = distance(a, v) / (distance(a, v) + distance(b, v) || 1);
      return { ...v, x: lerp(v.x, lerp(a.x, b.x, t), amount / 2), y: lerp(v.y, lerp(a.y, b.y, t), amount / 2) };
    });
    result = { ...line, points };
  }
  return result;
}

/** Split only the current arc, first at locks, then by local chord and width error. */
export function resampleByCurvature(line: Centerline, options: CleanOptions = {}): Centerline {
  if (line.points.length < 2) return line;
  const p = line.closed ? [...line.points, line.points[0]] : line.points;
  const arc = [0], last = p.length - 1;
  for (let i = 1; i <= last; i++) arc.push(arc[i - 1] + distance(p[i - 1], p[i]));
  const min = Math.max(0.1, options.minStep ?? 1), max = Math.max(min, options.step ?? 5, arc[last] / 65536);
  const error = Math.max(0.01, options.chordError ?? 0.32);
  const points = [p[0]];
  let start = 0;
  for (let end = 1; end <= last; end++) {
    if (end !== last && !p[end].corner && !p[end].joint) {
      // A pressure peak can be narrower than one sample interval.
      const w = p[end].halfWidth;
      if ((w - p[end - 1].halfWidth) * (w - p[end + 1].halfWidth) <= 0 ||
          Math.max(Math.abs(w - p[end - 1].halfWidth), Math.abs(w - p[end + 1].halfWidth)) < error) continue;
    }
    const length = arc[end] - arc[start];
    const parts = Math.max(line.closed && start === 0 && end === last ? 3 : 1, Math.ceil(length / max));
    let i = start + 1;
    for (let k = 1; k <= parts; k++) {
      const stop = arc[start] + k * length / parts;
      const first = i;
      while (i < end && arc[i] < stop) i++;
      const b = k === parts ? p[end] : mixPoint(p[i - 1], p[i], (stop - arc[i - 1]) / (arc[i] - arc[i - 1] || 1));
      const split = (a: CenterPoint, lo: number, u: number, b: CenterPoint, hi: number, v: number, depth: number) => {
        let far = error, cut = -1;
        if (depth < 16) for (let j = lo; j < hi; j++) {
          if (arc[j] - u < min || v - arc[j] < min) continue;
          const t = (arc[j] - u) / (v - u);
          const off = Math.max(Math.hypot(p[j].x - lerp(a.x, b.x, t), p[j].y - lerp(a.y, b.y, t)),
            Math.abs(p[j].halfWidth - lerp(a.halfWidth, b.halfWidth, t)));
          if (off > far) { far = off; cut = j; }
        }
        if (cut >= 0) {
          split(a, lo, u, p[cut], cut, arc[cut], depth + 1);
          split(p[cut], cut + 1, arc[cut], b, hi, v, depth + 1);
        } else points.push(b);
      };
      split(points[points.length - 1], first, stop - length / parts, b, i, stop, 0);
    }
    start = end;
  }
  if (line.closed) points.pop();
  return { ...line, points };
}


function vectorPath(stroke: CleanStroke, options: CleanOptions, flattenOnly = false): Centerline {
  const a = stroke.anchors, color = rgbOf(stroke.color);
  const repeated = a.length > 2 && !distance(a[0], a[a.length - 1]);
  const closed = repeated || (!!stroke.closed && a.length > 1);
  const points: CenterPoint[] = [];
  const add = (p: XY, width: number, corner: boolean) => points.push({
    x: p.x, y: p.y, halfWidth: width / 2, baseRelWidth: width / Math.max(0.25, stroke.baseWidth), corner,
    r: color >> 16, g: color >> 8 & 255, b: color & 255, a: stroke.opacity,
  });
  const count = a.length - Number(repeated);
  for (let i = 0; i < count; i++) {
    const p = a[i], q = a[(i + 1) % count], prev = a[(i + count - 1) % count];
    const incoming = i || !repeated ? p : a[count];
    const left = { x: incoming.cp1x ?? p.x, y: incoming.cp1y ?? p.y };
    const right = { x: p.cp2x ?? p.x, y: p.cp2y ?? p.y };
    const end = !closed && (!i || i === count - 1);
    const u = unit(distance(left, p) ? left : prev, p), v = unit(p, distance(right, p) ? right : q);
    add(p, p.width, end || dot(u, v) < Math.cos((options.minTurnDegrees ?? 37) * Math.PI / 180));
    if (!closed && i === count - 1) break;
    const dest = a[i + 1] ?? q;
    const c = { x: dest.cp1x ?? q.x, y: dest.cp1y ?? q.y };
    if (!distance(p, right) && !distance(c, q)) continue;
    if (flattenOnly && Math.abs(distance(p, right) + distance(right, c) + distance(c, q) - distance(p, q)) < 1e-5) continue;
    const steps = Math.min(4096, Math.max(8, Math.ceil((distance(p, right) + distance(right, c) + distance(c, q)) / 1.5)));
    const path = sampleBezierSegment(p, right, c, q, steps);
    for (let k = 1; k < steps; k++) add(path[k], lerp(p.width, q.width, k / steps), false);
  }
  return { closed, points };
}

export function extractPreservedCenterlines(strokes: readonly VectorStroke[], options?: CleanOptions): Centerline[];
export function extractPreservedCenterlines(px: Uint8Array | Uint8ClampedArray, w: number, h: number, options?: CleanOptions): Centerline[];
export function extractPreservedCenterlines(source: readonly VectorStroke[] | Uint8Array | Uint8ClampedArray,
  width: number | CleanOptions = {}, height = 0, settings: CleanOptions = {}): Centerline[] {
  const options = typeof width === 'number' ? settings : width;
  let curves: Centerline[];
  if (ArrayBuffer.isView(source)) {
    const raw = traceLines(source, Number(width), height, { ...options, extractRaw: true });
    curves = rebuildJunctions(raw.curves.map(({ from, to, closed }) => {
      const points = Array.from({ length: to - from }, (_, k) => {
        const i = from + k, color = raw.color[i];
        return { x: raw.x[i], y: raw.y[i], halfWidth: raw.r[i], baseRelWidth: 1, corner: false,
          r: color >> 16, g: color >> 8 & 255, b: color & 255, a: raw.opacity[i], joint: raw.joint[i] };
      });
      return { points, closed };
    })).map(line => {
      const base = line.points.reduce((r, p) => Math.max(r, p.halfWidth), 0.125);
      for (const p of line.points) p.baseRelWidth = p.halfWidth / base;
      return smoothPreservingCorners(detectCornersMultiScale(line, options), options.smoothStrength);
    });
  } else {
    curves = source.filter(s => s.anchors.length).map(s => vectorPath(s, options));
  }
  let step = options.step ?? 5;
  if (options.maxPoints && options.maxPoints > 0) {
    const length = curves.reduce((s, c) => s + c.points.reduce((d, p, i, a) =>
      d + (i || c.closed ? distance(p, a[i ? i - 1 : a.length - 1]) : 0), 0), 0);
    step = Math.max(step, length / options.maxPoints);
  }
  return curves.map(c => resampleByCurvature(c, { ...options, step }));
}

export function packCenterlines(lines: readonly Centerline[], step = 5, linkEnds = false): TracedLines {
  const n = lines.reduce((m, line) => m + line.points.length, 0);
  const x = new Float32Array(n), y = new Float32Array(n), r = new Float32Array(n), opacity = new Float32Array(n);
  const joint = new Int32Array(n), corner = new Uint8Array(n), color = new Uint32Array(n);
  const curves: TracedLines['curves'] = [], ends: number[] = [];
  let i = 0, count = 0;
  for (const line of lines) {
    const from = i;
    for (const p of line.points) {
      x[i] = p.x; y[i] = p.y; r[i] = p.halfWidth; opacity[i] = p.a ?? 1;
      color[i] = Math.round(p.r ?? 0) << 16 | Math.round(p.g ?? 0) << 8 | Math.round(p.b ?? 0);
      corner[i] = Number(p.corner); joint[i] = p.joint ?? 0;
      count = Math.max(count, joint[i++]);
    }
    if (from === i) continue;
    curves.push({ from, to: i, closed: line.closed });
    if (!line.closed && linkEnds) ends.push(from, i - 1);
  }
  if (ends.length) {
    const cell = ends.reduce((s, k) => Math.max(s, r[k] * 2), 2);
    const grid = new Map<string, number[]>();
    for (const k of ends) {
      const a = Math.floor(x[k] / cell), b = Math.floor(y[k] / cell);
      outer: for (let u = a - 1; u <= a + 1; u++) for (let v = b - 1; v <= b + 1; v++) {
        for (const j of grid.get(u + ',' + v) ?? []) {
          if (Math.hypot(x[k] - x[j], y[k] - y[j]) > Math.max(2, r[k] + r[j])) continue;
          joint[k] = joint[j] ||= ++count;
          break outer;
        }
      }
      const key = a + ',' + b;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(k);
    }
  }
  return { x, y, r, opacity, color, corner, joint, curves, step };
}

/** Reapply the source profile without deriving it from the last display width. */
export function withLineWidth(lines: readonly Centerline[], width: number, followOriginal: boolean): Centerline[] {
  return lines.map(line => ({ ...line, points: line.points.map(p => ({
    ...p, halfWidth: Math.max(0.25, width * (followOriginal ? p.baseRelWidth : 1)) / 2,
  })) }));
}


/** Collapse a short bridge only if both pairs of outer arms continue through it. */
export function rebuildJunctions(lines: Centerline[]): Centerline[] {
  type Arm = { line: Centerline; reverse: boolean };
  const nodes = new Map<number, Arm[]>(), used = new Set<Centerline>(), result: Centerline[] = [];
  const orient = ({ line, reverse }: Arm) => reverse ? [...line.points].reverse() : line.points;
  for (const line of lines) if (!line.closed) for (const reverse of [false, true]) {
    const id = line.points[reverse ? line.points.length - 1 : 0]?.joint;
    if (!id) continue;
    if (!nodes.has(id)) nodes.set(id, []);
    nodes.get(id)!.push({ line, reverse });
  }
  const rebuild = (arms: Arm[], bridge?: Centerline) => {
    if (arms.some(a => used.has(a.line)) || new Set(arms.map(a => a.line)).size !== arms.length) return;
    const paths = arms.map(orient);
    const roots = paths.map(p => p[0]);
    const samples = paths.map(points => along({ points, closed: false }, 0, 10));
    const dirs = samples.map((s, i) => unit(roots[i], s));
    if (samples.some((s, i) => distance(s, roots[i]) < 3)) return;
    const pairs = bridge ? [[2, 3], [3, 2]] : [[1, 3], [2, 3], [3, 2]];
    const orders = pairs.map(([j, k]) => [0, j, 6 - j - k, k]);
    const score = ([a,b,c,d]: number[]) => Math.max(dot(dirs[a], dirs[b]), dot(dirs[c], dirs[d]));
    const order = orders.sort((a, b) => score(a) - score(b))[0];
    if (score(order) > -0.89) return;
    const [a,b,c,d] = order.map(i => samples[i]);
    const u = unit(a,b), v = unit(c,d), den = cross(u,v);
    if (Math.abs(den) < 0.28) return;
    const t = cross({ x: c.x - a.x, y: c.y - a.y }, v) / den;
    const hit = { x: a.x + t * u.x, y: a.y + t * u.y };
    const center = { x: (roots[0].x + roots[3].x) / 2, y: (roots[0].y + roots[3].y) / 2 };
    if (distance(hit, center) > 2.5 || dirs.some((dir, i) => dot(dir, unit(hit, samples[i])) < 0.95)) return;
    if (bridge) used.add(bridge);
    for (const arm of arms) used.add(arm.line);
    for (const [i,j] of [[order[0],order[1]], [order[2],order[3]]]) {
      const trim = (k: number) => paths[k].slice(Math.max(1, paths[k].findIndex(p => distance(p, roots[k]) >= 3)));
      const mid = { ...roots[i], ...hit, joint: roots[0].joint, halfWidth: (samples[i].halfWidth + samples[j].halfWidth) / 2 };
      result.push({ closed: false, points: [...trim(i).reverse(), mid, ...trim(j)] });
    }
  };
  for (const line of lines) {
    if (line.closed || used.has(line)) continue;
    const a = line.points[0], b = line.points[line.points.length - 1];
    const left = nodes.get(a.joint ?? 0), right = nodes.get(b.joint ?? 0);
    if (left?.length !== 3 || right?.length !== 3 || left === right || distance(a,b) > Math.min(30, 12 + 3 * Math.max(a.halfWidth, b.halfWidth))) continue;
    rebuild([...left, ...right].filter(arm => arm.line !== line), line);
  }
  for (const arms of nodes.values()) {
    if (arms.length === 4) rebuild(arms);
    // A genuine T or Y already has a shared, locked endpoint on each arm.
  }
  return [...lines.filter(l => !used.has(l)), ...result];
}

export interface GapOptions { gapCloseRadius: number; directionTolerance?: number; limitAt?:(p:CenterPoint)=>number }
export interface GapMarker extends XY { candidate?: XY }

export function closeDirectionalGaps(input: readonly Centerline[], options: GapOptions) {
  const radius = Math.min(16, Math.max(0, options.gapCloseRadius));
  const cosine = Math.cos(Math.min(80, Math.max(0, options.directionTolerance ?? 35)) * Math.PI / 180);
  const lines = input.map(line => ({ ...line, points: line.points.slice() }));
  const openGapMarkers: GapMarker[] = [];
  const endpoints = () => lines.flatMap(line => line.closed || line.points.length < 2 ? [] : [false, true].map(last => {
    const index = last ? line.points.length - 1 : 0, p = line.points[index];
    return { line, last, p, dir: unit(along(line, index, last ? -4 : 4, true), p) };
  }));
  if (!radius) {
    for (const { p } of endpoints()) openGapMarkers.push({ x: p.x, y: p.y });
    return { lines, openGapMarkers };
  }
  // Sort the candidate pairs once. Splicing does not change the other tips.
  const ends = endpoints().sort((a,b) => a.p.x - b.p.x);
  const pairs: { a: CenterPoint; b: CenterPoint; d: number }[] = [];
  const occupied = new Set<CenterPoint>();
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    const a = ends[i], b = ends[j];
    if (b.p.x - a.p.x > radius) break;
    const d = distance(a.p, b.p);
    if (!d) { occupied.add(a.p); occupied.add(b.p); continue; }
    if (d > radius || dot(a.dir, b.dir) > -cosine) continue;
    if(options.limitAt && d>Math.min(options.limitAt(a.p),options.limitAt(b.p)))continue;
    const u = unit(a.p, b.p);
    if (dot(u, a.dir) < cosine || dot(u, b.dir) > -cosine) continue;
    // Opposing parallel rays must actually be collinear, even for staggered ends.
    if (Math.abs(cross(a.dir, b.dir)) < 0.15 && d * Math.abs(cross(u, a.dir)) > 1) continue;
    pairs.push({ a: a.p, b: b.p, d });
  }
  const owner = new Map(ends.map(e => [e.p, e.line]));
  for (const { a, b } of pairs.sort((p,q) => p.d - q.d)) {
    if (occupied.has(a) || occupied.has(b)) continue;
    const left = owner.get(a)!, right = owner.get(b)!;
    if (left === right && left.points.length < 3) continue;
    occupied.add(a); occupied.add(b);
    if (left.points[0] === a) left.points.reverse();
    if (right.points[0] !== b) right.points.reverse();
    left.points[left.points.length - 1] = { ...a, corner: false, joint: 0 };
    right.points[0] = { ...b, corner: false, joint: 0 };
    if (left === right) left.closed = true;
    else {
      left.points = left.points.concat(right.points);
      owner.set(left.points[left.points.length - 1], left);
      lines.splice(lines.indexOf(right), 1);
    }
  }
  for (const { line, last, p, dir } of endpoints()) {
    let best = Math.min(radius,options.limitAt?.(p)??radius), hit: XY | undefined, target: { line: Centerline; i: number; t: number } | undefined, candidate: XY | undefined, near = radius;
    for (const other of lines) {
      const q = other.points;
      for (let i = 0; i < q.length - Number(!other.closed); i++) {
        if (line === other && i === (last ? q.length - 2 : 0)) continue;
        const a = q[i], b = q[(i + 1) % q.length], v = { x: b.x - a.x, y: b.y - a.y };
        const w = { x: a.x - p.x, y: a.y - p.y }, den = cross(dir, v);
        const f = Math.max(0, Math.min(1, -dot(w, v) / (dot(v, v) || 1)));
        const foot = { x: a.x + f * v.x, y: a.y + f * v.y }, d = distance(p, foot);
        if (d < 1e-6) { best = 0; hit = p; continue; }
        if (d <= near && dot(unit(p, foot), dir) > 0) { near = d; candidate = foot; }
        if (!den || Math.abs(den) < 0.5 * distance(a,b)) continue;
        const t = cross(w,v) / den, u = cross(w,dir) / den;
        if (t > 0 && t <= best && u >= 0 && u <= 1) {
          target = { line: other, i, t: u };
          best = t; hit = { x: a.x + u * v.x, y: a.y + u * v.y };
        }
      }
    }
    if (!hit) openGapMarkers.push({ x: p.x, y: p.y, ...(candidate ? { candidate } : {}) });
    else if (best && target) {
      const q = target.line.points, i = target.i, j = (i + 1) % q.length;
      // Lock the landing point as well so a later fit cannot reopen the T.
      if (target.t > 1e-6 && target.t < 1 - 1e-6) {
        q.splice(i + 1, 0, { ...mixPoint(q[i], q[j], target.t), ...hit, corner: true });
      } else {
        const k = target.t < 0.5 ? i : j;
        q[k] = { ...q[k], corner: true };
      }
      const end = { ...p, ...hit, corner: true };
      if (last) line.points.push(end); else line.points.unshift(end);
    }
  }
  return { lines, openGapMarkers };
}


/** Premultiplied RGBA. Cubics are flattened before coverage is evaluated. */
export function rasterizeCleanStrokes(strokes: readonly CleanStroke[], width: number, height: number,
  mode: 'smooth' | 'crisp' | 'hard' = 'smooth'): Uint8Array {
  const paths = strokes.filter(s => s.anchors.length).map(s => vectorPath(s, {}, true));
  return drawLines(packCenterlines(paths, 1), width, height, mode);
}
