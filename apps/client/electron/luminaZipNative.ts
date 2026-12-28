import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const LTIL_MAGIC = 0x4c49544c; // 'LTIL'
const LTIL_V2 = 2;
const LTIL_V3 = 3;
const LTIL_V4 = 4;
const LTIL_HEADER_SIZE = 10;
const LTIL_TILE_HEADER_SIZE = 13;
const LTIL_TILE_HEADER_SIZE_V3 = 17;
const MAX_TILE_SIDE = 256;

const KIND_RAW = 0;
const KIND_LZ4 = 1;
const KIND_SOLID = 2;
const KIND_GRAY8_UP_DEFLATE = 3;
const KIND_RGBA_SUB_DEFLATE = 4;
const KIND_RAW16 = 16;
const KIND_SOLID16 = 17;
const KIND_RGBA16_SPLIT_SUB_DEFLATE = 18;

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

export interface NativeTileInput {
  bitDepth?: 8 | 16;
  col: number;
  row: number;
  width: number;
  height: number;
  compression: 'raw' | 'lz4' | 'ltile';
  data: Uint8Array;
}

export interface NativeLuminaSaveLayer {
  layerId: string;
  tiles: NativeTileInput[];
}

export interface NativeLuminaExtraEntry {
  name: string;
  data: Uint8Array | string;
  compression: 'STORE' | 'DEFLATE';
}

export interface NativeLuminaSaveRequest {
  targetPath: string;
  existingSourcePath?: string;
  mimetype: string;
  previewPngBytes?: Uint8Array;
  hierarchyJson: string;
  vectorsJson: string;
  animationJson: string;
  projectJson: string;
  changedLayers: NativeLuminaSaveLayer[];
  /** Layer IDs whose `.ltiles` entry may be copied byte-for-byte from `existingSourcePath` */
  reuseLayerIds?: string[];
  /** Preserve existing `tiles/layer_<id>.ltiles` only if `existingSourcePath` has this fingerprint */
  expectedSourceFingerprint?: string;
  extraEntries?: NativeLuminaExtraEntry[];
}

export interface NativeLuminaSaveResult {
  saved: boolean;
  needsFullSave?: boolean;
  filePath?: string;
  fingerprint?: string;
  byteLength?: number;
  reusedLayerCount?: number;
}

export interface NativeParsedLumina {
  projectJson: string;
  hierarchyJson: string;
  vectorsJson: string | null;
  animationJson: string | null;
  previewPngBytes: Uint8Array | null;
  layerTileBlobs: Record<string, Uint8Array>;
  layerPngBlobs: Record<string, Uint8Array>;
  historyIndexJson: string | null;
  historyChunks: Record<string, Uint8Array>;
  /** 3D scenes, models and layer attachments, by their name in the file */
  linkedFiles: Record<string, Uint8Array>;
  fingerprint: string;
  byteLength: number;
}

export interface ZipEntryInfo {
  name: string;
  method: number;
  crc32: number;
  compSize: number;
  uncompSize: number;
  localHeaderOffset: number;
  dataOffset: number;
}

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

