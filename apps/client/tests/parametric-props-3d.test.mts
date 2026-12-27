import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {
  createDefaultScene, createProp, getPropParam, hasPropParams, normalizeObject, normalizePropParams,
  PROP_PARAM_DEFS, randomizeBookshelfSeed, resetPropParams, setPropParam, type PropKind,
} from '../src/engine/reference3d/scene3d';
import { captureScene3DKeyframe, evaluateScene3DAtFrame } from '../src/engine/reference3d/scene3dKeyframes';
import { computeBookshelfLayout, createParametricPropController, getBookAtlasTexture, waitForBookAtlas } from '../src/engine/reference3d/parametricProps3d';

test('Missing parameters preserve the open umbrella and empty shelves', () => {
  const umbrella = normalizeObject(createProp('umbrella'))!;
  const shelf = normalizeObject(createProp('bookshelf'))!;
  assert.equal(getPropParam(umbrella, 'open'), 1);
  assert.equal(getPropParam(shelf, 'bookDensity'), 0);
  assert.deepEqual(computeBookshelfLayout(getPropParam(shelf, 'bookDensity'), getPropParam(shelf, 'bookSeed')), []);
  const seed = getPropParam(shelf, 'bookSeed');
  const next = randomizeBookshelfSeed(shelf);
  assert.notEqual(next, seed);
  assert.equal(getPropParam(shelf, 'bookSeed'), next);
  assert.equal(getPropParam(shelf, 'bookDensity'), 0);
  resetPropParams(shelf);
  assert.equal(shelf.propParams, undefined);
});

for (const kind of ['coffee_cup', 'smartphone', 'laptop', 'doorWall', 'window_wall', 'stairs', 'katana'] as const) {
  test(`${kind} preserves legacy geometry without opt-in`, () => {
    const object = createProp(kind);
    assert.ok(hasPropParams(object));
    delete object.modelled;
    const legacy = normalizeObject(object)!;
    assert.equal(legacy.prop, kind);
    assert.notEqual(legacy.modelled, true);
    assert.equal(hasPropParams(legacy), false);
    assert.equal(legacy.propParams, undefined);
    const group = new T.Group(), material = new T.MeshBasicMaterial();
    assert.equal(createParametricPropController(legacy, group, material, kind === 'katana'), undefined);
    assert.equal(group.children.length, 0);
    material.dispose();
  });
}

test('Parameter normalization rejects invalid containers, keys and non-finite or non-numeric values', () => {
  for (const raw of [null, false, 4, 'bad', [], { unknown: 1 }]) {
    assert.equal(normalizePropParams('stairs', raw), undefined);
  }
  for (const [kind, defs] of Object.entries(PROP_PARAM_DEFS)) {
    const prop = kind as PropKind;
    for (const { key, min, max, default: fallback } of defs) {
      for (const raw of [NaN, Infinity, -Infinity, true, null, '1', [], {}]) {
        assert.equal(normalizePropParams(prop, { [key]: raw }), undefined);
      }
      for (const [raw, expected] of [[min - 20, min], [max + 20, max]]) {
        const normalized = normalizeObject({ ...createProp(prop), propParams: { [key]: raw, unknown: 5 } })!;
        assert.deepEqual(normalized.propParams, expected === fallback ? undefined : { [key]: expected });
      }
    }
  }
  assert.deepEqual(normalizePropParams('stairs', { stepCount: 8.7, railingMode: 1.2 }), { stepCount: 9, railingMode: 1 });
});

