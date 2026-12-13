import test from 'node:test';
import assert from 'node:assert/strict';
import type { CelEntry } from '../src/engine/AnimationEngine.ts';
import { lipShapeOfName, lipSyncCues, planMouthPlacement, resolveLipSyncMap } from '../src/utils/lipSync.ts';

const cel = (id: string, hold: number, ref?: string): CelEntry => ({ id, label: id, hold, ref, ownerId: null, isGroup: ref !== undefined });

test('cel names stand for mouth shapes', () => {
  assert.equal(lipShapeOfName('A'), 'A');
  assert.equal(lipShapeOfName('mouth_o'), 'O');
  assert.equal(lipShapeOfName('あ'), 'A');
  assert.equal(lipShapeOfName('閉'), 'closed');
  assert.equal(lipShapeOfName('3'), null);
});

test('the saved choice wins while its cel exists, else a cel named after the shape', () => {
  const cels = [{ id: 'a', label: 'A' }, { id: 'x', label: 'open wide' }, { id: 'n', label: 'N' }];
  assert.deepEqual(resolveLipSyncMap(cels, { A: 'x', I: 'gone' }), { A: 'x', closed: 'n' });
});

test('cues are read by frame, notes skipped, a later track wins a shared frame', () => {
  const cues = lipSyncCues([
    [{ id: '1', frame: 4, label: '', mouthShape: 'A' }, { id: '2', frame: 1, label: 'hi', mouthShape: 'note' }],
    [{ id: '3', frame: 4, label: '', mouthShape: 'O' }, { id: '4', frame: 0, label: '', mouthShape: 'closed' }],
  ]);
  assert.deepEqual(cues, [{ frame: 0, shape: 'closed' }, { frame: 4, shape: 'O' }]);
});

test('mouths go on as reuses; a reuse starting on the frame is retargeted; repeats are skipped', () => {
  // Mouth drawings A, N on frames 0-1, then a reuse of A on frames 2-5
  const entries = [cel('A', 1), cel('N', 1), cel('r1', 4, 'A')];
  const plan = planMouthPlacement(entries, [
    { frame: 2, celId: 'N' }, // r1 starts here: show N instead
    { frame: 4, celId: 'N' }, // still N: nothing
    { frame: 5, celId: 'A' }, // inside r1: a new reuse
    { frame: 9, celId: 'A' }, // past the end, A already put down: nothing
    { frame: 12, celId: 'N' },
  ]);
  assert.deepEqual(plan.retarget, [{ entryId: 'r1', ref: 'N' }]);
  assert.deepEqual(plan.add, [{ frame: 5, celId: 'A' }, { frame: 12, celId: 'N' }]);
});
