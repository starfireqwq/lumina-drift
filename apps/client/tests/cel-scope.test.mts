import test from 'node:test';
import assert from 'node:assert/strict';
import { counterpartIn, entryFrames, evaluateRampProgress, mixBox, mixFilterValues, resolveCelScope, spread } from '../src/engine/celScope';
import { animationDisplay, celEntriesOf } from '../src/engine/AnimationEngine';
import { mapVectorStroke } from '../src/components/workspace/tools/groupTransform';
import { celScopeStore } from '../src/components/workspace/celScopeStore';
import { evaluateEasing } from '@atelier/shared';

const layer = (id: string, parentId: string | null, sortOrder: number, over: Record<string, unknown> = {}) => ({
  id, parentId, sortOrder, name: id, layerType: 'raster', isLocked: false, isVisible: true, meta: null, ownerId: 'me', ...over,
}) as any;
const folder = layer('f', null, 0, { layerType: 'group', meta: { animation: { fps: 24 } } });
const cel = (id: string, order: number, cel: Record<string, unknown> = {}, over = {}) => layer(id, 'f', order, { meta: { cel: { hold: 1, ...cel } }, ...over });
const mine = (l: any) => l.ownerId === 'me';

test('every picked cel is changed, spread by the time it comes on screen', () => {
  const layers = [folder, cel('a', 1, { hold: 1 }), cel('b', 2, { hold: 3 }), cel('c', 3)];
  const scope = resolveCelScope(layers, 'f', ['a', 'b', 'c'], 'b', mine)!;
  assert.deepEqual(scope.targets.map((x) => [x.layerId, x.frame, x.t]), [['a', 0, 0], ['b', 1, 0.25], ['c', 4, 1]]);
  assert.deepEqual(entryFrames(celEntriesOf(layers, 'f')), [0, 1, 4]);
});

test('nothing happens with one cel, or when the active layer is not among them', () => {
  const layers = [folder, cel('a', 1), cel('b', 2), cel('c', 3), layer('bg', null, 9)];
  assert.equal(resolveCelScope(layers, 'f', ['a'], 'a', mine), null);
  assert.equal(resolveCelScope(layers, 'f', ['a', 'b'], 'c', mine), null);
  assert.equal(resolveCelScope(layers, 'f', ['a', 'b'], 'bg', mine), null);
});

test('a reused drawing is changed once, and cels outside the pick that show it are told', () => {
  const layers = [folder, cel('a', 1), cel('b', 2), cel('a2', 3, { ref: 'a' }), cel('a3', 4, { ref: 'a' })];
  const scope = resolveCelScope(layers, 'f', ['a', 'b', 'a2'], 'a', mine)!;
  assert.deepEqual(scope.targets.map((x) => x.layerId), ['a', 'b']);
  assert.deepEqual(scope.repeats.map((e) => e.id), ['a2']);
  assert.deepEqual(scope.alsoShown.map((e) => e.id), ['a3']);
  // Picked through the reuse only: still that one drawing
  assert.deepEqual(resolveCelScope(layers, 'f', ['b', 'a2', 'a3'], 'b', mine)!.targets.map((x) => x.layerId), ['b', 'a']);
});

test('locked, other painters\' and blank cels are left out and named', () => {
  const layers = [folder, cel('a', 1), cel('b', 2, {}, { isLocked: true }), cel('c', 3, {}, { ownerId: 'you' }), cel('d', 4, { ref: '' }), cel('e', 5)];
  const scope = resolveCelScope(layers, 'f', ['a', 'b', 'c', 'd', 'e'], 'a', mine)!;
  assert.deepEqual(scope.targets.map((x) => x.layerId), ['a', 'e']);
  assert.deepEqual(scope.skipped, [{ label: 'b', reason: 'locked' }, { label: 'c', reason: 'notYours' }, { label: 'd', reason: 'blank' }]);
  assert.equal(resolveCelScope([{ ...folder, isLocked: true }, ...layers.slice(1)], 'f', ['a', 'e'], 'a', mine), null);
});

