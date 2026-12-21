/**
 * v1.9.0 M4b — Extended Open Brush Format Parsers & QR Brush Share Card Codec
 *
 * Pure TypeScript (zero external dependencies, runs in Browser, Electron, and Node):
 * - `.gbr` binary raster brush tips (v1 & v2, 1-byte grayscale & 4-byte RGBA)
 * - `.gih` animated multi-frame image-hose brushes (embeds multiple `.gbr` frames)
 * - `.kpp` PNG-embedded XML brush presets (`tEXt` / `zTXt` `preset` chunk)
 * - `.bundle` ZIP brush resource archives (parses embedded `.kpp`, `.gbr`, `.gih` & `meta.xml`)
 * - QR Code Brush Share Card PNG export & lossless import (`LD-BRUSH-V1:` + real QR matrix)
 */
import { inflateRawSync } from '../tiles/raw-inflate';
import type { ParsedBrushTip } from './abr-parser';
import type { AtelierBrushPreset } from './brush-package';

const MAX_TIP_DIM = 1024;
const MAX_BUNDLE_FILES = 128;

// ---------------- CRC32 & Adler32 & Minimal PNG Codec ----------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(out: Uint8Array, offset: number, val: number) {
  out[offset] = (val >>> 24) & 0xff;
  out[offset + 1] = (val >>> 16) & 0xff;
  out[offset + 2] = (val >>> 8) & 0xff;
  out[offset + 3] = val & 0xff;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof (globalThis as any).Buffer !== 'undefined') {
    return (globalThis as any).Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const step = 8192;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return (globalThis as any).btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof (globalThis as any).Buffer !== 'undefined') {
    const buf = (globalThis as any).Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = (globalThis as any).atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  writeU32BE(chunk, 8 + data.length, crc);
  return chunk;
}

/** Encode straight RGBA bytes into a valid PNG with optional `tEXt` metadata chunks. */
export function encodeRgbaToPng(
  rgba: Uint8Array,
  width: number,
  height: number,
  textChunks?: Record<string, string>,
): Uint8Array {
  const rowBytes = width * 4;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (rowBytes + 1);
    raw[dst] = 0; // filter type None
    raw.set(rgba.subarray(y * rowBytes, y * rowBytes + rowBytes), dst + 1);
  }

  // Zlib stream using uncompressed DEFLATE stored blocks (max 65535 bytes per block)
  const blockCount = Math.max(1, Math.ceil(raw.length / 65535));
  const zlibBuf = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  zlibBuf[0] = 0x78;
  zlibBuf[1] = 0x01;
  let zPos = 2;
  let rPos = 0;
  for (let b = 0; b < blockCount; b++) {
    const len = Math.min(65535, raw.length - rPos);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    zlibBuf[zPos++] = isFinal;
    zlibBuf[zPos++] = len & 0xff;
    zlibBuf[zPos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlibBuf[zPos++] = nlen & 0xff;
    zlibBuf[zPos++] = (nlen >>> 8) & 0xff;
    zlibBuf.set(raw.subarray(rPos, rPos + len), zPos);
    zPos += len;
    rPos += len;
  }
  writeU32BE(zlibBuf, zPos, adler32(raw));

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const chunks: Uint8Array[] = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
  ];

  if (textChunks) {
    const enc = new TextEncoder();
    for (const [k, v] of Object.entries(textChunks)) {
      const kb = enc.encode(k.slice(0, 79));
      const vb = enc.encode(v);
      const data = new Uint8Array(kb.length + 1 + vb.length);
      data.set(kb, 0);
      data[kb.length] = 0;
      data.set(vb, kb.length + 1);
      chunks.push(makePngChunk('tEXt', data));
    }
  }

  chunks.push(makePngChunk('IDAT', zlibBuf));
  chunks.push(makePngChunk('IEND', new Uint8Array(0)));

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** Read `tEXt` and `zTXt` metadata chunks from a PNG byte buffer. */
export function readPngTextChunks(bytes: Uint8Array): Record<string, string> {
  const result: Record<string, string> = {};
  if (bytes.length < 16) return result;
  if (bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) return result;

  const dec = new TextDecoder('utf-8');
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > bytes.length) break;

    if (type === 'tEXt' || type === 'zTXt') {
      let sep = dataStart;
      while (sep < dataEnd && bytes[sep] !== 0) sep++;
      if (sep < dataEnd) {
        const key = dec.decode(bytes.subarray(dataStart, sep));
        if (type === 'tEXt') {
          result[key] = dec.decode(bytes.subarray(sep + 1, dataEnd));
        } else if (sep + 2 < dataEnd && bytes[sep + 1] === 0) {
          // zTXt: compression method 0 = zlib (2-byte header + raw deflate)
          try {
            const compressed = bytes.subarray(sep + 2, dataEnd);
            if (compressed.length > 6) {
              const inflated = inflateRawSync(compressed.subarray(2, compressed.length - 4), Math.min(2 * 1024 * 1024, compressed.length * 16));
              result[key] = dec.decode(inflated);
            }
          } catch {
            // Ignore malformed compressed chunk
          }
        }
      }
    }
    if (type === 'IEND') break;
    pos = dataEnd + 4;
  }
  return result;
}

