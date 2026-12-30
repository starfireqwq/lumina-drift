import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANVAS_MIN_DIMENSION, CANVAS_MAX_DIMENSION, MIN_CAMERA_DIM, MAX_CAMERA_DIM,
  normalizeCameraMeta, DEFAULT_COMMUNITY_PRESETS, maxZoomForCanvas, sanitizeViewportCamera,
} from '@atelier/shared';
import { RESIZE_MIN, clampResizeSize } from '../src/utils/canvasResize.ts';
import { sliderToZoomPercent, zoomPercentToSlider } from '../src/utils/navigatorMath.ts';
import { CanvasViewport } from '../src/engine/Viewport.ts';
import { brushPropsFromPreset } from '../src/utils/brushPresetSnapshot.ts';
import { shouldPixelate } from '../src/engine/viewMagnification.ts';
import { PANEL_IDS } from '../src/components/workspace/dockStore.ts';
import { groupedPanelIds, PANEL_GROUPS } from '../src/components/workspace/panelGroups.ts';

test('8 px canvas, resize and camera limits agree', () => {
  assert.deepEqual([CANVAS_MIN_DIMENSION, RESIZE_MIN, MIN_CAMERA_DIM], [8, 8, 8]);
  assert.equal(MAX_CAMERA_DIM, CANVAS_MAX_DIMENSION);
  assert.equal(clampResizeSize(1), 8);
  assert.equal(clampResizeSize(16), 16);
  const frame = normalizeCameraMeta(null, 8, 16);
  assert.equal(frame.width, 8);
  assert.ok(frame.height <= 16);
  assert.equal(normalizeCameraMeta({ width: 12000 }, 16000, 16000).width, 12000);
});

test('zoom uses the longer side and keeps pixel edges sharp', () => {
  assert.equal(maxZoomForCanvas(), 32);
  for (const [side, limit] of [[16, 128], [64, 128], [65, 64], [128, 64], [256, 64], [257, 32], [2048, 32]]) {
    assert.equal(maxZoomForCanvas(side, side), limit);
    assert.equal(maxZoomForCanvas(8, side), limit);
    assert.equal(shouldPixelate(limit), true);
    const max = limit * 100;
    assert.equal(sliderToZoomPercent(1000, max), max);
    assert.ok(Math.abs(zoomPercentToSlider(max, max) - 1000) < 1e-8);
  }
  assert.equal(sanitizeViewportCamera({ centerX: 4, centerY: 4, zoom: 256 })?.zoom, 128);
});

test('resizing a zoomed viewport restores the larger canvas limit', () => {
  const view = new CanvasViewport(16, 16);
  view.setZoom(200);
  assert.equal(view.getState().zoom, 128);
  view.setCanvasDimensions(128, 128);
  assert.equal(view.getState().zoom, 64);
  view.setCanvasDimensions(2048, 2048);
  assert.equal(view.getState().zoom, 32);
});

test('pixel brush draws a fixed single pixel without smoothing', () => {
  const brush = DEFAULT_COMMUNITY_PRESETS.find(b => b.id === 'preset_pixel_art_1px');
  assert.ok(brush);
  const props = brush.properties;
  assert.equal(props.size, 1);
  assert.equal(props.minSize, 1);
  assert.equal(props.antiAlias, 'none');
  assert.equal(props.pixelPerfect, true);
  assert.equal(props.dynamics?.size?.pressure, false);
  const applied = brushPropsFromPreset(brush, { color: '#000000', secondaryColor: '#FFFFFF' });
  assert.deepEqual([applied.size, applied.pixelPerfect, applied.antiAlias], [1, true, 'none']);
});

test('each regular and tool dock panel occurs once', () => {
  assert.deepEqual(PANEL_GROUPS.map(g => g.id), ['drawing', 'color', 'animation', 'advanced']);
  assert.ok(PANEL_GROUPS.find(g => g.id === 'animation')?.panels.some(id => id === 'celStudio'));
  const ids = groupedPanelIds();
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(new Set(ids), new Set([...PANEL_IDS, 'filters', 'align', 'onion', 'celStudio']));
});
