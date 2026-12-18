import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bezierToCurveNodes, buildCurveLUT, evaluateCurveNodes, evaluatePressureCurve, normalizeCurveNodes,
} from '@atelier/shared';

test('curve nodes: a straight two-node curve is the identity', () => {
  for (const x of [0, 0.2, 0.5, 0.9, 1]) assert.ok(Math.abs(evaluateCurveNodes([{ x: 0, y: 0 }, { x: 1, y: 1 }], x) - x) < 1e-9);
});

test('curve nodes: the curve passes through every node and never overshoots', () => {
  const nodes = [{ x: 0, y: 0 }, { x: 0.3, y: 0.7 }, { x: 0.6, y: 0.72 }, { x: 1, y: 1 }];
  for (const n of nodes) assert.ok(Math.abs(evaluateCurveNodes(nodes, n.x) - n.y) < 1e-9);
  for (let x = 0.3; x <= 0.6; x += 0.01) {
    const y = evaluateCurveNodes(nodes, x);
    assert.ok(y >= 0.7 - 1e-9 && y <= 0.72 + 1e-9, `overshoot at ${x}: ${y}`);
  }
});

test('curve nodes: a corner node bends sharply, a smooth one does not', () => {
  const smooth = [{ x: 0, y: 0 }, { x: 0.5, y: 0.8 }, { x: 1, y: 1 }];
  const corner = [{ x: 0, y: 0 }, { x: 0.5, y: 0.8, corner: true }, { x: 1, y: 1 }];
  const slope = (nodes: typeof smooth, a: number, b: number) => (evaluateCurveNodes(nodes, b) - evaluateCurveNodes(nodes, a)) / (b - a);
  const e = 0.001;
  const smoothJump = Math.abs(slope(smooth, 0.5 - e, 0.5) - slope(smooth, 0.5, 0.5 + e));
  const cornerJump = Math.abs(slope(corner, 0.5 - e, 0.5) - slope(corner, 0.5, 0.5 + e));
  assert.ok(smoothJump < 0.05, `smooth jump ${smoothJump}`);
  assert.ok(cornerJump > 1, `corner jump ${cornerJump}`);
  // the tone curve LUT follows the same rule
  const lutCorner = buildCurveLUT([{ x: 0, y: 0 }, { x: 128, y: 204, corner: true }, { x: 255, y: 255 }]);
  const lutSmooth = buildCurveLUT([{ x: 0, y: 0 }, { x: 128, y: 204 }, { x: 255, y: 255 }]);
  assert.equal(lutCorner[128], 204);
  assert.notDeepEqual([...lutCorner], [...lutSmooth]);
});

test('curve nodes: cleaning keeps ends at 0 and 1, sorts, drops corners at the ends', () => {
  const n = normalizeCurveNodes([{ x: 0.9, y: 1, corner: true }, { x: 0.1, y: 0.2, corner: true }, { x: 0.5, y: 2 }]);
  assert.deepEqual(n, [{ x: 0, y: 0.2 }, { x: 0.5, y: 1 }, { x: 1, y: 1 }]);
  assert.equal(normalizeCurveNodes([{ x: 0.5, y: 0.5 }]), null);
});

test('pressure curve: nodes win over the older two-handle curve, which converts closely', () => {
  const bezier: [number, number, number, number] = [0.12, 0.4, 0.62, 0.9];
  const nodes = bezierToCurveNodes(bezier);
  for (let p = 0; p <= 1; p += 0.05) {
    const a = evaluatePressureCurve(p, { type: 'custom', bezierPoints: bezier });
    const b = evaluatePressureCurve(p, { type: 'custom', bezierPoints: bezier, nodes });
    assert.ok(Math.abs(a - b) < 0.03, `at ${p}: ${a} vs ${b}`);
  }
  assert.deepEqual(bezierToCurveNodes([0.25, 0.25, 0.75, 0.75]), [{ x: 0, y: 0 }, { x: 1, y: 1 }]);
  assert.equal(evaluatePressureCurve(0.5, { type: 'custom', bezierPoints: bezier, nodes: [{ x: 0, y: 0 }, { x: 1, y: 0.4 }] }), 0.2);
});