export function computeCrc32(buf: Uint8Array): number {
  const nativeCrc = (zlib as unknown as { crc32?: (data: Uint8Array, value?: number) => number }).crc32;
  if (typeof nativeCrc === 'function') {
    return nativeCrc(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Fast, bounds-checked LZ4 Frame decompressor (standard 0x184D2204 frame format). */
export function decompressLz4FrameFast(src: Uint8Array, expectedLen: number, dst?: Uint8Array): Uint8Array {
  const out = dst && dst.length >= expectedLen
    ? (dst.length === expectedLen ? dst : dst.subarray(0, expectedLen))
    : new Uint8Array(expectedLen);
  const len = src.length;
  if (len < 7) throw new Error('Truncated LZ4 frame');
  const magic = (src[0] | (src[1] << 8) | (src[2] << 16) | (src[3] << 24)) >>> 0;
  if (magic !== 0x184d2204) throw new Error('Invalid LZ4 frame magic');

  const flg = src[4];
  const hasBlockChecksum = (flg & 0x10) !== 0;
  const hasContentSize = (flg & 0x08) !== 0;
  const hasDictId = (flg & 0x01) !== 0;
  let pos = 6; // magic (4) + FLG (1) + BD (1)
  if (hasContentSize) pos += 8;
  if (hasDictId) pos += 4;
  pos += 1; // header checksum byte

  let outPos = 0;
  while (pos + 4 <= len) {
    const rawSize = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24)) >>> 0;
    pos += 4;
    if (rawSize === 0) break; // EndMark
    const uncompressed = (rawSize & 0x80000000) !== 0;
    const blockSize = rawSize & 0x7fffffff;
    if (pos + blockSize > len) throw new Error('Truncated LZ4 block');
    const blockEnd = pos + blockSize;

    if (uncompressed) {
      if (outPos + blockSize > expectedLen) throw new Error('LZ4 uncompressed block overflow');
      out.set(src.subarray(pos, blockEnd), outPos);
      outPos += blockSize;
      pos = blockEnd;
    } else {
      while (pos < blockEnd) {
        const token = src[pos++];
        let litLen = token >>> 4;
        if (litLen === 15) {
          let extra = 255;
          while (extra === 255 && pos < blockEnd) {
            extra = src[pos++];
            litLen += extra;
          }
        }
        if (pos + litLen > blockEnd || outPos + litLen > expectedLen) {
          throw new Error('LZ4 literal out of bounds');
        }
        out.set(src.subarray(pos, pos + litLen), outPos);
        pos += litLen;
        outPos += litLen;
        if (pos >= blockEnd) break;

        if (pos + 2 > blockEnd) throw new Error('Truncated LZ4 match offset');
        const offset = src[pos] | (src[pos + 1] << 8);
        pos += 2;
        if (offset === 0 || offset > outPos) throw new Error('Invalid LZ4 match offset');

        let matchLen = (token & 0x0f) + 4;
        if ((token & 0x0f) === 15) {
          let extra = 255;
          while (extra === 255 && pos < blockEnd) {
            extra = src[pos++];
            matchLen += extra;
          }
        }
        if (outPos + matchLen > expectedLen) throw new Error('LZ4 match overflow');

        let copyPos = outPos - offset;
        if (offset === 1) {
          out.fill(out[copyPos], outPos, outPos + matchLen);
          outPos += matchLen;
        } else if (offset >= matchLen) {
          out.set(out.subarray(copyPos, copyPos + matchLen), outPos);
          outPos += matchLen;
        } else {
          for (let i = 0; i < matchLen; i++) out[outPos++] = out[copyPos++];
        }
      }
    }
    if (hasBlockChecksum) pos += 4;
  }

  return outPos === out.length ? out : out.subarray(0, outPos);
}

interface EncodedTile {
  col: number;
  row: number;
  width: number;
  height: number;
  kind: number;
  payload: Uint8Array;
}

const SHARED_SCRATCH = new Uint8Array(MAX_TILE_SIDE * MAX_TILE_SIDE * 4);

/** Encodes a layer's tiles into `.ltiles` v2–v4 using native C++ zlib (level 1). Already-`ltile` tiles are zero-recompressed. */
export function encodeLayerTilesV2Native(tiles: readonly NativeTileInput[]): Uint8Array {
  const entries: EncodedTile[] = [];
  for (const tile of tiles) {
    const { col, row, width, height, compression } = tile;
    const data = tile.data instanceof Uint8Array ? tile.data : new Uint8Array(tile.data as ArrayBufferLike);
    if (
      !Number.isInteger(col) || !Number.isInteger(row) || col < -0x80000000 || row < -0x80000000 || col > 0x7fffffff || row > 0x7fffffff ||
      !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width > MAX_TILE_SIDE || height > MAX_TILE_SIDE || !data.length
    ) {
      throw new Error('Invalid Lumina layer tile');
    }

    if (compression === 'ltile') {
      const kind = data[0];
      if (kind === KIND_RAW16 || kind === KIND_SOLID16 || kind === KIND_RGBA16_SPLIT_SUB_DEFLATE) {
        const payload = data.subarray(1);
        if (!payload.length || (kind === KIND_SOLID16 && payload.length !== 8) ||
            (kind === KIND_RAW16 && payload.length !== width * height * 8)) {
          throw new Error('Invalid RGBA16 ltile');
        }
        if (kind === KIND_SOLID16 && !payload.some(Boolean)) continue;
        entries.push({ col, row, width, height, kind, payload });
        continue;
      }
      if (tile.bitDepth === 16) throw new Error('Invalid RGBA16 ltile');
      if (kind === KIND_SOLID && data.length === 5) {
        if (data[1] === 0 && data[2] === 0 && data[3] === 0 && data[4] === 0) continue;
        entries.push({ col, row, width, height, kind, payload: data.subarray(1, 5) });
        continue;
      }
      if (kind === KIND_GRAY8_UP_DEFLATE && data.length > 3) {
        entries.push({ col, row, width, height, kind, payload: data.subarray(3) });
        continue;
      }
      if (kind === KIND_RGBA_SUB_DEFLATE && data.length > 1) {
        entries.push({ col, row, width, height, kind, payload: data.subarray(1) });
        continue;
      }
      throw new Error('Invalid ltile payload');
    }

    if (tile.bitDepth === 16) {
      const length = width * height * 8;
      const raw = compression === 'lz4' ? decompressLz4FrameFast(data, length) : data;
      if (raw.length !== length) throw new Error('Invalid raw16 tile length');
      let i = 8;
      while (i < length && raw[i] === raw[i - 8]) i++;
      if (i === length) {
        const payload = raw.subarray(0, 8);
        if (payload.some(Boolean)) entries.push({ col, row, width, height, kind: KIND_SOLID16, payload });
        continue;
      }
      // Read LE channels directly. Each byte plane has its own four-channel predictor.
      const filtered = new Uint8Array(length);
      const channels = length / 2;
      for (let j = 0; j < channels; j++) {
        const k = j * 2;
        filtered[j] = raw[k + 1] - (j < 4 ? 0 : raw[k - 7]);
        filtered[channels + j] = raw[k] - (j < 4 ? 0 : raw[k - 8]);
      }
      const compressed = zlib.deflateRawSync(filtered, { level: 1 });
      entries.push(compressed.length < length
        ? { col, row, width, height, kind: KIND_RGBA16_SPLIT_SUB_DEFLATE, payload: compressed }
        : { col, row, width, height, kind: KIND_RAW16, payload: raw });
      continue;
    }

    const expectedLen = width * height * 4;
    if (compression === 'raw' && data.length !== expectedLen) {
      throw new Error('Invalid raw tile length');
    }
    const raw = compression === 'lz4'
      ? decompressLz4FrameFast(data, expectedLen, SHARED_SCRATCH)
      : data;
    if (raw.length < expectedLen) throw new Error('Decoded tile too short');

    // Classify pixels in a single pass
    const r0 = raw[0], g0 = raw[1], b0 = raw[2], a0 = raw[3];
    let allZero = true;
    let allSame = true;
    let allGrayOpaque = true;
    for (let i = 0; i < expectedLen; i += 4) {
      const r = raw[i], g = raw[i + 1], b = raw[i + 2], a = raw[i + 3];
      if (a !== 0 || r !== 0 || g !== 0 || b !== 0) allZero = false;
      if (r !== r0 || g !== g0 || b !== b0 || a !== a0) allSame = false;
      if (a !== 255 || r !== g || g !== b) allGrayOpaque = false;
    }
    if (allZero) continue;
    if (allSame) {
      entries.push({ col, row, width, height, kind: KIND_SOLID, payload: new Uint8Array([r0, g0, b0, a0]) });
      continue;
    }

    if (allGrayOpaque) {
      const n = width * height;
      const filtered = new Uint8Array(n);
      for (let x = 0; x < width; x++) filtered[x] = raw[x * 4];
      for (let y = 1; y < height; y++) {
        const base = y * width;
        const prev = base - width;
        for (let x = 0; x < width; x++) {
          filtered[base + x] = (raw[(base + x) * 4] - raw[(prev + x) * 4]) & 0xff;
        }
      }
      const compressed = zlib.deflateRawSync(filtered, { level: 1 });
      if (compression === 'lz4' && compressed.byteLength >= data.byteLength) {
        entries.push({ col, row, width, height, kind: KIND_LZ4, payload: data });
      } else {
        entries.push({
          col, row, width, height,
          kind: KIND_GRAY8_UP_DEFLATE,
          payload: new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
        });
      }
    } else {
      const filtered = new Uint8Array(expectedLen);
      filtered[0] = raw[0]; filtered[1] = raw[1]; filtered[2] = raw[2]; filtered[3] = raw[3];
      for (let i = 4; i < expectedLen; i++) filtered[i] = (raw[i] - raw[i - 4]) & 0xff;
      const compressed = zlib.deflateRawSync(filtered, { level: 1 });
      if (compression === 'lz4' && compressed.byteLength >= data.byteLength) {
        entries.push({ col, row, width, height, kind: KIND_LZ4, payload: data });
      } else if (compressed.byteLength >= expectedLen) {
        entries.push({ col, row, width, height, kind: KIND_RAW, payload: raw.slice(0, expectedLen) });
      } else {
        entries.push({
          col, row, width, height,
          kind: KIND_RGBA_SUB_DEFLATE,
          payload: new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
        });
      }
    }
  }

  const has16 = entries.some(e => e.kind === KIND_RAW16 || e.kind === KIND_SOLID16 || e.kind === KIND_RGBA16_SPLIT_SUB_DEFLATE);
  const signed = has16 || entries.some(e => e.col < 0 || e.row < 0 || e.col > 0xffff || e.row > 0xffff);
  const tileHeaderSize = signed ? LTIL_TILE_HEADER_SIZE_V3 : LTIL_TILE_HEADER_SIZE;
  let totalBytes = LTIL_HEADER_SIZE;
  for (const e of entries) totalBytes += tileHeaderSize + e.payload.byteLength;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, LTIL_MAGIC, true);
  view.setUint16(4, has16 ? LTIL_V4 : signed ? LTIL_V3 : LTIL_V2, true);
  view.setUint32(6, entries.length, true);
  let offset = LTIL_HEADER_SIZE;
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
    out.set(e.payload, offset);
    offset += e.payload.byteLength;
  }
  return out;
}

