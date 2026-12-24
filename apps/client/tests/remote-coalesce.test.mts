import test from 'node:test';
import assert from 'node:assert/strict';
import type { OpBroadcastPacket } from '@atelier/shared';
import { RemoteStrokeCoalescer } from '../src/engine/RemoteStrokeCoalescer';

const tile = (col: number, mark: number) => ({ col, row: 0, width: 256, height: 256, compression: 'lz4', data: new Uint8Array([mark]) });
const patch = (seq: number, id: string, cols: number[]) => ({
  type: 'OP_BROADCAST', canvasId: 'c', seq, userId: 'u', displayName: 'u', layerId: 'l', opType: 'TILE_PATCH',
  payload: { tiles: cols.map((c) => tile(c, seq)), clientOpId: id, baseSeq: seq - 1 }, timestamp: seq,
}) as unknown as OpBroadcastPacket;

test('a merged patch names every edit in it, so one that was applied before does not hide the others', () => {
  const { ops } = new RemoteStrokeCoalescer().coalesceBatch([patch(5, 'x', [0, 1]), patch(6, 'y', [1, 2])]);
  assert.equal(ops.length, 1);
  const payload = ops[0].payload as { tiles: Array<{ col: number; data: Uint8Array }>; coalescedClientOpIds: string[]; baseSeq: number };
  assert.deepEqual(payload.coalescedClientOpIds, ['x', 'y']);
  assert.deepEqual(payload.tiles.map((t) => [t.col, t.data[0]]).sort(), [[0, 5], [1, 6], [2, 6]], 'the later edit wins where both painted');
  assert.equal(payload.baseSeq, 4);
});

test('a single patch goes through as it is', () => {
  const only = patch(5, 'x', [0]);
  assert.equal(new RemoteStrokeCoalescer().coalesceBatch([only]).ops[0], only);
});
