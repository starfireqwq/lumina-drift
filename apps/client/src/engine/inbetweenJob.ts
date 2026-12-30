import { detectSelfIntersectionAndFoldZones, mergeTweenGaps } from './inbetweenV2';
import type { VectorStroke } from '@atelier/shared';
import { extractPreservedCenterlines, fitCornerPreservingStrokes, packCenterlines, rgbOf } from './cleanLineCore';
import { matchLines, tweenLines, type LineAreas, type TweenGap, type TweenMatch, type TweenPin, type TweenMotionGuide } from './inbetween';
import { drawLines, scaleLines, type TracedLines } from './lineTrace';
import { segmentLines, strengthOf } from './regionColor';

/** A line drawing: the strokes of a vector layer, or pixels (premultiplied RGBA) */
export interface TweenSource { pixels: Uint8Array; strokes?: VectorStroke[] }
export type TweenProblem = 'empty' | 'notLines';
export interface TweenPicture { gaps?: TweenGap[]; width: number; height: number; pixels: Uint8Array }
export interface TweenLoaded {
  /** Which of the two drawings cannot be used, and why */
  problem: { side: 'a' | 'b'; why: TweenProblem } | null;
  /** The two keys as they were read, for the overlay */
  a: TweenPicture; b: TweenPicture;
}
export interface TweenResult { found: [number, number]; gaps: TweenGap[] }
export type NewStroke = Omit<VectorStroke, 'id' | 'layerId' | 'createdAt'>;

/** Below this share of lines found on the other drawing nothing is made */
export const MIN_FOUND = 0.55;
/** Larger drawings are read at a smaller size; the lines are measured finer than a pixel anyway */
const READ_SIDE = 2400;
const LOOK_SIDE = 1280;

function smaller(px: Uint8Array, width: number, height: number, k: number): { px: Uint8Array; w: number; h: number } {
  if (k === 1) return { px, w: width, h: height };
  const w = Math.ceil(width / k), h = Math.ceil(height / k), out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = [0, 0, 0, 0];
    for (let v = y * k; v < Math.min(height, (y + 1) * k); v++) for (let u = x * k; u < Math.min(width, (x + 1) * k); u++) {
      const i = (v * width + u) * 4;
      s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; s[3] += px[i + 3];
    }
    for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = Math.round(s[c] / (k * k));
  }
  return { px: out, w, h };
}

export function strokeLines(strokes: readonly VectorStroke[], maxPoints: number | null = null): TracedLines {
  return packCenterlines(extractPreservedCenterlines(strokes, { maxPoints }), 5, true);
}

export function linesToStrokes(lines: TracedLines): NewStroke[] {
  return fitCornerPreservingStrokes(lines);
}

/** The two keys of one stretch of in-betweens. Lives in a worker while the window is open */
export class TweenSession {
  private a!: TracedLines;
  private b!: TracedLines;
  private areas: { a: LineAreas; b: LineAreas } | null = null;
  private match: TweenMatch | null = null;
  private k = 1;
  constructor(private readonly width: number, private readonly height: number) {}

  load(a: TweenSource, b: TweenSource, gap: number): TweenLoaded {
    const { width, height } = this;
    const k = this.k = Math.max(1, Math.ceil(Math.max(width, height) / READ_SIDE));
    const strokes = Boolean(a.strokes?.length && b.strokes?.length);
    let problem: TweenLoaded['problem'] = null;
    const read = (source: TweenSource, side: 'a' | 'b') => {
      const { px, w, h } = smaller(source.pixels, width, height, k);
      const strength = strengthOf(px, w, h), painted = !strokes && strength.painted;
      if (painted) problem ??= { side, why: 'notLines' };
      const lines = strokes ? scaleLines(strokeLines(source.strokes!), 1 / k) : packCenterlines(extractPreservedCenterlines(painted ? new Uint8Array(w * h * 4) : px, w, h, { threshold: strength.from }));
      const wide = Float32Array.from(lines.r).sort()[lines.r.length >> 1] ?? 0;
      if (painted) { /* said already */ } else if (!lines.x.length) problem ??= { side, why: 'empty' };
      // A painted picture has no lines to follow
      else if (wide > Math.hypot(w, h) * 0.012) problem ??= { side, why: 'notLines' };
      return { lines, areas: { ...segmentLines(px, w, h, { gap: gap / k, threshold: strength.from * 0.67 }), width: w, height: h } };
    };
    const one = read(a, 'a'), two = read(b, 'b');
    this.a = one.lines; this.b = two.lines;
    this.areas = { a: one.areas, b: two.areas };
    return { problem, a: this.picture(this.a), b: this.picture(this.b) };
  }

  find(pins: readonly TweenPin[]): TweenResult {
    const { k } = this;
    this.match = matchLines(this.a, this.b, pins.map((p) => p.map((v) => v / k) as TweenPin), this.areas);
    if (!this.match) return { found: [0, 0], gaps: [] };
    return { found: this.match.found, gaps: this.match.gaps.map((g) => ({ ...g, x: g.x * k, y: g.y * k, w: g.w * k, h: g.h * k, length: g.length * k })) };
  }

