/**
 * 擦到交點 on a raster layer. A raster layer has no "lines", only pixels, so the line under the
 * tap is found from its pixels:
 *
 * 1. The ink (alpha ≥ threshold) connected to the tap is thinned to a one-pixel centre line
 *    (Zhang–Suen), with short spurs from bumps and line ends trimmed.
 * 2. Where three or more centre-line runs meet is a crossing. The run under the tap, up to the
 *    nearest crossing on each side, is the part to erase.
 * 3. Its pixels are rebuilt as the union of the disks along that run (each disk as wide as the line
 *    there), minus the disks of every other run, so the crossing line keeps its full width.
 *    Faint anti-aliased edge pixels next to the erased part go with it.
 *
 * A line that crosses nothing is erased whole. Lines of other layers can take part as crossings
 * (cutter alpha): they shape the centre line but are never erased.
 *
 * Works on a window of the canvas around the tap; when the run reaches the window's edge the
 * caller reads a larger window ('grow').
 */

export interface RasterIntersectInput {
  width: number;
  height: number;
  /** Alpha of the layer being erased, width × height */
  alpha: Uint8Array;
  /** Highest alpha of the other layers that count as crossings, or null */
  cutter?: Uint8Array | null;
  /** Tap position in window pixels */
  x: number;
  y: number;
  /** Eraser radius in window pixels: how far from the tap a line can be picked */
  radius: number;
  /** Alpha that counts as ink (0–255); by default 40% of the strongest alpha under the tap */
  threshold?: number;
  /**
   * Pixels already picked for erasing in this press (width × height), or null. Lines mostly
   * under it still shape the crossings, but are not kept: the crossing is healed from the
   * lines that stay.
   */
  doomed?: Uint8Array | null;
  /**
   * Skip (plan nothing for) a run whose median half width is above this: while dragging, a run
   * much wider than the first one is usually two lines lying on top of each other.
   */
  maxWidth?: number;
  /**
   * A tap made while dragging. It plans nothing right at a crossing (which run is meant is unclear
   * there; the drag taps again just past it), nor for a run that two lines share: where a line
   * runs along another before parting from it, at one end of the shared run both other runs
   * carry straight on. So dragging along one of the lines leaves the other whole.
   */
  dragging?: boolean;
  /** Filled with the centre line, crossings and tapped run, for tests */
  debug?: { skeleton?: Uint8Array; junction?: Uint8Array; branch?: Uint8Array };
}

export type RasterIntersectPlan =
  | { kind: 'none' }
  | { kind: 'grow' }
  | {
    kind: 'erase';
    /** 255 where the layer's pixel is erased, width × height */
    mask: Uint8Array;
    /** The line crossed nothing and was erased whole */
    whole: boolean;
    /** Median half width of the tapped run's centre line */
    lineWidth: number;
    /**
     * Where the run crossed a kept line: pixel healTo[k] takes the colour of pixel healFrom[k]
     * (window indices), a stretch of the kept line just beside the crossing. That clears the
     * darker overlap of see-through lines and the run's edges poking out of the kept line.
     */
    healTo: Int32Array;
    healFrom: Int32Array;
    /** Bounds of the mask, inclusive min / exclusive max */
    x0: number; y0: number; x1: number; y1: number;
  };

export const RASTER_INTERSECT_THRESHOLD = 96;

const NX = [0, 1, 1, 1, 0, -1, -1, -1];
const NY = [-1, -1, 0, 1, 1, 1, 0, -1];

/** Zhang–Suen: which neighbour patterns (bit k = neighbour k, 0 = N clockwise) each sub-pass removes */
const ZS_REMOVE_A = new Uint8Array(256);
const ZS_REMOVE_B = new Uint8Array(256);
for (let bits = 0; bits < 256; bits++) {
  const v = Array.from({ length: 8 }, (_, k) => (bits >> k) & 1);
  const b = v.reduce((a, c) => a + c, 0);
  let t = 0;
  for (let k = 0; k < 8; k++) if (!v[k] && v[(k + 1) % 8]) t++;
  if (b < 2 || b > 6 || t !== 1) continue;
  // v: 0=N 1=NE 2=E 3=SE 4=S 5=SW 6=W 7=NW
  if (!((v[0] && v[2] && v[4]) || (v[2] && v[4] && v[6]))) ZS_REMOVE_A[bits] = 1;
  if (!((v[0] && v[2] && v[6]) || (v[0] && v[4] && v[6]))) ZS_REMOVE_B[bits] = 1;
}

