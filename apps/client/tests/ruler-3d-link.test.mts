import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const memory = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => { memory.set(k, String(v)); },
  removeItem: (k: string) => { memory.delete(k); },
  clear: () => memory.clear(),
  key: () => null,
  length: 0,
} as Storage;

const { deriveCameraLegacyPoints, normalizeLayerRulerMeta } = await import('@atelier/shared');
const { scene3dStore } = await import('../src/engine/reference3d/scene3dStore.ts');
await import('../src/engine/reference3d/rulerLink.ts');
const { previewSharedLens, rulerLens } = await import('../src/engine/reference3d/rulerLink.ts');
const { onlyCameraTurned, RulerManager } = await import('../src/engine/RulerManager.ts');
const { loadCanvasRuler, normalizeCanvasRuler } = await import('../src/engine/canvasRuler.ts');
const { fovForProjection, LENS_PRESETS, lensPresetIn } = await import('../src/engine/lensPresets.ts');
const { createDefaultScene, createProp, normalizeScene3D } = await import('../src/engine/reference3d/scene3d.ts');
const { captureScene3DKeyframe, evaluateScene3DAtFrame } = await import('../src/engine/reference3d/scene3dKeyframes.ts');

type Any = any;
const mgr = RulerManager.getInstance();
const steps: Array<{ before: Any; after: Any; stepId?: string }> = [];
mgr.onStep = (before, after, stepId) => steps.push({ before, after, stepId });
let locked = 0;
mgr.onLocked = () => { locked += 1; };

const layerScene = (link = true) => {
  const s = createDefaultScene(1000, 800);
  s.objects = [createProp('table', [0, 0, -3])];
  s.linkRuler = link;
  return s;
};
const lensOf = (id: string) => scene3dStore.openLayers().get(id)!.camera.lens;
let n = 0;
beforeEach(() => {
  n += 1;
  previewSharedLens(null);
  mgr.resetState(1000, 800);
  for (const [id] of [...scene3dStore.openLayers()]) scene3dStore.deleteLayer(id);
  scene3dStore.open(`c${n}`, 1000, 800);
  scene3dStore.setActiveLayer(null);
  mgr.loadCanvasRuler(`c${n}`, null);
  steps.length = 0;
  locked = 0;
});
const cameraRuler = () => { mgr.setMode('perspective'); mgr.updatePerspective({ mode: 'camera' }); mgr.settle(); steps.length = 0; };
const add = (id: string, link = true) => { scene3dStore.setLayerScene(id, layerScene(link)); scene3dStore.setActiveLayer(id, layerScene(link)); scene3dStore.takeLayerChange(id); };

test('turning the ruler turns the 3D layers, as one step of the scene', () => {
  add('L1'); add('L2');
  scene3dStore.setActiveLayer(null);
  cameraRuler();
  scene3dStore.takeLayerChange('L1'); scene3dStore.takeLayerChange('L2');
  const before = lensOf('L1').yaw;
  mgr.updateCamera({ yaw: 25 });
  mgr.updateCamera({ yaw: 31 });
  assert.equal(lensOf('L1').yaw, 31);
  assert.equal(lensOf('L2').yaw, 31);
  mgr.settle();
  assert.equal(steps.length, 0, 'the scene carries the step, not the ruler');
  const a = scene3dStore.takeLayerChange('L1') as Any;
  const b = scene3dStore.takeLayerChange('L2') as Any;
  assert.ok(a && b);
  assert.equal(a.id, b.id);
  assert.equal(a.before.camera.lens.yaw, before);
  assert.equal(scene3dStore.takeLayerChange('L1'), null);
});

test('turning the 3D camera turns the ruler and the other linked layers', () => {
  add('L1'); add('L2');
  cameraRuler();
  scene3dStore.update((d) => { d.camera.lens.yaw = -18; });
  assert.equal(mgr.state.perspective.camera?.yaw, -18);
  assert.equal(lensOf('L1').yaw, -18);
  assert.deepEqual(mgr.state.perspective.vp1, deriveCameraLegacyPoints(mgr.state.perspective.camera!).vp1);
});

test('undoing the scene brings the ruler back with it', async () => {
  add('L1');
  cameraRuler();
  scene3dStore.takeLayerChange('L1');
  const before = structuredClone(scene3dStore.openLayers().get('L1')!);
  mgr.updateCamera({ yaw: 40 });
  mgr.settle();
  await scene3dStore.swapLayerScene(`c${n}`, 'L1', before, 1000, 800);
  assert.equal(mgr.state.perspective.camera?.yaw, before.camera.lens.yaw);
});

