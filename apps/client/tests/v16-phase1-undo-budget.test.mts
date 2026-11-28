import test from 'node:test';
import assert from 'node:assert/strict';
import type { ScopedUndoOp, TileData } from '@atelier/shared';
import {
  computeDefaultUndoMemoryBudgetBytes,
  detectConstrainedDevice,
  UNDO_BUDGET_CONSTRAINED_BYTES,
  UNDO_BUDGET_DESKTOP_BYTES,
  UNDO_BUDGET_TABLET_BYTES,
} from '../src/engine/gpuProfile';
import {
  estimateScopedUndoOpBytes,
  MIN_RETAINED_UNDO_STEPS,
  ScopedUndoManager,
} from '../src/engine/ScopedUndoManager';
import {
  clampUndoMemoryBudgetMb,
  resolveUndoMemoryBudgetBytes,
} from '../src/services/performanceSettings';

const MB = 1024 * 1024;

function makeTile(col: number, row: number, byteSize: number): TileData {
  const data = new Uint8Array(byteSize);
  data[0] = col & 255;
  data[byteSize - 1] = row & 255;
  return {
    col,
    row,
    width: 256,
    height: 256,
    compression: 'lz4',
    data,
    byteLength: byteSize,
  };
}

function makeOp(id: string, payloadBytes: number, groupId?: string): ScopedUndoOp {
  const half = Math.max(16, Math.floor(payloadBytes / 2));
  return {
    opId: id,
    userId: 'u1',
    layerId: 'l1',
    opType: 'STROKE',
    groupId,
    beforeTiles: [makeTile(0, 0, half)],
    afterTiles: [makeTile(0, 0, payloadBytes - half)],
    timestamp: Date.now(),
  };
}

test('gpuProfile computes dynamic default undo byte budget by device tier', () => {
  const phone = detectConstrainedDevice({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile',
    deviceMemory: 8,
    coarsePointer: true,
    screenMinSide: 412,
    maxTouchPoints: 5,
  });
  assert.equal(phone.memoryTier, 'constrained');
  assert.equal(computeDefaultUndoMemoryBudgetBytes(phone), UNDO_BUDGET_CONSTRAINED_BYTES);
  assert.equal(computeDefaultUndoMemoryBudgetBytes(phone), 128 * MB);

  const lowRamDesktop = detectConstrainedDevice({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    deviceMemory: 4,
    coarsePointer: false,
    screenMinSide: 1080,
    maxTouchPoints: 0,
  });
  assert.equal(lowRamDesktop.memoryTier, 'constrained');
  assert.equal(computeDefaultUndoMemoryBudgetBytes(lowRamDesktop), 128 * MB);

  const tablet = detectConstrainedDevice({
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)',
    platform: 'MacIntel',
    deviceMemory: 8,
    coarsePointer: true,
    screenMinSide: 820,
    maxTouchPoints: 5,
  });
  assert.equal(tablet.memoryTier, 'tablet');
  assert.equal(computeDefaultUndoMemoryBudgetBytes(tablet), UNDO_BUDGET_TABLET_BYTES);
  assert.equal(computeDefaultUndoMemoryBudgetBytes(tablet), 256 * MB);

  const desktop = detectConstrainedDevice({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    deviceMemory: 16,
    coarsePointer: false,
    screenMinSide: 1440,
    maxTouchPoints: 0,
  });
  assert.equal(desktop.memoryTier, 'desktop');
  assert.equal(computeDefaultUndoMemoryBudgetBytes(desktop), UNDO_BUDGET_DESKTOP_BYTES);
  assert.equal(computeDefaultUndoMemoryBudgetBytes(desktop), 768 * MB);

  assert.equal(clampUndoMemoryBudgetMb(64), 256);
  assert.equal(clampUndoMemoryBudgetMb(4096), 2048);
  assert.equal(
    resolveUndoMemoryBudgetBytes(
      { undoMemoryBudgetMode: 'custom', undoMemoryBudgetMb: 1024, showPerformanceStatusBar: false },
      phone,
    ),
    1024 * MB,
  );
  assert.equal(
    resolveUndoMemoryBudgetBytes(
      { undoMemoryBudgetMode: 'auto', undoMemoryBudgetMb: 1024, showPerformanceStatusBar: false },
      phone,
    ),
    128 * MB,
  );
});

