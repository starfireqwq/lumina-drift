import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildValueStepsTable,
  clampValueSteps,
  CVD_MATRICES,
  setColorViewMode,
  getColorViewState,
  isGrayscaleView,
  toggleGrayscaleView,
  VALUE_STEPS_MIN,
  VALUE_STEPS_MAX,
} from '../src/engine/color/grayscaleView.ts';
import { extractCategorizedPalette } from '../src/utils/paletteFromImage.ts';

function buildImage(regions: Array<{ count: number; rgb: [number, number, number, number] }>): Uint8ClampedArray {
  const total = regions.reduce((s, r) => s + r.count, 0);
  const out = new Uint8ClampedArray(total * 4);
  let p = 0;
  for (const r of regions) {
    for (let i = 0; i < r.count; i++, p += 4) {
      out[p] = r.rgb[0];
      out[p + 1] = r.rgb[1];
      out[p + 2] = r.rgb[2];
      out[p + 3] = r.rgb[3];
    }
  }
  return out;
}

test('extractCategorizedPalette separates dominant, accent, and dark roles cleanly', () => {
  const img = buildImage([
    { count: 1200, rgb: [215, 210, 200, 255] }, // dominant warm neutral
    { count: 220, rgb: [240, 60, 70, 255] },    // saturated accent red
    { count: 300, rgb: [18, 22, 32, 255] },     // dark anchor
    { count: 500, rgb: [255, 0, 255, 0] },      // transparent noise ignored
  ]);
  const roles = extractCategorizedPalette(img, 10);
  assert.ok(roles.dominant.length >= 1, 'should find dominant base colour');
  assert.ok(roles.accent.length >= 1, 'should find saturated accent colour');
  assert.ok(roles.dark.length >= 1, 'should find low-luma dark colour');
  assert.equal(new Set(roles.all).size, roles.all.length, 'all must be deduplicated');
});

test('color view modes stay consistent with legacy grayscale API and clamp value steps to 3..7', () => {
  setColorViewMode('normal', 5);
  assert.equal(isGrayscaleView(), false);
  assert.equal(toggleGrayscaleView(), true);
  assert.equal(getColorViewState().mode, 'grayscale');

  setColorViewMode('protanopia');
  assert.equal(isGrayscaleView(), false);
  assert.equal(getColorViewState().mode, 'protanopia');

  setColorViewMode('value_steps', 1);
  assert.equal(getColorViewState().valueSteps, VALUE_STEPS_MIN);
  setColorViewMode('value_steps', 12);
  assert.equal(getColorViewState().valueSteps, VALUE_STEPS_MAX);
  assert.equal(clampValueSteps(4.4), 4);

  assert.equal(buildValueStepsTable(3), '0 0.5 1');
  assert.equal(buildValueStepsTable(5), '0 0.25 0.5 0.75 1');

  assert.ok(CVD_MATRICES.protanopia.split(' ').length === 20);
  assert.ok(CVD_MATRICES.deuteranopia.split(' ').length === 20);
  assert.ok(CVD_MATRICES.tritanopia.split(' ').length === 20);

  // Restore clean default
  setColorViewMode('normal', 5);
});
