import type JSZip from 'jszip';
import { clampDpi, tidyLayerModels, type CelMark, type LayerMeta, type LayerModel } from '@atelier/shared';
import { BLANK_CEL_NAME, shownEntries, type AnimationTrack, type CelEntry } from './AnimationEngine';
import { crc32, zlibDeflate } from './color/iccEmbed';
import { unpackPsdProject } from './ExternalProjectImporter';
import { LUMINA_APP_VERSION, LUMINA_SCHEMA_VERSION, type UnpackedLuminaProject } from './LuminaProjectEngine';
import { DEFAULT_MAX_SINGLE_FILE_BYTES, loadSafeZipArchive } from './zipSafeGuard';

export const XDTS_MAGIC_HEADER = 'exchangeDigitalTimeSheet Save Data';
export const XDTS_VERSION = 5;
export const XDTS_FIELD_CELL = 0;
export const XDTS_SYMBOL_NULL_CELL = 'SYMBOL_NULL_CELL';
export const XDTS_SYMBOL_TICK_1 = 'SYMBOL_TICK_1';
export const XDTS_SYMBOL_TICK_2 = 'SYMBOL_TICK_2';
export const XDTS_SYMBOL_HYPHEN = 'SYMBOL_HYPHEN';
export const XDTS_BUNDLE_FPS_COMMENT_PREFIX = 'Lumina Drift XDTS FPS=';

const KEYFRAME_OPTION = 'OPTION_KEYFRAME';
const MAGIC_PREFIX = /^exchangeDigitalTimeSheet\b/;

export interface XdtsHeader {
  cut?: string;
  scene?: string;
}

export interface XdtsFrameData {
  id: number;
  values: string[];
  options?: string[];
}

export interface XdtsFrame {
  frame: number;
  data: XdtsFrameData[];
}

export interface XdtsTrack {
  trackNo: number;
  frames: XdtsFrame[];
}

export interface XdtsField {
  fieldId: number;
  tracks: XdtsTrack[];
}

export interface XdtsTimeTableHeader {
  fieldId: number;
  names: string[];
}

export interface XdtsTimeTable {
  duration: number;
  fields: XdtsField[];
  name?: string;
  timeTableHeaders: XdtsTimeTableHeader[];
}

export interface XdtsDocument {
  header?: XdtsHeader;
  timeTables: XdtsTimeTable[];
  version: number;
}

export interface XdtsExportOptions extends XdtsHeader {
  name?: string;
  resolveCelLabel?: (track: AnimationTrack, entry: CelEntry) => string;
}

export interface XdtsTrackSegment {
  startFrame: number;
  hold: number;
  celName: string | null;
  mark?: CelMark;
}

export interface XdtsDecodedTrack {
  trackNo: number;
  name: string;
  segments: XdtsTrackSegment[];
}

export interface XdtsDecodedTimeline {
  version: number;
  name: string;
  duration: number;
  header: XdtsHeader;
  tracks: XdtsDecodedTrack[];
  warnings: string[];
}

export interface XdtsImportSummary {
  trackCount: number;
  duration: number;
  matchedCels: number;
  missingCels: string[];
  unmatchedAssets: string[];
  warnings: string[];
}

export interface XdtsPsdSource {
  name: string;
  data: Uint8Array | ArrayBuffer | Blob;
}

export interface XdtsImageSource {
  name: string;
  relativePath?: string;
  data: Uint8Array | ArrayBuffer | Blob;
  mimeType?: string;
  width?: number;
  height?: number;
}

export interface XdtsCombinedImportInput {
  xdts: string | Uint8Array | ArrayBuffer;
  xdtsFileName?: string;
  psdFiles?: XdtsPsdSource[];
  imageFiles?: XdtsImageSource[];
  fps?: number;
  title?: string;
  canvasWidth?: number;
  canvasHeight?: number;
  bgColor?: string;
  dpi?: number;
  timeTableIndex?: number;
}

export interface XdtsCombinedImportResult {
  timeline: XdtsDecodedTimeline;
  project: UnpackedLuminaProject;
  summary: XdtsImportSummary;
}

export function normalizeXdtsCelLabel(entry: CelEntry, entriesById?: ReadonlyMap<string, CelEntry>): string {
  const original = entry.ref ? entriesById?.get(entry.ref) : undefined;
  return original?.label ?? entry.label.replace(/^↻\s*/, '').trim();
}

