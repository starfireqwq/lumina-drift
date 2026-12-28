import assert from 'node:assert/strict';
import test from 'node:test';
import { compressTileBuffer, type TileData } from '@atelier/shared';
import { ColdTileSwapManager, InMemoryTileSwapBackend, type SwappableColdTile } from '../src/engine/ColdTileDiskSwap.ts';
import { classifyColdTileAccess, collectPrefetchTileCoords, PendingDiskPatchQueue } from '../src/engine/layerManager/coldTileSafety.ts';
import { COMPRESS_WORKER_CHUNK, compressTilesWithRunner } from '../src/engine/commitWorkers.ts';

test('T1 disk identity survives failed and truncated reads, retries share a read', async () => {
  const backend = new InMemoryTileSwapBackend();
  const swap = new ColdTileSwapManager({ backend, ramBudgetBytes: 65536 });
  const original = new Uint8Array(256 * 256 * 4).fill(137);
  const cpu: SwappableColdTile = { w: 256, h: 256, compression: 'raw', data: original.slice() };
  const source = [{ layerId: 'L', version: 1, maps: [new Map([['0_0', cpu]])] }];
  try {
    assert.equal(swap.getTileSwapState(cpu), 'resident');
    assert.equal(await swap.enforceBudget(source), 1);
    assert.equal(swap.getTileSwapState(cpu), 'swapped');
    const first = swap.restoreTile(cpu);
    assert.equal(swap.getTileSwapState(cpu), 'restoring');
    assert.equal(await first, true);
    assert.equal(swap.getTileSwapState(cpu), 'resident');
    assert.deepEqual(cpu.data, original);
    assert.equal(await swap.enforceBudget(source), 1);
    const key = cpu.swapKey!;
    const read = backend.get.bind(backend);
    backend.get = async () => { throw new Error('offline'); };
    assert.equal(await swap.restoreTile(cpu), false);
    assert.equal(swap.getTileSwapState(cpu), 'failed');
    backend.get = async () => original.slice(0, 4);
    assert.equal(await swap.restoreTile(cpu), false);
    assert.equal(cpu.swapKey, key);
    assert.equal(cpu.data.byteLength, 0);
    let reads = 0;
    backend.get = k => { reads++; return read(k); };
    const retry = swap.restoreTile(cpu);
    assert.equal(swap.getTileSwapState(cpu), 'restoring');
    assert.deepEqual(await Promise.all([retry, swap.restoreTile(cpu)]), [true, true]);
    assert.equal(reads, 1);
    assert.equal(swap.getTileSwapState(cpu), 'resident');
    assert.deepEqual(cpu.data, original);
  } finally { await swap.dispose(); }
});

test('T2 only absent tiles are empty and patches replay once in order', () => {
  const cpu = {};
  assert.equal(classifyColdTileAccess(true, cpu, 'failed'), 'hit');
  assert.equal(classifyColdTileAccess(false, undefined, 'resident'), 'empty');
  assert.equal(classifyColdTileAccess(false, cpu, 'resident'), 'hit');
  assert.equal(classifyColdTileAccess(false, cpu, 'failed'), 'failed');
  for (const state of ['swapped', 'restoring'] as const)
    assert.equal(classifyColdTileAccess(false, cpu, state), 'pending_disk');
  const queue = new PendingDiskPatchQueue<number | null>();
  for (const p of [1, null, 3]) queue.enqueue('L', 'k', cpu, p);
  assert.equal(queue.hasPending('L'), true);
  assert.deepEqual(queue.takeIfMatching('L', 'k', cpu), [1, null, 3]);
  assert.deepEqual(queue.takeIfMatching('L', 'k', cpu), []);
  assert.equal(queue.hasPending('L'), false);
});

