import { nextSwatchId, rgbSwatch, SHADE_USES, swatchRgb, type PaintArea, type PaintAreaState, type PaintSwatch, type ShadeUse } from '@atelier/shared';
import { splitCelLines, type CelLinesJob, type CelLinesResult } from './celLines';
import { guessColors, lineFrom, sameMark, segmentLines, smallArea, SURE_ENOUGH, type ColoredFrame, type RegionMap } from './regionColor';

/** One cel of 跨格自動上色. Pixels are premultiplied, like the layers' tiles. */
export interface RegionColorJob {
  width: number;
  height: number;
  line: Uint8Array;
  /** The areas of this line art from an earlier result with the same gap; `line` is not looked at then */
  cut?: { map: RegionMap; labels: Uint16Array };
  /** The colour layer as it is, if there is one */
  paint: Uint8Array | null;
  /** The shadow and highlight layers as they are, if there are any */
  shade?: Partial<Record<ShadeUse, Uint8Array | null>>;
  /** The coloured lines are not on top any more: colours that meet get a smooth edge */
  soft?: boolean;
  /** A palette colour that has just been replaced: edges mixed with it are mixed again */
  was?: readonly [number, number, number];
  /** Openings in the lines up to about twice this many px count as closed */
  gap: number;
  palette: PaintSwatch[];
  saved: PaintArea[];
  /** The painter's own answers */
  set?: Array<{ x: number; y: number; color: number }>;
  /** Suggestions the painter has accepted as they are */
  answers?: PaintArea[];
  /** What the painter left without a colour stays without one (the frame the colours are taken from) */
  whole?: boolean;
  /** Coloured frames to carry colours over from, nearest first */
  refs?: ColoredFrame[];
}

