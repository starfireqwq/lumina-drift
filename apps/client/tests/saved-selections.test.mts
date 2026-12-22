import assert from 'node:assert/strict';
import test from 'node:test';
import { compressTileBuffer, type SelectionSnapshot } from '@atelier/shared';
import {
  MAX_SAVED_SELECTIONS, packSavedSelections, SavedSelectionStore, unpackSavedSelections, type SavedSelection,
} from '../src/engine/savedSelections.ts';
import { expandSelectionSnapshot } from '../src/engine/selectionMaskOps.ts';
import { estimateScopedUndoOpBytes, ScopedUndoManager } from '../src/engine/ScopedUndoManager.ts';
import { clearSelectionSlots, loadSelectionSlots } from '../src/utils/selectionSlots.ts';

const snapshot = (value = 255, over: Partial<SelectionSnapshot> = {}): SelectionSnapshot => ({
  width: 8, height: 8, bounds: { minX: 1, minY: 1, maxX: 2, maxY: 2 }, activePixelCount: 4,
  compression: 'raw', data: new Uint8Array([value, value, value, value]), ...over,
});
function setup(old: SavedSelection[] = []) {
  const rows = new Map<string, readonly SavedSelection[]>();
  const state = { full: false, cleared: [] as string[] };
  const storage = {
    get: async (id: string) => (rows.get(id) as SavedSelection[]) ?? null,
    put: async (id: string, items: readonly SavedSelection[]) => { if (state.full) throw new Error('full'); rows.set(id, items); },
    remove: async (id: string) => { rows.delete(id); },
  };
  const make = () => new SavedSelectionStore(storage, { load: () => (state.cleared.length ? [] : old), clear: (id) => { state.cleared.push(id); } });
  return { rows, state, make };
}
const names = (list: readonly SavedSelection[]) => list.map((s) => s.name).join();

test('selections can be saved, renamed, moved and deleted, and are there after a restart', async () => {
  const { make } = setup();
  const store = make();
  for (const name of ['a', 'b', 'c']) await store.add('one', name, snapshot());
  assert.equal(names(store.list('one')), 'c,b,a');
  const [c, b, a] = store.list('one');
  await store.rename('one', b.id, '  頭髮  ');
  await store.move('one', a.id, -1);
  assert.equal(names(store.list('one')), 'c,a,頭髮');
  assert.equal(await store.move('one', c.id, -1), null);
  assert.equal(await store.rename('one', c.id, 'c'), null);
  await store.remove('one', c.id);
  assert.equal(names(await make().load('one')), 'a,頭髮');
  assert.deepEqual(await make().load('two'), []);
});

test('changes made at the same time all count, and each can be undone and redone', async () => {
  const { make } = setup();
  const store = make();
  const changes = await Promise.all(['a', 'b', 'c'].map((name) => store.add('one', name, snapshot())));
  assert.equal(names(store.list('one')), 'c,b,a');
  const last = changes[2];
  assert.ok(typeof last === 'object');
  await store.replace('one', last.before);
  assert.equal(names(store.list('one')), 'b,a');
  await store.replace('one', last.after);
  assert.equal(names(await make().load('one')), 'c,b,a');

  const undo = new ScopedUndoManager();
  const op = { opId: '1', userId: 'me', layerId: '', opType: 'SAVED_SELECTIONS', beforeTiles: [], afterTiles: [], savedSelections: last, timestamp: 1 };
  assert.equal(estimateScopedUndoOpBytes({ ...op } as never) - estimateScopedUndoOpBytes({ ...op, savedSelections: undefined } as never), 4);
  undo.push(op as never);
  assert.equal(undo.undoGroup('me', (_id, candidate) => Boolean(candidate?.savedSelections)).length, 1);
  assert.equal(undo.redoGroup('me', (_id, candidate) => Boolean(candidate?.savedSelections)).length, 1);
});

