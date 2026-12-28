import '../utils/enginePolyfills';
import { contractSelectionMask, expandSelectionMask, featherDenseMask } from '@atelier/shared';
import type { MorphJob } from '../engine/selectionMorphPool';

self.onmessage = ({ data: { jobId, items, op, radius } }: MessageEvent<MorphJob>) => {
  try {
    const run = op === 'expand' ? expandSelectionMask : op === 'contract' ? contractSelectionMask : featherDenseMask;
    const results = items.map(({ index, width, height, data }) => {
      const output = run(new Uint8Array(data), width, height, radius);
      if (op === 'smooth') {
        for (let i = 0; i < output.length; i++) output[i] = output[i] >= 128 ? 255 : 0;
      }
      return { index, data: output.buffer as ArrayBuffer };
    });
    self.postMessage({ jobId, results }, { transfer: results.map(r => r.data) });
  } catch (err) {
    self.postMessage({ jobId, error: String(err) });
  }
};
