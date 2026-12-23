/**
 * The spacing chart of two key drawings: where on the way from one to the other each in-between is drawn.
 * It is kept on the first key's cel (`meta.cel.spacing`); the in-betweens after it take the stops in order.
 */
export const MAX_INBETWEENS = 24;
/** Two stops are never closer than this, nor closer to a key */
export const MIN_STOP_GAP = 0.01;

export interface SpacingPoint { x: number; y: number }

/** Two places that are the same part: x, y on the first key and x, y on the second (自動產生中割) */
export type TweenPin = [number, number, number, number];
export const MAX_TWEEN_PINS = 40;

export interface CelSpacing {
  /** Rising positions between the keys: 0 is the first key, 1 the second */
  stops: number[];
  /** Frames each drawing stays; none: the keys stay on their frames and the time between is shared out */
  hold?: number;
  /** The way a point travels, on the canvas: start, the point the arc passes halfway, end */
  path?: [SpacingPoint, SpacingPoint, SpacingPoint];
  pins?: TweenPin[];
}

/** slowOut leaves the first key slowly, slowIn arrives slowly at the second */
export type SpacingEase = 'even' | 'slowIn' | 'slowOut' | 'slowBoth';
export const SPACING_EASES: readonly SpacingEase[] = ['even', 'slowOut', 'slowIn', 'slowBoth'];

const EASES: Record<SpacingEase, (t: number) => number> = {
  even: (t) => t,
  slowOut: (t) => t * t,
  slowIn: (t) => 1 - (1 - t) * (1 - t),
  slowBoth: (t) => t * t * (3 - 2 * t),
};

const round = (v: number) => Math.round(v * 1000) / 1000;
const countOf = (n: number) => Math.max(0, Math.min(MAX_INBETWEENS, Math.round(Number(n)) || 0));

/** Keeps stops rising and apart, moving each as little as needed */
function apart(stops: number[]): number[] {
  const out = stops.map((s) => Math.max(0, Math.min(1, s))).sort((a, b) => a - b);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], (i ? out[i - 1] : 0) + MIN_STOP_GAP);
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], (i < out.length - 1 ? out[i + 1] : 1) - MIN_STOP_GAP);
  return out.map(round);
}

export const spacingStops = (ease: SpacingEase, count: number): number[] => {
  const n = countOf(count);
  return apart(Array.from({ length: n }, (_, i) => EASES[ease]((i + 1) / (n + 1))));
};

/** The ready-made spacing these stops are, or null when they were moved by hand */
export const spacingEaseOf = (stops: readonly number[]): SpacingEase | null =>
  SPACING_EASES.find((e) => spacingStops(e, stops.length).every((s, i) => Math.abs(s - stops[i]) < 0.002)) ?? null;

/** One stop dragged to `to`: it stays between its neighbours */
export function moveSpacingStop(stops: readonly number[], index: number, to: number): number[] {
  if (index < 0 || index >= stops.length || !Number.isFinite(to)) return [...stops];
  const low = (index ? stops[index - 1] : 0) + MIN_STOP_GAP;
  const high = (index < stops.length - 1 ? stops[index + 1] : 1) - MIN_STOP_GAP;
  const out = [...stops];
  out[index] = round(Math.max(low, Math.min(high, to)));
  return out;
}

/** Another number of in-betweens along the same curve: hand-placed spacing keeps its character */
export function resampleSpacing(stops: readonly number[], count: number): number[] {
  const n = countOf(count);
  const ease = spacingEaseOf(stops);
  if (ease) return spacingStops(ease, n);
  const all = [0, ...stops, 1];
  return apart(Array.from({ length: n }, (_, i) => {
    const at = ((i + 1) / (n + 1)) * (all.length - 1);
    const k = Math.min(all.length - 2, Math.floor(at));
    return all[k] + (all[k + 1] - all[k]) * (at - k);
  }));
}

const pointOf = (raw: unknown): SpacingPoint | null => {
  const p = raw as SpacingPoint | null;
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
};

