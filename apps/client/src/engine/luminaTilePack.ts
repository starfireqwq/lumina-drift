import {
  bytesLEToRgba16,
  classifyTilePixels16,
  filterRgba16SplitSub,
  isLTile16Data,
  isLTile16Kind,
  LTILE_KIND_RAW16,
  LTILE_KIND_SOLID16,
  LTILE_KIND_RGBA16_SPLIT_SUB_DEFLATE,
  classifyTilePixels,
  decompressTileBuffer,
  DEFAULT_TILE_SIZE,
  deflateRawAsync,
  filterGray8Up,
  filterRgbaSub,
  LTILE_KIND_GRAY8_UP_DEFLATE,
  LTILE_KIND_LZ4,
  LTILE_KIND_RAW,
  LTILE_KIND_RGBA_SUB_DEFLATE,
  LTILE_KIND_SOLID,
  type TileData,
} from '@atelier/shared';

const MAGIC = 0x4c49544c; // LTIL, little endian
const VERSION_V1 = 1;
const VERSION_V2 = 2;
const VERSION_V3 = 3;
const VERSION_V4 = 4;
const HEADER_SIZE = 10;
const TILE_HEADER_SIZE = 13;
const TILE_HEADER_SIZE_V3 = 17;

interface EncodedTileEntry {
  col: number;
  row: number;
  width: number;
  height: number;
  kind: number;
  payload: Uint8Array;
}

export class UnsupportedLuminaTileVersionError extends Error {
  readonly version: number;

  constructor(version: number) {
    super(`Unsupported Lumina tile version ${version}. Please update Lumina Drift.`);
    this.name = 'UnsupportedLuminaTileVersionError';
    this.version = version;
  }
}

function validateTileCoords(col: number, row: number, width: number, height: number) {
  if (
    ![col, row, width, height].every(Number.isInteger) ||
    col < -0x80000000 || row < -0x80000000 || col > 0x7fffffff || row > 0x7fffffff ||
    width < 1 || height < 1 || width > DEFAULT_TILE_SIZE || height > DEFAULT_TILE_SIZE
  ) {
    throw new Error('Invalid Lumina layer tile');
  }
}

function serializeTileEntries(entries: readonly EncodedTileEntry[], version: number): Uint8Array {
  const has16 = entries.some(e => isLTile16Kind(e.kind));
  const signed = has16 || entries.some(e => e.col < 0 || e.row < 0 || e.col > 0xffff || e.row > 0xffff);
  const tileHeaderSize = signed ? TILE_HEADER_SIZE_V3 : TILE_HEADER_SIZE;
  let length = HEADER_SIZE;
  for (const e of entries) {
    if (!e.payload.length || e.payload.length > 0xffffffff) {
      throw new Error('Invalid Lumina layer tile');
    }
    length += tileHeaderSize + e.payload.length;
  }
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint16(4, has16 ? VERSION_V4 : signed ? VERSION_V3 : version, true);
  view.setUint32(6, entries.length, true);
  let offset = HEADER_SIZE;
  for (const e of entries) {
    if (signed) {
      view.setInt32(offset, e.col, true);
      view.setInt32(offset + 4, e.row, true);
      offset += 8;
    } else {
      view.setUint16(offset, e.col, true);
      view.setUint16(offset + 2, e.row, true);
      offset += 4;
    }
    view.setUint16(offset, e.width, true);
    view.setUint16(offset + 2, e.height, true);
    view.setUint8(offset + 4, e.kind);
    view.setUint32(offset + 5, e.payload.byteLength, true);
    offset += 9;
    bytes.set(e.payload, offset);
    offset += e.payload.length;
  }
  return bytes;
}

function raw16Bytes(tile: TileData, data: Uint8Array): Uint8Array {
  const length = tile.width * tile.height * 8;
  const raw = tile.compression === 'lz4' ? decompressTileBuffer(data, 'lz4', length) : data;
  if ((tile.compression !== 'lz4' && tile.compression !== 'raw') || raw.length !== length) {
    throw new Error('Invalid raw16 tile');
  }
  return raw;
}

