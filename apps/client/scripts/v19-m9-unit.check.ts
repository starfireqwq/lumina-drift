/**
 * Lumina Drift v1.9.0 M9 + Layer Properties + Outline Erase-Preserve + 3D Unified Perspective Unit Checks
 */
import assert from 'node:assert/strict';
import {
  applyGradientMapToTipRgba,
  blendPigmentColors,
  blendReorientedNormal,
  decodeTangentNormal,
  DEFAULT_COMMUNITY_PRESETS,
  DEFAULT_GRADIENT_MAP_TIP_V3,
  DEFAULT_KUBELKA_WET_PAINT_V3,
  DEFAULT_TANGENT_NORMAL_V3,
  encodeTangentNormal,
  evaluateColorDynamics,
  GlobalPressureLowPassFilter,
  GRADIENT_TIP_PRESETS,
  isEngineV3Active,
  mixKubelkaMunkSpectral,
  normalizeBrushEngineV3,
  normalizeColorDynamics,
  renderTangentNormalStampRgba,
  sampleGradientTipRgb,
  samplePaperGrainHeight,
  shadeNormalMap25D,
  stepKubelkaWetMix,
  stepPressureLowPass,
} from '@atelier/shared';
import { applyColorOutline, applyErasePreserveOutline, type OutlineSettings } from '../src/engine/colorOutline';
import { filterMasksCacheKey, hasActiveFilterMasks } from '../src/engine/layerManager/filterMaskFilters';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

console.log('Running v1.9.0 M9 unit verification...');

// 1. Tangent-Space Normal Map Brush (M9.1)
check('M9.1 encode/decode neutral & OpenGL vs DirectX tangent normals', () => {
  const flat = encodeTangentNormal(0, 0, 1, false);
  assert.equal(flat.r, 128);
  assert.equal(flat.g, 128);
  assert.equal(flat.b, 255);

  const upGL = encodeTangentNormal(0, 0.6, 0.8, false);
  const upDX = encodeTangentNormal(0, 0.6, 0.8, true);
  assert.ok(upGL.g > 180, 'OpenGL +Y green channel must be > 180');
  assert.ok(upDX.g < 80, 'DirectX -Y green channel must be < 80');

  const decGL = decodeTangentNormal(upGL.r, upGL.g, upGL.b, false);
  const decDX = decodeTangentNormal(upDX.r, upDX.g, upDX.b, true);
  assert.ok(Math.abs(decGL.y - decDX.y) < 0.03, 'Decoded normal should match regardless of Y convention');

  const rnm = blendReorientedNormal({ x: 0.3, y: 0, z: 0.95 }, { x: 0, y: 0.4, z: 0.916 });
  assert.ok(rnm.x > 0.15 && rnm.y > 0.2 && rnm.z > 0.7, 'RNM must preserve both base and detail curvature');
});

check('M9.1 tangent normal stamp generation & 2.5D LightSphere directional shading', () => {
  const cfg = { ...DEFAULT_TANGENT_NORMAL_V3, profile: 'dome' as const, strength: 1.2 };
  const stamp = renderTangentNormalStampRgba(48, cfg, {
    tangentAngleRad: 0,
    tiltX: 0,
    tiltY: 0,
    pressure: 1,
  });
  // Left edge of dome slopes left (R < 128); right edge slopes right (R > 128)
  const leftIdx = (24 * 48 + 8) * 4;
  const rightIdx = (24 * 48 + 39) * 4;
  assert.ok(stamp[leftIdx + 3] > 180 && stamp[rightIdx + 3] > 180, 'Dome flanks must be opaque');
  assert.ok(stamp[leftIdx] < 115, `Left dome normal R should be < 115, got ${stamp[leftIdx]}`);
  assert.ok(stamp[rightIdx] > 140, `Right dome normal R should be > 140, got ${stamp[rightIdx]}`);

  // Light from right (+azimuth) should make right side brighter than left side in 2.5D shaded output
  const litRight = shadeNormalMap25D(stamp, 48, 48, {
    azimuth: 55,
    elevation: 30,
    color: '#ffffff',
    intensity: 1.2,
    ambientColor: '#404040',
    ambientIntensity: 0.3,
    specular: 0.5,
  });
  assert.ok(litRight[rightIdx] > litRight[leftIdx] + 35, 'Light from right must brighten right dome flank');

  // Light from left (-azimuth) flips illumination to left flank
  const litLeft = shadeNormalMap25D(stamp, 48, 48, {
    azimuth: -55,
    elevation: 30,
    color: '#ffffff',
    intensity: 1.2,
    ambientColor: '#404040',
    ambientIntensity: 0.3,
    specular: 0.5,
  });
  assert.ok(litLeft[leftIdx] > litLeft[rightIdx] + 35, 'Light from left must brighten left dome flank');

  // Ridge profile responds to tangent rotation
  const ridge0 = renderTangentNormalStampRgba(32, { ...cfg, profile: 'ridge' }, {
    tangentAngleRad: 0,
    tiltX: 0,
    tiltY: 0,
    pressure: 1,
  });
  const ridge90 = renderTangentNormalStampRgba(32, { ...cfg, profile: 'ridge' }, {
    tangentAngleRad: Math.PI / 2,
    tiltX: 0,
    tiltY: 0,
    pressure: 1,
  });
  const topMid = (6 * 32 + 16) * 4;
  assert.notEqual(ridge0[topMid + 1], ridge90[topMid + 1], 'Ridge normal must rotate with stroke tangent');
});

