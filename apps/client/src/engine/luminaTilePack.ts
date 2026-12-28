import {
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
  const needsV3 = entries.some(e => e.col < 0 || e.row < 0 || e.col > 0xffff || e.row > 0xffff);
  const tileHeaderSize = needsV3 ? TILE_HEADER_SIZE_V3 : TILE_HEADER_SIZE;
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
  view.setUint16(4, needsV3 ? VERSION_V3 : version, true);
  view.setUint32(6, entries.length, true);
  let offset = HEADER_SIZE;
  for (const e of entries) {
    if (needsV3) {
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

/** Extracts the raw on-disk `.ltiles` v2 payload directly from an in-memory `ltile` TileData (zero recompression). */
function unwrapLTileForDisk(tile: TileData): EncodedTileEntry | null {
  const data = tile.data as Uint8Array;
  if (!(data instanceof Uint8Array) || data.length < 2) throw new Error('Invalid Lumina layer tile');
  const kind = data[0];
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
 * Synchronous binary encoder. Writes v1 when all tiles are raw/lz4 (preserving exact v1 compatibility),
 * or v2 automatically if any tile is already `ltile`-encoded.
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

/** Decodes both `.ltiles` v1 and v2 binary streams into `TileData[]` with zero pixel decompression. */
export function decodeLayerTilesBinary(packed: Uint8Array): TileData[] {
  // Use Uint8Array.slice even when the input is a Node Buffer.
  const bytes = new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_SIZE || view.getUint32(0, true) !== MAGIC) {
    throw new Error('Invalid Lumina layer tile header');
  }
  const version = view.getUint16(4, true);
  if (version > VERSION_V3) throw new UnsupportedLuminaTileVersionError(version);
  const signed = version === VERSION_V3;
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

    if (kind === LTILE_KIND_RAW) {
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
