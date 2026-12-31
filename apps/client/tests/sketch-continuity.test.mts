import { test } from 'node:test';
import assert from 'node:assert/strict';
import { continueSketch } from '../src/engine/sketchContinuity';
import { alignSketchJunctions, deduplicateSlivers } from '../src/engine/sketchJunctions';
import { fitCornerPreservingStrokes, type Centerline } from '../src/engine/cleanLineCore';

function path(...pairs: number[][]): Centerline {
  return {
    closed: false,
    points: pairs.map(([x, y, joint = 0, a = 0.4]) => ({
      x,
      y,
      joint,
      a,
      halfWidth: 1,
      baseRelWidth: 1,
      corner: false,
    })),
  };
}
const blank = () => new Uint8Array(128 * 128 * 4);
const repair = (lines: Centerline[], gap = 4, ink = blank()) => continueSketch(lines, ink, 128, gap, 64, 25, 1);

test('faint pigment reconnects numbered tips in either order without changing the trace', () => {
  const ink = blank();
  for (let x = 30; x <= 40; x++) ink[(128 * 32 + x) * 4 + 3] = 25;
  for (const flipA of [false, true])
    for (const flipB of [false, true]) {
      const a = path([4, 32, 1], [30, 32, 2]),
        b = path([40, 32, 3], [78, 32, 4]);
      if (flipA) a.points.reverse();
      if (flipB) b.points.reverse();
      const lines = [a, b],
        prior = structuredClone(lines);
      assert.equal(repair(lines).length, 2);
      assert.equal(repair(lines, 0, ink).length, 2);
      const out = repair(lines, 4, ink);
      assert.equal(out.length, 1);
      assert.deepEqual(
        out[0].points.map((p) => p.x),
        [4, 30, 40, 78],
      );
      assert.deepEqual(lines, prior);
    }
});

test('a missing pointed bend uses the forward intersection and keeps the miter', () => {
  const joined = repair([path([10, 35], [29, 16]), path([35, 16], [54, 35])], 6);
  assert.equal(joined.length, 1);
  const corner = joined[0].points.find((p) => p.corner)!;
  assert.deepEqual([corner.x, corner.y], [32, 13]);
  const [stroke] = fitCornerPreservingStrokes(joined, 0.7);
  assert.equal(stroke.lineJoin, 'miter');
  assert.ok(stroke.anchors.some((p) => p.x === 32 && p.y === 13));
});

test('three converging tips land on the same T without joining neighboring parallel strands', () => {
  const arms = [path([10, 40], [35, 40]), path([45, 40], [80, 40]), path([40, 45], [40, 80])];
  const out = repair(arms, 6);
  assert.equal(out.length, 3);
  for (const line of out) assert.ok(line.points.some((p) => p.x === 40 && p.y === 40 && p.corner));
  assert.equal(repair([path([5, 20], [30, 20]), path([38, 23], [80, 23])], 12).length, 2);
});
test('short faint whiskers disappear while dark lashes, interior strokes and rings survive', () => {
  const lash = path([24, 5, 0, 0.92], [29, 7, 0, 0.8]);
  const ring = path([45, 20], [48, 22], [45, 24], [42, 22]);
  ring.closed = true;
  const weak = path([2, 80], [6, 80]);
  const body = path([16, 20], [16, 40], [16, 65]);
  const spur = path([16, 40], [23, 40]);
  assert.deepEqual(repair([lash, ring, weak, body, spur], 0), [lash, ring, body]);
  assert.equal(continueSketch([weak], blank(), 128, 0, 64, 0, 1).length, 1);
});

test('thin duplicate edges between junctions collapse but a separate pupil survives', () => {
  const a = path([2, 30, 1], [21, 30], [40, 30, 2]);
  const b = path([40, 30, 2], [20, 32], [2, 30, 1]);
  const arc = path([2, 30, 1], [20, 44], [40, 30, 2]);
  assert.deepEqual(deduplicateSlivers([a, b, arc], 2), [a, arc]);
});

test('continuing arcs align across a T without moving its transverse arm or node', () => {
  const strokes = fitCornerPreservingStrokes(
    [path([5, 29], [30, 30]), path([30, 30], [55, 29]), path([30, 30], [30, 60])],
    0.6,
  );
  const stem = structuredClone(strokes[2]);
  alignSketchJunctions(strokes);
  const a = strokes[0].anchors.at(-1)!,
    b = strokes[1].anchors[0];
  assert.deepEqual([a.x, a.y, b.x, b.y], [30, 30, 30, 30]);
  assert.equal(a.cp1y, 30);
  assert.equal(b.cp2y, 30);
  assert.deepEqual(strokes[2], stem);
});

test('a light pencil is captured without joining it to the parallel contour', async () => {
  const { SketchCleanupPipeline } = await import('../src/engine/sketchCleanup');
  const rgba = blank();
  for (let x = 8; x < 120; x++) for (const y of [30, 40]) rgba[4 * (128 * y + x) + 3] = 32;
  const pipe = new SketchCleanupPipeline();
  const src = { sourceFingerprint: 'faint', width: 128, height: 128, rgba };
  const r = pipe.run(src);
  assert.equal(r.strokes.length, 2);
  for (let x = 10; x < 118; x++) {
    assert.ok(r.rgba[(128 * 30 + x) * 4 + 3] > 0);
    assert.equal(r.rgba[(128 * 35 + x) * 4 + 3], 0);
  }
  assert.equal(pipe.run(src, { faintLineBoost: 0 }).strokes.length, 0);
  assert.equal(pipe.run(src).strokes.length, 2);
});
