import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addTouchFloatingBar, defaultTouchFloatingBars, edges, getTouchFloatingBars, isHorizontalEdge,
  layoutTouchFloatingBars, moveTouchFloatingBarItem, readTouchFloatingBars, removeTouchFloatingBar,
  resetTouchFloatingBars, snapFloatingBarEdgeFromPoint, toggleTouchFloatingBarItem,
  updateTouchFloatingBar, visibleTouchFloatingBars, type BarRect, type TouchFloatingEdge,
} from '../src/components/workspace/touchFloatingBars.ts';

test('defaults leave the bottom clear and mirror both toolbars with handedness', () => {
  const bars = defaultTouchFloatingBars();
  assert.deepEqual(bars.map(b => [b.edge, b.offsetPct, b.mode]), [['left', 24, 'standard'], ['left', 24, 'simple']]);
  assert.deepEqual(bars[0].items, ['brush', 'smudge', 'eraser', 'color', 'brushes', 'toolPicker']);
  assert.deepEqual(bars[1].items, ['color', 'brush', 'smudge', 'eraser', 'undo', 'redo', 'simpleMode']);
  for (const simple of [true, false]) {
    const visible = visibleTouchFloatingBars(bars, simple, 'right');
    assert.equal(visible.length, 1);
    assert.equal(visible[0].edge, 'right');
  }
});

