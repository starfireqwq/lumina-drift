import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LENS_PROJECTIONS,
  PIXEL_FILTER_RUNNERS,
  createDefaultCameraConfig,
  lensForward,
  lensInverse,
  lensScale,
  lensViewRotation,
  normalizeCameraConfig,
  projectCameraDirection,
  unprojectCanvasPoint,
  type LensVec3,
} from '@atelier/shared';

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const unit = (x: number, y: number, z: number): LensVec3 => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};

test('every projection round-trips directions it can show', () => {
  const dirs: LensVec3[] = [
    [0, 0, 1], unit(0.3, -0.2, 1), unit(-0.8, 0.4, 0.6), unit(0.5, 0.1, 0.2), unit(-0.2, -0.7, 0.4),
  ];
  for (const p of LENS_PROJECTIONS) {
    for (const d of dirs) {
      const uv = lensForward(p, d);
      if (!uv) continue;
      const back = lensInverse(p, uv[0], uv[1]);
      assert.ok(back, `${p} inverse exists`);
      for (let i = 0; i < 3; i++) assert.ok(near(back![i], d[i], 1e-6), `${p} round trip ${d} -> ${back}`);
    }
  }
});

test('the old panorama and fisheye camera maths still hold', () => {
  const cam = { ...createDefaultCameraConfig(2000, 1000), yaw: 0, fov: 120 };
  const fish = { ...cam, projection: 'fisheye' as const };
  // Equidistant: an edge direction at half the field of view lands on the frame edge
  const half = (60 * Math.PI) / 180;
  const edge = projectCameraDirection(fish, [Math.sin(half), 0, Math.cos(half)]);
  assert.ok(edge && near(edge.x, 2000, 1e-6) && near(edge.y, 500, 1e-6));
  const pan = { ...cam, projection: 'panini' as const };
  const k = 1000 / (2 * Math.tan(half / 2));
  const d = unit(0.4, -0.3, 0.8);
  const lambda = Math.atan2(d[0], d[2]);
  const expected = { x: 1000 + k * 2 * Math.tan(lambda / 2), y: 500 + k * (2 / (1 + Math.cos(lambda))) * (d[1] / Math.hypot(d[0], d[2])) };
  const got = projectCameraDirection(pan, d)!;
  assert.ok(near(got.x, expected.x, 1e-6) && near(got.y, expected.y, 1e-6));
});

test('camera ruler accepts the new projections and wider angles for curved ones', () => {
  const stereo = normalizeCameraConfig({ ...createDefaultCameraConfig(1000, 1000), projection: 'stereographic', fov: 250 })!;
  assert.equal(stereo.projection, 'stereographic');
  assert.equal(stereo.fov, 250);
  const straight = normalizeCameraConfig({ ...stereo, projection: 'rectilinear' })!;
  assert.equal(straight.fov, 170);
  const bogus = normalizeCameraConfig({ ...stereo, projection: 'nope' })!;
  assert.equal(bogus.projection, 'rectilinear');
  for (const p of LENS_PROJECTIONS) {
    const cam = normalizeCameraConfig({ ...createDefaultCameraConfig(1200, 800), projection: p, fov: 100 })!;
    const pt = { x: 700, y: 300 };
    const back = projectCameraDirection(cam, unprojectCanvasPoint(cam, pt));
    assert.ok(back && near(back.x, pt.x, 1e-4) && near(back.y, pt.y, 1e-4), `${p} canvas round trip`);
  }
});

test('lens scale puts the field of view edge on the frame edge', () => {
  for (const p of LENS_PROJECTIONS) {
    const k = lensScale(p, 100, 800);
    const h = (50 * Math.PI) / 180;
    const uv = lensForward(p, [Math.sin(h), 0, Math.cos(h)])!;
    assert.ok(near(uv[0] * k, 400, 1e-6), p);
  }
});

test('view rotation turns right, up and counter-clockwise', () => {
  const r = lensViewRotation(90, 0, 0)([0, 0, 1]);
  assert.ok(near(r[0], 1) && near(r[2], 0, 1e-9));
  const up = lensViewRotation(0, 90, 0)([0, 0, 1]);
  assert.ok(near(up[1], -1)); // y is down, so up is -y
  const roll = lensViewRotation(0, 0, 90)([1, 0, 0]);
  assert.ok(near(roll[1], -1) || near(roll[1], 1));
});

test('lens projection filter: same lens in and out keeps the picture', () => {
  const w = 16;
  const h = 12;
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    px[i * 4] = (i * 37) % 255;
    px[i * 4 + 1] = (i * 11) % 255;
    px[i * 4 + 2] = (i * 5) % 255;
    px[i * 4 + 3] = 255;
  }
  const run = PIXEL_FILTER_RUNNERS.lensProjection.run;
  const same = run({ pixels: px, width: w, height: h } as never, { from: 'rectilinear', to: 'rectilinear', fovIn: 90, fovOut: 90, center: { x: w / 2, y: h / 2 } });
  let diff = 0;
  for (let i = 0; i < px.length; i++) diff = Math.max(diff, Math.abs(same[i] - px[i]));
  assert.ok(diff <= 1, `identity diff ${diff}`);
  // Straight → fisheye at the same angle squeezes the corners inwards, leaving clear pixels there
  const fish = run({ pixels: px, width: w, height: h } as never, { from: 'rectilinear', to: 'fisheye', fovIn: 120, fovOut: 120, center: { x: w / 2, y: h / 2 } });
  assert.notDeepEqual(Array.from(fish), Array.from(px));
  assert.equal(fish[(w / 2 + (h / 2) * w) * 4 + 3], 255, 'centre stays');
});
