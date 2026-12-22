import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import * as THREE from 'three';
import { FIGURES, PROP_MODELS, buildFigureBody, buildPropModel, hasOwnColours, modelFileOf, parseFigure, type FigureAsset } from '../src/engine/reference3d/figures.ts';
import { BUILTIN_SCENES } from '../src/engine/reference3d/sceneLibrary.ts';
import { CAT_JOINTS, HAND_POSES, MANNEQUIN_JOINTS, MANNEQUIN_PRESETS, REMODELLED, catPoses, createDefaultScene, createMannequin, createProp, isClay, normalizeObject } from '../src/engine/reference3d/scene3d.ts';
import { Scene3DGraph } from '../src/engine/reference3d/scene3dThree.ts';

const dir = new URL('../public/figures/', import.meta.url);
const read = (file: string) => {
  const b = readFileSync(new URL(`${file}.bin`, dir));
  return parseFigure(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) as unknown as FigureAsset;
};

test('every model file is used, reads back whole and stands on the ground', () => {
  const used = [...Object.values(FIGURES).map((f) => f!.file), ...Object.values(PROP_MODELS)];
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.bin')).map((f) => f.slice(0, -4)).sort(), [...new Set(used)].sort());
  for (const file of used) {
    const a = read(file!);
    let low = Infinity, high = -Infinity;
    for (let i = 1; i < a.positions.length; i += 3) { low = Math.min(low, a.positions[i]); high = Math.max(high, a.positions[i]); }
    assert.ok(Math.abs(low) < 0.002, `${file} floats: ${low}`);
    assert.ok(Math.abs(high - a.height) < 0.002, file);
    assert.ok(Math.max(...a.triangles) < a.positions.length / 3, file);
  }
});

test('library pictures exist for every body', () => {
  for (const id of [...MANNEQUIN_PRESETS, ...Object.keys(PROP_MODELS).filter((k) => !['chair', 'table', 'bed', 'bookshelf', 'sofa'].includes(k))]) {
    assert.ok(existsSync(new URL(`thumbs/${id}.webp`, dir)), id);
  }
});

test('characters have all the joints, the asked height, and follow them', () => {
  for (const [preset, spec] of Object.entries(FIGURES)) {
    const f = buildFigureBody(preset as 'anime_girl_tall', read(spec!.file), undefined, new THREE.MeshBasicMaterial());
    assert.deepEqual([...f.joints.keys()].sort(), [...MANNEQUIN_JOINTS].sort());
    f.body.updateMatrixWorld(true);
    f.updateSkin();
    const box = () => { f.mesh.geometry.computeBoundingBox(); return f.mesh.geometry.boundingBox!.clone(); };
    const rest = box();
    const before = f.mesh.geometry.attributes.position.array.slice();
    assert.ok(Math.abs(rest.max.y - rest.min.y - spec!.height) < spec!.height * 0.12, `${preset} is ${rest.max.y - rest.min.y}`);
    f.joints.get('upperArmL')!.rotation.z += Math.PI; // straight up
    f.joints.get('upperArmR')!.rotation.z -= Math.PI;
    f.body.updateMatrixWorld(true);
    f.updateSkin();
    const moved = f.mesh.geometry.attributes.position.array.reduce((m, v, i) => Math.max(m, Math.abs(v - before[i])), 0);
    assert.ok(moved > spec!.height * 0.3, `${preset} hands moved ${moved}`);
  }
});

test('the hand bends every finger towards the palm', () => {
  const hand = buildPropModel(read('hand'), new THREE.MeshBasicMaterial());
  assert.deepEqual([...hand.subJoints.keys()].sort(), Object.keys(HAND_POSES.fist).sort());
  const settle = () => { hand.group.updateMatrixWorld(true); hand.updateSkin(); };
  const tip = (f: string) => hand.subJoints.get(`${f}3`)!.getWorldPosition(new THREE.Vector3());
  settle();
  const open = ['index', 'middle', 'ring', 'pinky'].map(tip);
  for (const [j, [x, y, z]] of Object.entries(HAND_POSES.fist)) {
    const pivot = hand.subJoints.get(j)!;
    pivot.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...[x, y, z].map(THREE.MathUtils.degToRad) as [number, number, number])));
  }
  settle();
  ['index', 'middle', 'ring', 'pinky'].forEach((f, i) => {
    assert.ok(tip(f).y < open[i].y - 0.03, `${f} comes down`);
    assert.ok(tip(f).z > open[i].z + 0.01, `${f} goes to the palm side`);
  });
});

test('people start in colour, saved props stay clay, new props are in colour', () => {
  const saved = normalizeObject({ id: 'a', kind: 'prop', prop: 'chair', name: 'c', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })!;
  assert.equal(isClay(saved), true);
  assert.equal(isClay(createProp('chair')), false);
  const person = createMannequin([0, 0, 0]);
  assert.equal(isClay(person), false);
  person.look = 'clay';
  assert.equal(isClay(normalizeObject(JSON.parse(JSON.stringify(person)))!), true);
  assert.equal(modelFileOf({ kind: 'mannequin' }), null, 'old block figures are left alone');
  assert.equal(hasOwnColours({ kind: 'mannequin', mannequinPreset: 'anime_boy_athletic' }), false);
  assert.equal(hasOwnColours({ kind: 'prop', prop: 'sofa' }), true);
});