for (const [kind, key, from, to, mid] of [
  ['umbrella', 'open', 0, 1, .5], ['bookshelf', 'bookDensity', 0, 1, .5],
  ['laptop', 'lidAngle', 0, 120, 60], ['bookshelf', 'bookSeed', 1, 88, 1],
  ['stairs', 'stepCount', 3, 16, 3], ['stairs', 'railingMode', 0, 3, 0],
  ['katana', 'showScabbard', 1, 0, 1],
] as const) {
  test(`${kind}.${key} interpolates or holds until the next key`, () => {
    const scene = createDefaultScene(800, 600), object = createProp(kind);
    scene.objects = [object];
    setPropParam(object, key, from);
    const first = captureScene3DKeyframe(scene, 0, 'linear');
    setPropParam(object, key, to);
    scene.keyframes = [first, captureScene3DKeyframe(scene, 10, 'linear')];
    const at = (frame: number) => getPropParam(evaluateScene3DAtFrame(scene, frame).objects[0], key);
    assert.equal(at(0), from);
    assert.equal(at(5), mid);
    if (mid === from) for (let frame = 1; frame < 10; frame++) assert.equal(at(frame), from);
    assert.equal(at(10), to);
  });
}

function build(kind: PropKind, params: Record<string, number> = {}) {
  const object = createProp(kind), group = new T.Group(), material = new T.MeshBasicMaterial();
  for (const [key, value] of Object.entries(params)) setPropParam(object, key, value);
  const controller = createParametricPropController(object, group, material, false);
  assert.ok(controller, kind);
  return { object, group, controller, dispose() { controller.dispose(); material.dispose(); } };
}

test('books share a persistent channel-1 atlas and shelf spines vary deterministically', async () => {
  await waitForBookAtlas();
  const atlas = getBookAtlasTexture();
  assert.equal(atlas.channel, 1);
  assert.equal(atlas.flipY, true);
  assert.equal(atlas.colorSpace, T.SRGBColorSpace);
  let disposed = false;
  const onDispose = () => { disposed = true; };
  atlas.addEventListener('dispose', onDispose);
  const shelf = build('bookshelf', { bookDensity: 1, bookSeed: 42 });
  try {
    for (const kind of ['book_hardcover', 'book_paperback', 'book_open', 'bookshelf'] as const) {
      const model = kind === 'bookshelf' ? shelf : build(kind);
      model.controller.update(model.object, false);
      assert.ok(model.group.children.length);
      for (const child of model.group.children) {
        assert.ok(child instanceof T.Mesh);
        const g = child.geometry, uv = g.getAttribute('uv1');
        assert.equal(uv.itemSize, 2);
        assert.equal(uv.count, g.getAttribute('position').count);
        for (const value of uv.array) assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
        const mat = child.material as T.MeshStandardMaterial;
        if (kind === 'book_hardcover' && mat.color.getHex() === 0xcbb590) assert.equal(mat.map, null);
        else assert.equal(mat.map, atlas);
      }
      if (model !== shelf) model.dispose();
      assert.equal(disposed, false);
    }
    assert.equal(shelf.group.children.length, 1);
    const uv = (shelf.group.children[0] as T.Mesh).geometry.getAttribute('uv1');
    const slots = new Set<number>();
    let previous = -1;
    for (let i = 20; i < uv.count; i += 24) {
      const slot = Math.floor(uv.getX(i) * 12);
      assert.notEqual(slot, previous);
      previous = slot;
      slots.add(slot);
      const x0 = Math.round(slot * 1024 / 12) + 3, x1 = Math.round((slot + 1) * 1024 / 12) - 3;
      for (let j = 0; j < 4; j++) {
        assert.equal(uv.getX(i + j) * 1024, j === 1 || j === 2 ? x1 : x0);
        assert.equal(uv.getY(i + j) * 1024, j < 2 ? 515 : 1021);
      }
    }
    assert.ok(slots.size > 1);
    const repeat = build('bookshelf', { bookDensity: 1, bookSeed: 42 });
    assert.deepEqual((repeat.group.children[0] as T.Mesh).geometry.getAttribute('uv1').array, uv.array);
    repeat.dispose();
  } finally {
    shelf.dispose();
    atlas.removeEventListener('dispose', onDispose);
  }
  assert.equal(disposed, false);
  assert.equal(getBookAtlasTexture(), atlas);
});