test('T3 replacement, tile cancellation and layer destruction invalidate stale edits', () => {
  const queue = new PendingDiskPatchQueue<number>();
  const cpu = {}, newer = {};
  queue.enqueue('A', 'k', cpu, 1);
  assert.deepEqual(queue.takeIfMatching('A', 'k', newer), []);
  assert.deepEqual(queue.takeIfMatching('A', 'k', cpu), []);
  queue.enqueue('A', 'k', cpu, 2);
  queue.enqueue('A', 'k', newer, 3);
  assert.deepEqual(queue.takeIfMatching('A', 'k', newer), [3]);
  queue.enqueue('A', 'k', cpu, 4);
  queue.enqueue('B', 'k', cpu, 5);
  queue.clearTile('A', 'k');
  assert.equal(queue.hasPending('A'), false);
  queue.clearLayer('B');
  assert.deepEqual(queue.takeIfMatching('B', 'k', cpu), []);
});

test('T5 prefetch visits only valid swapped coordinates nearest first', () => {
  const coords = collectPrefetchTileCoords(-1, 2, 2, (c, r) => c >= -1 && r >= 2, (c, r) => c !== 0 || r !== 2);
  assert.deepEqual(coords.map(({col, row}) => (col + 1) ** 2 + (row - 2) ** 2), [0, 1, 2, 4, 4, 5, 5, 8]);
});

function tiles(): TileData[] {
  return Array.from({ length: 29 }, (_, col) => ({
    col, row: 0, width: 16, height: 16, compression: 'raw',
    data: Uint8Array.from({ length: 1024 }, (_, i) => (col * 11 + i * i) % 256),
  }));
}

for (const crash of [0, 1, 3]) test('T5 lossless compression with failure at batch ' + crash, async () => {
  const input = tiles(), copy = structuredClone(input);
  const expected = await compressTilesWithRunner(input);
  const batches: number[] = [];
  const actual = await compressTilesWithRunner(input, async (part, index) => {
    batches.push(part.length);
    if (index === crash) throw new Error('worker failed');
    return part.map(({ raw, ...meta }) => {
      const packed = compressTileBuffer(raw, 'lz4');
      return { ...meta, ...packed, byteLength: packed.data.byteLength };
    });
  });
  assert.equal(COMPRESS_WORKER_CHUNK, 12);
  assert.deepEqual(batches, [12, 12, 5].slice(0, crash + 1));
  assert.deepEqual(input, copy);
  assert.deepEqual(actual, expected);
});

test('T5 invalid worker output falls back, detached and truncated inputs fail before dispatch', async () => {
  const input = tiles();
  assert.deepEqual(await compressTilesWithRunner(input, async part => part.map(({ raw, ...meta }) =>
    ({ ...meta, compression: 'raw' as const, data: raw.subarray(0, 0) }))), await compressTilesWithRunner(input));
  const detached = new Uint8Array(1024);
  structuredClone(detached, { transfer: [detached.buffer] });
  for (const data of [detached, new Uint8Array(0), new Uint8Array(1023)]) {
    input[28].data = data;
    let dispatched = false;
    await assert.rejects(compressTilesWithRunner(input, async () => { dispatched = true; return []; }), /Detached or truncated/);
    assert.equal(dispatched, false);
  }
});

