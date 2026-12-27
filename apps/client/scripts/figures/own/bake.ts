/**
 * Turns the pieces of a model into the app's model file: thins the net, lays the surface out flat (sides you
 * can recognise, so painting on the flat map makes sense) and draws its picture point by point.
 */
// @ts-ignore only needed to run this script
import { MeshoptSimplifier } from 'meshoptimizer';
import { encode, type Raw } from '../convert';
import { slope, type Field, type P3, type Piece } from './shape';

/** A net with fewer triangles; normals come from the shape itself */
export async function thin(f: Field, m: { pos: number[]; tri: number[] }, tris: number, error = 0.004): Promise<Pick<Piece, 'pos' | 'nor' | 'tri'>> {
  await MeshoptSimplifier.ready;
  MeshoptSimplifier.useExperimentalFeatures = true; // older releases ask for this
  const nor: number[] = [];
  for (let i = 0; i < m.pos.length; i += 3) nor.push(...slope(f, m.pos[i], m.pos[i + 1], m.pos[i + 2]));
  let tri: ArrayLike<number> = m.tri;
  if (m.tri.length / 3 > tris) {
    tri = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(m.tri), new Float32Array(m.pos), 3, new Float32Array(nor), 3, [0.35, 0.35, 0.35], null, tris * 3, error)[0];
  }
  const map = new Map<number, number>(), out = { pos: [] as number[], nor: [] as number[], tri: [] as number[] };
  for (let i = 0; i < tri.length; i++) {
    let to = map.get(tri[i]);
    if (to === undefined) { to = map.size; map.set(tri[i], to); for (let k = 0; k < 3; k++) { out.pos.push(m.pos[tri[i] * 3 + k]); out.nor.push(nor[tri[i] * 3 + k]); } }
    out.tri.push(to);
  }
  return out;
}

interface Island { piece: number; tris: number[]; at: Map<number, [number, number]>; w: number; h: number; scale: number }

/** Islands for a piece without a layout: patches facing the same way, looked at straight on */
function cut(piece: Piece, index: number): Island[] {
  const { pos, tri } = piece, n = tri.length / 3, label = new Int8Array(n), area = new Float32Array(n), face: P3[] = [];
  const near: number[][] = Array.from({ length: n }, () => []), edge = new Map<string, number>();
  for (let t = 0; t < n; t++) {
    const [a, b, c] = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    const u = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]), w = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]);
    const g = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...g) || 1e-12;
    area[t] = l / 2; face.push(g.map((x) => x / l) as P3);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = p < q ? `${p},${q}` : `${q},${p}`, o = edge.get(k); if (o === undefined) edge.set(k, t); else { near[t].push(o); near[o].push(t); } }
  }
  const fit = (t: number, l: number) => face[t][l >> 1] * (l & 1 ? -1 : 1);
  const best = (t: number, extra: (l: number) => number) => { let b = 0, s = -9; for (let l = 0; l < 6; l++) { const v = fit(t, l) + extra(l) - (fit(t, l) < 0.25 ? 9 : 0); if (v > s) { s = v; b = l; } } return b; };
  // Sides (x) are favoured a little: they are what people paint on
  const lean = (l: number) => (l < 2 ? 0.08 : 0);
  for (let t = 0; t < n; t++) label[t] = best(t, lean);
  for (let r = 0; r < 24; r++) for (let t = 0; t < n; t++) label[t] = best(t, (l) => lean(l) + near[t].reduce((s, o) => s + (label[o] === l ? 0.22 : 0), 0));
  const flatten = (v: number, l: number): [number, number] => {
    const [x, y, z] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
    return [[-z, y], [z, y], [x, -z], [x, z], [x, y], [-x, y]][l] as [number, number];
  };
  const out: Island[] = [], done = new Uint8Array(n);
  const total = area.reduce((a, b) => a + b, 0);
  const grow = (seeds: number[], l: number, may: (t: number) => boolean) => {
    const tris: number[] = [], stack = [...seeds];
    while (stack.length) { const t = stack.pop()!; if (done[t] || !may(t)) continue; done[t] = 1; tris.push(t); stack.push(...near[t]); }
    return tris;
  };
  // Scraps join a neighbour that can still see them
  for (let r = 0; r < 4; r++) {
    done.fill(0);
    for (let t = 0; t < n; t++) {
      if (done[t]) continue;
      const l = label[t], tris = grow([t], l, (o) => label[o] === l);
      if (tris.reduce((s, o) => s + area[o], 0) > total * 0.004) continue;
      const votes = new Float32Array(6);
      for (const o of tris) for (const q of near[o]) if (label[q] !== l) votes[label[q]] += 1;
      const pick = [...votes.keys()].filter((k) => votes[k] && tris.every((o) => fit(o, k) > 0.12)).sort((a, b) => votes[b] - votes[a])[0];
      if (pick !== undefined) for (const o of tris) label[o] = pick;
    }
  }
  done.fill(0);
  for (let t = 0; t < n; t++) {
    if (done[t]) continue;
    const l = label[t];
    let todo = grow([t], l, (o) => label[o] === l);
    // Where a patch would lie over itself, the part on top becomes an island of its own
    while (todo.length) {
      const at = new Map<number, [number, number]>();
      for (const o of todo) for (let k = 0; k < 3; k++) at.set(tri[o * 3 + k], flatten(tri[o * 3 + k], l));
      const us = [...at.values()], u0 = Math.min(...us.map((p) => p[0])), v0 = Math.min(...us.map((p) => p[1]));
      const w = Math.max(...us.map((p) => p[0])) - u0, h = Math.max(...us.map((p) => p[1])) - v0, N = 220, k = N / Math.max(w, h, 1e-6);
      const taken = new Int32Array((N + 2) * (N + 2)).fill(-1), keep: number[] = [], rest: number[] = [];
      const order = [...todo].sort((a, b) => (l & 1 ? 1 : -1) * (pos[tri[a * 3] * 3 + (l >> 1)] - pos[tri[b * 3] * 3 + (l >> 1)]));
      for (const o of order) {
        const c = [0, 1, 2].map((q) => { const p = at.get(tri[o * 3 + q])!; return [(p[0] - u0) * k, (p[1] - v0) * k] as [number, number]; });
        let hits = 0, all = 0; const cells: number[] = [];
        inside(c, (x, y) => { all++; const i = y * (N + 2) + x; if (taken[i] >= 0) hits++; cells.push(i); }, -0.02);
        if (all && hits / all > 0.34) rest.push(o); else { keep.push(o); for (const i of cells) taken[i] = o; }
      }
      const moved = new Map<number, [number, number]>();
      for (const o of keep) for (let q = 0; q < 3; q++) { const v = tri[o * 3 + q], p = at.get(v)!; moved.set(v, [p[0] - u0, p[1] - v0]); }
      out.push({ piece: index, tris: keep, at: moved, w, h, scale: piece.detail ?? 1 });
      if (rest.length === todo.length) break;
      todo = rest;
    }
  }
  return out;
}

