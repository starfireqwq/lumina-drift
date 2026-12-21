import assert from 'node:assert/strict';
import {
  computeLargeBrushGuardSpacing,
  DEFAULT_DYNAMIC_SPRING_V3,
  DynamicSpringSolver,
  normalizeBrushEngineV3,
  normalizeDynamicSpringV3,
} from '@atelier/shared';
import {
  getBrushExperienceState,
  resetBrushExperienceState,
  setBrushCursorShowTilt,
  setBrushCursorStyle,
  setBrushEraseMode,
  setLargeBrushGuard,
  toggleBrushEraseMode,
  toggleFavoriteBrushId,
} from '../src/engine/brushExperiencePrefs';
import {
  buildParametricOutlinePath,
  computeCursorRotationDeg,
  resolveCursorOutlineSpec,
} from '../src/components/workspace/BrushOutlineCursor';
import { DEFAULT_BRUSH_PROPERTIES } from '../src/engine/brushPreviewProfile';

// 1. Dynamic Spring-Mass solver stability & smoothing
const springCfg = normalizeDynamicSpringV3({ enabled: true, mass: 0.6, drag: 0.72 });
assert.equal(springCfg.enabled, true);
assert.ok(springCfg.mass >= 0.05 && springCfg.mass <= 1);
assert.ok(springCfg.drag >= 0.15 && springCfg.drag <= 0.98);

const solver = new DynamicSpringSolver(springCfg);
const start = solver.reset(0, 0, 0);
assert.equal(start.x, 0);
assert.equal(start.y, 0);

// Feed jittery zigzag input along x axis; spring trajectory must stay bounded and smooth
let maxAbsY = 0;
let lastSample = start;
for (let i = 1; i <= 40; i++) {
  const targetX = i * 8;
  const targetY = (i % 2 === 0 ? 1 : -1) * 14;
  lastSample = solver.step(targetX, targetY, i * 8);
  assert.ok(Number.isFinite(lastSample.x) && Number.isFinite(lastSample.y), 'spring step must remain finite');
  maxAbsY = Math.max(maxAbsY, Math.abs(lastSample.y));
}
assert.ok(maxAbsY < 10, `spring should dampen rapid zigzag jitter (got maxAbsY=${maxAbsY.toFixed(2)})`);
assert.ok(lastSample.x > 180 && lastSample.x <= 325, `spring should follow forward sweep (got x=${lastSample.x.toFixed(2)})`);

const settled = solver.settle(320, 0, 8);
assert.ok(settled.length > 0, 'settle should generate converging tail samples');
assert.ok(
  Math.hypot(320 - settled[settled.length - 1].x, settled[settled.length - 1].y) <
    Math.hypot(320 - lastSample.x, lastSample.y),
  'settle should move closer to release point',
);

// 2. Large-brush performance guard spacing curve
assert.equal(computeLargeBrushGuardSpacing(120, 0.05, true), 0.05, 'below 220px keeps exact base spacing');
assert.equal(computeLargeBrushGuardSpacing(600, 0.05, false), 0.05, 'disabled guard keeps base spacing');
const guard300 = computeLargeBrushGuardSpacing(300, 0.05, true);
const guard800 = computeLargeBrushGuardSpacing(800, 0.05, true);
assert.ok(guard300 >= 0.14 && guard800 > guard300 && guard800 <= 0.35, `guard spacing ramps smoothly (${guard300} -> ${guard800})`);
assert.equal(computeLargeBrushGuardSpacing(800, 0.5, true), 0.5, 'never shrinks user spacing larger than guard floor');

// 3. BrushEngineV3Config normalization includes dynamicSpring
const normV3 = normalizeBrushEngineV3({ mode: 'bristle', dynamicSpring: { enabled: true, mass: 2, drag: 0 } });
assert.equal(normV3.dynamicSpring.enabled, true);
assert.equal(normV3.dynamicSpring.mass, 1);
assert.equal(normV3.dynamicSpring.drag, 0.15);
const defaultV3 = normalizeBrushEngineV3(undefined);
assert.deepEqual(defaultV3.dynamicSpring, DEFAULT_DYNAMIC_SPRING_V3);

// 4. Brush experience prefs store
resetBrushExperienceState();
assert.equal(getBrushExperienceState().cursorStyle, 'outline');
assert.equal(getBrushExperienceState().brushEraseMode, false);
setBrushCursorStyle('crosshair');
assert.equal(getBrushExperienceState().cursorStyle, 'crosshair');
setBrushCursorShowTilt(false);
assert.equal(getBrushExperienceState().cursorShowTilt, false);
setLargeBrushGuard(false);
assert.equal(getBrushExperienceState().largeBrushGuard, false);
toggleBrushEraseMode();
assert.equal(getBrushExperienceState().brushEraseMode, true);
setBrushEraseMode(false);
assert.equal(getBrushExperienceState().brushEraseMode, false);
toggleFavoriteBrushId('preset_ink_pen');
assert.deepEqual(getBrushExperienceState().favoriteBrushIds, ['preset_ink_pen']);
toggleFavoriteBrushId('preset_ink_pen');
assert.deepEqual(getBrushExperienceState().favoriteBrushIds, []);
resetBrushExperienceState();

// 5. Real brush outline cursor spec & rotation math
const starSpec = resolveCursorOutlineSpec({
  ...DEFAULT_BRUSH_PROPERTIES,
  tipAngle: 15,
  engineV3: {
    mode: 'standard',
    parametricTip: { enabled: true, shape: 'star', spikes: 6, spikeRatio: 0.45, ratio: 0.7 },
  },
});
assert.equal(starSpec.shape, 'star');
assert.equal(starSpec.spikes, 6);
assert.equal(starSpec.roundness, 0.7);
const starPath = buildParametricOutlinePath(starSpec);
assert.ok(starPath.startsWith('M ') && starPath.endsWith('Z') && starPath.includes('L '), 'star outline SVG path valid');

assert.equal(computeCursorRotationDeg({ baseAngleDeg: 15, showTilt: false, tiltX: 30, tiltY: 30 }), 15);
assert.equal(computeCursorRotationDeg({ baseAngleDeg: 10, showTilt: true, barrelRollDeg: 45 }), 55);
assert.equal(computeCursorRotationDeg({ baseAngleDeg: 10, showTilt: true, twist: 30 }), 40);
const tiltRot = computeCursorRotationDeg({ baseAngleDeg: 0, showTilt: true, tiltX: 0, tiltY: 20 });
assert.ok(Math.abs(tiltRot - 90) < 0.01, `expected ~90 deg tilt angle, got ${tiltRot}`);

console.log('M5 brush experience & dynamic spring checks passed.');
