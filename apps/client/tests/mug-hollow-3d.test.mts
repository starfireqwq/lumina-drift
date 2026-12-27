import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { modelFileOf } from '../src/engine/reference3d/figures.ts';
import { REMODELLED, createDefaultScene, createProp, mergeSharedScene3D, normalizeObject, sharedScene3D } from '../src/engine/reference3d/scene3d.ts';
import { HOLLOW_MUG_TILES, Scene3DGraph, buildHollowMugGeometries } from '../src/engine/reference3d/scene3dThree.ts';

const parts = ['outer', 'inner', 'rim', 'handle'] as const;
const geometries = buildHollowMugGeometries();
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test('only new mugs opt into procedural geometry across save and room sync', () => {
  const fresh = createProp('mug');
  assert.equal(fresh.modelled, true);
  assert.equal(REMODELLED.includes('mug'), false);
  assert.equal(modelFileOf(fresh), null);
  const raw = JSON.parse(JSON.stringify(fresh));
  assert.equal(normalizeObject(raw)?.modelled, true);
  delete raw.modelled;
  const legacy = normalizeObject(raw);
  assert.ok(legacy);
  assert.equal(legacy.modelled, undefined);
  assert.equal(normalizeObject({ ...createProp('sofa'), modelled: true })?.modelled, undefined);
  const scene = createDefaultScene(800, 600);
  scene.objects = [fresh, { ...legacy, id: 'old' }];
  const merged = mergeSharedScene3D(createDefaultScene(800, 600), sharedScene3D(scene));
  assert.deepEqual(merged.objects.map(o => o.modelled), [true, undefined]);
});

test('front faces agree with smooth normals, including both floors and the rounded lip', () => {
  assert.deepEqual(Object.keys(geometries).sort(), [...parts].sort());
  assert.equal(new Set(Object.values(geometries)).size, 4);
  const bounds = new THREE.Box3();
  for (const part of parts) {
    const geometry = geometries[part];
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
    const index = geometry.getIndex()!;
    const point = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i);
    let floor = 0, wall = 0;
    for (let i = 0; i < p.count; i++) {
      const v = point(i);
      bounds.expandByPoint(v);
      if (part !== 'inner' && part !== 'outer') continue;
      const sign = part === 'inner' ? -1 : 1;
      if (Math.abs(v.y - (part === 'inner' ? 0.06 : 0)) < 1e-6) {
        assert.ok(-sign * n.getY(i) > 0.8);
        floor++;
      } else {
        assert.ok(sign * (v.x * n.getX(i) + v.z * n.getZ(i)) > 0);
        wall++;
      }
    }
    if (part === 'outer' || part === 'inner') assert.ok(floor >= 56 && wall >= 56);
    for (let i = 0; i < index.count; i += 3) {
      const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const [a, b, c] = ids.map(point);
      const face = b.sub(a).cross(c.sub(a)).normalize();
      for (const id of ids) assert.ok(face.dot(new THREE.Vector3().fromBufferAttribute(n, id)) > 0, part);
    }
  }
  near(bounds.min.y, 0);
  near(bounds.max.y, 0.88);
  const lip = geometries.rim.getAttribute('position');
  assert.ok(lip.count >= 57 * 7);
  near(Math.hypot(lip.getX(0), lip.getZ(0)), 0.36);
  near(Math.hypot(lip.getX(lip.count - 1), lip.getZ(lip.count - 1)), 0.318);
});

test('handle clears the cavity and both end rings are buried in the wall', () => {
  const p = geometries.handle.getAttribute('position');
  assert.equal(p.count, 33 * 17);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), r = Math.hypot(p.getX(i), p.getZ(i));
    assert.ok(y >= 0.06 && y <= 0.86);
    assert.ok(r > 0.288 + 0.03 * (y - 0.09) / (0.859 - 0.09));
    if (i < 17 || i >= p.count - 17) assert.ok(r < 0.33 + 0.03 * (y - 0.025) / (0.859 - 0.025));
  }
});

