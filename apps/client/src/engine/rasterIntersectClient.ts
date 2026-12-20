import { planRasterIntersectErase, type RasterIntersectInput, type RasterIntersectPlan } from './rasterIntersectErase';
import type { RasterIntersectWorkerRequest, RasterIntersectWorkerResult } from '../workers/raster-intersect.worker';

/**
 * Runs 擦到交點 planning for raster layers off the main thread (one shared worker), so the
 * canvas keeps drawing while a large window is analysed. Falls back to the main thread when
 * workers are unavailable.
 */
let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, (plan: RasterIntersectPlan) => void>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('../workers/raster-intersect.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<RasterIntersectWorkerResult>) => {
      const done = waiting.get(data.id);
      waiting.delete(data.id);
      done?.(data.plan);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      // The worker is gone: answer what it held, and plan on the main thread from now on
      worker?.terminate();
      worker = null;
      for (const done of waiting.values()) done({ kind: 'none' });
      waiting.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

export function planRasterIntersectEraseAsync(input: Omit<RasterIntersectInput, 'debug'>): Promise<RasterIntersectPlan> {
  const w = typeof Worker === 'undefined' ? null : getWorker();
  if (!w) return Promise.resolve(planRasterIntersectErase(input));
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    const request: RasterIntersectWorkerRequest = { id, input };
    const transfer = [input.alpha.buffer as ArrayBuffer];
    if (input.cutter) transfer.push(input.cutter.buffer as ArrayBuffer);
    if (input.doomed) transfer.push(input.doomed.buffer as ArrayBuffer);
    w.postMessage(request, transfer);
  });
}
