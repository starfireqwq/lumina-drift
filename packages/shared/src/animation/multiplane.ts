import type { CameraPerspectiveConfig } from '../ruler/camera-perspective';
import type { CameraMultiplaneDofMeta, EvaluatedCameraFrame } from './camera';
import {
  type Affine2D,
  IDENTITY_AFFINE,
  type TransformKeyframe,
  applyAffinePoint,
  evaluateTransformKeyframes,
  multiplyAffine,
} from './keyframes';

export const DEFAULT_MULTIPLANE_FOCAL_LENGTH = 1000;
export const MIN_DEPTH_Z = -1000;
export const MAX_DEPTH_Z = 4000;

export interface DepthLikeLayer {
  id: string;
  parentId?: string | null;
  layerType: string;
  isVisible: boolean;
  meta?: {
    depth?: { z?: number };
    keyframes?: TransformKeyframe[];
  } | null;
}

export interface MultiplaneEdgeExposure {
  exposed: boolean;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}

export function clampDepthZ(z: number | undefined | null): number {
  if (typeof z !== 'number' || !Number.isFinite(z)) return 0;
  return Math.max(MIN_DEPTH_Z, Math.min(MAX_DEPTH_Z, Math.round(z * 10) / 10));
}

export function clampFocalLength(fl: number | undefined | null): number {
  if (typeof fl !== 'number' || !Number.isFinite(fl)) return DEFAULT_MULTIPLANE_FOCAL_LENGTH;
  return Math.max(200, Math.min(8000, Math.round(fl)));
}

/**
 * Resolves a single layer's own depth Z at a given timeline frame.
 * If any keyframe specifies `z`, the interpolated keyframe `z` is used; otherwise `meta.depth.z ?? 0`.
 */
export function resolveOwnLayerDepthZ(layer: DepthLikeLayer | null | undefined, frame: number): number {
  if (!layer) return 0;
  const kfs = layer.meta?.keyframes;
  if (kfs && kfs.some((k) => typeof k.z === 'number' && Number.isFinite(k.z))) {
    return clampDepthZ(evaluateTransformKeyframes(kfs, frame).z);
  }
  return clampDepthZ(layer.meta?.depth?.z);
}

/**
 * Resolves a layer's accumulated world depth Z by summing its own depth with all ancestor groups.
 */
