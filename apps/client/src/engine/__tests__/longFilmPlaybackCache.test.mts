import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AnimationFrameCache,
  computeSlidingWindowPlan,
  frameStatusRuns,
} from '../AnimationFrameCache.ts';
import {
  AnimationDiskFrameCache,
  decodeCompressedFrame,
  encodeCompressedFrame,
  pickIdleNextShotFrame,
  shouldPrewarmNextShot,
} from '../AnimationDiskFrameCache.ts';
import { InMemoryTileSwapBackend } from '../ColdTileDiskSwap.ts';

function makeFrameBytes(w: number, h: number, seed: number): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  // Mostly flat regions with deterministic marker so LZ4 compresses realistically
  const r = seed & 0xff;
  const g = (seed * 3) & 0xff;
  const b = (seed * 7) & 0xff;
  for (let i = 0; i < buf.byteLength; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  // Unique stamp at start
  buf[0] = (seed >> 8) & 0xff;
  buf[1] = seed & 0xff;
  return buf;
}

describe('A4.2 long-film playback cache', () => {
  it('round-trips 6000 frames through bounded RAM + LZ4 disk overflow without exceeding RAM budget', async () => {
    const W = 64;
    const H = 64;
    const frameBytes = W * H * 4; // 16 KB raw per frame
    const ramBudget = frameBytes * 16; // strictly caps RAM at 16 frames (simulating 256 MB cap)
    const diskBackend = new InMemoryTileSwapBackend({ maxDiskBytes: 64 * 1024 * 1024 });
    const diskCache = new AnimationDiskFrameCache({
      backend: diskBackend,
      budgetBytes: 64 * 1024 * 1024,
    });

    const pendingSpills: Promise<unknown>[] = [];
    let peakRamBytes = 0;

    const ramCache = new AnimationFrameCache<Uint8Array>({
      budgetBytes: ramBudget,
      onEvict: (key, rgba, _bytes, frames, layerVersions) => {
        pendingSpills.push(diskCache.spill(key, W, H, rgba, { frames, layerVersions }));
      },
    });

    for (let f = 0; f < 6000; f++) {
      const key = `k_${f}`;
      const data = makeFrameBytes(W, H, f);
      const versions = new Map<string, string>([
        ['bg', 'v1'],
        [`cel_${f % 100}`, `v${Math.floor(f / 100)}`],
      ]);
      const ok = ramCache.put(key, data, frameBytes, versions);
      assert.equal(ok, true);
      ramCache.bindFrame(f, key);
      peakRamBytes = Math.max(peakRamBytes, ramCache.usedBytes);
      assert.ok(
        ramCache.usedBytes <= ramBudget,
        `RAM exceeded budget at frame ${f}: ${ramCache.usedBytes} > ${ramBudget}`,
      );
    }
    await Promise.all(pendingSpills);

    assert.ok(peakRamBytes <= ramBudget);
    assert.ok(ramCache.stats().evictions > 5900);
    assert.ok(diskCache.getStats().entries > 5900);
    assert.ok(diskCache.getStats().usedBytes < diskCache.getStats().rawBytes, 'LZ4 should shrink flat animation frames');

    // Verify exact byte-for-byte restore from disk for an early evicted frame
    const restored = await diskCache.restore('k_12');
    assert.ok(restored !== null);
    assert.equal(restored.width, W);
    assert.equal(restored.height, H);
    assert.deepEqual(restored.rgba, makeFrameBytes(W, H, 12));
  });

  it('invalidates only affected frames by layer version (RAM + disk)', async () => {
    const diskBackend = new InMemoryTileSwapBackend();
    const diskCache = new AnimationDiskFrameCache({ backend: diskBackend, budgetBytes: 8 * 1024 * 1024 });
    const ramCache = new AnimationFrameCache<number>({ budgetBytes: 1000 });

    for (let f = 0; f < 300; f++) {
      const key = `frame_${f}`;
      const lv = new Map<string, string>([
        ['layer_static', '1'],
        [f === 50 ? 'layer_edited' : `layer_${f}`, '1'],
      ]);
      ramCache.put(key, f, 1, lv);
      ramCache.bindFrame(f, key);
      await diskCache.spill(key, 8, 8, makeFrameBytes(8, 8, f), { frames: [f], layerVersions: lv });
    }

    const ramDropped = ramCache.invalidateByLayer('layer_edited', '2');
    const diskDropped = await diskCache.invalidateByLayer('layer_edited', '2');
    assert.equal(ramDropped, 1);
    assert.equal(diskDropped, 1);
    assert.equal(ramCache.isFrameCached(50), false);
    assert.equal(ramCache.isFrameCached(49), true);
    assert.equal(ramCache.isFrameCached(51), true);
    assert.equal(diskCache.isFrameCached(50), false);
    assert.equal(diskCache.isFrameCached(49), true);
    assert.equal(diskCache.getStats().entries, 299);
  });

  it('prefetches along forward and reverse playback directions', () => {
    const forward = computeSlidingWindowPlan({
      currentFrame: 50,
      start: 0,
      end: 100,
      loop: false,
      direction: 1,
      aheadFrames: 5,
      behindFrames: 2,
      limit: 5,
    });
    assert.deepEqual(forward.prefetchOrder, [51, 52, 53, 54, 55]);

    const reverse = computeSlidingWindowPlan({
      currentFrame: 50,
      start: 0,
      end: 100,
      loop: false,
      direction: -1,
      aheadFrames: 5,
      behindFrames: 2,
      limit: 5,
    });
    assert.deepEqual(reverse.prefetchOrder, [49, 48, 47, 46, 45]);
  });

  it('gracefully falls back to RAM-only mode when disk quota is exceeded', async () => {
    const reasons: string[] = [];
    const tinyBackend = new InMemoryTileSwapBackend({ maxDiskBytes: 64 });
    const diskCache = new AnimationDiskFrameCache({
      backend: tinyBackend,
      budgetBytes: 1024 * 1024,
      onDegraded: (r) => reasons.push(r),
    });

    // Spill a frame larger than backend maxDiskBytes -> must degrade cleanly without throwing
    const ok = await diskCache.spill('big', 64, 64, makeFrameBytes(64, 64, 1));
    assert.equal(ok, false);
    assert.equal(diskCache.isDegraded, true);
    assert.equal(diskCache.isEnabled, false);
    assert.equal(reasons.length, 1);

    // Retry recovers when backend frees space
    tinyBackend.maxDiskBytes = 1024 * 1024;
    diskCache.resetDegraded();
    assert.equal(diskCache.isEnabled, true);
    assert.equal(await diskCache.spill('big', 64, 64, makeFrameBytes(64, 64, 1)), true);
  });

  it('computes non-overlapping RAM/disk timeline runs and next-shot prewarm schedule', () => {
    const runs = frameStatusRuns([1, 2, 3, 10], [0, 1, 2, 4, 5, 11]);
    assert.deepEqual(runs.ram, [
      { start: 1, end: 3 },
      { start: 10, end: 10 },
    ]);
    assert.deepEqual(runs.disk, [
      { start: 0, end: 0 },
      { start: 4, end: 5 },
      { start: 11, end: 11 },
    ]);

    assert.equal(
      shouldPrewarmNextShot({
        isPlayingFilm: true,
        currentFrame: 85,
        shotEndFrame: 99,
        fps: 24,
        hasNextShot: true,
        alreadyPrewarmedShotId: null,
        nextShotId: 'shot-2',
      }),
      true,
    );
    assert.equal(
      shouldPrewarmNextShot({
        isPlayingFilm: true,
        currentFrame: 10,
        shotEndFrame: 99,
        fps: 24,
        hasNextShot: true,
        alreadyPrewarmedShotId: null,
        nextShotId: 'shot-2',
      }),
      false,
    );
    assert.equal(
      pickIdleNextShotFrame({
        nextShotFrameCount: 30,
        constrained: false,
        isCached: (f) => f < 3,
      }),
      3,
    );

    // Corrupted LDFC header safely returns null
    const valid = encodeCompressedFrame(4, 4, makeFrameBytes(4, 4, 9));
    assert.ok(decodeCompressedFrame(valid) !== null);
    valid[0] = 0x00;
    assert.equal(decodeCompressedFrame(valid), null);
  });
});