function given(piece: Piece, index: number): Island[] {
  const islands = new Map<number, number[]>();
  piece.island!.forEach((id, t) => islands.set(id, [...(islands.get(id) ?? []), t]));
  return [...islands.values()].map((tris) => {
    const at = new Map<number, [number, number]>();
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (const t of tris) for (let k = 0; k < 3; k++) { const v = piece.tri[t * 3 + k], u = piece.uv![v * 2], w = piece.uv![v * 2 + 1]; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, w); v1 = Math.max(v1, w); at.set(v, [u, w]); }
    for (const p of at.values()) { p[0] -= u0; p[1] -= v0; }
    return { piece: index, tris, at, w: u1 - u0, h: v1 - v0, scale: piece.detail ?? 1 };
  });
}

/** Visits the cells whose middle is in the triangle, grown by `pad` cells */
function inside(c: Array<[number, number]>, visit: (x: number, y: number, a: number, b: number, g: number) => void, pad = 0) {
  const [[x0, y0], [x1, y1], [x2, y2]] = c, det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(det) < 1e-9) return;
  const e = [Math.hypot(x2 - x1, y2 - y1), Math.hypot(x0 - x2, y0 - y2), Math.hypot(x1 - x0, y1 - y0)].map((l) => (-pad * l) / Math.abs(det));
  for (let y = Math.max(0, Math.floor(Math.min(y0, y1, y2) - pad)); y <= Math.max(y0, y1, y2) + pad; y++) for (let x = Math.max(0, Math.floor(Math.min(x0, x1, x2) - pad)); x <= Math.max(x0, x1, x2) + pad; x++) {
    const px = x + 0.5, py = y + 0.5;
    const b = ((px - x0) * (y2 - y0) - (x2 - x0) * (py - y0)) / det, g = ((x1 - x0) * (py - y0) - (px - x0) * (y1 - y0)) / det, a = 1 - b - g;
    if (a >= e[0] && b >= e[1] && g >= e[2]) visit(x, y, a, b, g);
  }
}

