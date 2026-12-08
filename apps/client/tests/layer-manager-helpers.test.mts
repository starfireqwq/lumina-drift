import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCssColorRgba } from '../src/engine/layerManager/cssColor.ts';
import { isGroup, isGroupEmpty } from '../src/engine/layerManager/layerStateQueries.ts';
import { decodeTile, isEmpty, mergePixels3Way, overlayActivePixels } from '../src/engine/layerManager/tilePixelCodec.ts';

test('isEmpty checks aligned, unaligned, and strided pixels', () => {
  const pixels = new Uint8Array(16);
  assert.equal(isEmpty(pixels), true);
  pixels[3] = 255;
  assert.equal(isEmpty(pixels), false);
  assert.equal(isEmpty(pixels.subarray(1, 5)), false);
  assert.equal(isEmpty(pixels.subarray(5, 9)), true);

  assert.equal(isEmpty(pixels, 2, 1, 1, 2), true);
  pixels[15] = 255;
  assert.equal(isEmpty(pixels, 2, 1, 1, 2), false);
});

test('mergePixels3Way keeps independent edits and resolves conflicts per pixel', () => {
  const common = new Uint8Array(12);
  const local = new Uint8Array([1, 0, 0, 255, 0, 0, 0, 0, 4, 0, 0, 255]);
  const remote = new Uint8Array([0, 0, 0, 0, 2, 0, 0, 255, 0, 5, 0, 255]);

  assert.deepEqual(mergePixels3Way(common, local, remote, false),
    new Uint8Array([1, 0, 0, 255, 2, 0, 0, 255, 4, 0, 0, 255]));
  assert.deepEqual(mergePixels3Way(common, local, remote, true),
    new Uint8Array([1, 0, 0, 255, 2, 0, 0, 255, 0, 5, 0, 255]));
  assert.equal(local[4], 0);
});

test('overlayActivePixels keeps stroke changes and fills untouched pixels from the merged backup', () => {
  const before = new Uint8Array([3, 0, 0, 255, 4, 0, 0, 255]);
  const current = new Uint8Array([0, 0, 0, 0, 4, 0, 0, 255]);
  const merged = new Uint8Array([6, 0, 0, 255, 7, 0, 0, 255]);

  assert.deepEqual(overlayActivePixels(before, current, merged), new Uint8Array([0, 0, 0, 0, 7, 0, 0, 255]));
  assert.equal(current[4], 4);
});

test('decodeTile returns raw bytes for either dimensions format and rejects undersized tiles', () => {
  const data = new Uint8Array([12, 34, 56, 255]);
  const normalize = (value: unknown) => {
    assert.ok(value instanceof Uint8Array);
    return value;
  };

  assert.equal(decodeTile(normalize, { data, compression: 'raw', width: 1, height: 1 }, new Uint8Array(4)), data);
  assert.equal(decodeTile(normalize, { data, w: 1, h: 1 }), data);
  assert.equal(decodeTile(normalize, { data, width: 2, height: 1 }), null);
  assert.equal(decodeTile(() => assert.fail('zero-sized tile was normalized'), { data, w: 0, h: 1 }), null);
});

test('parseCssColorRgba handles full and shorthand hex colors with the existing white fallback', () => {
  assert.deepEqual(parseCssColorRgba('  #FF8040  '), [1, 128 / 255, 64 / 255, 1]);
  assert.deepEqual(parseCssColorRgba('#0aF'), [0, 170 / 255, 1, 1]);
  assert.deepEqual(parseCssColorRgba('transparent'), [1, 1, 1, 1]);
});

test('group queries recognize group models and distinguish empty children from unknown occupancy', () => {
  const layers = new Map<string, { layerType: 'group' | 'raster' }>([
    ['folder', { layerType: 'group' }],
    ['paint', { layerType: 'raster' }],
  ]);
  const visibleLayers = [{ id: 'paint' }];

  assert.equal(isGroup(layers, 'folder'), true);
  assert.equal(isGroup(layers, 'paint'), false);
  assert.equal(isGroup(layers, 'missing'), false);
  assert.equal(isGroupEmpty([], () => assert.fail('empty group queried occupancy')), true);
  assert.equal(isGroupEmpty(visibleLayers, () => []), true);
  assert.equal(isGroupEmpty(visibleLayers, () => null), false);
  assert.equal(isGroupEmpty(visibleLayers, () => [{ col: 0, row: 0 }]), false);
});
