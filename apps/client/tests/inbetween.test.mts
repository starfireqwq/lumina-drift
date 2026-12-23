import assert from 'node:assert/strict';
import test from 'node:test';
import { computeStrokeBounds, normalizeCelSpacing, type VectorStroke } from '@atelier/shared';
import { matchLines, moveLines, tweenLines, type TweenPin } from '../src/engine/inbetween';
import { linesToStrokes, MIN_FOUND, printOfPixels, printOfStrokes, strokeLines, TweenSession, type NewStroke } from '../src/engine/inbetweenJob';
import { drawLines, PointIndex, traceLines, type TracedLines } from '../src/engine/lineTrace';
import { segmentLines } from '../src/engine/regionColor';
import { hairShot, turnShot, walkShot } from './region-shots';

const W = 1920, H = 1440;
const areas = (px: Uint8Array) => ({ ...segmentLines(px, W, H, { gap: 3, threshold: 64 }), width: W, height: H });
const turned = (l: TracedLines, degrees: number, size: number, dx: number, dy: number): TracedLines => {
  const c = Math.cos((degrees * Math.PI) / 180) * size, s = Math.sin((degrees * Math.PI) / 180) * size;
  return { ...l, x: l.x.map((x, i) => W / 2 + c * (x - W / 2) - s * (l.y[i] - H / 2) + dx), y: l.x.map((x, i) => H / 2 + s * (x - W / 2) + c * (l.y[i] - H / 2) + dy) };
};
/** Share of the ink of each picture that has ink of the other within `reach` px, the smaller of the two */
const overlap = (a: Uint8Array, b: Uint8Array, reach = 2): number => {
  const share = (p: Uint8Array, q: Uint8Array) => {
    let all = 0, hit = 0;
    for (let y = reach; y < H - reach; y += 2) for (let x = reach; x < W - reach; x++) {
      if (p[(y * W + x) * 4 + 3] < 128) continue;
      all++;
      search: for (let v = -reach; v <= reach; v++) for (let u = -reach; u <= reach; u++) if (q[((y + v) * W + x + u) * 4 + 3] > 127) { hit++; break search; }
    }
    return hit / Math.max(1, all);
  };
  return Math.min(share(a, b), share(b, a));
};
/** `line` moved so that it lies on `onto` as well as a mere shift can */
const settled = (line: TracedLines, onto: TracedLines): TracedLines => {
  let l = line;
  for (let round = 0; round < 30; round++) {
    const index = new PointIndex(l.x, l.y, 20);
    let dx = 0, dy = 0, n = 0;
    for (let i = 0; i < onto.x.length; i += 3) { const j = index.nearest(onto.x[i], onto.y[i], 60); if (j >= 0) { dx += onto.x[i] - l.x[j]; dy += onto.y[i] - l.y[j]; n++; } }
    if (!n || Math.hypot(dx, dy) / n < 0.02) break;
    l = { ...l, x: l.x.map((v) => v + dx / n), y: l.y.map((v) => v + dy / n) };
  }
  return l;
};

const figure = turned(traceLines(turnShot().frames[2].px, W, H), 0, 0.6, 0, 0);
const figurePx = drawLines(figure, W, H);

test('lines drawn again lie where they were', () => {
  const px = hairShot().frames[3].px;
  assert.ok(overlap(px, drawLines(traceLines(px, W, H), W, H), 1) > 0.97);
});

for (const [name, degrees, size, dx, dy] of [['shift', 0, 1, 260, -40], ['turn of 40°', 40, 1, 0, 0], ['turn back with a shift', -25, 1, 150, 60], ['growing', 0, 1.4, 0, 0], ['shrinking with a shift', 0, 0.7, 200, 100]] as const) {
  test(`in-betweens of a ${name}`, () => {
    const b = drawLines(turned(figure, degrees, size, dx, dy), W, H);
    const from = traceLines(figurePx, W, H), to = traceLines(b, W, H);
    const match = matchLines(from, to, [], { a: areas(figurePx), b: areas(b) })!;
    assert.ok(Math.min(...match.found) > 0.95, `found ${match.found}`);
    for (const t of [0.25, 0.5, 0.75]) {
      const made = tweenLines(from, to, match, t);
      const want = settled(turned(figure, degrees * t, 1 + (size - 1) * t, dx * t, dy * t), made);
      const share = overlap(drawLines(made, W, H), drawLines(want, W, H));
      assert.ok(share > 0.9, `${name} at ${t}: ${share.toFixed(3)}`);
    }
  });
}

test('the ends of the way are the keys, and a stop moves with the path', () => {
  const b = drawLines(turned(figure, 20, 1, 40, 0), W, H), from = traceLines(figurePx, W, H), to = traceLines(b, W, H);
  const match = matchLines(from, to)!;
  assert.ok(overlap(drawLines(moveLines(from, match.ab, to, 0), W, H), figurePx) > 0.97);
  assert.ok(overlap(drawLines(moveLines(from, match.ab, to, 1), W, H), b) > 0.97);
  const plain = moveLines(from, match.ab, to, 0.5), lifted = moveLines(from, match.ab, to, 0.5, [0, -30]);
  assert.ok(Math.abs(lifted.y[10] - plain.y[10] + 30) < 0.01 && Math.abs(lifted.x[10] - plain.x[10]) < 0.01);
});

