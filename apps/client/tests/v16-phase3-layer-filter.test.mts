import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EMPTY_LAYER_FILTER,
  LAYER_FILTER_LABEL_COLORS,
  computeLayerFilterResult,
  countActiveLayerFilterChips,
  fuzzyLayerNameScore,
  fuzzyTermScore,
  isLayerFilterActive,
  layerAncestorFolderIds,
  layerFilterTypeOf,
  toggleLayerFilterValue,
  type LayerFilterContext,
  type LayerFilterLayer,
  type LayerFilterState,
} from '../src/components/workspace/layerFilterUtils.ts';

const layer = (id: string, patch: Partial<LayerFilterLayer> = {}): LayerFilterLayer => ({
  id, name: id, layerType: 'raster', parentId: null, isVisible: true, ownerId: 'me', meta: null, ...patch,
});

// 角色 (folder) > 線稿 (folder) > 主線 / 補線 ; 背景 ; 文字 ; 調整
const tree: LayerFilterLayer[] = [
  layer('chars', { name: '角色', layerType: 'group' }),
  layer('lines', { name: '線稿 Lines', layerType: 'folder', parentId: 'chars' }),
  layer('main', { name: '主線 Main line', parentId: 'lines', ownerId: 'me' }),
  layer('fix', { name: '補線', parentId: 'lines', ownerId: 'amy', isVisible: false }),
  layer('color', { name: '上色', parentId: 'chars', ownerId: 'amy' }),
  layer('bg', { name: 'Background 背景', ownerId: 'me' }),
  layer('title', { name: 'ＴＩＴＬＥ 標題', layerType: 'text' }),
  layer('vec', { name: 'Vector ink', layerType: 'vector' }),
  layer('adj', { name: 'Curves', layerType: 'adjustment', meta: { effects: { enabled: true } as never } }),
  layer('mask-1', { name: 'mask', layerType: 'mask', parentId: 'main' }),
];

const palette: Record<string, string> = { main: '#f472b6', color: '#FACC15', bg: '#38bdf8' };
const tinted = new Set(['lines', 'main', 'fix']);
const withEffects = new Set(['color', 'adj']);

const ctx = (patch: Partial<LayerFilterContext> = {}): LayerFilterContext => ({
  isShownForMe: (l) => l.isVisible,
  paletteColorOf: (id) => palette[id] ?? null,
  hasDraftTint: (id) => tinted.has(id),
  hasEffects: (l) => l.layerType !== 'adjustment' && withEffects.has(l.id),
  referenceLayerId: 'bg',
  currentUserId: 'me',
  isOnline: true,
  ...patch,
});

const filter = (patch: Partial<LayerFilterState>): LayerFilterState => ({ ...EMPTY_LAYER_FILTER, ...patch });
const ids = (set: Set<string>) => [...set].sort();

test('fuzzy search: contiguous hits outrank in-order letters, full-width folds, every term must match', () => {
  assert.ok(fuzzyTermScore('main', '主線 Main line') > fuzzyTermScore('mnln', '主線 Main line'));
  assert.ok(fuzzyTermScore('mnln', '主線 Main line') > 0, 'letters in order match');
  assert.equal(fuzzyTermScore('lnm', 'Main line'), 0, 'letters out of order do not match');
  assert.ok(fuzzyTermScore('Main', 'Main line') > fuzzyTermScore('line', 'Main line'), 'a hit at the start scores higher');
  assert.ok(fuzzyLayerNameScore('title', 'ＴＩＴＬＥ 標題') > 0, 'full-width letters fold to half-width');
  assert.ok(fuzzyLayerNameScore('線 main', '主線 Main line') > 0);
  assert.equal(fuzzyLayerNameScore('線 bg', '主線 Main line'), 0, 'all terms are required');
  assert.equal(fuzzyLayerNameScore('   ', 'anything'), 1, 'an empty query matches everything');
});

