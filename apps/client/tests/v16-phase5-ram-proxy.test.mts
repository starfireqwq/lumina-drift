import test from 'node:test';
import assert from 'node:assert/strict';
import { Texture, type Renderer } from 'pixi.js';
import {
  AnimationFrameCache,
  MIB,
  RAM_PROXY_BUDGET_BYTES,
  RAM_PROXY_MIN_FRAMES,
  RAM_PROXY_STORE_KEY,
  frameRuns,
  prerenderOrder,
  proxyFrameSize,
  ramProxyBudgetBytes,
} from '../src/engine/AnimationFrameCache.ts';
import { AnimationEngine, frameSignature, type AnimLayer } from '../src/engine/AnimationEngine.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { getHelpTopics } from '../src/components/help/helpContent.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

function withStorage(fn: (store: Map<string, string>) => void) {
  const prev = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    fn(store);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = prev;
  }
}

const layer = (id: string, extra: Partial<AnimLayer> = {}): AnimLayer => ({
  id, parentId: null, layerType: 'raster', sortOrder: 0, isVisible: true, opacity: 1, ...extra,
} as AnimLayer);

test('cache: hits, misses and LRU eviction under the byte budget free the oldest picture', () => {
  const freed: string[] = [];
  const cache = new AnimationFrameCache<string>({ budgetBytes: 300, dispose: (p) => freed.push(p) });
  assert.equal(cache.put('a', 'A', 100), true);
  assert.equal(cache.put('b', 'B', 100), true);
  assert.equal(cache.put('c', 'C', 100), true);
  assert.equal(cache.usedBytes, 300);
  assert.equal(cache.get('a'), 'A', 'hit (and now the most recent)');
  assert.equal(cache.get('zzz'), undefined, 'miss');
  cache.put('d', 'D', 100); // over budget: the least recently used (b) goes
  assert.deepEqual(freed, ['B']);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.usedBytes, 300);
  const stats = cache.stats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 1);
  assert.equal(stats.evictions, 1);
  // One picture alone over the budget is refused and freed right away
  assert.equal(cache.put('huge', 'H', 301), false);
  assert.ok(freed.includes('H'));
  assert.equal(cache.has('huge'), false);
  // Replacing a key frees the old payload; clear frees everything
  cache.put('a', 'A2', 100);
  assert.ok(freed.includes('A'));
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.usedBytes, 0);
  assert.ok(['A2', 'C', 'D'].every((p) => freed.includes(p)));
  // A smaller budget evicts at once
  const small = new AnimationFrameCache<number>({ budgetBytes: 1000 });
  for (let i = 0; i < 10; i++) small.put(`k${i}`, i, 100);
  small.setBudget(250);
  assert.equal(small.size, 2);
  assert.deepEqual([small.has('k8'), small.has('k9')], [true, true]);
});

test('cache: held frames share one picture; an edit invalidates only the frames that changed', () => {
  const freed: string[] = [];
  const cache = new AnimationFrameCache<string>({ budgetBytes: 10_000, dispose: (p) => freed.push(p) });
  cache.put('pic-A', 'A', 100);
  for (const f of [0, 1, 2]) cache.bindFrame(f, 'pic-A'); // one drawing held for 3 frames
  cache.put('pic-B', 'B', 100);
  cache.bindFrame(3, 'pic-B');
  assert.deepEqual(cache.cachedFrames(), [0, 1, 2, 3]);
  assert.equal(cache.size, 2, 'three frames, one texture');
  // Drawing B changed (its pixel version is in the key now): frame 3 is dropped and B is freed
  const now = new Map([[0, 'pic-A'], [1, 'pic-A'], [2, 'pic-A'], [3, 'pic-B@v2']]);
  assert.equal(cache.revalidateFrames([0, 1, 2, 3], (f) => now.get(f) ?? null), 1);
  assert.deepEqual(cache.cachedFrames(), [0, 1, 2]);
  assert.deepEqual(freed, ['B']);
  // Rebinding the last frame of a picture to a new one frees the old picture at once
  cache.put('pic-A2', 'A2', 100);
  cache.bindFrame(0, 'pic-A2');
  assert.equal(freed.includes('A'), false, 'still shown by frames 1 and 2');
  cache.bindFrame(1, 'pic-A2');
  cache.bindFrame(2, 'pic-A2');
  assert.ok(freed.includes('A'));
  // A shorter timeline forgets the frames past its end
  cache.trimFrames(2);
  assert.deepEqual(cache.knownFrames(), [0, 1]);
  // "Can't tell" (null) keeps a frame
  assert.equal(cache.revalidateFrames([0, 1], () => null), 0);
  let notified = 0;
  const off = cache.subscribe(() => notified++);
  cache.bindFrame(5, 'pic-A2');
  off();
  cache.bindFrame(6, 'pic-A2');
  assert.equal(notified, 1);
  assert.equal(cache.isFrameCached(6), true);
  assert.equal(cache.isFrameCached(7), false);
});

