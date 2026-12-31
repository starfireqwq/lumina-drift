import { evaluateEasing, type KeyframeEasing } from './keyframes';
import type { VectorAnchor, VectorStroke } from '../vector/vector-types';
import { computeStrokeBounds } from '../vector/vector-math';

/** A pose owns the timing of the segment leaving it. The source drawing is immutable. */
export interface VectorShapeKey {
  strokeId: string;
  frame: number;
  closed: boolean;
  anchors: VectorAnchor[];
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
}

export function shapeTrack(keys: readonly VectorShapeKey[] | undefined, strokeId: string) {
  return (keys ?? []).filter(k => k.strokeId === strokeId).sort((a, b) => a.frame - b.frame);
}

export function putShapeKey(keys: readonly VectorShapeKey[], key: VectorShapeKey) {
  return [...keys.filter(k => k.strokeId !== key.strokeId || k.frame !== key.frame), key]
    .sort((a, b) => a.frame - b.frame);
}

export function captureShape(keys: readonly VectorShapeKey[], stroke: VectorStroke, frame: number) {
  const existing = keys.find(k => k.strokeId === stroke.id && k.frame === frame);
  return putShapeKey(keys, {
    easing: 'linear', ...existing, strokeId: stroke.id, frame, closed: !!stroke.closed,
    anchors: stroke.anchors.map(a => ({ ...a })),
  });
}

export function compatibleShape(stroke: VectorStroke, key: VectorShapeKey) {
  return !stroke.holes?.length && key.closed === !!stroke.closed &&
    key.anchors?.length === stroke.anchors.length && key.anchors.every(a =>
      [a.x, a.y, a.width, a.pressure].every(Number.isFinite) &&
      [a.cp1x, a.cp1y, a.cp2x, a.cp2y].every(n => n == null || Number.isFinite(n)));
}

const smoothDir = (a: VectorAnchor) => {
  const x = (a.cp2x ?? a.x) - a.x, y = (a.cp2y ?? a.y) - a.y;
  const u = a.x - (a.cp1x ?? a.x), v = a.y - (a.cp1y ?? a.y);
  return x*u + y*v > 0 && Math.abs(x*v - y*u) <= 1e-5 * Math.hypot(x,y) * Math.hypot(u,v)
    ? Math.atan2(y,x) : null;
};

function between(a: VectorAnchor, b: VectorAnchor, t: number): VectorAnchor {
  const mix = (l: number, r: number) => l + (r-l)*t;
  const p: VectorAnchor = {
    x: mix(a.x,b.x), y: mix(a.y,b.y), width: Math.max(0,mix(a.width,b.width)),
    pressure: Math.max(0,Math.min(1,mix(a.pressure,b.pressure))),
  };
  const left = smoothDir(a), right = smoothDir(b);
  // Interpolate direction once and lengths separately so unequal handles remain collinear.
  const angle = left === null || right === null ? null
    : left + t * Math.atan2(Math.sin(right-left), Math.cos(right-left));
  for (const [x,y,sign] of [['cp1x','cp1y',-1],['cp2x','cp2y',1]] as const) {
    if (a[x] == null && b[x] == null) continue;
    const ax = (a[x] ?? a.x)-a.x, ay = (a[y] ?? a.y)-a.y;
    const bx = (b[x] ?? b.x)-b.x, by = (b[y] ?? b.y)-b.y;
    const len = sign * Math.max(0,mix(Math.hypot(ax,ay),Math.hypot(bx,by)));
    p[x] = p.x + (angle === null ? mix(ax,bx) : Math.cos(angle)*len);
    p[y] = p.y + (angle === null ? mix(ay,by) : Math.sin(angle)*len);
  }
  return p;
}

export function sampleShape(stroke: VectorStroke, keys: readonly VectorShapeKey[], frame: number): VectorStroke {
  let a: VectorShapeKey | undefined, b: VectorShapeKey | undefined;
  for (const k of keys) {
    if (k.strokeId !== stroke.id || !Number.isFinite(k.frame)) continue;
    if (k.frame <= frame) {
      if (!a || k.frame > a.frame) a = k;
    } else if (!b || k.frame < b.frame) b = k;
  }
  a ??= b;
  if (!a || !compatibleShape(stroke,a)) return stroke;
  let anchors = a.anchors;
  if (frame > a.frame && b && compatibleShape(stroke,b)) {
    const t = evaluateEasing((frame-a.frame)/(b.frame-a.frame), a.easing, a.bezier);
    if (Number.isFinite(t) && t !== 0) anchors = anchors.map((p,i) => between(p,b!.anchors[i],t));
  }
  return { ...stroke, anchors, bounds: computeStrokeBounds(anchors,stroke.baseWidth,stroke) };
}
