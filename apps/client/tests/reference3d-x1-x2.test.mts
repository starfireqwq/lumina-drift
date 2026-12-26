import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRoom3DMessage } from '@atelier/shared';
import {
  DEFAULT_SURFACE_MATERIAL,
  MATERIAL_BRUSH_PRESETS,
} from '../src/engine/materialBrush';
import {
  buildSurroundSceneSignature,
  computeSurroundLod,
  resolveSurroundStrength,
  shouldCaptureSurround,
} from '../src/engine/reference3d/envReflection3d';
import {
  HAND_JOINTS,
  HAND_POSE_IDS,
  MANNEQUIN_FINGER_JOINTS,
  applyHandPresetToFingerPose,
  createDefaultScene,
  createMannequin,
  mirrorFingerPose,
  normalizeFingerPose,
  normalizeObject,
  normalizeScene3D,
  resetHandFingerPose,
  sharedScene3D,
} from '../src/engine/reference3d/scene3d';
import {
  applyMannequinFingerWithSymmetry,
  clampJointRotation,
  getSubJointLimits,
  mirrorFingerJointId,
} from '../src/engine/reference3d/jointConstraints';
import {
  captureScene3DKeyframe,
  evaluateScene3DAtFrame,
  upsertScene3DKeyframe,
} from '../src/engine/reference3d/scene3dKeyframes';
import { parseFigure } from '../src/engine/reference3d/figures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIGURES_DIR = path.resolve(__dirname, '../public/figures');

// ==================== X1 (29.2): Surrounding Metal / Foil / Glass Reflections ====================

test('X1: foil presets and default material start at surroundReflect = 0 (legacy pixel parity)', () => {
  assert.equal(DEFAULT_SURFACE_MATERIAL.surroundReflect, 0);
  for (const preset of MATERIAL_BRUSH_PRESETS) {
    assert.equal(preset.surroundReflect ?? 0, 0, `preset ${preset.id} must default to 0 surround reflection`);
  }
});

