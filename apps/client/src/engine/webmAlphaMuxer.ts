/**
 * Pure TypeScript WebM-with-Alpha muxer (VP9 / VP8 + Alpha `AlphaMode=1` + `BlockAdditions`).
 *
 * Encodes standard Matroska/WebM EBML structure compatible with Chromium `<video>` playback
 * and modern nonlinear editors:
 * - TrackEntry includes `AlphaMode = 1` (`0x53C0`) and `Colour` (`0x55B0`) metadata
 * - Every video frame is written as a `BlockGroup` (`0xA0`) containing:
 *   - `Block` (`0xA1`) with main RGB-layer encoded chunk
 *   - `BlockAdditions` (`0x75A1`) -> `BlockMore` (`0xA6`) -> `BlockAddID = 1` (`0xEE`)
 *     + `BlockAdditional` (`0xA5`) with the matching grayscale alpha encoded chunk
 * - Optional Opus (`A_OPUS`) audio track interleaved monotonically by timestamp
 * - `Duration` and `Cues` index written for accurate length & seeking
 */

export interface WebmColorTag {
  matrixCoefficients: number; // e.g. 1=BT.709, 6=BT.601, 0=RGB
  range: 1 | 2; // 1=broadcast/limited, 2=full
  transferCharacteristics: number; // e.g. 1=BT.709, 13=IEC 61966-2-1 (sRGB), 6=BT.601
  primaries: number; // e.g. 1=BT.709, 6=BT.601
}

export interface WebmAlphaMuxerOptions {
  codec: 'V_VP9' | 'V_VP8';
  width: number;
  height: number;
  frameRate?: number;
  colorTag?: WebmColorTag;
  audio?: {
    codec: 'A_OPUS';
    sampleRate: number;
    numberOfChannels: number;
    codecPrivate?: Uint8Array;
  } | null;
}

export interface WebmVideoAlphaFrame {
  colorData: Uint8Array;
  alphaData: Uint8Array;
  isKey: boolean;
  timestampUs: number;
  durationUs?: number;
}

export interface WebmAudioChunk {
  data: Uint8Array;
  isKey: boolean;
  timestampUs: number;
}

const DEFAULT_COLOR_TAG: WebmColorTag = {
  matrixCoefficients: 1, // BT.709
  range: 1, // limited
  transferCharacteristics: 1, // BT.709
  primaries: 1, // BT.709
};

const ID_EBML = 0x1a45dfa3;
const ID_EBML_VERSION = 0x4286;
const ID_EBML_READ_VERSION = 0x42f7;
const ID_EBML_MAX_ID_LENGTH = 0x42f2;
const ID_EBML_MAX_SIZE_LENGTH = 0x42f3;
const ID_DOC_TYPE = 0x4282;
const ID_DOC_TYPE_VERSION = 0x4287;
const ID_DOC_TYPE_READ_VERSION = 0x4285;

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_MUXING_APP = 0x4d80;
const ID_WRITING_APP = 0x5741;
const ID_DURATION = 0x4489;

const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_UID = 0x73c5;
const ID_TRACK_TYPE = 0x83;
const ID_CODEC_ID = 0x86;
const ID_CODEC_PRIVATE = 0x63a2;
const ID_DEFAULT_DURATION = 0x23e383;
const ID_ALPHA_MODE = 0x53c0;
const ID_VIDEO = 0xe0;
const ID_PIXEL_WIDTH = 0xb0;
const ID_PIXEL_HEIGHT = 0xba;
const ID_COLOUR = 0x55b0;
const ID_MATRIX_COEFFICIENTS = 0x55b1;
const ID_RANGE = 0x55b9;
const ID_TRANSFER_CHARACTERISTICS = 0x55ba;
const ID_PRIMARIES = 0x55bb;

const ID_AUDIO = 0xe1;
const ID_SAMPLING_FREQUENCY = 0xb5;
const ID_CHANNELS = 0x9f;
const ID_SEEK_PRE_ROLL = 0x56bb;
const ID_CODEC_DELAY = 0x56aa;

