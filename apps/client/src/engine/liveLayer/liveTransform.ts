/**
 * Non-destructive transform (第四批 無損變形): a list of steps applied to the untouched
 * 「（原圖）」 layer. Consecutive affine steps are merged, so scaling down and back up ten times
 * still samples the original once (and an identity is an exact copy).
 */
import { LIVE_TRANSFORM_MAX_STEPS, type LiveAffine, type LiveTransformStep, type ResampleKind } from '@atelier/shared';
import { resampleToCanvas, resampleTriangles } from '../resample';

export const IDENTITY_AFFINE: LiveAffine = [1, 0, 0, 1, 0, 0];

/** `outer` after `inner`: x → outer(inner(x)) */
export function multiplyAffine(outer: LiveAffine, inner: LiveAffine): LiveAffine {
  const [a2, b2, c2, d2, e2, f2] = outer;
  const [a1, b1, c1, d1, e1, f1] = inner;
  return [
    a2 * a1 + c2 * b1,
    b2 * a1 + d2 * b1,
    a2 * c1 + c2 * d1,
    b2 * c1 + d2 * d1,
    a2 * e1 + c2 * f1 + e2,
    b2 * e1 + d2 * f1 + f2,
  ];
}

export function invertAffine(m: LiveAffine): LiveAffine | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function applyAffine(m: LiveAffine, x: number, y: number) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

/** Snaps float noise (1e-9) so a scale undone by its inverse is exactly the identity */
export function cleanAffine(m: LiveAffine): LiveAffine {
  return m.map((v, i) => {
    const r = Math.round(v);
    const eps = i < 4 ? 1e-9 : 1e-6;
    return Math.abs(v - r) < eps ? r : v;
  }) as LiveAffine;
}

export function isIdentityAffine(m: LiveAffine, eps = 1e-9): boolean {
  return near(m[0], 1, eps) && near(m[1], 0, eps) && near(m[2], 0, eps) && near(m[3], 1, eps) && near(m[4], 0, 1e-6) && near(m[5], 0, 1e-6);
}

/** A move by whole pixels, else null */
export function integerTranslation(m: LiveAffine): { x: number; y: number } | null {
  if (!near(m[0], 1, 1e-9) || !near(m[1], 0, 1e-9) || !near(m[2], 0, 1e-9) || !near(m[3], 1, 1e-9)) return null;
  const x = Math.round(m[4]);
  const y = Math.round(m[5]);
  return near(m[4], x, 1e-6) && near(m[5], y, 1e-6) ? { x, y } : null;
}

export function translation(x: number, y: number): LiveAffine {
  return [1, 0, 0, 1, x, y];
}

/** Steps with `step` added last (affines merged, identities dropped); null past the step limit */
export function appendStep(steps: readonly LiveTransformStep[], step: LiveTransformStep): LiveTransformStep[] | null {
  const next = [...steps];
  const last = next[next.length - 1];
  if (step.kind === 'affine' && last?.kind === 'affine') {
    next[next.length - 1] = { kind: 'affine', matrix: cleanAffine(multiplyAffine(step.matrix, last.matrix)) };
  } else next.push(step.kind === 'affine' ? { kind: 'affine', matrix: cleanAffine(step.matrix) } : step);
  const tail = next[next.length - 1];
  if (tail?.kind === 'affine' && isIdentityAffine(tail.matrix)) next.pop();
  return next.length > LIVE_TRANSFORM_MAX_STEPS ? null : next;
}

/** The steps as one whole-pixel move (an exact copy), else null */
export function stepsAsTranslation(steps: readonly LiveTransformStep[]): { x: number; y: number } | null {
  if (!steps.length) return { x: 0, y: 0 };
  if (steps.length === 1 && steps[0].kind === 'affine') return integerTranslation(steps[0].matrix);
  return null;
}

export type Rect = { x: number; y: number; w: number; h: number };

function boundsOf(points: ReadonlyArray<{ x: number; y: number }>): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Where a rect of content ends up after one step (bounding box) */
export function stepBounds(step: LiveTransformStep, r: Rect): Rect {
  if (step.kind === 'affine') {
    const m = step.matrix;
    return boundsOf([applyAffine(m, r.x, r.y), applyAffine(m, r.x + r.w, r.y), applyAffine(m, r.x, r.y + r.h), applyAffine(m, r.x + r.w, r.y + r.h)]);
  }
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < step.points.length; i += 2) pts.push({ x: step.points[i], y: step.points[i + 1] });
  return boundsOf(pts);
}

export function stepsBounds(steps: readonly LiveTransformStep[], r: Rect): Rect {
  return steps.reduce((acc, step) => stepBounds(step, acc), r);
}

type WarpStep = Extract<LiveTransformStep, { kind: 'warp' }>;

/**
 * A point inside warp cell (row, col) at cell parameters (s, t) ∈ [0,1]²: where it lands on the
 * canvas and which (u, v) of the step's source bounds it shows. Same model as the mesh / perspective
 * editor: positions bilinear (mesh) or projective (perspective), uv always bilinear.
 */
