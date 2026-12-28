import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { readPsd } from 'ag-psd';
import { bytesLEToRgba16, decompressTileBuffer } from '@atelier/shared';
import { encodeRasterPng, encodeRasterPng16, decodeRasterPng16 } from '../src/engine/rasterPng';
import {
  compositeTiles16ToRgba16, decodePsd16, encodePsd16, extractPsd16LayerTiles,
  premulRgba16ToStraight, straightRgba16ToPremul,
} from '../src/engine/psd16BitCodec';
import { unpackPsdProject } from '../src/engine/ExternalProjectImporter';
import { ExportEngine } from '../src/engine/ExportEngine';

const width = 1024;
function ramp(height = 1) {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % width;
    data.set([x, 1000 + x, 65000 + x % 536, 65535], i);
  }
  return data;
}

test('PNG keeps straight RGBA16, P3 and the original RGBA8 samples', async () => {
  const data = ramp(34);
  data[3] = 0;
  data[7] = 32769;
  const png = await encodeRasterPng16({ width, height: 34, data, colorSpace: 'display-p3' });
  const image = await decodeRasterPng16(png);
  assert.equal(image.bitDepth, 16);
  assert.equal(image.colorSpace, 'display-p3');
  assert.deepEqual(image.data16, data);
  await assert.rejects(decodeRasterPng16(png.subarray(0, -1)));
  png[30] ^= 1;
  await assert.rejects(decodeRasterPng16(png));
  png[0] ^= 1;
  await assert.rejects(decodeRasterPng16(png));
  const rgba = Uint8ClampedArray.of(7, 81, 255, 0, 111, 1, 3, 129);
  const eight = await decodeRasterPng16(await encodeRasterPng({ width: 2, height: 1, data: rgba }));
  assert.equal(eight.bitDepth, 8);
  assert.deepEqual(eight.data8, new Uint8Array(rgba));
});

function chunk(name: string, bytes: Uint8Array) {
  const buf = Buffer.alloc(bytes.length + 12);
  buf.writeUInt32BE(bytes.length);
  buf.write(name, 4);
  buf.set(bytes, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}

test('independent PNG rows cover filters 0–4 and split IDAT for all four 16-bit layouts', async () => {
  for (const [type, channels] of [[0, 1], [2, 3], [4, 2], [6, 4]]) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(3);
    header.writeUInt32BE(5, 4);
    header.set([16, type], 8);
    const bpp = channels * 2;
    const rows: number[] = [], expected: number[] = [];
    let prev = Buffer.alloc(3 * bpp);
    for (let y = 0; y < 5; y++) {
      const row = Buffer.alloc(3 * bpp);
      for (let x = 0; x < 3; x++) {
        const samples = Array.from({ length: channels }, (_, k) => (9311 * y + x * 27019 + k * 317) & 65535);
        samples.forEach((v, k) => row.writeUInt16BE(v, x * bpp + k * 2));
        expected.push(samples[0], channels < 3 ? samples[0] : samples[1],
          channels < 3 ? samples[0] : samples[2], channels % 2 ? 65535 : samples[channels - 1]);
      }
      rows.push(y);
      for (let i = 0; i < row.length; i++) {
        const a = row[i - bpp] ?? 0, b = prev[i], c = prev[i - bpp] ?? 0;
        const p = a + b - c;
        const nearest = [a, b, c].sort((u, v) => Math.abs(p - u) - Math.abs(p - v))[0];
        rows.push((row[i] - [0, a, b, Math.floor((a + b) / 2), nearest][y]) & 255);
      }
      prev = row;
    }
    const z = deflateSync(Uint8Array.from(rows));
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
      chunk('IDAT', z.subarray(0, 3)), chunk('IDAT', z.subarray(3)), chunk('IEND', Buffer.alloc(0))]);
    assert.deepEqual((await decodeRasterPng16(png)).data16, Uint16Array.from(expected));
  }
});

test('alpha conversion, clipping, scaling, empty tiles and source-over', () => {
  const values = Uint16Array.of(1, 2, 3, 0, 65535, 0, 0, 32768);
  const premul = straightRgba16ToPremul(values);
  assert.deepEqual([...premul], [0, 0, 0, 0, 32768, 0, 0, 32768]);
  assert.deepEqual([...premulRgba16ToStraight(premul)], [0, 0, 0, 0, 65535, 0, 0, 32768]);
  const tiles = extractPsd16LayerTiles({ data: values, width: 2, height: 1 },
    { canvasWidth: 3, canvasHeight: 1, tileSize: 1, left: -1, scale: 2 });
  assert.deepEqual(tiles.map(t => t.col), [0, 1]);
  const output = compositeTiles16ToRgba16([{ tiles, opacity: 1, visible: true }], 3, 1, '#0000ff');
  assert.deepEqual([...output], [32768, 0, 32767, 65535, 32768, 0, 32767, 65535, 0, 0, 65535, 65535]);
});

