import { DEFAULT_TILE_SIZE, type TileData } from '@atelier/shared';

const MAGIC = 0x4c49544c; // LTIL, little endian
const VERSION = 1;
const HEADER_SIZE = 10;
const TILE_HEADER_SIZE = 13;

export function encodeLayerTilesBinary(tiles: TileData[]): Uint8Array {
  let length = HEADER_SIZE;
  for (const { col, row, width, height, compression, data } of tiles) {
    if (!(data instanceof Uint8Array) || (compression !== 'raw' && compression !== 'lz4') ||
        ![col, row, width, height].every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ||
        !width || !height || width > DEFAULT_TILE_SIZE || height > DEFAULT_TILE_SIZE ||
        !data.length || data.length > 0xffffffff ||
        (compression === 'raw' && data.length !== width * height * 4)) {
      throw new Error('Invalid Lumina layer tile');
    }
    length += TILE_HEADER_SIZE + data.length;
  }
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint16(4, VERSION, true);
  view.setUint32(6, tiles.length, true);
  let offset = HEADER_SIZE;
  for (const { col, row, width, height, compression, data: payload } of tiles) {
    const data = payload as Uint8Array;
    view.setUint16(offset, col, true);
    view.setUint16(offset + 2, row, true);
    view.setUint16(offset + 4, width, true);
    view.setUint16(offset + 6, height, true);
    view.setUint8(offset + 8, compression === 'lz4' ? 1 : 0);
    view.setUint32(offset + 9, data.length, true);
    offset += TILE_HEADER_SIZE;
    bytes.set(data, offset);
    offset += data.length;
  }
  return bytes;
}

export function decodeLayerTilesBinary(packed: Uint8Array): TileData[] {
  // Use Uint8Array.slice even when the input is a Node Buffer.
  const bytes = new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_SIZE || view.getUint32(0, true) !== MAGIC || view.getUint16(4, true) !== VERSION) {
    throw new Error('Invalid Lumina layer tile header');
  }
  const count = view.getUint32(6, true);
  if (count > Math.floor((bytes.length - HEADER_SIZE) / TILE_HEADER_SIZE)) {
    throw new Error('Truncated Lumina layer tile table');
  }
  const tiles: TileData[] = [];
  let offset = HEADER_SIZE;
  for (let i = 0; i < count; i++) {
    if (offset + TILE_HEADER_SIZE > bytes.length) throw new Error('Truncated Lumina layer tile');
    const col = view.getUint16(offset, true);
    const row = view.getUint16(offset + 2, true);
    const width = view.getUint16(offset + 4, true);
    const height = view.getUint16(offset + 6, true);
    const kind = view.getUint8(offset + 8);
    const byteLength = view.getUint32(offset + 9, true);
    offset += TILE_HEADER_SIZE;
    if (kind > 1 || !width || !height || width > DEFAULT_TILE_SIZE || height > DEFAULT_TILE_SIZE ||
        !byteLength || offset + byteLength > bytes.length ||
        (kind === 0 && byteLength !== width * height * 4)) {
      throw new Error('Invalid Lumina layer tile payload');
    }
    const data = bytes.slice(offset, offset + byteLength);
    tiles.push({ col, row, width, height, compression: kind === 1 ? 'lz4' : 'raw', byteLength, data });
    offset += byteLength;
  }
  if (offset !== bytes.length) throw new Error('Unexpected bytes after Lumina layer tiles');
  return tiles;
}
