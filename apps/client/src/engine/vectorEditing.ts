import { computeStrokeBounds, sampleBezierSegment, VectorAnchor, VectorStroke, type VectorSimplifyStrength } from '@atelier/shared';

/**
 * Node-level vector editing (pen tool / direct selection), kept free of rendering so it is
 * easy to reason about. A "smooth" anchor has its two handles on one line through the anchor;
 * a "corner" anchor has independent (or collapsed) handles.
 */
export type HandleKind = 'anchor' | 'cp1' | 'cp2' | 'width';

export interface AnchorWidthHandle {
  strokeId: string;
  index: number;
  side: -1 | 1;
  x: number;
  y: number;
  nx: number;
  ny: number;
  anchorX: number;
  anchorY: number;
  width: number;
}

/**
 * Computes the two normal-direction local width drag handles for a selected anchor.
 */
export function anchorWidthHandles(stroke: VectorStroke, index: number, minHalfCanvasPx = 12): AnchorWidthHandle[] {
  const anchors = stroke.anchors;
  const a = anchors[index];
  if (!a || anchors.length < 2) return [];
  const prev = anchors[index - 1] ?? (stroke.closed ? anchors[anchors.length - 1] : a);
  const next = anchors[index + 1] ?? (stroke.closed ? anchors[0] : a);
  let tx = next.x - prev.x;
  let ty = next.y - prev.y;
  const len = Math.hypot(tx, ty);
  if (len < 1e-4) { tx = 1; ty = 0; } else { tx /= len; ty /= len; }
  const nx = -ty;
  const ny = tx;
  const half = Math.max(minHalfCanvasPx, a.width / 2);
  return ([-1, 1] as const).map((side) => ({
    strokeId: stroke.id,
    index,
    side,
    x: a.x + nx * side * half,
    y: a.y + ny * side * half,
    nx,
    ny,
    anchorX: a.x,
    anchorY: a.y,
    width: a.width,
  }));
}

export interface VectorHit {
  strokeId: string;
  index: number;
  handle: HandleKind;
}

export interface PenPoint {
  x: number;
  y: number;
  /** Outgoing handle; the incoming one mirrors it unless corner is set */
  hx?: number;
  hy?: number;
  corner?: boolean;
}

type Pt = { x: number; y: number };

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export const withBounds = (stroke: VectorStroke): VectorStroke => ({
  ...stroke,
  bounds: computeStrokeBounds(stroke.anchors, stroke.baseWidth, stroke),
});

const cp1Of = (a: VectorAnchor): Pt => ({ x: a.cp1x ?? a.x, y: a.cp1y ?? a.y });
const cp2Of = (a: VectorAnchor): Pt => ({ x: a.cp2x ?? a.x, y: a.cp2y ?? a.y });

/** True when the anchor's handles are collapsed or not on one straight line through it. */
export const isCornerAnchor = (a: VectorAnchor): boolean => {
  const c1 = cp1Of(a);
  const c2 = cp2Of(a);
  const l1 = dist(c1, a);
  const l2 = dist(c2, a);
  if (l1 < 0.5 || l2 < 0.5) return true;
  const cos = ((a.x - c1.x) * (c2.x - a.x) + (a.y - c1.y) * (c2.y - a.y)) / (l1 * l2);
  return cos < 0.985; // more than ~10° off a straight line
};

/**
 * The handles on show: both of the selected anchor and the two facing it from its neighbours, i.e.
 * everything that bends the line on either side of it. Handles shorter than `minLength` are put
 * that far out, so they never hide under their anchor.
 */
