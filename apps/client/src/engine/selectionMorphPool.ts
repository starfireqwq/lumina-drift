import { contractSelectionMask, expandSelectionMask, featherDenseMask, type SparseFilterStripResult } from '@atelier/shared';

export type SelectionMorphOp = 'expand' | 'contract' | 'feather' | 'smooth';
type Strip = { width: number; height: number; data: Uint8Array };
export type MorphJob = {
  jobId: number;
  op: SelectionMorphOp;
  radius: number;
  items: Array<SparseFilterStripResult & { width: number; height: number }>;
};
type Reply = { jobId: number; results: SparseFilterStripResult[] } | { jobId: number; error: string };

export const SELECTION_MORPH_WORKER_MIN_PIXELS = 512 * 512;

export function runSelectionMorphOpLocal(
  op: SelectionMorphOp, data: Uint8Array, width: number, height: number, radius: number,
): Uint8Array {
  if (op === 'expand') return expandSelectionMask(data, width, height, radius);
  if (op === 'contract') return contractSelectionMask(data, width, height, radius);
  const blurred = featherDenseMask(data, width, height, radius);
  return op === 'smooth' ? blurred.map(v => v >= 128 ? 255 : 0) : blurred;
}

export class SelectionMorphWorkerPool {
  private workers: Worker[] = [];
  private pending = new Map<number, { resolve: (value: Reply) => void; reject: (err: Error) => void }>();
  private timer?: ReturnType<typeof setTimeout>;
  private watchdogs = new Set<ReturnType<typeof setTimeout>>();
  private seq = 0;

  private readonly workerFactory?: () => Worker;

  constructor(workerFactory?: () => Worker) {
    this.workerFactory = workerFactory;
  }

  private createWorker() {
    const worker = this.workerFactory ? this.workerFactory()
      : new Worker(new URL('../workers/selectionMorph.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (!this.workers.includes(worker)) return;
      const request = this.pending.get(data?.jobId);
      if (!request) return this.dispose();
      this.pending.delete(data.jobId);
      request.resolve(data);
    };
    worker.onerror = worker.onmessageerror = () => {
      if (this.workers.includes(worker)) this.dispose();
    };
    this.workers.push(worker);
  }

  private async dispatch(worker: Worker, job: MorphJob, output: Uint8Array[]) {
    const reply = await new Promise<Reply>((resolve, reject) => {
      this.pending.set(job.jobId, { resolve, reject });
      worker.postMessage(job, job.items.map(item => item.data));
    });
    if ('error' in reply) throw new Error(reply.error);
    const sizes = new Map(job.items.map(item => [item.index, item.width * item.height]));
    for (const { index, data } of reply.results) {
      if (!(data instanceof ArrayBuffer) || sizes.get(index) !== data.byteLength) throw new Error('Invalid morph strip');
      sizes.delete(index);
      output[index] = new Uint8Array(data);
    }
    if (sizes.size) throw new Error('Missing morph strips');
  }

  async runStrips(op: SelectionMorphOp, radius: number, strips: ReadonlyArray<Strip>): Promise<Uint8Array[]> {
    const local = () => strips.map(s => runSelectionMorphOpLocal(op, s.data, s.width, s.height, radius));
    if ((!this.workerFactory && typeof Worker === 'undefined') || strips.length < 2 ||
        strips.reduce((sum, s) => sum + s.width * s.height, 0) < SELECTION_MORPH_WORKER_MIN_PIXELS) return local();

    clearTimeout(this.timer);
    try {
      const count = Math.min(strips.length, 4, Math.max(2, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1));
      while (this.workers.length < count) this.createWorker();
      const batches = Array.from({ length: count }, (): MorphJob => ({ jobId: ++this.seq, op, radius, items: [] }));
      const loads = new Array<number>(count).fill(0);
      // Longest columns first, rotating through equally loaded workers.
      const order = strips.map((s, index) => ({ index, pixels: s.width * s.height })).sort((a, b) => b.pixels - a.pixels);
      for (const { index, pixels } of order) {
        const slot = loads.indexOf(Math.min(...loads));
        const { width, height, data } = strips[index];
        batches[slot].items.push({ index, width, height, data: new Uint8Array(data).buffer });
        loads[slot] += pixels;
      }
      const output = new Array<Uint8Array>(strips.length);
      // A worker killed under memory pressure may never send an error event.
      const watchdog = setTimeout(() => this.dispose(), 120_000);
      this.watchdogs.add(watchdog);
      try {
        await Promise.all(batches.map((job, i) => this.dispatch(this.workers[i], job, output)));
      } finally {
        clearTimeout(watchdog);
        this.watchdogs.delete(watchdog);
      }
      return output;
    } catch {
      this.dispose();
      return local();
    } finally {
      if (!this.pending.size && this.workers.length) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.dispose(), 30_000);
      }
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const watchdog of this.watchdogs) clearTimeout(watchdog);
    this.watchdogs.clear();
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
    for (const request of this.pending.values()) request.reject(new Error('Selection worker stopped'));
    this.pending.clear();
  }
}

export const selectionMorphPool = new SelectionMorphWorkerPool();
