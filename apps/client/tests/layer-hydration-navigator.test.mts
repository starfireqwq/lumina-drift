import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DEFAULT_TILE_SIZE as TS, type LayerModel, type TileData } from '@atelier/shared';
import { Container, Sprite, type RenderTexture, type Renderer } from 'pixi.js';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { PITCH } from '../src/engine/TileAtlas.ts';

function layer(id: string, sortOrder = 0, patch: Partial<LayerModel> = {}): LayerModel {
  return {
    id, sortOrder, canvasId: 'canvas', parentId: null, ownerId: 'user', name: id,
    layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
    alphaLocked: false, clipToBelow: false, aclMode: 'owner_only', isPublic: true,
    createdAt: 0, updatedAt: 0, ...patch,
  };
}

function tile(col: number, red = 150): TileData {
  const data = new Uint8Array(TS * TS * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = red;
    data[i + 3] = 255;
  }
  return { col, row: 0, width: TS, height: TS, compression: 'raw', data };
}

class TestCanvas {
  width = 0;
  height = 0;
  draws = 0;
  pixels = new Uint8ClampedArray();

  readonly context = {
    createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: ({ data }: { data: Uint8ClampedArray }) => { this.pixels = data.slice(); },
    clearRect: (x: number, y: number, w: number, h: number) => {
      for (let row = y; row < y + h; row++) this.pixels.fill(0, (row * this.width + x) * 4, (row * this.width + x + w) * 4);
    },
    drawImage: (source: TestCanvas) => {
      this.draws++;
      this.pixels = source.pixels.slice();
    },
  };

  getContext() { return this.context; }
  asElement() { return this as unknown as HTMLCanvasElement; }
  red(x: number) { return this.pixels[x * 4]; }
}

function fixture(t: TestContext, columns: number, deviceMemory = 8) {
  const frames = new Map<number, FrameRequestCallback>();
  const restoreGlobals: (() => void)[] = [];
  let frameId = 0;
  const setGlobal = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    restoreGlobals.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  setGlobal('__ATELIER_TEST_DEVICE_PROFILE__', { deviceMemory });
  setGlobal('document', { createElement: () => new TestCanvas() });
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb);
    return frameId;
  });
  setGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));

  let navigatorRenders = 0;
  let frame = new TestCanvas();
  const renderer = {
    // isContextLost: WebGL context loss checks (cdf976c) query the live context
    gl: { MAX_TEXTURE_SIZE: 0, getParameter: () => 16384, isContextLost: () => false },
    render({ container, target }: { container: Container; target: RenderTexture }) {
      if (container !== manager.rootContainer) return;
      navigatorRenders++;
      frame = new TestCanvas();
      frame.width = target.width;
      frame.height = target.height;
      frame.pixels = new Uint8ClampedArray(frame.width * frame.height * 4);
      for (const display of manager.layersContainer.children) {
        if (!display.visible || !display.renderable) continue;
        for (const sprite of display.children) {
          if (!sprite.visible || !sprite.renderable || !(sprite instanceof Sprite)) continue;
          const canvas = sprite.texture.source.resource;
          if (canvas instanceof TestCanvas) {
            for (let i = 0; i < canvas.pixels.length; i += 4) {
              if (canvas.pixels[i + 3]) frame.pixels[i] = canvas.pixels[i] * display.alpha;
            }
          } else {
            const left = Math.round(sprite.x / (columns * TS) * target.width);
            frame.pixels.fill(40 * display.alpha, left * 4, (left + Math.round(target.width / columns)) * 4);
          }
        }
      }
    },
    extract: { canvas: () => frame },
  } as unknown as Renderer;
  const manager = new LayerManager(renderer, columns * TS, TS);
  t.after(() => {
    try {
      manager.destroy();
    } finally {
      for (const restore of restoreGlobals) restore();
    }
  });
  const state = manager as unknown as {
    allowFullCanvasTextures: boolean;
    evictOffscreenGpuTiles(n: number): number;
    hasGlobalHydrateBudget(): boolean;
    refreshSparsePreviews(): void;
    sparsePreviews: Map<object, { sprite: Sprite; canvas: TestCanvas; dirty: boolean }>;
  };
  const item = (id: string) => manager.getLayerItem(id) as unknown as {
    gpu: Map<string, { sprite: Sprite; lastSeenMs: number }>;
    coldTiles: Map<string, unknown>;
    display: Container;
  };
  const flushFrames = async () => {
    let idle = 0;
    for (let i = 0; i < 80; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!frames.size) {
        if (++idle >= 2) return;
        await new Promise<void>((resolve) => setTimeout(resolve, 2));
        continue;
      }
      idle = 0;
      const callbacks = [...frames.entries()];
      for (const [id, cb] of callbacks) {
        if (frames.delete(id)) cb(performance.now());
      }
    }
    assert.fail('Animation frames did not settle');
  };
  return { manager, state, item, flushFrames, renderCount: () => navigatorRenders };
}

