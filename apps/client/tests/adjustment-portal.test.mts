import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { listenForAdjustmentDialogKeys } from '../src/components/AdjustmentLayerDialog.tsx';

const componentSource = (path: string) => readFileSync(new URL(`../src/components/${path}`, import.meta.url), 'utf8');

function fakeWindow() {
  const capture = new EventTarget();
  const bubble = new EventTarget();
  const blockers: Array<{ closest: () => object | null }> = [];
  const win = {
    document: { querySelectorAll: () => blockers },
    addEventListener(type: string, listener: EventListener, useCapture?: boolean) {
      (useCapture ? capture : bubble).addEventListener(type, listener);
    },
    removeEventListener(type: string, listener: EventListener, useCapture?: boolean) {
      (useCapture ? capture : bubble).removeEventListener(type, listener);
    },
  } as unknown as Window;

  const dispatchKey = (key: string, target?: { closest: (selector: string) => object | null }) => {
    const event = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key });
    if (target) Object.defineProperty(event, 'target', { value: target });
    capture.dispatchEvent(event);
    if (!event.cancelBubble) bubble.dispatchEvent(event);
    return event;
  };

  return { win, blockers, dispatchKey };
}

test('layer-panel adjustment creation and editing float in the source panel window', () => {
  const workspace = componentSource('CanvasWorkspace.tsx');
  assert.match(workspace, /onCreateAdjustmentLayer=\{onCreateLayer \? \(kind\) => createAdjustmentLayer\(kind, dialogPopoutWindow\(\)\) : undefined\}/);
  assert.match(workspace, /onEditAdjustmentLayer=\{\(id\) => openAdjustmentDialog\(id, dialogPopoutWindow\(\)\)\}/);
  assert.match(workspace, /showAdjustmentDialog\(layer, targetWindow\)/);
  assert.match(workspace, /showAdjustmentDialog\(created, targetWindow\)/);
  assert.match(workspace, /targetWindow: targetWindow && !targetWindow.closed \? targetWindow : null/);
  assert.match(workspace, /createAdjustmentLayerRef\.current\(kind\)/);
  assert.match(workspace, /adjustmentInMainWindow = adjustmentEditor\?\.open && !adjustmentEditor\.targetWindow/);
  assert.match(workspace, /filterDocked && \(filterMenuOpen \|\| adjustmentInMainWindow\)/);
  assert.match(workspace, /embedded=\{!adjustmentEditor\.targetWindow && filterDocked\}/);
  assert.match(workspace, /<PanelWindowPortal win=\{adjustmentEditor\.targetWindow\}>\{adjustmentDialog\}<\/PanelWindowPortal>\s*: createPortal\(adjustmentDialog, toolDockHosts\.filters\)/);
});

test('the hosting window captures Escape and Enter before canvas shortcuts', (t) => {
  const main = fakeWindow();
  const panel = fakeWindow();
  const received: string[] = [];
  main.win.addEventListener('keydown', () => received.push('main canvas'));
  panel.win.addEventListener('keydown', () => received.push('panel forwarding'));
  const close = () => received.push('cancel');
  const commit = () => received.push('commit');
  const stopPanel = listenForAdjustmentDialogKeys(panel.win, false, close, commit);
  t.after(stopPanel);
  panel.win.addEventListener('keydown', () => received.push('later capture'), true);

  main.blockers.push({ closest: () => null });
  assert.equal(panel.dispatchKey('Escape').defaultPrevented, true);
  assert.equal(panel.dispatchKey('Enter').defaultPrevented, true);
  assert.deepEqual(received.splice(0), ['cancel', 'commit']);
  main.dispatchKey('Escape');
  assert.deepEqual(received.splice(0), ['main canvas']);

  // A popup text input has closest even when its Element constructor comes from a different realm.
  const textInput = { closest: (selector: string) => selector.includes('input:not(') ? {} : null };
  assert.equal(panel.dispatchKey('Enter', textInput).defaultPrevented, false);
  assert.deepEqual(received.splice(0), []);

  panel.blockers.push({ closest: () => null });
  assert.equal(panel.dispatchKey('Escape').defaultPrevented, false);
  assert.deepEqual(received.splice(0), ['later capture', 'panel forwarding']);
  panel.blockers[0] = { closest: () => ({}) };
  assert.equal(panel.dispatchKey('Escape').defaultPrevented, true);
  assert.deepEqual(received.splice(0), ['cancel']);

  stopPanel();
  main.blockers.length = 0;
  t.after(listenForAdjustmentDialogKeys(main.win, true, close, commit));
  assert.equal(main.dispatchKey('Escape').defaultPrevented, true);
  assert.equal(main.dispatchKey('Enter').defaultPrevented, false);
  panel.dispatchKey('Escape');
  assert.deepEqual(received, ['cancel', 'later capture', 'panel forwarding']);
});

test('fallback uses the main window geometry and restores the edited draft', () => {
  const portal = componentSource('workspace/PanelWindowPortal.tsx');
  const toolWindow = componentSource('workspace/ToolWindow.tsx');
  const dialog = componentSource('AdjustmentLayerDialog.tsx');
  const workspace = componentSource('CanvasWorkspace.tsx');
  assert.match(portal, /win\.addEventListener\('pagehide', leave\)/);
  assert.match(portal, /if \(!win \|\| gone \|\| win\.closed\) return <>\{children\}<\/>/);
  assert.match(toolWindow, /if \(view !== window\) return \{ x: 8, y: POPOUT_HEADER_PX \+ 4,/);
  assert.match(toolWindow, /const previousView = useRef\(view\)/);
  assert.match(toolWindow, /if \(previousView\.current === view\) return;\s*previousView\.current = view;\s*setRect\(clampTo\(loadRect\(id, initial, view\), minW, minH, true, fitViewport, view\)\)/);
  assert.match(workspace, /editedDraft=\{adjustmentEditor\.editedDraft\}/);
  assert.match(workspace, /const doc = editor\.targetWindow && !editor\.targetWindow\.closed \? editor\.targetWindow\.document : document;\s*const focus = doc\.activeElement;/);
  assert.match(dialog, /useState\(\(\) => editedDraft\.current \?\?/);
  assert.match(dialog, /editedDraft\.current = normalized/);
  assert.match(dialog, /const panelWin = usePanelWindow\(\)/);
  assert.match(dialog, /listenForAdjustmentDialogKeys\(panelWin, readOnly,[\s\S]*?\}, \[open, readOnly, panelWin\]\)/);
  assert.match(dialog, /e\.currentTarget\.ownerDocument\.activeElement === e\.currentTarget/);
});
