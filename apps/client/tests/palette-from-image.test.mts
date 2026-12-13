import test from 'node:test';
import assert from 'node:assert/strict';
import { paletteFromPixels } from '../src/utils/paletteFromImage.ts';

const image = (parts: Array<[number, [number, number, number, number]]>) => {
  const px: number[] = [];
  for (const [n, c] of parts) for (let i = 0; i < n; i++) px.push(...c);
  return new Uint8ClampedArray(px);
};

test('flat colours come back, most used first; transparent pixels are skipped', () => {
  const pal = paletteFromPixels(image([[600, [255, 0, 0, 255]], [300, [0, 0, 255, 255]], [100, [0, 255, 0, 255]], [900, [9, 9, 9, 0]]]), 8);
  assert.deepEqual(pal, ['#ff0000', '#0000ff', '#00ff00']);
});

test('near colours merge and the count is respected', () => {
  const pal = paletteFromPixels(image([[500, [200, 200, 200, 255]], [500, [205, 203, 201, 255]], [200, [10, 20, 30, 255]]]), 8);
  assert.equal(pal.length, 2);
  const grads: Array<[number, [number, number, number, number]]> = [];
  for (let i = 0; i < 64; i++) grads.push([10, [i * 4, 255 - i * 4, (i * 37) % 256, 255]]);
  assert.equal(paletteFromPixels(image(grads), 6).length, 6);
});

test('an empty or fully transparent picture gives no colours', () => {
  assert.deepEqual(paletteFromPixels(new Uint8ClampedArray(0)), []);
  assert.deepEqual(paletteFromPixels(image([[10, [1, 2, 3, 0]]])), []);
});
