import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import { decompressTileBuffer, type SqliteValue } from '@atelier/shared';
import JSZip from 'jszip';
import {
  allocateUniqueLuminaFileName,
  BATCH_MIGRATION_NOTE_PREFIXES,
  detectMigratableFormat,
  isMigratableSourceFileName,
  runBatchProjectMigration,
  type BatchMigrationFileResult,
  type BatchMigrationProgress,
  type BatchMigrationSourceItem,
} from '../src/engine/batchProjectMigrator.ts';
import { encodeKraTileStream } from '../src/engine/kraEncoder.ts';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine.ts';
import { encodeOraDocument, encodeRgbaToPng } from '../src/engine/oraCodec.ts';
import { decodeProcreateSummaryItemFromNote } from '../src/engine/procreateImporter.ts';

type FixtureRow = Record<string, SqliteValue>;
const PAGE_SIZE = 4096;
const EMPTY = Buffer.alloc(0);
const TRACK_UUID = '10000000000000000000000000000001';

function u32(value: number, littleEndian = false): Buffer {
  const bytes = Buffer.alloc(4);
  if (littleEndian) bytes.writeUInt32LE(value);
  else bytes.writeUInt32BE(value);
  return bytes;
}

function u64(value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

function varint(value: number): Buffer {
  const bytes = [value % 128];
  for (let remaining = Math.floor(value / 128); remaining > 0; remaining = Math.floor(remaining / 128)) {
    bytes.unshift((remaining % 128) | 0x80);
  }
  return Buffer.from(bytes);
}

function sqliteField(value: SqliteValue): [number, Uint8Array] {
  if (value === null) return [0, EMPTY];
  if (typeof value === 'string') {
    const bytes = Buffer.from(value);
    return [13 + 2 * bytes.length, bytes];
  }
  if (value instanceof Uint8Array) return [12 + 2 * value.length, value];
  const bytes = Buffer.alloc(6);
  bytes.writeIntBE(value, 0, 6);
  return [5, bytes];
}

function writeLeaf(page: Buffer, headerOffset: number, rows: SqliteValue[][]) {
  page[headerOffset] = 0x0d;
  page.writeUInt16BE(rows.length, headerOffset + 3);
  let contentStart = PAGE_SIZE;
  for (const [index, row] of rows.entries()) {
    const fields = row.map(sqliteField);
    const types = Buffer.concat(fields.map(([type]) => varint(type)));
    assert.ok(types.length < 127);
    const record = Buffer.concat([varint(types.length + 1), types, ...fields.map(([, bytes]) => bytes)]);
    const cell = Buffer.concat([varint(record.length), varint(index + 1), record]);
    contentStart -= cell.length;
    assert.ok(contentStart >= headerOffset + 8 + rows.length * 2);
    cell.copy(page, contentStart);
    page.writeUInt16BE(contentStart, headerOffset + 8 + index * 2);
  }
  page.writeUInt16BE(contentStart, headerOffset + 5);
}

// Build the fixture from the public SQLite file format so no native DB module is required.
function makeSqlite(tables: Record<string, readonly FixtureRow[]>): Buffer {
  const entries = Object.entries(tables);
  const db = Buffer.alloc((entries.length + 1) * PAGE_SIZE);
  db.write('SQLite format 3\0');
  db.writeUInt16BE(PAGE_SIZE, 16);
  db.set([1, 1, 0, 64, 32, 32], 18);
  db.writeUInt32BE(1, 24);
  db.writeUInt32BE(entries.length + 1, 28);
  db.writeUInt32BE(1, 40);
  db.writeUInt32BE(4, 44);
  db.writeUInt32BE(1, 56);
  db.writeUInt32BE(1, 92);
  db.writeUInt32BE(3040000, 96);

  const schema = entries.map(([name, rows], index) => {
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const pageOffset = (index + 1) * PAGE_SIZE;
    writeLeaf(db.subarray(pageOffset, pageOffset + PAGE_SIZE), 0,
      rows.map((row) => columns.map((column) => row[column] ?? null)));
    return ['table', name, name, index + 2, 'CREATE TABLE ' + name + '(' + columns.join(', ') + ')'];
  });
  writeLeaf(db.subarray(0, PAGE_SIZE), 100, schema);
  return db;
}

function externalId(name: string): string {
  return 'extrnlid' + Buffer.from(name).toString('hex').toUpperCase().padEnd(32, '0');
}

function clipChunk(tag: string, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(tag), u64(payload.length), payload]);
}

