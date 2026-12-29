import test from 'node:test';
import assert from 'node:assert/strict';
import { dockActions, workspaceActions, getDockLayout } from '../src/components/workspace/dockStore.ts';
import { emptyLightTable, setPegOffset, getPegOffset, pegTransformsFor, resetAllPegs, setPegsEnabled, defaultPegOffset } from '../src/engine/lightTable.ts';
import { planAutoBreakInstance, planRecomputeExposure } from '../src/engine/celInstanceOps.ts';

test('workspace widths and visibility survive independent round trips and selective reset', () => {
  workspaceActions.apply('illustration');
  dockActions.setDockSize('right', 371);
  dockActions.hide('swatches');
  workspaceActions.toggleAnimationWorkspace();
  for (const id of ['layers', 'swatches', 'history', 'onion'] as const) {
    assert.equal(getDockLayout().panels[id].place, 'right');
    assert.equal(getDockLayout().panels[id].visible, true);
  }
  dockActions.setDockSize('right', 418);
  dockActions.hide('history');
  workspaceActions.toggleAnimationWorkspace();
  assert.equal(getDockLayout().workspaceId, 'illustration');
  assert.equal(getDockLayout().dockSize.right, 371);
  assert.equal(getDockLayout().panels.swatches.visible, false);
  workspaceActions.toggleAnimationWorkspace();
  assert.equal(getDockLayout().dockSize.right, 418);
  assert.equal(getDockLayout().panels.history.visible, false);
  assert.equal(getDockLayout().panels.swatches.visible, true);
  workspaceActions.resetWorkspaceSnapshot('animation');
  assert.equal(getDockLayout().panels.history.visible, true);
  workspaceActions.toggleAnimationWorkspace();
  assert.equal(getDockLayout().dockSize.right, 371);
});

test('peg display rotates and scales about center, pauses and resets independently of pixels', () => {
  const pixels = new Uint8Array([45, 67, 89, 255]);
  const source = { ...emptyLightTable(), pixels };
  const moved = setPegOffset(source, 'a', { x: 7, y: -3, scale: 2, rotation: 90 });
  const matrix = pegTransformsFor(moved, 100, 60).get('a')!;
  for (const [key, expected] of Object.entries({ a: 0, b: 2, c: -2, d: 0, tx: 117, ty: -73 })) {
    assert.ok(Math.abs(Number(matrix[key as keyof typeof matrix]) - expected) < 1e-9);
  }
  const paused = setPegsEnabled(moved, false);
  assert.equal(pegTransformsFor(paused, 100, 60).size, 0);
  assert.deepEqual(pegTransformsFor(setPegsEnabled(paused, true), 100, 60).get('a'), matrix);
  const reset = resetAllPegs(moved);
  assert.deepEqual(getPegOffset(reset, 'a'), defaultPegOffset());
  assert.equal(pegTransformsFor(reset, 100, 60).size, 0);
  assert.deepEqual([...source.pixels], [45, 67, 89, 255]);
  assert.equal(source.pegs, undefined);
});

const cel = (id: string, hold = 1) => ({ id, label: id, hold, ownerId: null, isGroup: false });
test('third frame of four becomes an independent clone without shifting later frames', () => {
  const entries = [cel('a', 4), cel('b')];
  const plan = planAutoBreakInstance(entries, 2, 'f')!;
  assert.deepEqual(plan.parts.map(p => [p.kind, p.hold]), [['keep', 2], ['clone', 1], ['ref', 1]]);
  assert.equal(plan.parts[2].ref, 'a');
  assert.equal(plan.parts.reduce((sum, p) => sum + p.hold, 0), 4);
  assert.equal(entries[0].hold, 4);
  assert.equal(planAutoBreakInstance(entries, 4, 'f'), null);
  assert.equal(planAutoBreakInstance([{ ...cel('r'), ref: 'a' }], 0, 'f')?.sourceId, 'a');
  assert.equal(planAutoBreakInstance([{ ...cel('a', 4), gapBefore: 2 }], 1, 'f'), null);
});

test('only contiguous exact matches become direct instances and old references stay valid', () => {
  const a = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
  const b = a.slice();
  b[7]--;
  const entries = [cel('a'), cel('b', 3), cel('c'), cel('d'), { ...cel('e'), gapBefore: 1 }, { ...cel('r'), ref: 'b' }];
  const plan = planRecomputeExposure([a, a.slice(), a.slice(), b, b.slice()], entries);
  assert.equal(plan.savedFrames, 2);
  assert.deepEqual(plan.after.map(e => e.ref), [undefined, 'a', 'a', undefined, undefined, 'a']);
  assert.deepEqual(plan.after.map(e => e.hold), entries.map(e => e.hold));
  assert.deepEqual(plan.before, entries);
});
