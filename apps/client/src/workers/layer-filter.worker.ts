import '../utils/enginePolyfills';
import { blendFiltered, filterNumber, PIXEL_FILTER_RUNNERS, runDraftFilter, runPixelFilter, toneHistogram, type FilterValues } from '@atelier/shared';
import { cutPixels, preserveFilteredAlpha } from '../engine/filterArea';
import { gpuGaussianBlur, gpuGaussianMs } from '../engine/gpuGaussian';
import type { Rect } from '../engine/LayerManager';

/**
 * The resident filter worker (engine/filterWorkerClient.ts keeps one alive). A job does not start
 * the moment it arrives: jobs that queued up meanwhile are read first and only the newest runs, so
 * dragging a slider over a big layer computes the last position instead of every one in between.
 */
type Job = {
  request: number;
  id: string;
  /** Left out when the job works on the pixels sent before (`load`) */
  pixels?: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  values: FilterValues;
  mask?: Uint8Array | null;
  /** Also count the layer's tones (before filtering), for the levels window */
  histogram?: boolean;
  /** Work out a quick draft on a copy shrunk this many times (2 or more; filters that allow it) */
  draft?: number;
  /** Skip the GPU (self-checks compare the two) */
  cpu?: boolean;
  /** Keep every pixel's own alpha (alpha lock) */
  keepAlpha?: boolean;
  /** Send back only this part (px inside the picture) */
  part?: Rect;
};
/** Pixels (and selection) kept here for the jobs that follow, so moving a slider sends only its value */
type Source = { pixels: Uint8Array<ArrayBuffer>; mask: Uint8Array | null };
type Ready = Job & { pixels: Uint8Array<ArrayBuffer> };

/**
 * A full blur on the GPU this quick is shown straight away: a draft first would only hold it up.
 * Shrinking and enlarging a big layer for the draft takes its own time, about 1 ms per 50,000 px.
 */
const noDraftMs = (width: number, height: number) => Math.max(300, width * height / 50_000);

/** 高斯模糊 at full size on the GPU (tens of times faster on a big layer); null = use the CPU */
function gpuFilter(job: Ready, mask: Uint8Array | null | undefined): Uint8Array | null {
  if (job.cpu || job.id !== 'gaussian') return null;
  const radius = filterNumber(job.values, 'radius', 8);
  if (job.draft && gpuGaussianMs(job.width, job.height, radius) > noDraftMs(job.width, job.height)) return null;
  const output = gpuGaussianBlur(job.pixels, job.width, job.height, radius);
  if (output) blendFiltered(job.pixels, output, mask, false);
  return output;
}

let source: Source | null = null;
let queued: Job | null = null;
let scheduled = false;

const drop = (job: Job) => self.postMessage({ request: job.request, cancelled: true });

function runQueued() {
  scheduled = false;
  const next = queued;
  queued = null;
  if (!next) return;
  try {
    const pixels = next.pixels ?? source?.pixels;
    if (!pixels) throw new Error('No pixels to filter');
    const job: Ready = { ...next, pixels };
    const selection = next.pixels ? job.mask : source?.mask;
    // Alpha lock blends the selection in together with the original alpha, afterwards
    const mask = job.keepAlpha ? null : selection;
    const runner = PIXEL_FILTER_RUNNERS[job.id];
    if (!runner) throw new Error(`Unknown filter: ${job.id}`);
    const histogram = job.histogram ? toneHistogram(job.pixels, job.width, job.height, selection) : undefined;
    const full = gpuFilter(job, mask);
    const filtered = full ?? (job.draft
      ? runDraftFilter(runner, job.pixels, job.width, job.height, job.values, mask, job.draft)
      : runPixelFilter(runner, job.pixels, job.width, job.height, job.values, mask));
    if (job.keepAlpha) preserveFilteredAlpha(job.pixels, filtered, selection);
    const output = job.part ? cutPixels(filtered, { x: 0, y: 0, w: job.width, h: job.height }, job.part) : filtered;
    self.postMessage({ request: job.request, output, histogram, draft: Boolean(job.draft) && !full },
      { transfer: histogram ? [output.buffer, histogram.buffer] : [output.buffer] });
  } catch (error) {
    self.postMessage({ request: next.request, error: String(error) });
  }
}

self.onmessage = ({ data }: MessageEvent<Job | { cancel: number } | { load: Source | null }>) => {
  if ('load' in data) {
    // Jobs still waiting were for the pixels before these: their sender has given up on them
    if (queued && !queued.pixels) {
      drop(queued);
      queued = null;
    }
    source = data.load;
    return;
  }
  if ('cancel' in data) {
    if (queued && queued.request <= data.cancel) {
      drop(queued);
      queued = null;
    }
    return;
  }
  if (queued) drop(queued);
  queued = data;
  if (!scheduled) {
    scheduled = true;
    setTimeout(runQueued, 0);
  }
};
