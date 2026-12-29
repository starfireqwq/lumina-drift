import { CANVAS_MAX_DIMENSION } from '../types/canvas';
import {
  Affine2D,
  EvaluatedTransform,
  IDENTITY_AFFINE,
  TransformKeyframe,
  applyAffinePoint,
  evaluateTransformKeyframes,
  invertAffine,
  multiplyAffine,
  transformToAffineMatrix,
} from './keyframes';

/**
 * 2D Camera framing box metadata stored on a special group layer (`layerType === 'group'` + `meta.camera`).
 * Keyframes live on the same layer's `meta.keyframes`, so multiplayer sync, undo, and layer ACL work natively.
 */
export interface CameraMultiplaneDofMeta {
  enabled: boolean;
  /** Default focus depth when no camera focusDistance keyframe exists */
  focusDistance: number;
  /** Depth band around focusDistance that stays completely sharp (in Z units) */
  focusRange?: number;
  /** Blur radius per 100 Z units out of focus */
  blurStrength: number;
  /** Hard clamp on Gaussian blur radius in canvas px (default 24, max 32) */
  maxBlurRadius?: number;
}

export interface CameraMultiplaneMeta {
  enabled?: boolean;
  /** Virtual focal distance (default 1000). Smaller = stronger parallax. */
  focalLength?: number;
  /** When enabled, parallax reads P1's shared 3D camera lens */
  followShared3DCamera?: boolean;
  /** Optional depth-of-field blur settings */
  dof?: CameraMultiplaneDofMeta;
  /** Optional mobile preview half-resolution toggle */
  mobileLowResPreview?: boolean;
}

export interface CameraFrameMeta {
  /** Base output width in canvas pixels */
  width: number;
  /** Base output height in canvas pixels */
  height: number;
  /** Show action-safe (90%) and title-safe (80%) inner guides */
  showSafeArea?: boolean;
  /** Optional multiplane parallax & DOF settings (omitted in legacy files) */
  multiplane?: CameraMultiplaneMeta;
}

export interface CameraLikeLayer {
  id: string;
  layerType: string;
  isVisible: boolean;
  meta?: {
    camera?: CameraFrameMeta;
    keyframes?: TransformKeyframe[];
  } | null;
}

export interface EvaluatedCameraFrame {
  /** Base output width in pixels */
  width: number;
  /** Base output height in pixels */
  height: number;
  /** Evaluated transform of the camera frame around the canvas center */
  transform: EvaluatedTransform;
  /** Affine matrix mapping base centered camera rect coordinates -> canvas coordinates */
  cameraToCanvas: Affine2D;
  /** Center point of the camera frame in canvas coordinates */
  centerX: number;
  centerY: number;
  /** Effective half-extents along camera local axes */
  halfWidth: number;
  halfHeight: number;
  /** Rotation in radians */
  rotation: number;
  /** Effective scale (>0; <1 zooms in, >1 zooms out) */
  scaleX: number;
  scaleY: number;
  /** Four corners in canvas coordinates: top-left, top-right, bottom-right, bottom-left */
  corners: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];
  showSafeArea: boolean;
}

export interface CameraMotionSample {
  frame: number;
  x: number;
  y: number;
  isKey: boolean;
}

