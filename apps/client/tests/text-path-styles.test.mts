import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTextMeta } from '@atelier/shared';
import { placeOnPath, simplifyDrawnPath, smoothPath, textPathPolyline, TEXT_PATH_BASELINE } from '../src/engine/textPath.ts';
import { BUILT_IN_TEXT_STYLES, captureTextStyle, normalizeSavedTextStyles, textStylePatch } from '../src/engine/textStylePresets.ts';

const near = (a: number, b: number, eps = 0.5) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('arc path is as long as the text and arches up for positive bend', () => {
  const line = textPathPolyline({ kind: 'arc', bend: 50, offset: 0, shift: 0 }, 400, 40);
  near(line.total, 400, 1);
  const start = placeOnPath(line, 0);
  const mid = placeOnPath(line, 200);
  near(start.x, line.points[0].x, 0.01);
  assert.ok(mid.y < start.y, 'middle is higher than the ends');
  near(mid.angle, 0, 0.02);
  near(mid.y, 40 * TEXT_PATH_BASELINE, 0.5);
  const down = textPathPolyline({ kind: 'arc', bend: -50, offset: 0, shift: 0 }, 400, 40);
  assert.ok(placeOnPath(down, 200).y > placeOnPath(down, 0).y, 'negative bend smiles');
});

test('zero bend is a straight baseline and the ends carry straight on', () => {
  const line = textPathPolyline({ kind: 'arc', bend: 0, offset: 0, shift: 0 }, 300, 20);
  assert.equal(line.points.length, 2);
  const past = placeOnPath(line, 350);
  near(past.x, 350, 0.01);
  near(past.angle, 0, 1e-6);
  near(placeOnPath(line, -10).x, -10, 0.01);
});

test('circle goes all the way round: the text plus a one-em gap', () => {
  const line = textPathPolyline({ kind: 'circle', bend: 100, offset: 0, shift: 0 }, 600, 30);
  assert.equal(line.closed, true);
  near(line.total, 630, 2);
  const first = line.points[0];
  const last = line.points[line.points.length - 1];
  assert.ok(Math.hypot(first.x - last.x, first.y - last.y) < 0.01, 'the loop closes');
});

test('custom path uses the drawn points; simplify and smooth keep the ends', () => {
  const drawn = Array.from({ length: 200 }, (_, i) => ({ x: i, y: (i % 2) * 3 }));
  const simple = simplifyDrawnPath(drawn, 4, 20);
  assert.ok(simple.length <= 20);
  assert.deepEqual(simple[0], drawn[0]);
  assert.deepEqual(simple[simple.length - 1], drawn[drawn.length - 1]);
  const smooth = smoothPath(simple);
  assert.deepEqual(smooth[0], simple[0]);
  const line = textPathPolyline({ kind: 'custom', bend: 0, offset: 0, shift: 0, points: smooth.flatMap((p) => [p.x, p.y]) }, 100, 20);
  near(line.points[0].x, 0, 0.01);
});

test('text meta keeps a valid path and drops a custom one without points', () => {
  const base = { content: 'abc', x: 0, y: 0, vertical: false, fontFamily: 'x', fontSize: 20, color: '#000000', strokeColor: '#ffffff', strokeWidth: 0, lineHeight: 1.2 };
  const kept = normalizeTextMeta({ ...base, path: { kind: 'wave', bend: 300, offset: 5, shift: -2 } });
  assert.deepEqual(kept?.path, { kind: 'wave', bend: 100, offset: 5, shift: -2 });
  assert.equal(normalizeTextMeta({ ...base, path: { kind: 'custom', bend: 0 } })?.path, null);
  assert.deepEqual(normalizeTextMeta({ ...base, path: { kind: 'custom', points: [0, 0, 10, 0, 20] } })?.path?.points, [0, 0, 10, 0]);
  assert.equal(normalizeTextMeta(base)?.path, undefined);
});

test('styles: built-ins clear per-character runs, saved ones are cleaned', () => {
  const patch = textStylePatch(BUILT_IN_TEXT_STYLES[0]);
  assert.ok('runs' in patch && patch.runs === undefined);
  assert.equal(patch.align, 'center');
  const meta = { content: 'a', x: 1, y: 2, vertical: true, fontFamily: 'f', fontSize: 30, color: '#123456', strokeColor: '#ffffff', strokeWidth: 2, lineHeight: 1.4 };
  const style = captureTextStyle(meta);
  assert.equal(style.fontSize, 30);
  assert.equal(style.vertical, true);
  assert.equal((style as Record<string, unknown>).content, undefined);
  const saved = normalizeSavedTextStyles([{ id: 'a', name: 'Mine', style: { fontSize: 9999, color: 'nope', align: 'end' } }, { id: 'a', style: { bold: true } }, { style: {} }]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].style.fontSize, 1000);
  assert.equal(saved[0].style.color, undefined);
  assert.equal(saved[0].style.align, 'end');
});

test('path mapper puts the caret and clicks on the characters along the path', async () => {
  const { textPathMapper, pathIndexAt } = await import('../src/engine/textPath.ts');
  const layout = { width: 300, lines: [{ y: 0 }] };
  const meta = { fontSize: 20, path: { kind: 'arc' as const, bend: 60, offset: 0, shift: 0 } };
  const mapper = textPathMapper(meta, layout);
  const glyphs = Array.from({ length: 10 }, (_, i) => ({ index: i, length: 1, x: i * 30, y: 0, w: 30, h: 20 }));
  // A glyph's own baseline point lands on the path
  const onPath = mapper.map(150, 150, mapper.base0);
  const place = mapper.placeAt(150);
  near(onPath.x, place.x, 1e-6);
  near(onPath.y, place.y, 1e-6);
  // Clicking just left / right of glyph 4's centre on the curve gives index 4 / 5
  const c = mapper.map(135, 135, 10);
  const tx = Math.cos(c.angle), ty = Math.sin(c.angle);
  assert.equal(pathIndexAt(glyphs, mapper, c.x - tx * 3, c.y - ty * 3, 10), 4);
  assert.equal(pathIndexAt(glyphs, mapper, c.x + tx * 3, c.y + ty * 3, 10), 5);
  assert.equal(pathIndexAt([], mapper, 0, 0, 7), 7);
});