export interface RegionColorResult {
  map: RegionMap;
  colors: Array<number | null>;
  /** The shadow or highlight entry on it; 0 = none */
  shades: number[];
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
  /** The same for the shadow and highlight layers */
  shade: Record<ShadeUse, Uint8Array | null>;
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

type Flat = readonly [number, number, number] | null;

/** An area's colour and the shade on it as one thing to carry to the next cel */
export const colourKey = (color: number | null, shade: number) => (shade ? `${color ?? 0}/${shade}` : color);
const readKey = (key: string | number | null): [number | null, number] => {
  if (typeof key !== 'string') return [key, 0];
  const [color, shade] = key.split('/').map(Number);
  return [color || null, shade];
};

export function runRegionColorJob(job: RegionColorJob): RegionColorResult {
  const { width, height, line, paint } = job;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / MAX_PIXELS)));
  const w = Math.ceil(width / step), h = Math.ceil(height / step);
  const cut = (retryAt?: (p: number) => boolean) => {
    const px = step === 1 ? line : shrink(line, width, height, step).px;
    return segmentLines(px, w, h, { gap: job.gap / step, retryAt, threshold: lineFrom(px, w, h) });
  };
  const { map, labels } = job.cut ?? cut();
  const { regions } = map;
  const palette = job.palette.map((s) => ({ ...s }));
  const rgbOf = new Map(palette.map((s) => [s.id, swatchRgb(s.color)]));

  const useOf = new Map(palette.map((s) => [s.id, s.use]));

  /** Per area, the colour that covers most of it on a layer (the painter may have changed it with any tool); null = empty */
  const coverOf = (px: Uint8Array | null | undefined): Flat[] => {
    const tally = regions.map(() => new Map<number, number>());
    if (px) {
      for (let y = 0; y < h; y++) {
        const row = Math.min(height - 1, y * step + (step >> 1)) * width;
        for (let x = 0; x < w; x++) {
          const id = labels[y * w + x];
          if (!id) continue;
          const i = (row + Math.min(width - 1, x * step + (step >> 1))) * 4;
          const a = px[i + 3];
          const key = a < 128 ? -1 : a === 255 ? (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]
            : (Math.min(255, Math.round((px[i] * 255) / a)) << 16) | (Math.min(255, Math.round((px[i + 1] * 255) / a)) << 8) | Math.min(255, Math.round((px[i + 2] * 255) / a));
          tally[id - 1].set(key, (tally[id - 1].get(key) ?? 0) + 1);
        }
      }
    }
    return tally.map((colors) => {
      let best = -1, most = 0;
      for (const [key, n] of colors) if (n > most) { most = n; best = key; }
      return best < 0 ? null : ([best >> 16, (best >> 8) & 255, best & 255] as const);
    });
  };
  const now = coverOf(paint);
  const over = { shadow: coverOf(job.shade?.shadow), light: coverOf(job.shade?.light) };
  const swatchFor = (rgb: readonly [number, number, number], use?: ShadeUse): number => {
    for (const [id, color] of rgbOf) if (useOf.get(id) === use && same(color, rgb)) return id;
    const id = nextSwatchId(palette);
    palette.push({ id, color: rgbSwatch(...rgb), ...(use ? { use } : {}) });
    rgbOf.set(id, [...rgb]);
    useOf.set(id, use);
    return id;
  };

  const colors: Array<number | null> = regions.map(() => null);
  const shades: number[] = regions.map(() => 0);
  const states: Array<PaintAreaState | null> = regions.map(() => null);
  /** An entry that was a base colour and is a shadow now, or the other way round: what is painted is out of date */
  const turned = regions.map(() => false);
  const at = (x: number, y: number) => {
    const u = Math.floor(x / step), v = Math.floor(y / step);
    return u < 0 || v < 0 || u >= w || v >= h ? 0 : labels[v * w + u];
  };
  for (const area of job.saved) {
    const id = at(area.x, area.y);
    if (!id || states[id - 1] === 'sure' || (states[id - 1] && area.state !== 'sure')) continue;
    let color = area.color !== null && area.color > 0 && !rgbOf.has(area.color) ? null : area.color;
    let shade = area.shade && rgbOf.has(area.shade) ? area.shade : 0;
    turned[id - 1] = false;
    if (shade && !useOf.get(shade)) { color = shade; shade = 0; turned[id - 1] = true; }
    if (color && useOf.get(color)) { shade = color; color = null; turned[id - 1] = true; }
    colors[id - 1] = color;
    shades[id - 1] = shade;
    states[id - 1] = color === null && !shade ? 'ask' : area.state;
  }
  /** The colour under a shadow: the one it borders on across a coloured line, or else the longest border */
  const baseFor = (i: number): number | null => {
    const known = (k: number) => Boolean(colors[k]) && states[k] !== null && states[k] !== 'ask';
    for (const list of [regions[i].soft, regions[i].near]) {
      const votes = new Map<number, number>();
      for (const [id, length] of list ?? []) if (known(id - 1)) votes.set(colors[id - 1]!, (votes.get(colors[id - 1]!) ?? 0) + length);
      const best = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (best) return best[0];
    }
    return null;
  };
  regions.forEach((_, i) => {
    if (turned[i]) return;
    const seen = now[i];
    const known = states[i] !== null && states[i] !== 'ask';
    const expected = known && colors[i] ? rgbOf.get(colors[i]!)! : null;
    if (seen ? !expected || !same(seen, expected) : paint && expected) {
      // Painted (or cleared) by hand since: that is an answer. An area nobody has touched is not
      colors[i] = seen ? swatchFor(seen) : 0;
      states[i] = 'sure';
    }
    for (const use of SHADE_USES) {
      const lies = over[use][i], shade = known && useOf.get(shades[i]) === use ? rgbOf.get(shades[i])! : null;
      if (!(lies ? !shade || !same(lies, shade) : job.shade?.[use] && shade)) continue;
      if (lies) shades[i] = swatchFor(lies, use);
      else shades[i] = 0;
      states[i] = 'sure';
    }
    if (job.whole && states[i] === null) {
      colors[i] = 0;
      states[i] = 'sure';
    } else if (job.whole && known) states[i] = 'sure';
  });
  regions.forEach((_, i) => { if (turned[i] && shades[i] && !colors[i]) colors[i] = baseFor(i) ?? 0; });
  let missed = 0;
  for (const { x, y, color } of job.set ?? []) {
    const i = at(x, y) - 1;
    if (i < 0) { missed++; continue; }
    if (useOf.get(color)) {
      // Clicked again: off
      shades[i] = shades[i] === color && states[i] === 'sure' ? 0 : color;
      if (shades[i] && (!colors[i] || states[i] === 'ask')) colors[i] = baseFor(i) ?? colors[i] ?? 0;
    } else if (!color && shades[i] && states[i] !== 'ask') shades[i] = 0;
    else {
      if (states[i] === 'ask') shades[i] = 0;
      colors[i] = color;
      // Shadows given before their base colour take it from here
      for (const [id] of color ? regions[i].soft ?? [] : []) if (shades[id - 1] && !colors[id - 1] && states[id - 1] !== 'ask') colors[id - 1] = color;
    }
    states[i] = 'sure';
  }
  if (job.answers) {
    for (const { x, y, color, shade } of job.answers) {
      const i = at(x, y) - 1;
      if (i < 0) { missed++; continue; }
      colors[i] = color;
      shades[i] = shade ?? 0;
      states[i] = 'sure';
    }
  }
  if (job.refs) {
    const guesses = guessColors(job.refs, map);
    const gap = Math.round(job.gap / step);
    if (!job.cut && gap > 0 && gap <= 3 && guesses.some((g, i) => g.braked && states[i] !== 'sure')) {
      const suspect = (p: number) => !!guesses[labels[p] - 1]?.braked && states[labels[p] - 1] !== 'sure';
      const retry = cut(suspect);
      if (retry.map.regions.length > regions.length) {
        const checked = guessColors(job.refs, retry.map);
        const recovered = retry.map.regions.some((r, i) => !r.edge && suspect(r.seed[1] * w + r.seed[0]) &&
          checked[i].color && checked[i].sure >= SURE_ENOUGH);
        if (recovered) return runRegionColorJob({ ...job, cut: retry });
      }
    }
    const small = smallArea(w, h);
    regions.forEach((r, i) => {
      if (states[i] === 'sure') return;
      if (guesses[i].braked) {
        colors[i] = null; shades[i] = 0; states[i] = 'ask';
        return;
      }
      const { color, sure } = guesses[i];
      [colors[i], shades[i]] = readKey(color);
      states[i] = color !== null && sure >= SURE_ENOUGH ? 'auto' : r.area < small ? 'small' : 'ask';
    });
    // Unsure, but marked in the drawing: what this marker colour got in the other cels is the better suggestion
    regions.forEach((r, i) => {
      if (guesses[i].braked || states[i] !== 'ask' || !r.mark) return;
      const votes = new Map<string | number, number>();
      let all = 0;
      for (const ref of job.refs!) ref.map.regions.forEach((other, k) => {
        const key = ref.colors[k];
        if (key === null || !other.mark || !sameMark(other.mark, r.mark!)) return;
        // A shadow entry goes on any base colour: only the shadow is the same
        const vote = typeof key === 'string' ? `0/${readKey(key)[1]}` : key;
        votes.set(vote, (votes.get(vote) ?? 0) + other.area);
        all += other.area;
      });
      const best = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (!best || best[1] < all * 0.8) return;
      const [color, shade] = readKey(best[0]);
      if (shade) { shades[i] = shade; colors[i] = baseFor(i) ?? colors[i] ?? 0; }
      else [colors[i], shades[i]] = [color, 0];
    });
    // A coloured line parts light and shadow of one colour: a sliver mostly inside one never has another colour
    regions.forEach((r, i) => {
      if (states[i] !== 'small' || !r.soft?.length) return;
      const [id, length] = [...r.soft].sort((a, b) => b[1] - a[1])[0];
      if (length * 2 < r.near.reduce((sum, [, n]) => sum + n, 0) || colors[id - 1] === null || states[id - 1] === 'ask' || states[id - 1] === 'small') return;
      if (colors[i] !== colors[id - 1]) [colors[i], shades[i]] = [colors[id - 1], shades[id - 1]];
    });
    // A small piece nobody knows takes the colour it shares the most line with
    regions.forEach((r, i) => {
      if (states[i] !== 'small' || colors[i] !== null) return;
      const next = [...r.near].sort((a, b) => b[1] - a[1]).find(([id]) => colors[id - 1] !== null && states[id - 1] !== 'ask' && states[id - 1] !== 'small');
      colors[i] = next ? colors[next[0] - 1] : 0;
      shades[i] = next ? shades[next[0] - 1] : 0;
    });
  }

  const settled = regions.map((_, i) => states[i] !== null && states[i] !== 'ask');
  /** The new pixels of one layer; null when it stays as it is */
  const render = (px: Uint8Array | null | undefined, was: Flat[], target: Flat[]): Uint8Array | null => {
    // Only areas whose colour changes are painted, so shading done by hand in the others stays
    const redo = target.map((to, i) => (to ? !was[i] || !same(was[i]!, to) : Boolean(was[i])));
    let out: Uint8Array | null = null;
    const start = () => { out ??= px ? new Uint8Array(px) : new Uint8Array(width * height * 4); return out; };
    if (redo.some(Boolean)) {
      const to = start();
      for (let y = 0; y < height; y++) {
        const row = Math.floor(y / step) * w;
        for (let x = 0; x < width; x++) {
          const id = labels[row + Math.floor(x / step)];
          if (!id || !redo[id - 1]) continue;
          const i = (y * width + x) * 4, rgb = target[id - 1];
          to[i] = rgb ? rgb[0] : 0; to[i + 1] = rgb ? rgb[1] : 0; to[i + 2] = rgb ? rgb[2] : 0; to[i + 3] = rgb ? 255 : 0;
        }
      }
    }
    if (!job.soft || !(out || px)) return out;
    const lies = target.map((to, i) => (settled[i] ? to : was[i]));
    const low = [0, 0, 0, 0], high = [0, 0, 0, 0], sum = [0, 0, 0, 0];
    const widen = (rgb: Flat) => { for (let c = 0; c < 4; c++) { const v = rgb ? (c < 3 ? rgb[c] : 255) : 0; if (v < low[c]) low[c] = v; if (v > high[c]) high[c] = v; } };
    for (let y = step; y < height - step; y++) {
      for (let x = step; x < width - step; x++) {
        const row = Math.floor(y / step) * w, u = Math.floor(x / step);
        const id = labels[row + u];
        if (!id || !settled[id - 1] || !lies[id - 1]) continue;
        if (labels[row + u - 1] === id && labels[row + u + 1] === id && labels[row + u - w] === id && labels[row + u + w] === id) continue;
        let n = 0;
        low.fill(255); high.fill(0); sum.fill(0);
        for (let v = -1; v <= 1; v++) {
          for (let k = -1; k <= 1; k++) {
            const near = labels[Math.floor((y + v * step) / step) * w + Math.floor((x + k * step) / step)];
            if (!near) continue;
            const rgb = lies[near - 1];
            n++;
            if (rgb) { sum[0] += rgb[0]; sum[1] += rgb[1]; sum[2] += rgb[2]; sum[3] += 255; }
            widen(rgb);
            widen(was[near - 1]);
          }
        }
        if (!n) continue;
        if (job.was) widen(job.was);
        const i = (y * width + x) * 4, from = out ?? px!;
        // Something else was painted over the edge: leave it
        if (sum.some((v, c) => from[i + c] < low[c] - 3 || from[i + c] > high[c] + 3)) continue;
        if (sum.every((v, c) => Math.round(v / n) === from[i + c])) continue;
        const to = start();
        for (let c = 0; c < 4; c++) to[i + c] = Math.round(sum[c] / n);
      }
    }
    return out;
  };
  const flat = (id: number | null): Flat => (id ? (rgbOf.get(id) as Flat | undefined) ?? null : null);
  const out = render(paint, now, regions.map((_, i) => (settled[i] ? flat(colors[i]) : null)));
  const shadeOut = Object.fromEntries(SHADE_USES.map((use) => [use,
    render(job.shade?.[use], over[use], regions.map((_, i) => (settled[i] && useOf.get(shades[i]) === use ? flat(shades[i]) : null)))])) as Record<ShadeUse, Uint8Array | null>;
  const areas: PaintArea[] = regions.flatMap((r, i) => (states[i]
    ? [{ x: r.seed[0] * step + (step >> 1), y: r.seed[1] * step + (step >> 1), color: colors[i], ...(shades[i] ? { shade: shades[i] } : {}), state: states[i]! }] : []));
  return { map, colors, shades, states, areas, palette, labels, step, paint: out, shade: shadeOut, missed };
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

export type RegionWork = ({ kind: 'color' } & RegionColorJob) | ({ kind: 'lines' } & CelLinesJob) | { kind: 'recolor'; pixels: Uint8Array; from: number[]; to: number[] };
export type RegionWorkResult<W extends RegionWork> = W extends { kind: 'color' } ? RegionColorResult : W extends { kind: 'lines' } ? CelLinesResult | null : Uint8Array | null;
export const doRegionWork = <W extends RegionWork>(work: W): RegionWorkResult<W> =>
  (work.kind === 'color' ? runRegionColorJob(work) : work.kind === 'lines' ? splitCelLines(work) : recolorPixels(work.pixels, work.from, work.to)) as RegionWorkResult<W>;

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
    const buffers = new Set<ArrayBufferLike>(work.kind === 'color'
      ? [work.line, work.paint, work.shade?.shadow, work.shade?.light].flatMap((px) => (px ? [px.buffer] : []))
      : work.kind === 'lines' ? work.pictures.map((px) => px.buffer) : [work.pixels.buffer]);
    worker.postMessage(work, [...buffers] as Transferable[]);
  });
}
