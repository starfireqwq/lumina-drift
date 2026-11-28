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
    const { result, transfer } = executeGeometryFillTask(data);
    scope.postMessage({ id: data.id, ok: true, result }, transfer);
  } catch (err: any) {
    scope.postMessage({
      id: data.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
