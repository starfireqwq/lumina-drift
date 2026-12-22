import assert from 'node:assert/strict';
import test from 'node:test';
import type { LayerModel } from '@atelier/shared';
import { replaceLayer } from '../src/utils/replaceLayer';

test('a changed setting never moves a layer after one below it was deleted', () => {
  const list = ['a', 'b', 'c'].map((id, i) => ({ id, sortOrder: (i + 2) * 10, opacity: 1 })) as LayerModel[];
  const next = replaceLayer(list, { ...list[2], sortOrder: 20, opacity: 0.5 });
  assert.deepEqual(next.map((l) => [l.id, l.sortOrder, l.opacity]), [['a', 20, 1], ['b', 30, 1], ['c', 40, 0.5]]);
});
