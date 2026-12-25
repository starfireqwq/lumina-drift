import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachmentHashesOf, computeAudioPlaybackWindow, liveVideoLength, liveVideoTime, mixPcmChannels, normalizeAudioTrackMeta, normalizeLiveLayerMeta, normalizeLiveVideo, planExportAudioMix, resolveAudioClipFrameRange,
  trimmedVideo, videoAtSpeed, type LayerModel, type LiveVideoParams,
} from '@atelier/shared';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { soundLike, videoLike } from '../src/components/workspace/useVideoObjects.ts';
import { isVideoLayer, planLayerMerge } from '../src/components/workspace/layerMergePlan.ts';
import { animationDisplay, exportSegments } from '../src/engine/AnimationEngine.ts';
import { readMp4Sound, readMp4Video } from '../src/engine/video/mp4Demux.ts';
import { videoFingerprint } from '../src/engine/video/videoFiles.ts';
import { timelineFps, videoAt, videoOf, videosEnd } from '../src/engine/video/videoLayer.ts';
import { VideoStage } from '../src/engine/video/VideoStage.ts';
import { isVideoFile } from '../src/utils/imageImport.ts';

const PART = 'a'.repeat(64), SMALL = 'b'.repeat(64);
const video = (more: Partial<LiveVideoParams> = {}): LiveVideoParams => ({ duration: 10, fps: 24, start: 0, in: 0, out: 10, speed: 1, ...more });
const layer = (id: string, shown: Partial<LiveVideoParams> | null, more: Partial<LayerModel> = {}): LayerModel => ({
  id, canvasId: 'c', name: id, layerType: 'raster', blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false, sortOrder: 0, parentId: null, ownerId: 'me',
  meta: shown ? {
    live: {
      kind: 'file', bake: { rev: 1, fingerprint: 'x' },
      params: { fileName: 'v.mp4', contentHash: 'h1', width: 1920, height: 1080, placement: { x: 0, y: 0, scale: 1 }, parts: [PART], mime: 'video/mp4', video: video(shown) },
    },
  } : null,
  ...more,
}) as unknown as LayerModel;
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('a stored video keeps its part, start and speed, and damaged numbers become usable ones', () => {
  const stored = normalizeLiveVideo(JSON.parse(JSON.stringify(video({ start: 12, in: 1, out: 4, speed: 2, timeline: 24, link: 'abc-1' }))));
  assert.deepEqual(stored, video({ start: 12, in: 1, out: 4, speed: 2, timeline: 24, link: 'abc-1' }));
  const bad = normalizeLiveVideo({ duration: 10, in: 8, out: 3, start: -5, speed: 0, link: 'not a mark!' })!;
  assert.deepEqual([bad.in, bad.out, bad.start, bad.link], [0, 10, 0, undefined]);
  assert.ok(bad.speed > 0);
  assert.equal(normalizeLiveVideo({ duration: 0 }), null);
  assert.equal(normalizeLiveVideo(null), null);
});

test('every timeline frame shows the picture in the middle of that frame', () => {
  const v = video({ start: 5 });
  assert.equal(liveVideoLength(v, 24), 240);
  assert.equal(liveVideoTime(v, 4, 24), null);
  assert.equal(liveVideoTime(v, 245, 24), null);
  for (const frame of [5, 6, 100, 244]) assert.equal(Math.floor(liveVideoTime(v, frame, 24)! * 24), frame - 5);
  // Twice as fast: half as long, every second picture
  const fast = videoAtSpeed(v, 2);
  assert.equal(liveVideoLength(fast, 24), 120);
  assert.equal(Math.floor(liveVideoTime(fast, 15, 24)! * 24), 21);
});

test('trimming keeps what stays in its place and goes no further than the file', () => {
  const v = video({ start: 10 });
  const head = trimmedVideo(v, 'head', 34, 24);
  near(head.in, 1);
  assert.equal(head.start, 34);
  near(liveVideoTime(head, 50, 24)!, liveVideoTime(v, 50, 24)!);
  const back = trimmedVideo(head, 'head', 0, 24);
  near(back.in, 0);
  assert.equal(back.start, 10);
  const tail = trimmedVideo(v, 'tail', 57, 24);
  near(tail.out, 2);
  assert.equal(liveVideoLength(tail, 24), 48);
  near(trimmedVideo(tail, 'tail', 9999, 24).out, 10);
  assert.equal(liveVideoLength(trimmedVideo(v, 'tail', 0, 24), 24), 1);
  assert.equal(trimmedVideo(v, 'head', 10, 24), v);
  // At the very start of the timeline the head cannot go before frame 0
  assert.equal(trimmedVideo(video({ in: 5, start: 2 }), 'head', -50, 24).start, 0);
});

