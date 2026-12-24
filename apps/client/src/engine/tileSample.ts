import { DEFAULT_TILE_SIZE } from '@atelier/shared';

const TS = DEFAULT_TILE_SIZE;

/** How a small picture of the canvas is laid out: `placement` null stretches the canvas over all of it */
export interface TileSampleView {
  canvasWidth: number;
  canvasHeight: number;
  width: number;
  height: number;
  placement: { x: number; y: number; scale: number } | null;
}

/** One tile shrunk to its place in the small picture (straight alpha) */
export interface TileSample {
  left: number;
  top: number;
  width: number;
  height: number;
  px: Uint8ClampedArray<ArrayBuffer>;
}

export function tileSampleBounds(view: TileSampleView, col: number, row: number, w: number, h: number) {
  const { width, height, placement } = view;
  const tx = col * TS;
  const ty = row * TS;
  if (placement) {
    const { x, y, scale } = placement;
    return {
      left: Math.max(0, Math.floor(x + tx * scale)),
      top: Math.max(0, Math.floor(y + ty * scale)),
      right: Math.min(width, Math.ceil(x + (tx + w) * scale)),
      bottom: Math.min(height, Math.ceil(y + (ty + h) * scale)),
    };
  }
  const sx = width / view.canvasWidth;
  const sy = height / view.canvasHeight;
  // Assign each pixel to one tile so clearing a warmed tile can't erase its neighbor.
  return {
    left: Math.ceil(tx * sx - 0.5),
    top: Math.ceil(ty * sy - 0.5),
    right: Math.ceil((tx + w) * sx - 0.5),
    bottom: Math.ceil((ty + h) * sy - 0.5),
  };
}

/**
 * Writes a tile's shrunk pixels into `data`, a picture `stride` wide that starts at (originX, originY).
 * Every canvas pixel under a small pixel counts (picking one of them breaks thin lines into dots).
 */
export function paintTileSample(
  view: TileSampleView,
  tile: { col: number; row: number; w: number; h: number },
  raw: Uint8Array,
  data: Uint8ClampedArray,
  stride: number,
  originX = 0,
  originY = 0,
): void {
  const { placement } = view;
  const sx = placement?.scale ?? view.width / view.canvasWidth;
  const sy = placement?.scale ?? view.height / view.canvasHeight;
  const x = placement?.x ?? 0;
  const y = placement?.y ?? 0;
  const tx = tile.col * TS;
  const ty = tile.row * TS;
  const { left, top, right, bottom } = tileSampleBounds(view, tile.col, tile.row, tile.w, tile.h);
  // The tile's pixels under one small pixel, at least one
  const span = (at: number, from: number, scale: number, start: number, size: number): [number, number] => {
    const a = Math.min(size - 1, Math.max(0, Math.floor((at - from) / scale - start)));
    return [a, Math.min(size, Math.max(a + 1, Math.floor((at + 1 - from) / scale - start)))];
  };
  const columns = Array.from({ length: Math.max(0, right - left) }, (_, i) => span(left + i, x, sx, tx, tile.w));
  for (let py = top; py < bottom; py++) {
    const [y0, y1] = span(py, y, sy, ty, tile.h);
    let di = ((py - originY) * stride + left - originX) * 4;
    for (const [x0, x1] of columns) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let ly = y0; ly < y1; ly++) {
        for (let si = (ly * tile.w + x0) * 4, end = (ly * tile.w + x1) * 4; si < end; si += 4) {
          r += raw[si];
          g += raw[si + 1];
          b += raw[si + 2];
          a += raw[si + 3];
        }
      }
      const alpha = Math.round(a / ((y1 - y0) * (x1 - x0)));
      if (alpha) {
        const k = 255 / a;
        data[di] = Math.min(255, Math.round(r * k));
        data[di + 1] = Math.min(255, Math.round(g * k));
        data[di + 2] = Math.min(255, Math.round(b * k));
        data[di + 3] = alpha;
      }
      di += 4;
    }
  }
}

/** Shrinks one decoded tile; null when nothing of it lands on a pixel of the small picture */
export function sampleTile(
  view: TileSampleView,
  tile: { col: number; row: number; w: number; h: number },
  raw: Uint8Array,
): TileSample | null {
  const { left, top, right, bottom } = tileSampleBounds(view, tile.col, tile.row, tile.w, tile.h);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  const px = new Uint8ClampedArray(width * height * 4);
  paintTileSample(view, tile, raw, px, width, left, top);
  return { left, top, width, height, px };
}

/** Lays a sample over a picture; its empty pixels leave what a neighbor put there */
export function composeTileSample(image: { width: number; data: Uint8ClampedArray }, sample: TileSample): void {
  const out = image.data;
  for (let y = 0; y < sample.height; y++) {
    let si = y * sample.width * 4;
    let di = ((sample.top + y) * image.width + sample.left) * 4;
    for (let x = 0; x < sample.width; x++, si += 4, di += 4) {
      const a = sample.px[si + 3];
      if (!a) continue;
      out[di] = sample.px[si];
      out[di + 1] = sample.px[si + 1];
      out[di + 2] = sample.px[si + 2];
      out[di + 3] = a;
    }
  }
}
