import type { Centerline, CenterPoint } from './cleanLineCore';

const dist = (a: CenterPoint, b: CenterPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const key = (p: CenterPoint) => Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);
const sameInk = (a: CenterPoint, b: CenterPoint) =>
  Math.abs((a.r ?? 0) - (b.r ?? 0)) + Math.abs((a.g ?? 0) - (b.g ?? 0)) + Math.abs((a.b ?? 0) - (b.b ?? 0)) <= 45;
type Tip = { line: Centerline; p: CenterPoint; x: number; y: number; span: number };

// Use a shoulder several samples back. The last pixel on a skeleton often turns sideways.
function tip(line: Centerline, end: boolean): Tip {
  const points = line.points,
    n = points.length;
  const p = points[end ? n - 1 : 0];
  let x = 0,
    y = 0,
    span = 0;
  for (let i = 1; i < n; i++) {
    const q = points[end ? n - 1 - i : i];
    span = dist(q, p);
    x += p.x - q.x;
    y += p.y - q.y;
    if (span >= 12 || q.corner || q.joint) break;
  }
  const d = Math.hypot(x, y) || 1;
  return { line, p, x: x / d, y: y / d, span };
}

export function continueSketch(
  lines: Centerline[],
  ink: Uint8Array,
  width: number,
  gap: number,
  threshold: number,
  noise: number,
  scale: number,
) {
  const tips: Tip[] = [],
    count = new Map<string, number>();
  const alpha = (x: number, y: number) => (x < 0 || x >= width || y < 0 ? 0 : (ink[(y * width + x) * 4 + 3] ?? 0));
  for (const line of lines) {
    for (const p of line.points) count.set(key(p), (count.get(key(p)) ?? 0) + 1);
    if (!line.closed && line.points.length > 1) tips.push(tip(line, false), tip(line, true));
  }
  // Trace IDs also exist at dead ends. Only shared coordinates are real junctions.
  const reach = Math.min(40 * scale, gap * 3);
  const candidates: { a: Tip; b: Tip; cost: number; corner?: CenterPoint }[] = [];
  // Require a continuous trace of pigment when recovering a span beyond the empty gap limit.
  function supported(p: CenterPoint, q: CenterPoint) {
    const d = dist(p, q),
      steps = Math.ceil(d);
    if (d <= gap) return true;
    let weak = 0,
      blank = 0;
    for (let k = 1; k < steps; k++) {
      const x = Math.round(p.x + ((q.x - p.x) * k) / steps),
        y = Math.round(p.y + ((q.y - p.y) * k) / steps);
      const peak = Math.max(alpha(x, y), alpha(x - 1, y), alpha(x + 1, y), alpha(x, y + 1), alpha(x, y - 1));
      if (peak >= threshold * 0.18) {
        weak++;
        blank = 0;
      } else if (++blank > gap) return false;
    }
    return weak >= (steps - 1) * 0.45;
  }
  tips.sort((a, b) => a.p.x - b.p.x);
  for (let i = 0; i < tips.length; i++) {
    const a = tips[i];
    if (a.span < 3 || count.get(key(a.p)) !== 1) continue;
    for (let j = i + 1; j < tips.length; j++) {
      const b = tips[j];
      if (b.p.x - a.p.x > reach) break;
      if (b.span < 3 || a.line === b.line || count.get(key(b.p)) !== 1) continue;
      const d = dist(a.p, b.p);
      if (!d || d > reach || Math.min(a.span, b.span) < Math.min(d * 0.5, 7)) continue;
      if (!sameInk(a.p, b.p)) continue;
      const x = (b.p.x - a.p.x) / d,
        y = (b.p.y - a.p.y) / d;
      const fit = Math.min(a.x * x + a.y * y, -b.x * x - b.y * y);
      const dot = a.x * b.x + a.y * b.y,
        den = a.x * b.y - a.y * b.x;
      if (dot < -0.82 && fit > 0.85) {
        if (Math.abs(den) < 0.16 && Math.abs(a.x * y - a.y * x) * d > 1.25) continue;

        const longRun =
          fit > 0.94 &&
          dot < -0.93 &&
          d <= gap * 1.6 &&
          Math.min(a.span, b.span) >= 10 &&
          Math.min(a.line.points.length, b.line.points.length) > 8;
        if (longRun || supported(a.p, b.p)) candidates.push({ a, b, cost: d * (2 - fit) });
      } else if (Math.abs(den) > 0.45 && dot > -0.77 && dot < 0.86) {
        // Intersect forward rays. Neither side may be extended backwards through a crossing.
        const s = (d * (x * b.y - y * b.x)) / den,
          t = (d * (x * a.y - y * a.x)) / den;
        if (s <= 0 || t <= 0 || s + t > reach || s + t > 2 * d) continue;
        const corner = { ...a.p, x: a.p.x + s * a.x, y: a.p.y + s * a.y, joint: 0, corner: true };
        if (corner.x < 0 || corner.y < 0 || corner.x >= width || corner.y >= ink.length / 4 / width) continue;
        if (Math.max(s, t) <= 1.5 * gap || (supported(a.p, corner) && supported(b.p, corner)))
          candidates.push({ a, b, corner, cost: s + t });
      }
    }
  }
  // If a third arm converges on a proposed corner, lock all three to the same point.
  // This prevents a shallow bend through a T from leaving the stem dangling.
  const junctions = new Map<CenterPoint, CenterPoint>();
  for (const c of candidates.sort((l, r) => l.cost - r.cost)) {
    const { a, b, corner } = c;
    if (!corner || junctions.has(a.p) || junctions.has(b.p)) continue;
    let lo = 0,
      hi = tips.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (tips[m].p.x < corner.x - gap * 1.5) lo = m + 1;
      else hi = m;
    }
    let end = lo;
    while (end < tips.length && tips[end].p.x <= corner.x + gap * 1.5) end++;
    const others = tips.slice(lo, end).filter((t) => {
      if (t.line === a.line || t.line === b.line || t.span < 7 || junctions.has(t.p) || count.get(key(t.p)) !== 1)
        return false;
      const d = dist(t.p, corner);
      if (!d || d > 1.5 * gap || Math.max(a.x * t.x + a.y * t.y, b.x * t.x + b.y * t.y) > 0.5) return false;
      return (corner.x - t.p.x) * t.x + (corner.y - t.p.y) * t.y > 0.86 * d;
    });
    if (others.length !== 1) continue;
    if (!sameInk(a.p, others[0].p)) continue;
    count.set(key(corner), 3);
    for (const t of [a, b, others[0]]) junctions.set(t.p, { ...t.p, x: corner.x, y: corner.y, corner: true });
  }
  // Pair each tip once. Reversals happen on new arrays, never on cached trace data.
  const owners = new Map(tips.map((t) => [t.p, t.line])),
    used = new Set<CenterPoint>();
  const live = new Set(lines);
  for (const { a, b, corner } of candidates) {
    if (used.has(a.p) || used.has(b.p) || junctions.has(a.p) || junctions.has(b.p)) continue;
    const left = owners.get(a.p)!,
      right = owners.get(b.p)!;
    if (left === right) continue;
    const l = left.points[0] === a.p ? [...left.points].reverse() : left.points;
    const r = right.points[0] !== b.p ? [...right.points].reverse() : right.points;
    const mid = [{ ...a.p, corner: false, joint: 0 }, ...(corner ? [corner] : []), { ...b.p, corner: false, joint: 0 }];
    const points = [...l.slice(0, -1), ...mid, ...r.slice(1)];
    const joined = { points, closed: false };
    live.delete(left);
    live.delete(right);
    live.add(joined);
    owners.set(points[0], joined);
    owners.set(points[points.length - 1], joined);
    used.add(a.p);
    used.add(b.p);
  }

  const result = [...live]
    .map((line) => {
      if (line.closed) return line;
      const ps = line.points,
        left = junctions.get(ps[0]),
        right = junctions.get(ps[ps.length - 1]);
      if (!left && !right) return line;
      const points = ps.slice();
      if (left) {
        points[0] = { ...points[0], corner: false, joint: 0 };
        points.unshift(left);
      }
      if (right) {
        points[points.length - 1] = { ...points[points.length - 1], corner: false, joint: 0 };
        points.push(right);
      }
      return { points, closed: false };
    })
    .filter(({ points, closed }) => {
      if (!noise || closed) return true;
      const attached =
        Number((count.get(key(points[0])) ?? 0) > 1) + Number((count.get(key(points[points.length - 1])) ?? 0) > 1);
      if (attached === 2 || points.slice(1, -1).some((p) => p.corner || (count.get(key(p)) ?? 0) > 1)) return true;
      let length = 0,
        peak = 0;
      for (let i = 0; i < points.length; i++) {
        if (i) length += dist(points[i - 1], points[i]);
        peak = Math.max(peak, points[i].a ?? 1);
      }
      return length >= Math.min(16, noise * (attached ? 0.5 : 0.42)) * scale || peak > 0.65;
    });
  // A lone endpoint must not disable the downstream overlapping-stroke pass.
  return result.map((line) =>
    line.closed
      ? line
      : {
          ...line,
          points: line.points.map((p) => (p.joint && count.get(key(p)) === 1 ? { ...p, joint: 0 } : p)),
        },
  );
}
