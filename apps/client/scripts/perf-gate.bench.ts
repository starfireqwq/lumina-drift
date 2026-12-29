import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { segmentLines } from '../src/engine/regionColor';
import { matchLines, tweenLines } from '../src/engine/inbetween';
import { cleanScannedLineArt } from '../src/engine/scanCleaner';
import { initTileWasmSimd, wasmLz4CompressFrame, wasmLz4DecompressFrame } from '../../../packages/shared/src/tiles/tile-wasm-simd';

const lz4 = createRequire(new URL('../../../packages/shared/package.json', import.meta.url))('lz4js');
function medianMs(fn: () => unknown, iterations = 1) {
  fn();
  const samples = Array.from({ length: 5 }, () => {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    return (performance.now() - start) / iterations;
  });
  return samples.sort((a, b) => a - b)[2];
}

function arm(angle: number) {
  const n = 51;
  return {
    x: Float32Array.from({ length: n }, (_, i) => 64 + i * 2 * Math.cos(angle)),
    y: Float32Array.from({ length: n }, (_, i) => 64 + i * 2 * Math.sin(angle)),
    r: new Float32Array(n).fill(1.5), opacity: new Float32Array(n).fill(1),
    color: new Uint32Array(n), joint: new Int32Array(n), step: 2,
    curves: [{ from: 0, to: n, closed: false }],
  };
}

async function measure() {
  const width = 2000, height = 1500;
  const lines = new Uint8Array(width * height * 4), scan = new Uint8Array(lines.length).fill(255);
  for (let p = 0; p < width * height; p++) {
    if ((p % width) % 80 < 3 || Math.floor(p / width) % 64 < 3) {
      lines[4*p+3] = 255;
      scan.fill(0, 4*p, 4*p+3);
    }
  }
  const segmentMs = medianMs(() => segmentLines(lines, width, height, { gap: 1, threshold: 96 }));
  const scanMs = medianMs(() => cleanScannedLineArt(scan, width, height, { separateColorLines: true, denoiseSpecks: true }));
  const a = arm(0), b = arm(Math.PI / 3);
  const tween = () => {
    const match = matchLines(a, b);
    assert.ok(match);
    return tweenLines(a, b, match, 0.5);
  };
  const tweenMs = medianMs(tween, 10);
  const mid = tween();
  let length = 0;
  for (let i = 1; i < mid.x.length; i++) length += Math.hypot(mid.x[i]-mid.x[i-1], mid.y[i]-mid.y[i-1]);
  const arcLengthRatio = length / 100;

  assert.ok(await initTileWasmSimd(), 'SIMD initialization failed');
  const tile = scan.slice(0, 256 * 256 * 4);
  const encoded = wasmLz4CompressFrame(tile);
  assert.ok(encoded);
  assert.deepEqual(wasmLz4DecompressFrame(encoded, tile.length), tile);
  assert.deepEqual(lz4.decompress(encoded, tile.length), tile);
  const jsEncodeMs = medianMs(() => lz4.compress(tile), 32);
  const jsDecodeMs = medianMs(() => lz4.decompress(encoded, tile.length), 32);
  const wasmEncodeMs = medianMs(() => assert.ok(wasmLz4CompressFrame(tile)), 32);
  const wasmDecodeMs = medianMs(() => assert.ok(wasmLz4DecompressFrame(encoded, tile.length)), 32);
  const encodeSpeedup = jsEncodeMs / wasmEncodeMs, decodeSpeedup = jsDecodeMs / wasmDecodeMs;
  const passed = segmentMs < 10000 && scanMs < 10000 && tweenMs < 500 &&
    Math.abs(arcLengthRatio - 1) <= 0.04 && encodeSpeedup >= 0.5 && decodeSpeedup >= 0.5;
  console.log(JSON.stringify({ width, height, segmentMs, scanMs, arm60: { tweenMs, arcLengthRatio },
    lz4: { jsEncodeMs, jsDecodeMs, wasmEncodeMs, wasmDecodeMs, encodeSpeedup, decodeSpeedup }, passed }));
  if (!passed) process.exitCode = 1;
}
measure().catch(error => {
  console.log(JSON.stringify({ passed: false, error: String(error) }));
  process.exitCode = 1;
});