export const shownHandles = (stroke: VectorStroke, index: number, minLength = 0): Array<Pt & { index: number; handle: 'cp1' | 'cp2' }> => {
  const out: Array<Pt & { index: number; handle: 'cp1' | 'cp2' }> = [];
  const add = (i: number, handle: 'cp1' | 'cp2') => {
    const a = stroke.anchors[i];
    // The ends have nothing to bend on their far side
    if (!a || (handle === 'cp1' ? i === 0 : i === stroke.anchors.length - 1)) return;
    const c = handle === 'cp1' ? cp1Of(a) : cp2Of(a);
    const l = dist(c, a);
    if (l < 0.5) return;
    const k = Math.max(1, minLength / l);
    out.push({ x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k, index: i, handle });
  };
  if (index < 0) return out;
  add(index - 1, 'cp2');
  add(index + 1, 'cp1');
  add(index, 'cp1');
  add(index, 'cp2');
  return out;
};

/** The shown handles, then every anchor: whichever is nearest. */
export const hitTestNodes = (
  strokes: VectorStroke[],
  p: Pt,
  radius: number,
  selectedId: string | null,
  selectedIndex = -1,
  minHandle = 0,
): VectorHit | null => {
  const selected = strokes.find((s) => s.id === selectedId);
  let best: VectorHit | null = null;
  let bestD = radius;
  if (selected) {
    for (const h of shownHandles(selected, selectedIndex, minHandle)) {
      const d = dist(h, p);
      if (d > bestD) continue;
      bestD = d;
      best = { strokeId: selected.id, index: h.index, handle: h.handle };
    }
    // Clearly on the handle: an anchor of a crowded line next to it does not take the tap
    if (best) bestD = Math.min(bestD, radius * 0.5);
  }
  for (const s of strokes) {
    s.anchors.forEach((a, i) => {
      const d = dist(a, p);
      if (d <= bestD) {
        bestD = d;
        best = { strokeId: s.id, index: i, handle: 'anchor' };
      }
    });
  }
  return best;
};

const mapAnchor = (stroke: VectorStroke, index: number, fn: (a: VectorAnchor) => VectorAnchor): VectorStroke =>
  withBounds({ ...stroke, anchors: stroke.anchors.map((a, i) => (i === index ? fn(a) : a)) });

/** Moves an anchor together with its handles. */
export const moveAnchor = (stroke: VectorStroke, index: number, to: Pt): VectorStroke =>
  mapAnchor(stroke, index, (a) => {
    const dx = to.x - a.x;
    const dy = to.y - a.y;
    return {
      ...a,
      x: to.x,
      y: to.y,
      cp1x: a.cp1x !== undefined ? a.cp1x + dx : undefined,
      cp1y: a.cp1y !== undefined ? a.cp1y + dy : undefined,
      cp2x: a.cp2x !== undefined ? a.cp2x + dx : undefined,
      cp2y: a.cp2y !== undefined ? a.cp2y + dy : undefined,
    };
  });

/**
 * Moves one handle. On a smooth anchor the opposite handle turns with it (keeping its own
 * length) unless `breakTangent` (Alt) is held, which turns the anchor into a corner.
 */
export const moveHandle = (stroke: VectorStroke, index: number, handle: 'cp1' | 'cp2', to: Pt, breakTangent: boolean): VectorStroke =>
  mapAnchor(stroke, index, (a) => {
    const smooth = !isCornerAnchor(a) && !breakTangent;
    const next: VectorAnchor = { ...a };
    if (handle === 'cp1') {
      next.cp1x = to.x;
      next.cp1y = to.y;
    } else {
      next.cp2x = to.x;
      next.cp2y = to.y;
    }
    if (smooth) {
      const other = handle === 'cp1' ? cp2Of(a) : cp1Of(a);
      const len = dist(other, a);
      const d = dist(to, a);
      if (d > 0.01 && len > 0.01) {
        const ox = a.x - ((to.x - a.x) / d) * len;
        const oy = a.y - ((to.y - a.y) / d) * len;
        if (handle === 'cp1') {
          next.cp2x = ox;
          next.cp2y = oy;
        } else {
          next.cp1x = ox;
          next.cp1y = oy;
        }
      }
    }
    return next;
  });

