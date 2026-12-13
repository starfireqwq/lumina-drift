import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  compressTileBuffer,
  decodeLTileAsync,
  decompressTileBuffer,
  readSolidLTileColor,
  type LayerModel,
  type TileData,
} from '@atelier/shared';
import {
  decodeLayerTilesBinary,
  encodeLayerTilesBinary,
  encodeLayerTilesBinaryV2Async,
  encodeLayerTilesBinaryV2Sync,
} from '../src/engine/luminaTilePack';
import {
  decompressLz4FrameFast,
  encodeLayerTilesV2Native,
  readLuminaNative,
  writeLuminaZipNative,
} from '../electron/luminaZipNative';
import {
  DEFAULT_TIMELAPSE_FINISH,
  TIMELAPSE_END_EFFECTS,
  endHoldMs,
  normalizeTimeLapseFinish,
} from '../src/engine/timeLapseFinish';
import {
  computeSeekReplayPlan,
  filterTimeLapseOps,
  reconcileTimeLapseOpsWithSnapshot,
} from '../src/engine/timeLapseHelpers';

function makeRgbaTile(col: number, row: number, w: number, h: number, fn: (x: number, y: number) => [number, number, number, number]): { raw: Uint8Array; tile: TileData } {
  const raw = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fn(x, y);
      const p = (y * w + x) * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  const { compression, data } = compressTileBuffer(raw, 'lz4');
  return { raw, tile: { col, row, width: w, height: h, compression, data, byteLength: data.byteLength } };
}

test('ltiles v2 drops empty tiles, compacts solid/gray8/rgba tiles, and roundtrips byte-for-byte', async () => {
  const empty = makeRgbaTile(0, 0, 256, 256, () => [0, 0, 0, 0]);
  const solid = makeRgbaTile(1, 0, 256, 256, () => [42, 128, 210, 255]);
  const grayEdge = makeRgbaTile(2, 1, 112, 52, (x, y) => {
    const v = (x * 3 + y * 5) & 255;
    return [v, v, v, 255];
  });
  const colorTile = makeRgbaTile(3, 2, 128, 64, (x, y) => [
    (x * 2) & 255,
    (y * 4) & 255,
    ((x + y) * 3) & 255,
    ((x * 7) & 255),
  ]);

  const inputTiles = [empty.tile, solid.tile, grayEdge.tile, colorTile.tile];
  const packedSync = encodeLayerTilesBinaryV2Sync(inputTiles, (buf) => zlib.deflateRawSync(buf, { level: 1 }));
  const packedAsync = await encodeLayerTilesBinaryV2Async(inputTiles);
  const packedNative = encodeLayerTilesV2Native(inputTiles as any);

  for (const packed of [packedSync, packedAsync, packedNative]) {
    const decoded = decodeLayerTilesBinary(packed);
    // Empty tile omitted!
    assert.equal(decoded.length, 3);

    // Solid tile = 5-byte tagged ltile with instant color read
    assert.equal(decoded[0].compression, 'ltile');
    assert.equal((decoded[0].data as Uint8Array).byteLength, 5);
    assert.equal(readSolidLTileColor(decoded[0].data as Uint8Array), (42 | (128 << 8) | (210 << 16) | (255 << 24)) >>> 0);
    assert.deepEqual(decompressTileBuffer(decoded[0].data as Uint8Array, 'ltile', 256 * 256 * 4), solid.raw);

    // Gray8 edge tile
    const grayBackSync = decompressTileBuffer(decoded[1].data as Uint8Array, decoded[1].compression, 112 * 52 * 4);
    assert.deepEqual(grayBackSync, grayEdge.raw);
    if (decoded[1].compression === 'ltile') {
      const grayBackAsync = await decodeLTileAsync(decoded[1].data as Uint8Array, 112 * 52 * 4);
      assert.deepEqual(grayBackAsync, grayEdge.raw);
    }

    // Color tile
    const colorBackSync = decompressTileBuffer(decoded[2].data as Uint8Array, decoded[2].compression, 128 * 64 * 4);
    assert.deepEqual(colorBackSync, colorTile.raw);
    if (decoded[2].compression === 'ltile') {
      const colorBackAsync = await decodeLTileAsync(decoded[2].data as Uint8Array, 128 * 64 * 4);
      assert.deepEqual(colorBackAsync, colorTile.raw);
    }
  }

  // v1 backward compatibility
  const v1Packed = encodeLayerTilesBinary([solid.tile]);
  const v1Decoded = decodeLayerTilesBinary(v1Packed);
  assert.equal(v1Decoded.length, 1);
  assert.equal(v1Decoded[0].compression, 'lz4');
  assert.deepEqual(decompressLz4FrameFast(v1Decoded[0].data as Uint8Array, 256 * 256 * 4), solid.raw);
});

