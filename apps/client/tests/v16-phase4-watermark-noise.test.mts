import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WATERMARK,
  NOISE_SHIELD_AMPLITUDE,
  WATERMARK_CORNERS,
  WATERMARK_PRESETS_MAX,
  applyNoiseShield,
  compositeWatermark,
  computeWatermarkPlacements,
  deleteWatermarkPreset,
  isWatermarkActive,
  loadExportProtection,
  loadWatermarkPresets,
  normalizeExportProtection,
  normalizeWatermark,
  saveExportProtection,
  saveWatermarkPreset,
  type WatermarkRaster,
} from '../src/engine/exportWatermark.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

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

const flat = (w: number, h: number, rgba: [number, number, number, number]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set(rgba, i * 4);
  return d;
};
const solidMark = (w: number, h: number, rgba: [number, number, number, number]): WatermarkRaster => ({ rgba: flat(w, h, rgba), width: w, height: h });

test('watermark settings are cleaned: ranges, control characters, PNG data URLs only', () => {
  const n = normalizeWatermark({
    enabled: true, kind: 'image', text: 'a\u0007b', imageDataUrl: 'data:image/svg+xml;base64,AAAA', layout: 'tile', corner: 'middle' as never,
    angle: 500, opacity: 0, scale: 9, color: 'red', spacing: 0,
  });
  assert.equal(n.text, 'a b');
  assert.equal(n.imageDataUrl, null, 'only PNG data URLs');
  assert.deepEqual([n.layout, n.corner, n.angle, n.opacity, n.scale, n.color, n.spacing], ['tile', 'bottom-right', 90, 0.05, 0.5, '#FFFFFF', 1]);
  assert.equal(normalizeWatermark({ text: 'x'.repeat(500) }).text.length, 120);
  assert.equal(isWatermarkActive({ ...n, kind: 'image' }), false, 'an image watermark needs an image');
  assert.equal(isWatermarkActive({ ...DEFAULT_WATERMARK, enabled: true }), true);
  assert.equal(isWatermarkActive({ ...DEFAULT_WATERMARK, enabled: true, text: '   ' }), false);
  assert.equal(normalizeExportProtection({ noise: 'max' as never }).noise, 'off');
});

test('layout: one corner inset inside the picture at any angle; diagonal tiles cover it all', () => {
  const W = 1000;
  const H = 600;
  for (const corner of WATERMARK_CORNERS) {
    for (const angle of [0, 35, -90]) {
      const [p] = computeWatermarkPlacements(W, H, 200, 50, { layout: 'corner', corner, angle, spacing: 2 });
      const rad = (angle * Math.PI) / 180;
      const bw = 200 * Math.abs(Math.cos(rad)) + 50 * Math.abs(Math.sin(rad));
      const bh = 200 * Math.abs(Math.sin(rad)) + 50 * Math.abs(Math.cos(rad));
      const margin = 18;
      assert.ok(p.cx - bw / 2 >= margin - 1e-6 && p.cx + bw / 2 <= W - margin + 1e-6, `${corner} ${angle}° x inside`);
      assert.ok(p.cy - bh / 2 >= margin - 1e-6 && p.cy + bh / 2 <= H - margin + 1e-6, `${corner} ${angle}° y inside`);
      assert.equal(p.cx < W / 2, corner.endsWith('left'));
      assert.equal(p.cy < H / 2, corner.startsWith('top'));
    }
  }
  const tiles = computeWatermarkPlacements(W, H, 120, 30, { layout: 'tile', corner: 'top-left', angle: -30, spacing: 2 });
  assert.ok(tiles.length > 20, `${tiles.length} tiles`);
  // Every point of the picture is near some mark (no empty band at any edge)
  for (let y = 0; y <= H; y += 50) {
    for (let x = 0; x <= W; x += 50) {
      const nearest = Math.min(...tiles.map((t) => Math.hypot(t.cx - x, t.cy - y)));
      assert.ok(nearest <= 240, `(${x},${y}) is ${nearest.toFixed(0)} px from a mark`);
    }
  }
});

