import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_DROP_HOLD_MS,
  ColorDropController,
  percentToTolerance,
  registerColorDropController,
  startColorDrop,
  thresholdFromDrag,
  toleranceToPercent,
  type ColorDropHost,
} from '../src/components/workspace/ColorDropController.ts';
import {
  getSimpleMode,
  getSimpleModeActive,
  getSliderBookmarks,
  getSliderSideFlip,
  isSliderBookmarked,
  MAX_SLIDER_BOOKMARKS,
  normalizeSliderBookmarks,
  publishSimpleModeActive,
  removeSliderBookmark,
  resetTouchCanvasPrefsCache,
  resolveSliderSide,
  setSimpleMode,
  setSliderSideFlip,
  SIMPLE_MODE_KEY,
  SLIDER_BOOKMARKS_KEY,
  SLIDER_SIDE_FLIP_KEY,
  sortedBookmarks,
  subscribeSimpleModeActive,
  subscribeSliderBookmarks,
  toggleSimpleMode,
  toggleSliderBookmark,
} from '../src/components/workspace/touchCanvasPrefs.ts';

function installLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  resetTouchCanvasPrefsCache();
  return store;
}

// ---------------------------------------------------------------- ColorDrop tolerance math

test('colordrop: threshold percent ↔ bucket tolerance (0–255) and slide mapping clamp to 0–100%', () => {
  assert.equal(percentToTolerance(0), 0);
  assert.equal(percentToTolerance(100), 255);
  assert.equal(percentToTolerance(50), 128);
  assert.equal(percentToTolerance(-20), 0);
  assert.equal(percentToTolerance(140), 255);
  assert.equal(percentToTolerance(Number.NaN), 0);
  assert.equal(toleranceToPercent(32), 13, 'default bucket tolerance shows as 13%');
  assert.equal(toleranceToPercent(255), 100);
  assert.equal(toleranceToPercent(999), 100);
  assert.equal(thresholdFromDrag(13, 120, 240), 63, 'half the track adds 50%');
  assert.equal(thresholdFromDrag(13, -1000, 240), 0);
  assert.equal(thresholdFromDrag(90, 500, 240), 100);
  assert.equal(thresholdFromDrag(40, 0, 0), 40, 'a zero-width track never divides by zero');
});

// ---------------------------------------------------------------- ColorDrop state machine

function createDrop(overCanvas: (x: number, y: number) => boolean = (x) => x >= 100) {
  const calls: Array<{ kind: 'preview' | 'clear' | 'commit'; x?: number; y?: number; tolerance?: number; color?: string }> = [];
  const pendingTimers = new Map<number, () => void>();
  let nextTimer = 1;
  const host: ColorDropHost = {
    isOverCanvas: overCanvas,
    preview: (x, y, tolerance, color) => calls.push({ kind: 'preview', x, y, tolerance, color }),
    clearPreview: () => calls.push({ kind: 'clear' }),
    commit: (x, y, tolerance, color) => calls.push({ kind: 'commit', x, y, tolerance, color }),
  };
  const controller = new ColorDropController(host, {
    trackPx: () => 240,
    timers: {
      setTimeout: (fn: () => void) => { const id = nextTimer++; pendingTimers.set(id, fn); return id; },
      clearTimeout: (id: unknown) => { pendingTimers.delete(id as number); },
    },
  });
  const fireTimers = () => {
    const fns = [...pendingTimers.values()];
    pendingTimers.clear();
    fns.forEach((fn) => fn());
  };
  return { controller, calls, fireTimers, pendingTimers };
}

test('colordrop: a press without movement stays a tap (opens the color sheet), nothing is filled', () => {
  const { controller, calls } = createDrop();
  controller.arm(1, 20, 20, '#ff0000', 13);
  controller.move(1, 22, 21); // below the 6 px drag threshold
  assert.equal(controller.getState().phase, 'armed');
  assert.equal(controller.release(1, 22, 21), 'tap');
  assert.deepEqual(calls, []);
  assert.equal(controller.getState().phase, 'idle');
});

test('colordrop: drag and release over the canvas fills at the release point with the bucket tolerance', () => {
  const { controller, calls } = createDrop();
  controller.arm(1, 20, 20, '#00ff00', 13);
  controller.move(1, 60, 20);
  assert.equal(controller.getState().phase, 'dragging');
  assert.equal(controller.getState().overCanvas, false);
  controller.move(1, 300, 200);
  assert.equal(controller.getState().overCanvas, true);
  assert.equal(controller.release(1, 310, 205), 'committed');
  const commit = calls.find((c) => c.kind === 'commit');
  assert.deepEqual(commit, { kind: 'commit', x: 310, y: 205, tolerance: percentToTolerance(13), color: '#00ff00' });
  assert.equal(calls.some((c) => c.kind === 'preview'), false, 'no preview without holding');
});

