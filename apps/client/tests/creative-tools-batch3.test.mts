import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTipFromPixels, TIP_MAX_SIDE } from '../src/engine/tipFromPixels.ts';

const region = (w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(fill(x, y), (y * w + x) * 4);
  return px;
};

test('tip from a transparent layer uses alpha and trims to the content', () => {
  const px = region(10, 10, (x, y) => (x >= 3 && x <= 5 && y >= 2 && y <= 7 ? [255, 0, 0, 200] : [0, 0, 0, 0]));
  const tip = buildTipFromPixels(px, 10, 10, new Uint8Array(100).fill(255))!;
  assert.equal(tip.source, 'alpha');
  assert.equal(tip.width, 3);
  assert.equal(tip.height, 6);
  assert.equal(tip.data[3], 200);
  assert.deepEqual([...tip.data.slice(0, 3)], [255, 255, 255]);
});

test('tip from an opaque sketch uses darkness, masked by the selection', () => {
  const px = region(8, 8, (x) => (x === 4 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const mask = new Uint8Array(64);
  for (let i = 0; i < 64; i++) if (i % 8 >= 2) mask[i] = 255;
  const tip = buildTipFromPixels(px, 8, 8, mask)!;
  assert.equal(tip.source, 'darkness');
  assert.equal(tip.width, 1);
  assert.equal(tip.height, 8);
  assert.equal(tip.data[3], 255);
});

test('colour stamp tips keep the picture colours, opaque areas included', () => {
  // opaque leaf picture: left half green, right half yellow
  const px = region(4, 2, (x) => (x < 2 ? [0, 200, 0, 255] : [250, 220, 0, 255]));
  const tip = buildTipFromPixels(px, 4, 2, new Uint8Array(8).fill(255), { keepColor: true })!;
  assert.equal(tip.source, 'color');
  assert.equal(tip.width, 4);
  assert.deepEqual([...tip.data.slice(0, 4)], [0, 200, 0, 255]);
  assert.deepEqual([...tip.data.slice(12, 16)], [250, 220, 0, 255]);
  // downscaled edges average colour by coverage, so transparency does not darken them
  const big = region(1200, 1, (x) => (x % 2 === 0 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  const scaled = buildTipFromPixels(big, 1200, 1, new Uint8Array(1200).fill(255), { keepColor: true })!;
  assert.equal(scaled.width, TIP_MAX_SIDE);
  assert.equal(scaled.data[0], 255);
  assert.ok(scaled.data[3] > 100 && scaled.data[3] < 160);
});

test('large selections are scaled down and empty ones give nothing', () => {
  const w = 1200, h = 300;
  const tip = buildTipFromPixels(region(w, h, () => [0, 0, 0, 255 - 1]), w, h, new Uint8Array(w * h).fill(255))!;
  assert.equal(tip.width, TIP_MAX_SIDE);
  assert.equal(tip.height, 128);
  assert.equal(buildTipFromPixels(region(4, 4, () => [0, 0, 0, 0]), 4, 4, new Uint8Array(16).fill(255)), null);
  assert.equal(buildTipFromPixels(region(4, 4, () => [0, 0, 0, 255]), 4, 4, new Uint8Array(16)), null);
});

test('lab conversion round-trips and colour transfer moves the mean to the reference', async () => {
  const { rgbToLab, labToRgb, computeColorStats, applyColorTransfer } = await import('@atelier/shared');
  for (const c of [[0, 0, 0], [255, 255, 255], [200, 30, 90], [12, 180, 240]] as const) {
    const back = labToRgb(...rgbToLab(c[0], c[1], c[2]));
    back.forEach((v, i) => assert.ok(Math.abs(v - c[i]) <= 1, `${v} vs ${c[i]}`));
  }
  const w = 16, h = 16;
  // Source: greys; reference: warm oranges.
  const src = region(w, h, (x) => [60 + x * 8, 60 + x * 8, 60 + x * 8, 255]);
  const ref = region(w, h, (x, y) => [200 + (x % 4) * 10, 100 + y * 4, 40, 255]);
  const s = computeColorStats(src)!;
  const r = computeColorStats(ref)!;
  const out = applyColorTransfer({ pixels: src, width: w, height: h }, { source: s, reference: r, strength: 1 });
  const o = computeColorStats(out)!;
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(o.mean[c] - r.mean[c]) < 3, `channel ${c}: ${o.mean[c]} vs ${r.mean[c]}`);
  // Keep lightness: L mean stays, colour moves.
  const kept = computeColorStats(applyColorTransfer({ pixels: src, width: w, height: h }, { source: s, reference: r, strength: 1, keepLightness: true }))!;
  assert.ok(Math.abs(kept.mean[0] - s.mean[0]) < 1.5);
  assert.ok(kept.mean[1] > s.mean[1] + 5);
  // Strength 0 and transparent pixels are untouched; premultiplied stats ignore alpha scaling.
  assert.deepEqual([...applyColorTransfer({ pixels: src, width: w, height: h }, { source: s, reference: r, strength: 0 })], [...src]);
  const half = region(2, 1, () => [100, 50, 25, 128]);
  const pm = computeColorStats(half, true)!;
  const straight = computeColorStats(region(2, 1, () => [199, 100, 50, 255]))!;
  assert.ok(Math.abs(pm.mean[0] - straight.mean[0]) < 1);
});

test('text justify, distribute, glyph scale and per-character tracking', async () => {
  const { layoutText, caretRectFromLayout, DEFAULT_TEXT } = await import('../src/engine/textLayer.ts');
  const { applyTextStyleToRange } = await import('@atelier/shared');
  const measurer = { measure: (text: string, font: { size: number }) => [...text].length * font.size * 0.5 };
  const base = { ...DEFAULT_TEXT, x: 0, y: 0, fontSize: 20, content: 'ab cd ef gh\nij', box: { width: 100, height: 200 } };
  const lineEnd = (layout: ReturnType<typeof layoutText>, n: number) => {
    const glyphs = layout.glyphs.filter((g) => g.line === n && g.text.trim());
    const last = glyphs[glyphs.length - 1];
    return last.x + last.w;
  };
  const justified = layoutText({ ...base, align: 'justify' }, measurer);
  assert.ok(Math.abs(lineEnd(justified, 0) - 100) < 1e-6, `first line fills the box: ${lineEnd(justified, 0)}`);
  const lastLine = justified.lines.length - 1;
  assert.ok(lineEnd(justified, lastLine) < 60, 'paragraph last line is not spread');
  const distributed = layoutText({ ...base, align: 'distribute' }, measurer);
  assert.ok(Math.abs(lineEnd(distributed, distributed.lines.length - 1) - 100) < 1e-6, 'distribute spreads the last line too');
  // Caret follows the spread positions.
  const caret = caretRectFromLayout(justified, { ...base, align: 'justify' }, 1);
  const second = justified.glyphs.find((g) => g.index === 1)!;
  assert.ok(Math.abs(caret.x - second.x) < 1e-6);

  // 長體: horizontal scale halves the advances, line pitch unchanged; glyphs carry the stretch.
  const plain = layoutText({ ...base, box: null, content: 'abcd' }, measurer);
  const narrow = layoutText({ ...base, box: null, content: 'abcd', scaleX: 0.5 }, measurer);
  assert.ok(Math.abs(narrow.width - plain.width / 2) < 1e-6);
  assert.equal(narrow.height, plain.height);
  assert.deepEqual(narrow.glyphs[0].stretch, [0.5, 1]);
  const tall = layoutText({ ...base, box: null, content: 'abcd', scaleY: 2 }, measurer);
  assert.ok(Math.abs(tall.height - plain.height * 2) < 1e-6);

  // Tracking on one character widens only the gap after it.
  const meta = applyTextStyleToRange({ ...base, box: null, content: 'abcd' }, 1, 2, { tracking: 500 });
  const tracked = layoutText(meta, measurer);
  const x = (i: number) => tracked.glyphs.find((g) => g.index === i)!.x;
  assert.ok(Math.abs((x(2) - x(1)) - (x(1) - x(0)) - 10) < 1e-6, 'half an em (10 px) after b');
  assert.ok(Math.abs((x(3) - x(2)) - (x(1) - x(0))) < 1e-6);
});
