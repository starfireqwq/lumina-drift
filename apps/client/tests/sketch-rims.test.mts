import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { closeSketchRibbons } from '../src/engine/sketchBundles';
import { fitCornerPreservingStrokes, type Centerline } from '../src/engine/cleanLineCore';
import { alignSketchJunctions } from '../src/engine/sketchJunctions';
import { restorePairedRims } from '../src/engine/sketchRims';
import { SketchCleanupPipeline } from '../src/engine/sketchCleanup';
import { decodePngToRgba } from '../src/engine/oraCodecCore';
import { channelFormat, type Image } from './cleanup-and-autocolor-quality-helpers.mts';

test('two sustained banks of thin ink retain their open channel in either direction', () => {
  for (const normal of [1, 64]) {
    const src = new Uint8Array(64 * 64 * 4);
    for (let k = 3; k < 57; k++) {
      const start = k * (normal === 1 ? 64 : 1) + normal * (18 + Math.round(3 * Math.sin(k / 9)));
      for (const j of [0, 1, 5, 6]) src[(start + normal * j) * 4 + 3] = 165;
    }
    assert.deepEqual(closeSketchRibbons(src, 64, 64, 2), src);
  }
});
function path(...xy: number[][]): Centerline {
  return {
    closed: false,
    points: xy.map(([x, y]) => ({ x, y, halfWidth: 3, baseRelWidth: 1, a: 0.8, joint: 0, corner: true })),
  };
}
test('a plain thick arch without branches is never outlined twice', () => {
  const lines = [path([1, 25], [15, 21]), path([15, 21], [32, 20]), path([32, 20], [50, 25])];
  assert.equal(restorePairedRims(lines, new Uint8Array(64 * 64 * 4).fill(255), 64, 1), lines);
});
test('a shallow split inside one stroke is faired without rounding a sharp fold', () => {
  const strokes = fitCornerPreservingStrokes([path([0, 10], [20, 6], [40, 10], [40, 32])], 0.55);
  const corner = structuredClone(strokes[0].anchors[2]);
  const p = strokes[0].anchors[1];
  assert.notEqual(p.cp1y, p.y);
  alignSketchJunctions(strokes, 0.55);
  assert.ok(Math.abs(p.cp1y! - p.y) < 0.001 && Math.abs(p.cp2y! - p.y) < 0.001);
  assert.deepEqual(strokes[0].anchors[2], corner);
});

const dir = process.env.LD107_REAL_DIR;
const load = async (name: string) => decodePngToRgba(await readFile(join(dir!, name + '.png')));
const ink = (im: Image, x: number, y: number) => im.rgba[(y * im.width + x) * 4 + 3] >= 72;
function doubleColumns(im: Image, from: number, to: number, y: number, end: number) {
  let total = 0;
  for (let x = from; x <= to; x++) {
    let runs = 0,
      active = false;
    for (let j = y; j <= end; j++) {
      const on = ink(im, x, j);
      if (on && !active) runs++;
      active = on;
    }
    if (runs === 2) total++;
  }
  return total;
}
function connected(im: Image, x: number, y: number, right: number, bottom: number) {
  const todo: number[][] = [],
    seen = new Set<number>();
  for (let k = y; k <= bottom; k++) todo.push([x, k]);
  while (todo.length) {
    const [u, v] = todo.pop()!,
      key = u + v * im.width;
    if (u < x || v < y || u > right || v > bottom || seen.has(key) || !ink(im, u, v)) continue;
    if (u === right) return true;
    seen.add(key);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) todo.push([u + i, v + j]);
  }
  return false;
}
for (const frame of [2, 3])
  test('open double rims on drawing ' + frame, { skip: !dir }, async () => {
    const src = channelFormat(await load('draft' + frame), true);
    const output = new SketchCleanupPipeline().run({ ...src, sourceFingerprint: String(frame) }, {});
    const im = { ...src, rgba: output.rgba },
      prev = await load('new' + frame);
    const bands =
      frame === 2
        ? [
            [645, 655, 750, 773],
            [805, 816, 785, 806],
          ]
        : [
            [682, 690, 732, 751],
            [830, 838, 780, 796],
          ];
    for (const [x, right, y, bottom] of bands) {
      const count = (image: Image) => doubleColumns(image, x, right, y, bottom);
      console.log(frame, x, 'paired columns', count(prev), count(im), 'of', right - x + 1);
      assert.ok(count(im) > count(prev) && count(im) === right - x + 1);
    }
    if (frame !== 2) return;
    for (const [x, y, right, bottom] of [
      [555, 608, 564, 625],
      [854, 1018, 882, 1031],
      [1243, 978, 1257, 1005],
    ]) {
      assert.ok(
        !connected(prev, x, y, right, bottom) && connected(im, x, y, right, bottom),
        'continuous boundary at ' + x,
      );
    }
  });

test('a detached inset supports the upper rim but long garment seams do not', { skip: !dir }, async () => {
  const src = channelFormat(await load('draft26'), true);
  const result = new SketchCleanupPipeline().run({ ...src, sourceFingerprint: '26' }, {});
  const im = { ...src, rgba: result.rgba },
    prev = await load('new26');
  const eye = (p: Image) => doubleColumns(p, 1200, 1215, 678, 695);
  const seam = (p: Image) => doubleColumns(p, 952, 960, 738, 777);
  console.log('drawing 26, paired columns at eye and shoulder', eye(prev), eye(im), seam(prev), seam(im));
  assert.ok(eye(im) > eye(prev) && eye(im) >= 14);
  assert.equal(seam(im), 0);
});