/** Parses a standard ZIP archive's Central Directory without JSZip overhead. */
export function parseZipCentralDirectory(buf: Buffer): Map<string, ZipEntryInfo> | null {
  const len = buf.length;
  if (len < 22) return null;
  const minEocd = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === len) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) return null;

  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  // ZIP64 sentinel values -> let caller fall back
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
  if (cdOffset + cdSize > len) return null;

  const entries = new Map<string, ZipEntryInfo>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize) return null;
    if (buf.readUInt32LE(pos) !== ZIP_CENTRAL_SIG) return null;
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc32 = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) return null;
    // Encrypted entries are rejected
    if ((flags & 1) !== 0) return null;
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > len) return null;
    if (buf.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_SIG) return null;
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataOffset + compSize > len) return null;

    entries.set(name, { name, method, crc32, compSize, uncompSize, localHeaderOffset, dataOffset });
  }
  return entries;
}

function readZipEntryBuffer(buf: Buffer, entry: ZipEntryInfo, maxUncompBytes = 512 * 1024 * 1024): Buffer {
  if (entry.uncompSize > maxUncompBytes) throw new Error(`ZIP entry too large: ${entry.name}`);
  const slice = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compSize);
  if (entry.method === 0) return slice;
  if (entry.method === 8) {
    return zlib.inflateRawSync(slice, { maxOutputLength: maxUncompBytes });
  }
  throw new Error(`Unsupported ZIP method ${entry.method} for ${entry.name}`);
}

