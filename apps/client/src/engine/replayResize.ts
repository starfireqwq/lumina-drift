import { DEFAULT_TILE_SIZE, getTileBounds } from '@atelier/shared';

/**
 * Canvas size changes in the replay history.
 *
 * History tiles sit on the canvas as it was when they were drawn. A crop that moves the picture by
 * anything but whole tiles leaves them out of step with every later stroke, so a size change is
 * written into the history: one op per layer that starts the layer over with its pixels after the
 * change, marked with how the canvas changed. Older ops are drawn moved by that much.
 */
export interface ReplayResize {
  /** The same for every op of one size change */
  id: number;
  dx: number;
  dy: number;
  fromW: number;
  fromH: number;
}

/** Where an op's tiles go on the canvas as it is now, and the canvas size they were cut for */
export interface ReplayPlace {
  dx: number;
  dy: number;
  width: number;
  height: number;
  /** Size changes that came after the op */
  epoch: number;
}

export function replayResizeOf(op: any): ReplayResize | null {
  const r = op?.payload?.resize;
  if (!r || typeof r !== 'object') return null;
  const { id, dx, dy, fromW, fromH } = r;
  if (![id, dx, dy, fromW, fromH].every(Number.isInteger) || fromW <= 0 || fromH <= 0) return null;
  return { id, dx, dy, fromW, fromH };
}

/** One place per op, for ops in order on a canvas that ended up `width` × `height` */
export function replayPlaces(ops: readonly any[], width: number, height: number): ReplayPlace[] {
  const places: ReplayPlace[] = new Array(ops.length);
  let place: ReplayPlace = { dx: 0, dy: 0, width, height, epoch: 0 };
  let change: ReplayResize | null = null;
  for (let i = ops.length - 1; i >= 0; i--) {
    const own = replayResizeOf(ops[i]);
    if (change && own?.id !== change.id) {
      place = { dx: place.dx + change.dx, dy: place.dy + change.dy, width: change.fromW, height: change.fromH, epoch: place.epoch + 1 };
    }
    change = own;
    places[i] = place;
  }
  return places;
}

/** The op after the last recorded size change; everything before it belongs to an older canvas size */
export function firstOpAfterResize(ops: readonly any[]): number {
  for (let i = ops.length - 1; i >= 0; i--) if (replayResizeOf(ops[i])) return i + 1;
  return 0;
}

function sameBytes(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Makes the replay end on the real picture. Histories from before size changes were recorded, or whose
 * oldest part was dropped to save space, leave tiles that differ from the canvas: those tiles are
 * added from the canvas itself, where the history stops being right about them.
 */
export function settleReplayWithSnapshot(
  ops: any[],
  snapshotLayers: ReadonlyArray<{ layerId: string; tiles?: ReadonlyArray<any> }> | null | undefined,
  drawnLayerIds: ReadonlySet<string>,
  canvasWidth: number,
  canvasHeight: number,
): any[] {
  if (ops.length === 0 || !Array.isArray(snapshotLayers)) return ops;
  const start = firstOpAfterResize(ops);
  const last = new Map<string, { index: number; tile: any }>();
  // The last op whose tiles were cut for another canvas size
  let oldSizeUntil = -1;
  const from = start > 0 ? ops.findIndex((op) => replayResizeOf(op)?.id === replayResizeOf(ops[start - 1])!.id) : 0;
  for (let i = from; i < ops.length; i++) {
    const op = ops[i];
    if (String(op?.opType).toUpperCase() === 'LAYER_CLEAR') {
      for (const key of last.keys()) if (key.startsWith(`${op.layerId}\0`)) last.delete(key);
    }
    for (const tile of Array.isArray(op?.payload?.tiles) ? op.payload.tiles : []) {
      if (!Number.isInteger(tile?.col) || !Number.isInteger(tile?.row)) continue;
      last.set(`${op.layerId}\0${tile.col}_${tile.row}`, { index: i, tile });
      const scaled = Number(tile.scale) > 0 && Number(tile.scale) < 1;
      const now = getTileBounds(tile.col, tile.row, DEFAULT_TILE_SIZE, canvasWidth, canvasHeight);
      if (now.width <= 0 || now.height <= 0
        || (!scaled && Number.isFinite(tile.width) && Number.isFinite(tile.height) && (tile.width !== now.width || tile.height !== now.height))) oldSizeUntil = i;
    }
  }

  const historyTrimmed = Number(ops[0]?.seq) > 1;
  const atStart: any[] = [], afterOldSize: any[] = [], atEnd: any[] = [];
  for (const layer of snapshotLayers) {
    if (!drawnLayerIds.has(layer?.layerId) || !Array.isArray(layer.tiles)) continue;
    const groups = new Map<any[], any[]>();
    for (const tile of layer.tiles) {
      if (!tile?.data) continue;
      const seen = last.get(`${layer.layerId}\0${tile.col}_${tile.row}`);
      if (seen && sameBytes(seen.tile.data, tile.data)) continue;
      const where = oldSizeUntil >= 0 && (seen?.index ?? -1) <= oldSizeUntil ? afterOldSize
        : !seen && historyTrimmed && start === 0 ? atStart : atEnd;
      groups.set(where, [...(groups.get(where) ?? []), tile]);
    }
    for (const [where, tiles] of groups) {
      const near = where === atStart ? ops[0] : where === atEnd ? ops[ops.length - 1] : ops[oldSizeUntil];
      where.push({ seq: near.seq, createdAt: near.createdAt, layerId: layer.layerId, opType: 'TILE_PATCH', payload: { tiles } });
    }
  }
  if (atStart.length + afterOldSize.length + atEnd.length === 0) return ops;
  return [...atStart, ...ops.slice(0, oldSizeUntil + 1), ...afterOldSize, ...ops.slice(oldSizeUntil + 1), ...atEnd];
}
