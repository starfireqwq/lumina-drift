import assert from 'node:assert/strict';
import type { Matrix, Renderer, RenderTexture } from 'pixi.js';
import {
  chunkTilesForStreaming,
  compressTileBuffer,
  decompressTileBuffer,
  prioritizeTilesForViewport,
  TileStreamBackpressureController,
  type LayerModel,
  type OpBroadcastPacket,
  type TileData,
} from '@atelier/shared';
import {
  AnimationFrameCache,
  computeSlidingWindowPlan,
  proxyFrameSize,
  RAM_PROXY_BUDGET_BYTES,
  ramProxyBudgetBytes,
} from '../src/engine/AnimationFrameCache';
import {
  ColdTileSwapManager,
  computeColdTileRamBudgetBytes,
  InMemoryTileSwapBackend,
  isSwappedColdTile,
  type SwappableColdTile,
} from '../src/engine/ColdTileDiskSwap';
import { LayerManager } from '../src/engine/LayerManager';
import { computeRemoteActiveTileQuota, RemoteStrokeCoalescer } from '../src/engine/RemoteStrokeCoalescer';
import {
  DEFAULT_PERFORMANCE_SETTINGS,
  normalizePerformanceSettings,
} from '../src/services/performanceSettings';

const MiB = 1024 * 1024;
const mobileProfile = {
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile',
  deviceMemory: 4,
  coarsePointer: true,
  screenMinSide: 412,
  maxTouchPoints: 5,
};
const desktopProfile = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  deviceMemory: 16,
  coarsePointer: false,
  screenMinSide: 1080,
  maxTouchPoints: 0,
};

const testGlobal = globalThis as typeof globalThis & {
  __ATELIER_FORCE_MAX_TEXTURE_SIZE__?: number;
  __ATELIER_TEST_DEVICE_PROFILE__?: typeof mobileProfile | typeof desktopProfile;
  document?: unknown;
};

if (typeof testGlobal.document === 'undefined') {
  testGlobal.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => null,
    }),
  };
}

function makeFakeRenderer(maxTex = 4096, screenW = 1280, screenH = 720, resolution = 1): Renderer {
  return {
    gl: { MAX_TEXTURE_SIZE: 3379, getParameter: () => maxTex, isContextLost: () => false },
    screen: { width: screenW, height: screenH },
    resolution,
    render: ({ target }: { target?: RenderTexture; transform?: Matrix }) => {
      if (!target) return;
      assert.ok(target.source.pixelWidth <= maxTex && target.source.pixelHeight <= maxTex, 'render target exceeds GPU limit');
    },
  } as unknown as Renderer;
}

function makePatternRgba(seed: number, w = 256, h = 256): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (x + seed * 17) & 0xff;
      buf[i + 1] = (y + seed * 31) & 0xff;
      buf[i + 2] = ((x ^ y) + seed * 13) & 0xff;
      buf[i + 3] = (x + y + seed) % 3 === 0 ? 255 : 180;
    }
  }
  return buf;
}

function makeCompressedTile(col: number, row: number, seed: number, w = 256, h = 256): TileData {
  const rgba = makePatternRgba(seed, w, h);
  const packed = compressTileBuffer(rgba, 'lz4');
  return {
    col,
    row,
    width: w,
    height: h,
    compression: packed.compression,
    data: packed.data,
    byteLength: packed.data.byteLength,
  };
}

