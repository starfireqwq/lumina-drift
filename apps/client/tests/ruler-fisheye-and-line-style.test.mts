import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cameraFromVanishingPoints,
  cameraGuideFan,
  normalizeCameraConfig,
  normalizeLayerRulerMeta,
  resolveActiveLayerRuler,
  resolveCameraVanishingPoints,
  snapPerspectivePoint,
} from '@atelier/shared';
import {
  circleTouchesRect,
  clipSegment,
  normalizeRulerLineStyle,
  polylinesToPath,
  segmentsToPath,
} from '../src/utils/rulerLineStyle.ts';

type Point2D = { x: number; y: number };
interface FisheyeConfig { center: Point2D; radius: number }

// ---- the 'fisheye' ruler as it was up to 1.8, to compare with ----
type FisheyeGuide =
  | { kind: 'circle'; center: Point2D; radius: number }
  | { kind: 'line'; point: Point2D; dir: Point2D };

/**
 * The guide of one fisheye family through `pt`.
 * 'Horizontal': circle through the left/right vanishing points; 'Vertical': circle through the
 * top/bottom points; 'Center': straight ray through the centre. Degenerate circles become lines.
 */
function fisheyeGuideThrough(pt: Point2D, fisheye: FisheyeConfig, family: 'Horizontal' | 'Vertical' | 'Center'): FisheyeGuide {
  const { center: c, radius: r } = fisheye;
  if (family === 'Center') {
    const dx = pt.x - c.x;
    const dy = pt.y - c.y;
    const len = Math.hypot(dx, dy);
    return len < 1e-6 ? { kind: 'line', point: c, dir: { x: 1, y: 0 } } : { kind: 'line', point: c, dir: { x: dx / len, y: dy / len } };
  }
  // Work in a frame where the two vanishing points lie on the u axis at ±r.
  const u = family === 'Horizontal' ? pt.x - c.x : pt.y - c.y;
  const v = family === 'Horizontal' ? pt.y - c.y : pt.x - c.x;
  if (Math.abs(v) < 1e-6 * Math.max(1, r)) {
    return family === 'Horizontal'
      ? { kind: 'line', point: c, dir: { x: 1, y: 0 } }
      : { kind: 'line', point: c, dir: { x: 0, y: 1 } };
  }
  // Circle centre (0, k) through (±r, 0) and (u, v): u² + (v − k)² = r² + k².
  const k = (u * u + v * v - r * r) / (2 * v);
  const radius = Math.hypot(r, k);
  const center = family === 'Horizontal' ? { x: c.x, y: c.y + k } : { x: c.x + k, y: c.y };
  return { kind: 'circle', center, radius };
}

function guideTangent(guide: FisheyeGuide, at: Point2D): Point2D {
  if (guide.kind === 'line') return guide.dir;
  const dx = at.x - guide.center.x;
  const dy = at.y - guide.center.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: -dy / len, y: dx / len };
}

function projectOntoFisheyeGuide(pt: Point2D, guide: FisheyeGuide): Point2D {
  if (guide.kind === 'line') {
    const t = (pt.x - guide.point.x) * guide.dir.x + (pt.y - guide.point.y) * guide.dir.y;
    return { x: guide.point.x + t * guide.dir.x, y: guide.point.y + t * guide.dir.y };
  }
  const dx = pt.x - guide.center.x;
  const dy = pt.y - guide.center.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { x: guide.center.x + guide.radius, y: guide.center.y };
  return { x: guide.center.x + (dx / len) * guide.radius, y: guide.center.y + (dy / len) * guide.radius };
}

const FISHEYE_FAMILIES = ['Horizontal', 'Vertical', 'Center'] as const;

