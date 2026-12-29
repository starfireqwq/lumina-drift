import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinWorkspaceLayout, loadDockLayout, sanitizeDockLayout, type DockLayoutState } from '../src/components/workspace/dockStore.ts';
import { getColorSlot, setColorSlot, slotColor, slotPatch } from '../src/components/color/activeColorSlot.ts';
import { createColorHistoryStore } from '../src/services/colorHistoryStore.ts';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager.ts';
import { fromWorking, grayFromDisplay, GRAY_MODELS, hdgToRgb, hdgToWorking, hexPointToHueDev, rgbToHdg, type Vec3 } from '../src/engine/color/constantGray.ts';
import { paintSlice, sliceGeometry } from '../src/engine/color/valueSlice.ts';

const fresh = () => loadDockLayout({ getItem: () => null });
/** A layout as 1.8.7 stored it: no swatches or colour history panel */
const older = (edit: (d: DockLayoutState) => void = () => {}) => {
  const d = structuredClone(fresh()) as DockLayoutState;
  delete (d.panels as Partial<DockLayoutState['panels']>).swatches;
  delete (d.panels as Partial<DockLayoutState['panels']>).colorHistory;
  d.order = d.order.filter((id) => id !== 'swatches' && id !== 'colorHistory');
  edit(d);
  return d;
};
const load = (d: DockLayoutState) => loadDockLayout({ getItem: () => JSON.stringify(d) });

test('swatches and colour history open as one tabbed panel under the colour wheel', () => {
  const d = fresh();
  assert.equal(d.panels.swatches.group, d.panels.colorHistory.group);
  assert.notEqual(d.panels.swatches.group, d.panels.color.group);
  const at = d.order.indexOf('color');
  assert.deepEqual(d.order.slice(at, at + 3), ['color', 'swatches', 'colorHistory']);
});

test('an older layout gets them where its colour panel is', () => {
  const right = load(older((d) => {
    d.panels.color = { ...d.panels.color, place: 'right', col: 1, weight: 4, group: 'layers' };
    d.panels.layers = { ...d.panels.layers, col: 1 };
    d.order = ['color', ...d.order.filter((id) => id !== 'color')];
  }));
  for (const id of ['swatches', 'colorHistory'] as const) {
    assert.equal(right.panels[id].place, 'right');
    assert.equal(right.panels[id].col, 1);
    assert.equal(right.panels[id].visible, true);
  }
  assert.ok(right.order.indexOf('swatches') > right.order.indexOf('layers'), 'after every tab of the group the colour panel is in');
  assert.ok(Math.abs(right.panels.color.weight + right.panels.swatches.weight - 4) < 1e-9, 'a tall colour panel shares its height');

  const hidden = load(older((d) => { d.panels.color = { ...d.panels.color, visible: false }; }));
  assert.equal(hidden.panels.swatches.visible, false);

  const full = load(older((d) => { d.panels.color = { ...d.panels.color, place: 'right', weight: 2.4 }; }));
  assert.equal(full.panels.swatches.group, 'color', 'navigator, layers and colour already stacked: tabs of the colour panel');
  assert.equal(full.panels.color.weight, 2.4);

  const floating = load(older((d) => { d.panels.color = { ...d.panels.color, place: 'float', float: { x: 50, y: 90, w: 280, h: 430 } }; }));
  assert.equal(floating.panels.swatches.place, 'float');
  assert.deepEqual([floating.panels.swatches.float.x, floating.panels.swatches.float.y], [338, 90]);

  const preset = sanitizeDockLayout(older((d) => { d.panels.color = { ...d.panels.color, place: 'right' }; }))!;
  assert.equal(preset.panels.swatches.place, 'right', 'saved workspaces too');
});

test('once placed, the painter\'s own arrangement stays', () => {
  const d = fresh();
  d.panels.swatches = { ...d.panels.swatches, place: 'right' };
  d.panels.colorHistory = { ...d.panels.colorHistory, visible: false };
  const again = load(d);
  assert.equal(again.panels.swatches.place, 'right');
  assert.equal(again.panels.colorHistory.visible, false);
});

test('the animation workspace keeps colour history grouped with colour and docks swatches on the right', () => {
  const { panels } = builtinWorkspaceLayout('animation');
  assert.equal(panels.swatches.place, 'right');
  assert.equal(panels.swatches.visible, true);
  assert.equal(panels.colorHistory.group, panels.color.group);
});

