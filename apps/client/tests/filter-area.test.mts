import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PIXEL_FILTER_RUNNERS, runPixelFilter, type FilterValues } from '@atelier/shared';
import { changedFilterTiles, cutPixels, filterArea, filterReach, filterUsesLocalPixels, sameBytes, strips } from '../src/engine/filterArea.ts';
import { layerAreaIs, readLayerArea } from '../src/engine/filterLayerIo.ts';
import { splitLineInView, visibleSplitX } from '../src/engine/filterSplit.ts';
import { BUILTIN_FILTERS, defaultFilterValues } from '../src/utils/filterRegistry.ts';

/** Painted blocks, see-through blocks and noise, so every filter has edges to work on */
function picture(width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4);
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = ((x >> 5) + (y >> 5)) % 3 ? ((x >> 6) % 2 ? 0 : 255) : (random() * 256) | 0;
      for (let c = 0; c < 3; c++) pixels[i + c] = (random() * (alpha + 1)) | 0;
      pixels[i + 3] = alpha;
    }
  }
  return pixels;
}

test('a filter worked out around the selection gives the same pixels as on the whole layer', () => {
  const long = 1100;
  const short = 24;
  for (const [width, height] of [[long, short], [short, long]]) {
    const source = picture(width, height);
    const whole = { x: 0, y: 0, w: width, h: height };
    for (const def of BUILTIN_FILTERS.filter((entry) => !entry.tool && filterUsesLocalPixels(entry.id))) {
      const defaults = defaultFilterValues(def);
      const at = (pick: 'min' | 'max'): FilterValues => ({
        ...defaults, ...Object.fromEntries(def.params.flatMap((p) => (p.kind === 'range' ? [[p.key, p[pick]]] : []))),
      });
      for (const values of [defaults, at('min'), at('max')]) {
        const reach = filterReach(def.id, values)!;
        const middle = long / 2;
        const bounds = width > height ? { minX: middle, maxX: middle + 40, minY: 0, maxY: short - 1 } : { minX: 0, maxX: short - 1, minY: middle, maxY: middle + 40 };
        const { input, rect } = filterArea(reach, bounds, width, height, 32);
        const full = runPixelFilter(PIXEL_FILTER_RUNNERS[def.id], source, width, height, values);
        const part = runPixelFilter(PIXEL_FILTER_RUNNERS[def.id], cutPixels(source, whole, input), input.w, input.h, values);
        assert.ok(sameBytes(cutPixels(full, whole, rect), cutPixels(part, input, rect)), `${def.id} ${JSON.stringify(values)}`);
      }
    }
  }
});

test('filters that depend on the whole picture still read all of it but change only the selection', () => {
  for (const id of ['radialBlur', 'spin', 'twirl', 'halftone', 'mosaic', 'noise', 'plugin:x']) assert.equal(filterReach(id, {}), null, id);
  const { input, rect } = filterArea(null, { minX: 300, minY: 10, maxX: 511, maxY: 256 }, 8600, 6000, 256);
  assert.deepEqual(input, { x: 0, y: 0, w: 8600, h: 6000 });
  assert.deepEqual(rect, { x: 256, y: 0, w: 256, h: 512 });
  assert.deepEqual(filterArea(33, { minX: 8500, minY: 5900, maxX: 8599, maxY: 5999 }, 8600, 6000, 256), {
    rect: { x: 8448, y: 5888, w: 152, h: 112 }, input: { x: 8415, y: 5855, w: 185, h: 145 },
  });
  assert.deepEqual(filterArea(8, null, 100, 50, 256).input, { x: 0, y: 0, w: 100, h: 50 });
  assert.equal(strips({ x: 0, y: 0, w: 8600, h: 6000 }, 4 * 1048576).reduce((rows, part) => rows + part.h, 0), 6000);
});

test('only the tiles a filter changed are kept, with what they were before', async () => {
  const rect = { x: 256, y: 512, w: 300, h: 256 };
  const source = new Uint8Array(rect.w * rect.h * 4).fill(9);
  const output = new Uint8Array(source);
  output[(10 * rect.w + 290) * 4] = 200;
  const tiles = await changedFilterTiles(source, output, rect, 256, () => false);
  assert.deepEqual(tiles?.after.map(({ col, row, width, height }) => ({ col, row, width, height })), [{ col: 2, row: 2, width: 44, height: 256 }]);
  assert.equal((tiles!.after[0].data as Uint8Array)[(10 * 44 + 34) * 4], 200);
  assert.ok((tiles!.before[0].data as Uint8Array).every((value) => value === 9));
  const fresh = await changedFilterTiles(null, output, rect, 256, () => false);
  assert.deepEqual([fresh?.before.length, fresh?.after.length], [0, 2]);
  assert.equal(await changedFilterTiles(source, output, rect, 256, () => true), null);
});

