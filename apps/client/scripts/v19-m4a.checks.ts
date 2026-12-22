import assert from 'node:assert/strict';
import {
  normalizeLayerRulerMeta,
  PIXEL_FILTER_RUNNERS,
  perspEllipseMajorRadius,
  runPixelFilter,
  snapPerspEllipsePoint,
} from '@atelier/shared';
import {
  FOIL_ENV_PRESETS,
  renderFoilPatchRgba,
  sampleFoilMicroFacet,
  sampleFoilReflectionRgb,
} from '../src/engine/foilEnvReflection';
import {
  buildArrowPoints,
  buildHeartCorners,
  buildStarCorners,
  quickShapeCandidates,
  recognizeQuickShape,
  sampleQuickShapePoints,
} from '../src/engine/quickShape';
import { dragQuickShapeNode, quickShapeNodes } from '../src/engine/quickShapeEdit';
import { computeColorizeMask, rasterizeColorizeHints } from '../src/engine/colorizeMask';
import {
  compositePaintOnAdjustment,
  computeAdjustedRgba,
  DEFAULT_PAINT_ADJUSTMENT_PARAMS,
  stampAdjustmentMaskDab,
} from '../src/engine/paintOnAdjustment';
import { canvasSnapshotStore, MAX_CANVAS_SNAPSHOTS } from '../src/engine/canvasSnapshots';
import { fillMixingPaperSurface } from '../src/components/ColorMixingPad';
import { buildMixingStripSwatches } from '../src/components/DigitalMixingStrip';
import { getFilter } from '../src/utils/filterRegistry';

// 1. High-contrast procedural HDRI foil reflection tests
{
  const patch = renderFoilPatchRgba(0, 0, 256, 128, 256, 128, {
    baseHex: '#f5c542',
    metallic: 0.97,
    smoothness: 0.88,
    bump: 0.44,
    foilGrain: 0.78,
    envPreset: 'studio_window',
    lightAngleDeg: -32,
    lightTilt: 0,
  });
  let minLum = 255;
  let maxLum = 0;
  for (let i = 0; i < patch.length; i += 4) {
    const lum = 0.299 * patch[i] + 0.587 * patch[i + 1] + 0.114 * patch[i + 2];
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }
  assert.ok(minLum < 45, `Foil dark bronze shadow should be deep (<45), got ${minLum}`);
  assert.ok(maxLum > 215, `Foil HDR studio skylight highlight should blaze (>215), got ${maxLum}`);

  // Sweeping lightTilt shifts reflection brightness at the same point
  const pA = sampleFoilReflectionRgb(128, 64, 256, 128, {
    baseHex: '#f5c542', metallic: 0.97, smoothness: 0.88, bump: 0.3, foilGrain: 0.5,
    envPreset: 'studio_window', lightAngleDeg: 0, lightTilt: -0.7,
  });
  const pB = sampleFoilReflectionRgb(128, 64, 256, 128, {
    baseHex: '#f5c542', metallic: 0.97, smoothness: 0.88, bump: 0.3, foilGrain: 0.5,
    envPreset: 'studio_window', lightAngleDeg: 0, lightTilt: 0.0,
  });
  assert.notDeepEqual(pA, pB, 'Tilting reflection sweep must shift foil reflection');

  // Micro-facet coordinates wrap seamlessly and are deterministic
  const f1 = sampleFoilMicroFacet(42, 77);
  const f2 = sampleFoilMicroFacet(42 + 512, 77 + 512);
  assert.deepEqual(f1, f2, 'Foil micro-facet field must tile seamlessly');
  assert.equal(FOIL_ENV_PRESETS.length, 4);
}

// 2. All 9 high-value advanced filters exist and produce valid RGBA output
{
  const w = 32;
  const h = 32;
  const src = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const bright = x > 10 && x < 22 && y > 10 && y < 22;
      src[i] = bright ? 245 : Math.round((x / w) * 140);
      src[i + 1] = bright ? 235 : Math.round((y / h) * 120);
      src[i + 2] = bright ? 200 : 80;
      src[i + 3] = 255;
    }
  }

  const requiredIds = [
    'bloom', 'chromatic', 'glitch', 'colorTransfer', 'highPass',
    'bumpLighting', 'heightToNormal', 'paletteQuantize', 'oilPaint',
  ];
  for (const id of requiredIds) {
    assert.ok(getFilter(id), `Filter registry missing ${id}`);
    assert.ok(PIXEL_FILTER_RUNNERS[id], `PIXEL_FILTER_RUNNERS missing ${id}`);
  }

  for (const id of ['bloom', 'glitch', 'bumpLighting', 'heightToNormal', 'paletteQuantize', 'oilPaint'] as const) {
    const out = runPixelFilter(PIXEL_FILTER_RUNNERS[id], src, w, h, {});
    assert.equal(out.length, src.length, `${id} output size mismatch`);
    let diffCount = 0;
    for (let i = 0; i < out.length; i += 4) {
      if (out[i] !== src[i] || out[i + 1] !== src[i + 1] || out[i + 2] !== src[i + 2]) diffCount++;
    }
    assert.ok(diffCount > 10, `${id} should modify pixels (diff=${diffCount})`);
  }

  // Height-to-Normal flat area should point straight along +Z (~128, 128, 255)
  const flat = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < flat.length; i += 4) {
    flat[i] = 128; flat[i + 1] = 128; flat[i + 2] = 128; flat[i + 3] = 255;
  }
  const normalFlat = runPixelFilter(PIXEL_FILTER_RUNNERS.heightToNormal, flat, 16, 16, { strength: 60, invertY: false });
  const mid = (8 * 16 + 8) * 4;
  assert.ok(Math.abs(normalFlat[mid] - 128) <= 2 && Math.abs(normalFlat[mid + 1] - 128) <= 2 && normalFlat[mid + 2] >= 250);
}

