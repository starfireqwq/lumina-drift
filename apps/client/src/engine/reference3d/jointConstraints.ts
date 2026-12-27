/**
 * Anatomical joint limits, single-axis locking, left-right symmetry mirroring,
 * and near-first screen-space joint picking for direct on-canvas posing.
 */
import type { MannequinFingerJoint, MannequinFingerPose, MannequinJoint, MannequinPose, Vec3 } from './scene3d';

export type JointAxisLock = 'free' | 'x' | 'y' | 'z';

export interface JointLimits {
  x: [number, number];
  y: [number, number];
  z: [number, number];
}

/**
 * Ergonomic anatomical rotation limits (degrees) for the 19-joint mannequin skeleton.
 * Convention matches `scene3d.ts`: figure faces +z, left is +x.
 */
export const MANNEQUIN_JOINT_LIMITS: Record<MannequinJoint, JointLimits> = {
  hips:      { x: [-120, 120], y: [-180, 180], z: [-90, 90] },
  spine:     { x: [-40, 65],   y: [-45, 45],   z: [-35, 35] },
  chest:     { x: [-35, 50],   y: [-45, 45],   z: [-35, 35] },
  neck:      { x: [-45, 50],   y: [-65, 65],   z: [-35, 35] },
  head:      { x: [-45, 50],   y: [-75, 75],   z: [-40, 40] },
  shoulderL: { x: [-30, 30],   y: [-30, 30],   z: [-15, 40] },
  shoulderR: { x: [-30, 30],   y: [-30, 30],   z: [-40, 15] },
  upperArmL: { x: [-165, 75],  y: [-90, 90],   z: [-25, 165] },
  upperArmR: { x: [-165, 75],  y: [-90, 90],   z: [-165, 25] },
  forearmL:  { x: [-148, 5],   y: [-85, 85],   z: [-20, 20] },
  forearmR:  { x: [-148, 5],   y: [-85, 85],   z: [-20, 20] },
  handL:     { x: [-75, 75],   y: [-40, 40],   z: [-35, 35] },
  handR:     { x: [-75, 75],   y: [-40, 40],   z: [-35, 35] },
  thighL:    { x: [-128, 45],  y: [-50, 50],   z: [-20, 85] },
  thighR:    { x: [-128, 45],  y: [-50, 50],   z: [-85, 20] },
  shinL:     { x: [-4, 148],   y: [-15, 15],   z: [-8, 8] },
  shinR:     { x: [-4, 148],   y: [-15, 15],   z: [-8, 8] },
  footL:     { x: [-45, 65],   y: [-30, 30],   z: [-28, 28] },
  footR:     { x: [-45, 65],   y: [-30, 30],   z: [-28, 28] },
};

/** Anatomical limits for 15-joint articulated hand (with or without L/R mannequin suffix) & posable cat sub-joints */
export function getSubJointLimits(jointId: string): JointLimits {
  if (jointId === 'steerFL' || jointId === 'steerFR') return { x: [0, 0], y: [-38, 38], z: [0, 0] };
  if (jointId === 'handlebar') return { x: [0, 0], y: [-42, 42], z: [0, 0] };
  if (/^wheel[FR][LR]?$/.test(jointId)) return { x: [-360, 360], y: [0, 0], z: [0, 0] };
  const isMannequinFinger = /[LR]$/.test(jointId);
  const base = jointId.replace(/[LR]$/, '');
  if (/^(index|middle|ring|pinky)1$/.test(base)) {
    return { x: [isMannequinFinger ? -45 : -20, isMannequinFinger ? 110 : 95], y: [-15, 15], z: [isMannequinFinger ? -24 : -22, isMannequinFinger ? 24 : 22] };
  }
  if (/^(index|middle|ring|pinky)[23]$/.test(base)) {
    return { x: [isMannequinFinger ? -45 : -5, isMannequinFinger ? 115 : 105], y: [-5, 5], z: [-5, 5] };
  }
  if (/^thumb[123]$/.test(base)) {
    return { x: [isMannequinFinger ? -45 : -25, isMannequinFinger ? 95 : 85], y: [-60, isMannequinFinger ? 60 : 45], z: [isMannequinFinger ? -50 : -45, isMannequinFinger ? 50 : 45] };
  }
  if (jointId.startsWith('catTail')) {
    return { x: [-75, 75], y: [-75, 75], z: [-45, 45] };
  }
  if (/^cat(Shin|Paw)/.test(jointId)) {
    return { x: [-140, 130], y: [-15, 15], z: [-20, 20] };
  }
  if (jointId.startsWith('catLeg')) {
    return { x: [-100, 85], y: [-25, 25], z: [-30, 30] };
  }
  return { x: [-60, 60], y: [-70, 70], z: [-45, 45] };
}

