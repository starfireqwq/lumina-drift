import assert from 'node:assert/strict';
import test from 'node:test';
import { compressTileBuffer, tileToRgba, type LayerModel, type TileData } from '@atelier/shared';
import type { SnapshotLayer } from '../src/engine/canvasSnapshots';
import { fitTiles, mergeLayout, planSnapshotRestore, sameData, type SnapshotSkipReason } from '../src/engine/snapshotRestore';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import { applyLayerLayout } from '../src/components/workspace/useCanvasSnapshots';

const L = (id: string, sortOrder: number, extra: Partial<LayerModel> = {}): LayerModel => ({
  id, name: id, sortOrder, layerType: 'raster', parentId: null, opacity: 1, isVisible: true, blendMode: 'normal', clipToBelow: false, alphaLocked: false, isLocked: false, ...extra,
}) as LayerModel;
const kept = (...models: LayerModel[]): SnapshotLayer[] => models.map((model) => ({ model, tiles: [] }));
const plan = (then: LayerModel[], live: LayerModel[], opts: { changed?: string[]; blocked?: (l: LayerModel) => SnapshotSkipReason | null } = {}) =>
  planSnapshotRestore({ then: kept(...then), live, changedContent: new Set(opts.changed), blocked: opts.blocked ?? (() => null) });
const order = (p: ReturnType<typeof plan>) => p.layout.map((l) => (l.parentId ? `${l.parentId}/${l.id}` : l.id));

test('an unchanged canvas has nothing to restore', () => {
  const layers = [L('a', 1), L('g', 2, { layerType: 'group' }), L('b', 3, { parentId: 'g' })];
  const p = plan(layers, layers.map((l) => ({ ...l, sortOrder: l.sortOrder * 10, meta: null } as LayerModel)));
  assert.deepEqual([p.create, p.remove, p.props, p.content, p.rows, p.skipped, p.layoutChanged], [[], [], [], [], [], [], false]);
});

test('deleted, added, reordered, repainted and changed layers are all found', () => {
  const p = plan(
    [L('a', 1), L('b', 2, { blendMode: 'multiply' }), L('c', 3), L('d', 4)],
    [L('c', 1), L('b', 2, { blendMode: 'screen' }), L('a', 3), L('new', 4)],
    { changed: ['c'] },
  );
  assert.deepEqual(p.create.map((l) => l.model.id), ['d']);
  assert.deepEqual(p.remove.map((l) => l.id), ['new']);
  assert.deepEqual(p.props, [{ layerId: 'b', before: { blendMode: 'screen' }, after: { blendMode: 'multiply' } }]);
  assert.deepEqual(p.content, ['c']);
  assert.equal(p.layoutChanged, true);
  assert.deepEqual(order(p), ['a', 'b', 'c', 'd']);
  assert.deepEqual(Object.fromEntries(p.rows.map((r) => [r.id, r.changes])), { b: ['settings'], c: ['content'], d: ['added'], new: ['removed'] });
});

test('locked layers and those of others stay, with the reason, wherever they are', () => {
  const p = plan(
    [L('a', 1), L('g', 2, { layerType: 'group' }), L('b', 3, { parentId: 'g' })],
    [L('a', 1, { opacity: 0.5, isLocked: true }), L('b', 2), L('mine', 3), L('theirs', 4)],
    { blocked: (l) => (l.isLocked ? 'locked' : l.id === 'theirs' ? 'permission' : null) },
  );
  assert.deepEqual(p.skipped, [{ id: 'a', name: 'a', reason: 'locked' }, { id: 'theirs', name: 'theirs', reason: 'permission' }]);
  assert.deepEqual(p.props, []);
  assert.deepEqual(p.remove.map((l) => l.id), ['mine']);
  assert.ok(order(p).includes('g/b'));
  assert.ok(order(p).includes('theirs'));
  // Only what differs is named: a locked layer that is as it was needs no word
  assert.deepEqual(plan([L('a', 1)], [L('a', 1, { isLocked: true })], { blocked: () => 'locked' }).skipped, []);
});

test('a folder comes back before what was in it, and takes what was added to it along', () => {
  const p = plan(
    [L('x', 1), L('g', 2, { layerType: 'group' }), L('in', 3, { parentId: 'g' }), L('m', 4, { layerType: 'mask', parentId: 'in' })],
    [L('x', 1), L('g2', 2, { layerType: 'group' }), L('y', 3, { parentId: 'g2' })],
  );
  assert.deepEqual(p.create.map((l) => l.model.id), ['g', 'in', 'm']);
  assert.deepEqual(p.remove.map((l) => l.id), ['g2']);
  assert.deepEqual(p.rows.map((r) => r.id).sort(), ['g', 'g2', 'in', 'y']);
});

