import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DynamicStabilizer, evaluatePressureCurve } from '@atelier/shared';
import { TabletStroke, type TabletPoint } from '../src/engine/tabletInput.ts';
import {
  applySimulatedReleaseTaper,
  DEFAULT_SIMULATED_PRESSURE_SETTINGS,
  evaluateSimulatedPressureCurve,
  getMouseSimulatedPressure,
  getSimulatedPressureSettings,
  getTouchSimulatedPressure,
  normalizeSimulatedPressureSettings,
  resetSimulatedPressureSettings,
  setMouseSimulatedPressure,
  setTouchSimulatedPressure,
  subscribeSimulatedPressureSettings,
  TouchPressureSimulator,
  updateSimulatedPressureSettings,
} from '../src/engine/inputPreferences.ts';
import { StrokePipeline } from '../src/engine/StrokePipeline.ts';
import type { PredictedStrokeOverlay } from '../src/engine/predictedStroke.ts';
import { FLOATS_PER_DAB, StrokeWorkerEngine } from '../src/workers/stroke.worker.ts';

function makePoint(overrides: Partial<TabletPoint> = {}): TabletPoint {
  return {
    pointerId: 1,
    pointerType: 'pen',
    buttons: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
    timeStamp: 1000,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    ...overrides,
  };
}

test('brief frame hitches during fast pen strokes do not break into disconnected runs', () => {
  const stroke = new TabletStroke(makePoint(), undefined, undefined, [], true);
  try {
    // 110ms hitch with 150px motion should stay connected
    assert.equal(stroke.hasPositionGap(makePoint({ clientX: 250, clientY: 100, timeStamp: 1110 })), false);
    // Extreme >=250ms & >320px teleport is treated as a gap
    assert.equal(stroke.hasPositionGap(makePoint({ clientX: 500, clientY: 100, timeStamp: 1300 })), true);
  } finally {
    stroke.finish();
  }
});

test('attaching a native sample keeps points in a single continuous run', () => {
  const down = makePoint({ clientX: 100, clientY: 100, timeStamp: 1000 });
  const sample = {
    x: 102,
    y: 101,
    time: performance.timeOrigin + 1005,
    cursor: 1,
    pressure: 0.4,
    contact: true,
    eraser: false,
  };
  const stroke = new TabletStroke(down, sample, 'wintab', [], true);
  try {
    stroke.receivePackets(
      false,
      [
        {
          x: 120,
          y: 110,
          time: performance.timeOrigin + 1015,
          cursor: 1,
          pressure: 0.6,
          contact: true,
          eraser: false,
        },
      ],
      [],
      []
    );
    const motion = stroke.consumeMotion();
    assert.ok(motion);
    assert.equal(motion.lifted, false);
    assert.equal(motion.runs.length, 1);
    assert.equal(motion.runs[0].length, 1);
    assert.equal(motion.runs[0][0].clientX, 120);
  } finally {
    stroke.finish();
  }
});

function createPipelineFixture(stabilizerLevel = 4, size = 36, zoom = 1) {
  const stampedDabs: Array<{ x: number; y: number; size: number; pressure: number; alpha: number }> = [];
  let committedPoints: Array<{ x: number; y: number; pressure: number }> = [];
  let redraws = 0;
  const brushProps = {
    color: '#111111',
    size,
    minSize: 1,
    opacity: 1,
    flow: 1,
    hardness: 0.9,
    spacing: 0.08,
    stabilizerLevel,
    isEraser: false,
    customBrushUrl: null,
    pressureCurve: 'linear' as const,
    brushType: 'normal' as const,
    antiAlias: 'Crisp' as const,
    snapToRuler: false,
  };
  const brushRenderer = {
    getProperties: () => brushProps,
    setMixerTileReader: () => {},
    resetStrokeState: () => {},
    canBatchStrokeDabs: () => true,
    needsWholeLayer: () => false,
    stampDabs: (_target: unknown, dabs: Float32Array, count: number) => {
      for (let i = 0; i < count; i++) {
        const off = i * FLOATS_PER_DAB;
        stampedDabs.push({
          x: dabs[off],
          y: dabs[off + 1],
          size: dabs[off + 2],
          pressure: dabs[off + 3],
          alpha: dabs[off + 4],
        });
      }
    },
  };
  const layerManager = {
    markInteractive: () => {},
    getLayerItem: (id: string) => (id === 'layer-1' ? { model: { id, alphaLocked: false } } : null),
    drawTarget: () => ({}),
    readStrokeInk: () => Promise.resolve([]),
    releaseStrokeInk: () => {},
    readTileSync: () => null,
    editedSparseTiles: () => [],
    revertToPingPong: () => {
      redraws++;
      stampedDabs.length = 0;
    },
  };
  const viewport = {
    screenToCanvas: (x: number, y: number) => ({ x: x / zoom, y: y / zoom }),
    getState: () => ({ zoom }),
  };
  const pipeline = new StrokePipeline(brushRenderer as any, layerManager as any, viewport as any, {
    onCommitStroke: (data) => {
      committedPoints = data.allPoints;
    },
  });
  pipeline.setActiveLayer('layer-1');
  return { pipeline, stampedDabs, brushProps, getCommittedPoints: () => committedPoints, getRedraws: () => redraws };
}

test('a sparse pen stroke reaches the latest filtered sample without an extra half-sample lag', (t) => {
  const replay = (level: number) => {
    const { pipeline, stampedDabs, brushProps } = createPipelineFixture(level);
    Object.assign(brushProps, { brushType: 'pen', spacing: 0.02, minSize: 0 });
    const points = [
      makePoint({ clientX: 100, pressure: 0.7 }),
      makePoint({ clientX: 160, timeStamp: 1016, pressure: 0.7 }),
      makePoint({ clientX: 220, timeStamp: 1032, pressure: 0.7 }),
    ];
    pipeline.handlePointerDown({ ...points[0], type: 'pointerdown' } as PointerEvent);
    for (const point of points.slice(1)) {
      pipeline.handlePointerMove({ ...point, type: 'pointermove' } as PointerEvent);
      pipeline.renderFrame();
    }
    const liveLagPx = points[2].clientX - stampedDabs.at(-1)!.x;
    pipeline.handlePointerUp({ ...points[2], type: 'pointerup', buttons: 0, pressure: 0 } as PointerEvent);
    const remainingPx = points[2].clientX - stampedDabs.at(-1)!.x;
    return { liveLagPx, remainingPx };
  };
  const unsmoothed = replay(0);
  const stabilized = replay(4);
  t.diagnostic(JSON.stringify({ unsmoothed, stabilized }));
  assert.ok(unsmoothed.liveLagPx < 1, 'stabilizer 0 follows the current pen sample');
  assert.ok(stabilized.liveLagPx > 0 && stabilized.liveLagPx < 10, 'level 4 filters without a half-packet backlog');
  assert.ok(stabilized.remainingPx < 1, 'the remaining smoothed segment reaches the last contact');
});

test('pointer pressure preserves a real half-pressure packet and a final fallback stays tapered', () => {
  const down = makePoint({ pressure: 0.35 });
  const tablet = new TabletStroke(down, undefined, undefined, [], true);
  try {
    assert.equal(tablet.pressure(makePoint({ pressure: 0.5 })).normalized, 0.5);
  } finally {
    tablet.finish();
  }

  const { pipeline, brushProps, stampedDabs } = createPipelineFixture();
  Object.assign(brushProps, { brushType: 'pen', minSize: 0, spacing: 0.02 });
  const samples = [[100, 0.35], [120, 0.65], [145, 0.38], [165, 0.16], [180, 0.06], [192, 0.02], [200, 0.5]];
  const points = samples.map(([clientX, pressure], index) => makePoint({ clientX, pressure, timeStamp: 1000 + index * 8 }));
  pipeline.handlePointerDown({ ...points[0], type: 'pointerdown' } as PointerEvent);
  for (const point of points.slice(1)) pipeline.handlePointerMove({ ...point, type: 'pointermove' } as PointerEvent);
  pipeline.handlePointerUp({ ...points.at(-1)!, type: 'pointerup', buttons: 0, pressure: 0 } as PointerEvent);
  const tail = stampedDabs.filter(dab => dab.x >= 188);
  assert.ok(tail.length > 0);
  assert.ok(Math.max(...tail.map(dab => dab.size)) < 3.5, 'the final 0.5 packet must not thicken the taper');
});

