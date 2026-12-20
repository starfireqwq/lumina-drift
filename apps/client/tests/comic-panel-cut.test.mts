import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cutPanel, gutterForCut, mergePanels, polygonArea, polygonBounds, rectPolygon, segmentCrossesPolygon, snapCutAngle,
  DEFAULT_PANEL_GUTTERS,
} from '../src/engine/comicPanelCut.ts';

const page = rectPolygon(100, 100, 1000, 1400);

test('a horizontal cut leaves the wide gutter, a vertical one the narrow gutter', () => {
  assert.equal(gutterForCut({ x: 0, y: 500 }, { x: 1200, y: 520 }, DEFAULT_PANEL_GUTTERS), 48);
  assert.equal(gutterForCut({ x: 600, y: 0 }, { x: 590, y: 1600 }, DEFAULT_PANEL_GUTTERS), 20);
  const pieces = cutPanel(page, { x: 0, y: 800 }, { x: 1200, y: 800 }, 48)!;
  const boxes = pieces.map(polygonBounds).sort((a, b) => a.y - b.y);
  assert.deepEqual(boxes.map((b) => [b.y, b.y + b.height]), [[100, 776], [824, 1500]]);
  assert.equal(Math.round(polygonArea(pieces[0]) + polygonArea(pieces[1])), 1000 * 1400 - 1000 * 48);
});

test('a slanted cut makes two quadrilaterals', () => {
  const pieces = cutPanel(page, { x: 0, y: 600 }, { x: 1200, y: 1000 }, 30)!;
  assert.ok(pieces.every((p) => p.length === 4));
});

test('a cut that misses or leaves a sliver is not made', () => {
  assert.equal(cutPanel(page, { x: 0, y: 50 }, { x: 1200, y: 50 }, 20), null);
  assert.equal(cutPanel(page, { x: 0, y: 100.5 }, { x: 1200, y: 100.5 }, 0), null);
});

test('only a drag that goes all the way through counts', () => {
  assert.ok(segmentCrossesPolygon(page, { x: 50, y: 700 }, { x: 1150, y: 700 }));
  assert.ok(!segmentCrossesPolygon(page, { x: 50, y: 700 }, { x: 600, y: 700 }));
});

test('two halves of a cut merge back into the whole panel', () => {
  const [top, bottom] = cutPanel(page, { x: 0, y: 800 }, { x: 1200, y: 800 }, 48)!;
  const merged = mergePanels(top, bottom, 48)!;
  assert.equal(merged.length, 4);
  assert.equal(Math.round(polygonArea(merged)), 1000 * 1400);
});

test('an L-shaped pair or far apart panels do not merge', () => {
  const [top, bottom] = cutPanel(page, { x: 0, y: 800 }, { x: 1200, y: 800 }, 48)!;
  const [bl] = cutPanel(bottom, { x: 600, y: 700 }, { x: 600, y: 1600 }, 20)!;
  assert.equal(mergePanels(top, bl, 48), null);
  assert.equal(mergePanels(rectPolygon(0, 0, 100, 100), rectPolygon(400, 0, 100, 100), 48), null);
});

test('Shift snaps the cut to 45°', () => {
  const p = snapCutAngle({ x: 0, y: 0 }, { x: 100, y: 10 });
  assert.ok(Math.abs(p.y) < 1e-9 && Math.abs(p.x - Math.hypot(100, 10)) < 1e-9);
});
