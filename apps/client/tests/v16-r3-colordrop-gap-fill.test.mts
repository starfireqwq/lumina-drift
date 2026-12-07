import test from 'node:test';
import assert from 'node:assert/strict';
import { floodFillMagicWand } from '@atelier/shared';
import { gapClosedFloodMask } from '../src/engine/gapClosingFill.ts';
import { bucketMask } from '../src/engine/rasterToolPixels.ts';

const W = 80;
const H = 80;
/** Transparent canvas with a 2 px black square outline from 10 to 60, open on the right by `gapPx` */
function outline(gapPx: number) {
  const px = new Uint8Array(W * H * 4);
  const ink = (x: number, y: number) => { const i = (y * W + x) * 4; px[i + 3] = 255; };
  for (let a = 10; a <= 61; a++) {
    for (const b of [10, 11, 60, 61]) {
      ink(a, b); // top / bottom
      ink(b, a); // left / right
    }
  }
  const mid = 35;
  for (let y = mid - Math.floor(gapPx / 2); y < mid - Math.floor(gapPx / 2) + gapPx; y++) {
    for (const x of [60, 61]) px[(y * W + x) * 4 + 3] = 0;
  }
  return px;
}
const inside = 48 * 48; // 12..59 on both axes

test('ColorDrop gap fill: an open outline leaks with the plain fill but not with gap closing', () => {
  const px = outline(5);
  const plain = floodFillMagicWand(px, W, H, 30, 30, 0, true);
  assert.ok(plain.activePixelCount > inside * 2, 'the plain fill runs out through the gap');
  const closed = gapClosedFloodMask(px, W, H, 30, 30, 0, 3);
  assert.ok(closed, 'a mask comes back');
  assert.ok(closed.activePixelCount >= inside - 4 && closed.activePixelCount <= inside + 40,
    `fills the square and at most a sliver of the gap (${closed.activePixelCount} vs ${inside})`);
  assert.ok(closed.bounds.maxX <= 66, `does not run out to the right (${closed.bounds.maxX})`);
  // reaches the lines (no halo): a pixel right next to the inner edge is filled
  assert.equal(closed.data[12 * W + 12], 255);
  assert.equal(closed.data[30 * W + 59], 255);
  // never more than the plain fill
  for (let i = 0; i < W * H; i++) if (closed.data[i]) assert.equal(plain.data[i], 255);
});

test('ColorDrop gap fill: a gap wider than 2 × the setting is still open; 0 turns it off', () => {
  const px = outline(9);
  const closed = gapClosedFloodMask(px, W, H, 30, 30, 0, 3);
  assert.ok(closed && closed.activePixelCount > inside * 2, 'a 9 px hole is not shut by a 3 px setting');
  assert.equal(gapClosedFloodMask(px, W, H, 30, 30, 0, 0), null);
  const wider = gapClosedFloodMask(px, W, H, 30, 30, 0, 5);
  assert.ok(wider && wider.activePixelCount < inside + 80, 'a 5 px setting shuts it');
});

test('ColorDrop gap fill: a drop next to a line still finds the shape; a thin strip falls back', () => {
  const px = outline(5);
  const near = gapClosedFloodMask(px, W, H, 13, 13, 0, 3);
  assert.ok(near && near.activePixelCount >= inside - 4 && near.activePixelCount <= inside + 40);
  // a 3 px strip between two lines: no core, the caller uses the plain fill
  const strip = new Uint8Array(W * H * 4);
  for (let x = 0; x < W; x++) for (const y of [20, 24]) strip[(y * W + x) * 4 + 3] = 255;
  assert.equal(gapClosedFloodMask(strip, W, H, 40, 22, 0, 3), null);
});

test('ColorDrop gap fill: bucketMask uses it when asked and keeps the plain fill otherwise', () => {
  const px = outline(5);
  const plain = bucketMask(px.slice(), W, H, [{ x: 30, y: 30 }], 0, 0, false);
  const gap = bucketMask(px.slice(), W, H, [{ x: 30, y: 30 }], 0, 0, false, 3);
  const count = (m: Uint8Array | null | undefined) => (m ? m.reduce((n, v) => n + (v ? 1 : 0), 0) : W * H);
  assert.ok(count(plain?.data) > inside * 2);
  assert.ok(count(gap?.data) <= inside + 40);
});

