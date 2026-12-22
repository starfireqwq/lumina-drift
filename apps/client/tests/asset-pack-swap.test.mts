import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

const stored = new Map<string, string>();
let refuse: string | null = null;
globalThis.localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (key === refuse) throw new DOMException('full', 'QuotaExceededError');
    stored.set(key, String(value));
  },
  removeItem: (key: string) => { stored.delete(key); },
} as unknown as Storage;

const packs = await import('../src/plugins/assetPackStore');
const { colorHistoryStore } = await import('../src/services/colorHistoryStore');
const { CUSTOM_GRADIENT_PRESETS_STORAGE_KEY, loadCustomGradientPresets, saveCustomGradientPreset } = await import('../src/utils/gradientPresetStore');

const stops = [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }];
const pack = (version: string, gradients = 1) => packs.parseAssetPack({
  format: 'lumina-asset-pack', schemaVersion: 1, id: 'test-pack', name: 'Test', version,
  palettes: [{ id: 'p', name: `Palette ${version}`, colors: ['#112233'] }],
  gradients: Array.from({ length: gradients }, (_, i) => ({ id: `g${i}`, name: `Gradient ${version} ${i}`, stops })),
  paperTextures: [{ id: 't', name: `Paper ${version}`, kind: 'coldPress' }],
});
const contents = () => ({
  palettes: colorHistoryStore.getState().pinnedSets.map((set) => set.name).filter((name) => name !== 'Favorites'),
  gradients: loadCustomGradientPresets().map((gradient) => gradient.name),
  papers: packs.getPackPaperTextures().map((paper) => paper.name),
  packs: packs.getInstalledAssetPacks().map((record) => record.manifest.version),
});
const of = (version: string) => ({
  palettes: [`Palette ${version}`], gradients: [`Gradient ${version} 0`], papers: [`Paper ${version}`], packs: [version],
});

beforeEach(async () => {
  refuse = null;
  await packs.uninstallAssetPack('test-pack');
  localStorage.removeItem(CUSTOM_GRADIENT_PRESETS_STORAGE_KEY);
});

test('an upgrade replaces everything and leaves nothing of the old version', async () => {
  await packs.installAssetPack(pack('1'), 'a');
  await packs.installAssetPack(pack('2'), 'b');
  assert.deepEqual(contents(), of('2'));
  await packs.uninstallAssetPack('test-pack');
  assert.deepEqual(contents(), { palettes: [], gradients: [], papers: [], packs: [] });
});

test('whichever library cannot be written, the old version stays whole', async () => {
  await packs.installAssetPack(pack('1'), 'a');
  const { COLOR_HISTORY_STORAGE_KEY } = await import('../src/services/colorHistoryStore');
  for (const key of [COLOR_HISTORY_STORAGE_KEY, CUSTOM_GRADIENT_PRESETS_STORAGE_KEY, packs.PACK_PAPER_TEXTURES_STORAGE_KEY, packs.ASSET_PACK_STORAGE_KEY]) {
    refuse = key;
    await assert.rejects(packs.installAssetPack(pack('2'), 'b'), { code: 'storage' });
    refuse = null;
    assert.deepEqual(contents(), of('1'), `failing at ${key}`);
  }
  await packs.installAssetPack(pack('2'), 'b');
  assert.deepEqual(contents(), of('2'));
});

test("the user's own gradients are never pushed out", async () => {
  for (let i = 0; i < 30; i++) saveCustomGradientPreset(`Mine ${i}`, stops);
  await assert.rejects(packs.installAssetPack(pack('1', 5), 'a'), { code: 'gradientsFull' });
  assert.equal(loadCustomGradientPresets().length, 30);
  assert.deepEqual(contents().palettes, []);
});

test('a palette the user already had survives the pack that brought the same one', async () => {
  colorHistoryStore.importPaletteSet('Palette 1', ['#112233']);
  await packs.installAssetPack(pack('1'), 'a');
  await packs.uninstallAssetPack('test-pack');
  assert.deepEqual(contents().palettes, ['Palette 1']);
});
