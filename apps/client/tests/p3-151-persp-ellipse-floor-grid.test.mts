import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  computeCamera3DFloorGridSegments,
  computePerspectiveGridLines,
  createDefaultCameraConfig,
  normalizeLayerRulerMeta,
  perspectiveInscribedEllipse,
  perspectivePlaneAxes,
  perspectivePlaneEllipseQuad,
  perspectivePlaneEllipseSizeForPoint,
  projectWorldPointToCamera,
  snapPointToPerspectivePlaneEllipse,
  type CameraPerspectiveConfig,
  type PerspectiveConfig,
} from '@atelier/shared';
import { orientCamera, setStraightFrustum } from '../src/engine/reference3d/scene3dThree.ts';
import { translations } from '../src/locales/all.ts';

function pointToSegmentDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

test('15.1: inscribed perspective ellipse is tangent to all 4 quad edges across modes and planes', () => {
  const configs: Array<{ name: string; cfg: PerspectiveConfig; center: { x: number; y: number } }> = [
    {
      name: '1-point',
      cfg: {
        mode: '1-point',
        horizonY: 360,
        vp1: { x: 640, y: 360 },
        vp2: { x: 1400, y: 360 },
        vp3: { x: 640, y: 1200 },
      },
      center: { x: 520, y: 560 },
    },
    {
      name: '2-point',
      cfg: {
        mode: '2-point',
        horizonY: 360,
        vp1: { x: 120, y: 360 },
        vp2: { x: 1180, y: 360 },
        vp3: { x: 640, y: 1200 },
      },
      center: { x: 640, y: 540 },
    },
    {
      name: '3-point',
      cfg: {
        mode: '3-point',
        horizonY: 340,
        vp1: { x: 100, y: 340 },
        vp2: { x: 1200, y: 340 },
        vp3: { x: 640, y: 1300 },
      },
      center: { x: 620, y: 520 },
    },
    {
      name: 'isometric',
      cfg: {
        mode: 'isometric',
        horizonY: 360,
        vp1: { x: 0, y: 360 },
        vp2: { x: 1280, y: 360 },
        vp3: { x: 640, y: 1200 },
      },
      center: { x: 640, y: 500 },
    },
    {
      name: 'camera-rectilinear',
      cfg: {
        mode: 'camera',
        horizonY: 360,
        vp1: { x: 100, y: 360 },
        vp2: { x: 1200, y: 360 },
        vp3: { x: 640, y: 1200 },
        camera: { ...createDefaultCameraConfig(1280, 720), yaw: 28, pitch: -14, roll: 5, fov: 65 },
      },
      center: { x: 640, y: 480 },
    },
  ];

  for (const { name, cfg, center } of configs) {
    for (const plane of ['ground', 'left', 'right'] as const) {
      const quad = perspectivePlaneEllipseQuad(cfg, plane, center, 180);
      assert.ok(quad, `${name}/${plane} quad must exist`);
      const { points, tangents } = perspectiveInscribedEllipse(quad, 96);
      assert.equal(points.length, 96);

      // Each of the 4 mid-edge tangents must lie on its quad edge within 0.01 px
      for (let e = 0; e < 4; e++) {
        const a = quad[e];
        const b = quad[(e + 1) % 4];
        const d = pointToSegmentDist(tangents[e], a, b);
        assert.ok(d < 0.01, `${name}/${plane} tangent ${e} dist=${d}`);
        // Also snapped points at tangent angles stay within 0.5 px of edge
        const snapped = snapPointToPerspectivePlaneEllipse(tangents[e], cfg, plane, center, 180);
        assert.ok(snapped, `${name}/${plane} snap must succeed`);
        assert.ok(pointToSegmentDist(snapped.point, a, b) < 0.5, `${name}/${plane} snapped tangent dist`);
      }

      // Solving size from a point on the inscribed ellipse recovers original size tightly
      const testPt = points[13];
      const solved = perspectivePlaneEllipseSizeForPoint(testPt, cfg, plane, center);
      assert.ok(solved !== null && Math.abs(solved - 180) < 0.5, `${name}/${plane} solved=${solved}`);
    }
  }
});

test('15.1: curved camera projections return null for perspectivePlaneAxes (safe fallback to manual)', () => {
  const cfg: PerspectiveConfig = {
    mode: 'camera',
    horizonY: 360,
    vp1: { x: 0, y: 360 },
    vp2: { x: 1280, y: 360 },
    vp3: { x: 640, y: 1200 },
    camera: { ...createDefaultCameraConfig(1280, 720), projection: 'fisheye', fov: 180 },
  };
  assert.equal(perspectivePlaneAxes(cfg), null);
});