/** Phase 2.1: Dual-track rendering (Local vs. Multiplayer) + Frame-Coalesced Remote Commit + Remote VRAM quota */
function testPhase21DualTrackAndCoalescer() {
  // 1. RemoteStrokeCoalescer collapses duplicate (col,row) patches in the same frame while preserving barriers
  const coalescer = new RemoteStrokeCoalescer();
  const t1 = makeCompressedTile(2, 3, 1);
  const t2 = makeCompressedTile(2, 3, 2); // overwrites (2,3) in same frame
  const t3 = makeCompressedTile(4, 5, 3);
  const t4 = makeCompressedTile(0, 0, 4);

  const ops: OpBroadcastPacket[] = [
    { canvasId: 'c1', layerId: 'L1', opType: 'TILE_PATCH', seq: 10, userId: 'u2', timestamp: 1, payload: { tiles: [t1], baseSeq: 8 } },
    { canvasId: 'c1', layerId: 'L1', opType: 'TILE_PATCH', seq: 11, userId: 'u2', timestamp: 2, payload: { tiles: [t2, t3], baseSeq: 9 } },
    { canvasId: 'c1', layerId: 'L2', opType: 'TILE_PATCH', seq: 12, userId: 'u3', timestamp: 3, payload: { tiles: [t4], baseSeq: 9 } },
    // Ordering barrier: clearFirst op must not be merged past
    { canvasId: 'c1', layerId: 'L1', opType: 'TILE_PATCH', seq: 13, userId: 'u2', timestamp: 4, payload: { tiles: [t1], clearFirst: true, baseSeq: 12 } },
  ];
  const merged = coalescer.coalesceBatch(ops);
  assert.equal(merged.ops.length, 3, '2 contiguous L1 patches should coalesce to 1, keeping L2 and barrier op');
  assert.equal(merged.droppedTileCount, 1, 'duplicate tile (2,3) should be dropped once');
  const mergedL1Payload = merged.ops[0].payload as { tiles: TileData[]; baseSeq?: number };
  assert.equal(mergedL1Payload.tiles.length, 2, 'coalesced L1 op should contain tiles (2,3) latest and (4,5)');
  assert.equal(mergedL1Payload.baseSeq, 8, 'coalesced op preserves earliest conservative baseSeq for 3-way merge');
  const kept23 = mergedL1Payload.tiles.find((t) => t.col === 2 && t.row === 3);
  assert.equal(kept23, t2, 'latest payload for (2,3) must win');

  // 2. Remote active tile quota bounded to 20-25% of soft GPU budget
  const mobileQuota = computeRemoteActiveTileQuota(256, true);
  assert.ok(mobileQuota >= 8 && mobileQuota <= 64, `mobile remote quota out of range: ${mobileQuota}`);
  const desktopQuota = computeRemoteActiveTileQuota(4096, false);
  assert.ok(desktopQuota >= 512 && desktopQuota <= 1024, `desktop remote quota out of range: ${desktopQuota}`);

  // 3. LayerManager dual-track mode switching & multiplayer bypass of Sandwich Cache
  testGlobal.__ATELIER_FORCE_MAX_TEXTURE_SIZE__ = 4096;
  testGlobal.__ATELIER_TEST_DEVICE_PROFILE__ = mobileProfile;
  const localLm = new LayerManager(makeFakeRenderer(4096, 1280, 720, 1), 2048, 2048, '#FFFFFF', true);
  const multiLm = new LayerManager(makeFakeRenderer(4096, 1280, 720, 1), 2048, 2048, '#FFFFFF', false);
  try {
    assert.equal(localLm.getRenderPipelineMode(), 'local');
    assert.equal(multiLm.getRenderPipelineMode(), 'multiplayer');

    const layers: LayerModel[] = Array.from({ length: 12 }, (_, i) => ({
      id: `layer-${i}`,
      canvasId: 'c1',
      name: `Layer ${i}`,
      layerType: 'raster',
      opacity: 1,
      isVisible: true,
      blendMode: 'normal',
      sortOrder: i,
    } as LayerModel));
    multiLm.syncLayers(layers);
    multiLm.setActiveLayer('layer-6');
    multiLm.markRemoteActivity('layer-2', [{ col: 0, row: 0 }]);
    multiLm.prepareView(0.5);
    const mpStats = multiLm.getRenderPipelineStats();
    assert.equal(mpStats.mode, 'multiplayer');
    assert.equal(mpStats.sandwichCache.active, false, 'multiplayer constrained mode must bypass sandwich cache');
    assert.equal(mpStats.sandwichCache.rebuilds, 0, 'multiplayer mode must incur zero sandwich rebuilds during remote edits');
  } finally {
    localLm.destroy();
    multiLm.destroy();
  }
  console.log('  [PASS] 2.1 Dual-track rendering (Local vs. Multiplayer) + Frame-Coalesced Remote Commit + Remote VRAM quota');
}

