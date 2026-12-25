import '../utils/enginePolyfills';
import { doRegionWork, type RegionWork } from '../engine/regionColorJob';

/** 跨格自動上色 (engine/regionColorJob.ts); stopped by ending the worker */
self.onmessage = ({ data }: MessageEvent<RegionWork>) => {
  try {
    const result = doRegionWork(data);
    const pixels = !result ? [] : result instanceof Uint8Array ? [result] : 'ink' in result ? [result.ink, result.lines]
      : [result.labels, result.map.small, result.paint, result.shade.shadow, result.shade.light];
    const buffers = [...new Set(pixels.flatMap((px) => (px ? [px.buffer] : [])))];
    self.postMessage({ result }, { transfer: buffers as Transferable[] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
