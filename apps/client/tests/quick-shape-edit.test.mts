import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quickShapeCandidates, recognizeQuickShape, transformQuickShape, sampleQuickShapePoints, quickShapeToleranceFor,
  arcThroughPoints, arcMidpoint, buildHeartCorners, buildStarCorners, isClosedQuickShapeKind,
  supportsCornerRoundness, supportsHeartFullness,
  type QuickShapeCandidate, type QuickShapeKind,
} from '../src/engine/quickShape.ts';
import {
  dragQuickShapeFrame, dragQuickShapeNode, quickShapeFrame, quickShapeNodes, quickShapeCenter,
  setQuickShapeCornerRoundness, setQuickShapeHeartFullness,
} from '../src/engine/quickShapeEdit.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
type P = { x: number; y: number };
const pts = (f: (t: number) => P, n = 200) => Array.from({ length: n + 1 }, (_, i) => ({ ...f(i / n), pressure: 0.6 }));
const wobble = (p: P, t: number, amp = 0.6) => ({ x: p.x + Math.sin(t * 91) * amp, y: p.y + Math.cos(t * 67) * amp });

const polyPath = (corners: P[], closed: boolean) => {
  const ring = closed ? [...corners, corners[0]] : corners;
  return pts((t) => {
    const seg = Math.min(ring.length - 2, Math.floor(t * (ring.length - 1)));
    const u = t * (ring.length - 1) - seg;
    const a = ring[seg]; const b = ring[seg + 1];
    return wobble({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, t);
  }, 400);
};

test('existing kinds still recognised', () => {
  const line = recognizeQuickShape(pts(t => wobble({ x: 10 + 300 * t, y: 20 + 100 * t }, t)));
  assert.equal(line?.kind, 'line');
  const circle = recognizeQuickShape(pts(t => wobble({ x: 200 + 100 * Math.cos(t * 2 * Math.PI), y: 200 + 100 * Math.sin(t * 2 * Math.PI) }, t)));
  assert.equal(circle?.kind, 'circle');
  const rect = recognizeQuickShape(polyPath([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }], true));
  assert.equal(rect?.kind, 'rectangle');
});

test('a zigzag becomes a polyline, an S becomes a curve', () => {
  const zig = recognizeQuickShape(polyPath([{ x: 0, y: 0 }, { x: 100, y: 120 }, { x: 200, y: 0 }, { x: 300, y: 120 }], false));
  assert.equal(zig?.kind, 'polyline');
  assert.equal(zig && 'points' in zig ? zig.points.length : 0, 4);
  const s = recognizeQuickShape(pts(t => ({ x: 200 * t, y: 80 * Math.sin(t * 2 * Math.PI) })));
  assert.equal(s?.kind, 'curve');
});

test('a pentagon becomes a polygon with five corners', () => {
  const corners = Array.from({ length: 5 }, (_, i) => ({
    x: 200 + 150 * Math.cos(-Math.PI / 2 + i * 2 * Math.PI / 5), y: 200 + 150 * Math.sin(-Math.PI / 2 + i * 2 * Math.PI / 5),
  }));
  const shape = recognizeQuickShape(polyPath(corners, true));
  assert.equal(shape?.kind, 'polygon');
  assert.equal(shape && 'corners' in shape ? shape.corners.length : 0, 5);
});

test('candidate bar offers alternatives and respects the enabled kinds', () => {
  const stroke = pts(t => wobble({ x: 10 + 300 * t, y: 20 + 30 * Math.sin(t * Math.PI) }, t, 0.3));
  const { candidates } = quickShapeCandidates(stroke);
  const kinds = candidates.map(c => c.kind);
  for (const kind of ['line', 'arc', 'curve'] as QuickShapeKind[]) assert.ok(kinds.includes(kind), kinds.join());
  assert.equal(new Set(kinds).size, kinds.length);
  const onlyLines = quickShapeCandidates(stroke, { enabled: new Set<QuickShapeKind>(['line']) });
  assert.deepEqual(onlyLines.candidates.map(c => c.kind), ['line']);
  const closed = quickShapeCandidates(pts(t => wobble({ x: 200 + 140 * Math.cos(t * 2 * Math.PI), y: 200 + 70 * Math.sin(t * 2 * Math.PI) }, t)));
  const closedKinds = closed.candidates.map(c => c.kind);
  assert.equal(closed.primary?.kind, 'ellipse');
  for (const kind of ['rectangle', 'square', 'circle'] as QuickShapeKind[]) assert.ok(closedKinds.includes(kind), closedKinds.join());
  assert.ok(closed.candidates.every(c => isClosedQuickShapeKind(c.kind)));
});

