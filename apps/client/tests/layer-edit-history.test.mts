import assert from 'node:assert/strict';
import test from 'node:test';
import { HostAuthoritySequencer } from '../src/engine/p2p/p2pStarProtocol';
import { convertLayerType, type LayerModel } from '@atelier/shared';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import { LayerEditHistory, layerPropsChange, ordersWithLaterLayers, reorderedLayout, resolveLayerProps } from '../src/engine/layerEditHistory';
import { layoutOf } from '../src/engine/snapshotRestore';

const layer = (id: string, patch: Partial<LayerModel> = {}): LayerModel => ({
  id, canvasId: 'c', ownerId: 'me', name: id, layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
  sortOrder: 10, parentId: null, meta: null, ...patch,
} as LayerModel);

function setup(layers: LayerModel[]) {
  const undo = new ScopedUndoManager();
  const state = { layers, now: 1000 };
  const history = new LayerEditHistory({
    undo: () => undo, userId: () => 'me', layers: () => state.layers, layoutOf, onChange: () => {}, now: () => state.now,
  });
  const set = (id: string, patch: Partial<LayerModel>) => {
    history.recordProps(id, patch);
    state.layers = state.layers.map((l) => (l.id === id ? { ...l, ...patch } : l));
  };
  const back = () => undo.undoGroup('me', () => true).map((op) => op);
  return { undo, history, state, set, back };
}

test('a slider drag is one step with the first and the last value', () => {
  const { undo, history, set, back } = setup([layer('a')]);
  history.beginGesture('pointer');
  for (const opacity of [0.9, 0.7, 0.4]) set('a', { opacity });
  assert.equal(undo.getUndoCount('me'), 1);
  history.beginGesture('pointer');
  set('a', { opacity: 0.2 });
  assert.equal(undo.getUndoCount('me'), 2);
  assert.deepEqual(back()[0].propsBefore, { opacity: 0.4 });
  const [op] = back();
  assert.deepEqual([op.propsBefore, op.propsAfter], [{ opacity: 1 }, { opacity: 0.4 }]);
});

test('keys close together on one setting are one step, later or on another setting not', () => {
  const { undo, history, state, set } = setup([layer('a')]);
  for (const opacity of [0.9, 0.8]) { history.beginGesture('key'); state.now += 200; set('a', { opacity }); }
  assert.equal(undo.getUndoCount('me'), 1);
  history.beginGesture('key'); state.now += 200; set('a', { clipToBelow: true });
  assert.equal(undo.getUndoCount('me'), 2);
  history.beginGesture('key'); state.now += 5000; set('a', { clipToBelow: false });
  assert.equal(undo.getUndoCount('me'), 3);
});

test('settings inside meta come back one by one, not the whole object', () => {
  const a = layer('a', { meta: { effects: { border: 1, glow: 2 }, live: { hash: 'x' } } as unknown as LayerModel['meta'] });
  const change = layerPropsChange(a, { meta: { effects: { border: 5, glow: 2 }, live: { hash: 'x' } } as unknown as LayerModel['meta'] })!;
  assert.deepEqual(change.before, { metaPatch: { 'effects.border': 1 } });
  const now = { meta: { effects: { border: 5, glow: 9 }, live: { hash: 'y' } } } as unknown as LayerModel;
  assert.deepEqual(resolveLayerProps(now, change.before).meta, { effects: { border: 1, glow: 9 }, live: { hash: 'y' } });
  assert.equal(layerPropsChange(a, { meta: a.meta, name: 'a' }), null);
});

test('a setting that was not there goes away again', () => {
  const change = layerPropsChange(layer('a'), { meta: { paletteColor: { color: 'red' } } as unknown as LayerModel['meta'] })!;
  assert.equal(resolveLayerProps({ meta: change.after.metaPatch as never }, change.before).meta, null);
});

