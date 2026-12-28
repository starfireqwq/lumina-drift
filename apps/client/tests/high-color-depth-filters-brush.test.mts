import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ADJUSTMENT_GLSL, applyBrightnessContrast16, applyColorCurves16, applyCompiledAdjustment16,
  applyCompiledAdjustmentRgb, applyGaussianBlur16, applyHsvAdjust16, applyLevels16,
  bytesLEToRgba16, compileAdjustment, createDefaultAdjustment, decompressTileBuffer,
  provideLutData, rgba8ToRgba16, rgba16ToBytesLE, type FilterContext16,
} from '@atelier/shared';
import { BrushRenderer } from '../src/engine/BrushRenderer';
import { WebGLFilterEngine } from '../src/engine/WebGLFilterEngine';

const ramp = new Uint16Array(1025 * 4);
for (let i = 0; i <= 1024; i++) ramp.set([i, i, i, 65535], i * 4);
const bright = compileAdjustment({ kind: 'brightness_contrast', params: { brightness: 12, contrast: 0 } });
const gradient = compileAdjustment(createDefaultAdjustment('gradient_map'));
const filters: Record<string, (ctx: FilterContext16) => Uint16Array> = {
  blur: ctx => applyGaussianBlur16(ctx, 5),
  curves: ctx => applyColorCurves16(ctx, { masterCurve: [{ x: 0, y: 0 }, { x: 64, y: 120 }, { x: 255, y: 255 }] }),
  hsl: ctx => applyHsvAdjust16(ctx, 40, 0.3, 0.05),
  levels: ctx => applyLevels16(ctx, { inWhite: 128 }),
  brightness: ctx => applyBrightnessContrast16(ctx, 9, 2),
  compiled: ctx => applyCompiledAdjustment16(ctx.pixels, bright, ctx.selectionMask),
  gradient: ctx => applyCompiledAdjustment16(ctx.pixels, gradient, ctx.selectionMask),
};
for (const [name, run] of Object.entries(filters)) {
  test(name + ' retains sub-byte tones, selection and clean transparency', () => {
    const out = run({ pixels: ramp, width: 1025, height: 1 });
    const red = out.filter((_, i) => i % 4 === 0);
    assert.ok(red.every((v, i) => !i || v >= red[i - 1]));
    assert.ok(new Set(red).size > 256);
    assert.deepEqual(run({ pixels: new Uint16Array(4), width: 1, height: 1 }), new Uint16Array(4));
    assert.deepEqual(run({ pixels: ramp, width: 1025, height: 1, selectionMask: new Uint8Array(1025) }), ramp);
  });
}

test('vertical blur clamps edges and applies mask after convolution', () => {
  const pixels = Uint16Array.of(0, 0, 0, 65535, 10001, 0, 0, 65535);
  const ctx = { pixels, width: 1, height: 2 };
  const out = applyGaussianBlur16(ctx, 1);
  const expected = 10001 * Math.exp(-2) / (1 + 2 * Math.exp(-2));
  assert.equal(out[0], Math.round(expected));
  assert.equal(applyGaussianBlur16({ ...ctx, selectionMask: Uint8Array.of(128, 0) }, 1)[0], Math.round(expected * 128 / 255));
});

test('straight alpha curves repremultiply, normalized and byte levels agree', () => {
  const ctx = { pixels: Uint16Array.of(8000, 0, 0, 16000), width: 1, height: 1 };
  assert.deepEqual(applyColorCurves16(ctx, { alphaCurve: [{ x: 0, y: 0 }, { x: 1, y: 0.5 }] }),
    Uint16Array.of(4000, 0, 0, 8000));
  assert.deepEqual(applyLevels16(ctx, { inWhite: 204 }), applyLevels16(ctx, { inWhite: 0.8 }));
});

