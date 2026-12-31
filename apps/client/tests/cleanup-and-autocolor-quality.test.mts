import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { rgbSwatch } from '@atelier/shared';
import { decodePngToRgba, encodeRgbaToPng } from '../src/engine/oraCodecCore';
import { runRegionColorJob } from '../src/engine/regionColorJob';
import { defaultCleanupParams, probeFillLeak, SketchCleanupPipeline, type CleanupResult } from '../src/engine/sketchCleanup';
import {
  channelFormat, cleanupFixtures, colorFixture, distance, fixtureColors, motion, normalError, observeColor,
  over, ratio, samplesOf, scoreColor, type CleanupFixture, type Image,
} from './cleanup-and-autocolor-quality-helpers.mts';

const output = resolve(process.env.LD107_QUALITY_OUTPUT_DIR || join(tmpdir(), 'ld107-quality', 'current'));
const sketchPng = process.env.LD107_QUALITY_SKETCH_PNG;
const referencePng = process.env.LD107_QUALITY_REFERENCE_PNG;
const targetPng = process.env.LD107_QUALITY_TARGET_LINE_PNG;
const gap = 3;
const cleanupParams = {
  rawTrace: { smoothStrength: 0, gapCloseRadius: 0, multiStrokeCleanup: 'off' },
  defaults: {},
  conservative: { multiStrokeCleanup: 'conservative' },
} as const;

async function loadPng(path: string) {
  const png = await readFile(path);
  return { png, image: channelFormat(await decodePngToRgba(png), true) };
}

async function savePng(name: string, data: Image | Uint8Array) {
  const png = data instanceof Uint8Array ? data : await encodeRgbaToPng(channelFormat(data, false).rgba, data.width, data.height);
  await writeFile(join(output, `${name}.png`), png);
}

function scoreCleanup(pipe: SketchCleanupPipeline, result: CleanupResult, image: Image, fixture?: CleanupFixture) {
  const { strokes } = result;
  const paths = strokes.map(samplesOf);
  const uses = new Map<string, number>();
  const location = (p:{x:number;y:number}) => Math.round(p.x*1000)+','+Math.round(p.y*1000);
  for(const line of pipe.contours) for(const p of line.points){
    const id=location(p);
    uses.set(id,(uses.get(id)??0)+1);
  }
  const shared=(p:{x:number;y:number})=>(uses.get(location(p))??0)>1;
  const spurs = pipe.contours.filter(({ points, closed }) => {
    if (closed || points.length < 2 || shared(points[0]) === shared(points.at(-1)!)) return false;
    return points.slice(1).reduce((n, point, i) => n + distance(point, points[i]), 0) <= 12;
  }).length;
  const inputCount = fixture?.inputStrokes;
  // The ideal bundle has one stroke. Fragmentation can make the reduction negative.
  const mergeRate = inputCount && strokes.length ? ratio(inputCount - strokes.length, inputCount - 1) : null;
  const candidates = paths.flatMap((points, i) => {
    if (strokes[i].closed || points.length < 2) return [];
    const a = points[0], b = points.at(-1)!;
    const span = distance(a, b);
    const length = points.slice(1).reduce((n, point, k) => n + distance(point, points[k]), 0);
    if (span < 24 || span < 0.95 * length) return [];
    return [normalError([points], p => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / span)!];
  });
  const corners = fixture?.corners?.map(corner => {
    let best: { distancePx: number; turnDeg: number } | null = null;
    for (const stroke of strokes) {
      if (stroke.lineJoin !== 'miter') continue;
      const anchors = stroke.closed ? stroke.anchors.slice(0, -1) : stroke.anchors;
      for (let i = 0; i < anchors.length; i++) {
        if (!stroke.closed && (i === 0 || i === anchors.length - 1)) continue;
        const a = anchors[i], prev = anchors[(i + anchors.length - 1) % anchors.length], next = anchors[(i + 1) % anchors.length];
        const dx = a.x - (a.cp1x ?? prev.x), dy = a.y - (a.cp1y ?? prev.y);
        const ex = (a.cp2x ?? next.x) - a.x, ey = (a.cp2y ?? next.y) - a.y;
        const divisor = Math.hypot(dx, dy) * Math.hypot(ex, ey);
        if (!divisor) continue;
        const turnDeg = Math.acos(Math.min(1, Math.max(-1, (dx * ex + dy * ey) / divisor))) * 180 / Math.PI;
        const distancePx = distance(a, corner);
        if (distancePx <= 6 && Math.abs(turnDeg - 90) <= 25 && (!best || distancePx < best.distancePx)) best = { distancePx, turnDeg };
      }
    }
    return { ...corner, match: best };
  });
  return {
    strokeCount: strokes.length,
    segmentCount: strokes.reduce((n, s) => n + Math.max(0, s.anchors.length - 1), 0),
    anchorCount: strokes.reduce((n, s) => n + s.anchors.length - Number(!!s.closed), 0),
    closedStrokes: strokes.filter(s => s.closed).length,
    miterStrokes: strokes.filter(s => s.lineJoin === 'miter').length,
    gapMarkers: result.markers.length,
    terminalSpursAtMost12Px: spurs,
    bundleMergeRate: mergeRate,
    idealNormalError: fixture?.normal ? normalError(paths, fixture.normal) : null,
    nearlyStraightStrokeCount: candidates.length,
    nearlyStraightChordMaxDeviationPx: candidates.reduce<number | null>((max, s) => Math.max(max ?? 0, s.maxPx), null),
    nearlyStraightChordMeanVariationPer100Px: ratio(candidates.reduce((n, s) => n + s.variationPer100Px, 0), candidates.length),
    corners: corners ?? null,
    squareInteriorLeaks: fixture?.interior ? probeFillLeak(result.rgba, image.width, image.height, fixture.interior.x, fixture.interior.y) : null,
  };
}

