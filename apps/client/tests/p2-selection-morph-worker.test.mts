import assert from 'node:assert/strict';
import test from 'node:test';
import { SparseSelectionMask } from '@atelier/shared';
import { SelectionEngine } from '../src/engine/SelectionEngine.ts';
import {
  runSelectionMorphOpLocal, selectionMorphPool, SelectionMorphWorkerPool, type MorphJob,
} from '../src/engine/selectionMorphPool.ts';

function makeMask(size: number) {
  const mask = new SparseSelectionMask(size, size);
  mask.fillRect(0, 19, 1643, 1161, 255);
  mask.fillRect(250, 249, 545, 501, 0);
  mask.fillRect(752, 490, 31, 660, 127);
  mask.fillRect(1023, 1740, 1197, 315, 255);
  mask.fillRect(size - 507, size - 788, 507, 788, 255);
  return mask;
}

const cases = [['expand', 12], ['contract', 8], ['feather', 10], ['smooth', 8]] as const;
for (const [op, radius] of cases) {
  test('4096 sparse column runs match synchronous ' + op, () => {
    const mask = makeMask(4096);
    const disk = op === 'expand' || op === 'contract';
    const expected = disk ? mask.morph(op === 'expand' ? radius : -radius) : mask.feather(radius, op === 'smooth');
    const { out, strips } = mask.planFilterStrips(disk ? radius + 1 : 3 * radius);
    assert.ok(strips.length > 2 && strips.some(s => s.keys.length > 1));
    const results = strips.map(s => runSelectionMorphOpLocal(op, s.data, s.sw, s.sh, radius));
    assert.deepEqual(mask.applyFilterStripResults(out, strips, results).toDense(), expected.toDense());
  });
}

function mockWorkers(crash = false) {
  const loads: number[] = [];
  let stopped = 0;
  const pool = new SelectionMorphWorkerPool(() => {
    const id = loads.push(0) - 1;
    const worker = {
      onmessage: (_event: unknown) => {},
      onerror: () => {},
      terminate() { stopped++; },
      postMessage(message: MorphJob, transfer: ArrayBuffer[]) {
        const { jobId, op, radius, items } = structuredClone(message, { transfer });
        loads[id] += items.reduce((n, item) => n + item.width * item.height, 0);
        setTimeout(() => {
          if (crash && id === 0) return worker.onerror();
          const results = items.reverse().map(({ index, width, height, data }) => ({
            index, data: runSelectionMorphOpLocal(op, new Uint8Array(data), width, height, radius).buffer,
          }));
          worker.onmessage({ data: { jobId, results } });
        }, id === 0 ? 5 : 0);
      },
    };
    return worker as unknown as Worker;
  });
  return { pool, loads, stopped: () => stopped };
}

const strips = Array.from({ length: 12 }, (_, i) => {
  const data = new Uint8Array(256 * 128);
  data.fill(255, 470 + i * 205, 26000 - i);
  return { width: 256, height: 128, data };
});

for (const crash of [false, true]) {
  test(crash ? 'worker crash recomputes the whole batch' : 'balanced workers preserve order and caller buffers', async () => {
    const { pool, loads, stopped } = mockWorkers(crash);
    const originals = strips.map(s => s.data.slice());
    try {
      const actual = await pool.runStrips('feather', 4, strips);
      assert.ok(loads.length >= 2 && loads.length <= 4);
      assert.equal(new Set(loads).size, 1);
      assert.deepEqual(strips.map(s => s.data), originals);
      assert.deepEqual(actual, originals.map(data => runSelectionMorphOpLocal('feather', data, 256, 128, 4)));
      assert.equal(stopped(), crash ? loads.length : 0);
    } finally { pool.dispose(); }
  });
}

test('small batches, a single strip and missing Worker stay local', async () => {
  const { pool, loads } = mockWorkers();
  try {
    await pool.runStrips('smooth', 3, strips.slice(0, 2));
    await pool.runStrips('expand', 1, [{ width: 512, height: 512, data: new Uint8Array(512 ** 2) }]);
    assert.equal(loads.length, 0);
    assert.equal(typeof Worker, 'undefined');
    const actual = await new SelectionMorphWorkerPool().runStrips('contract', 2, strips);
    assert.deepEqual(actual, strips.map(s => runSelectionMorphOpLocal('contract', s.data, 256, 128, 2)));
  } finally { pool.dispose(); }
});

