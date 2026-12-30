import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import test from 'node:test';
import ts from 'typescript';
import { buildSubdividedMeshGrid, type DeformAnimMeta, type LayerModel, type TileData } from '@atelier/shared';
import { celEntriesOf, trackLength } from '../src/engine/AnimationEngine';
import { bakeDeformFrames } from '../src/engine/deformBake';
import { storeDeformMesh } from '../src/engine/deformMeshAttachments';
import { LayerEditHistory } from '../src/engine/layerEditHistory';
import { ScopedUndoManager, type ScopedUndoOp } from '../src/engine/ScopedUndoManager';

// Run the workspace callbacks with a fake canvas boundary and the real bake and history engines.
async function loadDeformBake(deps: Record<string, unknown>) {
  const names = new Set(['recordLayerCreation', 'commitLayerMetaUndo', 'createBakedTrack', 'writeBakedCel', 'handleBakeDeformToCels']);
  const input = createReadStream(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url));
  const lines = createInterface({ input });
  const code: string[] = [];
  let collecting = false;
  try {
    for await (const line of lines) {
      const name = /^  const (\w+) = /.exec(line)?.[1];
      if (name && names.delete(name)) collecting = true;
      if (!collecting) continue;
      code.push(line);
      if (line === '  };') {
        collecting = false;
        if (!names.size) break;
      }
    }
  } finally {
    input.destroy();
  }
  assert.equal(names.size, 0);
  const script = ts.transpile(code.join('\n'), { target: ts.ScriptTarget.ES2022 });
  return new Function(...Object.keys(deps), `${script}\nreturn handleBakeDeformToCels;`)(...Object.values(deps)) as
    (layerId: string, start: number, end: number) => Promise<void>;
}

test('deform bake mounts ordered cels, persists their pixels and holds, and records one undo step', async () => {
  const width = 12, height = 12;
  const bounds = { minX: 0, minY: 0, width, height };
  const meshHash = await storeDeformMesh(buildSubdividedMeshGrid(bounds, width, height, 2, 2, 2));
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.set([40, 60, 80, 255], (5 * width + 5) * 4);
  const meta: DeformAnimMeta = {
    enabled: true, mode: 'mesh', meshHash, bounds, gridCols: 2, gridRows: 2,
    keyframes: [
      { frame: 10, easing: 'linear', gridDeltas: new Array(18).fill(0) },
      { frame: 11, easing: 'linear', gridDeltas: Array.from({ length: 18 }, (_, i) => i % 2 === 0 ? 1 : 0) },
    ],
  };
  const src = { id: 'src', name: 'drawing', parentId: 'parent', layerType: 'raster', sortOrder: 10,
    isVisible: true, meta: { deformAnim: meta } } as LayerModel;
  const layersRef = { current: [{ id: 'parent', layerType: 'group', sortOrder: 0 } as LayerModel, src] };
  const undo = new ScopedUndoManager();
  const history = new LayerEditHistory({ undo: () => undo, layers: () => layersRef.current,
    userId: () => 'painter', layoutOf: () => [], onChange: () => {} });
  const pending = new Map<string, LayerModel>();
  const mounted = new Set<string>();
  const raster = new Map<string, TileData[]>();
  const persisted = new Map<string, TileData[]>();
  let opened = false;
  let nextId = 0;
  const create = async (name: string, _blend: string, layerType: LayerModel['layerType'], aboveId: string, parentId: string,
    options: { meta: LayerModel['meta'] }) => {
    const above = layersRef.current.find((layer) => layer.id === aboveId);
    assert.ok(above, 'the placement anchor is already in the layer models');
    const layer = { id: `new-${++nextId}`, name, parentId, layerType, meta: options.meta,
      sortOrder: above.sortOrder + 1, isVisible: true } as LayerModel;
    pending.set(layer.id, layer);
    history.recordCreated(layer);
    return layer;
  };
  const mount = (id: string) => {
    assert.ok(pending.has(id));
    layersRef.current.push(pending.get(id)!);
    pending.delete(id);
  };
  const sendLayerProps = (id: string, patch: Partial<LayerModel>) => {
    Object.assign(layersRef.current.find((l) => l.id === id)!, patch);
  };
  const bake = await loadDeformBake({
    canvas: { width, height }, animFps: 18, layersRef, scopedUndoRef: { current: undo }, userRef: { current: { id: 'painter' } },
    t: { deformAnim: { bakedFolderSuffix: 'baked', bakeToCels: 'Bake' } },
    canvasBusyLock: { isLocked: () => false, acquire: () => ({ release() {} }) },
    canManageLayer: () => true, readLayerFullRgba: async () => rgba, bakeDeformFrames,
    rgbaToCanvas: (pixels: Uint8ClampedArray, w: number, h: number) => ({ pixels, width: w, height: h }),
    layerManagerRef: { current: { isContextLost: () => false, stampCanvasOnLayer(id: string, picture: { pixels: Uint8ClampedArray }) {
      assert.ok(mounted.has(id), 'pixels are written after the render item mounts');
      raster.set(id, [{ col: 0, row: 0, width, height, compression: 'raw', data: new Uint8Array(picture.pixels) }]);
      return true;
    } } },
    tileEngineRef: { current: { getDirtyTilesForBounds: () => [{ col: 0, row: 0 }] } },
    diffTilesAsync: async (_lm: unknown, id: string, _coords: unknown, stamp: () => void) => {
      stamp();
      await new Promise<void>((resolve) => setImmediate(resolve));
      return { beforeTiles: [], afterTiles: raster.get(id) };
    },
    createLayerWithUndo: create, onCreateLayer: create,
    waitForLayerModels: async (ids: string[]) => { await Promise.resolve(); ids.forEach(mount); },
    waitForLayerItem: async (id: string) => { await Promise.resolve(); mount(id); mounted.add(id); return true; },
    commitTilePatch: (id: string, tiles: TileData[]) => persisted.set(id, tiles),
    asOneStep: (work: () => Promise<void>) => () => history.asOneStep(work),
    sendLayerProps, onUpdateLayerProps: (id: string, patch: Partial<LayerModel>) => {
      history.recordProps(id, patch);
      sendLayerProps(id, patch);
    },
    setIsAnimationTimelineOpen: (on: boolean) => { opened = on; }, setDeformBakeProgress() {}, updateUndoRedoState() {},
  });

  await bake(src.id, 9, 13);
  assert.ok(opened);
  const folder = layersRef.current.find((layer) => layer.name === 'drawing baked')!;
  assert.equal(folder.parentId, src.parentId);
  assert.deepEqual(folder.meta?.animation, { fps: 18, holdLast: false });
  const assertFrames = () => {
    const cels = celEntriesOf(layersRef.current, folder.id);
    assert.deepEqual(cels.map(({ label, hold }) => [label, hold]), [['10', 2], ['12', 3]]);
    assert.equal(trackLength(cels), 5);
    assert.equal(persisted.size, 2);
    for (const { id } of cels) {
      assert.equal(layersRef.current.find((l) => l.id === id)?.parentId, folder.id);
      const pixels = persisted.get(id)?.[0].data;
      assert.ok(pixels instanceof Uint8Array && pixels.some((v, i) => i % 4 === 3 && v > 0));
      assert.deepEqual(pixels, raster.get(id)?.[0].data);
    }
    assert.equal(src.isVisible, false);
    assert.equal(src.meta?.deformAnim?.enabled, false);
  };
  assertFrames();
  const replay = (ops: ScopedUndoOp[], redo: boolean) => {
    for (const op of ops) {
      if (op.layerCreated) {
        if (redo) {
          const model = op.layerCreated.model;
          assert.ok(layersRef.current.some((l) => l.id === model.parentId));
          layersRef.current.push(model);
          if (model.layerType === 'raster') persisted.set(model.id, op.afterTiles);
        } else {
          layersRef.current = layersRef.current.filter((l) => l.id !== op.layerId);
          persisted.delete(op.layerId);
        }
      }
      const props = redo ? op.propsAfter : op.propsBefore;
      const layerMeta = redo ? op.metaAfter : op.metaBefore;
      if (props) sendLayerProps(op.layerId, props);
      if (layerMeta !== undefined) sendLayerProps(op.layerId, { meta: layerMeta });
    }
  };
  replay(undo.undoGroup('painter'), false);
  assert.deepEqual(layersRef.current.map((l) => l.id), ['parent', 'src']);
  assert.equal(persisted.size, 0);
  assert.equal(src.isVisible, true);
  assert.equal(src.meta?.deformAnim?.enabled, true);
  assert.deepEqual(undo.undoGroup('painter'), []);
  replay(undo.redoGroup('painter'), true);
  assertFrames();
  assert.deepEqual(undo.redoGroup('painter'), []);
});