// 2. Gradient-Map Dynamic Brush Tip (M9.2)
check('M9.2 gradient-map brush tip maps grayscale luminance to FG/BG and multi-stop presets', () => {
  const fg = { r: 240, g: 40, b: 80 };
  const bg = { r: 20, g: 120, b: 250 };
  const fgBgCfg = { ...DEFAULT_GRADIENT_MAP_TIP_V3, enabled: true, mode: 'fg_bg' as const, preset: 'fg_bg' as const };
  const low = sampleGradientTipRgb(0, fg, bg, fgBgCfg);
  const high = sampleGradientTipRgb(1, fg, bg, fgBgCfg);
  assert.equal(low.b, 250);
  assert.equal(high.r, 240);

  const flameCfg = {
    ...DEFAULT_GRADIENT_MAP_TIP_V3,
    enabled: true,
    mode: 'custom' as const,
    preset: 'flame_ember' as const,
    stops: [...GRADIENT_TIP_PRESETS.flame_ember],
  };
  const src = new Uint8ClampedArray([
    30, 30, 30, 200,
    250, 250, 250, 255,
  ]);
  const mapped = applyGradientMapToTipRgba(src, fg, bg, flameCfg);
  // Dark outer pixel maps near deep ember (#7c2d12), bright core maps near pale yellow (#fef9c3)
  assert.ok(mapped[0] > mapped[2], 'Dark ember stop should be reddish');
  assert.ok(mapped[4] > 235 && mapped[5] > 230, 'Bright core stop should be warm bright yellow');
  assert.equal(mapped[3], 200, 'Alpha channel must be preserved');
});

// 3. Dual-Track Color Dynamics + Tilt Modulation (M9.2)
check('M9.2 dual-track color dynamics separates per-stroke fixed shift from per-stamp jitter + tilt', () => {
  const cfg = normalizeColorDynamics({
    scope: 'dual',
    strokeHueJitter: 0.4,
    hueJitter: 0.0,
    hueTilt: 0.25,
  });
  assert.ok(cfg && cfg.scope === 'dual' && cfg.strokeHueJitter === 0.4 && cfg.hueTilt === 0.25);

  const base = { r: 220, g: 80, b: 80 };
  // Two dabs in the same stroke (same strokeRandH, different randH, zero dab jitter) must stay identical!
  const dabA = evaluateColorDynamics(base, null, cfg, {
    pressure: 0.5, tilt: 0, strokeProgress: 0,
    randH: 0.1, randS: 0.5, randL: 0.5, randMix: 0.5,
    strokeRandH: 0.85, strokeRandS: 0.5, strokeRandL: 0.5, strokeRandMix: 0.5,
  });
  const dabB = evaluateColorDynamics(base, null, cfg, {
    pressure: 0.5, tilt: 0, strokeProgress: 0,
    randH: 0.9, randS: 0.5, randL: 0.5, randMix: 0.5,
    strokeRandH: 0.85, strokeRandS: 0.5, strokeRandL: 0.5, strokeRandMix: 0.5,
  });
  assert.deepEqual(dabA, dabB, 'Per-stroke fixed shift must stay stable across dabs within one stroke');

  // Increasing tilt shifts color via hueTilt
  const dabTilted = evaluateColorDynamics(base, null, cfg, {
    pressure: 0.5, tilt: 0.95, strokeProgress: 0,
    randH: 0.1, randS: 0.5, randL: 0.5, randMix: 0.5,
    strokeRandH: 0.85, strokeRandS: 0.5, strokeRandL: 0.5, strokeRandMix: 0.5,
  });
  assert.notDeepEqual(dabA, dabTilted, 'Tilt modulation must shift dab color');

  // Adding per-stamp jitter varies dab-to-dab on top of stroke shift
  const dualCfg = normalizeColorDynamics({ scope: 'dual', strokeHueJitter: 0.2, hueJitter: 0.5 });
  const stamp1 = evaluateColorDynamics(base, null, dualCfg, {
    pressure: 0.5, tilt: 0, strokeProgress: 0,
    randH: 0.05, randS: 0.5, randL: 0.5, randMix: 0.5,
    strokeRandH: 0.7, strokeRandS: 0.5, strokeRandL: 0.5, strokeRandMix: 0.5,
  });
  const stamp2 = evaluateColorDynamics(base, null, dualCfg, {
    pressure: 0.5, tilt: 0, strokeProgress: 0,
    randH: 0.95, randS: 0.5, randL: 0.5, randMix: 0.5,
    strokeRandH: 0.7, strokeRandS: 0.5, strokeRandL: 0.5, strokeRandMix: 0.5,
  });
  assert.notDeepEqual(stamp1, stamp2, 'Per-stamp jitter must vary each dab on top of stroke shift');
});

