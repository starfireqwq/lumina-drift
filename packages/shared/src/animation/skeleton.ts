/**
 * A3.2 2D Skeleton Rig Animation (骨架動畫)
 * Pure TypeScript module providing:
 * - Hierarchical bones with optional angle limits & cross-character slot tags
 * - Humanoid (18-bone) and Quadruped (16-bone) rig templates
 * - Forward kinematics (FK), analytical 2-bone IK + clamped CCD fallback, and foot pinning
 * - Binary skinning mesh attachment (`LSKN` v1) with automatic Gaussian+Laplacian weights
 * - Angle-preserving 2D joint-pivot rotation skinning (zero tearing at 120° elbow bend)
 * - Pose library capture, left/right mirroring, and cross-character application
 */
import {
  type Affine2D,
  IDENTITY_AFFINE,
  type KeyframeEasing,
  evaluateEasing,
} from './keyframes';
import { buildSubdividedMeshGrid, type DeformBounds } from './deform-keyframes';

export type RigMeshDensity = 'low' | 'medium' | 'high';
export function rigMeshGridSteps(density?: RigMeshDensity): number {
  return density === 'low' ? 12 : density === 'high' ? 32 : 20;
}
export type RigConstraintKind = 'aim' | 'scale';
export interface RigBoneConstraint {
  id: string;
  kind: RigConstraintKind;
  boneId: string;
  targetBoneId: string;
  influence: number;
  enabled: boolean;
  minScale?: number;
  maxScale?: number;
}

export type RigTemplateKind = 'humanoid' | 'quadruped' | 'custom';

export interface RigBone {
  id: string;
  name: string;
  /** Standard cross-character slot tag, e.g. `pelvis`, `arm_L`, `forearm_L`, `hand_L`, `thigh_L`, `shin_L`, `foot_L` */
  slotTag?: string;
  parentId: string | null;
  /** Root bone canvas X (or ignored when parentId != null, where head attaches to parent tail) */
  restX: number;
  /** Root bone canvas Y */
  restY: number;
  /** Offset along parent local frame from parent tail (usually 0, 0) */
  offsetX?: number;
  offsetY?: number;
  /** Bone length in canvas pixels */
  length: number;
  /** Rest angle in radians (local relative to parent when parentId != null; world angle for root) */
  restAngle: number;
  /** Optional relative angle limits around restAngle in radians */
  minAngle?: number;
  maxAngle?: number;
}

export interface RigIkChain {
  id: string;
  name: string;
  /** Tip bone whose tail follows the IK target (e.g. forearm/hand or shin/foot) */
  effectorBoneId: string;
  /** Number of ancestor bones in the chain (including effector), default 2 */
  chainLength: number;
  /** Bend direction sign for analytical 2-bone solver */
  poleSign: 1 | -1;
  enabled: boolean;
}

export interface RigLayerBinding {
  layerId: string;
  mode: 'rigid' | 'skinned';
  /** Used when mode === 'rigid' (supports normal layers and switchable animation folders) */
  boneId?: string;
  /** SHA-256 hash pointing to packed `LSKN` binary mesh when mode === 'skinned' */
  skinHash?: string;
}

export interface RigPoseBoneDelta {
  scaleX?: number;
  scaleY?: number;
  /** Rotation delta added to `restAngle` in radians */
  angleDelta: number;
  /** Optional translation offset (primarily used on root bone) */
  tx?: number;
  ty?: number;
}

export interface RigFootPin {
  boneId: string;
  worldX: number;
  worldY: number;
  locked: boolean;
}

export interface RigPoseKeyframe {
  zOrder?: Record<string, number>;
  frame: number;
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
  bones: Record<string, RigPoseBoneDelta>;
  footPins?: RigFootPin[];
}

export interface SkeletonRigMeta {
  meshDensity?: RigMeshDensity;
  constraints?: RigBoneConstraint[];
  enabled: boolean;
  template?: RigTemplateKind;
  bones: RigBone[];
  ikChains: RigIkChain[];
  bindings: RigLayerBinding[];
  keyframes: RigPoseKeyframe[];
  showBones?: boolean;
}

export interface SolvedBoneWorld {
  scaleX?: number;
  scaleY?: number;
  id: string;
  headX: number;
  headY: number;
  tailX: number;
  tailY: number;
  worldAngle: number;
  localAngle: number;
  angleDelta: number;
  /** Affine delta transforming rest-space points bound to this bone into posed world space */
  deltaMatrix: Affine2D;
}

export interface RigPosePreset {
  id: string;
  name: string;
  createdAt: number;
  template?: RigTemplateKind;
  bones: Array<{
    slotTag?: string;
    name: string;
    angleDelta: number;
    tx?: number;
    ty?: number;
  }>;
}

export interface RigSkinAttachmentData {
  vertexCount: number;
  triangleCount: number;
  boneIds: string[];
  restPositions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** Length = vertexCount * 4 (indices into `boneIds`) */
  boneIndices: Uint16Array;
  /** Length = vertexCount * 4 (normalized weights summing to 1 per vertex) */
  boneWeights: Float32Array;
}

export const SKIN_INFLUENCES_PER_VERTEX = 4;

const LSKN_MAGIC = [0x4c, 0x53, 0x4b, 0x4e] as const; // 'LSKN'
const LSKN_VERSION = 1;
const LSKN_HEADER_BYTES = 24;

