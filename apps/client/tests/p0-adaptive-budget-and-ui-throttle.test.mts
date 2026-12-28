import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAdaptiveHydrateBudgetMs, computeDiskRestoreConcurrency, createTrailingThrottle,
  estimateFrameIntervalMs, HydrateFrameTracker, sortHydrateTilesByPriority,
} from '../src/engine/layerManager/hydrateBudget.ts';

test('T3 frame samples ignore pauses and tolerate missed frames', () => {
  assert.equal(estimateFrameIntervalMs([]), 1000 / 60);
  assert.equal(estimateFrameIntervalMs([0, -1, NaN, 8.33, 8.33, 16.67, 500]), 8.33);
  const tracker = new HydrateFrameTracker();
  tracker.record(0);
  tracker.record(8);
  assert.equal(tracker.record(500), 8);
  for (let i = 1; i <= 12; i++) tracker.record(500 + i * 16);
  assert.equal(tracker.record(708), 16);
});

test('T3 budgets adapt to refresh, pressure, drawing and constrained devices', () => {
  for (const [frameIntervalMs, min, base, max] of [
    [8.33, 1, 1.5, 2], [10.5, 1, 1.5, 2], [11.11, 1.2, 2, 2.5],
    [13, 1.2, 2, 2.5], [16.67, 2, 3.2, 4],
  ]) {
    const budget = (gpuPressureRatio: number, isConstrained = false, isActivelyDrawing = false) =>
      computeAdaptiveHydrateBudgetMs({ frameIntervalMs, gpuPressureRatio, isConstrained, isActivelyDrawing });
    assert.equal(budget(0.5), base);
    assert.equal(budget(0.1), max);
    assert.equal(budget(0.95), min);
    assert.equal(budget(0.5, false, true), min);
    assert.ok(budget(0.5, true) >= min && budget(0.5, true) < base);
    if (frameIntervalMs > 13) assert.equal(budget(0.5, true), 2.2);
  }
});

test('T4 disk restore limits tighten on fast displays and constrained devices', () => {
  assert.equal(computeDiskRestoreConcurrency(false, 16.67), 6);
  for (const [constrained, interval] of [[true, 16.67], [true, 8.33], [false, 8.33]] as const) {
    const count = computeDiskRestoreConcurrency(constrained, interval);
    assert.ok(count >= 2 && count <= 4);
  }
});

test('T4 nearest tile first, forward before backward at equal distance', () => {
  const tiles = [-1, 2, 1, 0].map(col => ({ col, row: -3 }));
  assert.deepEqual(sortHydrateTilesByPriority(tiles, 0, -3, 1, 0).map(t => t.col), [0, 1, -1, 2]);
  assert.deepEqual(sortHydrateTilesByPriority(tiles, 0, -3, -1, 0).map(t => t.col), [0, -1, 1, 2]);
});

test('T7 120 Hz zoom delivers at most once per 80 ms and preserves the last value', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const calls: { time: number; value: number }[] = [];
  const zoom = createTrailingThrottle<number>(value => calls.push({ time: Date.now(), value }), 80, Date.now);
  for (let i = 0; i < 120; i++) {
    t.mock.timers.tick(1000 + Math.round(i * 1000 / 120) - Date.now());
    zoom.push(i === 119 ? 137.9 : i);
  }
  assert.ok(calls.length >= 10 && calls.length <= 20);
  assert.notEqual(calls.at(-1)?.value, 137.9);
  t.mock.timers.tick(80);
  assert.equal(calls.at(-1)?.value, 137.9);
  assert.ok(calls.every((call, i) => !i || call.time - calls[i - 1].time >= 80));
  zoom.push(200);
  zoom.cancel();
  t.mock.timers.tick(100);
  assert.equal(calls.at(-1)?.value, 137.9);
});
