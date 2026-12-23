import '../utils/enginePolyfills';
import {
  executeGeometryFillTask,
  type GeometryFillRequest,
  type GeometryFillResponse,
} from '../engine/geometryFillWorkerCore';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GeometryFillRequest>) => void) | null;
  postMessage: (message: GeometryFillResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = ({ data }) => {
  if (!data || typeof data.id !== 'number') return;
  try {
    let last = -1;
    const { result, transfer } = executeGeometryFillTask(data, (progress) => {
      if (progress - last < 0.05 && progress < 1) return;
      last = progress;
      scope.postMessage({ id: data.id, ok: true, progress });
    });
    scope.postMessage({ id: data.id, ok: true, result }, transfer);
  } catch (err: any) {
    scope.postMessage({
      id: data.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
