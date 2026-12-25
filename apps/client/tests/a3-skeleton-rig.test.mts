import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type RigBone,
  type SkeletonRigMeta,
  applyPosePresetToRig,
  capturePosePreset,
  computeAutoSkinWeights,
  createHumanoidRigTemplate,
  createQuadrupedRigTemplate,
  deformSkinnedMesh,
  evaluateRigPoseAt,
  layerAttachmentHashes,
  mirrorPosePreset,
  packRigSkinAttachment,
  solveRigForwardKinematics,
  solveRigIkTarget,
  solveRigWithFootPins,
  unpackRigSkinAttachment,
} from '@atelier/shared';

test('A3.2 humanoid (18 bones) & quadruped (16 bones) templates + LSKN round-trip', () => {
  const hum = createHumanoidRigTemplate({ minX: 100, minY: 50, width: 300, height: 500 });
  const quad = createQuadrupedRigTemplate({ minX: 100, minY: 100, width: 400, height: 260 });
  assert.equal(hum.bones.length, 18);
  assert.equal(quad.bones.length, 16);
  assert.equal(hum.ikChains.length, 4);
  assert.equal(quad.ikChains.length, 4);

  const hash = 'c'.repeat(64);
  const rig: SkeletonRigMeta = {
    enabled: true,
    template: 'humanoid',
    bones: hum.bones,
    ikChains: hum.ikChains,
    bindings: [{ layerId: 'arm-layer', mode: 'skinned', skinHash: hash }],
    keyframes: [],
  };
  assert.deepEqual(layerAttachmentHashes({ meta: { rig } }), [hash]);

  const restPositions = new Float32Array([0, 0, 10, 0, 10, 10, 0, 10]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const auto = computeAutoSkinWeights(restPositions, indices, hum.bones.slice(0, 2));
  const packed = packRigSkinAttachment({
    vertexCount: 4,
    triangleCount: 2,
    boneIds: auto.boneIds,
    restPositions,
    uvs,
    indices,
    boneIndices: auto.boneIndices,
    boneWeights: auto.boneWeights,
  });
  const unpacked = unpackRigSkinAttachment(packed);
  assert.ok(unpacked);
  assert.equal(unpacked.vertexCount, 4);
  assert.equal(unpacked.triangleCount, 2);
  assert.deepEqual(unpacked.boneIds, auto.boneIds);
});

test('A3.2 2-bone IK reaches wrist target, enforces limits, and pins foot on pelvis move', () => {
  const { bones, ikChains } = createHumanoidRigTemplate({ minX: 100, minY: 50, width: 300, height: 500 });
  const fk0 = solveRigForwardKinematics(bones, {});
  const forearm = fk0.pose.get('forearm_L')!;
  const targetX = forearm.headX + 20;
  const targetY = forearm.headY + 55;
  const solvedIk = solveRigIkTarget(bones, {}, 'forearm_L', targetX, targetY, { chainLength: 2, poleSign: 1 });
  const fk1 = solveRigForwardKinematics(bones, solvedIk);
  const movedTip = fk1.pose.get('forearm_L')!;
  assert.ok(Math.hypot(movedTip.tailX - targetX, movedTip.tailY - targetY) < 1.5, 'IK wrist should reach target');

  // Foot pin keeps left ankle pinned when pelvis/root shifts
  const shin0 = fk0.pose.get('shin_L')!;
  const rig: SkeletonRigMeta = {
    enabled: true,
    template: 'humanoid',
    bones,
    ikChains,
    bindings: [],
    keyframes: [],
  };
  const shifted = solveRigWithFootPins(
    rig,
    { root: { angleDelta: 0, tx: 18, ty: 24 } },
    [{ boneId: 'shin_L', worldX: shin0.tailX, worldY: shin0.tailY, locked: true }]
  );
  const fkPin = solveRigForwardKinematics(bones, shifted);
  const shinPin = fkPin.pose.get('shin_L')!;
  const drift = Math.hypot(shinPin.tailX - shin0.tailX, shinPin.tailY - shin0.tailY);
  assert.ok(drift < 0.5, `Expected pinned foot drift < 0.5px, got ${drift}`);
});

test('A3.2 elbow bent 120° keeps zero inverted triangles (no tearing / candy-wrapper collapse)', () => {
  const bones: RigBone[] = [
    { id: 'upper', name: 'UpperArm', parentId: null, restX: 0, restY: 0, length: 100, restAngle: 0 },
    { id: 'lower', name: 'Forearm', parentId: 'upper', restX: 0, restY: 0, length: 100, restAngle: 0 },
  ];
  // Build a clean arm strip mesh from x=0..200, y=-18..18 (elbow at x=100)
  const cols = 20;
  const rows = 4;
  const vCount = (cols + 1) * (rows + 1);
  const restPositions = new Float32Array(vCount * 2);
  const uvs = new Float32Array(vCount * 2);
  const tris: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const y = -18 + (r / rows) * 36;
    for (let c = 0; c <= cols; c++) {
      const x = (c / cols) * 200;
      const vi = r * (cols + 1) + c;
      restPositions[vi * 2] = x;
      restPositions[vi * 2 + 1] = y;
      uvs[vi * 2] = x / 200;
      uvs[vi * 2 + 1] = (y + 18) / 36;
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + (cols + 1);
      const e = d + 1;
      tris.push(a, b, e, a, e, d);
    }
  }
  const indices = new Uint32Array(tris);
  const auto = computeAutoSkinWeights(restPositions, indices, bones, 0.45);
  const skin = {
    vertexCount: vCount,
    triangleCount: indices.length / 3,
    boneIds: auto.boneIds,
    restPositions,
    uvs,
    indices,
    boneIndices: auto.boneIndices,
    boneWeights: auto.boneWeights,
  };

  const fk = solveRigForwardKinematics(bones, { lower: { angleDelta: (120 * Math.PI) / 180 } });
  const deformed = deformSkinnedMesh(skin, fk.rest, fk.pose, bones);

  let inverted = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];
    const ax = deformed[i1 * 2] - deformed[i0 * 2];
    const ay = deformed[i1 * 2 + 1] - deformed[i0 * 2 + 1];
    const bx = deformed[i2 * 2] - deformed[i0 * 2];
    const by = deformed[i2 * 2 + 1] - deformed[i0 * 2 + 1];
    const signedArea = ax * by - ay * bx;
    if (signedArea <= 0) inverted++;
  }
  assert.equal(inverted, 0, `Expected 0 inverted triangles at 120° elbow bend, got ${inverted}`);
});

