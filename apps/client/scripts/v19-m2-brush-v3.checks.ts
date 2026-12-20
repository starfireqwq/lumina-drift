import assert from 'node:assert/strict';
import {
  analyzeStrokeContinuity,
  applyUnifiedEndingTaper,
  BrushPackageManager,
  DEFAULT_COMMUNITY_PRESETS,
  DynamicStabilizer,
  evaluateEndingStyleEase,
  evaluateSensorMatrixChannel,
  generateBristleStrands,
  generateHatchSegments,
  generateParametricTipAlpha,
  generateParticleSubDabs,
  generateRibbonSubDabs,
  normalizeBrushEngineV3,
  smootherStep,
  SpatialPressureSlewLimiter,
} from '@atelier/shared';
import { StrokeWorkerEngine, FLOATS_PER_DAB, type RawPoint } from '../src/workers/stroke.worker';
import { detectLassoCornerAnchors, stabilizeLassoPath } from '../src/services/lassoStabilizer';
import { brushPresetFromProps, brushPropsFromPreset } from '../src/utils/brushPresetSnapshot';
import { BRUSH_TOOL_DEFAULTS } from '../src/engine/brushToolSettings';
import type { BrushProperties } from '../src/engine/BrushRenderer';

function concatDabs(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// ============================================================================
// 1. Core Regression: Fast Flick Pen / Mouse / Touch MUST NOT abruptly snap!
// ============================================================================
console.log('[M2] 1. Testing rapid flick C1/C2 continuity across pen, mouse, and touch...');

for (const device of ['pen', 'mouse', 'touch'] as const) {
  for (const stabilizerLevel of [0, 5, 10]) {
    const engine = new StrokeWorkerEngine();
    const raw: RawPoint[] = [];
    let t = 0;
    // Steady body (pressure ~0.85) over 120px, then violent hardware cliff drop (0.85 -> 0.02 in 4ms!) over fast flick
    for (let i = 0; i < 12; i++) {
      raw.push({ x: i * 10, y: 100, pressure: 0.85, time: t });
      t += 8;
    }
    // Abrupt high-speed flick tail (30px per 4ms packet with sudden pressure collapse)
    raw.push({ x: 145, y: 102, pressure: 0.12, time: t + 4 });
    raw.push({ x: 175, y: 106, pressure: 0.02, time: t + 8 });
    raw.push({ x: 205, y: 112, pressure: 0.01, time: t + 12 });

    const chunks: Float32Array[] = [];
    chunks.push(engine.initStroke({
      size: 28,
      minSize: 0.5,
      hardness: 0.95,
      flow: 1,
      spacing: 0.08,
      isEraser: false,
      opacity: 1,
      stabilizerLevel,
      stabilizerMode: stabilizerLevel > 0 ? 'weighted' : 'light',
      inputDevice: device,
      endingStyle: 'natural',
      scatter: 0,
      brushType: 'pen',
    }, raw[0]));
    chunks.push(engine.addRawPoints(raw.slice(1, -1)));
    chunks.push(engine.finishStroke(raw[raw.length - 1]));

    const packed = concatDabs(chunks);
    const metrics = analyzeStrokeContinuity(packed, FLOATS_PER_DAB);
    assert.ok(metrics.dabCount >= 20, `${device}@lv${stabilizerLevel}: expected >=20 dabs, got ${metrics.dabCount}`);
    assert.ok(
      metrics.maxSingleStepDropRatio < 0.30,
      `${device}@lv${stabilizerLevel}: abrupt cliff drop detected (${metrics.maxSingleStepDropRatio.toFixed(3)})`,
    );
    assert.ok(
      metrics.maxFirstDerivative < 1.8,
      `${device}@lv${stabilizerLevel}: excessive |dw/ds| slope (${metrics.maxFirstDerivative.toFixed(3)})`,
    );
    assert.ok(metrics.isSmooth, `${device}@lv${stabilizerLevel}: continuity check failed`);
  }
}

// Check C² quintic properties & 4 ending styles
assert.equal(smootherStep(0), 0);
assert.equal(smootherStep(1), 1);
assert.ok(Math.abs(smootherStep(0.5) - 0.5) < 1e-9);
assert.equal(evaluateEndingStyleEase(0.1, 'off'), 1);
assert.ok(
  evaluateEndingStyleEase(0.15, 'soft') > evaluateEndingStyleEase(0.15, 'natural'),
  'soft ending style should keep a fuller tip floor than natural',
);
assert.ok(
  evaluateEndingStyleEase(0.5, 'crisp') > evaluateEndingStyleEase(0.5, 'natural'),
  'crisp comic flick should hold body fuller mid-taper before tapering cleanly',
);

// Check SpatialPressureSlewLimiter bounds abrupt step
{
  const limiter = new SpatialPressureSlewLimiter({ brushSize: 32, device: 'pen', style: 'natural' });
  limiter.reset(0.9);
  const after2px = limiter.step(2, 0.01);
  assert.ok(after2px > 0.75, `expected bounded spatial decay after 2px, got ${after2px}`);
  let p = after2px;
  for (let i = 0; i < 40; i++) p = limiter.step(2, 0.01);
  assert.ok(p < 0.12, `expected convergence after 82px, got ${p}`);
}

// Check unified ending taper produces smooth monotonic mouse/touch tail without double attenuation
{
  const pts = Array.from({ length: 40 }, (_, i) => ({ x: i * 5, y: 50, pressure: 0.85 }));
  const tapered = applyUnifiedEndingTaper(pts, {
    device: 'mouse',
    style: 'natural',
    brushSize: 20,
    startLengthPx: 25,
    endLengthPx: 50,
    minSizeRatio: 0.08,
  });
  assert.ok(tapered[0].pressure < 0.25, 'start tip should taper');
  assert.ok(tapered[20].pressure > 0.7, 'middle body should remain full');
  assert.ok(tapered[tapered.length - 1].pressure < tapered[20].pressure, 'end tip should taper');
  for (let i = 21; i < tapered.length; i++) {
    assert.ok(
      tapered[i - 1].pressure - tapered[i].pressure < 0.2,
      `unified taper had abrupt step at index ${i}`,
    );
  }
}

// ============================================================================
// 2. 4-Mode Brush Stabilizer Tests
// ============================================================================
console.log('[M2] 2. Testing 4-mode brush stabilizer (light / weighted / pulled_string / streamline)...');

// Pulled string zoom compensation + finishLine on/off
{
  const rope = new DynamicStabilizer(6);
  rope.configureV3({ mode: 'pulled_string', ropeRadiusPx: 40, zoomCompensation: true, finishLine: false }, 2.0);
  rope.reset({ x: 0, y: 0, pressure: 0.8, time: 0 });
  // Screen 40px at zoom 2.0 = 20 canvas px
  assert.ok(Math.abs(rope.getEffectiveRopeRadiusCanvasPx() - 20) < 1e-6);
  // Moving 15px (inside 20px rope radius) keeps anchor stationary
  const inside = rope.pushRawPoint({ x: 15, y: 0, pressure: 0.8, time: 10 });
  assert.ok(Math.hypot(inside.x, inside.y) < 0.5, 'anchor must stay still inside rope radius');
  // Moving to 60px pulls anchor out
  const pulled = rope.pushRawPoint({ x: 60, y: 0, pressure: 0.8, time: 20 });
  assert.ok(pulled.x > 10 && pulled.x < 50, `expected pulled anchor between 10 and 50, got ${pulled.x}`);
  const st = rope.getRopeState();
  assert.equal(st.active, true);
  assert.equal(st.cursorX, 60);
  // finishLine = false -> settle returns empty
  assert.equal(rope.settle({ x: 60, y: 0, pressure: 0.4, time: 30 }).length, 0);

  // finishLine = true -> settle smoothly bridges to cursor
  rope.configureV3({ finishLine: true }, 2.0);
  const finished = rope.settle({ x: 60, y: 0, pressure: 0.4, time: 40 });
  assert.ok(finished.length >= 4, 'finishLine=true should generate smooth tail points');
  assert.ok(Math.abs(finished[finished.length - 1].x - 60) < 0.5);
}

// Streamline corner release preserves 90-degree apex better than no corner release
{
  const runCorner = (cornerRelease: boolean) => {
    const stab = new DynamicStabilizer(10);
    stab.configureV3({ mode: 'streamline', cornerRelease, cornerAngleDeg: 55, pressureSmoothing: 0.5, tiltSmoothing: 0.5 });
    const pts: RawPoint[] = [];
    let time = 0;
    for (let i = 0; i <= 15; i++) pts.push({ x: i * 10, y: 0, pressure: 0.8, tiltX: 20, tiltY: 10, time: (time += 8) });
    for (let i = 1; i <= 15; i++) pts.push({ x: 150, y: i * 10, pressure: 0.8, tiltX: 20, tiltY: 10, time: (time += 8) });
    stab.reset(pts[0]);
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) out.push(stab.pushRawPoint(pts[i]));
    // Find minimum distance from smoothed path to the true corner (150, 0)
    return Math.min(...out.map((p) => Math.hypot(p.x - 150, p.y - 0)));
  };
  const distWithRelease = runCorner(true);
  const distWithoutRelease = runCorner(false);
  assert.ok(
    distWithRelease < distWithoutRelease,
    `cornerRelease should stay closer to 90° apex (${distWithRelease.toFixed(2)} vs ${distWithoutRelease.toFixed(2)})`,
  );
}

