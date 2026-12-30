import type { TileData } from '@atelier/shared';
import type { Layer, PixelData, Psd } from 'ag-psd';
import type { ClipDecodeTileOptions, ClipOffscreenAttribute } from './clipTileDecoder';
import type { KraAnimationRangeInput, KraNodeInput } from './kraEncoder';
import type { RasterImage } from './rasterPng';
import { OraSafetyError, type OraDecodePngTileOptions, type OraDocumentInput, type OraNodeInput } from './oraCodecCore';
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

function cloneTightBuffer(view: Uint8Array, forceCopy = false): Uint8Array<ArrayBuffer> {
  if (
    !forceCopy &&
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
      } else if (node.kind === 'animation') {
        for (const frame of Object.values(node.frames)) {
          if ('rgba' in frame) buffers.push(frame.rgba.buffer);
          else if ('cropped' in frame && frame.cropped) buffers.push(frame.cropped.data.buffer);
        }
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

export function isProjectCloneError(error: unknown) {
  const e = error as { name?: string; message?: string } | null;
  return e?.name === 'DataCloneError' || /could not be cloned|cannot be cloned|failed to clone/i.test(e?.message ?? '');
}

class ProjectIoWorkerClient {
  private worker: Worker | null = null;
  private workerInit: Promise<Worker | null> | null = null;
  private broken = false;
  private seq = 0;
  private pending = new Map<number, PendingIoJob>();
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
        const mod = await import('../workers/project-io.worker.ts?worker&inline');
        const worker = new mod.default();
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
          else if (data.oraErrorCode) job.reject(new OraSafetyError(data.oraErrorCode, data.error));
          else job.reject(new Error(data.error || 'Project IO worker error'));
          this.scheduleIdle();
        };
        worker.onerror = (event) => {
          event.preventDefault();
          this.broken = true;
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
      } catch {
        this.broken = true;
        return null;
      } finally {
        this.workerInit = null;
      }
    })();

    return this.workerInit;
  }

  private async run<K extends ProjectIoPayload['kind']>(
    payload: Extract<ProjectIoPayload, { kind: K }>,
    transfer: ArrayBuffer[],
    options?: { signal?: AbortSignal; onProgress?: (progress: ProjectIoProgress) => void },
  ): Promise<ProjectIoResultMap[K]> {
    const signal = options?.signal;
    if (signal?.aborted) throw createAbortError();

    if (!this.canUseWorker()) {
      const res = await executeProjectIoTask(payload, {
        inWorker: false,
        isCancelled: () => Boolean(signal?.aborted),
        onProgress: options?.onProgress,
      });
      return res.result as ProjectIoResultMap[K];
    }

    this.clearIdle();
    const worker = await this.ensureWorker();
    if (signal?.aborted) throw createAbortError();
    if (!worker) {
      const res = await executeProjectIoTask(payload, {
        inWorker: false,
        isCancelled: () => Boolean(signal?.aborted),
        onProgress: options?.onProgress,
      });
      return res.result as ProjectIoResultMap[K];
    }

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
      try {
        worker.postMessage({ ...payload, id }, transfer);
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        this.scheduleIdle();
        // A failed clone never queued the job. Keep the original tile buffers
        // and pack locally without crossing the worker boundary again.
        if (payload.kind !== 'lumina-pack-zip' || !isProjectCloneError(error)) {
          reject(error);
          return;
        }
        void executeProjectIoTask(payload, {
          inWorker: false, isCancelled: () => Boolean(signal?.aborted), onProgress: options?.onProgress,
        }).then(res => resolve(res.result as ProjectIoResultMap[K]), reject);
      }
    });
  }

  /** projectFileFingerprint without holding up the page: hashing copies the whole file */
  public fingerprint(file: Blob): Promise<string | null> {
    return this.run({ kind: 'fingerprint', file }, []).catch(() => null);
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
      extraEntries?: Array<{ name: string; data: Uint8Array | string; compression: 'STORE' | 'DEFLATE' }>;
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
    // History chunks are built fresh for this save, so they can be handed over rather than copied
    const extraEntries = params.extraEntries?.map((entry) => {
      if (typeof entry.data === 'string') return entry;
      const data = cloneTightBuffer(entry.data);
      addBuf(data.buffer);
      return { ...entry, data };
    });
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
        extraEntries,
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

  public decodeClipOffscreenTiles(
    blockData: Uint8Array,
    attr: ClipOffscreenAttribute,
    options: ClipDecodeTileOptions,
    signal?: AbortSignal,
  ): Promise<TileData[]> {
    if (signal?.aborted) return Promise.reject(createAbortError());
    const ownedData = cloneTightBuffer(blockData, true);
    const initColor = cloneTightBuffer(attr.initColor, true);
    return this.run<'clip-decode-offscreen-tiles'>(
      { kind: 'clip-decode-offscreen-tiles', blockData: ownedData, attr: { ...attr, initColor }, options },
      collectIoTransferables([ownedData.buffer, initColor.buffer]),
      { signal },
    );
  }

  public decodeOraLayerPng(
    pngBytes: Uint8Array,
    options: OraDecodePngTileOptions,
    signal?: AbortSignal,
  ): Promise<TileData[]> {
    const owned = this.canUseWorker() && !signal?.aborted ? cloneTightBuffer(pngBytes, true) : pngBytes;
    return this.run<'ora-decode-layer-png'>(
      { kind: 'ora-decode-layer-png', pngBytes: owned, options }, collectIoTransferables([owned.buffer]), { signal },
    );
  }

  /** The worker takes over the picture's memory instead of copying it: `image.data` is empty afterwards */
  public encodePng(image: RasterImage, signal?: AbortSignal): Promise<Uint8Array> {
    return this.run<'png-encode'>({ ...image, kind: 'png-encode' }, collectIoTransferables([image.data.buffer]), { signal });
  }

  public async encodeOraDocument(doc: OraDocumentInput, signal?: AbortSignal): Promise<Uint8Array> {
    if (signal?.aborted) throw createAbortError();
    if (!this.canUseWorker()) return this.run<'ora-encode-document'>({ ...doc, kind: 'ora-encode-document' }, [], { signal });

    const buffers: ArrayBuffer[] = [];
    const copyPixels = (bytes: Uint8Array | Uint8ClampedArray) => {
      const copy = new Uint8Array(bytes);
      buffers.push(copy.buffer);
      return copy;
    };
    async function prepareNodes(nodes: OraNodeInput[]): Promise<OraNodeInput[]> {
      const result: OraNodeInput[] = [];
      for (const node of nodes) {
        if (signal?.aborted) throw createAbortError();
        if (node.kind === 'group') {
          result.push({ ...node, children: await prepareNodes(node.children) });
        } else if ('rgba' in node) {
          result.push({ ...node, rgba: copyPixels(node.rgba) });
        } else {
          const crop = 'cropped' in node ? node.cropped : await node.readCropped();
          if (signal?.aborted) throw createAbortError();
          const { name, opacity, visible, locked, blendMode } = node;
          result.push({ kind: 'paint', name, opacity, visible, locked, blendMode,
            cropped: crop ? { ...crop, data: copyPixels(crop.data) } : null });
        }
      }
      return result;
    }

    const roots = await prepareNodes(doc.roots);
    if (signal?.aborted) throw createAbortError();
    const mergedPng = doc.mergedPng && copyPixels(doc.mergedPng);
    const thumbnailPng = doc.thumbnailPng && copyPixels(doc.thumbnailPng);
    return this.run<'ora-encode-document'>(
      { ...doc, kind: 'ora-encode-document', roots, mergedPng, thumbnailPng }, collectIoTransferables(buffers), { signal },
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
      animation?: KraAnimationRangeInput;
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
        animation: params.animation,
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
