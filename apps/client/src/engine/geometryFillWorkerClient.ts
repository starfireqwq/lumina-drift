import type { Point2D, SelectionMaskData } from '@atelier/shared';
import type { PuppetMesh, PuppetMeshOptions, PuppetPin } from './PuppetWarpEngine';
import {
  collectTransferables,
  executeGeometryFillTask,
  GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD,
  shouldUseGeometryWorker,
  toOwnUint8Array,
  toOwnUint8ClampedArray,
  type GeometryBucketMaskResult,
  type GeometryFillPayload,
  type GeometryFillResponse,
  type GeometryFillResultMap,
  type GeometryAbsorbPocketsPayload,
  type GeometryPaintUnfilledPayload,
  type GeometryPuppetRasterizeResult,
  type GeometrySmartEncloseFillPayload,
} from './geometryFillWorkerCore';

const IDLE_MS = 45_000;

interface PendingJob {
  onProgress?: (fraction: number) => void;
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  cleanup?: () => void;
}

function createAbortError(): Error {
  return typeof DOMException !== 'undefined'
    ? new DOMException('The geometry fill operation was aborted.', 'AbortError')
    : Object.assign(new Error('The geometry fill operation was aborted.'), { name: 'AbortError' });
}

class GeometryFillWorkerClient {
  private worker: Worker | null = null;
  private workerInit: Promise<Worker | null> | null = null;
  private broken = false;
  private seq = 0;
  private pending = new Map<number, PendingJob>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  public started = 0;

  private canUseWorker(): boolean {
    return !this.broken && typeof Worker !== 'undefined';
  }

  private clearIdle() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdle() {
    if (this.pending.size > 0 || !this.worker) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0) this.stop();
    }, IDLE_MS);
  }

  private stop() {
    this.clearIdle();
    this.workerInit = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private async ensureWorker(): Promise<Worker | null> {
    if (this.worker) return this.worker;
    if (this.broken || typeof Worker === 'undefined') return null;
    if (this.workerInit) return this.workerInit;

    this.workerInit = (async () => {
      try {
        // Inline blob worker loads reliably across Electron file://, Android WebView, and HTTPS web under worker-src 'self' blob:
        const mod = await import('../workers/geometry-fill.worker.ts?worker&inline');
        const worker = new mod.default();
        worker.onmessage = ({ data }: MessageEvent<GeometryFillResponse>) => {
          const job = this.pending.get(data.id);
          if (!job) return;
          if (data.progress !== undefined) {
            job.onProgress?.(data.progress);
            return;
          }
          this.pending.delete(data.id);
          job.cleanup?.();
          if (data.ok) job.resolve(data.result);
          else job.reject(new Error(data.error || 'Geometry fill worker error'));
          this.scheduleIdle();
        };
        worker.onerror = (event) => {
          event.preventDefault();
          this.broken = true;
          const err = new Error(event.message || 'Geometry fill worker crashed');
          for (const job of this.pending.values()) {
            job.cleanup?.();
            job.reject(err);
          }
          this.pending.clear();
          this.stop();
        };
        this.worker = worker;
        this.started++;
        return worker;
      } catch {
        this.broken = true;
        return null;
      } finally {
        this.workerInit = null;
      }
    })();

    return this.workerInit;
  }

  public async runInWorker<K extends GeometryFillPayload['kind']>(
    payload: Extract<GeometryFillPayload, { kind: K }>,
    transfer: ArrayBuffer[],
    signal?: AbortSignal,
    onProgress?: (fraction: number) => void,
  ): Promise<GeometryFillResultMap[K]> {
    if (signal?.aborted) throw createAbortError();
    if (!this.canUseWorker()) {
      return executeGeometryFillTask(payload, onProgress).result as GeometryFillResultMap[K];
    }

    this.clearIdle();
    const worker = await this.ensureWorker();
    if (signal?.aborted) throw createAbortError();
    if (!worker) {
      return executeGeometryFillTask(payload, onProgress).result as GeometryFillResultMap[K];
    }

    const id = ++this.seq;
    return new Promise<GeometryFillResultMap[K]>((resolve, reject) => {
      let onAbort: (() => void) | undefined;
      const cleanup = () => {
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      };
      if (signal) {
        onAbort = () => {
          const job = this.pending.get(id);
          if (!job) return;
          this.pending.delete(id);
          cleanup();
          job.reject(createAbortError());
          // Terminate active worker if this was the only job so heavy CPU fill halts immediately.
          if (this.pending.size === 0) this.stop();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, { resolve, reject, cleanup, onProgress });
      worker.postMessage({ ...payload, id }, transfer);
    });
  }

  public dispose(): void {
    for (const job of this.pending.values()) {
      job.cleanup?.();
      job.reject(createAbortError());
    }
    this.pending.clear();
    this.stop();
  }
}

export const geometryFillWorkerClient = new GeometryFillWorkerClient();
export { GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD, shouldUseGeometryWorker };

/**
 * Flood-fill bucket mask: runs directly on main thread for <= 1024x1024 px,
 * and offloads to geometry-fill.worker.ts with Transferable zero-copy above threshold.
 */
export async function computeBucketMaskOffload(
  pixels: Uint8Array,
  width: number,
  height: number,
  seeds: Point2D[],
  tolerance: number,
  expand: number,
  wrap = false,
  options?: { signal?: AbortSignal; forceWorker?: boolean; transferInput?: boolean; gap?: number },
): Promise<GeometryBucketMaskResult> {
  const gap = options?.gap ?? 0;
  if (options?.signal?.aborted) throw createAbortError();
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(width, height);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'bucket-mask',
      pixels,
      width,
      height,
      seeds,
      tolerance,
      expand,
      wrap,
      gap,
    }).result as GeometryBucketMaskResult;
  }
  const owned = options?.transferInput ? toOwnUint8Array(pixels) : new Uint8Array(pixels);
  return geometryFillWorkerClient.runInWorker(
    { kind: 'bucket-mask', pixels: owned, width, height, seeds, tolerance, expand, wrap, gap },
    collectTransferables([owned.buffer]),
    options?.signal,
  );
}

