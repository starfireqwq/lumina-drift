import test from 'node:test';
import assert from 'node:assert/strict';
import type { LayerModel } from '@atelier/shared';
import { celsInBox, dropBeside, layoutRows, makePick, pickCount, pickedOn, rowAt, rowsBetween, thumbSideFor } from '../src/utils/timelineRows';
import { planLayerMove } from '../src/utils/layerMove';
import { childrenByParent, thumbStack } from '../src/components/workspace/useShotThumbnails';
import { holdsWithout, placeEntries } from '../src/engine/AnimationEngine';

const { rows, height } = layoutRows([{ id: 'a', height: 58 }, { id: 'v', height: 38 }, { id: 'b', height: 22 }]);

test('rows of different heights are found by position', () => {
  assert.equal(height, 118);
  assert.deepEqual([0, 57, 58, 95, 96, 500, -9].map((y) => rowAt(rows, y)?.id), ['a', 'a', 'v', 'v', 'b', 'b', 'a']);
  assert.equal(rowAt([], 5), null);
  assert.deepEqual(rowsBetween(rows, 60, 90), [1, 2]);
  assert.deepEqual(rowsBetween(rows, 60, 90, 40), [0, 3]);
  assert.deepEqual(rowsBetween(rows, 400, 500), [3, 3]);
});

test('a dragged row lands on the half the pointer is in', () => {
  assert.deepEqual(dropBeside(rows, 10), { id: 'a', side: 'above', line: 0 });
  assert.deepEqual(dropBeside(rows, 40), { id: 'a', side: 'below', line: 58 });
  assert.deepEqual(dropBeside(rows, 900), { id: 'b', side: 'below', line: 118 });
});

test('a box picks the cels it touches on every track, in either direction', () => {
  const tracks: Record<string, Array<{ id: string; hold: number; gapBefore?: number }>> = {
    a: [{ id: 'a1', hold: 2 }, { id: 'a2', hold: 3 }, { id: 'a3', hold: 1, gapBefore: 4 }],
    b: [{ id: 'b1', hold: 10 }],
  };
  const hit = (box: Parameters<typeof celsInBox>[2], ok?: (id: string) => boolean) => Object.fromEntries(celsInBox(rows, (id) => tracks[id] ?? null, box, ok));
  assert.deepEqual(hit({ fromFrame: 2.2, toFrame: 9.5, fromY: 10, toY: 100 }), { a: ['a2', 'a3'], b: ['b1'] });
  assert.deepEqual(hit({ fromFrame: 9.5, toFrame: 2.2, fromY: 100, toY: 10 }), { a: ['a2', 'a3'], b: ['b1'] });
  assert.deepEqual(hit({ fromFrame: 5.5, toFrame: 8.5, fromY: 0, toY: 20 }), {}); // the gap
  assert.deepEqual(hit({ fromFrame: 0, toFrame: 30, fromY: 0, toY: 20 }, (id) => id !== 'a2'), { a: ['a1', 'a3'] });
});

test('a pick over several tracks is led by the edited one', () => {
  const pick = makePick(new Map([['a', ['1', '2']], ['b', ['3']], ['c', []]]), 'b')!;
  assert.equal(pick.folderId, 'b');
  assert.equal(pickCount(pick), 3);
  assert.deepEqual([...pickedOn(pick, 'a')!], ['1', '2']);
  assert.equal(pickedOn(pick, 'c'), null);
  assert.equal(makePick(new Map([['a', []]])), null);
});

