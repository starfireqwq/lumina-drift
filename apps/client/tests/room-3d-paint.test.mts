import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRoom3DMessage, packPaint3D, paint3DKey, unpackPaint3D, type Paint3DHead, type Room3DAnswer, type Room3DMessage } from '@atelier/shared';
import { setCanvasHistory, type PaintStep } from '../src/engine/reference3d/canvasHistory.ts';
import { decodeSquare, encodeMask, encodeSquare, fitPatch, maskKey, partKey, readPatch, toChunks, type Patch } from '../src/engine/reference3d/paintPatch.ts';
import '../src/engine/reference3d/paintRoom.ts';
import { room3d } from '../src/engine/reference3d/room3d.ts';
import { scene3dStore } from '../src/engine/reference3d/scene3dStore.ts';
import { scene3dSync } from '../src/engine/reference3d/scene3dSync.ts';
import { surfacePaint3d, type PaintTarget, type SurfaceLook } from '../src/engine/reference3d/surfacePaint3d.ts';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
stored.set('lumina_paint3d_size', '1024');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 400; i++) { if (ok()) return; await wait(10); }
  assert.fail(`never happened: ${what}`);
};

const square = (fn: (i: number) => number[]) => Uint8ClampedArray.from({ length: 64 * 64 * 4 }, (_, i) => fn(i >> 2)[i & 3]);
/** A flat square of 1 × 1 m whose texture is laid straight over it */
const targetOf = (objId: string): PaintTarget => ({
  objId, baseColor: '#808080', seeds: [],
  geometry: { pos: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), index: new Uint32Array([0, 1, 2, 0, 2, 3]) },
});
const look = (color: string): SurfaceLook => ({ color, opacity: 1, material: { enabled: false, metallic: 0, smoothness: 0, bump: 0, iridescence: 0, envPreset: 'studio_window', bands: 1 } });
const paint = (objId: string, color: string, x: number, y: number, radius = 0.01) => {
  surfacePaint3d.begin(targetOf(objId), look(color), radius);
  surfacePaint3d.strokeToUv({ u: x, v: y });
  surfacePaint3d.end();
};
const at = (objId: string, x: number, y: number) => {
  const p = surfacePaint3d.pixels(targetOf(objId)), i = (Math.floor(y * p.size) * p.size + Math.floor(x * p.size)) * 4;
  return [...p.albedo.slice(i, i + 3)].join();
};
const RED = '255,0,0', BLUE = '0,0,255', GREY = '128,128,128';

test('squares come back exactly, small when there is little in them', () => {
  const soft = square((i) => [i % 64, i >> 6, 200, 255]), noise = square((i) => [(i * 7919) & 255, (i * 104729) & 255, (i * 31) & 255, 255]);
  for (const s of [soft, noise, new Uint8ClampedArray([1, 2, 3, 4])]) assert.deepEqual(decodeSquare(encodeSquare(s)), s);
  assert.ok(encodeSquare(soft).length < 400, `${encodeSquare(soft).length} bytes`);
  assert.equal(decodeSquare(new Uint8Array([1, 9, 9, 9, 9, 9])) === null || decodeSquare(new Uint8Array([1, 9, 9, 9, 9, 9]))!.every((v) => v === 0), true, 'broken data does not throw');
});

test('messages are checked', () => {
  const data = packPaint3D([[paint3DKey(3, 0), new Uint8Array([1, 2, 3, 4])]]), head = { objId: 'a', size: 1024, blank: false, fill: { albedo: [1, 2, 3, 255], other: [1] } };
  const ok = normalizeRoom3DMessage({ t: 'paint', layerId: null, head, data, whole: 'first' });
  assert.deepEqual(ok, { t: 'paint', layerId: null, head: { objId: 'a', size: 1024, blank: false, fill: { albedo: [1, 2, 3, 255] } }, data, whole: 'first' });
  assert.deepEqual(unpackPaint3D(data, 1024), [[24, new Uint8Array([1, 2, 3, 4])]]);
  assert.equal(unpackPaint3D(packPaint3D([[paint3DKey(256, 0), data]]), 1024), null, 'a square outside the texture');
  assert.equal(unpackPaint3D(packPaint3D([[paint3DKey(1, 6), data]]), 1024), null, 'an unknown part');
  assert.equal(unpackPaint3D(data.subarray(0, 9), 1024), null, 'cut off');
  for (const bad of [null, { t: 'x' }, { t: 'layer', layerId: 'l', scene: {} }, { t: 'paint', layerId: null, head: { ...head, size: 999 }, data }]) assert.equal(normalizeRoom3DMessage(bad), null);
});

