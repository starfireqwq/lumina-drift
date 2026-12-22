import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AbrParser, evaluateDynamicChannel, exportPresetsToAbr, normalizeBrushDynamics, type AtelierBrushPreset,
} from '@atelier/shared';

const preset = (properties: Record<string, unknown>) => ({
  id: 'b', name: 'b', createdAt: 1,
  properties: { size: 40, minSize: 0, opacity: 1, flow: 1, hardness: 0.8, spacing: 0.2, stabilizerLevel: 0, scatter: 0, isEraser: false, ...properties },
}) as unknown as AtelierBrushPreset;

/** Out to a brush file and back in, the way other apps' files arrive */
async function throughFile(properties: Record<string, unknown>) {
  const bytes = await exportPresetsToAbr([preset(properties)]);
  return new AbrParser(bytes).parse()[0];
}

test('tip roundness: pressure opens a flat tip, never flatter than its minimum', () => {
  const channel = normalizeBrushDynamics({ roundness: { pressure: true, min: 0.25 } })!.roundness;
  const at = (pressure: number) => evaluateDynamicChannel(channel, { pressure, tilt: 0, velocity: 0, rand: 0 });
  assert.deepEqual([at(0), at(1)], [0.25, 1]);
  assert.ok(at(0.5) > 0.5 && at(0.5) < 1);
});

test('tip roundness survives a brush file, and a brush without it stays without it', async () => {
  const varied = await throughFile({ roundness: 0.8, dynamics: { roundness: { pressure: true, random: 0.4, min: 0.5 } } });
  assert.deepEqual(varied.dynamics?.roundness, { pressure: true, tilt: false, random: 0.4, min: 0.5 });
  assert.equal((await throughFile({ roundness: 0.8 })).dynamics?.roundness, undefined);
});

const { StrokeWorkerEngine } = await import('../src/workers/stroke.worker.ts');
const { dabsPerStep } = await import('../src/engine/dabScatter.ts');

/** A straight 200 px stroke to the right along y = 0 */
function stamps(extra: Record<string, unknown>) {
  const engine = new StrokeWorkerEngine();
  const at = (x: number) => ({ x, y: 0, pressure: 1, time: x });
  const config = {
    size: 10, minSize: 10, hardness: 1, flow: 1, spacing: 0.5, isEraser: false, opacity: 1, stabilizerLevel: 0,
    followSamples: true, scatter: 0, pressureCurve: 'linear', antiAlias: 'medium', endingStyle: 'off', ...extra,
  };
  const out = [
    ...engine.initStroke(config as never, at(0)),
    ...engine.addRawPoints(Array.from({ length: 19 }, (_, i) => at((i + 1) * 10))),
    ...engine.finishStroke(at(200)),
  ];
  return Array.from({ length: out.length / 7 }, (_, i) => ({ x: out[i * 7], y: out[i * 7 + 1] }));
}

test('stamp count multiplies the stamps of every step, the first one included', () => {
  const one = stamps({});
  const three = stamps({ dabCount: 3 });
  assert.equal(three.length, one.length * 3);
  assert.deepEqual(three.filter((_, i) => i % 3 === 0), one); // no scatter: same places, only denser
});

test('count follows its channel but always leaves one stamp', () => {
  const input = { pressure: 0, tilt: 0, velocity: 0, rand: 1 };
  assert.equal(dabsPerStep(8, { pressure: true }, input), 1);
  assert.equal(dabsPerStep(8, { pressure: true }, { ...input, pressure: 1 }), 8);
  assert.equal(dabsPerStep(undefined, { random: 1 }, input), 1);
  assert.equal(dabsPerStep(99, undefined, input), 16);
});

test('scatter goes across the stroke only, and along it too when asked', () => {
  const plain = stamps({}).map((d) => d.x);
  const across = stamps({ scatter: 0.5 });
  assert.deepEqual(across.map((d) => Math.round(d.x * 1000)), plain.map((x) => Math.round(x * 1000)));
  assert.ok(across.some((d) => Math.abs(d.y) > 1));
  const both = stamps({ scatter: 0.5, scatterBoth: true });
  assert.ok(both.some((d, i) => Math.abs(d.x - plain[i]) > 1));
  assert.ok(both.some((d) => Math.abs(d.y) > 1));
});

