import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyLayerEffectsToRgba, DEFAULT_LAYER_FOIL_EFFECT, layerEffectsKey, normalizeLayerEffectsMeta, scaleLayerEffects, tileToRgba, turnedFoilLight,
  type LayerEffectsMeta, type LayerFoilEffect,
} from '@atelier/shared';
import { MATERIAL_BRUSH_PRESETS, materialLayerFoil } from '../src/engine/materialBrush';
import { BUILT_IN_LAYER_STYLES, FOIL_KINDS, fullLayerEffects, savedLayerEffects } from '../src/engine/layerStyles';
import { psdBakedEffects } from '../src/engine/psdLayerEffects';
import { selectionTiles } from '../src/components/workspace/useFoilLayer';

const W = 256, H = 192;
const foil = (patch: Partial<LayerFoilEffect> = {}) => normalizeLayerEffectsMeta({ enabled: true, foil: { ...DEFAULT_LAYER_FOIL_EFFECT, enabled: true, ...patch } }) as LayerEffectsMeta;
/** A filled disc with a soft edge */
const disc = (w = W, h = H) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) - h * 0.4;
    px.set([40, 90, 200, Math.round(255 * Math.max(0, Math.min(1, 0.5 - d)))], (y * w + x) * 4);
  }
  return px;
};
const light = (px: ArrayLike<number>, i: number) => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.6 + px[i * 4 + 2] * 0.1;

test('foil covers the layer without changing its shape, and nothing is left when it is off', () => {
  const src = disc(), out = applyLayerEffectsToRgba(disc(), W, H, foil());
  let low = 255, high = 0;
  for (let i = 0; i < W * H; i++) {
    assert.equal(out[i * 4 + 3], src[i * 4 + 3]);
    if (src[i * 4 + 3] === 255) { low = Math.min(low, light(out, i)); high = Math.max(high, light(out, i)); }
  }
  assert.ok(high - low > 90, `bright and dark metal (${low} to ${high})`);
  assert.deepEqual(applyLayerEffectsToRgba(disc(), W, H, foil({ enabled: false })), src);
  assert.deepEqual(applyLayerEffectsToRgba(disc(), W, H, foil({ opacity: 0 })), src);
});

test('the foil can keep the colours painted on the layer', () => {
  const gold = applyLayerEffectsToRgba(disc(), W, H, foil()), own = applyLayerEffectsToRgba(disc(), W, H, foil({ ownColor: true }));
  const sum = (px: Uint8ClampedArray) => px.reduce((s, v, i) => { if (i % 4 < 3) s[i % 4] += v; return s; }, [0, 0, 0]);
  assert.ok(sum(gold)[0] > sum(gold)[2] * 1.5);
  assert.ok(sum(own)[2] > sum(own)[0] * 1.5);
});

test('raised and pressed foil catch the light on opposite sides', () => {
  const src = disc(), smooth = { crinkle: 0, grain: 0, angle: 90, reliefSize: 10, reliefDepth: 2 };
  const [flat, up, down] = (['flat', 'up', 'down'] as const).map((relief) => applyLayerEffectsToRgba(disc(), W, H, foil({ ...smooth, relief })));
  const gain = (px: Uint8ClampedArray, y: number) => {
    let sum = 0;
    for (let x = W / 2 - 20; x < W / 2 + 20; x++) sum += light(px, y * W + x) - light(flat, y * W + x);
    return sum / 40;
  };
  const top = Math.round(H * 0.1) + 4, bottom = H - 1 - top;
  assert.equal(src[(top * W + W / 2) * 4 + 3], 255);
  assert.ok(gain(up, top) - gain(up, bottom) > 8, `${gain(up, top)} ${gain(up, bottom)}`);
  assert.ok(gain(down, bottom) - gain(down, top) > 8, `${gain(down, top)} ${gain(down, bottom)}`);
  assert.ok(Math.abs(gain(up, H / 2)) < 2);
});

test('a piece of the canvas shows the same foil as the whole', () => {
  const whole = applyLayerEffectsToRgba(disc(), W, H, foil()), x0 = 70, y0 = 50, w = 90, h = 60, piece = new Uint8ClampedArray(w * h * 4), src = disc();
  for (let y = 0; y < h; y++) piece.set(src.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x0 + w) * 4), y * w * 4);
  const out = applyLayerEffectsToRgba(piece, w, h, foil(), { x: x0, y: y0, canvasWidth: W, canvasHeight: H });
  for (let y = 0; y < h; y++) for (let i = 0; i < w * 4; i++) assert.equal(out[y * w * 4 + i], whole[((y0 + y) * W + x0) * 4 + i]);
});