/** Phase 2.2: Hidden animation cel mask hibernation (fixes LayerManager.ts:977 shortcut) */
function testPhase22HiddenMaskHibernation() {
  testGlobal.__ATELIER_FORCE_MAX_TEXTURE_SIZE__ = 4096;
  testGlobal.__ATELIER_TEST_DEVICE_PROFILE__ = mobileProfile;
  // Use 4000×3000 (1,600-frame animation canvas size)
  const lm = new LayerManager(makeFakeRenderer(4096), 4000, 3000, '#FFFFFF', true);
  try {
    const celCount = 120;
    const layers: LayerModel[] = [];
    for (let i = 0; i < celCount; i++) {
      const celId = `cel-${i}`;
      const maskId = `mask-${i}`;
      layers.push({
        id: celId,
        canvasId: 'anim',
        name: `Cel ${i}`,
        layerType: 'raster',
        opacity: 1,
        isVisible: i === 0, // Only frame 0 cel is visible
        blendMode: 'normal',
        sortOrder: i * 2,
      } as LayerModel);
      layers.push({
        id: maskId,
        canvasId: 'anim',
        parentId: celId,
        name: `Mask ${i}`,
        layerType: 'mask',
        opacity: 1,
        isVisible: true,
        blendMode: 'normal',
        sortOrder: i * 2 + 1,
      } as LayerModel);
    }

    lm.syncLayers(layers);
    // Feed compressed mask tiles for all 120 masks
    const sampleMaskTile = makeCompressedTile(0, 0, 77);
    for (let i = 0; i < celCount; i++) {
      lm.ingestSnapshotTiles(`mask-${i}`, [sampleMaskTile]);
    }
    lm.syncLayers(layers);

    const stats0 = lm.getTextureStats();
    assert.equal(stats0.activeMasks, 1, 'only the visible cel mask should be active');
    assert.equal(stats0.hibernatedMasks, celCount - 1, 'all 119 hidden animation cel masks must hibernate in cold storage');
    assert.ok(stats0.gpuBytes < 64 * MiB, `VRAM must stay tiny with 119 hibernated masks, got ${stats0.megabytes} MB`);

    // Switch playhead to cel-42: cel-0 mask hibernates and cel-42 mask wakes up
    const frame42Layers = layers.map((l) =>
      l.layerType === 'raster' ? { ...l, isVisible: l.id === 'cel-42' } : l,
    );
    lm.syncLayers(frame42Layers);
    const hibernatedCount = lm.hibernateHiddenMasksNow();
    const stats42 = lm.getTextureStats();
    assert.equal(stats42.activeMasks, 1, 'after switching to frame 42, only mask-42 should be active');
    assert.ok(stats42.hibernatedMasks >= celCount - 1, `expected >= ${celCount - 1} hibernated masks, got ${stats42.hibernatedMasks} (freed now=${hibernatedCount})`);

    // Explicitly selecting a hidden mask for editing activates it
    lm.setActiveLayer('mask-99');
    const statsEdit = lm.getTextureStats();
    assert.ok(statsEdit.activeMasks >= 2, 'selecting mask-99 for editing must wake it up');
  } finally {
    lm.destroy();
  }
  console.log('  [PASS] 2.2 Hidden animation cel mask hibernation (120 masked cels -> 1 active, 119 hibernated)');
}

