import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compressTileBuffer, decompressTileBuffer, getTileBounds, type TileData } from '@atelier/shared';
import { resizeLayer } from '../src/engine/resizeTiles';
import { OfflineSessionStore } from '../src/services/offlineStore';

// No IndexedDB here: the store keeps everything in memory
(OfflineSessionStore as any).persistRecordNow = async () => {};

const W = 2560, H = 2048;
/** A tile of one colour with a corner of another, so that a wrong move shows */
function tileOf(col: number, row: number, value: number, w = W, h = H): TileData {
  const b = getTileBounds(col, row, 256, w, h);
  const raw = new Uint8Array(b.width * b.height * 4).fill(value);
  raw.fill(255, 0, 40);
  const { compression, data } = compressTileBuffer(raw, 'lz4');
  return { col, row, width: b.width, height: b.height, compression, data, byteLength: data.byteLength };
}
const pixels = async (id: string) => {
  const { bundle } = await OfflineSessionStore.getSnapshot(id);
  return bundle.layers.map((l) => [l.layerId, (l.tiles ?? []).map((t) => [t.col, t.row, t.width, t.height, Buffer.from(decompressTileBuffer(t.data as Uint8Array, t.compression as 'lz4', t.width * t.height * 4)).toString('base64')] as const)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])]);
};
async function picture() {
  const { canvas } = await OfflineSessionStore.createCanvas({ title: 'big', width: W, height: H } as any);
  const layer = (await OfflineSessionStore.listLayers(canvas.id)).find((l) => l.layerType === 'raster')!;
  const tiles = Array.from({ length: 70 }, (_, i) => tileOf(i % 10, Math.floor(i / 10), 20 + i));
  await OfflineSessionStore.commitLocalOp(canvas.id, layer.id, 'STROKE', { tiles });
  return { id: canvas.id, layerId: layer.id };
}

/** Stands in for the browser's worker: the job is copied, takes a moment, and may fail */
let started = 0, fails = false, meanwhile: (() => void) | null = null;
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private stopped = false;
  constructor() { started += 1; }
  postMessage(job: any) {
    const own = structuredClone(job);
    setTimeout(() => {
      if (this.stopped) return;
      meanwhile?.();
      meanwhile = null;
      if (fails) this.onerror?.({ message: 'no worker' });
      else this.onmessage?.({ data: structuredClone({ layer: resizeLayer(own) }) });
    }, 5);
  }
  terminate() { this.stopped = true; }
}
const inWorkers = async <T,>(run: () => Promise<T>) => {
  started = 0;
  (globalThis as any).Worker = FakeWorker;
  try { return await run(); } finally { delete (globalThis as any).Worker; }
};
const plain = (made: Awaited<ReturnType<typeof pixels>>) => made.map(([, tiles]) => tiles);

test('a resize done by workers gives the same picture as one done here, and undoes the same', async () => {
  const here = await picture(), there = await picture();
  const original = plain(await pixels(here.id));
  const a = await OfflineSessionStore.resizeCanvas(here.id, 1500, 1300, -300, -200);
  const b = await inWorkers(() => OfflineSessionStore.resizeCanvas(there.id, 1500, 1300, -300, -200));
  assert.ok(started > 0, 'workers were used');
  assert.deepEqual(plain(await pixels(there.id)), plain(await pixels(here.id)));
  await OfflineSessionStore.resizeCanvas(here.id, W, H, 300, 200, undefined, undefined, a.cut);
  await inWorkers(() => OfflineSessionStore.resizeCanvas(there.id, W, H, 300, 200, undefined, undefined, b.cut));
  assert.deepEqual(plain(await pixels(here.id)), original);
  assert.deepEqual(plain(await pixels(there.id)), original);
});

test('a stroke that lands while the workers are busy is kept', async () => {
  const { id, layerId } = await picture(), late = await picture();
  const tile = tileOf(3, 3, 200);
  await OfflineSessionStore.commitLocalOp(late.id, late.layerId, 'STROKE', { tiles: [tile] });
  await OfflineSessionStore.resizeCanvas(late.id, 3000, 2300, 100, 60);
  meanwhile = () => { void OfflineSessionStore.commitLocalOp(id, layerId, 'STROKE', { tiles: [tile] }); };
  await inWorkers(() => OfflineSessionStore.resizeCanvas(id, 3000, 2300, 100, 60));
  assert.deepEqual(plain(await pixels(id)), plain(await pixels(late.id)));
});

test('without a working worker the resize still happens', async () => {
  const a = await picture(), b = await picture();
  fails = true;
  await inWorkers(() => OfflineSessionStore.resizeCanvas(a.id, 3000, 2300, 100, 60)).finally(() => { fails = false; });
  await OfflineSessionStore.resizeCanvas(b.id, 3000, 2300, 100, 60);
  assert.deepEqual(plain(await pixels(a.id)), plain(await pixels(b.id)));
});
