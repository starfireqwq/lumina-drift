import { useEffect, useMemo, useRef } from 'react';
import { attachmentHashesOf, type LayerModel } from '@atelier/shared';
import { ApiService } from '../services/api';
import { layerAttachments } from '../services/layerAttachments';

const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 60_000;

/** Where the layers' attachments come from: this device only, the canvas's server, or the other painters */
export type AttachmentSource = 'device' | 'server' | 'p2p';

const statusOf = (error: unknown) => (error as { status?: number })?.status;

/**
 * Keeps this device's copy of the attachments the layers use complete, and gives the server the
 * ones it lacks (painted here, or brought in with a file). Tries again, less and less often, while
 * something is missing: another painter's layer can arrive before its attachment does.
 */
export function useLayerAttachmentSync(
  { canvasId, layers, source, askPainter, onServerFull }: {
    canvasId: string | null; layers: readonly LayerModel[]; source: AttachmentSource;
    askPainter: (hash: string) => void; onServerFull: () => void;
  },
): void {
  const key = useMemo(() => attachmentHashesOf(layers).sort().join(' '), [layers]);
  const callRef = useRef({ askPainter, onServerFull });
  callRef.current = { askPainter, onServerFull };

  useEffect(() => {
    if (!canvasId || !key || source === 'device') return;
    const hashes = key.split(' ');
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = FIRST_RETRY_MS;
    let mayUpload = true;

    const exchangeWithServer = async (): Promise<boolean> => {
      const known = new Set(await ApiService.listLayerAttachments(canvasId));
      let complete = true;
      for (const hash of hashes) {
        if (closed) return true;
        const here = await layerAttachments.get(hash);
        if (!here) {
          const bytes = known.has(hash) ? await ApiService.getLayerAttachment(canvasId, hash) : null;
          if (!bytes || !(await layerAttachments.accept(hash, bytes))) complete = false;
        } else if (!known.has(hash) && mayUpload) {
          try {
            await ApiService.putLayerAttachment(canvasId, hash, here);
          } catch (error) {
            const status = statusOf(error);
            if (status !== 401 && status !== 403 && status !== 413) throw error;
            mayUpload = false;
            if (status === 413) callRef.current.onServerFull();
          }
        }
      }
      return complete;
    };

    const askPainters = async (): Promise<boolean> => {
      let complete = true;
      for (const hash of hashes) {
        if (await layerAttachments.get(hash)) continue;
        complete = false;
        callRef.current.askPainter(hash);
      }
      return complete;
    };

    const run = async () => {
      const complete = await (source === 'server' ? exchangeWithServer() : askPainters()).catch(() => false);
      if (closed || complete) return;
      timer = setTimeout(() => void run(), wait);
      wait = Math.min(LAST_RETRY_MS, wait * 2);
    };
    const restart = () => {
      clearTimeout(timer);
      wait = FIRST_RETRY_MS;
      void run();
    };
    void run();
    window.addEventListener('online', restart);
    return () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener('online', restart);
    };
  }, [canvasId, key, source]);
}
