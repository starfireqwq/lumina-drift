import assert from 'node:assert/strict';
import test from 'node:test';
import { rasterizeLassoMask } from '@atelier/shared';
import {
  applyMaskRectPatch, combineSelectionMasks, computeMaskBoundsAndCount, featherMaskBuffer,
  rasterizeEllipseMask, rasterizeRectMask, type SelectionCombineOpMode,
} from '../src/engine/selectionMaskOps.ts';

const W = 160, H = 120;
const soft = (m: ReturnType<typeof rasterizeRectMask>, r = 4) => computeMaskBoundsAndCount(featherMaskBuffer(m.data, W, H, r, m.bounds), W, H);
const shapes = {
  rect: rasterizeRectMask(20, 15, 70, 60, W, H),
  ellipse: rasterizeEllipseMask(50, 30, 90, 70, W, H),
  lasso: rasterizeLassoMask([{ x: 10, y: 100 }, { x: 80, y: 5 }, { x: 150, y: 95 }], W, H),
  softEllipse: soft(rasterizeEllipseMask(40, 20, 80, 80, W, H)),
  softRect: soft(rasterizeRectMask(30, 40, 90, 50, W, H)),
  far: rasterizeRectMask(130, 100, 20, 15, W, H),
};
const answer: Record<SelectionCombineOpMode, (a: number, b: number) => number> = {
  replace: (_, b) => b,
  add: (a, b) => Math.max(a, b),
  subtract: (a, b) => Math.round(a * (1 - b / 255)),
  intersect: (a, b) => Math.min(a, b),
};

test('all four operations match a pixel by pixel answer for every pair of shapes', () => {
  for (const [an, a] of Object.entries(shapes)) for (const [bn, b] of Object.entries(shapes)) {
    for (const mode of Object.keys(answer) as SelectionCombineOpMode[]) {
      const before = a.data.slice();
      const got = combineSelectionMasks(a, b, mode);
      const want = computeMaskBoundsAndCount(a.data.map((v, i) => answer[mode](v, b.data[i])), W, H);
      assert.deepEqual(got.data, want.data, `${an} ${mode} ${bn}`);
      assert.equal(got.activePixelCount, want.activePixelCount, `${an} ${mode} ${bn} count`);
      if (mode !== 'replace') assert.deepEqual(got.bounds, want.bounds, `${an} ${mode} ${bn} bounds`);
      assert.deepEqual(a.data, before, 'the current selection is not changed in place');
    }
  }
});

test('soft edges stay soft where two soft selections meet', () => {
  const { data } = combineSelectionMasks(shapes.softEllipse, shapes.softRect, 'intersect');
  // The hard cut would jump by 255; the inputs themselves never jump by more than this
  const steepest = (d: Uint8Array) => { let m = 0; for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) m = Math.max(m, Math.abs(d[y * W + x] - d[y * W + x - 1])); return m; };
  assert.ok(steepest(data) <= Math.max(steepest(shapes.softEllipse.data), steepest(shapes.softRect.data)));
  assert.deepEqual(combineSelectionMasks(shapes.softRect, shapes.softRect, 'intersect').data, shapes.softRect.data);
});

test('intersect without a selection takes the new one, and no overlap leaves nothing', () => {
  assert.deepEqual(combineSelectionMasks(null, shapes.rect, 'intersect').data, shapes.rect.data);
  assert.equal(combineSelectionMasks(shapes.rect, shapes.far, 'intersect').activePixelCount, 0);
});

test('a rectangle patch intersects only inside its rectangle', () => {
  const patch = new Uint8Array(30 * 20).fill(100);
  const { data } = applyMaskRectPatch(shapes.rect, W, H, 40, 30, 30, 20, patch, 'intersect');
  shapes.rect.data.forEach((v, i) => {
    const x = i % W, y = Math.floor(i / W), inside = x >= 40 && x < 70 && y >= 30 && y < 50;
    assert.equal(data[i], inside ? Math.min(v, 100) : v);
  });
});
