import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanVectorStrokes,
  findClosedPathIntersections,
  LIVE_FILL_GENERATORS,
  normalizeLiveLayerMeta,
  polygonSignedArea,
  flattenStrokeLoop,
  type VectorStroke,
} from '@atelier/shared';
import { createFillRenderer, defaultFillParams } from '../src/engine/liveLayer/liveFill.ts';
import { encodeVectorLayersToSvg } from '../src/engine/svgVectorCodec.ts';

function rectStroke(id: string, x: number, y: number, w: number, h: number): VectorStroke {
  return {
    id,
    layerId: 'v1',
    color: '#000000',
    opacity: 1,
    baseWidth: 2,
    closed: true,
    createdAt: 1,
    bounds: { minX: x, minY: y, maxX: x + w, maxY: y + h },
    anchors: [
      { x, y, pressure: 1, width: 2 },
      { x: x + w, y, pressure: 1, width: 2 },
      { x: x + w, y: y + h, pressure: 1, width: 2 },
      { x, y: y + h, pressure: 1, width: 2 },
    ],
  };
}

function circleStroke(id: string, cx: number, cy: number, r: number): VectorStroke {
  const k = 0.5522847498 * r;
  return {
    id,
    layerId: 'v1',
    color: '#112233',
    opacity: 1,
    baseWidth: 2,
    closed: true,
    createdAt: 1,
    bounds: { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r },
    anchors: [
      { x: cx + r, y: cy, cp1x: cx + r, cp1y: cy - k, cp2x: cx + r, cp2y: cy + k, pressure: 1, width: 2 },
      { x: cx, y: cy + r, cp1x: cx + k, cp1y: cy + r, cp2x: cx - k, cp2y: cy + r, pressure: 1, width: 2 },
      { x: cx - r, y: cy, cp1x: cx - r, cp1y: cy + k, cp2x: cx - r, cp2y: cy - k, pressure: 1, width: 2 },
      { x: cx, y: cy - r, cp1x: cx - k, cp1y: cy - r, cp2x: cx + k, cp2y: cy - r, pressure: 1, width: 2 },
    ],
  };
}

test('LIVE_FILL_GENERATORS includes gradient and pattern, scaling cleanly across canvas sizes', () => {
  assert.ok((LIVE_FILL_GENERATORS as readonly string[]).includes('gradient'));
  assert.ok((LIVE_FILL_GENERATORS as readonly string[]).includes('pattern'));

  const gradMeta = normalizeLiveLayerMeta({
    kind: 'fill',
    bake: { rev: 1, fingerprint: 'x' },
    params: {
      generator: 'gradient',
      seed: 1,
      color: '#ff0000',
      params: {
        ...defaultFillParams('gradient'),
        x0: 0, y0: 0, x1: 1, y1: 0,
        stopsJson: JSON.stringify([{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]),
      },
    },
  });
  assert.ok(gradMeta && gradMeta.kind === 'fill');
  const small = createFillRenderer(gradMeta.params, { width: 100, height: 100 })(0, 0, 100, 1);
  const large = createFillRenderer(gradMeta.params, { width: 400, height: 400 })(0, 0, 400, 1);
  assert.ok(small && large);
  // Left edge red, right edge blue regardless of canvas size
  assert.ok(small[0] > 240 && small[2] < 20);
  assert.ok(large[0] > 240 && large[2] < 20);
  assert.ok(large[(399) * 4 + 2] > 240 && large[(399) * 4] < 20);

  const patRenderer = createFillRenderer({
    generator: 'pattern',
    seed: 1,
    color: '#000000',
    params: { ...defaultFillParams('pattern'), kind: 'checker', scale: 1, bgColor: '#ffffff' },
  }, { width: 128, height: 128 });
  const tile = patRenderer(0, 0, 64, 64);
  assert.ok(tile && tile.length === 64 * 64 * 4);
});

test('cubic circle intersection error is strictly <= 0.1 px', () => {
  const c1 = circleStroke('c1', 0, 0, 100);
  const c2 = circleStroke('c2', 100, 0, 100);
  // Analytical intersections of two r=100 circles separated by 100: (50, ±50*sqrt(3))
  const expectedY = 50 * Math.sqrt(3);
  const hits = findClosedPathIntersections(c1, c2, 0.02);
  assert.equal(hits.length, 2, `expected 2 intersections, got ${hits.length}`);
  for (const h of hits) {
    const err = Math.min(Math.hypot(h.x - 50, h.y - expectedY), Math.hypot(h.x - 50, h.y + expectedY));
    assert.ok(err <= 0.1, `intersection error ${err} exceeded 0.1 px`);
  }
});

test('boolean operations union/subtract/intersect/exclude produce exact areas, holes & SVG evenodd', () => {
  const a = rectStroke('a', 0, 0, 100, 100);
  const b = rectStroke('b', 50, 0, 100, 100);
  const areaOf = (strokes: VectorStroke[]) =>
    strokes.reduce((sum, s) => {
      const outer = Math.abs(polygonSignedArea(flattenStrokeLoop(s.anchors)));
      const holes = (s.holes ?? []).reduce((hs, h) => hs + Math.abs(polygonSignedArea(flattenStrokeLoop(h))), 0);
      return sum + outer - holes;
    }, 0);

  const u = booleanVectorStrokes([a, b], 'union');
  assert.ok(Math.abs(areaOf(u.strokes) - 15000) < 5);
  assert.ok(u.strokes[0].booleanGroup?.sources.length === 2, 'must keep sources for expand');

  const sub = booleanVectorStrokes([a, b], 'subtract');
  assert.ok(Math.abs(areaOf(sub.strokes) - 5000) < 5);

  const inter = booleanVectorStrokes([a, b], 'intersect');
  assert.ok(Math.abs(areaOf(inter.strokes) - 5000) < 5);

  const excl = booleanVectorStrokes([a, b], 'exclude');
  assert.ok(Math.abs(areaOf(excl.strokes) - 10000) < 5);

  // Inner cutout hole test (donut subtract)
  const inner = rectStroke('inner', 25, 25, 50, 50);
  const donut = booleanVectorStrokes([a, inner], 'subtract');
  assert.equal(donut.outerCount, 1);
  assert.equal(donut.holeCount, 1);
  assert.ok(Math.abs(areaOf(donut.strokes) - (10000 - 2500)) < 5);

  const svg = encodeVectorLayersToSvg(
    [{ id: 'v1', canvasId: 'c', name: 'V', layerType: 'vector', isVisible: true, opacity: 1, blendMode: 'normal', parentId: null, sortOrder: 0, isLocked: false, clipToBelow: false, createdAt: 1, updatedAt: 1 }],
    { v1: donut.strokes },
    { width: 200, height: 200, scope: 'all_visible', mode: 'centerline' },
  );
  assert.ok(svg.includes('fill-rule="evenodd"'), 'SVG export must preserve hole cutouts with evenodd');
});
