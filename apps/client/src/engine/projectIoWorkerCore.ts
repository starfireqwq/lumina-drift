import {
  compressTileBuffer,
  DEFAULT_TILE_SIZE,
  getTileBounds,
  type TileData,
} from '@atelier/shared';
import { writePsd, type PixelData, type Psd } from 'ag-psd';
import JSZip from 'jszip';
import { zipText } from './zipSafeGuard';
import { decodeClipOffscreenToTiles, type ClipDecodeTileOptions, type ClipOffscreenAttribute } from './clipTileDecoder';
import {
  convertKraTileToRgba8,
  parseKraTileStream,
  type KraTileBlock,
} from './kraDecoder';
import { encodeKraDocument, type KraAnimationRangeInput, type KraNodeInput } from './kraEncoder';
import { decodeLayerTilesBinary, encodeLayerTilesBinary, encodeLayerTilesBinaryV2Async } from './luminaTilePack';
import { encodeRasterPng, type RasterImage } from './rasterPng';
import { decodeOraPngToTiles, encodeOraDocument, type OraDecodePngTileOptions, type OraDocumentInput, type OraSafetyErrorCode } from './oraCodecCore';
import { psdPreviewDataUrl } from './psdTileComposite';
import { projectFileFingerprint } from '../utils/projectOpenGuard';
import { extractPsdLayerTiles, extractPsdMaskTiles } from './psdTileDecoder';

export interface ProjectIoProgress {
  stage: 'layers' | 'zip' | 'encode';
  done: number;
  total: number;
  percent: number;
}

export interface KraDecodeTileOptions {
  offsetX: number;
  offsetY: number;
  colorSpace: string;
  isMask: boolean;
  inverted: boolean;
  srcW: number;
  srcH: number;
  width: number;
  height: number;
  scale: number;
}

/** projectFileFingerprint of a picked file, read and hashed away from the page */
export interface ProjectIoFingerprintPayload {
  kind: 'fingerprint';
  file: Blob;
}

export interface ProjectIoLuminaEncodeTilesPayload {
  kind: 'lumina-encode-tiles';
  tiles: TileData[];
}

export interface ProjectIoLuminaDecodeTilesPayload {
  kind: 'lumina-decode-tiles';
  packed: Uint8Array;
}

export interface ProjectIoLuminaPackZipPayload {
  kind: 'lumina-pack-zip';
  mimetype: string;
  previewPngBytes?: Uint8Array;
  layersTiles: Array<{ layerId: string; tiles: TileData[] }>;
  hierarchyJson: string;
  vectorsJson: string;
  animationJson: string;
  projectJson: string;
  /** Optional extra archive entries (replay history) */
  extraEntries?: Array<{ name: string; data: Uint8Array | string; compression: 'STORE' | 'DEFLATE' }>;
}

export interface ProjectIoPsdExtractLayerTilesPayload {
  kind: 'psd-extract-layer-tiles';
  pixelData: PixelData;
  left: number;
  top: number;
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  tileSize?: number;
}

export interface ProjectIoPsdExtractMaskTilesPayload {
  kind: 'psd-extract-mask-tiles';
  mask: { left?: number; top?: number; defaultColor?: number };
  maskPixelData?: PixelData;
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  tileSize?: number;
}

export interface ProjectIoPsdWriteDocumentPayload {
  kind: 'psd-write-document';
  psdDoc: Psd;
  noBackground?: boolean;
  generatePreview?: boolean;
}

export interface ProjectIoKraDecodeLayerTilesPayload {
  kind: 'kra-decode-layer-tiles';
  rawTileStream: Uint8Array;
  defaultPixelBytes?: Uint8Array;
  options: KraDecodeTileOptions;
}

export interface ProjectIoClipDecodeOffscreenTilesPayload {
  kind: 'clip-decode-offscreen-tiles';
  blockData: Uint8Array;
  attr: ClipOffscreenAttribute;
  options: ClipDecodeTileOptions;
}