test('compiled adjustments agree at byte samples and LUT interpolation has exact knots', () => {
  assert.match(ADJUSTMENT_GLSL, /lumAdjLutLinear[\s\S]*fract\(p\)/);
  const hsl = compileAdjustment({ kind: 'hsl', params: { hue: 25, saturation: 12, lightness: 7, colorize: false } });
  const balance = compileAdjustment(createDefaultAdjustment('color_balance'));
  balance.identity = false;
  balance.cb.shadows[0] = 0.12;
  const levels = compileAdjustment(createDefaultAdjustment('levels'));
  levels.identity = false;
  for (let k = 0; k < 256; k++) levels.lut[4 * k] = 255 - k;
  for (let k = 0; k < 256; k++) {
    const src = rgba8ToRgba16(Uint8Array.of(k, 255 - k, k, 255));
    for (const adj of [bright, levels, gradient, hsl, balance]) {
      const out = applyCompiledAdjustment16(src, adj);
      const expected = applyCompiledAdjustmentRgb(adj, k, 255 - k, k);
      expected.forEach((v, ch) => assert.ok(Math.abs(out[ch] - v * 257) <= 257));
      if (adj.program === 0) assert.equal(out[0], adj.lut[k * 4] * 257);
    }
  }
});

test('3D LUT interpolates between samples', () => {
  const table = new Float32Array(33 ** 3 * 3);
  for (let i = 0; i < table.length; i += 3) table[i] = 1 - ((i / 3) % 33) / 32;
  const hash = 'b'.repeat(64);
  provideLutData(hash, { title: 'inverse red', size: 33, domainMin: [0, 0, 0], domainMax: [1, 1, 1], table });
  const adj = compileAdjustment({ kind: 'lut', params: { hash, title: '', size: 33, strength: 100 } });
  assert.equal(applyCompiledAdjustment16(ramp, adj)[4], 65534);
});

test('brush switches and destroys RTs, converts an edge tile and float readback', t => {
  t.mock.method(BrushRenderer.prototype as any, 'getOrCreateProceduralTipTexture', () => null);
  const gl = { getParameter: () => 4096, getExtension: () => ({}), bindFramebuffer() {},
    readPixels(...args: any[]) { args.at(-1).set([0.5, 0, 0.25, 1]); } };
  const brush = new BrushRenderer({ gl, renderTarget: {
    getGpuRenderTarget: () => ({}), getRenderTarget: () => ({}),
  } } as any) as any;
  brush.setCanvasDimensions(258, 1);
  const old = brush.scratchRT = brush.ensureRT(null, 2, 1);
  assert.equal(old.source.format, 'rgba8unorm');
  brush.setColorDepth(16);
  assert.ok(old.destroyed);
  const rt = brush.scratchRT = brush.ensureRT(null, 2, 1);
  assert.equal(rt.source.format, 'rgba16float');
  assert.deepEqual(brush.readBox(rt, 0, 0, 1, 1), Uint8Array.of(128, 0, 64, 255));
  const bytes = Uint8Array.of(2, 3, 4, 255, 51, 80, 130, 200);
  brush.setMixerTileReader(() => rgba16ToBytesLE(rgba8ToRgba16(bytes)));
  assert.deepEqual(brush.mixerTileReader(1, 0), bytes);
  brush.setColorDepth(8);
  assert.ok(rt.destroyed);
  const restored = brush.ensureRT(null, 2, 1);
  assert.equal(restored.source.format, 'rgba8unorm');
  restored.destroy(true);
});

test('float filters write full precision edge tiles and preserve raster invert', () => {
  const src = ramp.slice(0, 12);
  const engine = new WebGLFilterEngine({} as any, {
    tileSize: 2, readRegion16: () => rgba16ToBytesLE(src),
    getDirtyTilesForBounds: () => [{ col: 1, row: 0 }], applyTileBatch() {},
  } as any, 3, 1);
  const rt = { source: { format: 'rgba16float' } } as any;
  const cases = [engine.applyColorCurves(rt, {}), engine.applyHsvAdjust(rt, 0, 1, 0, true),
    engine.applyGaussianBlur(rt, 1)];
  cases.forEach(({ dirtyTiles: [tile] }, i) => {
    assert.equal(tile.bitDepth, 16);
    assert.equal(tile.width, 1);
    const raw = decompressTileBuffer(tile.data as Uint8Array, tile.compression, 8);
    assert.equal(bytesLEToRgba16(raw)[0], i === 1 ? 65533 : 2);
  });
});
