/**
 * A3.3 Motion Blur & Afterimage Ghosting (動態模糊與殘影)
 * Shared configuration types, shutter-angle sampling, screen-space velocity estimation
 * (accounting for layer/group keyframes, skeleton rigs, deform animations, multiplane
 * parallax, and inverse camera movement), ghost frame planning, and export cost multiplier.
 */
import type { CameraFrameMeta } from './camera';
import { evaluateCameraFrame } from './camera';
import type { DeformAnimMeta } from './deform-keyframes';
import { evaluateDeformKeyframeAt } from './deform-keyframes';
import {
  type Affine2D,
  IDENTITY_AFFINE,
  type TransformKeyframe,
  applyAffinePoint,
  evaluateTransformKeyframes,
  multiplyAffine,
  transformToAffineMatrix,
} from './keyframes';
import {
  composeMultiplaneTransform,
  computeMultiplaneTransform,
  resolveLayerDepthZ,
} from './multiplane';
import type { SkeletonRigMeta } from './skeleton';
import { evaluateRigPoseAt } from './skeleton';

export type GhostFadeCurve = 'linear' | 'easeOut';
export type GhostTintMode = 'original' | 'tint';

export interface GhostingMeta {
  enabled: boolean;
  /** Number of trailing afterimage copies (1..12) */
  count: number;
  /** Frame step between consecutive ghosts (1..6) */
  interval: number;
  /** Starting opacity of the closest ghost (0.05..1) */
  opacity: number;
  fadeCurve: GhostFadeCurve;
  tintMode: GhostTintMode;
  /** Hex color used when tintMode === 'tint' */
  tintColor: string;
}

export interface MotionBlurMeta {
  enabled: boolean;
  /** Shutter angle in degrees (0..360, default 180) */
  shutterAngle: number;
  /** Shutter phase offset in degrees (-180..180, default -shutterAngle/2 = centered) */
  shutterPhase?: number;
  /** Sample count during interactive canvas preview (2..8, default 4) */
  previewSamples: number;
  /** Sample count during final video/GIF/sequence export (8..32, default 16) */
  exportSamples: number;
  /** Optional trailing afterimage ghosting effect (rendered in both preview and export) */
  ghosting?: GhostingMeta;
}

export interface EvaluatedMotionBlur {
  active: boolean;
  /** Screen-space motion vector (canvas pixels across shutter exposure) */
  vx: number;
  vy: number;
  /** Angular delta across shutter exposure in radians */
  angularDelta: number;
  /** Center pivot in canvas pixels */
  pivotX: number;
  pivotY: number;
  samples: number;
}

export interface GhostFrameSpec {
  frame: number;
  step: number;
  opacity: number;
  tintColor?: number;
}

export interface MotionBlurLikeLayer {
  id: string;
  parentId?: string | null;
  layerType: string;
  isVisible: boolean;
  opacity?: number;
  meta?: {
    keyframes?: TransformKeyframe[];
    depth?: { z?: number };
    deformAnim?: DeformAnimMeta | null;
    rig?: SkeletonRigMeta | null;
    camera?: CameraFrameMeta;
    motionBlur?: MotionBlurMeta | null;
  } | null;
}

export interface MotionBlurExportEstimate {
  /** Estimated render time multiplier compared to baseline (e.g. 1.0, 4.5, 16.0) */
  multiplier: number;
  movingFrames: number;
  totalFrames: number;
  activeSamples: number;
  hasGhosting: boolean;
}

export const DEFAULT_GHOSTING_META: GhostingMeta = {
  enabled: false,
  count: 3,
  interval: 2,
  opacity: 0.45,
  fadeCurve: 'easeOut',
  tintMode: 'tint',
  tintColor: '#38bdf8',
};

export const DEFAULT_MOTION_BLUR_META: MotionBlurMeta = {
  enabled: false,
  shutterAngle: 180,
  previewSamples: 4,
  exportSamples: 16,
  ghosting: { ...DEFAULT_GHOSTING_META },
};

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

const finite = (v: number | undefined | null, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export function normalizeMotionBlurMeta(raw: MotionBlurMeta | null | undefined): MotionBlurMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw.ghosting;
  const shutterAngle = clamp(Math.round(finite(raw.shutterAngle, 180)), 0, 360);
  return {
    enabled: Boolean(raw.enabled),
    shutterAngle,
    ...(typeof raw.shutterPhase === 'number' && Number.isFinite(raw.shutterPhase)
      ? { shutterPhase: clamp(Math.round(raw.shutterPhase), -180, 180) }
      : {}),
    previewSamples: clamp(Math.round(finite(raw.previewSamples, 4)), 2, 8),
    exportSamples: clamp(Math.round(finite(raw.exportSamples, 16)), 8, 32),
    ...(g
      ? {
          ghosting: {
            enabled: Boolean(g.enabled),
            count: clamp(Math.round(finite(g.count, 3)), 1, 12),
            interval: clamp(Math.round(finite(g.interval, 2)), 1, 6),
            opacity: clamp(finite(g.opacity, 0.45), 0.05, 1),
            fadeCurve: g.fadeCurve === 'linear' ? 'linear' : 'easeOut',
            tintMode: g.tintMode === 'original' ? 'original' : 'tint',
            tintColor: typeof g.tintColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(g.tintColor) ? g.tintColor : '#38bdf8',
          },
        }
      : {}),
  };
}

