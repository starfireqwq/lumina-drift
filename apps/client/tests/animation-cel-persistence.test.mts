import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostAuthoritySequencer } from '../src/engine/p2p/p2pStarProtocol';
import { P2PStarSession } from '../src/engine/p2p/P2PStarSession';
import { decompressTileBuffer, sanitizeLayerMetaForType } from '@atelier/shared';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine';
import { savedSelections } from '../src/engine/savedSelections';
import { inBrowser } from './mobile-browser.mts';

test('animation and cel metadata survive validation on every drawing and folder type', () => {
  const animation = { fps: 24, holdLast: true, length: 60, shared: true };
  const cel = { unassigned: true, hold: 3, gapBefore: 4, startFrame: 5, inbetween: true,
    mark: 'inbetween' as const, clipBreak: true, note: 'B', end: 3, drawn: 'ink' };
  for (const type of ['raster', 'vector', 'group'] as const) {
    for (const ref of [undefined, '', 'other']) {
      const meta = { animation, cel: { ...cel, ref } };
      assert.deepEqual(sanitizeLayerMetaForType(type, meta), { ok: true, meta });
    }
  }
});

test('real IndexedDB cold open, early input, hidden tiles, references and project round trip', async t => {
  const data = await inBrowser(`
    import { OfflineSessionStore } from './src/services/offlineStore';
    import { celEntriesOf } from './src/engine/AnimationEngine';
    const Store = OfflineSessionStore.constructor;
  `, async () => {
    const store = new Store();
    const { canvas } = await store.createCanvas({ width: 128, height: 128, title: 'Cels', skipDefaultLayers: true });
    const id = canvas.id;
    const create = (name, layerType, parentId, meta) =>
      store.createLayer(id, { name, layerType, parentId, meta, blendMode: 'normal' });
    const folder = await create('track', 'group', null, { animation: { fps: 12, length: 32 } });
    const a = await create('a', 'raster', folder.id, { cel: { hold: 1 } });
    const group = await create('group', 'group', folder.id, { cel: { hold: 2 } });
    const child = await create('child', 'raster', group.id, null);
    const ref = await create('ref', 'group', folder.id, { cel: { hold: 3, ref: a.id } });
    const spare = await create('spare', 'raster', null, null);
    const vector = await create('vector', 'vector', folder.id, { cel: { hold: 4 } });
    await store.updateLayer(id, spare.id, { parentId: folder.id, meta: { cel: { unassigned: true, hold: 5 } } });
    await store.updateLayer(id, a.id, { isVisible: false, meta: { cel: { hold: 6, mark: 'inbetween', gapBefore: 2 } } });
    await store.updateLayer(id, folder.id, { meta: { animation: { fps: 24, length: 32 } } });
    await store.reorderLayers(id, [a, child, group, ref, vector, spare, folder].map(l => l.id));
    const tile = n => ({ col: 0, row: 0, width: 2, height: 1, compression: 'raw', byteLength: 8,
      data: new Uint8Array([n, 2, 3, 255, 4, 5, n, 255]) });
    const stroke = { id: 'v', layerId: vector.id, color: '#123456', baseWidth: 2, opacity: 1, createdAt: 100,
      bounds: { minX: 2, minY: 4, maxX: 6, maxY: 8 },
      anchors: [{ x: 2, y: 4, width: 2, pressure: 1 }, { x: 6, y: 8, width: 2, pressure: 1 }] };
    await store.writeLayerVectors(id, vector.id, [stroke]);
    await store.writeLayerTiles(id, child.id, [tile(22)]);
    await store.writeLayerTiles(id, spare.id, [tile(33)]);
    await store.writeLayerTiles(id, a.id, [tile(11)]);
    const expected = await store.listLayers(id);
    // No explicit flush or sleep. A timer-only save would still be pending.
    const cold = new Store();
    const first = await cold.listLayers(id);
    const snapshot = async (s, cid = id) => (await s.getSnapshot(cid)).bundle.layers.map(l => ({
      ...l, tiles: l.tiles.map(t => ({ ...t, data: Array.from(t.data) })),
    }));
    const firstPixels = await snapshot(cold);
    cold.commitLocalOp(id, spare.id, 'STROKE', { tiles: [tile(34)] });
    cold.commitLocalTilePatch(id, child.id, [tile(23)]);
    await cold.flushPendingWrites();
    const racing = new Store();
    racing.commitLocalTilePatch(id, a.id, [tile(12)]);
    racing.commitLocalOp(id, vector.id, 'STROKE', { vectorAdded: [{ ...stroke, id: 'v2' }] });
    await racing.flushPendingWrites();
    const reopened = new Store();
    const layers = await reopened.listLayers(id);
    const pixels = await snapshot(reopened);
    const entries = celEntriesOf(layers, folder.id);
    const byLayer = (await reopened.getSnapshot(id)).bundle.layers;
    const imported = await reopened.bulkRestoreProject({ canvas,
      layers: layers.map(l => l.id === a.id ? { ...l, meta: { ...l.meta, paletteColor: 'invalid' } } : l),
      tilesByOldLayerId: new Map(byLayer.map(l => [l.layerId, l.tiles])),
      vectorsByOldLayerId: Object.fromEntries(byLayer.map(l => [l.layerId, l.vectorStrokes])),
    });
    const reimport = new Store();
    const restored = await reimport.listLayers(imported.canvas.id);
    return { canvas, expected, first, firstPixels, layers, pixels, entries, restored,
      restoredPixels: await snapshot(reimport, imported.canvas.id), stroke };
  });
  const { canvas, expected, first, firstPixels, layers, pixels, entries, restored, restoredPixels, stroke } = data;
  assert.deepEqual(first, expected);
  assert.deepEqual(layers, expected);
  const named = (list, name) => list.find(l => l.name === name);
  for (const list of [layers, restored]) {
    assert.equal(list.length, 7);
    assert.equal(named(list, 'a').isVisible, false);
    assert.equal(named(list, 'a').meta.cel.hold, 6);
    assert.equal(named(list, 'track').meta.animation.fps, 24);
    assert.equal(named(list, 'spare').meta.cel.unassigned, true);
    assert.equal(named(list, 'ref').meta.cel.ref, named(list, 'a').id);
    assert.equal(named(list, 'child').parentId, named(list, 'group').id);
    for (const name of ['a', 'spare', 'ref', 'group', 'vector']) assert.equal(named(list, name).parentId, named(list, 'track').id);
  }
  assert.deepEqual(entries.map(e => [e.label, e.hold]), [['a', 6], ['group', 2], ['ref', 3], ['vector', 4]]);
  assert.equal(entries[0].mark, 'inbetween');
  assert.equal(entries[2].ref, entries[0].id);
  assert.deepEqual(restored.map(l => l.name), layers.map(l => l.name));
  const bytes = n => [n, 2, 3, 255, 4, 5, n, 255];
  for (const [name, n] of [['a', 11], ['child', 22], ['spare', 33]] as const) {
    assert.deepEqual(named(firstPixels, name).tiles[0].data, bytes(n));
    for (const list of [pixels, restoredPixels]) assert.deepEqual(named(list, name).tiles[0].data, bytes(n + 1));
  }
  assert.deepEqual(named(pixels, 'vector').vectorStrokes, [stroke, { ...stroke, id: 'v2' }]);
  assert.deepEqual(named(restoredPixels, 'vector').vectorStrokes.map(s => s.layerId), Array(2).fill(named(restored, 'vector').id));
  const lookup = id => pixels.find(l => l.layerId === id);
  t.mock.method(savedSelections, 'exportPayload', async () => []);
  const packed = await LuminaProjectEngine.packProject(canvas, layers, async () => [], undefined, {
    readLayerTiles: async id => lookup(id).tiles.map(t => ({ ...t, data: Uint8Array.from(t.data) })),
    readVectorStrokes: id => lookup(id).vectorStrokes,
  }, undefined, null);
  const unpacked = await LuminaProjectEngine.unpackProject(packed.uint8);
  assert.deepEqual(unpacked.layers, JSON.parse(JSON.stringify(layers)));
  assert.deepEqual(unpacked.vectorStrokes[stroke.layerId], named(pixels, 'vector').vectorStrokes);
  for (const l of pixels.filter(l => l.tiles.length)) {
    const tiles = await unpacked.layerTileProviders![l.layerId]();
    assert.equal(tiles.length, 1);
    assert.deepEqual(Array.from(decompressTileBuffer(tiles[0].data, tiles[0].compression, 8)), l.tiles[0].data);
  }
});