export function planRasterIntersectErase(input: RasterIntersectInput): RasterIntersectPlan {
  const { width: w, height: h, alpha, cutter } = input;
  const n = w * h;
  if (w < 3 || h < 3 || alpha.length < n) return { kind: 'none' };
  const tx = Math.round(input.x);
  const ty = Math.round(input.y);
  const rad = Math.max(1, Math.ceil(input.radius));
  // Grainy brushes (pencil, chalk) leave specks and gaps: the line is judged on a lightly
  // blurred copy, so it reads as one line.
  const soft = softened(alpha, w, h);
  const softCutter = cutter ? softened(cutter, w, h) : null;
  // Light (low-opacity) lines count too: ink is judged against the line under the tap
  let peak = 0;
  for (let y = Math.max(0, ty - rad); y <= Math.min(h - 1, ty + rad); y++) {
    for (let x = Math.max(0, tx - rad); x <= Math.min(w - 1, tx + rad); x++) peak = Math.max(peak, soft[y * w + x]);
  }
  const threshold = input.threshold ?? Math.min(RASTER_INTERSECT_THRESHOLD, Math.max(12, Math.round(peak * 0.4)));
  const own = (i: number) => soft[i] >= threshold;
  const inked = (i: number) => soft[i] >= threshold || (softCutter != null && softCutter[i] >= threshold);

  // 1. The layer's own ink nearest the tap, within the eraser radius
  let seed = -1;
  let seedD = Infinity;
  for (let y = Math.max(0, ty - rad); y <= Math.min(h - 1, ty + rad); y++) {
    for (let x = Math.max(0, tx - rad); x <= Math.min(w - 1, tx + rad); x++) {
      const d = (x - tx) ** 2 + (y - ty) ** 2;
      if (d <= rad * rad && d < seedD && own(y * w + x)) {
        seed = y * w + x;
        seedD = d;
      }
    }
  }
  if (seed < 0) return { kind: 'none' };

  // 2. The ink connected to it (8-connected)
  const comp = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  comp[seed] = 1;
  queue[tail++] = seed;
  let bx0 = w;
  let by0 = h;
  let bx1 = -1;
  let by1 = -1;
  while (head < tail) {
    const i = queue[head++];
    const x = i % w;
    const y = (i - x) / w;
    if (x < bx0) bx0 = x;
    if (x > bx1) bx1 = x;
    if (y < by0) by0 = y;
    if (y > by1) by1 = y;
    for (let k = 0; k < 8; k++) {
      const nx = x + NX[k];
      const ny = y + NY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!comp[j] && inked(j)) {
        comp[j] = 1;
        queue[tail++] = j;
      }
    }
  }

  const compPixels = queue.slice(0, tail);

  // 3. Distance to the nearest non-ink pixel: about half the line width
  const dist = distanceInside(comp, w, h, bx0, by0, bx1, by1);

  // 4. Thin to a one-pixel centre line (Zhang–Suen)
  const skel = comp.slice();
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? skel[y * w + x] : 0);
  const neighbours = (x: number, y: number, out: number[]) => {
    for (let k = 0; k < 8; k++) out[k] = at(x + NX[k], y + NY[k]);
  };
  const nb = [0, 0, 0, 0, 0, 0, 0, 0];
  const transitions = (v: number[]) => {
    let t = 0;
    for (let k = 0; k < 8; k++) if (!v[k] && v[(k + 1) % 8]) t++;
    return t;
  };
  const count = (v: number[]) => v[0] + v[1] + v[2] + v[3] + v[4] + v[5] + v[6] + v[7];
  /** How many separate groups the set neighbours form (neighbours that touch are one group) */
  const groups = (v: number[]) => {
    const seen = [0, 0, 0, 0, 0, 0, 0, 0];
    let g = 0;
    for (let k = 0; k < 8; k++) {
      if (!v[k] || seen[k]) continue;
      g++;
      const stack = [k];
      seen[k] = 1;
      while (stack.length) {
        const c = stack.pop()!;
        // Ring neighbours touch; so do two orthogonal ones (N–E, E–S, …) through their corner
        const links = c % 2 === 0 ? [(c + 1) % 8, (c + 7) % 8, (c + 2) % 8, (c + 6) % 8] : [(c + 1) % 8, (c + 7) % 8];
        for (const l of links) {
          if (v[l] && !seen[l]) {
            seen[l] = 1;
            stack.push(l);
          }
        }
      }
    }
    return g;
  };
  // Neighbour pattern as 8 bits (bit k = neighbour k set), and which patterns each sub-pass removes
  const pattern = (i: number) => {
    const x = i % w;
    const y = (i - x) / w;
    let bits = 0;
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
      if (skel[i - w]) bits |= 1;
      if (skel[i - w + 1]) bits |= 2;
      if (skel[i + 1]) bits |= 4;
      if (skel[i + w + 1]) bits |= 8;
      if (skel[i + w]) bits |= 16;
      if (skel[i + w - 1]) bits |= 32;
      if (skel[i - 1]) bits |= 64;
      if (skel[i - w - 1]) bits |= 128;
    } else {
      for (let k = 0; k < 8; k++) if (at(x + NX[k], y + NY[k])) bits |= 1 << k;
    }
    return bits;
  };
  const removable = [ZS_REMOVE_A, ZS_REMOVE_B];
  const removeList: number[] = [];
  // Only pixels on the ink's edge can go; once a pixel goes, its neighbours join the edge.
  const listed = new Uint8Array(n);
  let edge: number[] = [];
  for (const i of compPixels) {
    if (pattern(i) !== 255) {
      edge.push(i);
      listed[i] = 1;
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      removeList.length = 0;
      const table = removable[pass];
      for (const i of edge) if (table[pattern(i)]) removeList.push(i);
      for (const i of removeList) skel[i] = 0;
      if (!removeList.length) continue;
      changed = true;
      const next = edge.filter((i) => skel[i]);
      for (const i of removeList) {
        const x = i % w;
        const y = (i - x) / w;
        for (let k = 0; k < 8; k++) {
          const nx = x + NX[k];
          const ny = y + NY[k];
          const j = ny * w + nx;
          if (at(nx, ny) && !listed[j]) {
            listed[j] = 1;
            next.push(j);
          }
        }
      }
      edge = next;
    }
  }
  let live = edge.filter((i) => skel[i]);

  // Zhang–Suen leaves L-shaped steps on slanted lines; their corner pixels would look like
  // crossings. Drop each corner whose two arms touch each other anyway.
  for (const i of live) {
    {
      const x = i % w;
      const y = (i - x) / w;
      neighbours(x, y, nb);
      if (count(nb) < 2 || groups(nb) !== 1) continue;
      if ((nb[0] && nb[2]) || (nb[2] && nb[4]) || (nb[4] && nb[6]) || (nb[6] && nb[0])) skel[i] = 0;
    }
  }

  // The centre-line pixel nearest the tap's seed
  live = live.filter((i) => skel[i]);
  const nearestSkeleton = (from: number, avoid?: Uint8Array): number => {
    const fx = from % w;
    const fy = (from - fx) / w;
    let best = -1;
    let bestD = Infinity;
    for (const i of live) {
      {
        const x = i % w;
        const y = (i - x) / w;
        if (!skel[i] || avoid?.[i]) continue;
        const d = (x - fx) ** 2 + (y - fy) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    return best;
  };
  const tapIndex = Math.min(h - 1, Math.max(0, ty)) * w + Math.min(w - 1, Math.max(0, tx));
  const s0 = nearestSkeleton(comp[tapIndex] ? tapIndex : seed);
  if (s0 < 0) return { kind: 'none' };

  const isJunction = (i: number) => {
    const x = i % w;
    neighbours(x, (i - x) / w, nb);
    // Runs that touch each other diagonally still leave in different directions
    return transitions(nb) >= 3;
  };

  // 5. Trim spurs: short runs from a line end to a crossing are bumps, not lines. The run under
  //    the tap is kept whatever its length.
  for (let round = 0; round < 2; round++) {
    const ends: number[] = [];
    live = live.filter((i) => skel[i]);
    for (const i of live) {
      const x = i % w;
      neighbours(x, (i - x) / w, nb);
      if (count(nb) === 1) ends.push(i);
    }
    let trimmed = false;
    for (const end of ends) {
      if (!skel[end]) continue;
      const run: number[] = [];
      let cur = end;
      let prev = -1;
      let reached = -1;
      for (let guard = 0; guard < 4096; guard++) {
        if (isJunction(cur)) {
          reached = cur;
          break;
        }
        run.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        let next = -1;
        for (let k = 0; k < 8; k++) {
          const nx = cx + NX[k];
          const ny = cy + NY[k];
          const j = ny * w + nx;
          if (at(nx, ny) && j !== prev && !run.includes(j)) {
            next = j;
            break;
          }
        }
        if (next < 0) break;
        prev = cur;
        cur = next;
        if (run.length > 64) break;
      }
      if (reached < 0 || run.includes(s0)) continue;
      const limit = dist[reached] * 1.5 + 2;
      if (run.length <= limit) {
        for (const i of run) skel[i] = 0;
        trimmed = true;
      }
    }
    if (!trimmed) break;
  }

  // 6. The run under the tap: centre-line pixels connected to it without passing a crossing
  const junction = new Uint8Array(n);
  live = live.filter((i) => skel[i]);
  for (const i of live) if (isJunction(i)) junction[i] = 1;
  // Runs leaving a crossing can touch each other diagonally right beside it; the centre-line
  // pixels next to a crossing count as the crossing, so the runs stay apart.
  const centres: number[] = [];
  for (const i of live) if (junction[i]) centres.push(i);
  for (const i of centres) {
    const x = i % w;
    const y = (i - x) / w;
    for (let k = 0; k < 8; k++) if (at(x + NX[k], y + NY[k])) junction[(y + NY[k]) * w + x + NX[k]] = 1;
  }
  if (input.dragging) {
    const r = Math.max(rad, 3);
    for (let y = Math.max(0, ty - r); y <= Math.min(h - 1, ty + r); y++) {
      for (let x = Math.max(0, tx - r); x <= Math.min(w - 1, tx + r); x++) {
        if (junction[y * w + x] && (x - tx) ** 2 + (y - ty) ** 2 <= r * r) return { kind: 'none' };
      }
    }
  }
  let start = skel[s0] ? s0 : nearestSkeleton(seed);
  if (start >= 0 && junction[start]) start = nearestSkeleton(start, junction);
  if (start < 0) return { kind: 'none' };
  const branch = new Uint8Array(n);
  branch[start] = 1;
  head = 0;
  tail = 0;
  queue[tail++] = start;
  let meetsCrossing = false;
  let touchesEdge = false;
  let rx0 = w;
  let ry0 = h;
  let rx1 = 0;
  let ry1 = 0;
  let widest = 1;
  while (head < tail) {
    const i = queue[head++];
    const x = i % w;
    const y = (i - x) / w;
    if (x < rx0) rx0 = x;
    if (x > rx1) rx1 = x;
    if (y < ry0) ry0 = y;
    if (y > ry1) ry1 = y;
    if (dist[i] > widest) widest = dist[i];
    // The line's own width reaches the window's edge (thinning pulls line ends in from it)
    const reach = dist[i] + 2;
    if (x <= reach || y <= reach || x >= w - 1 - reach || y >= h - 1 - reach) touchesEdge = true;
    for (let k = 0; k < 8; k++) {
      const nx = x + NX[k];
      const ny = y + NY[k];
      if (!at(nx, ny)) continue;
      const j = ny * w + nx;
      if (junction[j]) {
        meetsCrossing = true;
        continue;
      }
      if (!branch[j]) {
        branch[j] = 1;
        queue[tail++] = j;
      }
    }
  }
  if (input.debug) Object.assign(input.debug, { skeleton: skel, junction, branch });
  if (touchesEdge) return { kind: 'grow' };
  const branchDist: number[] = [];
  for (let k = 0; k < tail; k++) branchDist.push(dist[queue[k]]);
  branchDist.sort((p, q) => p - q);
  const lineWidth = branchDist[branchDist.length >> 1] ?? 1;
  if (input.maxWidth !== undefined && lineWidth > input.maxWidth) return { kind: 'none' };
  // Only the area around the run matters from here on
  const margin = Math.ceil(widest * 3) + 8;
  rx0 = Math.max(bx0, rx0 - margin);
  ry0 = Math.max(by0, ry0 - margin);
  rx1 = Math.min(bx1, rx1 + margin);
  ry1 = Math.min(by1, ry1 + margin);

  const mask = new Uint8Array(n);
  const healTo: number[] = [];
  const healFrom: number[] = [];
  let mx0 = w;
  let my0 = h;
  let mx1 = 0;
  let my1 = 0;
  const mark = (i: number) => {
    mask[i] = 255;
    const x = i % w;
    const y = (i - x) / w;
    if (x < mx0) mx0 = x;
    if (x >= mx1) mx1 = x + 1;
    if (y < my0) my0 = y;
    if (y >= my1) my1 = y + 1;
  };
  const stampDisk = (target: Uint8Array, i: number, r: number) => {
    const cx = i % w;
    const cy = (i - cx) / w;
    const ri = Math.ceil(r);
    const r2 = r * r;
    for (let y = Math.max(0, cy - ri); y <= Math.min(h - 1, cy + ri); y++) {
      for (let x = Math.max(0, cx - ri); x <= Math.min(w - 1, cx + ri); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) target[y * w + x] = 1;
      }
    }
  };

  // The crossings at the ends of the tapped run, and the directions runs leave them in
  const reach = Math.max(10, Math.ceil(widest * 4));
  const straight = Math.cos((35 * Math.PI) / 180);
  const parting = Math.cos((55 * Math.PI) / 180);
  const heading = (cx: number, cy: number, take: (i: number) => boolean) => {
    let sx = 0;
    let sy = 0;
    for (let y = Math.max(ry0, Math.floor(cy - reach)); y <= Math.min(ry1, Math.ceil(cy + reach)); y++) {
      for (let x = Math.max(rx0, Math.floor(cx - reach)); x <= Math.min(rx1, Math.ceil(cx + reach)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > reach * reach || !take(y * w + x)) continue;
        sx += x - cx;
        sy += y - cy;
      }
    }
    const len = Math.hypot(sx, sy);
    return len > 0 ? [sx / len, sy / len] as const : null;
  };
  const runEnds = (run: Int32Array) => {
    const seen = new Uint8Array(n);
    const ends: { cx: number; cy: number; leaving: number[]; cluster: Set<number> }[] = [];
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (!junction[i] || seen[i]) continue;
        const cluster = [i];
        seen[i] = 1;
        const leaving = new Set<number>();
        let ours = false;
        for (let c = 0; c < cluster.length; c++) {
          const px = cluster[c] % w;
          const py = (cluster[c] - px) / w;
          for (let k = 0; k < 8; k++) {
            const nx = px + NX[k];
            const ny = py + NY[k];
            if (nx < rx0 || ny < ry0 || nx > rx1 || ny > ry1 || !at(nx, ny)) continue;
            const j = ny * w + nx;
            if (junction[j]) {
              if (!seen[j]) {
                seen[j] = 1;
                cluster.push(j);
              }
            } else if (branch[j]) ours = true;
            else if (run[j] >= 0) leaving.add(run[j]);
          }
        }
        if (!ours) continue;
        let cx = 0;
        let cy = 0;
        for (const c of cluster) {
          cx += c % w;
          cy += Math.floor(c / w);
        }
        ends.push({ cx: cx / cluster.length, cy: cy / cluster.length, leaving: [...leaving], cluster: new Set(cluster) });
      }
    }
    return ends;
  };
  /**
   * Where the tapped run meets a line it runs along: of the two runs leaving that crossing, one
   * carries the tapped run straight on (the stretch the two lines share) and the other leaves on
   * the tapped run's side (the other line, parting). along: the shared stretch's heading.
   */
  const partings = (run: Int32Array) => {
    const found: { cx: number; cy: number; along: readonly [number, number]; shared: number; other: number; cluster: Set<number> }[] = [];
    for (const e of runEnds(run)) {
      if (e.leaving.length !== 2) continue;
      const own = heading(e.cx, e.cy, (j) => branch[j] === 1);
      if (!own) continue;
      let shared = -1;
      let other = -1;
      let along: readonly [number, number] = own;
      for (const r of e.leaving) {
        const d = heading(e.cx, e.cy, (j) => run[j] === r);
        if (!d) continue;
        const dot = d[0] * own[0] + d[1] * own[1];
        if (dot < -straight) {
          shared = r;
          along = d;
        } else if (dot > 0) other = r;
      }
      if (shared >= 0 && other >= 0) found.push({ cx: e.cx, cy: e.cy, along, shared, other, cluster: e.cluster });
    }
    return found;
  };
  /** Whether the run under the tap is shared by two lines (see dragging). */
  const sharedRun = (run: Int32Array): boolean => runEnds(run).some((e) => {
    if (e.leaving.length !== 2) return false;
    const own = heading(e.cx, e.cy, (j) => branch[j] === 1);
    if (!own) return false;
    // One carries straight on; the other parts at a shallow angle (a crossing's centre line
    // bends the runs leaving it, so a parting reads steeper there than the lines are)
    const dots = e.leaving.map((r) => {
      const d = heading(e.cx, e.cy, (j) => run[j] === r);
      return d ? -(d[0] * own[0] + d[1] * own[1]) : -1;
    }).sort((p, q) => q - p);
    return dots[0] > straight && dots[1] > parting;
  });

  if (!meetsCrossing) {
    // Crosses nothing: the whole line goes (only the layer's own pixels)
    for (const i of compPixels) if (alpha[i] > 0) mark(i);
  } else {
    // 7. The run's own pixels: every inked pixel reachable from the run without entering the
    //    disks of another run (so the crossing line keeps its full width, and the line's rounded
    //    end, which thinning pulls in, goes with it).
    //    Each ink pixel belongs to its nearest centre-line pixel. The other runs' widths are
    //    measured without the run's own pixels, else the disks at a crossing would be as wide
    //    as the crossing and leave a stub of the run beside the crossing line.
    const owner = nearestOwner(comp, skel, w, h, rx0, ry0, rx1, ry1);
    const others = new Uint8Array(n);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (comp[i] && owner[i] >= 0 && !branch[owner[i]]) others[i] = 1;
      }
    }
    const otherDist = distanceInside(others, w, h, rx0, ry0, rx1, ry1);
    // Each other run is widened by its own local (median) width; the crossing centres are left
    // out, as their width is that of all the runs meeting there.
    const run = new Int32Array(n).fill(-1);
    let runs = 0;
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (!skel[i] || branch[i] || junction[i] || run[i] >= 0) continue;
        run[i] = runs;
        const stack = [i];
        while (stack.length) {
          const c = stack.pop()!;
          const cx = c % w;
          const cy = (c - cx) / w;
          for (let k = 0; k < 8; k++) {
            const nx = cx + NX[k];
            const ny = cy + NY[k];
            if (nx < rx0 || ny < ry0 || nx > rx1 || ny > ry1 || !at(nx, ny)) continue;
            const j = ny * w + nx;
            if (!branch[j] && !junction[j] && run[j] < 0) {
              run[j] = runs;
              stack.push(j);
            }
          }
        }
        runs++;
      }
    }
    if (input.dragging && sharedRun(run)) return { kind: 'none' };
    if (input.doomed) {
      const total = new Int32Array(runs);
      const gone = new Int32Array(runs);
      for (let y = ry0; y <= ry1; y++) {
        for (let x = rx0; x <= rx1; x++) {
          const i = y * w + x;
          if (run[i] < 0) continue;
          total[run[i]]++;
          if (input.doomed[i]) gone[run[i]]++;
        }
      }
      for (let y = ry0; y <= ry1; y++) {
        for (let x = rx0; x <= rx1; x++) {
          const i = y * w + x;
          if (run[i] >= 0 && gone[run[i]] * 2 >= total[run[i]]) run[i] = -1;
        }
      }
    }
    // A run's width is read where the tapped run's pixels don't reach it (there the two
    // distances agree): beside the crossing it would read too thin.
    const clear = (i: number) => otherDist[i] >= dist[i] - 0.5;
    const runClear: number[][] = Array.from({ length: runs }, () => []);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (run[i] >= 0 && clear(i)) runClear[run[i]].push(otherDist[i]);
      }
    }
    const median = (v: number[]) => {
      if (!v.length) return 0;
      v.sort((p, q) => p - q);
      return v[v.length >> 1];
    };
    const runWidth = runClear.map((v) => median(v.slice()));
    const keep = new Uint8Array(n);
    const keepR = new Float32Array(n);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (run[i] < 0) continue;
        const reach = 2 * Math.ceil(dist[i]) + 4;
        const around: number[] = [];
        for (let yy = Math.max(ry0, y - reach); yy <= Math.min(ry1, y + reach); yy++) {
          for (let xx = Math.max(rx0, x - reach); xx <= Math.min(rx1, x + reach); xx++) {
            const j = yy * w + xx;
            if (run[j] === run[i] && clear(j)) around.push(otherDist[j]);
          }
        }
        const local = around.length >= 3 ? median(around) : runWidth[run[i]];
        keepR[i] = Math.max(otherDist[i], local);
        stampDisk(keep, i, keepR[i]);
      }
    }
    // The crossing centres: as wide as the thinnest run meeting there
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (!junction[i] || branch[i]) continue;
        let r = Infinity;
        for (let yy = Math.max(ry0, y - 3); yy <= Math.min(ry1, y + 3); yy++) {
          for (let xx = Math.max(rx0, x - 3); xx <= Math.min(rx1, x + 3); xx++) {
            const j = yy * w + xx;
            if (run[j] >= 0 && runWidth[run[j]] > 0) r = Math.min(r, runWidth[run[j]]);
          }
        }
        if (r < Infinity) stampDisk(keep, i, r);
      }
    }
    const reached = new Uint8Array(n);
    head = 0;
    tail = 0;
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (branch[i] && !keep[i]) {
          reached[i] = 1;
          queue[tail++] = i;
        }
      }
    }
    while (head < tail) {
      const i = queue[head++];
      if (alpha[i] > 0) mark(i);
      const x = i % w;
      const y = (i - x) / w;
      for (let k = 0; k < 8; k++) {
        const nx = x + NX[k];
        const ny = y + NY[k];
        if (nx < rx0 || ny < ry0 || nx > rx1 || ny > ry1) continue;
        const j = ny * w + nx;
        if (!reached[j] && comp[j] && !keep[j]) {
          reached[j] = 1;
          queue[tail++] = j;
        }
      }
    }

    // 8b. Where the run parts from a line it ran along, the stretch the two share is kept (it is
    //     the other line too), but the run's ink poking out of the other line there goes: across
    //     the run, the other line is the outermost ink on its side, one line width deep, and
    //     what lies beyond that on the run's side is the run's alone.
    for (const pt of partings(run)) {
      // Axes: t along the shared stretch, growing into it; s across it
      const [ux, uy] = pt.along;
      const span = reach * 3;
      let ownS = 0;
      let ownCount = 0;
      let otherS = 0;
      let otherCount = 0;
      const pixels: { i: number; t: number; s: number }[] = [];
      for (let y = Math.max(ry0, Math.floor(pt.cy - span)); y <= Math.min(ry1, Math.ceil(pt.cy + span)); y++) {
        for (let x = Math.max(rx0, Math.floor(pt.cx - span)); x <= Math.min(rx1, Math.ceil(pt.cx + span)); x++) {
          const i = y * w + x;
          const t = (x - pt.cx) * ux + (y - pt.cy) * uy;
          const sv = -(x - pt.cx) * uy + (y - pt.cy) * ux;
          if (t < -reach || t > span) continue;
          if (t < 0 && skel[i]) {
            if (branch[i]) {
              ownS += sv;
              ownCount++;
            } else if (run[i] === pt.other) {
              otherS += sv;
              otherCount++;
            }
          }
          if (!comp[i] || alpha[i] === 0) continue;
          const o = owner[i];
          if (o < 0 || !(run[o] === pt.shared || run[o] === pt.other || branch[o] || pt.cluster.has(o))) continue;
          pixels.push({ i, t, s: sv });
        }
      }
      if (!ownCount || !otherCount) continue;
      // The side of the run the other line lies on
      const side = Math.sign(otherS / otherCount - ownS / ownCount);
      if (!side) continue;
      const edge = new Map<number, number>();
      for (const q of pixels) {
        const k = Math.round(q.t);
        edge.set(k, Math.max(edge.get(k) ?? -Infinity, q.s * side));
      }
      // A line is about 2d − 1 pixels across, d being its centre's distance to the edge; one more
      // pixel is allowed for grainy edges
      const depth = 2 * runWidth[pt.other] - 1;
      // Not beside another crossing: the shared stretch's far end is left as it is
      const nearOtherCrossing = (i: number) => {
        const x = i % w;
        const y = (i - x) / w;
        const r = Math.ceil(widest * 2) + 3;
        for (let yy = Math.max(ry0, y - r); yy <= Math.min(ry1, y + r); yy++) {
          for (let xx = Math.max(rx0, x - r); xx <= Math.min(rx1, x + r); xx++) {
            const j = yy * w + xx;
            if (junction[j] && !pt.cluster.has(j)) return true;
          }
        }
        return false;
      };
      for (const q of pixels) {
        // Before the parting only the run's own pixels go (the other line slants away there)
        const distFromOuterEdge = edge.get(Math.round(q.t))! - q.s * side;
        const isFaintFringe = !inked(q.i) && distFromOuterEdge > Math.max(0.5, depth - 0.85);
        const isExcessSharedEdge = distFromOuterEdge > depth;
        if (mask[q.i] || run[owner[q.i]] === pt.other || (q.t < -widest - 1 && !branch[owner[q.i]]) || (!isFaintFringe && !isExcessSharedEdge)) continue;
        if (!nearOtherCrossing(q.i)) mark(q.i);
      }
    }

    // 9. Heal the crossings. The run's own footprint there (its disks, a little wider) is
    //    repainted from the kept line: each pixel takes the pixel at the same offset from the
    //    kept line's centre, slid along that line to where the run doesn't reach.
    const body = new Uint8Array(n);
    const clearOfBody = new Uint8Array(n);
    let crossWidest = 1;
    for (let i = 0; i < n; i++) if (run[i] >= 0 && otherDist[i] > crossWidest) crossWidest = otherDist[i];
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (!branch[i]) continue;
        stampDisk(body, i, dist[i] + 1.5);
        stampDisk(clearOfBody, i, dist[i] + 1.5 + crossWidest + 2);
      }
    }
    const nearKept = new Uint8Array(n);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (run[i] >= 0) nearKept[i] = 1;
      }
    }
    const area = new Uint8Array(n);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (body[i] || comp[i]) area[i] = 1;
      }
    }
    const keptOwner = nearestOwner(area, nearKept, w, h, rx0, ry0, rx1, ry1);
    const slid = new Map<number, number>();
    const slideAlong = (q: number): number => {
      const cached = slid.get(q);
      if (cached !== undefined) return cached;
      // Nearest kept centre-line pixel, along the kept centre line, clear of the run
      let found = -1;
      const seen = new Set<number>([q]);
      let frontier = [q];
      for (let step = 0; step < 4 * (crossWidest + widest) + 24 && frontier.length && found < 0; step++) {
        const next: number[] = [];
        for (const c of frontier) {
          if (!clearOfBody[c] && run[c] >= 0) {
            found = c;
            break;
          }
          const cx = c % w;
          const cy = (c - cx) / w;
          for (let k = 0; k < 8; k++) {
            const nx = cx + NX[k];
            const ny = cy + NY[k];
            if (nx < rx0 || ny < ry0 || nx > rx1 || ny > ry1) continue;
            const j = ny * w + nx;
            if (nearKept[j] && !seen.has(j)) {
              seen.add(j);
              next.push(j);
            }
          }
        }
        frontier = next;
      }
      slid.set(q, found);
      return found;
    };
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        const i = y * w + x;
        if (!body[i] || mask[i] || alpha[i] === 0) continue;
        const q = keptOwner[i];
        if (q < 0) continue;
        // Pixels that also lie on another kept run (the run's own continuation past the
        // crossing) stay as they are
        let shared = false;
        const reachOther = Math.ceil(crossWidest) + 1;
        for (let yy = Math.max(ry0, y - reachOther); yy <= Math.min(ry1, y + reachOther) && !shared; yy++) {
          for (let xx = Math.max(rx0, x - reachOther); xx <= Math.min(rx1, x + reachOther); xx++) {
            const j = yy * w + xx;
            if (run[j] >= 0 && run[j] !== run[q] && (xx - x) ** 2 + (yy - y) ** 2 <= keepR[j] ** 2) {
              shared = true;
              break;
            }
          }
        }
        if (shared) continue;
        const q2 = slideAlong(q);
        if (q2 < 0) continue;
        const qx = q % w;
        const qy = (q - qx) / w;
        const sx = (q2 % w) + x - qx;
        const sy = Math.floor(q2 / w) + y - qy;
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
        const src = sy * w + sx;
        if (body[src]) continue;
        if (alpha[src] === 0) {
          mark(i);
          continue;
        }
        healTo.push(i);
        healFrom.push(src);
      }
    }
  }
  if (mx1 <= mx0 && !healTo.length) return { kind: 'none' };

  // 8. Faint edge pixels (below the ink threshold) beside the erased part, but not beside a
  //    kept line, go too: no grey outline is left behind.
  for (let pass = 0; pass < 2; pass++) {
    const add: number[] = [];
    for (let y = Math.max(0, my0 - 1); y < Math.min(h, my1 + 1); y++) {
      for (let x = Math.max(0, mx0 - 1); x < Math.min(w, mx1 + 1); x++) {
        const i = y * w + x;
        if (mask[i] || alpha[i] === 0 || inked(i)) continue;
        let nearErased = false;
        let nearKept = false;
        for (let k = 0; k < 8; k++) {
          const nx = x + NX[k];
          const ny = y + NY[k];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (mask[j]) nearErased = true;
          else if (inked(j)) nearKept = true;
        }
        if (nearErased && !nearKept) add.push(i);
      }
    }
    for (const i of add) mark(i);
    if (!add.length) break;
  }

  // A healed pixel's bounds count too
  for (const i of healTo) {
    const x = i % w;
    const y = (i - x) / w;
    if (x < mx0) mx0 = x;
    if (x >= mx1) mx1 = x + 1;
    if (y < my0) my0 = y;
    if (y >= my1) my1 = y + 1;
  }
  const keepHeal = healTo.map((i) => !mask[i]);
  return {
    kind: 'erase', mask, whole: !meetsCrossing, lineWidth, x0: mx0, y0: my0, x1: mx1, y1: my1,
    healTo: Int32Array.from(healTo.filter((_, k) => keepHeal[k])),
    healFrom: Int32Array.from(healFrom.filter((_, k) => keepHeal[k])),
  };
}