test('in folder cels the layer with the same part is changed', () => {
  const group = (id: string, order: number, names: string[]) => [cel(id, order, {}, { layerType: 'group' }),
    ...names.map((name, i) => layer(`${id}.${name}`, id, i, { name }))];
  const layers = [folder, ...group('a', 1, ['colour', 'line']), ...group('b', 2, ['line', 'colour']), ...group('c', 3, ['x', 'y']), ...group('d', 4, ['x']), cel('e', 5)];
  const of = (active: string) => resolveCelScope(layers, 'f', ['a', 'b', 'c', 'd', 'e'], active, mine)!;
  assert.deepEqual(of('a.line').targets.map((x) => x.layerId), ['a.line', 'b.line', 'c.y', 'e']);
  assert.deepEqual(of('a.line').skipped, [{ label: 'd', reason: 'noMatch' }]);
  assert.deepEqual(of('a').targets.map((x) => x.layerId), ['a.colour', 'a.line', 'b.line', 'b.colour', 'c.x', 'c.y', 'd.x', 'e']);
  assert.deepEqual(of('a.line').targets.map((x) => x.celId), ['a', 'b', 'c', 'e']);
});

test('settings go evenly from the first cel to the last', () => {
  const a = { radius: 0, color: '#000000', centre: { x: 0, y: 10 }, mode: 'both', on: true };
  const b = { radius: 10, color: '#ff8000', centre: { x: 100, y: 20 }, mode: 'in', on: false };
  assert.deepEqual(mixFilterValues(a, b, 0), a);
  assert.deepEqual(mixFilterValues(a, b, 1), b);
  assert.deepEqual(mixFilterValues(a, b, 0.25, (key) => key === 'radius' ? 1 : undefined),
    { radius: 3, color: '#402000', centre: { x: 25, y: 12.5 }, mode: 'both', on: true });
  const box = mixBox({ x: 0, y: 0, width: 100, height: 50, rotation: 0 }, { x: 200, y: 0, width: 200, height: 100, rotation: 1 }, 0.5);
  assert.deepEqual(box, { x: 100, y: 0, width: 150, height: 75, rotation: 0.5 });
});

test('only some of a long run is drawn as a guide, ends included', () => {
  const picked = spread(Array.from({ length: 48 }, (_, i) => i), 12);
  assert.equal(picked.length, 12);
  assert.deepEqual([picked[0], picked[11]], [0, 47]);
  assert.deepEqual(spread([1, 2], 12), [1, 2]);
});

test('a marked layer is found again in another cel; one outside the folder stays itself', () => {
  const group = (id: string, order: number) => cel(id, order, {}, { layerType: 'group' });
  const layers = [folder, group('A', 1), group('B', 2), group('C', 3),
    layer('lineA', 'A', 1, { name: 'line' }), layer('paintA', 'A', 2, { name: 'paint' }),
    layer('paintB', 'B', 1, { name: 'paint' }), layer('lineB', 'B', 2, { name: 'line', isLocked: true }),
    layer('onlyC', 'C', 1, { name: 'other' }), layer('bg', null, 9)];
  assert.equal(counterpartIn(layers, 'f', 'lineA', 'B'), 'lineB', 'by name, locked or not');
  assert.equal(counterpartIn(layers, 'f', 'lineA', 'A'), 'lineA');
  assert.equal(counterpartIn(layers, 'f', 'lineA', 'C'), null);
  assert.equal(counterpartIn(layers, 'f', 'bg', 'B'), 'bg');
});

test('onion skin and light table cels are marked as guides, the cel itself is not', () => {
  const layers = [folder, cel('a', 1), cel('b', 2, {}, { layerType: 'group' }), layer('inB', 'b', 1), cel('c', 3), layer('bg', null, 9)];
  const onion = { enabled: true, prevFramesCount: 1, nextFramesCount: 1, opacity: 0.35, prevColor: '#ff0000', nextColor: '#00ff00' } as any;
  const at = (time: number) => new Set(animationDisplay(layers, { time, activeFolderId: 'f', onion } as any).filter((l: any) => l.guideOnly).map((l: any) => l.id));
  assert.deepEqual(at(0), new Set(['b', 'inB']));
  assert.deepEqual(at(1), new Set(['a', 'c']));
  assert.equal(animationDisplay(layers, { time: 1, activeFolderId: 'f', onion: { ...onion, enabled: false } } as any).some((l: any) => l.guideOnly), false);
});

test('a vector line follows the same move as the pixels', () => {
  const stroke = { id: 's', baseWidth: 4, anchors: [{ x: 10, y: 0, width: 2, cp1x: 12, cp1y: 0 }, { x: 20, y: 10, width: 2 }] } as any;
  const moved = mapVectorStroke(stroke, { a: 2, b: 0, c: 0, d: 2, e: 5, f: 7 } as any);
  assert.deepEqual(moved.anchors.map((p) => [p.x, p.y, p.width]), [[25, 7, 4], [45, 27, 4]]);
  assert.equal(moved.anchors[0].cp1x, 29);
  assert.equal(moved.baseWidth, 8);
});

