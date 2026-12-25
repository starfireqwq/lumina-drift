import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePaintPalette, packPaintAreas, unpackPaintAreas, type LayerModel, type PaintSwatch } from '@atelier/shared';
import { canHoldColours, celColorCels, celColorLayers, drawingKind, joinedLineArt, joinPixels, type DrawingKind } from '../src/engine/celColorLayers';
import { lineFrom, guessColors, REFERENCE_STEPS, segmentLines, smallArea, SURE_ENOUGH, type ColoredFrame } from '../src/engine/regionColor';
import { recolorPixels, runRegionColorJob, type RegionColorJob } from '../src/engine/regionColorJob';
import { hairShot, turnShot, walkShot, type Shot } from './region-shots';

/** Black line art on nothing: rectangles, with an optional opening in the top edge */
function drawing(width: number, height: number, boxes: Array<{ x: number; y: number; w: number; h: number; open?: number }>) {
  const px = new Uint8Array(width * height * 4);
  const dot = (x: number, y: number) => { px[(y * width + x) * 4 + 3] = 255; };
  for (const { x, y, w, h, open = 0 } of boxes) {
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < w; i++) {
        if (i < w / 2 - open / 2 || i >= w / 2 + open / 2) dot(x + i, y + t);
        dot(x + i, y + h - 1 - t);
      }
      for (let i = 0; i < h; i++) { dot(x + t, y + i); dot(x + w - 1 - t, y + i); }
    }
  }
  return px;
}
const W = 200, H = 160;
const palette: PaintSwatch[] = [{ id: 1, color: '#ff0000' }, { id: 2, color: '#0000ff' }];
const twoBoxes = drawing(W, H, [{ x: 20, y: 20, w: 60, h: 60 }, { x: 110, y: 40, w: 50, h: 80 }]);
const job = (extra: Partial<RegionColorJob> = {}) =>
  runRegionColorJob({ width: W, height: H, line: twoBoxes, paint: null, gap: 3, palette, saved: [], ...extra });
const at = (px: Uint8Array | null, x: number, y: number) => (px ? [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)] : null);
const stateAt = (r: ReturnType<typeof runRegionColorJob>, x: number, y: number) => {
  const id = r.labels[y * W + x];
  return id ? [r.colors[id - 1], r.states[id - 1]] : null;
};

/** The painter colours the first frame and answers the areas that were marked, as they come up */
function score(shot: Shot) {
  const done: ColoredFrame[] = [];
  let right = 0, wrong = 0, all = 0;
  shot.frames.forEach((frame, f) => {
    const { map, labels } = segmentLines(frame.px, shot.width, shot.height, { gap: 3, threshold: 64 });
    const tally = map.regions.map(() => new Map<string, number>());
    for (let p = 0; p < labels.length; p++) {
      if (!labels[p] || frame.px[p * 4 + 3]) continue;
      const color = frame.colors[frame.truth[p]], m = tally[labels[p] - 1];
      m.set(color, (m.get(color) ?? 0) + 1);
    }
    const truth = tally.map((m) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '');
    if (!f) { done.push({ map, colors: truth }); return; }
    const refs = [...new Set([...REFERENCE_STEPS.map((n) => f - n).filter((k) => k >= 0), 0])].map((k) => done[k]);
    const guesses = guessColors(refs, map);
    guesses.forEach(({ color, sure }, i) => {
      if (map.regions[i].area < smallArea(shot.width, shot.height)) return;
      all++;
      if (sure >= SURE_ENOUGH) { if (color === truth[i]) right++; else wrong++; }
    });
    done.push({ map, colors: guesses.map(({ color, sure }, i) => (sure >= SURE_ENOUGH ? color : truth[i])) });
  });
  return { right: right / all, wrong: wrong / all };
}

for (const make of [walkShot, turnShot, hairShot]) {
  const shot = make();
  test(`24 frames of ${shot.name}: nine areas in ten right by themselves, hardly any wrong one unmarked`, () => {
    const { right, wrong } = score(shot);
    assert.ok(right >= 0.9, `right ${(right * 100).toFixed(1)} %`);
    assert.ok(wrong <= 0.02, `wrong ${(wrong * 100).toFixed(1)} %`);
  });
}

