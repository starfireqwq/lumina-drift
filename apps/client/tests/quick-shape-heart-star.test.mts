import test from 'node:test';
import assert from 'node:assert/strict';
import { recognizeQuickShape, type QuickShapeCandidate } from '../src/engine/quickShape.ts';

type P = { x: number; y: number };
const TAU = Math.PI * 2;
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

/** Hand wobble: a few slow waves plus fine jitter, and a start / end that do not quite meet */
function byHand(path: P[], size: number, seed: number, amount = 0.02, start = 0): P[] {
  const r = rng(seed);
  const waves = Array.from({ length: 5 }, (_, i) => ({ f: i + 1, a: (r() - 0.5) * 2 * amount * size / (1 + i * 0.4), b: (r() - 0.5) * 2 * amount * size / (1 + i * 0.4), p: r() * TAU, q: r() * TAU }));
  const tilt = (r() - 0.5) * 0.3;
  const stretch = 1 + (r() - 0.5) * 0.3;
  const n = path.length;
  const drawn = Array.from({ length: n + Math.round((r() - 0.6) * n * 0.05) }, (_, i) => path[(i + Math.floor(start * n)) % n]);
  return drawn.map((p, i) => {
    const t = i / n;
    let x = p.x * stretch; let y = p.y;
    for (const w of waves) { x += w.a * Math.sin(w.f * TAU * t * 0.83 + w.p); y += w.b * Math.sin(w.f * TAU * t * 0.83 + w.q); }
    x += (r() - 0.5) * size * 0.004; y += (r() - 0.5) * size * 0.004;
    return { x: 500 + x * Math.cos(tilt) - y * Math.sin(tilt), y: 500 + x * Math.sin(tilt) + y * Math.cos(tilt), pressure: 0.6 };
  });
}
const alongCorners = (corners: P[], n = 240) => {
  const ring = [...corners, corners[0]];
  const len = ring.slice(1).map((p, i) => Math.hypot(p.x - ring[i].x, p.y - ring[i].y));
  const total = len.reduce((a, b) => a + b, 0);
  return Array.from({ length: n }, (_, i) => {
    let d = i / n * total; let k = 0;
    while (d > len[k]) d -= len[k++];
    const u = d / len[k];
    return { x: ring[k].x + (ring[k + 1].x - ring[k].x) * u, y: ring[k].y + (ring[k + 1].y - ring[k].y) * u };
  });
};
const bezier = (a: P, b: P, c: P, d: P, n = 60) => Array.from({ length: n }, (_, i) => {
  const t = i / n; const s = 1 - t;
  return { x: s ** 3 * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t ** 3 * d.x, y: s ** 3 * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t ** 3 * d.y };
});
/** Hearts people draw: two round lobes, a cleft of varying depth, sides that run straight or bulge to the tip */
const heart = (size: number, cleft: number, bulge: number) => {
  const top = { x: 0, y: -0.5 * size + cleft * size };
  const tip = { x: 0, y: 0.55 * size };
  const right = { x: 0.55 * size, y: -0.18 * size };
  const left = { x: -0.55 * size, y: -0.18 * size };
  return [
    ...bezier(top, { x: 0.08 * size, y: -0.62 * size }, { x: 0.55 * size, y: -0.68 * size }, right),
    ...bezier(right, { x: 0.55 * size, y: (0.08 + bulge) * size }, { x: 0.16 * size, y: 0.36 * size }, tip),
    ...bezier(tip, { x: -0.16 * size, y: 0.36 * size }, { x: -0.55 * size, y: (0.08 + bulge) * size }, left),
    ...bezier(left, { x: -0.55 * size, y: -0.68 * size }, { x: -0.08 * size, y: -0.62 * size }, top),
  ];
};
const starOutline = (size: number, inner: number) => alongCorners(Array.from({ length: 10 }, (_, i) => {
  const r = (i % 2 ? inner : 1) * size / 2; const a = -Math.PI / 2 + i * TAU / 10;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}));
/** The five-stroke star drawn without lifting the pen */
const pentagram = (size: number) => alongCorners(Array.from({ length: 5 }, (_, i) => {
  const a = Math.PI / 2 + Math.PI / 5 + i * 2 * TAU / 5;
  return { x: size / 2 * Math.cos(a), y: size / 2 * Math.sin(a) };
}));

const ROUNDS = 60;
function rate(make: (seed: number) => P[], want: QuickShapeCandidate['kind']) {
  const got: Record<string, number> = {};
  for (let s = 1; s <= ROUNDS; s++) {
    const kind = recognizeQuickShape(make(s * 7919))?.kind ?? 'none';
    got[kind] = (got[kind] ?? 0) + 1;
  }
  return { share: (got[want] ?? 0) / ROUNDS, got: JSON.stringify(got) };
}
const size = (s: number) => 120 + (s % 5) * 90;

test('hand-drawn hearts snap to a heart', () => {
  const r = rate((s) => byHand(heart(size(s), 0.1 + (s % 4) * 0.05, (s % 3) * 0.05), size(s), s, 0.02, (s % 4) / 4), 'heart');
  assert.ok(r.share >= 0.9, r.got);
});
test('hand-drawn star outlines snap to a star', () => {
  const r = rate((s) => byHand(starOutline(size(s), 0.38 + (s % 4) * 0.05), size(s), s, 0.02, (s % 10) / 10), 'star');
  assert.ok(r.share >= 0.9, r.got);
});
test('a five-line star drawn in one go snaps to a star', () => {
  const r = rate((s) => byHand(pentagram(size(s)), size(s), s), 'star');
  assert.ok(r.share >= 0.9, r.got);
});
test('other closed shapes stay what they are', () => {
  const ring = (rx: number, ry: number) => Array.from({ length: 240 }, (_, i) => ({ x: rx * Math.cos(i / 240 * TAU), y: ry * Math.sin(i / 240 * TAU) }));
  const poly = (n: number, r: number) => alongCorners(Array.from({ length: n }, (_, i) => ({ x: r * Math.cos(i / n * TAU - Math.PI / 2), y: r * Math.sin(i / n * TAU - Math.PI / 2) })));
  const shapes: Array<[string, P[]]> = [
    ['circle', ring(100, 100)], ['ellipse', ring(130, 70)], ['triangle', poly(3, 120)], ['pentagon', poly(5, 120)], ['hexagon', poly(6, 120)],
    ['rectangle', alongCorners([{ x: -120, y: -60 }, { x: 120, y: -60 }, { x: 120, y: 60 }, { x: -120, y: 60 }])],
    ['chevron', alongCorners([{ x: 0, y: -40 }, { x: 120, y: -110 }, { x: 0, y: 110 }, { x: -120, y: -110 }])],
    ['bean', ring(120, 80).map((p) => ({ x: p.x, y: p.y + (p.y < 0 ? 30 * Math.exp(-((p.x / 40) ** 2)) : 0) }))],
  ];
  for (const [name, path] of shapes) {
    const r = rate((s) => byHand(path, 240, s, 0.015, (s % 6) / 6), 'heart');
    const star = rate((s) => byHand(path, 240, s, 0.015, (s % 6) / 6), 'star');
    assert.ok(r.share <= 0.03 && star.share <= 0.03, `${name}: ${r.got}`);
  }
});
