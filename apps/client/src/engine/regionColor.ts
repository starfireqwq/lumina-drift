import { bridgeLineGaps, extendRidges, growIntoLineCenter } from './celPaintV2';
import { chamferDistanceTransform, clampGapPx } from './gapClosingFill';

/**
 * 跨格自動上色: a line drawing is cut into closed areas, and the areas of one frame are found again in
 * the next one so their colours can be carried along. Pure code: runs in a worker and in tests.
 */
export interface LineRegion {
  /** 1-based, the value in the label map */
  id: number;
  area: number;
  cx: number;
  cy: number;
  /** Second moments divided by the area */
  mxx: number;
  myy: number;
  mxy: number;
  box: [number, number, number, number];
  /** A pixel well inside: finds the area again after the drawing is read anew */
  seed: [number, number];
  /** Touches the edge of the picture */
  edge: boolean;
  narrow?: boolean;
  exterior?: boolean;
  /** Areas across a line: [id, length of the shared line] */
  near: Array<[number, number]>;
  /** The part of `near` where only a coloured line or the edge of a marker patch is between them */
  soft?: Array<[number, number]>;
  /** The marker colour it was filled with in the drawing */
  mark?: [number, number, number];
}

export interface RegionMap {
  width: number;
  height: number;
  regions: LineRegion[];
  /** Small copy of the label map for comparing frames */
  small: Uint16Array;
  smallW: number;
  smallH: number;
  smallScale: number;
}

export interface SegmentOptions {
  /** Openings in the lines up to about twice this many px are treated as closed */
  gap: number;
  /** How dense a pixel must be to count as line (1–255) */
  threshold: number;
  /** Permit a second, longer projection only within a suspected leak. */
  retryAt?: (p: number) => boolean;
}

export const MAX_REGIONS = 1200;
const SMALL_SIDE = 640;
/** Weight of "none of them" next to the candidates */
const NEW = 0.03;

/** A scanned page: opaque and mostly white */
export function isPage(px: Uint8Array | Uint8ClampedArray, n: number): boolean {
  let opaque = 0, light = 0, seen = 0;
  const step = Math.max(1, Math.floor(n / 20000));
  for (let p = 0; p < n; p += step) {
    const i = p * 4;
    seen++;
    if (px[i + 3] > 200) {
      opaque++;
      if (Math.min(px[i], px[i + 1], px[i + 2]) > 200) light++;
    }
  }
  return opaque > seen * 0.5 && light > opaque * 0.5;
}

/** How coloured (0–255) an ink of this colour is; pencil grey and brownish black stay low */
export const tint = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b);
/** From here a line is a coloured one: the border of a shadow or highlight, not the outline */
export const COLOURED = 76;

/** The ink of a pixel: colour and strength (0–255). On a scanned page the white is taken out of it */
export function inkAt(px: Uint8Array | Uint8ClampedArray, i: number, page: boolean, out: number[]): number {
  const a = px[i + 3];
  if (!page) {
    if (!a) return 0;
    const k = 255 / a;
    out[0] = Math.min(255, px[i] * k); out[1] = Math.min(255, px[i + 1] * k); out[2] = Math.min(255, px[i + 2] * k);
    return a;
  }
  const strength = ((255 - Math.min(px[i], px[i + 1], px[i + 2])) * a) / 255;
  if (strength < 12) return 0;
  for (let c = 0; c < 3; c++) out[c] = Math.max(0, Math.min(255, 255 - ((255 - px[i + c]) * 255) / strength));
  return strength;
}

/** Line density per pixel. A scanned page counts its darkness, a line layer its opacity. */
export function inkOf(px: Uint8Array | Uint8ClampedArray, n: number): (i: number) => number {
  return isPage(px, n)
    ? (i) => (px[i + 3] * (255 - Math.min(px[i], px[i + 1], px[i + 2]))) / 255
    : (i) => px[i + 3];
}

/** More than a third covered is a painted picture, not lines. Pencil lines count from a lower strength than ink */
export function strengthOf(px: Uint8Array | Uint8ClampedArray, w: number, h: number): { painted: boolean; from: number } {
  const ink = inkOf(px, w * h), seen = new Uint32Array(256);
  for (let p = 0; p < w * h; p++) seen[Math.max(0, Math.min(255, Math.round(ink(p * 4))))]++;
  let all = 0, over = 0, strong = 255;
  for (let v = 10; v < 256; v++) all += seen[v];
  while (strong > 10 && (over += seen[strong]) < all * 0.15) strong--;
  const from = Math.max(10, Math.min(96, strong * 0.4));
  let n = 0;
  for (let v = Math.ceil(from); v < 256; v++) n += seen[v];
  return { painted: n > (w * h) / 3, from };
}
/** The density `segmentLines` should take as line: a quarter for ink, less for a drawing that is faint all over */
export const lineFrom = (px: Uint8Array | Uint8ClampedArray, w: number, h: number) => strengthOf(px, w, h).from * (2 / 3);

/**
 * Flat patches of a light colour, as key animation marks shadows and highlights with: areas to colour, not
 * lines, however dense they are. Numbered from 1; null when there are none.
 */
