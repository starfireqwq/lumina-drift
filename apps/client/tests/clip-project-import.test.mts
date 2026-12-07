import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import {
  adjustVectorStrokeWidth, connectVectorStrokes, decompressTileBuffer, eraseStrokePartial,
  eraseStrokeToIntersection, hitTestVectorStroke, moveVectorAnchor, pinchVectorStroke, SqliteReader,
  type CanvasModel, type SqliteValue, type TileData,
} from '@atelier/shared';
import {
  externalIdFromSqliteValue, isClipBuffer, parseClipContainer, readClipExternalChunk,
} from '../src/engine/clipContainer.ts';
import { unpackClipProject } from '../src/engine/clipProjectImporter.ts';
import {
  createSolidColorTiles, decodeClipOffscreenToTiles, parseClipOffscreenAttribute, type ClipDecodeTileOptions,
} from '../src/engine/clipTileDecoder.ts';
import {
  decodeClipTimelines, extractCelPlacementsFromCmt, parseClipCmtBinary,
} from '../src/engine/clipTimelineDecoder.ts';
import { crc32 } from '../src/engine/color/iccEmbed.ts';
import { unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine.ts';

const PAGE_SIZE = 4096;
const BLOCK_SIZE = 256;
const BLOCK_PIXELS = BLOCK_SIZE ** 2;
const EMPTY = Buffer.alloc(0);

function u32(value: number, littleEndian = false): Buffer {
  const bytes = Buffer.alloc(4);
  if (littleEndian) bytes.writeUInt32LE(value);
  else bytes.writeUInt32BE(value);
  return bytes;
}

function u64be(value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

// Build the fixture database directly from the public SQLite file format.
// https://www.sqlite.org/fileformat2.html
type FixtureRow = Record<string, SqliteValue>;

function sqliteVarint(value: number): Buffer {
  assert(Number.isSafeInteger(value) && value >= 0);
  const bytes = [value % 128];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
    bytes.unshift((rest % 128) | 0x80);
  }
  return Buffer.from(bytes);
}

function sqliteField(value: SqliteValue): [serialType: number, bytes: Uint8Array] {
  if (value === null) return [0, EMPTY];
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return [13 + 2 * bytes.length, bytes];
  }
  if (value instanceof Uint8Array) return [12 + 2 * value.length, value];
  if (value === 0 || value === 1) return [8 + value, EMPTY];

  if (Number.isInteger(value)) {
    const fitsInt32 = value >= -0x80000000 && value <= 0x7fffffff;
    const bytes = Buffer.alloc(fitsInt32 ? 4 : 6);
    bytes.writeIntBE(value, 0, bytes.length);
    return [fitsInt32 ? 4 : 5, bytes];
  }
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return [7, bytes];
}

function sqliteRecord(values: readonly SqliteValue[]): Buffer {
  const fields = values.map(sqliteField);
  const serialTypes = Buffer.concat(fields.map(([type]) => sqliteVarint(type)));
  const headerSize = 1 + serialTypes.length;
  assert(headerSize < 128, 'fixture only needs single-byte SQLite record header lengths');
  return Buffer.concat([sqliteVarint(headerSize), serialTypes, ...fields.map(([, bytes]) => bytes)]);
}

function writeTableLeaf(page: Buffer, headerOffset: number, rows: ReadonlyArray<readonly SqliteValue[]>): void {
  page[headerOffset] = 0x0d;
  page.writeUInt16BE(rows.length, headerOffset + 3);
  let contentStart = PAGE_SIZE;
  for (const [index, row] of rows.entries()) {
    const payload = sqliteRecord(row);
    assert(payload.length <= PAGE_SIZE - 35, 'fixture does not use overflow pages');
    const cell = Buffer.concat([sqliteVarint(payload.length), sqliteVarint(index + 1), payload]);
    contentStart -= cell.length;
    assert(contentStart >= headerOffset + 8 + rows.length * 2, 'fixture table must fit on one leaf page');
    cell.copy(page, contentStart);
    page.writeUInt16BE(contentStart, headerOffset + 8 + index * 2);
  }
  page.writeUInt16BE(contentStart, headerOffset + 5);
}

function makeSqlite(tables: Record<string, readonly FixtureRow[]>): Buffer {
  const entries = Object.entries(tables);
  const db = Buffer.alloc((entries.length + 1) * PAGE_SIZE);
  db.write('SQLite format 3\0', 0, 'ascii');
  db.writeUInt16BE(PAGE_SIZE, 16);
  db.set([1, 1, 0, 64, 32, 32], 18); // Read/write versions, reserved bytes, payload fractions.
  db.writeUInt32BE(1, 24); // File change counter.
  db.writeUInt32BE(entries.length + 1, 28);
  db.writeUInt32BE(1, 40); // Schema cookie.
  db.writeUInt32BE(4, 44); // Schema format.
  db.writeUInt32BE(1, 56); // UTF-8.
  db.writeUInt32BE(1, 92); // Database size is valid for the file change counter.
  db.writeUInt32BE(3040000, 96);

  const masterRows = entries.map(([name, rows], index) => {
    const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
    assert(columns.length > 0, 'fixture table needs at least one column');
    const pageOffset = (index + 1) * PAGE_SIZE;
    writeTableLeaf(db.subarray(pageOffset, pageOffset + PAGE_SIZE), 0,
      rows.map(row => columns.map(column => row[column] ?? null)));
    return ['table', name, name, index + 2, `CREATE TABLE ${name}(${columns.join(', ')})`];
  });
  writeTableLeaf(db.subarray(0, PAGE_SIZE), 100, masterRows);
  return db;
}

function clipChunk(tag: string, payload: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(tag, 'ascii'), u64be(payload.length), payload]);
}

function externalId(name: string): string {
  const hex = Buffer.from(name, 'ascii').toString('hex').toUpperCase();
  assert(hex.length <= 32);
  return 'extrnlid' + hex.padEnd(32, '0');
}

function makeClip(tables?: Record<string, readonly FixtureRow[]>, external: Record<string, Uint8Array> = {}): Buffer {
  const headOffset = 24;
  // The public format notes describe three u64 fields followed by a 16-byte file identifier.
  // https://github.com/Aodaruma/clipfile-rs/blob/main/docs/format-analysis.md
  const fileId = Buffer.from('f1000000000040008000000000000001', 'hex');
  let sqliteOffset = headOffset + 16 + 24 + fileId.length;
  const index: FixtureRow[] = [];
  const externalChunks = Object.entries(external).map(([name, data]) => {
    const id = externalId(name);
    const idBytes = Buffer.from(id, 'ascii');
    const chunk = clipChunk('CHNKExta', Buffer.concat([u64be(idBytes.length), idBytes, u64be(data.length), data]));
    index.push({ ExternalID: id, Offset: sqliteOffset });
    sqliteOffset += chunk.length;
    return chunk;
  });
  const head = Buffer.concat([u64be(256), u64be(tables ? sqliteOffset : 0), u64be(fileId.length), fileId]);
  const sqlite = tables && makeSqlite(index.length ? { ...tables, ExternalChunk: index } : tables);
  const chunks = [
    clipChunk('CHNKHead', head),
    ...externalChunks,
    ...(sqlite ? [clipChunk('CHNKSQLi', sqlite)] : []),
    clipChunk('CHNKFoot', EMPTY),
  ];
  const bytesAfterHeader = chunks.reduce((length, chunk) => length + chunk.length, 0);
  return Buffer.concat([Buffer.from('CSFCHUNK'), u64be(headOffset + bytesAfterHeader), u64be(headOffset), ...chunks]);
}

function utf16SectionName(name: string): Buffer {
  return Buffer.concat([u32(name.length), Buffer.from(name, 'utf16le').swap16()]);
}

function offscreenAttribute(width: number, height: number, channels = 4, initColor = 0): Buffer {
  const params = [
    width, height, Math.ceil(width / BLOCK_SIZE), Math.ceil(height / BLOCK_SIZE),
    33, 1, channels, channels, 0, 0, 0, 0, BLOCK_SIZE, 0, BLOCK_SIZE,
  ];
  const parameter = Buffer.concat([utf16SectionName('Parameter'), ...params.map(value => u32(value))]);
  const init = Buffer.concat([utf16SectionName('InitColor'), Buffer.from([initColor])]);
  return Buffer.concat([u32(16), u32(parameter.length), u32(init.length), u32(0), parameter, init]);
}

