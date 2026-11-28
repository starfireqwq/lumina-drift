import type { TileData } from '@atelier/shared';
import type { Layer, PixelData, Psd } from 'ag-psd';
import type { KraNodeInput } from './kraEncoder';
import {
  collectIoTransferables,
  executeProjectIoTask,
  type KraDecodeTileOptions,
  type ProjectIoMessage,
  type ProjectIoPayload,
  type ProjectIoProgress,
  type ProjectIoResultMap,
} from './projectIoWorkerCore';

const IDLE_MS = 60_000;

interface PendingIoJob {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: ProjectIoProgress) => void;
  cleanup?: () => void;
}

function createAbortError(message = 'The project IO operation was aborted.'): Error {
  return typeof DOMException !== 'undefined'
    ? new DOMException(message, 'AbortError')
    : Object.assign(new Error(message), { name: 'AbortError' });
}

function cloneTightBuffer(view: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    view.buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

function collectPsdDocBuffers(psdDoc: Psd): ArrayBuffer[] {
  const buffers: Array<ArrayBufferLike | undefined> = [];
  if (psdDoc.imageData?.data) buffers.push(psdDoc.imageData.data.buffer);
  const walk = (nodes?: Layer[]) => {
    if (!nodes) return;
    for (const node of nodes) {
      if (node.imageData?.data) buffers.push(node.imageData.data.buffer);
      if (node.mask?.imageData?.data) buffers.push(node.mask.imageData.data.buffer);
      if (node.children) walk(node.children);
    }
  };
  walk(psdDoc.children);
  return collectIoTransferables(buffers);
}

function collectKraNodeBuffers(nodes: KraNodeInput[]): ArrayBuffer[] {
  const buffers: Array<ArrayBufferLike | undefined> = [];
  const walk = (list: KraNodeInput[]) => {
    for (const node of list) {
      if (node.mask) {
        if ('coverage' in node.mask) buffers.push(node.mask.coverage.buffer);
        else if ('cropped' in node.mask && node.mask.cropped) buffers.push(node.mask.cropped.coverage.buffer);
      }
      if (node.kind === 'group') {
        walk(node.children);
      } else {
        if ('rgba' in node) buffers.push(node.rgba.buffer);
        else if ('cropped' in node && node.cropped) buffers.push(node.cropped.data.buffer);
      }
    }
  };
  walk(nodes);
  return collectIoTransferables(buffers);
}

function detachTilesForTransfer(tiles: TileData[]): { cloned: TileData[]; transfer: ArrayBuffer[] } {
  const transfer: ArrayBuffer[] = [];
  const seen = new Set<ArrayBuffer>();
  const cloned = tiles.map((tile) => {
    if (!(tile.data instanceof Uint8Array)) return tile;
    // Always copy into an independent ArrayBuffer so caller's in-memory LayerManager tiles are never detached.
    const copy = new Uint8Array(tile.data.byteLength);
    copy.set(tile.data);
    if (copy.buffer.byteLength > 0 && !seen.has(copy.buffer)) {
      seen.add(copy.buffer);
      transfer.push(copy.buffer);
    }
    return { ...tile, data: copy, byteLength: copy.byteLength };
  });
  return { cloned, transfer };
}

class ProjectIoWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, PendingIoJob>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  public started = 0;

  private canUseWorker(): boolean {
    return typeof Worker !== 'undefined';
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
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('../workers/project-io.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<ProjectIoMessage>) => {
      const job = this.pending.get(data.id);
      if (!job) return;
      if (data.type === 'progress') {
        job.onProgress?.(data.progress);
        return;
      }
      this.pending.delete(data.id);
      job.cleanup?.();
      if (data.ok) job.resolve(data.result);
      else if (data.aborted) job.reject(createAbortError(data.error));
      else job.reject(new Error(data.error || 'Project IO worker error'));
      this.scheduleIdle();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      const err = new Error(event.message || 'Project IO worker crashed');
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
  }

  private run<K extends ProjectIoPayload['kind']>(
    payload: Extract<ProjectIoPayload, { kind: K }>,
    transfer: ArrayBuffer[],
    options?: { signal?: AbortSignal; onProgress?: (progress: ProjectIoProgress) => void },
  ): Promise<ProjectIoResultMap[K]> {
    const signal = options?.signal;
    if (signal?.aborted) return Promise.reject(createAbortError());

    if (!this.canUseWorker()) {
      return executeProjectIoTask(payload, {
        inWorker: false,
        isCancelled: () => Boolean(signal?.aborted),
        onProgress: options?.onProgress,
      }).then((res) => res.result as ProjectIoResultMap[K]);
    }

    this.clearIdle();
    const worker = this.ensureWorker();
    const id = ++this.seq;
    return new Promise<ProjectIoResultMap[K]>((resolve, reject) => {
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
          worker.postMessage({ cancel: id });
          // If this was the only active job, immediately terminate to release CPU & buffers.
          if (this.pending.size === 0) this.stop();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, { resolve, reject, onProgress: options?.onProgress, cleanup });
      worker.postMessage({ ...payload, id }, transfer);
    });
  }

  public encodeLuminaTiles(tiles: TileData[], signal?: AbortSignal): Promise<Uint8Array> {
    const { cloned, transfer } = detachTilesForTransfer(tiles);
    return this.run({ kind: 'lumina-encode-tiles', tiles: cloned }, transfer, { signal });
  }

  public decodeLuminaTiles(packed: Uint8Array, signal?: AbortSignal): Promise<TileData[]> {
    const owned = cloneTightBuffer(packed);
    return this.run(
      { kind: 'lumina-decode-tiles', packed: owned },
      collectIoTransferables([owned.buffer]),
      { signal },
    );
  }

  public packLuminaZip(
    params: {
      mimetype: string;
      previewPngBytes?: Uint8Array;
      layersTiles: Array<{ layerId: string; tiles: TileData[] }>;
      hierarchyJson: string;
      vectorsJson: string;
      animationJson: string;
      projectJson: string;
    },
    options?: { signal?: AbortSignal; onProgress?: (progress: ProjectIoProgress) => void },
  ): Promise<Uint8Array> {
    const transfers: ArrayBuffer[] = [];
    const seen = new Set<ArrayBuffer>();
    const addBuf = (buf?: ArrayBufferLike) => {
      if (buf instanceof ArrayBuffer && buf.byteLength > 0 && !seen.has(buf)) {
        seen.add(buf);
        transfers.push(buf);
      }
    };
    const previewPngBytes = params.previewPngBytes ? cloneTightBuffer(params.previewPngBytes) : undefined;
    addBuf(previewPngBytes?.buffer);
    const layersTiles = params.layersTiles.map(({ layerId, tiles }) => {
      const { cloned, transfer } = detachTilesForTransfer(tiles);
      for (const b of transfer) addBuf(b);
      return { layerId, tiles: cloned };
    });
    return this.run(
      {
        kind: 'lumina-pack-zip',
        mimetype: params.mimetype,
        previewPngBytes,
        layersTiles,
        hierarchyJson: params.hierarchyJson,
        vectorsJson: params.vectorsJson,
        animationJson: params.animationJson,
        projectJson: params.projectJson,
      },
      transfers,
      options,
    );
  }

  public extractPsdLayerTiles(
    pixelData: PixelData,
    params: { left: number; top: number; canvasWidth: number; canvasHeight: number; scale: number; tileSize?: number },
    signal?: AbortSignal,
  ): Promise<TileData[]> {
    const transfer =
      pixelData.data.byteOffset === 0 && pixelData.data.byteLength === pixelData.data.buffer.byteLength
        ? collectIoTransferables([pixelData.data.buffer])
        : [];
    return this.run(
      { kind: 'psd-extract-layer-tiles', pixelData, ...params },
      transfer,
      { signal },
    );
  }

  public extractPsdMaskTiles(
    mask: { left?: number; top?: number; defaultColor?: number },
    maskPixelData: PixelData | undefined,
    params: { canvasWidth: number; canvasHeight: number; scale: number; tileSize?: number },
    signal?: AbortSignal,
  ): Promise<TileData[]> {
    const transfer =
      maskPixelData &&
      maskPixelData.data.byteOffset === 0 &&
      maskPixelData.data.byteLength === maskPixelData.data.buffer.byteLength
        ? collectIoTransferables([maskPixelData.data.buffer])
        : [];
    return this.run(
      { kind: 'psd-extract-mask-tiles', mask, maskPixelData, ...params },
      transfer,
      { signal },
    );
  }

  public writePsdDocument(
    psdDoc: Psd,
    options?: {
      noBackground?: boolean;
      generatePreview?: boolean;
      signal?: AbortSignal;
      onProgress?: (progress: ProjectIoProgress) => void;
    },
  ): Promise<{ uint8: Uint8Array; previewDataUrl: string }> {
    const transfer = collectPsdDocBuffers(psdDoc);
    return this.run(
      {
        kind: 'psd-write-document',
        psdDoc,
        noBackground: options?.noBackground ?? true,
        generatePreview: options?.generatePreview ?? false,
      },
      transfer,
      { signal: options?.signal, onProgress: options?.onProgress },
    );
  }

  public decodeKraLayerTiles(
    rawTileStream: Uint8Array,
    defaultPixelBytes: Uint8Array | undefined,
    options: KraDecodeTileOptions,
    signal?: AbortSignal,
  ): Promise<TileData[]> {
    const ownedStream = cloneTightBuffer(rawTileStream);
    const ownedDefault = defaultPixelBytes ? cloneTightBuffer(defaultPixelBytes) : undefined;
    return this.run(
      {
        kind: 'kra-decode-layer-tiles',
        rawTileStream: ownedStream,
        defaultPixelBytes: ownedDefault,
        options,
      },
      collectIoTransferables([ownedStream.buffer, ownedDefault?.buffer]),
      { signal },
    );
  }

  public encodeKraDocument(
    params: {
      width: number;
      height: number;
      dpi: number;
      title: string;
      bgColor: string | null;
      roots: KraNodeInput[];
      mergedPng: Uint8Array;
      previewPng: Uint8Array;
    },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const mergedPng = cloneTightBuffer(params.mergedPng);
    const previewPng = cloneTightBuffer(params.previewPng);
    const transfer = collectIoTransferables([
      mergedPng.buffer,
      previewPng.buffer,
      ...collectKraNodeBuffers(params.roots),
    ]);
    return this.run(
      {
        kind: 'kra-encode-document',
        width: params.width,
        height: params.height,
        dpi: params.dpi,
        title: params.title,
        bgColor: params.bgColor,
        roots: params.roots,
        mergedPng,
        previewPng,
      },
      transfer,
      { signal },
    );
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

export const projectIoWorkerClient = new ProjectIoWorkerClient();
