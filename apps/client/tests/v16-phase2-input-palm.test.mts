import test from 'node:test';
import assert from 'node:assert/strict';
import { Texture } from 'pixi.js';
import { TabletStroke, type TabletPoint } from '../src/engine/tabletInput.ts';
import { StrokePipeline } from '../src/engine/StrokePipeline.ts';
import { FLOATS_PER_DAB } from '../src/workers/stroke.worker.ts';
import {
  filterPredictedSamples,
  MAX_PREDICTED_POINTS,
  PREDICTED_STROKE_KEY,
  PredictedStrokeOverlay,
  predictedDabPositions,
  readPredictedEvents,
  resetPredictedStrokeCache,
  getPredictedStrokeEnabled,
  setPredictedStrokeEnabled,
} from '../src/engine/predictedStroke.ts';
import {
  DEFAULT_TOUCH_GESTURE_SETTINGS,
  normalizeTouchGestureSettings,
  PALM_LARGE_CONTACT_PX,
  PALM_STYLUS_WINDOW_MS,
  SmartPalmRejector,
} from '../src/engine/touchGestures.ts';

function installLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  return store;
}

function point(overrides: Partial<TabletPoint> & Record<string, unknown> = {}): TabletPoint {
  return {
    pointerId: 7,
    pointerType: 'touch',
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
  } as TabletPoint;
}

// ---------------------------------------------------------------- Coalesced (tabletInput high-rate path)

test('coalesced: touch moves keep every getCoalescedEvents() sample between frames', () => {
  const stroke = new TabletStroke(point(), undefined, undefined, [], true);
  try {
    const batch = [1, 2, 3, 4].map((i) => point({ clientX: 100 + i * 3, timeStamp: 1000 + i * 4, pressure: 0.4 + i * 0.05 }));
    const motion = stroke.contactPoints({ ...batch[3], type: 'pointermove', isTrusted: true, getCoalescedEvents: () => batch } as any);
    assert.equal(motion.lifted, false);
    assert.equal(motion.runs.length, 1);
    assert.deepEqual(motion.runs[0].map((p) => p.clientX), [103, 106, 109, 112], 'all 4 inter-frame samples (120 Hz) kept');
  } finally {
    stroke.finish();
  }
});

test('coalesced: pen hover samples inside a batch are dropped; a lift stops at the first hover sample', () => {
  const down = point({ pointerType: 'pen', pointerId: 3 });
  const stroke = new TabletStroke(down, undefined, undefined, [], false);
  try {
    const contact = (x: number) => point({ pointerType: 'pen', pointerId: 3, clientX: x, buttons: 1 });
    const hover = (x: number) => point({ pointerType: 'pen', pointerId: 3, clientX: x, buttons: 0, pressure: 0 });
    const moving = stroke.contactPoints({ ...contact(130), type: 'pointermove', isTrusted: true,
      getCoalescedEvents: () => [contact(110), hover(115), contact(120), contact(130)] } as any);
    assert.deepEqual(moving.runs.flat().map((p) => p.clientX), [110, 120, 130]);
    const lifted = stroke.contactPoints({ ...hover(160), type: 'pointerup', isTrusted: true,
      getCoalescedEvents: () => [contact(140), hover(150), contact(155)] } as any);
    assert.equal(lifted.lifted, true);
    assert.deepEqual(lifted.runs.flat().map((p) => p.clientX), [140]);
  } finally {
    stroke.finish();
  }
});

test('coalesced: browsers without getCoalescedEvents still deliver the dispatched sample', () => {
  const stroke = new TabletStroke(point(), undefined, undefined, [], true);
  try {
    const motion = stroke.contactPoints({ ...point({ clientX: 150 }), type: 'pointermove', isTrusted: true } as any);
    assert.deepEqual(motion.runs.flat().map((p) => p.clientX), [150]);
  } finally {
    stroke.finish();
  }
});

// ---------------------------------------------------------------- Predicted filter