test('a custom pressure curve resolves very low input even with a flat input tangent', () => {
  const linear = { type: 'custom' as const, bezierPoints: [0.25, 0.25, 0.75, 0.75] as [number, number, number, number] };
  assert.equal(evaluatePressureCurve(0.0004, linear), 0.0004);
  const boosted = { ...linear, bezierPoints: [0, 0.5, 0, 0.5] as typeof linear.bezierPoints };
  // Here x(t)=t^3, so p=0.000125 corresponds to t=0.05.
  assert.ok(Math.abs(evaluatePressureCurve(0.000125, boosted) - 0.071375) < 0.0005);
  assert.equal(evaluatePressureCurve(0.01, { ...boosted, deadZone: 0.02 }), 0);
});
test('contactPoints deduplicates pointerrawupdate rawThrough samples on pointerup as well as pointermove', () => {
  const down = makePoint({ clientX: 100, clientY: 100, timeStamp: 1000, pressure: 0.6 });
  const stroke = new TabletStroke(down, undefined, undefined, [], true);
  try {
    const raw1 = makePoint({ clientX: 130, clientY: 100, timeStamp: 1008, pressure: 0.45 });
    const raw2 = makePoint({ clientX: 160, clientY: 100, timeStamp: 1016, pressure: 0.03 });
    // Simulate pointerrawupdate having already delivered raw1 and raw2
    (stroke as any).rawThrough = raw2;
    (stroke as any).rawPoints = [raw1, raw2];
    const consumed = stroke.consumeMotion();
    assert.equal(consumed?.runs.flat().length, 2);

    // pointerup arrives with coalesced samples repeating raw1 and raw2 plus one new tail sample
    const raw3 = makePoint({ clientX: 168, clientY: 100, timeStamp: 1020, pressure: 0.02 });
    const upEvent = {
      ...makePoint({ clientX: 168, clientY: 100, timeStamp: 1020, buttons: 0, pressure: 0 }),
      type: 'pointerup',
      isTrusted: true,
      getCoalescedEvents: () => [raw1, raw2, raw3],
    } as unknown as PointerEvent;

    const upMotion = stroke.contactPoints(upEvent);
    assert.equal(upMotion.lifted, true);
    const remaining = upMotion.runs.flat();
    assert.equal(remaining.length, 1, 'already-consumed raw1/raw2 must not replay on pointerup');
    assert.equal(remaining[0].clientX, 168);
    assert.equal(remaining[0].pressure, 0.02);
  } finally {
    stroke.finish();
  }
});

test('DynamicStabilizer.settle and StrokePipeline.finishInterruptedStroke never rebound pressure above < 0.04 tails', () => {
  const stab = new DynamicStabilizer(4);
  stab.reset({ x: 100, y: 100, pressure: 0.02, time: 1000 });
  stab.pushRawPoint({ x: 120, y: 100, pressure: 0.02, time: 1008 });
  const settled = stab.settle({ x: 135, y: 100, pressure: 0, time: 1016 });
  assert.ok(settled.length > 0);
  for (const pt of settled) {
    assert.ok(pt.pressure <= 0.02 + 1e-6, `settle must not raise 0.02 pressure up to 0.04, got ${pt.pressure}`);
  }
});

test('StrokePipeline suppresses non-0.5 hardware rebound spikes on final 1-2 packets before liftoff while preserving coordinates', () => {
  const { pipeline, stampedDabs, getCommittedPoints } = createPipelineFixture(4, 36);
  const ev = (type: string, x: number, timeStamp: number, pressure: number, buttons = 1) =>
    ({
      pointerId: 7,
      pointerType: 'pen',
      button: type === 'pointermove' ? -1 : 0,
      buttons,
      clientX: x,
      clientY: 100,
      timeStamp,
      pressure,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
    }) as unknown as PointerEvent;

  pipeline.handlePointerDown(ev('pointerdown', 100, 1000, 0.35));
  pipeline.handlePointerMove(ev('pointermove', 130, 1008, 0.72));
  pipeline.handlePointerMove(ev('pointermove', 160, 1016, 0.38));
  pipeline.handlePointerMove(ev('pointermove', 185, 1024, 0.14));
  pipeline.handlePointerMove(ev('pointermove', 205, 1032, 0.06));
  pipeline.handlePointerMove(ev('pointermove', 220, 1040, 0.025));
  // Final 2 packets before liftoff rebound to 0.28 and 0.36 within <= 24ms
  pipeline.handlePointerMove(ev('pointermove', 232, 1048, 0.28));
  pipeline.handlePointerMove(ev('pointermove', 242, 1056, 0.36));
  pipeline.handlePointerUp(ev('pointerup', 242, 1060, 0, 0));

  const tailDabs = stampedDabs.filter((d) => d.x >= 218);
  assert.ok(tailDabs.length > 0);
  const maxTailPressure = Math.max(...tailDabs.map((d) => d.pressure));
  const maxTailSize = Math.max(...tailDabs.map((d) => d.size));
  assert.ok(maxTailPressure <= 0.05, `tail pressure must stay tapered (<= 0.05), got ${maxTailPressure}`);
  assert.ok(maxTailSize < 3.5, `tail size must stay tapered (< 3.5px), got ${maxTailSize}`);
  // Final coordinate x=242 must still be reached
  const lastCommitted = getCommittedPoints().at(-1);
  assert.ok(lastCommitted && lastCommitted.x >= 240, `tail must reach final x=242 coordinate, got ${lastCommitted?.x}`);
});

test('StrokePipeline preserves mid-stroke isolated zero pressure [0.8 -> 0 -> 0.8] and deliberate re-press swelling strokes', () => {
  // 1. Mid-stroke isolated zero [0.8 -> 0 -> 0.8]
  const iso = createPipelineFixture(0, 36);
  const ev = (type: string, x: number, timeStamp: number, pressure: number, buttons = 1) =>
    ({
      pointerId: 9,
      pointerType: 'pen',
      button: type === 'pointermove' ? -1 : 0,
      buttons,
      clientX: x,
      clientY: 100,
      timeStamp,
      pressure,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
    }) as unknown as PointerEvent;

  iso.pipeline.handlePointerDown(ev('pointerdown', 80, 1000, 0.8));
  iso.pipeline.handlePointerMove(ev('pointermove', 165, 1008, 0));
  iso.pipeline.handlePointerMove(ev('pointermove', 250, 1016, 0.8));
  iso.pipeline.handlePointerUp(ev('pointerup', 250, 1024, 0, 0));

  const secondHalfDabs = iso.stampedDabs.filter((d) => d.x >= 200);
  assert.ok(secondHalfDabs.length > 0);
  assert.ok(
    Math.max(...secondHalfDabs.map((d) => d.pressure)) >= 0.35,
    'isolated zero sample must not clamp the resumed 0.8 stroke segment'
  );

  // 2. Deliberate press-and-re-press (頓筆: tapers to 0.04 then presses back up across 3+ packets)
  const swell = createPipelineFixture(2, 36);
  swell.pipeline.handlePointerDown(ev('pointerdown', 100, 2000, 0.6));
  swell.pipeline.handlePointerMove(ev('pointermove', 140, 2008, 0.12));
  swell.pipeline.handlePointerMove(ev('pointermove', 170, 2016, 0.04));
  // Re-press continues for 3+ packets
  swell.pipeline.handlePointerMove(ev('pointermove', 200, 2024, 0.22));
  swell.pipeline.handlePointerMove(ev('pointermove', 230, 2032, 0.48));
  swell.pipeline.handlePointerMove(ev('pointermove', 260, 2040, 0.72));
  swell.pipeline.handlePointerUp(ev('pointerup', 260, 2048, 0, 0));

  const rePressedDabs = swell.stampedDabs.filter((d) => d.x >= 220);
  assert.ok(rePressedDabs.length > 0);
  assert.ok(
    Math.max(...rePressedDabs.map((d) => d.pressure)) >= 0.5,
    'deliberate multi-packet re-press (頓筆) must reach full pressure'
  );
});

test('the inking pen ends as an even point: the width follows the pen almost to the tip', () => {
  const engine = new StrokeWorkerEngine();
  const cfg = {
    size: 14, minSize: 0, hardness: 1, flow: 1, spacing: 0.02, isEraser: false, opacity: 1, stabilizerLevel: 0,
    followSamples: true, scatter: 0, pressureCurve: 'linear' as const, brushType: 'pen', antiAlias: 'medium' as const, colorMixing: 0,
  };
  const at = (i: number) => ({ x: 100 + i * 5, y: 100, pressure: Math.max(0.01, i < 20 ? 0.7 : 0.7 * (1 - (i - 20) / 20)), time: i * 5 });
  const dabs = [...engine.initStroke(cfg, at(0))];
  for (let i = 1; i <= 40; i++) dabs.push(...engine.addRawPoints([at(i)]));
  dabs.push(...engine.finishStroke(at(40)));
  let checked = 0;
  for (let i = 0; i < dabs.length; i += 7) {
    const x = dabs[i], pressure = 0.7 * (1 - (x - 200) / 100);
    assert.equal(dabs[i + 4], 1, 'solid ink');
    if (x < 210 || pressure < 0.14) continue;
    assert.ok(Math.abs(dabs[i + 2] - 14 * pressure) < 1, `width ${dabs[i + 2].toFixed(2)} at pressure ${pressure.toFixed(2)}`);
    checked++;
  }
  assert.ok(checked > 50, 'the tail was covered');
  assert.ok(dabs[dabs.length - 5] < 0.5, 'and it still ends in a point');
});