export function buildXdtsDocument(
  tracks: ReadonlyArray<AnimationTrack>,
  totalFrames: number,
  opts?: XdtsExportOptions,
): XdtsDocument {
  const duration = Math.max(1, Math.round(totalFrames || 1));
  const cellTracks = tracks.map((track, trackNo): XdtsTrack => {
    const frames: XdtsFrame[] = [];
    const entriesById = new Map(track.entries.map(entry => [entry.id, entry]));
    let cursor = 0;
    let prevActive: string | null = null;
    const writeCell = (celName: string, mark?: CelMark) => {
      frames.push({
        frame: cursor,
        data: [{
          id: XDTS_FIELD_CELL,
          values: [celName],
          ...(mark === 'key' ? { options: [KEYFRAME_OPTION] } : {}),
        }],
      });
    };
    const writeBlank = () => {
      if (prevActive === null) return;
      writeCell(XDTS_SYMBOL_NULL_CELL);
      prevActive = null;
    };

    for (const entry of shownEntries(track.entries, duration)) {
      if (cursor >= duration) break;
      const gap = entry.gapBefore ?? 0;
      if (gap > 0) {
        writeBlank();
        cursor += gap;
      }
      if (cursor >= duration) break;
      if (entry.blank || entry.ref === '') {
        writeBlank();
      } else {
        const celName = opts?.resolveCelLabel?.(track, entry) ?? normalizeXdtsCelLabel(entry, entriesById);
        writeCell(celName, entry.mark);
        prevActive = celName;
      }
      cursor += Math.max(1, Math.round(entry.hold || 1));
    }
    if (cursor < duration) writeBlank();
    return { trackNo, frames };
  });

  const { name, cut, scene } = opts ?? {};
  return {
    ...(cut !== undefined || scene !== undefined ? {
      header: {
        ...(cut !== undefined ? { cut } : {}),
        ...(scene !== undefined ? { scene } : {}),
      },
    } : {}),
    timeTables: [{
      duration,
      fields: [{ fieldId: XDTS_FIELD_CELL, tracks: cellTracks }],
      ...(name !== undefined ? { name } : {}),
      timeTableHeaders: [{
        fieldId: XDTS_FIELD_CELL,
        names: tracks.map((track, i) => track.name.trim() || `Track ${i + 1}`),
      }],
    }],
    version: XDTS_VERSION,
  };
}

export function serializeXdts(doc: XdtsDocument): string {
  return `${XDTS_MAGIC_HEADER}\n${JSON.stringify(doc, null, 2)}\n`;
}

