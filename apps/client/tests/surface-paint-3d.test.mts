import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { coverStroke, coverView, islandOutlines, seamCopies } from '../src/engine/reference3d/surfaceRaster.ts';
import { layOutModel, modelSeeds, worldGeometry } from '../src/engine/reference3d/surfaceTarget.ts';
import { setCanvasHistory, type PaintStep } from '../src/engine/reference3d/canvasHistory';
import { metresPerTexture, normalPixels } from '../src/engine/reference3d/surfaceExport.ts';
import { ALL_PARTS, surfacePaint3d, SURFACE_TEX_SIZE, type PaintTarget, type SurfaceLook } from '../src/engine/reference3d/surfacePaint3d.ts';
import { scene3dStore, parseModelEntryName } from '../src/engine/reference3d/scene3dStore.ts';
import { createProp, sceneModelHashes, normalizeScene3D } from '../src/engine/reference3d/scene3d.ts';

const SIZE = SURFACE_TEX_SIZE;
const GOLD = { enabled: true, metallic: 1, smoothness: 1, bump: 0.5, iridescence: 0, envPreset: 'studio_window' as const, bands: 1.6 };
const NO_PARTS = Object.fromEntries(Object.keys(ALL_PARTS).map((k) => [k, false])) as typeof ALL_PARTS;
const look = (more: Partial<SurfaceLook> = {}): SurfaceLook => ({ color: '#ff0000', opacity: 1, material: GOLD, ...more });

/** Two 1 m squares side by side in space, far apart in the texture */
function seam() {
  const g = new THREE.Group();
  for (const [x, u] of [[-0.5, 0], [0.5, 0.6]]) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const uv = plane.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u + uv.getX(i) * 0.4, uv.getY(i) * 0.4);
    const m = new THREE.Mesh(plane);
    m.position.x = x;
    g.add(m);
  }
  return worldGeometry(g);
}
const targetOf = (objId: string, geometry = seam()): PaintTarget => ({ objId, baseColor: '#808080', seeds: [], geometry });
const at = (px: Uint8ClampedArray, u: number, v: number) => [...px.slice((Math.floor(v * SIZE) * SIZE + Math.floor(u * SIZE)) * 4).subarray(0, 4)];

test('a stroke runs across a texture seam and leaves the space between alone', () => {
  const hit = new Float32Array(SIZE * SIZE);
  coverStroke(seam(), SIZE, [-0.3, 0, 0], [0.3, 0, 0], [0, 0, 1], 0.05, (i, c) => { hit[i] = Math.max(hit[i], c); });
  const read = (u: number, v: number) => hit[Math.floor(v * SIZE) * SIZE + Math.floor(u * SIZE)];
  assert.equal(read(0.38, 0.2), 1, 'left of the seam');
  assert.equal(read(0.62, 0.2), 1, 'right of the seam');
  assert.equal(read(0.5, 0.2), 0, 'the unused part of the texture');
  assert.equal(read(0.38, 0.24), 0, 'beyond the brush');
  assert.equal(read(0.05, 0.2), 0, 'before the stroke starts');
});

test('a stroke only lands on surfaces that face the same way', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.02));
  const g = worldGeometry(box);
  const facing = (n: [number, number, number]) => {
    let count = 0;
    coverStroke(g, 256, [0, 0, 0], [0, 0, 0], n, 0.2, () => { count += 1; });
    return count;
  };
  assert.ok(facing([0, 0, 1]) > 0);
  const front = new Set<number>(), back = new Set<number>();
  // Every side of a plain box uses the whole texture, so count per side instead of comparing texels
  coverStroke({ ...g, uv: g.uv.map((v, i) => (Math.floor(i / 8) === 4 && i % 2 === 0 ? v * 0.5 : Math.floor(i / 8) === 5 && i % 2 === 0 ? 0.5 + v * 0.5 : v)) as Float32Array }, 256, [0, 0, 0], [0, 0, 0], [0, 0, 1], 0.2, (i) => { (i % 256 < 128 ? front : back).add(i); });
  assert.ok(front.size > 0 && back.size === 0, 'the thin box is not painted through');
});