function makeClip(tables: Record<string, readonly FixtureRow[]>, external: Record<string, Buffer>): Buffer {
  const headOffset = 24;
  const fileId = Buffer.alloc(16, 1);
  let sqliteOffset = headOffset + 16 + 24 + fileId.length;
  const index: FixtureRow[] = [];
  const chunks = Object.entries(external).map(([name, bytes]) => {
    const id = externalId(name);
    const chunk = clipChunk('CHNKExta', Buffer.concat([u64(id.length), Buffer.from(id), u64(bytes.length), bytes]));
    index.push({ ExternalID: id, Offset: sqliteOffset });
    sqliteOffset += chunk.length;
    return chunk;
  });
  const body = Buffer.concat([
    clipChunk('CHNKHead', Buffer.concat([u64(256), u64(sqliteOffset), u64(fileId.length), fileId])),
    ...chunks,
    clipChunk('CHNKSQLi', makeSqlite({ ...tables, ExternalChunk: index })),
    clipChunk('CHNKFoot', EMPTY),
  ]);
  return Buffer.concat([Buffer.from('CSFCHUNK'), u64(headOffset + body.length), u64(headOffset), body]);
}

function clipRasterFixture() {
  function section(name: string) {
    return Buffer.concat([u32(name.length), Buffer.from(name, 'utf16le').swap16()]);
  }
  const fields = [64, 64, 1, 1, 33, 1, 4, 4, 0, 0, 0, 0, 256, 0, 256];
  const parameter = Buffer.concat([section('Parameter'), ...fields.map((value) => u32(value))]);
  const init = Buffer.concat([section('InitColor'), Buffer.from([0])]);
  const attribute = Buffer.concat([u32(16), u32(parameter.length), u32(init.length), u32(0), parameter, init]);
  const pixels = Buffer.alloc(256 * 256 * 4);
  pixels.set([30, 60, 100, 255]);
  const compressed = deflateSync(pixels);
  const block = Buffer.concat([
    section('BlockDataBeginChunk'), u32(0), u32(0), u32(0), u32(0), u32(1), u32(0),
    u32(compressed.length, true), compressed,
  ]);
  return { attribute, payload: Buffer.concat([u32(block.length + 4), block]) };
}

function clipCelSchedule(): Buffer {
  const strings = new Map<string, number>();
  const int = (value: number) => u32(value, true);
  const stringRef = (text: string) => {
    if (!strings.has(text)) strings.set(text, strings.size);
    return int(strings.get(text)!);
  };
  function node(name: string, children: readonly Buffer[] = [], type = 'null', value = EMPTY, attrs: string[] = []) {
    return Buffer.concat([
      stringRef(name), stringRef(type), value, int(attrs.length / 2), ...attrs.map(stringRef), int(children.length), ...children,
    ]);
  }
  function float(value: number) {
    const bytes = Buffer.alloc(4);
    bytes.writeFloatLE(value);
    return bytes;
  }
  const curve = node('FCurve', [
    node('Frame', [], 'Single[]', Buffer.concat([int(2), float(0), float(3)])),
    node('Value', [], 'Single[]', Buffer.concat([int(2), float(0), float(1)])),
    node('Tag', [], 'String[]', Buffer.concat([int(2), stringRef('Cel A'), stringRef('Cel B')])),
  ], 'null', EMPTY, ['Type', 'ImageCelName']);
  const root = node('General', [
    node('ActionNodeClip', [
      node('TimeClip', [
        node('Start', [], 'Single', float(0)), node('End', [], 'Single', float(8)), node('Rate', [], 'Single', float(12)),
      ]),
      node('AnimInfo', [curve]),
    ]),
  ]);
  const table = [...strings.keys()].map((text) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)]));
  return Buffer.concat([Buffer.from('cmt 0100binc'), int(0), int(table.length), ...table, root]);
}