export function exportTracksToXdts(
  tracks: ReadonlyArray<AnimationTrack>,
  totalFrames: number,
  opts?: XdtsExportOptions,
): string {
  return serializeXdts(buildXdtsDocument(tracks, totalFrames, opts));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function isXdtsText(text: string): boolean {
  const trimmed = text.trimStart();
  if (MAGIC_PREFIX.test(trimmed)) return true;
  if (!trimmed.startsWith('{')) return false;
  try {
    const doc = record(JSON.parse(trimmed));
    return list(doc?.timeTables).some(table => Array.isArray(record(table)?.timeTableHeaders));
  } catch {
    return false;
  }
}

function decodeTrackFrames(frames: ReadonlyMap<number, Record<string, unknown>>, duration: number): XdtsTrackSegment[] {
  const segments: XdtsTrackSegment[] = [];
  let startFrame = 0;
  let celName: string | null = null;
  let mark: CelMark | undefined;
  for (const [frame, entry] of [...frames].sort(([a], [b]) => a - b)) {
    const cell = list(entry.data).map(record).find(item => item?.id === XDTS_FIELD_CELL);
    if (!cell) continue;
    const value = list(cell.values)[0];
    const label = typeof value === 'string' ? value.trim() : '';
    if ([XDTS_SYMBOL_TICK_1, XDTS_SYMBOL_TICK_2, XDTS_SYMBOL_HYPHEN].includes(label)) continue;
    const next = !label || label === XDTS_SYMBOL_NULL_CELL ? null : label;
    if (celName !== null) {
      segments.push({ startFrame, hold: frame - startFrame, celName, ...(mark ? { mark } : {}) });
    } else if (next === null) {
      continue;
    } else if (segments.length > 0) {
      segments.push({ startFrame, hold: frame - startFrame, celName: null });
    }
    celName = next;
    mark = next !== null && list(cell.options).includes(KEYFRAME_OPTION) ? 'key' : undefined;
    startFrame = frame;
  }
  if (celName !== null) {
    segments.push({ startFrame, hold: duration - startFrame, celName, ...(mark ? { mark } : {}) });
  }
  return segments;
}

export function parseXdts(
  input: string | Uint8Array | ArrayBuffer,
  opts?: { timeTableIndex?: number },
): XdtsDecodedTimeline {
  const text = (typeof input === 'string' ? input : new TextDecoder('utf-8').decode(input)).trimStart();
  const body = MAGIC_PREFIX.test(text) ? text.indexOf('{', text.search(/[\r\n]/)) : 0;
  let doc: Record<string, unknown> | undefined;
  try {
    doc = body < 0 ? undefined : record(JSON.parse(text.slice(body)));
  } catch {
    throw new Error('Invalid XDTS JSON.');
  }
  const tables = list(doc?.timeTables);
  if (!tables.length) throw new Error('XDTS contains no time tables.');
  const index = opts?.timeTableIndex ?? 0;
  const table = Number.isSafeInteger(index) && index >= 0 ? record(tables[index]) : undefined;
  if (!table) throw new Error(`XDTS time table ${index} is missing or invalid.`);
  const duration = table.duration;
  if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 1) {
    throw new Error('XDTS time table duration must be a positive integer.');
  }

  const warnings = new Set<string>();
  const names = new Map<number, string>();
  const framesByTrack = new Map<number, Map<number, Record<string, unknown>>>();
  for (const rawHeader of list(table.timeTableHeaders)) {
    const tableHeader = record(rawHeader);
    if (tableHeader?.fieldId !== XDTS_FIELD_CELL) continue;
    list(tableHeader.names).forEach((name, trackNo) => {
      names.set(trackNo, typeof name === 'string' ? name.trim() : '');
    });
  }

  for (const rawField of list(table.fields)) {
    const field = record(rawField);
    if (field?.fieldId !== XDTS_FIELD_CELL) {
      const fieldId = field?.fieldId;
      warnings.add(typeof fieldId === 'number' ? `Skipped XDTS fieldId ${fieldId}.` : 'Skipped XDTS field with an invalid fieldId.');
      continue;
    }
    for (const rawTrack of list(field.tracks)) {
      const track = record(rawTrack);
      const trackNo = track?.trackNo;
      if (typeof trackNo !== 'number' || !Number.isSafeInteger(trackNo) || trackNo < 0) continue;
      const frames = framesByTrack.get(trackNo) ?? new Map<number, Record<string, unknown>>();
      for (const rawFrame of list(track?.frames)) {
        const entry = record(rawFrame);
        const frame = entry?.frame;
        if (entry && typeof frame === 'number' && Number.isSafeInteger(frame) && frame >= 0 && frame < duration) {
          frames.set(frame, entry);
        }
      }
      framesByTrack.set(trackNo, frames);
    }
  }

  const rawHeader = record(doc?.header);
  const header: XdtsHeader = {};
  if (typeof rawHeader?.cut === 'string') header.cut = rawHeader.cut;
  if (typeof rawHeader?.scene === 'string') header.scene = rawHeader.scene;
  const name = (typeof table.name === 'string' && table.name.trim()) || header.cut?.trim() || header.scene?.trim() || '';
  const trackNumbers = new Set([...names.keys(), ...framesByTrack.keys()]);
  return {
    version: typeof doc?.version === 'number' ? doc.version : XDTS_VERSION,
    name,
    duration,
    header,
    tracks: [...trackNumbers].sort((a, b) => a - b).map(trackNo => {
      const frames = framesByTrack.get(trackNo);
      return {
        trackNo,
        name: names.get(trackNo) || `Track ${trackNo + 1}`,
        segments: frames ? decodeTrackFrames(frames, duration) : [],
      };
    }),
    warnings: [...warnings],
  };
}

function baseName(path: string): string {
  return path.split(/[/\\]/).pop() ?? '';
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && /^[a-z][a-z0-9]*$/i.test(name.slice(dot + 1)) ? name.slice(0, dot) : name;
}

function stripTrackPrefix(name: string, trackName?: string): string {
  if (!trackName) return name;
  const separator = name[trackName.length];
  return name.startsWith(trackName) && (separator === '_' || separator === '-' || separator === ' ')
    ? name.slice(trackName.length + 1).trimStart()
    : name;
}

function normalizeDigits(name: string): string {
  return name.replace(/\d+/g, digits => digits.replace(/^0+(?=\d)/, ''));
}

export function matchCelNameCandidate(targetCelName: string, candidateName: string, trackName?: string): number {
  const target = targetCelName.trim();
  const candidate = candidateName.trim();
  if (!target || !candidate) return 0;
  if (target === candidate) return 5;
  const foldedTarget = target.toLowerCase();
  const foldedCandidate = candidate.toLowerCase();
  if (foldedTarget === foldedCandidate) return 4;
  const targetStem = stripExtension(foldedTarget);
  const candidateStem = stripExtension(foldedCandidate);
  if (targetStem === candidateStem || foldedTarget === candidateStem || targetStem === foldedCandidate) return 3;
  const track = trackName?.trim().toLowerCase();
  const targetCel = stripTrackPrefix(targetStem, track);
  const candidateCel = stripTrackPrefix(candidateStem, track);
  if (!targetCel || !candidateCel) return 0;
  if (targetCel === candidateCel) return 2;
  return normalizeDigits(targetCel) === normalizeDigits(candidateCel) ? 1 : 0;
}

interface ImageSize {
  width: number;
  height: number;
}

