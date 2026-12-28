import { INFINITE_MIN_TILE_COORD, INFINITE_MAX_TILE_COORD, isValidTileCoord } from '@atelier/shared';
import type { Slot } from '../TileAtlas';

type Offset = -1 | 0 | 1;

export interface GutterRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface GutterTile {
  col: number;
  row: number;
  w: number;
  h: number;
  slot: Slot;
}

export interface GutterWrite {
  target: Slot;
  rect: GutterRect;
  source: { slot: Slot; rect: GutterRect } | null;
}

type DirectionPlan = { dc: Offset; dr: Offset } & (
  | { kind: 'copy' | 'clear'; writes: GutterWrite[] }
  | { kind: 'clamp' | 'defer' }
);

export function forEachGutterTile(col: number, row: number, cols: number, rows: number,
  visit: (col: number, row: number) => void,
  infinite = false,
): void {
  for (let r = Math.max(infinite ? INFINITE_MIN_TILE_COORD : 0, row - 1); r <= Math.min(infinite ? INFINITE_MAX_TILE_COORD : rows - 1, row + 1); r++) {
    for (let c = Math.max(infinite ? INFINITE_MIN_TILE_COORD : 0, col - 1); c <= Math.min(infinite ? INFINITE_MAX_TILE_COORD : cols - 1, col + 1); c++) visit(c, r);
  }
}

const OFFSETS: readonly Offset[] = [-1, 0, 1];

function sourceSpans(offset: Offset, size: number, length: number) {
  if (offset === 0) return [{ start: 0, length }];
  const copied = Math.min(size, length);
  const body = { start: offset < 0 ? size - copied : 0, length: copied };
  if (copied === length) return [body];
  // A canvas-edge tile can be narrower than the gutter. Repeat its outermost texel
  // at 1:1 so a linear sampler cannot blend outside a stretched one-texel source frame.
  const edge = { start: offset < 0 ? 0 : size - 1, length: 1 };
  const padding = Array.from({ length: length - copied }, () => edge);
  return offset < 0 ? [...padding, body] : [body, ...padding];
}

/** Plans independent atlas-page rectangles for each of the eight sides and corners. */
export function planTileGutters(tile: GutterTile, cols: number, rows: number, gutter: number,
  lookup: (col: number, row: number) => GutterTile | 'cold' | undefined,
  infinite = false,
): DirectionPlan[] {
  const plans: DirectionPlan[] = [];
  for (const dr of OFFSETS) {
    for (const dc of OFFSETS) {
      if (dc === 0 && dr === 0) continue;
      const col = tile.col + dc;
      const row = tile.row + dr;
      if (!isValidTileCoord(col, row, cols, rows, infinite)) {
        plans.push({ dc, dr, kind: 'clamp' });
        continue;
      }
      const neighbor = lookup(col, row);
      if (neighbor === 'cold') {
        plans.push({ dc, dr, kind: 'defer' });
        continue;
      }
      const rect = {
        x: tile.slot.x + (dc < 0 ? -gutter : dc > 0 ? tile.w : 0),
        y: tile.slot.y + (dr < 0 ? -gutter : dr > 0 ? tile.h : 0),
        width: dc === 0 ? tile.w : gutter,
        height: dr === 0 ? tile.h : gutter,
      };
      if (!neighbor) {
        plans.push({ dc, dr, kind: 'clear', writes: [{ target: tile.slot, rect, source: null }] });
        continue;
      }

      const writes: GutterWrite[] = [];
      const xs = sourceSpans(dc, neighbor.w, rect.width);
      const ys = sourceSpans(dr, neighbor.h, rect.height);
      let y = rect.y;
      for (const sy of ys) {
        let x = rect.x;
        for (const sx of xs) {
          const { length: width } = sx;
          const { length: height } = sy;
          writes.push({
            target: tile.slot,
            rect: { x, y, width, height },
            source: {
              slot: neighbor.slot,
              rect: { x: neighbor.slot.x + sx.start, y: neighbor.slot.y + sy.start, width, height },
            },
          });
          x += width;
        }
        y += sy.length;
      }
      plans.push({ dc, dr, kind: 'copy', writes });
    }
  }
  return plans;
}
