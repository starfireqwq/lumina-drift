import { useSyncExternalStore } from 'react';

/**
 * Lasso stabilization (防抖) for every lasso outline: lasso select, lasso fill, smart fill and
 * lasso erase. 0 = off, 100 = strongest. One setting for all of them, remembered on this device.
 */
export const LASSO_STABILIZER_STORAGE_KEY = 'atelier_lasso_stabilizer_v1';
export const DEFAULT_LASSO_STABILIZER = 30;

type Pt = { x: number; y: number };

const clampLevel = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : DEFAULT_LASSO_STABILIZER;

function load(): number {
  try {
    const raw = globalThis.localStorage?.getItem(LASSO_STABILIZER_STORAGE_KEY);
    return raw === null || raw === undefined ? DEFAULT_LASSO_STABILIZER : clampLevel(Number(raw));
  } catch {
    return DEFAULT_LASSO_STABILIZER;
  }
}

let level: number | null = null;
const listeners = new Set<() => void>();

export function getLassoStabilizer(): number {
  if (level === null) level = load();
  return level;
}

export function setLassoStabilizer(next: number): void {
  const v = clampLevel(next);
  if (v === getLassoStabilizer()) return;
  level = v;
  try {
    globalThis.localStorage?.setItem(LASSO_STABILIZER_STORAGE_KEY, String(v));
  } catch {
    // Kept for this session only
  }
  listeners.forEach((l) => l());
}

export function useLassoStabilizer(): number {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    getLassoStabilizer,
    getLassoStabilizer,
  );
}

const SPACING = 2;

/** Points every `spacing` px along the path, so the smoothing does not depend on the pointer's event rate. */
export function resamplePath(points: readonly Pt[], spacing = SPACING): Pt[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const out: Pt[] = [{ ...points[0] }];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 0) continue;
    let d = spacing - carry;
    while (d <= len) {
      const t = d / len;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      d += spacing;
    }
    carry = len - (d - spacing);
  }
  const last = points[points.length - 1];
  const tail = out[out.length - 1];
  if (tail.x !== last.x || tail.y !== last.y) out.push({ ...last });
  return out;
}

/**
 * Smooths a hand-drawn lasso path: resampled evenly, then averaged twice over a window that grows
 * with `strength` (0–100). The ends stay where the pen started and where it is now.
 */
export function stabilizeLassoPath(points: readonly Pt[], strength: number): Pt[] {
  const s = clampLevel(strength);
  if (s <= 0 || points.length < 3) return points.map((p) => ({ ...p }));
  const radius = Math.max(1, Math.round(s * 0.2));
  let pts = resamplePath(points);
  for (let pass = 0; pass < 2; pass++) {
    const n = pts.length;
    // Prefix sums keep each pass linear in the number of points
    const sx = new Float64Array(n + 1);
    const sy = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      sx[i + 1] = sx[i] + pts[i].x;
      sy[i + 1] = sy[i] + pts[i].y;
    }
    const next: Pt[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const k = Math.min(radius, i, n - 1 - i);
      const lo = i - k;
      const hi = i + k + 1;
      const c = hi - lo;
      next[i] = { x: (sx[hi] - sx[lo]) / c, y: (sy[hi] - sy[lo]) / c };
    }
    pts = next;
  }
  return pts;
}