const IMAGE_MIME_TYPES = new Map([
  ['png', 'image/png'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['tga', 'image/x-tga'],
]);
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function extension(name: string): string {
  return /\.([^.]+)$/.exec(baseName(name))?.[1].toLowerCase() ?? '';
}

function hasAscii(bytes: Uint8Array, offset: number, signature: string): boolean {
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
  }
  return true;
}

function jpegSize(bytes: Uint8Array, view: DataView): ImageSize | undefined {
  for (let offset = 2; bytes[offset] === 0xff;) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xc2 && length >= 8) {
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += length;
  }
  return undefined;
}

function webpSize(bytes: Uint8Array, view: DataView): ImageSize | undefined {
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset + 4, true);
    const data = offset + 8;
    if (data + length > bytes.length) break;
    if (length >= 10 && hasAscii(bytes, offset, 'VP8X')) {
      return {
        width: 1 + view.getUint16(data + 4, true) + bytes[data + 6] * 65536,
        height: 1 + view.getUint16(data + 7, true) + bytes[data + 9] * 65536,
      };
    }
    if (length >= 5 && hasAscii(bytes, offset, 'VP8L') && bytes[data] === 0x2f) {
      const bits = view.getUint32(data + 1, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (length >= 10 && hasAscii(bytes, offset, 'VP8 ') && (bytes[data] & 1) === 0 &&
        bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
      return {
        width: view.getUint16(data + 6, true) & 0x3fff,
        height: view.getUint16(data + 8, true) & 0x3fff,
      };
    }
    offset = data + length + (length & 1);
  }
  return undefined;
}

function inspectImage(bytes: Uint8Array, source: XdtsImageSource): { mime?: string; size?: ImageSize } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    const size = bytes.length >= 24 && view.getUint32(8) === 13 && hasAscii(bytes, 12, 'IHDR')
      ? { width: view.getUint32(16), height: view.getUint32(20) }
      : undefined;
    return { mime: 'image/png', size };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { mime: 'image/jpeg', size: jpegSize(bytes, view) };
  if (hasAscii(bytes, 0, 'RIFF') && hasAscii(bytes, 8, 'WEBP')) {
    return { mime: 'image/webp', size: webpSize(bytes, view) };
  }
  if (hasAscii(bytes, 0, 'BM')) {
    let size: ImageSize | undefined;
    if (bytes.length >= 22 && view.getUint32(14, true) === 12) {
      size = { width: view.getUint16(18, true), height: view.getUint16(20, true) };
    } else if (bytes.length >= 26 && view.getUint32(14, true) >= 40) {
      size = { width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
    }
    return { mime: 'image/bmp', size };
  }
  const declared = (source.mimeType ?? (source.data instanceof Blob ? source.data.type : '')).trim().toLowerCase();
  const mime = [...IMAGE_MIME_TYPES.values()].includes(declared) ? declared
    : IMAGE_MIME_TYPES.get(extension(source.relativePath || source.name));
  const size = mime === 'image/x-tga' && bytes.length >= 18 && [1, 2, 3, 9, 10, 11].includes(bytes[2])
    ? { width: view.getUint16(12, true), height: view.getUint16(14, true) }
    : undefined;
  return { mime, size };
}

function imageDataUrl(bytes: Uint8Array, mime: string): string {
  const parts: string[] = [];
  const chunkSize = 24 * 1024; // A multiple of three keeps padding at the end of the data URL.
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return `data:${mime};base64,${parts.join('')}`;
}

async function bitmapPng(bytes: Uint8Array, mime: string): Promise<Uint8Array | undefined> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return undefined;
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(bitmap, 0, 0);
      return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined;
  }
}

