import type { Point2D } from './ruler-math';
import { clampLensFov, isCurvedProjection, isLensProjection, LENS_MAX_FOV, lensForward, lensInverse, lensScale, lensShowsBehind, type LensProjection } from './lens-projection';

/**
 * Camera ("wide-angle") perspective. Instead of placing vanishing points by hand, the user sets
 * a virtual camera (field of view, yaw of the box, pitch, roll and principal point) and the three
 * orthogonal vanishing points follow. Wide lenses can use a curved projection (Panini keeps
 * verticals straight, fisheye bends everything) so very wide angles stay usable.
 *
 * Coordinate systems:
 * - world: x right, y up, z forward. The drawn box has edges along a1 (width), a2 (depth), a3 (up).
 * - camera: x right, y DOWN (screen), z forward. Projections map camera directions to image
 *   offsets from `center`, measured in canvas pixels.
 */
export type CameraProjection = LensProjection;

export interface CameraPerspectiveConfig {
  /** Principal point (optical centre) in canvas pixels. */
  center: Point2D;
  /** Width in canvas pixels that the horizontal field of view spans. */
  frameWidth: number;
  /** Horizontal field of view, degrees. */
  fov: number;
  /** Rotation of the box around the vertical axis, degrees. 0 = facing the camera (1-point). */
  yaw: number;
  /** Camera tilt, degrees. Positive looks up (verticals converge upwards). */
  pitch: number;
  /** Camera roll, degrees. Positive tilts the horizon counter-clockwise. */
  roll: number;
  projection?: CameraProjection;
}

export const CAMERA_FOV_MIN = 20;
export const CAMERA_FOV_MAX = 170;
/** Widest field of view the camera ruler allows for a projection (curved ones go past 170°). */
export function cameraFovMax(projection: CameraProjection | undefined): number {
  return Math.min(300, LENS_MAX_FOV[projection ?? 'rectilinear'] ?? CAMERA_FOV_MAX);
}
export const CAMERA_YAW_LIMIT = 90;
export const CAMERA_PITCH_LIMIT = 80;
export const CAMERA_ROLL_LIMIT = 45;
/** Lens presets in millimetres (36 mm wide full-frame sensor). */
export const CAMERA_LENS_PRESETS_MM = [14, 24, 35, 50, 85] as const;

export function lensToFov(mm: number): number {
  return (2 * Math.atan(18 / Math.max(1, mm)) * 180) / Math.PI;
}

export function fovToLens(fov: number): number {
  return 18 / Math.tan((clampNum(fov, 1, 179) * Math.PI) / 360);
}

function clampNum(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}
const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const DEG = Math.PI / 180;

export function createDefaultCameraConfig(width: number, height: number): CameraPerspectiveConfig {
  return {
    center: { x: Math.round(width / 2), y: Math.round(height / 2) },
    frameWidth: Math.max(1, Math.round(width)),
    fov: Math.round(lensToFov(24) * 10) / 10,
    yaw: 30,
    pitch: 0,
    roll: 0,
    projection: 'rectilinear',
  };
}

/** Clamps and repairs a camera config (used for files, network and UI input). */
export function normalizeCameraConfig(input: unknown, fallback?: CameraPerspectiveConfig): CameraPerspectiveConfig | null {
  if (!input || typeof input !== 'object') return fallback ? { ...fallback, center: { ...fallback.center } } : null;
  const c = input as Record<string, unknown>;
  const base = fallback ?? createDefaultCameraConfig(2048, 2048);
  const center = c.center && typeof c.center === 'object' ? (c.center as Record<string, unknown>) : {};
  const projection: CameraProjection = isLensProjection(c.projection) ? c.projection : 'rectilinear';
  return {
    center: {
      x: clampNum(finite(center.x, base.center.x), -1e6, 1e6),
      y: clampNum(finite(center.y, base.center.y), -1e6, 1e6),
    },
    frameWidth: clampNum(finite(c.frameWidth, base.frameWidth), 16, 200000),
    fov: clampNum(finite(c.fov, base.fov), CAMERA_FOV_MIN, cameraFovMax(projection)),
    yaw: clampNum(finite(c.yaw, base.yaw), -CAMERA_YAW_LIMIT, CAMERA_YAW_LIMIT),
    pitch: clampNum(finite(c.pitch, base.pitch), -CAMERA_PITCH_LIMIT, CAMERA_PITCH_LIMIT),
    roll: clampNum(finite(c.roll, base.roll), -CAMERA_ROLL_LIMIT, CAMERA_ROLL_LIMIT),
    projection,
  };
}

