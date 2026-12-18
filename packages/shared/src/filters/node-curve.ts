/**
 * Curves through user-placed nodes (tone curves, pen pressure): a monotone cubic spline
 * (Fritsch–Carlson), so the curve never overshoots between nodes. A corner node breaks the
 * curve there: each side takes its own slope, which makes a sharp bend instead of a smooth one.
 */

export interface CurveNode {
  x: number;
  y: number;
  /** 尖角節點: the curve bends sharply here instead of passing smoothly */
  corner?: boolean;
}

/**
 * Incoming and outgoing slope at every node of `xs` / `ys` (x ascending). Without corners
 * both arrays are equal and match the classic Fritsch–Carlson tangents.
 */
export function nodeCurveTangents(xs: readonly number[], ys: readonly number[], corners?: readonly boolean[]): { mIn: number[]; mOut: number[] } {
  const n = xs.length;
  const delta: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    delta.push(dx !== 0 ? (ys[i + 1] - ys[i]) / dx : 0);
  }
  const mIn = new Array<number>(n).fill(0);
  const mOut = new Array<number>(n).fill(0);
  if (n < 2) return { mIn, mOut };
  const corner = (i: number) => Boolean(corners?.[i]) && i > 0 && i < n - 1;
  mIn[0] = mOut[0] = delta[0];
  mIn[n - 1] = mOut[n - 1] = delta[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (corner(i)) {
      mIn[i] = delta[i - 1];
      mOut[i] = delta[i];
    } else {
      mIn[i] = mOut[i] = (delta[i - 1] + delta[i]) / 2;
    }
  }
  // A smooth node's two sides are one slope: changing it for one segment changes it for both
  const setOut = (i: number, v: number) => { mOut[i] = v; if (!corner(i)) mIn[i] = v; };
  const setIn = (i: number, v: number) => { mIn[i] = v; if (!corner(i)) mOut[i] = v; };
  for (let i = 0; i < n - 1; i++) {
    if (delta[i] === 0) {
      setOut(i, 0);
      setIn(i + 1, 0);
      continue;
    }
    const alpha = mOut[i] / delta[i];
    const beta = mIn[i + 1] / delta[i];
    const dist = alpha * alpha + beta * beta;
    if (dist > 9) {
      const tau = 3 / Math.sqrt(dist);
      setOut(i, tau * alpha * delta[i]);
      setIn(i + 1, tau * beta * delta[i]);
    }
  }
  return { mIn, mOut };
}

/** Hermite value on segment i at x */
export function hermiteAt(xs: readonly number[], ys: readonly number[], mOut: readonly number[], mIn: readonly number[], i: number, x: number): number {
  const h = xs[i + 1] - xs[i];
  const t = h !== 0 ? (x - xs[i]) / h : 0;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i]
    + (t3 - 2 * t2 + t) * h * mOut[i]
    + (-2 * t3 + 3 * t2) * ys[i + 1]
    + (t3 - t2) * h * mIn[i + 1];
}

export const MAX_CURVE_NODES = 16;

/** Sorted, de-duplicated, clamped to 0..1, first at x = 0 and last at x = 1 */
export function normalizeCurveNodes(nodes: readonly CurveNode[] | undefined | null): CurveNode[] | null {
  if (!Array.isArray(nodes)) return null;
  const clean = nodes
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)), ...(p.corner ? { corner: true } : {}) }))
    .sort((a, b) => a.x - b.x);
  const out: CurveNode[] = [];
  for (const p of clean) {
    if (out.length && Math.abs(out[out.length - 1].x - p.x) < 1e-4) out[out.length - 1] = p;
    else out.push(p);
  }
  if (out.length < 2) return null;
  out[0] = { ...out[0], x: 0 };
  out[out.length - 1] = { ...out[out.length - 1], x: 1 };
  delete out[0].corner;
  delete out[out.length - 1].corner;
  if (out.length > MAX_CURVE_NODES) out.splice(MAX_CURVE_NODES - 1, out.length - MAX_CURVE_NODES);
  return out;
}

/** y for x on a curve through `nodes` (0..1, x ascending) */
export function evaluateCurveNodes(nodes: readonly CurveNode[], x: number): number {
  const n = nodes.length;
  const v = Math.max(0, Math.min(1, x));
  if (n === 0) return v;
  if (n === 1) return Math.max(0, Math.min(1, nodes[0].y));
  if (v <= nodes[0].x) return Math.max(0, Math.min(1, nodes[0].y));
  if (v >= nodes[n - 1].x) return Math.max(0, Math.min(1, nodes[n - 1].y));
  const xs = nodes.map((p) => p.x);
  const ys = nodes.map((p) => p.y);
  let i = 0;
  while (i < n - 2 && v > xs[i + 1]) i++;
  if (n === 2) {
    const h = xs[1] - xs[0] || 1;
    return Math.max(0, Math.min(1, ys[0] + ((v - xs[0]) / h) * (ys[1] - ys[0])));
  }
  const { mIn, mOut } = nodeCurveTangents(xs, ys, nodes.map((p) => Boolean(p.corner)));
  return Math.max(0, Math.min(1, hermiteAt(xs, ys, mOut, mIn, i, v)));
}
