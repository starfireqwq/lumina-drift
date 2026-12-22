import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { compressTileBuffer, tileToRgba, type LayerModel, type TileData } from '@atelier/shared';
import {
  CanvasSnapshotStore, decodeSnapshotIndex, MAX_CANVAS_SNAPSHOTS, memorySnapshotStorage, parseSnapshotPackFile, SNAPSHOT_INDEX_FILE,
  tileHash, tilesToRestore, type SnapshotStorage,
} from '../src/engine/canvasSnapshots';
import { packShotProject, unpackShotProject } from '../src/engine/shotProjectFile';

const SIZE = 16;
const tile = (col: number, value: number, compression: 'lz4' | 'raw' = 'lz4'): TileData => {
  const rgba = new Uint8Array(SIZE * SIZE * 4).fill(value);
  const packed = compression === 'raw' ? { compression, data: rgba } : compressTileBuffer(rgba, 'lz4');
  return { col, row: 0, width: SIZE, height: SIZE, compression: packed.compression, data: packed.data, byteLength: packed.data.byteLength };
};
const model = (id: string, extra: Partial<LayerModel> = {}) =>
  ({ id, name: id, layerType: 'raster', parentId: null, sortOrder: 0, opacity: 1, ...extra }) as LayerModel;
const input = (tiles: TileData[], canvasId = 'c', layer = model('l')) => ({
  canvasId, name: 's', width: 64, height: 16, previewDataUrl: 'data:image/webp;base64,AA==', layers: [{ model: layer, tiles }],
});
const firsts = (tiles: TileData[]) => tiles.map((t) => [t.col, tileToRgba(t)[0]]).sort((a, b) => a[0] - b[0]);

test('snapshots outlive the app, and only changed tiles are stored again', async () => {
  const storage = memorySnapshotStorage();
  const packed: number[] = [];
  const write: SnapshotStorage = {
    ...storage,
    write: (id, change) => { packed.push(change.putPacks?.size ?? 0); return storage.write(id, change); },
  };
  const store = new CanvasSnapshotStore(write);
  await store.capture(input([tile(0, 10), tile(1, 20)]));
  await store.capture(input([tile(0, 10), tile(1, 99)]));
  await store.capture(input([tile(0, 10), tile(1, 99)]));
  assert.deepEqual(packed, [1, 1, 0]);
  const later = new CanvasSnapshotStore(storage);
  const [third, second, first] = await later.load('c');
  assert.deepEqual(firsts(await later.readTiles('c', first.layers[0])), [[0, 10], [1, 20]]);
  assert.deepEqual(firsts(await later.readTiles('c', second.layers[0])), [[0, 10], [1, 99]]);
  assert.deepEqual(firsts(await later.readTiles('c', third.layers[0], (t) => t.col === 1)), [[1, 99]]);
  // Deleting the first keeps the tile the others share with it
  await later.remove('c', first.id);
  assert.deepEqual(firsts(await later.readTiles('c', second.layers[0])), [[0, 10], [1, 99]]);
  await later.remove('c', second.id);
  await later.remove('c', third.id);
  for (const { pack } of [...first.layers[0].tiles, ...second.layers[0].tiles]) assert.equal(await storage.pack('c', pack), null);
});

test('a full canvas or a full disk says so and changes nothing', async () => {
  const storage = memorySnapshotStorage();
  let broken = false;
  const store = new CanvasSnapshotStore({ ...storage, write: async (...a) => { if (broken) throw new Error('quota'); return storage.write(...a); } });
  for (let i = 0; i < MAX_CANVAS_SNAPSHOTS - 1; i++) await store.capture(input([tile(0, i + 1)]));
  broken = true;
  await assert.rejects(store.capture(input([tile(0, 200)])), { code: 'storage' });
  await assert.rejects(store.rename('c', store.list('c')[0].id, 'x'), { code: 'storage' });
  assert.equal(store.list('c').length, MAX_CANVAS_SNAPSHOTS - 1);
  assert.equal(store.list('c')[0].name, 's');
  broken = false;
  await store.capture(input([tile(0, 201)]));
  await assert.rejects(store.capture(input([tile(0, 202)])), { code: 'full' });
  assert.equal(await store.rename('c', store.list('c')[0].id, '  line art '), true);
  assert.equal(store.list('c')[0].name, 'line art');
  await store.deleteCanvas('c');
  assert.equal((await store.load('c')).length, 0);
});

test('a layer that comes back under a new id is followed, repeated cels too', async () => {
  const storage = memorySnapshotStorage();
  const store = new CanvasSnapshotStore(storage);
  const cel = model('cel', { parentId: 'folder', meta: { cel: { ref: 'l' } } as LayerModel['meta'] });
  await store.capture({ ...input([tile(0, 5)]), layers: [{ model: model('l'), tiles: [tile(0, 5)] }, { model: cel, tiles: [] }] });
  store.remapLayer('c', 'l', 'l2');
  store.remapLayer('c', 'folder', 'folder2');
  await store.flush();
  const [entry] = await new CanvasSnapshotStore(storage).load('c');
  assert.deepEqual(entry.layers.map((l) => [l.model.id, l.model.parentId, l.model.meta?.cel?.ref]), [['l2', null, undefined], ['cel', 'folder2', 'l2']]);
  // The tiles known under the old id are still shared
  await store.capture(input([tile(0, 5)], 'c', model('l2')));
  assert.equal(store.list('c')[0].layers[0].tiles[0].pack, entry.layers[0].tiles[0].pack);
});

