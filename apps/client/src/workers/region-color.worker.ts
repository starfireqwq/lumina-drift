import '../utils/enginePolyfills';
import { doRegionWork, type RegionWork } from '../engine/regionColorJob';

/** 跨格自動上色 (engine/regionColorJob.ts); stopped by ending the worker */
self.onmessage = ({ data }: MessageEvent<RegionWork>) => {
  try {
    const result = doRegionWork(data);
    const buffers = !result ? [] : result instanceof Uint8Array ? [result.buffer] : [result.labels.buffer, result.map.small.buffer, ...(result.paint ? [result.paint.buffer] : [])];
    self.postMessage({ result }, { transfer: buffers as Transferable[] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
