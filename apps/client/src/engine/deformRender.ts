/**
 * Shared render payload contracts for GPU mesh deformation, motion blur,
 * and afterimage ghost copies inside `LayerManager`.
 * Reused by A3.1 Deform Keyframes (`LDFM`), A3.2 Skeleton Skinning (`LSKN`),
 * and A3.3 Motion Blur & Ghosting.
 */
import type { Affine2D } from '@atelier/shared';

export interface RenderDeformPayload {
  /** Attachment SHA-256 hash or stable mesh topology id */
  hash: string;
  /** Frame-specific evaluation signature for fast diffing */
  key: string;
  /** Pre-evaluated vertex positions `[x0, y0, ...]` in canvas pixels (undefined while loading) */
  positions?: Float32Array;
  /** Normalized canvas UVs `[u0, v0, ...]` */
  uvs?: Float32Array;
  /** Triangle indices */
  indices?: Uint32Array;
  /** Kind of binary attachment to load if `positions` is not yet cached */
  kind: 'deform' | 'skin';
}

export interface RenderMotionBlurPayload {
  vx: number;
  vy: number;
  angularDelta: number;
  pivotX: number;
  pivotY: number;
  samples: number;
}

export interface RenderGhostCopy {
  step: number;
  opacity: number;
  tintColor?: number;
  transform?: Affine2D;
  deformPositions?: Float32Array;
  deformUvs?: Float32Array;
  deformIndices?: Uint32Array;
}
