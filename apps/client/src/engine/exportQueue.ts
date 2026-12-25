/**
 * Multi-shot animation export queue state machine (framework-agnostic).
 *
 * Supports sequential execution, pause/resume between shots or frames,
 * per-job and bulk retry of failed items, exact 1-based failed frame reporting,
 * and clean cancellation with no duplicate processing of finished shots.
 */

export type ExportQueueJobStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface ExportQueueJob {
  id: string;
  shotId: string;
  shotName: string;
  status: ExportQueueJobStatus;
  currentFrame: number;
  totalFrames: number;
  outputName?: string;
  /** 1-based frame index where rendering or encoding failed */
  failedFrameIndex?: number;
  errorMessage?: string;
  attempts: number;
}

export interface ExportQueueSnapshot {
  jobs: ExportQueueJob[];
  running: boolean;
  paused: boolean;
  activeJobId: string | null;
  completedCount: number;
  failedCount: number;
  pendingCount: number;
}

/** Error carrying exact 0-based frame index and optional shot identifier. */
export class ExportFrameError extends Error {
  public readonly frameIndex: number;
  public readonly shotId?: string;

  constructor(message: string, frameIndex0Based: number, shotId?: string) {
    super(message);
    this.name = 'ExportFrameError';
    this.frameIndex = Math.max(0, Math.floor(frameIndex0Based));
    this.shotId = shotId;
  }

  get frameNumber(): number {
    return this.frameIndex + 1;
  }
}

export interface ExportQueueRunContext {
  signal: AbortSignal;
  isPauseRequested: () => boolean;
  onProgress: (currentFrame: number, totalFrames: number) => void;
  setOutputName: (name: string) => void;
}

export type ExportQueueRunner = (
  job: ExportQueueJob,
  ctx: ExportQueueRunContext,
) => Promise<{ outputName?: string; paused?: boolean } | void>;