test('a picture lands where the camera sees it, and not on what is hidden', () => {
  const g = new THREE.Group();
  const near = new THREE.Mesh(new THREE.PlaneGeometry(1, 1)), far = new THREE.Mesh(new THREE.PlaneGeometry(4, 4));
  far.position.z = -1;
  for (const [m, u] of [[near, 0], [far, 0.5]] as const) {
    const uv = m.geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setX(i, u + uv.getX(i) * 0.5);
    g.add(m);
  }
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  cam.position.z = 3;
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const seen = new Map<number, [number, number]>();
  coverView(worldGeometry(g), 256, vp.elements, 1, (i, u, v) => seen.set(i, [u, v]));
  const read = (u: number, v: number) => seen.get(Math.floor(v * 256) * 256 + Math.floor(u * 256));
  const middle = read(0.25, 0.5)!;
  assert.ok(Math.abs(middle[0] - 0.5) < 0.01 && Math.abs(middle[1] - 0.5) < 0.01);
  assert.ok(read(0.25, 0.95)![1] < 0.4, 'the top of the plane is at the top of the picture');
  assert.equal(read(0.75, 0.5), undefined, 'the far plane is hidden behind the near one');
  assert.ok(read(0.75, 0.85), 'and visible beside it');
});

test('paint: one stroke does not build up, undo brings everything back, parts can be left alone', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const target = targetOf('paint-a');
  const { albedo, look: surf } = surfacePaint3d.pixels(target);
  const before = albedo.slice(), surfBefore = surf.slice();
  const half = look({ opacity: 0.5 });
  surfacePaint3d.begin(target, half, 0.05);
  for (const x of [-0.3, -0.1, -0.3, -0.1]) surfacePaint3d.strokeTo([x, 0, 0], [0, 0, 1]);
  surfacePaint3d.end();
  const [r, g] = at(albedo, 0.2 + -0.2 * 0.4 + 0.2, 0.2);
  assert.ok(Math.abs(r - 192) <= 2 && Math.abs(g - 64) <= 2, `half red over grey: ${r},${g}`);
  assert.equal(at(surf, 0.32, 0.2)[2], Math.round(255 * 0.502) , 'half metal');
  const painted = albedo.slice();
  assert.equal(steps.length, 1, 'one stroke is one step');
  assert.equal(await surfacePaint3d.swap(steps[0]), true);
  assert.deepEqual(albedo, before);
  assert.deepEqual(surf, surfBefore);
  assert.equal(surfacePaint3d.getTextures('paint-a'), null, 'without any paint the object keeps its own look');
  await surfacePaint3d.swap(steps[0]);
  assert.deepEqual(albedo, painted, 'and redo paints it again');
  assert.ok(surfacePaint3d.getTextures('paint-a'));
  await surfacePaint3d.swap(steps[0]);
  surfacePaint3d.begin(target, half, 0.05);
  surfacePaint3d.strokeTo([0, 0, 0], [0, 0, 1]);
  surfacePaint3d.cancel();
  assert.deepEqual(albedo, before, 'a stroke that was called off leaves nothing');
  assert.equal(steps.length, 1);

  surfacePaint3d.fill(target, look({ parts: { ...NO_PARTS, gloss: true, metal: true, rainbow: true } }));
  assert.deepEqual(albedo, before, 'changing the finish keeps the colours');
  assert.equal(at(surf, 0.9, 0.9)[2], 255);
  surfacePaint3d.clear(target);
  assert.equal(at(surf, 0.9, 0.9)[2], 0, 'clearing takes the metal off again');
  assert.ok(steps[1].bytes < 3e6, `one colour all over is kept small: ${steps[1].bytes}`);
  setCanvasHistory(null);
});

test('each part can be painted on its own', () => {
  const values = (p: { albedo: Uint8ClampedArray; look: Uint8ClampedArray; relief: Uint8ClampedArray; glow?: Uint8ClampedArray; glass?: Uint8ClampedArray }) => {
    const [r] = at(p.albedo, 0.2, 0.2), [rainbow, gloss, metal] = at(p.look, 0.2, 0.2), [height, crease, foil] = at(p.relief, 0.2, 0.2);
    return { color: r, gloss, metal: [metal, crease, foil].join(), rainbow, relief: height, glow: p.glow ? at(p.glow, 0.2, 0.2).slice(0, 3).join() : '0,0,0', glass: p.glass ? at(p.glass, 0.2, 0.2)[0] : 0 };
  };
  const material = { ...GOLD, iridescence: 1, glow: 0.5, glass: 1 };
  for (const part of Object.keys(ALL_PARTS) as Array<keyof typeof ALL_PARTS>) {
    const target = targetOf(`part-${part}`);
    const before = values(surfacePaint3d.pixels(target));
    surfacePaint3d.fill(target, look({ material, parts: { ...NO_PARTS, [part]: true } }));
    const after = values(surfacePaint3d.pixels(target));
    for (const k of Object.keys(before) as Array<keyof typeof before>) (k === part ? assert.notDeepEqual : assert.deepEqual)(after[k], before[k], `${part} painted: ${k}`);
  }
  assert.equal(surfacePaint3d.pixels(targetOf('part-color')).glow, undefined, 'no texture for light that is not there');
  surfacePaint3d.fill(targetOf('part-glow'), look({ eraser: true }));
  assert.deepEqual(at(surfacePaint3d.pixels(targetOf('part-glow')).glow!, 0.2, 0.2).slice(0, 3), [0, 0, 0], 'the eraser puts the light out');
});

