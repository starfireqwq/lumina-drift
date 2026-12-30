import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LayerModel } from '@atelier/shared';
import { animationDisplay, celEntriesOf, celOfLayer, folderCelsOf, MAX_HOLD } from '../src/engine/AnimationEngine';
import {
  compareNaturalNames, planBatchRenameAndOrder, planBatchSpecifyCels,
  planConvertLayersToAnimation, planInsertRemoveFrames,
} from '../src/engine/celBatchOps';

function layer(id: string, sortOrder: number, extra: Partial<LayerModel> = {}): LayerModel {
  return {
    id, name: id, sortOrder, parentId: null, canvasId: 'test', ownerId: 'me', layerType: 'raster',
    isVisible: true, opacity: 1, blendMode: 'normal', isLocked: false, alphaLocked: false,
    clipToBelow: false, aclMode: 'owner_only', isPublic: false, createdAt: 0, updatedAt: 0, ...extra,
  };
}
const folder = layer('f', 100, { layerType: 'group', meta: { animation: { fps: 24, holdLast: true } } });
const a = layer('a', 1, { parentId: 'f', meta: { cel: { hold: 2 } } });
const group = layer('g', 6, { parentId: 'f', layerType: 'group', meta: { cel: { unassigned: true, mark: 'key' } } });
const child = layer('ink', 5, { parentId: 'g' });
const ref = layer('r', 3, { parentId: 'f', meta: { cel: { ref: 'g', gapBefore: 1 } } });
const blank = layer('blank', 4, { parentId: 'f', meta: { cel: { ref: '' } } });
const mask = layer('mask', 8, { parentId: 'f', layerType: 'mask' });
const track = [folder, group, child, ref, blank, a, mask];
const view = { time: 0, activeFolderId: 'f', onion: null };
const visible = (layers: LayerModel[]) => layers.filter((l) => l.isVisible).map((l) => l.id);

test('inventory includes unassigned drawings and counts all starts including gaps and reuses', () => {
  const layers = [...track, layer('reuse', 2, { parentId: 'f', meta: { cel: { ref: 'a' } } })];
  const entries = celEntriesOf(layers, 'f');
  assert.deepEqual(entries.map((e) => e.id), ['a', 'reuse', 'r', 'blank']);
  assert.deepEqual(entries.filter((e) => e.open).map((e) => e.id), ['blank']);
  assert.deepEqual(folderCelsOf(layers, 'f'), [
    { id: 'a', label: 'a', isGroup: false, unassigned: false, ownerId: 'me', assignedFrames: [0, 2] },
    { id: 'g', label: 'g', isGroup: true, unassigned: true, ownerId: 'me', mark: 'key', assignedFrames: [4] },
  ]);
  assert.deepEqual(celOfLayer(layers, 'ink'), { folderId: 'f', celId: 'g' });
});

test('unassigned group and children only appear at a reference during playback and export', () => {
  for (const exporting of [false, true]) {
    for (const time of [0, 2, 3, 4, 100]) {
      const shown = visible(animationDisplay(track, { ...view, time, exporting }));
      for (const id of ['g', 'ink']) assert.equal(shown.includes(id), time === 3);
      assert.equal(shown.includes('r'), false);
    }
  }
});

test('empty track hides originals, including when view is null, until reassigned or pinned', () => {
  const loose = layer('loose', 10, { parentId: 'f', meta: { cel: { unassigned: true } } });
  const layers = [folder, loose, group, child];
  assert.deepEqual(visible(animationDisplay(layers, null)), ['f']);
  assert.deepEqual(folderCelsOf(layers, 'f').map((c) => c.assignedFrames), [[], []]);
  const light = { ids: new Set(['loose', 'g']), opacity: 0.4 };
  const pinned = animationDisplay(layers, { ...view, light });
  assert.deepEqual(pinned.filter((l) => l.guideOnly && l.isVisible).map((l) => l.id), ['loose', 'g', 'ink']);
  assert.deepEqual(visible(animationDisplay(layers, { ...view, light, exporting: true })), ['f']);
  assert.deepEqual(visible(animationDisplay([folder, { ...loose, meta: { cel: { unassigned: false } } }], view)), ['f', 'loose']);
});