// 4. Global Stylus Pressure Low-Pass Filter (M9.2)
check('M9.2 global time-aware pressure low-pass filter suppresses hardware spikes', () => {
  // smoothing = 0 passes raw straight through
  assert.equal(stepPressureLowPass(0.2, 0.9, 8, 0), 0.9);
  // smoothing = 0.8 damps sudden spike at 8ms interval
  const damped = stepPressureLowPass(0.5, 0.95, 8, 0.8);
  assert.ok(damped > 0.5 && damped < 0.65, `Expected strongly damped spike, got ${damped}`);

  const lpf = new GlobalPressureLowPassFilter();
  const rawSeries = [0.5, 0.85, 0.45, 0.82, 0.48, 0.8];
  const smoothedSeries = rawSeries.map((p, i) => lpf.filter(p, 100 + i * 8, 0.75));
  const rawJitter = rawSeries.slice(1).reduce((s, v, i) => s + Math.abs(v - rawSeries[i]), 0);
  const smoothJitter = smoothedSeries.slice(1).reduce((s, v, i) => s + Math.abs(v - smoothedSeries[i]), 0);
  assert.ok(smoothJitter < rawJitter * 0.4, `Expected >=60% jitter reduction, raw=${rawJitter.toFixed(3)} smooth=${smoothJitter.toFixed(3)}`);
});

// 5. Kubelka-Munk Real Spectral Wet-Paint & Paper Coupling (M9.3)
check('M9.3 Kubelka-Munk spectral mix: Yellow + Blue = vivid natural Green (not muddy grey)', () => {
  const yellow = { r: 255, g: 235, b: 0 };
  const blue = { r: 0, g: 68, b: 255 };
  const green = mixKubelkaMunkSpectral(yellow, blue, 0.5);
  assert.ok(green.g > green.r + 35 && green.g > green.b + 25, `Yellow+Blue must produce green, got rgb(${green.r},${green.g},${green.b})`);

  const viaBlend = blendPigmentColors(yellow, blue, 0.5, 'kubelka_munk', 1);
  assert.deepEqual(viaBlend, green);
});

check('M9.3 Kubelka-Munk 4D wet-paint & paper grain coupling responds to charge/dilution/wetMix/paper', () => {
  const yellow = { r: 255, g: 230, b: 10 };
  const blue = { r: 10, g: 60, b: 245 };
  const baseCfg = { ...DEFAULT_KUBELKA_WET_PAINT_V3, enabled: true, charge: 0.75, dilution: 0.55, wetMix: 0.8, paperDeposition: 0.7 };

  const wetStep = stepKubelkaWetMix({
    reservoir: null,
    foreground: yellow,
    sampledCanvas: blue,
    sampledAlpha: 1,
    pressure: 0.7,
    strokeDistancePx: 20,
    paperHeight: 0.15, // valley
    config: baseCfg,
  });
  assert.ok(wetStep.dabColor.g > wetStep.dabColor.r && wetStep.dabColor.g > wetStep.dabColor.b,
    `Wet mix of yellow over blue must shift into green, got rgb(${wetStep.dabColor.r},${wetStep.dabColor.g},${wetStep.dabColor.b})`);

  const peakStep = stepKubelkaWetMix({
    reservoir: null,
    foreground: yellow,
    sampledCanvas: blue,
    sampledAlpha: 1,
    pressure: 0.7,
    strokeDistancePx: 20,
    paperHeight: 0.92, // peak
    config: baseCfg,
  });
  assert.ok(wetStep.alphaMultiplier > peakStep.alphaMultiplier, 'High-dilution watercolor should pool richer pigment in paper valleys than peaks');

  const depleted = stepKubelkaWetMix({
    reservoir: wetStep.nextReservoir,
    foreground: yellow,
    sampledCanvas: null,
    sampledAlpha: 0,
    pressure: 0.7,
    strokeDistancePx: 2400,
    paperHeight: 0.5,
    config: baseCfg,
  });
  assert.ok(depleted.remainingCharge < wetStep.remainingCharge, 'Brush charge must deplete along stroke distance');
  assert.ok(samplePaperGrainHeight(12, 34) >= 0 && samplePaperGrainHeight(12, 34) <= 1);
});

