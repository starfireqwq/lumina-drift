import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { dummyCubeTexture, setFoilSurround, showFoil } from '../src/engine/reference3d/foilMaterial3d';
import { setGlassSurround, showGlass } from '../src/engine/reference3d/glassMaterial3d';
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
  SurroundingReflectionPass,
} from '../src/engine/reference3d/envReflection3d';
import {
  HAND_JOINTS,
  HAND_POSE_IDS,
  MANNEQUIN_FINGER_JOINTS,
  MANNEQUIN_PRESETS,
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
import { applyFigureFingerPose, buildFigureBody, FIGURES, parseFigure } from '../src/engine/reference3d/figures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIGURES_DIR = path.resolve(__dirname, '../public/figures');

// ==================== X1 (29.2): Surrounding Metal / Foil / Glass Reflections ====================

test('X1: foil presets and default material start at surroundReflect = 0 (legacy pixel parity)', () => {
  assert.equal(DEFAULT_SURFACE_MATERIAL.surroundReflect, 0);
  for (const preset of MATERIAL_BRUSH_PRESETS) {
    assert.equal(preset.surroundReflect ?? 0, 0, `preset ${preset.id} must default to 0 surround reflection`);
  }
});

test('X1: glass shares the foil cube, studio layers and cel paint samplers', () => {
  const smooth = new THREE.MeshStandardMaterial(), cel = new THREE.MeshToonMaterial();
  const paint = { bumpMap: new THREE.Texture(), mrMap: new THREE.Texture() };
  const look = { envPreset: 'studio_window' as const, bands: 1.6 };
  const compile = (material: typeof smooth | typeof cel) => {
    const source = material === cel ? THREE.ShaderLib.toon : THREE.ShaderLib.standard;
    const shader = { fragmentShader: source.fragmentShader, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    return shader;
  };
  showGlass({ smooth, cel }, new THREE.Texture(), paint);
  for (const material of [smooth, cel]) {
    const solo = compile(material);
    assert.match(solo.fragmentShader, /uniform samplerCube glassSurround;/);
    assert.match(solo.fragmentShader, /vec4 glassSurroundCone\(/);
    assert.ok(solo.uniforms.glassSurround);
    if (material === cel) assert.equal(solo.uniforms.glassLeaf.value, paint.bumpMap);
  }
  showFoil(smooth, look);
  showFoil(cel, look, { leaf: paint.bumpMap, surf: paint.mrMap });
  for (const material of [smooth, cel]) {
    const { fragmentShader: src, uniforms } = compile(material);
    assert.match(src, /uniform samplerCube foilSurround;/);
    assert.match(src, /return foilSurroundCone\(normalize\(dir\), rough, vec2\(0\.0\)\)/);
    assert.doesNotMatch(src, /glassSurroundCone|uniform samplerCube glassSurround;|glassLeaf|glassSurf/);
    for (const key of ['glassSurround', 'glassLeaf', 'glassSurf', 'foilCreases', 'foilRoom', 'glassRoom']) {
      assert.ok(!(key in uniforms), key);
    }
    assert.ok(uniforms.studioMaps.value.isDataArrayTexture);
    // Reserve map, glow, two shadows, plus gradient or bump/normal/roughness/environment.
    const base = material === cel ? THREE.ShaderLib.toon : THREE.ShaderLib.standard;
    const count = (glsl: string) => (glsl.match(/uniform\s+(?:highp\s+)?sampler\w+\s+\w+;/g) ?? []).length;
    const added = count(src) - count(base.fragmentShader);
    assert.equal(added, material === cel ? 8 : 6);
    assert.ok(added + (material === cel ? 5 : 8) <= 14);
    if (material === cel) {
      assert.match(src, /texture2D\(foilLeaf, vMapUv\)\.b/);
      assert.match(src, /texture2D\(foilSurf, vMapUv\)\.rgb/);
      assert.equal(uniforms.foilSurf.value, paint.mrMap);
      assert.equal(uniforms.foilLeaf.value, paint.bumpMap);
    }
  }
});

test('X1: disabling surround clears both active samplers and their strengths', () => {
  const cube = new THREE.CubeTexture();
  const material = new THREE.MeshStandardMaterial();
  const foil = { foilSurround: { value: dummyCubeTexture() }, foilSurroundMix: { value: 0 } };
  material.userData.foil = foil;
  const glass = { glassSurround: { value: dummyCubeTexture() }, glassSurroundMix: { value: 0 } };
  for (const off of [0, 0.0005, -1, NaN]) {
    setFoilSurround(material, cube, 0.8);
    setGlassSurround(glass, cube, 0.8);
    assert.equal(foil.foilSurroundMix.value, 0.8);
    assert.equal(glass.glassSurroundMix.value, 0.8);
    assert.equal(foil.foilSurround.value, cube);
    assert.equal(glass.glassSurround.value, cube);
    setFoilSurround(material, cube, off);
    setGlassSurround(glass, cube, off);
    assert.equal(foil.foilSurroundMix.value, 0);
    assert.equal(glass.glassSurroundMix.value, 0);
    assert.equal(foil.foilSurround.value, dummyCubeTexture());
    assert.equal(glass.glassSurround.value, dummyCubeTexture());
  }
  material.dispose();
  cube.dispose();
});

test('X1: all six faces capture linear light with bounded near planes and restore tone mapping', () => {
  for (const hdr of [true, false]) {
    const pass = new SurroundingReflectionPass();
    const scene = new THREE.Scene();
    const root = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(root);
    let target: THREE.WebGLCubeRenderTarget | null = null;
    const planes: number[] = [];
    const renderer = {
      capabilities: { isWebGL2: true }, extensions: { has: () => hdr },
      coordinateSystem: THREE.WebGLCoordinateSystem, xr: { enabled: false },
      toneMapping: THREE.ACESFilmicToneMapping, autoClear: false,
      getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (rt: THREE.WebGLCubeRenderTarget | null) => { target = rt; },
      getClearColor: () => new THREE.Color(), getClearAlpha: () => 1, setClearColor() {},
      render(_scene: THREE.Scene, face: THREE.PerspectiveCamera) {
        assert.equal(this.toneMapping, THREE.NoToneMapping);
        assert.equal(root.visible, false);
        assert.equal(target?.texture.type, hdr ? THREE.HalfFloatType : THREE.UnsignedByteType);
        assert.equal(target?.texture.colorSpace, THREE.LinearSRGBColorSpace);
        planes.push(face.near);
      },
    };
    for (const scale of [0.01, 1, 10]) {
      root.scale.setScalar(scale);
      pass.prepare(renderer as unknown as THREE.WebGLRenderer, scene, new THREE.Vector3(),
        [{ id: 'box', root, materials: [], strength: 1 }], { size: 64, sceneSignature: 'room' });
      assert.equal(renderer.toneMapping, THREE.ACESFilmicToneMapping);
      assert.equal(root.visible, true);
      assert.equal(scene.children.length, 1);
    }
    assert.deepEqual(planes, [0.06, Math.sqrt(3) * 0.11, 0.45].flatMap(near => Array(6).fill(near)));
    pass.dispose();
    root.geometry.dispose();
    root.material.dispose();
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
  assert.ok([lod05, lod30, lod70].every(lod => lod >= 0 && lod <= 6));
  assert.equal(computeSurroundLod(-1), 0);
  assert.equal(computeSurroundLod(NaN), 0);
  assert.equal(computeSurroundLod(2), Math.log2(49));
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
    const strongFinger = new Int8Array(n).fill(-1);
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
          if (b >= 19 && w >= 80) strongFinger[i] = Math.floor((b - 19) / 3);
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
    // A vertex may be clean in isolation but pull an adjacent finger's surface.
    let crossFingerTris = 0;
    const { triangles } = parsed;
    for (let i = 0; i < triangles.length; i += 3) {
      let first = -1;
      for (let k = 0; k < 3; k++) {
        const f = strongFinger[triangles[i + k]];
        if (f < 0) continue;
        if (first >= 0 && first !== f) {
          crossFingerTris++;
          break;
        }
        first = f;
      }
    }
    assert.equal(crossFingerTris, 0, `${name}: triangles spanning different fingers at weight >= 80`);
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

// Exercise the same local quaternion composition used by the renderer, including
// ARM_DROP and the chibi presets' rescaled bind positions.
test('X2: nine rigged bodies curl toward the palm, extend and mirror through the full FK chain', () => {
  const digits = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  const presets = MANNEQUIN_PRESETS.filter(id => FIGURES[id]);
  assert.equal(presets.length, 9);
  for (const id of presets) {
    const name = FIGURES[id]!.file;
    const buf = fs.readFileSync(path.join(FIGURES_DIR, name + '.bin'));
    const asset = parseFigure(Uint8Array.from(buf).buffer);
    const upper = asset.joints[6], elbow = asset.joints[7];
    assert.ok(Math.abs(upper.z - elbow.z) < upper.distanceTo(elbow) * 0.2, name + ' arm alignment');
    const material = new THREE.MeshBasicMaterial();
    const rig = buildFigureBody(id, { ...asset, texture: null, clay: null, lines: null }, undefined, material);
    const joints = rig.fingerJoints;
    assert.equal(joints.size, 30);
    const curls: Record<string, number> = {};
    for (const fp of asset.fingers) {
      const { group, restQuat } = joints.get(fp.name)!;
      assert.notEqual(group.quaternion, restQuat);
      assert.ok(Math.abs(restQuat.length() - 1) < 1e-8);
      assert.ok(group.quaternion.equals(restQuat));
      const parentQ = fp.parent >= 19
        ? new THREE.Quaternion(...asset.fingers[fp.parent - 19].quat).normalize()
        : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1),
          THREE.MathUtils.degToRad(fp.parent === 8 ? 80 : -80));
      const expected = parentQ.invert().multiply(new THREE.Quaternion(...fp.quat).normalize());
      assert.ok(restQuat.angleTo(expected) < 1e-6, name + fp.name);
      curls[fp.name.slice(0, -1)] = fp.restCurl!;
    }
    rig.body.updateMatrixWorld(true);
    rig.updateSkin();
    const joint = (key: string) => joints.get(key)!.group;
    const world = (key: string) => joint(key).getWorldPosition(new THREE.Vector3());
    // Measure distal length from the actual skinned fingertip vertices. Use
    // the same probe for both sides so mesh asymmetry cannot mask rig drift.
    const lengths = digits.map((digit, f) => {
      const distal = joint(digit + '3L');
      let length = 0;
      const positions = rig.mesh.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        if (asset.skinIndex[i * 4] !== 21 + f * 3) continue;
        const p = new THREE.Vector3().fromBufferAttribute(positions, i);
        length = Math.max(length, distal.worldToLocal(p).y);
      }
      assert.ok(length > 0, name + digit);
      return length;
    });
    const tips = (side: string) => digits.map((d, i) =>
      joint(d + '3' + side).localToWorld(new THREE.Vector3(0, lengths[i], 0)));
    const rest = tips('L');
    const wrist = rig.joints.get('handL')!.getWorldPosition(new THREE.Vector3());
    const roots = digits.map(d => world(d + '1L'));
    const along = roots[2].clone().sub(wrist).normalize();
    const across = roots[4].clone().sub(roots[1]).normalize();
    const normal = across.clone().cross(along).normalize();
    const palm = wrist.clone().lerp(roots[2], 0.6);
    const span = roots[2].distanceTo(wrist);
    for (const gesture of ['fist', 'peace', 'point', 'hold_pen', 'open', 'relaxed']) {
      const left = applyHandPresetToFingerPose(undefined, gesture, 'L', curls);
      const pose = applyHandPresetToFingerPose(left, gesture, 'R', curls);
      for (const key of MANNEQUIN_FINGER_JOINTS) {
        const delta = pose?.[key];
        if (delta) assert.deepEqual(clampJointRotation(key, delta, true), delta, name + gesture + key);
      }
      applyFigureFingerPose(joints, pose);
      rig.body.updateMatrixWorld(true);
      const l = tips('L'), r = tips('R');
      for (const [key, { group }] of joints) {
        assert.ok(Math.abs(group.matrixWorld.determinant() - 1) < 1e-6);
        if (key.endsWith('L')) {
          const mirror = new THREE.Matrix4().makeScale(-1, 1, 1);
          const expected = mirror.clone().multiply(group.matrixWorld).multiply(mirror);
          const actual = joint(key.slice(0, -1) + 'R').matrixWorld;
          assert.ok(actual.elements.every((x, i) => Math.abs(x - expected.elements[i]) < 1e-4));
        }
      }
      for (let i = 0; i < digits.length; i++) {
        const label = [name, gesture, digits[i]].join(' ');
        assert.ok(l[i].clone().setX(-l[i].x).distanceTo(r[i]) < 1e-4, label);
        if (gesture === 'relaxed') assert.ok(l[i].distanceTo(rest[i]) < 1e-7, label);
        if (!i || !['fist', 'peace', 'point'].includes(gesture)) continue;
        const offset = l[i].clone().sub(roots[i]);
        const length = rest[i].distanceTo(roots[i]);
        if (i <= (gesture === 'peace' ? 2 : gesture === 'point' ? 1 : 0)) {
          assert.ok(offset.dot(along) > length * 0.85, label + ' extended');
        } else {
          assert.ok(l[i].distanceTo(palm) < rest[i].distanceTo(palm) * 0.7, label + ' folded');
          assert.ok(offset.dot(normal) > length * 0.06, label + ' inward');
          assert.ok(Math.abs(offset.dot(across)) < length * 0.25, label + ' sideways');
          if (gesture !== 'fist') assert.ok(l[i].distanceTo(palm) < l[1].distanceTo(palm), label);
          if (gesture === 'peace') assert.ok(l[i].distanceTo(palm) < l[2].distanceTo(palm), label);
        }
      }
      if (gesture === 'peace') assert.ok(l[1].distanceTo(l[2]) > rest[1].distanceTo(rest[2]) + span * 0.2);
      if (gesture === 'hold_pen') {
        const gap = l[0].distanceTo(l[1]) / span;
        assert.ok(gap > 0.08 && gap < 0.26, name + ' pinch');
      }
      if (gesture === 'open') {
        const angle = THREE.MathUtils.radToDeg(l[0].clone().sub(wrist).angleTo(along));
        assert.ok(angle > 43 && angle < 56, name + ' thumb spread');
      }
      if (gesture === 'fist' || gesture === 'peace') {
        const finger = gesture === 'fist' ? 'middle' : 'ring';
        const segment = new THREE.Line3(world(finger + '2L'), world(finger + '3L'));
        const contact = segment.closestPointToPoint(l[0], true, new THREE.Vector3());
        assert.ok(l[0].distanceTo(contact) < span * 0.19, name + ' opposition');
      }
    }
    rig.mesh.geometry.dispose();
    material.dispose();
  }
});
