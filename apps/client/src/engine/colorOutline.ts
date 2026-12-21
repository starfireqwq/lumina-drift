/**
 * Outline brush (描邊筆刷): after a stroke, every pixel of the stroke colour in the area is one
 * region and a ring of the outline colour is drawn just outside it. Strokes of the same colour
 * therefore merge under one outer outline; the ring is painted over any other colour, so a new
 * colour's outline sits on top of what was there instead of blending into it.
 */
export interface OutlineSettings {
  enabled: boolean;
  width: number; // px
  color: string; // #rrggbb
  /** When enabled, erasing an outlined shape re-closes the outline around newly exposed interior edges */
  preserveOnErase?: boolean;
}

const parseHex = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace('#', '').slice(0, 6).padEnd(6, '0'), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// Tight per-channel match for opaque pixels so unrelated anti-aliased edges (e.g. dark contour
// lines or prior outlines blended with a light background) never match the stroke colour and
// background-tinted stroke fringes are replaced cleanly instead of leaving a seam gap.
// Translucent pixels on transparent layers receive extra slack for 8-bit premultiplied rounding.
const CORE_TOLERANCE = 10;
const MIN_ALPHA = 96;
/** Fainter stroke-coloured pixels are the stroke's own soft edge: the ring goes under them */
const FAINT_ALPHA = 8;
/** The ring also reaches this far under the region's edge, behind its anti-aliased pixels */
const UNDER_EDGE = 2;

const channelTolerance = (a: number): number =>
  a >= 240 ? CORE_TOLERANCE : Math.max(CORE_TOLERANCE, Math.ceil(255 / a) + 4);

/** Two-pass chamfer distance (orthogonal 1, diagonal √2) to the nearest 0: close to Euclidean, linear time */
const chamfer = (dist: Float32Array, w: number, h: number) => {
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[p - 1] + 1);
      if (y > 0) {
        d = Math.min(d, dist[p - w] + 1);
        if (x > 0) d = Math.min(d, dist[p - w - 1] + D);
        if (x < w - 1) d = Math.min(d, dist[p - w + 1] + D);
      }
      dist[p] = d;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x < w - 1) d = Math.min(d, dist[p + 1] + 1);
      if (y < h - 1) {
        d = Math.min(d, dist[p + w] + 1);
        if (x < w - 1) d = Math.min(d, dist[p + w + 1] + D);
        if (x > 0) d = Math.min(d, dist[p + w - 1] + D);
      }
      dist[p] = d;
    }
  }
};

/**
 * Restricts candidate region pixels to components connected to newly painted seed pixels so
 * same-colour overlapping shapes still merge under one outer ring while disconnected pixels in
 * the bounding box are never outlined.
 */
const filterConnectedToSeeds = (
  candidate: Uint8Array,
  seedCoverage: Uint8Array,
  w: number,
  h: number,
): Uint8Array => {
  const n = w * h;
  const kept = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let p = 0; p < n; p++) {
    if (candidate[p] && seedCoverage[p] > 0) {
      kept[p] = 1;
      queue[tail++] = p;
    }
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p - x) / w;
    const y0 = y > 0 ? y - 1 : y;
    const y1 = y < h - 1 ? y + 1 : y;
    const x0 = x > 0 ? x - 1 : x;
    const x1 = x < w - 1 ? x + 1 : x;
    for (let ny = y0; ny <= y1; ny++) {
      const rowOff = ny * w;
      for (let nx = x0; nx <= x1; nx++) {
        const np = rowOff + nx;
        if (candidate[np] && !kept[np]) {
          kept[np] = 1;
          queue[tail++] = np;
        }
      }
    }
  }

  return kept;
};

/**
 * px: premultiplied RGBA of a w×h window, modified in place.
 * seedCoverage: optional w×h mask (0..255) of newly painted stroke/lasso coverage. When provided,
 * only stroke-coloured components connected to the seed are outlined, and partially covered outer
 * anti-aliased pixels over opaque backgrounds blend directly from stroke colour into outline colour
 * with zero background-colour seam gap.
 * Returns true when any pixel changed.
 */
