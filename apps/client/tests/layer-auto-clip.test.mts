import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayerModel } from '@atelier/shared';
import { shouldAutoClipInsertedLayer } from '../src/engine/layerHierarchy.ts';

type L = Pick<LayerModel, 'id' | 'parentId' | 'sortOrder' | 'layerType' | 'clipToBelow'>;
const layer = (id: string, sortOrder: number, options: Partial<L> = {}): L => ({
  id, sortOrder, parentId: null, layerType: 'raster', clipToBelow: false, ...options,
});
// bottom → top: base, c1 (clipped), c2 (clipped), free
const chain = [layer('base', 10), layer('c1', 20, { clipToBelow: true }), layer('c2', 30, { clipToBelow: true }), layer('free', 40)];
const root = { parentId: null };

test('a layer added between two clipped layers clips', () => {
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, aboveId: 'c1' }), true);
});

test('a layer added right above the base, under a clipped layer, clips', () => {
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, aboveId: 'base' }), true);
});

test('a layer added above the top clipped layer joins the chain', () => {
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, aboveId: 'c2' }), true);
});

test('a layer added above an unclipped layer with no clipped layer on top stays normal', () => {
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, aboveId: 'free' }), false);
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, aboveId: null }), false);
  assert.equal(shouldAutoClipInsertedLayer([layer('a', 10), layer('b', 20)], { ...root, aboveId: 'a' }), false);
});

test('inserting below a layer uses the same neighbours', () => {
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, belowId: 'c1' }), true);
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, belowId: 'free' }), true);
  assert.equal(shouldAutoClipInsertedLayer(chain, { ...root, belowId: 'base' }), false, 'nothing under it to clip to');
});

test('masks are skipped and only siblings in the same folder count', () => {
  const layers = [
    layer('base', 10), layer('mask', 15, { layerType: 'mask', parentId: 'base' }), layer('c1', 20, { clipToBelow: true }),
    layer('g', 50, { layerType: 'group' }), layer('inner', 45, { parentId: 'g' }),
  ];
  assert.equal(shouldAutoClipInsertedLayer(layers, { ...root, aboveId: 'base' }), true);
  assert.equal(shouldAutoClipInsertedLayer(layers, { parentId: 'g', aboveId: 'g' }), false);
});

test('adding at the top of a folder whose top layer is clipped joins that chain', () => {
  const layers = [
    layer('g', 50, { layerType: 'group' }), layer('inner', 40, { parentId: 'g' }), layer('innerClip', 45, { parentId: 'g', clipToBelow: true }),
  ];
  assert.equal(shouldAutoClipInsertedLayer(layers, { parentId: 'g', aboveId: 'g' }), true);
});
