import { mergeChannelsToRgba, smartPatchInpaint, splitRgbaIntoChannels, type ChannelMergeInput, type ChannelSplitMode, type SmartPatchOptions } from '@atelier/shared';
import { premultipliedToStraight, straightToPremultiplied } from '../utils/premultiply';
import { computeColorizeMask, rasterizeColorizeHints, type ColorizeMaskOptions, type ColorizeStrokeHint } from './colorizeMask';
import { compositePaintOnAdjustment, computeAdjustedRgba, type PaintAdjustmentMode, type PaintAdjustmentParams } from './paintOnAdjustment';

type Size = { width: number; height: number };
/** A painted area, usually from a smaller preview: 0..255 per pixel */
export type AreaMask = Size & { data: Uint8Array };

/** Whole-layer work of the layer tools. Every pixel buffer in and out is premultiplied, like the layer's tiles. */
export type PixelJob = Size & (
  | { type: 'adjust'; pixels: Uint8Array; mask: AreaMask; mode: PaintAdjustmentMode; params: PaintAdjustmentParams }
  | { type: 'patch'; pixels: Uint8Array; mask: AreaMask; options: SmartPatchOptions }
  | { type: 'colorize'; pixels: Uint8Array; strokes: ColorizeStrokeHint[]; options: Partial<ColorizeMaskOptions> }
  | { type: 'split'; pixels: Uint8Array; mode: ChannelSplitMode }
  | { type: 'merge'; mode: ChannelMergeInput['mode']; sources: Omit<ChannelMergeInput, 'mode'> }
);

export interface PixelTaskOptions {
  signal: AbortSignal;
  onProgress: (done: number) => void;
}

/** The painted area at another size, smoothly between its pixels */
export function scaleAreaMask({ data, width, height }: AreaMask, outWidth: number, outHeight: number): Uint8Array {
  if (width === outWidth && height === outHeight) return data;
  const out = new Uint8Array(outWidth * outHeight);
  const across = Array.from({ length: outWidth }, (_, x) => {
    const at = Math.max(0, Math.min(width - 1, ((x + 0.5) * width) / outWidth - 0.5));
    const from = Math.floor(at);
    return { from, to: Math.min(width - 1, from + 1), part: at - from };
  });
  for (let y = 0; y < outHeight; y++) {
    const at = Math.max(0, Math.min(height - 1, ((y + 0.5) * height) / outHeight - 0.5));
    const top = Math.floor(at) * width, bottom = Math.min(height - 1, Math.floor(at) + 1) * width, down = at - Math.floor(at);
    for (let x = 0; x < outWidth; x++) {
      const { from, to, part } = across[x];
      const a = data[top + from] + (data[top + to] - data[top + from]) * part;
      const b = data[bottom + from] + (data[bottom + to] - data[bottom + from]) * part;
      out[y * outWidth + x] = Math.round(a + (b - a) * down);
    }
  }
  return out;
}

/** Does the job here; the worker calls this */
export function runPixelJob(job: PixelJob, onProgress: (done: number) => void = () => {}): Uint8Array<ArrayBuffer>[] {
  const { width, height } = job;
  switch (job.type) {
    case 'adjust': {
      const source = premultipliedToStraight(job.pixels);
      onProgress(0.15);
      const adjusted = computeAdjustedRgba(source, width, height, job.mode, job.params);
      onProgress(0.7);
      return [straightToPremultiplied(compositePaintOnAdjustment(source, adjusted, scaleAreaMask(job.mask, width, height)))];
    }
    case 'patch': {
      const area = scaleAreaMask(job.mask, width, height).map((v) => (v > 32 ? 255 : 0));
      // Averages of premultiplied pixels are right as they are: see-through neighbours add no colour
      return [new Uint8Array(smartPatchInpaint(job.pixels, area, width, height, { ...job.options, onProgress }))];
    }
    case 'colorize': {
      const hints = rasterizeColorizeHints(width, height, job.strokes);
      onProgress(0.1);
      return [straightToPremultiplied(computeColorizeMask(premultipliedToStraight(job.pixels), hints, width, height, job.options))];
    }
    case 'split':
      return splitRgbaIntoChannels(premultipliedToStraight(job.pixels), width, height, job.mode)
        .map(({ rgba }, i, all) => { onProgress((i + 1) / (all.length + 1)); return straightToPremultiplied(rgba); });
    case 'merge': {
      const sources = Object.fromEntries(Object.entries(job.sources).map(([key, rgba]) => [key, rgba && premultipliedToStraight(rgba)]));
      onProgress(0.5);
      return [straightToPremultiplied(mergeChannelsToRgba({ mode: job.mode, ...sources }, width, height))];
    }
  }
}

/** Does the job off the main thread; the pixel buffers are copied, so the caller keeps them */
export function runPixelJobInWorker(job: PixelJob, { signal, onProgress }: Partial<PixelTaskOptions> = {}): Promise<Uint8Array[]> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') return Promise.resolve(runPixelJob(job, onProgress));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/pixel-job.worker.ts', import.meta.url), { type: 'module' });
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      settle();
    };
    const abort = () => finish(() => reject(signal!.reason));
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<{ progress?: number; output?: Uint8Array[]; error?: string }>) => {
      if (data.output) finish(() => resolve(data.output!));
      else if (data.error) finish(() => reject(new Error(data.error)));
      else if (typeof data.progress === 'number') onProgress?.(data.progress);
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message || 'pixel-job worker failed')));
    worker.postMessage(job);
  });
}
