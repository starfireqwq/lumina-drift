import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fitPointsToBezier, insertVectorAnchor, renderVectorStrokeToCanvas, sampleVectorStroke, setVectorAnchorCount, simplifyVectorStroke, vectorSimplifyTolerance,
  type VectorStroke,
} from '@atelier/shared';
import {
  bendSegment, changedParts, cleanVectorCleanup, createPreviewStore, evenWidth, hitTestNodes, keepClosed, moveAnchor, nearestOnStroke, shownHandles, withBounds,
} from '../src/engine/vectorEditing.ts';

const curve = (n = 160): VectorStroke => withBounds({
  id: 's', layerId: 'l', color: '#000000', baseWidth: 6, opacity: 1, closed: false, createdAt: 0,
  anchors: fitPointsToBezier(Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return { x: 100 + 900 * t, y: 400 + 200 * Math.sin(t * Math.PI * 2), pressure: 0.3 + 0.6 * Math.sin(Math.PI * t) };
  }), 6),
  bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
} as VectorStroke);

/** Farthest any point of a is from the line of b */
const apart = (a: VectorStroke, b: VectorStroke) =>
  Math.max(...sampleVectorStroke(a).map((p) => nearestOnStroke(b, p).distance));

test('a see-through line is painted once, so its parts do not darken each other', () => {
  const paint = (opacity: number) => {
    const calls: string[] = [];
    let signedArea = 0;
    let shape: Array<[number, number]> = [];
    const ctx = {
      save() {}, restore() {}, beginPath() { calls.push('begin'); }, bezierCurveTo() {}, arc() {},
      moveTo(x: number, y: number) { shape = [[x, y]]; },
      lineTo(x: number, y: number) { shape.push([x, y]); },
      closePath() {
        const area = shape.reduce((sum, [x, y], i) => {
          const [nx, ny] = shape[(i + 1) % shape.length];
          return sum + x * ny - nx * y;
        }, 0);
        assert.ok(area > 0, 'wound like the round ends, so overlaps never cancel out');
        signedArea += area / 2;
      },
      stroke() { calls.push('stroke'); }, fill() { calls.push('fill'); },
    };
    renderVectorStrokeToCanvas(ctx as unknown as CanvasRenderingContext2D, { ...curve(), opacity });
    return { calls, signedArea };
  };
  const pale = paint(0.5);
  assert.deepEqual(pale.calls, ['begin', 'fill']);
  assert.ok(pale.signedArea > 1000);
  assert.ok(paint(1).calls.filter((call) => call === 'stroke').length > 1, 'solid lines are drawn as before');
});

test('a drawn line keeps far fewer points and the same shape', () => {
  const full = curve();
  const line = simplifyVectorStroke(full, { tolerance: vectorSimplifyTolerance(6, 'medium'), widthTolerance: 0.5 });
  assert.ok(line.anchors.length * 2 < full.anchors.length, `${full.anchors.length} -> ${line.anchors.length}`);
  assert.ok(apart(full, line) < 2);
});

test('the point count goes down to what was asked and up without moving the line', () => {
  const full = curve();
  const few = setVectorAnchorCount(full, 6);
  assert.equal(few.anchors.length, 6);
  assert.deepEqual([few.anchors[0].x, few.anchors[5].x], [full.anchors[0].x, full.anchors.at(-1)!.x]);
  const many = setVectorAnchorCount(few, 25);
  assert.equal(many.anchors.length, 25);
  assert.ok(apart(many, few) < 0.5 && apart(few, many) < 0.5);
  assert.equal(setVectorAnchorCount(full, full.anchors.length), full);
});

test('adding a point leaves the shape as it is', () => {
  const line = setVectorAnchorCount(curve(), 8);
  const more = insertVectorAnchor(line, 3, 0.3);
  assert.equal(more.anchors.length, 9);
  assert.ok(apart(more, line) < 0.5);
});