export function resolveLayerDepthZ<T extends DepthLikeLayer>(
  layer: T | null | undefined,
  byId: ReadonlyMap<string, T>,
  frame: number
): number {
  if (!layer) return 0;
  let total = 0;
  let cur: T | undefined = layer;
  for (let depth = 0; cur && depth < 32; depth++) {
    total += resolveOwnLayerDepthZ(cur, frame);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return Math.max(MIN_DEPTH_Z, Math.min(MAX_DEPTH_Z, Math.round(total * 10) / 10));
}

/**
 * Optical scale factor for a plane at depth `z` relative to the neutral Z=0 plane.
 * Positive z pushes the layer farther away (smaller, slower parallax).
 * Negative z pulls the layer closer to the camera (larger, faster parallax).
 */
export function computeMultiplaneScale(
  z: number,
  focalLength = DEFAULT_MULTIPLANE_FOCAL_LENGTH,
  cameraScale = 1
): number {
  if (!Number.isFinite(z) || z === 0) return 1;
  const f = clampFocalLength(focalLength);
  const camS = Math.max(0.05, Math.min(8, Number.isFinite(cameraScale) ? cameraScale : 1));
  const camDist = f * camS;
  const denom = Math.max(f * 0.12, camDist + z);
  return camDist / denom;
}

/**
 * Computes the compensating scale multiplier needed when moving a layer from `oldZ` to `newZ`
 * while keeping its apparent on-screen size unchanged.
 */
export function computeDepthCompensationScale(
  oldZ: number,
  newZ: number,
  focalLength = DEFAULT_MULTIPLANE_FOCAL_LENGTH,
  cameraScale = 1
): number {
  const sOld = computeMultiplaneScale(oldZ, focalLength, cameraScale);
  const sNew = computeMultiplaneScale(newZ, focalLength, cameraScale);
  if (sNew <= 1e-6) return 1;
  return sOld / sNew;
}

/**
 * Computes the affine matrix applied to a layer at depth `z` due to multiplane camera parallax.
 * Strictly returns `IDENTITY_AFFINE` when `z === 0` and no 3D camera shift applies so legacy files stay identical.
 */
export function computeMultiplaneTransform(
  z: number,
  cameraFrame: EvaluatedCameraFrame | null,
  canvasWidth: number,
  canvasHeight: number,
  focalLength = DEFAULT_MULTIPLANE_FOCAL_LENGTH,
  shared3DLens?: CameraPerspectiveConfig | null
): Affine2D {
  const safeZ = clampDepthZ(z);
  const has3D = Boolean(
    shared3DLens &&
      ((shared3DLens.yaw ?? 0) !== 0 || (shared3DLens.pitch ?? 0) !== 0 || (shared3DLens.fov ?? 50) !== 50)
  );
  if (safeZ === 0 && !has3D) return IDENTITY_AFFINE;

  const camScale = cameraFrame ? (cameraFrame.scaleX + cameraFrame.scaleY) * 0.5 : 1;
  const camCenterX = cameraFrame ? cameraFrame.centerX : canvasWidth * 0.5;
  const camCenterY = cameraFrame ? cameraFrame.centerY : canvasHeight * 0.5;
  const baseCenterX = canvasWidth * 0.5;
  const baseCenterY = canvasHeight * 0.5;

  // Derive effective focal length from shared 3D lens FOV if active
  let effFocal = clampFocalLength(focalLength);
  if (shared3DLens && Number.isFinite(shared3DLens.fov) && shared3DLens.fov > 1 && shared3DLens.fov < 175) {
    const fovRad = (shared3DLens.fov * Math.PI) / 180;
    const baseFovRad = (50 * Math.PI) / 180;
    effFocal = clampFocalLength(effFocal * (Math.tan(baseFovRad * 0.5) / Math.max(0.05, Math.tan(fovRad * 0.5))));
  }

  // Relative to camera scale = 1 neutral plane, a layer at depth Z shifts inversely with distance
  const depthScale = computeMultiplaneScale(safeZ, effFocal, camScale);
  const parallaxFactor = 1 - depthScale;

  // Camera pan offset relative to canvas center
  let panX = camCenterX - baseCenterX;
  let panY = camCenterY - baseCenterY;

  // Add subtle yaw/pitch parallax from P1 shared 3D camera lens when opted in
  if (shared3DLens) {
    const yawRad = ((shared3DLens.yaw ?? 0) * Math.PI) / 180;
    const pitchRad = ((shared3DLens.pitch ?? 0) * Math.PI) / 180;
    panX += Math.tan(Math.max(-1.1, Math.min(1.1, yawRad))) * effFocal * 0.35;
    panY -= Math.tan(Math.max(-1.1, Math.min(1.1, pitchRad))) * effFocal * 0.35;
  }

  // Distant planes (z > 0) shift in canvas space along with camera pan so they appear to move slower in the camera frame;
  // foreground planes (z < 0) shift opposite to camera pan so they appear to move faster.
  const shiftX = panX * parallaxFactor;
  const shiftY = panY * parallaxFactor;

  if (Math.abs(depthScale - 1) < 1e-6 && Math.abs(shiftX) < 1e-4 && Math.abs(shiftY) < 1e-4) {
    return IDENTITY_AFFINE;
  }

  const tx = baseCenterX + shiftX - depthScale * baseCenterX;
  const ty = baseCenterY + shiftY - depthScale * baseCenterY;
  return {
    a: depthScale,
    b: 0,
    c: 0,
    d: depthScale,
    tx,
    ty,
    isIdentity: false,
  };
}

/**
 * Computes Gaussian blur radius (in canvas pixels) for a layer at `layerZ` under the camera DOF settings.
 * Returns `0` when blur is disabled or smaller than the perceptibility threshold `0.35 px`.
 */
export function computeDepthBlurRadius(
  layerZ: number,
  dof: CameraMultiplaneDofMeta | undefined | null,
  focusDistanceOverride?: number
): number {
  if (!dof || !dof.enabled) return 0;
  const focusZ = typeof focusDistanceOverride === 'number' && Number.isFinite(focusDistanceOverride)
    ? focusDistanceOverride
    : dof.focusDistance;
  const range = Math.max(0, Number.isFinite(dof.focusRange) ? (dof.focusRange ?? 0) : 0);
  const strength = Math.max(0, Number.isFinite(dof.blurStrength) ? dof.blurStrength : 0);
  const maxR = Math.max(1, Math.min(32, Number.isFinite(dof.maxBlurRadius) ? (dof.maxBlurRadius ?? 24) : 24));
  if (strength <= 0) return 0;
  const dist = Math.max(0, Math.abs(layerZ - focusZ) - range);
  if (dist <= 0) return 0;
  const radius = Math.min(maxR, (dist / 100) * strength);
  if (radius < 0.35) return 0;
  return Math.round(radius * 100) / 100;
}

/**
 * Checks whether the camera framing box corners extend past a transformed layer's canvas bounds.
 * Returns recommended extra pixels to paint on each side.
 */
export function computeMultiplaneEdgeExposure(
  layerBounds: { x: number; y: number; width: number; height: number },
  layerTransform: Affine2D,
  cameraFrame: EvaluatedCameraFrame
): MultiplaneEdgeExposure {
  const lx0 = layerBounds.x;
  const ly0 = layerBounds.y;
  const lx1 = layerBounds.x + layerBounds.width;
  const ly1 = layerBounds.y + layerBounds.height;

  const corners = [
    applyAffinePoint(layerTransform, lx0, ly0),
    applyAffinePoint(layerTransform, lx1, ly0),
    applyAffinePoint(layerTransform, lx1, ly1),
    applyAffinePoint(layerTransform, lx0, ly1),
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }

  let padLeft = 0;
  let padRight = 0;
  let padTop = 0;
  let padBottom = 0;
  const scaleEst = Math.max(0.1, Math.hypot(layerTransform.a, layerTransform.b) || 1);

  for (const cc of cameraFrame.corners) {
    if (cc.x < minX) padLeft = Math.max(padLeft, (minX - cc.x) / scaleEst);
    if (cc.x > maxX) padRight = Math.max(padRight, (cc.x - maxX) / scaleEst);
    if (cc.y < minY) padTop = Math.max(padTop, (minY - cc.y) / scaleEst);
    if (cc.y > maxY) padBottom = Math.max(padBottom, (cc.y - maxY) / scaleEst);
  }

  padLeft = Math.ceil(padLeft);
  padRight = Math.ceil(padRight);
  padTop = Math.ceil(padTop);
  padBottom = Math.ceil(padBottom);

  return {
    exposed: padLeft > 0 || padRight > 0 || padTop > 0 || padBottom > 0,
    padLeft,
    padRight,
    padTop,
    padBottom,
  };
}

/**
 * Helper to compose a multiplane transform on top of a layer's existing world keyframe transform.
 */
export function composeMultiplaneTransform(worldTransform: Affine2D, multiplane: Affine2D): Affine2D {
  return multiplyAffine(multiplane, worldTransform);
}
