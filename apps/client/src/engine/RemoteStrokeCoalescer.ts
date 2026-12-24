import type { OpBroadcastPacket, TileData } from '@atelier/shared';

export interface RemoteCoalesceStats {
  totalOpsIn: number;
  totalOpsApplied: number;
  coalescedTilesDropped: number;
  coalescedBatches: number;
  deferredBatches: number;
}

export interface CoalescedRemoteBatch {
  ops: OpBroadcastPacket[];
  touchedLayers: string[];
  droppedTileCount: number;
}

/**
 * Computes the dedicated GPU tile quota reserved for remote-active regions in multiplayer mode
 * so teammates' edits near the viewport do not thrash local tiles or get evicted immediately.
 */
export function computeRemoteActiveTileQuota(
  totalSoftGpuTileLimit: number,
  isConstrained: boolean,
): number {
  const safeTotal = Math.max(16, Math.floor(totalSoftGpuTileLimit));
  const ratio = isConstrained ? 0.22 : 0.2;
  const minQuota = Math.min(8, Math.floor(safeTotal * 0.25));
  const maxQuota = Math.floor(safeTotal * 0.25);
  return Math.max(minQuota, Math.min(maxQuota, Math.floor(safeTotal * ratio)));
}

function isSimpleTilePatchOp(op: OpBroadcastPacket): boolean {
  if (!op.layerId) return false;
  if (op.opType !== 'TILE_PATCH') return false;
  const payload = op.payload as { tiles?: unknown; clearFirst?: boolean; isUndo?: boolean; ackOf?: string } | null | undefined;
  return Boolean(payload && Array.isArray(payload.tiles) && !payload.clearFirst && !payload.isUndo && !payload.ackOf);
}

/**
 * Coalesces bursts of incoming remote TILE_PATCH packets within the same animation frame
 * (Frame-Coalesced Remote Commit) so multiple consecutive updates to the same `(layerId, col, row)`
 * tile from remote painters collapse into a single GPU upload per frame without losing ordering
 * semantics for non-tile ops (vector strokes, fills, clears, undo/redo).
 */
export class RemoteStrokeCoalescer {
  private stats: RemoteCoalesceStats = {
    totalOpsIn: 0,
    totalOpsApplied: 0,
    coalescedTilesDropped: 0,
    coalescedBatches: 0,
    deferredBatches: 0,
  };

  /**
   * Coalesces contiguous runs of simple `TILE_PATCH` ops on the same layer.
   * For each `(col, row)` touched multiple times within a contiguous run on the same layer,
   * only the latest full-tile payload (largest seq / latest arrival) is retained.
   * Non-tile ops or ops with `clearFirst`/`isUndo` act as ordering barriers so semantics stay exact.
   */
  coalesceBatch(ops: readonly OpBroadcastPacket[]): CoalescedRemoteBatch {
    this.stats.totalOpsIn += ops.length;
    if (ops.length <= 1) {
      this.stats.totalOpsApplied += ops.length;
      const touchedLayers = ops.length === 1 && ops[0].layerId ? [ops[0].layerId] : [];
      return { ops: ops.slice(), touchedLayers, droppedTileCount: 0 };
    }

    const out: OpBroadcastPacket[] = [];
    const touchedSet = new Set<string>();
    let droppedTileCount = 0;

    // Group adjacent simple TILE_PATCH ops by layerId between ordering barriers.
    // Because ops on different layers commute cleanly when there is no structural barrier,
    // we can coalesce per-layer within a barrier-free segment while keeping the last op's metadata.
    let i = 0;
    while (i < ops.length) {
      const op = ops[i];
      if (op.layerId) touchedSet.add(op.layerId);
      if (!isSimpleTilePatchOp(op)) {
        out.push(op);
        i++;
        continue;
      }

      // Collect a contiguous segment of simple TILE_PATCH ops
      const segStart = i;
      while (i < ops.length && isSimpleTilePatchOp(ops[i])) {
        if (ops[i].layerId) touchedSet.add(ops[i].layerId!);
        i++;
      }
      const segment = ops.slice(segStart, i);
      if (segment.length === 1) {
        out.push(segment[0]);
        continue;
      }

      // Per layer within the segment, coalesce duplicate (col, row) tiles while preserving
      // the latest op's seq/baseSeq/clientOpId/painter metadata.
      const byLayer = new Map<string, OpBroadcastPacket[]>();
      const layerOrder: string[] = [];
      for (const sOp of segment) {
        const lid = sOp.layerId!;
        let list = byLayer.get(lid);
        if (!list) {
          list = [];
          byLayer.set(lid, list);
          layerOrder.push(lid);
        }
        list.push(sOp);
      }

      for (const lid of layerOrder) {
        const layerOps = byLayer.get(lid)!;
        if (layerOps.length === 1) {
          out.push(layerOps[0]);
          continue;
        }
        // Only coalesce ops that share the same painter/baseSeq safety window, or when
        // multiple tiles from the same layer overlap in the same frame.
        // Keep the earliest baseSeq across coalesced ops so 3-way concurrency merge remains conservative.
        const tileMap = new Map<string, TileData>();
        let totalTilesIn = 0;
        let minBaseSeq: number | undefined;
        let lastOp = layerOps[layerOps.length - 1];

        for (const lOp of layerOps) {
          const payload = lOp.payload as { tiles: TileData[]; baseSeq?: number };
          if (typeof payload.baseSeq === 'number' && Number.isFinite(payload.baseSeq)) {
            minBaseSeq = minBaseSeq === undefined ? payload.baseSeq : Math.min(minBaseSeq, payload.baseSeq);
          }
          for (const t of payload.tiles) {
            if (!t) continue;
            totalTilesIn++;
            tileMap.set(`${t.col}_${t.row}`, t);
          }
          if ((lOp.seq || 0) >= (lastOp.seq || 0)) lastOp = lOp;
        }

        const mergedTiles = Array.from(tileMap.values());
        const dropped = Math.max(0, totalTilesIn - mergedTiles.length);
        droppedTileCount += dropped;
        const lastPayload = (lastOp.payload ?? {}) as Record<string, unknown>;
        const mergedOp: OpBroadcastPacket = {
          ...lastOp,
          ...(layerOps.some((o) => o.tilesMerged) ? { tilesMerged: true } : {}),
          payload: {
            ...lastPayload,
            tiles: mergedTiles,
            ...(minBaseSeq !== undefined ? { baseSeq: minBaseSeq } : {}),
            coalescedOpCount: layerOps.length,
            coalescedClientOpIds: layerOps.flatMap((o) => (o.payload as { clientOpId?: string }).clientOpId ?? []),
          },
        };
        out.push(mergedOp);
      }
    }

    if (droppedTileCount > 0 || out.length < ops.length) {
      this.stats.coalescedBatches++;
      this.stats.coalescedTilesDropped += droppedTileCount;
    }
    this.stats.totalOpsApplied += out.length;

    return {
      ops: out,
      touchedLayers: Array.from(touchedSet),
      droppedTileCount,
    };
  }

  recordDeferredBatch(): void {
    this.stats.deferredBatches++;
  }

  getStats(): RemoteCoalesceStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = {
      totalOpsIn: 0,
      totalOpsApplied: 0,
      coalescedTilesDropped: 0,
      coalescedBatches: 0,
      deferredBatches: 0,
    };
  }
}
