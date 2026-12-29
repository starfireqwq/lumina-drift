import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LAYOUT_VERSION,
  PANEL_IDS,
  builtinWorkspaceLayout,
  isPreV7DefaultArrangement,
  loadDockLayout,
  parseWorkspaceFile,
  sanitizeDockLayout,
  serializeWorkspaceFile,
  type DockLayoutState,
  type PanelId,
} from '../src/components/workspace/dockStore.ts';
import { formatCanvasSize, formatCursorPosition, readJsHeapBytes } from '../src/components/workspace/InfoPanel.tsx';
import { translations } from '../src/locales/all.ts';

const dockOf = (layout: DockLayoutState, place: string) =>
  layout.order.filter((id) => layout.panels[id].visible && layout.panels[id].place === place);

test('batch 5: the default layout is the Clip Studio style arrangement', () => {
  const d = loadDockLayout({ getItem: () => null });
  assert.equal(d.version, LAYOUT_VERSION);
  assert.equal(d.railSide, 'left', 'tool rail far left');
  assert.deepEqual(dockOf(d, 'left'), ['brushToolset', 'toolProps', 'color', 'swatches', 'colorHistory'], 'sub tools + tool properties, the colour wheel, then the swatches');
  assert.deepEqual(dockOf(d, 'right'), ['navigator', 'info', 'layers', 'layerProps'], 'navigator / info on top, layers with layer properties as a tab below');
  assert.equal(d.panels.brushToolset.group, d.panels.toolProps.group, 'sub tools and tool properties share a tab strip');
  assert.equal(d.panels.info.group, d.panels.navigator.group, 'info is a tab beside the navigator');
  assert.ok(PANEL_IDS.includes('info'));
});

function oldDefault(): DockLayoutState {
  const d = loadDockLayout({ getItem: () => null });
  const panels = { ...d.panels } as Record<PanelId, DockLayoutState['panels'][PanelId]>;
  delete (panels as Partial<typeof panels>).info;
  panels.navigator = { ...panels.navigator, place: 'left' };
  for (const id of ['color', 'brushToolset', 'toolProps', 'layers'] as PanelId[]) panels[id] = { ...panels[id], place: 'right' };
  return { ...d, version: 6, panels, order: ['navigator', 'color', 'subView', 'mirrorView', 'history', 'autoActions', 'brushToolset', 'toolProps', 'layers', 'members', 'oplog', 'quickKeys', 'filters', 'align'] };
}

test('batch 5: a stored layout still in the old default moves to the new default, keeping visibility', () => {
  const old = oldDefault();
  old.panels.history = { ...old.panels.history, visible: true };
  assert.equal(isPreV7DefaultArrangement(old.panels), true);
  const migrated = loadDockLayout({ getItem: () => JSON.stringify(old) });
  assert.equal(migrated.version, 7);
  assert.deepEqual(dockOf(migrated, 'left'), ['brushToolset', 'toolProps', 'color', 'swatches', 'colorHistory']);
  assert.ok(dockOf(migrated, 'right').slice(0, 2).join() === 'navigator,info');
  assert.equal(migrated.panels.history.visible, true, 'what was open stays open');
  assert.deepEqual(migrated.dockSize, old.dockSize);
});

test('batch 5: a customised layout keeps its places and the info tab joins the navigator', () => {
  const custom = oldDefault();
  custom.panels.layers = { ...custom.panels.layers, place: 'left' };
  assert.equal(isPreV7DefaultArrangement(custom.panels), false);
  const migrated = loadDockLayout({ getItem: () => JSON.stringify(custom) });
  assert.equal(migrated.panels.layers.place, 'left');
  assert.equal(migrated.panels.navigator.place, 'left');
  assert.equal(migrated.panels.info.place, 'left');
  assert.equal(migrated.panels.info.group, migrated.panels.navigator.group);
  assert.equal(migrated.order[migrated.order.indexOf('navigator') + 1], 'info');
});

test('batch 5: layout files round-trip, and older files without the info panel still import', () => {
  const d = builtinWorkspaceLayout('illustration');
  const text = serializeWorkspaceFile('My CSP layout', d, 1);
  const parsed = parseWorkspaceFile(text);
  assert.equal(parsed.name, 'My CSP layout');
  assert.deepEqual(dockOf(parsed.layout, 'left'), dockOf(d, 'left'));
  assert.deepEqual(dockOf(parsed.layout, 'right'), dockOf(d, 'right'));
  const raw = JSON.parse(text);
  delete raw.layout.panels.info;
  raw.layout.order = raw.layout.order.filter((id: string) => id !== 'info');
  raw.layout.panels.navigator.place = 'left';
  const old = sanitizeDockLayout(raw.layout)!;
  assert.equal(old.panels.info.place, 'left');
  assert.equal(old.order[old.order.indexOf('navigator') + 1], 'info');
});

test('batch 5: built-in workspaces arrange their right-dock animation and comic panels', () => {
  const comic = builtinWorkspaceLayout('comic');
  assert.deepEqual(dockOf(comic, 'right').slice(0, 3), ['navigator', 'info', 'subView']);
  const anim = builtinWorkspaceLayout('animation');
  assert.deepEqual(dockOf(anim, 'right').slice(0, 5), ['layers', 'layerProps', 'swatches', 'history', 'onion']);
});

test('batch 5: info panel formatting', () => {
  assert.equal(formatCanvasSize(1200, 900), '1200 × 900 px');
  assert.equal(formatCanvasSize(3508, 2480, 300), '3508 × 2480 px · 29.7 × 21.0 cm · 300 dpi');
  assert.equal(formatCursorPosition(10.4, 20.6, true, 100, 100), 'X 10  Y 21');
  assert.equal(formatCursorPosition(150, 20, true, 100, 100), 'X 150  Y 20 ↗');
  assert.equal(formatCursorPosition(1, 1, false, 100, 100), '—');
  assert.equal(readJsHeapBytes({ memory: { usedJSHeapSize: 1024 } }), 1024);
  assert.equal(readJsHeapBytes({}), null);
});

test('batch 5: the info panel opens with the streak of light and staggered rows', () => {
  const panel = readFileSync(new URL('../src/components/workspace/InfoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /className="atelier-info-panel /);
  assert.match(panel, /atelier-info-row[^"]*" style=\{\{ '--i': i \}/);
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.match(css, /html\[data-motion="on"\] \.atelier-info-panel::before \{ animation: atelierLightSweep/);
  assert.match(css, /html\[data-motion="on"\] \.atelier-info-row \{ animation: atelierRowIn[^}]*var\(--i/);
});

test('batch 5: wiring and four-locale strings', () => {
  const cw = readFileSync(new URL('../src/components/CanvasWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(cw, /id: 'info',[\s\S]{0,200}<InfoPanel/);
  for (const lang of Object.keys(translations)) {
    const t = (translations as Record<string, { dock: { panelNames: Record<string, string> }; layoutPlus: Record<string, string> }>)[lang];
    assert.ok(t.dock.panelNames.info, `${lang} info title`);
    for (const key of ['infoMemory', 'infoGpu', 'infoUndo', 'infoDrawTime', 'infoCanvasSize', 'infoCursor']) assert.ok(t.layoutPlus[key], `${lang}.${key}`);
  }
});
