import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import type { CanvasModel, LayerModel } from '@atelier/shared';
import {
  applyPresetToImageOptions,
  BUILTIN_EXPORT_PRESETS,
  deleteExportPreset,
  EXPORT_PRESETS_STORAGE_KEY,
  listAllExportPresets,
  loadUserExportPresets,
  sanitizeExportPreset,
  saveUserExportPresets,
  upsertExportPreset,
  type StorageLike,
} from '../src/engine/exportPresets';
import {
  buildBatchExportFilePlan,
  collectLayerSubtreeItems,
  formatBatchExportFilename,
  listBatchTopGroups,
  resolveBatchFormat,
  runBatchExport,
  shouldStoreUncompressedInZip,
} from '../src/engine/batchExport';
import { DEFAULT_EXPORT_PROTECTION } from '../src/engine/exportWatermark';
import {
  SandwichCacheController,
  sortOffscreenEvictionCandidates,
} from '../src/engine/layerManager/SandwichCacheController';
import { AnimationCelController } from '../src/engine/layerManager/AnimationCelController';
import { evaluateWorkspaceInputBlocked } from '../src/components/workspace/useWorkspaceBusyLockGuard';
import { InMemoryTileSwapBackend } from '../src/engine/ColdTileDiskSwap';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeLayer(overrides: Partial<LayerModel> & { id: string; name: string }): LayerModel {
  return {
    id: overrides.id,
    canvasId: overrides.canvasId ?? 'canvas_1',
    parentId: overrides.parentId ?? null,
    ownerId: overrides.ownerId ?? 'user_1',
    name: overrides.name,
    layerType: overrides.layerType ?? 'raster',
    blendMode: overrides.blendMode ?? 'normal',
    opacity: overrides.opacity ?? 1,
    isVisible: overrides.isVisible ?? true,
    isLocked: overrides.isLocked ?? false,
    alphaLocked: overrides.alphaLocked ?? false,
    clipToBelow: overrides.clipToBelow ?? false,
    sortOrder: overrides.sortOrder ?? 0,
    aclMode: overrides.aclMode ?? 'owner_only',
    isPublic: overrides.isPublic ?? true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeCanvas(overrides: Partial<CanvasModel> & { id: string; title: string }): CanvasModel {
  return {
    id: overrides.id,
    title: overrides.title,
    width: overrides.width ?? 1200,
    height: overrides.height ?? 900,
    dpi: overrides.dpi ?? 300,
    unit: overrides.unit ?? 'px',
    bgColor: overrides.bgColor ?? '#FFFFFF',
    ownerId: overrides.ownerId ?? 'user_1',
    accessMode: 'invite',
    latestSeq: 1,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as CanvasModel;
}

async function run() {
  console.log('--- Running v1.5.7 Phase 4 Verification Checks (Export Presets, Batch Export & Refactor Boundaries) ---');

  // =========================================================================
  // 1. Export Presets CRUD & Persistence
  // =========================================================================
  const storage = createMemoryStorage();
  assert.ok(BUILTIN_EXPORT_PRESETS.length >= 4, 'Expected built-in CSP export presets');
  assert.equal(loadUserExportPresets(storage).length, 0);

  const customProtection = {
    ...DEFAULT_EXPORT_PROTECTION,
    noise: 'medium' as const,
    watermark: {
      ...DEFAULT_EXPORT_PROTECTION.watermark,
      mode: 'text' as const,
      text: '© Lumina Studio',
      opacity: 0.45,
    },
  };

  const created1 = upsertExportPreset(
    [],
    {
      name: '  SNS Publish 300PPI  ',
      format: 'webp',
      imageOpts: {
        resizeMode: 'dimensions',
        scalePercent: 100,
        widthValue: 2000,
        heightValue: 1500,
        unit: 'px',
        lockAspect: true,
        dpi: 300,
        resample: 'smooth',
        quality: 88,
        transparent: true,
      },
      bakePaper: false,
      iccChoice: 'srgb',
      protection: customProtection,
    },
    1000,
  );
  assert.equal(created1.saved.name, 'SNS Publish 300PPI');
  assert.equal(created1.saved.format, 'webp');
  assert.equal(created1.saved.imageOpts.dpi, 300);
  assert.equal(created1.saved.imageOpts.quality, 88);
  assert.equal(created1.saved.imageOpts.transparent, true);
  assert.equal(created1.saved.protection.noise, 'medium');
  assert.equal(created1.saved.protection.watermark.text, '© Lumina Studio');

  saveUserExportPresets(created1.presets, storage);
  assert.ok(storage.store.has(EXPORT_PRESETS_STORAGE_KEY), 'Preset should persist into storage');

  const reloaded = loadUserExportPresets(storage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, created1.saved.id);
  assert.equal(reloaded[0].protection.watermark.text, '© Lumina Studio');

  // Case-insensitive update preserves id and createdAt
  const updated = upsertExportPreset(
    reloaded,
    {
      name: 'sns publish 300ppi',
      format: 'merged_png',
      imageOpts: { ...reloaded[0].imageOpts, resizeMode: 'scale', scalePercent: 50, dpi: 150 },
      bakePaper: true,
      iccChoice: 'none',
      protection: customProtection,
    },
    2500,
  );
  assert.equal(updated.presets.length, 1);
  assert.equal(updated.saved.id, created1.saved.id);
  assert.equal(updated.saved.createdAt, 1000);
  assert.equal(updated.saved.updatedAt, 2500);
  assert.equal(updated.saved.format, 'merged_png');
  assert.equal(updated.saved.imageOpts.scalePercent, 50);

  saveUserExportPresets(updated.presets, storage);
  const all = listAllExportPresets(storage);
  assert.equal(all.length, BUILTIN_EXPORT_PRESETS.length + 1);

  // Applying a scale preset updates width/height to the target canvas
  const appliedScale = applyPresetToImageOptions(updated.saved, 4000, 3000, 350, true);
  assert.equal(appliedScale.resizeMode, 'scale');
  assert.equal(appliedScale.scalePercent, 50);
  assert.equal(appliedScale.widthValue, 4000);
  assert.equal(appliedScale.heightValue, 3000);
  assert.equal(appliedScale.dpi, 150);
  assert.equal(appliedScale.showPreview, true);

  // Delete user preset, built-ins remain untouched
  const afterDelete = saveUserExportPresets(deleteExportPreset(updated.presets, updated.saved.id), storage);
  assert.equal(afterDelete.length, 0);
  assert.equal(listAllExportPresets(storage).length, BUILTIN_EXPORT_PRESETS.length);

  // Corrupt storage resilience
  storage.setItem(EXPORT_PRESETS_STORAGE_KEY, '{corrupt json');
  assert.deepEqual(loadUserExportPresets(storage), []);
  assert.equal(sanitizeExportPreset({ id: '', name: 'bad' }), null);
  console.log('✓ Export presets CRUD, persistence, apply & corruption guards verified');

  // =========================================================================
  // 2. Batch Export Naming, Top-Level Groups & ZIP Execution Performance
  // =========================================================================
  const fname = formatBatchExportFilename({
    template: '{index}_{canvas}_{group}_{preset}_{date}',
    canvasTitle: 'Hero: Ep/01*',
    groupName: 'BG / Sky?',
    index: 3,
    presetName: 'Web PNG',
    ext: 'png',
    dateStamp: '20261202',
  });
  assert.equal(fname, '03_Hero_Ep_01_BG_Sky_Web_PNG_20261202.png');

  const plan = buildBatchExportFilePlan(
    [
      { id: 'c1', canvasId: 'c1', canvasTitle: 'Same Name' },
      { id: 'c2', canvasId: 'c2', canvasTitle: 'Same Name' },
      { id: 'c3', canvasId: 'c3', canvasTitle: 'Same Name' },
    ],
    { template: '{canvas}', format: 'merged_png', dateStamp: '20261202' },
  );
  assert.deepEqual(
    plan.map((p) => p.filename),
    ['Same_Name.png', 'Same_Name_2.png', 'Same_Name_3.png'],
  );

  // Format fallback & zip compression strategy
  assert.equal(resolveBatchFormat('lumina'), 'merged_png');
  assert.equal(shouldStoreUncompressedInZip('merged_png'), true);
  assert.equal(shouldStoreUncompressedInZip('webp'), true);
  assert.equal(shouldStoreUncompressedInZip('bmp'), false);

  // Top-level group listing & subtree collection (including hidden group forced visible + masks)
  const layers: LayerModel[] = [
    makeLayer({ id: 'g_bg', name: 'Background', layerType: 'group', sortOrder: 1, isVisible: false }),
    makeLayer({ id: 'l_sky', name: 'Sky', layerType: 'raster', parentId: 'g_bg', sortOrder: 2 }),
    makeLayer({ id: 'm_sky', name: 'Sky Mask', layerType: 'mask', parentId: 'l_sky', sortOrder: 3 }),
    makeLayer({ id: 'g_char', name: 'Character', layerType: 'folder', sortOrder: 10, isVisible: true }),
    makeLayer({ id: 'l_line', name: 'Lineart', layerType: 'vector', parentId: 'g_char', sortOrder: 11 }),
    makeLayer({ id: 'l_solo', name: 'Overlay FX', layerType: 'raster', sortOrder: 20 }),
  ];
  const topGroups = listBatchTopGroups(layers);
  assert.deepEqual(
    topGroups.map((g) => [g.id, g.isFolder, g.childCount]),
    [
      ['l_solo', false, 0],
      ['g_char', true, 1],
      ['g_bg', true, 1],
    ],
  );

  const mockItems = layers.map((layer) => ({
    layer,
    canvas: { width: 100, height: 100 } as unknown as HTMLCanvasElement,
  }));
  const bgSubtree = collectLayerSubtreeItems(mockItems, 'g_bg');
  assert.deepEqual(
    bgSubtree.map((i) => i.layer.id),
    ['g_bg', 'l_sky', 'm_sky'],
  );
  assert.equal(bgSubtree[0].layer.isVisible, true, 'Selected hidden root group should render visibly');

  // Batch export run (20 items with 100KB payloads each -> verify fast STORE zip packaging & manifest)
  const twentyTargets = Array.from({ length: 20 }, (_, i) => ({
    id: `c_${i + 1}`,
    canvasId: `c_${i + 1}`,
    canvasTitle: `Cut_${i + 1}`,
  }));
  const payloadBytes = new Uint8Array(100 * 1024);
  for (let i = 0; i < payloadBytes.length; i += 257) payloadBytes[i] = (i * 31) & 0xff;
  const progressEvents: number[] = [];

  const t0 = performance.now();
  const batchRes = await runBatchExport({
    sourceMode: 'canvases',
    targets: twentyTargets,
    archiveBaseName: 'Episode01',
    config: {
      format: 'merged_png',
      imageOpts: BUILTIN_EXPORT_PRESETS[0].imageOpts,
      bakePaper: false,
      protection: DEFAULT_EXPORT_PROTECTION,
      presetName: 'Web PNG',
      namingTemplate: '{index}_{canvas}',
    },
    loadCanvasBundle: async (canvasId) => ({
      canvas: makeCanvas({ id: canvasId, title: canvasId, width: 1920, height: 1080 }),
      layers: [layers[5]],
      items: [{ layer: layers[5], canvas: { width: 0, height: 0 } as unknown as HTMLCanvasElement }],
    }),
    encodeItem: async ({ filename }) => ({
      blob: new Blob([payloadBytes], { type: 'image/png' }),
      width: 1920,
      height: 1080,
      dpi: 72,
      format: 'merged_png',
    }),
    onProgress: (p) => progressEvents.push(p.percent),
  });
  const batchMs = performance.now() - t0;

  assert.equal(batchRes.canceled, false);
  assert.ok(batchRes.zipBlob, 'Expected output zip blob');
  assert.equal(batchRes.entries.length, 20);
  assert.equal(progressEvents[0], 0);
  assert.equal(progressEvents[progressEvents.length - 1], 100);
  assert.ok(batchMs < 2000, `Batch ZIP packaging of 20×100KB should be fast, got ${batchMs.toFixed(1)}ms`);

  const parsedZip = await JSZip.loadAsync(await batchRes.zipBlob!.arrayBuffer());
  assert.ok(parsedZip.file('01_Cut_1.png'));
  assert.ok(parsedZip.file('20_Cut_20.png'));
  const manifestText = await parsedZip.file('batch_manifest.json')?.async('string');
  assert.ok(manifestText);
  const manifest = JSON.parse(manifestText!);
  assert.equal(manifest.count, 20);
  assert.equal(manifest.presetName, 'Web PNG');

  // AbortSignal cancellation test
  const abortCtrl = new AbortController();
  let encodedCount = 0;
  const cancelRes = await runBatchExport({
    sourceMode: 'canvases',
    targets: twentyTargets,
    archiveBaseName: 'CancelTest',
    config: {
      format: 'merged_png',
      imageOpts: BUILTIN_EXPORT_PRESETS[0].imageOpts,
      bakePaper: false,
      protection: DEFAULT_EXPORT_PROTECTION,
      namingTemplate: '{index}_{canvas}',
    },
    signal: abortCtrl.signal,
    loadCanvasBundle: async (canvasId) => ({
      canvas: makeCanvas({ id: canvasId, title: canvasId }),
      layers: [layers[5]],
      items: [{ layer: layers[5], canvas: { width: 0, height: 0 } as unknown as HTMLCanvasElement }],
    }),
    encodeItem: async () => {
      encodedCount += 1;
      if (encodedCount >= 2) abortCtrl.abort();
      return {
        blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }),
        width: 100,
        height: 100,
        dpi: 72,
        format: 'merged_png',
      };
    },
  });
  assert.equal(cancelRes.canceled, true);
  assert.equal(cancelRes.zipBlob, null);
  assert.ok(encodedCount <= 2, 'AbortSignal must stop batch export promptly');
  console.log(`✓ Batch export naming, top-level groups, ZIP manifest, cancellation & 20-item packaging (${batchMs.toFixed(1)}ms) verified`);

  // =========================================================================
  // 3. Phase 4.2 Core Refactor Module Boundaries
  // =========================================================================
  const swapBackend = new InMemoryTileSwapBackend();
  const sandwichCtrl = new SandwichCacheController({
    renderPipelineMode: 'local',
    remoteActiveTileQuota: 16,
    coldTileRamBudgetBytes: 1024 * 1024,
    coldTileSwapBackend: swapBackend,
  });
  assert.equal(sandwichCtrl.getRenderPipelineMode(), 'local');
  sandwichCtrl.setRenderPipelineMode('multiplayer');
  assert.equal(sandwichCtrl.getRenderPipelineMode(), 'multiplayer');
  sandwichCtrl.markRemoteActivity('layer_remote', undefined);
  assert.equal(sandwichCtrl.isLayerRemoteActive('layer_remote'), true);
  sandwichCtrl.pruneExpiredRemoteLayers(performance.now() + 20_000);
  assert.equal(sandwichCtrl.isLayerRemoteActive('layer_remote'), false);
  assert.equal(sandwichCtrl.isLargeCanvasForNavigationDraft(4000, 4000), true);
  assert.equal(sandwichCtrl.isLargeCanvasForNavigationDraft(2000, 2000), false);
  await sandwichCtrl.disposeSwap();

  // Verify LRU eviction sorting order (non-protected -> clean-first -> oldest-first)
  const ordered = sortOffscreenEvictionCandidates([
    { item: 'a', key: '1', tile: null, lastSeen: 100, clean: false, remoteProtected: false },
    { item: 'b', key: '2', tile: null, lastSeen: 50, clean: true, remoteProtected: true },
    { item: 'c', key: '3', tile: null, lastSeen: 200, clean: true, remoteProtected: false },
    { item: 'd', key: '4', tile: null, lastSeen: 80, clean: true, remoteProtected: false },
  ]);
  assert.deepEqual(
    ordered.map((c) => c.item),
    ['d', 'c', 'a', 'b'],
  );

  // Verify AnimationCelController proxy key & mask hibernation
  const animCel = new AnimationCelController();
  const proxyKey = animCel.buildPlaybackProxyContextKey({
    canvasWidth: 1920,
    canvasHeight: 1080,
    lastBgColor: '#FFFFFF',
    paperVisible: true,
    localLayerColors: { l1: { r: 255, g: 0, b: 0 } },
    layerEffectsPreviewIds: ['l2'],
  });
  assert.ok(proxyKey.includes('1920x1080:#FFFFFF:true'));
  assert.ok(proxyKey.includes('|fx:l2'));
  assert.equal(animCel.isPlaybackProxyShown(), false);

  let droppedGpu = 0;
  let rebuilt = 0;
  const mockMaskItem = {
    model: makeLayer({ id: 'mask_hidden', name: 'Hidden Mask', layerType: 'mask' }),
    rt: null,
    pp: null,
    ppClean: true,
    ppReleased: false,
    gpu: new Map([['0_0', {}]]),
    cpu: null as Map<string, any> | null,
    coldTiles: new Map(),
    cleanCache: new Map([['0_0', { data: new Uint8Array([1, 2, 3, 4]), compression: 'raw' as const, w: 1, h: 1 }]]),
    bak: null,
    version: 1,
    lastUsed: 10,
    sprite: {} as any,
  };
  const hibernatedCount = animCel.hibernateHiddenMasks({
    layers: [mockMaskItem],
    activeMaskIds: new Set<string>(),
    isPinned: () => false,
    keepWarm: () => false,
    dropGpuTiles: () => {
      droppedGpu += 1;
      mockMaskItem.gpu = null;
    },
    dropSparseMaskSample: () => {},
    rebuildDisplay: () => {
      rebuilt += 1;
    },
  });
  assert.equal(hibernatedCount, 1);
  assert.equal(droppedGpu, 1);
  assert.equal(rebuilt, 1);
  assert.equal(mockMaskItem.cpu?.size, 1);

  // Verify WorkspaceBusyLockGuard pure evaluator
  assert.equal(
    evaluateWorkspaceInputBlocked({ autoActionBusy: false, busyLocked: false, webglRecoveryCanvasId: null, activeCanvasId: 'c1' }),
    false,
  );
  assert.equal(
    evaluateWorkspaceInputBlocked({ autoActionBusy: false, busyLocked: true, webglRecoveryCanvasId: null, activeCanvasId: 'c1' }),
    true,
  );
  assert.equal(
    evaluateWorkspaceInputBlocked({ autoActionBusy: false, busyLocked: false, webglRecoveryCanvasId: 'c1', activeCanvasId: 'c1' }),
    true,
  );
  assert.equal(
    evaluateWorkspaceInputBlocked({ autoActionBusy: false, busyLocked: false, webglRecoveryCanvasId: 'c2', activeCanvasId: 'c1' }),
    false,
  );

  // Verify refactored module boundaries exist on disk
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '../../..');
  for (const rel of [
    'apps/client/src/engine/exportPresets.ts',
    'apps/client/src/engine/batchExport.ts',
    'apps/client/src/components/ExportPresetsBar.tsx',
    'apps/client/src/components/BatchExportPanel.tsx',
    'apps/client/src/engine/layerManager/SandwichCacheController.ts',
    'apps/client/src/engine/layerManager/AnimationCelController.ts',
    'apps/client/src/components/workspace/useWorkspaceBusyLockGuard.ts',
    'apps/client/src/components/workspace/useWorkspaceKeyboardShortcuts.ts',
    'apps/client/src/components/workspace/useWorkspaceProjectBridge.ts',
    'apps/server/src/realtime/room-access.ts',
    'apps/server/src/realtime/room-broadcast.ts',
  ]) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `Expected extracted module to exist: ${rel}`);
  }
  console.log('✓ Phase 4.2 refactored module boundaries & pure controller logic verified');
  console.log('--- ALL v1.5.7 PHASE 4 CHECKS PASSED SUCCESSFULLY! ---');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