/** Chamfer (1 / √2) distance from each set pixel of mask to the nearest unset one, within the bounds. */
function distanceInside(mask: Uint8Array, w: number, h: number, bx0: number, by0: number, bx1: number, by1: number): Float32Array {
  const dist = new Float32Array(w * h);
  const D2 = Math.SQRT2;
  const v = (i: number) => (mask[i] ? dist[i] : 0);
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = x > 0 ? v(i - 1) + 1 : 1;
      if (y > 0) {
        d = Math.min(d, v(i - w) + 1);
        if (x > 0) d = Math.min(d, v(i - w - 1) + D2);
        if (x < w - 1) d = Math.min(d, v(i - w + 1) + D2);
      } else d = Math.min(d, 1);
      dist[i] = d;
    }
  }
  for (let y = by1; y >= by0; y--) {
    for (let x = bx1; x >= bx0; x--) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let d = dist[i];
      d = Math.min(d, x < w - 1 ? v(i + 1) + 1 : 1);
      if (y < h - 1) {
        d = Math.min(d, v(i + w) + 1);
        if (x < w - 1) d = Math.min(d, v(i + w + 1) + D2);
        if (x > 0) d = Math.min(d, v(i + w - 1) + D2);
      } else d = Math.min(d, 1);
      dist[i] = d;
    }
  }
  return dist;
}

