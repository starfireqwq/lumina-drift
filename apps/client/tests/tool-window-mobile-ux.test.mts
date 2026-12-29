import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_HEIGHT, BALL_TOP_MARGIN, BALL_WIDTH, claimBallSlot, releaseBallSlot, computeBallPosition, placeBall,
  snapBallToEdge, shouldSnapWindowToBall, clampSheetHeightRatio, nextSheetHeight,
  resolveRigOriginalEditState,
} from '../src/components/workspace/toolWindowBall.ts';

test('bubble slots are stable, distinct and reusable after restore or unmount', () => {
  try {
    assert.equal(claimBallSlot('rig'), 0);
    assert.equal(claimBallSlot('rig'), 0);
    assert.equal(claimBallSlot('pins'), 1);
    releaseBallSlot('rig');
    assert.equal(claimBallSlot('camera'), 0);
    assert.equal(claimBallSlot('pins'), 1);
  } finally {
    for (const id of ['rig', 'pins', 'camera']) releaseBallSlot(id);
  }
});

test('bubbles avoid manually positioned neighbours and wrap on short screens', () => {
  for (const [vw, vh] of [[375, 720], [740, 320]]) {
    const placed: { x: number; y: number }[] = [];
    for (let slot = 0; slot < 23; slot++) {
      const side = slot % 2 ? 'left' : 'right';
      const point = placeBall(slot, side, vw, vh, 128, placed);
      assert.ok(point.x >= 0 && point.x + BALL_WIDTH <= vw);
      assert.ok(point.y >= 0 && point.y + BALL_HEIGHT <= vh);
      for (const p of placed) {
        assert.ok(Math.abs(p.x - point.x) >= BALL_WIDTH || Math.abs(p.y - point.y) >= BALL_HEIGHT);
      }
      placed.push(point);
    }
  }
});

test('edge snap respects capsule width and safe margins', () => {
  assert.deepEqual(snapBallToEdge(-20, -10, 390, 800), { x: 8, y: BALL_TOP_MARGIN, side: 'left' });
  assert.deepEqual(snapBallToEdge(350, 900, 390, 800), { x: 390 - BALL_WIDTH - 8, y: 800 - BALL_HEIGHT - 12, side: 'right' });
  const first = computeBallPosition(0, 'right', 390, 800);
  assert.ok(computeBallPosition(1, 'right', 390, 800).y >= first.y + BALL_HEIGHT);
});

test('windows minimize at the pointer band or after substantial overflow only', () => {
  const snap = (x: number, pointer = 200) => shouldSnapWindowToBall({ x, w: 200 }, 400, pointer);
  assert.equal(snap(-91), 'left');
  assert.equal(snap(291), 'right');
  assert.equal(snap(8, 20), 'left');
  assert.equal(snap(192, 380), 'right');
  assert.equal(snap(-90, 21), null);
  assert.equal(snap(290, 379), null);
  assert.equal(snap(100), null);
});

test('height clamps continuously during drag, snaps on release and cycles on tap', () => {
  assert.equal(clampSheetHeightRatio(), 0.56);
  assert.equal(clampSheetHeightRatio(NaN), 0.56);
  assert.equal(clampSheetHeightRatio(-1), 0.28);
  assert.equal(clampSheetHeightRatio(2), 0.78);
  assert.equal(clampSheetHeightRatio(0.45), 0.45);
  for (const stop of [0.35, 0.56, 0.72]) {
    assert.equal(clampSheetHeightRatio(stop + 0.01), stop);
    assert.equal(clampSheetHeightRatio(stop + 0.01, false), stop + 0.01);
  }
  assert.deepEqual([0.35, 0.56, 0.72].map(nextSheetHeight), [0.56, 0.72, 0.35]);
});

test('pose, weight and deform preview block drawing until explicit touch-up', () => {
  const base = { layerId: 'child', moved: true, originalTool: true, keyframeEditing: false,
    rigOpen: false, build: false, deformOpen: false, forceOriginalEdit: false };
  const drawing = { originalEditId: 'child', rigOrDeformInteractive: false };
  assert.deepEqual(resolveRigOriginalEditState(base), drawing);
  assert.deepEqual(resolveRigOriginalEditState({ ...base, rigOpen: true, build: true }), drawing);
  for (const open of [{ rigOpen: true }, { deformOpen: true }]) {
    assert.deepEqual(resolveRigOriginalEditState({ ...base, ...open }),
      { originalEditId: null, rigOrDeformInteractive: true });
    const forced = { ...base, ...open, keyframeEditing: true, originalTool: false, forceOriginalEdit: true };
    assert.deepEqual(resolveRigOriginalEditState(forced), drawing);
    assert.equal(resolveRigOriginalEditState({ ...forced, moved: false }).originalEditId, null);
    assert.equal(resolveRigOriginalEditState({ ...forced, layerId: undefined }).originalEditId, null);
    assert.deepEqual(resolveRigOriginalEditState({ ...forced, rigOpen: false, deformOpen: false }),
      { originalEditId: null, rigOrDeformInteractive: false });
  }
  assert.equal(resolveRigOriginalEditState({ ...base, livePreview: true }).originalEditId, null);
});
