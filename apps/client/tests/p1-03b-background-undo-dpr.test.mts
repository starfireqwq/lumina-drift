import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ScopedUndoOp, TileData } from '@atelier/shared';
import { computeIdbTileBatchLimits } from '../src/services/offlineStore.ts';
import { computeThumbDrainDelayMs } from '../src/engine/LayerThumbnailService.ts';
import { ScopedUndoManager, shareImmutableUndoTileBuffers } from '../src/engine/ScopedUndoManager.ts';
import { AdaptiveDisplayResolutionController } from '../src/engine/gpuProfile.ts';

test('IDB clone limits retain a progress floor and shrink for either pressure signal', () => {
  assert.deepEqual(computeIdbTileBatchLimits({}),
    { maxItems: 64, minItems: 2, maxBytes: 512 * 1024, maxDurationMs: 4 });
  for (const flags of [{ isConstrained: true }, { recentInputActive: true },
    { isConstrained: true, recentInputActive: true }]) {
    assert.deepEqual(computeIdbTileBatchLimits(flags),
      { maxItems: 24, minItems: 1, maxBytes: 256 * 1024, maxDurationMs: 2.5 });
  }
});

test('thumbnail drains respect input, GPU pressure, and remote cadence', () => {
  const idle = {
    local: false, activelyDrawing: false, msSinceLastDraw: 1000, msSinceLastInteraction: 900,
    pendingReads: 0, hasActiveBackup: false, msSinceLastRemoteThumb: 6000,
    defaultLocalDelayMs: 20, defaultRemoteIntervalMs: 6000,
  };
  const local = { ...idle, local: true, msSinceLastDraw: 180 };
  assert.equal(computeThumbDrainDelayMs(idle), null);
  assert.equal(computeThumbDrainDelayMs(local), null);
  for (const busy of [{ activelyDrawing: true }, { msSinceLastDraw: 179 }, { pendingReads: 1 }]) {
    assert.equal(computeThumbDrainDelayMs({ ...local, ...busy }), 120);
  }
  for (const busy of [{ activelyDrawing: true }, { msSinceLastDraw: 999 },
    { msSinceLastInteraction: 899 }, { pendingReads: 1 }, { hasActiveBackup: true }]) {
    assert.equal(computeThumbDrainDelayMs({ ...idle, ...busy }), 600);
  }
  assert.equal(computeThumbDrainDelayMs({ ...idle, msSinceLastRemoteThumb: 5900 }), 100);
});

function tile(value: number): TileData {
  return { col: 1, row: 2, width: 1, height: 1, compression: 'raw', bitDepth: 8,
    data: Uint8Array.of(3, 4, 5, value) };
}

function stroke(value: number, layerId = 'a'): ScopedUndoOp {
  return { opId: layerId + value, userId: 'me', opType: 'stroke', layerId, timestamp: value,
    beforeTiles: [tile(value)], afterTiles: [tile(value + 1)] };
}

test('only matching snapshot bytes, geometry, layer and encoding share storage', () => {
  const prev = stroke(1);
  for (const change of [{ col: 0 }, { row: 1 }, { width: 2 }, { height: 2 },
    { compression: 'lz4' }, { bitDepth: 16 }, { data: tile(9).data },
    { data: Uint8Array.of(3, 4, 5) }, { data: 'abc' }]) {
    const next = stroke(2);
    Object.assign(next.beforeTiles[0], change);
    assert.equal(shareImmutableUndoTileBuffers(prev, next), 0);
    assert.notStrictEqual(next.beforeTiles[0].data, prev.afterTiles[0].data);
  }
  assert.equal(shareImmutableUndoTileBuffers(prev, stroke(2, 'b')), 0);
  const same = stroke(2);
  same.afterTiles = [tile(2)];
  assert.equal(shareImmutableUndoTileBuffers(prev, same), 8);
  assert.strictEqual(same.afterTiles[0].data, prev.afterTiles[0].data);
  assert.equal(shareImmutableUndoTileBuffers(prev, same), 0);
});

