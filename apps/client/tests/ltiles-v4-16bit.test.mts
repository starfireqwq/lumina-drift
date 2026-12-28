import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytesLEToRgba16, decodeLTile16Async, decodeLTile16Sync, decodeLTileAsync, decodeLTileSync,
  decompressTileBuffer, ensureNetworkTile, fillSolidRgba16, filterRgba16SplitSub,
  readSolidLTile16Color, rgba16ToBytesLE, rgba16ToRgba8, rgba8ToRgba16, unfilterRgba16SplitSub,
} from '@atelier/shared';
import {
  decodeLayerTilesBinary, encodeLayerTilesBinary, encodeLayerTilesBinaryV2Async,
  encodeLayerTilesBinaryV2Sync, UnsupportedLuminaTileVersionError,
} from '../src/engine/luminaTilePack';
import {
  encodeLayerTilesV2Native, readLuminaNative, writeLuminaZipNative, type NativeTileInput,
} from '../electron/luminaZipNative';
import { LUMINA_MIMETYPE, migrateLuminaProject } from '../src/engine/LuminaProjectEngine';

const sync = (tiles: NativeTileInput[]) => encodeLayerTilesBinaryV2Sync(tiles, b => deflateRawSync(b, { level: 1 }));
const encoders = [encodeLayerTilesBinary, sync, encodeLayerTilesBinaryV2Async, encodeLayerTilesV2Native];
const old: NativeTileInput = { col: 2, row: 3, width: 1, height: 1, compression: 'raw', data: Uint8Array.of(1, 2, 3, 255) };
const ramp = Uint16Array.from({ length: 4096 * 4 }, (_, i) => i % 4 === 3 ? 65535 : i >>> 2);
const solid = fillSolidRgba16(new Uint16Array(ramp.length), 1, 256, 0x1234, 65535);
const empty = new Uint16Array(ramp.length);
let seed = 123456;
const noise = Uint16Array.from(ramp, () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed & 65535;
});
function tile(pixels: Uint16Array, col = 2, row = 3): NativeTileInput {
  return { col, row, width: 64, height: 64, bitDepth: 16, compression: 'raw', data: rgba16ToBytesLE(pixels) };
}

test('all byte values expand exactly and unaligned LE buffers preserve every channel', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const expanded = rgba8ToRgba16(bytes);
  assert.deepEqual(expanded, Uint16Array.from(bytes, v => v * 257));
  assert.deepEqual(rgba16ToRgba8(expanded), bytes);
  const dst = new Uint8Array(noise.byteLength + 1).subarray(1);
  assert.equal(rgba16ToBytesLE(noise, dst), dst);
  assert.deepEqual(bytesLEToRgba16(dst), noise);
  assert.deepEqual([...rgba16ToBytesLE(solid.subarray(0, 4))], [1, 0, 0, 1, 52, 18, 255, 255]);
  assert.throws(() => bytesLEToRgba16(new Uint8Array(3)));
});

test('independent high and low predictors wrap without borrowing across planes', () => {
  const values = Uint16Array.of(255, 256, 65535, 1, 256, 255, 0, 65535);
  assert.deepEqual([...filterRgba16SplitSub(values)], [0, 1, 255, 0, 1, 255, 1, 255, 255, 0, 255, 1, 1, 255, 1, 254]);
  for (const pixels of [values, noise, ramp]) assert.deepEqual(unfilterRgba16SplitSub(filterRgba16SplitSub(pixels)), pixels);
  assert.throws(() => unfilterRgba16SplitSub(new Uint8Array(12)));
});

