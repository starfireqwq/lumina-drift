import { computeStrokeBounds, sampleVectorStroke, type VectorStroke } from '@atelier/shared';
import { rasterizeCleanStrokes } from '../src/engine/cleanLineCore';
import { inkOf } from '../src/engine/regionColor';
import type { RegionColorResult } from '../src/engine/regionColorJob';
import type { CleanStroke } from '../src/engine/sketchCleanup';

export interface Image {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface Point { x: number; y: number }
type Normal = (p: Point) => number;
type Rgb = readonly [number, number, number];

export const ratio = (n: number, d: number) => d ? n / d : null;
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const samplesOf = (stroke: CleanStroke) => sampleVectorStroke(stroke as VectorStroke);

export function normalError(paths: readonly (readonly Point[])[], normal: Normal) {
  let maxPx = 0, squaredError = 0, variation = 0, length = 0;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = normal(path[i - 1]), b = normal(path[i]);
      const step = distance(path[i - 1], path[i]);
      maxPx = Math.max(maxPx, Math.abs(a), Math.abs(b));
      squaredError += step * (a * a + a * b + b * b) / 3;
      variation += Math.abs(b - a);
      length += step;
    }
  }
  return length ? { maxPx, rmsPx: Math.sqrt(squaredError / length), variationPer100Px: 100 * variation / length } : null;
}

export function channelFormat(image: Image, toPremultiplied: boolean): Image {
  const rgba = image.rgba.slice();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 255) continue;
    const scale = toPremultiplied ? a / 255 : a ? 255 / a : 0;
    for (let c = 0; c < 3; c++) rgba[i + c] = Math.min(255, Math.round(rgba[i + c] * scale));
  }
  return { ...image, rgba };
}

export function over(line: Image, paint: Uint8Array | null): Image {
  if (!paint) return line;
  const rgba = line.rgba.slice();
  for (let i = 0; i < rgba.length; i += 4) {
    const rest = 1 - rgba[i + 3] / 255;
    for (let c = 0; c < 4; c++) rgba[i + c] += Math.round(paint[i + c] * rest);
  }
  return { ...line, rgba };
}

export interface CleanupFixture {
  name: string;
  image: Image;
  inputStrokes: number;
  normal?: Normal;
  corners?: readonly Point[];
  interior?: Point;
}

export function cleanupFixtures(): CleanupFixture[] {
  const width = 224, height = 160;
  const corners = [{ x: 54, y: 25 }, { x: 161, y: 25 }, { x: 161, y: 132 }, { x: 54, y: 132 }];
  const square = (t: number, n: number): Point => {
    const k = Math.floor(t * 4) % 4, u = t * 4 - Math.floor(t * 4);
    const a = corners[k], b = corners[(k + 1) % 4];
    return { x: a.x + u * (b.x - a.x) + n * Math.sign(b.y - a.y), y: a.y + u * (b.y - a.y) - n * Math.sign(b.x - a.x) };
  };
  const straight = (t: number, n: number) => ({ x: 19 + 185 * t, y: 80 + n });
  const arc = (t: number, n: number) => {
    const a = Math.PI * (1.13 + 0.74 * t);
    return { x: 112 + (85 + n) * Math.cos(a), y: 122 + (85 + n) * Math.sin(a) };
  };
  function make(name: string, at: (t: number, offset: number) => Point, spec: Pick<CleanupFixture, 'normal' | 'corners' | 'interior'>) {
    const spans = [[0, 1], [0.01, 0.68], [0.15, 0.98], [0.37, 0.95], [0.53, 0.65]];
    const strokes = spans.map(([start, end], i): CleanStroke => {
      const baseWidth = i === 0 ? 2.1 : 1.25;
      const closed = !!spec.corners && i === 0;
      const knots = Array.from({ length: 57 }, (_, k) => start + (end - start) * k / 56);
      if (spec.corners) for (const t of [0.25, 0.5, 0.75]) if (t > start && t < end && !knots.includes(t)) knots.push(t);
      const anchors = knots.sort((a, b) => a - b).map(t => {
        const cornerTaper = spec.corners ? Math.abs(Math.sin(t * 4 * Math.PI)) : 1;
        const offset = cornerTaper * ((i ? 2.5 + 0.4 * i : 1.6) * Math.sin(t * (24 + 5 * i) + i) + (i === 4 ? 4 : 0));
        return { ...at(t, offset), pressure: 1, width: baseWidth };
      });
      if (closed) anchors[anchors.length - 1] = { ...anchors[0] };
      const style = { lineJoin: 'miter', miterLimit: 4 } as const;
      return { ...style, closed, color: '#161616', opacity: i === 0 ? 1 : 0.72, baseWidth, anchors, bounds: computeStrokeBounds(anchors, baseWidth, style) };
    });
    const image = { width, height, rgba: rasterizeCleanStrokes(strokes, width, height) };
    return { name, image, inputStrokes: spans.length, ...spec };
  }
  return [
    make('interleaved-line', straight, { normal: p => p.y - 80 }),
    make('interleaved-arc', arc, { normal: p => Math.hypot(p.x - 112, p.y - 122) - 85 }),
    make('sharp-square', square, { corners, interior: { x: 100, y: 80 } }),
  ];
}

