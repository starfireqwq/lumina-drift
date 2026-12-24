import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUnifiedEndingTaper, DynamicStabilizer, SpatialPressureSlewLimiter, type StabilizerConfigV3 } from '@atelier/shared';
import { FLOATS_PER_DAB, StrokeWorkerEngine } from '../src/workers/stroke.worker';

const SPACINGS = [5, 40, 120, 200, 300, 600, 2000];

test('the pressure limiter settles on the target however far apart the samples are', () => {
  for (const brushSize of [4, 14, 24, 200]) {
    for (const gap of SPACINGS) {
      const limiter = new SpatialPressureSlewLimiter({ brushSize, device: 'touch', style: 'natural' });
      limiter.reset(0.2);
      let p = 0;
      for (let i = 0; i < 400; i++) p = limiter.step(gap, 0.6);
      assert.ok(Math.abs(p - 0.6) < 0.02, `size ${brushSize}, ${gap} px apart: ${p}`);
    }
  }
});

test('an automatic taper never thins the middle of a fast stroke', () => {
  for (const gap of [40, 200, 300, 600]) {
    const points = Array.from({ length: 20 }, (_, i) => ({ x: i * gap, y: 0, pressure: 0.6 }));
    const out = applyUnifiedEndingTaper(points, {
      device: 'touch', style: 'natural', brushSize: 14, startLengthPx: 18, endLengthPx: 42, minSizeRatio: 0.08,
    });
    for (let i = 4; i < 16; i++) assert.ok(out[i].pressure > 0.55, `${gap} px apart, point ${i}: ${out[i].pressure}`);
  }
});

test('a soft-ending stroke keeps its width on a zoomed-out canvas', () => {
  const engine = new StrokeWorkerEngine();
  const at = (i: number) => ({ x: i * 320, y: 0, pressure: 0.7, time: i * 16 });
  engine.initStroke({
    size: 24, minSize: 0, hardness: 1, flow: 1, spacing: 0.1, isEraser: false, opacity: 1, stabilizerLevel: 0,
    followSamples: true, antiAlias: 'medium', inputDevice: 'pen', endingStyle: 'soft', scatter: 0, brushType: 'pen',
  }, at(0));
  const dabs = engine.addRawPoints(Array.from({ length: 14 }, (_, i) => at(i + 1)));
  const middle: number[] = [];
  for (let i = 0; i < dabs.length; i += FLOATS_PER_DAB) if (dabs[i] > 800 && dabs[i] < 3500) middle.push(dabs[i + 2]);
  assert.ok(middle.length > 100);
  assert.ok(Math.min(...middle) > Math.max(...middle) * 0.9, `${Math.min(...middle)}–${Math.max(...middle)}`);
});

/** Hand movement in screen px: a 1.5 px/ms sweep with tremor, drawn at `zoom`; returns the path in screen px */
const sweep = (zoom: number, level: number, cfg: Partial<StabilizerConfigV3> = {}, fast?: number) => {
  const stab = new DynamicStabilizer(level);
  stab.setSpeedAdaptive(fast);
  stab.configureV3({ mode: 'weighted', ...cfg }, zoom);
  const hand = (i: number) => ({ x: i * 12, y: i % 2 ? 3 : -3 });
  const toCanvas = (i: number) => ({ x: hand(i).x / zoom, y: hand(i).y / zoom, pressure: 0.6, time: i * 8 });
  stab.reset(toCanvas(0));
  return Array.from({ length: 60 }, (_, i) => {
    const p = stab.pushRawPoint(toCanvas(i + 1));
    return { x: p.x * zoom, y: p.y * zoom };
  });
};

test('the stabilizer feels the same at every zoom level', () => {
  for (const level of [2, 5, 10, 15]) {
    for (const fast of [undefined, 1]) {
      const full = sweep(1, level, {}, fast);
      for (const zoom of [0.03, 0.2, 0.5, 4]) {
        sweep(zoom, level, {}, fast).forEach((p, i) => {
          assert.ok(Math.hypot(p.x - full[i].x, p.y - full[i].y) < 1e-6, `level ${level}, zoom ${zoom}, point ${i}`);
        });
      }
    }
  }
});