function blockChunk(pixels: Uint8Array, index = 0): Buffer {
  const compressed = deflateSync(pixels);
  const body = Buffer.concat([
    utf16SectionName('BlockDataBeginChunk'),
    u32(index), u32(0), u32(0), u32(0), u32(1), u32(0),
    u32(compressed.length, true), compressed,
  ]);
  return Buffer.concat([u32(body.length + 4), body]);
}

function bgraBlock(x: number, y: number, bgra: readonly number[]): Uint8Array {
  const pixels = new Uint8Array(BLOCK_PIXELS * 4);
  pixels.set(bgra, (y * BLOCK_SIZE + x) * 4);
  return pixels;
}

function pngPreview(): Buffer {
  function chunk(name: string, data: Uint8Array): Buffer {
    const body = Buffer.concat([Buffer.from(name, 'ascii'), data]);
    return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([u32(1), u32(1), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.from([0, 80, 100, 120, 255]))),
    chunk('IEND', EMPTY),
  ]);
}

type CmtPrecision = 'Single' | 'Double';
type CmtNode = {
  name: string;
  attrs?: Record<string, string>;
  children?: readonly CmtNode[];
} & (
  | { type?: undefined }
  | { type: CmtPrecision; value: number }
  | { type: `${CmtPrecision}[]`; value: readonly number[] }
  | { type: 'String[]'; value: readonly string[] }
);

function cmtStringLength(length: number): Buffer {
  const bytes = [];
  for (; length >= 128; length = Math.floor(length / 128)) bytes.push((length % 128) | 0x80);
  return Buffer.from([...bytes, length]);
}

function makeCmt(version: '0100' | '0110', root: CmtNode): Buffer {
  const strings = new Map<string, number>();
  const int = (value: number) => u32(value, true);
  const stringRef = (value: string) => {
    if (!strings.has(value)) strings.set(value, strings.size);
    return int(strings.get(value)!);
  };
  function encodeNumber(value: number, type: CmtPrecision): Buffer {
    const bytes = Buffer.alloc(type === 'Double' ? 8 : 4);
    if (type === 'Double') bytes.writeDoubleLE(value);
    else bytes.writeFloatLE(value);
    return bytes;
  }
  function encodeValue(node: CmtNode): Buffer {
    switch (node.type) {
      case 'Single':
      case 'Double':
        return encodeNumber(node.value, node.type);
      case 'Single[]':
      case 'Double[]': {
        const type = node.type === 'Double[]' ? 'Double' : 'Single';
        return Buffer.concat([int(node.value.length), ...node.value.map(value => encodeNumber(value, type))]);
      }
      case 'String[]':
        return Buffer.concat([int(node.value.length), ...node.value.map(stringRef)]);
      default:
        return EMPTY;
    }
  }
  function encodeNode(node: CmtNode): Buffer {
    const attrs = Object.entries(node.attrs ?? {});
    const children = node.children ?? [];
    return Buffer.concat([
      stringRef(node.name), stringRef(node.type ?? 'null'), encodeValue(node),
      int(attrs.length), ...attrs.flatMap(([key, value]) => [stringRef(key), stringRef(value)]),
      int(children.length), ...children.map(encodeNode),
    ]);
  }

  const body = encodeNode(root);
  const table = [...strings.keys()].map(value => {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([cmtStringLength(bytes.length), bytes]);
  });
  return Buffer.concat([Buffer.from(`cmt ${version}binc`, 'ascii'), int(0), int(table.length), ...table, body]);
}

interface CmtSegment {
  start: number;
  end: number;
  motionStart: number;
  frames: readonly number[];
  values: readonly number[];
}

function celMixer(version: '0100' | '0110', segments: readonly CmtSegment[]): Buffer {
  const type = version === '0100' ? 'Single' : 'Double';
  const valueArray = version === '0100' ? 'Single[]' : 'Double[]';
  const rate = 12;
  function timing(name: string, start: number, end: number): CmtNode {
    return { name, children: [
      { name: 'Start', type, value: start }, { name: 'End', type, value: end },
      { name: 'Rate', type, value: rate },
    ] };
  }
  return makeCmt(version, {
    name: 'General',
    children: segments.map(({ start, end, motionStart, frames, values }) => ({
      name: 'ActionNodeClip',
      children: [
        timing('TimeClip', start, end),
        timing('MotionClip', motionStart, motionStart + end - start),
        { name: 'TimeInfo', children: [{ name: 'Rate', type, value: rate }] },
        { name: 'AnimInfo', children: [{
          name: 'FCurve',
          attrs: { Type: 'ImageCelName' },
          children: [
            { name: 'Frame', type: valueArray, value: frames },
            { name: 'Value', type: valueArray, value: values },
            { name: 'Tag', type: 'String[]', value: ['A', 'B', ''] },
          ],
        }] },
      ],
    })),
  });
}

const MODERN_UUID = '0123456789abcdef0123456789abcdef';
const LEGACY_UUID = '10000000000000000000000000000001';
const BROKEN_UUID = '10000000000000000000000000000002';
const LEGACY_SEGMENT: CmtSegment = {
  start: 6, end: 16, motionStart: 0,
  frames: [0, 3, 5, 7, 8], values: [0, 1, 99, 0, 2],
};
const MODERN_SEGMENT: CmtSegment = {
  start: 18, end: 23, motionStart: 10,
  frames: [8, 12, 14, 16], values: [1, 0, 1, 0],
};
const LEGACY_PLACEMENTS = [
  { startFrame: 2, hold: 3, celName: 'A' },
  { startFrame: 5, hold: 2, celName: 'B' },
  { startFrame: 7, hold: 2, celName: null },
  { startFrame: 9, hold: 1, celName: 'A' },
  { startFrame: 10, hold: 2, celName: null },
];
const MODERN_PLACEMENTS = [
  ...LEGACY_PLACEMENTS.slice(0, 4),
  { startFrame: 10, hold: 4, celName: null },
  { startFrame: 14, hold: 2, celName: 'B', clipBreak: true },
  { startFrame: 16, hold: 2, celName: 'A' },
  { startFrame: 18, hold: 1, celName: 'B' },
];

function timelineFixture() {
  const uuid3d = '30000000000000000000000000000001';
  const otherUuid3d = '30000000000000000000000000000002';
  const uuidAudio = '40000000000000000000000000000001';
  const legacy = celMixer('0100', [LEGACY_SEGMENT]);
  const modern = celMixer('0110', [LEGACY_SEGMENT, MODERN_SEGMENT]);
  const compressedModern = deflateSync(modern);
  const tables: Record<string, FixtureRow[]> = {
    TimeLine: [
      { MainId: 1, TimeLineName: 'Synthetic timeline', FrameRate: 12, StartFrame: 4, EndFrame: 24, FirstTrack: 1 },
      { MainId: 2, TimeLineName: 'Secondary', FrameRate: 30, StartFrame: 0, EndFrame: 30, FirstTrack: 9 },
    ],
    Track: [
      {
        MainId: 1, ItemId: 1, TrackNextIndex: 2, TrackKind: 2000,
        LayerUuidWithTrack: BROKEN_UUID, TrackActionMixer: externalId('broken'),
      },
      {
        MainId: 2, ItemId: 1, TrackNextIndex: 3, TrackKind: 2000,
        LayerUuidWithTrack: Buffer.from(MODERN_UUID, 'hex'),
        TrackActionMixer2: externalId('modern'), TrackActionMixer: externalId('legacy'),
      },
      {
        MainId: 3, ItemId: 1, TrackKind: 2000, LayerUuidWithTrack: LEGACY_UUID,
        TrackActionMixer2: externalId('broken'), TrackActionMixer: Buffer.from(externalId('legacy') + '\0', 'ascii'),
      },
      { MainId: 4, ItemId: 1, TrackKind: 3000, LayerUuidWithTrack: uuid3d },
      { MainId: 5, ItemId: 1, TrackKind: 3104, LayerUuidWithTrack: uuid3d },
      { MainId: 6, ItemId: 1, TrackKind: 3106, LayerUuidWithTrack: otherUuid3d },
      { MainId: 7, ItemId: 1, TrackKind: 4000, LayerUuidWithTrack: uuidAudio },
      { MainId: 8, ItemId: 1, TrackKind: 4000, LayerUuidWithTrack: uuidAudio },
      { MainId: 9, ItemId: 2, TrackKind: 4000, LayerUuidWithTrack: '40000000000000000000000000000002' },
    ],
  };
  const external = {
    legacy: deflateSync(legacy),
    modern: Buffer.concat([u32(compressedModern.length, true), compressedModern]),
    broken: legacy.subarray(0, 22),
  };
  return { tables, external };
}

