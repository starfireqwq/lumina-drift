import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYER_TEXT, normalizeTextMeta, type LayerTextMeta } from '@atelier/shared';
import { textPaintPasses, textWarpOffset } from '../src/engine/textLayer.ts';
import { translations } from '../src/locales/all.ts';

const base = (extra: Partial<LayerTextMeta> = {}): LayerTextMeta => ({ ...DEFAULT_LAYER_TEXT, x: 10, y: 20, ...extra });
const EXTRA_KEYS = ['outerStrokeWidth', 'outerStrokeColor', 'rotationDeg', 'underline', 'strikethrough', 'background', 'gradientFill', 'warp'];

test('older text meta normalizes without gaining any of the new keys', () => {
  const legacy = { content: '縦中横 12', x: 5, y: 6, vertical: true, fontFamily: 'serif', fontSize: 40, color: '#112233', strokeColor: '#ffffff', strokeWidth: 3, lineHeight: 1.4, shadow: { color: '#000000', offsetX: 2, offsetY: 3, blur: 4, opacity: 0.5 } };
  const meta = normalizeTextMeta(legacy)!;
  for (const key of EXTRA_KEYS) assert.equal(key in meta, false, `${key} stays absent`);
  assert.equal(meta.vertical, true);
  assert.equal(meta.strokeWidth, 3);
  assert.deepEqual(meta.shadow, legacy.shadow);
});

test('new text style fields survive normalize and are clamped', () => {
  const meta = normalizeTextMeta({
    ...base(),
    outerStrokeWidth: 400, outerStrokeColor: 'nope', rotationDeg: 540, underline: true, strikethrough: 'yes',
    background: { color: '#00ff00', opacity: 3, padding: -4, radius: 12 },
    gradientFill: { from: '#ff0000', to: 'bad', angle: 1000 },
    warp: { style: 'spiral', amount: 250 },
  })!;
  assert.equal(meta.outerStrokeWidth, 100);
  assert.equal(meta.outerStrokeColor, '#000000');
  assert.equal(meta.rotationDeg, 180);
  assert.equal(meta.underline, true);
  assert.equal('strikethrough' in meta, false, 'a non-boolean flag is dropped');
  assert.deepEqual(meta.background, { color: '#00ff00', opacity: 1, padding: 0, radius: 12 });
  assert.deepEqual(meta.gradientFill, { from: '#ff0000', to: '#ffffff', angle: 360 });
  assert.deepEqual(meta.warp, { style: 'none', amount: 100 });
  assert.equal(normalizeTextMeta({ ...base(), rotationDeg: -190 })!.rotationDeg, 170);
  assert.equal(normalizeTextMeta({ ...base(), background: null, gradientFill: null, warp: null })!.background, null);
});

test('paint passes: outer stroke wraps the inner one in both paint orders', () => {
  const kinds = (m: LayerTextMeta) => textPaintPasses(m).map((p) => p.kind === 'fill' ? 'fill' : `${p.color}:${p.width}`);
  // No outer stroke: identical to the old single-stroke passes
  assert.deepEqual(kinds(base({ strokeWidth: 0 })), ['fill']);
  assert.deepEqual(kinds(base({ strokeWidth: 4, strokeColor: '#fff' })), ['#fff:8', 'fill']);
  assert.deepEqual(kinds(base({ strokeWidth: 4, strokeColor: '#fff', paintOrder: 'stroke-front' })), ['fill', '#fff:4']);
  // Behind: the outer ring reaches inner + outer px beyond the glyph edge
  assert.deepEqual(kinds(base({ strokeWidth: 4, strokeColor: '#fff', outerStrokeWidth: 3, outerStrokeColor: '#f00' })), ['#f00:14', '#fff:8', 'fill']);
  // Front: the inner stroke reaches inner / 2 out, so the outer ring is inner + 2 × outer wide
  assert.deepEqual(kinds(base({ strokeWidth: 4, strokeColor: '#fff', outerStrokeWidth: 3, outerStrokeColor: '#f00', paintOrder: 'stroke-front' })), ['#f00:10', 'fill', '#fff:4']);
  // Outer stroke alone (no inner) still outlines the fill
  assert.deepEqual(kinds(base({ strokeWidth: 0, outerStrokeWidth: 5, outerStrokeColor: '#00f' })), ['#00f:10', 'fill']);
});

