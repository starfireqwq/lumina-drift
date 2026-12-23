import test from 'node:test';
import assert from 'node:assert/strict';
import type { ScopedUndoOp } from '@atelier/shared';
import { ScopedUndoManager, UNDO_LABEL_KEYS, deriveUndoLabelKey } from '../src/engine/ScopedUndoManager.ts';
import {
  buildHistoryRows,
  currentHistoryRow,
  formatHistoryBytes,
  isHistoryJumpDone,
  planHistoryJump,
  runHistoryJump,
} from '../src/components/workspace/historyTimeline.ts';
import {
  BUILTIN_WORKSPACE_IDS,
  TIMELINE_WORKSPACE_IDS,
  WORKSPACE_FILE_EXTENSION,
  WORKSPACE_FILE_MAX_BYTES,
  WorkspaceFileError,
  builtinWorkspaceLayout,
  dockActions,
  getCustomWorkspaces,
  getDockLayout,
  loadCustomWorkspaces,
  parseWorkspaceFile,
  sanitizeDockLayout,
  serializeWorkspaceFile,
  workspaceActions,
  workspaceFileName,
} from '../src/components/workspace/dockStore.ts';
import { translations } from '../src/locales/all.ts';
import { DEFAULT_SHORTCUTS } from '../src/engine/ShortcutManager.ts';

let seq = 0;
const op = (id: string, patch: Partial<ScopedUndoOp> = {}): ScopedUndoOp => ({
  opId: id, userId: 'me', layerId: 'L1', opType: 'STROKE', beforeTiles: [], afterTiles: [], timestamp: 1000 + seq++, ...patch,
});

const names: Record<string, string> = { L1: 'Ink', L2: 'Colour', L3: 'Mine too' };
function manager() {
  const m = new ScopedUndoManager(100, 64 * 1024 * 1024);
  m.setLayerNameResolver((id) => names[id]);
  return m;
}

test('push stamps the history label, the layer name at that time, a timestamp and the byte estimate', () => {
  const m = manager();
  const stroke = op('a', { timestamp: Number.NaN });
  m.push(stroke);
  assert.equal(stroke.labelKey, 'stroke');
  assert.equal(stroke.layerName, 'Ink');
  assert.ok(Number.isFinite(stroke.timestamp) && stroke.timestamp > 0);
  assert.ok((stroke.estimatedBytes ?? 0) > 0);
  names.L1 = 'Ink renamed';
  assert.equal(m.getHistorySnapshot('me').undo[0].layerName, 'Ink', 'the name the layer had when the step was made');
  names.L1 = 'Ink';
  const kept = op('b', { labelKey: 'fill', layerName: 'Given' });
  m.push(kept);
  assert.equal(kept.labelKey, 'fill', 'a label set by the caller is kept');
  assert.equal(kept.layerName, 'Given');
});

test('labels come from what an op holds and every label is translated in 4 locales', () => {
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'FILL' })), 'fill');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'SMART_FILL' })), 'smartFill');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'FILTER' })), 'filter');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'TRANSFORM' })), 'transform');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'SELECTION' })), 'selection');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'LAYER_PROPS' })), 'layerProps');
  assert.equal(deriveUndoLabelKey(op('x', { layerCreated: { model: {} } })), 'layerCreate');
  assert.equal(deriveUndoLabelKey(op('x', { layerRemoved: { model: {} } as never })), 'layerDelete');
  assert.equal(deriveUndoLabelKey(op('x', { vectorStroke: { id: 's' } })), 'vector');
  assert.equal(deriveUndoLabelKey(op('x', { metaAfter: { text: { runs: [] } } })), 'text');
  assert.equal(deriveUndoLabelKey(op('x', { propsAfter: { opacity: 0.5 } as never })), 'layerProps');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'PLUGIN_TIMELINE' })), 'timeline');
  assert.equal(deriveUndoLabelKey(op('x', { opType: 'SOMETHING_NEW' })), 'edit');
  assert.equal(deriveUndoLabelKey(op('x')), 'stroke');
  for (const language of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    const ops = translations[language].history.ops as Record<string, string>;
    for (const key of UNDO_LABEL_KEYS) assert.ok(ops[key]?.trim(), `${language} history.ops.${key}`);
  }
});

