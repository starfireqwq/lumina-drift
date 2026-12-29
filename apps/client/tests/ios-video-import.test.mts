import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import test from 'node:test';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { safeRandomUuid } from '../src/components/workspace/useVideoObjects.ts';
import { closeVideoElement, openVideoElement, probeVideoDuration } from '../src/engine/video/videoClip.ts';
import { videoFingerprint } from '../src/engine/video/videoFiles.ts';

function override(target: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  return () => {
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  };
}

test('HTTP and HTTPS produce the same 40-character video fingerprint', async (t) => {
  t.after(override(globalThis, 'crypto', webcrypto));
  const bytes = Uint8Array.from([0, 255, 128, 42, 1]);
  const file = new Blob([bytes]);
  const expected = createHash('sha256').update(String(file.size)).update(bytes).digest('hex').slice(0, 40);
  assert.equal(await videoFingerprint(file), expected);
  t.after(override(webcrypto, 'subtle', undefined));
  assert.equal(await videoFingerprint(file), expected);
});

test('video links use distinct UUID v4 values without randomUUID', (t) => {
  t.after(override(globalThis, 'crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) }));
  const ids = new Set(Array.from({ length: 100 }, () => safeRandomUuid()));
  assert.equal(ids.size, 100);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('MP4 duration comes from the sample table without creating a video element', async (t) => {
  t.after(override(globalThis, 'document', undefined));
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'avc', width: 64, height: 48 }, fastStart: 'in-memory' });
  const description = new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 1, 0x68]);
  muxer.addVideoChunkRaw(new Uint8Array(10), 'key', 0, 500_000, {
    decoderConfig: { codec: 'avc1.64001f', codedWidth: 64, codedHeight: 48, description },
  });
  muxer.addVideoChunkRaw(new Uint8Array(10), 'delta', 500_000, 500_000);
  muxer.finalize();
  assert.equal(await probeVideoDuration(new Blob([target.buffer])), 1);
});

for (const seekDecodes of [true, false]) {
  test(`WebKit metadata-only load wakes once and cleans up (seek decodes: ${seekDecodes})`, async (t) => {
    const attrs = new Set<string>();
    let plays = 0, pauses = 0, loads = 0, sought = 0;
    const video = {
      style: {}, src: '', parentNode: null as object | null,
      muted: false, defaultMuted: false, playsInline: false, preload: '',
      duration: 3, videoWidth: 640, readyState: 0,
      onloadedmetadata: null as (() => void) | null,
      onseeked: null as (() => void) | null,
      setAttribute(name: string) { attrs.add(name); },
      removeAttribute(name: string) { if (name === 'src') this.src = ''; },
      remove() { this.parentNode = null; },
      load() {
        loads++;
        if (!this.src) return;
        assert.ok(this.parentNode);
        this.readyState = 1;
        this.onloadedmetadata?.();
      },
      async play() { plays++; },
      pause() { pauses++; },
      set currentTime(value: number) {
        sought = value;
        if (seekDecodes) {
          this.readyState = 2;
          this.onseeked?.();
        }
      },
    };
    const body = { appendChild(el: typeof video) { el.parentNode = body; } };
    t.after(override(globalThis, 'document', { body, createElement: () => video }));
    const el = await openVideoElement(new Blob(['video']), 3000);
    const url = el.src;
    try {
      assert.equal(el.parentNode, body);
      assert.ok(el.muted && el.defaultMuted && el.playsInline);
      assert.equal(el.preload, 'auto');
      assert.deepEqual(attrs, new Set(['muted', 'playsinline', 'webkit-playsinline']));
      assert.deepEqual([loads, plays, pauses, sought], [1, 1, 1, 0.001]);
      assert.equal(el.readyState, seekDecodes ? 2 : 1);
      assert.match(url, /^blob:/);
    } finally {
      closeVideoElement(el);
    }
    assert.equal(el.parentNode, null);
    assert.equal(el.src, '');
    assert.equal(loads, 2);
    assert.equal(el.onseeked, null);
  });
}
