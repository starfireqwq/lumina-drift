import assert from 'node:assert/strict';
import test from 'node:test';
import { LayerManager } from '../src/engine/LayerManager.ts';

test('a light preview that did not change leaves the layers alone', () => {
  let refreshed = 0;
  const filter = { syncFromState() {}, destroy() {} };
  const manager = Object.assign(Object.create(LayerManager.prototype), {
    normalPreviewKey: '', normalPreviewState: null, normalPreviewFilter: filter, lastSyncedLayers: [], syncLayers: () => { refreshed++; },
  }) as LayerManager;
  const state = { enabled: true, layerId: null, invertY: false, specular: 0.5, albedoColor: '#ffffff', light: { azimuth: 1, elevation: 2 } } as any;
  manager.setNormalLightingPreview(null, 'a');
  manager.setNormalLightingPreview({ ...state, enabled: false }, 'b');
  assert.equal(refreshed, 0, 'off stays off, whichever layer is chosen');
  manager.setNormalLightingPreview(state, 'a');
  manager.setNormalLightingPreview({ ...state }, 'a');
  assert.equal(refreshed, 1);
  manager.setNormalLightingPreview({ ...state, light: { azimuth: 5, elevation: 2 } }, 'a');
  manager.setNormalLightingPreview({ ...state, light: { azimuth: 5, elevation: 2 } }, 'b');
  assert.equal(refreshed, 3);
  manager.setNormalLightingPreview(null, 'b');
  assert.equal(refreshed, 4);
});
