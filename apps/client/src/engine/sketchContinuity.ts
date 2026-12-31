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
  crowded?: (p: CenterPoint) => boolean,
  fragments?: Centerline[],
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
  const candidates: { a: Tip; b: Tip; cost: number; corner?: CenterPoint; fragment?: Centerline; overlap?: boolean }[] =
    [];
  // Require a continuous trace of pigment when recovering a span beyond the empty gap limit.
  function supported(p: CenterPoint, q: CenterPoint, strict = false, faint = false, minCoverage = strict ? 0.9 : 0.45) {
    const d = dist(p, q),
      steps = Math.ceil(d);
    if (!strict && d <= gap) return true;
    let weak = 0,
      blank = 0;
    for (let k = 1; k < steps; k++) {
      const x = Math.round(p.x + ((q.x - p.x) * k) / steps),
        y = Math.round(p.y + ((q.y - p.y) * k) / steps);
      const peak = Math.max(alpha(x, y), alpha(x - 1, y), alpha(x + 1, y), alpha(x, y + 1), alpha(x, y - 1));
      if (peak >= threshold * (faint ? 0.1 : 0.18)) {
        weak++;
        blank = 0;
      } else if (++blank > gap) return false;
    }
    return weak >= (steps - 1) * minCoverage;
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
      const dense = d > 3 * scale && (crowded?.(a.p) || crowded?.(b.p));
      const x = (b.p.x - a.p.x) / d,
        y = (b.p.y - a.p.y) / d;
      const fit = Math.min(a.x * x + a.y * y, -b.x * x - b.y * y);
      const dot = a.x * b.x + a.y * b.y,
        den = a.x * b.y - a.y * b.x;
      if (fragments) {
        // After pruning, a formerly shared endpoint can be free. Only restore
        // an aligned continuation with actual intervening pigment.
        if (
          (!dense || Math.min(a.p.a ?? 1, b.p.a ?? 1) > 0.4) &&
          d <= gap * 0.75 &&
          dot < -0.94 &&
          fit < -0.25 &&
          fit > -0.9 &&
          Math.min(a.span, b.span) >= 10 * scale
        ) {
          // Short overlapping tails of successive passes. The shoulders must
          // point along a single arc, never two extended parallel contours.
          const ta = a.line.points,
            tb = b.line.points;
          const endA = ta[0] === a.p ? ta[ta.length - 1] : ta[0],
            endB = tb[0] === b.p ? tb[tb.length - 1] : tb[0];
          const short = Math.min(dist(a.p, endA), dist(b.p, endB));
          if (
            short >= 3.5 * d &&
            short <= 6 * d &&
            Math.max(dist(a.p, endA), dist(b.p, endB)) > 12 * d &&
            Math.abs(den) > 0.12 &&
            den * (a.x * y - a.y * x) > 0
          ) {
            candidates.push({ a, b, overlap: true, cost: d * 2 });
            continue;
          }
        }
        // A broken stepped outline has opposing tangents but its short join
        // can be oblique. Require pigment across the displacement.
        const longSides = Math.min(a.line.points.length, b.line.points.length) >= 32;
        if (
          d <= gap &&
          dot < (longSides ? -0.75 : -0.88) &&
          fit > (longSides ? 0.4 : 0.48) &&
          Math.min(a.span, b.span) >= 10 * scale &&
          Math.min(a.line.points.length, b.line.points.length) >= 12 &&
          supported(a.p, b.p, true, true, 0.67)
        ) {
          candidates.push({ a, b, cost: d * (2 - fit) });
          continue;
        }
        // Pressure can fade before an ear or a fold. Follow a supported
        // continuation onto a short stub, or span a light break on two long arcs.
        const longer = Math.max(a.line.points.length, b.line.points.length);
        const shorter = Math.min(a.line.points.length, b.line.points.length);

        if (
          dot < -0.96 &&
          longer >= 22 &&
          d <= 1.45 * gap &&
          fit > 0.8 &&
          Math.min(a.span, b.span) >= 7 * scale &&
          supported(a.p, b.p, true)
        ) {
          candidates.push({ a, b, cost: d * (2 - fit) });
          continue;
        }
        if (
          dot < -0.98 &&
          fit > 0.96 &&
          d < gap * 2.3 &&
          shorter >= 25 &&
          Math.min(a.span, b.span) >= 10 * scale &&
          Math.abs(den) > 0.08 &&
          supported(a.p, b.p, false, true)
        ) {
          candidates.push({ a, b, cost: d * (2 - fit) });
          continue;
        }
        if (dot > -0.88 || fit < 0.92 || Math.min(a.span, b.span) < 8 * scale) continue;
        if (supported(a.p, b.p, true) || (d > gap && supported(a.p, b.p))) {
          candidates.push({ a, b, cost: d * (2 - fit) });
          continue;
        }
        if (d < gap || Math.max(a.line.points.length, b.line.points.length) < 18) continue;
        const fragment = fragments.find((l) => {
          const [u, v] = l.points;
          if (!v || !sameInk(a.p, u) || dist(u, v) < 4 * scale) return false;
          const along = (u.x - a.p.x) * x + (u.y - a.p.y) * y;
          if (
            along < d * 0.2 ||
            along > d * 0.8 ||
            Math.abs((u.x - a.p.x) * y - (u.y - a.p.y) * x) > Math.min(gap * 0.5, d * 0.2)
          )
            return false;
          if (Math.abs((v.x - u.x) * x + (v.y - u.y) * y) < dist(u, v) * 0.92) return false;
          return Math.min(dist(a.p, u), dist(a.p, v)) <= gap * 1.3 && Math.min(dist(b.p, u), dist(b.p, v)) <= gap * 1.3;
        });
        if (fragment) candidates.push({ a, b, fragment, cost: d });
        continue;
      }
      if (d <= gap && dot < -0.77 && fit > 0.68 && Math.min(a.span, b.span) >= 9 * scale && supported(a.p, b.p, true)) {
        candidates.push({ a, b, cost: d * (2 - fit) });
        continue;
      }
      if (dot < -0.82 && fit > 0.85) {
        if (dense && (fit < 0.96 || dot > -0.94)) continue;
        if (Math.abs(den) < 0.16 && Math.abs(a.x * y - a.y * x) * d > 1.25 && fit < 0.99) continue;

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
  if (fragments && gap > 0) {
    // An existing two-arm corner can receive a third line. Require a visible
    // approach on the draft and a continuation on the far side of the node.
    const corners = tips.filter((t) => [2, 3].includes(count.get(key(t.p))!));
    for (const line of lines) {
      if (line.closed) continue;
      const ps = line.points;
      for (let k = 1; k < ps.length - 1; k++) {
        if (!ps[k].corner || count.get(key(ps[k])) !== 1) continue;
        for (const dir of [-1, 1]) {
          const q = ps[Math.max(0, Math.min(ps.length - 1, k + dir * 5))],
            p = ps[k],
            span = dist(q, p);
          if (span >= 6 * scale) corners.push({ line, p, span, x: (p.x - q.x) / span, y: (p.y - q.y) / span });
        }
      }
    }
    corners.sort((a, b) => a.p.x - b.p.x);
    const claimed = new Set<string>();
    let start = 0;
    for (const a of tips) {
      if (a.span < 9 * scale || count.get(key(a.p)) !== 1) continue;
      while (start < corners.length && corners[start].p.x < a.p.x - gap * 1.35) start++;
      let best = gap * 1.35,
        hit: CenterPoint | undefined;
      for (let j = start; j < corners.length && corners[j].p.x <= a.p.x + best; j++) {
        const b = corners[j],
          d = dist(a.p, b.p);
        const knot = count.get(key(b.p)) === 3;
        if (
          (crowded?.(a.p) || knot) &&
          !(
            knot &&
            a.span >= 10 * scale &&
            b.span >= 10 * scale &&
            Math.min(a.p.a ?? 1, b.p.a ?? 1) > 0.42 &&
            d > gap * 0.65 &&
            supported(a.p, b.p, false, true)
          )
        )
          continue;
        if (a.line === b.line || !d || d > best || a.x * b.x + a.y * b.y > (knot ? -0.85 : -0.93) || !sameInk(a.p, b.p))
          continue;
        if ((b.p.x - a.p.x) * a.x + (b.p.y - a.p.y) * a.y < (knot ? 0.925 : 0.965) * d || claimed.has(key(b.p)))
          continue;
        if (d <= gap ? !supported(a.p, b.p, true) : !supported(a.p, b.p)) continue;
        best = d;
        hit = b.p;
      }
      if (hit) {
        junctions.set(a.p, { ...a.p, x: hit.x, y: hit.y, corner: true });
        claimed.add(key(hit));
      }
    }
  }
  // Reattach an isolated stroke cap only on an already established tangent.
  // Never bridge two tiny marks such as adjacent mouth strokes this way.
  const tails = new Map<CenterPoint, CenterPoint>();
  if (fragments?.length) {
    const caps = fragments.flatMap((l) => [tip(l, false), tip(l, true)]).sort((a, b) => a.p.x - b.p.x);
    const reach = Math.min(7 * scale, gap * 0.66);
    let start = 0;
    for (const a of tips) {
      if (a.span < 9 * scale || junctions.has(a.p) || count.get(key(a.p)) !== 1) continue;
      while (start < caps.length && caps[start].p.x < a.p.x - reach) start++;
      for (let j = start; j < caps.length && caps[j].p.x <= a.p.x + reach; j++) {
        const b = caps[j],
          d = dist(a.p, b.p);
        if (d > reach || !sameInk(a.p, b.p) || a.x * b.x + a.y * b.y > -0.94) continue;
        if ((b.p.x - a.p.x) * a.x + (b.p.y - a.p.y) * a.y < 0.84 * d || !supported(a.p, b.p, true)) continue;
        const index = fragments.indexOf(b.line);
        if (index < 0) continue;
        tails.set(a.p, b.line.points[b.line.points[0] === b.p ? 1 : 0]);
        fragments.splice(index, 1);
        break;
      }
    }
  }
  // Pair each tip once. Reversals happen on new arrays, never on cached trace data.
  const owners = new Map(tips.map((t) => [t.p, t.line])),
    used = new Set<CenterPoint>();
  const live = new Set(lines);
  for (const { a, b, corner, fragment, overlap } of candidates) {
    if (used.has(a.p) || used.has(b.p) || junctions.has(a.p) || junctions.has(b.p) || tails.has(a.p) || tails.has(b.p))
      continue;
    if (corner && dist(a.p, b.p) > 3 * scale && (crowded?.(a.p) || crowded?.(b.p))) {
      // Inside dense ink, only restore a small missing point between
      // substantial, well-defined arms. Never extend across a third line.
      if (
        dist(a.p, b.p) > gap ||
        Math.min(a.span, b.span) < 9 * scale ||
        Math.min(a.p.a ?? 1, b.p.a ?? 1) < 0.36 ||
        Math.max(dist(a.p, corner), dist(b.p, corner)) > gap ||
        Math.min(dist(a.p, corner), dist(b.p, corner)) < 3 * scale ||
        Math.abs(a.x * b.x + a.y * b.y) > 0.6
      )
        continue;
      if (tips.some((t) => t.line !== a.line && t.line !== b.line && dist(t.p, corner) < gap * 1.15)) continue;
    }
    const left = owners.get(a.p)!,
      right = owners.get(b.p)!;
    if (left === right) continue;
    if (fragment && fragments) {
      const index = fragments.indexOf(fragment);
      if (index < 0) continue;
      fragments.splice(index, 1);
    }
    const l = left.points[0] === a.p ? [...left.points].reverse() : left.points;
    const r = right.points[0] !== b.p ? [...right.points].reverse() : right.points;
    const mid = [{ ...a.p, corner: false, joint: 0 }, ...(corner ? [corner] : []), { ...b.p, corner: false, joint: 0 }];
    let points = [...l.slice(0, -1), ...mid, ...r.slice(1)];
    if (overlap) {
      const inset = dist(a.p, b.p) * 1.8;
      const i = [...l].reverse().findIndex((p) => dist(a.p, p) > inset || (p !== a.p && (p.corner || p.joint)));
      const j = r.findIndex((p) => dist(b.p, p) > inset || (p !== b.p && (p.corner || p.joint)));
      if (i < 2 || j < 2) continue;
      const p = l[l.length - 1 - i],
        q = r[j],
        d = dist(p, q);
      if (!d || (q.x - p.x) * a.x + (q.y - p.y) * a.y < 0.85 * d || (p.x - q.x) * b.x + (p.y - q.y) * b.y < 0.85 * d)
        continue;
      points = [...l.slice(0, -i), ...r.slice(j)];
    }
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
        left = junctions.get(ps[0]) ?? tails.get(ps[0]),
        right = junctions.get(ps[ps.length - 1]) ?? tails.get(ps[ps.length - 1]);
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