async function runCleanup(name: string, image: Image, fixture?: CleanupFixture, original?: Uint8Array) {
  const pipeline = new SketchCleanupPipeline();
  const source = { ...image, sourceFingerprint: name };
  const trace = pipeline.run(source, cleanupParams.rawTrace);
  const rawTrace = scoreCleanup(pipeline, trace, image, fixture);
  const result = pipeline.run(source, cleanupParams.defaults);
  const defaults = scoreCleanup(pipeline, result, image, fixture);
  const consolidated = pipeline.run(source, cleanupParams.conservative);
  const conservative = scoreCleanup(pipeline, consolidated, image, fixture);
  await Promise.all([
    savePng(`${name}-before`, original ?? image),
    savePng(`${name}-after`, { ...image, rgba: result.rgba }),
    savePng(`${name}-conservative`, { ...image, rgba: consolidated.rgba }),
  ]);
  return { name, width: image.width, height: image.height, inputStrokeCount: fixture?.inputStrokes ?? null, rawTrace, defaults, conservative };
}

const job = (image: Image) => ({ width: image.width, height: image.height, line: image.rgba, gap, saved: [], paint: null });

// Accept a flat-coloured reference PNG with dark neutral ink and transparent or white paper.
function referenceLayers(image: Image) {
  const straight = channelFormat(image, false).rgba;
  const rgba = new Uint8Array(straight.length), paint = new Uint8Array(straight.length);
  for (let i = 0; i < straight.length; i += 4) {
    const r = straight[i], g = straight[i + 1], b = straight[i + 2], a = straight[i + 3];
    const lo = Math.min(r, g, b), hi = Math.max(r, g, b);
    if (!a || lo >= 245) continue;
    if (hi <= 96 && hi - lo <= 6) rgba[i + 3] = Math.round(a * (255 - hi) / 255);
    else paint.set(image.rgba.subarray(i, i + 4), i);
  }
  return { line: { ...image, rgba }, paint };
}

