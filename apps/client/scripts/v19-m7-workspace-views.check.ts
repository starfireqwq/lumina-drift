import assert from 'node:assert/strict';
import {
  canvasPinRefStore,
  clampPinRefToViewport,
  computeRecalledPinRefPositions,
  isPinRefVisibleInViewport,
  pinRefDisplayHeight,
} from '../src/engine/canvasPinRefs';
import {
  addCanvasToStack,
  addCustomCanvasPreset,
  createProjectStack,
  deleteProjectStack,
  getGalleryStacksState,
  removeCanvasFromStack,
  removeCustomCanvasPreset,
  resetGalleryStacksState,
  setGallerySortMode,
} from '../src/services/projectStacksStore';

// 1. On-canvas Pin Reference boundary safety clamping (can NEVER be dragged off-screen)
{
  const vp = { x: 100, y: 80, zoom: 0.5 };
  const viewW = 1000;
  const viewH = 700;
  const cardW = 300;
  const cardH = 200;

  // Attempt dragging far beyond the right edge (+9000 px world)
  const rightDrag = clampPinRefToViewport(9000, 100, cardW, cardH, vp, viewW, viewH, 64);
  assert.equal(rightDrag.clamped, true, 'extreme right drag must be clamped');
  assert.equal(
    isPinRefVisibleInViewport({ x: rightDrag.x, y: rightDrag.y, width: cardW, naturalWidth: 300, naturalHeight: 200 }, vp, viewW, viewH, 40),
    true,
    'clamped right-edge reference card must remain reachable inside viewport',
  );

  // Attempt dragging far beyond the left/top edge (-9000, -9000 px world)
  const topLeftDrag = clampPinRefToViewport(-9000, -9000, cardW, cardH, vp, viewW, viewH, 64);
  assert.equal(topLeftDrag.clamped, true, 'extreme top-left drag must be clamped');
  assert.equal(
    isPinRefVisibleInViewport({ x: topLeftDrag.x, y: topLeftDrag.y, width: cardW, naturalWidth: 300, naturalHeight: 200 }, vp, viewW, viewH, 40),
    true,
    'clamped top-left reference card must remain reachable inside viewport',
  );

  // Attempt dragging far beyond the bottom edge (+9000 px world)
  const bottomDrag = clampPinRefToViewport(200, 9000, cardW, cardH, vp, viewW, viewH, 64);
  assert.equal(bottomDrag.clamped, true, 'extreme bottom drag must be clamped');
  assert.equal(
    isPinRefVisibleInViewport({ x: bottomDrag.x, y: bottomDrag.y, width: cardW, naturalWidth: 300, naturalHeight: 200 }, vp, viewW, viewH, 40),
    true,
    'clamped bottom reference card must remain reachable inside viewport',
  );
}

// 2. Pin Reference store lifecycle, lossless resolution preservation & one-click recall
{
  canvasPinRefStore.clearInMemory();
  const fakeHiResDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8X8AAAAASUVORK5CYII=';
  const item = canvasPinRefStore.addItem('c_m7', {
    title: 'HiRes Pose Sheet',
    dataUrl: fakeHiResDataUrl,
    naturalWidth: 3840,
    naturalHeight: 2160,
    x: 25000, // simulate far off-screen after zooming/panning away
    y: -18000,
    width: 320,
  });
  assert.equal(item.naturalWidth, 3840, 'naturalWidth must stay lossless 4K');
  assert.equal(item.naturalHeight, 2160, 'naturalHeight must stay lossless 4K');
  assert.equal(Math.round(pinRefDisplayHeight(item)), 180, 'display height matches 16:9 aspect ratio');

  const vp = { x: 0, y: 0, zoom: 1 };
  assert.equal(isPinRefVisibleInViewport(item, vp, 1000, 700), false, 'far item detected as offscreen');

  const recalled = computeRecalledPinRefPositions([item], vp, 1000, 700);
  assert.equal(recalled.length, 1);
  assert.equal(
    isPinRefVisibleInViewport({ ...item, x: recalled[0].x, y: recalled[0].y }, vp, 1000, 700),
    true,
    'recalled card must be strictly inside viewport',
  );

  canvasPinRefStore.recallAllToViewport(vp, 1000, 700);
  const afterRecall = canvasPinRefStore.getSnapshot().items[0];
  assert.equal(isPinRefVisibleInViewport(afterRecall, vp, 1000, 700), true);

  // Export & import lossless payload round-trip
  const exported = await canvasPinRefStore.exportPayload('c_m7');
  assert.equal(exported.length, 1);
  assert.equal(exported[0].dataUrl, fakeHiResDataUrl);
  canvasPinRefStore.clearInMemory();
  const imported = await canvasPinRefStore.importPayload('c_m7_restored', exported);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].naturalWidth, 3840);
  canvasPinRefStore.clearInMemory();
}

// 3. Gallery Project Stacks & Custom Canvas Size Presets
{
  resetGalleryStacksState();
  setGallerySortMode('size');
  assert.equal(getGalleryStacksState().sortMode, 'size');

  const stack = createProjectStack('Character Designs', ['c1', 'c2']);
  assert.equal(getGalleryStacksState().stacks.length, 1);
  assert.deepEqual(getGalleryStacksState().stacks[0].canvasIds, ['c1', 'c2']);

  addCanvasToStack(stack.id, 'c3');
  assert.deepEqual(getGalleryStacksState().stacks[0].canvasIds, ['c1', 'c2', 'c3']);

  removeCanvasFromStack('c2');
  assert.deepEqual(getGalleryStacksState().stacks[0].canvasIds, ['c1', 'c3']);

  deleteProjectStack(stack.id);
  assert.equal(getGalleryStacksState().stacks.length, 0);

  const preset = addCustomCanvasPreset({ name: 'B5 Manga', width: 2150, height: 3035, dpi: 600 });
  assert.equal(getGalleryStacksState().customPresets.length, 1);
  assert.equal(getGalleryStacksState().customPresets[0].width, 2150);
  removeCustomCanvasPreset(preset.id);
  assert.equal(getGalleryStacksState().customPresets.length, 0);
  resetGalleryStacksState();
}

console.log('M7 on-canvas pin references (boundary clamping + recall + lossless) & gallery stacks checks passed.');
