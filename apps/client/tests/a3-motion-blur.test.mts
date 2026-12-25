import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type MotionBlurLikeLayer,
  computeLayerMotionVector,
  computeShutterOffsets,
  estimateMotionBlurExportMultiplier,
  resolveGhostFrames,
} from '@atelier/shared';
import { applyDirectionalMotionBlurRgba } from '../src/engine/motionBlurExport.ts';

test('A3.3 stationary layer produces active=false and pixel-identical blur output', () => {
  const layer: MotionBlurLikeLayer = {
    id: 'l1',
    layerType: 'raster',
    isVisible: true,
    meta: {
      motionBlur: { enabled: true, shutterAngle: 180, previewSamples: 4, exportSamples: 16 },
      keyframes: [
        { frame: 0, x: 10, y: 10, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 32, pivotY: 32, easing: 'linear' },
        { frame: 10, x: 10, y: 10, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 32, pivotY: 32, easing: 'linear' },
      ],
    },
  };
  const byId = new Map([[layer.id, layer]]);
  const mv = computeLayerMotionVector(layer, byId, 5, 64, 64, null);
  assert.equal(mv.active, false);
  assert.equal(mv.vx, 0);
  assert.equal(mv.vy, 0);

  const src = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 123; src[i + 1] = 45; src[i + 2] = 67; src[i + 3] = 255;
  }
  const out = applyDirectionalMotionBlurRgba(src, 16, 16, mv.vx, mv.vy, 16);
  assert.deepEqual(out, src);
});

test('A3.3 velocity incorporates parent group keyframes, camera inverse motion, and aligns with directional blur', () => {
  const group: MotionBlurLikeLayer = {
    id: 'g1',
    layerType: 'group',
    isVisible: true,
    meta: {
      keyframes: [
        { frame: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 100, pivotY: 100, easing: 'linear' },
        { frame: 10, x: 100, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 100, pivotY: 100, easing: 'linear' },
      ],
      motionBlur: { enabled: true, shutterAngle: 180, previewSamples: 4, exportSamples: 16 },
    },
  };
  const child: MotionBlurLikeLayer = { id: 'c1', parentId: 'g1', layerType: 'raster', isVisible: true, meta: {} };
  const byId = new Map([[group.id, group], [child.id, child]]);
  const mv = computeLayerMotionVector(child, byId, 5, 200, 200, null);
  assert.equal(mv.active, true);
  // 10 px/frame * (180/360) = 5 px horizontal streak
  assert.ok(Math.abs(mv.vx - 5) < 0.2, `Expected vx ~ 5, got ${mv.vx}`);
  assert.ok(Math.abs(mv.vy) < 0.05);

  // Camera moving right produces negative (leftward) screen velocity on a stationary layer
  const stationary: MotionBlurLikeLayer = { id: 'bg', layerType: 'raster', isVisible: true, meta: { motionBlur: { enabled: true, shutterAngle: 180, previewSamples: 4, exportSamples: 16 } } };
  const cam: MotionBlurLikeLayer = {
    id: 'cam',
    layerType: 'group',
    isVisible: true,
    meta: {
      camera: { width: 200, height: 200, showSafeFrame: false, showGrid: false },
      keyframes: [
        { frame: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 100, pivotY: 100, easing: 'linear' },
        { frame: 10, x: 100, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 100, pivotY: 100, easing: 'linear' },
      ],
    },
  };
  const camById = new Map([[stationary.id, stationary], [cam.id, cam]]);
  const camMv = computeLayerMotionVector(stationary, camById, 5, 200, 200, cam);
  assert.equal(camMv.active, true);
  assert.ok(camMv.vx < -4, `Expected inverse camera vx < -4, got ${camMv.vx}`);

  // Directional smear matches velocity direction (horizontal streak spreads X, not Y)
  const dot = new Uint8ClampedArray(32 * 32 * 4);
  const centerIdx = (16 * 32 + 16) * 4;
  dot[centerIdx] = 255; dot[centerIdx + 1] = 255; dot[centerIdx + 2] = 255; dot[centerIdx + 3] = 255;
  const blurred = applyDirectionalMotionBlurRgba(dot, 32, 32, 10, 0, 16);
  const spreadX = blurred[(16 * 32 + 19) * 4 + 3];
  const spreadY = blurred[(19 * 32 + 16) * 4 + 3];
  assert.ok(spreadX > 0, 'Horizontal velocity must spread along X');
  assert.equal(spreadY, 0, 'Horizontal velocity must not spread along Y');
});

test('A3.3 shutter offsets, ghosting frames, and export time multiplier', () => {
  const offsets = computeShutterOffsets(180, 4);
  assert.equal(offsets.length, 4);
  assert.ok(offsets[0] > -0.25 && offsets[3] < 0.25);

  const ghosts = resolveGhostFrames({
    enabled: false,
    shutterAngle: 180,
    previewSamples: 4,
    exportSamples: 16,
    ghosting: { enabled: true, count: 3, interval: 2, opacity: 0.6, fadeCurve: 'easeOut', tintMode: 'tint', tintColor: '#ff00aa' },
  }, 5);
  assert.deepEqual(ghosts.map((g) => g.frame), [3, 1]);
  assert.ok(ghosts[0].opacity > ghosts[1].opacity);
  assert.equal(ghosts[0].tintColor, 0xff00aa);

  const movingLayer: MotionBlurLikeLayer = {
    id: 'm1',
    layerType: 'raster',
    isVisible: true,
    meta: {
      motionBlur: { enabled: true, shutterAngle: 180, previewSamples: 4, exportSamples: 16 },
      keyframes: [
        { frame: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 50, pivotY: 50, easing: 'linear' },
        { frame: 5, x: 100, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 50, pivotY: 50, easing: 'linear' },
      ],
    },
  };
  const est = estimateMotionBlurExportMultiplier([movingLayer], 0, 10, 100, 100);
  assert.ok(est.multiplier > 1, `Expected multiplier > 1, got ${est.multiplier}`);
  assert.ok(est.movingFrames > 0 && est.movingFrames < est.totalFrames);
});
