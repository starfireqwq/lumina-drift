import { DEFAULT_TILE_SIZE, compressTileBuffer, getTileBounds, type TileData } from '@atelier/shared';
import { zlibInflate } from './color/iccEmbed';

export interface ClipOffscreenAttribute {
  width: number;
  height: number;
  gridCols: number;
  gridRows: number;
  channelOrder: number;
  bytesPerChannel: number;
  channelCount: number;
  blockChannels: number;
  blockWidth: number;
  blockHeight: number;
  initColor: Uint8Array;
}

export interface ClipDecodeTileOptions {
  throwOnUnreadable?: boolean;
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  offsetX?: number;
  offsetY?: number;
  /** Optional scale from the source offscreen's resolution to canvas coordinates. */
  sourceScaleX?: number;
  sourceScaleY?: number;
  isMask?: boolean;
  maskDefaultColor?: number;
  tileSize?: number;
  inWorker?: boolean;
}

export interface ClipBlockChunk {
  blockIndex: number;
  col: number;
  row: number;
  zlibData: Uint8Array;
}

const sectionDecoder = new TextDecoder('utf-16be', { ignoreBOM: true });
const DEFAULT_BLOCK_SIZE = 256;
const MAX_BLOCK_SIZE = 1024;

function namedSectionDataOffset(
  attr: Uint8Array, view: DataView, start: number, end: number, name: string,
): number | null {
  const nameEnd = start + 4 + name.length * 2;
  if (nameEnd > end || view.getUint32(start, false) !== name.length) return null;
  return sectionDecoder.decode(attr.subarray(start + 4, nameEnd)) === name ? nameEnd : null;
}

export function parseClipOffscreenAttribute(
  attr: Uint8Array | null | undefined,
): ClipOffscreenAttribute | null {
  if (!attr || attr.byteLength < 16) return null;
  const view = new DataView(attr.buffer, attr.byteOffset, attr.byteLength);
  const headerSize = view.getUint32(0, false);
  const paramEnd = headerSize + view.getUint32(4, false);
  const initSize = view.getUint32(8, false);
  const initEnd = paramEnd + initSize;
  if (headerSize !== 16 || initEnd > attr.byteLength) return null;

  const paramStart = namedSectionDataOffset(attr, view, headerSize, paramEnd, 'Parameter');
  if (paramStart === null || paramStart + 8 > paramEnd) return null;
  const p: number[] = [];
  for (let offset = paramStart; offset + 4 <= paramEnd && p.length < 15; offset += 4) {
    p.push(view.getUint32(offset, false));
  }
  const [width, height] = p;
  if (!width || !height) return null;

  const initStart = initSize ? namedSectionDataOffset(attr, view, paramEnd, initEnd, 'InitColor') : initEnd;
  if (initStart === null) return null;
  const channelCount = p[6] || 4;
  const blockWidth = p[12] >= 16 && p[12] <= MAX_BLOCK_SIZE ? p[12] : DEFAULT_BLOCK_SIZE;
  return {
    width,
    height,
    gridCols: p[2] || Math.ceil(width / DEFAULT_BLOCK_SIZE),
    gridRows: p[3] || Math.ceil(height / DEFAULT_BLOCK_SIZE),
    channelOrder: p[4] ?? 33,
    bytesPerChannel: p[5] || 1,
    channelCount,
    blockChannels: p[7] || channelCount,
    blockWidth,
    blockHeight: p[14] >= 16 && p[14] <= MAX_BLOCK_SIZE ? p[14] : blockWidth,
    initColor: attr.subarray(initStart, initEnd),
  };
}

