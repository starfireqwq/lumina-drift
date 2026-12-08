import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompressTileBuffer } from '@atelier/shared';
import JSZip from 'jszip';
import { BplistError, isBplistUid, parseBplist, resolveKeyedArchive, type BplistUid } from '../src/engine/bplistReader.ts';
import { unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { encodeRgbaToPng } from '../src/engine/oraCodec.ts';
import {
  decodeProcreateSummaryItemFromNote,
  decompressLz4Block,
  decompressLzo1x,
  encodeProcreateSummaryItemForNote,
  formatProcreateImportSummaryLines,
  isProcreateZipArchive,
  unpackProcreateProject,
  type ProcreateImportSummary,
  type ProcreateImportSummaryItem,
} from '../src/engine/procreateImporter.ts';
import { ZipSafetyError } from '../src/engine/zipSafeGuard.ts';
import { translations } from '../src/locales/all.ts';
import { detectProjectFormatFromZip } from '../src/utils/projectFileFormat.ts';

type PlistValue = null | boolean | number | string | Uint8Array | BplistUid | PlistValue[] | PlistDict;
interface PlistDict { [key: string]: PlistValue }

function plistInteger(value: number): Buffer {
  if (value >= 0 && value <= 0xff) return Buffer.of(0x10, value);
  if (value >= 0 && value <= 0xffff) {
    const bytes = Buffer.alloc(3);
    bytes[0] = 0x11;
    bytes.writeUInt16BE(value, 1);
    return bytes;
  }
  const bytes = Buffer.alloc(9);
  bytes[0] = 0x13;
  bytes.writeBigInt64BE(BigInt(value), 1);
  return bytes;
}

function sizedMarker(marker: number, length: number): Buffer {
  return length < 15 ? Buffer.of(marker | length) : Buffer.concat([Buffer.of(marker | 15), plistInteger(length)]);
}

function encodeBplist(root: PlistValue): Uint8Array {
  const header = Buffer.from('bplist00', 'ascii');
  const objects: Buffer[] = [];
  const refSize = 2;
  const offsetSize = 4;

  function add(value: PlistValue): number {
    const index = objects.length;
    objects.push(Buffer.alloc(0));
    objects[index] = encode(value);
    return index;
  }

  function refs(indices: number[]): Buffer {
    const bytes = Buffer.alloc(indices.length * refSize);
    indices.forEach((index, i) => bytes.writeUInt16BE(index, i * refSize));
    return bytes;
  }

  function encode(value: PlistValue): Buffer {
    if (value === null) return Buffer.of(0x00);
    if (typeof value === 'boolean') return Buffer.of(value ? 0x09 : 0x08);
    if (typeof value === 'number') {
      if (Number.isInteger(value)) return plistInteger(value);
      const bytes = Buffer.alloc(9);
      bytes[0] = 0x23;
      bytes.writeDoubleBE(value, 1);
      return bytes;
    }
    if (typeof value === 'string') {
      const ascii = /^[\x00-\x7f]*$/.test(value);
      const bytes = ascii ? Buffer.from(value, 'ascii') : Buffer.from(value, 'utf16le').swap16();
      return Buffer.concat([sizedMarker(ascii ? 0x50 : 0x60, value.length), bytes]);
    }
    if (value instanceof Uint8Array) return Buffer.concat([sizedMarker(0x40, value.length), value]);
    if (Array.isArray(value)) return Buffer.concat([sizedMarker(0xa0, value.length), refs(value.map(add))]);
    if ('$uid' in value && typeof value.$uid === 'number') {
      const bytes = Buffer.alloc(3);
      bytes[0] = 0x81;
      bytes.writeUInt16BE(value.$uid, 1);
      return bytes;
    }
    const pairs = Object.entries(value);
    const keys = refs(pairs.map(([key]) => add(key)));
    const values = refs(pairs.map(([, item]) => add(item)));
    return Buffer.concat([sizedMarker(0xd0, pairs.length), keys, values]);
  }

  const top = add(root);
  const offsets = Buffer.alloc(objects.length * offsetSize);
  let position = header.length;
  objects.forEach((object, index) => {
    offsets.writeUInt32BE(position, index * offsetSize);
    position += object.length;
  });
  const trailer = Buffer.alloc(32);
  trailer[6] = offsetSize;
  trailer[7] = refSize;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(BigInt(top), 16);
  trailer.writeBigUInt64BE(BigInt(position), 24);
  return new Uint8Array(Buffer.concat([header, ...objects, offsets, trailer]));
}

function uid(index: number): BplistUid {
  return { $uid: index };
}

function keyedArchiver() {
  const objects: PlistValue[] = ['$null'];
  const classes = new Map<string, BplistUid>();
  function add(value: PlistValue): BplistUid {
    return uid(objects.push(value) - 1);
  }
  function instance(className: string, fields: PlistDict): BplistUid {
    let classRef = classes.get(className);
    if (!classRef) {
      classRef = add({ $classname: className, $classes: [className, 'NSObject'] });
      classes.set(className, classRef);
    }
    return add({ $class: classRef, ...fields });
  }
  return {
    add,
    instance,
    array: (items: PlistValue[]) => instance('NSArray', { 'NS.objects': items }),
    encode: (root: BplistUid) => encodeBplist({
      $archiver: 'NSKeyedArchiver', $version: 100_000, $objects: objects, $top: { root },
    }),
  };
}

test('binary plist reads primitives, extended lengths, UIDs, arrays and dictionaries', () => {
  const data = Uint8Array.from({ length: 17 }, (_, index) => index * 15);
  const expected: PlistDict = {
    items: [null, false, true, 42, 300, -42, 4_294_967_299, 0.625, 'ASCII string longer than 14', '遮色片🎨', uid(257)],
    data,
    nested: { value: 'inside' },
  };
  const parsed = parseBplist(encodeBplist(expected)) as typeof expected;
  assert.deepEqual(parsed.items, expected.items);
  assert.deepEqual(parsed.data, data);
  assert.deepEqual({ ...(parsed.nested as PlistDict) }, { value: 'inside' });
  assert.equal(isBplistUid((parsed.items as PlistValue[]).at(-1)), true);
  assert.equal(isBplistUid({ $uid: -1 }), false);
});

test('keyed archives resolve archived collections, class names and shared UID references', () => {
  const archive = keyedArchiver();
  const group = archive.instance('SilicaGroup', { name: archive.add('Layer group') });
  const array = archive.array([group, uid(0), group]);
  const dict = archive.instance('NSDictionary', {
    'NS.keys': [archive.add('layers'), archive.add('title')],
    'NS.objects': [array, archive.add('Sheet')],
  });
  const resolved = resolveKeyedArchive(parseBplist(archive.encode(dict))) as Record<string, unknown>;
  assert.equal(resolved.__class, 'NSDictionary');
  assert.equal(resolved.title, 'Sheet');
  const layers = resolved.layers;
  assert.ok(Array.isArray(layers));
  assert.equal(Object.getOwnPropertyDescriptor(layers, '__class')?.value, 'NSArray');
  assert.deepEqual({ ...layers[0] }, { __class: 'SilicaGroup', name: 'Layer group' });
  assert.equal(layers[1], null);
  assert.equal(layers[0], layers[2]);
});

test('binary plist rejects truncated headers or trailers, wrong magic and cyclic archived UIDs', () => {
  const valid = encodeBplist([null, 42]);
  const bplistError = (code: BplistError['code']) => (error: unknown) =>
    error instanceof BplistError && error.code === code;
  assert.throws(() => parseBplist(valid.subarray(0, 7)), bplistError('TRUNCATED'));
  assert.throws(() => parseBplist(valid.subarray(0, 30)), bplistError('TRUNCATED'));
  const wrongMagic = valid.slice();
  wrongMagic[0] = 0x58;
  assert.throws(() => parseBplist(wrongMagic), bplistError('INVALID_MAGIC'));

  const archive = keyedArchiver();
  const root = archive.add({ next: uid(2) });
  archive.add({ next: root });
  assert.throws(() => resolveKeyedArchive(parseBplist(archive.encode(root))), bplistError('CIRCULAR_REF'));
});

// Literal-only LZO1X stream with the standard end marker.
function lzoChunk(bytes: Uint8Array): Buffer {
  const end = Buffer.of(0x11, 0, 0);
  if (bytes.length === 0) return end;
  if (bytes.length <= 238) return Buffer.concat([Buffer.of(bytes.length + 17), bytes, end]);
  const length = bytes.length - 18;
  const zeros = Math.floor((length - 1) / 255);
  return Buffer.concat([Buffer.alloc(1 + zeros), Buffer.of(length - zeros * 255), bytes, end]);
}

// A raw LZ4 block with a single final literal run and no frame wrapper.
function lz4Chunk(bytes: Uint8Array): Buffer {
  if (bytes.length < 15) return Buffer.concat([Buffer.of(bytes.length << 4), bytes]);
  const length = bytes.length - 15;
  const prefix = Buffer.alloc(2 + Math.floor(length / 255), 255);
  prefix[0] = 0xf0;
  prefix[prefix.length - 1] = length % 255;
  return Buffer.concat([prefix, bytes]);
}

test('Procreate block decoders handle extended literals and overlapping matches', () => {
  const literals = Uint8Array.from({ length: 800 }, (_, index) => index % 251);
  assert.deepEqual(decompressLzo1x(lzoChunk(literals), literals.length), literals);
  assert.deepEqual(decompressLz4Block(lz4Chunk(literals), literals.length), literals);
  // One literal followed by a distance-one match. LZ4 ends with five literals.
  assert.deepEqual(decompressLzo1x(Uint8Array.of(18, 65, 0x60, 0, 0x11, 0, 0), 5), Uint8Array.of(65, 65, 65, 65, 65));
  assert.deepEqual(decompressLz4Block(Uint8Array.of(0x13, 65, 1, 0, 0x50, 1, 2, 3, 4, 5), 13),
    Uint8Array.of(65, 65, 65, 65, 65, 65, 65, 65, 1, 2, 3, 4, 5));
});

const TILE_SIZE = 256;
const CLEAR = [0, 0, 0, 0];
const THUMBNAIL_PATH = 'QuickLook/Thumbnail.png';
const DOCUMENT_PATH = 'Document.archive';

function bottomUpChunk(
  width: number, height: number, stride: 1 | 4, samples: readonly (readonly [number, number, readonly number[]])[],
) {
  const bytes = new Uint8Array(width * height * stride);
  for (const [x, y, pixel] of samples) bytes.set(pixel, ((height - 1 - y) * width + x) * stride);
  return bytes;
}

function backgroundColor() {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  [0.25, 0.5, 0.75, 1].forEach((channel, index) => view.setFloat32(index * 4, channel, true));
  return bytes;
}

function documentArchive(
  width: number, height: number, layers: (archive: ReturnType<typeof keyedArchiver>) => BplistUid[],
  options: PlistDict = {},
) {
  const archive = keyedArchiver();
  const root = archive.instance('SilicaDocument', {
    size: `{${width}, ${height}}`, DPI: 240, tileSize: TILE_SIZE, backgroundColor: backgroundColor(),
    layers: archive.array(layers(archive)), ...options,
  });
  return archive.encode(root);
}

function rasterArchive(width: number, height: number, options: PlistDict = {}) {
  return documentArchive(width, height, archive => [archive.instance('SilicaLayer', { name: 'Ink', UUID: 'ink' })], options);
}

async function thumbnailPng() {
  // PNG scanlines are top-down, unlike Procreate chunk scanlines.
  return encodeRgbaToPng(Uint8Array.of(50, 100, 200, 128, 0, 0, 0, 0, 8, 16, 32, 255, 0, 0, 0, 0), 2, 2);
}

async function decodedLayer(project: Awaited<ReturnType<typeof unpackProcreateProject>>, name: string) {
  const layer = project.layers.find(layer => layer.name === name);
  assert.ok(layer, name);
  const provider = project.layerTileProviders?.[layer.id];
  assert.ok(provider, name);
  const tiles = await provider();
  return tiles.map(tile => {
    assert.equal(tile.compression, 'lz4');
    return {
      ...tile,
      rgba: decompressTileBuffer(tile.data as Uint8Array, tile.compression, tile.width * tile.height * 4),
    };
  });
}

function tilePixel(tiles: Awaited<ReturnType<typeof decodedLayer>>, x: number, y: number) {
  const tile = tiles.find(({ col, row }) => col === Math.floor(x / TILE_SIZE) && row === Math.floor(y / TILE_SIZE));
  assert.ok(tile, `Tile containing (${x}, ${y})`);
  const at = ((y % TILE_SIZE) * tile.width + x % TILE_SIZE) * 4;
  return Array.from(tile.rgba.subarray(at, at + 4));
}

test('Procreate imports nested layers and masks from LZO1X and LZ4 chunks without a file extension', async () => {
  const zip = new JSZip();
  zip.file(DOCUMENT_PATH, documentArchive(272, 264, archive => {
    const mask = archive.instance('SilicaLayer', { name: 'Coverage', UUID: 'mask' });
    const ink = archive.instance('SilicaLayer', {
      name: 'Ink', UUID: 'ink', opacity: 0.625, locked: true, blend: 2, extendedBlend: 1, clipped: true,
      preserveAlpha: true, mask,
    });
    const inner = archive.instance('SilicaGroup', { name: 'Inner', hidden: true, children: archive.array([ink]) });
    const outer = archive.instance('SilicaGroup', {
      name: 'Outer', locked: true, opacity: 0.875, children: archive.array([inner]),
    });
    const wash = archive.instance('SilicaLayer', { name: 'Wash', UUID: 'wash', opacity: 0.75, extendedBlend: 'Color Burn' });
    return [outer, wash];
  }));
  zip.file('ink/0~0.chunk', lzoChunk(bottomUpChunk(256, 256, 4, [
    [2, 0, [210, 90, 40, 128]], [4, 255, [12, 34, 56, 255]],
  ])));
  zip.file('wash/1~1.chunk', lz4Chunk(bottomUpChunk(16, 8, 4, [[2, 0, [240, 80, 40, 64]]])));
  zip.file('wash/1~0.lz4', lz4Chunk(bottomUpChunk(16, 256, 4, [[4, 254, [16, 32, 64, 255]]])));
  zip.file('mask/0~0.chunk', lzoChunk(bottomUpChunk(256, 256, 1, [[2, 0, [64]], [4, 255, [192]]])));
  zip.file('mask/1~1.lz4', lz4Chunk(bottomUpChunk(16, 8, 4, [[2, 0, [255, 0, 0, 128]]])));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const { format, project } = await unpackSupportedProject(bytes, 'Sketchbook');
  assert.equal(format, 'procreate');
  assert.equal(project.filePath, undefined);
  const named = await unpackSupportedProject(bytes, 'Sketchbook.procreate', '/work/Sketchbook.procreate');
  assert.equal(named.project.filePath, undefined);
  assert.equal(isProcreateZipArchive(zip), true);
  assert.equal(await detectProjectFormatFromZip(zip), 'procreate');

  const { title, width, height, dpi, bgColor } = project.meta.canvas;
  assert.deepEqual([title, width, height, dpi, bgColor], ['Sketchbook', 272, 264, 240, '#4080BF']);
  const names = new Map(project.layers.map(({ id, name }) => [id, name]));
  assert.deepEqual(project.layers.map(layer => [
    layer.name, layer.parentId === null ? null : names.get(layer.parentId), layer.layerType,
    layer.sortOrder, layer.opacity, layer.isVisible, layer.isLocked, layer.blendMode, layer.clipToBelow, layer.alphaLocked,
  ]), [
    ['Wash', null, 'raster', 10, 0.75, true, false, 'color_burn', false, false],
    ['Outer', null, 'group', 20, 0.875, true, true, 'normal', false, false],
    ['Inner', 'Outer', 'group', 30, 1, false, false, 'normal', false, false],
    ['Ink', 'Inner', 'raster', 40, 0.625, true, true, 'multiply', true, true],
    ['Coverage', 'Ink', 'mask', 50, 1, true, false, 'normal', false, false],
  ]);
  assert.deepEqual(project.procreateImportSummary, { fallbackToThumbnail: false, skipped: [] });

  const ink = await decodedLayer(project, 'Ink');
  assert.deepEqual(ink.map(({ col, row, width, height }) => [col, row, width, height]),
    [[0, 0, 256, 256], [0, 1, 256, 8]]);
  assert.deepEqual(tilePixel(ink, 2, 8), [105, 45, 20, 128]);
  assert.deepEqual(tilePixel(ink, 3, 8), CLEAR);
  assert.deepEqual(tilePixel(ink, 4, 263), [12, 34, 56, 255]);
  const wash = await decodedLayer(project, 'Wash');
  assert.deepEqual(tilePixel(wash, 258, 0), [60, 20, 10, 64]);
  assert.deepEqual(tilePixel(wash, 260, 262), [16, 32, 64, 255]);
  const mask = await decodedLayer(project, 'Coverage');
  assert.deepEqual(tilePixel(mask, 2, 8), [64, 64, 64, 255]);
  assert.deepEqual(tilePixel(mask, 4, 263), [192, 192, 192, 255]);
  assert.deepEqual(tilePixel(mask, 0, 0), [0, 0, 0, 255]);
  assert.deepEqual(tilePixel(mask, 258, 0), [38, 38, 38, 255]);
  assert.deepEqual(project.procreateImportSummary, { fallbackToThumbnail: false, skipped: [] });
});

test('Procreate rotates a non-square canvas and applies horizontal and vertical flips on the displayed axes', async () => {
  const red = [255, 0, 0, 255] as const;
  const blue = [0, 0, 255, 255] as const;
  const chunk = lz4Chunk(bottomUpChunk(96, 80, 4, [[7, 11, red], [30, 52, blue]]));
  const cases: {
    options: PlistDict; size: [number, number]; redAt: [number, number]; blueAt: [number, number];
  }[] = [
    { options: { orientation: 3 }, size: [80, 96], redAt: [68, 7], blueAt: [27, 30] },
    { options: { orientation: 4 }, size: [80, 96], redAt: [11, 88], blueAt: [52, 65] },
    { options: { flippedHorizontally: true }, size: [96, 80], redAt: [88, 11], blueAt: [65, 52] },
    { options: { flippedVertically: true }, size: [96, 80], redAt: [7, 68], blueAt: [30, 27] },
    { options: { orientation: 3, flippedHorizontally: true }, size: [80, 96], redAt: [11, 7], blueAt: [52, 30] },
    { options: { orientation: 3, flippedVertically: true }, size: [80, 96], redAt: [68, 88], blueAt: [27, 65] },
    { options: { orientation: 3, flippedHorizontally: true, flippedVertically: true },
      size: [80, 96], redAt: [11, 88], blueAt: [52, 65] },
  ];
  for (const { options, size, redAt, blueAt } of cases) {
    const zip = new JSZip();
    zip.file(DOCUMENT_PATH, rasterArchive(96, 80, options));
    zip.file('ink/0~0.lz4', chunk);
    const project = await unpackProcreateProject(await zip.generateAsync({ type: 'uint8array' }));
    const { width, height } = project.meta.canvas;
    assert.deepEqual([width, height], size);
    const tiles = await decodedLayer(project, 'Ink');
    assert.deepEqual(tilePixel(tiles, ...redAt), red);
    assert.deepEqual(tilePixel(tiles, ...blueAt), blue);
    assert.deepEqual(tilePixel(tiles, 0, 0), CLEAR);
  }
});

async function assertThumbnailFallback(
  project: Awaited<ReturnType<typeof unpackProcreateProject>>, issues: ProcreateImportSummaryItem[],
) {
  assert.deepEqual(project.procreateImportSummary, {
    fallbackToThumbnail: true, skipped: [...issues, { code: 'fallback_thumbnail_layer' }],
  });
  assert.deepEqual(project.layers.map(({ name, layerType, parentId }) => [name, layerType, parentId]),
    [['Thumbnail reference', 'raster', null]]);
  assert.deepEqual([project.meta.canvas.width, project.meta.canvas.height], [64, 64]);
  assert.match(project.previewDataUrl ?? '', /^data:image\/png;base64,/);
  const tiles = await decodedLayer(project, 'Thumbnail reference');
  assert.deepEqual(tilePixel(tiles, 0, 0), [25, 50, 100, 128]);
  assert.deepEqual(tilePixel(tiles, 0, 1), [8, 16, 32, 255]);
  assert.deepEqual(tilePixel(tiles, 1, 0), CLEAR);
}

test('missing and corrupt Procreate document archives fall back to the thumbnail', async () => {
  const zip = new JSZip();
  zip.file(THUMBNAIL_PATH, await thumbnailPng());
  const missing = await unpackSupportedProject(await zip.generateAsync({ type: 'uint8array' }), 'Thumbnail only');
  assert.equal(missing.format, 'procreate');
  await assertThumbnailFallback(missing.project, [{ code: 'missing_document_archive' }]);

  zip.file(DOCUMENT_PATH, new TextEncoder().encode('bplist00 broken'));
  const corrupt = await unpackProcreateProject(await zip.generateAsync({ type: 'uint8array' }));
  await assertThumbnailFallback(corrupt, [{ code: 'invalid_document_archive' }]);
});

test('Procreate skips unsupported and corrupt chunks and only falls back when no raster chunk can be decoded', async () => {
  const zip = new JSZip();
  zip.file(DOCUMENT_PATH, rasterArchive(272, 264));
  zip.file(THUMBNAIL_PATH, await thumbnailPng());
  zip.file('ink/0~1.chunk', new TextEncoder().encode('bvx2unsupported'));
  zip.file('ink/1~0.chunk', Uint8Array.of(0xde, 0xad, 0xbe, 0xef, 0x01));
  const issues: ProcreateImportSummaryItem[] = [
    { code: 'unsupported_chunk_compression', layerName: 'Ink', count: 1 },
    { code: 'corrupted_chunk', layerName: 'Ink', count: 1 },
  ];
  const fallback = await unpackProcreateProject(await zip.generateAsync({ type: 'uint8array' }));
  await assertThumbnailFallback(fallback, issues);

  zip.file('ink/0~0.lz4', lz4Chunk(bottomUpChunk(256, 256, 4, [[2, 0, [100, 50, 32, 128]]])));
  const recovered = await unpackProcreateProject(await zip.generateAsync({ type: 'uint8array' }));
  const tiles = await decodedLayer(recovered, 'Ink');
  assert.deepEqual(tiles.map(({ col, row }) => [col, row]), [[0, 0]]);
  assert.deepEqual(tilePixel(tiles, 2, 8), [50, 25, 16, 128]);
  assert.deepEqual(recovered.procreateImportSummary, { fallbackToThumbnail: false, skipped: issues });
});

test('Procreate summary notes round-trip and all four locales interpolate their labels', () => {
  const summary: ProcreateImportSummary = {
    fallbackToThumbnail: true,
    skipped: [
      { code: 'missing_document_archive' },
      { code: 'invalid_document_archive' },
      { code: 'unsupported_chunk_compression', layerName: 'Test ink', count: 3 },
      { code: 'corrupted_chunk', layerName: 'Test ink', count: 2 },
      { code: 'unsupported_layer_feature', layerName: 'Test text', feature: 'text' },
      { code: 'fallback_thumbnail_layer' },
    ],
  };
  for (const item of summary.skipped) {
    assert.deepEqual(decodeProcreateSummaryItemFromNote(encodeProcreateSummaryItemForNote(item)), item);
  }
  assert.equal(decodeProcreateSummaryItemFromNote('plain note'), null);
  const localized = new Set<string>();
  for (const locale of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    const { navbar } = translations[locale];
    const lines = formatProcreateImportSummaryLines(summary, navbar);
    assert.equal(lines.length, 6, locale);
    for (const line of lines) {
      assert.ok(line.trim(), locale);
      assert.doesNotMatch(line, /\{[^{}]+\}/, locale);
    }
    assert.ok(lines[2].includes('Test ink') && lines[2].includes('3'), locale);
    assert.ok(lines[3].includes('Test ink') && lines[3].includes('2'), locale);
    assert.ok(lines[4].includes('Test text') && lines[4].includes(navbar.procreateSummaryFeatureText), locale);
    assert.ok(lines[5].includes(navbar.procreateSummaryFallbackThumbnail), locale);
    localized.add(lines.join('\n'));
  }
  assert.equal(localized.size, 4);
});

test('Procreate rejects ZIP traversal even when the thumbnail is valid', async () => {
  const zip = new JSZip();
  zip.file(THUMBNAIL_PATH, await thumbnailPng());
  zip.file('../escape.chunk', Uint8Array.of(1), { createFolders: false });
  await assert.rejects(unpackProcreateProject(await zip.generateAsync({ type: 'uint8array' })),
    (error: unknown) => error instanceof ZipSafetyError && error.code === 'ZIP_SLIP');
});
