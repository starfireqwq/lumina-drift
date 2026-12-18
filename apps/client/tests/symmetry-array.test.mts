import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeSymmetryPoints,
  normalizeLayerRulerMeta,
  symmetryArrayLayout,
  SYMMETRY_ARRAY_MAX_COPIES,
} from '@atelier/shared';

const sym = { mode: 'array' as const, axesCount: 2, centerX: 500, centerY: 500 };

test('tile array: every stroke point is copied right and down at the set spacing', () => {
  const pts = computeSymmetryPoints({ x: 10, y: 20 }, { ...sym, arrayGapX: 100, arrayGapY: 50, arrayCols: 3, arrayRows: 2 });
  assert.deepEqual(pts, [
    { x: 10, y: 20 }, { x: 110, y: 20 }, { x: 210, y: 20 },
    { x: 10, y: 70 }, { x: 110, y: 70 }, { x: 210, y: 70 },
  ]);
});

test('tile array: defaults, clamps and the copy cap', () => {
  assert.deepEqual(symmetryArrayLayout({}), { gapX: 200, gapY: 200, cols: 3, rows: 3 });
  const big = symmetryArrayLayout({ arrayGapX: 1, arrayGapY: 1e9, arrayCols: 16, arrayRows: 16 });
  assert.equal(big.gapX, 4);
  assert.equal(big.gapY, 4096);
  assert.ok(big.cols * big.rows <= SYMMETRY_ARRAY_MAX_COPIES);
  assert.equal(computeSymmetryPoints({ x: 0, y: 0 }, { ...sym, arrayCols: 16, arrayRows: 16 }).length, SYMMETRY_ARRAY_MAX_COPIES);
});

test('tile array: a layer ruler keeps array settings and older symmetry stays as it was', () => {
  const meta = normalizeLayerRulerMeta({
    mode: 'symmetry', scope: 'all_layers', enabled: true,
    symmetry: { ...sym, arrayGapX: 120, arrayGapY: 80, arrayCols: 4, arrayRows: 30 },
  });
  assert.equal(meta?.symmetry?.mode, 'array');
  assert.equal(meta?.symmetry?.arrayGapX, 120);
  assert.equal(meta?.symmetry?.arrayCols, 4);
  assert.equal(meta?.symmetry?.arrayRows, 16);
  const old = normalizeLayerRulerMeta({ mode: 'symmetry', scope: 'all_layers', enabled: true, symmetry: { ...sym, mode: 'bilateral' } });
  assert.equal(old?.symmetry?.arrayCols, undefined);
  assert.deepEqual(computeSymmetryPoints({ x: 400, y: 100 }, { ...sym, mode: 'bilateral' }).length, 2);
});
