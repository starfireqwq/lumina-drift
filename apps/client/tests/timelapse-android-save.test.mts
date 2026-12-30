import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as mp4 from 'mp4-muxer';
import * as webm from 'webm-muxer';
import { createVideoBlobTarget } from '../src/engine/androidExport.ts';

// Compare synthetic muxer output, including the header patches made during finalize.
// Only the small reference fixtures use an ArrayBufferTarget.
async function comparePages(blob: Blob, reference: ArrayBuffer) {
  assert.equal(blob.size, reference.byteLength);
  const page = 256 * 1024;
  assert.ok(blob.size > page * 3);
  for (let p = 0; p < blob.size; p += page) {
    const data = new Uint8Array(await blob.slice(p, p + page).arrayBuffer());
    assert.ok(Buffer.from(data).equals(Buffer.from(reference, p, data.length)), 'different page at ' + p);
  }
}

test('VP9 WebM pages preserve seek, duration and cluster size rewrites', async () => {
  const output = createVideoBlobTarget();
  const reference = new webm.ArrayBufferTarget();
  for (const target of [reference, new webm.StreamTarget(output.options)]) {
    const muxer = new webm.Muxer({
      target, video: { codec: 'V_VP9', width: 1080, height: 1440, frameRate: 30 },
      firstTimestampBehavior: 'offset',
    });
    for (let i = 0; i < 900; i++) {
      muxer.addVideoChunkRaw(new Uint8Array(1531).fill(i), i % 60 === 0 ? 'key' : 'delta', Math.round(i * 1e6 / 30));
    }
    muxer.finalize();
  }
  await comparePages(output.finish('video/webm'), reference.buffer);
});

test('AVC MP4 pages preserve media size patches and end-of-file index', async (t) => {
  t.mock.method(Date, 'now', () => 1700000000000);
  const output = createVideoBlobTarget();
  const reference = new mp4.ArrayBufferTarget();
  for (const target of [reference, new mp4.StreamTarget(output.options)]) {
    const muxer = new mp4.Muxer({
      target, video: { codec: 'avc', width: 1080, height: 1440, frameRate: 30 },
      fastStart: false, firstTimestampBehavior: 'offset',
    });
    for (let i = 0; i < 900; i++) {
      muxer.addVideoChunkRaw(new Uint8Array(1531).fill(i), i % 60 === 0 ? 'key' : 'delta',
        Math.round(i * 1e6 / 30), 33333, i ? undefined : {
          decoderConfig: { codec: 'avc1.64001f', codedWidth: 1080, codedHeight: 1440,
            description: new Uint8Array([1, 100, 0, 31, 255, 225, 0, 1, 103, 1, 0, 1, 104]) },
        });
    }
    muxer.finalize();
  }
  await comparePages(output.finish('video/mp4'), reference.buffer);
});
