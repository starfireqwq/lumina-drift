import type { TextPathMeta } from '@atelier/shared';

/**
 * 路徑文字: the curve horizontal text follows. All points are relative to the text's x / y
 * (canvas pixels, before the block's own rotation). The curve is the first line's baseline.
 */

export interface PathPoint { x: number; y: number }
export interface PathPlacement { x: number; y: number; angle: number }
/** `closed`: the path goes all the way round, so distances past either end wrap */
export interface TextPathPolyline { points: PathPoint[]; lengths: number[]; total: number; closed?: boolean }

/** Where the first line's baseline sits below the line top (textBaseline 'top' drawing) */
export const TEXT_PATH_BASELINE = 0.85;
const SAMPLES = 96;

export const DEFAULT_TEXT_PATH: TextPathMeta = { kind: 'arc', bend: 50, offset: 0, shift: 0 };

function withLengths(points: PathPoint[]): TextPathPolyline {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  return { points, lengths, total: lengths[lengths.length - 1] ?? 0 };
}

/** An arc of length `width` turning through `sweep` radians, centred over the text */
function arcPoints(width: number, baseline: number, sweep: number): PathPoint[] {
  if (Math.abs(sweep) < 1e-3) return [{ x: 0, y: baseline }, { x: width, y: baseline }];
  const radius = width / Math.abs(sweep);
  const up = sweep > 0;
  // Arching up: the centre is below the baseline; arching down: above
  const cx = width / 2;
  const cy = up ? baseline + radius : baseline - radius;
  const half = Math.abs(sweep) / 2;
  const points: PathPoint[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const a = -half + (i / SAMPLES) * Math.abs(sweep);
    points.push(up
      ? { x: cx + radius * Math.sin(a), y: cy - radius * Math.cos(a) }
      : { x: cx + radius * Math.sin(a), y: cy + radius * Math.cos(a) });
  }
  return points;
}

/** The closed path kinds: the text goes all the way round them */
export const isClosedTextPath = (kind: TextPathMeta['kind']): boolean => kind === 'circle' || kind === 'ellipse' || kind === 'polygon';

export const TEXT_PATH_MIN_SIDES = 3;
export const TEXT_PATH_MAX_SIDES = 12;
const clampSides = (n: number | undefined) => Math.max(TEXT_PATH_MIN_SIDES, Math.min(TEXT_PATH_MAX_SIDES, Math.round(n ?? 6)));
const clampAspect = (n: number | undefined) => Math.max(0.2, Math.min(5, n ?? 0.6));

/** Perimeter of an ellipse (Ramanujan's second approximation) */
const ellipsePerimeter = (rx: number, ry: number) => {
  const h = ((rx - ry) / (rx + ry)) ** 2;
  return Math.PI * (rx + ry) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
};

/**
 * Circle / ellipse / polygon round which the text runs. The loop starts at the middle of the top
 * (inside: the bottom) and runs clockwise (inside: anticlockwise), so the text reads left to right
 * there with its letters standing outward (inside: inward). Without a radius the shape is sized so
 * its outline is the text's width plus one em (the gap where the ends meet).
 */
function closedPathPoints(path: TextPathMeta, width: number, baseline: number, fontSize: number): PathPoint[] {
  const inside = path.bend < 0;
  const fit = width + fontSize;
  const kind = path.kind;
  const aspect = kind === 'ellipse' ? clampAspect(path.aspect) : 1;
  const sides = clampSides(path.sides);
  let rx = path.radius && path.radius > 0 ? path.radius : 0;
  if (!rx) {
    if (kind === 'polygon') rx = fit / (2 * sides * Math.sin(Math.PI / sides));
    else rx = fit / (ellipsePerimeter(1, aspect));
  }
  rx = Math.max(1, rx);
  const ry = rx * aspect;
  // Circle and ellipse: their top (or bottom) touches the first line's baseline over the text's middle
  const reach = kind === 'polygon' ? rx * Math.cos(Math.PI / sides) : ry;
  const cx = width / 2;
  const cy = inside ? baseline - reach : baseline + reach;
  const start = inside ? Math.PI / 2 : -Math.PI / 2;
  const dir = inside ? -1 : 1;
  const points: PathPoint[] = [];
  if (kind === 'polygon') {
    // A flat side at the top (inside: bottom); the loop starts in the middle of it
    const step = (2 * Math.PI) / sides;
    const corner = (k: number) => {
      const a = start + dir * (step / 2 + k * step);
      return { x: cx + rx * Math.cos(a), y: cy + rx * Math.sin(a) };
    };
    points.push({ x: cx, y: cy + reach * Math.sin(start) });
    for (let k = 0; k < sides; k++) points.push(corner(k));
    points.push({ ...points[0] });
    return points;
  }
  const n = SAMPLES * 2;
  for (let i = 0; i <= n; i++) {
    const a = start + dir * (i / n) * 2 * Math.PI;
    points.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return points;
}

/**
 * The path for a text block: `width` is the longest line, `fontSize` the block's size.
 * Preset curves are sized to the text so it always fits; a drawn path is used as drawn.
 */
export function textPathPolyline(path: TextPathMeta, width: number, fontSize: number): TextPathPolyline {
  const w = Math.max(1, width);
  const baseline = fontSize * TEXT_PATH_BASELINE;
  const bend = Math.max(-100, Math.min(100, path.bend)) / 100;
  if (path.kind === 'custom' && path.points && path.points.length >= 4) {
    const points: PathPoint[] = [];
    for (let i = 0; i + 1 < path.points.length; i += 2) {
      const p = { x: path.points[i], y: path.points[i + 1] };
      const last = points[points.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.01) points.push(p);
    }
    if (points.length >= 2) return withLengths(points);
  }
  if (isClosedTextPath(path.kind)) {
    // Goes all the way round; bend's sign picks outside / inside
    return { ...withLengths(closedPathPoints(path, w, baseline, fontSize)), closed: true };
  }
  if (path.kind === 'wave') {
    const amplitude = bend * fontSize;
    const wavelength = Math.max(fontSize * 2, w / 1.5);
    // Sampled past the text's width: the wave is longer than its run
    const run = w * 1.6;
    const points: PathPoint[] = [];
    for (let i = 0; i <= SAMPLES * 2; i++) {
      const x = (i / (SAMPLES * 2)) * run;
      points.push({ x, y: baseline - amplitude * Math.sin((2 * Math.PI * x) / wavelength) });
    }
    return withLengths(points);
  }
  // arc: ±100 bends it into a half circle
  return withLengths(arcPoints(w, baseline, bend * Math.PI));
}

/** Point and direction at distance `s` along the path; past either end it carries straight on */
export function placeOnPath(line: TextPathPolyline, s: number): PathPlacement {
  const { points, lengths, total } = line;
  if (points.length < 2) return { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0, angle: 0 };
  // Round a closed shape: past the end comes the start again
  if (line.closed && total > 0) s = ((s % total) + total) % total;
  let i: number;
  if (s <= 0) i = 0;
  else if (s >= total) i = points.length - 2;
  else {
    let a = 0;
    let b = lengths.length - 1;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      if (lengths[mid] <= s) a = mid;
      else b = mid;
    }
    i = a;
  }
  const p = points[i];
  const q = points[i + 1];
  const segment = lengths[i + 1] - lengths[i] || 1;
  const t = (s - lengths[i]) / segment;
  return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, angle: Math.atan2(q.y - p.y, q.x - p.x) };
}