  /** The lines at `t`, moved by `shift` canvas px, at canvas size */
  private at(t: number, shift: readonly [number, number], guides: readonly TweenMotionGuide[] = []): TracedLines {
    const { k, match } = this;
    if (!match) throw new Error('nothing matched yet');
    const scaled = guides.map(g => ({ ...g, startX: g.startX/k, startY: g.startY/k,
      ctrlX: g.ctrlX/k, ctrlY: g.ctrlY/k, endX: g.endX/k, endY: g.endY/k,
      radius: (g.radius ?? Math.max(24, Math.hypot(g.endX-g.startX, g.endY-g.startY)/2))/k }));
    return scaleLines(tweenLines(this.a, this.b, match, t, [shift[0] / k, shift[1] / k], scaled), k);
  }

  private picture(lines: TracedLines): TweenPicture {
    const f = Math.min(1, LOOK_SIDE / Math.max(this.width, this.height));
    const width = Math.max(1, Math.round(this.width * f)), height = Math.max(1, Math.round(this.height * f));
    // Only where the lines are matters here: thin and faint ones would hardly be seen
    const small = scaleLines(lines, this.k * f);
    return { width, height, pixels: drawLines({ ...small, r: small.r.map((v) => Math.max(0.6, v)), opacity: small.opacity.map(() => 1) }, width, height) };
  }

  look(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): TweenPicture {
    const moved = scaleLines(this.at(t, shift, guides), 1 / this.k);
    const picture = this.picture(moved);
    const { match, k } = this;
    if (match && t > 0 && t < 1) {
      const size = Math.max(this.width, this.height)/k;
      const zones = detectSelfIntersectionAndFoldZones(t <= 0.5 ? this.a : this.b, moved,
        t <= 0.5 ? match.ab : match.ba, size, undefined, t <= 0.5 ? 'a' : 'b');
      picture.gaps = mergeTweenGaps([...match.gaps, ...zones], size*0.002).map(g => ({
        ...g, x: g.x*k, y: g.y*k, w: g.w*k, h: g.h*k, length: g.length*k,
      }));
    }
    return picture;
  }
  draw(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): Uint8Array { return drawLines(this.at(t, shift, guides), this.width, this.height); }
  strokes(t: number, shift: readonly [number, number], guides?: readonly TweenMotionGuide[]): NewStroke[] { return linesToStrokes(this.at(t, shift, guides)); }
}

export type TweenAsk =
  | { do: 'load'; width: number; height: number; a: TweenSource; b: TweenSource; gap: number }
  | { do: 'find'; pins: TweenPin[] }
  | { do: 'look' | 'draw' | 'strokes'; t: number; shift: [number, number]; guides?: readonly TweenMotionGuide[] };
export type TweenAnswer<A extends TweenAsk> = A extends { do: 'load' } ? TweenLoaded : A extends { do: 'find' } ? TweenResult
  : A extends { do: 'look' } ? TweenPicture : A extends { do: 'draw' } ? Uint8Array : NewStroke[];

/** Answers in a worker, or here where there are none (tests) */
export function tweenDesk(): (ask: TweenAsk) => unknown {
  let session: TweenSession | null = null;
  return (ask) => {
    if (ask.do === 'load') { session = new TweenSession(ask.width, ask.height); return session.load(ask.a, ask.b, ask.gap); }
    if (!session) throw new Error('no keys loaded');
    if (ask.do === 'find') return session.find(ask.pins);
    return session[ask.do](ask.t, ask.shift, ask.guides);
  };
}

export class TweenWorker {
  private worker: Worker | null = null;
  private desk: ReturnType<typeof tweenDesk> | null = null;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: unknown) => void }>();
  private last = 0;

  ask<A extends TweenAsk>(ask: A): Promise<TweenAnswer<A>> {
    if (typeof Worker === 'undefined') { this.desk ??= tweenDesk(); return Promise.resolve(this.desk(ask) as TweenAnswer<A>); }
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/inbetween.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
        const one = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error) one?.reject(new Error(data.error)); else one?.resolve(data.result as never);
      };
      this.worker.onerror = (event) => this.stop(new Error(event.message || 'inbetween worker failed'));
    }
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker!.postMessage({ id, ask }, ask.do === 'load' ? [ask.a.pixels.buffer, ask.b.pixels.buffer] as Transferable[] : []);
    });
  }

  stop(why: unknown = new DOMException('stopped', 'AbortError')) {
    this.worker?.terminate();
    this.worker = null;
    for (const { reject } of this.waiting.values()) reject(why);
    this.waiting.clear();
  }
}

/** A short print of what was drawn: tells later whether somebody changed it by hand */
export function printOfPixels(px: Uint8Array): string {
  let h = 0x811c9dc5, some = false;
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    some = true;
    h = Math.imul(h ^ i, 0x01000193);
    h = Math.imul(h ^ (px[i] | (px[i + 1] << 8) | (px[i + 2] << 16) | (px[i + 3] << 24)), 0x01000193);
  }
  return some ? (h >>> 0).toString(36) : '';
}
export function printOfStrokes(strokes: ReadonlyArray<Pick<VectorStroke, 'color' | 'opacity' | 'anchors'>>): string {
  let h = 0x811c9dc5;
  const add = (v: number) => { h = Math.imul(h ^ Math.round(v * 8), 0x01000193); };
  for (const s of strokes) {
    add(rgbOf(s.color)); add(s.opacity * 100);
    for (const a of s.anchors) for (const v of [a.x, a.y, a.width, a.cp1x ?? 0, a.cp1y ?? 0, a.cp2x ?? 0, a.cp2y ?? 0]) add(v);
  }
  return strokes.length ? `v${(h >>> 0).toString(36)}` : '';
}