test('15.1: 3D floor grid projection matches Three.js orientCamera + setStraightFrustum within < 1 px', () => {
  const W = 1280;
  const H = 800;
  const cases = [
    { yaw: 0, pitch: -12, roll: 0, fov: 65, place: { x: 0, z: 6, height: 1.7, quarter: 0 }, spacing: 1 },
    { yaw: 32, pitch: -18, roll: 6, fov: 55, place: { x: -2.4, z: 8.5, height: 2.2, quarter: 1 }, spacing: 1 },
    { yaw: -25, pitch: 8, roll: -9, fov: 78, place: { x: 1.5, z: 5.0, height: 0.9, quarter: 2 }, spacing: 0.5 },
    { yaw: 40, pitch: -35, roll: 0, fov: 50, place: { x: 3.1, z: -4.2, height: 4.0, quarter: 3 }, spacing: 2 },
  ];

  for (const tc of cases) {
    const lens: CameraPerspectiveConfig = {
      center: { x: W * 0.5, y: H * 0.5 },
      frameWidth: W,
      fov: tc.fov,
      yaw: tc.yaw,
      pitch: tc.pitch,
      roll: tc.roll,
      projection: 'rectilinear',
    };
    const cam = new THREE.PerspectiveCamera();
    orientCamera(cam, lens, tc.place);
    setStraightFrustum(cam, lens, { x0: 0, y0: 0, x1: W, y1: H });

    const testPoints: [number, number, number][] = [
      [0, 0, 0], [1, 0, 0], [-2, 0, 3], [0, 0, -2], [3, 0, 1],
    ];
    for (const [wx, wy, wz] of testPoints) {
      const ours = projectWorldPointToCamera(lens, tc.place, [wx, wy, wz]);
      const v = new THREE.Vector3(wx, wy, wz).project(cam);
      const threeBehind = v.z > 1 || v.z < -1;
      if (threeBehind || !ours) continue;
      const tx = ((v.x + 1) * 0.5) * W;
      const ty = ((1 - v.y) * 0.5) * H;
      const err = Math.hypot(ours.x - tx, ours.y - ty);
      assert.ok(err < 1.0, `mismatch err=${err}px for case=${JSON.stringify(tc)} pt=${wx},${wy},${wz}`);
    }

    const segs = computeCamera3DFloorGridSegments(lens, { xy: false, xz: true, yz: false }, tc.spacing, tc.place);
    assert.ok(segs.length >= 4, 'floor grid must emit visible segments');
    const viaGridApi = computePerspectiveGridLines({
      mode: 'camera',
      horizonY: H / 2,
      vp1: { x: 0, y: H / 2 },
      vp2: { x: W, y: H / 2 },
      vp3: { x: W / 2, y: H },
      camera: lens,
      grid: { enabled: true, planes: { xy: false, xz: true, yz: false }, spacing: 80, alignFloor3D: true, floorSpacingMeters: tc.spacing },
    }, W, H, tc.place);
    assert.equal(viaGridApi.length, segs.length);
  }
});

test('15.1: layer-ruler preserves optional snapToPerspective, plane, alignFloor3D & floorSpacingMeters', () => {
  const normalized = normalizeLayerRulerMeta({
    scope: 'target_layer',
    enabled: true,
    mode: 'persp_ellipse',
    perspEllipse: {
      centerX: 500,
      centerY: 400,
      angleDeg: 25,
      minorRatio: 0.4,
      stepRadius: 64,
      showTangentBox: true,
      snapToPerspective: true,
      plane: 'left',
    },
  });
  assert.ok(normalized?.perspEllipse);
  assert.equal(normalized.perspEllipse.snapToPerspective, true);
  assert.equal(normalized.perspEllipse.plane, 'left');
  assert.equal(normalized.perspEllipse.angleDeg, 25, 'manual angle retained when switching back');
  assert.equal(normalized.perspEllipse.minorRatio, 0.4, 'manual ratio retained when switching back');

  const persp = normalizeLayerRulerMeta({
    scope: 'target_layer',
    enabled: true,
    mode: 'perspective',
    perspective: {
      mode: 'camera',
      horizonY: 400,
      vp1: { x: 100, y: 400 },
      vp2: { x: 1100, y: 400 },
      vp3: { x: 600, y: 1200 },
      grid: {
        enabled: true,
        planes: { xy: false, xz: true, yz: false },
        spacing: 80,
        alignFloor3D: true,
        floorSpacingMeters: 1.5,
      },
    },
  });
  assert.equal(persp?.perspective?.grid?.alignFloor3D, true);
  assert.equal(persp?.perspective?.grid?.floorSpacingMeters, 1.5);
});

test('15.1: four-locale strings complete for perspective ellipse plane & 3D floor grid', () => {
  const keys = [
    'perspEllipseSnapPlane', 'perspEllipsePlaneGround', 'perspEllipsePlaneLeft',
    'perspEllipsePlaneRight', 'perspEllipseRectilinearOnly', 'perspGridAlign3D',
    'perspGridSpacingMeters', 'perspGridAlign3DHint',
  ] as const;
  for (const [lang, t] of Object.entries(translations)) {
    for (const k of keys) {
      assert.ok((t.rulers as Record<string, string>)[k]?.trim(), `${lang}.rulers.${k}`);
    }
  }
});
