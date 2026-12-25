import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendAudioTake,
  computeCalibratedTrimStart,
  normalizeAudioTrackMeta,
  selectAudioTake,
} from '@atelier/shared';
import {
  classifyRecordError,
  encodePcmToWavBlob,
  trimLeadingPcmSamples,
} from '../src/engine/audioRecorder';

test('encodePcmToWavBlob outputs valid 16-bit mono RIFF/WAVE header and samples', async () => {
  const sampleRate = 48000;
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const blob = encodePcmToWavBlob(samples, sampleRate);
  assert.equal(blob.type, 'audio/wav');
  const buf = await blob.arrayBuffer();
  const view = new DataView(buf);
  const tag = (off: number) => String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(tag(36), 'data');
  assert.equal(view.getUint32(40, true), samples.length * 2);
  assert.equal(view.getInt16(44, true), 0);
  assert.ok(view.getInt16(46, true) > 16000);
  assert.ok(view.getInt16(48, true) < -16000);
});

test('trimLeadingPcmSamples compensates positive and negative latency within 1 sample', () => {
  const sr = 48000;
  const src = new Float32Array(4800);
  for (let i = 0; i < src.length; i++) src[i] = i / 4800;

  const trimmed = trimLeadingPcmSamples(src, sr, 25); // 25ms = 1200 samples
  assert.equal(trimmed.length, 3600);
  assert.ok(Math.abs(trimmed[0] - src[1200]) < 1e-6);

  const padded = trimLeadingPcmSamples(src, sr, -10); // -10ms = 480 zero samples prepended
  assert.equal(padded.length, 5280);
  assert.equal(padded[0], 0);
  assert.equal(padded[479], 0);
  assert.ok(Math.abs(padded[480] - src[0]) < 1e-6);
});

test('classifyRecordError maps DOM exception names accurately', () => {
  assert.equal(classifyRecordError({ name: 'NotAllowedError' }), 'permissionDenied');
  assert.equal(classifyRecordError({ name: 'NotFoundError' }), 'deviceNotFound');
  assert.equal(classifyRecordError({ name: 'NotReadableError' }), 'deviceBusy');
  assert.equal(classifyRecordError(new Error('boom')), 'unknown');
});

test('takes history preserves previous recordings and switches cleanly', () => {
  const initial = normalizeAudioTrackMeta({
    localAssetId: 'aud_1',
    fileName: 'take1.wav',
    durationSec: 2.5,
    startFrame: 12,
    volume: 0.8,
    muted: false,
  });
  const afterTake2 = appendAudioTake(initial, {
    id: 't2',
    localAssetId: 'aud_2',
    fileName: 'take2.wav',
    durationSec: 3.0,
    recordedAt: 1000,
    latencyMs: 30,
  });
  assert.equal(afterTake2.localAssetId, 'aud_2');
  assert.equal(afterTake2.takes?.length, 2);
  assert.equal(afterTake2.activeTakeId, 't2');
  assert.equal(afterTake2.startFrame, 12);

  const reverted = selectAudioTake(afterTake2, afterTake2.takes![0].id);
  assert.equal(reverted.localAssetId, 'aud_1');
  assert.equal(reverted.durationSec, 2.5);
  assert.equal(computeCalibratedTrimStart(42), 0.042);
  assert.equal(computeCalibratedTrimStart(-15), 0);
});