test('watermark compositing: source-over at the opacity, untouched outside, transparent dst gets the mark', () => {
  const W = 100;
  const H = 60;
  const picture = flat(W, H, [255, 255, 255, 255]);
  const mark = solidMark(10, 4, [255, 0, 0, 255]);
  const placements = computeWatermarkPlacements(W, H, 10, 4, { layout: 'corner', corner: 'bottom-right', angle: 0, spacing: 1 });
  const touched = compositeWatermark(picture, W, H, 0, mark, placements, 0, 0.5);
  assert.equal(touched, 40, 'exactly the 10 × 4 footprint at angle 0');
  const { cx, cy } = placements[0];
  const centre = (Math.floor(cy) * W + Math.floor(cx)) * 4;
  assert.deepEqual([...picture.slice(centre, centre + 4)], [255, 128, 128, 255], 'half red over white');
  assert.deepEqual([...picture.slice(0, 4)], [255, 255, 255, 255], 'the rest is untouched');
  // Over a transparent picture: the mark at half alpha, its own colour
  const clear = flat(W, H, [0, 0, 0, 0]);
  compositeWatermark(clear, W, H, 0, mark, placements, 0, 0.5);
  assert.deepEqual([...clear.slice(centre, centre + 4)], [255, 0, 0, 128]);
  // 90°: a 10 × 4 mark covers 4 × 10 pixels
  const turned = flat(W, H, [255, 255, 255, 255]);
  const [mid] = computeWatermarkPlacements(W, H, 10, 4, { layout: 'corner', corner: 'top-left', angle: 90, spacing: 1 });
  compositeWatermark(turned, W, H, 0, mark, [mid], 90, 1);
  let minX = W, maxX = 0, minY = H, maxY = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (turned[(y * W + x) * 4 + 1] < 128) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  assert.deepEqual([maxX - minX + 1, maxY - minY + 1], [4, 10]);
});

test('watermark edges: transparent texels never darken the picture; bands join exactly', () => {
  // A red dot with a transparent border, rotated: every touched pixel is a red-over-white blend, never grey
  const mark: WatermarkRaster = { rgba: new Uint8ClampedArray(8 * 8 * 4), width: 8, height: 8 };
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) mark.rgba.set([255, 0, 0, 255], (y * 8 + x) * 4);
  const W = 64;
  const H = 64;
  const pic = flat(W, H, [255, 255, 255, 255]);
  const tiles = computeWatermarkPlacements(W, H, 8, 8, { layout: 'tile', corner: 'top-left', angle: 27, spacing: 1.5 });
  compositeWatermark(pic, W, H, 0, mark, tiles, 27, 0.8);
  for (let i = 0; i < W * H; i++) {
    assert.equal(pic[i * 4], 255, 'red channel never drops (no dark fringe)');
    assert.equal(pic[i * 4 + 1], pic[i * 4 + 2], 'green and blue fall together');
  }
  const whole = flat(W, H, [40, 90, 200, 255]);
  const top = flat(W, 23, [40, 90, 200, 255]);
  const bottom = flat(W, H - 23, [40, 90, 200, 255]);
  compositeWatermark(whole, W, H, 0, mark, tiles, 27, 0.8);
  compositeWatermark(top, W, 23, 0, mark, tiles, 27, 0.8);
  compositeWatermark(bottom, W, H - 23, 23, mark, tiles, 27, 0.8);
  assert.deepEqual([...whole], [...top, ...bottom]);
});

const psnr = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  let se = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) {
    se += (a[i + c] - b[i + c]) ** 2;
    n++;
  }
  return 10 * Math.log10((255 * 255) / (se / n));
};

