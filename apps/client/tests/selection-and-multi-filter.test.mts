import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  contractSelectionMask,
  expandSelectionMask,
  type LayerModel,
} from '@atelier/shared';
import { featherMaskBuffer } from '../src/engine/selectionMaskOps.ts';
import { smoothMaskBuffer } from '../src/engine/selectionAdvanced.ts';
import { collectFilterTargetLayers } from '../src/utils/filterTargets.ts';
import { getFilter } from '../src/utils/filterRegistry.ts';

function makeRectMask(w: number, h: number, x0: number, y0: number, x1: number, y1: number) {
  const data = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      data[y * w + x] = 255;
    }
  }
  return { data, bounds: { minX: x0, minY: y0, maxX: x1, maxY: y1 } };
}

function countNonZero(buf: Uint8Array): number {
  let c = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] > 0) c++;
  return c;
}

function maskBounds(buf: Uint8Array, w: number, h: number) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (buf[row + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

test('expandSelectionMask and contractSelectionMask work after feathering', () => {
  const w = 120;
  const h = 120;
  const { data, bounds } = makeRectMask(w, h, 40, 40, 79, 79);
  const feathered = featherMaskBuffer(data, w, h, 4, bounds);
  const fBounds = maskBounds(feathered, w, h);
  const fCount = countNonZero(feathered);

  // Confirm feathered edge has intermediate grayscale values (1..254)
  let intermediate = 0;
  for (let i = 0; i < feathered.length; i++) {
    if (feathered[i] > 0 && feathered[i] < 255) intermediate++;
  }
  assert.ok(intermediate > 100, 'feathered mask should contain smooth 1..254 border pixels');

  // Expand by 3px after feathering
  const expanded = expandSelectionMask(feathered, w, h, 3, fBounds);
  const eBounds = maskBounds(expanded, w, h);
  const eCount = countNonZero(expanded);
  assert.ok(eCount > fCount, `expanded pixel count (${eCount}) must exceed feathered count (${fCount})`);
  assert.equal(eBounds.minX, fBounds.minX - 3);
  assert.equal(eBounds.maxX, fBounds.maxX + 3);
  assert.equal(eBounds.minY, fBounds.minY - 3);
  assert.equal(eBounds.maxY, fBounds.maxY + 3);
  // Still preserves soft feathered gradient (not flattened to binary)
  let expandedSoft = 0;
  for (let i = 0; i < expanded.length; i++) if (expanded[i] > 0 && expanded[i] < 255) expandedSoft++;
  assert.ok(expandedSoft > 100, 'expanded feathered mask should keep smooth gradient');

  // Contract by 3px after feathering
  const contracted = contractSelectionMask(feathered, w, h, 3, fBounds);
  const cBounds = maskBounds(contracted, w, h);
  const cCount = countNonZero(contracted);
  assert.ok(cCount < fCount, `contracted pixel count (${cCount}) must be smaller than feathered count (${fCount})`);
  assert.equal(cBounds.minX, fBounds.minX + 3);
  assert.equal(cBounds.maxX, fBounds.maxX - 3);
  assert.equal(cBounds.minY, fBounds.minY + 3);
  assert.equal(cBounds.maxY, fBounds.maxY - 3);
});

test('featherMaskBuffer ROI matches full-canvas pass and runs fast on 4000x4000 canvas', () => {
  const w = 128;
  const h = 96;
  const { data, bounds } = makeRectMask(w, h, 30, 25, 70, 60);
  const full = featherMaskBuffer(data, w, h, 5);
  const roi = featherMaskBuffer(data, w, h, 5, bounds);
  assert.deepEqual(roi, full, 'ROI feathering must be bit-identical to full-canvas feathering');

  // Smooth with bounds matches smooth without bounds
  const smoothFull = smoothMaskBuffer(data, w, h, 4);
  const smoothRoi = smoothMaskBuffer(data, w, h, 4, bounds);
  assert.deepEqual(smoothRoi, smoothFull);

  // Performance check on 4000x4000 canvas with a 400x400 selection
  const bigW = 4000;
  const bigH = 4000;
  const big = makeRectMask(bigW, bigH, 1000, 1000, 1399, 1399);
  const t0 = performance.now();
  const featheredBig = featherMaskBuffer(big.data, bigW, bigH, 4, big.bounds);
  const elapsed = performance.now() - t0;
  assert.ok(featheredBig[1000 * bigW + 1000] > 0);
  assert.ok(elapsed < 400, `4K ROI feather took ${elapsed.toFixed(1)}ms, expected < 400ms`);
});

test('SelectionAdvancedPopover does not apply atelier-p4-reveal over fixed positioning', () => {
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components/workspace/SelectionAdvancedPopover.tsx'),
    'utf8',
  );
  const dialogTag = src.match(/data-selection-advanced[\s\S]*?>/)?.[0] ?? '';
  assert.ok(dialogTag.includes('fixed'), 'popover must retain fixed positioning');
  assert.ok(!dialogTag.includes('atelier-p4-reveal'), 'atelier-p4-reveal overrides fixed with position:relative');
});

function makeLayer(partial: Partial<LayerModel> & { id: string }): LayerModel {
  return {
    id: partial.id,
    canvasId: 'c1',
    parentId: partial.parentId ?? null,
    ownerId: 'u1',
    name: partial.name ?? partial.id,
    layerType: partial.layerType ?? 'raster',
    blendMode: 'normal',
    opacity: 1,
    visible: true,
    isLocked: partial.isLocked ?? false,
    isPublic: false,
    alphaLocked: false,
    isClipped: false,
    sortOrder: partial.sortOrder ?? 0,
    createdAt: 0,
  };
}

test('collectFilterTargetLayers supports multi-layer selection and folder expansion', () => {
  const l1 = makeLayer({ id: 'l1', sortOrder: 1 });
  const l2 = makeLayer({ id: 'l2', sortOrder: 2 });
  const locked = makeLayer({ id: 'locked', sortOrder: 3, isLocked: true });
  const vec = makeLayer({ id: 'vec', sortOrder: 4, layerType: 'vector' });
  const adj = makeLayer({ id: 'adj', sortOrder: 5, layerType: 'adjustment' });
  const grp = makeLayer({ id: 'grp', sortOrder: 6, layerType: 'group' });
  const child = makeLayer({ id: 'child', sortOrder: 7, parentId: 'grp' });
  const mask = makeLayer({ id: 'mask', sortOrder: 8, layerType: 'mask', parentId: 'l1' });
  const layers = [l1, l2, locked, vec, adj, grp, child, mask];

  // Single selection keeps active layer only
  assert.deepEqual(
    collectFilterTargetLayers(layers, l1, new Set(['l1']), () => true).map((l) => l.id),
    ['l1'],
  );
  assert.deepEqual(
    collectFilterTargetLayers(layers, grp, new Set(['grp']), () => true).map((l) => l.id),
    [],
  );

  // Multi-selection collects editable rasters + masks + folder children, skips locked/vector/adjustment
  const multi = collectFilterTargetLayers(
    layers,
    adj,
    new Set(['l2', 'l1', 'locked', 'vec', 'adj', 'grp', 'mask']),
    () => true,
  );
  assert.deepEqual(multi.map((l) => l.id), ['l1', 'l2', 'child', 'mask']);

  // Line-art filter excludes mask layers from multi-selection
  const lineartDef = getFilter('extractLines');
  assert.ok(lineartDef, 'extractLines filter exists');
  const multiLineart = collectFilterTargetLayers(
    layers,
    l1,
    new Set(['l1', 'l2', 'mask']),
    () => true,
    lineartDef,
  );
  assert.deepEqual(multiLineart.map((l) => l.id), ['l1', 'l2']);
});