/** Drops points closer than `minGap` and keeps at most `max`, for a path drawn by hand */
export function simplifyDrawnPath(points: PathPoint[], minGap = 4, max = 256): PathPoint[] {
  const out: PathPoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= minGap) out.push(p);
  }
  const end = points[points.length - 1];
  if (end && out.length && out[out.length - 1] !== end && Math.hypot(end.x - out[out.length - 1].x, end.y - out[out.length - 1].y) > 0.5) out.push(end);
  if (out.length <= max) return out;
  const step = (out.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => out[Math.round(i * step)]);
}

/** Light smoothing so a shaky hand-drawn path does not twist the letters */
export function smoothPath(points: PathPoint[], passes = 2): PathPoint[] {
  let out = points;
  for (let n = 0; n < passes; n++) {
    out = out.map((p, i) => (i === 0 || i === out.length - 1)
      ? p
      : { x: (out[i - 1].x + p.x * 2 + out[i + 1].x) / 4, y: (out[i - 1].y + p.y * 2 + out[i + 1].y) / 4 });
  }
  return out;
}

/** What the path mapping needs from a text layout */
export interface PathLayoutLike { width: number; lines: ReadonlyArray<{ y: number }> }
export interface PathMetaLike { path?: TextPathMeta | null; fontSize: number; align?: 'start' | 'center' | 'end' | 'justify' | 'distribute' }

/**
 * Maps a point of the flat (unpathed) text layout to where it shows on the path, and the
 * direction there. Used by the renderer to place each character and by the editor for the caret.
 */
export function textPathMapper(meta: PathMetaLike, layout: PathLayoutLike) {
  const path = meta.path!;
  const line = textPathPolyline(path, layout.width, meta.fontSize);
  const base0 = (layout.lines[0]?.y ?? 0) + meta.fontSize * TEXT_PATH_BASELINE + path.shift;
  // A drawn path is usually longer than the text: centre / end alignment slides the text along it
  const slack = path.kind === 'custom' ? Math.max(0, line.total - layout.width) : 0;
  // Round a closed shape the text is centred on its start point (the top, or the bottom inside)
  const alignShift = line.closed ? -layout.width / 2
    : meta.align === 'center' ? slack / 2 : meta.align === 'end' ? slack : 0;
  /** Where the character whose centre is at flat x stands */
  const placeAt = (x: number) => placeOnPath(line, path.offset + alignShift + x);
  /** A flat point (lx, ly) carried by the character centred at `anchorX` */
  const map = (anchorX: number, lx: number, ly: number) => {
    const place = placeAt(anchorX);
    const cos = Math.cos(place.angle);
    const sin = Math.sin(place.angle);
    const dx = lx - anchorX;
    const dy = ly - base0;
    return { x: place.x + dx * cos - dy * sin, y: place.y + dx * sin + dy * cos, angle: place.angle };
  };
  return { line, base0, placeAt, map };
}

export interface PathGlyphLike { index: number; length: number; x: number; y: number; w: number; h: number }

/** The text index nearest a point on the pathed text (caret before or after the closest character) */
export function pathIndexAt(glyphs: readonly PathGlyphLike[], mapper: ReturnType<typeof textPathMapper>, px: number, py: number, fallback: number): number {
  let best: PathGlyphLike | null = null;
  let bestDist = Infinity;
  let bestAlong = 0;
  for (const g of glyphs) {
    if (!(g.w > 0)) continue;
    const cx = g.x + g.w / 2;
    const c = mapper.map(cx, cx, g.y + g.h / 2);
    const d = Math.hypot(px - c.x, py - c.y);
    if (d < bestDist) {
      bestDist = d;
      best = g;
      bestAlong = (px - c.x) * Math.cos(c.angle) + (py - c.y) * Math.sin(c.angle);
    }
  }
  if (!best) return fallback;
  return bestAlong > 0 ? best.index + best.length : best.index;
}
