import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hideOtherShots, layersInShot, mergeShotOrder, normalizeShotMeta, resolveCurrentShot, sanitizeLayerMetaForType,
  shotFoldersOf, shotLabel, shotOfLayer,
} from '@atelier/shared';

const L = (id: string, parentId: string | null, sortOrder: number, extra: Record<string, unknown> = {}) =>
  ({ id, parentId, sortOrder, layerType: 'raster', isVisible: true, ...extra });
const shot = (id: string, sortOrder: number, meta: Record<string, unknown> = {}) =>
  L(id, null, sortOrder, { layerType: 'group', meta: { shot: meta } });

const layers = [
  shot('s1', 100), L('a', 's1', 90), L('g', 's1', 80, { layerType: 'group' }), L('b', 'g', 70),
  shot('s2', 60, { number: 'S01-C002' }), L('c', 's2', 50),
  L('shared', null, 10),
];

test('shots come in strip order and the current one falls back to the first', () => {
  assert.deepEqual(shotFoldersOf(layers).map((s) => s.id), ['s1', 's2']);
  assert.equal(resolveCurrentShot(layers, 's2'), 's2');
  assert.equal(resolveCurrentShot(layers, 'gone'), 's1');
  assert.equal(resolveCurrentShot([L('x', null, 1)], 'x'), null);
  assert.equal(shotLabel(shotFoldersOf(layers)[1], 1), 'S01-C002');
  assert.equal(shotLabel(shotFoldersOf(layers)[0], 0), '1');
});

test('one shot is listed (plus shared layers) and the others are hidden', () => {
  assert.deepEqual(layersInShot(layers, 's1').map((l) => l.id), ['s1', 'a', 'g', 'b', 'shared']);
  assert.deepEqual(layersInShot(layers, 's2').map((l) => l.id), ['s2', 'c', 'shared']);
  assert.equal(shotOfLayer(layers, 'b'), 's1');
  assert.equal(shotOfLayer(layers, 'shared'), null);
  const shown = hideOtherShots(layers, 's2');
  assert.equal(shown.find((l) => l.id === 's1')!.isVisible, false);
  assert.equal(shown.find((l) => l.id === 's2')!.isVisible, true);
});

test('a reorder inside one shot keeps every other layer in place', () => {
  const all = ['shared', 'c', 's2', 'b', 'g', 'a', 's1'];
  const shownNew = ['shared', 'a', 'b', 'g', 's1'];
  assert.deepEqual(mergeShotOrder(all, shownNew), ['shared', 'c', 's2', 'a', 'b', 'g', 's1']);
  assert.deepEqual(mergeShotOrder(all, ['x']), all);
});

test('shot meta is cleaned and only kept on groups', () => {
  assert.deepEqual(normalizeShotMeta({ number: '  7 ', color: '#ef4444', note: 'n', disabled: true, junk: 1 }),
    { number: '7', color: '#EF4444', note: 'n', disabled: true });
  const g = sanitizeLayerMetaForType('group', { shot: { color: 'red' } } as never);
  assert.ok(g.ok && g.meta?.shot && !('color' in g.meta.shot));
  const r = sanitizeLayerMetaForType('raster', { shot: {} } as never);
  assert.ok(r.ok && !(r.meta && 'shot' in r.meta));
});
