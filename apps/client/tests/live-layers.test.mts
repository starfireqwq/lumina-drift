import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiveFingerprintBuilder, liveArrayOffsets, liveFingerprintsMatch, liveSourceProblem, normalizeLiveLayerMeta, normalizeRelativePath,
} from '@atelier/shared';
import { composeCloneTile, contentBounds, planClone, tileKeyOf, type TileGrid } from '../src/engine/liveLayer/liveClone.ts';
import {
  appendStep, applyAffine, invertAffine, multiplyAffine, stepsAsTranslation, stepsBounds, triangleAffine, warpCellPoint,
} from '../src/engine/liveLayer/liveTransform.ts';
import { createFillRenderer, defaultFillParams, gradientNoise } from '../src/engine/liveLayer/liveFill.ts';
import { computeSafeRelativePath } from '../src/engine/liveLayer/liveFileLinks.ts';
import { canRenderFillOnGpu, renderFillTilesGpu } from '../src/engine/liveLayer/liveFillGpu.ts';
import { LIVE_FILL_GENERATORS, type LiveTransformStep } from '@atelier/shared';

const grid: TileGrid = { width: 600, height: 300, tileSize: 256 };

test('live meta: invalid recipes are dropped, arrays capped at 64 copies', () => {
  assert.equal(normalizeLiveLayerMeta(null), null);
  assert.equal(normalizeLiveLayerMeta({ kind: 'clone', params: {} }), null);
  assert.equal(normalizeLiveLayerMeta({ kind: 'nope', params: { sourceId: 'a' } }), null);
  const clone = normalizeLiveLayerMeta({ kind: 'clone', params: { sourceId: 'a', offset: { x: 3.4, y: -2 }, array: { cols: 20, rows: 20, gapX: 10, gapY: 5 } }, bake: { rev: 2, fingerprint: 'x' } });
  assert.ok(clone && clone.kind === 'clone');
  assert.deepEqual(clone.params.offset, { x: 3, y: -2 });
  assert.ok(clone.params.array!.cols * clone.params.array!.rows <= 64);
  assert.equal(clone.bake.rev, 2);
  const fill = normalizeLiveLayerMeta({ kind: 'fill', params: { generator: 'halftone', seed: 5, color: 'red', params: { lpi: 40, bad: {} } } });
  assert.ok(fill && fill.kind === 'fill');
  assert.equal(fill.params.color, '#000000');
  assert.deepEqual(fill.params.params, { lpi: 40 });
  const transform = normalizeLiveLayerMeta({ kind: 'transform', params: { sourceId: 's', steps: [{ kind: 'affine', matrix: [0, 0, 0, 0, 0, 0] }] } });
  assert.equal(transform, null, 'a singular matrix is not a usable step');
});

test('file recipe keeps only the file name and a safe relative path', () => {
  const file = normalizeLiveLayerMeta({ kind: 'file', params: { fileName: 'C:\\Users\\me\\logo.png', relativePath: '..\\secret.png', contentHash: 'abc', width: 10, height: 10, placement: { x: 0, y: 0, scale: 1 } } });
  assert.ok(file && file.kind === 'file');
  assert.equal(file.params.fileName, 'logo.png');
  assert.equal(file.params.relativePath, undefined);
  assert.equal(normalizeRelativePath('art\\logo.png'), 'art/logo.png');
  assert.equal(normalizeRelativePath('/abs/logo.png'), null);
  assert.equal(normalizeRelativePath('C:/x.png'), null);
});

test('clone sources: no self, no own folder, no cycles, depth ≤ 4', () => {
  const clone = (id: string, src: string, parentId: string | null = null) => ({ id, parentId, meta: { live: { kind: 'clone', params: { sourceId: src, offset: { x: 0, y: 0 } } } } });
  const layers = [
    { id: 'f', parentId: null }, { id: 'a', parentId: 'f' }, clone('c1', 'a'), clone('c2', 'c1'), clone('c3', 'c2'), clone('c4', 'c3'), { id: 'x', parentId: null },
  ];
  assert.equal(liveSourceProblem(layers, 'x', 'x'), 'self');
  assert.equal(liveSourceProblem(layers, 'a', 'f'), 'ancestor');
  assert.equal(liveSourceProblem(layers, 'x', 'c1'), null);
  assert.equal(liveSourceProblem(layers, 'x', 'c3'), null, 'clone of c3 is the 4th level');
  assert.equal(liveSourceProblem(layers, 'x', 'c4'), 'depth');
  // a now cloning c1 would make c1 → a → c1
  assert.equal(liveSourceProblem(layers, 'a', 'c1'), 'cycle');
  // a folder whose member reads from the new clone
  assert.equal(liveSourceProblem([...layers, clone('m', 'x', 'g'), { id: 'g', parentId: null }], 'x', 'g'), 'cycle');
});

