import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrushVariationSession, DEFAULT_BRUSH_VARIATION, normalizeBrushVariation, varyBrushFields,
} from '../src/engine/brushVariation.ts';

const base = { size: 20, tipAngle: 0, opacity: 0.8, flow: 0.6, color: '#3366CC' };
const seq = (...values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

test('brush variation: zero amounts leave the brush as it is', () => {
  const none = { size: 0, angle: 0, opacity: 0, flow: 0, hue: 0, saturation: 0, value: 0 };
  assert.deepEqual(varyBrushFields(base, none, { maxSize: 500 }), base);
});

test('brush variation: full range halves or doubles size and stays in bounds', () => {
  const amounts = { ...DEFAULT_BRUSH_VARIATION, size: 1, opacity: 1, flow: 1 };
  const low = varyBrushFields(base, amounts, { maxSize: 500, keepColor: true, rand: () => 0 });
  assert.equal(low.size, 10);
  assert.equal(low.opacity, 0.01);
  assert.equal(low.flow, 0.01);
  const high = varyBrushFields(base, amounts, { maxSize: 30, keepColor: true, rand: () => 1 });
  assert.equal(high.size, 30); // capped by maxSize
  assert.equal(high.opacity, 1);
  assert.equal(high.color, base.color); // keepColor
});

test('brush variation: colour changes only within the hue/saturation/value ranges', () => {
  const amounts = { size: 0, angle: 0, opacity: 0, flow: 0, hue: 0, saturation: 0, value: 0.5 };
  const darker = varyBrushFields({ ...base, color: '#808080' }, amounts, { maxSize: 500, rand: () => 0 });
  assert.equal(darker.color, '#000000');
  const hueOnly = varyBrushFields({ ...base, color: '#FF0000' }, { ...amounts, value: 0, hue: 1 / 3 }, { maxSize: 500, rand: () => 1 });
  assert.equal(hueOnly.color, '#FFFF00'); // red +60° = yellow
});

test('brush variation: presses start from the same base, revert returns to it', () => {
  const session = new BrushVariationSession();
  const amounts = { ...DEFAULT_BRUSH_VARIATION, size: 1 };
  const first = session.vary(base, amounts, { maxSize: 500, rand: seq(0) });
  assert.equal(first.size, 10);
  const second = session.vary({ ...base, ...first }, amounts, { maxSize: 500, rand: seq(1) });
  assert.equal(second.size, 40); // from the base (20), not from 10
  assert.equal(session.canRevert({ ...base, ...second }), true);
  assert.deepEqual(session.revert({ ...base, ...second }), base);
  assert.equal(session.canRevert(base), false);
});

test('brush variation: a manual change starts a new run', () => {
  const session = new BrushVariationSession();
  const amounts = { ...DEFAULT_BRUSH_VARIATION, size: 1 };
  const first = session.vary(base, amounts, { maxSize: 500, rand: seq(0) });
  const edited = { ...base, ...first, size: 50 };
  assert.equal(session.canRevert(edited), false);
  const next = session.vary(edited, amounts, { maxSize: 500, rand: seq(0) });
  assert.equal(next.size, 25);
  assert.equal(session.revert({ ...edited, ...next })?.size, 50);
});

test('brush variation: stored amounts are clamped and filled with defaults', () => {
  assert.deepEqual(normalizeBrushVariation(null), DEFAULT_BRUSH_VARIATION);
  const n = normalizeBrushVariation({ size: 3, hue: -1, flow: 'x' });
  assert.equal(n.size, 1);
  assert.equal(n.hue, 0);
  assert.equal(n.flow, DEFAULT_BRUSH_VARIATION.flow);
});
