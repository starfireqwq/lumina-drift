import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeStereoPcmToWav, computeWavFrameCount } from '../wavEncoder.ts';
import { buildMovPngVideo } from '../movPngMuxer.ts';
import { WebmAlphaMuxer } from '../webmAlphaMuxer.ts';
import {
  resolveVideoBitrateBps,
  resolveVideoColorSpaceInit,
  buildWebCodecsCandidates,
  intermediateSupportsAlpha,
} from '../videoExport.ts';
import { ExportFrameError, ExportQueueController } from '../exportQueue.ts';

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]);
  return out;
}

function findSequence(haystack: Uint8Array, needle: readonly number[]): number {
  outer: for (let i = 0; i <= haystack.byteLength - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function findAscii(haystack: Uint8Array, text: string): number {
  return findSequence(haystack, [...text].map((ch) => ch.charCodeAt(0)));
}

describe('A4.1 high-quality video export primitives', () => {
  it('encodes 16-bit and 24-bit stereo WAV with exact header and clamped peaks', () => {
    const rate = 48000;
    const left = new Float32Array([0, 0.5, -1.5, 1.5]);
    const right = new Float32Array([0, -0.5, 0.25]); // shorter channel zero-padded

    const wav16 = encodeStereoPcmToWav(left, right, rate, 16);
    const v16 = new DataView(wav16.buffer);
    assert.equal(readAscii(wav16, 0, 4), 'RIFF');
    assert.equal(readAscii(wav16, 8, 4), 'WAVE');
    assert.equal(readAscii(wav16, 12, 4), 'fmt ');
    assert.equal(v16.getUint16(20, true), 1); // PCM
    assert.equal(v16.getUint16(22, true), 2); // stereo
    assert.equal(v16.getUint32(24, true), rate);
    assert.equal(v16.getUint16(32, true), 4); // blockAlign
    assert.equal(v16.getUint16(34, true), 16);
    assert.equal(v16.getUint32(40, true), 4 * 4);
    assert.equal(v16.getInt16(44 + 2 * 4, true), -32768); // clamped -1.5
    assert.equal(v16.getInt16(44 + 3 * 4, true), 32767); // clamped +1.5
    assert.equal(v16.getInt16(44 + 3 * 4 + 2, true), 0); // zero padded

    const wav24 = encodeStereoPcmToWav(left, right, rate, {
      bitDepth: 24,
      targetDurationSec: 2 / rate,
    });
    const v24 = new DataView(wav24.buffer);
    assert.equal(v24.getUint16(32, true), 6);
    assert.equal(v24.getUint16(34, true), 24);
    assert.equal(v24.getUint32(40, true), 2 * 6);
    assert.equal(wav24.byteLength, 44 + 12);
    assert.equal(computeWavFrameCount(24, 24, 48000), 48000);
  });

  it('muxes lossless PNG-in-MOV with alpha depth=32, colr nclx tag, hold stts, and PCM audio', () => {
    const fakePngA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const fakePngB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8, 9, 10]);
    const mov = buildMovPngVideo({
      width: 320,
      height: 180,
      fps: 24,
      alpha: true,
      colorTag: { primaries: 1, transfer: 13, matrix: 1, fullRange: true },
      frames: [
        { pngBytes: fakePngA, hold: 2 },
        { pngBytes: fakePngB, hold: 1 },
      ],
      audioPcm: {
        left: new Float32Array(6000),
        right: new Float32Array(6000),
        sampleRate: 48000,
      },
    });

    assert.equal(readAscii(mov, 4, 4), 'ftyp');
    assert.equal(readAscii(mov, 8, 4), 'qt  ');
    assert.ok(findAscii(mov, 'mdat') > 0);
    assert.ok(findAscii(mov, 'moov') > 0);
    const pngIdx = findAscii(mov, 'png ');
    assert.ok(pngIdx > 0, 'video sample entry should be png ');
    // depth field sits at offset 74 bytes after 'png ' box payload start (pngIdx + 4 + 74)
    const depth = new DataView(mov.buffer).getUint16(pngIdx + 4 + 74, false);
    assert.equal(depth, 32, 'alpha PNG-in-MOV must advertise 32-bit depth');
    assert.ok(findAscii(mov, 'colr') > 0);
    assert.ok(findAscii(mov, 'nclx') > 0);
    assert.ok(findAscii(mov, 'sowt') > 0, 'PCM audio track should use sowt');
    assert.equal(findAscii(mov, 'stco') > 0, true);
  });

  it('muxes WebM-with-Alpha EBML containing AlphaMode=1, Colour, and BlockAdditions BlockAddID=1', () => {
    const muxer = new WebmAlphaMuxer({
      codec: 'V_VP9',
      width: 128,
      height: 128,
      frameRate: 24,
      colorTag: {
        matrixCoefficients: 1,
        range: 2,
        transferCharacteristics: 13,
        primaries: 1,
      },
      audio: {
        codec: 'A_OPUS',
        sampleRate: 48000,
        numberOfChannels: 2,
      },
    });
    muxer.addVideoAlphaFrame({
      colorData: new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00, 0x01]),
      alphaData: new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00, 0x02]),
      isKey: true,
      timestampUs: 0,
      durationUs: 41667,
    });
    muxer.addVideoAlphaFrame({
      colorData: new Uint8Array([0x82, 0x00, 0x03]),
      alphaData: new Uint8Array([0x82, 0x00, 0x04]),
      isKey: false,
      timestampUs: 41667,
      durationUs: 41667,
    });
    muxer.addAudioChunk({
      data: new Uint8Array([0xfc, 0xff, 0xfe]),
      isKey: true,
      timestampUs: 0,
    });

    const bytes = muxer.finalize();
    // EBML header magic
    assert.deepEqual([...bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
    assert.ok(findAscii(bytes, 'webm') > 0);
    assert.ok(findAscii(bytes, 'V_VP9') > 0);
    assert.ok(findAscii(bytes, 'A_OPUS') > 0);
    // AlphaMode element ID (0x53 0xC0) with size 1 (0x81) and value 1 (0x01)
    assert.ok(findSequence(bytes, [0x53, 0xc0, 0x81, 0x01]) > 0, 'AlphaMode=1 must be present');
    // Colour element ID (0x55 0xB0)
    assert.ok(findSequence(bytes, [0x55, 0xb0]) > 0, 'Colour metadata must be present');
    // BlockAdditions (0x75 0xA1) & BlockAddID=1 (0xEE 0x81 0x01)
    assert.ok(findSequence(bytes, [0x75, 0xa1]) > 0, 'BlockAdditions must be present');
    assert.ok(findSequence(bytes, [0xee, 0x81, 0x01]) > 0, 'BlockAddID=1 must be present');
    assert.ok(findSequence(bytes, [0xa0]) > 0, 'BlockGroup must be present');
  });

  it('resolves bitrate presets, custom bounds, color metadata, and alpha-only WebM candidates', () => {
    assert.equal(resolveVideoBitrateBps('1080p', 'standard'), 4_500_000);
    assert.equal(resolveVideoBitrateBps('4k', 'high'), 35_000_000);
    assert.equal(resolveVideoBitrateBps('4k', 'master'), 80_000_000);
    assert.equal(resolveVideoBitrateBps('1080p', 'custom', 500), 200_000_000);
    assert.equal(resolveVideoBitrateBps('1080p', 'custom', 0.1), 1_000_000);

    const srgb = resolveVideoColorSpaceInit('srgb', 'full');
    assert.equal(srgb.webCodecs.transfer, 'iec61966-2-1');
    assert.equal(srgb.webCodecs.fullRange, true);
    assert.equal(srgb.iso.transfer, 13);
    assert.equal(srgb.iso.matroskaRange, 2);
    assert.equal(srgb.ffmpeg.range, 'pc');

    const alphaCandidates = buildWebCodecsCandidates(1920, 1080, 'webm', '1080p', {
      alpha: true,
      bitrateOverride: 18_000_000,
    });
    assert.ok(alphaCandidates.length > 0);
    assert.ok(alphaCandidates.every((c) => c.container === 'webm' && c.bitrate === 18_000_000));
    assert.equal(intermediateSupportsAlpha('prores-4444'), true);
    assert.equal(intermediateSupportsAlpha('prores-422-hq'), false);
    assert.equal(intermediateSupportsAlpha('dnxhr-hqx'), false);
  });

  it('runs multi-shot export queue with pause/resume, exact failed frame reporting, and retry without re-running completed shots', async () => {
    const queue = new ExportQueueController();
    queue.enqueue([
      { id: 's1', shotId: 'shot1', shotName: 'Cut 01', totalFrames: 5 },
      { id: 's2', shotId: 'shot2', shotName: 'Cut 02', totalFrames: 5 },
      { id: 's3', shotId: 'shot3', shotName: 'Cut 03', totalFrames: 5 },
    ]);

    const runs: string[] = [];
    let shouldFailShot2 = true;
    let shouldPauseAfterShot1 = true;

    const runner = async (
      job: { shotId: string },
      ctx: { isPauseRequested: () => boolean; onProgress: (c: number, t: number) => void },
    ) => {
      runs.push(job.shotId);
      ctx.onProgress(2, 5);
      if (job.shotId === 'shot1' && shouldPauseAfterShot1) {
        shouldPauseAfterShot1 = false;
        queue.pause();
        return { outputName: 'cut01.mov', paused: true };
      }
      if (job.shotId === 'shot2' && shouldFailShot2) {
        shouldFailShot2 = false;
        throw new ExportFrameError('Simulated decode error', 3, 'shot2'); // 1-based frame 4
      }
      ctx.onProgress(5, 5);
      return { outputName: `${job.shotId}.mov` };
    };

    const snapPaused = await queue.start(runner);
    assert.equal(snapPaused.paused, true);
    assert.deepEqual(runs, ['shot1']);

    // Resume retries paused shot1, fails shot2 at frame 4, finishes shot3
    queue.resume();
    await new Promise((r) => setTimeout(r, 30));
    const snapAfterFail = queue.getSnapshot();
    assert.equal(snapAfterFail.jobs[0].status, 'done');
    assert.equal(snapAfterFail.jobs[1].status, 'failed');
    assert.equal(snapAfterFail.jobs[1].failedFrameIndex, 4);
    assert.equal(snapAfterFail.jobs[2].status, 'done');

    // Retry only failed shots -> shot1 and shot3 must NOT re-run
    const beforeRetryCount = runs.filter((id) => id === 'shot1').length;
    assert.equal(queue.retryAllFailed(), 1);
    const snapFinal = await queue.start(runner);
    assert.equal(snapFinal.completedCount, 3);
    assert.equal(snapFinal.failedCount, 0);
    assert.equal(runs.filter((id) => id === 'shot1').length, beforeRetryCount);
    assert.equal(runs.filter((id) => id === 'shot2').length, 2);
  });

  it('handles repeated pause -> resume -> cancel without leaving dangling artifacts', async () => {
    const queue = new ExportQueueController();
    queue.enqueue([
      { id: 'c1', shotId: 'cut1', shotName: 'Cut 1', totalFrames: 4 },
      { id: 'c2', shotId: 'cut2', shotName: 'Cut 2', totalFrames: 4 },
      { id: 'c3', shotId: 'cut3', shotName: 'Cut 3', totalFrames: 4 },
    ]);

    const writtenFiles = new Set<string>();
    const cleanedFiles: string[] = [];
    let pausesRemaining = 2;

    const runner = async (
      job: { shotId: string },
      ctx: {
        signal: AbortSignal;
        isPauseRequested: () => boolean;
        onProgress: (c: number, t: number) => void;
      },
    ) => {
      if (job.shotId === 'cut1' && pausesRemaining > 0) {
        pausesRemaining--;
        ctx.onProgress(1, 4);
        queue.pause();
        return { paused: true };
      }
      if (job.shotId === 'cut2') {
        const tmp = `${job.shotId}.tmp`;
        writtenFiles.add(tmp);
        ctx.onProgress(2, 4);
        queue.cancel();
        if (ctx.signal.aborted) {
          writtenFiles.delete(tmp);
          cleanedFiles.push(tmp);
          const abortErr = new Error('Export cancelled');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
      }
      ctx.onProgress(4, 4);
      return { outputName: `${job.shotId}.mov` };
    };

    const s1 = await queue.start(runner);
    assert.equal(s1.paused, true);
    assert.equal(s1.jobs[0].status, 'paused');

    queue.resume();
    await new Promise((r) => setTimeout(r, 20));
    const s2 = queue.getSnapshot();
    assert.equal(s2.paused, true);
    assert.equal(s2.jobs[0].status, 'paused');

    queue.resume();
    await new Promise((r) => setTimeout(r, 30));
    const s3 = queue.getSnapshot();
    assert.equal(s3.jobs[0].status, 'done');
    assert.equal(s3.jobs[1].status, 'cancelled');
    assert.equal(s3.jobs[2].status, 'cancelled');
    assert.equal(writtenFiles.size, 0, 'cancelled shot must clean up temp files');
    assert.deepEqual(cleanedFiles, ['cut2.tmp']);
  });
});