function pngBytesToDataUrl(pngBytes: Uint8Array): string {
  return `data:image/png;base64,${bytesToBase64(pngBytes)}`;
}

// ---------------- 1. .GBR Parser ----------------

function parseGbrAt(
  bytes: Uint8Array,
  offset: number,
  fallbackName: string,
): { tip: ParsedBrushTip; nextOffset: number } | null {
  if (offset + 20 > bytes.length) return null;
  const headerSize = readU32BE(bytes, offset);
  const version = readU32BE(bytes, offset + 4);
  const width = readU32BE(bytes, offset + 8);
  const height = readU32BE(bytes, offset + 12);
  const bpp = readU32BE(bytes, offset + 16);

  if (
    headerSize < 20 ||
    headerSize > 4096 ||
    width < 1 ||
    height < 1 ||
    width > MAX_TIP_DIM ||
    height > MAX_TIP_DIM ||
    (bpp !== 1 && bpp !== 4)
  ) {
    return null;
  }

  let spacing = 0.25;
  let nameStart = offset + 20;
  if (version >= 2 && headerSize >= 28 && offset + 28 <= bytes.length) {
    const rawSpacing = readU32BE(bytes, offset + 24);
    if (rawSpacing > 0 && rawSpacing <= 5000) {
      spacing = Math.max(0.05, Math.min(2.0, rawSpacing / 100));
    }
    nameStart = offset + 28;
  }

  const pixelOffset = offset + headerSize;
  const pixelBytes = width * height * bpp;
  if (pixelOffset + pixelBytes > bytes.length) return null;

  let name = fallbackName;
  if (pixelOffset > nameStart) {
    const rawName = new TextDecoder('utf-8')
      .decode(bytes.subarray(nameStart, pixelOffset))
      .replace(/\0+$/g, '')
      .trim();
    if (rawName) name = rawName;
  }

  const rgba = new Uint8Array(width * height * 4);
  if (bpp === 1) {
    // 1-byte grayscale mask: value 0 = transparent, 255 = full opaque white tip
    for (let i = 0; i < width * height; i++) {
      const a = bytes[pixelOffset + i];
      const o = i * 4;
      rgba[o] = 255;
      rgba[o + 1] = 255;
      rgba[o + 2] = 255;
      rgba[o + 3] = a;
    }
  } else {
    rgba.set(bytes.subarray(pixelOffset, pixelOffset + pixelBytes));
  }

  const png = encodeRgbaToPng(rgba, width, height);
  return {
    tip: {
      id: `gbr_${Date.now()}_${offset}`,
      name,
      width,
      height,
      dataUrl: pngBytesToDataUrl(png),
      spacing,
      size: Math.max(8, Math.min(256, Math.max(width, height))),
      hardness: 0.85,
      opacity: 1,
      flow: 1,
    },
    nextOffset: pixelOffset + pixelBytes,
  };
}

/** Parse a `.gbr` binary raster brush file. */
export function parseGbrBrush(bytes: Uint8Array, fileName: string): ParsedBrushTip[] {
  const cleanName = fileName.replace(/\.[^/.]+$/, '') || 'Raster Brush';
  const parsed = parseGbrAt(bytes, 0, cleanName);
  return parsed ? [parsed.tip] : [];
}

// ---------------- 2. .GIH Parser (Multi-Frame Image Hose) ----------------