function snapFisheyePoint(
  currentPt: Point2D,
  anchorPt: Point2D,
  fisheye: FisheyeConfig,
  lockedAxis: string | undefined,
  len: number,
): { point: Point2D; snapped: boolean; axisLabel?: string } {
  // Older locks from straight-line modes map onto the nearest fisheye family.
  const lock = lockedAxis === 'VP1' || lockedAxis === 'VP2' ? 'Horizontal'
    : lockedAxis === 'VP3' ? 'Center'
      : lockedAxis;
  const families = FISHEYE_FAMILIES.filter((f) => !lock || f === lock);
  const active = families.length > 0 ? families : FISHEYE_FAMILIES;
  const vx = currentPt.x - anchorPt.x;
  const vy = currentPt.y - anchorPt.y;
  let best: { family: (typeof FISHEYE_FAMILIES)[number]; guide: FisheyeGuide } | null = null;
  let bestAlign = -1;
  for (const family of active) {
    const guide = fisheyeGuideThrough(anchorPt, fisheye, family);
    const tangent = guideTangent(guide, anchorPt);
    const align = len < 1e-9 ? 0 : Math.abs(vx * tangent.x + vy * tangent.y) / len;
    if (align > bestAlign) {
      bestAlign = align;
      best = { family, guide };
    }
  }
  if (!best) return { point: currentPt, snapped: false };
  return { point: projectOntoFisheyeGuide(currentPt, best.guide), snapped: true, axisLabel: best.family };
}

// ------------------------------------------------------------------

const old = {
  mode: 'fisheye', horizonY: 500, vp1: { x: 100, y: 500 }, vp2: { x: 900, y: 500 }, vp3: { x: 500, y: 1500 },
  fisheye: { center: { x: 500, y: 500 }, radius: 400 },
};
const read = (perspective: unknown) => normalizeLayerRulerMeta({ mode: 'perspective', scope: 'all_layers', enabled: true, perspective })!.perspective!;
const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('an old fisheye ruler is read as a camera and keeps its hand-placed points', () => {
  const now = read({ ...old, lockedAxis: 'Center', grid: { enabled: true, planes: { xy: false, xz: true, yz: false }, spacing: 80 } });
  assert.equal(now.mode, 'camera');
  assert.deepEqual(now.camera, { center: { x: 500, y: 500 }, frameWidth: 800, fov: 180, yaw: 0, pitch: 0, roll: 0, projection: 'stereographic' });
  assert.equal(now.lockedAxis, 'VP1');
  assert.equal(now.grid?.enabled, false);
  assert.deepEqual(now.manual, { horizonY: 500, vp1: old.vp1, vp2: old.vp2, vp3: old.vp3 });
  assert.deepEqual(read(now), now, 'reading it again changes nothing');
});

test('a layer that still holds the old fisheye is shown as a camera', () => {
  const ruler = { mode: 'perspective', scope: 'all_layers', enabled: true, perspective: old } as never;
  const found = resolveActiveLayerRuler('a', [{ id: 'a', layerType: 'raster', meta: { ruler } }]);
  assert.equal(found?.ruler.perspective?.mode, 'camera');
  assert.equal(found?.ruler.perspective?.camera?.projection, 'stereographic');
});

test('without a stored circle it lies between VP1 and VP2', () => {
  assert.deepEqual(read({ ...old, fisheye: undefined }).camera?.center, { x: 500, y: 500 });
  assert.equal(read({ ...old, fisheye: undefined }).camera?.frameWidth, 800);
});

test('snapping is the same as with the old fisheye, for every lock and without one', () => {
  const names: Record<string, string> = { Horizontal: 'VP2', Vertical: 'VP3', Center: 'VP1' };
  let worst = 0;
  for (const lockedAxis of [undefined, 'auto', 'VP1', 'VP2', 'VP3', 'Horizontal', 'Vertical', 'Center']) {
    for (let i = 0; i < 1500; i++) {
      const fisheye = { center: { x: 300 + rnd() * 900, y: 300 + rnd() * 900 }, radius: 60 + rnd() * 1500 };
      const at = { x: fisheye.center.x + (rnd() - 0.5) * 3 * fisheye.radius, y: fisheye.center.y + (rnd() - 0.5) * 3 * fisheye.radius };
      const to = { x: at.x + (rnd() - 0.5) * fisheye.radius, y: at.y + (rnd() - 0.5) * fisheye.radius };
      if (dist(at, to) < 3) continue;
      const was = snapFisheyePoint(to, at, fisheye, lockedAxis === 'auto' ? undefined : lockedAxis, dist(at, to));
      const now = snapPerspectivePoint(to, at, read({ ...old, fisheye, ...(lockedAxis ? { lockedAxis } : {}) }));
      assert.equal(now.axisLabel, names[was.axisLabel!], `${lockedAxis} ${i}`);
      worst = Math.max(worst, dist(was.point, now.point));
    }
  }
  assert.ok(worst < 0.01, `off by ${worst} px`);
});