test('thick 60px pen flicks taper monotonically without stabilizer settle bulb rebound and preserve constant-pressure round ends', () => {
  const flick = [
    { x: 110, y: 100, pressure: 0.42, time: 0 },
    { x: 200, y: 100, pressure: 0.42, time: 16 },
    { x: 218, y: 100, pressure: 0.4111, time: 21 },
    { x: 223, y: 100, pressure: 0.3691, time: 25 },
    { x: 228, y: 100, pressure: 0.3203, time: 29 },
    { x: 233, y: 100, pressure: 0.2627, time: 32 },
    { x: 238, y: 100, pressure: 0.1934, time: 38 },
    { x: 242, y: 100, pressure: 0.1133, time: 40 },
  ];
  for (const stab of [0, 4]) {
    const engine = new StrokeWorkerEngine();
    const cfg = {
      size: 60, minSize: 0, hardness: 1, flow: 1, spacing: 0.02,
      isEraser: false, opacity: 1, stabilizerLevel: stab, followSamples: true,
      scatter: 0, pressureCurve: 'linear' as const, brushType: 'pen',
      antiAlias: 'medium' as const, dynamics: { opacity: { pressure: false } },
    };
    const tailSizes: number[] = [];
    const collect = (arr: Float32Array) => {
      for (let i = 0; i < arr.length; i += 7) {
        if (arr[i] >= 225) tailSizes.push(arr[i + 2]);
      }
    };
    collect(engine.initStroke(cfg, flick[0]));
    for (let i = 1; i < flick.length; i++) collect(engine.addRawPoints([flick[i]]));
    collect(engine.finishStroke(flick[flick.length - 1]));

    assert.ok(tailSizes.length >= 10, `expected dense tail dabs at stab=${stab}`);
    for (let i = 1; i < tailSizes.length; i++) {
      assert.ok(
        tailSizes[i] <= tailSizes[i - 1] + 0.05,
        `tail dab size must not rebound at stab=${stab}: ${tailSizes[i - 1].toFixed(2)} -> ${tailSizes[i].toFixed(2)}`
      );
    }
    assert.ok(
      tailSizes[tailSizes.length - 1] < 3.5,
      `60px flick tip must taper below 3.5px at stab=${stab}, got ${tailSizes[tailSizes.length - 1].toFixed(2)}`
    );
  }

  // Constant-pressure lift (定壓抬筆) must preserve the full round end cap without artificial tapering
  const holdEngine = new StrokeWorkerEngine();
  const holdCfg = {
    size: 60, minSize: 0, hardness: 1, flow: 1, spacing: 0.02,
    isEraser: false, opacity: 1, stabilizerLevel: 4, followSamples: true,
    scatter: 0, pressureCurve: 'linear' as const, brushType: 'pen',
    antiAlias: 'medium' as const, dynamics: { opacity: { pressure: false } },
  };
  const holdPts = [
    { x: 110, y: 100, pressure: 0.42, time: 0 },
    { x: 180, y: 100, pressure: 0.42, time: 16 },
    { x: 240, y: 100, pressure: 0.42, time: 32 },
  ];
  let lastHoldSize = 0;
  const track = (arr: Float32Array) => {
    for (let i = 0; i < arr.length; i += 7) lastHoldSize = arr[i + 2];
  };
  track(holdEngine.initStroke(holdCfg, holdPts[0]));
  for (let i = 1; i < holdPts.length; i++) track(holdEngine.addRawPoints([holdPts[i]]));
  track(holdEngine.finishStroke(holdPts[holdPts.length - 1]));
  assert.ok(Math.abs(lastHoldSize - 25.2) < 0.2, `constant-pressure lift must stay ~25.2px, got ${lastHoldSize}`);
});

test('touch simulated pressure modulates touch strokes by speed and taper without affecting pen or mouse', () => {
  const previous = getTouchSimulatedPressure();
  try {
    // 1. Disabled: touch maintains steady pressure even when browser reports noisy area-based pressure
    setTouchSimulatedPressure(false);
    const steadyDown = makePoint({ pointerType: 'touch', clientX: 50, clientY: 50, timeStamp: 1000, pressure: 0.23 });
    const steadyStroke = new TabletStroke(steadyDown, undefined, undefined, [], false);
    try {
      assert.equal(steadyStroke.isTouchSimulated, false);
      assert.equal(steadyStroke.pressure(steadyDown).normalized, 1);
      assert.equal(steadyStroke.pressure(makePoint({ pointerType: 'touch', clientX: 80, clientY: 50, timeStamp: 1016, pressure: 0.87 })).normalized, 1);
      assert.equal(steadyStroke.releasePressure(makePoint({ pointerType: 'touch', clientX: 110, clientY: 50, timeStamp: 1032, pressure: 0.12 })).normalized, 1);
    } finally {
      steadyStroke.finish();
    }

    // 2. Enabled: touch gets light start taper, higher pressure on slow drags, lower pressure on fast sweeps, and tapered release
    setTouchSimulatedPressure(true);
    const slowSim = new TouchPressureSimulator({ clientX: 0, clientY: 0, timeStamp: 0 });
    const startP = slowSim.pressure;
    let slowP = startP;
    for (let i = 1; i <= 12; i++) {
      slowP = slowSim.sample({ clientX: i * 4, clientY: 0, timeStamp: i * 24 }); // ~0.167 px/ms
    }
    const slowRelease = slowSim.release({ clientX: 48, clientY: 0, timeStamp: 300 });

    const fastSim = new TouchPressureSimulator({ clientX: 0, clientY: 0, timeStamp: 0 });
    let fastP = fastSim.pressure;
    for (let i = 1; i <= 12; i++) {
      fastP = fastSim.sample({ clientX: i * 32, clientY: 0, timeStamp: i * 16 }); // ~2.0 px/ms
    }
    const fastRelease = fastSim.release({ clientX: 384, clientY: 0, timeStamp: 208 });

    assert.ok(startP < 0.35, `touch entry should taper lightly, got ${startP}`);
    assert.ok(slowP > 0.72, `slow finger drag should build solid pressure, got ${slowP}`);
    assert.ok(fastP < slowP - 0.3, `fast finger sweep (${fastP}) should be lighter than slow drag (${slowP})`);
    assert.ok(slowRelease < slowP * 0.55, `release should taper from body (${slowP} -> ${slowRelease})`);
    assert.ok(fastRelease < slowRelease + 0.01, `fast flick exit (${fastRelease}) should taper at least as finely as slow lift (${slowRelease})`);

    // Quick tap without dragging keeps a visible dot pressure
    const tapSim = new TouchPressureSimulator({ clientX: 10, clientY: 10, timeStamp: 0 });
    const tapP = tapSim.release({ clientX: 10.5, clientY: 10.5, timeStamp: 40 });
    assert.ok(tapP >= 0.55, `quick tap should keep solid dot pressure, got ${tapP}`);

    // End-to-end StrokePipeline touch stroke with simulated pressure
    const { pipeline, stampedDabs, brushProps } = createPipelineFixture(2, 24);
    Object.assign(brushProps, { brushType: 'pen', minSize: 0, spacing: 0.05 });
    const downEv = { ...makePoint({ pointerType: 'touch', clientX: 40, clientY: 100, timeStamp: 2000, pressure: 1 }), type: 'pointerdown', getCoalescedEvents: () => [] };
    pipeline.handlePointerDown(downEv as any);
    for (let i = 1; i <= 8; i++) {
      const mv = { ...makePoint({ pointerType: 'touch', clientX: 40 + i * 10, clientY: 100, timeStamp: 2000 + i * 30, pressure: 1 }), type: 'pointermove', getCoalescedEvents: () => [] };
      pipeline.handlePointerMove(mv as any);
    }
    const upEv = { ...makePoint({ pointerType: 'touch', clientX: 122, clientY: 100, timeStamp: 2260, pressure: 1 }), type: 'pointerup', getCoalescedEvents: () => [] };
    pipeline.handlePointerUp(upEv as any);
    assert.ok(stampedDabs.length >= 10, 'touch simulated stroke should stamp dabs');
    const firstSize = stampedDabs[0].size;
    const midSize = stampedDabs[Math.floor(stampedDabs.length * 0.6)].size;
    const lastSize = stampedDabs[stampedDabs.length - 1].size;
    assert.ok(midSize > firstSize + 3, `touch stroke should ramp up from entry (${firstSize} -> ${midSize})`);
    assert.ok(lastSize < midSize - 3, `touch stroke should taper on release (${midSize} -> ${lastSize})`);

    // 3. Physical pen and mouse MUST remain completely unaffected when touch simulation is enabled
    const penDown = makePoint({ pointerType: 'pen', clientX: 10, clientY: 10, timeStamp: 3000, pressure: 0.63 });
    const penStroke = new TabletStroke(penDown, undefined, undefined, [], false);
    try {
      assert.equal(penStroke.isPen, true);
      assert.equal(penStroke.isTouchSimulated, false);
      assert.equal(penStroke.pressure(penDown).normalized, 0.63);
      assert.equal(penStroke.pressure(makePoint({ pointerType: 'pen', clientX: 250, clientY: 10, timeStamp: 3010, pressure: 0.81 })).normalized, 0.81);
    } finally {
      penStroke.finish();
    }

    const mouseDown = makePoint({ pointerType: 'mouse', clientX: 10, clientY: 10, timeStamp: 4000, pressure: 0.5 });
    const mouseStroke = new TabletStroke(mouseDown, undefined, undefined, [], false);
    try {
      assert.equal(mouseStroke.isPen, false);
      assert.equal(mouseStroke.isTouchSimulated, false);
      // A plain mouse draws at full strength
      assert.equal(mouseStroke.pressure(mouseDown).normalized, 1);
      assert.equal(mouseStroke.pressure(makePoint({ pointerType: 'mouse', clientX: 250, clientY: 10, timeStamp: 4010, pressure: 0.5 })).normalized, 1);
      // … but a pen some driver sends as a mouse keeps its readings, also when one happens to be 0.5
      const read = (pressure: number) => mouseStroke.pressure(makePoint({ pointerType: 'mouse', clientX: 260, clientY: 10, timeStamp: 4020, pressure })).normalized;
      assert.deepEqual([read(0.31), read(0.5), read(0.72)], [0.31, 0.5, 0.72]);
    } finally {
      mouseStroke.finish();
    }
  } finally {
    setTouchSimulatedPressure(previous);
  }
});

