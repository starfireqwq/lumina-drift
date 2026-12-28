import {
  DEFAULT_TILE_SIZE, compressTileBuffer, decompressTileBuffer, getTileBounds, parseTileKey, restoreCanvasCut, tileKey,
  type CanvasCut, type LayerTileSnapshot, type TileData, type VectorAnchor, type VectorStroke,
} from '@atelier/shared';

/** What a change of canvas size does to one layer: move everything, then put back what an earlier change cut off */
export interface LayerResizeJob {
  layer: LayerTileSnapshot;
  move: { offsetX: number; offsetY: number } | null;
  width: number;
  height: number;
  part?: CanvasCut['layers'][number];
  kept?: CanvasCut['kept'];
}

export function resizeLayer({ layer, move, width, height, part, kept }: LayerResizeJob): LayerTileSnapshot {
  const moved = move ? shiftLayerSnapshot(layer, move.offsetX, move.offsetY, width, height) : layer;
  return part && kept ? restoreCanvasCut(moved, part, kept, width, height) : moved;
}

function toUint8Array(data: unknown): Uint8Array {
  if (!data) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)) {
    return new Uint8Array((data as { data: number[] }).data);
  }
  if (Array.isArray(data)) return new Uint8Array(data);
  return new Uint8Array(0);
}

export function detachTileBytes(data: unknown): Uint8Array {
  const u8 = toUint8Array(data);
  if (u8.byteOffset !== 0 || u8.byteLength !== u8.buffer.byteLength) {
    // IndexedDB clones the whole backing buffer. Buffer.slice would keep a view into it.
    return Uint8Array.prototype.slice.call(u8);
  }
  return u8;
}

export function detachOfflineTile(tile: TileData): TileData {
  const data = detachTileBytes(tile.data);
  return { ...tile, data, byteLength: data.byteLength };
}

export function decodeRawTile(tile: TileData): Uint8Array | null {
  if (!tile || tile.width <= 0 || tile.height <= 0) return null;
  const bytes = toUint8Array(tile.data);
  const expectedLen = tile.width * tile.height * 4;
  if (bytes.length === 0 || expectedLen <= 0) return null;
  try {
    const raw =
      tile.compression === 'lz4' || tile.compression === 'ltile'
        ? decompressTileBuffer(bytes, tile.compression, expectedLen)
        : bytes.subarray(0, expectedLen);
    return raw.length >= expectedLen ? raw : null;
  } catch {
    return null;
  }
}

function hasAnyPixel(buf: Uint8Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) return true;
  }
  return false;
}

/** A vector stroke moved by (offsetX, offsetY): anchors, Bézier handles and bounds (canvas resize, layer alignment) */
export function shiftVectorStroke(stroke: VectorStroke, offsetX: number, offsetY: number): VectorStroke {
  const shiftAnchor = (a: VectorAnchor): VectorAnchor => ({
    ...a,
    x: a.x + offsetX,
    y: a.y + offsetY,
    ...(a.cp1x !== undefined ? { cp1x: a.cp1x + offsetX } : {}),
    ...(a.cp1y !== undefined ? { cp1y: a.cp1y + offsetY } : {}),
    ...(a.cp2x !== undefined ? { cp2x: a.cp2x + offsetX } : {}),
    ...(a.cp2y !== undefined ? { cp2y: a.cp2y + offsetY } : {}),
  });
  return {
    ...stroke,
    anchors: stroke.anchors.map(shiftAnchor),
    ...(stroke.holes ? { holes: stroke.holes.map(path => path.map(shiftAnchor)) } : {}),
    ...(stroke.booleanGroup ? { booleanGroup: {
      ...stroke.booleanGroup,
      sources: stroke.booleanGroup.sources.map(source => shiftVectorStroke(source, offsetX, offsetY)),
    } } : {}),
    bounds: stroke.bounds
      ? {
          minX: stroke.bounds.minX + offsetX,
          minY: stroke.bounds.minY + offsetY,
          maxX: stroke.bounds.maxX + offsetX,
          maxY: stroke.bounds.maxY + offsetY,
        }
      : stroke.bounds,
  };
}

function strokeOverlapsCanvas(stroke: VectorStroke, width: number, height: number): boolean {
  const b = stroke.bounds;
  if (!b) return true;
  return b.maxX >= 0 && b.minX < width && b.maxY >= 0 && b.minY < height;
}

