import test from 'node:test';
import assert from 'node:assert/strict';
import { DynamicStabilizer, PixelPerfectFilter, stabilizerLevelToPercent, stabilizerPercentToLevel, stabilizerSpeedMix, STABILIZER_FAST_SPEED, STABILIZER_SLOW_SPEED } from '@atelier/shared';
import { FLOATS_PER_DAB, StrokeWorkerEngine } from '../src/workers/stroke.worker.ts';

test('speed mix: 0 when slow, 1 when fast, smooth and rising between', () => {
  assert.equal(stabilizerSpeedMix(0), 0);
  assert.equal(stabilizerSpeedMix(STABILIZER_SLOW_SPEED), 0);
  assert.equal(stabilizerSpeedMix(STABILIZER_FAST_SPEED), 1);
  assert.equal(stabilizerSpeedMix(50), 1);
  let last = 0;
  for (let v = 0; v <= 3; v += 0.1) {
    const m = stabilizerSpeedMix(v);
    assert.ok(m >= last);
    last = m;
  }
});

/** Lag (px) behind the pen after a straight stroke at `speed` px/ms, sampled at 240 Hz */
function lagAfter(speed: number, level: number, fast: number | null) {
  const s = new DynamicStabilizer(level);
  s.setSpeedAdaptive(fast);
  s.reset({ x: 0, y: 0, pressure: 0.5, time: 0 });
  let out = { x: 0, y: 0 };
  let x = 0;
  for (let t = 1; t <= 300; t++) {
    x = speed * t * (1000 / 240);
    out = s.pushRawPoint({ x, y: 0, pressure: 0.5, time: t * (1000 / 240) });
  }
  return x - out.x;
}

test('speed adaptive stabilizer: fast strokes lag far less, slow strokes keep the full smoothing', () => {
  const fastPlain = lagAfter(3, 12, null);
  const fastAdaptive = lagAfter(3, 12, 1);
  assert.ok(fastAdaptive < fastPlain * 0.2, `fast stroke lag ${fastAdaptive.toFixed(1)} vs ${fastPlain.toFixed(1)} px`);
  const slowPlain = lagAfter(0.15, 12, null);
  const slowAdaptive = lagAfter(0.15, 12, 1);
  assert.ok(Math.abs(slowAdaptive - slowPlain) < 0.01, `slow stroke unchanged (${slowAdaptive} vs ${slowPlain})`);
  // Turning it off again restores the plain filter
  const s = new DynamicStabilizer(12);
  s.setSpeedAdaptive(1);
  s.setSpeedAdaptive(null);
  assert.equal(s.getLevel(), 12);
});

const cellsOf = (dabs: ArrayLike<number>, stride: number) => {
  const cells: Array<[number, number]> = [];
  for (let i = 0; i + stride <= dabs.length; i += stride) cells.push([Math.floor(dabs[i]), Math.floor(dabs[i + 1])]);
  return cells;
};
const pack = (cells: Array<[number, number]>) => cells.flatMap(([x, y]) => [x + 0.3, y + 0.7, 1]);

test('pixel perfect: a staircase loses its L corners, straight runs and repeats are kept once', () => {
  const f = new PixelPerfectFilter(3);
  const out = f.push(pack([[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]]));
  f.flush(out);
  assert.deepEqual(cellsOf(out, 3), [[0, 0], [1, 1], [2, 2]]);
  assert.equal(out[0], 0.5, 'dabs move to pixel centres');

  const g = new PixelPerfectFilter(3);
  const line = g.push(pack([[0, 5], [0, 5], [1, 5], [2, 5], [2, 5], [3, 5]]));
  g.flush(line);
  assert.deepEqual(cellsOf(line, 3), [[0, 5], [1, 5], [2, 5], [3, 5]]);
});

test('pixel perfect: the held-back pixel crosses batches and comes out at the end', () => {
  const f = new PixelPerfectFilter(3);
  const a = f.push(pack([[0, 0], [1, 0]]));
  const b = f.push(pack([[1, 1]]));
  const c = f.flush();
  assert.deepEqual([...cellsOf(a, 3), ...cellsOf(b, 3), ...cellsOf(c, 3)], [[0, 0], [1, 1]]);
});

/** True when three consecutive drawn pixels form an L (the line is 2 px thick at the corner) */
const hasLCorner = (cells: Array<[number, number]>) => cells.some((c, i) => {
  if (i < 2) return false;
  const a = cells[i - 2], b = cells[i - 1];
  return Math.abs(c[0] - a[0]) === 1 && Math.abs(c[1] - a[1]) === 1;
});

function drawPencil(pixelPerfect: boolean) {
  const engine = new StrokeWorkerEngine();
  const cfg = {
    size: 1, minSize: 1, hardness: 1, flow: 1, spacing: 0.1, isEraser: false, opacity: 1,
    stabilizerLevel: 0, scatter: 0, brushType: 'pencil', antiAlias: 'none' as const, pixelPerfect,
  };
  const dabs: number[] = [];
  dabs.push(...engine.initStroke(cfg, { x: 10.2, y: 10.2, pressure: 1, time: 0 }));
  for (let i = 1; i <= 40; i++) {
    const t = i / 40;
    dabs.push(...engine.addRawPoints([{ x: 10.2 + 30 * t, y: 10.2 + 18 * t + 3 * Math.sin(t * 6), pressure: 1, time: i * 8 }]));
  }
  dabs.push(...engine.finishStroke({ x: 40.2, y: 28.2 + 3 * Math.sin(6), pressure: 1, time: 330 }));
  const cells = cellsOf(dabs, FLOATS_PER_DAB);
  return cells.filter((c, i) => i === 0 || c[0] !== cells[i - 1][0] || c[1] !== cells[i - 1][1]);
}

test('pixel perfect pencil stroke: no L corners with it, some without it, same start and end', () => {
  const plain = drawPencil(false);
  const clean = drawPencil(true);
  assert.ok(hasLCorner(plain), 'the plain 1 px line has corner pixels');
  assert.ok(!hasLCorner(clean), 'the pixel perfect line has none');
  assert.deepEqual(clean[0], plain[0]);
  assert.deepEqual(clean.at(-1), plain.at(-1));
  for (let i = 1; i < clean.length; i++) {
    const [dx, dy] = [Math.abs(clean[i][0] - clean[i - 1][0]), Math.abs(clean[i][1] - clean[i - 1][1])];
    assert.ok(dx <= 1 && dy <= 1, `still connected at ${i}`);
  }
});

test('the 0-100 scale keeps every number it shows and covers all old levels', () => {
  for (let percent = 0; percent <= 100; percent++) assert.equal(stabilizerLevelToPercent(stabilizerPercentToLevel(percent)), percent);
  assert.equal(stabilizerPercentToLevel(100), 15);
  assert.ok(Math.abs(stabilizerPercentToLevel(30) - 7) < 0.01);
  let last = -1;
  for (let level = 0; level <= 15; level += 0.5) {
    const shown = stabilizerLevelToPercent(level);
    assert.ok(shown > last || (level === 0.5 && shown >= 0), `level ${level} shows ${shown}`);
    last = shown;
  }
});
