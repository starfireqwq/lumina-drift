import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import {
  checkShotFolderTarget, isSafeRelPath, otherShotFolderLock, readShotFolderDigests, writeShotFolder, writeShotFolderLock,
  zipShotFolder, SHOT_FOLDER_LOCK,
} from '../electron/shotFolder.ts';
import { saveShotFolder, digestShotGroup, isShotFolderProjectPath, shotFolderKeys } from '../src/engine/shotProjectFile.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shotfolder-'));
const json = JSON.stringify({ format: 'lumina-drift-shot-project', schemaVersion: 1 });

test('file paths inside a shot folder stay inside it', () => {
  assert.ok(isSafeRelPath('layers/a.png'));
  assert.ok(!isSafeRelPath('../x'));
  assert.ok(!isSafeRelPath('/abs'));
  assert.ok(!isSafeRelPath('a\\b'));
  assert.ok(!isSafeRelPath('a//b'));
  assert.ok(isShotFolderProjectPath('C:\\film\\project.json'));
  assert.ok(!isShotFolderProjectPath('C:\\film\\project.json.bak'));
});

test('a folder save writes changed shots, keeps the others and drops removed ones', async () => {
  const dir = tmp();
  await writeShotFolder(dir, {
    projectJson: json, previewPng: enc('png'), keepDirs: ['shots/a/', 'shots/b/', 'shared/'], digests: {},
    groups: [
      { dir: 'shots/a/', digest: 'da', files: [{ path: 'project.json', data: enc('{}') }, { path: 'layers/x.png', data: enc('A1') }] },
      { dir: 'shots/b/', digest: 'db', files: [{ path: 'layers/y.png', data: enc('B1') }] },
      { dir: 'shared/', digest: 'ds', files: [{ path: 'layers/z.png', data: enc('S') }] },
    ],
  });
  assert.equal(fs.readFileSync(path.join(dir, 'shots/a/layers/x.png'), 'utf8'), 'A1');
  assert.deepEqual(await readShotFolderDigests(dir), { 'shots/a/': 'da', 'shots/b/': 'db', 'shared/': 'ds' });
  // Only b changes; a is carried over; shared is gone
  const before = fs.statSync(path.join(dir, 'shots/a/layers/x.png')).mtimeMs;
  await writeShotFolder(dir, {
    projectJson: json, keepDirs: ['shots/a/', 'shots/b/'], digests: { 'shots/a/': 'da' },
    groups: [{ dir: 'shots/b/', digest: 'db2', files: [{ path: 'layers/y2.png', data: enc('B2') }] }],
  });
  assert.equal(fs.statSync(path.join(dir, 'shots/a/layers/x.png')).mtimeMs, before);
  assert.ok(!fs.existsSync(path.join(dir, 'shots/b/layers/y.png')), 'old content of a rewritten shot is gone');
  assert.equal(fs.readFileSync(path.join(dir, 'shots/b/layers/y2.png'), 'utf8'), 'B2');
  assert.ok(!fs.existsSync(path.join(dir, 'shared')));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'shots')).sort(), ['a', 'b']);
  assert.deepEqual(await readShotFolderDigests(dir), { 'shots/a/': 'da', 'shots/b/': 'db2' });
  // A shot that is neither written nor on disk is refused before anything changes
  await assert.rejects(writeShotFolder(dir, { projectJson: json, keepDirs: ['shots/c/'], digests: {}, groups: [] }));
  await assert.rejects(writeShotFolder(dir, {
    projectJson: json, keepDirs: ['shots/a/'], digests: {}, groups: [{ dir: 'shots/a/', digest: 'x', files: [{ path: '../evil', data: enc('x') }] }],
  }));
  assert.ok(!fs.existsSync(path.join(dir, 'shots/evil')));

  // Opening reads the folder as one ZIP in the packed layout (lock and digests left out)
  await writeShotFolderLock(dir);
  const zip = await JSZip.loadAsync(await zipShotFolder(dir));
  const names = Object.keys(zip.files).sort();
  assert.deepEqual(names, ['preview.png', 'project.json', 'shots/a/layers/x.png', 'shots/a/project.json', 'shots/b/layers/y2.png']);
  assert.equal(await zip.file('shots/b/layers/y2.png')!.async('string'), 'B2');
});

test('the save dialog only reuses empty or project folders', async () => {
  const dir = tmp();
  assert.equal(await checkShotFolderTarget(path.join(dir, 'new')), 'ok');
  assert.equal(await checkShotFolderTarget(dir), 'ok');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.equal(await checkShotFolderTarget(dir), 'not-project-folder');
  fs.writeFileSync(path.join(dir, 'project.json'), json);
  assert.equal(await checkShotFolderTarget(dir), 'ok');
});

