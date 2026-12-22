import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChannelSplitMode } from '@atelier/shared';
import { DEFAULT_PAINT_ADJUSTMENT_PARAMS, type PaintAdjustmentMode } from '../src/engine/paintOnAdjustment';
import { runPixelJob, scaleAreaMask, type AreaMask } from '../src/engine/pixelJobs';
import { premultipliedToStraight, straightToPremultiplied } from '../src/utils/premultiply';

const W = 32, H = 24, N = W * H;
const full = (width = W, height = H): AreaMask => ({ data: new Uint8Array(width * height).fill(255), width, height });

/** Colours at every opacity, with clear pixels among them */
function picture(): Uint8Array {
  const rgba = new Uint8Array(N * 4);
  for (let p = 0; p < N; p++) {
    const a = p % 5 === 0 ? 0 : (p * 37) % 256;
    rgba.set([(p * 53) % 256, (p * 97) % 256, (p * 29) % 256, a], p * 4);
  }
  return straightToPremultiplied(rgba);
}

const flat = (r: number, g: number, b: number, a: number) => {
  const rgba = new Uint8Array(N * 4);
  for (let p = 0; p < N; p++) rgba.set([r, g, b, a], p * 4);
  return straightToPremultiplied(rgba);
};

function assertPremultiplied(rgba: Uint8Array, what: string) {
  for (let i = 0; i < rgba.length; i += 4) {
    assert.ok(Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) <= rgba[i + 3], `${what}: colour over its opacity at ${i / 4}`);
  }
}

const modes: PaintAdjustmentMode[] = ['brightnessContrast', 'hueSaturation', 'temperature', 'sharpen', 'blur'];

test('every adjustment keeps colour within opacity and leaves clear pixels clear', () => {
  const pixels = picture();
  for (const mode of modes) {
    const [out] = runPixelJob({ type: 'adjust', pixels, width: W, height: H, mask: full(), mode, params: DEFAULT_PAINT_ADJUSTMENT_PARAMS });
    assertPremultiplied(out, mode);
    if (mode !== 'blur') for (let i = 3; i < out.length; i += 4) assert.equal(out[i], pixels[i], `${mode} changed the opacity`);
  }
});

test('one colour is adjusted the same at 25% and at full opacity', () => {
  for (const mode of modes) {
    const [solid, faint] = [255, 64].map((a) => {
      const [out] = runPixelJob({ type: 'adjust', pixels: flat(180, 90, 60, a), width: W, height: H, mask: full(), mode, params: DEFAULT_PAINT_ADJUSTMENT_PARAMS });
      return premultipliedToStraight(out);
    });
    for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(solid[ch] - faint[ch]) <= 4, `${mode} channel ${ch}: ${solid[ch]} and ${faint[ch]}`);
  }
});

test('where nothing is painted the pixels stay exactly the same', () => {
  const pixels = picture();
  const mask = { data: new Uint8Array(64), width: 8, height: 8 };
  for (const mode of modes) {
    const [out] = runPixelJob({ type: 'adjust', pixels, width: W, height: H, mask, mode, params: DEFAULT_PAINT_ADJUSTMENT_PARAMS });
    assert.deepEqual(out, pixels, mode);
  }
});

test('blurring paint next to clear pixels keeps its colour', () => {
  const pixels = new Uint8Array(N * 4);
  for (let p = 0; p < N; p++) if (p % W < W / 2) pixels.set([200, 100, 0, 255], p * 4);
  const [out] = runPixelJob({ type: 'adjust', pixels, width: W, height: H, mask: full(), mode: 'blur', params: { ...DEFAULT_PAINT_ADJUSTMENT_PARAMS, blurRadius: 3 } });
  const straight = premultipliedToStraight(out);
  let soft = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] < 40 || out[i + 3] === 255) continue;
    soft++;
    assert.ok(Math.abs(straight[i] - 200) <= 4 && Math.abs(straight[i + 1] - 100) <= 4 && straight[i + 2] <= 4, `darkened: ${straight.slice(i, i + 4)}`);
  }
  assert.ok(soft > 0);
});

test('channels split and merged again give the same picture', () => {
  const pixels = picture();
  const split = (mode: ChannelSplitMode) => runPixelJob({ type: 'split', pixels, width: W, height: H, mode });
  for (const [mode, keys] of [['rgba', ['r', 'g', 'b', 'a']], ['cmyk', ['c', 'm', 'y', 'k']]] as const) {
    const parts = split(mode);
    parts.forEach((part, i) => assertPremultiplied(part, `${mode} ${keys[i]}`));
    const [out] = runPixelJob({ type: 'merge', mode, width: W, height: H, sources: Object.fromEntries(keys.map((key, i) => [key, parts[i]])) });
    let max = 0;
    for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i] - pixels[i]));
    assert.ok(max <= 2, `${mode}: ${max}`);
  }
});

test('clear parts stay clear in the colour channels', () => {
  for (const mode of ['rgb', 'rgba', 'cmyk', 'lumaAlpha'] as const) {
    const parts = runPixelJob({ type: 'split', pixels: new Uint8Array(N * 4), width: W, height: H, mode });
    const alphaLast = mode === 'rgba' || mode === 'lumaAlpha';
    parts.forEach((part, i) => {
      const expected = alphaLast && i === parts.length - 1 ? [0, 0, 0, 255] : [0, 0, 0, 0];
      assert.deepEqual([...part.slice(0, 4)], expected, `${mode} ${i}`);
    });
  }
});

test('patching keeps colour within opacity and touches only the painted area', () => {
  const pixels = picture();
  const mask = { data: new Uint8Array(N), width: W, height: H };
  for (let y = 8; y < 14; y++) for (let x = 10; x < 18; x++) mask.data[y * W + x] = 255;
  const seen: number[] = [];
  const [out] = runPixelJob({ type: 'patch', pixels, width: W, height: H, mask, options: {} }, (done) => seen.push(done));
  assertPremultiplied(out, 'patch');
  for (let p = 0; p < N; p++) if (!mask.data[p]) assert.deepEqual(out.slice(p * 4, p * 4 + 4), pixels.slice(p * 4, p * 4 + 4));
  assert.ok(seen.length > 0 && seen.every((v) => v >= 0 && v <= 1));
});

test('a painted area grows smoothly to the layer size', () => {
  const small = { data: new Uint8Array([0, 255, 0, 255]), width: 2, height: 2 };
  const big = scaleAreaMask(small, 8, 8);
  assert.equal(big[0], 0);
  assert.equal(big[7], 255);
  assert.ok(big[3] > 60 && big[3] < 130);
});