/**
 * Fast native `.lumina` reader using direct ZIP Central Directory parsing + C++ zlib + C++ SHA-256.
 * Returns `null` if the file is not a standard `.lumina` archive (caller falls back to raw buffer).
 */
export async function readLuminaNative(filePath: string): Promise<NativeParsedLumina | null> {
  const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
  // Too big to hand over in one piece: say so before reading it (the page then takes it layer by layer)
  if ((await fs.promises.stat(filePath)).size > MAX_TOTAL_BYTES) return null;
  const buf = await fs.promises.readFile(filePath);
  const entries = parseZipCentralDirectory(buf);
  if (!entries) return null;
  const projectEntry = entries.get('project.json');
  const hierarchyEntry = entries.get('layers/hierarchy.json');
  if (!projectEntry || !hierarchyEntry) return null;

  let totalRead = 0;
  let declared = 0;
  for (const entry of entries.values()) declared += entry.uncompSize;
  if (declared > MAX_TOTAL_BYTES) return null;
  const readBounded = (entry: ZipEntryInfo): Buffer => {
    totalRead += entry.uncompSize;
    if (totalRead > MAX_TOTAL_BYTES) throw new Error('專案檔解壓後超過安全大小上限（512 MB）');
    return readZipEntryBuffer(buf, entry, MAX_TOTAL_BYTES);
  };

  const projectJson = readBounded(projectEntry).toString('utf8');
  const hierarchyJson = readBounded(hierarchyEntry).toString('utf8');
  const vectorsEntry = entries.get('vectors.json');
  const vectorsJson = vectorsEntry ? readBounded(vectorsEntry).toString('utf8') : null;
  const animEntry = entries.get('animation.json');
  const animationJson = animEntry ? readBounded(animEntry).toString('utf8') : null;
  const previewEntry = entries.get('preview.png');
  const previewBuf = previewEntry ? readBounded(previewEntry) : null;
  const tightCopy = (b: Buffer): Uint8Array => {
    const out = new Uint8Array(b.byteLength);
    out.set(b);
    return out;
  };
  const previewPngBytes = previewBuf ? tightCopy(previewBuf) : null;

  const layerTileBlobs: Record<string, Uint8Array> = Object.create(null);
  const layerPngBlobs: Record<string, Uint8Array> = Object.create(null);
  const historyChunks: Record<string, Uint8Array> = Object.create(null);
  const linkedFiles: Record<string, Uint8Array> = Object.create(null);
  let historyIndexJson: string | null = null;

  for (const [name, entry] of entries) {
    if (name.startsWith('tiles/layer_') && name.endsWith('.ltiles')) {
      const layerId = name.slice('tiles/layer_'.length, -'.ltiles'.length);
      layerTileBlobs[layerId] = tightCopy(readBounded(entry));
    } else if (name.startsWith('layers/layer_') && name.endsWith('.png')) {
      const layerId = name.slice('layers/layer_'.length, -'.png'.length);
      layerPngBlobs[layerId] = tightCopy(readBounded(entry));
    } else if (name === 'history/index.json') {
      historyIndexJson = readBounded(entry).toString('utf8');
    } else if (name.startsWith('history/')) {
      historyChunks[name] = tightCopy(readBounded(entry));
    } else if (/^(scene3d|attachments|snapshots)\/./.test(name) && !name.endsWith('/')) {
      linkedFiles[name] = tightCopy(readBounded(entry));
    }
  }

  const fingerprint = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
  return {
    projectJson,
    hierarchyJson,
    vectorsJson,
    animationJson,
    previewPngBytes,
    layerTileBlobs,
    layerPngBlobs,
    historyIndexJson,
    historyChunks,
    linkedFiles,
    fingerprint,
    byteLength: buf.byteLength,
  };
}

