import test from 'node:test';
import assert from 'node:assert/strict';
import { planRasterIntersectErase } from '../src/engine/rasterIntersectErase.ts';

/** Anti-aliased line from (x0,y0) to (x1,y1), width tapering w0→w1, drawn into an alpha map (max). */
export function drawLine(a: Uint8Array, W: number, H: number, x0: number, y0: number, x1: number, y1: number, w0: number, w1 = w0) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = Math.max(0, Math.min(1, ((x + 0.5 - x0) * dx + (y + 0.5 - y0) * dy) / len2));
      const d = Math.hypot(x + 0.5 - (x0 + t * dx), y + 0.5 - (y0 + t * dy));
      const r = (w0 + (w1 - w0) * t) / 2;
      const cov = Math.max(0, Math.min(1, r + 0.5 - d));
      const i = y * W + x;
      a[i] = Math.max(a[i], Math.round(cov * 255));
    }
  }
}

const W = 200;
const H = 200;
const erased = (plan: ReturnType<typeof planRasterIntersectErase>, x: number, y: number) =>
  plan.kind === 'erase' && plan.mask[y * W + x] === 255;
const leftOver = (alpha: Uint8Array, plan: ReturnType<typeof planRasterIntersectErase>, x0: number, y0: number, x1: number, y1: number) => {
  let max = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * W + x;
    if (!(plan.kind === 'erase' && plan.mask[i])) max = Math.max(max, alpha[i]);
  }
  return max;
};

test('the overshoot past a crossing goes, the crossing line keeps every pixel', () => {
  const horiz = new Uint8Array(W * H);
  const vert = new Uint8Array(W * H);
  drawLine(horiz, W, H, 20, 60, 180, 64, 6);
  drawLine(vert, W, H, 100, 15, 102, 185, 8);
  const alpha = horiz.map((v, i) => Math.max(v, vert[i]));
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, x: 160, y: 63, radius: 6 });
  assert.equal(plan.kind, 'erase');
  assert.ok(plan.kind === 'erase' && !plan.whole);
  // Nothing of the overshoot is left, not even faint edge pixels
  assert.equal(leftOver(alpha, plan, 108, 50, 190, 75), 0);
  // The left part stays
  assert.ok(!erased(plan, 50, 61) && !erased(plan, 90, 62));
  // The vertical line keeps all of its own ink (incl. where the horizontal line crossed it)
  for (let i = 0; i < W * H; i++) {
    if (vert[i] >= 96 && plan.kind === 'erase') assert.equal(plan.mask[i], 0, `vertical pixel ${i % W},${Math.floor(i / W)} erased`);
  }
});

test('a line that crosses nothing is erased whole', () => {
  const alpha = new Uint8Array(W * H);
  drawLine(alpha, W, H, 30, 40, 170, 120, 5);
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, x: 100, y: 80, radius: 6 });
  assert.ok(plan.kind === 'erase' && plan.whole);
  assert.equal(leftOver(alpha, plan, 0, 0, W, H), 0);
});

test('a tap away from any line does nothing', () => {
  const alpha = new Uint8Array(W * H);
  drawLine(alpha, W, H, 30, 40, 170, 40, 5);
  assert.equal(planRasterIntersectErase({ width: W, height: H, alpha, x: 100, y: 120, radius: 6 }).kind, 'none');
});

test('a crossing line on another layer cuts the line, and is never erased', () => {
  const alpha = new Uint8Array(W * H);
  const cutter = new Uint8Array(W * H);
  drawLine(alpha, W, H, 20, 60, 180, 64, 6);
  drawLine(cutter, W, H, 100, 15, 102, 185, 8);
  const alone = planRasterIntersectErase({ width: W, height: H, alpha, x: 160, y: 63, radius: 6 });
  assert.ok(alone.kind === 'erase' && alone.whole, 'without the other layer the whole line goes');
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, cutter, x: 160, y: 63, radius: 6 });
  assert.ok(plan.kind === 'erase' && !plan.whole);
  assert.equal(leftOver(alpha, plan, 108, 50, 190, 75), 0);
  assert.ok(!erased(plan, 50, 61) && !erased(plan, 90, 62));
});

