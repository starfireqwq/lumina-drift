import type { CenterPoint, Centerline } from './cleanLineCore';

const key = (p: CenterPoint) => Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);
const dist = (p: CenterPoint, q: CenterPoint) => Math.hypot(p.x - q.x, p.y - q.y);
type Edge = { line: Centerline; ps: CenterPoint[] };

// A compressed band (for example the two edges of a pencilled upper lid)
// has substantial ink width and several finer strokes ending on its inner
// boundary. A single thick outline or an unbranched ribbon is not sufficient.
export function restorePairedRims(lines: Centerline[], ink: Uint8Array, width: number, scale: number) {
  const edges: Edge[] = [],
    neighbors = new Map<string, Edge[]>(),
    nodes = new Map<string, Centerline[]>();
  for (const line of lines) {
    const points = line.points;
    if (line.closed || points.length < 2) continue;
    const ps = points[0].x < points[points.length - 1].x ? points : points.slice().reverse();
    const a = ps[0],
      b = ps[ps.length - 1],
      dx = b.x - a.x;
    for (const p of [a, b]) {
      const k = key(p);
      if (!nodes.has(k)) nodes.set(k, []);
      nodes.get(k)!.push(line);
    }
    if (dx < 1.7 * scale || dx > 150 * scale || Math.abs(b.y - a.y) > dx * 1.85) continue;
    if (ps.some((p, i) => i && p.x < ps[i - 1].x - 0.7 * scale)) continue;
    if (ps.reduce((s, p) => s + (p.a ?? 0), 0) < ps.length * 0.393) continue;
    const widths = ps.map((p) => p.halfWidth).sort((x, y) => x - y);
    if (widths[widths.length >> 1] < 1.85 * scale) continue;
    const e = { line, ps };
    edges.push(e);
    if (!neighbors.has(key(a))) neighbors.set(key(a), []);
    neighbors.get(key(a))!.push(e);
  }
  const used = new Set<Centerline>(),
    extra: Centerline[] = [];
  const moves = new Map<CenterPoint, number>();
  const splits = new Map<Centerline, { at: number; top: CenterPoint; bottom: CenterPoint; down: boolean }>();
  const endpoint = (e: Edge) => e.ps[e.ps.length - 1];
  for (const start of edges.sort((u, v) => u.ps[0].x - v.ps[0].x)) {
    if (used.has(start.line)) continue;
    const chain = [start],
      a = start.ps[0];
    let b = endpoint(start);
    while (chain.length < 12) {
      const choices = neighbors.get(key(b))?.filter((e) => !used.has(e.line) && endpoint(e).x - a.x <= 170 * scale);
      if (!choices?.length) break;
      const slope = (e: Edge) => Math.abs((endpoint(e).y - b.y) / (endpoint(e).x - b.x));
      choices.sort((u, v) => slope(u) - slope(v));
      if (choices.length > 1 && slope(choices[1]) - slope(choices[0]) < 0.55) break;
      const e = choices[0];
      const steep = slope(e) > 1.5;
      if (steep && endpoint(e).x - b.x > 5 * scale) break;
      chain.push(e);
      b = endpoint(e);
      if (steep) break;
    }
    const span = b.x - a.x;
    if (chain.length < 2 || span < 32 * scale || Math.abs(b.y - a.y) > 0.65 * span) continue;
    const pts = chain.flatMap((e) => e.ps);
    if (
      pts.some(
        (p) =>
          Math.abs((p.r ?? 0) - (a.r ?? 0)) + Math.abs((p.g ?? 0) - (a.g ?? 0)) + Math.abs((p.b ?? 0) - (a.b ?? 0)) >
          42,
      )
    )
      continue;
    const widths = pts.map((p) => p.halfWidth).sort((x, y) => x - y);
    const radius = widths[widths.length >> 1];
    if (radius < 2.75 * scale || radius > 0.12 * span) continue;
    // Fit a common arch through all segments between the two tips.
    const chord = (t: number) => a.y + t * (b.y - a.y);
    const shape = (t: number) => 4 * t * (1 - t);
    let num = 0,
      den = 0;
    for (const p of pts) {
      const t = (p.x - a.x) / span,
        f = shape(t);
      num += f * (chord(t) - p.y);
      den += f * f;
    }
    const lift = num / den;
    if (!Number.isFinite(lift) || lift < span * 0.025 || lift > span * 0.21) continue;
    const mid = (t: number) => chord(t) - lift * shape(t);
    if (pts.some((p) => Math.abs(p.y - mid((p.x - a.x) / span)) > radius * 1.85)) continue;
    const sideBranches = new Map<Centerline, CenterPoint>();
    for (const e of chain.slice(1)) {
      const p = e.ps[0];
      for (const l of nodes.get(key(p)) ?? []) {
        if (chain.some((c) => c.line === l)) continue;
        const q = l.points[0],
          r = l.points[l.points.length - 1];
        const [at, end] = key(q) === key(p) ? [q, r] : [r, q];
        const descends = (q: CenterPoint) =>
          q.y - p.y >= span * 0.22 && dist(q, p) > 0.27 * span && dist(q, p) < 1.2 * span;
        // An intervening short fork can split a single downward arm.
        if (
          descends(end) ||
          (end.y >= p.y &&
            dist(end, p) < span * 0.2 &&
            nodes.get(key(end))?.some((next) => {
              if (next === l || chain.some((e) => e.line === next)) return false;
              const ps = next.points;
              return descends(key(ps[0]) === key(end) ? ps[ps.length - 1] : ps[0]);
            }))
        )
          sideBranches.set(l, at);
      }
    }
    if (!sideBranches.size) continue;
    if (sideBranches.size === 1) {
      // A detached, short inset can replace one contact. Keep this test
      // local to the inner half of the arch and reject long seams.
      if (lift < span * 0.06 || radius < 3.5 * scale) continue;
      const inset = lines.some((l) => {
        if (l.closed || l.points.length < 3 || sideBranches.has(l) || chain.some((e) => e.line === l)) return false;
        const q = l.points[0],
          r = l.points[l.points.length - 1],
          length = dist(q, r);
        return (
          q.x > a.x + span * 0.22 &&
          q.x < b.x - span * 0.22 &&
          length > span * 0.08 &&
          length < span * 0.32 &&
          Math.abs(q.y - r.y) > length * 0.64 &&
          nodes.get(key(q))?.length === 1 &&
          nodes.get(key(r))?.length === 1 &&
          l.points.every((p) => {
            const offset = p.y - mid((p.x - a.x) / span);
            return offset > radius * 1.6 && offset < span * 0.62;
          })
        );
      });
      if (!inset) continue;
    }
    // Confirm a broad pressure profile in the original, before gap closing.
    let support = 0;
    for (let i = 1; i < 20; i++) {
      const t = i / 20,
        x = Math.round(a.x + t * span),
        y = Math.round(mid(t));
      let count = 0;
      for (let j = -Math.ceil(radius * 1.7); j <= radius * 1.7; j++)
        if (ink[4 * ((y + j) * width + x) + 3] >= 64) count++;
      if (count >= Math.max(3, Math.round(radius * 1.15))) support++;
    }
    if (support < 14) continue;
    const rim = (x: number, side: number) => {
      const t = (x - a.x) / span;
      const rise = side < 0 ? lift + radius * 1.45 : Math.max(0.68 * radius, lift - radius * 0.74);
      return chord(t) - rise * shape(t);
    };
    const anchors = new Map<number, number>();
    // At a true crossing one limb enters above and the other below.
    // End both on the appropriate boundary instead of drawing through the band.
    for (const p of pts) {
      if (!p.joint || p.x <= a.x + 2 * scale || p.x >= b.x - 2 * scale) continue;
      for (const l of lines) {
        if (l.closed || used.has(l) || chain.some((c) => c.line === l) || splits.has(l)) continue;
        const at = l.points.findIndex((v) => v.joint === p.joint && key(v) === key(p));
        if (at < 2 || at > l.points.length - 3) continue;
        const y0 = l.points[Math.max(0, at - 5)].y,
          y1 = l.points[Math.min(l.points.length - 1, at + 5)].y;
        const top = { ...p, y: rim(p.x, -1) },
          bottom = { ...p, y: rim(p.x, 1) };
        if (Math.min(y0, y1) > top.y || Math.max(y0, y1) < bottom.y) continue;
        splits.set(l, { at, top, bottom, down: y1 > y0 });
        anchors.set(p.x, 0);
      }
    }
    // A thin inset wedge may collapse into a Y at the narrow end.
    // Restore its two roots and shared tip only when the extra tail is free.
    const starts = chain.slice(1).map((e) => e.ps[0]);
    for (let i = 1; i < starts.length; i++) {
      const left = starts[i - 1],
        right = starts[i];
      if (right.x - left.x > radius * 3) continue;
      const arms = [left, right].map((p) => (nodes.get(key(p)) ?? []).filter((l) => !chain.some((c) => c.line === l)));
      if (arms.some((group) => group.length !== 1)) continue;
      const opposite = (p: CenterPoint, l: Centerline) =>
        l.points[0].x === p.x && l.points[0].y === p.y ? l.points[l.points.length - 1] : l.points[0];
      const seam = opposite(left, arms[0][0]);
      if (key(seam) !== key(opposite(right, arms[1][0])) || seam.y - right.y < radius * 2) continue;
      const tails = nodes.get(key(seam));
      if (tails?.length !== 3) continue;
      const tail = tails.find((l) => l !== arms[0][0] && l !== arms[1][0]);
      if (!tail || tail.points.slice(1, -1).some((p) => p.joint || p.corner)) continue;
      const tip = opposite(seam, tail);
      if (
        nodes.get(key(tip))?.length !== 1 ||
        tip.y <= seam.y ||
        Math.abs(tip.x - seam.x) > radius ||
        dist(seam, tip) > span * 0.3
      )
        continue;
      for (const l of tails) used.add(l);
      for (const [index, p] of [left, right].entries()) {
        const y = rim(p.x, 1);
        const points = Array.from({ length: 13 }, (_, k) => {
          const t = k / 12;
          return {
            ...p,
            x: p.x + (tip.x - p.x) * t + (index ? 1 : -1) * shape(t) * radius * 0.46,
            y: y + (tip.y - y) * t,
            corner: false,
            joint: 0,
            baseRelWidth: 0.72,
          };
        });
        extra.push({ points, closed: false });
        anchors.set(p.x, 1);
      }
    }
    // Carry the entering strokes with the restored edge to avoid crossing
    // the new white strip. Leave the two outer junctions in place.
    for (const e of chain.slice(1)) {
      const p = e.ps[0];
      for (const l of nodes.get(key(p)) ?? []) {
        if (chain.some((c) => c.line === l)) continue;
        const q = l.points[0],
          r = l.points[l.points.length - 1];
        const [at, end] = key(q) === key(p) ? [q, r] : [r, q];
        if (used.has(l)) continue;
        const next = l.points[at === q ? 1 : l.points.length - 2];
        const side = next.y >= p.y ? 1 : -1;
        const target = rim(p.x, side);
        anchors.set(p.x, side);
        const step = at === q ? 1 : -1;
        for (let j = at === q ? 0 : l.points.length - 1; j >= 0 && j < l.points.length; j += step) {
          const v = l.points[j],
            d = dist(v, at);
          if (v !== at && (v.corner || v.joint || v === end || d > radius * 4)) break;
          moves.set(v, v.y + (target - at.y) * (1 - d / (4 * radius)) ** 2);
        }
      }
    }
    const locks = new Set(anchors.keys());
    const xs = new Set([a.x, ...locks, b.x]);
    for (let i = 1; i < 24; i++) {
      const x = a.x + (span * i) / 24;
      if (!Array.from(locks).some((q) => Math.abs(x - q) < 0.7 * scale)) xs.add(x);
    }
    const samples = Array.from(xs).sort((x, y) => x - y);
    for (const side of [-1, 1]) {
      const points = samples.map((x) => ({
        ...a,
        x,
        y: rim(x, side),
        corner: false,
        joint: anchors.get(x) === side || anchors.get(x) === 0 ? (pts.find((p) => p.x === x)?.joint ?? 0) : 0,
        baseRelWidth: 0.9,
        halfWidth: scale,
        a: Math.max(a.a ?? 0, b.a ?? 0, 0.65),
      }));
      extra.push({ points, closed: false });
    }
    for (const e of chain) used.add(e.line);
  }
  if (!extra.length) return lines;
  const rest = lines
    .filter((l) => !used.has(l))
    .flatMap((l) => {
      const ps = l.points.map((p) => (moves.has(p) ? { ...p, y: moves.get(p)! } : p));
      const split = splits.get(l);
      if (!split) return [{ ...l, points: ps }];
      const { at, top, bottom, down } = split;
      const head = ps.slice(0, at),
        tail = ps.slice(at + 1);
      const first = down ? top : bottom,
        last = down ? bottom : top;
      while (head.length > 1 && (head[head.length - 1].y - first.y) * (down ? 1 : -1) >= 0) head.pop();
      while (tail.length > 1 && (tail[0].y - last.y) * (down ? 1 : -1) <= 0) tail.shift();
      return [
        { ...l, points: [...head, first] },
        { ...l, points: [last, ...tail] },
      ];
    });
  return [...rest, ...extra];
}
