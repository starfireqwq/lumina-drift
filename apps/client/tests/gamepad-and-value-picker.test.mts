import test from 'node:test';
import assert from 'node:assert/strict';
import { pickedColor, withGrayOf } from '../src/components/color/grayLock.ts';
import { GRAY_MODELS, grayToDisplay, rgbToHdg, type Vec3 } from '../src/engine/color/constantGray.ts';
import { createColorHistoryStore, TEMP_SET_NAME } from '../src/services/colorHistoryStore.ts';
import { hexToRgb } from '../src/utils/colorWheelMath.ts';
import {
  BRUSH_STEP_DEG, DEFAULT_GAMEPAD_SETTINGS, GAMEPAD_BUTTONS, GamepadInterpreter, normalizeGamepadSettings, radialDirection,
  type GamepadSettings,
} from '../src/engine/input/gamepadMapping.ts';
import {
  averageSampleBlock, normalizeValuePickerSettings, sampleRect, moveTempColors, updateValuePickerSettings, VALUE_PICKER_STORE_KEY,
} from '../src/components/valuePicker/valuePickerSettings.ts';
import { oklchToRgb, rgbToOklch } from '../src/engine/color/oklch.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const idle = () => ({ buttons: GAMEPAD_BUTTONS.map(() => false), axes: [0, 0, 0, 0] });
const press = (...names: string[]) => ({ ...idle(), buttons: GAMEPAD_BUTTONS.map((b) => names.includes(b)) });
const settings = (patch: Partial<GamepadSettings> = {}) => normalizeGamepadSettings({ ...DEFAULT_GAMEPAD_SETTINGS, enabled: true, ...patch });

test('a button runs its action once per press, the shift button swaps sets', () => {
  const pad = new GamepadInterpreter(settings());
  assert.deepEqual(pad.update(press('a')).actions, ['tool_brush']);
  assert.deepEqual(pad.update(press('a')).actions, [], 'held: no repeat');
  pad.update(idle());
  pad.update(press('lb'));
  const shifted = pad.update(press('lb', 'a'));
  assert.equal(shifted.shiftHeld, true);
  assert.deepEqual(shifted.actions, ['action_layer_new_raster']);
  assert.deepEqual(pad.update(press('lb')).actions, [], 'shift button itself runs nothing');
});

test('radial stick: push, then release near centre runs that direction', () => {
  const pad = new GamepadInterpreter(settings());
  let f = pad.update({ ...idle(), axes: [0.9, 0.1, 0, 0] });
  assert.deepEqual(f.radial, [{ stick: 'left', direction: 'right' }]);
  assert.deepEqual(f.actions, []);
  f = pad.update({ ...idle(), axes: [0.1, 0.05, 0, 0] });
  assert.deepEqual(f.actions, ['tool_bucket']);
  assert.deepEqual(f.radial, []);
  assert.equal(radialDirection(0, -1), 'up');
  assert.equal(radialDirection(-1, 0.2), 'left');
});

test('turning a stick steps the brush size by direction', () => {
  const pad = new GamepadInterpreter(settings());
  let steps = 0;
  // clockwise on screen (y down): angle grows
  for (let a = 0; a <= 180; a += 10) {
    const r = (a * Math.PI) / 180;
    steps += pad.update({ ...idle(), axes: [0, 0, Math.cos(r), Math.sin(r)] }).brushSteps;
  }
  assert.equal(steps, Math.floor(180 / BRUSH_STEP_DEG));
  pad.update(idle());
  steps = 0;
  for (let a = 0; a >= -90; a -= 10) {
    const r = (a * Math.PI) / 180;
    steps += pad.update({ ...idle(), axes: [0, 0, Math.cos(r), Math.sin(r)] }).brushSteps;
  }
  assert.equal(steps, -3);
});

test('stored gamepad settings are cleaned', () => {
  const n = normalizeGamepadSettings({ enabled: true, shiftButton: 'zz' as never, base: { a: 'tool_brush', b: 42 as never, nope: 'x' } as never });
  assert.equal(n.shiftButton, 'lb');
  assert.deepEqual(n.base, { a: 'tool_brush' });
  assert.equal(normalizeGamepadSettings(null).enabled, false);
  assert.equal(normalizeGamepadSettings({ shiftButton: null }).shiftButton, null);
});

test('area sampling averages a circle, gaussian favours the centre, clipped at edges', () => {
  // 3×3 block: centre red, rest white (premultiplied, opaque)
  const px = new Uint8Array(9 * 4);
  for (let i = 0; i < 9; i++) px.set(i === 4 ? [255, 0, 0, 255] : [255, 255, 255, 255], i * 4);
  assert.equal(averageSampleBlock(px, 3, 3, 1, 1, 0, false), '#FF0000');
  const flat = averageSampleBlock(px, 3, 3, 1, 1, 1, false)!; // centre + 4 neighbours (circle r=1)
  assert.equal(flat, '#FFCCCC');
  const gauss = averageSampleBlock(px, 3, 3, 1, 1, 1, true)!;
  assert.ok(parseInt(gauss.slice(3, 5), 16) < 0xcc);
  assert.equal(averageSampleBlock(new Uint8Array(16), 2, 2, 0, 0, 1, false), null);
  assert.equal(averageSampleBlock(new Uint8Array(0), 1, 1, 0, 0, 0, false), null);
  assert.deepEqual(sampleRect(0, 0, 3, 100, 100), { x: 0, y: 0, w: 4, h: 4, cx: 0, cy: 0 });
  assert.deepEqual(sampleRect(50.4, 50.6, 0, 100, 100), { x: 50, y: 51, w: 1, h: 1, cx: 0, cy: 0 });
});

