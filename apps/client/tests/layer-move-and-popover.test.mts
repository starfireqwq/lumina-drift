import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LayerModel } from '@atelier/shared';
import { planLayerMove, planMultiLayerMove } from '../src/utils/layerMove';

const layer = (id: string, sortOrder: number, parentId: string | null = null, group = false) =>
  ({ id, sortOrder, parentId, layerType: group ? 'group' : 'raster',
    meta: id === 'anim' ? { animation: { fps: 12 } } : {} } as LayerModel);
const stack = [
  layer('a', 10), layer('child', 20, 'folder'), layer('folder', 30, null, true),
  layer('old', 40, 'anim'), layer('cel', 50, 'anim'), layer('anim', 60, null, true), layer('b', 70),
];

test('multi-drop into animation keeps stack order, nested children and existing parents', () => {
  const ids = ['b', 'folder', 'cel', 'a', 'child', 'a'];
  assert.deepEqual(planMultiLayerMove([...stack].reverse(), ids, 'anim', 'inside'), {
    parentId: 'anim', movedRootIds: ['a', 'folder', 'cel', 'b'],
    parentChangedIds: ['a', 'folder', 'b'],
    ascendingIds: ['old', 'a', 'child', 'folder', 'cel', 'b', 'anim'], sortOrder: 20,
  });
  for (const side of ['above', 'below', 'inside'] as const) {
    assert.equal(planMultiLayerMove(stack, ids, 'folder', side), null);
    assert.equal(planMultiLayerMove(stack, ids, 'child', side), null);
  }
  assert.equal(planMultiLayerMove(stack, ['a', 'anim'], 'cel', 'above'), null);
  assert.equal(planMultiLayerMove(stack, [], 'anim', 'inside'), null);
  assert.equal(planMultiLayerMove(stack, ['a'], 'b', 'inside'), null);
});

test('beside a folder moves past its entire subtree, including when leaving a parent', () => {
  assert.deepEqual(planMultiLayerMove(stack, ['b', 'cel'], 'folder', 'below'), {
    parentId: null, movedRootIds: ['cel', 'b'], parentChangedIds: ['cel'],
    ascendingIds: ['a', 'cel', 'b', 'child', 'folder', 'old', 'anim'], sortOrder: 20,
  });
  assert.deepEqual(planMultiLayerMove(stack, ['a', 'b'], 'folder', 'above')?.ascendingIds,
    ['child', 'folder', 'a', 'b', 'old', 'cel', 'anim']);
  assert.deepEqual(planLayerMove(stack, 'folder', 'anim', 'inside'), {
    parentId: 'anim', parentChanges: true, ascendingIds: ['a', 'old', 'cel', 'child', 'folder', 'anim', 'b'], sortOrder: 50,
  });
});

const source = (name: string) => readFileSync(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8');
test('nested portals opt into anchored popovers and balance capture listeners', () => {
  for (const [name, handlers] of [
    ['LayerColorControls', ['dismissOutside']], ['LayerPanel', ['handleClickOutside', 'close', 'onDown']],
    ['workspace/LayerCompsPopover', ['close']], ['workspace/SelectionAdvancedPopover', ['close']],
    ['workspace/ToolOptionsBar', ['close']], ['BrushToolset', ['close']], ['KeyframeCurveEditor', ['onDown']],
  ] as const) {
    const src = source(name);
    const portals = src.split('createPortal(').slice(1);
    assert.equal(portals.length, name === 'LayerPanel' ? 5 : name === 'workspace/ToolOptionsBar' ? 2 : 1, name);
    for (const portal of portals) assert.match(portal, /^\s*(?:<OverlayPresence [^>]+>\s*)?<div[^>]*data-popover-portal="true"/, name);
    for (const handler of handlers) {
      for (const method of ['add', 'remove']) {
        assert.ok(src.includes(method + "EventListener('pointerdown', " + handler + ", true)"), name + ' ' + handler);
      }
    }
  }
  const panel = source('LayerPanel');
  assert.match(panel, /role="listbox"\s+ref=\{pos.setPopoverEl\}/);
  assert.match(panel, /role="menu" ref=\{transferPos.setPopoverEl\}/);
  assert.match(panel, /ref=\{adjustmentPos.setPopoverEl\} role="menu"/);
  assert.match(panel, /role="menu" data-testid="layer-batch-group-menu" ref=\{batchGroupPos.setPopoverEl\}/);
  assert.match(panel, /data-layer-menu role="menu"/);
  assert.match(panel, /data-testid="layer-menu-close" aria-label=\{t.common.close\}/);
});

test('both drag paths use the same multi-selection and the workspace groups history', () => {
  const panel = source('LayerPanel');
  assert.equal(panel.match(/beginLayerDrag\(layerId\)/g)?.length, 2);
  assert.equal(panel.match(/executeReorder\([^\n]+true, dragIds.current\)/g)?.length, 2);
  assert.match(panel, /if \(onReorderMultipleLayers\) return onReorderMultipleLayers\(multi\)/);
  const workspace = source('CanvasWorkspace');
  for (const fn of ['moveLayersToGroup', 'reorderMultipleLayers']) assert.ok(workspace.includes('const ' + fn + ' = asOneStep('));
  assert.match(workspace, /isAnimationFolder\(target\)\) setIsAnimationTimelineOpen\(true\)/);
  const engine = readFileSync(new URL('../src/engine/LayerManager.ts', import.meta.url), 'utf8');
  assert.equal(engine.match(/this.paperTextureOverlay.container.visible = this.paperVisible;/g)?.length, 3);
});