test('gradual ramp follows linear, easeIn, easeOut, easeInOut, step and cubicBezier curves strictly', () => {
  const first = { offsetX: 0, radius: 0, color: '#000000' };
  const last = { offsetX: 100, radius: 50, color: '#ff0000' };
  const ts = [0, 0.25, 0.5, 0.75, 1];
  const vals = (curve?: Parameters<typeof evaluateRampProgress>[1]) =>
    ts.map((t) => mixFilterValues(first, last, t, (key) => (key === 'offsetX' ? { step: 0.1, min: -100, max: 100 } : { step: 0.1, min: 0, max: 100 }), curve).offsetX as number);

  const linear = vals({ easing: 'linear' });
  assert.deepEqual(linear, vals(undefined));
  assert.deepEqual(linear, [0, 25, 50, 75, 100]);

  const easeIn = vals({ easing: 'easeIn' });
  assert.ok(easeIn[1] < linear[1] && easeIn[2] < linear[2] && easeIn[3] < linear[3], `easeIn=${easeIn}`);
  assert.equal(easeIn[0], 0);
  assert.equal(easeIn[4], 100);

  const easeOut = vals({ easing: 'easeOut' });
  assert.ok(easeOut[1] > linear[1] && easeOut[2] > linear[2] && easeOut[3] > linear[3], `easeOut=${easeOut}`);

  const easeInOut = vals({ easing: 'easeInOut' });
  assert.ok(easeInOut[1] < linear[1] && Math.abs(easeInOut[2] - 50) < 0.2 && easeInOut[3] > linear[3], `easeInOut=${easeInOut}`);

  const step = vals({ easing: 'step' });
  assert.deepEqual(step, [0, 0, 0, 0, 100]);

  const bezier: [number, number, number, number] = [0.7, 0, 0.84, 0];
  const custom = vals({ easing: 'cubicBezier', bezier });
  ts.forEach((t, i) => {
    const expected = Number((Math.round(evaluateEasing(t, 'cubicBezier', bezier) * 1000) / 10).toFixed(4));
    assert.equal(custom[i], expected, `t=${t}: got ${custom[i]}, want ${expected}`);
  });
});

test('overshoot cubic bezier clamps filter bounds, hex colors and transform box dimensions safely', () => {
  const first = { radius: 0, opacity: 0, color: '#000000' };
  const last = { radius: 10, opacity: 100, color: '#ffffff' };
  const overshoot: [number, number, number, number] = [0.34, 1.56, 0.64, 1];
  const rangeOf = (key: string) => (key === 'radius' ? { step: 0.1, min: 0, max: 10 } : { step: 1, min: 0, max: 100 });
  for (const t of [0.25, 0.5, 0.75, 0.9]) {
    const mixed = mixFilterValues(first, last, t, rangeOf, { easing: 'cubicBezier', bezier: overshoot });
    assert.ok((mixed.radius as number) >= 0 && (mixed.radius as number) <= 10, `radius=${mixed.radius}`);
    assert.ok((mixed.opacity as number) >= 0 && (mixed.opacity as number) <= 100, `opacity=${mixed.opacity}`);
    assert.match(mixed.color as string, /^#[0-9a-f]{6}$/i);
  }
  const box = mixBox(
    { x: 0, y: 0, width: 100, height: 100, rotation: 0 },
    { x: 0, y: 0, width: 10, height: 10, rotation: 0 },
    0.75,
    { easing: 'cubicBezier', bezier: [0.34, 1.56, 0.64, 1] },
  );
  assert.ok(box.width >= 1 && box.height >= 1);
});

test('celScopeStore preserves curve during active pick adjustments and resets when clearing pick', () => {
  celScopeStore.pick(null, []);
  assert.equal(celScopeStore.get().easing, 'linear');
  celScopeStore.pick('f', ['a', 'b', 'c']);
  celScopeStore.setCurve({ easing: 'cubicBezier', bezier: [0.16, 1, 0.3, 1] });
  // Adjusting pick within the same multi-selection preserves curve
  celScopeStore.pick('f', ['a', 'b', 'c', 'd']);
  assert.equal(celScopeStore.get().easing, 'cubicBezier');
  assert.deepEqual(celScopeStore.get().bezier, [0.16, 1, 0.3, 1]);
  // Clearing pick resets back to linear
  celScopeStore.pick(null, []);
  assert.equal(celScopeStore.get().easing, 'linear');
  assert.equal(celScopeStore.get().bezier, undefined);
});