async function tgaPng(bytes: Uint8Array, { width, height }: ImageSize, signal?: AbortSignal): Promise<Uint8Array | undefined> {
  if (!width || !height || (bytes[17] & 0xc0) !== 0) return undefined;
  const imageType = bytes[2] & 7;
  const rle = (bytes[2] & 8) !== 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mapped = imageType === 1;
  const gray = imageType === 3;
  const indexDepth = bytes[16];
  const colorDepth = mapped ? bytes[7] : indexDepth;
  if (mapped && (bytes[1] !== 1 || (indexDepth !== 8 && indexDepth !== 16))) return undefined;
  if (!(gray ? [8, 16] : [15, 16, 24, 32]).includes(colorDepth)) return undefined;
  const paletteSize = bytes[1] === 1 ? view.getUint16(5, true) : 0;
  const paletteStart = 18 + bytes[0];
  const paletteFirst = view.getUint16(3, true);
  const colorBytes = Math.ceil(colorDepth / 8);
  const pixelBytes = Math.ceil(indexDepth / 8);
  let offset = paletteStart + paletteSize * Math.ceil(bytes[7] / 8);
  const count = width * height;
  const available = bytes.length - offset;
  const minBytes = rle ? Math.ceil(count / 128) * (pixelBytes + 1) : count * pixelBytes;
  if (available < minBytes) return undefined;

  // One zero filter byte per PNG row. Write directly into the top-down RGBA scanlines.
  const stride = 1 + width * 4;
  if (stride * height > DEFAULT_MAX_SINGLE_FILE_BYTES) return undefined;
  const rows = new Uint8Array(stride * height);
  const topDown = Boolean(bytes[17] & 0x20);
  const rightToLeft = Boolean(bytes[17] & 0x10);
  const hasAlpha = Boolean(bytes[17] & 0x0f);
  for (let pixel = 0; pixel < count;) {
    if (offset >= bytes.length) return undefined;
    const packet = rle ? bytes[offset++] : 0;
    const run = (packet & 0x7f) + 1;
    const repeat = Boolean(packet & 0x80);
    const end = offset + pixelBytes * (repeat ? 1 : run);
    if (pixel + run > count || end > bytes.length) return undefined;
    for (let i = 0; i < run; i++, pixel++) {
      let src = offset + (repeat ? 0 : i * pixelBytes);
      if (mapped) {
        const index = (pixelBytes === 1 ? bytes[src] : view.getUint16(src, true)) - paletteFirst;
        if (index < 0 || index >= paletteSize) return undefined;
        src = paletteStart + index * colorBytes;
      }
      const col = pixel % width;
      const row = Math.floor(pixel / width);
      const dst = (topDown ? row : height - 1 - row) * stride + 1 + (rightToLeft ? width - 1 - col : col) * 4;
      if (gray) {
        rows[dst] = rows[dst + 1] = rows[dst + 2] = bytes[src];
        rows[dst + 3] = colorBytes === 2 && hasAlpha ? bytes[src + 1] : 255;
      } else if (colorBytes === 2) {
        const color = view.getUint16(src, true);
        rows[dst] = Math.round(((color >>> 10) & 31) * 255 / 31);
        rows[dst + 1] = Math.round(((color >>> 5) & 31) * 255 / 31);
        rows[dst + 2] = Math.round((color & 31) * 255 / 31);
        rows[dst + 3] = hasAlpha && !(color & 0x8000) ? 0 : 255;
      } else {
        rows[dst] = bytes[src + 2];
        rows[dst + 1] = bytes[src + 1];
        rows[dst + 2] = bytes[src];
        rows[dst + 3] = colorBytes === 4 && hasAlpha ? bytes[src + 3] : 255;
      }
    }
    offset = end;
  }
  signal?.throwIfAborted();
  const compressed = await zlibDeflate(rows);
  const png = new Uint8Array(PNG_SIGNATURE.length + 3 * 12 + 13 + compressed.length);
  png.set(PNG_SIGNATURE);
  const pngView = new DataView(png.buffer);
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 6], 8);
  let cursor = PNG_SIGNATURE.length;
  for (const [type, content] of [['IHDR', header], ['IDAT', compressed], ['IEND', new Uint8Array()]] as const) {
    pngView.setUint32(cursor, content.length);
    for (let i = 0; i < 4; i++) png[cursor + 4 + i] = type.charCodeAt(i);
    png.set(content, cursor + 8);
    pngView.setUint32(cursor + 8 + content.length, crc32(png, cursor + 4, cursor + 8 + content.length));
    cursor += 12 + content.length;
  }
  return png;
}

interface PsdAsset {
  name: string;
  project: UnpackedLuminaProject;
  children: Map<string | null, LayerModel[]>;
  matched: boolean;
}

interface PsdCelCandidate {
  kind: 'psd';
  name: string;
  asset: PsdAsset;
  layer: LayerModel;
}

interface ImageCelCandidate {
  kind: 'image';
  name: string;
  path: string;
  bytes: Uint8Array;
  mime: string;
  size?: ImageSize;
  matched: boolean;
  unreadable?: boolean;
}

function imageTrackName(path: string, name: string, trackNames: readonly string[]): string | undefined {
  const parts = path.split(/[/\\]/);
  const parent = parts.at(-2)?.trim().toLowerCase();
  if (parent && trackNames.includes(parent)) return parent;
  const stem = stripExtension(name).toLowerCase();
  let best: string | undefined;
  for (const track of trackNames) {
    if (stripTrackPrefix(stem, track) !== stem && (!best || track.length > best.length)) best = track;
  }
  return best ?? (trackNames.length === 1 ? trackNames[0] : undefined);
}

async function celImageDataUrl(image: ImageCelCandidate, signal?: AbortSignal): Promise<string | undefined> {
  const { mime, bytes, size } = image;
  if (mime === 'image/x-tga' || mime === 'image/bmp') {
    const png = await bitmapPng(bytes, mime) ?? (
      mime === 'image/x-tga' && size ? await tgaPng(bytes, size, signal) : undefined
    );
    signal?.throwIfAborted();
    if (png) return imageDataUrl(png, 'image/png');
    if (mime === 'image/x-tga') return undefined;
  }
  return imageDataUrl(bytes, mime);
}

function positiveInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.max(1, Math.round(value)) : undefined;
}

function isPaperLayer(layer: LayerModel): boolean {
  // PSD has no dedicated paper layer kind. Recognize common paper labels in ungrouped sources.
  return /^(?:paper(?:[ _-]+layer)?|canvas paper|紙|紙張|纸张|用紙|用纸|ペーパー)$/i.test(layer.name.trim());
}

export async function importXdtsWithAssets(
  input: XdtsCombinedImportInput,
  signal?: AbortSignal,
): Promise<XdtsCombinedImportResult> {
  signal?.throwIfAborted();
  const timeline = parseXdts(input.xdts, { timeTableIndex: input.timeTableIndex });
  const { duration, tracks } = timeline;
  const summary: XdtsImportSummary = {
    trackCount: tracks.length,
    duration,
    matchedCels: 0,
    missingCels: [],
    unmatchedAssets: [],
    warnings: [...timeline.warnings],
  };
  const now = Date.now();
  const canvasId = `xdts_${now}`;
  const fps = positiveInteger(input.fps) ?? 24;
  const ordinaryLayers: LayerModel[] = [];
  const animationLayers: LayerModel[] = [];
  const layerPngDataUrls: UnpackedLuminaProject['layerPngDataUrls'] = {};
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = {};
  const vectorStrokes: UnpackedLuminaProject['vectorStrokes'] = {};
  const psdAssets: PsdAsset[] = [];
  const imageAssets: ImageCelCandidate[] = [];
  const imagesByTrack = new Map<string, ImageCelCandidate[]>();
  const trackNames = tracks.map(track => track.name.toLowerCase());
  let inferredWidth = 0;
  let inferredHeight = 0;
  let seq = 0;
  const nextLayerId = () => `xdts_layer_${++seq}`;

  for (const file of input.psdFiles ?? []) {
    signal?.throwIfAborted();
    const project = await unpackPsdProject(file.data, file.name, undefined, signal);
    signal?.throwIfAborted();
    const children = new Map<string | null, LayerModel[]>();
    for (const layer of project.layers) {
      const siblings = children.get(layer.parentId) ?? [];
      siblings.push(layer);
      children.set(layer.parentId, siblings);
    }
    psdAssets.push({ name: file.name, project, children, matched: false });
    inferredWidth = Math.max(inferredWidth, project.meta.canvas.width);
    inferredHeight = Math.max(inferredHeight, project.meta.canvas.height);
  }

  for (const file of input.imageFiles ?? []) {
    signal?.throwIfAborted();
    const bytes = file.data instanceof Uint8Array ? file.data
      : new Uint8Array(file.data instanceof ArrayBuffer ? file.data : await file.data.arrayBuffer());
    signal?.throwIfAborted();
    const path = file.relativePath || file.name;
    const name = baseName(file.name) || baseName(path);
    const { mime, size } = inspectImage(bytes, file);
    if (!mime || !bytes.length) {
      summary.unmatchedAssets.push(path);
      continue;
    }
    const width = positiveInteger(file.width) ?? positiveInteger(size?.width);
    const height = positiveInteger(file.height) ?? positiveInteger(size?.height);
    inferredWidth = Math.max(inferredWidth, width ?? 0);
    inferredHeight = Math.max(inferredHeight, height ?? 0);
    const trackName = imageTrackName(path, name, trackNames);
    const image: ImageCelCandidate = { kind: 'image', name, path, bytes, mime, size, matched: false };
    imageAssets.push(image);
    if (trackName !== undefined) {
      const images = imagesByTrack.get(trackName) ?? [];
      images.push(image);
      imagesByTrack.set(trackName, images);
    }
  }

  const movedCels = new Set<LayerModel>();
  const animatedContainers = new Map<LayerModel, LayerModel>();

  function makeLayer(name: string, layerType: LayerModel['layerType'], parentId: string | null, meta?: LayerMeta): LayerModel {
    return {
      id: nextLayerId(), canvasId, parentId, name, layerType,
      ownerId: 'local-artist', ownerDisplayName: '本機畫師',
      blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
      alphaLocked: false, clipToBelow: false, sortOrder: 0,
      aclMode: 'owner_only', isPublic: true, createdAt: now, updatedAt: now,
      ...(meta ? { meta } : {}),
    };
  }

  function copyPsdTree(
    asset: PsdAsset,
    original: LayerModel,
    parentId: string | null,
    layers: LayerModel[],
    cel?: { name: string; meta: NonNullable<LayerMeta['cel']> },
  ): LayerModel {
    const id = nextLayerId();
    const copy: LayerModel = {
      ...original, id, canvasId, parentId,
      ...(cel ? { name: cel.name, meta: { ...original.meta, cel: cel.meta } } : {}),
    };
    layers.push(copy);
    const png = asset.project.layerPngDataUrls[original.id];
    if (png) layerPngDataUrls[id] = png;
    const provider = asset.project.layerTileProviders?.[original.id];
    if (provider) layerTileProviders[id] = provider;
    const strokes = asset.project.vectorStrokes[original.id];
    if (strokes) vectorStrokes[id] = strokes.map(stroke => ({ ...stroke, layerId: id }));
    for (const child of asset.children.get(original.id) ?? []) {
      if (!movedCels.has(child)) copyPsdTree(asset, child, id, layers);
    }
    return copy;
  }

  for (const track of tracks) {
    signal?.throwIfAborted();
    const trackName = track.name.toLowerCase();
    const candidates: Array<PsdCelCandidate | ImageCelCandidate> = [];
    let container: LayerModel | undefined;
    for (const asset of psdAssets) {
      const roots = asset.children.get(null) ?? [];
      let celLayers: LayerModel[];
      if (psdAssets.length === 1) {
        container = roots.find(layer => layer.layerType === 'group' && layer.name.toLowerCase() === trackName);
        celLayers = container ? asset.children.get(container.id) ?? []
          : tracks.length === 1 ? roots.filter(layer => !isPaperLayer(layer)) : [];
      } else {
        celLayers = stripExtension(baseName(asset.name)).trim().toLowerCase() === trackName
          ? roots.filter(layer => !isPaperLayer(layer))
          : [];
      }
      for (const layer of celLayers) {
        if (layer.layerType !== 'mask' && layer.layerType !== 'adjustment') {
          candidates.push({ kind: 'psd', name: layer.name, asset, layer });
        }
      }
    }
    for (const image of imagesByTrack.get(trackName) ?? []) candidates.push(image);
    const folderMeta = { ...container?.meta, animation: { fps, length: duration } };
    const folder = makeLayer(track.name, 'group', null, folderMeta);
    if (container) animatedContainers.set(container, folder);
    animationLayers.push(folder);
    const firstCels = new Map<string, string>();
    let end = 0;

    for (const segment of track.segments) {
      signal?.throwIfAborted();
      const { startFrame, hold, celName, mark } = segment;
      const gapBefore = startFrame - end;
      end = startFrame + hold;
      const celMeta = { hold, ...(gapBefore > 0 ? { gapBefore } : {}), ...(mark ? { mark } : {}) };
      if (celName === null) {
        animationLayers.push(makeLayer(BLANK_CEL_NAME, 'group', folder.id, { cel: { ...celMeta, ref: '' } }));
        continue;
      }
      const firstId = firstCels.get(celName);
      if (firstId) {
        animationLayers.push(makeLayer(celName, 'group', folder.id, { cel: { ...celMeta, ref: firstId } }));
        continue;
      }

      let celLayer: LayerModel | undefined;
      for (;;) {
        let best: PsdCelCandidate | ImageCelCandidate | undefined;
        let score = 0;
        for (const candidate of candidates) {
          if (candidate.kind === 'psd' ? movedCels.has(candidate.layer) : candidate.matched || candidate.unreadable) continue;
          // Compare the image stem to the cel label, which can itself contain a dot.
          const assetLabel = candidate.kind === 'psd' ? candidate.name : stripExtension(candidate.name);
          const candidateScore = assetLabel === celName ? 6 : matchCelNameCandidate(celName, candidate.name, track.name);
          if (candidateScore <= score) continue;
          best = candidate;
          score = candidateScore;
        }
        if (!best) break;
        if (best.kind === 'psd') {
          celLayer = copyPsdTree(best.asset, best.layer, folder.id, animationLayers, { name: celName, meta: celMeta });
          movedCels.add(best.layer);
          best.asset.matched = true;
          break;
        }
        const url = await celImageDataUrl(best, signal);
        if (url) {
          celLayer = makeLayer(celName, 'raster', folder.id, { cel: celMeta });
          animationLayers.push(celLayer);
          layerPngDataUrls[celLayer.id] = url;
          best.matched = true;
          break;
        }
        best.unreadable = true;
        summary.warnings.push(`Could not decode XDTS image ${best.path}.`);
      }
      if (celLayer) {
        summary.matchedCels++;
      } else {
        celLayer = makeLayer(celName, 'raster', folder.id, { cel: celMeta });
        animationLayers.push(celLayer);
        summary.missingCels.push(`${track.name}/${celName}`);
      }
      firstCels.set(celName, celLayer.id);
    }
  }

  for (const asset of psdAssets) {
    if (!asset.matched) summary.unmatchedAssets.push(asset.name);
    for (const root of asset.children.get(null) ?? []) {
      signal?.throwIfAborted();
      if (movedCels.has(root)) continue;
      const animated = animatedContainers.get(root);
      const children = asset.children.get(root.id) ?? [];
      if (animated && children.every(child => child.layerType === 'mask' || movedCels.has(child))) {
        for (const mask of children.filter(child => child.layerType === 'mask')) {
          copyPsdTree(asset, mask, animated.id, animationLayers);
        }
      } else {
        copyPsdTree(asset, root, null, ordinaryLayers);
      }
    }
  }
  for (const image of imageAssets) {
    if (!image.matched) summary.unmatchedAssets.push(image.path);
  }

  const layers = tidyLayerModels(
    [...ordinaryLayers, ...animationLayers].map((layer, index) => ({ ...layer, sortOrder: (index + 1) * 10 })),
  ).layers;
  const firstPsd = psdAssets[0]?.project;
  const canvas = {
    id: canvasId,
    title: input.title?.trim() || timeline.name || stripExtension(baseName(input.xdtsFileName ?? '')).trim() || 'XDTS',
    width: positiveInteger(input.canvasWidth) ?? (inferredWidth || 1024),
    height: positiveInteger(input.canvasHeight) ?? (inferredHeight || 1024),
    bgColor: input.bgColor ?? firstPsd?.meta.canvas.bgColor ?? '#FFFFFF',
    dpi: clampDpi(positiveInteger(input.dpi) ?? firstPsd?.meta.canvas.dpi ?? 300),
  };
  return {
    timeline,
    summary,
    project: {
      meta: {
        schemaVersion: LUMINA_SCHEMA_VERSION,
        appVersion: LUMINA_APP_VERSION,
        format: 'lumina-drift-project',
        createdAt: now,
        updatedAt: now,
        canvas,
        layerCount: layers.length,
        checksum: '',
      },
      layers,
      layerPngDataUrls,
      layerTileProviders,
      vectorStrokes,
      previewDataUrl: null,
      xdtsImportSummary: summary,
    },
  };
}

