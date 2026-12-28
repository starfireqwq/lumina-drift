import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { filterRgba16SplitSub, rgba16ToBytesLE } from '@atelier/shared';
import {
  BLUE_NOISE_DITHER_FRAGMENT,
  applyCanvasDisplayColorSpace, detectDisplayP3Support, detectRgba16fSupport, ditherRgba16ToRgba8,
  float32RgbaToBytesLE16, getBlueNoise64, halfToUint16, uint16ToHalf,
} from '../src/engine/color/highColorDepth';
import { getDisplayGamutSnapshot, setDisplayP3Enabled, subscribeDisplayGamut } from '../src/engine/color/displayGamutStore';
import { decodeTile, packCpuTile, SCRATCH } from '../src/engine/layerManager/tilePixelCodec';
import { GUTTER, PITCH, TileAtlas } from '../src/engine/TileAtlas';
import { TileEngine } from '../src/engine/TileEngine';
import { LayerManager } from '../src/engine/LayerManager';
import { decodeLayerTilesBinary, encodeLayerTilesBinaryV2Sync } from '../src/engine/luminaTilePack';

test('binary16 endpoints, dark ramp and rounding over the full UNORM16 range', () => {
  assert.equal(uint16ToHalf(0), 0);
  assert.equal(uint16ToHalf(65535), 0x3c00);
  assert.equal(uint16ToHalf(1), 0x100);
  assert.equal(halfToUint16(0x7c00), 65535);
  for (const h of [0xfc00, 0x7e01, 0x8000, 0xbe00]) assert.equal(halfToUint16(h), 0);
  let previous = -1;
  for (let i = 0; i <= 65535; i++) {
    const v = halfToUint16(uint16ToHalf(i));
    assert.ok(v >= previous);
    if (i <= 2048) assert.equal(v, i);
    assert.ok(Math.abs(i - v) <= 16);
    previous = v;
  }
  assert.deepEqual([...float32RgbaToBytesLE16(new Float32Array([NaN, -1, 0.5, 2]))], [0,0,0,0,0,128,255,255]);
});

test('RGBA16F requires WebGL2 plus a renderable float extension', () => {
  const gl = (name: string) => ({ fenceSync() {}, getExtension: (ext: string) => ext === name ? {} : null });
  assert.ok(detectRgba16fSupport({ gl: gl('EXT_color_buffer_float') }).supported);
  const renderer = { context: { gl: gl('EXT_color_buffer_half_float') } };
  assert.ok(detectRgba16fSupport(renderer).supported);
  assert.equal(detectRgba16fSupport({ gl: { getExtension: () => ({}) } }).supported, false);
  assert.equal(detectRgba16fSupport({ gl: gl('') }).supported, false);
  const flags = globalThis as any;
  const prev = flags.__ATELIER_FORCE_DISABLE_RGBA16F__;
  try {
    flags.__ATELIER_FORCE_DISABLE_RGBA16F__ = true;
    assert.equal(detectRgba16fSupport(renderer).supported, false);
  } finally { flags.__ATELIER_FORCE_DISABLE_RGBA16F__ = prev; }
});

test('P3 is opt-in per document, requires a capable display and changes only the drawing buffer', () => {
  const flags = globalThis as any;
  const prev = flags.__ATELIER_FORCE_DISPLAY_P3__;
  const gl = { drawingBufferColorSpace: 'srgb', pixels: [42] };
  try {
    flags.__ATELIER_FORCE_DISPLAY_P3__ = false;
    assert.equal(detectDisplayP3Support(gl), false);
    assert.equal(applyCanvasDisplayColorSpace(gl, 'display-p3', true), 'srgb');
    flags.__ATELIER_FORCE_DISPLAY_P3__ = true;
    assert.equal(detectDisplayP3Support({}), false);
    assert.ok(detectDisplayP3Support(gl));
    assert.equal(applyCanvasDisplayColorSpace(gl, 'display-p3', true), 'display-p3');
    assert.equal(gl.drawingBufferColorSpace, 'display-p3');
    assert.equal(applyCanvasDisplayColorSpace(gl, 'display-p3', false), 'srgb');
    assert.equal(gl.drawingBufferColorSpace, 'srgb');
    assert.equal(applyCanvasDisplayColorSpace(gl, 'srgb', true), 'srgb');
    assert.equal(applyCanvasDisplayColorSpace(Object.freeze(gl), 'display-p3', true), 'srgb');
    assert.deepEqual(gl.pixels, [42]);
  } finally { flags.__ATELIER_FORCE_DISPLAY_P3__ = prev; }
});

