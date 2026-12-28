import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  CANVAS_MAX_DIMENSION, INFINITE_WORLD_COORD_LIMIT, compressTileBuffer, decompressTileBuffer,
  getDirtyTilesForBoundingBox, getDirtyTilesForPoints, getDirtyTilesForRadius,
  getTileBounds, getTileBoundsForMode, isValidTileCoord, tileSocketParser,
} from '@atelier/shared';
import {
  decodeLayerTilesBinary, encodeLayerTilesBinary, encodeLayerTilesBinaryV2Sync,
  encodeLayerTilesBinaryV2Async, UnsupportedLuminaTileVersionError,
} from '../src/engine/luminaTilePack';
import { encodeLayerTilesV2Native, type NativeTileInput } from '../electron/luminaZipNative';

test('32K full repaint and world limits', () => {
  assert.equal(CANVAS_MAX_DIMENSION, 32768);
  assert.equal(INFINITE_WORLD_COORD_LIMIT, 1048576);
  class Decoder {
    constructor(readonly options?: { maxAttachments: number }) {}
  }
  const parser = tileSocketParser({ Decoder });
  assert.equal(new parser.Decoder().options?.maxAttachments, 16384);
});

test('fixed edges, infinite quadrants and coordinate limits', () => {
  assert.ok(isValidTileCoord(1, 1, 2, 2));
  assert.ok(!isValidTileCoord(2, 0, 2, 2));
  assert.ok(!isValidTileCoord(-1, 0, 2, 2));
  assert.ok(isValidTileCoord(-4096, 4095, 1, 1, true));
  for (const n of [-4097, 4096, NaN, 0.5]) {
    assert.ok(!isValidTileCoord(n, 0, 1, 1, true));
    assert.ok(!isValidTileCoord(0, n, 1, 1, true));
    assert.equal(getTileBoundsForMode(n, 0, 256, 300, 300, true).width, 0);
  }
  for (const n of [-1, 0, 1, 2]) {
    assert.deepEqual(getTileBoundsForMode(n, n, 256, 300, 300), getTileBounds(n, n, 256, 300, 300));
  }
  assert.deepEqual(getTileBoundsForMode(-1, 1, 256, 300, 300, true),
    { x: -256, y: 256, width: 256, height: 256 });
  const dirty = [
    (x: number, y: number, inf: boolean) => getDirtyTilesForBoundingBox(x-1, y-1, x+1, y+1, 256, 300, 300, inf),
    (x: number, y: number, inf: boolean) => getDirtyTilesForRadius(x, y, 1, 256, 300, 300, inf),
    (x: number, y: number, inf: boolean) => getDirtyTilesForPoints([{ x, y }], 1, 256, 300, 300, inf),
  ];
  for (const fn of dirty) {
    assert.deepEqual(fn(0, 0, false), [{ col: 0, row: 0 }]);
    assert.deepEqual(fn(0, 0, true), [-1, 0].flatMap(row => [-1, 0].map(col => ({ col, row }))));
    assert.deepEqual(fn(-2e6, 2e6, true), [{ col: -4096, row: 4095 }]);
    assert.deepEqual(fn(2e6, -2e6, true), [{ col: 4095, row: -4096 }]);
  }
  assert.deepEqual(
    getDirtyTilesForPoints([{ x: -400, y: 1 }, { x: 1, y: 1 }], 0, 256, 256, 256, true).sort((a, b) => a.col - b.col),
    [-2, -1, 0].map(col => ({ col, row: 0 })));
});

const sync = (tiles: NativeTileInput[]) => encodeLayerTilesBinaryV2Sync(tiles, buf => deflateRawSync(buf));
const encoders = [encodeLayerTilesBinary, sync, encodeLayerTilesBinaryV2Async, encodeLayerTilesV2Native];
const version = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(4, true);
const solid: NativeTileInput = { col: 65535, row: 0, width: 1, height: 1, compression: 'raw', data: Uint8Array.of(1, 2, 3, 255) };

test('legacy headers stay byte-identical and future versions report their number', async () => {
  for (const encode of encoders) {
    const bytes = await encode([solid]);
    const v1 = encode === encodeLayerTilesBinary;
    assert.deepEqual([...bytes], [76,84,73,76, v1 ? 1 : 2,0, 1,0,0,0, 255,255,0,0, 1,0,1,0, v1 ? 0 : 2, 4,0,0,0, 1,2,3,255]);
    assert.equal(decodeLayerTilesBinary(bytes)[0].col, 65535);
    bytes[4] = 99;
    assert.throws(() => decodeLayerTilesBinary(bytes), (e: unknown) =>
      e instanceof UnsupportedLuminaTileVersionError && e.version === 99 && e.message.includes('99'));
    for (const col of [65536, -2147483648, 2147483647]) {
      const packed = await encode([{ ...solid, col }]);
      assert.equal(version(packed), 3);
      assert.equal(decodeLayerTilesBinary(packed)[0].col, col);
    }
    for (const row of [-2147483649, 2147483648, 1.5]) {
      await assert.rejects(async () => encode([{ ...solid, row }]), /Invalid Lumina/);
    }
  }
});

test('v3 preserves all five payload kinds and signed coordinates across encoders', async () => {
  const gray = Uint8Array.from({ length: 4096 }, (_, i) => i % 4 === 3 ? 255 : (i >> 2) % 32);
  const color = gray.slice();
  for (let i = 0; i < color.length; i += 4) color[i] = 200;
  const compact = decodeLayerTilesBinary(sync([solid,
    { ...solid, width: 32, height: 32, data: gray },
    { ...solid, width: 32, height: 32, data: color },
  ]));
  assert.deepEqual(compact.map(t => t.data[0]), [2, 3, 4]);
  const raw = Uint8Array.of(1, 3, 5, 255, 7, 8, 2, 255);
  const lz4 = compressTileBuffer(color, 'lz4');
  assert.equal(lz4.compression, 'lz4');
  const tiles: NativeTileInput[] = [
    { ...solid, col: -1, row: -1, width: 2, data: raw },
    { ...solid, col: -80, row: 12, width: 32, height: 32, compression: 'lz4', data: lz4.data },
    ...compact.map((t, i) => ({ ...t, col: [0, 10, 4][i], row: [-5, 10, -2][i],
      compression: 'ltile' as const, data: t.data as Uint8Array })),
  ];
  const pixels = [raw, color, solid.data, gray, color];
  for (const encode of encoders) {
    const packed = await encode(tiles);
    assert.equal(version(packed), 3);
    const decoded = decodeLayerTilesBinary(packed);
    if (encode === encodeLayerTilesBinary) assert.deepEqual(decoded.map(t => t.compression), ['raw', 'lz4', 'ltile', 'ltile', 'ltile']);
    assert.equal(decoded.length, tiles.length);
    decoded.forEach(({ col, row, width, height, data, compression }, i) => {
      const src = tiles[i];
      assert.deepEqual([col, row, width, height], [src.col, src.row, src.width, src.height]);
      assert.deepEqual(decompressTileBuffer(data as Uint8Array, compression, width * height * 4), pixels[i]);
    });
  }
});
