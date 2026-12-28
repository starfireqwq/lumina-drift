import test from 'node:test';
import assert from 'node:assert/strict';
import { Container, DOMAdapter, RenderTexture, Sprite, Texture, TexturePool, type Filter, type FilterSystem, type Renderer } from 'pixi.js';
import {
  DEFAULT_LAYER_BEVEL_EFFECT, DEFAULT_LAYER_BORDER_EFFECT, DEFAULT_LAYER_DROP_SHADOW_EFFECT,
  DEFAULT_LAYER_FOIL_EFFECT, DEFAULT_LAYER_INNER_SHADOW_EFFECT, type LayerEffectsMeta,
} from '@atelier/shared';
import {
  findCacheableSandwichRuns, MULTIPLAYER_REMOTE_COOLDOWN_MS, SandwichCacheController,
  type SandwichLayerRef, type SandwichSyncHost,
} from '../src/engine/layerManager/SandwichCacheController.ts';
import { LayerEffectsFilter } from '../src/engine/layerEffectsFilter.ts';

function stack(count: number): SandwichLayerRef[] {
  return Array.from({ length: count }, (_, i) => ({
    model: { id: String(i), blendMode: 'normal', clipToBelow: false } as SandwichLayerRef['model'],
    display: new Container({ zIndex: i }), sprite: new Sprite(), rt: null, gpu: null, cpu: null,
    coldTiles: new Map(), shown: true, adjust: null, ppClean: true, version: 1, stackRevision: 0,
  }));
}
const bakeable = (item: SandwichLayerRef) => item.model.blendMode === 'normal' && !item.maskFilters?.size;
const ids = (items: SandwichLayerRef[]) => items.map(item => item.model.id);

test('50 layers retain only the outer prefix and suffix around live blends and masks', () => {
  const layers = stack(50);
  layers[1].model.clipToBelow = true;
  layers[22].model.blendMode = 'multiply';
  layers[26].maskFilters = new Map([['mask', {}]]);
  layers[27].model.clipToBelow = true;
  const { belowRun, aboveRun } = findCacheableSandwichRuns(layers.slice(0, 24), layers.slice(25), bakeable);
  assert.deepEqual(ids(belowRun), ids(layers.slice(0, 22)));
  assert.deepEqual(ids(aboveRun), ids(layers.slice(28)));
});

test('a live clipped child or active layer keeps its entire base chain live', () => {
  const below = stack(5);
  below[3].model.clipToBelow = below[4].model.clipToBelow = true;
  below[4].model.blendMode = 'multiply';
  assert.deepEqual(ids(findCacheableSandwichRuns(below, [], bakeable).belowRun), ['0', '1']);
  below[4].model.blendMode = 'normal';
  assert.deepEqual(ids(findCacheableSandwichRuns(below, [], bakeable, { activeClipToBelow: true }).belowRun), ['0', '1']);
  below[0].model.clipToBelow = true;
  assert.deepEqual(findCacheableSandwichRuns(below, [], bakeable).belowRun, []);
});

test('clips above active skip only their chain, constrained mode skips the whole suffix', () => {
  const below = stack(3), above = stack(4);
  above[0].model.clipToBelow = above[1].model.clipToBelow = true;
  const runs = findCacheableSandwichRuns(below, above, bakeable);
  assert.deepEqual(ids(runs.belowRun), ['0', '1', '2']);
  assert.deepEqual(ids(runs.aboveRun), ['2', '3']);
  const limited = findCacheableSandwichRuns(below, above, bakeable, { allowAbove: false });
  assert.equal(limited.belowRun.length, 3);
  assert.deepEqual(limited.aboveRun, []);
  assert.deepEqual(findCacheableSandwichRuns(below.slice(0, 1), above.slice(0, 3), bakeable),
    { belowRun: [], aboveRun: [] });
});

function fixture(constrained = false) {
  const controller = new SandwichCacheController({
    renderPipelineMode: constrained ? 'multiplayer' : 'local', remoteActiveTileQuota: 0, coldTileRamBudgetBytes: 0,
  });
  const rootContainer = new Container(), layersContainer = rootContainer.addChild(new Container());
  const items = stack(9), draws: string[][] = [];
  for (const item of items) layersContainer.addChild(item.display);
  items[2].model.blendMode = 'multiply';
  items[5].model.clipToBelow = true;
  items[6].maskFilters = new Map([['mask', {}]]);
  const host: SandwichSyncHost = {
    renderer: {
      screen: { width: 64, height: 64 }, resolution: 1,
      render() { draws.push(ids(items.filter(item => item.display.renderable))); },
    } as unknown as Renderer,
    rootContainer, layersContainer, previewContainer: new Container(), backgroundGraphic: new Container(),
    paperCheckerGraphic: null, layersMap: new Map(items.map(item => [item.model.id, item])), activeId: '4',
    destroyed: false, wrapAroundEnabled: false, stackCacheSuspended: 0, adjustmentCount: 0,
    hasFilterOverlay: false, hasIsolatedGroups: false, isConstrainedDevice: constrained, maxTextureSize: 512,
    magFilter: 'linear', lastBgColor: '', paperVisible: true, stackFilterRevision: 0,
    isContextLost: () => false, onStageChange() {},
  };
  return { controller, items, draws, rootContainer, sync: () => controller.sync(host, false, false) };
}

