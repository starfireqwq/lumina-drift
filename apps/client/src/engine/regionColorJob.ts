import { nextSwatchId, rgbSwatch, swatchRgb, type PaintArea, type PaintAreaState, type PaintSwatch } from '@atelier/shared';
import { guessColors, lineFrom, segmentLines, smallArea, SURE_ENOUGH, type ColoredFrame, type RegionMap } from './regionColor';

/** One cel of 跨格自動上色. Pixels are premultiplied, like the layers' tiles. */
export interface RegionColorJob {
  width: number;
  height: number;
  line: Uint8Array;
  /** The areas of this line art from an earlier result with the same gap; `line` is not looked at then */
  cut?: { map: RegionMap; labels: Uint16Array };
  /** The colour layer as it is, if there is one */
  paint: Uint8Array | null;
  /** Openings in the lines up to about twice this many px count as closed */
  gap: number;
  palette: PaintSwatch[];
  saved: PaintArea[];
  /** The painter's own answers */
  set?: Array<{ x: number; y: number; color: number }>;
  /** What the painter left without a colour stays without one (the frame the colours are taken from) */
  whole?: boolean;
  /** Coloured frames to carry colours over from, nearest first */
  refs?: ColoredFrame[];
}

export interface RegionColorResult {
  map: RegionMap;
  colors: Array<number | null>;
  /** null: nothing known about the area yet */
  states: Array<PaintAreaState | null>;
  areas: PaintArea[];
  /** The palette with the colours found on the layer added */
  palette: PaintSwatch[];
  /** Which area each pixel belongs to, `step` px per entry */
  labels: Uint16Array;
  step: number;
  /** The new colour layer; none when it stays as it is */
  paint: Uint8Array | null;
  /** The answers in `set` that hit a line or the outside of the picture */
  missed: number;
}

/** Larger pictures are cut into areas at half (a third …) the size; the edges lie under the lines */
const MAX_PIXELS = 12_000_000;

function shrink(line: Uint8Array, width: number, height: number, step: number) {
  const w = Math.ceil(width / step), h = Math.ceil(height / step);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = -1, at = 0;
      for (let v = y * step; v < Math.min(height, (y + 1) * step); v++) {
        for (let u = x * step; u < Math.min(width, (x + 1) * step); u++) {
          const i = (v * width + u) * 4;
          // The densest pixel; among equals the darkest, so thin lines on white paper stay
          const ink = line[i + 3] * 1024 - (line[i] + line[i + 1] + line[i + 2]);
          if (ink > best) { best = ink; at = i; }
        }
      }
      out.set(line.subarray(at, at + 4), (y * w + x) * 4);
    }
  }
  return { px: out, w, h };
}

const same = (a: readonly number[], b: readonly number[]) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;

