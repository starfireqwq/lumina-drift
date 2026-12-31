import type { Centerline, CenterPoint } from './cleanLineCore';
import { computeStrokeBounds, type VectorAnchor, type VectorStroke } from '@atelier/shared';

const key = (p: { x: number; y: number }) => Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);

/** Two paths between the very same junctions can enclose a thin sliver of paper.
 * Keep round pupils, pointed loops and deliberately separated paths. */
export function deduplicateSlivers(lines: Centerline[], radius: number, ink?: Uint8Array, width = 0) {
  if (!radius) return lines;
  const seen = new Map<string, Centerline>();
  const keep = new Set(lines);
  for (const line of lines) {
    const pts = line.points,
      a = pts[0],
      b = pts[pts.length - 1];
    if (line.closed || !a || !b || !a.joint || !b.joint || a.joint === b.joint) continue;
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    if (span > 48 * radius) continue;
    const id = [key(a), key(b)].sort().join('/');
    const old = seen.get(id);
    if (!old) {
      seen.set(id, line);
      continue;
    }
    // Thinning can turn a small double trace into an unsupported pointed loop.
    // Do not discard a pointed shape if the original ink actually follows it.
    if (ink && width && span <= radius * 5) {
      // Reject a sharp detour across a strip of bare paper if the short
      // direct path is covered by ink throughout.
      const blankSamples = (l: Centerline) =>
        l.points.filter((p) => (ink[4 * (Math.round(p.y) * width + Math.round(p.x)) + 3] ?? 0) < 24).length;
      const sharp = (l: Centerline) => l.points.slice(1, -1).some((p) => p.corner);
      if (sharp(line) !== sharp(old) && span >= radius * 2) {
        const [detour, direct] = sharp(line) ? [line, old] : [old, line];
        if (blankSamples(detour) >= 2 && !blankSamples(direct)) {
          keep.delete(detour);
          seen.set(id, direct);
          continue;
        }
      }
      const unsupported = (path: Centerline) => {
        let reach = 0;
        for (const p of path.points) {
          const x = Math.round(p.x),
            y = Math.round(p.y);
          let peak = 0;
          for (let v = y - 1; v <= y + 1; v++)
            for (let u = x - 1; u <= x + 1; u++) {
              if (u >= 0 && u < width) peak = Math.max(peak, ink[4 * (v * width + u) + 3] ?? 0);
            }
          if (peak < 24)
            reach = Math.max(reach, Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y)));
        }
        return reach > Math.max(2, span * 0.75);
      };
      const drop = unsupported(line),
        dropOld = unsupported(old);
      if (drop !== dropOld) {
        keep.delete(drop ? line : old);
        seen.set(id, drop ? old : line);
        continue;
      }
    }
    const offset = (p: CenterPoint) => ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / (span || 1);
    const all = [...pts, ...old.points];
    if (
      all.some((p) => p.corner && p !== a && p !== b && p !== old.points[0] && p !== old.points[old.points.length - 1])
    )
      continue;
    let lo = 0,
      hi = 0;
    for (const p of all) {
      const s = offset(p);
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
    }
    if (hi - lo > Math.min(radius * 2.5, 0.15 * span + 0.7)) continue;
    const score = (l: Centerline) => l.points.reduce((s, p) => s + Math.abs(offset(p)), 0) / l.points.length;
    const survivor = score(line) < score(old) ? line : old;
    keep.delete(survivor === line ? old : line);
    seen.set(id, survivor);
  }
  return [...keep];
}

type Stroke = Omit<VectorStroke, 'id' | 'layerId' | 'createdAt'>;
interface Arm {
  anchor: VectorAnchor;
  start: boolean;
  dx: number;
  dy: number;
  internal: boolean;
  ux: number;
  uy: number;
  reach: number;
  stroke: Stroke;
}

/** Align only the continuation through an unambiguous junction.
 * Leave the shared vertex and the transverse arm of a T exactly in place. */
export function alignSketchJunctions(strokes: Stroke[], strength = 0.55) {
  const nodes = new Map<string, Arm[]>(),
    changed = new Set<Stroke>();
  for (const stroke of strokes) {
    const ps = stroke.anchors;
    if (stroke.closed || ps.length < 2) continue;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      for (const start of [true, false]) {
        const b = ps[i + (start ? 1 : -1)];
        if (!b) continue;
        const x = (start ? a.cp2x : a.cp1x) ?? a.x,
          y = (start ? a.cp2y : a.cp1y) ?? a.y;
        const reach = Math.hypot(x - a.x, y - a.y),
          span = Math.hypot(a.x - b.x, a.y - b.y);
        if (reach < 0.5 || span < 5) continue;
        const id = key(a);
        if (!nodes.has(id)) nodes.set(id, []);
        nodes
          .get(id)!
          .push({
            anchor: a,
            start,
            dx: (x - a.x) / reach,
            dy: (y - a.y) / reach,
            internal: i > 0 && i < ps.length - 1,
            ux: (b.x - a.x) / span,
            uy: (b.y - a.y) / span,
            reach,
            stroke,
          });
      }
    }
  }
  for (const arms of nodes.values()) {
    if (arms.length < 2 || arms.length > 4) continue;
    const score = (a: Arm, b: Arm) => a.dx * b.dx + a.dy * b.dy;
    // A split inside one trajectory may have two independent handles.
    // Prefer its own continuation. Allow a larger tangent mismatch only
    // where the chords on both sides confirm a shallow, smooth bend.
    const compatible = (a: Arm, b: Arm) => {
      if ((a.internal || b.internal) && a.stroke !== b.stroke) return false;
      const chord = a.ux * b.ux + a.uy * b.uy;
      if (a.stroke === b.stroke && chord > -0.87) return false;
      return score(a, b) < -0.92 || (chord < -0.9 && score(a, b) < -Math.cos(((22 + 26 * strength) * Math.PI) / 180));
    };
    const used = new Set<Arm>();
    for (const a of arms) {
      if (used.has(a)) continue;
      const mates = arms.filter((b) => !used.has(b) && compatible(a, b));
      if (mates.length !== 1) continue;
      const b = mates[0];
      if (arms.some((c) => c !== a && compatible(c, b))) continue;
      // Favour the longer handle. This keeps a long silhouette steady
      // while letting the shorter side turn to meet it.
      const weight = score(a, b) < -0.92 && !a.internal ? 1 : Math.sqrt(a.reach / b.reach);
      const dx = weight * a.dx - b.dx,
        dy = weight * a.dy - b.dy;
      const len = Math.hypot(dx, dy);
      const x = dx / len,
        y = dy / len;
      for (const arm of [a, b]) {
        const p = arm.anchor,
          dir = arm === a ? 1 : -1;
        // Bound handle travel, especially on very long straight segments.
        const move = Math.hypot(x * dir - arm.dx, y * dir - arm.dy) * arm.reach;
        const limit = arm.reach > 32 ? Math.min(2, strength * 6) : strength * 6;
        const mix = Math.min(1, limit / (move || 1));
        const cx = p.x + arm.reach * (arm.dx + (x * dir - arm.dx) * mix);
        const cy = p.y + arm.reach * (arm.dy + (y * dir - arm.dy) * mix);
        if (arm.start) {
          p.cp2x = cx;
          p.cp2y = cy;
        } else {
          p.cp1x = cx;
          p.cp1y = cy;
        }
        used.add(arm);
        changed.add(arm.stroke);
      }
    }
  }
  for (const s of changed) s.bounds = computeStrokeBounds(s.anchors, s.baseWidth, s);
}