test('handles stay reachable next to their anchor, and none are offered before a line is picked', () => {
  const line = setVectorAnchorCount(curve(), 40); // crowded: handles only a few px long
  const at = 20;
  assert.deepEqual(shownHandles(line, -1, 30), []);
  const handles = shownHandles(line, at, 30);
  assert.equal(handles.length, 4);
  for (const h of handles) {
    const a = line.anchors[h.index];
    assert.ok(Math.hypot(h.x - a.x, h.y - a.y) >= 29.9);
  }
  const own = handles.find((h) => h.index === at && h.handle === 'cp2')!;
  assert.deepEqual(hitTestNodes([line], own, 9, 's', at, 30), { strokeId: 's', index: at, handle: 'cp2' });
  const a = line.anchors[at];
  assert.equal(hitTestNodes([line], a, 9, 's', at, 30)?.handle, 'anchor');
});

test('dragging the line bends it through the pointer and keeps its points', () => {
  const line = setVectorAnchorCount(curve(), 8);
  const at = nearestOnStroke(line, { x: (line.anchors[3].x + line.anchors[4].x) / 2, y: (line.anchors[3].y + line.anchors[4].y) / 2 });
  const before = sampleVectorStroke(line);
  const [a, b] = [line.anchors[at.seg], line.anchors[at.seg + 1]];
  const point = (s: VectorStroke) => {
    const [p, q] = [s.anchors[at.seg], s.anchors[at.seg + 1]];
    const u = 1 - at.t;
    const f = (k: 'x' | 'y') => u ** 3 * p[k] + 3 * u * u * at.t * (k === 'x' ? p.cp2x! : p.cp2y!) + 3 * u * at.t ** 2 * (k === 'x' ? q.cp1x! : q.cp1y!) + at.t ** 3 * q[k];
    return { x: f('x'), y: f('y') };
  };
  const bent = bendSegment(line, at.seg, at.t, 40, -25);
  assert.ok(before.length > 0);
  assert.ok(Math.abs(point(bent).x - point(line).x - 40) < 0.5 && Math.abs(point(bent).y - point(line).y + 25) < 0.5);
  assert.deepEqual([bent.anchors[at.seg].x, bent.anchors[at.seg + 1].y], [a.x, b.y]);
});

test('only the stretch around a moved point is redrawn', () => {
  const line = setVectorAnchorCount(curve(), 12);
  const moved = moveAnchor(line, 6, { x: line.anchors[6].x + 10, y: line.anchors[6].y });
  const [was, now] = changedParts(line, moved)!;
  assert.deepEqual([was.anchors.length, now.anchors.length], [3, 3]);
  assert.equal(changedParts(line, { ...line }), null);
  assert.equal(changedParts(line, { ...line, color: '#ff0000' })![0], line);
});

test('a closed line stays closed when its joint is moved', () => {
  const open = setVectorAnchorCount(curve(), 6);
  const ring = withBounds({ ...open, closed: true, anchors: [...open.anchors, { ...open.anchors[0] }] });
  const moved = keepClosed(ring, moveAnchor(ring, 0, { x: 50, y: 60 }), 0);
  assert.deepEqual([moved.anchors.at(-1)!.x, moved.anchors.at(-1)!.y], [50, 60]);
});

test('even width removes the pressure; an even line is left alone', () => {
  const even = evenWidth(curve());
  assert.ok(even.anchors.every((a) => a.width === 6));
  assert.equal(evenWidth(even), even);
});

test('settings saved before these options existed keep pressure on and the normal point count', () => {
  const old = cleanVectorCleanup({ strength: 'high', autoConnect: true, connectTolerance: 8 });
  assert.deepEqual([old.pressure, old.points, old.strength], [true, 'normal', 'high']);
  assert.deepEqual([cleanVectorCleanup({ pressure: false, points: 'few' }).pressure, cleanVectorCleanup({ points: 'zzz' }).points], [false, 'normal']);
});

test('the preview tells its listeners only about changes', () => {
  const store = createPreviewStore();
  let calls = 0;
  const off = store.subscribe(() => calls++);
  const line = curve();
  store.set(line); store.set(line); store.set(null);
  off();
  store.set(line);
  assert.equal(calls, 2);
});
