import assert from 'node:assert/strict';
import test from 'node:test';
import type { LayerModel } from '@atelier/shared';
import { export3DKind, layersIn3DExport } from '../src/utils/export3DNotice';
import { hideReferenceOnly3D } from '../src/engine/layerComposite';

const layer = (id: string, x: Record<string, unknown> = {}) => ({ id, name: id, layerType: 'raster', isVisible: true, parentId: null, meta: null, ...x }) as unknown as LayerModel;
const scene = (id: string, include: boolean, x: Record<string, unknown> = {}) => layer(id, { layerType: 'scene3d', meta: { scene3d: { includeInExport: include } }, ...x });
const layers = [
  layer('ink'), scene('ref', false), scene('shown', true), scene('off', true, { isVisible: false }),
  layer('folder', { layerType: 'group', isVisible: false }), scene('inside', true, { parentId: 'folder' }),
];

test('only project files keep 3D layers', () => {
  assert.equal(export3DKind('lumina'), null);
  assert.equal(export3DKind('luminaproj'), null);
  for (const format of ['psd', 'ora', 'kra', 'cmyk_psd', 'layers_zip']) assert.equal(export3DKind(format), 'layered');
  for (const format of ['merged_png', 'transparent_png', 'jpeg', 'webp', 'bmp', 'tga', 'cmyk_tiff']) assert.equal(export3DKind(format), 'flat');
  assert.equal(export3DKind('svg'), 'vector');
});

test('layered files hold every 3D layer as a picture, reference-only ones hidden', () => {
  assert.deepEqual(layersIn3DExport(layers, 'layered'), { flattened: ['ref', 'shown', 'off', 'inside'], hidden: ['ref'], leftOut: [] });
});

test('a flat picture only concerns the 3D layers on show', () => {
  assert.deepEqual(layersIn3DExport(layers, 'flat'), { flattened: ['shown'], hidden: [], leftOut: ['ref'] });
  assert.deepEqual(layersIn3DExport(layers, 'vector'), { flattened: [], hidden: [], leftOut: ['ref', 'shown'] });
  assert.deepEqual(layersIn3DExport([layer('ink')], 'flat'), { flattened: [], hidden: [], leftOut: [] });
});

test('hiding reference-only 3D layers leaves every other layer as it is', () => {
  const out = hideReferenceOnly3D(layers);
  assert.deepEqual(out.map(({ isVisible }) => isVisible), [true, false, true, false, false, true]);
  out.forEach((l, i) => { if (l.id !== 'ref') assert.equal(l, layers[i]); });
});