test('squares fit a texture of another width', () => {
  const mask = new Uint8Array(4096); mask[0] = 1; mask[1] = 1;
  const patch: Patch = new Map([[17, { mask, parts: { albedo: square((i) => [i === 0 ? 100 : 200, 0, 0, 255]) } }]]); // 1024: column 1, row 1
  const up = fitPatch(patch, 1024, 2048), tile = up.get(2 * 32 + 2)!;
  assert.equal(up.size, 4);
  assert.deepEqual([0, 1, 2, 3, 4, 64, 128].map((i) => tile.mask![i]), [1, 1, 1, 1, 0, 1, 0]);
  assert.deepEqual([0, 1, 2, 3].map((i) => tile.parts.albedo![i * 4]), [100, 100, 200, 200]);
  const down = fitPatch(up, 2048, 1024).get(17)!;
  assert.deepEqual([...down.mask!.slice(0, 3)], [1, 1, 0]);
  assert.deepEqual([down.parts.albedo![0], down.parts.albedo![4]], [100, 200]);
});

/** A room as the server keeps it */
function makeRoom() {
  const heads = new Map<string, Paint3DHead>(), squares = new Map<string, Map<number, Uint8Array>>();
  const log: Room3DMessage[] = [];
  let hold: Promise<unknown> = Promise.resolve();
  const take = (msg: Room3DMessage): Room3DAnswer => {
    if (msg.t === 'hello') return { ok: true, layers: {}, paints: [...heads.keys()] };
    if (msg.t === 'layer') return { ok: true };
    const objId = msg.t === 'get' ? msg.objId : msg.head.objId, known = heads.get(objId);
    if (msg.t === 'get') return { ok: true, paint: known ? { head: known, data: packPaint3D([...squares.get(objId)!]) } : null };
    if (msg.whole === 'first' && known) return { ok: false, why: 'exists' };
    if (!msg.whole && known?.size !== msg.head.size) return { ok: false, why: 'whole' };
    if (msg.whole) squares.set(objId, new Map());
    heads.set(objId, msg.whole ? msg.head : { ...msg.head, fill: known!.fill });
    for (const [key, bytes] of unpackPaint3D(msg.data, msg.head.size)!) if (key % 8 !== 7) squares.get(objId)!.set(key, bytes);
    return { ok: true };
  };
  return {
    heads, log, take,
    hold: (p: Promise<unknown>) => { hold = p; },
    ask: async (raw: Room3DMessage) => { const msg = normalizeRoom3DMessage(raw)!; log.push(msg); const answer = take(msg); await hold; return answer; },
    /** The room's colour there */
    async colour(objId: string, x: number, y: number) {
      const head = heads.get(objId)!, tx = Math.floor(x * head.size), ty = Math.floor(y * head.size), id = (ty >> 6) * (head.size / 64) + (tx >> 6);
      const bytes = squares.get(objId)!.get(partKey(id, 'albedo'));
      if (!bytes) return head.fill.albedo!.slice(0, 3).join();
      const s = decodeSquare(bytes)!, i = s.length === 4 ? 0 : ((ty & 63) * 64 + (tx & 63)) * 4;
      return [...s.slice(i, i + 3)].join();
    },
  };
}
/** Someone else paints a dot of 8 × 8 texels over what the room has */
async function someone(room: ReturnType<typeof makeRoom>, objId: string, rgb: number[], x: number, y: number): Promise<Extract<Room3DMessage, { t: 'paint' }>> {
  const got = room.take({ t: 'get', objId }) as { paint: { head: Paint3DHead; data: Uint8Array } }, { head } = got.paint, size = head.size;
  const tx = Math.floor(x * size), ty = Math.floor(y * size), id = (ty >> 6) * (size / 64) + (tx >> 6);
  const have = (await readPatch(got.paint.data, size))!.get(id)?.parts.albedo, mask = new Uint8Array(4096);
  const now = square((i) => (have ? [...have.slice(have.length === 4 ? 0 : i * 4, have.length === 4 ? 4 : i * 4 + 4)] : head.fill.albedo!));
  for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) { const i = ((ty & 63) + dy) * 64 + (tx & 63) + dx; mask[i] = 1; now.set([...rgb, 255], i * 4); }
  const msg = { t: 'paint' as const, layerId: null, head: { ...head, blank: false }, data: toChunks([[maskKey(id), encodeMask(mask)], [partKey(id, 'albedo'), encodeSquare(now)]])[0].data };
  assert.equal(room.take(msg).ok, true);
  return msg;
}
const enter = async (canvasId: string, room: ReturnType<typeof makeRoom>) => {
  scene3dStore.open(canvasId, 800, 600);
  scene3dSync.setRoom(canvasId, () => undefined, { role: 'server', ask: room.ask, tell: () => undefined });
  await until('the room answers', () => room3d.live);
};

