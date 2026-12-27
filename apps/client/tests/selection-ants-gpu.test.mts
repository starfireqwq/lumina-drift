import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePerformanceSettings } from '../src/services/performanceSettings.ts';
import { SelectionEngine } from '../src/engine/SelectionEngine.ts';
import {
  buildSelectionMaskBuffer, computeAntsDashPx, computeSelectionMaskWindow,
  resolveAntsStepIntervalMs, shouldAnimateSelectionAnts, shouldRebuildSelectionWindow,
} from '../src/engine/selectionAntsFilter.ts';

const large = { minX: 0, minY: 0, maxX: 8599, maxY: 5999 };
const view = { minX: 2000, minY: 1500, maxX: 3000, maxY: 2200 };

test('inclusive mask bounds, padded 100% and 400% views and full canvas downsampling', () => {
  const small = { ...large, maxX: 2047, maxY: 127 };
  assert.deepEqual(computeSelectionMaskWindow(small, view), { ...small, stride: 1, isWindowed: false });
  for (const zoom of [1, 4]) {
    const v = { ...view, maxX: 2000 + 1000 / zoom, maxY: 1500 + 700 / zoom };
    const win = computeSelectionMaskWindow(large, v)!;
    assert.equal(win.stride, 1);
    assert.ok(win.isWindowed);
    assert.equal(win.minX, v.minX - Math.ceil(350 / zoom));
    assert.equal(win.maxX, v.maxX + Math.ceil(350 / zoom));
    assert.ok(win.minY <= v.minY - 64 && win.maxY >= v.maxY + 64);
  }
  const full = computeSelectionMaskWindow(large, large)!;
  assert.deepEqual(full, computeSelectionMaskWindow(large, null));
  assert.equal(full.stride, 5);
  assert.ok(Math.ceil(8600 / full.stride) <= 2048 && Math.ceil(6000 / full.stride) <= 2048);
  assert.equal(computeSelectionMaskWindow(large, { ...view, minX: 9500, maxX: 10000 }), null);
});

test('window guard ignores small pans and real canvas boundaries, refreshes near cuts or on stride changes', () => {
  const win = computeSelectionMaskWindow(large, view)!;
  assert.equal(shouldRebuildSelectionWindow(win, large, { ...view, minX: 2050, maxX: 3050 }), false);
  assert.equal(shouldRebuildSelectionWindow(win, large, { ...view, minX: 2300, maxX: 3300 }), true);
  assert.equal(shouldRebuildSelectionWindow(computeSelectionMaskWindow(large, null), large, view), true);
  const corner = { ...view, minX: 0, maxX: 500 };
  assert.equal(shouldRebuildSelectionWindow(computeSelectionMaskWindow(large, corner), large, corner), false);
});

test('binary max pooling preserves faint single-pixel stripes and partial last blocks', () => {
  const data = new Uint8Array(11 * 7);
  for (let y = 0; y < 7; y++) data[y * 11 + 3] = 1;
  data[76] = 255;
  const win = computeSelectionMaskWindow({ minX: 0, minY: 0, maxX: 10, maxY: 6 }, null, 3)!;
  const { resource, width, height } = buildSelectionMaskBuffer(data, 11, win);
  assert.deepEqual([width, height], [3, 2]);
  for (const channel of [0, 3]) {
    assert.deepEqual([...resource.filter((_, i) => i % 4 === channel)], [255, 0, 0, 255, 0, 255]);
  }
});

test('physical dash rhythm and every animation stop condition', () => {
  assert.deepEqual([0.75, 1, 2, 3, 4].map(computeAntsDashPx), [5, 5, 9, 14, 14]);
  assert.equal(resolveAntsStepIntervalMs(), 140);
  const state = {
    hasSelection: true, enabled: true, windowFocused: true, documentHidden: false,
    interacting: false, reducedMotion: false, quickMaskMode: false,
  };
  assert.ok(shouldAnimateSelectionAnts(state));
  for (const [key, value] of Object.entries(state)) {
    assert.equal(shouldAnimateSelectionAnts({ ...state, [key]: !value }), false, key);
  }
});