test('a layer that is not linked keeps its own camera', () => {
  add('L1', false);
  cameraRuler();
  const own = lensOf('L1').yaw;
  mgr.updateCamera({ yaw: 22 });
  assert.equal(lensOf('L1').yaw, own);
  scene3dStore.update((d) => { d.camera.lens.yaw = 5; });
  assert.equal(mgr.state.perspective.camera?.yaw, 22);
});

test('a ruler that is off or no camera leaves 3D alone', () => {
  add('L1');
  cameraRuler();
  mgr.updateCamera({ yaw: 12 });
  mgr.setMode('off');
  scene3dStore.update((d) => { d.camera.lens.yaw = 44; });
  assert.equal(mgr.state.perspective.camera?.yaw, 12);
  mgr.setMode('perspective');
  assert.equal(mgr.state.perspective.camera?.yaw, 44, 'back on it shows what 3D looks through');
  assert.equal(lensOf('L1').yaw, 44);
});

test("switching to a layer with its own camera ruler does not move the 3D camera", () => {
  add('L1');
  cameraRuler();
  mgr.updateCamera({ yaw: 10 });
  mgr.settle();
  const camera = { ...mgr.state.perspective.camera!, yaw: 70, fov: 100 };
  const ruler = normalizeLayerRulerMeta({ enabled: true, scope: 'target_layer', mode: 'perspective', perspective: { ...mgr.state.perspective, camera } });
  const layers = [{ id: 'P', name: 'P', layerType: 'raster', meta: { ruler } }, { id: 'L1', name: 'L1', layerType: 'scene3d' }] as Any;
  const saved: Any[] = [];
  const opts = { canEditLayer: () => true, onCommitLayerRuler: (...a: Any[]) => saved.push(a) };
  const rev = scene3dStore.getOwnRevision('L1');
  mgr.syncLayerContext('P', layers, opts);
  assert.equal(mgr.state.perspective.camera?.yaw, 70);
  assert.equal(lensOf('L1').yaw, 10);
  mgr.updateCamera({ yaw: 60 });
  assert.equal(lensOf('L1').yaw, 10);
  mgr.syncLayerContext('L1', layers, opts);
  assert.equal(saved.length, 1, 'the change went to its own layer');
  assert.equal(saved[0][0], 'P');
  assert.equal(saved[0][1].perspective.camera.yaw, 60);
  assert.equal(mgr.state.perspective.camera?.yaw, 10);
  assert.equal(scene3dStore.getOwnRevision('L1'), rev);
});

test("a 3D layer's own camera ruler: only the camera turned is told apart", () => {
  add('L1');
  cameraRuler();
  const ruler = normalizeLayerRulerMeta({ enabled: true, scope: 'target_layer', mode: 'perspective', perspective: mgr.state.perspective })!;
  const layers = [{ id: 'L1', name: 'L1', layerType: 'scene3d', meta: { ruler } }] as Any;
  const saved: Any[] = [];
  mgr.syncLayerContext('L1', layers, { canEditLayer: () => true, onCommitLayerRuler: (...a: Any[]) => saved.push(a) });
  mgr.updateCamera({ pitch: 15 });
  mgr.settle();
  assert.equal(lensOf('L1').pitch, 15);
  assert.equal(saved[0][2], true);
  assert.equal(onlyCameraTurned(ruler, saved[0][1]), true);
  mgr.updatePerspectiveGrid({ enabled: !ruler.perspective!.grid!.enabled });
  mgr.settle();
  assert.equal(onlyCameraTurned(ruler, saved[1][1]), false);
});

test('an older ruler from the layer does not undo a change still being made', () => {
  const ruler = normalizeLayerRulerMeta({ enabled: true, scope: 'target_layer', mode: 'symmetry', symmetry: mgr.state.symmetry });
  const layers = [{ id: 'S', name: 'S', layerType: 'raster', meta: { ruler } }] as Any;
  const saved: Any[] = [];
  const opts = { canEditLayer: () => true, onCommitLayerRuler: (...a: Any[]) => saved.push(a) };
  mgr.syncLayerContext('S', layers, opts);
  mgr.updateSymmetry({ centerX: 333 });
  mgr.syncLayerContext('S', layers, opts);
  assert.equal(mgr.state.symmetry.centerX, 333);
  mgr.settle();
  assert.equal(saved[0][1].symmetry.centerX, 333);
});