export interface ProjectIoKraEncodeDocumentPayload {
  kind: 'kra-encode-document';
  width: number;
  height: number;
  dpi: number;
  title: string;
  bgColor: string | null;
  roots: KraNodeInput[];
  animation?: KraAnimationRangeInput;
  mergedPng: Uint8Array;
  previewPng: Uint8Array;
}

export interface ProjectIoOraDecodeLayerPngPayload {
  kind: 'ora-decode-layer-png';
  pngBytes: Uint8Array;
  options: OraDecodePngTileOptions;
}

export interface ProjectIoOraEncodeDocumentPayload extends OraDocumentInput {
  kind: 'ora-encode-document';
}

export interface ProjectIoPngEncodePayload extends RasterImage {
  kind: 'png-encode';
}

export type ProjectIoPayload =
  | ProjectIoFingerprintPayload
  | ProjectIoPngEncodePayload
  | ProjectIoLuminaEncodeTilesPayload
  | ProjectIoLuminaDecodeTilesPayload
  | ProjectIoLuminaPackZipPayload
  | ProjectIoPsdExtractLayerTilesPayload
  | ProjectIoPsdExtractMaskTilesPayload
  | ProjectIoPsdWriteDocumentPayload
  | ProjectIoKraDecodeLayerTilesPayload
  | ProjectIoClipDecodeOffscreenTilesPayload
  | ProjectIoKraEncodeDocumentPayload
  | ProjectIoOraDecodeLayerPngPayload
  | ProjectIoOraEncodeDocumentPayload;

export type ProjectIoRequest =
  | (ProjectIoPayload & { id: number })
  | { cancel: number };

export type ProjectIoResultMap = {
  'fingerprint': string | null;
  'png-encode': Uint8Array;
  'lumina-encode-tiles': Uint8Array;
  'lumina-decode-tiles': TileData[];
  'lumina-pack-zip': Uint8Array;
  'psd-extract-layer-tiles': TileData[];
  'psd-extract-mask-tiles': TileData[];
  'psd-write-document': { uint8: Uint8Array; previewDataUrl: string };
  'kra-decode-layer-tiles': TileData[];
  'clip-decode-offscreen-tiles': TileData[];
  'kra-encode-document': Uint8Array;
  'ora-decode-layer-png': TileData[];
  'ora-encode-document': Uint8Array;
};

export type ProjectIoMessage =
  | { id: number; type: 'progress'; progress: ProjectIoProgress }
  | { id: number; type: 'result'; ok: true; result: unknown }
  | { id: number; type: 'result'; ok: false; error: string; aborted?: boolean; oraErrorCode?: OraSafetyErrorCode };

export function collectIoTransferables(buffers: Iterable<ArrayBufferLike | null | undefined>): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const buf of buffers) {
    if (buf instanceof ArrayBuffer && buf.byteLength > 0) {
      seen.add(buf);
    }
  }
  return [...seen];
}

export function collectTilesTransferables(tiles: readonly TileData[]): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const tile of tiles) {
    if (
      tile.data instanceof Uint8Array &&
      tile.data.buffer instanceof ArrayBuffer &&
      tile.data.byteOffset === 0 &&
      tile.data.byteLength === tile.data.buffer.byteLength &&
      tile.data.byteLength > 0
    ) {
      seen.add(tile.data.buffer);
    }
  }
  return [...seen];
}

/**
 * Pure Krita VERSION 2 tile stream decoder producing tight independent LZ4 `TileData[]` buffers.
 * Identical to `ExternalProjectImporter.decodeKraLayerTiles` so main-thread & worker outputs match bit-for-bit.
 */