test('older performance settings animate by default and explicit opt-out survives normalization', () => {
  assert.equal(normalizePerformanceSettings({ navigationDraftPreview: true }).animateSelectionAnts, true);
  assert.equal(normalizePerformanceSettings({ animateSelectionAnts: false }).animateSelectionAnts, false);
});

test('large mask defers window changes until idle, even with animation disabled', async () => {
  const engine = new SelectionEngine(8600, 8);
  try {
    engine.setAntsAnimationEnabled(false);
    const initial = { minX: 0, minY: 0, maxX: 600, maxY: 8 };
    engine.setViewportBounds(initial);
    engine.applyMask(new Uint8Array(8600 * 8).fill(255));
    const sprite = engine.rootContainer.children[0] as import('pixi.js').Sprite;
    const first = sprite.texture;
    engine.setViewportBounds({ ...initial, minX: 10, maxX: 610 });
    assert.equal(sprite.texture, first);
    engine.markInteractive(1);
    engine.setViewportBounds({ ...initial, minX: 4000, maxX: 4600 });
    assert.equal(sprite.texture, first);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.notEqual(sprite.texture, first);
    assert.equal(sprite.x, 3790);
    engine.setViewportBounds({ ...initial, minX: 9500, maxX: 10100 });
    assert.equal(sprite.visible, false);
    engine.setViewportBounds(initial);
    assert.equal(sprite.visible, true);
    assert.equal(sprite.x, 0);
    assert.ok(engine.isPointSelected(8000, 1));
  } finally {
    engine.destroy();
  }
});

test('checkerboard animation keeps its texture and filter, pauses and releases all callbacks', async () => {
  const doc = Object.assign(new EventTarget(), {
    hidden: false, hasFocus: () => true, createElement: () => ({ getContext: () => null }),
  });
  const motion = Object.assign(new EventTarget(), { matches: false });
  const win = Object.assign(new EventTarget(), { matchMedia: () => motion });
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  const globals = {
    document: doc, window: win,
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: (key: number) => frames.delete(key),
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  let engine: SelectionEngine | undefined;
  try {
    engine = new SelectionEngine(256, 256);
    engine.applyMask(Uint8Array.from({ length: 65536 }, (_, i) => ((i ^ (i >> 8)) & 1) * 255));
    assert.equal('maskEdges' in engine, false);
    assert.equal('marchingAntsGraphic' in engine, false);
    const sprite = engine.rootContainer.children[0] as import('pixi.js').Sprite;
    const texture = sprite.texture;
    const filter = sprite.filters?.[0];
    assert.ok(filter);
    let redraws = 0;
    engine.setOnStageChange(() => redraws++);
    assert.equal(frames.size, 1);
    const frame = frames.get(id)!;
    frames.delete(id);
    frame(performance.now() + 200);
    assert.equal(redraws, 1);
    engine.setDisplayResolution(3);
    for (const zoom of [0.25, 1, 4, 32]) engine.setViewScale(zoom);
    assert.equal(sprite.texture, texture);
    win.dispatchEvent(new Event('blur'));
    assert.equal(frames.size, 0);
    win.dispatchEvent(new Event('focus'));
    assert.equal(frames.size, 1);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(frames.size, 0);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    motion.matches = true;
    motion.dispatchEvent(new Event('change'));
    assert.equal(frames.size, 0);
    motion.matches = false;
    motion.dispatchEvent(new Event('change'));
    assert.equal(frames.size, 1);
    engine.markInteractive(1);
    assert.equal(frames.size, 0);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(frames.size, 1);
    engine.setAntsAnimationEnabled(false);
    assert.equal(frames.size, 0);
    assert.equal(sprite.filters?.[0], filter);
    engine.setAntsAnimationEnabled(true);
    engine.setQuickMaskMode(true);
    assert.equal(sprite.filters?.length ?? 0, 0);
    assert.equal(frames.size, 0);
    engine.setQuickMaskMode(false);
    assert.equal(sprite.filters?.[0], filter);
    const snap = engine.exportSnapshot();
    engine.clearSelection();
    assert.equal(sprite.visible, false);
    assert.equal(frames.size, 0);
    engine.restoreSnapshot(snap);
    assert.equal(frames.size, 1);
    engine.markInteractive();
  } finally {
    engine?.destroy();
    win.dispatchEvent(new Event('focus'));
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  assert.equal(frames.size, 0);
});
