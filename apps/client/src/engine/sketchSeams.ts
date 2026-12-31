import type { CenterPoint, Centerline } from './cleanLineCore';

const distance = (a: CenterPoint, b: CenterPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const key = (a: CenterPoint) => Math.round(a.x * 1000) + ',' + Math.round(a.y * 1000);

// Close a taper onto a second contour even when their angle is too shallow
// for the ordinary transverse T test. Preserve constant-width parallel lanes.
export function landTapers(input: Centerline[], gap: number, scale: number) {
  const radius = Math.min(gap * 0.65, 8 * scale);
  if (radius < 1) return input;
  const grid = new Map<string, { l: Centerline; i: number }[]>(),
    uses = new Map<string, number>();
  const long = input.filter((l) => {
    for (const p of l.points) uses.set(key(p), (uses.get(key(p)) ?? 0) + 1);
    return !l.closed && l.points.length >= 12 && distance(l.points[0], l.points[l.points.length - 1]) >= 50 * scale;
  });
  for (const l of long)
    for (let i = 4; i < l.points.length - 4; i++) {
      const p = l.points[i],
        id = Math.floor(p.x / radius) + ',' + Math.floor(p.y / radius);
      if (!grid.has(id)) grid.set(id, []);
      grid.get(id)!.push({ l, i });
    }
  const changes = new Map<Centerline, CenterPoint[]>();
  const landings = new Map<Centerline, Set<number>>();
  const edit = (l: Centerline) => {
    if (!changes.has(l)) changes.set(l, l.points.slice());
    return changes.get(l)!;
  };
  for (const l of long)
    for (const reverse of [true, false]) {
      const ps = l.points,
        n = ps.length,
        idx = (j: number) => (reverse ? n - 1 - j : j);
      const a = ps[idx(0)];
      if (uses.get(key(a)) !== 1) continue;
      let k = 1;
      while (k < n - 1 && !ps[idx(k)].corner && !ps[idx(k)].joint && distance(ps[idx(k)], a) < 28 * scale) k++;
      const b = ps[idx(k)],
        span = distance(a, b);
      if (span < 16 * scale || Array.from(landings.get(l) ?? []).some((j) => idx(j) < k)) continue;
      const ax = (a.x - b.x) / span,
        ay = (a.y - b.y) / span;
      let best = radius,
        hit: { l: Centerline; i: number } | undefined;
      const x = Math.floor(a.x / radius),
        y = Math.floor(a.y / radius);
      for (let u = x - 1; u <= x + 1; u++)
        for (let v = y - 1; v <= y + 1; v++) {
          for (const target of grid.get(u + ',' + v) ?? []) {
            if (target.l === l) continue;
            const q = target.l.points,
              i = target.i,
              p = q[i],
              d = distance(a, p);
            if (!d || d >= best || p.corner || p.joint || uses.get(key(p)) !== 1) continue;
            const changed = changes.get(target.l);
            if (changed && changed[i] !== p) continue;
            if (
              Math.abs((p.r ?? 0) - (a.r ?? 0)) +
                Math.abs((p.g ?? 0) - (a.g ?? 0)) +
                Math.abs((p.b ?? 0) - (a.b ?? 0)) >
              45
            )
              continue;
            const s = q[i - 4],
              t = q[i + 4],
              len = distance(s, t);
            if (len < 4 * scale) continue;
            const dx = (t.x - s.x) / len,
              dy = (t.y - s.y) / len;
            const sine = ax * dy - ay * dx,
              offset = (p.x - a.x) * dy - (p.y - a.y) * dx;
            if (Math.abs(sine) < 0.085 || Math.abs(sine) > 0.56 || sine * offset <= 0) continue;
            if (Math.abs(offset) < 0.85 * d || Math.abs(offset / sine) > span * 1.6) continue;
            best = d;
            hit = target;
          }
        }
      if (!hit) continue;
      const q = hit.l.points[hit.i],
        dst = edit(l);
      for (let j = 0; j < k; j++) {
        const p = ps[idx(j)],
          w = Math.max(0, 1 - distance(a, p) / span);
        dst[idx(j)] = { ...p, x: p.x + (q.x - a.x) * w * w, y: p.y + (q.y - a.y) * w * w };
      }
      // Lock the sample on the receiving curve so refitting cannot drift away.
      edit(hit.l)[hit.i] = { ...q, corner: true };
      if (!landings.has(hit.l)) landings.set(hit.l, new Set());
      landings.get(hit.l)!.add(hit.i);
    }
  // As for a traced fork, expose three independent arms sharing one exact endpoint.
  return input.flatMap((l) => {
    const points = changes.get(l);
    if (!points) return [l];
    const cuts = landings.get(l);
    if (!cuts) return [{ ...l, points }];
    const breaks = [0, ...Array.from(cuts).sort((a, b) => a - b), points.length - 1];
    return breaks.slice(1).map((end, i) => ({ ...l, points: points.slice(breaks[i], end + 1) }));
  });
}

/** Multiple pencil passes can turn a single junction into a tiny polygon.
 * Collapse only a compact cycle with through arms and pigment inside it.
 * A detached ring or an actual hole in the ink is not a junction. */
export function collapseInkKnots(lines: Centerline[], ink: Uint8Array, width: number, radius: number, gap = 0) {
  if (!radius) return lines;
  const graph = new Map<string, Centerline[]>(),
    removed = new Set<Centerline>();
  const ends = (l: Centerline) => [l.points[0], l.points[l.points.length - 1]];
  const size = (l: Centerline) => distance(l.points[0], l.points[l.points.length - 1]);
  const other = (l: Centerline, k: string) => (key(l.points[0]) === k ? l.points[l.points.length - 1] : l.points[0]);
  const small = new Set<Centerline>();
  for (const l of lines) {
    if (l.points.length < 2) continue;
    const [a, b] = ends(l);
    if (l.closed) continue;
    if (key(a) === key(b) && l.points.every((p) => distance(p, a) < radius)) {
      removed.add(l);
      continue;
    }
    for (const p of [a, b]) {
      const id = key(p);
      if (!graph.has(id)) graph.set(id, []);
      graph.get(id)!.push(l);
    }
    if (l.points.length <= 10 && size(l) < radius * 4.5 && key(a) !== key(b)) small.add(l);
  }
  // Only a microscopic loop at an actual dead end may be pruned.
  for (const l of lines) {
    if (l.points.length < 3) continue;
    const [a, b] = ends(l);
    if (key(a) !== key(b) || !l.points.every((p) => distance(p, a) < radius * 2 && (p.a ?? 1) < 0.5)) continue;
    const neighbors = graph.get(key(a))?.filter((n) => n !== l);
    if (neighbors?.length === 1) {
      removed.add(l);
      if (size(neighbors[0]) < radius * 2) removed.add(neighbors[0]);
    }
  }
  const moves = new Map<string, CenterPoint>();
  for (const link of small) {
    const [a, b] = ends(link),
      start = key(a),
      goal = key(b);
    if (moves.has(start) || moves.has(goal) || removed.has(link)) continue;
    const queue = [[start]],
      seen = new Set([start]);
    let ring: string[] | undefined;
    for (let i = 0; i < queue.length && !ring; i++) {
      const path = queue[i],
        id = path[path.length - 1],
        adj = graph.get(id)!;
      if (adj.length > 5) continue;
      for (const edge of adj) {
        if (!small.has(edge) || edge === link || removed.has(edge)) continue;
        const next = key(other(edge, id));
        if (seen.has(next) || moves.has(next)) continue;
        if (next === goal) {
          ring = [...path, next];
          break;
        }
        seen.add(next);
        if (path.length < 3) queue.push([...path, next]);
      }
    }
    if (!ring) continue;
    const adj = new Set(ring.flatMap((k) => graph.get(k)!).filter((l) => !removed.has(l)));
    const inside = [...adj].filter((l) => ends(l).every((p) => ring!.includes(key(p))));
    const arms = [...adj].filter((l) => !inside.includes(l));
    if (arms.length < 2 || arms.length > 4 || inside.some((l) => !small.has(l))) continue;
    const pts = inside.flatMap((l) => l.points);
    const x = pts.reduce((t, p) => t + p.x, 0) / pts.length,
      y = pts.reduce((t, p) => t + p.y, 0) / pts.length;
    if (pts.some((p) => Math.hypot(p.x - x, p.y - y) > radius * 3.1)) continue;
    let solid = 0;
    for (let j = Math.round(y) - 1; j <= Math.round(y) + 1; j++)
      for (let i = Math.round(x) - 1; i <= Math.round(x) + 1; i++) {
        if (i >= 0 && i < width && ink[4 * (j * width + i) + 3] >= 55) solid++;
      }
    if (solid < 4) {
      // An empty bridge sometimes switches tracks between two parallel
      // sketches, leaving an offset dead end. Only release it when a matching
      // free end lies on the same continuous strip of pigment.
      if (gap > 0 && ring.length === 3 && arms.length === 2 && inside.every((l) => size(l) < 3 * radius)) {
        const tail = arms.find((l) => size(l) < 8 * radius && ends(l).some((p) => graph.get(key(p))!.length === 1));
        const stem = arms.find((l) => l !== tail);
        if (tail && stem && tail.points.every((p) => (p.a ?? 1) < 0.55)) {
          const base = ends(stem).find((p) => ring!.includes(key(p)))!,
            from = other(stem, key(base));
          const dx = base.x - from.x,
            dy = base.y - from.y,
            span = Math.hypot(dx, dy);
          const end = ends(tail).find((p) => graph.get(key(p))!.length === 1)!;
          const matches = lines.some((l) => {
            if (l === tail || l === stem || l.closed || removed.has(l) || l.points.length < 2 || size(l) < radius * 8)
              return false;
            return ends(l).some((p) => {
              if (graph.get(key(p))?.length !== 1 || distance(p, end) > radius * 7) return false;
              const d = distance(base, p);
              if (
                distance(from, p) > 3 * gap ||
                d < radius * 6 ||
                d > radius * 15 ||
                (p.x - base.x) * dx + (p.y - base.y) * dy < 0.94 * d * span
              )
                return false;
              let hits = 0;
              for (let k = 1; k <= 12; k++) {
                const u = Math.round(base.x + ((p.x - base.x) * k) / 12),
                  v = Math.round(base.y + ((p.y - base.y) * k) / 12);
                if (Math.max(...[-1, 0, 1, -width, width].map((off) => ink[(v * width + u + off) * 4 + 3] ?? 0)) >= 16)
                  hits++;
              }
              return hits >= 11;
            });
          });
          if (matches) {
            removed.add(tail);
            for (const l of inside) removed.add(l);
            if (size(stem) < 3 * radius && graph.get(key(from))?.some((l) => l !== stem && !removed.has(l)))
              removed.add(stem);
            continue;
          }
        }
      }
      if (ring.length === 3 && arms.length === 3) {
        // A direct shortcut through white space can cut across a true V.
        const fading = inside.filter(
          (l) =>
            l.points.slice(1, -1).filter((p) => (ink[4 * (Math.round(p.y) * width + Math.round(p.x)) + 3] ?? 0) < 20)
              .length >= 2,
        );
        if (fading.length === 1 && inside.every((l) => l.points.length <= 6)) removed.add(fading[0]);
      }
      continue;
    }
    if (ring.length === 2) {
      const [direct, bypass] = inside.sort((l, r) => l.points.length - r.points.length);
      if (!bypass || arms.length !== 2 || arms.some((l) => size(l) < 6 * radius)) continue;
      const mean = (l: Centerline) => l.points.reduce((v, p) => v + (p.a ?? 1), 0) / l.points.length;
      if (mean(direct) - mean(bypass) > 0.18 && direct.points.length * 1.5 <= bypass.points.length) removed.add(bypass);
      continue;
    }
    const tails = arms.filter((l) => size(l) < radius * 2 && ends(l).some((p) => graph.get(key(p))!.length === 1));
    const outer = arms.filter((l) => !tails.includes(l));
    if (outer.length < 2 || outer.filter((l) => size(l) >= radius * 3).length < 2) continue;
    for (const l of [...inside, ...tails]) removed.add(l);
    for (const k of ring) moves.set(k, { ...a, x, y, corner: true });
  }
  return lines
    .filter((l) => !removed.has(l))
    .map((l) => {
      if (l.closed) return l;
      const points = l.points.map((p, i) => {
        if (i && i !== l.points.length - 1) return p;
        const node = moves.get(key(p));
        return node ? { ...p, x: node.x, y: node.y, joint: node.joint, corner: true } : p;
      });
      return { ...l, points };
    });
}

// Remove a tiny triangular detour with a direct path between its roots.
export function trimInkTriangles(lines: Centerline[], radius: number) {
  if (!radius) return lines;
  const nodes = new Map<string, Centerline[]>(),
    removed = new Set<Centerline>();
  const opposite = (l: Centerline, k: string) => (key(l.points[0]) === k ? l.points[l.points.length - 1] : l.points[0]);
  for (const line of lines) {
    if (line.closed) continue;
    for (const p of [line.points[0], line.points[line.points.length - 1]]) {
      const k = key(p);
      if (!nodes.has(k)) nodes.set(k, []);
      nodes.get(k)!.push(line);
    }
  }
  for (const [k, edges] of nodes) {
    if (edges.length !== 2 || edges[0] === edges[1]) continue;
    const [l, r] = edges,
      a = opposite(l, k),
      b = opposite(r, k),
      v = opposite(l, key(a));
    const aa = nodes.get(key(a)),
      bb = nodes.get(key(b));
    if (aa?.length !== 3 || bb?.length !== 3 || key(a) === key(b)) continue;
    const chord = distance(a, b);
    if (Math.max(chord, distance(a, v), distance(b, v)) > radius * 4) continue;
    if (l.points.length > 7 || r.points.length > 7) continue;
    const base = aa.find((e) => bb.includes(e) && e.points.length <= 7);
    if (!base) continue;
    const left = aa.find((e) => e !== l && e !== base),
      right = bb.find((e) => e !== r && e !== base);
    if (!left || !right || left === right) continue;
    const p = opposite(left, key(a)),
      q = opposite(right, key(b));
    if (Math.min(distance(p, a), distance(q, b)) < radius * 6) continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    if (
      (a.x - p.x) * dx + (a.y - p.y) * dy < 0.75 * chord * distance(p, a) ||
      (q.x - b.x) * dx + (q.y - b.y) * dy < 0.75 * chord * distance(q, b)
    )
      continue;
    removed.add(l);
    removed.add(r);
  }
  return lines.filter((l) => !removed.has(l));
}

// A weak spur can be exposed only after the crossings have been untangled.
// Keep a genuine corner, an isolated detail, or an end with a balanced weight.
export function pruneFaintBranches(lines: Centerline[], limit: number) {
  const nodes = new Map<string, Centerline[]>();
  for (const l of lines)
    for (const p of l.points) {
      const id = key(p);
      if (!nodes.has(id)) nodes.set(id, []);
      nodes.get(id)!.push(l);
    }
  return lines.filter((l) => {
    if (l.closed || l.points.length < 2 || l.points.length > 12) return true;
    const ps = l.points;
    const a = nodes.get(key(ps[0]))!,
      b = nodes.get(key(ps[ps.length - 1]))!;
    if ((a.length === 1) === (b.length === 1)) return true;
    const root = a.length > 1 ? a : b;
    if (root.length < 3 || ps.slice(1, -1).some((p) => p.corner || nodes.get(key(p))!.length > 1)) return true;
    const peak = Math.max(...ps.map((p) => p.a ?? 1));
    if (peak > 0.28 || ps.slice(1).reduce((s, p, i) => s + distance(p, ps[i]), 0) > limit) return true;
    const strong = root.filter((other) => other !== l && other.points.some((q) => (q.a ?? 1) > 1.35 * peak));
    return strong.length < 2 || !strong.some((other) => other.points.length > 10);
  });
}

// Two strokes often cross slightly when the artist draws a corner in two
// passes. Trim only paired free overruns, never the lone arm of a T.
export function trimOverruns(lines: Centerline[], scale: number) {
  const nodes = new Map<string, { line: Centerline; i: number }[]>();
  for (const line of lines)
    line.points.forEach((p, i) => {
      if (!p.joint && i !== 0 && i !== line.points.length - 1) return;
      const id = key(p);
      if (!nodes.has(id)) nodes.set(id, []);
      nodes.get(id)!.push({ line, i });
    });
  const cuts = new Map<Centerline, [number, number]>();
  for (const arms of nodes.values()) {
    if (arms.length !== 2 || arms[0].line === arms[1].line) continue;
    const pair = arms.map(({ line, i }) => {
      const ps = line.points,
        last = ps.length - 1,
        p = ps[i];
      if (!i || i === last || line.closed) return;
      const dir = distance(ps[0], p) < distance(ps[last], p) ? -1 : 1;
      const end = dir < 0 ? 0 : last;
      let len = 0;
      for (let k = i + dir; k !== end + dir; k += dir) {
        if ((nodes.get(key(ps[k]))?.length ?? 0) > 1 || (ps[k].corner && k !== end) || (ps[k].a ?? 1) > 0.82) return;
        len += distance(ps[k], ps[k - dir]);
        if (len > 32 * scale) return;
      }
      const rest = distance(p, ps[last - end]);
      if (rest < Math.max(2.6 * len, 20 * scale)) return;
      return { line, i, dir, len };
    });
    const [a, b] = pair;
    if (!a || !b || Math.min(a.len, b.len) > 20 * scale) continue;
    for (const e of [a, b]) {
      const range = cuts.get(e.line) ?? [0, e.line.points.length - 1];
      range[e.dir < 0 ? 0 : 1] = e.i;
      cuts.set(e.line, range);
    }
  }
  return lines.map((l) => {
    const bounds = cuts.get(l);
    if (!bounds || bounds[0] >= bounds[1]) return l;
    return { closed: false, points: l.points.slice(bounds[0], bounds[1] + 1) };
  });
}

/** Fuse a short, almost straight remnant of a pruned branch with its shoulders.
 * Only degree-two nodes may be removed. */
export function healShortSeams(lines: Centerline[], scale: number) {
  const nodes = new Map<string, Centerline[]>(),
    live = new Set(lines);
  for (const l of lines) {
    if (l.closed || l.points.length < 2) continue;
    for (const p of [l.points[0], l.points[l.points.length - 1]]) {
      if (!nodes.has(key(p))) nodes.set(key(p), []);
      nodes.get(key(p))!.push(l);
    }
  }
  for (const l of lines) {
    if (!live.has(l) || l.closed || l.points.length > 8 || l.points.length < 2) continue;
    const a = l.points[0],
      b = l.points[l.points.length - 1];
    if (distance(a, b) > 8 * scale || l.points.slice(1, -1).some((p) => p.joint || p.corner)) continue;
    const left = nodes.get(key(a)),
      right = nodes.get(key(b));
    if (left?.length !== 2 || right?.length !== 2) continue;
    const before = left.find((x) => x !== l),
      after = right.find((x) => x !== l);
    if (!before || !after || before === after || !live.has(before) || !live.has(after)) continue;
    const u = key(before.points[0]) === key(a) ? [...before.points].reverse() : before.points;
    const v = key(after.points[0]) === key(b) ? after.points : [...after.points].reverse();
    const p = u
      .slice(-14)
      .reverse()
      .find((q) => distance(q, a) > 12 * scale);
    const q = v.slice(0, 14).find((t) => distance(t, b) > 12 * scale);
    if (!p || !q) continue;
    const d = distance(p, q);
    if (d < 0.93 * (distance(p, a) + distance(a, b) + distance(b, q))) continue;
    const off = (r: CenterPoint) => Math.abs((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) / d;
    if (l.points.some((t) => off(t) > 2.5 * scale)) continue;
    const points = [...u.slice(0, -1), ...l.points.map((t) => ({ ...t, corner: false, joint: 0 })), ...v.slice(1)];
    live.delete(before);
    live.delete(after);
    live.delete(l);
    live.add({ points, closed: false });
  }
  return [...live];
}
