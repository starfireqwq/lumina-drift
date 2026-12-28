import assert from 'node:assert/strict';
import test from 'node:test';
import { Texture } from 'pixi.js';
import { DoubleBufferedDabScratch } from '../src/engine/dabScratchBuffer.ts';
import { CanvasViewport } from '../src/engine/Viewport.ts';
import { PredictedStrokeOverlay } from '../src/engine/predictedStroke.ts';

test('T6: 500 merged batches preserve every bit and reuse both backing buffers', () => {
  const scratch = new DoubleBufferedDabScratch();
  const bits = (a: Float32Array) => new Uint32Array(a.buffer, a.byteOffset, a.length);
  let previous: Float32Array | undefined;
  let expected = new Float32Array();
  let warm = 0;
  for (let i = 0; i < 500; i++) {
    const sizes = i < 2 ? [100, 4900, 50] : [i % 31, (i * 73) % 4900, i % 53];
    const merged = new Float32Array(sizes.reduce((a, b) => a + b, 0));
    let offset = 0;
    for (const size of sizes) {
      const part = Float32Array.from({ length: size }, (_, j) => (j - i) / 7);
      if (size >= 2) bits(part).set([0x80000000, 0x7fc01234]);
      merged.set(part, offset);
      scratch.append(part);
      offset += size;
    }
    assert.equal(scratch.length, merged.length);
    const view = scratch.flush();
    assert.equal(scratch.length, 0);
    if (previous) {
      assert.notEqual(previous.buffer, view.buffer);
      assert.deepEqual(bits(previous), bits(expected));
    }
    assert.deepEqual(bits(view), bits(merged));
    previous = view;
    expected = merged;
    if (i === 1) {
      warm = scratch.allocationCount;
      assert.equal(warm, 4);
    } else if (i > 1) assert.equal(scratch.allocationCount, warm);
  }
  scratch.append(expected);
  scratch.reset();
  scratch.append(Float32Array.of(5));
  assert.deepEqual(scratch.flush(), Float32Array.of(5));
});

test('T4: identical gesture state with one notification and one cached layout read', () => {
  const direct = new CanvasViewport(1200, 900);
  const batched = new CanvasViewport(1200, 900);
  let reads = 0, changes = 0, directChanges = 0;
  const rect = { left: 12.25, top: 23.5, width: 800, height: 600 };
  direct.setDomElement({ getBoundingClientRect: () => rect } as HTMLElement);
  batched.setDomElement({ getBoundingClientRect: () => { reads++; return rect; } } as HTMLElement);
  direct.setOnChange(() => directChanges++);
  batched.setOnChange(() => changes++);
  let seed = 1234;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 200; i++) {
    const x = random() * 800, y = random() * 600;
    const factor = 0.98 + random() * 0.04, angle = random() - 0.5;
    const dx = random() * 10 - 5, dy = random() * 10 - 5;
    direct.pinchAt(x, y, factor);
    direct.rotateAt(x, y, angle);
    direct.panBy(dx, dy);
    batched.batchTransform(() => batched.applyGestureTransform(x, y, factor, angle, dx, dy));
    assert.deepEqual(batched.getState(), direct.getState());
    assert.deepEqual(batched.screenToCanvas(x, y), direct.screenToCanvas(x, y));
    assert.equal(directChanges, 3 * (i + 1));
    assert.equal(changes, i + 1);
  }
  assert.equal(reads, 1);
  batched.invalidateRect();
  batched.screenToCanvas(0, 0);
  assert.equal(reads, 2);
  direct.destroy();
  batched.destroy();
});

test('T4: nested batches preserve unsnapped updates and flush on error', () => {
  const view = new CanvasViewport(100, 100);
  let changes = 0;
  view.setOnChange(() => changes++);
  assert.throws(() => view.batchTransform(() => {
    view.batchTransform(() => view.updateTransform(false));
    view.panBy(0.25, 0.25);
    assert.equal(changes, 0);
    throw new Error('interrupted');
  }), /interrupted/);
  assert.equal(changes, 1);
  assert.equal(view.canvasContainer.position.x, 0.25);
  view.updateTransform();
  assert.equal(view.canvasContainer.position.x, 0);
  view.destroy();
});

test('T4: predictions reuse local sprites and a single renewable two-tick timeout', () => {
  const frames: Array<() => void> = [];
  const overlay = new PredictedStrokeOverlay(() => Texture.EMPTY, () => {}, cb => frames.push(cb));
  const show = (x: number) => overlay.show({ x: 0, y: 0 }, [{ x, y: 0 }], { color: '#123456', size: 8, opacity: 1 });
  const hidden = () => {
    assert.equal(overlay.isVisible, false);
    assert.equal(overlay.dabCount, 0);
    assert.ok(overlay.container.children.every(sprite => !sprite.visible));
  };
  show(20);
  const pool = overlay.container.children.slice();
  assert.ok(pool.length > 0);
  assert.equal(overlay.container.label, 'predictedStrokeContainer');
  for (let i = 1; i < 20; i++) {
    show(i % 2 ? 8 : 20);
    assert.equal(frames.length, 1);
    assert.equal(overlay.container.children.length, pool.length);
    pool.forEach((sprite, j) => {
      assert.equal(overlay.container.children[j], sprite);
      assert.equal(sprite.visible, j < overlay.dabCount);
    });
  }
  overlay.clear();
  hidden();
  show(12);
  assert.equal(frames.length, 1);
  frames.shift()!();
  assert.ok(overlay.isVisible);
  show(16);
  assert.equal(frames.length, 1);
  frames.shift()!();
  assert.ok(overlay.isVisible);
  frames.shift()!();
  hidden();
  assert.equal(frames.length, 0);
  overlay.destroy();
});