export function normalizeCelSpacing(raw: unknown): CelSpacing | null {
  const r = raw as Partial<CelSpacing> | null | undefined;
  if (!r || typeof r !== 'object' || !Array.isArray(r.stops)) return null;
  const stops = r.stops.filter((s): s is number => typeof s === 'number' && Number.isFinite(s)).slice(0, MAX_INBETWEENS);
  if (!stops.length) return null;
  const hold = Math.round(Number(r.hold) || 0);
  const pins = (Array.isArray(r.pins) ? r.pins : [])
    .filter((p): p is TweenPin => Array.isArray(p) && p.length === 4 && p.every((v) => typeof v === 'number' && Number.isFinite(v)))
    .slice(0, MAX_TWEEN_PINS).map((p) => p.map((v) => Math.round(v * 10) / 10) as TweenPin);
  const path = Array.isArray(r.path) && r.path.length === 3 ? r.path.map(pointOf) : [];
  return {
    stops: apart(stops),
    ...(hold > 0 ? { hold: Math.min(99, hold) } : null),
    ...(path.length === 3 && path.every(Boolean) ? { path: path as CelSpacing['path'] } : null),
    ...(pins.length ? { pins } : null),
  };
}

/** Where the path is at `t`; it passes its middle point at one half */
export function spacingPathPoint([a, m, b]: NonNullable<CelSpacing['path']>, t: number): SpacingPoint {
  const c = { x: 2 * m.x - (a.x + b.x) / 2, y: 2 * m.y - (a.y + b.y) / 2 };
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

/** As spacingPathPoint, with `t` measured along the way, so even stops lie evenly on a curved path too */
export function spacingPathPoints(path: NonNullable<CelSpacing['path']>, stops: readonly number[]): SpacingPoint[] {
  const STEPS = 64;
  const pts = Array.from({ length: STEPS + 1 }, (_, i) => spacingPathPoint(path, i / STEPS));
  const len = [0];
  for (let i = 1; i <= STEPS; i++) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = len[STEPS];
  return stops.map((s) => {
    if (!(total > 0)) return pts[0];
    const want = Math.max(0, Math.min(1, s)) * total;
    let i = 1;
    while (i < STEPS && len[i] < want) i++;
    const f = len[i] > len[i - 1] ? (want - len[i - 1]) / (len[i] - len[i - 1]) : 0;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
  });
}

export interface SpacingSegmentCel {
  id: string;
  hold: number;
  /** Something is on it (or it is not this painter's): it is kept and never replaced */
  keep: boolean;
}

export interface SpacingPlan {
  /** The in-betweens in order: a cel that is there already, or null for one to make */
  cels: Array<string | null>;
  /** Empty cels that are no longer needed */
  remove: string[];
  /** Frames the first key and then each in-between stay */
  holds: number[];
  /** Frames from the first key to the second, before and after */
  before: number;
  after: number;
}

/**
 * Fits a segment's cels to its chart. Cels with something on them stay, each on the free stop nearest to where
 * it was (in their order); empty ones fill the rest first. Null when more cels are drawn than there are stops.
 */
export function planSpacing(keyHold: number, between: readonly SpacingSegmentCel[], spacing: CelSpacing, was?: readonly number[]): SpacingPlan | null {
  const n = spacing.stops.length;
  const kept = between.map((c, i) => ({ ...c, at: was?.length === between.length ? was[i] : (i + 1) / (between.length + 1) })).filter((c) => c.keep);
  const m = kept.length;
  if (m > n) return null;
  // The cheapest way to put the kept cels on rising stops
  const cost = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  cost[0].fill(0);
  for (let i = 1; i <= m; i++) for (let j = i; j <= n; j++) {
    cost[i][j] = Math.min(cost[i][j - 1], cost[i - 1][j - 1] + (kept[i - 1].at - spacing.stops[j - 1]) ** 2);
  }
  const cels = new Array<string | null>(n).fill(null);
  for (let i = m, j = n; i > 0; j--) {
    if (cost[i][j] < cost[i][j - 1]) { cels[j - 1] = kept[i - 1].id; i--; }
  }
  // Empty cels stay between the same drawn ones, so nothing has to change places
  const remove: string[] = [];
  let from = 0;
  let run: string[] = [];
  const settle = (to: number) => {
    for (let j = from; j < to && run.length; j++) cels[j] = run.shift()!;
    remove.push(...run);
    run = [];
  };
  for (const c of between) {
    if (!c.keep) { run.push(c.id); continue; }
    const at = cels.indexOf(c.id);
    settle(at);
    from = at + 1;
  }
  settle(n);

  const before = keyHold + between.reduce((sum, c) => sum + c.hold, 0);
  const total = spacing.hold ? spacing.hold * (n + 1) : Math.max(n + 1, before);
  const base = Math.floor(total / (n + 1));
  const holds = Array.from({ length: n + 1 }, (_, i) => base + (i < total - base * (n + 1) ? 1 : 0));
  return { cels, remove, holds, before, after: total };
}