function clipFixture(withFallback = false): Buffer {
  const { attribute, payload } = clipRasterFixture();
  const layers: FixtureRow[] = [
    { MainId: 1, LayerName: 'Root', LayerFolder: 1, LayerFirstChildIndex: 2 },
    {
      MainId: 2, LayerName: 'CLIP track', LayerFolder: 17, AnimationFolder: 1, LayerFirstChildIndex: 3,
      LayerUuid: TRACK_UUID, LayerNextIndex: withFallback ? 5 : null,
    },
    {
      MainId: 3, LayerName: 'Cel A', LayerNextIndex: 4, LayerType: 256, LayerRenderMipmap: 1,
      LayerUsePaletteColor: 1, LayerPaletteRed: 0x12000000, LayerPaletteGreen: 0x34000000, LayerPaletteBlue: 0x56000000,
    },
    { MainId: 4, LayerName: 'Cel B', LayerType: 256 },
  ];
  if (withFallback) layers.push(
    { MainId: 5, LayerName: 'Model', LayerNextIndex: 6, LayerType: 4096, LayerRenderMipmap: 1 },
    { MainId: 6, LayerName: 'Text cache', LayerNextIndex: 7, LayerType: 8, LayerRenderMipmap: 1 },
    { MainId: 7, LayerName: 'Model without cache', LayerType: 4096 },
  );
  return makeClip({
    Canvas: [{ CanvasWidth: 64, CanvasHeight: 64, CanvasRootFolder: 1 }],
    Layer: layers,
    Mipmap: [{ MainId: 1, BaseMipmapInfo: 1 }],
    MipmapInfo: [{ MainId: 1, ThisScale: 100, Offscreen: 1 }],
    Offscreen: [{ MainId: 1, Attribute: attribute, BlockData: externalId('pixels') }],
    TimeLine: [{ MainId: 1, FrameRate: 12, StartFrame: 0, EndFrame: 8, FirstTrack: 1 }],
    Track: [{ MainId: 1, ItemId: 1, TrackKind: 2000, LayerUuidWithTrack: TRACK_UUID, TrackActionMixer: externalId('cel-schedule') }],
    ...(withFallback ? { Manager3DOd: [{ LayerId: 5 }, { LayerId: 7 }] } : {}),
  }, { pixels: payload, 'cel-schedule': clipCelSchedule() });
}

function installKraXmlParser(t: TestContext) {
  const require = createRequire(import.meta.url);
  const { DOMParser } = createRequire(require.resolve('pixi.js'))('@xmldom/xmldom') as { DOMParser: typeof globalThis.DOMParser };
  const wrap = (element: Element) => ({
    tagName: element.tagName,
    getAttribute: (name: string) => element.hasAttribute(name) ? element.getAttribute(name) : null,
    children: Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1).map(wrap),
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'DOMParser', original);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
  });
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    value: class {
      parseFromString(source: string, type: DOMParserSupportedType) {
        const image = new DOMParser().parseFromString(source, type).getElementsByTagName('IMAGE')[0];
        return { querySelector: (tag: string) => tag === 'IMAGE' && image ? wrap(image) : null };
      }
    },
  });
}

async function kraFixture(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/x-krita');
  zip.file('maindoc.xml', '<DOC syntaxVersion="2.0">'
    + '<IMAGE name="Image" width="64" height="64" x-res="72" y-res="72" colorspacename="RGBA">'
    + '<layers><layer name="KRA track" nodetype="paintlayer" filename="layer1" x="0" y="0" opacity="255" visible="1"'
    + ' colorlabel="6" keyframes="layer1.keyframes.xml" intimeline="1"/></layers>'
    + '<animation><framerate type="value" value="24"/><range type="timerange" from="0" to="7"/></animation></IMAGE></DOC>');
  zip.file('Image/layers/layer1.keyframes.xml', '<keyframes><channel name="content">'
    + '<keyframe time="1" frame="layer1" color-label="1"/><keyframe time="3" frame="layer1.f1" color-label="2"/>'
    + '<keyframe time="5" frame="layer1" color-label="3"/><keyframe time="7" frame="" color-label="0"/>'
    + '</channel></keyframes>');
  const tileInput = { width: 64, height: 64, pixelSize: 4, defaultPixel: new Uint8Array(4) } as const;
  const cropped = { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1, data: new Uint8ClampedArray([35, 90, 210, 255]) };
  zip.file('Image/layers/layer1', encodeKraTileStream({ ...tileInput, cropped }));
  zip.file('Image/layers/layer1.f1', encodeKraTileStream({ ...tileInput, cropped: null }));
  zip.file('Image/layers/layer1.defaultpixel', tileInput.defaultPixel);
  zip.file('Image/layers/layer1.f1.defaultpixel', tileInput.defaultPixel);
  return zip.generateAsync({ type: 'uint8array' });
}

