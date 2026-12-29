import test from 'node:test';
import assert from 'node:assert/strict';
import { segmentLines, guessColors, type ColoredFrame } from '../src/engine/regionColor';
import { runRegionColorJob } from '../src/engine/regionColorJob';
import { growIntoLineCenter } from '../src/engine/celPaintV2';

const palette = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff'].map((color, i) => ({ id: i + 1, color }));
function sheet(width = 160, height = 120) {
  const line = new Uint8Array(width * height * 4);
  const at = (x: number, y: number) => y * width + x;
  const dot = (x: number, y: number, a = 255) => { line[4 * at(x, y) + 3] = a; };
  function box(x: number, right: number, hole = 0) {
    for (let i = x; i <= right; i++) {
      if (i < x + 15 || i >= x + 15 + hole) dot(i, 10);
      dot(i, 100);
    }
    for (let y = 10; y <= 100; y++) { dot(x, y); dot(right, y); }
  }
  const cut = (gap = 0) => segmentLines(line, width, height, { gap, threshold: 64 });
  const job = { width, height, line, gap: 3, palette, saved: [], paint: null };
  return { at, dot, box, cut, job };
}

test('short 1 px antialiased seams stay closed, flat grey stays open', () => {
  const { box, dot, cut, at } = sheet();
  box(10, 140);
  for (let y = 11; y < 100; y++) dot(72, y, y % 9 ? 18 + y % 4 : 255);
  for (let x = 73; x < 120; x++) for (let y = 30; y < 65; y++) dot(x, y, 17);
  const { labels, map } = cut();
  assert.equal(map.regions.length, 3);
  for (let y = 11; y < 100; y++) {
    assert.notEqual(labels[at(71, y)], labels[at(73, y)]);
    assert.equal(labels[at(73, y)], labels[at(130, y)]);
  }
});

test('a tangent bridge spans 4–6 missing pixels alongside a three-pixel channel', () => {
  for (const gap of [4, 5, 6]) {
    const { box, dot, cut, at } = sheet();
    box(10, 140);
    for (let y = 11; y < 100; y++) {
      if (y < 50 || y >= 50 + gap) dot(60, y);
      dot(64, y);
    }
    const { labels, map } = cut(3);
    const id = labels[at(62, 50)];
    assert.equal(map.regions[id - 1].area, 3 * 89);
    assert.ok(map.regions[id - 1].narrow);
    for (let y = 11; y < 100; y++) for (let x = 61; x <= 63; x++) assert.equal(labels[at(x, y)], id);
  }
});

test('zero-labelled interiors compete up to the centre of 1 and 3 px lines', () => {
  for (const thickness of [1, 3]) for (const other of [0, 2]) {
    const w = thickness + 2;
    const labels = new Int32Array(w), wall = new Uint8Array(w).fill(1, 1, w - 1);
    labels[0] = 1; labels[w - 1] = other;
    growIntoLineCenter(labels, wall, new Uint16Array(w), w, 1, new Int32Array(w));
    assert.deepEqual([...labels], thickness === 1 ? [1, 1, other] : [1, 1, 1, other, other]);
  }
});

test('a torn outline stays unpainted, a slightly wider gap can be retried once', () => {
  const base = sheet();
  base.box(10, 140);
  const ref = runRegionColorJob({ ...base.job, whole: true, set: [{ x: 30, y: 30, color: 1 }] });
  for (const hole of [35, 8]) {
    const { box, job, at } = sheet();
    box(10, 140, hole);
    const r = runRegionColorJob({ ...job, refs: [ref] });
    const inside = r.labels[at(40, 40)] - 1;
    assert.equal(r.states[inside], hole === 35 ? 'ask' : 'auto');
    assert.equal(r.colors[inside], hole === 35 ? null : 1);
    assert.equal(r.paint?.[3] ?? 0, 0);
    if (hole === 35) assert.ok(!r.paint?.some(Boolean));
  }
});

test('an internal area and box jump requires confirmation', () => {
  const a = sheet(), b = sheet();
  a.box(10, 40); b.box(10, 140);
  const from = a.cut(), to = b.cut();
  const guess = guessColors([{ map: from.map, colors: from.map.regions.map(r => r.edge ? null : 2) }], to.map);
  assert.ok(guess[to.labels[b.at(20, 30)] - 1].braked);
});

test('24 successive drawings track both 3 and 4 px strips with no exterior paint', () => {
  let ref: ColoredFrame | undefined, x = 40, right = 0;
  for (let f = 0; f < 24; f++) {
    const { box, dot, at, job } = sheet(2048);
    x += 8 + f % 5;
    box(x, x + 205, 5);
    for (let y = 11; y < 100; y++) {
      for (const d of [60, 64, 130, 135]) dot(x + d, y, y % 8 ? 255 : 48);
    }
    const set = [25, 62, 90, 132, 170].map((d, i) => ({ x: x + d, y: 45, color: i + 1 }));
    const result = runRegionColorJob({ ...job, ...(ref ? { refs: [ref] } : { set, whole: true }) });
    const { map, colors, states, labels, paint } = result;
    for (const [start, end, color] of [[61, 63, 2], [131, 134, 4]]) {
      const id = labels[at(x + start, 45)] - 1;
      if (f && states[id] === 'auto' && colors[id] === color) right++;
      for (let y = 11; y < 100; y++) for (let d = start; d <= end; d++) {
        assert.equal(labels[at(x + d, y)], id + 1);
        assert.equal(paint?.[at(x + d, y) * 4 + 3], 255);
      }
    }
    for (let p = 0; p < labels.length; p++) {
      if (map.regions[labels[p] - 1]?.exterior && paint?.[4 * p + 3]) assert.fail('exterior paint at ' + p);
    }
    ref = { map, colors };
  }
  console.log('Narrow matches', right, '/ 46');
  assert.ok(right / 46 >= 0.95, String(right));
});

test('a staggered seam connects facing tips without a straight projection', () => {
  const { box, dot, cut, at } = sheet();
  box(10, 140);
  for (let y = 11; y < 100; y++) {
    if (y < 46) dot(65, y);
    if (y > 51) dot(67, y);
  }
  const { labels } = cut(3);
  assert.notEqual(labels[at(30, 40)], labels[at(100, 40)]);
});

test('two large neighbours carry a strip 30 px even without any coarse samples', () => {
  function frame(x: number) {
    const { box, dot, cut, at } = sheet(2048);
    box(x, x + 170);
    for (let y = 11; y < 100; y++) { dot(x + 70, y); dot(x + 74, y); }
    const { map, labels } = cut();
    const id = labels[at(x + 72, 40)];
    map.small.forEach((v, i) => { if (v === id) map.small[i] = 0; });
    return { map, id };
  }
  const a = frame(20), b = frame(50);
  const guess = guessColors([{ map: a.map, colors: a.map.regions.map(r => r.id === a.id ? 2 : 1) }], b.map)[b.id - 1];
  assert.equal(guess.color, 2);
  assert.ok(guess.sure >= 0.55);
});
