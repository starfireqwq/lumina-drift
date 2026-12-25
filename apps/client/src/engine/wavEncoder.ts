/**
 * Stereo 16-bit / 24-bit PCM WAV encoder for animation image-sequence bundles and
 * lossless desktop intermediate video exports (MIT, zero external dependencies).
 */

export type WavBitDepth = 16 | 24;

export interface StereoWavOptions {
  /** Optional target duration in seconds to trim or zero-pad the output WAV */
  targetDurationSec?: number;
  /** Bit depth: 16-bit (standard, compact) or 24-bit (high headroom for mastering) */
  bitDepth?: WavBitDepth;
}

/**
 * Encodes stereo Float32 PCM samples (-1..1) into a standard RIFF/WAVE PCM byte buffer.
 * If `left` and `right` differ in length, the shorter channel is padded with silence.
 * If `targetDurationSec` is provided, the output is trimmed or zero-padded to match.
 */
export function encodeStereoPcmToWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  options: WavBitDepth | StereoWavOptions = 16,
): Uint8Array {
  const bitDepth: WavBitDepth =
    typeof options === 'number' ? options : (options.bitDepth === 24 ? 24 : 16);
  const targetDurationSec =
    typeof options === 'object' ? options.targetDurationSec : undefined;

  const safeRate = Math.max(8000, Math.min(192000, Math.round(sampleRate || 48000)));
  const numChannels = 2;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = safeRate * blockAlign;

  const sourceFrames = Math.max(left.length, right.length);
  const totalFrames =
    typeof targetDurationSec === 'number' && Number.isFinite(targetDurationSec) && targetDurationSec >= 0
      ? Math.max(0, Math.round(targetDurationSec * safeRate))
      : sourceFrames;

  const dataBytes = totalFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk length
  view.setUint16(20, 1, true); // AudioFormat = 1 (uncompressed PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < totalFrames; i++) {
      const l = i < left.length ? Math.max(-1, Math.min(1, left[i])) : 0;
      const r = i < right.length ? Math.max(-1, Math.min(1, right[i])) : 0;
      view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
      view.setInt16(offset + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
      offset += 4;
    }
  } else {
    for (let i = 0; i < totalFrames; i++) {
      const l = i < left.length ? Math.max(-1, Math.min(1, left[i])) : 0;
      const r = i < right.length ? Math.max(-1, Math.min(1, right[i])) : 0;
      const li = l < 0 ? Math.round(l * 0x800000) : Math.round(l * 0x7fffff);
      const ri = r < 0 ? Math.round(r * 0x800000) : Math.round(r * 0x7fffff);
      bytes[offset] = li & 0xff;
      bytes[offset + 1] = (li >> 8) & 0xff;
      bytes[offset + 2] = (li >> 16) & 0xff;
      bytes[offset + 3] = ri & 0xff;
      bytes[offset + 4] = (ri >> 8) & 0xff;
      bytes[offset + 5] = (ri >> 16) & 0xff;
      offset += 6;
    }
  }

  return bytes;
}

/**
 * Computes exact PCM frame count corresponding to an animation timeline segment.
 */
export function computeWavFrameCount(logicalFrameCount: number, fps: number, sampleRate: number): number {
  const safeFps = Math.max(1, fps || 1);
  const safeRate = Math.max(8000, Math.min(192000, Math.round(sampleRate || 48000)));
  return Math.max(0, Math.round((Math.max(0, logicalFrameCount) / safeFps) * safeRate));
}

/**
 * Encodes stereo Float32 PCM samples into interleaved little-endian signed 16-bit PCM (`sowt`)
 * raw bytes for QuickTime MOV audio tracks.
 */
export function encodeStereoPcmToSowt(
  left: Float32Array,
  right: Float32Array,
  totalFrames: number,
): Uint8Array {
  const frames = Math.max(0, Math.floor(totalFrames));
  const out = new Uint8Array(frames * 4);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (let i = 0; i < frames; i++) {
    const l = i < left.length ? Math.max(-1, Math.min(1, left[i])) : 0;
    const r = i < right.length ? Math.max(-1, Math.min(1, right[i])) : 0;
    view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    offset += 4;
  }
  return out;
}
