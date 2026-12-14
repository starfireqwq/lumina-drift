import test from 'node:test';
import assert from 'node:assert/strict';
import { applyColorOutline } from '../src/engine/colorOutline';
import {
  getPressureTouchAsStylus,
  setPressureTouchAsStylus,
} from '../src/engine/inputPreferences';
import {
  findExpressKeyBinding,
  resetExpressKeyBindings,
  saveExpressKeySettings,
  signalFromKeyboardEvent,
  signalFromWheelEvent,
  updateExpressKeyAction,
  upsertExpressKeyBinding,
} from '../src/engine/input/tabletExpressKeys';
import { isPressureTouchAsStylus, startTabletStroke } from '../src/engine/tabletInput';

function makePointer(overrides: Partial<PointerEvent> = {}): PointerEvent {
  return {
    clientX: 100,
    clientY: 100,
    timeStamp: 10,
    pointerType: 'touch',
    pointerId: 1,
    pressure: 0.35,
    button: 0,
    buttons: 1,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    width: 1,
    height: 1,
    isTrusted: false,
    ...overrides,
  } as unknown as PointerEvent;
}

test('pressureTouchAsStylus turns pressure-sensitive touch into real pen pressure', () => {
  const prev = getPressureTouchAsStylus();
  try {
    setPressureTouchAsStylus(false);
    const offEvent = makePointer({ pointerType: 'touch', pressure: 0.25 });
    const offStroke = startTabletStroke(offEvent, false);
    assert.equal(offStroke.isPen, false);
    assert.equal(offStroke.pressure(offEvent).normalized, 1);
    assert.equal(isPressureTouchAsStylus(offEvent), false);
    offStroke.finish();

    setPressureTouchAsStylus(true);
    const onEvent = makePointer({ pointerType: 'touch', pressure: 0.25 });
    const onStroke = startTabletStroke(onEvent, false);
    assert.equal(onStroke.isPen, true);
    assert.equal(onStroke.pressure(onEvent).normalized, 0.25);
    assert.equal(onStroke.pressure(makePointer({ pointerType: 'touch', pressure: 0.8 })).normalized, 0.8);
    assert.ok(onStroke.curve, 'stylus pressure curve applies when converted');
    assert.equal(isPressureTouchAsStylus(onEvent), true);
    onStroke.finish();
  } finally {
    setPressureTouchAsStylus(prev);
  }
});

test('applyColorOutline: no stray outline dots on unrelated anti-aliased dark contour over pale skin', () => {
  const W = 40;
  const H = 20;
  const px = new Uint8Array(W * H * 4);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    const i = (y * W + x) * 4;
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  };
  // Opaque pale skin background across the whole window
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) put(x, y, 235, 212, 215, 255);
  }
  // Unrelated dark-brown contour on the right with anti-aliased seam pixels (which previously matched ±40)
  for (let y = 2; y < H - 2; y++) {
    put(34, y, 55, 42, 42, 255);
    put(33, y, 199, 178, 180, 255); // 20% dark brown + 80% pale skin
  }
  // Pink stroke block on the left
  for (let y = 5; y <= 14; y++) {
    for (let x = 5; x <= 14; x++) put(x, y, 228, 165, 190, 255);
  }

  assert.ok(applyColorOutline(px, W, H, '#e4a5be', { enabled: true, width: 4, color: '#be3232' }));
  // Right contour area must remain untouched (no red dots!)
  const seamIdx = (10 * W + 32) * 4;
  assert.deepEqual(Array.from(px.slice(seamIdx, seamIdx + 4)), [235, 212, 215, 255]);
  const aaIdx = (10 * W + 33) * 4;
  assert.deepEqual(Array.from(px.slice(aaIdx, aaIdx + 4)), [199, 178, 180, 255]);
  // Pink block gets its clean red outline
  const ringIdx = (10 * W + 16) * 4;
  assert.deepEqual(Array.from(px.slice(ringIdx, ringIdx + 4)), [190, 50, 50, 255]);
});

