import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { LayerEffectsInfo } from 'ag-psd';
import { applyLayerEffectsToRgba, layerEffectBlurRadius, normalizeLayerEffectsMeta, type LayerEffectsMeta } from '@atelier/shared';
import { mapPsdEffects, psdBakedEffects, readPsdEffects } from '../src/engine/psdLayerEffects';

const { writePsd, readPsd } = createRequire(import.meta.url)('ag-psd') as typeof import('ag-psd');
const pixels = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
const throughFile = (effects: LayerEffectsInfo | undefined) => {
  const file = writePsd({ width: 8, height: 8, imageData: { width: 8, height: 8, data: new Uint8ClampedArray(256) }, children: [{ name: 'A', left: 2, top: 2, right: 6, bottom: 6, imageData: pixels, effects }] } as any);
  return readPsd(new Uint8Array(file), { useRawData: true, skipThumbnail: true }).children![0].effects;
};

test('line, shadow, glow and overlay come back from a PSD as they were', () => {
  for (const [offsetX, offsetY] of [[6, 6], [-20, 3], [0, -15], [0, 0], [128, -128]]) {
    const fx = normalizeLayerEffectsMeta({
      enabled: true,
      border: { enabled: true, mode: 'edge', width: 7.5, color: '#ff8800', opacity: 0.8 },
      dropShadow: { enabled: true, color: '#102030', opacity: 0.45, offsetX, offsetY, blur: 10, spread: 4 },
      outerGlow: { enabled: true, color: '#60a5fa', opacity: 0.75, radius: 12, spread: 0 },
      colorOverlay: { enabled: true, color: '#6366f1', opacity: 0.6, blendMode: 'multiply' },
    }) as LayerEffectsMeta;
    const { effects, partial } = readPsdEffects(throughFile(mapPsdEffects(fx)));
    assert.equal(partial, false);
    const near = (a: any, b: any, path = ''): void => {
      if (typeof b === 'number') assert.ok(Math.abs(a - b) <= 0.11, `${path}: ${a} for ${b}`);
      else if (b && typeof b === 'object') for (const key of Object.keys(b)) near(a?.[key], b[key], `${path}.${key}`);
      else if (typeof b === 'string') assert.equal(String(a).toLowerCase(), b.toLowerCase(), path);
      else assert.equal(a, b, path);
    };
    near(effects, fx);
  }
});

const near = (a: any, b: any, path = ''): void => {
  if (typeof b === 'number') assert.ok(Math.abs(a - b) <= 0.11, `${path}: ${a} for ${b}`);
  else if (b && typeof b === 'object') for (const key of Object.keys(b)) near(a?.[key], b[key], `${path}.${key}`);
  else if (typeof b === 'string') assert.equal(String(a).toLowerCase(), b.toLowerCase(), path);
  else assert.equal(a, b, path);
};

test('inner shadow, inner glow, bevel and a straight gradient come back from a PSD as they were', () => {
  const stops = [{ offset: 0, color: '#ff0000', opacity: 1 }, { offset: 0.3, color: '#ffff00', opacity: 0.5 }, { offset: 1, color: '#0040ff', opacity: 1 }];
  const lines = [[[0.5, 0], [0.5, 1]], [[0.5, 0.9], [0.5, 0.2]], [[0.1, 0.4], [0.8, 0.4]], [[1, 0.5], [0, 0.5]]];
  for (const [i, [a, b]] of lines.entries()) {
    const fx = normalizeLayerEffectsMeta({
      enabled: true,
      innerShadow: { enabled: true, color: '#200040', opacity: 0.8, blendMode: 'multiply', angle: 120, useLight: true, distance: 9, blur: 12, choke: 4 },
      innerGlow: { enabled: true, color: '#ffee88', opacity: 0.9, blendMode: 'screen', radius: 16, choke: 2, source: i % 2 ? 'center' : 'edge' },
      bevel: {
        enabled: true, style: (['inner', 'outer', 'emboss'] as const)[i % 3], direction: i % 2 ? 'down' : 'up', depth: 1.5, size: 14, soften: 4, angle: 120, useLight: true,
        highlightColor: '#ffffff', highlightOpacity: 0.8, highlightBlend: 'screen', shadowColor: '#000000', shadowOpacity: 0.7, shadowBlend: 'overlay',
      },
      gradientOverlay: { enabled: true, opacity: 0.9, blendMode: 'multiply', shape: 'linear', edgeMode: 'clamp', stops, start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } },
    }) as LayerEffectsMeta;
    assert.equal(psdBakedEffects(fx), null);
    const file = throughFile(mapPsdEffects(fx, 120));
    assert.equal(file!.bevel!.useGlobalLight, true);
    const { effects, partial } = readPsdEffects(file, { globalAngle: 120 });
    assert.equal(partial, false);
    near(effects, fx);
  }
});

