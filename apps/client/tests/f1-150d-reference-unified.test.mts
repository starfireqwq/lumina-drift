import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  canvasPinRefStore,
  normalizePinRefItem,
} from '../src/engine/canvasPinRefs.ts';
import {
  dataUrlToBlob,
  getReferenceDisplayState,
  setReferenceBoardTab,
  setReferenceDisplayModeState,
  setRoomRefGrayscale,
  syncReferenceModeWithPopout,
} from '../src/services/referenceDisplayMode.ts';
import { translations } from '../src/locales/all.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('15.0d: unified reference display mode, tab persistence & pop-out sync', () => {
  setReferenceDisplayModeState('floating');
  setReferenceBoardTab('personal');
  setRoomRefGrayscale(false);

  setReferenceBoardTab('room');
  setRoomRefGrayscale(true);
  syncReferenceModeWithPopout(true);
  assert.equal(getReferenceDisplayState().mode, 'popout');
  assert.equal(getReferenceDisplayState().boardTab, 'room');
  assert.equal(getReferenceDisplayState().roomGrayscale, true);

  syncReferenceModeWithPopout(false);
  assert.equal(getReferenceDisplayState().mode, 'floating', 'closing pop-out falls back to floating');
  assert.equal(getReferenceDisplayState().boardTab, 'room', 'tab state preserved across pop-out close');

  setReferenceDisplayModeState('canvas');
  syncReferenceModeWithPopout(false);
  assert.equal(getReferenceDisplayState().mode, 'canvas', 'non-popout mode stays untouched');

  // Reset
  setReferenceDisplayModeState('floating');
  setReferenceBoardTab('personal');
  setRoomRefGrayscale(false);
});

test('15.0d: lossless dataUrlToBlob preserves original bytes and MIME type', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3, 255]);
  const b64 = Buffer.from(bytes).toString('base64');
  const blob = dataUrlToBlob(`data:image/png;base64,${b64}`);
  assert.equal(blob.type, 'image/png');
  const back = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(back, bytes);
});

test('15.0d: old .lumina pinRefs stay compatible and upsertFromSubView deduplicates & syncs appearance', () => {
  const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8X8AAAAASUVORK5CYII=';
  // Legacy item without sourceSubViewId
  const legacy = normalizePinRefItem({
    id: 'legacy_1',
    canvasId: 'old_canvas',
    title: 'Old Ref',
    dataUrl: fakePng,
    naturalWidth: 1600,
    naturalHeight: 900,
    x: 100,
    y: 50,
    width: 300,
    rotation: 15,
    opacity: 0.75,
    grayscale: true,
    flipX: true,
  }, 'new_canvas');
  assert.ok(legacy);
  assert.equal(legacy.sourceSubViewId, undefined);
  assert.equal(legacy.naturalWidth, 1600);
  assert.equal(legacy.grayscale, true);
  assert.equal(legacy.flipX, true);
  assert.equal(legacy.opacity, 0.75);

  canvasPinRefStore.clearInMemory();
  const first = canvasPinRefStore.upsertFromSubView('c_sync', {
    sourceSubViewId: 'sv_1',
    title: 'Sheet A',
    dataUrl: fakePng,
    naturalWidth: 2048,
    naturalHeight: 1024,
    x: 20,
    y: 30,
    width: 320,
    grayscale: false,
    flipX: false,
    rotation: 0,
    opacity: 1,
  });
  assert.equal(canvasPinRefStore.getSnapshot().items.length, 1);
  assert.equal(first.sourceSubViewId, 'sv_1');

  const second = canvasPinRefStore.upsertFromSubView('c_sync', {
    existingPinRefId: first.id,
    sourceSubViewId: 'sv_1',
    title: 'Sheet A',
    dataUrl: fakePng,
    naturalWidth: 2048,
    naturalHeight: 1024,
    x: 20,
    y: 30,
    width: 320,
    grayscale: true,
    flipX: true,
    rotation: 90,
    opacity: 0.6,
  });
  assert.equal(canvasPinRefStore.getSnapshot().items.length, 1, 'must update existing paired card without duplicating');
  assert.equal(second.id, first.id);
  assert.equal(second.grayscale, true);
  assert.equal(second.flipX, true);
  assert.equal(second.rotation, 90);
  assert.equal(second.opacity, 0.6);
  canvasPinRefStore.clearInMemory();
});

test('15.0d: duplicate ReferenceViewportHUD removed & pop-out window event wiring verified', () => {
  assert.equal(existsSync(new URL('../src/components/ReferenceViewportHUD.tsx', import.meta.url)), false);
  const ws = read('../src/components/CanvasWorkspace.tsx');
  assert.equal(ws.includes('ReferenceViewportHUD'), false);
  assert.equal(ws.includes('isReferenceHUDOpen'), false);
  assert.equal(ws.includes('onAddPinReference='), false, 'duplicate adjacent toolbar button must be removed');
  assert.ok(ws.includes('onOpenReference={openUnifiedReference}'));

  const subView = read('../src/components/SubViewPanel.tsx');
  assert.ok(subView.includes('ownerWindowOf('));
  assert.ok(subView.includes('ref-mode-canvas'));
  assert.ok(subView.includes('ref-mode-floating'));
  assert.ok(subView.includes('ref-mode-popout'));
  assert.ok(subView.includes('subview-grayscale'));
  assert.ok(subView.includes('subview-opacity'));

  const roomBoard = read('../src/components/RoomReferenceBoard.tsx');
  assert.ok(roomBoard.includes('ownerWindowOf('), 'room reference drag must bind to host OS window');
  assert.ok(roomBoard.includes('room-ref-grayscale-toggle'));

  const dock = read('../src/components/workspace/DockSystem.tsx');
  assert.ok(dock.includes('syncReferenceModeWithPopout'));
  assert.ok(dock.includes('keepRefAbove ? 55'));
});

test('15.0d: four-locale strings complete for unified reference mode', () => {
  const keys = [
    'modeCanvas', 'modeCanvasHint', 'modeFloating', 'modeFloatingHint',
    'modePopout', 'modePopoutHint', 'popoutUnsupported', 'grayscale',
    'opacity', 'pinToCanvas', 'openFloating', 'openPopout',
  ] as const;
  for (const [lang, t] of Object.entries(translations)) {
    for (const k of keys) {
      assert.ok((t.subView as Record<string, string>)[k]?.trim(), `${lang}.subView.${k}`);
    }
  }
});
