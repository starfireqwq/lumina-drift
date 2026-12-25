import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix } from 'pixi.js';
import { onWholePixels, paintedRows, placedBounds, TransformCarry } from '../src/components/workspace/tools/transformCarry';
import { footprint, halvings, kernelWeight, sourceRectFor } from '../src/engine/resample';
import { normalizeLiveLayerMeta } from '@atelier/shared';

const picture = (width: number, height: number) => ({ width, height }) as HTMLCanvasElement;
const numbers = (m: Matrix) => [m.a, m.b, m.c, m.d, m.tx, m.ty].map((v) => Math.round(v * 1e6) / 1e6);

test('ten turns in a row draw the first picture once, turned by the sum', () => {
  const carry = new TransformCarry(() => 1e6);
  const original = picture(100, 60);
  let version = 1;
  for (let i = 0; i < 10; i++) {
    const lifted = i ? picture(104 + i, 70 + i) : original;
    carry.lift('a', version, { x: 200 + i / 2, y: 150 }, false);
    // Turned by 3° about (200, 150)
    const turn = new Matrix().translate(-200, -150).rotate(Math.PI / 60).translate(200, 150);
    const at = turn.apply({ x: 200 + i / 2, y: 150 });
    const { source, place } = carry.resolve('a', lifted, new Matrix(turn.a, turn.b, turn.c, turn.d, at.x, at.y));
    assert.equal(source, original);
    version += 3;
    carry.keep('a', source, place, version);
    if (i === 9) assert.deepEqual(numbers(place), numbers(new Matrix().rotate(Math.PI / 6).translate(200, 150)));
  }
});

test('anything else done to the layer ends the run, and the next one starts at once', () => {
  const carry = new TransformCarry(() => 1e6);
  const first = picture(10, 10), painted = picture(12, 12);
  carry.lift('a', 1, { x: 5, y: 5 }, false);
  carry.keep('a', first, new Matrix(), 2);
  carry.lift('a', 3, { x: 5, y: 5 }, false);
  assert.equal(carry.resolve('a', painted, new Matrix()).source, painted);
  carry.keep('a', painted, new Matrix(), 4);
  carry.lift('a', 4, { x: 5, y: 5 }, false);
  assert.equal(carry.resolve('a', picture(9, 9), new Matrix()).source, painted, 'the run after a stale one is kept too');
});

test('a selected part or a paste never stands in for the whole layer', () => {
  const carry = new TransformCarry(() => 1e6);
  carry.lift('a', 1, { x: 5, y: 5 }, true);
  carry.keep('a', picture(4, 4), new Matrix(), 2);
  assert.equal(carry.size, 0);
  carry.keep('a', picture(4, 4), new Matrix(), 2);
  assert.equal(carry.size, 0);
});

test('saving the before state does not end a run, painting before it does', () => {
  const carry = new TransformCarry(() => 1e6);
  let version = 2;
  carry.lift('a', 1, { x: 5, y: 5 }, false);
  carry.keep('a', picture(4, 4), new Matrix(), 2);
  carry.through('a', () => version, () => { version++; });
  carry.dropStale(() => version);
  assert.equal(carry.size, 1);
  version++;
  carry.through('a', () => version, () => { version++; });
  carry.dropStale(() => version);
  assert.equal(carry.size, 0);
});

test('the oldest originals go when memory is short', () => {
  const carry = new TransformCarry(() => 250);
  for (const id of ['a', 'b', 'c']) {
    carry.lift(id, 1, { x: 0, y: 0 }, false);
    carry.keep(id, picture(10, 10), new Matrix(), 1);
  }
  assert.equal(carry.size, 2);
  carry.lift('a', 1, { x: 0, y: 0 }, false);
  const lifted = picture(10, 10);
  assert.equal(carry.resolve('a', lifted, new Matrix()).source, lifted);
});

test('moves, flips and quarter turns land on whole pixels; others are left alone', () => {
  assert.deepEqual(numbers(onWholePixels(new Matrix(1, 0, 0, 1, 20.3, 9.9), 5, 4)), [1, 0, 0, 1, 20.5, 10]);
  assert.deepEqual(numbers(onWholePixels(new Matrix(0, 1, -1, 0, 20, 10), 5, 4)), [0, 1, -1, 0, 20, 10.5]);
  const scaled = new Matrix(1.5, 0, 0, 1.5, 20.3, 9.9);
  assert.equal(onWholePixels(scaled, 5, 4), scaled);
});

test('the box follows what is painted, not the empty corners', () => {
  const data = new Uint8ClampedArray(6 * 4 * 4);
  for (const [x, y] of [[1, 1], [4, 1], [2, 2]]) data[(y * 6 + x) * 4 + 3] = 9;
  const rows = paintedRows(data, 6, 4);
  assert.deepEqual([...rows.slice(2, 6)], [1, 4, 2, 2]);
  assert.deepEqual(placedBounds(rows, 6, 4, new Matrix(1, 0, 0, 1, 3, 2)), { minX: 1, minY: 1, maxX: 5, maxY: 3 });
  assert.deepEqual(placedBounds(rows, 6, 4, new Matrix(0.1, 0, 0, 0.1, 100, 100)), { minX: 99.8, minY: 99.9, maxX: 100.2, maxY: 100.1 });
  assert.equal(placedBounds(paintedRows(new Uint8ClampedArray(16), 2, 2), 2, 2, new Matrix()), null);
});

test('kernels: one at the point, nothing at the neighbours, wider when shrinking', () => {
  for (const kind of ['linear', 'cubic', 'sharp'] as const) {
    assert.equal(kernelWeight(kind, 0), 1);
    for (const d of [1, 2, 3, 4]) assert.ok(Math.abs(kernelWeight(kind, d)) < 1e-12);
  }
  assert.deepEqual(footprint([1, 0, 0, 1, 0, 0]), { x: 1, y: 1 });
  assert.deepEqual(footprint([4, 0, 0, 0.5, 0, 0]), { x: 4, y: 1 });
  assert.deepEqual([1, 8, 9, 33].map(halvings), [0, 0, 1, 3]);
  const r = sourceRectFor({ x: 10, y: 10, w: 20, h: 20 }, [2, 0, 0, 1, 0, 0], 'cubic');
  assert.deepEqual(r, { x: 15, y: 7, w: 50, h: 26 });
});

test('a live transform remembers how its pixels are weighed; old ones stay as they were', () => {
  const live = (extra: object) => normalizeLiveLayerMeta({ kind: 'transform', bake: { fingerprint: 'x' }, params: { sourceId: 'src', steps: [{ kind: 'affine', matrix: [1, 0, 0, 1, 2, 3] }], ...extra } });
  const kindOf = (l: ReturnType<typeof live>) => (l?.kind === 'transform' ? l.params.resample : 'none');
  assert.equal(kindOf(live({ resample: 'sharp' })), 'sharp');
  assert.equal(kindOf(live({ resample: 'other' })), undefined);
  assert.ok(!('resample' in (live({}) as { params: object }).params));
});