export function decodeKraLayerTilesFromBytes(
  rawTileStream: Uint8Array,
  defaultPixelBytes: Uint8Array | undefined,
  { offsetX, offsetY, colorSpace, isMask, inverted, srcW, srcH, width, height, scale }: KraDecodeTileOptions,
): TileData[] {
  const { tiles, tileWidth, tileHeight, pixelSize } = parseKraTileStream(rawTileStream);
  const gray = defaultPixelBytes?.[pixelSize === 2 && defaultPixelBytes.length >= 2 ? 1 : 0] ?? 255;
  const background = inverted ? 255 - gray : gray;
  const scaleX = Math.max(1, Math.round(srcW * scale)) / srcW;
  const scaleY = Math.max(1, Math.round(srcH * scale)) / srcH;
  const scaled = scaleX !== 1 || scaleY !== 1;
  const size = DEFAULT_TILE_SIZE;
  const columns = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const blocksByTile = new Map<number, KraTileBlock[]>();
  for (const block of tiles) {
    const x = block.left + offsetX;
    const y = block.top + offsetY;
    const left = Math.floor(Math.max(0, x) * scaleX);
    const right = Math.ceil(Math.min(srcW, x + tileWidth) * scaleX);
    const top = Math.floor(Math.max(0, y) * scaleY);
    const bottom = Math.ceil(Math.min(srcH, y + tileHeight) * scaleY);
    if (left >= right || top >= bottom) continue;
    for (let row = Math.floor(top / size); row < Math.ceil(bottom / size); row++) {
      for (let col = Math.floor(left / size); col < Math.ceil(right / size); col++) {
        const key = row * columns + col;
        const blocks = blocksByTile.get(key);
        if (blocks) blocks.push(block);
        else blocksByTile.set(key, [block]);
      }
    }
  }

  const output: TileData[] = [];
  const solidMasks = new Map<number, ReturnType<typeof compressTileBuffer>>();
  const tileKeys = isMask
    ? Array.from({ length: rows * columns }, (_, key) => key)
    : [...blocksByTile.keys()].sort((a, b) => a - b);

  for (const key of tileKeys) {
    const col = key % columns;
    const row = Math.floor(key / columns);
    const bounds = getTileBounds(col, row, size, width, height);
    const pixelCount = bounds.width * bounds.height;
    const blocks = blocksByTile.get(key);
    let compressed = isMask && !blocks ? solidMasks.get(pixelCount) : undefined;
    if (!compressed) {
      const pixels = new Uint8Array(pixelCount * 4);
      if (isMask) {
        pixels.fill(background);
        for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
      }
      const sums = scaled && blocks ? new Float32Array(pixels.length) : undefined;
      for (const block of blocks ?? []) {
        const rgba = convertKraTileToRgba8(block.raw, tileWidth * tileHeight, pixelSize, colorSpace, isMask);
        const x = block.left + offsetX;
        const y = block.top + offsetY;
        const fromX = Math.max(x, 0, Math.floor(bounds.x / scaleX));
        const fromY = Math.max(y, 0, Math.floor(bounds.y / scaleY));
        const toX = Math.min(x + tileWidth, srcW, Math.ceil((bounds.x + bounds.width) / scaleX));
        const toY = Math.min(y + tileHeight, srcH, Math.ceil((bounds.y + bounds.height) / scaleY));
        for (let sy = fromY; sy < toY; sy++) {
          for (let sx = fromX; sx < toX; sx++) {
            const src = ((sy - y) * tileWidth + sx - x) * 4;
            const alpha = rgba[src + 3];
            const value = isMask && inverted ? 255 - rgba[src] : rgba[src];
            if (!sums) {
              const dst = ((sy - bounds.y) * bounds.width + sx - bounds.x) * 4;
              pixels[dst] = isMask ? value : Math.round((value * alpha) / 255);
              pixels[dst + 1] = isMask ? value : Math.round((rgba[src + 1] * alpha) / 255);
              pixels[dst + 2] = isMask ? value : Math.round((rgba[src + 2] * alpha) / 255);
              pixels[dst + 3] = alpha;
              continue;
            }
            const l = sx * scaleX;
            const r = (sx + 1) * scaleX;
            const t = sy * scaleY;
            const b = (sy + 1) * scaleY;
            for (let dy = Math.max(bounds.y, Math.floor(t)); dy < Math.min(bounds.y + bounds.height, Math.ceil(b)); dy++) {
              const weightY = Math.min(b, dy + 1) - Math.max(t, dy);
              for (let dx = Math.max(bounds.x, Math.floor(l)); dx < Math.min(bounds.x + bounds.width, Math.ceil(r)); dx++) {
                const weight = weightY * (Math.min(r, dx + 1) - Math.max(l, dx));
                const dst = ((dy - bounds.y) * bounds.width + dx - bounds.x) * 4;
                if (isMask) sums[dst] += (value - background) * weight;
                else {
                  const coverage = (alpha * weight) / 255;
                  sums[dst] += value * coverage;
                  sums[dst + 1] += rgba[src + 1] * coverage;
                  sums[dst + 2] += rgba[src + 2] * coverage;
                  sums[dst + 3] += alpha * weight;
                }
              }
            }
          }
        }
      }
      if (sums) {
        for (let i = 0; i < pixels.length; i += 4) {
          if (isMask) pixels[i] = pixels[i + 1] = pixels[i + 2] = Math.round(background + sums[i]);
          else {
            pixels[i + 3] = Math.round(sums[i + 3]);
            if (!pixels[i + 3]) continue;
            pixels[i] = Math.round(sums[i]);
            pixels[i + 1] = Math.round(sums[i + 1]);
            pixels[i + 2] = Math.round(sums[i + 2]);
          }
        }
      }
      if (!isMask && !pixels.some((byte, index) => index % 4 === 3 && byte !== 0)) continue;
      compressed = compressTileBuffer(pixels, 'lz4');
      if (isMask && !blocks) solidMasks.set(pixelCount, compressed);
    }
    const data = compressed.data.slice();
    output.push({
      col,
      row,
      width: bounds.width,
      height: bounds.height,
      compression: compressed.compression,
      data,
      byteLength: data.byteLength,
    });
  }
  return output;
}

