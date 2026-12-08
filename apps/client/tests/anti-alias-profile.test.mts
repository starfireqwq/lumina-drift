import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ANTI_ALIAS_WIDTH_PX,
  compensatedEdgeCoverage,
  quantizeAntiAliasProfile,
  targetEdgeCoverage,
  type AntiAliasLevel,
} from '../src/engine/antiAliasProfile.ts';

function strokePixel(
  level: AntiAliasLevel,
  diameter: number,
  spacingRatio: number,
  x: number,
  phase: number,
  dabOpacity = 1,
): number {
  const radius = diameter / 2;
  const profile = quantizeAntiAliasProfile(level, diameter, spacingRatio);
  const halfWidth = (profile?.halfWidthRatio ?? 0) * radius;
  const outerRadius = radius + halfWidth;
  const step = diameter * spacingRatio;
  const dabStep = diameter * (profile?.spacingRatio ?? spacingRatio);
  const sampleRadius = Math.ceil((outerRadius + 0.25) / step) + 1;

  let alpha = 0;
  for (let i = -sampleRadius; i <= sampleRadius; i++) {
    const y = (i + phase) * step;
    // Binary tips sample the pixel center; AA tips average the four samples per dab.
    let coverage = Number(Math.hypot(x, y) <= radius);
    if (profile) {
      coverage = 0;
      for (const dx of [-0.25, 0.25]) {
        for (const dy of [-0.25, 0.25]) {
          const distance = Math.hypot(x + dx, y + dy);
          coverage += compensatedEdgeCoverage(distance, radius - halfWidth, outerRadius, dabStep) / 4;
        }
      }
    }
    const srcAlpha = dabOpacity * coverage;
    alpha += srcAlpha * (1 - alpha);
  }
  return alpha;
}

test('AA widths increase with strength and the centered target coverage decreases outward', () => {
  const { none, weak, medium, strong } = ANTI_ALIAS_WIDTH_PX;
  assert.equal(none, 0);
  assert.ok(weak > 0 && weak < medium && medium < strong);
  for (const level of ['weak', 'medium', 'strong'] as const) {
    const profile = quantizeAntiAliasProfile(level, 6, 0.1);
    assert.ok(profile);
    const radius = 3;
    const inner = radius * (1 - profile.halfWidthRatio);
    const outer = radius * (1 + profile.halfWidthRatio);
    assert.equal(targetEdgeCoverage(inner, inner, outer), 1);
    assert.ok(Math.abs(targetEdgeCoverage(radius, inner, outer) - 0.5) < 1e-12);
    assert.equal(targetEdgeCoverage(outer, inner, outer), 0);
    let last = 1;
    for (let i = 1; i <= 20; i++) {
      const coverage = targetEdgeCoverage(inner + (outer - inner) * i / 20, inner, outer);
      assert.ok(coverage < last);
      last = coverage;
    }
  }
});

test('medium AA keeps two partially covered edge pixels on densely stamped strokes', () => {
  for (const diameter of [6, 20]) {
    for (const spacing of [0.05, 0.075, 0.10, 0.125, 0.15]) {
      for (const phase of [0, 0.25, 0.5]) {
        // Move the stroke by a fraction of a pixel so adjacent raster samples
        // land near the middle and inner side of the ramp, as in the reference cut.
        const edgeX = diameter / 2 + 0.17;
        const outer = strokePixel('medium', diameter, spacing, edgeX, phase);
        const inner = strokePixel('medium', diameter, spacing, edgeX - 1, phase);
        const core = strokePixel('medium', diameter, spacing, edgeX - 2, phase);
        const context = `diameter=${diameter} spacing=${spacing} phase=${phase}`;
        assert.ok(outer >= 0.30 && outer <= 0.60, `${context} outer alpha: ${outer}`);
        assert.ok(inner >= 0.80 && inner <= 0.97, `${context} inner alpha: ${inner}`);
        assert.ok(core >= 0.97, `${context} core alpha: ${core}`);
      }
    }
  }
});

test('disabled AA retains the nearest-center binary boundary', () => {
  for (const spacing of [0.05, 0.15]) {
    assert.equal(quantizeAntiAliasProfile('none', 6, spacing), null);
    assert.equal(targetEdgeCoverage(3, 3, 3), 1);
    assert.equal(targetEdgeCoverage(3.01, 3, 3), 0);
    assert.equal(strokePixel('none', 6, spacing, 2.95, 0.5), 1);
    assert.equal(strokePixel('none', 6, spacing, 3.05, 0.5), 0);
  }
});

test('subpixel ink retains a core when its existing area opacity is applied', () => {
  const size = 1.55;
  const renderedDiameter = 1.6;
  const areaOpacity = (size / renderedDiameter) ** 2;
  const spacing = (size * 0.2) / renderedDiameter;
  for (const level of ['weak', 'medium', 'strong'] as const) {
    assert.ok(strokePixel(level, renderedDiameter, spacing, 0, 0.5, areaOpacity) >= 0.86, level);
  }
});

test('neighboring inputs reuse width and spacing bins without rounding large-tip AA to zero', () => {
  const a = quantizeAntiAliasProfile('medium', 20, 0.101);
  const b = quantizeAntiAliasProfile('medium', 20.01, 0.104);
  const wider = quantizeAntiAliasProfile('medium', 16, 0.101);
  const sparser = quantizeAntiAliasProfile('medium', 20, 0.12);
  const large = quantizeAntiAliasProfile('medium', 2048, 0.1);
  assert.ok(a && b && wider && sparser && large);
  assert.equal(a.cacheKey, b.cacheKey);
  assert.notEqual(a.cacheKey, wider.cacheKey);
  assert.notEqual(a.cacheKey, sparser.cacheKey);
  assert.ok(large.halfWidthRatio > 0);
});
