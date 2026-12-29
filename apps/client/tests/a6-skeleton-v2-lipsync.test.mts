import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import type { RigBone, RigBoneConstraint, SkeletonRigMeta } from '../../../packages/shared/src/animation/skeleton.ts';
import { analyzeAudioLipSync, lipSyncResultsToCueMarkers } from '../src/engine/autoLipSync.ts';

// Node's native TS loader requires explicit extensions for the shared ESM imports.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes('/shared/src/animation/') &&
        ['./keyframes', './deform-keyframes'].includes(specifier)) specifier += '.ts';
    return next(specifier, context);
  },
});
const { evaluateRigPoseAt, evaluateRigZOrderAt, sortBoundLayerIdsByRigZOrder, rigMeshGridSteps,
  rigStateSignature, solveRigForwardKinematics, rebuildRigSkinGrid, upsertRigKeyframe } =
  await import('../../../packages/shared/src/animation/skeleton.ts');
hooks.deregister();

const bone = (id: string, restX = 0): RigBone =>
  ({ id, name: id, restX, restY: 0, length: 10, restAngle: 0, parentId: null });
const bones = [bone('arm'), { ...bone('hand'), parentId: 'arm' }, bone('target', 10)];
const rig: SkeletonRigMeta = { enabled: true, bones, bindings: [], ikChains: [], keyframes: [] };
const rule = (kind: 'aim' | 'scale'): RigBoneConstraint =>
  ({ id: kind, kind, boneId: 'arm', targetBoneId: 'target', enabled: true, influence: 1 });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('stepped Z order ignores pose-only keys and preserves ties and legacy order', () => {
  const keyed: SkeletonRigMeta = { ...rig, keyframes: [
    { frame: 10, easing: 'linear', bones: {}, zOrder: { arm: 2 } },
    { frame: 0, easing: 'linear', bones: {}, zOrder: { arm: -1 } },
    { frame: 5, easing: 'linear', bones: {} },
  ] };
  const ids = ['body', 'arm', 'prop'];
  for (let f = 0; f <= 15; f++) {
    const order = evaluateRigPoseAt(keyed, f).zOrder;
    assert.equal(order.arm, f < 10 ? -1 : 2);
    assert.deepEqual(sortBoundLayerIdsByRigZOrder(ids, order),
      f < 10 ? ['arm', 'body', 'prop'] : ['body', 'prop', 'arm']);
  }
  assert.deepEqual(sortBoundLayerIdsByRigZOrder(ids, evaluateRigZOrderAt(rig, 3)), ['body', 'arm', 'prop']);
  assert.notEqual(rigStateSignature(keyed, 9), rigStateSignature(keyed, 10));
  const keys = upsertRigKeyframe(keyed.keyframes, { frame: 10, easing: 'linear', bones: {} });
  assert.equal(evaluateRigZOrderAt({ ...rig, keyframes: keys }, 11).arm, 2);
  assert.deepEqual(evaluateRigZOrderAt({ ...rig, keyframes: upsertRigKeyframe(keys,
    { frame: 12, easing: 'linear', bones: {}, zOrder: {} }) }, 12), {});
});

test('aim and scale follow animated target, update descendants and respect limits', () => {
  const keyed: SkeletonRigMeta = { ...rig, constraints: [rule('aim'), rule('scale')], keyframes: [
    { frame: 0, easing: 'linear', bones: {} },
    { frame: 10, easing: 'linear', bones: { target: { angleDelta: 0, tx: -20, ty: 50 } } },
  ] };
  const { pose } = evaluateRigPoseAt(keyed, 10);
  const arm = pose.get('arm')!;
  near(arm.worldAngle, Math.PI / 2);
  near(arm.scaleX!, 1.8);
  near(arm.deltaMatrix.b, 1.8);
  near(pose.get('hand')!.headY, 18);
  near(pose.get('hand')!.tailY, 28);
  near(evaluateRigPoseAt(keyed, 0).pose.get('arm')!.scaleX!, 1);
  const delta = keyed.keyframes[1].bones;
  near(solveRigForwardKinematics(bones, delta, [{ ...rule('aim'), influence: 0.5 }])
    .pose.get('arm')!.worldAngle, Math.PI / 4);
  near(solveRigForwardKinematics([{ ...bones[0], maxAngle: 0.3 }, bones[2]], delta, [rule('aim')])
    .pose.get('arm')!.worldAngle, 0.3);
  near(solveRigForwardKinematics(bones, delta, [{ ...rule('scale'), maxScale: 1.4, influence: 0.5 }])
    .pose.get('arm')!.scaleX!, 1.2);
  assert.notEqual(rigStateSignature(keyed, 0), rigStateSignature({ ...keyed, constraints: [] }, 0));
});

