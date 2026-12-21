/**
 * v1.9.0 M3 Automated Logic & Contract Verification:
 *  - Independent 3D layers (`layerType: 'scene3d'`), metadata sanitization, default reference-only export filter
 *  - Multi-3D-layer isolated scene storage, per-layer undo stacks & .lumina archive entry naming
 *  - 10 Anime/Stylized body archetypes + 7-axis parametric bodyShape + 18 poses / 15-joint hand / posable cat
 *  - Dual-track CC0 3D scene library (6 built-in decomposable scenes + auto wall-cull roles + online SHA-256 verification)
 *  - On-canvas joint constraints (anatomical limits, single-axis lock, symmetry, near-first picking, screen-adaptive radius)
 */
import assert from 'node:assert/strict';
import { LAYER_TYPES, sanitizeLayerMetaForType, type LayerModel } from '@atelier/shared';
import {
  CAT_POSES,
  HAND_POSES,
  MANNEQUIN_JOINTS,
  MANNEQUIN_POSES,
  MANNEQUIN_PRESETS,
  POSE_IDS,
  PROP_KINDS,
  createMannequin,
  normalizeObject,
  normalizeScene3D,
} from '../src/engine/reference3d/scene3d';
import {
  layerSceneEntryName,
  parseLayerSceneEntryName,
  scene3dStore,
  hashBytes,
} from '../src/engine/reference3d/scene3dStore';
import { BODY_ARCHETYPES } from '../src/engine/reference3d/animeBodies';
import { BUILTIN_SCENES, BUILTIN_SCENE_IDS, buildBuiltinSceneObjects } from '../src/engine/reference3d/sceneLibrary';
import { downloadAndVerifyCC0Asset, parseCC0CatalogIndex, verifySha256 } from '../src/engine/reference3d/cc0Catalog';
import {
  adaptiveJointHandleRadius,
  applyJointDragDelta,
  applyMannequinJointWithSymmetry,
  clampJointRotation,
  pickNearestJointHandle,
} from '../src/engine/reference3d/jointConstraints';
import { isReferenceOnly3DLayer } from '../src/engine/layerComposite';