export function warpCellPoint(step: WarpStep, row: number, col: number, s: number, t: number) {
  const g = step.grid;
  const node = (r: number, c: number) => {
    const i = (r * g + c) * 2;
    return { x: step.points[i], y: step.points[i + 1], u: step.uv[i], v: step.uv[i + 1] };
  };
  const n00 = node(row, col);
  const n10 = node(row, col + 1);
  const n01 = node(row + 1, col);
  const n11 = node(row + 1, col + 1);
  const u = n00.u * (1 - s) * (1 - t) + n10.u * s * (1 - t) + n01.u * (1 - s) * t + n11.u * s * t;
  const v = n00.v * (1 - s) * (1 - t) + n10.v * s * (1 - t) + n01.v * (1 - s) * t + n11.v * s * t;
  if (step.mode === 'perspective') {
    const ax = n10.x - n11.x, ay = n10.y - n11.y;
    const bx = n01.x - n11.x, by = n01.y - n11.y;
    const cx = n00.x - n10.x - n01.x + n11.x, cy = n00.y - n10.y - n01.y + n11.y;
    const den = ax * by - ay * bx;
    if (Math.abs(den) > 1e-7) {
      const gg = (cx * by - cy * bx) / den;
      const hh = (ax * cy - ay * cx) / den;
      const w = 1 + gg * s + hh * t;
      return {
        x: (n00.x + (n10.x * (1 + gg) - n00.x) * s + (n01.x * (1 + hh) - n00.x) * t) / w,
        y: (n00.y + (n10.y * (1 + gg) - n00.y) * s + (n01.y * (1 + hh) - n00.y) * t) / w,
        u,
        v,
      };
    }
  }
  return {
    x: n00.x * (1 - s) * (1 - t) + n10.x * s * (1 - t) + n01.x * (1 - s) * t + n11.x * s * t,
    y: n00.y * (1 - s) * (1 - t) + n10.y * s * (1 - t) + n01.y * (1 - s) * t + n11.y * s * t,
    u,
    v,
  };
}

/** Affine map taking source triangle (s0, s1, s2) onto destination (d0, d1, d2), or null if degenerate */
export function triangleAffine(
  s0: { x: number; y: number }, s1: { x: number; y: number }, s2: { x: number; y: number },
  d0: { x: number; y: number }, d1: { x: number; y: number }, d2: { x: number; y: number },
): LiveAffine | null {
  const det = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
  if (Math.abs(det) < 1e-9) return null;
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / det;
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / det;
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / det;
  const d = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / det;
  return [a, b, c, d, d0.x - a * s0.x - c * s0.y, d0.y - b * s0.x - d * s0.y];
}

// ---- Drawing (browser) -------------------------------------------------------------------------

export interface PlacedImage {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
}

const MAX_SIDE = 16384;
const MAX_PIXELS = 96 * 1024 * 1024;

function clipRect(r: Rect, clip: Rect): Rect | null {
  const x0 = Math.max(Math.floor(r.x), clip.x);
  const y0 = Math.max(Math.floor(r.y), clip.y);
  const x1 = Math.min(Math.ceil(r.x + r.w), clip.x + clip.w);
  const y1 = Math.min(Math.ceil(r.y + r.h), clip.y + clip.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function drawAffine(input: PlacedImage, m: LiveAffine, clip: Rect, kind?: ResampleKind): PlacedImage | null {
  const r = clipRect(stepBounds({ kind: 'affine', matrix: m }, { x: input.x, y: input.y, w: input.canvas.width, h: input.canvas.height }), clip);
  if (!r || r.w > MAX_SIDE || r.h > MAX_SIDE || r.w * r.h > MAX_PIXELS) return null;
  const sampled = kind && resampleToCanvas(input.canvas, multiplyAffine(m, translation(input.x, input.y)), r, kind);
  if (sampled) return { canvas: sampled, x: r.x, y: r.y };
  const out = makeCanvas(r.w, r.h);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = kind !== 'nearest';
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4] - r.x, m[5] - r.y);
  ctx.drawImage(input.canvas, input.x, input.y);
  return { canvas: out, x: r.x, y: r.y };
}

/**
 * The grid as triangles for resampleTriangles: x, y from `origin` on the canvas, then source pixels.
 * `toSource` turns a (u, v) of the step's bounds into pixels of the picture that is drawn.
 */
