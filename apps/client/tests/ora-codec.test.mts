import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { decompressTileBuffer, type BlendMode, type TileData } from '@atelier/shared';
import JSZip from 'jszip';
import { unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import {
  decodePngToRgba,
  encodeOraDocument,
  encodeRgbaToPng,
  isOraZipArchive,
  mapBlendModeToOraCompositeOp,
  mapOraCompositeOpToBlendMode,
  OraSafetyError,
  parseOraStackXml,
  unpackOraProject,
  type OraNodeInput,
} from '../src/engine/oraCodec.ts';
import { ZipSafetyError } from '../src/engine/zipSafeGuard.ts';
import {
  detectProjectFormatFromMagicBytes,
  detectProjectFormatFromName,
  detectProjectFormatFromZip,
  detectProjectSaveFormat,
} from '../src/utils/projectFileFormat.ts';

const WIDTH = 544;
const HEIGHT = 520;
const TILE_SIZE = 256;
const INK = 'Ink & wash';
const CLEAR = [0, 0, 0, 0];

function paint(
  name: string, pixels: readonly (readonly [number, number, readonly number[]])[],
  options: Partial<Pick<OraNodeInput, 'opacity' | 'visible' | 'locked' | 'blendMode'>> = {},
): OraNodeInput {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  for (const [x, y, pixel] of pixels) rgba.set(pixel, (y * WIDTH + x) * 4);
  return { kind: 'paint', name, rgba, opacity: 1, visible: true, locked: false, blendMode: 'normal', ...options };
}

function oraFixture() {
  return encodeOraDocument({
    width: WIDTH, height: HEIGHT, dpi: 300, bgColor: 'transparent',
    roots: [
      {
        kind: 'group', name: 'Outer', opacity: 0.75, visible: true, locked: true, blendMode: 'screen',
        children: [
          {
            kind: 'group', name: 'Inner', opacity: 0.5, visible: false, locked: false, blendMode: 'overlay',
            children: [
              paint(INK, [[250, 250, [200, 100, 50, 128]], [257, 258, [9, 80, 150, 255]],
                [516, 516, [255, 1, 2, 0]]], { opacity: 0.625, locked: true, blendMode: 'multiply' }),
              paint('Empty', [], { opacity: 0.25, visible: false }),
            ],
          },
          paint('Wash', [[10, 20, [12, 90, 200, 255]]], { blendMode: 'linear_burn' }),
        ],
      },
      paint('Base', [[3, 4, [32, 64, 96, 255]]]),
    ],
  });
}

async function layerTiles(project: Awaited<ReturnType<typeof unpackOraProject>>, name: string) {
  const layer = project.layers.find(layer => layer.name === name);
  assert.ok(layer, name);
  const provider = project.layerTileProviders?.[layer.id];
  assert.ok(provider, name);
  return provider();
}

function tilePixel(tile: TileData, x: number, y: number) {
  assert.equal(tile.compression, 'lz4');
  const rgba = decompressTileBuffer(tile.data as Uint8Array, tile.compression, tile.width * tile.height * 4);
  const at = (y * tile.width + x) * 4;
  return Array.from(rgba.subarray(at, at + 4));
}

test('ORA round-trips nested layers, cropped PNG offsets and sparse premultiplied tiles', async () => {
  const bytes = await oraFixture();
  const zip = await JSZip.loadAsync(bytes);
  const stack = zip.file('stack.xml');
  assert.ok(stack);
  const xml = await stack.async('string');
  const { root, xres, yres } = parseOraStackXml(xml);
  assert.deepEqual([xres, yres], [300, 300]);
  const [outer, base] = root.children;
  assert.ok(outer.kind === 'group');
  const [inner, wash] = outer.children;
  assert.ok(inner.kind === 'group');
  const [ink, empty] = inner.children;
  const dataEntries = new Set(Object.keys(zip.files).filter(name => /^data\/[^/]+\.png$/.test(name)));
  for (const [node, name, left, top, cropWidth, cropHeight, firstPixel] of [
    [ink, INK, 250, 250, 8, 9, [200, 100, 50, 128]],
    [empty, 'Empty', 0, 0, 1, 1, CLEAR],
    [wash, 'Wash', 10, 20, 1, 1, [12, 90, 200, 255]],
    [base, 'Base', 3, 4, 1, 1, [32, 64, 96, 255]],
  ] as const) {
    assert.ok(node.kind === 'paint', name);
    assert.deepEqual([node.name, node.x, node.y], [name, left, top]);
    assert.ok(dataEntries.delete(node.src), node.src);
    const entry = zip.file(node.src);
    assert.ok(entry);
    const crop = await decodePngToRgba(await entry.async('uint8array'));
    assert.deepEqual([crop.width, crop.height], [cropWidth, cropHeight]);
    assert.deepEqual(Array.from(crop.rgba.subarray(0, 4)), firstPixel);
    if (name === INK) {
      assert.deepEqual(Array.from(crop.rgba.subarray(4, 8)), CLEAR);
      assert.deepEqual(Array.from(crop.rgba.subarray(-4)), [9, 80, 150, 255]);
    }
  }
  assert.equal(dataEntries.size, 0);

  const project = await unpackOraProject(bytes, 'art.ora', '/work/art.ora');
  assert.equal(project.filePath, '/work/art.ora');
  const auto = await unpackSupportedProject(bytes, 'art');
  assert.equal(auto.format, 'ora');
  for (const imported of [project, auto.project]) {
    const { width, height, dpi } = imported.meta.canvas;
    assert.deepEqual([width, height, dpi], [WIDTH, HEIGHT, 300]);
    const names = new Map(imported.layers.map(({ id, name }) => [id, name]));
    assert.deepEqual(imported.layers.map(layer => [
      layer.name, layer.parentId === null ? null : names.get(layer.parentId),
      layer.sortOrder, layer.layerType, layer.opacity, layer.isVisible, layer.isLocked, layer.blendMode,
    ]), [
      ['Base', null, 10, 'raster', 1, true, false, 'normal'],
      ['Outer', null, 20, 'group', 0.75, true, true, 'screen'],
      ['Wash', 'Outer', 30, 'raster', 1, true, false, 'linear_burn'],
      ['Inner', 'Outer', 40, 'group', 0.5, false, false, 'overlay'],
      ['Empty', 'Inner', 50, 'raster', 0.25, false, false, 'normal'],
      [INK, 'Inner', 60, 'raster', 0.625, true, true, 'multiply'],
    ]);
    const tiles = await layerTiles(imported, INK);
    assert.deepEqual(tiles.map(({ col, row, width, height }) => [col, row, width, height]), [
      [0, 0, TILE_SIZE, TILE_SIZE], [1, 1, TILE_SIZE, TILE_SIZE],
    ]);
    assert.deepEqual(tilePixel(tiles[0], 250, 250), [100, 50, 25, 128]);
    assert.deepEqual(tilePixel(tiles[0], 251, 250), CLEAR);
    assert.deepEqual(tilePixel(tiles[1], 1, 2), [9, 80, 150, 255]);
    assert.deepEqual(await layerTiles(imported, 'Empty'), []);
  }
});

test('ORA import adds signed offsets from every enclosing stack and clips pixels at the canvas edge', async () => {
  const zip = new JSZip();
  // Author group-relative offsets directly because the exporter writes groups with zero offsets.
  const rgba = new Uint8Array(8 * 9 * 4);
  rgba.set([200, 100, 50, 128]);
  rgba.set([9, 80, 150, 255], rgba.length - 4);
  zip.file('data/ink.png', await encodeRgbaToPng(rgba, 8, 9));
  zip.file('data/wash.png', await encodeRgbaToPng(Uint8Array.of(12, 90, 200, 255), 1, 1));
  zip.file('data/edge.png', await encodeRgbaToPng(Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255), 2, 1));
  zip.file('stack.xml', `
    <image w="${WIDTH}" h="${HEIGHT}"><stack>
      <stack x="7" y="9">
        <stack x="-3" y="2"><layer name="Ink" src="data/ink.png" x="250" y="250"/></stack>
        <layer name="Wash" src="data/wash.png" x="10" y="20"/>
      </stack>
      <layer name="Edge" src="data/edge.png" x="-1" y="4"/>
    </stack></image>
  `);
  const project = await unpackOraProject(await zip.generateAsync({ type: 'uint8array' }));
  const ink = await layerTiles(project, 'Ink');
  assert.deepEqual(ink.map(({ col, row }) => [col, row]), [[0, 1], [1, 1]]);
  assert.deepEqual(tilePixel(ink[0], 254, 5), [100, 50, 25, 128]);
  assert.deepEqual(tilePixel(ink[1], 5, 13), [9, 80, 150, 255]);
  const [wash] = await layerTiles(project, 'Wash');
  assert.deepEqual(tilePixel(wash, 17, 29), [12, 90, 200, 255]);
  const [edge] = await layerTiles(project, 'Edge');
  assert.deepEqual(tilePixel(edge, 0, 4), [0, 255, 0, 255]);
  assert.deepEqual(tilePixel(edge, 1, 4), CLEAR);
});