const CANVAS_WIDTH = 300;
const CANVAS_HEIGHT = 260;
const PAINT_NAME = 'Paint';
const FULL_3D_NAME = '3D full cache';
const LOWER_3D_NAME = '3D mipmap cache';
const MISSING_3D_NAME = '3D thumbnail only';

function projectFixture() {
  const preview = pngPreview();
  const timeline = timelineFixture();
  const mask = new Uint8Array(BLOCK_PIXELS);
  mask.fill(255);
  mask[0] = 37;
  const atlas = new Uint8Array(BLOCK_PIXELS * 4);
  let top = 0;
  for (const size of [64, 48, 32]) {
    for (let y = top; y < top + size; y++) {
      for (let x = 0; x < size; x++) atlas.set([20, 40, size * 3, 255], (y * BLOCK_SIZE + x) * 4);
    }
    top += size;
  }

  const layers: FixtureRow[] = [
    { MainId: 1, LayerName: 'Root', LayerFolder: 1, LayerFirstChildIndex: 2 },
    {
      MainId: 2, LayerName: 'Paper', LayerNextIndex: 3, LayerType: 1584,
      DrawColorMainRed: 0xf40000aa, DrawColorMainGreen: 0xe20000bb, DrawColorMainBlue: 0xc00000cc,
    },
    { MainId: 3, LayerName: 'Group', LayerNextIndex: 4, LayerFolder: 1, LayerFirstChildIndex: 9 },
    {
      MainId: 4, LayerName: 'Animation', LayerNextIndex: 5, LayerFolder: 17, AnimationFolder: 1,
      LayerFirstChildIndex: 12, LayerUuid: '01234567-89ab-cdef-0123-456789abcdef',
    },
    {
      MainId: 5, LayerName: PAINT_NAME, LayerNextIndex: 6, LayerType: 256, LayerComposite: 2,
      LayerOpacity: 160, LayerVisibility: 4, LayerClip: 1, LayerLock: 17,
      LayerUsePaletteColor: 1, LayerPaletteRed: 0xd6000001, LayerPaletteGreen: 0x34000002, LayerPaletteBlue: 0x87000003,
      DrawColorEnable: 1, DrawColorMainRed: 0x11000000, DrawColorMainGreen: 0xaa000000, DrawColorMainBlue: 0x44000000,
      DrawColorSubRed: 0xef000000, DrawColorSubGreen: 0x20000000, DrawColorSubBlue: 0x95000000,
      LayerRenderMipmap: 100, LayerOffsetX: 3, LayerOffsetY: 5, LayerRenderOffscrOffsetX: 4, LayerRenderOffscrOffsetY: 6,
      LayerLayerMaskMipmap: 200, LayerMaskOffsetX: 1, LayerMaskOffsetY: 1, LayerMaskOffscrOffsetX: 2, LayerMaskOffscrOffsetY: 3,
    },
    {
      MainId: 6, LayerName: FULL_3D_NAME, LayerNextIndex: 7, LayerType: 4096, LayerComposite: 7, LayerRenderMipmap: 300,
    },
    { MainId: 7, LayerName: LOWER_3D_NAME, LayerNextIndex: 8, LayerType: 4096, LayerRenderMipmap: 400 },
    {
      MainId: 8, LayerName: MISSING_3D_NAME, LayerType: 4096, LayerRenderMipmap: 500, LayerRenderThumbnail: 1,
      LayerVisibility: 4, LayerOpacity: 64, LayerUsePaletteColor: 1,
      LayerPaletteRed: 0x9a000000, LayerPaletteGreen: 0xbc000000, LayerPaletteBlue: 0xde000000,
    },
    {
      MainId: 9, LayerName: 'Nested group', LayerNextIndex: 10, LayerFolder: 1, LayerFirstChildIndex: 11, LayerComposite: 12,
    },
    { MainId: 10, LayerName: 'Grouped raster', LayerComposite: 10 },
    { MainId: 11, LayerName: 'Nested raster' },
    { MainId: 12, LayerName: 'A', LayerNextIndex: 13 },
    { MainId: 13, LayerName: 'B' },
  ];
  const tables: Record<string, FixtureRow[]> = {
    Canvas: [{ CanvasWidth: CANVAS_WIDTH, CanvasHeight: CANVAS_HEIGHT, CanvasResolution: 144, CanvasRootFolder: 1 }],
    Layer: layers,
    Mipmap: [
      { MainId: 100, BaseMipmapInfo: 101 }, { MainId: 200, BaseMipmapInfo: 201 }, { MainId: 300, BaseMipmapInfo: 301 },
      { MainId: 400, BaseMipmapInfo: 401 }, { MainId: 500, BaseMipmapInfo: 501 },
    ],
    MipmapInfo: [
      { MainId: 101, ThisScale: 100, Offscreen: 1 },
      { MainId: 201, ThisScale: 100, Offscreen: 2 },
      { MainId: 301, ThisScale: 50, Offscreen: 4, NextIndex: 302 },
      { MainId: 302, ThisScale: 100, Offscreen: 3 },
      { MainId: 401, ThisScale: 100, Offscreen: 6, NextIndex: 402 },
      { MainId: 402, ThisScale: 25, Offscreen: 5, NextIndex: 403 },
      { MainId: 403, ThisScale: 50, Offscreen: 4 },
      { MainId: 501, ThisScale: 100, Offscreen: 6, NextIndex: 502 },
      { MainId: 502, ThisScale: 50, Offscreen: 8 },
    ],
    Offscreen: [
      { MainId: 1, Attribute: offscreenAttribute(64, 64), BlockData: externalId('paint') },
      { MainId: 2, Attribute: offscreenAttribute(16, 16, 1, 255), BlockData: externalId('mask') },
      { MainId: 3, Attribute: offscreenAttribute(CANVAS_WIDTH, CANVAS_HEIGHT), BlockData: externalId('full') },
      { MainId: 4, Attribute: offscreenAttribute(150, 130), BlockData: externalId('half') },
      { MainId: 5, Attribute: offscreenAttribute(75, 65), BlockData: externalId('quarter') },
      { MainId: 6, Attribute: offscreenAttribute(CANVAS_WIDTH, CANVAS_HEIGHT), BlockData: externalId('missing-full') },
      { MainId: 7, Attribute: offscreenAttribute(512, 512), BlockData: externalId('atlas') },
      { MainId: 8, Attribute: offscreenAttribute(150, 130), BlockData: externalId('missing-half') },
    ],
    Manager3DOd: [{ LayerId: 6 }, { LayerId: 7 }, { LayerId: 8 }],
    LayerThumbnail: [{ MainId: 1, ThumbnailOffscreen: 7 }],
    ...timeline.tables,
    CanvasPreview: [{ ImageData: preview }],
  };
  const bytes = makeClip(tables, {
    ...timeline.external,
    paint: blockChunk(bgraBlock(0, 0, [40, 80, 200, 128])),
    mask: blockChunk(mask),
    full: blockChunk(bgraBlock(5, 7, [21, 43, 201, 255])),
    half: blockChunk(bgraBlock(0, 0, [31, 202, 53, 255])),
    quarter: blockChunk(bgraBlock(0, 0, [222, 11, 25, 255])),
    atlas: blockChunk(atlas),
  });
  return { bytes, preview };
}

function tilePixel(tile: TileData | undefined, x: number, y: number): number[] {
  assert(tile && tile.data instanceof Uint8Array, 'expected a binary tile');
  assert(x >= 0 && x < tile.width && y >= 0 && y < tile.height);
  const pixels = decompressTileBuffer(tile.data, tile.compression, tile.width * tile.height * 4);
  const index = (y * tile.width + x) * 4;
  return Array.from(pixels.subarray(index, index + 4));
}