test('predicted: at most two finite, non-stale, non-overshooting samples are kept', () => {
  const last = { clientX: 100, clientY: 100, timeStamp: 1000 };
  const predicted = [
    { clientX: 104, clientY: 100, timeStamp: 1008 },
    { clientX: 108, clientY: 100, timeStamp: 1016 },
    { clientX: 112, clientY: 100, timeStamp: 1024 },
  ];
  assert.equal(MAX_PREDICTED_POINTS, 2);
  assert.deepEqual(filterPredictedSamples(last, predicted).map((p) => p.clientX), [104, 108]);
  assert.deepEqual(filterPredictedSamples(last, predicted, { max: 1 }).map((p) => p.clientX), [104]);
  assert.deepEqual(filterPredictedSamples(last, [{ clientX: Number.NaN, clientY: 0 }, predicted[1]]).map((p) => p.clientX), [108]);
  assert.deepEqual(filterPredictedSamples(last, [{ clientX: 102, clientY: 100, timeStamp: 990 }, predicted[0]]).map((p) => p.clientX), [104], 'stale dropped');
  assert.deepEqual(filterPredictedSamples(last, [{ clientX: 100.2, clientY: 100 }, predicted[0]]).map((p) => p.clientX), [104], 'duplicate dropped');
  assert.deepEqual(filterPredictedSamples(last, [{ clientX: 400, clientY: 100 }, predicted[0]]), [], 'overshoot stops the prediction');
  assert.deepEqual(filterPredictedSamples(null, predicted), []);
  assert.deepEqual(filterPredictedSamples(last, []), []);
});

test('predicted: readPredictedEvents is safe on browsers without or with a throwing API', () => {
  assert.deepEqual(readPredictedEvents({}), []);
  assert.deepEqual(readPredictedEvents(null), []);
  assert.deepEqual(readPredictedEvents({ getPredictedEvents: () => { throw new Error('nope'); } }), []);
  assert.equal(readPredictedEvents({ getPredictedEvents: () => [{ clientX: 1, clientY: 2 }] }).length, 1);
});

test('predicted: setting persists locally and defaults to on', () => {
  const store = installLocalStorage();
  resetPredictedStrokeCache();
  assert.equal(getPredictedStrokeEnabled(), true);
  setPredictedStrokeEnabled(false);
  assert.equal(store.get(PREDICTED_STROKE_KEY), '0');
  resetPredictedStrokeCache();
  assert.equal(getPredictedStrokeEnabled(), false);
  setPredictedStrokeEnabled(true);
  assert.equal(store.get(PREDICTED_STROKE_KEY), '1');
});

test('predicted overlay: drawn on its own container and cleared on the following frame unless replaced', () => {
  const frames: Array<() => void> = [];
  let renders = 0;
  const overlay = new PredictedStrokeOverlay(() => Texture.EMPTY, () => { renders++; }, (cb) => frames.push(cb));
  assert.equal(overlay.container.label, 'predictedStrokeContainer');
  overlay.show({ x: 0, y: 0 }, [{ x: 8, y: 0 }, { x: 16, y: 0 }], { color: '#ff0000', size: 8, opacity: 1 });
  assert.equal(overlay.isVisible, true);
  assert.equal(overlay.dabCount, predictedDabPositions({ x: 0, y: 0 }, [{ x: 8, y: 0 }, { x: 16, y: 0 }], 8).length);
  assert.ok(renders > 0);
  // Frame N (same frame as the pointer event): still visible so it gets painted.
  frames.shift()!();
  assert.equal(overlay.isVisible, true);
  // A newer prediction arrives before frame N+1: renews the single pending timer without clearing.
  overlay.show({ x: 16, y: 0 }, [{ x: 24, y: 0 }], { color: '#ff0000', size: 8, opacity: 1 });
  assert.equal(frames.length, 1, 'renewed prediction reuses the single scheduled frame');
  frames.shift()!(); // tick 1 of renewed prediction -> still visible
  assert.equal(overlay.isVisible, true, 'newer prediction survives the first frame');
  frames.shift()!(); // tick 2 of renewed prediction -> clears
  assert.equal(overlay.isVisible, false);
  assert.equal(frames.length, 0);
  overlay.destroy();
});

test('predicted overlay: dab spacing follows a quarter of the dab size and is capped', () => {
  const positions = predictedDabPositions({ x: 0, y: 0 }, [{ x: 20, y: 0 }], 8);
  assert.equal(positions.length, 10);
  assert.deepEqual(positions.at(-1), { x: 20, y: 0 });
  assert.equal(predictedDabPositions({ x: 0, y: 0 }, [{ x: 10_000, y: 0 }], 1).length, 48);
});

// ---------------------------------------------------------------- StrokePipeline integration

