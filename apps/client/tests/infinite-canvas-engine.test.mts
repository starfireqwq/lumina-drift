import assert from 'node:assert/strict';
import test from 'node:test';
import { INFINITE_WORLD_COORD_LIMIT, type LayerModel } from '@atelier/shared';
import type { Renderer } from 'pixi.js';
import { BlurSmudgeEngine } from '../src/engine/BlurSmudgeEngine.ts';
import { brushWorldBounds, clipBrushBox } from '../src/engine/BrushRenderer.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { TileEngine } from '../src/engine/TileEngine.ts';
import { forEachGutterTile, planTileGutters } from '../src/engine/layerManager/gutterPlan.ts';
import { migrateLuminaProject } from '../src/engine/LuminaProjectEngine.ts';
import { RESIZE_MAX, clampResizeSize } from '../src/utils/canvasResize.ts';
import { assertSafeCanvasSize, computeExportDimensions, EXPORT_MAX_DIMENSION } from '../src/engine/imageExportMetadata.ts';
import { decodeRawTile, resizeLayer } from '../src/engine/resizeTiles.ts';
import { resolveTileDimensions } from '../src/engine/timeLapseHelpers.ts';

test('brush boxes preserve signed coordinates and clip to the active canvas bounds', () => {
  const world = brushWorldBounds(512, 320, true);
  const fixed = brushWorldBounds(512, 320, false);
  const limit = INFINITE_WORLD_COORD_LIMIT;
  assert.deepEqual(clipBrushBox(-500, -500, -100, -100, world), { x: -500, y: -500, w: 400, h: 400 });
  assert.deepEqual(clipBrushBox(-60, -60, 60, 60, world), { x: -60, y: -60, w: 120, h: 120 });
  assert.deepEqual(clipBrushBox(-60, -60, 60, 60, fixed), { x: 0, y: 0, w: 60, h: 60 });
  assert.deepEqual(clipBrushBox(-500, -500, -100, -100, fixed), { x: 0, y: 0, w: 0, h: 0 });
  assert.deepEqual(clipBrushBox(500, 300, 600, 400, fixed), { x: 500, y: 300, w: 12, h: 20 });
  for (const x of [-20000, 20000]) for (const y of [-20000, 20000]) {
    assert.deepEqual(clipBrushBox(x, y, x + 10, y + 10, world), { x, y, w: 10, h: 10 });
  }
  assert.deepEqual(clipBrushBox(-limit - 3, limit - 2, -limit + 4, limit + 1, world),
    { x: -limit, y: limit - 2, w: 4, h: 2 });
  assert.equal(clipBrushBox(limit, 0, limit + 10, 10, world).w, 0);
});

test('blur carries the last pixel of tile (-1, -1) across the origin', () => {
  const engine = new BlurSmudgeEngine({} as Renderer, {} as TileEngine, 512, 320, true);
  const source = new Uint8Array(256 * 256 * 4);
  source[source.length - 1] = 255;
  const writes: Uint8Array[] = [];
  const layerManager = {
    readTileSync: (_id: string, col: number, row: number) => col === -1 && row === -1 ? source : null,
    writeRegion: (_id: string, x: number, y: number, w: number, h: number, pixels: Uint8Array) => {
      assert.deepEqual([x, y, w, h], [-5, -5, 10, 10]);
      writes.push(pixels);
    },
  } as unknown as LayerManager;
  const target = { layerManager, layerId: 'paint' };
  const config = { radius: 5, strength: 1 };
  assert.deepEqual(engine.applyBlurStep(target, 0, 0, config), { minX: -5, minY: -5, maxX: 5, maxY: 5 });
  assert.ok(writes[0][(5 * 10 + 5) * 4 + 3] > 0);
  engine.setInfiniteMode(false);
  assert.equal(engine.applyBlurStep(target, -60, -60, config), null);
  assert.equal(writes.length, 1);
});

const tile = (col: number, row: number) => ({
  col, row, w: 256, h: 256, slot: { page: 0, index: 0, x: 4, y: 4 },
});

test('sparse snapshots preserve signed pixels, visibility and content bounds', t => {
  const manager = new LayerManager({ render() {} } as Renderer, 512, 512, '#ffffff', false, true);
  t.after(() => manager.destroy());
  manager.setReplaying(true);
  manager.setViewportBounds({ x0: -1024, y0: -800, x1: 800, y1: 600 });
  manager.setInfiniteGridVisible(false);
  assert.equal(manager.allowFullCanvasTextures, false);
  assert.equal(manager.getContentBounds(), null);
  const layer: LayerModel = {
    id: 'ink', sortOrder: 0, canvasId: 'canvas', parentId: null, ownerId: 'artist', name: 'Ink',
    layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false,
    alphaLocked: false, clipToBelow: false, aclMode: 'owner_only', isPublic: true, createdAt: 0, updatedAt: 0,
  };
  manager.syncLayers([layer, { ...layer, id: 'hidden', isVisible: false, sortOrder: 1 }]);
  const data = new Uint8Array(256 * 256 * 4).fill(255);
  const source = { col: -2, row: -1, width: 256, height: 256, compression: 'raw' as const, data };
  manager.ingestSnapshotTiles('ink', [source, { ...source, col: 2, row: 3 }, { ...source, col: -4097 },
    { ...source, col: -30, data: new Uint8Array(data.length) }]);
  manager.ingestSnapshotTiles('hidden', [{ ...source, col: -4 }]);
  assert.deepEqual(manager.readTileSync('ink', -2, -1, 'after'), data);
  assert.deepEqual(manager.getContentBounds(), { x: -512, y: -256, width: 1280, height: 1280 });
  assert.equal(manager.getContentBounds({ includeHidden: true })?.x, -1024);
  assert.equal(manager.getContentBounds({ layerId: 'hidden' })?.width, 256);
});