export function iterateClipBlockChunks(
  blockData: Uint8Array, gridCols: number, gridRows: number,
): ClipBlockChunk[] {
  const chunks: ClipBlockChunk[] = [];
  if (!positiveInteger(gridCols) || !positiveInteger(gridRows)) return chunks;
  const view = new DataView(blockData.buffer, blockData.byteOffset, blockData.byteLength);
  for (let offset = 0; offset + 8 <= blockData.byteLength;) {
    const chunkLength = view.getUint32(offset, false);
    const end = offset + chunkLength;
    const nameLength = view.getUint32(offset + 4, false);
    const body = offset + 8 + nameLength * 2;
    if (chunkLength < 8 || end > blockData.byteLength || nameLength > 64 || body > end) break;
    const name = sectionDecoder.decode(blockData.subarray(offset + 8, body));
    if (name !== 'BlockDataBeginChunk' || body + 20 > end) break;

    const blockIndex = view.getUint32(body, false);
    const hasData = view.getUint32(body + 16, false);
    const row = Math.floor(blockIndex / gridCols);
    const zlibStart = body + 28;
    if (hasData === 1 && row < gridRows && zlibStart <= end) {
      const zlibLength = view.getUint32(body + 24, true);
      if (zlibLength > 0 && zlibStart + zlibLength <= end) {
        chunks.push({
          blockIndex,
          col: blockIndex % gridCols,
          row,
          zlibData: blockData.subarray(zlibStart, zlibStart + zlibLength),
        });
      }
    }
    offset = end;
  }
  return chunks;
}

function premultiply(channel: number, alpha: number): number {
  return ((channel * alpha + 127) / 255) | 0;
}

function luma(r: number, g: number, b: number): number {
  return r * 0.299 + g * 0.587 + b * 0.114;
}

export function convertClipBlockToRgba8(
  raw: Uint8Array, blockW: number, blockH: number, attr: ClipOffscreenAttribute, isMask: boolean,
): Uint8Array {
  const pixels = blockW * blockH;
  const rgba = new Uint8Array(pixels * 4);
  const bgra = attr.channelOrder === 33;
  const red = bgra ? 2 : 0;
  const blue = bgra ? 0 : 2;
  const stride = raw.byteLength / pixels;
  const planar = stride === 5 || stride === 2;
  const maskFromColor = isMask && planar && !raw.subarray(0, pixels).some((alpha) => alpha !== 0);

  for (let i = 0; i < pixels; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    switch (stride) {
      case 5:
      case 4: {
        // The fourth byte of the planar color plane is padding, including on erased pixels.
        const color = (planar ? pixels : 0) + i * 4;
        r = raw[color + red];
        g = raw[color + 1];
        b = raw[color + blue];
        a = planar ? raw[i] : raw[color + 3];
        break;
      }
      case 2:
        r = g = b = raw[pixels + i];
        a = raw[i];
        break;
      case 1:
        a = raw[i];
        break;
    }

    const dest = i * 4;
    if (isMask) {
      let coverage = a;
      if (maskFromColor) coverage = Math.round(luma(r, g, b));
      if (stride === 4 && (r || g || b)) coverage = Math.round(luma(r, g, b) * (a / 255));
      rgba[dest] = rgba[dest + 1] = rgba[dest + 2] = coverage;
      rgba[dest + 3] = 255;
    } else if (a) {
      rgba[dest] = premultiply(r, a);
      rgba[dest + 1] = premultiply(g, a);
      rgba[dest + 2] = premultiply(b, a);
      rgba[dest + 3] = a;
    }
  }
  return rgba;
}

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

