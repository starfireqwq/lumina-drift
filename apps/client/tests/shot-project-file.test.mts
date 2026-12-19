import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { packShotProject, packShotProjectGroups, unpackShotProject, isShotProjectJson, shotSubLayers, type ShotPackCache } from '../src/engine/shotProjectFile.ts';
import { autoSaveProjectStem } from '../electron/autosaveVersions.ts';

const L = (id: string, parentId: string | null, sortOrder: number, extra: Record<string, unknown> = {}) =>
  ({ id, parentId, sortOrder, layerType: 'raster', isVisible: true, name: id, ...extra }) as any;
const shot = (id: string, sortOrder: number, meta: Record<string, unknown> = {}) =>
  L(id, null, sortOrder, { layerType: 'group', meta: { shot: meta }, opacity: 0.5 });

const layers = [
  shot('s1', 100, { number: 'C001' }), L('a', 's1', 90), L('g', 's1', 80, { layerType: 'group' }), L('b', 'g', 70),
  shot('s2', 60), L('c', 's2', 50),
  L('bg', null, 10),
];
const canvas = { id: 'cv', title: 'Film', width: 64, height: 32, bgColor: '#FFFFFF', dpi: 72 } as any;

// A stand-in .lumina: project.json + the layer list, enough to see what goes where
const packOne = async (_c: any, ls: any[], read: () => Promise<any[]>) => {
  const items = await read();
  const z = new JSZip();
  z.file('project.json', JSON.stringify({ format: 'lumina-drift-project' }));
  z.file('layers/hierarchy.json', JSON.stringify(ls));
  z.file('items.json', JSON.stringify(items.map((i) => i.layer.id)));
  const u8 = await z.generateAsync({ type: 'uint8array' });
  return { blob: new Blob([u8]), previewDataUrl: 'data:image/png;base64,AAAA', meta: { canvas } as any };
};
const unpackOne = async (bytes: Uint8Array) => {
  const z = await JSZip.loadAsync(bytes);
  const ls = JSON.parse(await z.file('layers/hierarchy.json')!.async('string'));
  return { meta: { canvas, schemaVersion: 1 } as any, layers: ls, layerPngDataUrls: {}, vectorStrokes: {}, previewDataUrl: null } as any;
};
const budget = { readUint8Array: (f: JSZip.JSZipObject) => f.async('uint8array') } as any;

test('each shot gets its own top-level layer list', () => {
  assert.deepEqual(shotSubLayers(layers, 's1').map((l) => [l.id, l.parentId]), [['a', null], ['g', null], ['b', 'g']]);
  assert.deepEqual(shotSubLayers(layers, 's2').map((l) => l.id), ['c']);
  assert.deepEqual(shotSubLayers(layers, null).map((l) => l.id), ['bg']);
});

test('a project packs to shots/<id>/ + shared/ and comes back as shot folders', async () => {
  const items = layers.filter((l) => l.layerType === 'raster').map((layer) => ({ layer }));
  const res = await packShotProject({ canvas, layers, getLayerCanvases: async () => items as any, packOne, appVersion: 'test' });
  const zip = await JSZip.loadAsync(res.uint8);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
  assert.ok(names.includes('shots/s1/layers/hierarchy.json'));
  assert.ok(names.includes('shots/s2/project.json'));
  assert.ok(names.includes('shared/layers/hierarchy.json'));
  assert.ok(names.includes('preview.png'));
  assert.deepEqual(JSON.parse(await zip.file('shots/s1/items.json')!.async('string')), ['a', 'b']);
  const json = JSON.parse(await zip.file('project.json')!.async('string'));
  assert.ok(isShotProjectJson(json));
  assert.deepEqual(json.shots.map((s: any) => [s.id, s.shot.number ?? null]), [['s1', 'C001'], ['s2', null]]);

  const back = await unpackShotProject(zip, budget, json, unpackOne as any, '/x.luminaproj');
  const byId = new Map(back.layers.map((l) => [l.id, l]));
  assert.equal(byId.get('a')!.parentId, 's1');
  assert.equal(byId.get('b')!.parentId, 'g');
  assert.equal(byId.get('c')!.parentId, 's2');
  assert.equal(byId.get('bg')!.parentId, null);
  assert.equal(byId.get('s1')!.opacity, 0.5);
  // The folder it came from is kept, so saving the reopened project writes into the same folder
  assert.deepEqual(byId.get('s1')!.meta?.shot, { number: 'C001', folderKey: 's1' });
  // Strip order (sortOrder desc) survives, and the shared layer stays at the bottom
  const top = back.layers.filter((l) => l.parentId === null).sort((x, y) => y.sortOrder - x.sortOrder).map((l) => l.id);
  assert.deepEqual(top, ['s1', 's2', 'bg']);
  assert.equal(back.meta.canvas.title, 'Film');
});

test('a newer project format is refused', async () => {
  await assert.rejects(unpackShotProject(new JSZip(), budget, { format: 'lumina-drift-shot-project', schemaVersion: 99 } as any, unpackOne as any));
});

test('autosave packs only the shots whose signature changed', async () => {
  const items = layers.filter((l) => l.layerType === 'raster').map((layer) => ({ layer }));
  let packs = 0;
  const counting = async (...args: Parameters<typeof packOne>) => { packs += 1; return packOne(...args); };
  const cache: ShotPackCache = new Map();
  let version = 1;
  const reuse = { cache, signatureOf: (sub: any[], id: string | null) => JSON.stringify([id, sub.map((l) => l.id), id === 's1' ? version : 0]) };
  const run = () => packShotProjectGroups({ canvas, layers, getLayerCanvases: async () => items as any, packOne: counting, appVersion: 'test', reuse });
  const first = await run();
  assert.equal(packs, 3); // s1, s2, shared
  const again = await run();
  assert.equal(packs, 3);
  assert.deepEqual(again.groups.map((g) => g.digest), first.groups.map((g) => g.digest));
  version = 2;
  await run();
  assert.equal(packs, 4); // only s1 again
  assert.equal(autoSaveProjectStem('Film_cv.autosave-project'), 'Film_cv');
  assert.equal(autoSaveProjectStem('Film_cv.autosave.lumina'), null);
});
