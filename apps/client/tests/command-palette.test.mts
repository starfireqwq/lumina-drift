import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtinWorkspaceLayout, BUILTIN_WORKSPACE_IDS } from '../src/components/workspace/dockStore.ts';
import { BUILTIN_AUTO_ACTIONS, createAutoAction } from '../src/engine/ActionRecorder.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import type { Language } from '../src/locales/types.ts';
import type { InstalledPlugin } from '../src/plugins/pluginStore.ts';
import { CanvasBusyLock } from '../src/services/canvasBusyLock.ts';
import {
  buildCommandPaletteItems,
  canOpenCommandPalette,
  COMMAND_PALETTE_MRU_LIMIT,
  COMMAND_PALETTE_MRU_STORAGE_KEY,
  createCommandPaletteMruStore,
  filterAndRankCommands,
  isCommandPaletteShortcut,
  isEditableKeyboardTarget,
  loadCommandPaletteMru,
  recordCommandPaletteMru,
  type CommandPaletteBuildDeps,
  type CommandPaletteContext,
  type CommandPaletteItem,
  type CommandPaletteStorage,
} from '../src/utils/commandPaletteRegistry.ts';
import { syncPluginFilters } from '../src/utils/filterRegistry.ts';

const translations = { 'en-US': enUS, 'ja-JP': jaJP, 'zh-CN': zhCN, 'zh-TW': zhTW };
const ready: CommandPaletteContext = {
  hasCanvas: true, hasSelection: true, hasActiveLayer: true,
  canEditActiveLayer: true, canManageLayers: true,
  isBusy: false, isReadOnly: false, isOffline: false,
};
const noop = () => {};
const customAction = createAutoAction('Prepare Inks', []);

function item(id: string, label: string, options: Partial<CommandPaletteItem> = {}): CommandPaletteItem {
  return { id, label, category: 'canvas', categoryLabel: 'Canvas', run: noop, ...options };
}

function ids(items: readonly CommandPaletteItem[]): string[] {
  return items.map(({ id }) => id);
}

function memoryStorage(): CommandPaletteStorage {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
  };
}

function buildDeps(language: Language = 'en-US'): CommandPaletteBuildDeps {
  const t = translations[language];
  return {
    t, language, allTranslations: translations, context: ready,
    coreCommands: [
      item('canvas:undo', t.commandPalette.commands.undo.label, {
        requiresCanvas: true, requiresEditable: true, shortcut: 'Ctrl+Z',
      }),
      item('file:openProject', t.commandPalette.commands.openProject.label, { category: 'file' }),
      item('layer:renameLayer', t.commandPalette.commands.renameLayer.label, {
        category: 'layer', requiresCanvas: true, requiresEditable: true,
      }),
      item('selection:deselect', t.commandPalette.commands.deselect.label, {
        category: 'selection', requiresCanvas: true, requiresSelection: true,
      }),
      item('view:fitToScreen', t.commandPalette.commands.fitToScreen.label, {
        category: 'view', requiresCanvas: true,
      }),
      item('canvas:openChat', t.commandPalette.commands.openChat.label, {
        requiresCanvas: true, onlineOnly: true,
      }),
    ],
    onOpenFilter: noop,
    onCreateAdjustment: noop,
    autoActions: [...BUILTIN_AUTO_ACTIONS, customAction],
    onPlayAutoAction: noop,
    onOpenBatchAutoAction: noop,
  };
}