test('only an explicit legacy top preference migrates, persisted changes take priority', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  try {
    assert.deepEqual(readTouchFloatingBars(), defaultTouchFloatingBars());
    storage.set('atelier_touch_tool_strip_top_v1', '1');
    assert.deepEqual(readTouchFloatingBars(), defaultTouchFloatingBars(true));
    resetTouchFloatingBars();
    updateTouchFloatingBar('primary', { edge: 'bottom', offsetPct: 120 });
    const bar = visibleTouchFloatingBars(readTouchFloatingBars(), false, 'right')[0];
    assert.equal(bar.edge, 'bottom');
    assert.equal(bar.customEdge, true);
    assert.equal(bar.offsetPct, 92);
  } finally {
    resetTouchFloatingBars();
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('manage two to six bars, filter by mode and edit the simple toolbar safely', () => {
  resetTouchFloatingBars();
  const id = addTouchFloatingBar('A', 'both')!;
  assert.equal(getTouchFloatingBars().length, 3);
  for (const simple of [true, false]) assert.equal(visibleTouchFloatingBars(getTouchFloatingBars(), simple, 'left').length, 2);
  updateTouchFloatingBar(id, { visible: false, name: 'B' });
  assert.equal(visibleTouchFloatingBars(getTouchFloatingBars(), false, 'left').length, 1);
  toggleTouchFloatingBarItem('simple', 'hand');
  moveTouchFloatingBarItem('simple', 'hand', 0);
  assert.equal(getTouchFloatingBars()[1].items[0], 'hand');
  toggleTouchFloatingBarItem('simple', 'hand');
  toggleTouchFloatingBarItem('simple', 'simpleMode');
  assert.deepEqual(getTouchFloatingBars()[1].items, defaultTouchFloatingBars()[1].items);
  updateTouchFloatingBar('simple', { visible: false });
  updateTouchFloatingBar(id, { visible: true });
  assert.ok(visibleTouchFloatingBars(getTouchFloatingBars(), true, 'left')[0].items.includes('simpleMode'));
  assert.deepEqual(getTouchFloatingBars()[2].items, ['undo', 'redo']);
  for (let n = 4; n <= 6; n++) {
    assert.ok(addTouchFloatingBar());
    assert.equal(getTouchFloatingBars().length, n);
  }
  assert.equal(addTouchFloatingBar(), undefined);
  removeTouchFloatingBar('primary');
  assert.equal(getTouchFloatingBars().length, 6);
  removeTouchFloatingBar(id);
  assert.equal(getTouchFloatingBars().length, 5);
  resetTouchFloatingBars();
});

test('edge snapping uses proportional distances and clamps offsets', () => {
  const area = { width: 390, height: 844 };
  assert.deepEqual(snapFloatingBarEdgeFromPoint(195, 1, area), { edge: 'top', offsetPct: 50 });
  assert.deepEqual(snapFloatingBarEdgeFromPoint(385, 850, area), { edge: 'bottom', offsetPct: 92 });
  assert.deepEqual(snapFloatingBarEdgeFromPoint(-1, 10, area), { edge: 'left', offsetPct: 8 });
  assert.deepEqual(snapFloatingBarEdgeFromPoint(389, 422, area), { edge: 'right', offsetPct: 50 });
  assert.equal(snapFloatingBarEdgeFromPoint(50, 70, area).edge, 'top');
});

function separate(a: BarRect, b: BarRect) {
  return a.left + a.width <= b.left || b.left + b.width <= a.left ||
    a.top + a.height <= b.top || b.top + b.height <= a.top;
}
test('six long bars fit beside a full-height slider on a narrow canvas', () => {
  const area = { width: 320, height: 500 };
  const slider = { left: 8, top: 56, width: 84, height: 436 };
  const bars = Array.from({ length: 6 }, (_, i) => ({
    ...defaultTouchFloatingBars()[0], id: String(i), edge: i < 3 ? 'left' as const : 'right' as const,
  }));
  const sizes = Object.fromEntries(bars.map(b => [b.id, { width: 46, height: 934 }]));
  const result = layoutTouchFloatingBars(bars, area, { top: 56, bottom: 8, left: 8, right: 8 }, sizes, slider);
  const placed = [slider];
  for (const bar of bars) {
    const r = result[bar.id];
    assert.ok(r && r.width >= 24 && r.height > 0);
    assert.ok(r.left >= 8 && r.left + r.width <= 312 && r.top >= 56 && r.top + r.height <= 492);
    assert.ok(placed.every(previous => separate(previous, r)));
    placed.push(r);
  }
});

for (const area of [{ width: 390, height: 844 }, { width: 1180, height: 820 }, { width: 844, height: 390 }]) {
  test(`safe non-overlapping lanes on ${area.width} × ${area.height}`, () => {
    const insets = { top: 94, left: 14, right: 18, bottom: 30 };
    const slider = { top: area.height - 260, left: 14, width: 84, height: 220 };
    const cases: TouchFloatingEdge[][] = [
      ...edges.map(edge => Array<TouchFloatingEdge>(6).fill(edge)),
      [...edges, 'left', 'bottom'], ['top', 'top', 'bottom', 'bottom', 'left', 'right'],
    ];
    for (const list of cases) {
      const bars = list.map((edge, i) => ({ ...defaultTouchFloatingBars()[0], edge, id: String(i), offsetPct: 50 }));
      for (const length of [108, 300, 940]) {
        const sizes = Object.fromEntries(bars.map(b => [b.id, isHorizontalEdge(b.edge)
          ? { width: length, height: 46 } : { width: 46, height: length }]));
        const result = layoutTouchFloatingBars(bars, area, insets, sizes, slider);
        assert.equal(Object.keys(result).length, bars.length, list.join(','));
        const placed = [slider];
        for (const b of bars) {
          const r = result[b.id];
          assert.equal(r.orientation, isHorizontalEdge(b.edge) ? 'horizontal' : 'vertical');
          assert.ok(r.maxWidth > 0 && r.maxHeight > 0);
          assert.ok(r.left >= insets.left && r.top >= insets.top);
          assert.ok(r.left + r.maxWidth <= area.width - insets.right);
          assert.ok(r.top + r.maxHeight <= area.height - insets.bottom);
          for (const previous of placed) assert.ok(separate(r, previous), JSON.stringify([r, previous]));
          placed.push(r);
        }
      }
    }
  });
}