test('the before | after line and its knob stay on what the view shows', () => {
  const view = (zoom: number, dx: number, dy: number, degrees = 0) => (x: number, y: number) => {
    const r = degrees * Math.PI / 180;
    return { x: (x * Math.cos(r) - y * Math.sin(r)) * zoom + dx, y: (x * Math.sin(r) + y * Math.cos(r)) * zoom + dy };
  };
  const canvas = { x: 0, y: 0, w: 8600, h: 6000 };
  // Zoomed in on the top left corner: the middle of the canvas is far off screen
  const corner = view(1, 0, 0);
  assert.equal(splitLineInView(4300, canvas, corner, 1000, 700), null);
  assert.equal(visibleSplitX(canvas, corner, 1000, 700), 500);
  const seen = splitLineInView(500, canvas, corner, 1000, 700)!;
  assert.deepEqual(seen.knob, { x: 500, y: 350 });
  // A line on screen stays where it is, and one dragged to the edge still counts
  assert.ok(splitLineInView(0, canvas, corner, 1000, 700));
  // A selected corner: the line outside it is not shown, the middle of the selection is used
  const picked = { x: 1000, y: 800, w: 400, h: 300 };
  const fit = view(0.1, 50, 50);
  assert.equal(splitLineInView(4300, picked, fit, 1000, 700), null);
  const x = visibleSplitX(picked, fit, 1000, 700)!;
  assert.ok(Math.abs(x - 1200) < 0.01);
  // It is only 30 px high there: the knob goes below it instead of covering it
  const small = splitLineInView(x, picked, fit, 1000, 700)!;
  assert.ok(small.knob.y > small.to.y + 18 && small.knob.y < 700);
  assert.ok(small.label.y + 18 < small.from.y);
  // Turned and zoomed views
  for (const degrees of [30, 90, 200]) {
    const turned = view(1.5, 400, 300, degrees);
    const mid = visibleSplitX(canvas, turned, 1000, 700)!;
    const line = splitLineInView(mid, canvas, turned, 1000, 700)!;
    assert.ok(line.knob.x >= 20 && line.knob.x <= 980 && line.knob.y >= 20 && line.knob.y <= 680, `${degrees}`);
  }
  assert.equal(visibleSplitX(picked, view(1, 5000, 0), 1000, 700), null);
});

test('a big layer is read in tile-high strips, a few at a time, and given up when it changes', async () => {
  const w = 8600, h = 1300;
  const pixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < pixels.length; i += 997) pixels[i] = (i % 251) + 1;
  const item = { version: 1 };
  let open = 0, most = 0, whole = 0;
  const read: number[][] = [];
  const lm = {
    getLayerItem: () => item,
    readAsync: async (_id: string, [r]: [{ x: number; y: number; w: number; h: number }]) => {
      if (r.h === h) whole++; else read.push([r.y, r.h]);
      most = Math.max(most, ++open);
      const out = pixels.slice(r.y * w * 4, (r.y + r.h) * w * 4);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      return [out];
    },
  } as never;
  const rect = { x: 0, y: 0, w, h };
  const got = await readLayerArea(lm, 'a', rect, () => false);
  assert.ok(got && sameBytes(got, pixels));
  assert.ok(read.every(([y]) => y % 256 === 0), 'strips start on tile edges');
  assert.equal(most, 3);
  assert.equal(whole, 0);
  assert.equal(await layerAreaIs(lm, 'a', rect, pixels, () => false), true);
  const other = pixels.slice();
  other[other.length - 1] ^= 1;
  assert.equal(await layerAreaIs(lm, 'a', rect, other, () => false), false);
  assert.equal(await layerAreaIs(lm, 'a', rect, pixels, () => true), null);
  // Edited half-way: read again in one go, so all of it is of one moment
  read.length = 0;
  setTimeout(() => { item.version++; }, 0);
  const again = await readLayerArea(lm, 'a', rect, () => false);
  assert.ok(again && sameBytes(again, pixels));
  assert.equal(whole, 1);
});

test('the light over a filter window moves in steps while pixels are read back', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.match(css, /\.atelier-filter-refine\[data-on='true'\] \{ animation: atelierLightSweep [\d.]+s steps\(/);
});
