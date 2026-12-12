import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAY_MODELS, clampPlaneToSlice, grayFromDisplay, grayToDisplay, harmonyColors, hdgToRgb, hdgToWorking, lumaOf,
  maxChroma, planeToWorking, rgbToHdg, toWorking, workingToHdg, workingToPlane, HARMONY_KINDS, type Vec3,
} from '../src/engine/color/constantGray.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('hdg round-trips working colours exactly', () => {
  for (const model of GRAY_MODELS) {
    for (const v of [[0.2, 0.5, 0.9], [1, 0, 0], [0.3, 0.3, 0.3], [0, 1, 0.4], [0.95, 0.9, 0.1]] as Vec3[]) {
      const back = hdgToWorking(workingToHdg(v, model), model);
      v.forEach((c, i) => near(back[i], c, 1e-9));
    }
  }
});

test('changing hue or deviation never changes the grey', () => {
  for (const model of GRAY_MODELS) {
    for (const gray of [0.05, 0.3, 0.5, 0.8, 0.97]) {
      for (let hue = 0; hue < 360; hue += 17) {
        for (const deviation of [0, 0.4, 1]) {
          near(lumaOf(hdgToWorking({ gray, hue, deviation }, model), model), gray, 1e-9);
        }
      }
    }
  }
});

test('deviation 1 reaches the edge of the RGB cube', () => {
  const v = hdgToWorking({ gray: 0.5, hue: 200, deviation: 1 }, 'rec601');
  assert.ok(v.some((c) => c < 1e-9 || c > 1 - 1e-9));
  assert.equal(maxChroma(30, 0, 'rec601'), 0);
  assert.equal(maxChroma(30, 1, 'luminance'), 0);
});

test('slice plane: pure hues on the unit hexagon, points outside are pulled in at the same grey', () => {
  const red = workingToPlane([1, 0, 0]);
  near(red.x, 1); near(red.y, 0);
  const yellow = workingToPlane([1, 1, 0]);
  near(Math.atan2(yellow.y, yellow.x) * 180 / Math.PI, 60);
  for (const model of GRAY_MODELS) {
    const gray = 0.4;
    const centre = planeToWorking(0, 0, gray, model);
    assert.ok(centre.inside);
    centre.v.forEach((c) => near(c, gray));
    const out = planeToWorking(0.95, 0.4, gray, model);
    assert.equal(out.inside, false);
    const pulled = clampPlaneToSlice(0.95, 0.4, gray, model);
    near(lumaOf(pulled, model), gray, 1e-6);
    // the point's own colour is on the slice and keeps its plane position
    const inside = planeToWorking(0.1, -0.05, gray, model);
    assert.ok(inside.inside);
    const p = workingToPlane(inside.v);
    near(p.x, 0.1); near(p.y, -0.05);
  }
});

test('8-bit round trip and display grey', () => {
  const hdg = rgbToHdg([64, 128, 200], 'luminance');
  assert.deepEqual(hdgToRgb(hdg, 'luminance'), [64, 128, 200]);
  near(grayFromDisplay(grayToDisplay(0.3, 'luminance'), 'luminance'), 0.3);
  // luminance model: pure blue reads dark, pure yellow light
  assert.ok(grayToDisplay(lumaOf(toWorking([0, 0, 255], 'luminance'), 'luminance'), 'luminance') < 0.35);
  assert.ok(grayToDisplay(lumaOf(toWorking([255, 255, 0], 'luminance'), 'luminance'), 'luminance') > 0.95);
  // greys keep the fallback hue
  assert.equal(rgbToHdg([90, 90, 90], 'rec601', 123).hue, 123);
});

test('harmonies keep the base grey', () => {
  const base = rgbToHdg([200, 120, 60], 'rec601');
  for (const kind of HARMONY_KINDS) {
    const colors = harmonyColors(base, kind, 'rec601');
    assert.ok(colors.length >= 2);
    for (const c of colors) near(lumaOf(toWorking(c, 'rec601'), 'rec601'), base.gray, 0.006);
  }
});

test('picker hexagon: angle is hue, distance is deviation, round trip', async () => {
  const { hexPointToHueDev, hueDevToHexPoint } = await import('../src/engine/color/constantGray.ts');
  for (const hue of [0, 15, 60, 100, 200, 333]) {
    for (const dev of [0.2, 0.75, 1]) {
      const p = hueDevToHexPoint(hue, dev);
      const back = hexPointToHueDev(p.x, p.y);
      near(back.hue, hue, 1e-6);
      near(back.deviation, dev, 1e-9);
    }
  }
  assert.deepEqual(hexPointToHueDev(0, 0, 42), { hue: 42, deviation: 0 });
  assert.ok(hexPointToHueDev(1.2, 0).deviation > 1);
});
