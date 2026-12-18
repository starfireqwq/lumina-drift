/**
 * Clone bakes (第四批 分身): the source's premultiplied tiles drawn again at one or more offsets.
 * Pure tile math, no GPU, so a clone that is only moved by whole pixels is an exact copy.
 */

export interface TileGrid {
  width: number;
  height: number;
  tileSize: number;
}

export type TileKey = string;
export const tileKeyOf = (col: number, row: number): TileKey => `${col},${row}`;
export const parseTileKey = (key: TileKey) => {
  const [col, row] = key.split(',').map(Number);
  return { col, row };
};

export function tileRect(grid: TileGrid, col: number, row: number) {
  const x = col * grid.tileSize;
  const y = row * grid.tileSize;
  return { x, y, w: Math.max(0, Math.min(grid.tileSize, grid.width - x)), h: Math.max(0, Math.min(grid.tileSize, grid.height - y)) };
}

const cols = (grid: TileGrid) => Math.ceil(grid.width / grid.tileSize);
const rows = (grid: TileGrid) => Math.ceil(grid.height / grid.tileSize);

/** Tiles of the grid a canvas rect touches */
export function tilesInRect(grid: TileGrid, x: number, y: number, w: number, h: number): TileKey[] {
  const out: TileKey[] = [];
  if (w <= 0 || h <= 0) return out;
  const c0 = Math.max(0, Math.floor(x / grid.tileSize));
  const r0 = Math.max(0, Math.floor(y / grid.tileSize));
  const c1 = Math.min(cols(grid) - 1, Math.floor((x + w - 1) / grid.tileSize));
  const r1 = Math.min(rows(grid) - 1, Math.floor((y + h - 1) / grid.tileSize));
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(tileKeyOf(c, r));
  return out;
}

export interface ClonePlan {
  /** Output tiles to compute */
  outputs: TileKey[];
  /** Source tiles those outputs read */
  needed: TileKey[];
}

/**
 * Which clone tiles change when the given source tiles change, and which source tiles are needed
 * to redraw them (a moved copy straddles up to four source tiles).
 */
export function planClone(grid: TileGrid, changed: Iterable<TileKey>, offsets: ReadonlyArray<{ x: number; y: number }>): ClonePlan {
  const outputs = new Set<TileKey>();
  for (const key of changed) {
    const { col, row } = parseTileKey(key);
    const r = tileRect(grid, col, row);
    for (const o of offsets) for (const k of tilesInRect(grid, r.x + o.x, r.y + o.y, r.w, r.h)) outputs.add(k);
  }
  const needed = new Set<TileKey>();
  for (const key of outputs) {
    const { col, row } = parseTileKey(key);
    const r = tileRect(grid, col, row);
    for (const o of offsets) for (const k of tilesInRect(grid, r.x - o.x, r.y - o.y, r.w, r.h)) needed.add(k);
  }
  return { outputs: [...outputs], needed: [...needed] };
}

/**
 * One clone tile: every copy (in order, later on top) of the source pixels that lands on it,
 * composited source-over in premultiplied RGBA. null = fully transparent.
 */
export function composeCloneTile(
  grid: TileGrid,
  col: number,
  row: number,
  offsets: ReadonlyArray<{ x: number; y: number }>,
  source: (col: number, row: number) => Uint8Array | null | undefined,
): Uint8Array | null {
  const out = tileRect(grid, col, row);
  if (!out.w || !out.h) return null;
  let dst: Uint8Array | null = null;
  for (const o of offsets) {
    // The part of the source this copy shows inside the output tile
    const sx = out.x - o.x;
    const sy = out.y - o.y;
    for (const key of tilesInRect(grid, sx, sy, out.w, out.h)) {
      const { col: sc, row: sr } = parseTileKey(key);
      const src = source(sc, sr);
      if (!src) continue;
      const s = tileRect(grid, sc, sr);
      const x0 = Math.max(s.x, sx);
      const y0 = Math.max(s.y, sy);
      const x1 = Math.min(s.x + s.w, sx + out.w);
      const y1 = Math.min(s.y + s.h, sy + out.h);
      if (x1 <= x0 || y1 <= y0) continue;
      dst ??= new Uint8Array(out.w * out.h * 4);
      const span = x1 - x0;
      for (let y = y0; y < y1; y++) {
        let si = ((y - s.y) * s.w + (x0 - s.x)) * 4;
        let di = ((y - sy) * out.w + (x0 - sx)) * 4;
        for (let i = 0; i < span; i++, si += 4, di += 4) {
          const a = src[si + 3];
          if (a === 0) continue;
          if (a === 255 || dst[di + 3] === 0) {
            dst[di] = src[si];
            dst[di + 1] = src[si + 1];
            dst[di + 2] = src[si + 2];
            dst[di + 3] = a;
            continue;
          }
          const k = 255 - a;
          dst[di] = src[si] + ((dst[di] * k + 127) / 255 | 0);
          dst[di + 1] = src[si + 1] + ((dst[di + 1] * k + 127) / 255 | 0);
          dst[di + 2] = src[si + 2] + ((dst[di + 2] * k + 127) / 255 | 0);
          dst[di + 3] = a + ((dst[di + 3] * k + 127) / 255 | 0);
        }
      }
    }
  }
  if (!dst) return null;
  for (let i = 3; i < dst.length; i += 4) if (dst[i]) return dst;
  return null;
}

/** Bounding box of the occupied source tiles (canvas pixels), or null */
export function tilesBounds(grid: TileGrid, keys: Iterable<TileKey>) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const key of keys) {
    const { col, row } = parseTileKey(key);
    const r = tileRect(grid, col, row);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Tight content box of premultiplied tiles (alpha > 0), or null */
export function contentBounds(grid: TileGrid, tiles: Iterable<[TileKey, Uint8Array]>) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [key, px] of tiles) {
    const { col, row } = parseTileKey(key);
    const r = tileRect(grid, col, row);
    for (let y = 0; y < r.h; y++) {
      const base = y * r.w * 4 + 3;
      for (let x = 0; x < r.w; x++) {
        if (!px[base + x * 4]) continue;
        const gx = r.x + x;
        const gy = r.y + y;
        if (gx < minX) minX = gx;
        if (gx > maxX) maxX = gx;
        if (gy < minY) minY = gy;
        if (gy > maxY) maxY = gy;
      }
    }
  }
  return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