test('Noise Shield: bounded, zero-mean, mostly high-frequency, transparent pixels and alpha untouched', () => {
  const W = 192;
  const H = 128;
  const base = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    base.set([40 + (x % 170), 60 + (y % 150), 128, x < 8 ? 0 : 255], i);
  }
  const minPsnr = { low: 42, medium: 37, high: 32 } as const;
  for (const level of ['low', 'medium', 'high'] as const) {
    const out = new Uint8ClampedArray(base);
    assert.equal(applyNoiseShield(out, W, H, level, 12345), true);
    const amp = NOISE_SHIELD_AMPLITUDE[level];
    const delta = new Float64Array(W * H);
    let sum = 0;
    let count = 0;
    let max = 0;
    for (let p = 0; p < W * H; p++) {
      const i = p * 4;
      assert.equal(out[i + 3], base[i + 3], 'alpha unchanged');
      if (!base[i + 3]) {
        assert.deepEqual([...out.slice(i, i + 3)], [...base.slice(i, i + 3)], 'transparent pixels untouched');
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const d = out[i + c] - base[i + c];
        max = Math.max(max, Math.abs(d));
        sum += d;
        count++;
      }
      delta[p] = out[i + 1] - base[i + 1];
    }
    assert.ok(max <= amp, `${level}: max change ${max} ≤ ${amp}`);
    assert.ok(Math.abs(sum / count) < 0.25, `${level}: mean shift ${(sum / count).toFixed(3)}`);
    const quality = psnr(base, out);
    console.log(`[noise] ${level}: max ${max}, mean ${(sum / count).toFixed(3)}, PSNR ${quality.toFixed(1)} dB`);
    assert.ok(quality > minPsnr[level], `${level}: PSNR ${quality.toFixed(1)} dB > ${minPsnr[level]}`);
    // High frequency: a 3 × 3 blur removes most of the perturbation's energy
    let energy = 0;
    let blurred = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 9; x < W - 1; x++) {
      const d = delta[y * W + x];
      energy += d * d;
      let s = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) s += delta[(y + oy) * W + x + ox];
      blurred += (s / 9) ** 2;
    }
    assert.ok(blurred / energy < 0.35, `${level}: low-pass keeps only ${((blurred / energy) * 100).toFixed(1)} % of the energy`);
  }
  // Off does nothing; seeds differ; bands agree
  const untouched = new Uint8ClampedArray(base);
  assert.equal(applyNoiseShield(untouched, W, H, 'off', 1), false);
  assert.deepEqual([...untouched], [...base]);
  const a = new Uint8ClampedArray(base);
  const b = new Uint8ClampedArray(base);
  applyNoiseShield(a, W, H, 'medium', 1);
  applyNoiseShield(b, W, H, 'medium', 2);
  assert.notDeepEqual([...a], [...b], 'each export gets its own pattern');
  const whole = new Uint8ClampedArray(base);
  applyNoiseShield(whole, W, H, 'high', 99);
  const top = base.slice(0, W * 50 * 4);
  const bottom = base.slice(W * 50 * 4);
  applyNoiseShield(top, W, 50, 'high', 99, 0);
  applyNoiseShield(bottom, W, H - 50, 'high', 99, 50);
  assert.deepEqual([...whole], [...top, ...bottom], 'banded export = one pass');
});

test('presets and last settings: saved on this device, same name replaces, capped', () => {
  withStorage(() => {
    assert.deepEqual(loadWatermarkPresets(), []);
    saveWatermarkPreset('Signature', { ...DEFAULT_WATERMARK, text: 'A', opacity: 0.3 });
    saveWatermarkPreset('Tiles', { ...DEFAULT_WATERMARK, layout: 'tile', angle: -30 });
    let list = saveWatermarkPreset('Signature', { ...DEFAULT_WATERMARK, text: 'B' });
    assert.deepEqual(list.map((p) => p.name), ['Signature', 'Tiles'], 'newest first, same name replaced');
    assert.equal(list[0].settings.text, 'B');
    for (let i = 0; i < 20; i++) list = saveWatermarkPreset(`P${i}`, DEFAULT_WATERMARK);
    assert.equal(list.length, WATERMARK_PRESETS_MAX);
    assert.equal(loadWatermarkPresets().length, WATERMARK_PRESETS_MAX);
    assert.equal(deleteWatermarkPreset('P19').some((p) => p.name === 'P19'), false);
    assert.equal(saveWatermarkPreset('   ', DEFAULT_WATERMARK).length, WATERMARK_PRESETS_MAX - 1, 'a blank name saves nothing');
    saveExportProtection({ watermark: { ...DEFAULT_WATERMARK, enabled: true, layout: 'tile' }, noise: 'high' });
    const back = loadExportProtection();
    assert.equal(back.noise, 'high');
    assert.equal(back.watermark.layout, 'tile');
    globalThis.localStorage.setItem('atelier_watermark_presets_v1', '{bad');
    assert.deepEqual(loadWatermarkPresets(), []);
  });
});

test('artwork protection strings in four languages, including the honest limit of the noise shield', () => {
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const p = locale.exportProtect;
    for (const v of [p.title, p.watermark, p.kindText, p.kindImage, p.layoutCorner, p.layoutTile, p.angle, p.opacity, p.size,
      p.spacing, p.savePreset, p.noise, p.noiseHint, p.noiseLevels.low, p.noiseLevels.medium, p.noiseLevels.high,
      p.corners.topLeft, p.corners.bottomRight, p.help.summary, p.help.watermark, p.help.presets, p.help.noise]) {
      assert.ok(typeof v === 'string' && v.trim().length > 0);
    }
  }
  assert.match(zhTW.exportProtect.noiseHint, /無法保證/);
  assert.match(enUS.exportProtect.noiseHint, /cannot guarantee/);
});
