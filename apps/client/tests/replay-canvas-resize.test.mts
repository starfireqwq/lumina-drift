import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compressTileBuffer, decompressTileBuffer, getTileBounds } from '@atelier/shared';
import { mergeHistoryOps, scaledTileRect, scaleHistoryOps, type LuminaHistoryOp } from '../src/engine/luminaHistory';
import { replayPlaces, replayResizeOf, settleReplayWithSnapshot } from '../src/engine/replayResize';
import { computeSeekReplayPlan, reconcileTimeLapseOpsWithSnapshot } from '../src/engine/timeLapseHelpers';
import { OfflineSessionStore } from '../src/services/offlineStore';

type Picture = { w: number; h: number; px: Uint8Array };
const blank = (w: number, h: number): Picture => ({ w, h, px: new Uint8Array(w * h) });

/** Draws dots on a picture and returns the op a stroke through them leaves: every touched tile, whole */
function stroke(pic: Picture, dots: Array<[number, number]>, value: number) {
  const keys = new Set<string>();
  for (const [x, y] of dots) {
    for (let j = y; j < y + 6; j++) for (let i = x; i < x + 6; i++) {
      if (i >= pic.w || j >= pic.h) continue;
      pic.px[j * pic.w + i] = value;
      keys.add(`${i >> 8}_${j >> 8}`);
    }
  }
  return [...keys].map((key) => {
    const [col, row] = key.split('_').map(Number);
    const b = getTileBounds(col, row, 256, pic.w, pic.h);
    const raw = new Uint8Array(b.width * b.height * 4);
    for (let j = 0; j < b.height; j++) for (let i = 0; i < b.width; i++) raw.fill(pic.px[(b.y + j) * pic.w + b.x + i], (j * b.width + i) * 4, (j * b.width + i) * 4 + 4);
    const packed = compressTileBuffer(raw, 'lz4');
    return { col, row, width: b.width, height: b.height, compression: packed.compression, data: packed.data, byteLength: packed.data.byteLength };
  });
}
const resized = (pic: Picture, w: number, h: number, dx: number, dy: number): Picture => {
  const out = blank(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = x - dx, sy = y - dy;
    if (sx >= 0 && sy >= 0 && sx < pic.w && sy < pic.h) out.px[y * w + x] = pic.px[sy * pic.w + sx];
  }
  return out;
};
/** What the replay shows after `ops`, drawn the way the seek plan orders the tiles */
function replayed(ops: any[], w: number, h: number): Picture {
  const out = blank(w, h);
  const places = replayPlaces(ops, w, h);
  const placed = ops.map((op, i) => (places[i].epoch ? { ...op, place: places[i] } : op));
  for (const { tile, place } of computeSeekReplayPlan(placed, placed.length).latestTiles as any[]) {
    const rect = scaledTileRect(tile.col, tile.row, place?.width ?? w, place?.height ?? h, 1);
    const raw = decompressTileBuffer(tile.data, 'lz4', tile.width * tile.height * 4);
    for (let j = 0; j < rect.h; j++) for (let i = 0; i < rect.w; i++) {
      const x = rect.x + i + (place?.dx ?? 0), y = rect.y + j + (place?.dy ?? 0);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      out.px[y * w + x] = raw[(Math.floor((j * tile.height) / rect.h) * tile.width + Math.floor((i * tile.width) / rect.w)) * 4];
    }
  }
  return out;
}
const wrong = (a: Picture, b: Picture) => a.px.reduce((n, v, i) => n + (v !== b.px[i] ? 1 : 0), 0);

// No IndexedDB here: the store keeps everything in memory
(OfflineSessionStore as any).persistRecordNow = async () => {};

async function drawing() {
  const { canvas } = await OfflineSessionStore.createCanvas({ title: 'crop', width: 900, height: 700 } as any);
  const layer = (await OfflineSessionStore.listLayers(canvas.id)).find((l) => l.layerType === 'raster') ?? (await OfflineSessionStore.createLayer(canvas.id, { name: 'a', layerType: 'raster' } as any));
  let pic = blank(900, 700);
  const draw = (dots: Array<[number, number]>, v: number) => OfflineSessionStore.commitLocalOp(canvas.id, layer.id, 'STROKE', { tiles: stroke(pic, dots, v) });
  return {
    id: canvas.id, layerId: layer.id, draw, picture: () => pic,
    async resize(w: number, h: number, dx: number, dy: number) {
      await OfflineSessionStore.resizeCanvas(canvas.id, w, h, dx, dy);
      pic = resized(pic, w, h, dx, dy);
    },
    ops: async () => (await OfflineSessionStore.getTimeLapseOps(canvas.id)).ops as any[],
    snapshot: async () => (await OfflineSessionStore.getSnapshot(canvas.id)).bundle,
  };
}
const BEFORE: Array<[number, number]> = [[20, 20], [200, 150], [300, 260], [500, 400], [700, 600], [850, 300]];

