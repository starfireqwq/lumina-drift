import type { ColourLineMode } from '@atelier/shared';
import { COLOURED, inkAt, isPage, markedPatches, tint } from './regionColor';

export type Rgb = readonly [number, number, number];

/** How a shadow or highlight looks on the colour under it. Other modes than the two usual ones are only close */
export function litColour(base: Rgb | null, shade: Rgb, { mode, opacity }: { mode: string; opacity: number }): Rgb {
  if (!base) return shade;
  return base.map((b, c) => {
    const s = shade[c];
    const lit = mode === 'normal' ? s : mode === 'screen' || mode === 'add' ? 255 - ((255 - b) * (255 - s)) / 255 : (b * s) / 255;
    return Math.round(b + (lit - b) * opacity);
  }) as unknown as Rgb;
}

/** Takes the coloured lines and marker patches out of a cel's line art. Pixels are premultiplied. */
export interface CelLinesJob {
  width: number;
  height: number;
  /** The line layers, lowest first */
  pictures: Uint8Array[];
  /** Which area each pixel belongs to, `step` px per entry */
  labels: Uint16Array;
  step: number;
  /** Per area: its colour as it looks with the shadow on it; null = stays empty */
  flat: Array<Rgb | null>;
  /** Areas without an answer yet: their marks stay as they were drawn */
  open: boolean[];
  mode: ColourLineMode;
  color: Rgb;
}

export interface CelLinesResult {
  /** The outline alone */
  ink: Uint8Array;
  /** The coloured lines, in the colour asked for */
  lines: Uint8Array;
}

const HUES = 12;
const hueOf = (r: number, g: number, b: number) => {
  const top = Math.max(r, g, b), d = top - Math.min(r, g, b);
  if (!d) return 0;
  const h = top === r ? ((g - b) / d + 6) % 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.floor((h / 6) * HUES) % HUES;
};
/** 0 = outline, 1 = coloured line, in between where the two run into each other */
const colouredness = (sat: number) => { const t = Math.max(0, Math.min(1, (sat - COLOURED * 0.66) / (COLOURED * 0.68))); return t * t * (3 - 2 * t); };
const WAYS = Array.from({ length: 16 }, (_, k) => [Math.cos((k * Math.PI) / 8), Math.sin((k * Math.PI) / 8)] as const);