export type Vec3 = [number, number, number];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

/** The three box axes in world space. */
export function cameraBoxAxes(cam: CameraPerspectiveConfig): { label: 'VP1' | 'VP2' | 'VP3'; world: Vec3 }[] {
  const psi = cam.yaw * DEG;
  return [
    { label: 'VP1', world: [-Math.sin(psi), 0, Math.cos(psi)] }, // depth: centre at yaw 0
    { label: 'VP2', world: [Math.cos(psi), 0, Math.sin(psi)] }, // width
    { label: 'VP3', world: [0, 1, 0] }, // vertical
  ];
}

/** World direction → camera direction (y down). */
export function worldToCamera(cam: CameraPerspectiveConfig, w: Vec3): Vec3 {
  const t = cam.pitch * DEG;
  const r = cam.roll * DEG;
  const y1 = w[1] * Math.cos(t) - w[2] * Math.sin(t);
  const z1 = w[1] * Math.sin(t) + w[2] * Math.cos(t);
  const x2 = w[0] * Math.cos(r) - y1 * Math.sin(r);
  const y2 = w[0] * Math.sin(r) + y1 * Math.cos(r);
  return [x2, -y2, z1];
}

/** Camera direction (y down) → world direction. */
export function cameraToWorld(cam: CameraPerspectiveConfig, d: Vec3): Vec3 {
  const t = cam.pitch * DEG;
  const r = cam.roll * DEG;
  const x2 = d[0];
  const y2 = -d[1];
  const z1 = d[2];
  const x = x2 * Math.cos(r) + y2 * Math.sin(r);
  const y1 = -x2 * Math.sin(r) + y2 * Math.cos(r);
  const y = y1 * Math.cos(t) + z1 * Math.sin(t);
  const z = -y1 * Math.sin(t) + z1 * Math.cos(t);
  return [x, y, z];
}

function projectionScale(cam: CameraPerspectiveConfig): number {
  const p = cam.projection ?? 'rectilinear';
  return lensScale(p, clampLensFov(p, cam.fov), cam.frameWidth);
}

/** Camera direction → canvas point, or null when it has no image (behind the camera). */
export function projectCameraDirection(cam: CameraPerspectiveConfig, d: Vec3): Point2D | null {
  const k = projectionScale(cam);
  const uv = lensForward(cam.projection ?? 'rectilinear', d);
  if (!uv) return null;
  const u = k * uv[0];
  const v = k * uv[1];
  if (!Number.isFinite(u) || !Number.isFinite(v) || Math.abs(u) > 1e7 || Math.abs(v) > 1e7) return null;
  return { x: cam.center.x + u, y: cam.center.y + v };
}

/** Canvas point → unit camera direction (outside a projection's image: the nearest it can show). */
export function unprojectCanvasPoint(cam: CameraPerspectiveConfig, p: Point2D): Vec3 {
  const k = projectionScale(cam);
  const proj = cam.projection ?? 'rectilinear';
  const u = (p.x - cam.center.x) / k;
  const v = (p.y - cam.center.y) / k;
  const d = lensInverse(proj, u, v);
  if (d) return d;
  // Beyond the edge of a bounded projection: pull the point back inside along the same ray.
  for (let f = 0.98; f > 0.05; f *= 0.9) {
    const inside = lensInverse(proj, u * f, v * f);
    if (inside) return inside;
  }
  return [0, 0, 1];
}

export interface CameraVanishingPoint {
  label: 'VP1' | 'VP2' | 'VP3';
  /** Axis direction in camera space. */
  axis: Vec3;
  /** Finite image of the axis (front side), or null when it lies at infinity. */
  point: Point2D | null;
  /** Image of the opposite direction (curved projections can show both ends). */
  opposite: Point2D | null;
  /** For a vanishing point at infinity (rectilinear only): the unit image direction of the axis. */
  direction: Point2D | null;
}

