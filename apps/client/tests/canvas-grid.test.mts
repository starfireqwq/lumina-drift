import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canvasGridGeometry, clipSegment, DEFAULT_CANVAS_GRID, normalizeCanvasGrid,
} from '../src/engine/canvasGrid.ts';
import { migrateLuminaProject } from '../src/engine/LuminaProjectEngine.ts';

const grid = (p: Partial<typeof DEFAULT_CANVAS_GRID>) => normalizeCanvasGrid({ ...DEFAULT_CANVAS_GRID, enabled: true, ...p });

test('normalize clamps and falls back', () => {
  const g = normalizeCanvasGrid({ kind: 'hex', size: 1, subdivisions: 99, lines: 'diagonal', color: 'red', opacity: 5 });
  assert.equal(g.kind, 'hex');
  assert.equal(g.size, 4);
  assert.equal(g.subdivisions, 10);
  assert.equal(g.lines, 'both');
  assert.equal(g.color, DEFAULT_CANVAS_GRID.color);
  assert.equal(g.opacity, 1);
  assert.equal(normalizeCanvasGrid(null).enabled, false);
});

test('square grid: lines every cell, subdivisions as minor lines', () => {
  const a = canvasGridGeometry(grid({ size: 100 }), 1000, 500);
  assert.equal(a.major.length, 11 + 6);
  assert.equal(a.minor.length, 0);
  const b = canvasGridGeometry(grid({ size: 100, subdivisions: 4 }), 1000, 500);
  assert.equal(b.major.length, 17);
  assert.equal(b.major.length + b.minor.length, 41 + 21);
});

test('square grid: horizontal only, offset, visible part, too dense on screen', () => {
  const h = canvasGridGeometry(grid({ size: 100, lines: 'horizontal', offsetY: 50 }), 1000, 500);
  assert.ok(h.major.every((s) => s.y1 === s.y2));
  assert.deepEqual(h.major.map((s) => s.y1), [50, 150, 250, 350, 450]);
  const part = canvasGridGeometry(grid({ size: 100 }), 1000, 1000, { x: 250, y: 250, w: 200, h: 200, zoom: 1 });
  assert.deepEqual(part.major.filter((s) => s.x1 === s.x2).map((s) => s.x1), [300, 400]);
  assert.equal(canvasGridGeometry(grid({ size: 8 }), 1000, 1000, { x: 0, y: 0, w: 1000, h: 1000, zoom: 0.5 }).major.length, 0);
  const sub = canvasGridGeometry(grid({ size: 40, subdivisions: 10 }), 400, 400, { x: 0, y: 0, w: 400, h: 400, zoom: 1 });
  assert.equal(sub.minor.length, 0, 'minor lines 4 px apart on screen are skipped');
  assert.equal(sub.major.length, 22);
});

test('hex grid: edges stay inside the canvas and repeat with the cell size', () => {
  const g = grid({ kind: 'hex', size: 60 });
  const geo = canvasGridGeometry(g, 600, 600);
  assert.ok(geo.major.length > 100);
  for (const s of geo.major) {
    for (const v of [s.x1, s.x2, s.y1, s.y2]) assert.ok(v >= -1e-6 && v <= 600 + 1e-6);
  }
  const r = 60 / Math.sqrt(3);
  const flat = geo.major.filter((s) => Math.abs(s.y1 - s.y2) < 1e-9 && Math.abs(Math.abs(s.x2 - s.x1) - r) < 1e-6);
  assert.ok(flat.length > 20, 'flat top edges of length r');
  const key = (s: { x1: number; y1: number; x2: number; y2: number }) => [s.x1, s.y1, s.x2, s.y2].map((v) => v.toFixed(3)).join(',');
  assert.equal(new Set(geo.major.map(key)).size, geo.major.length, 'no edge drawn twice');
});

test('clipSegment', () => {
  assert.deepEqual(clipSegment({ x1: -10, y1: 5, x2: 20, y2: 5 }, 0, 0, 10, 10), { x1: 0, y1: 5, x2: 10, y2: 5 });
  assert.equal(clipSegment({ x1: -10, y1: -5, x2: 20, y2: -5 }, 0, 0, 10, 10), null);
});

test('project.json keeps a valid grid and ignores a missing one', () => {
  const meta = migrateLuminaProject({ canvas: { width: 800, height: 600 }, canvasGrid: { enabled: true, kind: 'hex', size: 32 } });
  assert.equal(meta.canvasGrid?.kind, 'hex');
  assert.equal(meta.canvasGrid?.size, 32);
  assert.equal('canvasGrid' in migrateLuminaProject({ canvas: {} }), false);
});