test('blue noise fragment declares GLSL ES 3.00 and high precision', () => {
  assert.ok(BLUE_NOISE_DITHER_FRAGMENT.startsWith('#version 300 es\n'));
  assert.ok(BLUE_NOISE_DITHER_FRAGMENT.includes('precision highp float;'));
});

test('blue noise has a uniform histogram and reduces spatial clustering without moving the endpoints', () => {
  const n = getBlueNoise64();
  assert.equal(n.length, 4096);
  const histogram = new Uint16Array(256);
  let transitions = 0;
  n.forEach((v, i) => {
    histogram[v]++;
    if ((v < 128) !== (n[i ^ 1] < 128)) transitions++;
  });
  assert.ok(histogram.every(count => count === 16));
  assert.ok(transitions > 2048);
  const src = new Uint16Array([123,456,789,0, 0,0,0,65535, 65535,65535,65535,65535, 65535,65535,65535,257]);
  assert.deepEqual([...ditherRgba16ToRgba8(src, 4, 1)], [0,0,0,0, 0,0,0,255, 255,255,255,255, 1,1,1,1]);
  const ramp = new Uint16Array(256 * 4);
  for (let x = 0; x < 256; x++) ramp.set([1024 + Math.round(1024 * x / 255),0,0,65535], x * 4);
  const dst = new Uint8Array(1024);
  assert.equal(ditherRgba16ToRgba8(ramp, 256, 1, dst), dst);
  let changes = 0;
  for (let start = 0; start < 256; start += 16) {
    let error = 0;
    for (let x = start; x < start + 16; x++) {
      error += dst[x*4] - ramp[x*4] / 257;
      if (x && dst[x*4] !== dst[x*4-4]) changes++;
    }
    assert.ok(Math.abs(error / 16) < 0.6);
  }
  assert.ok(changes > 20);
});

test('display preference persists and unsubscribes', () => {
  const flags = globalThis as any;
  const prev = flags.__ATELIER_FORCE_DISPLAY_P3__;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  const initial = getDisplayGamutSnapshot().enabled;
  let calls = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true,
    value: { setItem: (k: string, v: string) => values.set(k, v), getItem: (k: string) => values.get(k) } });
  flags.__ATELIER_FORCE_DISPLAY_P3__ = true;
  const off = subscribeDisplayGamut(() => calls++);
  try {
    setDisplayP3Enabled(!initial);
    assert.equal(getDisplayGamutSnapshot().active, !initial);
    assert.equal(values.get('atelier_display_p3_enabled_v1'), String(!initial));
    off();
    setDisplayP3Enabled(initial);
    assert.equal(calls, 1);
  } finally {
    off();
    setDisplayP3Enabled(initial);
    flags.__ATELIER_FORCE_DISPLAY_P3__ = prev;
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete flags.localStorage;
  }
});

test('raw16, ltile 16/17/18 and packed cold tiles preserve LE bytes and never alias 8-bit scratch', () => {
  const normalize = (data: unknown) => data as Uint8Array;
  const old = new Uint8Array([1,2,3,4,5,6,7,8]);
  const legacy = { w: 2, h: 1, compression: 'raw', data: old };
  assert.equal(decodeTile(normalize, legacy), old);
  const words = new Uint16Array([1025,11,33,65535,1026,12,34,65535]);
  const bytes = rgba16ToBytesLE(words);
  const encoded = new Uint8Array([18, ...deflateRawSync(filterRgba16SplitSub(words))]);
  const solid = new Uint8Array([17, ...bytes.subarray(0,8)]);
  const raw = { ...legacy, bitDepth: 16 as const, data: bytes };
  const packed = packCpuTile(bytes, 2, 1, 16);
  assert.equal(packed.bitDepth, 16);
  for (const tile of [raw, packed, ...[encoded, new Uint8Array([16,...bytes])].map(data => ({ ...legacy, compression: 'ltile', data }))]) {
    assert.deepEqual(decodeTile(normalize, tile, SCRATCH), bytes);
  }
  const decoded = decodeTile(normalize, { ...legacy, compression: 'ltile', data: solid }, SCRATCH)!;
  assert.notEqual(decoded.buffer, SCRATCH.buffer);
  assert.deepEqual([...decoded], [...bytes.slice(0,8), ...bytes.slice(0,8)]);
  assert.equal(decodeTile(normalize, legacy), old);
});