export interface CameraPreviewViewport {
  zoom: number;
  panX: number;
  panY: number;
  rotation: number;
  mirrorX: false;
  /** Screen-space framing rectangle centered in the viewport */
  frameRect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export const MIN_CAMERA_DIM = 8;
export const MAX_CAMERA_DIM = CANVAS_MAX_DIMENSION;
export const CAMERA_MIN_SCALE = 0.05;
export const CAMERA_MAX_SCALE = 8;
export const CAMERA_ACTION_SAFE_RATIO = 0.9;
export const CAMERA_TITLE_SAFE_RATIO = 0.8;

export function isCameraLayer(layer: CameraLikeLayer | null | undefined): boolean {
  return Boolean(layer && layer.layerType === 'group' && layer.meta?.camera);
}

export function normalizeCameraMeta(
  meta: Partial<CameraFrameMeta> | null | undefined,
  canvasWidth: number,
  canvasHeight: number
): CameraFrameMeta {
  const safeCanvasW = Math.max(MIN_CAMERA_DIM, Math.round(canvasWidth) || 1280);
  const safeCanvasH = Math.max(MIN_CAMERA_DIM, Math.round(canvasHeight) || 720);
  const defaultW = Math.max(MIN_CAMERA_DIM, Math.round(safeCanvasW * 0.85));
  const defaultH = Math.max(MIN_CAMERA_DIM, Math.round(safeCanvasH * 0.85));
  const rawW = Number(meta?.width);
  const rawH = Number(meta?.height);
  const width = Number.isFinite(rawW) && rawW > 0
    ? Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, Math.round(rawW)))
    : Math.min(MAX_CAMERA_DIM, defaultW);
  const height = Number.isFinite(rawH) && rawH > 0
    ? Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, Math.round(rawH)))
    : Math.min(MAX_CAMERA_DIM, defaultH);
  const rawMp = meta?.multiplane;
  let multiplane: CameraMultiplaneMeta | undefined;
  if (rawMp && typeof rawMp === 'object') {
    const fl = Number(rawMp.focalLength);
    const focalLength = Number.isFinite(fl) ? Math.max(200, Math.min(8000, Math.round(fl))) : undefined;
    let dof: CameraMultiplaneDofMeta | undefined;
    if (rawMp.dof && typeof rawMp.dof === 'object') {
      const fd = Number(rawMp.dof.focusDistance);
      const fr = Number(rawMp.dof.focusRange);
      const bs = Number(rawMp.dof.blurStrength);
      const mb = Number(rawMp.dof.maxBlurRadius);
      dof = {
        enabled: Boolean(rawMp.dof.enabled),
        focusDistance: Number.isFinite(fd) ? Math.max(-1000, Math.min(4000, Math.round(fd))) : 0,
        ...(Number.isFinite(fr) ? { focusRange: Math.max(0, Math.min(2000, Math.round(fr))) } : {}),
        blurStrength: Number.isFinite(bs) ? Math.max(0, Math.min(20, Math.round(bs * 100) / 100)) : 2,
        ...(Number.isFinite(mb) ? { maxBlurRadius: Math.max(1, Math.min(32, Math.round(mb))) } : {}),
      };
    }
    multiplane = {
      ...(rawMp.enabled !== undefined ? { enabled: Boolean(rawMp.enabled) } : {}),
      ...(focalLength !== undefined ? { focalLength } : {}),
      ...(rawMp.followShared3DCamera !== undefined ? { followShared3DCamera: Boolean(rawMp.followShared3DCamera) } : {}),
      ...(dof ? { dof } : {}),
      ...(rawMp.mobileLowResPreview !== undefined ? { mobileLowResPreview: Boolean(rawMp.mobileLowResPreview) } : {}),
    };
  }
  return {
    width,
    height,
    showSafeArea: meta?.showSafeArea !== false,
    ...(multiplane ? { multiplane } : {}),
  };
}

/** Finds the first active camera layer (prefers visible camera layer if multiple exist). */
export function findCameraLayer<T extends CameraLikeLayer>(
  layers: ReadonlyArray<T>,
  opts?: { visibleOnly?: boolean }
): T | null {
  let fallback: T | null = null;
  for (const l of layers) {
    if (!isCameraLayer(l)) continue;
    if (l.isVisible) return l;
    if (!opts?.visibleOnly && !fallback) fallback = l;
  }
  return opts?.visibleOnly ? null : fallback;
}

/** Evaluates a camera frame's geometry in canvas coordinates at a given timeline frame. */
export function evaluateCameraFrame(
  meta: CameraFrameMeta,
  keyframes: ReadonlyArray<TransformKeyframe> | undefined | null,
  frame: number,
  canvasWidth: number,
  canvasHeight: number
): EvaluatedCameraFrame {
  const norm = normalizeCameraMeta(meta, canvasWidth, canvasHeight);
  const defaultPx = canvasWidth / 2;
  const defaultPy = canvasHeight / 2;
  const rawEval = evaluateTransformKeyframes(keyframes, frame, defaultPx, defaultPy);
  const scaleX = Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, Math.abs(rawEval.scaleX) || 1));
  const scaleY = Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, Math.abs(rawEval.scaleY) || 1));
  const transform: EvaluatedTransform = {
    ...rawEval,
    scaleX,
    scaleY,
    opacity: 1,
    active:
      rawEval.active ||
      rawEval.x !== 0 ||
      rawEval.y !== 0 ||
      scaleX !== 1 ||
      scaleY !== 1 ||
      rawEval.rotation !== 0,
  };
  const cameraToCanvas = transformToAffineMatrix(transform);
  const halfW = norm.width / 2;
  const halfH = norm.height / 2;
  const left = defaultPx - halfW;
  const right = defaultPx + halfW;
  const top = defaultPy - halfH;
  const bottom = defaultPy + halfH;
  const center = applyAffinePoint(cameraToCanvas, defaultPx, defaultPy);
  const corners: EvaluatedCameraFrame['corners'] = [
    applyAffinePoint(cameraToCanvas, left, top),
    applyAffinePoint(cameraToCanvas, right, top),
    applyAffinePoint(cameraToCanvas, right, bottom),
    applyAffinePoint(cameraToCanvas, left, bottom),
  ];

  return {
    width: norm.width,
    height: norm.height,
    transform,
    cameraToCanvas,
    centerX: center.x,
    centerY: center.y,
    halfWidth: halfW * scaleX,
    halfHeight: halfH * scaleY,
    rotation: transform.rotation,
    scaleX,
    scaleY,
    corners,
    showSafeArea: norm.showSafeArea !== false,
  };
}