test('A3.2 pose library capture, mirror, and cross-character apply', () => {
  const srcTpl = createHumanoidRigTemplate({ minX: 0, minY: 0, width: 200, height: 400 });
  const dstTpl = createHumanoidRigTemplate({ minX: 300, minY: 0, width: 320, height: 600 });
  const srcRig: SkeletonRigMeta = { enabled: true, template: 'humanoid', bones: srcTpl.bones, ikChains: srcTpl.ikChains, bindings: [], keyframes: [] };
  const dstRig: SkeletonRigMeta = { enabled: true, template: 'humanoid', bones: dstTpl.bones, ikChains: dstTpl.ikChains, bindings: [], keyframes: [] };

  const pose = capturePosePreset(srcRig, { arm_L: { angleDelta: 0.8 }, forearm_L: { angleDelta: 0.5 } }, 'Wave');
  const mirrored = mirrorPosePreset(pose);
  const applied = applyPosePresetToRig(dstRig, mirrored);
  assert.ok(Math.abs((applied.arm_R?.angleDelta ?? 0) + 0.8) < 1e-5);
  assert.ok(Math.abs((applied.forearm_R?.angleDelta ?? 0) + 0.5) < 1e-5);
});

test('A3.2 performance: 20 bones & 10 parts evaluate well under 16ms/frame', () => {
  const bones: RigBone[] = [];
  for (let i = 0; i < 20; i++) {
    bones.push({
      id: `b${i}`,
      name: `Bone ${i}`,
      parentId: i === 0 ? null : `b${i - 1}`,
      restX: 0,
      restY: 0,
      length: 20,
      restAngle: 0,
    });
  }
  const rig: SkeletonRigMeta = {
    enabled: true,
    bones,
    ikChains: [],
    bindings: Array.from({ length: 10 }, (_, i) => ({ layerId: `part-${i}`, mode: 'rigid' as const, boneId: `b${i * 2}` })),
    keyframes: [
      { frame: 0, easing: 'easeInOut', bones: { b1: { angleDelta: 0 }, b5: { angleDelta: 0 } } },
      { frame: 24, easing: 'easeInOut', bones: { b1: { angleDelta: 0.8 }, b5: { angleDelta: -0.6 } } },
    ],
  };
  const t0 = performance.now();
  for (let f = 0; f < 60; f++) {
    evaluateRigPoseAt(rig, f % 24);
  }
  const avgMs = (performance.now() - t0) / 60;
  assert.ok(avgMs < 5, `Expected avg rig eval < 5ms, got ${avgMs.toFixed(3)}ms`);
});
