import assert from 'node:assert/strict';
import test from 'node:test';
import { toAtelierBrushPreset, type AssetPackBrushSpec, type CommunityAssetPackManifest } from '../src/plugins/assetPackStore';

const pack = {
  id: 'p', name: 'P', author: 'a', version: '1', description: '',
  paperTextures: [{ id: 'rough', name: 'Rough', kind: 'coldPress', strength: 0.6, scale: 2, blendMode: 'multiply' }],
} as unknown as CommunityAssetPackManifest;
const brush = (over: Partial<AssetPackBrushSpec> = {}) =>
  toAtelierBrushPreset(pack, { id: 'b', name: 'B', size: 20, opacity: 1, hardness: 0.8, ...over }).properties;

test('pack brushes keep their pressure and paper settings', () => {
  assert.equal(brush({ pressureOpacity: false }).dynamics?.opacity?.pressure, false);
  assert.equal(brush({ pressureOpacity: true }).dynamics?.opacity?.pressure, true);
  assert.equal(brush().dynamics, undefined);
  const grain = brush({ textureId: 'rough' });
  assert.deepEqual([grain.textureDensity, grain.textureScale], [0.6, 2]);
  assert.equal(brush({ textureId: 'rough', textureStrength: 0.25 }).textureDensity, 0.25);
  assert.equal(brush({ textureStrength: 0.3 }).textureDensity, 0.3);
  assert.equal(brush({ textureId: 'unknown' }).textureDensity, undefined);
});