function readInteropBundleFps(zip: JSZip): number | undefined {
  // JSZip loads the archive comment onto the instance, but omits it from the instance type.
  const comment = (zip as JSZip & { comment?: string | null }).comment;
  return comment?.startsWith(XDTS_BUNDLE_FPS_COMMENT_PREFIX)
    ? positiveInteger(Number(comment.slice(XDTS_BUNDLE_FPS_COMMENT_PREFIX.length)))
    : undefined;
}

function isXdtsArchiveAsset(entry: JSZip.JSZipObject, isInteropBundle: boolean): boolean {
  const parts = entry.name.split(/[/\\]/);
  return !entry.dir && !parts.some(part => part.toUpperCase() === '__MACOSX') &&
    !/\.(?:txt|md)$/i.test(entry.name) &&
    (isInteropBundle || extension(entry.name) === 'xdts' || !/^README/i.test(baseName(entry.name)));
}

export function isXdtsZipArchive(zip: JSZip): boolean {
  const isInteropBundle = readInteropBundleFps(zip) !== undefined;
  return Object.values(zip.files).some(entry => isXdtsArchiveAsset(entry, isInteropBundle) && extension(entry.name) === 'xdts');
}

export async function unpackXdtsArchiveZip(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  opts?: { fps?: number; title?: string },
  signal?: AbortSignal,
): Promise<XdtsCombinedImportResult> {
  signal?.throwIfAborted();
  const { zip, budget } = await loadSafeZipArchive(data);
  signal?.throwIfAborted();
  const bundleFps = readInteropBundleFps(zip);
  const entries = Object.values(zip.files).filter(entry => isXdtsArchiveAsset(entry, bundleFps !== undefined));
  const timeSheets = entries.filter(entry => extension(entry.name) === 'xdts');
  const archiveStem = stripExtension(baseName(fileName ?? '')).toLowerCase();
  const timeSheet = timeSheets.find(entry => stripExtension(baseName(entry.name)).toLowerCase() === archiveStem) ?? timeSheets[0];
  if (!timeSheet) throw new Error('ZIP contains no XDTS time sheet.');
  const xdts = await budget.readUint8Array(timeSheet);
  const psdFiles: XdtsPsdSource[] = [];
  const imageFiles: XdtsImageSource[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    const ext = extension(entry.name);
    if (ext === 'psd') {
      psdFiles.push({ name: entry.name, data: await budget.readUint8Array(entry) });
    } else if (IMAGE_MIME_TYPES.has(ext)) {
      imageFiles.push({ name: baseName(entry.name), relativePath: entry.name, data: await budget.readUint8Array(entry) });
    }
  }
  return importXdtsWithAssets({
    ...opts, fps: opts?.fps ?? bundleFps, xdts, xdtsFileName: timeSheet.name, psdFiles, imageFiles,
  }, signal);
}