export function runRegionColorJob(job: RegionColorJob): RegionColorResult {
  const { width, height, line, paint } = job;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / MAX_PIXELS)));
  const w = Math.ceil(width / step), h = Math.ceil(height / step);
  const cut = () => {
    const px = step === 1 ? line : shrink(line, width, height, step).px;
    return segmentLines(px, w, h, { gap: job.gap / step, threshold: lineFrom(px, w, h) });
  };
  const { map, labels } = job.cut ?? cut();
  const { regions } = map;
  const palette = job.palette.map((s) => ({ ...s }));
  const rgbOf = new Map(palette.map((s) => [s.id, swatchRgb(s.color)]));

  // The colour that covers most of each area now: the painter may have changed it with any tool
  const tally = regions.map(() => new Map<number, number>());
  if (paint) {
    for (let y = 0; y < h; y++) {
      const row = Math.min(height - 1, y * step + (step >> 1)) * width;
      for (let x = 0; x < w; x++) {
        const id = labels[y * w + x];
        if (!id) continue;
        const i = (row + Math.min(width - 1, x * step + (step >> 1))) * 4;
        const a = paint[i + 3];
        const key = a < 128 ? -1 : a === 255 ? (paint[i] << 16) | (paint[i + 1] << 8) | paint[i + 2]
          : (Math.min(255, Math.round((paint[i] * 255) / a)) << 16) | (Math.min(255, Math.round((paint[i + 1] * 255) / a)) << 8) | Math.min(255, Math.round((paint[i + 2] * 255) / a));
        tally[id - 1].set(key, (tally[id - 1].get(key) ?? 0) + 1);
      }
    }
  }
  /** Per area: rgb, or null where it is empty */
  const now = tally.map((colors) => {
    let best = -1, most = 0;
    for (const [key, n] of colors) if (n > most) { most = n; best = key; }
    return best < 0 ? null : ([best >> 16, (best >> 8) & 255, best & 255] as const);
  });
  const swatchFor = (rgb: readonly [number, number, number]): number => {
    for (const [id, color] of rgbOf) if (same(color, rgb)) return id;
    const id = nextSwatchId(palette);
    palette.push({ id, color: rgbSwatch(...rgb) });
    rgbOf.set(id, [...rgb]);
    return id;
  };

  const colors: Array<number | null> = regions.map(() => null);
  const states: Array<PaintAreaState | null> = regions.map(() => null);
  const at = (x: number, y: number) => {
    const u = Math.floor(x / step), v = Math.floor(y / step);
    return u < 0 || v < 0 || u >= w || v >= h ? 0 : labels[v * w + u];
  };
  for (const area of job.saved) {
    const id = at(area.x, area.y);
    if (!id || states[id - 1] === 'sure' || (states[id - 1] && area.state !== 'sure')) continue;
    colors[id - 1] = area.color !== null && area.color > 0 && !rgbOf.has(area.color) ? null : area.color;
    states[id - 1] = colors[id - 1] === null ? 'ask' : area.state;
  }
  regions.forEach((_, i) => {
    const seen = now[i];
    const known = states[i] !== null && states[i] !== 'ask';
    const expected = known && colors[i] ? rgbOf.get(colors[i]!)! : null;
    if (seen ? !expected || !same(seen, expected) : paint && expected) {
      // Painted (or cleared) by hand since: that is an answer. An area nobody has touched is not
      colors[i] = seen ? swatchFor(seen) : 0;
      states[i] = 'sure';
    } else if (job.whole && states[i] === null) {
      colors[i] = 0;
      states[i] = 'sure';
    } else if (job.whole && known) states[i] = 'sure';
  });
  let missed = 0;
  for (const { x, y, color } of job.set ?? []) {
    const id = at(x, y);
    if (!id) { missed++; continue; }
    colors[id - 1] = color;
    states[id - 1] = 'sure';
  }
  if (job.refs) {
    const guesses = guessColors(job.refs, map);
    const small = smallArea(w, h);
    regions.forEach((r, i) => {
      if (states[i] === 'sure') return;
      const { color, sure } = guesses[i];
      colors[i] = color as number | null;
      states[i] = color !== null && sure >= SURE_ENOUGH ? 'auto' : r.area < small ? 'small' : 'ask';
    });
    // A small piece nobody knows takes the colour it shares the most line with
    regions.forEach((r, i) => {
      if (states[i] !== 'small' || colors[i] !== null) return;
      const next = [...r.near].sort((a, b) => b[1] - a[1]).find(([id]) => colors[id - 1] !== null && states[id - 1] !== 'ask' && states[id - 1] !== 'small');
      colors[i] = next ? colors[next[0] - 1] : 0;
    });
  }

  // Only areas whose colour changes are painted, so shading done by hand in the others stays
  const target = regions.map((_, i) => (states[i] && states[i] !== 'ask' && colors[i] ? rgbOf.get(colors[i]!) ?? null : null));
  const redo = regions.map((_, i) => (target[i] ? !now[i] || !same(now[i]!, target[i]!) : Boolean(now[i])));
  let out: Uint8Array | null = null;
  if (redo.some(Boolean)) {
    out = paint ? new Uint8Array(paint) : new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / step) * w;
      for (let x = 0; x < width; x++) {
        const id = labels[row + Math.floor(x / step)];
        if (!id || !redo[id - 1]) continue;
        const i = (y * width + x) * 4, rgb = target[id - 1];
        out[i] = rgb ? rgb[0] : 0; out[i + 1] = rgb ? rgb[1] : 0; out[i + 2] = rgb ? rgb[2] : 0; out[i + 3] = rgb ? 255 : 0;
      }
    }
  }
  const areas: PaintArea[] = regions.flatMap((r, i) => (states[i]
    ? [{ x: r.seed[0] * step + (step >> 1), y: r.seed[1] * step + (step >> 1), color: colors[i], state: states[i]! }] : []));
  return { map, colors, states, areas, palette, labels, step, paint: out, missed };
}

/** Another colour for a palette entry: changes the pixels that have the old one, and only those */
export function recolorPixels(px: Uint8Array, from: readonly number[], to: readonly number[]): Uint8Array | null {
  let out: Uint8Array | null = null;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (!a) continue;
    const near = Math.max(1, Math.round(255 / a)); // see-through pixels are rounded more
    if (a < 24 || Math.abs((px[i] * 255) / a - from[0]) > near || Math.abs((px[i + 1] * 255) / a - from[1]) > near || Math.abs((px[i + 2] * 255) / a - from[2]) > near) continue;
    out ??= new Uint8Array(px);
    for (let c = 0; c < 3; c++) out[i + c] = Math.round((to[c] * a) / 255);
  }
  return out;
}

export type RegionWork = ({ kind: 'color' } & RegionColorJob) | { kind: 'recolor'; pixels: Uint8Array; from: number[]; to: number[] };
export type RegionWorkResult<W extends RegionWork> = W extends { kind: 'color' } ? RegionColorResult : Uint8Array | null;
export const doRegionWork = <W extends RegionWork>(work: W): RegionWorkResult<W> =>
  (work.kind === 'color' ? runRegionColorJob(work) : recolorPixels(work.pixels, work.from, work.to)) as RegionWorkResult<W>;

/** Off the main thread; ended at once when cancelled. The layers' pixels are handed over, not copied. */
export function runRegionWork<W extends RegionWork>(work: W, signal?: AbortSignal): Promise<RegionWorkResult<W>> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') return Promise.resolve(doRegionWork(work));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/region-color.worker.ts', import.meta.url), { type: 'module' });
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      settle();
    };
    const abort = () => finish(() => reject(signal!.reason));
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<{ result?: RegionWorkResult<W>; error?: string }>) =>
      finish(() => (data.error ? reject(new Error(data.error)) : resolve(data.result as RegionWorkResult<W>)));
    worker.onerror = (event) => finish(() => reject(new Error(event.message || 'region-color worker failed')));
    const buffers = new Set<ArrayBufferLike>(work.kind === 'color' ? [work.line.buffer, ...(work.paint ? [work.paint.buffer] : [])] : [work.pixels.buffer]);
    worker.postMessage(work, [...buffers] as Transferable[]);
  });
}
