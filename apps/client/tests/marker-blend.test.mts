import test from 'node:test';
import assert from 'node:assert/strict';
import { markerDab, markerColorBlendFactors, type Premultiplied } from '../src/engine/markerBlend.ts';

const near = (a: number[], b: number[], eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);
const red: [number, number, number] = [1, 0, 0];
const blue: [number, number, number] = [0, 0, 1];

test('overlapping dabs never build past the stroke strength', () => {
  let px: Premultiplied = [0, 0, 0, 0];
  for (let i = 0; i < 20; i++) px = markerDab(px, red, 1, 0.4);
  assert.ok(near(px, [0.4, 0, 0, 0.4]));
});

test('low opacity over opaque paint still replaces the colour cleanly', () => {
  const px = markerDab([0, 0, 1, 1], red, 1, 0.2);
  assert.ok(near(px, [1, 0, 0, 1]));
});

test('soft edges on empty canvas keep the pure brush colour', () => {
  let px: Premultiplied = [0, 0, 0, 0];
  px = markerDab(px, red, 0.3, 0.8);
  assert.ok(near([px[0] / px[3], px[1] / px[3], px[2] / px[3]], red));
  px = markerDab(px, red, 0.6, 0.8);
  assert.ok(near(px, [0.48, 0, 0, 0.48]));
});

test('alpha lock only recolours, transparent pixels stay empty', () => {
  assert.ok(near(markerDab([0, 0, 0, 0], red, 1, 1, true), [0, 0, 0, 0]));
  const half = markerDab([0, 0, 0.5, 0.5], blue.map(() => 0) as [number, number, number], 1, 1, true);
  assert.equal(half[3], 0.5);
});

test('result stays valid premultiplied colour', () => {
  for (let i = 0; i < 500; i++) {
    const a = Math.random();
    const dst: Premultiplied = [Math.random() * a, Math.random() * a, Math.random() * a, a];
    const out = markerDab(dst, [Math.random(), Math.random(), Math.random()], Math.random(), Math.random(), Math.random() < 0.3);
    for (let c = 0; c < 3; c++) assert.ok(out[c] <= out[3] + 1e-9 && out[c] >= 0);
  }
});

test('GL factors keep destination alpha in the colour pass', () => {
  const gl = { DST_ALPHA: 1, ONE_MINUS_SRC_ALPHA: 2, ZERO: 3, ONE: 4 };
  assert.deepEqual(markerColorBlendFactors(gl as never), [1, 2, 3, 4]);
});