/** null: nothing in the drawing is coloured, there is nothing to take apart */
export function splitCelLines(job: CelLinesJob): CelLinesResult | null {
  const { width, height, pictures, labels, step, flat, open, mode, color } = job;
  const n = width * height, across = Math.ceil(width / step), c = [0, 0, 0];
  const looks = pictures.map((px) => ({ px, page: isPage(px, n), patches: markedPatches(px, width, height) }));

  // A drawing made with a blue pencil has blue outlines: the main hue is then the outline
  const byHue = new Float64Array(HUES);
  let plain = 0, all = 0;
  for (const { px, page, patches } of looks) {
    for (let p = 0; p < n; p++) {
      if (!px[p * 4 + 3] || patches?.at[p]) continue;
      const a = inkAt(px, p * 4, page, c);
      if (a < 24) continue;
      const w = colouredness(tint(c[0], c[1], c[2]));
      all += a;
      plain += a * (1 - w);
      if (w > 0.5) byHue[hueOf(c[0], c[1], c[2])] += a;
    }
  }
  if (all === plain && looks.every((l) => !l.patches)) return null;
  const main = all && plain < all * 0.15 ? byHue.indexOf(Math.max(...byHue)) : -1;
  const isMain = (h: number) => main >= 0 && Math.min((h - main + HUES) % HUES, (main - h + HUES) % HUES) <= 1;

  const ink = new Uint8Array(n * 4), lines = new Uint8Array(n * 4);
  const over = (to: Uint8Array, i: number, r: number, g: number, b: number, a: number) => {
    if (a <= 0) return;
    const rest = 1 - a / 255;
    to[i] = Math.min(255, Math.round((r * a) / 255 + to[i] * rest)); to[i + 1] = Math.min(255, Math.round((g * a) / 255 + to[i + 1] * rest));
    to[i + 2] = Math.min(255, Math.round((b * a) / 255 + to[i + 2] * rest)); to[i + 3] = Math.min(255, Math.round(a + to[i + 3] * rest));
  };
  const areaAt = (x: number, y: number) => labels[Math.floor(y / step) * across + Math.floor(x / step)];
  const far = Math.max(12, Math.round(Math.max(width, height) / 90));
  let found = looks.some((l) => l.patches);

  for (const { px, page, patches } of looks) {
    // Share of colour in each pixel's ink, 0–255
    const share = new Uint8Array(n), patch = patches?.at;
    for (let p = 0; p < n; p++) {
      if (!px[p * 4 + 3] || patch?.[p]) continue;
      if (!inkAt(px, p * 4, page, c)) continue;
      const w = colouredness(tint(c[0], c[1], c[2]));
      if (w > 0 && !isMain(hueOf(c[0], c[1], c[2]))) { share[p] = Math.round(w * 255); found = true; }
    }
    /** The areas on both sides of a coloured line, without looking across an outline */
    const reach = new Float64Array(WAYS.length), sides = new Int32Array(WAYS.length);
    const beside = (x: number, y: number): Rgb | null | undefined => {
      for (const [k, [dx, dy]] of WAYS.entries()) {
        reach[k] = far * 2; sides[k] = 0;
        for (let d = 1; d <= far; d++) {
          const u = Math.round(x + dx * d), v = Math.round(y + dy * d);
          if (u < 0 || v < 0 || u >= width || v >= height) break;
          const q = v * width + u;
          if (share[q] > 127) continue;
          reach[k] = d;
          if (!patch?.[q] && inkAt(px, q * 4, page, c) > 100) break; // an outline
          const id = areaAt(u, v);
          if (id && !open[id - 1]) sides[k] = id;
          break;
        }
      }
      // Only straight across: along the line lies whatever it runs into
      const half = WAYS.length / 2;
      let narrow = Infinity;
      for (let k = 0; k < half; k++) if (sides[k] || sides[k + half]) narrow = Math.min(narrow, reach[k] + reach[k + half]);
      let best: Rgb | null | undefined, dark = Infinity;
      for (let k = 0; k < WAYS.length; k++) {
        if (!sides[k] || reach[k] + reach[(k + half) % WAYS.length] > narrow * 1.5 + 1) continue;
        const rgb = flat[sides[k] - 1];
        const light = rgb ? rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 : 1000;
        if (light < dark) { dark = light; best = rgb; }
      }
      return best;
    };
    for (let y = 0, p = 0; y < height; y++) {
      for (let x = 0; x < width; x++, p++) {
        const i = p * 4;
        if (!px[i + 3]) continue;
        const id = areaAt(x, y), waiting = !id || open[id - 1];
        if (patch?.[p]) {
          if (id && waiting) over(lines, i, (px[i] * 255) / px[i + 3], (px[i + 1] * 255) / px[i + 3], (px[i + 2] * 255) / px[i + 3], px[i + 3]);
          continue;
        }
        // The soft rim of an outline on a patch is a mix of the two, not a coloured line
        if (patch && px[i + 3] > 200) {
          let at = 0;
          for (const d of [1, 2]) at ||= (x >= d && patch[p - d]) || (x + d < width && patch[p + d]) || (y >= d && patch[p - d * width]) || (y + d < height && patch[p + d * width]) || 0;
          if (at) {
            const m = patches!.colors[at - 1];
            const t = Math.max(0, Math.min(1, (px[i] * m[0] + px[i + 1] * m[1] + px[i + 2] * m[2]) / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2])));
            if (m.every((v, k) => Math.abs(px[i + k] - v * t) < 40)) { over(ink, i, 0, 0, 0, px[i + 3] * (1 - t)); continue; }
          }
        }
        const a = inkAt(px, i, page, c);
        if (!a) continue;
        const [r, g, b] = c, w = share[p] / 255;
        over(ink, i, r, g, b, a * (1 - w));
        if (!w) continue;
        if (mode === 'own' || waiting) over(lines, i, r, g, b, a * w);
        else if (mode === 'fixed') over(lines, i, color[0], color[1], color[2], a * w);
        else if (mode === 'near') {
          const near = beside(x, y), rgb = near === undefined ? flat[id - 1] : near;
          if (rgb) over(lines, i, rgb[0], rgb[1], rgb[2], a * w);
        }
      }
    }
  }
  return found ? { ink, lines } : null;
}
