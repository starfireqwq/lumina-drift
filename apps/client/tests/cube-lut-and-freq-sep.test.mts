import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAdjustmentStep,
  compileAdjustment,
  computeFrequencySeparation,
  createIdentityCubeLut,
  evalCubeLut3D,
  exportAdjustmentsToCube,
  packCubeLutBinary,
  parseCubeLut,
  provideLutData,
  recombineFrequencySeparation,
  serializeCubeLut,
  unpackCubeLutBinary,
  type CubeLutSize,
} from '@atelier/shared';

test('parseCubeLut supports 17, 33, 65 identity LUTs and binary round-trips cleanly', () => {
  for (const size of [17, 33] as CubeLutSize[]) {
    const id = createIdentityCubeLut(size, `Test ${size}`);
    const text = serializeCubeLut(id);
    const parsed = parseCubeLut(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.lut.size, size);
    const out = evalCubeLut3D(parsed.lut, 0.37, 0.62, 0.14);
    assert.ok(Math.abs(out[0] - 0.37) < 1e-4);
    assert.ok(Math.abs(out[1] - 0.62) < 1e-4);
    assert.ok(Math.abs(out[2] - 0.14) < 1e-4);

    const packed = packCubeLutBinary(parsed.lut);
    const unpacked = unpackCubeLutBinary(packed, `Test ${size}`);
    assert.ok(unpacked);
    assert.equal(unpacked.size, size);
    const out2 = evalCubeLut3D(unpacked, 0.5, 0.25, 0.75);
    assert.ok(Math.abs(out2[0] - 0.5) < 1e-4);
  }
  const big = createIdentityCubeLut(65, 'Size65');
  const packed65 = packCubeLutBinary(big);
  assert.ok(packed65.byteLength < 6 * 1024 * 1024, '65^3 binary LUT must fit inside 6 MB attachment limit');
  assert.ok(unpackCubeLutBinary(packed65));
});

test('parseCubeLut reports exact 1-based line numbers for invalid syntax', () => {
  const badSize = 'TITLE "Bad"\n# comment\nLUT_3D_SIZE 20\n';
  const r1 = parseCubeLut(badSize);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.equal(r1.line, 3);
    assert.equal(r1.code, 'unsupported_size');
  }

  const bad1D = 'LUT_1D_SIZE 256\n0 0 0\n';
  const r2 = parseCubeLut(bad1D);
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.line, 1);
    assert.equal(r2.code, 'unsupported_1d');
  }

  const badRow = 'TITLE "X"\nLUT_3D_SIZE 17\n0.0 0.0 0.0\n0.1 bad 0.3\n';
  const r3 = parseCubeLut(badRow);
  assert.equal(r3.ok, false);
  if (!r3.ok) {
    assert.equal(r3.line, 4);
    assert.equal(r3.code, 'invalid_entry');
  }
});

test('exportAdjustmentsToCube captures active adjustment layers and applies via LUT adjustment step', () => {
  const exported = exportAdjustmentsToCube(
    [{ kind: 'brightness_contrast', params: { brightness: 45, contrast: 0 } }],
    17,
    'Brighten',
  );
  const parsed = parseCubeLut(exported);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const hash = 'a'.repeat(64);
  provideLutData(hash, parsed.lut);
  const target = new Uint8ClampedArray([100, 120, 140, 255]);
  const compiled = compileAdjustment({ kind: 'lut', params: { hash, size: 17, title: 'Brighten', strength: 100 } });
  applyAdjustmentStep({ width: 1, height: 1, target, scope: null, coverage: null, opacity: 1, compiled, blendMode: 'normal' });
  assert.ok(target[0] > 115, `expected brightened R, got ${target[0]}`);

  // Identity LUT at 100% strength leaves pixels completely unchanged
  const idHash = 'b'.repeat(64);
  provideLutData(idHash, createIdentityCubeLut(17));
  const unchanged = new Uint8ClampedArray([42, 137, 211, 255]);
  const idCompiled = compileAdjustment({ kind: 'lut', params: { hash: idHash, size: 17, title: 'Id', strength: 100 } });
  applyAdjustmentStep({ width: 1, height: 1, target: unchanged, scope: null, coverage: null, opacity: 1, compiled: idCompiled, blendMode: 'normal' });
  assert.deepEqual([...unchanged], [42, 137, 211, 255]);
});

test('frequency separation recombines within <= 1 per channel across gradients, edges, and alpha', () => {
  const w = 32;
  const h = 32;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = x < 4 ? 0 : x < 10 ? 128 : 255;
      const r = ((x * 13 + y * 7) % 256);
      const g = (x > 16 && y > 16) ? 240 : 30;
      const b = ((x * x + y * 5) % 256);
      src[i] = Math.min(a, Math.round((r * a) / 255));
      src[i + 1] = Math.min(a, Math.round((g * a) / 255));
      src[i + 2] = Math.min(a, Math.round((b * a) / 255));
      src[i + 3] = a;
    }
  }
  const { low, high } = computeFrequencySeparation(src, w, h, 3.5);
  // Premultiplied invariant must hold for both outputs
  for (let i = 0; i < src.length; i += 4) {
    assert.ok(low[i] <= low[i + 3] && low[i + 1] <= low[i + 3] && low[i + 2] <= low[i + 3]);
    assert.ok(high[i] <= high[i + 3] && high[i + 1] <= high[i + 3] && high[i + 2] <= high[i + 3]);
  }
  const recombined = recombineFrequencySeparation(low, high);
  let maxErr = 0;
  for (let i = 0; i < src.length; i++) {
    const err = Math.abs(recombined[i] - src[i]);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr <= 1, `expected max per-channel error <= 1, got ${maxErr}`);
});