test('snapshot: my logical steps only, groups kept together, redo listed next-first; changes notify', () => {
  const m = manager();
  let notified = 0;
  const unsubscribe = m.subscribe(() => { notified++; });
  m.push(op('a'));
  m.push(op('b1', { groupId: 'g', layerId: 'L2' }));
  m.push(op('b2', { groupId: 'g', layerId: 'L2' }));
  m.push(op('other', { userId: 'someone-else' }));
  m.push(op('c', { layerId: 'L3' }));
  assert.ok(notified >= 5);
  const before = m.getRevision();
  const snap = m.getHistorySnapshot('me');
  assert.deepEqual(snap.undo.map((e) => e.id), ['a', 'b1', 'c']);
  assert.equal(snap.undo[1].opCount, 2);
  assert.equal(snap.undo[1].layerName, 'Colour');
  assert.ok(snap.undo.every((e) => e.bytes > 0));
  assert.equal(snap.memory.usedBytes, m.getTotalBytes());
  m.undoGroup('me');
  m.undoGroup('me');
  assert.ok(m.getRevision() > before);
  const after = m.getHistorySnapshot('me');
  assert.deepEqual(after.undo.map((e) => e.id), ['a']);
  assert.deepEqual(after.redo.map((e) => e.id), ['b1', 'c'], 'the next redo comes first, ids stay stable');
  assert.equal(after.redo[0].opCount, 2);
  unsubscribe();
  const quiet = notified;
  m.clear();
  assert.equal(notified, quiet, 'unsubscribed listeners are not called');
});

test('timeline rows and jump plans', () => {
  const snapshot = { undo: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], redo: [{ id: 'd' }, { id: 'e' }] } as never;
  const rows = buildHistoryRows(snapshot);
  assert.deepEqual(rows.map((r) => r.kind), ['origin', 'applied', 'applied', 'applied', 'undone', 'undone']);
  assert.equal(currentHistoryRow(snapshot), 3);
  assert.deepEqual(planHistoryJump(snapshot, 1), { direction: 'undo', steps: 2, targetId: 'a' });
  assert.deepEqual(planHistoryJump(snapshot, 0), { direction: 'undo', steps: 3, targetId: null });
  assert.deepEqual(planHistoryJump(snapshot, 5), { direction: 'redo', steps: 2, targetId: 'e' });
  assert.deepEqual(planHistoryJump(snapshot, 3), { direction: 'none', steps: 0, targetId: 'c' });
  assert.deepEqual(planHistoryJump(snapshot, 99), { direction: 'redo', steps: 2, targetId: 'e' }, 'clamped to the last row');
});

test('HistoryPanel jumps land exactly on the clicked step, both ways, groups counted as one', async () => {
  const m = manager();
  for (const id of ['s1', 's2']) m.push(op(id));
  m.push(op('g1', { groupId: 'grp' }));
  m.push(op('g2', { groupId: 'grp' }));
  m.push(op('other', { userId: 'friend' }));
  for (const id of ['s3', 's4']) m.push(op(id));
  const read = () => m.getHistorySnapshot('me');
  // As CanvasWorkspace does: each step names the entry it must move
  const step = (direction: 'undo' | 'redo', expectedId: string) => (direction === 'undo'
    ? m.undoGroup('me', undefined, undefined, expectedId)
    : m.redoGroup('me', undefined, expectedId));

  // Click row 2 (s2): s4, s3 and the group are undone
  let plan = planHistoryJump(read(), 2);
  assert.deepEqual(plan, { direction: 'undo', steps: 3, targetId: 's2' });
  let result = await runHistoryJump(plan, read, step);
  assert.deepEqual(result, { done: true, moved: 3 });
  assert.deepEqual(read().undo.map((e) => e.id), ['s1', 's2']);
  assert.deepEqual(read().redo.map((e) => e.id), ['g1', 's3', 's4']);
  assert.ok(m.inspect().undo.some((o) => o.opId === 'other'), 'the other painter\'s op is untouched');

  // Click the last undone row: redo everything back
  plan = planHistoryJump(read(), buildHistoryRows(read()).length - 1);
  result = await runHistoryJump(plan, read, step);
  assert.equal(result.done, true);
  assert.deepEqual(read().undo.map((e) => e.id), ['s1', 's2', 'g1', 's3', 's4']);
  assert.equal(read().redo.length, 0);

  // The starting point
  result = await runHistoryJump(planHistoryJump(read(), 0), read, step);
  assert.deepEqual(result, { done: true, moved: 5 });
  assert.equal(read().undo.length, 0);
  assert.ok(isHistoryJumpDone(read(), { direction: 'undo', steps: 0, targetId: null }));
  assert.deepEqual(await runHistoryJump({ direction: 'none', steps: 0, targetId: null }, read, step), { done: true, moved: 0 });
});

