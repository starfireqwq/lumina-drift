import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  VEHICLE_PROPS, CAR_VEHICLE_JOINTS, BIKE_VEHICLE_JOINTS, VEHICLE_JOINTS, REMODELLED,
  isCarVehicleProp, isBikeVehicleProp, isVehicleProp, createProp, normalizeObject,
  setVehicleSteerDeg, getVehicleSteerDeg, setVehicleWheelSpinDeg, getVehicleWheelSpinDeg, resetVehicleSubPose,
  createDefaultScene, normalizeScene3D, createMannequin, MANNEQUIN_POSES, MANNEQUIN_FINGER_JOINTS,
  MANNEQUIN_JOINTS, MANNEQUIN_HAND_GESTURES, HAND_POSES, HAND_POSE_IDS, applyMannequinPosePreset, VEHICLE_RIDER_OFFSETS,
} from '../src/engine/reference3d/scene3d';
import { PROP_MODELS, modelFileOf, hasOwnColours, parseFigure, buildPropModel, buildFigureBody, applyFigureFingerPose } from '../src/engine/reference3d/figures';
import { getSubJointLimits, clampJointRotation, applyJointDragDelta } from '../src/engine/reference3d/jointConstraints';
import { captureScene3DKeyframe, evaluateScene3DAtFrame } from '../src/engine/reference3d/scene3dKeyframes';

test('Legacy car has no packed PBR map', () => {
  const bytes = readFileSync(new URL('../public/figures/car.bin', import.meta.url));
  assert.equal(parseFigure(Uint8Array.from(bytes).buffer).pbrImage.length, 0);
});

test('Vehicle registration excludes the legacy car', () => {
  assert.deepEqual(VEHICLE_PROPS, ['van', 'sports_car', 'scooter', 'sportbike']);
  assert.deepEqual(VEHICLE_JOINTS, ['steerFL', 'steerFR', 'wheelFL', 'wheelFR', 'wheelRL', 'wheelRR', 'handlebar', 'wheelF', 'wheelR']);
  const legacy = createProp('car');
  assert.equal(isVehicleProp(legacy.prop), false);
  setVehicleSteerDeg(legacy, 30);
  setVehicleWheelSpinDeg(legacy, 90);
  assert.equal(legacy.subPose, undefined);
  assert.equal(getVehicleSteerDeg({ prop: 'van', subPose: { steerFR: [0, 17, 0] } }), 17);
});

for (const kind of VEHICLE_PROPS) {
  const car = kind === 'van' || kind === 'sports_car';
  const joints = car ? CAR_VEHICLE_JOINTS : BIKE_VEHICLE_JOINTS;
  test(kind + ' model registration, steering, wheel linkage and persistence', () => {
    const o = createProp(kind);
    assert.equal(o.prop, kind);
    assert.ok(isVehicleProp(kind));
    assert.equal(isCarVehicleProp(kind), car);
    assert.equal(isBikeVehicleProp(kind), !car);
    assert.ok(!REMODELLED.includes(kind));
    assert.equal(PROP_MODELS[kind], kind);
    assert.equal(modelFileOf(o), kind);
    assert.ok(hasOwnColours(o));
    for (const sign of [-1, 1]) {
      const steer = sign * (car ? 38 : 42);
      setVehicleSteerDeg(o, sign * 90);
      setVehicleWheelSpinDeg(o, sign * 500);
      const saved = normalizeObject(JSON.parse(JSON.stringify(o)))!;
      assert.equal(saved.prop, kind);
      assert.equal(modelFileOf(saved), kind);
      assert.equal(getVehicleSteerDeg(saved), steer);
      assert.equal(getVehicleWheelSpinDeg(saved), sign * 360);
      for (const id of joints) {
        assert.deepEqual(saved.subPose?.[id], id.startsWith('wheel') ? [sign * 360, 0, 0] : [0, steer, 0]);
      }
    }
    resetVehicleSubPose(o);
    assert.equal(o.subPose, undefined);
    assert.equal(getVehicleSteerDeg(o), 0);
    assert.equal(getVehicleWheelSpinDeg(o), 0);
  });
}

test('Joint limits, free drag and unrestricted wheel turns', () => {
  for (const id of VEHICLE_JOINTS) {
    const wheel = id.startsWith('wheel');
    const max = id === 'handlebar' ? 42 : 38;
    assert.deepEqual(getSubJointLimits(id), wheel
      ? { x: [-360, 360], y: [0, 0], z: [0, 0] }
      : { x: [0, 0], y: [-max, max], z: [0, 0] });
    for (const sign of [-1, 1]) {
      const v = sign * 500;
      assert.deepEqual(clampJointRotation(id, [v, v, v], true), wheel ? [360 * sign, 0, 0] : [0, max * sign, 0]);
      if (wheel) assert.deepEqual(clampJointRotation(id, [v, 0, 0], false), [360 * sign, 0, 0]);
    }
    assert.deepEqual(applyJointDragDelta(id, [1, 2, 3], 12, 5, {
      axisLock: 'free', sensitivity: 2, anatomicalLimits: false,
    }), wheel ? [15, 2, 3] : [1, 26, 3]);
  }
});