/** Where on the stroke p is: the segment, how far along it (0..1) and the distance */
export const nearestOnStroke = (stroke: VectorStroke, p: Pt): { seg: number; t: number; distance: number } => {
  let best = { seg: 0, t: 0, distance: Infinity };
  for (let i = 0; i < stroke.anchors.length - 1; i++) {
    const a = stroke.anchors[i];
    const b = stroke.anchors[i + 1];
    const line = sampleBezierSegment(a, cp2Of(a), cp1Of(b), b, 24);
    for (let k = 0; k < line.length - 1; k++) {
      const q = line[k];
      const dx = line[k + 1].x - q.x;
      const dy = line[k + 1].y - q.y;
      const l2 = dx * dx + dy * dy;
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / l2)) : 0;
      const d = Math.hypot(p.x - q.x - u * dx, p.y - q.y - u * dy);
      if (d < best.distance) best = { seg: i, t: (k + u) / (line.length - 1), distance: d };
    }
  }
  return best;
};

/** Drags the line itself: segment `seg` bends so the point at t moves by (dx, dy). Smooth joins stay smooth. */
export const bendSegment = (stroke: VectorStroke, seg: number, t: number, dx: number, dy: number): VectorStroke => {
  const a = stroke.anchors[seg];
  const b = stroke.anchors[seg + 1];
  if (!a || !b) return stroke;
  // Near an anchor the handles would have to fly off to follow the pointer
  const u = Math.max(0.2, Math.min(0.8, t));
  const w1 = 1 - u;
  const w2 = u;
  const k = 1 / (3 * (1 - u) * (1 - u) * u * w1 + 3 * (1 - u) * u * u * w2);
  const c1 = cp2Of(a);
  const c2 = cp1Of(b);
  const bent = moveHandle(stroke, seg, 'cp2', { x: c1.x + dx * k * w1, y: c1.y + dy * k * w1 }, false);
  return moveHandle(bent, seg + 1, 'cp1', { x: c2.x + dx * k * w2, y: c2.y + dy * k * w2 }, false);
};

/** A closed line repeats its first anchor at the end: after one of the two moved, the other follows */
export const keepClosed = (before: VectorStroke, after: VectorStroke, index: number): VectorStroke => {
  const last = before.anchors.length - 1;
  if (last < 2 || (index !== 0 && index !== last) || after.anchors.length !== before.anchors.length) return after;
  if (!before.closed || dist(before.anchors[0], before.anchors[last]) > 0.01) return after;
  const moved = after.anchors[index];
  const other = index === 0 ? last : 0;
  return mapAnchor(after, other, (a) => {
    const dx = moved.x - a.x;
    const dy = moved.y - a.y;
    return {
      ...a, x: moved.x, y: moved.y,
      cp1x: a.cp1x !== undefined ? a.cp1x + dx : undefined, cp1y: a.cp1y !== undefined ? a.cp1y + dy : undefined,
      cp2x: a.cp2x !== undefined ? a.cp2x + dx : undefined, cp2y: a.cp2y !== undefined ? a.cp2y + dy : undefined,
    };
  });
};

const sameAnchor = (a: VectorAnchor, b: VectorAnchor) => a === b || (a.x === b.x && a.y === b.y && a.width === b.width
  && a.cp1x === b.cp1x && a.cp1y === b.cp1y && a.cp2x === b.cp2x && a.cp2y === b.cp2y);