test('shared bytes survive undo, redo, and eviction of the first stroke', () => {
  const history = new ScopedUndoManager(2);
  const first = stroke(1), second = stroke(2);
  history.push(first);
  history.push(second);
  assert.strictEqual(second.beforeTiles[0].data, first.afterTiles[0].data);
  const stats = history.getMemoryStats();
  assert.equal(stats.sharedSavedBytes, 4);
  assert.equal(stats.uniqueUsedBytes, stats.usedBytes - 4);
  assert.deepEqual(history.undo()?.beforeTiles[0].data, tile(2).data);
  assert.equal(history.getMemoryStats().sharedSavedBytes, 4);
  assert.deepEqual(history.undo()?.beforeTiles[0].data, tile(1).data);
  assert.deepEqual(history.redo()?.afterTiles[0].data, tile(2).data);
  assert.deepEqual(history.redo()?.afterTiles[0].data, tile(3).data);
  history.push(stroke(4, 'b'));
  assert.equal(first.afterTiles.length, 0);
  assert.deepEqual(second.beforeTiles[0].data, tile(2).data);
  assert.equal(history.getMemoryStats().sharedSavedBytes, 0);
});

test('interleaved layer history still finds the preceding snapshot on the same layer', () => {
  const history = new ScopedUndoManager();
  const first = stroke(1), other = stroke(1, 'b'), next = stroke(2);
  for (const op of [first, other, next]) history.push(op);
  assert.strictEqual(next.beforeTiles[0].data, first.afterTiles[0].data);
  assert.notStrictEqual(next.beforeTiles[0].data, other.afterTiles[0].data);
});

test('default DPR windows require 12 slow and 45 fast frames, with strict thresholds', () => {
  const dpr = new AdaptiveDisplayResolutionController({ baseResolution: 1.5 });
  for (let i = 0; i < 12; i++) assert.equal(dpr.recordFrame(16.67 * 1.25).changed, false);
  for (let i = 0; i < 11; i++) assert.equal(dpr.recordFrame(25).changed, false);
  assert.deepEqual(dpr.recordFrame(25), { resolution: 1.375, changed: true });
  for (let i = 0; i < 45; i++) assert.equal(dpr.recordFrame(16.67 * 0.85).changed, false);
  for (let i = 0; i < 44; i++) assert.equal(dpr.recordFrame(10).changed, false);
  assert.deepEqual(dpr.recordFrame(10), { resolution: 1.5, changed: true });
});

test('120 Hz DPR changes only after consecutive frames outside the hysteresis band', () => {
  const dpr = new AdaptiveDisplayResolutionController({
    baseResolution: 1.25, minResolution: 0.75, targetFrameMs: 8.33,
    step: 0.25, degradeWindow: 3, recoverWindow: 4,
  });
  for (const ms of [50, 8, 11, 11, 8, 11, 11]) assert.equal(dpr.recordFrame(ms).changed, false);
  assert.deepEqual(dpr.recordFrame(11), { resolution: 1, changed: true });
  for (let i = 0; i < 6; i++) dpr.recordFrame(12);
  assert.equal(dpr.getResolution(), 0.75);
  for (const ms of [6, 6, 6, 8, 6, 6, 6]) assert.equal(dpr.recordFrame(ms).changed, false);
  assert.deepEqual(dpr.recordFrame(6), { resolution: 1, changed: true });
  for (let i = 0; i < 8; i++) dpr.recordFrame(6);
  assert.equal(dpr.getResolution(), 1.25);
  assert.equal(dpr.setBaseResolution(0.625), 0.625);
  for (let i = 0; i < 3; i++) dpr.recordFrame(20);
  assert.equal(dpr.getResolution(), 0.625);
  assert.equal(dpr.reset(), 0.625);
});
