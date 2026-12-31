import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Centerline } from '../src/engine/cleanLineCore';
import { takeSketchDetails, filterSketchDetails, faintInkDensity } from '../src/engine/sketchDetails';
import {
  pruneFaintBranches,
  landTapers,
  collapseInkKnots,
  trimInkTriangles,
  trimOverruns,
} from '../src/engine/sketchSeams';
import { SketchCleanupPipeline } from '../src/engine/sketchCleanup';
import { decodePngToRgba } from '../src/engine/oraCodecCore';
import { channelFormat, type Image } from './cleanup-and-autocolor-quality-helpers.mts';

function line(...coords: number[][]): Centerline {
  return {
    closed: false,
    points: coords.map(([x, y, a = 0.4, joint = 0]) => ({
      x,
      y,
      a,
      joint,
      corner: false,
      halfWidth: 1,
      baseRelWidth: 1,
    })),
  };
}

test('point marks and paired faint strokes survive widening, single specks do not become strokes', () => {
  const pixels = new Uint8Array(64 * 64 * 4);
  const draw = (x: number, y: number, a: number) => {
    pixels[4 * (y * 64 + x) + 3] = a;
  };
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) draw(8 + i, 8 + j, 175);
  for (let x = 10; x < 18; x++) {
    draw(x, 39, 100);
    draw(x + 12, 38, 107);
  }
  draw(34, 41, 255);
  const prior = pixels.slice();
  const { details, body } = takeSketchDetails(pixels, 64, 64, 64, 1);
  assert.deepEqual(pixels, prior);
  assert.equal(details.length, 3);
  assert.equal(body[4 * (39 * 64 + 12) + 3], 0);
  assert.deepEqual(filterSketchDetails(details, [], 64, 1, 2), details);
  assert.equal(filterSketchDetails([details[1]], [], 64, 1, 2).length, 0);
});

test('a pale echo alongside a long contour is pruned without swallowing the crossing mark', () => {
  const base = line(...Array.from({ length: 42 }, (_, x) => [x, 32, 0.9]));
  const echo = line([15, 35], [25, 35]),
    cross = line([18, 28], [18, 39]);
  for (const mark of [echo, cross])
    assert.deepEqual(filterSketchDetails([mark], [base], 64, 1, 2), mark === echo ? [] : [cross]);
});

test('local ink density responds to a crowded patch without changing distant strands', () => {
  const p = new Uint8Array(96 * 96 * 4);
  for (let x = 0; x < 96; x++)
    for (let y = 0; y < 96; y++) if ((x < 35 && y < 35 && x % 2 === 0) || y === 78) p[(96 * y + x) * 4 + 3] = 85;
  const at = faintInkDensity(p, 96, 96, 1);
  assert.equal(at(18, 18), 1);
  assert.equal(at(61, 78), 0);
});

test('a taper terminates at an editable fork, a parallel lane stays open', () => {
  const lane = (dy: number) => line(...Array.from({ length: 35 }, (_, i) => [30 + i * 2, 45 - i * dy]));
  const trunk = line(...Array.from({ length: 71 }, (_, i) => [2 * i, 50]));
  const branch = lane(0.55),
    source = [trunk, branch],
    prior = structuredClone(source);
  const result = landTapers(source, 12, 1);
  assert.deepEqual(source, prior);
  assert.equal(result.length, 3);
  assert.ok(result.every((l) => l.points.some((p) => p.x === 30 && p.y === 50)));
  assert.deepEqual(landTapers(source, 0, 1), prior);
  assert.deepEqual(landTapers([trunk, lane(0)], 12, 1), [trunk, lane(0)]);
});

test('an ink-filled junction can collapse, an isolated ring and an unpainted opening remain', () => {
  const ring = [line([30, 30], [36, 30]), line([30, 30], [33, 35]), line([33, 35], [36, 30])];
  const paths = [line([2, 30], [30, 30]), ...ring, line([36, 30], [80, 30])];
  const ink = new Uint8Array(96 * 96 * 4);
  assert.deepEqual(collapseInkKnots(paths, ink, 96, 2), paths);
  for (let y = 28; y < 37; y++) for (let x = 28; x < 39; x++) ink[4 * (y * 96 + x) + 3] = 130;
  assert.deepEqual(collapseInkKnots(ring, ink, 96, 2), ring);
  const clean = collapseInkKnots(paths, ink, 96, 2);
  assert.equal(clean.length, 2);
  assert.deepEqual(clean[0].points.at(-1), clean[1].points[0]);
});