test('budget and proxy size: 64 MB on constrained devices, 256 MB on desktops, ≥ 12 frames fit', () => {
  assert.equal(RAM_PROXY_BUDGET_BYTES.constrained, 64 * MIB);
  assert.equal(RAM_PROXY_BUDGET_BYTES.desktop, 256 * MIB);
  assert.equal(ramProxyBudgetBytes({ isConstrained: true }), 64 * MIB);
  assert.equal(ramProxyBudgetBytes({ isConstrained: false }), 256 * MIB);
  for (const [w, h] of [[1920, 1080], [4000, 3000], [5100, 8500], [10000, 8000]]) {
    for (const constrained of [true, false]) {
      const budget = ramProxyBudgetBytes({ isConstrained: constrained });
      const size = proxyFrameSize(w, h, { displayScale: 1, budgetBytes: budget, maxTextureSize: 8192, constrained });
      assert.ok(size.bytes * RAM_PROXY_MIN_FRAMES <= budget * 1.01, `${w}x${h} ${constrained}: ${size.width}x${size.height}`);
      assert.ok(Math.max(size.width, size.height) <= (constrained ? 1280 : 2048));
      assert.ok(size.width <= w && size.height <= h);
      assert.ok(Math.abs(size.width / size.height - w / h) < 0.02, 'aspect kept');
    }
  }
  // Never above 1:1, and as sharp as the screen needs (snapped up to a step of √2)
  const tiny = proxyFrameSize(320, 240, { displayScale: 3, budgetBytes: 256 * MIB, maxTextureSize: 8192, constrained: false });
  assert.deepEqual([tiny.width, tiny.height, tiny.scale], [320, 240, 1]);
  const zoomedOut = proxyFrameSize(2000, 1000, { displayScale: 0.3, budgetBytes: 256 * MIB, maxTextureSize: 8192, constrained: false });
  assert.equal(zoomedOut.width, Math.round(2000 * Math.SQRT2 ** -3)); // 0.3 → 0.354
  const sameStep = proxyFrameSize(2000, 1000, { displayScale: 0.32, budgetBytes: 256 * MIB, maxTextureSize: 8192, constrained: false });
  assert.equal(sameStep.width, zoomedOut.width, 'a small zoom keeps the cache');
  // The GPU's texture limit wins
  const capped = proxyFrameSize(8000, 8000, { displayScale: 1, budgetBytes: 1 << 40, maxTextureSize: 1024, constrained: false });
  assert.ok(capped.width <= 1024 && capped.height <= 1024);
});

test('cache bar runs and background pre-render order', () => {
  assert.deepEqual(frameRuns([5, 1, 2, 3, 8, 9, 2]), [{ start: 1, end: 3 }, { start: 5, end: 5 }, { start: 8, end: 9 }]);
  assert.deepEqual(frameRuns([]), []);
  const cached = new Set([3, 4]);
  // From the frame after the playhead, skipping cached frames, wrapping when looping
  assert.deepEqual(prerenderOrder(2, 0, 5, true, 10, (f) => cached.has(f)), [5, 0, 1, 2]);
  assert.deepEqual(prerenderOrder(2, 0, 5, false, 10, (f) => cached.has(f)), [5, 2]);
  assert.deepEqual(prerenderOrder(2, 0, 5, true, 2, (f) => cached.has(f)), [5, 0]);
  // Outside the playback range: start at its first frame
  assert.deepEqual(prerenderOrder(20, 10, 12, true, 5, () => false), [10, 11, 12]);
  assert.deepEqual(prerenderOrder(0, 0, 3, true, 5, () => true), []);
});

test('frame signature: the per-layer extra (pixel version) changes the key, without it nothing changes', () => {
  const list = [layer('g', { layerType: 'group' }), layer('c1', { parentId: 'g' }), layer('c2', { parentId: 'g', isVisible: false })];
  const base = frameSignature(list);
  assert.equal(base, 'g:1.000|c1:1.000|', 'hidden layers left out, legacy format unchanged');
  const versions = new Map([['g', 0], ['c1', 3]]);
  const keyed = () => frameSignature(list, (l) => String(versions.get(l.id) ?? 0));
  const before = keyed();
  assert.equal(before, 'g:1.000#0|c1:1.000#3|');
  versions.set('c1', 4); // a stroke on the shown cel
  assert.notEqual(keyed(), before);
  versions.set('c1', 3);
  assert.equal(keyed(), before);
  versions.set('c2', 9); // a hidden cel changed: same picture
  assert.equal(keyed(), before);
});