export function markedPatches(px: Uint8Array | Uint8ClampedArray, width: number, height: number): { at: Int32Array; colors: Array<[number, number, number]> } | null {
  const n = width * height, reach = Math.max(5, Math.round(Math.max(width, height) / 300));
  const dist = new Uint16Array(n);
  let light = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const low = Math.min(px[i], px[i + 1], px[i + 2]);
    // Opaque, light, and not the paper itself
    if (px[i + 3] < 230 || low > 244 || px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11 < 118) continue;
    dist[p] = 0xffff;
    light++;
  }
  if (light < reach * reach * 4) return null;
  chamferDistanceTransform(dist, width, height);
  const out = new Int32Array(n), queue = new Int32Array(light);
  let count = 0;
  const colors: Array<[number, number, number]> = [];
  for (let s = 0; s < n; s++) {
    if (out[s] || dist[s] < reach * 3) continue;
    const j = s * 4, id = ++count;
    colors.push([px[j], px[j + 1], px[j + 2]]);
    let head = 0, tail = 0;
    queue[tail++] = s;
    out[s] = id;
    const take = (p: number) => {
      const i = p * 4;
      if (out[p] || !dist[p] || Math.abs(px[i] - px[j]) > 34 || Math.abs(px[i + 1] - px[j + 1]) > 34 || Math.abs(px[i + 2] - px[j + 2]) > 34) return;
      out[p] = id;
      queue[tail++] = p;
    };
    while (head < tail) {
      const p = queue[head++], x = p % width;
      if (x > 0) take(p - 1);
      if (x + 1 < width) take(p + 1);
      if (p >= width) take(p - width);
      if (p + width < n) take(p + width);
    }
  }
  return count ? { at: out, colors } : null;
}

/**
 * Thin lines much fainter than the rest of the drawing: denser than what is on both sides of them, unlike the
 * soft rim of a dark line. Marks them in `wall`; dust is left out.
 */
function faintLines(ink: Uint8Array, wall: Uint8Array, width: number, height: number, from: number) {
  const n = width * height, big = Math.max(width, height), unit = Math.max(1, Math.round(big / 1800));
  const reach = [2, 3, 5].map((d) => d * unit), ways = [[1, 0], [0, 1], [1, 1], [1, -1]];
  const seen = new Uint8Array(n);
  const inkAtXY = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 255 : ink[y * width + x]);
  let any = false;
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const v = ink[p];
      if (v < from || wall[p]) continue;
      const most = v - Math.max(5, v * 0.5);
      for (const [dx, dy] of ways) {
        if (reach.some((d) => inkAtXY(x - dx * d, y - dy * d) <= most && inkAtXY(x + dx * d, y + dy * d) <= most)) { seen[p] = 1; any = true; break; }
      }
    }
  }
  if (!any) return;
  const least = Math.max(14, Math.round(big / 60)), queue = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s] !== 1) continue;
    let head = 0, tail = 0;
    queue[tail++] = s;
    seen[s] = 2;
    while (head < tail) {
      const p = queue[head++], x = p % width, y = (p - x) / width;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const q = v * width + u;
          if (seen[q] === 1) { seen[q] = 2; queue[tail++] = q; }
        }
      }
    }
    if (tail < least) continue;
    // Up to the dark line it runs into, where it is no longer thinner than its surroundings
    for (let i = 0; i < tail; i++) wall[queue[i]] = 1;
    for (let round = 0, start = 0; round < reach[1]; round++) {
      const end = tail;
      for (; start < end; start++) {
        const p = queue[start], x = p % width;
        for (const q of [x > 0 ? p - 1 : p, x + 1 < width ? p + 1 : p, p >= width ? p - width : p, p + width < n ? p + width : p]) {
          if (!wall[q] && seen[q] !== 2 && ink[q] >= from) { wall[q] = 1; seen[q] = 2; queue[tail++] = q; }
        }
      }
    }
  }
}

/** Areas smaller than this are left unlabelled */
export const speckArea = (width: number, height: number) => Math.min(10, Math.max(6, Math.round((width * height) / 180000)));

/**
 * Cuts the drawing into closed areas. `labels` covers the area and half of the line around it, so paint
 * reaches under the lines; 0 = deep inside a thick black part.
 */
