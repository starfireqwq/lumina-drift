import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAffine2D, rotateTransformFrame, transformBoxAffine, transformedLiftBounds, previewImageMatrix, type TransformBox,
} from '../src/utils/transformProjection.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const lifted: TransformBox = { x: 100, y: 50, width: 200, height: 100, rotation: 0 };

test('plain box: scale about the centres and rotate', () => {
  const box: TransformBox = { x: 50, y: 50, width: 400, height: 100, rotation: Math.PI / 2 };
  const m = transformBoxAffine(lifted, box);
  const centre = applyAffine2D(m, { x: 200, y: 100 });
  near(centre.x, 250); near(centre.y, 100);
  const right = applyAffine2D(m, { x: 300, y: 100 });
  near(right.x, 250); near(right.y, 300);
});

test('turning the frame alone leaves the content where it is', () => {
  const box: TransformBox = { ...lifted };
  const turned = rotateTransformFrame(lifted, box, Math.PI / 6);
  const before = transformBoxAffine(lifted, box);
  const after = transformBoxAffine(lifted, turned);
  for (const p of [{ x: 100, y: 50 }, { x: 300, y: 150 }, { x: 170, y: 90 }]) {
    const a = applyAffine2D(before, p); const b = applyAffine2D(after, p);
    near(a.x, b.x, 1e-6); near(a.y, b.y, 1e-6);
  }
  near(turned.rotation, Math.PI / 6);
  // The frame holds the content
  const bounds = transformedLiftBounds(lifted, turned);
  near(bounds.minX, 100, 1e-6); near(bounds.maxX, 300, 1e-6);
});

test('after turning the frame, widening it slants the content', () => {
  const turned = rotateTransformFrame(lifted, { ...lifted }, Math.PI / 4);
  const wider: TransformBox = { ...turned, x: turned.x - turned.width / 2, width: turned.width * 2 };
  const m = transformBoxAffine(lifted, wider);
  // Lifted right angle is no longer a right angle
  const ex = { x: m.a, y: m.b }; const ey = { x: m.c, y: m.d };
  assert.ok(Math.abs(ex.x * ey.x + ex.y * ey.y) > 1e-3);
});

test('preview image matrix fills a plain frame', () => {
  const css = previewImageMatrix(lifted, { ...lifted, width: 400 }, 0.5);
  const [a, b, c, d, e, f] = css.slice(7, -1).split(',').map(Number);
  near(a, 1); near(b, 0); near(c, 0); near(d, 0.5); near(e, 0); near(f, 0);
});
