import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_INBETWEENS, moveSpacingStop, normalizeCelSpacing, planSpacing, resampleSpacing, SPACING_EASES, spacingEaseOf,
  spacingPathPoints, spacingStops,
} from '@atelier/shared';
import { buildXSheetRows, celEntriesOf, spacingOfEntry, spacingSegment } from '../src/engine/AnimationEngine';

const gaps = (s: number[]) => [0, ...s, 1].slice(1).map((v, i) => v - [0, ...s, 1][i]);
const cel = (id: string, keep = false, hold = 2) => ({ id, keep, hold });

test('the ready-made spacings', () => {
  assert.deepEqual(spacingStops('even', 3), [0.25, 0.5, 0.75]);
  const out = gaps(spacingStops('slowOut', 4)), into = gaps(spacingStops('slowIn', 4)), both = gaps(spacingStops('slowBoth', 4));
  assert.ok(out.every((g, i) => i === 0 || g > out[i - 1]), 'starts slowly');
  assert.ok(into.every((g, i) => i === 0 || g < into[i - 1]), 'ends slowly');
  assert.ok(both[2] > both[0] && both[2] > both[4]);
  for (const ease of SPACING_EASES) for (let n = 1; n <= MAX_INBETWEENS; n++) {
    const s = spacingStops(ease, n);
    assert.equal(s.length, n);
    assert.ok(gaps(s).every((g) => g > 0.0085), `${ease} ${n}`);
  }
  assert.equal(spacingEaseOf(spacingStops('slowIn', 5)), 'slowIn');
  assert.equal(spacingEaseOf([0.1, 0.2, 0.9]), null);
});

test('a dragged stop stays between its neighbours', () => {
  assert.deepEqual(moveSpacingStop([0.25, 0.5, 0.75], 1, 0.6), [0.25, 0.6, 0.75]);
  assert.deepEqual(moveSpacingStop([0.25, 0.5, 0.75], 1, 5), [0.25, 0.74, 0.75]);
  assert.deepEqual(moveSpacingStop([0.25, 0.5, 0.75], 0, -1), [0.01, 0.5, 0.75]);
});

test('another number of drawings keeps the character of the spacing', () => {
  assert.deepEqual(resampleSpacing(spacingStops('slowOut', 3), 5), spacingStops('slowOut', 5));
  const s = resampleSpacing([0.1, 0.2, 0.9], 7);
  assert.equal(s.length, 7);
  assert.deepEqual([s[1], s[3], s[5]], [0.1, 0.2, 0.9]);
});

test('what a file holds is cleaned', () => {
  assert.equal(normalizeCelSpacing(null), null);
  assert.equal(normalizeCelSpacing({ stops: [] }), null);
  assert.deepEqual(normalizeCelSpacing({ stops: [0.8, 'x', 0.2, NaN], hold: 2.4, path: [{ x: 1, y: 2 }] }), { stops: [0.2, 0.8], hold: 2 });
  assert.equal(normalizeCelSpacing({ stops: Array(99).fill(0.5) })!.stops.length, MAX_INBETWEENS);
});

test('positions along the path are measured along it', () => {
  const straight = spacingPathPoints([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }], [0.25, 0.5]);
  assert.ok(Math.abs(straight[0].x - 25) < 0.01 && Math.abs(straight[1].x - 50) < 0.01);
  const path: [any, any, any] = [{ x: 0, y: 0 }, { x: 90, y: 60 }, { x: 100, y: 0 }];
  const p = [path[0], ...spacingPathPoints(path, [0.25, 0.5, 0.75]), path[2]];
  assert.equal(p.length, 5);
  const start = spacingPathPoints(path, [0, 1]);
  assert.ok(Math.hypot(start[1].x - 100, start[1].y) < 1e-6);
});

test('an empty segment gets its cels and the second key stays on its frame', () => {
  const plan = planSpacing(12, [], { stops: spacingStops('even', 3) })!;
  assert.deepEqual(plan, { cels: [null, null, null], remove: [], holds: [3, 3, 3, 3], before: 12, after: 12 });
  assert.deepEqual(planSpacing(11, [], { stops: spacingStops('even', 3) })!.holds, [3, 3, 3, 2]);
  assert.deepEqual(planSpacing(1, [], { stops: spacingStops('even', 3) })!.holds, [1, 1, 1, 1], 'too short: grows');
  const fixed = planSpacing(1, [], { stops: spacingStops('even', 3), hold: 2 })!;
  assert.deepEqual([fixed.holds, fixed.after], [[2, 2, 2, 2], 8]);
});

