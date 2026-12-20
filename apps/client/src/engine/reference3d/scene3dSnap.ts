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
