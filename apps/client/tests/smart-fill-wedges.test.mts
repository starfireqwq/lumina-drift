import assert from 'node:assert/strict';
import { test } from 'node:test';
import { absorbNarrowPockets, computeSmartEncloseFillMask, pointInPolygon, rasterizePolygonEvenOdd } from '@atelier/shared';

/** Opaque black 2 px line from (x0, y0) to (x1, y1) on a transparent RGBA buffer. */
function line(px: Uint8Array, w: number, x0: number, y0: number, x1: number, y1: number) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  for (let s = 0; s <= steps; s++) {
    const x = Math.round(x0 + (x1 - x0) * s / steps);
    const y = Math.round(y0 + (y1 - y0) * s / steps);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) px.set([0, 0, 0, 255], ((y + dy) * w + x + dx) * 4);
  }
}

test('scanline lasso matches pointInPolygon', () => {
  const poly = [{ x: 3.2, y: 1.7 }, { x: 40.5, y: 9.1 }, { x: 20, y: 22 }, { x: 33, y: 38.6 }, { x: 2, y: 30 }];
  const mask = rasterizePolygonEvenOdd(poly, 0, 0, 44, 42);
  for (let y = 0; y < 42; y++) for (let x = 0; x < 44; x++) {
    assert.equal(mask[y * 44 + x], Number(pointInPolygon(x + 0.5, y + 0.5, poly)), `pixel ${x},${y}`);
  }
});

test('enclose & fill fills the wedge where two strokes converge', () => {
  const w = 120, h = 80;
  const px = new Uint8Array(w * h * 4);
  // A closed box with two strokes inside meeting at a sharp angle (a narrow wedge between them).
  line(px, w, 10, 10, 110, 10); line(px, w, 110, 10, 110, 70); line(px, w, 110, 70, 10, 70); line(px, w, 10, 70, 10, 10);
  line(px, w, 20, 60, 100, 20); line(px, w, 20, 60, 100, 28);
  const lasso = [{ x: 2, y: 2 }, { x: 118, y: 2 }, { x: 118, y: 78 }, { x: 2, y: 78 }];
  const mask = computeSmartEncloseFillMask(lasso, px, w, h, { gapClosingRadius: 4, expandRadius: 2 });
  // Inside the wedge, a few px from its tip, the opening is narrower than the gap closing.
  for (const [x, y] of [[40, 51], [60, 41], [90, 27]]) {
    if (px[(y * w + x) * 4 + 3]) continue;
    assert.equal(mask.data[y * w + x], 255, `wedge pixel ${x},${y} is filled`);
  }
  assert.equal(mask.data[5 * w + 5], 0, 'outside the box stays empty');
});

test('enclose & fill treats the canvas edge as a wall', () => {
  const w = 60, h = 40;
  const px = new Uint8Array(w * h * 4);
  // Two strokes run off the right edge of the canvas: the strip between them is open only there.
  line(px, w, 10, 10, 58, 10); line(px, w, 10, 30, 58, 30); line(px, w, 10, 10, 10, 30);
  const lasso = [{ x: 5, y: 5 }, { x: 70, y: 5 }, { x: 70, y: 36 }, { x: 5, y: 36 }];
  const open = computeSmartEncloseFillMask(lasso, px, w, h, { gapClosingRadius: 0, expandRadius: 0 });
  assert.equal(open.data[20 * w + 40], 0);
  const walled = computeSmartEncloseFillMask(lasso, px, w, h, {
    gapClosingRadius: 0, expandRadius: 0, canvasEdges: { right: true },
  });
  assert.equal(walled.data[20 * w + 40], 255);
  assert.equal(walled.data[20 * w + 59], 255, 'reaches the canvas edge');
});

test('bucket sliver absorption takes thin pockets next to the fill only', () => {
  const w = 80, h = 60;
  const px = new Uint8Array(w * h * 4);
  // A 3 px wide closed sliver (rows 20..22) right above the fill, and a wide closed room further away.
  line(px, w, 10, 18, 70, 18); line(px, w, 10, 23, 70, 23); line(px, w, 10, 18, 10, 23); line(px, w, 70, 18, 70, 23);
  const mask = new Uint8Array(w * h);
  for (let y = 25; y < 60; y++) for (let x = 0; x < w; x++) mask[y * w + x] = 255;
  for (let x = 0; x < w; x++) { mask[0 * w + x] = 0; }
  const added = absorbNarrowPockets(px, mask, w, h, {
    seed: [0, 0, 0, 0], tolerance: 0, radius: 3,
    canvasEdges: { left: true, top: true, right: true, bottom: true },
  });
  assert.ok(added > 0);
  assert.equal(mask[21 * w + 40], 255, 'the sliver is absorbed');
  assert.equal(mask[5 * w + 40], 0, 'the wide area above stays out');
});

test('under-line expansion stops at the middle of an outline', () => {
  const w = 60, h = 60;
  const px = new Uint8Array(w * h * 4);
  // A 6 px thick square outline (columns/rows 10..15 and 44..49), open space outside it.
  for (let y = 10; y < 50; y++) for (let x = 10; x < 50; x++) {
    if (x < 16 || x > 43 || y < 16 || y > 43) px.set([0, 0, 0, 255], (y * w + x) * 4);
  }
  const lasso = [{ x: 2, y: 2 }, { x: 58, y: 2 }, { x: 58, y: 58 }, { x: 2, y: 58 }];
  const mask = computeSmartEncloseFillMask(lasso, px, w, h, { gapClosingRadius: 0, expandRadius: 6 });
  assert.equal(mask.data[30 * w + 30], 255, 'inside is filled');
  assert.equal(mask.data[30 * w + 14], 255, 'inner half of the line is covered');
  assert.equal(mask.data[30 * w + 11], 0, 'outer half of the line is not');
  assert.equal(mask.data[30 * w + 5], 0, 'outside stays empty');
});
