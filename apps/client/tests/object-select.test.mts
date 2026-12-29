import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizeMarqueeRect, objectSelectStore, resolveObjectClickSelection,
  resolveObjectMarqueeSelection, shouldStartObjectDrag, unionObjectBounds,
} from '../src/components/workspace/tools/objectSelectLogic.ts';
import { getToolPopoverTabs } from '../src/components/workspace/toolPopoverLogic.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const click = (hits: string[], selected = ['a'], shiftKey = false, pierceThrough = false) =>
  resolveObjectClickSelection({ hits, currentSelectedIds: new Set(selected), currentActiveId: selected[0] ?? null, shiftKey, pierceThrough });

test('click selects the uppermost hit and switches active layer', () => {
  assert.deepEqual(click(['b', 'c']), { activeId: 'b', selectedIds: ['b'], mode: 'selected' });
});
test('empty click clears selection unless Shift is held', () => {
  assert.deepEqual(click([], ['a', 'b']), { activeId: null, selectedIds: [], mode: 'empty' });
  assert.deepEqual(click([], ['a', 'b'], true), { activeId: 'a', selectedIds: ['a', 'b'], mode: 'keep-multi' });
});
test('pierce selects the entire stack in order, Shift adds unique hits', () => {
  assert.deepEqual(click(['c', 'b'], ['a'], false, true), { activeId: 'c', selectedIds: ['c', 'b'], mode: 'selected' });
  assert.deepEqual(click(['c', 'b'], ['a', 'b'], true, true).selectedIds, ['a', 'b', 'c']);
});
test('drag on a selected layer under another layer keeps the group', () => {
  assert.deepEqual(click(['c', 'b'], ['a', 'b']), { activeId: 'a', selectedIds: ['a', 'b'], mode: 'keep-multi' });
  assert.deepEqual(click(['c'], ['a', 'b']).selectedIds, ['c']);
});
test('Shift toggles only the top hit and keeps the active layer valid', () => {
  assert.deepEqual(click(['b', 'c'], ['a'], true).selectedIds, ['a', 'b']);
  assert.deepEqual(click(['a', 'b'], ['a', 'b'], true), { activeId: 'b', selectedIds: ['b'], mode: 'selected' });
  assert.deepEqual(click(['a'], ['a'], true).selectedIds, []);
});
test('marquee replaces or adds hits without duplicates', () => {
  const input = { hits: ['c', 'b'], currentSelectedIds: new Set(['a', 'b']), shiftKey: false };
  assert.deepEqual(resolveObjectMarqueeSelection(input), { activeId: 'c', selectedIds: ['c', 'b'] });
  assert.deepEqual(resolveObjectMarqueeSelection({ ...input, shiftKey: true }), { activeId: 'a', selectedIds: ['a', 'b', 'c'] });
  assert.deepEqual(resolveObjectMarqueeSelection({ ...input, hits: [] }), { activeId: null, selectedIds: [] });
});
test('reverse marquee, negative coordinates and disjoint layer bounds', () => {
  const box = normalizeMarqueeRect({ x: 4, y: 8 }, { x: -1, y: 3 });
  assert.deepEqual(box, { minX: -1, minY: 3, maxX: 4, maxY: 8, width: 5, height: 5 });
  assert.deepEqual(unionObjectBounds([box, { minX: 3, minY: 0, maxX: 9, maxY: 2 }]), { minX: -1, minY: 0, maxX: 9, maxY: 8 });
  assert.equal(unionObjectBounds([]), null);
});
test('drag threshold is Euclidean and configurable', () => {
  const start = { x: 1, y: 1 };
  assert.equal(shouldStartObjectDrag(start, { x: 3, y: 3 }), false);
  assert.equal(shouldStartObjectDrag(start, { x: 4, y: 1 }), true);
  assert.equal(shouldStartObjectDrag(start, { x: 4, y: 5 }, 6), false);
});
test('object settings default, update, unsubscribe and reset', () => {
  const store = objectSelectStore;
  const initial = { mode: 'click', target: 'auto', pierceThrough: false };
  assert.deepEqual(store.get(), initial);
  let calls = 0;
  const stop = store.subscribe(() => calls++);
  try {
    store.update({ mode: 'marquee', pierceThrough: true });
    store.update({ target: '2d' });
    assert.deepEqual(store.get(), { mode: 'marquee', pierceThrough: true, target: '2d' });
    stop();
    store.update({ target: '3d' });
    assert.equal(calls, 2);
  } finally {
    stop();
    store.reset();
  }
  assert.deepEqual(store.get(), initial);
  assert.equal(getToolPopoverTabs('object_select', false)[0], 'toolProps');
});
test('all four locales cover object controls and both dimensions using generic vocabulary', () => {
  const keys = ['objectMode', 'objectClick', 'objectMarquee', 'objectPierce', 'objectTarget', 'objectAuto',
    'object2D', 'object3D', 'objectSelected', 'objectPierced', 'objectClear', 'objectLocked', 'objectMove',
    'objectCount', 'objectFailed', 'objectSelectHint'] as const;
  const words = new Set(('n d object select selection click or box and drag layers control objects the camera mode marquee through multiple target auto selected clear multi cannot move these check locks editing permissions changed could not be read try again').split(' '));
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const desc = locale.shortcutActions.tool_object_select.desc;
    for (const text of [locale.tools.objectSelectHint, desc]) {
      assert.match(text, /2D/);
      assert.match(text, /3D/);
    }
    for (const value of [...keys.map(k => locale.tools[k]), desc, locale.shortcutActions.tool_object_select.name]) {
      assert.ok(value.trim());
      for (const word of value.toLowerCase().match(/[a-z]+/g) ?? []) assert.ok(words.has(word), word);
    }
    for (const value of [locale.tools.objectCount, locale.tools.objectSelected, locale.tools.objectPierced]) assert.match(value, /\{n\}/);
  }
});
