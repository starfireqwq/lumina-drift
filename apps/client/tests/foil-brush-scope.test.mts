import test from 'node:test';
import assert from 'node:assert/strict';

// What an install that had 3D painting switched on under 1.8.6 still has stored
const KEY = 'lumina_surface_material_v1';
const stored = new Map<string, string>([[KEY, JSON.stringify({
  enabled: true, preview2D: false, presetId: 'gold_foil', metallic: 0.97, smoothness: 0.88, bump: 0.44, foilGrain: 0.78,
  envPreset: 'studio_window', lightAngle: 40, lightTilt: 0,
})]]);
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => { stored.set(k, v); },
  removeItem: (k: string) => { stored.delete(k); },
};
const { foilOnCanvas, materialBrushStore } = await import('../src/engine/materialBrush.ts');

test('an updated install draws plain lines again and keeps the look it had', () => {
  assert.equal(foilOnCanvas(materialBrushStore.get()), false);
  assert.equal(materialBrushStore.get().enabled, true);
  assert.equal(materialBrushStore.get().lightAngle, 40);
});

test('painting on 3D objects never makes the canvas brush reflect', () => {
  materialBrushStore.update({ enabled: true });
  materialBrushStore.applyPreset('gold_foil');
  assert.equal(foilOnCanvas(materialBrushStore.get()), false);
});

test('picking a material for the canvas brush works and leaves 3D painting alone', () => {
  materialBrushStore.update({ enabled: false });
  materialBrushStore.applyPreset('gold_foil', true, 'canvas');
  assert.equal(foilOnCanvas(materialBrushStore.get()), true);
  assert.equal(materialBrushStore.get().enabled, false);
  materialBrushStore.applyPreset('matte', true, 'canvas');
  assert.equal(foilOnCanvas(materialBrushStore.get()), false);
});

test('foil on the canvas brush does not outlive a restart', async () => {
  materialBrushStore.applyPreset('holo_silver', true, 'canvas');
  const again = await import(`../src/engine/materialBrush.ts?restart`);
  assert.equal(again.foilOnCanvas(again.materialBrushStore.get()), false);
  assert.equal(again.materialBrushStore.get().presetId, 'holo_silver');
});