export function warpVertices(step: WarpStep, origin: { x: number; y: number }, toSource: (u: number, v: number) => { x: number; y: number }): Float32Array {
  const cells = step.grid - 1;
  // Small enough that straight pieces are not seen, on a grid of any density
  const sub = Math.max(step.mode === 'mesh' ? 8 : 16, Math.ceil(64 / cells));
  const out = new Float32Array(cells * cells * sub * sub * 6 * 4);
  let i = 0;
  const put = (p: ReturnType<typeof warpCellPoint>) => {
    const s = toSource(p.u, p.v);
    out[i++] = p.x - origin.x;
    out[i++] = p.y - origin.y;
    out[i++] = s.x;
    out[i++] = s.y;
  };
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      for (let y = 0; y < sub; y++) {
        for (let x = 0; x < sub; x++) {
          const p00 = warpCellPoint(step, row, col, x / sub, y / sub);
          const p10 = warpCellPoint(step, row, col, (x + 1) / sub, y / sub);
          const p01 = warpCellPoint(step, row, col, x / sub, (y + 1) / sub);
          const p11 = warpCellPoint(step, row, col, (x + 1) / sub, (y + 1) / sub);
          put(p00); put(p10); put(p11);
          put(p00); put(p11); put(p01);
        }
      }
    }
  }
  return out;
}

function drawWarp(input: PlacedImage, step: WarpStep, clip: Rect, kind?: ResampleKind): PlacedImage | null {
  const r = clipRect(stepBounds(step, { x: 0, y: 0, w: 0, h: 0 }), clip);
  if (!r || r.w > MAX_SIDE || r.h > MAX_SIDE || r.w * r.h > MAX_PIXELS) return null;
  const sampled = kind && resampleTriangles(input.canvas, warpVertices(step, r, (u, v) => ({
    x: step.bounds.x + u * step.bounds.width - input.x, y: step.bounds.y + v * step.bounds.height - input.y,
  })), r.w, r.h, kind);
  if (sampled) return { canvas: sampled, x: r.x, y: r.y };
  const out = makeCanvas(r.w, r.h);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = kind !== 'nearest';
  const sub = step.mode === 'mesh' ? 4 : 12;
  const g = step.grid;
  // uv → pixel of the input canvas
  const srcPt = (u: number, v: number) => ({
    x: step.bounds.x + u * step.bounds.width - input.x,
    y: step.bounds.y + v * step.bounds.height - input.y,
  });
  const tri = (
    p0: ReturnType<typeof warpCellPoint>, p1: ReturnType<typeof warpCellPoint>, p2: ReturnType<typeof warpCellPoint>,
  ) => {
    const d0 = { x: p0.x - r.x, y: p0.y - r.y };
    const d1 = { x: p1.x - r.x, y: p1.y - r.y };
    const d2 = { x: p2.x - r.x, y: p2.y - r.y };
    const m = triangleAffine(srcPt(p0.u, p0.v), srcPt(p1.u, p1.v), srcPt(p2.u, p2.v), d0, d1, d2);
    if (!m) return;
    // Grow the clip a little so neighbouring triangles leave no hairline seams
    const cx = (d0.x + d1.x + d2.x) / 3;
    const cy = (d0.y + d1.y + d2.y) / 3;
    const grow = (p: { x: number; y: number }) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / len) * 0.6, y: p.y + (dy / len) * 0.6 };
    };
    const [g0, g1, g2] = [grow(d0), grow(d1), grow(d2)];
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g0.x, g0.y);
    ctx.lineTo(g1.x, g1.y);
    ctx.lineTo(g2.x, g2.y);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.drawImage(input.canvas, 0, 0);
    ctx.restore();
  };
  for (let row = 0; row < g - 1; row++) {
    for (let col = 0; col < g - 1; col++) {
      for (let j = 0; j < sub; j++) {
        for (let i = 0; i < sub; i++) {
          const p00 = warpCellPoint(step, row, col, i / sub, j / sub);
          const p10 = warpCellPoint(step, row, col, (i + 1) / sub, j / sub);
          const p01 = warpCellPoint(step, row, col, i / sub, (j + 1) / sub);
          const p11 = warpCellPoint(step, row, col, (i + 1) / sub, (j + 1) / sub);
          tri(p00, p10, p11);
          tri(p00, p11, p01);
        }
      }
    }
  }
  return { canvas: out, x: r.x, y: r.y };
}

/**
 * Draws `input` through the steps. Steps in between may reach a little past the canvas (so a later
 * step can bring it back); the result is clipped to `canvas`.
 */
export function renderTransformSteps(input: PlacedImage, steps: readonly LiveTransformStep[], canvas: Rect, kind?: ResampleKind): PlacedImage | null {
  const margin = { x: canvas.x - canvas.w / 4, y: canvas.y - canvas.h / 4, w: canvas.w * 1.5, h: canvas.h * 1.5 };
  let current: PlacedImage | null = input;
  steps.forEach((step, i) => {
    if (!current) return;
    const clip = i === steps.length - 1 ? canvas : margin;
    const next: PlacedImage | null = step.kind === 'affine' ? drawAffine(current, step.matrix, clip, kind) : drawWarp(current, step, clip, kind);
    if (current !== input) current.canvas.width = current.canvas.height = 0;
    current = next;
  });
  return current;
}
