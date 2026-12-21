import test from 'node:test';
import assert from 'node:assert/strict';
import { placeBrushPicker } from '../src/components/workspace/BrushPicker';
import { normalizeWorkspaceModeState } from '../src/components/workspace/workspaceModeStore';

const at = (x: number, y: number, size = 40) => ({ left: x, right: x + size, top: y, bottom: y + size });

test('the brush list opens beside its button and stays in the window', () => {
  const cases: Array<[string, ReturnType<typeof at>, number, number]> = [
    ['portrait phone, bottom bar', at(70, 790), 390, 844],
    ['small phone', at(10, 500), 320, 568],
    ['lying phone', at(296, 335), 844, 390],
    ['lying phone, button at the right edge', at(800, 180), 844, 390],
    ['tablet, top bar', at(390, 10), 1180, 820],
    ['desktop, bottom bar', at(540, 812), 1440, 900],
  ];
  for (const [name, anchor, vw, vh] of cases) {
    const box = placeBrushPicker(anchor, vw, vh);
    assert.ok(box.left >= 0 && box.top >= 0 && box.left + box.width <= vw && box.top + box.height <= vh, `${name}: inside`);
    assert.ok(box.height >= 220, `${name}: room for a list`);
    const covers = box.left < anchor.right && box.left + box.width > anchor.left && box.top < anchor.bottom && box.top + box.height > anchor.top;
    assert.equal(covers, false, `${name}: the button stays reachable`);
  }
});

test('the tablet bar offers liquify by default and keeps a bar the user chose', () => {
  assert.ok(normalizeWorkspaceModeState({}).tabletCapsuleItems.includes('liquify'));
  assert.deepEqual(normalizeWorkspaceModeState({ tabletCapsuleItems: ['brush', 'undo'] }).tabletCapsuleItems, ['brush', 'undo']);
});