test('an opening up to the set width counts as closed, a wide one does not', () => {
  const open = (gap: number, opening: number) =>
    segmentLines(drawing(W, H, [{ x: 40, y: 40, w: 80, h: 80, open: opening }]), W, H, { gap, threshold: 64 }).map.regions.length;
  assert.equal(open(3, 5), 2);
  assert.equal(open(0, 5), 1);
  assert.equal(open(3, 40), 1);
});

test('a click fills its area up to under the line and is remembered', () => {
  const r = job({ set: [{ x: 50, y: 50, color: 1 }] });
  assert.equal(r.missed, 0);
  assert.deepEqual(at(r.paint, 50, 50), [255, 0, 0, 255]);
  assert.deepEqual(at(r.paint, 21, 50).slice(0, 4), [255, 0, 0, 255], 'reaches under the line');
  assert.deepEqual(at(r.paint, 130, 80), [0, 0, 0, 0]);
  assert.deepEqual(stateAt(r, 50, 50), [1, 'sure']);
  assert.deepEqual(stateAt(r, 130, 80), [null, null], 'nothing is known about the others');
  const again = job({ paint: r.paint, saved: unpackPaintAreas({ areas: packPaintAreas(r.areas) }) });
  assert.equal(again.paint, null, 'nothing to paint a second time');
  assert.deepEqual(stateAt(again, 50, 50), [1, 'sure']);
});

test('a click on a line, or a colour painted by hand, is told apart', () => {
  const first = job({ set: [{ x: 50, y: 50, color: 1 }] });
  const painted = new Uint8Array(first.paint!);
  for (let y = 25; y < 75; y++) for (let x = 25; x < 75; x++) painted.set([0, 200, 0, 255], (y * W + x) * 4);
  const r = job({ paint: painted, saved: first.areas });
  const added = r.palette.find((s) => s.color === '#00c800');
  assert.ok(added, 'the new colour is on the palette');
  assert.deepEqual(stateAt(r, 50, 50), [added.id, 'sure']);
  const cleared = job({ paint: new Uint8Array(W * H * 4), saved: first.areas });
  assert.deepEqual(stateAt(cleared, 50, 50), [0, 'sure'], 'wiped by hand: no colour is the answer');
});

test('colours go to the next frame; an answer there is not overwritten later', () => {
  const base = job({ whole: true, set: [{ x: 50, y: 50, color: 1 }, { x: 130, y: 80, color: 2 }] });
  assert.ok(base.states.every((s) => s === 'sure'));
  const ref = { map: base.map, colors: base.colors };
  const line = drawing(W, H, [{ x: 24, y: 22, w: 60, h: 60 }, { x: 113, y: 42, w: 50, h: 80 }]);
  const next = job({ line, refs: [ref] });
  assert.deepEqual([stateAt(next, 54, 52), stateAt(next, 133, 82)], [[1, 'auto'], [2, 'auto']]);
  const fixed = job({ line, paint: next.paint, saved: next.areas, set: [{ x: 54, y: 52, color: 2 }] });
  assert.deepEqual(at(fixed.paint, 54, 52), [0, 0, 255, 255]);
  const rerun = job({ line, paint: fixed.paint, saved: fixed.areas, refs: [ref] });
  assert.deepEqual(stateAt(rerun, 54, 52), [2, 'sure']);
  assert.deepEqual(stateAt(rerun, 133, 82), [2, 'auto']);
});

test('taking a frame as the source leaves its open questions open', () => {
  const saved = [{ x: 50, y: 50, color: 1, state: 'ask' as const }, { x: 130, y: 80, color: 2, state: 'auto' as const }];
  const r = job({ whole: true, saved });
  assert.deepEqual([stateAt(r, 50, 50), stateAt(r, 130, 80)], [[1, 'ask'], [2, 'sure']]);
  assert.deepEqual(at(r.paint, 50, 50), [0, 0, 0, 0], 'a guess is not painted');
});