test('desktop atlas budget fits 8192 tiles without allocating pages up front', (t) => {
  const { manager } = fixture(t, 20);
  const stats = manager.getTextureStats();
  assert.equal(stats.lruBudgetTiles, 8192);
  assert.ok(stats.lruBudgetMegabytes >= Math.round(Math.ceil(8192 / 64) * (PITCH * 8) ** 2 * 4 / 1048576));
  assert.equal(stats.atlasPages, 0);
});

test('constrained devices retain the small budget and load only the viewport and its margin', async (t) => {
  const { manager, state, item, flushFrames } = fixture(t, 8, 4);
  assert.ok(manager.getTextureStats().lruBudgetTiles <= 768);
  assert.equal(state.hasGlobalHydrateBudget(), false);
  manager.setViewportBounds({ x0: 16, y0: 0, x1: 64, y1: 128 });
  manager.syncLayers([layer('paint')]);
  manager.ingestSnapshotTiles('paint', [tile(6), tile(1), tile(0)]);
  await flushFrames();
  assert.deepEqual([...item('paint').gpu.keys()], ['0_0', '1_0']);
  assert.equal(item('paint').coldTiles.size, 1);
});

test('hydration fills the viewport before preloading offscreen tiles and stops at the global watermark', async (t) => {
  const { manager, state, item, flushFrames } = fixture(t, 24);
  const bounds = { x0: 16, y0: 0, x1: 64, y1: 128 };
  manager.setGpuTileBudget({ maxTiles: 16 });
  manager.setViewportBounds(bounds);
  manager.syncLayers([layer('paint')]);
  manager.ingestSnapshotTiles('paint', [...Array.from({ length: 20 }, (_, index) => tile(index + 2)), tile(1), tile(0)]);
  let stageUpdates = 0;
  manager.onStageChange = () => { stageUpdates++; };
  const evict = t.mock.method(state, 'evictOffscreenGpuTiles');
  await flushFrames();
  const paint = item('paint');
  assert.deepEqual([...paint.gpu.keys()].slice(0, 3), ['0_0', '1_0', '2_0']);
  assert.equal(paint.gpu.size, Math.ceil(16 * 0.82));
  assert.equal(state.hasGlobalHydrateBudget(), false);
  assert.equal(paint.coldTiles.size, 22 - paint.gpu.size);
  assert.equal(paint.gpu.get('2_0')?.sprite.visible, false);
  assert.ok((paint.gpu.get('2_0')?.lastSeenMs ?? 0) > 0);
  assert.equal(stageUpdates, 2);
  assert.equal(evict.mock.callCount(), 0);
  assert.equal(manager.enforceTileLruBudgetNow(), 0);

  manager.setViewportBounds(bounds);
  await flushFrames();
  manager.setGpuTileBudget({ maxTiles: 32 });
  manager.setViewportBounds(bounds);
  await flushFrames();
  assert.equal(paint.coldTiles.size, 0);
  assert.equal(paint.gpu.size, 22);
  assert.equal(evict.mock.callCount(), 0);
  assert.equal(stageUpdates, 2);
});

test('sparse proxies work with full-texture hardware and clear freshly uploaded pixels in place', async (t) => {
  const { manager, state, item, flushFrames } = fixture(t, 8, 4);
  assert.equal(state.allowFullCanvasTextures, true);
  manager.setViewportBounds({ x0: 16, y0: 0, x1: 64, y1: 128 });
  manager.syncLayers([layer('paint')]);
  manager.ingestSnapshotTiles('paint', [tile(0), tile(6)]);
  const paint = item('paint');
  state.refreshSparsePreviews();
  const proxy = state.sparsePreviews.get(paint)!;
  assert.equal(proxy.canvas.red(10), 150);
  manager.getCompositeTexture();
  assert.equal(state.sparsePreviews.get(paint), proxy);
  assert.equal(proxy.sprite.visible, true);
  assert.equal(paint.coldTiles.size, 2);
  assert.equal(paint.gpu.size, 0);
  await flushFrames();
  assert.equal(proxy.canvas.red(10), 0);
  assert.equal(proxy.canvas.red(300), 150);
  assert.equal(proxy.dirty, true);
  state.refreshSparsePreviews();
  assert.equal(state.sparsePreviews.get(paint), proxy);
  assert.equal(proxy.dirty, false);
  manager.setViewportBounds(null);
  await flushFrames();
  assert.equal(state.sparsePreviews.has(paint), false);
  assert.equal(proxy.sprite.destroyed, true);
});