test('two drawings that have nothing to do with each other are refused', () => {
  const a = walkShot().frames[2].px, b = hairShot().frames[3].px;
  const match = matchLines(traceLines(a, W, H), traceLines(b, W, H), [], { a: areas(a), b: areas(b) })!;
  assert.ok(Math.min(...match.found) < MIN_FOUND, `found ${match.found}`);
  assert.ok(match.gaps.length > 0 && match.gaps[0].length > 1000);
  assert.equal(matchLines(traceLines(new Uint8Array(W * H * 4), W, H), traceLines(b, W, H)), null);
});

test('places named by hand put parts right that look alike', () => {
  const shot = turnShot(), a = shot.frames[8], b = shot.frames[14];
  const from = traceLines(a.px, W, H), to = traceLines(b.px, W, H), both = { a: areas(a.px), b: areas(b.px) };
  const pin = (id: number): TweenPin => [...a.middle[id], ...b.middle[id]] as TweenPin;
  /** How far the eye on the right (part 20) ends up from where it is on the second key */
  const off = (pins: TweenPin[]) => {
    const { ab } = matchLines(from, to, pins, both)!;
    const [cx, cy] = a.middle[20], [tx, ty] = b.middle[20];
    let x = 0, y = 0, n = 0;
    for (let i = 0; i < from.x.length; i++) if (Math.hypot(from.x[i] - cx, from.y[i] - cy) < 45) { x += ab.x[i]; y += ab.y[i]; n++; }
    return Math.hypot(x / n - tx, y / n - ty);
  };
  assert.ok(off([pin(43), pin(20), pin(46)]) < 15, `with points: ${off([pin(43), pin(20), pin(46)])}`);
});

const stroke = (points: Array<[number, number, number]>, more: Partial<VectorStroke> = {}): VectorStroke => {
  const anchors = points.map(([x, y, width]) => ({ x, y, width, pressure: width / 10 }));
  return { id: `s${points[0]}`, layerId: 'l', color: '#c02040', opacity: 0.8, baseWidth: 10, anchors, bounds: computeStrokeBounds(anchors), createdAt: 0, ...more };
};
const arm = [stroke([[400, 400, 4], [700, 420, 10]]), stroke([[700, 420, 8], [900, 700, 4]]), stroke([[300, 900, 6], [420, 900, 6], [420, 1020, 6], [300, 1020, 6]], { closed: true, color: '#0040ff', opacity: 1 })];

test('vector strokes become lines and strokes again', () => {
  const lines = strokeLines(arm);
  assert.equal(lines.curves.length, 3);
  assert.ok(lines.curves[2].closed);
  assert.ok(lines.joint[lines.curves[0].to - 1] > 0 && lines.joint[lines.curves[0].to - 1] === lines.joint[lines.curves[1].from]);
  const back = linesToStrokes(lines);
  assert.deepEqual(back.map((s) => [s.color, s.opacity, Boolean(s.closed)]), [['#c02040', 0.8, false], ['#c02040', 0.8, false], ['#0040ff', 1, true]]);
  assert.equal(back[0].anchors.length, 2);
  assert.ok(Math.abs(back[0].anchors[0].width - 4) < 0.2 && Math.abs(back[0].anchors[1].width - 10) < 0.2);
  assert.ok(back[2].anchors.length <= 8, `${back[2].anchors.length} anchors`);
});

test('a curved stroke comes back as a curve, not as many straight pieces', () => {
  const bow = stroke([[400, 900, 8], [900, 900, 8]]);
  Object.assign(bow.anchors[0], { cp2x: 480, cp2y: 500 }); Object.assign(bow.anchors[1], { cp1x: 820, cp1y: 500 });
  const [back] = linesToStrokes(strokeLines([bow]));
  assert.ok(back.anchors.length <= 8, `${back.anchors.length} anchors`);
  const one = strokeLines([bow]), two = strokeLines([{ ...bow, ...back }]), index = new PointIndex(two.x, two.y, 12);
  for (let i = 0; i < one.x.length; i++) { const j = index.nearest(one.x[i], one.y[i], 30); assert.ok(Math.hypot(one.x[i] - two.x[j], one.y[i] - two.y[j]) < 3.2); }
});

test('faint pencil lines are read and drawn again as faint', () => {
  const one = new Uint8Array(600 * 400 * 4), two = new Uint8Array(600 * 400 * 4);
  for (let y = 0; y < 6; y++) for (let x = 60; x < 540; x++) { one[((100 + y) * 600 + x) * 4 + 3] = 40; two[((200 + y) * 600 + x) * 4 + 3] = 40; }
  const session = new TweenSession(600, 400);
  assert.equal(session.load({ pixels: one }, { pixels: two }, 3).problem, null);
  assert.ok(Math.min(...session.find([]).found) > 0.9);
  const made = session.draw(0.5, [0, 0])[(153 * 600 + 300) * 4 + 3];
  assert.ok(Math.abs(made - 40) < 8, String(made));
});