const starts = (list: Array<{ id: string; hold: number; gapBefore?: number }>) => {
  let at = 0;
  return Object.fromEntries(list.map((e) => { const s = at + (e.gapBefore ?? 0); at = s + e.hold; return [e.id, [s, at]]; }));
};
test('the cels left keep their frames when others are deleted', () => {
  const track = [{ id: '1', hold: 2 }, { id: '2', hold: 2 }, { id: '3', hold: 2 }, { id: '4', hold: 3, gapBefore: 2 }, { id: '5', hold: 1 }];
  assert.deepEqual(starts(holdsWithout(track, new Set(['2']))), { 1: [0, 4], 3: [4, 6], 4: [8, 11], 5: [11, 12] });
  assert.deepEqual(starts(holdsWithout(track, new Set(['4', '5'])))['3'], [4, 12]);
  const noGap = track.slice(0, 3);
  assert.deepEqual(starts(holdsWithout(noGap, new Set(['1']))), { 2: [0, 4], 3: [4, 6] });
  assert.deepEqual(holdsWithout(noGap, new Set(['1', '2', '3'])), []);
  assert.deepEqual(holdsWithout(noGap, new Set()).map((e) => e.hold), [2, 2, 2]);
});
test('several picked cels move by the same frames', () => {
  const track = ['1', '2', '3', '4'].map((id) => ({ id, hold: 2 }));
  assert.deepEqual(starts(placeEntries(track, new Map([['2', 3], ['3', 5]]))), { 1: [0, 3], 2: [3, 5], 3: [5, 6], 4: [6, 8] });
});

const layer = (id: string, sortOrder: number, parentId: string | null = null, layerType = 'raster') =>
  ({ id, name: id, sortOrder, parentId, layerType } as unknown as LayerModel);
// Top first: G[g1], H[h1, h2], top-level x
const stack = [layer('x', 10), layer('h2', 20, 'H'), layer('h1', 30, 'H'), layer('H', 40, null, 'group'), layer('g1', 50, 'G'), layer('G', 60, null, 'group')];
test('a folder moves beside another one with its content', () => {
  assert.deepEqual(planLayerMove(stack, 'H', 'G', 'above')!.ascendingIds, ['x', 'g1', 'G', 'h2', 'h1', 'H']);
  assert.deepEqual(planLayerMove(stack, 'G', 'H', 'below')!.ascendingIds, ['x', 'g1', 'G', 'h2', 'h1', 'H']);
  const same = planLayerMove(stack, 'G', 'H', 'above')!;
  assert.deepEqual(same.ascendingIds, stack.map((l) => l.id));
  assert.equal(same.parentChanges, false);
});
test('dropping beside a layer in a folder goes into that folder, never into itself', () => {
  const plan = planLayerMove(stack, 'x', 'h1', 'below')!;
  assert.deepEqual([plan.parentId, plan.parentChanges, plan.ascendingIds], ['H', true, ['h2', 'x', 'h1', 'H', 'g1', 'G']]);
  assert.deepEqual(planLayerMove(stack, 'x', 'G', 'inside')!.ascendingIds, ['h2', 'h1', 'H', 'g1', 'x', 'G']);
  assert.equal(planLayerMove(stack, 'H', 'h1', 'above'), null);
  assert.equal(planLayerMove(stack, 'H', 'H', 'above'), null);
});

test('taller rows ask for larger pictures, the usual ones do not', () => {
  assert.deepEqual([thumbSideFor(40, 3), thumbSideFor(58, 3), thumbSideFor(104, 1), thumbSideFor(104, 2), thumbSideFor(180, 1)], [64, 64, 128, 256, 256]);
});
test('a cel that is a folder shows its layers bottom first, without hidden ones and masks', () => {
  const inside = [layer('C', 1, 'G', 'group'), layer('line', 9, 'C'), layer('paint', 5, 'C'), layer('m', 6, 'paint', 'mask'), layer('off', 7, 'C'), layer('sub', 8, 'C', 'group'), layer('deep', 1, 'sub')]
    .map((l) => ({ ...l, isVisible: l.id !== 'off', opacity: l.id === 'sub' || l.id === 'deep' ? 0.5 : 1, blendMode: l.id === 'line' ? 'multiply' : 'normal' }) as LayerModel);
  assert.deepEqual(thumbStack(childrenByParent(inside), 'C'), [
    { id: 'paint', opacity: 1, blend: 'source-over' }, { id: 'deep', opacity: 0.25, blend: 'source-over' }, { id: 'line', opacity: 1, blend: 'multiply' }]);
});
