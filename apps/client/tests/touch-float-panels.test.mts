import test from 'node:test';
import assert from 'node:assert/strict';
import { isAtSideEdge, touchFloatRect } from '../src/components/workspace/touchFloatStore';
import { getWorkspaceModeState, resolveWorkspaceChromeVisibility } from '../src/components/workspace/workspaceModeStore';

test('every touch layout can show panels pulled out of the drawer', () => {
  for (const mode of ['professional', 'pocket', 'tablet-minimal'] as const) {
    for (const isPhone of [true, false]) {
      const chrome = resolveWorkspaceChromeVisibility({
        mode, canvasFullscreen: false, simpleModeActive: false, isPhone, isTouchTablet: !isPhone,
        desktopMinimal: getWorkspaceModeState().desktopMinimal, edgeToEdgeCanvas: true,
      });
      assert.equal(chrome.showFloatingPanels, true, `${mode} ${isPhone ? 'phone' : 'tablet'}`);
      assert.equal(chrome.showDesktopDocks, false);
    }
  }
});

test('a pulled-out window stays on the screen and leaves room for the canvas', () => {
  for (const view of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1100, height: 760 }]) {
    for (const at of [null, { x: 5, y: 5 }, { x: view.width, y: view.height }, { x: 120, y: 300 }]) {
      const r = touchFloatRect(at, view);
      assert.ok(r.x >= 8 && r.x + r.w <= view.width - 8, JSON.stringify({ view, at, r }));
      assert.ok(r.y >= 56 && r.y + Math.min(r.h, 60) <= view.height, JSON.stringify({ view, at, r }));
      assert.ok(r.w * r.h < view.width * view.height * 0.45);
    }
  }
  assert.equal(isAtSideEdge(10, 390), true);
  assert.equal(isAtSideEdge(200, 390), false);
});
