import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectVectorStrokes,
  fitPointsToBezier,
  isVectorCorner,
  sampleVectorStroke,
  simplifyVectorStroke,
  vectorSimplifyTolerance,
  type VectorAnchor,
  type VectorStroke,
} from '@atelier/shared';
import {
  DEFAULT_VECTOR_CLEANUP,
  VECTOR_CLEANUP_KEY,
  cleanVectorCleanup,
  getVectorCleanup,
  newVectorStrokeId,
  setVectorCleanup,
  subscribeVectorCleanup,
} from '../src/engine/vectorEditing.ts';
import { getHelpTopics } from '../src/components/help/helpContent.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

let seed = 11;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const strokeOf = (id: string, anchors: VectorAnchor[], extra: Partial<VectorStroke> = {}): VectorStroke => ({
  id, layerId: 'L', color: '#112233', opacity: 1, baseWidth: anchors[0]?.width ?? 4, anchors,
  bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, createdAt: 0, ...extra,
});

/** A hand-drawn line: the path the app's pen records (jitter, pressure), fitted like a new stroke */
function drawn(kind: 'wave' | 'spiral' | 'hair' | 'zigzag', width: number): VectorStroke {
  const pts: Array<{ x: number; y: number; pressure: number }> = [];
  const n = 320;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    let x = 0;
    let y = 0;
    if (kind === 'wave') { x = 100 + t * 600; y = 300 + Math.sin(t * Math.PI * 3) * 80; }
    if (kind === 'spiral') { const a = t * Math.PI * 5; const r = 30 + 140 * t; x = 400 + Math.cos(a) * r; y = 300 + Math.sin(a) * r; }
    if (kind === 'hair') { x = 200 + t * 300 + Math.sin(t * 9) * 20; y = 100 + t * 400; }
    if (kind === 'zigzag') { const seg = Math.floor(t * 6); const f = t * 6 - seg; x = 100 + t * 600; y = 300 + (seg % 2 ? 1 - f : f) * 120; }
    pts.push({ x: x + (rand() - 0.5) * 0.8, y: y + (rand() - 0.5) * 0.8, pressure: 0.35 + 0.55 * Math.sin(Math.PI * t) });
  }
  return strokeOf(kind, fitPointsToBezier(pts, width), { baseWidth: width });
}

const segDist = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  const t = l > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};
const oneWay = (from: VectorStroke, to: VectorStroke) => {
  const pa = sampleVectorStroke(from, 24);
  const pb = sampleVectorStroke(to, 48);
  let worst = 0;
  for (const p of pa) {
    let best = Infinity;
    for (let i = 0; i < pb.length - 1; i++) best = Math.min(best, segDist(p, pb[i], pb[i + 1]));
    worst = Math.max(worst, best);
  }
  return worst;
};
const hausdorff = (a: VectorStroke, b: VectorStroke) => Math.max(oneWay(a, b), oneWay(b, a));

test('simplify: smooth hand-drawn lines lose ≥ 40% of their anchors and stay within the tolerance', () => {
  const report: string[] = [];
  for (const width of [3, 8, 16]) {
    for (const kind of ['wave', 'spiral', 'hair'] as const) {
      const s = drawn(kind, width);
      const tol = vectorSimplifyTolerance(width, 'medium');
      const t0 = performance.now();
      const out = simplifyVectorStroke(s, { tolerance: tol });
      let ms = performance.now() - t0;
      // The best of a few runs: how fast it is, not how busy this computer happens to be
      for (let run = 0; run < 3 && ms >= 60; run++) {
        const t1 = performance.now();
        simplifyVectorStroke(s, { tolerance: tol });
        ms = Math.min(ms, performance.now() - t1);
      }
      const reduction = 1 - out.anchors.length / s.anchors.length;
      const dev = hausdorff(s, out);
      report.push(`${kind}/${width}: ${s.anchors.length}→${out.anchors.length} ${(reduction * 100).toFixed(0)}% dev ${dev.toFixed(2)}/${tol.toFixed(2)} ${ms.toFixed(1)}ms`);
      assert.ok(reduction >= 0.4, `${kind} w${width}: ${(reduction * 100).toFixed(0)}% fewer anchors`);
      assert.ok(dev <= tol * 1.05, `${kind} w${width}: moved ${dev.toFixed(2)} px (tolerance ${tol.toFixed(2)})`);
      assert.ok(ms < 60, `${kind} w${width}: ${ms.toFixed(1)} ms`);
      // Ends never move
      assert.deepEqual([out.anchors[0].x, out.anchors[0].y], [s.anchors[0].x, s.anchors[0].y]);
      const l0 = s.anchors[s.anchors.length - 1];
      const l1 = out.anchors[out.anchors.length - 1];
      assert.deepEqual([l1.x, l1.y], [l0.x, l0.y]);
      assert.equal(out.id, s.id, 'same stroke id (the caller picks a new one)');
    }
  }
  console.log(`  simplify (medium): ${report.join(' | ')}`);
  // Strength: high removes at least as much as low
  const w = drawn('wave', 8);
  const low = simplifyVectorStroke(w, { tolerance: vectorSimplifyTolerance(8, 'low') });
  const high = simplifyVectorStroke(w, { tolerance: vectorSimplifyTolerance(8, 'high') });
  assert.ok(high.anchors.length <= low.anchors.length);
  assert.ok(vectorSimplifyTolerance(8, 'low') < vectorSimplifyTolerance(8, 'medium') && vectorSimplifyTolerance(8, 'medium') < vectorSimplifyTolerance(8, 'high'));
});