test('mouse and touch simulation are independent and preserve pen pressure', () => {
  const down = (pointerType: string) => makePoint({ pointerType, pressure: 0.63 });
  const check = (pointerType: string, enabled: boolean, expected: number) => {
    const point = down(pointerType);
    const stroke = new TabletStroke(point, undefined, undefined, [], false);
    assert.equal(stroke.isSimulatedPressure, enabled);
    assert.equal(stroke.isTouchSimulated, enabled);
    assert.equal(stroke.pressure(point).normalized, expected);
    if (!enabled) {
      const release = stroke.releasePressure({ ...point, pressure: 0 });
      assert.equal(release.normalized, pointerType === 'touch' ? 1 : pointerType === 'mouse' ? 0.5 : 0);
    }
    stroke.finish();
  };
  const previousTouch = getTouchSimulatedPressure();
  assert.equal(getMouseSimulatedPressure(), false);
  try {
    setTouchSimulatedPressure(true);
    check('touch', true, 0.24);
    check('mouse', false, 0.63);
    setTouchSimulatedPressure(false);
    setMouseSimulatedPressure(true);
    check('touch', false, 1);
    check('mouse', true, 0.24);
    setTouchSimulatedPressure(true);
    check('pen', false, 0.63);

    const winTabDown = down('mouse');
    const nativeSample = {
      x: winTabDown.clientX, y: winTabDown.clientY, time: performance.timeOrigin + winTabDown.timeStamp,
      cursor: 1, pressure: 0.71, contact: true, eraser: false,
    };
    const winTab = new TabletStroke(winTabDown, nativeSample, 'wintab', [], false);
    assert.equal(winTab.isPen, true);
    assert.equal(winTab.isSimulatedPressure, false);
    assert.equal(winTab.pressure(winTab.initialPoint).normalized, 0.71);
    winTab.finish();

    const runMouse = (step: number, dt: number) => {
      const start = down('mouse');
      const mouse = new TabletStroke(start, { ...nativeSample, pressure: 0.5 }, 'mouse', [], false);
      const entry = mouse.pressure(mouse.initialPoint);
      assert.equal(entry.raw, 0.5);
      const points = Array.from({ length: 16 }, (_, i) => ({
        ...start, clientX: start.clientX + (i + 1) * step,
        timeStamp: start.timeStamp + (i + 1) * dt, nativePressure: 0.5,
      }));
      const body = points.map(point => mouse.pressure(point).normalized).at(-1)!;
      const release = mouse.releasePressure(points.at(-1)).normalized;
      mouse.finish();
      return { entry: entry.normalized, body, release };
    };
    const slow = runMouse(4, 24);
    const fast = runMouse(32, 16);
    assert.ok(slow.body > slow.entry + 0.4);
    assert.ok(fast.body < slow.body - 0.3);
    assert.ok(slow.release < slow.body * 0.55);
    assert.ok(fast.release < slow.release);
  } finally {
    setMouseSimulatedPressure(false);
    setTouchSimulatedPressure(previousTouch);
  }
});

test('simulation settings control speed response, entry, bounds, smoothing, and all five curves', () => {
  const start = { clientX: 0, clientY: 0, timeStamp: 0 };
  const immediate = new TouchPressureSimulator(start, { intensity: 0, leadInLength: 0 });
  const gradual = new TouchPressureSimulator(start, { intensity: 0, leadInLength: 80, smoothing: 0 });
  assert.equal(immediate.pressure, immediate.maxPressure);
  assert.equal(gradual.pressure, 0.24, 'a fine point, below the pressure of quick lines');
  const quarter = gradual.sample({ ...start, clientX: 20, timeStamp: 20 });
  assert.ok(quarter > 0.24 && quarter < gradual.maxPressure - 0.3);
  assert.ok(gradual.sample({ ...start, clientX: 80, timeStamp: 100 }) > 0.91);

  const bounds = { minPressure: 0.38, maxPressure: 0.67, smoothing: 0, leadInLength: 0 };
  const flat = new TouchPressureSimulator(start, { ...bounds, intensity: 0 });
  const responsive = new TouchPressureSimulator(start, { ...bounds, intensity: 1 });
  const fast = { ...start, clientX: 100, timeStamp: 30 };
  assert.equal(flat.sample(fast), 0.67);
  assert.ok(Math.abs(responsive.sample(fast) - 0.38) < 0.001);
  assert.ok(Math.abs(responsive.release() - 0.09) < 0.01);
  assert.equal(new TouchPressureSimulator(start, bounds).release(), 0.38 + (0.67 - 0.38) * 0.56);

  const crispResponse = new TouchPressureSimulator(start, { smoothing: 0, leadInLength: 0 });
  const smoothResponse = new TouchPressureSimulator(start, { smoothing: 1, leadInLength: 0 });
  const abrupt = { ...start, clientX: 30, timeStamp: 12 };
  assert.ok(crispResponse.sample(abrupt) < smoothResponse.sample(abrupt) - 0.25);

  const speed = 0.25;
  const curves = {
    natural: speed ** 0.85, linear: speed, soft: speed ** 1.5, crisp: speed ** 0.55,
    's-curve': 0.15625,
  } as const;
  for (const preset of Object.keys(curves) as Array<keyof typeof curves>) {
    assert.equal(evaluateSimulatedPressureCurve(-1, preset), 0);
    assert.equal(evaluateSimulatedPressureCurve(2, preset), 1);
    assert.equal(evaluateSimulatedPressureCurve(speed, preset), curves[preset]);
    const sim = new TouchPressureSimulator(start, { leadInLength: 0, smoothing: 0, curvePreset: preset });
    const step = (0.14 + (3 - 0.14) * speed) * 24;
    for (let i = 1; i <= 8; i++) sim.sample({ ...start, clientX: step * i, timeStamp: i * 24 });
    assert.ok(Math.abs(sim.pressure - (1 - (1 - 0.5) * curves[preset])) < 0.001);
  }

  // A very quick line stays firm enough to see, thinner than a slow one
  const quick = new TouchPressureSimulator(start);
  for (let i = 1; i <= 20; i++) quick.sample({ ...start, clientX: i * 40, timeStamp: i * 8 });
  assert.ok(quick.pressure > 0.49 && quick.pressure < 0.55, `got ${quick.pressure}`);
});

