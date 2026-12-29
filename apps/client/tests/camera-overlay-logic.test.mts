import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCameraDragDelta, applyTwoFingerCameraGesture, computeCameraOverlayLayout, findAdjacentCameraKeyframe,
} from '../src/components/workspace/cameraOverlayLogic.ts';

const origin = { x: 0, y: 0 };
const transform = {
  x: 3, y: 5, rotation: 0, scaleX: 1, scaleY: 1, pivotX: 40, pivotY: 20, z: 0, opacity: 1, active: true,
};
const base = { startTransform: transform, axisLock: 'none' as const, minScale: 0.25, maxScale: 3 };
const drag = {
  ...base, start: origin, cur: { x: 8, y: -12 }, center: origin, startDist: 10, startAngle: 0, shiftKey: false,
};
const box = {
  screenCorners: [origin, { x: 0, y: 200 }, { x: -110, y: 200 }, { x: -110, y: 0 }],
  mode: 'all' as const, isTouchOrCompact: false, isDragging: false,
};

test('rotated desktop frame at the compact threshold', () => {
  assert.deepEqual(computeCameraOverlayLayout(box), {
    screenWidth: 200, screenHeight: 110, isCompactBox: false, rotateDistance: 30,
    badgePlacement: 'top', cornerHitRadius: 12, rotateHitRadius: 13, centerHitRadius: 14,
    showMoveHandle: true, showScaleHandles: true, showRotateHandle: true, pathNodesInteractive: true,
  });
  assert.equal(computeCameraOverlayLayout({ ...box, isDragging: true }).pathNodesInteractive, false);
  const touch = computeCameraOverlayLayout({ ...box, isTouchOrCompact: true });
  assert.deepEqual([touch.rotateDistance, touch.cornerHitRadius, touch.rotateHitRadius, touch.centerHitRadius], [44, 20, 22, 20]);
});

test('small frame modes isolate handles and protect motion nodes', () => {
  for (const mode of ['all', 'move', 'scale', 'rotate'] as const) {
    const l = computeCameraOverlayLayout({ ...box, mode, screenCorners: [...box.screenCorners.slice(0, 3), { x: -109, y: 0 }] });
    assert.equal(l.badgePlacement, 'bottom');
    assert.equal(l.rotateDistance, 44);
    assert.equal(l.pathNodesInteractive, mode === 'all');
    assert.equal(l.showMoveHandle, mode === 'all' || mode === 'move');
    assert.equal(l.showScaleHandles, mode === 'all' || mode === 'scale');
    assert.equal(l.showRotateHandle, mode === 'all' || mode === 'rotate');
  }
});

test('move honors explicit locks before shift and breaks ties horizontally', () => {
  assert.deepEqual(applyCameraDragDelta('move', drag), { ...transform, x: 11, y: -7 });
  assert.equal(applyCameraDragDelta('move', { ...drag, shiftKey: true, axisLock: 'x' }).y, 5);
  assert.equal(applyCameraDragDelta('move', { ...drag, axisLock: 'y' }).x, 3);
  assert.equal(applyCameraDragDelta('move', { ...drag, shiftKey: true }).x, 3);
  assert.equal(applyCameraDragDelta('move', { ...drag, shiftKey: true, cur: { x: 8, y: 8 } }).y, 5);
});

test('uniform zoom clamps both extremes and rotation snaps to 15 degrees', () => {
  for (const [x, expected] of [[0, 0.25], [15, 1.5], [100, 3]]) {
    const result = applyCameraDragDelta('scale', { ...drag, cur: { x, y: 0 } });
    assert.deepEqual([result.scaleX, result.scaleY], [expected, expected]);
  }
  assert.equal(applyCameraDragDelta('rotate', { ...drag, cur: { x: 3, y: 1 }, shiftKey: true }).rotation, Math.PI / 12);
  assert.equal(applyCameraDragDelta('rotate', { ...drag, cur: { x: 0, y: 1 } }).rotation, Math.PI / 2);
});

const pair = {
  ...base, startP1: origin, startP2: { x: 10, y: 0 }, curP1: { x: 9, y: 2 }, curP2: { x: 9, y: 22 },
  screenToCanvasDelta: (dx: number, dy: number) => ({ x: dx / 2, y: dy / 2 }),
};
test('pinch, twist and translated midpoint combine with canvas axis lock', () => {
  assert.deepEqual(applyTwoFingerCameraGesture(pair), {
    ...transform, x: 5, y: 11, scaleX: 2, scaleY: 2, rotation: Math.PI / 2,
  });
  assert.equal(applyTwoFingerCameraGesture({ ...pair, axisLock: 'y' }).x, 3);
  const pinch = applyTwoFingerCameraGesture({ ...pair, curP2: { x: 109, y: 5 } });
  assert.equal(pinch.rotation, 0);
  assert.equal(pinch.scaleX, 3);
});

test('strict adjacent frames with unsorted and absent keys', () => {
  const keys = [20, 5, 8, 10, 12].map(frame => ({ ...transform, frame, easing: 'linear' as const }));
  assert.equal(findAdjacentCameraKeyframe(keys, 9.6, -1), 8);
  assert.equal(findAdjacentCameraKeyframe(keys, 10.4, 1), 12);
  assert.equal(findAdjacentCameraKeyframe(keys, 20, 1), null);
  assert.equal(findAdjacentCameraKeyframe(keys, 5, -1), null);
  assert.equal(findAdjacentCameraKeyframe(undefined, 0, 1), null);
  assert.equal(findAdjacentCameraKeyframe(null, 0, -1), null);
});
