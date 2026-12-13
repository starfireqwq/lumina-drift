/**
 * Palette from a picture: median cut over the opaque pixels, then near-duplicates merged, most
 * used colours first. Works on raw RGBA so it runs (and is tested) without a canvas.
 */

interface Box { px: number[]; }

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** Pixels to look at: opaque ones, every `stride`-th, as packed 0xRRGGBB */
function samplePixels(rgba: ArrayLike<number>, maxSamples: number): number[] {
  const total = Math.floor(rgba.length / 4);
  const stride = Math.max(1, Math.floor(total / maxSamples));
  const out: number[] = [];
  for (let i = 0; i < total; i += stride) {
    const o = i * 4;
    if (rgba[o + 3] < 128) continue;
    out.push((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]);
  }
  return out;
}

const channel = (p: number, c: number) => (p >> (16 - c * 8)) & 255;

function widest(box: Box): { c: number; range: number } {
  let best = { c: 0, range: -1 };
  for (let c = 0; c < 3; c++) {
    let lo = 255, hi = 0;
    for (const p of box.px) {
      const v = channel(p, c);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi - lo > best.range) best = { c, range: hi - lo };
  }
  return best;
}

/**
 * Up to `count` colours (#rrggbb) that stand for the picture, most used first. Colours closer than
 * `minDistance` (RGB distance) are merged, so a flat image gives fewer swatches.
 */
export function paletteFromPixels(rgba: ArrayLike<number>, count = 16, minDistance = 24, maxSamples = 40_000): string[] {
  const want = Math.max(1, Math.min(64, Math.round(count)));
  const px = samplePixels(rgba, maxSamples);
  if (!px.length) return [];
  const boxes: Box[] = [{ px }];
  // Split the box with the widest colour spread (weighted by how many pixels it holds) until there are enough
  while (boxes.length < want * 2) {
    let pick = -1, score = 0;
    boxes.forEach((b, i) => {
      if (b.px.length < 2) return;
      const s = widest(b).range * Math.sqrt(b.px.length);
      if (s > score) { score = s; pick = i; }
    });
    if (pick < 0) break;
    const box = boxes[pick];
    const { c } = widest(box);
    box.px.sort((a, b) => channel(a, c) - channel(b, c));
    const mid = box.px.length >> 1;
    boxes.splice(pick, 1, { px: box.px.slice(0, mid) }, { px: box.px.slice(mid) });
  }
  const colours = boxes
    .filter((b) => b.px.length)
    .map((b) => {
      let r = 0, g = 0, bl = 0;
      for (const p of b.px) { r += channel(p, 0); g += channel(p, 1); bl += channel(p, 2); }
      const n = b.px.length;
      return { r: r / n, g: g / n, b: bl / n, n };
    })
    .sort((a, b) => b.n - a.n);
  const kept: typeof colours = [];
  for (const c of colours) {
    const near = kept.find((k) => Math.hypot(k.r - c.r, k.g - c.g, k.b - c.b) < minDistance);
    if (near) {
      const n = near.n + c.n;
      near.r = (near.r * near.n + c.r * c.n) / n;
      near.g = (near.g * near.n + c.g * c.n) / n;
      near.b = (near.b * near.n + c.b * c.n) / n;
      near.n = n;
    } else kept.push({ ...c });
  }
  return kept.sort((a, b) => b.n - a.n).slice(0, want).map((c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`);
}
