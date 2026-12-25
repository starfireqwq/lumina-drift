import '../utils/enginePolyfills';
/** Draws procedural fill layer tiles off the main thread (第四批 程序化填充) */
import type { LiveFillParams } from '@atelier/shared';
import { createFillRenderer } from '../engine/liveLayer/liveFill';

interface Request {
  id: number;
  fill: LiveFillParams;
  width: number;
  height: number;
  dpi?: number;
  paper?: Uint8Array | null;
  patternTile?: { width: number; height: number; data: Uint8Array } | null;
  tiles: Array<{ col: number; row: number; x: number; y: number; w: number; h: number }>;
}
type Cancel = { cancel: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request | Cancel>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const cancelled = new Set<number>();
const yieldNow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

scope.onmessage = async ({ data }) => {
  if ('cancel' in data) {
    cancelled.add(data.cancel);
    return;
  }
  const { id, fill, width, height, dpi, paper, patternTile, tiles } = data;
  try {
    const render = createFillRenderer(fill, { width, height, dpi, paperTile: () => paper ?? null, patternTile: patternTile ?? null });
    let batch: Array<{ col: number; row: number; px: Uint8Array | null }> = [];
    let transfer: Transferable[] = [];
    let started = performance.now();
    for (const t of tiles) {
      if (cancelled.has(id)) break;
      const px = render(t.x, t.y, t.w, t.h);
      batch.push({ col: t.col, row: t.row, px });
      if (px) transfer.push(px.buffer);
      if (performance.now() - started > 60) {
        scope.postMessage({ id, batch }, transfer);
        batch = [];
        transfer = [];
        await yieldNow(); // lets a cancel message in
        started = performance.now();
      }
    }
    if (batch.length) scope.postMessage({ id, batch }, transfer);
    scope.postMessage({ id, done: true, cancelled: cancelled.has(id) });
  } catch (error) {
    scope.postMessage({ id, done: true, error: error instanceof Error ? error.message : String(error) });
  } finally {
    cancelled.delete(id);
  }
};