test('something new is asked about, not guessed silently', () => {
  const base = job({ whole: true, set: [{ x: 50, y: 50, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const line = drawing(W, H, [{ x: 20, y: 20, w: 60, h: 60 }, { x: 110, y: 40, w: 50, h: 80 }, { x: 20, y: 100, w: 40, h: 40 }]);
  const r = job({ line, refs: [{ map: base.map, colors: base.colors }] });
  assert.equal(stateAt(r, 40, 120)?.[1], 'ask');
  assert.deepEqual(at(r.paint, 40, 120), [0, 0, 0, 0]);
});

test('a figure whose outline is open in the next frame is asked about', () => {
  const base = job({ whole: true, set: [{ x: 50, y: 50, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const line = drawing(W, H, [{ x: 20, y: 20, w: 60, h: 60, open: 24 }, { x: 110, y: 40, w: 50, h: 80 }]);
  const r = job({ line, refs: [{ map: base.map, colors: base.colors }] });
  assert.equal(stateAt(r, 50, 50)?.[1], 'ask');
  assert.deepEqual(stateAt(r, 130, 80), [2, 'auto']);
});

test('a skirt cut in two by a fold line is one area again when the line is gone', () => {
  const cut = segmentLines(drawing(W, H, [{ x: 20, y: 20, w: 76, h: 120 }, { x: 96, y: 20, w: 74, h: 120 }]), W, H, { gap: 3, threshold: 64 });
  const whole = segmentLines(drawing(W, H, [{ x: 20, y: 20, w: 150, h: 120 }]), W, H, { gap: 3, threshold: 64 });
  const left = cut.labels[80 * W + 50] - 1, right = cut.labels[80 * W + 140] - 1, now = whole.labels[80 * W + 110] - 1;
  assert.notEqual(left, right);
  const guess = (a: number, b: number) => guessColors([{ map: cut.map, colors: cut.map.regions.map((_, i) => (i === left ? a : i === right ? b : 3)) }], whole.map)[now];
  assert.equal(guess(1, 1).color, 1);
  assert.ok(guess(1, 1).sure >= SURE_ENOUGH, String(guess(1, 1).sure));
  // Halves of different colours: that is a question
  assert.ok(guess(1, 4).sure < SURE_ENOUGH, String(guess(1, 4).sure));
});
test('an area nobody has coloured yet gets no far-fetched colour', () => {
  const size = 1200, boxes = drawing(size, size, [{ x: 100, y: 100, w: 600, h: 600 }, { x: 800, y: 400, w: 11, h: 10 }]);
  const cut = segmentLines(boxes, size, size, { gap: 0, threshold: 64 }), second = cut.labels[405 * size + 805] - 1;
  assert.ok(second >= 0 && cut.map.regions[second].area < smallArea(size, size));
  const [guess] = guessColors([{ map: cut.map, colors: cut.map.regions.map((_, i) => (i === second ? null : 1)) }], cut.map).slice(second);
  assert.deepEqual(guess, { color: null, sure: 0 });
});
test('another colour for a palette entry changes that colour only', () => {
  const px = new Uint8Array([255, 0, 0, 255, 128, 0, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0]);
  assert.deepEqual([...recolorPixels(px, [255, 0, 0], [0, 100, 200])!], [0, 100, 200, 255, 0, 50, 100, 128, 0, 0, 255, 255, 0, 0, 0, 0]);
  assert.equal(recolorPixels(px, [9, 9, 9], [0, 0, 0]), null);
});

test('stored areas and palettes survive, broken ones are dropped', () => {
  const areas = [{ x: 3, y: 4, color: 7, state: 'auto' as const }, { x: 5, y: 6, color: 0, state: 'sure' as const }, { x: 8, y: 9, color: null, state: 'ask' as const }];
  assert.deepEqual(unpackPaintAreas({ areas: packPaintAreas(areas) }), areas);
  for (const bad of [null, {}, { areas: 'x' }, { areas: [1, 2] }]) assert.deepEqual(unpackPaintAreas(bad), []);
  assert.deepEqual(normalizePaintPalette([{ id: 1, color: '#FF0000' }, { id: 1, color: '#00ff00' }, { id: 2, color: 'red' }, null]), [{ id: 1, color: '#ff0000' }]);
});

test('a 3000×2000 frame takes under two seconds', () => {
  const w = 3000, h = 2000;
  const boxes = Array.from({ length: 60 }, (_, i) => ({ x: 40 + (i % 10) * 290, y: 40 + Math.floor(i / 10) * 320, w: 220, h: 260 }));
  const line = drawing(w, h, boxes), moved = drawing(w, h, boxes.map((b) => ({ ...b, x: b.x + 9 })));
  const set = boxes.map((b, i) => ({ x: b.x + 100, y: b.y + 100, color: 1 + (i % 2) }));
  const base = runRegionColorJob({ width: w, height: h, line, paint: null, gap: 3, palette, saved: [], whole: true, set });
  const start = performance.now();
  const r = runRegionColorJob({ width: w, height: h, line: moved, paint: null, gap: 3, palette, saved: [], refs: [{ map: base.map, colors: base.colors }] });
  const took = performance.now() - start;
  assert.ok(r.states.filter((s) => s === 'auto').length >= 60);
  assert.ok(took < 2000, `${took.toFixed(0)} ms`);
});

const layer = (id: string, patch: Partial<LayerModel>): LayerModel => ({ id, name: id, layerType: 'raster', sortOrder: 0, parentId: null, meta: null, ...patch } as LayerModel);
test('areas found once are used again for the next answer', () => {
  const first = job({ set: [{ x: 50, y: 50, color: 1 }] });
  const again = job({ line: new Uint8Array(0), cut: { map: first.map, labels: first.labels }, paint: first.paint, saved: first.areas, set: [{ x: 50, y: 50, color: 2 }] });
  const fresh = job({ paint: first.paint, saved: first.areas, set: [{ x: 50, y: 50, color: 2 }] });
  assert.deepEqual([again.colors, again.states, again.areas], [fresh.colors, fresh.states, fresh.areas]);
  assert.deepEqual(again.paint, fresh.paint);
});

test('line art on several layers counts as one', () => {
  const v = { parentId: 'c', isVisible: true };
  const cel = layer('c', { layerType: 'group', parentId: 'f', isVisible: true });
  const kinds: Record<string, DrawingKind> = { bg: 'colours', tail: 'line', dress: 'line', rough: 'line', empty: 'empty' };
  const pick = (inside: LayerModel[]) => {
    const layers = [cel, ...inside], r = joinedLineArt(layers, celColorLayers(layers, 'c')!, (l) => kinds[l.id]);
    return [r.lines.map((l) => l.id), r.line.id, r.paint?.id ?? null];
  };
  const tail = layer('tail', { ...v, sortOrder: 2 }), dress = layer('dress', { ...v, sortOrder: 3 }), empty = layer('empty', { ...v, sortOrder: 5 });
  assert.deepEqual(pick([tail, dress, empty]), [['tail', 'dress'], 'tail', null]);
  assert.deepEqual(pick([layer('bg', { ...v, sortOrder: 1 }), tail, dress]), [['tail', 'dress'], 'tail', 'bg']);
  assert.deepEqual(pick([layer('rough', { ...v, sortOrder: 1, isVisible: false }), tail, dress]), [['tail', 'dress'], 'tail', null]);
  assert.deepEqual(pick([empty, layer('bg', { ...v, sortOrder: 6 })])[0], []);

  // Two halves of a box on two layers close it together, not alone
  const a = new Uint8Array(W * H * 4), b = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) if (twoBoxes[i * 4 + 3]) (i % W < 50 ? a : b).set([0, 0, 0, 255], i * 4);
  assert.deepEqual([drawingKind(a, W, H), drawingKind(new Uint8Array(W * H * 4), W, H)], ['line', 'empty']);
  const answer = { set: [{ x: 50, y: 50, color: 1 }] };
  assert.deepEqual(job({ ...answer, line: joinPixels([a, b], W, H) }).areas, job(answer).areas);
});

test('faint pencil lines hold the colour like ink does', () => {
  const answer = { set: [{ x: 50, y: 50, color: 1 }] };
  const faint = twoBoxes.map((v, i) => (i % 4 === 3 ? Math.round(v * 0.12) : v));
  assert.deepEqual(job({ ...answer, line: faint }).areas, job(answer).areas);
  // A faint layer next to an inked one
  const a = new Uint8Array(W * H * 4), b = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) if (twoBoxes[i * 4 + 3]) (i % W < 50 ? a : b).set([0, 0, 0, i % W < 50 ? 255 : 30], i * 4);
  assert.deepEqual(job({ ...answer, line: joinPixels([a, b], W, H) }).areas, job(answer).areas);
});

test('a scan with white paper is line art, blank paper is not', () => {
  const scan = twoBoxes.slice();
  for (let i = 0; i < W * H; i++) if (!scan[i * 4 + 3]) scan.set([255, 255, 255, 255], i * 4);
  assert.deepEqual([drawingKind(scan, W, H), drawingKind(new Uint8Array(W * H * 4).fill(255), W, H)], ['page', 'colours']);
  const answer = { set: [{ x: 50, y: 50, color: 1 }] };
  assert.deepEqual(job({ ...answer, line: joinPixels([scan, new Uint8Array(W * H * 4)], W, H) }).areas, job(answer).areas);
});

test('coloured lines close shadows; flat marker patches are areas, not lines', () => {
  // A black box, a blue line down its middle, the right half filled with a light marker colour; as a layer and as a scan
  for (const paper of [false, true]) for (const marked of [false, true]) {
    const px = new Uint8Array(200 * 200 * 4);
    const put = (x: number, y: number, c: number[]) => px.set([...c, 255], (y * 200 + x) * 4);
    for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
      const inside = x >= 20 && x < 180 && y >= 20 && y < 180, rim = inside && (x < 23 || x >= 177 || y < 23 || y >= 177);
      if (rim) put(x, y, [0, 0, 0]);
      else if (inside && x >= 99 && x < 102) put(x, y, [40, 60, 255]);
      else if (marked && inside && x >= 102) put(x, y, [127, 255, 255]);
      else if (paper) put(x, y, [255, 255, 255]);
    }
    const r = segmentLines(px, 200, 200, { gap: 3, threshold: lineFrom(px, 200, 200) });
    assert.equal(r.map.regions.length, 3, `${paper} ${marked}`);
    assert.notEqual(r.labels[100 * 200 + 60], r.labels[100 * 200 + 140]);
    assert.ok(r.labels[100 * 200 + 140]);
  }
  // Without a line around it the patch still ends where its colour does
  const px = new Uint8Array(200 * 200 * 4);
  for (let y = 60; y < 140; y++) for (let x = 60; x < 140; x++) px.set([255, 200, 160, 255], (y * 200 + x) * 4);
  const r = segmentLines(px, 200, 200, { gap: 3, threshold: 64 });
  assert.equal(r.map.regions.length, 2);
});

test('which layer is the line art and which holds the colours', () => {
  const inside = [layer('bg', { parentId: 'c', sortOrder: 1 }), layer('ink', { parentId: 'c', sortOrder: 2 }), layer('notes', { parentId: 'c', sortOrder: 3 })];
  const cel = layer('c', { layerType: 'group', parentId: 'f' });
  const ids = (l: ReturnType<typeof celColorLayers>) => l && [l.line.id, l.paint?.id ?? null, l.under?.id ?? null];
  assert.deepEqual(ids(celColorLayers([cel, ...inside], 'c')), ['notes', null, 'ink']);
  assert.deepEqual(ids(celColorLayers([cel, ...inside], 'c', 'ink')), ['ink', null, 'bg']);
  const colored = [inside[0], layer('col', { parentId: 'c', sortOrder: 1.5, meta: { celPaint: { areas: [] } } as LayerModel['meta'] }), ...inside.slice(1)];
  assert.deepEqual(ids(celColorLayers([cel, ...colored], 'c')), ['notes', 'col', null]);
  assert.deepEqual(ids(celColorLayers([layer('one', {})], 'one')), ['one', null, null]);
  assert.equal(celColorLayers([cel], 'c'), null);
  const track = [layer('f', { layerType: 'group', meta: { animation: { fps: 12 } } as LayerModel['meta'] }), layer('one', { parentId: 'f', sortOrder: 1, meta: { cel: { hold: 3 } } as LayerModel['meta'] }),
    layer('two', { parentId: 'f', sortOrder: 2 }), layer('again', { parentId: 'f', sortOrder: 3, meta: { cel: { ref: 'one' } } as LayerModel['meta'] })];
  assert.deepEqual(celColorCels(track, 'f').map((c) => [c.celId, c.frame]), [['one', 0], ['two', 3]]);
});

test('a rough sketch under the line art is never used for the colours', () => {
  assert.equal(canHoldColours(twoBoxes, W, H), false);
  assert.equal(canHoldColours(new Uint8Array(W * H * 4), W, H), true);
  assert.equal(canHoldColours(job({ set: [{ x: 50, y: 50, color: 1 }] }).paint!, W, H), true);
});
