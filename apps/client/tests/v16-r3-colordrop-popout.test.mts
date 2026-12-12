import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

const { normalizeColorDropSettings, pickColorDropReference, updateColorDropSettings, getColorDropSettings, COLOR_DROP_SETTINGS_KEY, DEFAULT_COLOR_DROP_SETTINGS } =
  await import('../src/components/workspace/colorDropSettings.ts');
const { startJelly, stepJelly, jellyAxes, jellyAtRest, JELLY_MAX_STRETCH } = await import('../src/components/workspace/jellyDrop.ts');
const { ColorDropController } = await import('../src/components/workspace/ColorDropController.ts');
const { restorablePopouts, forgetRestorablePopouts, OPEN_KEY } = await import('../src/components/workspace/panelPopout.ts');
const { translations } = await import('../src/locales/all.ts');

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('ColorDrop settings: defaults, clamping and saving', () => {
  assert.deepEqual(normalizeColorDropSettings(null), DEFAULT_COLOR_DROP_SETTINGS);
  assert.deepEqual(normalizeColorDropSettings({ gapClosing: 99, reference: 'x', jelly: 'no', spread: false }),
    { gapClosing: 12, expand: 2, reference: 'auto', jelly: true, spread: false });
  assert.equal(normalizeColorDropSettings({ gapClosing: -3 }).gapClosing, 0);
  assert.equal(normalizeColorDropSettings({ expand: 40 }).expand, 10);
  assert.equal(normalizeColorDropSettings({ expand: -1 }).expand, 0);
  updateColorDropSettings({ gapClosing: 7, reference: 'all' });
  assert.deepEqual(JSON.parse(store.get(COLOR_DROP_SETTINGS_KEY)!), { gapClosing: 7, expand: 2, reference: 'all', jelly: true, spread: true });
  assert.equal(getColorDropSettings().gapClosing, 7);
});

test('ColorDrop reference: the marked reference layer, else a line-art layer by name, else every layer', () => {
  const layers = [
    { id: 'bg', name: 'Paper', isVisible: true },
    { id: 'col', name: '上色', isVisible: true },
    { id: 'ink', name: '線稿 1', isVisible: true },
    { id: 'g', name: 'Group', isVisible: true, layerType: 'group' },
  ];
  assert.equal(pickColorDropReference(layers, 'bg', 'col'), 'bg', 'marked reference wins');
  assert.equal(pickColorDropReference(layers, null, 'col'), 'ink', 'line art found by name');
  assert.equal(pickColorDropReference(layers, 'col', 'col'), 'ink', 'the filled layer is never its own reference');
  assert.equal(pickColorDropReference(layers, 'gone', 'col'), 'ink');
  assert.equal(pickColorDropReference([{ id: 'a', name: 'Lineart', isVisible: false }], null, 'b'), null, 'hidden line art is skipped');
  for (const name of ['Line Art', 'lineart', 'Inks', '线稿', '線画', 'ペン入れ']) {
    assert.equal(pickColorDropReference([{ id: 'a', name, isVisible: true }], null, 'b'), 'a', name);
  }
  assert.equal(pickColorDropReference([{ id: 'a', name: 'Outline glow', isVisible: true }, { id: 'b2', name: 'Skyline', isVisible: true }], null, 'b'), null);
});

test('jelly drop: pops up past full size, stretches along the drag with speed, settles round', () => {
  let s = startJelly();
  let peak = 0;
  for (let i = 0; i < 40; i++) { s = stepJelly(s, { dx: 0, dy: 0 }, 1 / 60); peak = Math.max(peak, s.scale); }
  assert.ok(peak > 1.02, `overshoots like jelly (${peak.toFixed(3)})`);
  for (let i = 0; i < 120; i++) s = stepJelly(s, { dx: 0, dy: 0 }, 1 / 60);
  assert.ok(jellyAtRest(s), 'settles');
  // fast drag to the right-down at 45°
  for (let i = 0; i < 20; i++) s = stepJelly(s, { dx: 20, dy: 20 }, 1 / 60);
  const fast = jellyAxes(s);
  assert.ok(fast.along > 1.25 && fast.across < 0.85, `stretched along, narrowed across (${fast.along.toFixed(2)} / ${fast.across.toFixed(2)})`);
  assert.ok(Math.abs(s.angle - Math.PI / 4) < 0.1, `points along the drag (${s.angle.toFixed(2)})`);
  assert.ok(s.stretch <= JELLY_MAX_STRETCH + 0.2);
  let slow = stepJelly(s, { dx: 1, dy: 1 }, 1 / 60);
  for (let i = 0; i < 20; i++) slow = stepJelly(slow, { dx: 1, dy: 1 }, 1 / 60);
  assert.ok(slow.stretch < s.stretch, 'slower drag, rounder drop');
  // turning back the other way keeps the ellipse axis (no half-turn spin)
  let back = s;
  for (let i = 0; i < 20; i++) back = stepJelly(back, { dx: -20, dy: -20 }, 1 / 60);
  assert.ok(Math.abs(Math.abs(back.angle) - Math.PI / 4) < 0.15 || Math.abs(Math.abs(back.angle) - 3 * Math.PI / 4) < 0.15);
});

