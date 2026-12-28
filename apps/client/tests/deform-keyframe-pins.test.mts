import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { computeDeleteButtonPos, shouldHandleOverlayDoubleClick } from '../src/components/DeformKeyframeOverlay.tsx';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';

const overlaySource = readFileSync(new URL('../src/components/DeformKeyframeOverlay.tsx', import.meta.url), 'utf8');

test('double-click listens through the canvas while touch placement has its own backdrop', () => {
  assert.doesNotMatch(overlaySource, /onDoubleClick\s*=/);
  assert.match(overlaySource, /window\.addEventListener\('dblclick',/);
  assert.match(overlaySource, /data-testid="deform-add-pin-backdrop"/);
  assert.match(overlaySource, /data-testid="deform-pin-delete-btn"/);
});

class Hit extends EventTarget {
  constructor(private readonly selector?: string) {
    super();
  }

  matches(selectors: string) {
    return selectors.split(',').some((selector) => selector.trim() === this.selector);
  }
}

test('double-click accepts the viewport surface and excludes controls and overlapping tool windows', () => {
  const bounds = { left: 90, top: 120, right: 1120, bottom: 640 };
  const surface = new Hit();
  const canvas = new Hit();
  const toolWindow = new Hit('[data-tool-window]');
  const hit = (path: EventTarget[], clientX = 360, clientY = 280) =>
    shouldHandleOverlayDoubleClick({ clientX, clientY, composedPath: () => path }, bounds, surface);

  assert.equal(hit([surface]), true);
  assert.equal(hit([canvas, surface]), true);
  assert.equal(hit([canvas, surface, toolWindow]), true);
  assert.equal(hit([canvas, surface], 1121), false);
  assert.equal(hit([canvas, surface], 360, 119), false);
  assert.equal(hit([new Hit(), toolWindow]), false);
  for (const selector of ['[data-tool-window]', 'button', 'input', 'select', 'textarea', '[data-deform-overlay-control]']) {
    assert.equal(hit([new Hit(), new Hit(selector), surface]), false, selector);
  }
});

test('the delete button stays on the opposite side of the rotation handle', () => {
  const center = { x: 300, y: 200 };
  for (const angle of [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const handle = { x: center.x + 26 * Math.cos(angle), y: center.y + 26 * Math.sin(angle) };
    const button = computeDeleteButtonPos(center, angle);
    assert.ok(Math.hypot(button.x - center.x, button.y - center.y) > 9 + 10);
    assert.ok(Math.hypot(button.x - handle.x, button.y - handle.y) > 5.5 + 10);
    assert.ok((button.x - center.x) * (handle.x - center.x) + (button.y - center.y) * (handle.y - center.y) < 0);
  }
});

test('all locales label the pin actions, status and count', () => {
  const keys = ['addPinMode', 'addPinModeActive', 'deletePin', 'minOnePinHint', 'pinCount', 'selectPinHint'] as const;
  for (const [language, locale] of Object.entries({ enUS, jaJP, zhCN, zhTW })) {
    for (const key of keys) assert.ok(locale.deformAnim[key]?.trim(), `${language}: ${key}`);
    assert.match(locale.deformAnim.pinCount, /\{n\}/);
  }
});