test('strokes between two vector keys: turned on an arc, width halfway', () => {
  const c = Math.cos(0.6), s = Math.sin(0.6), at = (x: number, y: number): [number, number] => [600 + c * (x - 600) - s * (y - 700), 700 + s * (x - 600) + c * (y - 700)];
  const second = arm.map((one) => ({ ...one, anchors: one.anchors.map((a) => { const [x, y] = at(a.x, a.y); return { ...a, x, y, width: a.width * 2 }; }) }));
  const session = new TweenSession(1400, 1300);
  const empty = () => new Uint8Array(1400 * 1300 * 4);
  assert.equal(session.load({ pixels: empty(), strokes: arm }, { pixels: empty(), strokes: second }, 3).problem, null);
  assert.ok(Math.min(...session.find([]).found) > 0.9);
  const half: NewStroke[] = session.strokes(0.5, [0, 0]);
  assert.equal(half.length, 3);
  const long = (one: { anchors: Array<{ x: number; y: number }> }) => Math.hypot(one.anchors[one.anchors.length - 1].x - one.anchors[0].x, one.anchors[one.anchors.length - 1].y - one.anchors[0].y);
  assert.ok(Math.abs(long(half[0]) - long(arm[0])) < 6, `${long(half[0])} ${long(arm[0])}`); // keeps its length
  assert.ok(Math.abs(half[2].anchors[0].width - 9) < 0.7, String(half[2].anchors[0].width));
});

test('keys that cannot be read say why; a large canvas is read smaller and drawn at full size', () => {
  const small = new TweenSession(600, 400), solid = new Uint8Array(600 * 400 * 4).fill(255), one = new Uint8Array(600 * 400 * 4);
  for (let y = 100; y < 104; y++) for (let x = 50; x < 550; x++) one[(y * 600 + x) * 4 + 3] = 255;
  for (let y = 20; y < 380; y++) for (let x = 20; x < 580; x++) { const i = (y * 600 + x) * 4; solid[i] = 90; solid[i + 1] = 90; solid[i + 2] = 200; }
  assert.deepEqual(small.load({ pixels: new Uint8Array(one) }, { pixels: new Uint8Array(600 * 400 * 4) }, 3).problem, { side: 'b', why: 'empty' });
  assert.deepEqual(small.load({ pixels: solid }, { pixels: new Uint8Array(one) }, 3).problem, { side: 'a', why: 'notLines' });

  const bw = 6000, bh = 1200, bar = (dy: number) => {
    const px = new Uint8Array(bw * bh * 4);
    for (let x = 500; x < 5500; x++) for (let y = 300 + dy; y < 320 + dy; y++) px[(y * bw + x) * 4 + 3] = 255;
    for (let y = 300 + dy; y < 700 + dy; y++) for (let x = 500; x < 520; x++) px[(y * bw + x) * 4 + 3] = 255;
    return { pixels: px };
  };
  const big = new TweenSession(bw, bh);
  assert.equal(big.load(bar(0), bar(200), 3).problem, null);
  assert.ok(Math.min(...big.find([]).found) > 0.95);
  const px = big.draw(0.5, [0, 0]);
  let ink = 0;
  for (let y = 380; y < 440; y++) if (px[(y * bw + 3000) * 4 + 3] > 127) ink++;
  assert.ok(px[(410 * bw + 3000) * 4 + 3] > 250 && ink >= 17 && ink <= 23, `line ${ink} px thick`);
  assert.ok(big.look(0.5, [0, 0]).width === 1280);
});

test('a print tells a changed drawing from an untouched one', () => {
  const px = new Uint8Array(400);
  assert.equal(printOfPixels(px), '');
  px[43] = 255;
  const one = printOfPixels(px);
  px[47] = 1;
  assert.notEqual(printOfPixels(px), one);
  assert.equal(printOfStrokes([]), '');
  const moved = [{ ...arm[0], anchors: arm[0].anchors.map((a, i) => (i ? a : { ...a, x: a.x + 1 })) }, ...arm.slice(1)];
  assert.notEqual(printOfStrokes(moved), printOfStrokes(arm));
  assert.equal(printOfStrokes(structuredClone(arm)), printOfStrokes(arm));
});

test('matching points are kept with the chart', () => {
  assert.deepEqual(normalizeCelSpacing({ stops: [0.5], pins: [[1.26, 2, 3, 4], [1, 2, 3], 'x', [1, NaN, 2, 3]] }), { stops: [0.5], pins: [[1.3, 2, 3, 4]] });
  assert.equal(normalizeCelSpacing({ stops: [0.5], pins: Array.from({ length: 90 }, () => [1, 2, 3, 4]) })!.pins!.length, 40);
  assert.deepEqual(normalizeCelSpacing({ stops: [0.5], pins: [] }), { stops: [0.5] });
});
