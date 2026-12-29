import assert from 'node:assert/strict';
import test from 'node:test';
import { computeHorizontalScrollHints as hints } from '../src/components/workspace/timelineToolbarScroll.ts';

test('invalid, fitting and near-fitting widths hide both arrows', () => {
  const none = { canScrollLeft: false, canScrollRight: false, hasOverflow: false };
  for (const width of [0, -1, NaN, Infinity]) {
    assert.deepEqual(hints(10, width, 300), none);
    assert.deepEqual(hints(10, 100, width), none);
  }
  for (const width of [90, 100, 102]) assert.deepEqual(hints(10, 100, width), none);
});

test('arrows follow fractional positions, overscroll and custom tolerance', () => {
  const start = { canScrollLeft: false, canScrollRight: true, hasOverflow: true };
  const middle = { ...start, canScrollLeft: true };
  const end = { ...middle, canScrollRight: false };
  for (const x of [-20, 0, 2]) assert.deepEqual(hints(x, 100, 300), start);
  for (const x of [2.1, 100, 197.9]) assert.deepEqual(hints(x, 100, 300), middle);
  for (const x of [198, 200, 222]) assert.deepEqual(hints(x, 100, 300), end);
  assert.deepEqual(hints(1, 100, 300, 0), middle);
});