test('direct room sends vector-only cels and keeps edits arriving during initial sync', async () => {
  const host = new P2PStarSession() as any;
  const guest = new P2PStarSession() as any;
  const canvas = { id: 'local_test' } as any;
  const layers = [
    { id: 'track', layerType: 'group', meta: { animation: { fps: 12 } } },
    { id: 'v', layerType: 'vector', parentId: 'track', meta: { cel: { hold: 2 } } },
  ] as any;
  host.authority = new HostAuthoritySequencer({ canvas, layers, hostPeerId: 'h', hostUserId: 'u', hostDisplayName: 'H' });
  Object.assign(host.snapshot, { role: 'host', active: true, localPeerId: 'h', myPermission: 'editor' });
  Object.assign(guest.snapshot, { role: 'guest', active: true, localPeerId: 'g' });
  host.localCanvasId = canvas.id;
  guest.localCanvasId = 'local_guest';
  const strokes = Array.from({ length: 49 }, (_, i) => ({ id: 'v' + i, layerId: 'v', anchors: [] }));
  const received = [];
  const link = { admission: 'accepted', dc: { readyState: 'open' }, queuedDuringSync: [] };
  host.peers.set('g', link);
  host.registerBridge({ getCurrentCanvas: () => canvas, getCurrentLayers: () => layers,
    exportLayerTiles: async () => [], exportLayerVectors: async () => strokes });
  guest.registerBridge({
    applyInitialSyncTiles: (_cid, layer, tiles, vectors) => {
      assert.equal(layer, 'v');
      assert.deepEqual(tiles, []);
      received.push(...vectors);
    },
    applyRemoteTilePatch: packet => received.push(packet),
  });
  const edit = host.orderTilePatch({ canvasId: canvas.id, layerId: 'v', tiles: [],
    vectorAdded: [strokes[1]], vectorRemovedIds: ['v0'] });
  host.sendPacketToLink = async (_link, packet) => {
    if (packet.type === 'WELCOME_MANIFEST') assert.deepEqual(packet.layers, layers);
    if (packet.type === 'SYNC_COMPLETE') host.broadcastFromHost(edit.packet);
    if (packet.type === 'SYNC_LAYER_TILES' || packet.type === 'OP_TILE_PATCH') {
      await guest.handleStarPacket(link, structuredClone(packet));
    }
  };
  await host.streamInitialCanvasToGuest(link);
  assert.deepEqual(received.slice(0, 49), strokes);
  assert.deepEqual(received[49].vectorRemovedIds, ['v0']);
  assert.deepEqual(received[49].vectorAdded, [strokes[1]]);
});

