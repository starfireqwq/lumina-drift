/**
 * Client-side cache & builders for A3.1 Deform Keyframe binary mesh attachments (`LDFM`).
 * Uses `layerAttachments` so meshes persist in `.lumina` archives and sync across server & P2P rooms.
 */
import {
  type DeformAnimMeta,
  type DeformAnimMode,
  type DeformBounds,
  type DeformContentSignature,
  type DeformMeshAttachmentData,
  type DeformMeshDensity,
  type DeformPinRest,
  buildSubdividedMeshGrid,
  computeBoundsSignatureFromAlpha,
  computeDeformedMeshPositions,
  computePuppetPinWeights,
  normalizeDeformGridSize,
  packDeformMeshAttachment,
  unpackDeformMeshAttachment,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';
import { buildPuppetMeshFromAlpha } from './PuppetWarpEngine';

const cache = new Map<string, DeformMeshAttachmentData>();
const inflight = new Map<string, Promise<DeformMeshAttachmentData | null>>();
const MAX_CACHE_ENTRIES = 64;

function remember(hash: string, data: DeformMeshAttachmentData): void {
  cache.delete(hash);
  cache.set(hash, data);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function getCachedDeformMesh(hash: string | null | undefined): DeformMeshAttachmentData | null {
  if (!hash) return null;
  return cache.get(hash) ?? null;
}

export async function loadDeformMesh(hash: string, waitMs = 4000): Promise<DeformMeshAttachmentData | null> {
  if (!hash) return null;
  const hit = cache.get(hash);
  if (hit) return hit;
  const pending = inflight.get(hash);
  if (pending) return pending;

  const job = layerAttachments
    .waitFor(hash, waitMs)
    .then((bytes) => {
      const unpacked = unpackDeformMeshAttachment(bytes);
      if (unpacked) remember(hash, unpacked);
      return unpacked;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(hash);
    });
  inflight.set(hash, job);
  return job;
}

export async function storeDeformMesh(data: DeformMeshAttachmentData): Promise<string> {
  const bytes = packDeformMeshAttachment(data);
  const hash = await layerAttachments.put(bytes);
  remember(hash, data);
  return hash;
}

/**
 * Generates default puppet pins from alpha bounds (head/center/4 corners or center+ends).
 */
export function buildDefaultPuppetPins(bounds: DeformBounds): DeformPinRest[] {
  const cx = bounds.minX + bounds.width * 0.5;
  const cy = bounds.minY + bounds.height * 0.5;
  const topY = bounds.minY + bounds.height * 0.18;
  const botY = bounds.minY + bounds.height * 0.82;
  return [
    { id: 'pin-top', restX: cx, restY: topY, weight: 1 },
    { id: 'pin-mid', restX: cx, restY: cy, weight: 1 },
    { id: 'pin-bot', restX: cx, restY: botY, weight: 1 },
  ];
}

export interface BuildDeformAttachmentResult {
  meshHash: string;
  data: DeformMeshAttachmentData;
  bounds: DeformBounds;
  contentSig: DeformContentSignature;
  pins: DeformPinRest[];
}

/**
 * Builds and stores an `LDFM` attachment from a full-canvas premultiplied/straight RGBA buffer.
 */
export async function buildAndStoreDeformAttachment(opts: {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  mode: DeformAnimMode;
  density?: DeformMeshDensity;
  gridCols?: number;
  gridRows?: number;
  pins?: DeformPinRest[];
}): Promise<BuildDeformAttachmentResult> {
  const { rgba, width, height, mode, density = 'normal' } = opts;
  const contentSig = computeBoundsSignatureFromAlpha(rgba, width, height);
  const bounds = contentSig.bounds;
  let data: DeformMeshAttachmentData;
  let pins: DeformPinRest[] = [];

  if (mode === 'puppet') {
    const pm = buildPuppetMeshFromAlpha(rgba, width, height, { density });
    const cw = Math.max(1, width);
    const ch = Math.max(1, height);
    const uvs = new Float32Array(pm.vertexCount * 2);
    for (let i = 0; i < pm.vertexCount; i++) {
      uvs[i * 2] = pm.vertices[i * 2] / cw;
      uvs[i * 2 + 1] = pm.vertices[i * 2 + 1] / ch;
    }
    pins = opts.pins && opts.pins.length > 0 ? opts.pins : buildDefaultPuppetPins(bounds);
    const weights = computePuppetPinWeights(pm.vertices, pins, Math.hypot(bounds.width, bounds.height));
    data = {
      mode: 'puppet',
      vertexCount: pm.vertexCount,
      triangleCount: pm.triangleCount,
      controlCount: pins.length,
      restPositions: pm.vertices,
      uvs,
      indices: pm.triangles,
      weights,
    };
  } else {
    const cols = normalizeDeformGridSize(opts.gridCols, 4);
    const rows = normalizeDeformGridSize(opts.gridRows, 4);
    const padX = Math.max(4, Math.round(bounds.width * 0.04));
    const padY = Math.max(4, Math.round(bounds.height * 0.04));
    const paddedBounds: DeformBounds = {
      minX: Math.max(0, bounds.minX - padX),
      minY: Math.max(0, bounds.minY - padY),
      width: Math.min(width - Math.max(0, bounds.minX - padX), bounds.width + padX * 2),
      height: Math.min(height - Math.max(0, bounds.minY - padY), bounds.height + padY * 2),
    };
    data = buildSubdividedMeshGrid(paddedBounds, width, height, cols, rows, 4);
  }

  const meshHash = await storeDeformMesh(data);
  return { meshHash, data, bounds, contentSig, pins };
}

/**
 * Rebuilds puppet weights without regenerating triangles when the user adds/removes/moves rest pins.
 */
export async function rebuildPuppetWeightsAndStore(
  prev: DeformMeshAttachmentData,
  pins: DeformPinRest[],
  bounds: DeformBounds
): Promise<{ meshHash: string; data: DeformMeshAttachmentData }> {
  const weights = computePuppetPinWeights(prev.restPositions, pins, Math.hypot(bounds.width, bounds.height));
  const data: DeformMeshAttachmentData = {
    ...prev,
    mode: 'puppet',
    controlCount: pins.length,
    weights,
  };
  const meshHash = await storeDeformMesh(data);
  return { meshHash, data };
}

/**
 * Premultiplied-alpha bilinear triangle rasterizer used by CPU composite export / verification
 * so CPU output matches the GPU Pixi `Mesh` preview within <= 2 per channel.
 */
export function rasterizeDeformedMeshRgba(
  srcRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  attachment: DeformMeshAttachmentData,
  deformedPositions: Float32Array
): Uint8ClampedArray {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const out = new Uint8ClampedArray(w * h * 4);
  const indices = attachment.indices;
  const rest = attachment.restPositions;

  const sampleBilinear = (sx: number, sy: number, dstIdx: number): void => {
    if (sx < -0.5 || sy < -0.5 || sx >= w - 0.5 || sy >= h - 0.5) return;
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const fx = sx - x0;
    const fy = sy - y0;
    const x1 = x0 + 1;
    const y1 = y0 + 1;

    const readP = (px: number, py: number, outC: number[]) => {
      if (px < 0 || py < 0 || px >= w || py >= h) {
        outC[0] = outC[1] = outC[2] = outC[3] = 0;
        return;
      }
      const off = (py * w + px) * 4;
      outC[0] = srcRgba[off];
      outC[1] = srcRgba[off + 1];
      outC[2] = srcRgba[off + 2];
      outC[3] = srcRgba[off + 3];
    };

    const c00 = [0, 0, 0, 0];
    const c10 = [0, 0, 0, 0];
    const c01 = [0, 0, 0, 0];
    const c11 = [0, 0, 0, 0];
    readP(x0, y0, c00);
    readP(x1, y0, c10);
    readP(x0, y1, c01);
    readP(x1, y1, c11);

    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;

    const a = c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11;
    if (a <= 0.5) return;
    out[dstIdx] = Math.min(255, Math.max(0, Math.round(c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11)));
    out[dstIdx + 1] = Math.min(255, Math.max(0, Math.round(c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11)));
    out[dstIdx + 2] = Math.min(255, Math.max(0, Math.round(c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11)));
    out[dstIdx + 3] = Math.min(255, Math.max(0, Math.round(a)));
  };

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];

    const x0 = deformedPositions[i0 * 2];
    const y0 = deformedPositions[i0 * 2 + 1];
    const x1 = deformedPositions[i1 * 2];
    const y1 = deformedPositions[i1 * 2 + 1];
    const x2 = deformedPositions[i2 * 2];
    const y2 = deformedPositions[i2 * 2 + 1];

    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(denom) < 1e-6) continue;
    const invDenom = 1 / denom;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));

    const rx0 = rest[i0 * 2];
    const ry0 = rest[i0 * 2 + 1];
    const rx1 = rest[i1 * 2];
    const ry1 = rest[i1 * 2 + 1];
    const rx2 = rest[i2 * 2];
    const ry2 = rest[i2 * 2 + 1];

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const b0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) * invDenom;
        const b1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) * invDenom;
        const b2 = 1 - b0 - b1;
        if (b0 < -1e-4 || b1 < -1e-4 || b2 < -1e-4) continue;
        const sx = b0 * rx0 + b1 * rx1 + b2 * rx2 - 0.5;
        const sy = b0 * ry0 + b1 * ry1 + b2 * ry2 - 0.5;
        sampleBilinear(sx, sy, (py * w + px) * 4);
      }
    }
  }
  return out;
}

export function evaluateDeformPositionsForLayer(
  meta: DeformAnimMeta,
  frame: number
): Float32Array | null {
  const data = getCachedDeformMesh(meta.meshHash);
  if (!data) return null;
  return computeDeformedMeshPositions(data, meta, frame);
}
