import test from 'node:test';
import assert from 'node:assert/strict';
import { compressTileBuffer } from '@atelier/shared';
import { sampleTiles } from '../src/engine/commitWorkers';
import { composeTileSample, sampleTile, tileSampleBounds, type TileSampleView } from '../src/engine/tileSample';

const TS = 256;
const view = (width: number, height: number, canvas = 512): TileSampleView => ({ canvasWidth: canvas, canvasHeight: canvas, width, height, placement: null });
const tileOf = (paint: (x: number, y: number) => number[] | null) => {
  const raw = new Uint8Array(TS * TS * 4);
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) { const c = paint(x, y); if (c) raw.set(c, (y * TS + x) * 4); }
  return raw;
};

test('a one pixel line stays an unbroken line when the tile is shrunk', () => {
  const line = tileOf((x, y) => (Math.abs(x - Math.round(y * 0.37 + 20)) < 1 ? [0, 0, 0, 255] : null));
  const sample = sampleTile(view(32, 32), { col: 0, row: 0, w: TS, h: TS }, line)!;
  assert.deepEqual([sample.width, sample.height], [16, 16]);
  for (let y = 0; y < 16; y++) {
    let ink = 0;
    for (let x = 0; x < 16; x++) ink += sample.px[(y * 16 + x) * 4 + 3];
    assert.ok(ink > 8, `row ${y} kept its ink`);
  }
});

test('half see-through color keeps its color and its share of opacity', () => {
  // Premultiplied orange at 50 % on the left half of every shrunk pixel
  const raw = tileOf((x) => (x % 16 < 8 ? [128, 64, 0, 128] : null));
  const { px } = sampleTile(view(32, 32), { col: 0, row: 0, w: TS, h: TS }, raw)!;
  assert.deepEqual([...px.slice(0, 4)], [255, 128, 0, 64]);
});

test('stretched previews give every pixel to exactly one tile', () => {
  const v = view(37, 37, 700);
  const seen = new Uint8Array(37 * 37);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const w = Math.min(TS, 700 - col * TS), h = Math.min(TS, 700 - row * TS);
    const b = tileSampleBounds(v, col, row, w, h);
    for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) seen[y * 37 + x]++;
  }
  assert.ok(seen.every((n) => n === 1));
});

test('laying a sample over a picture leaves what its empty pixels cover', () => {
  const image = { width: 4, data: new Uint8ClampedArray(4 * 4 * 4).fill(9) };
  composeTileSample(image, { left: 1, top: 1, width: 2, height: 1, px: new Uint8ClampedArray([1, 2, 3, 255, 0, 0, 0, 0]) });
  assert.deepEqual([...image.data.slice(20, 28)], [1, 2, 3, 255, 9, 9, 9, 9]);
});

test('without workers the tiles are still sampled, in order, empty ones as null', async () => {
  const solid = (c: number[]) => { const { data, compression } = compressTileBuffer(tileOf(() => c), 'lz4'); return { data, compression: compression as 'lz4', w: TS, h: TS }; };
  const samples = await sampleTiles([
    { ...solid([200, 0, 0, 255]), col: 0, row: 0 },
    { ...solid([0, 0, 0, 0]), col: 1, row: 0 },
    { ...solid([0, 0, 90, 255]), col: 1, row: 1 },
  ], view(8, 8));
  assert.deepEqual([...samples[0]!.px.slice(0, 4)], [200, 0, 0, 255]);
  assert.equal(samples[1]?.px.some(Boolean) ?? false, false);
  assert.deepEqual([samples[2]!.left, samples[2]!.top, ...samples[2]!.px.slice(0, 4)], [4, 4, 0, 0, 90, 255]);
});