/** The part of each version that differs (whole strokes when the look changed), null when nothing does */
export const changedParts = (before: VectorStroke, after: VectorStroke): [VectorStroke, VectorStroke] | null => {
  if (before.color !== after.color || before.opacity !== after.opacity) return [before, after];
  const a = before.anchors;
  const b = after.anchors;
  const n = Math.min(a.length, b.length);
  let head = 0;
  while (head < n && sameAnchor(a[head], b[head])) head++;
  if (head === a.length && head === b.length) return null;
  let tail = 0;
  while (tail < n - head && sameAnchor(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
  // One anchor further on each side: its segment to the changed one is different too
  const cut = (s: VectorStroke) => withBounds({ ...s, anchors: s.anchors.slice(Math.max(0, head - 1), s.anchors.length - Math.max(0, tail - 1)) });
  return [cut(before), cut(after)];
};

/** Every anchor at the stroke's own width: a line drawn with pressure becomes even */
export const evenWidth = (stroke: VectorStroke): VectorStroke =>
  stroke.anchors.every((a) => a.width === stroke.baseWidth) ? stroke
    : withBounds({ ...stroke, anchors: stroke.anchors.map((a) => ({ ...a, width: stroke.baseWidth, pressure: 1 })) });

/** What a drag shows (guide lines, the selection box); only the overlay follows it, not the whole workspace */
export const createPreviewStore = <T>() => {
  let value: T | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T | null) => {
      if (next === value) return;
      value = next;
      listeners.forEach((cb) => cb());
    },
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  };
};
export interface VectorPreviewStore<T> { get: () => T | null; set: (next: T | null) => void; subscribe: (cb: () => void) => () => void }

/** A selection box: two opposite corners in canvas coordinates, upright on the screen */
export interface VectorBox { from: Pt; to: Pt }

/** Corner -> smooth handles along the neighbours' direction; smooth -> collapsed (sharp) corner. */
export const toggleCorner = (stroke: VectorStroke, index: number): VectorStroke => {
  const a = stroke.anchors[index];
  if (!a) return stroke;
  if (!isCornerAnchor(a)) {
    return mapAnchor(stroke, index, (x) => ({ ...x, cp1x: x.x, cp1y: x.y, cp2x: x.x, cp2y: x.y }));
  }
  const prev = stroke.anchors[index - 1] ?? a;
  const next = stroke.anchors[index + 1] ?? a;
  let dx = next.x - prev.x;
  let dy = next.y - prev.y;
  const d = Math.hypot(dx, dy) || 1;
  dx /= d;
  dy /= d;
  const l1 = dist(prev, a) / 3;
  const l2 = dist(a, next) / 3;
  return mapAnchor(stroke, index, (x) => ({ ...x, cp1x: x.x - dx * l1, cp1y: x.y - dy * l1, cp2x: x.x + dx * l2, cp2y: x.y + dy * l2 }));
};

/** Removes one anchor; returns null when fewer than two remain (the stroke should be deleted). */
/** One picked control point. `of` is how many the line had then: a line that lost or won points since has other indexes */
export interface VectorPoint { strokeId: string; index: number; of: number }

export const samePoint = (a: VectorPoint, b: VectorPoint) => a.strokeId === b.strokeId && a.index === b.index;

/** The picked points that still exist */
export const pointsLeft = (strokes: readonly VectorStroke[], points: readonly VectorPoint[]): VectorPoint[] => {
  if (points.length === 0) return [];
  const count = new Map(strokes.map((s) => [s.id, s.anchors.length]));
  return points.filter((p) => count.get(p.strokeId) === p.of);
};

/** Picked indexes line by line, in the order of `strokes` */
export const pointsByStroke = (strokes: readonly VectorStroke[], points: readonly VectorPoint[]): Array<{ stroke: VectorStroke; indexes: Set<number> }> => {
  const by = new Map<string, Set<number>>();
  for (const p of points) (by.get(p.strokeId) ?? by.set(p.strokeId, new Set()).get(p.strokeId)!).add(p.index);
  return strokes.filter((s) => by.has(s.id)).map((stroke) => ({ stroke, indexes: by.get(stroke.id)! }));
};

export const pointsInBox = (strokes: readonly VectorStroke[], box: VectorBox, toScreen: (x: number, y: number) => Pt): VectorPoint[] => {
  const a = toScreen(box.from.x, box.from.y);
  const b = toScreen(box.to.x, box.to.y);
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  return strokes.flatMap((s) => s.anchors.flatMap((anchor, index) => {
    const p = toScreen(anchor.x, anchor.y);
    return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 ? [{ strokeId: s.id, index, of: s.anchors.length }] : [];
  }));
};

