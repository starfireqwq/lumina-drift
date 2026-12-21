import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLayerEffectsMeta, resolveFolderBorders, withFolderBorders, type LayerEffectsMeta } from '@atelier/shared';
import { LayerMetaEdits } from '../src/utils/layerMetaEdits';
import { loadDockLayout } from '../src/components/workspace/dockStore';

test('two settings changed before the first is saved both stay', () => {
  const edits = new LayerMetaEdits();
  const saved = { paletteColor: '#ff0000', effects: null as unknown, filterMasks: [] as unknown[] };
  const border = { enabled: true };
  const a = edits.begin('l', saved, { ...saved, effects: border });
  // Still built from the old copy: the border is not in it
  const b = edits.begin('l', saved, { ...saved, filterMasks: ['blur'] });
  assert.deepEqual(b.meta, { paletteColor: '#ff0000', effects: border, filterMasks: ['blur'] });
  a.done(); b.done();
  // Everything saved: a later edit starts from the saved copy again
  const c = edits.begin('l', { paletteColor: '#00ff00' }, {});
  assert.deepEqual(c.meta, {});
});

const border = (scope?: 'outline' | 'each', color = '#ff0000'): LayerEffectsMeta =>
  ({ enabled: true, border: { enabled: true, mode: 'edge', width: 6, color, opacity: 1, ...(scope ? { scope } : {}) } });
const layer = (id: string, parentId: string | null, extra: object = {}) =>
  ({ id, parentId, layerType: 'raster', meta: {} as { effects?: LayerEffectsMeta | null }, ...extra });

test('a folder border goes around the folder, or around each layer in it', () => {
  const outline = [layer('g', null, { layerType: 'group', meta: { effects: border() } }), layer('a', 'g')];
  assert.equal(withFolderBorders(outline), outline);

  const own = border(undefined, '#00ff00');
  const each = [
    layer('g', null, { layerType: 'group', meta: { effects: { ...border('each'), dropShadow: { enabled: true, color: '#000000', opacity: 1, offsetX: 1, offsetY: 1, blur: 1 } } } }),
    layer('sub', 'g', { layerType: 'group' }), layer('deep', 'sub'),
    layer('own', 'g', { meta: { effects: own } }), layer('clipped', 'g', { clipToBelow: true }),
    layer('mask', 'deep', { layerType: 'mask' }), layer('outside', null),
  ];
  const changed = resolveFolderBorders(each);
  assert.deepEqual([...changed.keys()].sort(), ['deep', 'g']);
  assert.equal(changed.get('g')!.border!.enabled, false);
  assert.equal(changed.get('g')!.dropShadow!.enabled, true); // the rest still acts on the folder
  assert.equal(changed.get('deep')!.border!.color, '#ff0000');
});

test('the folder border choice survives saving', () => {
  assert.equal(normalizeLayerEffectsMeta(border('each'))!.border!.scope, 'each');
  assert.equal(normalizeLayerEffectsMeta(border())!.border!.scope, undefined);
});

test('a layout saved before the layer properties window gets it right by the layer list', () => {
  const stored = structuredClone(loadDockLayout({ getItem: () => null }));
  delete (stored.panels as Partial<typeof stored.panels>).layerProps;
  stored.order = stored.order.filter((id) => id !== 'layerProps');
  stored.panels.layers = { ...stored.panels.layers, place: 'left' };
  const docked = loadDockLayout({ getItem: () => JSON.stringify(stored) });
  assert.equal(docked.panels.layerProps.place, 'left');
  assert.equal(docked.order.indexOf('layerProps'), docked.order.indexOf('layers') - 1);

  stored.panels.layers = { ...stored.panels.layers, place: 'float', float: { x: 900, y: 80, w: 300, h: 460 } };
  const floating = loadDockLayout({ getItem: () => JSON.stringify(stored) }).panels.layerProps;
  assert.equal(floating.place, 'float');
  assert.ok(floating.float.x + floating.float.w < 900 && floating.float.y === 80, 'beside it, not on top');
});