const ID_CLUSTER = 0x1f43b675;
const ID_CLUSTER_TIMECODE = 0xe7;
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_BLOCK_DURATION = 0x9b;
const ID_REFERENCE_BLOCK = 0xfb;
const ID_BLOCK_ADDITIONS = 0x75a1;
const ID_BLOCK_MORE = 0xa6;
const ID_BLOCK_ADD_ID = 0xee;
const ID_BLOCK_ADDITIONAL = 0xa5;

const ID_CUES = 0x1c53bb6b;
const ID_CUE_POINT = 0xbb;
const ID_CUE_TIME = 0xb3;
const ID_CUE_TRACK_POSITIONS = 0xb7;
const ID_CUE_TRACK = 0xf7;
const ID_CUE_CLUSTER_POSITION = 0xf1;

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function encodeId(id: number): Uint8Array {
  if (id <= 0xff) return Uint8Array.of(id);
  if (id <= 0xffff) return Uint8Array.of((id >> 8) & 0xff, id & 0xff);
  if (id <= 0xffffff) return Uint8Array.of((id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff);
  return Uint8Array.of((id >>> 24) & 0xff, (id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff);
}

function encodeVintSize(size: number): Uint8Array {
  if (size < 0x7f) return Uint8Array.of(0x80 | size);
  if (size < 0x3fff) return Uint8Array.of(0x40 | (size >> 8), size & 0xff);
  if (size < 0x1fffff) return Uint8Array.of(0x20 | (size >> 16), (size >> 8) & 0xff, size & 0xff);
  if (size < 0x0fffffff) {
    return Uint8Array.of(
      0x10 | (size >> 24),
      (size >> 16) & 0xff,
      (size >> 8) & 0xff,
      size & 0xff,
    );
  }
  const hi = Math.floor(size / 0x100000000);
  const lo = size >>> 0;
  return Uint8Array.of(
    0x01,
    (hi >> 16) & 0xff,
    (hi >> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >> 16) & 0xff,
    (lo >> 8) & 0xff,
    lo & 0xff,
  );
}

function encodeUintData(value: number): Uint8Array {
  const n = Math.max(0, Math.floor(value));
  if (n === 0) return Uint8Array.of(0);
  const bytes: number[] = [];
  let cur = n;
  while (cur > 0) {
    bytes.unshift(cur & 0xff);
    cur = Math.floor(cur / 256);
  }
  return Uint8Array.from(bytes);
}

function encodeSignedIntData(value: number): Uint8Array {
  const n = Math.round(value);
  if (n >= -128 && n <= 127) return Uint8Array.of(n & 0xff);
  if (n >= -32768 && n <= 32767) return Uint8Array.of((n >> 8) & 0xff, n & 0xff);
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, n, false);
  return b;
}

function encodeFloat64Data(value: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, value, false);
  return b;
}

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function ebml(id: number, data: Uint8Array): Uint8Array {
  return concat([encodeId(id), encodeVintSize(data.byteLength), data]);
}

function ebmlMaster(id: number, children: readonly Uint8Array[]): Uint8Array {
  return ebml(id, concat(children));
}

function ebmlUint(id: number, value: number): Uint8Array {
  return ebml(id, encodeUintData(value));
}

function ebmlInt(id: number, value: number): Uint8Array {
  return ebml(id, encodeSignedIntData(value));
}

function ebmlFloat(id: number, value: number): Uint8Array {
  return ebml(id, encodeFloat64Data(value));
}

function ebmlString(id: number, value: string): Uint8Array {
  return ebml(id, encodeAscii(value));
}

function buildBlockHeader(trackNumber: number, relativeTimeMs: number, keyFlag: boolean): Uint8Array {
  const b = new Uint8Array(4);
  const view = new DataView(b.buffer);
  b[0] = 0x80 | (trackNumber & 0x7f);
  view.setInt16(1, Math.max(-32768, Math.min(32767, Math.round(relativeTimeMs))), false);
  b[3] = keyFlag ? 0x80 : 0x00;
  return b;
}

