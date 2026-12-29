import type { EvaluatedCameraFrame, TransformKeyframe } from '@atelier/shared';

export type CameraControlMode = 'all' | 'move' | 'scale' | 'rotate';
export type CameraAxisLock = 'none' | 'x' | 'y';
type Point = { x: number; y: number };
type Transform = EvaluatedCameraFrame['transform'];

export interface CameraOverlayLayout {
  screenWidth: number;
  screenHeight: number;
  isCompactBox: boolean;
  rotateDistance: number;
  badgePlacement: 'top' | 'bottom';
  cornerHitRadius: number;
  rotateHitRadius: number;
  centerHitRadius: number;
  showMoveHandle: boolean;
  showScaleHandles: boolean;
  showRotateHandle: boolean;
  pathNodesInteractive: boolean;
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const angle = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x);
const wrap = (r: number) => Math.atan2(Math.sin(r), Math.cos(r));

export function computeCameraOverlayLayout({ screenCorners, isTouchOrCompact, mode, isDragging }: {
  screenCorners: ReadonlyArray<Point>;
  isTouchOrCompact: boolean;
  mode: CameraControlMode;
  isDragging: boolean;
}): CameraOverlayLayout {
  const [a, b, , d] = screenCorners;
  const screenWidth = distance(a, b);
  const screenHeight = distance(a, d);
  const isCompactBox = Math.min(screenWidth, screenHeight) < 110;
  const largeTargets = isTouchOrCompact || isCompactBox;
  return {
    screenWidth, screenHeight, isCompactBox,
    rotateDistance: largeTargets ? 44 : 30,
    badgePlacement: isCompactBox ? 'bottom' : 'top',
    cornerHitRadius: largeTargets ? 20 : 12,
    rotateHitRadius: largeTargets ? 22 : 13,
    centerHitRadius: largeTargets ? 20 : 14,
    showMoveHandle: mode === 'all' || mode === 'move',
    showScaleHandles: mode === 'all' || mode === 'scale',
    showRotateHandle: mode === 'all' || mode === 'rotate',
    pathNodesInteractive: !isDragging && !(isCompactBox && mode !== 'all'),
  };
}

interface GestureBase {
  startTransform: Transform;
  axisLock: CameraAxisLock;
  minScale: number;
  maxScale: number;
}

function pan(dx: number, dy: number, lock: CameraAxisLock, tr: Transform, shift = false) {
  if (lock === 'x') dy = 0;
  else if (lock === 'y') dx = 0;
  else if (shift) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  }
  return { ...tr, x: tr.x + dx, y: tr.y + dy };
}

function zoom(base: GestureBase, start: number, current: number) {
  const factor = start > 0 ? current / start : 1;
  const scale = Math.max(base.minScale, Math.min(base.maxScale, base.startTransform.scaleX * factor));
  return { scaleX: scale, scaleY: scale };
}

export function applyCameraDragDelta(kind: Exclude<CameraControlMode, 'all'>, params: GestureBase & {
  start: Point;
  cur: Point;
  center: Point;
  startDist: number;
  startAngle: number;
  shiftKey: boolean;
}): Transform {
  const { startTransform: tr, start, cur, center, shiftKey } = params;
  if (kind === 'move') return pan(cur.x - start.x, cur.y - start.y, params.axisLock, tr, shiftKey);
  if (kind === 'scale') return { ...tr, ...zoom(params, params.startDist, distance(center, cur)) };
  const rotation = tr.rotation + wrap(angle(center, cur) - params.startAngle);
  const step = Math.PI / 12;
  return { ...tr, rotation: shiftKey ? Math.round(rotation / step) * step : rotation };
}

export function applyTwoFingerCameraGesture(params: GestureBase & {
  startP1: Point;
  startP2: Point;
  curP1: Point;
  curP2: Point;
  screenToCanvasDelta: (dx: number, dy: number) => Point;
}): Transform {
  const { startTransform: tr, startP1: a, startP2: b, curP1: c, curP2: d } = params;
  const delta = params.screenToCanvasDelta((c.x + d.x - a.x - b.x) / 2, (c.y + d.y - a.y - b.y) / 2);
  const moved = pan(delta.x, delta.y, params.axisLock, tr);
  const initial = distance(a, b);
  const current = distance(c, d);
  if (!initial) return moved;
  const twist = current ? wrap(angle(c, d) - angle(a, b)) : 0;
  return {
    ...moved, ...zoom(params, initial, current),
    rotation: tr.rotation + (Math.abs(twist) < 0.04 ? 0 : twist),
  };
}

export function findAdjacentCameraKeyframe(
  keyframes: ReadonlyArray<TransformKeyframe> | undefined | null, currentFrame: number, direction: -1 | 1,
): number | null {
  const current = Math.round(currentFrame);
  let nearest: number | null = null;
  for (const { frame } of keyframes ?? []) {
    if ((frame - current) * direction > 0 && (nearest === null || (frame - nearest) * direction < 0)) {
      nearest = frame;
    }
  }
  return nearest;
}