function createPipeline(stabilizerLevel = 0) {
  const stampedDabs: number[] = [];
  const previewDabs: unknown[] = [];
  const brushProps: Record<string, unknown> = {
    color: '#123456', size: 20, minSize: 1, opacity: 0.8, flow: 1, hardness: 0.9, spacing: 0.1,
    stabilizerLevel, isEraser: false, customBrushUrl: null, pressureCurve: 'linear', brushType: 'normal',
    antiAlias: 'Crisp', snapToRuler: false,
  };
  const brushRenderer = {
    getProperties: () => brushProps,
    setMixerTileReader: () => {},
    resetStrokeState: () => {},
    canBatchStrokeDabs: () => true,
    needsWholeLayer: () => false,
    stampDabs: (_t: unknown, dabs: Float32Array, count: number) => {
      for (let i = 0; i < count; i++) stampedDabs.push(dabs[i * FLOATS_PER_DAB]);
    },
  };
  const layerManager = {
    markInteractive: () => {},
    getLayerItem: (id: string) => (id === 'layer-1' ? { model: { id, alphaLocked: false } } : null),
    drawTarget: () => ({}),
    readStrokeInk: () => Promise.resolve([]),
    releaseStrokeInk: () => {},
    readTileSync: () => null,
  };
  const viewport = { screenToCanvas: (x: number, y: number) => ({ x: x / 2, y: y / 2 }), getState: () => ({ zoom: 2 }) };
  const pipeline = new StrokePipeline(brushRenderer as any, layerManager as any, viewport as any, {
    onEmitPreviewDabs: (dabs) => previewDabs.push(dabs),
  });
  pipeline.setActiveLayer('layer-1');
  const calls: Array<{ kind: 'show' | 'clear'; from?: { x: number; y: number }; points?: Array<{ x: number; y: number }>; size?: number }> = [];
  pipeline.setPredictedOverlay({
    show: (from: { x: number; y: number }, points: Array<{ x: number; y: number }>, style: { size: number }) =>
      calls.push({ kind: 'show', from, points, size: style.size }),
    clear: () => calls.push({ kind: 'clear' }),
  } as any);
  return { pipeline, brushProps, stampedDabs, previewDabs, calls };
}

function strokeWith(pipeline: StrokePipeline, predicted: Array<{ clientX: number; clientY: number }>) {
  const pen = (x: number, t: number, extra: Record<string, unknown> = {}) =>
    ({ ...point({ pointerType: 'pen', pointerId: 9, clientX: x, clientY: 100, timeStamp: t, pressure: 0.6 }), ...extra }) as any;
  pipeline.handlePointerDown({ ...pen(100, 1000), type: 'pointerdown' });
  pipeline.handlePointerMove({ ...pen(140, 1016), type: 'pointermove', getPredictedEvents: () => predicted.map((p, i) => ({ ...p, timeStamp: 1024 + i * 8 })) });
  pipeline.renderFrame();
  pipeline.handlePointerUp({ ...pen(140, 1032), type: 'pointerup', buttons: 0, pressure: 0 });
}

test('pipeline: predictions are shown in canvas space and never stamped into tiles or preview packets', (t) => {
  // Previews are sent by the clock: on a busy computer the same dabs would arrive in a different number of packets
  const now = performance.now();
  t.mock.method(performance, 'now', () => now);
  installLocalStorage();
  resetPredictedStrokeCache();
  const withPrediction = createPipeline(0);
  strokeWith(withPrediction.pipeline, [{ clientX: 150, clientY: 100 }, { clientX: 160, clientY: 100 }, { clientX: 170, clientY: 100 }]);
  const shown = withPrediction.calls.find((c) => c.kind === 'show');
  assert.ok(shown, 'overlay.show called');
  assert.deepEqual(shown!.from, { x: 70, y: 50 }, 'starts at the last real sample (canvas coordinates)');
  assert.deepEqual(shown!.points, [{ x: 75, y: 50 }, { x: 80, y: 50 }], 'first two predicted samples only');
  assert.ok((shown!.size ?? 0) > 0);
  assert.equal(withPrediction.calls.at(-1)!.kind, 'clear', 'cleared when the stroke ends');

  const withoutPrediction = createPipeline(0);
  strokeWith(withoutPrediction.pipeline, []);
  assert.deepEqual(withPrediction.stampedDabs, withoutPrediction.stampedDabs, 'identical tile dabs with and without prediction');
  assert.equal(JSON.stringify(withPrediction.previewDabs), JSON.stringify(withoutPrediction.previewDabs), 'identical multiplayer preview packets');
});

