import '../utils/enginePolyfills';
import { runPixelJob, type PixelJob } from '../engine/pixelJobs';

/** Whole-layer work of the layer tools (engine/pixelJobs.ts); stopped by ending the worker */
self.onmessage = ({ data }: MessageEvent<PixelJob>) => {
  try {
    const output = runPixelJob(data, (progress) => { self.postMessage({ progress }); });
    self.postMessage({ output }, { transfer: output.map(({ buffer }) => buffer) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