test('a supported V is distinct from a spur with a direct underlying line', () => {
  const paths = [line([4, 24], [30, 24]), line([30, 24], [33, 30]), line([33, 30], [36, 24]), line([36, 24], [68, 24])];
  assert.deepEqual(trimInkTriangles(paths, 2), paths);
  const base = line([30, 24], [36, 24]);
  assert.deepEqual(trimInkTriangles([...paths, base], 2), [paths[0], paths[3], base]);
});

test('only paired low-pressure overruns are trimmed and a T is intact', () => {
  const a = line([12, 30], [60, 30, 0.5, 1], [64, 30]),
    b = line([60, 2], [60, 30, 0.5, 1], [60, 35]);
  const c = line([60, 2], [60, 30, 0.5, 1]);
  assert.deepEqual(trimOverruns([a, c], 1), [a, c]);
  assert.deepEqual(
    trimOverruns([a, b], 1).map((l) => l.points.length),
    [2, 2],
  );
  b.points[2].a = 1;
  assert.deepEqual(trimOverruns([a, b], 1), [a, b]);
});

type Box = [number, number, number, number];
function ink(im: Image, x: number, y: number) {
  const i = (y * im.width + x) * 4;
  return im.rgba[i + 3] >= 72 && im.rgba[i + 2] < 100;
}
function count(im: Image, [x, y, x1, y1]: Box) {
  let n = 0;
  for (let j = y; j <= y1; j++) for (let i = x; i <= x1; i++) if (ink(im, i, j)) n++;
  return n;
}
function groups(im: Image, [x, y, x1, y1]: Box) {
  const seen = new Set<number>();
  const result: number[][] = [];
  for (let j = y; j <= y1; j++)
    for (let i = x; i <= x1; i++) {
      const id = j * im.width + i;
      if (!ink(im, i, j) || seen.has(id)) continue;
      seen.add(id);
      const stack = [id];
      let a = i,
        b = i,
        c = j,
        d = j,
        n = 0;
      while (stack.length) {
        const p = stack.pop()!,
          u = p % im.width,
          v = Math.floor(p / im.width);
        a = Math.min(u, a);
        b = Math.max(u, b);
        c = Math.min(v, c);
        d = Math.max(v, d);
        n++;
        for (let t = Math.max(v - 1, y); t <= Math.min(v + 1, y1); t++)
          for (let r = Math.max(u - 1, x); r <= Math.min(u + 1, x1); r++) {
            const k = t * im.width + r;
            if (ink(im, r, t) && !seen.has(k)) {
              seen.add(k);
              stack.push(k);
            }
          }
      }
      if (n > 1) result.push([a, c, b, d, n]);
    }
  return result;
}
function wing(im: Image) {
  const profile: number[] = [];
  for (let x = 60; x <= 490; x++) {
    let y = 480;
    while (y < 850 && !ink(im, x, y)) y++;
    if (y === 850) throw new Error('missing wing at ' + x);
    profile.push(y);
  }
  return profile;
}
function compareArc(im: Image, hand: Image) {
  const p = wing(im),
    h = wing(hand);
  const diff = p.map((y, i) => Math.abs(y - h[i]));
  const step = p.slice(1).map((y, i) => Math.abs(y - p[i]));
  return {
    max: Math.max(...diff),
    mae: +(diff.reduce((n, d) => n + d, 0) / diff.length).toFixed(3),
    step: Math.max(...step),
  };
}

test('a faint terminal spur needs two stronger neighbors before removal', () => {
  const trunk = line(...Array.from({ length: 20 }, (_, i) => [i, 50, 0.75]));
  const extension = line([19, 50, 0.7], [35, 50, 0.7]),
    spur = line([19, 50, 0.12], [20, 56, 0.16]);
  assert.deepEqual(pruneFaintBranches([trunk, extension, spur], 12), [trunk, extension]);
  assert.deepEqual(pruneFaintBranches([trunk, spur], 12), [trunk, spur]);
  spur.points[1].a = 0.8;
  assert.deepEqual(pruneFaintBranches([trunk, extension, spur], 12), [trunk, extension, spur]);
});