/**
 * Enclose & Fill (Smart Fill) mask: main thread for <= 1024x1024 px, Worker above threshold.
 */
export async function computeSmartEncloseFillOffload(
  lassoPoints: Point2D[],
  refPixels: Uint8Array,
  width: number,
  height: number,
  fillOptions: GeometrySmartEncloseFillPayload['options'],
  options?: {
    signal?: AbortSignal; forceWorker?: boolean; transferInput?: boolean; onProgress?: (fraction: number) => void;
  },
): Promise<SelectionMaskData> {
  if (options?.signal?.aborted) throw createAbortError();
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(width, height);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'smart-enclose-fill',
      lassoPoints,
      refPixels,
      width,
      height,
      options: fillOptions,
    }).result as SelectionMaskData;
  }
  const ownedRef = options?.transferInput ? toOwnUint8Array(refPixels) : new Uint8Array(refPixels);
  return geometryFillWorkerClient.runInWorker(
    {
      kind: 'smart-enclose-fill',
      lassoPoints,
      refPixels: ownedRef,
      width,
      height,
      options: fillOptions,
    },
    collectTransferables([ownedRef.buffer]),
    options?.signal,
    options?.onProgress,
  );
}

/**
 * Narrow pocket absorption for reference fills (adds thin enclosed slivers next to the fill to `mask`).
 * Both buffers are transferred to the worker; use the returned mask.
 */
export async function absorbNarrowPocketsOffload(
  refPixels: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number,
  options: GeometryAbsorbPocketsPayload['options'],
): Promise<{ mask: Uint8Array; added: number }> {
  if (!shouldUseGeometryWorker(width, height)) {
    return executeGeometryFillTask({ kind: 'absorb-pockets', refPixels, mask, width, height, options })
      .result as { mask: Uint8Array; added: number };
  }
  const ownedRef = toOwnUint8Array(refPixels);
  const ownedMask = toOwnUint8Array(mask);
  return geometryFillWorkerClient.runInWorker(
    { kind: 'absorb-pockets', refPixels: ownedRef, mask: ownedMask, width, height, options },
    collectTransferables([ownedRef.buffer, ownedMask.buffer]),
  );
}

/**
 * Paint Unfilled Area (Gap-Fill Pen) mask: main thread for <= 1024x1024 px, Worker above threshold.
 */
