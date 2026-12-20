import test from 'node:test';
import assert from 'node:assert/strict';
import { shotFitTransform } from '../src/engine/shotInterop.ts';

test('a file of another size is centred, or scaled to fit and centred', () => {
  assert.deepEqual(shotFitTransform(1000, 500, 2000, 1000, 'center'), { scale: 1, x: 500, y: 250 });
  assert.deepEqual(shotFitTransform(1000, 500, 2000, 1000, 'fit'), { scale: 2, x: 0, y: 0 });
  assert.deepEqual(shotFitTransform(4000, 1000, 2000, 2000, 'fit'), { scale: 0.5, x: 0, y: 750 });
  assert.deepEqual(shotFitTransform(4000, 1000, 2000, 2000, 'center'), { scale: 1, x: -1000, y: 500 });
});