test('mock GL atlas pads edge tiles and reads FLOAT rather than HALF_FLOAT', async () => {
  let upload: Uint16Array | undefined;
  const gl = {
    HALF_FLOAT: 5131, FLOAT: 5126, RGBA: 6408, isContextLost: () => false, fenceSync() {},
    activeTexture() {}, pixelStorei() {}, getParameter: () => null, bindFramebuffer() {},
    texSubImage2D(...args: any[]) { assert.equal(args[7], this.HALF_FLOAT); upload = args[8]; },
    readPixels(...args: any[]) { assert.equal(args[5], this.FLOAT); args[6].set([1025/65535,0,0,1]); },
  };
  const renderer = { gl, texture: { bindSource() {} }, renderTarget: {
    getRenderTarget: () => ({}), getGpuRenderTarget: () => ({ resolveTargetFramebuffer: {} }),
  } };
  const atlas = new TileAtlas(renderer as any, undefined, 1, 0, 16);
  const slot = atlas.alloc()!;
  const rt = atlas.texture(slot);
  assert.equal(rt.source.format, 'rgba16float');
  assert.equal(atlas.stats().pageBytes, PITCH * PITCH * 8);
  atlas.writePixels16(slot, new Uint16Array([1025,0,0,65535]), 0,0,1,1,1,1);
  assert.equal(upload![0], uint16ToHalf(1025));
  assert.equal(upload![(PITCH + 1) * GUTTER * 2 * 4], uint16ToHalf(1025));
  assert.equal(upload![(GUTTER * 2 + 1) * 4], 0);
  const engine = Object.assign(Object.create(TileEngine.prototype), { renderer }) as TileEngine;
  const bytes = new Uint8Array([1,4,0,0,0,0,255,255]);
  assert.deepEqual(engine.readRegion16(rt, 4,4,1,1), bytes);
  assert.deepEqual(await engine.readRegions16Async(rt, [{ x:4,y:4,w:1,h:1 }]), [bytes]);
  atlas.destroy();
});

