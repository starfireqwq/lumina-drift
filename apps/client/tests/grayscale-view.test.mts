import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAYSCALE_FILTER_CSS,
  REC709_GRAY_MATRIX,
  grayscaleFilterStyle,
  isGrayscaleView,
  setGrayscaleView,
  subscribeGrayscaleView,
  toggleGrayscaleView,
} from '../src/engine/color/grayscaleView.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

test('grayscale view starts off and toggles, telling listeners once per change', () => {
  assert.equal(isGrayscaleView(), false);
  let calls = 0;
  const off = subscribeGrayscaleView(() => { calls += 1; });
  assert.equal(toggleGrayscaleView(), true);
  setGrayscaleView(true); // no change, no call
  assert.equal(toggleGrayscaleView(), false);
  off();
  toggleGrayscaleView();
  assert.equal(calls, 2);
  setGrayscaleView(false);
});

test('filter style is only set while on', () => {
  assert.equal(grayscaleFilterStyle(false), undefined);
  assert.equal(grayscaleFilterStyle(true), GRAYSCALE_FILTER_CSS);
});

test('every output channel takes the Rec.709 weights and alpha is kept', () => {
  const rows = REC709_GRAY_MATRIX.split(' ').map(Number);
  assert.equal(rows.length, 20);
  for (let r = 0; r < 3; r += 1) {
    const row = rows.slice(r * 5, r * 5 + 5);
    assert.deepEqual(row, [0.2126, 0.7152, 0.0722, 0, 0]);
    assert.ok(Math.abs(row[0] + row[1] + row[2] - 1) < 1e-9);
  }
  assert.deepEqual(rows.slice(15), [0, 0, 0, 1, 0]);
});

test('every locale names the toggle, its shortcut and its commands', () => {
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    assert.ok(locale.canvas.grayscaleView.trim());
    assert.ok(locale.canvas.grayscaleViewButton.trim());
    assert.ok(locale.commandPalette.commands.toggleGrayscaleView.label.trim());
    assert.ok(locale.commandPalette.commands.toggleGrayscaleColorWheel.label.trim());
    const actions = locale.shortcutActions as Record<string, { name: string; desc: string } | undefined>;
    assert.ok(actions.action_view_grayscale?.name.trim());
    assert.ok(actions.action_view_grayscale?.desc.trim());
  }
});
