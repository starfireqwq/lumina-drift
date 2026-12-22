import assert from 'node:assert/strict';
import { test } from 'node:test';

const memory = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => { memory.set(k, String(v)); },
  removeItem: (k: string) => { memory.delete(k); },
  clear: () => memory.clear(),
  key: () => null,
  length: 0,
} as Storage;

const { scene3dStore } = await import('../src/engine/reference3d/scene3dStore.ts');
const { scene3dSync } = await import('../src/engine/reference3d/scene3dSync.ts');
const { createMannequin, createProp, mergeSharedScene3D, sharedScene3D, createDefaultScene, normalizeScene3D } = await import('../src/engine/reference3d/scene3d.ts');
const { RulerManager } = await import('../src/engine/RulerManager.ts');
await import('../src/engine/reference3d/rulerLink.ts');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the shared part leaves each painter their own overlay and ruler link', () => {
  const local = createDefaultScene(1000, 800);
  local.linkRuler = false;
  local.overlay = { visible: true, opacity: 0.3, style: 'lineart', lineColor: '#ff0000' };
  const remote = createDefaultScene(1000, 800);
  remote.objects.push(createProp('table', [2, 0, -3]));
  remote.camera.height = 2.4;
  remote.overlay.visible = false;
  const merged = mergeSharedScene3D(local, sharedScene3D(remote), 1000, 800);
  assert.equal(merged.objects.length, 2);
  assert.equal(merged.camera.height, 2.4);
  assert.equal(merged.linkRuler, false);
  assert.deepEqual(merged.overlay, local.overlay);
});

test('model bounds survive normalizing, bad ones are dropped', () => {
  const s = normalizeScene3D({
    objects: [
      { id: 'a', kind: 'model', modelHash: 'ab'.repeat(32), modelBounds: { min: [-1, 0, -1], max: [1, 2, 1] } },
      { id: 'b', kind: 'model', modelHash: 'cd'.repeat(32), modelBounds: { min: [1, 0, 0], max: [0, 1, 1] } },
    ],
  });
  assert.deepEqual(s.objects[0].modelBounds, { min: [-1, 0, -1], max: [1, 2, 1] });
  assert.equal(s.objects[1].modelBounds, undefined);
});

test('room sync: an empty room is seeded, changes go out, arriving ones are applied and not echoed', async () => {
  const sent: Array<{ id: string; json: string }> = [];
  scene3dStore.open('canvas-1', 1200, 900);
  scene3dStore.update((d) => { d.objects = [createMannequin([0, 0, -4], 'A')]; });
  scene3dSync.setRoom('canvas-1', (id, scene) => sent.push({ id, json: JSON.stringify(scene) }));
  // The room answers that it has no scene: ours seeds it
  scene3dSync.receive('canvas-1', null);
  await wait(120);
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0].json).objects[0].name, 'A');
  assert.equal(JSON.parse(sent[0].json).overlay, undefined);

  // A local change is sent (once, after the short throttle)
  scene3dStore.update((d) => { d.objects[0].position = [1, 0, -4]; });
  scene3dStore.update((d) => { d.objects[0].position = [2, 0, -4]; }, { checkpoint: false });
  await wait(120);
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[1].json).objects[0].position, [2, 0, -4]);

  // Someone else's change arrives: applied, overlay kept, not sent back, not an undo step
  scene3dStore.update((d) => { d.overlay.visible = true; });
  await wait(120);
  const before = sent.length;
  assert.ok(scene3dStore.takeCanvasChange());
  const remote = createDefaultScene(1200, 900);
  remote.objects = [createMannequin([5, 0, -2], 'B'), createProp('car', [0, 0, -8])];
  scene3dSync.receive('canvas-1', sharedScene3D(remote));
  await wait(120);
  assert.equal(sent.length, before);
  const now = scene3dStore.get();
  assert.deepEqual(now.objects.map((o) => o.name), ['B', 'car']);
  assert.equal(now.overlay.visible, true);
  assert.equal(scene3dStore.takeCanvasChange(), null);

  // A painter linked to the ruler sees the room's lens on their camera ruler
  const mgr = RulerManager.getInstance();
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: 'camera', camera: { ...now.camera.lens }, vpLocked: false });
  await wait(120);
  const lensRoom = { ...remote.camera.lens, fov: 95, yaw: 20 };
  scene3dSync.receive('canvas-1', { ...sharedScene3D(remote), camera: { ...remote.camera, lens: lensRoom } });
  assert.equal(mgr.state.perspective.camera?.fov, 95);
  assert.equal(mgr.state.perspective.camera?.yaw, 20);
  const afterLens = sent.length;
  await wait(120);
  assert.equal(sent.length, afterLens, 'the ruler following the room is not sent back');

  // Turning the ruler (linked) is shared as the camera lens
  mgr.updateCamera({ yaw: -10 });
  await wait(120);
  assert.equal(JSON.parse(sent[sent.length - 1].json).camera.lens.yaw, -10);

  // Leaving the room stops sending
  scene3dSync.setRoom(null, null);
  const count = sent.length;
  scene3dStore.update((d) => { d.objects = []; });
  await wait(120);
  assert.equal(sent.length, count);
});

