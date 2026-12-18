import test from 'node:test';
import assert from 'node:assert/strict';
import { liquifyTargetIds } from '../src/components/workspace/tools/useLiquifyTool.ts';

const L = (id: string, layerType: string, parentId: string | null = null, extra: Record<string, unknown> = {}) =>
  ({ id, layerType, parentId, isLocked: false, isVisible: true, sortOrder: 0, name: id, ...extra }) as never;

const layers = [
  L('g', 'group'), L('line', 'raster', 'g'), L('color', 'raster', 'g'), L('text', 'text', 'g'), L('locked', 'raster', 'g', { isLocked: true }),
  L('bg', 'raster'), L('other', 'raster'),
];
const yes = () => true;

test('liquify targets: one layer alone', () => {
  assert.deepEqual(liquifyTargetIds(layers[5], layers, undefined, yes), ['bg']);
  assert.deepEqual(liquifyTargetIds(layers[5], layers, new Set(['bg']), yes), ['bg']);
});

test('liquify targets: a folder warps its editable raster layers', () => {
  assert.deepEqual(liquifyTargetIds(layers[0], layers, undefined, yes), ['line', 'color']);
});

test('liquify targets: several picked layers, folders counted as their children, no repeats', () => {
  assert.deepEqual(liquifyTargetIds(layers[5], layers, new Set(['bg', 'g', 'line']), yes), ['line', 'color', 'bg']);
  // the active layer must be one of the picked ones
  assert.deepEqual(liquifyTargetIds(layers[6], layers, new Set(['bg', 'g']), yes), ['other']);
  // layers the painter may not edit drop out
  assert.deepEqual(liquifyTargetIds(layers[5], layers, new Set(['bg', 'other']), (l) => (l as { id: string }).id !== 'other'), ['bg']);
});
