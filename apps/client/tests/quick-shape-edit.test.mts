import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quickShapeCandidates, recognizeQuickShape, transformQuickShape, sampleQuickShapePoints, quickShapeToleranceFor,
  arcThroughPoints, arcMidpoint, isClosedQuickShapeKind, type QuickShapeCandidate, type QuickShapeKind,
} from '../src/engine/quickShape.ts';
import {
  dragQuickShapeFrame, dragQuickShapeNode, quickShapeFrame, quickShapeNodes, quickShapeCenter,
} from '../src/engine/quickShapeEdit.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
type P = { x: number; y: number };
const pts = (f: (t: number) => P, n = 200) => Array.from({ length: n + 1 }, (_, i) => ({ ...f(i / n), pressure: 0.6 }));
const wobble = (p: P, t: number, amp = 0.6) => ({ x: p.x + Math.sin(t * 91) * amp, y: p.y + Math.cos(t * 67) * amp });

const polyPath = (corners: P[], closed: boolean) => {
  const ring = closed ? [...corners, corners[0]] : corners;
  return pts((t) => {
    const seg = Math.min(ring.length - 2, Math.floor(t * (ring.length - 1)));
    const u = t * (ring.length - 1) - seg;
    const a = ring[seg]; const b = ring[seg + 1];
    return wobble({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, t);
  }, 400);
};

test('existing kinds still recognised', () => {
  const line = recognizeQuickShape(pts(t => wobble({ x: 10 + 300 * t, y: 20 + 100 * t }, t)));
  assert.equal(line?.kind, 'line');
  const circle = recognizeQuickShape(pts(t => wobble({ x: 200 + 100 * Math.cos(t * 2 * Math.PI), y: 200 + 100 * Math.sin(t * 2 * Math.PI) }, t)));
  assert.equal(circle?.kind, 'circle');
  const rect = recognizeQuickShape(polyPath([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }], true));
  assert.equal(rect?.kind, 'rectangle');
});

test('a zigzag becomes a polyline, an S becomes a curve', () => {
  const zig = recognizeQuickShape(polyPath([{ x: 0, y: 0 }, { x: 100, y: 120 }, { x: 200, y: 0 }, { x: 300, y: 120 }], false));
  assert.equal(zig?.kind, 'polyline');
  assert.equal(zig && 'points' in zig ? zig.points.length : 0, 4);
  const s = recognizeQuickShape(pts(t => ({ x: 200 * t, y: 80 * Math.sin(t * 2 * Math.PI) })));
  assert.equal(s?.kind, 'curve');
});

test('a pentagon becomes a polygon with five corners', () => {
  const corners = Array.from({ length: 5 }, (_, i) => ({
    x: 200 + 150 * Math.cos(-Math.PI / 2 + i * 2 * Math.PI / 5), y: 200 + 150 * Math.sin(-Math.PI / 2 + i * 2 * Math.PI / 5),
  }));
  const shape = recognizeQuickShape(polyPath(corners, true));
  assert.equal(shape?.kind, 'polygon');
  assert.equal(shape && 'corners' in shape ? shape.corners.length : 0, 5);
});

test('candidate bar offers alternatives and respects the enabled kinds', () => {
  const stroke = pts(t => wobble({ x: 10 + 300 * t, y: 20 + 30 * Math.sin(t * Math.PI) }, t, 0.3));
  const { candidates } = quickShapeCandidates(stroke);
  const kinds = candidates.map(c => c.kind);
  for (const kind of ['line', 'arc', 'curve'] as QuickShapeKind[]) assert.ok(kinds.includes(kind), kinds.join());
  assert.equal(new Set(kinds).size, kinds.length);
  const onlyLines = quickShapeCandidates(stroke, { enabled: new Set<QuickShapeKind>(['line']) });
  assert.deepEqual(onlyLines.candidates.map(c => c.kind), ['line']);
  const closed = quickShapeCandidates(pts(t => wobble({ x: 200 + 140 * Math.cos(t * 2 * Math.PI), y: 200 + 70 * Math.sin(t * 2 * Math.PI) }, t)));
  const closedKinds = closed.candidates.map(c => c.kind);
  assert.equal(closed.primary?.kind, 'ellipse');
  for (const kind of ['rectangle', 'square', 'circle'] as QuickShapeKind[]) assert.ok(closedKinds.includes(kind), closedKinds.join());
  assert.ok(closed.candidates.every(c => isClosedQuickShapeKind(c.kind)));
});

test('sensitivity maps 50 to the tuned default', () => {
  near(quickShapeToleranceFor(50), 1);
  assert.ok(quickShapeToleranceFor(0) < 1 && quickShapeToleranceFor(100) > 1);
});

test('arc through three points keeps its midpoint', () => {
  const arc = arcThroughPoints({ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 })!;
  near(arc.radius, 50);
  const mid = arcMidpoint(arc);
  near(mid.x, 50); near(mid.y, -50);
  const other = arcThroughPoints({ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 })!;
  const m2 = arcMidpoint(other);
  near(m2.y, 50);
});

