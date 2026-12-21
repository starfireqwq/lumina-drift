import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLargeBrushGuardSpacing, MAX_BRUSH_SIZE } from '@atelier/shared';
import { nextSizeStep, SIZE_STEPS } from '../src/components/workspace/toolCatalog';
import { sizeToSliderPos, sliderPosToSize } from '../src/components/workspace/touchCanvasPrefs';

test('sliders and size steps reach the largest brush, and small sizes stay easy to pick', () => {
  assert.ok(MAX_BRUSH_SIZE >= 2000);
  assert.equal(SIZE_STEPS.at(-1), MAX_BRUSH_SIZE);
  assert.equal(nextSizeStep(500, 1), 640);
  assert.equal(nextSizeStep(MAX_BRUSH_SIZE, 1), MAX_BRUSH_SIZE);
  for (const size of [1, 14, 100, 500, MAX_BRUSH_SIZE]) assert.equal(sliderPosToSize(sizeToSliderPos(size)), size);
  assert.ok(sizeToSliderPos(20) > 0.35, 'the first 20 px take over a third of the slider');
});

test('the large brush guard never scallops a hard edge', () => {
  for (const size of [300, 800, 1200, MAX_BRUSH_SIZE]) {
    const spacing = computeLargeBrushGuardSpacing(size, 0.02, true, 1);
    const dip = (size / 2) * (1 - Math.sqrt(1 - spacing ** 2));
    assert.ok(dip < 1.5, `${size} px brush dips ${dip.toFixed(2)} px between dabs`);
    assert.ok(computeLargeBrushGuardSpacing(size, 0.02, true, 0.2) >= spacing, 'soft brushes may be spaced wider');
  }
  assert.equal(computeLargeBrushGuardSpacing(2000, 0.5, true, 1), 0.5, 'a wider spacing the artist chose is kept');
});
