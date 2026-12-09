import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildColorDropThresholdMap, ThresholdBucketQueue, type ThresholdRect } from '../src/engine/colorDropThresholdMap.ts';
import { bucketMask } from '../src/engine/rasterToolPixels.ts';
import { createSpreadPlayback, spreadFrame, spreadProgress } from '../src/components/workspace/tools/colorDropSpread.ts';
import { sampleColorDropPreview } from '../src/components/workspace/tools/colorDropThresholdPreview.ts';

function readFixture(pixels: Uint8Array, width: number) {
  return async ({ x, y, w, h }: ThresholdRect) => {
    const result = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) {
      const from = ((y + row) * width + x) * 4;
      result.set(pixels.subarray(from, from + w * 4), row * w * 4);
    }
    return result;
  };
}

test('a ColorDrop threshold map matches bucket masks for transparency, disconnected areas and symmetry', async () => {
  const width = 9;
  const height = 5;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) pixels.set([20, 70, 190, 255], (y * width + 3) * 4);
  pixels.set([7, 30, 0, 128], (2 * width + 7) * 4);
  const rect = { x: 0, y: 0, w: width, h: height };
  const current = () => true;
  for (const seeds of [[{ x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 7, y: 2 }, { x: 8, y: 4 }]]) {
    for (const wrap of [false, true]) {
      const map = await buildColorDropThresholdMap(width, height, seeds, wrap, readFixture(pixels, width), { current, tiled: false });
      assert.ok(map);
      let previous = new Uint8Array(width * height);
      for (const threshold of [0, 50, 64, 67, 140, 160, 240, 255]) {
        const fill = bucketMask(pixels, width, height, seeds, threshold, 0, wrap);
        assert.ok(fill);
        const mask = map.mask(threshold);
        const expected = fill.data ?? new Uint8Array(width * height).fill(255);
        const actual = mask.maskFor(rect);
        assert.deepEqual(actual, expected, `threshold ${threshold}, wrap ${wrap}, seeds ${seeds.length}`);
        assert.deepEqual(mask.bounds, fill.bounds);
        assert.equal(mask.coversCanvas, expected.every((coverage) => coverage === 255));
        assert.ok(actual.every((coverage, index) => coverage >= previous[index]));
        previous = new Uint8Array(actual);
      }
    }
  }
});

test('a low-cost island inherits the barrier threshold, including the fractional RGBA distance', async () => {
  const pixels = Uint8Array.of(0, 0, 0, 255, 5, 0, 0, 255, 0, 0, 0, 255);
  const seed = [{ x: 0, y: 0 }];
  const map = await buildColorDropThresholdMap(3, 1, seed, false, readFixture(pixels, 3), { current: () => true });
  assert.ok(map);
  assert.deepEqual([0, 1, 2].map((x) => map.thresholdAt(x, 0)), [0, 3, 3]);
  assert.deepEqual([...map.mask(2).maskFor({ x: 0, y: 0, w: 3, h: 1 })], [255, 0, 0]);
  assert.deepEqual([...map.mask(3).maskFor({ x: 0, y: 0, w: 3, h: 1 })], [255, 255, 255]);
});

test('threshold 255 remains reachable while RGBA distances above 255 remain excluded', async () => {
  const pixels = Uint8Array.of(0, 0, 0, 0, 228, 228, 228, 228, 255, 255, 255, 255);
  const seeds = [{ x: 0, y: 0 }];
  const map = await buildColorDropThresholdMap(3, 1, seeds, false, readFixture(pixels, 3), { current: () => true });
  assert.ok(map);
  assert.equal(map.thresholdAt(1, 0), 255);
  assert.equal(map.thresholdAt(2, 0), 256);
  assert.deepEqual(map.mask(255).maskFor({ x: 0, y: 0, w: 3, h: 1 }), bucketMask(pixels, 3, 1, seeds, 255, 0)?.data);
});

test('uniform and mixed threshold tiles connect correctly at partial canvas edges', async () => {
  const width = 263;
  const height = 259;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) pixels.set([0, 130, 0, 255], (y * width + 258) * 4);
  const read = readFixture(pixels, width);
  const isRectEmpty = ({ x, w }: ThresholdRect) => x > 258 || x + w <= 258;
  const seeds = [{ x: 261, y: 258 }];
  for (const wrap of [false, true]) {
    const map = await buildColorDropThresholdMap(width, height, seeds, wrap, read, { current: () => true, isRectEmpty });
    assert.ok(map);
    const fill = bucketMask(pixels, width, height, seeds, 0, 0, wrap);
    assert.ok(fill?.data);
    assert.deepEqual(map.mask(0).maskFor({ x: 0, y: 0, w: width, h: height }), fill.data);
  }
});

test('the priority queue visits nondecreasing bucket levels across chained chunks', () => {
  const queue = new ThresholdBucketQueue();
  queue.push(255, 10_000);
  for (let i = 0; i < 1_030; i++) queue.push(7, i);
  queue.push(0, 8_000);
  assert.equal(queue.shift(), 8_000);
  assert.equal(queue.level, 0);
  queue.push(0, 9_000);
  assert.equal(queue.shift(), 9_000);
  for (let i = 0; i < 1_030; i++) {
    assert.equal(queue.shift(), i);
    assert.equal(queue.level, 7);
  }
  assert.equal(queue.shift(), 10_000);
  assert.equal(queue.level, 255);
  assert.equal(queue.shift(), undefined);
});

test('a spread delayed by 800 ms starts at zero on its first screen frame', () => {
  assert.equal(spreadProgress(null, 800, 400), 0);
  assert.equal(spreadProgress(800, 800, 400), 0);
  assert.equal(spreadProgress(800, 1_000, 400), 0.5);
});

