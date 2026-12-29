import assert from 'node:assert/strict';
import test from 'node:test';
import * as prefs from '../src/components/workspace/touchCanvasPrefs';
import {
  clampToolPopoverLongPressMs, getToolPopoverTabs, isToolPopoverPanelTarget, LONG_PRESS_MOVE_TOLERANCE_PX,
  placeAnchoredPopover, resolveToolButtonClick, resolveToolButtonLongPress,
  type PopoverBox, type ToolPopoverTarget,
} from '../src/components/workspace/toolPopoverLogic';

test('popover mode persists, resets its cache and only notifies on change', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  } });
  prefs.resetTouchCanvasPrefsCache();
  let calls = 0;
  const stop = prefs.subscribeToolPopoverMode(() => { calls++; });
  t.after(() => {
    stop();
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    prefs.resetTouchCanvasPrefsCache();
  });
  assert.equal(prefs.getToolPopoverMode(), 'click');
  for (const raw of [null, undefined, false, 1, {}, 'longpress', 'OFF', ' click ']) {
    assert.equal(prefs.normalizeToolPopoverMode(raw), 'click');
  }
  for (const mode of ['long-press', 'off', 'click'] as const) {
    assert.equal(prefs.setToolPopoverMode(mode), mode);
    prefs.setToolPopoverMode(mode);
    assert.equal(store.get('atelier_tool_popover_mode_v1'), mode);
    prefs.resetTouchCanvasPrefsCache();
    assert.equal(prefs.getToolPopoverMode(), mode);
  }
  assert.equal(calls, 3);
  stop();
  prefs.setToolPopoverMode('off');
  assert.equal(calls, 3);
  store.set(prefs.TOOL_POPOVER_MODE_KEY, 'invalid');
  prefs.resetTouchCanvasPrefsCache();
  assert.equal(prefs.getToolPopoverMode(), 'click');
});

test('every target has the expected default tab and alternatives', () => {
  const fixed = {
    brush: ['brushes', 'subTools', 'toolProps'],
    brushes: ['subTools', 'brushes', 'toolProps'],
    layers: ['layers', 'layerProps'],
    color: ['color', 'swatches', 'colorHistory'],
    reference3d: ['reference3d', 'layers'],
    toolPicker: ['toolPicker', 'toolProps'],
  };
  for (const [name, tabs] of Object.entries(fixed)) {
    const target = name as ToolPopoverTarget;
    assert.equal(isToolPopoverPanelTarget(target), name !== 'brush');
    for (const multiple of [true, false]) assert.deepEqual(getToolPopoverTabs(target, multiple), tabs);
  }
  for (const target of ['eraser', 'smudge', 'bucket', 'lasso', 'vector_pen', 'shape', 'eyedropper',
    'transform', 'text', 'ruler', 'liquify', 'hand'] as const) {
    assert.equal(isToolPopoverPanelTarget(target), false);
    assert.deepEqual(getToolPopoverTabs(target, true), ['subTools', 'toolProps']);
    assert.deepEqual(getToolPopoverTabs(target, false), ['toolProps', 'subTools']);
  }
});

test('click and hold decisions cover every mode, button type and active/open state', () => {
  for (const mode of ['click', 'long-press', 'off'] as const) {
    for (const kind of ['tool', 'panel'] as const) {
      assert.equal(resolveToolButtonLongPress({ mode, kind }), mode === 'off' ? 'noop' : 'open-popover');
      const fallback = kind === 'tool' ? 'select-tool' : 'open-fallback-panel';
      for (const isToolActive of [false, true]) {
        const click = (isPopoverOpenForThis: boolean) =>
          resolveToolButtonClick({ mode, kind, isToolActive, isPopoverOpenForThis });
        assert.equal(click(true), mode === 'click' ? 'close-popover' : fallback);
        assert.equal(click(false), mode === 'click' && (kind === 'panel' || isToolActive) ? 'open-popover' : fallback);
      }
    }
  }
  assert.equal(LONG_PRESS_MOVE_TOLERANCE_PX, 8);
  assert.deepEqual([undefined, NaN, 50, 410, 1000].map(clampToolPopoverLongPressMs), [380, 380, 220, 410, 800]);
});

test('phone, tablet and desktop popovers leave the trigger reachable', () => {
  const cases: [number, number, number, number, PopoverBox['placement']][] = [
    [390, 844, 70, 790, 'above'], [390, 844, 160, 8, 'below'], [320, 568, 10, 500, 'above'],
    [844, 390, 296, 335, 'above'], [844, 390, 800, 180, 'left'], [844, 390, 370, 165, 'right'],
    [1180, 820, 390, 10, 'below'], [1180, 820, 12, 380, 'right'], [1180, 820, 1128, 380, 'left'],
    [1440, 900, 540, 812, 'above'], [1440, 900, 700, 12, 'below'],
    [1440, 900, 16, 310, 'right'], [1440, 900, 1384, 490, 'left'],
  ];
  for (const [vw, vh, x, y, placement] of cases) {
    const anchor = { left: x, right: x + 40, top: y, bottom: y + 40 };
    const box = placeAnchoredPopover(anchor, vw, vh);
    assert.equal(box.placement, placement);
    assert.equal(box.above, placement === 'above');
    assert.ok(box.height >= 220 && box.width > 0);
    assert.ok(box.left >= 8 && box.top >= 8 && box.left + box.width <= vw - 8 && box.top + box.height <= vh - 8);
    assert.ok(box.left >= anchor.right || box.left + box.width <= x || box.top >= anchor.bottom || box.top + box.height <= y);
  }
  const phoneSide = placeAnchoredPopover({ left: 12, right: 52, top: 140, bottom: 180 }, 390, 844, { minTop: 72 });
  assert.equal(phoneSide.placement, 'right');
  assert.ok(phoneSide.top >= 72 && phoneSide.top + phoneSide.height <= 836);
});
