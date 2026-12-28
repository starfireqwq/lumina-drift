import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VectorStroke } from '@atelier/shared';
import { VectorEngine, VectorSpatialIndex } from '../src/engine/VectorEngine.ts';
import { resolveMipmapHysteresis } from '../src/engine/LayerManager.ts';
import { computeAtlasLowWaterRatio } from '../src/engine/TileAtlas.ts';
import { TileEngine } from '../src/engine/TileEngine.ts';

function stroke(id: string, minX: number, minY: number, maxX = minX, maxY = minY): VectorStroke {
  return { id, layerId: 'L', color: '#000000', opacity: 1, baseWidth: 1, anchors: [],
    createdAt: 0, bounds: { minX, minY, maxX, maxY } };
}

test('grid matches ordered linear scan for expanded boundaries, overflow and extreme coordinates', () => {
  let seed = 123456;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const coord = () => Math.floor(random() * 10001) - 5000;
  const strokes = Array.from({ length: 600 }, (_, i) => {
    const x = coord(), y = coord();
    return stroke(String(i), x, y, x + random() * 750, y + random() * 750);
  });
  strokes[0] = stroke('left', -257, 0);
  strokes[1] = stroke('long', -1e12, 0, 1e12, 0);
  strokes[2] = stroke('right', 1, 0);
  strokes[3] = stroke('outside', 1.001, 0);
  strokes[4] = stroke('huge', 1e25, -1e25);
  strokes[5] = stroke('multi', -512, -512, 512, 512);
  const index = new VectorSpatialIndex(strokes);
  const check = (x0: number, y0: number, x1: number, y1: number) => {
    const expected = strokes.filter(({ bounds: b }) =>
      b.maxX + 1 >= x0 && b.minX - 1 <= x1 && b.maxY + 1 >= y0 && b.minY - 1 <= y1);
    const actual = index.query(x0, y0, x1, y1);
    assert.deepEqual(actual.map(s => s.id), expected.map(s => s.id));
    actual.forEach((s, i) => assert.equal(s, expected[i]));
  };
  for (let i = 0; i < 50; i++) {
    const x = coord(), y = coord();
    check(x, y, x + random() * 900, y + random() * 900);
  }
  check(-256, -1, 0, 256);
  check(1e25, -1e25, 1e25, -1e25);
  check(-1e12, -5000, 1e12, 5000);
});

test('drawOver uses the current snapshot after add, replacement and removal, preserving raster pixels', () => {
  const engine = new VectorEngine({ tileSize: 256 } as TileEngine);
  const under = { col: 0, row: 0, width: 1, height: 1, raw: new Uint8Array([7, 8, 9, 255]) };
  const shown = { ...under, raw: new Uint8Array(4) };
  const area = { x0: 0, y0: 0, x1: 1, y1: 1 };
  const internals = engine as unknown as {
    paint(slot: number, w: number, h: number, x: number, y: number, near: VectorStroke[]): Uint8ClampedArray;
    drawOver(base: typeof under, out: typeof shown, rect: typeof area, list: VectorStroke[]): void;
  };
  let ids: string[] = [];
  internals.paint = (_slot, _w, _h, _x, _y, near) => {
    ids = near.map(s => s.id);
    return new Uint8ClampedArray(4);
  };
  const draw = () => {
    ids = [];
    shown.raw.fill(0);
    internals.drawOver(under, shown, area, engine.getStrokes('L'));
    assert.deepEqual(shown.raw, under.raw);
    return ids;
  };
  engine.setStrokes('L', Array.from({ length: 16 }, (_, i) => stroke(String(i), i * 512, 0)));
  assert.deepEqual(draw(), ['0']);
  assert.deepEqual(draw(), ['0']);
  engine.addStroke('L', stroke('new', 1, 1));
  assert.deepEqual(draw(), ['0', 'new']);
  engine.applyDelta('L', ['0', '8'], [stroke('0', 900, 900), stroke('8', 0, 0)]);
  assert.deepEqual(draw(), ['8', 'new']);
  engine.removeStroke('L', 'new');
  assert.deepEqual(draw(), ['8']);
});

test('mipmap hysteresis and navigation draft transitions', () => {
  let active = false;
  const step = (scale: number, draft = false) => active = resolveMipmapHysteresis(scale, active, draft);
  assert.equal(step(0.85), false);
  for (const scale of [0.79, 0.80, 0.84]) assert.equal(step(scale), true);
  assert.equal(step(0.85), false);
  assert.equal(step(0.82), false);
  assert.equal(step(0.80), false);
  assert.equal(step(1.01, true), false);
  assert.equal(step(1, true), true);
  assert.equal(step(0.84), true);
  assert.equal(step(0.85), false);
});

test('atlas watermarks respond to fragmentation and pool pressure within the safety range', () => {
  const normal = { activePages: 4, activeTiles: 38, slotsPerPage: 10, poolHits: 10, poolMisses: 2 };
  assert.equal(computeAtlasLowWaterRatio(normal), 0.85);
  assert.equal(computeAtlasLowWaterRatio({ ...normal, activePages: 0, activeTiles: 0 }), 0.85);
  for (const stats of [{ ...normal, activeTiles: 26 }, { ...normal, activeTiles: 1 },
    { ...normal, poolMisses: 21 }, { ...normal, recentPoolHits: 0, recentPoolMisses: 8 }]) {
    const ratio = computeAtlasLowWaterRatio(stats);
    assert.ok(ratio >= 0.75 && ratio <= 0.78);
  }
});

test('flushReads queues every source before returning, with a fence per bounded wave', async () => {
  const reads: number[] = [], fences: number[] = [];
  const gl = {
    isContextLost: () => false, createBuffer: () => ({}), bindBuffer() {}, bufferData() {},
    readPixels(x: number) { reads.push(x); },
    fenceSync() { fences.push(reads.length); return {}; },
    flush() {}, deleteSync() {}, deleteBuffer() {},
  };
  const renderer = { gl, gc: {}, texture: { _boundTextures: [] }, renderTarget: {
    getRenderTarget: () => ({}), getGpuRenderTarget: () => ({}), adaptor: { bindFramebuffer() {} },
  } };
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  if (!doc) Object.defineProperty(globalThis, 'document', { configurable: true,
    value: { createElement: () => ({ getContext: () => ({}) }) } });
  let engine: TileEngine | undefined;
  try {
    engine = new TileEngine(renderer as never, 256, 256);
    const rects = Array.from({ length: 145 }, (_, x) => ({ x, y: 0, w: 1, h: 1 }));
    const pending = engine.readRegionsAsync({ source: {} } as never, rects);
    assert.equal(engine.getReadStats().pendingJobs, 1);
    engine.flushReads();
    assert.deepEqual(reads, rects.map(r => r.x));
    assert.deepEqual(fences, [64, 128, 145]);
    assert.deepEqual(engine.getReadStats(), { pboPoolHits: 0, pboPoolMisses: 145,
      pendingJobs: 0, activeWaves: 3, flushWaveCount: 3 });
    engine.destroy();
    await pending;
  } finally {
    engine?.destroy();
    if (!doc) Reflect.deleteProperty(globalThis, 'document');
  }
});