async function inflateBlock(data: Uint8Array, maxBytes: number): Promise<Uint8Array | null> {
  // Each DEFLATE match produces at most 258 bytes and consumes at least two bits.
  // The shared inflater collects its entire output, so only use it within this bound.
  if (data.byteLength * 1032 <= maxBytes) return zlibInflate(data);

  let offset = 0;
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const end = Math.min(offset + 4096, data.byteLength);
      controller.enqueue(new Uint8Array(data.subarray(offset, end)));
      offset = end;
      if (offset === data.byteLength) controller.close();
    },
  });
  const reader = input.pipeThrough(new DecompressionStream('deflate')).getReader();
  const result = new Uint8Array(maxBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return result.subarray(0, size);
      if (value.byteLength > maxBytes - size) {
        await reader.cancel();
        return null;
      }
      result.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

async function decodeBlock(
  chunk: ClipBlockChunk, attr: ClipOffscreenAttribute, isMask: boolean,
): Promise<Uint8Array | null> {
  const pixels = attr.blockWidth * attr.blockHeight;
  let raw: Uint8Array | null;
  try {
    raw = await inflateBlock(chunk.zlibData, pixels * 5);
  } catch {
    return null;
  }
  if (!raw || ![1, 2, 4, 5].includes(raw.byteLength / pixels)) return null;
  return convertClipBlockToRgba8(raw, attr.blockWidth, attr.blockHeight, attr, isMask);
}

type Rgba = readonly [number, number, number, number];
type SolidTileCache = Map<string, ReturnType<typeof compressTileBuffer>>;
const TRANSPARENT: Rgba = [0, 0, 0, 0];
const BLACK_MASK: Rgba = [0, 0, 0, 255];
const WHITE_MASK: Rgba = [255, 255, 255, 255];

function fillPixels(width: number, height: number, rgba: Rgba): Uint8Array {
  const bytes = new Uint8Array(width * height * 4);
  if (rgba !== TRANSPARENT) {
    for (let i = 0; i < bytes.length; i += 4) bytes.set(rgba, i);
  }
  return bytes;
}

function hasContent(bytes: Uint8Array, isMask: boolean, defaultColor = 0): boolean {
  for (let i = isMask ? 0 : 3; i < bytes.length; i += 4) {
    if (bytes[i] !== defaultColor) return true;
  }
  return false;
}

function compressTile(col: number, row: number, width: number, height: number, bytes: Uint8Array): TileData {
  const packed = compressTileBuffer(bytes, 'lz4');
  return { col, row, width, height, ...packed, byteLength: packed.data.byteLength };
}

function solidTile(
  col: number, row: number, width: number, height: number, rgba: Rgba, cache: SolidTileCache,
): TileData {
  const key = `${width}x${height}`;
  let packed = cache.get(key);
  if (!packed) {
    packed = compressTileBuffer(fillPixels(width, height, rgba), 'lz4');
    cache.set(key, packed);
  }
  return { col, row, width, height, ...packed, byteLength: packed.data.byteLength };
}

async function decodeDirectTiles(
  chunks: ClipBlockChunk[], attr: ClipOffscreenAttribute, options: ClipDecodeTileOptions, tileSize: number,
): Promise<TileData[]> {
  const { canvasWidth, canvasHeight, isMask = false } = options;
  const tiles = new Map<number, TileData>();
  for (const chunk of chunks) {
    const { col, row } = chunk;
    const { x, y, width, height } = getTileBounds(col, row, tileSize, canvasWidth, canvasHeight);
    const copyWidth = Math.min(width, attr.width - x);
    const copyHeight = Math.min(height, attr.height - y);
    if (copyWidth <= 0 || copyHeight <= 0) continue;
    const block = await decodeBlock(chunk, attr, isMask);
    if (!block) {
      if (options.throwOnUnreadable) throw new Error('Unreadable image block');
      continue;
    }

    let bytes = block;
    if (copyWidth !== tileSize || copyHeight !== tileSize) {
      bytes = fillPixels(width, height, isMask ? BLACK_MASK : TRANSPARENT);
      for (let sy = 0; sy < copyHeight; sy++) {
        const start = sy * tileSize * 4;
        bytes.set(block.subarray(start, start + copyWidth * 4), sy * width * 4);
      }
    }

    if (hasContent(bytes, isMask)) tiles.set(chunk.blockIndex, compressTile(col, row, width, height, bytes));
    else tiles.delete(chunk.blockIndex);
  }
  return [...tiles.values()].sort((a, b) => a.row - b.row || a.col - b.col);
}

function sampleCoordinate(index: number, scale: number, length: number): number {
  return Math.max(0, Math.min(length - 1, (index + 0.5) / scale - 0.5));
}

async function decodeTransformedTiles(
  chunks: ClipBlockChunk[], attr: ClipOffscreenAttribute, options: ClipDecodeTileOptions,
  tileSize: number, scaleX: number, scaleY: number, offX: number, offY: number,
): Promise<TileData[]> {
  const { canvasWidth, canvasHeight, isMask = false } = options;
  const whiteMask = isMask && options.maskDefaultColor === 255;
  const background = whiteMask ? WHITE_MASK : isMask ? BLACK_MASK : TRANSPARENT;
  const blockW = attr.blockWidth;
  const blockH = attr.blockHeight;
  const left = Math.max(0, offX);
  const top = Math.max(0, offY);
  const right = Math.min(canvasWidth, offX + Math.max(1, Math.round(attr.width * scaleX)));
  const bottom = Math.min(canvasHeight, offY + Math.max(1, Math.round(attr.height * scaleY)));
  const blockMap = new Map<number, Uint8Array>();
  if (left < right && top < bottom) {
    for (const chunk of chunks) {
      if (chunk.col * blockW >= attr.width || chunk.row * blockH >= attr.height) continue;
      const block = await decodeBlock(chunk, attr, isMask);
      if (!block) {
        if (options.throwOnUnreadable) throw new Error('Unreadable image block');
        continue;
      }
      if (hasContent(block, isMask, background[0])) blockMap.set(chunk.blockIndex, block);
      else blockMap.delete(chunk.blockIndex);
    }
  }
  if (!blockMap.size) {
    return whiteMask ? createSolidColorTiles(canvasWidth, canvasHeight, 255, 255, 255, 255, tileSize) : [];
  }

  function sourceBlock(x: number, y: number): Uint8Array | undefined {
    const col = Math.floor(x / blockW);
    const row = Math.floor(y / blockH);
    return col < attr.gridCols && row < attr.gridRows ? blockMap.get(row * attr.gridCols + col) : undefined;
  }

  function blockOffset(x: number, y: number): number {
    return ((y % blockH) * blockW + x % blockW) * 4;
  }

  function writeScaledPixel(bytes: Uint8Array, dest: number, srcX: number, srcY: number): void {
    const x = sampleCoordinate(srcX, scaleX, attr.width);
    const y = sampleCoordinate(srcY, scaleY, attr.height);
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, attr.width - 1);
    const y1 = Math.min(y0 + 1, attr.height - 1);
    const wx = x - x0;
    const wy = y - y0;
    const tl = sourceBlock(x0, y0);
    const tr = sourceBlock(x1, y0);
    const bl = sourceBlock(x0, y1);
    const br = sourceBlock(x1, y1);
    if (!tl && !tr && !bl && !br) return;
    const i00 = blockOffset(x0, y0);
    const i10 = blockOffset(x1, y0);
    const i01 = blockOffset(x0, y1);
    const i11 = blockOffset(x1, y1);
    for (let c = 0; c < 4; c++) {
      const upper = (tl?.[i00 + c] ?? background[c]) * (1 - wx) + (tr?.[i10 + c] ?? background[c]) * wx;
      const lower = (bl?.[i01 + c] ?? background[c]) * (1 - wx) + (br?.[i11 + c] ?? background[c]) * wx;
      bytes[dest + c] = Math.round(upper * (1 - wy) + lower * wy);
    }
  }

  const tiles: TileData[] = [];
  const solidCache: SolidTileCache = new Map();
  const firstCol = whiteMask ? 0 : Math.floor(left / tileSize);
  const firstRow = whiteMask ? 0 : Math.floor(top / tileSize);
  const endCol = Math.ceil((whiteMask ? canvasWidth : right) / tileSize);
  const endRow = Math.ceil((whiteMask ? canvasHeight : bottom) / tileSize);
  for (let row = firstRow; row < endRow; row++) {
    for (let col = firstCol; col < endCol; col++) {
      const { x, y, width, height } = getTileBounds(col, row, tileSize, canvasWidth, canvasHeight);
      const x0 = Math.max(x, left);
      const y0 = Math.max(y, top);
      const x1 = Math.min(x + width, right);
      const y1 = Math.min(y + height, bottom);
      if (x0 >= x1 || y0 >= y1) {
        if (whiteMask) tiles.push(solidTile(col, row, width, height, WHITE_MASK, solidCache));
        continue;
      }
      const bytes = fillPixels(width, height, background);
      for (let py = y0; py < y1; py++) {
        const srcY = py - offY;
        const destRow = ((py - y) * width - x) * 4;
        if (scaleX === 1 && scaleY === 1) {
          for (let px = x0; px < x1;) {
            const srcX = px - offX;
            const count = Math.min(x1 - px, blockW - srcX % blockW);
            const block = sourceBlock(srcX, srcY);
            if (block) {
              const start = blockOffset(srcX, srcY);
              bytes.set(block.subarray(start, start + count * 4), destRow + px * 4);
            }
            px += count;
          }
        } else {
          for (let px = x0; px < x1; px++) writeScaledPixel(bytes, destRow + px * 4, px - offX, srcY);
        }
      }
      if (hasContent(bytes, isMask, background[0])) tiles.push(compressTile(col, row, width, height, bytes));
      else if (whiteMask) tiles.push(solidTile(col, row, width, height, WHITE_MASK, solidCache));
    }
  }
  return tiles;
}