export const fixtureColors: Rgb[] = [[229, 125, 113], [101, 166, 219], [246, 215, 113], [90, 200, 158], [160, 115, 204], [223, 179, 133]];
export const smallColorIds = [3, 4, 5];
export const motion = { dx: 250, dy: 50, rotationDeg: 30, gapWidthPx: 4 };

export function colorFixture(target: boolean) {
  const width = 2048, height = 384;
  const rgba = new Uint8Array(width * height * 4), paint = new Uint8Array(rgba.length);
  const truth = new Uint8Array(width * height), idealInk = new Uint8Array(truth.length);
  const angle = target ? motion.rotationDeg * Math.PI / 180 : 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const cx = 340 + (target ? motion.dx : 0), cy = 170 + (target ? motion.dy : 0);
  let gapPixels = 0;
  const ellipse = (x: number, y: number, rx: number, ry: number) => (Math.hypot(x / rx, y / ry) - 1) * Math.min(rx, ry);
  for (let py = cy - 150; py < cy + 150 && py < height; py++) {
    for (let px = cx - 155; px < cx + 155; px++) {
      const x = (px - cx) * cos + (py - cy) * sin, y = (py - cy) * cos - (px - cx) * sin;
      const head = ellipse(x, y, 91, 66), extra = ellipse(x - 121, y + 13, 19, 15);
      const eye = ellipse(x + 29, y + 16, 5.1, 3.9), glint = ellipse(x - 33, y + 20, 4.1, 3.7);
      const tuft = ellipse(x - 56, y - 1, 4.1, 10.7), seam = x - 8 - 0.15 * y;
      const internal = head < 0 ? Math.min(Math.abs(seam), Math.abs(eye), Math.abs(glint), Math.abs(tuft)) : Infinity;
      const alphaAt = (d: number) => Math.round(255 * Math.max(0, Math.min(1, 1.65 - d)));
      const gap = target && y < -60 && Math.abs(x) < motion.gapWidthPx / 2;
      const other = Math.min(Math.abs(extra), internal);
      const ideal = alphaAt(Math.min(Math.abs(head), other));
      const alpha = gap ? alphaAt(other) : ideal;
      const id = head < 0 ? eye < 0 ? 3 : glint < 0 ? 4 : tuft < 0 ? 5 : seam < 0 ? 1 : 2 : extra < 0 ? 6 : 0;
      const p = py * width + px;
      idealInk[p] = ideal;
      rgba[4 * p + 3] = alpha;
      truth[p] = id;
      if (id) paint.set([...fixtureColors[id - 1], 255], 4 * p);
      if (alpha !== ideal) gapPixels++;
    }
  }
  return { image: { width, height, rgba }, paint, truth, idealInk, gapPixels };
}

