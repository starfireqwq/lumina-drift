/**
 * 濾鏡分屏對比 (v1.6 Phase 4.3): while a filter is previewed, the canvas left of a draggable line
 * shows the layer as it was and the right side the filtered result.
 *
 * The preview sprite (the layer's own sprite, or the filter overlay) is masked to the right of the
 * line; a sprite of the untouched pixels, masked to the left, sits right above it. Masks live next to
 * the sprites so they follow the canvas transform. Nothing is written to any layer.
 */
import { Graphics, Sprite, type Container, type Texture } from 'pixi.js';
import { useSyncExternalStore } from 'react';

export interface FilterSplitState {
  enabled: boolean;
  /** Line position as a share of the canvas width, 0–1 */
  ratio: number;
}

export const FILTER_SPLIT_KEY = 'atelier_filter_split_v1';
const listeners = new Set<() => void>();
let state: FilterSplitState | null = null;

export const clampSplitRatio = (ratio: number) => (Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0.5);

function read(): FilterSplitState {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(FILTER_SPLIT_KEY) || 'null');
    return { enabled: raw?.enabled === true, ratio: 0.5 };
  } catch {
    return { enabled: false, ratio: 0.5 };
  }
}

export const filterSplit = {
  get(): FilterSplitState {
    state ??= read();
    return state;
  },
  set(patch: Partial<FilterSplitState>) {
    const prev = filterSplit.get();
    const next = { enabled: patch.enabled ?? prev.enabled, ratio: clampSplitRatio(patch.ratio ?? prev.ratio) };
    if (next.enabled === prev.enabled && next.ratio === prev.ratio) return;
    state = next;
    // Only the switch is remembered; the line starts in the middle each session
    if (next.enabled !== prev.enabled) {
      try { globalThis.localStorage?.setItem(FILTER_SPLIT_KEY, JSON.stringify({ enabled: next.enabled })); } catch { /* private mode */ }
    }
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useFilterSplit(): FilterSplitState {
  return useSyncExternalStore(filterSplit.subscribe, filterSplit.get, filterSplit.get);
}

/** Rectangles (canvas px) of the two halves for a line at `ratio` */
export function splitRects(ratio: number, width: number, height: number) {
  const x = Math.round(clampSplitRatio(ratio) * width);
  return {
    x,
    before: { x: 0, y: 0, w: x, h: height },
    after: { x, y: 0, w: width - x, h: height },
  };
}

type Point = { x: number; y: number };
/** The part of the canvas being compared (the selection's box, or the whole canvas), canvas px */
export interface SplitArea { x: number; y: number; w: number; h: number }

export interface SplitLine {
  /** Ends of the part of the line on screen, upper one first */
  from: Point;
  to: Point;
  knob: Point;
  /** Upper middle of the before | after labels */
  label: Point;
}

/** A piece shorter than this has its knob beside it, not on top of the few pixels being compared */
const SHORT_LINE = 120;
const KNOB_GAP = 26;
const KNOB_ROOM = 20;
const LABEL_HEIGHT = 18;

const clampTo = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));

/** The piece of a → b inside 0…width × 0…height, or null */
function clipToView(a: Point, b: Point, width: number, height: number): [Point, Point] | null {
  let from = 0;
  let to = 1;
  const d = { x: b.x - a.x, y: b.y - a.y };
  // Half a pixel of tolerance: a line dragged to the very edge still counts as on screen
  for (const [p, q] of [[-d.x, a.x + 0.5], [d.x, width + 0.5 - a.x], [-d.y, a.y + 0.5], [d.y, height + 0.5 - a.y]]) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) from = Math.max(from, q / p);
    else to = Math.min(to, q / p);
  }
  if (from > to) return null;
  const at = (t: number) => ({ x: clampTo(a.x + d.x * t, 0, width), y: clampTo(a.y + d.y * t, 0, height) });
  return [at(from), at(to)];
}

/** Where the line at canvas x `x` and its knob go in a view of `width` × `height`; null = none of it is on screen */
export function splitLineInView(x: number, area: SplitArea, toScreen: (x: number, y: number) => Point, width: number, height: number): SplitLine | null {
  if (x < area.x - 0.5 || x > area.x + area.w + 0.5) return null;
  const piece = clipToView(toScreen(x, area.y), toScreen(x, area.y + area.h), width, height);
  if (!piece) return null;
  const [from, to] = piece[0].y <= piece[1].y ? piece : [piece[1], piece[0]];
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const inView = (p: Point) => p.x >= KNOB_ROOM && p.x <= width - KNOB_ROOM && p.y >= KNOB_ROOM && p.y <= height - KNOB_ROOM;
  const along = length > 0 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : { x: 0, y: 1 };
  const below = { x: to.x + along.x * KNOB_GAP, y: to.y + along.y * KNOB_GAP };
  const above = { x: from.x - along.x * KNOB_GAP, y: from.y - along.y * KNOB_GAP };
  const short = length < SHORT_LINE;
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const place = short && inView(below) ? below : short && inView(above) ? above : middle;
  const knob = { x: clampTo(place.x, KNOB_ROOM, width - KNOB_ROOM), y: clampTo(place.y, KNOB_ROOM, height - KNOB_ROOM) };
  const labelY = !short ? from.y + 6 : (place === above ? knob.y - KNOB_ROOM : from.y) - LABEL_HEIGHT - 6;
  return { from, to, knob, label: { x: from.x, y: clampTo(labelY, 6, height - LABEL_HEIGHT - 6) } };
}

