import test from 'node:test';
import assert from 'node:assert/strict';
import { renderFoilPatchRgba, type FoilRenderParams } from '../src/engine/foilEnvReflection';

const W = 400, H = 260;
const base: FoilRenderParams = {
  baseHex: '#f5c542', metallic: 0.97, smoothness: 0.9, bump: 0.4, foilGrain: 0.6,
  envPreset: 'studio_window', lightAngleDeg: -32, lightTilt: 0, iridescence: 0,
};
const sheet = (patch: Partial<FoilRenderParams> = {}) => renderFoilPatchRgba(0, 0, W, H, W, H, { ...base, ...patch });
/** Hue (0..11, or null for grey) and lightness of every pixel */
function look(px: Uint8Array) {
  const hues = new Map<number, number>();
  const lights: number[] = [];
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    lights.push((r * 0.2126 + g * 0.7152 + b * 0.0722));
    if (max - min < 30) continue;
    const h = max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
    const bin = Math.floor(h * 2) % 12;
    hues.set(bin, (hues.get(bin) ?? 0) + 1);
  }
  lights.sort((a, b) => a - b);
  const at = (q: number) => lights[Math.floor(q * (lights.length - 1))];
  return { dark: at(0.03), light: at(0.97), mean: lights.reduce((a, b) => a + b, 0) / lights.length,
    hues: [...hues].filter(([, n]) => n > W * H * 0.02).map(([bin]) => bin) };
}

test('foil in any colour keeps that colour from shadow to glare', () => {
  for (const [hex, allowed] of [['#f5c542', [1]], ['#d9207a', [10, 11]], ['#1b62e0', [7]], ['#0f8f5a', [4, 5]]] as const) {
    const { dark, light, hues } = look(sheet({ baseHex: hex }));
    assert.ok(light - dark > 80, `${hex}: strong light and shadow (${dark} to ${light})`);
    assert.ok(hues.length > 0 && hues.every((h) => (allowed as readonly number[]).includes(h)), `${hex}: hues ${hues}`);
  }
});

test('rainbow light shows on silver, white and black; without it they stay neutral', () => {
  for (const hex of ['#dfe5ec', '#ffffff', '#0a0a0c']) {
    assert.deepEqual(look(sheet({ baseHex: hex })).hues, [], `${hex} alone has no hue`);
    assert.ok(look(sheet({ baseHex: hex, iridescence: 1 })).hues.length >= 5, `${hex} with rainbow light`);
  }
  const black = look(sheet({ baseHex: '#0a0a0c', iridescence: 1 })).mean;
  const silver = look(sheet({ baseHex: '#dfe5ec', iridescence: 1 })).mean;
  assert.ok(black < silver * 0.75, `black rainbow foil stays darker (${black} vs ${silver})`);
});

test('rainbow light preserves dark colours and disperses in highlights', () => {
  // A neutral sheet under the same light identifies shadows independently of the tint.
  const light = sheet({ baseHex: '#ffffff' });
  for (const baseHex of ['#1b62e0', '#d9207a', '#ffffff']) {
    const plain = sheet({ baseHex }), rainbow = sheet({ baseHex, iridescence: 1 });
    let dark = 0, bright = 0, error = 0, dispersion = 0;
    for (let i = 0; i < light.length; i += 4) {
      const r = rainbow[i] - plain[i], g = rainbow[i + 1] - plain[i + 1], b = rainbow[i + 2] - plain[i + 2];
      if (light[i] <= 125) {
        dark++;
        error += (Math.abs(r) + Math.abs(g) + Math.abs(b)) / 3;
      } else if (light[i] >= 220) {
        bright++;
        dispersion += Math.max(r, g, b) - Math.min(r, g, b);
      }
    }
    assert.ok(dark > W * H * 0.1 && bright > W * H * 0.05);
    assert.ok(error / dark < 0.5, `${baseHex} shadow error ${error / dark}`);
    assert.ok(dispersion / bright > 20, `${baseHex} highlight dispersion ${dispersion / bright}`);
  }
});

test('rainbow blur smooths neighbouring chroma only when rainbow light is on', () => {
  const gradient = (iridescenceBlur: number) => {
    const px = sheet({ baseHex: '#ffffff', iridescence: 1, iridescenceBlur });
    let total = 0;
    for (let i = 4; i < px.length; i += 4) {
      if (i % (4 * W) === 0) continue;
      const r = px[i] - px[i - 4], g = px[i + 1] - px[i - 3], b = px[i + 2] - px[i - 2];
      total += Math.abs(r - g) + Math.abs(g - b) + Math.abs(b - r);
    }
    return total;
  };
  const sharp = gradient(0), soft = gradient(0.9);
  assert.ok(soft < sharp * 0.75, `chroma gradient ${sharp} to ${soft}`);
  assert.deepEqual(sheet({ iridescence: 0, iridescenceBlur: 1 }), sheet({ iridescence: 0, iridescenceBlur: 0 }));
});

test('rough foil is frosted: soft light, no hard mirror edges, but a fine grain', () => {
  // How much light changes from one pixel to the next, against how much it changes across a wide stretch
  const steps = (px: Uint8Array) => {
    let fine = 0, sharp = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x + 1 < W; x++, n++) {
      const d = Math.abs(px[(y * W + x) * 4 + 1] - px[(y * W + x + 1) * 4 + 1]);
      fine += d; if (d > 60) sharp++;
    }
    return { fine: fine / n, sharp: sharp / n };
  };
  const mirror = sheet({ smoothness: 0.95 }), rough = sheet({ smoothness: 0.1 });
  const a = look(mirror), b = look(rough);
  assert.ok(b.light - b.dark < (a.light - a.dark) * 0.85, `softer: ${b.light - b.dark} against ${a.light - a.dark}`);
  assert.ok(steps(rough).sharp < steps(mirror).sharp * 0.3, `no hard edges: ${steps(rough).sharp} against ${steps(mirror).sharp}`);
  assert.ok(steps(rough).fine > 1.5, `grain shows: ${steps(rough).fine}`);
  assert.ok(b.hues.every((h) => a.hues.includes(h)), 'same gold');
});

test('neighbouring blocks continue the same sheet', () => {
  const whole = renderFoilPatchRgba(96, 40, 64, 32, W, H, base);
  const right = renderFoilPatchRgba(128, 40, 32, 32, W, H, base);
  for (let y = 0; y < 32; y++) {
    assert.deepEqual(whole.subarray((y * 64 + 32) * 4, (y * 64 + 64) * 4), right.subarray(y * 32 * 4, (y + 1) * 32 * 4));
  }
});