interface WrittenCdRecord {
  nameBuf: Buffer;
  method: number;
  crc32: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
  dosTime: number;
  dosDate: number;
}

function getDosTimestamp(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >>> 1);
  return { dosTime, dosDate };
}

/**
 * Atomic streaming ZIP writer for `.lumina` with native C++ zlib and zero-copy unchanged-layer reuse.
 */
export async function writeLuminaZipNative(req: NativeLuminaSaveRequest): Promise<NativeLuminaSaveResult> {
  const reuseIds = req.reuseLayerIds ?? [];
  let sourceBuf: Buffer | null = null;
  let sourceEntries: Map<string, ZipEntryInfo> | null = null;

  if (reuseIds.length > 0) {
    if (!req.existingSourcePath) return { saved: false, needsFullSave: true };
    try {
      sourceBuf = await fs.promises.readFile(req.existingSourcePath);
    } catch {
      return { saved: false, needsFullSave: true };
    }
    if (req.expectedSourceFingerprint) {
      const actualFp = `sha256:${crypto.createHash('sha256').update(sourceBuf).digest('hex')}`;
      if (actualFp !== req.expectedSourceFingerprint) {
        return { saved: false, needsFullSave: true };
      }
    }
    sourceEntries = parseZipCentralDirectory(sourceBuf);
    if (!sourceEntries) return { saved: false, needsFullSave: true };
    const projEntry = sourceEntries.get('project.json');
    if (!projEntry) return { saved: false, needsFullSave: true };
    try {
      const projMeta = JSON.parse(readZipEntryBuffer(sourceBuf, projEntry, 1024 * 1024).toString('utf8'));
      const nextMeta = JSON.parse(req.projectJson);
      if (!['ltiles-v2', 'ltiles-v3', 'ltiles-v4'].includes(projMeta?.pixelEncoding) ||
          (projMeta?.canvas?.colorDepth ?? 8) !== (nextMeta?.canvas?.colorDepth ?? 8)) {
        return { saved: false, needsFullSave: true };
      }
    } catch {
      return { saved: false, needsFullSave: true };
    }
    // Verify every requested reuse layer exists as a valid STORE ltiles v2–v4 entry
    for (const layerId of reuseIds) {
      const entryName = `tiles/layer_${layerId}.ltiles`;
      const info = sourceEntries.get(entryName);
      if (!info || info.method !== 0 || info.compSize < LTIL_HEADER_SIZE) {
        return { saved: false, needsFullSave: true };
      }
      const magic = sourceBuf.readUInt32LE(info.dataOffset);
      const ver = sourceBuf.readUInt16LE(info.dataOffset + 4);
      if (magic !== LTIL_MAGIC || (ver !== LTIL_V2 && ver !== LTIL_V3 && ver !== LTIL_V4)) {
        return { saved: false, needsFullSave: true };
      }
    }
  }

  const tmpPath = `${req.targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const { dosTime, dosDate } = getDosTimestamp();
  const cdRecords: WrittenCdRecord[] = [];
  const sha = crypto.createHash('sha256');
  let offset = 0;
  let handle: fs.promises.FileHandle | null = null;
  const FLUSH_THRESHOLD = 4 * 1024 * 1024;
  let pendingChunks: Buffer[] = [];
  let pendingBytes = 0;

  const flushPending = async () => {
    if (pendingBytes === 0) return;
    const merged = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
    pendingChunks = [];
    pendingBytes = 0;
    let written = 0;
    while (written < merged.byteLength) {
      const res = await handle!.write(merged, written, merged.byteLength - written);
      written += res.bytesWritten;
    }
  };

  const writeChunk = async (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    sha.update(buf);
    offset += buf.byteLength;
    if (buf.byteLength >= FLUSH_THRESHOLD) {
      await flushPending();
      let written = 0;
      while (written < buf.byteLength) {
        const res = await handle!.write(buf, written, buf.byteLength - written);
        written += res.bytesWritten;
      }
      return;
    }
    pendingChunks.push(buf);
    pendingBytes += buf.byteLength;
    if (pendingBytes >= FLUSH_THRESHOLD) {
      await flushPending();
    }
  };

  const writeRawEntry = async (
    name: string,
    payload: Uint8Array,
    method: number,
    crc32: number,
    uncompSize: number,
  ) => {
    const nameBuf = Buffer.from(name, 'utf8');
    const localOffset = offset;
    const hdr = Buffer.allocUnsafe(30);
    hdr.writeUInt32LE(ZIP_LOCAL_SIG, 0);
    hdr.writeUInt16LE(20, 4); // version needed 2.0
    hdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    hdr.writeUInt16LE(method, 8);
    hdr.writeUInt16LE(dosTime, 10);
    hdr.writeUInt16LE(dosDate, 12);
    hdr.writeUInt32LE(crc32 >>> 0, 14);
    hdr.writeUInt32LE(payload.byteLength >>> 0, 18);
    hdr.writeUInt32LE(uncompSize >>> 0, 22);
    hdr.writeUInt16LE(nameBuf.byteLength, 26);
    hdr.writeUInt16LE(0, 28);
    await writeChunk(hdr);
    await writeChunk(nameBuf);
    await writeChunk(payload);
    cdRecords.push({
      nameBuf,
      method,
      crc32: crc32 >>> 0,
      compSize: payload.byteLength >>> 0,
      uncompSize: uncompSize >>> 0,
      localOffset,
      dosTime,
      dosDate,
    });
  };

  const writeEntry = async (name: string, data: Uint8Array | string, compression: 'STORE' | 'DEFLATE') => {
    const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const crc = computeCrc32(raw);
    if (compression === 'DEFLATE') {
      const comp = zlib.deflateRawSync(raw, { level: 6 });
      await writeRawEntry(name, comp, 8, crc, raw.byteLength);
    } else {
      await writeRawEntry(name, raw, 0, crc, raw.byteLength);
    }
  };

  try {
    handle = await fs.promises.open(tmpPath, 'w');

    // 1. mimetype MUST be first entry, stored uncompressed
    await writeEntry('mimetype', req.mimetype, 'STORE');

    // 2. preview.png
    if (req.previewPngBytes && req.previewPngBytes.byteLength > 0) {
      await writeEntry('preview.png', req.previewPngBytes, 'STORE');
    }

    // 3. Reused unchanged layers (zero-recompression, zero-CRC32 recomputation!)
    let reusedLayerCount = 0;
    if (sourceBuf && sourceEntries) {
      for (const layerId of reuseIds) {
        const entryName = `tiles/layer_${layerId}.ltiles`;
        const info = sourceEntries.get(entryName)!;
        const rawSlice = sourceBuf.subarray(info.dataOffset, info.dataOffset + info.compSize);
        await writeRawEntry(entryName, rawSlice, 0, info.crc32, info.uncompSize);
        reusedLayerCount++;
      }
    }

    // 4. Changed / newly encoded layers
    for (const { layerId, tiles } of req.changedLayers) {
      if (!tiles.length) continue;
      const packed = encodeLayerTilesV2Native(tiles);
      // Skip empty layers whose tiles were all transparent
      if (packed.byteLength === LTIL_HEADER_SIZE) continue;
      await writeEntry(`tiles/layer_${layerId}.ltiles`, packed, 'STORE');
    }

    // 5. Project metadata JSONs
    await writeEntry('layers/hierarchy.json', req.hierarchyJson, 'DEFLATE');
    await writeEntry('vectors.json', req.vectorsJson, 'DEFLATE');
    await writeEntry('animation.json', req.animationJson, 'DEFLATE');
    await writeEntry('project.json', req.projectJson, 'DEFLATE');

    // 6. Optional extra entries (e.g. embedded replay history)
    for (const extra of req.extraEntries ?? []) {
      await writeEntry(extra.name, extra.data, extra.compression);
    }

    // 7. Central Directory
    const cdStart = offset;
    for (const rec of cdRecords) {
      const cd = Buffer.allocUnsafe(46);
      cd.writeUInt32LE(ZIP_CENTRAL_SIG, 0);
      cd.writeUInt16LE(20, 4); // version made by
      cd.writeUInt16LE(20, 6); // version needed
      cd.writeUInt16LE(0x0800, 8); // UTF-8
      cd.writeUInt16LE(rec.method, 10);
      cd.writeUInt16LE(rec.dosTime, 12);
      cd.writeUInt16LE(rec.dosDate, 14);
      cd.writeUInt32LE(rec.crc32, 16);
      cd.writeUInt32LE(rec.compSize, 20);
      cd.writeUInt32LE(rec.uncompSize, 24);
      cd.writeUInt16LE(rec.nameBuf.byteLength, 28);
      cd.writeUInt16LE(0, 30); // extra len
      cd.writeUInt16LE(0, 32); // comment len
      cd.writeUInt16LE(0, 34); // disk number start
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(0, 38); // external attrs
      cd.writeUInt32LE(rec.localOffset >>> 0, 42);
      await writeChunk(cd);
      await writeChunk(rec.nameBuf);
    }
    const cdSize = offset - cdStart;

    // 8. End of Central Directory
    const eocd = Buffer.allocUnsafe(22);
    eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(cdRecords.length, 8);
    eocd.writeUInt16LE(cdRecords.length, 10);
    eocd.writeUInt32LE(cdSize >>> 0, 12);
    eocd.writeUInt32LE(cdStart >>> 0, 16);
    eocd.writeUInt16LE(0, 20);
    await writeChunk(eocd);
    await flushPending();

    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(tmpPath, req.targetPath);

    return {
      saved: true,
      filePath: req.targetPath,
      fingerprint: `sha256:${sha.digest('hex')}`,
      byteLength: offset,
      reusedLayerCount,
    };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}