function prepare16(tile: TileData, data: Uint8Array) {
  const { col, row, width, height } = tile;
  const raw = raw16Bytes(tile, data);
  const pixels = bytesLEToRgba16(raw);
  const cls = classifyTilePixels16(pixels);
  if (cls.kind === 'empty') return null;
  const solid = cls.kind === 'solid16';
  const entry = {
    col, row, width, height,
    kind: solid ? LTILE_KIND_SOLID16 : LTILE_KIND_RAW16,
    payload: solid ? raw.subarray(0, 8) : raw,
  };
  return { entry, filtered: solid ? null : filterRgba16SplitSub(pixels) };
}

function compact16(entry: EncodedTileEntry, compressed: Uint8Array | null): EncodedTileEntry {
  return compressed && compressed.length < entry.payload.length
    ? { ...entry, kind: LTILE_KIND_RGBA16_SPLIT_SUB_DEFLATE, payload: compressed }
    : entry;
}

/** Strip the in-memory tag without recompressing the payload. */
function unwrapLTileForDisk(tile: TileData): EncodedTileEntry | null {
  const data = tile.data as Uint8Array;
  if (!(data instanceof Uint8Array) || data.length < 2) throw new Error('Invalid Lumina layer tile');
  const kind = data[0];
  if (isLTile16Data(data)) {
    const payload = data.subarray(1);
    if (kind === LTILE_KIND_SOLID16) {
      if (payload.length !== 8) throw new Error('Invalid solid16 tile');
      if (!payload.some(Boolean)) return null;
    }
    if (kind === LTILE_KIND_RAW16 && payload.length !== tile.width * tile.height * 8) {
      throw new Error('Invalid raw16 tile');
    }
    return { col: tile.col, row: tile.row, width: tile.width, height: tile.height, kind, payload };
  }
  if (tile.bitDepth === 16) throw new Error('Invalid RGBA16 ltile');
  if (kind === LTILE_KIND_SOLID && data.length === 5) {
    // Drop fully transparent solid tile (a === 0, r=g=b=0)
    if (data[1] === 0 && data[2] === 0 && data[3] === 0 && data[4] === 0) return null;
    return { col: tile.col, row: tile.row, width: tile.width, height: tile.height, kind, payload: data.subarray(1, 5) };
  }
  if (kind === LTILE_KIND_GRAY8_UP_DEFLATE && data.length > 3) {
    return { col: tile.col, row: tile.row, width: tile.width, height: tile.height, kind, payload: data.subarray(3) };
  }
  if (kind === LTILE_KIND_RGBA_SUB_DEFLATE && data.length > 1) {
    return { col: tile.col, row: tile.row, width: tile.width, height: tile.height, kind, payload: data.subarray(1) };
  }
  throw new Error('Invalid Lumina layer tile');
}

/**
 * Fast encoder: v1 for raw/lz4, v2 for tagged tiles, v3 for signed coordinates, v4 for RGBA16.
 */
export function encodeLayerTilesBinary(tiles: TileData[]): Uint8Array {
  let hasLtile = false;
  const entries: EncodedTileEntry[] = [];
  for (const tile of tiles) {
    const { col, row, width, height, compression, data } = tile;
    if (!(data instanceof Uint8Array) || !data.length || data.length > 0xffffffff) {
      throw new Error('Invalid Lumina layer tile');
    }
    validateTileCoords(col, row, width, height);
    if (compression === 'ltile') {
      hasLtile = true;
      const entry = unwrapLTileForDisk(tile);
      if (entry) entries.push(entry);
    } else if (tile.bitDepth === 16) {
      entries.push({ col, row, width, height, kind: LTILE_KIND_RAW16, payload: raw16Bytes(tile, data) });
    } else if (compression === 'lz4') {
      entries.push({ col, row, width, height, kind: LTILE_KIND_LZ4, payload: data });
    } else if (compression === 'raw') {
      if (data.length !== width * height * 4) throw new Error('Invalid Lumina layer tile');
      entries.push({ col, row, width, height, kind: LTILE_KIND_RAW, payload: data });
    } else {
      throw new Error('Invalid Lumina layer tile');
    }
  }
  return serializeTileEntries(entries, hasLtile ? VERSION_V2 : VERSION_V1);
}