test('undo takes the light away again, texture and all', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const target = targetOf('glow-undo');
  surfacePaint3d.fill(target, look());
  surfacePaint3d.fill(target, look({ material: { ...GOLD, glow: 1 }, parts: { ...NO_PARTS, glow: true } }));
  const lit = surfacePaint3d.pixels(target).glow!.slice();
  await surfacePaint3d.swap(steps[1]);
  assert.equal(surfacePaint3d.pixels(target).glow, undefined);
  assert.equal(surfacePaint3d.getTextures('glow-undo')!.glowMap, null);
  await surfacePaint3d.swap(steps[1]);
  assert.deepEqual(surfacePaint3d.pixels(target).glow, lit);
  setCanvasHistory(null);
});

test('a painted object turns to glass and keeps its colours, and undo brings back what it was', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const target = targetOf('glass-undo');
  surfacePaint3d.fill(target, look());
  const painted = surfacePaint3d.pixels(target).albedo.slice(), finish = surfacePaint3d.pixels(target).look.slice();
  const glass = { enabled: true, metallic: 0, smoothness: 0.98, bump: 0, iridescence: 0, envPreset: 'studio_window' as const, bands: 1.6, glass: 1 };
  surfacePaint3d.fill(target, look({ material: glass, parts: { ...ALL_PARTS, color: false } }));
  const now = surfacePaint3d.pixels(target);
  assert.deepEqual(now.albedo, painted, 'colours stay');
  assert.equal(at(now.glass!, 0.2, 0.2)[0], 255);
  assert.deepEqual(at(now.look, 0.2, 0.2).slice(0, 3)[2], 0, 'no metal left under the glass');
  assert.ok(surfacePaint3d.getTextures('glass-undo')!.glassMap);
  await surfacePaint3d.swap(steps[1]);
  assert.equal(surfacePaint3d.pixels(target).glass, undefined);
  assert.equal(surfacePaint3d.getTextures('glass-undo')!.glassMap, null);
  assert.deepEqual(surfacePaint3d.pixels(target).look, finish);
  await surfacePaint3d.swap(steps[1]);
  assert.equal(at(surfacePaint3d.pixels(target).glass!, 0.2, 0.2)[0], 255, 'and redo makes it glass again');
  // An opaque material on top closes it
  surfacePaint3d.fill(target, look());
  assert.equal(at(surfacePaint3d.pixels(target).glass!, 0.2, 0.2)[0], 0);
  setCanvasHistory(null);
});

test('a tap turns everything in one colour to foil; its roughness can be changed afterwards and undone', async () => {
  const steps: PaintStep[] = [];
  setCanvasHistory({ canUndo: false, canRedo: false, undo() {}, redo() {}, paint: (step) => steps.push(step), mentions: () => false });
  const target = targetOf('wand'), plain = { ...GOLD, enabled: false };
  // Two red marks on a blue sheet
  surfacePaint3d.fill(target, look({ color: '#1030a0', material: plain }));
  for (const u of [0.1, 0.9]) { surfacePaint3d.begin(target, look({ color: '#e02020', material: plain }), 0.05); surfacePaint3d.strokeToUv({ u, v: 0.5 }); surfacePaint3d.end(); }
  const px = surfacePaint3d.pixels(target), colours = px.albedo.slice(), finish = px.look.slice();
  const both = surfacePaint3d.sameColour(target, { u: 0.1, v: 0.5 }, 0.12, false), one = surfacePaint3d.sameColour(target, { u: 0.1, v: 0.5 }, 0.12, true);
  const has = (area: Uint8Array, u: number) => area[Math.floor(0.5 * SIZE) * SIZE + Math.floor(u * SIZE)];
  assert.deepEqual([has(both, 0.1), has(both, 0.5), has(both, 0.9)], [255, 0, 255]);
  assert.deepEqual([has(one, 0.1), has(one, 0.5), has(one, 0.9)], [255, 0, 0]);
  const before = steps.length;
  surfacePaint3d.dress(target, both, look({ material: { ...GOLD, smoothness: 0.9 } }));
  const smooth = surfacePaint3d.pixels(target).look.slice();
  surfacePaint3d.dress(target, both, look({ material: { ...GOLD, smoothness: 0.2 } }));
  const now = surfacePaint3d.pixels(target);
  assert.deepEqual(now.albedo, colours, 'the picture keeps its colours');
  assert.ok(at(now.look, 0.1, 0.5)[1] > at(smooth, 0.1, 0.5)[1] + 100, 'rougher');
  assert.deepEqual([at(now.relief, 0.9, 0.5)[2], at(now.relief, 0.5, 0.5)[2]], [255, 0], 'foil on the marks only');
  assert.equal(steps.length, before + 2);
  await surfacePaint3d.swap(steps[before + 1]);
  assert.deepEqual(surfacePaint3d.pixels(target).look, smooth);
  await surfacePaint3d.swap(steps[before]);
  assert.deepEqual(surfacePaint3d.pixels(target).look, finish);
  await surfacePaint3d.swap(steps[before]);
  assert.deepEqual(surfacePaint3d.pixels(target).look, smooth, 'redo');
  setCanvasHistory(null);
});