test('isolated server layer service and snapshot disk reload preserve hidden and nested cels', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wo07-db-'));
  const original = { DATA_DIR: process.env.DATA_DIR, DATABASE_PATH: process.env.DATABASE_PATH };
  process.env.DATA_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'test.db');
  let sqlite;
  t.after(() => {
    sqlite?.close();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const database = await import('../../server/src/db/index.ts');
  sqlite = database.sqlite;
  database.initDatabase();
  const api = await import('../../server/src/services/layer.service.ts');
  const { createCanvas } = await import('../../server/src/services/canvas.service.ts');
  const { saveSnapshot, getLatestSnapshot } = await import('../../server/src/services/snapshot.service.ts');
  const user = 'cel-test';
  api.ensureUserExists(user);
  const canvas = await createCanvas(user, { title: 'test', width: 128, height: 128 });
  const create = (name, layerType, parentId, meta) => api.createLayer(canvas.id, user, { name, layerType, parentId, meta });
  const folder = create('track', 'group', null, { animation: { fps: 12 } });
  const a = create('a', 'raster', folder.id, { cel: { hold: 3 } });
  const group = create('nested', 'group', folder.id, { cel: { hold: 2 } });
  const vector = create('vector', 'vector', group.id, null);
  const repeat = create('repeat', 'group', folder.id, { cel: { ref: a.id, hold: 3 } });
  api.updateLayer(a.id, { isVisible: false, meta: { cel: { hold: 4, unassigned: true } } });
  const all = api.getLayersByCanvasId(canvas.id);
  const find = id => all.find(l => l.id === id)!;
  assert.equal(find(folder.id).meta?.animation?.fps, 12);
  assert.deepEqual(find(a.id).meta?.cel, { hold: 4, unassigned: true });
  assert.equal(find(a.id).isVisible, false);
  assert.equal(find(vector.id).parentId, group.id);
  assert.equal(find(repeat.id).meta?.cel?.ref, a.id);
  const pixel = { col: 0, row: 0, width: 1, height: 1, compression: 'raw', data: new Uint8Array([10, 20, 30, 255]) };
  const layers = [{ layerId: a.id, tiles: [pixel] }, { layerId: vector.id, tiles: [], vectorStrokes: [{ id: 'v1', layerId: vector.id }] }];
  saveSnapshot(canvas.id, 7, { layers });
  const chunk = getLatestSnapshot(canvas.id)!.bundle;
  assert.deepEqual(Array.from(chunk.layers[0].tiles[0].data), [10, 20, 30, 255]);
  assert.equal(chunk.layers[1].vectorStrokes?.[0].id, 'v1');
});