test('pending draws and region writes replay over the original only while its identity is live', async () => {
  const { LayerManager } = await import('../src/engine/LayerManager.ts');
  const { Container } = await import('pixi.js');
  const { DEFAULT_TILE_SIZE: size } = await import('@atelier/shared');
  for (const action of ['restore', 'replace', 'revert', 'fail', 'read', 'read-fail']) {
    const backend = new InMemoryTileSwapBackend();
    const swap = new ColdTileSwapManager({ backend });
    const original = new Uint8Array(size * size * 4).fill(173);
    if (!action.endsWith('fail')) await backend.put('disk', original);
    const cpu: SwappableColdTile = { data: new Uint8Array(), compression: 'raw', w: size, h: size,
      swapKey: 'disk', swappedBytes: original.length };
    const item = {
      model: { id: 'L' }, version: 0, stackRevision: 0, pixels: new Container(), gpu: new Map(),
      coldTiles: new Map([['0_0', cpu]]), cleanCache: new Map(), bak: new Map(), bakClean: new Map(),
    };
    const events: string[] = [];
    // Exercise the real sparse edit, backup and replay paths with a recording atlas.
    const manager: LayerManagerInstance = Object.assign(Object.create(LayerManager.prototype), {
      layersMap: new Map([['L', item]]), cols: 1, rows: 1, canvasWidth: size, canvasHeight: size,
      deviceProfile: { isConstrained: true }, reader: async () => [],
      diskPatches: new PendingDiskPatchQueue(), sandwichCache: { getColdTileSwap: () => swap },
      isContextLost: () => false, scheduleHydrate() {}, dropSparsePreview() {}, finishNavigatorEdit() {},
      detachIfPendingAfter() {}, markGutterNeighbors() {}, renderer: { render() { events.push('preview'); } },
      atlas: { draw() { events.push('draw'); } },
      addTile() {
        const tile = { w: size, h: size, slot: {} };
        item.gpu.set('0_0', tile);
        return tile;
      },
      writeTilePixels(_tile: unknown, data: Uint8Array | null) {
        events.push(data?.length === original.length ? 'original' : String(data?.[0] ?? 'clear'));
      },
    });
    const coords = [{ col: 0, row: 0 }];
    assert.deepEqual(manager.takeBackupCleanTiles('L', coords).missing, coords);
    assert.equal(manager.matchesCachedTile('L', { ...coords[0], width: size, height: size, compression: 'raw', data: cpu.data }), false);
    if (action.startsWith('read')) {
      const before = manager.readTilesAsync('L', coords, 'before');
      if (action === 'read') assert.deepEqual((await before)[0].data, original);
      else await assert.rejects(before, /Cold tile read failed/);
      item.pixels.destroy();
      await swap.dispose();
      continue;
    }
    const target = manager.drawTarget('L');
    assert.ok(target && 'draw' in target);
    const input = new Container();
    target.draw(input, 4, 4, 1, 1);
    const pixel = new Uint8Array([42, 0, 0, 255]);
    manager.writeRegion('L', 1, 1, 1, 1, pixel);
    pixel.fill(0);
    manager.writeRegion('L', 1, 1, 1, 1, pixel);
    assert.equal(item.bak.size + item.gpu.size, 0);
    assert.equal(item.pixels.children.length, 1);
    const commits: boolean[] = [];
    assert.equal(manager.deferDiskCommit('L', cancelled => commits.push(cancelled)), true);
    assert.deepEqual(commits, []);
    if (action === 'replace') item.coldTiles.set('0_0', { ...cpu, data: original.slice(), swapKey: undefined });
    if (action === 'revert') manager.revertToPingPong('L');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(commits, [action === 'revert']);
    assert.equal(item.pixels.children.length, 0);
    if (action === 'restore') {
      assert.deepEqual(events, ['preview', 'original', 'draw', '42', 'clear']);
      assert.deepEqual(item.bakClean.get('0_0').data, original);
    } else {
      assert.deepEqual(events, ['preview']);
      assert.equal(item.gpu.size, 0);
      if (action === 'fail') assert.equal(cpu.swapKey, 'disk');
    }
    input.destroy();
    item.pixels.destroy();
    await swap.dispose();
  }
});

test('T5 transferred batch recovers losslessly when worker returns raw buffers on error', async () => {
  const original = tiles().slice(0, 6);
  const baseline = await compressTilesWithRunner(original);
  const packed = await compressTilesWithRunner(original, async (batch) => {
    // Simulate postMessage transfer detaching the caller views, while worker returns intact copies on catch.
    const returnedRaw = batch.map((t) => t.raw.slice());
    for (const t of batch) t.raw = new Uint8Array(0);
    const err = new Error('simulated worker failure') as Error & { returnedRaw?: Uint8Array[] };
    err.returnedRaw = returnedRaw;
    throw err;
  }, 2);
  assert.equal(packed.length, baseline.length);
  for (let i = 0; i < baseline.length; i++) {
    assert.deepEqual(packed[i].data, baseline[i].data);
  }
});

type LayerManagerInstance = import('../src/engine/LayerManager.ts').LayerManager;