test('navigator keeps its complete frame across viewport movement and eviction, then updates on content changes', async (t) => {
  const { manager, state, item, flushFrames, renderCount } = fixture(t, 8);
  const paint = layer('paint');
  manager.syncLayers([paint]);
  manager.ingestSnapshotTiles('paint', [tile(0), tile(6)]);
  await flushFrames();
  const target = new TestCanvas();
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(2), 40);
  assert.equal(target.red(62), 40);
  assert.equal(renderCount(), 1);
  assert.equal(target.draws, 1);

  const version = manager.getVisibleCompositeVersion();
  manager.setViewportBounds({ x0: 16, y0: 0, x1: 64, y1: 128 });
  assert.equal(state.evictOffscreenGpuTiles(1), 1);
  assert.equal(item('paint').coldTiles.size, 1);
  assert.equal(manager.getVisibleCompositeVersion(), version);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(62), 40);
  assert.equal(renderCount(), 1);
  assert.equal(target.draws, 1);

  const secondTarget = new TestCanvas();
  assert.equal(manager.renderNavigatorPreview(secondTarget.asElement(), 80), true);
  assert.equal(secondTarget.red(62), 40);
  assert.equal(renderCount(), 1);

  manager.syncLayers([{ ...paint, opacity: 0.5 }]);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  await flushFrames();
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(2), 20);
  assert.equal(renderCount(), 2);
  manager.clearLayer(paint.id);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(2), 0);
  assert.equal(renderCount(), 3);
  manager.syncLayers([{ ...paint, isVisible: false }]);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(renderCount(), 4);
  manager.setPaperVisible(false);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(renderCount(), 5);
});

test('navigator builds a complete snapshot with cold tiles past the hydration budget', async (t) => {
  const { manager, state, item, flushFrames, renderCount } = fixture(t, 8, 4);
  manager.setViewportBounds({ x0: 16, y0: 0, x1: 64, y1: 128 });
  manager.syncLayers([layer('paint')]);
  manager.ingestSnapshotTiles('paint', [tile(0), tile(6, 120)]);
  await flushFrames();
  const paint = item('paint');
  assert.equal(paint.coldTiles.size, 1);
  const target = new TestCanvas();
  let completions = 0;
  manager.onNavigatorChange = () => { completions++; };
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(62), 0);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(renderCount(), 1);
  assert.equal(target.draws, 1);
  await flushFrames();
  assert.equal(completions, 1);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(2), 40);
  assert.equal(target.red(62), 120);
  assert.equal(renderCount(), 2);
  assert.equal(paint.display.children.length, 1);
  assert.equal(paint.coldTiles.size, 1);
  assert.equal(state.sparsePreviews.size, 0);
});

test('navigator reconciles hydration and eviction during a background snapshot', async (t) => {
  const { manager, state, item, flushFrames, renderCount } = fixture(t, 8, 4);
  manager.setViewportBounds({ x0: 16, y0: 0, x1: 64, y1: 128 });
  manager.syncLayers([layer('paint')]);
  manager.ingestSnapshotTiles('paint', [tile(0, 110), tile(6, 120)]);
  await flushFrames();
  const target = new TestCanvas();
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);

  manager.setViewportBounds({ x0: 6 * TS + 16, y0: 0, x1: 6 * TS + 64, y1: 128 });
  assert.equal(state.evictOffscreenGpuTiles(1), 1);
  await flushFrames();
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(target.red(2), 110);
  assert.equal(target.red(62), 40);
  assert.deepEqual([...item('paint').gpu.keys()], ['6_0']);
  assert.deepEqual([...item('paint').coldTiles.keys()], ['0_0']);
  assert.equal(renderCount(), 2);
});

test('decodeSnapshotTiles classifies empty, solid-color, and mixed tiles cleanly', async () => {
  const { decodeSnapshotTiles } = await import('../src/engine/commitWorkers.ts');
  const { compressTileBuffer } = await import('@atelier/shared');
  const mk = (fill: (buf: Uint8Array) => void) => {
    const raw = new Uint8Array(16 * 16 * 4);
    fill(raw);
    const { data, compression } = compressTileBuffer(raw, 'lz4');
    return { data, compression, w: 16, h: 16 };
  };
  const empty = mk(() => {});
  const solidBlack = mk((b) => { for (let i = 3; i < b.length; i += 4) b[i] = 255; });
  const solidWhite = mk((b) => b.fill(255));
  const mixed = mk((b) => { b[0] = 12; b[3] = 255; });
  const [rEmpty, rBlack, rWhite, rMixed] = await decodeSnapshotTiles([empty, solidBlack, solidWhite, mixed]);
  assert.equal(rEmpty, null);
  assert.equal(rBlack, 0xff000000);
  assert.equal(rWhite, 0xffffffff);
  assert.ok(rMixed instanceof Uint8Array);
  assert.equal(rMixed[0], 12);
  assert.equal(rMixed[3], 255);
});

