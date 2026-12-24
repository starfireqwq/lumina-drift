import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TILE_SIZE as TS, decompressTileBuffer, type LayerModel, type TileData } from '@atelier/shared';
import type { Container, Renderer } from 'pixi.js';
import { sampleTile } from '../src/engine/tileSample.ts';

// The page's worker pool, answering a little later on this thread; in place before the pool is loaded
const asked: string[] = [];
class LateWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  postMessage(m: any) {
    asked.push(m.kind);
    const open = (t: any) => decompressTileBuffer(t.data, t.compression, t.w * t.h * 4);
    const result = m.kind === 'decode' ? m.tiles.map(open) : m.kind === 'sample' ? m.tiles.map((t: any) => sampleTile(m.view, t, open(t))) : null;
    setTimeout(() => this.onmessage?.({ data: result ? { id: m.id, result } : { id: m.id, error: 'not here' } }), 2);
  }
  terminate() {}
}
class Canvas2D {
  width = 0; height = 0; placed: Array<{ x: number; data: Uint8ClampedArray }> = [];
  getContext() {
    return {
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: ({ data }: ImageData, x: number) => this.placed.push({ x, data }),
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      clearRect: () => {}, drawImage: () => {}, save: () => {}, restore: () => {}, fillRect: () => {},
    };
  }
}
Object.assign(globalThis, {
  Worker: LateWorker, __ATELIER_TEST_DEVICE_PROFILE__: { deviceMemory: 8 }, document: { createElement: () => new Canvas2D() },
  requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
});
const { LayerManager } = await import('../src/engine/LayerManager.ts');

const layer = (id: string, isVisible: boolean): LayerModel => ({
  id, sortOrder: 0, canvasId: 'canvas', parentId: null, ownerId: 'user', name: id, layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible,
  isLocked: false, alphaLocked: false, clipToBelow: false, aclMode: 'owner_only', isPublic: true, createdAt: 0, updatedAt: 0,
});
const tile = (col: number): TileData => ({ col, row: 0, width: TS, height: TS, compression: 'raw', data: new Uint8Array(TS * TS * 4).fill(255) });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const setup = () => {
  const renderer = { gl: { MAX_TEXTURE_SIZE: 0, getParameter: () => 16384, isContextLost: () => false }, render() {}, extract: { canvas: () => new Canvas2D() } } as unknown as Renderer;
  const manager = new LayerManager(renderer, 8 * TS, TS);
  const item = (id: string) => manager.getLayerItem(id) as unknown as { gpu: Map<string, unknown> | null; coldTiles: Map<string, unknown>; display: Container };
  return { manager, item, inner: manager as unknown as { evictOffscreenGpuTiles(n: number): number; refreshSparsePreviews(placeOnly?: boolean): void; sparsePreviews: Map<object, { tiles: Map<string, unknown>; canvas: Canvas2D }> } };
};

test('a hidden cel is decoded off the main thread before it is shown', async (t) => {
  const { manager, item } = setup();
  t.after(() => manager.destroy());
  manager.syncLayers([layer('cel', false)]);
  manager.ingestSnapshotTiles('cel', [tile(0), tile(1)]);
  assert.equal(item('cel').gpu, null);
  asked.length = 0;
  const first = manager.prepareToShow(['cel']);
  assert.ok(first);
  assert.equal(item('cel').gpu, null, 'nothing is unpacked on the spot');
  const second = manager.prepareToShow(['cel']);
  await Promise.all([first, second]);
  assert.ok(asked.length && asked.every((kind) => kind === 'decode'));
  assert.equal(asked.length, 2, 'asking twice does not decode twice (one message per tile)');
  assert.equal(item('cel').gpu?.size, 2);
  assert.equal(manager.prepareToShow(['cel']), null, 'ready: nothing to wait for');
});

test('a cel painted on while it was being decoded keeps the new pixels', async (t) => {
  const { manager, item } = setup();
  t.after(() => manager.destroy());
  manager.syncLayers([layer('cel', false)]);
  manager.ingestSnapshotTiles('cel', [tile(0)]);
  const waiting = manager.prepareToShow(['cel']);
  manager.ingestSnapshotTiles('cel', [tile(0), tile(3)]);
  await waiting;
  manager.syncLayers([layer('cel', true)]);
  assert.deepEqual([...item('cel').gpu!.keys()].sort(), ['0_0', '3_0']);
});

test('a tile leaves graphics memory only once its low-resolution copy is there', async (t) => {
  const { manager, item, inner } = setup();
  t.after(() => manager.destroy());
  manager.setViewportBounds({ x0: 0, y0: 0, x1: 8 * TS, y1: TS });
  manager.syncLayers([layer('paint', false)]);
  manager.ingestSnapshotTiles('paint', [tile(0), tile(6)]);
  await manager.prepareToShow(['paint']);
  manager.syncLayers([layer('paint', true)]);
  const paint = item('paint');
  assert.equal(paint.gpu?.size, 2);
  manager.setViewportBounds({ x0: 0, y0: 0, x1: TS / 2, y1: TS });
  inner.evictOffscreenGpuTiles(1);
  assert.equal(paint.gpu?.size, 2, 'still drawn sharp while its copy is made');
  await wait(30);
  assert.equal(paint.gpu?.size, 1);
  assert.ok(paint.coldTiles.has('6_0'));
  inner.refreshSparsePreviews(true); // what the next frame does, without starting any decoding
  assert.ok(inner.sparsePreviews.get(paint)?.tiles.has('6_0'), 'its low-resolution copy is in place at once');
});
