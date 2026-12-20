/**
 * Pure 3D surface-snapping & floor-plane movement maths.
 * Supports snapping any 3D object (including rotated props or center-origin imported models)
 * cleanly onto either the default horizon floor (Y = 0) or the top surface of any underlying
 * 3D building floor / stair / table mesh without floating or clipping.
 */
import type { Vec3 } from './scene3d';

const DEG = Math.PI / 180;

/**
 * Given an object's current `position.y`, its world-space bounding box `[worldMinY, worldMaxY]`,
 * and all downward raycast hit heights on other visible meshes, compute the exact new `position.y`
 * so the object's lowest point rests flush on the highest valid supporting surface (or `floorY`).
 */
export function resolveSnapTargetY(opts: {
  currentPosY: number;
  worldMinY: number;
  worldMaxY: number;
  hitYs: readonly number[];
  floorY?: number;
}): number {
  const floorY = opts.floorY ?? 0;
  const bottomOffset = opts.worldMinY - opts.currentPosY;
  // Ignore ceilings / roofs above the object's top; allow stepping onto surfaces slightly above current bottom
  const maxAcceptY = opts.worldMaxY + 0.15;
  let supportY = floorY;
  let foundMeshSurface = false;
  for (const y of opts.hitYs) {
    if (!Number.isFinite(y)) continue;
    if (y > maxAcceptY) continue;
    if (!foundMeshSurface || y > supportY) {
      supportY = y;
      foundMeshSurface = true;
    }
  }
  // If a supporting mesh lies below the default floor (e.g. a sunken pit), still allow snapping down to it;
  // otherwise floorY (0) acts as the default horizon plane when no mesh is hit.
  const finalSupport = foundMeshSurface ? Math.max(floorY, supportY) : floorY;
  return Math.round((finalSupport - bottomOffset) * 1000) / 1000;
}

/**
 * Compute camera-aligned horizontal XZ movement delta for "keep on floor plane" dragging.
 * Rightward screen drag moves along camera-right on XZ; upward screen drag pushes forward along camera-forward on XZ.
 */
export function computePlaneMoveXZ(opts: {
  startPos: Vec3;
  dx: number;
  dy: number;
  cameraYawDeg: number;
  cameraQuarter: number;
  sensitivity?: number;
}): [number, number] {
  const sens = opts.sensitivity ?? 0.016;
  const heading = -(opts.cameraYawDeg + 90 * opts.cameraQuarter) * DEG;
  const forwardX = -Math.sin(heading);
  const forwardZ = -Math.cos(heading);
  const rightX = Math.cos(heading);
  const rightZ = -Math.sin(heading);
  const nx = opts.startPos[0] + opts.dx * sens * rightX - opts.dy * sens * forwardX;
  const nz = opts.startPos[2] + opts.dx * sens * rightZ - opts.dy * sens * forwardZ;
  return [Math.round(nx * 1000) / 1000, Math.round(nz * 1000) / 1000];
}

/**
 * Compute camera forward/backward dolly position along the camera's current horizontal heading.
 */
export function computeCameraDollyXZ(opts: {
  startCamX: number;
  startCamZ: number;
  dy: number;
  cameraYawDeg: number;
  cameraQuarter: number;
  sensitivity?: number;
}): [number, number] {
  const sens = opts.sensitivity ?? 0.02;
  const heading = -(opts.cameraYawDeg + 90 * opts.cameraQuarter) * DEG;
  const forwardX = -Math.sin(heading);
  const forwardZ = -Math.cos(heading);
  // Dragging up (dy < 0) moves camera closer (forward); dragging down moves camera back
  const nx = opts.startCamX - opts.dy * sens * forwardX;
  const nz = opts.startCamZ - opts.dy * sens * forwardZ;
  return [Math.round(nx * 1000) / 1000, Math.round(nz * 1000) / 1000];
}

