import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IDENTITY_AFFINE,
  applyAffinePoint,
  computeCameraCanvasToOutputMatrix,
  computeDepthBlurRadius,
  computeDepthCompensationScale,
  computeMultiplaneEdgeExposure,
  computeMultiplaneScale,
  computeMultiplaneTransform,
  evaluateCameraFrame,
  evaluateTransformKeyframes,
  normalizeCameraMeta,
  resolveLayerDepthZ,
} from '@atelier/shared';

test('z=0 produces strict identity matrix for legacy compatibility', () => {
  const cam = evaluateCameraFrame({ width: 1280, height: 720 }, [], 0, 1280, 720);
  const m = computeMultiplaneTransform(0, cam, 1280, 720, 1000);
  assert.equal(m.isIdentity, true);
  assert.deepEqual(m, IDENTITY_AFFINE);
});

test('depth compensation preserves apparent visual size across Z moves', () => {
  const oldZ = 0;
  const newZ = 500;
  const focal = 1000;
  const sOld = computeMultiplaneScale(oldZ, focal, 1);
  const sNew = computeMultiplaneScale(newZ, focal, 1);
  const comp = computeDepthCompensationScale(oldZ, newZ, focal, 1);
  assert.ok(Math.abs(sNew * comp - sOld) < 1e-6);
});

test('parallax moves distant layers slower than mid and foreground layers in camera output', () => {
  const camMeta = { width: 800, height: 600 };
  const kfs = [{ frame: 0, x: 200, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 640, pivotY: 360, easing: 'linear' as const }];
  const cam = evaluateCameraFrame(camMeta, kfs, 0, 1280, 720);
  const camToOut = computeCameraCanvasToOutputMatrix(cam, 1280, 720, 800, 600);
  const bg = computeMultiplaneTransform(1000, cam, 1280, 720, 1000);
  const mid = computeMultiplaneTransform(0, cam, 1280, 720, 1000);
  const fg = computeMultiplaneTransform(-300, cam, 1280, 720, 1000);
  assert.ok(bg.a < 1, 'distant background scales smaller');
  assert.ok(fg.a > 1, 'close foreground scales larger');
  const outBg = applyAffinePoint(camToOut, applyAffinePoint(bg, 640, 360).x, applyAffinePoint(bg, 640, 360).y);
  const outMid = applyAffinePoint(camToOut, applyAffinePoint(mid, 640, 360).x, applyAffinePoint(mid, 640, 360).y);
  const outFg = applyAffinePoint(camToOut, applyAffinePoint(fg, 640, 360).x, applyAffinePoint(fg, 640, 360).y);
  const shiftBg = Math.abs(outBg.x - 400);
  const shiftMid = Math.abs(outMid.x - 400);
  const shiftFg = Math.abs(outFg.x - 400);
  assert.ok(shiftBg < shiftMid && shiftMid < shiftFg, `expected |bg| < |mid| < |fg|, got ${shiftBg}, ${shiftMid}, ${shiftFg}`);
});

test('focusDistance keyframes interpolate with easing curve', () => {
  const kfs = [
    { frame: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 0, pivotY: 0, focusDistance: 0, easing: 'linear' as const },
    { frame: 10, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 0, pivotY: 0, focusDistance: 1000, easing: 'linear' as const },
  ];
  const mid = evaluateTransformKeyframes(kfs, 5);
  assert.ok(Math.abs((mid.focusDistance ?? -1) - 500) < 1e-4);
});

test('computeDepthBlurRadius respects focus range, strength, and threshold', () => {
  const dof = { enabled: true, focusDistance: 200, focusRange: 100, blurStrength: 4, maxBlurRadius: 24 };
  assert.equal(computeDepthBlurRadius(200, dof), 0);
  assert.equal(computeDepthBlurRadius(280, dof), 0);
  assert.ok(Math.abs(computeDepthBlurRadius(400, dof) - 4) < 1e-4);
  assert.equal(computeDepthBlurRadius(4000, dof), 24);
  assert.equal(computeDepthBlurRadius(400, dof, 400), 0);
});

test('edge exposure detects camera frame extending past layer bounds', () => {
  const cam = evaluateCameraFrame(
    { width: 1000, height: 600 },
    [{ frame: 0, x: 300, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 640, pivotY: 360, easing: 'linear' as const }],
    0,
    1280,
    720
  );
  const exp = computeMultiplaneEdgeExposure({ x: 0, y: 0, width: 1280, height: 720 }, IDENTITY_AFFINE, cam);
  assert.equal(exp.exposed, true);
  assert.ok(exp.padRight >= 150);
  assert.equal(exp.padLeft, 0);
});

test('resolveLayerDepthZ accumulates parent group depth', () => {
  const parent = { id: 'g', parentId: null, layerType: 'group', isVisible: true, meta: { depth: { z: 200 } } };
  const child = { id: 'c', parentId: 'g', layerType: 'raster', isVisible: true, meta: { depth: { z: 150 } } };
  const byId = new Map([['g', parent], ['c', child]]);
  assert.equal(resolveLayerDepthZ(child, byId, 0), 350);
});

test('normalizeCameraMeta preserves multiplane metadata and omits it for legacy cameras', () => {
  const legacy = normalizeCameraMeta({ width: 1280, height: 720 }, 1280, 720);
  assert.equal(legacy.multiplane, undefined);
  const mp = normalizeCameraMeta(
    {
      width: 1280,
      height: 720,
      multiplane: { enabled: true, focalLength: 1200, dof: { enabled: true, focusDistance: 300, blurStrength: 3 } },
    },
    1280,
    720
  );
  assert.equal(mp.multiplane?.enabled, true);
  assert.equal(mp.multiplane?.focalLength, 1200);
  assert.equal(mp.multiplane?.dof?.focusDistance, 300);
  const p = applyAffinePoint(computeMultiplaneTransform(200, evaluateCameraFrame(mp, [], 0, 1280, 720), 1280, 720, 1200), 640, 360);
  assert.ok(Math.abs(p.x - 640) < 1e-4 && Math.abs(p.y - 360) < 1e-4);
});