test('paint runs a few texels past the edges of a piece, and no further', () => {
  const geometry = seam();
  const { edge, copies } = seamCopies(geometry, 256, 4);
  const beside = new Set([...copies.values()].flat());
  assert.ok(copies.size > 300 && beside.size > 1000);
  for (const source of copies.keys()) assert.ok(edge[source >> 3] & (1 << (source & 7)));
  const x = 0.4 * 256, row = 50;
  assert.ok(beside.has(row * 256 + Math.ceil(x + 2.5)) && !beside.has(row * 256 + Math.ceil(x + 9)), 'just outside the first square');
  const target = targetOf('gutter');
  surfacePaint3d.begin(target, look(), 0.05);
  surfacePaint3d.strokeTo([0, 0, 0], [0, 0, 1]);
  surfacePaint3d.end();
  const { albedo } = surfacePaint3d.pixels(target);
  assert.deepEqual(at(albedo, 0.4 + 3.5 / SIZE, 0.2).slice(0, 3), [255, 0, 0], 'outside the edge');
  assert.deepEqual(at(albedo, 0.6 - 3.5 / SIZE, 0.2).slice(0, 3), [255, 0, 0], 'and at the other side of the seam');
  assert.deepEqual(at(albedo, 0.5, 0.2).slice(0, 3), [128, 128, 128]);
});

test('exported normals lean away from raised paint, by the real size of the object', async () => {
  const geometry = seam();
  assert.ok(Math.abs(metresPerTexture(geometry) - 2.5) < 1e-3, 'one metre is 0.4 of the texture');
  const size = 64, relief = new Uint8ClampedArray(size * size * 4).map((_, i) => (i % 4 === 0 ? 128 : i % 4 === 3 ? 255 : 0)), flat = new Uint8ClampedArray(size * size * 4);
  assert.equal(await normalPixels({ size, albedo: flat, look: flat, relief }, 1), null, 'smooth: no picture');
  for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) relief[(y * size + x) * 4] = 255;
  const n = (await normalPixels({ size, albedo: flat, look: flat, relief }, 0.05))!;
  const px = (x: number, y: number) => [...n.subarray((y * size + x) * 4, (y * size + x) * 4 + 3)];
  assert.deepEqual(px(30, 30), [128, 128, 255]);
  assert.ok(px(19, 30)[0] < 100 && px(40, 30)[0] > 156, 'left side faces left, right side right');
  assert.ok(px(30, 19)[1] < 100 && px(30, 40)[1] > 156, 'green towards v = 1');
});

test('flat view: strokes and pictures land the right way up', () => {
  const target = targetOf('paint-b');
  surfacePaint3d.begin(target, look(), 0.02);
  surfacePaint3d.strokeToUv({ u: 0.2, v: 0.9 });
  surfacePaint3d.strokeToUv({ u: 0.4, v: 0.9 });
  surfacePaint3d.end();
  const { albedo } = surfacePaint3d.pixels(target);
  assert.deepEqual(at(albedo, 0.3, 0.9).slice(0, 3), [255, 0, 0]);
  assert.deepEqual(at(albedo, 0.3, 0.1).slice(0, 3), [128, 128, 128]);
  // Top row blue, the rest see-through
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let x = 0; x < 4; x++) data.set([0, 0, 255, 255], x * 4);
  surfacePaint3d.stampFlat(target, { width: 4, height: 4, data } as unknown as ImageData, look(), true);
  assert.deepEqual(at(albedo, 0.7, 0.97).slice(0, 3), [0, 0, 255], 'the top of a picture goes to the top');
  assert.deepEqual(at(albedo, 0.7, 0.1).slice(0, 3), [128, 128, 128]);
});

