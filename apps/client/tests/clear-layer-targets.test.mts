import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayerModel } from '@atelier/shared';
import { resolveClearLayerTargets, type AnimationFolderClearScope } from '../src/components/workspace/clearLayerTargets.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';

function layer(id: string, layerType: LayerModel['layerType'] = 'raster', parentId?: string, isLocked = false) {
  return { id, layerType, parentId, isLocked } as LayerModel;
}
const raster = layer('r');
const vector = layer('v', 'vector');
const folder = layer('group', 'group');
const nested = layer('nested', 'group', folder.id);
const anim = { ...layer('anim', 'group', folder.id), meta: { animation: { fps: 24 } } };
const cel = layer('cel', 'group', anim.id);
const layers = [
  raster, vector, layer('hiddenFrame', 'raster', anim.id), folder, nested, layer('ink', 'vector', nested.id),
  anim, cel, layer('a', 'raster', cel.id), layer('b', 'vector', cel.id), layer('locked', 'raster', anim.id, true),
  layer('other'), layer('adjust', 'adjustment'), layer('scene', 'scene3d'), layer('text', 'text'),
  { ...layer('file'), meta: { live: { detached: false } } } as LayerModel,
];
function resolve(ids: string[], animationScope?: AnimationFolderClearScope | 'ask', activeLayer = raster) {
  const result = resolveClearLayerTargets({
    layers, activeLayer, selectedLayerIds: new Set(ids), animationScope, currentFrame: 9,
    canEditPixels: l => l.id !== 'other' && l.layerType !== 'group',
    resolveCurrentCelLayer: (folder, frame) => folder === anim && frame === 9 ? cel : null,
  });
  return [result.targets.map(l => l.id), result.animationFolders.map(l => l.id), result.skippedCount];
}

test('active raster and vector, explicit selection wins even when stale', () => {
  assert.deepEqual(resolve([]), [['r'], [], 0]);
  assert.deepEqual(resolve([], undefined, vector), [['v'], [], 0]);
  assert.deepEqual(resolve(['missing']), [[], [], 0]);
});
test('skip locked, denied, adjustment, 3D, text and live content, preserving layer order', () => {
  assert.deepEqual(resolve(['v', 'locked', 'other', 'adjust', 'scene', 'text', 'file', 'r']), [['r', 'v'], [], 6]);
});
test('ordinary nested groups expand once, without bypassing a locked ancestor', () => {
  assert.deepEqual(resolve(['nested', 'ink']), [['ink'], [], 0]);
  const locked = { ...nested, isLocked: true };
  const result = resolveClearLayerTargets({ layers: [locked, layer('ink', 'vector', locked.id)],
    selectedLayerIds: new Set(['ink']), canEditPixels: () => true });
  assert.equal(result.skippedCount, 1);
  assert.deepEqual(result.targets, []);
});
test('ask before touching any animation cel, including explicitly selected off-frame children', () => {
  assert.deepEqual(resolve(['anim', 'hiddenFrame']), [[], ['anim'], 0]);
  assert.deepEqual(resolve(['anim'], 'ask'), [[], ['anim'], 0]);
  assert.deepEqual(resolve(['anim', 'hiddenFrame'], 'current-frame'), [['a', 'b'], [], 0]);
  assert.deepEqual(resolve(['anim'], 'all-frames'), [['hiddenFrame', 'a', 'b'], [], 1]);
});
test('blank frame and invalid cross-folder references never fall back to all frames', () => {
  for (const current of [null, vector]) {
    const result = resolveClearLayerTargets({ layers, selectedLayerIds: new Set(['anim']), animationScope: 'current-frame',
      canEditPixels: () => true, resolveCurrentCelLayer: () => current });
    assert.deepEqual(result.targets, []);
  }
});
test('mixed roots and nested animation folders share a single scope', () => {
  const ids = ['group', 'r', 'anim', 'ink', 'hiddenFrame'];
  assert.deepEqual(resolve(ids), [['r', 'ink'], ['anim'], 0]);
  assert.deepEqual(resolve(ids, 'current-frame'), [['r', 'ink', 'a', 'b'], [], 0]);
  assert.deepEqual(resolve(ids, 'all-frames'), [['r', 'ink', 'hiddenFrame', 'a', 'b'], [], 1]);
});
test('localized labels use only feature vocabulary and preserve counts', () => {
  const keys = 'clearContent clearContentTooltip clearSelectionContent clearAnimFolderTitle clearAnimFolderDesc clearAnimCurrentFrame clearAnimCurrentSelection clearAnimAllFrames clearAnimAllSelection clearedSingle clearedMultiple clearedSelection clearedSkipped clearNothingEditable clearAlreadyEmpty clearChanged'.split(' ');
  const vocabulary = new Set('clear contents layer or folder selection only if present animation choose which frames to sharing the same drawing change together other selected layers will also be cleared current frame in entire all count skipped locked non editable item s nothing here check locks and permissions this area is already empty canvas changed please try again'.split(' '));
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    for (const key of keys) {
      const text = locale.layers[key as keyof typeof locale.layers];
      assert.ok(typeof text === 'string' && text.trim(), key);
      for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) assert.ok(vocabulary.has(word), word);
      if (['clearAnimAllFrames', 'clearAnimAllSelection', 'clearedMultiple', 'clearedSkipped', 'clearedSelection'].includes(key)) {
        assert.ok(text.includes('{count}'), key);
      }
    }
  }
});