test('book titles and printed pages face up, with the head at -Z and spine text facing -X', () => {
  // Compare print orientation against positions, independently of vertex winding.
  function check(child: T.Object3D, start: number, count: number, axis: 'x' | 'y', left: number, right: number,
    bottom: number, top: number) {
    const g = (child as T.Mesh).geometry, pos = g.getAttribute('position'), uv = g.getAttribute('uv1');
    // Rounded corners stop short of the full board dimensions on the title face.
    const bounds = new T.Box3().setFromBufferAttribute(pos as T.BufferAttribute), point = new T.Vector3();
    for (let i = start; i < start + count; i++) {
      bounds.getParameter(point.fromBufferAttribute(pos, i), point);
      if (axis === 'y' && start === 0) {
        // The hardcover wraps around a semicircle.
        point.y = Math.acos(1 - 2 * point.y) / Math.PI;
      }
      assert.ok(Math.abs(uv.getX(i) * 1024 - (left + (right - left) * point[axis])) < .001);
      assert.ok(Math.abs(uv.getY(i) * 1024 - (top + (bottom - top) * point.z)) < .001);
    }
  }
  for (const kind of ['book_hardcover', 'book_paperback'] as const) {
    const model = build(kind), soft = kind === 'book_paperback';
    const [, cover, , spine] = model.group.children;
    check(cover, 50, 25, 'x', soft ? 259 : 3, soft ? 509 : 253, 3, 477);
    check(spine, soft ? 25 : 0, soft ? 25 : (spine as T.Mesh).geometry.getAttribute('position').count,
      'y', soft ? 430 : 3, soft ? 509 : 82, 515, 1021);
    model.dispose();
  }
  const open = build('book_open', { openAngle: 180 });
  check(open.group.children[2], 0, 82, 'x', 515, 767, 67, 477);
  check(open.group.children[9], 0, 82, 'x', 768, 1021, 67, 477);
  open.dispose();
});

function inspect(group: T.Group) {
  group.updateMatrixWorld(true);
  const bounds = new T.Box3(), point = new T.Vector3(), meshes: T.Mesh[] = [];
  let triangles = 0, treadTop = -Infinity;
  group.traverseVisible(mesh => {
    if (!(mesh instanceof T.Mesh)) return;
    meshes.push(mesh);
    const g = mesh.geometry, pos = g.getAttribute('position'), uv = g.getAttribute('uv');
    assert.ok(pos?.count && uv && uv.count === pos.count && uv.itemSize === 2, mesh.name);
    triangles += (g.index?.count ?? pos.count) / 3;
    for (let i = 0; i < pos.count; i++) {
      point.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z));
      bounds.expandByPoint(point);
      if (mesh.name === 'oak') treadTop = Math.max(treadTop, point.y);
      const u = uv.getX(i), v = uv.getY(i);
      assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, `${mesh.name} UV (${u}, ${v})`);
    }
  });
  assert.ok(triangles > 0 && Number.isInteger(triangles));
  return { bounds, triangles, meshes, treadTop };
}

test('Umbrella ribs and fabric clear the shaft, expand strictly and retain every UV', () => {
  const model = build('umbrella');
  let previous = 0;
  let baseline: number[][] | undefined;
  for (const open of [0, .25, .5, .75, 1]) {
    setPropParam(model.object, 'open', open);
    model.controller.update(model.object, false);
    const { meshes } = inspect(model.group);
    const uv = meshes.map(m => Array.from(m.geometry.getAttribute('uv').array));
    baseline ??= uv;
    assert.deepEqual(uv, baseline);
    // Two 96 × 32 fabric grids and eight capped 8 × 26 main rib tubes.
    const surfaces = meshes.filter(m => m.geometry.attributes.position.count === 97 * 33);
    const ribs = meshes.filter(m => m.geometry.attributes.position.count === 9 * 27 + 16);
    assert.equal(surfaces.length, 2);
    assert.equal(ribs.length, 8);
    let radius = 0;
    for (const mesh of [...surfaces, ...ribs]) {
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const r = Math.hypot(pos.getX(i), pos.getZ(i));
        if (open === 0) assert.ok(r > .0058, `shaft overlap at ${r}`);
        if (surfaces.includes(mesh)) radius = Math.max(radius, r);
      }
    }
    assert.ok(radius > previous);
    previous = radius;
  }
  model.dispose();
});

