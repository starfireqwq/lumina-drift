import test from 'node:test';
import assert from 'node:assert/strict';
import { Container, Graphics, RenderTexture, Sprite, Texture } from 'pixi.js';
import { compileAdjustment, createDefaultAdjustment, levelsLut, toneHistogram } from '@atelier/shared';
import {
  DEFAULT_GAMUT_MASK,
  GAMUT_MASK_PRESETS,
  GAMUT_MASK_STORE_KEY,
  diskToHs,
  gamutMaxSaturation,
  gamutPolygon,
  gamutSaturationRanges,
  hsToDisk,
  isInsideGamut,
  isInsidePolygon,
  loadGamutMask,
  normalizeGamutMask,
  snapHsvToGamut,
  snapToPolygon,
  type GamutMaskSettings,
} from '../src/engine/color/gamutMask.ts';
import {
  HISTOGRAM_MAX_SAMPLES,
  computeChannelHistograms,
  curvesLuts,
  lutsFromRgba,
  sampleHistogramSource,
} from '../src/engine/color/histogram.ts';
import { FilterSplitView, clampSplitRatio, filterSplit, splitRects } from '../src/engine/filterSplit.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const close = (a: number, b: number, eps: number, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} ≈ ${b}`);
const mask = (patch: Partial<GamutMaskSettings> = {}): GamutMaskSettings => ({ ...DEFAULT_GAMUT_MASK, enabled: true, ...patch });