test('writeLuminaZipNative supports atomic full save, zero-recompress incremental reuse, and v1 upgrade detection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-native-zip-'));
  const filePath = path.join(dir, 'project.lumina');
  try {
    const l1 = makeRgbaTile(0, 0, 64, 64, (x, y) => [x * 4, y * 4, 120, 255]);
    const l2 = makeRgbaTile(1, 0, 64, 64, () => [200, 50, 90, 255]);
    const baseMeta = {
      schemaVersion: 1,
      appVersion: '1.7.1',
      format: 'lumina-drift-project',
      pixelEncoding: 'ltiles-v2',
      canvas: { id: 'local_1', title: 'test', width: 512, height: 512, bgColor: '#FFFFFF', dpi: 300 },
      layerCount: 2,
      checksum: 'abc',
    };

    const save1 = await writeLuminaZipNative({
      targetPath: filePath,
      mimetype: 'application/x-lumina-drift-project',
      hierarchyJson: JSON.stringify([{ id: 'l1' }, { id: 'l2' }]),
      vectorsJson: '{}',
      animationJson: '{"tracks":[]}',
      projectJson: JSON.stringify(baseMeta),
      changedLayers: [
        { layerId: 'l1', tiles: [l1.tile as any] },
        { layerId: 'l2', tiles: [l2.tile as any] },
      ],
    });
    assert.equal(save1.saved, true);
    assert.ok(save1.fingerprint?.startsWith('sha256:'));
    assert.equal(save1.reusedLayerCount, 0);

    // Incremental save: reuse l1 verbatim from disk, update l2
    const l2Updated = makeRgbaTile(1, 0, 64, 64, () => [10, 220, 30, 255]);
    const save2 = await writeLuminaZipNative({
      targetPath: filePath,
      existingSourcePath: filePath,
      expectedSourceFingerprint: save1.fingerprint,
      mimetype: 'application/x-lumina-drift-project',
      hierarchyJson: JSON.stringify([{ id: 'l1' }, { id: 'l2' }]),
      vectorsJson: '{}',
      animationJson: '{"tracks":[]}',
      projectJson: JSON.stringify(baseMeta),
      reuseLayerIds: ['l1'],
      changedLayers: [{ layerId: 'l2', tiles: [l2Updated.tile as any] }],
    });
    assert.equal(save2.saved, true);
    assert.equal(save2.reusedLayerCount, 1);

    const parsed = await readLuminaNative(filePath);
    assert.ok(parsed);
    assert.equal(parsed.fingerprint, save2.fingerprint);
    const l1Decoded = decodeLayerTilesBinary(parsed.layerTileBlobs.l1);
    const l2Decoded = decodeLayerTilesBinary(parsed.layerTileBlobs.l2);
    assert.deepEqual(decompressTileBuffer(l1Decoded[0].data as Uint8Array, l1Decoded[0].compression, 64 * 64 * 4), l1.raw);
    assert.deepEqual(decompressTileBuffer(l2Decoded[0].data as Uint8Array, l2Decoded[0].compression, 64 * 64 * 4), l2Updated.raw);

    // Wrong source fingerprint triggers safe fallback to full save
    const mismatch = await writeLuminaZipNative({
      targetPath: filePath,
      existingSourcePath: filePath,
      expectedSourceFingerprint: 'sha256:0000',
      mimetype: 'application/x-lumina-drift-project',
      hierarchyJson: '[]',
      vectorsJson: '{}',
      animationJson: '{"tracks":[]}',
      projectJson: JSON.stringify(baseMeta),
      reuseLayerIds: ['l1'],
      changedLayers: [],
    });
    assert.equal(mismatch.saved, false);
    assert.equal(mismatch.needsFullSave, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('timeLapseFinish normalizes all 5 end effects and guarantees showcase hold window', () => {
  assert.equal(DEFAULT_TIMELAPSE_FINISH.endEffect, 'none');
  for (const ef of TIMELAPSE_END_EFFECTS) {
    const norm = normalizeTimeLapseFinish({ endEffect: ef, endHoldSec: 0 });
    assert.equal(norm.endEffect, ef);
    if (ef === 'none') assert.equal(endHoldMs(0, ef), 200);
    else assert.equal(endHoldMs(0, ef), 900);
  }
  assert.equal(normalizeTimeLapseFinish({ endEffect: 'invalid' as any }).endEffect, 'none');
});

test('timeLapseHelpers preserves CANVAS_BG and LAYER_META ops through filter, reconcile, and seek plan', () => {
  const layers: Array<Pick<LayerModel, 'id' | 'layerType'>> = [
    { id: 'draft', layerType: 'raster' },
    { id: 'line_group', layerType: 'group' },
  ];
  const ops = [
    { seq: 1, layerId: '__canvas__', opType: 'CANVAS_BG', payload: { prevBgColor: '#FFFFFF', bgColor: '#4D4965' } },
    { seq: 2, layerId: '__canvas__', opType: 'PAPER_TEXTURE', payload: { prevPaper: { enabled: false }, paper: { enabled: true, kind: 'watercolor', scale: 1, strength: 0.4, blendMode: 'multiply' } } },
    { seq: 3, layerId: 'draft', opType: 'STROKE', payload: { tiles: [{ col: 0, row: 0 }] } },
    { seq: 4, layerId: 'line_group', opType: 'LAYER_META', payload: { prevIsVisible: true, isVisible: false } },
  ];
  const filtered = filterTimeLapseOps(ops, layers);
  assert.equal(filtered.ops.length, 4);

  const reconciled = reconcileTimeLapseOpsWithSnapshot(
    filtered.ops,
    { seq: 4, layers: [{ layerId: 'draft', tiles: [{ col: 0, row: 0 }] }] },
    ops,
  );
  assert.equal(reconciled.length, 4);
  assert.equal(reconciled[0].opType, 'CANVAS_BG');
  assert.equal(reconciled[1].opType, 'PAPER_TEXTURE');
  assert.equal(reconciled[3].opType, 'LAYER_META');

  const plan = computeSeekReplayPlan(reconciled, 4);
  assert.deepEqual(plan.sequentialOps.map((o) => o.opType), ['CANVAS_BG', 'PAPER_TEXTURE', 'LAYER_META']);
  assert.equal(plan.latestTiles.length, 1);
});