// Private drawings stay outside version control. Supply the unmodified previous
// review folder (draftN, newN and clean2) to reproduce the pixel checks.
const dir = process.env.LD107_MATCH_DIR;
const loadImage = async (name: string) => decodePngToRgba(await readFile(join(dir!, name + '.png')));
async function current(frame: number) {
  const src = channelFormat(await loadImage('draft' + frame), true);
  const before = src.rgba.slice();
  const out = new SketchCleanupPipeline().run({ ...src, sourceFingerprint: String(frame) }, {});
  assert.deepEqual(src.rgba, before);
  return { ...src, rgba: out.rgba };
}

test(
  'paired drawing retains facial features, removes spurious ink and repairs local connections',
  { skip: !dir },
  async () => {
    const [im, prev, hand] = await Promise.all([current(2), loadImage('new2'), loadImage('clean2')]);
    const nose: Box = [744, 842, 755, 858],
      mouth: Box = [706, 885, 733, 896];
    assert.equal(count(prev, nose), 0);
    assert.ok(count(hand, nose) > 0 && count(im, nose) > 10);
    assert.equal(groups(im, mouth).length, 2);
    assert.equal(count(im, [719, 890, 720, 895]), 0, 'space between the lips');
    assert.ok(count(im, [674, 775, 678, 784]) > 15, 'iris');
    assert.ok(count(im, [811, 842, 816, 848]) < 3, 'no invented hook below eye');
    for (const box of [
      [496, 524, 500, 531],
      [629, 757, 631, 761],
      [800, 1097, 803, 1101],
      [869, 567, 873, 570],
    ] as Box[]) {
      assert.ok(count(prev, box) > 0);
      assert.equal(count(im, box), 0, 'unwanted branch at ' + box);
    }
    assert.equal(count(im, [573, 696, 578, 705]), 0, 'stray slash next to ear');
    const spans = (src: Image, box: Box) => groups(src, box).some(([x, , u]) => x === box[0] && u === box[2]);
    const wingRoot: Box = [270, 540, 400, 644],
      fold: Box = [605, 1200, 708, 1240],
      upper: Box = [1500, 760, 1592, 815];
    assert.equal(groups(prev, wingRoot).length, 2);
    assert.equal(groups(im, wingRoot).length, 1);
    assert.ok(groups(im, fold).some(([x, y, u, v]) => x === 605 && y === 1200 && u === 708 && v === 1240));
    assert.ok(!spans(prev, upper) && spans(im, upper));
    assert.equal(groups(im, [1514, 825, 1554, 874]).length, 1);
    assert.equal(groups(im, [969, 1077, 1042, 1136]).length, 1);
    assert.ok(
      groups(im, [505, 1099, 559, 1166]).some(([, y, , v]) => y === 1099 && v === 1166),
      'shoulder',
    );
    assert.ok(
      groups(im, [643, 605, 705, 689]).some(([, y, , v]) => y === 605 && v === 689),
      'fringe',
    );
    assert.ok(!groups(prev, [643, 605, 705, 689]).some(([, y, , v]) => y === 605 && v === 689));
    assert.ok(!groups(prev, [505, 1099, 559, 1166]).some(([, y, , v]) => y === 1099 && v === 1166));
    const before = compareArc(prev, hand),
      after = compareArc(im, hand);
    console.log('fixed upper contour, x=60..490', { before, after });
    assert.ok(after.step <= 2 && after.mae < before.mae && after.max <= before.max);
  },
);

test(
  'faint close-up preserves the mouth and the eye does not fill in on the distant drawing',
  { skip: !dir },
  async () => {
    const close = await current(10);
    assert.ok(count(close, [1101, 663, 1114, 670]) > 6);
    const far = await current(20),
      prev = await loadImage('new20');
    assert.equal(count(far, [1150, 700, 1153, 704]), 0, 'isolated pale dust on costume');
    const opening: Box = [1161, 616, 1164, 617];
    assert.ok(count(prev, opening) > 3 && count(far, opening) === 0);
    assert.ok(count(far, [1155, 609, 1161, 616]) > 10);
  },
);

test('two isolated sweeping arcs have identical raster output', { skip: !dir }, async () => {
  const im = await current(30),
    prev = channelFormat(await loadImage('new30'), true);
  assert.equal(Buffer.compare(im.rgba, prev.rgba), 0);
});