/**
 * Synchronous v2 compact encoder using a caller-supplied synchronous `deflateRaw`
 * (e.g. Electron main process `zlib.deflateRawSync(buf, { level: 1 })`).
 * Already-`ltile` tiles are copied directly with zero decompression/recompression.
 */
export function encodeLayerTilesBinaryV2Sync(
  tiles: TileData[],
  deflateRaw: (input: Uint8Array) => Uint8Array,
): Uint8Array {
  const scratch = new Uint8Array(DEFAULT_TILE_SIZE * DEFAULT_TILE_SIZE * 4);
  const entries: EncodedTileEntry[] = [];
  for (const tile of tiles) {
    const { col, row, width, height, compression, data } = tile;
    if (!(data instanceof Uint8Array) || !data.length || data.length > 0xffffffff) {
      throw new Error('Invalid Lumina layer tile');
    }
    validateTileCoords(col, row, width, height);
    if (compression === 'ltile') {
      const entry = unwrapLTileForDisk(tile);
      if (entry) entries.push(entry);
      continue;
    }
    if (compression !== 'raw' && compression !== 'lz4') {
      throw new Error('Invalid Lumina layer tile');
    }
    if (tile.bitDepth === 16) {
      const prepared = prepare16(tile, data);
      if (prepared) {
        const { entry, filtered } = prepared;
        entries.push(filtered ? compact16(entry, deflateRaw(filtered)) : entry);
      }
      continue;
    }
    const expectedLen = width * height * 4;
    if (compression === 'raw' && data.length !== expectedLen) {
      throw new Error('Invalid Lumina layer tile');
    }
    const raw = compression === 'lz4'
      ? decompressTileBuffer(data, 'lz4', expectedLen, scratch)
      : data;
    if (raw.length < expectedLen) throw new Error('Invalid Lumina layer tile');
    const view = raw.length === expectedLen ? raw : raw.subarray(0, expectedLen);
    const cls = classifyTilePixels(view);
    if (cls.kind === 'empty') continue;
    if (cls.kind === 'solid') {
      entries.push({
        col, row, width, height,
        kind: LTILE_KIND_SOLID,
        payload: new Uint8Array([cls.r, cls.g, cls.b, cls.a]),
      });
      continue;
    }
    const filtered = cls.kind === 'gray8-opaque'
      ? filterGray8Up(view, width, height)
      : filterRgbaSub(view);
    const compressed = deflateRaw(filtered);
    if (compression === 'lz4' && compressed.byteLength >= data.byteLength) {
      entries.push({ col, row, width, height, kind: LTILE_KIND_LZ4, payload: data });
    } else if (compressed.byteLength >= expectedLen) {
      entries.push({ col, row, width, height, kind: LTILE_KIND_RAW, payload: view.slice() });
    } else {
      entries.push({
        col, row, width, height,
        kind: cls.kind === 'gray8-opaque' ? LTILE_KIND_GRAY8_UP_DEFLATE : LTILE_KIND_RGBA_SUB_DEFLATE,
        payload: compressed,
      });
    }
  }
  return serializeTileEntries(entries, VERSION_V2);
}

/**
 * Async v2 compact encoder for Web / Worker / Android using Chromium native CompressionStream('deflate-raw').
 * Falls back cleanly to keeping LZ4/raw if CompressionStream is unavailable.
 */