test('ORA writes the first local ZIP entry as STORE mimetype and includes both PNG previews', async () => {
  const bytes = await oraFixture();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(header.getUint32(0, true), 0x04034b50);
  assert.equal(header.getUint16(8, true), 0);
  const nameEnd = 30 + header.getUint16(26, true);
  const dataStart = nameEnd + header.getUint16(28, true);
  const decoder = new TextDecoder();
  assert.equal(decoder.decode(bytes.subarray(30, nameEnd)), 'mimetype');
  const compressedSize = header.getUint32(18, true);
  assert.equal(compressedSize, header.getUint32(22, true));
  assert.equal(decoder.decode(bytes.subarray(dataStart, dataStart + compressedSize)), 'image/openraster');

  const zip = await JSZip.loadAsync(bytes);
  const merged = zip.file('mergedimage.png');
  const thumbnail = zip.file('Thumbnails/thumbnail.png');
  assert.ok(merged && thumbnail);
  const preview = await decodePngToRgba(await merged.async('uint8array'));
  assert.deepEqual([preview.width, preview.height], [WIDTH, HEIGHT]);
  const thumb = await decodePngToRgba(await thumbnail.async('uint8array'));
  assert.ok(thumb.width > 0 && thumb.width <= 256);
  assert.ok(thumb.height > 0 && thumb.height <= 256);
});

