import '../utils/enginePolyfills';
import { planRasterIntersectErase, type RasterIntersectInput, type RasterIntersectPlan } from '../engine/rasterIntersectErase';

export interface RasterIntersectWorkerRequest {
  id: number;
  input: Omit<RasterIntersectInput, 'debug'>;
}

export interface RasterIntersectWorkerResult {
  id: number;
  plan: RasterIntersectPlan;
}

self.onmessage = ({ data: { id, input } }: MessageEvent<RasterIntersectWorkerRequest>) => {
  let plan: RasterIntersectPlan;
  try {
    plan = planRasterIntersectErase(input);
  } catch {
    plan = { kind: 'none' };
  }
  const result: RasterIntersectWorkerResult = { id, plan };
  self.postMessage(result, {
    transfer: plan.kind === 'erase' ? [plan.mask.buffer as ArrayBuffer, plan.healTo.buffer as ArrayBuffer, plan.healFrom.buffer as ArrayBuffer] : [],
  });
};