test('simplify keeps corners (curvature) and pressure swells', () => {
  // A zigzag: every peak is a corner and survives
  const zig = drawn('zigzag', 4);
  const out = simplifyVectorStroke(zig, { tolerance: vectorSimplifyTolerance(4, 'high') });
  for (let k = 1; k < 6; k++) {
    const peak = { x: 100 + (k / 6) * 600, y: k % 2 ? 420 : 300 };
    // The anchor the pen left at the tip (the nearest one) is a corner: it stays exactly where it was
    const tip = zig.anchors.reduce((best, a) => (Math.hypot(a.x - peak.x, a.y - peak.y) < Math.hypot(best.x - peak.x, best.y - peak.y) ? a : best));
    assert.ok(Math.hypot(tip.x - peak.x, tip.y - peak.y) < 6, `the drawn line has an anchor at peak ${k}`);
    assert.ok(out.anchors.some((a) => a.x === tip.x && a.y === tip.y), `peak ${k} keeps its anchor`);
  }
  assert.ok(hausdorff(zig, out) <= vectorSimplifyTolerance(4, 'high') * 1.05);
  // A straight line with one pressure swell in the middle: the swell keeps its anchor
  const anchors: VectorAnchor[] = [];
  for (let i = 0; i <= 20; i++) {
    const x = i * 20;
    const p = i === 10 ? 1 : 0.3;
    anchors.push({ x, y: 50, cp1x: i ? x - 6 : undefined, cp1y: i ? 50 : undefined, cp2x: i < 20 ? x + 6 : undefined, cp2y: i < 20 ? 50 : undefined, pressure: p, width: 10 * p });
  }
  const swell = simplifyVectorStroke(strokeOf('swell', anchors), { tolerance: 2 });
  assert.ok(swell.anchors.some((a) => a.x === 200 && a.width === 10), 'the pressure peak is kept');
  assert.ok(swell.anchors.length < anchors.length / 2, `the flat parts thin out (${swell.anchors.length})`);
  for (const a of swell.anchors) assert.ok(a.width === 3 || a.width === 10, 'widths are never invented');
  // Corner detection
  assert.equal(isVectorCorner(anchors, 5), false, 'collinear handles: smooth');
  const bent = anchors.map((a) => ({ ...a }));
  bent[5] = { ...bent[5], cp2x: bent[5].x, cp2y: bent[5].y + 6 };
  assert.equal(isVectorCorner(bent, 5), true, 'a 90° turn: corner');
  // Nothing to do
  const two = strokeOf('two', anchors.slice(0, 2));
  assert.equal(simplifyVectorStroke(two, { tolerance: 5 }), two);
  const closed = simplifyVectorStroke({ ...drawn('spiral', 4), closed: true }, { tolerance: 1 });
  assert.equal(closed.closed, true);
});

const line = (id: string, from: [number, number], to: [number, number], color = '#112233'): VectorStroke => {
  const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 10];
  const pts = [from, mid, to].map(([x, y]) => ({ x, y, pressure: 0.5, width: 4 }));
  return strokeOf(id, pts as VectorAnchor[], { color });
};