// ============================================================================
// 3. Corner-Preserving Lasso Stabilizer Tests
// ============================================================================
console.log('[M2] 3. Testing corner-preserving bilateral lasso stabilizer & rope...');
{
  // L-shape with jitter along legs and a crisp 90° corner at (100, 0)
  const rawLasso: Array<{ x: number; y: number; time: number }> = [];
  let t = 0;
  for (let i = 0; i <= 25; i++) {
    rawLasso.push({ x: i * 4, y: (i % 2 === 0 ? 1.5 : -1.5) * (i > 2 && i < 23 ? 1 : 0), time: (t += 10) });
  }
  for (let i = 1; i <= 25; i++) {
    rawLasso.push({ x: 100 + (i % 2 === 0 ? 1.5 : -1.5) * (i > 2 && i < 23 ? 1 : 0), y: i * 4, time: (t += 10) });
  }

  const guarded = stabilizeLassoPath(rawLasso, { strength: 70, cornerProtection: true, cornerAngleDeg: 55, speedAdaptive: true, pulledString: false });
  const unguarded = stabilizeLassoPath(rawLasso, { strength: 70, cornerProtection: false, speedAdaptive: false, pulledString: false });
  const minDistGuarded = Math.min(...guarded.map((p) => Math.hypot(p.x - 100, p.y - 0)));
  const minDistUnguarded = Math.min(...unguarded.map((p) => Math.hypot(p.x - 100, p.y - 0)));
  assert.ok(
    minDistGuarded < minDistUnguarded,
    `cornerProtection must preserve sharp corner (${minDistGuarded.toFixed(2)} vs ${minDistUnguarded.toFixed(2)})`,
  );

  // Dwell pause anchor test
  const pausePath = [
    { x: 0, y: 0, time: 0 },
    { x: 20, y: 0, time: 16 },
    { x: 21, y: 0, time: 260 }, // 244ms pause
    { x: 40, y: 10, time: 280 },
  ];
  const anchors = detectLassoCornerAnchors(pausePath, 80, 150);
  assert.ok(anchors.has(2), 'dwell pause >= 150ms must lock a hard corner anchor');

  // Pulled-string lasso mode
  const roped = stabilizeLassoPath(rawLasso, { strength: 50, cornerProtection: true, pulledString: true, ropeRadiusPx: 14 });
  assert.ok(roped.length >= 3, 'pulled-string lasso should produce valid smoothed path');
}