export function resolveCameraVanishingPoints(cam: CameraPerspectiveConfig): CameraVanishingPoint[] {
  return cameraBoxAxes(cam).map(({ label, world }) => {
    const axis = worldToCamera(cam, world);
    if (isCurvedProjection(cam.projection)) {
      return {
        label,
        axis,
        point: projectCameraDirection(cam, axis),
        opposite: lensShowsBehind(cam.projection) ? projectCameraDirection(cam, [-axis[0], -axis[1], -axis[2]]) : null,
        direction: null,
      };
    }
    if (Math.abs(axis[2]) < 1e-6) {
      const l = Math.hypot(axis[0], axis[1]) || 1;
      return { label, axis, point: null, opposite: null, direction: { x: axis[0] / l, y: axis[1] / l } };
    }
    const front: Vec3 = axis[2] > 0 ? axis : [-axis[0], -axis[1], -axis[2]];
    return { label, axis, point: projectCameraDirection(cam, front), opposite: null, direction: null };
  });
}

const FAR = 1e6;

/**
 * Legacy 3-point fields derived from a camera, so tools that only know vp1/vp2/vp3/horizonY
 * (and older app versions) still see a close approximation.
 */
export function deriveCameraLegacyPoints(cam: CameraPerspectiveConfig): { horizonY: number; vp1: Point2D; vp2: Point2D; vp3: Point2D } {
  const vps = resolveCameraVanishingPoints(cam);
  const at = (vp: CameraVanishingPoint): Point2D => {
    if (vp.point) return { x: Math.round(vp.point.x * 100) / 100, y: Math.round(vp.point.y * 100) / 100 };
    const dir = vp.direction ?? { x: 1, y: 0 };
    return { x: Math.round(cam.center.x + dir.x * FAR), y: Math.round(cam.center.y + dir.y * FAR) };
  };
  const vp1 = at(vps[0]);
  const vp2 = at(vps[1]);
  const vp3 = at(vps[2]);
  const horizon = projectCameraDirection(cam, worldToCamera(cam, [0, 0, 1])) ?? cam.center;
  return { horizonY: Math.round(horizon.y * 100) / 100, vp1, vp2, vp3 };
}