export const MIRROR_JOINT_PAIR: Partial<Record<MannequinJoint, MannequinJoint>> = {
  shoulderL: 'shoulderR',
  shoulderR: 'shoulderL',
  upperArmL: 'upperArmR',
  upperArmR: 'upperArmL',
  forearmL: 'forearmR',
  forearmR: 'forearmL',
  handL: 'handR',
  handR: 'handL',
  thighL: 'thighR',
  thighR: 'thighL',
  shinL: 'shinR',
  shinR: 'shinL',
  footL: 'footR',
  footR: 'footL',
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

export function clampJointRotation(jointId: string, rot: Vec3, enforceLimits: boolean): Vec3 {
  if (!enforceLimits) {
    const max = /^wheel/.test(jointId) ? 360 : 180;
    return [
      round1(clamp(rot[0], -max, max)),
      round1(clamp(rot[1], -max, max)),
      round1(clamp(rot[2], -max, max)),
    ];
  }
  const lim = (MANNEQUIN_JOINT_LIMITS as Record<string, JointLimits | undefined>)[jointId] ?? getSubJointLimits(jointId);
  return [
    round1(clamp(rot[0], lim.x[0], lim.x[1])),
    round1(clamp(rot[1], lim.y[0], lim.y[1])),
    round1(clamp(rot[2], lim.z[0], lim.z[1])),
  ];
}

/**
 * Convert pointer drag delta (screen pixels) into updated joint Euler rotation,
 * respecting axis lock and optional anatomical limits.
 */
export function applyJointDragDelta(
  jointId: string,
  startRot: Vec3,
  dxPx: number,
  dyPx: number,
  opts: { axisLock: JointAxisLock; anatomicalLimits: boolean; sensitivity?: number },
): Vec3 {
  const sens = opts.sensitivity ?? 0.65;
  let rx = startRot[0];
  let ry = startRot[1];
  let rz = startRot[2];
  if (opts.axisLock === 'x') {
    rx += dyPx * sens;
  } else if (opts.axisLock === 'y') {
    ry += dxPx * sens;
  } else if (opts.axisLock === 'z') {
    rz += dxPx * sens;
  } else if (jointId === 'steerFL' || jointId === 'steerFR' || jointId === 'handlebar') {
    ry += dxPx * sens;
  } else if (/^wheel/.test(jointId)) {
    rx += (dxPx - dyPx) * sens;
  } else {
    // Free ergonomic mapping: vertical drag pitches (X), horizontal drag swings/rolls (Z for limbs, Y for spine/head)
    const isCenterAxis = jointId === 'hips' || jointId === 'spine' || jointId === 'chest' || jointId === 'neck' || jointId === 'head' || jointId.startsWith('cat');
    rx += dyPx * sens;
    if (isCenterAxis) ry += dxPx * sens;
    else rz += dxPx * sens;
  }
  return clampJointRotation(jointId, [rx, ry, rz], opts.anatomicalLimits);
}

/** Write a joint rotation onto a mannequin pose, mirroring automatically when symmetry is enabled */
export function applyMannequinJointWithSymmetry(
  pose: MannequinPose,
  joint: MannequinJoint,
  rot: Vec3,
  opts: { symmetry: boolean; anatomicalLimits: boolean },
): MannequinPose {
  const clamped = clampJointRotation(joint, rot, opts.anatomicalLimits);
  const next: MannequinPose = { ...pose, [joint]: clamped };
  if (opts.symmetry) {
    const twin = MIRROR_JOINT_PAIR[joint];
    if (twin) {
      const mirrored: Vec3 = [clamped[0], -clamped[1] || 0, -clamped[2] || 0];
      next[twin] = clampJointRotation(twin, mirrored, opts.anatomicalLimits);
    }
  }
  return next;
}

export function mirrorFingerJointId(jointId: string): MannequinFingerJoint | null {
  if (/^(thumb|index|middle|ring|pinky)[123]L$/.test(jointId)) return `${jointId.slice(0, -1)}R` as MannequinFingerJoint;
  if (/^(thumb|index|middle|ring|pinky)[123]R$/.test(jointId)) return `${jointId.slice(0, -1)}L` as MannequinFingerJoint;
  return null;
}

/** Write a mannequin finger joint rotation, mirroring to the opposite hand when symmetry is enabled. */
export function applyMannequinFingerWithSymmetry(
  fingerPose: MannequinFingerPose | undefined,
  joint: MannequinFingerJoint,
  rot: Vec3,
  opts: { symmetry: boolean; anatomicalLimits: boolean },
): MannequinFingerPose {
  const clamped = clampJointRotation(joint, rot, opts.anatomicalLimits);
  const next: MannequinFingerPose = { ...(fingerPose ?? {}), [joint]: clamped };
  if (opts.symmetry) {
    const twin = mirrorFingerJointId(joint);
    if (twin) {
      const mirrored: Vec3 = [clamped[0], -clamped[1] || 0, -clamped[2] || 0];
      next[twin] = clampJointRotation(twin, mirrored, opts.anatomicalLimits);
    }
  }
  return next;
}

export interface ProjectedJointHandle {
  id: string;
  kind: 'mannequin' | 'sub';
  screenX: number;
  screenY: number;
  depth: number;
  /** Present for mannequin finger joints ('L' or 'R') so UI can keep fingers collapsed until a palm is tapped */
  fingerSide?: 'L' | 'R';
}

/**
 * Near-first picking for overlapping on-canvas joint spheres:
 * collects all handles within `hitRadiusPx`, then returns the one with minimum camera depth.
 */
export function pickNearestJointHandle(
  handles: readonly ProjectedJointHandle[],
  pointerX: number,
  pointerY: number,
  hitRadiusPx: number,
): ProjectedJointHandle | null {
  const r2 = hitRadiusPx * hitRadiusPx;
  let best: ProjectedJointHandle | null = null;
  let bestDist2 = Infinity;
  for (const h of handles) {
    const dx = h.screenX - pointerX;
    const dy = h.screenY - pointerY;
    const d2 = dx * dx + dy * dy;
    if (d2 > r2) continue;
    // Prefer strictly nearer depth; break ties within 0.04m by closest screen distance
    if (!best || h.depth < best.depth - 0.04 || (Math.abs(h.depth - best.depth) <= 0.04 && d2 < bestDist2)) {
      best = h;
      bestDist2 = d2;
    }
  }
  return best;
}

/** Compute screen-adaptive joint sphere diameter (px) based on viewport & touch pointer */
export function adaptiveJointHandleRadius(isTouchDevice: boolean, canvasZoom: number): number {
  const base = isTouchDevice ? 13 : 8;
  const zoomBoost = clamp(Math.log2(Math.max(0.5, canvasZoom) + 1) * 1.4, -1, 3);
  return Math.round(clamp(base + zoomBoost, 7, 16));
}
