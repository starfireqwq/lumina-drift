import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';

const store = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size; },
} as Storage;

const {
  clearBrushPresetAdjustments, loadBrushPresetAdjustments, loadSelectedBrushPreset, saveBrushPresetState,
  BRUSH_TOOL_DEFAULTS, loadBrushTool, saveBrushTool,
} = await import('../src/engine/brushToolSettings.ts');
const { offerStartBrush, START_BRUSH_ID } = await import('../src/utils/brushPresetSnapshot.ts');

beforeEach(() => store.clear());

test('the library brush picked for each tool survives a restart', () => {
  assert.equal(loadSelectedBrushPreset('brush'), null);
  saveBrushPresetState('brush', 'preset_a', { size: 7, stabilizerLevel: 8, antiAlias: 'weak' });
  saveBrushPresetState('pencil', 'preset_p', { size: 3 });
  assert.equal(loadSelectedBrushPreset('brush'), 'preset_a');
  assert.equal(loadSelectedBrushPreset('pencil'), 'preset_p');
  assert.equal(loadSelectedBrushPreset('eraser'), null);
  saveBrushPresetState('brush', null);
  assert.equal(loadSelectedBrushPreset('brush'), null);
  // Leaving the preset keeps what was last used with it
  assert.deepEqual(loadBrushPresetAdjustments('preset_a'), { size: 7, stabilizerLevel: 8, antiAlias: 'weak' });
});

test('a new painter starts with the inking brush, marked as chosen', () => {
  offerStartBrush();
  assert.equal(loadSelectedBrushPreset('brush'), START_BRUSH_ID);
  assert.equal(loadBrushTool('brush').brushType, 'pen');
  assert.equal(loadBrushTool('brush').size, 14);
  // Going back to the plain brush later is kept
  saveBrushPresetState('brush', null);
  offerStartBrush();
  assert.equal(loadSelectedBrushPreset('brush'), null);
});

test('a painter who only set a size keeps it with the inking brush', () => {
  saveBrushTool('brush', { ...BRUSH_TOOL_DEFAULTS.brush, size: 9, color: '#ff0000' });
  offerStartBrush();
  assert.equal(loadSelectedBrushPreset('brush'), START_BRUSH_ID);
  assert.equal(loadBrushTool('brush').size, 9);
});

test('a chosen or tuned brush is never replaced', () => {
  saveBrushTool('brush', { ...BRUSH_TOOL_DEFAULTS.brush, hardness: 0.2, size: 60 });
  offerStartBrush();
  assert.equal(loadSelectedBrushPreset('brush'), null);
  assert.equal(loadBrushTool('brush').hardness, 0.2);
  store.clear();
  saveBrushPresetState('brush', 'preset_a', { size: 7 });
  saveBrushTool('brush', { ...BRUSH_TOOL_DEFAULTS.brush, size: 7 });
  offerStartBrush();
  assert.equal(loadSelectedBrushPreset('brush'), 'preset_a');
  assert.equal(loadBrushTool('brush').size, 7);
});

test('only size, stabilizer and anti-aliasing are kept per brush', () => {
  saveBrushPresetState('brush', 'preset_a', { size: 12, stabilizerLevel: 0, antiAlias: 'none', opacity: 0.4, hardness: 0.2 });
  assert.deepEqual(loadBrushPresetAdjustments('preset_a'), { size: 12, stabilizerLevel: 0, antiAlias: 'none' });
  clearBrushPresetAdjustments('preset_a');
  assert.deepEqual(loadBrushPresetAdjustments('preset_a'), {});
});

test('corrupt storage falls back to nothing remembered', () => {
  store.set('atelier_brush_preset_state_v1', '{not json');
  assert.equal(loadSelectedBrushPreset('brush'), null);
  assert.deepEqual(loadBrushPresetAdjustments('preset_a'), {});
  saveBrushPresetState('brush', 'preset_b', { size: 5 });
  assert.equal(loadSelectedBrushPreset('brush'), 'preset_b');
});

test('the workspace restores the brush and its adjustments', () => {
  const source = readFileSync(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(source, /offerStartBrush\(\);\s+return loadSelectedBrushPreset\('brush'\);/);
  assert.match(source, /setSelectedBrushId\(isBrushTool\(tool\) \? loadSelectedBrushPreset\(tool\) : null\)/);
  assert.match(source, /\.\.\.loadBrushPresetAdjustments\(preset\.id\)/);
  assert.match(source, /saveBrushPresetState\(currentTool, selectedBrushId, brushProps\)/);
});

test('the desktop app writes pending settings to disk before closing', () => {
  const source = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
  assert.match(source, /flushStorageData\(\)/);
  assert.match(source, /app\.on\('before-quit', \(\) => flushWebStorage\(mainWindow\)\)/);
});