test('onion guides can follow references without appearing in export', () => {
  const onion = { enabled: true, prevColor: '#ff0000', nextColor: '#00ff00', opacity: 0.5, prevFramesCount: 0, nextFramesCount: 1 };
  const shown = animationDisplay(track, { ...view, onion });
  assert.deepEqual(shown.filter((l) => l.guideOnly && l.isVisible).map((l) => l.id), ['g', 'ink']);
  assert.ok(!visible(animationDisplay(track, { ...view, onion, exporting: true })).includes('ink'));
});

test('legacy entries retain holds, blank frames and open last reference', () => {
  const layers = [folder, a, blank, layer('b', 9, { parentId: 'f', meta: { cel: { ref: 'a' } } })];
  assert.deepEqual(celEntriesOf(layers, 'f').map((e) => [e.id, e.hold, !!e.open, e.ref]),
    [['a', 2, false, undefined], ['blank', 1, false, ''], ['b', 1, true, 'a']]);
  assert.deepEqual(visible(animationDisplay(layers, { ...view, time: 2 })), ['f']);
  assert.deepEqual(visible(animationDisplay(layers, { ...view, time: 200 })), ['f', 'a']);
});

test('natural names compare numbers and ignore case', () => {
  assert.ok(compareNaturalNames('frame_2', 'FRAME_10') < 0);
  assert.ok(compareNaturalNames('圖層 2', '圖層 10') < 0);
  assert.equal(compareNaturalNames('Aa2', 'aA2'), 0);
});

const ordinary = [
  layer('x', 1, { name: 'cut10' }), layer('y', 2, { name: 'cut2' }),
  layer('z', 4, { name: 'cut3', layerType: 'group' }), layer('kid', 3, { parentId: 'z' }),
];
const naming = { orderBasis: 'keep', applyOrderToStack: false, renameMode: 'sequential', prefix: 'A', suffix: '!', step: 2, padDigits: 3 } as const;

test('rename skips locked-out targets without consuming numbers and replaces literal text', () => {
  const plan = planBatchRenameAndOrder(ordinary, ['z', 'y', 'x', 'x'], { ...naming, canEdit: (id) => id !== 'y' });
  assert.deepEqual(plan.orderedIds, ['z', 'x']);
  assert.equal(plan.skippedOthers, 1);
  assert.equal(plan.ascendingIds, null);
  assert.deepEqual(plan.renames.map((r) => r.newName), ['A001!', 'A003!']);
  const replace = planBatchRenameAndOrder(ordinary, ['x'], { ...naming, renameMode: 'findReplace', find: 'cut', replace: '$&' });
  assert.deepEqual(replace.renames, [{ id: 'x', oldName: 'cut10', newName: '$&10' }]);
});

test('timeline uses first appearance, leaves unassigned at tail and moves subtrees together', () => {
  const b = layer('b', 7, { parentId: 'f' });
  const early = layer('early', 0, { parentId: 'f', meta: { cel: { ref: 'b' } } });
  const layers = [...track, b, early];
  const before = structuredClone(layers);
  const opts = { ...naming, folderId: 'f', orderBasis: 'timeline', applyOrderToStack: true } as const;
  const plan = planBatchRenameAndOrder(layers, ['g', 'a', 'b', 'blank', 'r'], opts);
  assert.deepEqual(plan.orderedIds, ['b', 'a', 'g']);
  assert.deepEqual(plan.ascendingIds, ['early', 'b', 'r', 'blank', 'a', 'ink', 'g', 'f']);
  assert.equal(plan.renames.find((r) => r.id === 'r')?.newName, '↻ A005!');
  assert.equal(plan.renames.find((r) => r.id === 'early')?.newName, '↻ A001!');
  assert.deepEqual(layers, before);
  const locked = planBatchRenameAndOrder(layers, ['g'], { ...opts, canEdit: (id) => id !== 'r' });
  assert.equal(locked.skippedOthers, 1);
  assert.deepEqual(locked.renames.map((r) => r.id), ['g']);
});