test('count, both-way scatter and flips survive a brush file; plain brushes stay plain', async () => {
  const full = await throughFile({ scatter: 0.4, dabCount: 6, scatterBoth: true, flipX: true, flipY: true, dynamics: { count: { pressure: true, random: 0.3 } } });
  assert.deepEqual([full.dabCount, full.scatterBoth, full.flipX, full.flipY], [6, true, true, true]);
  assert.deepEqual(full.dynamics?.count, { pressure: true, tilt: false, random: 0.3 });
  const plain = await throughFile({ scatter: 0.4 });
  assert.deepEqual([plain.dabCount, plain.scatterBoth, plain.flipX, plain.flipY], [undefined, undefined, undefined, undefined]);
});

const { grainRuns, softTextureStrength } = await import('../src/engine/softTexture.ts');
const { BRUSH_TOOL_DEFAULTS } = await import('../src/engine/brushToolSettings.ts');

test('grain depth: the defaults are the old curve, the floor and response bend it', () => {
  for (const p of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
    const t = Math.max(0, Math.min(1, (p - 0.12) / 0.76));
    assert.equal(softTextureStrength(p), t * t * (3 - 2 * t));
  }
  assert.equal(softTextureStrength(0, 0.4), 0.4);
  assert.equal(softTextureStrength(1, 0.4), 1);
  assert.ok(softTextureStrength(0.5, 0, 2) < softTextureStrength(0.5));
  assert.ok(softTextureStrength(0.5, 0, 0.5) > softTextureStrength(0.5));
});

test('moving grain: runs depend on distance, not on how the stroke was cut into frames', () => {
  const line = (n: number) => Float32Array.from({ length: n * 7 }, (_, i) => (i % 7 === 0 ? i / 7 : 0));
  assert.deepEqual(grainRuns(line(20), 20, 10), [6, 12, 18, 20]);
  assert.deepEqual(grainRuns(line(1), 1, 10), [1]);
  const many = grainRuns(line(5000), 5000, 10);
  assert.ok(many.length <= 33);
  assert.equal(many.at(-1), 5000);
});

test('grain that follows pressure survives a brush file', async () => {
  const soft = await throughFile({ textureDensity: 0.5, textureSoft: true, textureDepthMin: 0.4 });
  assert.equal(soft.textureSoft, true);
  assert.ok(Math.abs(soft.textureDepthMin! - 0.4) < 1e-6);
  const plain = await throughFile({ textureDensity: 0.5 });
  assert.deepEqual([plain.textureSoft, plain.textureDepthMin], [undefined, undefined]);
});

test('picking another brush clears every optional setting of the last one', () => {
  for (const tool of ['brush', 'pencil', 'eraser'] as const) {
    for (const key of ['airbrushBuildUp', 'dabCount', 'scatterBoth', 'flipX', 'flipY', 'textureDepthMin', 'textureDepthResponse', 'textureMovement', 'dynamics']) {
      assert.ok(key in BRUSH_TOOL_DEFAULTS[tool], `${tool}: ${key}`);
    }
  }
});

const { evaluateSensorMatrixChannel, normalizeBrushEngineV3, usesStrokeSensors } = await import('@atelier/shared');

const bind = (source: string) => ({ size: { combine: 'multiply', minFloor: 0, bindings: [{ source, enabled: true, strength: 1 }] } });

