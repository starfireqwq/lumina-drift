import { DEFAULT_TILE_SIZE as TS, type StoredTileCompression, type TileData } from '@atelier/shared';
import type { CroppedLayerPixels } from '../LayerManager';
import type { CpuTile } from './tilePixelCodec';

export interface ExportTile extends TileData {
  data: Uint8Array;
  compression: StoredTileCompression;
}

export function createExportTile(
  col: number,
  row: number,
  w: number,
  h: number,
  data: Uint8Array,
  compression: ExportTile['compression'],
): ExportTile {
  return { col, row, width: w, height: h, data, compression, byteLength: data.byteLength };
}

export function createSnapshotCpuTile(
  t: TileData,
  now: number,
  normalizeTileBytes: (data: unknown) => Uint8Array,
): CpuTile {
  return {
    data: normalizeTileBytes(t.data),
    compression: t.compression === 'ltile' ? 'ltile' : t.compression === 'lz4' ? 'lz4' : 'raw',
    w: t.width,
    h: t.height,
    lastAccessMs: now,
  };
}

export function getTileAlphaBounds({ width, height }: ExportTile, data: Uint8Array) {
  let tileLeft = width, tileTop = height, tileRight = 0, tileBottom = 0;
  for (let y = 0; y < height; y++) {
    const alpha = y * width * 4 + 3;
    let first = 0;
    while (first < width && !data[alpha + first * 4]) first++;
    if (first === width) continue;
    let last = width - 1;
    while (!data[alpha + last * 4]) last--;
    tileLeft = Math.min(tileLeft, first);
    tileTop = Math.min(tileTop, y);
    tileRight = Math.max(tileRight, last + 1);
    tileBottom = y + 1;
  }
  if (!tileRight) return null;
  return { tileLeft, tileTop, tileRight, tileBottom };
}

export function assembleCroppedLayerPixels(
  tiles: readonly ExportTile[],
  left: number,
  top: number,
  right: number,
  bottom: number,
): CroppedLayerPixels | null {
  if (!tiles.length) return null;
  const width = right - left, height = bottom - top;
  const data = new Uint8ClampedArray(width * height * 4);
  const outputPixels = new Uint32Array(data.buffer);
  for (const { col, row, width: w, height: h, data: pixels } of tiles) {
    const x0 = col * TS - left, y0 = row * TS - top;
    const alignedPixels = pixels.byteOffset % 4 === 0
      ? new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >>> 2)
      : null;
    const firstX = Math.max(0, -x0), endX = Math.min(w, width - x0);
    const endY = Math.min(h, height - y0);
    for (let y = Math.max(0, -y0); y < endY; y++) {
      const start = (y * w + firstX) * 4;
      const end = (y * w + endX) * 4;
      let dst = ((y0 + y) * width + x0 + firstX) * 4;
      for (let src = start; src < end; src += 4, dst += 4) {
        const alpha = pixels[src + 3];
        if (!alpha) continue;
        if (alpha === 255) {
          if (alignedPixels) {
            outputPixels[dst / 4] = alignedPixels[src / 4];
            continue;
          }
          data[dst] = pixels[src];
          data[dst + 1] = pixels[src + 1];
          data[dst + 2] = pixels[src + 2];
        } else {
          const factor = 255 / alpha;
          data[dst] = Math.round(pixels[src] * factor);
          data[dst + 1] = Math.round(pixels[src + 1] * factor);
          data[dst + 2] = Math.round(pixels[src + 2] * factor);
        }
        data[dst + 3] = alpha;
      }
    }
  }
  return { left, top, right, bottom, width, height, data };
}
