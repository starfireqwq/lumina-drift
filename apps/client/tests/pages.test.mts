import assert from 'node:assert/strict';
import test from 'node:test';
import {
  facingPage, hideOtherShots, layersInShot, mergeShotOrder, pageBindingOf, pageFoldersOf, resolveCurrentShot, sanitizeLayerMetaForType, shotFoldersOf, shotOfLayer, type LayerModel,
} from '@atelier/shared';
import { pageFileName, pageNumbersIn } from '../src/engine/pageExport';
import { pagePictureSize } from '../src/engine/pagePictures';
import { CanvasViewport } from '../src/engine/Viewport';

const layer = (id: string, sortOrder: number, extra: Partial<LayerModel> = {}) => ({ id, name: id, parentId: null, layerType: 'raster', sortOrder, isVisible: true, meta: null, ...extra }) as LayerModel;
const page = (id: string, sortOrder: number, meta = {}) => layer(id, sortOrder, { layerType: 'group', meta: { page: meta } });
const book = (meta = {}) => [layer('paper', 0), layer('b1', 1, { parentId: 'B' }), page('B', 2), layer('a1', 3, { parentId: 'A' }), page('A', 4, meta), layer('guides', 5)];
const ids = (layers: LayerModel[]) => layers.map((l) => l.id);

test('one page shows at a time, with the shared layers unless the page leaves them out', () => {
  const layers = book();
  assert.deepEqual(ids(pageFoldersOf(layers)), ['A', 'B']);
  assert.equal(shotFoldersOf(layers).length, 0);
  assert.equal(resolveCurrentShot(layers, 'gone'), 'A');
  assert.equal(shotOfLayer(layers, 'b1'), 'B');
  assert.deepEqual(ids(layersInShot(layers, 'B')), ['paper', 'b1', 'B', 'guides']);
  assert.deepEqual(ids(hideOtherShots(layers, 'B').filter((l) => !l.isVisible)), ['A']);
  const plain = book({ hideShared: true });
  assert.deepEqual(ids(layersInShot(plain, 'A')), ['a1', 'A']);
  assert.deepEqual(ids(hideOtherShots(plain, 'A').filter((l) => !l.isVisible)), ['paper', 'B', 'guides']);
  assert.equal(hideOtherShots(layers.filter((l) => !l.meta?.page), null).every((l) => l.isVisible), true);
  assert.deepEqual(mergeShotOrder(['paper', 'b1', 'B', 'a1', 'A', 'guides'], ['a1', 'paper', 'A', 'guides']), ['a1', 'b1', 'B', 'paper', 'A', 'guides']);
});

test('page marks are cleaned and stay on folders only', () => {
  const clean = (type: 'group' | 'raster', meta: unknown) => { const r = sanitizeLayerMetaForType(type, meta as never); assert.ok(r.ok); return r.meta ?? {}; };
  assert.deepEqual(clean('group', { page: { rtl: true, hideShared: 'yes', other: 1 } }), { page: { rtl: true } });
  assert.deepEqual(clean('raster', { page: {} }), {});
  assert.deepEqual(clean('group', { page: null }), {});
});

test('facing pages follow the cover and the reading direction', () => {
  const pairs = (binding = {}) => [0, 1, 2, 3].map((i) => { const f = facingPage(i, 4, binding); return f && `${f.index}${f.side[0]}`; });
  assert.deepEqual(pairs(), [null, '2r', '1l', null]);
  assert.deepEqual(pairs({ rtl: true }), [null, '2l', '1r', null]);
  assert.deepEqual(pairs({ noCover: true }), ['1r', '0l', '3r', '2l']);
  assert.deepEqual(pairs({ noCover: true, rtl: true }), ['1l', '0r', '3l', '2r']);
  assert.deepEqual(pageBindingOf([page('A', 1, { rtl: true, hideShared: true })]), { rtl: true });
});

test('fitting the view shows both facing pages', () => {
  const view = new CanvasViewport(1000, 1000);
  view.facing = 'right';
  view.centerInView(1300, 900);
  assert.ok(view.isFitTo(1300, 900));
  const left = view.canvasToScreen(0, 0), right = view.canvasToScreen(2000, 1000);
  assert.ok(left.x >= 0 && right.x <= 1300 && Math.abs(left.x - (1300 - right.x)) < 1);
  view.facing = null;
  assert.equal(view.isFitTo(1300, 900), false);
});

test('page ranges and file names', () => {
  assert.deepEqual(pageNumbersIn('3-1, 6 9', 6), [1, 2, 3, 6]);
  assert.deepEqual(pageNumbersIn('2、4～5', 9), [2, 4, 5]);
  for (const bad of ['', 'x', '1-', '0', '12']) assert.deepEqual(pageNumbersIn(bad, 6), []);
  assert.equal(pageFileName('book', 7, 40, 'png'), 'book_007.png');
  assert.equal(pageFileName('book', 7, 1200, 'jpg'), 'book_0007.jpg');
});

test('page pictures grow in steps and never beyond the page or the limit', () => {
  assert.deepEqual(pagePictureSize(2000, 3000, 0.2, 3072), { width: 683, height: 1024 });
  assert.deepEqual(pagePictureSize(2000, 3000, 4, 3072), { width: 2000, height: 3000 });
  assert.deepEqual(pagePictureSize(6000, 8000, 1, 1536), { width: 1152, height: 1536 });
});