export async function encodeLayerTilesBinaryV2Async(tiles: TileData[]): Promise<Uint8Array> {
  const scratch = new Uint8Array(DEFAULT_TILE_SIZE * DEFAULT_TILE_SIZE * 4);
  const entries: EncodedTileEntry[] = [];
  for (const tile of tiles) {
    const { col, row, width, height, compression, data } = tile;
    if (!(data instanceof Uint8Array) || !data.length || data.length > 0xffffffff) {
      throw new Error('Invalid Lumina layer tile');
    }
    validateTileCoords(col, row, width, height);
    if (compression === 'ltile') {
      const entry = unwrapLTileForDisk(tile);
      if (entry) entries.push(entry);
      continue;
    }
    if (compression !== 'raw' && compression !== 'lz4') {
      throw new Error('Invalid Lumina layer tile');
    }
    if (tile.bitDepth === 16) {
      const prepared = prepare16(tile, data);
      if (prepared) {
        const { entry, filtered } = prepared;
        entries.push(filtered ? compact16(entry, await deflateRawAsync(filtered)) : entry);
      }
      continue;
    }
    const expectedLen = width * height * 4;
    if (compression === 'raw' && data.length !== expectedLen) {
      throw new Error('Invalid Lumina layer tile');
    }
    const raw = compression === 'lz4'
      ? decompressTileBuffer(data, 'lz4', expectedLen, scratch)
      : data;
    if (raw.length < expectedLen) throw new Error('Invalid Lumina layer tile');
    const view = raw.length === expectedLen ? raw : raw.subarray(0, expectedLen);
    const cls = classifyTilePixels(view);
    if (cls.kind === 'empty') continue;
    if (cls.kind === 'solid') {
      entries.push({
        col, row, width, height,
        kind: LTILE_KIND_SOLID,
        payload: new Uint8Array([cls.r, cls.g, cls.b, cls.a]),
      });
      continue;
    }
    const filtered = cls.kind === 'gray8-opaque'
      ? filterGray8Up(view, width, height)
      : filterRgbaSub(view);
    const compressed = await deflateRawAsync(filtered);
    if (!compressed || (compression === 'lz4' && compressed.byteLength >= data.byteLength)) {
      entries.push({
        col, row, width, height,
        kind: compression === 'lz4' ? LTILE_KIND_LZ4 : LTILE_KIND_RAW,
        payload: compression === 'lz4' ? data : view.slice(),
      });
    } else if (compressed.byteLength >= expectedLen) {
      entries.push({ col, row, width, height, kind: LTILE_KIND_RAW, payload: view.slice() });
    } else {
      entries.push({
        col, row, width, height,
        kind: cls.kind === 'gray8-opaque' ? LTILE_KIND_GRAY8_UP_DEFLATE : LTILE_KIND_RGBA_SUB_DEFLATE,
        payload: compressed,
      });
    }
  }
  return serializeTileEntries(entries, VERSION_V2);
}

