import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampFloatingToolbarPosition } from '../src/utils/floatingToolbar.ts';
import { parseLayerOpacityPercent, stepLayerOpacityPercent } from '../src/utils/layerOpacity.ts';

test('layer opacity steps by one point or ten points with Shift', () => {
  assert.equal(stepLayerOpacityPercent(50, 1, false), 51);
  assert.equal(stepLayerOpacityPercent(50, -1, false), 49);
  assert.equal(stepLayerOpacityPercent(50, 1, true), 60);
  assert.equal(stepLayerOpacityPercent(50, -1, true), 40);
});

test('layer opacity steps stop at both ends of the range', () => {
  assert.equal(stepLayerOpacityPercent(99, 1, false), 100);
  assert.equal(stepLayerOpacityPercent(100, 1, false), 100);
  assert.equal(stepLayerOpacityPercent(1, -1, false), 0);
  assert.equal(stepLayerOpacityPercent(0, -1, false), 0);
  assert.equal(stepLayerOpacityPercent(97, 1, true), 100);
  assert.equal(stepLayerOpacityPercent(3, -1, true), 0);
});

test('layer opacity accepts integers, clamps them, and falls back for invalid text', () => {
  assert.equal(parseLayerOpacityPercent(' 42 ', 50), 42);
  assert.equal(parseLayerOpacityPercent('0', 50), 0);
  assert.equal(parseLayerOpacityPercent('100', 50), 100);
  assert.equal(parseLayerOpacityPercent('-50', 50), 0);
  assert.equal(parseLayerOpacityPercent('150', 50), 100);
  for (const input of ['', '  ', 'abc', '42%', '20.5', '10px', '1e2', '0x10']) {
    assert.equal(parseLayerOpacityPercent(input, 50), 50, JSON.stringify(input));
  }
});

test('floating toolbar keeps valid positions and clamps overflow to the overlay margins', () => {
  assert.deepEqual(clampFloatingToolbarPosition(100, 70, 180, 80, 500, 300), { x: 100, y: 70 });
  assert.deepEqual(clampFloatingToolbarPosition(-40, -16, 180, 80, 500, 300), { x: 8, y: 8 });
  assert.deepEqual(clampFloatingToolbarPosition(480, 280, 180, 80, 500, 300), { x: 312, y: 212 });
  assert.deepEqual(clampFloatingToolbarPosition(480, 280, 180, 80, 500, 300, 12), { x: 308, y: 208 });
});

test('floating toolbar stays inside tight axes and starts at zero on oversized axes', () => {
  assert.deepEqual(clampFloatingToolbarPosition(-40, 300, 220, 80, 200, 300), { x: 0, y: 212 });
  assert.deepEqual(clampFloatingToolbarPosition(450, -40, 180, 320, 500, 300), { x: 312, y: 0 });
  assert.deepEqual(clampFloatingToolbarPosition(90, 90, 220, 320, 200, 300), { x: 0, y: 0 });
  assert.deepEqual(clampFloatingToolbarPosition(-40, 40, 192, 296, 200, 300), { x: 4, y: 2 });
  assert.deepEqual(clampFloatingToolbarPosition(90, 90, 200, 300, 200, 300), { x: 0, y: 0 });
});
