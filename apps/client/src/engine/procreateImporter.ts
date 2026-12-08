import {
  clampDpi, compressTileBuffer, DEFAULT_TILE_SIZE, getTileBounds,
  type BlendMode, type LayerModel, type TileData,
} from '@atelier/shared';
import type JSZip from 'jszip';
import type { Translations } from '../locales/types';
import { BplistError, parseBplist, resolveKeyedArchive } from './bplistReader';
import { clampImportedCanvasDimensions, MAX_IMPORT_CANVAS_DIM } from './kraDecoder';
import type { UnpackedLuminaProject } from './LuminaProjectEngine';
import { decodePngToRgba, inspectOraPreviewPng, OraSafetyError } from './oraCodecCore';
import { assertSafeZipEntryPath, loadSafeZipArchive, ZipSafetyError, type ZipReadBudget } from './zipSafeGuard';

const DOCUMENT_ARCHIVE = 'Document.archive';
const THUMBNAIL_PATH = 'QuickLook/Thumbnail.png';
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;

export function isProcreateZipArchive(zip: JSZip): boolean {
  return Boolean(zip.file(DOCUMENT_ARCHIVE) || (zip.file(THUMBNAIL_PATH)
    && !zip.file('stack.xml') && !zip.file('maindoc.xml') && !zip.file('project.json')));
}

class ChunkDecodeError extends Error {}

/** Shared bounds checks for the two raw block formats. */
class ChunkReader {
  private inputPosition = 0;
  private outputPosition = 0;
  private readonly output: Uint8Array;

  constructor(private readonly input: Uint8Array, expectedLength: number) {
    if (!Number.isSafeInteger(expectedLength) || expectedLength < 0 || expectedLength > MAX_CHUNK_BYTES
      || expectedLength > input.length * 255 + 32) {
      throw new ChunkDecodeError('Invalid chunk output size.');
    }
    this.output = new Uint8Array(expectedLength);
  }

  get atEnd(): boolean {
    return this.inputPosition === this.input.length;
  }

  readByte(): number {
    if (this.atEnd) throw new ChunkDecodeError('Truncated chunk.');
    return this.input[this.inputPosition++];
  }

  readExtendedLength(base: number, continuation: number, increment: number): number {
    let length = base;
    let byte = this.readByte();
    while (byte === continuation) {
      length += increment;
      this.checkOutputLength(length);
      byte = this.readByte();
    }
    return length + byte;
  }

  private checkOutputLength(length: number): void {
    if (length > this.output.length - this.outputPosition) throw new ChunkDecodeError('Chunk output overrun.');
  }

  copyLiterals(length: number): void {
    this.checkOutputLength(length);
    if (length > this.input.length - this.inputPosition) throw new ChunkDecodeError('Truncated chunk literals.');
    this.output.set(this.input.subarray(this.inputPosition, this.inputPosition + length), this.outputPosition);
    this.inputPosition += length;
    this.outputPosition += length;
  }

  copyMatch(distance: number, length: number): void {
    this.checkOutputLength(length);
    if (distance < 1 || distance > this.outputPosition) throw new ChunkDecodeError('Invalid chunk back-reference.');
    const end = this.outputPosition + length;
    let from = this.outputPosition - distance;
    while (this.outputPosition < end) this.output[this.outputPosition++] = this.output[from++];
  }

  finish(): Uint8Array {
    if (!this.atEnd || this.outputPosition !== this.output.length) throw new ChunkDecodeError('Chunk size mismatch.');
    return this.output;
  }
}

export function decompressLz4Block(input: Uint8Array, expectedLength: number): Uint8Array {
  const block = new ChunkReader(input, expectedLength);
  while (!block.atEnd) {
    const token = block.readByte();
    const literalLength = token >>> 4;
    block.copyLiterals(literalLength === 15 ? block.readExtendedLength(15, 255, 255) : literalLength);
    if (block.atEnd) break;
    const distance = block.readByte() | (block.readByte() << 8);
    const matchLength = token & 15;
    block.copyMatch(distance, 4 + (matchLength === 15 ? block.readExtendedLength(15, 255, 255) : matchLength));
  }
  return block.finish();
}

