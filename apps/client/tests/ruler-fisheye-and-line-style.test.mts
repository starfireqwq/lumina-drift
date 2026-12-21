import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeFisheyeGuidePolylines,
  fisheyeGuideThrough,
  normalizeLayerRulerMeta,
  resolveFisheyeConfig,
  snapPerspectivePoint,
  type PerspectiveConfig,
} from '@atelier/shared';
import {
  circleTouchesRect,
  clipSegment,
  normalizeRulerLineStyle,
  polylinesToPath,
  segmentsToPath,
} from '../src/utils/rulerLineStyle.ts';

const base: PerspectiveConfig = {
  mode: 'fisheye',
  horizonY: 500,
  vp1: { x: 100, y: 500 },
  vp2: { x: 900, y: 500 },
  vp3: { x: 500, y: 1500 },
  fisheye: { center: { x: 500, y: 500 }, radius: 400 },
};

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test('fisheye horizontal guide passes through both side vanishing points and the anchor', () => {
  const fe = resolveFisheyeConfig(base);
  const anchor = { x: 600, y: 350 };
  const guide = fisheyeGuideThrough(anchor, fe, 'Horizontal');
  assert.equal(guide.kind, 'circle');
  if (guide.kind !== 'circle') return;
  for (const p of [anchor, { x: 100, y: 500 }, { x: 900, y: 500 }]) {
    assert.ok(Math.abs(dist(p, guide.center) - guide.radius) < 1e-6);
  }
});

test('fisheye vertical guide passes through top/bottom vanishing points', () => {
  const fe = resolveFisheyeConfig(base);
  const guide = fisheyeGuideThrough({ x: 380, y: 620 }, fe, 'Vertical');
  assert.equal(guide.kind, 'circle');
  if (guide.kind !== 'circle') return;
  for (const p of [{ x: 380, y: 620 }, { x: 500, y: 100 }, { x: 500, y: 900 }]) {
    assert.ok(Math.abs(dist(p, guide.center) - guide.radius) < 1e-6);
  }
});

test('fisheye guide on the horizon degenerates to a straight line', () => {
  const guide = fisheyeGuideThrough({ x: 300, y: 500 }, resolveFisheyeConfig(base), 'Horizontal');
  assert.equal(guide.kind, 'line');
});

test('fisheye snap: a mostly horizontal stroke stays on its arc and bends', () => {
  const anchor = { x: 500, y: 250 };
  const snapped = snapPerspectivePoint({ x: 700, y: 250 }, anchor, base);
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.axisLabel, 'Horizontal');
  const guide = fisheyeGuideThrough(anchor, resolveFisheyeConfig(base), 'Horizontal');
  assert.equal(guide.kind, 'circle');
  if (guide.kind !== 'circle') return;
  assert.ok(Math.abs(dist(snapped.point, guide.center) - guide.radius) < 1e-6);
  // Above the horizon the arc bows upward, so moving right drops toward the horizon.
  assert.ok(snapped.point.y > anchor.y);
});

test('fisheye snap: strokes heading at the centre follow the straight depth ray', () => {
  const anchor = { x: 700, y: 700 };
  const snapped = snapPerspectivePoint({ x: 652, y: 650 }, anchor, base);
  assert.equal(snapped.axisLabel, 'Center');
  const cross = (snapped.point.x - 500) * (anchor.y - 500) - (snapped.point.y - 500) * (anchor.x - 500);
  assert.ok(Math.abs(cross) < 1e-6);
});

test('fisheye forced axis lock is honoured', () => {
  const snapped = snapPerspectivePoint({ x: 700, y: 250 }, { x: 500, y: 250 }, { ...base, lockedAxis: 'Vertical' });
  assert.equal(snapped.axisLabel, 'Vertical');
});

test('fisheye falls back to the VP1/VP2 span when no circle is stored', () => {
  const fe = resolveFisheyeConfig({ ...base, fisheye: undefined });
  assert.deepEqual(fe, { center: { x: 500, y: 500 }, radius: 400 });
});

test('fisheye overlay arcs start and end on the vanishing points', () => {
  const lines = computeFisheyeGuidePolylines(resolveFisheyeConfig(base), 3, 8, 24);
  const horizontal = lines.filter((l) => l.family === 'Horizontal');
  assert.equal(horizontal.length, 7);
  for (const l of horizontal) {
    assert.ok(dist(l.points[0], { x: 100, y: 500 }) < 1e-6);
    assert.ok(dist(l.points[l.points.length - 1], { x: 900, y: 500 }) < 1e-6);
    // every sample stays inside the circle of vision (arcs bulge inward, not outward)
    for (const p of l.points) assert.ok(dist(p, { x: 500, y: 500 }) <= 400 + 1e-6);
  }
  assert.equal(lines.filter((l) => l.family === 'Center').length, 8);
});

test('layer ruler meta keeps fisheye mode, circle and new axis locks', () => {
  const meta = normalizeLayerRulerMeta({
    mode: 'perspective', scope: 'all_layers', enabled: true,
    perspective: { ...base, lockedAxis: 'Center' },
  });
  assert.equal(meta?.perspective?.mode, 'fisheye');
  assert.equal(meta?.perspective?.lockedAxis, 'Center');
  assert.deepEqual(meta?.perspective?.fisheye, { center: { x: 500, y: 500 }, radius: 400 });
});

test('clipSegment trims a long line to the view and drops lines outside it', () => {
  const rect = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  assert.deepEqual(clipSegment(-1000, 50, 1000, 50, rect), [0, 50, 100, 50]);
  assert.equal(clipSegment(-50, -10, 150, -10, rect), null);
  assert.equal(segmentsToPath([[-1000, 50, 1000, 50], [200, 200, 300, 300]], rect), 'M0 50L100 50');
});

test('polylinesToPath skips off-screen runs', () => {
  const rect = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const d = polylinesToPath([[{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 500, y: 500 }, { x: 600, y: 500 }]], rect);
  assert.equal(d, 'M10 10L50 10L500 500');
});

test('circleTouchesRect skips circles that miss or swallow the view', () => {
  const rect = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  assert.equal(circleTouchesRect(50, 50, 30, rect), true);
  assert.equal(circleTouchesRect(500, 500, 30, rect), false);
  assert.equal(circleTouchesRect(50, 50, 1000, rect), false);
});

test('ruler line style is clamped and keeps defaults for bad input', () => {
  assert.deepEqual(normalizeRulerLineStyle(null), { opacity: 0.75, width: 1.25, outline: true, color: '' });
  assert.deepEqual(normalizeRulerLineStyle({ opacity: 5, width: 0, outline: false }), { opacity: 1, width: 0.5, outline: false, color: '' });
  assert.equal(normalizeRulerLineStyle({ color: '#12abEF' }).color, '#12abEF');
  assert.equal(normalizeRulerLineStyle({ color: 'red;}' }).color, '', 'an invalid color falls back to automatic');
});