test('Books are deterministic, varied, and all eight rotated corners fit each shelf', () => {
  const rows = [[.0738, .215], [.3412, .192], [.5851, .200], [.8372, .224], [1.1129, .282], [1.4503, .292]];
  for (const seed of [1, 42, 999]) {
    let count = 0;
    for (const density of [.35, .7, 1]) {
      const books = computeBookshelfLayout(density, seed);
      assert.ok(books.length > count);
      count = books.length;
      assert.deepEqual(books, computeBookshelfLayout(density, seed));
      const other = computeBookshelfLayout(density, seed === 999 ? 1 : seed + 1);
      assert.ok(books.filter((b, i) => Math.abs(b.position[0] - (other[i]?.position[0] ?? Infinity)) > .001).length > count / 2);
      for (const book of books) {
        const [restY, height] = rows[book.layer], ceilY = restY + height;
        const rotation = new T.Euler(...book.rotation), center = new T.Vector3(...book.position);
        assert.equal(book.corners.length, 8);
        for (let i = 0; i < 8; i++) {
          const corner = new T.Vector3(...book.size).multiply(new T.Vector3(
            i & 1 ? .5 : -.5, i & 2 ? .5 : -.5, i & 4 ? .5 : -.5,
          )).applyEuler(rotation).add(center);
          assert.ok(corner.distanceTo(new T.Vector3(...book.corners[i])) < 1e-8);
          assert.ok(corner.y >= restY - 1e-4 && corner.y <= ceilY - .004);
          assert.ok(Math.abs(corner.x) <= .525 && Math.abs(corner.z) <= .23);
        }
      }
    }
    assert.ok(count >= 90 && count <= 360, `full shelf: ${count}`);
  }
});

for (const stepCount of [3, 6, 12, 16]) {
  test(`${stepCount} steps have accurate rise and all four railing modes`, () => {
    const counts: number[] = [];
    for (const railingMode of [0, 1, 2, 3]) {
      const model = build('stairs', { stepCount, railingMode });
      const { bounds, triangles, treadTop } = inspect(model.group);
      const height = stepCount * .17;
      assert.ok(Math.abs(bounds.min.y) < 1e-5);
      assert.ok(Math.abs(treadTop - height) < 1e-5, String(treadTop));
      assert.ok(Math.abs(bounds.max.y - height - (railingMode ? .9 : 0)) < (railingMode ? .025 : 1e-5));
      counts.push(triangles);
      model.dispose();
    }
    assert.ok(counts[1] > counts[0] && counts[2] === counts[1] && counts[3] > counts[2]);
  });
}

for (const kind of ['book_hardcover', 'book_paperback', 'book_open', 'desk_lamp', 'drawer_cabinet',
  'coffee_cup', 'smartphone', 'laptop', 'doorWall', 'window_wall', 'cafe_counter', 'blackboard',
  'arch_gate', 'pillar', 'fence'] as const) {
  for (const angle of kind === 'book_open' ? [30, 150, 180] : [undefined]) {
    test(`${kind} ${angle ?? ''} has finite geometry, valid UVs and correct placement`, () => {
      const model = build(kind, angle === undefined ? {} : { openAngle: angle });
      const { bounds } = inspect(model.group);
      if (kind !== 'blackboard') assert.ok(Math.abs(bounds.min.y) < 1e-4, String(bounds.min.y));
      model.dispose();
    });
  }
}