/** Parse a `.gih` animated multi-frame brush hose file. */
export function parseGihBrush(bytes: Uint8Array, fileName: string): ParsedBrushTip[] {
  const cleanName = fileName.replace(/\.[^/.]+$/, '') || 'Image Hose Brush';
  // Header has two newline-terminated ASCII lines: line 1 = name, line 2 = "<count> <key:val ...>"
  let nl1 = -1;
  let nl2 = -1;
  for (let i = 0; i < Math.min(bytes.length, 2048); i++) {
    if (bytes[i] === 0x0a) {
      if (nl1 < 0) nl1 = i;
      else {
        nl2 = i;
        break;
      }
    }
  }
  if (nl1 < 0 || nl2 < 0) return [];
  const dec = new TextDecoder('utf-8');
  const title = dec.decode(bytes.subarray(0, nl1)).trim() || cleanName;
  const metaLine = dec.decode(bytes.subarray(nl1 + 1, nl2)).trim();
  const countMatch = metaLine.match(/^(\d+)/);
  const declaredCount = countMatch ? Math.min(64, Math.max(1, parseInt(countMatch[1], 10))) : 16;

  let playMode: 'sequential' | 'random' = 'sequential';
  if (/sel\d*:random/i.test(metaLine)) playMode = 'random';

  let cursor = nl2 + 1;
  const frames: ParsedBrushTip[] = [];
  for (let i = 0; i < declaredCount && cursor < bytes.length; i++) {
    const res = parseGbrAt(bytes, cursor, `${title}_${i + 1}`);
    if (!res) break;
    frames.push(res.tip);
    cursor = res.nextOffset;
  }
  if (frames.length === 0) return [];

  const first = frames[0];
  const tipUrls = frames.map((f) => f.dataUrl).filter((u): u is string => Boolean(u));
  return [
    {
      ...first,
      id: `gih_${Date.now()}`,
      name: title,
      tipUrls: tipUrls.length > 1 ? tipUrls : undefined,
      tipPlayMode: tipUrls.length > 1 ? playMode : 'single',
    },
  ];
}

// ---------------- 3. .KPP Parser (PNG with embedded XML preset) ----------------

