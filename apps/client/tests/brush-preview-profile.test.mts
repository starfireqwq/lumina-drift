import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STROKE_TAPER } from '@atelier/shared';
import type { BrushProperties } from '../src/engine/BrushRenderer.ts';
import {
  computeBrushPreviewDabs,
  DEFAULT_BRUSH_PROPERTIES,
  type BrushPreviewDab,
} from '../src/engine/brushPreviewProfile.ts';

const options = { width: 144, height: 36, maxSize: 18 };
const bothEnds = { ...DEFAULT_STROKE_TAPER, enabled: true, taperStartPx: 180, taperEndPx: 240 };
const preview = (properties: Partial<BrushProperties>) =>
  computeBrushPreviewDabs({ ...DEFAULT_BRUSH_PROPERTIES, ...properties }, options);

function dabNear(dabs: BrushPreviewDab[], t: number): BrushPreviewDab {
  const x = dabs[0].x + (dabs[dabs.length - 1].x - dabs[0].x) * t;
  return dabs.reduce((nearest, dab) => Math.abs(dab.x - x) < Math.abs(nearest.x - x) ? dab : nearest);
}

test('a small minimum size gives the pressure profile narrow tips at both ends', () => {
  const dabs = preview({ size: 90, minSize: 1 });
  const peak = Math.max(...dabs.map(dab => dab.size));
  const middle = dabNear(dabs, 0.5).size;
  assert.equal(peak, options.maxSize);
  assert.ok(dabNear(dabs, 0.04).size < middle * 0.25);
  assert.ok(dabNear(dabs, 0.96).size < middle * 0.25);
  assert.ok(dabs[0].size <= peak * 0.15);
  assert.ok(dabs[dabs.length - 1].size <= peak * 0.15);
});

test('a minimum size equal to the brush size keeps the preview nearly uniform', () => {
  const sizes = preview({ size: 120, minSize: 120 }).map(dab => dab.size);
  assert.ok(Math.max(...sizes) / Math.min(...sizes) < 1.1);
});

test('start and end taper narrow both tips on a constant-size brush', () => {
  const dabs = preview({ size: 24, minSize: 24, strokeTaper: bothEnds });
  const middle = dabNear(dabs, 0.5).size;
  assert.equal(middle, options.maxSize);
  assert.ok(dabs[0].size < middle * 0.25);
  assert.ok(dabs[dabs.length - 1].size < middle * 0.25);
});

test('start-only taper leaves the last dab at full size even with wide spacing', () => {
  const dabs = preview({ size: 24, minSize: 24, spacing: 1.5, strokeTaper: { ...bothEnds, taperEndPx: 0 } });
  const last = dabs[dabs.length - 1];
  assert.ok(dabs[0].size < last.size * 0.25);
  assert.equal(last.size, options.maxSize);
  assert.equal(last.x, options.width - 12);
});

test('soft and hard pressure curves produce different sizes near the first quarter', () => {
  const soft = preview({ minSize: 0, pressureCurve: 'soft' });
  const hard = preview({ minSize: 0, pressureCurve: 'hard' });
  assert.ok(dabNear(soft, 0.25).size > dabNear(hard, 0.25).size);
});

test('eraser previews ignore stroke taper', () => {
  const eraser = { isEraser: true, size: 24, minSize: 24 };
  const dabs = preview({ ...eraser, strokeTaper: { ...bothEnds, taperOpacity: true } });
  assert.deepEqual(dabs, preview(eraser));
  assert.ok(dabs.every(dab => dab.size === options.maxSize));
});

test('an explicit size dynamics channel can use tilt and its own minimum', () => {
  const dabs = preview({ size: 24, minSize: 24, dynamics: { size: { tilt: true, min: 0.25 } } });
  assert.equal(dabs[0].size, options.maxSize * 0.25);
  assert.equal(dabs[dabs.length - 1].size, options.maxSize * 0.625);
});