test('a synchronous postMessage failure preserves every strip', async () => {
  let attempts = 0;
  const pool = new SelectionMorphWorkerPool(() => ({
    postMessage() { attempts++; throw new Error('transfer failed'); },
    terminate() {},
  } as unknown as Worker));
  try {
    const actual = await pool.runStrips('expand', 3, strips);
    assert.ok(attempts > 0);
    assert.deepEqual(actual, strips.map(s => runSelectionMorphOpLocal('expand', s.data, 256, 128, 3)));
  } finally { pool.dispose(); }
});

test('sparse engine commits all four operations with synchronous pixel values', async t => {
  // At exactly 4096² sparseMaskData still materializes a dense mask.
  const engine = new SelectionEngine(4097, 4097);
  const { pool, loads } = mockWorkers();
  t.mock.method(selectionMorphPool, 'runStrips', pool.runStrips.bind(pool));
  try {
    const mask = makeMask(4097);
    for (const [op, radius] of cases) {
      engine.applyMask(mask);
      const applied = await engine[`${op}SelectionAsync` as const](radius);
      assert.equal(applied, true);
      assert.ok(loads.length >= 2);
      const actual = engine.getMaskData()!.sparse!.toDense();
      engine.applyMask(mask);
      engine[`${op}Selection` as const](radius);
      assert.deepEqual(actual, engine.getMaskData()!.sparse!.toDense());
    }
  } finally {
    pool.dispose();
    engine.destroy();
  }
});

test('32K delayed filters cannot replace a cleared or newer selection', async t => {
  const engine = new SelectionEngine(32768, 32768);
  const { pool, loads } = mockWorkers();
  t.mock.method(selectionMorphPool, 'runStrips', pool.runStrips.bind(pool));
  try {
    engine.setViewportBounds({ minX: 0, minY: 0, maxX: 512, maxY: 512 });
    const mask = makeMask(32768);
    engine.applyMask(mask);
    const feather = engine.featherSelectionAsync(10);
    assert.ok(loads.length >= 2);
    engine.clearSelection();
    assert.equal(await feather, false);
    assert.equal(engine.getMaskData(), null);
    engine.applyMask(mask);
    const expand = engine.expandSelectionAsync(12);
    const other = new SparseSelectionMask(32768, 32768);
    other.fillRect(51, 88, 30, 70, 255);
    engine.applyMask(other);
    const latest = engine.getMaskData();
    assert.equal(await expand, false);
    assert.equal(engine.getMaskData(), latest);
    assert.equal(latest?.activePixelCount, 2100);
  } finally {
    pool.dispose();
    engine.destroy();
  }
});

test('dense disk operations match across row boundaries including canvas edges', async t => {
  const engine = new SelectionEngine(1536, 1024);
  const { pool, loads } = mockWorkers();
  t.mock.method(selectionMorphPool, 'runStrips', pool.runStrips.bind(pool));
  try {
    const mask = new SparseSelectionMask(1536, 1024);
    mask.fillRect(0, 0, 1536, 1024, 255);
    for (let y = 128; y < 1024; y += 128) mask.fillRect(y, y - 3, 260, 11, 0);
    mask.fillRect(900, 250, 8, 520, 128);
    for (const expand of [true, false]) {
      engine.applyMask(mask.toDense());
      if (expand) engine.expandSelection(12);
      else engine.contractSelection(8);
      const expected = engine.getMaskData();
      engine.applyMask(mask.toDense());
      assert.equal(await (expand ? engine.expandSelectionAsync(12) : engine.contractSelectionAsync(8)), true);
      assert.deepEqual(engine.getMaskData(), expected);
      assert.ok(loads.length >= 2);
    }
  } finally {
    pool.dispose();
    engine.destroy();
  }
});