function source(name: string, bytes: Uint8Array): BatchMigrationSourceItem {
  return { id: name, name, size: bytes.length, readBytes: () => bytes };
}

function unpackResult(result: BatchMigrationFileResult) {
  assert.ok(result.outputBytes);
  return LuminaProjectEngine.unpackProject(result.outputBytes);
}

function batchProcreateArchive(): Buffer {
  // The fixture uses one-byte object references and two-byte offsets.
  const header = Buffer.from('bplist00', 'ascii');
  const objects: Buffer[] = [];
  const add = (bytes: Buffer) => objects.push(bytes) - 1;
  const ascii = (value: string) => add(Buffer.concat([
    value.length < 15 ? Buffer.of(0x50 + value.length) : Buffer.of(0x5f, 0x10, value.length),
    Buffer.from(value, 'ascii'),
  ]));
  const array = (items: number[]) => add(Buffer.of(0xa0 + items.length, ...items));
  const dict = (fields: Record<string, number>) => {
    const keys = Object.keys(fields).map(ascii);
    return add(Buffer.of(0xd0 + keys.length, ...keys, ...Object.values(fields)));
  };
  const archiveObjects = [ascii('$null')];
  const archive = (object: number) => add(Buffer.of(0x80, archiveObjects.push(object) - 1));
  const layerClass = archive(dict({ $classname: ascii('SilicaLayer') }));
  const base = archive(dict({ $class: layerClass, name: ascii('Base'), UUID: ascii('base') }));
  const ink = archive(dict({ $class: layerClass, name: ascii('Ink'), UUID: ascii('ink') }));
  const document = archive(dict({ size: ascii('{64, 64}'), layers: array([ink, base]) }));
  const root = dict({
    $archiver: ascii('NSKeyedArchiver'), $objects: array(archiveObjects), $top: dict({ root: document }),
  });
  const offsets = Buffer.alloc(objects.length * 2);
  let position = header.length;
  objects.forEach((object, index) => {
    offsets.writeUInt16BE(position, index * 2);
    position += object.length;
  });
  const trailer = Buffer.concat([Buffer.of(0, 0, 0, 0, 0, 0, 2, 1), u64(objects.length), u64(root), u64(position)]);
  return Buffer.concat([header, ...objects, offsets, trailer]);
}

async function batchProcreateFixture(thumbnailOnly = false) {
  const zip = new JSZip();
  if (thumbnailOnly) {
    zip.file('QuickLook/Thumbnail.png', await encodeRgbaToPng(Uint8Array.of(40, 200, 80, 128), 1, 1));
  } else {
    zip.file('Document.archive', batchProcreateArchive());
    for (const [name, x, y, rgba] of [
      ['base', 5, 8, [15, 30, 60, 255]],
      ['ink', 15, 20, [200, 80, 40, 128]],
    ] as const) {
      const chunk = new Uint8Array(64 * 64 * 4);
      chunk.set(rgba, ((63 - y) * 64 + x) * 4);
      zip.file(name + '/0~0.chunk', chunk);
    }
  }
  return zip.generateAsync({ type: 'uint8array' });
}

async function assertMigratedRaster(
  project: Awaited<ReturnType<typeof unpackResult>>, name: string, x: number, y: number, pixel: number[],
) {
  const layer = project.layers.find(layer => layer.name === name);
  assert.ok(layer, name);
  const provider = project.layerTileProviders?.[layer.id];
  assert.ok(provider, name);
  const tiles = await provider();
  assert.deepEqual(tiles.map(({ col, row, width, height }) => [col, row, width, height]), [[0, 0, 64, 64]]);
  const [tile] = tiles;
  const expected = new Uint8Array(64 * 64 * 4);
  expected.set(pixel, (y * 64 + x) * 4);
  assert.deepEqual(decompressTileBuffer(tile.data as Uint8Array, tile.compression, expected.length), expected, name);
}

