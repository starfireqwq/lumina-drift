import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Container, Sprite, type Renderer } from 'pixi.js';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { LayerThumbnailService, type LayerThumbnailHost } from '../src/engine/LayerThumbnailService.ts';
import { SandwichCacheController, type SandwichLayerRef, type SandwichSyncHost } from '../src/engine/layerManager/SandwichCacheController.ts';
import { OfflineSessionStore } from '../src/services/offlineStore.ts';
import { LuminaProjectEngine, migrateLuminaProject } from '../src/engine/LuminaProjectEngine.ts';
import { savedSelections } from '../src/engine/savedSelections.ts';
import { getEffectivePaperColor, readLayerColorPreferences } from '../src/utils/layerColorDisplay.ts';

// Only the committed structured clone survives. Never run a timer or a shutdown handler.
function coldStore() {
  const disk = new Map<string, any>();
  const db = {
    objectStoreNames: { contains: (key: string) => key === 'offline_canvases' },
    transaction() {
      let pending: any;
      const tx = {
        objectStore: () => ({
          getAll: () => ({ result: structuredClone([...disk.values()]) }),
          put: (record: any) => { pending = structuredClone(record); },
        }),
        oncomplete: () => {},
      };
      queueMicrotask(() => {
        if (pending) disk.set(pending.canvas.id, pending);
        tx.oncomplete();
      });
      return tx;
    },
  };
  return () => {
    const store = new (OfflineSessionStore.constructor as any)();
    store.getDB = async () => db;
    return store as typeof OfflineSessionStore;
  };
}

for (const color of ['#000000', '#FFFF00']) {
  test('cold restart immediately after changing paper to ' + color, async () => {
    const restart = coldStore();
    const first = restart();
    const { canvas } = await first.createCanvas({ title: 'paper', width: 1080, height: 1440 });
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { setTimeout: () => 1 } });
    try {
      await first.updateCanvas(canvas.id, { bgColor: color });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
    }
    const loaded = await restart().getCanvas(canvas.id);
    const stored = (loaded.canvas as { paperVisible?: boolean }).paperVisible;
    const prefs = readLayerColorPreferences(true, JSON.stringify({ localPaperColor: '#ffffff' }), stored);
    const bg = getEffectivePaperColor(loaded.canvas.bgColor, prefs.localPaperColor, true);
    const lm = new LayerManager({} as Renderer, 1080, 1440, bg, true);
    try {
      lm.setPaperVisible(prefs.paperVisible);
      lm.syncLayers(loaded.layers);
      lm.updateBackground();
      assert.deepEqual([loaded.canvas.bgColor, (lm as any).lastBgColor, (lm as any).paperVisible,
        lm.backgroundGraphic.visible, lm.backgroundGraphic.renderable], [color, color, true, true, true]);
      lm.setPaperVisible(false);
      lm.updateBackground();
      assert.equal((lm as any).paperCheckerGraphic.visible, true);
      assert.equal(lm.backgroundGraphic.visible, false);
      lm.setPaperVisible(true);
      assert.equal((lm as any).paperCheckerGraphic.visible, false);
      assert.equal((lm as any).lastBgColor, color);
    } finally { lm.destroy(); }
    const history = await first.getHistoryOpsForExport(canvas.id);
    assert.deepEqual(history.find(op => op.opType === 'CANVAS_BG')?.payload, { prevBgColor: '#FFFFFF', bgColor: color });
    await first.updateCanvas(canvas.id, { paperVisible: false });
    const hidden = (await restart().getCanvas(canvas.id)).canvas as { paperVisible?: boolean };
    assert.equal(readLayerColorPreferences(true, null, hidden.paperVisible).paperVisible, false);
    await first.updateCanvas(canvas.id, { paperVisible: true });
    const shown = (await restart().getCanvas(canvas.id)).canvas as { paperVisible?: boolean; bgColor: string };
    assert.deepEqual([shown.paperVisible, shown.bgColor], [true, color]);
  });
}

test('project metadata carries intentional hidden paper to a new offline canvas id', async t => {
  t.mock.method(savedSelections, 'exportPayload', async () => []);
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const { canvas, layers } = await coldStore()().createCanvas({ title: 'round trip', width: 32, height: 32, bgColor: '#FFFF00' });
  values.set('atelier_layer_colors_' + canvas.id, JSON.stringify({ paperVisible: false }));
  const packed = await LuminaProjectEngine.packProject(canvas, layers, async () => null!, undefined, undefined,
    undefined, null, { includeHistory: false, snapshots: false });
  const unpacked = await LuminaProjectEngine.unpackProject(packed.uint8);
  const { meta } = unpacked;
  assert.equal(migrateLuminaProject({ canvas: {} }).canvas.paperVisible, true);
  assert.equal(meta.canvas.bgColor, '#FFFF00');
  assert.equal(meta.canvas.paperVisible, false);
  t.mock.method(OfflineSessionStore, 'isOfflineMode', () => true);
  t.mock.method(OfflineSessionStore, 'bulkRestoreProject', async () => ({ canvas: { ...canvas, id: 'local_restored' }, layers, idMap: new Map() }));
  const result = await LuminaProjectEngine.restoreToCanvas(unpacked);
  assert.equal(readLayerColorPreferences(true, values.get('atelier_layer_colors_' + result.id) ?? null).paperVisible, false);
});