test('a completed spread holds until the pixel write can take over', () => {
  const progress = spreadProgress(800, 1_900, 400);
  assert.equal(progress, 1);
  assert.equal(spreadFrame(progress, 10, 10, null), 'hold');
  assert.equal(spreadFrame(progress, 11, 10, 11), 'handoff');
});

test('the fill write version is accepted and a later edit cancels the overlay', () => {
  assert.equal(spreadFrame(0.5, 11, 10, 11), 'spread');
  assert.equal(spreadFrame(0.5, 12, 10, 11), 'cancel');
});

function fakeSpreadClock() {
  let nextId = 0;
  let now = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; at: number }>();
  return {
    requestFrame(callback: () => void) {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    },
    cancelFrame(id: number) { frames.delete(id); },
    setTimer(callback: () => void, delay: number) {
      const id = ++nextId;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimer(id: number) { timers.delete(id); },
    frame() {
      for (const [id, callback] of [...frames]) {
        if (frames.delete(id)) callback();
      }
    },
    advanceTo(time: number) {
      now = time;
      for (const [id, { at, callback }] of [...timers]) {
        if (at <= now && timers.delete(id)) callback();
      }
    },
    get pendingFrames() { return frames.size; },
    get pendingTimers() { return timers.size; },
  };
}

test('a spread that always fails placement cleans up and releases the fill on the next pump', async () => {
  const clock = fakeSpreadClock();
  const events: string[] = [];
  const placeSpread = () => false;
  const playback = createSpreadPlayback(400, () => true, () => {
    clock.requestFrame(() => {
      events.push('render');
      if (!placeSpread()) playback.stop();
    });
  }, () => events.push('cleanup'), clock);
  const write = playback.revealed.then(() => events.push('write'));
  playback.start();
  clock.frame();
  await write;
  assert.deepEqual(events, ['render', 'cleanup', 'write']);
  assert.equal(clock.pendingFrames, 0);
  assert.equal(clock.pendingTimers, 0);
});

test('a render called synchronously from pump cannot overwrite its cancellation', async () => {
  const clock = fakeSpreadClock();
  const events: string[] = [];
  const playback = createSpreadPlayback(400, () => true, () => {
    events.push('render');
    playback.stop();
    events.push('render returned');
  }, () => events.push('cleanup'), clock);
  const write = playback.revealed.then(() => events.push('write'));
  playback.start();
  assert.deepEqual(events, ['render', 'render returned', 'cleanup']);
  assert.equal(clock.pendingFrames, 0);
  await write;
  assert.deepEqual(events, ['render', 'render returned', 'cleanup', 'write']);
});

test('the spread deadline releases the fill even without a screen render or an animation frame', async () => {
  const clock = fakeSpreadClock();
  const events: string[] = [];
  const playback = createSpreadPlayback(400, () => true, () => {}, () => events.push('cleanup'), clock);
  const write = playback.revealed.then(() => events.push('write'));
  playback.start();
  clock.advanceTo(1_399);
  assert.deepEqual(events, []);
  clock.advanceTo(1_400);
  await write;
  assert.deepEqual(events, ['cleanup', 'write']);
  assert.equal(clock.pendingFrames, 0);
  assert.equal(clock.pendingTimers, 0);
});

test('a spread holds through the pixel write and cleans up after the handoff frame', async () => {
  const clock = fakeSpreadClock();
  const events: string[] = [];
  const playback = createSpreadPlayback(400, () => true, () => playback.hold(), () => events.push('cleanup'), clock);
  const write = playback.revealed.then(() => events.push('write'));
  playback.start();
  assert.deepEqual(events, []);
  clock.frame();
  await write;
  clock.advanceTo(1_400);
  assert.deepEqual(events, ['write']);
  playback.waitForHandoff();
  playback.stop();
  clock.frame();
  assert.deepEqual(events, ['write', 'cleanup']);
  assert.equal(clock.pendingTimers, 0);
});

test('spread cleanup releases the fill when rendering and disposal throw', async () => {
  const clock = fakeSpreadClock();
  let cleaned = false;
  const playback = createSpreadPlayback(400, () => true, () => {
    throw new Error('render failed');
  }, () => {
    cleaned = true;
    throw new Error('renderer already disposed');
  }, clock);
  playback.start();
  await playback.revealed;
  assert.equal(cleaned, true);
  assert.equal(clock.pendingFrames, 0);
  assert.equal(clock.pendingTimers, 0);
});

test('one sampled preview repaints its buffer for every successive threshold change', async () => {
  const width = 61;
  const pixels = new Uint8Array(width * 4);
  for (let x = 0; x < width; x++) pixels.set([0, 0, 0, 255 - 2 * x], x * 4);
  const map = await buildColorDropThresholdMap(width, 1, [{ x: 0, y: 0 }], false, readFixture(pixels, width), { current: () => true });
  assert.ok(map);
  const preview = sampleColorDropPreview(map, width, 1, null, '#ff0000');
  assert.equal(preview.width, width);
  assert.equal(preview.height, 1);
  for (let tolerance = 0; tolerance < width; tolerance++) {
    preview.paint(tolerance);
    assert.deepEqual(preview.rgba.subarray(tolerance * 4, tolerance * 4 + 4), Uint8Array.of(153, 0, 0, 153));
    if (tolerance + 1 < width) assert.equal(preview.rgba[(tolerance + 1) * 4 + 3], 0);
  }
  preview.paint(0);
  assert.equal(preview.rgba[3], 153);
  assert.ok(preview.rgba.subarray(4).every((byte) => byte === 0));
});