test('ScopedUndoManager estimates op bytes and trims accurately to byte budget while keeping >= 5 recent steps', () => {
  const mgr = new ScopedUndoManager(100, 3 * MB);
  const ops: ScopedUndoOp[] = [];
  for (let i = 0; i < 12; i++) {
    const op = makeOp(`op-${i}`, 512 * 1024); // ~0.5 MB per step
    ops.push(op);
    mgr.push(op);
  }

  // Budget is 3 MB; each op is ~0.5 MB + tiny overhead -> 5 ops fit (~2.5 MB), 6 ops exceed 3 MB.
  assert.equal(mgr.getUndoCount('u1'), 5);
  assert.ok(mgr.getTotalBytes() <= 3 * MB, `Expected total bytes <= 3MB, got ${mgr.getTotalBytes()}`);

  // Verify the oldest dropped ops had their buffers released and recent 5 kept intact
  for (let i = 0; i < 7; i++) {
    assert.equal(ops[i].beforeTiles.length, 0);
    assert.equal(ops[i].afterTiles.length, 0);
    assert.equal(ops[i].estimatedBytes, 0);
  }
  const remainingIds = mgr.inspect().undo.map((o) => o.opId);
  assert.deepEqual(remainingIds, ['op-7', 'op-8', 'op-9', 'op-10', 'op-11']);

  // Even when pushing giant ops that exceed budget, at least 5 recent steps must be retained
  const tightMgr = new ScopedUndoManager(100, 1 * MB);
  for (let i = 0; i < 8; i++) {
    tightMgr.push(makeOp(`big-${i}`, 600 * 1024));
  }
  assert.equal(tightMgr.getUndoCount('u1'), MIN_RETAINED_UNDO_STEPS);
  assert.deepEqual(
    tightMgr.inspect().undo.map((o) => o.opId),
    ['big-3', 'big-4', 'big-5', 'big-6', 'big-7'],
  );
});

test('ScopedUndoManager.trimToByteBudget prioritizes redo stack and preserves grouped logical steps', () => {
  const mgr = new ScopedUndoManager(100, 20 * MB);
  for (let i = 0; i < 8; i++) {
    mgr.beginGroup(`grp-${i}`);
    mgr.push(makeOp(`g-${i}-a`, 300 * 1024));
    mgr.push(makeOp(`g-${i}-b`, 300 * 1024));
    mgr.endGroup();
  }
  assert.equal(mgr.getUndoCount('u1'), 8);
  // Undo 2 groups so redo has 2 groups (~1.2 MB) and undo has 6 groups (~3.6 MB)
  mgr.undoGroup('u1');
  mgr.undoGroup('u1');
  assert.equal(mgr.getUndoCount('u1'), 6);
  assert.equal(mgr.getRedoCount('u1'), 2);

  // Trim to 3.7 MB: should drop redo groups first before touching undo stack
  const freed = mgr.trimToByteBudget(Math.floor(3.7 * MB));
  assert.ok(freed > 1 * MB);
  assert.equal(mgr.getRedoCount('u1'), 0);
  assert.equal(mgr.getUndoCount('u1'), 6);
});

test('ScopedUndoManager.emergencyTrim releases target ratio while always keeping at least 5 recent undo steps', () => {
  const mgr = new ScopedUndoManager(100, 64 * MB);
  for (let i = 0; i < 14; i++) {
    mgr.push(makeOp(`step-${i}`, 512 * 1024));
  }
  assert.equal(mgr.getUndoCount('u1'), 14);
  const beforeBytes = mgr.getTotalBytes();

  // Emergency trim 50%
  const res50 = mgr.emergencyTrim(0.5);
  assert.ok(res50.freedBytes >= beforeBytes * 0.45);
  assert.ok(res50.remainingBytes <= beforeBytes * 0.55);
  assert.equal(mgr.getUndoCount('u1'), 7);
  assert.equal(res50.droppedOps, 7);

  // Aggressive emergency trim 95% must still retain at least 5 most recent steps
  const res95 = mgr.emergencyTrim(0.95);
  assert.equal(mgr.getUndoCount('u1'), MIN_RETAINED_UNDO_STEPS);
  assert.equal(res95.droppedOps, 2);
  assert.deepEqual(
    mgr.inspect().undo.map((o) => o.opId),
    ['step-9', 'step-10', 'step-11', 'step-12', 'step-13'],
  );

  // Subsequent emergencyTrim when already at 5 steps drops 0 steps
  const resAtFloor = mgr.emergencyTrim(0.95);
  assert.equal(resAtFloor.droppedOps, 0);
  assert.equal(mgr.getUndoCount('u1'), MIN_RETAINED_UNDO_STEPS);
});

test('estimateScopedUndoOpBytes accounts for tiles, removed layers, selections, and foreign masks', () => {
  const op: ScopedUndoOp = {
    opId: 'complex-1',
    userId: 'u1',
    layerId: 'l1',
    opType: 'LAYER_DELETE',
    beforeTiles: [makeTile(0, 0, 10_000)],
    afterTiles: [makeTile(0, 0, 12_000)],
    inkTiles: [makeTile(0, 0, 4_000)],
    layerRemoved: {
      model: { id: 'l1', name: 'Layer 1' },
      tiles: [makeTile(1, 0, 20_000)],
      mask: { model: { id: 'm1' }, tiles: [makeTile(1, 0, 8_000)] },
    },
    selectionBefore: {
      width: 100,
      height: 100,
      bounds: { minX: 0, minY: 0, maxX: 99, maxY: 99 },
      activePixelCount: 10000,
      compression: 'raw',
      data: new Uint8Array(10_000),
    },
    foreign: new Map([['0_0', new Uint8Array(65_536)]]),
    timestamp: Date.now(),
  };
  const estimated = estimateScopedUndoOpBytes(op);
  assert.ok(estimated >= 129_536, `Expected >= 129536, got ${estimated}`);
  assert.equal(op.estimatedBytes, estimated);
});