test('setReplaying defers navigator readbacks and hydration until replay finishes', async (t) => {
  const { manager, item, flushFrames, renderCount } = fixture(t, 8);
  manager.syncLayers([layer('paint')]);
  manager.setReplaying(true);
  manager.ingestSnapshotTiles('paint', [tile(0, 90)]);
  const target = new TestCanvas();
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), false);
  assert.equal(renderCount(), 0);
  assert.equal(item('paint').gpu.size, 0);

  manager.setReplaying(false);
  await flushFrames();
  assert.equal(item('paint').gpu.size, 1);
  assert.equal(manager.renderNavigatorPreview(target.asElement(), 80), true);
  assert.equal(renderCount(), 1);
});

test('revertToPingPong restores clean-cached tiles in-place on GPU instead of demoting to blurry coldTiles', async (t) => {
  const frames = new Map<number, FrameRequestCallback>();
  const restoreGlobals: (() => void)[] = [];
  let frameId = 0;
  const setGlobal = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    restoreGlobals.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  setGlobal('__ATELIER_TEST_DEVICE_PROFILE__', { userAgent: 'Mozilla/5.0 (Linux; Android 14)', deviceMemory: 8 });
  setGlobal('document', { createElement: () => new TestCanvas() });
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb);
    return frameId;
  });
  setGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));

  const renderer = {
    gl: { MAX_TEXTURE_SIZE: 0, getParameter: () => 4096, isContextLost: () => false },
    render() {},
    extract: { canvas: () => new TestCanvas() },
  } as unknown as Renderer;
  // 4096×4096 on Android forces allowFullCanvasTextures = false (64 MB >= constrained cap).
  const manager = new LayerManager(renderer, 4096, 4096);
  t.after(() => {
    manager.destroy();
    for (const restore of restoreGlobals.reverse()) restore();
  });

  assert.equal(manager.allowFullCanvasTextures, false);
  manager.syncLayers([layer('paint')]);
  const initialTile = tile(0, 180);
  manager.applyTiles('paint', [initialTile]);
  const version = manager.getLayerVersion('paint');
  const { compressTileBuffer } = await import('@atelier/shared');
  const compressed = compressTileBuffer(initialTile.data, 'lz4');
  manager.recordCleanTiles('paint', [{ ...initialTile, data: compressed.data, compression: compressed.compression }], version);

  const layerItem = (manager as unknown as {
    layersMap: Map<string, {
      gpu: Map<string, unknown>;
      coldTiles: Map<string, unknown>;
      cleanCache: Map<string, unknown>;
      bak: Map<string, unknown> | null;
      bakClean: Map<string, unknown> | null;
    }>;
    backup: (item: unknown, key: string, tile: unknown) => void;
  });
  const entry = layerItem.layersMap.get('paint')!;
  assert.equal(entry.gpu.has('0_0'), true);
  assert.equal(entry.cleanCache.has('0_0'), true);

  // Simulate stroke 2 touching tile 0_0 (backs up to bakClean), then QuickShape snapping via revertToPingPong.
  layerItem.backup(entry, '0_0', entry.gpu.get('0_0'));
  assert.equal(entry.bak?.get('0_0'), null);
  assert.ok(entry.bakClean?.get('0_0'));

  manager.revertToPingPong('paint');

  assert.equal(entry.gpu.has('0_0'), true, 'restored tile must remain resident on GPU instead of falling back to 384px sparsePreview');
  assert.equal(entry.coldTiles.size, 0, 'restored clean backup tile must not be left in coldTiles');
  assert.equal(entry.cleanCache.has('0_0'), true, 'cleanCache entry should remain intact for subsequent QuickShape adjustments');

  // If a restored backup cannot be uploaded synchronously (e.g. swapped to disk), it schedules hydration.
  entry.bak = new Map([['1_0', null]]);
  entry.bakClean = new Map([['1_0', {
    data: new Uint8Array(0),
    compression: 'lz4',
    w: TS,
    h: TS,
    swapKey: 'mock-disk-key',
    swappedBytes: 128,
  }]]);
  frames.clear();
  manager.revertToPingPong('paint');
  assert.equal(entry.coldTiles.has('1_0'), true);
  const hydrateState = manager as unknown as { hydrateRaf: number; hydrateTimer: ReturnType<typeof setTimeout> | null };
  assert.ok(frames.size > 0 || hydrateState.hydrateRaf !== 0 || hydrateState.hydrateTimer !== null, 'restoring swapped cold tiles must schedule hydration');
});
