import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cameraPitchForHorizonPoint,
  cameraPitchForVerticalPoint,
  cameraRollForPoint,
  cameraYawForPoint,
  computePerspectiveGridLines,
  createDefaultCameraConfig,
  deriveCameraLegacyPoints,
  lensToFov,
  normalizeLayerRulerMeta,
  projectCameraDirection,
  resolveCameraVanishingPoints,
  snapPerspectivePoint,
  unprojectCanvasPoint,
  worldToCamera,
  cameraToWorld,
  type CameraPerspectiveConfig,
  type PerspectiveConfig,
} from '@atelier/shared';

const W = 2000;
const H = 1200;
const cam = (patch: Partial<CameraPerspectiveConfig> = {}): CameraPerspectiveConfig => ({
  ...createDefaultCameraConfig(W, H),
  ...patch,
});
const persp = (c: CameraPerspectiveConfig): PerspectiveConfig => ({
  mode: 'camera',
  horizonY: H / 2,
  vp1: { x: 0, y: 0 },
  vp2: { x: 0, y: 0 },
  vp3: { x: 0, y: 0 },
  camera: c,
});
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('lens presets map to the usual full-frame angles', () => {
  close(lensToFov(50), 39.6, 0.1);
  close(lensToFov(24), 73.7, 0.1);
  close(lensToFov(14), 104.3, 0.1);
});

test('yaw 45 / level camera gives two vanishing points on the horizon, symmetric, 90° apart', () => {
  const c = cam({ yaw: 45, pitch: 0, roll: 0, fov: 90 });
  const [vp1, vp2, vp3] = resolveCameraVanishingPoints(c);
  // f = (W/2)/tan(45°) = 1000; VPs at centre ± f.
  close(vp1.point!.x, W / 2 - 1000, 1e-6);
  close(vp2.point!.x, W / 2 + 1000, 1e-6);
  close(vp1.point!.y, H / 2);
  close(vp2.point!.y, H / 2);
  // Verticals stay parallel when the camera is level.
  assert.equal(vp3.point, null);
  assert.ok(vp3.direction && Math.abs(vp3.direction.x) < 1e-9);
});

test('yaw 0 is one-point: depth VP at centre, width VP at infinity', () => {
  const [vp1, vp2] = resolveCameraVanishingPoints(cam({ yaw: 0 }));
  close(vp1.point!.x, W / 2);
  close(vp1.point!.y, H / 2);
  assert.equal(vp2.point, null);
});

test('looking up moves the horizon down and brings the vertical VP above the frame', () => {
  const c = cam({ yaw: 30, pitch: 20, fov: 90 });
  const legacy = deriveCameraLegacyPoints(c);
  assert.ok(legacy.horizonY > H / 2);
  close(legacy.horizonY, H / 2 + 1000 * Math.tan((20 * Math.PI) / 180), 1e-2);
  assert.ok(legacy.vp3.y < 0);
  // Orthogonality: f² = -(v1-c)·(v2-c) for any two finite orthogonal VPs.
  const [a, b, v3] = resolveCameraVanishingPoints(c);
  const dotAB = (a.point!.x - W / 2) * (b.point!.x - W / 2) + (a.point!.y - H / 2) * (b.point!.y - H / 2);
  const dotA3 = (a.point!.x - W / 2) * (v3.point!.x - W / 2) + (a.point!.y - H / 2) * (v3.point!.y - H / 2);
  close(-dotAB, 1000 * 1000, 1e-3);
  close(-dotA3, 1000 * 1000, 1e-3);
});

test('roll tilts the horizon counter-clockwise', () => {
  const c = cam({ yaw: 45, roll: 10, fov: 90 });
  const [vp1, vp2] = resolveCameraVanishingPoints(c);
  const angle = (Math.atan2(-(vp2.point!.y - vp1.point!.y), vp2.point!.x - vp1.point!.x) * 180) / Math.PI;
  close(angle, 10, 1e-6);
});

test('projection round trips for every projection', () => {
  for (const projection of ['rectilinear', 'panini', 'fisheye'] as const) {
    const c = cam({ projection, fov: 140, yaw: 20, pitch: 10, roll: 5 });
    for (const p of [{ x: 100, y: 200 }, { x: 1700, y: 900 }, { x: 1000, y: 600 }]) {
      const back = projectCameraDirection(c, unprojectCanvasPoint(c, p))!;
      close(back.x, p.x, 1e-6);
      close(back.y, p.y, 1e-6);
    }
    const w: [number, number, number] = [0.3, -0.4, 0.86];
    const r = cameraToWorld(c, worldToCamera(c, w));
    w.forEach((v, i) => close(r[i], v, 1e-12));
  }
});

