import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sampleFinishedLines } from '../src/engine/sketchLineSample';
import { decodePngToRgba } from '../src/engine/oraCodecCore';
import { channelFormat } from './cleanup-and-autocolor-quality-helpers.mts';
test('measure native ink on paper or transparent layers without modifying it', () => {
  for (const paper of [0, 255])
    for (const thickness of [1, 2, 4]) {
      const image = new Uint8Array(256 * 96 * 4).fill(paper);
      for (let x = 5; x < 248; x++)
        for (let y = 40; y < 40 + thickness; y++) image.set([0, 0, 0, 255], (x + 256 * y) * 4);
      const saved = image.slice();
      const sample = sampleFinishedLines(image, 256, 96);
      assert.equal(sample?.lineWidth, thickness);
      assert.deepEqual(image, saved);
    }
});
test('empty or solid layers have no style and uneven strokes suggest gentler smoothing', () => {
  const image = new Uint8Array(256 * 96 * 4);
  assert.equal(sampleFinishedLines(image, 256, 96), null);
  image.fill(255);
  assert.equal(sampleFinishedLines(image, 256, 96), null);
  for (let i = 0; i < image.length; i += 4) image.set([0, 0, 0, 255], i);
  assert.equal(sampleFinishedLines(image, 256, 96), null);
  image.fill(0);
  for (let x = 5; x < 248; x++) image.set([0, 0, 0, 255], (x + 256 * (40 + (Math.floor(x / 4) % 2))) * 4);
  assert.ok(sampleFinishedLines(image, 256, 96)!.smoothStrength < 75);
});
const dir = process.env.LD107_REAL_DIR;
test(
  'sample a paired drawing and a separate finished drawing without copying any coordinates',
  { skip: !dir },
  async () => {
    for (const file of ['clean2', 'line9']) {
      const im = channelFormat(await decodePngToRgba(await readFile(join(dir!, file + '.png'))), true);
      const sample = sampleFinishedLines(im.rgba, im.width, im.height);
      console.log(file, sample);
      assert.ok(sample && sample.lineWidth >= 0.5 && sample.lineWidth < 6 && sample.smoothStrength > 40);
      assert.deepEqual(Object.keys(sample), ['lineWidth', 'smoothStrength']);
    }
  },
);