test('warp offsets: arc peaks in the middle, wave and flag are zero at the ends', () => {
  assert.equal(textWarpOffset('none', 50, 0.3), 0);
  assert.equal(textWarpOffset('arc', 50, 0), -0);
  assert.equal(textWarpOffset('arc', 50, 1), -0);
  assert.equal(textWarpOffset('arc', 50, 0.5), -50);
  assert.ok(Math.abs(textWarpOffset('wave', 50, 0.25) - 50) < 1e-9);
  assert.ok(Math.abs(textWarpOffset('wave', 50, 1)) < 1e-9);
  assert.ok(Math.abs(textWarpOffset('flag', 50, 0.25)) < Math.abs(textWarpOffset('flag', 50, 0.75)), 'flag grows toward the free end');
  assert.equal(Math.sign(textWarpOffset('arc', -50, 0.5)), 1, 'negative amount bends the other way');
});

test('textPlus strings exist and are non-empty in all four locales', () => {
  const keys = Object.keys(translations['en-US'].textPlus);
  assert.ok(keys.length >= 20);
  for (const [locale, tr] of Object.entries(translations)) {
    for (const key of keys) assert.ok(String((tr.textPlus as Record<string, string>)[key] ?? '').trim(), `${locale}.textPlus.${key}`);
  }
});

test('renderText draws the decoration bars, background box, rotation and keeps old output without new fields', async (t) => {
  const { renderText } = await import('../src/engine/textLayer.ts');
  const calls: string[] = [];
  const canvases: { width: number; height: number }[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => {
      const canvas = { width: 0, height: 0, getContext: () => ctx };
      canvases.push(canvas);
      const ctx: Record<string, unknown> = {
        font: '10px sans-serif', fillStyle: '', strokeStyle: '', lineWidth: 1,
        measureText: (text: string) => ({ width: text.length * 10 }),
        translate() {}, save() {}, restore() {}, scale() {},
        rotate: (a: number) => calls.push(`rotate:${a.toFixed(3)}`),
        fillText: (text: string) => calls.push(`fill:${text}`),
        strokeText: (text: string) => calls.push(`stroke:${text}:${ctx.lineWidth}`),
        fillRect: () => calls.push(`rect:${ctx.fillStyle}`),
        beginPath() {}, moveTo() {}, arcTo: () => calls.push('arcTo'), closePath() {},
        fill: () => calls.push(`fillPath:${ctx.fillStyle}`),
        drawImage: () => calls.push('drawImage'),
        createLinearGradient: () => ({ addColorStop: () => calls.push('stop') }),
      };
      return canvas;
    },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const plain = renderText(base({ content: 'AB', strokeWidth: 0 }));
  assert.deepEqual(calls, ['fill:AB'], 'no new fields: only the text fill, no extra passes');
  const plainSize = [plain.canvas.width, plain.canvas.height];

  calls.length = 0;
  renderText(base({ content: 'AB', strokeWidth: 0, underline: true, strikethrough: true, color: '#123456' }));
  assert.deepEqual(calls.filter((c) => c.startsWith('rect:')), ['rect:#123456', 'rect:#123456'], 'one underline + one strikethrough bar per line');

  calls.length = 0;
  const boxed = renderText(base({ content: 'AB', strokeWidth: 0, background: { color: '#ff0000', opacity: 0.5, padding: 10, radius: 4 } }));
  assert.equal(calls[0], 'arcTo');
  assert.ok(calls.includes('fillPath:rgba(255, 0, 0, 0.5)'), 'background is painted first at its opacity');
  assert.equal(boxed.canvas.width, plainSize[0] + 20, 'padding grows the canvas on both sides');

  calls.length = 0;
  renderText(base({ content: 'AB', strokeWidth: 2, outerStrokeWidth: 3, outerStrokeColor: '#000000' }));
  assert.deepEqual(calls.filter((c) => c.startsWith('stroke:')), ['stroke:AB:10', 'stroke:AB:4'], 'outer ring then inner stroke');

  calls.length = 0;
  canvases.length = 0;
  const turned = renderText(base({ content: 'AB', strokeWidth: 0, rotationDeg: 90 }));
  assert.ok(calls.includes(`rotate:${(Math.PI / 2).toFixed(3)}`));
  const src = canvases.at(-2)!;
  assert.ok(Math.abs(turned.canvas.width - src.height) <= 1 && Math.abs(turned.canvas.height - src.width) <= 1, '90° swaps the canvas sides (±1px rounding)');
  calls.length = 0;
  renderText(base({ content: 'AB', strokeWidth: 0, gradientFill: { from: '#000000', to: '#ffffff', angle: 0 } }));
  assert.equal(calls.filter((c) => c === 'stop').length, 2);
});