function shiftLayerSnapshot(
  layer: LayerTileSnapshot,
  offsetX: number,
  offsetY: number,
  newWidth: number,
  newHeight: number,
  tileSize: number = DEFAULT_TILE_SIZE
): LayerTileSnapshot {
  const passThrough = new Map<string, TileData>();
  const touched = new Map<string, Uint8Array>();

  const ensureDestTile = (col: number, row: number) => {
    const tb = getTileBounds(col, row, tileSize, newWidth, newHeight);
    if (tb.width <= 0 || tb.height <= 0) return null;
    const key = tileKey(col, row);
    let buf = touched.get(key);
    if (!buf) {
      buf = new Uint8Array(tb.width * tb.height * 4);
      const existing = passThrough.get(key);
      if (existing) {
        const rawExisting = decodeRawTile(existing);
        if (rawExisting && rawExisting.length >= tb.width * tb.height * 4) {
          buf.set(rawExisting.subarray(0, tb.width * tb.height * 4));
        }
        passThrough.delete(key);
      }
      touched.set(key, buf);
    }
    return { buf, tw: tb.width, th: tb.height, tx0: tb.x, ty0: tb.y };
  };

  for (const srcTile of layer.tiles || []) {
    if (!srcTile || srcTile.width <= 0 || srcTile.height <= 0) continue;
    const dx0 = srcTile.col * tileSize + offsetX;
    const dy0 = srcTile.row * tileSize + offsetY;
    const ix0 = Math.max(0, dx0);
    const iy0 = Math.max(0, dy0);
    const ix1 = Math.min(newWidth, dx0 + srcTile.width);
    const iy1 = Math.min(newHeight, dy0 + srcTile.height);
    if (ix0 >= ix1 || iy0 >= iy1) continue;

    if (offsetX === 0 && offsetY === 0) {
      const tb = getTileBounds(srcTile.col, srcTile.row, tileSize, newWidth, newHeight);
      if (
        tb.width === srcTile.width &&
        tb.height === srcTile.height &&
        dx0 + srcTile.width <= newWidth &&
        dy0 + srcTile.height <= newHeight
      ) {
        const key = tileKey(srcTile.col, srcTile.row);
        if (!touched.has(key)) {
          passThrough.set(key, srcTile);
          continue;
        }
      }
    }

    const srcRaw = decodeRawTile(srcTile);
    if (!srcRaw) continue;

    const minCol = Math.floor(ix0 / tileSize);
    const maxCol = Math.floor((ix1 - 1) / tileSize);
    const minRow = Math.floor(iy0 / tileSize);
    const maxRow = Math.floor((iy1 - 1) / tileSize);

    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const dst = ensureDestTile(col, row);
        if (!dst) continue;
        const cx0 = Math.max(ix0, dst.tx0);
        const cy0 = Math.max(iy0, dst.ty0);
        const cx1 = Math.min(ix1, dst.tx0 + dst.tw);
        const cy1 = Math.min(iy1, dst.ty0 + dst.th);
        const copyW = cx1 - cx0;
        const copyH = cy1 - cy0;
        if (copyW <= 0 || copyH <= 0) continue;

        const srcX = cx0 - dx0;
        const dstX = cx0 - dst.tx0;
        const rowBytes = copyW * 4;
        for (let r = 0; r < copyH; r++) {
          const srcOff = ((cy0 + r - dy0) * srcTile.width + srcX) * 4;
          const dstOff = ((cy0 + r - dst.ty0) * dst.tw + dstX) * 4;
          dst.buf.set(srcRaw.subarray(srcOff, srcOff + rowBytes), dstOff);
        }
      }
    }
  }

  const shiftedTiles: TileData[] = Array.from(passThrough.values());
  for (const [key, buf] of touched.entries()) {
    if (!hasAnyPixel(buf)) continue;
    const { col, row } = parseTileKey(key);
    const tb = getTileBounds(col, row, tileSize, newWidth, newHeight);
    const { compression, data } = compressTileBuffer(buf, 'lz4');
    shiftedTiles.push({
      col,
      row,
      width: tb.width,
      height: tb.height,
      compression,
      data,
      byteLength: data.byteLength,
    });
  }

  const shiftedVectors = (layer.vectorStrokes || [])
    .map((s) => shiftVectorStroke(s, offsetX, offsetY))
    .filter((s) => strokeOverlapsCanvas(s, newWidth, newHeight));

  return {
    layerId: layer.layerId,
    name: layer.name,
    tiles: shiftedTiles,
    ...(shiftedVectors.length > 0 ? { vectorStrokes: shiftedVectors } : {}),
  };
}