test('a noted new layer gives its place to the op with its pixels; settings right after belong to it', () => {
  const { undo, history, state, set } = setup([layer('a')]);
  history.beginGesture('pointer');
  const b = layer('b', { sortOrder: 20 });
  history.recordCreated(b);
  state.layers = [...state.layers, b];
  set('b', { opacity: 0.5 });
  undo.push({ opId: 'x', userId: 'me', layerId: 'b', opType: 'STROKE', beforeTiles: [], afterTiles: [], timestamp: 1, layerCreated: { model: b } });
  const step = undo.latestStep();
  assert.deepEqual(step.ops.map((op) => op.opId), ['x']);
  assert.ok(step.groupId);
  history.beginGesture('pointer');
  set('b', { opacity: 1 });
  assert.equal(undo.getUndoCount('me'), 2);
});

test('an action over several layers is one step, also what it sends afterwards', async () => {
  const { undo, history, state, set } = setup([layer('a'), layer('b', { sortOrder: 20 })]);
  history.beginGesture('pointer');
  await history.asOneStep(async () => {
    const g = layer('g', { sortOrder: 30, layerType: 'group' });
    history.recordCreated(g);
    set('a', { parentId: 'g' });
    state.layers = [...state.layers, g];
    set('b', { parentId: 'g' });
  });
  history.recordOrder(['b', 'a', 'g']);
  assert.equal(undo.getUndoCount('me'), 1);
  const move = undo.latestStep().ops.find((op) => op.layoutAfter)!;
  assert.deepEqual(move.layoutBefore!.map((l) => [l.id, l.parentId]), [['a', null], ['b', null], ['g', null]]);
  assert.deepEqual(move.layoutAfter!.map((l) => [l.id, l.parentId]), [['b', 'g'], ['a', 'g'], ['g', null]]);
});

test('layers made one after another in a step are all in its order', async () => {
  const { undo, history, state, set } = setup([layer('a'), layer('b', { sortOrder: 20 })]);
  history.beginGesture('pointer');
  await history.asOneStep(async () => {
    for (const [id, sortOrder, group] of [['a', 15, 'ga'], ['b', 25, 'gb']] as const) {
      const g = layer(group, { sortOrder, layerType: 'group' });
      history.recordCreated(g);
      state.layers = [...state.layers, g];
      set(id, { parentId: group });
    }
  });
  const move = undo.latestStep().ops.find((op) => op.layoutAfter)!;
  assert.deepEqual(move.layoutAfter!.map((l) => [l.id, l.parentId]), [['a', 'ga'], ['ga', null], ['b', 'gb'], ['gb', null]]);
});

test('an order that leaves layers out keeps them above their neighbour', () => {
  const layout = ['a', 'b', 'c'].map((id) => ({ id, parentId: null }));
  assert.deepEqual(reorderedLayout(layout, ['c', 'a']).map((l) => l.id), ['c', 'a', 'b']);
});

test('dragging on after an undo leaves nothing to redo', () => {
  const { undo, history, set, back } = setup([layer('a')]);
  history.beginGesture('pointer');
  set('a', { opacity: 0.5 });
  history.beginGesture('pointer');
  set('a', { opacity: 0.4 });
  back();
  assert.ok(undo.canRedo('me'));
  set('a', { opacity: 0.3 });
  assert.equal(undo.canRedo('me'), false);
});

test('making a text layer ordinary pixels can go back, and keeps what is not text', () => {
  const text = layer('t', { layerType: 'text', meta: { text: { content: 'Hi' }, paletteColor: '#ff0000' } as LayerModel['meta'] });
  const flat = convertLayerType(text, 'raster', undefined)!;
  assert.deepEqual(flat, { layerType: 'raster', meta: { paletteColor: '#ff0000' } });
  const { before } = layerPropsChange(text, { layerType: 'raster' })!;
  const back = resolveLayerProps({ ...text, ...flat }, before);
  assert.deepEqual(convertLayerType({ ...text, ...flat }, back.layerType, back.meta), { layerType: 'text', meta: { paletteColor: '#ff0000', text: { content: 'Hi' } } });
  assert.equal(convertLayerType(layer('r'), 'text', null), null, 'a painted layer does not become text by itself');
});

