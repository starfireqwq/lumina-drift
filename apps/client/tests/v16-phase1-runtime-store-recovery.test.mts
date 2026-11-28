import test from 'node:test';
import assert from 'node:assert/strict';
import { Container, Sprite, Texture } from 'pixi.js';
import { WorkspaceRuntimeStore } from '../src/components/workspace/workspaceRuntimeStore';
import { LayerContextRecovery, type RecoverableLayerItem } from '../src/engine/LayerContextRecovery';

test('WorkspaceRuntimeStore isolates high-frequency slices with zero cross-slice notifications', () => {
  const store = new WorkspaceRuntimeStore();
  let frameNotifies = 0;
  let playingNotifies = 0;
  let cursorNotifies = 0;
  let saveNotifies = 0;
  let memoryNotifies = 0;

  const u1 = store.subscribeAnimFrame(() => { frameNotifies++; });
  const u2 = store.subscribeAnimPlaying(() => { playingNotifies++; });
  const u3 = store.subscribeCursorTelemetry(() => { cursorNotifies++; });
  const u4 = store.subscribeSaveProgress(() => { saveNotifies++; });
  const u5 = store.subscribeMemoryStats(() => { memoryNotifies++; });

  store.setAnimFrame(12);
  store.setAnimFrame(12); // duplicate no-op
  assert.equal(store.getAnimFrame(), 12);
  assert.equal(frameNotifies, 1);
  assert.equal(playingNotifies, 0);
  assert.equal(cursorNotifies, 0);
  assert.equal(saveNotifies, 0);
  assert.equal(memoryNotifies, 0);

  store.setAnimPlaying(true);
  assert.equal(store.getAnimPlaying(), true);
  assert.equal(playingNotifies, 1);
  assert.equal(frameNotifies, 1);

  store.setCursorTelemetry({ x: 320, y: 480, pressure: 0.75, visible: true });
  store.setCursorTelemetry({ x: 320, y: 480, pressure: 0.75, visible: true }); // duplicate no-op
  assert.equal(cursorNotifies, 1);
  assert.equal(store.getCursorTelemetry().x, 320);
  assert.equal(frameNotifies, 1);

  store.setSaveProgress({ active: true, stage: 'zip', done: 40, total: 100, percent: 40, label: 'Saving 40%' });
  assert.equal(saveNotifies, 1);
  assert.equal(store.getSaveProgress().percent, 40);
  assert.equal(cursorNotifies, 1);

  store.setMemoryStats({ undoBytes: 42 * 1024 * 1024, undoSteps: 9 });
  assert.equal(memoryNotifies, 1);
  assert.equal(store.getMemoryStats().undoSteps, 9);
  assert.equal(saveNotifies, 1);

  u1(); u2(); u3(); u4(); u5();
});

test('LayerContextRecovery captures cached tiles, flags dirty GPU layers, and safely releases broken filters', () => {
  const recovery = new LayerContextRecovery();
  const fakeRenderer = { gl: { isContextLost: () => false } } as any;
  assert.equal(recovery.isContextLost(fakeRenderer), false);

  let destroyedFilters = 0;
  const makeItem = (opts: { clean?: boolean; uncachedGpu?: boolean }): RecoverableLayerItem => {
    const cleanCache = new Map();
    if (opts.clean) {
      cleanCache.set('1_2', { data: new Uint8Array([1, 2, 3, 4]), compression: 'lz4' as const, w: 256, h: 256 });
    }
    const gpu = opts.uncachedGpu ? new Map([['0_0', {}]]) : null;
    return {
      display: new Container(),
      sprite: new Sprite(Texture.EMPTY),
      rt: null,
      pp: null,
      gpu,
      cpu: null,
      coldTiles: new Map(),
      cleanCache,
      bak: null,
      bakClean: null,
      layerColorFilter: { destroy() { destroyedFilters++; } },
      layerEffectsFilter: { destroy() { throw new Error('lost context filter error'); } },
      blendFilter: null,
      screentoneFilter: null,
      onionFilter: null,
      adjust: null,
    };
  };

  const cleanLayer = makeItem({ clean: true, uncachedGpu: false });
  const dirtyLayer = makeItem({ clean: false, uncachedGpu: true });
  const preview = makeItem({ clean: false, uncachedGpu: true });
  const layersMap = new Map<string, RecoverableLayerItem>([
    ['clean-layer', cleanLayer],
    ['dirty-layer', dirtyLayer],
  ]);

  let stopped = false;
  let stackReleased = false;
  let mipsLost = false;
  let atlasLost = false;

  const snapshot = recovery.captureAndRelease(layersMap, preview, {
    stopBackgroundWork: () => { stopped = true; },
    releaseStackCache: () => { stackReleased = true; },
    onMipsLost: () => { mipsLost = true; },
    onAtlasLost: () => { atlasLost = true; },
  });

  assert.equal(recovery.lost, true);
  assert.equal(recovery.isContextLost(fakeRenderer), true);
  assert.equal(stopped, true);
  assert.equal(stackReleased, true);
  assert.equal(mipsLost, true);
  assert.equal(atlasLost, true);
  assert.equal(destroyedFilters, 3);
  assert.equal(snapshot.tilesByLayer.get('clean-layer')?.length, 1);
  assert.equal(snapshot.dirtyLayerIds.has('clean-layer'), false);
  assert.equal(snapshot.dirtyLayerIds.has('dirty-layer'), true);
  assert.equal(cleanLayer.gpu, null);
  assert.equal(dirtyLayer.gpu, null);
  assert.equal(preview.gpu, null);
});
