import assert from 'node:assert/strict';
import test from 'node:test';
import { SCRATCH, createSolidTileFill } from '../src/engine/layerManager/tilePixelCodec.ts';

const RED = 0xff0000ff, BLUE = 0xffff0000, LEN = 256 * 256 * 4;
const all = (px: Uint8Array, color: number) => new Uint32Array(px.buffer, px.byteOffset, px.length >>> 2).every((v) => v === color);

test('one-colour tiles stay whole while other tiles are decoded in between', () => {
  const fill = createSolidTileFill();
  assert.ok(all(fill(LEN, RED), RED));
  SCRATCH.fill(0, 0, 4000); // another tile decoded into the shared buffer
  assert.ok(all(fill(LEN, RED), RED));
  assert.ok(all(fill(LEN, BLUE), BLUE));
});

test('a full tile after a narrow edge tile of the same colour is filled to its end', () => {
  const fill = createSolidTileFill();
  assert.equal(fill(40 * 256 * 4, RED).length, 40 * 256 * 4);
  assert.ok(all(fill(LEN, RED), RED));
});

test('two loads at the same time do not share a buffer', () => {
  const one = createSolidTileFill(), two = createSolidTileFill();
  const px = one(LEN, RED);
  two(LEN, BLUE);
  assert.ok(all(px, RED));
});
