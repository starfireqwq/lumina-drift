import { guessColors, inkOf, lineFrom, segmentLines, SURE_ENOUGH } from './regionColor';

export interface SquiggleStroke {
  id: string;
  /** #RGB, #RGBA, #RRGGBB, #RRGGBBAA or transparent */
  color: string;
  points: Array<{ x: number; y: number }>;
  width?: number;
  /** Only the exterior component containing the first sample may be filled. */
  allowExterior?: boolean;
}
export interface SquiggleLayerMeta {
  enabled: boolean;
  sourceLineLayerIds: string[];
  gapPx: number;
  strokes: SquiggleStroke[];
  lineHash?: string;
}
type Pixels = Uint8Array | Uint8ClampedArray;
type Options = { gapPx?: number; threshold?: number };

function premultiply(color: string) {
  if (color === 'transparent') return [0,0,0,0];
  if (!/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) return null;
  const hex = color.length <= 5 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
  const alpha = parseInt(hex.slice(6) || 'ff', 16);
  return [...[0,2,4].map(i => Math.round(parseInt(hex.slice(i,i+2),16) * alpha / 255)), alpha];
}

function segment(px: Pixels, w: number, h: number, opts: Options) {
  const threshold = opts.threshold ?? lineFrom(px, w, h);
  return { ...segmentLines(px, w, h, { gap: opts.gapPx ?? 1, threshold }), threshold };
}

function assign(px: Pixels, cut: ReturnType<typeof segment>, strokes: readonly SquiggleStroke[]) {
  const { map: { width: w, height: h, regions }, labels, threshold } = cut;
  const ink = inkOf(px, labels.length);
  // Labels extend under the ink for compositing. Never use that overlap as a seed.
  const wall = Math.min(Math.max(1, threshold), Math.max(8, Math.round(threshold * 0.28)));
  function at(x: number, y: number) {
    if (!(x >= 0 && x < w && y >= 0 && y < h)) return 0;
    const p = Math.floor(y)*w + Math.floor(x);
    return ink(p*4) >= wall ? 0 : labels[p];
  }
  const owners = regions.map<number | null>(() => null);
  strokes.forEach((stroke, index) => {
    const first = stroke.points[0];
    if (!first || !premultiply(stroke.color)) return;
    const allowed = stroke.allowExterior ? at(first.x, first.y) : 0;
    stroke.points.forEach((point, i) => {
      const prev = stroke.points[i-1] ?? point;
      const dx = point.x-prev.x, dy = point.y-prev.y;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
      // Out-of-canvas metadata cannot force an unbounded walk.
      const count = steps > 2*Math.max(w,h) ? 1 : steps;
      for (let k = 1; k <= count; k++) {
        const id = at(prev.x + dx*k/count, prev.y + dy*k/count);
        const r = regions[id-1];
        if (r && (id === allowed || !(r.edge || r.exterior))) owners[id-1] = index + 1;
      }
    });
  });
  return owners;
}

export function renderSquiggleFillLayer(lineRgba: Pixels, width: number, height: number,
  strokes: readonly SquiggleStroke[], opts: Options = {}): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  if (!strokes.length || !out.length) return out;
  const cut = segment(lineRgba, width, height, opts);
  const palette = assign(lineRgba, cut, strokes).map(id => id && premultiply(strokes[id-1].color));
  for (let p = 0; p < cut.labels.length; p++) {
    const color = palette[cut.labels[p]-1];
    if (color) out.set(color, p*4);
  }
  return out;
}

export function propagateSquiggleStrokesToNextFrame(prevLineRgba: Pixels, nextLineRgba: Pixels,
  width: number, height: number, prevStrokes: readonly SquiggleStroke[], opts: Options = {}): SquiggleStroke[] {
  if (!prevStrokes.length || !width || !height) return [];
  const prev = segment(prevLineRgba, width, height, opts);
  const colors = assign(prevLineRgba, prev, prevStrokes);
  const { map } = segment(nextLineRgba, width, height, opts);
  const guesses = guessColors([{ map: prev.map, colors }], map);
  const seeds: SquiggleStroke[] = [];
  guesses.forEach(({ color, sure }, i) => {
    if (typeof color !== 'number' || sure < SURE_ENOUGH) return;
    const stroke = prevStrokes[color-1], region = map.regions[i];
    if ((region.edge || region.exterior) && !stroke.allowExterior) return;
    const [x, y] = region.seed;
    seeds.push({ ...stroke, id: 'seed-' + region.id, points: [{ x, y }] });
  });
  return seeds;
}