test('ORA maps SVG and Krita composite operations in both directions', () => {
  const modes: [BlendMode, string][] = [
    ['normal', 'svg:src-over'], ['multiply', 'svg:multiply'], ['screen', 'svg:screen'],
    ['overlay', 'svg:overlay'], ['darken', 'svg:darken'], ['lighten', 'svg:lighten'],
    ['color_dodge', 'svg:color-dodge'], ['color_burn', 'svg:color-burn'],
    ['hard_light', 'svg:hard-light'], ['soft_light', 'svg:soft-light'],
    ['difference', 'svg:difference'], ['exclusion', 'svg:exclusion'], ['add', 'svg:plus'],
    ['hue', 'svg:hue'], ['saturation', 'svg:saturation'], ['color', 'svg:color'], ['luminosity', 'svg:luminosity'],
    ['linear_burn', 'krita:linear_burn'], ['darker_color', 'krita:darker_color'],
    ['lighter_color', 'krita:lighter_color'], ['vivid_light', 'krita:vivid_light'],
    ['linear_light', 'krita:linear_light'], ['pin_light', 'krita:pin_light'], ['hard_mix', 'krita:hard_mix'],
    ['subtract', 'krita:subtract'], ['divide', 'krita:divide'],
  ];
  for (const [mode, op] of modes) {
    assert.equal(mapBlendModeToOraCompositeOp(mode), op);
    assert.equal(mapOraCompositeOpToBlendMode(op), mode);
  }
  assert.equal(mapOraCompositeOpToBlendMode(' krita:addition '), 'add');
  assert.equal(mapOraCompositeOpToBlendMode('krita:exclusion'), 'exclusion');
  assert.equal(mapOraCompositeOpToBlendMode('svg:unknown'), 'normal');
  assert.equal(mapOraCompositeOpToBlendMode(undefined), 'normal');
  assert.equal(mapBlendModeToOraCompositeOp('unknown' as BlendMode), 'svg:src-over');
});

function pngChunk(type: string, bytes: Uint8Array) {
  const chunk = Buffer.alloc(12 + bytes.length);
  chunk.writeUInt32BE(bytes.length);
  chunk.write(type, 4, 'ascii');
  chunk.set(bytes, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 8 + bytes.length)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + bytes.length);
  return chunk;
}

function samplePng({
  width = 2, depth = 8, colorType, scanline, extra = [],
}: {
  width?: number; depth?: number; colorType: number; scanline: number[]; extra?: Uint8Array[];
}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = depth;
  header[9] = colorType;
  return Buffer.concat([
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), pngChunk('IHDR', header),
    ...extra, pngChunk('IDAT', deflateSync(Uint8Array.from(scanline))), pngChunk('IEND', new Uint8Array()),
  ]);
}