export function decompressLzo1x(input: Uint8Array, expectedLength: number): Uint8Array {
  const block = new ChunkReader(input, expectedLength);
  // State 0 permits a standalone literal run. State 4 follows a full literal run.
  // States 1–3 follow that many literals appended to a match.
  let state = 0;
  if (input[0] > 17) {
    const length = block.readByte() - 17;
    block.copyLiterals(length);
    state = Math.min(4, length);
  }
  while (true) {
    const token = block.readByte();
    let length: number;
    let distance: number;
    let tail = token & 3;
    if (token >= 64) {
      length = (token >>> 5) + 1;
      distance = 1 + ((token >>> 2) & 7) + block.readByte() * 8;
    } else if (token >= 32) {
      const inline = token & 31;
      length = 2 + (inline || block.readExtendedLength(31, 0, 255));
      const low = block.readByte();
      tail = low & 3;
      distance = 1 + (low >>> 2) + block.readByte() * 64;
    } else if (token >= 16) {
      const inline = token & 7;
      length = 2 + (inline || block.readExtendedLength(7, 0, 255));
      const low = block.readByte();
      tail = low & 3;
      const offset = (token & 8) * 2048 + (low >>> 2) + block.readByte() * 64;
      if (offset === 0) {
        if (length !== 3) throw new ChunkDecodeError('Invalid LZO end marker.');
        return block.finish();
      }
      distance = 0x4000 + offset;
    } else if (state === 0) {
      block.copyLiterals(3 + (token || block.readExtendedLength(15, 0, 255)));
      state = 4;
      continue;
    } else {
      length = state === 4 ? 3 : 2;
      distance = (state === 4 ? 0x801 : 1) + (token >>> 2) + block.readByte() * 4;
    }
    block.copyMatch(distance, length);
    block.copyLiterals(tail);
    state = tail;
  }
}

function isLzfse(input: Uint8Array): boolean {
  return input[0] === 0x62 && input[1] === 0x76 && input[2] === 0x78
    && (input[3] === 0x32 || input[3] === 0x2d || input[3] === 0x6e || input[3] === 0x31);
}

const BLEND_MODES: readonly (BlendMode | undefined)[] = [
  'normal', 'multiply', 'screen', 'add', 'lighten', 'exclusion', 'difference', 'subtract', 'linear_burn',
  'color_dodge', 'color_burn', 'overlay', 'hard_light', 'color', 'luminosity', 'hue', 'saturation', 'soft_light',
  undefined, 'darken', 'lighter_color', 'darker_color', 'divide', 'vivid_light', 'linear_light', 'pin_light', 'hard_mix',
];
const BLEND_NAMES = new Map(BLEND_MODES.flatMap(mode => mode ? [[mode.replace(/_/g, ''), mode] as const] : []));

export function mapProcreateBlendMode(blend: number | string | null | undefined): BlendMode {
  if (typeof blend === 'number') return BLEND_MODES[blend] ?? 'normal';
  if (typeof blend !== 'string') return 'normal';
  const name = blend.trim().toLowerCase();
  if (/^\d+$/.test(name)) return BLEND_MODES[Number(name)] ?? 'normal';
  return BLEND_NAMES.get(name.replace(/[\s_-]+/g, '')) ?? 'normal';
}

type UnsupportedFeature = 'text' | 'video' | '3d' | 'other';
type ChunkIssue = 'unsupported_chunk_compression' | 'corrupted_chunk';

export type ProcreateImportSummaryItem =
  | { code: 'missing_document_archive' }
  | { code: 'invalid_document_archive' }
  | { code: 'fallback_thumbnail_layer' }
  | { code: 'unsupported_chunk_compression'; layerName: string; count: number }
  | { code: 'corrupted_chunk'; layerName: string; count: number }
  | { code: 'unsupported_layer_feature'; layerName: string; feature: UnsupportedFeature };

export interface ProcreateImportSummary {
  fallbackToThumbnail: boolean;
  skipped: ProcreateImportSummaryItem[];
}

export type ProcreateImportSummaryLabels = Pick<Translations['navbar'],
  | 'procreateSummaryMissingArchive' | 'procreateSummaryInvalidArchive' | 'procreateSummaryFallbackThumbnail'
  | 'procreateSummaryUnsupportedCompression' | 'procreateSummaryCorruptedChunk' | 'procreateSummaryUnsupportedFeature'
  | 'procreateSummaryFeatureText' | 'procreateSummaryFeatureVideo'
  | 'procreateSummaryFeature3d' | 'procreateSummaryFeatureOther'
>;

function isUnsupportedFeature(value: unknown): value is UnsupportedFeature {
  return value === 'text' || value === 'video' || value === '3d' || value === 'other';
}