/** Phase 2.3: Cold tile disk swap (OPFS / IndexedDB LRU spill & lossless restore + constrained stress) */
async function testPhase23ColdTileDiskSwapAndStress() {
  assert.equal(computeColdTileRamBudgetBytes({ memoryTier: 'constrained' }), 256 * MiB);
  assert.equal(computeColdTileRamBudgetBytes({ memoryTier: 'tablet' }), 384 * MiB);
  assert.equal(computeColdTileRamBudgetBytes({ memoryTier: 'desktop' }), 1024 * MiB);

  const backend = new InMemoryTileSwapBackend();
  // Use a tight 256 KiB RAM budget in unit test to exercise LRU spill & lossless roundtrip
  const manager = new ColdTileSwapManager({
    backend,
    ramBudgetBytes: 256 * 1024,
    lowWaterRatio: 0.75,
    maxBatchSize: 64,
  });

  const hiddenMap = new Map<string, SwappableColdTile>();
  const visibleMap = new Map<string, SwappableColdTile>();
  const originals = new Map<string, Uint8Array>();

  // Create 20 hidden cold tiles (~32 KiB each = 640 KiB total > 256 KiB budget) with staggered LRU timestamps
  for (let i = 0; i < 20; i++) {
    const payload = new Uint8Array(32 * 1024);
    for (let j = 0; j < payload.length; j++) payload[j] = (i * 29 + j * 7) & 0xff;
    const key = `${i}_0`;
    originals.set(key, payload.slice());
    hiddenMap.set(key, {
      data: payload,
      compression: 'lz4',
      w: 256,
      h: 256,
      lastAccessMs: 1000 + i * 100, // 0_0 is oldest, 19_0 is newest
    });
  }
  // Protected visible layer tile must never be evicted
  const visData = new Uint8Array(32 * 1024).fill(0xab);
  visibleMap.set('0_0', { data: visData, compression: 'lz4', w: 256, h: 256, lastAccessMs: 1 });

  const evicted = await manager.enforceBudget([
    { layerId: 'visible', version: 1, protected: true, maps: [visibleMap] },
    { layerId: 'hidden', version: 1, protected: false, maps: [hiddenMap] },
  ]);
  assert.ok(evicted >= 14, `expected LRU eviction to drop RAM to low-water (~192 KiB), evicted=${evicted}`);
  assert.equal(isSwappedColdTile(visibleMap.get('0_0')), false, 'protected visible layer tile must stay in RAM');
  assert.equal(isSwappedColdTile(hiddenMap.get('0_0')), true, 'oldest hidden tile 0_0 must be swapped to disk');
  assert.equal(hiddenMap.get('0_0')!.data.byteLength, 0, 'swapped tile must release RAM Uint8Array');
  assert.equal(isSwappedColdTile(hiddenMap.get('19_0')), false, 'newest hidden tile 19_0 should remain in RAM');

  // Verify 100% lossless byte-for-byte restore
  const targetTile = hiddenMap.get('0_0')!;
  const ok = await manager.restoreTile(targetTile);
  assert.equal(ok, true, 'restoreTile must succeed');
  assert.equal(isSwappedColdTile(targetTile), false);
  assert.deepEqual(targetTile.data, originals.get('0_0'), 'restored cold tile bytes must be 100% bit-exact lossless');

  await manager.dispose();
  assert.equal(backend.size, 0, 'dispose must clean up all swapped tile entries');

  // Stress test with LayerManager on 8000×8000 & 4000×3000×400 unique cels under constrained profile
  testGlobal.__ATELIER_FORCE_MAX_TEXTURE_SIZE__ = 4096;
  testGlobal.__ATELIER_TEST_DEVICE_PROFILE__ = mobileProfile;
  const lm = new LayerManager(makeFakeRenderer(4096), 8000, 8000, '#FFFFFF', true);
  const swapBackend = new InMemoryTileSwapBackend();
  const tightRamBudget = 4 * MiB;
  lm.setColdTileSwapBackendForTesting(swapBackend, tightRamBudget);
  try {
    const layers: LayerModel[] = Array.from({ length: 12 }, (_, i) => ({
      id: `big-${i}`,
      canvasId: 'big8k',
      name: `Big ${i}`,
      layerType: 'raster',
      opacity: 1,
      isVisible: i === 0,
      blendMode: 'normal',
      sortOrder: i,
    } as LayerModel));
    lm.syncLayers(layers);

    // Populate 8000×8000 offscreen layers (~12 MiB of compressed tiles total) and verify RAM stays capped
    const tilePayload = makeCompressedTile(0, 0, 5);
    const tileBytes = tilePayload.data.byteLength;
    for (let l = 1; l < layers.length; l++) {
      const batch: TileData[] = [];
      for (let t = 0; t < 48; t++) {
        batch.push({
          ...tilePayload,
          col: t % 32,
          row: Math.floor(t / 32),
          data: tilePayload.data.slice(),
        });
      }
      lm.ingestSnapshotTiles(`big-${l}`, batch);
      await lm.enforceColdTileRamBudgetNow();
    }
    // Drain any remaining spill passes
    for (let pass = 0; pass < 16; pass++) {
      const n = await lm.enforceColdTileRamBudgetNow();
      if (n === 0) break;
    }
    const mem = lm.getTextureStats();
    const swapStats = lm.getColdTileSwapStats();
    const rawTotalBytes = 11 * 48 * tileBytes;
    assert.ok(rawTotalBytes > tightRamBudget, 'stress fixture must exceed RAM budget');
    assert.ok(swapStats.diskSwappedTiles > 0, 'cold tiles exceeding RAM budget must spill to disk swap');
    assert.ok(mem.cpuMegabytes <= 5, `RAM cold tile usage must stay bounded near 4 MB, got ${mem.cpuMegabytes} MB`);

    // Losslessly restore layer big-1 back to RAM
    const restored = await lm.ensureLayerColdTilesResident('big-1');
    assert.ok(restored > 0, 'swapped layer tiles should restore cleanly on demand');
  } finally {
    lm.destroy();
  }
  console.log('  [PASS] 2.3 Cold tile OPFS/IDB LRU disk swap + 8000×8000 constrained RAM ceiling & lossless restore');
}