export async function decodeClipOffscreenToTiles(
  blockData: Uint8Array, attr: ClipOffscreenAttribute, options: ClipDecodeTileOptions,
): Promise<TileData[]> {
  const { canvasWidth, canvasHeight, scale, tileSize = DEFAULT_TILE_SIZE } = options;
  const scaleX = scale * (options.sourceScaleX ?? 1);
  const scaleY = scale * (options.sourceScaleY ?? 1);
  const offX = Math.round((options.offsetX ?? 0) * scale);
  const offY = Math.round((options.offsetY ?? 0) * scale);
  if (![canvasWidth, canvasHeight, tileSize, attr.width, attr.height, attr.blockWidth, attr.blockHeight]
    .every(positiveInteger)) return [];
  if (attr.blockWidth > MAX_BLOCK_SIZE || attr.blockHeight > MAX_BLOCK_SIZE ||
      ![offX, offY].every(Number.isSafeInteger) ||
      ![scaleX, scaleY].every((value) => Number.isFinite(value) && value > 0)) return [];

  const chunks = iterateClipBlockChunks(blockData, attr.gridCols, attr.gridRows);
  if (scaleX === 1 && scaleY === 1 && offX === 0 && offY === 0 &&
      attr.blockWidth === tileSize && attr.blockHeight === tileSize &&
      (!options.isMask || (options.maskDefaultColor ?? 0) === 0)) {
    return decodeDirectTiles(chunks, attr, options, tileSize);
  }
  return decodeTransformedTiles(chunks, attr, options, tileSize, scaleX, scaleY, offX, offY);
}

export function createSolidColorTiles(
  width: number, height: number, r: number, g: number, b: number, a = 255, tileSize = DEFAULT_TILE_SIZE,
): TileData[] {
  if (![width, height, tileSize].every(positiveInteger)) return [];
  const color = new Uint8ClampedArray([r, g, b, a]);
  const alpha = color[3];
  const rgba: Rgba = [premultiply(color[0], alpha), premultiply(color[1], alpha), premultiply(color[2], alpha), alpha];
  const tiles: TileData[] = [];
  const cache: SolidTileCache = new Map();
  for (let row = 0; row < Math.ceil(height / tileSize); row++) {
    for (let col = 0; col < Math.ceil(width / tileSize); col++) {
      const bounds = getTileBounds(col, row, tileSize, width, height);
      tiles.push(solidTile(col, row, bounds.width, bounds.height, rgba, cache));
    }
  }
  return tiles;
}