function extractXmlParam(xml: string, paramName: string): string | null {
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<param[^>]*\\bname=["']${escaped}["'][^>]*>([\\s\\S]*?)</param>`, 'i');
  const match = xml.match(re);
  if (!match) return null;
  return match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

function parseNum(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** Parse a `.kpp` PNG-embedded preset brush file. */
export function parseKppBrush(bytes: Uint8Array, fileName: string): ParsedBrushTip[] {
  if (bytes.length < 16 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) {
    return [];
  }
  const chunks = readPngTextChunks(bytes);
  const xml = chunks.preset ?? chunks.Preset ?? '';
  const cleanName = fileName.replace(/\.[^/.]+$/, '') || 'Preset Brush';

  let name = cleanName;
  const nameAttr = xml.match(/<Preset[^>]*\bname=["']([^"']+)["']/i);
  if (nameAttr?.[1]?.trim()) name = nameAttr[1].trim();

  const brushDef = extractXmlParam(xml, 'brush_definition') ?? '';
  const diamMatch = brushDef.match(/diameter=["']([0-9.]+)["']/i);
  const spaceMatch = brushDef.match(/spacing=["']([0-9.]+)["']/i);
  const fadeMatch = brushDef.match(/fade=["']([0-9.]+)["']/i);
  const ratioMatch = brushDef.match(/ratio=["']([0-9.]+)["']/i);
  const angleMatch = brushDef.match(/angle=["']([0-9.-]+)["']/i);

  const size = Math.max(2, Math.min(400, Math.round(parseNum(diamMatch?.[1] ?? extractXmlParam(xml, 'size'), 32))));
  const spacing = Math.max(0.05, Math.min(2, parseNum(spaceMatch?.[1] ?? extractXmlParam(xml, 'spacing'), 0.15)));
  const hardness = Math.max(0.05, Math.min(1, parseNum(fadeMatch?.[1] ?? extractXmlParam(xml, 'hardness'), 0.85)));
  const opacity = Math.max(0.05, Math.min(1, parseNum(extractXmlParam(xml, 'OpacityValue') ?? extractXmlParam(xml, 'opacity'), 1)));
  const flow = Math.max(0.05, Math.min(1, parseNum(extractXmlParam(xml, 'FlowValue') ?? extractXmlParam(xml, 'flow'), 1)));
  const roundness = Math.max(0.1, Math.min(1, parseNum(ratioMatch?.[1] ?? null, 1)));
  const angle = parseNum(angleMatch?.[1] ?? null, 0);
  const scatter = Math.max(0, Math.min(2, parseNum(extractXmlParam(xml, 'ScatterValue'), 0)));

  return [
    {
      id: `kpp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      width: 128,
      height: 128,
      dataUrl: null, // Procedural round/elliptical tip unless paired with sampled tip in bundle
      size,
      minSize: Math.max(1, Math.round(size * 0.15)),
      spacing,
      hardness,
      opacity,
      flow,
      roundness,
      angle,
      scatter,
    },
  ];
}

// ---------------- 4. .BUNDLE Parser (ZIP Resource Bundle) ----------------

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  // Locate End of Central Directory (PK\x05\x06)
  let eocd = -1;
  const searchStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= searchStart; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const totalEntries = Math.min(MAX_BUNDLE_FILES, readU16LE(bytes, eocd + 10));
  let cdOffset = readU32LE(bytes, eocd + 16);
  const dec = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];

  for (let i = 0; i < totalEntries && cdOffset + 46 <= bytes.length; i++) {
    if (readU32LE(bytes, cdOffset) !== 0x02014b50) break;
    const method = readU16LE(bytes, cdOffset + 10);
    const compSize = readU32LE(bytes, cdOffset + 20);
    const uncompSize = readU32LE(bytes, cdOffset + 24);
    const nameLen = readU16LE(bytes, cdOffset + 28);
    const extraLen = readU16LE(bytes, cdOffset + 30);
    const commentLen = readU16LE(bytes, cdOffset + 32);
    const localOffset = readU32LE(bytes, cdOffset + 42);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || localOffset + 30 > bytes.length) continue;
    if (readU32LE(bytes, localOffset) !== 0x04034b50) continue;
    const lNameLen = readU16LE(bytes, localOffset + 26);
    const lExtraLen = readU16LE(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > bytes.length) continue;

    const comp = bytes.subarray(dataStart, dataStart + compSize);
    try {
      if (method === 0) {
        entries.push({ name, data: new Uint8Array(comp) });
      } else if (method === 8) {
        entries.push({ name, data: inflateRawSync(comp, uncompSize || comp.length * 8) });
      }
    } catch {
      // Skip unreadable archive entry
    }
  }
  return entries;
}

/** Parse a `.bundle` ZIP resource package containing `.kpp`, `.gbr`, and `.gih` brush entries. */
export function parseBundleBrushes(bytes: Uint8Array, fileName: string): { bundleName: string; tips: ParsedBrushTip[] } {
  const entries = readZipEntries(bytes);
  let bundleName = fileName.replace(/\.bundle$/i, '').trim() || 'Brush Bundle';
  const tips: ParsedBrushTip[] = [];

  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('meta.xml')) {
      const xml = new TextDecoder('utf-8').decode(entry.data);
      const titleMatch = xml.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
      if (titleMatch?.[1]?.trim()) bundleName = titleMatch[1].trim();
      continue;
    }
    const base = entry.name.split('/').pop() ?? entry.name;
    if (lower.endsWith('.kpp')) {
      tips.push(...parseKppBrush(entry.data, base));
    } else if (lower.endsWith('.gbr')) {
      tips.push(...parseGbrBrush(entry.data, base));
    } else if (lower.endsWith('.gih')) {
      tips.push(...parseGihBrush(entry.data, base));
    }
  }
  return { bundleName, tips };
}

// ---------------- 5. Brush QR Share Card (Pure TS QR Code Matrix + PNG Codec) ----------------

const BRUSH_QR_PREFIX = 'LD-BRUSH-V1:';
const PNG_BRUSH_TEXT_KEY = 'lumina-brush';

export function encodeBrushShareCode(preset: AtelierBrushPreset): string {
  // Compact subset of brush settings so QR code remains dense & easily scannable
  const compact = {
    v: 1,
    n: preset.name.slice(0, 64),
    c: preset.category ?? '自訂',
    p: {
      size: preset.properties.size,
      minSize: preset.properties.minSize,
      opacity: preset.properties.opacity,
      flow: preset.properties.flow,
      hardness: preset.properties.hardness,
      spacing: preset.properties.spacing,
      stabilizerLevel: preset.properties.stabilizerLevel,
      scatter: preset.properties.scatter,
      colorMixing: preset.properties.colorMixing,
      paintAmount: preset.properties.paintAmount,
      pressureCurve: preset.properties.pressureCurve,
      brushType: preset.properties.brushType,
      roundness: preset.properties.roundness,
      tipAngle: preset.properties.tipAngle,
      wetEdges: preset.properties.wetEdges,
    },
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(compact));
  const b64 = bytesToBase64(jsonBytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${BRUSH_QR_PREFIX}${b64}`;
}

export function decodeBrushShareCode(code: string): AtelierBrushPreset | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith(BRUSH_QR_PREFIX)) return null;
  const payload = trimmed.slice(BRUSH_QR_PREFIX.length);
  const b64 = payload.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((payload.length + 3) % 4);
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(base64ToBytes(b64))) as {
      v?: number;
      n?: string;
      c?: string;
      p?: Record<string, unknown>;
    };
    if (!parsed || typeof parsed.n !== 'string' || !parsed.p || typeof parsed.p !== 'object') return null;
    const p = parsed.p;
    const num = (k: string, fb: number) => (typeof p[k] === 'number' && Number.isFinite(p[k]) ? (p[k] as number) : fb);
    return {
      id: `imported_qr_${Date.now()}`,
      name: parsed.n.trim() || 'QR Brush',
      category: typeof parsed.c === 'string' && parsed.c.trim() ? parsed.c.trim() : 'QR 匯入',
      author: 'QR Share',
      version: '1.0',
      description: 'Imported from QR Brush Share Card',
      properties: {
        size: num('size', 24),
        minSize: num('minSize', 2),
        color: '#111111',
        opacity: num('opacity', 1),
        flow: num('flow', 1),
        hardness: num('hardness', 0.85),
        spacing: num('spacing', 0.12),
        isEraser: false,
        stabilizerLevel: num('stabilizerLevel', 3),
        scatter: num('scatter', 0),
        colorMixing: num('colorMixing', 0),
        paintAmount: num('paintAmount', 0.75),
        pressureCurve: (typeof p.pressureCurve === 'string' ? p.pressureCurve : 's-curve') as any,
        ...(typeof p.brushType === 'string' ? { brushType: p.brushType as any } : {}),
        ...(typeof p.roundness === 'number' ? { roundness: p.roundness } : {}),
        ...(typeof p.tipAngle === 'number' ? { tipAngle: p.tipAngle } : {}),
        ...(typeof p.wetEdges === 'boolean' ? { wetEdges: p.wetEdges } : {}),
      },
      tags: ['QR', 'Imported'],
      createdAt: Date.now(),
    };
  } catch {
    return null;
  }
}

// GF(256) Reed-Solomon for standard QR Code Level L (Versions 1..10, up to 271 bytes)
const QR_VER_TABLE: ReadonlyArray<{ ver: number; totalCodewords: number; ecPerBlock: number; blocks: number; align: readonly number[] }> = [
  { ver: 1, totalCodewords: 26, ecPerBlock: 7, blocks: 1, align: [] },
  { ver: 2, totalCodewords: 44, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { ver: 3, totalCodewords: 70, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { ver: 4, totalCodewords: 100, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { ver: 5, totalCodewords: 134, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { ver: 6, totalCodewords: 172, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  { ver: 7, totalCodewords: 196, ecPerBlock: 20, blocks: 2, align: [6, 22, 38] },
  { ver: 8, totalCodewords: 242, ecPerBlock: 24, blocks: 2, align: [6, 24, 42] },
  { ver: 9, totalCodewords: 292, ecPerBlock: 30, blocks: 2, align: [6, 26, 46] },
  { ver: 10, totalCodewords: 346, ecPerBlock: 18, blocks: 4, align: [6, 28, 50] },
];

function gfMul(a: number, b: number): number {
  let res = 0;
  let aa = a;
  let bb = b;
  for (let i = 0; i < 8; i++) {
    if (bb & 1) res ^= aa;
    const hi = aa & 0x80;
    aa = (aa << 1) & 0xff;
    if (hi) aa ^= 0x1d;
    bb >>>= 1;
  }
  return res;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  let gen = new Uint8Array([1]);
  let root = 1;
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(gen.length + 1);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], root);
    }
    gen = next;
    root = gfMul(root, 2);
  }
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

/** Generate a standard scannable QR Code boolean matrix (Level L, Byte mode, Version 1–10). */
export function generateQrMatrix(text: string): { size: number; modules: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  const spec =
    QR_VER_TABLE.find((v) => {
      const dataCap = v.totalCodewords - v.ecPerBlock * v.blocks;
      const overhead = v.ver >= 10 ? 3 : 2;
      return bytes.length + overhead <= dataCap;
    }) ?? QR_VER_TABLE[QR_VER_TABLE.length - 1];

  const dataCap = spec.totalCodewords - spec.ecPerBlock * spec.blocks;
  const maxBytes = Math.max(1, dataCap - (spec.ver >= 10 ? 3 : 2));
  const payload = bytes.subarray(0, maxBytes);

  // Bit stream: Byte mode indicator (0100) + length (8 or 16 bits) + payload + terminator + pad
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, spec.ver >= 10 ? 16 : 8);
  for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(dataCap);
  let byteIdx = 0;
  for (let i = 0; i < bits.length && byteIdx < dataCap; i += 8) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i + b];
    dataBytes[byteIdx++] = v;
  }
  const pads = [0xec, 0x11];
  let pIdx = 0;
  while (byteIdx < dataCap) {
    dataBytes[byteIdx++] = pads[pIdx++ & 1];
  }

  // Split into blocks & interleave data + EC codewords
  const shortLen = Math.floor(dataCap / spec.blocks);
  const longBlocks = dataCap % spec.blocks;
  const shortBlocks = spec.blocks - longBlocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b++) {
    const bLen = shortLen + (b >= shortBlocks ? 1 : 0);
    const slice = dataBytes.subarray(offset, offset + bLen);
    offset += bLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const finalCodewords: number[] = [];
  const maxBlockLen = shortLen + (longBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) finalCodewords.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) finalCodewords.push(ec[i]);
  }

  const size = spec.ver * 4 + 17;
  const modules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);

  const setFn = (x: number, y: number, dark: boolean) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const idx = y * size + x;
    modules[idx] = dark ? 1 : 0;
    reserved[idx] = 1;
  };

  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(cx + dx, cy + dy, d <= 1 || d === 3);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(i, 6, i % 2 === 0);
    setFn(6, i, i % 2 === 0);
  }
  // Dark module
  setFn(8, size - 8, true);

  // Alignment patterns
  for (const ax of spec.align) {
    for (const ay of spec.align) {
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(ax + dx, ay + dy, d === 0 || d === 2);
        }
      }
    }
  }

  // Reserve format info (Level L, Mask 0 -> 15-bit format code 0b111011111000100)
  const formatBits = 0b111011111000100;
  for (let i = 0; i <= 5; i++) setFn(8, i, ((formatBits >>> i) & 1) === 1);
  setFn(8, 7, ((formatBits >>> 6) & 1) === 1);
  setFn(8, 8, ((formatBits >>> 7) & 1) === 1);
  setFn(7, 8, ((formatBits >>> 8) & 1) === 1);
  for (let i = 9; i < 15; i++) setFn(14 - i, 8, ((formatBits >>> i) & 1) === 1);
  for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, ((formatBits >>> i) & 1) === 1);
  for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, ((formatBits >>> i) & 1) === 1);

  // Place data bits in zig-zag columns with Mask 0 ((x + y) % 2 === 0)
  let bitIdx = 0;
  const totalBits = finalCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const idx = y * size + x;
        if (reserved[idx]) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          bit = ((finalCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        const mask = (x + y) % 2 === 0;
        modules[idx] = bit !== mask ? 1 : 0;
      }
    }
  }
  return { size, modules };
}