test('a step that may not be undone any more stops the jump before the clicked row (no overshoot)', async () => {
  const m = manager();
  for (const id of ['t1', 'locked', 't3']) m.push(op(id, { layerId: id === 'locked' ? 'L2' : 'L1' }));
  const read = () => m.getHistorySnapshot('me');
  const deniedLayer = 'L2'; // e.g. the layer was handed to another painter since
  const allowed = (layerId: string) => layerId !== deniedLayer;
  const step = (direction: 'undo' | 'redo', expectedId: string) => (direction === 'undo'
    ? m.undoGroup('me', allowed, undefined, expectedId)
    : m.redoGroup('me', allowed, expectedId));
  const result = await runHistoryJump(planHistoryJump(read(), 0), read, step);
  assert.equal(result.done, false);
  assert.equal(result.moved, 1, 't3 undone, then the jump stops at the locked step');
  assert.deepEqual(read().undo.map((e) => e.id), ['t1', 'locked'], 't1 is not undone past the locked step; order kept');
  assert.deepEqual(read().redo.map((e) => e.id), ['t3']);
  // Without an expected id the plain undo would have skipped the locked step and taken t1
  assert.deepEqual(m.undoGroup('me', allowed, undefined, 'locked'), [], 'naming the locked step moves nothing');
  assert.deepEqual(m.undoGroup('me', allowed, undefined, 't1'), [], 'naming a step that is not next moves nothing');
  assert.deepEqual(read().undo.map((e) => e.id), ['t1', 'locked']);
});

test('Phase 3 shortcuts have their own ids and free default keys', () => {
  const ids = DEFAULT_SHORTCUTS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'shortcut ids are unique (getComboForAction takes the first match)');
  const combo = (id: string) => DEFAULT_SHORTCUTS.find((s) => s.id === id)?.defaultCombo;
  assert.equal(combo('action_layer_search'), 'Control+Shift+KeyF');
  assert.equal(combo('action_studio_mirror_view'), 'Alt+Shift+KeyM');
  assert.equal(combo('action_studio_history_panel'), 'Alt+Shift+KeyH');
  assert.equal(combo('action_studio_history'), 'Control+Shift+KeyH', 'the time-lapse replay keeps its key');
  for (const id of ['action_layer_search', 'action_studio_mirror_view', 'action_studio_history_panel']) {
    const key = combo(id);
    assert.equal(DEFAULT_SHORTCUTS.filter((s) => s.defaultCombo === key).length, 1, `${key} is not shared`);
  }
});

test('memory and byte labels', () => {
  assert.equal(formatHistoryBytes(0), '0 B');
  assert.equal(formatHistoryBytes(900), '900 B');
  assert.equal(formatHistoryBytes(2048), '2.0 KB');
  assert.equal(formatHistoryBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatHistoryBytes(300 * 1024 * 1024), '300 MB');
  assert.equal(formatHistoryBytes(3 * 1024 ** 3), '3.00 GB');
});