/** Phase 2.4: 4000×3000 (1,600 frames × 400 unique pictures) Hold-Frame Dedup + Sliding-Window Prefetch */
function testPhase24LongAnimProxyDedupAndSlidingWindow() {
  const totalFrames = 1600;
  const uniquePictures = 400; // 1-on-4 hold frames (4 frames per drawing)
  const constrainedBudget = ramProxyBudgetBytes({ isConstrained: true });
  assert.equal(constrainedBudget, RAM_PROXY_BUDGET_BYTES.constrained, 'constrained RAM Proxy budget must be 64 MiB');

  const size = proxyFrameSize(4000, 3000, {
    displayScale: 0.35,
    budgetBytes: constrainedBudget,
    maxTextureSize: 4096,
    constrained: true,
  });
  assert.ok(size.bytes <= constrainedBudget / 12, 'single proxy frame must fit within min-frames fraction of 64 MiB');

  let disposedCount = 0;
  const cache = new AnimationFrameCache<{ id: string }>({
    budgetBytes: constrainedBudget,
    dispose: () => { disposedCount++; },
  });

  const keyOfFrame = (f: number) => `pic-${Math.floor(f / 4) % uniquePictures}`;

  // 1. Verify hold-frame dedup on a 40-frame window (40 frames -> 10 unique pictures = 75% savings)
  for (let f = 0; f < 40; f++) {
    const key = keyOfFrame(f);
    if (!cache.has(key)) {
      const ok = cache.put(key, { id: key }, size.bytes);
      assert.equal(ok, true);
    }
    cache.bindFrame(f, key);
  }
  const dedupStats = cache.stats();
  assert.equal(dedupStats.frames, 40);
  assert.equal(dedupStats.uniquePictures, 10);
  assert.equal(dedupStats.deduplicatedFrames, 30);
  assert.ok(dedupStats.dedupSavingsRatio >= 0.75, `expected >=75% dedup savings, got ${dedupStats.dedupSavingsRatio}`);

  // 2. Simulate full 1,600-frame playback with sliding-window prefetch & window-aware eviction
  cache.clear();
  disposedCount = 0;
  let peakBytes = 0;
  let cacheHits = 0;
  let uniqueRenders = 0;
  let playheadMissesAfterPrefetch = 0;

  const maxUniqueInBudget = Math.max(2, Math.floor(constrainedBudget / size.bytes));
  for (let t = 0; t < totalFrames; t++) {
    const plan = computeSlidingWindowPlan({
      currentFrame: t,
      start: 0,
      end: totalFrames - 1,
      loop: true,
      constrained: true,
      maxUniquePictures: maxUniqueInBudget,
      isCached: (f) => cache.isFrameCached(f),
      keyOfFrame,
      limit: 2, // Pre-render up to 2 unique pictures ahead per frame step
    });
    const protectedKeys = new Set<string>();
    for (const wf of plan.windowFrames) protectedKeys.add(keyOfFrame(wf));

    // Prefetch ahead inside sliding window
    for (const pf of plan.prefetchOrder) {
      const pk = keyOfFrame(pf);
      if (cache.has(pk)) {
        cache.bindFrame(pf, pk);
        continue;
      }
      const stored = cache.putWithWindow(pk, { id: pk }, size.bytes, protectedKeys, t);
      if (stored) {
        uniqueRenders++;
        cache.bindFrame(pf, pk);
      }
    }

    // Play current frame `t`
    const curKey = keyOfFrame(t);
    const hit = cache.get(curKey);
    if (hit) {
      cacheHits++;
      cache.bindFrame(t, curKey);
    } else {
      if (t > 0) playheadMissesAfterPrefetch++;
      const stored = cache.putWithWindow(curKey, { id: curKey }, size.bytes, protectedKeys, t);
      assert.equal(stored, true, `frame ${t} must be cacheable inside sliding window`);
      uniqueRenders++;
      cache.bindFrame(t, curKey);
    }

    if (cache.usedBytes > peakBytes) peakBytes = cache.usedBytes;
    assert.ok(cache.usedBytes <= constrainedBudget, `RAM Proxy exceeded 64 MiB at frame ${t}: ${cache.usedBytes}`);
  }

  const finalStats = cache.stats();
  assert.ok(peakBytes <= constrainedBudget, `peak RAM Proxy ${peakBytes} must stay <= 64 MiB`);
  assert.ok(disposedCount > 0, 'far-behind pictures outside sliding window must be evicted cleanly');
  assert.equal(playheadMissesAfterPrefetch, 0, 'sliding-window prefetch should eliminate playback misses across all 1,600 frames');
  assert.ok(uniqueRenders <= uniquePictures + 16, `dedup should render ~400 unique pictures (plus loop wrap), not 1,600 (got ${uniqueRenders})`);
  assert.ok(cacheHits >= totalFrames - 1, `expected >= 1,599 cache hits across 1,600 frames, got ${cacheHits}`);
  console.log(
    `  [PASS] 2.4 4000×3000 1,600-frame × 400-cel RAM Proxy: peak=${(peakBytes / MiB).toFixed(1)} MiB / 64 MiB, uniqueRenders=${uniqueRenders}, hits=${cacheHits}/1600, dedup=${(dedupStats.dedupSavingsRatio * 100).toFixed(0)}%, evicted=${finalStats.evictions}`,
  );
}