/** Builds a minimal RFC 7845 OpusHead private codec header for WebM `A_OPUS`. */
export function buildDefaultOpusHead(sampleRate = 48000, channels = 2): Uint8Array {
  const b = new Uint8Array(19);
  const view = new DataView(b.buffer);
  const sig = 'OpusHead';
  for (let i = 0; i < sig.length; i++) b[i] = sig.charCodeAt(i);
  b[8] = 1; // version
  b[9] = Math.max(1, Math.min(255, channels));
  view.setUint16(10, 312, true); // pre-skip (typical libopus 48kHz)
  view.setUint32(12, Math.max(8000, Math.round(sampleRate)), true);
  view.setInt16(16, 0, true); // output gain
  b[18] = 0; // channel mapping family
  return b;
}

export class WebmAlphaMuxer {
  private readonly codec: 'V_VP9' | 'V_VP8';
  private readonly width: number;
  private readonly height: number;
  private readonly frameRate?: number;
  private readonly colorTag: WebmColorTag;
  private readonly audio?: WebmAlphaMuxerOptions['audio'];
  private readonly videoFrames: WebmVideoAlphaFrame[] = [];
  private readonly audioChunks: WebmAudioChunk[] = [];
  private audioCodecPrivate?: Uint8Array;

  constructor(options: WebmAlphaMuxerOptions) {
    this.codec = options.codec;
    this.width = Math.max(1, Math.round(options.width));
    this.height = Math.max(1, Math.round(options.height));
    this.frameRate = options.frameRate;
    this.colorTag = options.colorTag ?? DEFAULT_COLOR_TAG;
    this.audio = options.audio ?? null;
    this.audioCodecPrivate = options.audio?.codecPrivate;
  }

  addVideoAlphaFrame(frame: WebmVideoAlphaFrame): void {
    this.videoFrames.push(frame);
  }

  addAudioChunk(chunk: WebmAudioChunk, codecPrivate?: Uint8Array): void {
    if (codecPrivate && !this.audioCodecPrivate) {
      this.audioCodecPrivate = codecPrivate;
    }
    this.audioChunks.push(chunk);
  }

  get frameCount(): number {
    return this.videoFrames.length;
  }

