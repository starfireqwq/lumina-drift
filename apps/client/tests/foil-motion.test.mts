import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeFoilLoop, DEFAULT_FOIL_MOTION, easeFoilKey, FOIL_MOTION_PRESETS, foilGifStep, foilMotionAt, foilMotionLoops, moveFoilKey, normalizeFoilMotion,
  presetFoilMotion, removeFoilKey, retimeFoilMotion, setFoilKey, turnedFoilLight, type FoilMotion,
} from '@atelier/shared';

const base: FoilMotion = { ...DEFAULT_FOIL_MOTION };
const gold = { angle: 135, tilt: 0 };

test('every ready motion starts again without a jump, in place and in speed', () => {
  for (const id of FOIL_MOTION_PRESETS) for (const foils of [[gold], [{ angle: 40, tilt: 0.2 }], [gold, { angle: 20, tilt: 0 }]]) for (const seconds of [1, 3, 8]) {
    const m = presetFoilMotion(id, retimeFoilMotion(base, 30, seconds), foils);
    assert.ok(foilMotionLoops(m, foils), `${id} closes`);
    const light = (frame: number) => { const p = foilMotionAt(m, frame); return m.shineOnly ? turnedFoilLight(foils[0], p.x, p.y).tilt : p.x + p.y; };
    const gap = (a: number, b: number) => { const d = light(b) - light(a); return m.shineOnly ? d - Math.round(d) : d; };
    const into = gap(m.length - 1, m.length), out = gap(0, 1);
    assert.ok(Math.abs(into - out) < 0.03 + 0.6 / m.length, `${id} ${seconds}s keeps its speed over the seam: ${into} ${out}`);
  }
});
test('a circle stays round', () => {
  const m = presetFoilMotion('circle', base);
  for (let f = 0; f <= m.length; f++) { const { x, y } = foilMotionAt(m, f); assert.ok(Math.abs(Math.hypot(x, y) - 0.65) < 0.012, `${f}: ${Math.hypot(x, y)}`); }
});
test('foils lit from two sides get a sweep there and back, one foil a single crossing', () => {
  assert.equal(presetFoilMotion('sweep', base, [gold]).keys.length, 2);
  assert.equal(presetFoilMotion('sweep', base, [gold, { angle: 90, tilt: 0 }]).keys.length, 3);
  assert.equal(foilMotionLoops({ ...presetFoilMotion('sweep', base, [gold]), shineOnly: false }, [gold]), false);
});
test('keys are set, moved, copied, taken away and eased', () => {
  let m = setFoilKey(setFoilKey(base, 0, { x: 0, y: 0 }), 30, { x: 1, y: -1 });
  m = easeFoilKey(m, 0, { easing: 'linear' });
  assert.deepEqual(foilMotionAt(m, 15), { x: 0.5, y: -0.5 });
  m = setFoilKey(m, 0, { x: 0.5, y: 0 });
  assert.equal(m.keys[0].easing, 'linear');
  assert.deepEqual(moveFoilKey(m, 30, 60).keys.map((k) => k.frame), [0, 60]);
  assert.deepEqual(moveFoilKey(m, 30, 60, true).keys.map((k) => k.frame), [0, 30, 60]);
  assert.deepEqual(moveFoilKey(m, 30, 0).keys, [{ frame: 0, x: 1, y: -1, easing: 'easeInOut' }]);
  assert.deepEqual(moveFoilKey(m, 30, 999).keys.map((k) => k.frame), [0, 90]);
  assert.deepEqual(removeFoilKey(m, 30).keys.map((k) => k.frame), [0]);
  assert.equal(foilMotionLoops(m, [gold]), false);
  assert.equal(foilMotionLoops(closeFoilLoop(m), [gold]), true);
  assert.deepEqual(foilMotionAt(m, 500), { x: 1, y: -1 });
});
test('another length or rate keeps the timing', () => {
  const m = retimeFoilMotion(presetFoilMotion('sway', base), 24, 4);
  assert.deepEqual([m.length, m.keys.map((k) => k.frame)], [96, [0, 25, 73, 96]]);
  assert.equal(retimeFoilMotion(m, 24, 0).length, 12);
  assert.equal(retimeFoilMotion(m, 60, 999).length, 1800);
  assert.deepEqual([foilGifStep(60), foilGifStep(30), foilGifStep(24)], [2, 1, 1]);
});
test('motions from files and rooms are made safe', () => {
  assert.equal(normalizeFoilMotion(null), null);
  assert.equal(normalizeFoilMotion([]), null);
  const m = normalizeFoilMotion({ fps: 7, length: -4, background: 'url(x)', keys: [{ frame: 9999, x: 7, y: -7, easing: 'boom' }, { frame: 'a' }, null, { frame: 1, x: 0, y: 0, easing: 'cubicBezier', bezier: [0, NaN, 1, 1] }] })!;
  assert.deepEqual(m, { fps: 30, length: 15, smooth: false, shineOnly: false, background: '#101014', keys: [{ frame: 1, x: 0, y: 0, easing: 'easeInOut' }, { frame: 15, x: 1, y: -1, easing: 'easeInOut' }] });
  for (const id of FOIL_MOTION_PRESETS) { const p = presetFoilMotion(id, base); assert.deepEqual(normalizeFoilMotion(JSON.parse(JSON.stringify(p))), p); }
});