function scene() {
  const controller = new SandwichCacheController({ renderPipelineMode: 'local', remoteActiveTileQuota: 0, coldTileRamBudgetBytes: 0 });
  const rootContainer = new Container();
  const paperCheckerGraphic = rootContainer.addChild(new Container());
  paperCheckerGraphic.visible = false;
  const backgroundGraphic = rootContainer.addChild(new Container());
  const layersContainer = rootContainer.addChild(new Container());
  const items = Array.from({ length: 134 }, (_, i) => {
    const display = layersContainer.addChild(new Container());
    display.zIndex = i;
    const sprite = display.addChild(new Sprite());
    return { model: { id: String(i), layerType: 'raster', blendMode: 'normal' }, display, sprite, rt: null,
      gpu: new Map([['0_0', { sprite }]]), cpu: null, coldTiles: new Map(), shown: true,
      adjust: null, ppClean: true, version: 1, stackRevision: 0 } as unknown as SandwichLayerRef;
  });
  const baked = new Map<unknown, string[]>();
  const live = () => items.filter(x => x.display.renderable).map(x => x.model.id);
  const host = {
    renderer: { screen: { width: 1080, height: 1440 }, resolution: 1,
      render({ container, target, clearColor }: any) {
        assert.equal(container, layersContainer);
        assert.deepEqual(clearColor, [0, 0, 0, 0]);
        baked.set(target, live());
      } } as unknown as Renderer,
    rootContainer, layersContainer, previewContainer: new Container(), backgroundGraphic, paperCheckerGraphic,
    layersMap: new Map(items.map(i => [i.model.id, i])), activeId: '50', destroyed: false,
    wrapAroundEnabled: false, stackCacheSuspended: 0, adjustmentCount: 0, hasFilterOverlay: false,
    hasIsolatedGroups: false, isConstrainedDevice: true, maxTextureSize: 4096, magFilter: 'linear',
    lastBgColor: '#000000', paperVisible: true, stackFilterRevision: 0, isContextLost: () => false,
    onStageChange() {}, canvasWidth: 1080, canvasHeight: 1440, drawing: false,
  };
  const sync = () => controller.sync(host as SandwichSyncHost, false, true);
  const check = () => {
    const ids = rootContainer.children.flatMap(c => c === layersContainer ? live()
      : c instanceof Sprite && c.visible ? baked.get(c.texture) ?? [] : []);
    assert.deepEqual(ids, items.filter(i => i.gpu?.size).map(i => i.model.id));
    assert.ok(backgroundGraphic.visible && backgroundGraphic.renderable && paperCheckerGraphic.renderable && !paperCheckerGraphic.visible);
  };
  return { controller, host, items, sync, live, check };
}

test('134-layer stationary stroke benchmark', t => {
  const { controller, sync, items, check } = scene();
  t.after(() => controller.release(false));
  sync(); sync();
  const start = performance.now();
  for (let frame = 0; frame < 1000; frame++) { items[50].version++; sync(); }
  t.diagnostic('1000 stack syncs (mock renderer) ' + (performance.now() - start).toFixed(1) + ' ms');
  check();
  assert.equal(controller.getStats().rebuilds, 2);
});

test('bounded two-sided cache keeps every visible layer exactly once on stroke, switch and empty refill', t => {
  const { controller, host, items, sync, live, check } = scene();
  t.after(() => controller.release(false));
  items[24].gpu!.clear();
  items[24].display.removeChildren();
  items[24].model.blendMode = 'multiply';
  sync(); sync();
  check();
  assert.deepEqual(live(), ['50']);
  assert.deepEqual([controller.getStats().cachedBelowCount, controller.getStats().cachedAboveCount], [49, 83]);
  const bytes = controller.getOverlaySprites().reduce((n, s) => n + (s ? s.texture.width * s.texture.height * 4 : 0), 0);
  assert.equal(bytes, 12_441_600);
  host.activeId = '97'; sync(); check();
  items[24].gpu!.set('0_0', {});
  items[24].display.addChild(items[24].sprite);
  sync(); check();
  assert.ok(items[24].display.renderable);
  (host.renderer as { resolution: number }).resolution = 2;
  sync(); sync(); check();
  assert.equal(controller.getStats().cachedAboveCount, 0);
});

test('multi-layer navigation reuses a canvas-space composite across pan, zoom and rotation', t => {
  const { controller, host, sync, check, items } = scene();
  t.after(() => { controller.clearNavigationDraftTimer(); controller.release(false); });
  sync(); sync();
  assert.equal(controller.isLargeCanvasForNavigationDraft(1080, 1440), true);
  controller.pulseNavigationDraft(140, 1080, 1440, () => false, () => {});
  host.rootContainer.x = 10;
  sync(); check();
  const builds = controller.getStats().rebuilds;
  assert.equal(controller.getStats().cachedBelowCount, 134);
  host.rootContainer.scale.set(1.8); host.rootContainer.rotation = .3;
  sync(); check();
  assert.equal(controller.getStats().rebuilds, builds);
  items[8].version++;
  sync(); check();
  assert.equal(controller.getStats().rebuilds, builds + 1);
  host.drawing = true;
  sync(); check();
  assert.ok(items[50].display.renderable);
});

