import {
  absorbNarrowPockets,
  computePaintUnfilledAreaMask,
  computeSmartEncloseFillMask,
  type Point2D,
  type SelectionMaskData,
} from '@atelier/shared';
import {
  buildPuppetMeshFromAlpha,
  rasterizePuppetWarpToRgba,
  solvePuppetWarp,
  type PuppetMesh,
  type PuppetMeshOptions,
  type PuppetPin,
} from './PuppetWarpEngine';
import { bucketMask } from './rasterToolPixels';

/** Regions strictly larger than 1024x1024 px offload to geometry-fill.worker.ts. */
export const GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD = 1024 * 1024;

export function shouldUseGeometryWorker(width: number, height: number): boolean {
  return width > 0 && height > 0 && width * height > GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD;
}

export interface GeometryBucketMaskPayload {
  kind: 'bucket-mask';
  pixels: Uint8Array;
  width: number;
  height: number;
  seeds: Point2D[];
  tolerance: number;
  expand: number;
  wrap: boolean;
  /** Gap closing in px (ColorDrop) */
  gap?: number;
}

export interface GeometrySmartEncloseFillPayload {
  kind: 'smart-enclose-fill';
  lassoPoints: Point2D[];
  refPixels: Uint8Array;
  width: number;
  height: number;
  options: Parameters<typeof computeSmartEncloseFillMask>[4];
}

export interface GeometryAbsorbPocketsPayload {
  kind: 'absorb-pockets';
  refPixels: Uint8Array;
  mask: Uint8Array;
  width: number;
  height: number;
  options: Parameters<typeof absorbNarrowPockets>[4];
}

export interface GeometryPaintUnfilledPayload {
  kind: 'paint-unfilled';
  strokePoints: Point2D[];
  refPixels: Uint8Array;
  editPixels?: Uint8Array;
  width: number;
  height: number;
  options: Omit<NonNullable<Parameters<typeof computePaintUnfilledAreaMask>[4]>, 'editPixels'>;
}

export interface GeometryPuppetMeshPayload {
  kind: 'puppet-mesh';
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  options?: PuppetMeshOptions;
}

export interface GeometryPuppetSolvePayload {
  kind: 'puppet-solve';
  mesh: PuppetMesh;
  pins: PuppetPin[];
  iterations?: number;
}

export interface GeometryPuppetRasterizePayload {
  kind: 'puppet-rasterize';
  srcRgba: Uint8ClampedArray;
  srcWidth: number;
  srcHeight: number;
  mesh: PuppetMesh;
  deformedVertices: Float32Array;
  paddingPx?: number;
}

export type GeometryFillPayload =
  | GeometryBucketMaskPayload
  | GeometrySmartEncloseFillPayload
  | GeometryAbsorbPocketsPayload
  | GeometryPaintUnfilledPayload
  | GeometryPuppetMeshPayload
  | GeometryPuppetSolvePayload
  | GeometryPuppetRasterizePayload;

export type GeometryFillRequest = GeometryFillPayload & { id: number };

export type GeometryBucketMaskResult = ReturnType<typeof bucketMask>;
export type GeometryPuppetRasterizeResult = ReturnType<typeof rasterizePuppetWarpToRgba>;

export type GeometryFillResultMap = {
  'bucket-mask': GeometryBucketMaskResult;
  'smart-enclose-fill': SelectionMaskData;
  'absorb-pockets': { mask: Uint8Array; added: number };
  'paint-unfilled': SelectionMaskData;
  'puppet-mesh': PuppetMesh;
  'puppet-solve': Float32Array;
  'puppet-rasterize': GeometryPuppetRasterizeResult;
};

export interface GeometryFillResponse {
  id: number;
  ok: boolean;
  /** Set on interim progress messages (0..1); the final message has no progress. */
  progress?: number;
  result?: unknown;
  error?: string;
}

export function collectTransferables(buffers: Iterable<ArrayBufferLike | null | undefined>): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const buf of buffers) {
    if (buf instanceof ArrayBuffer && buf.byteLength > 0) {
      seen.add(buf);
    }
  }
  return [...seen];
}

export function toOwnUint8Array(src: Uint8Array | Uint8ClampedArray): Uint8Array<ArrayBuffer> {
  if (
    src instanceof Uint8Array &&
    !(src instanceof Uint8ClampedArray) &&
    src.buffer instanceof ArrayBuffer &&
    src.byteOffset === 0 &&
    src.byteLength === src.buffer.byteLength
  ) {
    return src as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(src.byteLength);
  copy.set(src);
  return copy;
}

export function toOwnUint8ClampedArray(src: Uint8ClampedArray | Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  if (
    src instanceof Uint8ClampedArray &&
    src.buffer instanceof ArrayBuffer &&
    src.byteOffset === 0 &&
    src.byteLength === src.buffer.byteLength
  ) {
    return src as Uint8ClampedArray<ArrayBuffer>;
  }
  const copy = new Uint8ClampedArray(src.byteLength);
  copy.set(src);
  return copy;
}

export function executeGeometryFillTask(
  payload: GeometryFillPayload,
  onProgress?: (fraction: number) => void,
): { result: unknown; transfer: ArrayBuffer[] } {
  switch (payload.kind) {
    case 'bucket-mask': {
      const result = bucketMask(
        payload.pixels,
        payload.width,
        payload.height,
        payload.seeds,
        payload.tolerance,
        payload.expand,
        payload.wrap,
        payload.gap ?? 0,
      );
      const transfer = result?.data ? collectTransferables([result.data.buffer]) : [];
      return { result, transfer };
    }
    case 'smart-enclose-fill': {
      const result = computeSmartEncloseFillMask(
        payload.lassoPoints,
        payload.refPixels,
        payload.width,
        payload.height,
        payload.options,
        onProgress,
      );
      return { result, transfer: collectTransferables([result.data.buffer]) };
    }
    case 'absorb-pockets': {
      const added = absorbNarrowPockets(payload.refPixels, payload.mask, payload.width, payload.height, payload.options);
      return { result: { mask: payload.mask, added }, transfer: collectTransferables([payload.mask.buffer]) };
    }
    case 'paint-unfilled': {
      const result = computePaintUnfilledAreaMask(
        payload.strokePoints,
        payload.refPixels,
        payload.width,
        payload.height,
        {
          ...payload.options,
          ...(payload.editPixels ? { editPixels: payload.editPixels } : {}),
        },
      );
      return { result, transfer: collectTransferables([result.data.buffer]) };
    }
    case 'puppet-mesh': {
      const result = buildPuppetMeshFromAlpha(
        payload.rgba,
        payload.width,
        payload.height,
        payload.options,
      );
      return {
        result,
        transfer: collectTransferables([
          result.vertices.buffer,
          result.triangles.buffer,
          ...result.edgeWeights.map((w) => w.buffer),
        ]),
      };
    }
    case 'puppet-solve': {
      const result = solvePuppetWarp(payload.mesh, payload.pins, payload.iterations);
      return { result, transfer: collectTransferables([result.buffer]) };
    }
    case 'puppet-rasterize': {
      const result = rasterizePuppetWarpToRgba(
        payload.srcRgba,
        payload.srcWidth,
        payload.srcHeight,
        payload.mesh,
        payload.deformedVertices,
        payload.paddingPx,
      );
      return { result, transfer: collectTransferables([result.rgba.buffer]) };
    }
  }
}