export function formatProcreateImportSummaryItem(
  item: ProcreateImportSummaryItem, labels: ProcreateImportSummaryLabels,
): string {
  switch (item.code) {
    case 'missing_document_archive': return labels.procreateSummaryMissingArchive;
    case 'invalid_document_archive': return labels.procreateSummaryInvalidArchive;
    case 'fallback_thumbnail_layer': return labels.procreateSummaryFallbackThumbnail;
    case 'unsupported_chunk_compression':
    case 'corrupted_chunk': {
      const label = item.code === 'corrupted_chunk'
        ? labels.procreateSummaryCorruptedChunk : labels.procreateSummaryUnsupportedCompression;
      return label.replace(/\{(name|count)\}/g, (_, key: string) => key === 'name' ? item.layerName : String(item.count));
    }
    case 'unsupported_layer_feature': {
      const features = {
        text: labels.procreateSummaryFeatureText, video: labels.procreateSummaryFeatureVideo,
        '3d': labels.procreateSummaryFeature3d, other: labels.procreateSummaryFeatureOther,
      };
      return labels.procreateSummaryUnsupportedFeature.replace(/\{(name|feature)\}/g,
        (_, key: string) => key === 'name' ? item.layerName : features[item.feature]);
    }
  }
}

export function formatProcreateImportSummaryLines(
  summary: ProcreateImportSummary, labels: ProcreateImportSummaryLabels, maxItems = 8,
): string[] {
  const fallback = summary.fallbackToThumbnail || summary.skipped.some(item => item.code === 'fallback_thumbnail_layer');
  const issues = summary.skipped.filter(item => item.code !== 'fallback_thumbnail_layer');
  const limit = Math.max(0, Math.floor(maxItems));
  const lines = issues.slice(0, limit).map(item => `・${formatProcreateImportSummaryItem(item, labels)}`);
  if (fallback) lines.push(`・${labels.procreateSummaryFallbackThumbnail}`);
  if (issues.length > limit) lines.push(`… (+${issues.length - limit})`);
  return lines;
}

const SUMMARY_NOTE_PREFIX = '__procreate_item__:';

export function encodeProcreateSummaryItemForNote(item: ProcreateImportSummaryItem): string {
  return SUMMARY_NOTE_PREFIX + JSON.stringify(item);
}

export function decodeProcreateSummaryItemFromNote(raw: string): ProcreateImportSummaryItem | null {
  if (!raw.startsWith(SUMMARY_NOTE_PREFIX)) return null;
  try {
    const item = asRecord(JSON.parse(raw.slice(SUMMARY_NOTE_PREFIX.length)));
    if (!item) return null;
    const { code, layerName, count, feature } = item;
    if (code === 'missing_document_archive' || code === 'invalid_document_archive' || code === 'fallback_thumbnail_layer') {
      return { code };
    }
    if (typeof layerName !== 'string') return null;
    if (code === 'unsupported_layer_feature' && isUnsupportedFeature(feature)) return { code, layerName, feature };
    if ((code === 'unsupported_chunk_compression' || code === 'corrupted_chunk')
      && typeof count === 'number' && Number.isSafeInteger(count) && count > 0) return { code, layerName, count };
  } catch {
    return null;
  }
  return null;
}

type PlistRecord = Record<string, unknown>;

function asRecord(value: unknown): PlistRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype ? value as PlistRecord : undefined;
}

function asList(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : value instanceof Set ? [...value] : undefined;
}

function numberValue(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  const number = numberValue(value);
  return number !== undefined && Number.isInteger(number) && number > 0 && number <= 0x7fffffff ? number : undefined;
}

function flag(value: unknown): boolean {
  return value === true || value === 1;
}

function canvasSize(value: unknown): { width: number; height: number } | undefined {
  const pair = typeof value === 'string' ? /^\s*\{\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\}\s*$/.exec(value) : null;
  const record = asRecord(value);
  const parseDimension = (dimension: unknown) => {
    const number = numberValue(dimension);
    return number === undefined ? undefined : positiveInteger(Math.round(number));
  };
  const width = parseDimension(pair?.[1] ?? record?.width);
  const height = parseDimension(pair?.[2] ?? record?.height);
  return width && height ? { width, height } : undefined;
}

