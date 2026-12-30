import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decompressTileBuffer } from '@atelier/shared';
import { unpackClipProject } from '../src/engine/clipProjectImporter.ts';

const fixture = process.env.CLIP_FOLDER_CHILDREN_FIXTURE ?? join(homedir(),'Downloads','動畫檔案.clip');
const childNames = [
  '分割ライン  的複製',
  '安全フレーム  的複製',
  'メインフレーム  的複製',
  'タップ  的複製',
  'タップ＿フチ  的複製',
];

test('CLIP imports pixels for every child of the collapsed LO用紙 folder', {
  skip: process.env.CLIP_FOLDER_CHILDREN_FIXTURE || existsSync(fixture) ? false : '動畫檔案.clip is unavailable',
}, async () => {
  const project = await unpackClipProject(readFileSync(fixture), '動畫檔案.clip');
  const folder = project.layers.find(layer => layer.name === 'LO用紙  的複製');
  assert(folder, 'missing LO用紙 folder');
  assert.equal(folder.layerType, 'group');

  const children = project.layers.filter(layer => layer.parentId === folder.id);
  assert.deepEqual(children.map(layer => layer.name).sort(), [...childNames].sort());

  for (const child of children) {
    const provider = project.layerTileProviders?.[child.id];
    assert(provider, `${child.name}: missing tile provider`);
    let visiblePixels = 0;
    for (const tile of await provider()) {
      const pixels = decompressTileBuffer(tile.data, tile.compression, tile.width * tile.height * 4);
      for (let index = 3; index < pixels.length; index += 4) {
        if (pixels[index] > 0) visiblePixels++;
      }
    }
    assert(visiblePixels > 0, `${child.name}: no pixels with positive alpha`);
  }
});