test('array offsets go row by row', () => {
  assert.deepEqual(liveArrayOffsets({ offset: { x: 5, y: 1 }, array: { cols: 2, rows: 2, gapX: 10, gapY: 20 } }),
    [{ x: 5, y: 1 }, { x: 15, y: 1 }, { x: 5, y: 21 }, { x: 15, y: 21 }]);
});

function solidTile(w: number, h: number, rgba: [number, number, number, number], fn?: (x: number, y: number) => boolean) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (fn && !fn(x, y)) continue;
    px.set(rgba, (y * w + x) * 4);
  }
  return px;
}

test('clone tile copies the source at an offset across tile edges', () => {
  // A 4×4 red square at (250, 10) in tile (0,0): moved by (10, 0) it crosses into tile (1,0)
  const src = new Map([[tileKeyOf(0, 0), solidTile(256, 256, [255, 0, 0, 255], (x, y) => x >= 250 && x < 254 && y >= 10 && y < 14)]]);
  const offsets = [{ x: 10, y: 0 }];
  const plan = planClone(grid, src.keys(), offsets);
  assert.deepEqual(plan.outputs.sort(), ['0,0', '1,0']);
  const t1 = composeCloneTile(grid, 1, 0, offsets, (c, r) => src.get(tileKeyOf(c, r)));
  assert.ok(t1);
  const at = (x: number, y: number) => t1![(y * 256 + x) * 4 + 3];
  assert.equal(at(4, 10), 255); // 260 → tile 1 x=4
  assert.equal(at(7, 13), 255);
  assert.equal(at(8, 10), 0);
  const t0 = composeCloneTile(grid, 0, 0, offsets, (c, r) => src.get(tileKeyOf(c, r)));
  assert.equal(t0, null, 'the moved square left tile (0,0)');
  assert.deepEqual(contentBounds(grid, [['1,0', t1!]]), { x: 260, y: 10, w: 4, h: 4 });
});

test('array copies composite source-over in premultiplied RGBA', () => {
  const src = new Map([[tileKeyOf(0, 0), solidTile(256, 256, [64, 0, 0, 128], (x, y) => x < 10 && y < 10)]]);
  const offsets = liveArrayOffsets({ offset: { x: 0, y: 0 }, array: { cols: 2, rows: 1, gapX: 5, gapY: 0 } });
  const t = composeCloneTile(grid, 0, 0, offsets, (c, r) => src.get(tileKeyOf(c, r)))!;
  const a = (x: number) => t[x * 4 + 3];
  assert.equal(a(2), 128);
  assert.equal(a(7), 128 + Math.round((128 * 127) / 255)); // overlap
  assert.equal(a(12), 128);
  assert.equal(a(15), 0);
});

test('affine steps merge, and shrinking then growing ten times is an exact copy', () => {
  let steps: LiveTransformStep[] = [];
  for (let i = 0; i < 10; i++) {
    steps = appendStep(steps, { kind: 'affine', matrix: [0.37, 0, 0, 0.37, 12.5, -3] })!;
    steps = appendStep(steps, { kind: 'affine', matrix: invertAffine([0.37, 0, 0, 0.37, 12.5, -3])! })!;
  }
  assert.deepEqual(steps, []);
  assert.deepEqual(stepsAsTranslation(steps), { x: 0, y: 0 });
  steps = appendStep(steps, { kind: 'affine', matrix: [1, 0, 0, 1, 7, -4] })!;
  assert.deepEqual(stepsAsTranslation(steps), { x: 7, y: -4 });
  steps = appendStep(steps, { kind: 'affine', matrix: [2, 0, 0, 2, 0, 0] })!;
  assert.equal(stepsAsTranslation(steps), null);
  const m = multiplyAffine([2, 0, 0, 2, 0, 0], [1, 0, 0, 1, 7, -4]);
  assert.deepEqual(applyAffine(m, 1, 1), { x: 16, y: -6 });
  assert.deepEqual(stepsBounds(steps, { x: 0, y: 0, w: 10, h: 5 }), { x: 14, y: -8, w: 20, h: 10 });
});

test('warp cells: corners land on their nodes, perspective keeps straight edges', () => {
  const step = {
    kind: 'warp' as const, mode: 'perspective' as const, bounds: { x: 0, y: 0, width: 100, height: 100 }, grid: 2,
    points: [0, 0, 100, 20, 0, 100, 100, 80], uv: [0, 0, 1, 0, 0, 1, 1, 1],
  };
  const c = warpCellPoint(step, 0, 0, 1, 1);
  assert.ok(Math.abs(c.x - 100) < 1e-6 && Math.abs(c.y - 80) < 1e-6);
  assert.equal(c.u, 1);
  const mid = warpCellPoint(step, 0, 0, 0.5, 0);
  // the top edge stays on the line from (0,0) to (100,20)
  assert.ok(Math.abs(mid.y - mid.x * 0.2) < 1e-6);
  const m = triangleAffine({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 5, y: 5 }, { x: 7, y: 5 }, { x: 5, y: 8 })!;
  assert.deepEqual(applyAffine(m, 1, 1), { x: 7, y: 8 });
});