for (const encode of encoders) {
  const fast = encode === encodeLayerTilesBinary;
  test(encode.name + ' preserves legacy bytes and rejects unsupported kinds and versions', async () => {
    for (const signed of [false, true]) {
      const packed = await encode([{ ...old, col: signed ? -12 : 2 }]);
      assert.deepEqual([...packed], [
        76, 84, 73, 76, signed ? 3 : fast ? 1 : 2, 0, 1, 0, 0, 0,
        ...(signed ? [244, 255, 255, 255, 3, 0, 0, 0] : [2, 0, 3, 0]),
        1, 0, 1, 0, fast ? 0 : 2, 4, 0, 0, 0, 1, 2, 3, 255,
      ]);
      assert.equal(decodeLayerTilesBinary(packed)[0].bitDepth, undefined);
      for (const kind of [16, 17, 18]) {
        packed[signed ? 22 : 18] = kind;
        assert.throws(() => decodeLayerTilesBinary(packed), /Invalid Lumina layer tile payload/);
      }
      for (const version of [5, 99]) {
        packed[4] = version;
        assert.throws(() => decodeLayerTilesBinary(packed), e =>
          e instanceof UnsupportedLuminaTileVersionError && e.version === version);
      }
    }
  });

  test(encode.name + ' preserves raw16, fine shadow steps, solids, noise and signed coordinates', async () => {
    const cases = [
      [solid, 17, 2, 3], [ramp, 18, -12, -34], [noise, 16, 2147483647, -2147483648],
    ] as const;
    for (const [pixels, kind, col, row] of cases) {
      const input = tile(pixels, col, row);
      const packed = await encode([input]);
      assert.equal(packed[4], 4);
      assert.equal(packed[22], fast ? 16 : kind);
      if (!fast && kind === 18) assert.ok(packed.length < pixels.byteLength / 10);
      const [decoded] = decodeLayerTilesBinary(packed);
      assert.deepEqual([decoded.bitDepth, decoded.col, decoded.row, decoded.width, decoded.height], [16, col, row, 64, 64]);
      assert.equal(decoded.byteLength, decoded.data.length);
      assert.deepEqual(decompressTileBuffer(decoded.data as Uint8Array, decoded.compression, pixels.byteLength), input.data);
    }
    const mixed = decodeLayerTilesBinary(await encode([old, tile(empty), tile(ramp, -12, -34)]));
    assert.deepEqual(mixed.map(t => t.bitDepth), fast ? [undefined, 16, 16] : [undefined, 16]);
    await assert.rejects(async () => encode([{ ...tile(ramp), data: new Uint8Array(8) }]));
  });

  test(encode.name + ' passes through tagged tiles and accepts network LZ4', async () => {
    for (const pixels of [solid, ramp]) {
      const original = encodeLayerTilesBinaryV2Sync([tile(pixels)], b => deflateRawSync(b, { level: 9 }));
      const [decoded] = decodeLayerTilesBinary(original);
      const data = decoded.data as Uint8Array;
      assert.deepEqual(await encode([{ ...tile(pixels), bitDepth: undefined, compression: 'ltile', data }]), original);
      const network = ensureNetworkTile(decoded);
      assert.equal(network.bitDepth, 16);
      assert.equal(network.compression, 'lz4');
      const [roundTrip] = decodeLayerTilesBinary(await encode([{ ...tile(pixels), compression: 'lz4', data: network.data as Uint8Array }]));
      assert.deepEqual(decompressTileBuffer(roundTrip.data as Uint8Array, roundTrip.compression, pixels.byteLength), tile(pixels).data);
    }
    const zero = { ...tile(empty), compression: 'ltile' as const, data: Uint8Array.of(17, 0, 0, 0, 0, 0, 0, 0, 0) };
    assert.deepEqual(decodeLayerTilesBinary(await encode([zero])), []);
  });
}

