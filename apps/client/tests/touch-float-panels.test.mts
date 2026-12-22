import test from 'node:test';
import assert from 'node:assert/strict';
import { hasRoomForOwnPlaces, isAtSideEdge, touchFloatRect } from '../src/components/workspace/touchFloatStore';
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
  // Opened by the button, one after another: every title bar stays free
  for (const view of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
    const tops = [0, 1, 2].map((others) => touchFloatRect(null, view, others).y);
    assert.ok(tops[1] - tops[0] >= 40 && tops[2] - tops[1] >= 40, JSON.stringify(tops));
  }
  assert.equal(hasRoomForOwnPlaces({ width: 1280, height: 800 }), true);
  assert.equal(hasRoomForOwnPlaces({ width: 390, height: 844 }), false);
  assert.equal(isAtSideEdge(10, 390), true);
  assert.equal(isAtSideEdge(200, 390), false);
});