test('mixed batch preserves raster tiles, color labels, and animation while isolating corrupt files', async (t) => {
  installKraXmlParser(t);
  const written: string[] = [];
  const summary = await runBatchProjectMigration({
    items: [
      source('animated.CLIP', clipFixture()),
      source('damaged.clip', Uint8Array.of(1, 2, 3)),
      source('cached.clip', clipFixture(true)),
      source('notes.txt', Uint8Array.of(1)),
      source('animation.kra', await kraFixture()),
    ],
    retainOutputBytes: true,
    writeOutput: async (name, bytes) => {
      assert.ok(bytes.length > 0);
      written.push(name);
      return '/output/' + name;
    },
  });
  const { results, ...counts } = summary;
  assert.deepEqual(counts, { total: 5, succeeded: 2, withFallback: 1, skipped: 1, failed: 1, cancelled: 0, aborted: false });
  assert.deepEqual(results.map(({ status }) => status), ['success', 'failed', 'fallback', 'skipped', 'success']);
  assert.deepEqual(written, ['animated.lumina', 'cached.lumina', 'animation.lumina']);
  assert.ok(results[1].notes[0]);
  assert.equal(results[4].outputPath, '/output/animation.lumina');

  const clip = await unpackResult(results[0]);
  assert.equal(results[0].layerCount, 3);
  assert.equal(clip.layers.length, 3);
  const clipTrack = clip.layers.find(({ name }) => name === 'CLIP track');
  assert.ok(clipTrack);
  assert.deepEqual(clipTrack.meta?.animation, { fps: 12, length: 8 });
  const clipCels = clip.layers.filter(({ parentId }) => parentId === clipTrack.id);
  assert.deepEqual(clipCels.map(({ name, meta }) => [name, meta?.cel?.hold]), [['Cel A', 3], ['Cel B', 5]]);
  assert.equal(clipCels[0].meta?.paletteColor, '#123456');
  const clipTiles = await clip.layerTileProviders?.[clipCels[0].id]?.();
  assert.ok(clipTiles?.length);
  const [{ data, compression, width, height }] = clipTiles;
  assert.deepEqual(Array.from(decompressTileBuffer(data as Uint8Array, compression, width * height * 4).subarray(0, 4)), [100, 60, 30, 255]);

  const cachedResult = results[2];
  assert.deepEqual([cachedResult.converted3dCount, cachedResult.fallbackCount, cachedResult.skippedItemsCount], [1, 1, 1]);
  assert.equal(cachedResult.notes.length, 3);
  const cached = await unpackResult(cachedResult);
  assert.equal(cached.layers.length, 6);
  const model = cached.layers.find(({ name }) => name === 'Model');
  assert.ok(model && (await cached.layerTileProviders?.[model.id]?.())?.length);

  const kra = await unpackResult(results[4]);
  assert.equal(results[4].layerCount, 5);
  assert.equal(kra.layers.length, 5);
  const kraTrack = kra.layers.find(({ name }) => name === 'KRA track');
  assert.ok(kraTrack);
  assert.equal(kraTrack.meta?.paletteColor, '#EF4444');
  assert.deepEqual(kraTrack.meta?.animation, { fps: 24, length: 8 });
  const kraCels = kra.layers.filter(({ parentId }) => parentId === kraTrack.id);
  assert.deepEqual(kraCels.map(({ meta }) => meta?.paletteColor), ['#38BDF8', '#4ADE80', '#FACC15', undefined]);
  assert.deepEqual(kraCels.map(({ meta }) => meta?.cel?.hold), [2, 2, 2, 1]);
  assert.equal(kraCels[0].meta?.cel?.gapBefore, 1);
  assert.equal(kraCels[2].meta?.cel?.ref, kraCels[0].id);
  assert.ok((await kra.layerTileProviders?.[kraCels[0].id]?.())?.length);
});