test('value picker settings', () => {
  const n = normalizeValuePickerSettings({ sampleRadius: 999, grayModel: 'x' as never, openSections: ['sample', 'nope', 'sample'] as never });
  assert.equal(n.sampleRadius, 50);
  assert.equal(n.grayModel, 'luminance');
  assert.equal(n.lockGray, false);
  assert.deepEqual(n.openSections, ['sample']);
  assert.deepEqual(normalizeValuePickerSettings({ openSections: [] }).openSections, [], 'all folded stays so');
  assert.deepEqual(normalizeValuePickerSettings({}).openSections, ['harmony']);
});

test('the old temporary colours become a palette once, and are kept when that cannot be saved', () => {
  const stored = JSON.stringify({ harmony: 'triad', tempColors: ['#ABCDEF', '#112233'] });
  const box = new Map([[VALUE_PICKER_STORE_KEY, stored]]);
  let full = true;
  const storage = {
    getItem: (key: string) => box.get(key) ?? null,
    setItem: (key: string, value: string) => { if (full) throw new Error('full'); box.set(key, value); },
  };
  const palettes = createColorHistoryStore(storage);
  const inUse = palettes.getState().activeSetId;
  moveTempColors(storage, palettes);
  assert.equal(palettes.getState().pinnedSets.length, 1);
  assert.equal(box.get(VALUE_PICKER_STORE_KEY), stored);
  full = false;
  moveTempColors(storage, palettes);
  moveTempColors(storage, palettes);
  assert.deepEqual(palettes.getState().pinnedSets.slice(1).map(({ name, colors }) => [name, colors.map(({ hex }) => hex)]), [[TEMP_SET_NAME, ['#ABCDEF', '#112233']]]);
  assert.equal(palettes.getState().activeSetId, inUse);
  assert.deepEqual(JSON.parse(box.get(VALUE_PICKER_STORE_KEY)!), { harmony: 'triad' });
});

test('lock grey: a pick changes hue and colourfulness, never the grey, and does not drift', () => {
  for (const model of GRAY_MODELS) {
    const grayOf = (hex: string) => grayToDisplay(rgbToHdg(hexToRgb(hex) as Vec3, model).gray, model);
    const start = '#8A5A3C';
    let current = start;
    for (let i = 0; i < 300; i++) {
      const picked = `#${((i * 7919 * 31) % 0xffffff).toString(16).padStart(6, '0')}`;
      const out = withGrayOf(picked, current, model);
      assert.ok(Math.abs(grayOf(out) - grayOf(start)) < 1.5 / 255, `${model} ${picked} on ${current}: ${out}`);
      current = out;
    }
    const blue = rgbToHdg(hexToRgb(withGrayOf('#2040FF', start, model)) as Vec3, model);
    assert.ok(Math.abs(blue.hue - rgbToHdg(hexToRgb('#2040FF') as Vec3, model).hue) < 3);
  }
  assert.equal(withGrayOf('#8a5a3c', '#8A5A3C', 'luminance'), '#8A5A3C');
  assert.equal(withGrayOf('#FF0000', '#000000', 'luminance'), '#000000');

  updateValuePickerSettings({ lockGray: false });
  assert.equal(pickedColor('#2040FF', '#8A5A3C'), '#2040FF');
  updateValuePickerSettings({ lockGray: true });
  assert.equal(pickedColor('#2040FF', '#8A5A3C'), withGrayOf('#2040FF', '#8A5A3C', 'luminance'));
  updateValuePickerSettings({ lockGray: false });
});

test('oklch round trip', () => {
  for (const rgb of [[255, 0, 0], [12, 200, 90], [128, 128, 128], [250, 240, 30]] as const) {
    assert.deepEqual(oklchToRgb(rgbToOklch(rgb)), [...rgb]);
  }
});

test('new panel and gamepad text exists in all four locales', () => {
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    assert.ok(locale.dock.panelNames.valuePicker.trim());
    assert.ok(locale.commandPalette.panels.valuePicker.trim());
    const walk = (o: unknown): void => {
      if (typeof o === 'string') { assert.ok(o.trim()); assert.ok(!/\bCSP\b|Clip Studio/i.test(o)); return; }
      for (const v of Object.values(o as Record<string, unknown>)) walk(v);
    };
    walk(locale.valuePicker);
    walk(locale.gamepad);
  }
});