/**
 * Resolves the effective motion blur settings for a layer by walking:
 * own `meta.motionBlur` -> nearest ancestor group -> active camera layer.
 */
export function resolveEffectiveMotionBlurMeta<T extends MotionBlurLikeLayer>(
  layer: T | null | undefined,
  byId: ReadonlyMap<string, T>,
  cameraLayer?: T | null
): MotionBlurMeta | null {
  if (!layer) return null;
  let cur: T | undefined = layer;
  for (let depth = 0; cur && depth < 32; depth++) {
    const mb = cur.meta?.motionBlur;
    if (mb && (mb.enabled || mb.ghosting?.enabled)) return mb;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  const camMb = cameraLayer?.meta?.motionBlur;
  if (camMb && (camMb.enabled || camMb.ghosting?.enabled)) return camMb;
  return null;
}

/**
 * Computes evenly distributed sub-frame time offsets across the shutter exposure interval.
 */
export function computeShutterOffsets(
  shutterAngle: number,
  samples: number,
  shutterPhase?: number
): number[] {
  const angle = clamp(finite(shutterAngle, 0), 0, 360);
  const count = Math.max(1, Math.round(finite(samples, 1)));
  if (angle <= 0 || count <= 1) return [0];
  const duration = angle / 360;
  const phaseDeg = typeof shutterPhase === 'number' && Number.isFinite(shutterPhase)
    ? clamp(shutterPhase, -180, 180)
    : -angle * 0.5;
  const start = phaseDeg / 360;
  const out: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = start + ((i + 0.5) / count) * duration;
  }
  return out;
}

/**
 * Computes the representative screen-space position & rotation of a layer at `frame`,
 * incorporating layer/group keyframes, skeleton rig binding, deform keyframes, multiplane
 * parallax, and inverse camera framing movement.
 */
