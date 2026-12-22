import assert from 'node:assert/strict';
import test from 'node:test';
import { coloursFromPicture, coverView, DEFAULT_PLACEMENT, dragPlacement, normalizePlacement } from '../src/theme/workspacePicture';

test('the picture always covers the view and follows a drag', () => {
  for (const [w, h] of [[1600, 900], [400, 900]]) for (const x of [0, 0.3, 1]) {
    const { scale, left, top } = coverView(w, h, 1000, 1000, { x, y: x, zoom: 1.5 });
    assert.ok(left <= 1e-6 && top <= 1e-6 && left + 1000 * scale >= w - 1e-6 && top + 1000 * scale >= h - 1e-6);
  }
  const at = { ...DEFAULT_PLACEMENT, zoom: 2 };
  const before = coverView(800, 600, 1000, 1000, at);
  const after = coverView(800, 600, 1000, 1000, dragPlacement(at, 30, -20, 800, 600, 1000, 1000));
  assert.deepEqual([Math.round(after.left - before.left), Math.round(after.top - before.top)], [30, -20]);
});

test('damaged settings fall back to sane ones', () => {
  assert.deepEqual(normalizePlacement({ x: 9, y: NaN, zoom: 99, blur: -1 }), { x: 1, y: 0.5, zoom: 4, blur: 0, fade: 0.35 });
  assert.deepEqual(normalizePlacement(null), { ...DEFAULT_PLACEMENT });
});

test('the accent is the lively colour, the tint the common one', () => {
  const px: number[] = [];
  for (let i = 0; i < 900; i++) px.push(30, 34, 60, 255);
  for (let i = 0; i < 100; i++) px.push(240, 110, 40, 255);
  const colours = coloursFromPicture(px)!;
  assert.equal(colours.accent, '#f06e28');
  assert.equal(colours.tint, '#1e223c');
  assert.equal(coloursFromPicture([0, 0, 0, 0]), null);
});