test('the chosen colour slot is shared, and picking a drawing colour leaves the transparent colour', () => {
  assert.equal(getColorSlot(), 'fg');
  assert.deepEqual(slotPatch('fg', '#112233'), { color: '#112233', isEraser: false });
  assert.deepEqual(slotPatch('bg', '#112233'), { secondaryColor: '#112233' });
  assert.equal(slotColor({ color: '#010101', secondaryColor: '#020202' }, 'bg'), '#020202');
  setColorSlot('bg');
  assert.equal(getColorSlot(), 'bg');
  setColorSlot('fg');
});

test('undo and redo of palette changes leave the other palettes alone', () => {
  const store = createColorHistoryStore(undefined);
  const step = (run: () => void) => { const before = store.getState(); run(); return { before, after: store.getState() }; };
  const mine = store.createPinnedSet('Mine', ['#111111', '#222222']);
  const names = () => store.getState().pinnedSets.map((s) => s.name);
  const colors = (id: string) => store.getState().pinnedSets.find((s) => s.id === id)?.colors.map((c) => c.hex);

  const removed = step(() => store.unpinColorFromActiveSet('#111111'));
  const deleted = step(() => store.deletePinnedSet(mine.id));
  const later = store.createPinnedSet('Later', ['#333333']);
  store.applyPaletteChange(deleted.after, deleted.before);
  assert.deepEqual(names(), ['Favorites', 'Mine', 'Later'], 'back in its place, the newer one stays');
  assert.equal(store.getState().activeSetId, mine.id, 'and shown');
  store.applyPaletteChange(removed.after, removed.before);
  assert.deepEqual(colors(mine.id), ['#111111', '#222222']);
  store.applyPaletteChange(removed.before, removed.after);
  store.applyPaletteChange(deleted.before, deleted.after);
  assert.deepEqual(names(), ['Favorites', 'Later']);
  assert.deepEqual(colors(later.id), ['#333333']);
});

test('undo of clearing the history keeps the colours used since in front', () => {
  const store = createColorHistoryStore(undefined);
  const before = store.getState().history;
  store.clearHistory();
  store.recordColor('#123456');
  store.restoreHistory(before);
  assert.deepEqual(store.getState().history, ['#123456', ...before]);
});

test('a palette change is a step of its own in the undo history', () => {
  const undo = new ScopedUndoManager();
  undo.push({
    opId: 'a', userId: 'me', layerId: '', opType: 'SWATCHES', beforeTiles: [], afterTiles: [], timestamp: 1,
    swatches: { kind: 'history', colors: ['#000000'] }, desc: 'x',
  });
  assert.equal(undo.getHistorySnapshot('me').undo[0].labelKey, 'swatches');
  assert.equal(undo.undoGroup('me', (_id, op) => Boolean(op?.swatches)).length, 1);
});

test('the value picker slice shows the exact colours', () => {
  const side = 60, radius = 28;
  const c = side / 2;
  const out = new Uint8ClampedArray(side * side * 4);
  for (const model of GRAY_MODELS) {
    for (const turn of [0, 35]) {
      const geometry = sliceGeometry(side, radius, turn);
      for (const shown of [0.03, 0.4, 0.9]) {
        const gray = grayFromDisplay(shown, model);
        paintSlice(geometry, gray, model, out);
        const rot = (-turn * Math.PI) / 180;
        for (let y = 0; y < side; y += 3) {
          for (let x = 0; x < side; x += 3) {
            const sx = (x + 0.5 - c) / radius, sy = (y + 0.5 - c) / radius;
            const hd = hexPointToHueDev(sx * Math.cos(rot) - sy * Math.sin(rot), sx * Math.sin(rot) + sy * Math.cos(rot));
            const at = (y * side + x) * 4;
            if (hd.deviation > 1) { assert.equal(out[at + 3], 0); continue; }
            const exact = fromWorking(hdgToWorking({ gray, hue: hd.hue, deviation: hd.deviation }, model), model);
            exact.forEach((v, k) => assert.ok(Math.abs(v - out[at + k]) <= 1, `${model} ${turn} ${shown} ${x},${y}: ${exact} / ${out.slice(at, at + 3)}`));
          }
        }
      }
    }
  }
});

test('a colour set by the channel sliders comes back from the picker unchanged', () => {
  for (const model of GRAY_MODELS) {
    for (let i = 0; i < 4000; i++) {
      const rgb = [(i * 37) % 256, (i * 101 + 13) % 256, (i * 197 + 91) % 256] as Vec3;
      assert.deepEqual(hdgToRgb(rgbToHdg(rgb, model), model), rgb);
    }
  }
});
