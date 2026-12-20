/**
 * Ruler guide line display: user-adjustable opacity / thickness / contrast outline, plus the
 * geometry helpers the ruler overlay uses to keep its SVG cheap to paint.
 *
 * Painting cost notes (measured on a 6000×8500 canvas, perspective ruler):
 * - A per-element `opacity` makes the browser composite each line in its own offscreen layer,
 *   sized to the line's (huge) bounds. `stroke-opacity` paints the stroke directly.
 * - Long dashed lines are rasterised dash by dash; lines that run thousands of pixels off-screen
 *   cost the same as visible ones. Lines are clipped to the visible area and drawn solid.
 * - All lines of one colour go into a single <path>, so zooming re-renders a handful of nodes.
 */

export interface RulerLineStyle {
  /** Overall guide-line opacity, 0.2–1 */
  opacity: number;
  /** Guide-line thickness in screen px, 0.5–4 */
  width: number;
  /** Dark under-stroke so lines stay readable on both light and dark artwork */
  outline: boolean;
  /** Optional custom hex color override (empty string = default multi-axis colors) */
  color?: string;
}

export const DEFAULT_RULER_LINE_STYLE: RulerLineStyle = { opacity: 0.75, width: 1.25, outline: true, color: '' };
export const RULER_LINE_STYLE_STORE_KEY = 'atelier_ruler_line_style_v1';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeRulerLineStyle(input: unknown): RulerLineStyle {
  const src = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const rawColor = typeof src.color === 'string' ? src.color.trim() : '';
  return {
    opacity: clamp(num(src.opacity, DEFAULT_RULER_LINE_STYLE.opacity), 0.2, 1),
    width: clamp(num(src.width, DEFAULT_RULER_LINE_STYLE.width), 0.5, 4),
    outline: typeof src.outline === 'boolean' ? src.outline : DEFAULT_RULER_LINE_STYLE.outline,
    color: HEX_COLOR_RE.test(rawColor) ? rawColor : '',
  };
}

/** Resolve active ruler line color: uses custom color when set, otherwise keeps each axis's default color. */
export function resolveRulerColor(style: RulerLineStyle, fallback: string): string {
  return style.color && HEX_COLOR_RE.test(style.color) ? style.color : fallback;
}

const listeners = new Set<() => void>();
let cached: RulerLineStyle | null = null;

export function getRulerLineStyle(): RulerLineStyle {
  if (!cached) {
    try {
      cached = normalizeRulerLineStyle(JSON.parse(globalThis.localStorage?.getItem(RULER_LINE_STYLE_STORE_KEY) || 'null'));
    } catch {
      cached = normalizeRulerLineStyle(null);
    }
  }
  return cached;
}

export function updateRulerLineStyle(next: Partial<RulerLineStyle>): RulerLineStyle {
  const value = normalizeRulerLineStyle({ ...getRulerLineStyle(), ...next });
  cached = value;
  try {
    globalThis.localStorage?.setItem(RULER_LINE_STYLE_STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: kept for this session
  }
  for (const listener of [...listeners]) listener();
  return value;
}

export function subscribeRulerLineStyle(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Stroke opacity for a line family: `emphasis` 1 = primary line, lower = secondary lines. */
export function rulerStrokeOpacity(style: RulerLineStyle, emphasis = 1): number {
  return clamp(style.opacity * emphasis, 0.05, 1);
}

/* ───────────────────────── geometry ───────────────────────── */

export interface ScreenRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type Segment = readonly [x1: number, y1: number, x2: number, y2: number];

/** Liang–Barsky: the part of segment (x1,y1)→(x2,y2) inside `rect`, or null. */
export function clipSegment(x1: number, y1: number, x2: number, y2: number, rect: ScreenRect): Segment | null {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const edges: Array<[number, number]> = [
    [-dx, x1 - rect.minX],
    [dx, rect.maxX - x1],
    [-dy, y1 - rect.minY],
    [dy, rect.maxY - y1],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
}

/** Grow a rect by `margin` on every side. */
export function inflateRect(rect: ScreenRect, margin: number): ScreenRect {
  return { minX: rect.minX - margin, minY: rect.minY - margin, maxX: rect.maxX + margin, maxY: rect.maxY + margin };
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

/** Clip each segment to `rect` and join the visible parts into one SVG path `d`. */
export function segmentsToPath(segments: Iterable<Segment>, rect: ScreenRect): string {
  let d = '';
  for (const [x1, y1, x2, y2] of segments) {
    const clipped = clipSegment(x1, y1, x2, y2, rect);
    if (!clipped) continue;
    d += `M${fmt(clipped[0])} ${fmt(clipped[1])}L${fmt(clipped[2])} ${fmt(clipped[3])}`;
  }
  return d;
}

/**
 * Join polylines into one SVG path `d`, dropping runs of points outside `rect`
 * (a segment is kept when either end, or the segment itself, touches the rect).
 */
export function polylinesToPath(polylines: Iterable<ReadonlyArray<{ x: number; y: number }>>, rect: ScreenRect): string {
  let d = '';
  for (const pts of polylines) {
    let penDown = false;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (!clipSegment(a.x, a.y, b.x, b.y, rect)) {
        penDown = false;
        continue;
      }
      if (!penDown) d += `M${fmt(a.x)} ${fmt(a.y)}`;
      d += `L${fmt(b.x)} ${fmt(b.y)}`;
      penDown = true;
    }
  }
  return d;
}

/** True when a circle's stroke can show inside `rect` (it neither misses it nor fully encloses it). */
export function circleTouchesRect(cx: number, cy: number, r: number, rect: ScreenRect): boolean {
  const nx = clamp(cx, rect.minX, rect.maxX);
  const ny = clamp(cy, rect.minY, rect.maxY);
  if (Math.hypot(cx - nx, cy - ny) > r) return false;
  const fx = Math.max(Math.abs(cx - rect.minX), Math.abs(cx - rect.maxX));
  const fy = Math.max(Math.abs(cy - rect.minY), Math.abs(cy - rect.maxY));
  return Math.hypot(fx, fy) >= r;
}