function readAttribute(bytes: Uint8Array) {
  const attr = parseClipOffscreenAttribute(bytes);
  assert(attr, 'expected a valid Offscreen.Attribute');
  return attr;
}

function decodeBlock(
  pixels: Uint8Array,
  channels: number,
  options: Partial<ClipDecodeTileOptions> = {},
): Promise<TileData[]> {
  const attr = readAttribute(offscreenAttribute(BLOCK_SIZE, BLOCK_SIZE, channels));
  return decodeClipOffscreenToTiles(blockChunk(pixels), attr, {
    canvasWidth: BLOCK_SIZE, canvasHeight: BLOCK_SIZE, scale: 1, ...options,
  });
}

test('CLIP magic requires the complete CSFCHUNK header and rejects unrelated bytes', () => {
  const bytes = makeClip();
  assert.equal(isClipBuffer(bytes), true);
  assert.equal(isClipBuffer(bytes.subarray(0, 23)), false);
  const wrongMagic = Buffer.from(bytes);
  wrongMagic[7] = 0;
  assert.equal(isClipBuffer(wrongMagic), false);
  assert.equal(isClipBuffer(Buffer.alloc(24)), false);
  assert.throws(() => parseClipContainer(wrongMagic), /不是有效的 \.clip 容器檔案/);
});

test('CLIP indexes external chunks lazily and returns zero-copy views on a sliced input', () => {
  const raw = makeClip({ Canvas: [{ CanvasWidth: 300 }] }, { render: Buffer.from([3, 5, 7]), mask: Buffer.from([19, 23]) });
  const bytes = Buffer.concat([Buffer.alloc(7), raw, Buffer.alloc(3)]).subarray(7, 7 + raw.length);
  const container = parseClipContainer(bytes);
  const renderId = externalId('render');
  const maskId = externalId('mask');
  assert.strictEqual(container.bytes, bytes);
  assert.equal(container.fileSize, bytes.length);
  assert.deepEqual(container.chunkCounts, { CHNKHead: 1, CHNKExta: 2, CHNKSQLi: 1, CHNKFoot: 1 });
  assert.deepEqual([...container.externalChunks.keys()], [renderId, maskId]);

  assert.strictEqual(container.sqliteSlice.buffer, bytes.buffer);
  const sqliteChunkOffset = container.sqliteSlice.byteOffset - bytes.byteOffset - 16;
  assert.equal(bytes.readBigUInt64BE(48), BigInt(sqliteChunkOffset));
  const db = new SqliteReader(container.sqliteSlice);
  const ref = container.externalChunks.get(renderId);
  assert(ref);
  const record = db.readTable('ExternalChunk').find(row => row.ExternalID === renderId);
  assert.equal(typeof record?.Offset, 'number');
  assert.deepEqual(ref, { id: renderId, payloadOffset: Number(record?.Offset) + 72, payloadLength: 3 });
  const payload = readClipExternalChunk(container, externalIdFromSqliteValue(Buffer.from(renderId + '\0\0')));
  assert(payload);
  assert.strictEqual(payload.buffer, bytes.buffer);
  assert.equal(payload.byteOffset, bytes.byteOffset + ref.payloadOffset);
  assert.deepEqual(Array.from(payload), [3, 5, 7]);
  bytes[ref.payloadOffset + 1] = 11;
  assert.equal(payload[1], 11);
  assert.equal(externalIdFromSqliteValue(maskId + '\0'), maskId);
  assert.deepEqual(Array.from(readClipExternalChunk(container, maskId) ?? []), [19, 23]);
  assert.equal(externalIdFromSqliteValue(Buffer.from([0])), null);
  assert.equal(externalIdFromSqliteValue(123), null);
  assert.equal(readClipExternalChunk(container, 'absent'), null);
  assert.equal(db.readTable('Canvas')[0]?.CanvasWidth, 300);
});

test('CLIP rejects oversized chunk lengths, truncated payloads and missing SQLite chunks', () => {
  const bytes = makeClip({ Canvas: [{ CanvasWidth: 64 }] });
  const malformed = Buffer.from(bytes);
  malformed.writeBigUInt64BE(1n << 63n, 24 + 8);
  assert.throws(() => parseClipContainer(malformed), /超出檔案範圍的資料區塊/);
  // Remove the footer and the last byte of the preceding SQLite payload.
  assert.throws(() => parseClipContainer(bytes.subarray(0, -17)), /超出檔案範圍的資料區塊/);
  assert.throws(() => parseClipContainer(makeClip(undefined, { data: Buffer.from([1]) })), /缺少有效的 SQLite 資料庫區塊/);
});

test('CLIP decodes 327,680-byte planar BGRA and discards white eraser residue at zero alpha', async () => {
  const raw = new Uint8Array(BLOCK_PIXELS * 5);
  raw[0] = 128;
  raw.set([40, 80, 200, 9, 255, 255, 255, 255], BLOCK_PIXELS);
  const tiles = await decodeBlock(raw, 5);
  assert.equal(tiles.length, 1);
  assert.deepEqual(tilePixel(tiles[0], 0, 0), [100, 40, 20, 128]);
  assert.deepEqual(tilePixel(tiles[0], 1, 0), [0, 0, 0, 0]);
});

test('CLIP premultiplies and reorders 262,144-byte interleaved BGRA', async () => {
  const tiles = await decodeBlock(bgraBlock(2, 3, [44, 100, 240, 64]), 4);
  assert.equal(tiles.length, 1);
  assert.deepEqual(tilePixel(tiles[0], 2, 3), [60, 25, 11, 64]);
  assert.deepEqual(tilePixel(tiles[0], 1, 3), [0, 0, 0, 0]);
});

test('CLIP decodes 131,072-byte alpha and grayscale planes', async () => {
  const raw = new Uint8Array(BLOCK_PIXELS * 2);
  raw.set([128, 255, 0]);
  raw.set([180, 42, 211], BLOCK_PIXELS);
  const tiles = await decodeBlock(raw, 2);
  assert.equal(tiles.length, 1);
  assert.deepEqual(tilePixel(tiles[0], 0, 0), [90, 90, 90, 128]);
  assert.deepEqual(tilePixel(tiles[0], 1, 0), [42, 42, 42, 255]);
  assert.deepEqual(tilePixel(tiles[0], 2, 0), [0, 0, 0, 0]);
});

test('CLIP decodes a 65,536-byte mask as opaque coverage on black and white defaults', async () => {
  const raw = new Uint8Array(BLOCK_PIXELS);
  raw.set([73, 255, 0]);
  const black = await decodeBlock(raw, 1, { canvasWidth: 257, isMask: true, maskDefaultColor: 0 });
  assert.deepEqual(black.map(tile => [tile.col, tile.row]), [[0, 0]]);
  assert.deepEqual(tilePixel(black[0], 0, 0), [73, 73, 73, 255]);
  assert.deepEqual(tilePixel(black[0], 1, 0), [255, 255, 255, 255]);
  assert.deepEqual(tilePixel(black[0], 2, 0), [0, 0, 0, 255]);

  const white = await decodeBlock(raw, 1, { canvasWidth: 257, isMask: true, maskDefaultColor: 255 });
  assert.deepEqual(white.map(tile => [tile.col, tile.row]), [[0, 0], [1, 0]]);
  assert.deepEqual(tilePixel(white[0], 0, 0), [73, 73, 73, 255]);
  assert.deepEqual(tilePixel(white[0], 2, 0), [0, 0, 0, 255]);
  assert.deepEqual(tilePixel(white[1], 0, 255), [255, 255, 255, 255]);
});

test('CLIP transforms both offsets and bilinearly samples into the destination tile', async () => {
  const raw = bgraBlock(0, 0, [0, 0, 20, 255]);
  raw.set([40, 40, 60, 255], 4);
  raw.set([60, 100, 140, 255, 100, 160, 180, 255], BLOCK_SIZE * 4);
  const tiles = await decodeClipOffscreenToTiles(blockChunk(raw), readAttribute(offscreenAttribute(16, 16)), {
    canvasWidth: 48, canvasHeight: 48, scale: 0.5, offsetX: 36, offsetY: 38, tileSize: 16,
  });
  assert.deepEqual(tiles.map(tile => [tile.col, tile.row, tile.width, tile.height]), [[1, 1, 16, 16]]);
  assert.deepEqual(tilePixel(tiles[0], 2, 3), [100, 75, 50, 255]);
  assert.deepEqual(tilePixel(tiles[0], 1, 3), [0, 0, 0, 0]);
  assert.deepEqual(tilePixel(tiles[0], 2, 4), [0, 0, 0, 0]);
});