export const applyColorOutline = (
  px: Uint8Array,
  w: number,
  h: number,
  strokeColor: string,
  outline: OutlineSettings,
  seedCoverage?: Uint8Array,
): boolean => {
  const [cr, cg, cb] = parseHex(strokeColor);
  const [or, og, ob] = parseHex(outline.color);
  const n = w * h;
  const INF = 1e9;
  const dist = new Float32Array(n); // to the region (0 inside)
  const inner = new Float32Array(n); // inside the region: to the nearest pixel outside it
  /** 1 where the pixel has the stroke colour (any visible alpha): the stroke or its soft edge */
  const strokeish = new Uint8Array(n);
  const candidate = new Uint8Array(n);
  let anyCandidate = false;

  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const a = px[i + 3];
    if (a >= FAINT_ALPHA) {
      const k = 255 / a;
      const tol = channelTolerance(a);
      if (
        Math.abs(px[i] * k - cr) <= tol &&
        Math.abs(px[i + 1] * k - cg) <= tol &&
        Math.abs(px[i + 2] * k - cb) <= tol
      ) {
        strokeish[p] = 1;
        if (a >= MIN_ALPHA) {
          candidate[p] = 1;
          anyCandidate = true;
        }
      }
    }
  }
  if (!anyCandidate) return false;

  const region = seedCoverage && seedCoverage.length === n
    ? filterConnectedToSeeds(candidate, seedCoverage, w, h)
    : candidate;

  let any = false;
  for (let p = 0; p < n; p++) {
    const inRegion = region[p] === 1;
    dist[p] = inRegion ? 0 : INF;
    inner[p] = inRegion ? INF : 0;
    if (inRegion) any = true;
  }
  if (!any) return false;
  chamfer(dist, w, h);
  chamfer(inner, w, h);

  let changed = false;
  // Solid for `width` px, then a one-pixel anti-aliased fade
  const reach = outline.width + 1;
  const hasSeed = Boolean(seedCoverage && seedCoverage.length === n);
  for (let p = 0; p < n; p++) {
    const d = dist[p];
    const i = p * 4;
    const a = px[i + 3] / 255;
    if (strokeish[p] && (!hasSeed || d < reach)) {
      // On an opaque background, a newly painted anti-aliased inner rim pixel can still contain a
      // trace of the old background colour while staying within CORE_TOLERANCE. Replace that
      // background trace with the outline colour so there is zero halo/gap even at high zoom.
      const seedVal = hasSeed ? seedCoverage![p] : 0;
      if (d === 0 && inner[p] <= 1.5 && seedVal > 0 && seedVal < 255 && px[i + 3] === 255) {
        const m = seedVal / 255;
        px[i] = Math.min(255, Math.round(cr * m + or * (1 - m)));
        px[i + 1] = Math.min(255, Math.round(cg * m + og * (1 - m)));
        px[i + 2] = Math.min(255, Math.round(cb * m + ob * (1 - m)));
        changed = true;
        continue;
      }
      // The stroke's own pixels: the ring is laid UNDER them, up to UNDER_EDGE px inside the
      // region's edge, so semi-transparent anti-aliased edges blend into the ring without a
      // see-through seam. Deeper inside, a translucent stroke is left as it is.
      const cover = d === 0 ? Math.min(1, Math.max(0, UNDER_EDGE + 1 - inner[p])) : Math.min(1, Math.max(0, reach - d));
      if (cover <= a) continue;
      const add = cover - a; // premultiplied: stroke OVER (ring at `cover`) = px + ring × (cover − a)
      px[i] = Math.min(255, Math.round(px[i] + or * add));
      px[i + 1] = Math.min(255, Math.round(px[i + 1] + og * add));
      px[i + 2] = Math.min(255, Math.round(px[i + 2] + ob * add));
      px[i + 3] = Math.round(255 * cover);
      changed = true;
      continue;
    }
    if (d === 0 || d >= reach) continue;
    const ao = Math.min(1, reach - d);
    // On an opaque other-colour background, a newly painted anti-aliased edge pixel holds
    // m*stroke + (1-m)*background. Replace the background portion with the outline colour so
    // the fill transitions smoothly straight into the outline with zero seam gap.
    const seedVal = hasSeed ? seedCoverage![p] : 0;
    if (seedVal > 0 && seedVal < 255) {
      const m = seedVal / 255;
      const targetR = cr * m + or * (1 - m);
      const targetG = cg * m + og * (1 - m);
      const targetB = cb * m + ob * (1 - m);
      px[i] = Math.min(255, Math.round(targetR * ao + px[i] * (1 - ao)));
      px[i + 1] = Math.min(255, Math.round(targetG * ao + px[i + 1] * (1 - ao)));
      px[i + 2] = Math.min(255, Math.round(targetB * ao + px[i + 2] * (1 - ao)));
      px[i + 3] = Math.min(255, Math.round(255 * ao + px[i + 3] * (1 - ao)));
      changed = true;
      continue;
    }
    // Anything else in the ring (empty space, other colours): the ring is painted on top
    px[i] = Math.round(or * ao + px[i] * (1 - ao));
    px[i + 1] = Math.round(og * ao + px[i + 1] * (1 - ao));
    px[i + 2] = Math.round(ob * ao + px[i + 2] * (1 - ao));
    px[i + 3] = Math.round(255 * ao + px[i + 3] * (1 - ao));
    changed = true;
  }
  return changed;
};