export function segmentLines(
  px: Uint8Array | Uint8ClampedArray, width: number, height: number, options: SegmentOptions,
): { map: RegionMap; labels: Uint16Array } {
  const n = width * height;
  const gap = clampGapPx(options.gap);
  const density = inkOf(px, n), ink = new Uint8Array(n);
  for (let p = 0; p < n; p++) ink[p] = Math.round(density(p * 4));
  const threshold = Math.max(1, Math.min(255, options.threshold));
  const page = isPage(px, n);
  const dist = new Uint16Array(n);
  const patches = markedPatches(px, width, height), patch = patches?.at;
  const wall = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (ink[p] >= threshold && !patch?.[p]) wall[p] = 1;
  const queue = new Int32Array(n);
  extendRidges(wall, ink, patch, width, height, Math.max(page ? 16 : 8, Math.round(threshold * 0.28)), queue);
  faintLines(ink, wall, width, height, Math.max(page ? 24 : 10, Math.round(threshold * 0.3)));
  if (gap > 0) {
    const bridge = bridgeLineGaps(wall, width, height, gap);
    for (let p = 0; p < n; p++) wall[p] |= bridge[p];
    if (options.retryAt) {
      const extra = bridgeLineGaps(wall, width, height, gap + 2);
      for (let p = 0; p < n; p++) if (extra[p] && options.retryAt(p)) wall[p] = 1;
    }
  }
  for (let p = 0; p < n; p++) dist[p] = wall[p] ? 0 : 0xffff;
  // Where a patch ends without a line around it, its edge is the line
  if (patch) {
    const edge: number[] = [];
    for (let p = 0; p < n; p++) {
      if (!patch[p]) continue;
      const x = p % width, other = (q: number) => patch[q] !== patch[p] && dist[q] > 0;
      if ((x > 0 && other(p - 1)) || (x + 1 < width && other(p + 1)) || (p >= width && other(p - width)) || (p + width < n && other(p + width))) edge.push(p);
    }
    for (const p of edge) { dist[p] = 0; wall[p] = 1; }
  }
  chamferDistanceTransform(dist, width, height);

  // Areas are numbered in 32 bits first: a messy drawing can have more pieces than fit the small map
  const wide = new Int32Array(n);
  let count = 0;
  const areas: number[] = [0];
  const flood = (start: number, inside: (p: number) => boolean) => {
    count++;
    let head = 0, tail = 0;
    queue[tail++] = start;
    wide[start] = count;
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      if (x > 0 && !wide[p - 1] && inside(p - 1)) { wide[p - 1] = count; queue[tail++] = p - 1; }
      if (x + 1 < width && !wide[p + 1] && inside(p + 1)) { wide[p + 1] = count; queue[tail++] = p + 1; }
      if (p >= width && !wide[p - width] && inside(p - width)) { wide[p - width] = count; queue[tail++] = p - width; }
      if (p + width < n && !wide[p + width] && inside(p + width)) { wide[p + width] = count; queue[tail++] = p + width; }
    }
    areas[count] = tail;
  };
  const speck = speckArea(width, height);
  const inside = (q: number) => !wall[q];
  for (let p = 0; p < n; p++) if (!wide[p] && !wall[p]) flood(p, inside);

  // Discarded interiors remain unlabelled.
  const order = areas.map((area, id) => [area, id]).slice(1).filter(([area]) => area >= speck).sort((a, b) => b[0] - a[0]).slice(0, MAX_REGIONS);
  const renumber = new Int32Array(count + 1);
  const regions: LineRegion[] = order.map(([, old], i) => {
    renumber[old] = i + 1;
    return { id: i + 1, area: 0, cx: 0, cy: 0, mxx: 0, myy: 0, mxy: 0, box: [width, height, 0, 0], seed: [0, 0], edge: false, near: [] };
  });
  const best = new Int32Array(regions.length).fill(-1);
  const marked = regions.map(() => new Map<number, number>());
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const id = (wide[p] = renumber[wide[p]]);
      if (!id) continue;
      const r = regions[id - 1];
      r.area++;
      r.cx += x; r.cy += y;
      r.mxx += x * x; r.myy += y * y; r.mxy += x * y;
      if (x < r.box[0]) r.box[0] = x;
      if (y < r.box[1]) r.box[1] = y;
      if (x > r.box[2]) r.box[2] = x;
      if (y > r.box[3]) r.box[3] = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) r.edge = true;
      if (patch?.[p]) marked[id - 1].set(patch[p], (marked[id - 1].get(patch[p]) ?? 0) + 1);
      if (dist[p] > best[id - 1]) { best[id - 1] = dist[p]; r.seed = [x, y]; }
    }
  }
  for (const r of regions) {
    r.exterior = r.edge;
    const w = r.box[2] - r.box[0] + 1, h = r.box[3] - r.box[1] + 1;
    r.narrow = best[r.id - 1] <= 10.5 || Math.max(w, h) >= 6 * Math.min(w, h);
    r.cx /= r.area; r.cy /= r.area;
    r.mxx = r.mxx / r.area - r.cx * r.cx;
    r.myy = r.myy / r.area - r.cy * r.cy;
    r.mxy = r.mxy / r.area - r.cx * r.cy;
    for (const [id, count] of marked[r.id - 1]) if (count > r.area * 0.6) r.mark = patches!.colors[id - 1];
  }
  growIntoLineCenter(wide, wall, dist, width, height, queue, Uint8Array.from([0,...regions.map(r=>Number(!r.edge))]));

  // At a broken outline the two lips sometimes enclose a sub-pixel pocket.
  // Fill only on the ink or immediately beside a virtual seal, never flood from it.
  const labels = new Uint16Array(n);
  for (let p = 0; p < n; p++) labels[p] = wide[p];
  if(gap>0) for(let y=2;y<height-2;y++)for(let x=2;x<width-2;x++){
    const p=y*width+x;
    if(wide[p] && !regions[wide[p]-1].edge)continue;
    if(!wall[p]&&!ink[p]&&!wall[p-width]&&!wall[p+width]&&!wall[p+1]&&!wall[p-1])continue;
    const seal=(q:number)=>wall[q]&&!ink[q];
    if(!seal(p)&&!seal(p-1)&&!seal(p+1)&&!seal(p-width)&&!seal(p+width))continue;
    let best=0,score=0,votes=0;
    for(let v=-2;v<=2;v++)for(let u=-2;u<=2;u++){
      const q=p+v*width+u,id=wide[q];
      if(!id||regions[id-1].edge)continue;
      const d=u*u+v*v;
      if(d<=5)votes++;
      if(d<=5&&1/d>score){score=1/d;best=id;}
    }
    if(best && votes>=3 && (wall[p]||ink[p]||score>=.5))labels[p]=best;
  }
  const shared = new Map<number, number>(), softly = new Map<number, number>(), tone = [0, 0, 0];
  const touch = (a: number, b: number, p: number, q: number) => {
    if (a === b || !a || !b) return;
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    shared.set(key, (shared.get(key) ?? 0) + 1);
    if (patch?.[p] || patch?.[q] || (ink[p] >= 10 && inkAt(px, p * 4, page, tone) && tint(tone[0], tone[1], tone[2]) >= COLOURED)) softly.set(key, (softly.get(key) ?? 0) + 1);
  };
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      if (x + 1 < width) touch(labels[p], labels[p + 1], p, p + 1);
      if (y + 1 < height) touch(labels[p], labels[p + width], p, p + width);
    }
  }
  for (const [key, length] of shared) {
    const a = Math.floor(key / 65536), b = key % 65536;
    regions[a - 1].near.push([b, length]);
    regions[b - 1].near.push([a, length]);
    const soft = softly.get(key);
    if (soft) { (regions[a - 1].soft ??= []).push([b, soft]); (regions[b - 1].soft ??= []).push([a, soft]); }
  }

  const smallScale = Math.min(1, SMALL_SIDE / Math.max(width, height));
  const smallW = Math.max(1, Math.round(width * smallScale)), smallH = Math.max(1, Math.round(height * smallScale));
  const small = new Uint16Array(smallW * smallH);
  for (let y = 0; y < smallH; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) / smallScale)) * width;
    for (let x = 0; x < smallW; x++) small[y * smallW + x] = labels[sy + Math.min(width - 1, Math.floor((x + 0.5) / smallScale))];
  }
  return { map: { width, height, regions, small, smallW, smallH, smallScale }, labels };
}