test('release taper follows arc length and never raises pressure or mutates its input', () => {
  const start = { clientX: 0, clientY: 0, timeStamp: 0 };
  const hold = new TouchPressureSimulator(start, { leadOutLength: 0 });
  const taper = new TouchPressureSimulator(start, { leadOutLength: 80 });
  const move = { ...start, clientX: 30, timeStamp: 120 };
  const body = hold.sample(move);
  assert.equal(taper.sample(move), body);
  assert.equal(hold.release(), body);
  assert.ok(taper.release() < body * 0.55);
  assert.equal(taper.leadOutLength, 80);

  const path = [
    { x: 20, y: 0, pressure: 0.9, time: 0 },
    { x: 0, y: 0, pressure: 0.8, time: 1 },
    { x: 0, y: 20, pressure: 0.8, time: 2 },
    { x: 0, y: 50, pressure: 0.05, time: 3 },
    { x: 0, y: 60, pressure: 0.8, time: 4 },
  ];
  assert.equal(applySimulatedReleaseTaper(path, 0, 0.2), path);
  const dot = path.slice(0, 1);
  assert.equal(applySimulatedReleaseTaper(dot, 80, 0.2), dot);
  const result = applySimulatedReleaseTaper(path, 80, 0.2);
  assert.equal(result[0].pressure, 0.9);
  assert.ok(result[1].pressure < 0.8 && result[1].pressure > result[2].pressure);
  assert.equal(result[2].pressure, 0.5);
  assert.equal(result[3].pressure, 0.05);
  assert.ok(Math.abs(result[4].pressure - 0.2) < 1e-12);
  assert.equal(result[4].time, 4);
  assert.equal(path[4].pressure, 0.8);
});

test('a mouse that rests while pressed and then moves on quickly draws one line', () => {
  const { pipeline, stampedDabs, brushProps } = createPipelineFixture(0, 24);
  Object.assign(brushProps, { brushType: 'pen', minSize: 0, spacing: 0.1 });
  const event = (type: string, x: number, timeStamp: number) => ({
    ...makePoint({ pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: 100, timeStamp }),
    type, getCoalescedEvents: () => [],
  }) as unknown as PointerEvent;
  pipeline.handlePointerDown(event('pointerdown', 40, 5000));
  // 90 px at once after every pause of 0.2 s
  for (let i = 1; i <= 5; i++) pipeline.handlePointerMove(event('pointermove', 40 + i * 90, 5000 + i * 200));
  pipeline.handlePointerUp(event('pointerup', 490, 6200));
  const xs = stampedDabs.map((dab) => dab.x).sort((a, b) => a - b);
  assert.ok(xs[0] < 45 && xs[xs.length - 1] > 480);
  const widest = Math.max(...xs.slice(1).map((x, i) => x - xs[i]));
  assert.ok(widest < 12, `hole of ${widest} px`);
  assert.ok(stampedDabs.every((dab) => dab.pressure > 0.9), 'at full strength all along');
});

test('StrokePipeline redraws the simulated mouse tail at the configured screen distance', () => {
  const previous = getSimulatedPressureSettings();
  const run = (length: number, { zoom = 1, span = 160, brushFinishing = false, eraser = false, gap = false } = {}) => {
    updateSimulatedPressureSettings({ leadInLength: 0, leadOutLength: length, intensity: 0 });
    const fixture = createPipelineFixture(0, 24, zoom);
    Object.assign(fixture.brushProps, { brushType: 'pen', minSize: 0, spacing: 0.04, isEraser: eraser });
    if (brushFinishing) Object.assign(fixture.brushProps, {
      strokeTaper: { enabled: true, taperStartPx: 0, taperEndPx: 12, taperMinSizeRatio: 0.3, taperOpacity: false },
      postCorrection: 3,
    });
    const event = (type: string, offset: number, i: number) => ({
      ...makePoint({ pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1,
        clientX: 40 + offset + (gap && i >= 8 ? 300 : 0), clientY: 100,
        timeStamp: 5000 + i * 16 + (gap && i >= 8 ? 300 : 0) }),
      type, getCoalescedEvents: () => [],
    }) as unknown as PointerEvent;
    fixture.pipeline.handlePointerDown(event('pointerdown', 0, 0));
    for (let i = 1; i <= 16; i++) fixture.pipeline.handlePointerMove(event('pointermove', i * span / 16, i));
    fixture.pipeline.handlePointerUp(event('pointerup', span, 17));
    return fixture;
  };
  setMouseSimulatedPressure(true);
  try {
    const hold = run(0);
    const tapered = run(80);
    const zoomed = run(80, { zoom: 2 });
    assert.equal(hold.getRedraws(), 0);
    assert.equal(tapered.getRedraws(), 1);
    assert.equal(zoomed.getRedraws(), 1);
    assert.equal(run(80, { span: 3 }).getRedraws(), 0);
    assert.equal(run(80, { eraser: true }).getRedraws(), 0);
    assert.equal(run(80, { gap: true }).getRedraws(), 0);
    assert.equal(run(80, { brushFinishing: true }).getRedraws(), 1);
    const pressureAt = (fixture: ReturnType<typeof run>, x: number) =>
      fixture.stampedDabs.find(dab => dab.x >= x)!.size / 24;
    assert.ok(Math.abs(pressureAt(tapered, 90) - pressureAt(hold, 90)) < 0.01);
    assert.ok(pressureAt(tapered, 170) < pressureAt(hold, 170) - 0.3);
    assert.ok(Math.abs(pressureAt(zoomed, 85) - pressureAt(tapered, 170)) < 0.08);
    assert.ok(tapered.getCommittedPoints().length > 2);
  } finally {
    setMouseSimulatedPressure(false);
    updateSimulatedPressureSettings(previous);
  }
});

test('simulated lines narrow evenly at both ends at any speed, short ones too', () => {
  setMouseSimulatedPressure(true);
  try {
    for (const [span, ms] of [[420, 1500], [420, 200], [420, 100], [60, 100]]) {
      const { pipeline, stampedDabs, brushProps } = createPipelineFixture(4, 14);
      Object.assign(brushProps, { brushType: 'pen', minSize: 0, spacing: 0.04 });
      const event = (type: string, u: number) => ({
        ...makePoint({ pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1, clientX: 40 + span * u, clientY: 100, timeStamp: 5000 + ms * u }),
        type, getCoalescedEvents: () => [],
      }) as unknown as PointerEvent;
      pipeline.handlePointerDown(event('pointerdown', 0));
      const n = Math.round(ms / 8);
      for (let i = 1; i <= n; i++) pipeline.handlePointerMove(event('pointermove', i / n));
      pipeline.handlePointerUp(event('pointerup', 1));
      const name = `${span} px in ${ms} ms`;
      const width = (u: number) => stampedDabs.find((dab) => dab.x >= 40 + span * u)!.size;
      const widest = Math.max(...stampedDabs.map((dab) => dab.size));
      assert.ok(stampedDabs[0].size < widest * 0.25, `${name}: starts as a point`);
      assert.ok(stampedDabs.at(-1)!.size < widest * 0.25, `${name}: ends as a point`);
      // No thread at the end: at 85 % of the way there is still body, halfway most of it
      assert.ok(width(0.5) > widest * 0.6, `${name}: ${width(0.5)} of ${widest} halfway`);
      assert.ok(width(0.85) > widest * 0.2, `${name}: ${width(0.85)} of ${widest} near the end`);
      const tail = stampedDabs.filter((dab) => dab.x > 40 + span * 0.7).map((dab) => dab.size);
      const drop = Math.max(...tail.slice(1).map((size, i) => tail[i] - size));
      assert.ok(drop < 1, `${name}: a step of ${drop} px`);
    }
  } finally { setMouseSimulatedPressure(false); }
});

test('strong stabilization keeps the pointed start of a pen line', () => {
  const start = (level: number) => {
    const engine = new StrokeWorkerEngine();
    const cfg = {
      size: 20, minSize: 0, hardness: 1, flow: 1, spacing: 0.02, isEraser: false, opacity: 1, stabilizerLevel: level,
      followSamples: true, scatter: 0, pressureCurve: 'linear' as const, brushType: 'pen', antiAlias: 'medium' as const, colorMixing: 0,
    };
    const at = (i: number) => ({ x: 100 + i * 4, y: 100, pressure: Math.max(0.01, Math.min(0.7, i / 10 * 0.7)), time: i * 5 });
    const dabs = [...engine.initStroke(cfg, at(0))];
    for (let i = 1; i <= 100; i++) dabs.push(...engine.addRawPoints([at(i)]));
    dabs.push(...engine.finishStroke(at(100)));
    // Width 10 px into the line, where the pen pressed 0.175 (3.5 px)
    for (let i = 0; i < dabs.length; i += 7) if (dabs[i] >= 110) return dabs[i + 2];
    return 0;
  };
  for (const level of [0, 4, 8, 12, 15]) assert.ok(start(level) < 7, `level ${level}: ${start(level).toFixed(2)} px wide`);
});

