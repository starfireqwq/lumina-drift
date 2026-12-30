import assert from 'node:assert/strict';
import test from 'node:test';

const bus = new EventTarget();
(globalThis as Record<string, unknown>).window = bus;
const { penTwist, subscribeNativeStylusBarrel } = await import('../src/engine/input/androidNativeBridge');
const { findExpressKeyBinding, getExpressKeySettings, rememberPenButton, resetExpressKeyBindings, signalFromStylusAction, updateExpressKeyAction } = await import('../src/engine/input/tabletExpressKeys');

const labels = { primary: 'A', secondary: 'B', tertiary: 'C', tail: 'D', spotlight: 'E', doubleTap: 'twice' };

test('pen buttons become bindable keys, listed with their usual action on first press', () => {
  resetExpressKeyBindings();
  const up = signalFromStylusAction({ button: 'primary', phase: 'up', keyCode: 308 }, labels)!;
  assert.deepEqual([up.id, up.phase], ['pen:primary', 'up']);
  const twice = signalFromStylusAction({ button: 'primary', phase: 'double_tap', keyCode: 308 }, labels)!;
  assert.deepEqual([twice.id, twice.label], ['pen:primary:double', 'A · twice']);
  rememberPenButton(twice);
  assert.equal(findExpressKeyBinding(getExpressKeySettings(), twice.id)?.actionId, 'tool_eraser');
  updateExpressKeyAction(twice.id, 'action_undo');
  rememberPenButton(twice);
  assert.equal(findExpressKeyBinding(getExpressKeySettings(), twice.id)?.actionId, 'action_undo');
  const once = signalFromStylusAction({ button: 'primary', phase: 'down', keyCode: 308 }, labels)!;
  rememberPenButton(once);
  assert.equal(findExpressKeyBinding(getExpressKeySettings(), once.id), undefined, 'a single press waits for a choice');
  assert.equal(getExpressKeySettings().bindings.length, 2);
});

test('barrel rotation from the app reaches pen strokes only', () => {
  const stop = subscribeNativeStylusBarrel(() => {});
  bus.dispatchEvent(new CustomEvent('lumina-stylus-barrel', { detail: { twistDeg: 75, tiltRad: 0, orientationRad: 0 } }));
  assert.equal(penTwist({ twist: 0, pointerType: 'pen' }), 75);
  assert.equal(penTwist({ twist: 30, pointerType: 'pen' }), 30);
  assert.equal(penTwist({ twist: 0, pointerType: 'mouse' }), 0);
  stop();
});
