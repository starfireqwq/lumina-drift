import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SparseSelectionMask, contractSelectionMask, expandSelectionMask, getSelectionMaskAlpha,
  readSelectionMaskRect, sparseMaskData, decompressTileBuffer, compressTileBuffer,
} from '@atelier/shared';
import { SelectionEngine } from '../src/engine/SelectionEngine.ts';
import { buildSelectionMaskBuffer } from '../src/engine/selectionAntsFilter.ts';
import {
  combineSelectionMasks, computeMaskBoundsAndCount, featherMaskBuffer, expandSelectionSnapshot,
  rasterizeEllipseMask, rasterizeRectMask,
} from '../src/engine/selectionMaskOps.ts';

const N = 32768;
const limit = 2 * 1024 * 1024;

test('32K local selection, solid inversion and tile-level copy on write', () => {
  const m = new SparseSelectionMask(N, N);
  m.fillRect(12000, 14000, 600, 400, 255);
  assert.equal(m.getActivePixelCount(), 240000);
  assert.deepEqual(m.getBounds(), { minX: 12000, minY: 14000, maxX: 12599, maxY: 14399 });
  assert.ok(m.memoryBytes() < limit);
  assert.throws(() => m.toDense(), RangeError);
  const inv = m.invert();
  assert.ok(inv.memoryBytes() < limit);
  assert.equal(inv.get(N - 1, N - 1), 255);
  assert.equal(inv.get(12000, 14000), 0);
  assert.equal(inv.getActivePixelCount(), N * N - 240000);
  const copy = m.clone();
  // Compare the actual buffers, since per-mask byte counts cannot detect a deep clone.
  type Inspect = { tiles: Map<number, 'solid' | { data: Uint8Array }> };
  const buffers = (mask: SparseSelectionMask) => [...(mask as unknown as Inspect).tiles.values()]
    .flatMap(tile => tile === 'solid' ? [] : [tile.data]);
  const original = buffers(m);
  assert.ok(original.length > 1);
  assert.ok(buffers(copy).every((data, i) => data === original[i]));
  copy.set(12000, 14000, 73);
  assert.equal(m.get(12000, 14000), 255);
  assert.equal(buffers(copy).filter((data, i) => data !== original[i]).length, 1);
  m.set(12599, 14399, 5);
  assert.equal(copy.get(12599, 14399), 255);
  const all = new SparseSelectionMask(N, N).invert();
  assert.equal(all.memoryBytes(), 0);
  assert.equal(all.invert().getActivePixelCount(), 0);
  all.fillRect(0, 0, N, N, 0);
  assert.equal(all.memoryBytes(), 0);
});

test('32K boolean operations and filters touch local coverage', () => {
  const m = new SparseSelectionMask(N, N), b = new SparseSelectionMask(N, N);
  m.fillRect(12000, 14000, 600, 400, 255);
  b.fillRect(12300, 14000, 600, 400, 255);
  for (const mode of ['replace', 'add', 'subtract', 'intersect'] as const) {
    const result = m.combine(b, mode);
    assert.equal(result.getActivePixelCount(), { replace: 240000, add: 360000, subtract: 120000, intersect: 120000 }[mode]);
    assert.ok(result.memoryBytes() < limit);
  }
  const grow = m.morph(4), shrink = m.morph(-4), soft = m.feather(6);
  assert.equal(grow.get(11996, 14010), 255);
  assert.equal(grow.get(11995, 14010), 0);
  assert.equal(shrink.getActivePixelCount(), 592 * 392);
  assert.ok(soft.get(11999, 14010) > 0 && soft.get(11999, 14010) < 128);
  assert.equal(soft.get(12300, 14200), 255);
  for (const mask of [grow, shrink, soft]) assert.ok(mask.memoryBytes() < limit);
});

