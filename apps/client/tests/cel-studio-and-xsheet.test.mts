import { formatCanvasDates } from '../src/components/workspace/InfoPanel';
import { clampTimelinePosition, placeBall, shouldSnapWindowToBall } from '../src/components/workspace/toolWindowBall';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import { LayerEditHistory } from '../src/engine/layerEditHistory';
import { layoutOf } from '../src/engine/snapshotRestore';
import { useTimelineClipOps } from '../src/components/workspace/useTimelineClipOps';
import { getActiveAtelierDialog, resolveActiveAtelierDialog } from '../src/components/atelierDialogStore';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LayerModel } from '@atelier/shared';
import { planCelConversion, planImageSequence } from '../src/engine/celBatchOps';
import { celEntriesOf, folderCelsOf } from '../src/engine/AnimationEngine';
import { planLayerMerge } from '../src/components/workspace/layerMergePlan';

const read = (file: string) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const layer = (id: string, parentId: string | null, sortOrder: number, meta: LayerModel['meta'], layerType = 'group') =>
  ({ id, name: id, parentId, sortOrder, meta, layerType, opacity: 1, isVisible: true, blendMode: 'normal' } as LayerModel);

test('wrapping a drawing keeps its timing, notes, references and vector child intact', () => {
  const timing = { hold: 3, gapBefore: 2, mark: 'key' as const, note: 'A' };
  const track = layer('track', null, 90, { animation: { fps: 24 } });
  const drawing = layer('A', 'track', 10, { cel: timing }, 'vector');
  const repeats = ['r1', 'r2'].map((id, i) => layer(id, 'track', 20 + i, { cel: { ref: 'A', hold: 2 } }));
  const blank = layer('blank', 'track', 40, { cel: { ref: '' } });
  const before = [track, drawing, ...repeats, blank];
  const plan = planCelConversion(before, 'A')!;
  const refs = plan.remap('group');
  assert.deepEqual(plan.cel, timing);
  assert.equal(plan.refs.length, 2);
  assert.equal(refs[0].meta.cel.hold, 2);
  assert.equal(planCelConversion(before, 'r1'), null);
  const after = [track, layer('group', 'track', 12, { cel: plan.cel }),
    { ...drawing, parentId: 'group', meta: plan.drawing }, ...repeats.map((r,i) => ({ ...r, ...refs[i] })), blank];
  assert.deepEqual(celEntriesOf(after, 'track').map(c => c.ref), [undefined, 'group', 'group', '']);
  assert.deepEqual(folderCelsOf(after, 'track')[0].assignedFrames, [2, 5, 7]);
  assert.equal(planCelConversion(after, 'group')!.remap('A')[1].meta.cel.ref, 'A');
  assert.equal(planLayerMerge(after, ['group'], () => true, () => true).kind, 'blocked');
  assert.equal(planLayerMerge(after, ['group'], () => true, () => true, true).kind, 'flatten');
});

