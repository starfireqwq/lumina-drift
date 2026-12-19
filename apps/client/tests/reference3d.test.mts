import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { createDefaultCameraConfig, resolveCameraVanishingPoints, type CameraPerspectiveConfig } from '@atelier/shared';
import { orientCamera, setStraightFrustum } from '../src/engine/reference3d/scene3dThree.ts';
import { createDefaultScene, mirrorPose, MANNEQUIN_POSES, normalizeScene3D, sceneModelHashes } from '../src/engine/reference3d/scene3d.ts';
import { parseModelEntryName } from '../src/engine/reference3d/scene3dStore.ts';

function toCanvas(camera: THREE.PerspectiveCamera, p: THREE.Vector3, w: number, h: number) {
  const v = p.clone().project(camera);
  return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, behind: v.z > 1 };
}

test('the 3D camera sees the scene axes where the perspective ruler puts its vanishing points', () => {
  const W = 1600;
  const H = 1000;
  for (const [yaw, pitch, roll] of [[0, 0, 0], [30, 10, 0], [-40, -15, 8], [55, 25, -12]]) {
    const lens: CameraPerspectiveConfig = { ...createDefaultCameraConfig(W, H), yaw, pitch, roll, fov: 70, center: { x: 760, y: 540 } };
    const cam = new THREE.PerspectiveCamera();
    orientCamera(cam, lens, { x: 0, z: 0, height: 0 });
    setStraightFrustum(cam, lens, { x0: 0, y0: 0, x1: W, y1: H });
    const vps = resolveCameraVanishingPoints(lens);
    const axes: Record<string, THREE.Vector3> = { VP1: new THREE.Vector3(0, 0, -1), VP2: new THREE.Vector3(1, 0, 0), VP3: new THREE.Vector3(0, 1, 0) };
    for (const vp of vps) {
      if (!vp.point) continue;
      const dir = axes[vp.label];
      const candidates = [dir, dir.clone().negate()].map((d) => cam.position.clone().addScaledVector(d, 2000));
      const hits = candidates.map((p) => toCanvas(cam, p, W, H)).filter((c) => !c.behind);
      assert.ok(hits.length > 0, `${vp.label} visible`);
      const best = Math.min(...hits.map((c) => Math.hypot(c.x - vp.point!.x, c.y - vp.point!.y)));
      assert.ok(best < 0.5, `${vp.label} yaw ${yaw} pitch ${pitch} roll ${roll}: off by ${best.toFixed(3)} px`);
    }
  }
});

test('scene data: defaults, limits and model hashes', () => {
  const s = createDefaultScene(1000, 800);
  assert.equal(s.objects.length, 1);
  assert.equal(s.objects[0].kind, 'mannequin');
  const bad = normalizeScene3D({ objects: [{ kind: 'model' }, { kind: 'prop', prop: 'nope', scale: [0, 5, 'x'] }], light: { elevation: 400 } });
  assert.equal(bad.objects.length, 1, 'a model without a file hash is dropped');
  assert.equal(bad.objects[0].prop, 'box');
  assert.deepEqual(bad.objects[0].scale, [0.001, 5, 1]);
  assert.equal(bad.light.elevation, 90);
  const hash = 'a'.repeat(64);
  const two = normalizeScene3D({ objects: [{ kind: 'model', modelHash: hash }, { kind: 'model', modelHash: hash }] });
  assert.deepEqual(sceneModelHashes(two), [hash], 'a model placed twice is stored once');
  assert.deepEqual(parseModelEntryName(`scene3d/models/${hash}.glb`), { hash, format: 'glb' });
  assert.equal(parseModelEntryName('scene3d/models/../x.glb'), null);
});

test('mirrored poses swap sides', () => {
  const m = mirrorPose(MANNEQUIN_POSES.wave);
  assert.deepEqual(m.upperArmL, [0, 0, 150]);
  assert.deepEqual(m.upperArmR, [0, 0, -6]);
});