const finite = (v: number | undefined | null, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export function wrapAngleRad(angle: number): number {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function shortestAngleDelta(fromRad: number, toRad: number): number {
  return wrapAngleRad(toRad - fromRad);
}

export function clampBoneAngleDelta(bone: RigBone, delta: number): number {
  let d = finite(delta, 0);
  if (typeof bone.minAngle === 'number' && Number.isFinite(bone.minAngle)) {
    d = Math.max(bone.minAngle, d);
  }
  if (typeof bone.maxAngle === 'number' && Number.isFinite(bone.maxAngle)) {
    d = Math.min(bone.maxAngle, d);
  }
  return d;
}

function makeDeltaAffine(
  restHeadX: number,
  restHeadY: number,
  poseHeadX: number,
  poseHeadY: number,
  deltaAngle: number,
  restAngle: number,
  sx: number,
  sy: number
): Affine2D {
  if (
    sx === 1 && sy === 1 &&
    Math.abs(deltaAngle) < 1e-6 &&
    Math.abs(poseHeadX - restHeadX) < 1e-4 &&
    Math.abs(poseHeadY - restHeadY) < 1e-4
  ) {
    return IDENTITY_AFFINE;
  }
  // Preserve the original rotation-only path and its exact rounding for legacy rigs.
  if (sx === 1 && sy === 1) {
    const c = Math.cos(deltaAngle), s = Math.sin(deltaAngle);
    return {
      a: c, b: s, c: -s, d: c,
      tx: poseHeadX - (c * restHeadX - s * restHeadY),
      ty: poseHeadY - (s * restHeadX + c * restHeadY),
      isIdentity: false,
    };
  }
  // Rotate rest-space vectors into the local bone axes before stretching.
  const x = Math.cos(restAngle), y = Math.sin(restAngle);
  const u = Math.cos(restAngle + deltaAngle), v = Math.sin(restAngle + deltaAngle);
  const a = u * sx * x + v * sy * y;
  const b = v * sx * x - u * sy * y;
  const c = u * sx * y - v * sy * x;
  const d = v * sx * y + u * sy * x;
  return {
    a, b, c, d,
    tx: poseHeadX - (a * restHeadX + c * restHeadY),
    ty: poseHeadY - (b * restHeadX + d * restHeadY),
    isIdentity: false,
  };
}

/**
 * Computes Forward Kinematics for every bone in both rest pose and posed state.
 */
export function solveRigForwardKinematics(
  bones: ReadonlyArray<RigBone>,
  poseDeltas: Record<string, RigPoseBoneDelta> = {},
  constraints: readonly RigBoneConstraint[] = []
): {
  rest: Map<string, SolvedBoneWorld>;
  pose: Map<string, SolvedBoneWorld>;
} {
  const byId = new Map<string, RigBone>();
  for (const b of bones) byId.set(b.id, b);

  const rest = new Map<string, SolvedBoneWorld>();
  const pose = new Map<string, SolvedBoneWorld>();

  const solveRest = (b: RigBone, depth = 0): SolvedBoneWorld => {
    const hit = rest.get(b.id);
    if (hit) return hit;
    if (!b.parentId || !byId.has(b.parentId) || depth > 48) {
      const a = finite(b.restAngle, 0);
      const len = Math.max(1, finite(b.length, 40));
      const hx = finite(b.restX, 0);
      const hy = finite(b.restY, 0);
      const entry: SolvedBoneWorld = {
        id: b.id,
        headX: hx,
        headY: hy,
        tailX: hx + Math.cos(a) * len,
        tailY: hy + Math.sin(a) * len,
        worldAngle: a,
        localAngle: a,
        angleDelta: 0,
        deltaMatrix: IDENTITY_AFFINE,
      };
      rest.set(b.id, entry);
      return entry;
    }
    const parent = solveRest(byId.get(b.parentId)!, depth + 1);
    const ox = finite(b.offsetX, 0);
    const oy = finite(b.offsetY, 0);
    const pc = Math.cos(parent.worldAngle);
    const ps = Math.sin(parent.worldAngle);
    const hx = parent.tailX + pc * ox - ps * oy;
    const hy = parent.tailY + ps * ox + pc * oy;
    const a = parent.worldAngle + finite(b.restAngle, 0);
    const len = Math.max(1, finite(b.length, 40));
    const entry: SolvedBoneWorld = {
      id: b.id,
      headX: hx,
      headY: hy,
      tailX: hx + Math.cos(a) * len,
      tailY: hy + Math.sin(a) * len,
      worldAngle: a,
      localAngle: finite(b.restAngle, 0),
      angleDelta: 0,
      deltaMatrix: IDENTITY_AFFINE,
    };
    rest.set(b.id, entry);
    return entry;
  };

  for (const b of bones) solveRest(b);

  const overrides = new Map<string, RigPoseBoneDelta>();
  const solvePose = (b: RigBone, depth = 0): SolvedBoneWorld => {
    const hit = pose.get(b.id);
    if (hit) return hit;
    const r = rest.get(b.id)!;
    const pd = overrides.get(b.id) ?? poseDeltas[b.id];
    const scaleX = clamp(finite(pd?.scaleX, 1), 0.2, 3);
    const scaleY = clamp(finite(pd?.scaleY, 1), 0.2, 3);
    const dAngle = clampBoneAngleDelta(b, pd?.angleDelta ?? 0);
    const tx = finite(pd?.tx, 0);
    const ty = finite(pd?.ty, 0);
    const len = Math.max(1, finite(b.length, 40)) * scaleX;

    if (!b.parentId || !byId.has(b.parentId) || depth > 48) {
      const a = finite(b.restAngle, 0) + dAngle;
      const hx = finite(b.restX, 0) + tx;
      const hy = finite(b.restY, 0) + ty;
      const deltaAngle = wrapAngleRad(a - r.worldAngle);
      const entry: SolvedBoneWorld = {
        id: b.id,
        headX: hx,
        headY: hy,
        tailX: hx + Math.cos(a) * len,
        tailY: hy + Math.sin(a) * len,
        worldAngle: a,
        localAngle: a,
        angleDelta: deltaAngle,
        scaleX, scaleY,
        deltaMatrix: makeDeltaAffine(r.headX, r.headY, hx, hy, deltaAngle, r.worldAngle, scaleX, scaleY),
      };
      pose.set(b.id, entry);
      return entry;
    }

    const parent = solvePose(byId.get(b.parentId)!, depth + 1);
    const ox = finite(b.offsetX, 0) * (parent.scaleX ?? 1);
    const oy = finite(b.offsetY, 0) * (parent.scaleY ?? 1);
    const pc = Math.cos(parent.worldAngle);
    const ps = Math.sin(parent.worldAngle);
    const hx = parent.tailX + pc * ox - ps * oy + tx;
    const hy = parent.tailY + ps * ox + pc * oy + ty;
    const localAngle = finite(b.restAngle, 0) + dAngle;
    const a = parent.worldAngle + localAngle;
    const deltaAngle = wrapAngleRad(a - r.worldAngle);
    const entry: SolvedBoneWorld = {
      id: b.id,
      headX: hx,
      headY: hy,
      tailX: hx + Math.cos(a) * len,
      tailY: hy + Math.sin(a) * len,
      worldAngle: a,
      localAngle,
      angleDelta: deltaAngle,
      scaleX, scaleY,
      deltaMatrix: makeDeltaAffine(r.headX, r.headY, hx, hy, deltaAngle, r.worldAngle, scaleX, scaleY),
    };
    pose.set(b.id, entry);
    return entry;
  };

  for (const b of bones) solvePose(b);

  // Apply once in stack order. Later constraints see the updated descendants.
  for (const rule of constraints) {
    const mix = clamp(finite(rule.influence), 0, 1);
    if (!rule.enabled || !mix || rule.boneId === rule.targetBoneId) continue;
    const bone = byId.get(rule.boneId);
    const p = pose.get(rule.boneId), target = pose.get(rule.targetBoneId);
    if (!bone || !p || !target) continue;
    const dx = target.tailX - p.headX, dy = target.tailY - p.headY;
    const next = { ...(overrides.get(bone.id) ?? poseDeltas[bone.id] ?? { angleDelta: 0 }) };
    if (rule.kind === 'aim') {
      if (Math.hypot(dx, dy) < 1e-6) continue;
      const turn = shortestAngleDelta(p.worldAngle, Math.atan2(dy, dx));
      next.angleDelta = wrapAngleRad(p.localAngle - bone.restAngle + mix * turn);
    } else if (rule.kind === 'scale') {
      const r = rest.get(bone.id)!, t = rest.get(target.id)!;
      const distance = Math.hypot(t.tailX - r.headX, t.tailY - r.headY);
      if (distance < 1e-6) continue;
      const min = clamp(finite(rule.minScale, 0.5), 0.2, 3);
      const max = clamp(finite(rule.maxScale, 1.8), min, 3);
      const ratio = clamp(Math.hypot(dx, dy) / distance, min, max);
      next.scaleX = (p.scaleX ?? 1) * (1 - mix) + ratio * mix;
    } else continue;
    overrides.set(bone.id, next);
    pose.clear();
    for (const b of bones) solvePose(b);
  }

  return { rest, pose };
}

/**
 * Collects a bone chain from root-most ancestor down to `effectorBoneId` (length up to `chainLength`).
 */
export function getBoneChain(
  bones: ReadonlyArray<RigBone>,
  effectorBoneId: string,
  chainLength = 2
): RigBone[] {
  const byId = new Map<string, RigBone>();
  for (const b of bones) byId.set(b.id, b);
  const chain: RigBone[] = [];
  let cur = byId.get(effectorBoneId);
  const maxLen = Math.max(1, Math.min(8, Math.round(chainLength)));
  while (cur && chain.length < maxLen) {
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return chain;
}

/**
 * Solves IK so the tail of `effectorBoneId` reaches `(targetX, targetY)`.
 * Uses analytical Law-of-Cosines for 2-bone chains (deterministic, flicker-free)
 * and clamped CCD for longer chains.
 */
export function solveRigIkTarget(
  bones: ReadonlyArray<RigBone>,
  poseDeltas: Record<string, RigPoseBoneDelta>,
  effectorBoneId: string,
  targetX: number,
  targetY: number,
  opts?: { chainLength?: number; poleSign?: 1 | -1; iterations?: number }
): Record<string, RigPoseBoneDelta> {
  const next: Record<string, RigPoseBoneDelta> = {};
  for (const [k, v] of Object.entries(poseDeltas)) next[k] = { ...v };

  const chainLen = opts?.chainLength ?? 2;
  const poleSign: 1 | -1 = opts?.poleSign ?? 1;
  const chain = getBoneChain(bones, effectorBoneId, chainLen);
  if (chain.length === 0) return next;

  const byId = new Map<string, RigBone>();
  for (const b of bones) byId.set(b.id, b);

  if (chain.length === 2) {
    const [b0, b1] = chain;
    const fk = solveRigForwardKinematics(bones, next);
    const p0 = fk.pose.get(b0.id)!;
    const parentWorldAngle =
      b0.parentId && fk.pose.has(b0.parentId) ? fk.pose.get(b0.parentId)!.worldAngle : 0;

    const L0 = Math.max(1, finite(b0.length, 40));
    const L1 = Math.max(1, finite(b1.length, 40));
    const dx = targetX - p0.headX;
    const dy = targetY - p0.headY;
    const rawDist = Math.hypot(dx, dy);
    const minReach = Math.abs(L0 - L1) + 0.001;
    const maxReach = L0 + L1 - 0.001;
    const d = clamp(rawDist, minReach, maxReach);
    const baseAngle = Math.atan2(dy, dx);

    const cosA = clamp((L0 * L0 + d * d - L1 * L1) / (2 * L0 * d), -1, 1);
    const cosB = clamp((L0 * L0 + L1 * L1 - d * d) / (2 * L0 * L1), -1, 1);
    const angA = Math.acos(cosA);
    const angB = Math.acos(cosB);

    const worldA0 = baseAngle - poleSign * angA;
    const localA1 = poleSign * (Math.PI - angB);

    const d0 = clampBoneAngleDelta(b0, wrapAngleRad(worldA0 - parentWorldAngle - b0.restAngle));
    const d1 = clampBoneAngleDelta(b1, wrapAngleRad(localA1 - b1.restAngle));
    next[b0.id] = { ...(next[b0.id] ?? { angleDelta: 0 }), angleDelta: d0 };
    next[b1.id] = { ...(next[b1.id] ?? { angleDelta: 0 }), angleDelta: d1 };
    return next;
  }

  // General clamped CCD fallback for 1-bone or 3+-bone chains
  const iters = clamp(Math.round(opts?.iterations ?? 12), 1, 32);
  for (let iter = 0; iter < iters; iter++) {
    for (let ci = chain.length - 1; ci >= 0; ci--) {
      const bone = chain[ci];
      const fk = solveRigForwardKinematics(bones, next);
      const bWorld = fk.pose.get(bone.id)!;
      const effWorld = fk.pose.get(effectorBoneId)!;
      const curAngle = Math.atan2(effWorld.tailY - bWorld.headY, effWorld.tailX - bWorld.headX);
      const tgtAngle = Math.atan2(targetY - bWorld.headY, targetX - bWorld.headX);
      const step = shortestAngleDelta(curAngle, tgtAngle);
      const curDelta = next[bone.id]?.angleDelta ?? 0;
      const nextDelta = clampBoneAngleDelta(bone, curDelta + step);
      next[bone.id] = { ...(next[bone.id] ?? { angleDelta: 0 }), angleDelta: nextDelta };
    }
    const check = solveRigForwardKinematics(bones, next).pose.get(effectorBoneId)!;
    if (Math.hypot(check.tailX - targetX, check.tailY - targetY) < 0.25) break;
  }
  return next;
}

/**
 * Applies any locked foot pins on top of the current FK pose using matching IK chains.
 */
export function solveRigWithFootPins(
  rig: SkeletonRigMeta,
  poseDeltas: Record<string, RigPoseBoneDelta>,
  footPins?: ReadonlyArray<RigFootPin>
): Record<string, RigPoseBoneDelta> {
  if (!footPins || footPins.length === 0) return poseDeltas;
  let cur = { ...poseDeltas };
  for (const pin of footPins) {
    if (!pin.locked) continue;
    const ik = rig.ikChains.find((c) => c.enabled && c.effectorBoneId === pin.boneId);
    cur = solveRigIkTarget(rig.bones, cur, pin.boneId, pin.worldX, pin.worldY, {
      chainLength: ik?.chainLength ?? 2,
      poleSign: ik?.poleSign ?? 1,
    });
  }
  return cur;
}

export function evaluateRigZOrderAt(rig: SkeletonRigMeta | null | undefined, frame: number): Record<string, number> {
  let last: RigPoseKeyframe | undefined;
  if (rig?.enabled) {
    for (const key of rig.keyframes ?? []) {
      if (key.zOrder && key.frame <= frame && (!last || last.frame <= key.frame)) last = key;
    }
  }
  return { ...last?.zOrder };
}

/** Back to front, preserving the original order for equal offsets. */
export function sortBoundLayerIdsByRigZOrder(layerIds: readonly string[], zOrder: Record<string, number>): string[] {
  return [...layerIds].sort((a, b) => finite(zOrder[a]) - finite(zOrder[b]));
}

function sortRigKeyframes(kfs: ReadonlyArray<RigPoseKeyframe>): ReadonlyArray<RigPoseKeyframe> {
  for (let i = 1; i < kfs.length; i++) {
    if (kfs[i].frame < kfs[i - 1].frame) {
      return [...kfs].sort((a, b) => a.frame - b.frame);
    }
  }
  return kfs;
}

/**
 * Evaluates the interpolated skeleton pose at a given (possibly fractional) timeline frame.
 * Uses `evaluateEasing` from `./keyframes` and shortest-arc angular interpolation.
 */
export function evaluateRigPoseAt(
  rig: SkeletonRigMeta | null | undefined,
  frame: number
): {
  active: boolean;
  zOrder: Record<string, number>;
  poseDeltas: Record<string, RigPoseBoneDelta>;
  footPins: RigFootPin[];
  rest: Map<string, SolvedBoneWorld>;
  pose: Map<string, SolvedBoneWorld>;
} {
  if (!rig || !rig.enabled || rig.bones.length === 0) {
    return {
      active: false,
      zOrder: {},
      poseDeltas: {},
      footPins: [],
      rest: new Map(),
      pose: new Map(),
    };
  }

  let poseDeltas: Record<string, RigPoseBoneDelta> = {};
  let footPins: RigFootPin[] = [];
  const kfs = rig.keyframes ?? [];

  if (kfs.length > 0) {
    const sorted = sortRigKeyframes(kfs);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    let k0 = first;
    let k1 = first;
    let e = 0;
    if (frame <= first.frame || sorted.length === 1) {
      k0 = first;
      k1 = first;
      e = 0;
    } else if (frame >= last.frame) {
      k0 = last;
      k1 = last;
      e = 1;
    } else {
      for (let i = 0; i < sorted.length - 1; i++) {
        if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
          k0 = sorted[i];
          k1 = sorted[i + 1];
          break;
        }
      }
      const span = Math.max(1e-6, k1.frame - k0.frame);
      e = evaluateEasing((frame - k0.frame) / span, k0.easing, k0.bezier);
    }

    const boneIds = new Set<string>([
      ...rig.bones.map((b) => b.id),
      ...Object.keys(k0.bones ?? {}),
      ...Object.keys(k1.bones ?? {}),
    ]);
    for (const id of boneIds) {
      const a = k0.bones?.[id];
      const b = k1.bones?.[id];
      const aAng = finite(a?.angleDelta, 0);
      const bAng = finite(b?.angleDelta, 0);
      const ang = aAng + shortestAngleDelta(aAng, bAng) * e;
      const tx = finite(a?.tx, 0) + (finite(b?.tx, 0) - finite(a?.tx, 0)) * e;
      const ty = finite(a?.ty, 0) + (finite(b?.ty, 0) - finite(a?.ty, 0)) * e;
      poseDeltas[id] = {
        angleDelta: ang,
        ...(Math.abs(tx) > 1e-4 || Math.abs(ty) > 1e-4 ? { tx, ty } : {}),
      };
      for (const axis of ['scaleX', 'scaleY'] as const) {
        if (a?.[axis] === undefined && b?.[axis] === undefined) continue;
        const from = clamp(finite(a?.[axis], 1), 0.2, 3);
        const to = clamp(finite(b?.[axis], 1), 0.2, 3);
        poseDeltas[id][axis] = clamp(from + (to - from) * e, 0.2, 3);
      }
    }
    footPins = k0.footPins ?? [];
    poseDeltas = solveRigWithFootPins(rig, poseDeltas, footPins);
  }

  const fk = solveRigForwardKinematics(rig.bones, poseDeltas, rig.constraints);
  const active = kfs.length > 0 || !!rig.constraints?.some(c => c.enabled && c.influence > 0);
  return { active, zOrder: evaluateRigZOrderAt(rig, frame), poseDeltas, footPins, ...fk };
}

/**
 * Generates an 18-bone humanoid skeleton template scaled to `bounds` with 4 IK chains.
 */
export function createHumanoidRigTemplate(bounds: DeformBounds): {
  bones: RigBone[];
  ikChains: RigIkChain[];
} {
  const cx = bounds.minX + bounds.width * 0.5;
  const top = bounds.minY;
  const h = Math.max(120, bounds.height);
  const w = Math.max(60, Math.min(bounds.width, h * 0.6));
  const hipY = top + h * 0.52;

  const bones: RigBone[] = [
    { id: 'pelvis', name: '骨盆', slotTag: 'pelvis', parentId: null, restX: cx, restY: hipY, length: h * 0.08, restAngle: -Math.PI / 2 },
    { id: 'spine', name: '腰椎', slotTag: 'spine', parentId: 'pelvis', restX: 0, restY: 0, length: h * 0.13, restAngle: 0, minAngle: -0.7, maxAngle: 0.7 },
    { id: 'chest', name: '胸腔', slotTag: 'chest', parentId: 'spine', restX: 0, restY: 0, length: h * 0.12, restAngle: 0, minAngle: -0.6, maxAngle: 0.6 },
    { id: 'neck', name: '頸部', slotTag: 'neck', parentId: 'chest', restX: 0, restY: 0, length: h * 0.05, restAngle: 0, minAngle: -0.8, maxAngle: 0.8 },
    { id: 'head', name: '頭部', slotTag: 'head', parentId: 'neck', restX: 0, restY: 0, length: h * 0.12, restAngle: 0, minAngle: -0.9, maxAngle: 0.9 },

    // Left arm (A-pose pointing down-left)
    { id: 'arm_L', name: '左大臂', slotTag: 'arm_L', parentId: 'chest', restX: 0, restY: 0, offsetX: -h * 0.01, offsetY: -w * 0.24, length: h * 0.17, restAngle: -Math.PI * 0.85, minAngle: -2.4, maxAngle: 2.4 },
    { id: 'forearm_L', name: '左小臂', slotTag: 'forearm_L', parentId: 'arm_L', restX: 0, restY: 0, length: h * 0.16, restAngle: 0.1, minAngle: -0.2, maxAngle: 2.5 },
    { id: 'hand_L', name: '左手', slotTag: 'hand_L', parentId: 'forearm_L', restX: 0, restY: 0, length: h * 0.07, restAngle: 0, minAngle: -1.2, maxAngle: 1.2 },

    // Right arm (A-pose pointing down-right)
    { id: 'arm_R', name: '右大臂', slotTag: 'arm_R', parentId: 'chest', restX: 0, restY: 0, offsetX: -h * 0.01, offsetY: w * 0.24, length: h * 0.17, restAngle: Math.PI * 0.85, minAngle: -2.4, maxAngle: 2.4 },
    { id: 'forearm_R', name: '右小臂', slotTag: 'forearm_R', parentId: 'arm_R', restX: 0, restY: 0, length: h * 0.16, restAngle: -0.1, minAngle: -2.5, maxAngle: 0.2 },
    { id: 'hand_R', name: '右手', slotTag: 'hand_R', parentId: 'forearm_R', restX: 0, restY: 0, length: h * 0.07, restAngle: 0, minAngle: -1.2, maxAngle: 1.2 },

    // Left leg
    { id: 'thigh_L', name: '左大腿', slotTag: 'thigh_L', parentId: 'pelvis', restX: 0, restY: 0, offsetX: -h * 0.08, offsetY: -w * 0.14, length: h * 0.21, restAngle: Math.PI, minAngle: -2.2, maxAngle: 1.2 },
    { id: 'shin_L', name: '左小腿', slotTag: 'shin_L', parentId: 'thigh_L', restX: 0, restY: 0, length: h * 0.21, restAngle: 0.05, minAngle: -0.15, maxAngle: 2.4 },
    { id: 'foot_L', name: '左腳', slotTag: 'foot_L', parentId: 'shin_L', restX: 0, restY: 0, length: h * 0.07, restAngle: -Math.PI / 2, minAngle: -1.0, maxAngle: 1.0 },

    // Right leg
    { id: 'thigh_R', name: '右大腿', slotTag: 'thigh_R', parentId: 'pelvis', restX: 0, restY: 0, offsetX: -h * 0.08, offsetY: w * 0.14, length: h * 0.21, restAngle: Math.PI, minAngle: -1.2, maxAngle: 2.2 },
    { id: 'shin_R', name: '右小腿', slotTag: 'shin_R', parentId: 'thigh_R', restX: 0, restY: 0, length: h * 0.21, restAngle: -0.05, minAngle: -2.4, maxAngle: 0.15 },
    { id: 'foot_R', name: '右腳', slotTag: 'foot_R', parentId: 'shin_R', restX: 0, restY: 0, length: h * 0.07, restAngle: Math.PI / 2, minAngle: -1.0, maxAngle: 1.0 },
  ];

  // Add clavicle/tail-free balanced bone count = 17, add root hip center marker for 18 total
  bones.unshift({
    id: 'root',
    name: '重心',
    slotTag: 'root',
    parentId: null,
    restX: cx,
    restY: top + h * 0.94,
    length: h * 0.04,
    restAngle: -Math.PI / 2,
  });
  bones[1].parentId = 'root';
  bones[1].offsetX = h * 0.38;
  bones[1].offsetY = 0;
  bones[1].restAngle = 0;

  const ikChains: RigIkChain[] = [
    { id: 'ik_arm_L', name: '左手腕 IK', effectorBoneId: 'forearm_L', chainLength: 2, poleSign: 1, enabled: true },
    { id: 'ik_arm_R', name: '右手腕 IK', effectorBoneId: 'forearm_R', chainLength: 2, poleSign: -1, enabled: true },
    { id: 'ik_leg_L', name: '左腳踝 IK', effectorBoneId: 'shin_L', chainLength: 2, poleSign: 1, enabled: true },
    { id: 'ik_leg_R', name: '右腳踝 IK', effectorBoneId: 'shin_R', chainLength: 2, poleSign: -1, enabled: true },
  ];

  return { bones, ikChains };
}

/**
 * Generates a 16-bone quadruped skeleton template scaled to `bounds` with 4 leg IK chains.
 */
export function createQuadrupedRigTemplate(bounds: DeformBounds): {
  bones: RigBone[];
  ikChains: RigIkChain[];
} {
  const cx = bounds.minX + bounds.width * 0.5;
  const cy = bounds.minY + bounds.height * 0.45;
  const w = Math.max(140, bounds.width);
  const h = Math.max(100, bounds.height);

  const bones: RigBone[] = [
    { id: 'pelvis', name: '骨盆', slotTag: 'pelvis', parentId: null, restX: cx - w * 0.18, restY: cy, length: w * 0.14, restAngle: 0 },
    { id: 'spine', name: '背脊', slotTag: 'spine', parentId: 'pelvis', restX: 0, restY: 0, length: w * 0.16, restAngle: 0, minAngle: -0.6, maxAngle: 0.6 },
    { id: 'chest', name: '胸腔', slotTag: 'chest', parentId: 'spine', restX: 0, restY: 0, length: w * 0.12, restAngle: -0.1, minAngle: -0.6, maxAngle: 0.6 },
    { id: 'neck', name: '頸部', slotTag: 'neck', parentId: 'chest', restX: 0, restY: 0, length: w * 0.11, restAngle: -0.65, minAngle: -1.0, maxAngle: 1.0 },
    { id: 'head', name: '頭部', slotTag: 'head', parentId: 'neck', restX: 0, restY: 0, length: w * 0.13, restAngle: 0.65, minAngle: -1.0, maxAngle: 1.0 },

    { id: 'tail_1', name: '尾巴 1', slotTag: 'tail_1', parentId: 'pelvis', restX: 0, restY: 0, offsetX: -w * 0.14, offsetY: 0, length: w * 0.12, restAngle: -Math.PI * 0.85, minAngle: -1.2, maxAngle: 1.2 },
    { id: 'tail_2', name: '尾巴 2', slotTag: 'tail_2', parentId: 'tail_1', restX: 0, restY: 0, length: w * 0.12, restAngle: -0.25, minAngle: -1.2, maxAngle: 1.2 },

    // Back legs
    { id: 'thigh_L', name: '左後大腿', slotTag: 'thigh_L', parentId: 'pelvis', restX: 0, restY: 0, offsetX: -w * 0.11, offsetY: 4, length: h * 0.24, restAngle: Math.PI * 0.55, minAngle: -1.5, maxAngle: 1.5 },
    { id: 'shin_L', name: '左後小腿', slotTag: 'shin_L', parentId: 'thigh_L', restX: 0, restY: 0, length: h * 0.24, restAngle: -0.18, minAngle: -2.0, maxAngle: 0.4 },
    { id: 'thigh_R', name: '右後大腿', slotTag: 'thigh_R', parentId: 'pelvis', restX: 0, restY: 0, offsetX: -w * 0.06, offsetY: 8, length: h * 0.24, restAngle: Math.PI * 0.52, minAngle: -1.5, maxAngle: 1.5 },
    { id: 'shin_R', name: '右後小腿', slotTag: 'shin_R', parentId: 'thigh_R', restX: 0, restY: 0, length: h * 0.24, restAngle: -0.15, minAngle: -2.0, maxAngle: 0.4 },

    // Front legs
    { id: 'arm_L', name: '左前上臂', slotTag: 'arm_L', parentId: 'chest', restX: 0, restY: 0, offsetX: -w * 0.03, offsetY: 6, length: h * 0.23, restAngle: Math.PI * 0.52, minAngle: -1.5, maxAngle: 1.5 },
    { id: 'forearm_L', name: '左前小腿', slotTag: 'forearm_L', parentId: 'arm_L', restX: 0, restY: 0, length: h * 0.23, restAngle: 0.1, minAngle: -0.3, maxAngle: 2.0 },
    { id: 'arm_R', name: '右前上臂', slotTag: 'arm_R', parentId: 'chest', restX: 0, restY: 0, offsetX: -w * 0.08, offsetY: 10, length: h * 0.23, restAngle: Math.PI * 0.5, minAngle: -1.5, maxAngle: 1.5 },
    { id: 'forearm_R', name: '右前小腿', slotTag: 'forearm_R', parentId: 'arm_R', restX: 0, restY: 0, length: h * 0.23, restAngle: 0.1, minAngle: -0.3, maxAngle: 2.0 },
    { id: 'jaw', name: '下顎', slotTag: 'jaw', parentId: 'head', restX: 0, restY: 0, offsetX: -w * 0.06, offsetY: h * 0.03, length: w * 0.08, restAngle: 0.2, minAngle: -0.1, maxAngle: 0.8 },
  ];

  const ikChains: RigIkChain[] = [
    { id: 'ik_back_L', name: '左後足 IK', effectorBoneId: 'shin_L', chainLength: 2, poleSign: -1, enabled: true },
    { id: 'ik_back_R', name: '右後足 IK', effectorBoneId: 'shin_R', chainLength: 2, poleSign: -1, enabled: true },
    { id: 'ik_front_L', name: '左前足 IK', effectorBoneId: 'forearm_L', chainLength: 2, poleSign: 1, enabled: true },
    { id: 'ik_front_R', name: '右前足 IK', effectorBoneId: 'forearm_R', chainLength: 2, poleSign: 1, enabled: true },
  ];

  return { bones, ikChains };
}

function distToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x0, py - y0);
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

/**
 * Computes smooth automatic bone weights (top-4 bones per vertex, Gaussian falloff + 3 Laplacian
 * smoothing passes over mesh adjacency) so joints bend smoothly without sharp creases.
 */
export function computeAutoSkinWeights(
  restPositions: Float32Array,
  indices: Uint32Array,
  bones: ReadonlyArray<RigBone>,
  falloffScale = 0.65
): { boneIds: string[]; boneIndices: Uint16Array; boneWeights: Float32Array } {
  const vCount = restPositions.length / 2;
  const bCount = bones.length;
  const boneIds = bones.map((b) => b.id);
  const boneIndices = new Uint16Array(vCount * SKIN_INFLUENCES_PER_VERTEX);
  const boneWeights = new Float32Array(vCount * SKIN_INFLUENCES_PER_VERTEX);
  if (vCount === 0 || bCount === 0) return { boneIds, boneIndices, boneWeights };

  const fk = solveRigForwardKinematics(bones, {});
  const dense = new Float32Array(vCount * bCount);

  const avgLen =
    bones.reduce((acc, b) => acc + Math.max(8, finite(b.length, 40)), 0) / Math.max(1, bCount);
  const sigma = Math.max(10, avgLen * clamp(falloffScale, 0.25, 2));
  const invTwoSigSq = 1 / (2 * sigma * sigma);

  for (let v = 0; v < vCount; v++) {
    const px = restPositions[v * 2];
    const py = restPositions[v * 2 + 1];
    let minDist = Infinity;
    for (let b = 0; b < bCount; b++) {
      const w = fk.rest.get(bones[b].id)!;
      const d = distToSegment(px, py, w.headX, w.headY, w.tailX, w.tailY);
      if (d < minDist) minDist = d;
    }
    let sum = 0;
    const row = v * bCount;
    for (let b = 0; b < bCount; b++) {
      const w = fk.rest.get(bones[b].id)!;
      const d = distToSegment(px, py, w.headX, w.headY, w.tailX, w.tailY);
      // Relative distance sharpening keeps distal limbs clean while keeping joints smooth
      const rel = d - minDist;
      const val = Math.exp(-rel * rel * invTwoSigSq) / Math.pow(d + sigma * 0.2, 2);
      dense[row + b] = val;
      sum += val;
    }
    if (sum > 0) {
      const inv = 1 / sum;
      for (let b = 0; b < bCount; b++) dense[row + b] *= inv;
    } else {
      dense[row] = 1;
    }
  }

  // Build vertex adjacency for Laplacian smoothing across the mesh
  const adj: number[][] = Array.from({ length: vCount }, () => []);
  const adjSets: Set<number>[] = Array.from({ length: vCount }, () => new Set());
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    adjSets[a].add(b).add(c);
    adjSets[b].add(a).add(c);
    adjSets[c].add(a).add(b);
  }
  for (let v = 0; v < vCount; v++) adj[v] = [...adjSets[v]];

  let cur = dense;
  let tmp = new Float32Array(vCount * bCount);
  for (let pass = 0; pass < 3; pass++) {
    for (let v = 0; v < vCount; v++) {
      const nb = adj[v];
      const row = v * bCount;
      if (nb.length === 0) {
        for (let b = 0; b < bCount; b++) tmp[row + b] = cur[row + b];
        continue;
      }
      const invNb = 1 / nb.length;
      for (let b = 0; b < bCount; b++) {
        let avg = 0;
        for (let j = 0; j < nb.length; j++) avg += cur[nb[j] * bCount + b];
        tmp[row + b] = cur[row + b] * 0.55 + avg * invNb * 0.45;
      }
    }
    const swap = cur;
    cur = tmp;
    tmp = swap;
  }

  // Pack top-4 influences per vertex, normalized to sum to 1
  const pairs: Array<{ idx: number; w: number }> = new Array(bCount);
  for (let v = 0; v < vCount; v++) {
    const row = v * bCount;
    for (let b = 0; b < bCount; b++) pairs[b] = { idx: b, w: cur[row + b] };
    pairs.sort((a, b) => b.w - a.w);
    const keep = Math.min(SKIN_INFLUENCES_PER_VERTEX, bCount);
    let sum = 0;
    for (let k = 0; k < keep; k++) sum += Math.max(0, pairs[k].w);
    const outRow = v * SKIN_INFLUENCES_PER_VERTEX;
    if (sum > 0) {
      const inv = 1 / sum;
      for (let k = 0; k < keep; k++) {
        boneIndices[outRow + k] = pairs[k].idx;
        boneWeights[outRow + k] = Math.max(0, pairs[k].w) * inv;
      }
    } else {
      boneIndices[outRow] = 0;
      boneWeights[outRow] = 1;
    }
  }

  return { boneIds, boneIndices, boneWeights };
}

