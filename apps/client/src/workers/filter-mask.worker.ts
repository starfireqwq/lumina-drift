import '../utils/enginePolyfills';
import { renderFilterMasks, type FilterMaskImage, type FilterMaskRegion, type LayerFilterMask } from '@atelier/shared';
import { gpuGaussianBlur } from '../engine/gpuGaussian';

/** Works a stack of filter masks into a layer's pixels (engine/filterMaskBake.ts); stopped by ending the worker */
type Job = {
  pixels: Uint8Array;
  width: number;
  height: number;
  masks: LayerFilterMask[];
  images: [string, FilterMaskImage][];
  region?: FilterMaskRegion;
};

self.onmessage = ({ data }: MessageEvent<Job>) => {
  try {
    const rendered = renderFilterMasks(data.pixels, data.width, data.height, data.masks, {
      images: new Map(data.images),
      region: data.region,
      blur: gpuGaussianBlur,
      onProgress: (progress) => { self.postMessage({ progress }); },
    });
    self.postMessage({ output: rendered }, { transfer: [rendered.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