test('workflow groups reparenting and every ref in one history step, and protects reused cels during cleanup', async () => {
  const timing = { hold: 2, gapBefore: 1, note: 'line', mark: 'key' as const };
  const layers = [
    layer('track', null, 90, { animation: { fps: 24 } }),
    layer('A', 'track', 10, { cel: timing }, 'vector'),
    layer('r1', 'track', 20, { cel: { ref: 'A' } }),
    layer('r2', 'track', 30, { cel: { ref: 'A' } }),
    layer('unused', 'track', 40, { cel: { unassigned: true } }, 'raster'),
  ];
  const undo = new ScopedUndoManager();
  const history = new LayerEditHistory({ undo: () => undo, userId: () => 'me', layers: () => layers, layoutOf, onChange() {} });
  const entryLayer = (id: string) => layers.find(l => l.id === id)!;
  const update = async (id: string, patch: Partial<LayerModel>) => {
    history.recordProps(id, patch);
    Object.assign(entryLayer(id), patch);
  };
  let ops!: ReturnType<typeof useTimelineClipOps>['celWorkflow'];
  const deleted: string[] = [];
  function Harness() {
    ops = useTimelineClipOps({
      layersRef: { current: layers }, entryLayer, canAddCel: () => true, canManageLayer: () => true,
      onUpdateLayerProps: update, waitForLayerModels: async () => {}, waitForLayerState: async (check: () => boolean) => check(),
      asOneStep: (run: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => history.asOneStep(() => run(...args)),
      deleteLayerWithUndo: async (id: string) => { deleted.push(id); return true; },
      t: { celStudio: { confirm: 'Remove {n}?' } },
    } as unknown as Parameters<typeof useTimelineClipOps>[0]).celWorkflow;
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  history.beginGesture('pointer');
  await ops.convertCel('A', () => assert.fail(), async ([id], opts) => {
    const group = layer('folder', 'track', 11, opts.meta);
    history.recordCreated(group);
    layers.push(group);
    await update(id, { parentId: group.id });
    return group;
  });
  assert.equal(undo.getUndoCount('me'), 1);
  assert.equal(entryLayer('A').parentId, 'folder');
  assert.equal(entryLayer('A').meta?.cel, undefined);
  assert.deepEqual(entryLayer('folder').meta?.cel, timing);
  for (const id of ['r1', 'r2']) assert.equal(entryLayer(id).meta?.cel?.ref, 'folder');
  const step = undo.undoGroup('me', () => true);
  assert.ok(step.some(op => op.layoutBefore));
  for (const id of ['r1','r2']) assert.ok(step.some(op => op.layerId === id && op.propsBefore));
  entryLayer('folder').meta = { cel: { unassigned: true } };
  for (const accept of [false, true]) {
    const action = ops.cleanUnassigned('track');
    assert.equal(getActiveAtelierDialog()?.message, 'Remove 1?');
    resolveActiveAtelierDialog(accept);
    await action;
    assert.deepEqual(deleted, accept ? ['unused'] : []);
  }
});

test('sheet workflow assigns a pool drawing, inserts a blank and releases just that blank', async () => {
  const layers = [layer('f', null, 100, { animation: { fps: 24 } }),
    layer('1', 'f', 10, { cel: { hold: 2 } }, 'raster'),
    layer('2', 'f', 20, { cel: { unassigned: true } }, 'raster')];
  const entryLayer = (id: string) => layers.find(l => l.id === id)!;
  let ops!: ReturnType<typeof useTimelineClipOps>['celWorkflow'];
  function Harness() {
    ops = useTimelineClipOps({
      layersRef: { current: layers }, entryLayer, canAddCel: () => true, canManageLayer: () => true,
      onUpdateLayerProps: async (id: string, patch: Partial<LayerModel>) => Object.assign(entryLayer(id), patch),
      waitForLayerState: async (check: () => boolean) => check(),
      asOneStep: (run: unknown) => run,
      createLayerWithUndo: async (_name: string, _blend: string, _type: string, _after: string, folder: string, opts: { meta: LayerModel['meta'] }) => {
        const blank = layer('blank', folder, 30, opts.meta);
        layers.push(blank);
        return blank;
      },
      deleteLayerWithUndo: async (id: string) => layers.splice(layers.indexOf(entryLayer(id)), 1),
      reorderShownLayers: (_id: string, _order: number, ids: string[]) => ids.forEach((id, i) => { entryLayer(id).sortOrder = i * 10; }),
    } as unknown as Parameters<typeof useTimelineClipOps>[0]).celWorkflow;
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  assert.equal(await ops.specifyCelAtFrame('f', '2', 2), true);
  assert.deepEqual(folderCelsOf(layers, 'f')[1].assignedFrames, [2]);
  await ops.insertBlankAtFrame('f', 1);
  assert.deepEqual(celEntriesOf(layers, 'f').map(c => [c.id, !!c.blank]), [['1',false],['blank',true],['2',false]]);
  await ops.unassignCelEntry('f', 'blank');
  assert.deepEqual(celEntriesOf(layers, 'f').map(c => c.id), ['1','2']);
});

test('image sequence uses numeric filename order and selected exposure without mutating input', () => {
  const files = ['A10.PNG','A2.webp','A1.jpg','A3.JPEG','A0.gif'].map(name => ({ name }));
  assert.deepEqual(planImageSequence(files, 3).map(i => [i.name, i.frame, i.hold]),
    [['A1',0,3],['A2',3,3],['A3',6,3],['A10',9,3]]);
  assert.equal(planImageSequence(files)[0].hold, 1);
  assert.equal(files[0].name, 'A10.PNG');
});

test('studio shares the workspace, palette, timeline, mobile window and undo operations', () => {
  const studio = read('components/AnimationCelStudio.tsx');
  const workspace = read('components/CanvasWorkspace.tsx');
  const bar = read('components/AnimationTimelineBar.tsx');
  assert.match(studio, /<ToolWindow .*dockPanel="celStudio"/);
  assert.match(studio, /folderCelsOf\(layers, activeFolderId\)/);
  assert.match(studio, /type="range"/);
  assert.match(workspace, /<AnimationCelStudio embedded=\{studioDocked\}/);
  assert.match(workspace, /copies.get\(focused\?\.id/);
  assert.match(bar, /timeline-cel-studio-btn/);
  assert.match(bar, /timeline-import-sequence-btn/);
  assert.match(read('components/workspace/panelGroups.ts'), /animation.*celStudio/);
  assert.match(read('utils/commandPaletteRegistry.ts'), /PALETTE_PANEL_IDS:.*celStudio/);
  assert.match(read('components/workspace/dockStore.ts'), /set\('celStudio', \{ visible: true/);
  const ops = read('components/workspace/useTimelineClipOps.ts');
  for (const action of ['convertCel','importImageSequence','cleanUnassigned','insertBlankAtFrame'])
    assert.ok(ops.includes('const ' + action + ' = asOneStep('));
  assert.match(ops, /atelierConfirm\(t.celStudio.confirm/);
  assert.match(ops, /!refs.has\(c.id\)/);
});

test('sheet targets the clicked track, accepts names and advances on successful assignment', () => {
  const sheet = read('components/XSheetDrawer.tsx');
  assert.match(sheet, /onContextMenu=.*choose\(cell.folderId, row.frame\)/);
  assert.match(sheet, /onClick=.*choose\(cell.folderId, row.frame\)/);
  assert.match(sheet, /e.key === 'Enter' && !e.nativeEvent.isComposing/);
  assert.match(sheet, /if \(await workflow.specifyCelAtFrame[\s\S]*?onSelectCell\(folderId, next\)/);
  for (const action of ['duplicateSpecificCelToFrame','insertBlankAtFrame','unassignCelEntry'])
    assert.ok(sheet.includes('workflow.' + action + '(folderId,'));
});

test('all locales implement studio keys and both window labels', () => {
  const keys = (locale: string) => {
    const text = read('locales/' + locale + '.ts');
    const block = text.split('  celStudio: {')[1].split('\n  }')[0];
    if (locale !== 'types') assert.equal(text.match(/^      celStudio: '.+',/gm)?.length, 2);
    return Array.from(block.matchAll(/^    (\w+):/gm), m => m[1]);
  };
  for (const lang of ['zh-TW','zh-CN','ja-JP','en-US']) assert.deepEqual(keys(lang), keys('types'));
});

test('info dates follow the newest valid layer or canvas timestamp in each locale', () => {
  const panel = read('components/workspace/InfoPanel.tsx');
  assert.match(read('components/CanvasWorkspace.tsx'), /<InfoPanel createdAt=\{canvas.createdAt\} updatedAt=\{canvas.updatedAt\} layers=\{layers\}/);
  assert.ok(panel.includes("id: 'created-at'") && panel.includes("id: 'updated-at'"));
  assert.match(panel, /new Intl.DateTimeFormat\(language,/);
  for (const locale of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP']) {
    const fmt = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    assert.deepEqual(formatCanvasDates(fmt, {}), { created: '—', modified: '—' });
    assert.deepEqual(formatCanvasDates(fmt, { createdAt: NaN, updatedAt: 1e20 }), { created: '—', modified: '—' });
    const layers = [{ updatedAt: 180000 }, { updatedAt: Infinity }];
    assert.deepEqual(formatCanvasDates(fmt, { createdAt: 0, updatedAt: 60000, layers }),
      { created: fmt.format(0), modified: fmt.format(180000) });
    assert.equal(formatCanvasDates(fmt, { updatedAt: 240000, layers }).modified, fmt.format(240000));
    const dictionary = read('locales/' + locale + '.ts');
    for (const key of ['infoCreatedAt', 'infoUpdatedAt', 'floatTimeline', 'dockTimeline', 'moveTimeline', 'timelinePlaying', 'timelinePaused']) {
      assert.equal(dictionary.split('    ' + key + ':').length, 2);
    }
  }
});

test('timeline starts docked, floats, minimizes and restores with a live frame and playback icon', () => {
  const bar = read('components/AnimationTimelineBar.tsx');
  const hook = read('components/workspace/useTimelineWindow.ts');
  assert.ok(hook.includes('[floating, setFloating] = useState(false)'));
  assert.ok(hook.includes('floating ? document.body : dock.current'));
  for (const id of ['timeline-float-toggle', 'timeline-minimize-ball', 'timeline-drag-handle', 'timeline-ball']) {
    assert.equal(bar.split('data-testid="' + id + '"').length, 2);
  }
  for (const part of ['win.setFloating(!win.floating)', 'win.setBall({', "display: win.ball ? 'none'", 'win.dragBall', 'win.setBall(null)', 'F{time + 1}', 'isPlaying ? <Play']) {
    assert.ok(bar.includes(part), part);
  }
  assert.ok(read('components/AnimationCelStudio.tsx').includes('fitViewport'));
  assert.ok(hook.includes("useWindowBall('timeline'"));
  for (const [vw, vh, width, height] of [[390, 844, 350, 160], [1440, 900, 880, 224]]) {
    assert.deepEqual(clampTimelinePosition(-200, -200, width, height, vw, vh), { left: 8, top: 48 });
    assert.deepEqual(clampTimelinePosition(vw, vh, width, height, vw, vh), { left: vw - width - 8, top: vh - height - 12 });
    assert.equal(shouldSnapWindowToBall({ x: 8, w: width }, vw, vw - 1), 'right');
    const first = placeBall(0, 'right', vw, vh, 100, []);
    const next = placeBall(1, 'right', vw, vh, 100, [first]);
    assert.ok(Math.abs(next.y - first.y) >= 40);
  }
});