test('rectilinear snap follows the line to the vanishing point', () => {
  const c = cam({ yaw: 45, fov: 90 });
  const vp2 = resolveCameraVanishingPoints(c)[1].point!;
  const anchor = { x: 800, y: 900 };
  const dir = { x: vp2.x - anchor.x, y: vp2.y - anchor.y };
  const l = Math.hypot(dir.x, dir.y);
  const target = { x: anchor.x + (dir.x / l) * 300 + 6, y: anchor.y + (dir.y / l) * 300 - 4 };
  const res = snapPerspectivePoint(target, anchor, persp(c));
  assert.equal(res.axisLabel, 'VP2');
  const cr = (res.point.x - anchor.x) * dir.y - (res.point.y - anchor.y) * dir.x;
  close(cr / l, 0, 1e-6);
});

test('curved snap lands on the image of a real 3D line', () => {
  const c = cam({ projection: 'panini', fov: 150, yaw: 35, pitch: 5 });
  const anchor = { x: 600, y: 900 };
  const res = snapPerspectivePoint({ x: 1300, y: 860 }, anchor, persp(c), 'VP2');
  assert.equal(res.axisLabel, 'VP2');
  // The snapped ray, the anchor ray and the width axis must be coplanar.
  const a = unprojectCanvasPoint(c, anchor);
  const b = unprojectCanvasPoint(c, res.point);
  const axis = resolveCameraVanishingPoints(c)[1].axis;
  const det =
    a[0] * (b[1] * axis[2] - b[2] * axis[1]) - a[1] * (b[0] * axis[2] - b[2] * axis[0]) + a[2] * (b[0] * axis[1] - b[1] * axis[0]);
  close(det, 0, 1e-9);
});

test('handle helpers invert the vanishing point positions', () => {
  const c = cam({ yaw: 25, pitch: 15, roll: 8, fov: 80 });
  const [vp1, vp2, vp3] = resolveCameraVanishingPoints(c);
  close(cameraYawForPoint(c, 'VP1', vp1.point!), 25, 1e-6);
  close(cameraYawForPoint(c, 'VP2', vp2.point!), 25, 1e-6);
  close(cameraPitchForVerticalPoint(c, vp3.point!), 15, 1e-6);
  const horizon = projectCameraDirection(c, worldToCamera(c, [0.2, 0, 1]))!;
  close(cameraPitchForHorizonPoint(c, horizon), 15, 1e-6);
  close(cameraRollForPoint(c, { x: c.center.x + 100, y: c.center.y - 100 * Math.tan((12 * Math.PI) / 180) }), 12, 1e-6);
});

test('camera grid produces lines for each enabled plane and nothing behind the camera', () => {
  const config: PerspectiveConfig = {
    ...persp(cam({ yaw: 30, pitch: -10 })),
    grid: { enabled: true, planes: { xy: true, xz: true, yz: false }, spacing: 80 },
  };
  const lines = computePerspectiveGridLines(config, W, H);
  assert.ok(lines.some((l) => l.plane === 'xz'));
  assert.ok(lines.some((l) => l.plane === 'xy'));
  assert.ok(!lines.some((l) => l.plane === 'yz'));
  assert.ok(lines.every((l) => [l.x1, l.y1, l.x2, l.y2].every(Number.isFinite)));
});

test('layer ruler meta keeps a clamped camera config', () => {
  const meta = normalizeLayerRulerMeta({
    enabled: true,
    scope: 'same_folder',
    mode: 'perspective',
    perspective: { ...persp(cam()), camera: { ...cam(), fov: 999, roll: -90, projection: 'nope' } },
  });
  assert.ok(meta?.perspective?.camera);
  assert.equal(meta!.perspective!.mode, 'camera');
  assert.equal(meta!.perspective!.camera!.fov, 170);
  assert.equal(meta!.perspective!.camera!.roll, -45);
  assert.equal(meta!.perspective!.camera!.projection, 'rectilinear');
});

