import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCelLook, normalizePaintPalette, paintMeta, unpackPaintAreas, type LayerModel, type PaintSwatch } from '@atelier/shared';
import { celColorLayers, joinedLineArt } from '../src/engine/celColorLayers';
import { litColour, splitCelLines, type Rgb } from '../src/engine/celLines';
import { lineFrom, segmentLines } from '../src/engine/regionColor';
import { colourKey, runRegionColorJob, type RegionColorJob, type RegionColorResult } from '../src/engine/regionColorJob';

const W = 200, H = 160;
type Ink = readonly [number, number, number, number];
const BLACK: Ink = [0, 0, 0, 255], BLUE: Ink = [0, 60, 230, 255], RED: Ink = [230, 30, 30, 255];
const put = (px: Uint8Array, x: number, y: number, [r, g, b, a]: Ink) => px.set([Math.round((r * a) / 255), Math.round((g * a) / 255), Math.round((b * a) / 255), a], (y * W + x) * 4);
const box = (px: Uint8Array, x: number, y: number, w: number, h: number, ink: Ink) => {
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i < w; i++) { put(px, x + i, y + t, ink); put(px, x + i, y + h - 1 - t, ink); }
    for (let i = 0; i < h; i++) { put(px, x + t, y + i, ink); put(px, x + w - 1 - t, y + i, ink); }
  }
};
const fill = (px: Uint8Array, x: number, y: number, w: number, h: number, ink: Ink) => { for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) put(px, x + u, y + v, ink); };
/** An outline with a coloured line down its middle: base on the left, shadow on the right */
const shaded = (line: Ink = BLUE, dx = 0) => {
  const px = new Uint8Array(W * H * 4);
  for (let y = 22; y < 138; y++) { put(px, 100 + dx, y, line); put(px, 101 + dx, y, line); }
  box(px, 40 + dx, 20, 120, 120, BLACK);
  return px;
};
const palette: PaintSwatch[] = [{ id: 1, color: '#ffd0a0' }, { id: 2, color: '#8080c0', use: 'shadow' }, { id: 3, color: '#fff0c0', use: 'light' }, { id: 4, color: '#40a040' }];
const job = (extra: Partial<RegionColorJob> = {}) => runRegionColorJob({ width: W, height: H, line: shaded(), paint: null, gap: 3, palette, saved: [], ...extra });
const px4 = (px: Uint8Array | null | undefined, x: number, y: number) => (px ? [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)] : null);
const answer = (r: RegionColorResult, x: number, y: number) => { const i = r.labels[y * W + x] - 1; return i < 0 ? null : [r.colors[i], r.shades[i], r.states[i]]; };
const saved = (r: RegionColorResult) => unpackPaintAreas(JSON.parse(JSON.stringify(paintMeta(r.areas))));