function edgeCoverage(line: Image, paint: Uint8Array | null, inside: (p: number) => boolean) {
  const { width, height, rgba } = line, ink = inkOf(rgba, width * height);
  let edgePixels = 0, whiteFringePixels = 0, white = 0;
  for (let p = 0; p < width * height; p++) {
    if (!inside(p)) continue;
    const i = 4 * p, opacity = ink(i), x = p % width;
    if (opacity >= 255 || (!opacity && !(x > 0 && ink(i - 4)) && !(x + 1 < width && ink(i + 4)) &&
        !(p >= width && ink(i - 4 * width)) && !(p + width < width * height && ink(i + 4 * width)))) continue;
    const uncovered = (1 - opacity / 255) * (1 - (paint?.[i + 3] ?? 0) / 255);
    if (uncovered > 1 / 255) whiteFringePixels++;
    white += uncovered;
    edgePixels++;
  }
  return { edgePixels, whiteFringePixels, whiteFringeRate: ratio(whiteFringePixels, edgePixels), meanWhiteContribution: ratio(white, edgePixels) };
}

export function scoreColor(fixture: ReturnType<typeof colorFixture>, paint: Uint8Array | null) {
  const { truth, idealInk, image } = fixture;
  const regions = fixtureColors.map((rgb, i) => ({ id: i + 1, rgb, small: smallColorIds.includes(i + 1), pixels: 0, correct: 0, wrong: 0, unfilled: 0 }));
  let backgroundPixels = 0, backgroundLeakPixels = 0;
  for (let p = 0; p < truth.length; p++) {
    const id = truth[p], i = 4 * p, alpha = paint?.[i + 3] ?? 0;
    if (idealInk[p]) continue;
    if (!id) {
      backgroundPixels++;
      if (alpha) backgroundLeakPixels++;
      continue;
    }
    const r = regions[id - 1];
    r.pixels++;
    if (!alpha) r.unfilled++;
    else if (alpha === 255 && r.rgb.every((c, k) => paint![i + k] === c)) r.correct++;
    else r.wrong++;
  }
  const detail = regions.map(r => ({ ...r, correctCoverage: ratio(r.correct, r.pixels) }));
  const covered = (r: typeof detail[number]) => r.correctCoverage !== null && r.correctCoverage >= 0.95;
  const total = regions.reduce((n, r) => n + r.pixels, 0);
  const right = regions.reduce((n, r) => n + r.correct, 0);
  const wrong = regions.reduce((n, r) => n + r.wrong, 0);
  return {
    correctRegionCoverage: ratio(detail.filter(covered).length, detail.length),
    correctPixelCoverage: ratio(right, total),
    wrongFillRate: ratio(wrong, total),
    wrongAmongPainted: ratio(wrong, right + wrong),
    smallRegionRetention: ratio(detail.filter(r => r.small && covered(r)).length, smallColorIds.length),
    backgroundPixels, backgroundLeakPixels, backgroundLeakRate: ratio(backgroundLeakPixels, backgroundPixels),
    boundary: edgeCoverage(image, paint, p => truth[p] > 0),
    boundaryOfCoveredRegions: edgeCoverage(image, paint, p => truth[p] > 0 && covered(detail[truth[p] - 1])),
    regions: detail,
  };
}

export function observeColor(line: Image, result: RegionColorResult) {
  const { labels, step, map, paint, states } = result;
  const label = (p: number) => labels[Math.floor(Math.floor(p / line.width) / step) * map.width + Math.floor((p % line.width) / step)];
  const exterior = map.regions.map(r => !!(r.exterior || r.edge));
  let inferredBackgroundPaintPixels = 0;
  for (let p = 0; p < line.width * line.height; p++) {
    if (paint?.[4 * p + 3] && exterior[label(p) - 1]) inferredBackgroundPaintPixels++;
  }
  return {
    regions: map.regions.length,
    autoRegions: states.filter(s => s === 'auto').length,
    askRegions: states.filter(s => s === 'ask').length,
    smallRegions: states.filter(s => s === 'small').length,
    inferredBackgroundPaintPixels,
    boundaryOfAutoRegions: edgeCoverage(line, paint, p => {
      const id = label(p) - 1;
      return states[id] === 'auto' && !exterior[id] && !!result.colors[id];
    }),
  };
}