export async function computePaintUnfilledOffload(
  strokePoints: Point2D[],
  refPixels: Uint8Array,
  width: number,
  height: number,
  fillOptions: GeometryPaintUnfilledPayload['options'] & { editPixels?: Uint8Array },
  options?: { signal?: AbortSignal; forceWorker?: boolean; transferRef?: boolean },
): Promise<SelectionMaskData> {
  if (options?.signal?.aborted) throw createAbortError();
  const { editPixels, ...restOptions } = fillOptions;
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(width, height);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'paint-unfilled',
      strokePoints,
      refPixels,
      editPixels,
      width,
      height,
      options: restOptions,
    }).result as SelectionMaskData;
  }
  const ownedRef = options?.transferRef && refPixels !== editPixels
    ? toOwnUint8Array(refPixels)
    : new Uint8Array(refPixels);
  // Copy editPixels because caller blends filled pixels into editPixels after mask returns.
  const ownedEdit = editPixels ? new Uint8Array(editPixels) : undefined;
  return geometryFillWorkerClient.runInWorker(
    {
      kind: 'paint-unfilled',
      strokePoints,
      refPixels: ownedRef,
      editPixels: ownedEdit,
      width,
      height,
      options: restOptions,
    },
    collectTransferables([ownedRef.buffer, ownedEdit?.buffer]),
    options?.signal,
  );
}

/**
 * Puppet Warp mesh build: main thread for <= 1024x1024 px, Worker above threshold.
 */
export async function buildPuppetMeshOffload(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  meshOptions?: PuppetMeshOptions,
  options?: { signal?: AbortSignal; forceWorker?: boolean },
): Promise<PuppetMesh> {
  if (options?.signal?.aborted) throw createAbortError();
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(width, height);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'puppet-mesh',
      rgba: rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba),
      width,
      height,
      options: meshOptions,
    }).result as PuppetMesh;
  }
  const ownedRgba = new Uint8ClampedArray(rgba);
  return geometryFillWorkerClient.runInWorker(
    { kind: 'puppet-mesh', rgba: ownedRgba, width, height, options: meshOptions },
    collectTransferables([ownedRgba.buffer]),
    options?.signal,
  );
}

/**
 * Puppet Warp solve: main thread for <= 1024x1024 px, Worker above threshold.
 */
export async function solvePuppetWarpOffload(
  mesh: PuppetMesh,
  pins: ReadonlyArray<PuppetPin>,
  iterations = 6,
  options?: { signal?: AbortSignal; forceWorker?: boolean },
): Promise<Float32Array> {
  if (options?.signal?.aborted) throw createAbortError();
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(mesh.width, mesh.height);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'puppet-solve',
      mesh,
      pins: [...pins],
      iterations,
    }).result as Float32Array;
  }
  return geometryFillWorkerClient.runInWorker(
    { kind: 'puppet-solve', mesh, pins: [...pins], iterations },
    [],
    options?.signal,
  );
}

/**
 * Puppet Warp full-resolution rasterization: main thread for <= 1024x1024 px, Worker above threshold.
 */
export async function rasterizePuppetWarpOffload(
  srcRgba: Uint8ClampedArray | Uint8Array,
  srcWidth: number,
  srcHeight: number,
  mesh: PuppetMesh,
  deformedVertices: Float32Array,
  paddingPx = 2,
  options?: { signal?: AbortSignal; forceWorker?: boolean },
): Promise<GeometryPuppetRasterizeResult> {
  if (options?.signal?.aborted) throw createAbortError();
  const useWorker = options?.forceWorker || shouldUseGeometryWorker(srcWidth, srcHeight);
  if (!useWorker) {
    return executeGeometryFillTask({
      kind: 'puppet-rasterize',
      srcRgba: toOwnUint8ClampedArray(srcRgba),
      srcWidth,
      srcHeight,
      mesh,
      deformedVertices,
      paddingPx,
    }).result as GeometryPuppetRasterizeResult;
  }
  const ownedSrc = new Uint8ClampedArray(srcRgba);
  return geometryFillWorkerClient.runInWorker(
    {
      kind: 'puppet-rasterize',
      srcRgba: ownedSrc,
      srcWidth,
      srcHeight,
      mesh,
      deformedVertices,
      paddingPx,
    },
    collectTransferables([ownedSrc.buffer]),
    options?.signal,
  );
}