test('unsafe stacks, oversized canvases and remote activity stay live', t => {
  const { controller, host, items, sync, check, live } = scene();
  t.after(() => controller.release(false));
  sync(); sync();
  for (const key of ['hasIsolatedGroups', 'hasFilterOverlay', 'wrapAroundEnabled'] as const) {
    host[key] = true; sync(); check(); assert.equal(live().length, 134);
    host[key] = false; sync(); check();
  }
  host.adjustmentCount = 1;
  sync(); check(); assert.equal(live().length, 134);
  host.adjustmentCount = 0;
  items[40].model.clipToBelow = true;
  items[90].maskFilters = new Map([['mask', {}]]);
  items[98].model.blendMode = 'multiply';
  sync(); check();
  for (const i of [39, 40, 50, 90, 98]) assert.ok(items[i].display.renderable);
  host.canvasWidth = 8600; host.canvasHeight = 6000;
  sync(); check(); assert.equal(controller.getStats().cachedAboveCount, 0);
  controller.setRenderPipelineMode('multiplayer');
  controller.markRemoteActivity('10', items[10]);
  sync(); check(); assert.equal(live().length, 134);
});

test('navigation includes offscreen tiles, restores culling and falls back on incomplete cold data', t => {
  const { controller, host, items, sync, check } = scene();
  t.after(() => { controller.clearNavigationDraftTimer(); controller.release(false); });
  sync(); sync();
  items[3].sprite.visible = false;
  const render = host.renderer.render.bind(host.renderer);
  let drewOffscreen = false;
  t.mock.method(host.renderer, 'render', (opts: any) => { drewOffscreen = items[3].sprite.visible; render(opts); });
  controller.pulseNavigationDraft(140, 1080, 1440, () => false, () => {});
  sync(); check();
  assert.ok(drewOffscreen && !items[3].sprite.visible);
  items[3].coldTiles.set('1_0', {} as never);
  host.rootContainer.x++;
  sync(); check();
  assert.equal(controller.getStats().active, false);
});

test('overlapping fractional alpha and layer opacity never enter the mobile composite', t => {
  const { controller, items, sync, check, live } = scene();
  t.after(() => { controller.clearNavigationDraftTimer(); controller.release(false); });
  for (const item of items) item.gpu!.get('0_0')!.mixedAlpha = true;
  sync(); sync(); check();
  assert.equal(live().length, 134);
  controller.pulseNavigationDraft(140, 1080, 1440, () => false, () => {});
  sync(); check();
  assert.equal(live().length, 134);
  for (const item of items) {
    item.gpu!.get('0_0')!.mixedAlpha = false;
    item.display.alpha = 0.5;
  }
  sync(); check();
  assert.equal(live().length, 134);
});

test('a failed upper bake restores all displays without covering the paper or checker', t => {
  const { controller, host, sync, check, live } = scene();
  t.after(() => controller.release(false));
  const render = host.renderer.render.bind(host.renderer);
  let attempts = 0;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(host.renderer, 'render', (opts: any) => {
    if (++attempts === 2) throw new Error('simulated render failure');
    render(opts);
  });
  sync(); sync(); check();
  assert.equal(attempts, 2);
  assert.equal(live().length, 134);
  assert.ok(controller.getOverlaySprites().every(s => !s));
});

test('134 thumbnail requests yield while drawing, then service active and intersecting rows first', async t => {
  const layers = new Map(Array.from({ length: 134 }, (_, i) => [String(i), {
    version: 1, gpu: new Map([['tile', {}]]), coldTiles: new Map(),
  }]));
  let drawing = true;
  const service = new LayerThumbnailService({
    isDestroyed: () => false, isContextLost: () => false, getLayersMap: () => layers,
    getCanvasSize: () => ({ width: 1080, height: 1440 }), getActiveLayerId: () => '90',
    isActivelyDrawing: () => drawing, getPendingReadCount: () => 0,
    getActivityTimestamps: () => ({ lastLocalDrawAt: -Infinity, lastInteractionAt: -Infinity }),
  } as unknown as LayerThumbnailHost);
  t.after(() => service.stop());
  const calls: string[] = [];
  const engine = service as any;
  t.mock.method(engine, 'scheduleThumbDrain', () => {});
  t.mock.method(engine, 'generateThumbnail', async (id: string) => { calls.push(id); });
  for (const id of layers.keys()) service.getLayerThumbnail(id);
  service.getLayerThumbnail('100', 64, false, true);
  engine.drainThumbs();
  assert.equal(calls.length, 0);
  drawing = false;
  engine.drainThumbs();
  await Promise.resolve();
  engine.drainThumbs();
  assert.deepEqual(calls, ['90', '100']);
});