function withStorage(fn: () => void) {
  const prev = (globalThis as { localStorage?: unknown }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  try { fn(); } finally {
    if (prev === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = prev;
  }
}

test('gamut mask presets: rotatable polygons on the hue / saturation disk', () => {
  assert.deepEqual([...GAMUT_MASK_PRESETS], ['complementary', 'analogous', 'triad', 'splitComplementary', 'atmosphere']);
  for (const preset of GAMUT_MASK_PRESETS) {
    const poly = gamutPolygon({ preset, rotation: 0 });
    assert.ok(poly.length >= 3, `${preset} is a polygon`);
    for (const p of poly) assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-9, 'inside the disk');
  }
  // Hue / disk round trip uses the colour ring's angle
  const p = hsToDisk(90, 0.5);
  close(p.x, 0, 1e-12);
  close(p.y, 0.5, 1e-12);
  assert.deepEqual(diskToHs(p), { hue: 90, saturation: 0.5 });
  // Triad: its three corner hues are in, the hue half way between two corners only at low saturation
  const triad = { preset: 'triad' as const, rotation: 0 };
  assert.equal(isInsideGamut(0, 0.9, triad), true);
  assert.equal(isInsideGamut(60, 0.9, triad), false);
  assert.equal(isInsideGamut(60, 0.4, triad), true);
  // Rotation turns the whole shape
  assert.equal(isInsideGamut(60, 0.9, { ...triad, rotation: 60 }), true);
  assert.equal(isInsideGamut(0, 0.9, { ...triad, rotation: 60 }), false);
  // Atmosphere leans to one hue: saturated colours there, only muted ones opposite
  const atmo = { preset: 'atmosphere' as const, rotation: 30 };
  assert.ok(gamutMaxSaturation(30, atmo) > 0.75);
  assert.ok(gamutMaxSaturation(210, atmo) < 0.3);
  assert.deepEqual(normalizeGamutMask({ enabled: true, preset: 'nope' as never, rotation: -30.4, snap: false }),
    { enabled: true, preset: 'triad', rotation: 330, snap: false });
});

test('saturation ranges along a hue (what the S/V square dims)', () => {
  const triad = { preset: 'triad' as const, rotation: 0 };
  const at0 = gamutSaturationRanges(0, triad);
  assert.equal(at0.length, 1);
  close(at0[0][0], 0, 1e-9);
  close(at0[0][1], 0.95, 1e-9);
  // Mid-edge of an equilateral triangle: the inscribed radius (0.95 × cos 60°)
  close(gamutMaxSaturation(60, triad), 0.95 * Math.cos(Math.PI / 3), 1e-9);
  const comp = gamutSaturationRanges(90, { preset: 'complementary', rotation: 0 });
  close(comp[0][1], 0.22, 1e-9, 'the narrow side of the complementary band');
  // A wedge that misses the centre on the far side: a hue outside it has no range
  const analogous = { preset: 'analogous' as const, rotation: 0 };
  assert.ok(gamutSaturationRanges(0, analogous)[0][1] > 0.99);
  assert.ok(gamutMaxSaturation(150, analogous) < 0.15);
});

test('snapping: inside picks stay, outside picks move to the nearest colour on the mask, value kept', () => {
  const m = mask({ preset: 'triad', rotation: 15 });
  const poly = gamutPolygon(m);
  const inside: [number, number, number] = [15, 0.5, 0.8];
  assert.deepEqual(snapHsvToGamut(inside, m), inside);
  let checked = 0;
  for (let h = 0; h < 360; h += 7) {
    for (const s of [0.6, 0.85, 1]) {
      const pick: [number, number, number] = [h, s, 0.42];
      const snapped = snapHsvToGamut(pick, m);
      assert.equal(snapped[2], 0.42, 'value is kept');
      assert.ok(isInsidePolygon(hsToDisk(snapped[0], snapped[1]), poly) || snapToPolygon(hsToDisk(snapped[0], snapped[1]), poly).distance < 1e-3,
        `snapped ${h},${s} lands on the mask`);
      if (isInsideGamut(h, s, m)) continue;
      checked++;
      // Nearest: no boundary sample is closer than the snapped point (within sampling error)
      const from = hsToDisk(h, s);
      const to = hsToDisk(snapped[0], snapped[1]);
      const d = Math.hypot(from.x - to.x, from.y - to.y);
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        for (let k = 0; k <= 50; k++) {
          const q = { x: a.x + (b.x - a.x) * (k / 50), y: a.y + (b.y - a.y) * (k / 50) };
          assert.ok(Math.hypot(from.x - q.x, from.y - q.y) >= d - 1e-3, 'snap is the nearest point');
        }
      }
      // Idempotent
      const again = snapHsvToGamut(snapped, m);
      close(again[0], snapped[0], 0.02);
      close(again[1], snapped[1], 1e-3);
    }
  }
  assert.ok(checked > 20, `${checked} outside picks checked`);
  // Off, or snap off: untouched
  assert.deepEqual(snapHsvToGamut([60, 1, 1], { ...m, enabled: false }), [60, 1, 1]);
  assert.deepEqual(snapHsvToGamut([60, 1, 1], { ...m, snap: false }), [60, 1, 1]);
  // In the S/V square the hue stays and saturation clamps to the hue's range
  const kept = snapHsvToGamut([75, 1, 0.6], m, { keepHue: true });
  assert.equal(kept[0], 75);
  close(kept[1], gamutMaxSaturation(75, m), 1e-3);
  assert.equal(kept[2], 0.6);
});

test('gamut mask setting is per viewer and survives junk', () => {
  withStorage(() => {
    assert.deepEqual(loadGamutMask(), DEFAULT_GAMUT_MASK);
    globalThis.localStorage.setItem(GAMUT_MASK_STORE_KEY, JSON.stringify({ enabled: true, preset: 'analogous', rotation: 400, snap: 'yes' }));
    assert.deepEqual(loadGamutMask(), { enabled: true, preset: 'analogous', rotation: 40, snap: true });
    globalThis.localStorage.setItem(GAMUT_MASK_STORE_KEY, '{oops');
    assert.deepEqual(loadGamutMask(), DEFAULT_GAMUT_MASK);
  });
});

/** Premultiplied RGBA image from straight colours */
const image = (w: number, h: number, colour: (x: number, y: number) => [number, number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a] = colour(x, y);
    const i = (y * w + x) * 4;
    data[i] = Math.round((r * a) / 255);
    data[i + 1] = Math.round((g * a) / 255);
    data[i + 2] = Math.round((b * a) / 255);
    data[i + 3] = a;
  }
  return data;
};

