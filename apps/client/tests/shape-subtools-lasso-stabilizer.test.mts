import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resamplePath, stabilizeLassoPath } from '../src/services/lassoStabilizer.ts';
import { createSubToolStore, SUB_TOOL_STORAGE_KEY } from '../src/components/workspace/subToolStore.ts';
import { TOOL_CATEGORIES } from '../src/components/workspace/toolCatalog.tsx';

const memoryStorage = (initial?: unknown) => {
  const data = new Map<string, string>();
  if (initial) data.set(SUB_TOOL_STORAGE_KEY, JSON.stringify(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
};

test('the 圖形 category lists each shape as its own sub tool, polygon instead of pentagon', () => {
  const shape = TOOL_CATEGORIES.find((c) => c.id === 'shape')!;
  assert.deepEqual(shape.subTools.map((s) => s.defaultParams?.shapeSubtype), ['rect', 'ellipse', 'polygon', 'star', 'line', 'arrow']);
  assert.ok(shape.subTools.every((s) => s.tool === 'shape'));
  assert.equal(shape.subTools.find((s) => s.id === 'shape_sub_polygon')?.defaultParams?.shapePolygonSides, 5);
});

test('an old single shape sub tool migrates to the matching sub tool and keeps its settings', () => {
  const store = createSubToolStore(memoryStorage({
    activeCategoryId: 'shape', activeSubToolId: 'shape',
    lastSubToolByCategory: { shape: 'shape' },
    paramsBySubTool: { shape: { shapeSubtype: 'diamond', shapeFillMode: 'fill', shapeLineWidth: 9 } },
  }));
  assert.equal(store.getState().activeSubToolId, 'shape_sub_polygon');
  const params = store.getSubToolParams('shape_sub_polygon');
  assert.equal(params.shapePolygonSides, 4);
  assert.equal(params.shapeFillMode, 'fill');
  assert.equal(params.shapeLineWidth, 9);
  assert.equal(store.getSubToolParams('shape_sub_ellipse').shapeSubtype, 'ellipse');
});

test('selecting the shape tool keeps the shape sub tool last used', () => {
  const store = createSubToolStore(memoryStorage());
  store.selectSubTool('shape_sub_star');
  store.selectCategory('paint');
  assert.equal(store.syncFromToolType('shape')?.id, 'shape_sub_star');
});

test('lasso stabilization smooths jitter and keeps the ends', () => {
  const jittery = Array.from({ length: 200 }, (_, i) => ({ x: i * 3, y: (i % 2 ? 4 : -4) }));
  const raw = resamplePath(jittery);
  const smooth = stabilizeLassoPath(jittery, 60);
  const wobble = (pts: { y: number }[]) => pts.slice(20, -20).reduce((m, p) => Math.max(m, Math.abs(p.y)), 0);
  assert.ok(wobble(smooth) < wobble(raw) / 4, `${wobble(smooth)} vs ${wobble(raw)}`);
  assert.deepEqual(smooth[0], jittery[0]);
  const end = smooth[smooth.length - 1];
  assert.ok(Math.abs(end.x - 597) < 1e-9 && Math.abs(end.y - 4) < 1e-9);
  assert.deepEqual(stabilizeLassoPath(jittery, 0), jittery);
});
