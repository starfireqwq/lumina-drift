import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  compressTileBuffer, decompressTileBuffer, filterRgbaSub, unfilterRgbaSub,
  initTileWasmSimd, isTileWasmSimdReady, setTileWasmSimdEnabled,
  wasmLz4CompressFrame, wasmLz4DecompressFrame, wasmFilterRgbaSub, wasmUnfilterRgbaSub,
} from '@atelier/shared';

const cap = 512 * 1024;
const lengths = [0, 1, 4, 12, 13, 15, 16, 17, 256, 4095, 4096, 4099, 65536, 262144, cap, 600 * 1024];

function* samples(n: number) {
  yield new Uint8Array(n);
  yield Uint8Array.from({ length: n }, (_, i) => [17, 89, 213, 255][i % 4]);
  yield Uint8Array.from({ length: n }, (_, i) => (i >>> 2) + (i % 4) * 31);
  let seed = 0x13579bdf;
  yield Uint8Array.from({ length: n }, () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed & 255;
  });
}

after(() => {
  setTileWasmSimdEnabled(true);
  assert.equal(isTileWasmSimdReady(), true);
});

test('SIMD warmup is shared and can be disabled without recompiling', async () => {
  const ready = initTileWasmSimd();
  assert.equal(initTileWasmSimd(), ready);
  assert.equal(await ready, true);
  assert.equal(isTileWasmSimdReady(), true);
  setTileWasmSimdEnabled(false);
  assert.equal(isTileWasmSimdReady(), false);
  assert.equal(wasmLz4CompressFrame(new Uint8Array(256)), null);
  setTileWasmSimdEnabled(true);
});

test('LZ4 frames round trip in both directions and respect capacity', async () => {
  await initTileWasmSimd();
  for (const n of lengths) for (const src of samples(n)) {
    setTileWasmSimdEnabled(true);
    const packed = compressTileBuffer(src, 'lz4');
    assert.equal(packed.compression, 'lz4');
    const fast = wasmLz4CompressFrame(src);
    if (n && n <= cap) assert.deepEqual(fast, packed.data);
    else assert.equal(fast, null);

    setTileWasmSimdEnabled(false);
    assert.deepEqual(decompressTileBuffer(packed.data, 'lz4', n), src);
    const js = compressTileBuffer(src, 'lz4');
    assert.equal(js.compression, 'lz4');
    setTileWasmSimdEnabled(true);
    const out = new Uint8Array(n).fill(123);
    const decoded = decompressTileBuffer(js.data, 'lz4', n, out);
    if (n) assert.equal(decoded, out);
    assert.deepEqual(decoded, src);
    const direct = wasmLz4DecompressFrame(js.data, n);
    if (n && n <= 576 * 1024 && js.data.length <= cap) assert.deepEqual(direct, src);
    else assert.equal(direct, null);
  }
});

test('invalid, incomplete and checksum frames defer to JS without touching output', async () => {
  await initTileWasmSimd();
  const src = new Uint8Array(4096).fill(42);
  setTileWasmSimdEnabled(false);
  const frame = compressTileBuffer(src, 'lz4').data;
  const checksum = new Uint8Array(frame.length + 4);
  checksum.set(frame);
  checksum[4] |= 4;
  const corrupt = frame.slice();
  corrupt[6] ^= 1;
  const invalid = frame.slice();
  invalid[0] ^= 1;
  setTileWasmSimdEnabled(true);
  const out = new Uint8Array(src.length + 1).fill(99);
  assert.equal(wasmLz4DecompressFrame(invalid, src.length, out), null);
  assert.equal(wasmLz4DecompressFrame(frame, src.length - 1, out), null);
  for (const data of [checksum, corrupt, frame.slice(0, -1), frame.slice(0, -4), frame.slice(0, 10)]) {
    assert.equal(wasmLz4DecompressFrame(data, src.length, out), null);
    setTileWasmSimdEnabled(false);
    const reference = decompressTileBuffer(data, 'lz4', src.length);
    setTileWasmSimdEnabled(true);
    assert.deepEqual(decompressTileBuffer(data, 'lz4', src.length), reference);
  }
  assert.ok(out.every(x => x === 99));
  assert.deepEqual(wasmLz4DecompressFrame(frame, src.length, out), src);
  assert.equal(out[src.length], 99);
});

test('Sub delta matches JS with separate and in-place output', async () => {
  await initTileWasmSimd();
  for (const n of lengths) for (const src of samples(n)) {
    setTileWasmSimdEnabled(false);
    const reference = filterRgbaSub(src);
    const restored = unfilterRgbaSub(reference, new Uint8Array(n));
    assert.deepEqual(restored, src);
    setTileWasmSimdEnabled(true);
    const filtered = filterRgbaSub(src);
    assert.deepEqual(filtered, reference);
    const eligible = n >= 4096 && n <= cap;
    assert.equal(wasmFilterRgbaSub(src) !== null, eligible);
    assert.equal(wasmUnfilterRgbaSub(filtered, new Uint8Array(n)) !== null, eligible);
    assert.deepEqual(unfilterRgbaSub(filtered, new Uint8Array(n)), restored);
    assert.equal(unfilterRgbaSub(filtered, filtered), filtered);
    assert.deepEqual(filtered, restored);
  }
});