function documentBackground(document: PlistRecord): string {
  if (flag(document.backgroundHidden)) return 'transparent';
  const color = document.backgroundColor;
  let channels: unknown[];
  if (color instanceof Uint8Array && color.byteLength === 16) {
    const view = new DataView(color.buffer, color.byteOffset, color.byteLength);
    const read = (littleEndian: boolean) => [0, 4, 8, 12].map(at => view.getFloat32(at, littleEndian));
    // Prefer native little-endian floats when both interpretations look plausible.
    const score = (values: number[]) => values.reduce((total, value) => total
      + (!Number.isFinite(value) || value < 0 || value > 1 ? 8 : value > 0 && value < 1e-6 ? 1 : 0), 0);
    const littleEndian = read(true);
    const bigEndian = read(false);
    channels = score(littleEndian) <= score(bigEndian) ? littleEndian : bigEndian;
  } else if (Array.isArray(color) && color.length === 4) {
    channels = color;
  } else {
    const props = asRecord(color);
    if (!props) return '#FFFFFF';
    channels = [props.r, props.g, props.b, props.a];
  }
  const values = channels.map(numberValue);
  if (!values.every((value): value is number => value !== undefined)) return '#FFFFFF';
  const rgba = values.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255));
  const hex = rgba.slice(0, rgba[3] === 255 ? 3 : 4).map(value => value.toString(16).padStart(2, '0'));
  return '#' + hex.join('').toUpperCase();
}

function layerFeature(layer: PlistRecord, className: string): UnsupportedFeature | undefined {
  const kind = [className, layer.layerType, layer.type, layer.feature]
    .filter((value): value is string => typeof value === 'string').join(' ').toLowerCase();
  if (/text/.test(kind) || layer.text || flag(layer.isTextLayer)) return 'text';
  if (/video/.test(kind) || layer.video || flag(layer.isVideoLayer)) return 'video';
  if (/3d|mesh|material/.test(kind) || flag(layer.is3D)) return '3d';
  if (/vector|adjustment|effect|other/.test(kind)
    || (className && !/^(?:.*\.)?Silica(?:Layer|Group)$/i.test(className))) return 'other';
  return undefined;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function makeAxis(sourceSize: number, contentSize: number, reversed: boolean) {
  const edge = (value: number) => Math.ceil((2 * value * contentSize - sourceSize) / (2 * sourceSize));
  // The same pixel-center rule determines both the chunk boundaries and the sample coordinates.
  const samples = new Int32Array(contentSize);
  for (let i = 0; i < contentSize; i++) {
    const source = Math.floor(((2 * i + 1) * sourceSize) / (2 * contentSize));
    samples[i] = reversed ? sourceSize - 1 - source : source;
  }
  return {
    samples,
    range: (start: number, end: number) => reversed
      ? [edge(sourceSize - end), edge(sourceSize - start)] as const : [edge(start), edge(end)] as const,
  };
}

function makeGeometry(
  srcWidth: number, srcHeight: number, orientation = 1, flipX = false, flipY = false,
) {
  const swapped = orientation === 3 || orientation === 4;
  const orientedWidth = swapped ? srcHeight : srcWidth;
  const orientedHeight = swapped ? srcWidth : srcHeight;
  const { width, height, scale } = clampImportedCanvasDimensions(orientedWidth, orientedHeight);
  // Padding for small canvases stays outside the raster. Flips use the displayed axes after rotation.
  const x = makeAxis(orientedWidth, Math.max(1, Math.round(orientedWidth * scale)),
    (orientation === 2 || orientation === 3) !== flipX);
  const y = makeAxis(orientedHeight, Math.max(1, Math.round(orientedHeight * scale)),
    (orientation === 2 || orientation === 4) !== flipY);
  return {
    width, height, swapped, xSamples: x.samples, ySamples: y.samples,
    destRect: (source: Rect): Rect => {
      const [left, right] = swapped ? x.range(source.top, source.bottom) : x.range(source.left, source.right);
      const [top, bottom] = swapped ? y.range(source.left, source.right) : y.range(source.top, source.bottom);
      return { left, top, right, bottom };
    },
  };
}

type RasterGeometry = ReturnType<typeof makeGeometry>;

interface ZipChunk {
  col: number;
  row: number;
  entries: JSZip.JSZipObject[];
}

function indexChunks(zip: JSZip): Map<string, Map<string, ZipChunk>> {
  const index = new Map<string, Map<string, ZipChunk>>();
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const match = /^([^/\\]+)\/(\d+)~(\d+)\.(chunk|lz4)$/.exec(entry.name);
    if (!match) continue;
    const [, uuid, rawCol, rawRow, extension] = match;
    const col = Number(rawCol);
    const row = Number(rawRow);
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row)) continue;
    assertSafeZipEntryPath(entry.name);
    let byCoordinate = index.get(uuid);
    if (!byCoordinate) index.set(uuid, byCoordinate = new Map());
    const key = `${col}~${row}`;
    let chunk = byCoordinate.get(key);
    if (!chunk) byCoordinate.set(key, chunk = { col, row, entries: [] });
    if (extension === 'lz4') chunk.entries.unshift(entry);
    else chunk.entries.push(entry);
  }
  return index;
}