export const sameMark = (a: readonly number[], b: readonly number[]) => a.every((v, c) => Math.abs(v - b[c]) <= 40);

/** A palette entry's id (with the shade on it: "id/shade"); null = not known */
export type RegionColor = string | number | null;

export interface ColoredFrame {
  map: RegionMap;
  /** Per region (index = id − 1) */
  colors: RegionColor[];
}

/** How likely each area of `to` is each area of `from`: rows of [index in from, share, how badly it fits], the rest is "something new". `known`: pairs of indices (from, to) that are certain */
export const matchRegions = (from: RegionMap, to: RegionMap, known?: ReadonlyArray<readonly [number, number]>) => matchMoved(from, to, known).rows;

const exterior = (r: LineRegion) => r.edge || r.exterior === true;
function unsafeTransfer(s: LineRegion, t: LineRegion) {
  if (!exterior(s) && exterior(t)) return true;
  if (t.area <= 2.5 * s.area) return false;
  return t.box[2] - t.box[0] + 1 > 1.8 * (s.box[2] - s.box[0] + 1) ||
    t.box[3] - t.box[1] + 1 > 1.8 * (s.box[3] - s.box[1] + 1);
}

function matchMoved(from: RegionMap, to: RegionMap, known: ReadonlyArray<readonly [number, number]> = []): { rows: Array<Array<[number, number, number]>>; swallowed: Array<[number, number]>; within: Array<Array<[number, number]>> } {
  const S = from.regions, T = to.regions;
  if (!S.length || !T.length) return { rows: T.map(() => []), swallowed: [], within: T.map(() => []) };
  const size = Math.hypot(from.width, from.height);
  const sureOf = new Map(known.map(([j, i]) => [i, j])), sureTo = new Map(known.map(([j, i]) => [j, i]));
  const dx = new Float64Array(S.length), dy = new Float64Array(S.length); // where each source area has moved
  const spread = (r: LineRegion) => Math.sqrt(Math.max(1, r.mxx + r.myy));
  const elong = (r: LineRegion) => {
    const d = Math.hypot(r.mxx - r.myy, 2 * r.mxy);
    return { ratio: d / Math.max(1e-6, r.mxx + r.myy), angle: 0.5 * Math.atan2(2 * r.mxy, r.mxx - r.myy) };
  };
  const sSpread = S.map(spread), tSpread = T.map(spread), sShape = S.map(elong), tShape = T.map(elong);
  // Match large interior landmarks first. Only accept a camera transform
  // supported by several independent regions, including small details.
  const anchors=(rs:LineRegion[])=>rs.filter(r=>!exterior(r)).sort((a,b)=>b.area-a.area).slice(0,16);
  const src=anchors(S),dst=anchors(T);
  let cos=1,sin=0,tx=0,ty=0,best=0;
  const propose=(c:number,s:number,x:number,y:number)=>{
    const scale2=c*c+s*s;
    if(scale2<.36||scale2>2.56||c<0)return;
    const used=new Set<number>();
    let score=0,hits=0;
    for(const a of src){
      const X=c*a.cx-s*a.cy+x,Y=s*a.cx+c*a.cy+y;
      let error=1,match=-1;
      for(const b of dst){
        if(used.has(b.id))continue;
        const d=Math.hypot(X-b.cx,Y-b.cy)/(5+.42*spread(b))+Math.abs(Math.log(b.area/(a.area*scale2)));
        if(d<error){error=d;match=b.id;}
      }
      if(match>=0){hits++;used.add(match);score+=1-error;}
    }
    if(hits>=3 && score>best){best=score;cos=c;sin=s;tx=x;ty=y;}
  };
  propose(1,0,0,0);
  for(const a of src.slice(0,5))for(const b of dst.slice(0,6)){
    if(Math.abs(Math.log(b.area/a.area))>1.1)continue;
    for(const u of src.slice(0,7))for(const v of dst.slice(0,8)){
      const x=u.cx-a.cx,y=u.cy-a.cy,X=v.cx-b.cx,Y=v.cy-b.cy,D=x*x+y*y;
      if(D<100||Math.abs(Math.log((v.area/b.area)/(u.area/a.area)))>.45)continue;
      const c=(x*X+y*Y)/D,s=(x*Y-y*X)/D;
      propose(c,s,b.cx-c*a.cx+s*a.cy,b.cy-s*a.cx-c*a.cy);
    }
  }
  const aligned=best>=2.25 && (Math.hypot(tx,ty)>10||Math.abs(sin)>.08||Math.abs(1-cos)>.08);
  if(!aligned){cos=1;sin=tx=ty=0;}
  const zoom=Math.hypot(cos,sin),angle=Math.atan2(sin,cos);
  for(const [j,r] of S.entries())if(!exterior(r)){
    dx[j]=(cos-1)*r.cx-sin*r.cy+tx;dy[j]=sin*r.cx+(cos-1)*r.cy+ty;
  }
  const baseX=dx.slice(),baseY=dy.slice();
  // What does not depend on the movement
  const still = T.map((t, i) => S.map((s, j) => {
    if (unsafeTransfer(s, t)) return Infinity;
    const area = Math.abs(Math.log(t.area / (s.area*zoom*zoom)));
    const wide = Math.abs(Math.log(tSpread[i] / (sSpread[j]*zoom)));
    const long = Math.abs(tShape[i].ratio - sShape[j].ratio);
    const turn = Math.abs(Math.sin(tShape[i].angle - sShape[j].angle-angle)) * Math.min(tShape[i].ratio, sShape[j].ratio);
    // Areas cut by the picture's edge or by another part change size freely
    const loose = t.edge || s.edge ? 0.4 : 1;
    // Between two drawings an area hardly grows or shrinks to a third: more likely another one
    const jump = Math.max(0, area - 0.9) * 2;
    // The same marker colour means the same kind of shadow
    const mark = !t.mark !== !s.mark ? 0.5 : t.mark && s.mark && !sameMark(t.mark, s.mark) ? 1 : 0;
    return loose * (0.55 * area + 0.5 * wide + jump) + 0.5 * long + 0.5 * turn + (t.edge !== s.edge ? 0.25 : 0) + mark;
  }));
  const scale = to.smallScale, W = to.smallW, H = to.smallH;
  const sCells = S.map(() => [] as number[]);
  if (from.smallW === W && from.smallH === H) for (let p = 0; p < from.small.length; p++) if (from.small[p]) sCells[from.small[p] - 1].push(p);
  const tCells = new Int32Array(T.length);
  for (let p = 0; p < to.small.length; p++) if (to.small[p]) tCells[to.small[p] - 1]++;

  let P: Float64Array[] = [];
  const costs = T.map(() => new Float64Array(S.length));
  const near = (r: LineRegion) => { const all = r.near.reduce((a, [, w]) => a + Math.sqrt(w), 0) || 1; return r.near.map(([id, w]) => [id - 1, Math.sqrt(w) / all] as const); };
  const sNear = S.map(near), tNear = T.map(near);
  const thin = S.map((s, j) => s.narrow || sCells[j].length < 4);
  const flow = new Uint8Array(S.length);
  const ROUNDS = 6;
  /** Source areas lying whole in an area, with the share of it each takes */
  let within: Array<Array<[number, number]>> = [];
  for (let round = 0; round < ROUNDS; round++) {
    const overlap = T.map(() => new Float64Array(S.length));
    for (let j = 0; j < S.length; j++) {
      const mx = Math.round(dx[j] * scale), my = Math.round(dy[j] * scale);
      for (const p of sCells[j]) {
        const u=p%W,v=Math.floor(p/W),rx=u-S[j].cx*scale,ry=v-S[j].cy*scale;
        const warp=aligned&&!exterior(S[j]);
        const x=u+mx+(warp?Math.round((cos-1)*rx-sin*ry):0),y=v+my+(warp?Math.round(sin*rx+(cos-1)*ry):0);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const id = to.small[y * W + x];
        if (id) overlap[id - 1][j]++;
      }
    }
    // Before anything has moved: a half would run to the middle of the whole it became
    if (!round) within = T.map((_, i) => S.flatMap((_, j): Array<[number, number]> =>
      (sCells[j].length >= 4 && overlap[i][j] >= sCells[j].length * WHOLE ? [[j, overlap[i][j] / tCells[i]]] : [])));
    const next = T.map((t, i) => {
      const row = new Float64Array(S.length);
      for (let j = 0; j < S.length; j++) {
        const s = S[j];
        if (!Number.isFinite(still[i][j])) { costs[i][j] = Infinity; continue; }
        const reach = sSpread[j] + tSpread[i] + size * 0.012 * (round ? 1 : 2);
        const off = Math.hypot(t.cx - s.cx - dx[j], t.cy - s.cy - dy[j]) / reach;
        const cells = Math.min(tCells[i], sCells[j].length);
        const cover = cells >= 4 ? overlap[i][j] / cells : Math.max(0, 1 - off);
        const union = cells >= 4 ? overlap[i][j] / Math.max(1, tCells[i] + sCells[j].length - overlap[i][j]) : cover;
        let cost = still[i][j] + 1.6 * Math.min(off, 3) + 1.1 * (1 - cover) + 0.9 * (1 - union);
        if (round) {
          // Neighbours that found each other speak for the pair
          let support = 0;
          for (const [a, w] of tNear[i]) {
            let hit = 0;
            for (const [b,share] of sNear[j]) if (P[a][b] > hit) {
              if(!aligned||exterior(S[b])){hit=P[a][b];continue;}
              const x=S[b].cx-s.cx,y=S[b].cy-s.cy;
              const error=Math.hypot(T[a].cx-t.cx-cos*x+sin*y,T[a].cy-t.cy-sin*x-cos*y);
              hit=Math.max(hit,P[a][b]*Math.exp(-error/(10+spread(s))-.35*Math.abs(w-share)));
            }
            support += w * hit;
          }
          cost += 1.3 * (1 - support);
          if (thin[j] && (t.narrow || tCells[i] < 4) && flow[j]) {
            // Pixel geometry survives even when neither strip has a sample.
            const cx = t.cx - s.cx - dx[j], cy = t.cy - s.cy - dy[j];
            const boxError = Math.hypot(t.box[0] - s.box[0] - dx[j], t.box[1] - s.box[1] - dy[j],
              t.box[2] - s.box[2] - dx[j], t.box[3] - s.box[3] - dy[j]);
            let fingerprint = 0;
            for (const [a, wa] of tNear[i]) {
              let best = 0;
              for (const [b, wb] of sNear[j]) if (P[a][b] >= 0.65) best = Math.max(best, Math.min(wa, wb) * P[a][b]);
              fingerprint += best;
            }
            const turn = Math.abs(Math.sin(tShape[i].angle - sShape[j].angle-angle));
            const error = (Math.hypot(cx, cy) + boxError * 0.35) / Math.max(5, tSpread[i] * 0.3);
            cost = still[i][j] + error + turn + 1.6 * (1 - fingerprint);
          }
        }
        if (sureOf.has(i) || sureTo.has(j)) cost = sureOf.get(i) === j ? 0 : 12;
        costs[i][j] = cost;
        row[j] = Math.exp(-cost * 2.2);
      }
      return row;
    });
    // One area cannot be many: a source shared by more than fits it counts less for each of them
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < T.length; i++) {
        let sum = NEW; // something new
        for (const v of next[i]) sum += v;
        for (let j = 0; j < S.length; j++) next[i][j] /= sum;
      }
      if (pass === 2) break;
      for (let j = 0; j < S.length; j++) {
        let load = 0;
        for (let i = 0; i < T.length; i++) load += next[i][j] * Math.min(1, (T[i].area / S[j].area) * 1.2);
        if (load > 1) for (let i = 0; i < T.length; i++) next[i][j] /= load;
      }
    }
    P = next;
    // The movement of each source area: its own match, steadied by its neighbours
    const ownX = new Float64Array(S.length), ownY = new Float64Array(S.length), sure = new Float64Array(S.length);
    for (let j = 0; j < S.length; j++) {
      let w = 0, x = 0, y = 0;
      for (let i = 0; i < T.length; i++) {
        const p = P[i][j];
        if (p < 0.15) continue;
        const v = p * p * Math.min(1, T[i].area / S[j].area);
        w += v; x += v * (T[i].cx - S[j].cx); y += v * (T[i].cy - S[j].cy);
      }
      if (w > 0) { ownX[j] = x / w; ownY[j] = y / w; sure[j] = Math.min(1, w) * (S[j].edge ? 0.15 : 1); }
    }
    for (let j = 0; j < S.length; j++) {
      let w = sure[j] * 1.5 + 1e-3, x = ownX[j] * sure[j] * 1.5, y = ownY[j] * sure[j] * 1.5;
      for (const [k, share] of sNear[j]) { const v = share * sure[k]; w += v; x += v * ownX[k]; y += v * ownY[k]; }
      if(aligned&&!exterior(S[j])){
        // Average residual flow in the transformed coordinate system.
        let rx=0,ry=0,mass=1;
        for(const [k,weight] of [[j,2],...sNear[j]]){
          if(exterior(S[k])||sure[k]<.4)continue;
          const v=weight*sure[k];
          rx+=v*(ownX[k]-baseX[k]);ry+=v*(ownY[k]-baseY[k]);mass+=v;
        }
        dx[j]=baseX[j]+rx/mass;dy[j]=baseY[j]+ry/mass;continue;
      }
      if (thin[j]) {
        let total = 0, mx = 0, my = 0;
        const anchor = (k: number) => !thin[k] && !exterior(S[k]) && sure[k] >= 0.45;
        for (const [k, share] of sNear[j]) if (anchor(k)) {
          const weight = share * sure[k];
          total += weight; mx += weight * ownX[k]; my += weight * ownY[k];
        }
        if (!total) {
          let nearest = Infinity;
          for (let k = 0; k < S.length; k++) if (anchor(k)) {
            const d = Math.hypot(S[j].cx - S[k].cx, S[j].cy - S[k].cy);
            if (d < nearest) { nearest = d; total = 1; mx = ownX[k]; my = ownY[k]; }
          }
        }
        flow[j] = total ? 1 : 0;
        if (total) { dx[j] = mx / total; dy[j] = my / total; continue; }
      }
      dx[j] = x / w; dy[j] = y / w;
    }
  }
  const rows = P.map((row, i) => [...row].map((v, j) => [j, v, costs[i][j]] as [number, number, number]).filter(([, v]) => v > 0.02).sort((a, b) => b[1] - a[1]));
  // Areas that are nowhere any more while another one has grown over their place: their outline may be open
  const small = smallArea(from.width, from.height) * 4;
  const swallowed: Array<[number, number]> = [];
  S.forEach((s, j) => {
    if (s.area < small || sCells[j].length < 8 || P.some((row) => row[j] > 0.2)) return;
    const mx = Math.round(dx[j] * scale), my = Math.round(dy[j] * scale), over = new Map<number, number>();
    for (const p of sCells[j]) {
      const u=p%W,v=Math.floor(p/W),rx=u-S[j].cx*scale,ry=v-S[j].cy*scale;
        const warp=aligned&&!exterior(S[j]);
        const x=u+mx+(warp?Math.round((cos-1)*rx-sin*ry):0),y=v+my+(warp?Math.round(sin*rx+(cos-1)*ry):0);
      const id = x < 0 || y < 0 || x >= W || y >= H ? 0 : to.small[y * W + x];
      if (id) over.set(id - 1, (over.get(id - 1) ?? 0) + 1);
    }
    const [i, cells] = [...over].sort((a, b) => b[1] - a[1])[0] ?? [-1, 0];
    const was = i >= 0 && rows[i][0] ? S[rows[i][0][0]].area : Infinity;
    if (cells >= sCells[j].length * 0.8 && T[i].area - was >= s.area * 0.6) swallowed.push([j, i]);
  });
  return { rows, swallowed, within };
}
/** So much of an area has to lie in another to be a part of it */
const WHOLE = 0.6;
/** Parts of one colour have to make up this much of the area they became, parts of another no more than that */
const JOINED = 0.6, STRANGE = 0.12;
/** Two colours with this much each: no telling which one stays */
const HALF = 0.38;

