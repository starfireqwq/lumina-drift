import test from 'node:test';
import assert from 'node:assert/strict';
import { softTextureStrength } from '../src/engine/softTexture.ts';

test('soft grain: none at a light touch, full when pressing firmly, rising smoothly between', () => {
  assert.equal(softTextureStrength(0), 0);
  assert.equal(softTextureStrength(0.1), 0);
  assert.equal(softTextureStrength(0.95), 1);
  assert.equal(softTextureStrength(1), 1);
  let last = -1;
  for (let p = 0; p <= 1.0001; p += 0.05) {
    const s = softTextureStrength(p);
    assert.ok(s >= last, `never drops (${p})`);
    assert.ok(s - last <= 0.12 || last < 0, `no sudden jump at ${p.toFixed(2)}`);
    last = s;
  }
  assert.ok(softTextureStrength(0.3) < 0.2, 'a light stroke keeps little grain');
  assert.equal(softTextureStrength(Number.NaN), 1, 'no pressure (mouse) keeps the full grain');
});