/**
 * Angle-preserving 2D skinning (dual-quaternion equivalent in 2D):
 * For each vertex, blends rigid rotation deltas around a weighted joint pivot using
 * shortest-arc unit-vector summation so bending an elbow 120° produces a smooth rounded
 * outer arc with zero candy-wrapper collapse or inverted triangles.
 */
export function deformSkinnedMesh(
  skin: RigSkinAttachmentData,
  boneRestWorlds: ReadonlyMap<string, SolvedBoneWorld>,
  bonePoseWorlds: ReadonlyMap<string, SolvedBoneWorld>,
  bones?: ReadonlyArray<RigBone>,
  out?: Float32Array
): Float32Array {
  const vCount = skin.vertexCount;
  const dst = out && out.length === vCount * 2 ? out : new Float32Array(vCount * 2);
  const rest = skin.restPositions;
  const bIds = skin.boneIds;
  const bCount = bIds.length;
  if (vCount === 0 || bCount === 0) {
    dst.set(rest);
    return dst;
  }

  const parentById = new Map<string, string | null>();
  if (bones) {
    for (const b of bones) parentById.set(b.id, b.parentId);
  }

  const restHeadsX = new Float32Array(bCount);
  const restHeadsY = new Float32Array(bCount);
  const poseHeadsX = new Float32Array(bCount);
  const poseHeadsY = new Float32Array(bCount);
  const deltaAngles = new Float32Array(bCount);
  const deltaAffines: Affine2D[] = new Array(bCount);
  const scaled = new Set<number>();

  let anyMoved = false;
  for (let i = 0; i < bCount; i++) {
    const id = bIds[i];
    const r = boneRestWorlds.get(id);
    const p = bonePoseWorlds.get(id);
    if (!r || !p) {
      deltaAffines[i] = IDENTITY_AFFINE;
      continue;
    }
    restHeadsX[i] = r.headX;
    restHeadsY[i] = r.headY;
    poseHeadsX[i] = p.headX;
    poseHeadsY[i] = p.headY;
    deltaAngles[i] = p.angleDelta;
    deltaAffines[i] = p.deltaMatrix;
    if ((p.scaleX ?? 1) !== 1 || (p.scaleY ?? 1) !== 1) scaled.add(i);
    if (!p.deltaMatrix.isIdentity) anyMoved = true;
  }

  if (!anyMoved) {
    dst.set(rest);
    return dst;
  }

  const idToSlot = new Map<string, number>();
  for (let i = 0; i < bCount; i++) idToSlot.set(bIds[i], i);

  for (let v = 0; v < vCount; v++) {
    const rx = rest[v * 2];
    const ry = rest[v * 2 + 1];
    const base = v * SKIN_INFLUENCES_PER_VERTEX;

    // Blend rigid bone positions for translation & smooth pivot, and circular-blend angle delta
    let sinSum = 0;
    let cosSum = 0;
    let domSlot = -1;
    let domW = -1;
    let totalW = 0;
    let useScale = false;

    // Check if an active child bone shares this vertex with its parent (exact joint arc center!)
    let jointSlot = -1;
    let jointWeight = 0;
    for (let k = 0; k < SKIN_INFLUENCES_PER_VERTEX; k++) {
      const w = skin.boneWeights[base + k];
      if (w <= 1e-5) continue;
      const bi = skin.boneIndices[base + k];
      if (bi >= bCount) continue;
      totalW += w;
      if (scaled.size && scaled.has(bi)) useScale = true;
      const a = deltaAngles[bi];
      sinSum += w * Math.sin(a);
      cosSum += w * Math.cos(a);
      if (w > domW) {
        domW = w;
        domSlot = bi;
      }
      if (parentById.size > 0) {
        const pid = parentById.get(bIds[bi]);
        if (pid) {
          const pSlot = idToSlot.get(pid);
          if (pSlot !== undefined) {
            for (let m = 0; m < SKIN_INFLUENCES_PER_VERTEX; m++) {
              if (skin.boneIndices[base + m] === pSlot && skin.boneWeights[base + m] > 1e-4) {
                if (w > jointWeight) {
                  jointWeight = w;
                  jointSlot = bi;
                }
              }
            }
          }
        }
      }
    }

    if (totalW <= 1e-6 || domSlot < 0) {
      dst[v * 2] = rx;
      dst[v * 2 + 1] = ry;
      continue;
    }

    // Single dominant bone shortcut (exact rigid motion)
    if (domW >= 0.999) {
      const m = deltaAffines[domSlot];
      dst[v * 2] = m.a * rx + m.c * ry + m.tx;
      dst[v * 2 + 1] = m.b * rx + m.d * ry + m.ty;
      continue;
    }

    // A circular angle blend cannot represent anisotropic stretch.
    if (useScale) {
      let x = 0, y = 0;
      for (let k = 0; k < SKIN_INFLUENCES_PER_VERTEX; k++) {
        const w = skin.boneWeights[base + k];
        const m = deltaAffines[skin.boneIndices[base + k]];
        if (w <= 1e-5 || !m) continue;
        x += w * (m.a * rx + m.c * ry + m.tx);
        y += w * (m.b * rx + m.d * ry + m.ty);
      }
      dst[v * 2] = x / totalW;
      dst[v * 2 + 1] = y / totalW;
      continue;
    }
    const blendedAngle = Math.atan2(sinSum, cosSum);
    const cosB = Math.cos(blendedAngle);
    const sinB = Math.sin(blendedAngle);

    // Choose arc center: when a vertex bridges parent+child, pivot directly at the child joint head
    let rcx = 0;
    let rcy = 0;
    let pcx = 0;
    let pcy = 0;
    if (jointSlot >= 0) {
      rcx = restHeadsX[jointSlot];
      rcy = restHeadsY[jointSlot];
      pcx = poseHeadsX[jointSlot];
      pcy = poseHeadsY[jointSlot];
    } else {
      const inv = 1 / totalW;
      for (let k = 0; k < SKIN_INFLUENCES_PER_VERTEX; k++) {
        const w = skin.boneWeights[base + k];
        if (w <= 1e-5) continue;
        const bi = skin.boneIndices[base + k];
        if (bi >= bCount) continue;
        rcx += w * restHeadsX[bi] * inv;
        rcy += w * restHeadsY[bi] * inv;
        pcx += w * poseHeadsX[bi] * inv;
        pcy += w * poseHeadsY[bi] * inv;
      }
    }

    const lx = rx - rcx;
    const ly = ry - rcy;
    dst[v * 2] = pcx + cosB * lx - sinB * ly;
    dst[v * 2 + 1] = pcy + sinB * lx + cosB * ly;
  }

  return dst;
}