test('only foil is marked as foil, with its creases and rainbow', () => {
  const target = targetOf('paint-c');
  const { look: surf, relief } = surfacePaint3d.pixels(target);
  surfacePaint3d.fill(target, look({ material: { ...GOLD, metallic: 0 } }));
  assert.ok(!surfacePaint3d.getTextures('paint-c')!.foil);
  assert.equal(at(relief, 0.5, 0.5)[2], 0);
  surfacePaint3d.fill(target, look({ material: { ...GOLD, iridescence: 1 } }));
  assert.deepEqual(surfacePaint3d.getTextures('paint-c')!.foil, { envPreset: 'studio_window', bands: 1.6 });
  assert.deepEqual(at(relief, 0.5, 0.5).slice(1, 3), [128, 255]);
  assert.equal(at(surf, 0.5, 0.5)[0], 255);
});

test('imported models: every material gets its own place, pictures stand upright', () => {
  const g = new THREE.Group();
  const picture = new THREE.Texture({ width: 2, height: 2 } as unknown as HTMLImageElement);
  picture.flipY = false; // how glTF files are read
  const a = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: picture, roughness: 0.3, metalness: 0.8 }));
  const b = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: '#336699' }));
  const bare = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#112233' }));
  bare.geometry.deleteAttribute('uv');
  g.add(a, b, bare);
  const originalV = a.geometry.getAttribute('uv').getY(0);
  layOutModel(g);
  const box = (m: THREE.Mesh) => new THREE.Box2().setFromPoints(Array.from({ length: m.geometry.getAttribute('uv3').count }, (_, i) => new THREE.Vector2().fromBufferAttribute(m.geometry.getAttribute('uv3') as THREE.BufferAttribute, i)));
  const boxes = [a, b, bare].map(box);
  for (const x of boxes) assert.ok(x.min.x >= 0 && x.min.y >= 0 && x.max.x <= 1 && x.max.y <= 1);
  assert.ok(!boxes[0].intersectsBox(boxes[1]) && !boxes[1].intersectsBox(boxes[2]) && !boxes[0].intersectsBox(boxes[2]));
  const v = a.geometry.getAttribute('uv3').getY(0);
  assert.ok(Math.abs(v - (originalV === 1 ? boxes[0].min.y : boxes[0].max.y)) < 1e-6, 'v is turned to run upwards');
  const seeds = modelSeeds(g);
  assert.equal(seeds.length, 3);
  assert.ok(seeds.some((s) => s.image && s.look!.metalness === 0.8) && seeds.some((s) => s.color === '#336699'));
});

test('texture outlines leave out edges inside a piece', () => {
  const plane = worldGeometry(new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 3, 3)));
  assert.equal(islandOutlines(plane).length / 4, 12);
});

test('paint stays linked to its object: saved with the project, kept through undo', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  scene3dStore.open('paint-canvas', 1000, 1000);
  const card = createProp('folded_card', [0, 0, -3], 'card');
  scene3dStore.update((d) => { d.objects = [card]; });
  scene3dStore.takeCanvasChange();
  scene3dStore.update((d) => { d.objects[0].position = [1, 0, -3]; });
  const change = scene3dStore.takeCanvasChange()!;
  const hash = 'a'.repeat(64);
  assert.equal(scene3dStore.setPaintFile(card.id, hash), true);
  assert.equal(scene3dStore.setPaintFile('nobody', hash), false);
  scene3dStore.update((d) => { d.overlay.opacity = 0.3; d.objects.push(createProp('car', [0, 0, -8], 'late')); });
  scene3dStore.applyCanvasChange('paint-canvas', change.after, change.before);
  assert.deepEqual(scene3dStore.get().objects.map((o) => o.name), ['card', 'late'], 'undo leaves what came later');
  const now = scene3dStore.get().objects[0];
  assert.deepEqual(now.position, [0, 0, -3]);
  assert.equal(now.paintTextureId, hash, 'undoing a move keeps the paint');
  assert.deepEqual(sceneModelHashes(normalizeScene3D(scene3dStore.get())), [hash], 'and the file goes into the project');
  assert.deepEqual(parseModelEntryName(`scene3d/models/${hash}.paint`), { hash, format: 'paint' });
  assert.equal(scene3dStore.mentions(hash), true);
  assert.equal(scene3dStore.mentions('b'.repeat(64)), false);
});
