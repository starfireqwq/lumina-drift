import test from 'node:test';
import assert from 'node:assert/strict';
import { gapClosedFloodMask } from '../src/engine/gapClosingFill.ts';
import { tiledGapClosedFill } from '../src/engine/tiledGapClosingFill.ts';
import { buildTiledMask, tiledBucketFill, TILE_SIDE } from '../src/engine/tiledBucketFill.ts';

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

function emptyOutsideTiles(width: number, occupied: Array<[number, number]>) {
  const cols = Math.ceil(width / TILE_SIDE);
  const keys = new Set(occupied.map(([col, row]) => row * cols + col));
  return ({ x, y, w, h }: Rect) => {
    for (let row = Math.floor(y / TILE_SIDE); row <= Math.floor((y + h - 1) / TILE_SIDE); row++) {
      for (let col = Math.floor(x / TILE_SIDE); col <= Math.floor((x + w - 1) / TILE_SIDE); col++) {
        if (keys.has(row * cols + col)) return false;
      }
    }
    return true;
  };
}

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
    for (const gap of [2, 4, 7, 24]) {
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

test('sparse-reference shortcuts preserve both tiled masks and skip reads of empty blocks', async () => {
  const width = 2379, height = 530;
  const canvas = { x: 0, y: 0, w: width, h: height };
  const px = new Uint8Array(width * height * 4);
  // The second seed reaches the distant opaque stripe across tiles already filled by the first.
  for (let y = 100; y < 200; y++) {
    for (let x = 90; x < 155; x++) px[(y * width + x) * 4 + 3] = 100;
    for (let x = 80; x < 104; x++) px[(y * width + x) * 4 + 3] = 255;
  }
  for (let y = 150; y < 200; y++) {
    for (let x = 691; x < 720; x++) px[(y * width + x) * 4 + 3] = 200;
  }
  const isRectEmpty = emptyOutsideTiles(width, [[0, 0], [2, 0]]);
  const readPixels = reader(px, width);
  let baselineReads = 0;
  let optimizedReads = 0;
  const baseline = (rect: Rect) => { baselineReads++; return readPixels(rect); };
  const sparse = (rect: Rect) => {
    assert.equal(isRectEmpty(rect), false, 'empty references must never reach read()');
    optimizedReads++;
    return readPixels(rect);
  };
  for (const [x, y] of [[1700, 50], [90, 150]]) {
    const seeds = [{ x, y }];
    const full = gapClosedFloodMask(px, width, height, x, y, 0, 6);
    const classic = await tiledGapClosedFill(width, height, seeds, 0, 6, 0, baseline, always);
    const optimized = await tiledGapClosedFill(width, height, seeds, 0, 6, 0, sparse, always, { isRectEmpty });
    assert.ok(full && classic && optimized);
    assert.deepEqual(optimized.maskFor(canvas), full.data);
    assert.deepEqual(optimized.maskFor(canvas), classic.maskFor(canvas));
    assert.deepEqual(optimized.bounds, full.bounds);
  }
  assert.ok(optimizedReads * 2 <= baselineReads, `gap fill read ${optimizedReads} vs ${baselineReads}`);

  baselineReads = optimizedReads = 0;
  const seeds = [{ x: 1700, y: 50 }, { x: 120, y: 150 }];
  for (const wrap of [false, true]) {
    const classic = await tiledBucketFill(width, height, seeds, 60, 0, wrap, baseline, always);
    const optimized = await tiledBucketFill(width, height, seeds, 60, 0, wrap, sparse, always, { isRectEmpty });
    assert.ok(classic && optimized);
    const mask = optimized.maskFor(canvas);
    assert.equal(mask[175 * width + 710], 255, 'the second seed can still cross the previously filled tiles');
    assert.deepEqual(mask, classic.maskFor(canvas));
    assert.deepEqual(optimized.bounds, classic.bounds);
  }
  assert.ok(optimizedReads * 2 <= baselineReads, `plain fill read ${optimizedReads} vs ${baselineReads}`);
});

test('tiled mask queries and chunk copies agree with disk expansion at partial tiles and wrap seams', () => {
  const width = 775, height = 527, cols = Math.ceil(width / TILE_SIDE);
  const points = new Set(['772,5', '8,525', '258,260']);
  const filled = (x: number, y: number) => (x < 256 && y < 256) || (x >= 768 && y >= 512) || points.has(`${x},${y}`);
  const tiles = new Map<number, Uint8Array>();
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      const key = Math.floor(y / TILE_SIDE) * cols + Math.floor(x / TILE_SIDE);
      let tile = tiles.get(key);
      if (!tile) { tile = new Uint8Array(TILE_SIDE * TILE_SIDE / 8); tiles.set(key, tile); }
      const i = (y % TILE_SIDE) * TILE_SIDE + x % TILE_SIDE;
      tile[i >> 3] |= 1 << (i & 7);
      count++;
    }
  }
  const cases = [
    { x: 0, y: 0, w: 256, h: 256 }, { x: 768, y: 512, w: 7, h: 15 },
    { x: 246, y: 247, w: 270, h: 23 }, { x: -7, y: -4, w: 22, h: 18 },
    { x: 764, y: 519, w: 24, h: 20 }, { x: 0, y: 525, w: 16, h: 2 },
    { x: 520, y: 300, w: 101, h: 98 }, { x: -12, y: 518, w: 799, h: 20 },
  ];
  for (const wrap of [false, true]) {
    for (const radius of [0, 5]) {
      const mask = buildTiledMask(width, height, tiles, count, { minX: 0, minY: 0, maxX: 774, maxY: 526 }, radius, wrap);
      assert.ok(mask.isRectFull(cases[0]) && mask.isRectFull(cases[1]));
      assert.equal(mask.isRectFull(cases[2]), false);
      assert.equal(mask.isRectEmpty(cases[6]), true);
      assert.equal(mask.isRectEmpty({ x: 7, y: 526, w: 2, h: 1 }), false);
      assert.equal(mask.isRectFull({ x: 775, y: 0, w: 6, h: 7 }), wrap);
      assert.equal(mask.isRectEmpty({ x: 775, y: 104, w: 2, h: 3 }), !wrap && radius === 0);
      for (const rect of cases) {
        const pixels = mask.maskFor(rect);
        for (let i = 0; i < pixels.length; i++) {
          const x = rect.x + i % rect.w, y = rect.y + Math.floor(i / rect.w);
          let expected = 0;
          for (let dy = -radius; dy <= radius && !expected; dy++) {
            for (let dx = -radius; dx <= radius && !expected; dx++) {
              if (dx * dx + dy * dy > radius * radius) continue;
              const sx = wrap ? ((x + dx) % width + width) % width : x + dx;
              const sy = wrap ? ((y + dy) % height + height) % height : y + dy;
              if (sx >= 0 && sx < width && sy >= 0 && sy < height && filled(sx, sy)) expected = 255;
            }
          }
          if (pixels[i] !== expected) assert.equal(pixels[i], expected, `pixel ${x},${y}, radius ${radius}, wrap ${wrap}`);
        }
      }
    }
  }
});

