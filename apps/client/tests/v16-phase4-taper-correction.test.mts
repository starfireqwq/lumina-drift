import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STROKE_TAPER,
  MAX_POST_CORRECTION,
  STROKE_TAPER_MAX_PX,
  applyPostCorrection,
  clampPostCorrection,
  evaluateStrokeTaper,
  isStrokeTaperActive,
  normalizeStrokeTaper,
  resampleStrokeByArcLength,
  resolveStrokeFinishing,
  taperEase,
  type StrokeTaperConfig,
} from '@atelier/shared';
import { StrokePipeline, type StrokeCommitData } from '../src/engine/StrokePipeline.ts';
import { FLOATS_PER_DAB, StrokeWorkerEngine, type RawPoint, type WorkerBrushConfig } from '../src/workers/stroke.worker.ts';
import { BRUSH_TOOL_DEFAULTS, eraserStrokeProperties } from '../src/engine/brushToolSettings.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const close = (actual: number, expected: number, eps = 1e-6, msg = '') =>
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} ${actual} ≈ ${expected}`);

const taper = (patch: Partial<StrokeTaperConfig> = {}): StrokeTaperConfig =>
  normalizeStrokeTaper({ ...DEFAULT_STROKE_TAPER, enabled: true, ...patch });

test('taper curve: grows from the tip size to full over the start length, shrinks over the end length', () => {
  const cfg = taper({ taperStartPx: 40, taperEndPx: 60, taperMinSizeRatio: 0.1 });
  close(evaluateStrokeTaper(0, null, cfg), 0.1, 1e-9, 'tip at the start');
  close(evaluateStrokeTaper(40, null, cfg), 1, 1e-9, 'full size after the start length');
  close(evaluateStrokeTaper(500, null, cfg), 1, 1e-9, 'end unknown while drawing: start only');
  let previous = 0;
  for (let d = 0; d <= 40; d += 2) {
    const k = evaluateStrokeTaper(d, null, cfg);
    assert.ok(k >= previous - 1e-12, `monotonic start at ${d}px`);
    previous = k;
  }
  close(evaluateStrokeTaper(200, 0, cfg), 0.1, 1e-9, 'tip at the end');
  close(evaluateStrokeTaper(200, 60, cfg), 1, 1e-9, 'full size before the end length');
  close(evaluateStrokeTaper(200, 30, cfg), 0.1 + 0.9 * taperEase(0.5), 1e-9, 'half way into the end taper');
  // Ease-out: a cone at the tip (slope > 0) joining the full width without a kink (slope 0)
  assert.ok(taperEase(0.01) > 0.019 && taperEase(0.01) < 0.021);
  close(taperEase(1) - taperEase(0.999), 0, 1e-5);
  // A stroke shorter than both tapers never bulges: the smaller factor wins
  const shortStroke = 30;
  for (let d = 0; d <= shortStroke; d += 1) {
    const k = evaluateStrokeTaper(d, shortStroke - d, cfg);
    assert.ok(k <= evaluateStrokeTaper(d, null, cfg) + 1e-12 && k <= evaluateStrokeTaper(9999, shortStroke - d, cfg) + 1e-12);
  }
  // Off = untouched, whatever the lengths
  assert.equal(evaluateStrokeTaper(0, 0, { ...cfg, enabled: false }), 1);
  // Normalising clamps and drops junk
  const n = normalizeStrokeTaper({ enabled: true, taperStartPx: 9999, taperEndPx: -5, taperMinSizeRatio: 3, taperOpacity: 1 as unknown as boolean });
  assert.deepEqual(n, { enabled: true, taperStartPx: STROKE_TAPER_MAX_PX, taperEndPx: 0, taperMinSizeRatio: 1, taperOpacity: false });
  assert.equal(normalizeStrokeTaper(null).enabled, false, 'off by default');
  assert.equal(isStrokeTaperActive({ ...cfg, taperStartPx: 0, taperEndPx: 0 }), false);
  assert.equal(isStrokeTaperActive(cfg), true);
});

const engineConfig = (patch: Partial<WorkerBrushConfig> = {}): WorkerBrushConfig => ({
  size: 20, minSize: 20, hardness: 0.9, flow: 1, spacing: 0.1, isEraser: false, opacity: 1,
  stabilizerLevel: 0, followSamples: true, scatter: 0, pressureCurve: 'linear', antiAlias: 'medium', brushType: 'brush',
  ...patch,
});

type Dab = { x: number; y: number; size: number; alpha: number };
const readDabs = (arrays: Float32Array[]): Dab[] => arrays.flatMap((a) => Array.from({ length: a.length / FLOATS_PER_DAB }, (_, i) => ({
  x: a[i * FLOATS_PER_DAB], y: a[i * FLOATS_PER_DAB + 1], size: a[i * FLOATS_PER_DAB + 2], alpha: a[i * FLOATS_PER_DAB + 4],
})));
const line = (from: number, to: number, step: number, y = 100): RawPoint[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ x: from + i * step, y, pressure: 1, time: 1000 + i * 8 }));

const runEngine = (config: WorkerBrushConfig, points: RawPoint[]) => {
  const engine = new StrokeWorkerEngine();
  const out = [engine.initStroke(config, points[0]), engine.addRawPoints(points.slice(1, -1)), engine.finishStroke(points.at(-1))];
  return { dabs: readDabs(out), length: engine.getPathLength() };
};

test('stroke engine: the live start taper grows from the tip, spacing follows the smaller tip (no beads)', () => {
  const cfg = engineConfig({ taper: taper({ taperStartPx: 40, taperEndPx: 0, taperMinSizeRatio: 0.1 }) });
  const { dabs } = runEngine(cfg, line(0, 200, 4));
  close(dabs[0].size, 2, 1e-6, 'first dab at 10 % of 20 px');
  const full = dabs.filter((d) => d.x >= 41);
  assert.ok(full.length > 10 && full.every((d) => Math.abs(d.size - 20) < 1e-4), 'full size after 40 px');
  const start = dabs.filter((d) => d.x <= 40);
  for (let i = 1; i < start.length; i++) assert.ok(start[i].size >= start[i - 1].size - 1e-6, 'tip grows monotonically');
  for (let i = 1; i < dabs.length; i++) {
    const gap = Math.hypot(dabs[i].x - dabs[i - 1].x, dabs[i].y - dabs[i - 1].y);
    const allowed = Math.max(0.8, dabs[i - 1].size * 0.1, Math.max(0.25, dabs[i - 1].size * 0.2)) + 1e-6;
    assert.ok(gap <= allowed, `dab ${i}: gap ${gap.toFixed(3)} ≤ ${allowed.toFixed(3)} (spacing follows the tapered tip)`);
  }
  // Untapered: same path, first dab full size
  assert.ok(Math.abs(runEngine(engineConfig(), line(0, 200, 4)).dabs[0].size - 20) < 1e-6);
});

test('stroke engine: with the measured path length the end shrinks to the tip too', () => {
  const points = line(0, 300, 5);
  const measured = runEngine(engineConfig(), points).length;
  close(measured, 300, 0.5, 'path length of a 300 px line');
  const cfg = engineConfig({ taper: { ...taper({ taperStartPx: 50, taperEndPx: 80, taperMinSizeRatio: 0.05, taperOpacity: true }), totalLength: measured } });
  const { dabs } = runEngine(cfg, points);
  const last = dabs.at(-1)!;
  assert.ok(last.size < 20 * 0.1, `last dab ${last.size.toFixed(3)} px is a needle tip`);
  assert.ok(last.alpha < dabs[Math.floor(dabs.length / 2)].alpha, 'opacity fades with the size when asked');
  const middle = dabs.filter((d) => d.x > 60 && d.x < 210);
  assert.ok(middle.every((d) => Math.abs(d.size - 20) < 1e-4), 'full size between the two tapers');
  const end = dabs.filter((d) => d.x >= 220);
  for (let i = 1; i < end.length; i++) assert.ok(end[i].size <= end[i - 1].size + 1e-6, 'tail shrinks monotonically');
});

/** Deterministic jitter: a pen line with hand wobble */
const wobblyLine = (n = 160, amplitude = 3) => Array.from({ length: n }, (_, i) => ({
  x: i * 2.5,
  y: 100 + amplitude * Math.sin(i * 1.7) + amplitude * 0.6 * Math.sin(i * 4.3 + 1),
  pressure: 0.6 + 0.2 * Math.sin(i * 0.9),
  time: 1000 + i * 8,
}));
const maxDeviation = (pts: Array<{ y: number }>) => Math.max(...pts.map((p) => Math.abs(p.y - 100)));

test('post-correction: coordinates converge toward the smooth path, ends stay put, straight lines are kept', () => {
  const raw = wobblyLine();
  const inner = (pts: Array<{ x: number; y: number }>) => pts.filter((p) => p.x > 40 && p.x < raw.at(-1)!.x - 40);
  const devs = [0, 2, 5, 10].map((level) => maxDeviation(inner(applyPostCorrection(raw, level))));
  for (let i = 1; i < devs.length; i++) assert.ok(devs[i] < devs[i - 1], `level steps reduce wobble: ${devs.map((d) => d.toFixed(3)).join(' > ')}`);
  assert.ok(devs[3] < devs[0] * 0.15, 'level 10 removes most of the wobble');
  // Repeating the correction converges: each pass moves the points less than the one before
  let current = applyPostCorrection(raw, 6);
  let lastMove = Infinity;
  for (let pass = 0; pass < 4; pass++) {
    const next = applyPostCorrection(current, 6);
    const n = Math.min(next.length, current.length);
    let move = 0;
    for (let i = 0; i < n; i++) move = Math.max(move, Math.hypot(next[i].x - current[i].x, next[i].y - current[i].y));
    assert.ok(move < lastMove, `pass ${pass}: move ${move.toFixed(4)} < ${lastMove.toFixed(4)}`);
    lastMove = move;
    current = next;
  }
  // Ends exactly where the pen went down and lifted
  const corrected = applyPostCorrection(raw, MAX_POST_CORRECTION);
  assert.deepEqual([corrected[0].x, corrected[0].y], [raw[0].x, raw[0].y]);
  assert.deepEqual([corrected.at(-1)!.x, corrected.at(-1)!.y], [raw.at(-1)!.x, raw.at(-1)!.y]);
  // An evenly drawn diagonal comes back on itself (unevenly sampled input included)
  const diagonal = [0, 3, 4, 10, 11, 25, 40, 41, 60].map((t, i) => ({ x: t * 2, y: t, pressure: 0.5, time: i }));
  for (const p of applyPostCorrection(diagonal, 8)) close(p.y, p.x / 2, 1e-6, 'on the line');
  // Level 0 / junk = untouched copy
  assert.deepEqual(applyPostCorrection(raw, 0), raw);
  assert.notEqual(applyPostCorrection(raw, 0), raw);
  assert.equal(clampPostCorrection(42), MAX_POST_CORRECTION);
  assert.equal(clampPostCorrection(-1), 0);
  assert.equal(clampPostCorrection(Number.NaN), 0);
  // Arc-length resampling keeps the extra fields interpolated
  const resampled = resampleStrokeByArcLength([{ x: 0, y: 0, pressure: 0, time: 0 }, { x: 10, y: 0, pressure: 1, time: 10 }], 2.5);
  assert.deepEqual(resampled.map((p) => [p.x, p.pressure, p.time]), [[0, 0, 0], [2.5, 0.25, 2.5], [5, 0.5, 5], [7.5, 0.75, 7.5], [10, 1, 10]]);
});

test('one switch turns taper and post-correction on or off together; ruler snapping skips the correction', () => {
  assert.deepEqual(resolveStrokeFinishing(undefined, 5), { taperEndPx: 0, postCorrection: 0, redraw: false });
  assert.deepEqual(resolveStrokeFinishing({ enabled: false, taperEndPx: 40 }, 5), { taperEndPx: 0, postCorrection: 0, redraw: false });
  assert.deepEqual(resolveStrokeFinishing({ enabled: true, taperEndPx: 0 }, 0), { taperEndPx: 0, postCorrection: 0, redraw: false });
  assert.deepEqual(resolveStrokeFinishing({ enabled: true, taperEndPx: 0 }, 3), { taperEndPx: 0, postCorrection: 3, redraw: true });
  assert.deepEqual(resolveStrokeFinishing({ enabled: true, taperEndPx: 40 }, 3, { allowPostCorrection: false }),
    { taperEndPx: 40, postCorrection: 0, redraw: true });
});

function pipelineFixture(patch: Record<string, unknown> = {}) {
  const stamps: Array<{ phase: number; dabs: Dab[] }> = [];
  const commits: StrokeCommitData[] = [];
  const previewPoints: number[] = [];
  let phase = 0;
  const reverts: string[] = [];
  const props = {
    color: '#111111', size: 16, minSize: 16, opacity: 1, flow: 1, hardness: 0.9, spacing: 0.1, stabilizerLevel: 0,
    isEraser: false, customBrushUrl: null, pressureCurve: 'linear' as const, brushType: 'brush' as const,
    antiAlias: 'medium' as const, snapToRuler: false, scatter: 0,
    strokeTaper: { ...DEFAULT_STROKE_TAPER, enabled: true, taperStartPx: 20, taperEndPx: 30, taperMinSizeRatio: 0.05 },
    postCorrection: 6,
    ...patch,
  };
  const brushRenderer = {
    getProperties: () => props,
    setMixerTileReader: () => {},
    resetStrokeState: () => {},
    canBatchStrokeDabs: () => true,
    needsWholeLayer: () => false,
    stampDabs: (_t: unknown, dabs: Float32Array, count: number) => {
      stamps.push({ phase, dabs: readDabs([dabs.subarray(0, count * FLOATS_PER_DAB)]) });
    },
  };
  const layerManager = {
    markInteractive: () => {},
    getLayerItem: (id: string) => (id === 'layer-1' ? { model: { id, alphaLocked: false } } : null),
    drawTarget: () => ({}),
    readStrokeInk: () => Promise.resolve([]),
    releaseStrokeInk: () => {},
    readTileSync: () => null,
    editedSparseTiles: () => [{ col: 0, row: 0 }, { col: 1, row: 0 }],
    revertToPingPong: (id: string) => {
      reverts.push(id);
      phase++;
    },
  };
  const viewport = { screenToCanvas: (x: number, y: number) => ({ x, y }), getState: () => ({ zoom: 1 }) };
  const pipeline = new StrokePipeline(brushRenderer as never, layerManager as never, viewport as never, {
    onCommitStroke: (data) => commits.push(data),
    onEmitPreviewDabs: (dabs) => previewPoints.push(...dabs.map(() => phase)),
  });
  pipeline.setActiveLayer('layer-1');
  return { pipeline, stamps, commits, reverts, previewPoints, props };
}

const mouse = (x: number, y: number, t: number, type: string, buttons = 1) =>
  ({ pointerId: 7, pointerType: 'mouse', clientX: x, clientY: y, timeStamp: t, pressure: buttons ? 0.5 : 0, buttons, button: 0,
    tiltX: 0, tiltY: 0, twist: 0, type, shiftKey: false } as unknown as PointerEvent);

const drawWobbly = (pipeline: StrokePipeline) => {
  const pts = wobblyLine(120, 4);
  pipeline.handlePointerDown(mouse(pts[0].x + 20, pts[0].y, pts[0].time, 'pointerdown'));
  for (const p of pts.slice(1)) {
    pipeline.handlePointerMove(mouse(p.x + 20, p.y, p.time, 'pointermove'));
    pipeline.renderFrame();
  }
  const last = pts.at(-1)!;
  pipeline.handlePointerUp(mouse(last.x + 20, last.y, last.time + 8, 'pointerup', 0));
};

test('pipeline: the finished stroke is redrawn from the ping-pong before-state, tapered and corrected, in one commit', () => {
  const f = pipelineFixture();
  drawWobbly(f.pipeline);
  assert.deepEqual(f.reverts, ['layer-1'], 'reverted to the before-state exactly once');
  assert.equal(f.commits.length, 1, 'one commit = one undo step');
  const commit = f.commits[0];
  assert.equal(commit.redrawn, true);
  assert.deepEqual(commit.originalTiles, [{ col: 0, row: 0 }, { col: 1, row: 0 }], 'tiles the live stroke touched go into the op');
  assert.ok((commit.originalPoints?.length ?? 0) > 10);
  const live = f.stamps.filter((s) => s.phase === 0).flatMap((s) => s.dabs);
  const redrawn = f.stamps.filter((s) => s.phase === 1).flatMap((s) => s.dabs);
  assert.ok(live.length > 10 && redrawn.length > 10, 'live dabs, then the redraw');
  assert.ok(live[0].size < 16 * 0.2, 'start taper is live');
  assert.ok(redrawn.at(-1)!.size < 16 * 0.2, `the redraw ends in a tip (${redrawn.at(-1)!.size.toFixed(2)} px)`);
  assert.ok(live.at(-1)!.size > 16 * 0.9, 'the live stroke could not know its end');
  const inner = (d: Dab[]) => d.filter((p) => p.x > 80 && p.x < 300);
  assert.ok(maxDeviation(inner(redrawn)) < maxDeviation(inner(live)) * 0.5,
    `post-correction smooths the line: ${maxDeviation(inner(redrawn)).toFixed(2)} < ${maxDeviation(inner(live)).toFixed(2)}`);
  assert.equal(commit.allPoints?.length, redrawn.length, 'the commit carries the redrawn points');
  assert.ok(f.previewPoints.length > 0 && f.previewPoints.every((p) => p === 0), 'the redraw is never streamed to the room again');
});

test('pipeline: switch off, eraser or a plain start taper commit the stroke as drawn (no redraw)', () => {
  const off = pipelineFixture({ strokeTaper: { ...DEFAULT_STROKE_TAPER, enabled: false }, postCorrection: 8 });
  drawWobbly(off.pipeline);
  assert.deepEqual(off.reverts, []);
  assert.equal(off.commits[0].redrawn, undefined);
  assert.ok(off.stamps[0].dabs[0].size > 15, 'no start taper either');

  const eraser = pipelineFixture({ isEraser: true });
  drawWobbly(eraser.pipeline);
  assert.deepEqual(eraser.reverts, [], 'the eraser keeps a plain round tip');

  const startOnly = pipelineFixture({ strokeTaper: { ...DEFAULT_STROKE_TAPER, enabled: true, taperStartPx: 30, taperEndPx: 0 }, postCorrection: 0 });
  drawWobbly(startOnly.pipeline);
  assert.deepEqual(startOnly.reverts, [], 'only the end needs a redraw');
  assert.ok(startOnly.stamps[0].dabs[0].size < 16 * 0.2);
});

test('defaults and locales: off by default, the eraser strips it, every string in four languages', () => {
  assert.equal(BRUSH_TOOL_DEFAULTS.brush.strokeTaper, undefined);
  assert.equal(BRUSH_TOOL_DEFAULTS.brush.postCorrection, 0);
  const erasing = eraserStrokeProperties({ ...(BRUSH_TOOL_DEFAULTS.brush as never), strokeTaper: taper(), postCorrection: 9 });
  assert.equal(erasing.strokeTaper, undefined);
  assert.equal(erasing.postCorrection, 0);
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const s = locale.strokeTaper;
    for (const value of [s.title, s.toggleHint, s.start, s.end, s.tipSize, s.fadeOpacity, s.postCorrection,
      s.help.summary, s.help.taper, s.help.correction, s.help.mobile]) {
      assert.ok(typeof value === 'string' && value.trim().length > 0);
    }
  }
});