/** Sizes along a 200 px stroke whose pen turns half way round, taking `ms` */
function sizes(source: string, ms: number, extra: Record<string, unknown> = {}) {
  const engine = new StrokeWorkerEngine();
  const at = (i: number) => ({ x: i * 10, y: 0, pressure: 1, time: 1000 + (i / 20) * ms, twist: i * 9, tiltX: 40, tiltY: 0 });
  engine.initStroke({
    size: 100, minSize: 100, hardness: 1, flow: 1, spacing: 0.1, isEraser: false, opacity: 1, stabilizerLevel: 0,
    followSamples: true, scatter: 0, pressureCurve: 'linear', antiAlias: 'medium', endingStyle: 'off', sensorMatrix: bind(source), ...extra,
  } as never, at(0));
  const out = [...engine.addRawPoints(Array.from({ length: 19 }, (_, i) => at(i + 1))), ...engine.finishStroke(at(20))];
  return Array.from({ length: out.length / 7 }, (_, i) => out[i * 7 + 2]);
}

test('sensors: barrel rotation, lean direction, stroke time and stroke random drive a setting', () => {
  const twist = sizes('twist', 400);
  assert.ok(twist.at(-1)! > twist[0] + 30 && Math.abs(twist.at(-1)! - 50) < 5); // 180° = half
  assert.ok(sizes('tiltDirection', 400).every((s) => Math.abs(s - 50) < 0.01)); // leaning along +x
  assert.ok(Math.abs(sizes('time', 1000).at(-1)! - 50) < 5); // 1 of 2 seconds
  assert.ok(Math.abs(sizes('time', 5000).at(-1)! - 100) < 0.01);
  assert.ok(sizes('strokeRandom', 400, { strokeRandom: 0.3 }).every((s) => Math.abs(s - 30) < 0.01));
});

test('sensors: a brush using only the older sources is untouched, and the new ones are stored', () => {
  assert.equal(usesStrokeSensors(bind('pressure') as never), false);
  assert.equal(usesStrokeSensors(bind('twist') as never), true);
  const old = { pressure: 0.4, tilt: 0, velocity: 0, distance: 0, fade: 1, random: 0, angle: 0 };
  assert.equal(evaluateSensorMatrixChannel(bind('pressure') as never, 'size', old), 0.4);
  const kept = normalizeBrushEngineV3({ sensorMatrix: bind('strokeRandom') } as never);
  assert.equal(kept.sensorMatrix.size?.bindings[0].source, 'strokeRandom');
});

test('stamp spacing is what a stroke really uses, so a snapped shape gets as much paint', () => {
  for (const extra of [{ flow: 0.35, spacing: 0.2 }, { flow: 1, spacing: 0.2 }, { flow: 1, spacing: 0.3, hardness: 0.1 }]) {
    const engine = new StrokeWorkerEngine();
    const at = (x: number) => ({ x, y: 0, pressure: 1, time: x });
    engine.initStroke({
      size: 40, minSize: 40, hardness: 0.8, isEraser: false, opacity: 1, stabilizerLevel: 0,
      followSamples: true, scatter: 0, pressureCurve: 'linear', antiAlias: 'medium', endingStyle: 'off', ...extra,
    } as never, at(0));
    const out = engine.addRawPoints([at(50), at(100)]);
    assert.ok(Math.abs((out[7] - out[0]) - engine.stampSpacing(out[2])) < 0.01, JSON.stringify(extra));
  }
});

test('a resting airbrush adds paint in place and then goes on with its spacing', () => {
  const run = (rest: number) => {
    const engine = new StrokeWorkerEngine();
    const at = (x: number) => ({ x, y: 0, pressure: 0.6, time: x });
    engine.initStroke({
      size: 40, minSize: 0, hardness: 0.1, flow: 0.3, spacing: 0.2, isEraser: false, opacity: 1, stabilizerLevel: 0, brushType: 'airbrush',
      followSamples: true, scatter: 0, pressureCurve: 'linear', antiAlias: 'medium', endingStyle: 'off',
    } as never, at(0));
    engine.addRawPoints([at(50), at(100)]);
    const held = engine.dwell(rest);
    return { held, after: engine.addRawPoints([at(150), at(200)]) };
  };
  const { held, after } = run(5);
  assert.equal(held.length, 5 * 7);
  for (let i = 0; i < held.length; i += 7) assert.deepEqual([held[i], held[i + 1]], [100, 0]);
  assert.ok(held[2] > 0 && held[4] > 0 && held[4] < 0.5);
  assert.deepEqual(after, run(0).after);
});
