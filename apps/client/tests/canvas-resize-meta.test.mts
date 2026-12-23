import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyAffinePoint, evaluateCameraFrame, evaluateTransformKeyframes, resizedLayerMeta, transformToAffineMatrix, unpackPaintAreas,
  type LayerMeta, type TransformKeyframe,
} from '@atelier/shared';

const from = { width: 1600, height: 1200 }, to = { width: 2000, height: 1300 };
const there = { dx: 150, dy: -40, from, to }, back = { dx: -150, dy: 40, from: to, to: from };
const key = (frame: number, more: Partial<TransformKeyframe>): TransformKeyframe => ({
  frame, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: 800, pivotY: 600, easing: 'linear', ...more,
});
const keys = [key(0, { x: 60, y: -30, scaleX: 0.7, scaleY: 0.7 }), key(20, { x: -200, y: 90, rotation: 35, pivotX: 500, pivotY: 300 })];
const near = (a: { x: number; y: number }, b: { x: number; y: number }, what: string) =>
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.01, `${what}: ${JSON.stringify(a)} ${JSON.stringify(b)}`);

test('a camera frame keeps showing the same part of the picture after a resize', () => {
  const camera = { width: 960, height: 540 }, moved = resizedLayerMeta({ camera, keyframes: keys }, there)!;
  for (const frame of [0, 7, 20]) {
    const a = evaluateCameraFrame(camera, keys, frame, from.width, from.height).corners;
    const b = evaluateCameraFrame(camera, moved.keyframes, frame, to.width, to.height).corners;
    a.forEach((corner, i) => near({ x: corner.x + there.dx, y: corner.y + there.dy }, b[i], `frame ${frame} corner ${i}`));
  }
  // Also when the canvas only grows to the right and down
  const grown = resizedLayerMeta({ camera, keyframes: keys }, { dx: 0, dy: 0, from, to })!;
  near(evaluateCameraFrame(camera, keys, 5, from.width, from.height).corners[0], evaluateCameraFrame(camera, grown.keyframes, 5, to.width, to.height).corners[0], 'grown');
});

test('a layer that moves on the timeline takes the same way over the picture', () => {
  const moved = resizedLayerMeta({ keyframes: keys }, there)!, at = { x: 420, y: 777 };
  for (const frame of [0, 9, 20]) {
    const a = applyAffinePoint(transformToAffineMatrix(evaluateTransformKeyframes(keys, frame, 800, 600)), at.x, at.y);
    const b = applyAffinePoint(transformToAffineMatrix(evaluateTransformKeyframes(moved.keyframes, frame, 1000, 650)), at.x + there.dx, at.y + there.dy);
    near({ x: a.x + there.dx, y: a.y + there.dy }, b, `frame ${frame}`);
  }
});

test('text, arcs, matched points, colour areas and layer rulers move, and come back with undo', () => {
  const meta: LayerMeta = {
    text: { content: 'a', x: 10, y: 20 } as LayerMeta['text'],
    cel: { hold: 3, spacing: { stops: [0.5], path: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }], pins: [[1, 2, 3, 4]] } },
    celPaint: { areas: [100, 200, 3, 1, 300, 400, -1, 0] },
    ruler: { enabled: true, scope: 'all', mode: 'symmetry', symmetry: { centerX: 800, centerY: 600 } } as unknown as LayerMeta['ruler'],
  };
  const moved = resizedLayerMeta(meta, there)!;
  assert.deepEqual([moved.text!.x, moved.text!.y], [160, -20]);
  assert.deepEqual(moved.cel!.spacing!.path, [{ x: 151, y: -38 }, { x: 153, y: -36 }, { x: 155, y: -34 }]);
  assert.deepEqual(moved.cel!.spacing!.pins, [[151, -38, 153, -36]]);
  assert.equal(moved.cel!.hold, 3);
  assert.deepEqual(unpackPaintAreas(moved.celPaint).map((a) => [a.x, a.y, a.color]), [[250, 160, 3], [450, 360, null]]);
  assert.deepEqual([moved.ruler!.symmetry!.centerX, moved.ruler!.symmetry!.centerY], [950, 560]);
  assert.deepEqual(resizedLayerMeta(moved, back), meta);
});

test('a layer with nothing on the canvas is left alone', () => {
  assert.equal(resizedLayerMeta(null, there), null);
  assert.equal(resizedLayerMeta({ cel: { hold: 2 }, paletteColor: 'red' }, there), null);
  assert.equal(resizedLayerMeta({ text: { x: 1, y: 2 } as LayerMeta['text'] }, { ...there, dx: 0, dy: 0 }), null);
});