test('Sparse subPose keyframes interpolate from rest and back across a save', () => {
  const scene = createDefaultScene(800, 600);
  const bike = createProp('scooter'), car = createProp('van'), hand = createProp('hand_15joint'), cat = createProp('posable_cat');
  scene.objects = [bike, car, hand, cat];
  hand.subPose = { index1: [60, 0, 0] };
  const start = captureScene3DKeyframe(scene, 0, 'linear');
  delete hand.subPose;
  cat.subPose = { catHead: [0, -20, 0] };
  setVehicleSteerDeg(bike, 30);
  setVehicleWheelSpinDeg(bike, 180);
  setVehicleSteerDeg(car, -30);
  setVehicleWheelSpinDeg(car, -360);
  const end = captureScene3DKeyframe(scene, 10, 'linear');
  scene.keyframes = [start, end];
  bike.subPose!.wheelF[0] = 99;
  Object.assign(end.objects[bike.id].subPose!, { 'bad key': [1, 2, 3], ['a'.repeat(41)]: [1, 2, 3], empty: [0, 0, 0] });
  end.objects[car.id].subPose!.wheelRR[0] = -500;
  const saved = normalizeScene3D(JSON.parse(JSON.stringify(scene)));
  const at = (f: number) => evaluateScene3DAtFrame(saved, f).objects;
  assert.equal(at(0)[0].subPose, undefined);
  const mid = at(5);
  assert.deepEqual(mid[0].subPose, { handlebar: [0, 15, 0], wheelF: [90, 0, 0], wheelR: [90, 0, 0] });
  assert.deepEqual(mid[1].subPose?.wheelRR, [-180, 0, 0]);
  assert.equal(getVehicleSteerDeg(mid[1]), -15);
  assert.deepEqual(mid[2].subPose?.index1, [30, 0, 0]);
  assert.deepEqual(mid[3].subPose?.catHead, [0, -10, 0]);
  at(10)[0].subPose!.wheelF[0] = 1;
  assert.equal(getVehicleWheelSpinDeg(at(10)[0]), 180);
  assert.equal(at(10)[2].subPose, undefined);
});

test('Full turns survive keyframe serialization and sparse joints fade independently', () => {
  const scene = createDefaultScene(800, 600);
  const bike = createProp('sportbike');
  scene.objects = [bike];
  setVehicleSteerDeg(bike, -42);
  const start = captureScene3DKeyframe(scene, 0, 'linear');
  resetVehicleSubPose(bike);
  setVehicleWheelSpinDeg(bike, 360);
  const end = captureScene3DKeyframe(scene, 20);
  scene.keyframes = [start, end];
  const saved = normalizeScene3D(JSON.parse(JSON.stringify(scene)));
  assert.deepEqual(evaluateScene3DAtFrame(saved, 5).objects[0].subPose, {
    handlebar: [0, -31.5, 0], wheelF: [90, 0, 0], wheelR: [90, 0, 0],
  });
  assert.equal(getVehicleWheelSpinDeg(evaluateScene3DAtFrame(saved, 20).objects[0]), 360);
  delete start.objects[bike.id].subPose;
  delete end.objects[bike.id].subPose;
  assert.equal(evaluateScene3DAtFrame(scene, 5).objects[0].subPose, undefined);
});

test('Single-sided snapshots and zero crossings clear stale rotations', () => {
  const scene = createDefaultScene(800, 600);
  const bike = createProp('sportbike');
  scene.objects = [bike];
  setVehicleWheelSpinDeg(bike, -180);
  const a = captureScene3DKeyframe(scene, 0, 'linear');
  setVehicleWheelSpinDeg(bike, 180);
  const b = captureScene3DKeyframe(scene, 10);
  scene.keyframes = [a, b];
  const mid = () => evaluateScene3DAtFrame(scene, 5).objects[0];
  assert.equal(mid().subPose, undefined);
  const first = a.objects[bike.id];
  delete a.objects[bike.id];
  assert.equal(getVehicleWheelSpinDeg(mid()), 180);
  delete b.objects[bike.id].subPose;
  assert.equal(mid().subPose, undefined);
  a.objects[bike.id] = first;
  delete b.objects[bike.id];
  assert.equal(getVehicleWheelSpinDeg(mid()), -180);
});