test('patterns, slanted gradients and what lies under a watercolour rim go into the pixels', () => {
  const gradient = { enabled: true, shape: 'linear', start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } };
  const baked = (effects: object) => Object.keys(psdBakedEffects(normalizeLayerEffectsMeta({ enabled: true, ...effects })) ?? {}).slice(1).sort().join();
  assert.equal(baked({ gradientOverlay: gradient }), '');
  assert.equal(baked({ gradientOverlay: { ...gradient, end: { x: 0.7, y: 1 } } }), 'gradientOverlay');
  assert.equal(baked({ gradientOverlay: { ...gradient, shape: 'radial' } }), 'gradientOverlay');
  assert.equal(baked({ patternOverlay: { enabled: true }, gradientOverlay: gradient }), 'patternOverlay');
  assert.equal(baked({ border: { enabled: true, mode: 'watercolor', width: 4 }, gradientOverlay: gradient, dropShadow: { enabled: true } }), 'border,gradientOverlay');
  assert.equal(baked({ patternOverlay: { enabled: false } }), '');
});

test('a shadow falls away from the light', () => {
  const { effects } = readPsdEffects({ dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 120, distance: { value: 100, units: 'Pixels' }, size: { value: 0, units: 'Pixels' } }] });
  assert.deepEqual([effects!.dropShadow!.offsetX, effects!.dropShadow!.offsetY], [50, 87]);
  const lit = readPsdEffects({ dropShadow: [{ enabled: true, useGlobalLight: true, color: { r: 0, g: 0, b: 0 }, angle: 120, distance: { value: 10, units: 'Pixels' } }] }, { globalAngle: 0, scale: 0.5 });
  assert.deepEqual([lit.effects!.dropShadow!.offsetX, lit.effects!.dropShadow!.offsetY], [-5, 0]);
});

test('effects without a counterpart are reported, switched-off ones are not', () => {
  const inner = { satin: { enabled: true, color: { r: 0, g: 0, b: 0 } } };
  assert.deepEqual(readPsdEffects(inner), { effects: null, partial: true });
  assert.deepEqual(readPsdEffects({ satin: { enabled: false } }), { effects: null, partial: false });
  assert.deepEqual(readPsdEffects({ ...inner, disabled: true }), { effects: null, partial: false });
  const off = readPsdEffects({ disabled: true, solidFill: [{ enabled: true, color: { fr: 1, fg: 0, fb: 0 }, opacity: 1 }] });
  assert.equal(off.effects!.enabled, false);
  assert.equal(off.effects!.colorOverlay!.color.toLowerCase(), '#ff0000');
  const centred = readPsdEffects({ stroke: [{ enabled: true, position: 'center', fillType: 'color', color: { r: 1, g: 2, b: 3 }, size: { value: 10, units: 'Pixels' }, opacity: 1 }] });
  assert.equal(centred.effects!.border!.width, 5);
  assert.equal(centred.partial, true);
});

test('a soft shape at the canvas edge goes on past it with its last pixel, as on the canvas', () => {
  const width = 90, height = 5, radius = 10, r = layerEffectBlurRadius(radius);
  const src = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < 6; x++) src[(y * width + x) * 4 + 3] = 255;
  const glow = { enabled: true, color: '#000000', opacity: 1, radius, spread: 0 };
  const out = applyLayerEffectsToRgba(src, width, height, { enabled: true, outerGlow: glow });
  // The kernel of three box blurs, reading the shape itself and never an already blurred edge
  const box = Array(2 * r + 1).fill(1 / (2 * r + 1));
  const twice = (a: number[], b: number[]) => { const c = Array(a.length + b.length - 1).fill(0); a.forEach((u, i) => b.forEach((v, j) => { c[i + j] += u * v; })); return c; };
  const kernel = twice(twice(box, box), box);
  for (let x = 6; x < width; x++) {
    const want = kernel.reduce((sum, w, i) => sum + (Math.max(0, x + i - 3 * r) < 6 ? w : 0), 0) * 255;
    assert.ok(Math.abs(out[(2 * width + x) * 4 + 3] - want) <= 1, `x ${x}: ${out[(2 * width + x) * 4 + 3]} for ${want}`);
  }
});

test('a spread shadow keeps the parts whose paint has moved off the canvas', () => {
  const width = 20, height = 20, src = new Uint8ClampedArray(width * height * 4);
  for (let x = 0; x < width; x++) src[(18 * width + x) * 4 + 3] = 255;
  const shadow = { enabled: true, color: '#000000', opacity: 1, offsetX: 0, offsetY: 4, blur: 0, spread: 5 };
  const out = applyLayerEffectsToRgba(src, width, height, { enabled: true, dropShadow: shadow });
  const column = Array.from({ length: height }, (_, y) => out[(y * width + 10) * 4 + 3]);
  // The line sits on row 22 as a shadow, five pixels thick on either side
  assert.deepEqual(column.map((a) => a > 127), column.map((_, y) => y >= 17));
});