test('a linked sound covers the same part, and moving or trimming the sound says the same about the video', () => {
  const v = video({ start: 7, in: 1, out: 5, speed: 2 });
  const plain = normalizeAudioTrackMeta({ localAssetId: 'snd_h1', fileName: 'v.mp4', durationSec: 10.02 });
  const sound = soundLike(plain, v, 24);
  assert.deepEqual([sound.startFrame, sound.endFrame, sound.trimStartSec, sound.speed], [7, 7 + 48 - 1, 1, 2]);
  const range = resolveAudioClipFrameRange(sound, 24);
  assert.equal(range.frameCount, 48);
  const moved = videoLike(v, sound, { ...sound, startFrame: 20, endFrame: 20 + 47 }, 24);
  assert.deepEqual([moved.start, moved.in, moved.out], [20, 1, 5]);
  const trimmed = videoLike(v, sound, { ...sound, startFrame: 13, trimStartSec: 1.5 }, 24);
  assert.equal(trimmed.start, 13);
  near(trimmed.in, 1.5);
  assert.equal(liveVideoLength(trimmed, 24), 42);
});

test('attachments of a video travel with the work: the whole file, or only the small copy', () => {
  assert.deepEqual(attachmentHashesOf([layer('v', {})]), [PART]);
  const small = layer('v', {});
  Object.assign((small.meta as any).live.params, { parts: undefined, preview: [SMALL] });
  assert.deepEqual(attachmentHashesOf([small]), [SMALL]);
  // A picture has no small copy
  const picture = normalizeLiveLayerMeta({ ...(small.meta as any).live, params: { ...(small.meta as any).live.params, video: undefined } });
  assert.ok(picture?.kind === 'file' && !picture.params.preview);
});

test('the timeline follows a video when no track says how fast it runs', () => {
  const alone = [layer('v', { timeline: 30, start: 10, out: 2 })];
  assert.equal(timelineFps(alone), 30);
  assert.equal(videosEnd(alone, 30), 70);
  const track = layer('f', null, { layerType: 'group', meta: { animation: { fps: 12 } } } as Partial<LayerModel>);
  assert.equal(timelineFps([...alone, track]), 12);
  assert.equal(timelineFps([]), 12);
  assert.equal(videosEnd([track], 12), 0);
  assert.equal(videoOf(track), null);
});

test('a frame shows the video at its time and hides it outside of its part', () => {
  const v = layer('v', { start: 5, out: 1 });
  assert.equal(videoAt(v, 4, 24).isVisible, false);
  assert.equal(videoAt(v, 29, 24).isVisible, false);
  near(videoAt(v, 5, 24).renderVideoTime!, 0.5 / 24, 1e-5);
  const plain = layer('p', null);
  assert.equal(videoAt(plain, 3, 24), plain);
  const shown = animationDisplay([v, plain], { time: 8, activeFolderId: null, onion: null, fps: 24 } as any, 1920, 1080);
  near((shown.find((l) => l.id === 'v') as any).renderVideoTime, 3.5 / 24, 1e-5);
});

test('an export has one picture per frame while a video runs, and holds the rest', () => {
  const v = layer('v', { start: 2, out: 0.25 });
  const list = exportSegments([v, layer('p', null)] as any, 0, 19, null, 1920, 1080, 24);
  assert.equal(list.reduce((sum, { hold }) => sum + hold, 0), 20);
  assert.deepEqual(list.map(({ time }) => time), [0, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(list.at(-1)!.hold, 12);
});

test('a video is not merged into one picture by accident', () => {
  const layers = [layer('below', null, { sortOrder: 0 }), layer('v', {}, { sortOrder: 1 }), layer('top', null, { sortOrder: 2 })];
  assert.ok(isVideoLayer(layers[1]) && !isVideoLayer(layers[0]));
  const plan = (...ids: string[]) => { const p = planLayerMerge(layers, ids, () => true); return p.kind === 'blocked' ? p.reason : p.kind; };
  assert.equal(plan('v'), 'video');
  assert.equal(plan('below', 'v'), 'video');
  assert.equal(plan('top'), 'down');
});

test('video files are told from pictures by type or by name', () => {
  assert.ok(isVideoFile(new File([], 'a.bin', { type: 'video/mp4' })));
  assert.ok(isVideoFile(new File([], 'A.MOV')));
  assert.ok(!isVideoFile(new File([], 'a.png', { type: 'image/png' })));
});

test('the index of an MP4 gives every picture its place, time and order', async () => {
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'avc', width: 64, height: 48 }, audio: { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 }, fastStart: 'in-memory' });
  const avcC = new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 1, 0x68]);
  // Decoded 0 2 1 4 3: the third picture is needed before the second one
  const order = [0, 2, 1, 4, 3];
  order.forEach((at, i) => muxer.addVideoChunkRaw(new Uint8Array(10 + i).fill(i + 1), i === 0 ? 'key' : 'delta', at * 40_000, 40_000,
    i === 0 ? { decoderConfig: { codec: 'avc1.64001f', codedWidth: 64, codedHeight: 48, description: avcC } } as any : undefined, (at - i) * 40_000));
  for (let i = 0; i < 4; i++) {
    muxer.addAudioChunkRaw(new Uint8Array(20 + i).fill(200 + i), 'key', i * 21_333, 21_333,
      i === 0 ? { decoderConfig: { codec: 'mp4a.40.2', numberOfChannels: 2, sampleRate: 48000, description: new Uint8Array([0x11, 0x90]) } } as any : undefined);
  }
  muxer.finalize();
  const file = new Blob([target.buffer]);
  const index = await readMp4Video(file);
  assert.ok(index);
  assert.deepEqual([index.codedWidth, index.codedHeight, index.rotation, index.hasAudio, index.samples.length], [64, 48, 0, true, 5]);
  assert.equal(index.codec.toLowerCase(), 'avc1.64001f');
  near(index.fps, 25, 0.01);
  const first = index.samples[0].time;
  assert.deepEqual(index.samples.map(({ time }) => Math.round((time - first) / 0.04)), order);
  assert.deepEqual(index.samples.map(({ key }) => key), [true, false, false, false, false]);
  for (const [i, { offset, size }] of index.samples.entries()) {
    const bytes = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    assert.deepEqual([...bytes], new Array(10 + i).fill(i + 1));
  }
  const sound = await readMp4Sound(file);
  assert.ok(sound);
  assert.deepEqual([sound.sampleRate, sound.channels, sound.samples.length], [48000, 2, 4]);
  assert.equal(new Uint8Array(await file.slice(sound.samples[2].offset, sound.samples[2].offset + 1).arrayBuffer())[0], 202);
});