/** For each pixel of area, the index of its (about) nearest source pixel, spreading through area only; −1 if none. */
function nearestOwner(area: Uint8Array, sources: Uint8Array, w: number, h: number, bx0: number, by0: number, bx1: number, by1: number): Int32Array {
  const owner = new Int32Array(w * h).fill(-1);
  const best = new Float32Array(w * h).fill(Infinity);
  const queue = new Int32Array(w * h);
  const queued = new Uint8Array(w * h);
  let head = 0;
  let tail = 0;
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      if (!sources[i]) continue;
      owner[i] = i;
      best[i] = 0;
      queue[tail++] = i;
      queued[i] = 1;
    }
  }
  const size = w * h;
  while (head < tail) {
    const i = queue[head++ % size];
    queued[i] = 0;
    const x = i % w;
    const y = (i - x) / w;
    const o = owner[i];
    const ox = o % w;
    const oy = (o - ox) / w;
    for (let k = 0; k < 8; k++) {
      const nx = x + NX[k];
      const ny = y + NY[k];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!area[j]) continue;
      const d = (nx - ox) ** 2 + (ny - oy) ** 2;
      if (d < best[j]) {
        best[j] = d;
        owner[j] = o;
        if (!queued[j]) {
          queued[j] = 1;
          queue[tail++ % size] = j;
        }
      }
    }
  }
  return owner;
}

/** Two 3×3 box blurs (about a 5×5 tent) of an alpha map */
function softened(src: Uint8Array, w: number, h: number): Uint8Array {
  let a = src;
  for (let pass = 0; pass < 2; pass++) {
    const tmp = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        tmp[row + x] = a[row + x] + (x > 0 ? a[row + x - 1] : 0) + (x < w - 1 ? a[row + x + 1] : 0);
      }
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const sum = tmp[i] + (y > 0 ? tmp[i - w] : 0) + (y < h - 1 ? tmp[i + w] : 0);
        out[i] = Math.round(sum / 9);
      }
    }
    a = out;
  }
  return a;
}
