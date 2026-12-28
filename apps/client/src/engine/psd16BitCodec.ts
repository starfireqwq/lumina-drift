import { readPsd, writePsd, type Layer, type PixelData, type Psd } from 'ag-psd';
import {
  DEFAULT_TILE_SIZE, bytesLEToRgba16, compressTileBuffer, decompressTileBuffer,
  getTileBounds, rgba16ToBytesLE, type TileData,
} from '@atelier/shared';

const MAX = 65535;

function convertAlpha(src: Uint16Array, dst: Uint16Array, straight: boolean) {
  if (src.length % 4 || dst.length < src.length) throw new Error('Invalid RGBA16 buffer');
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    for (let j = i; j < i + 3; j++) {
      dst[j] = a === MAX ? src[j] : !a ? 0 : straight
        ? Math.min(MAX, Math.round(src[j] * MAX / a)) : Math.round(src[j] * a / MAX);
    }
    dst[i + 3] = a;
  }
  return dst;
}

export function premulRgba16ToStraight(src: Uint16Array, dst: Uint16Array = new Uint16Array(src.length)): Uint16Array {
  return convertAlpha(src, dst, true);
}

export function straightRgba16ToPremul(src: Uint16Array, dst: Uint16Array = new Uint16Array(src.length)): Uint16Array {
  return convertAlpha(src, dst, false);
}

export type Psd16Layer = Pick<Layer, 'name' | 'left' | 'top' | 'opacity' | 'hidden' | 'blendMode' | 'clipping'> & {
  width: number; height: number; data: Uint16Array;
};

export type Psd16WriteInput = {
  width: number; height: number; compositeStraight16: Uint16Array; layers: Psd16Layer[];
  dpi?: number; iccProfile?: Uint8Array;
};

export type Psd16ReadResult = {
  width: number; height: number; bitsPerChannel: number; composite16?: Uint16Array; layers: Psd16Layer[];
};

function pixels16(width: number, height: number, data: Uint16Array): PixelData {
  if (!(data instanceof Uint16Array) || data.length !== width * height * 4) throw new Error('Invalid RGBA16 pixels');
  return { width, height, data };
}

export function encodePsd16(doc: Psd16WriteInput): Uint8Array {
  const { width, height, dpi, iccProfile } = doc;
  const psd: Psd = {
    width, height, bitsPerChannel: 16, colorMode: 3,
    imageData: pixels16(width, height, doc.compositeStraight16),
    children: doc.layers.map(({ width, height, data, left = 0, top = 0, ...props }) => ({
      ...props, left, top, right: left + width, bottom: top + height,
      imageData: pixels16(width, height, data),
    })),
    imageResources: {
      iccProfile,
      resolutionInfo: dpi ? {
        horizontalResolution: dpi, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
        verticalResolution: dpi, verticalResolutionUnit: 'PPI', heightUnit: 'Inches',
      } : undefined,
    },
  };
  return new Uint8Array(writePsd(psd, { noBackground: true }));
}

export function decodePsd16(bytes: Uint8Array): Psd16ReadResult {
  const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  const layers: Psd16Layer[] = [];
  function collect(nodes: Layer[]) {
    for (const { children, imageData, name, left, top, opacity, hidden, blendMode, clipping } of nodes) {
      if (children) collect(children);
      if (imageData?.data instanceof Uint16Array) {
        const { width, height, data } = imageData;
        layers.push({ name, left, top, opacity, hidden, blendMode, clipping, width, height, data });
      }
    }
  }
  collect(psd.children ?? []);
  return {
    width: psd.width, height: psd.height, bitsPerChannel: psd.bitsPerChannel ?? 8, layers,
    composite16: psd.imageData?.data instanceof Uint16Array ? psd.imageData.data : undefined,
  };
}

type SizedTile = TileData & { tileSize?: number };