test('CLIP stream block indices select the matching column and row in the offscreen grid', async () => {
  const attr = readAttribute(offscreenAttribute(300, 260));
  const block = blockChunk(bgraBlock(43, 3, [32, 64, 96, 255]), 3);
  const tiles = await decodeClipOffscreenToTiles(block, attr, { canvasWidth: 300, canvasHeight: 260, scale: 1 });
  assert.deepEqual(tiles.map(tile => [tile.col, tile.row, tile.width, tile.height]), [[1, 1, 44, 4]]);
  assert.deepEqual(tilePixel(tiles[0], 43, 3), [96, 64, 32, 255]);
});

test('CLIP solid paper tiles fill each tile through the clipped canvas edges', () => {
  const tiles = createSolidColorTiles(19, 17, 229, 207, 180, 255, 16);
  assert.deepEqual(tiles.map(tile => [tile.col, tile.row, tile.width, tile.height]), [
    [0, 0, 16, 16], [1, 0, 3, 16], [0, 1, 16, 1], [1, 1, 3, 1],
  ]);
  for (const tile of tiles) {
    assert.deepEqual(tilePixel(tile, 0, 0), [229, 207, 180, 255]);
    assert.deepEqual(tilePixel(tile, tile.width - 1, tile.height - 1), [229, 207, 180, 255]);
  }
});

test('CMT 0100 reads Single arrays, leading space, holds, invalid indices, empty tags and repeated cels', async () => {
  const bytes = celMixer('0100', [LEGACY_SEGMENT]);
  const root = await parseClipCmtBinary(bytes);
  assert(root);
  const curve = root.children[0]?.children.find(node => node.name === 'AnimInfo')?.children[0];
  assert.deepEqual(curve?.children.map(node => [node.name, node.type, node.value]), [
    ['Frame', 'Single[]', LEGACY_SEGMENT.frames],
    ['Value', 'Single[]', LEGACY_SEGMENT.values],
    ['Tag', 'String[]', ['A', 'B', '']],
  ]);
  assert.deepEqual(extractCelPlacementsFromCmt(root, 12, 4, 20), {
    placements: LEGACY_PLACEMENTS, clipCount: 1, endFrame: 12,
  });
});

test('CMT 0110 reads Double arrays and preserves the clip boundary after MotionClip trimming', async () => {
  const bytes = celMixer('0110', [MODERN_SEGMENT, LEGACY_SEGMENT]);
  const root = await parseClipCmtBinary(bytes);
  assert(root);
  const curve = root.children[0]?.children.find(node => node.name === 'AnimInfo')?.children[0];
  assert.deepEqual(curve?.children.map(node => [node.name, node.type, node.value]), [
    ['Frame', 'Double[]', MODERN_SEGMENT.frames],
    ['Value', 'Double[]', MODERN_SEGMENT.values],
    ['Tag', 'String[]', ['A', 'B', '']],
  ]);
  assert.deepEqual(extractCelPlacementsFromCmt(root, 12, 4, 20), {
    placements: MODERN_PLACEMENTS, clipCount: 2, endFrame: 19,
  });
});

test('CLIP timeline prefers Mixer2, falls back to Mixer, skips corrupt tracks and deduplicates unsupported tracks', async () => {
  const { tables, external } = timelineFixture();
  const container = parseClipContainer(makeClip(tables, external));
  const db = new SqliteReader(container.sqliteSlice);
  const result = await decodeClipTimelines(db, container);
  assert.deepEqual(
    [result.hasTimeline, result.name, result.fps, result.startFrame, result.endFrame, result.length],
    [true, 'Synthetic timeline', 12, 4, 24, 20],
  );
  assert.equal(result.extraTimelineCount, 1);
  assert.deepEqual([...result.tracksByLayerUuid.keys()], [MODERN_UUID, LEGACY_UUID]);
  assert.deepEqual(result.tracksByLayerUuid.get(MODERN_UUID), {
    layerUuidHex: MODERN_UUID, trackKind: 2000, placements: MODERN_PLACEMENTS, clipCount: 2, endFrame: 19,
  });
  assert.deepEqual(result.tracksByLayerUuid.get(LEGACY_UUID), {
    layerUuidHex: LEGACY_UUID, trackKind: 2000, placements: LEGACY_PLACEMENTS, clipCount: 1, endFrame: 12,
  });
  assert.deepEqual(result.skippedTracks, ['3D 軌道（2）', '音訊軌道（1）']);
});

type ImportedProject = Awaited<ReturnType<typeof unpackSupportedProject>>['project'];

async function importProject(bytes = projectFixture().bytes): Promise<ImportedProject> {
  const { format, project } = await unpackSupportedProject(bytes, 'demo.clip', 'C:\\synthetic\\demo.clip');
  assert.equal(format, 'clip');
  return project;
}

function layerNamed(project: ImportedProject, name: string) {
  const layer = project.layers.find(candidate => candidate.name === name);
  assert(layer, `expected imported layer "${name}"`);
  return layer;
}

async function layerTiles(project: ImportedProject, layerId: string): Promise<TileData[]> {
  const decode = project.layerTileProviders?.[layerId];
  assert(decode, `expected a tile provider for layer ${layerId}`);
  return decode();
}

test('unpackSupportedProject opens synthetic CLIP by filename and by magic without an extension', async () => {
  const { bytes, preview } = projectFixture();
  const container = parseClipContainer(bytes);
  assert.deepEqual(new SqliteReader(container.sqliteSlice).getTableNames(), [
    'Canvas', 'Layer', 'Mipmap', 'MipmapInfo', 'Offscreen', 'Manager3DOd', 'LayerThumbnail',
    'TimeLine', 'Track', 'CanvasPreview', 'ExternalChunk',
  ]);
  const project = await importProject(bytes);
  const { width, height, dpi, title } = project.meta.canvas;
  assert.deepEqual({ width, height, dpi, title }, { width: 300, height: 260, dpi: 144, title: 'demo' });
  assert.equal(project.filePath, undefined);
  assert.equal(project.previewDataUrl, `data:image/png;base64,${preview.toString('base64')}`);

  const magicOnly = await unpackSupportedProject(bytes, 'demo');
  assert.equal(magicOnly.format, 'clip');
  assert.equal(magicOnly.project.meta.canvas.title, 'demo');
  assert.equal(magicOnly.project.meta.layerCount, project.layers.length);
});

test('CLIP restores bottom-to-top layer order, nested folders, and full-canvas paper color', async () => {
  const project = await importProject();
  assert.deepEqual(project.layers.map(layer => layer.name), [
    'Paper', 'Nested raster', 'Nested group', 'Grouped raster', 'Group',
    'A', 'B', '空白格', 'A', '空白格', 'B', 'A', 'B', 'Animation',
    PAINT_NAME, '圖層蒙版', FULL_3D_NAME, LOWER_3D_NAME, MISSING_3D_NAME,
  ]);
  assert.deepEqual(project.layers.map(layer => layer.sortOrder), project.layers.map((_, index) => 10 * (index + 1)));
  const group = layerNamed(project, 'Group');
  const nestedGroup = layerNamed(project, 'Nested group');
  const nestedRaster = layerNamed(project, 'Nested raster');
  assert.equal(group.layerType, 'group');
  assert.equal(group.parentId, null);
  assert.equal(nestedGroup.layerType, 'group');
  assert.equal(nestedGroup.parentId, group.id);
  assert.equal(nestedRaster.layerType, 'raster');
  assert.equal(nestedRaster.parentId, nestedGroup.id);
  assert.equal(layerNamed(project, 'Grouped raster').parentId, group.id);

  const paper = layerNamed(project, 'Paper');
  assert.equal(paper.layerType, 'raster');
  assert.equal(project.meta.canvas.bgColor, '#F4E2C0');
  const tiles = await layerTiles(project, paper.id);
  assert.deepEqual(tiles.map(tile => [tile.col, tile.row, tile.width, tile.height]), [
    [0, 0, 256, 256], [1, 0, 44, 256], [0, 1, 256, 4], [1, 1, 44, 4],
  ]);
  assert.deepEqual(tilePixel(tiles[0], 0, 0), [244, 226, 192, 255]);
  assert.deepEqual(tilePixel(tiles[3], 43, 3), [244, 226, 192, 255]);
});

