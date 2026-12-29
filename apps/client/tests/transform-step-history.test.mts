import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_TRANSFORM_STEPS, canRedoTransformStep, canUndoTransformStep, commitTransformStep,
  createTransformStepHistory, redoTransformStep, sameTransformBox, undoTransformStep,
} from '../src/components/workspace/tools/transformStepHistory.ts';
import { normalizeWorkspaceModeState, QUICK_CAPSULE_ACTION_IDS } from '../src/components/workspace/workspaceModeStore.ts';

const initial = { x: 0, y: 20, width: 80, height: 60, rotation: 0 };
const resized = { ...initial, width: 160, height: 120 };
const rotated = { ...resized, rotation: Math.PI / 4 };

test('undo keeps the resize, redo restores rotation and empty history stays put', () => {
  let h = createTransformStepHistory(initial);
  assert.notEqual(h.present, initial);
  h = commitTransformStep(h, resized);
  h = commitTransformStep(h, rotated);
  assert.notEqual(h.present, rotated);
  assert.ok(canUndoTransformStep(h));
  h = undoTransformStep(h);
  assert.deepEqual(h.present, resized);
  assert.ok(canRedoTransformStep(h));
  h = redoTransformStep(h);
  assert.deepEqual(h.present, rotated);
  assert.equal(redoTransformStep(h), h);
  h = undoTransformStep(undoTransformStep(h));
  assert.deepEqual(h.present, initial);
  assert.equal(canUndoTransformStep(h), false);
  assert.equal(undoTransformStep(h), h);
  assert.deepEqual(redoTransformStep(redoTransformStep(h)).present, rotated);
});

test('moving after undo replaces the redo branch', () => {
  const h = undoTransformStep(commitTransformStep(commitTransformStep(createTransformStepHistory(initial), resized), rotated));
  const moved = commitTransformStep(h, { ...resized, x: 12 });
  assert.equal(canRedoTransformStep(moved), false);
  assert.equal(redoTransformStep(moved), moved);
  assert.deepEqual(undoTransformStep(moved).present, resized);
});

test('identical boxes, implicit pivots and small noise preserve history and redo', () => {
  const h = undoTransformStep(commitTransformStep(createTransformStepHistory(initial), resized));
  assert.equal(commitTransformStep(h, { ...initial }), h);
  assert.equal(commitTransformStep(h, { ...initial, pivotX: 0.5, pivotY: 0.5, x: 0.00009 }), h);
  assert.ok(canRedoTransformStep(h));
});

test('all frame and basis components participate in equality', () => {
  const basis = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const frame = { ...initial, pivotX: 0.5, pivotY: 0.5 };
  for (const [key, value] of Object.entries(frame)) {
    assert.equal(sameTransformBox(frame, { ...frame, [key]: value + 1 }), false, key);
  }
  const box = { ...frame, basis };
  assert.equal(sameTransformBox(frame, box), false);
  assert.ok(sameTransformBox(box, { ...frame, basis: { ...basis } }));
  for (const [key, value] of Object.entries(basis)) {
    assert.equal(sameTransformBox(box, { ...frame, basis: { ...basis, [key]: value + 1 } }), false, key);
  }
});

test('only the most recent 100 steps can be undone', () => {
  assert.equal(MAX_TRANSFORM_STEPS, 100);
  let h = createTransformStepHistory(initial);
  for (let x = 1; x <= MAX_TRANSFORM_STEPS + 20; x++) h = commitTransformStep(h, { ...initial, x });
  assert.equal(h.past.length, MAX_TRANSFORM_STEPS);
  for (let i = 0; i < MAX_TRANSFORM_STEPS; i++) h = undoTransformStep(h);
  assert.equal(h.present.x, 20);
  assert.equal(canUndoTransformStep(h), false);
});

test('both capsules accept all four tools without changing defaults', () => {
  const items = ['transform', 'vector', 'ruler', 'timeline'] as const;
  for (const id of items) assert.ok(QUICK_CAPSULE_ACTION_IDS.includes(id));
  const custom = normalizeWorkspaceModeState({ tabletCapsuleItems: items, desktopMinimal: { capsule: { items } } });
  assert.deepEqual(custom.tabletCapsuleItems, items);
  assert.deepEqual(custom.desktopMinimal.capsule.items, items);
  const defaults = normalizeWorkspaceModeState({});
  assert.deepEqual(defaults.desktopMinimal.capsule.items, ['brush', 'eraser', 'undo', 'redo', 'color', 'layers', 'brushes', 'fitView']);
  assert.deepEqual(defaults.tabletCapsuleItems, ['brush', 'eraser', 'liquify', 'undo', 'redo', 'color', 'layers', 'brushes']);
});