/** Canvas x through the middle of what the view shows of `area`; null when that is nothing */
export function visibleSplitX(area: SplitArea, toScreen: (x: number, y: number) => Point, width: number, height: number): number | null {
  // Moving, turning, mirroring and zooming the view is one linear map: undo it to get the view's box on the canvas
  const o = toScreen(0, 0);
  const u = toScreen(1, 0);
  const v = toScreen(0, 1);
  const [a, b, c, d] = [u.x - o.x, u.y - o.y, v.x - o.x, v.y - o.y];
  const det = a * d - b * c;
  if (!det) return null;
  let polygon = [[0, 0], [width, 0], [width, height], [0, height]].map(([sx, sy]): Point => ({
    x: (d * (sx - o.x) - c * (sy - o.y)) / det, y: (a * (sy - o.y) - b * (sx - o.x)) / det,
  }));
  const keep = (inside: (p: Point) => number) => {
    const out: Point[] = [];
    polygon.forEach((p, i) => {
      const next = polygon[(i + 1) % polygon.length];
      const here = inside(p);
      const there = inside(next);
      if (here >= 0) out.push(p);
      if ((here < 0) !== (there < 0)) {
        const t = here / (here - there);
        out.push({ x: p.x + (next.x - p.x) * t, y: p.y + (next.y - p.y) * t });
      }
    });
    polygon = out;
  };
  keep((p) => p.x - area.x);
  keep((p) => area.x + area.w - p.x);
  keep((p) => p.y - area.y);
  keep((p) => area.y + area.h - p.y);
  if (polygon.length < 3) return null;
  const xs = polygon.map((p) => p.x);
  return (Math.min(...xs) + Math.max(...xs)) / 2;
}

export class FilterSplitView {
  private after: Sprite | null = null;
  private before: Sprite | null = null;
  private afterMask: Graphics | null = null;
  private beforeMask: Graphics | null = null;

  get attached(): boolean {
    return this.after !== null;
  }

  /** Shows the split on `after` (the preview sprite); `before` = the untouched pixels, or null for nothing */
  attach(after: Sprite, before: Texture | null, ratio: number, width: number, height: number) {
    const parent = after.parent as Container | null;
    if (!parent || after.destroyed) {
      this.detach();
      return;
    }
    if (this.after && this.after !== after) this.detach();
    this.after = after;
    const { before: left, after: right } = splitRects(ratio, width, height);
    this.afterMask = this.placeMask(this.afterMask, parent, right);
    after.mask = this.afterMask;
    if (before) {
      if (!this.before || this.before.destroyed) {
        this.before = new Sprite(before);
        this.before.eventMode = 'none';
        this.before.label = 'filter-split-before';
      } else if (this.before.texture !== before) {
        this.before.texture = before;
      }
      const sprite = this.before;
      if (sprite.parent !== parent) parent.addChildAt(sprite, Math.min(parent.children.length, parent.getChildIndex(after) + 1));
      sprite.position.copyFrom(after.position);
      sprite.rotation = after.rotation;
      sprite.width = after.width;
      sprite.height = after.height;
      sprite.zIndex = after.zIndex;
      sprite.alpha = after.alpha;
      sprite.blendMode = after.blendMode;
      sprite.visible = after.visible;
      this.beforeMask = this.placeMask(this.beforeMask, parent, left);
      sprite.mask = this.beforeMask;
    } else if (this.before) {
      this.before.parent?.removeChild(this.before);
      this.before.destroy();
      this.before = null;
      this.beforeMask?.destroy();
      this.beforeMask = null;
    }
  }

  private placeMask(mask: Graphics | null, parent: Container, rect: { x: number; y: number; w: number; h: number }) {
    const g = mask && !mask.destroyed ? mask : new Graphics();
    g.clear().rect(rect.x, rect.y, Math.max(0, rect.w), Math.max(0, rect.h)).fill({ color: 0xffffff });
    g.label = 'filter-split-mask';
    if (g.parent !== parent) parent.addChild(g);
    return g;
  }

  detach() {
    if (this.after && !this.after.destroyed) this.after.mask = null;
    this.after = null;
    if (this.before) {
      this.before.parent?.removeChild(this.before);
      this.before.destroy();
      this.before = null;
    }
    for (const mask of [this.afterMask, this.beforeMask]) {
      if (mask && !mask.destroyed) {
        mask.parent?.removeChild(mask);
        mask.destroy();
      }
    }
    this.afterMask = this.beforeMask = null;
  }
}
