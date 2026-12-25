/**
 * A3.3 High-quality subframe accumulation renderer for video/GIF/sequence exports.
 * Averages premultiplied RGBA frames across `computeShutterOffsets(...)` so motion blur
 * covers layer/group keyframes, skeleton rigs, deform meshes, and camera moves together.
 * Still frames are skipped (caller renders once, zero change to pixels).
 */
import {
  computeLayerMotionVector,
  computeShutterOffsets,
  resolveEffectiveMotionBlurMeta,
  type MotionBlurLikeLayer,
} from '@atelier/shared';

export interface ActiveMotionBlurExportPlan {
  samples: number;
  offsets: number[];
}

/**
 * Checks whether any visible layer at `frame` requires subframe motion-blur accumulation.
 * Returns `null` if stationary or disabled (guaranteeing pixel-identical single-frame output).
 */
export function resolveFrameMotionBlurAccumulation<T extends MotionBlurLikeLayer>(
  layers: ReadonlyArray<T>,
  frame: number,
  canvasWidth: number,
  canvasHeight: number,
  opts?: { disableMotionBlur?: boolean; overrideSamples?: number }
): ActiveMotionBlurExportPlan | null {
  if (opts?.disableMotionBlur) return null;
  const byId = new Map<string, T>();
  for (const l of layers) byId.set(l.id, l);
  const cameraLayer = layers.find((l) => l.isVisible && l.meta?.camera) ?? null;

  let maxSamples = 0;
  let shutterAngle = 0;
  let shutterPhase: number | undefined;

  for (const l of layers) {
    if (!l.isVisible || l.layerType === 'group' || l.layerType === 'adjustment' || l.layerType === 'mask') continue;
    const mb = resolveEffectiveMotionBlurMeta(l, byId, cameraLayer);
    if (!mb?.enabled || mb.shutterAngle <= 0) continue;
    const mv = computeLayerMotionVector(l, byId, frame, canvasWidth, canvasHeight, cameraLayer, {
      exporting: true,
      overrideSamples: opts?.overrideSamples,
    });
    if (mv.active && mv.samples > maxSamples) {
      maxSamples = mv.samples;
      shutterAngle = mb.shutterAngle;
      shutterPhase = mb.shutterPhase;
    }
  }

  if (maxSamples <= 1 || shutterAngle <= 0) return null;
  const offsets = computeShutterOffsets(shutterAngle, maxSamples, shutterPhase);
  return { samples: maxSamples, offsets };
}

/**
 * Averages `samples` rendered canvases using exact Float32 premultiplied-alpha accumulation.
 */
export async function accumulateSubframes(
  frame: number,
  offsets: ReadonlyArray<number>,
  renderSubframe: (subTime: number) => Promise<HTMLCanvasElement>
): Promise<HTMLCanvasElement> {
  const n = offsets.length;
  if (n <= 1) return renderSubframe(frame + (offsets[0] ?? 0));

  let width = 0;
  let height = 0;
  let acc: Float32Array | null = null;

  for (let i = 0; i < n; i++) {
    const subTime = Math.max(0, frame + offsets[i]);
    const c = await renderSubframe(subTime);
    const ctx = c.getContext('2d');
    if (!ctx) {
      c.width = 0;
      c.height = 0;
      continue;
    }
    if (!acc) {
      width = c.width;
      height = c.height;
      acc = new Float32Array(width * height * 4);
    }
    const img = ctx.getImageData(0, 0, width, height);
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) {
      const a = d[p + 3] / 255;
      acc[p] += d[p] * a;
      acc[p + 1] += d[p + 1] * a;
      acc[p + 2] += d[p + 2] * a;
      acc[p + 3] += d[p + 3];
    }
    c.width = 0;
    c.height = 0;
  }

  const out = document.createElement('canvas');
  out.width = Math.max(1, width);
  out.height = Math.max(1, height);
  if (!acc || width === 0 || height === 0) return out;

  const ctx = out.getContext('2d')!;
  const img = ctx.createImageData(width, height);
  const dst = img.data;
  const invN = 1 / n;
  for (let p = 0; p < dst.length; p += 4) {
    const avgA = acc[p + 3] * invN;
    if (avgA <= 0.5) {
      dst[p] = dst[p + 1] = dst[p + 2] = dst[p + 3] = 0;
    } else {
      const norm = avgA / 255;
      dst[p] = Math.min(255, Math.max(0, Math.round((acc[p] * invN) / norm)));
      dst[p + 1] = Math.min(255, Math.max(0, Math.round((acc[p + 1] * invN) / norm)));
      dst[p + 2] = Math.min(255, Math.max(0, Math.round((acc[p + 2] * invN) / norm)));
      dst[p + 3] = Math.min(255, Math.max(0, Math.round(avgA)));
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/**
 * Pure CPU directional motion blur for RGBA buffers (used by unit tests & CPU composite parity checks).
 */
export function applyDirectionalMotionBlurRgba(
  src: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  vx: number,
  vy: number,
  samples: number
): Uint8ClampedArray {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const out = new Uint8ClampedArray(w * h * 4);
  const speed = Math.hypot(vx, vy);
  if (speed < 0.05 || samples <= 1) {
    out.set(src);
    return out;
  }
  const n = Math.max(2, Math.min(32, Math.round(samples)));
  const invN = 1 / n;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) * invN - 0.5;
        const sx = Math.max(0, Math.min(w - 1, x - vx * t));
        const sy = Math.max(0, Math.min(h - 1, y - vy * t));
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const x1 = Math.min(w - 1, x0 + 1);
        const y1 = Math.min(h - 1, y0 + 1);
        const fx = sx - x0;
        const fy = sy - y0;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const o00 = (y0 * w + x0) * 4;
        const o10 = (y0 * w + x1) * 4;
        const o01 = (y1 * w + x0) * 4;
        const o11 = (y1 * w + x1) * 4;
        const sa = src[o00 + 3] * w00 + src[o10 + 3] * w10 + src[o01 + 3] * w01 + src[o11 + 3] * w11;
        const af = sa / 255;
        const sr = src[o00] * w00 + src[o10] * w10 + src[o01] * w01 + src[o11] * w11;
        const sg = src[o00 + 1] * w00 + src[o10 + 1] * w10 + src[o01 + 1] * w01 + src[o11 + 1] * w11;
        const sb = src[o00 + 2] * w00 + src[o10 + 2] * w10 + src[o01 + 2] * w01 + src[o11 + 2] * w11;
        r += sr * af;
        g += sg * af;
        b += sb * af;
        a += sa;
      }
      const dstIdx = (y * w + x) * 4;
      const avgA = a * invN;
      if (avgA <= 0.5) {
        out[dstIdx] = out[dstIdx + 1] = out[dstIdx + 2] = out[dstIdx + 3] = 0;
      } else {
        const norm = avgA / 255;
        out[dstIdx] = Math.min(255, Math.max(0, Math.round((r * invN) / norm)));
        out[dstIdx + 1] = Math.min(255, Math.max(0, Math.round((g * invN) / norm)));
        out[dstIdx + 2] = Math.min(255, Math.max(0, Math.round((b * invN) / norm)));
        out[dstIdx + 3] = Math.min(255, Math.max(0, Math.round(avgA)));
      }
    }
  }
  return out;
}
