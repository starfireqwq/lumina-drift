import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodePngToRgba } from '../src/engine/oraCodecCore';
import { channelFormat } from './cleanup-and-autocolor-quality-helpers.mts';
import { simplifySketchJunctions } from '../src/engine/sketchCrossings';
import { type CleanStroke, SketchCleanupPipeline } from '../src/engine/sketchCleanup';
import { fitCornerPreservingStrokes } from '../src/engine/cleanLineCore';

const line = (x: number, y: number, u: number, v: number) =>
  fitCornerPreservingStrokes([
    {
      closed: false,
      points: [
        { x, y },
        { x: u, y: v },
      ].map((p) => ({ ...p, a: 1, corner: false, halfWidth: 1, baseRelWidth: 1 })),
    },
  ])[0];
const nodes = (s: CleanStroke[]) => s.reduce((n, c) => n + c.anchors.length, 0);
const blank = () => new Uint8Array(96 * 96 * 4);
test('rejoin two editable paths at a broad crossing but keep unsupported forks', () => {
  const forks = () => [
    line(48, 43, 48, 53),
    line(23, 18, 48, 43),
    line(48, 43, 73, 18),
    line(48, 53, 23, 78),
    line(73, 78, 48, 53),
  ];
  const ink = blank();
  assert.equal(simplifySketchJunctions(forks(), ink, 96, 1).length, 5);
  for (let y = 0; y < 96; y++)
    for (let x = 0; x < 96; x++)
      if (Math.min(Math.abs(x - y), Math.abs(x + y - 96)) < 6) ink[4 * (y * 96 + x) + 3] = 180;
  const opened = simplifySketchJunctions(forks(), ink, 96, 1);
  assert.equal(opened.length, 2);
  assert.equal(nodes(opened), 6);
  for (const s of opened) {
    const [a, b, c] = s.anchors;
    assert.ok(Math.abs(b.x - 48) < 0.5 && Math.abs(b.y - 48) < 0.5);
    assert.ok((a.x - 48) * (c.x - 48) < 0 && (a.y - 48) * (c.y - 48) < 0);
  }
  const colored = forks();
  colored[2].color = '#cc3300';
  assert.equal(simplifySketchJunctions(colored, ink, 96, 1).length, 5);
});
test('remove a redundant straight anchor without joining parallel lines, corners or branching points', () => {
  const strokes = [line(4, 4, 24, 4), line(44, 4, 24, 4), line(44, 4, 44, 40), line(4, 8, 44, 8)];
  const result = simplifySketchJunctions(strokes, blank(), 96, 1);
  assert.equal(nodes(result), 6);
  const branch = simplifySketchJunctions([line(4, 4, 24, 4), line(24, 4, 44, 4), line(24, 4, 24, 38)], blank(), 96, 1);
  assert.equal(nodes(branch), 5);
  assert.ok(branch.some((s) => s.anchors[1]?.x === 24 && s.anchors[1]?.y === 4));
});
const dir = process.env.LD107_REAL_DIR;
test('hair crossing has independent paths instead of a shared bridge', { skip: !dir }, async () => {
  const src = channelFormat(await decodePngToRgba(await readFile(join(dir!, 'draft28.png'))), true);
  const result = new SketchCleanupPipeline().run({ ...src, sourceFingerprint: '28' }, {});
  const anchors = nodes(result.strokes);
  console.log('drawing 28', result.strokes.length, anchors);
  assert.ok(anchors < 1100 && anchors > 750);
  const at = (x: number, y: number) =>
    result.strokes.filter((s) => s.anchors.some((a) => Math.hypot(a.x - x, a.y - y) < 1.5));
  for (const [x, y] of [
    [1075, 625],
    [1070, 651],
    [1100, 667],
  ]) {
    const crossing = at(x, y);
    assert.ok(crossing.length >= 2 && crossing.length <= 4);
    assert.equal(at(x, y - 5).filter((s) => s.anchors.some((a) => Math.hypot(a.x - x, a.y - y - 5) < 2)).length, 0);
  }
});
