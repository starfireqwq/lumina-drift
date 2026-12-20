import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustmentKeysOutOfSync, evaluateAdjustmentKeys, metaWithAdjustmentKeys, moveAdjustmentKey, normalizeAdjustmentKeys,
  sanitizeLayerMetaForType, upsertAdjustmentKey, type LayerAdjustment,
} from '@atelier/shared';
import { animationDisplay, frameSignature } from '../src/engine/AnimationEngine.ts';
import { buildAdjustmentEditUndo } from '../src/components/workspace/adjustmentEditing.ts';

const hsl = (hue: number, lightness = 0, colorize = false): LayerAdjustment => ({ kind: 'hsl', params: { hue, saturation: 0, lightness, colorize } });

test('numbers ease between keys and hue takes the short way round', () => {
  const keys = normalizeAdjustmentKeys([
    { frame: 0, adjustment: hsl(170, -40), easing: 'linear' },
    { frame: 10, adjustment: hsl(-170, 40), easing: 'linear' },
  ]);
  const mid = evaluateAdjustmentKeys(keys, 5) as Extract<LayerAdjustment, { kind: 'hsl' }>;
  assert.equal(Math.abs(mid.params.hue), 180);
  assert.equal(mid.params.lightness, 0);
  const quarter = evaluateAdjustmentKeys(keys, 2.5) as Extract<LayerAdjustment, { kind: 'hsl' }>;
  assert.ok(quarter.params.hue > 170 || quarter.params.hue < -170);
  assert.deepEqual(evaluateAdjustmentKeys(keys, -3), keys[0].adjustment);
  assert.deepEqual(evaluateAdjustmentKeys(keys, 99), keys[1].adjustment);
  const stepped = normalizeAdjustmentKeys([{ ...keys[0], easing: 'step' }, keys[1]]);
  assert.deepEqual(evaluateAdjustmentKeys(stepped, 9), keys[0].adjustment);
});

test('curves and gradient maps hold when their point counts differ; switches hold', () => {
  const a: LayerAdjustment = { kind: 'curves', params: { master: [{ x: 0, y: 0 }, { x: 255, y: 255 }], red: [{ x: 0, y: 0 }, { x: 255, y: 255 }], green: [{ x: 0, y: 0 }, { x: 255, y: 255 }], blue: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } };
  const b: LayerAdjustment = { kind: 'curves', params: { ...a.params, master: [{ x: 0, y: 40 }, { x: 255, y: 255 }], red: [{ x: 0, y: 0 }, { x: 128, y: 200 }, { x: 255, y: 255 }] } };
  const keys = normalizeAdjustmentKeys([{ frame: 0, adjustment: a, easing: 'linear' }, { frame: 4, adjustment: b, easing: 'linear' }]);
  const mid = evaluateAdjustmentKeys(keys, 2) as Extract<LayerAdjustment, { kind: 'curves' }>;
  assert.equal(mid.params.master[0].y, 20);
  assert.equal(mid.params.red.length, 2);
  const g1: LayerAdjustment = { kind: 'gradient_map', params: { stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }], reverse: false } };
  const g2: LayerAdjustment = { kind: 'gradient_map', params: { stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }], reverse: true } };
  const gk = normalizeAdjustmentKeys([{ frame: 0, adjustment: g1, easing: 'linear' }, { frame: 2, adjustment: g2, easing: 'linear' }]);
  const gm = evaluateAdjustmentKeys(gk, 1) as Extract<LayerAdjustment, { kind: 'gradient_map' }>;
  assert.equal(gm.params.stops[0].color, '#800000');
  assert.equal(gm.params.reverse, false);
});

test('meta mirrors the current frame, old-version edits are spotted, sanitize keeps keys only on adjustment layers', () => {
  let keys = upsertAdjustmentKey([], 0, hsl(0, 0));
  keys = upsertAdjustmentKey(keys, 8, hsl(0, 80));
  const meta = metaWithAdjustmentKeys({ adjustment: hsl(0, 0) }, keys, 4);
  assert.equal((meta.adjustment as Extract<LayerAdjustment, { kind: 'hsl' }>).params.lightness, 40);
  assert.equal(meta.adjustmentKeysFrame, 4);
  assert.equal(adjustmentKeysOutOfSync(meta), false);
  assert.equal(adjustmentKeysOutOfSync({ ...meta, adjustment: hsl(30, 40) }), true);
  assert.deepEqual(Object.keys(metaWithAdjustmentKeys(meta, [], 4)).sort(), ['adjustment']);
  assert.deepEqual(moveAdjustmentKey(keys, 8, 0).map((k) => k.frame), [0]);
  const ok = sanitizeLayerMetaForType('adjustment', meta);
  assert.ok(ok.ok && ok.meta?.adjustmentKeys?.length === 2);
  const raster = sanitizeLayerMetaForType('raster', meta);
  assert.ok(raster.ok && raster.meta && !('adjustmentKeys' in raster.meta));
});

test('the timeline shows the keyed value per frame and frames with different values differ', () => {
  let keys = upsertAdjustmentKey([], 0, hsl(0, 0));
  keys = upsertAdjustmentKey(keys, 10, hsl(0, 50));
  const layer = { id: 'adj', parentId: null, layerType: 'adjustment', sortOrder: 0, isVisible: true, opacity: 1, meta: metaWithAdjustmentKeys({}, keys, 0) };
  const at = (time: number) => animationDisplay([layer], { time, activeFolderId: null, onion: null } as never);
  const shown = at(10)[0].meta!.adjustment as Extract<LayerAdjustment, { kind: 'hsl' }>;
  assert.equal(shown.params.lightness, 50);
  assert.notEqual(frameSignature(at(2)), frameSignature(at(6)));
});

test('editing a keyed layer writes a key at the frame; add-key makes the first one', () => {
  const plain = { id: 'a', meta: { adjustment: hsl(0, 0) } } as never;
  const first = buildAdjustmentEditUndo(plain, hsl(0, 0), 'u', 'd', 'op', 1, { frame: 3, force: true });
  assert.deepEqual(first?.metaAfter.adjustmentKeys?.map((k) => k.frame), [3]);
  const second = buildAdjustmentEditUndo({ id: 'a', meta: first!.metaAfter } as never, hsl(0, 60), 'u', 'd', 'op', 2, { frame: 9 });
  assert.deepEqual(second?.metaAfter.adjustmentKeys?.map((k) => k.frame), [3, 9]);
  assert.equal(buildAdjustmentEditUndo({ id: 'a', meta: second!.metaAfter } as never, hsl(0, 60), 'u', 'd', 'op', 3, { frame: 9 }), null);
  const unkeyed = buildAdjustmentEditUndo(plain, hsl(0, 10), 'u', 'd', 'op', 4, { frame: 5 });
  assert.equal(unkeyed?.metaAfter.adjustmentKeys, undefined);
});
