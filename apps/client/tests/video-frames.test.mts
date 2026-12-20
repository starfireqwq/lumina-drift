import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_VIDEO_FRAMES, planVideoFrameSamples, videoFrameTimes } from '../src/utils/videoFrames.ts';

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

test('planVideoFrameSamples supports explicit import FPS with realtime hold sync', () => {
  const plan = planVideoFrameSamples({
    start: 0,
    end: 1,
    timelineFps: 24,
    mode: 'fps',
    importFps: 8,
    keepRealtimeHold: true,
  });
  assert.equal(plan.times.length, 8);
  assert.equal(plan.hold, 3);
  assert.equal(plan.sampleFps, 8);
});

test('planVideoFrameSamples allows tight 1-frame placement when keepRealtimeHold is false', () => {
  const plan = planVideoFrameSamples({
    start: 0,
    end: 1,
    timelineFps: 24,
    mode: 'fps',
    importFps: 6,
    keepRealtimeHold: false,
  });
  assert.equal(plan.times.length, 6);
  assert.equal(plan.hold, 1);
});

test('planVideoFrameSamples preserves step mode behavior', () => {
  const plan = planVideoFrameSamples({
    start: 0,
    end: 1,
    timelineFps: 12,
    mode: 'step',
    step: 3,
  });
  assert.equal(plan.times.length, 4);
  assert.equal(plan.hold, 3);
  assert.equal(plan.sampleFps, 4);
});