test('locked: neither side turns the camera, and it is said', () => {
  add('L1');
  cameraRuler();
  mgr.updateCamera({ yaw: 9 });
  mgr.updatePerspective({ vpLocked: true });
  mgr.updateCamera({ yaw: 50 });
  assert.equal(mgr.state.perspective.camera?.yaw, 9);
  assert.equal(mgr.useLensPreset('planet'), false);
  assert.equal(mgr.state.perspective.camera?.fov, lensOf('L1').fov);
  assert.equal(locked, 2);
});

test('points placed by hand come back after camera mode', () => {
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: '2-point', vp1: { x: -321, y: 210 }, vp2: { x: 1777, y: 210 } });
  const before = structuredClone(mgr.state.perspective);
  mgr.updatePerspective({ mode: 'camera' });
  mgr.updateCamera({ yaw: 33, pitch: 20 });
  assert.notDeepEqual(mgr.state.perspective.vp1, before.vp1);
  mgr.updatePerspective({ mode: '2-point' });
  assert.deepEqual(mgr.state.perspective.vp1, before.vp1);
  assert.deepEqual(mgr.state.perspective.vp2, before.vp2);
  assert.deepEqual(mgr.state.perspective.vp3, before.vp3);
  assert.equal(mgr.state.perspective.horizonY, before.horizonY);
});

test('hand-placed points survive saving in camera mode', () => {
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: '2-point', vp1: { x: -321, y: 210 } });
  mgr.updatePerspective({ mode: 'camera' });
  mgr.settle();
  const saved = loadCanvasRuler(`c${n}`)!;
  mgr.resetState(1000, 800);
  mgr.loadCanvasRuler(`c${n}`, saved);
  assert.equal(mgr.state.perspective.mode, 'camera');
  mgr.updatePerspective({ mode: '2-point' });
  assert.equal(mgr.state.perspective.vp1.x, -321);
});

test('a change of the canvas ruler is one step, undone and redone, and saved', () => {
  mgr.setMode('symmetry');
  mgr.updateSymmetry({ centerX: 100 });
  mgr.updateSymmetry({ centerX: 200 });
  mgr.settle();
  assert.equal(steps.length, 1);
  mgr.restoreOwn(steps[0].before);
  assert.equal(mgr.state.mode, 'off');
  assert.deepEqual(loadCanvasRuler(`c${n}`), { mode: 'off' });
  mgr.restoreOwn(steps[0].after);
  assert.equal(mgr.state.symmetry.centerX, 200);
  assert.equal((loadCanvasRuler(`c${n}`) as Any).symmetry.centerX, 200);
  assert.equal(steps.length, 1, 'undo makes no step');
});

test('saved angles come back the same', () => {
  cameraRuler();
  mgr.updateCamera({ yaw: 17.3, pitch: -12.4, roll: 6.1, fov: 71.5 });
  mgr.settle();
  const was = structuredClone(mgr.state.perspective);
  const file = JSON.parse(JSON.stringify(loadCanvasRuler(`c${n}`)));
  mgr.resetState(1000, 800);
  mgr.loadCanvasRuler('other', normalizeCanvasRuler(file));
  assert.deepEqual(mgr.state.perspective.camera, was.camera);
  assert.ok(Math.hypot(mgr.state.perspective.vp1.x - was.vp1.x, mgr.state.perspective.vp1.y - was.vp1.y) < 0.5);
});

test('more than 24 symmetry axes are kept', () => {
  assert.equal(normalizeLayerRulerMeta({ enabled: true, scope: 'all_layers', mode: 'symmetry', symmetry: { ...mgr.state.symmetry, axesCount: 32 } })?.symmetry?.axesCount, 32);
});

test('presets state every value but the turn', () => {
  cameraRuler();
  mgr.updateCamera({ yaw: 21, roll: 30, pitch: 40 });
  for (const id of ['wide', 'fisheye', 'planet', 'normal'] as const) {
    assert.equal(mgr.useLensPreset(id), true);
    const { projection, fov, pitch, roll, yaw } = mgr.state.perspective.camera!;
    assert.deepEqual({ projection, fov, pitch, roll }, LENS_PRESETS[id].lens);
    assert.equal(yaw, 21);
  }
});