export function sampleLayerPoseAtFrame<T extends MotionBlurLikeLayer>(
  layer: T,
  byId: ReadonlyMap<string, T>,
  frame: number,
  canvasWidth: number,
  canvasHeight: number,
  cameraLayer?: T | null
): { x: number; y: number; angle: number } {
  const defaultPx = canvasWidth * 0.5;
  const defaultPy = canvasHeight * 0.5;

  // Build world affine from root -> layer
  const chain: T[] = [];
  let cur: T | undefined = layer;
  for (let depth = 0; cur && depth < 32; depth++) {
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }

  let world = IDENTITY_AFFINE;
  let rigOffsetX = 0;
  let rigOffsetY = 0;
  let rigAngle = 0;

  for (const node of chain) {
    const kfs = node.meta?.keyframes;
    if (kfs && kfs.length > 0) {
      const ev = evaluateTransformKeyframes(kfs, frame, defaultPx, defaultPy);
      world = multiplyAffine(world, transformToAffineMatrix(ev));
    }
    const rig = node.meta?.rig;
    if (rig?.enabled && rig.bindings?.length) {
      const binding = rig.bindings.find((b) => chain.some((c) => c.id === b.layerId));
      if (binding) {
        const pose = evaluateRigPoseAt(rig, frame);
        if (binding.mode === 'rigid' && binding.boneId) {
          const bw = pose.pose.get(binding.boneId);
          if (bw) {
            world = multiplyAffine(world, bw.deltaMatrix);
          }
        } else if (binding.mode === 'skinned') {
          let sx = 0;
          let sy = 0;
          let sa = 0;
          let n = 0;
          for (const b of rig.bones) {
            const r = pose.rest.get(b.id);
            const p = pose.pose.get(b.id);
            if (!r || !p) continue;
            sx += (p.tailX - r.tailX + p.headX - r.headX) * 0.5;
            sy += (p.tailY - r.tailY + p.headY - r.headY) * 0.5;
            sa += p.angleDelta;
            n++;
          }
          if (n > 0) {
            rigOffsetX += sx / n;
            rigOffsetY += sy / n;
            rigAngle += sa / n;
          }
        }
      }
    }
  }

  // Multiplane parallax contribution
  const evaluatedCam = cameraLayer?.meta?.camera
    ? evaluateCameraFrame(cameraLayer.meta.camera, cameraLayer.meta.keyframes, frame, canvasWidth, canvasHeight)
    : null;
  const worldZ = resolveLayerDepthZ(layer, byId, frame);
  if (worldZ !== 0 || cameraLayer?.meta?.camera?.multiplane?.enabled) {
    const mp = computeMultiplaneTransform(
      worldZ,
      evaluatedCam,
      canvasWidth,
      canvasHeight,
      cameraLayer?.meta?.camera?.multiplane?.focalLength
    );
    world = composeMultiplaneTransform(world, mp);
  }

  // Deform keyframe average displacement contribution
  let defDx = 0;
  let defDy = 0;
  const dm = layer.meta?.deformAnim;
  if (dm?.enabled && dm.keyframes?.length) {
    const ev = evaluateDeformKeyframeAt(dm, frame);
    if (ev.active) {
      if (dm.mode === 'puppet') {
        const vals = Object.values(ev.pins);
        if (vals.length > 0) {
          for (const p of vals) {
            defDx += p.dx;
            defDy += p.dy;
          }
          defDx /= vals.length;
          defDy /= vals.length;
        }
      } else if (ev.gridDeltas.length >= 2) {
        const count = Math.floor(ev.gridDeltas.length / 2);
        for (let i = 0; i < count; i++) {
          defDx += ev.gridDeltas[i * 2];
          defDy += ev.gridDeltas[i * 2 + 1];
        }
        defDx /= count;
        defDy /= count;
      }
    }
  }

  // Base sample point: deform bounds center if present, else canvas center
  const basePtX = dm?.bounds ? dm.bounds.minX + dm.bounds.width * 0.5 : defaultPx;
  const basePtY = dm?.bounds ? dm.bounds.minY + dm.bounds.height * 0.5 : defaultPy;
  const transformed = applyAffinePoint(world, basePtX + defDx, basePtY + defDy);
  let x = transformed.x + rigOffsetX;
  let y = transformed.y + rigOffsetY;
  let angle = Math.atan2(world.b, world.a) + rigAngle;

  // Inverse camera framing contribution (if camera moves right, stationary artwork streaks left!)
  if (evaluatedCam) {
    const cx = evaluatedCam.centerX - defaultPx;
    const cy = evaluatedCam.centerY - defaultPy;
    x -= cx * evaluatedCam.scaleX;
    y -= cy * evaluatedCam.scaleY;
    angle -= evaluatedCam.rotation;
  }

  return { x, y, angle };
}

/**
 * Computes screen-space motion blur parameters for `layer` at `frame`.
 * Returns `active: false` when stationary so still frames stay pixel-identical.
 */
export function computeLayerMotionVector<T extends MotionBlurLikeLayer>(
  layer: T,
  byId: ReadonlyMap<string, T>,
  frame: number,
  canvasWidth: number,
  canvasHeight: number,
  cameraLayer?: T | null,
  options?: { exporting?: boolean; overrideSamples?: number }
): EvaluatedMotionBlur {
  const mb = resolveEffectiveMotionBlurMeta(layer, byId, cameraLayer);
  const pivotX = layer.meta?.deformAnim?.bounds
    ? layer.meta.deformAnim.bounds.minX + layer.meta.deformAnim.bounds.width * 0.5
    : canvasWidth * 0.5;
  const pivotY = layer.meta?.deformAnim?.bounds
    ? layer.meta.deformAnim.bounds.minY + layer.meta.deformAnim.bounds.height * 0.5
    : canvasHeight * 0.5;

  if (!mb || !mb.enabled || mb.shutterAngle <= 0) {
    return { active: false, vx: 0, vy: 0, angularDelta: 0, pivotX, pivotY, samples: 1 };
  }

  const eps = 0.05;
  const t0 = Math.max(0, frame - eps);
  const t1 = frame + eps;
  const dt = Math.max(1e-4, t1 - t0);
  const p0 = sampleLayerPoseAtFrame(layer, byId, t0, canvasWidth, canvasHeight, cameraLayer);
  const p1 = sampleLayerPoseAtFrame(layer, byId, t1, canvasWidth, canvasHeight, cameraLayer);

  const shutterDuration = clamp(mb.shutterAngle, 0, 360) / 360;
  const scale = shutterDuration / dt;
  const vx = (p1.x - p0.x) * scale;
  const vy = (p1.y - p0.y) * scale;
  let dAng = p1.angle - p0.angle;
  while (dAng > Math.PI) dAng -= Math.PI * 2;
  while (dAng < -Math.PI) dAng += Math.PI * 2;
  const angularDelta = dAng * scale;

  const speed = Math.hypot(vx, vy);
  if (speed < 0.05 && Math.abs(angularDelta) < 0.0005) {
    return { active: false, vx: 0, vy: 0, angularDelta: 0, pivotX, pivotY, samples: 1 };
  }

  const samples = options?.overrideSamples
    ? clamp(Math.round(options.overrideSamples), 2, 32)
    : options?.exporting
      ? clamp(Math.round(mb.exportSamples), 8, 32)
      : clamp(Math.round(mb.previewSamples), 2, 8);

  return {
    active: true,
    vx,
    vy,
    angularDelta,
    pivotX: (p0.x + p1.x) * 0.5,
    pivotY: (p0.y + p1.y) * 0.5,
    samples,
  };
}

