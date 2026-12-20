import test from 'node:test';
import assert from 'node:assert/strict';
import { shotThumbLayers } from '../src/components/workspace/useShotThumbnails.ts';

const L = (id: string, parentId: string | null, sortOrder: number, extra: Record<string, unknown> = {}) =>
  ({ id, parentId, sortOrder, layerType: 'raster', isVisible: true, opacity: 1, blendMode: 'normal', name: id, ...extra }) as any;

test('a shot thumbnail stacks that shot plus the shared layers, bottom first', () => {
  const layers = [
    L('s1', null, 100, { layerType: 'group', meta: { shot: {} }, opacity: 0.5 }), L('a', 's1', 90, { blendMode: 'multiply' }), L('hidden', 's1', 85, { isVisible: false }),
    L('s2', null, 60, { layerType: 'group', meta: { shot: {} } }), L('c', 's2', 50),
    L('bg', null, 10), L('adj', null, 20, { layerType: 'adjustment' }),
  ];
  assert.deepEqual(shotThumbLayers(layers, 's1'), [
    { id: 'bg', opacity: 1, blend: 'source-over' },
    { id: 'a', opacity: 0.5, blend: 'multiply' },
  ]);
  assert.deepEqual(shotThumbLayers(layers, 's2').map((l) => l.id), ['bg', 'c']);
});