test('a shadow entry goes on its own layer and the base colour under it is filled in', () => {
  const r = job({ set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  assert.deepEqual(answer(r, 130, 80), [1, 2, 'sure']);
  assert.deepEqual(px4(r.paint, 130, 80), [255, 208, 160, 255], 'the base lies under the shadow');
  assert.deepEqual(px4(r.shade.shadow, 130, 80), [128, 128, 192, 255]);
  assert.deepEqual(px4(r.shade.shadow, 70, 80), [0, 0, 0, 0]);
  assert.equal(r.shade.light, null);
  // Read back from what is saved and what is on the layers: nothing to do
  const again = job({ paint: r.paint, shade: { shadow: r.shade.shadow }, saved: saved(r) });
  assert.deepEqual([again.paint, again.shade.shadow], [null, null]);
  assert.deepEqual(answer(again, 130, 80), [1, 2, 'sure']);
});

test('the same shadow again takes it off; none clears the shadow before the colour', () => {
  const r = job({ set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const now = { paint: r.paint, shade: { shadow: r.shade.shadow }, saved: saved(r) };
  for (const color of [2, 0]) {
    const off = job({ ...now, set: [{ x: 130, y: 80, color }] });
    assert.deepEqual(answer(off, 130, 80), [1, 0, 'sure']);
    assert.deepEqual(px4(off.shade.shadow, 130, 80), [0, 0, 0, 0]);
  }
  const base = job({ ...now, set: [{ x: 130, y: 80, color: 4 }] });
  assert.deepEqual(answer(base, 130, 80), [4, 2, 'sure'], 'another base keeps the shadow');
});

test('a shadow given before its base colour takes the base when it comes', () => {
  const r = job({ set: [{ x: 130, y: 80, color: 2 }, { x: 70, y: 80, color: 1 }] });
  assert.deepEqual(answer(r, 130, 80), [1, 2, 'sure']);
});

test('base and shadow go to the next cel together', () => {
  const a = job({ whole: true, set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const ref = { map: a.map, colors: a.colors.map((c, i) => colourKey(c, a.shades[i])) };
  const b = job({ line: shaded(BLUE, 4), refs: [ref] });
  assert.deepEqual([answer(b, 74, 80), answer(b, 134, 80)], [[1, 0, 'auto'], [1, 2, 'auto']]);
  assert.deepEqual(px4(b.shade.shadow, 134, 80), [128, 128, 192, 255]);
});

test('an entry that becomes a shadow moves to the shadow layer, and back', () => {
  const plain = palette.map((s) => ({ id: s.id, color: s.color }));
  const flat = job({ palette: plain, set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  assert.deepEqual(answer(flat, 130, 80), [2, 0, 'sure']);
  const lifted = job({ paint: flat.paint, saved: saved(flat) });
  assert.deepEqual(answer(lifted, 130, 80), [1, 2, 'sure']);
  assert.deepEqual([px4(lifted.paint, 130, 80), px4(lifted.shade.shadow, 130, 80)], [[255, 208, 160, 255], [128, 128, 192, 255]]);
  assert.equal(lifted.palette.length, palette.length, 'the old pixels are not taken for a new colour');
  const back = job({ palette: plain, paint: lifted.paint, shade: { shadow: lifted.shade.shadow }, saved: saved(lifted) });
  assert.deepEqual(answer(back, 130, 80), [2, 0, 'sure']);
  assert.deepEqual([px4(back.paint, 130, 80), px4(back.shade.shadow, 130, 80)], [[128, 128, 192, 255], [0, 0, 0, 0]]);
});

test('a new sliver inside a coloured line takes the colour on the other side of that line', () => {
  const size = 1200, picture = (sliver: boolean) => {
    const px = new Uint8Array(size * size * 4), at = (x: number, y: number, [r, g, b, a]: Ink) => px.set([r, g, b, a], (y * size + x) * 4);
    const frame = (x: number, y: number, w: number, h: number, ink: Ink) => { for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) if (u < 2 || v < 2 || u >= w - 2 || v >= h - 2) at(x + u, y + v, ink); };
    frame(100, 100, 600, 600, BLACK);
    frame(800, 100, 200, 200, BLACK);
    if (sliver) frame(650, 300, 12, 10, BLUE);
    return px;
  };
  const run = (line: Uint8Array, extra: Partial<RegionColorJob>) => runRegionColorJob({ width: size, height: size, line, paint: null, gap: 3, palette, saved: [], ...extra });
  const first = run(picture(false), { set: [{ x: 300, y: 300, color: 1 }, { x: 900, y: 200, color: 4 }] });
  const next = run(picture(true), { refs: [{ map: first.map, colors: first.colors }] });
  const i = next.labels[305 * size + 655] - 1;
  assert.ok(i >= 0);
  assert.deepEqual([next.colors[i], next.states[i]], [1, 'small']);
});
test('colours that meet without a line get a soft edge once, and the same edge after a new colour', () => {
  const set = [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 4 }];
  const r = job({ soft: true, set });
  const row = Array.from({ length: 12 }, (_, i) => px4(r.paint, 95 + i, 80)!);
  assert.ok(row.some((c) => c[0] > 64 && c[0] < 255), 'a mixed pixel where they meet');
  assert.ok(row.every((c) => c[3] === 255), 'no hole between the two');
  assert.equal(job({ soft: true, paint: r.paint, saved: saved(r) }).paint, null, 'stays as it is');
});

const split = (r: RegionColorResult, picture: Uint8Array, mode: 'hide' | 'near' | 'own' | 'fixed', color: Rgb = [0, 0, 0]) => {
  const rgb: Record<number, Rgb> = { 1: [255, 208, 160], 2: [128, 128, 192], 4: [64, 160, 64] };
  return splitCelLines({
    width: W, height: H, pictures: [picture], labels: r.labels, step: r.step, mode, color,
    flat: r.colors.map((c, i) => (r.shades[i] ? litColour(rgb[c!], rgb[r.shades[i]], { mode: 'multiply', opacity: 1 }) : c ? rgb[c] : null)),
    open: r.states.map((s) => !s || s === 'ask'),
  });
};

test('coloured lines leave the outline and take the colour asked for', () => {
  const r = job({ whole: true, set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const hide = split(r, shaded(), 'hide')!;
  assert.deepEqual(px4(hide.ink, 100, 80), [0, 0, 0, 0]);
  assert.deepEqual(px4(hide.ink, 40, 80), [0, 0, 0, 255]);
  assert.ok(hide.lines.every((v) => v === 0));
  assert.deepEqual(px4(split(r, shaded(), 'own')!.lines, 100, 80), [0, 60, 230, 255]);
  assert.deepEqual(px4(split(r, shaded(), 'fixed', [200, 100, 50])!.lines, 100, 80), [200, 100, 50, 255]);
  assert.deepEqual(px4(split(r, shaded(), 'near')!.lines, 100, 80), [128, 104, 120, 255], 'the darker side, with the shadow on it');
});

test('a coloured line that ends at an outline takes nothing from beyond it', () => {
  const px = new Uint8Array(W * H * 4);
  box(px, 20, 20, 120, 120, BLACK);
  fill(px, 20, 90, 120, 2, BLACK);
  fill(px, 78, 40, 2, 50, BLUE); // down to the outline, where the two inks mix
  fill(px, 78, 90, 2, 2, [0, 30, 115, 255]);
  const r = job({ line: px, set: [{ x: 50, y: 60, color: 1 }, { x: 50, y: 120, color: 4 }] });
  const lines = split(r, px, 'near')!.lines;
  for (let y = 42; y < 88; y++) assert.deepEqual(px4(lines, 78, y), [255, 208, 160, 255], `row ${y}`);
});
test('a drawing without colour is not taken apart, and one in blue pencil keeps its outline', () => {
  const plain = shaded(BLACK);
  assert.equal(split(job({ line: plain, whole: true, set: [{ x: 70, y: 80, color: 1 }] }), plain, 'hide'), null);
  const blue = new Uint8Array(W * H * 4);
  box(blue, 40, 20, 120, 120, BLUE);
  assert.equal(split(job({ line: blue, whole: true, set: [{ x: 70, y: 80, color: 1 }] }), blue, 'hide'), null);
});

test('a marker patch goes once its area is answered, stays until then, and leaves no rim', () => {
  const marked = shaded(RED);
  fill(marked, 102, 22, 56, 116, [180, 220, 255, 255]);
  const open = job({ line: marked, set: [{ x: 70, y: 80, color: 1 }] });
  assert.ok(open.map.regions.some((x) => x.mark), 'the marker colour is known');
  assert.deepEqual(px4(split(open, marked, 'hide')!.lines, 130, 80), [180, 220, 255, 255]);
  const done = job({ line: marked, whole: true, set: [{ x: 70, y: 80, color: 1 }, { x: 130, y: 80, color: 2 }] });
  const out = split(done, marked, 'hide')!;
  assert.ok(out.lines.every((v) => v === 0));
  for (let x = 102; x < 158; x++) assert.equal(px4(out.ink, x, 80)![3], 0, `left over at ${x}`);
});

test('the same marker colour suggests the same shadow where the shape gives no answer', () => {
  const first = new Uint8Array(W * H * 4);
  box(first, 20, 20, 60, 60, BLACK); fill(first, 22, 22, 56, 56, [180, 220, 255, 255]);
  const a = job({ line: first, whole: true, set: [{ x: 50, y: 50, color: 2 }] });
  const other = new Uint8Array(W * H * 4);
  box(other, 140, 100, 50, 14, BLACK); fill(other, 142, 102, 46, 10, [180, 220, 255, 255]);
  const b = job({ line: other, refs: [{ map: a.map, colors: a.colors.map((c, i) => colourKey(c, a.shades[i])) }] });
  const got = answer(b, 165, 107);
  assert.equal(got?.[1], 2, JSON.stringify(got));
});

test('faint lines beside dark ones close their areas too', () => {
  const areas = (px: Uint8Array) => segmentLines(px, W, H, { gap: 3, threshold: lineFrom(px, W, H) }).map.regions.length;
  assert.equal(areas(shaded([110, 110, 110, 26])), 3);
  // A soft shade without an edge is not a line
  const soft = shaded(BLACK);
  for (let y = 30; y < 130; y++) for (let x = 110; x < 150; x++) put(soft, x, y, [110, 110, 110, 26]);
  assert.equal(areas(soft), 3);
});

const layer = (id: string, parentId: string | null, orderKey: string, meta?: LayerModel['meta'], extra: Partial<LayerModel> = {}) =>
  ({ id, name: id, canvasId: 'c', parentId, orderKey, layerType: 'raster', isVisible: true, isLocked: false, opacity: 1, blendMode: 'normal', meta, ...extra }) as unknown as LayerModel;

test('the layers made from a drawing are not line art; the hidden drawing still is', () => {
  const layers = [
    layer('cel', null, 'a', undefined, { layerType: 'group' }), layer('paint', 'cel', 'a', { celPaint: { areas: [] } }), layer('shadow', 'cel', 'b', { celPart: 'shadow' }),
    layer('lines', 'cel', 'c', { celPart: 'lines' }), layer('ink', 'cel', 'd', { celPart: 'ink' }), layer('drawn', 'cel', 'e', { celPart: 'source' }, { isVisible: false }),
  ];
  const found = celColorLayers(layers, 'cel')!;
  assert.equal(found.line.id, 'drawn');
  assert.deepEqual(found.drawings.map((l) => l.id), ['drawn']);
  assert.deepEqual(Object.keys(found.parts).sort(), ['ink', 'lines', 'shadow']);
  assert.deepEqual(joinedLineArt(layers, found, () => 'line').lines.map((l) => l.id), ['drawn']);
});

test('what is saved survives reading, old files included', () => {
  assert.deepEqual(unpackPaintAreas({ areas: [1, 2, 3, 0] }).map((a) => a.shade), [undefined]);
  assert.equal(paintMeta([{ x: 1, y: 2, color: 1, state: 'sure' }]).shades, undefined, 'files without shadows stay as they were');
  assert.deepEqual(normalizePaintPalette([{ id: 1, color: '#112233', use: 'shadow' }, { id: 2, color: '#445566', use: 'x' }]), [{ id: 1, color: '#112233', use: 'shadow' }, { id: 2, color: '#445566' }]);
  const look = normalizeCelLook({ split: true, mode: 'odd', color: 'red', blend: { shadow: { mode: 'overlay', opacity: 0.5 }, light: { mode: '<b>', opacity: 9 } } });
  assert.deepEqual(look, { split: true, mode: 'hide', color: '#000000', blend: { shadow: { mode: 'overlay', opacity: 0.5 }, light: { mode: 'screen', opacity: 1 }, lines: { mode: 'normal', opacity: 1 } } });
});