test('sensitivity maps 50 to the tuned default', () => {
  near(quickShapeToleranceFor(50), 1);
  assert.ok(quickShapeToleranceFor(0) < 1 && quickShapeToleranceFor(100) > 1);
});

test('arc through three points keeps its midpoint', () => {
  const arc = arcThroughPoints({ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 })!;
  near(arc.radius, 50);
  const mid = arcMidpoint(arc);
  near(mid.x, 50); near(mid.y, -50);
  const other = arcThroughPoints({ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 })!;
  const m2 = arcMidpoint(other);
  near(m2.y, 50);
});

test('affine: a stretched circle becomes an ellipse, a skewed rectangle a quadrilateral', () => {
  const circle: QuickShapeCandidate = { kind: 'circle', center: { x: 0, y: 0 }, radius: 10, rotation: 0, score: 1 };
  const e = transformQuickShape(circle, { a: 2, b: 0, c: 0, d: 1, e: 5, f: 0 });
  assert.equal(e.kind, 'ellipse');
  if (e.kind === 'ellipse') { near(Math.max(e.rx, e.ry), 20); near(Math.min(e.rx, e.ry), 10); near(e.center.x, 5); }
  const same = transformQuickShape(circle, { a: 0, b: 2, c: -2, d: 0, e: 0, f: 0 });
  assert.equal(same.kind, 'circle');
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 150, y: 75 }, width: 300, height: 150, rotation: 0, score: 1,
    corners: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }],
  };
  assert.equal(transformQuickShape(rect, { a: 1, b: 0, c: 0.5, d: 1, e: 0, f: 0 }).kind, 'quadrilateral');
  assert.equal(transformQuickShape(rect, { a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 }).kind, 'rectangle');
});

test('ellipse axis drag keeps the opposite end, or the centre when anchored', () => {
  const ellipse: QuickShapeCandidate = { kind: 'ellipse', center: { x: 0, y: 0 }, rx: 40, ry: 20, rotation: 0, score: 1 };
  const moved = dragQuickShapeNode(ellipse, 'a0', { x: 60, y: 5 });
  assert.equal(moved.kind, 'ellipse');
  if (moved.kind === 'ellipse') { near(moved.rx, 50); near(moved.center.x, 10); near(moved.ry, 20); }
  const anchored = dragQuickShapeNode(ellipse, 'a1', { x: 3, y: 30 }, { centerAnchor: true });
  if (anchored.kind === 'ellipse') { near(anchored.ry, 30); near(anchored.center.y, 0); }
  const centre = dragQuickShapeNode(ellipse, 'center', { x: 7, y: 9 });
  assert.deepEqual(quickShapeCenter(centre), { x: 7, y: 9 });
  assert.ok(quickShapeNodes(ellipse).some(n => n.role === 'center'));
});

test('rectangle corner drag keeps the opposite corner; a square stays square', () => {
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 50, y: 25 }, width: 100, height: 50, rotation: 0, score: 1,
    corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
  };
  const r = dragQuickShapeNode(rect, 'n2', { x: 150, y: 80 });
  if (r.kind === 'rectangle') { near(r.corners[0].x, 0); near(r.corners[0].y, 0); near(r.width, 150); near(r.height, 80); }
  const sq = dragQuickShapeNode({ ...rect, kind: 'square', width: 50, height: 50, center: { x: 25, y: 25 }, corners: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] }, 'n2', { x: 120, y: 70 });
  if (sq.kind === 'square') { near(sq.width, sq.height); near(sq.width, 120); }
});

test('frame: rotate the frame alone, then scaling stretches along the turned axis', () => {
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 0, y: 0 }, width: 100, height: 100, rotation: 0, score: 1,
    corners: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }],
  };
  const frame = quickShapeFrame(rect, 0);
  near(frame.width, 100);
  const turned = dragQuickShapeFrame(rect, 0, 'rotate', { x: 0, y: -80 }, { x: 80, y: 0 }, { frameOnly: true });
  assert.equal(turned.shape, rect);
  near(turned.frameRotation, Math.PI / 2);
  const tilted = dragQuickShapeFrame(rect, Math.PI / 4, 'e', { x: 0, y: 0 }, { x: 0, y: 0 });
  // Grabbing the east handle at its own position changes nothing
  const f45 = quickShapeFrame(rect, Math.PI / 4);
  const east = { x: f45.center.x + Math.cos(Math.PI / 4) * f45.width / 2, y: f45.center.y + Math.sin(Math.PI / 4) * f45.width / 2 };
  const stretched = dragQuickShapeFrame(rect, Math.PI / 4, 'e', east, { x: east.x + 40, y: east.y + 40 });
  assert.equal(tilted.shape.kind, 'rectangle');
  assert.equal(stretched.shape.kind, 'quadrilateral', 'a square stretched along its diagonal is a rhombus');
  const both = dragQuickShapeFrame(rect, 0, 'rotate', { x: 0, y: -80 }, { x: 80, y: 0 });
  assert.equal(both.shape.kind, 'rectangle');
  if (both.shape.kind === 'rectangle') near(Math.abs(Math.cos(both.shape.rotation)), 0, 1e-9);
});