test('pipeline: eraser, strong stabilizer and the disabled setting skip prediction', () => {
  installLocalStorage();
  resetPredictedStrokeCache();
  const predicted = [{ clientX: 150, clientY: 100 }];
  const strong = createPipeline(5);
  strokeWith(strong.pipeline, predicted);
  assert.equal(strong.calls.some((c) => c.kind === 'show'), false, 'stabilizer 5 skips prediction');
  const eraser = createPipeline(0);
  eraser.brushProps.isEraser = true;
  strokeWith(eraser.pipeline, predicted);
  assert.equal(eraser.calls.some((c) => c.kind === 'show'), false, 'eraser skips prediction');
  setPredictedStrokeEnabled(false);
  const disabled = createPipeline(0);
  strokeWith(disabled.pipeline, predicted);
  assert.equal(disabled.calls.some((c) => c.kind === 'show'), false, 'setting off skips prediction');
  setPredictedStrokeEnabled(true);
});

// ---------------------------------------------------------------- Smart palm rejection + migration

test('palm rejection: smart mode ignores single fingers within 650 ms of stylus hover / contact', () => {
  const r = new SmartPalmRejector();
  const finger = (t: number, size = 20) => ({ pointerType: 'touch', timeStamp: t, width: size, height: size });
  assert.equal(r.decide(finger(0), 'smart'), 'allow', 'no stylus yet: fingers paint');
  r.noteStylus({ timeStamp: 1000 }, 'hover');
  assert.equal(r.decide(finger(1000 + PALM_STYLUS_WINDOW_MS), 'smart'), 'stylus-recent');
  assert.equal(r.decide(finger(1000 + PALM_STYLUS_WINDOW_MS + 1), 'smart'), 'allow', 'window ends after 650 ms');
  r.noteStylus({ timeStamp: 3000 }, 'down');
  assert.equal(r.decide(finger(4500), 'smart'), 'stylus-recent', 'pen resting on the glass blocks fingers');
  assert.equal(r.decide(finger(5200), 'smart'), 'allow', 'a lost pen-up stops counting after 2 s');
  r.noteStylus({ timeStamp: 6000 }, 'up');
  assert.equal(r.decide(finger(6700), 'smart'), 'allow');
  assert.equal(r.decide({ pointerType: 'pen', timeStamp: 6001 }, 'smart'), 'allow', 'pens are never rejected');
  assert.equal(r.decide({ pointerType: 'mouse', timeStamp: 6001 }, 'stylus-only'), 'allow');
});

test('palm rejection: large contacts are palms only after a stylus was used; modes off / stylus-only', () => {
  const r = new SmartPalmRejector();
  const palm = { pointerType: 'touch', timeStamp: 10_000, width: PALM_LARGE_CONTACT_PX + 1, height: 12 };
  assert.equal(r.isPalm(palm, 'smart'), false, 'finger-only painters keep wide fingers');
  assert.equal(r.decide(palm, 'smart'), 'allow');
  r.noteStylus({ timeStamp: 1000 }, 'move');
  assert.equal(r.isPalm(palm, 'smart'), true);
  assert.equal(r.decide(palm, 'smart'), 'large-contact');
  assert.equal(r.isPalm({ ...palm, width: PALM_LARGE_CONTACT_PX, height: PALM_LARGE_CONTACT_PX }, 'smart'), false, '38 px is not large');
  assert.equal(r.isPalm(palm, 'off'), false);
  assert.equal(r.decide(palm, 'off'), 'allow');
  assert.equal(r.decide({ pointerType: 'touch', timeStamp: 99_999, width: 5, height: 5 }, 'stylus-only'), 'stylus-only');
  assert.deepEqual({ ...r.stats }, { stylusRecent: 0, largeContact: 2, stylusOnly: 1 });
  r.reset();
  assert.equal(r.hasSeenStylus, false);
});

test('palm rejection: legacy stylus-only setting migrates without changing behaviour', () => {
  assert.equal(DEFAULT_TOUCH_GESTURE_SETTINGS.palmRejectionMode, 'smart');
  const legacy = normalizeTouchGestureSettings({ singleFingerMode: 'ignore', longPressDelayMs: 600 } as any);
  assert.equal(legacy.palmRejectionMode, 'stylus-only');
  assert.equal(legacy.singleFingerMode, 'draw');
  assert.equal(legacy.longPressDelayMs, 600);
  assert.equal(normalizeTouchGestureSettings({ singleFingerMode: 'pan' }).palmRejectionMode, 'smart', 'pre-v1.6 data without the field');
  assert.equal(normalizeTouchGestureSettings({ palmRejectionMode: 'off' }).palmRejectionMode, 'off');
  assert.equal(normalizeTouchGestureSettings({ palmRejectionMode: 'bogus' as any }).palmRejectionMode, 'smart');
  const again = normalizeTouchGestureSettings(legacy);
  assert.deepEqual(again, legacy, 'migration is idempotent');
});
