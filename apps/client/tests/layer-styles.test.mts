import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyLayerEffectsToRgba, attachmentHashesOf, computeLayerEffectsPadding, layerEffectsKey, normalizeLayerEffectsMeta, onLayerPatternImage,
  packPatternImage, provideLayerPatternImage, scaleLayerEffects, unpackPatternImage, type LayerEffectsMeta,
} from '@atelier/shared';
import { planFolderFilterMasks } from '../src/engine/filterMaskBake';
import {
  BUILT_IN_LAYER_STYLES, fullLayerEffects, importLayerStyles, layerStylePresets, layerStylesFile, savedLayerEffects, saveLayerStyle, sharedLightAngle, withLightAngle,
} from '../src/engine/layerStyles';
import { psdBakedEffects } from '../src/engine/psdLayerEffects';
import { layerAttachments } from '../src/services/layerAttachments';

const W = 60, H = 40;
/** A filled block from (15, 10) to (45, 30) */
const block = () => {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 10; y < 30; y++) for (let x = 15; x < 45; x++) px.set([120, 120, 120, 255], (y * W + x) * 4);
  return px;
};
const fx = (effects: object) => normalizeLayerEffectsMeta({ enabled: true, ...effects }) as LayerEffectsMeta;
const at = (px: Uint8ClampedArray, x: number, y: number) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];

test('inner effects stay inside the layer, and a shadow falls away from the light', () => {
  const out = applyLayerEffectsToRgba(block(), W, H, fx({ innerShadow: { enabled: true, color: '#000000', opacity: 1, blendMode: 'normal', angle: 180, distance: 5, blur: 0 } }));
  assert.equal(at(out, 14, 20)[3], 0);
  assert.deepEqual([at(out, 16, 20)[0], at(out, 25, 20)[0], at(out, 43, 20)[0]], [0, 120, 120]);
  const glow = applyLayerEffectsToRgba(block(), W, H, fx({ innerGlow: { enabled: true, color: '#ffffff', opacity: 1, blendMode: 'normal', radius: 6 } }));
  assert.ok(at(glow, 15, 20)[0] > at(glow, 18, 20)[0] && at(glow, 18, 20)[0] > at(glow, 30, 20)[0]);
  const centre = applyLayerEffectsToRgba(block(), W, H, fx({ innerGlow: { enabled: true, color: '#ffffff', opacity: 1, blendMode: 'normal', radius: 6, source: 'center' } }));
  assert.ok(at(centre, 30, 20)[0] > at(centre, 15, 20)[0]);
});

test('a layer that fills the canvas gets no inner shadow or bevel along the canvas edge', () => {
  const full = new Uint8ClampedArray(W * H * 4).fill(200).map((v, i) => (i % 4 === 3 ? 255 : v));
  const out = applyLayerEffectsToRgba(full, W, H, fx({ innerShadow: { enabled: true, distance: 9, choke: 3 }, innerGlow: { enabled: true }, bevel: { enabled: true } }));
  assert.deepEqual(out, full);
});

test('a bevel is bright towards the light and dark away from it; turned down it is the other way round', () => {
  const bevel = { enabled: true, angle: 90, size: 6, soften: 0, highlightBlend: 'normal', shadowBlend: 'normal' };
  const up = applyLayerEffectsToRgba(block(), W, H, fx({ bevel })), down = applyLayerEffectsToRgba(block(), W, H, fx({ bevel: { ...bevel, direction: 'down' } }));
  assert.ok(at(up, 30, 12)[0] > 200 && at(up, 30, 27)[0] < 80 && at(up, 30, 20)[0] === 120);
  assert.ok(at(down, 30, 12)[0] < 80 && at(down, 30, 27)[0] > 200);
  assert.equal(at(up, 30, 8)[3], 0);
  const outer = applyLayerEffectsToRgba(block(), W, H, fx({ bevel: { ...bevel, style: 'outer' } }));
  assert.ok(at(outer, 30, 7)[3] > 100 && at(outer, 30, 12)[0] === 120);
});

test('gradients and patterns go by the canvas, not by the part that is worked out', () => {
  const effects = fx({
    gradientOverlay: { enabled: true, start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.7 } }, patternOverlay: { enabled: true, pattern: 'scales', scale: 0.8, angle: 20 },
  });
  const whole = applyLayerEffectsToRgba(block(), W, H, effects);
  const left = 12, top = 8, w = 36, h = 25, part = new Uint8ClampedArray(w * h * 4), src = block();
  for (let y = 0; y < h; y++) part.set(src.subarray(((y + top) * W + left) * 4, ((y + top) * W + left + w) * 4), y * w * 4);
  const cut = applyLayerEffectsToRgba(part, w, h, effects, { x: left, y: top, canvasWidth: W, canvasHeight: H });
  for (let y = 0; y < h; y++) assert.deepEqual(cut.subarray(y * w * 4, (y + 1) * w * 4), whole.subarray(((y + top) * W + left) * 4, ((y + top) * W + left + w) * 4));
});

test('every setting of an effect changes its key; a scaled copy reaches as much less far', () => {
  const all = fx({ innerShadow: { enabled: true }, innerGlow: { enabled: true }, bevel: { enabled: true }, gradientOverlay: { enabled: true }, patternOverlay: { enabled: true } });
  const keys = new Set([layerEffectsKey(all)]);
  let count = 1;
  for (const name of ['innerShadow', 'innerGlow', 'bevel', 'gradientOverlay', 'patternOverlay'] as const) {
    for (const [field, value] of Object.entries(all[name]!)) {
      if (typeof value !== 'number') continue;
      keys.add(layerEffectsKey({ ...all, [name]: { ...all[name], [field]: value + 0.25 } }));
      count++;
    }
  }
  assert.equal(keys.size, count);
  assert.ok(computeLayerEffectsPadding(scaleLayerEffects(all, 0.5)) < computeLayerEffectsPadding(all));
  assert.deepEqual(normalizeLayerEffectsMeta(JSON.parse(JSON.stringify(all))), all);
  assert.equal(normalizeLayerEffectsMeta({ enabled: true, bevel: { enabled: true, size: 'big' } }), null);
});

