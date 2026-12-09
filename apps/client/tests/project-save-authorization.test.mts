import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { addAuthorizedProjectPath, normalizeProjectPathKey, parseAuthorizedProjectPaths } from '../electron/projectPathAuthorization.ts';

const projectDirectory = path.resolve('test-projects');
const projectFile = (name: string) => path.join(projectDirectory, name);

test('loads only normalized, absolute paths for supported project formats', () => {
  const lumina = projectFile('Canvas.LUMINA');
  const psd = projectFile('Canvas.psd');
  const ora = projectFile('Canvas.ora');
  const duplicateName = process.platform === 'win32' ? 'CANVAS.lumina' : 'Canvas.LUMINA';
  const duplicate = `${projectDirectory}${path.sep}drafts${path.sep}..${path.sep}${duplicateName}`;
  const paths = parseAuthorizedProjectPaths(JSON.stringify([
    lumina, psd, duplicate, ora, 'relative.lumina', projectFile('Canvas.png'),
    projectFile('Canvas.psd.exe'), projectFile('invalid\0name.ora'), null, 42,
  ]));

  assert.deepEqual([...paths], [normalizeProjectPathKey(psd), normalizeProjectPathKey(lumina), normalizeProjectPathKey(ora)]);
  assert.deepEqual(parseAuthorizedProjectPaths(JSON.stringify([...paths])), paths);
  assert.equal(parseAuthorizedProjectPaths('{bad json').size, 0);
  assert.equal(parseAuthorizedProjectPaths(JSON.stringify({ paths: [lumina] })).size, 0);
});

test('retains the newest 500 paths and refreshes repeated authorizations', () => {
  const files = Array.from({ length: 501 }, (_, index) => projectFile(`canvas-${index}.lumina`));
  const refreshed = `${projectDirectory}${path.sep}.${path.sep}canvas-0.lumina`;
  const loaded = parseAuthorizedProjectPaths(JSON.stringify(files));
  assert.deepEqual([...loaded], files.slice(1).map(normalizeProjectPathKey));

  const startingPaths = parseAuthorizedProjectPaths(JSON.stringify(files.slice(0, 500)));
  assert.equal(addAuthorizedProjectPath(startingPaths, 'relative.ora'), undefined);
  assert.equal(addAuthorizedProjectPath(startingPaths, projectFile('canvas.kra')), undefined);

  const refreshedPaths = addAuthorizedProjectPath(startingPaths, refreshed);
  assert.ok(refreshedPaths);
  const updated = addAuthorizedProjectPath(refreshedPaths, files[500]);
  assert.ok(updated);
  assert.deepEqual([...updated], [...files.slice(2, 500), files[0], files[500]].map(normalizeProjectPathKey));
  assert.deepEqual([...startingPaths], files.slice(0, 500).map(normalizeProjectPathKey));
});

test('preload binds the OS path for dropped Lumina, Photoshop, and OpenRaster projects', () => {
  const source = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8');
  const binding = source.match(/const filePath = webUtils\.getPathForFile\(file\);\s+if \(\/([^/\r\n]+)\/([a-z]*)\.test\(filePath\)\) await ipcRenderer\.invoke\('lumina:bind-dropped-project', filePath\);/);
  assert.ok(binding);
  const [, pattern, flags] = binding;
  assert.ok(pattern);

  const bindsPath = new RegExp(pattern, flags);
  for (const extension of ['lumina', 'psd', 'ora']) {
    assert.equal(bindsPath.test(projectFile(`canvas.${extension}`)), true);
    assert.equal(bindsPath.test(projectFile(`canvas.${extension.toUpperCase()}`)), true);
  }
  assert.equal(bindsPath.test(projectFile('canvas.png')), false);
  assert.equal(bindsPath.test(''), false);
});