test('a step knows the layer and frame that were on screen before it', () => {
  const undo = new ScopedUndoManager();
  let time = 4;
  const history = new LayerEditHistory({
    undo: () => undo, userId: () => 'me', layers: () => [layer('a')], layoutOf, onChange: () => {}, view: () => ({ layerId: 'a', time }),
  });
  history.beginGesture('pointer');
  time = 0; // the action moved the playhead
  history.recordProps('a', { opacity: 0.5 });
  assert.deepEqual(history.viewOf(undo.latestStep().groupId), { layerId: 'a', time: 4 });
});

test('a direct room turns text into pixels and back', () => {
  const canvas = { id: 'c', width: 100, height: 100 } as any;
  const text = { id: 't', canvasId: 'c', name: 'T', layerType: 'text', ownerId: 'me', meta: { text: { content: 'Hi' }, tag: 1 } } as any;
  const room = new HostAuthoritySequencer({ canvas, layers: [text], hostPeerId: 'p', hostUserId: 'me', hostDisplayName: 'Me' });
  const after = (patch: any) => room.applyUpdateLayer('me', 'Me', { layerId: 't', patch })!.layers.find((l) => l.id === 't')!;
  const flat = after({ layerType: 'raster' });
  assert.equal(flat.layerType, 'raster');
  assert.equal(flat.meta?.text, undefined);
  const back = after({ layerType: 'text', meta: text.meta });
  assert.equal(back.layerType, 'text');
  assert.deepEqual(back.meta?.text, { content: 'Hi' });
  assert.equal(after({ layerType: 'group' }).layerType, 'text');
});

test('redo: an order waits only for the layers it names', () => {
  const made = (id: string) => ({ layerCreated: { model: layer(id) } });
  const order = (...ids: string[]) => ({ layoutAfter: ids.map((id) => ({ id, parentId: null })) });
  // 跨格自動上色 on a cel of one layer: folder, line art into it, then the colour layer right under the line art
  assert.deepEqual(ordersWithLaterLayers([made('folder'), order('line', 'folder'), made('paint')]), [], 'the colour layer stays where it is made');
  const late = order('a', 'mask', 'b');
  assert.deepEqual(ordersWithLaterLayers([late, made('mask'), made('other')]), [late]);
});

test('a new layer not in the list yet has its place, not that of the layer whose number it took', () => {
  // As in a direct room: the host answers with the number, the list with everyone moved up comes later
  const { undo, history, set } = setup([layer('a', { sortOrder: 2 }), layer('b', { sortOrder: 3 }), layer('c', { sortOrder: 4 })]);
  history.beginGesture('pointer');
  history.recordCreated(layer('folder', { layerType: 'group', sortOrder: 3 }));
  history.recordCreated(layer('other', { sortOrder: 4 }));
  set('a', { parentId: 'folder' });
  const move = undo.latestStep().ops.find((op) => op.layoutAfter)!;
  assert.deepEqual(move.layoutBefore!.map((l) => l.id), ['a', 'folder', 'other', 'b', 'c']);
  assert.deepEqual(move.layoutAfter!.map((l) => l.id), ['a', 'folder', 'other', 'b', 'c']);
});

test('layers made again one after another keep their neighbours', () => {
  // Undo of a step that made a cel and a layer in it; the redo gives both new ids
  const { undo } = setup([layer('a')]);
  const op = (id: string, over: string) => ({ opId: id, userId: 'me', layerId: id, opType: 'LAYER_CREATE', beforeTiles: [], afterTiles: [], timestamp: 1, layerCreated: { model: layer(id), over } });
  undo.push(op('cel', 'a'));
  undo.push(op('line', 'cel'));
  undo.remapLayer('cel', 'cel2');
  const over = undo.latestStep().ops.find((o) => o.layerId === 'line')!.layerCreated!.over;
  assert.equal(over, 'cel2');
});
