import assert from 'node:assert/strict';
import test from 'node:test';
import { compressTileBuffer, tileToRgba, type TileData } from '@atelier/shared';
import { canvasSnapshotStore, tilesToRestore } from '../src/engine/canvasSnapshots';

const SIZE = 16;
const tile = (col: number, value: number): TileData => {
  const { compression, data } = compressTileBuffer(new Uint8Array(SIZE * SIZE * 4).fill(value), 'lz4');
  return { col, row: 0, width: SIZE, height: SIZE, compression, data, byteLength: data.byteLength };
};
const capture = (tiles: TileData[]) => canvasSnapshotStore.capture({
  canvasId: 'c', name: 's', width: 64, height: 16, tileSize: SIZE, previewDataUrl: '',
  layers: [{ layerId: 'l', layerName: 'L', tiles }],
});

test('unchanged tiles are shared between snapshots, changed ones are not', () => {
  canvasSnapshotStore.clear('c');
  const first = capture([tile(0, 10), tile(1, 20)]);
  const second = capture([tile(0, 10), tile(1, 99)]);
  assert.equal(second.layers[0].tiles[0], first.layers[0].tiles[0]);
  assert.notEqual(second.layers[0].tiles[1], first.layers[0].tiles[1]);
});

test('restoring writes changed tiles and clears paint added later; undo gets the same tiles', () => {
  const kept = [tile(0, 10), tile(1, 20)], now = [tile(0, 10), tile(1, 99), tile(2, 50)];
  const after = tilesToRestore(kept, now), before = tilesToRestore(now, kept);
  assert.deepEqual(after.map((t) => [t.col, tileToRgba(t)[0]]), [[1, 20], [2, 0]]);
  assert.deepEqual(before.map((t) => [t.col, tileToRgba(t)[0]]), [[1, 99], [2, 50]]);
  assert.deepEqual(tilesToRestore([], [tile(3, 7)]).map((t) => tileToRgba(t)[3]), [0]);
});