const isRing = (s: VectorStroke) => Boolean(s.closed) && s.anchors.length > 2 && dist(s.anchors[0], s.anchors[s.anchors.length - 1]) <= 0.01;

/** Moves several points by the same distance; the two ends of a closed line stay together */
export const movePoints = (stroke: VectorStroke, indexes: ReadonlySet<number>, dx: number, dy: number): VectorStroke => {
  const last = stroke.anchors.length - 1;
  const ends = isRing(stroke) && (indexes.has(0) || indexes.has(last));
  const by = (v: number | undefined, d: number) => (v === undefined ? undefined : v + d);
  return withBounds({
    ...stroke,
    anchors: stroke.anchors.map((a, i) => (indexes.has(i) || (ends && (i === 0 || i === last))
      ? { ...a, x: a.x + dx, y: a.y + dy, cp1x: by(a.cp1x, dx), cp1y: by(a.cp1y, dy), cp2x: by(a.cp2x, dx), cp2y: by(a.cp2y, dy) }
      : a)),
  });
};

/** Takes points out of a line; null when too little is left to draw. A closed line stays closed. */
export const deletePoints = (stroke: VectorStroke, indexes: ReadonlySet<number>): VectorStroke | null => {
  const last = stroke.anchors.length - 1;
  const ring = isRing(stroke);
  const gone = (i: number) => indexes.has(i) || (ring && i === 0 && indexes.has(last));
  const left = (ring ? stroke.anchors.slice(0, last) : stroke.anchors).filter((_, i) => !gone(i));
  if (left.length < 2) return null;
  return withBounds({ ...stroke, anchors: ring ? [...left, { ...left[0] }] : left });
};

/**
 * Pen points -> bezier anchors. Pen mode uses the dragged handles (mirrored in, unless corner);
 * curve mode derives handles from the neighbours (Catmull-Rom), so clicks join smoothly.
 */
export const penPointsToAnchors = (points: PenPoint[], mode: 'pen' | 'curve', width: number, closed: boolean): VectorAnchor[] => {
  const pts = closed && points.length > 2 ? [...points, points[0]] : points;
  return pts.map((p, i) => {
    const anchor: VectorAnchor = { x: p.x, y: p.y, pressure: 1, width };
    if (mode === 'pen') {
      if (p.hx !== undefined && p.hy !== undefined && !p.corner) {
        anchor.cp2x = p.hx;
        anchor.cp2y = p.hy;
        anchor.cp1x = 2 * p.x - p.hx;
        anchor.cp1y = 2 * p.y - p.hy;
      } else {
        anchor.cp1x = anchor.cp2x = p.x;
        anchor.cp1y = anchor.cp2y = p.y;
      }
      return anchor;
    }
    const prev = pts[i - 1] ?? (closed ? pts[pts.length - 2] : undefined);
    const next = pts[i + 1] ?? (closed ? pts[1] : undefined);
    if (p.corner || !prev || !next) {
      anchor.cp1x = anchor.cp2x = p.x;
      anchor.cp1y = anchor.cp2y = p.y;
      return anchor;
    }
    const tx = (next.x - prev.x) / 6;
    const ty = (next.y - prev.y) / 6;
    anchor.cp1x = p.x - tx;
    anchor.cp1y = p.y - ty;
    anchor.cp2x = p.x + tx;
    anchor.cp2y = p.y + ty;
    return anchor;
  });
};