/**
 * Packs a `RigSkinAttachmentData` into a compact `LSKN` v1 binary buffer.
 */
export function packRigSkinAttachment(data: RigSkinAttachmentData): Uint8Array {
  const vCount = Math.max(0, data.vertexCount | 0);
  const tCount = Math.max(0, data.triangleCount | 0);
  const boneIdsJson = new TextEncoder().encode(JSON.stringify(data.boneIds));
  const paddedJsonLen = (boneIdsJson.byteLength + 3) & ~3;

  const totalBytes =
    LSKN_HEADER_BYTES +
    paddedJsonLen +
    vCount * 2 * 4 + // restPositions
    vCount * 2 * 4 + // uvs
    tCount * 3 * 4 + // indices
    vCount * SKIN_INFLUENCES_PER_VERTEX * 2 + // boneIndices (Uint16)
    vCount * SKIN_INFLUENCES_PER_VERTEX * 4; // boneWeights (Float32)

  // Ensure 4-byte alignment for Float32Arrays after Uint16Array (4 * 2 = 8 bytes/vertex, always 4-byte aligned!)
  const buf = new ArrayBuffer(totalBytes);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  u8[0] = LSKN_MAGIC[0];
  u8[1] = LSKN_MAGIC[1];
  u8[2] = LSKN_MAGIC[2];
  u8[3] = LSKN_MAGIC[3];
  dv.setUint32(4, LSKN_VERSION, true);
  dv.setUint32(8, vCount, true);
  dv.setUint32(12, tCount, true);
  dv.setUint32(16, data.boneIds.length, true);
  dv.setUint32(20, boneIdsJson.byteLength, true);

  let offset = LSKN_HEADER_BYTES;
  u8.set(boneIdsJson, offset);
  offset += paddedJsonLen;

  new Float32Array(buf, offset, vCount * 2).set(data.restPositions);
  offset += vCount * 2 * 4;
  new Float32Array(buf, offset, vCount * 2).set(data.uvs);
  offset += vCount * 2 * 4;
  new Uint32Array(buf, offset, tCount * 3).set(data.indices);
  offset += tCount * 3 * 4;
  new Uint16Array(buf, offset, vCount * SKIN_INFLUENCES_PER_VERTEX).set(data.boneIndices);
  offset += vCount * SKIN_INFLUENCES_PER_VERTEX * 2;
  new Float32Array(buf, offset, vCount * SKIN_INFLUENCES_PER_VERTEX).set(data.boneWeights);

  return u8;
}

