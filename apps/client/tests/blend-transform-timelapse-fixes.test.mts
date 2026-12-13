import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isFilterBlendMode,
  mapPixiBlendMode,
} from '../src/engine/layerManager/blendFilters.ts';
import {
  computeReplayMemoryBudgetedEdge,
  computeReplayOpsPerSec,
  computeReplayWorkSize,
  estimateTimeLapseDurationSec,
  formatTimeLapseDuration,
  scaleLayerEffectsForWorkScale,
} from '../src/engine/timeLapseFinish.ts';

test('all 27 UI blend modes map cleanly and non-hardware modes route to container-level filter blend', () => {
  const hardware = new Set(['normal', 'multiply', 'screen', 'add', 'glow', 'linear_dodge', 'erase']);
  const filterModes = [
    'darken', 'color_burn', 'linear_burn', 'darker_color',
    'lighten', 'color_dodge', 'lighter_color',
    'overlay', 'soft_light', 'hard_light', 'vivid_light', 'linear_light', 'pin_light', 'hard_mix',
    'difference', 'exclusion', 'subtract', 'divide',
    'hue', 'saturation', 'color', 'luminosity',
  ];

  for (const m of hardware) {
    const mapped = mapPixiBlendMode(m);
    assert.equal(isFilterBlendMode(mapped), false, `${m} -> ${mapped} should stay hardware GL blend`);
  }

  for (const m of filterModes) {
    const mapped = mapPixiBlendMode(m);
    assert.notEqual(mapped, 'normal', `${m} must not silently fall back to normal`);
    assert.equal(isFilterBlendMode(mapped), true, `${m} -> ${mapped} must run via container-level BlendModeFilter`);
  }

  // Verify createGroupBlendFilter source contains shader expression for every single filter mode
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/engine/layerManager/blendFilters.ts'),
    'utf8',
  );
  for (const m of filterModes) {
    const mapped = mapPixiBlendMode(m);
    assert.ok(
      src.includes(`'${mapped}':`) || src.includes(`${mapped}:`),
      `blendFilters.ts must implement GLSL/WGSL formula for ${mapped}`,
    );
  }
});

test('MeshWarpOverlay is wrapped in ConditionalViewportConsumer with viewportKey synchronization', () => {
  const ws = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components/CanvasWorkspace.tsx'),
    'utf8',
  );
  const meshBlock = ws.match(/isMeshWarpActive && distortMode !== 'transform' && distortMode !== 'puppet'[\s\S]{0,900}MeshWarpOverlay[\s\S]{0,600}/)?.[0] ?? '';
  assert.ok(meshBlock.includes('ConditionalViewportConsumer'), 'MeshWarpOverlay must subscribe to viewport changes');
  assert.ok(meshBlock.includes('viewportKey='), 'MeshWarpOverlay must receive viewportKey so zoom/pan triggers redraw');
});

test('TimeLapse working canvas scaling and duration estimation handle 6000x8500 / 39432 ops cleanly', () => {
  // 6000x8500 preview caps long edge to 1280px (~44x lower memory per layer)
  const preview = computeReplayWorkSize(6000, 8500, 1280);
  assert.equal(preview.height, 1280);
  assert.equal(preview.width, Math.round(6000 * (1280 / 8500)));
  assert.ok(preview.scale > 0 && preview.scale < 0.2);

  // Small canvases stay 1:1
  const small = computeReplayWorkSize(800, 600, 1280);
  assert.deepEqual(small, { width: 800, height: 600, scale: 1 });

  // Speed multiplier scales ops/sec linearly
  assert.equal(computeReplayOpsPerSec(1), 30);
  assert.equal(computeReplayOpsPerSec(64), 1920);

  // 39,432 ops at 64x with 1.5s end hold -> ~22.0s total (instead of 1+ hour!)
  const dur64 = estimateTimeLapseDurationSec(39432, 64, 0, 1.5);
  assert.ok(dur64 > 21 && dur64 < 23, `expected ~22s at 64x, got ${dur64}`);
  assert.equal(formatTimeLapseDuration(dur64), '22s');

  // Target duration overrides speed multiplier + adds end hold
  const durTarget = estimateTimeLapseDurationSec(39432, 4, 30, 1.5);
  assert.equal(durTarget, 31.5);
  assert.equal(formatTimeLapseDuration(durTarget), '32s');
  assert.equal(formatTimeLapseDuration(84), '1m 24s');

  // 200-layer 6000x8500 canvas stays strictly bounded within memory budget
  const edge200 = computeReplayMemoryBudgetedEdge(6000, 8500, 200, 3840, 480, 720);
  const dims200 = computeReplayWorkSize(6000, 8500, edge200);
  const estPoolMB = (200 * dims200.width * dims200.height * 4) / (1024 * 1024);
  assert.ok(edge200 >= 720 && edge200 <= 1200, `200-layer edge should stay bounded, got ${edge200}`);
  assert.ok(estPoolMB <= 520, `200-layer canvas pool should stay near 480MB budget, got ${estPoolMB.toFixed(1)}MB`);

  // Layer effects scale proportionally when compositing at reduced working scale
  const fx = {
    enabled: true,
    border: { enabled: true, width: 20, watercolorBlur: 10 },
    dropShadow: { enabled: true, offsetX: 10, offsetY: -20, blur: 30, spread: 5 },
    outerGlow: { enabled: true, radius: 40, spread: 10 },
  };
  const scaledFx = scaleLayerEffectsForWorkScale(fx, 0.2)!;
  assert.equal(scaledFx.border?.width, 4);
  assert.equal(scaledFx.border?.watercolorBlur, 2);
  assert.equal(scaledFx.dropShadow?.offsetX, 2);
  assert.equal(scaledFx.dropShadow?.offsetY, -4);
  assert.equal(scaledFx.dropShadow?.blur, 6);
  assert.equal(scaledFx.outerGlow?.radius, 8);
});
