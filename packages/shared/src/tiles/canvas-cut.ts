import type { LayerTileSnapshot, TileData } from '../types/tiles';
import { compressTileBuffer, decompressTileBuffer } from './tile-compress';
import { DEFAULT_TILE_SIZE, getTileBounds, tileKey } from './tile-math';

/** What a canvas resize cuts off: the tiles and strokes (in the old coordinates) that no longer fit */
export interface CanvasCut {
  /** The part of the old canvas that stays, in the old coordinates */
  kept: { x0: number; y0: number; x1: number; y1: number };
  layers: Array<{ layerId: string; tiles: TileData[]; strokes?: Array<{ at: number; stroke: any }> }>;
  bytes: number;
}

const bytesOf = (data: unknown): Uint8Array => {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Uint8Array(data as ArrayBuffer);
};

const pixelsOf = (tile: TileData | undefined): Uint8Array | null => {
  if (!tile || tile.width <= 0 || tile.height <= 0) return null;
  const length = tile.width * tile.height * 4;
  const bytes = bytesOf(tile.data);
  if (!bytes.length) return null;
  const raw = tile.compression === 'raw' ? bytes : decompressTileBuffer(bytes, tile.compression, length);
  return raw.length >= length ? raw : null;
};

/** The content of `layers` that a resize from `from` to `to`, moved by the offset, loses (null: nothing) */
export function takeCanvasCut(
  layers: readonly LayerTileSnapshot[],
  from: { width: number; height: number },
  to: { width: number; height: number; offsetX: number; offsetY: number },
): CanvasCut | null {
  const kept = {
    x0: Math.max(0, -to.offsetX), y0: Math.max(0, -to.offsetY),
    x1: Math.min(from.width, to.width - to.offsetX), y1: Math.min(from.height, to.height - to.offsetY),
  };
  if (kept.x0 === 0 && kept.y0 === 0 && kept.x1 === from.width && kept.y1 === from.height) return null;
  const cut: CanvasCut = { kept, layers: [], bytes: 0 };
  for (const layer of layers) {
    const tiles: TileData[] = [];
    for (const tile of layer.tiles ?? []) {
      const x = tile.col * DEFAULT_TILE_SIZE, y = tile.row * DEFAULT_TILE_SIZE;
      if (tile.width <= 0 || tile.height <= 0) continue;
      if (x >= kept.x0 && y >= kept.y0 && x + tile.width <= kept.x1 && y + tile.height <= kept.y1) continue;
      const data = bytesOf(tile.data).slice();
      tiles.push({ ...tile, data, byteLength: data.byteLength });
      cut.bytes += data.byteLength + 64;
    }
    const strokes: Array<{ at: number; stroke: any }> = [];
    (layer.vectorStrokes ?? []).forEach((stroke, at) => {
      const b = stroke?.bounds;
      if (!b || (b.maxX >= -to.offsetX && b.minX <= to.width - to.offsetX && b.maxY >= -to.offsetY && b.minY <= to.height - to.offsetY)) return;
      strokes.push({ at, stroke });
      cut.bytes += JSON.stringify(stroke).length * 2;
    });
    if (tiles.length || strokes.length) cut.layers.push({ layerId: layer.layerId, tiles, ...(strokes.length ? { strokes } : {}) });
  }
  return cut.layers.length ? cut : null;
}

/** Puts a cut back into a layer that already has its old size again; what is inside the kept part stays as it is now */
export function restoreCanvasCut(
  layer: LayerTileSnapshot,
  cut: CanvasCut['layers'][number],
  kept: CanvasCut['kept'],
  width: number,
  height: number,
): LayerTileSnapshot {
  const tiles = new Map((layer.tiles ?? []).map((tile) => [tileKey(tile.col, tile.row), tile]));
  for (const old of cut.tiles) {
    const box = getTileBounds(old.col, old.row, DEFAULT_TILE_SIZE, width, height);
    const from = pixelsOf(old);
    if (!from || box.width !== old.width || box.height !== old.height) continue;
    const out = from.slice(0, box.width * box.height * 4);
    const x0 = Math.max(box.x, kept.x0), x1 = Math.min(box.x + box.width, kept.x1);
    const y0 = Math.max(box.y, kept.y0), y1 = Math.min(box.y + box.height, kept.y1);
    if (x1 > x0 && y1 > y0) {
      const live = tiles.get(tileKey(old.col, old.row));
      const now = live?.width === old.width && live.height === old.height ? pixelsOf(live) : null;
      for (let y = y0; y < y1; y++) {
        const a = ((y - box.y) * box.width + x0 - box.x) * 4, b = a + (x1 - x0) * 4;
        if (now) out.set(now.subarray(a, b), a);
        else out.fill(0, a, b);
      }
    }
    const { compression, data } = compressTileBuffer(out, 'lz4');
    tiles.set(tileKey(old.col, old.row), { col: old.col, row: old.row, width: box.width, height: box.height, compression, data, byteLength: data.byteLength });
  }
  const strokes = [...(layer.vectorStrokes ?? [])];
  for (const { at, stroke } of cut.strokes ?? []) strokes.splice(Math.min(at, strokes.length), 0, stroke);
  return { ...layer, tiles: [...tiles.values()], ...(strokes.length ? { vectorStrokes: strokes } : {}) };
}