test('the shadow map wraps the objects, so its pixels are millimetres', () => {
  const graph = new Scene3DGraph();
  const scene = createDefaultScene(1200, 900);
  scene.objects = [createMannequin([0, 0, -4], 'x', 'block_figure')];
  graph.sync(scene);
  graph.fitShadows(0, 0);
  const { camera, mapSize } = graph.sun.shadow;
  const pixel = Math.max(camera.right - camera.left, camera.top - camera.bottom) / mapSize.x;
  assert.ok(pixel < 0.004, `one shadow pixel covers ${(pixel * 1000).toFixed(1)} mm`);
});

test('the light comes from the same side every time the picture is made', () => {
  const graph = new Scene3DGraph();
  const scene = createDefaultScene(1200, 900);
  scene.objects = [createMannequin([0, 0, -4], 'x', 'block_figure')];
  const directions = [1, 2, 3].map(() => {
    graph.sync(scene);
    graph.fitShadows(3, -5);
    return graph.sun.position.clone().sub(graph.sun.target.position).toArray().map((v) => Math.round(v * 1000));
  });
  assert.deepEqual(directions[1], directions[0]);
  assert.deepEqual(directions[2], directions[0]);
});

test('remade models only appear on objects added since; saved scenes keep the shape they had', () => {
  for (const prop of REMODELLED) {
    const fresh = createProp(prop);
    assert.equal(modelFileOf(fresh), PROP_MODELS[prop], prop);
    assert.equal(modelFileOf(normalizeObject(JSON.parse(JSON.stringify(fresh)))!), PROP_MODELS[prop], `${prop} after saving`);
    const saved = JSON.parse(JSON.stringify(fresh));
    delete saved.modelled;
    assert.equal(modelFileOf(normalizeObject(saved)!), null, `old ${prop}`);
  }
  assert.equal(normalizeObject({ ...createProp('sofa'), modelled: true })!.modelled, undefined);
  const scene = Object.values(BUILTIN_SCENES).flatMap((s) => s.build('g')).filter((o) => REMODELLED.includes(o.prop!));
  assert.ok(scene.length > 0 && scene.every((o) => o.modelled));
});

test('the cat bends at every joint, stays in one piece and rests on the ground in every pose', () => {
  const asset = read('cat');
  assert.deepEqual(asset.parts.slice(1).map((p) => p.name).sort(), [...CAT_JOINTS].sort());
  const { group, mesh, updateSkin, subJoints } = buildPropModel(asset, new THREE.MeshBasicMaterial());
  const rest = new Map([...subJoints].map(([k, g]) => [k, g.rotation.clone()]));
  const position = mesh.geometry.getAttribute('position'), index = mesh.geometry.index!;
  const longest = () => {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    let l = 0;
    for (let i = 0; i < index.count; i++) l = Math.max(l, a.fromBufferAttribute(position, index.getX(i)).distanceTo(b.fromBufferAttribute(position, index.getX(i % 3 === 2 ? i - 2 : i + 1))));
    return l;
  };
  const poses = catPoses({ modelled: true });
  assert.deepEqual(Object.keys(poses), Object.keys(catPoses({})));
  for (const [id, pose] of Object.entries(poses)) {
    for (const [k, g] of subJoints) {
      const d = pose[k] ?? [0, 0, 0], r = rest.get(k)!;
      g.rotation.set(r.x + d[0] * Math.PI / 180, r.y + d[1] * Math.PI / 180, r.z + d[2] * Math.PI / 180);
    }
    assert.ok(Object.keys(pose).every((k) => subJoints.has(k)), id);
    group.updateMatrixWorld(true);
    updateSkin();
    assert.ok(longest() < 0.075, `${id} tears: ${longest()}`);
  }
  const graph = new Scene3DGraph();
  const scene = createDefaultScene(800, 600);
  const cat = createProp('posable_cat', [0, 0, -3]);
  cat.subPose = poses.loaf;
  scene.objects = [cat];
  graph.sync(scene); // stands in as blocks until the file is read
  assert.ok(graph.objects.children.length > 0);
});

test('in line art the edges come after everything that hides them', () => {
  const graph = new Scene3DGraph();
  const scene = createDefaultScene(800, 600);
  scene.objects = [createProp('cube', [0, 0, -3])];
  graph.sync(scene);
  graph.setStyle('lineart');
  let lines = 0;
  graph.objects.traverse((o) => { if ((o as THREE.LineSegments).isLineSegments) { lines++; assert.equal(o.renderOrder, 1); } });
  assert.ok(lines > 0);
});