// 6. Outline Brush Erase-Preserve (User Requirement)
check('Outline Brush preserveOnErase re-closes outline along newly erased cut without double-outlining', () => {
  const w = 32;
  const h = 32;
  const px = new Uint8Array(w * h * 4);
  // Paint a red square [6..25, 6..25]
  for (let y = 6; y <= 25; y++) {
    for (let x = 6; x <= 25; x++) {
      const i = (y * w + x) * 4;
      px[i] = 230; px[i + 1] = 60; px[i + 2] = 60; px[i + 3] = 255;
    }
  }
  const outline: OutlineSettings = { enabled: true, width: 2, color: '#112233', preserveOnErase: true };
  assert.equal(applyColorOutline(px, w, h, '#e63c3c', outline), true);
  // Verify outer outline pixel exists at (4, 15)
  const outerIdx = (15 * w + 4) * 4;
  assert.equal(px[outerIdx + 3], 255);
  assert.ok(Math.abs(px[outerIdx] - 0x11) <= 2 && Math.abs(px[outerIdx + 2] - 0x33) <= 2);

  // Now simulate erasing a vertical notch into the right half [16..31, 0..31]
  for (let y = 0; y < h; y++) {
    for (let x = 16; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 0;
    }
  }
  // Right cut edge at x=16, y=15 is now transparent
  assert.equal(px[(15 * w + 16) * 4 + 3], 0);

  // Apply preserve-on-erase outline: newly exposed cut at (16, 15) must receive crisp outline colour!
  assert.equal(applyErasePreserveOutline(px, w, h, outline), true);
  const cutEdgeIdx = (15 * w + 16) * 4;
  assert.equal(px[cutEdgeIdx + 3], 255, 'Newly erased cut edge must be re-closed with opaque outline');
  assert.ok(Math.abs(px[cutEdgeIdx] - 0x11) <= 2 && Math.abs(px[cutEdgeIdx + 2] - 0x33) <= 2,
    'Re-closed border must match outline colour');
  // Meanwhile far outside existing outline (x=2, y=15) must NOT be double-outlined
  assert.equal(px[(15 * w + 2) * 4 + 3], 0, 'Existing outline must not be double-outlined');
});

// 7. Presets & EngineV3 normalization & FilterMask helpers
check('M9 built-in v3 presets and filterMask helpers normalize cleanly', () => {
  const ids = new Set(DEFAULT_COMMUNITY_PRESETS.map((p) => p.id));
  assert.ok(ids.has('preset_m9_tangent_normal'));
  assert.ok(ids.has('preset_m9_gradient_petal'));
  assert.ok(ids.has('preset_m9_kubelka_watercolor'));

  assert.equal(isEngineV3Active({ mode: 'tangent_normal' }), true);
  assert.equal(isEngineV3Active({ mode: 'standard', gradientMapTip: { enabled: true } }), true);
  assert.equal(isEngineV3Active({ mode: 'standard', kubelkaWet: { enabled: true } }), true);
  const norm = normalizeBrushEngineV3({ mode: 'tangent_normal', tangentNormal: { strength: 99 } });
  assert.equal(norm.mode, 'tangent_normal');
  assert.equal(norm.tangentNormal.strength, 2.0);

  assert.equal(hasActiveFilterMasks([]), false);
  assert.equal(hasActiveFilterMasks([{ id: '1', kind: 'gaussian', enabled: true, opacity: 1, inverted: false, params: { radius: 5 } }]), true);
  assert.ok(filterMasksCacheKey([{ id: '1', kind: 'gaussian', enabled: true, opacity: 1, inverted: false, params: { radius: 5 } }]).includes('gaussian'));
});

console.log(`\nAll ${passed} v1.9.0 M9 unit checks PASSED.`);