test('batch output names deduplicate matching basenames across formats and directories', async (t) => {
  installKraXmlParser(t);
  const clip = clipFixture();
  const summary = await runBatchProjectMigration({
    items: [source('cut01.clip', clip), source('cut01.kra', await kraFixture()), source('dir/cut01.clip', clip)],
  });
  assert.equal(summary.succeeded, 3);
  assert.deepEqual(summary.results.map(({ outputName }) => outputName), ['cut01.lumina', 'cut01_2.lumina', 'cut01_3.lumina']);
  assert.ok(summary.results.every(({ outputBytes }) => outputBytes === undefined));
});

test('one batch migrates ORA, layered Procreate and thumbnail-only Procreate to Lumina', async () => {
  const ora = await encodeOraDocument({
    width: 64, height: 64, dpi: 144,
    roots: [
      {
        kind: 'group', name: 'Folder', opacity: 1, visible: true, locked: false, blendMode: 'normal',
        children: [{
          kind: 'paint', name: 'Ink', opacity: 0.5, visible: true, locked: true, blendMode: 'multiply',
          cropped: { left: 7, top: 9, width: 1, height: 1, data: Uint8Array.of(100, 50, 25, 128) },
        }],
      },
      {
        kind: 'paint', name: 'Ground', opacity: 1, visible: true, locked: false, blendMode: 'normal',
        cropped: { left: 11, top: 13, width: 1, height: 1, data: Uint8Array.of(16, 32, 64, 255) },
      },
    ],
  });
  const written: string[] = [];
  const summary = await runBatchProjectMigration({
    items: [
      source('painting.ora', ora),
      source('sketch.procreate', await batchProcreateFixture()),
      source('preview.procreate', await batchProcreateFixture(true)),
    ],
    retainOutputBytes: true,
    writeOutput: async (name, bytes) => {
      assert.ok(bytes.length);
      written.push(name);
    },
  });
  const { results, ...counts } = summary;
  assert.deepEqual(counts, { total: 3, succeeded: 2, withFallback: 1, skipped: 0, failed: 0, cancelled: 0, aborted: false });
  assert.deepEqual(results.map(({ sourceFormat, status, layerCount }) => [sourceFormat, status, layerCount]),
    [['ora', 'success', 3], ['procreate', 'success', 2], ['procreate', 'fallback', 1]]);
  assert.deepEqual(written, ['painting.lumina', 'sketch.lumina', 'preview.lumina']);

  const painting = await unpackResult(results[0]);
  assert.equal(painting.meta.canvas.dpi, 144);
  assert.deepEqual(painting.layers.map(({ name, layerType }) => [name, layerType]),
    [['Ground', 'raster'], ['Folder', 'group'], ['Ink', 'raster']]);
  const [ground, folder, ink] = painting.layers;
  assert.deepEqual([ground.parentId, folder.parentId, ink.parentId], [null, null, folder.id]);
  assert.deepEqual([ink.opacity, ink.isLocked, ink.blendMode], [0.5, true, 'multiply']);
  await assertMigratedRaster(painting, 'Ground', 11, 13, [16, 32, 64, 255]);
  await assertMigratedRaster(painting, 'Ink', 7, 9, [50, 25, 13, 128]);

  const sketch = await unpackResult(results[1]);
  assert.deepEqual(sketch.layers.map(({ name, layerType, parentId, sortOrder }) => [name, layerType, parentId, sortOrder]),
    [['Base', 'raster', null, 10], ['Ink', 'raster', null, 20]]);
  await assertMigratedRaster(sketch, 'Base', 5, 8, [15, 30, 60, 255]);
  await assertMigratedRaster(sketch, 'Ink', 15, 20, [100, 40, 20, 128]);

  const fallback = results[2];
  assert.deepEqual([fallback.fallbackCount, fallback.skippedItemsCount], [1, 2]);
  const prefix = BATCH_MIGRATION_NOTE_PREFIXES.skippedItems;
  const items = fallback.notes.map(note => {
    assert.ok(note.startsWith(prefix));
    return decodeProcreateSummaryItemFromNote(note.slice(prefix.length));
  });
  assert.deepEqual(items, [{ code: 'missing_document_archive' }, { code: 'fallback_thumbnail_layer' }]);
  const preview = await unpackResult(fallback);
  assert.deepEqual(preview.layers.map(({ name, layerType }) => [name, layerType]), [['Thumbnail reference', 'raster']]);
  await assertMigratedRaster(preview, 'Thumbnail reference', 0, 0, [20, 100, 40, 128]);
});