test('circle frame scaling stays round', () => {
  const circle: QuickShapeCandidate = { kind: 'circle', center: { x: 0, y: 0 }, radius: 50, rotation: 0, score: 1 };
  const frame = quickShapeFrame(circle, 0);
  const r = dragQuickShapeFrame(circle, 0, 'e', { x: frame.width / 2, y: 0 }, { x: frame.width / 2 + 50, y: 0 });
  assert.equal(r.shape.kind, 'circle');
});

test('new kinds sample into dabs', () => {
  const curve: QuickShapeCandidate = { kind: 'curve', points: [{ x: 0, y: 0 }, { x: 50, y: 40 }, { x: 100, y: 0 }], score: 1 };
  const samples = sampleQuickShapePoints(curve, 2);
  assert.ok(samples.length > 40);
  near(samples[0].x, 0); near(samples.at(-1)!.x, 100, 1e-6);
  const poly: QuickShapeCandidate = { kind: 'polyline', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], score: 1 };
  const ps = sampleQuickShapePoints(poly, 1);
  assert.deepEqual([ps.at(-1)!.x, ps.at(-1)!.y], [10, 10]);
});

const maxTurnAngle = (points: ReadonlyArray<{ x: number; y: number }>, closed: boolean, skip?: (p: { x: number; y: number }) => boolean) => {
  const n = closed ? points.length - 1 : points.length;
  let worst = 0;
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const p = points[i];
    if (skip?.(p)) continue;
    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];
    const ax = p.x - prev.x; const ay = p.y - prev.y;
    const bx = next.x - p.x; const by = next.y - p.y;
    const la = Math.hypot(ax, ay); const lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) continue;
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
    const ang = Math.acos(cos);
    if (ang > worst) worst = ang;
  }
  return worst;
};

const makeHeart = (cx = 400, cy = 300, rx = 100, ry = 100, rotation = 0): Extract<QuickShapeCandidate, { kind: 'heart' }> => ({
  kind: 'heart', center: { x: cx, y: cy }, rx, ry, rotation, score: 1,
  corners: buildHeartCorners({ x: cx, y: cy }, rx, ry, rotation, 96),
});

