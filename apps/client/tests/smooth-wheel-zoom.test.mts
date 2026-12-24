import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanvasViewport } from '../src/engine/Viewport.ts';
import { createSmoothZoomController, wheelZoomFactor } from '../src/utils/smoothWheelZoom.ts';

function assertClose(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `Expected ${actual} to be close to ${expected}`);
}

function createHarness(initialZoom = 1) {
  const viewport = new CanvasViewport(2048, 1024);
  viewport.setZoom(initialZoom);
  const getZoom = () => viewport.getState().zoom;
  let time = 0;
  let nextFrameId = 0;
  const frames = new Map<number, () => void>();
  const calls: Array<{ x: number; y: number; zoom: number }> = [];
  const controller = createSmoothZoomController({
    getZoom,
    zoomTo: (x, y, zoom) => {
      viewport.zoomToAt(x, y, zoom);
      calls.push({ x, y, zoom: getZoom() });
    },
    snapTarget: (startZoom, targetZoom) => viewport.snapWheelTarget(startZoom, targetZoom),
    now: () => time,
    requestFrame: (callback) => {
      const id = nextFrameId++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (id) => { frames.delete(id); },
  });

  return {
    ...controller,
    calls,
    getZoom,
    pendingFrames: () => frames.size,
    setTime: (nextTime: number) => { time = nextTime; },
    frameAt: (nextTime: number) => {
      time = nextTime;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
    },
  };
}

test('wheel deltas scale by magnitude and mode within the per-event limits', () => {
  assertClose(wheelZoomFactor(-1, 1), 1.12);
  assertClose(wheelZoomFactor(1, 1), 1 / 1.12);
  assertClose(wheelZoomFactor(-100, 0), 1.12);
  assertClose(wheelZoomFactor(100, 0), 1 / 1.12);
  assertClose(wheelZoomFactor(-1, 2), 1.12 ** 3);
  assert.equal(wheelZoomFactor(0, 0), 1);
  const smallDeltaFactor = wheelZoomFactor(-2, 0);
  assert.ok(smallDeltaFactor > 1 && smallDeltaFactor < 1.01);
  assert.ok(wheelZoomFactor(-5, 0) > smallDeltaFactor);
  assertClose(wheelZoomFactor(2, 0), 1 / smallDeltaFactor);
  assert.equal(wheelZoomFactor(-10_000, 0), 2);
  assert.equal(wheelZoomFactor(10_000, 0), 0.5);
});

test('two wheel steps from 100% ease monotonically to 1.12 squared at the latest anchor', () => {
  const zoom = createHarness();
  const factor = wheelZoomFactor(-1, 1);
  const target = 1.12 ** 2;
  zoom.zoomBy(12, 24, factor);
  zoom.frameAt(0);
  assert.equal(zoom.calls.length, 0);
  zoom.frameAt(1);
  assert.ok(zoom.getZoom() > 1 && zoom.getZoom() < factor);
  assert.deepEqual(zoom.calls[0], { x: 12, y: 24, zoom: zoom.getZoom() });

  zoom.zoomBy(36, 48, factor);
  assert.equal(zoom.pendingFrames(), 1);
  for (const time of [4, 8, 16, 32, 48, 64, 80, 96, 112, 121]) {
    const previousZoom = zoom.getZoom();
    zoom.frameAt(time);
    assert.ok(zoom.getZoom() > previousZoom && zoom.getZoom() <= target + 1e-12);
  }
  assertClose(zoom.getZoom(), target);
  assert.equal(zoom.pendingFrames(), 0);
  for (const { x, y } of zoom.calls.slice(1)) assert.deepEqual([x, y], [36, 48]);
});

test('wheel events just before each render still advance the animation on each frame', () => {
  const zoom = createHarness();
  const factor = wheelZoomFactor(-5, 0);
  zoom.zoomBy(10, 20, factor);
  zoom.frameAt(16);
  const previousZoom = zoom.getZoom();
  zoom.setTime(32);
  zoom.zoomBy(30, 40, factor);
  zoom.frameAt(32);
  assert.ok(zoom.getZoom() > previousZoom && zoom.getZoom() < factor ** 2);
  assert.deepEqual(zoom.calls[1], { x: 30, y: 40, zoom: zoom.getZoom() });
  zoom.frameAt(152);
  assertClose(zoom.getZoom(), factor ** 2);
  assert.equal(zoom.pendingFrames(), 0);
});

test('a wheel burst at either zoom limit is discarded so the next reversal takes effect', () => {
  for (const [limit, direction] of [[32, 2], [0.05, 0.5]] as const) {
    const zoom = createHarness(limit);
    zoom.zoomBy(10, 20, direction);
    zoom.zoomBy(10, 20, direction);
    zoom.frameAt(16);
    assert.equal(zoom.getZoom(), limit);
    assert.equal(zoom.pendingFrames(), 0);
    zoom.zoomBy(10, 20, 1 / direction);
    zoom.frameAt(140);
    assertClose(zoom.getZoom(), limit / direction);
  }
});

test('a frame reaching the viewport limit ends the animation even when zoom changed', () => {
  const zoom = createHarness(28);
  zoom.zoomBy(10, 20, 2);
  zoom.frameAt(16);
  assert.equal(zoom.getZoom(), 32);
  assert.equal(zoom.pendingFrames(), 0);
});

test('zooming out from 120% eases monotonically to the snapped 100% target', () => {
  const zoom = createHarness(1.2);
  const factor = wheelZoomFactor(150, 0);
  zoom.zoomBy(10, 20, factor);
  for (const time of [16, 32, 48, 64, 80, 96, 112, 120]) {
    const previousZoom = zoom.getZoom();
    zoom.frameAt(time);
    assert.ok(zoom.getZoom() < previousZoom && zoom.getZoom() >= 1);
  }
  assert.equal(zoom.getZoom(), 1);
  assert.equal(zoom.pendingFrames(), 0);
});

test('ten small trackpad deltas from 100% increase zoom on every frame', () => {
  const zoom = createHarness();
  const factor = wheelZoomFactor(-2, 0);
  for (let i = 0; i < 10; i++) {
    const time = i * 16;
    zoom.setTime(time);
    zoom.zoomBy(10, 20, factor);
    const previousZoom = zoom.getZoom();
    zoom.frameAt(time + 16);
    assert.ok(zoom.getZoom() > previousZoom);
  }
  for (let time = 176; time <= 272; time += 16) {
    const previousZoom = zoom.getZoom();
    zoom.frameAt(time);
    assert.ok(zoom.getZoom() > previousZoom);
  }
  assertClose(zoom.getZoom(), factor ** 10);
  assert.equal(zoom.pendingFrames(), 0);
});

test('cancel freezes the current zoom and discards the pending target', () => {
  const zoom = createHarness();
  zoom.zoomBy(10, 20, 1.12);
  zoom.frameAt(16);
  const frozenZoom = zoom.getZoom();
  zoom.cancel();
  assert.equal(zoom.pendingFrames(), 0);
  zoom.frameAt(140);
  assert.equal(zoom.calls.length, 1);
  assert.equal(zoom.getZoom(), frozenZoom);

  zoom.zoomBy(30, 40, 1.12);
  zoom.frameAt(260);
  assertClose(zoom.getZoom(), frozenZoom * 1.12);
});

test('reduced motion applies the accumulated zoom immediately at the latest anchor', () => {
  const zoom = createHarness();
  zoom.zoomBy(10, 20, 1.12);
  zoom.zoomBy(30, 40, 1.12, true);
  assert.equal(zoom.calls.length, 1);
  assert.deepEqual(zoom.calls[0], { x: 30, y: 40, zoom: zoom.getZoom() });
  assertClose(zoom.getZoom(), 1.12 ** 2);
  assert.equal(zoom.pendingFrames(), 0);
});

test('reduced motion snaps a target in the actual-size neighborhood immediately', () => {
  const zoom = createHarness(1.2);
  zoom.zoomBy(10, 20, wheelZoomFactor(150, 0), true);
  assert.deepEqual(zoom.calls, [{ x: 10, y: 20, zoom: 1 }]);
  assert.equal(zoom.pendingFrames(), 0);
});

test('a touchpad pinch zooms by the finger spread, Ctrl + a mouse notch by one step', () => {
  let zoom = 1;
  for (let i = 0; i < 40; i++) zoom *= wheelZoomFactor((-100 * Math.log(2)) / 40, 0, true);
  assertClose(zoom, 2);
  assertClose(wheelZoomFactor(-100, 0, true), 1.12);
});

test('small deltas pass 100% in one gesture and pause on it, with and without motion', () => {
  for (const immediate of [false, true]) {
    for (const [from, factor] of [[0.8, 1.01], [1.25, 1 / 1.01]] as const) {
      const zoom = createHarness(from);
      let onActualSize = 0;
      for (let i = 1; i <= 45; i++) {
        zoom.zoomBy(10, 20, factor, immediate);
        zoom.frameAt(i * 16);
        if (zoom.getZoom() === 1) onActualSize++;
      }
      zoom.frameAt(2000);
      const expected = from * factor ** 45;
      assert.ok(Math.abs(zoom.getZoom() / expected - 1) < 0.036, `${zoom.getZoom()} vs ${expected}`);
      if (immediate) assert.ok(onActualSize > 0);
    }
  }
});