/**
 * Computes the 2D Canvas affine transform mapping full canvas pixels into a camera-framed
 * output surface of size `outWidth x outHeight`.
 *
 * Pass `(m.a, m.b, m.c, m.d, m.tx, m.ty)` to `ctx.setTransform(...)` before `ctx.drawImage(sourceCanvas, 0, 0)`.
 */
export function computeCameraCanvasToOutputMatrix(
  evaluated: EvaluatedCameraFrame,
  canvasWidth: number,
  canvasHeight: number,
  outWidth = evaluated.width,
  outHeight = evaluated.height
): Affine2D {
  const invCam = invertAffine(evaluated.cameraToCanvas) ?? IDENTITY_AFFINE;
  const baseLeft = canvasWidth / 2 - evaluated.width / 2;
  const baseTop = canvasHeight / 2 - evaluated.height / 2;
  const shiftToOrigin: Affine2D = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    tx: -baseLeft,
    ty: -baseTop,
    isIdentity: baseLeft === 0 && baseTop === 0,
  };
  const sx = outWidth / Math.max(1, evaluated.width);
  const sy = outHeight / Math.max(1, evaluated.height);
  const scaleToOut: Affine2D = {
    a: sx,
    b: 0,
    c: 0,
    d: sy,
    tx: 0,
    ty: 0,
    isIdentity: Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6,
  };
  return multiplyAffine(scaleToOut, multiplyAffine(shiftToOrigin, invCam));
}

/**
 * Computes a CanvasViewport state so the camera frame sits upright and fitted inside the viewport
 * for real-time "Look Through Camera" playback preview.
 */
export function computeCameraPreviewViewport(
  evaluated: EvaluatedCameraFrame,
  canvasWidth: number,
  canvasHeight: number,
  viewWidth: number,
  viewHeight: number,
  padding = 28
): CameraPreviewViewport {
  const safeViewW = Math.max(64, viewWidth || 640);
  const safeViewH = Math.max(64, viewHeight || 480);
  const pad = Math.min(padding, safeViewW * 0.08, safeViewH * 0.08);
  const effW = Math.max(1, evaluated.width * evaluated.scaleX);
  const effH = Math.max(1, evaluated.height * evaluated.scaleY);
  const zoom = Math.max(
    0.05,
    Math.min(32, Math.min((safeViewW - pad * 2) / effW, (safeViewH - pad * 2) / effH))
  );
  const rotation = -evaluated.rotation;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const dx = evaluated.centerX - canvasWidth / 2;
  const dy = evaluated.centerY - canvasHeight / 2;
  const panX = safeViewW / 2 - zoom * (dx * cos - dy * sin);
  const panY = safeViewH / 2 - zoom * (dx * sin + dy * cos);

  const frameW = effW * zoom;
  const frameH = effH * zoom;
  return {
    zoom,
    panX,
    panY,
    rotation,
    mirrorX: false,
    frameRect: {
      x: (safeViewW - frameW) / 2,
      y: (safeViewH - frameH) / 2,
      width: frameW,
      height: frameH,
    },
  };
}

/** Samples the camera frame center path across its keyframe range for motion-path visualization. */
export function sampleCameraMotionPath(
  meta: CameraFrameMeta,
  keyframes: ReadonlyArray<TransformKeyframe> | undefined | null,
  canvasWidth: number,
  canvasHeight: number,
  maxSamples = 240
): CameraMotionSample[] {
  if (!keyframes || keyframes.length < 2) return [];
  const sorted = [...keyframes].sort((a, b) => a.frame - b.frame);
  const firstFrame = sorted[0].frame;
  const lastFrame = sorted[sorted.length - 1].frame;
  const span = Math.max(1, lastFrame - firstFrame);
  const step = Math.max(1, Math.ceil(span / Math.max(16, maxSamples)));
  const keySet = new Set(sorted.map((k) => Math.round(k.frame)));
  const frames = new Set<number>();
  for (let f = firstFrame; f <= lastFrame; f += step) frames.add(f);
  for (const k of sorted) frames.add(Math.round(k.frame));
  const ordered = [...frames].sort((a, b) => a - b);
  return ordered.map((frame) => {
    const ev = evaluateCameraFrame(meta, sorted, frame, canvasWidth, canvasHeight);
    return {
      frame,
      x: ev.centerX,
      y: ev.centerY,
      isKey: keySet.has(frame),
    };
  });
}

export type CameraMotionPresetId = 'zoomIn' | 'zoomOut' | 'pan' | 'shake';