test('normalization keeps pressure bounds valid and reset restores every setting', () => {
  const previous = getSimulatedPressureSettings();
  let notifications = 0;
  const unsubscribe = subscribeSimulatedPressureSettings(() => notifications++);
  try {
    resetSimulatedPressureSettings();
    notifications = 0;
    const clamped = normalizeSimulatedPressureSettings({ intensity: 2, leadInLength: -1, leadOutLength: 130,
      minPressure: 0.95, maxPressure: 0.15, smoothing: NaN });
    assert.equal(clamped.intensity, 1);
    assert.equal(clamped.leadInLength, 0);
    assert.equal(clamped.leadOutLength, 120);
    assert.ok(clamped.minPressure >= 0.05 && clamped.minPressure <= clamped.maxPressure - 0.05);
    assert.equal(clamped.smoothing, DEFAULT_SIMULATED_PRESSURE_SETTINGS.smoothing);

    const active = new TouchPressureSimulator({ clientX: 0, clientY: 0, timeStamp: 0 });
    updateSimulatedPressureSettings({ intensity: 0.5, smoothing: 0.8, leadInLength: 80, leadOutLength: 0,
      minPressure: 0.15, maxPressure: 0.95, curvePreset: 'soft' });
    assert.equal(active.leadOutLength, DEFAULT_SIMULATED_PRESSURE_SETTINGS.leadOutLength);
    assert.equal(getSimulatedPressureSettings().curvePreset, 'soft');
    resetSimulatedPressureSettings();
    assert.deepEqual(getSimulatedPressureSettings(), DEFAULT_SIMULATED_PRESSURE_SETTINGS);
    resetSimulatedPressureSettings();
    assert.equal(notifications, 2);
  } finally {
    unsubscribe();
    updateSimulatedPressureSettings(previous);
  }
});

test('high stabilizer levels smooth both path wobble and pressure thickness jitter while preserving monotonic exit taper', () => {
  const measureJitter = (level: number) => {
    const stab = new DynamicStabilizer(level);
    const out: Array<{ y: number; pressure: number }> = [];
    for (let i = 0; i < 40; i++) {
      const wobbleY = 100 + (i % 2 === 0 ? 3.5 : -3.5);
      const wobbleP = 0.6 + (i % 2 === 0 ? 0.14 : -0.14);
      const pt = stab.pushRawPoint({ x: 50 + i * 8, y: wobbleY, pressure: wobbleP, time: i * 8 });
      if (i >= 10) out.push({ y: pt.y, pressure: pt.pressure });
    }
    let yVar = 0;
    let pVar = 0;
    for (let i = 1; i < out.length; i++) {
      yVar += Math.abs(out[i].y - out[i - 1].y);
      pVar += Math.abs(out[i].pressure - out[i - 1].pressure);
    }
    const settled = stab.settle({ x: 50 + 40 * 8, y: 100, pressure: 0.05, time: 40 * 8 });
    return { yVar, pVar, settled };
  };

  const raw = measureJitter(0);
  const heavy = measureJitter(15);
  assert.ok(heavy.yVar < raw.yVar * 0.2, `level 15 should suppress path jitter (${heavy.yVar.toFixed(2)} vs ${raw.yVar.toFixed(2)})`);
  assert.ok(heavy.pVar < raw.pVar * 0.25, `level 15 should suppress pressure thickness jitter (${heavy.pVar.toFixed(2)} vs ${raw.pVar.toFixed(2)})`);
  assert.ok(heavy.settled.length > 0, 'level 15 settle should emit trailing points');
  for (let i = 1; i < heavy.settled.length; i++) {
    assert.ok(
      heavy.settled[i].pressure <= heavy.settled[i - 1].pressure + 1e-6,
      `level 15 settle pressure must taper monotonically (${heavy.settled[i - 1].pressure} -> ${heavy.settled[i].pressure})`
    );
  }
  assert.ok(heavy.settled[heavy.settled.length - 1].pressure <= 0.055, 'level 15 settle must finish at release pressure');
});

test('hard general brush (brushType="brush") tapers flick tails to razor needle while preserving constant-pressure ends', () => {
  const flick = Array.from({ length: 30 }, (_, i) => {
    const t = i / 29;
    const pressure = t < 0.55 ? 0.6 : Math.max(0.12, 0.6 * (1 - (t - 0.55) / 0.52));
    return { x: 100 + i * 6, y: 100, pressure, time: i * 8 };
  });
  for (const stab of [4, 10]) {
    const engine = new StrokeWorkerEngine();
    const cfg = {
      size: 14, minSize: 0, hardness: 1, flow: 1, spacing: 0.02,
      isEraser: false, opacity: 1, stabilizerLevel: stab, followSamples: true,
      scatter: 0, pressureCurve: 'linear' as const, brushType: 'brush' as const,
      colorMixing: 0, antiAlias: 'medium' as const, dynamics: { opacity: { pressure: false } },
    };
    const tailSizes: number[] = [];
    const collect = (arr: Float32Array) => {
      for (let i = 0; i < arr.length; i += 7) {
        if (arr[i] >= 220) tailSizes.push(arr[i + 2]);
      }
    };
    collect(engine.initStroke(cfg, flick[0]));
    for (let i = 1; i < flick.length; i++) collect(engine.addRawPoints([flick[i]]));
    collect(engine.finishStroke(flick[flick.length - 1]));

    assert.ok(tailSizes.length >= 10, `expected dense tail dabs for general brush at stab=${stab}`);
    for (let i = 1; i < tailSizes.length; i++) {
      assert.ok(
        tailSizes[i] <= tailSizes[i - 1] + 0.05,
        `general brush tail must taper monotonically at stab=${stab}: ${tailSizes[i - 1].toFixed(2)} -> ${tailSizes[i].toFixed(2)}`
      );
    }
    const finalTip = tailSizes[tailSizes.length - 1];
    assert.ok(finalTip < 1.0, `14px general brush flick tip must taper below 1.0px at stab=${stab}, got ${finalTip.toFixed(2)}`);
  }

  // Constant-pressure lift must still keep full round tip
  const hold = new StrokeWorkerEngine();
  const holdCfg = {
    size: 14, minSize: 0, hardness: 1, flow: 1, spacing: 0.02,
    isEraser: false, opacity: 1, stabilizerLevel: 4, followSamples: true,
    scatter: 0, pressureCurve: 'linear' as const, brushType: 'brush' as const,
    colorMixing: 0, antiAlias: 'medium' as const, dynamics: { opacity: { pressure: false } },
  };
  let lastHold = 0;
  const track = (arr: Float32Array) => {
    for (let i = 0; i < arr.length; i += 7) lastHold = arr[i + 2];
  };
  track(hold.initStroke(holdCfg, { x: 100, y: 100, pressure: 0.6, time: 0 }));
  track(hold.addRawPoints([{ x: 160, y: 100, pressure: 0.6, time: 16 }, { x: 220, y: 100, pressure: 0.6, time: 32 }]));
  track(hold.finishStroke({ x: 220, y: 100, pressure: 0.6, time: 32 }));
  assert.ok(Math.abs(lastHold - 8.4) < 0.2, `constant-pressure general brush lift must stay ~8.4px, got ${lastHold.toFixed(2)}`);
});