/** Exact chamfer threshold and whole-mask growth, independent of the production queues. */
function exhaustiveMask(pixels: Uint8Array, w: number, h: number, sx: number, sy: number, gap: number) {
  const similar = floodFillMagicWand(pixels, w, h, sx, sy, 0, false).data;
  const near: Array<[number, number]> = [];
  for (let dy = -gap; dy <= gap; dy++) {
    for (let dx = -gap; dx <= gap; dx++) {
      if (3 * Math.max(Math.abs(dx), Math.abs(dy)) + Math.min(Math.abs(dx), Math.abs(dy)) <= 3 * gap) {
        near.push([dx, dy]);
      }
    }
  }
  const core = similar.map((value, i) => {
    if (!value) return 0;
    const x = i % w, y = Math.floor(i / w);
    return near.every(([dx, dy]) => x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h ||
      similar[(y + dy) * w + x + dx] > 0) ? 255 : 0;
  });
  const seed = sy * w + sx;
  assert.equal(core[seed], 255, 'fixture seeds must start inside the core');
  let mask = new Uint8Array(w * h);
  mask[seed] = 255;
  const pending = [seed];
  while (pending.length) {
    const i = pending.pop()!;
    const x = i % w, y = Math.floor(i / w);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = x + dx, ny = y + dy, j = ny * w + nx;
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && core[j] && !mask[j]) {
        mask[j] = 255;
        pending.push(j);
      }
    }
  }
  for (let ring = 0; ring <= gap; ring++) {
    mask = mask.map((value, i) => {
      if (value || !similar[i]) return value;
      const x = i % w, y = Math.floor(i / w);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          if (mask[ny * w + nx]) return 255;
        }
      }
      return 0;
    });
  }
  return mask;
}

test('ColorDrop boundary growth matches full-ring growth in narrow passages, diagonal corners and open areas', () => {
  const width = 137, height = 93;
  const walls = {
    passage: (x: number, y: number) => x >= 50 && x <= 62 && (y < 43 || y > 47),
    corners: (x: number, y: number) => (x <= 64 && y >= 47) || (x >= 66 && y <= 45) ||
      (x >= 66 && x < 73 && y === 46),
    open: (x: number, y: number) => (x === 83 && y < 8) || (x >= 105 && x < 108 && y >= 50 && y < 57),
  };
  for (const [shape, wall] of Object.entries(walls)) {
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (wall(x, y)) pixels[(y * width + x) * 4 + 3] = 255;
      }
    }
    for (const gap of [1, 3, 6, 12]) {
      const expected = exhaustiveMask(pixels, width, height, 17, 23, gap);
      const fill = gapClosedFloodMask(pixels, width, height, 17, 23, 0, gap);
      assert.ok(fill, `${shape} at gap ${gap}`);
      assert.deepEqual(fill.data, expected, `${shape} at gap ${gap}`);
      assert.equal(fill.activePixelCount, expected.reduce((count, value) => count + Number(value > 0), 0));
    }
  }
});

test('ColorDrop gap fill: 2000 × 1500 stays fast enough for a drop', () => {
  const w = 2000;
  const h = 1500;
  const px = new Uint8Array(w * h * 4);
  for (let x = 100; x < 1900; x++) for (const y of [100, 1400]) px[(y * w + x) * 4 + 3] = 255;
  for (let y = 100; y < 1400; y++) for (const x of [100, 1900]) if (y < 700 || y > 705) px[(y * w + x) * 4 + 3] = 255;
  const t0 = performance.now();
  const m = gapClosedFloodMask(px, w, h, 1000, 750, 0, 4);
  const ms = performance.now() - t0;
  assert.ok(m && m.bounds.maxX < 1910, 'stays inside the big frame');
  assert.ok(ms < 2500, `took ${Math.round(ms)} ms`);
});