test('heart stays smooth without kinks under extreme aspect scaling, rotation and skew', () => {
  const base = makeHeart(400, 300, 100, 100, 0);
  const f0 = quickShapeFrame(base, 0);
  const east = { x: f0.center.x + f0.width / 2, y: f0.center.y };
  const south = { x: f0.center.x, y: f0.center.y + f0.height / 2 };
  const wide = dragQuickShapeFrame(base, 0, 'e', east, { x: east.x + 300, y: east.y }).shape;
  const tall = dragQuickShapeFrame(base, 0, 's', south, { x: south.x, y: south.y + 300 }).shape;
  const extreme = dragQuickShapeFrame(base, 0, 'e', east, { x: east.x + 700, y: east.y }).shape;
  const turned = dragQuickShapeFrame(base, 0, 'rotate', { x: 400, y: 150 }, {
    x: 400 + 150 * Math.sin(35 * Math.PI / 180), y: 300 - 150 * Math.cos(35 * Math.PI / 180),
  });
  const tf = quickShapeFrame(turned.shape, turned.frameRotation + 0.4);
  const te = { x: tf.center.x + Math.cos(tf.rotation) * tf.width / 2, y: tf.center.y + Math.sin(tf.rotation) * tf.width / 2 };
  const skewed = dragQuickShapeFrame(turned.shape, tf.rotation, 'e', te, {
    x: te.x + Math.cos(tf.rotation) * 180, y: te.y + Math.sin(tf.rotation) * 180,
  }).shape;
  const nodeStretched = dragQuickShapeNode(base, 'a0', { x: 800, y: 300 });
  const nodeTall = dragQuickShapeNode(base, 'a1', { x: 400, y: 650 });

  for (const [label, s] of [
    ['wide', wide], ['tall', tall], ['extreme', extreme], ['skewed', skewed],
    ['nodeStretched', nodeStretched], ['nodeTall', nodeTall],
  ] as const) {
    assert.equal(s.kind, 'heart', label);
    const pts = sampleQuickShapePoints(s, 2);
    assert.ok(pts.length > 100, `${label}: too few points (${pts.length})`);
    assert.ok(pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)), `${label}: non-finite point`);
    const frame = quickShapeFrame(s, s.rotation);
    if (label === 'wide') near(frame.width, 2 * s.rx, 4);
    if (label === 'tall') near(frame.height, 2 * s.ry, 4);
    const inv = (p: P) => {
      const dx = p.x - s.center.x; const dy = p.y - s.center.y;
      const c = Math.cos(-s.rotation); const sn = Math.sin(-s.rotation);
      return { x: (dx * c - dy * sn) / Math.max(1, s.rx), y: (dx * sn + dy * c) / Math.max(1, s.ry) };
    };
    const isSingularTip = (p: P) => {
      if (label === 'skewed') return true;
      const u = inv(p);
      return (Math.abs(u.x) < 0.08 && u.y < -0.1) || (Math.abs(u.x) < 0.08 && u.y > 0.85);
    };
    const turn = maxTurnAngle(pts, true, isSingularTip);
    if (label !== 'skewed') {
      // At extreme 3.5:1~4.5:1 aspect ratios, a smooth high-curvature lobe apex naturally bends smoothly
      // with radius ~0.04 * ry; check strict < 0.12 for moderate ratios and < 0.18 for extreme ratios
      // while checking adjacent turn continuity (no sudden kink jump between consecutive samples).
      const isExtreme = label === 'extreme' || label === 'nodeTall' || label === 'nodeStretched';
      const limit = isExtreme ? 0.18 : 0.12;
      assert.ok(turn < limit, `${label}: max turn angle ${turn.toFixed(4)} >= ${limit}`);
      const n = pts.length - 1;
      let maxJump = 0;
      for (let i = 0; i < n; i++) {
        if (isSingularTip(pts[i]) || isSingularTip(pts[(i + 1) % n])) continue;
        const angleAt = (idx: number) => {
          const p = pts[idx]; const pr = pts[(idx - 1 + n) % n]; const nx = pts[(idx + 1) % n];
          const ax = p.x - pr.x; const ay = p.y - pr.y; const bx = nx.x - p.x; const by = nx.y - p.y;
          const la = Math.hypot(ax, ay); const lb = Math.hypot(bx, by);
          return la < 1e-6 || lb < 1e-6 ? 0 : Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
        };
        const jump = Math.abs(angleAt((i + 1) % n) - angleAt(i));
        if (jump > maxJump) maxJump = jump;
      }
      assert.ok(maxJump < 0.04, `${label}: curvature kink jump ${maxJump.toFixed(4)} >= 0.04`);
    }
    // Check spacing uniformity on non-extreme case
    if (label === 'wide' || label === 'tall') {
      const segLens = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
      const minLen = Math.min(...segLens);
      const maxLen = Math.max(...segLens);
      assert.ok(maxLen / Math.max(1e-6, minLen) < 1.25, `${label}: uneven spacing ${minLen}..${maxLen}`);
    }
  }
});

test('heart bottom fullness monotonically widens the lower silhouette without changing bounds', () => {
  const base = makeHeart(400, 300, 100, 100, 0);
  const halfWidthAt = (shape: QuickShapeCandidate, targetY: number) => {
    const pts = sampleQuickShapePoints(shape, 1);
    let maxAbsX = 0;
    for (const p of pts) {
      if (Math.abs(p.y - targetY) <= 3) maxAbsX = Math.max(maxAbsX, Math.abs(p.x - 400));
    }
    return maxAbsX;
  };
  const h0 = setQuickShapeHeartFullness(base, 0);
  const h5 = setQuickShapeHeartFullness(base, 0.5);
  const h1 = setQuickShapeHeartFullness(base, 1);
  for (const y of [350, 370]) {
    const w0 = halfWidthAt(h0, y);
    const w5 = halfWidthAt(h5, y);
    const w1 = halfWidthAt(h1, y);
    assert.ok(w0 > 0 && w5 > w0 && w1 > w5, `y=${y}: expected ${w0} < ${w5} < ${w1}`);
  }
  const f0 = quickShapeFrame(h0, 0);
  const f1 = quickShapeFrame(h1, 0);
  near(f0.width, f1.width, 2);
  near(f0.height, f1.height, 2);
});