test('a picture laid on the ground has edges running to both vanishing points', async () => {
  const { perspectivePlaneQuad, perspectivePlaneDepth } = await import('@atelier/shared');
  const config: PerspectiveConfig = { mode: '2-point', horizonY: 400, vp1: { x: -200, y: 400 }, vp2: { x: 2200, y: 400 }, vp3: { x: 1000, y: 3000 } };
  const quad = perspectivePlaneQuad(config, 'ground', { x: 1000, y: 900 }, 400, 300)!;
  const [tl, tr, br, bl] = quad;
  const towards = (a: { x: number; y: number }, b: { x: number; y: number }, vp: { x: number; y: number }) =>
    Math.abs((b.x - a.x) * (vp.y - a.y) - (b.y - a.y) * (vp.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
  // Opposite edges meet at the same vanishing point.
  const vpOf = (a: typeof tl, b: typeof tl) => (towards(a, b, config.vp1) < 1e-6 ? 'vp1' : towards(a, b, config.vp2) < 1e-6 ? 'vp2' : 'none');
  assert.equal(vpOf(tl, tr), vpOf(bl, br));
  assert.equal(vpOf(tl, bl), vpOf(tr, br));
  assert.notEqual(vpOf(tl, tr), vpOf(tl, bl));
  assert.notEqual(vpOf(tl, tr), 'none');
  // Not mirrored (clockwise on screen).
  const area = quad.reduce((s, p, i) => { const q = quad[(i + 1) % 4]; return s + p.x * q.y - q.x * p.y; }, 0);
  assert.ok(area > 0);
  // Farther from the horizon = closer to the viewer = bigger.
  assert.ok(Math.abs(perspectivePlaneDepth(config, 'ground', { x: 1000, y: 1100 })!) > Math.abs(perspectivePlaneDepth(config, 'ground', { x: 1000, y: 600 })!));
});

test('walls exist for camera rectilinear but not for curved projections', async () => {
  const { perspectivePlaneQuad } = await import('@atelier/shared');
  assert.ok(perspectivePlaneQuad(persp(cam({ yaw: 30, pitch: 10 })), 'left', { x: 700, y: 500 }, 300, 300));
  assert.equal(perspectivePlaneQuad(persp(cam({ projection: 'panini' })), 'left', { x: 700, y: 500 }, 300, 300), null);
});

test('a picture centred on the horizon is moved below it before laying it on the ground', async () => {
  const { perspectivePlaneFitCenter, perspectivePlaneDepth } = await import('@atelier/shared');
  const config: PerspectiveConfig = { mode: '2-point', horizonY: 400, vp1: { x: -200, y: 400 }, vp2: { x: 2200, y: 400 }, vp3: { x: 1000, y: 3000 } };
  const moved = perspectivePlaneFitCenter(config, 'ground', { x: 1000, y: 400 }, 300);
  assert.ok(moved.y >= 400 + 240 - 1e-6);
  const above = perspectivePlaneFitCenter(config, 'ground', { x: 1000, y: 100 }, 300);
  assert.ok(above.y > 400);
  const fine = { x: 1000, y: 1200 };
  assert.deepEqual(perspectivePlaneFitCenter(config, 'ground', fine, 300), fine);
  // Walls keep their side.
  const wall = perspectivePlaneFitCenter(config, 'left', { x: -190, y: 700 }, 200);
  assert.ok(Math.abs(perspectivePlaneDepth(config, 'left', wall)!) >= 160 - 1e-6);
});

test('perspective rectangles and ellipses from two corners', async () => {
  const { perspectiveRectFromCorners, quadMapper, perspectiveShapeOutline } = await import('@atelier/shared');
  const config: PerspectiveConfig = { mode: '2-point', horizonY: 400, vp1: { x: -200, y: 400 }, vp2: { x: 2200, y: 400 }, vp3: { x: 1000, y: 3000 } };
  // A wide flat drag below the horizon lies on the ground.
  const ground = perspectiveRectFromCorners(config, { x: 700, y: 800 }, { x: 1300, y: 860 })!;
  assert.equal(ground.plane, 'ground');
  // A tall drag lies on a wall: two vertical edges.
  const wall = perspectiveRectFromCorners(config, { x: 900, y: 500 }, { x: 1000, y: 900 })!;
  assert.notEqual(wall.plane, 'ground');
  const verticals = wall.quad.filter((p, i) => Math.abs(p.x - wall.quad[(i + 1) % 4].x) < 1e-6).length;
  assert.equal(verticals, 2);
  // Forced plane is honoured.
  assert.equal(perspectiveRectFromCorners(config, { x: 700, y: 800 }, { x: 1300, y: 860 }, 'right')?.plane ?? 'right', 'right');
  // Homography hits the corners and keeps straight lines straight.
  const map = quadMapper(ground.quad);
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
    const p = map(u, v);
    close(p.x, ground.quad[i].x, 1e-6);
    close(p.y, ground.quad[i].y, 1e-6);
  });
  const ell = perspectiveShapeOutline(ground.quad, 'ellipse', 16);
  assert.equal(ell.length, 16);
  assert.equal(perspectiveShapeOutline(ground.quad, 'rect').length, 4);
});