/** Decodes `.ltiles` v1–v4 binary streams into `TileData[]` with zero pixel decompression. */
export function decodeLayerTilesBinary(packed: Uint8Array): TileData[] {
  // Use Uint8Array.slice even when the input is a Node Buffer.
  const bytes = new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_SIZE || view.getUint32(0, true) !== MAGIC) {
    throw new Error('Invalid Lumina layer tile header');
  }
  const version = view.getUint16(4, true);
  if (version > VERSION_V4) throw new UnsupportedLuminaTileVersionError(version);
  const signed = version >= VERSION_V3;
  const tileHeaderSize = signed ? TILE_HEADER_SIZE_V3 : TILE_HEADER_SIZE;
  if (version < VERSION_V1) {
    throw new Error('Invalid Lumina layer tile header');
  }
  const count = view.getUint32(6, true);
  if (count > Math.floor((bytes.length - HEADER_SIZE) / tileHeaderSize)) {
    throw new Error('Truncated Lumina layer tile table');
  }
  const tiles: TileData[] = [];
  let offset = HEADER_SIZE;
  for (let i = 0; i < count; i++) {
    if (offset + tileHeaderSize > bytes.length) throw new Error('Truncated Lumina layer tile');
    const col = signed ? view.getInt32(offset, true) : view.getUint16(offset, true);
    const row = signed ? view.getInt32(offset + 4, true) : view.getUint16(offset + 2, true);
    offset += signed ? 8 : 4;
    const width = view.getUint16(offset, true);
    const height = view.getUint16(offset + 2, true);
    const kind = view.getUint8(offset + 4);
    const byteLength = view.getUint32(offset + 5, true);
    offset += 9;
    if (
      !width || !height || width > DEFAULT_TILE_SIZE || height > DEFAULT_TILE_SIZE ||
      !byteLength || offset + byteLength > bytes.length
    ) {
      throw new Error('Invalid Lumina layer tile payload');
    }

    if (version >= VERSION_V4 && isLTile16Kind(kind)) {
      if (kind === LTILE_KIND_RAW16) {
        if (byteLength !== width * height * 8) throw new Error('Invalid Lumina layer tile payload');
        const data = bytes.slice(offset, offset + byteLength);
        tiles.push({ col, row, width, height, bitDepth: 16, compression: 'raw', byteLength, data });
      } else {
        if (kind === LTILE_KIND_SOLID16 && byteLength !== 8) throw new Error('Invalid Lumina layer tile payload');
        const data = new Uint8Array(1 + byteLength);
        data[0] = kind;
        data.set(bytes.subarray(offset, offset + byteLength), 1);
        tiles.push({ col, row, width, height, bitDepth: 16, compression: 'ltile', byteLength: data.length, data });
      }
    } else if (kind === LTILE_KIND_RAW) {
      if (byteLength !== width * height * 4) throw new Error('Invalid Lumina layer tile payload');
      const data = bytes.slice(offset, offset + byteLength);
      tiles.push({ col, row, width, height, compression: 'raw', byteLength, data });
    } else if (kind === LTILE_KIND_LZ4) {
      const data = bytes.slice(offset, offset + byteLength);
      tiles.push({ col, row, width, height, compression: 'lz4', byteLength, data });
    } else if (version >= VERSION_V2 && kind === LTILE_KIND_SOLID) {
      if (byteLength !== 4) throw new Error('Invalid Lumina layer tile payload');
      const data = new Uint8Array(5);
      data[0] = LTILE_KIND_SOLID;
      data.set(bytes.subarray(offset, offset + 4), 1);
      tiles.push({ col, row, width, height, compression: 'ltile', byteLength: 5, data });
    } else if (version >= VERSION_V2 && kind === LTILE_KIND_GRAY8_UP_DEFLATE) {
      const data = new Uint8Array(3 + byteLength);
      data[0] = LTILE_KIND_GRAY8_UP_DEFLATE;
      data[1] = width & 0xff;
      data[2] = width >>> 8;
      data.set(bytes.subarray(offset, offset + byteLength), 3);
      tiles.push({ col, row, width, height, compression: 'ltile', byteLength: data.byteLength, data });
    } else if (version >= VERSION_V2 && kind === LTILE_KIND_RGBA_SUB_DEFLATE) {
      const data = new Uint8Array(1 + byteLength);
      data[0] = LTILE_KIND_RGBA_SUB_DEFLATE;
      data.set(bytes.subarray(offset, offset + byteLength), 1);
      tiles.push({ col, row, width, height, compression: 'ltile', byteLength: data.byteLength, data });
    } else {
      throw new Error('Invalid Lumina layer tile payload');
    }
    offset += byteLength;
  }
  if (offset !== bytes.length) throw new Error('Unexpected bytes after Lumina layer tiles');
  return tiles;
}