test('a tapered line between two crossings loses only the tapped run', () => {
  const alpha = new Uint8Array(W * H);
  drawLine(alpha, W, H, 10, 100, 190, 100, 2, 10);
  drawLine(alpha, W, H, 70, 20, 70, 180, 5);
  drawLine(alpha, W, H, 130, 20, 130, 180, 5);
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, x: 100, y: 100, radius: 5 });
  assert.ok(plan.kind === 'erase' && !plan.whole);
  // At most a pixel of the run is left beside each crossing line
  assert.equal(leftOver(alpha, plan, 76, 90, 124, 110), 0);
  assert.ok(!erased(plan, 40, 100) && !erased(plan, 160, 100), 'both outer runs stay');
  assert.ok(!erased(plan, 70, 60) && !erased(plan, 130, 140), 'the crossing lines stay');
});

test('a line leaving the window asks for a larger one', () => {
  const alpha = new Uint8Array(W * H);
  drawLine(alpha, W, H, -20, 100, 220, 100, 5);
  assert.equal(planRasterIntersectErase({ width: W, height: H, alpha, x: 100, y: 100, radius: 5 }).kind, 'grow');
});

/** A straight line, a crossing line, and a line that runs along the straight one for a stretch. */
function sharedStretchScene() {
  const line = new Uint8Array(W * H);
  const along = new Uint8Array(W * H);
  const cross = new Uint8Array(W * H);
  drawLine(line, W, H, 10, 60, 190, 60, 5);
  drawLine(cross, W, H, 30, 20, 30, 120, 5);
  drawLine(along, W, H, 10, 92, 90, 61, 5);
  drawLine(along, W, H, 90, 61, 130, 61, 5);
  drawLine(along, W, H, 130, 61, 190, 92, 5);
  const alpha = line.map((v, i) => Math.max(v, along[i], cross[i]));
  return { alpha, along };
}

test('while dragging, a stretch two lines share is left alone', () => {
  const { alpha } = sharedStretchScene();
  assert.equal(planRasterIntersectErase({ width: W, height: H, alpha, x: 110, y: 61, radius: 3 }).kind, 'erase');
  assert.equal(planRasterIntersectErase({ width: W, height: H, alpha, x: 110, y: 61, radius: 3, dragging: true }).kind, 'none');
  // Right at a crossing it is unclear which run is meant: the drag taps again past it
  assert.equal(planRasterIntersectErase({ width: W, height: H, alpha, x: 30, y: 60, radius: 3, dragging: true }).kind, 'none');
});

test('where a line parts from the one it ran along, its ink poking out there goes', () => {
  const { alpha, along } = sharedStretchScene();
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, x: 60, y: 60, radius: 3, dragging: true });
  assert.equal(plan.kind, 'erase');
  if (plan.kind !== 'erase') return;
  // Beside the parting (x 78..94) the straight line's own ink above the other line is gone
  for (let y = 50; y < 62; y++) {
    for (let x = 80; x < 94; x++) {
      const i = y * W + x;
      if (along[i] === 0 && alpha[i] >= 96) assert.equal(plan.mask[i], 255, `pixel ${x},${y} left`);
    }
  }
  // The other line keeps its solid pixels, before and along the shared stretch
  let lost = 0;
  for (let i = 0; i < W * H; i++) if (along[i] >= 200 && plan.mask[i]) lost++;
  assert.ok(lost <= 2, `${lost} pixels of the other line erased`);
});

test('the crossing is repainted from the kept line beside it', () => {
  const horiz = new Uint8Array(W * H);
  const vert = new Uint8Array(W * H);
  drawLine(horiz, W, H, 20, 60, 180, 64, 6);
  drawLine(vert, W, H, 100, 15, 102, 185, 8);
  // See-through lines: darker where they overlap
  const alpha = horiz.map((v, i) => Math.min(255, Math.round(v * 0.6 + vert[i] * 0.6 - (v * vert[i] * 0.36) / 255)));
  const plan = planRasterIntersectErase({ width: W, height: H, alpha, x: 160, y: 63, radius: 6 });
  assert.equal(plan.kind, 'erase');
  if (plan.kind !== 'erase') return;
  assert.ok(plan.healTo.length > 0);
  for (let k = 0; k < plan.healTo.length; k++) {
    const to = plan.healTo[k];
    const from = plan.healFrom[k];
    assert.equal(plan.mask[to], 0);
    // Taken from the kept line, away from the overshoot
    assert.ok(vert[from] > 0 && horiz[from] === 0, `heal source ${from % W},${Math.floor(from / W)}`);
    assert.ok(Math.abs((to % W) - (from % W)) <= 3);
  }
});