test('a painter who never used the 3D panel does not push a scene into the room', async () => {
  const sent: unknown[] = [];
  scene3dStore.open('canvas-untouched', 800, 600);
  scene3dSync.setRoom('canvas-untouched', (_id, scene) => sent.push(scene));
  scene3dSync.receive('canvas-untouched', null);
  RulerManager.getInstance().updateCamera({ yaw: 33 });
  await wait(120);
  assert.equal(sent.length, 0);
  scene3dSync.setRoom(null, null);
});

test('the room answer that comes before the room is set is kept for it', async () => {
  scene3dStore.open('canvas-2', 800, 600);
  const remote = createDefaultScene(800, 600);
  remote.objects = [createProp('stairs', [0, 0, -5])];
  scene3dSync.receive('canvas-2', sharedScene3D(remote));
  scene3dSync.setRoom('canvas-2', () => {});
  assert.deepEqual(scene3dStore.get().objects.map((o) => o.prop), ['stairs']);
  scene3dSync.setRoom(null, null);
});

test('a scene arriving for a canvas not open yet is stored for when it opens', () => {
  scene3dStore.open('canvas-3', 800, 600);
  const remote = createDefaultScene(800, 600);
  remote.objects = [createProp('bed', [0, 0, -5])];
  scene3dStore.applyShared('canvas-4', sharedScene3D(remote));
  scene3dStore.open('canvas-4', 800, 600);
  assert.deepEqual(scene3dStore.get().objects.map((o) => o.prop), ['bed']);
});

test('P2P rooms keep the shared scene for late joiners and drop oversized ones', async () => {
  const { P2PStarSession } = await import('../src/engine/p2p/P2PStarSession.ts');
  const session = new P2PStarSession() as unknown as {
    acceptRoomState: (p: unknown) => { kind: string; scene?: unknown };
    roomStatePacket: (s: unknown) => { type: string; scene?: unknown };
    getRoomSharedState: () => { scene3d?: unknown };
    sendRoomSharedState: (s: unknown, o?: { broadcast?: boolean }) => void;
  };
  const scene = { objects: [{ id: 'm', kind: 'mannequin' }], camera: {}, light: {} };
  const state = session.acceptRoomState({ type: 'ROOM_SCENE3D_STATE', scene });
  assert.equal(state.kind, 'scene3d');
  assert.deepEqual(state.scene, scene);
  assert.deepEqual(session.roomStatePacket(state), { type: 'ROOM_SCENE3D_STATE', scene });
  // Too big or not an object: the room keeps what it had
  session.acceptRoomState({ type: 'ROOM_SCENE3D_STATE', scene: { objects: [], pad: 'x'.repeat(300 * 1024) } });
  session.acceptRoomState({ type: 'ROOM_SCENE3D_STATE', scene: [1, 2] });
  assert.deepEqual(session.getRoomSharedState().scene3d, scene);
  // The host's own change is kept even before anyone joins
  const mine = { objects: [], camera: { height: 2 }, light: {} };
  session.sendRoomSharedState({ kind: 'scene3d', scene: mine }, { broadcast: false });
  assert.deepEqual(session.getRoomSharedState().scene3d, mine);
});