test('4 built-in workspaces: valid, distinct, the animation one opens the timeline', () => {
  assert.deepEqual([...BUILTIN_WORKSPACE_IDS], ['illustration', 'comic', 'animation', 'collab']);
  const layouts = BUILTIN_WORKSPACE_IDS.map((id) => builtinWorkspaceLayout(id));
  const fingerprints = new Set(layouts.map((l) => JSON.stringify(l.panels)));
  assert.equal(fingerprints.size, 4, 'each workspace arranges the panels differently');
  for (const [i, layout] of layouts.entries()) {
    assert.equal(layout.workspaceId, BUILTIN_WORKSPACE_IDS[i]);
    assert.deepEqual(sanitizeDockLayout(layout)?.panels, layout.panels, `${layout.workspaceId} is a clean layout`);
    assert.equal(layout.panels.layers.visible, true, 'every workspace keeps the layer list');
  }
  assert.equal(layouts[1].panels.subView.visible, true);
  assert.equal(layouts[2].panels.history.visible, true);
  assert.equal(layouts[3].panels.members.visible, true);
  assert.equal(layouts[3].panels.oplog.visible, true);
  assert.ok(TIMELINE_WORKSPACE_IDS.has('animation') && TIMELINE_WORKSPACE_IDS.size === 1);
  for (const language of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    for (const id of BUILTIN_WORKSPACE_IDS) assert.ok(translations[language].workspacePresets.presets[id].name, `${language} ${id}`);
  }
});

test('applying keeps the painter\'s rail side; custom presets save, apply, update and delete', () => {
  dockActions.reset();
  dockActions.setRailSide('right');
  assert.equal(workspaceActions.apply('comic'), true);
  assert.equal(getDockLayout().workspaceId, 'comic');
  assert.equal(getDockLayout().railSide, 'right', 'built-ins keep the toolbar side');
  assert.equal(getDockLayout().panels.subView.visible, true);
  assert.equal(workspaceActions.apply('nope'), false);

  dockActions.show('mirrorView');
  const saved = workspaceActions.saveCurrent('  My  board\u0007 ');
  assert.ok(saved);
  assert.equal(saved!.name, 'My  board');
  assert.equal(getDockLayout().workspaceId, saved!.id);
  workspaceActions.apply('illustration');
  assert.equal(getDockLayout().panels.mirrorView.visible, false);
  assert.equal(workspaceActions.apply(saved!.id), true);
  assert.equal(getDockLayout().panels.mirrorView.visible, true, 'the custom preset brings the panel back');
  const again = workspaceActions.saveCurrent('My  board');
  assert.equal(again!.id, saved!.id, 'saving under the same name updates the preset');
  assert.equal(getCustomWorkspaces().length, 1);
  assert.equal(workspaceActions.saveCurrent('   '), null);
  workspaceActions.remove(saved!.id);
  assert.equal(getCustomWorkspaces().length, 0);
  assert.equal(getDockLayout().workspaceId, null);
  dockActions.setRailSide('left');
});

test('.lumina-workspace.json: export / import round trip, applied on import, device mode never imported', () => {
  dockActions.reset();
  workspaceActions.apply('collab');
  const exported = workspaceActions.exportFile(null, 'Team night');
  assert.ok(exported);
  assert.equal(exported!.fileName, `Team night${WORKSPACE_FILE_EXTENSION}`);
  const file = JSON.parse(exported!.text);
  assert.equal(file.format, 'lumina-workspace');
  assert.equal(file.version, 1);
  assert.equal('desktopMode' in file.layout, false);
  assert.equal('workspaceId' in file.layout, false);
  workspaceActions.apply('illustration');
  const imported = workspaceActions.importFile(exported!.text, 'ignored');
  assert.equal(imported.name, 'Team night');
  assert.equal(getDockLayout().workspaceId, imported.id, 'an imported workspace is applied');
  assert.equal(getDockLayout().panels.members.visible, true);
  assert.equal(getDockLayout().panels.oplog.place, 'bottom');
  const second = workspaceActions.importFile(exported!.text, 'ignored');
  assert.equal(second.name, 'Team night (2)', 'a name already taken gets a number');
  const parsed = parseWorkspaceFile(serializeWorkspaceFile('Round', builtinWorkspaceLayout('animation'), 1.25));
  assert.equal(parsed.name, 'Round');
  assert.equal(parsed.uiScale, 1.25);
  assert.deepEqual(parsed.layout.panels, builtinWorkspaceLayout('animation').panels);
  assert.equal(workspaceFileName('a/b:c*?'), `a_b_c__${WORKSPACE_FILE_EXTENSION}`);
  for (const preset of getCustomWorkspaces()) workspaceActions.remove(preset.id);
  // Stored presets load back (bad entries dropped)
  const stored = JSON.stringify([{ id: 'custom-x', name: 'Keep', createdAt: 1, uiScale: 1, layout: builtinWorkspaceLayout('comic') }, { id: 'evil', name: 'x', layout: {} }, null]);
  assert.deepEqual(loadCustomWorkspaces({ getItem: () => stored }).map((p) => p.name), ['Keep']);
  assert.deepEqual(loadCustomWorkspaces({ getItem: () => '{oops' }), []);
});