test('a cut off or foreign file is refused instead of guessed at', async () => {
  assert.equal(await readMp4Video(new Blob([new Uint8Array(500).fill(7)])), null);
  assert.equal(await readMp4Video(new Blob([])), null);
  assert.equal(await readMp4Sound(new Blob(['RIFF....AVI LIST'])), null);
});

test('the fingerprint tells files apart by size, beginning, middle and end', async () => {
  const bytes = new Uint8Array(5 * 1024 * 1024);
  const base = await videoFingerprint(new Blob([bytes]));
  assert.equal(await videoFingerprint(new Blob([bytes])), base);
  for (const at of [10, bytes.length / 2, bytes.length - 3]) {
    const other = bytes.slice();
    other[at] = 1;
    assert.notEqual(await videoFingerprint(new Blob([other])), base);
  }
  assert.notEqual(await videoFingerprint(new Blob([bytes, 'x'])), base);
});

test('a piece that arrives while the file is being read is not missed', async () => {
  const v = layer('v', {});
  let reads = 0;
  const stage: VideoStage = new VideoStage({
    grid: () => ({ width: 1920, height: 1080, tileSize: 256 }), onPicture: () => {}, isHeld: () => false, maxSide: () => 8192,
    read: async () => {
      if (++reads === 1) {
        // The last piece lands after it was looked for
        await Promise.resolve();
        stage.retry('v');
      }
      return null;
    },
  });
  stage.sync([v]);
  assert.equal(await stage.open(v), null);
  assert.equal(reads, 2);
  // Nothing new: not read again and again
  assert.equal(await stage.open(v), null);
  assert.equal(reads, 2);
  stage.retry('v');
  await stage.open(v);
  assert.equal(reads, 3);
  stage.destroy();
});

test('sound at another speed is heard and exported from the same place as the picture', () => {
  const v = video({ start: 24, in: 2, out: 6, speed: 2 });
  const sound = soundLike(normalizeAudioTrackMeta({ localAssetId: 'snd_h1', fileName: 'v.mp4', durationSec: 10 }), v, 24);
  const now = computeAudioPlaybackWindow(sound, 36, 24)!;
  near(now.bufferOffsetSec, 3); // half a second in, at twice the speed
  near(now.playDurationSec, 3);
  near(now.bufferOffsetSec, liveVideoTime(v, 36, 24)! - 1 / 24);
  assert.equal(computeAudioPlaybackWindow(sound, 72, 24), null);
  const plan = planExportAudioMix([{ layerId: 'a', meta: sound }], 0, 95, 24);
  assert.equal(plan.clips.length, 1);
  const [clip] = plan.clips;
  near(clip.timelineStartSec, 1);
  near(clip.playDurationSec, 2);
  near(clip.sourceOffsetSec, 2);
  // A sound that says which second it is in
  const rate = 8000, source = Float32Array.from({ length: 10 * rate }, (_, i) => i / rate / 10);
  const mix = mixPcmChannels(rate, plan.totalDurationSec, [{ ...clip, left: source, sampleRate: rate }]);
  near(mix.left[Math.round(1.5 * rate)], 0.3, 1e-3);
  near(mix.left[Math.round(2.75 * rate)], 0.55, 1e-3);
  assert.equal(mix.left[Math.round(0.5 * rate)], 0);
  assert.equal(mix.left[Math.round(3.5 * rate)], 0);
});