test('engine: personal switch is stored, cached frames are published only when they change', () => {
  withStorage((store) => {
    const engine = new AnimationEngine();
    assert.equal(engine.getRamProxyEnabled(), true, 'on by default');
    const seen: Array<readonly number[]> = [];
    engine.onCacheChange((frames) => seen.push(frames));
    engine.setCachedFrames([0, 1, 2]);
    engine.setCachedFrames([0, 1, 2]);
    assert.equal(seen.length, 1);
    assert.deepEqual(engine.getCachedFrames(), [0, 1, 2]);
    engine.setRamProxyEnabled(false);
    assert.equal(store.get(RAM_PROXY_STORE_KEY), '0');
    assert.deepEqual(engine.getCachedFrames(), [], 'off: the bar is empty');
    assert.equal(seen.length, 2);
    assert.equal(new AnimationEngine().getRamProxyEnabled(), false, 'remembered on this device');
    engine.setRamProxyEnabled(true);
    assert.equal(store.get(RAM_PROXY_STORE_KEY), '1');
    engine.destroy();
  });
});

test('LayerManager: the proxy picture replaces the layers only inside the screen draw', () => {
  const manager = new LayerManager({ render() {} } as unknown as Renderer, 640, 480);
  let stageChanges = 0;
  manager.onStageChange = () => stageChanges++;
  try {
    assert.equal(manager.presentPlaybackProxy(), null, 'nothing to show');
    assert.equal(manager.isPlaybackProxyShown(), false);
    const texture = Texture.WHITE;
    manager.setPlaybackProxy(texture);
    assert.equal(manager.isPlaybackProxyShown(), true);
    assert.ok(stageChanges > 0, 'asks for a redraw');
    const sprite = manager.rootContainer.children.find((c) => c.label === 'atelier-ram-proxy')!;
    assert.ok(sprite, 'lives in the root, right above the layers');
    assert.equal(manager.rootContainer.getChildIndex(sprite), manager.rootContainer.getChildIndex(manager.layersContainer) + 1);
    assert.equal(sprite.width, 640);
    assert.equal(sprite.height, 480);
    assert.equal(sprite.renderable, false, 'off outside the screen draw (exports, reads, navigator)');
    const restore = manager.presentPlaybackProxy();
    assert.ok(restore);
    assert.equal(sprite.renderable, true);
    assert.equal(manager.layersContainer.renderable, false, 'layers skipped for this draw');
    assert.equal(manager.backgroundGraphic.renderable, false, 'the proxy carries the paper colour');
    restore!();
    assert.equal(sprite.renderable, false);
    assert.equal(manager.layersContainer.renderable, true);
    assert.equal(manager.backgroundGraphic.renderable, true);
    // Freeing the texture on screen hides it first
    manager.releasePlaybackProxyTexture(texture);
    assert.equal(manager.isPlaybackProxyShown(), false);
    assert.equal(manager.presentPlaybackProxy(), null);
    manager.setPlaybackProxy(texture);
    manager.setPlaybackProxy(null);
    assert.equal(manager.isPlaybackProxyShown(), false);
    // The context key follows the paper colour
    const key = manager.getPlaybackProxyContextKey();
    manager.updateBackground('#ff0000');
    assert.notEqual(manager.getPlaybackProxyContextKey(), key);
  } finally {
    manager.destroy();
  }
});

test('four languages: switch, tooltip, count and help topic', () => {
  for (const t of [zhTW, zhCN, enUS, jaJP]) {
    assert.ok(t.animation.ramProxy.trim());
    assert.ok(t.animation.ramProxyTooltip.trim());
    assert.ok(t.animation.ramProxyCached.includes('{count}'));
    const h = t.animPro.ramProxyHelp;
    for (const s of [h.title, h.summary, h.use, h.idle, h.memory]) assert.ok(s.trim());
    const topic = getHelpTopics(t).find((x) => x.id === 'anim-ram-proxy');
    assert.ok(topic, 'listed in the help centre');
    assert.equal(topic!.category, 'anim');
    assert.equal(topic!.steps?.length, 3);
  }
});