test('colordrop: releasing outside the canvas cancels', () => {
  const { controller, calls } = createDrop();
  controller.arm(1, 20, 20, '#0000ff', 13);
  controller.move(1, 60, 20);
  assert.equal(controller.release(1, 50, 30), 'canceled');
  assert.equal(calls.some((c) => c.kind === 'commit'), false);
});

test('colordrop: holding > 350 ms shows the preview + threshold; sliding changes tolerance; release commits once at the hold point', () => {
  const { controller, calls, fireTimers, pendingTimers } = createDrop();
  assert.equal(COLOR_DROP_HOLD_MS, 350);
  controller.arm(7, 20, 20, '#123456', 13);
  controller.move(7, 400, 300); // enters the canvas → hold timer armed
  assert.equal(pendingTimers.size, 1);
  controller.move(7, 404, 302); // within the 8 px slop: same timer keeps running
  assert.equal(pendingTimers.size, 1);
  fireTimers();
  const s = controller.getState();
  assert.equal(s.phase, 'threshold');
  assert.deepEqual([s.dropX, s.dropY], [404, 302]);
  assert.deepEqual(calls.at(-1), { kind: 'preview', x: 404, y: 302, tolerance: percentToTolerance(13), color: '#123456' });
  controller.move(7, 404 + 120, 330); // +50%
  assert.equal(controller.getState().thresholdPercent, 63);
  assert.deepEqual(calls.at(-1), { kind: 'preview', x: 404, y: 302, tolerance: percentToTolerance(63), color: '#123456' });
  const previews = calls.filter((c) => c.kind === 'preview').length;
  controller.move(7, 404 + 121, 340); // still 63% → no extra preview work
  assert.equal(calls.filter((c) => c.kind === 'preview').length, previews);
  assert.equal(controller.release(7, 900, 900), 'committed');
  const commits = calls.filter((c) => c.kind === 'commit');
  assert.equal(commits.length, 1, 'exactly one fill (one undo step)');
  assert.deepEqual(commits[0], { kind: 'commit', x: 404, y: 302, tolerance: percentToTolerance(63), color: '#123456' });
  assert.ok(calls.findIndex((c) => c.kind === 'clear') < calls.findIndex((c) => c.kind === 'commit'), 'preview cleared before the fill');
});

test('colordrop: moving beyond the slop restarts the hold timer; cancel clears the preview; other pointers are ignored', () => {
  const { controller, calls, fireTimers, pendingTimers } = createDrop();
  controller.arm(3, 20, 20, '#abcdef', 50);
  controller.move(3, 400, 300);
  const first = [...pendingTimers.keys()][0];
  controller.move(3, 440, 300); // beyond 8 px: re-armed
  assert.notEqual([...pendingTimers.keys()][0], first);
  controller.move(9, 0, 0); // a different pointer
  assert.equal(controller.getState().x, 440);
  fireTimers();
  assert.equal(controller.getState().phase, 'threshold');
  controller.cancel();
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(calls.at(-1)!.kind, 'clear');
  assert.equal(calls.some((c) => c.kind === 'commit'), false);
  assert.equal(controller.release(3, 1, 1), 'canceled', 'release after cancel does nothing');
});

test('colordrop: startColorDrop drives the registered controller from window pointer events and swallows the trailing click', () => {
  const win = new EventTarget();
  (globalThis as any).window = win;
  try {
    const { controller, calls } = createDrop();
    assert.equal(startColorDrop({ pointerId: 1, pointerType: 'touch', button: 0, clientX: 10, clientY: 10 } as any, '#ff00ff'), false,
      'no canvas registered → caller keeps its normal click');
    const unregister = registerColorDropController(controller, () => 64);
    assert.equal(startColorDrop({ pointerId: 1, pointerType: 'touch', button: 0, clientX: 10, clientY: 10 } as any, '#ff00ff'), true);
    assert.equal(controller.getState().thresholdPercent, toleranceToPercent(64), 'starts from the live bucket tolerance');
    const pointer = (type: string, x: number, y: number) => Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, clientX: x, clientY: y });
    win.dispatchEvent(pointer('pointermove', 200, 50));
    win.dispatchEvent(pointer('pointerup', 220, 60));
    assert.equal(calls.filter((c) => c.kind === 'commit').length, 1);
    const click = new Event('click', { cancelable: true });
    win.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true, 'the click after a drag never opens the color sheet');
    // A tap still reaches the button's own click handler.
    let tapped = false;
    startColorDrop({ pointerId: 2, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 } as any, '#ff00ff', { onTap: () => { tapped = true; } });
    win.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 2, clientX: 10, clientY: 10 }));
    assert.equal(tapped, true);
    assert.equal(startColorDrop({ pointerId: 3, pointerType: 'mouse', button: 2, clientX: 0, clientY: 0 } as any, '#000'), false, 'right button ignored');
    unregister();
  } finally {
    delete (globalThis as any).window;
  }
});