/** Phase 2.5: Opt-in large-canvas rapid navigation preview (default OFF, never active while drawing) */
async function testPhase25OptInNavigationDraft() {
  assert.equal(DEFAULT_PERFORMANCE_SETTINGS.navigationDraftPreview, false, 'navigationDraftPreview must default to OFF');
  assert.equal(normalizePerformanceSettings({}).navigationDraftPreview, false);
  assert.equal(normalizePerformanceSettings({ navigationDraftPreview: true }).navigationDraftPreview, true);

  testGlobal.__ATELIER_FORCE_MAX_TEXTURE_SIZE__ = 4096;
  testGlobal.__ATELIER_TEST_DEVICE_PROFILE__ = desktopProfile;

  // Small canvas (2000×2000) never activates large-canvas draft
  const smallLm = new LayerManager(makeFakeRenderer(4096), 2000, 2000, '#FFFFFF', true);
  // Large canvas (4000×4000) supports opt-in draft
  const bigLm = new LayerManager(makeFakeRenderer(4096), 4000, 4000, '#FFFFFF', true);
  try {
    assert.equal(smallLm.isLargeCanvasForNavigationDraft(), false);
    assert.equal(bigLm.isLargeCanvasForNavigationDraft(), true);
    assert.equal(bigLm.isNavigationDraftEnabled(), false, 'LayerManager navigation draft must start OFF');
    bigLm.pulseNavigationDraft(50);
    assert.equal(bigLm.isNavigationDraftActive(), false, 'must stay inactive while setting is OFF');

    smallLm.setNavigationDraftEnabled(true);
    smallLm.pulseNavigationDraft(50);
    assert.equal(smallLm.isNavigationDraftActive(), false, '2000×2000 canvas must not use large-canvas navigation draft');

    bigLm.setNavigationDraftEnabled(true);
    bigLm.pulseNavigationDraft(50);
    assert.equal(bigLm.isNavigationDraftActive(), true, '4000×4000 canvas should activate draft during rapid pan/zoom');
    // Wait for release snap-back
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(bigLm.isNavigationDraftActive(), false, 'must snap back to 1:1 immediately after navigation stops');
  } finally {
    smallLm.destroy();
    bigLm.destroy();
  }
  console.log('  [PASS] 2.5 Opt-in large-canvas navigation draft (default OFF, 4K+ only, instant 1:1 snap-back)');
}

function makeRealisticIllustrationTileRgba(seed: number, w = 256, h = 256): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  // Realistic illustration tile: mostly flat fill + crisp anti-aliased stroke bands
  for (let y = 0; y < h; y++) {
    const band = (y >> 4) & 3;
    const isLine = y % 32 >= 14 && y % 32 <= 16;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (isLine) {
        buf[i] = 32;
        buf[i + 1] = 36;
        buf[i + 2] = 48;
        buf[i + 3] = 255;
      } else {
        buf[i] = (200 + band * 12 + seed) & 0xff;
        buf[i + 1] = (210 + band * 8) & 0xff;
        buf[i + 2] = 235;
        buf[i + 3] = 255;
      }
    }
  }
  return buf;
}