test('256-bin L / R / G / B histograms: exact counts, straight colour, mask and transparent pixels skipped', () => {
  const pixels = image(4, 2, (x, y) => (y === 0 ? [x * 80, 255 - x * 80, 10, 255] : x < 2 ? [200, 100, 50, 128] : [0, 0, 0, 0]));
  const sample = sampleHistogramSource(pixels, 4, 2);
  assert.equal(sample.count, 6, 'transparent pixels are not counted');
  const h = computeChannelHistograms(sample);
  for (const bins of [h.luminance, h.r, h.g, h.b]) {
    assert.equal(bins.length, 256);
    assert.equal(bins.reduce((s, v) => s + v, 0), 6);
  }
  assert.equal(h.r[0], 1);
  assert.equal(h.r[240], 1);
  assert.equal(h.g[255], 1);
  assert.equal(h.b[10], 4);
  // 200 × 128 / 255 is stored premultiplied as 100; straightening it back gives 199 (8-bit rounding)
  assert.equal(h.r[199] + h.r[200] + h.r[201], 2, 'half-transparent pixels count with their straight colour (±1 rounding)');
  assert.equal(h.r[100], 0, 'never the premultiplied value');
  // Luminance agrees with the existing tone histogram (Rec.601)
  const opaque = image(16, 16, (x, y) => [x * 16, y * 16, (x * y) % 256, 255]);
  const tone = toneHistogram(opaque, 16, 16);
  const mine = computeChannelHistograms(sampleHistogramSource(opaque, 16, 16)).luminance;
  let moved = 0;
  for (let v = 0; v < 256; v++) moved += Math.abs(tone[v] - mine[v]);
  assert.ok(moved <= 2 * 16, `at most rounding differences (${moved / 2} pixels a bin apart)`);
  // Selection mask
  const sel = new Uint8Array(8);
  sel[0] = 255;
  assert.equal(sampleHistogramSource(pixels, 4, 2, sel).count, 1);
});

test('live result through the window LUTs: levels and curves remap the bins, adjustment LUTs unpack', () => {
  const pixels = image(256, 1, (x) => [x, x, x, 255]);
  const sample = sampleHistogramSource(pixels, 256, 1);
  const invert = Uint8Array.from({ length: 256 }, (_, v) => 255 - v);
  const inverted = computeChannelHistograms(sample, { r: invert, g: invert, b: invert });
  for (let v = 0; v < 256; v++) assert.equal(inverted.r[v], 1);
  const crush = levelsLut(64, 192, 0, 0, 255);
  const crushed = computeChannelHistograms(sample, { r: crush, g: crush, b: crush });
  assert.equal(crushed.r[0], 65, 'everything at or below the black point lands on 0');
  assert.equal(crushed.r[255], 64, 'everything at or above the white point lands on 255');
  // Curves: channel curve first, then master
  const master = Uint8Array.from({ length: 256 }, (_, v) => Math.min(255, v + 10));
  const red = Uint8Array.from({ length: 256 }, (_, v) => Math.floor(v / 2));
  const luts = curvesLuts(master, red, invert, invert);
  assert.equal(luts.r[200], 110);
  assert.equal(luts.g[0], 255);
  // A compiled levels adjustment (RGBA LUT) unpacks to the same per-channel transfer
  const adj = createDefaultAdjustment('levels');
  if (adj.kind !== 'levels') throw new Error('levels');
  adj.params.master = { ...adj.params.master, inBlack: 30, inWhite: 220 };
  const unpacked = lutsFromRgba(compileAdjustment(adj).lut)!;
  assert.ok(unpacked);
  assert.equal(unpacked.r[30], 0);
  assert.equal(unpacked.g[220], 255);
  assert.equal(lutsFromRgba(new Uint8Array(12)), null);
});

