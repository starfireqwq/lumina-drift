import type { LiveFillParams } from '@atelier/shared';
import { createFillRenderer } from './liveFill';
import { renderFillTilesGpu } from './liveFillGpu';

export type FillTileJob = { col: number; row: number; x: number; y: number; w: number; h: number };
export type FillTileResult = { col: number; row: number; px: Uint8Array | null };

let worker: Worker | null = null;
let nextId = 1;
const jobs = new Map<number, { onBatch: (batch: FillTileResult[]) => void; resolve: (ok: boolean) => void; reject: (e: Error) => void }>();

function ensure(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('../../workers/live-fill.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  worker.onmessage = ({ data }) => {
    const job = jobs.get(data.id);
    if (!job) return;
    if (data.batch) job.onBatch(data.batch);
    if (data.done) {
      jobs.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(!data.cancelled);
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    for (const job of jobs.values()) job.reject(new Error(event.message || 'Fill worker failed'));
    jobs.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/**
 * Draws the tiles of a fill layer, a batch at a time (in a worker when there is one).
 * Resolves false when `signal` aborted it.
 */
export async function renderFillTiles(
  fill: LiveFillParams,
  ctx: {
    width: number;
    height: number;
    dpi?: number;
    paper?: Uint8Array | null;
    patternTile?: { width: number; height: number; data: Uint8Array } | null;
  },
  tiles: FillTileJob[],
  onBatch: (batch: FillTileResult[]) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  // WebGL2 GPU shader fast path for supported procedural generators (falls back to worker when unavailable)
  const gpuResult = await renderFillTilesGpu(fill, ctx, tiles, onBatch, signal).catch(() => null);
  if (gpuResult !== null) return gpuResult;

  const w = ensure();
  if (!w) {
    // No worker (tests, very old browsers): draw here
    const render = createFillRenderer(fill, {
      width: ctx.width,
      height: ctx.height,
      dpi: ctx.dpi,
      paperTile: () => ctx.paper ?? null,
      patternTile: ctx.patternTile ?? null,
    });
    for (const t of tiles) {
      if (signal?.aborted) return false;
      onBatch([{ col: t.col, row: t.row, px: render(t.x, t.y, t.w, t.h) }]);
    }
    return true;
  }
  const id = nextId++;
  return new Promise<boolean>((resolve, reject) => {
    jobs.set(id, { onBatch, resolve, reject });
    signal?.addEventListener('abort', () => w.postMessage({ cancel: id }), { once: true });
    w.postMessage({
      id,
      fill,
      width: ctx.width,
      height: ctx.height,
      dpi: ctx.dpi,
      paper: ctx.paper ?? null,
      patternTile: ctx.patternTile ?? null,
      tiles,
    });
  });
}
