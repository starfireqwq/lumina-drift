import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OfflineSessionStore } from '../src/services/offlineStore.ts';
import { SessionJournal } from '../src/services/sessionJournal.ts';
import { OUTBOX_WAIT_MS, UnsyncedOutbox, type OutboxRow, type OutboxStorage } from '../src/services/unsyncedOutbox.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function memoryLocks() {
  const held = new Set<string>();
  return {
    held,
    request: (name: string, cb: () => Promise<unknown>) => { held.add(name); return cb(); },
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
  };
}

test('a session that never closed is reported once, with the canvases it edited', async () => {
  const storage = memoryStorage();
  const locks = memoryLocks();
  const crashed = new SessionJournal(storage, locks, 'a');
  crashed.noteEdit('local_1');
  crashed.noteEdit('local_2');
  crashed.noteEdit('local_1');
  locks.held.delete('lumina-session-a');

  const next = new SessionJournal(storage, locks, 'b');
  const found = await next.findCrashed();
  assert.deepEqual(found.canvasIds, ['local_1', 'local_2']);
  found.forget();
  assert.deepEqual((await next.findCrashed()).canvasIds, []);
});

test('a closed session, an open second tab and a session without edits are not crashes', async () => {
  const storage = memoryStorage();
  const locks = memoryLocks();
  const closed = new SessionJournal(storage, locks, 'closed');
  closed.noteEdit('local_1');
  closed.markClean();
  locks.held.delete('lumina-session-closed');
  new SessionJournal(storage, locks, 'open-tab').noteEdit('local_2');
  new SessionJournal(storage, locks, 'idle');
  locks.held.delete('lumina-session-idle');

  assert.deepEqual((await new SessionJournal(storage, locks, 'now').findCrashed()).canvasIds, []);
  assert.ok(storage.getItem('lumina_session_open-tab'), 'the note of a tab that is still open stays');
});

test('drawing again after a phone put the app in the background counts as unsaved work again', async () => {
  const storage = memoryStorage();
  const locks = memoryLocks();
  const s = new SessionJournal(storage, locks, 'phone');
  s.noteEdit('local_1');
  s.markClean();
  s.noteEdit('local_1');
  locks.held.delete('lumina-session-phone');
  assert.deepEqual((await new SessionJournal(storage, locks, 'next').findCrashed()).canvasIds, ['local_1']);
});

const scope = { origin: 'http://room', userId: 'u1', canvasId: 'c1' };
function memoryOutbox() {
  const rows = new Map<string, OutboxRow>();
  const storage: OutboxStorage = {
    put: async (list) => list.forEach((r) => rows.set(r.id, r)),
    remove: async (ids) => ids.forEach((id) => rows.delete(id)),
    load: async (prefix) => [...rows.values()].filter((r) => r.id.startsWith(prefix)),
  };
  return { rows, storage };
}

test('only edits the server has not answered in time are stored, and an echo removes them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { rows, storage } = memoryOutbox();
  let now = 1000;
  const box = new UnsyncedOutbox(storage, 's1', () => now);
  box.track(scope, 'op_commit', 'op1', { n: 1 });
  box.ack('c1', 'op1');
  now += OUTBOX_WAIT_MS;
  await box.flush();
  assert.equal(rows.size, 0, 'a healthy connection writes nothing');

  box.track(scope, 'op_commit', 'op2', { n: 2 });
  box.track(scope, 'tile_patch', 'op3', { n: 3 });
  box.track({ ...scope, canvasId: 'c2' }, 'op_commit', 'other', { n: 4 });
  now += OUTBOX_WAIT_MS;
  await box.flush();
  assert.equal(rows.size, 3);
  box.ack('c1', 'op3');
  await box.flush();
  assert.deepEqual([...rows.values()].map((r) => r.opId), ['other'], 'an echo settles the earlier edits of that room only');
});