// 3. QuickShape expansion: Star, Heart, Arrow recognition & editing
{
  // Star trace
  const starCorners = buildStarCorners({ x: 200, y: 200 }, 100, 42, -Math.PI / 2, 5);
  const starTrace: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < starCorners.length; i++) {
    const a = starCorners[i];
    const b = starCorners[(i + 1) % starCorners.length];
    for (let s = 0; s < 10; s++) {
      const t = s / 10;
      starTrace.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  starTrace.push(starTrace[0]);
  const starRec = recognizeQuickShape(starTrace);
  assert.equal(starRec?.kind, 'star', `Expected star recognition, got ${starRec?.kind}`);
  assert.ok(sampleQuickShapePoints(starRec!, 4).length > 30);
  const starNodes = quickShapeNodes(starRec!);
  assert.ok(starNodes.some((n) => n.id === 'outer') && starNodes.some((n) => n.id === 'inner'));
  const editedStar = dragQuickShapeNode(starRec!, 'outer', { x: 200, y: 60 });
  assert.equal(editedStar.kind, 'star');

  // Heart trace
  const heartCorners = buildHeartCorners({ x: 300, y: 300 }, 90, 85, 0, 48);
  const heartTrace = [...heartCorners, heartCorners[0]];
  const heartRec = recognizeQuickShape(heartTrace);
  assert.equal(heartRec?.kind, 'heart', `Expected heart recognition, got ${heartRec?.kind}`);
  assert.ok(sampleQuickShapePoints(heartRec!, 4).length > 30);

  // Arrow trace (shaft + folded wings)
  const arrowPts = buildArrowPoints({ x: 100, y: 200 }, { x: 320, y: 200 }, 52, 36);
  const arrowTrace: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < arrowPts.length - 1; i++) {
    const a = arrowPts[i];
    const b = arrowPts[i + 1];
    for (let s = 0; s < 12; s++) {
      const t = s / 12;
      arrowTrace.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  arrowTrace.push(arrowPts[arrowPts.length - 1]);
  const arrowRec = recognizeQuickShape(arrowTrace);
  assert.equal(arrowRec?.kind, 'arrow', `Expected arrow recognition, got ${arrowRec?.kind}`);
  const lineTrace = Array.from({ length: 12 }, (_, i) => ({ x: i * 16, y: 100 }));
  const openCands = quickShapeCandidates(lineTrace).candidates;
  assert.ok(openCands.some((c) => c.kind === 'arrow'), 'Open stroke candidates should include forced arrow');
}

// 4. Perspective Ellipse Ruler math & normalization
{
  const cfg = { centerX: 500, centerY: 400, angleDeg: 30, minorRatio: 0.4, stepRadius: 60, showTangentBox: true };
  const startPt = { x: 500 + 100 * Math.cos(Math.PI / 6), y: 400 + 100 * Math.sin(Math.PI / 6) };
  const lockedMajor = perspEllipseMajorRadius(startPt, cfg);
  assert.ok(Math.abs(lockedMajor - 100) < 0.01, `Expected major radius 100, got ${lockedMajor}`);
  const snapped = snapPerspEllipsePoint({ x: 500 - 150 * Math.sin(Math.PI / 6), y: 400 + 150 * Math.cos(Math.PI / 6) }, cfg, lockedMajor);
  // Point along minor axis must lie at distance 100 * 0.4 = 40 from center
  const dMinor = Math.hypot(snapped.point.x - 500, snapped.point.y - 400);
  assert.ok(Math.abs(dMinor - 40) < 0.05, `Expected minor axis snap distance 40, got ${dMinor}`);

  const meta = normalizeLayerRulerMeta({ enabled: true, scope: 'all_layers', mode: 'persp_ellipse', perspEllipse: cfg });
  assert.equal(meta?.mode, 'persp_ellipse');
  assert.equal(meta?.perspEllipse?.minorRatio, 0.4);
}

// 5. Mixing Pad paper surfaces & Digital Mixing Strip
{
  const bufWarm = new Uint8ClampedArray(32 * 32 * 4);
  const bufDark = new Uint8ClampedArray(32 * 32 * 4);
  fillMixingPaperSurface(bufWarm, 32, 32, 'warmPaper');
  fillMixingPaperSurface(bufDark, 32, 32, 'darkSlate');
  assert.ok(bufWarm[0] > 210 && bufDark[0] < 60, 'Paper surfaces should have distinct tones');

  const swatches = buildMixingStripSwatches('#ff0000', '#0000ff', 9, 'oklch');
  assert.equal(swatches.length, 9);
  assert.equal(swatches[0].toLowerCase(), '#ff0000');
  assert.equal(swatches[8].toLowerCase(), '#0000ff');
  assert.notEqual(swatches[4], swatches[0]);
}

// 6. Smart Colorize Mask (closed + semi-closed gap sealing)
{
  const w = 64;
  const h = 64;
  const lineart = new Uint8Array(w * h * 4);
  const drawBlack = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    lineart[i] = 10; lineart[i + 1] = 10; lineart[i + 2] = 10; lineart[i + 3] = 255;
  };
  // Draw a rectangle box (12..52, 12..52) with a small 2px gap on the right wall
  for (let x = 12; x <= 52; x++) { drawBlack(x, 12); drawBlack(x, 52); }
  for (let y = 12; y <= 52; y++) {
    drawBlack(12, y);
    if (y !== 32 && y !== 33) drawBlack(52, y); // 2px semi-open gap
  }
  const hints = rasterizeColorizeHints(w, h, [
    { points: [{ x: 30, y: 30 }], radius: 3, color: '#ff5500' },
    { points: [{ x: 4, y: 4 }], radius: 2, color: null }, // transparent background hint
  ]);
  const filled = computeColorizeMask(lineart, hints, w, h, { gapClosingPx: 2, edgeExpandPx: 1, lineThreshold: 32 });
  const inside = (30 * w + 30) * 4;
  const outside = (4 * w + 4) * 4;
  assert.equal(filled[inside], 255, 'Inside region should be filled with orange red channel');
  assert.equal(filled[inside + 1], 85, 'Inside region should be filled with orange green channel');
  assert.equal(filled[outside + 3], 0, 'Outside region marked transparent should stay transparent');
}

// 7. Paint-On Adjustments (local mask compositing preserves untouched pixels)
{
  const w = 32;
  const h = 32;
  const src = new Uint8Array(w * h * 4);
  for (let i = 0; i < src.length; i += 4) {
    src[i] = 100; src[i + 1] = 120; src[i + 2] = 140; src[i + 3] = 255;
  }
  const adj = computeAdjustedRgba(src, w, h, 'brightnessContrast', { ...DEFAULT_PAINT_ADJUSTMENT_PARAMS, brightness: 60, contrast: 20 });
  const mask = new Uint8Array(w * h);
  stampAdjustmentMaskDab(mask, w, h, 8, 8, 5, 1, 0.5, false);
  const comp = compositePaintOnAdjustment(src, adj, mask);
  const painted = (8 * w + 8) * 4;
  const untouched = (28 * w + 28) * 4;
  assert.ok(comp[painted] > src[painted] + 30, 'Painted area should be brightened');
  assert.equal(comp[untouched], src[untouched], 'Untouched area must remain unchanged');
}

// 8. Canvas Snapshots store (non-destructive copy, cap at MAX_CANVAS_SNAPSHOTS, rename & remove)
{
  const cid = 'test-canvas-m4a';
  canvasSnapshotStore.clear(cid);
  const srcBuf = new Uint8Array([10, 20, 30, 255]);
  const oneTile = { col: 0, row: 0, width: 1, height: 1, compression: 'raw' as const, data: srcBuf };
  const snap = canvasSnapshotStore.capture({
    canvasId: cid,
    name: 'v1',
    width: 1,
    height: 1,
    tileSize: 256,
    previewDataUrl: 'data:image/png;base64,',
    layers: [{ layerId: 'l1', layerName: 'Base', tiles: [oneTile] }],
  });
  srcBuf[0] = 250; // Mutate original buffer after capture
  assert.equal(canvasSnapshotStore.list(cid)[0].layers[0].tiles[0].data[0], 10, 'Snapshot must keep isolated pixel copy');
  assert.equal(canvasSnapshotStore.rename(cid, snap.id, 'Before Shading'), true);
  assert.equal(canvasSnapshotStore.list(cid)[0].name, 'Before Shading');
  for (let i = 0; i < MAX_CANVAS_SNAPSHOTS + 5; i++) {
    canvasSnapshotStore.capture({
      canvasId: cid, name: `s${i}`, width: 1, height: 1, tileSize: 256, previewDataUrl: '', layers: [],
    });
  }
  assert.equal(canvasSnapshotStore.list(cid).length, MAX_CANVAS_SNAPSHOTS);
  canvasSnapshotStore.clear(cid);
}

console.log('v19-m4a.checks.ts: ALL PASSED');