test('CLIP restores raster layer properties, blend modes and attached mask tiles', async () => {
  const project = await importProject();
  const paint = layerNamed(project, PAINT_NAME);
  assert.equal(paint.layerType, 'raster');
  assert.equal(paint.blendMode, 'multiply');
  assert.equal(layerNamed(project, FULL_3D_NAME).blendMode, 'screen');
  assert.equal(layerNamed(project, 'Grouped raster').blendMode, 'add');
  assert.equal(layerNamed(project, 'Nested group').blendMode, 'overlay');
  assert.equal(paint.opacity, 160 / 256);
  assert.equal(paint.isVisible, false);
  assert.equal(paint.clipToBelow, true);
  assert.equal(paint.isLocked, true);
  assert.equal(paint.alphaLocked, true);
  assert.equal(paint.meta?.paletteColor, '#D63487');
  assert.deepEqual(paint.meta?.layerColor, { enabled: true, mainColor: '#11AA44', subColor: '#EF2095' });

  const [paintTile] = await layerTiles(project, paint.id);
  assert.deepEqual(tilePixel(paintTile, 7, 11), [100, 40, 20, 128]);
  assert.deepEqual(tilePixel(paintTile, 6, 11), [0, 0, 0, 0]);
  const mask = layerNamed(project, '圖層蒙版');
  assert.equal(mask.layerType, 'mask');
  assert.equal(mask.parentId, paint.id);
  const tiles = await layerTiles(project, mask.id);
  assert.deepEqual(tilePixel(tiles[0], 3, 4), [37, 37, 37, 255]);
  assert.deepEqual(tilePixel(tiles[0], 2, 4), [255, 255, 255, 255]);
  assert.deepEqual(tilePixel(tiles[3], 43, 3), [255, 255, 255, 255]);
});

test('CLIP renders the 100% 3D cache when available and selects the largest stored mipmap otherwise', async () => {
  const project = await importProject();
  const full = layerNamed(project, FULL_3D_NAME);
  const lower = layerNamed(project, LOWER_3D_NAME);
  assert.equal(full.layerType, 'raster');
  assert.equal(lower.layerType, 'raster');
  const [fullTile] = await layerTiles(project, full.id);
  const [lowerTile] = await layerTiles(project, lower.id);
  assert.deepEqual(tilePixel(fullTile, 5, 7), [201, 43, 21, 255]);
  assert.deepEqual(tilePixel(fullTile, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(tilePixel(lowerTile, 0, 0), [53, 202, 31, 255]);
  assert.deepEqual(tilePixel(lowerTile, 1, 0), [40, 152, 23, 191]);
  assert.deepEqual(project.clipImportSummary?.converted3d, [FULL_3D_NAME, LOWER_3D_NAME]);
});

test('CLIP leaves a thumbnail-only 3D layer blank with its original attributes and a skipped summary', async () => {
  const { bytes } = projectFixture();
  const container = parseClipContainer(bytes);
  const db = new SqliteReader(container.sqliteSlice);
  const thumbnail = db.readTable('LayerThumbnail')[0];
  const offscreen = db.readTable('Offscreen').find(row => row.MainId === thumbnail?.ThumbnailOffscreen);
  assert(offscreen?.Attribute instanceof Uint8Array);
  const atlas = readAttribute(offscreen.Attribute);
  assert.deepEqual([atlas.width, atlas.height], [512, 512]);
  const atlasData = readClipExternalChunk(container, externalIdFromSqliteValue(offscreen.BlockData));
  assert(atlasData);
  const [atlasTile] = await decodeClipOffscreenToTiles(atlasData, atlas, { canvasWidth: 512, canvasHeight: 512, scale: 1 });
  assert.deepEqual(tilePixel(atlasTile, 0, 0), [192, 40, 20, 255]);
  assert.deepEqual(tilePixel(atlasTile, 0, 64), [144, 40, 20, 255]);
  assert.deepEqual(tilePixel(atlasTile, 0, 112), [96, 40, 20, 255]);

  const project = await importProject(bytes);
  const placeholder = layerNamed(project, MISSING_3D_NAME);
  assert.equal(placeholder.layerType, 'raster');
  assert.equal(placeholder.parentId, null);
  assert.equal(placeholder.isVisible, false);
  assert.equal(placeholder.opacity, 0.25);
  assert.equal(placeholder.meta?.paletteColor, '#9ABCDE');
  assert.equal(project.layerTileProviders?.[placeholder.id], undefined);
  assert.equal(project.layerPngDataUrls[placeholder.id], undefined);
  assert.deepEqual(project.clipImportSummary, {
    converted3d: [FULL_3D_NAME, LOWER_3D_NAME],
    rasterizedFallback: [],
    skipped: ['3D 軌道（2）', '音訊軌道（1）', '其他時間軸（1）', `${MISSING_3D_NAME}（3D 圖層無預渲染快取）`],
  });
});

test('CLIP rebuilds animation folder metadata and ordered cel holds, blanks, references and clip breaks', async () => {
  const project = await importProject();
  const folder = layerNamed(project, 'Animation');
  assert.equal(folder.layerType, 'group');
  assert.deepEqual(folder.meta?.animation, { fps: 12, length: 20 });
  const cels = project.layers.filter(layer => layer.parentId === folder.id);
  const [a, b] = cels;
  assert(a && b);
  assert.equal(a.layerType, 'raster');
  assert.equal(b.layerType, 'raster');
  assert.deepEqual(cels.map(layer => [layer.name, layer.meta?.cel]), [
    ['A', { hold: 3, gapBefore: 2 }],
    ['B', { hold: 2 }],
    ['空白格', { hold: 2, ref: '' }],
    ['A', { hold: 1, ref: a.id }],
    ['空白格', { hold: 4, ref: '' }],
    ['B', { hold: 2, clipBreak: true, ref: b.id }],
    ['A', { hold: 2, ref: a.id }],
    ['B', { hold: 1, ref: b.id }],
  ]);
});

interface VectorFixturePoint {
  x: number;
  y: number;
  pointFlags?: number;
  pressure?: number;
  widthScale?: number;
  pointOpacity?: number;
  tangentLen?: number;
  tangentX?: number;
  tangentY?: number;
}

interface VectorFixtureStroke {
  strokeFlags?: number;
  color?: readonly [red: number, green: number, blue: number];
  opacity?: number;
  brushStyleId?: number;
  radius?: number;
  strokeUid?: number;
}

function makeVectorStrokeBinary(points: readonly VectorFixturePoint[], options: VectorFixtureStroke = {}): Buffer {
  const headerSize = 92;
  const pointSize = 88;
  const bytes = Buffer.alloc(headerSize + pointSize * points.length);
  const [red, green, blue] = options.color ?? [0, 0, 0];
  bytes.writeUInt32BE(headerSize, 0x00);
  bytes.writeUInt32BE(headerSize, 0x04);
  bytes.writeUInt32BE(pointSize, 0x08);
  bytes.writeUInt32BE(pointSize, 0x0c);
  bytes.writeUInt32BE(points.length, 0x10);
  bytes.writeUInt32BE(options.strokeFlags ?? 0, 0x14);
  bytes.writeUInt8(red, 0x28);
  bytes.writeUInt8(green, 0x2c);
  bytes.writeUInt8(blue, 0x30);
  bytes.writeDoubleBE(options.opacity ?? 1, 0x40);
  bytes.writeUInt32BE(options.brushStyleId ?? 0, 0x4c);
  bytes.writeDoubleBE(options.radius ?? 2, 0x50);
  bytes.writeUInt32BE(options.strokeUid ?? 0, 0x58);

  for (const [index, point] of points.entries()) {
    const offset = headerSize + index * pointSize;
    bytes.writeDoubleBE(point.x, offset);
    bytes.writeDoubleBE(point.y, offset + 0x08);
    bytes.writeUInt32BE(point.pointFlags ?? 0, offset + 0x20);
    bytes.writeFloatBE(point.pressure ?? 1, offset + 0x24);
    bytes.writeFloatBE(point.widthScale ?? 1, offset + 0x34);
    bytes.writeFloatBE(point.pointOpacity ?? 1, offset + 0x38);
    bytes.writeFloatBE(point.tangentLen ?? 0, offset + 0x40);
    bytes.writeFloatBE(point.tangentX ?? 0, offset + 0x44);
    bytes.writeFloatBE(point.tangentY ?? 0, offset + 0x48);
  }
  return bytes;
}

interface VectorFixtureLayer {
  name: string;
  data: Uint8Array;
  external?: boolean;
  ruler?: boolean;
  cacheScale?: 50 | 100;
  fields?: FixtureRow;
}

function makeVectorClip(
  layers: readonly VectorFixtureLayer[],
  { canvas, brushStyles }: { canvas?: FixtureRow; brushStyles?: FixtureRow[] } = {},
): Buffer {
  const external: Record<string, Uint8Array> = {};
  const tables: Record<string, FixtureRow[]> = {
    Canvas: [{ CanvasWidth: 300, CanvasHeight: 240, CanvasRootFolder: 1, ...canvas }],
    Layer: [{ MainId: 1, LayerName: 'Root', LayerFolder: 1, LayerFirstChildIndex: 2 }],
    VectorObjectList: [],
  };
  if (brushStyles) tables.BrushStyle = brushStyles;

  for (const [index, layer] of layers.entries()) {
    const layerId = index + 2;
    const vectorId = index + 100;
    const externalName = `vector-${layerId}`;
    if (layer.external) external[externalName] = layer.data;
    tables.VectorObjectList.push({
      MainId: vectorId, LayerId: layerId, VectorData: layer.external ? externalId(externalName) : layer.data,
    });
    tables.Layer.push({
      MainId: layerId, LayerName: layer.name, LayerNextIndex: index + 1 < layers.length ? layerId + 1 : 0,
      LayerType: layer.ruler ? 256 : 2,
      ...(layer.ruler ? { RulerVectorIndex: vectorId } : { VectorNormalStrokeIndex: vectorId }),
      ...(layer.cacheScale ? { LayerRenderMipmap: layer.cacheScale } : {}),
      ...layer.fields,
    });
  }

  if (layers.some(layer => layer.cacheScale)) {
    tables.Mipmap = [{ MainId: 100, BaseMipmapInfo: 1 }, { MainId: 50, BaseMipmapInfo: 2 }];
    tables.MipmapInfo = [
      { MainId: 1, ThisScale: 100, Offscreen: 1, NextIndex: 2 },
      { MainId: 2, ThisScale: 25, Offscreen: 2, NextIndex: 3 },
      { MainId: 3, ThisScale: 50, Offscreen: 3 },
    ];
    tables.Offscreen = [
      { MainId: 1, Attribute: offscreenAttribute(300, 240), BlockData: externalId('vector-full') },
      { MainId: 2, Attribute: offscreenAttribute(75, 60), BlockData: externalId('vector-quarter') },
      { MainId: 3, Attribute: offscreenAttribute(150, 120), BlockData: externalId('vector-half') },
    ];
    external['vector-full'] = blockChunk(bgraBlock(0, 0, [25, 50, 200, 255]));
    external['vector-quarter'] = blockChunk(bgraBlock(0, 0, [220, 60, 10, 255]));
    external['vector-half'] = blockChunk(bgraBlock(0, 0, [35, 180, 75, 255]));
  }
  return makeClip(tables, external);
}

function vectorGeometryClip(): Buffer {
  const brushStyleId = 300;
  const curve = makeVectorStrokeBinary([
    { x: 20, y: 30, pointFlags: 2, pressure: 0.25, tangentLen: 6, tangentX: -1 },
    {
      x: 40, y: 30, pointFlags: 2, pressure: 0.5, widthScale: 2, pointOpacity: 0.5,
      tangentLen: 5, tangentX: -3, tangentY: -4,
    },
    { x: 60, y: 30, pointFlags: 1, pressure: 0.75, pointOpacity: 0.5 },
    { x: 80, y: 50, pointFlags: 2, tangentLen: 4, tangentX: -1 },
  ], { brushStyleId, radius: 4, color: [42, 116, 198], opacity: 0.75, strokeUid: 0x24 });
  const closed = makeVectorStrokeBinary([
    { x: 100, y: 20, pointFlags: 1 },
    { x: 140, y: 20, pointFlags: 1, pressure: 0.9995 },
    { x: 120, y: 55, pointFlags: 1 },
  ], { brushStyleId, strokeFlags: 0x0002, radius: 3, strokeUid: 0x25 });
  const ruler = makeVectorStrokeBinary([{ x: 5, y: 5 }, { x: 25, y: 25 }]);
  return makeVectorClip([
    {
      name: 'External curve', external: true, cacheScale: 100,
      data: Buffer.concat([makeVectorStrokeBinary([], { strokeFlags: 0x0002, strokeUid: 0x23 }), curve]),
    },
    { name: 'Inline closed stroke', data: closed },
    { name: 'Raster with ruler', data: ruler, ruler: true },
  ], {
    canvas: { CanvasWidth: 1.27, CanvasHeight: 1.016, CanvasUnit: 1, CanvasResolution: 600 },
    brushStyles: [{ MainId: brushStyleId, SizeEffector: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1]) }],
  });
}

