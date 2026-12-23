import assert from 'node:assert/strict';
import test from 'node:test';
import { isAtEdge, placeSide, SIDE_MARGIN, sideEdge, sideFromDrag, sideLayout } from '../src/components/workspace/touchSidePosition';
import { resolveWorkspaceChromeVisibility } from '../src/components/workspace/workspaceModeStore';

const portrait = { width: 393, height: 666 };
const strip = { width: 46, height: 443 };

test('the strip starts at the edge from the settings and can be dragged sideways', () => {
  assert.equal(placeSide({ x: null, y: 48 }, 'left', portrait, strip).left, SIDE_MARGIN);
  assert.equal(placeSide({ x: null, y: 48 }, 'right', portrait, strip).left, 393 - 46 - SIDE_MARGIN);
  const pos = sideFromDrag(170, 120, portrait, strip, true);
  assert.deepEqual(placeSide(pos, 'left', portrait, strip), { left: 170, top: 120 });
  assert.equal(isAtEdge(pos.x), false);
});

test('let go near an edge it sticks there, and folds towards that edge', () => {
  assert.equal(sideFromDrag(25, 100, portrait, strip, true).x, 0);
  assert.equal(sideFromDrag(325, 100, portrait, strip, true).x, 1);
  assert.notEqual(sideFromDrag(25, 100, portrait, strip).x, 0);
  assert.equal(sideEdge(1, 'left'), 'right');
  assert.equal(sideEdge(null, 'left'), 'left');
});

test('whatever was saved, the strip stays on the canvas and clear of the bars', () => {
  for (const y of [0, 22, 48, 74, 100]) for (const x of [null, 0, 0.5, 1]) {
    const { left, top } = placeSide({ x, y }, 'left', portrait, strip, { bottom: 60 });
    assert.ok(left >= SIDE_MARGIN && left + strip.width <= portrait.width - SIDE_MARGIN);
    assert.ok(top >= SIDE_MARGIN && top + strip.height <= portrait.height - 60);
  }
});

test('a low canvas gets two short columns that fit its height', () => {
  assert.deepEqual(sideLayout(666), { columns: 1, track: 96 });
  for (const height of [269, 305, 340, 376]) {
    const { columns, track } = sideLayout(height);
    assert.equal(columns, 2);
    assert.ok(track >= 90 && 146 + track <= height - SIDE_MARGIN * 2, `${height}: ${track}`);
  }
});

test('only a phone folds its bars away, and only in the professional layout', () => {
  const chrome = (over: object) => resolveWorkspaceChromeVisibility({
    mode: 'professional', canvasFullscreen: false, simpleModeActive: false, isPhone: true, isTouchTablet: false,
    desktopMinimal: { modules: {} } as never, edgeToEdgeCanvas: true, ...over,
  });
  const folded = chrome({ barsFolded: true });
  assert.deepEqual([folded.showTopMenuBar, folded.showToolOptionsBar, folded.showStatusBar, folded.showCanvasTabs, folded.showLegacyTouchChrome],
    [true, false, false, false, true]);
  assert.equal(chrome({}).showStatusBar, true);
  assert.equal(chrome({ barsFolded: true, isPhone: false }).showStatusBar, true);
});