// ---------------------------------------------------------------- Slider bookmarks

test('bookmarks: normalize clamps, dedupes and keeps the four most recent per slider', () => {
  const n = normalizeSliderBookmarks({ size: [12, '12', 0, 900, 'x', 30, 40, 50], opacity: [0.333, 1.4, -1, 0.5] });
  assert.deepEqual(n.size, [500, 30, 40, 50]);
  assert.deepEqual(n.opacity, [0.33, 1, 0.01, 0.5]);
  assert.deepEqual(normalizeSliderBookmarks(null), { size: [], opacity: [] });
  assert.deepEqual(normalizeSliderBookmarks({ size: 'nope' }), { size: [], opacity: [] });
});

test('bookmarks: pin / unpin persist to localStorage; a fifth pin replaces the oldest', () => {
  const store = installLocalStorage();
  let notified = 0;
  const unsubscribe = subscribeSliderBookmarks(() => { notified++; });
  assert.equal(toggleSliderBookmark('size', 24), true);
  assert.equal(toggleSliderBookmark('size', 8), true);
  assert.equal(toggleSliderBookmark('opacity', 0.754), true);
  assert.deepEqual(JSON.parse(store.get(SLIDER_BOOKMARKS_KEY)!), { size: [24, 8], opacity: [0.75] });
  assert.equal(isSliderBookmarked('opacity', 0.75), true);
  assert.equal(isSliderBookmarked('size', 25), false);
  assert.deepEqual(sortedBookmarks('size'), [8, 24]);
  for (const v of [60, 120, 240]) toggleSliderBookmark('size', v);
  assert.equal(getSliderBookmarks().size.length, MAX_SLIDER_BOOKMARKS);
  assert.deepEqual(getSliderBookmarks().size, [8, 60, 120, 240], 'oldest (24) replaced');
  assert.equal(toggleSliderBookmark('size', 60), false, 'second tap unpins');
  removeSliderBookmark('size', 8);
  assert.deepEqual(getSliderBookmarks().size, [120, 240]);
  assert.ok(notified >= 7);
  unsubscribe();
  // Survives a reload (new cache, same storage).
  resetTouchCanvasPrefsCache();
  assert.deepEqual(getSliderBookmarks(), { size: [120, 240], opacity: [0.75] });
  store.set(SLIDER_BOOKMARKS_KEY, '{broken');
  resetTouchCanvasPrefsCache();
  assert.deepEqual(getSliderBookmarks(), { size: [], opacity: [] }, 'corrupt storage falls back to empty');
});

// ---------------------------------------------------------------- Simple Mode / hand flip

test('simple mode and left/right flip persist locally; active state is published for the app bars', () => {
  const store = installLocalStorage();
  assert.equal(getSimpleMode(), false);
  assert.equal(toggleSimpleMode(), true);
  assert.equal(store.get(SIMPLE_MODE_KEY), '1');
  setSimpleMode(false);
  assert.equal(store.get(SIMPLE_MODE_KEY), '0');
  setSliderSideFlip(true);
  assert.equal(store.get(SLIDER_SIDE_FLIP_KEY), '1');
  resetTouchCanvasPrefsCache();
  assert.equal(getSliderSideFlip(), true);
  assert.equal(resolveSliderSide('left', false), 'left');
  assert.equal(resolveSliderSide('left', true), 'right');
  assert.equal(resolveSliderSide('right', true), 'left');
  let events = 0;
  const unsubscribe = subscribeSimpleModeActive(() => { events++; });
  publishSimpleModeActive(true);
  publishSimpleModeActive(true);
  assert.equal(getSimpleModeActive(), true);
  publishSimpleModeActive(false);
  assert.equal(events, 2, 'only real changes notify');
  unsubscribe();
});
