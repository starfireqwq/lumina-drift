import test from 'node:test';
import assert from 'node:assert/strict';
import type { SkeletonRigMeta } from '@atelier/shared';
import { animationDisplay, exportSegments, frameSignature } from '../src/engine/AnimationEngine';

function fixture(dynamic: boolean) {
  const rig: SkeletonRigMeta = {
    enabled: true, bindings: [], ikChains: [],
    bones: [{ id: 'arm', name: 'arm', parentId: null, restX: 0, restY: 0, length: 10, restAngle: 0 }],
    keyframes: [0, 10].map(frame => ({
      frame, easing: 'linear', bones: {},
      ...(dynamic ? { zOrder: { a: frame ? 1 : -1, b: frame ? -1 : 1 } } : {}),
    })),
  };
  const layer = (id: string, parentId: string | null, sortOrder: number) =>
    ({ id, parentId, sortOrder, layerType: parentId ? 'raster' : 'group', opacity: 1, isVisible: true });
  return [{ ...layer('rig', null, 1), meta: { rig } }, layer('b', 'rig', 42), layer('a', 'rig', 3),
    layer('plain', null, 50), layer('p', 'plain', 62), layer('q', 'plain', 55)];
}
const show = (layers: ReturnType<typeof fixture>, time: number) =>
  animationDisplay(layers, { time, activeFolderId: null, onion: null });
const order = (l: { sortOrder: number }) => l.sortOrder;

test('rig keys exchange direct child slots and invalidate the frame signature', () => {
  const layers = fixture(true);
  const first = show(layers, 0), last = show(layers, 10);
  assert.deepEqual(first.map(order), [1, 42, 3, 50, 62, 55]);
  assert.deepEqual(last.map(order), [1, 3, 42, 50, 62, 55]);
  assert.notEqual(frameSignature(first), frameSignature(last));
  assert.deepEqual(exportSegments(layers, 0, 10, null, 128, 128), [{ time: 0, hold: 10 }, { time: 10, hold: 1 }]);
  assert.deepEqual(layers.map(order), first.map(order));
});

test('legacy rigs and ordinary groups retain their original slots', () => {
  const layers = fixture(false);
  for (const time of [0, 10]) assert.deepEqual(show(layers, time).map(order), layers.map(order));
});