test('8192 × 8192 sparse gap fill reads only the occupied block', async (t) => {
  const width = 8192, height = 8192;
  const isRectEmpty = emptyOutsideTiles(width, [[17, 17]]);
  let reads = 0;
  const read = async (rect: Rect) => {
    assert.equal(isRectEmpty(rect), false);
    reads++;
    const pixels = new Uint8Array(rect.w * rect.h * 4);
    for (let y = 4420; y < 4480; y++) {
      for (let x = 4420; x < 4480; x++) pixels[((y - rect.y) * rect.w + x - rect.x) * 4 + 3] = 255;
    }
    return pixels;
  };
  const started = performance.now();
  const fill = await tiledGapClosedFill(width, height, [{ x: 20, y: 20 }], 0, 8, 0, read, always, { isRectEmpty });
  const ms = performance.now() - started;
  assert.ok(fill);
  assert.equal(reads, 1);
  assert.deepEqual(fill.bounds, { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 });
  assert.equal(fill.isRectFull({ x: 6912, y: 6912, w: 1024, h: 1024 }), true);
  assert.equal(fill.maskFor({ x: 4440, y: 4440, w: 1, h: 1 })[0], 0);
  t.diagnostic(`${ms.toFixed(0)} ms, ${reads} read`);
  assert.ok(ms < 1000, `sparse fill took ${ms.toFixed(0)} ms`);
});