interface RasterBlock {
  source: Rect;
  dest: Rect;
  width: number;
  height: number;
}

interface RasterChunk extends RasterBlock {
  entries: JSZip.JSZipObject[];
}

type ChunkIssueItem = Extract<ProcreateImportSummaryItem, { code: ChunkIssue }>;

interface RasterSource {
  layerId: string;
  name: string;
  mask: boolean;
  chunks: RasterChunk[];
  rejected: Set<string>;
  issues: Map<ChunkIssue, ChunkIssueItem>;
  firstDecoded?: { chunk: RasterChunk; bytes: Uint8Array };
}

function makeRasterSource(
  layer: LayerModel, uuid: unknown, tileSize: number, srcWidth: number, srcHeight: number,
  geometry: RasterGeometry, index: ReturnType<typeof indexChunks>,
): RasterSource {
  const chunks: RasterChunk[] = [];
  const files = typeof uuid === 'string' ? index.get(uuid) : undefined;
  for (const { col, row, entries } of files?.values() ?? []) {
    if (col >= Math.ceil(srcWidth / tileSize) || row >= Math.ceil(srcHeight / tileSize)) continue;
    const left = col * tileSize;
    const bottom = srcHeight - row * tileSize;
    const width = Math.min(tileSize, srcWidth - left);
    const height = Math.min(tileSize, bottom);
    const source = { left, top: bottom - height, right: left + width, bottom };
    chunks.push({ source, dest: geometry.destRect(source), width, height, entries });
  }
  chunks.sort((a, b) => a.dest.top - b.dest.top || a.dest.left - b.dest.left);
  return {
    layerId: layer.id, name: layer.name, mask: layer.layerType === 'mask', chunks,
    rejected: new Set(), issues: new Map(),
  };
}

async function readEntry(
  entry: JSZip.JSZipObject | null, budget: ZipReadBudget, signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  if (!entry) return undefined;
  signal?.throwIfAborted();
  try {
    const bytes = await budget.readUint8Array(entry);
    signal?.throwIfAborted();
    return bytes;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ZipSafetyError) throw error;
    return undefined;
  }
}

function decodeChunk(bytes: Uint8Array, pixels: number, mask: boolean, lz4: boolean): Uint8Array | undefined {
  const lengths = mask ? [pixels * 4, pixels] : [pixels * 4];
  const decoders = lz4 ? [decompressLz4Block, decompressLzo1x] : [decompressLzo1x, decompressLz4Block];
  if (!lz4 && lengths.includes(bytes.length) && bytes.length <= MAX_CHUNK_BYTES) return bytes;
  for (const decode of decoders) {
    for (const length of lengths) {
      try {
        return decode(bytes, length);
      } catch (error) {
        if (!(error instanceof ChunkDecodeError)) throw error;
      }
    }
  }
  return undefined;
}

async function loadChunk(
  chunk: RasterChunk, source: RasterSource, summary: ProcreateImportSummary, budget: ZipReadBudget, signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  if (source.firstDecoded?.chunk === chunk) {
    const { bytes } = source.firstDecoded;
    source.firstDecoded = undefined;
    return bytes;
  }
  for (const entry of chunk.entries) {
    if (source.rejected.has(entry.name)) continue;
    const bytes = await readEntry(entry, budget, signal);
    let code: ChunkIssue = 'corrupted_chunk';
    if (bytes && isLzfse(bytes)) {
      code = 'unsupported_chunk_compression';
    } else if (bytes) {
      const decoded = decodeChunk(bytes, chunk.width * chunk.height, source.mask, entry.name.endsWith('.lz4'));
      if (decoded) return decoded;
    }
    source.rejected.add(entry.name);
    const issue = source.issues.get(code);
    if (issue) {
      issue.count++;
    } else {
      const item = { code, layerName: source.name, count: 1 };
      source.issues.set(code, item);
      summary.skipped.push(item);
    }
  }
  return undefined;
}

interface TileBuffer {
  bounds: ReturnType<typeof getTileBounds>;
  pixels: Uint8Array;
}

