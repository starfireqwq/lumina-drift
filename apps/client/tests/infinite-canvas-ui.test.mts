import assert from 'node:assert/strict';
import test from 'node:test';
import { INFINITE_WORLD_COORD_LIMIT as LIMIT } from '@atelier/shared';
import { computeInfiniteNavigatorBounds, type WorldRect } from '../src/utils/navigatorMath.ts';
import {
  computeConvertToFixedParams, normalizeExportFrame, readInfiniteToolbarExpanded, writeInfiniteToolbarExpanded,
} from '../src/components/workspace/InfiniteCanvasControls.tsx';

test('infinite toolbar starts collapsed and remembers both states', () => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  };
  assert.equal(readInfiniteToolbarExpanded(storage), false);
  for (const expanded of [true, false]) {
    writeInfiniteToolbarExpanded(expanded, storage);
    assert.equal(items.get('infinite-toolbar-expanded'), String(expanded));
    assert.equal(readInfiniteToolbarExpanded(storage), expanded);
  }
  items.set('infinite-toolbar-expanded', 'invalid');
  assert.equal(readInfiniteToolbarExpanded(storage), false);
});

test('infinite toolbar tolerates missing or inaccessible storage', () => {
  const denied = () => { throw new Error('Storage unavailable'); };
  assert.equal(readInfiniteToolbarExpanded(), false);
  assert.equal(readInfiniteToolbarExpanded(null), false);
  assert.equal(readInfiniteToolbarExpanded({ getItem: denied }), false);
  assert.doesNotThrow(() => writeInfiniteToolbarExpanded(true));
  assert.doesNotThrow(() => writeInfiniteToolbarExpanded(false, null));
  assert.doesNotThrow(() => writeInfiniteToolbarExpanded(true, { setItem: denied }));
});

function contains(rect: WorldRect, x: number, y: number) {
  assert.ok(rect.x < x && x < rect.x + rect.width);
  assert.ok(rect.y < y && y < rect.y + rect.height);
}

test('empty map has a padded fallback centered on the origin', () => {
  const rect = computeInfiniteNavigatorBounds(null, [], 2048, 1024);
  assert.ok(rect.width > 2048 && rect.height > 1024);
  assert.equal(rect.x + rect.width / 2, 0);
  assert.equal(rect.y + rect.height / 2, 0);
});

test('negative quadrant and origin remain visible together', () => {
  const rect = computeInfiniteNavigatorBounds({ x: -7000, y: -6000, width: 256, height: 512 }, [], 2048, 2048);
  contains(rect, -7000, -6000);
  contains(rect, 0, 0);
});

test('all four quadrants have a safety margin', () => {
  const rect = computeInfiniteNavigatorBounds({ x: -20000, y: -20000, width: 40000, height: 40000 }, [], 2048, 2048);
  for (const x of [-20000, 20000]) for (const y of [-20000, 20000]) contains(rect, x, y);
  assert.equal(rect.width, 52000);
});

test('viewport corners beyond the artwork expand the map', () => {
  const points = [{ x: 80, y: -4000 }, { x: 9000, y: -10 }, { x: 8920, y: 2500 }, { x: 0, y: -1490 }];
  const rect = computeInfiniteNavigatorBounds({ x: -5000, y: 0, width: 640, height: 480 }, points, 2048, 2048);
  for (const p of points) contains(rect, p.x, p.y);
  contains(rect, -5000, 480);
});

test('frame coordinates and dimensions are rounded and bounded', () => {
  assert.deepEqual(normalizeExportFrame({ x: -LIMIT - 5, y: LIMIT + 10, width: 99999, height: 0 }),
    { x: -LIMIT, y: LIMIT, width: 32768, height: 64 });
  assert.deepEqual(normalizeExportFrame({ x: -45.8, y: 9.3, width: 100.6, height: 300.1 }),
    { x: -46, y: 9, width: 101, height: 300 });
});

test('conversion translates the world origin and pads every edge', () => {
  const target = { x: -900, y: -321, width: 1920, height: 1080 };
  assert.deepEqual(computeConvertToFixedParams(target), { width: 1920, height: 1080, offsetX: 900, offsetY: 321 });
  assert.deepEqual(computeConvertToFixedParams(target, 64), { width: 2048, height: 1208, offsetX: 964, offsetY: 385 });
  assert.deepEqual(computeConvertToFixedParams({ x: 5.8, y: -89.3, width: 40000, height: 1 }),
    { width: 32768, height: 64, offsetX: -6, offsetY: 89 });
});