test('drawn cels are kept, on the nearest stop, and never removed', () => {
  const more = planSpacing(2, [cel('a'), cel('b', true), cel('c')], { stops: spacingStops('even', 5) }, [0.25, 0.5, 0.75])!;
  assert.deepEqual(more.cels, ['a', null, 'b', 'c', null]);
  assert.deepEqual(more.remove, []);
  const fewer = planSpacing(2, [cel('a'), cel('b', true), cel('c')], { stops: [0.5] }, [0.25, 0.5, 0.75])!;
  assert.deepEqual([fewer.cels, fewer.remove], [['b'], ['a', 'c']]);
  assert.equal(planSpacing(2, [cel('a', true), cel('b', true)], { stops: [0.5] }), null);
  const same = planSpacing(3, [cel('a', true, 3), cel('b', false, 3)], { stops: [0.1, 0.9] }, [0.3, 0.6])!;
  assert.deepEqual([same.cels, same.remove, same.holds], [['a', 'b'], [], [3, 3, 3]]);
});

test('whatever is there: order kept, nothing drawn lost, one cel for each stop', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 4000; k++) {
    const between = Array.from({ length: Math.floor(rnd() * 8) }, (_, i) => cel(`c${i}`, rnd() < 0.4, 1 + Math.floor(rnd() * 4)));
    const n = 1 + Math.floor(rnd() * 9), key = 1 + Math.floor(rnd() * 6);
    const plan = planSpacing(key, between, { stops: resampleSpacing([0.1 + rnd() * 0.3, 0.6 + rnd() * 0.3], n), ...(rnd() < 0.5 ? { hold: 2 } : {}) });
    const drawn = between.filter((c) => c.keep).map((c) => c.id);
    if (drawn.length > n) { assert.equal(plan, null); continue; }
    assert.equal(plan!.cels.length, n);
    const used = plan!.cels.filter((c): c is string => c !== null);
    assert.deepEqual(used, [...used].sort(), 'order');
    assert.ok(drawn.every((id) => used.includes(id)));
    assert.deepEqual([...used, ...plan!.remove].sort(), between.map((c) => c.id).sort());
    assert.equal(plan!.holds.reduce((a, b) => a + b, 0), plan!.after);
    assert.ok(plan!.holds.every((h) => h >= 1));
  }
});

const layer = (id: string, sortOrder: number, cel?: object) => ({ id, name: id, parentId: 'f', layerType: 'raster', sortOrder, ownerId: 'u', isVisible: true, meta: cel ? { cel } : null }) as any;
const track = (...cels: Array<[string, object?]>) => celEntriesOf(cels.map(([id, c], i) => layer(id, i + 1, c)), 'f');

test('the pair of keys around a cel', () => {
  const e = track(['a', { mark: 'key' }], ['m', { mark: 'inbetween' }], ['x', { ref: '' }], ['b'], ['c']);
  const ids = (s: ReturnType<typeof spacingSegment>) => s && [s.first.id, s.second.id, s.between.map((v) => v.id).join()];
  for (const from of ['a', 'm', 'x']) assert.deepEqual(ids(spacingSegment(e, from)), ['a', 'b', 'm,x']);
  assert.deepEqual(ids(spacingSegment(e, 'b')), ['b', 'c', '']);
  assert.equal(spacingSegment(e, 'c'), null, 'no key after the last');
  assert.deepEqual(ids(spacingSegment(e, 'c', 'a')), ['a', 'c', 'm,x,b'], 'two picked by hand, in any order');
  assert.equal(spacingSegment(e, 'a', 'x'), null);
  assert.equal(spacingSegment(e, 'gone'), null);
});

test('each in-between finds its stop, on the X-sheet too', () => {
  const e = track(['a', { spacing: { stops: [0.2, 0.7] }, hold: 2 }], ['m', { mark: 'inbetween', hold: 2 }], ['n', { mark: 'inbetween' }], ['o', { mark: 'inbetween' }], ['b']);
  assert.deepEqual(['a', 'm', 'n', 'o', 'b', null].map((id) => spacingOfEntry(e, id)?.stop), [null, 0.2, 0.7, undefined, undefined, undefined]);
  const rows = buildXSheetRows([{ folderId: 'f', name: 'f', entries: e } as any], 8, 24);
  assert.deepEqual(rows.map((r) => r.cells[0].stop), [undefined, undefined, 0.2, undefined, 0.7, undefined, undefined, undefined]);
});