test('a project file holds the newest snapshots that fit and gives them back under new layer ids', async () => {
  const store = new CanvasSnapshotStore(memorySnapshotStorage());
  await store.capture(input([tile(0, 10), tile(1, 20)]));
  await store.capture(input([tile(0, 10), tile(1, 99)]));
  const { files, leftOut } = await store.exportFiles('c');
  assert.equal(leftOut, 0);
  const packs = new Map([...files].flatMap(([name, data]) => { const id = parseSnapshotPackFile(name); return id ? [[id, data as Uint8Array] as const] : []; }));
  assert.equal(packs.size, 2);
  const entries = decodeSnapshotIndex(files.get(SNAPSHOT_INDEX_FILE) as string, (id) => packs.has(id));
  const other = new CanvasSnapshotStore(memorySnapshotStorage());
  await other.importFiles('d', entries, packs, new Map([['l', 'new']]));
  assert.deepEqual(other.list('d').map((e) => [e.canvasId, e.layers[0].model.id, e.name]), [['d', 'new', 's'], ['d', 'new', 's']]);
  assert.deepEqual(firsts(await other.readTiles('d', other.list('d')[1].layers[0])), [[0, 10], [1, 20]]);
  const small = await store.exportFiles('c', 120);
  assert.ok(small.leftOut > 0);
  // A damaged file: what cannot be read is left out, the rest stays
  const lost = [...packs.keys()].find((id) => id !== entries[1].layers[0].tiles[0].pack)!;
  assert.equal(decodeSnapshotIndex(files.get(SNAPSHOT_INDEX_FILE) as string, (id) => id !== lost).length, 1);
  assert.deepEqual(decodeSnapshotIndex('{"version":2}', () => true), []);
});

test('an animation project keeps the snapshots once, whatever its shots', async () => {
  const store = new CanvasSnapshotStore(memorySnapshotStorage());
  await store.capture(input([tile(0, 10)]));
  const { files } = await store.exportFiles('c');
  const layers = [model('s1', { layerType: 'group', meta: { shot: {} } as LayerModel['meta'] }), model('l', { parentId: 's1' })];
  const canvas = { id: 'c', title: 'Film', width: 64, height: 16 } as any;
  const packOne = async (_c: unknown, ls: LayerModel[]) => {
    const z = new JSZip();
    z.file('layers/hierarchy.json', JSON.stringify(ls));
    return { blob: new Blob([await z.generateAsync({ type: 'uint8array' })]), previewDataUrl: '', meta: {} as any };
  };
  const snapshotFiles = [...files].map(([path, data]) => ({ path, data: typeof data === 'string' ? new TextEncoder().encode(data) : data }));
  const { uint8, json } = await packShotProject({ canvas, layers, getLayerCanvases: async () => [], packOne, snapshotFiles, appVersion: 't' });
  const back = await unpackShotProject(await JSZip.loadAsync(uint8), { readUint8Array: (f: JSZip.JSZipObject) => f.async('uint8array') } as any, json,
    async () => ({ meta: { canvas }, layers: [layers[1]], layerPngDataUrls: {}, vectorStrokes: {}, previewDataUrl: null }) as any);
  assert.equal(back.snapshots?.entries.length, 1);
  assert.equal(back.snapshots?.packs.size, 1);
});

test('a tile is named by what it holds', () => {
  assert.equal(tileHash(tile(0, 10)), tileHash(tile(3, 10)));
  assert.notEqual(tileHash(tile(0, 10)), tileHash(tile(0, 11)));
  const a = tile(0, 0, 'raw'), b = tile(0, 0, 'raw');
  (b.data as Uint8Array)[SIZE * SIZE * 4 - 1] = 1;
  assert.notEqual(tileHash(a), tileHash(b));
});

test('restoring writes changed tiles and clears paint added later; undo gets the same tiles', () => {
  const kept = [tile(0, 10), tile(1, 20)], now = [tile(0, 10), tile(1, 99), tile(2, 50)];
  const after = tilesToRestore(kept, now), before = tilesToRestore(now, kept);
  assert.deepEqual(after.map((t) => [t.col, tileToRgba(t)[0]]), [[1, 20], [2, 0]]);
  assert.deepEqual(before.map((t) => [t.col, tileToRgba(t)[0]]), [[1, 99], [2, 50]]);
  assert.deepEqual(tilesToRestore([], [tile(3, 7)]).map((t) => tileToRgba(t)[3]), [0]);
});