function writeBlock(
  tile: TileBuffer, block: RasterBlock, bytes: Uint8Array, geometry: RasterGeometry, bottomUp: boolean, mask: boolean,
  alphaOnly: boolean,
): void {
  const { bounds, pixels } = tile;
  const { source, dest, width, height } = block;
  const stride = mask && bytes.length === width * height ? 1 : 4;
  for (let y = Math.max(dest.top, bounds.y); y < Math.min(dest.bottom, bounds.y + bounds.height); y++) {
    const sy = geometry.ySamples[y];
    for (let x = Math.max(dest.left, bounds.x); x < Math.min(dest.right, bounds.x + bounds.width); x++) {
      const sx = geometry.xSamples[x];
      const localX = (geometry.swapped ? sy : sx) - source.left;
      const localY = (geometry.swapped ? sx : sy) - source.top;
      const row = bottomUp ? height - 1 - localY : localY;
      const input = (row * width + localX) * stride;
      const output = ((y - bounds.y) * bounds.width + x - bounds.x) * 4;
      if (mask) {
        const alpha = bytes[input + stride - 1];
        const coverage = stride === 1 || alphaOnly ? alpha
          : Math.round((0.299 * bytes[input] + 0.587 * bytes[input + 1] + 0.114 * bytes[input + 2]) * alpha / 255);
        pixels[output] = pixels[output + 1] = pixels[output + 2] = coverage;
        pixels[output + 3] = 255;
      } else {
        const alpha = bytes[input + 3];
        if (!alpha) continue;
        pixels[output] = Math.round(bytes[input] * alpha / 255);
        pixels[output + 1] = Math.round(bytes[input + 1] * alpha / 255);
        pixels[output + 2] = Math.round(bytes[input + 2] * alpha / 255);
        pixels[output + 3] = alpha;
      }
    }
  }
}

function isAlphaOnlyMask(bytes: Uint8Array, block: RasterBlock): boolean {
  if (bytes.length !== block.width * block.height * 4) return false;
  let hasNonOpaqueAlpha = false;
  for (let i = 0; i < bytes.length; i += 4) {
    if (bytes[i] || bytes[i + 1] || bytes[i + 2]) return false;
    hasNonOpaqueAlpha ||= bytes[i + 3] !== 255;
  }
  return hasNonOpaqueAlpha;
}

async function decodeRaster<Block extends RasterBlock>(
  blocks: readonly Block[], read: (block: Block) => Promise<Uint8Array | undefined>,
  geometry: RasterGeometry, bottomUp: boolean, mask: boolean, signal?: AbortSignal,
): Promise<TileData[]> {
  const size = DEFAULT_TILE_SIZE;
  const columns = Math.ceil(geometry.width / size);
  function* tileKeys({ left, top, right, bottom }: Rect): Generator<number> {
    if (left >= right || top >= bottom) return;
    for (let row = Math.floor(top / size); row * size < bottom; row++) {
      for (let col = Math.floor(left / size); col * size < right; col++) yield row * columns + col;
    }
  }

  // Compress each output tile as soon as its final source chunk has been handled.
  const lastBlock = new Map<number, number>();
  blocks.forEach((block, i) => {
    for (const key of tileKeys(block.dest)) lastBlock.set(key, i);
  });
  const pending = new Map<number, TileBuffer>();
  const tiles: TileData[] = [];
  for (let i = 0; i < blocks.length; i++) {
    signal?.throwIfAborted();
    const block = blocks[i];
    const bytes = await read(block);
    signal?.throwIfAborted();
    const alphaOnly = Boolean(mask && bytes && isAlphaOnlyMask(bytes, block));
    for (const key of tileKeys(block.dest)) {
      const col = key % columns;
      const row = Math.floor(key / columns);
      let tile = pending.get(key);
      if (bytes) {
        if (!tile) {
          const bounds = getTileBounds(col, row, size, geometry.width, geometry.height);
          const pixels = new Uint8Array(bounds.width * bounds.height * 4);
          if (mask) for (let j = 3; j < pixels.length; j += 4) pixels[j] = 255;
          pending.set(key, tile = { bounds, pixels });
        }
        writeBlock(tile, block, bytes, geometry, bottomUp, mask, alphaOnly);
      }
      if (tile && lastBlock.get(key) === i) {
        pending.delete(key);
        const { bounds, pixels } = tile;
        if (!mask && !pixels.some((value, at) => (at & 3) === 3 && value !== 0)) continue;
        const compressed = compressTileBuffer(pixels, 'lz4');
        tiles.push({ col, row, width: bounds.width, height: bounds.height, ...compressed, byteLength: compressed.data.byteLength });
      }
    }
  }
  return tiles.sort((a, b) => a.row - b.row || a.col - b.col);
}

