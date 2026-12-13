import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import {
  decodeLuminaHistory,
  encodeLuminaHistory,
  fitHistoryToLimit,
  historyTileBytes,
  LUMINA_HISTORY_INDEX,
  mergeHistoryOps,
  type LuminaHistoryOp,
} from '../src/engine/luminaHistory';
import { compressTileBuffer, decompressTileBuffer } from '@atelier/shared';
import { historyScaleFor, scaledTileRect, scaleHistoryTile } from '../src/engine/luminaHistory';
import { remapHistoryOps } from '../src/engine/LuminaProjectEngine';
import { OfflineSessionStore } from '../src/services/offlineStore';

const tile = (col: number, row: number, fill: number, size = 100) => ({
  col, row, width: 256, height: 256, compression: 'lz4', data: new Uint8Array(size).fill(fill),
});
const op = (seq: number, layerId: string, tiles: ReturnType<typeof tile>[]): LuminaHistoryOp => ({
  seq, layerId, opType: 'STROKE', createdAt: seq * 1000, payload: { tiles, color: '#123456', size: 8 },
});

test('replay history survives a trip through the .lumina archive', async () => {
  const ops = [
    op(1, 'a', [tile(0, 0, 1)]),
    op(2, 'b', [tile(1, 0, 2), tile(1, 1, 3, 40)]),
    { seq: 3, layerId: 'v', opType: 'STROKE', createdAt: 3000, payload: { vectorAdded: [{ id: 's1' }] } },
  ];
  const encoded = encodeLuminaHistory(ops)!;
  assert.equal(encoded.thinned, false);
  assert.equal(encoded.tileBytes, 240);
  const zip = new JSZip();
  for (const e of encoded.entries) zip.file(e.name, e.data, { compression: e.compression });
  const back = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }));
  const decoded = await decodeLuminaHistory(
    async () => (await back.file(LUMINA_HISTORY_INDEX)?.async('string')) ?? null,
    async (name) => (await back.file(name)?.async('uint8array')) ?? null,
  );
  assert.equal(decoded?.length, 3);
  assert.deepEqual([...decoded![1].payload.tiles[1].data], [...new Uint8Array(40).fill(3)]);
  assert.equal(decoded![1].payload.color, '#123456');
  assert.deepEqual(decoded![2].payload.vectorAdded, [{ id: 's1' }]);
});

test('merging keeps each tile at its last state, so a coarser replay still ends on the same picture', () => {
  const ops = [op(1, 'a', [tile(0, 0, 1)]), op(2, 'a', [tile(0, 0, 2), tile(1, 0, 3)]), op(3, 'a', [tile(1, 0, 4)])];
  const merged = mergeHistoryOps(ops, 4);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].seq, 3);
  const byKey = new Map(merged[0].payload.tiles.map((t: any) => [`${t.col}_${t.row}`, t.data[0]]));
  assert.deepEqual(Object.fromEntries(byKey), { '0_0': 2, '1_0': 4 });
});

test('over the limit, the oldest part is merged and the newest quarter stays stroke by stroke', () => {
  const ops = Array.from({ length: 40 }, (_, i) => op(i + 1, 'a', [tile(i % 2, 0, i)]));
  assert.equal(historyTileBytes(ops), 4000);
  const fitted = fitHistoryToLimit(ops, 2000)!;
  assert.equal(fitted.thinned, true);
  assert.ok(historyTileBytes(fitted.ops) <= 2000);
  assert.deepEqual(fitted.ops.slice(-10).map((o) => o.seq), ops.slice(-10).map((o) => o.seq));
  assert.equal(fitHistoryToLimit(ops, 50), null);
});

test('history follows the restored layer ids and continues after the canvas own seqs', async (t) => {
  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const { canvas, layers } = await OfflineSessionStore.createCanvas({ title: 'History', width: 512, height: 512 } as any);
  t.after(() => OfflineSessionStore.deleteCanvas(canvas.id));
  const target = layers[0].id;
  const mapped = remapHistoryOps([op(7, 'old', [tile(0, 0, 9)]), op(8, 'gone', [tile(0, 0, 1)])], new Map([['old', target]]));
  assert.deepEqual(mapped.map((o) => o.layerId), [target]);
  assert.equal(await OfflineSessionStore.importHistoryOps(canvas.id, mapped), 1);
  const exported = await OfflineSessionStore.getHistoryOpsForExport(canvas.id);
  assert.equal(exported.length, 1);
  assert.equal(exported[0].layerId, target);
  assert.equal(exported[0].payload.tiles[0].data[0], 9);
  const timelapse = await OfflineSessionStore.getTimeLapseOps(canvas.id);
  assert.equal(timelapse.ops.length, 1);
});

