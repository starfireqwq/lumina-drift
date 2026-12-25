/**
 * A3.1 One-click "Deform to Cels" baker (一鍵轉成逐格畫面).
 * Evaluates each frame with the exact same `computeDeformedMeshPositions` + bilinear
 * rasterizer (or GPU readback canvas) so baked cels match preview within <= 2 per channel.
 */
import {
  type DeformAnimMeta,
  computeDeformedMeshPositions,
  deformStateSignature,
} from '@atelier/shared';
import {
  loadDeformMesh,
  rasterizeDeformedMeshRgba,
} from './deformMeshAttachments';

export interface BakeDeformFrameResult {
  frame: number;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  reusedFromFrame?: number;
}

export interface BakeDeformOptions {
  sourceRgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  meta: DeformAnimMeta;
  startFrame: number;
  endFrame: number;
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}

/**
 * Generates deformed RGBA frames across `[startFrame, endFrame]`.
 * Duplicate consecutive deform states reuse the previous buffer reference to avoid redundant work.
 */
export async function bakeDeformFrames(opts: BakeDeformOptions): Promise<BakeDeformFrameResult[]> {
  const { sourceRgba, width, height, meta, signal, onProgress } = opts;
  const start = Math.max(0, Math.round(opts.startFrame));
  const end = Math.max(start, Math.round(opts.endFrame));
  const total = end - start + 1;

  const mesh = await loadDeformMesh(meta.meshHash);
  if (!mesh) {
    throw new Error('deform-mesh-missing');
  }

  const out: BakeDeformFrameResult[] = [];
  let lastSig = '';
  let lastRgba: Uint8ClampedArray | null = null;
  let lastFrame = start;
  const posBuf = new Float32Array(mesh.vertexCount * 2);

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const frame = start + i;
    const sig = deformStateSignature(meta, frame);
    if (sig && sig === lastSig && lastRgba) {
      out.push({ frame, rgba: lastRgba, width, height, reusedFromFrame: lastFrame });
    } else {
      computeDeformedMeshPositions(mesh, meta, frame, posBuf);
      const warped = rasterizeDeformedMeshRgba(sourceRgba, width, height, mesh, posBuf);
      const clamped = new Uint8ClampedArray(warped.buffer, warped.byteOffset, warped.byteLength);
      out.push({ frame, rgba: clamped, width, height });
      lastSig = sig;
      lastRgba = clamped;
      lastFrame = frame;
    }
    onProgress?.(i + 1, total);
    if (i % 4 === 3) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return out;
}

/**
 * Draws a baked RGBA buffer onto an offscreen canvas ready for `LayerManager.stampCanvasOnLayer`.
 */
export function rgbaToCanvas(rgba: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(canvas.width, canvas.height);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return canvas;
}