test('X1: resolveSurroundStrength, roughness LOD blur progression, and drag capture caching', () => {
  assert.equal(resolveSurroundStrength(undefined, true), 0);
  assert.equal(resolveSurroundStrength(0, true), 0);
  assert.equal(resolveSurroundStrength(0.8, false), 0);
  assert.equal(resolveSurroundStrength(0.75, true), 0.75);
  assert.equal(resolveSurroundStrength(1.8, true), 1);

  // Roughness 0.05 < 0.3 < 0.7 produces strictly increasing mipmap LOD blur
  const lod05 = computeSurroundLod(0.05);
  const lod30 = computeSurroundLod(0.3);
  const lod70 = computeSurroundLod(0.7);
  assert.ok(lod05 < lod30 && lod30 < lod70, `expected monotonic LOD: ${lod05}, ${lod30}, ${lod70}`);

  // Dragging reuses cached cubemap; releasing when signature changes re-captures
  assert.equal(shouldCaptureSurround({ hasCached: false, lastSignature: '', nextSignature: 's1', interactive: true, force: false }), true);
  assert.equal(shouldCaptureSurround({ hasCached: true, lastSignature: 's1', nextSignature: 's2', interactive: true, force: false }), false);
  assert.equal(shouldCaptureSurround({ hasCached: true, lastSignature: 's1', nextSignature: 's2', interactive: false, force: false }), true);
  assert.equal(shouldCaptureSurround({ hasCached: true, lastSignature: 's2', nextSignature: 's2', interactive: false, force: false }), false);

  const sigA = buildSurroundSceneSignature(
    [{ id: 'cube1', visible: true, position: [1, 0, -4], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#ef4444', paintRevision: 0 }],
    'light1',
  );
  const sigB = buildSurroundSceneSignature(
    [{ id: 'cube1', visible: true, position: [1.5, 0, -4], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#ef4444', paintRevision: 0 }],
    'light1',
  );
  assert.notEqual(sigA, sigB);
});

test('X1: room-3d Paint3DHead preserves optional foil.surround and omits it at 0', () => {
  const msgWith = normalizeRoom3DMessage({
    t: 'paint',
    layerId: null,
    head: { objId: 'obj1', size: 1024, blank: false, foil: { envPreset: 'studio_window', bands: 1.6, surround: 0.65 }, fill: {} },
    data: new Uint8Array(0),
  });
  assert.ok(msgWith && msgWith.t === 'paint');
  assert.equal(msgWith.head.foil?.surround, 0.65);

  const msgZero = normalizeRoom3DMessage({
    t: 'paint',
    layerId: null,
    head: { objId: 'obj1', size: 1024, blank: false, foil: { envPreset: 'studio_window', bands: 1.6, surround: 0 }, fill: {} },
    data: new Uint8Array(0),
  });
  assert.ok(msgZero && msgZero.t === 'paint');
  assert.equal(msgZero.head.foil?.surround, undefined);

  // Scene3DLight.surroundReflections omitted in legacy files (enabled by default), false preserved
  const legacyScene = normalizeScene3D({ version: 1, objects: [], light: {} });
  assert.equal(legacyScene.light.surroundReflections, undefined);
  const disabledScene = normalizeScene3D({ version: 1, objects: [], light: { surroundReflections: false } });
  assert.equal(disabledScene.light.surroundReflections, false);
});

// ==================== X2 (29.3): Figure Rig Calibration, Weights & 30 Finger Joints ====================

test('X2: all 9 mannequin .bin files have 19 symmetric joints, 30 finger joints, valid weights and zero cross-limb leaks', () => {
  const names = ['shino', 'shibu', 'vita', 'female', 'fumiriya', 'hoodie', 'male', 'twintail', 'vivi'];
  for (const name of names) {
    const buf = fs.readFileSync(path.join(FIGURES_DIR, `${name}.bin`));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const parsed = parseFigure(ab);

    assert.equal(parsed.joints.length, 19, `${name}: expected 19 core joints`);
    assert.equal(parsed.fingers.length, 30, `${name}: expected 30 finger joints (15L + 15R)`);

    // Verify strict L/R symmetry of core limb joints
    for (const [li, ri] of [[5, 9], [6, 10], [7, 11], [8, 12], [13, 16], [14, 17], [15, 18]]) {
      const l = parsed.joints[li], r = parsed.joints[ri];
      assert.ok(Math.abs(l.x + r.x) < 1e-3, `${name}: joint ${li}/${ri} X symmetry broken`);
      assert.ok(Math.abs(l.y - r.y) < 1e-3, `${name}: joint ${li}/${ri} Y symmetry broken`);
      assert.ok(Math.abs(l.z - r.z) < 1e-3, `${name}: joint ${li}/${ri} Z symmetry broken`);
    }

    // Verify finger names & parent indices
    for (let i = 0; i < 30; i++) {
      assert.equal(parsed.fingers[i].name, MANNEQUIN_FINGER_JOINTS[i]);
      const p = parsed.fingers[i].parent;
      assert.ok(p >= 0 && p < 49, `${name}: invalid parent ${p} for ${parsed.fingers[i].name}`);
    }

    // Verify per-vertex weight invariants: max 4 bones, sum === 255, zero cross-limb or cross-finger leaks
    const n = parsed.positions.length / 3;
    let fingerVertsL = 0;
    let fingerVertsR = 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const bones: number[] = [];
      for (let s = 0; s < 4; s++) {
        const w = parsed.skinWeight[i * 4 + s];
        if (w > 0) {
          sum += w;
          const b = parsed.skinIndex[i * 4 + s];
          assert.ok(b < 49, `${name}: bone index out of range ${b}`);
          bones.push(b);
        }
      }
      assert.equal(sum, 255, `${name}: vertex ${i} weight sum ${sum} !== 255`);
      const hasLegL = bones.some((b) => b === 13 || b === 14 || b === 15);
      const hasLegR = bones.some((b) => b === 16 || b === 17 || b === 18);
      assert.equal(hasLegL && hasLegR, false, `${name}: vertex ${i} mixes left & right leg`);
      const hasArmL = bones.some((b) => (b >= 5 && b <= 8) || (b >= 19 && b <= 33));
      const hasArmR = bones.some((b) => (b >= 9 && b <= 12) || (b >= 34 && b <= 48));
      assert.equal(hasArmL && hasArmR, false, `${name}: vertex ${i} mixes left & right arm`);
      const fingerGroups = new Set<string>();
      for (const b of bones) {
        if (b >= 19 && b <= 33) { fingerGroups.add(`L${Math.floor((b - 19) / 3)}`); fingerVertsL++; }
        if (b >= 34 && b <= 48) { fingerGroups.add(`R${Math.floor((b - 34) / 3)}`); fingerVertsR++; }
      }
      assert.ok(fingerGroups.size <= 1, `${name}: vertex ${i} mixes two different fingers`);
    }
    assert.ok(fingerVertsL >= 500 && fingerVertsR >= 500, `${name}: expected rich finger vertex bindings (${fingerVertsL}/${fingerVertsR})`);
  }
});

test('X2: independent L/R hand gestures, symmetry mirroring, anatomical limits, legacy compat & keyframes', () => {
  // Legacy object without fingerPose stays unchanged & omits fingerPose
  const legacyObj = normalizeObject({
    id: 'm1', kind: 'mannequin', name: 'M', position: [0, 0, -4], rotation: [0, 0, 0], scale: [1, 1, 1],
    color: '#c8ccd4', visible: true, mannequinPreset: 'anime_girl_standard', pose: { upperArmL: [15, 0, 20] },
  });
  assert.ok(legacyObj);
  assert.equal(legacyObj.fingerPose, undefined);
  assert.deepEqual(legacyObj.pose?.upperArmL, [15, 0, 20]);

  // Apply fist to left hand only, peace to right hand only -> both coexist independently
  let fp = applyHandPresetToFingerPose(undefined, 'fist', 'L');
  assert.ok(fp && fp.index1L && fp.index1L[0] > 70);
  assert.equal(fp.index1R, undefined);
  fp = applyHandPresetToFingerPose(fp, 'peace', 'R');
  assert.ok(fp && fp.index1L && fp.index1L[0] > 70);
  assert.ok(fp && fp.ring1R && fp.ring1R[0] > 70);
  assert.ok(fp && fp.index1R && fp.index1R[0] < 10);

  // All 6 gesture presets apply cleanly (relaxed resets back to undefined; 5 active gestures produce calibrated rotations)
  assert.equal(applyHandPresetToFingerPose(fp, 'relaxed', 'L')?.index1L, undefined);
  for (const gid of HAND_POSE_IDS.filter((id) => id !== 'relaxed')) {
    const applied = applyHandPresetToFingerPose(undefined, gid, 'L');
    assert.ok(applied && Object.keys(applied).length > 0, `gesture ${gid} should produce rotations`);
  }

  // Reset only left hand leaves right hand intact
  const resetL = resetHandFingerPose(fp, 'L');
  assert.equal(resetL?.index1L, undefined);
  assert.ok(resetL?.ring1R);

  // Mirror finger pose swaps L <-> R and flips Y/Z
  const mirrored = mirrorFingerPose({ index1L: [40, 12, -14] });
  assert.deepEqual(mirrored?.index1R, [40, -12, 14]);
  assert.equal(mirrored?.index1L, undefined);

  // Anatomical limits allow mannequin fingers to straighten natural rest curl while preserving hand_15joint limits
  assert.deepEqual(getSubJointLimits('index2'), { x: [-5, 105], y: [-5, 5], z: [-5, 5] });
  assert.deepEqual(clampJointRotation('index2L', [150, 30, -30], true), [115, 5, -5]);
  assert.deepEqual(clampJointRotation('index2L', [-25, 0, 0], true), [-25, 0, 0]);

  // Symmetry helper mirrors left finger edit onto right finger
  assert.equal(mirrorFingerJointId('middle2L'), 'middle2R');
  const symFp = applyMannequinFingerWithSymmetry(undefined, 'index1L', [60, 10, -15], { symmetry: true, anatomicalLimits: true });
  assert.deepEqual(symFp.index1L, [60, 10, -15]);
  assert.deepEqual(symFp.index1R, [60, -10, 15]);

  // Keyframe capture & midpoint interpolation include fingerPose; sharedScene3D preserves fingerPose
  const scene = createDefaultScene(1280, 720);
  const m = createMannequin([0, 0, -4], 'Girl', 'anime_girl_standard');
  m.fingerPose = applyHandPresetToFingerPose(undefined, 'open', 'L');
  scene.objects = [m];
  const kf0 = captureScene3DKeyframe(scene, 0, 'linear');
  m.fingerPose = applyHandPresetToFingerPose(undefined, 'fist', 'L');
  const kf10 = captureScene3DKeyframe(scene, 10, 'linear');
  scene.keyframes = upsertScene3DKeyframe(upsertScene3DKeyframe([], kf0), kf10);

  const mid = evaluateScene3DAtFrame(scene, 5);
  const midIdx = mid.objects[0].fingerPose?.index1L;
  assert.ok(midIdx && midIdx[0] > 30 && midIdx[0] < 50, `expected interpolated index1L near 40°, got ${JSON.stringify(midIdx)}`);

  // Room sync round-trip preserves fingerPose & omits zero entries
  const shared = sharedScene3D(scene);
  const restored = normalizeScene3D(shared);
  assert.deepEqual(restored.objects[0].fingerPose?.index1L, m.fingerPose?.index1L);
  assert.equal(normalizeFingerPose({ index1L: [0, 0, 0] }), undefined);
  assert.equal(HAND_JOINTS.length, 15);
  assert.equal(MANNEQUIN_FINGER_JOINTS.length, 30);
});