test('each paint region has its own UVs with a gutter on every neighbouring edge', () => {
  assert.deepEqual(HOLLOW_MUG_TILES, {
    outer: [0.01, 0.52, 0.75, 0.99], inner: [0.01, 0.01, 0.75, 0.49],
    rim: [0.78, 0.52, 0.99, 0.99], handle: [0.78, 0.01, 0.99, 0.49],
  });
  for (const [k, part] of parts.entries()) {
    const [u, v, right, top] = HOLLOW_MUG_TILES[part];
    const uv = geometries[part].getAttribute('uv');
    assert.equal(uv.count, geometries[part].getAttribute('position').count);
    for (let i = 0; i < uv.count; i++) {
      assert.ok(u < uv.getX(i) && uv.getX(i) < right);
      assert.ok(v < uv.getY(i) && uv.getY(i) < top);
    }
    for (const other of parts.slice(k + 1)) {
      const [x, y, x1, y1] = HOLLOW_MUG_TILES[other];
      assert.ok(Math.max(x - right, u - x1, y - top, v - y1) >= 0.03 - 1e-6);
    }
  }
});

test('lineart expands the outer wall, lip and handle along normals without outlining the cavity', () => {
  const graph = new Scene3DGraph();
  const scene = createDefaultScene(800, 600);
  const mug = createProp('mug', [0, 0, 0]);
  scene.objects = [mug];
  scene.light.outlineEnabled = false;
  scene.light.outlineWidth = 3;
  graph.sync(scene);
  const root = graph.getEntryRoot(mug.id)!;
  const outline = (part: string) => root.getObjectByName('mug_' + part)!.userData.outline as THREE.Mesh | undefined;
  for (let pass = 0; pass < 2; pass++) {
    graph.setStyle('lineart');
    for (const part of ['outer', 'rim', 'handle']) {
      const hull = outline(part);
      assert.ok(hull?.visible && hull.userData.outlineOf, part);
      assert.equal(hull.parent, root.getObjectByName('mug_' + part));
      assert.equal(hull.material, outline('outer')!.material);
      assert.ok(hull.material instanceof THREE.MeshBasicMaterial);
      assert.equal(hull.material.side, THREE.BackSide);
      near(hull.material.userData.width.value, 0.0075);
      assert.deepEqual(hull.scale.toArray(), [1, 1, 1]);
    }
    assert.ok(!outline('inner')?.visible);
    graph.setStyle('shaded');
    assert.ok(!outline('outer')?.visible);
  }
});

test('graph switches the same id from an open cup to the original painted solid', () => {
  const scene = createDefaultScene(800, 600);
  const graph = new Scene3DGraph();
  const mug = createProp('mug', [0, 0, 0]);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 3, 0), new THREE.Vector3(0, -1, 0));
  function sync() {
    scene.objects = [mug];
    graph.sync(scene);
    const root = graph.getEntryRoot(mug.id)!;
    root.updateWorldMatrix(true, true);
    const meshes: THREE.Mesh[] = [];
    root.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o); });
    return meshes;
  }
  const fresh = sync();
  assert.equal(fresh.length, 4);
  for (const part of parts) {
    const mesh = fresh.find(m => m.name === 'mug_' + part)!;
    assert.ok(mesh.castShadow && mesh.receiveShadow);
    assert.ok(!Array.isArray(mesh.material));
    assert.equal(mesh.material.side, THREE.FrontSide);
    assert.deepEqual(mesh.userData.uvTile, HOLLOW_MUG_TILES[part]);
  }
  const hit = ray.intersectObjects(fresh, false)[0];
  assert.equal(hit.object.name, 'mug_inner');
  near(hit.point.y, 0.06);
  delete mug.modelled;
  const old = sync();
  assert.equal(old.length, 2);
  assert.deepEqual(old[0].position.toArray(), [0, 0.44, 0]);
  assert.deepEqual(old[1].position.toArray(), [0.35, 0.46, 0]);
  near(old[1].rotation.z, -Math.PI / 2);
  near(ray.intersectObjects(old, false)[0].point.y, 0.88);
  const originals = [
    new THREE.CylinderGeometry(0.36, 0.33, 0.88, 56, 1, false),
    new THREE.TorusGeometry(0.22, 0.045, 16, 32, Math.PI),
  ];
  const tiles = [[0.01, 0.01, 0.78, 0.99], [0.80, 0.01, 0.99, 0.99]];
  old.forEach((mesh, i) => {
    assert.deepEqual(mesh.userData.uvTile, tiles[i]);
    assert.deepEqual(mesh.geometry.attributes.position.array, originals[i].attributes.position.array);
    const [u, v, right, top] = tiles[i];
    const uv = originals[i].getAttribute('uv');
    for (let j = 0; j < uv.count; j++) uv.setXY(j, u + uv.getX(j) * (right - u), v + uv.getY(j) * (top - v));
    assert.deepEqual(mesh.geometry.attributes.uv.array, uv.array);
  });
});