test('tagged raw, solid and split data decode to words and little-endian bytes', async () => {
  for (const pixels of [solid, ramp, noise]) {
    const packed = sync([tile(pixels)]);
    assert.deepEqual(encodeLayerTilesV2Native([tile(pixels)]), packed);
    const data = Uint8Array.of(packed[22], ...packed.subarray(27));
    if (pixels === solid) assert.deepEqual(readSolidLTile16Color(data), [1, 256, 0x1234, 65535]);
    assert.deepEqual(decodeLTile16Sync(data, pixels.length), pixels);
    assert.deepEqual(await decodeLTile16Async(data, pixels.length), pixels);
    const dst = new Uint8Array(pixels.byteLength);
    assert.equal(decodeLTileSync(data, pixels.byteLength, dst), dst);
    assert.deepEqual(dst, tile(pixels).data);
    assert.deepEqual(await decodeLTileAsync(data, pixels.byteLength), dst);
    assert.throws(() => decodeLTile16Sync(data, pixels.length - 1));
    packed[22] = pixels === solid ? 16 : 17;
    assert.throws(() => decodeLayerTilesBinary(packed), /Invalid Lumina layer tile payload/);
  }
});

test('async encoder falls back to raw16 without CompressionStream', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
  try {
    Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, value: undefined });
    const packed = await encodeLayerTilesBinaryV2Async([tile(ramp)]);
    assert.equal(packed[22], 16);
    assert.deepEqual(decodeLayerTilesBinary(packed)[0].data, tile(ramp).data);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'CompressionStream', descriptor);
    else Reflect.deleteProperty(globalThis, 'CompressionStream');
  }
});

test('migration omits defaults and preserves wide gamut independently of depth', () => {
  for (const canvas of [{}, { colorDepth: 8, colorSpace: 'srgb' }]) {
    const meta = migrateLuminaProject({ canvas, pixelEncoding: 'ltiles-v2' });
    assert.equal('colorDepth' in meta.canvas, false);
    assert.equal('colorSpace' in meta.canvas, false);
    assert.equal(meta.pixelEncoding, 'ltiles-v2');
  }
  for (const depth of [8, 16]) {
    const pixelEncoding = depth === 16 ? 'ltiles-v4' : 'ltiles-v3';
    const meta = migrateLuminaProject({ canvas: { colorDepth: depth, colorSpace: 'display-p3', canvasMode: 'infinite' }, pixelEncoding });
    assert.equal(meta.canvas.colorDepth ?? 8, depth);
    assert.equal(meta.canvas.colorSpace, 'display-p3');
    assert.equal(meta.canvas.canvasMode, 'infinite');
    assert.equal(meta.pixelEncoding, pixelEncoding);
  }
});

test('native incremental saves reuse v4 bytes only at matching depth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lumina-v4-'));
  try {
    const legacy = JSON.stringify({ canvas: {}, pixelEncoding: 'ltiles-v2' });
    const wide = JSON.stringify({ canvas: { colorDepth: 16, colorSpace: 'display-p3' }, pixelEncoding: 'ltiles-v4' });
    for (const projectJson of [wide, legacy]) {
      const input = projectJson === wide ? tile(ramp, -12, -34) : old;
      const targetPath = join(dir, projectJson === wide ? 'wide.lumina' : 'legacy.lumina');
      const request = {
        targetPath, mimetype: LUMINA_MIMETYPE, projectJson,
        hierarchyJson: '[]', vectorsJson: '{}', animationJson: '{}',
        changedLayers: [{ layerId: 'base', tiles: [input] }],
      };
      assert.equal((await writeLuminaZipNative(request)).saved, true);
      const reuse = {
        ...request, existingSourcePath: targetPath, targetPath: targetPath + '.copy',
        changedLayers: [], reuseLayerIds: ['base'],
      };
      assert.deepEqual(await writeLuminaZipNative({ ...reuse, projectJson: projectJson === wide ? legacy : wide }),
        { saved: false, needsFullSave: true });
      assert.equal((await writeLuminaZipNative(reuse)).reusedLayerCount, 1);
      const opened = await readLuminaNative(reuse.targetPath);
      assert.equal(opened?.projectJson, projectJson);
      assert.deepEqual(opened?.layerTileBlobs.base, sync([input]));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