/** Fits the islands into one square; returns pixels per metre and each island's corner */
function pack(islands: Island[], pieces: Piece[], size: number) {
  const G = 4, N = size / G;
  const place = (density: number) => {
    const full = new Uint8Array(N * N), spot: Array<[number, number]> = [];
    const order = islands.map((_, i) => i).sort((a, b) => islands[b].h * islands[b].scale - islands[a].h * islands[a].scale);
    for (const i of order) {
      const s = islands[i], k = (density * s.scale) / G, mask = new Set<number>();
      const W = Math.ceil(s.w * k) + 2, H = Math.ceil(s.h * k) + 2;
      if (W > N || H > N) return null;
      for (const t of s.tris) inside([0, 1, 2].map((q) => { const p = s.at.get(pieces[s.piece].tri[t * 3 + q])!; return [p[0] * k + 1, p[1] * k + 1]; }), (x, y) => { if (x < W && y < H) mask.add(y * W + x); }, 1.3);
      const cells = [...mask].map((m) => [m % W, Math.floor(m / W)]);
      let found = false;
      for (let y = 0; y + H <= N && !found; y++) for (let x = 0; x + W <= N; x++) {
        if (cells.some(([cx, cy]) => full[(y + cy) * N + x + cx])) continue;
        for (const [cx, cy] of cells) full[(y + cy) * N + x + cx] = 1;
        spot[i] = [(x + 1) * G, (y + 1) * G]; found = true; break;
      }
      if (!found) return null;
    }
    return spot;
  };
  const sum = islands.reduce((s, i) => s + i.w * i.h * i.scale * i.scale, 0);
  let lo = 0, hi = (size / Math.sqrt(sum)) * 1.3, spot: Array<[number, number]> | null = null;
  for (let r = 0; r < 9; r++) { const mid = (lo + hi) / 2, got = place(mid); if (got) { spot = got; lo = mid; } else hi = mid; }
  return { density: lo, spot: spot! };
}