test('the guides drawn lie on the old arcs', () => {
  const cam = read(old).camera!;
  for (const [label, family] of [['VP2', 'Horizontal'], ['VP3', 'Vertical'], ['VP1', 'Center']] as const) {
    for (const line of cameraGuideFan(cam, label)) {
      const guide = fisheyeGuideThrough(line.find((p) => [[500, 500], [100, 500], [900, 500], [500, 100], [500, 900]].every(([x, y]) => dist(p, { x, y }) > 30))!, old.fisheye, family);
      for (const p of line) if (dist(p, { x: 500, y: 500 }) < 1200) assert.ok(dist(p, projectOntoFisheyeGuide(p, guide)) < 0.01, `${label} ${JSON.stringify(p)}`);
    }
  }
});

test('hand-placed points become the camera that sees them', () => {
  let made = 0;
  let total = 0;
  for (let i = 0; i < 6000; i++) {
    const [w, h] = [1000 + rnd() * 7000, 800 + rnd() * 5000];
    const mode = (['1-point', '2-point', '3-point'] as const)[i % 3];
    const horizonY = h * (rnd() * 1.6 - 0.3);
    const vp1 = { x: w * (0.4 - rnd() * 2.4), y: horizonY };
    const vp2 = { x: w * (0.6 + rnd() * 2.4), y: horizonY };
    const vp3 = { x: w * (0.2 + rnd() * 0.6), y: horizonY + (rnd() < 0.5 ? -1 : 1) * h * (1 + rnd() * 5) };
    total += 1;
    const res = cameraFromVanishingPoints({ mode, horizonY, vp1, vp2, vp3 }, w, h);
    if ('error' in res) { assert.equal(mode, '3-point'); continue; }
    made += 1;
    assert.deepEqual(normalizeCameraConfig(res.camera), res.camera, 'within what a camera may be');
    const seen = resolveCameraVanishingPoints(res.camera);
    const near = (p: Point2D | null, q: Point2D) => assert.ok(p && dist(p, q) < 1e-3 * Math.max(1, dist(q, res.camera.center) / 1000), `${mode} ${JSON.stringify([p, q])}`);
    near(seen[0].point, vp1);
    if (mode !== '1-point') near(seen[1].point, vp2); else assert.ok(seen[1].direction);
    if (mode === '3-point') near(seen[2].point, vp3);
    else assert.ok(seen[2].direction && Math.abs(seen[2].direction.x) < 1e-9, 'uprights stay upright');
  }
  assert.ok(made / total > 0.9, `${made} of ${total}`);
});

test('points no lens could see say why, and nothing is guessed', () => {
  const at = { horizonY: 500, vp1: { x: 400, y: 500 }, vp2: { x: 600, y: 500 }, vp3: { x: 500, y: 520 } };
  assert.deepEqual(cameraFromVanishingPoints({ ...at, mode: '3-point' }, 1000, 1000), { error: 'impossible' });
  assert.deepEqual(cameraFromVanishingPoints({ ...at, mode: 'isometric' }, 1000, 1000), { error: 'no_points' });
  assert.deepEqual(cameraFromVanishingPoints({ ...at, vp2: at.vp1, mode: '2-point' }, 1000, 1000), { error: 'order' });
  assert.deepEqual(cameraFromVanishingPoints({ ...at, vp1: { x: 495, y: 500 }, vp2: { x: 505, y: 500 }, mode: '2-point' }, 4000, 1000), { error: 'too_wide' });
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