test('what cannot be saved says why and leaves the list alone', async () => {
  const { make, state } = setup();
  const store = make();
  assert.equal(await store.add('one', 'x', null), 'empty');
  assert.equal(await store.add('one', 'x', snapshot(255, { data: new Uint8Array(7 * 1024 * 1024) })), 'too_large');
  for (let i = 0; i < MAX_SAVED_SELECTIONS; i++) await store.add('one', `${i}`, snapshot());
  assert.equal(await store.add('one', 'x', snapshot()), 'full');
  state.full = true;
  const { id } = store.list('one')[0];
  await assert.rejects(store.remove('one', id));
  assert.equal(store.list('one')[0].id, id);
  state.full = false;
  assert.ok(await store.remove('one', id), 'works again afterwards');
});

test('selections kept by older versions move over once, and only when they could be written', async () => {
  const older = [{ id: 'slot_1', name: 'old', savedAt: '', snapshot: snapshot() }];
  const { make, state } = setup(older);
  state.full = true;
  assert.equal(names(await make().load('one')), 'old');
  assert.deepEqual(state.cleared, []);
  state.full = false;
  await make().load('one');
  assert.deepEqual(state.cleared, ['one']);
  assert.equal(names(await make().load('one')), 'old');
});

test('the old storage format is still read, and damaged data is not', () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } as unknown as Storage;
  kept.set('atelier_selection_slots:one', JSON.stringify([{ id: 's', name: '頭髮', savedAt: 'x', width: 8, height: 8, bounds: { minX: 1, minY: 1, maxX: 2, maxY: 2 }, activePixelCount: 4, compression: 'raw', data: btoa('\xff\xff\xff\xff') }, { id: 3 }]));
  const [slot, ...rest] = loadSelectionSlots('one', storage);
  assert.equal(rest.length, 0);
  assert.deepEqual(slot.snapshot, snapshot());
  kept.set('atelier_selection_slots:bad', '{not json');
  assert.deepEqual(loadSelectionSlots('bad', storage), []);
  clearSelectionSlots('one', storage);
  assert.deepEqual(loadSelectionSlots('one', storage), []);
});

test('a project file brings them back the same under new ids, without the damaged ones', () => {
  const soft = new Uint8Array(4096).map((_, i) => i % 251);
  const packed = compressTileBuffer(soft, 'lz4');
  const items: SavedSelection[] = [
    { id: 'a', name: '柔邊', savedAt: 'now', snapshot: { width: 100, height: 90, bounds: { minX: 3, minY: 5, maxX: 66, maxY: 68 }, activePixelCount: 4000, compression: packed.compression as 'lz4', data: packed.data } },
    { id: 'b', name: 'b', savedAt: 'now', snapshot: snapshot(77) },
  ];
  const file = JSON.parse(JSON.stringify(packSavedSelections(items)));
  const back = unpackSavedSelections([...file, null, { ...file[1], data: '%%' }, { ...file[1], data: btoa('x') }, { ...file[1], bounds: { minX: 0, minY: 0, maxX: 900, maxY: 2 } }]);
  assert.deepEqual(back.map((s) => [s.name, s.savedAt, s.snapshot]), items.map((s) => [s.name, s.savedAt, { ...s.snapshot, data: new Uint8Array(s.snapshot.data) }]));
  assert.ok(back.every((s) => s.id !== 'a' && s.id !== 'b'));
  assert.deepEqual(unpackSavedSelections('nonsense'), []);
  const full = expandSelectionSnapshot(back[0].snapshot, 100, 90);
  assert.equal(full.data[5 * 100 + 3 + 9], soft[9]);
});

test('a selection from a bigger canvas is cut at the edge', () => {
  const half = expandSelectionSnapshot(snapshot(), 2, 8);
  assert.equal(half.activePixelCount, 2);
  assert.deepEqual(half.bounds, { minX: 1, minY: 1, maxX: 1, maxY: 2 });
  assert.equal(expandSelectionSnapshot(snapshot(), 1, 1).activePixelCount, 0);
});
