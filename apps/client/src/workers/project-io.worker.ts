import '../utils/enginePolyfills';
import {
  executeProjectIoTask,
  type ProjectIoMessage,
  type ProjectIoRequest,
} from '../engine/projectIoWorkerCore';
import { OraSafetyError } from '../engine/oraCodecCore';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ProjectIoRequest>) => void) | null;
  postMessage: (message: ProjectIoMessage, transfer?: Transferable[]) => void;
};

const cancelledIds = new Set<number>();

scope.onmessage = async ({ data }) => {
  if (!data) return;
  if ('cancel' in data) {
    cancelledIds.add(data.cancel);
    return;
  }
  const { id } = data;
  try {
    const { result, transfer } = await executeProjectIoTask(data, {
      inWorker: true,
      isCancelled: () => cancelledIds.has(id),
      onProgress: (progress) => {
        if (!cancelledIds.has(id)) {
          scope.postMessage({ id, type: 'progress', progress });
        }
      },
    });
    if (cancelledIds.has(id)) {
      cancelledIds.delete(id);
      scope.postMessage({ id, type: 'result', ok: false, aborted: true, error: 'Aborted' });
      return;
    }
    scope.postMessage({ id, type: 'result', ok: true, result }, transfer);
  } catch (err: any) {
    const aborted = cancelledIds.has(id) || err?.name === 'AbortError';
    cancelledIds.delete(id);
    scope.postMessage({
      id,
      type: 'result',
      ok: false,
      aborted,
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof OraSafetyError ? { oraErrorCode: err.code } : {}),
    });
  }
};
