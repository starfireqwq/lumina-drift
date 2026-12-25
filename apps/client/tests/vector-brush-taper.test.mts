import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVectorTaperPreset,
  buildVectorBrushSnapshot,
  checkVectorBrushCompatibility,
  setVectorAnchorWidth,
  type VectorStroke,
} from '@atelier/shared';
import { buildDeterministicVectorDabs, countBrushedVectorStrokes } from '../src/engine/vectorBrushRenderer.ts';

function makeStroke(overrides: Partial<VectorStroke> = {}): VectorStroke {
  return {
    id: 's1',
    layerId: 'l1',
    color: '#112233',
    opacity: 1,
    baseWidth: 10,
    createdAt: 1000,
    bounds: { minX: 0, minY: 0, maxX: 200, maxY: 20 },
    anchors: [
      { x: 0, y: 10, cp2x: 60, cp2y: 0, pressure: 1, width: 10 },
      { x: 100, y: 10, cp1x: 80, cp1y: 20, cp2x: 140, cp2y: 0, pressure: 1, width: 10 },
      { x: 200, y: 10, cp1x: 180, cp1y: 20, pressure: 1, width: 10 },
    ],
    ...overrides,
  };
}

test('deterministic brush dab generation yields identical results twice for the same seed', () => {
  const snap = buildVectorBrushSnapshot({ hardness: 0.7, spacing: 0.15, scatter: 0.3, scatterBoth: true, brushType: 'pencil' });
  const stroke = makeStroke({ brush: { brushId: 'pencil_1', seed: 424242, snapshot: snap } });
  const run1 = buildDeterministicVectorDabs(stroke);
  const run2 = buildDeterministicVectorDabs(stroke);
  assert.ok(run1.length > 5);
  assert.deepEqual(run1, run2);

  const otherSeed = makeStroke({ brush: { brushId: 'pencil_1', seed: 99999, snapshot: snap } });
  const run3 = buildDeterministicVectorDabs(otherSeed);
  assert.notDeepEqual(run1, run3);
});

test('taper presets modulate width from baseWidth without compounding across repeated switches', () => {
  const base = makeStroke({ baseWidth: 12 });
  const both = applyVectorTaperPreset(base, 'both');
  assert.ok(both.anchors[0].width < both.anchors[1].width);
  assert.ok(both.anchors[2].width < both.anchors[1].width);

  const resetNone = applyVectorTaperPreset(both, 'none');
  for (const a of resetNone.anchors) assert.equal(a.width, 12);

  const startOnly = applyVectorTaperPreset(base, 'start');
  assert.ok(startOnly.anchors[0].width < startOnly.anchors[2].width);

  const brushPreset = applyVectorTaperPreset(base, 'brush');
  assert.ok(brushPreset.anchors[1].width > brushPreset.anchors[2].width);
});

test('setVectorAnchorWidth updates target anchor accurately with bounds refresh', () => {
  const base = makeStroke({ baseWidth: 8 });
  const widened = setVectorAnchorWidth(base, 1, 36, 0);
  assert.equal(widened.anchors[1].width, 36);
  assert.equal(widened.anchors[0].width, 10);
  assert.ok(widened.bounds.maxY >= 10 + 18 - 1);

  const smoothed = setVectorAnchorWidth(base, 1, 30, 1);
  assert.equal(smoothed.anchors[1].width, 30);
  assert.ok(smoothed.anchors[0].width > 10);
  assert.ok(smoothed.anchors[2].width > 10);
});

test('brush compatibility blocks brushes that read under-layer colors or erase', () => {
  assert.deepEqual(checkVectorBrushCompatibility({ hardness: 0.9, spacing: 0.1, colorMixing: 0 }), { supported: true });
  assert.deepEqual(checkVectorBrushCompatibility({ colorMixing: 0.6 }), { supported: false, reason: 'reads_under_color' });
  assert.deepEqual(checkVectorBrushCompatibility({ engineV3: { mode: 'color_smudge' } }), { supported: false, reason: 'reads_under_color' });
  assert.deepEqual(checkVectorBrushCompatibility({ isEraser: true }), { supported: false, reason: 'eraser_mode' });
  assert.deepEqual(checkVectorBrushCompatibility({ engineV3: { mode: 'bristle' } }), { supported: true });
});

test('countBrushedVectorStrokes accurately counts only exported brushed lines', () => {
  const plain = makeStroke({ id: 'p' });
  const brushed = makeStroke({ id: 'b', brush: { brushId: 'gpen', seed: 7 } });
  const count = countBrushedVectorStrokes({ l1: [plain, brushed], l2: [brushed] }, ['l1']);
  assert.equal(count, 1);
});
