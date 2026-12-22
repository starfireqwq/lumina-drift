import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { dollyBy, frameBall, orbitBy, panBy, turnBy, type CameraState } from '../src/engine/reference3d/touchCamera.ts';
import { orientCamera } from '../src/engine/reference3d/scene3dThree.ts';

const start: CameraState = { x: 0.5, z: 1, height: 1.5, quarter: 0, yaw: 12, pitch: -8 };
const FOCAL = 400;
/** Where a point lands in the picture, px from the middle (y down) */
const see = (c: CameraState, p: THREE.Vector3) => {
  const cam = new THREE.PerspectiveCamera();
  orientCamera(cam, { yaw: c.yaw, pitch: c.pitch, roll: 0 } as never, c);
  const v = p.clone().applyMatrix4(cam.matrixWorld.clone().invert());
  return { x: (v.x / -v.z) * FOCAL, y: (-v.y / -v.z) * FOCAL, depth: -v.z };
};
const near = (a: number, b: number, e = 0.6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const thing = new THREE.Vector3(0.2, 1, -4);

test('circling keeps the subject in place, also past a quarter turn', () => {
  const before = see(start, thing);
  for (const [yaw, pitch] of [[30, 0], [-140, 5], [80, -20]]) {
    const next = orbitBy(start, thing, yaw, pitch, 80);
    const after = see(next, thing);
    near(after.x, before.x);
    near(after.y, before.y);
    near(after.depth, before.depth, 0.01);
    assert.ok(Math.abs(next.yaw) <= 45);
  }
});

test('circling never goes under the floor', () => {
  const low = orbitBy({ ...start, height: 0.2, pitch: 0 }, thing, 10, 40, 80);
  assert.ok(low.height >= 0.05);
});

test('two fingers carry the subject with them, and pinching brings it closer', () => {
  const before = see(start, thing);
  const after = see(panBy(start, thing, 60, -35, FOCAL), thing);
  near(after.x, before.x + 60);
  near(after.y, before.y - 35);
  const closer = see(dollyBy(start, thing, 2), thing);
  near(closer.depth, before.depth / 2, 0.01);
  near(closer.x, before.x);
  assert.ok(see(dollyBy(start, thing, 1000), thing).depth > 0.2);
});

test('framing puts the subject in the middle and inside the picture', () => {
  const next = frameBall(start, thing, 0.9, FOCAL, 150, 80);
  const c = see(next, thing);
  near(c.x, 0);
  near(c.y, 0);
  const edge = (0.9 / Math.sqrt(c.depth ** 2 - 0.81)) * FOCAL;
  assert.ok(edge < 150 && edge > 110, `radius shows as ${edge}`);
  assert.equal(turnBy(start, 90, 0, 80).quarter, 1);
});