/**
 * Generates trailing ghost frame specifications for a layer with ghosting enabled.
 */
export function resolveGhostFrames(
  mb: MotionBlurMeta | null | undefined,
  currentFrame: number
): GhostFrameSpec[] {
  const g = mb?.ghosting;
  if (!g || !g.enabled || g.count <= 0) return [];
  const interval = Math.max(1, Math.round(finite(g.interval, 2)));
  const count = clamp(Math.round(finite(g.count, 3)), 1, 12);
  const startOpacity = clamp(finite(g.opacity, 0.45), 0.05, 1);
  const tintNum = g.tintMode === 'tint'
    ? parseInt((g.tintColor || '#38bdf8').replace('#', ''), 16) || 0x38bdf8
    : undefined;

  const out: GhostFrameSpec[] = [];
  for (let step = 1; step <= count; step++) {
    const f = currentFrame - step * interval;
    if (f < 0) break;
    const norm = 1 - step / (count + 1);
    const fade = g.fadeCurve === 'easeOut' ? Math.pow(norm, 1.8) : norm;
    const opacity = clamp(startOpacity * fade, 0.01, 1);
    out.push({
      frame: f,
      step,
      opacity,
      ...(tintNum !== undefined ? { tintColor: tintNum } : {}),
    });
  }
  return out;
}

/**
 * Estimates how much slower video/GIF export will be due to motion blur subframe accumulation
 * and trailing ghost copies across `[startFrame, endFrame]`.
 */
export function estimateMotionBlurExportMultiplier<T extends MotionBlurLikeLayer>(
  layers: ReadonlyArray<T>,
  startFrame: number,
  endFrame: number,
  canvasWidth: number,
  canvasHeight: number,
  overrideSamples?: number
): MotionBlurExportEstimate {
  const start = Math.max(0, Math.round(startFrame));
  const end = Math.max(start, Math.round(endFrame));
  const totalFrames = end - start + 1;

  const byId = new Map<string, T>();
  for (const l of layers) byId.set(l.id, l);
  const cameraLayer = layers.find((l) => l.isVisible && l.meta?.camera) ?? null;

  let anyEnabled = false;
  let hasGhosting = false;
  let maxSamples = 1;
  const eligible: T[] = [];
  for (const l of layers) {
    if (!l.isVisible || l.layerType === 'group' || l.layerType === 'adjustment' || l.layerType === 'mask') continue;
    const mb = resolveEffectiveMotionBlurMeta(l, byId, cameraLayer);
    if (mb?.enabled && mb.shutterAngle > 0) {
      anyEnabled = true;
      eligible.push(l);
      maxSamples = Math.max(maxSamples, overrideSamples ?? mb.exportSamples);
    }
    if (mb?.ghosting?.enabled && mb.ghosting.count > 0) {
      hasGhosting = true;
    }
  }

  if (!anyEnabled && !hasGhosting) {
    return { multiplier: 1, movingFrames: 0, totalFrames, activeSamples: 1, hasGhosting: false };
  }

  let movingFrames = 0;
  let workUnits = 0;
  for (let f = start; f <= end; f++) {
    let frameMax = 1;
    let frameMoving = false;
    for (const l of eligible) {
      const ev = computeLayerMotionVector(l, byId, f, canvasWidth, canvasHeight, cameraLayer, {
        exporting: true,
        overrideSamples,
      });
      if (ev.active) {
        frameMoving = true;
        if (ev.samples > frameMax) frameMax = ev.samples;
      }
    }
    if (frameMoving) movingFrames++;
    workUnits += frameMax + (hasGhosting ? 0.35 : 0);
  }

  const multiplier = Math.round((workUnits / Math.max(1, totalFrames)) * 10) / 10;
  return {
    multiplier: Math.max(1, multiplier),
    movingFrames,
    totalFrames,
    activeSamples: anyEnabled ? maxSamples : 1,
    hasGhosting,
  };
}