for (const kind of ['scooter', 'sportbike'] as const) {
  test(kind + ' rider body and mirrored 30-joint grip', () => {
    const { poseId, offset } = VEHICLE_RIDER_OFFSETS[kind];
    assert.equal(poseId, 'ride_' + kind);
    assert.deepEqual(offset, kind === 'scooter' ? [0, 0.294, -0.131] : [0, 0.351, -0.183]);
    assert.ok(HAND_POSE_IDS.includes('grip'));
    assert.equal(Object.keys(HAND_POSES.grip).length, 15);
    assert.deepEqual(HAND_POSES.grip.thumb1, [42, -38, 10]);
    const rider = createMannequin();
    applyMannequinPosePreset(rider, poseId);
    assert.deepEqual(rider.pose, MANNEQUIN_POSES[poseId]);
    assert.notEqual(rider.pose!.spine, MANNEQUIN_POSES[poseId].spine);
    assert.deepEqual(rider.pose!.spine, [kind === 'scooter' ? 17 : 30, 0, 0]);
    assert.equal(Object.keys(rider.fingerPose!).length, 30);
    assert.deepEqual(rider.fingerPose!.index1L, [49, 0, 1]);
    applyMannequinPosePreset(rider, poseId, { index1: 7 });
    for (const key of MANNEQUIN_FINGER_JOINTS) {
      const name = key.slice(0, -1);
      const [x, y, z] = MANNEQUIN_HAND_GESTURES.grip[name];
      const sign = key.endsWith('R') ? 1 : -1;
      assert.deepEqual(rider.fingerPose![key], [x - (name === 'index1' ? 7 : 0), sign * y || 0, sign * z || 0]);
    }
  });

  test(kind + ' grounded rider reaches both grips within 30 mm', () => {
    const scooter = kind === 'scooter';
    const preset = scooter ? 'anime_girl_standard' : 'anime_boy_standard';
    const file = new URL('../public/figures/' + (scooter ? 'shino' : 'fumiriya') + '.bin', import.meta.url);
    const asset = parseFigure(Uint8Array.from(readFileSync(file)).buffer);
    const rig = buildFigureBody(preset, { ...asset, texture: null, pbr: null, clay: null, lines: null }, undefined, new THREE.MeshBasicMaterial());
    const { poseId, offset } = VEHICLE_RIDER_OFFSETS[kind];
    const rider = createMannequin();
    const curls: Record<string, number> = {};
    for (const finger of asset.fingers) {
      if (finger.restCurl !== undefined) curls[finger.name.slice(0, -1)] = finger.restCurl;
    }
    applyMannequinPosePreset(rider, poseId, curls);
    const root = new THREE.Group();
    root.add(rig.body);
    const deg = Math.PI / 180;
    for (const id of MANNEQUIN_JOINTS) {
      const r = rider.pose?.[id] ?? [0, 0, 0];
      assert.deepEqual(clampJointRotation(id, r, true), r, id);
      rig.joints.get(id)!.rotation.set(r[0] * deg, r[1] * deg, r[2] * deg, 'XYZ');
    }
    applyFigureFingerPose(rig.fingerJoints, rider.fingerPose);
    // Match applyPose with an identity root and no parent before applying the vehicle offset.
    rig.body.position.set(0, 0, 0);
    root.updateMatrixWorld(true);
    rig.updateSkin();
    const box = new THREE.Box3();
    rig.body.traverse(child => {
      if (!(child instanceof THREE.Mesh)) return;
      child.geometry.computeBoundingBox();
      box.union(child.geometry.boundingBox!.clone().applyMatrix4(child.matrixWorld));
    });
    assert.ok(!box.isEmpty());
    rig.body.position.y = -box.min.y;
    root.position.fromArray(offset);
    root.updateMatrixWorld(true);
    for (const side of ['L', 'R'] as const) {
      // Opposing joints straddle the tube. The wrist-to-MCP segment lies inside the palm.
      const thumb = rig.fingerJoints.get(`thumb3${side}`)!.group.getWorldPosition(new THREE.Vector3());
      const middle = rig.fingerJoints.get(`middle2${side}`)!.group.getWorldPosition(new THREE.Vector3());
      const sign = side === 'L' ? 1 : -1;
      const grip = scooter ? new THREE.Vector3(sign * .30, .96, .34) : new THREE.Vector3(sign * .29, .86, .38);
      assert.ok(thumb.y < grip.y && thumb.z < grip.z && middle.y > grip.y && middle.z > grip.z);
      const mm = thumb.lerp(middle, .5).distanceTo(grip) * 1000;
      assert.ok(mm < 30, `${kind} ${side} grip error: ${mm.toFixed(2)} mm`);
      const axis = new THREE.Vector3(sign, 0, -Math.tan((scooter ? 6 : 12) * deg)).normalize();
      const positions = rig.mesh.geometry.getAttribute('position');
      const delta = new THREE.Vector3();
      let nearest = Infinity;
      for (let i = 0; i < positions.count; i++) {
        delta.fromBufferAttribute(positions, i).applyMatrix4(rig.mesh.matrixWorld).sub(grip);
        if (Math.abs(delta.dot(axis)) <= .06) nearest = Math.min(nearest, delta.cross(axis).length());
      }
      assert.ok(nearest >= .017 && nearest < .020, `${kind} ${side} nearest vertex radius: ${nearest * 1000} mm`);
    }
  });
}

