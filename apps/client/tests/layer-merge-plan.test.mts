import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayerModel } from '@atelier/shared';
import { planLayerMerge, solveLayerMergePixels } from '../src/components/workspace/layerMergePlan.ts';

const layer = (id: string, sortOrder: number, options: Partial<LayerModel> = {}): LayerModel => ({
  id, sortOrder, name: id, canvasId: 'canvas', ownerId: 'me', parentId: null,
  layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true,
  isLocked: false, alphaLocked: false, clipToBelow: false, isPublic: false,
  aclMode: 'owner_only', createdAt: sortOrder, updatedAt: sortOrder, ...options,
});
const canManage = ({ ownerId }: LayerModel) => ownerId === 'me';

test('orders sibling sources and keeps the top selected slot, including a gap', () => {
  const layers = [layer('top', 40), layer('gap', 30), layer('middle', 20), layer('bottom', 10)];
  const plan = planLayerMerge(layers, ['top', 'bottom', 'middle'], canManage);
  assert.equal(plan.kind, 'flatten');
  assert.equal(plan.target.id, 'top');
  assert.deepEqual(plan.sources.map(({ id }) => id), ['bottom', 'middle']);
  assert.deepEqual([...plan.removedIds], ['bottom', 'middle', 'top']);
  assert.equal(plan.anchorId, 'top');
  assert.equal(plan.parentId, null);
  assert.equal(plan.normalRun, false);
  const adjacent = planLayerMerge(layers, ['middle', 'bottom'], canManage);
  assert.equal(adjacent.kind, 'flatten');
  assert.equal(adjacent.normalRun, true);
});

test('uses the highest branch in the closest common folder for a cross-group selection', () => {
  const group = (id: string, order: number, parentId: string | null) => layer(id, order, { layerType: 'group', parentId });
  const layers = [
    layer('a', 10, { parentId: 'left' }), group('left', 20, 'outer'),
    layer('b', 30, { parentId: 'right' }), layer('kept', 40, { parentId: 'right' }), group('right', 50, 'outer'),
    group('outer', 60, null),
  ];
  const plan = planLayerMerge(layers, ['a', 'b'], canManage);
  assert.equal(plan.kind, 'flatten');
  assert.equal(plan.parentId, 'outer');
  assert.equal(plan.anchorId, 'right');
  assert.deepEqual([...plan.removedIds], ['a', 'b']);
});

test('flattens nested groups and absorbs selections inside an already selected group', () => {
  const layers = [
    layer('art', 10, { parentId: 'nested' }),
    layer('nested', 20, { parentId: 'outer', layerType: 'group' }),
    layer('outer', 30, { layerType: 'group', opacity: 0.4 }),
    layer('other-art', 40, { parentId: 'other' }),
    layer('other', 50, { layerType: 'group' }),
  ];
  const single = planLayerMerge(layers, ['outer', 'nested', 'art'], canManage);
  assert.equal(single.kind, 'flatten');
  assert.deepEqual(single.groupIds, ['outer', 'nested']);
  assert.deepEqual(single.sources, []);
  assert.equal(single.anchorId, 'outer');
  const multiple = planLayerMerge(layers, ['outer', 'other'], canManage);
  assert.equal(multiple.kind, 'flatten');
  assert.deepEqual(multiple.groupIds, ['outer', 'nested', 'other']);
  assert.deepEqual([...multiple.removedIds], ['outer', 'nested', 'art', 'other', 'other-art']);
  assert.equal(multiple.anchorId, 'other');
});

test('bakes attached layer and group masks and rejects a directly selected mask', () => {
  const layers = [
    layer('art', 10, { parentId: 'group' }),
    layer('art-mask', 20, { layerType: 'mask', parentId: 'art' }),
    layer('group', 30, { layerType: 'group' }),
    layer('group-mask', 40, { layerType: 'mask', parentId: 'group', meta: { maskInverted: true } }),
  ];
  const plan = planLayerMerge(layers, ['group', 'art-mask'], canManage);
  assert.equal(plan.kind, 'flatten');
  assert.deepEqual([...plan.removedIds], ['group', 'art', 'art-mask', 'group-mask']);
  assert.deepEqual(planLayerMerge(layers, ['art-mask'], canManage), { kind: 'blocked', reason: 'mask' });
});