test('saving with history writes it into the file, and opening the file hands it back', async (t) => {
  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const { canvas, layers } = await OfflineSessionStore.createCanvas({ title: 'Packed', width: 256, height: 256 } as any);
  t.after(() => OfflineSessionStore.deleteCanvas(canvas.id));
  const layerId = layers[0].id;
  await OfflineSessionStore.importHistoryOps(canvas.id, [op(1, layerId, [tile(0, 0, 5)]), op(2, layerId, [tile(0, 0, 6)])]);
  const { LuminaProjectEngine } = await import('../src/engine/LuminaProjectEngine');
  const fastAccess = { readLayerTiles: async () => [] } as any;
  const withHistory = await LuminaProjectEngine.packProject(canvas, layers, async () => [], undefined, fastAccess, undefined, null, { includeHistory: true });
  assert.deepEqual(withHistory.history, { written: true, thinned: false, opCount: 2, tileBytes: 200, resolution: '1080p' });
  const unpacked = await LuminaProjectEngine.unpackProject(withHistory.uint8);
  const ops = await unpacked.historyProvider?.();
  assert.deepEqual(ops?.map((o) => [o.layerId, o.payload.tiles[0].data[0]]), [[layerId, 5], [layerId, 6]]);

  const without = await LuminaProjectEngine.packProject(canvas, layers, async () => [], undefined, fastAccess, undefined, null);
  assert.equal(without.history, undefined);
  assert.equal((await LuminaProjectEngine.unpackProject(without.uint8)).historyProvider, undefined);
});

test('the replay resolution fits the canvas and never enlarges it', () => {
  assert.equal(historyScaleFor(1920, 1080, '1080p'), 1);
  assert.equal(historyScaleFor(1000, 800, '4k'), 1);
  assert.equal(historyScaleFor(3840, 2160, '1080p'), 0.5);
  assert.equal(historyScaleFor(3840, 2160, '4k'), 1);
});

test('scaled tiles meet edge to edge and keep their colour', () => {
  for (let col = 0; col < 6; col++) {
    const a = scaledTileRect(col, 0, 1500, 300, 0.37);
    const b = scaledTileRect(col + 1, 0, 1500, 300, 0.37);
    if (b.w > 0) assert.equal(Math.round(a.x * 0.37) + a.sw, Math.round(b.x * 0.37));
  }
  const raw = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < raw.length; i += 4) raw.set([100, 50, 25, 200], i);
  const packed = compressTileBuffer(raw, 'lz4');
  const small = scaleHistoryTile({ col: 1, row: 1, width: 256, height: 256, ...packed }, 0.5, 4096, 4096);
  assert.equal(small.scale, 0.5);
  assert.equal(small.width, 128);
  assert.equal(small.height, 128);
  const back = decompressTileBuffer(small.data, 'lz4', 128 * 128 * 4);
  assert.deepEqual([...back.subarray(0, 4)], [100, 50, 25, 200]);
  assert.equal(scaleHistoryTile(small, 0.5, 4096, 4096), small);
});

test('deferBaseSnapshotOps avoids eager op duplication on open and flushes pre-edit base on first mutation', async (t) => {
  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const { canvas, layers } = await OfflineSessionStore.createCanvas({ title: 'DeferredBase', width: 256, height: 256 } as any);
  t.after(() => OfflineSessionStore.deleteCanvas(canvas.id));
  const layerId = layers[0].id;
  const initialTile = tile(0, 0, 11);
  await OfflineSessionStore.writeLayerTiles(canvas.id, layerId, [initialTile]);
  OfflineSessionStore.deferBaseSnapshotOps(canvas.id);

  // Before any edit, export and timelapse still synthesize the opened pixels on demand
  const exportedBefore = await OfflineSessionStore.getHistoryOpsForExport(canvas.id);
  assert.equal(exportedBefore.length, 1);
  assert.equal(exportedBefore[0].payload.tiles[0].data[0], 11);

  // First actual edit captures the pre-edit base snapshot BEFORE the edit tile
  OfflineSessionStore.commitLocalTilePatch(canvas.id, layerId, [tile(0, 0, 22)], '筆刷');
  const timelapse = await OfflineSessionStore.getTimeLapseOps(canvas.id);
  assert.equal(timelapse.ops.length, 2);
  assert.equal(timelapse.ops[0].payload.tiles[0].data[0], 11);
  assert.equal(timelapse.ops[1].payload.tiles[0].data[0], 22);
});

test('scaleHistoryTile keeps WebP history tiles intact without attempting LZ4 decompression', () => {
  const webpTile = { col: 0, row: 0, width: 64, height: 64, compression: 'webp', data: new Uint8Array([82, 73, 70, 70]), scale: 0.5 };
  assert.equal(scaleHistoryTile(webpTile, 0.25, 4096, 4096), webpTile);
});