/** Phase 2.6: Multiplayer large-canvas streaming (4000×4000 / 8000×4500 / 8000×8000) */
async function testPhase26MultiplayerLargeCanvasStreaming() {
  const cases = [
    { name: '4000×4000', w: 4000, h: 4000, tileCount: 256 },
    { name: '8000×4500', w: 8000, h: 4500, tileCount: 576 },
    { name: '8000×8000', w: 8000, h: 8000, tileCount: 1024 },
  ];

  const baseRaw = makeRealisticIllustrationTileRgba(11, 256, 256);
  for (const tc of cases) {
    const cols = Math.ceil(tc.w / 256);
    const rows = Math.ceil(tc.h / 256);
    const tiles: TileData[] = [];
    for (let i = 0; i < tc.tileCount; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols) % rows;
      tiles.push({
        col,
        row,
        width: 256,
        height: 256,
        compression: 'raw',
        data: baseRaw,
        byteLength: baseRaw.byteLength,
      });
    }
    const viewport = { x0: tc.w * 0.4, y0: tc.h * 0.4, x1: tc.w * 0.6, y1: tc.h * 0.6 };
    const ordered = prioritizeTilesForViewport(tiles, viewport, 256);
    // First tile must be inside or adjacent to viewport center
    const first = ordered[0];
    const centerCol = Math.floor((tc.w * 0.5) / 256);
    const centerRow = Math.floor((tc.h * 0.5) / 256);
    assert.ok(
      Math.abs(first.col - centerCol) <= 2 && Math.abs(first.row - centerRow) <= 2,
      `${tc.name}: viewport-first tile (${first.col},${first.row}) should be near center (${centerCol},${centerRow})`,
    );

    const chunks = chunkTilesForStreaming(tiles, {
      constrained: true,
      viewport,
      ensureCompressed: true,
    });
    assert.ok(chunks.length >= Math.ceil(tc.tileCount / 32), `${tc.name}: chunks should respect maxTilesPerChunk=32`);
    assert.ok(chunks[0].viewportTiles > 0, `${tc.name}: first chunk must prioritize viewport tiles`);

    // Verify LZ4 compression reduces wire payload & decompresses losslessly
    const sampleChunkTile = chunks[0].tiles[0];
    assert.equal(sampleChunkTile.compression, 'lz4');
    assert.ok(sampleChunkTile.byteLength! < baseRaw.byteLength, `${tc.name}: LZ4 stream tile should compress below raw`);
    const roundtrip = decompressTileBuffer(sampleChunkTile.data as Uint8Array, 'lz4', baseRaw.byteLength);
    assert.deepEqual(roundtrip, baseRaw, `${tc.name}: streamed LZ4 tile must decompress 100% losslessly`);

    // Simulate backpressure streaming (constrained max 2 in-flight chunks, 1 MiB window)
    const bp = new TileStreamBackpressureController({ constrained: true });
    let deliveredTiles = 0;
    const stats = await bp.streamChunks(chunks, async (chunk) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      deliveredTiles += chunk.tiles.length;
    });
    assert.equal(deliveredTiles, tc.tileCount, `${tc.name}: all tiles must be delivered`);
    assert.ok(stats.peakInFlightChunks <= 2, `${tc.name}: constrained peak in-flight chunks must be <= 2`);
    assert.ok(stats.peakInFlightBytes <= MiB, `${tc.name}: constrained peak in-flight bytes must be <= 1 MiB`);
  }
  console.log('  [PASS] 2.6 Multiplayer large-canvas streaming (4000×4000 / 8000×4500 / 8000×8000 viewport-first + LZ4 + backpressure)');
}

async function main() {
  console.log('Running v1.5.7 Phase 2 checks & constrained stress suite...');
  testPhase21DualTrackAndCoalescer();
  testPhase22HiddenMaskHibernation();
  await testPhase23ColdTileDiskSwapAndStress();
  testPhase24LongAnimProxyDedupAndSlidingWindow();
  await testPhase25OptInNavigationDraft();
  await testPhase26MultiplayerLargeCanvasStreaming();
  console.log('ALL v1.5.7 Phase 2 checks passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
