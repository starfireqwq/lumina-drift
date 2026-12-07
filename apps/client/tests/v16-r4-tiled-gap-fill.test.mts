import test from 'node:test';
import assert from 'node:assert/strict';
import { gapClosedFloodMask } from '../src/engine/gapClosingFill.ts';
import { tiledGapClosedFill } from '../src/engine/tiledGapClosingFill.ts';
import { tiledBucketFill } from '../src/engine/tiledBucketFill.ts';

type Rect = { x: number; y: number; w: number; h: number };
const reader = (px: Uint8Array, width: number) => async (rect: Rect) => {
  const out = new Uint8Array(rect.w * rect.h * 4);
  for (let row = 0; row < rect.h; row++) {
    const from = ((rect.y + row) * width + rect.x) * 4;
    out.set(px.subarray(from, from + rect.w * 4), row * rect.w * 4);
  }
  return out;
};
const always = () => true;

/** Deterministic pseudo-random lines (2-3 px thick) with gaps, spread across several 256 px tiles */
function sketch(width: number, height: number, seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 0x100000000);
  const px = new Uint8Array(width * height * 4);
  const ink = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    px[i] = 20; px[i + 1] = 20; px[i + 2] = 20; px[i + 3] = 255;
  };
  for (let n = 0; n < 40; n++) {
    const x0 = rnd() * width;
    const y0 = rnd() * height;
    const x1 = rnd() * width;
    const y1 = rnd() * height;
    const thick = 2 + Math.floor(rnd() * 2);
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
    const gapAt = rnd();
    const gapLen = 3 + rnd() * 14;
    for (let k = 0; k <= steps; k++) {
      const t = k / Math.max(1, steps);
      if (Math.abs(t - gapAt) * steps < gapLen / 2) continue;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      for (let dy = 0; dy < thick; dy++) for (let dx = 0; dx < thick; dx++) ink(x + dx, y + dy);
    }
  }
  return px;
}

test('tiled gap fill matches the full-canvas gap fill pixel for pixel across tile edges', async () => {
  const width = 900;
  const height = 700;
  let compared = 0;
  for (const seed of [3, 11, 29]) {
    const px = sketch(width, height, seed);
    for (const gap of [2, 4, 7]) {
      for (const [x, y] of [[450, 350], [255, 257], [40, 660], [880, 20]]) {
        const i = (y * width + x) * 4;
        if (px[i + 3]) continue; // landed on a line
        const full = gapClosedFloodMask(px, width, height, x, y, 0, gap);
        const tiled = await tiledGapClosedFill(width, height, [{ x, y }], 0, gap, 0, reader(px, width), always);
        if (!full) { assert.equal(tiled, null, `seed ${seed} gap ${gap} at ${x},${y}: both fall back`); continue; }
        assert.ok(tiled, `seed ${seed} gap ${gap} at ${x},${y}: tiled found the core too`);
        const mask = tiled.maskFor({ x: 0, y: 0, w: width, h: height });
        let diff = 0;
        let count = 0;
        for (let p = 0; p < mask.length; p++) {
          if ((mask[p] > 0) !== (full.data[p] > 0)) diff++;
          if (mask[p]) count++;
        }
        assert.equal(diff, 0, `seed ${seed} gap ${gap} at ${x},${y}: ${diff} pixels differ`);
        assert.equal(count, full.activePixelCount);
        assert.deepEqual(tiled.bounds, full.bounds);
        compared++;
      }
    }
  }
  assert.ok(compared >= 20, `compared ${compared} fills`);
});

test('tiled gap fill: an open square on 13000 × 7000 fills only the square; the plain tiled fill leaks', async () => {
  const width = 13000;
  const height = 7000;
  // Generated on read (a full RGBA copy would be 364 MB): transparent, with a 3 px outline square
  // from (6000, 3000) to (7999, 4499), straddling tile edges, with a 12 px gap on its right side
  const x0 = 6000, y0 = 3000, x1 = 7999, y1 = 4499;
  const onLine = (x: number, y: number) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const edge = x <= x0 + 2 || x >= x1 - 2 || y <= y0 + 2 || y >= y1 - 2;
    if (!edge) return false;
    if (x >= x1 - 2 && y >= 3700 && y < 3712) return false; // the gap
    return true;
  };
  let reads = 0;
  const read = async (rect: Rect) => {
    reads++;
    const out = new Uint8Array(rect.w * rect.h * 4);
    for (let row = 0; row < rect.h; row++) {
      for (let col = 0; col < rect.w; col++) {
        if (onLine(rect.x + col, rect.y + row)) out[(row * rect.w + col) * 4 + 3] = 255;
      }
    }
    return out;
  };
  const started = performance.now();
  const fill = await tiledGapClosedFill(width, height, [{ x: 7000, y: 3800 }], 0, 6, 0, read, always);
  const ms = performance.now() - started;
  assert.ok(fill, 'found the inside of the square');
  // Like the full version, the grow-back rings (gap + 1 px) may poke a little way into the gap
  assert.deepEqual({ ...fill.bounds, maxX: 0 }, { minX: x0 + 3, minY: y0 + 3, maxX: 0, maxY: y1 - 3 });
  assert.ok(fill.bounds.maxX >= x1 - 3 && fill.bounds.maxX <= x1 + 7, `right edge ${fill.bounds.maxX}`);
  assert.ok(fill.maskFor({ x: x0 + 3, y: y0 + 3, w: 64, h: 64 }).every((v) => v === 255), 'inside is filled');
  assert.ok(fill.maskFor({ x: x1 - 3, y: 3700, w: 4, h: 12 }).some((v) => v === 255), 'the fill reaches into the gap');
  assert.ok(fill.maskFor({ x: x1 + 8, y: 3690, w: 40, h: 40 }).every((v) => v === 0), 'nothing past the gap');
  assert.equal(fill.coversCanvas, false);
  const plain = await tiledBucketFill(width, height, [{ x: 7000, y: 3800 }], 0, 0, false, read, always);
  assert.ok(plain && plain.bounds.minX === 0 && plain.bounds.maxX === width - 1, 'the plain fill leaks through the gap');
  console.log(`13000x7000 tiled gap fill: ${ms.toFixed(0)} ms, ${reads} reads`);
  assert.ok(ms < 20000, `took ${ms.toFixed(0)} ms`);
});

test('tiled gap fill: a drop in a strip thinner than the gap returns null (plain fill is used)', async () => {
  const width = 600;
  const height = 400;
  const px = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (y < 195 || y > 200) px[(y * width + x) * 4 + 3] = 255;
  assert.equal(await tiledGapClosedFill(width, height, [{ x: 300, y: 197 }], 0, 6, 0, reader(px, width), always), null);
  assert.equal(await tiledGapClosedFill(width, height, [{ x: 300, y: 197 }], 0, 0, 0, reader(px, width), always), null, 'gap 0 is off');
});

test('tiled gap fill: stops when the reference changes', async () => {
  const width = 700;
  const height = 600;
  const px = sketch(width, height, 5);
  let calls = 0;
  const fill = await tiledGapClosedFill(width, height, [{ x: 350, y: 300 }], 0, 4, 0, reader(px, width), () => ++calls < 3);
  assert.equal(fill, null);
});
