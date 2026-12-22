import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  defaultFilterMaskParams, filterMasksReach, renderFilterMasks, scaleFilterMasks, sha256Hex, VALID_FILTER_MASK_KINDS,
  type FilterMaskKind, type LayerFilterMask, type LayerModel,
} from '@atelier/shared';
import { needsFilterMaskBake, planFolderFilterMasks } from '../src/engine/filterMaskBake';
import { premultipliedToStraight, straightToPremultiplied } from '../src/utils/premultiply';

const mask = (kind: FilterMaskKind, extra: Partial<LayerFilterMask> = {}): LayerFilterMask => ({
  id: `m-${kind}`, kind, enabled: true, opacity: 1, inverted: false, params: defaultFilterMaskParams(kind), ...extra,
});
const layer = (id: string, extra: Partial<LayerModel> = {}): LayerModel => ({
  id, canvasId: 'c', name: id, layerType: 'raster', parentId: null, orderIndex: 0, isVisible: true, isLocked: false, opacity: 1,
  blendMode: 'normal', clipToBelow: false, meta: {}, ...extra,
} as unknown as LayerModel);

/** Premultiplied picture with soft and empty areas */
function picture(w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = x < 6 || y < 4 ? 0 : (x * 11 + y * 5) % 256;
    out.set([(x * 17 % 256) * a / 255, (y * 23 % 256) * a / 255, ((x + y) * 9 % 256) * a / 255, a].map(Math.round), (y * w + x) * 4);
  }
  return out;
}

describe('filter mask pixels', () => {
  const W = 48;
  const H = 40;

  it('gives the same result for a cut-out region as for the whole canvas, for every kind', () => {
    const whole = picture(W, H);
    for (const kind of VALID_FILTER_MASK_KINDS) {
      const masks = [mask(kind)];
      const reach = filterMasksReach(masks);
      const full = renderFilterMasks(whole.slice(), W, H, masks);
      // The region runs from x0 to the right edge; pixels nearer to its left side than the reach may differ
      const x0 = 8;
      const w = W - x0;
      const cut = new Uint8Array(w * H * 4);
      for (let y = 0; y < H; y++) cut.set(whole.subarray((y * W + x0) * 4, (y * W + W) * 4), y * w * 4);
      const part = renderFilterMasks(cut, w, H, masks, { region: { x: x0, y: 0, documentWidth: W, documentHeight: H } });
      let worst = 0;
      for (let y = 0; y < H; y++) for (let x = reach; x < w; x++) for (let c = 0; c < 4; c++) {
        worst = Math.max(worst, Math.abs(part[(y * w + x) * 4 + c] - full[(y * W + x + x0) * 4 + c]));
      }
      assert.ok(worst <= 1, `${kind}: ${worst}`);
    }
  });

  it('keeps every pixel valid premultiplied colour', () => {
    for (const kind of VALID_FILTER_MASK_KINDS) {
      const out = renderFilterMasks(picture(W, H), W, H, [mask(kind)]);
      for (let i = 0; i < out.length; i += 4) {
        assert.ok(Math.max(out[i], out[i + 1], out[i + 2]) <= out[i + 3] + 1, `${kind} at ${i / 4}: ${out.slice(i, i + 4)}`);
      }
    }
  });

  it('applies the painted mask where it is white, and the other way round when inverted', () => {
    const src = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < src.length; i += 4) src.set([20, 40, 60, 255], i);
    const data = Uint8Array.from({ length: 64 }, (_, i) => (i % 8 < 4 ? 255 : 0));
    const images = new Map([['m-invert', { width: 8, height: 8, data }]]);
    const plain = renderFilterMasks(src.slice(), 8, 8, [mask('invert')], { images });
    assert.deepEqual([plain[0], plain[7 * 4]], [235, 20]);
    const inverted = renderFilterMasks(src.slice(), 8, 8, [mask('invert', { inverted: true })], { images });
    assert.deepEqual([inverted[0], inverted[7 * 4]], [20, 235]);
  });

  it('skips masks that are off or fully transparent', () => {
    const src = picture(W, H);
    const out = renderFilterMasks(src.slice(), W, H, [mask('invert', { enabled: false }), mask('gaussian', { opacity: 0 })]);
    assert.deepEqual(out, src);
  });

  it('scales lengths only', () => {
    const [scaled] = scaleFilterMasks([mask('gaussian', { params: { radius: 12 } })], 0.5);
    assert.equal(scaled.params.radius, 6);
    const [levels] = scaleFilterMasks([mask('levels')], 0.5);
    assert.deepEqual(levels.params, defaultFilterMaskParams('levels'));
  });
});

describe('premultiply', () => {
  it('comes back within the rounding of the alpha', () => {
    for (const a of [1, 3, 40, 128, 254, 255]) for (const c of [0, 1, 77, 200, 255]) {
      const once = straightToPremultiplied([c, c, c, a]);
      const again = straightToPremultiplied(premultipliedToStraight(once));
      assert.deepEqual([...again], [...once], `${c}/${a}`);
    }
    assert.deepEqual([...premultipliedToStraight([0, 0, 0, 0])], [0, 0, 0, 0]);
  });
});

describe('sha256', () => {
  it('matches the platform digest at block boundaries', () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 70_001]) {
      const bytes = new Uint8Array(randomBytes(size));
      assert.equal(sha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'), String(size));
    }
  });
});

describe('folders with filter masks in layered files', () => {
  it('merges the outermost filtered folder and leaves the rest alone', () => {
    const plan = planFolderFilterMasks([
      layer('outer', { layerType: 'group', meta: { filterMasks: [mask('gaussian')] } }),
      layer('inner', { layerType: 'group', parentId: 'outer', meta: { filterMasks: [mask('invert')] } }),
      layer('drawing', { parentId: 'inner' }),
      layer('plain', { layerType: 'group' }),
      layer('single', { parentId: 'plain', meta: { filterMasks: [mask('invert')] } }),
    ]);
    assert.deepEqual(plan.merged.map(({ id }) => id), ['outer']);
    assert.equal(needsFilterMaskBake(plan.layers.find(({ id }) => id === 'single')!), true);
  });

  it('hands an animation folder’s filters to its drawings, after their own', () => {
    const plan = planFolderFilterMasks([
      layer('anim', { layerType: 'group', meta: { animation: { isAnimationFolder: true }, filterMasks: [mask('gaussian')] } } as Partial<LayerModel>),
      layer('frame', { parentId: 'anim', meta: { filterMasks: [mask('invert')] } }),
    ]);
    assert.deepEqual(plan.merged, []);
    assert.deepEqual(plan.layers.find(({ id }) => id === 'frame')!.meta!.filterMasks!.map(({ kind }) => kind), ['invert', 'gaussian']);
    assert.equal(needsFilterMaskBake(plan.layers.find(({ id }) => id === 'anim')!), false);
  });
});