for (const kind of VEHICLE_PROPS) {
  const file = new URL('../public/figures/' + kind + '.bin', import.meta.url);
  test(kind + ' includes a packed PBR map within the size budget', () => {
    const bytes = readFileSync(file);
    assert.ok(bytes.length < 700 * 1024);
    const { image, pbrImage } = parseFigure(Uint8Array.from(bytes).buffer);
    assert.ok(pbrImage.length > 0);
    assert.equal(pbrImage.byteOffset, image.byteOffset + image.length);
    assert.equal(pbrImage.byteOffset + pbrImage.length, bytes.length);
  });

  test(kind + ' binary size, ground contact and articulated mesh', { skip: existsSync(file) ? false : 'missing ' + kind + '.bin' }, () => {
    const bytes = readFileSync(file);
    assert.ok(bytes.length < 700 * 1024);
    const asset = parseFigure(Uint8Array.from(bytes).buffer);
    const model = buildPropModel({ ...asset, texture: null, pbr: null, clay: null, lines: null }, new THREE.MeshBasicMaterial());
    const car = isCarVehicleProp(kind);
    for (const id of car ? CAR_VEHICLE_JOINTS : BIKE_VEHICLE_JOINTS) assert.ok(model.subJoints.has(id), id);
    const positions = model.mesh.geometry.getAttribute('position');
    const update = () => {
      model.group.updateMatrixWorld(true);
      model.updateSkin();
      return Array.from({ length: positions.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(positions, i));
    };
    const rest = update();
    assert.ok(Math.abs(new THREE.Box3().setFromPoints(rest).min.y) < 0.002);
    const root = asset.parts.findIndex(p => p.parent < 0);
    const vertices = (part: number) => {
      const ids = rest.map((_, i) => i).filter(i => asset.skinIndex[i * 4] === part && asset.skinWeight[i * 4] === 255);
      assert.ok(ids.length > 0, 'missing rigid vertices for part ' + part);
      return ids;
    };
    const body = vertices(root);
    const fixed = (points: THREE.Vector3[]) => {
      assert.ok(body.every(i => rest[i].distanceTo(points[i]) < 1e-5), 'body moved');
    };
    const fronts = car ? [['steerFL', 'wheelFL'], ['steerFR', 'wheelFR']] : [['handlebar', 'wheelF']];
    for (const [steerId, wheelId] of fronts) {
      const steer = model.subJoints.get(steerId)!;
      const wheel = model.subJoints.get(wheelId)!;
      const tire = vertices(asset.parts.findIndex(p => p.name === wheelId));
      const steerRest = steer.rotation.clone(), wheelRest = wheel.rotation.clone();
      const relative = steer.matrixWorld.clone().invert().multiply(wheel.matrixWorld);
      const restAxis = new THREE.Vector3(1, 0, 0).transformDirection(wheel.matrixWorld);
      for (const sign of [-1, 1]) {
        steer.rotation.y = steerRest.y + sign * Math.PI / 6;
        const turned = update();
        fixed(turned);
        assert.ok(tire.some(i => rest[i].distanceTo(turned[i]) > 0.01));
        const expected = steer.matrixWorld.clone().multiply(relative);
        const center = new THREE.Vector3().setFromMatrixPosition(expected);
        const axis = new THREE.Vector3(1, 0, 0).transformDirection(expected);
        assert.ok(axis.angleTo(restAxis) > 0.35);
        assert.ok(wheel.getWorldPosition(new THREE.Vector3()).distanceTo(center) < 1e-5);
        assert.ok(new THREE.Vector3(1, 0, 0).transformDirection(wheel.matrixWorld).distanceTo(axis) < 1e-5);
        wheel.rotation.x = wheelRest.x + Math.PI / 2;
        const rolled = update();
        fixed(rolled);
        assert.ok(wheel.getWorldPosition(new THREE.Vector3()).distanceTo(center) < 1e-5);
        assert.ok(tire.some(i => turned[i].distanceTo(rolled[i]) > 0.1));
        for (const i of tire) {
          const target = turned[i].clone().sub(center).applyAxisAngle(axis, Math.PI / 2).add(center);
          assert.ok(target.distanceTo(rolled[i]) < 1e-5, wheelId + ' off axle');
        }
        wheel.rotation.copy(wheelRest);
      }
      steer.rotation.copy(steerRest);
      update();
    }
  });
}