  finalize(): Uint8Array {
    if (this.videoFrames.length === 0) {
      throw new Error('Cannot finalize WebM alpha muxer with zero video frames');
    }

    // Sort frames chronologically (preserve insertion order on equal timestamp)
    const videoSorted = [...this.videoFrames].sort((a, b) => a.timestampUs - b.timestampUs);
    const firstTsUs = videoSorted[0].timestampUs;
    const normVideo = videoSorted.map((f) => ({
      ...f,
      timeMs: Math.max(0, Math.round((f.timestampUs - firstTsUs) / 1000)),
      durationMs:
        typeof f.durationUs === 'number' && f.durationUs > 0
          ? Math.max(1, Math.round(f.durationUs / 1000))
          : this.frameRate
            ? Math.max(1, Math.round(1000 / Math.max(1, this.frameRate)))
            : undefined,
    }));

    const hasAudio = Boolean(this.audio && this.audioChunks.length > 0);
    const normAudio = hasAudio
      ? [...this.audioChunks]
          .sort((a, b) => a.timestampUs - b.timestampUs)
          .map((c) => ({ ...c, timeMs: Math.max(0, Math.round(c.timestampUs / 1000)) }))
      : [];

    let totalDurationMs = 0;
    for (const vf of normVideo) {
      totalDurationMs = Math.max(totalDurationMs, vf.timeMs + (vf.durationMs ?? 0));
    }
    for (const af of normAudio) {
      totalDurationMs = Math.max(totalDurationMs, af.timeMs);
    }
    if (totalDurationMs <= 0) {
      totalDurationMs = this.frameRate ? Math.round(1000 / Math.max(1, this.frameRate)) : 42;
    }

    const ebmlHeader = ebmlMaster(ID_EBML, [
      ebmlUint(ID_EBML_VERSION, 1),
      ebmlUint(ID_EBML_READ_VERSION, 1),
      ebmlUint(ID_EBML_MAX_ID_LENGTH, 4),
      ebmlUint(ID_EBML_MAX_SIZE_LENGTH, 8),
      ebmlString(ID_DOC_TYPE, 'webm'),
      ebmlUint(ID_DOC_TYPE_VERSION, 4),
      ebmlUint(ID_DOC_TYPE_READ_VERSION, 2),
    ]);

    const info = ebmlMaster(ID_INFO, [
      ebmlUint(ID_TIMECODE_SCALE, 1_000_000), // 1 ms per tick
      ebmlString(ID_MUXING_APP, 'LuminaDrift'),
      ebmlString(ID_WRITING_APP, 'LuminaDrift'),
      ebmlFloat(ID_DURATION, totalDurationMs),
    ]);

    const colourEl = ebmlMaster(ID_COLOUR, [
      ebmlUint(ID_MATRIX_COEFFICIENTS, this.colorTag.matrixCoefficients),
      ebmlUint(ID_RANGE, this.colorTag.range),
      ebmlUint(ID_TRANSFER_CHARACTERISTICS, this.colorTag.transferCharacteristics),
      ebmlUint(ID_PRIMARIES, this.colorTag.primaries),
    ]);

    const videoTrackChildren: Uint8Array[] = [
      ebmlUint(ID_TRACK_NUMBER, 1),
      ebmlUint(ID_TRACK_UID, 1),
      ebmlUint(ID_TRACK_TYPE, 1), // video
      ebmlString(ID_CODEC_ID, this.codec),
      ...(this.frameRate && this.frameRate > 0
        ? [ebmlUint(ID_DEFAULT_DURATION, Math.round(1_000_000_000 / this.frameRate))]
        : []),
      ebmlMaster(ID_VIDEO, [
        ebmlUint(ID_PIXEL_WIDTH, this.width),
        ebmlUint(ID_PIXEL_HEIGHT, this.height),
        ebmlUint(ID_ALPHA_MODE, 1),
        colourEl,
      ]),
    ];

    const trackEntries: Uint8Array[] = [ebmlMaster(ID_TRACK_ENTRY, videoTrackChildren)];

    if (hasAudio && this.audio) {
      const opusPrivate =
        this.audioCodecPrivate ??
        buildDefaultOpusHead(this.audio.sampleRate, this.audio.numberOfChannels);
      trackEntries.push(
        ebmlMaster(ID_TRACK_ENTRY, [
          ebmlUint(ID_TRACK_NUMBER, 2),
          ebmlUint(ID_TRACK_UID, 2),
          ebmlUint(ID_TRACK_TYPE, 2), // audio
          ebmlString(ID_CODEC_ID, this.audio.codec),
          ebmlUint(ID_CODEC_DELAY, 6_500_000), // 6.5ms standard Opus pre-skip
          ebmlUint(ID_SEEK_PRE_ROLL, 80_000_000), // 80ms Opus seek pre-roll
          ebml(ID_CODEC_PRIVATE, opusPrivate),
          ebmlMaster(ID_AUDIO, [
            ebmlFloat(ID_SAMPLING_FREQUENCY, this.audio.sampleRate),
            ebmlUint(ID_CHANNELS, this.audio.numberOfChannels),
          ]),
        ]),
      );
    }

    const tracks = ebmlMaster(ID_TRACKS, trackEntries);

    // Interleave video and audio into clusters split at video keyframes or >= 5000ms span
    type Packet =
      | { kind: 'video'; timeMs: number; frame: (typeof normVideo)[number] }
      | { kind: 'audio'; timeMs: number; chunk: (typeof normAudio)[number] };
    const packets: Packet[] = [
      ...normVideo.map((frame) => ({ kind: 'video' as const, timeMs: frame.timeMs, frame })),
      ...normAudio.map((chunk) => ({ kind: 'audio' as const, timeMs: chunk.timeMs, chunk })),
    ];
    packets.sort((a, b) => a.timeMs - b.timeMs || (a.kind === 'video' ? -1 : 1));

    const clusterParts: Uint8Array[] = [];
    const cueEntries: Array<{ timeMs: number; track: number; clusterPos: number }> = [];
    let currentClusterTimeMs = -1;
    let currentClusterBlocks: Uint8Array[] = [];
    let segmentCursor = info.byteLength + tracks.byteLength;
    let prevVideoTimeMs: number | null = null;

    const flushCluster = () => {
      if (currentClusterBlocks.length === 0) return;
      const clusterEl = ebmlMaster(ID_CLUSTER, [
        ebmlUint(ID_CLUSTER_TIMECODE, currentClusterTimeMs),
        ...currentClusterBlocks,
      ]);
      clusterParts.push(clusterEl);
      segmentCursor += clusterEl.byteLength;
      currentClusterBlocks = [];
    };

    for (const pkt of packets) {
      const startNew =
        currentClusterBlocks.length === 0 ||
        (pkt.kind === 'video' && pkt.frame.isKey) ||
        pkt.timeMs - currentClusterTimeMs >= 5000 ||
        pkt.timeMs - currentClusterTimeMs > 32000;

      if (startNew) {
        flushCluster();
        currentClusterTimeMs = pkt.timeMs;
      }

      if (pkt.kind === 'video') {
        if (pkt.frame.isKey) {
          cueEntries.push({ timeMs: pkt.timeMs, track: 1, clusterPos: segmentCursor });
        }
        const relMs = pkt.timeMs - currentClusterTimeMs;
        const header = buildBlockHeader(1, relMs, false);
        const block = ebml(ID_BLOCK, concat([header, pkt.frame.colorData]));
        const blockMore = ebmlMaster(ID_BLOCK_MORE, [
          ebmlUint(ID_BLOCK_ADD_ID, 1),
          ebml(ID_BLOCK_ADDITIONAL, pkt.frame.alphaData),
        ]);
        const blockAdditions = ebmlMaster(ID_BLOCK_ADDITIONS, [blockMore]);
        const groupChildren: Uint8Array[] = [block];
        if (pkt.frame.durationMs !== undefined) {
          groupChildren.push(ebmlUint(ID_BLOCK_DURATION, pkt.frame.durationMs));
        }
        if (!pkt.frame.isKey && prevVideoTimeMs !== null) {
          groupChildren.push(ebmlInt(ID_REFERENCE_BLOCK, prevVideoTimeMs - pkt.timeMs));
        }
        groupChildren.push(blockAdditions);
        currentClusterBlocks.push(ebmlMaster(ID_BLOCK_GROUP, groupChildren));
        prevVideoTimeMs = pkt.timeMs;
      } else {
        const relMs = pkt.timeMs - currentClusterTimeMs;
        const header = buildBlockHeader(2, relMs, pkt.chunk.isKey);
        currentClusterBlocks.push(ebml(ID_SIMPLE_BLOCK, concat([header, pkt.chunk.data])));
      }
    }
    flushCluster();

    const cues =
      cueEntries.length > 0
        ? ebmlMaster(
            ID_CUES,
            cueEntries.map((c) =>
              ebmlMaster(ID_CUE_POINT, [
                ebmlUint(ID_CUE_TIME, c.timeMs),
                ebmlMaster(ID_CUE_TRACK_POSITIONS, [
                  ebmlUint(ID_CUE_TRACK, c.track),
                  ebmlUint(ID_CUE_CLUSTER_POSITION, c.clusterPos),
                ]),
              ]),
            ),
          )
        : new Uint8Array(0);

    const segment = ebmlMaster(ID_SEGMENT, [info, tracks, ...clusterParts, cues]);
    return concat([ebmlHeader, segment]);
  }
}
