import assert from 'node:assert/strict';
import test from 'node:test';
import { animationDisplay, frameSignature, keyedDrawingEnd } from '../src/engine/AnimationEngine';

type AnimLayer = Parameters<typeof keyedDrawingEnd>[0][number];

test('a mesh arriving after the playhead stops must invalidate its pending frame', () => {
  const base = { id: 'paper', isVisible: true, opacity: 1, parentId: null } as AnimLayer;
  const pending = { hash: 'mesh', key: 'pose', kind: 'deform' as const };
  const shown = (ready: boolean) => frameSignature([{ ...base, renderDeform: {
    ...pending, positions: ready ? new Float32Array([1, 4, 0, 0, 2, 1]) : undefined,
  } }]);
  assert.notEqual(shown(false), shown(true));
});

test('a puppet animated without transform keys changes the playback signature', () => {
  const layer = { id: 'v', layerType: 'raster', isVisible: true, opacity: 1, parentId: null, meta: {
    deformAnim: { enabled: true, mode: 'puppet', meshHash: 'a'.repeat(64),
      bounds: { minX: 0, minY: 0, width: 40, height: 40 },
      pins: [{ id: 'p', x: 10, y: 10 }],
      keyframes: [0, 6, 12].map(frame => ({ frame, easing: 'linear', pins: { p: { dx: frame === 6 ? 20 : 0, dy: 0 } } })),
    },
  } } as AnimLayer;
  assert.equal(keyedDrawingEnd([layer]), 13);
  assert.equal(keyedDrawingEnd([]), 1);
  const at = (time: number, exporting = false) => frameSignature(animationDisplay([layer], {
    activeFolderId: null, onion: null, time, exporting,
  }, 40, 40));
  assert.equal(new Set([0, 3, 6].map(f => at(f))).size, 3);
  for (const f of [0, 3, 6, 9, 12]) assert.equal(at(f), at(f, true));
});