test('tile buffers use the given world origin without wrapping negative indices', () => {
  const engine = Object.assign(Object.create(TileEngine.prototype) as TileEngine,
    { canvasWidth: 256, canvasHeight: 256, tileSize: 256, infiniteMode: true });
  const data = new Uint8Array(256 * 256 * 4).fill(123);
  assert.deepEqual(engine.extractTileFromBuffer(data, -2, -1, 'raw', { x: -512, y: -256 }).data, data);
  assert.deepEqual(engine.extractTileFromBuffer(data, -2, -1, 'raw').data, new Uint8Array(data.length));
  assert.equal(engine.getDirtyTilesForBounds(-1, -1, 0, 0).length, 4);
});

test('gutter copies on both sides of each axis and at the diagonal', () => {
  for (const [col, row, dc, dr] of [[-1, 0, 1, 0], [0, 0, -1, 0], [0, -1, 0, 1], [0, 0, 0, -1], [-1, -1, 1, 1]]) {
    const other = tile(col + dc, row + dr);
    const plan = planTileGutters(tile(col, row), 2, 2, 1,
      (c, r) => c === other.col && r === other.row ? other : undefined, true);
    const edge = plan.find(p => p.dc === dc && p.dr === dr);
    assert.ok(edge && edge.kind === 'copy');
    assert.equal(edge.writes[0].source?.slot, other.slot);
    assert.equal(edge.writes[0].source?.rect.x, other.slot.x + (dc < 0 ? 255 : 0));
    assert.equal(edge.writes[0].source?.rect.y, other.slot.y + (dr < 0 ? 255 : 0));
  }
});

test('fixed origin and outer signed limits clamp only exterior neighbors', () => {
  for (const [origin, infinite] of [[0, false], [-4096, true]] as const) {
    const plan = planTileGutters(tile(origin, origin), 2, 2, 1, tile, infinite);
    assert.equal(plan.filter(p => p.kind === 'clamp').length, 5);
    assert.equal(plan.filter(p => p.kind === 'copy').length, 3);
  }
  const visits = (origin: number, infinite = false) => {
    const seen: number[][] = [];
    forEachGutterTile(origin, origin, 2, 2, (c, r) => seen.push([c, r]), infinite);
    return seen;
  };
  assert.deepEqual(visits(0), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  assert.equal(visits(0, true).length, 9);
  assert.equal(visits(4095, true).length, 4);
});

test('migration preserves signed export frames and v3 while retaining legacy defaults', () => {
  const exportFrame = { x: -4096, y: -256, width: 2048, height: 32768 };
  const meta = migrateLuminaProject({ pixelEncoding: 'ltiles-v3',
    canvas: { canvasMode: 'infinite', exportFrame, width: 40000, height: 32768 } });
  assert.equal(meta.pixelEncoding, 'ltiles-v3');
  assert.equal(meta.canvas.canvasMode, 'infinite');
  assert.deepEqual(meta.canvas.exportFrame, exportFrame);
  assert.deepEqual([meta.canvas.width, meta.canvas.height], [32768, 32768]);
  const old = migrateLuminaProject({ pixelEncoding: 'ltiles-v2', canvas: { width: 1 } });
  assert.equal(old.pixelEncoding, 'ltiles-v2');
  assert.equal(old.canvas.width, 64);
  assert.equal(old.canvas.canvasMode ?? 'fixed', 'fixed');
});

test('32K documents and export metadata are independent of 2D backing-store limits', () => {
  assert.equal(RESIZE_MAX, 32768);
  assert.equal(EXPORT_MAX_DIMENSION, 32768);
  assert.equal(clampResizeSize(40000), 32768);
  for (const width of [2048, 32768]) {
    const result = computeExportDimensions({ sourceWidth: width, sourceHeight: 32768, sourceDpi: 300,
      mode: 'scale', scalePercent: 100, targetWidthValue: width, targetHeightValue: 32768, unit: 'px', targetDpi: 300 });
    assert.deepEqual([result.width, result.height], [width, 32768]);
    assert.throws(() => assertSafeCanvasSize(width, 32768), RangeError);
  }
  assert.throws(() => assertSafeCanvasSize(20000, 20000), RangeError);
  assert.doesNotThrow(() => assertSafeCanvasSize(2048, 32767));
  assert.doesNotThrow(() => assertSafeCanvasSize(2000, 32000));
});

test('negative tiles translate byte-for-byte into the fixed canvas', () => {
  const data = Uint8Array.from({ length: 256 * 256 * 4 }, (_, i) => (i * 13 + (i >> 10)) & 255);
  const source = { col: -2, row: -1, width: 256, height: 256, compression: 'raw' as const, data };
  const result = resizeLayer({ layer: { layerId: 'ink', name: 'ink', tiles: [source, { ...source, col: -3 }] },
    move: { offsetX: 512, offsetY: 256 }, width: 256, height: 256 });
  assert.equal(result.tiles?.length, 1);
  const output = result.tiles![0];
  assert.deepEqual([output.col, output.row], [0, 0]);
  assert.deepEqual(decodeRawTile(output), data);
  assert.deepEqual(resolveTileDimensions(source, 256, 256, true), { x: -512, y: -256, width: 256, height: 256 });
  assert.equal(resolveTileDimensions(source, 256, 256, false), null);
});