export const buildPenStroke = (
  layerId: string,
  points: PenPoint[],
  mode: 'pen' | 'curve',
  props: { color: string; width: number; opacity: number },
  closed: boolean,
): VectorStroke | null => {
  if (points.length < 2) return null;
  return withBounds({
    id: `vec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    layerId,
    color: props.color,
    opacity: props.opacity,
    baseWidth: props.width,
    anchors: penPointsToAnchors(points, mode, props.width, closed),
    bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    closed,
    createdAt: Date.now(),
  });
};

// ── Simplify / Connect lines settings (線條簡化・自動接線) — this painter's own, on this device ──────

export interface VectorCleanupSettings {
  strength: VectorSimplifyStrength;
  /** Join a newly drawn line to an end it finishes near */
  autoConnect: boolean;
  /** Ends this close (canvas px) are joined */
  connectTolerance: number;
  /** The vector pen's line gets thicker and thinner with pressure */
  pressure: boolean;
  /** How many anchors a freshly drawn line gets */
  points: VectorPointDensity;
}

export type VectorPointDensity = 'few' | 'normal' | 'many';

export const VECTOR_CLEANUP_KEY = 'atelier_vector_cleanup_v1';
export const VECTOR_CONNECT_TOLERANCE = { min: 2, max: 40, default: 8 } as const;
export const DEFAULT_VECTOR_CLEANUP: VectorCleanupSettings = { strength: 'medium', autoConnect: false, connectTolerance: VECTOR_CONNECT_TOLERANCE.default, pressure: true, points: 'normal' };

export function cleanVectorCleanup(v: unknown): VectorCleanupSettings {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const strength = o.strength === 'low' || o.strength === 'high' || o.strength === 'medium' ? o.strength : DEFAULT_VECTOR_CLEANUP.strength;
  const tol = Number(o.connectTolerance);
  return {
    strength,
    autoConnect: Boolean(o.autoConnect),
    connectTolerance: Number.isFinite(tol)
      ? Math.max(VECTOR_CONNECT_TOLERANCE.min, Math.min(VECTOR_CONNECT_TOLERANCE.max, Math.round(tol)))
      : DEFAULT_VECTOR_CLEANUP.connectTolerance,
    pressure: o.pressure !== false,
    points: o.points === 'few' || o.points === 'many' ? o.points : DEFAULT_VECTOR_CLEANUP.points,
  };
}

let cleanupCache: VectorCleanupSettings | null = null;
const cleanupListeners = new Set<() => void>();

export function getVectorCleanup(): VectorCleanupSettings {
  if (cleanupCache) return cleanupCache;
  try {
    cleanupCache = cleanVectorCleanup(JSON.parse(globalThis.localStorage?.getItem(VECTOR_CLEANUP_KEY) || 'null'));
  } catch {
    cleanupCache = { ...DEFAULT_VECTOR_CLEANUP };
  }
  return cleanupCache;
}

export function setVectorCleanup(patch: Partial<VectorCleanupSettings>): VectorCleanupSettings {
  cleanupCache = cleanVectorCleanup({ ...getVectorCleanup(), ...patch });
  try {
    globalThis.localStorage?.setItem(VECTOR_CLEANUP_KEY, JSON.stringify(cleanupCache));
  } catch {
    // storage blocked: kept for this session
  }
  for (const cb of [...cleanupListeners]) cb();
  return cleanupCache;
}

export function subscribeVectorCleanup(cb: () => void): () => void {
  cleanupListeners.add(cb);
  return () => cleanupListeners.delete(cb);
}

/** A new line id in the app's own format (a joined or simplified line is a new line) */
export const newVectorStrokeId = () => `vec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

/** Strokes whose control-point boxes overlap the target's: only those can cross it. */
export function overlappingStrokes(target: VectorStroke, candidates: readonly VectorStroke[]): VectorStroke[] {
  const a = computeStrokeBounds(target.anchors, target.baseWidth);
  return candidates.filter((other) => {
    if (other.id === target.id) return false;
    const b = computeStrokeBounds(other.anchors, other.baseWidth);
    return b.minX <= a.maxX && b.maxX >= a.minX && b.minY <= a.maxY && b.maxY >= a.minY;
  });
}