test('local scale interpolates from unity, clamps and preserves rotated pivot', () => {
  const keyed: SkeletonRigMeta = { ...rig, bones: [{ ...bone('arm', 5), restAngle: Math.PI / 2 }],
    keyframes: [{ frame: 0, easing: 'linear', bones: {} },
      { frame: 8, easing: 'linear', bones: { arm: { angleDelta: 0, scaleX: 4, scaleY: -1 } } }] };
  const p = evaluateRigPoseAt(keyed, 4).pose.get('arm')!;
  near(p.scaleX!, 2);
  near(p.scaleY!, 0.6);
  near(p.deltaMatrix.a, 0.6);
  near(p.deltaMatrix.d, 2);
  near(p.deltaMatrix.a * 5 + p.deltaMatrix.tx, 5);
  assert.notEqual(rigStateSignature(keyed, 4), rigStateSignature(keyed, 8));
});

test('density changes actual grid resolution and cache signature', () => {
  const densities = ['low', 'medium', 'high'] as const;
  assert.deepEqual(densities.map(rigMeshGridSteps), [12, 20, 32]);
  assert.equal(rigMeshGridSteps(), 20);
  assert.equal(new Set(densities.map(meshDensity => rigStateSignature({ ...rig, meshDensity }, 0))).size, 3);
  for (const meshDensity of densities) {
    const grid = rebuildRigSkinGrid({ restPositions: new Float32Array([0, 0, 50, 50]), vertexCount: 2,
      triangleCount: 0, boneIds: [], indices: new Uint32Array(), boneIndices: new Uint16Array(),
      boneWeights: new Float32Array(), uvs: new Float32Array() }, { ...rig, meshDensity }, 100, 100);
    assert.equal(grid.vertexCount, (rigMeshGridSteps(meshDensity) + 1) ** 2);
    assert.equal(grid.boneWeights.length, grid.vertexCount * 4);
  }
});

function synth(rate: number, segments: number[][], frames = 6) {
  return Float32Array.from({ length: Math.round(rate * frames * segments.length / 24) }, (_, i) =>
    segments[Math.floor(i * 24 / (rate * frames))].reduce((v, hz) =>
      v + 0.3 * Math.sin(2 * Math.PI * hz * i / rate), 0));
}

test('24 fps PCM separates rounded vowels, front vowels and silence without jitter', () => {
  for (const rate of [16000, 44100, 48000]) {
    const pcm = synth(rate, [[], [730, 1090], [270, 2290], [300, 870], [570, 840], [], [500, 1950], []]);
    const events = analyzeAudioLipSync(pcm, rate, 24, { startFrameOffset: 7 });
    assert.deepEqual(events.map(e => e.shape), ['closed', 'A', 'I', 'U', 'O', 'closed', 'E', 'closed']);
    assert.deepEqual(events.map(e => e.frame), [7, 13, 19, 25, 31, 37, 43, 49]);
    assert.ok(events.every(e => e.confidence >= 0 && e.confidence <= 1));
  }
});

test('one-frame spike is suppressed, notes survive replacement and IDs remain unique', () => {
  const pcm = synth(24000, [[], [], [730, 1090], [], [], [270, 2290], [270, 2290]], 1);
  const events = analyzeAudioLipSync(pcm, 24000, 24);
  assert.deepEqual(events.map(e => e.shape), ['closed', 'I']);
  const note = { id: 'lip_0', frame: 0, mouthShape: 'note' as const, label: 'keep' };
  const markers = lipSyncResultsToCueMarkers(events, [note, { id: 'old', frame: 3, label: '', mouthShape: 'O' }]);
  assert.deepEqual(markers.map(m => m.mouthShape), ['note', 'closed', 'I']);
  assert.equal(markers[0], note);
  assert.equal(new Set(markers.map(m => m.id)).size, 3);
});