test('fingerprint ignores ±1 round trips but sees a stroke', () => {
  const w = 512, h = 512;
  const base = solidTile(w, h, [100, 50, 20, 200], (x, y) => (x + y) % 7 === 0);
  const fp = (px: Uint8Array) => {
    const b = new LiveFingerprintBuilder(w, h);
    b.add(px, 0, 0, w, h);
    return b.finish();
  };
  const a = fp(base);
  const noisy = base.slice();
  for (let i = 0; i < noisy.length; i++) if (noisy[i] && i % 3 === 0) noisy[i] -= 1;
  assert.ok(liveFingerprintsMatch(a, fp(noisy)));
  const stroked = base.slice();
  for (let x = 0; x < w; x++) for (let y = 200; y < 203; y++) stroked.set([0, 0, 0, 255], (y * w + x) * 4);
  assert.equal(liveFingerprintsMatch(a, fp(stroked)), false);
  assert.ok(liveFingerprintsMatch('', fp(stroked)), 'never baked matches anything');
  assert.ok(a.length < 16_384);
});

test('fill generators draw the same pixels for the same seed, and differ for another', () => {
  const ctx = { width: 400, height: 300, dpi: 300, paperTile: () => Uint8Array.from({ length: 256 * 256 }, (_, i) => (i * 37) % 256) };
  for (const generator of LIVE_FILL_GENERATORS) {
    const params = defaultFillParams(generator);
    const a = createFillRenderer({ generator, seed: 7, color: '#112233', params }, ctx)(0, 0, 256, 256);
    const b = createFillRenderer({ generator, seed: 7, color: '#112233', params }, ctx)(0, 0, 256, 256);
    assert.ok(a, `${generator} draws something`);
    assert.deepEqual(a, b, `${generator} is deterministic`);
    if (generator === 'focusLines' || generator === 'speedLines' || generator === 'noise') {
      const c = createFillRenderer({ generator, seed: 8, color: '#112233', params }, ctx)(0, 0, 256, 256);
      assert.notDeepEqual(a, c, `${generator} depends on the seed`);
    }
  }
});

test('focus lines leave the inner ellipse empty', () => {
  const ctx = { width: 1000, height: 800 };
  const params = { ...defaultFillParams('focusLines'), innerX: 0.4, innerY: 0.4 };
  const render = createFillRenderer({ generator: 'focusLines', seed: 3, color: '#000000', params }, ctx);
  assert.equal(render(450, 350, 100, 100), null);
  assert.ok(render(0, 0, 200, 200));
});

test('gradient noise stays in range', () => {
  const n = gradientNoise(42);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 5000; i++) {
    const v = n(i * 0.173, i * 0.091);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  assert.ok(lo > -1 && hi < 1 && hi - lo > 0.5);
});

test('linked file relative path stays strictly inside the project folder', () => {
  assert.equal(
    computeSafeRelativePath('C:\\Art\\Proj\\scene.lumina', 'C:\\Art\\Proj\\refs\\logo.png'),
    'refs/logo.png'
  );
  assert.equal(
    computeSafeRelativePath('/work/book/p01.lumina', '/work/book/logo.webp'),
    'logo.webp'
  );
  // Outside the project folder or traversal returns undefined
  assert.equal(computeSafeRelativePath('C:\\Art\\Proj\\scene.lumina', 'C:\\Art\\Other\\logo.png'), undefined);
  assert.equal(computeSafeRelativePath('C:\\Art\\Proj\\scene.lumina', 'D:\\refs\\logo.png'), undefined);
});

test('GPU fill fast path identifies shader-accelerated generators and falls back cleanly without WebGL', async () => {
  assert.equal(canRenderFillOnGpu('halftone'), true);
  assert.equal(canRenderFillOnGpu('noise'), true);
  assert.equal(canRenderFillOnGpu('focusLines'), false);
  const res = await renderFillTilesGpu(
    { generator: 'halftone', seed: 1, color: '#000000', params: defaultFillParams('halftone') },
    { width: 256, height: 256, dpi: 300 },
    [{ col: 0, row: 0, x: 0, y: 0, w: 256, h: 256 }],
    () => {}
  );
  // In Node (no document/WebGL2), returns null so caller falls back to CPU worker
  assert.equal(res, null);
});
