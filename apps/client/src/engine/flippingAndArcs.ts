export interface TimelineBookmark { frame: number; color: string; label?: string }
export interface FlipSettings {
  backCount: number;
  forwardCount: number;
  mode: 'pingpong' | 'loop' | 'bookmarked';
  bookmarks?: number[];
}
type Marks = readonly (number | TimelineBookmark)[];
const integer = (v: number) => Number.isFinite(v) ? Math.trunc(v) : 0;
const clamp = (v: number, last: number) => Math.max(0, Math.min(last, integer(v)));

function ordered(marks: Marks, limit = Infinity) {
  const frames = marks.map(m => typeof m === 'number' ? m : m.frame);
  return [...new Set(frames.filter(f => Number.isSafeInteger(f) && f >= 0 && f < limit))].sort((a,b) => a-b);
}

/** Stay on the current frame when the requested direction has no bookmark. */
export function nextBookmarkFrame(frame: number, marks: Marks) {
  return ordered(marks).find(f => f > frame) ?? frame;
}
export function prevBookmarkFrame(frame: number, marks: Marks) {
  return ordered(marks).reverse().find(f => f < frame) ?? frame;
}

/** One repeatable cycle, zero based. Ping-pong turns without double exposures. */
export function computeFlipSequence(currentFrame: number, totalFrames: number, settings: FlipSettings): number[] {
  const last = integer(totalFrames) - 1;
  if (last < 0) return [];
  const current = clamp(currentFrame, last);
  const back = clamp(settings.backCount ?? 3, last);
  const ahead = clamp(settings.forwardCount ?? 3, last);
  if (settings.mode === 'bookmarked') {
    const marks = ordered(settings.bookmarks ?? [], last + 1);
    const pivot = marks.findIndex(f => f >= current);
    if (pivot < 0) return marks.slice(Math.max(0, marks.length - back));
    return marks.slice(Math.max(0, pivot - back), pivot + ahead + Number(marks[pivot] === current));
  }
  const frames: number[] = [];
  for (let i = Math.max(0, current - back); i <= Math.min(last, current + ahead); i++) frames.push(i);
  return settings.mode === 'pingpong' ? frames.concat(frames.slice(1, -1).reverse()) : frames;
}

export function scrubFlipFrame(startFrame: number, dragDeltaPx: number, pixelsPerFrame: number,
  totalFrames: number, bookmarks?: Marks) {
  const last = Math.max(0, integer(totalFrames) - 1);
  const start = clamp(startFrame, last);
  const steps = pixelsPerFrame > 0 ? integer(dragDeltaPx / pixelsPerFrame) : 0;
  if (!steps) return start;
  const marks = ordered(bookmarks ?? [], last + 1);
  if (!marks.length) return clamp(start + steps, last);
  const candidates = steps > 0 ? marks.filter(f => f > start) : marks.filter(f => f < start).reverse();
  return candidates[Math.min(candidates.length, Math.abs(steps)) - 1] ?? start;
}

export interface ArcTrackPoint { frame: number; x: number; y: number }
export interface ArcTrack { id: string; name: string; color: string; points: ArcTrackPoint[]; visible: boolean }

function chronological(points: readonly ArcTrackPoint[]) {
  const unique = new Map<number, ArcTrackPoint>();
  for (const p of points) {
    if (p && Number.isSafeInteger(p.frame) && p.frame >= 0 && Number.isFinite(p.x) && Number.isFinite(p.y))
      unique.set(p.frame, { frame: p.frame, x: p.x, y: p.y });
  }
  return [...unique.values()].sort((a,b) => a.frame - b.frame);
}

export function normalizeArcTracks(raw: unknown): ArcTrack[] {
  const tracks: ArcTrack[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(raw)) return tracks;
  for (const t of raw) {
    if (typeof t?.id !== 'string' || !t.id.trim() || ids.has(t.id) || !Array.isArray(t.points)) continue;
    ids.add(t.id);
    tracks.push({ id: t.id, name: typeof t.name === 'string' ? t.name : t.id,
      color: typeof t.color === 'string' && /^#([a-f\d]{3}|[a-f\d]{6})$/i.test(t.color) ? t.color : '#38bdf8',
      visible: t.visible !== false, points: chronological(t.points) });
  }
  return tracks;
}

export function sampleArcCurve(points: readonly ArcTrackPoint[], subdivisions = 8): ArcTrackPoint[] {
  const p = chronological(points);
  const count = Math.max(1, clamp(subdivisions, 1024));
  const samples: ArcTrackPoint[] = [];
  for (let i = 1; i < p.length; i++) {
    const b = p[i-1], c = p[i], a = p[i-2] ?? b, d = p[i+1] ?? c;
    for (let j = 0; j < count; j++) {
      const t = j / count;
      const axis = (k: 'x' | 'y') => b[k] + 0.5 * t * (c[k]-a[k] +
        t * (2*a[k]-5*b[k]+4*c[k]-d[k] + t * (3*(b[k]-c[k])+d[k]-a[k])));
      samples.push({ frame: b.frame + t*(c.frame-b.frame), x: axis('x'), y: axis('y') });
    }
  }
  if (p.length) samples.push(p[p.length-1]);
  return samples;
}

export function analyzeArcSpacing(points: readonly ArcTrackPoint[]) {
  const p = chronological(points);
  return p.map((point, i) => {
    const prev = p[i-1] ?? point, next = p[i+1] ?? point;
    const dx = point.x-prev.x, dy = point.y-prev.y;
    const distance = Math.hypot(dx, dy);
    const speed = distance / (point.frame-prev.frame || 1);
    const before = p[i-2];
    const prior = before && Math.hypot(prev.x-before.x, prev.y-before.y) / (prev.frame-before.frame);
    const flags: ('stall' | 'acceleration' | 'corner')[] = [];
    if (i && (!speed || (prior && speed < prior / 3))) flags.push('stall');
    if (before && speed > prior * 3) flags.push('acceleration');
    const u = next.x-point.x, v = next.y-point.y;
    if (distance && (u || v) && dx*u + dy*v <= 0) flags.push('corner');
    return { frame: point.frame, distance, speed, flags, anomalous: flags.length > 0 };
  });
}