test('no active filter: every row stays, masks are never rows, nothing is forced open', () => {
  const result = computeLayerFilterResult(tree, EMPTY_LAYER_FILTER, ctx());
  assert.equal(result.active, false);
  assert.equal(result.totalCount, 9);
  assert.equal(result.matchCount, 9);
  assert.equal(result.visibleIds.has('mask-1'), false);
  assert.equal(result.expandIds.size, 0);
});

test('a name hit inside nested folders shows its folder path and opens those folders', () => {
  const result = computeLayerFilterResult(tree, filter({ query: '補' }), ctx());
  assert.equal(result.active, true);
  assert.deepEqual(ids(result.matchIds), ['fix']);
  assert.deepEqual(ids(result.visibleIds), ['chars', 'fix', 'lines']);
  assert.deepEqual(ids(result.expandIds), ['chars', 'lines']);
  assert.equal(result.matchCount, 1);
  assert.equal(result.totalCount, 9);

  const folderHit = computeLayerFilterResult(tree, filter({ query: 'lines' }), ctx());
  assert.deepEqual(ids(folderHit.matchIds), ['lines'], 'a folder can match by name');
  assert.deepEqual(ids(folderHit.visibleIds), ['chars', 'lines'], 'its children are not pulled in');
});

test('chips: visible only respects hidden folders and local overrides', () => {
  const hiddenFolder = tree.map((l) => (l.id === 'lines' ? { ...l, isVisible: false } : l));
  const result = computeLayerFilterResult(hiddenFolder, filter({ visibleOnly: true }), ctx());
  assert.equal(result.matchIds.has('main'), false, 'a visible layer inside a hidden folder is not visible');
  assert.equal(result.matchIds.has('fix'), false);
  assert.equal(result.matchIds.has('bg'), true);

  const override = computeLayerFilterResult(tree, filter({ visibleOnly: true }), ctx({
    isShownForMe: (l) => (l.id === 'fix' ? true : l.id === 'bg' ? false : l.isVisible),
  }));
  assert.equal(override.matchIds.has('fix'), true, 'shown for me by a local override');
  assert.equal(override.matchIds.has('bg'), false, 'hidden for me by a local override');
});

test('chips: layer types are OR-ed and folder covers both group kinds', () => {
  assert.equal(layerFilterTypeOf({ layerType: 'group' }), 'folder');
  assert.equal(layerFilterTypeOf({ layerType: 'folder' }), 'folder');
  assert.equal(layerFilterTypeOf({ layerType: 'mask' }), null);
  const result = computeLayerFilterResult(tree, filter({ types: ['text', 'vector'] }), ctx());
  assert.deepEqual(ids(result.matchIds), ['title', 'vec']);
  const folders = computeLayerFilterResult(tree, filter({ types: ['folder'] }), ctx());
  assert.deepEqual(ids(folders.matchIds), ['chars', 'lines']);
  const adjust = computeLayerFilterResult(tree, filter({ types: ['adjustment'] }), ctx());
  assert.deepEqual(ids(adjust.matchIds), ['adj']);
});

test('chips: the 8 label colours match the effective palette colour case-insensitively', () => {
  assert.equal(LAYER_FILTER_LABEL_COLORS.length, 8);
  const pink = LAYER_FILTER_LABEL_COLORS[0];
  const yellow = LAYER_FILTER_LABEL_COLORS[2];
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ labelColors: [pink] }), ctx()).matchIds), ['main']);
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ labelColors: [pink, yellow] }), ctx()).matchIds), ['color', 'main']);
});

test('chips: draft tint, effects (never adjustment layers) and the reference layer', () => {
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ draftTint: true }), ctx()).matchIds), ['fix', 'lines', 'main']);
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ effects: true }), ctx()).matchIds), ['color']);
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ reference: true }), ctx()).matchIds), ['bg']);
  assert.equal(computeLayerFilterResult(tree, filter({ reference: true }), ctx({ referenceLayerId: null })).matchCount, 0);
  assert.deepEqual(ids(computeLayerFilterResult(tree, filter({ reference: true }), ctx({ referenceLayerId: null, referenceLayerIds: ['bg', 'lines'] })).matchIds).sort(), ['bg', 'lines']);
});