test('a mask is part of its layer', () => {
  const mask = L('m', 2, { layerType: 'mask', parentId: 'a' });
  const gone = plan([L('a', 1), mask], [L('a', 1)]);
  assert.deepEqual([gone.create.map((l) => l.model.id), gone.rows], [['m'], [{ id: 'a', name: 'a', changes: ['content'] }]]);
  const extra = plan([L('a', 1)], [L('a', 1), mask]);
  assert.deepEqual([extra.remove.map((l) => l.id), extra.rows], [['m'], [{ id: 'a', name: 'a', changes: ['content'] }]]);
  // Locked: neither
  assert.deepEqual(plan([L('a', 1), mask], [L('a', 1)], { blocked: () => 'locked' }).create, []);
});

test('layers the order does not know keep their place', () => {
  const at = (id: string, parentId: string | null = null) => ({ id, parentId });
  assert.deepEqual(mergeLayout([at('a'), at('gone'), at('b')], [at('b'), at('new'), at('a')]).map((l) => l.id), ['a', 'b', 'new']);
  assert.deepEqual(mergeLayout([at('a', 'gone')], [at('a')]), [at('a')]);
});

test('settings compare by value', () => {
  assert.ok(sameData({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2], d: undefined }, a: 1 }));
  assert.ok(sameData(null, undefined));
  assert.ok(!sameData({ a: [1, 2] }, { a: [2, 1] }));
});

test('paint kept from another canvas size is cut or continued at the edge', () => {
  const rgba = new Uint8Array(256 * 256 * 4).fill(9);
  const { compression, data } = compressTileBuffer(rgba, 'lz4');
  const tile: TileData = { col: 1, row: 0, width: 256, height: 256, compression, data, byteLength: data.byteLength };
  assert.equal(fitTiles([tile], 512, 256)[0], tile);
  const [cut] = fitTiles([tile], 300, 100);
  assert.deepEqual([cut.width, cut.height, tileToRgba(cut).every((v) => v === 9)], [44, 100, true]);
  assert.deepEqual(fitTiles([tile], 256, 256), []);
  const [wider] = fitTiles([cut], 512, 256);
  assert.deepEqual([wider.width, wider.height, tileToRgba(wider)[43 * 4], tileToRgba(wider)[44 * 4]], [256, 256, 9, 0]);
});

test('the undo record of an order follows layers that come back under a new id', () => {
  const history = new ScopedUndoManager();
  history.push({
    opId: 'o', userId: 'u', layerId: 'a', opType: 'LAYER_ORDER', beforeTiles: [], afterTiles: [], timestamp: 1,
    layoutBefore: [{ id: 'g', parentId: null }, { id: 'a', parentId: 'g' }], layoutAfter: [{ id: 'a', parentId: null }],
  });
  history.remapLayer('g', 'g2');
  history.remapLayer('a', 'a2');
  const [op] = history.inspect().undo;
  assert.deepEqual([op.layoutBefore, op.layoutAfter], [[{ id: 'g2', parentId: null }, { id: 'a2', parentId: 'g2' }], [{ id: 'a2', parentId: null }]]);
});

test('an order is applied through the layer list, folders that trade places included', async () => {
  const layersRef = { current: [L('g1', 1, { layerType: 'group' }), L('g2', 2, { layerType: 'group', parentId: 'g1' }), L('a', 3)] };
  const inGroup = (id: string): string[] => layersRef.current.filter((l) => l.parentId === id).flatMap((l) => [l.id, ...inGroup(l.id)]);
  await applyLayerLayout({
    layersRef, canManageLayer: () => true,
    onUpdateLayerProps: (id, patch) => {
      assert.ok(!patch.parentId || !inGroup(id).includes(patch.parentId), 'a folder never goes into itself');
      layersRef.current = layersRef.current.map((l) => (l.id === id ? { ...l, ...patch } : l));
    },
    onReorderLayer: (_id, _to, ids) => { layersRef.current = layersRef.current.map((l) => ({ ...l, sortOrder: ids!.indexOf(l.id) })); },
    waitForLayerState: async (ready) => ready(),
  }, [{ id: 'a', parentId: 'g1' }, { id: 'g1', parentId: 'g2' }, { id: 'g2', parentId: null }]);
  assert.deepEqual(Object.fromEntries(layersRef.current.map((l) => [l.id, l.parentId])), { g1: 'g2', g2: null, a: 'g1' });
});