test('zoom compensation can be switched off', () => {
  const full = sweep(1, 10);
  const off = sweep(0.2, 10, { zoomCompensation: false });
  assert.ok(off.some((p, i) => Math.hypot(p.x - full[i].x, p.y - full[i].y) > 0.5));
});

const press = (cfg: Partial<StabilizerConfigV3>, pressure: (ms: number) => number, level = 10) => {
  const stab = new DynamicStabilizer(level);
  stab.configureV3({ mode: 'weighted', ...cfg });
  stab.reset({ x: 0, y: 0, pressure: pressure(0), time: 0 });
  return Array.from({ length: 40 }, (_, i) => {
    const ms = (i + 1) * 4;
    return { raw: pressure(ms), out: stab.pushRawPoint({ x: ms, y: 0, pressure: pressure(ms), time: ms }).pressure };
  });
};

test('a quick press is followed closely at a high level, tremor is still smoothed', () => {
  // Measured where the line is drawn: the tip trails the pen, and there the width must match what the pen pressed
  const curve = (ms: number) => Math.min(0.9, 0.05 + ms / 40);
  const stab = new DynamicStabilizer(10);
  stab.reset({ x: 0, y: 0, pressure: curve(0), time: 0 });
  for (let ms = 4; ms <= 160; ms += 4) {
    const out = stab.pushRawPoint({ x: ms, y: 0, pressure: curve(ms), time: ms });
    assert.ok(Math.abs(out.pressure - curve(out.x)) < 0.2, `pressure ${out.pressure} at ${out.x} px, pen had ${curve(out.x)}`);
  }
  const shaky = press({}, (ms) => 0.5 + ((ms / 4) % 2 ? 0.06 : -0.06)).slice(20).map((p) => p.out);
  assert.ok(Math.max(...shaky) - Math.min(...shaky) < 0.02);
});

test('pressure smoothing has its own setting, and 0 leaves the pressure untouched', () => {
  const curve = (ms: number) => Math.min(0.9, 0.05 + ms / 40);
  for (const { raw, out } of press({ customPressure: true, pressureSmoothing: 0 }, curve)) assert.equal(out, raw);
  // Stored by older versions together with the other options: ignored until the switch is on
  assert.deepEqual(press({ pressureSmoothing: 0.9 }, curve), press({}, curve));
  const end = (pressureSmoothing: number) => press({ customPressure: true, pressureSmoothing }, curve)[17].out;
  assert.ok(end(0.2) > end(0.9) + 0.05);
});

test('a quick curve keeps its shape up to the end instead of finishing with a straight line', () => {
  // Three quarters of a circle in 150 ms: the pen lifts long before the smoothed tip has caught up
  const at = (u: number) => ({ x: 100 * Math.cos(u * 4.7), y: 100 * Math.sin(u * 4.7) });
  for (const level of [1, 4, 8]) for (const lowRate of [false, true]) {
    const stab = new DynamicStabilizer(level);
    stab.setLowRateInput(lowRate);
    stab.reset({ ...at(0), pressure: 0.6, time: 0 });
    const line = [at(0)];
    for (let i = 1; i <= 30; i++) line.push(stab.pushRawPoint({ ...at(i / 30), pressure: 0.6, time: i * 5 }));
    line.push(...stab.settle({ ...at(1), pressure: 0.6, time: 150 }));
    const name = `level ${level}${lowRate ? ', mouse' : ''}`;
    const inside = Math.max(...line.map((p) => 100 - Math.hypot(p.x, p.y)));
    assert.ok(inside < 30, `${name}: cuts ${inside.toFixed(1)} px off a curve of radius 100`);
    const end = line[line.length - 1];
    assert.ok(Math.hypot(end.x - at(1).x, end.y - at(1).y) < 0.5, `${name}: reaches the lift`);
    for (let i = 1; i < line.length; i++) assert.ok(Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y) < 30, `${name}: no jump`);
  }
});
