import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const panel = read('components/LayerPanel.tsx');
const workspace = read('components/CanvasWorkspace.tsx');
const bar = read('components/AnimationTimelineBar.tsx');
const row = read('components/timeline/CelTrackRow.tsx');
const modals = read('components/timeline/CelWorkflowModals.tsx');
const ops = read('components/workspace/useTimelineClipOps.ts');

test('workflow dialogs preview the same planners used by the workspace', () => {
  for (const id of ['convert-to-anim-modal', 'convert-to-anim-confirm', 'batch-rename-order-modal',
    'batch-rename-confirm', 'batch-specify-modal', 'batch-specify-confirm']) assert.ok(modals.includes('"' + id + '"'), id);
  assert.match(modals, /data-testid=\{confirmId\}/);
  assert.match(modals, /data-testid=\{id\}/);
  for (const fn of ['planConvertLayersToAnimation', 'planBatchRenameAndOrder', 'planBatchSpecifyCels']) assert.ok(modals.includes(fn + '('));
  for (const id of ['layer-batch-to-anim', 'layer-batch-rename', 'data-layer-unassigned']) assert.ok(panel.includes(id));
  assert.match(workspace, /onRenameInOrder=\{id => openBatchRename\(\[id\]\)\}/);
  assert.match(bar, /workflow\.applyBatchSpecifyCels\(batchSpot\.folderId, plan, placement, batchSpot\.frame\)/);
});

test('layer drag carries the selected roots and resolves both lane and empty-grid drops', () => {
  assert.match(panel, /setData\('application\/x-atelier-layers', JSON.stringify\(dragIds.current\)\)/);
  assert.match(row, /layerMime = 'application\/x-atelier-layers'/);
  assert.match(row, /data-testid="timeline-layer-drop-indicator"/);
  assert.match(row, /useLayerDrop\(track.folderId, cell, 0, onDropLayersToTimeline\)/);
  assert.match(row, /copy: e.altKey/);
  assert.match(bar, /useLayerDrop\(null, CELL, trackLabelWidth, onDropLayersToTimeline\)/);
  assert.match(panel, /onDropLayersToTimeline\?\.\(dragIds.current, target.folderId, target.frame, target.copy\)/);
  assert.match(workspace, /onDropLayersToTimeline=\{celWorkflow.dropLayersToTimeline\}/);
});

test('empty frames open the menu, while destructive actions need an entry', () => {
  assert.match(row, /data-cel-lane[\s\S]{0,350}onContextMenu=[\s\S]{0,250}entryId: null/);
  assert.doesNotMatch(bar, /if \(!menuTrack \|\| !menuEntry\) return null/);
  for (const id of ['specify-trigger', 'dup-specific-trigger', 'specify-${cel.id}', 'dup-specific-${cel.id}',
    'batch-specify', 'batch-rename', 'make-independent', 'unassign', 'delete-layer', 'insert-frame', 'remove-frame']) {
    assert.ok(bar.includes('cel-menu-' + id), id);
  }
  assert.match(bar, /menuEntry && <>\s*<button[^>]+cel-menu-unassign/);
  assert.match(bar, /timeline-batch-specify-btn/);
  assert.match(bar, /timeline-renumber-cels-btn/);
  assert.match(read('components/timeline/CelPickBar.tsx'), /timeline-pick-reverse/);
  assert.match(bar, /workflow.reversePicked\(celGroups\(\)\)/);
});

test('unassign removes only shells and independent copies use the full clipboard tree', () => {
  const unassign = ops.slice(ops.indexOf('const unassignCelEntry ='), ops.indexOf('const deleteCelLayer ='));
  assert.match(unassign, /ref !== undefined\) await deleteLayerWithUndo\(entryId\)/);
  assert.match(unassign, /else await onUpdateLayerProps[\s\S]*unassigned: true/);
  assert.match(ops, /snapshotCopiedLayers\(\[source.id\]\)/);
  assert.match(ops, /pasteCopiedLayers\(clip, source, \{ above, parentId: folderId, keepNames: true \}\)/);
  assert.match(ops, /deepCopy\(source, folderId, entryId,[\s\S]{0,220}deleteLayerWithUndo\(entryId\)/);
  assert.match(workspace, /celWorkflow.duplicateSpecificCelToFrame\(animFolder.id, entry.id/);
  assert.doesNotMatch(bar, /current\.ref !== undefined \|\| current\.isGroup/);
  for (const fn of ['convertLayersToAnimation', 'dropLayersToTimeline', 'applyBatchRenameAndOrder', 'applyBatchSpecifyCels',
    'specifyCelAtFrame', 'duplicateSpecificCelToFrame', 'makeRefCelIndependent', 'unassignCelEntry', 'insertRemoveTimelineFrames',
    'reversePicked', 'deleteCelLayer']) assert.ok(ops.includes('const ' + fn + ' = asOneStep('), fn);
});

test('four dictionaries match the workflow type, including preview placeholders', () => {
  const block = (locale: string) => read('locales/' + locale + '.ts').split('  celWorkflow: {')[1].split('\n  }')[0];
  const keys = (locale: string) => Array.from(block(locale).matchAll(/^    (\w+):/gm), m => m[1]).sort();
  const expected = keys('types');
  assert.ok(expected.length > 40);
  assert.equal(expected.length, new Set(expected).size);
  for (const locale of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP']) {
    assert.deepEqual(keys(locale), expected);
    assert.match(block(locale), /summary: .*\{n\}.*\{f\}/);
    assert.match(block(locale), /deletePrompt: .*\{name\}/);
  }
});