/**
 * Re-closes the outline around newly erased edges of interior fill regions.
 * Every opaque pixel whose un-premultiplied colour is NOT the outline colour itself is treated as
 * interior content; a crisp outline ring of `outline.width` px is laid around exposed edges into
 * transparent / semi-transparent erased pixels without double-outlining existing outline strokes.
 */
export const applyErasePreserveOutline = (
  px: Uint8Array,
  w: number,
  h: number,
  outline: OutlineSettings,
): boolean => {
  const [or, og, ob] = parseHex(outline.color);
  const n = w * h;
  const INF = 1e9;
  const dist = new Float32Array(n);
  const isFill = new Uint8Array(n);
  let anyFill = false;

  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const a = px[i + 3];
    if (a >= MIN_ALPHA) {
      const k = 255 / a;
      const r = px[i] * k;
      const g = px[i + 1] * k;
      const b = px[i + 2] * k;
      const tol = channelTolerance(a) + 6;
      const matchesOutline =
        Math.abs(r - or) <= tol &&
        Math.abs(g - og) <= tol &&
        Math.abs(b - ob) <= tol;
      if (!matchesOutline) {
        isFill[p] = 1;
        anyFill = true;
      }
    }
    dist[p] = isFill[p] ? 0 : INF;
  }
  if (!anyFill) return false;
  chamfer(dist, w, h);

  let changed = false;
  const reach = outline.width + 1;
  for (let p = 0; p < n; p++) {
    const d = dist[p];
    if (d === 0 || d >= reach) continue;
    const i = p * 4;
    const a = px[i + 3] / 255;
    const ao = Math.min(1, reach - d);
    // Only fill where the erased gap or thin anti-aliased fringe needs the new border ring
    if (a >= ao * 0.98) continue;
    const add = ao - a;
    px[i] = Math.min(255, Math.round(px[i] + or * add));
    px[i + 1] = Math.min(255, Math.round(px[i + 1] + og * add));
    px[i + 2] = Math.min(255, Math.round(px[i + 2] + ob * add));
    px[i + 3] = Math.min(255, Math.round(255 * ao));
    changed = true;
  }
  return changed;
};