function pngDataUrl(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 0x6000))));
  }
  return 'data:image/png;base64,' + parts.join('');
}

function deferredTiles(decode: () => Promise<TileData[]>): () => Promise<TileData[]> {
  let pending: Promise<TileData[]> | undefined;
  let cached: WeakRef<TileData[]> | undefined;
  return () => {
    const tiles = cached?.deref();
    if (tiles) return Promise.resolve(tiles);
    return pending ??= decode().then(result => {
      cached = new WeakRef(result);
      return result;
    }).finally(() => { pending = undefined; });
  };
}

export async function unpackProcreateProject(
  data: Blob | ArrayBuffer | Uint8Array, fileName?: string, signal?: AbortSignal,
): Promise<UnpackedLuminaProject> {
  signal?.throwIfAborted();
  const { zip, budget } = await loadSafeZipArchive(data);
  signal?.throwIfAborted();
  const summary: ProcreateImportSummary = { fallbackToThumbnail: false, skipped: [] };

  let thumbnail = await readEntry(zip.file(THUMBNAIL_PATH), budget, signal);
  if (thumbnail && thumbnail.length <= MAX_PREVIEW_BYTES) {
    try {
      inspectOraPreviewPng(thumbnail, MAX_IMPORT_CANVAS_DIM);
    } catch (error) {
      if (!(error instanceof OraSafetyError)) throw error;
      thumbnail = undefined;
    }
  } else {
    thumbnail = undefined;
  }

  const archive = zip.file(DOCUMENT_ARCHIVE);
  let document: PlistRecord | undefined;
  if (archive) {
    const bytes = await readEntry(archive, budget, signal);
    if (bytes) {
      try {
        document = asRecord(resolveKeyedArchive(parseBplist(bytes)));
      } catch (error) {
        if (!(error instanceof BplistError)) throw error;
      }
    }
  }
  const dimensions = document && canvasSize(document.size);
  const validLayers = document && (Array.isArray(document.layers) || document.layers instanceof Set);
  if (!archive) summary.skipped.push({ code: 'missing_document_archive' });
  else if (!dimensions || !validLayers) {
    summary.skipped.push({ code: 'invalid_document_archive' });
    document = undefined;
  }

  const now = Date.now();
  const canvasId = `procreate_${now}`;
  const inputName = fileName || (typeof File !== 'undefined' && data instanceof File ? data.name : undefined);
  const title = inputName?.split(/[/\\]/).pop()?.replace(/\.procreate$/i, '').trim().slice(0, 64) || 'Imported project';
  const srcWidth = dimensions?.width ?? 1024;
  const srcHeight = dimensions?.height ?? 1024;
  const dpi = clampDpi(numberValue(document?.DPI) ?? numberValue(document?.dpi) ?? numberValue(document?.SilicaDocumentDPIKey));
  const bgColor = documentBackground(document ?? {});
  const tileSize = positiveInteger(document?.tileSize) ?? DEFAULT_TILE_SIZE;
  let geometry = makeGeometry(srcWidth, srcHeight, numberValue(document?.orientation), flag(document?.flippedHorizontally),
    flag(document?.flippedVertically));

  const layers: LayerModel[] = [];
  const providers: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);
  const sources: RasterSource[] = [];
  const index = document ? indexChunks(zip) : new Map<string, Map<string, ZipChunk>>();
  const seen = new WeakSet<object>();
  const usedUuids = new Set<string>();

  function addLayer(node: PlistRecord, layerType: LayerModel['layerType'], name: string, parentId: string | null): LayerModel {
    const order = layers.length + 1;
    const blend = node.extendedBlend ?? node.blend;
    const layer: LayerModel = {
      id: `${canvasId}_layer_${order}`, canvasId, parentId, name, layerType, ownerId: 'local-artist',
      blendMode: mapProcreateBlendMode(typeof blend === 'string' || typeof blend === 'number' ? blend : undefined),
      opacity: Math.max(0, Math.min(1, numberValue(node.opacity) ?? 1)),
      isVisible: !flag(node.hidden), isLocked: flag(node.locked),
      alphaLocked: flag(node.alphaLocked) || flag(node.preserveAlpha), clipToBelow: node.clipped === true,
      sortOrder: order * 10, aclMode: 'owner_only', isPublic: true, createdAt: now, updatedAt: now,
    };
    layers.push(layer);
    return layer;
  }

  function addSource(layer: LayerModel, node: PlistRecord): boolean {
    if (typeof node.UUID !== 'string' || !index.has(node.UUID) || usedUuids.has(node.UUID)) return false;
    usedUuids.add(node.UUID);
    const source = makeRasterSource(layer, node.UUID, positiveInteger(node.tileSize) ?? tileSize,
      srcWidth, srcHeight, geometry, index);
    if (!source.chunks.length) return false;
    sources.push(source);
    return true;
  }

  function walk(nodes: unknown, parentId: string | null): void {
    if (!(Array.isArray(nodes) || nodes instanceof Set) || seen.has(nodes)) return;
    seen.add(nodes);
    const items = asList(nodes)!;
    for (let i = items.length - 1; i >= 0; i--) {
      const node = asRecord(items[i]);
      if (!node || seen.has(node)) continue;
      seen.add(node);
      const className = typeof node.__class === 'string' ? node.__class : '';
      const isGroup = /(?:^|\.)SilicaGroup$/i.test(className) || Array.isArray(node.children) || node.children instanceof Set;
      const name = typeof node.name === 'string' && node.name.trim()
        ? node.name.trim() : `${isGroup ? 'Group' : 'Layer'} ${layers.length + 1}`;
      const feature = layerFeature(node, className);
      if (feature) summary.skipped.push({ code: 'unsupported_layer_feature', layerName: name, feature });
      const layer = addLayer(node, isGroup ? 'group' : 'raster', name, parentId);
      if (isGroup) walk(node.children, layer.id);
      else if (!addSource(layer, node) && feature) {
        layers.pop();
        continue;
      }
      const mask = asRecord(node.mask);
      if (mask && typeof mask.UUID === 'string' && mask.UUID) {
        const maskName = typeof mask.name === 'string' ? mask.name.trim() : '';
        const maskLayer = addLayer(mask, 'mask', maskName || 'Layer mask', layer.id);
        if (!addSource(maskLayer, mask)) maskLayer.isVisible = false;
      }
    }
  }
  walk(document?.layers, null);

  // Only probe until the first raster chunk decodes. Keep it for its provider so it uses the ZIP budget once.
  let hasRaster = false;
  if (thumbnail) {
    probe: for (const source of sources) {
      if (source.mask) continue;
      for (const chunk of source.chunks) {
        const bytes = await loadChunk(chunk, source, summary, budget, signal);
        if (!bytes) continue;
        source.firstDecoded = { chunk, bytes };
        hasRaster = true;
        break probe;
      }
    }
    if (!hasRaster) {
      try {
        const image = await decodePngToRgba(thumbnail, { maxDecodedBytes: MAX_CHUNK_BYTES });
        signal?.throwIfAborted();
        geometry = makeGeometry(image.width, image.height);
        layers.length = 0;
        sources.length = 0;
        const layer = addLayer({}, 'raster', 'Thumbnail reference', null);
        const source = { left: 0, top: 0, right: image.width, bottom: image.height };
        const block = { source, dest: geometry.destRect(source), width: image.width, height: image.height };
        providers[layer.id] = deferredTiles(() => decodeRaster([block], async () => image.rgba, geometry, false, false, signal));
        summary.fallbackToThumbnail = true;
        summary.skipped.push({ code: 'fallback_thumbnail_layer' });
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof OraSafetyError)) throw error;
        thumbnail = undefined;
      }
    }
  }

  for (const source of sources) {
    providers[source.layerId] = deferredTiles(() => decodeRaster(source.chunks,
      chunk => loadChunk(chunk, source, summary, budget, signal), geometry, true, source.mask, signal));
  }
  if (layers.length === 0) addLayer({}, 'raster', 'Layer 1', null);
  const { LUMINA_APP_VERSION, LUMINA_SCHEMA_VERSION } = await import('./LuminaProjectEngine');
  signal?.throwIfAborted();
  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION, appVersion: LUMINA_APP_VERSION, format: 'lumina-drift-project',
      createdAt: now, updatedAt: now,
      canvas: { id: canvasId, title, width: geometry.width, height: geometry.height, bgColor, dpi },
      layerCount: layers.length, checksum: '',
    },
    layers, layerPngDataUrls: {}, layerTileProviders: providers, vectorStrokes: {},
    previewDataUrl: thumbnail ? pngDataUrl(thumbnail) : null,
    filePath: undefined, procreateImportSummary: summary,
  };
}
