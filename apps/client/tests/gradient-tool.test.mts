import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TileData } from '@atelier/shared';
import {
  addGradientStop,
  applyEdgeMode,
  buildGradientCss,
  defaultGradientConfig,
  deleteCustomToolGradient,
  GRADIENT_TOOL_PRESETS,
  loadCustomToolGradients,
  removeGradientStop,
  resolveGradientStops,
  reverseGradientStops,
  saveCustomToolGradient,
  snapGradientEndpoint,
  updateGradientStop,
} from '../src/engine/gradientTool.ts';
import { paintGradientTiles } from '../src/engine/rasterToolPixels.ts';
import { createSubToolStore, SUB_TOOL_STORAGE_KEY } from '../src/components/workspace/subToolStore.ts';
import { findCategory } from '../src/components/workspace/toolCatalog.tsx';

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeSolidTile(width: number, height: number, r: number, g: number, b: number, a: number): TileData {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { col: 0, row: 0, width, height, compression: 'raw', data, byteLength: data.byteLength };
}

test('gradient catalog provides concise built-in presets including gradient eraser and migrates legacy storage', () => {
  const category = findCategory('gradient');
  assert.ok(category);
  assert.equal(category.defaultSubToolId, 'gradient_fg_to_trans');
  assert.equal(category.subTools.length, GRADIENT_TOOL_PRESETS.length);
  const ids = category.subTools.map((s) => s.id);
  assert.ok(ids.includes('gradient_fg_to_trans'));
  assert.ok(ids.includes('gradient_fg_to_bg'));
  assert.ok(ids.includes('gradient_eraser'));

  const eraserPreset = defaultGradientConfig('gradient_eraser');
  assert.equal(eraserPreset.blendMode, 'erase');
  assert.equal(eraserPreset.stops[0].opacity, 1);
  assert.equal(eraserPreset.stops[1].opacity, 0);

  // Legacy saved state with activeSubToolId: 'gradient' migrates cleanly to gradient_fg_to_trans
  const storage = makeMemoryStorage({
    [SUB_TOOL_STORAGE_KEY]: JSON.stringify({
      activeCategoryId: 'gradient',
      activeSubToolId: 'gradient',
      lastSubToolByCategory: { gradient: 'gradient' },
      paramsBySubTool: { gradient: { gradientType: 'radial' } },
    }),
  });
  const store = createSubToolStore(storage);
  assert.equal(store.getState().activeSubToolId, 'gradient_fg_to_trans');
  assert.equal(store.getSubToolParams('gradient_fg_to_trans').gradientType, 'radial');
  assert.equal(store.getSubToolParams('gradient_fg_to_trans').gradientConfig?.shape, 'radial');
});

test('multi-stop editing: add, move, update colour/opacity, reverse, and minimum 2-stop guard', () => {
  const initial = defaultGradientConfig('gradient_fg_to_bg').stops;
  assert.equal(initial.length, 2);

  // Cannot delete below 2 stops
  assert.equal(removeGradientStop(initial, initial[0].id).length, 2);

  // Add stop at 50% between #ff0000 and #0000ff -> interpolated midpoint #800080
  const { stops: withMid, addedId } = addGradientStop(initial, 0.5, '#ff0000', '#0000ff');
  assert.equal(withMid.length, 3);
  const added = withMid.find((s) => s.id === addedId);
  assert.ok(added);
  assert.equal(added.colorSource, 'custom');
  assert.equal(added.color, '#800080');
  assert.equal(added.opacity, 1);

  // Update stop position, opacity, and colour
  const edited = updateGradientStop(withMid, addedId, { offset: 0.25, opacity: 0.5, color: '#00ff00' });
  assert.equal(edited[1].id, addedId);
  assert.equal(edited[1].offset, 0.25);
  assert.equal(edited[1].opacity, 0.5);

  // Reverse flips offsets cleanly
  const reversed = reverseGradientStops(edited);
  assert.equal(reversed[1].id, addedId);
  assert.ok(Math.abs(reversed[1].offset - 0.75) < 1e-6);

  // Delete middle stop brings count back to 2
  const deleted = removeGradientStop(reversed, addedId);
  assert.equal(deleted.length, 2);

  // CSS helper reflects live fg/bg colours and erase mode
  const css = buildGradientCss(initial, '#112233', '#445566', false);
  assert.ok(css.includes('rgba(17, 34, 51, 1) 0%'));
  assert.ok(css.includes('rgba(68, 85, 102, 1) 100%'));
  const eraseCss = buildGradientCss(defaultGradientConfig('gradient_eraser').stops, '#112233', '#445566', true);
  assert.ok(eraseCss.includes('rgba(255, 255, 255, 1) 0%'));
  assert.ok(eraseCss.includes('rgba(255, 255, 255, 0) 100%'));
});

