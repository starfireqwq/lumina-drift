import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultScene, createProp, normalizeScene3D } from '../src/engine/reference3d/scene3d.ts';
import { buildCelGradientData, evaluateCelRamp } from '../src/engine/reference3d/scene3dLighting.ts';
import {
  captureScene3DKeyframe,
  evaluateScene3DAtFrame,
  lerpAngleDeg,
  removeScene3DKeyframe,
  upsertScene3DKeyframe,
} from '../src/engine/reference3d/scene3dKeyframes.ts';
import {
  computeCameraDollyXZ,
  computePlaneMoveXZ,
  resolveSnapTargetY,
  snapAngleDeg,
} from '../src/engine/reference3d/scene3dSnap.ts';

test('normalizeScene3D upgrades legacy light payloads with cel shading and ambient defaults', () => {
  const normalized = normalizeScene3D({
    version: 1,
    objects: [],
    light: { azimuth: 30, elevation: 45, intensity: 1.2, shadows: false },
  });
  assert.equal(normalized.light.azimuth, 30);
  assert.equal(normalized.light.elevation, 45);
  assert.equal(normalized.light.shadows, false);
  assert.equal(normalized.light.receiveLight, true);
  assert.equal(normalized.light.shading, 'smooth');
  assert.equal(normalized.light.ambient.mode, 'color');
  assert.equal(normalized.light.ambient.preset, 'studio');
});

test('cel2 ramp creates a sharp 2-tone jump around threshold when sharpness is high', () => {
  const dark = evaluateCelRamp(0.42, 'cel2', 1.0, 0.5);
  const lit = evaluateCelRamp(0.58, 'cel2', 1.0, 0.5);
  assert.ok(dark < 0.25, `expected dark cel tone < 0.25, got ${dark}`);
  assert.ok(lit > 0.98, `expected lit cel tone > 0.98, got ${lit}`);

  const ramp = buildCelGradientData('cel2', 1.0, 0.5, '#2b3556', 64);
  assert.equal(ramp.length, 64 * 4);
  // Shadow side carries cool blue tint while highlight side approaches pure white
  assert.ok(ramp[2] > ramp[0], 'shadow blue channel should exceed red for cool shadow tint');
  assert.ok(ramp[(63 * 4)] >= 245 && ramp[(63 * 4) + 1] >= 245 && ramp[(63 * 4) + 2] >= 245);
});

test('3D keyframes interpolate transforms, mannequin poses, camera, and shortest-path light azimuth', () => {
  const base = createDefaultScene(1920, 1080);
  const card = createProp('folded_card', [0, 0, -3], 'Card');
  base.objects.push(card);
  base.light.azimuth = 350;
  base.light.elevation = 20;
  base.light.color = '#ff0000';
  base.objects[0].pose = { head: [0, 0, 0] };

  const kf0 = captureScene3DKeyframe(base, 0, 'linear');

  const endScene = normalizeScene3D(base);
  endScene.objects[0].pose = { head: [0, 40, 0] };
  endScene.objects[1].position = [2, 1, -3];
  endScene.objects[1].rotation = [0, 180, 0];
  endScene.light.azimuth = 10;
  endScene.light.elevation = 60;
  endScene.light.color = '#0000ff';

  const kf10 = captureScene3DKeyframe(endScene, 10, 'linear');
  base.keyframes = upsertScene3DKeyframe(upsertScene3DKeyframe([], kf0), kf10);

  const mid = evaluateScene3DAtFrame(base, 5);
  assert.ok(Math.abs(mid.objects[1].position[0] - 1) < 1e-6);
  assert.ok(Math.abs(mid.objects[1].rotation[1] - 90) < 1e-6);
  assert.ok(Math.abs((mid.objects[0].pose?.head?.[1] ?? 0) - 20) < 1e-6);
  assert.equal(Math.round(lerpAngleDeg(350, 10, 0.5)) % 360, 0);
  assert.equal(Math.round(mid.light.azimuth) % 360, 0);
  assert.ok(Math.abs(mid.light.elevation - 40) < 1e-6);
  assert.equal(mid.light.color, '#800080');

  // Hold easing freezes previous keyframe until next keyframe frame
  const heldScene = normalizeScene3D(base);
  heldScene.keyframes![0].easing = 'hold';
  const heldMid = evaluateScene3DAtFrame(heldScene, 8);
  assert.equal(heldMid.objects[1].position[0], 0);

  const removed = removeScene3DKeyframe(base.keyframes, 10);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].frame, 0);
});

test('resolveSnapTargetY snaps floating chairs, center-origin models, and building floors accurately', () => {
  // 1. Floating chair (origin at bottom) snaps down to default horizon floor Y = 0
  assert.equal(
    resolveSnapTargetY({ currentPosY: 1.8, worldMinY: 1.8, worldMaxY: 2.7, hitYs: [] }),
    0,
  );

  // 2. Center-origin imported model (min.y = pos.y - 0.5) snaps so its bottom sits flush at Y = 0 (pos.y = 0.5)
  assert.equal(
    resolveSnapTargetY({ currentPosY: 2.0, worldMinY: 1.5, worldMaxY: 2.5, hitYs: [] }),
    0.5,
  );

  // 3. Chair above a building 2nd-floor slab (Y = 3.2) and a ceiling above it (Y = 6.0):
  //    must snap onto the 3.2 floor slab and ignore the 6.0 ceiling!
  assert.equal(
    resolveSnapTargetY({ currentPosY: 4.1, worldMinY: 4.1, worldMaxY: 5.0, hitYs: [0, 3.2, 6.0] }),
    3.2,
  );

  // 4. Center-origin prop resting on a table (Y = 0.75) inside a building (floor Y = 0.2)
  assert.equal(
    resolveSnapTargetY({ currentPosY: 2.0, worldMinY: 1.6, worldMaxY: 2.4, hitYs: [0.2, 0.75] }),
    1.15,
  );
});

test('plane move XZ, camera dolly XZ, and 15-degree angle snap behave cleanly', () => {
  // Looking straight down -Z (yaw = 0, quarter = 0): dragging up (dy < 0) moves deeper into -Z
  const [px, pz] = computePlaneMoveXZ({ startPos: [0, 0, -4], dx: 100, dy: -100, cameraYawDeg: 0, cameraQuarter: 0, sensitivity: 0.01 });
  assert.equal(px, 1);
  assert.equal(pz, -5);

  // Dolly forward (dy < 0) moves camera closer toward -Z
  const [cx, cz] = computeCameraDollyXZ({ startCamX: 0, startCamZ: 0, dy: -50, cameraYawDeg: 0, cameraQuarter: 0, sensitivity: 0.02 });
  assert.equal(cx, 0);
  assert.equal(cz, -1);

  assert.equal(snapAngleDeg(23, 15), 30);
  assert.equal(snapAngleDeg(-8, 15), -15);
});