export interface CameraMotionPresetOptions {
  preset: CameraMotionPresetId;
  startFrame: number;
  durationFrames: number;
  /** Peak pixel offset for `shake` preset (default 18px) */
  shakeAmplitude?: number;
  existingKeyframes?: ReadonlyArray<TransformKeyframe> | null;
  meta: CameraFrameMeta;
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * Generates 2..5 camera keyframes starting from `startFrame` for one-click motion presets
 * (Zoom In, Zoom Out, Horizontal Pan, Camera Shake), merging cleanly with existing keyframes.
 */
export function buildCameraMotionPresetKeyframes(opts: CameraMotionPresetOptions): TransformKeyframe[] {
  const start = Math.max(0, Math.round(opts.startFrame));
  const duration = Math.max(2, Math.min(600, Math.round(opts.durationFrames || 24)));
  const evaluated = evaluateCameraFrame(
    opts.meta,
    opts.existingKeyframes,
    start,
    opts.canvasWidth,
    opts.canvasHeight
  );
  const baseX = Math.round(evaluated.transform.x);
  const baseY = Math.round(evaluated.transform.y);
  const baseScale = Math.round(evaluated.scaleX * 1000) / 1000;
  const baseRot = evaluated.rotation;
  const pivotX = opts.canvasWidth / 2;
  const pivotY = opts.canvasHeight / 2;

  const makeKf = (
    frame: number,
    patch: Partial<TransformKeyframe>
  ): TransformKeyframe => ({
    frame: Math.max(0, Math.round(frame)),
    x: baseX,
    y: baseY,
    scaleX: baseScale,
    scaleY: baseScale,
    rotation: baseRot,
    pivotX,
    pivotY,
    opacity: 1,
    easing: 'cubicBezier',
    bezier: [0.37, 0, 0.63, 1],
    ...patch,
  });

  const generated: TransformKeyframe[] = [];
  if (opts.preset === 'zoomIn') {
    const endScale = Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, Math.round(baseScale * 0.72 * 1000) / 1000));
    generated.push(
      makeKf(start, { easing: 'cubicBezier', bezier: [0.37, 0, 0.63, 1] }),
      makeKf(start + duration, { scaleX: endScale, scaleY: endScale, easing: 'easeOut' })
    );
  } else if (opts.preset === 'zoomOut') {
    const endScale = Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, Math.round(baseScale * 1.35 * 1000) / 1000));
    generated.push(
      makeKf(start, { easing: 'cubicBezier', bezier: [0.16, 1, 0.3, 1] }),
      makeKf(start + duration, { scaleX: endScale, scaleY: endScale, easing: 'easeOut' })
    );
  } else if (opts.preset === 'pan') {
    const panDist = Math.max(40, Math.round(opts.meta.width * 0.25));
    generated.push(
      makeKf(start, { easing: 'cubicBezier', bezier: [0.37, 0, 0.63, 1] }),
      makeKf(start + duration, { x: baseX + panDist, easing: 'easeOut' })
    );
  } else {
    // Camera Shake: 5 keyframes with damped alternating offsets + slight roll returning to rest
    const amp = Math.max(2, Math.min(200, Math.round(opts.shakeAmplitude ?? 18)));
    const span = Math.max(4, duration);
    const f1 = start + Math.max(1, Math.round(span * 0.22));
    const f2 = start + Math.max(2, Math.round(span * 0.48));
    const f3 = start + Math.max(3, Math.round(span * 0.74));
    const f4 = start + Math.max(4, span);
    const deg = (d: number) => (d * Math.PI) / 180;
    generated.push(
      makeKf(start, { easing: 'linear', bezier: undefined }),
      makeKf(f1, {
        x: Math.round(baseX + amp),
        y: Math.round(baseY - amp * 0.65),
        rotation: baseRot + deg(1.5),
        easing: 'linear',
        bezier: undefined,
      }),
      makeKf(f2, {
        x: Math.round(baseX - amp * 0.85),
        y: Math.round(baseY + amp * 0.55),
        rotation: baseRot - deg(1.2),
        easing: 'linear',
        bezier: undefined,
      }),
      makeKf(f3, {
        x: Math.round(baseX + amp * 0.45),
        y: Math.round(baseY - amp * 0.35),
        rotation: baseRot + deg(0.6),
        easing: 'easeOut',
        bezier: undefined,
      }),
      makeKf(f4, {
        x: baseX,
        y: baseY,
        rotation: baseRot,
        easing: 'easeOut',
        bezier: undefined,
      })
    );
  }

  const byFrame = new Map<number, TransformKeyframe>();
  for (const k of opts.existingKeyframes ?? []) {
    byFrame.set(Math.round(k.frame), { ...k, frame: Math.round(k.frame) });
  }
  for (const k of generated) {
    byFrame.set(Math.round(k.frame), k);
  }
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame);
}