test('live recount stays under 3 ms: a 4096 × 4096 layer is sampled to ≤ 65 536 pixels', () => {
  const W = 4096;
  const H = 4096;
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    pixels[i * 4] = (i * 7) & 255;
    pixels[i * 4 + 1] = (i * 13) & 255;
    pixels[i * 4 + 2] = (i * 29) & 255;
    pixels[i * 4 + 3] = 255;
  }
  const t0 = performance.now();
  const sample = sampleHistogramSource(pixels, W, H);
  const sampleMs = performance.now() - t0;
  assert.ok(sample.count <= HISTOGRAM_MAX_SAMPLES && sample.count > 60_000, `${sample.count} samples`);
  const lut = levelsLut(20, 230, 35, 5, 250);
  const luts = { r: lut, g: lut, b: lut };
  for (let i = 0; i < 5; i++) computeChannelHistograms(sample, luts); // warm up the JIT
  const times: number[] = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    computeChannelHistograms(sample, luts);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  console.log(`[histogram] sample ${sampleMs.toFixed(2)} ms once; live recount median ${median.toFixed(3)} ms, max ${times.at(-1)!.toFixed(3)} ms`);
  assert.ok(median < 3, `live recount median ${median.toFixed(3)} ms < 3 ms`);
});

test('before | after split: the preview is masked right of the line, the untouched pixels left of it', () => {
  const parent = new Container();
  const after = new Sprite(Texture.WHITE);
  after.width = 800;
  after.height = 600;
  after.zIndex = 7;
  parent.addChild(after);
  const before = RenderTexture.create({ width: 400, height: 300 });
  const view = new FilterSplitView();
  view.attach(after, before, 0.25, 800, 600);
  assert.ok(after.mask instanceof Graphics, 'the preview is masked');
  const beforeSprite = parent.children.find((c) => c.label === 'filter-split-before') as Sprite;
  assert.ok(beforeSprite, 'a before sprite sits next to the preview');
  assert.equal(parent.getChildIndex(beforeSprite), parent.getChildIndex(after) + 1);
  assert.equal(beforeSprite.width, 800, 'scaled to the preview size');
  assert.equal(beforeSprite.height, 600);
  assert.equal(beforeSprite.zIndex, 7);
  const afterMask = after.mask as Graphics;
  const beforeMask = beforeSprite.mask as Graphics;
  assert.equal(afterMask.parent, parent, 'masks follow the canvas transform');
  const ab = afterMask.getLocalBounds();
  const bb = beforeMask.getLocalBounds();
  assert.deepEqual([ab.minX, ab.maxX, bb.minX, bb.maxX], [200, 800, 0, 200]);
  view.attach(after, before, 0.75, 800, 600);
  assert.deepEqual([afterMask.getLocalBounds().minX, beforeMask.getLocalBounds().maxX], [600, 600], 'the line moves');
  // A new layer preview has nothing before it: only the mask
  view.attach(after, null, 0.5, 800, 600);
  assert.equal(parent.children.some((c) => c.label === 'filter-split-before'), false);
  view.detach();
  assert.ok(!after.mask, 'the preview is unmasked again');
  assert.deepEqual(parent.children, [after], 'nothing left behind');
  assert.deepEqual(splitRects(0.5, 101, 10), { x: 51, before: { x: 0, y: 0, w: 51, h: 10 }, after: { x: 51, y: 0, w: 50, h: 10 } });
  assert.equal(clampSplitRatio(3), 1);
  assert.equal(clampSplitRatio(Number.NaN), 0.5);
  withStorage(() => {
    filterSplit.set({ enabled: true, ratio: 0.3 });
    assert.deepEqual(filterSplit.get(), { enabled: true, ratio: 0.3 });
    assert.deepEqual(JSON.parse(globalThis.localStorage.getItem('atelier_filter_split_v1')!), { enabled: true }, 'only the switch is remembered');
    filterSplit.set({ enabled: false, ratio: 0.5 });
  });
  before.destroy(true);
});

test('gamut mask, histogram and split strings in four languages', () => {
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    for (const preset of GAMUT_MASK_PRESETS) assert.ok(locale.gamutMask.presets[preset].trim());
    for (const v of [locale.gamutMask.title, locale.gamutMask.snap, locale.gamutMask.rotation, locale.gamutMask.help.summary,
      locale.channelHistogram.title, locale.channelHistogram.channels.luminance, locale.channelHistogram.help.live,
      locale.filterSplit.toggle, locale.filterSplit.before, locale.filterSplit.after, locale.filterSplit.handle, locale.filterSplit.help.use]) {
      assert.ok(typeof v === 'string' && v.trim().length > 0);
    }
  }
});
