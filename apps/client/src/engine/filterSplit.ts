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