/** Snap an angle in degrees to increments of `stepDeg` (e.g. 15°) when Shift is held. */
export function snapAngleDeg(angleDeg: number, stepDeg = 15): number {
  return Math.round(angleDeg / stepDeg) * stepDeg;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Shift an object's local pivot to `nextPivot` while compensating `position` so the rendered
 * geometry stays visually fixed in world space (ideal for moving a door's pivot to its hinge).
 * Uses Three.js default 'XYZ' Euler order: M = Rx(rx) * Ry(ry) * Rz(rz).
 */
export function shiftPivotKeepInPlace(opts: {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  currentPivot?: Vec3;
  nextPivot: Vec3;
}): { position: Vec3; pivot?: Vec3 } {
  const p0: Vec3 = opts.currentPivot ?? [0, 0, 0];
  const p1: Vec3 = [round3(opts.nextPivot[0]), round3(opts.nextPivot[1]), round3(opts.nextPivot[2])];
  const dx = (p1[0] - p0[0]) * opts.scale[0];
  const dy = (p1[1] - p0[1]) * opts.scale[1];
  const dz = (p1[2] - p0[2]) * opts.scale[2];

  const rx = opts.rotation[0] * DEG;
  const ry = opts.rotation[1] * DEG;
  const rz = opts.rotation[2] * DEG;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // Rz(rz) * d
  const x1 = dx * cz - dy * sz;
  const y1 = dx * sz + dy * cz;
  const z1 = dz;
  // Ry(ry) * v1
  const x2 = x1 * cy + z1 * sy;
  const y2 = y1;
  const z2 = -x1 * sy + z1 * cy;
  // Rx(rx) * v2
  const wx = x2;
  const wy = y2 * cx - z2 * sx;
  const wz = y2 * sx + z2 * cx;

  const isZero = p1[0] === 0 && p1[1] === 0 && p1[2] === 0;
  return {
    position: [round3(opts.position[0] + wx), round3(opts.position[1] + wy), round3(opts.position[2] + wz)],
    pivot: isZero ? undefined : p1,
  };
}

export interface BoxBounds3D {
  objId: string;
  name: string;
  min: Vec3;
  max: Vec3;
  /** World-space pivot position of the owning object */
  pivotWorld: Vec3;
}

export interface SnapGuide3D {
  kind: 'face' | 'pivot' | 'grid';
  axis: 'x' | 'y' | 'z' | 'xyz';
  point: Vec3;
  targetName?: string;
}

export interface MagneticSnapResult {
  position: Vec3;
  guides: SnapGuide3D[];
  snapped: boolean;
}

function intervalsOverlap(aMin: number, aMax: number, bMin: number, bMax: number, pad = 0.04): boolean {
  return aMax >= bMin - pad && aMin <= bMax + pad;
}

/**
 * Magnetic 3D snapping for live object dragging:
 * 1. Optional pivot-to-pivot snapping (aligns the moving object's world pivot with another object's pivot).
 * 2. Face-to-face surface snapping across all 6 box faces (±X / ±Y / ±Z) with anti-penetration MTV push-out
 *    so props rest flush against walls, tabletops, shelves, and floors without clipping.
 * 3. Optional ground-floor (Y=0) clamp and floor grid snapping.
 */
export function computeMagneticSnap(opts: {
  candidatePos: Vec3;
  minOffset: Vec3;
  maxOffset: Vec3;
  others: readonly BoxBounds3D[];
  snapFace?: boolean;
  snapPivot?: boolean;
  snapGrid?: boolean;
  preventPenetration?: boolean;
  lockY?: boolean;
  faceThreshold?: number;
  pivotThreshold?: number;
  gridStep?: number;
  floorY?: number;
}): MagneticSnapResult {
  const snapFace = opts.snapFace ?? true;
  const snapPivot = opts.snapPivot ?? true;
  const snapGrid = opts.snapGrid ?? false;
  const preventPenetration = opts.preventPenetration ?? true;
  const lockY = opts.lockY ?? false;
  const faceThr = opts.faceThreshold ?? 0.18;
  const pivotThr = opts.pivotThreshold ?? 0.22;
  const gridStep = opts.gridStep ?? 0.25;
  const floorY = opts.floorY ?? 0;

  const pos: Vec3 = [opts.candidatePos[0], opts.candidatePos[1], opts.candidatePos[2]];
  const guides: SnapGuide3D[] = [];

  // 1. Pivot-to-pivot magnetic snap (deduplicated per target object)
  if (snapPivot && opts.others.length > 0) {
    let bestDist = pivotThr;
    let bestTarget: BoxBounds3D | null = null;
    const seen = new Set<string>();
    for (const b of opts.others) {
      if (seen.has(b.objId)) continue;
      seen.add(b.objId);
      const dx = b.pivotWorld[0] - pos[0];
      const dy = lockY ? 0 : b.pivotWorld[1] - pos[1];
      const dz = b.pivotWorld[2] - pos[2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < bestDist) {
        bestDist = dist;
        bestTarget = b;
      }
    }
    if (bestTarget) {
      pos[0] = bestTarget.pivotWorld[0];
      if (!lockY) pos[1] = bestTarget.pivotWorld[1];
      pos[2] = bestTarget.pivotWorld[2];
      guides.push({
        kind: 'pivot',
        axis: 'xyz',
        point: [pos[0], pos[1], pos[2]],
        targetName: bestTarget.name,
      });
      return {
        position: [round3(pos[0]), round3(pos[1]), round3(pos[2])],
        guides,
        snapped: true,
      };
    }
  }

  const getMin = (a: 0 | 1 | 2) => pos[a] + opts.minOffset[a];
  const getMax = (a: 0 | 1 | 2) => pos[a] + opts.maxOffset[a];

  // 2. Face-to-face magnetic snap along X, Y, Z
  if (snapFace) {
    const axes: (0 | 1 | 2)[] = lockY ? [0, 2] : [1, 0, 2];
    const axisNames: ('x' | 'y' | 'z')[] = ['x', 'y', 'z'];

    for (const axis of axes) {
      const o1 = ((axis + 1) % 3) as 0 | 1 | 2;
      const o2 = ((axis + 2) % 3) as 0 | 1 | 2;
      let bestDelta = faceThr;
      let bestShift: number | null = null;
      let bestContactPoint: Vec3 | null = null;
      let bestName: string | undefined;

      const mMin = getMin(axis);
      const mMax = getMax(axis);
      const o1Min = getMin(o1), o1Max = getMax(o1);
      const o2Min = getMin(o2), o2Max = getMax(o2);

      // Default horizon floor plane for Y axis
      if (axis === 1) {
        const dFloor = Math.abs(mMin - floorY);
        if (dFloor <= bestDelta) {
          bestDelta = dFloor;
          bestShift = floorY - mMin;
          bestContactPoint = [(getMin(0) + getMax(0)) * 0.5, floorY, (getMin(2) + getMax(2)) * 0.5];
          bestName = undefined;
        }
      }

      for (const b of opts.others) {
        if (!intervalsOverlap(o1Min, o1Max, b.min[o1], b.max[o1], 0.05)) continue;
        if (!intervalsOverlap(o2Min, o2Max, b.min[o2], b.max[o2], 0.05)) continue;

        // Moving +face flush against target -face
        const dPlusMinus = Math.abs(mMax - b.min[axis]);
        if (dPlusMinus < bestDelta) {
          bestDelta = dPlusMinus;
          bestShift = b.min[axis] - mMax;
          const pt: Vec3 = [
            (Math.max(getMin(0), b.min[0]) + Math.min(getMax(0), b.max[0])) * 0.5,
            (Math.max(getMin(1), b.min[1]) + Math.min(getMax(1), b.max[1])) * 0.5,
            (Math.max(getMin(2), b.min[2]) + Math.min(getMax(2), b.max[2])) * 0.5,
          ];
          pt[axis] = b.min[axis];
          bestContactPoint = pt;
          bestName = b.name;
        }

        // Moving -face flush against target +face
        const dMinusPlus = Math.abs(mMin - b.max[axis]);
        if (dMinusPlus < bestDelta) {
          bestDelta = dMinusPlus;
          bestShift = b.max[axis] - mMin;
          const pt: Vec3 = [
            (Math.max(getMin(0), b.min[0]) + Math.min(getMax(0), b.max[0])) * 0.5,
            (Math.max(getMin(1), b.min[1]) + Math.min(getMax(1), b.max[1])) * 0.5,
            (Math.max(getMin(2), b.min[2]) + Math.min(getMax(2), b.max[2])) * 0.5,
          ];
          pt[axis] = b.max[axis];
          bestContactPoint = pt;
          bestName = b.name;
        }
      }

      if (bestShift !== null && bestContactPoint) {
        pos[axis] += bestShift;
        guides.push({
          kind: 'face',
          axis: axisNames[axis],
          point: bestContactPoint,
          targetName: bestName,
        });
      }
    }
  }

  // 3. Anti-penetration MTV resolution so moving boxes never clip inside solid targets
  if (snapFace && preventPenetration && opts.others.length > 0) {
    const EPS = 0.002;
    const axisNames: ('x' | 'y' | 'z')[] = ['x', 'y', 'z'];
    for (let iter = 0; iter < 2; iter++) {
      let pushed = false;
      for (const b of opts.others) {
        const ox = Math.min(getMax(0), b.max[0]) - Math.max(getMin(0), b.min[0]);
        const oy = Math.min(getMax(1), b.max[1]) - Math.max(getMin(1), b.min[1]);
        const oz = Math.min(getMax(2), b.max[2]) - Math.max(getMin(2), b.min[2]);
        if (ox <= EPS || oy <= EPS || oz <= EPS) continue;

        // Pick minimum-translation axis (respecting lockY unless X & Z are both huge)
        const candidates: { axis: 0 | 1 | 2; pen: number }[] = lockY
          ? [{ axis: 0, pen: ox }, { axis: 2, pen: oz }]
          : [{ axis: 0, pen: ox }, { axis: 1, pen: oy }, { axis: 2, pen: oz }];
        candidates.sort((a, c) => a.pen - c.pen);
        const pick = candidates[0];
        const a = pick.axis;
        const mCenter = (getMin(a) + getMax(a)) * 0.5;
        const bCenter = (b.min[a] + b.max[a]) * 0.5;
        // Prefer pushing upward onto Y top surface when centers are close
        const pushPositive = a === 1 ? mCenter >= bCenter - 0.05 : mCenter >= bCenter;
        if (pushPositive) {
          pos[a] = b.max[a] - opts.minOffset[a];
        } else {
          pos[a] = b.min[a] - opts.maxOffset[a];
        }
        const contactPt: Vec3 = [
          (Math.max(getMin(0), b.min[0]) + Math.min(getMax(0), b.max[0])) * 0.5,
          (Math.max(getMin(1), b.min[1]) + Math.min(getMax(1), b.max[1])) * 0.5,
          (Math.max(getMin(2), b.min[2]) + Math.min(getMax(2), b.max[2])) * 0.5,
        ];
        contactPt[a] = pushPositive ? b.max[a] : b.min[a];
        if (!guides.some((g) => g.kind === 'face' && g.axis === axisNames[a])) {
          guides.push({ kind: 'face', axis: axisNames[a], point: contactPt, targetName: b.name });
        }
        pushed = true;
      }
      if (!pushed) break;
    }
  }

  // 4. Optional floor grid snap (only on axes not already face-snapped)
  if (snapGrid && gridStep > 0) {
    const snappedX = guides.some((g) => g.axis === 'x' || g.axis === 'xyz');
    const snappedZ = guides.some((g) => g.axis === 'z' || g.axis === 'xyz');
    if (!snappedX) pos[0] = Math.round(pos[0] / gridStep) * gridStep;
    if (!snappedZ) pos[2] = Math.round(pos[2] / gridStep) * gridStep;
    if (!snappedX || !snappedZ) {
      guides.push({ kind: 'grid', axis: 'xyz', point: [pos[0], pos[1], pos[2]] });
    }
  }

  return {
    position: [round3(pos[0]), round3(pos[1]), round3(pos[2])],
    guides,
    snapped: guides.length > 0,
  };
}

/** Find the nearest other object's world pivot for one-click pivot alignment. */
export function findNearestObjectPivot(
  currentPos: Vec3,
  others: readonly { id: string; name: string; position: Vec3 }[],
): { id: string; name: string; position: Vec3 } | null {
  let best: { id: string; name: string; position: Vec3 } | null = null;
  let bestDist = Infinity;
  for (const o of others) {
    const d = Math.hypot(o.position[0] - currentPos[0], o.position[1] - currentPos[1], o.position[2] - currentPos[2]);
    if (d < bestDist) {
      bestDist = d;
      best = o;
    }
  }
  return best;
}
