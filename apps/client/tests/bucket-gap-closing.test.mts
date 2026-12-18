import test from 'node:test';
import assert from 'node:assert/strict';
import { floodFillMagicWand } from '@atelier/shared';
import { clampGapPx, GAP_CLOSING_MAX_PX, gapClosedFloodMask } from '../src/engine/gapClosingFill.ts';

const W = 320;
const H = 320;
/** Transparent canvas with a 3 px square outline from 20 to 300, open on the right by `gapPx` */
function outline(gapPx: number) {
  const px = new Uint8Array(W * H * 4);
  const ink = (x: number, y: number) => { px[(y * W + x) * 4 + 3] = 255; };
  for (let a = 20; a <= 300; a++) {
    for (const b of [20, 21, 22, 298, 299, 300]) { ink(a, b); ink(b, a); }
  }
  for (let y = 160 - gapPx / 2; y < 160 + gapPx / 2; y++) for (const x of [298, 299, 300]) px[(y * W + x) * 4 + 3] = 0;
  return px;
}

test('gap setting: whole px in 0..32, junk is 0', () => {
  assert.equal(GAP_CLOSING_MAX_PX, 32);
  assert.equal(clampGapPx(99), 32);
  assert.equal(clampGapPx(-4), 0);
  assert.equal(clampGapPx(7.6), 8);
  assert.equal(clampGapPx('x'), 0);
  assert.equal(clampGapPx(undefined), 0);
});

test('a 40 px break leaks below 20 px of gap closing and is sealed above it', () => {
  const px = outline(40);
  const plain = floodFillMagicWand(px, W, H, 160, 160, 0, true);
  const inside = 275 * 275;
  assert.ok(plain.activePixelCount > inside * 1.1, 'the plain fill runs out through the break');
  const narrow = gapClosedFloodMask(px, W, H, 160, 160, 0, 12);
  assert.ok(narrow && narrow.activePixelCount > inside * 1.1, '12 px closes at most 24 px: still leaks');
  const wide = gapClosedFloodMask(px, W, H, 160, 160, 0, 24);
  assert.ok(wide, 'a mask comes back');
  assert.ok(wide.activePixelCount >= inside - 8 && wide.activePixelCount <= inside + 24 * 40,
    `fills the square and at most the break (${wide.activePixelCount} vs ${inside})`);
  assert.ok(wide.bounds.maxX <= 300 + 24, `does not run out to the right (${wide.bounds.maxX})`);
});