test('PSD16 layers, deferred project tiles, PNG16 and layered PSD export', async () => {
  const data = ramp();
  const compositeStraight16 = new Uint16Array(width * 2 * 4);
  compositeStraight16.set(data, width * 4);
  const detail = Uint16Array.of(65535, 0, 0, 32768, 1111, 2, 3333, 50000);
  const bytes = encodePsd16({ width, height: 2, compositeStraight16, layers: [
    { name: 'Ramp', left: 0, top: 1, width, height: 1, data, blendMode: 'normal' },
    { name: 'Detail', left: 3, top: 0, width: 2, height: 1, data: detail, blendMode: 'multiply',
      opacity: 0.6, hidden: true, clipping: true },
  ] });
  const result = decodePsd16(bytes);
  assert.equal(result.bitsPerChannel, 16);
  assert.deepEqual(result.composite16?.slice(width * 4), data);
  assert.equal(result.layers.length, 2);
  assert.equal(result.layers[0].top, 1);
  assert.deepEqual(result.layers[0].data, data);
  assert.equal(result.layers[1].left, 3);
  assert.equal(result.layers[1].blendMode, 'multiply');
  assert.deepEqual(result.layers[1].data, detail);
  const project = await unpackPsdProject(bytes, 'ramp.psd');
  assert.equal(project.meta.canvas.colorDepth, 16);
  assert.equal(project.meta.pixelEncoding, 'ltiles-v4');
  const layers = await Promise.all(project.layers.map(async layer => ({
    layer, tiles: await project.layerTileProviders![layer.id](),
  })));
  const base = layers.find(l => l.layer.name === 'Ramp')!;
  assert.ok(base.tiles.length > 1);
  for (const tile of base.tiles) {
    assert.equal(tile.bitDepth, 16);
    assert.equal(tile.compression, 'lz4');
    const pixels = bytesLEToRgba16(decompressTileBuffer(tile.data as Uint8Array, tile.compression, tile.width * tile.height * 8));
    const i = tile.col * tile.width * 4;
    assert.deepEqual(pixels.slice(tile.width * 4, tile.width * 8), data.slice(i, i + tile.width * 4));
  }
  const blob = await ExportEngine.exportPng16FromTiles({ width, height: 2, colorSpace: 'display-p3',
    layers: [{ tiles: base.tiles, visible: true, opacity: 1 }] });
  assert.equal(blob.type, 'image/png');
  const png = await decodeRasterPng16(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(png.colorSpace, 'display-p3');
  assert.deepEqual(png.data16, compositeStraight16);
  const psd = await ExportEngine.exportPsd16FromTiles({ width, height: 2, layers, dpi: 240, iccProfile: Uint8Array.of(1, 2, 3) });
  const saved = readPsd(await psd.arrayBuffer(), { useImageData: true });
  assert.equal(saved.bitsPerChannel, 16);
  assert.equal(saved.imageResources?.resolutionInfo?.horizontalResolution, 240);
  assert.deepEqual([...saved.imageResources!.iccProfile!], [1, 2, 3]);
  assert.equal(saved.children?.[1].hidden, true);
  assert.equal(saved.children?.[1].clipping, true);
  assert.equal(saved.children?.[1].blendMode, 'multiply');
  assert.deepEqual(saved.children?.[0].imageData?.data, compositeStraight16);
});

test('dithered PNG8 distributes adjacent dark levels across equal samples', async () => {
  const height = 64, data = ramp(height);
  data.set([65535, 0, 0, 32768], 0);
  const tiles = extractPsd16LayerTiles({ width, height, data }, { canvasWidth: width, canvasHeight: height });
  const blob = await ExportEngine.exportDitheredPng8FromTiles16({ width, height, layers: [{ tiles, opacity: 1, visible: true }] });
  assert.equal(blob.type, 'image/png');
  const image = await decodeRasterPng16(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(image.bitDepth, 8);
  assert.deepEqual([...image.data8!.slice(0, 4)], [255, 0, 0, 128]);
  for (let n = 0; n < 4; n++) {
    const x = 128 + n * 257;
    const levels = Array.from({ length: height }, (_, y) => image.data8![(y * width + x) * 4]);
    assert.deepEqual(new Set(levels), new Set([n, n + 1]));
    assert.ok(Math.abs(levels.reduce((a, b) => a + b, 0) / height - x / 257) < 0.2);
  }
});

test('flat RGB16 PSD uses the deferred composite without losing low bytes', async () => {
  // Header, three empty sections, raw compression and three planar channels.
  const bytes = Buffer.alloc(52);
  bytes.write('8BPS');
  bytes.writeUInt16BE(1, 4);
  bytes.writeUInt16BE(3, 12);
  bytes.writeUInt32BE(1, 14);
  bytes.writeUInt32BE(2, 18);
  bytes.writeUInt16BE(16, 22);
  bytes.writeUInt16BE(3, 24);
  [1, 2, 1000, 1001, 65534, 65535].forEach((v, i) => bytes.writeUInt16BE(v, 40 + i * 2));
  const project = await unpackPsdProject(bytes);
  assert.equal(project.meta.canvas.colorDepth, 16);
  assert.equal(project.layers.length, 1);
  const tiles = await project.layerTileProviders![project.layers[0].id]();
  assert.equal(tiles[0].bitDepth, 16);
  const data = compositeTiles16ToRgba16([{ tiles, opacity: 1, visible: true }], 2, 1);
  assert.deepEqual([...data], [1, 1000, 65534, 65535, 2, 1001, 65535, 65535]);
});