test('chips: only my layers works in online rooms and is ignored on a solo canvas', () => {
  const online = computeLayerFilterResult(tree, filter({ mineOnly: true }), ctx());
  assert.equal(online.matchIds.has('fix'), false);
  assert.equal(online.matchIds.has('main'), true);
  const solo = computeLayerFilterResult(tree, filter({ mineOnly: true }), ctx({ isOnline: false }));
  assert.equal(solo.active, false, 'the chip does nothing offline');
  assert.equal(isLayerFilterActive(filter({ mineOnly: true }), false), false);
  assert.equal(countActiveLayerFilterChips(filter({ mineOnly: true }), false), 0);
});

test('different filter categories combine with AND', () => {
  // 補線 is excluded (hidden, someone else's); the 線稿 folder itself passes every chip
  const result = computeLayerFilterResult(tree, filter({ query: '線', draftTint: true, visibleOnly: true, mineOnly: true }), ctx());
  assert.deepEqual(ids(result.matchIds), ['lines', 'main']);
  assert.deepEqual(ids(result.expandIds), ['chars', 'lines']);
  const rasterOnly = computeLayerFilterResult(tree, filter({ query: '線', draftTint: true, types: ['raster'] }), ctx());
  assert.deepEqual(ids(rasterOnly.matchIds), ['fix', 'main']);
  assert.equal(countActiveLayerFilterChips(filter({ draftTint: true, visibleOnly: true, types: ['raster', 'text'], labelColors: ['#F472B6'] })), 5);
});

test('helpers: toggling chip values and the folder path of a layer (cycle safe)', () => {
  assert.deepEqual(toggleLayerFilterValue(['raster'], 'text'), ['raster', 'text']);
  assert.deepEqual(toggleLayerFilterValue(['raster', 'text'], 'raster'), ['text']);
  assert.deepEqual(layerAncestorFolderIds('main', tree), ['lines', 'chars']);
  assert.deepEqual(layerAncestorFolderIds('bg', tree), []);
  const cyclic = [layer('a', { layerType: 'group', parentId: 'b' }), layer('b', { layerType: 'group', parentId: 'a' }), layer('c', { parentId: 'a' })];
  assert.deepEqual(layerAncestorFolderIds('c', cyclic), ['a', 'b']);
  const result = computeLayerFilterResult(cyclic, filter({ query: 'c' }), ctx());
  assert.deepEqual(ids(result.visibleIds), ['a', 'b', 'c']);
});

test('LayerPanel wires the search bar, the shortcut toggle and the drag lock', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/components/LayerPanel.tsx', import.meta.url)), 'utf8');
  // Rows are not draggable (they swipe); only the grip is, and it is hidden while a filter is on
  assert.match(src, /\{canMove && !isBatchMode && !filterActive && \(\s*<span title=\{t\.layers\.dragReorderTooltip\}[^>]*>?\s*draggable\s+onDragStart=/);
  assert.equal(src.match(/\bdraggable(?!=\{false\})\s/g)?.length, 1, 'the grip is the only drag source');
  assert.match(src, /e\.shiftKey \|\| isShiftDragSelectingRef\.current \|\| filterActive/);
  assert.match(src, /dropPosition && !filterActive\) \{\s*executeReorder/);
  assert.match(src, /const startTouchDrag = [^\n]+\n\s*if \(filterActive\) return;/);
  assert.match(src, /data-testid="layer-search-bar"/);
  assert.match(src, /filterResult\.visibleIds\.has\(layer\.id\)/);
  const workspace = readFileSync(fileURLToPath(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url)), 'utf8');
  assert.match(workspace, /openLayerSearch: \(\) => \{[\s\S]{0,200}setLayerSearchSignal\(/);
  const keys = readFileSync(fileURLToPath(new URL('../src/components/workspace/useWorkspaceKeyboardShortcuts.ts', import.meta.url)), 'utf8');
  assert.match(keys, /getComboForAction\('action_layer_search'\)[\s\S]{0,160}openLayerSearch\(\)/);
  assert.match(workspace, /searchToggleSignal=\{layerSearchSignal\}/);
});