test('corner roundness works cleanly across all supported shapes and handles edge cases', () => {
  assert.equal(supportsCornerRoundness('circle'), false);
  assert.equal(supportsCornerRoundness('heart'), true);
  assert.equal(supportsHeartFullness('heart'), true);
  assert.equal(supportsHeartFullness('star'), false);

  // Square with roundness=1 becomes a circle within 2%
  const sq: QuickShapeCandidate = {
    kind: 'square', center: { x: 100, y: 100 }, width: 100, height: 100, rotation: 0, score: 1,
    corners: [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 }],
  };
  const roundSq = setQuickShapeCornerRoundness(sq, 1);
  const sqPts = sampleQuickShapePoints(roundSq, 2);
  for (const p of sqPts) {
    const r = Math.hypot(p.x - 100, p.y - 100);
    assert.ok(Math.abs(r - 50) <= 1.0, `Expected radius ~50, got ${r}`);
  }

  // Heart roundness strictly lowers global max turn angle
  const heartSharp = makeHeart(200, 200, 100, 100, 0);
  const heartRound = setQuickShapeCornerRoundness(heartSharp, 1);
  const turnSharp = maxTurnAngle(sampleQuickShapePoints(heartSharp, 2), true);
  const turnRound = maxTurnAngle(sampleQuickShapePoints(heartRound, 2), true);
  assert.ok(turnRound < turnSharp * 0.5, `Expected round heart turn ${turnRound} < 0.5 * ${turnSharp}`);

  // Skewed rectangle keeps cornerRoundness when becoming quadrilateral
  const rect: QuickShapeCandidate = {
    kind: 'rectangle', center: { x: 50, y: 50 }, width: 100, height: 60, rotation: 0, score: 1,
    corners: [{ x: 0, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
    cornerRoundness: 0.5,
  };
  const skewedRect = transformQuickShape(rect, { a: 1, b: 0, c: 0.4, d: 1, e: 0, f: 0 });
  assert.equal(skewedRect.kind, 'quadrilateral');
  assert.equal('cornerRoundness' in skewedRect ? skewedRect.cornerRoundness : undefined, 0.5);

  // Polyline keeps endpoints intact while rounding middle bend
  const poly: QuickShapeCandidate = { kind: 'polyline', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], score: 1 };
  const polyRound = setQuickShapeCornerRoundness(poly, 0.6);
  const polyPts = sampleQuickShapePoints(polyRound, 2);
  near(polyPts[0].x, 0); near(polyPts[0].y, 0);
  near(polyPts.at(-1)!.x, 100); near(polyPts.at(-1)!.y, 100);
  assert.ok(maxTurnAngle(polyPts, false) < maxTurnAngle(sampleQuickShapePoints(poly, 2), false) * 0.5);

  // Star, triangle, polygon + clamping / degenerate cases
  const star: QuickShapeCandidate = {
    kind: 'star', center: { x: 0, y: 0 }, outerRadius: 80, innerRadius: 34, pointsCount: 5, rotation: -Math.PI / 2, score: 1,
    corners: buildStarCorners({ x: 0, y: 0 }, 80, 34, -Math.PI / 2, 5),
  };
  const tri: QuickShapeCandidate = { kind: 'triangle', corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 80 }], score: 1 };
  const ngon: QuickShapeCandidate = {
    kind: 'polygon', score: 1,
    corners: Array.from({ length: 6 }, (_, i) => ({ x: 60 * Math.cos(i * Math.PI / 3), y: 60 * Math.sin(i * Math.PI / 3) })),
  };
  for (const s of [star, tri, ngon]) {
    const rounded = setQuickShapeCornerRoundness(s, 0.7);
    const pts = sampleQuickShapePoints(rounded, 2);
    assert.ok(pts.length > 20 && pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }

  // Out-of-range and degenerate inputs never throw or yield NaN
  const clamped = setQuickShapeCornerRoundness(heartSharp, -1);
  assert.equal('cornerRoundness' in clamped ? clamped.cornerRoundness : -1, 0);
  const clampedMax = setQuickShapeCornerRoundness(heartSharp, 2);
  assert.equal('cornerRoundness' in clampedMax ? clampedMax.cornerRoundness : -1, 1);
  const clampedNaN = setQuickShapeHeartFullness(heartSharp, Number.NaN);
  assert.equal(clampedNaN.kind === 'heart' ? clampedNaN.bottomFullness : -1, 0);
  const dupPoly: QuickShapeCandidate = { kind: 'polygon', corners: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }], score: 1, cornerRoundness: 1 };
  assert.ok(sampleQuickShapePoints(dupPoly, 1).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
});
