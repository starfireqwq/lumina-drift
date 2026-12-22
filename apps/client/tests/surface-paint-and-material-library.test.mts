import test from 'node:test';
import assert from 'node:assert/strict';
import { findMaterialPreset, materialToPbrBytes } from '../src/engine/materialBrush.ts';
import {
  BUILTIN_MATERIAL_FOLDERS,
  BUILTIN_MATERIAL_ITEMS,
  filterMaterialItems,
} from '../src/services/materialLibrary.ts';

test('plain-language material brush presets map accurately to PBR roughness/metalness/bump bytes', () => {
  const gold = findMaterialPreset('gold_foil');
  const matte = findMaterialPreset('matte');
  const emboss = findMaterialPreset('emboss');
  assert.ok(gold && matte && emboss);

  const goldBytes = materialToPbrBytes(gold);
  const matteBytes = materialToPbrBytes(matte);
  const embossBytes = materialToPbrBytes(emboss);

  assert.ok(goldBytes.metalnessByte >= 240, 'gold foil must have very high metalness');
  assert.ok(goldBytes.roughnessByte <= 50, 'gold foil must be glossy (low roughness)');
  assert.equal(matteBytes.metalnessByte, 0, 'matte paper must be non-metallic');
  assert.ok(matteBytes.roughnessByte >= 200, 'matte paper must have high roughness');
  assert.ok(embossBytes.bumpByte >= 230, 'emboss preset must produce strong raised height');
});

test('material library filters by folder hierarchy, 3D dual categories, tags, and search', () => {
  const folder3d = filterMaterialItems(BUILTIN_MATERIAL_ITEMS, BUILTIN_MATERIAL_FOLDERS, { folderId: 'cat_3d' });
  assert.ok(folder3d.some((i) => i.category === 'model3d'));
  assert.ok(folder3d.some((i) => i.category === 'pose3d'));
  assert.ok(folder3d.every((i) => i.category === 'model3d' || i.category === 'pose3d'));

  const foilItems = filterMaterialItems(BUILTIN_MATERIAL_ITEMS, BUILTIN_MATERIAL_FOLDERS, { tags: ['燙金'] });
  assert.ok(foilItems.length >= 3, 'expected folded card, gold foil brush, gradient, and metallic studio');

  const searched = filterMaterialItems(BUILTIN_MATERIAL_ITEMS, BUILTIN_MATERIAL_FOLDERS, { search: '賀卡' });
  assert.ok(searched.some((i) => i.id === 'builtin_3d_folded_card'));
});
