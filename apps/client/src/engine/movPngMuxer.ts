/**
 * Pure TypeScript QuickTime MOV muxer for lossless PNG-in-MOV video (RGBA with optional alpha)
 * plus optional uncompressed stereo 16-bit PCM (`sowt`) audio track.
 *
 * Produces standards-compliant `ftyp` ('qt  ') + `mdat` + `moov` files with:
 * - `png ` sample description (depth=32 for RGBA alpha, depth=24 for RGB opaque)
 * - `colr` `nclx` color space tags (primaries, transfer, matrix, full-range flag)
 * - Run-length compressed `stts` supporting variable hold frame durations
 * - Automatic 32-bit `stco` / 64-bit `co64` chunk offset selection
 * - Optional stereo 16-bit little-endian PCM (`sowt`) audio track
 */

import { encodeStereoPcmToSowt } from './wavEncoder';

export interface MovColorTag {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export interface MovPngFrame {
  pngBytes: Uint8Array;
  /** Number of timeline ticks/frames this picture is held */
  hold: number;
}

export interface MovAudioPcm {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface BuildMovPngOptions {
  width: number;
  height: number;
  fps: number;
  frames: readonly MovPngFrame[];
  alpha?: boolean;
  colorTag?: MovColorTag;
  audioPcm?: MovAudioPcm | null;
}

const DEFAULT_COLOR_TAG: MovColorTag = {
  primaries: 1, // BT.709
  transfer: 1, // BT.709
  matrix: 1, // BT.709
  fullRange: false,
};

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function u8(v: number): Uint8Array {
  return Uint8Array.of(v & 0xff);
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, false);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function u64(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const view = new DataView(b.buffer);
  const hi = Math.floor(v / 0x100000000);
  const lo = v >>> 0;
  view.setUint32(0, hi >>> 0, false);
  view.setUint32(4, lo, false);
  return b;
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function zeros(n: number): Uint8Array {
  return new Uint8Array(n);
}

function fixed16_16(v: number): Uint8Array {
  return u32(Math.round(v * 65536));
}

function fixed8_8(v: number): Uint8Array {
  return u16(Math.round(v * 256));
}

function identityMatrix(): Uint8Array {
  return concatBytes([
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000),
  ]);
}

function box(type: string, payloadParts: readonly Uint8Array[]): Uint8Array {
  const payload = concatBytes(payloadParts);
  const totalSize = 8 + payload.byteLength;
  return concatBytes([u32(totalSize), ascii(type), payload]);
}

function fullBox(type: string, version: number, flags: number, payloadParts: readonly Uint8Array[]): Uint8Array {
  const vf = Uint8Array.of(version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff);
  return box(type, [vf, ...payloadParts]);
}

/** Converts fps to an exact QuickTime timescale and per-frame tick duration. */
function fpsToTimebase(fps: number): { timescale: number; frameTicks: number } {
  const safeFps = Math.max(1, fps || 24);
  if (Math.abs(safeFps - Math.round(safeFps)) < 1e-4) {
    return { timescale: Math.round(safeFps) * 1000, frameTicks: 1000 };
  }
  const timescale = 60000;
  return { timescale, frameTicks: Math.max(1, Math.round(timescale / safeFps)) };
}

function buildFtyp(): Uint8Array {
  return box('ftyp', [
    ascii('qt  '),
    u32(0),
    ascii('qt  '),
  ]);
}

function buildMvhd(timescale: number, duration: number, nextTrackId: number): Uint8Array {
  return fullBox('mvhd', 0, 0, [
    u32(0), // creation_time
    u32(0), // modification_time
    u32(timescale),
    u32(duration),
    fixed16_16(1.0), // rate
    fixed8_8(1.0), // volume
    zeros(10), // reserved
    identityMatrix(),
    zeros(24), // pre_defined
    u32(nextTrackId),
  ]);
}

function buildTkhd(
  trackId: number,
  duration: number,
  width: number,
  height: number,
  isAudio: boolean,
): Uint8Array {
  // flags = 0x000003 (enabled | in_movie) | 0x000004 (in_preview)
  return fullBox('tkhd', 0, 0x000007, [
    u32(0), // creation_time
    u32(0), // modification_time
    u32(trackId),
    u32(0), // reserved
    u32(duration),
    zeros(8), // reserved
    u16(0), // layer
    u16(isAudio ? 1 : 0), // alternate_group
    fixed8_8(isAudio ? 1.0 : 0.0), // volume
    u16(0), // reserved
    identityMatrix(),
    fixed16_16(isAudio ? 0 : width),
    fixed16_16(isAudio ? 0 : height),
  ]);
}

function buildMdhd(timescale: number, duration: number): Uint8Array {
  return fullBox('mdhd', 0, 0, [
    u32(0), // creation_time
    u32(0), // modification_time
    u32(timescale),
    u32(duration),
    u16(0x55c4), // language: 'und'
    u16(0), // quality / pre_defined
  ]);
}

function buildHdlr(handlerType: 'vide' | 'soun', name: string): Uint8Array {
  const nameBytes = ascii(name);
  return fullBox('hdlr', 0, 0, [
    ascii('mhlr'), // QuickTime component_type
    ascii(handlerType),
    ascii('lumd'), // component_manufacturer
    u32(0), // component_flags
    u32(0), // component_flags_mask
    u8(nameBytes.byteLength), // QuickTime pascal string length
    nameBytes,
  ]);
}

function buildDinf(): Uint8Array {
  const url = fullBox('url ', 0, 1, []); // self-contained flag
  const dref = fullBox('dref', 0, 0, [u32(1), url]);
  return box('dinf', [dref]);
}

function buildOffsetBox(offsets: readonly number[], force64 = false): Uint8Array {
  const needs64 = force64 || offsets.some((o) => o > 0xffffffff);
  if (needs64) {
    return fullBox('co64', 0, 0, [
      u32(offsets.length),
      ...offsets.map((o) => u64(o)),
    ]);
  }
  return fullBox('stco', 0, 0, [
    u32(offsets.length),
    ...offsets.map((o) => u32(o)),
  ]);
}

function buildColrNclx(tag: MovColorTag): Uint8Array {
  return box('colr', [
    ascii('nclx'),
    u16(tag.primaries),
    u16(tag.transfer),
    u16(tag.matrix),
    u8(tag.fullRange ? 0x80 : 0x00),
  ]);
}

function buildVideoStsd(width: number, height: number, alpha: boolean, colorTag: MovColorTag): Uint8Array {
  // QuickTime compressor name: 32-byte pascal string
  const compName = new Uint8Array(32);
  const label = 'PNG';
  compName[0] = label.length;
  for (let i = 0; i < label.length; i++) compName[1 + i] = label.charCodeAt(i);

  const pngEntry = box('png ', [
    zeros(6), // reserved
    u16(1), // data_reference_index
    u16(0), // version
    u16(0), // revision
    ascii('appl'), // vendor
    u32(0), // temporal_quality
    u32(1023), // spatial_quality (lossless)
    u16(width),
    u16(height),
    fixed16_16(72), // h_resolution
    fixed16_16(72), // v_resolution
    u32(0), // data_size
    u16(1), // frame_count
    compName,
    u16(alpha ? 32 : 24), // depth: 32 = RGBA with alpha, 24 = RGB
    u16(0xffff), // color_table_id = -1 (default)
    buildColrNclx(colorTag),
  ]);

  return fullBox('stsd', 0, 0, [u32(1), pngEntry]);
}

function buildAudioStsd(sampleRate: number): Uint8Array {
  // QuickTime Sound Sample Description v0 for 16-bit signed little-endian PCM ('sowt')
  const sowtEntry = box('sowt', [
    zeros(6), // reserved
    u16(1), // data_reference_index
    u16(0), // version 0
    u16(0), // revision
    u32(0), // vendor
    u16(2), // channels
    u16(16), // sampleSize (bits)
    u16(0), // compressionId
    u16(0), // packetSize
    fixed16_16(sampleRate),
  ]);
  return fullBox('stsd', 0, 0, [u32(1), sowtEntry]);
}

/**
 * Builds a complete QuickTime MOV byte buffer containing lossless PNG video frames
 * (preserving RGBA alpha when `alpha !== false`) and optional stereo 16-bit PCM audio.
 */
export function buildMovPngVideo(opts: BuildMovPngOptions): Uint8Array {
  const width = Math.max(1, Math.round(opts.width));
  const height = Math.max(1, Math.round(opts.height));
  const alpha = opts.alpha !== false;
  const colorTag = opts.colorTag ?? DEFAULT_COLOR_TAG;
  const { timescale, frameTicks } = fpsToTimebase(opts.fps);

  const validFrames = opts.frames.filter((f) => f.pngBytes.byteLength > 0);
  if (validFrames.length === 0) {
    throw new Error('Cannot build MOV with zero video frames');
  }

  // Run-length encode stts entries for variable hold durations
  const sttsEntries: Array<{ count: number; delta: number }> = [];
  let totalTicks = 0;
  const sampleSizes: number[] = [];
  for (const frame of validFrames) {
    const hold = Math.max(1, Math.floor(frame.hold) || 1);
    const delta = hold * frameTicks;
    const prev = sttsEntries[sttsEntries.length - 1];
    if (prev && prev.delta === delta) prev.count++;
    else sttsEntries.push({ count: 1, delta });
    totalTicks += delta;
    sampleSizes.push(frame.pngBytes.byteLength);
  }

  const totalDurationSec = totalTicks / timescale;
  const audioSampleRate = opts.audioPcm
    ? Math.max(8000, Math.min(192000, Math.round(opts.audioPcm.sampleRate || 48000)))
    : 0;
  const audioFrameCount = opts.audioPcm
    ? Math.max(0, Math.round(totalDurationSec * audioSampleRate))
    : 0;
  const hasAudio = Boolean(opts.audioPcm && audioFrameCount > 0);
  const audioBytes = hasAudio && opts.audioPcm
    ? encodeStereoPcmToSowt(opts.audioPcm.left, opts.audioPcm.right, audioFrameCount)
    : null;

  const ftyp = buildFtyp();
  const mdatPayloadParts: Uint8Array[] = [];
  const videoRelOffsets: number[] = [];
  let mdatCursor = 0;

  for (const frame of validFrames) {
    videoRelOffsets.push(mdatCursor);
    mdatPayloadParts.push(frame.pngBytes);
    mdatCursor += frame.pngBytes.byteLength;
  }

  let audioRelOffset = 0;
  if (audioBytes && audioBytes.byteLength > 0) {
    audioRelOffset = mdatCursor;
    mdatPayloadParts.push(audioBytes);
    mdatCursor += audioBytes.byteLength;
  }

  const use64BitMdat = mdatCursor + 8 > 0xffffffff;
  const mdatHeaderSize = use64BitMdat ? 16 : 8;
  const mdatDataStart = ftyp.byteLength + mdatHeaderSize;

  const videoAbsOffsets = videoRelOffsets.map((o) => mdatDataStart + o);
  const audioAbsOffset = mdatDataStart + audioRelOffset;
  const force64 = videoAbsOffsets.some((o) => o > 0xffffffff) || (hasAudio && audioAbsOffset > 0xffffffff);

  const mdatHeader = use64BitMdat
    ? concatBytes([u32(1), ascii('mdat'), u64(mdatHeaderSize + mdatCursor)])
    : concatBytes([u32(mdatHeaderSize + mdatCursor), ascii('mdat')]);
  const mdat = concatBytes([mdatHeader, ...mdatPayloadParts]);

  // Video track
  const videoStts = fullBox('stts', 0, 0, [
    u32(sttsEntries.length),
    ...sttsEntries.flatMap((e) => [u32(e.count), u32(e.delta)]),
  ]);
  const videoStsc = fullBox('stsc', 0, 0, [
    u32(1),
    u32(1), u32(1), u32(1), // 1 sample per chunk, description index 1
  ]);
  const videoStsz = fullBox('stsz', 0, 0, [
    u32(0), // variable sample size
    u32(sampleSizes.length),
    ...sampleSizes.map((s) => u32(s)),
  ]);
  const videoStco = buildOffsetBox(videoAbsOffsets, force64);
  const videoStbl = box('stbl', [
    buildVideoStsd(width, height, alpha, colorTag),
    videoStts,
    videoStsc,
    videoStsz,
    videoStco,
  ]);
  const videoVmhd = fullBox('vmhd', 0, 1, [u16(0), u16(0), u16(0), u16(0)]);
  const videoMinf = box('minf', [videoVmhd, buildDinf(), videoStbl]);
  const videoMdia = box('mdia', [
    buildMdhd(timescale, totalTicks),
    buildHdlr('vide', 'Lumina Video'),
    videoMinf,
  ]);
  const videoTrak = box('trak', [
    buildTkhd(1, totalTicks, width, height, false),
    videoMdia,
  ]);

  const tracks: Uint8Array[] = [videoTrak];

  if (hasAudio && audioBytes) {
    const audioStts = fullBox('stts', 0, 0, [
      u32(1),
      u32(audioFrameCount),
      u32(1),
    ]);
    const audioStsc = fullBox('stsc', 0, 0, [
      u32(1),
      u32(1), u32(audioFrameCount), u32(1),
    ]);
    // For uncompressed PCM ('sowt') in MOV, stsz sample_size = 1 (or 0 with per-sample)
    // and QuickTime counts 1 sample = 1 audio frame (4 bytes for stereo 16-bit PCM).
    const audioStsz = fullBox('stsz', 0, 0, [
      u32(1),
      u32(audioFrameCount),
    ]);
    const audioStco = buildOffsetBox([audioAbsOffset], force64);
    const audioStbl = box('stbl', [
      buildAudioStsd(audioSampleRate),
      audioStts,
      audioStsc,
      audioStsz,
      audioStco,
    ]);
    const audioSmhd = fullBox('smhd', 0, 0, [u16(0), u16(0)]);
    const audioMinf = box('minf', [audioSmhd, buildDinf(), audioStbl]);
    const audioMdia = box('mdia', [
      buildMdhd(audioSampleRate, audioFrameCount),
      buildHdlr('soun', 'Lumina Audio'),
      audioMinf,
    ]);
    const audioTrak = box('trak', [
      buildTkhd(2, totalTicks, 0, 0, true),
      audioMdia,
    ]);
    tracks.push(audioTrak);
  }

  const moov = box('moov', [
    buildMvhd(timescale, totalTicks, hasAudio ? 3 : 2),
    ...tracks,
  ]);

  return concatBytes([ftyp, mdat, moov]);
}

/**
 * Streaming collector wrapper around `buildMovPngVideo` for progressive exports
 * that append PNG frames one by one and abort cleanly with no leftover artifacts.
 */
export class MovPngMuxer {
  private readonly width: number;
  private readonly height: number;
  private readonly fps: number;
  private readonly alpha: boolean;
  private readonly colorTag: MovColorTag;
  private readonly frames: MovPngFrame[] = [];
  private audioPcm: MovAudioPcm | null = null;

  constructor(opts: {
    width: number;
    height: number;
    fps: number;
    alpha?: boolean;
    colorTag?: MovColorTag;
    audioPcm?: MovAudioPcm | null;
  }) {
    this.width = opts.width;
    this.height = opts.height;
    this.fps = opts.fps;
    this.alpha = opts.alpha !== false;
    this.colorTag = opts.colorTag ?? DEFAULT_COLOR_TAG;
    this.audioPcm = opts.audioPcm ?? null;
  }

  addFrame(pngBytes: Uint8Array, hold = 1): void {
    this.frames.push({ pngBytes, hold: Math.max(1, Math.floor(hold) || 1) });
  }

  setAudioPcm(audioPcm: MovAudioPcm | null): void {
    this.audioPcm = audioPcm;
  }

  get frameCount(): number {
    return this.frames.length;
  }

  finalize(): Uint8Array {
    return buildMovPngVideo({
      width: this.width,
      height: this.height,
      fps: this.fps,
      frames: this.frames,
      alpha: this.alpha,
      colorTag: this.colorTag,
      audioPcm: this.audioPcm,
    });
  }

  dispose(): void {
    this.frames.length = 0;
    this.audioPcm = null;
  }
}
