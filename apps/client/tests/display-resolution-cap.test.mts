import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeSafeDisplayResolution, detectConstrainedDevice } from '../src/engine/gpuProfile.ts';

const tablet = (deviceMemory: number) => detectConstrainedDevice({
  userAgent: 'Mozilla/5.0 (Linux; Android 11; Tablet) AppleWebKit/537.36 Chrome/96.0 Safari/537.36',
  deviceMemory, coarsePointer: true, screenMinSide: 800, maxTouchPoints: 5,
});

test('a low-memory tablet draws the canvas at 1× screen pixels', () => {
  assert.equal(computeSafeDisplayResolution(2048, 2048, 2, tablet(3)), 1);
  assert.equal(computeSafeDisplayResolution(2048, 2048, 2, tablet(4)), 1);
});

test('a tablet with more memory keeps the sharper canvas view', () => {
  assert.equal(computeSafeDisplayResolution(2048, 2048, 2, tablet(8)), 1.5);
  assert.equal(computeSafeDisplayResolution(6000, 4000, 2, tablet(8)), 1.25);
});

test('a desktop keeps its full pixel ratio', () => {
  const desktop = detectConstrainedDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', deviceMemory: 8, coarsePointer: false, screenMinSide: 1080, maxTouchPoints: 0 });
  assert.equal(computeSafeDisplayResolution(2048, 2048, 2, desktop), 2);
});