/**
 * Unpacks an `LSKN` v1 binary buffer back into typed arrays. Returns `null` on invalid data.
 */
export function unpackRigSkinAttachment(bytes: Uint8Array | null | undefined): RigSkinAttachmentData | null {
  if (!bytes || bytes.byteLength < LSKN_HEADER_BYTES) return null;
  if (
    bytes[0] !== LSKN_MAGIC[0] ||
    bytes[1] !== LSKN_MAGIC[1] ||
    bytes[2] !== LSKN_MAGIC[2] ||
    bytes[3] !== LSKN_MAGIC[3]
  ) {
    return null;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(4, true) !== LSKN_VERSION) return null;
  const vCount = dv.getUint32(8, true);
  const tCount = dv.getUint32(12, true);
  const jsonLen = dv.getUint32(20, true);
  const paddedJsonLen = (jsonLen + 3) & ~3;

  const expected =
    LSKN_HEADER_BYTES +
    paddedJsonLen +
    vCount * 2 * 4 +
    vCount * 2 * 4 +
    tCount * 3 * 4 +
    vCount * SKIN_INFLUENCES_PER_VERTEX * 2 +
    vCount * SKIN_INFLUENCES_PER_VERTEX * 4;
  if (expected !== bytes.byteLength) return null;

  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const copyU8 = new Uint8Array(copy);
  let offset = LSKN_HEADER_BYTES;
  let boneIds: string[] = [];
  try {
    const parsed = JSON.parse(new TextDecoder().decode(copyU8.subarray(offset, offset + jsonLen)));
    if (!Array.isArray(parsed)) return null;
    boneIds = parsed.map(String);
  } catch {
    return null;
  }
  offset += paddedJsonLen;

  const restPositions = new Float32Array(copy, offset, vCount * 2);
  offset += vCount * 2 * 4;
  const uvs = new Float32Array(copy, offset, vCount * 2);
  offset += vCount * 2 * 4;
  const indices = new Uint32Array(copy, offset, tCount * 3);
  offset += tCount * 3 * 4;
  const boneIndices = new Uint16Array(copy, offset, vCount * SKIN_INFLUENCES_PER_VERTEX);
  offset += vCount * SKIN_INFLUENCES_PER_VERTEX * 2;
  const boneWeights = new Float32Array(copy, offset, vCount * SKIN_INFLUENCES_PER_VERTEX);

  return { vertexCount: vCount, triangleCount: tCount, boneIds, restPositions, uvs, indices, boneIndices, boneWeights };
}