test('accepts Ctrl+K and Cmd+K and rejects conflicting modifiers and plain K', () => {
  assert.equal(isCommandPaletteShortcut({ key: 'k', ctrlKey: true }), true);
  assert.equal(isCommandPaletteShortcut({ key: 'K', metaKey: true }), true);
  assert.equal(isCommandPaletteShortcut({ code: 'KeyK', metaKey: true }), true);
  for (const keys of [{ altKey: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, {}]) {
    assert.equal(isCommandPaletteShortcut({ key: 'k', ...keys }), false, JSON.stringify(keys));
  }
  assert.equal(isCommandPaletteShortcut({ key: 'j', ctrlKey: true }), false);
});

test('leaves form controls and contenteditable descendants in control of the shortcut', () => {
  for (const target of [
    { tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' },
    { isContentEditable: true },
    { tagName: 'SPAN', parentElement: { getAttribute: (name: string) => name === 'contenteditable' ? '' : null } },
    { parentNode: { contentEditable: 'plaintext-only' } },
  ]) {
    assert.equal(isEditableKeyboardTarget(target), true);
    assert.equal(canOpenCommandPalette({ isBusy: false, target }), false);
  }
  const ordinaryTarget = { tagName: 'BUTTON' };
  assert.equal(isEditableKeyboardTarget(ordinaryTarget), false);
  assert.equal(canOpenCommandPalette({ isBusy: false, target: ordinaryTarget }), true);
  assert.equal(isEditableKeyboardTarget({ contentEditable: 'false', parentElement: { contentEditable: 'true' } }), false);
});

test('suppresses opening, building and ranking while CanvasBusyLock is held', () => {
  const deps = buildDeps();
  const available = buildCommandPaletteItems(deps);
  assert.ok(available.length > 0);
  const lock = new CanvasBusyLock();
  const handle = lock.acquire({ reason: 'project-open' });
  try {
    const context = { ...ready, isBusy: lock.getSnapshot().locked };
    assert.equal(canOpenCommandPalette(context), false);
    assert.deepEqual(buildCommandPaletteItems({ ...deps, context }), []);
    assert.deepEqual(filterAndRankCommands(available, '', { context, includeDisabled: true }), []);
  } finally {
    handle.release();
  }
  assert.equal(canOpenCommandPalette({ isBusy: lock.getSnapshot().locked }), true);
});

test('ranks label prefixes above word boundaries, substrings and fuzzy subsequences', () => {
  const items = [
    item('fuzzy', 'Build Lumina Raster'),
    item('substring', 'Unblur Pixels'),
    item('boundary', 'Apply Blur'),
    item('prefix', 'Blur Layer'),
    item('miss', 'Save'),
    item('exact', 'Blur'),
  ];
  assert.deepEqual(ids(filterAndRankCommands(items, 'blur')),
    ['exact', 'prefix', 'boundary', 'substring', 'fuzzy']);
});

test('matches whitespace-separated terms across aliases and categories and normalizes shortcuts', () => {
  const undo = item('undo', '復原', { aliases: ['Undo'], categoryLabel: 'History', shortcut: 'Ctrl+Z / Cmd+Z' });
  const redo = item('redo', '重做', { aliases: ['Redo'], categoryLabel: 'History', shortcut: 'Ctrl+Shift+Z' });
  const items = [redo, undo];
  assert.deepEqual(ids(filterAndRankCommands(items, '  UNDO\t history  ')), ['undo']);
  assert.deepEqual(ids(filterAndRankCommands(items, 'history')), ['redo', 'undo']);
  for (const query of ['ctrl+z', 'ctrl z', '⌘Z']) {
    assert.equal(filterAndRankCommands(items, query)[0]?.id, 'undo', query);
  }
  assert.deepEqual(ids(filterAndRankCommands(items, 'undo banana')), []);
});

test('persists recent commands and uses their latest execution order for an empty query', () => {
  const storage = memoryStorage();
  const store = createCommandPaletteMruStore(storage);
  const commands = ['a', 'b', 'c', 'd'].map((id) => item(id, id));
  assert.deepEqual(store.getIds(), []);
  for (const id of ['c', 'b', 'c']) store.record(id);
  assert.deepEqual(store.getIds(), ['c', 'b']);
  assert.deepEqual(loadCommandPaletteMru(storage), ['c', 'b']);
  assert.deepEqual(recordCommandPaletteMru('b', storage), ['b', 'c']);
  const reloaded = createCommandPaletteMruStore(storage);
  assert.deepEqual(ids(filterAndRankCommands(commands, '   ', { mruIds: reloaded.getIds() })),
    ['b', 'c', 'a', 'd']);
});

test('caps persisted MRU entries and recovers from corrupt JSON', () => {
  const storage = memoryStorage();
  storage.setItem(COMMAND_PALETTE_MRU_STORAGE_KEY, '[broken');
  assert.deepEqual(loadCommandPaletteMru(storage), []);
  const store = createCommandPaletteMruStore(storage);
  assert.deepEqual(store.getIds(), []);
  const history = Array.from({ length: COMMAND_PALETTE_MRU_LIMIT + 3 }, (_, index) => 'action:' + index);
  for (const id of history) store.record(id);
  const expected = history.slice(-COMMAND_PALETTE_MRU_LIMIT).reverse();
  assert.deepEqual(store.getIds(), expected);
  assert.deepEqual(loadCommandPaletteMru(storage), expected);
  assert.deepEqual(recordCommandPaletteMru('newest', storage), ['newest', ...expected.slice(0, -1)]);
});

test('rechecks canvas, selection, edit permissions and room mode on each ranking call', () => {
  const items = buildCommandPaletteItems(buildDeps());
  const cases: [Partial<CommandPaletteContext>, string][] = [
    [{ isReadOnly: true }, 'canvas:undo'],
    [{ isOffline: true }, 'canvas:openChat'],
    [{ hasCanvas: false }, 'view:fitToScreen'],
    [{ hasSelection: false }, 'selection:deselect'],
    [{ canManageLayers: false }, 'adjustment:hsl'],
  ];
  const baseline = ids(filterAndRankCommands(items, '', { context: ready }));
  for (const [patch, hiddenId] of cases) {
    assert.ok(baseline.includes(hiddenId), hiddenId);
    const context = { ...ready, ...patch };
    const available = ids(filterAndRankCommands(items, '', { context }));
    assert.equal(available.includes(hiddenId), false, JSON.stringify(patch));
    assert.ok(available.includes('file:openProject'));
  }
});

function plugin(id: string, enabled: boolean): InstalledPlugin {
  return {
    enabled, manifest: {
      apiVersion: 2, id, name: 'Test Studio', version: '1.0.0', author: 'Test', description: '',
      permissions: ['commands', 'filters'], panels: [], script: '',
      commands: [{ id: 'stamp', label: 'Stamp Artwork', i18nLabel: { 'ja-JP': '作品にスタンプ' } }],
      filters: [{ id: 'ink', label: 'Ink Finish', group: 'effect', tilePadding: 0, params: [] }],
    },
  };
}

test('builds all five command sources together and dispatches their identifiers', async (context) => {
  const calls: string[] = [];
  const deps = buildDeps();
  const layout = builtinWorkspaceLayout('illustration');
  const customWorkspace = { id: 'inks', name: 'Inks Workspace', createdAt: 1, uiScale: 1, layout };
  const plugins = [plugin('test.studio', true), plugin('test.disabled', false)];
  context.after(() => { syncPluginFilters([]); });
  syncPluginFilters(plugins);
  const items = buildCommandPaletteItems({
    ...deps,
    coreCommands: deps.coreCommands.map((entry) => ({
      ...entry, run: () => { calls.push(entry.id); },
    })),
    dockLayout: { ...layout, workspaceId: customWorkspace.id },
    customWorkspaces: [customWorkspace],
    panelVisibility: { layers: true, filters: false },
    plugins,
    onOpenFilter: (id) => { calls.push('filter:' + id); },
    onCreateAdjustment: (kind) => { calls.push('adjustment:' + kind); },
    onApplyWorkspace: (id) => { calls.push('workspace:' + id); },
    onTogglePanel: (id) => { calls.push('panel:' + id); },
    onPlayAutoAction: (action) => { calls.push('autoAction:' + action.id); },
    onRunPluginCommand: (pluginId, commandId) => { calls.push('plugin:' + pluginId + ':' + commandId); },
  });
  const byId = new Map(items.map((entry) => [entry.id, entry]));
  for (const core of deps.coreCommands) assert.equal(byId.get(core.id)?.category, core.category);
  assert.ok(byId.has('filter:gaussian'));
  const adjustments = ['hsl', 'levels', 'curves', 'color_balance', 'gradient_map', 'brightness_contrast', 'lut'];
  assert.deepEqual(ids(items.filter(({ category }) => category === 'adjustment')).sort(),
    adjustments.map((kind) => 'adjustment:' + kind).sort());
  for (const id of BUILTIN_WORKSPACE_IDS) assert.equal(byId.get('workspace:' + id)?.active, false);
  assert.equal(byId.get('workspace:inks')?.active, true);
  assert.equal(byId.get('panel:layers')?.active, true);
  assert.equal(byId.get('panel:filters')?.active, false);
  assert.ok(BUILTIN_AUTO_ACTIONS.length > 0);
  for (const action of BUILTIN_AUTO_ACTIONS) assert.ok(byId.has('autoAction:' + action.id));
  assert.equal(byId.get('autoAction:' + customAction.id)?.label, customAction.name);
  assert.equal(byId.get('plugin:test.studio:stamp')?.label, 'Stamp Artwork');
  assert.equal(items.some(({ id }) => id.includes('test.disabled')), false);

  const invoked = [
    'canvas:undo', 'filter:plugin:test.studio:ink', 'adjustment:hsl', 'workspace:inks', 'panel:layers',
    'autoAction:' + customAction.id, 'plugin:test.studio:stamp',
  ];
  for (const id of invoked) {
    const command = byId.get(id);
    assert.ok(command, id);
    await command.run();
  }
  assert.deepEqual(calls, invoked);
  assert.equal(buildCommandPaletteItems({
    ...deps, onApplyWorkspace: noop, dockLayout: layout,
  }).find(({ id }) => id === 'workspace:illustration')?.active, true);
});

for (const language of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
  test('finds Chinese, Japanese and English command names in ' + language, () => {
    const items = buildCommandPaletteItems(buildDeps(language));
    const queries = [
      ['高斯模糊', 'filter:gaussian'], ['ガウスぼかし', 'filter:gaussian'], ['gaussian blur', 'filter:gaussian'],
      ['圖層', 'layer:renameLayer'], ['图层', 'layer:renameLayer'], ['レイヤー', 'layer:renameLayer'],
      ['hue saturation', 'adjustment:hsl'], ['auto action', 'autoAction:batchAutoAction'],
    ];
    for (const [query, id] of queries) {
      const ranked = ids(filterAndRankCommands(items, query, { context: ready }));
      assert.ok(ranked.includes(id), language + ' / ' + query + ' / ' + id);
    }
  });
}
