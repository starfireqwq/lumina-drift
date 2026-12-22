import assert from 'node:assert/strict';
import {
  renderFilterMasks,
  defaultFilterMaskParams,
  mergeChannelsToRgba,
  normalizeLayerFilterMasks,
  propagateColorsEffect,
  resetTransparentEffect,
  smartPatchInpaint,
  splitRgbaIntoChannels,
  type LayerFilterMask,
} from '@atelier/shared';

// 1. Propagate Colors eliminates transparent fringe around opaque center square
{
  const w = 16, h = 16;
  const src = new Uint8Array(w * h * 4);
  for (let y = 6; y < 10; y++) {
    for (let x = 6; x < 10; x++) {
      const p = (y * w + x) * 4;
      src[p] = 220; src[p + 1] = 60; src[p + 2] = 40; src[p + 3] = 255;
    }
  }
  const propagated = propagateColorsEffect(src, w, h, 3, false, 16);
  const fringeIdx = (4 * w + 7) * 4; // 2px outside original box
  assert.ok(propagated[fringeIdx] > 200 && propagated[fringeIdx + 3] > 200, 'propagateColors must extend edge color outward');

  const keepAlpha = propagateColorsEffect(src, w, h, 3, true, 16);
  assert.ok(keepAlpha[fringeIdx] > 200 && keepAlpha[fringeIdx + 3] === 0, 'preserveAlpha extends RGB while preserving alpha=0');
}

// 2. Reset Transparent zeroes dirty hidden RGB on transparent pixels while preserving opaque pixels
{
  const src = new Uint8Array([
    120, 80, 40, 0,
    90, 90, 90, 2,
    200, 150, 100, 255,
  ]);
  const cleaned0 = resetTransparentEffect(src, 0);
  assert.deepEqual(Array.from(cleaned0.slice(0, 4)), [0, 0, 0, 0]);
  assert.equal(cleaned0[7], 2);
  assert.deepEqual(Array.from(cleaned0.slice(8, 12)), [200, 150, 100, 255]);

  const cleaned4 = resetTransparentEffect(src, 4);
  assert.deepEqual(Array.from(cleaned4.slice(4, 8)), [0, 0, 0, 0]);
}

// 3. Smart Patch heals a red blemish inside a uniform blue-green background
{
  const w = 48, h = 48;
  const src = new Uint8Array(w * h * 4);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      src[p] = 40; src[p + 1] = 160; src[p + 2] = 210; src[p + 3] = 255;
      if (Math.hypot(x - 24, y - 24) <= 5) {
        src[p] = 250; src[p + 1] = 20; src[p + 2] = 20;
        mask[y * w + x] = 255;
      }
    }
  }
  const healed = smartPatchInpaint(src, mask, w, h, { patchRadius: 3, searchRadius: 16, featherRadius: 1 });
  const center = (24 * w + 24) * 4;
  assert.ok(
    healed[center] < 70 && healed[center + 1] > 130 && healed[center + 2] > 180,
    `smartPatch should synthesize surrounding blue-green (got rgb=${healed[center]},${healed[center + 1]},${healed[center + 2]})`,
  );
  // Unmasked pixel must remain untouched
  const corner = 0;
  assert.deepEqual(Array.from(healed.slice(corner, corner + 4)), [40, 160, 210, 255]);
}

// 4. Channel Split & Merge round-trip (RGBA and CMYK)
{
  const w = 4, h = 4;
  const src = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    src[i * 4] = (i * 17) % 256;
    src[i * 4 + 1] = (i * 37 + 40) % 256;
    src[i * 4 + 2] = (i * 53 + 90) % 256;
    src[i * 4 + 3] = i % 2 === 0 ? 255 : 180;
  }
  const rgbaParts = splitRgbaIntoChannels(src, w, h, 'rgba');
  assert.equal(rgbaParts.length, 4);
  const mergedRgba = mergeChannelsToRgba({
    mode: 'rgba',
    r: rgbaParts[0].rgba,
    g: rgbaParts[1].rgba,
    b: rgbaParts[2].rgba,
    a: rgbaParts[3].rgba,
  }, w, h);
  for (let i = 0; i < src.length; i++) {
    assert.ok(Math.abs(mergedRgba[i] - src[i]) <= 1, `RGBA round-trip mismatch at byte ${i}: ${mergedRgba[i]} vs ${src[i]}`);
  }

  const cmykParts = splitRgbaIntoChannels(src, w, h, 'cmyk');
  assert.equal(cmykParts.length, 4);
  const mergedCmyk = mergeChannelsToRgba({
    mode: 'cmyk',
    c: cmykParts[0].rgba,
    m: cmykParts[1].rgba,
    y: cmykParts[2].rgba,
    k: cmykParts[3].rgba,
  }, w, h);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(mergedCmyk[i * 4 + c] - src[i * 4 + c]) <= 3, `CMYK round-trip delta too large at px ${i}`);
    }
  }
}

// 5. Non-destructive Layer Filter Mask with local grayscale paint mask & inversion
{
  const w = 8, h = 8;
  const src = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    src[i * 4] = 20; src[i * 4 + 1] = 40; src[i * 4 + 2] = 60; src[i * 4 + 3] = 255;
  }
  const masks: LayerFilterMask[] = normalizeLayerFilterMasks([
    { id: 'm1', kind: 'invert', enabled: true, opacity: 1, inverted: false, params: defaultFilterMaskParams('invert') },
  ]);
  const localMask = new Uint8Array(w * h);
  // Left half = 255 (apply invert), right half = 0 (protect original)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      localMask[y * w + x] = x < 4 ? 255 : 0;
    }
  }
  const res = renderFilterMasks(src.slice(), w, h, masks, { images: new Map([['m1', { width: w, height: h, data: localMask }]]) });
  assert.equal(res[0], 235, 'left pixel should be inverted (255 - 20 = 235)');
  assert.equal(res[5 * 4], 20, 'right pixel should remain protected original');

  const invMasks = [{ ...masks[0], inverted: true }];
  const invRes = renderFilterMasks(src.slice(), w, h, invMasks, { images: new Map([['m1', { width: w, height: h, data: localMask }]]) });
  assert.equal(invRes[0], 20, 'inverted mask protects left pixel');
  assert.equal(invRes[5 * 4], 235, 'inverted mask applies to right pixel');
}

console.log('M6 imaging tools (propagateColors, resetTransparent, smartPatch, channelOps, filterMask) checks passed.');