test('conversion respects four orders, group roots, numbering and hold bounds', () => {
  const ids = ['kid', 'x', 'z', 'y'];
  const orders = { bottomToTop: 'xyz', topToBottom: 'zyx', nameAsc: 'yzx', nameDesc: 'xzy' };
  for (const order of Object.keys(orders) as Array<keyof typeof orders>) {
    const { items } = planConvertLayersToAnimation(ordinary, ids, { ...naming, order, hold: MAX_HOLD + 1 });
    assert.equal(items.map((i) => i.sourceId).join(''), orders[order]);
    assert.deepEqual(items.map((i) => i.newName), ['A001!', 'A003!', 'A005!']);
    assert.ok(items.every((i) => i.hold === MAX_HOLD && i.isGroup === (i.sourceId === 'z')));
  }
  const { items } = planConvertLayersToAnimation(ordinary, ['x'], { order: 'nameAsc', hold: 0, renameMode: 'keep' });
  assert.deepEqual(items, [{ sourceId: 'x', oldName: 'cut10', newName: 'cut10', hold: 1, isGroup: false }]);
});

const spec = { direction: 'forward', holdMode: 'fixed', hold: 2, repeatMode: 'count' } as const;
const abc = ['a', 'b', 'c'];
test('forward, reverse and seamless pingpong cycles, including short inputs', () => {
  for (const direction of ['forward', 'reverse', 'pingpong'] as const) {
    const result = planBatchSpecifyCels(abc, { ...spec, direction, repeatCount: 2 });
    assert.equal(result.map((e) => e.celId).join(''), { forward: 'abc', reverse: 'cba', pingpong: 'abcb' }[direction].repeat(2));
    assert.ok(result.every((e) => e.hold === 2));
  }
  for (const ids of [[], ['a'], ['a', 'b']]) {
    assert.deepEqual(planBatchSpecifyCels(ids, { ...spec, direction: 'pingpong' }).map((e) => e.celId), ids);
  }
});

test('fit distributes remainders, fill clips final hold and huge repeats stay bounded', () => {
  const fit = planBatchSpecifyCels(abc, { ...spec, holdMode: 'fitTotal', totalFrames: 11 });
  assert.deepEqual(fit.map((e) => e.hold), [4, 4, 3]);
  assert.equal(fit.reduce((n, e) => n + e.hold, 0), 11);
  const fill = { ...spec, repeatMode: 'fillToLength' } as const;
  assert.deepEqual(planBatchSpecifyCels(abc, { ...fill, targetLength: 7 }).map((e) => e.hold), [2, 2, 2, 1]);
  assert.equal(planBatchSpecifyCels(abc, { ...fill, targetLength: 1e12 }).length, 2000);
  assert.equal(planBatchSpecifyCels(abc, { ...spec, repeatCount: 1e12 }).length, 2000);
});

test('insert respects gap boundaries and ignores the open tail outside stored duration', () => {
  const entries = celEntriesOf(track, 'f');
  assert.deepEqual(planInsertRemoveFrames(entries, 1, 3).entries[0], { id: 'a', hold: 5 });
  assert.deepEqual(planInsertRemoveFrames(entries, 2, 2).entries[1], { id: 'r', gapBefore: 3, hold: 1 });
  assert.deepEqual(planInsertRemoveFrames(entries, 3, 2).entries[1], { id: 'r', gapBefore: 1, hold: 3 });
  assert.equal(planInsertRemoveFrames(entries, 5, 1).changed, false);
  assert.equal(planInsertRemoveFrames(entries, 0, MAX_HOLD).appliedDelta, MAX_HOLD - 2);
});

test('deletion spans gaps and holds, keeps one frame per entry and reports actual changes', () => {
  const entries = celEntriesOf(track, 'f');
  const plan = planInsertRemoveFrames(entries, 0, -100);
  assert.equal(plan.appliedDelta, -2);
  assert.deepEqual(plan.affectedIds, ['a', 'r']);
  assert.deepEqual(plan.entries.map((e) => e.hold), [1, 1, 1]);
  assert.equal(plan.entries[1].gapBefore, 0);
  assert.equal(planInsertRemoveFrames(entries, 3, -1).changed, false);
  assert.equal(planInsertRemoveFrames(entries, 1, -1).appliedDelta, -1);
  assert.equal(entries[0].hold, 2);
  assert.equal(entries[1].gapBefore, 1);
});