/**
 * Deterministic string signature for a rig state at a given frame (used by `frameSignature` / `exportSegments`).
 */
export function rigStateSignature(rig: SkeletonRigMeta | null | undefined, frame: number): string {
  if (!rig || !rig.enabled || rig.bones.length === 0) return '';
  const ev = evaluateRigPoseAt(rig, frame);
  if (!ev.active && !rig.meshDensity && !rig.constraints?.length) return '';
  const parts = rig.bones.map((b) => {
    const d = ev.poseDeltas[b.id];
    const ang = d?.angleDelta ?? 0;
    const tx = d?.tx ?? 0;
    const ty = d?.ty ?? 0;
    return `${b.id}:${ang.toFixed(3)}${Math.abs(tx) > 0.01 || Math.abs(ty) > 0.01 ? `,${tx.toFixed(1)},${ty.toFixed(1)}` : ''}`;
  });
  const scales = Object.entries(ev.poseDeltas).filter(([, d]) => d.scaleX != null || d.scaleY != null);
  if (rig.meshDensity || rig.constraints?.length || scales.length || Object.keys(ev.zOrder).length) {
    parts.push(JSON.stringify([rig.meshDensity, rig.constraints, ev.zOrder, scales]));
  }
  return parts.join(';');
}

export function upsertRigKeyframe(
  keyframes: ReadonlyArray<RigPoseKeyframe>,
  next: RigPoseKeyframe
): RigPoseKeyframe[] {
  const f = Math.max(0, Math.round(next.frame));
  const normalized: RigPoseKeyframe = { ...next, frame: f };
  const idx = keyframes.findIndex((k) => k.frame === f);
  const copy = keyframes.slice();
  if (idx >= 0) {
    if (normalized.zOrder === undefined && copy[idx].zOrder) normalized.zOrder = copy[idx].zOrder;
    copy[idx] = normalized;
  }
  else copy.push(normalized);
  copy.sort((a, b) => a.frame - b.frame);
  return copy;
}

