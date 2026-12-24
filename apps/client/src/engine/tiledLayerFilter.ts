import { PIXEL_FILTER_RUNNERS, type TileData } from '@atelier/shared';
import type { FilterJob } from '../utils/filterRegistry';
import { compressTiles } from './commitWorkers';
import { changedFilterTiles, cutPixels, filterReach } from './filterArea';
import type { Rect } from './LayerManager';

/** `pixelKeys`: values in pixels beyond the ones the built-in filters use */
export function scaleFilterJob(
  job: FilterJob, width: number, height: number, sx: number, sy: number, pixelKeys: readonly string[] = [],
): FilterJob {
  const values = { ...job.values };
  const lengths = new Set([
    ...PIXEL_FILTER_RUNNERS[job.id]?.draft?.lengths ?? [],
    'radius', 'cell', 'distance', 'spread', 'thickness', 'offsetX', 'offsetY', 'innerRadius', 'lineWidth', 'wavelength', 'amplitude',
    ...pixelKeys,
  ]);
  for (const key of lengths) {
    if (typeof values[key] === 'number') values[key] *= key === 'offsetY' ? sy : sx;
  }
  if (values.center || PIXEL_FILTER_RUNNERS[job.id]?.draft?.points?.includes('center')) {
    const point = values.center as { x?: number; y?: number } | undefined;
    values.center = { x: (point?.x ?? width / 2) * sx, y: (point?.y ?? height / 2) * sy };
  }
  return { ...job, values };
}

export function readFilterMask(mask: Uint8Array | null | undefined, width: number, rect: Rect, sx = 1, sy = 1) {
  if (!mask) return null;
  const result = new Uint8Array(rect.w * rect.h);
  if (sx === 1 && sy === 1) {
    for (let row = 0; row < rect.h; row++) {
      const start = (rect.y + row) * width + rect.x;
      result.set(mask.subarray(start, start + rect.w), row * rect.w);
    }
    return result;
  }
  for (let row = 0; row < rect.h; row++) {
    for (let col = 0; col < rect.w; col++) {
      result[row * rect.w + col] = mask[Math.floor((rect.y + row) / sy) * width + Math.floor((rect.x + col) / sx)];
    }
  }
  return result;
}

interface FilterPatchOptions {
  filter: FilterJob;
  width: number;
  height: number;
  budget: number;
  newLayer: boolean;
  current: () => boolean;
  read: (rect: Rect) => Promise<Uint8Array>;
  compute: (pixels: Uint8Array, rect: Rect) => Promise<Uint8Array | null>;
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  /** How far the filter reads around each pixel (the built-in filters have their own); 0 for one worked out on the whole picture */
  pad?: number;
}

/** Tiles worked out at a time: larger blocks repeat less of the surroundings a filter reads */
const BLOCK = 1024;

/** Stage compressed changes before editing the layer so cancellation never commits a partial filter. */
export async function buildTiledFilterPatch(options: FilterPatchOptions) {
  const { filter, width, height, budget, newLayer, current, read, compute, bounds } = options;
  const beforeTiles: TileData[] = [];
  const afterTiles: TileData[] = [];
  const side = 256;
  const pad = options.pad ?? filterReach(filter.id, filter.values) ?? 0;
  const x0 = Math.floor((bounds?.minX ?? 0) / side) * side;
  const y0 = Math.floor((bounds?.minY ?? 0) / side) * side;
  const x1 = Math.min(width, (Math.floor((bounds?.maxX ?? width - 1) / side) + 1) * side);
  const y1 = Math.min(height, (Math.floor((bounds?.maxY ?? height - 1) / side) + 1) * side);
  let bytes = 0;
  // Compressed off the main thread while the next block is worked out, one block behind at most
  let packing: Promise<void> = Promise.resolve();
  const pack = async (before: TileData[], after: TileData[]) => {
    const packed = await compressTiles([...before, ...after]);
    for (const tile of packed) bytes += tile.byteLength ?? 0;
    beforeTiles.push(...packed.slice(0, before.length));
    afterTiles.push(...packed.slice(before.length));
  };
  for (let y = y0; y < y1; y += BLOCK) {
    for (let x = x0; x < x1; x += BLOCK) {
      if (!current()) return null;
      const block = { x, y, w: Math.min(BLOCK, x1 - x), h: Math.min(BLOCK, y1 - y) };
      const left = Math.max(0, x - pad);
      const top = Math.max(0, y - pad);
      const rect = { x: left, y: top, w: Math.min(width, x + block.w + pad) - left, h: Math.min(height, y + block.h + pad) - top };
      const source = await read(rect);
      if (!current() || !source) return null;
      const filtered = await compute(source, rect);
      if (!current() || !filtered) return null;
      const after = cutPixels(filtered, rect, block);
      // A new layer keeps every tile with something on it, an edited one the tiles that changed
      const from = newLayer ? null : cutPixels(source, rect, block);
      const tiles = await changedFilterTiles(from, after, block, side, () => !current());
      if (!tiles) return null;
      await packing;
      if (bytes > budget) return null;
      packing = pack(tiles.before, tiles.after);
      packing.catch(() => {}); // reported where it is awaited
    }
  }
  await packing;
  return !current() || bytes > budget ? null : { beforeTiles, afterTiles };
}