test('a lock from another computer blocks, a stale or dead one does not', async () => {
  const dir = tmp();
  const now = Date.now();
  const self = { pid: process.pid, host: 'me' };
  fs.writeFileSync(path.join(dir, SHOT_FOLDER_LOCK), JSON.stringify({ pid: 1234, host: 'other', at: now - 1000 }));
  assert.equal((await otherShotFolderLock(dir, self, now))?.host, 'other');
  assert.equal(await otherShotFolderLock(dir, self, now + 2 * 24 * 3600 * 1000), null);
  fs.writeFileSync(path.join(dir, SHOT_FOLDER_LOCK), JSON.stringify({ pid: 2 ** 22 + 7, host: 'me', at: now }));
  assert.equal(await otherShotFolderLock(dir, self, now), null, 'a closed app on this computer');
  fs.writeFileSync(path.join(dir, SHOT_FOLDER_LOCK), JSON.stringify({ pid: process.pid, host: 'me', at: now }));
  assert.equal(await otherShotFolderLock(dir, self, now), null, 'our own lock');
});

test('saving again sends only the shots that changed', async () => {
  const L = (id: string, parentId: string | null, sortOrder: number, extra: Record<string, unknown> = {}) =>
    ({ id, parentId, sortOrder, layerType: 'raster', isVisible: true, name: id, ...extra }) as any;
  let layers = [
    L('s1', null, 100, { layerType: 'group', meta: { shot: {} } }), L('a', 's1', 90),
    L('s2', null, 60, { layerType: 'group', meta: { shot: {} } }), L('c', 's2', 50),
  ];
  const canvas = { id: 'cv', title: 'Film', width: 8, height: 8 } as any;
  let stamp = 0;
  const packOne = async (_c: any, ls: any[]) => {
    const z = new JSZip();
    z.file('project.json', JSON.stringify({ format: 'lumina-drift-project', updatedAt: (stamp += 1) }));
    z.file('layers/hierarchy.json', JSON.stringify(ls));
    return { blob: new Blob([await z.generateAsync({ type: 'uint8array' })]), previewDataUrl: '', meta: {} as any };
  };
  const dir = tmp();
  const desktop = {
    shotFolderDigests: async () => ({ digests: await readShotFolderDigests(dir) }),
    writeShotFolder: async (payload: any) => {
      sent.push(payload.groups.map((g: any) => g.dir));
      await writeShotFolder(dir, payload);
      return { saved: true, filePath: path.join(dir, 'project.json') };
    },
  };
  const sent: string[][] = [];
  const save = () => saveShotFolder({ canvas, layers, getLayerCanvases: async () => [], packOne, appVersion: 't', projectPath: path.join(dir, 'project.json'), desktop });
  await save();
  await save();
  layers = layers.map((l) => (l.id === 'c' ? { ...l, opacity: 0.5 } : l));
  const res = await save();
  assert.deepEqual(sent, [['shots/s1/', 'shots/s2/'], [], ['shots/s2/']]);
  assert.equal(res.written, 1);
  assert.equal(res.total, 2);
  assert.notEqual(
    await digestShotGroup([{ path: 'a', data: enc('1') }]),
    await digestShotGroup([{ path: 'a', data: enc('2') }]),
  );
});

test('a reopened shot (new ids, times and sort numbers) keeps its digest and its folder', async () => {
  const group = (ids: [string, string], canvasId: string, shotId: string, t: number, base: number, pixel = 'P') => {
    const hierarchy = [
      { id: ids[0], canvasId, parentId: shotId, name: 'A', sortOrder: base + 2, createdAt: t, updatedAt: t, ownerId: 'x', isPublic: true },
      { id: ids[1], canvasId, parentId: shotId, name: 'B', sortOrder: base + 1, createdAt: t, updatedAt: t, ownerId: 'x', isPublic: true },
    ];
    return [
      { path: 'layers/hierarchy.json', data: enc(JSON.stringify(hierarchy)) },
      { path: `layers/layer_${ids[0]}.png`, data: enc(pixel) },
      { path: `layers/layer_${ids[1]}.png`, data: enc('Q') },
      { path: 'animation.json', data: enc(JSON.stringify({ tracks: [{ folderId: ids[1] }] })) },
      { path: 'project.json', data: enc(JSON.stringify({ createdAt: t, updatedAt: t, checksum: String(t), canvas: { id: canvasId, width: 10 } })) },
    ];
  };
  const before = await digestShotGroup(group(['a1', 'b1'], 'c1', 's1', 1, 10), 's1');
  const reopened = await digestShotGroup(group(['a2x', 'b2x'], 'c2', 's2', 99, 500), 's2');
  const edited = await digestShotGroup(group(['a2x', 'b2x'], 'c2', 's2', 99, 500, 'P2'), 's2');
  assert.equal(reopened, before);
  assert.notEqual(edited, before);

  assert.deepEqual(
    shotFolderKeys([
      { id: 'n1', meta: { shot: { folderKey: 'old1' } } },
      { id: 'n2', meta: { shot: { folderKey: 'old1' } } }, // a duplicate that kept the key
      { id: 'n3', meta: { shot: {} } },
    ]),
    ['old1', 'n2', 'n3'],
  );
});