async function main() {
  // 1. Independent 3D layer type & metadata sanitization
  assert.ok(LAYER_TYPES.includes('scene3d'), 'LAYER_TYPES must include scene3d');
  const metaOk = sanitizeLayerMetaForType('scene3d', {
    scene3d: { sceneKey: 'k1', includeInExport: false, style: 'lineart', cacheVersion: 2 },
  });
  assert.equal(metaOk.ok, true);
  assert.equal(metaOk.meta?.scene3d?.includeInExport, false);
  assert.equal(metaOk.meta?.scene3d?.style, 'lineart');

  const metaStripped = sanitizeLayerMetaForType('raster', {
    scene3d: { sceneKey: 'k1', includeInExport: true },
  });
  assert.equal(metaStripped.ok, true);
  assert.equal(metaStripped.meta?.scene3d, undefined, 'Non-scene3d layers must strip meta.scene3d');

  // Default reference-only export exclusion
  assert.equal(
    isReferenceOnly3DLayer({ layerType: 'scene3d', meta: { scene3d: { sceneKey: 'k1' } } } as LayerModel),
    true,
    '3D layer defaults to reference-only (excluded from exports)',
  );
  assert.equal(
    isReferenceOnly3DLayer({ layerType: 'scene3d', meta: { scene3d: { sceneKey: 'k1', includeInExport: true } } } as LayerModel),
    false,
    '3D layer with includeInExport=true participates in exports',
  );
  assert.equal(
    isReferenceOnly3DLayer({ layerType: 'raster', meta: null } as LayerModel),
    false,
  );

  // 2. Multi-3D-layer store isolation & .lumina entry names
  scene3dStore.open('canvas_m3_test', 1920, 1080);
  scene3dStore.setActiveLayer('layer_3d_a');
  scene3dStore.update((d) => {
    d.objects = [createMannequin([0, 0, -4], 'GirlA', 'anime_girl_tall')];
  });
  scene3dStore.setActiveLayer('layer_3d_b');
  scene3dStore.update((d) => {
    d.objects = [createMannequin([1, 0, -3], 'BoyB', 'anime_boy_athletic')];
  });
  assert.equal(scene3dStore.getForLayer('layer_3d_a').objects[0]?.mannequinPreset, 'anime_girl_tall');
  assert.equal(scene3dStore.getForLayer('layer_3d_b').objects[0]?.mannequinPreset, 'anime_boy_athletic');
  assert.equal(parseLayerSceneEntryName(layerSceneEntryName('layer_3d_a')), 'layer_3d_a');
  assert.equal(parseLayerSceneEntryName('scene3d/scene.json'), null);

  // Legacy upgrade: objects without mannequinPreset normalize to classic block_figure without losing data
  const legacyObj = normalizeObject({ id: 'old1', kind: 'mannequin', name: 'Old', position: [0, 0, -4], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(legacyObj?.mannequinPreset, 'block_figure');

  // 3. 10 Anime/stylized body archetypes + 7-axis parametric bodyShape + 18 poses
  assert.equal(MANNEQUIN_PRESETS.length, 10, 'Expected 10 mannequin body presets');
  for (const preset of MANNEQUIN_PRESETS) {
    const spec = BODY_ARCHETYPES[preset];
    assert.ok(spec, `Missing archetype spec for ${preset}`);
    assert.ok(spec.targetHeight >= 0.85 && spec.targetHeight <= 1.95, `Height out of scale for ${preset}`);
    assert.ok(spec.headRatio >= 2 && spec.headRatio <= 8.5, `Head ratio out of range for ${preset}`);
  }
  const shaped = normalizeScene3D({
    objects: [{
      id: 'm1',
      kind: 'mannequin',
      name: 'CurvyGirl',
      mannequinPreset: 'anime_girl_curvy',
      bodyShape: { height: 1.12, shoulderWidth: 0.92, chestDepth: 1.35, waistWidth: 0.82, hipWidth: 1.25 },
      position: [0, 0, -4],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }],
  });
  assert.equal(shaped.objects[0].mannequinPreset, 'anime_girl_curvy');
  assert.equal(shaped.objects[0].bodyShape?.chestDepth, 1.35);

  assert.ok(POSE_IDS.length >= 18, `Expected 18+ poses, got ${POSE_IDS.length}`);
  for (const pid of POSE_IDS) {
    const pose = MANNEQUIN_POSES[pid];
    for (const [j, rot] of Object.entries(pose)) {
      assert.ok((MANNEQUIN_JOINTS as readonly string[]).includes(j), `Unknown joint ${j} in pose ${pid}`);
      assert.equal(rot?.length, 3);
    }
  }
  assert.ok(PROP_KINDS.includes('asaro_head'));
  assert.ok(PROP_KINDS.includes('anime_head'));
  assert.ok(PROP_KINDS.includes('hand_15joint'));
  assert.ok(PROP_KINDS.includes('posable_cat'));
  assert.ok(Object.keys(HAND_POSES).length >= 6);
  assert.ok(Object.keys(CAT_POSES).length >= 5);

  // 4. Dual-track CC0 3D scene library (6 built-in decomposable scenes + online SHA-256 verification)
  assert.equal(BUILTIN_SCENE_IDS.length, 6, 'Expected 6 built-in CC0 scenes');
  for (const sid of BUILTIN_SCENE_IDS) {
    const built = buildBuiltinSceneObjects(sid);
    assert.ok(built.objects.length >= 9, `Scene ${sid} should have decomposable nodes`);
    assert.ok(built.objects.every((o) => o.sceneGroupId === built.groupId));
    if (BUILTIN_SCENES[sid].category === 'interior') {
      assert.equal(BUILTIN_SCENES[sid].autoHideWalls, true);
      assert.ok(built.objects.some((o) => o.wallRole === 'south'), `Interior scene ${sid} needs south wallRole for auto-cull`);
      assert.ok(built.objects.some((o) => o.wallRole === 'ceiling'), `Interior scene ${sid} needs ceiling wallRole`);
    }
  }

  // Online CC0 catalog strict license & SHA-256 verification
  const parsed = parseCC0CatalogIndex({
    version: 1,
    updatedAt: '2026-12-21',
    items: [
      { id: 'ok_cc0', name: 'Valid Asset', license: 'CC0-1.0', format: 'glb', downloadUrl: 'https://example.com/a.glb', sha256: 'a'.repeat(64) },
      { id: 'bad_lic', name: 'Proprietary Asset', license: 'CC-BY-NC', format: 'glb', downloadUrl: 'https://example.com/b.glb', sha256: 'b'.repeat(64) },
      { id: 'bad_proto', name: 'Insecure Asset', license: 'CC0-1.0', format: 'glb', downloadUrl: 'http://example.com/c.glb', sha256: 'c'.repeat(64) },
    ],
  });
  assert.equal(parsed.items.length, 1, 'Catalog parser must reject non-CC0 and non-HTTPS entries');
  assert.equal(parsed.items[0].id, 'ok_cc0');

  const payload = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const digest = await hashBytes(payload);
  assert.equal((await verifySha256(payload, digest)).ok, true);
  assert.equal((await verifySha256(payload, '0'.repeat(64))).ok, false);

  const verifiedStored = await downloadAndVerifyCC0Asset(
    {
      id: 'mock_glb',
      name: 'Mock GLB',
      category: 'prop',
      license: 'CC0-1.0',
      source: 'Test',
      author: 'CC0',
      sourceUrl: '',
      downloadUrl: 'https://example.com/mock.glb',
      format: 'glb',
      sha256: digest,
      bytes: payload.byteLength,
      tags: ['cc0'],
    },
    (async () => ({ ok: true, status: 200, arrayBuffer: async () => payload.buffer })) as unknown as typeof fetch,
  );
  assert.equal(verifiedStored.hash, digest);

  let tamperedRejected = false;
  try {
    await downloadAndVerifyCC0Asset(
      {
        id: 'tampered_glb',
        name: 'Tampered',
        category: 'prop',
        license: 'CC0-1.0',
        source: 'Test',
        author: 'CC0',
        sourceUrl: '',
        downloadUrl: 'https://example.com/tampered.glb',
        format: 'glb',
        sha256: 'f'.repeat(64),
        bytes: payload.byteLength,
        tags: ['cc0'],
      },
      (async () => ({ ok: true, status: 200, arrayBuffer: async () => payload.buffer })) as unknown as typeof fetch,
    );
  } catch (err) {
    tamperedRejected = err instanceof Error && err.message.includes('SHA-256 mismatch');
  }
  assert.equal(tamperedRejected, true, 'Tampered download must be rejected by SHA-256 check');

  // 5. On-canvas direct-drag joint controls (anatomical limits, axis lock, symmetry, near-first pick)
  const clampedKnee = clampJointRotation('shinL', [-80, 90, 40], true);
  assert.ok(clampedKnee[0] >= -4, 'Knee must not hyperextend backward when anatomical limits are enabled');
  const clampedElbow = clampJointRotation('forearmR', [60, 0, 0], true);
  assert.ok(clampedElbow[0] <= 5, 'Elbow must not hyperextend backward');

  const yOnly = applyJointDragDelta('head', [10, 0, 5], 40, 80, { axisLock: 'y', anatomicalLimits: true });
  assert.equal(yOnly[0], 10, 'Y-axis lock must preserve X');
  assert.equal(yOnly[2], 5, 'Y-axis lock must preserve Z');
  assert.ok(yOnly[1] > 0, 'Y-axis lock must apply horizontal drag to Y');

  const symPose = applyMannequinJointWithSymmetry({}, 'upperArmL', [-45, 15, 30], { symmetry: true, anatomicalLimits: true });
  assert.deepEqual(symPose.upperArmL, [-45, 15, 30]);
  assert.deepEqual(symPose.upperArmR, [-45, -15, -30], 'Symmetry must mirror Y and Z onto right arm');

  const picked = pickNearestJointHandle(
    [
      { id: 'shoulderL', kind: 'mannequin', screenX: 200, screenY: 200, depth: 4.5 },
      { id: 'handR', kind: 'mannequin', screenX: 204, screenY: 202, depth: 2.1 },
      { id: 'hips', kind: 'mannequin', screenX: 202, screenY: 201, depth: 3.6 },
    ],
    201,
    201,
    18,
  );
  assert.equal(picked?.id, 'handR', 'Near-first picking must select the overlapping joint closest to camera');

  assert.ok(adaptiveJointHandleRadius(true, 1) > adaptiveJointHandleRadius(false, 1), 'Touch devices get larger adaptive handles');

  console.log('PASS v1.9.0 M3 3D layers, 10 anime body archetypes, dual-track CC0 scenes & joint constraints checks!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
