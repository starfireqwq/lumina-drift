import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  },
});

const prefs = await import('../src/components/workspace/touchCanvasPrefs');
const { toolStripRows } = await import('../src/components/workspace/toolStripRows');

test('the tools stay below the canvas until the painter moves them, and the choice is kept', () => {
  assert.equal(prefs.getToolStripTop(), false);
  let told = 0;
  const stop = prefs.subscribeToolStripTop(() => { told += 1; });
  prefs.setToolStripTop(true);
  prefs.setToolStripTop(true);
  assert.equal(told, 1);
  stop();
  prefs.resetTouchCanvasPrefsCache(); // the next start reads it back
  assert.equal(prefs.getToolStripTop(), true);
  prefs.setToolStripTop(false);
  prefs.resetTouchCanvasPrefsCache();
  assert.equal(prefs.getToolStripTop(), false);
});

test('one row only where every tool fits, counting the interface scale', () => {
  assert.equal(toolStripRows(1200, 1), 1);
  assert.equal(toolStripRows(1024, 1), 2);
  assert.equal(toolStripRows(800, 1), 2);
  assert.equal(toolStripRows(1200, 1.25), 2);
  assert.equal(toolStripRows(1024, 0.8), 1);
});

const order = await import('../src/components/workspace/touchToolOrder');
const { TOOL_CATEGORIES } = await import('../src/components/workspace/toolCatalog');
const every = TOOL_CATEGORIES.map((category) => category.id);

test('every tool of the catalog is shown by default, in the usual order', () => {
  const start = order.normalizeTouchToolOrder(null);
  assert.deepEqual(start.order, every);
  assert.deepEqual(order.shownTouchTools(start), every);
});

test('hidden tools leave the strip unless in hand, and the last one stays', () => {
  let state = order.normalizeTouchToolOrder(null);
  for (const id of every) state = order.toggleTouchTool(state, id);
  assert.deepEqual(order.shownTouchTools(state), [every.at(-1)]);
  assert.deepEqual(order.shownTouchTools(state, 'text'), ['text', every.at(-1)]);
  assert.ok(order.shownTouchTools(order.toggleTouchTool(state, 'eraser')).includes('eraser'));
});

test('a tool can be moved to any place', () => {
  const state = order.moveTouchTool(order.normalizeTouchToolOrder(null), 'hand', 0);
  assert.equal(state.order[0], 'hand');
  assert.equal(state.order.length, every.length);
  assert.equal(order.moveTouchTool(state, 'hand', 99).order.at(-1), 'hand');
});

test('a saved list survives tools being added or removed later', () => {
  const saved = order.normalizeTouchToolOrder({ order: ['hand', 'paint', 'gone', 'paint'], hidden: ['fill', 'gone'] });
  assert.deepEqual([...saved.order].sort(), [...every].sort());
  assert.ok(saved.order.indexOf('hand') < saved.order.indexOf('paint'));
  assert.equal(saved.order.indexOf('eraser'), saved.order.indexOf('paint') + 1);
  assert.deepEqual(saved.hidden, ['fill']);
  assert.deepEqual(order.normalizeTouchToolOrder({ order: 'x', hidden: every }).hidden, []);
});