test('track deletion respects lock, confirmation, cancellation and selection',async()=>{
  const {animationTrackDeleteBlock,confirmAnimationTrackDeletion,animationTrackAfterDeletion}=await import('../src/components/workspace/animationTrackDelete');
  const {resolveActiveAtelierDialog,getActiveAtelierDialog}=await import('../src/components/atelierDialogStore');
  const track={id:'t',name:'Track A',layerType:'group',meta:{animation:{fps:24}}} as LayerModel;
  const access={readOnly:false,canDelete:()=>true};
  assert.equal(animationTrackDeleteBlock(track,[track,{id:'c',parentId:'t',isLocked:true} as LayerModel],access),'locked');
  assert.equal(animationTrackDeleteBlock(track,[track],{...access,readOnly:true}),'readOnly');
  assert.equal(animationTrackDeleteBlock(track,[track],{...access,canDelete:()=>false}),'denied');
  let removed=0;
  for(const answer of [false,true]){
    const result=confirmAnimationTrackDeletion('t',()=>track,async(_,allowed)=>{if(allowed())removed++;return true;},
      {deleteTrack:'Delete',deleteTrackConfirm:'Delete {name}?'});
    assert.equal(getActiveAtelierDialog()?.message,'Delete Track A?');
    resolveActiveAtelierDialog(answer);
    assert.equal(await result,answer);
  }
  assert.equal(removed,1);
  assert.equal(animationTrackAfterDeletion([{id:'b'}],'t'),'b');
  assert.equal(animationTrackAfterDeletion([],'t'),null);
});
test('FPS scope is stable across tracks and isolated by shot',async()=>{
  const {timelineFps,timelineScopeLayers,isTimelineAnimationFolder}=await import('../src/engine/video/videoLayer');
  const layers=['shot','a','b','root'].map((id,i)=>({id,layerType:'group',sortOrder:i,parentId:i===1||i===2?'shot':null,
    isVisible:true,meta:i?{animation:{fps:i===1?24:12}}:{shot:{}}}));
  assert.equal(timelineFps(layers,'b'),24);
  const scope=timelineScopeLayers(layers,'a').filter(isTimelineAnimationFolder);
  assert.deepEqual(scope.map(l=>l.id),['a','b']);
  for(const l of scope)l.meta.animation!.fps=30;
  assert.equal(timelineFps(layers,'a'),30);assert.equal(timelineFps(layers,'b'),30);
  assert.equal(timelineFps(layers,'root'),12);
});