test('paintGradientTiles renders multi-stop linear, radial, ellipse, edge modes, and gradient eraser accurately', () => {
  // 1. Multi-stop opaque linear replace: red -> green -> blue across x=0..100
  const baseTile = makeSolidTile(100, 10, 0, 0, 0, 0);
  const rgbStops = resolveGradientStops(
    [
      { id: 'a', offset: 0, colorSource: 'custom', color: '#ff0000', opacity: 1 },
      { id: 'b', offset: 0.5, colorSource: 'custom', color: '#00ff00', opacity: 1 },
      { id: 'c', offset: 1, colorSource: 'custom', color: '#0000ff', opacity: 1 },
    ],
    '#000000',
    '#ffffff',
  );
  const [lin] = paintGradientTiles([baseTile], {
    rays: [{ start: { x: 0, y: 5 }, end: { x: 100, y: 5 } }],
    type: 'linear',
    stops: rgbStops,
    edgeMode: 'clamp',
    blendMode: 'normal',
    opacity: 1,
    tileSize: 256,
    canvasWidth: 100,
    replace: true,
  });
  const linData = lin.data as Uint8Array;
  // x=0 -> red, x=50 -> green, x=99 -> blue
  const pxAt = (buf: Uint8Array, w: number, x: number, y: number) => {
    const o = (y * w + x) * 4;
    return [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]];
  };
  assert.ok(pxAt(linData, 100, 0, 5)[0] > 245 && pxAt(linData, 100, 0, 5)[1] < 10);
  assert.ok(pxAt(linData, 100, 50, 5)[1] > 245 && pxAt(linData, 100, 50, 5)[0] < 10);
  assert.ok(pxAt(linData, 100, 99, 5)[2] > 245 && pxAt(linData, 100, 99, 5)[1] < 10);

  // 2. Gradient Eraser smoothly erases an opaque layer from 100% erased (x=0) to untouched (x=100)
  const painted = makeSolidTile(100, 10, 200, 100, 50, 255);
  const eraserStops = resolveGradientStops(defaultGradientConfig('gradient_eraser').stops, '#000000', '#ffffff');
  const [erased] = paintGradientTiles([painted], {
    rays: [{ start: { x: 0, y: 5 }, end: { x: 100, y: 5 } }],
    type: 'linear',
    stops: eraserStops,
    edgeMode: 'clamp',
    blendMode: 'erase',
    opacity: 1,
    tileSize: 256,
    canvasWidth: 100,
  });
  const eData = erased.data as Uint8Array;
  assert.ok(pxAt(eData, 100, 0, 5)[3] <= 3, 'start of gradient eraser should erase to ~0 alpha');
  const midPx = pxAt(eData, 100, 50, 5);
  const midA = midPx[3];
  assert.ok(midA >= 120 && midA <= 136, `midpoint alpha should be ~128, got ${midA}`);
  // Premultiplied RGBA invariant: RGB channels scale down with alpha so erased edges never glow
  assert.ok(midPx[0] <= midA && midPx[1] <= midA && midPx[2] <= midA, `erased pixel must stay premultiplied, got ${midPx}`);
  assert.ok(midPx[0] >= 90 && midPx[0] <= 110, `erased red should premultiply to ~100, got ${midPx[0]}`);
  assert.ok(pxAt(eData, 100, 99, 5)[3] >= 250, 'end of gradient eraser should stay ~opaque');

  // 3. Alpha lock blocks gradient eraser completely
  const [lockedErased] = paintGradientTiles([painted], {
    rays: [{ start: { x: 0, y: 5 }, end: { x: 100, y: 5 } }],
    type: 'linear',
    stops: eraserStops,
    edgeMode: 'clamp',
    blendMode: 'erase',
    alphaLocked: true,
    opacity: 1,
    tileSize: 256,
    canvasWidth: 100,
  });
  assert.equal(pxAt(lockedErased.data as Uint8Array, 100, 0, 5)[3], 255);

  // 4. Ellipse shape is 2x wider along major axis than minor axis
  const sqTile = makeSolidTile(100, 100, 0, 0, 0, 0);
  const bwStops = resolveGradientStops(
    [
      { id: 'a', offset: 0, colorSource: 'custom', color: '#ffffff', opacity: 1 },
      { id: 'b', offset: 1, colorSource: 'custom', color: '#000000', opacity: 1 },
    ],
    '#000000',
    '#ffffff',
  );
  const [ell] = paintGradientTiles([sqTile], {
    rays: [{ start: { x: 50, y: 50 }, end: { x: 90, y: 50 } }], // horizontal major radius = 40, minor radius = 20
    type: 'ellipse',
    stops: bwStops,
    edgeMode: 'clamp',
    blendMode: 'normal',
    opacity: 1,
    tileSize: 256,
    canvasWidth: 100,
    replace: true,
  });
  const ellData = ell.data as Uint8Array;
  // At (70, 50): u=20/40=0.5 -> ~50% gray; at (50, 70): v=20/20=1.0 -> black (0)!
  const alongMajor = pxAt(ellData, 100, 70, 50)[0];
  const alongMinor = pxAt(ellData, 100, 50, 70)[0];
  assert.ok(alongMajor >= 115 && alongMajor <= 140, `major midpoint expected ~128, got ${alongMajor}`);
  assert.ok(alongMinor <= 10, `minor edge expected ~0, got ${alongMinor}`);

  // 5. Edge modes math
  assert.equal(applyEdgeMode(-0.2, 'clamp'), 0);
  assert.equal(applyEdgeMode(1.4, 'clamp'), 1);
  assert.ok(Math.abs((applyEdgeMode(1.25, 'repeat') ?? 0) - 0.25) < 1e-6);
  assert.ok(Math.abs((applyEdgeMode(1.25, 'mirror') ?? 0) - 0.75) < 1e-6);
  assert.equal(applyEdgeMode(-0.01, 'none'), null);
  assert.equal(applyEdgeMode(1.01, 'none'), null);
});

test('custom gradient tool presets persist and angle snap works cleanly', () => {
  const storage = makeMemoryStorage();
  const cfg = defaultGradientConfig('gradient_sunset');
  const saved = saveCustomToolGradient('Warm Dusk', cfg, storage);
  assert.equal(saved.length, 1);
  assert.equal(loadCustomToolGradients(storage)[0].name, 'Warm Dusk');
  assert.equal(deleteCustomToolGradient(saved[0].id, storage).length, 0);

  const snapped = snapGradientEndpoint({ x: 100, y: 100 }, { x: 200, y: 112 }, 45);
  assert.ok(Math.abs(snapped.y - 100) < 1e-4);
  assert.ok(snapped.x > 200);
});