test('camera keyframes: half way, lens type, roll, the short way round, wide lenses', () => {
  const s = layerScene();
  const at = (frame: number, lens: Any, quarter = 0) => {
    const c = structuredClone(s);
    Object.assign(c.camera.lens, lens);
    c.camera.quarter = quarter as Any;
    return captureScene3DKeyframe(c, frame, 'linear');
  };
  s.keyframes = [at(0, { yaw: -30, roll: 0 }), at(10, { yaw: 30, roll: 20, projection: 'stereographic', fov: 265 })];
  const kept = normalizeScene3D(JSON.parse(JSON.stringify(s)), 1000, 800);
  const mid = evaluateScene3DAtFrame(kept, 5).camera.lens;
  assert.ok(Math.abs(mid.yaw) < 1e-9);
  assert.equal(mid.roll, 10);
  assert.equal(mid.projection, 'rectilinear');
  const end = evaluateScene3DAtFrame(kept, 10).camera.lens;
  assert.equal(end.projection, 'stereographic');
  assert.equal(end.fov, 265);
  s.keyframes = [at(0, { yaw: 40 }, 3), at(10, { yaw: -40 }, 0)];
  const turn = evaluateScene3DAtFrame(s, 5).camera;
  assert.equal(((turn.quarter * 90 + turn.lens.yaw) % 360 + 360) % 360, 315);
  delete (s.keyframes[0].camera as Any).roll;
  s.camera.lens.roll = 8;
  assert.equal(evaluateScene3DAtFrame(s, 0).camera.lens.roll, 8, 'an older keyframe leaves the roll alone');
});

test('the ruler shows a keyframed camera without writing it into the scene', () => {
  add('L1');
  cameraRuler();
  const own = lensOf('L1').yaw;
  previewSharedLens({ ...lensOf('L1'), yaw: 55 });
  assert.equal(mgr.state.perspective.camera?.yaw, 55);
  assert.equal(lensOf('L1').yaw, own);
  previewSharedLens(null);
  assert.equal(mgr.state.perspective.camera?.yaw, own);
});

test('a canvas whose 3D nobody used stays unused when the ruler turns, and starts from the ruler', () => {
  cameraRuler();
  mgr.updateCamera({ yaw: 27 });
  assert.equal(scene3dStore.unused(), true);
  assert.equal(scene3dStore.takeCanvasChange(), null);
  assert.equal(scene3dStore.get().camera.lens.yaw, 27);
  assert.equal(rulerLens()?.yaw, 27);
});

test('growing the canvas moves ruler and 3D camera with the pixels', () => {
  add('L1');
  cameraRuler();
  const { x, y } = lensOf('L1').center;
  mgr.moveOwn(100, 40);
  scene3dStore.moveWithCanvas(100, 40);
  assert.deepEqual(lensOf('L1').center, { x: x + 100, y: y + 40 });
  assert.deepEqual(mgr.state.perspective.camera?.center, { x: x + 100, y: y + 40 });
  assert.equal(scene3dStore.takeLayerChange('L1'), null, 'part of the step of the canvas size');
});

const cameraOf = (id: string) => scene3dStore.openLayers().get(id)!.camera;
const sceneOf = (id: string) => scene3dStore.openLayers().get(id)!;

test('3D layers that share the camera also stand in the same place, ruler or not; one of its own stays', () => {
  add('L1'); add('L2'); add('own', false);
  const own = structuredClone(cameraOf('own'));
  scene3dStore.setActiveLayer('L1');
  scene3dStore.update((d) => { d.camera.height = 4; d.camera.x = 2; d.camera.lens.yaw = 12; });
  assert.deepEqual(cameraOf('L2'), cameraOf('L1'));
  assert.equal(cameraOf('L2').height, 4);
  assert.deepEqual(cameraOf('own'), own);
  scene3dStore.setActiveLayer('own');
  scene3dStore.update((d) => { d.camera.height = 9; d.camera.lens.yaw = -30; });
  assert.equal(cameraOf('L1').height, 4, 'and it moves nobody else');
  assert.equal(cameraOf('L1').lens.yaw, 12);
});

test('choosing: sharing takes the shared camera over, one of its own keeps what is seen', () => {
  add('L1'); add('L2', false);
  scene3dStore.updateLayer('L1', (d) => { d.camera.height = 3; d.camera.lens.pitch = 20; });
  scene3dStore.takeLayerChange('L1'); scene3dStore.takeLayerChange('L2');
  scene3dStore.setActiveLayer('L2');
  scene3dStore.setCameraShared(true);
  assert.deepEqual(cameraOf('L2'), cameraOf('L1'));
  assert.equal(scene3dStore.takeLayerChange('L1'), null, 'the one shared with does not change');
  const step = scene3dStore.takeLayerChange('L2')! as Any;
  assert.equal(step.before.linkRuler, false);
  assert.equal(step.after.linkRuler, true, 'one undo step');
  scene3dStore.setCameraShared(false);
  assert.equal(cameraOf('L2').height, 3);
  scene3dStore.update((d) => { d.camera.height = 7; });
  assert.equal(cameraOf('L1').height, 3);
});