test('workspace files are validated: size, JSON, format, version, layout, hostile values', () => {
  const code = (text: string) => {
    try { parseWorkspaceFile(text); return 'ok'; } catch (error) { return error instanceof WorkspaceFileError ? error.code : String(error); }
  };
  assert.equal(code('x'.repeat(WORKSPACE_FILE_MAX_BYTES + 1)), 'tooLarge');
  assert.equal(code('{not json'), 'invalidJson');
  assert.equal(code(JSON.stringify({ format: 'something-else', version: 1, layout: {} })), 'wrongFormat');
  assert.equal(code(JSON.stringify({ format: 'lumina-workspace', version: '1', layout: {} })), 'wrongFormat');
  assert.equal(code(JSON.stringify({ format: 'lumina-workspace', version: 2, layout: {} })), 'unsupportedVersion');
  assert.equal(code(JSON.stringify({ format: 'lumina-workspace', version: 1, layout: { panels: {} } })), 'invalidLayout');
  assert.equal(code(`﻿${serializeWorkspaceFile('bom', builtinWorkspaceLayout('illustration'), 1)}`), 'ok', 'a BOM is tolerated');

  const hostile = `{"format":"lumina-workspace","version":1,"name":"Bad\\u0000 one","uiScale":99,"layout":{
    "panels":{"layers":{"visible":"yes","place":"ceiling","weight":1e9,"float":{"x":"1","y":-1e9,"w":1,"h":1e9},"group":"__proto__"},
      "filters":{"place":"bottom"},"bogus":{"visible":true}},
    "order":["layers","bogus","layers",7],
    "dockSize":{"left":-5,"right":99999,"bottom":"tall"},
    "activeTab":{"__proto__":"layers","painting":"layers","bad":"nope"},
    "floatGroups":{"__proto__":{"minimized":true},"painting":{"minimized":1,"orientation":"vertical"}},
    "railSide":"up","desktopMode":true}}`;
  const parsed = parseWorkspaceFile(hostile);
  const { layout } = parsed;
  assert.equal(parsed.name, 'Bad one');
  assert.equal(parsed.uiScale, 3);
  assert.equal(Object.getPrototypeOf(layout.activeTab), Object.prototype, 'no prototype pollution');
  assert.equal(({} as Record<string, unknown>).layers, undefined);
  assert.equal(layout.panels.layers.visible, builtinWorkspaceLayout('illustration').panels.layers.visible);
  assert.equal(layout.panels.layers.place, 'right');
  assert.equal(layout.panels.layers.weight, 6);
  assert.deepEqual(layout.panels.layers.float, { x: 200, y: -200, w: 160, h: 4000 });
  assert.equal(layout.panels.layers.group, 'layers');
  assert.equal(layout.panels.filters.place, 'float', 'tool windows never dock at the bottom');
  assert.equal('bogus' in layout.panels, false);
  assert.deepEqual(layout.order.slice(0, 2), ['layers', 'layerProps'], 'a file from before layer properties: it goes by the layer list');
  assert.equal(new Set(layout.order).size, layout.order.length);
  assert.deepEqual(layout.dockSize, { left: 160, right: 900, bottom: builtinWorkspaceLayout('illustration').dockSize.bottom });
  assert.deepEqual(layout.activeTab, { painting: 'layers' });
  assert.deepEqual(Object.keys(layout.floatGroups), ['painting']);
  assert.equal(layout.railSide, 'left');
  assert.equal(layout.desktopMode, getDockLayout().desktopMode, 'desktop mode is the device\'s, not the file\'s');
});
