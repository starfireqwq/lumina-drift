/** Where a tool window opens the first time: the spot that covers the least of what the painter needs */
export interface Box { x: number; y: number; w: number; h: number }
/** Something on the page and how bad it is to cover it (1 = a side panel) */
export interface Obstacle extends Box { weight: number }

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * The best place for `size` inside `bounds`: every obstacle's edges are tried, and `usual` (where the window
 * has always opened) wins unless another place is clearly better.
 */
export function placeWindow(size: { w: number; h: number }, usual: { x: number; y: number }, bounds: Box, obstacles: readonly Obstacle[], gap = 8): { x: number; y: number } {
  const fitX = (x: number) => Math.round(Math.max(bounds.x + gap, Math.min(bounds.x + bounds.w - size.w - gap, x)));
  const fitY = (y: number) => Math.round(Math.max(bounds.y, Math.min(Math.max(bounds.y, bounds.y + bounds.h - size.h - gap), y)));
  const xs = new Set([fitX(usual.x)]), ys = new Set([fitY(usual.y)]);
  for (const o of obstacles) {
    for (const x of [o.x, o.x + gap, o.x - size.w - gap, o.x + o.w + gap, o.x + o.w - size.w, o.x + o.w - size.w - gap]) xs.add(fitX(x));
    for (const y of [o.y + gap, o.y - size.h - gap, o.y + o.h + gap, o.y + o.h - size.h - gap]) ys.add(fitY(y));
  }
  const area = Math.max(1, size.w * size.h);
  const cost = (x: number, y: number) => {
    const box = { x, y, ...size };
    const covered = obstacles.reduce((sum, o) => sum + o.weight * overlap(box, o), 0) / area;
    return covered + 0.02 * (Math.abs(x - fitX(usual.x)) / Math.max(1, bounds.w) + Math.abs(y - fitY(usual.y)) / Math.max(1, bounds.h));
  };
  let best = { x: fitX(usual.x), y: fitY(usual.y) };
  let least = cost(best.x, best.y) - 0.1;
  for (const x of xs) for (const y of ys) {
    const c = cost(x, y);
    if (c < least) {
      least = c;
      best = { x, y };
    }
  }
  return best;
}

let paperOnScreen: () => Box | null = () => null;
/** The workspace says where the canvas is on the page */
export function setPaperOnScreen(read: () => Box | null): () => void {
  paperOnScreen = read;
  return () => { if (paperOnScreen === read) paperOnScreen = () => null; };
}

/** What is on the page now; covering the drawing is the worst, an empty corner next to it costs almost nothing */
function pageObstacles(self: Element | null): Obstacle[] {
  const out: Obstacle[] = [];
  const add = (selector: string, weight: number) => {
    for (const el of document.querySelectorAll(selector)) {
      if (el === self) continue;
      const { x, y, width: w, height: h } = el.getBoundingClientRect();
      if (w > 0 && h > 0) out.push({ x, y, w, h, weight });
    }
  };
  add('[data-dock-side="left"]', 1);
  add('[data-dock-side="left"] [data-panel="color"]', 0.5);
  add('[data-dock-side="right"]', 2);
  add('[data-dock-side="bottom"]', 2);
  add('[data-anim-timeline="true"]', 8);
  add('[data-workspace-entry="left-tools"]', 3);
  add('[data-workspace-entry="options"]', 8);
  add('.atelier-canvas-viewport', 0.3);
  add('[data-tool-window], [data-testid="xsheet-drawer"]', 3);
  const paper = paperOnScreen();
  const view = document.querySelector('.atelier-canvas-viewport')?.getBoundingClientRect();
  if (paper && view) {
    const x = Math.max(paper.x, view.x), y = Math.max(paper.y, view.y);
    const w = Math.min(paper.x + paper.w, view.right) - x, h = Math.min(paper.y + paper.h, view.bottom) - y;
    if (w > 0 && h > 0) out.push({ x, y, w, h, weight: 5 });
  }
  return out;
}

export function placeOnPage(size: { w: number; h: number }, usual: { x: number; y: number }, top: number, self: Element | null): { x: number; y: number } {
  // Not over the canvas tabs at the very bottom
  const bottom = document.querySelector('[data-dock-center]')?.getBoundingClientRect().bottom || window.innerHeight;
  return placeWindow(size, usual, { x: 0, y: top, w: window.innerWidth, h: bottom - top }, pageObstacles(self));
}
