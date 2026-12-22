import assert from 'node:assert/strict';
import test from 'node:test';
import { decompressTileBuffer, restoreCanvasCut, takeCanvasCut, type LayerTileSnapshot, type TileData } from '@atelier/shared';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';

const tile = (col: number, row: number, width: number, height: number, value: number): TileData => {
  const data = new Uint8Array(width * height * 4).fill(value);
  return { col, row, width, height, compression: 'raw', data, byteLength: data.length };
};
const at = (t: TileData, x: number, y: number) => {
  const raw = t.compression === 'raw' ? t.data as Uint8Array : decompressTileBuffer(t.data as Uint8Array, t.compression, t.width * t.height * 4);
  return raw[(y * t.width + x) * 4];
};
const stroke = (id: string, minX: number, maxX: number) => ({ id, anchors: [], bounds: { minX, maxX, minY: 10, maxY: 20 } });

test('a larger canvas cuts nothing off', () => {
  const layer: LayerTileSnapshot = { layerId: 'a', name: 'A', tiles: [tile(0, 0, 256, 256, 9)] };
  assert.equal(takeCanvasCut([layer], { width: 300, height: 256 }, { width: 400, height: 300, offsetX: 50, offsetY: 0 }), null);
});

test('what a smaller canvas cut off comes back around what is there now', () => {
  const from = { width: 300, height: 256 };
  const layer: LayerTileSnapshot = {
    layerId: 'a', name: 'A', tiles: [tile(0, 0, 256, 256, 9), tile(1, 0, 44, 256, 7)],
    vectorStrokes: [stroke('left', 0, 30), stroke('mid', 80, 90), stroke('right', 260, 290)],
  };
  // Keeps x 50…250
  const cut = takeCanvasCut([layer], from, { width: 200, height: 256, offsetX: -50, offsetY: 0 })!;
  assert.deepEqual(cut.kept, { x0: 50, y0: 0, x1: 250, y1: 256 });
  assert.deepEqual(cut.layers[0].strokes!.map((s) => [s.at, s.stroke.id]), [[0, 'left'], [2, 'right']]);

  // Meanwhile the kept part was painted over with 5 and moved back to the old size
  const now: LayerTileSnapshot = { layerId: 'a', name: 'A', tiles: [tile(0, 0, 256, 256, 5)], vectorStrokes: [stroke('mid', 80, 90)] };
  const back = restoreCanvasCut(now, cut.layers[0], cut.kept, from.width, from.height);
  const [first, second] = back.tiles.sort((a, b) => a.col - b.col);
  assert.deepEqual([at(first, 49, 3), at(first, 50, 3), at(first, 249, 3), at(first, 250, 3)], [9, 5, 5, 9]);
  assert.equal(at(second, 0, 0), 7);
  assert.deepEqual(back.vectorStrokes!.map((s) => s.id), ['left', 'mid', 'right']);
});

test('the undo list counts a cut and follows layers that came back under a new id', () => {
  const undo = new ScopedUndoManager();
  const cut = takeCanvasCut([{ layerId: 'a', name: 'A', tiles: [tile(0, 0, 256, 256, 9)] }], { width: 256, height: 256 }, { width: 100, height: 100, offsetX: 0, offsetY: 0 })!;
  const op: any = { opId: '1', userId: 'u', layerId: '', opType: 'CANVAS_SIZE', beforeTiles: [], afterTiles: [], timestamp: 0, canvasSize: { width: 256, height: 256, offsetX: 0, offsetY: 0, cut, cutId: 'c' } };
  undo.push(op);
  assert.ok(undo.getUndoBytes() > cut.bytes);
  undo.remapLayer('a', 'b');
  undo.remapLayer('b', 'c');
  assert.equal(cut.layers[0].layerId, 'c');
  assert.equal(op.canvasSize.ids!.a, 'c');
  assert.equal(op.labelKey, 'canvasSize');
});
