import type { LayerTileSnapshot } from '@atelier/shared';
import type { LayerResizeJob } from './resizeTiles';

/** Fewer tiles than this are done faster here than in a worker that has to start first */
const WORTH_A_WORKER = 48;
const MAX_WORKERS = 4;

const sizeOf = (job: LayerResizeJob) => (job.layer.tiles?.length ?? 0) + (job.part?.tiles.length ?? 0);

/** The layers at their new size, made by a few workers; null = do it here (few tiles, or no workers) */
export async function resizeLayersOffThread(jobs: readonly LayerResizeJob[]): Promise<Map<string, LayerTileSnapshot> | null> {
  if (typeof Worker === 'undefined' || jobs.reduce((n, job) => n + sizeOf(job), 0) < WORTH_A_WORKER) return null;
  // The biggest first, so that no worker is left alone with it at the end
  const queue = [...jobs].sort((a, b) => sizeOf(b) - sizeOf(a));
  const done = new Map<string, LayerTileSnapshot>();
  const count = Math.max(1, Math.min(MAX_WORKERS, queue.length, (navigator.hardwareConcurrency || 2) - 1));
  try {
    await Promise.all(Array.from({ length: count }, () => new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL('../workers/resize-tiles.worker.ts', import.meta.url), { type: 'module' });
      const finish = (settle: () => void) => {
        worker.terminate();
        settle();
      };
      const next = () => {
        const job = queue.shift();
        if (job) worker.postMessage(job);
        else finish(resolve);
      };
      worker.onmessage = ({ data }: MessageEvent<{ layer?: LayerTileSnapshot; error?: string }>) => {
        if (!data.layer) return finish(() => reject(new Error(data.error)));
        done.set(data.layer.layerId, data.layer);
        next();
      };
      worker.onerror = (event) => finish(() => reject(new Error(event.message || 'resize-tiles worker failed')));
      try {
        next();
      } catch (error) {
        finish(() => reject(error));
      }
    })));
    return done;
  } catch (error) {
    console.warn('[canvas] Resizing in the background failed, doing it here:', error);
    queue.length = 0;
    return null;
  }
}
