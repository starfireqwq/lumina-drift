import type { TransformBox } from './transformProjection';

/**
 * 自由變形的智慧對齊與數值列: snap lines (canvas edges / centre / thirds and other visible layers'
 * edges and centres), the move snap itself, and the X / Y / W / H / angle edits and flips. All in
 * canvas pixels and pure, so the overlay only draws what these return.
 */

export interface SnapRect { x: number; y: number; w: number; h: number }
export type SnapKind = 'canvas' | 'center' | 'third' | 'layer';
export interface SnapLine { axis: 'x' | 'y'; value: number; kind: SnapKind }
export interface SnapLines { xs: SnapLine[]; ys: SnapLine[] }

export function buildSnapLines(canvasW: number, canvasH: number, rects: readonly SnapRect[] = []): SnapLines {
  const xs: SnapLine[] = [
    { axis: 'x', value: 0, kind: 'canvas' },
    { axis: 'x', value: canvasW, kind: 'canvas' },
    { axis: 'x', value: canvasW / 2, kind: 'center' },
    { axis: 'x', value: canvasW / 3, kind: 'third' },
    { axis: 'x', value: (canvasW * 2) / 3, kind: 'third' },
  ];
  const ys: SnapLine[] = [
    { axis: 'y', value: 0, kind: 'canvas' },
    { axis: 'y', value: canvasH, kind: 'canvas' },
    { axis: 'y', value: canvasH / 2, kind: 'center' },
    { axis: 'y', value: canvasH / 3, kind: 'third' },
    { axis: 'y', value: (canvasH * 2) / 3, kind: 'third' },
  ];
  for (const r of rects) {
    if (!(r.w > 0 && r.h > 0)) continue;
    xs.push({ axis: 'x', value: r.x, kind: 'layer' }, { axis: 'x', value: r.x + r.w / 2, kind: 'layer' }, { axis: 'x', value: r.x + r.w, kind: 'layer' });
    ys.push({ axis: 'y', value: r.y, kind: 'layer' }, { axis: 'y', value: r.y + r.h / 2, kind: 'layer' }, { axis: 'y', value: r.y + r.h, kind: 'layer' });
  }
  return { xs, ys };
}

/** The axis-aligned frame of the (possibly rotated / flipped) box */
export function boxAabb(box: TransformBox): SnapRect {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const c = Math.abs(Math.cos(box.rotation));
  const s = Math.abs(Math.sin(box.rotation));
  const w = Math.abs(box.width) * c + Math.abs(box.height) * s;
  const h = Math.abs(box.width) * s + Math.abs(box.height) * c;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

function nearest(cands: readonly number[], lines: readonly SnapLine[], threshold: number) {
  let best: { delta: number; value: number } | null = null;
  for (const line of lines) {
    for (const v of cands) {
      const d = line.value - v;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, value: line.value };
    }
  }
  return best;
}

/**
 * Pulls a moved box onto the closest line on each axis (its left / centre / right, top / middle /
 * bottom) within `threshold` canvas pixels, and returns the lines it now sits on for drawing.
 */
export function snapBoxMove(box: TransformBox, lines: SnapLines, threshold: number): { box: TransformBox; guides: SnapLine[] } {
  const a = boxAabb(box);
  const bx = nearest([a.x, a.x + a.w / 2, a.x + a.w], lines.xs, threshold);
  const by = nearest([a.y, a.y + a.h / 2, a.y + a.h], lines.ys, threshold);
  const dx = bx?.delta ?? 0;
  const dy = by?.delta ?? 0;
  const snapped = dx || dy ? { ...box, x: box.x + dx, y: box.y + dy } : box;
  const guides: SnapLine[] = [];
  const seen = new Set<string>();
  const after = boxAabb(snapped);
  const xVals = [after.x, after.x + after.w / 2, after.x + after.w];
  const yVals = [after.y, after.y + after.h / 2, after.y + after.h];
  const push = (l: SnapLine) => {
    const key = `${l.axis}:${Math.round(l.value * 100)}`;
    if (!seen.has(key)) { seen.add(key); guides.push(l); }
  };
  if (bx) for (const l of lines.xs) if (xVals.some((v) => Math.abs(v - l.value) < 0.01)) push(l);
  if (by) for (const l of lines.ys) if (yVals.some((v) => Math.abs(v - l.value) < 0.01)) push(l);
  return { box: snapped, guides };
}

export interface BoxNumbers { x: number; y: number; w: number; h: number; angle: number }

/** Left / top of the unrotated box, its size, and the angle in degrees within (-180, 180] */
export function boxToNumbers(box: TransformBox): BoxNumbers {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const w = Math.abs(box.width);
  const h = Math.abs(box.height);
  let deg = (box.rotation * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { x: r(cx - w / 2), y: r(cy - h / 2), w: r(w), h: r(h), angle: r(deg) };
}

/** One field typed in the bar; size and angle keep the centre, W / H follow each other when locked */
export function applyBoxNumber(box: TransformBox, field: keyof BoxNumbers, value: number, lockAspect = false): TransformBox {
  if (!Number.isFinite(value)) return box;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const sw = Math.sign(box.width) || 1;
  const sh = Math.sign(box.height) || 1;
  const aw = Math.abs(box.width) || 1;
  const ah = Math.abs(box.height) || 1;
  switch (field) {
    case 'x': return { ...box, x: value + aw / 2 - box.width / 2 };
    case 'y': return { ...box, y: value + ah / 2 - box.height / 2 };
    case 'w': {
      const nw = Math.max(1, Math.abs(value));
      const nh = lockAspect ? Math.max(1, (ah * nw) / aw) : ah;
      return { ...box, width: nw * sw, height: nh * sh, x: cx - (nw * sw) / 2, y: cy - (nh * sh) / 2 };
    }
    case 'h': {
      const nh = Math.max(1, Math.abs(value));
      const nw = lockAspect ? Math.max(1, (aw * nh) / ah) : aw;
      return { ...box, width: nw * sw, height: nh * sh, x: cx - (nw * sw) / 2, y: cy - (nh * sh) / 2 };
    }
    case 'angle': return { ...box, rotation: (value * Math.PI) / 180 };
    default: return box;
  }
}

/** Mirrors the box in its own axis, about its centre */
export function flipBox(box: TransformBox, axis: 'h' | 'v'): TransformBox {
  if (axis === 'h') {
    const cx = box.x + box.width / 2;
    return { ...box, width: -box.width, x: cx + box.width / 2, pivotX: 1 - (box.pivotX ?? 0.5) };
  }
  const cy = box.y + box.height / 2;
  return { ...box, height: -box.height, y: cy + box.height / 2, pivotY: 1 - (box.pivotY ?? 0.5) };
}