export function removeRigKeyframe(
  keyframes: ReadonlyArray<RigPoseKeyframe>,
  frame: number
): RigPoseKeyframe[] {
  const f = Math.round(frame);
  return keyframes.filter((k) => k.frame !== f);
}

/** Rebuild an existing attachment over its original content bounds. */
export function rebuildRigSkinGrid(
  skin: RigSkinAttachmentData, rig: SkeletonRigMeta, width: number, height: number
): RigSkinAttachmentData {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < skin.restPositions.length; i += 2) {
    const x = skin.restPositions[i], y = skin.restPositions[i + 1];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!skin.vertexCount) return skin;
  const cells = rigMeshGridSteps(rig.meshDensity) / 4;
  const grid = buildSubdividedMeshGrid(
    { minX, minY, width: maxX - minX, height: maxY - minY }, width, height, cells, cells, 4
  );
  const { restPositions, indices, uvs, vertexCount, triangleCount } = grid;
  return { restPositions, indices, uvs, vertexCount, triangleCount,
    ...computeAutoSkinWeights(restPositions, indices, rig.bones) };
}

/**
 * Captures the current pose as a portable `RigPosePreset` tagged with cross-character `slotTag`s.
 */
export function capturePosePreset(
  rig: SkeletonRigMeta,
  poseDeltas: Record<string, RigPoseBoneDelta>,
  name: string
): RigPosePreset {
  return {
    id: `pose-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || 'Pose',
    createdAt: Date.now(),
    template: rig.template,
    bones: rig.bones.map((b) => {
      const d = poseDeltas[b.id];
      return {
        ...(b.slotTag ? { slotTag: b.slotTag } : {}),
        name: b.name,
        angleDelta: finite(d?.angleDelta, 0),
        ...(d?.tx ? { tx: d.tx } : {}),
        ...(d?.ty ? { ty: d.ty } : {}),
      };
    }),
  };
}

function mirrorTagOrName(tag: string): string {
  if (tag.endsWith('_L')) return `${tag.slice(0, -2)}_R`;
  if (tag.endsWith('_R')) return `${tag.slice(0, -2)}_L`;
  if (tag.startsWith('左')) return `右${tag.slice(1)}`;
  if (tag.startsWith('右')) return `左${tag.slice(1)}`;
  return tag;
}

/**
 * Produces a left-right mirrored copy of a pose preset (swaps `_L`/`_R` & negates angles/tx).
 */
export function mirrorPosePreset(preset: RigPosePreset): RigPosePreset {
  return {
    ...preset,
    id: `${preset.id}-mirror`,
    bones: preset.bones.map((b) => ({
      ...b,
      ...(b.slotTag ? { slotTag: mirrorTagOrName(b.slotTag) } : {}),
      name: mirrorTagOrName(b.name),
      angleDelta: -finite(b.angleDelta, 0),
      ...(b.tx ? { tx: -b.tx } : {}),
      ...(b.ty ? { ty: b.ty } : {}),
    })),
  };
}

/**
 * Applies a pose preset to any target rig by matching `slotTag` first, then normalized bone name.
 */
export function applyPosePresetToRig(
  targetRig: SkeletonRigMeta,
  preset: RigPosePreset
): Record<string, RigPoseBoneDelta> {
  const bySlot = new Map<string, RigPosePreset['bones'][number]>();
  const byName = new Map<string, RigPosePreset['bones'][number]>();
  for (const pb of preset.bones) {
    if (pb.slotTag) bySlot.set(pb.slotTag.toLowerCase(), pb);
    byName.set(pb.name.trim().toLowerCase(), pb);
  }
  const out: Record<string, RigPoseBoneDelta> = {};
  for (const bone of targetRig.bones) {
    const match =
      (bone.slotTag ? bySlot.get(bone.slotTag.toLowerCase()) : undefined) ??
      byName.get(bone.name.trim().toLowerCase());
    if (!match) continue;
    out[bone.id] = {
      angleDelta: clampBoneAngleDelta(bone, finite(match.angleDelta, 0)),
      ...(match.tx ? { tx: match.tx } : {}),
      ...(match.ty ? { ty: match.ty } : {}),
    };
  }
  return out;
}
