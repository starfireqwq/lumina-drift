import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { afterEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { listenForAtelierModalEscape } from '../src/components/AtelierModal.tsx';
import {
  atelierAlert,
  atelierConfirm,
  getActiveAtelierDialog,
  resetAtelierDialogsForTest,
  resolveActiveAtelierDialog,
  subscribeAtelierDialog,
} from '../src/components/atelierDialogStore.ts';

afterEach(resetAtelierDialogsForTest);

test('confirms, cancels, and dismisses alerts without a mounted host', async () => {
  const confirmed = atelierConfirm('confirm me', { title: 'Title', confirmLabel: 'Yes', cancelLabel: 'No', tone: 'danger' });
  const request = getActiveAtelierDialog();
  assert.equal(request?.kind, 'confirm');
  assert.equal(request?.message, 'confirm me');
  assert.equal(request?.title, 'Title');
  assert.equal(request?.confirmLabel, 'Yes');
  assert.equal(request?.cancelLabel, 'No');
  assert.equal(request?.tone, 'danger');
  assert.equal(request?.targetWindow, null);
  resolveActiveAtelierDialog(true);
  assert.equal(await confirmed, true);

  const cancelled = atelierConfirm('cancel me');
  resolveActiveAtelierDialog(false);
  assert.equal(await cancelled, false);

  const dismissed = atelierAlert('one\ntwo');
  assert.equal(getActiveAtelierDialog()?.kind, 'alert');
  assert.equal(getActiveAtelierDialog()?.message, 'one\ntwo');
  assert.equal(getActiveAtelierDialog()?.tone, 'default');
  resolveActiveAtelierDialog(true);
  assert.equal(await dismissed, undefined);
  assert.equal(getActiveAtelierDialog(), null);
});

test('shows FIFO requests and announces each change of the active request', async () => {
  const shown: Array<string | undefined> = [];
  const unsubscribe = subscribeAtelierDialog(() => shown.push(getActiveAtelierDialog()?.message));
  try {
    const first = atelierConfirm('first');
    const firstRequest = getActiveAtelierDialog();
    const middle = atelierAlert('middle');
    const last = atelierConfirm('last');
    assert.equal(getActiveAtelierDialog(), firstRequest);

    resolveActiveAtelierDialog(false);
    assert.equal(getActiveAtelierDialog()?.message, 'middle');
    resolveActiveAtelierDialog(false);
    assert.equal(getActiveAtelierDialog()?.message, 'last');
    resolveActiveAtelierDialog(true);
    assert.deepEqual(await Promise.all([first, middle, last]), [false, undefined, true]);
    assert.deepEqual(shown, ['first', 'middle', 'last', undefined]);
  } finally {
    unsubscribe();
  }
});

test('uses an open explicit panel and falls back to the main window for closed panels', async (t) => {
  const main = { closed: false } as Window & typeof globalThis;
  const panel = { closed: false } as Window & typeof globalThis;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: main, configurable: true });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const inPanel = atelierConfirm('panel confirmation', { targetWindow: panel });
  assert.equal(getActiveAtelierDialog()?.targetWindow, panel);
  resolveActiveAtelierDialog(false);
  await inPanel;

  const closedPanel = { closed: true } as Window & typeof globalThis;
  for (const targetWindow of [closedPanel, main, null]) {
    const inMain = atelierAlert('main window alert', { targetWindow });
    assert.equal(getActiveAtelierDialog()?.targetWindow, null);
    resolveActiveAtelierDialog(true);
    await inMain;
  }
});

test('only the hosted dialog handles Escape in capture, before canvas listeners', () => {
  const captured = new EventTarget();
  const bubbled = new EventTarget();
  let hosted = true;
  const win = {
    document: { querySelector: (selector: string) => hosted && selector === '[data-atelier-dialog]' ? {} : null },
    addEventListener(type: string, listener: EventListener, capture: boolean) {
      (capture ? captured : bubbled).addEventListener(type, listener);
    },
    removeEventListener(type: string, listener: EventListener, capture: boolean) {
      (capture ? captured : bubbled).removeEventListener(type, listener);
    },
  } as unknown as Window;
  const received: string[] = [];
  const dispatchKey = (key: string) => {
    const event = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key });
    captured.dispatchEvent(event);
    if (!event.cancelBubble) bubbled.dispatchEvent(event);
    return event;
  };

  win.addEventListener('keydown', () => received.push('canvas'));
  const stopListeningParent = listenForAtelierModalEscape(win, () => received.push('parent'));
  const stopListeningHosted = listenForAtelierModalEscape(win, () => received.push('hosted'), true);
  win.addEventListener('keydown', () => received.push('later capture'), true);
  try {
    assert.equal(dispatchKey('Escape').defaultPrevented, true);
    assert.deepEqual(received.splice(0), ['hosted']);
    assert.equal(dispatchKey('Enter').defaultPrevented, false);
    assert.deepEqual(received.splice(0), ['later capture', 'canvas']);
  } finally {
    stopListeningHosted();
  }
  hosted = false;
  try {
    assert.equal(dispatchKey('Escape').defaultPrevented, true);
    assert.deepEqual(received.splice(0), ['parent']);
  } finally {
    stopListeningParent();
  }
  dispatchKey('Escape');
  assert.deepEqual(received, ['later capture', 'canvas']);
});

test('client source and Android bridge contain zero native confirm or alert calls', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && /\.tsx?$/.test(file.name))
    .map((file) => join(file.parentPath, file.name));
  paths.push(fileURLToPath(new URL('../android/android-bridge.js', import.meta.url)));
  const remaining: string[] = [];
  for (const path of paths) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee) ? callee
          : ts.isPropertyAccessExpression(callee) ? callee.name
          : ts.isElementAccessExpression(callee) ? callee.argumentExpression : undefined;
        if (name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && /^(confirm|alert)$/.test(name.text)) {
          const { line } = source.getLineAndCharacterOfPosition(name.getStart(source));
          remaining.push(`${path}:${line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(remaining, []);
});