test('high stabilizer (8-10) crisp inking pen (preset_csp_gpen) tapers flick tails to subpixel needle (< 0.6px)', () => {
  const runFlick = (points: Array<{ x: number; y: number; pressure: number; time: number }>, size: number, stab: number) => {
    const engine = new StrokeWorkerEngine();
    const cfg = {
      size,
      minSize: 0,
      hardness: 1,
      flow: 1,
      spacing: 0.02,
      isEraser: false,
      opacity: 1,
      stabilizerLevel: stab,
      followSamples: true,
      scatter: 0,
      pressureCurve: 'linear' as const,
      brushType: 'pen' as const,
      colorMixing: 0,
      antiAlias: 'medium' as const,
    };
    const allDabs: Array<{ x: number; size: number }> = [];
    const collect = (arr: Float32Array) => {
      for (let i = 0; i < arr.length; i += FLOATS_PER_DAB) {
        allDabs.push({ x: arr[i], size: arr[i + 2] });
      }
    };
    collect(engine.initStroke(cfg, points[0]));
    for (let i = 1; i < points.length; i++) collect(engine.addRawPoints([points[i]]));
    collect(engine.finishStroke(points[points.length - 1]));
    return allDabs;
  };

  // 1. fastFlick300: 0.75 -> 0.28 over 300px / 48ms
  const fastFlick300 = [0.75, 0.75, 0.70, 0.58, 0.44, 0.32, 0.28].map((pressure, i) => ({
    x: 100 + i * 50,
    y: 100,
    pressure,
    time: i * 8,
  }));
  // 2. highEndFlick: 0.85 -> 0.36 lifting above 0.35
  const highEndFlick = [0.85, 0.82, 0.72, 0.50, 0.36].map((pressure, i) => ({
    x: 100 + i * 45,
    y: 100,
    pressure,
    time: i * 6,
  }));
  // 3. jitterEndFlick: 0.65 -> 0.22 -> 0.236 (+0.016 micro hardware jitter)
  const jitterEndFlick = [0.65, 0.60, 0.50, 0.35, 0.22, 0.236].map((pressure, i) => ({
    x: 100 + i * 40,
    y: 100,
    pressure,
    time: i * 8,
  }));
  // 4. shortFlick30px: compact fast flick
  const shortFlick30px = [0.70, 0.60, 0.45, 0.30, 0.18].map((pressure, i) => ({
    x: 100 + i * 30,
    y: 100,
    pressure,
    time: i * 6,
  }));
  // 5. medTaper & longGradual
  const medTaper = Array.from({ length: 16 }, (_, i) => ({
    x: 100 + i * 16,
    y: 100,
    pressure: i < 8 ? 0.75 : Math.max(0.16, 0.75 - (i - 7) * 0.075),
    time: i * 8,
  }));
  const longGradual = Array.from({ length: 28 }, (_, i) => ({
    x: 100 + i * 14,
    y: 100,
    pressure: i < 14 ? 0.7 : Math.max(0.14, 0.7 - (i - 13) * 0.04),
    time: i * 8,
  }));

  const scenarios = [
    { name: 'fastFlick300', pts: fastFlick300 },
    { name: 'highEndFlick', pts: highEndFlick },
    { name: 'jitterEndFlick', pts: jitterEndFlick },
    { name: 'shortFlick30px', pts: shortFlick30px },
    { name: 'medTaper', pts: medTaper },
    { name: 'longGradual', pts: longGradual },
  ];

  for (const size of [14, 24]) {
    for (const stab of [8, 9, 10]) {
      for (const sc of scenarios) {
        const dabs = runFlick(sc.pts, size, stab);
        const lastX = sc.pts[sc.pts.length - 1].x;
        const tailStart = lastX - 45;
        const tailSizes = dabs.filter((d) => d.x >= tailStart).map((d) => d.size);
        const subpixelCount = tailSizes.filter((s) => s < 1.6).length;
        const finalTip = tailSizes[tailSizes.length - 1];

        assert.ok(
          tailSizes.length >= 10,
          `${sc.name} size=${size} stab=${stab} expected dense tail dabs, got ${tailSizes.length}`
        );
        for (let i = 1; i < tailSizes.length; i++) {
          assert.ok(
            tailSizes[i] <= tailSizes[i - 1] + 0.05,
            `${sc.name} size=${size} stab=${stab} tail rebound ${tailSizes[i - 1].toFixed(3)} -> ${tailSizes[i].toFixed(3)}`
          );
        }
        assert.ok(
          subpixelCount >= 10,
          `${sc.name} size=${size} stab=${stab} expected >=10 subpixel (<1.6px) dabs, got ${subpixelCount} (final=${finalTip.toFixed(3)})`
        );
        assert.ok(
          finalTip < 0.6,
          `${sc.name} size=${size} stab=${stab} expected final tip <0.6px, got ${finalTip.toFixed(3)}`
        );
      }
    }
  }
});

test('high stabilizer (8-10) preserves constant-pressure round tips, mouse 0.5 strokes, and drop-then-flat-drag holds', () => {
  const runCase = (points: Array<{ x: number; y: number; pressure: number; time: number }>, followSamples: boolean, stab: number) => {
    const engine = new StrokeWorkerEngine();
    const cfg = {
      size: 14,
      minSize: 0,
      hardness: 1,
      flow: 1,
      spacing: 0.02,
      isEraser: false,
      opacity: 1,
      stabilizerLevel: stab,
      followSamples,
      scatter: 0,
      pressureCurve: 'linear' as const,
      brushType: 'pen' as const,
      colorMixing: 0,
      antiAlias: 'medium' as const,
    };
    const sizes: number[] = [];
    const collect = (arr: Float32Array) => {
      for (let i = 0; i < arr.length; i += FLOATS_PER_DAB) sizes.push(arr[i + 2]);
    };
    collect(engine.initStroke(cfg, points[0]));
    for (let i = 1; i < points.length; i++) collect(engine.addRawPoints([points[i]]));
    collect(engine.finishStroke(points[points.length - 1]));
    return sizes;
  };

  for (const stab of [8, 9, 10]) {
    // Constant 0.42 pressure -> 14 * 0.42 = 5.88px round tip
    const const42 = Array.from({ length: 10 }, (_, i) => ({ x: 100 + i * 20, y: 100, pressure: 0.42, time: i * 8 }));
    const sizes42 = runCase(const42, true, stab);
    assert.ok(Math.abs(sizes42[sizes42.length - 1] - 5.88) < 0.2, `const 0.42 stab=${stab} got ${sizes42[sizes42.length - 1]}`);
    assert.equal(sizes42.filter((s) => s < 1.6).length, 0);

    // Mouse fixed 0.5 pressure -> 14 * 0.5 = 7.0px round tip
    const mouse50 = Array.from({ length: 10 }, (_, i) => ({ x: 100 + i * 20, y: 100, pressure: 0.5, time: i * 8 }));
    const sizes50 = runCase(mouse50, false, stab);
    assert.ok(Math.abs(sizes50[sizes50.length - 1] - 7.0) < 0.2, `mouse 0.5 stab=${stab} got ${sizes50[sizes50.length - 1]}`);
    assert.equal(sizes50.filter((s) => s < 1.6).length, 0);

    // Drop from 0.80 -> 0.24 then drag flat at 0.24 for 160px -> 14 * 0.24 = 3.36px round tip
    const dropThenFlat = [
      { x: 100, y: 100, pressure: 0.8, time: 0 },
      { x: 120, y: 100, pressure: 0.5, time: 8 },
      ...Array.from({ length: 12 }, (_, i) => ({ x: 140 + i * 16, y: 100, pressure: 0.24, time: 16 + i * 12 })),
    ];
    const sizesFlat = runCase(dropThenFlat, true, stab);
    assert.ok(
      Math.abs(sizesFlat[sizesFlat.length - 1] - 3.36) < 0.2,
      `drop-then-flat 0.24 stab=${stab} got ${sizesFlat[sizesFlat.length - 1]}`
    );
    assert.equal(sizesFlat.filter((s) => s < 1.6).length, 0);
  }
});

function mockDesktop(t: TestContext, isElectron: boolean) {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { atelierDesktop: { isElectron } } });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

const nonPenSampleRates = [
  { pointerType: 'mouse', label: '60 Hz', dt: 1000 / 60, batchSize: 1 },
  { pointerType: 'mouse', label: '125 Hz', dt: 8, batchSize: 1 },
  { pointerType: 'mouse', label: '500 Hz', dt: 2, batchSize: 1 },
  { pointerType: 'touch', label: '60 Hz', dt: 1000 / 60, batchSize: 1 },
  { pointerType: 'touch', label: '120 Hz', dt: 1000 / 120, batchSize: 1 },
  { pointerType: 'touch', label: 'coalesced 3 ms', dt: 3, batchSize: 5 },
] as const;