test('the picture exported at half the size has its light in the same places', () => {
  const effects = foil({ crinkle: 0, grain: 0, relief: 'up' });
  const big = applyLayerEffectsToRgba(disc(W * 2, H * 2), W * 2, H * 2, effects), small = applyLayerEffectsToRgba(disc(), W, H, scaleLayerEffects(effects, 0.5));
  let off = 0, count = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (small[(y * W + x) * 4 + 3] === 255 && big[(y * 2 * W * 2 + x * 2) * 4 + 3] === 255) {
    off += Math.abs(light(small, y * W + x) - light(big, y * 2 * W * 2 + x * 2));
    count++;
  }
  assert.ok(off / count < 5, String(off / count));
});

test('values from a file are kept in range, and a broken foil is turned down', () => {
  const wild = foil({ roughness: 7, bands: 900, reliefSize: -4, tilt: -3 }).foil!;
  assert.deepEqual([wild.roughness, wild.bands, wild.reliefSize, wild.tilt], [1, 8, 1, -1]);
  assert.equal(foil({ relief: 'sideways' as never }).foil!.relief, 'flat');
  for (const bad of [{ color: 'gold' }, { env: 'mall' }, { roughness: 'x' }]) assert.equal(normalizeLayerEffectsMeta({ enabled: true, foil: { ...DEFAULT_LAYER_FOIL_EFFECT, enabled: true, ...bad } }), null);
  const same = foil();
  assert.deepEqual(normalizeLayerEffectsMeta(JSON.parse(JSON.stringify(same))), same);
  assert.deepEqual(savedLayerEffects(fullLayerEffects(same))?.foil, same.foil);
  assert.notEqual(layerEffectsKey(foil({ tilt: 0.2 })), layerEffectsKey(same));
});

test('tilting the card moves the light; facing the front leaves it', () => {
  const at = { angle: 135, tilt: 0.1 };
  assert.deepEqual(turnedFoilLight(at, 0, 0), at);
  assert.notEqual(turnedFoilLight(at, 0.5, 0).tilt, at.tilt);
  assert.notEqual(turnedFoilLight(at, 0, 0.5).angle, at.angle);
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const turned = turnedFoilLight({ angle: 170, tilt: 0.9 }, x, y);
    assert.ok(Math.abs(turned.angle) <= 180 && Math.abs(turned.tilt) <= 1);
  }
});

test('a layered file gets the foil worked in together with the colours under it, and keeps shadows editable', () => {
  const effects = { ...foil(), dropShadow: fullLayerEffects(null).dropShadow, colorOverlay: { ...fullLayerEffects(null).colorOverlay, enabled: true } };
  effects.dropShadow = { ...effects.dropShadow, enabled: true };
  const baked = psdBakedEffects(effects);
  assert.ok(baked?.foil?.enabled && baked.colorOverlay?.enabled);
  assert.ok(!baked?.dropShadow);
});

test('every foil and every material of the library makes a valid layer', () => {
  for (const { id, foil: kind } of FOIL_KINDS) assert.deepEqual(foil(kind).foil, { ...DEFAULT_LAYER_FOIL_EFFECT, enabled: true, ...kind }, id);
  for (const { id } of MATERIAL_BRUSH_PRESETS) assert.ok(foil(materialLayerFoil(id)).foil, id);
  assert.equal(materialLayerFoil('gold_foil', '#112233').color, '#112233');
  assert.equal(materialLayerFoil('emboss').relief, 'up');
  assert.ok(BUILT_IN_LAYER_STYLES.find((s) => s.id === 'gold')!.effects.foil?.enabled);
});

test('a selection across tiles becomes the same shape in one colour', async () => {
  const width = 600, height = 300, data = new Uint8Array(width * height);
  for (let y = 100; y < 290; y++) for (let x = 200; x < 560; x++) data[y * width + x] = x < 210 ? 128 : 255;
  const tiles = await selectionTiles({ width, height, data, bounds: { minX: 200, minY: 100, maxX: 559, maxY: 289 } }, '#F5C542');
  assert.deepEqual(tiles.map((t) => `${t.col}_${t.row}:${t.width}x${t.height}`), ['0_0:256x256', '1_0:256x256', '2_0:88x256', '0_1:256x44', '1_1:256x44', '2_1:88x44']);
  for (const tile of tiles) {
    const px = tileToRgba(tile);
    for (let y = 0; y < tile.height; y += 7) for (let x = 0; x < tile.width; x += 5) {
      const a = data[(tile.row * 256 + y) * width + tile.col * 256 + x], i = (y * tile.width + x) * 4;
      assert.deepEqual([...px.subarray(i, i + 4)], [0xf5, 0xc5, 0x42, 255].map((v) => Math.round((v * a) / 255)));
    }
  }
});