test('capture current sketch cleanup and cross-frame auto-colour quality', async () => {
  await mkdir(output, { recursive: true });
  const sketches = [];
  for (const fixture of cleanupFixtures()) sketches.push(await runCleanup(fixture.name, fixture.image, fixture));

  const source = colorFixture(false), target = colorFixture(true);
  const palette = fixtureColors.map((rgb, i) => ({ id: i + 1, color: rgbSwatch(...rgb) }));
  const ref = runRegionColorJob({ ...job(source.image), paint: source.paint, palette, whole: true });
  const result = runRegionColorJob({ ...job(target.image), palette: ref.palette, refs: [ref] });
  const metrics = scoreColor(target, result.paint);
  await Promise.all([
    savePng('autocolor-reference', over(source.image, source.paint)),
    savePng('autocolor-before', target.image),
    savePng('autocolor-after', over(target.image, result.paint)),
    savePng('autocolor-expected', over({ ...target.image, rgba: target.image.rgba.map((v, i) => i % 4 === 3 ? target.idealInk[i >> 2] : v) }, target.paint)),
    writeFile(join(output, 'metrics.json'), JSON.stringify({
      cleanupParams: { defaults: defaultCleanupParams, runs: cleanupParams },
      sketches,
      autocolor: { width: target.image.width, height: target.image.height, motion, gap, gapPixels: target.gapPixels,
        sourceColorCount: new Set(ref.colors.filter(Boolean)).size, ...observeColor(target.image, result), ...metrics },
    }, null, 2) + '\n'),
  ]);

  const [line,arc,square]=sketches.map(s=>s.defaults);
  assert.equal(line.strokeCount,1);
  assert.equal(line.anchorCount,2);
  assert.equal(line.terminalSpursAtMost12Px,0);
  assert.equal(arc.strokeCount,1);
  assert.ok(arc.anchorCount<=6);
  assert.ok(square.closedStrokes && square.miterStrokes && !square.squareInteriorLeaks);
  assert.equal(metrics.correctRegionCoverage,1);
  assert.equal(metrics.wrongFillRate,0);
  assert.equal(metrics.smallRegionRetention,1);
  assert.equal(metrics.boundary.whiteFringePixels,0);
  assert.ok(sketches.every(s => s.rawTrace.strokeCount > 0 && s.defaults.anchorCount > 0));
  assert.ok(target.gapPixels > 0, 'the rotated target contains the missing ink');
  assert.deepEqual(ref.colors.filter(Boolean).sort((a, b) => a! - b!), palette.map(s => s.id), 'the reference has all expected colours');
  assert.ok(metrics.regions.every(r => r.pixels > 0), 'each intended area is independently measurable');
  assert.ok(metrics.boundary.edgePixels > 0);
  assert.equal(metrics.backgroundLeakPixels, 0, 'paint reached exterior pixels in the independent target truth');
});

test('capture a supplied sketch PNG', { skip: !sketchPng }, async () => {
  await mkdir(output, { recursive: true });
  const sketch = await loadPng(sketchPng!);
  const metrics = await runCleanup('real-sketch', sketch.image, undefined, sketch.png);
  await writeFile(join(output, 'real-sketch-metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
  const prior = process.env.LD107_COMPARE_SKETCH_DIR;
  if (prior) {
    assert.deepEqual(await readFile(join(prior,'real-sketch-before.png')),sketch.png,'baseline must use the same input');
    const previous = JSON.parse(await readFile(join(prior,'real-sketch-metrics.json'),'utf8')).defaults;
    const next = metrics.defaults;
    assert.ok(next.gapMarkers < previous.gapMarkers,'fewer open contour markers');
    assert.ok(next.terminalSpursAtMost12Px <= previous.terminalSpursAtMost12Px,'no extra short branches');
    assert.ok(next.anchorCount > 0 && next.segmentCount >= previous.segmentCount*.6,'keep the main contours');
  }
});

test('capture supplied coloured reference and target line PNGs', { skip: !referencePng && !targetPng }, async () => {
  assert.ok(referencePng && targetPng, 'set both LD107_QUALITY_REFERENCE_PNG and LD107_QUALITY_TARGET_LINE_PNG');
  const [source, target] = await Promise.all([loadPng(referencePng), loadPng(targetPng)]);
  const reference = referenceLayers(source.image);
  const ref = runRegionColorJob({ ...job(reference.line), paint: reference.paint, palette: [], whole: true });
  assert.ok(ref.map.regions.some((r, i) => !r.edge && !r.exterior && ref.colors[i]), 'the reference PNG must contain flat-coloured interiors bounded by dark neutral ink');
  const result = runRegionColorJob({ ...job(target.image), palette: ref.palette, refs: [ref] });
  await mkdir(output, { recursive: true });
  await Promise.all([
    savePng('real-autocolor-reference', source.png),
    savePng('real-autocolor-before', target.png),
    savePng('real-autocolor-after', over(target.image, result.paint)),
    writeFile(join(output, 'real-autocolor-metrics.json'), JSON.stringify({
      width: target.image.width, height: target.image.height, gap,
      truth: 'No annotated target. Exterior and edge diagnostics use engine labels.',
      correctRegionCoverage: null, correctPixelCoverage: null, wrongFillRate: null, smallRegionRetention: null, backgroundLeakPixels: null,
      ...observeColor(target.image, result),
    }, null, 2) + '\n'),
  ]);
});
