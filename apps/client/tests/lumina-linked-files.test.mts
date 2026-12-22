import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import { sha256Hex } from '@atelier/shared';
import { readLuminaNative } from '../electron/luminaZipNative';
import { LuminaProjectEngine, normalizeLuminaLayers, type UnpackedLuminaProject } from '../src/engine/LuminaProjectEngine';
import { layerAttachments } from '../src/services/layerAttachments';

const mask = Uint8Array.from({ length: 64 }, (_, i) => i * 4);
const model = new TextEncoder().encode('a model');
const layer = (meta: unknown) => ({
  id: 'layer_a', canvasId: 'c', parentId: null, name: 'Art', layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, sortOrder: 10, meta,
});

async function file() {
  const zip = new JSZip();
  const image = { hash: sha256Hex(mask), width: 8, height: 8 };
  const meta = { filterMasks: [{ id: 'm', kind: 'invert', enabled: true, opacity: 1, inverted: false, params: {}, image }] };
  zip.file('mimetype', 'application/x-lumina');
  zip.file('project.json', JSON.stringify({ version: 2, canvas: { id: 'c', title: 'T', width: 8, height: 8, dpi: 300, bgColor: '#ffffff' } }));
  zip.file('layers/hierarchy.json', JSON.stringify([layer(meta)]));
  zip.file('scene3d/scene.json', JSON.stringify({ objects: [] }));
  zip.file('scene3d/layers/layer_3d.json', JSON.stringify({ objects: [1] }));
  zip.file(`scene3d/models/${sha256Hex(model)}.glb`, model);
  zip.file(`attachments/${image.hash}.bin`, mask);
  zip.file(`attachments/${'a'.repeat(64)}.bin`, mask); // no layer uses it
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

function check(project: UnpackedLuminaProject) {
  assert.deepEqual(project.scene3d?.scene, { objects: [] });
  assert.deepEqual(project.scene3d?.layerScenes, { layer_3d: { objects: [1] } });
  assert.deepEqual(project.scene3d?.models.map(({ hash, format }) => ({ hash, format })), [{ hash: sha256Hex(model), format: 'glb' }]);
  assert.deepEqual([...project.scene3d!.models[0].bytes], [...model]);
}

describe('what a .lumina file holds beside its layers', () => {
  it('comes back when the desktop app reads the file itself', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumina-linked-'));
    try {
      const filePath = path.join(dir, 'a.lumina');
      await writeFile(filePath, await file());
      const parsed = await readLuminaNative(filePath);
      assert.ok(parsed);
      check(await LuminaProjectEngine.unpackParsedLumina(parsed, filePath));
      assert.deepEqual(await layerAttachments.get(sha256Hex(mask)), mask);
      assert.equal(await layerAttachments.get('a'.repeat(64)), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('comes back the same way in the browser', async () => {
    check(await LuminaProjectEngine.unpackProject(await file()));
  });
});

describe('a layer setting this version cannot read', () => {
  it('is left out; the layer and its other settings stay', () => {
    const [kept] = normalizeLuminaLayers([layer({
      effects: { enabled: true, border: { enabled: true, mode: 'from-a-newer-version', width: 3, color: '#ff0000', opacity: 1 } },
      filterMasks: [{ id: 'm', kind: 'invert', enabled: true, opacity: 1, inverted: false, params: {} }],
    })] as never);
    assert.equal(kept?.id, 'layer_a');
    assert.equal(kept.meta?.effects, undefined);
    assert.equal(kept.meta?.filterMasks?.length, 1);
  });
});
