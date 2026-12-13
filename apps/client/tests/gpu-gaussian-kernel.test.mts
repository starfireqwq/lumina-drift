import assert from 'node:assert/strict';
import test from 'node:test';
import { applyGaussianBlur } from '@atelier/shared';
import { gaussianHalfKernel } from '../src/engine/gpuGaussian.ts';

// The GPU blur must use the CPU blur's kernel: a single lit pixel blurred on the CPU spreads exactly
// the horizontal-then-vertical product of the half kernel (rounded once per pass).
test('GPU gaussian kernel matches the CPU blur', () => {
  for (const radius of [1, 4, 8, 32, 40]) {
    const { rad, half } = gaussianHalfKernel(radius);
    assert.equal(rad, Math.max(1, Math.min(32, Math.round(radius))));
    const size = rad * 2 + 1;
    const pixels = new Uint8Array(size * size * 4);
    const centre = (rad * size + rad) * 4;
    pixels[centre + 3] = 255;
    const out = applyGaussianBlur({ pixels, width: size, height: size }, radius);
    for (let dy = -rad; dy <= rad; dy++) {
      // Pass 1 leaves only the centre row: round(255 · w[dx]); pass 2 weighs it by w[dy]
      for (let dx = -rad; dx <= rad; dx++) {
        const across = Math.round(255 * half[Math.abs(dx)]);
        const expected = Math.round(across * half[Math.abs(dy)]);
        assert.equal(out[((rad + dy) * size + rad + dx) * 4 + 3], expected, `r=${radius} at ${dx},${dy}`);
      }
    }
  }
});