test('CLIP imports external and inline vector geometry, preserves its cache, and excludes ruler data', async () => {
  const project = await unpackClipProject(vectorGeometryClip(), 'vector-geometry.clip');
  const { width, height, dpi } = project.meta.canvas;
  assert.deepEqual({ width, height, dpi }, { width: 300, height: 240, dpi: 600 });

  const curveLayer = layerNamed(project, 'External curve');
  assert.equal(curveLayer.layerType, 'vector');
  const curveStrokes = project.vectorStrokes[curveLayer.id];
  assert.equal(curveStrokes.length, 1, 'the empty record is skipped and decoding continues');
  const [curve] = curveStrokes;
  assert.equal(curve.id, `clip_vec_${curveLayer.id}_0_24`);
  assert.equal(curve.layerId, curveLayer.id);
  assert.equal(curve.color, '#2A74C6');
  assert.equal(curve.opacity, 0.5625);
  assert.equal(curve.baseWidth, 8);
  assert.equal(curve.closed, false);
  assert.deepEqual(curve.anchors, [
    { x: 20, y: 30, pressure: 0.25, width: 2, cp2x: 26, cp2y: 30 },
    { x: 40, y: 30, pressure: 0.5, width: 8, cp1x: 37, cp1y: 26, cp2x: 43, cp2y: 34 },
    { x: 60, y: 30, pressure: 0.75, width: 6 },
    { x: 80, y: 50, pressure: 1, width: 8, cp1x: 76, cp1y: 50 },
  ]);
  assert.deepEqual(curve.bounds, { minX: 17, minY: 20, maxX: 86, maxY: 56 });
  const [curveTile] = await layerTiles(project, curveLayer.id);
  assert.deepEqual(tilePixel(curveTile, 0, 0), [200, 50, 25, 255]);

  const closedLayer = layerNamed(project, 'Inline closed stroke');
  assert.equal(closedLayer.layerType, 'vector');
  const closedStrokes = project.vectorStrokes[closedLayer.id];
  assert.equal(closedStrokes.length, 1);
  const [closed] = closedStrokes;
  assert.equal(closed.closed, true);
  assert.deepEqual(closed.anchors.map(({ x, y }) => [x, y]), [[100, 20], [140, 20], [120, 55], [100, 20]]);
  assert.deepEqual(closed.anchors.at(-1), closed.anchors[0]);
  assert.equal(closed.anchors[1].pressure, Math.fround(0.9995));
  assert.equal(closed.anchors[1].width, 6 * Math.fround(0.9995), 'SizeEffector enables near-full pressure scaling');
  assert.deepEqual(closed.bounds, { minX: 95, minY: 15, maxX: 145, maxY: 60 });

  const raster = layerNamed(project, 'Raster with ruler');
  assert.equal(raster.layerType, 'raster');
  assert.equal(project.vectorStrokes[raster.id], undefined);
  assert.deepEqual(project.clipImportSummary?.rasterizedFallback ?? [], []);
});