test('cold to warm to v4 reload preserves the original tile, including in degraded view', async () => {
  const words = new Uint16Array(16 * 16 * 4);
  for (let i = 0; i < words.length; i += 4) words.set([1024 + i, 29127, 0, 65535], i);
  const data = rgba16ToBytesLE(words);
  const seed = { col: 0, row: 0, width: 16, height: 16, compression: 'raw' as const, data, bitDepth: 16 as const };
  for (const supported of [true, false]) {
    let uploaded: Uint16Array | Uint8Array | undefined;
    const gl = {
      HALF_FLOAT: 5131, UNSIGNED_BYTE: 5121, fenceSync() {}, isContextLost: () => false,
      getParameter: () => 4096, getExtension: () => supported ? {} : null,
      activeTexture() {}, pixelStorei() {}, texSubImage2D(...args: any[]) { uploaded = args[8]; },
      FLOAT: 5126, bindFramebuffer() {},
      readPixels(x: number, y: number, w: number, h: number, _format: number, type: number, dst: Float32Array) {
        assert.equal(type, this.FLOAT);
        for (let row = 0; row < h; row++) for (let i = 0; i < w * 4; i++) {
          const bits = uploaded![((y + row) * PITCH + x) * 4 + i];
          const exp = bits >> 10;
          dst[row * w * 4 + i] = exp ? (1 + (bits & 1023) / 1024) * 2 ** (exp - 15) : bits * 2 ** -24;
        }
      },
    };
    const renderer = { gl, texture: { bindSource() {} }, renderTarget: {
      getRenderTarget: () => ({}), getGpuRenderTarget: () => ({ resolveTargetFramebuffer: {} }),
    } };
    const lm = new LayerManager(renderer as any, 16, 16, '#FFFFFF', true, false, 16);
    try {
      assert.deepEqual(lm.getColorDepthInfo(), { requested: 16, effective: supported ? 16 : 8, degraded: !supported });
      lm.syncLayers([{ id: 'test', layerType: 'raster', isVisible: true, opacity: 1, blendMode: 'normal' } as any]);
      lm.ingestSnapshotTiles('test', [seed]);
      await lm.hydrateViewportNow();
      assert.ok(uploaded);
      assert.equal(uploaded.BYTES_PER_ELEMENT, supported ? 2 : 1);
      assert.equal(uploaded[0], supported ? uint16ToHalf(words[0]) : ditherRgba16ToRgba8(words, 16, 16)[0]);
      if (supported) {
        const after = lm.readTileSync('test', 0, 0, 'after')!;
        const [saved] = decodeLayerTilesBinary(encodeLayerTilesBinaryV2Sync([{ ...seed, data: after }], deflateRawSync));
        const reopened = decodeTile(d => d as Uint8Array, saved)!;
        assert.deepEqual(reopened, after);
        for (let i = 0; i < data.length; i += 8) {
          assert.equal(reopened[i], data[i]);
          assert.equal(reopened[i + 1], data[i + 1]);
        }
      }
      const tiles = await lm.exportLayerTilesAsync('test');
      assert.equal(tiles[0].bitDepth, 16);
      const packed = encodeLayerTilesBinaryV2Sync(tiles, bytes => deflateRawSync(bytes));
      const [reopened] = decodeLayerTilesBinary(packed);
      assert.equal(reopened.bitDepth, 16);
      assert.deepEqual(decodeTile(d => d as Uint8Array, reopened), data);
    } finally { lm.destroy(); }
  }
});

test('PBO queue keeps byte and float jobs separate within the same wave', async () => {
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const reads: number[] = [];
  const gl = {
    FLOAT: 5126, UNSIGNED_BYTE: 5121, RGBA: 6408, isContextLost: () => false,
    fenceSync: () => null, flush() {}, createBuffer: () => ({}), deleteBuffer() {},
    bindBuffer() {}, bufferData() {},
    readPixels(...args: number[]) { reads.push(args[5]); assert.equal(args[6], 0); },
    getBufferSubData(_target: number, _offset: number, out: Float32Array | Uint8Array) {
      out.set(out instanceof Float32Array ? [1025/65535, 0, 1, 1] : [3, 4, 5, 255]);
    },
  };
  const renderer = {
    gl, gc: {}, texture: { _boundTextures: [] },
    renderTarget: { adaptor: { bindFramebuffer() {} }, getRenderTarget: () => ({}),
      getGpuRenderTarget: () => ({ resolveTargetFramebuffer: {} }) },
  };
  if (!doc) Object.defineProperty(globalThis, 'document', { configurable: true,
    value: { createElement: () => ({ getContext: () => ({}) }) } });
  let engine: TileEngine | undefined;
  try {
    engine = new TileEngine(renderer as any, 1, 1);
    const rects = [{ x: 0, y: 0, w: 1, h: 1 }];
    const [wide, legacy] = await Promise.all([
      engine.readRegions16Async({ source: { format: 'rgba16float' } } as any, rects),
      engine.readRegionsAsync({ source: { format: 'rgba8unorm' } } as any, rects),
    ]);
    assert.deepEqual(reads, [gl.FLOAT, gl.UNSIGNED_BYTE]);
    assert.deepEqual([...wide[0]], [1,4,0,0,255,255,255,255]);
    assert.deepEqual([...legacy[0]], [3,4,5,255]);
  } finally {
    engine?.destroy();
    if (!doc) Reflect.deleteProperty(globalThis, 'document');
  }
});