test('512 square grayscale masks match dense operations including tile seams', () => {
  const n = 512;
  const a = Uint8Array.from({ length: n * n }, (_, i) => (i * 19 + (i >>> 6) * 7) % 256);
  const b = a.map((v, i) => (v + i * 13) % 256);
  const left = SparseSelectionMask.fromDense(a, n, n), right = SparseSelectionMask.fromDense(b, n, n);
  const dense = computeMaskBoundsAndCount(a, n, n);
  for (const mode of ['replace', 'add', 'subtract', 'intersect'] as const) {
    const expected = combineSelectionMasks(dense, computeMaskBoundsAndCount(b, n, n), mode);
    assert.deepEqual(left.combine(right, mode).toDense(), expected.data);
  }
  assert.deepEqual(left.invert().toDense(), a.map(v => 255 - v));
  assert.deepEqual(left.morph(4).toDense(), expandSelectionMask(a, n, n, 4));
  assert.deepEqual(left.morph(-4).toDense(), contractSelectionMask(a, n, n, 4));
  assert.deepEqual(left.feather(6).toDense(), featherMaskBuffer(a, n, n, 6));
  const dst = new Uint8Array(32 * 20).fill(99);
  for (const x of [-8, 239, 500]) {
    assert.equal(left.readRect(x, 250, 32, 20, dst), dst);
    assert.deepEqual(dst, readSelectionMaskRect(dense, x, 250, 32, 20));
  }
  const win = { minX: 230, minY: 211, maxX: 295, maxY: 291, stride: 3, isWindowed: true };
  for (const quick of [false, true]) {
    const expected = buildSelectionMaskBuffer(a, n, win, quick);
    for (const mask of [left, { ...dense, data: new Uint8Array(0), sparse: left }]) {
      assert.deepEqual(buildSelectionMaskBuffer(mask, n, win, quick), expected);
    }
  }
});

test('32K brush, quick mask, undo, inverted snapshot and geometry', () => {
  const e = new SelectionEngine(N, N);
  try {
    e.setViewportBounds({ minX: 11900, minY: 13900, maxX: 12800, maxY: 14600 });
    e.startBrush(12000, 14000, 10, true);
    e.addBrushPoint(12600, 14400);
    e.finishBrush();
    const first = e.getMaskData()!;
    assert.equal(first.data.length, 0);
    assert.ok(first.sparse!.memoryBytes() < limit);
    e.setQuickMaskMode(true);
    e.startQuickMaskBrush(12000, 14000, 5, false);
    e.addQuickMaskBrushPoint(12002, 14002, 5);
    const undo = e.finishQuickMaskBrush()!;
    e.setQuickMaskMode(false);
    assert.equal(getSelectionMaskAlpha(first, 12000, 14000), 255);
    assert.equal(e.isPointSelected(12000, 14000), false);
    const redo = e.exportSnapshot()!;
    e.importSnapshot(undo);
    assert.equal(e.isPointSelected(12000, 14000), true);
    e.restoreSnapshot(redo);
    assert.equal(e.isPointSelected(12000, 14000), false);
    e.invertSelection();
    const inverted = e.exportSnapshot()!;
    e.clearSelection();
    e.importSnapshot(structuredClone(inverted));
    assert.equal(e.isPointSelected(0, 0), true);
    assert.equal(e.isPointSelected(12600, 14400), false);
    assert.ok(e.getMaskData()!.sparse!.memoryBytes() < limit);
    e.selectAll();
    assert.equal(e.getMaskData()!.sparse!.memoryBytes(), 0);
    e.invertSelection();
    assert.equal(e.hasSelection(), false);
    e.setRectSelection(12000, 14000, 600, 400);
    e.expandSelection(4);
    e.contractSelection(4);
    e.featherSelection(6);
    assert.ok(e.getMaskData()!.sparse!.get(11999, 14010) > 0);
    e.setEllipseSelection(12000, 14000, 300, 300);
    assert.equal(e.isPointSelected(12150, 14150), true);
    e.setLassoSelection([{ x: 10, y: 10 }, { x: 500, y: 10 }, { x: 10, y: 500 }]);
    assert.equal(e.isPointSelected(20, 260), true);
    assert.equal(e.isPointSelected(400, 400), false);
  } finally { e.destroy(); }
});

test('threshold, clipped edge tiles and row-major snapshot interoperability', () => {
  assert.equal(rasterizeRectMask(0, 0, 1, 1, 4096, 4096).data.length, 4096 ** 2);
  const shape = rasterizeEllipseMask(8050, 5650, 600, 400, 8600, 6000, true);
  const m = shape.sparse!;
  const { width, height, data } = m.toBoundsDense();
  const e = new SelectionEngine(8600, 6000);
  try {
    e.applyMask(m);
    const snap = e.exportSnapshot()!;
    assert.deepEqual(decompressTileBuffer(snap.data, 'lz4', width * height), data);
    const raw = new Uint8Array(2600 * 2200).fill(255);
    raw.fill(0, 4200000, 4210000);
    const encoded = compressTileBuffer(raw, 'lz4');
    const restored = expandSelectionSnapshot({ ...snap, compression: 'lz4', data: encoded.data,
      bounds: { minX: 10, minY: 20, maxX: 2609, maxY: 2219 } }, 8600, 6000);
    assert.deepEqual(readSelectionMaskRect(restored, 10, 20, 2600, 2200), raw);
    assert.equal(sparseMaskData(m).data.length, 0);
  } finally { e.destroy(); }
});