test('ColorDrop controller: pending fills show a ripple until the area is known', () => {
  const c = new ColorDropController({ isOverCanvas: () => true, preview() {}, clearPreview() {}, commit() {} });
  let calls = 0;
  c.subscribe(() => { calls++; });
  const done = c.beginFill(10, 20, '#ff0000');
  assert.deepEqual(c.getPendingFills().map((f) => [f.x, f.y, f.color]), [[10, 20, '#ff0000']]);
  done();
  done();
  assert.equal(c.getPendingFills().length, 0);
  assert.equal(calls, 2, 'one change in, one out');
});

test('pop-out restore: the list of windows to bring back', () => {
  store.set(OPEN_KEY, JSON.stringify(['layers', 'navigator', 'filters', 7]));
  assert.deepEqual(restorablePopouts(), ['layers', 'navigator'], 'only panels that can pop out');
  forgetRestorablePopouts(['navigator']);
  assert.deepEqual(JSON.parse(store.get(OPEN_KEY)!), ['layers']);
  forgetRestorablePopouts(['layers']);
  assert.equal(store.has(OPEN_KEY), false);
  const src = read('../src/components/workspace/panelPopout.ts');
  assert.match(src, /if \(!appUnloading\) forgetOpen\(id\)/, 'closing with the app keeps them on the list');
  assert.match(src, /rememberOpen\(id\)/);
  const dock = read('../src/components/workspace/DockSystem.tsx');
  assert.match(dock, /popOutPanel\(id, null, \{ quiet: true \}\)/, 'reopened at their saved place');
  assert.match(dock, /data-testid="popout-restore"/, 'a card when the browser wants a click');
  assert.match(dock, /<PanelWindowContext\.Provider value=\{win as Window & typeof globalThis\}>/);
});

test('layers panel in its own window: menus, drags and hit tests use that window', () => {
  const src = read('../src/components/LayerPanel.tsx');
  assert.match(src, /const panelWin = usePanelWindow\(\);/);
  assert.doesNotMatch(src, /document\.(elementFromPoint|body|addEventListener)/);
  assert.doesNotMatch(src, /window\.(addEventListener|removeEventListener)\('pointer/);
  assert.match(src, /window\.addEventListener\('atelier:rename-layer'/, 'app events still come from the app window');
});

test('ColorDrop from a panel window, gap fill wiring, spread and settings', () => {
  const drop = read('../src/components/workspace/ColorDropController.ts');
  assert.match(drop, /const toApp = \(e: PointerEvent\) => \(fromPanelWindow \? screenToClient\(e\.screenX, e\.screenY\)/);
  assert.match(drop, /const win = fromPanelWindow \? sourceView! : window;/);
  const ws = read('../src/components/CanvasWorkspace.tsx');
  assert.match(ws, /f\.referenceLayerIds\.filter\(\(id\) => id !== layerId/);
  assert.match(ws, /pickColorDropReference\(layersRef\.current, null, layerId\)/);
  assert.match(ws, /colorDrop\.beginFill\(x, y, color\)/);
  const fill = read('../src/components/workspace/tools/useFillTools.ts');
  assert.match(fill, /spreadHandle = startFillSpread\(/);
  // Pixi swaps options.target for its internal render target before postrender, so the screen pass is
  // remembered from prerender; otherwise the spread never holds and a timeout removes it before the fill lands.
  assert.match(fill, /screenPasses\.push\(screen\)/);
  assert.match(fill, /postrender: \(\) => \{\s+if \(!\(screenPasses\.pop\(\) \?\? false\)\)/);
  assert.match(fill, /const result = await fillBody\(\);\s*if \(spreadHandle && result\) \{\s*spreadHandle\.bindCommittedVersion\(activeItem\.version\);\s*spreadHandle = null;\s*\}\s*return result;[\s\S]*?spreadHandle\?\.cleanup\(\);/,
    'the fill result reaches the Undo commit; the spread hands off to the written pixels itself and is cleaned up if the fill fails');
  assert.match(fill, /parent\.addChildAt\(spread, parent\.getChildIndex\(layerDisplay\) \+ 1\)/);
  assert.match(fill, /sprite\.mask = reveal;/, 'the spread is clipped to the fill area');
  assert.match(fill, /glow\.mask = ring;/);
  assert.match(fill, /gap: extra\.gap/);
  assert.match(read('../src/components/SettingsModal.tsx'), /<ColorDropSettingsSection \/>/);
  const css = read('../src/index.css');
  assert.match(css, /html\[data-motion="on"\] \.atelier-colordrop-ripple \{ animation: atelierDropRipple/);
});

test('round 3: four-locale strings', () => {
  const cd = ['settingsTitle', 'settingsDesc', 'gapClosing', 'gapClosingDesc', 'expand', 'expandDesc', 'reference', 'referenceAuto', 'referenceAll', 'referenceBucket', 'jelly', 'jellyDesc', 'spread', 'spreadDesc', 'resetDefaults'];
  for (const [lang, t] of Object.entries(translations)) {
    for (const key of cd) assert.ok((t.colorDrop as Record<string, string>)[key], `${lang}.colorDrop.${key}`);
    for (const key of ['popoutRestore', 'popoutRestoreHint']) assert.ok((t.layoutPlus as Record<string, string>)[key], `${lang}.layoutPlus.${key}`);
  }
});
