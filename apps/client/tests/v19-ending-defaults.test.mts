import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MOUSE_LIVE_TAPER, DEFAULT_TOUCH_LIVE_TAPER, DynamicStabilizer, type StrokeEndingStyle } from '@atelier/shared';
import { FLOATS_PER_DAB, StrokeWorkerEngine, type RawPoint } from '../src/workers/stroke.worker';
import { detectLassoCornerAnchors, resamplePath, stabilizeLassoPath } from '../src/services/lassoStabilizer';

/** A pen flick: steady body, then the pressure falls away within a few fast packets */
const flick: RawPoint[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ x: i * 10, y: 100, pressure: 0.85, time: i * 8 })),
  { x: 145, y: 102, pressure: 0.4, time: 96 },
  { x: 175, y: 106, pressure: 0.12, time: 104 },
  { x: 205, y: 112, pressure: 0.02, time: 112 },
];

const lastSize = (endingStyle: StrokeEndingStyle | undefined) => {
  const engine = new StrokeWorkerEngine();
  engine.initStroke({
    size: 40, minSize: 0, hardness: 1, flow: 1, spacing: 0.05, isEraser: false, opacity: 1, stabilizerLevel: 0,
    followSamples: true, antiAlias: 'medium', inputDevice: 'pen', endingStyle, scatter: 0, brushType: 'pen',
  }, flick[0]);
  engine.addRawPoints(flick.slice(1, -1));
  const tail = engine.finishStroke(flick.at(-1));
  return tail[tail.length - FLOATS_PER_DAB + 2];
};

test('a pen flick ends in a needle by default; only the soft ending stretches the pressure drop', () => {
  assert.ok(lastSize(undefined) < 2, `default tip ${lastSize(undefined)}`);
  assert.ok(lastSize('natural') < 2, `natural tip ${lastSize('natural')}`);
  assert.ok(lastSize('crisp') < 2, `crisp tip ${lastSize('crisp')}`);
  assert.ok(lastSize('soft') > lastSize('natural') * 2, 'the soft ending stays fuller');
});

test('automatic mouse and touch tapers are opt-in', () => {
  assert.equal(DEFAULT_MOUSE_LIVE_TAPER.enabled, false);
  assert.equal(DEFAULT_TOUCH_LIVE_TAPER.enabled, false);
});

test('the set stabilizer level holds at speed unless speed-adaptive stabilization is on', () => {
  const levelAfterSweep = (fast?: number) => {
    const stab = new DynamicStabilizer(8);
    stab.setSpeedAdaptive(fast);
    stab.configureV3({ mode: 'weighted' });
    stab.reset({ x: 0, y: 0, pressure: 0.8, time: 0 });
    for (let i = 1; i <= 20; i++) stab.pushRawPoint({ x: i * 40, y: 0, pressure: 0.8, time: i * 8 });
    return stab.getLevel();
  };
  assert.equal(levelAfterSweep(), 8);
  assert.ok(levelAfterSweep(2) < 4);
});

test('lasso: tremor is not taken for corners, a real corner in a shaky outline is kept', () => {
  const zigzag = Array.from({ length: 100 }, (_, i) => ({ x: i * 3, y: i % 2 ? 4 : -4 }));
  const locked = [...detectLassoCornerAnchors(resamplePath(zigzag))].filter((i) => i > 16 && i < resamplePath(zigzag).length - 17);
  assert.deepEqual(locked, []);
  const wobble = (i: number) => (i > 2 && i < 38 ? (i % 2 ? 1.5 : -1.5) : 0);
  const corner = [
    ...Array.from({ length: 41 }, (_, i) => ({ x: i * 4, y: wobble(i) })),
    ...Array.from({ length: 40 }, (_, i) => ({ x: 160 + wobble(i + 1), y: (i + 1) * 4 })),
  ];
  const smooth = stabilizeLassoPath(corner, { strength: 60, cornerProtection: true, speedAdaptive: false, pulledString: false });
  assert.ok(Math.min(...smooth.map((p) => Math.hypot(p.x - 160, p.y))) < 2);
});