test('progress stays monotonic through packing stages and reaches 100 percent', async () => {
  const progress: BatchMigrationProgress[] = [];
  await runBatchProjectMigration({
    items: [source('first.clip', clipFixture()), source('skip.txt', EMPTY)],
    onProgress: (event) => progress.push(event),
  });
  assert.deepEqual([...new Set(progress.map(({ stage }) => stage))], ['reading', 'unpacking', 'packing', 'writing']);
  assert.equal(progress[0].percent, 0);
  assert.equal(progress.at(-1)?.percent, 100);
  assert.equal(progress.at(-1)?.completed, 2);
  assert.ok(progress.every(({ percent }, index) => index === 0 || percent >= progress[index - 1].percent));
});

test('abort during a read preserves completed output and cancels every unfinished file', async () => {
  const controller = new AbortController();
  const bytes = clipFixture();
  const written: string[] = [];
  const completed: string[] = [];
  const summary = await runBatchProjectMigration({
    items: [
      source('finished.clip', bytes),
      {
        id: 'current', name: 'current.clip', readBytes: async () => {
          controller.abort();
          return bytes;
        },
      },
      { id: 'next', name: 'next.kra', readBytes: () => assert.fail('The cancelled source should not be read') },
    ],
    signal: controller.signal,
    retainOutputBytes: true,
    writeOutput: async (name) => { written.push(name); },
    onFileComplete: ({ status }) => completed.push(status),
  });
  assert.deepEqual(written, ['finished.lumina']);
  assert.deepEqual(completed, ['success', 'cancelled', 'cancelled']);
  assert.equal(summary.aborted, true);
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.cancelled, 2);
  assert.equal((await unpackResult(summary.results[0])).layers.length, 3);
});

test('empty inputs and unsupported extensions are skipped safely', async () => {
  const summary = await runBatchProjectMigration({
    items: [
      source('empty.kra', EMPTY),
      { id: 'unknown', name: 'project.kra.txt', readBytes: () => assert.fail('Unsupported sources should not be read') },
    ],
    writeOutput: async () => assert.fail('Skipped sources should produce no output'),
  });
  assert.equal(summary.skipped, 2);
  assert.deepEqual(summary.results.map(({ status, notes }) => [status, notes]), [
    ['skipped', ['Empty source file']],
    ['skipped', ['Unsupported file format (only .clip / .kra / .ora / .procreate)']],
  ]);
});

test('format detection and name allocation handle mixed case, unsafe characters, and path segments', () => {
  for (const [name, format] of [
    ['folder/drawing.KrA', 'kra'], ['drawing.CLIP', 'clip'],
    ['drawing.OrA', 'ora'], ['drawing.PROCREATE', 'procreate'],
  ]) {
    assert.equal(detectMigratableFormat(name), format);
    assert.equal(isMigratableSourceFileName(name), true);
  }
  for (const name of [undefined, 'clip', 'drawing.psd', 'drawing.lumina', 'drawing.clip.bak', 'drawing.png']) {
    assert.equal(detectMigratableFormat(name), null);
    assert.equal(isMigratableSourceFileName(name), false);
  }
  const names = new Set(['cut___01.lumina', 'cut___01_2.lumina']);
  assert.equal(allocateUniqueLuminaFileName('folder\\Cut:*?01.CLIP', names), 'Cut___01_3.lumina');
  assert.ok(names.has('cut___01_3.lumina'));
});

test('a write error reports failure and later output is still written', async () => {
  const bytes = clipFixture();
  const summary = await runBatchProjectMigration({
    items: [source('bad-write.clip', bytes), source('good-write.clip', bytes)],
    writeOutput: async (name) => {
      if (name === 'bad-write.lumina') throw new Error('write failed');
      return name;
    },
  });
  assert.deepEqual(summary.results.map(({ status }) => status), ['failed', 'success']);
  assert.deepEqual(summary.results[0].notes, ['write failed']);
  assert.equal(summary.results[1].outputPath, 'good-write.lumina');
});