function atlas(sum: Float32Array, S: number, rounds: number, linear = false) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!, img = ctx.createImageData(S, S);
  const rgb = new Uint8ClampedArray(S * S * 3); let known = new Uint8Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const count = Math.abs(sum[i * 4 + 3]);
    if (!count) continue;
    known[i] = 1;
    for (let q = 0; q < 3; q++) {
      const value = sum[i * 4 + q] / count;
      rgb[i * 3 + q] = linear ? Math.round(value * 255) : value;
    }
  }
  // Colours run on past the edges of the islands, so nothing shows at the seams when it is seen from afar
  for (let r = 0; r < rounds; r++) {
    const next = known.slice();
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x; if (known[i]) continue;
      let c = 0, a = 0, b = 0, g = 0;
      for (const o of [x ? i - 1 : -1, x < S - 1 ? i + 1 : -1, y ? i - S : -1, y < S - 1 ? i + S : -1]) if (o >= 0 && known[o]) { c++; a += rgb[o * 3]; b += rgb[o * 3 + 1]; g += rgb[o * 3 + 2]; }
      if (c) { rgb[i * 3] = a / c; rgb[i * 3 + 1] = b / c; rgb[i * 3 + 2] = g / c; next[i] = 1; }
    }
    known = next;
  }
  for (let i = 0; i < S * S; i++) { for (let q = 0; q < 3; q++) img.data[i * 4 + q] = known[i] ? rgb[i * 3 + q] : linear ? 0 : 200; img.data[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export async function finish(pieces: Piece[], opts: { size: number; field?: Field; shade?: number; reach?: number; parts?: unknown[]; fade?: number; quality?: number }) {
  const islands = pieces.flatMap((p, i) => (p.uv ? given(p, i) : cut(p, i)));
  const { density, spot } = pack(islands, pieces, opts.size);
  const PS = Math.min(768, opts.size);
  const pbrSum = pieces.some(p => p.surface) ? new Float32Array(PS * PS * 4) : null;
  const S = opts.size, sum = new Float32Array(S * S * 4), hit = new Uint8Array(S * S);
  const raw: Raw = { pos: [], nor: [], uv: [], ji: [], jw: [], tri: [] };
  const boxes: Array<[number, number, number, number]> = [];
  islands.forEach((s, i) => {
    const piece = pieces[s.piece], k = density * s.scale, to = new Map<number, number>();
    let x0 = S, y0 = S, x1 = 0, y1 = 0;
    const px = (v: number): [number, number] => { const p = s.at.get(v)!; return [spot[i][0] + p[0] * k, S - (spot[i][1] + p[1] * k)]; };
    for (const v of s.at.keys()) {
      to.set(v, raw.pos.length / 3);
      const p = piece.pos.slice(v * 3, v * 3 + 3) as P3, [u, w] = px(v);
      raw.pos.push(...p); raw.nor.push(...piece.nor.slice(v * 3, v * 3 + 3)); raw.uv.push(u / S, w / S);
      const joints = (piece.weights?.(p) ?? [[0, 1]]).filter(([, q]) => q > 0.004).sort((a, b) => b[1] - a[1]).slice(0, 4), all = joints.reduce((a, [, q]) => a + q, 0);
      const q = joints.map(([, w2]) => Math.round((w2 / all) * 255)); q[0] += 255 - q.reduce((a, b) => a + b, 0);
      for (let c = 0; c < 4; c++) { raw.ji.push(joints[c]?.[0] ?? 0); raw.jw.push(q[c] ?? 0); }
    }
    for (const t of s.tris) {
      const vs = [0, 1, 2].map((q) => piece.tri[t * 3 + q]);
      raw.tri.push(...vs.map((v) => to.get(v)!));
      const corner = vs.map(px);
      for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
        inside(corner.map(([x, y]) => [x + dx, y + dy]), (x, y, a, b, g) => {
          if (x < 0 || y < 0 || x >= S || y >= S) return;
          const o = y * S + x, on = a >= -1e-3 && b >= -1e-3 && g >= -1e-3;
          if (!on && hit[o] === 1) return;
          if (on && hit[o] !== 1) { sum.fill(0, o * 4, o * 4 + 4); hit[o] = 1; } else if (!on) { if (hit[o]) return; hit[o] = 2; }
          const at = [0, 1, 2].map((q) => piece.pos[vs[0] * 3 + q] * a + piece.pos[vs[1] * 3 + q] * b + piece.pos[vs[2] * 3 + q] * g) as P3;
          let n = [0, 1, 2].map((q) => piece.nor[vs[0] * 3 + q] * a + piece.nor[vs[1] * 3 + q] * b + piece.nor[vs[2] * 3 + q] * g) as P3;
          const l = Math.hypot(...n) || 1; n = [n[0] / l, n[1] / l, n[2] / l];
          const c = piece.colour(at, n);
          if (pbrSum) {
            const j = (Math.floor(y * PS / S) * PS + Math.floor(x * PS / S)) * 4;
            // Negative count marks edge padding. Actual coverage replaces it.
            if (on || !pbrSum[j + 3]) {
              if (pbrSum[j + 3] < 0) pbrSum.fill(0, j, j + 4);
              const [roughness, metalness, emissive] = piece.surface?.(at, n) ?? [.68, .04, 0];
              pbrSum[j] += emissive;
              pbrSum[j + 1] += roughness;
              pbrSum[j + 2] += metalness;
              pbrSum[j + 3] += on ? 1 : -1;
            }
          }
          let dark = 1;
          if (opts.field && opts.shade) {
            const R = opts.reach ?? 0.05; let o2 = 0;
            for (const h of [0.2, 0.5, 1]) o2 += Math.max(0, 1 - opts.field(at[0] + n[0] * h * R, at[1] + n[1] * h * R, at[2] + n[2] * h * R) / (h * R)) / 3;
            dark = 1 - opts.shade * Math.min(1, o2);
          }
          for (let q = 0; q < 3; q++) sum[o * 4 + q] += c[q] * dark;
          sum[o * 4 + 3]++;
          if (c[3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        }, 1);
      }
    }
    if (x1 > x0) boxes.push([x0, y0, x1 - x0 + 1, y1 - y0 + 1]);
  });
  const canvas = atlas(sum, S, 24);
  const pbrCanvas = pbrSum ? atlas(pbrSum, PS, 16, true) : null;
  const out = await encode(raw, canvas, opts.quality ?? 0.86, { fade: opts.fade ?? 0.9, details: boxes, soft: true, ...(opts.parts ? { parts: opts.parts } : {}) }, pbrCanvas);
  const reach = [0, 1, 2].map((k) => { let a = Infinity, b = -Infinity; for (let i = k; i < raw.pos.length; i += 3) { a = Math.min(a, raw.pos[i]); b = Math.max(b, raw.pos[i]); } return [+a.toFixed(3), +b.toFixed(3)]; });
  return { out, map: canvas.toDataURL('image/png'), info: { tris: raw.tri.length / 3, n: raw.pos.length / 3, islands: islands.length, used: +(hit.reduce((a, b) => a + (b === 1 ? 1 : 0), 0) / (S * S)).toFixed(2), mmPerPixel: +(1000 / density).toFixed(2), bytes: out.length, reach } };
}
