import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PIXELATED_MIN_DEVICE_SCALE, shouldPixelate } from '../src/engine/viewMagnification.ts';

test('non-integer zoom-in stays smooth; the pixel grid starts at 400 %', () => {
  assert.equal(PIXELATED_MIN_DEVICE_SCALE, 4);
  for (const scale of [0.5, 1, 1.125, 1.254, 1.762, 2, 2.773, 3.896]) {
    assert.equal(shouldPixelate(scale), false, `${scale} should use bilinear`);
  }
  for (const scale of [4, 4 - 1e-9, 5.474, 16]) {
    assert.equal(shouldPixelate(scale), true, `${scale} should show pixels`);
  }
});

test('the workspace picks the magnification filter through shouldPixelate', () => {
  const source = readFileSync(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(source, /layerManager\.setPixelated\(shouldPixelate\(deviceScale\), false\)/);
  assert.doesNotMatch(source, /setPixelated\(deviceScale >= 1 - 1e-6/);
});
