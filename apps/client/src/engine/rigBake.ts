/**
 * A3.2 One-click "Skeleton Rig to Cels" baker (骨架轉逐格).
 * Uses the exact same `animationDisplay` + `LayerManager.renderCompositeCanvas` path
 * so baked cels match the live rig preview identically.
 */
export interface BakeRigCelsOptions {
  startFrame: number;
  endFrame: number;
  renderFrame: (frame: number) => Promise<HTMLCanvasElement>;
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}

export interface BakedRigCelFrame {
  frame: number;
  canvas: HTMLCanvasElement;
}

export async function bakeRigFrames(opts: BakeRigCelsOptions): Promise<BakedRigCelFrame[]> {
  const start = Math.max(0, Math.round(opts.startFrame));
  const end = Math.max(start, Math.round(opts.endFrame));
  const total = end - start + 1;
  const out: BakedRigCelFrame[] = [];

  for (let i = 0; i < total; i++) {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const frame = start + i;
    const canvas = await opts.renderFrame(frame);
    out.push({ frame, canvas });
    opts.onProgress?.(i + 1, total);
    if (i % 2 === 1) await new Promise<void>((r) => setTimeout(r, 0));
  }
  return out;
}