test('a stroke goes to the room; others paint beside it and undo leaves theirs alone', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const room = makeRoom();
  await enter('c1', room);
  paint('o1', '#ff0000', 0.1, 0.1);
  await until('the first stroke arrives', () => room.heads.has('o1'));
  assert.equal(await room.colour('o1', 0.1, 0.1), RED);
  assert.equal(await room.colour('o1', 0.9, 0.9), GREY);
  await wait(30);
  const before = room.log.length;
  paint('o1', '#ff0000', 0.15, 0.1);
  await until('the second stroke arrives', () => room.log.length > before);
  const second = room.log.at(-1) as Extract<Room3DMessage, { t: 'paint' }>;
  assert.equal(second.whole, undefined);
  assert.ok(second.data.length < 4000, `only the squares it touched: ${second.data.length} bytes`);
  await wait(30);

  // In the same square, beside the second dot
  scene3dSync.receive3D('c1', await someone(room, 'o1', [0, 0, 255], 0.165, 0.1));
  await until('their dot is here', () => at('o1', 0.168, 0.102) === BLUE);
  assert.equal(at('o1', 0.15, 0.1), RED, 'mine stays');
  await surfacePaint3d.swap(steps[1]);
  assert.equal(at('o1', 0.15, 0.1), GREY, 'undo takes my stroke away');
  assert.equal(at('o1', 0.168, 0.102), BLUE, 'and leaves theirs');
  await surfacePaint3d.swap(steps[0]);
  assert.equal(at('o1', 0.168, 0.102), BLUE);
  assert.ok(surfacePaint3d.hasPaint('o1'), 'the object still has their paint');
  await until('the room follows', () => room.log.length >= before + 2);
  await wait(50);
  assert.equal(await room.colour('o1', 0.15, 0.1), GREY);
  assert.equal(await room.colour('o1', 0.168, 0.102), BLUE);
  await surfacePaint3d.swap(steps[0]);
  assert.equal(at('o1', 0.1, 0.1), RED, 'redo');
  assert.equal(at('o1', 0.168, 0.102), BLUE);
  scene3dSync.leave();
});

test('undoing the only glass or light on an object takes it away for the room too', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const room = makeRoom();
  await enter('c-glass', room);
  paint('g1', '#ff0000', 0.1, 0.1);
  await until('the first stroke arrives', () => room.heads.has('g1'));
  const inRoom = async (part: 'glass' | 'glow') => {
    const got = room.take({ t: 'get', objId: 'g1' }) as { paint: { head: Paint3DHead; data: Uint8Array } }, seen = (await readPatch(got.paint.data, 1024))!;
    return [...seen.values()].some((v) => v.parts[part]?.some((x, i) => i % 4 !== 3 && x > 0));
  };
  surfacePaint3d.begin(targetOf('g1'), { ...look('#00ff00'), material: { ...look('#00ff00').material, enabled: true, glass: 1, glow: 1 } }, 0.01);
  surfacePaint3d.strokeToUv({ u: 0.3, v: 0.1 });
  surfacePaint3d.end();
  for (let i = 0; i < 200 && !(await inRoom('glass')); i++) await wait(10);
  assert.ok(await inRoom('glass') && await inRoom('glow'), 'glass and light reach the room');
  await surfacePaint3d.swap(steps[1]);
  assert.equal(surfacePaint3d.pixels(targetOf('g1')).glass, undefined, 'gone here');
  for (let i = 0; i < 200 && await inRoom('glass'); i++) await wait(10);
  assert.ok(!(await inRoom('glass')) && !(await inRoom('glow')), 'and gone in the room');
  scene3dSync.leave();
});

