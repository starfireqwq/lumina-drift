/**
 * Smart Patch / Content-Aware Texture Healing Algorithm (M6.2)
 *
 * Exemplar-based priority inpainting with boundary feathering:
 * 1. Computes masked bounding box + padded working ROI for high speed on 2K-8K canvases.
 * 2. Iteratively fills boundary pixels ordered by known-neighbor confidence & local gradient structure.
 * 3. Searches the surrounding unmasked ring for the lowest-SAD patch match and blends with smooth alpha.
 */

export interface SmartPatchOptions {
  /** Half-size of texture comparison patch in px (2..8, default 4) */
  patchRadius?: number;
  /** Search window radius around target pixel in px (12..64, default 28) */
  searchRadius?: number;
  /** Soft edge blend radius at the mask perimeter in px (0..6, default 2) */
  featherRadius?: number;
  /** Share done, 0..1 */
  onProgress?: (done: number) => void;
}

const clampInt = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : lo;

/**
 * Inpaints masked pixels (mask[i] > 127) using surrounding unmasked texture.
 * Takes premultiplied RGBA (as layer tiles hold it) and returns a new buffer of the same kind and size.
 */
export function smartPatchInpaint(
  rgba: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number,
  options: SmartPatchOptions = {},
): Uint8Array {
  const out = new Uint8Array(rgba);
  const total = width * height;
  if (total === 0 || rgba.length < total * 4 || mask.length < total) return out;

  const patchRadius = clampInt(options.patchRadius ?? 4, 2, 8);
  const searchRadius = clampInt(options.searchRadius ?? 28, 12, 64);
  const featherRadius = clampInt(options.featherRadius ?? 2, 0, 6);

  // Locate tight mask bounding box
  let minX = width, minY = height, maxX = -1, maxY = -1;
  let maskedCount = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[rowOff + x] > 127) {
        maskedCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maskedCount === 0) return out;

  // Work inside padded ROI to keep large canvases blazing fast
  const pad = searchRadius + patchRadius + 4;
  const rx0 = Math.max(0, minX - pad);
  const ry0 = Math.max(0, minY - pad);
  const rx1 = Math.min(width - 1, maxX + pad);
  const ry1 = Math.min(height - 1, maxY + pad);
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  const roiCount = rw * rh;

  // 0 = unknown (to fill), 1 = originally known, 2 = filled in earlier pass
  const state = new Uint8Array(roiCount);
  const origUnknown = new Uint8Array(roiCount);
  const work = new Float32Array(roiCount * 4);
  let unknownLeft = 0;
  let knownCount = 0;

  for (let y = 0; y < rh; y++) {
    const gy = ry0 + y;
    for (let x = 0; x < rw; x++) {
      const gx = rx0 + x;
      const gi = gy * width + gx;
      const ri = y * rw + x;
      const isMasked = mask[gi] > 127;
      if (isMasked) {
        state[ri] = 0;
        origUnknown[ri] = 1;
        unknownLeft++;
      } else {
        state[ri] = 1;
        knownCount++;
        work[ri * 4] = rgba[gi * 4];
        work[ri * 4 + 1] = rgba[gi * 4 + 1];
        work[ri * 4 + 2] = rgba[gi * 4 + 2];
        work[ri * 4 + 3] = rgba[gi * 4 + 3];
      }
    }
  }

  // Edge case: entire ROI is masked -> cannot sample surroundings
  if (knownCount === 0) return out;

  // Step 1: Fast harmonic diffusion seed so patch comparison always has smooth initial guide
  const diffBuf = new Float32Array(work);
  const diffKnown = new Uint8Array(state);
  let remainingDiff = unknownLeft;
  const maxDiffPasses = Math.min(120, Math.max(rw, rh) + 8);
  for (let pass = 0; pass < maxDiffPasses && remainingDiff > 0; pass++) {
    const newlyFilled: number[] = [];
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const ri = y * rw + x;
        if (diffKnown[ri] !== 0) continue;
        let sr = 0, sg = 0, sb = 0, sa = 0, wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= rh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= rw) continue;
            const ni = ny * rw + nx;
            if (diffKnown[ni] !== 0) {
              const wt = (dx === 0 || dy === 0) ? 1.0 : 0.707;
              sr += diffBuf[ni * 4] * wt;
              sg += diffBuf[ni * 4 + 1] * wt;
              sb += diffBuf[ni * 4 + 2] * wt;
              sa += diffBuf[ni * 4 + 3] * wt;
              wSum += wt;
            }
          }
        }
        if (wSum > 0) {
          diffBuf[ri * 4] = sr / wSum;
          diffBuf[ri * 4 + 1] = sg / wSum;
          diffBuf[ri * 4 + 2] = sb / wSum;
          diffBuf[ri * 4 + 3] = sa / wSum;
          newlyFilled.push(ri);
        }
      }
    }
    if (newlyFilled.length === 0) break;
    for (const ri of newlyFilled) diffKnown[ri] = 2;
    remainingDiff -= newlyFilled.length;
  }

  // Step 2: Exemplar patch matching on onion-peel wavefronts
  const sampleStep = searchRadius > 32 ? 3 : 2;
  const maxIterations = Math.min(4000, Math.ceil(unknownLeft / Math.max(1, patchRadius)) + 64);
  const patchStep = patchRadius >= 5 ? 2 : 1;

  const toFill = unknownLeft;
  for (let iter = 0; iter < maxIterations && unknownLeft > 0; iter++) {
    if (iter % 16 === 0) options.onProgress?.(1 - unknownLeft / toFill);
    // Pick highest-priority frontier pixel (most known neighbors + strongest boundary contrast)
    let bestIdx = -1;
    let bestScore = -1;
    const stride = unknownLeft > 1500 ? 2 : 1;
    for (let y = 0; y < rh; y += stride) {
      for (let x = 0; x < rw; x += stride) {
        const ri = y * rw + x;
        if (state[ri] !== 0) continue;
        let knownN = 0;
        let lumMin = 255;
        let lumMax = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= rh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= rw) continue;
            const ni = ny * rw + nx;
            if (state[ni] !== 0) {
              knownN++;
              const lum = 0.299 * work[ni * 4] + 0.587 * work[ni * 4 + 1] + 0.114 * work[ni * 4 + 2];
              if (lum < lumMin) lumMin = lum;
              if (lum > lumMax) lumMax = lum;
            }
          }
        }
        if (knownN === 0) continue;
        const score = knownN * 32 + (lumMax - lumMin) * 0.6;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = ri;
        }
      }
    }

    // Fallback scan with stride 1 if coarse scan missed small remaining islands
    if (bestIdx === -1 && stride > 1) {
      for (let ri = 0; ri < roiCount; ri++) {
        if (state[ri] !== 0) continue;
        const x = ri % rw;
        const y = (ri - x) / rw;
        const hasKnown =
          (x > 0 && state[ri - 1] !== 0) ||
          (x + 1 < rw && state[ri + 1] !== 0) ||
          (y > 0 && state[ri - rw] !== 0) ||
          (y + 1 < rh && state[ri + rw] !== 0);
        if (hasKnown) {
          bestIdx = ri;
          break;
        }
      }
    }
    if (bestIdx === -1) break;

    const tx = bestIdx % rw;
    const ty = (bestIdx - tx) / rw;

    // Search best source patch completely inside original known region
    let bestSrcX = -1;
    let bestSrcY = -1;
    let bestErr = Infinity;
    const sxMin = Math.max(patchRadius, tx - searchRadius);
    const sxMax = Math.min(rw - 1 - patchRadius, tx + searchRadius);
    const syMin = Math.max(patchRadius, ty - searchRadius);
    const syMax = Math.min(rh - 1 - patchRadius, ty + searchRadius);

    for (let sy = syMin; sy <= syMax; sy += sampleStep) {
      for (let sx = sxMin; sx <= sxMax; sx += sampleStep) {
        if (origUnknown[sy * rw + sx]) continue;
        // Skip candidate if its patch overlaps masked pixels
        let patchClean = true;
        let err = 0;
        let compared = 0;
        for (let dy = -patchRadius; dy <= patchRadius; dy += patchStep) {
          const nty = ty + dy;
          const nsy = sy + dy;
          if (nty < 0 || nty >= rh) continue;
          const srcRow = nsy * rw;
          const dstRow = nty * rw;
          for (let dx = -patchRadius; dx <= patchRadius; dx += patchStep) {
            const nsx = sx + dx;
            if (origUnknown[srcRow + nsx]) {
              patchClean = false;
              break;
            }
            const ntx = tx + dx;
            if (ntx < 0 || ntx >= rw) continue;
            const dIdx = dstRow + ntx;
            const sIdx = srcRow + nsx;
            const wt = state[dIdx] !== 0 ? 1.0 : 0.15;
            const srcPtr = sIdx * 4;
            const refArr = state[dIdx] !== 0 ? work : diffBuf;
            const dstPtr = dIdx * 4;
            const dr = refArr[dstPtr] - work[srcPtr];
            const dg = refArr[dstPtr + 1] - work[srcPtr + 1];
            const db = refArr[dstPtr + 2] - work[srcPtr + 2];
            const da = refArr[dstPtr + 3] - work[srcPtr + 3];
            err += (dr * dr + dg * dg + db * db + da * da * 0.5) * wt;
            compared += wt;
          }
          if (!patchClean || err > bestErr * Math.max(1, compared)) break;
        }
        if (!patchClean || compared <= 0) continue;
        const normErr = err / compared;
        if (normErr < bestErr) {
          bestErr = normErr;
          bestSrcX = sx;
          bestSrcY = sy;
        }
      }
    }

    // Copy best patch (or diffusion fallback if no clean patch fit in window) into unknown pixels
    const fillRadius = Math.max(1, Math.floor(patchRadius * 0.75));
    for (let dy = -fillRadius; dy <= fillRadius; dy++) {
      const nty = ty + dy;
      if (nty < 0 || nty >= rh) continue;
      for (let dx = -fillRadius; dx <= fillRadius; dx++) {
        const ntx = tx + dx;
        if (ntx < 0 || ntx >= rw) continue;
        const dIdx = nty * rw + ntx;
        if (state[dIdx] !== 0) continue;
        if (bestSrcX >= 0) {
          const sIdx = (bestSrcY + dy) * rw + (bestSrcX + dx);
          // Subtle blend with harmonic guide prevents abrupt seam artifacts
          work[dIdx * 4] = work[sIdx * 4] * 0.86 + diffBuf[dIdx * 4] * 0.14;
          work[dIdx * 4 + 1] = work[sIdx * 4 + 1] * 0.86 + diffBuf[dIdx * 4 + 1] * 0.14;
          work[dIdx * 4 + 2] = work[sIdx * 4 + 2] * 0.86 + diffBuf[dIdx * 4 + 2] * 0.14;
          work[dIdx * 4 + 3] = work[sIdx * 4 + 3] * 0.86 + diffBuf[dIdx * 4 + 3] * 0.14;
        } else {
          work[dIdx * 4] = diffBuf[dIdx * 4];
          work[dIdx * 4 + 1] = diffBuf[dIdx * 4 + 1];
          work[dIdx * 4 + 2] = diffBuf[dIdx * 4 + 2];
          work[dIdx * 4 + 3] = diffBuf[dIdx * 4 + 3];
        }
        state[dIdx] = 2;
        unknownLeft--;
      }
    }
  }

  // Fill any untouched interior pixels with diffusion seed
  if (unknownLeft > 0) {
    for (let ri = 0; ri < roiCount; ri++) {
      if (state[ri] === 0) {
        work[ri * 4] = diffBuf[ri * 4];
        work[ri * 4 + 1] = diffBuf[ri * 4 + 1];
        work[ri * 4 + 2] = diffBuf[ri * 4 + 2];
        work[ri * 4 + 3] = diffBuf[ri * 4 + 3];
      }
    }
  }

  // Step 3: Optional seam feather smoothing along mask boundary
  if (featherRadius > 0) {
    const smoothed = new Float32Array(work);
    for (let y = 1; y < rh - 1; y++) {
      for (let x = 1; x < rw - 1; x++) {
        const ri = y * rw + x;
        if (!origUnknown[ri]) continue;
        // Check if within featherRadius of an originally known pixel
        let nearBoundary = false;
        for (let dy = -featherRadius; dy <= featherRadius && !nearBoundary; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= rh) continue;
          for (let dx = -featherRadius; dx <= featherRadius; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < rw && !origUnknown[ny * rw + nx]) {
              nearBoundary = true;
              break;
            }
          }
        }
        if (!nearBoundary) continue;
        let sr = 0, sg = 0, sb = 0, sa = 0, wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const ni = (y + dy) * rw + (x + dx);
            const wt = dx === 0 && dy === 0 ? 4 : (dx === 0 || dy === 0 ? 2 : 1);
            sr += work[ni * 4] * wt;
            sg += work[ni * 4 + 1] * wt;
            sb += work[ni * 4 + 2] * wt;
            sa += work[ni * 4 + 3] * wt;
            wSum += wt;
          }
        }
        smoothed[ri * 4] = sr / wSum;
        smoothed[ri * 4 + 1] = sg / wSum;
        smoothed[ri * 4 + 2] = sb / wSum;
        smoothed[ri * 4 + 3] = sa / wSum;
      }
    }
    work.set(smoothed);
  }

  // Write patched ROI back into output RGBA
  for (let y = 0; y < rh; y++) {
    const gy = ry0 + y;
    for (let x = 0; x < rw; x++) {
      const ri = y * rw + x;
      if (!origUnknown[ri]) continue;
      const gi = (gy * width + (rx0 + x)) * 4;
      out[gi] = Math.max(0, Math.min(255, Math.round(work[ri * 4])));
      out[gi + 1] = Math.max(0, Math.min(255, Math.round(work[ri * 4 + 1])));
      out[gi + 2] = Math.max(0, Math.min(255, Math.round(work[ri * 4 + 2])));
      out[gi + 3] = Math.max(0, Math.min(255, Math.round(work[ri * 4 + 3])));
    }
  }
  return out;
}
