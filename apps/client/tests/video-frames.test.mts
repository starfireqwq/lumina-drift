import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_VIDEO_FRAMES, videoFrameTimes } from '../src/utils/videoFrames.ts';

test('one moment per timeline frame, sampled mid-frame', () => {
  assert.deepEqual(videoFrameTimes(0, 0.5, 10, 1), [0.05, 0.15, 0.25, 0.35, 0.45]);
});

test('on 2s takes every other frame from the start time', () => {
  assert.deepEqual(videoFrameTimes(1, 1.5, 10, 2), [1.05, 1.25, 1.45]);
});

test('empty or reversed ranges give nothing; long ones are capped', () => {
  assert.deepEqual(videoFrameTimes(2, 1, 12, 1), []);
  assert.equal(videoFrameTimes(0, 3600, 24, 1).length, MAX_VIDEO_FRAMES);
});