/** Splits a sampled polyline wherever a sample is missing or the image jumps (wrap-around). */
function splitRuns(samples: (Point2D | null)[], maxJump: number): Point2D[][] {
  const runs: Point2D[][] = [];
  let run: Point2D[] = [];
  let prev: Point2D | null = null;
  for (const p of samples) {
    if (!p || (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > maxJump)) {
      if (run.length > 1) runs.push(run);
      run = p ? [p] : [];
      prev = p;
      continue;
    }
    run.push(p);
    prev = p;
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** Image of the great circle through camera directions `a` and `b` (the image of any 3D line in that plane). */
export function cameraGreatCircle(cam: CameraPerspectiveConfig, a: Vec3, b: Vec3, samples = 180): Point2D[][] {
  const u = norm(a);
  if (!u) return [];
  const bPerp = norm([b[0] - dot(b, u) * u[0], b[1] - dot(b, u) * u[1], b[2] - dot(b, u) * u[2]]);
  if (!bPerp) return [];
  const pts: (Point2D | null)[] = [];
  for (let i = 0; i <= samples; i++) {
    const s = (i / samples) * Math.PI * 2;
    const c = Math.cos(s);
    const n = Math.sin(s);
    pts.push(projectCameraDirection(cam, [u[0] * c + bPerp[0] * n, u[1] * c + bPerp[1] * n, u[2] * c + bPerp[2] * n]));
  }
  const runs = splitRuns(pts, cam.frameWidth * 0.75);
  if (isCurvedProjection(cam.projection)) return runs;
  // Rectilinear: every run is straight, keep just its ends.
  return runs.map((run) => [run[0], run[run.length - 1]]);
}

/** Horizon line (all horizontal directions). */
export function cameraHorizonPolylines(cam: CameraPerspectiveConfig): Point2D[][] {
  return cameraGreatCircle(cam, worldToCamera(cam, [1, 0, 0]), worldToCamera(cam, [0, 0, 1]));
}

/** A fan of guides through one vanishing point, like the rays drawn for the hand-placed modes. */
export function cameraGuideFan(cam: CameraPerspectiveConfig, label: 'VP1' | 'VP2' | 'VP3', count = 12): Point2D[][] {
  const axes = cameraBoxAxes(cam);
  const axis = axes.find((a) => a.label === label)!;
  const others = axes.filter((a) => a.label !== label);
  const a = worldToCamera(cam, axis.world);
  const o1 = worldToCamera(cam, others[0].world);
  const o2 = worldToCamera(cam, others[1].world);
  const out: Point2D[][] = [];
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI;
    const b: Vec3 = [
      o1[0] * Math.cos(ang) + o2[0] * Math.sin(ang),
      o1[1] * Math.cos(ang) + o2[1] * Math.sin(ang),
      o1[2] * Math.cos(ang) + o2[2] * Math.sin(ang),
    ];
    out.push(...cameraGreatCircle(cam, a, b, 120));
  }
  return out;
}

export interface CameraSnapResult {
  point: Point2D;
  snapped: boolean;
  axisLabel?: string;
}

/**
 * Snaps `current` to the guide through `anchor` that runs along one of the three box axes.
 * Rectilinear guides are straight lines (towards a finite or infinite vanishing point);
 * curved projections follow the image of the 3D line exactly.
 */
export function snapCameraPoint(
  current: Point2D,
  anchor: Point2D,
  cam: CameraPerspectiveConfig,
  lockedAxis: string | undefined,
): CameraSnapResult {
  const lock = lockedAxis === 'Vertical' ? 'VP3' : lockedAxis === 'Horizontal' ? 'VP2' : lockedAxis;
  const usable = (label: string) => !lock || lock === 'auto' || !['VP1', 'VP2', 'VP3'].includes(lock) || label === lock;
  const vps = resolveCameraVanishingPoints(cam);
  const vx = current.x - anchor.x;
  const vy = current.y - anchor.y;

  if (!isCurvedProjection(cam.projection)) {
    let best: { label: string; dir: Point2D; proj: number } | null = null;
    for (const vp of vps) {
      if (!usable(vp.label)) continue;
      let dir: Point2D | null = vp.direction;
      if (vp.point) {
        const dx = anchor.x - vp.point.x;
        const dy = anchor.y - vp.point.y;
        const l = Math.hypot(dx, dy);
        dir = l > 1e-6 ? { x: dx / l, y: dy / l } : null;
      }
      if (!dir) continue;
      const proj = vx * dir.x + vy * dir.y;
      if (!best || Math.abs(proj) > Math.abs(best.proj)) best = { label: vp.label, dir, proj };
    }
    if (!best) return { point: current, snapped: false };
    return {
      point: { x: anchor.x + best.proj * best.dir.x, y: anchor.y + best.proj * best.dir.y },
      snapped: true,
      axisLabel: best.label,
    };
  }

  const dA = unprojectCanvasPoint(cam, anchor);
  if (cam.projection === 'stereographic') return snapStereographic(current, anchor, cam, dA, vps.filter((vp) => usable(vp.label)));
  const dC = unprojectCanvasPoint(cam, current);
  let best: { label: string; n: Vec3; dev: number } | null = null;
  for (const vp of vps) {
    if (!usable(vp.label)) continue;
    const n = norm(cross(dA, vp.axis));
    if (!n) continue;
    const dev = Math.abs(dot(dC, n));
    if (!best || dev < best.dev) best = { label: vp.label, n, dev };
  }
  if (!best) return { point: current, snapped: false };
  const k = dot(dC, best.n);
  const onPlane = norm([dC[0] - k * best.n[0], dC[1] - k * best.n[1], dC[2] - k * best.n[2]]);
  const point = onPlane ? projectCameraDirection(cam, onPlane) : null;
  if (!point) return { point: current, snapped: false };
  return { point, snapped: true, axisLabel: best.label };
}

/**
 * This lens keeps angles, and its guides are true circles. So the guide the stroke sets out along is the one
 * meant, and the nearest point on its circle the one snapped to.
 */
function snapStereographic(current: Point2D, anchor: Point2D, cam: CameraPerspectiveConfig, dA: Vec3, vps: CameraVanishingPoint[]): CameraSnapResult {
  // A direction 90° off the centre lands this far from it
  const r = 2 * projectionScale(cam);
  const vx = current.x - anchor.x;
  const vy = current.y - anchor.y;
  let best: { label: string; point: Point2D; along: number } | null = null;
  for (const label of ['VP2', 'VP3', 'VP1']) {
    const vp = vps.find((v) => v.label === label);
    const n = vp && norm(cross(dA, vp.axis));
    if (!n) continue;
    let point: Point2D;
    let along: number;
    if (Math.abs(n[2]) < 1e-9) {
      const l = Math.hypot(n[0], n[1]);
      const dir = { x: -n[1] / l, y: n[0] / l };
      const s = (current.x - cam.center.x) * dir.x + (current.y - cam.center.y) * dir.y;
      point = { x: cam.center.x + s * dir.x, y: cam.center.y + s * dir.y };
      along = Math.abs(vx * dir.x + vy * dir.y);
    } else {
      const c = { x: cam.center.x + (r * n[0]) / n[2], y: cam.center.y + (r * n[1]) / n[2] };
      const radius = r / Math.abs(n[2]);
      const [ax, ay] = [anchor.x - c.x, anchor.y - c.y];
      const [px, py] = [current.x - c.x, current.y - c.y];
      const l = Math.hypot(px, py);
      point = l < 1e-9 ? { x: c.x + radius, y: c.y } : { x: c.x + (px / l) * radius, y: c.y + (py / l) * radius };
      along = Math.abs(vy * ax - vx * ay) / (Math.hypot(ax, ay) || 1);
    }
    if (!best || along > best.along) best = { label, point, along };
  }
  return best ? { point: best.point, snapped: true, axisLabel: best.label } : { point: current, snapped: false };
}

/** Why hand-placed vanishing points can not be seen by any one camera */
export type CameraFromPointsError = 'no_points' | 'order' | 'impossible' | 'too_wide';

/**
 * The camera that sees the vanishing points where they were put by hand, the horizon level.
 * One point says nothing about the field of view (`fov` is kept), two leave the centre open (the canvas's
 * middle, if it can be); three settle everything, or belong to no real lens.
 */
export function cameraFromVanishingPoints(
  points: { mode: string; horizonY: number; vp1: Point2D; vp2: Point2D; vp3: Point2D },
  width: number,
  height: number,
  fov = 50,
): { camera: CameraPerspectiveConfig } | { error: CameraFromPointsError } {
  const { mode, horizonY, vp1, vp2, vp3 } = points;
  const base = { ...createDefaultCameraConfig(width, height), yaw: 0, pitch: 0, roll: 0, projection: 'rectilinear' as const };
  if (mode === '1-point') return { camera: { ...base, center: { x: vp1.x, y: horizonY }, fov: clampLensFov('rectilinear', fov) } };
  if (mode !== '2-point' && mode !== '3-point') return { error: 'no_points' };
  if (!(Math.abs(vp2.x - vp1.x) > 1)) return { error: 'order' };
  const [left, right] = [Math.min(vp1.x, vp2.x), Math.max(vp1.x, vp2.x)];
  const focal = (deg: number) => base.frameWidth / 2 / Math.tan((deg / 2) * DEG);
  const [shortest, longest] = [focal(cameraFovMax('rectilinear')), focal(CAMERA_FOV_MIN)];
  let center: Point2D;
  let f: number;
  if (mode === '2-point') {
    // The nearer to the middle between the points, the longer the lens: as near as the lenses there are ask for
    const half = (right - left) / 2;
    const mid = left + half;
    const x = Math.max(left, Math.min(right, width / 2));
    f = Math.min(half, Math.max(shortest, Math.min(longest, Math.sqrt(Math.max(0, half * half - (x - mid) ** 2)))));
    center = { x: mid + (x < mid ? -1 : 1) * Math.sqrt(half * half - f * f), y: horizonY };
  } else {
    // The centre is where the heights of the triangle meet
    const across = (vp1.x - vp3.x) * (vp2.x - vp3.x);
    const drop = vp3.y - horizonY;
    if (!(across < 0) || Math.abs(drop) < 1e-6) return { error: 'impossible' };
    const q = across / drop;
    const f2 = -(across + q * q);
    if (!(f2 > 0)) return { error: 'impossible' };
    f = Math.sqrt(f2);
    center = { x: vp3.x, y: horizonY - q };
  }
  if (f < shortest * (1 - 1e-9) || f > longest * (1 + 1e-9)) return { error: 'too_wide' };
  const pitch = Math.atan((horizonY - center.y) / f) / DEG;
  if (Math.abs(pitch) > CAMERA_PITCH_LIMIT) return { error: 'too_wide' };
  const yaw = Math.atan((-(vp1.x - center.x) * Math.cos(pitch * DEG)) / f) / DEG;
  return { camera: { ...base, center, fov: clampLensFov('rectilinear', (2 * Math.atan(base.frameWidth / 2 / f)) / DEG), pitch, yaw } };
}

// ---------------------------------------------------------------- on-canvas handle math

const wrapAxisAngle = (deg: number) => {
  let a = deg;
  while (a > 90) a -= 180;
  while (a <= -90) a += 180;
  return a;
};

/** Yaw that puts the given vanishing point (VP1 depth or VP2 width) under the canvas point. */
export function cameraYawForPoint(cam: CameraPerspectiveConfig, label: 'VP1' | 'VP2', p: Point2D): number {
  const w = cameraToWorld(cam, unprojectCanvasPoint(cam, p));
  const deg = label === 'VP1' ? Math.atan2(-w[0], w[2]) / DEG : Math.atan2(w[2], w[0]) / DEG;
  return clampNum(wrapAxisAngle(deg), -CAMERA_YAW_LIMIT, CAMERA_YAW_LIMIT);
}

/** Pitch that makes the horizon pass through the canvas point. */
export function cameraPitchForHorizonPoint(cam: CameraPerspectiveConfig, p: Point2D): number {
  const { y1, z1 } = unrolledDirection(cam, p);
  // A world-horizontal direction satisfies y1·cos t + z1·sin t = 0.
  const pitch = wrapAxisAngle(Math.atan2(-y1, z1) / DEG);
  return clampNum(pitch, -CAMERA_PITCH_LIMIT, CAMERA_PITCH_LIMIT);
}

/** Camera direction of a canvas point with roll undone: (x, y1 up, z1 forward) in the pitched frame. */
function unrolledDirection(cam: CameraPerspectiveConfig, p: Point2D) {
  const d = unprojectCanvasPoint(cam, p);
  const r = cam.roll * DEG;
  return { y1: -d[0] * Math.sin(r) - d[1] * Math.cos(r), z1: d[2] };
}

/** Pitch that puts the vertical vanishing point (VP3) under the canvas point. */
export function cameraPitchForVerticalPoint(cam: CameraPerspectiveConfig, p: Point2D): number {
  const { y1, z1 } = unrolledDirection(cam, p);
  // World up in the pitched frame is (cos t, sin t) in (y1, z1).
  const pitch = wrapAxisAngle(Math.atan2(z1, y1) / DEG);
  return clampNum(pitch, -CAMERA_PITCH_LIMIT, CAMERA_PITCH_LIMIT);
}

/** Roll from a drag around the principal point. */
export function cameraRollForPoint(cam: CameraPerspectiveConfig, p: Point2D): number {
  const deg = Math.atan2(-(p.y - cam.center.y), p.x - cam.center.x) / DEG;
  return clampNum(wrapAxisAngle(deg), -CAMERA_ROLL_LIMIT, CAMERA_ROLL_LIMIT);
}

/** Where the roll knob sits: on the horizon direction, a third of the frame from the centre. */
export function cameraRollHandle(cam: CameraPerspectiveConfig): Point2D {
  const r = cam.roll * DEG;
  const dist = cam.frameWidth * 0.3;
  return { x: cam.center.x + Math.cos(r) * dist, y: cam.center.y - Math.sin(r) * dist };
}

// ---------------------------------------------------------------- grid

export interface CameraGridSegment {
  plane: 'xy' | 'xz' | 'yz';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const GRID_HALF_COUNT = 20;

/**
 * Ground (xz) and wall (xy along the width axis, yz along the depth axis) grids for the camera.
 * The camera sits one unit above the ground; `origin` picks the grid's corner on the ground.
 */
export interface CameraFloorPlace {
  x: number;
  z: number;
  height: number;
  quarter?: number;
}

/**
 * Projects a 3D world point (Three.js right-handed, y up, camera looks along -z) through
 * the same orientation and projection as `orientCamera` + `setStraightFrustum` (or curved lens).
 */
export function projectWorldPointToCamera(
  cam: CameraPerspectiveConfig,
  place: CameraFloorPlace,
  world: Vec3,
): { x: number; y: number; depth: number } | null {
  const vx = world[0] - place.x;
  const vy = world[1] - place.height;
  const vz = world[2] - place.z;
  const psi = (cam.yaw + 90 * (place.quarter ?? 0)) * DEG;
  const cosP = Math.cos(psi);
  const sinP = Math.sin(psi);
  const x0 = vx * cosP + vz * sinP;
  const y0 = vy;
  const z0 = -vx * sinP + vz * cosP;
  // Convert Three.js camera forward (-z0) into camera-perspective forward (+z)
  const d = worldToCamera(cam, [x0, y0, -z0]);
  const proj = cam.projection ?? 'rectilinear';
  if (proj === 'rectilinear') {
    if (d[2] <= 1e-4) return null;
    const k = projectionScale(cam);
    const u = k * (d[0] / d[2]);
    const v = k * (d[1] / d[2]);
    if (!Number.isFinite(u) || !Number.isFinite(v) || Math.abs(u) > 1e7 || Math.abs(v) > 1e7) return null;
    return { x: cam.center.x + u, y: cam.center.y + v, depth: d[2] };
  }
  const dn = norm(d);
  if (!dn) return null;
  const pt = projectCameraDirection(cam, dn);
  return pt ? { x: pt.x, y: pt.y, depth: d[2] } : null;
}

/**
 * Clips a 3D world segment against the camera's forward plane (z = near) and projects it for
 * exact alignment with Three.js `GridHelper(40, 40)` on y = 0.
 */
function clipRectilinearWorldSegment(
  cam: CameraPerspectiveConfig,
  place: CameraFloorPlace,
  a: Vec3,
  b: Vec3,
  near = 0.05,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const toCam = (w: Vec3): Vec3 => {
    const vx = w[0] - place.x;
    const vy = w[1] - place.height;
    const vz = w[2] - place.z;
    const psi = (cam.yaw + 90 * (place.quarter ?? 0)) * DEG;
    const cosP = Math.cos(psi);
    const sinP = Math.sin(psi);
    return worldToCamera(cam, [vx * cosP + vz * sinP, vy, -(-vx * sinP + vz * cosP)]);
  };
  let ca = toCam(a);
  let cb = toCam(b);
  const aIn = ca[2] >= near;
  const bIn = cb[2] >= near;
  if (!aIn && !bIn) return null;
  if (!aIn) {
    const t = (near - ca[2]) / (cb[2] - ca[2]);
    ca = [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, near];
  } else if (!bIn) {
    const t = (near - ca[2]) / (cb[2] - ca[2]);
    cb = [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, near];
  }
  const k = projectionScale(cam);
  const x1 = cam.center.x + k * (ca[0] / ca[2]);
  const y1 = cam.center.y + k * (ca[1] / ca[2]);
  const x2 = cam.center.x + k * (cb[0] / cb[2]);
  const y2 = cam.center.y + k * (cb[1] / cb[2]);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  return { x1, y1, x2, y2 };
}

/**
 * Ground (`y = 0`) and wall (`xy`, `yz`) grid segments aligned precisely to the linked 3D scene
 * floor coordinates in metres. Matches Three.js `GridHelper(40, 40)` grid lines at 1.0 m spacing.
 */
export function computeCamera3DFloorGridSegments(
  cam: CameraPerspectiveConfig,
  planes: { xy: boolean; xz: boolean; yz: boolean },
  spacingMeters: number,
  place: CameraFloorPlace,
): CameraGridSegment[] {
  const s = clampNum(Number.isFinite(spacingMeters) ? spacingMeters : 1, 0.25, 5);
  const proj = cam.projection ?? 'rectilinear';
  const curved = isCurvedProjection(proj);
  const segments: CameraGridSegment[] = [];
  const halfExtent = Math.max(20, s * 20);
  const centerIdxX = Math.round(place.x / s);
  const centerIdxZ = Math.round(place.z / s);
  const maxLines = 20;
  const wallHeight = Math.max(8, s * 10);

  const pushLine = (plane: CameraGridSegment['plane'], a: Vec3, b: Vec3) => {
    if (!curved && proj === 'rectilinear') {
      const seg = clipRectilinearWorldSegment(cam, place, a, b, 0.05);
      if (seg) segments.push({ plane, ...seg });
      return;
    }
    const samples = 40;
    const pts: (Point2D | null)[] = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const projected = projectWorldPointToCamera(cam, place, p);
      pts.push(projected ? { x: projected.x, y: projected.y } : null);
    }
    for (const run of splitRuns(pts, cam.frameWidth * 0.75)) {
      for (let i = 1; i < run.length; i++) {
        segments.push({ plane, x1: run[i - 1].x, y1: run[i - 1].y, x2: run[i].x, y2: run[i].y });
      }
    }
  };

  if (planes.xz) {
    for (let i = -maxLines; i <= maxLines; i++) {
      const wx = (centerIdxX + i) * s;
      pushLine('xz', [wx, 0, place.z - halfExtent], [wx, 0, place.z + halfExtent]);
      const wz = (centerIdxZ + i) * s;
      pushLine('xz', [place.x - halfExtent, 0, wz], [place.x + halfExtent, 0, wz]);
    }
  }
  if (planes.xy) {
    const wz = centerIdxZ * s;
    for (let i = -maxLines; i <= maxLines; i++) {
      const wx = (centerIdxX + i) * s;
      pushLine('xy', [wx, 0, wz], [wx, wallHeight, wz]);
    }
    for (let j = 0; j <= Math.ceil(wallHeight / s); j++) {
      const wy = j * s;
      pushLine('xy', [place.x - halfExtent, wy, wz], [place.x + halfExtent, wy, wz]);
    }
  }
  if (planes.yz) {
    const wx = centerIdxX * s;
    for (let i = -maxLines; i <= maxLines; i++) {
      const wz = (centerIdxZ + i) * s;
      pushLine('yz', [wx, 0, wz], [wx, wallHeight, wz]);
    }
    for (let j = 0; j <= Math.ceil(wallHeight / s); j++) {
      const wy = j * s;
      pushLine('yz', [wx, wy, place.z - halfExtent], [wx, wy, place.z + halfExtent]);
    }
  }
  return segments;
}

export function computeCameraGridSegments(
  cam: CameraPerspectiveConfig,
  planes: { xy: boolean; xz: boolean; yz: boolean },
  spacingPx: number,
  origin: Point2D | undefined,
): CameraGridSegment[] {
  const [depth, width, up] = cameraBoxAxes(cam).map((a) => a.world);
  let O: Vec3 = [0, -1, 4];
  if (origin) {
    const w = cameraToWorld(cam, unprojectCanvasPoint(cam, origin));
    if (w[1] < -1e-3) O = [-w[0] / w[1], -1, -w[2] / w[1]];
  }
  const dist = Math.hypot(O[0], O[1], O[2]);
  const pxPerUnit = (cam.frameWidth / 2) / Math.tan((Math.min(cam.fov, 120) * DEG) / 2);
  const s = Math.max(1e-3, (clampNum(spacingPx, 20, 300) * dist) / pxPerUnit);
  const curved = isCurvedProjection(cam.projection);
  const segments: CameraGridSegment[] = [];
  const add = (plane: CameraGridSegment['plane'], base: Vec3, dir: Vec3, half: boolean) => {
    const samples = curved ? 40 : 24;
    const pts: (Point2D | null)[] = [];
    for (let i = 0; i <= samples; i++) {
      const f = half ? (i / samples) * (Math.PI / 2 - 0.02) : -Math.PI / 2 + 0.02 + (i / samples) * (Math.PI - 0.04);
      const t = Math.tan(f) * s * 6;
      const p: Vec3 = [base[0] + dir[0] * t, base[1] + dir[1] * t, base[2] + dir[2] * t];
      const d = norm(worldToCamera(cam, p));
      pts.push(d ? projectCameraDirection(cam, d) : null);
    }
    for (const run of splitRuns(pts, cam.frameWidth * 0.75)) {
      if (!curved) {
        const a = run[0];
        const b = run[run.length - 1];
        segments.push({ plane, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
        continue;
      }
      for (let i = 1; i < run.length; i++) {
        segments.push({ plane, x1: run[i - 1].x, y1: run[i - 1].y, x2: run[i].x, y2: run[i].y });
      }
    }
  };
  const at = (p: Vec3, a: Vec3, ka: number, b: Vec3 = [0, 0, 0], kb = 0): Vec3 => [
    p[0] + a[0] * ka + b[0] * kb,
    p[1] + a[1] * ka + b[1] * kb,
    p[2] + a[2] * ka + b[2] * kb,
  ];
  for (let i = -GRID_HALF_COUNT; i <= GRID_HALF_COUNT; i++) {
    const k = i * s;
    if (planes.xz) {
      add('xz', at(O, depth, k), width, false);
      add('xz', at(O, width, k), depth, false);
    }
    if (planes.xy) {
      add('xy', at(O, width, k), up, true);
      if (i >= 0) add('xy', at(O, up, k), width, false);
    }
    if (planes.yz) {
      add('yz', at(O, depth, k), up, true);
      if (i >= 0) add('yz', at(O, up, k), depth, false);
    }
  }
  return segments;
}
