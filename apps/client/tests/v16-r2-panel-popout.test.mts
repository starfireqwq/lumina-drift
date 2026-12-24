import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  POPOUT_PANELS,
  POPOUT_HEADER_PX,
  canPopOutPanel,
  isOutsideViewport,
  panelIdFromPopoutName,
  popoutBoundsFor,
  popoutFeatures,
  popoutWindowName,
  screenToClient,
  shouldForwardPopoutKey,
} from '../src/components/workspace/panelPopout.ts';
import { translations } from '../src/locales/all.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('pop-out: the navigator, reference (sub view), layers and other view panels can leave the app', () => {
  for (const id of ['navigator', 'subView', 'mirrorView', 'info', 'color', 'swatches', 'colorHistory', 'valuePicker', 'history', 'layers', 'layerProps', 'reference3d', 'materials'] as const) assert.ok(canPopOutPanel(id), id);
  assert.equal(canPopOutPanel('filters'), false);
  assert.equal(panelIdFromPopoutName(popoutWindowName('subView')), 'subView');
  assert.equal(panelIdFromPopoutName('atelier-panel-filters'), null, 'only pop-out panels map back');
  assert.equal(panelIdFromPopoutName('other'), null);
  assert.equal(POPOUT_PANELS.length, 13);
});

test('pop-out: the window opens under the pointer, keeps its last size and stays on the screen', () => {
  const screen = { left: 0, top: 0, width: 1920, height: 1040 };
  const at = popoutBoundsFor({ w: 280, h: 320 }, { screenX: 1500, screenY: 400 }, screen);
  assert.deepEqual(at, { x: 1420, y: 400 - POPOUT_HEADER_PX / 2, w: 280, h: 320 + POPOUT_HEADER_PX });
  const edge = popoutBoundsFor({ w: 280, h: 320 }, { screenX: 1915, screenY: 1030 }, screen);
  assert.equal(edge.x + edge.w, 1920, 'kept inside on the right');
  assert.equal(edge.y + edge.h, 1040, 'kept inside at the bottom');
  const saved = popoutBoundsFor({ w: 280, h: 320 }, null, screen, { x: 2000, y: 100, w: 500, h: 600 });
  assert.deepEqual([saved.w, saved.h], [500, 600], 'remembers its size');
  assert.equal(saved.x, 1420, 'clamped back onto this screen');
  const second = popoutBoundsFor({ w: 280, h: 320 }, null, { left: 1920, top: 0, width: 1280, height: 1000 }, { x: 2100, y: 80, w: 400, h: 500 });
  assert.deepEqual([second.x, second.y], [2100, 80], 'a second monitor to the right works');
  const tiny = popoutBoundsFor({ w: 50, h: 20 }, null, screen);
  assert.ok(tiny.w >= 200 && tiny.h >= 140, 'minimum size');
  assert.equal(popoutFeatures({ x: 1, y: 2, w: 3, h: 4 }), 'popup=yes,width=3,height=4,left=1,top=2');
});

test('pop-out: dragging past the edge of the page, and screen to page coordinates', () => {
  assert.equal(isOutsideViewport(-1, 10, 800, 600), true);
  assert.equal(isOutsideViewport(801, 10, 800, 600), true);
  assert.equal(isOutsideViewport(400, 300, 800, 600), false);
  assert.equal(isOutsideViewport(0, 600, 800, 600), false, 'the edge itself is still inside');
  const win = { screenX: 100, screenY: 50, outerWidth: 816, innerWidth: 800, outerHeight: 639, innerHeight: 600 };
  assert.deepEqual(screenToClient(208, 189, win), { x: 100, y: 108 }, 'border 8, title bar 31');
});

test('pop-out: keys go on to the app unless typing in a field', () => {
  const el = (sel: Record<string, unknown>) => ({ closest: (q: string) => (q === 'input' ? sel.input ?? null : sel.text ?? null) });
  assert.equal(shouldForwardPopoutKey(null), true);
  assert.equal(shouldForwardPopoutKey({} as EventTarget), true, 'the window itself');
  assert.equal(shouldForwardPopoutKey(el({}) as unknown as EventTarget), true);
  assert.equal(shouldForwardPopoutKey(el({ text: {} }) as unknown as EventTarget), false, 'textarea / contenteditable');
  assert.equal(shouldForwardPopoutKey(el({ input: { type: 'text' } }) as unknown as EventTarget), false);
  assert.equal(shouldForwardPopoutKey(el({ input: { type: 'range' } }) as unknown as EventTarget), true, 'sliders keep shortcuts');
});

test('pop-out: dock wiring, panel windows measure themselves', () => {
  const dock = read('../src/components/workspace/DockSystem.tsx');
  assert.match(dock, /\| \{ kind: 'window'; id: PanelId \}/);
  assert.match(dock, /isOutsideViewport\(x, y, window\.innerWidth, window\.innerHeight\)/);
  assert.match(dock, /applyDrop\(source, target, \{ screenX: ev\.screenX, screenY: ev\.screenY \}\)/);
  assert.match(dock, /!isPanelPoppedOut\(p\.id\)/);
  assert.match(dock, /data-panel-popout-open=\{id\}/);
  assert.match(dock, /createPortal\(<PopoutFrame def=\{def\} win=\{p\.win\} \/>, p\.container, p\.id\)/);
  assert.match(dock, /onPopoutMoved/);
  assert.match(read('../src/components/CanvasWorkspace.tsx'), /popoutPanels=\{chrome\.showPopoutPanels \? panelDefs : \[\]\}/);
  assert.match(read('../src/components/workspace/workspaceModeStore.ts'), /showPopoutPanels: !isTouchCanvasMode,/);
  for (const file of ['NavigatorPanel', 'SubViewPanel', 'CanvasMirrorViewPanel']) {
    assert.match(read(`../src/components/${file}.tsx`), /ownerWindowOf\(/, file);
  }
  const css = read('../src/index.css');
  assert.match(css, /html\[data-motion="on"\] \.atelier-popout::before \{ animation: atelierLightSweep/);
});

test('pop-out: Electron allows only panel windows and reports where they were dropped', () => {
  const main = read('../electron/main.ts');
  assert.match(main, /url === 'about:blank' && \/\^atelier-panel-\[A-Za-z0-9\]\+\$\/\.test\(frameName\)/);
  assert.equal(/^atelier-panel-[A-Za-z0-9]+$/.test('atelier-panel-reference3d'), true, 'reference3d panel name must be allowed');
  assert.match(main, /parent: mainWindow/);
  assert.match(main, /child\.on\('moved'[\s\S]{0,200}atelier:popout-moved/);
  assert.match(main, /return \{ action: 'deny' \};/, 'everything else is still denied');
  assert.match(read('../electron/preload.ts'), /onPopoutMoved:[\s\S]{0,300}'atelier:popout-moved'/);
});

test('pop-out: four-locale strings', () => {
  for (const [lang, t] of Object.entries(translations)) {
    for (const key of ['popOut', 'dockBack', 'dropPopOut', 'popoutDragHint', 'popoutBlocked'] as const) {
      assert.ok((t.layoutPlus as Record<string, string>)[key], `${lang}.${key}`);
    }
  }
});