function isAbortLike(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

export class ExportQueueController {
  private jobs: ExportQueueJob[] = [];
  private listeners = new Set<(snap: ExportQueueSnapshot) => void>();
  private running = false;
  private paused = false;
  private pauseRequested = false;
  private cancelRequested = false;
  private activeJobId: string | null = null;
  private activeAbort: AbortController | null = null;
  private runner: ExportQueueRunner | null = null;
  private loopPromise: Promise<void> | null = null;

  enqueue(
    items: ReadonlyArray<{
      id: string;
      shotId: string;
      shotName: string;
      totalFrames: number;
      outputName?: string;
    }>,
    replace = false,
  ): void {
    const fresh: ExportQueueJob[] = items.map((it) => ({
      id: it.id,
      shotId: it.shotId,
      shotName: it.shotName,
      status: 'pending',
      currentFrame: 0,
      totalFrames: Math.max(0, Math.floor(it.totalFrames)),
      outputName: it.outputName,
      attempts: 0,
    }));
    if (replace) {
      this.jobs = fresh;
    } else {
      const existingIds = new Set(this.jobs.map((j) => j.id));
      for (const j of fresh) {
        if (!existingIds.has(j.id)) this.jobs.push(j);
      }
    }
    this.emit();
  }

  getSnapshot(): ExportQueueSnapshot {
    let completedCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    const jobs = this.jobs.map((j) => {
      if (j.status === 'done') completedCount++;
      else if (j.status === 'failed') failedCount++;
      else if (j.status === 'pending' || j.status === 'paused') pendingCount++;
      return { ...j };
    });
    return {
      jobs,
      running: this.running,
      paused: this.paused,
      activeJobId: this.activeJobId,
      completedCount,
      failedCount,
      pendingCount,
    };
  }

  subscribe(cb: (snap: ExportQueueSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
  }

  private findJob(id: string): ExportQueueJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  start(runner: ExportQueueRunner): Promise<ExportQueueSnapshot> {
    this.runner = runner;
    if (this.running && this.loopPromise) {
      if (this.paused) this.resume();
      return this.loopPromise.then(() => this.getSnapshot());
    }
    this.cancelRequested = false;
    this.pauseRequested = false;
    this.paused = false;
    this.running = true;
    this.emit();
    this.loopPromise = this.runLoop().finally(() => {
      this.running = false;
      this.activeJobId = null;
      this.activeAbort = null;
      this.loopPromise = null;
      this.emit();
    });
    return this.loopPromise.then(() => this.getSnapshot());
  }

  pause(): void {
    if (!this.running || this.pauseRequested) return;
    this.pauseRequested = true;
    this.paused = true;
    // Do not hard-abort the current frame immediately if runner checks isPauseRequested;
    // allow safe boundary pause. If the job is idle between shots, emit right away.
    this.emit();
  }

  resume(): void {
    if (!this.paused && !this.pauseRequested) return;
    this.pauseRequested = false;
    this.paused = false;
    for (const j of this.jobs) {
      if (j.status === 'paused') j.status = 'pending';
    }
    this.emit();
    if (!this.running && this.runner) {
      void this.start(this.runner);
    }
  }

  cancel(): void {
    this.cancelRequested = true;
    this.pauseRequested = false;
    this.paused = false;
    this.activeAbort?.abort();
    for (const j of this.jobs) {
      if (j.status === 'pending' || j.status === 'paused') {
        j.status = 'cancelled';
      }
    }
    this.emit();
  }

  retryJob(id: string): boolean {
    const job = this.findJob(id);
    if (!job) return false;
    if (job.status !== 'failed' && job.status !== 'cancelled' && job.status !== 'paused') {
      return false;
    }
    job.status = 'pending';
    job.currentFrame = 0;
    job.failedFrameIndex = undefined;
    job.errorMessage = undefined;
    this.emit();
    return true;
  }

  retryAllFailed(): number {
    let count = 0;
    for (const j of this.jobs) {
      if (j.status === 'failed' || j.status === 'cancelled') {
        j.status = 'pending';
        j.currentFrame = 0;
        j.failedFrameIndex = undefined;
        j.errorMessage = undefined;
        count++;
      }
    }
    if (count > 0) this.emit();
    return count;
  }

  clearCompleted(): void {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.status !== 'done');
    if (this.jobs.length !== before) this.emit();
  }

  private async runLoop(): Promise<void> {
    while (!this.cancelRequested) {
      if (this.pauseRequested) {
        this.paused = true;
        this.emit();
        return;
      }

      const next = this.jobs.find((j) => j.status === 'pending');
      if (!next || !this.runner) return;

      const abort = new AbortController();
      this.activeAbort = abort;
      this.activeJobId = next.id;
      next.status = 'running';
      next.attempts += 1;
      next.failedFrameIndex = undefined;
      next.errorMessage = undefined;
      this.emit();

      try {
        const res = await this.runner(
          { ...next },
          {
            signal: abort.signal,
            isPauseRequested: () => this.pauseRequested,
            onProgress: (cur, tot) => {
              next.currentFrame = Math.max(0, Math.floor(cur));
              if (tot > 0) next.totalFrames = Math.floor(tot);
              this.emit();
            },
            setOutputName: (name) => {
              next.outputName = name;
              this.emit();
            },
          },
        );

        if (this.cancelRequested || abort.signal.aborted) {
          next.status = 'cancelled';
        } else if (res?.paused || this.pauseRequested) {
          next.status = 'paused';
          this.paused = true;
          this.emit();
          return;
        } else {
          if (res?.outputName) next.outputName = res.outputName;
          next.currentFrame = next.totalFrames;
          next.status = 'done';
        }
      } catch (err) {
        if (this.cancelRequested || isAbortLike(err)) {
          next.status = 'cancelled';
        } else if (this.pauseRequested) {
          next.status = 'paused';
          this.paused = true;
          this.emit();
          return;
        } else {
          next.status = 'failed';
          if (err instanceof ExportFrameError) {
            next.failedFrameIndex = err.frameNumber;
            next.errorMessage = err.message;
          } else {
            next.errorMessage = err instanceof Error ? err.message : String(err);
          }
        }
      } finally {
        this.activeAbort = null;
        this.activeJobId = null;
        this.emit();
      }
    }
  }
}