/**
 * Render a scannable QR Code Brush Share Card PNG containing both the visible QR code
 * and a lossless `tEXt` chunk (`lumina-brush`) so re-importing restores every setting.
 */
export function encodeBrushQrCardPng(preset: AtelierBrushPreset): Uint8Array {
  const code = encodeBrushShareCode(preset);
  const { size, modules } = generateQrMatrix(code);
  const quiet = 4;
  const scale = 6;
  const side = (size + quiet * 2) * scale;
  const rgba = new Uint8Array(side * side * 4);
  // Crisp white card background
  rgba.fill(255);

  for (let my = 0; my < size; my++) {
    for (let mx = 0; mx < size; mx++) {
      if (!modules[my * size + mx]) continue;
      const ox = (mx + quiet) * scale;
      const oy = (my + quiet) * scale;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((oy + dy) * side + (ox + dx)) * 4;
          rgba[i] = 18;
          rgba[i + 1] = 20;
          rgba[i + 2] = 28;
          rgba[i + 3] = 255;
        }
      }
    }
  }

  return encodeRgbaToPng(rgba, side, side, {
    [PNG_BRUSH_TEXT_KEY]: code,
    Software: 'Lumina Drift Brush QR Card',
  });
}

/** Try to extract a Brush Preset from a QR Share Card PNG (reads embedded `lumina-brush` chunk). */
export function extractBrushFromQrPng(bytes: Uint8Array): AtelierBrushPreset | null {
  const chunks = readPngTextChunks(bytes);
  const code = chunks[PNG_BRUSH_TEXT_KEY];
  if (!code) return null;
  return decodeBrushShareCode(code);
}