test('two strokes in one square at the same time: both stay, here and in the room', async () => {
  const room = makeRoom();
  await enter('c2', room);
  paint('o2', '#ff0000', 0.5, 0.5);
  await until('it has paint', () => room.heads.has('o2'));
  await wait(50);
  let release = () => {};
  room.hold(new Promise<void>((r) => { release = r; }));
  const theirs = await someone(room, 'o2', [0, 0, 255], 0.72, 0.72); // the room takes theirs first
  const sent = room.log.length;
  paint('o2', '#00ff00', 0.71, 0.71, 0.004);
  await until('mine is on its way', () => room.log.length > sent);
  scene3dSync.receive3D('c2', theirs);
  release();
  room.hold(Promise.resolve());
  await until('their dot is here', () => at('o2', 0.724, 0.724) === BLUE);
  assert.equal(at('o2', 0.71, 0.71), '0,255,0');
  await until('the room has both', () => room.log.length > sent + 1);
  await wait(50);
  assert.equal(await room.colour('o2', 0.71, 0.71), '0,255,0');
  assert.equal(await room.colour('o2', 0.724, 0.724), BLUE);
  scene3dSync.leave();
});

test('someone who comes later gets the paint when the object is first drawn', async () => {
  const room = makeRoom();
  await enter('c3', room);
  paint('o3', '#ff0000', 0.3, 0.3);
  await until('it has paint', () => room.heads.has('o3'));
  await wait(50);
  // Another object with the same paint stands for another device
  room.heads.set('late', { ...room.heads.get('o3')!, objId: 'late' });
  const { paint: all } = room.take({ t: 'get', objId: 'o3' }) as { paint: { head: Paint3DHead; data: Uint8Array } };
  room.take({ t: 'paint', layerId: null, head: { ...all.head, objId: 'late' }, whole: 'replace', data: all.data });
  room3d.paints.add('late');
  assert.equal(surfacePaint3d.getTextures('late'), null, 'not here yet');
  await until('the paint comes', () => surfacePaint3d.hasPaint('late'));
  assert.equal(at('late', 0.3, 0.3), RED);
  assert.equal(room.log.filter((m) => m.t === 'get').length, 1, 'asked for once');
  assert.deepEqual(surfacePaint3d.pixels(targetOf('late')).look, surfacePaint3d.pixels(targetOf('o3')).look);
  scene3dSync.leave();
});

test('strokes made without a connection go to the room afterwards, over what others did', async () => {
  const room = makeRoom();
  await enter('c4', room);
  paint('o4', '#ff0000', 0.2, 0.2);
  await until('it has paint', () => room.heads.has('o4'));
  await wait(50);
  scene3dSync.setRoom(null, null);
  paint('o4', '#00ff00', 0.6, 0.6);
  await someone(room, 'o4', [0, 0, 255], 0.4, 0.4);
  await wait(30);
  await enter('c4', room);
  await until('mine arrives', () => room.log.some((m, i) => i > 2 && m.t === 'paint' && !m.whole));
  await wait(80);
  for (const [x, colour] of [[0.2, RED], [0.6, '0,255,0'], [0.403, BLUE]] as const) {
    assert.equal(await room.colour('o4', x, x), colour);
    assert.equal(at('o4', x, x), colour);
  }
  scene3dSync.leave();
});

test('3D layers: a change goes out as that layer, never as the canvas\'s own scene', async () => {
  const room = makeRoom(), scenes: unknown[] = [];
  scene3dStore.open('c5', 800, 600);
  scene3dStore.setUnifiedPerspective(false);
  scene3dStore.setLayerScene('L1', { ...scene3dStore.get(), objects: [] });
  scene3dStore.setActiveLayer('L1');
  scene3dSync.setRoom('c5', (_id, scene) => scenes.push(scene), { role: 'server', ask: room.ask, tell: () => undefined });
  scene3dSync.receive('c5', null);
  await until('the room answers', () => room3d.live);
  scene3dStore.update((d) => { d.camera.height = 3; });
  await until('the layer goes out', () => room.log.some((m) => m.t === 'layer' && (m.scene.camera as { height: number }).height === 3));
  await wait(120);
  assert.equal(scenes.length, 0, 'the canvas\'s own scene did not change');
  const sent = room.log.length, own = scene3dStore.getOwnRevision('L1');
  const theirs = (room.log.findLast((m) => m.t === 'layer') as Extract<Room3DMessage, { t: 'layer' }>).scene;
  scene3dSync.receive3D('c5', { t: 'layer', layerId: 'L1', scene: { ...theirs, camera: { ...(theirs.camera as object), height: 5 } } });
  assert.equal(scene3dStore.getForLayer('L1').camera.height, 5);
  assert.equal(scene3dStore.getOwnRevision('L1'), own, 'the one who changed it draws the picture');
  await wait(150);
  assert.equal(room.log.length, sent, 'and it is not sent back');
  scene3dSync.leave();
});