export function extractPsd16LayerTiles(
  { data, width, height }: PixelData,
  { canvasWidth, canvasHeight, left = 0, top = 0, scale = 1, tileSize = DEFAULT_TILE_SIZE }: {
    canvasWidth: number; canvasHeight: number; left?: number; top?: number; scale?: number; tileSize?: number;
  },
): TileData[] {
  if (!(data instanceof Uint16Array) || data.length !== width * height * 4 ||
      !Number.isInteger(tileSize) || tileSize <= 0 || !Number.isFinite(scale) || scale <= 0)
    throw new Error('Invalid 16-bit layer');
  const tiles: SizedTile[] = [];
  if (!width || !height) return tiles;
  const x0 = Math.round(left * scale), y0 = Math.round(top * scale);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const right = Math.min(canvasWidth, x0 + w), bottom = Math.min(canvasHeight, y0 + h);
  for (let row = Math.max(0, Math.floor(y0 / tileSize)); row * tileSize < bottom; row++) {
    for (let col = Math.max(0, Math.floor(x0 / tileSize)); col * tileSize < right; col++) {
      const tile = getTileBounds(col, row, tileSize, canvasWidth, canvasHeight);
      const rgba = new Uint16Array(tile.width * tile.height * 4);
      let nonempty = false;
      for (let y = Math.max(tile.y, y0); y < Math.min(bottom, tile.y + tile.height); y++) {
        const sy = scale === 1 ? y - y0 : Math.floor((y - y0 + 0.5) * height / h);
        for (let x = Math.max(tile.x, x0); x < Math.min(right, tile.x + tile.width); x++) {
          const sx = scale === 1 ? x - x0 : Math.floor((x - x0 + 0.5) * width / w);
          const src = (sy * width + sx) * 4;
          if (!data[src + 3]) continue;
          nonempty = true;
          const dst = ((y - tile.y) * tile.width + x - tile.x) * 4;
          for (let k = 0; k < 4; k++) rgba[dst + k] = data[src + k];
        }
      }
      if (!nonempty) continue;
      const packed = compressTileBuffer(rgba16ToBytesLE(straightRgba16ToPremul(rgba, rgba)), 'lz4');
      tiles.push({ col, row, width: tile.width, height: tile.height, bitDepth: 16,
        ...(tileSize === DEFAULT_TILE_SIZE ? {} : { tileSize }), ...packed, byteLength: packed.data.length });
    }
  }
  return tiles;
}

export type CompositeLayer16 = { tiles: TileData[]; opacity: number; visible: boolean };

/** Source-over, bottom to top. Keep the accumulator premultiplied until the last layer. */
export function compositeTiles16ToRgba16(
  layers: CompositeLayer16[], width: number, height: number, bgColor?: string | null,
): Uint16Array {
  const out = new Uint16Array(width * height * 4);
  if (bgColor && bgColor !== 'transparent') {
    const hex = bgColor.replace(/^#/, '').replace(/^([\da-f])([\da-f])([\da-f])$/i, '$1$1$2$2$3$3');
    if (!/^[\da-f]{6}([\da-f]{2})?$/i.test(hex)) throw new Error('Invalid background color');
    const bg = Uint16Array.from((hex.length === 6 ? hex + 'ff' : hex).match(/../g)!, v => parseInt(v, 16) * 257);
    straightRgba16ToPremul(bg, bg);
    for (let i = 0; i < out.length; i += 4) out.set(bg, i);
  }
  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const opacity = Math.min(1, layer.opacity);
    for (const tile of layer.tiles) {
      if (typeof tile.data === 'string' || !['raw', 'lz4', 'ltile'].includes(tile.compression))
        throw new Error('Expected binary raster tile');
      const size = (tile as SizedTile).tileSize ?? DEFAULT_TILE_SIZE;
      const ox = tile.col * size, oy = tile.row * size;
      const length = tile.width * tile.height * (tile.bitDepth === 16 ? 8 : 4);
      const raw = decompressTileBuffer(tile.data, tile.compression, length);
      if (raw.length !== length) throw new Error('Invalid raster tile length');
      const src = tile.bitDepth === 16 ? bytesLEToRgba16(raw) : Uint16Array.from(raw, v => v * 257);
      for (let y = Math.max(0, -oy); y < Math.min(tile.height, height - oy); y++) {
        for (let x = Math.max(0, -ox); x < Math.min(tile.width, width - ox); x++) {
          const i = (y * tile.width + x) * 4;
          if (!src[i + 3]) continue;
          const j = ((oy + y) * width + ox + x) * 4;
          const keep = 1 - src[i + 3] * opacity / MAX;
          for (let k = 0; k < 4; k++) out[j + k] = Math.round(src[i + k] * opacity + out[j + k] * keep);
        }
      }
    }
  }
  return premulRgba16ToStraight(out, out);
}
