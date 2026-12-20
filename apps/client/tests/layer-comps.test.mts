import test from 'node:test';
import assert from 'node:assert/strict';
import {
  captureLayerStates, createLayerComp, layerCompPatches, normalizeLayerComps, remapLayerComps,
} from '@atelier/shared';
import { compFileNames } from '../src/engine/layerCompsExport.ts';

const layer = (id: string, extra: Record<string, unknown> = {}) => ({
  id, isVisible: true, opacity: 1, blendMode: 'normal', meta: null, ...extra,
}) as never;

test('a comp records visibility, opacity, blend and effects, and patches only what differs', () => {
  const fx = { enabled: true, border: null };
  const layers = [layer('a'), layer('b', { opacity: 0.5, blendMode: 'multiply' }), layer('c', { meta: { effects: fx } })];
  const comp = createLayerComp('c1', 'Day', layers, 10);
  assert.deepEqual(comp.layers.b, { visible: true, opacity: 0.5, blendMode: 'multiply' });
  assert.equal(comp.layers.c.effects, true);
  assert.deepEqual(layerCompPatches(comp, layers), []);

  const changed = [layer('a', { isVisible: false }), layer('b', { opacity: 1, blendMode: 'multiply' }), layer('c', { meta: { effects: { ...fx, enabled: false } } }), layer('new')];
  const patches = layerCompPatches(comp, changed);
  assert.deepEqual(patches.map((p) => p.layerId), ['a', 'b', 'c']);
  assert.deepEqual(patches[0].props, { isVisible: true });
  assert.deepEqual(patches[1].props, { opacity: 0.5 });
  assert.equal((patches[2].props.meta as { effects: { enabled: boolean } }).effects.enabled, true);
});

test('normalize drops junk and remap follows new layer ids', () => {
  const comps = normalizeLayerComps([
    { id: 'x', name: 'Night', createdAt: 1, updatedAt: 2, layers: { a: { visible: false, opacity: 2, blendMode: 'screen' }, b: { visible: 'no' } } },
    { id: '', name: 'bad' },
    'nope',
  ]);
  assert.equal(comps.length, 1);
  assert.equal(comps[0].layers.a.opacity, 1);
  assert.equal(comps[0].layers.a.visible, false);
  const remapped = remapLayerComps(comps, new Map([['a', 'A2']]));
  assert.deepEqual(Object.keys(remapped[0].layers), ['A2']);
  assert.deepEqual(Object.keys(captureLayerStates([layer('q')])), ['q']);
});

test('zip names stay unique and file-safe', () => {
  const names = compFileNames([
    { id: '1', name: 'A/B', createdAt: 0, updatedAt: 0, layers: {} },
    { id: '2', name: 'A/B', createdAt: 0, updatedAt: 0, layers: {} },
    { id: '3', name: '   ', createdAt: 0, updatedAt: 0, layers: {} },
  ], 'pic');
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 3);
  assert.ok(names.every((n) => n.startsWith('pic_') && n.endsWith('.png') && !n.slice(4).includes('/')));
  assert.equal(names[2], 'pic_comp3.png');
});
