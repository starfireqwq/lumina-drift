import type { SqliteValue } from '@atelier/shared';

export const CLIP_MAGIC = 'CSFCHUNK';

export interface ClipExternalChunkRef {
  id: string;
  payloadOffset: number;
  payloadLength: number;
}

export interface ClipContainer {
  bytes: Uint8Array;
  fileSize: number;
  sqliteSlice: Uint8Array;
  externalChunks: Map<string, ClipExternalChunkRef>;
  chunkCounts: Record<string, number>;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let value = '';
  for (let i = offset; i < offset + length; i++) value += String.fromCharCode(bytes[i]);
  return value;
}

function readU64BE(view: DataView, offset: number): number {
  return Number(view.getBigUint64(offset, false));
}

export function isClipBuffer(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 24 && ascii(bytes, 0, 8) === CLIP_MAGIC;
}

export function externalIdFromSqliteValue(value: SqliteValue | undefined): string | null {
  if (value instanceof Uint8Array) value = ascii(value, 0, value.byteLength);
  return typeof value === 'string' ? value.replace(/\0+$/, '') || null : null;
}

function readExternalRef(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
): ClipExternalChunkRef | null {
  if (end - start < 16) return null;
  const idLength = readU64BE(view, start);
  const lengthOffset = start + 8 + idLength;
  if (idLength <= 0 || idLength > 512 || lengthOffset + 8 > end) return null;

  const id = ascii(bytes, start + 8, idLength).replace(/\0+$/, '');
  if (!id) return null;
  const payloadOffset = lengthOffset + 8;
  const payloadLength = readU64BE(view, lengthOffset);
  if (payloadLength <= end - payloadOffset) return { id, payloadOffset, payloadLength };
  return { id, payloadOffset: lengthOffset, payloadLength: end - lengthOffset };
}

export function parseClipContainer(bytes: Uint8Array): ClipContainer {
  if (!isClipBuffer(bytes)) throw new Error('不是有效的 .clip 容器檔案。');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fileSize = readU64BE(view, 8);
  const headOffset = readU64BE(view, 16);
  let offset = headOffset >= 16 && headOffset < bytes.byteLength ? headOffset : 24;
  let sqliteSlice: Uint8Array | undefined;
  const externalChunks = new Map<string, ClipExternalChunkRef>();
  const chunkCounts: Record<string, number> = {};

  while (offset + 16 <= bytes.byteLength) {
    const tag = ascii(bytes, offset, 8);
    if (!tag.startsWith('CHNK')) break;

    const size = readU64BE(view, offset + 8);
    const payloadStart = offset + 16;
    const payloadEnd = payloadStart + size;
    if (!Number.isSafeInteger(payloadEnd) || payloadEnd > bytes.byteLength) {
      throw new Error('此 .clip 檔案包含超出檔案範圍的資料區塊。');
    }

    chunkCounts[tag] = (chunkCounts[tag] || 0) + 1;
    if (tag === 'CHNKSQLi') sqliteSlice = bytes.subarray(payloadStart, payloadEnd);
    if (tag === 'CHNKExta') {
      const ref = readExternalRef(bytes, view, payloadStart, payloadEnd);
      if (ref) externalChunks.set(ref.id, ref);
    }
    if (tag === 'CHNKFoot') break;
    offset = payloadEnd;
  }

  if (!sqliteSlice || sqliteSlice.byteLength < 100) {
    throw new Error('此 .clip 檔案缺少有效的 SQLite 資料庫區塊。');
  }
  return { bytes, fileSize, sqliteSlice, externalChunks, chunkCounts };
}

export function readClipExternalChunk(
  container: ClipContainer,
  id: string | null | undefined,
): Uint8Array | null {
  const ref = id ? container.externalChunks.get(id) : undefined;
  return ref ? container.bytes.subarray(ref.payloadOffset, ref.payloadOffset + ref.payloadLength) : null;
}
