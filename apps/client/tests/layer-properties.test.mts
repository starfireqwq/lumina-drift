import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLayerEffectsMeta, resolveFolderBorders, withFolderBorders, type LayerEffectsMeta } from '@atelier/shared';
import { LayerMetaEdits } from '../src/utils/layerMetaEdits';
import { BUILTIN_WORKSPACE_IDS, builtinWorkspaceLayout, loadDockLayout } from '../src/components/workspace/dockStore';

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

test('layer properties are a tab of the layer list, also in a layout saved before they existed', () => {
  const tabs = (d: ReturnType<typeof loadDockLayout>) => {
    const { layers, layerProps } = d.panels;
    assert.deepEqual([layerProps.group, layerProps.place, layerProps.visible], [layers.group, layers.place, layers.visible]);
    assert.equal(d.order.indexOf('layerProps'), d.order.indexOf('layers') + 1, 'the layer list stays in front');
  };
  const stored = structuredClone(loadDockLayout({ getItem: () => null }));
  tabs(stored);
  for (const id of BUILTIN_WORKSPACE_IDS) tabs(builtinWorkspaceLayout(id));

  delete (stored.panels as Partial<typeof stored.panels>).layerProps;
  stored.order = stored.order.filter((id) => id !== 'layerProps');
  for (const layers of [{ place: 'left' }, { place: 'float', group: 'mine', float: { x: 900, y: 80, w: 300, h: 460 } }, { visible: false }] as const) {
    const before = { ...stored, panels: { ...stored.panels, layers: { ...stored.panels.layers, ...layers } } };
    const loaded = loadDockLayout({ getItem: () => JSON.stringify(before) });
    tabs(loaded);
    assert.deepEqual(loaded.panels.layers, before.panels.layers, 'the layer list has not moved');
    assert.deepEqual(loaded.order.filter((id) => id !== 'layerProps'), before.order);
  }
});

test('a layout where the painter gave layer properties a window of its own is kept', () => {
  const own = structuredClone(loadDockLayout({ getItem: () => null }));
  own.panels.layerProps = { ...own.panels.layerProps, group: 'layerProps', weight: 1.1 };
  assert.equal(loadDockLayout({ getItem: () => JSON.stringify(own) }).panels.layerProps.group, 'layerProps');
});