test('CLIP vector strokes support node edits, pinching, width changes, joins, and vector erasing', async () => {
  const bytes = makeVectorClip([{
    name: 'Editable strokes', external: true,
    data: Buffer.concat([
      makeVectorStrokeBinary([
        { x: 20, y: 40 }, { x: 60, y: 40, pointFlags: 2, tangentLen: 10, tangentX: 1 }, { x: 100, y: 40 },
      ], { strokeUid: 1 }),
      makeVectorStrokeBinary([{ x: 102, y: 40 }, { x: 140, y: 40 }], { strokeUid: 2 }),
      makeVectorStrokeBinary([{ x: 80, y: 12 }, { x: 80, y: 76 }], { strokeUid: 3 }),
    ]),
  }]);
  const project = await unpackClipProject(bytes, 'vector-editing.clip');
  const vectorLayer = layerNamed(project, 'Editable strokes');
  assert.equal(vectorLayer.layerType, 'vector');
  const [stroke, neighbor, crossing] = project.vectorStrokes[vectorLayer.id];
  assert(stroke && neighbor && crossing);
  const [start, middle, end] = stroke.anchors;

  const moved = moveVectorAnchor(stroke, 1, { x: 64, y: 55 });
  assert.deepEqual(moved.anchors[1], {
    ...middle, x: 64, y: 55, cp1x: 54, cp1y: 55, cp2x: 74, cp2y: 55,
  });
  assert.deepEqual(moved.bounds, { minX: 16, minY: 36, maxX: 104, maxY: 59 });
  const movedHandle = moveVectorAnchor(moved, 1, { x: 52, y: 62 }, 'cp1');
  assert.deepEqual(movedHandle.anchors[1], { ...moved.anchors[1], cp1x: 52, cp1y: 62 });
  assert.equal(movedHandle.bounds.maxY, 66);

  const pinched = pinchVectorStroke(stroke, middle, { x: 0, y: 9 }, 15);
  assert.deepEqual(pinched.anchors[1], { ...middle, y: 49, cp1y: 49, cp2y: 49 });
  assert.deepEqual([pinched.anchors[0], pinched.anchors[2]], [start, end]);
  assert.equal(pinched.bounds.maxY, 53);

  const widened = adjustVectorStrokeWidth(stroke, middle, 15, 3);
  assert.deepEqual(widened.anchors.map(anchor => anchor.width), [4, 7, 4]);
  assert.equal(widened.bounds.maxY, 46);

  const result = connectVectorStrokes([stroke, neighbor], { tolerance: 3 });
  assert(result.joins >= 1);
  assert.deepEqual(result.removedIds, [stroke.id, neighbor.id]);
  assert.equal(result.strokes.length, 1);
  assert.deepEqual(result.strokes[0].anchors.map(({ x, y }) => [x, y]), [[20, 40], [60, 40], [101, 40], [140, 40]]);

  assert.equal(hitTestVectorStroke(stroke, 60, 40, 1), true);
  assert.equal(hitTestVectorStroke(stroke, 60, 60, 1), false);
  const pieces = eraseStrokePartial(stroke, 60, 40, 5);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0].anchors[0].x, start.x);
  assert.equal(pieces[1].anchors.at(-1)?.x, end.x);
  assert(Math.abs((pieces[0].anchors.at(-1)?.x ?? Infinity) - 53) < 1);
  assert(Math.abs(pieces[1].anchors[0].x - 67) < 1);
  assert(pieces.every(piece => !piece.closed && !hitTestVectorStroke(piece, 60, 40, 0)));

  const trimmed = eraseStrokeToIntersection(stroke, [crossing], 30, 40, 2);
  assert.equal(trimmed.length, 1);
  // The eraser cuts at the sample immediately before the crossing.
  const cut = trimmed[0].anchors[0];
  assert(cut.x >= 72 && cut.x <= 80);
  assert(Math.abs(cut.y - 40) < 1e-6);
  assert.equal(trimmed[0].anchors.at(-1)?.x, end.x);
  assert.equal(hitTestVectorStroke(trimmed[0], 30, 40, 2), false);
  assert.equal(hitTestVectorStroke(trimmed[0], 95, 40, 2), true);
});

test('CLIP vector layers and stroke data survive a native Lumina save and reopen', async () => {
  const project = await unpackClipProject(vectorGeometryClip(), 'vector-round-trip.clip');
  const canvas: CanvasModel = {
    ...project.meta.canvas,
    ownerId: 'fixture-owner', accessMode: 'invite', inviteCode: null, roomPassHash: null, latestSeq: 0,
    createdAt: project.meta.createdAt, updatedAt: project.meta.updatedAt,
  };
  const fastAccess = {
    readLayerTiles: async (id: string) => (await project.layerTileProviders?.[id]?.()) ?? [],
    readVectorStrokes: (id: string) => project.vectorStrokes[id],
  };
  const packed = await LuminaProjectEngine.packProject(canvas, project.layers, async () => [], undefined, fastAccess);
  const reopened = await LuminaProjectEngine.unpackProject(packed.uint8);

  for (const name of ['External curve', 'Inline closed stroke']) {
    const vecLayer = layerNamed(project, name);
    assert.equal(layerNamed(reopened, name).layerType, 'vector');
    assert.deepEqual(reopened.vectorStrokes[vecLayer.id], project.vectorStrokes[vecLayer.id]);
  }
});

test('CLIP falls back to the best render cache for unsupported, corrupt, and protected vectors', async () => {
  const points = [{ x: 20, y: 30 }, { x: 60, y: 30 }];
  const supported = makeVectorStrokeBinary(points);
  const truncated = supported.subarray(0, -1);
  const brushCases: { name: string; style: FixtureRow }[] = [
    { name: 'Pattern tip', style: { PatternStyle: 1 } },
    { name: 'Texture', style: { TexturePattern: 1 } },
    { name: 'Watercolor', style: { UseWaterColor: 1 } },
    { name: 'Spray', style: { SprayFlag: 1 } },
    { name: 'Eraser composite mode', style: { CompositeMode: 27 } },
  ];
  const brushStyles = brushCases.map(({ style }, index) => ({ MainId: index + 1, ...style }));
  const unsupportedLayers: VectorFixtureLayer[] = [
    ...brushCases.map(({ name }, index) => ({ name, data: makeVectorStrokeBinary(points, { brushStyleId: index + 1 }) })),
    { name: 'Balloon', fields: { VectorNormalBalloonIndex: 1 }, data: supported },
    { name: 'Vector fill', fields: { VectorNormalFillIndex: 1 }, data: supported },
    { name: 'Truncated vector', data: truncated },
  ];
  const uncached = { name: 'Truncated vector without cache', data: truncated };
  const protectedLayer = { name: 'Protected vector', data: supported };

  for (const cacheScale of [100, 50] as const) {
    const withCache = unsupportedLayers.map(layer => ({ ...layer, cacheScale }));
    const project = await unpackClipProject(makeVectorClip([...withCache, uncached], { brushStyles }));
    const protectedProject = await unpackClipProject(makeVectorClip([{ ...protectedLayer, cacheScale }], {
      canvas: { BrushStyleReadProtect070: 1 },
    }));
    const expectedPixel = cacheScale === 100 ? [200, 50, 25, 255] : [75, 180, 35, 255];

    for (const [imported, fallbackLayers] of [[project, withCache], [protectedProject, [protectedLayer]]] as const) {
      assert.deepEqual(imported.clipImportSummary?.rasterizedFallback, fallbackLayers.map(layer => layer.name));
      for (const { name } of fallbackLayers) {
        const layer = layerNamed(imported, name);
        assert.equal(layer.layerType, 'raster', name);
        assert.equal(imported.vectorStrokes[layer.id], undefined, name);
        const [tile] = await layerTiles(imported, layer.id);
        assert.deepEqual(tilePixel(tile, 0, 0), expectedPixel, name);
      }
    }

    const blank = layerNamed(project, uncached.name);
    assert.equal(blank.layerType, 'raster');
    assert.equal(project.vectorStrokes[blank.id], undefined);
    assert.equal(project.layerTileProviders?.[blank.id], undefined);
    assert.deepEqual(project.clipImportSummary?.skipped, [`${uncached.name}（向量圖層無法解析且無預渲染快取）`]);
  }
});