// ============================================================================
// 4. 9 Advanced PaintOp Brush Engines & Serialization Compatibility
// ============================================================================
console.log('[M2] 4. Testing 9 advanced PaintOp engines & preset serialization compatibility...');
{
  const norm = normalizeBrushEngineV3({ mode: 'impasto', impasto: { depth: 0.8, lightAngle: 120 } });
  assert.equal(norm.mode, 'impasto');
  assert.equal(norm.impasto.depth, 0.8);

  // Multi-sensor matrix
  const matrixVal = evaluateSensorMatrixChannel(
    {
      size: {
        combine: 'multiply',
        minFloor: 0.1,
        bindings: [
          { source: 'pressure', enabled: true, strength: 1.0 },
          { source: 'velocity', enabled: true, strength: 0.5, invert: true },
        ],
      },
    },
    'size',
    { pressure: 0.8, tilt: 0, velocity: 0.6, distance: 0.2, fade: 0.8, random: 0.5, angle: 0.5 },
  );
  assert.ok(matrixVal > 0.4 && matrixVal < 0.8, `unexpected sensor matrix output: ${matrixVal}`);

  // Bristle strands
  const bristles = generateBristleStrands(50, 50, 32, 0.9, 0.3, 0.7, 120, norm.bristle);
  assert.equal(bristles.length, norm.bristle.bristleCount);
  assert.ok(bristles.every((b) => b.size > 0 && b.alpha > 0));

  // Parametric tips across all 6 shapes + hollow
  for (const shape of ['circle', 'square', 'diamond', 'star', 'polygon', 'slit'] as const) {
    const mask = generateParametricTipAlpha(64, { ...norm.parametricTip, enabled: true, shape, hollow: shape === 'circle' ? 0.4 : 0 });
    assert.equal(mask.length, 64 * 64);
    const nonZero = mask.reduce((acc, v) => acc + (v > 0 ? 1 : 0), 0);
    assert.ok(nonZero > 40, `parametric shape ${shape} generated empty mask`);
    if (shape === 'circle') {
      assert.equal(mask[32 * 64 + 32], 0, 'hollow circle must be transparent at center');
    }
  }

  // Ribbon & particle sub-dabs
  const ribbons = generateRibbonSubDabs(100, 100, 28, 0.9, 0.5, 80, norm.ribbonParticle);
  assert.equal(ribbons.length, norm.ribbonParticle.strandCount);
  const particles = generateParticleSubDabs(100, 100, 28, 0.9, 0.5, 4, norm.ribbonParticle);
  assert.equal(particles.length, norm.ribbonParticle.particleCount);

  // Hatching segments scale with pressure cross-layers
  const lowHatch = generateHatchSegments(50, 50, 40, 0.9, 0.2, { ...norm.sketchHatch, crossHatchLayers: 3 });
  const highHatch = generateHatchSegments(50, 50, 40, 0.9, 0.9, { ...norm.sketchHatch, crossHatchLayers: 3 });
  assert.ok(highHatch.length > lowHatch.length, 'higher pressure should activate cross-hatch layers');

  // Preset roundtrip compatibility (export/import & snapshot)
  const v3Presets = DEFAULT_COMMUNITY_PRESETS.filter((p) => p.id.startsWith('preset_v3_'));
  assert.ok(v3Presets.length >= 6, 'expected >= 6 built-in v3 demo presets');
  for (const preset of v3Presets) {
    const json = BrushPackageManager.exportPresetToJson(preset);
    const importedList = BrushPackageManager.brushesFromJson(JSON.parse(json));
    const imported = importedList?.[0];
    assert.ok(imported, `failed to re-import ${preset.id}`);
    assert.equal(imported.properties.engineV3?.mode, preset.properties.engineV3?.mode);
    const props = brushPropsFromPreset(imported, { color: '#112233', secondaryColor: '#ffffff' });
    const roundtrip = brushPresetFromProps(props as BrushProperties, { id: preset.id, name: preset.name, createdAt: 1 });
    assert.equal(roundtrip.properties.engineV3?.mode, preset.properties.engineV3?.mode);
  }
  assert.ok(BRUSH_TOOL_DEFAULTS.brush.stabilizerMode !== undefined);
}

console.log('[M2] All Brush Engine v3 checks PASSED!');