test('a pattern of one\'s own travels as an attachment and shows once it is there', () => {
  const rgba = new Uint8Array(8 * 4 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 2 ? 250 : 5));
  const ref = { hash: 'ab'.repeat(32), width: 8, height: 4 };
  const effects = fx({ patternOverlay: { enabled: true, opacity: 1, image: ref } });
  assert.deepEqual(attachmentHashesOf([{ meta: { effects } }]), [ref.hash]);
  assert.deepEqual(applyLayerEffectsToRgba(block(), W, H, effects), block());
  let told = '';
  const stop = onLayerPatternImage((hash) => { told = hash; });
  provideLayerPatternImage(ref.hash, unpackPatternImage(ref, packPatternImage(rgba))!);
  stop();
  assert.equal(told, ref.hash);
  const out = applyLayerEffectsToRgba(block(), W, H, effects);
  assert.deepEqual([at(out, 16, 20)[0], at(out, 17, 20)[0], at(out, 24, 24)[0]], [5, 250, 5]);
  assert.equal(unpackPatternImage(ref, new Uint8Array([0, 1, 2])), null);
});

test('a folder with styles the file has no place for becomes one layer, but not around an animation', () => {
  const layer = (id: string, extra: object = {}) => ({ id, parentId: null, layerType: 'raster', name: id, isVisible: true, opacity: 1, blendMode: 'normal', sortOrder: 0, ...extra }) as any;
  const styled = (effects: object) => ({ layerType: 'group', meta: { effects: { enabled: true, ...effects } } });
  const shadow = { dropShadow: { enabled: true, opacity: 1 } }, pattern = { patternOverlay: fx({ patternOverlay: { enabled: true } }).patternOverlay };
  const names = (layers: any[], lost?: typeof psdBakedEffects) => planFolderFilterMasks(layers, lost).merged.map(({ id }) => id).join();
  assert.equal(names([layer('F', styled(shadow)), layer('a', { parentId: 'F' })]), 'F');
  assert.equal(names([layer('F', styled(shadow)), layer('a', { parentId: 'F' })], psdBakedEffects), '');
  assert.equal(names([layer('F', styled(pattern)), layer('a', { parentId: 'F' })], psdBakedEffects), 'F');
  assert.equal(names([layer('F', styled(shadow)), layer('A', { parentId: 'F', layerType: 'group', meta: { animation: { fps: 24 } } })]), '');
});

test('one light turns every effect that follows it, and only those', () => {
  const lit = fx({ bevel: { enabled: true, angle: 30, useLight: true }, innerShadow: { enabled: true, angle: 80, useLight: false }, dropShadow: { enabled: true, offsetX: 6, offsetY: 6, useLight: true, distance: 10 } });
  const turned = normalizeLayerEffectsMeta(withLightAngle(lit, 90))!;
  assert.deepEqual([turned.bevel!.angle, turned.innerShadow!.angle, turned.dropShadow!.offsetX, turned.dropShadow!.offsetY], [90, 80, 0, 10]);
  assert.equal(withLightAngle(fx({ bevel: { enabled: true, useLight: false } }), 90), null);
  const layers = [lit, lit, fx({ bevel: { enabled: true, angle: 10, useLight: true } }), fx({ bevel: { enabled: false, angle: 7, useLight: true } })].map((effects) => ({ meta: { effects } }));
  assert.equal(sharedLightAngle(layers), 30);
  assert.equal(sharedLightAngle([]), null);
});

test('a layer keeps only the effects somebody touched', () => {
  assert.equal(savedLayerEffects(fullLayerEffects(null)), null);
  const full = fullLayerEffects(null);
  const kept = savedLayerEffects({ ...full, enabled: true, bevel: { ...full.bevel, enabled: true }, border: { ...full.border, width: 9 } });
  assert.deepEqual(Object.keys(kept!).sort(), ['bevel', 'border', 'enabled']);
  assert.equal(fullLayerEffects(kept).border.width, 9);
});

test('own styles go to a file and come back with their picture; other files are refused', async () => {
  for (const { effects } of BUILT_IN_LAYER_STYLES) assert.deepEqual(normalizeLayerEffectsMeta(effects), effects);
  const bytes = packPatternImage(new Uint8Array(16).fill(200)), hash = await layerAttachments.put(bytes);
  const effects = fx({ patternOverlay: { enabled: true, image: { hash, width: 2, height: 2 } } });
  assert.ok(saveLayerStyle('  Dots ', effects));
  assert.equal(saveLayerStyle('empty', fullLayerEffects(null)), null);
  const text = await layerStylesFile(layerStylePresets.get());
  assert.equal(await importLayerStyles(new Blob([text])), 1);
  assert.deepEqual(layerStylePresets.get().map(({ name }) => name), ['Dots', 'Dots']);
  assert.deepEqual(layerStylePresets.get()[1].effects, layerStylePresets.get()[0].effects);
  const other = 'cd'.repeat(32);
  assert.equal(await importLayerStyles(new Blob([text.replaceAll(hash, other)])), 1);
  assert.equal(layerStylePresets.get()[2].effects.patternOverlay!.image ?? null, null);
  for (const bad of ['{}', 'no', JSON.stringify({ type: 'lumina-layer-styles', styles: [{ effects: 3 }] })]) await assert.rejects(importLayerStyles(new Blob([bad])));
  assert.equal(layerStylePresets.get().length, 3);
});
