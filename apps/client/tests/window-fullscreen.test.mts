import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  getWindowFullscreen,
  initWindowFullscreen,
  resetWindowFullscreenForTest,
  setWindowFullscreen,
  subscribeWindowFullscreen,
  toggleWindowFullscreen,
} from '../src/services/windowFullscreen.ts';

function setGlobal(key: 'window' | 'document', value: unknown): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  };
}

function setupDocument(t: TestContext, win: EventTarget) {
  const calls = { request: 0, exit: 0 };
  const doc = Object.assign(new EventTarget(), {
    fullscreenElement: null as object | null,
    documentElement: {
      dataset: {} as Record<string, string>,
      requestFullscreen: async () => {
        calls.request += 1;
        changeFullscreen(true);
      },
    },
    exitFullscreen: async () => {
      calls.exit += 1;
      changeFullscreen(false);
    },
  });

  function changeFullscreen(next: boolean): void {
    doc.fullscreenElement = next ? doc.documentElement : null;
    doc.dispatchEvent(new Event('fullscreenchange'));
  }

  const restoreWindow = setGlobal('window', win);
  const restoreDocument = setGlobal('document', doc);
  resetWindowFullscreenForTest();
  const dispose = initWindowFullscreen();
  t.after(() => {
    dispose();
    resetWindowFullscreenForTest();
    restoreDocument();
    restoreWindow();
  });
  return { doc, calls, changeFullscreen, dispose };
}

type KeyOptions = Partial<Pick<KeyboardEvent, 'repeat' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>>;

function pressKey(win: EventTarget, key: string, options: KeyOptions = {}): Event {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...options });
  win.dispatchEvent(event);
  return event;
}

test('Electron synchronizes the initial state, IPC commands, and native events', async (t) => {
  let nativeFullscreen = true;
  const nativeListeners = new Set<(next: boolean) => void>();
  const win = Object.assign(new EventTarget(), {
    atelierDesktop: {
      getFullscreen: async () => nativeFullscreen,
      setFullscreen: async (next: boolean) => { nativeFullscreen = next; return next; },
      toggleFullscreen: async () => { nativeFullscreen = !nativeFullscreen; return nativeFullscreen; },
      onFullscreenChange: (listener: (next: boolean) => void) => {
        nativeListeners.add(listener);
        return () => nativeListeners.delete(listener);
      },
    },
  });
  const { doc, calls, dispose } = setupDocument(t, win);
  const changes: boolean[] = [];
  subscribeWindowFullscreen(() => changes.push(getWindowFullscreen()));

  await Promise.resolve();
  assert.equal(getWindowFullscreen(), true);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'on');
  // Fallback: if F11 reaches the renderer without main-process interception, it toggles via IPC
  assert.equal(pressKey(win, 'F11').defaultPrevented, true);
  await Promise.resolve();
  assert.equal(getWindowFullscreen(), false);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'off');

  assert.equal(await setWindowFullscreen(true), true);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'on');
  assert.equal(await toggleWindowFullscreen(), false);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'off');
  assert.equal(await setWindowFullscreen(true), true);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'on');

  nativeFullscreen = false;
  nativeListeners.forEach((listener) => listener(nativeFullscreen));
  assert.equal(getWindowFullscreen(), false);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'off');
  assert.deepEqual(changes, [true, false, true, false, true, false]);
  assert.deepEqual(calls, { request: 0, exit: 0 });
  dispose();
  assert.equal(nativeListeners.size, 0);
});

test('Web F11 uses the Fullscreen API and fullscreenchange tracks external changes', async (t) => {
  const win = new EventTarget();
  const { doc, calls, changeFullscreen, dispose } = setupDocument(t, win);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'off');

  assert.equal(pressKey(win, 'F11').defaultPrevented, true);
  await Promise.resolve();
  assert.equal(calls.request, 1);
  assert.equal(getWindowFullscreen(), true);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'on');

  assert.equal(pressKey(win, 'F11').defaultPrevented, true);
  await Promise.resolve();
  assert.equal(calls.exit, 1);
  assert.equal(getWindowFullscreen(), false);

  changeFullscreen(true);
  assert.equal(getWindowFullscreen(), true);
  changeFullscreen(false);
  assert.equal(getWindowFullscreen(), false);
  assert.equal(doc.documentElement.dataset.windowFullscreen, 'off');

  dispose();
  assert.equal(pressKey(win, 'F11').defaultPrevented, false);
  changeFullscreen(true);
  assert.equal(getWindowFullscreen(), false);
  assert.deepEqual(calls, { request: 1, exit: 1 });
});

test('Web ignores modified and repeated F11 and leaves Escape to the browser', (t) => {
  const win = new EventTarget();
  const { calls, changeFullscreen } = setupDocument(t, win);
  changeFullscreen(true);

  for (const options of [{ ctrlKey: true }, { altKey: true }, { shiftKey: true }, { metaKey: true }, { repeat: true }]) {
    assert.equal(pressKey(win, 'F11', options).defaultPrevented, false);
  }
  assert.equal(pressKey(win, 'Escape').defaultPrevented, false);
  assert.equal(getWindowFullscreen(), true);
  assert.deepEqual(calls, { request: 0, exit: 0 });
});
