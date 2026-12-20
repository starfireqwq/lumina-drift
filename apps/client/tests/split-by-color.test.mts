import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPixelsToHistogram, colorKeyToHex, colorSortKey, createColorHistogram, groupColors, pixelColorKey,
  splitPixelsByGroup, swatchNameFor,
} from '../src/engine/splitByColor.ts';

/** premultiplied pixels */
const px = (...list: Array<[number, number, number, number]>) => {
  const out = new Uint8Array(list.length * 4);
  list.forEach(([r, g, b, a], i) => {
    out.set([Math.round(r * a / 255), Math.round(g * a / 255), Math.round(b * a / 255), a], i * 4);
  });
  return out;
};

test('split by colour: soft edges of a flat colour count as that colour', () => {
  assert.equal(pixelColorKey(255, 0, 0, 255), 0xff0000);
  const half = px([255, 0, 0, 128]);
  assert.equal(colorKeyToHex(pixelColorKey(half[0], half[1], half[2], half[3])), '#FF0000');
});

test('split by colour: big colours become groups, anti-aliasing joins the nearest one', () => {
  const red = Array.from({ length: 200 }, () => [255, 0, 0, 255] as [number, number, number, number]);
  const black = Array.from({ length: 100 }, () => [0, 0, 0, 255] as [number, number, number, number]);
  const blend = [[100, 0, 0, 255] as [number, number, number, number], [200, 10, 10, 255] as [number, number, number, number]];
  const pixels = px(...red, ...black, ...blend, [250, 4, 4, 255], [0, 0, 0, 0]);
  const h = createColorHistogram();
  addPixelsToHistogram(h, pixels);
  assert.equal(h.total, 303);
  const groups = groupColors(h, { tolerance: 10 });
  assert.deepEqual(groups.colors.map(colorKeyToHex), ['#FF0000', '#000000']);
  assert.deepEqual(groups.counts, [202, 101]); // 200 red + near red (250,4,4) + (200,10,10); 100 black + (100,0,0)
  const parts = splitPixelsByGroup(pixels, groups);
  assert.equal(parts.length, 2);
  const painted = (p: Uint8Array | null) => { let n = 0; for (let i = 3; i < (p?.length ?? 0); i += 4) if (p![i]) n++; return n; };
  assert.equal(painted(parts[0]), 202);
  assert.equal(painted(parts[1]), 101);
  // every painted pixel lands in exactly one part, unchanged
  for (let i = 0; i < pixels.length; i += 4) {
    const owners = parts.filter((p) => p && p[i + 3]);
    assert.equal(owners.length, pixels[i + 3] ? 1 : 0);
    if (owners[0]) assert.deepEqual([...owners[0].subarray(i, i + 4)], [...pixels.subarray(i, i + 4)]);
  }
});

test('split by colour: zero tolerance keeps close colours apart, a cap limits the layers', () => {
  const pixels = px(...Array.from({ length: 50 }, () => [10, 10, 10, 255] as [number, number, number, number]),
    ...Array.from({ length: 50 }, () => [14, 10, 10, 255] as [number, number, number, number]),
    ...Array.from({ length: 50 }, () => [0, 0, 255, 255] as [number, number, number, number]));
  const h = createColorHistogram();
  addPixelsToHistogram(h, pixels);
  assert.equal(groupColors(h, { tolerance: 0 }).colors.length, 3);
  assert.equal(groupColors(h, { tolerance: 5 }).colors.length, 2);
  assert.equal(groupColors(h, { tolerance: 0, maxGroups: 1 }).colors.length, 1);
  assert.equal(splitPixelsByGroup(pixels, groupColors(h, { tolerance: 0, maxGroups: 1 }))[0]?.length, pixels.length);
});

test('split by colour: swatch names and the colour order', () => {
  const swatches = [{ hex: '#FF0000', name: '紅' }, { hex: '#00FF00' }, { hex: '#FE0101', name: '朱' }];
  assert.equal(swatchNameFor(0xfe0101, swatches, 5), '朱');
  assert.equal(swatchNameFor(0x00ff00, swatches, 5), null); // unnamed swatch
  assert.equal(swatchNameFor(0x0000ff, swatches, 5), null);
  assert.ok(colorSortKey(0xffffff) < colorSortKey(0x000000)); // greys light to dark
  assert.ok(colorSortKey(0x000000) < colorSortKey(0xff0000)); // greys before hues
  assert.ok(colorSortKey(0xff0000) < colorSortKey(0x00ff00));
  assert.ok(colorSortKey(0x00ff00) < colorSortKey(0x0000ff));
});

test('a faint anti-aliased rim never becomes a layer of its own', () => {
  const px: number[] = [];
  for (let i = 0; i < 400; i++) px.push(255, 32, 32, 255); // #FF2020
  for (let i = 0; i < 40; i++) px.push(4, 0, 0, 4); // its faint rim, un-premultiplied #FF0000
  for (let i = 0; i < 400; i++) px.push(32, 96, 255, 255); // #2060FF
  for (let i = 0; i < 40; i++) px.push(0, 0, 3, 3); // #0000FF rim
  const h = createColorHistogram();
  addPixelsToHistogram(h, new Uint8Array(px));
  const groups = groupColors(h, { tolerance: 12 });
  assert.deepEqual(groups.colors.map(colorKeyToHex).sort(), ['#2060FF', '#FF2020']);
  assert.deepEqual(groups.counts, [440, 440]);
});