test("sharing with a camera ruler and no other 3D takes the ruler's lens", () => {
  cameraRuler();
  mgr.updateCamera({ yaw: 40 });
  mgr.settle();
  add('L1', false);
  assert.notEqual(lensOf('L1').yaw, 40);
  scene3dStore.setCameraShared(true);
  assert.equal(lensOf('L1').yaw, 40);
  assert.equal(mgr.state.perspective.camera!.yaw, 40);
});

test('turning the ruler leaves everyone standing where they are', () => {
  add('L1'); add('L2');
  scene3dStore.updateLayer('L1', (d) => { d.camera.height = 6; });
  cameraRuler();
  mgr.updateCamera({ yaw: -22 });
  assert.equal(lensOf('L1').yaw, -22);
  assert.equal(lensOf('L2').yaw, -22);
  assert.equal(cameraOf('L2').height, 6);
});

test('a canvas used with separate cameras before keeps them apart', () => {
  const far = layerScene(); far.camera.height = 8;
  const row = (scene: Any) => ({ scene, t: 1 });
  const all = { old: row(layerScene()), 'old::layer::A': row(layerScene()), 'old::layer::B': row(far) };
  memory.set('atelier_3d_scenes_v1', JSON.stringify(all));
  memory.set('atelier_scene3d_unified_perspective', 'false');
  scene3dStore.open('old', 1000, 800);
  assert.equal(sceneOf('A').linkRuler, true, 'stands with the canvas: shares');
  assert.equal(sceneOf('B').linkRuler, false);
  memory.delete('atelier_scene3d_unified_perspective');
  scene3dStore.open('other', 1000, 800);
  scene3dStore.open('old', 1000, 800);
  assert.equal(sceneOf('B').linkRuler, true, 'without the old setting they always shared');
});

test('hand-placed points become the camera, 3D goes along, and undo gives the points back', () => {
  add('L1');
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: '2-point', vp1: { x: -300, y: 420 }, vp2: { x: 1500, y: 420 }, horizonY: 420 });
  mgr.settle();
  steps.length = 0;
  assert.equal(mgr.turnIntoCamera(1000, 800), null);
  mgr.settle();
  const { perspective } = mgr.state;
  assert.equal(perspective.mode, 'camera');
  assert.ok(Math.abs(perspective.vp1.x + 300) < 0.5 && Math.abs(perspective.vp2.x - 1500) < 0.5 && Math.abs(perspective.horizonY - 420) < 0.5);
  assert.deepEqual(lensOf('L1'), perspective.camera);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].before.perspective.mode, '2-point');
  mgr.updatePerspective({ mode: '2-point' });
  assert.deepEqual(mgr.state.perspective.vp1, { x: -300, y: 420 }, 'the points are still there');
});

test('points no camera could see, or locked ones, leave the ruler as it is', () => {
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: '3-point', vp1: { x: 400, y: 400 }, vp2: { x: 600, y: 400 }, vp3: { x: 500, y: 420 }, horizonY: 400 });
  const before = structuredClone(mgr.state.perspective);
  assert.equal(mgr.turnIntoCamera(1000, 800), 'impossible');
  assert.deepEqual(mgr.state.perspective, before);
  mgr.updatePerspective({ vpLocked: true });
  assert.equal(mgr.turnIntoCamera(1000, 800), 'locked');
  assert.equal(locked, 1);
});

test('changing the projection opens a narrow view up, and keeps a wide one within what it can show', () => {
  assert.equal(fovForProjection('panini', 50), 125);
  assert.equal(fovForProjection('rectilinear', 50), 50);
  assert.equal(fovForProjection('stereographic', 180), 180);
  assert.ok(fovForProjection('rectilinear', 265) < 180);
  for (const id of ['normal', 'wide', 'fisheye', 'planet'] as const) {
    const cam = { ...scene3dStore.get().camera.lens, ...LENS_PRESETS[id].lens, yaw: 33 };
    assert.equal(lensPresetIn(cam), id);
    assert.equal(lensPresetIn({ ...cam, fov: cam.fov - 5 }), null);
  }
});