test('a stable viewport hits partial runs, panning restores all live layers before rebaking', t => {
  const { controller, items, draws, rootContainer, sync } = fixture();
  t.after(() => controller.release(false));
  sync();
  sync();
  sync();
  assert.deepEqual(draws, [['0', '1'], ['7', '8']]);
  assert.deepEqual(ids(items.filter(item => item.display.renderable)), ['2', '3', '4', '5', '6']);
  const stats = controller.getStats();
  assert.deepEqual([stats.hits, stats.belowRunCount, stats.aboveRunCount], [1, 2, 2]);
  rootContainer.x = -100;
  sync();
  assert.equal(controller.getStats().active, false);
  assert.ok(items.every(item => item.display.renderable));
  sync();
  assert.equal(draws.length, 4);
  assert.equal(controller.getStats().active, true);
});

test('constrained multiplayer resumes at 2500 ms without allocating an upper sprite or RT', t => {
  let now = 5000;
  t.mock.method(performance, 'now', () => now);
  const { controller, items, draws, sync } = fixture(true);
  t.after(() => controller.release(false));
  sync();
  sync();
  assert.equal(controller.getStats().active, true);
  controller.markRemoteActivity('2', items[2]);
  assert.equal(MULTIPLAYER_REMOTE_COOLDOWN_MS, 2500);
  now += 2499;
  sync();
  assert.equal(controller.getStats().active, false);
  assert.ok(items.every(item => item.display.renderable));
  now++;
  sync();
  const stats = controller.getStats();
  assert.deepEqual([stats.active, stats.belowRunCount, stats.aboveRunCount], [true, 2, 0]);
  assert.deepEqual(draws, [['0', '1']]);
  assert.equal(controller.getOverlaySprites()[1], null);
  assert.equal(controller['aboveCacheRT'], null);
});

for (const scenario of ['no border', 'edge', 'watercolor', 'throw midway', 'throw final'] as const) {
  test(`effects pool lifetime with ${scenario}`, t => {
    // Pixi probes WebGL precision when constructing a program. No GPU is used here.
    t.mock.method(DOMAdapter.get(), 'createCanvas', () => ({ getContext: () => null }));
    const solid = scenario === 'edge';
    const effects: LayerEffectsMeta = {
      enabled: true,
      dropShadow: { ...DEFAULT_LAYER_DROP_SHADOW_EFFECT, enabled: true, spread: 3 },
      innerShadow: { ...DEFAULT_LAYER_INNER_SHADOW_EFFECT, enabled: true },
      bevel: { ...DEFAULT_LAYER_BEVEL_EFFECT, enabled: true },
      foil: { ...DEFAULT_LAYER_FOIL_EFFECT, enabled: true, relief: 'up' },
      border: { ...DEFAULT_LAYER_BORDER_EFFECT, enabled: solid || scenario === 'watercolor',
        mode: scenario === 'watercolor' ? 'watercolor' : 'edge' },
    };
    const filter = new LayerEffectsFilter(effects, 16, 16);
    const live = new Set<Texture>(), allocated: Texture[] = [];
    t.after(() => {
      filter.destroy();
      for (const tex of allocated) tex.destroy(true);
    });
    let peak = 0, returned = 0, final = false;
    let distance: Texture | undefined, edge: Texture | undefined;
    const readers = [filter['gaps'], ...filter['heights'], ...filter['foilHeights']];
    t.mock.method(TexturePool, 'getSameSizeTexture', () => {
      const tex = RenderTexture.create({ width: 16, height: 16 });
      allocated.push(tex);
      live.add(tex);
      peak = Math.max(peak, live.size);
      return tex;
    });
    t.mock.method(TexturePool, 'returnTexture', (tex: Texture) => {
      assert.ok(live.delete(tex), 'unexpected or duplicate return');
      returned++;
    });
    const manager = {
      applyFilter(pass: Filter, _input: Texture, output: Texture) {
        if (pass === filter['distance']) distance = output;
        if (pass === filter['across']) {
          assert.ok(distance && live.has(distance));
          assert.equal(pass.resources.uDistance, distance.source);
        }
        if (pass === filter['edgeColumn'] || pass === filter['bleeds'][0]) {
          assert.ok(distance);
          assert.equal(live.has(distance), solid);
          assert.equal(filter['across'].resources.uDistance, Texture.EMPTY.source);
        }
        if (pass === filter['edge']) edge = output;
        if (pass === filter['foilHeights'][1]) {
          assert.ok(edge && live.has(edge));
          assert.equal(pass.resources.uEdge, edge.source);
          if (scenario === 'throw midway') throw new Error('intermediate failure');
        }
        if (pass === filter) {
          final = true;
          assert.ok(edge && !live.has(edge));
          assert.ok(readers.every(reader => reader.resources.uEdge === Texture.EMPTY.source));
          assert.ok(distance);
          assert.equal(live.has(distance), solid);
          assert.equal(filter.resources.uDistance, solid ? distance.source : Texture.EMPTY.source);
          if (scenario === 'throw final') throw new Error('final failure');
        }
      },
    } as unknown as FilterSystem;
    const apply = () => filter.apply(manager, Texture.EMPTY, Texture.EMPTY, true);
    if (scenario === 'throw midway') assert.throws(apply, /intermediate failure/);
    else if (scenario === 'throw final') assert.throws(apply, /final failure/);
    else apply();
    assert.equal(final, scenario !== 'throw midway');
    assert.equal(live.size, 0);
    assert.equal(returned, allocated.length);
    assert.equal(peak, solid || scenario === 'watercolor' ? 7 : 6);
    assert.ok(readers.every(reader => reader.resources.uEdge === Texture.EMPTY.source));
    for (const key of ['uDistance', 'uShapes', 'uBleed', 'uGaps', 'uHeights', 'uFoilHeights']) {
      assert.equal(filter.resources[key], Texture.EMPTY.source);
    }
    assert.ok(filter.padding > 0);
    filter.setEffects({ ...effects, enabled: false });
    assert.equal(filter.padding, 0);
  });
}