export interface ColorGuess {
  braked?: boolean;
  color: RegionColor;
  /** 0–1: how clearly this colour wins */
  sure: number;
}

/**
 * Colours for `to` from frames already coloured, nearest first. The first frame that is clear about an
 * area decides; the others only help where it is not (hidden for a moment, or not coloured there).
 */
export function guessColors(refs: readonly ColoredFrame[], to: RegionMap): ColorGuess[] {
  const out: ColorGuess[] = to.regions.map(() => ({ color: null, sure: 0 }));
  /** Per colour: the chance that every frame so far is wrong about it */
  const doubt = to.regions.map(() => new Map<string | number, number>());
  const braked = new Set<number>();
  const leaks: Array<[number, RegionColor]> = [];
  /** Areas that are plainly one nobody has coloured yet */
  const open = new Set<number>();
  for (const [k, ref] of refs.entries()) {
    if (out.every(({ sure }) => sure >= CLEAR)) break;
    const trust = AGE ** k;
    const { rows, swallowed, within } = matchMoved(ref.map, to);
    if (!k) for (const [j, i] of swallowed) if (ref.colors[j]) leaks.push([i, ref.colors[j]]);
    rows.forEach((row, i) => {
      if (out[i].sure >= CLEAR) return;
      if (!k && row[0] && row[0][1] > 0.5 && ref.colors[row[0][0]] === null) open.add(i);
      const says = new Map<string | number, number>();
      for (const [j, share, cost] of row) {
        const color = ref.colors[j];
        if (color === null) continue; // a frame that does not know this area itself has no say about it
        says.set(color, (says.get(color) ?? 0) + (share * trust) / (1 + Math.exp((cost - FIT) * STEEP)));
      }
      // Several areas of one colour that have become one: none of them looks like it, together they are it.
      // Only from the nearest frame: over a larger movement other things lie in this place
      const t = to.regions[i];
      const parts = (k ? [] : within[i]).filter(([j]) => ref.colors[j] !== null &&
        (!exterior(t) || exterior(ref.map.regions[j])));
      const joined = new Map<string | number, [number, number]>();
      for (const [j, share] of parts) { const was = joined.get(ref.colors[j]!) ?? [0, 0]; joined.set(ref.colors[j]!, [was[0] + share, was[1] + 1]); }
      const [most, next] = [...joined].sort((x, y) => y[1][0] - x[1][0]);
      if (most && most[1][1] > 1 && most[1][0] >= JOINED && (next?.[1][0] ?? 0) <= STRANGE) {
        const own = says.get(most[0]) ?? 0;
        says.clear();
        says.set(most[0], Math.max(own, 0.9 * trust));
      } else if (!k) {
        const lost = swallowed.some(([j, target]) => target === i && ref.colors[j] && unsafeTransfer(ref.map.regions[j], t));
        const suspect = within[i].some(([j]) => ref.colors[j] && unsafeTransfer(ref.map.regions[j], t)) ||
          (!row.length && ref.map.regions.some((s, j) => ref.colors[j] && unsafeTransfer(s, t) &&
            s.cx >= t.box[0] && s.cx <= t.box[2] && s.cy >= t.box[1] && s.cy <= t.box[3]));
        if (lost || (suspect && (!row.length || row[0][1] < 0.5 || ref.colors[row[0][0]] === null)) ||
            (next && next[1][0] >= HALF)) braked.add(i);
      }
      for (const [color, v] of says) doubt[i].set(color, (doubt[i].get(color) ?? 1) * (1 - Math.min(0.99, v)));
      const list = [...doubt[i]].map(([color, d]) => [color, 1 - d] as const).sort((x, y) => y[1] - x[1]);
      if (list.length) out[i] = { color: list[0][0], sure: list[0][1] - (list[1]?.[1] ?? 0) };
    });
  }
  // A moving strand may cut a previously continuous patch in two. A colour
  // can survive that split if both the overlap and a matched neighbour agree.
  // With several references keep their temporal vote instead of overriding it.
  const tiny = smallArea(to.width, to.height);
  const prior=refs[0];
  if(prior && refs.length===1 && prior.map.smallW===to.smallW && prior.map.smallH===to.smallH){
    const votes=out.map(()=>new Map<string|number,number>()),total=new Uint32Array(out.length);
    for(let p=0;p<to.small.length;p++){
      const i=to.small[p]-1,j=prior.map.small[p]-1;
      if(i<0 || out[i].sure>=SURE_ENOUGH || braked.has(i))continue;
      total[i]++;
      if(j<0 || exterior(prior.map.regions[j]))continue;
      const c=prior.colors[j];
      if(!c)continue;
      votes[i].set(c,(votes[i].get(c)??0)+1);
    }
    const locked=out.map(g=>g.sure>=.8?g.color:null);
    for(const [i,r] of to.regions.entries()){
      // A newly enclosed sliver needs its coloured-line neighbour, not
      // the overlap of the larger region it used to belong to.
      if (r.area < tiny || total[i] < 12 || exterior(r) || open.has(i) || braked.has(i)) continue;
      for(const [color,n] of votes[i]){
        if(n<.84*total[i]||out[i].color && out[i].color!==color)continue;
        const shared=r.near.reduce((sum,[id,len])=>sum+(locked[id-1]===color?len:0),0);
        if(shared>=Math.sqrt(r.area)*.25)out[i]={color,sure:.7};
      }
    }
  }
  // The rest of the picture says nothing about those: small ones, never asked about, get no far-fetched colour
  for (const i of open) if (out[i].sure < FAR_FETCHED && to.regions[i].area < tiny) out[i] = { color: null, sure: 0 };
  // Something with another colour has run into this area: ask, the line art probably has a gap there
  for (const [i, color] of leaks) if (out[i].color !== color) out[i] = { ...out[i], sure: Math.min(out[i].sure, SURE_ENOUGH - 0.01) };
  to.regions.forEach((t, i) => {
    if (exterior(t) && out[i].sure < SURE_ENOUGH) braked.add(i);
  });
  for (const i of braked) out[i] = { color: null, sure: 0, braked: true };
  return out;
}
/** Certain enough that older frames are not asked */
const CLEAR = 0.93;
/** A fit this bad counts half; most right pairs are under 2, most wrong ones over 3 */
const FIT = 2.2, STEEP = 2.5;
/** Under this a colour is only what is left over from other areas */
const FAR_FETCHED = 0.1;
/** Each older frame counts a little less */
const AGE = 0.9;

/** Below this an area is not filled but shown for the painter to decide */
export const SURE_ENOUGH = 0.55;

/** Areas up to this size are not worth a question: unsure ones take the likeliest colour, or the one around them */
export const smallArea = (width: number, height: number) => Math.round((width * height) / 18000);
/** Earlier frames to compare with, nearest first; the first frame of the run is always among them */
export const REFERENCE_STEPS = [1, 2, 4] as const;