test('keeps single-layer merge down and rejects unsupported or unowned sources', () => {
  const art = layer('art', 10);
  assert.deepEqual(planLayerMerge([art], ['art'], canManage), { kind: 'down', target: art });
  assert.deepEqual(planLayerMerge([art], ['missing'], canManage), { kind: 'blocked', reason: 'empty' });
  for (const layerType of ['text', 'vector', 'adjustment'] as const) {
    const other = layer('other', 20, { layerType });
    const reason = layerType === 'adjustment' ? 'adjustment' : 'textVector';
    assert.deepEqual(planLayerMerge([art, other], ['art', 'other'], canManage), { kind: 'blocked', reason });
    if (layerType !== 'adjustment') {
      assert.equal(planLayerMerge([art, other], ['art', 'other'], canManage, () => true).kind, 'flatten');
    }
  }
  const group = layer('group', 30, { layerType: 'group' });
  const foreign = layer('foreign', 20, { parentId: 'group', ownerId: 'peer' });
  assert.deepEqual(planLayerMerge([group, foreign], ['group'], canManage), { kind: 'blocked', reason: 'owner' });
  const locked = layer('locked', 20, { parentId: 'group', isLocked: true });
  assert.deepEqual(planLayerMerge([group, locked], ['group'], canManage), { kind: 'blocked', reason: 'locked' });
  const clipped = layer('clipped', 40, { clipToBelow: true });
  assert.deepEqual(planLayerMerge([art, group, clipped], ['art', 'group'], canManage), { kind: 'blocked', reason: 'appearance' });
});

test('solves premultiplied pixels against opaque and translucent backdrops', () => {
  assert.deepEqual(solveLayerMergePixels(Uint8Array.of(35, 64, 26, 160), Uint8Array.of(70, 0, 20, 65), 1),
    Uint8Array.of(0, 64, 16, 128));
  assert.deepEqual(solveLayerMergePixels(Uint8Array.of(20, 90, 180, 255), Uint8Array.of(20, 90, 180, 255), 1,
    Uint8Array.of(10, 45, 90, 128)), Uint8Array.of(10, 45, 90, 128));
  assert.deepEqual(solveLayerMergePixels(Uint8Array.of(64, 0, 0, 64), new Uint8Array(4), 0.5),
    Uint8Array.of(128, 0, 0, 128));
  assert.equal(solveLayerMergePixels(Uint8Array.of(192, 0, 0, 192), new Uint8Array(4), 0.5), null);
  assert.equal(solveLayerMergePixels(Uint8Array.of(0, 0, 0, 0), Uint8Array.of(12, 4, 0, 255), 1), null);
});

test('never merges another artist\'s layer, mask or group member in a shared room', () => {
  const mine = layer('mine', 10);
  const theirs = layer('theirs', 20, { ownerId: 'peer' });
  assert.deepEqual(planLayerMerge([mine, theirs], ['mine', 'theirs'], canManage), { kind: 'blocked', reason: 'owner' });
  const theirMask = layer('theirMask', 11, { layerType: 'mask', parentId: 'mine', ownerId: 'peer' });
  const other = layer('other', 30);
  assert.deepEqual(planLayerMerge([mine, theirMask, other], ['mine', 'other'], canManage), { kind: 'blocked', reason: 'owner' });
  const outer = layer('outer', 50, { layerType: 'group' });
  const inner = layer('inner', 40, { layerType: 'group', parentId: 'outer' });
  const deep = layer('deep', 35, { parentId: 'inner', ownerId: 'peer' });
  assert.deepEqual(planLayerMerge([outer, inner, deep, other], ['outer', 'other'], canManage), { kind: 'blocked', reason: 'owner' });
});