test('a rejected edit answers the oldest one waiting in that room', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { rows, storage } = memoryOutbox();
  const box = new UnsyncedOutbox(storage, 's1', () => 1000);
  box.track(scope, 'op_commit', 'op1', {});
  box.track(scope, 'op_commit', 'op2', {});
  box.reject('c1');
  await box.flush(true);
  assert.deepEqual([...rows.values()].map((r) => r.opId), ['op2']);
});

test('leftovers come back in order, for this room and painter, and never from a page still open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { rows, storage } = memoryOutbox();
  let now = 1000;
  const dead = new UnsyncedOutbox(storage, 'dead', () => now);
  const live = new UnsyncedOutbox(storage, 'live', () => now);
  dead.track(scope, 'op_commit', 'op1', {});
  now += 5;
  live.track(scope, 'op_commit', 'open-tab', {});
  dead.track(scope, 'tile_patch', 'op2', {});
  dead.track({ ...scope, userId: 'u2' }, 'op_commit', 'someone-else', {});
  await dead.flush(true);
  await live.flush(true);

  const next = new UnsyncedOutbox(storage, 'next', () => now);
  const left = await next.leftovers(scope, new Set(['next', 'live']));
  assert.deepEqual(left.map((r) => r.opId), ['op1', 'op2']);
  await next.discard(left);
  assert.deepEqual([...rows.values()].map((r) => r.opId).sort(), ['open-tab', 'someone-else']);

  now += 40 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await next.leftovers(scope, new Set(['next'])), [], 'month-old edits are dropped');
});

test('the first stroke after opening a project is stored within about a second, not after the settle time', async (t) => {
  const g = globalThis as any;
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  t.after(() => { if (!hadWindow) delete g.window; });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const saves: string[] = [];
  t.mock.method(OfflineSessionStore, 'persistRecordNow', async (id: string) => void saves.push(id));
  const layer = { id: 'old', name: 'L', layerType: 'raster', sortOrder: 10 } as any;
  const { canvas, layers } = await OfflineSessionStore.bulkRestoreProject({
    canvas: { title: 'Opened', width: 256, height: 256 },
    layers: [layer],
    tilesByOldLayerId: new Map(),
  });
  t.mock.timers.tick(100);
  assert.equal(saves.length, 0, 'opening alone still waits for the picture to settle');
  const edits: string[] = [];
  const unsubscribe = OfflineSessionStore.subscribeEdits((id) => edits.push(id));
  OfflineSessionStore.commitLocalOp(canvas.id, layers[0].id, 'STROKE', {});
  unsubscribe();
  t.mock.timers.tick(1_000);
  assert.deepEqual(saves, [canvas.id]);
  assert.deepEqual(edits, [canvas.id]);
  await OfflineSessionStore.deleteCanvas(canvas.id);
});

test('a recovered canvas can be copied under a new id with its pixels', async (t) => {
  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const { canvas, layers } = await OfflineSessionStore.createCanvas({ title: 'Work', width: 128, height: 128 });
  const data = new Uint8Array(64 * 64 * 4).fill(200);
  OfflineSessionStore.commitLocalTilePatch(canvas.id, layers[0].id, [
    { col: 0, row: 0, x: 0, y: 0, width: 64, height: 64, compression: 'none', data, byteLength: data.byteLength } as any,
  ]);
  const { canvas: copy } = await OfflineSessionStore.duplicateCanvas(canvas.id, 'Work copy');
  t.after(async () => {
    await OfflineSessionStore.deleteCanvas(canvas.id);
    await OfflineSessionStore.deleteCanvas(copy.id);
  });
  assert.notEqual(copy.id, canvas.id);
  assert.equal(copy.title, 'Work copy');
  const { bundle } = await OfflineSessionStore.getSnapshot(copy.id);
  const tiles = bundle.layers.flatMap((l) => l.tiles);
  assert.equal(tiles.length, 1);
  assert.equal(OfflineSessionStore.getCanvasFilePath(copy.id), null);
});