test('applyColorOutline with seedCoverage: zero pale seam gap on opaque background and disconnected same-color untouched', () => {
  const W = 40;
  const H = 20;
  const px = new Uint8Array(W * H * 4);
  const seed = new Uint8Array(W * H);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    const i = (y * W + x) * 4;
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  };
  // Opaque white background
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) put(x, y, 255, 255, 255, 255);
  }
  // Disconnected same-color pink island on the far right (not part of this lasso)
  for (let y = 6; y <= 12; y++) {
    for (let x = 30; x <= 35; x++) put(x, y, 228, 165, 190, 255);
  }
  // Newly filled pink lasso on the left (interior + 1px anti-aliased edge blended with white)
  for (let y = 6; y <= 13; y++) {
    for (let x = 6; x <= 13; x++) {
      put(x, y, 228, 165, 190, 255);
      seed[y * W + x] = 255;
    }
  }
  // 50% anti-aliased right rim blended with white background
  for (let y = 6; y <= 13; y++) {
    const m = 0.5;
    put(14, y, Math.round(228 * m + 255 * (1 - m)), Math.round(165 * m + 255 * (1 - m)), Math.round(190 * m + 255 * (1 - m)), 255);
    seed[y * W + 14] = 128;
  }

  assert.ok(applyColorOutline(px, W, H, '#e4a5be', { enabled: true, width: 3, color: '#be3232' }, seed));
  // AA rim at x=14 must blend pink directly into red outline (no white gap!)
  const rimIdx = (10 * W + 14) * 4;
  const rimR = px[rimIdx];
  const rimG = px[rimIdx + 1];
  const rimB = px[rimIdx + 2];
  assert.ok(rimG < 130, `expected green channel blended pink->red without white halo, got ${rimG}`);
  assert.ok(rimR > 195 && rimR < 220, `expected red channel between outline (190) and pink (228), got ${rimR}`);
  assert.ok(rimB < 140, `expected blue channel between outline (50) and pink (190), got ${rimB}`);
  // Disconnected same-color island at x=30..35 must NOT get an outline
  const islandOutsideIdx = (10 * W + 29) * 4;
  assert.deepEqual(Array.from(px.slice(islandOutsideIdx, islandOutsideIdx + 4)), [255, 255, 255, 255]);
});

test('tabletExpressKeys captures keyboard/dial signals and resolves mapped shortcut actions', () => {
  resetExpressKeyBindings();
  saveExpressKeySettings({ enabled: true });

  // Standalone modifier keys are ignored so Ctrl+Z captures as one combined key.
  assert.equal(signalFromKeyboardEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false }), null);

  const keySig = signalFromKeyboardEvent({ key: 'z', code: 'KeyZ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false });
  assert.ok(keySig);
  assert.equal(keySig!.id, 'web:Ctrl+KeyZ');
  assert.equal(keySig!.label, 'Ctrl+Z');

  const dialSig = signalFromWheelEvent({ deltaX: 0, deltaY: 120 });
  assert.ok(dialSig);
  assert.equal(dialSig!.id, 'dial:vscroll:+');
  assert.equal(dialSig!.kind, 'dial');

  upsertExpressKeyBinding({ id: 'hw:k54:s44:m1', label: 'Ctrl+Z', kind: 'key', actionId: '', deviceName: 'Huion Kamvas 16' });
  const afterAssign = updateExpressKeyAction('hw:k54:s44:m1', 'action_undo');
  assert.equal(findExpressKeyBinding(afterAssign, 'hw:k54:s44:m1')?.actionId, 'action_undo');

  const disabled = saveExpressKeySettings({ enabled: false });
  assert.equal(findExpressKeyBinding(disabled, 'hw:k54:s44:m1'), undefined);

  resetExpressKeyBindings();
});

test('Android pen contact stays alive on pointermove with buttons=0 while pressure > 0', () => {
  const prevMobile = (globalThis as { atelierMobile?: unknown }).atelierMobile;
  (globalThis as { atelierMobile?: unknown }).atelierMobile = { isAndroid: true };
  try {
    const down = makePointer({ pointerType: 'pen', buttons: 1, pressure: 0.3 });
    const stroke = startTabletStroke(down, false);
    assert.equal(stroke.isContact(makePointer({ pointerType: 'pen', buttons: 0, pressure: 0.45 })), true);
    assert.equal(stroke.isContact(makePointer({ pointerType: 'pen', buttons: 0, pressure: 0 })), false);
    stroke.finish();
  } finally {
    if (prevMobile === undefined) delete (globalThis as { atelierMobile?: unknown }).atelierMobile;
    else (globalThis as { atelierMobile?: unknown }).atelierMobile = prevMobile;
  }
});