test('PNG codec handles straight RGBA, RGB, packed indexed transparency and packed grayscale', async () => {
  const rgba = Uint8Array.of(200, 60, 32, 128, 9, 8, 7, 255);
  assert.deepEqual(await decodePngToRgba(await encodeRgbaToPng(rgba, 2, 1)), { width: 2, height: 1, rgba });
  const rgb = await decodePngToRgba(samplePng({ colorType: 2, scanline: [0, 12, 34, 56, 78, 90, 123] }));
  assert.deepEqual(Array.from(rgb.rgba), [12, 34, 56, 255, 78, 90, 123, 255]);
  const indexed = await decodePngToRgba(samplePng({
    colorType: 3, depth: 1, scanline: [0, 0b01000000],
    extra: [pngChunk('PLTE', Uint8Array.of(11, 22, 33, 44, 55, 66)), pngChunk('tRNS', Uint8Array.of(96))],
  }));
  assert.deepEqual(Array.from(indexed.rgba), [11, 22, 33, 96, 44, 55, 66, 255]);
  const grayscale = await decodePngToRgba(samplePng({ colorType: 0, depth: 2, scanline: [0, 0b01100000] }));
  assert.deepEqual(Array.from(grayscale.rgba), [85, 85, 85, 255, 170, 170, 170, 255]);
});

test('PNG codec bounds dimensions and decoded bytes and rejects truncation, CRC errors and invalid scanlines', async () => {
  const png = samplePng({ colorType: 2, scanline: [0, 12, 34, 56, 78, 90, 123] });
  const tooLarge = (error: unknown) => error instanceof OraSafetyError && error.code === 'ORA_PNG_TOO_LARGE';
  const invalid = (error: unknown) => error instanceof OraSafetyError && error.code === 'ORA_INVALID_PNG';
  await assert.rejects(decodePngToRgba(png, { maxDimension: 1 }), tooLarge);
  await assert.rejects(decodePngToRgba(png, { maxDecodedBytes: 7 }), tooLarge);
  await assert.rejects(decodePngToRgba(png.subarray(0, -1)), invalid);
  const badCrc = Buffer.from(png);
  badCrc[29] ^= 1;
  await assert.rejects(decodePngToRgba(badCrc), invalid);
  await assert.rejects(decodePngToRgba(samplePng({ colorType: 2, scanline: [5, 12, 34, 56, 78, 90, 123] })), invalid);
});

test('ORA rejects XML declarations and traversal in ZIP entries and layer sources', async () => {
  const unsafeXml = (error: unknown) => error instanceof OraSafetyError && error.code === 'ORA_UNSAFE_XML';
  const archive = (xml: string, extraPath?: string) => {
    const zip = new JSZip();
    zip.file('stack.xml', xml);
    if (extraPath) zip.file(extraPath, Uint8Array.of(1), { createFolders: false });
    return zip.generateAsync({ type: 'uint8array' });
  };
  const empty = '<image w="64" h="64"><stack/></image>';
  for (const declaration of ['<!DOCTYPE image>', '<!ENTITY test "value">']) {
    await assert.rejects(unpackOraProject(await archive(declaration + empty)), unsafeXml);
  }
  await assert.rejects(unpackOraProject(await archive(empty, '../evil.png')),
    (error: unknown) => error instanceof ZipSafetyError && error.code === 'ZIP_SLIP');
  const badSource = '<image w="64" h="64"><stack><layer src="../escape.png"/></stack></image>';
  await assert.rejects(unpackOraProject(await archive(badSource)), unsafeXml);
});

test('project format detection recognizes ORA by extension and ZIP contents', async () => {
  assert.equal(detectProjectSaveFormat('art.ora'), 'ora');
  assert.equal(detectProjectSaveFormat('art.procreate'), 'lumina');
  assert.equal(detectProjectFormatFromName('folder/ART.OrA'), 'ora');
  assert.equal(detectProjectFormatFromName('art'), null);
  const bytes = await oraFixture();
  assert.equal(detectProjectFormatFromMagicBytes(bytes), 'zip');
  const zip = await JSZip.loadAsync(bytes);
  assert.equal(await detectProjectFormatFromZip(zip), 'ora');
  assert.equal(await isOraZipArchive(zip), true);
  zip.remove('stack.xml');
  assert.equal(await detectProjectFormatFromZip(zip), 'ora');
  assert.equal(await isOraZipArchive(zip), true);
  zip.remove('mimetype');
  assert.equal(await detectProjectFormatFromZip(zip), null);
  assert.equal(await isOraZipArchive(zip), false);
});
