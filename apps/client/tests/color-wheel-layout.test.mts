import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_WHEEL_OFFSET_PRESETS,
  DEFAULT_COLOR_WHEEL_LAYOUT,
  hueToScreenAngle,
  normalizeColorWheelLayout,
  screenAngleToHue,
} from '../src/engine/color/colorWheelLayout.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

test('default keeps red on the right', () => {
  assert.equal(DEFAULT_COLOR_WHEEL_LAYOUT.hueOffset, 0);
  assert.equal(hueToScreenAngle(0, 0), 0);
  assert.equal(hueToScreenAngle(120, 0), 120);
});

test('offset turns the ring and pointer reads map back to the same hue', () => {
  for (const offset of [0, 45, 210, 270, 359]) {
    for (const hue of [0, 1, 60, 179, 300, 359]) {
      const angle = hueToScreenAngle(hue, offset);
      assert.ok(angle >= 0 && angle < 360);
      assert.equal(screenAngleToHue(angle, offset), hue);
      // atan2 gives -180..180: negative angles still map back
      assert.equal(screenAngleToHue(angle > 180 ? angle - 360 : angle, offset), hue);
    }
  }
  // 270 puts red on top, yellow (60) at screen angle 330
  assert.equal(hueToScreenAngle(0, 270), 270);
  assert.equal(hueToScreenAngle(60, 270), 330);
});

test('stored values are cleaned up', () => {
  assert.deepEqual(normalizeColorWheelLayout(null), { hueOffset: 0, grayscale: false });
  assert.deepEqual(normalizeColorWheelLayout({ hueOffset: 450.4 }), { hueOffset: 90, grayscale: false });
  assert.deepEqual(normalizeColorWheelLayout({ hueOffset: -30 }), { hueOffset: 330, grayscale: false });
  assert.deepEqual(normalizeColorWheelLayout({ hueOffset: Number.NaN }), { hueOffset: 0, grayscale: false });
  assert.deepEqual(normalizeColorWheelLayout({ hueOffset: '90' as unknown as number }), { hueOffset: 0, grayscale: false });
  // Old saves have no grayscale flag; only a real `true` turns the fun mode on
  assert.equal(normalizeColorWheelLayout({ hueOffset: 30, grayscale: true }).grayscale, true);
  assert.equal(normalizeColorWheelLayout({ hueOffset: 30, grayscale: 'yes' as unknown as boolean }).grayscale, false);
});

test('presets are distinct angles and every locale names them', () => {
  const offsets = COLOR_WHEEL_OFFSET_PRESETS.map((p) => p.offset);
  assert.equal(new Set(offsets).size, offsets.length);
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const s = locale.settings;
    for (const key of ['colorWheelTitle', 'colorWheelDesc', 'colorWheelStartAngle', 'colorWheelPresetRight', 'colorWheelPresetTop',
      'colorWheelPresetTopLeft', 'colorWheelPresetLeft', 'colorWheelReset', 'colorWheelPreviewAria',
      'colorWheelGrayscale', 'colorWheelGrayscaleDesc'] as const) {
      assert.ok(s[key].trim().length > 0, key);
      assert.ok(!/CSP|Clip Studio/i.test(s[key]), key);
    }
  }
});
