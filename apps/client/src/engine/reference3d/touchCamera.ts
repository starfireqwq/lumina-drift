import * as THREE from 'three';

/** Finger moves for the 3D camera. The camera is a place on the ground, an eye height, and a turn in degrees. */
export interface CameraState { x: number; z: number; height: number; quarter: number; yaw: number; pitch: number }

const DEG = Math.PI / 180;
const MIN_HEIGHT = 0.05;

function turnOf(c: CameraState) {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(c.pitch * DEG, -(c.yaw + 90 * c.quarter) * DEG, 0, 'YXZ'));
}
const placeOf = (c: CameraState) => new THREE.Vector3(c.x, c.height, c.z);
const at = (c: CameraState, p: THREE.Vector3): CameraState => ({ ...c, x: p.x, z: p.z, height: Math.max(MIN_HEIGHT, p.y) });

/** Turns by a number of degrees; the ruler's turn stays within ±45° and the rest goes into quarter turns */
export function turnBy(c: CameraState, yaw: number, pitch: number, limit: number): CameraState {
  let y = c.yaw + yaw, quarter = c.quarter;
  while (y > 45) { y -= 90; quarter += 1; }
  while (y < -45) { y += 90; quarter -= 1; }
  return { ...c, yaw: y, quarter: ((quarter % 4) + 4) % 4, pitch: Math.max(-limit, Math.min(limit, c.pitch + pitch)) };
}

/** Circles `pivot`, which stays where it is in the picture. Stops at the ground. */
export function orbitBy(c: CameraState, pivot: THREE.Vector3, yaw: number, pitch: number, limit: number): CameraState {
  const local = placeOf(c).sub(pivot).applyQuaternion(turnOf(c).invert());
  const go = (p: number) => {
    const next = turnBy(c, yaw, p, limit);
    return { next, place: local.clone().applyQuaternion(turnOf(next)).add(pivot) };
  };
  let r = go(pitch);
  if (r.place.y < MIN_HEIGHT && r.place.y < c.height) r = go(0);
  return at(r.next, r.place);
}

/** Slides so that things at `pivot`'s distance follow the fingers; `focal` is the picture's focal length in the same pixels */
export function panBy(c: CameraState, pivot: THREE.Vector3, dx: number, dy: number, focal: number): CameraState {
  const turn = turnOf(c);
  const depth = Math.max(0.3, pivot.clone().sub(placeOf(c)).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(turn)));
  return at(c, new THREE.Vector3((-dx / focal) * depth, (dy / focal) * depth, 0).applyQuaternion(turn).add(placeOf(c)));
}

/** Walks towards (`ratio` > 1) or away from `pivot` */
export function dollyBy(c: CameraState, pivot: THREE.Vector3, ratio: number): CameraState {
  const off = placeOf(c).sub(pivot);
  const far = off.length();
  if (far < 1e-4) return c;
  return at(c, off.multiplyScalar(Math.max(0.35, Math.min(60, far / ratio)) / far).add(pivot));
}

/** Looks straight at a ball so it fills most of a picture whose shorter half-side is `half` px */
export function frameBall(c: CameraState, centre: THREE.Vector3, radius: number, focal: number, half: number, limit: number): CameraState {
  const level = turnBy(c, 0, Math.max(-20, Math.min(10, c.pitch)) - c.pitch, limit);
  const far = Math.max(0.35, (radius * Math.hypot(focal, half)) / half) * 1.08;
  const place = new THREE.Vector3(0, 0, far).applyQuaternion(turnOf(level)).add(centre);
  if (place.y >= MIN_HEIGHT) return at(level, place);
  const flat = { ...level, pitch: 0 };
  return at(flat, new THREE.Vector3(0, 0, far).applyQuaternion(turnOf(flat)).add(centre));
}