test('affine: a stretched circle becomes an ellipse, a skewed rectangle a quadrilateral', () => {
  const circle: QuickShapeCandidate = { kind: 'circle', center: { x: 0, y: 0 }, radius: 10, rotation: 0, score: 1 };
  const e = transformQuickShape(circle, { a: 2, b: 0, c: 0, d: 1, e: 5, f: 0 });
  assert.equal(e.kind, 'ellipse');
  if (e.kind === 'ellipse') { near(Math.max(e.rx, e.ry), 20); near(Math.min(e.rx, e.ry), 10); near(e.center.x, 5); }
  const same = transformQuickShape(circle, { a: 0, b: 2, c: -2, d: 0, e: 0, f: 0 });
  assert.equal(same.kind, 'circle');
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 150, y: 75 }, width: 300, height: 150, rotation: 0, score: 1,
    corners: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }],
  };
  assert.equal(transformQuickShape(rect, { a: 1, b: 0, c: 0.5, d: 1, e: 0, f: 0 }).kind, 'quadrilateral');
  assert.equal(transformQuickShape(rect, { a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 }).kind, 'rectangle');
});

test('ellipse axis drag keeps the opposite end, or the centre when anchored', () => {
  const ellipse: QuickShapeCandidate = { kind: 'ellipse', center: { x: 0, y: 0 }, rx: 40, ry: 20, rotation: 0, score: 1 };
  const moved = dragQuickShapeNode(ellipse, 'a0', { x: 60, y: 5 });
  assert.equal(moved.kind, 'ellipse');
  if (moved.kind === 'ellipse') { near(moved.rx, 50); near(moved.center.x, 10); near(moved.ry, 20); }
  const anchored = dragQuickShapeNode(ellipse, 'a1', { x: 3, y: 30 }, { centerAnchor: true });
  if (anchored.kind === 'ellipse') { near(anchored.ry, 30); near(anchored.center.y, 0); }
  const centre = dragQuickShapeNode(ellipse, 'center', { x: 7, y: 9 });
  assert.deepEqual(quickShapeCenter(centre), { x: 7, y: 9 });
  assert.ok(quickShapeNodes(ellipse).some(n => n.role === 'center'));
});

test('rectangle corner drag keeps the opposite corner; a square stays square', () => {
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 50, y: 25 }, width: 100, height: 50, rotation: 0, score: 1,
    corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
  };
  const r = dragQuickShapeNode(rect, 'n2', { x: 150, y: 80 });
  if (r.kind === 'rectangle') { near(r.corners[0].x, 0); near(r.corners[0].y, 0); near(r.width, 150); near(r.height, 80); }
  const sq = dragQuickShapeNode({ ...rect, kind: 'square', width: 50, height: 50, center: { x: 25, y: 25 }, corners: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] }, 'n2', { x: 120, y: 70 });
  if (sq.kind === 'square') { near(sq.width, sq.height); near(sq.width, 120); }
});

test('frame: rotate the frame alone, then scaling stretches along the turned axis', () => {
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 0, y: 0 }, width: 100, height: 100, rotation: 0, score: 1,
    corners: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }],
  };
  const frame = quickShapeFrame(rect, 0);
  near(frame.width, 100);
  const turned = dragQuickShapeFrame(rect, 0, 'rotate', { x: 0, y: -80 }, { x: 80, y: 0 }, { frameOnly: true });
  assert.equal(turned.shape, rect);
  near(turned.frameRotation, Math.PI / 2);
  const tilted = dragQuickShapeFrame(rect, Math.PI / 4, 'e', { x: 0, y: 0 }, { x: 0, y: 0 });
  // Grabbing the east handle at its own position changes nothing
  const f45 = quickShapeFrame(rect, Math.PI / 4);
  const east = { x: f45.center.x + Math.cos(Math.PI / 4) * f45.width / 2, y: f45.center.y + Math.sin(Math.PI / 4) * f45.width / 2 };
  const stretched = dragQuickShapeFrame(rect, Math.PI / 4, 'e', east, { x: east.x + 40, y: east.y + 40 });
  assert.equal(tilted.shape.kind, 'rectangle');
  assert.equal(stretched.shape.kind, 'quadrilateral', 'a square stretched along its diagonal is a rhombus');
  const both = dragQuickShapeFrame(rect, 0, 'rotate', { x: 0, y: -80 }, { x: 80, y: 0 });
  assert.equal(both.shape.kind, 'rectangle');
  if (both.shape.kind === 'rectangle') near(Math.abs(Math.cos(both.shape.rotation)), 0, 1e-9);
});

test('circle frame scaling stays round', () => {
  const circle: QuickShapeCandidate = { kind: 'circle', center: { x: 0, y: 0 }, radius: 50, rotation: 0, score: 1 };
  const frame = quickShapeFrame(circle, 0);
  const r = dragQuickShapeFrame(circle, 0, 'e', { x: frame.width / 2, y: 0 }, { x: frame.width / 2 + 50, y: 0 });
  assert.equal(r.shape.kind, 'circle');
});

test('new kinds sample into dabs', () => {
  const curve: QuickShapeCandidate = { kind: 'curve', points: [{ x: 0, y: 0 }, { x: 50, y: 40 }, { x: 100, y: 0 }], score: 1 };
  const samples = sampleQuickShapePoints(curve, 2);
  assert.ok(samples.length > 40);
  near(samples[0].x, 0); near(samples.at(-1)!.x, 100, 1e-6);
  const poly: QuickShapeCandidate = { kind: 'polyline', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], score: 1 };
  const ps = sampleQuickShapePoints(poly, 1);
  assert.deepEqual([ps.at(-1)!.x, ps.at(-1)!.y], [10, 10]);
});
