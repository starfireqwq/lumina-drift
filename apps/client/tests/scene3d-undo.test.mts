import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
} });
const { scene3dStore } = await import('../src/engine/reference3d/scene3dStore');
const { createMannequin } = await import('../src/engine/reference3d/scene3d');
const ids = (lid: string) => scene3dStore.getForLayer(lid).objects.length;
const add = (lid: string) => scene3dStore.updateLayer(lid, (d) => { d.objects.push(createMannequin()); });

test('a change of a 3D layer is one undo step, and undoing it is none', async () => {
  scene3dStore.open('c', 400, 300);
  const n = ids('a');
  assert.equal(scene3dStore.takeLayerChange('a'), null);
  add('a');
  const step = scene3dStore.takeLayerChange('a')!;
  assert.deepEqual([step.before.objects.length, step.after.objects.length], [n, n + 1]);
  assert.equal(scene3dStore.takeLayerChange('a'), null);
  const had = await scene3dStore.swapLayerScene('c', 'a', step.before, 400, 300, true);
  assert.equal(had!.objects.length, n + 1);
  assert.equal(ids('a'), n);
  assert.equal(scene3dStore.takeLayerChange('a'), null);
});

test('a drag is one step however often it is drawn, and layers that follow the camera belong to it', () => {
  scene3dStore.open('d', 400, 300);
  scene3dStore.getForLayer('a'); scene3dStore.getForLayer('b');
  const turn = (checkpoint: boolean) => scene3dStore.updateLayer('a', (d) => { d.camera.x += 1; }, { checkpoint });
  turn(true); const one = scene3dStore.takeLayerChange('a')!;
  turn(false); const two = scene3dStore.takeLayerChange('a')!, other = scene3dStore.takeLayerChange('b')!;
  assert.equal(one.id, two.id);
  assert.equal(other.id, one.id);
  assert.equal(other.after.camera.x - other.before.camera.x, 2);
  turn(true);
  assert.notEqual(scene3dStore.takeLayerChange('a')!.id, one.id);
});

test('undoing a change of the scene leaves the paint there is now; a snapshot brings its own', async () => {
  scene3dStore.open('e', 400, 300);
  add('a');
  const { before, after } = scene3dStore.takeLayerChange('a')!;
  const last = after.objects.at(-1)!;
  scene3dStore.setPaintFile(last.id, 'new-paint');
  assert.equal(scene3dStore.takeLayerChange('a'), null, 'paint has its own undo');
  assert.ok(before);
  await scene3dStore.swapLayerScene('e', 'a', after, 400, 300, true);
  assert.equal(scene3dStore.getForLayer('a').objects.at(-1)!.paintTextureId, 'new-paint');
  await scene3dStore.swapLayerScene('e', 'a', after, 400, 300);
  assert.notEqual(scene3dStore.getForLayer('a').objects.at(-1)!.paintTextureId, 'new-paint');
});

test('a 3D layer that comes back after its deletion has the scene it had', () => {
  scene3dStore.open('f', 400, 300);
  add('a'); add('a');
  scene3dStore.copyLayerScene('f', 'a', 'b', 400, 300);
  assert.equal(ids('b'), ids('a'));
});

test('showing or hiding the scene over the canvas is an undo step, its style is not', () => {
  scene3dStore.open('g', 400, 300);
  scene3dStore.update((d) => { d.overlay.opacity = 0.4; });
  assert.equal(scene3dStore.takeCanvasChange(), null);
  scene3dStore.update((d) => { d.overlay.visible = true; });
  const step = scene3dStore.takeCanvasChange()!;
  scene3dStore.update((d) => { d.overlay.opacity = 0.7; });
  scene3dStore.takeCanvasChange();
  scene3dStore.applyCanvasChange('g', step.after, step.before);
  assert.deepEqual([scene3dStore.get().overlay.visible, scene3dStore.get().overlay.opacity], [false, 0.7]);
  assert.equal(scene3dStore.takeCanvasChange(), null);
  scene3dStore.applyCanvasChange('g', step.before, step.after);
  assert.equal(scene3dStore.get().overlay.visible, true);
  // Another change leaves the visibility there is now
  scene3dStore.update((d) => { d.light.azimuth += 10; });
  const light = scene3dStore.takeCanvasChange()!;
  scene3dStore.update((d) => { d.overlay.visible = false; });
  scene3dStore.takeCanvasChange();
  scene3dStore.applyCanvasChange('g', light.after, light.before);
  assert.equal(scene3dStore.get().overlay.visible, false);
});