export async function executeProjectIoTask(
  payload: ProjectIoPayload,
  options?: {
    inWorker?: boolean;
    isCancelled?: () => boolean;
    onProgress?: (progress: ProjectIoProgress) => void;
  },
): Promise<{ result: unknown; transfer: ArrayBuffer[] }> {
  const checkCancelled = () => {
    if (options?.isCancelled?.()) {
      const err = new Error('The project IO operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
  };
  checkCancelled();

  switch (payload.kind) {
    case 'fingerprint':
      return { result: await projectFileFingerprint(payload.file), transfer: [] };
    case 'lumina-encode-tiles': {
      const packed = encodeLayerTilesBinary(payload.tiles);
      return { result: packed, transfer: collectIoTransferables([packed.buffer]) };
    }
    case 'lumina-decode-tiles': {
      const tiles = decodeLayerTilesBinary(payload.packed);
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'lumina-pack-zip': {
      const zip = new JSZip();
      zip.file('mimetype', payload.mimetype, { compression: 'STORE' });
      if (payload.previewPngBytes && payload.previewPngBytes.byteLength > 0) {
        zip.file('preview.png', payload.previewPngBytes, { compression: 'STORE' });
      }
      const totalLayers = payload.layersTiles.length;
      for (let i = 0; i < totalLayers; i++) {
        checkCancelled();
        const { layerId, tiles } = payload.layersTiles[i];
        if (tiles.length > 0) {
          const packed = await encodeLayerTilesBinaryV2Async(tiles);
          zip.file(`tiles/layer_${layerId}.ltiles`, packed, { compression: 'STORE' });
        }
        options?.onProgress?.({
          stage: 'layers',
          done: i + 1,
          total: totalLayers,
          percent: totalLayers ? Math.round((100 * (i + 1)) / totalLayers) : 100,
        });
      }
      checkCancelled();
      zip.folder('layers')!.file('hierarchy.json', zipText(payload.hierarchyJson), { compression: 'DEFLATE' });
      zip.file('vectors.json', zipText(payload.vectorsJson), { compression: 'DEFLATE' });
      zip.file('animation.json', zipText(payload.animationJson), { compression: 'DEFLATE' });
      zip.file('project.json', zipText(payload.projectJson), { compression: 'DEFLATE' });
      for (const entry of payload.extraEntries ?? []) zip.file(entry.name, typeof entry.data === 'string' ? zipText(entry.data) : entry.data, { compression: entry.compression });

      const uint8 = await zip.generateAsync(
        {
          type: 'uint8array',
          compressionOptions: { level: 6 },
        },
        (metadata) => {
          const percent = Math.round(metadata.percent);
          options?.onProgress?.({ stage: 'zip', done: percent, total: 100, percent });
        },
      );
      checkCancelled();
      const tight = uint8.byteOffset === 0 && uint8.byteLength === uint8.buffer.byteLength
        ? uint8
        : uint8.slice();
      return { result: tight, transfer: collectIoTransferables([tight.buffer]) };
    }
    case 'psd-extract-layer-tiles': {
      const tiles = await extractPsdLayerTiles(payload.pixelData, {
        left: payload.left,
        top: payload.top,
        canvasWidth: payload.canvasWidth,
        canvasHeight: payload.canvasHeight,
        scale: payload.scale,
        tileSize: payload.tileSize,
        inWorker: Boolean(options?.inWorker),
      });
      checkCancelled();
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'psd-extract-mask-tiles': {
      const tiles = await extractPsdMaskTiles(payload.mask, payload.maskPixelData, {
        canvasWidth: payload.canvasWidth,
        canvasHeight: payload.canvasHeight,
        scale: payload.scale,
        tileSize: payload.tileSize,
        inWorker: Boolean(options?.inWorker),
      });
      checkCancelled();
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'psd-write-document': {
      let previewDataUrl = '';
      if (payload.generatePreview && payload.psdDoc.imageData) {
        const img = payload.psdDoc.imageData;
        if (img.data instanceof Uint8ClampedArray) {
          previewDataUrl = await psdPreviewDataUrl({
            width: img.width,
            height: img.height,
            data: img.data,
          });
        }
      }
      checkCancelled();
      options?.onProgress?.({ stage: 'encode', done: 0, total: 1, percent: 0 });
      const rawBuffer = writePsd(payload.psdDoc, { noBackground: payload.noBackground ?? true });
      checkCancelled();
      const uint8 = new Uint8Array(rawBuffer);
      options?.onProgress?.({ stage: 'encode', done: 1, total: 1, percent: 100 });
      return {
        result: { uint8, previewDataUrl },
        transfer: collectIoTransferables([uint8.buffer]),
      };
    }
    case 'kra-decode-layer-tiles': {
      const tiles = decodeKraLayerTilesFromBytes(
        payload.rawTileStream,
        payload.defaultPixelBytes,
        payload.options,
      );
      checkCancelled();
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'clip-decode-offscreen-tiles': {
      const tiles = await decodeClipOffscreenToTiles(payload.blockData, payload.attr, {
        ...payload.options,
        inWorker: true,
      });
      checkCancelled();
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'png-encode': {
      const bytes = await encodeRasterPng(payload);
      checkCancelled();
      return { result: bytes, transfer: collectIoTransferables([bytes.buffer]) };
    }
    case 'ora-decode-layer-png': {
      const tiles = await decodeOraPngToTiles(payload.pngBytes, payload.options);
      checkCancelled();
      return { result: tiles, transfer: collectTilesTransferables(tiles) };
    }
    case 'ora-encode-document': {
      const bytes = await encodeOraDocument(payload);
      checkCancelled();
      const tight = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
      return { result: tight, transfer: collectIoTransferables([tight.buffer]) };
    }
    case 'kra-encode-document': {
      const bytes = await encodeKraDocument({
        width: payload.width,
        height: payload.height,
        dpi: payload.dpi,
        title: payload.title,
        bgColor: payload.bgColor,
        roots: payload.roots,
        animation: payload.animation,
        mergedPng: payload.mergedPng,
        previewPng: payload.previewPng,
      });
      checkCancelled();
      const tight = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : bytes.slice();
      return { result: tight, transfer: collectIoTransferables([tight.buffer]) };
    }
  }
}
