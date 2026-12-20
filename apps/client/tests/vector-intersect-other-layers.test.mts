import test from 'node:test';
import assert from 'node:assert/strict';
import { eraseStrokeToIntersection, sampleVectorStroke, type VectorAnchor, type VectorStroke } from '@atelier/shared';
import { overlappingStrokes } from '../src/engine/vectorEditing.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const line = (id: string, layerId: string, x0: number, y0: number, x1: number, y1: number, w0 = 6, w1 = 6): VectorStroke => {
  const anchors: VectorAnchor[] = [{ x: x0, y: y0, width: w0, pressure: 1 }, { x: x1, y: y1, width: w1, pressure: 1 }];
  return { id, layerId, color: '#000', opacity: 1, baseWidth: 6, anchors, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, createdAt: 0 };
};

test('擦到交點 cuts at a line of another layer when it is passed as a cutter', () => {
  const overshoot = line('a', 'L1', 0, 50, 200, 50);
  const crossing = line('b', 'L2', 100, 0, 100, 100);

  // Only its own layer: nothing crosses it, so the whole line goes (CSP behaviour).
  assert.deepEqual(eraseStrokeToIntersection(overshoot, [overshoot], 180, 50, 8), []);

  // With the other layer's line, only the overshoot past x=100 goes.
  const cutters = [overshoot, ...overlappingStrokes(overshoot, [crossing])];
  const pieces = eraseStrokeToIntersection(overshoot, cutters, 180, 50, 8);
  assert.equal(pieces.length, 1);
  const xs = sampleVectorStroke(pieces[0], 10).map((p) => p.x);
  assert.ok(Math.min(...xs) <= 1, 'keeps the start of the line');
  assert.ok(Math.abs(Math.max(...xs) - 100) < 0.5, `ends at the crossing, got ${Math.max(...xs)}`);
  assert.equal(pieces[0].layerId, 'L1');
});

test('the kept piece keeps its taper and is cut exactly at the crossing', () => {
  // Tapers from 2px to 10px; the crossing is at the middle, where the width is 6px.
  const tapered = line('t', 'L1', 0, 50, 200, 50, 2, 10);
  const crossing = line('c', 'L1', 100, 0, 100, 100);
  const [kept] = eraseStrokeToIntersection(tapered, [tapered, crossing], 20, 50, 4);
  const cut = kept.anchors[0];
  const far = kept.anchors[kept.anchors.length - 1];
  assert.ok(Math.abs(cut.x - 100) < 0.5 && Math.abs(cut.y - 50) < 0.5, `cut at (100, 50), got (${cut.x}, ${cut.y})`);
  assert.ok(Math.abs(cut.width - 6) < 0.2, `width at the cut stays 6px, got ${cut.width}`);
  assert.ok(Math.abs(far.x - 200) < 1e-6 && far.width === 10, 'the far end is untouched');
});

test('touching between two crossings removes only that run and keeps both sides', () => {
  const target = line('a', 'L1', 0, 50, 300, 50);
  const c1 = line('c1', 'L2', 100, 0, 100, 100);
  const c2 = line('c2', 'L2', 200, 0, 200, 100);
  const pieces = eraseStrokeToIntersection(target, [target, c1, c2], 150, 50, 4);
  assert.equal(pieces.length, 2);
  const spans = pieces.map((p) => p.anchors.map((a) => Math.round(a.x))).map((xs) => [Math.min(...xs), Math.max(...xs)]);
  assert.deepEqual(spans.sort((a, b) => a[0] - b[0]), [[0, 100], [200, 300]]);
});

test('a closed loop keeps the untouched side as one open line', () => {
  const pts = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
  const loop: VectorStroke = { ...line('loop', 'L1', 0, 0, 1, 1), closed: true, anchors: pts.map(([x, y]) => ({ x, y, width: 4, pressure: 1 })) };
  const cutter = line('c', 'L2', 50, -20, 50, 120);
  // Touch the left edge: the left half goes, the right half stays.
  const pieces = eraseStrokeToIntersection(loop, [loop, cutter], 0, 50, 4);
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0].closed, false);
  assert.deepEqual(pieces[0].anchors.map((a) => [Math.round(a.x), Math.round(a.y)]), [[50, 0], [100, 0], [100, 100], [50, 100]]);
  // Touch the right edge: the left half stays, joined through the loop's start.
  const left = eraseStrokeToIntersection(loop, [loop, cutter], 100, 50, 4);
  assert.equal(left.length, 1);
  assert.deepEqual(left[0].anchors.map((a) => [Math.round(a.x), Math.round(a.y)]), [[50, 100], [0, 100], [0, 0], [50, 0]]);
});

test('lines far away are not used as cutters', () => {
  const target = line('a', 'L1', 0, 50, 200, 50);
  const far = line('far', 'L2', 1000, 0, 1000, 100);
  const near = line('near', 'L2', 100, 0, 100, 100);
  assert.deepEqual(overlappingStrokes(target, [far, near, target]).map((s) => s.id), ['near']);
});

test('the 參照其他圖層 option has text in all four languages', () => {
  for (const tr of [zhTW, zhCN, enUS, jaJP]) {
    assert.ok(tr.toolOptions.vectorIntersectOtherLayers.length > 0);
    assert.ok(tr.toolOptions.vectorIntersectOtherLayersHint.length > 0);
  }
});