test('the replay of a canvas cropped partway through ends on the picture', async () => {
  const d = await drawing();
  d.draw(BEFORE, 200);
  await d.resize(610, 433, -77, -101);
  d.draw([[30, 30], [400, 300]], 90);
  const ops = await d.ops();
  assert.equal(wrong(replayed(ops, 610, 433), d.picture()), 0);
  // Before the crop, the first stroke already stands where it ends up
  assert.equal(wrong(replayed(ops.filter((_, i) => i === 0 || replayResizeOf(ops[i])), 610, 433), resized(d.picture(), 610, 433, 0, 0)) > 0, true);
  const first = replayPlaces(ops, 610, 433)[0];
  assert.deepEqual(first, { dx: -77, dy: -101, width: 900, height: 700, epoch: 1 });
  // The guess for unrecorded size changes keeps its hands off
  const kept = reconcileTimeLapseOpsWithSnapshot(ops, await d.snapshot(), ops);
  assert.equal(wrong(replayed(kept, 610, 433), d.picture()), 0);
  assert.equal(settleReplayWithSnapshot(kept, (await d.snapshot()).layers, new Set([d.layerId]), 610, 433), kept, 'nothing left to correct');
});

test('grown, cropped again and undone: every size change is followed', async () => {
  const d = await drawing();
  d.draw(BEFORE, 200);
  await d.resize(1100, 900, 133, 90);
  d.draw([[5, 5], [1000, 800]], 120);
  await d.resize(500, 400, -260, -130);
  d.draw([[100, 350]], 60);
  await d.resize(1100, 900, 260, 130);
  d.draw([[600, 600]], 30);
  assert.equal(wrong(replayed(await d.ops(), 1100, 900), d.picture()), 0);
  // Cropped down to nothing: the layer empties too
  await d.resize(90, 90, 0, 0);
  await d.resize(1100, 900, 0, 0);
  assert.equal(wrong(replayed(await d.ops(), 1100, 900), d.picture()), 0);
});

test('a project file that merges or shrinks the history keeps old and new positions apart', async () => {
  const d = await drawing();
  d.draw(BEFORE, 200);
  d.draw([[640, 40]], 180);
  await d.resize(610, 433, -77, -101);
  d.draw([[30, 30]], 90);
  d.draw([[400, 300]], 80);
  const ops = (await d.ops()) as LuminaHistoryOp[];
  const merged = mergeHistoryOps(ops, 8);
  assert.equal(merged.length, 3, 'before, the crop, after');
  assert.equal(wrong(replayed(merged, 610, 433), d.picture()), 0);
  const small = await scaleHistoryOps(ops, 0.5, 610, 433);
  const old = small[0].payload.tiles.find((t: any) => t.col === 2 && t.row === 2);
  assert.equal(old.width, 128, 'an old tile is shrunk at the size it was cut for');
});

test('a history without the crop in it (made by an older version) still ends on the picture', async () => {
  const d = await drawing();
  d.draw(BEFORE, 200);
  await d.resize(610, 433, -77, -101);
  d.draw([[30, 30]], 90);
  const old = (await d.ops()).filter((op) => !replayResizeOf(op));
  assert.ok(wrong(replayed(old, 610, 433), d.picture()) > 0, 'broken as in the report');
  const snap = await d.snapshot();
  const settled = settleReplayWithSnapshot(reconcileTimeLapseOpsWithSnapshot(old, snap, old), snap.layers, new Set([d.layerId]), 610, 433);
  assert.equal(wrong(replayed(settled, 610, 433), d.picture()), 0);
});

test('a history that lost its oldest strokes starts from what they left', async () => {
  const d = await drawing();
  d.draw([[20, 20]], 200);
  d.draw([[600, 600]], 90);
  const kept = (await d.ops()).slice(1);
  const settled = settleReplayWithSnapshot(kept, (await d.snapshot()).layers, new Set([d.layerId]), 900, 700);
  assert.equal(settled.length, 2);
  assert.equal(settled[1], kept[0], 'the missing part comes first');
  assert.equal(wrong(replayed(settled, 900, 700), d.picture()), 0);
});
