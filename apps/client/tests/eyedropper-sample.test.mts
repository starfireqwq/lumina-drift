import test from 'node:test';
import assert from 'node:assert/strict';
import { compositeOver, eyedropperSampleLayers } from '../src/engine/color/eyedropperSample.ts';
import { normalizeValuePickerSettings } from '../src/components/valuePicker/valuePickerSettings.ts';

type L = { id: string; blendMode: 'normal' | 'multiply' | 'screen'; opacity: number; layerType: 'raster' | 'group' | 'adjustment' | 'mask' };
const layers: L[] = [
  { id: 'base', blendMode: 'normal', opacity: 1, layerType: 'raster' },
  { id: 'shade', blendMode: 'multiply', opacity: 0.5, layerType: 'raster' },
  { id: 'folder', blendMode: 'screen', opacity: 0.8, layerType: 'group' },
  { id: 'adjust', blendMode: 'multiply', opacity: 0.3, layerType: 'adjustment' },
];

test('eyedropper overrides change nothing when off or already plain', () => {
  assert.equal(eyedropperSampleLayers(layers as never[], {}), null);
  assert.equal(eyedropperSampleLayers([layers[0]] as never[], { ignoreBlend: true, ignoreOpacity: true }), null);
});

test('ignore blend and ignore opacity can be used alone or together', () => {
  const blend = eyedropperSampleLayers(layers as never[], { ignoreBlend: true }) as unknown as L[];
  assert.deepEqual(blend.map((l) => [l.blendMode, l.opacity]), [['normal', 1], ['normal', 0.5], ['normal', 0.8], ['multiply', 0.3]]);
  const opacity = eyedropperSampleLayers(layers as never[], { ignoreOpacity: true }) as unknown as L[];
  assert.deepEqual(opacity.map((l) => [l.blendMode, l.opacity]), [['normal', 1], ['multiply', 1], ['screen', 1], ['multiply', 0.3]]);
  const both = eyedropperSampleLayers(layers as never[], { ignoreBlend: true, ignoreOpacity: true }) as unknown as L[];
  assert.deepEqual(both.map((l) => [l.blendMode, l.opacity]), [['normal', 1], ['normal', 1], ['normal', 1], ['multiply', 0.3]]);
  // the stored layers are never touched, and unchanged layers are the same objects
  assert.equal(layers[1].blendMode, 'multiply');
  assert.equal(both[0], layers[0]);
});

test('eyedropper settings default to the whole canvas with nothing ignored', () => {
  const d = normalizeValuePickerSettings(null);
  assert.deepEqual([d.sampleSource, d.sampleIgnoreBlend, d.sampleIgnoreOpacity], ['canvas', false, false]);
  const n = normalizeValuePickerSettings({ sampleSource: 'layer', sampleIgnoreBlend: true, sampleIgnoreOpacity: true });
  assert.deepEqual([n.sampleSource, n.sampleIgnoreBlend, n.sampleIgnoreOpacity], ['layer', true, true]);
  assert.equal(normalizeValuePickerSettings({ sampleSource: 'bogus' as never }).sampleSource, 'canvas');
});

test('reference layers are composited bottom to top with premultiplied over', () => {
  assert.equal(compositeOver([]), undefined);
  const bottom = new Uint8Array([255, 128, 0, 255, 0, 0, 0, 0]);
  const top = new Uint8Array([32, 48, 128, 128, 0, 0, 0, 0]); // half-covered blue
  const out = compositeOver([bottom, top])!;
  assert.deepEqual([...out], [159, 112, 128, 255, 0, 0, 0, 0]);
  assert.deepEqual([...bottom.slice(0, 4)], [255, 128, 0, 255]); // inputs untouched
  assert.equal(normalizeValuePickerSettings({ sampleSource: 'reference' }).sampleSource, 'reference');
});
