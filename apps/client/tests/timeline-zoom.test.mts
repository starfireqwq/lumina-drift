import test from 'node:test';
import assert from 'node:assert/strict';
import { clampCell, timelineRulerStep, TIMELINE_CELL_MAX, TIMELINE_CELL_MIN } from '../src/utils/timelineZoom.ts';

test('default width labels every frame like before', () => {
  assert.deepEqual(timelineRulerStep(36, 24), { every: 1, seconds: false });
});

test('zooming out labels every a few frames, then whole seconds', () => {
  assert.deepEqual(timelineRulerStep(18, 24), { every: 2, seconds: false });
  assert.deepEqual(timelineRulerStep(7, 24), { every: 6, seconds: false });
  assert.deepEqual(timelineRulerStep(3.5, 24), { every: 24, seconds: true });
  assert.deepEqual(timelineRulerStep(6.7, 12), { every: 12, seconds: true });
  assert.deepEqual(timelineRulerStep(6.7, 30), { every: 5, seconds: false });
  assert.deepEqual(timelineRulerStep(2.5, 24), { every: 24, seconds: true });
  assert.deepEqual(timelineRulerStep(1, 24), { every: 48, seconds: true });
});

test('low frame rates switch to seconds before a label spans half a second', () => {
  assert.deepEqual(timelineRulerStep(10, 8), { every: 8, seconds: true });
});

test('cell width is clamped to the zoom range', () => {
  assert.equal(clampCell(0.5), TIMELINE_CELL_MIN);
  assert.equal(clampCell(500), TIMELINE_CELL_MAX);
  assert.equal(clampCell(12.345), 12.3);
});