function replayWobble(rate: (typeof nonPenSampleRates)[number], level: number) {
  const { pipeline, stampedDabs, brushProps } = createPipelineFixture(level, 12);
  brushProps.spacing = 0.02;
  const duration = 1200;
  const centerY = 100;
  const amplitude = 8;
  const xAt = (elapsed: number) => 100 + elapsed * 0.6;
  const pointAt = (elapsed: number, type: string) => ({
    ...makePoint({
      pointerType: rate.pointerType,
      clientX: xAt(elapsed),
      clientY: centerY + amplitude * Math.sin(2 * Math.PI * elapsed / 100),
      timeStamp: 1000 + elapsed,
      buttons: type === 'pointerup' ? 0 : 1,
      pressure: type === 'pointerup' ? 0 : 0.5,
    }),
    type,
  }) as PointerEvent;

  pipeline.handlePointerDown(pointAt(0, 'pointerdown'));
  let maxLiveError = 0;
  const sampleCount = Math.round(duration / rate.dt);
  for (let i = 1; i <= sampleCount; i += rate.batchSize) {
    const batch = Array.from({ length: rate.batchSize }, (_, j) => pointAt((i + j) * rate.dt, 'pointermove'));
    const last = batch.at(-1)!;
    const event = rate.batchSize === 1 ? last : { ...last, isTrusted: true, getCoalescedEvents: () => batch };
    pipeline.handlePointerMove(event);
    pipeline.renderFrame();
    const tip = stampedDabs.at(-1)!;
    maxLiveError = Math.max(maxLiveError, Math.hypot(tip.x - last.clientX, tip.y - last.clientY));
  }

  const liveTipIndex = stampedDabs.length - 1;
  const lift = { ...pointAt(duration, 'pointerup'), timeStamp: 1000 + duration + rate.dt };
  pipeline.handlePointerUp(lift);
  const tail = stampedDabs.slice(liveTipIndex);
  const tip = tail.at(-1)!;
  const label = `${rate.pointerType} ${rate.label} L${level}`;
  assert.ok(Math.hypot(tip.x - lift.clientX, tip.y - lift.clientY) < 1, `${label} reaches lift point`);
  if (level > 0) assert.ok(tail.length > 1, `${label} settles on pointerup`);
  for (let i = 1; i < tail.length; i++) {
    assert.ok(tail[i].x <= lift.clientX + 0.001, `${label} settles without overshooting`);
    assert.ok(Math.hypot(tail[i].x - tail[i - 1].x, tail[i].y - tail[i - 1].y) < 1, `${label} has no tail gap`);
  }

  // Measure six full wobble cycles after the filter has warmed up, before pointerup changes the path.
  const steady = stampedDabs.filter(dab => dab.x >= xAt(300) && dab.x < xAt(900));
  const rms = Math.sqrt(steady.reduce((sum, dab) => sum + (dab.y - centerY) ** 2, 0) / steady.length);
  return { maxLiveError, wobbleRatio: rms / (amplitude / Math.SQRT2) };
}

for (const isElectron of [false, true]) {
  test(`mouse and touch stabilization across sample rates (${isElectron ? 'Electron' : 'browser'})`, (t) => {
    mockDesktop(t, isElectron);
    for (const rate of nonPenSampleRates) {
      const { maxLiveError } = replayWobble(rate, 0);
      assert.ok(maxLiveError < 1, `${rate.pointerType} ${rate.label} L0 follows the sample within one dab (${maxLiveError}px)`);
    }

    for (const { level, maxRatio, maxSpread } of [
      { level: 3, maxRatio: 0.65, maxSpread: 0.12 },
      { level: 6, maxRatio: 0.25, maxSpread: 0.04 },
      { level: 10, maxRatio: 0.15, maxSpread: 0.025 },
    ]) {
      const ratios = nonPenSampleRates.map(rate => {
        const { wobbleRatio } = replayWobble(rate, level);
        assert.ok(wobbleRatio < maxRatio, `${rate.pointerType} ${rate.label} L${level} wobble ratio ${wobbleRatio}`);
        return wobbleRatio;
      });
      assert.ok(Math.max(...ratios) - Math.min(...ratios) < maxSpread, `L${level} rates have comparable wobble ratios (${ratios.join(', ')})`);
    }
  });
}

test('Electron pen keeps low-latency samples and its existing prediction threshold', (t) => {
  mockDesktop(t, true);
  for (const [pointerType, level, expectedOverlay] of [
    ['mouse', 0, 'show'], ['mouse', 3, 'clear'],
    ['touch', 0, 'show'], ['touch', 3, 'clear'],
    ['pen', 3, 'show'], ['pen', 4, 'clear'],
  ] as const) {
    const { pipeline, stampedDabs, brushProps } = createPipelineFixture(level);
    Object.assign(brushProps, { brushType: 'pen', spacing: 0.02, minSize: 0 });
    const calls: string[] = [];
    pipeline.setPredictedOverlay({
      show: () => { calls.push('show'); },
      clear: () => { calls.push('clear'); },
    } as PredictedStrokeOverlay);
    const start = makePoint({ pointerType, pressure: 0.7 });
    const move = makePoint({ pointerType, clientX: 160, timeStamp: 1016, pressure: 0.7 });
    pipeline.handlePointerDown({ ...start, type: 'pointerdown' } as PointerEvent);
    pipeline.handlePointerMove({
      ...move,
      type: 'pointermove',
      getPredictedEvents: () => [{ clientX: 174, clientY: move.clientY, timeStamp: 1024 }],
    } as PointerEvent);
    const liveOverlay = calls.at(-1);
    pipeline.renderFrame();
    const liveLag = move.clientX - stampedDabs.at(-1)!.x;
    pipeline.handlePointerUp({ ...move, type: 'pointerup', buttons: 0, pressure: 0 } as PointerEvent);

    assert.equal(liveOverlay, expectedOverlay, `${pointerType} L${level} prediction`);
    if (pointerType === 'pen') assert.ok(liveLag >= 0 && liveLag < 10, `pen L${level} live lag ${liveLag}px`);
  }
});

for (const [name, extra] of [
  ['a start taper', { strokeTaper: { enabled: true, taperStartPx: 120, taperEndPx: 60, taperMinSizeRatio: 0, taperOpacity: false } }],
  ['no taper', {}],
  ['size by speed', { dynamics: { size: { velocity: true, min: 0.05 } } }],
] as const) {
  test(`a held line keeps the width it was drawn with (${name})`, async () => {
    const { pipeline, stampedDabs, brushProps } = createPipelineFixture(0);
    Object.assign(brushProps, { brushType: 'pen', size: 40, minSize: 4, spacing: 0.05, ...extra });
    const at = (i: number) => makePoint({ clientX: 100 + i * 10, clientY: 100, timeStamp: 1000 + i * 8, pressure: 0.6 });
    pipeline.handlePointerDown({ ...at(0), type: 'pointerdown' } as PointerEvent);
    for (let i = 1; i <= 60; i++) {
      pipeline.handlePointerMove({ ...at(i), type: 'pointermove' } as PointerEvent);
      pipeline.renderFrame();
    }
    const middle = stampedDabs.filter((d) => d.x > 300 && d.x < 600).map((d) => d.size).sort((a, b) => a - b);
    const drawn = middle[middle.length >> 1];
    await new Promise((r) => setTimeout(r, 900));
    assert.ok(pipeline.getIsAdjustingQuickShape(), 'the held line snapped');
    const snapped = stampedDabs.at(-1)!.size;
    pipeline.handlePointerUp({ ...at(60), type: 'pointerup', buttons: 0, pressure: 0 } as PointerEvent);
    pipeline.destroy();
    assert.ok(snapped > drawn * 0.8 && snapped < drawn * 1.25, `drawn ${drawn.toFixed(1)} px, snapped ${snapped.toFixed(1)} px`);
  });
}

test('a finger line reaches the lift when the last move came early, also on a zoomed-out canvas', (t) => {
  mockDesktop(t, false);
  for (const [zoom, gap, reaches] of [[0.15, 25, true], [0.15, 60, true], [1, 60, true], [1, 200, false]] as const) {
    const { pipeline, stampedDabs } = createPipelineFixture(4, 14, zoom);
    const at = (type: string, clientX: number, time: number) => ({
      ...makePoint({ pointerType: 'touch', clientX, clientY: 100, timeStamp: time, pressure: 0.5 }), type,
    }) as PointerEvent;
    pipeline.handlePointerDown(at('pointerdown', 100, 1000));
    for (let i = 1; i <= 20; i++) pipeline.handlePointerMove(at('pointermove', 100 + i * 8, 1000 + i * 16));
    pipeline.renderFrame();
    pipeline.handlePointerUp({ ...at('pointerup', 260 + gap, 1336), buttons: 0 } as PointerEvent);
    const end = Math.max(...stampedDabs.map((dab) => dab.x)) * zoom;
    const from = stampedDabs[0].x * zoom - 100;
    assert.ok(Math.abs(end - from - (260 + (reaches ? gap : 0))) < 3, `zoom ${zoom}, gap ${gap}: the line ends at ${end - from}`);
  }
});