test('connect: ends within the distance join (nearest first), mismatched or far ends do not', () => {
  const a = line('a', [0, 0], [100, 0]);
  const b = line('b', [104, 3], [200, 0]); // a's end ≈ b's start (5 px)
  const c = line('c', [400, 0], [300, 0]); // far away
  const d = line('d', [100, 6], [100, 80], '#ff0000'); // close, other colour
  let n = 0;
  const res = connectVectorStrokes([a, b, c, d], { tolerance: 8, newId: () => `joined${n++}` });
  assert.equal(res.joins, 1);
  assert.deepEqual(res.removedIds.sort(), ['a', 'b']);
  assert.equal(res.added.length, 1);
  const j = res.added[0];
  assert.equal(j.anchors.length, a.anchors.length + b.anchors.length - 1, 'one shared anchor at the joint');
  const joint = j.anchors[a.anchors.length - 1];
  assert.deepEqual([joint.x, joint.y], [102, 1.5], 'they meet halfway');
  assert.equal(res.strokes.length, 3);
  assert.ok(res.strokes.includes(c) && res.strokes.includes(d), 'the others are untouched');
  // Facing the wrong way: b is reversed (its handles swap)
  const bRev = line('bRev', [200, 0], [103, 0]);
  const rev = connectVectorStrokes([a, bRev], { tolerance: 8 });
  assert.equal(rev.joins, 1);
  const r = rev.added[0];
  assert.deepEqual([r.anchors[0].x, r.anchors[r.anchors.length - 1].x], [0, 200]);
  // A chain of three becomes one line
  const chain = connectVectorStrokes([line('1', [0, 0], [50, 0]), line('2', [52, 0], [100, 0]), line('3', [101, 1], [150, 0])], { tolerance: 4 });
  assert.equal(chain.joins, 2);
  assert.equal(chain.strokes.length, 1);
  // Out of reach
  assert.equal(connectVectorStrokes([a, line('far', [130, 0], [200, 0])], { tolerance: 8 }).joins, 0);
});

test('connect: a line whose own ends meet closes; auto-connect only joins the new line', () => {
  const loop = strokeOf('loop', [
    { x: 0, y: 0, pressure: 0.5, width: 4 },
    { x: 100, y: 0, pressure: 0.5, width: 4 },
    { x: 100, y: 100, pressure: 0.5, width: 4 },
    { x: 3, y: 4, pressure: 0.5, width: 4 },
  ]);
  const res = connectVectorStrokes([loop], { tolerance: 6 });
  assert.equal(res.closed, 1);
  const c = res.added[0];
  assert.equal(c.closed, true);
  assert.deepEqual([c.anchors[0].x, c.anchors[0].y], [c.anchors[3].x, c.anchors[3].y], 'the last anchor lands on the first');
  assert.equal(connectVectorStrokes([loop], { tolerance: 6, closeLoops: false }).closed, 0);
  // Two old lines touching and one new line: only joins with the new line happen
  const old1 = line('old1', [0, 0], [100, 0]);
  const old2 = line('old2', [102, 0], [200, 0]);
  const fresh = line('new', [300, 0], [203, 2]);
  const auto = connectVectorStrokes([old1, old2, fresh], { tolerance: 8, onlyIds: new Set(['new']) });
  assert.equal(auto.joins, 1);
  assert.deepEqual(auto.removedIds.sort(), ['new', 'old2']);
  assert.ok(auto.strokes.includes(old1), 'the two old lines were not joined to each other');
});

test('cleanup settings: stored per device, cleaned, ids in the app format', () => {
  const prev = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    assert.deepEqual(cleanVectorCleanup(null), DEFAULT_VECTOR_CLEANUP);
    assert.deepEqual(cleanVectorCleanup({ strength: 'huge', autoConnect: 1, connectTolerance: 999 }), { strength: 'medium', autoConnect: true, connectTolerance: 40, pressure: true, points: 'normal' });
    let calls = 0;
    const off = subscribeVectorCleanup(() => calls++);
    const next = setVectorCleanup({ autoConnect: true, connectTolerance: 12, strength: 'high' });
    off();
    assert.equal(calls, 1);
    assert.deepEqual(next, { strength: 'high', autoConnect: true, connectTolerance: 12, pressure: true, points: 'normal' });
    assert.equal(getVectorCleanup(), next, 'same object until it changes (useSyncExternalStore)');
    assert.deepEqual(JSON.parse(store.get(VECTOR_CLEANUP_KEY)!), next);
    assert.match(newVectorStrokeId(), /^vec_\d+_[a-z0-9]{1,5}$/);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = prev;
  }
});

test('four languages: vector cleanup strings and help topic', () => {
  for (const t of [zhTW, zhCN, enUS, jaJP]) {
    const v = t.animPro.vector;
    for (const s of [v.simplify, v.simplifyTooltip, v.strength, v.low, v.medium, v.high, v.connect, v.connectTooltip, v.tolerance, v.autoConnect, v.autoConnectTooltip, v.pressure, v.pressureTooltip, v.points, v.pointsTooltip, v.pointsFew, v.pointsNormal, v.pointsMany, v.addPoint, v.addPointTooltip, v.splitHandles, v.splitHandlesTooltip, v.evenWidth, v.evenWidthTooltip, v.nothingToSimplify, v.nothingToConnect, v.noLines]) {
      assert.ok(s.trim());
    }
    for (const k of ['{lines}', '{before}', '{after}', '{percent}']) assert.ok(v.simplified.includes(k));
    assert.ok(v.connected.includes('{joins}') && v.connected.includes('{closed}'));
    const topic = getHelpTopics(t).find((x) => x.id === 'vector-simplify-connect');
    assert.ok(topic);
    assert.equal(topic!.category, 'vector');
    assert.equal(topic!.steps?.length, 6);
  }
});
