import assert from 'node:assert/strict';
import test from 'node:test';
import { SelectionEngine } from '../src/engine/SelectionEngine.ts';
import { maskBrushRadius } from '../src/engine/selectionMaskOps.ts';

globalThis.requestAnimationFrame ??= (() => 0) as never;
globalThis.cancelAnimationFrame ??= (() => {}) as never;
const W = 200, H = 60;
const engine = () => new SelectionEngine(W, H);
/** How much of a column is covered, in whole pixels */
const thick = (e: SelectionEngine, x: number) => {
  const mask = e.getMaskData();
  let sum = 0;
  if (mask) for (let y = 0; y < H; y++) sum += mask.data[y * W + x];
  return sum / 255;
};
const line = (e: SelectionEngine, points: Array<[number, number]>, adds = true, hardness = 1, aa = true) => {
  points.forEach(([x, r], i) => (i ? e.addQuickMaskBrushPoint(x, 30, r) : e.startQuickMaskBrush(x, 30, r, adds, hardness, 1, aa)));
  e.finishQuickMaskBrush();
};

test('the brush settings decide how thin a light touch gets', () => {
  const brush = { size: 40, minSize: 4 };
  assert.equal(maskBrushRadius(brush, null), 20, 'a mouse paints the full size');
  assert.equal(maskBrushRadius(brush, 1), 20);
  assert.equal(maskBrushRadius(brush, 0), 2);
  assert.equal(maskBrushRadius(brush, 0.5), 11);
  assert.equal(maskBrushRadius({ ...brush, dynamics: { size: { pressure: true, min: 0.5 } } }, 0), 10);
  assert.equal(maskBrushRadius({ ...brush, dynamics: { size: { pressure: false } } }, 0.1), 20, 'pressure switched off');
  assert.equal(maskBrushRadius({ size: 1, minSize: 1 }, 0), 0.5);
});

test('a line grows and thins evenly with the pressure', () => {
  const e = engine();
  line(e, [[20, 1], [100, 15], [180, 1]]);
  const widths = [30, 60, 100, 140, 170].map((x) => thick(e, x));
  for (const [i, want] of [5.5, 16, 30, 16, 5.5].entries()) assert.ok(Math.abs(widths[i] - want) < 2.2, `${widths} at ${i}`);
  for (let x = 21; x < 180; x++) assert.ok(Math.abs(thick(e, x) - thick(e, x - 1)) < 1.6, `no step at ${x}`);
});

test('a hair-thin line has no gaps and a smooth edge', () => {
  const e = engine();
  e.startQuickMaskBrush(10, 10, 0.5, true, 1, 1);
  e.addQuickMaskBrushPoint(190, 45, 0.5);
  e.finishQuickMaskBrush();
  const mask = e.getMaskData()!;
  let soft = 0;
  for (let x = 12; x < 188; x++) {
    assert.ok(thick(e, x) > 0.6 && thick(e, x) < 2.6, `${x}: ${thick(e, x)}`);
    for (let y = 0; y < H; y++) if (mask.data[y * W + x] % 255) soft++;
  }
  assert.ok(soft > 100);
});

test('erasing thins too, and a brush without smoothing keeps hard pixels', () => {
  const e = engine();
  line(e, [[10, 20], [190, 20]]);
  line(e, [[10, 2], [190, 10]], false);
  assert.ok(Math.abs(thick(e, 30) - 34) < 2.5 && Math.abs(thick(e, 180) - 21) < 2.5, `${thick(e, 30)} ${thick(e, 180)}`);
  const hard = engine();
  line(hard, [[20, 3], [100, 9]], true, 1, false);
  assert.ok(hard.getMaskData()!.data.every((v) => v === 0 || v === 255));
});
