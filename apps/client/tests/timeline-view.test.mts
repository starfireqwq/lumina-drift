import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampTimelineHeight, edgeScrollSpeed, fingerCelHandle, fingerOnEdge, fitCellWidth, flingVelocity, frameAtOffset, moveRangeEdge, panAxis, rangeBetween, scrollForAnchor,
  timelineWheelAction, wheelFrameSteps, wheelPixels,
} from '../src/utils/timelineView.ts';

const keys = (k: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...k });

test('the wheel runs along the time, and each key gives it another job', () => {
  assert.equal(timelineWheelAction(keys(), false), 'time');
  assert.equal(timelineWheelAction(keys(), true), 'tracks');
  assert.equal(timelineWheelAction(keys({ shiftKey: true }), false), 'tracks');
  assert.equal(timelineWheelAction(keys({ ctrlKey: true }), true), 'zoom');
  assert.equal(timelineWheelAction(keys({ metaKey: true, shiftKey: true }), false), 'zoom');
  assert.equal(timelineWheelAction(keys({ altKey: true }), false), 'step');
});

test('wheels that report lines or pages are turned into px', () => {
  assert.deepEqual(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }), { x: 0, y: 99 });
  assert.deepEqual(wheelPixels({ deltaX: 2, deltaY: -5, deltaMode: 0 }), { x: 2, y: -5 });
});

test('one mouse notch is one frame, small touchpad turns add up', () => {
  assert.deepEqual(wheelFrameSteps(0, 120), { steps: 1, rest: 0 });
  assert.deepEqual(wheelFrameSteps(0, -100), { steps: -1, rest: 0 });
  let rest = 0, total = 0;
  for (let i = 0; i < 12; i++) {
    const r = wheelFrameSteps(rest, 10);
    rest = r.rest;
    total += r.steps;
  }
  assert.equal(total, 2);
  assert.deepEqual(wheelFrameSteps(50, -10), { steps: 0, rest: -10 }, 'turning back does not have to undo the remainder first');
});

test('zooming keeps the frame under the pointer where it is', () => {
  const frame = frameAtOffset(900, 500, 120, 36);
  for (const cell of [3, 12.5, 72]) {
    const left = scrollForAnchor(frame, 500, 120, cell);
    if (left > 0) assert.ok(Math.abs(frameAtOffset(left, 500, 120, cell) - frame) < 1e-9);
  }
  assert.equal(scrollForAnchor(2, 500, 120, 3), 0, 'never before the first frame');
});

test('fitting puts the last frame inside the visible width', () => {
  const cell = fitCellWidth(48, 1000, 120);
  assert.ok(120 + 48 * cell <= 1000);
  assert.ok(cell > 15);
  assert.ok(Number.isFinite(fitCellWidth(0, 50, 120)));
});

test('a drag held near a side scrolls that way, faster further out', () => {
  assert.equal(edgeScrollSpeed(500, 100, 900), 0);
  assert.ok(edgeScrollSpeed(890, 100, 900) > 0);
  assert.ok(edgeScrollSpeed(105, 100, 900) < 0);
  assert.ok(edgeScrollSpeed(960, 100, 900) > edgeScrollSpeed(880, 100, 900));
  assert.equal(edgeScrollSpeed(5000, 100, 900), 24);
});

test('a swipe keeps to its axis, and a finger that rested does not fling', () => {
  assert.equal(panAxis(20, 3), 'x');
  assert.equal(panAxis(-2, 20), 'y');
  assert.equal(panAxis(10, 9), 'both');
  const samples = [0, 16, 32, 48].map((t) => ({ t, x: t * 2, y: 0 }));
  assert.deepEqual(flingVelocity(samples, 50), { x: 2, y: 0 });
  assert.deepEqual(flingVelocity(samples, 400), { x: 0, y: 0 });
});

test('range ends stop at each other and inside the timeline', () => {
  assert.deepEqual(rangeBetween(9, 4), { start: 4, end: 9 });
  assert.deepEqual(moveRangeEdge({ start: 4, end: 9 }, 'start', 30, 24), { start: 9, end: 9 });
  assert.deepEqual(moveRangeEdge({ start: 4, end: 9 }, 'end', 1, 24), { start: 4, end: 4 });
  assert.deepEqual(moveRangeEdge({ start: 4, end: 9 }, 'end', 99, 24), { start: 4, end: 23 });
});

test('the timeline height leaves room for one track and for the canvas', () => {
  assert.equal(clampTimelineHeight(20, 900), 120);
  assert.equal(clampTimelineHeight(5000, 900), 630);
  assert.equal(clampTimelineHeight(200, 150), 120);
});

test('a finger takes what is under it, not the small handle beside it', () => {
  const cel = { left: 100, right: 136, top: 50 };
  assert.equal(fingerCelHandle(118, 57, cel), 'move');
  assert.equal(fingerCelHandle(118, 80, cel), null);
  assert.equal(fingerCelHandle(130, 80, cel), 'hold');
  assert.equal(fingerCelHandle(130, 57, cel), 'hold');
  const long = { left: 0, right: 400, top: 50 };
  assert.equal(fingerCelHandle(380, 80, long), null);
  assert.equal(fingerCelHandle(386, 80, long), 'hold');
  assert.equal(fingerOnEdge(10, long, 'start'), true);
  assert.equal(fingerOnEdge(30, long, 'start'), false);
  assert.equal(fingerOnEdge(390, long, 'end'), true);
});
