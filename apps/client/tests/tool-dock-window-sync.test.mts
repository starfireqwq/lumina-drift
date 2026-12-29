import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveToolDockSync } from '../src/components/workspace/toolDockVisibilitySync.ts';

function resolve(prevDockVisible: boolean, prevOpen: boolean, dockVisible: boolean, open: boolean, initialized = true) {
  return resolveToolDockSync({ initialized, prevDockVisible, prevOpen, dockVisible, open });
}

test('mount preserves either source of an open window', () => {
  assert.deepEqual(resolve(false, false, false, false, false), { kind: 'none' });
  assert.deepEqual(resolve(false, false, true, true, false), { kind: 'none' });
  assert.deepEqual(resolve(false, false, true, false, false), { kind: 'set-open', open: true });
  assert.deepEqual(resolve(false, false, false, true, false), { kind: 'set-dock', visible: true });
});

test('checking and unchecking the menu controls the window', () => {
  assert.deepEqual(resolve(false, false, true, false), { kind: 'set-open', open: true });
  assert.deepEqual(resolve(true, true, false, true), { kind: 'set-open', open: false });
});

test('toolbar and close button update the checkmark', () => {
  assert.deepEqual(resolve(false, false, false, true), { kind: 'set-dock', visible: true });
  assert.deepEqual(resolve(true, true, true, false), { kind: 'set-dock', visible: false });
});

test('dock wins conflicting changes and unchanged mismatches do not trigger writes', () => {
  assert.deepEqual(resolve(false, true, true, false), { kind: 'set-open', open: true });
  assert.deepEqual(resolve(true, false, false, true), { kind: 'set-open', open: false });
  assert.deepEqual(resolve(true, false, true, false), { kind: 'none' });
  assert.deepEqual(resolve(false, true, false, true), { kind: 'none' });
});

test('alternating menu and window changes settle in at most one write', () => {
  let dock = false;
  let open = false;
  for (const [source, value] of [
    ['menu', true], ['window', false], ['menu', true], ['window', true], ['menu', false],
    ['window', true], ['menu', false],
  ] as const) {
    const prevDock = dock;
    const prevOpen = open;
    if (source === 'menu') dock = value;
    else open = value;
    const action = resolve(prevDock, prevOpen, dock, open);
    const beforeWrite = { dock, open };
    if (action.kind === 'set-open') open = action.open;
    if (action.kind === 'set-dock') dock = action.visible;
    assert.deepEqual({ dock, open }, { dock: value, open: value });
    assert.deepEqual(resolve(beforeWrite.dock, beforeWrite.open, dock, open), { kind: 'none' });
  }
});
