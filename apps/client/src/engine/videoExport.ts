export type VideoExportFormat = 'mp4' | 'webm' | 'mov';
export type VideoExportResolution = '1080p' | '2k' | '4k';
export type VideoBitratePreset = 'standard' | 'high' | 'master' | 'custom';
export type VideoColorSpaceTag = 'rec709' | 'srgb' | 'bt601';
export type VideoColorRange = 'limited' | 'full';
export type DesktopIntermediateFormat =
  | 'none'
  | 'mov-png-rgba'
  | 'prores-422-hq'
  | 'prores-4444'
  | 'dnxhr-hqx';

export interface ResolvedVideoColorSpace {
  tag: VideoColorSpaceTag;
  range: VideoColorRange;
  /** WebCodecs VideoColorSpaceInit compatible object */
  webCodecs: VideoColorSpaceInit;
  /** ISO/IEC 23091-2 / QuickTime colr nclx / Matroska Colour numeric codes */
  iso: {
    primaries: number;
    transfer: number;
    matrix: number;
    fullRange: boolean;
    matroskaRange: 1 | 2;
  };
  /** FFmpeg CLI flag names */
  ffmpeg: {
    primaries: string;
    trc: string;
    colorspace: string;
    range: 'tv' | 'pc';
  };
}

export function resolveVideoBitrateBps(
  resolution: VideoExportResolution = '4k',
  preset: VideoBitratePreset = 'standard',
  customMbps?: number,
): number {
  if (preset === 'custom') {
    const raw = typeof customMbps === 'number' && Number.isFinite(customMbps) ? customMbps : 16;
    return Math.round(Math.max(1, Math.min(200, raw)) * 1_000_000);
  }
  if (preset === 'high') {
    switch (resolution) {
      case '1080p': return 12_000_000;
      case '2k': return 20_000_000;
      case '4k':
      default: return 35_000_000;
    }
  }
  if (preset === 'master') {
    switch (resolution) {
      case '1080p': return 25_000_000;
      case '2k': return 45_000_000;
      case '4k':
      default: return 80_000_000;
    }
  }
  return getVideoBitrateForResolution(resolution);
}

export function resolveVideoColorSpaceInit(
  tag: VideoColorSpaceTag = 'rec709',
  range: VideoColorRange = 'limited',
): ResolvedVideoColorSpace {
  const fullRange = range === 'full';
  if (tag === 'srgb') {
    return {
      tag,
      range,
      webCodecs: {
        primaries: 'bt709',
        transfer: 'iec61966-2-1',
        matrix: 'bt709',
        fullRange,
      },
      iso: {
        primaries: 1,
        transfer: 13,
        matrix: 1,
        fullRange,
        matroskaRange: fullRange ? 2 : 1,
      },
      ffmpeg: {
        primaries: 'bt709',
        trc: 'iec61966-2-1',
        colorspace: 'bt709',
        range: fullRange ? 'pc' : 'tv',
      },
    };
  }
  if (tag === 'bt601') {
    return {
      tag,
      range,
      webCodecs: {
        primaries: 'smpte170m',
        transfer: 'smpte170m',
        matrix: 'smpte170m',
        fullRange,
      },
      iso: {
        primaries: 6,
        transfer: 6,
        matrix: 6,
        fullRange,
        matroskaRange: fullRange ? 2 : 1,
      },
      ffmpeg: {
        primaries: 'smpte170m',
        trc: 'smpte170m',
        colorspace: 'smpte170m',
        range: fullRange ? 'pc' : 'tv',
      },
    };
  }
  return {
    tag: 'rec709',
    range,
    webCodecs: {
      primaries: 'bt709',
      transfer: 'bt709',
      matrix: 'bt709',
      fullRange,
    },
    iso: {
      primaries: 1,
      transfer: 1,
      matrix: 1,
      fullRange,
      matroskaRange: fullRange ? 2 : 1,
    },
    ffmpeg: {
      primaries: 'bt709',
      trc: 'bt709',
      colorspace: 'bt709',
      range: fullRange ? 'pc' : 'tv',
    },
  };
}

export function intermediateSupportsAlpha(format: DesktopIntermediateFormat): boolean {
  return format === 'mov-png-rgba' || format === 'prores-4444';
}

export interface VideoSizeLimits {
  maxLongSide: number;
  maxShortSide: number;
  maxPixels: number;
}

export interface VideoRecorderCandidate {
  mimeType: string;
  extension: VideoExportFormat;
  width: number;
  height: number;
}

export interface ScaledRecordingSurface {
  canvas: HTMLCanvasElement;
  syncFrame: () => void;
  dispose: () => void;
}

export const VIDEO_1080P_LIMITS: VideoSizeLimits = {
  maxLongSide: 1920,
  maxShortSide: 1080,
  maxPixels: 1920 * 1080,
};

export const VIDEO_2K_LIMITS: VideoSizeLimits = {
  maxLongSide: 2560,
  maxShortSide: 1440,
  maxPixels: 2560 * 1440,
};

export const VIDEO_4K_LIMITS: VideoSizeLimits = {
  maxLongSide: 3840,
  maxShortSide: 2160,
  maxPixels: 3840 * 2160,
};

export const MP4_4K_LIMITS: VideoSizeLimits = VIDEO_4K_LIMITS;
export const MP4_1080_LIMITS: VideoSizeLimits = VIDEO_1080P_LIMITS;
export const WEBM_4K_LIMITS: VideoSizeLimits = VIDEO_4K_LIMITS;

export function getVideoLimitsForResolution(
  resolution: VideoExportResolution = '4k'
): VideoSizeLimits {
  switch (resolution) {
    case '1080p':
      return VIDEO_1080P_LIMITS;
    case '2k':
      return VIDEO_2K_LIMITS;
    case '4k':
    default:
      return VIDEO_4K_LIMITS;
  }
}

export function getVideoBitrateForResolution(
  resolution: VideoExportResolution = '4k'
): number {
  switch (resolution) {
    case '1080p':
      return 4_500_000;
    case '2k':
      return 7_000_000;
    case '4k':
    default:
      return 10_000_000;
  }
}

function toEvenDimension(value: number): number {
  return Math.max(2, Math.floor((value + 1e-6) / 2) * 2);
}

/**
 * Computes aspect-ratio-preserving even pixel dimensions within encoder bounds.
 * Caps oversized or non-standard aspect ratios proportionally inside the selected
 * 1080p / 2K / 4K (3840x2160) envelope without upscaling smaller canvases.
 */
export function computeVideoExportDimensions(
  srcWidth: number,
  srcHeight: number,
  limits: VideoSizeLimits
): { width: number; height: number } {
  const safeW = Math.max(2, Math.floor(srcWidth));
  const safeH = Math.max(2, Math.floor(srcHeight));
  const longSide = Math.max(safeW, safeH);
  const shortSide = Math.min(safeW, safeH);
  const pixels = safeW * safeH;

  let scale = 1;
  if (longSide > limits.maxLongSide) {
    scale = Math.min(scale, limits.maxLongSide / longSide);
  }
  if (shortSide > limits.maxShortSide) {
    scale = Math.min(scale, limits.maxShortSide / shortSide);
  }
  if (pixels > limits.maxPixels) {
    scale = Math.min(scale, Math.sqrt(limits.maxPixels / pixels));
  }

  return {
    width: toEvenDimension(safeW * scale),
    height: toEvenDimension(safeH * scale),
  };
}

export function computeVideoExportDimensionsForResolution(
  srcWidth: number,
  srcHeight: number,
  resolution: VideoExportResolution = '4k'
): { width: number; height: number } {
  return computeVideoExportDimensions(srcWidth, srcHeight, getVideoLimitsForResolution(resolution));
}

/**
 * Returns an ordered list of MIME + dimension candidates supported by `MediaRecorder`.
 * Caps all exports at the requested tier (at most 4K 3840x2160) and steps down
 * gracefully if the encoder rejects the highest tier.
 */
export function buildVideoRecorderCandidates(
  srcWidth: number,
  srcHeight: number,
  format: VideoExportFormat,
  resolutionOrSupport?: VideoExportResolution | ((mimeType: string) => boolean),
  isTypeSupported?: (mimeType: string) => boolean
): VideoRecorderCandidate[] {
  const resolution: VideoExportResolution =
    typeof resolutionOrSupport === 'string' ? resolutionOrSupport : '4k';
  const supportFn =
    typeof resolutionOrSupport === 'function' ? resolutionOrSupport : isTypeSupported;
  const supports =
    supportFn ??
    ((mimeType: string) =>
      typeof MediaRecorder !== 'undefined' && Boolean(MediaRecorder.isTypeSupported?.(mimeType)));

  const primaryDims = computeVideoExportDimensionsForResolution(srcWidth, srcHeight, resolution);
  const tierChain: Array<{ width: number; height: number }> = [primaryDims];
  if (resolution === '4k') {
    tierChain.push(computeVideoExportDimensions(srcWidth, srcHeight, VIDEO_2K_LIMITS));
    tierChain.push(computeVideoExportDimensions(srcWidth, srcHeight, VIDEO_1080P_LIMITS));
  } else if (resolution === '2k') {
    tierChain.push(computeVideoExportDimensions(srcWidth, srcHeight, VIDEO_1080P_LIMITS));
  }

  const candidates: VideoRecorderCandidate[] = [];
  const seen = new Set<string>();
  const addIfSupported = (
    mimeType: string,
    extension: VideoExportFormat,
    dims: { width: number; height: number },
    requireSupportCheck = true
  ) => {
    if (requireSupportCheck) {
      try { if (!supports(mimeType)) return; } catch { return; }
    }
    const key = `${mimeType}@${dims.width}x${dims.height}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ mimeType, extension, width: dims.width, height: dims.height });
  };

  if (format === 'mov') {
    for (const dims of tierChain) {
      for (const mime of [
        'video/quicktime;codecs=avc1',
        'video/quicktime',
        'video/mp4;codecs=avc1',
        'video/mp4;codecs=avc1.42E01E',
      ]) {
        addIfSupported(mime, 'mov', dims);
      }
    }
    addIfSupported('video/mp4;codecs=vp9', 'mov', primaryDims);
    addIfSupported('video/mp4', 'mov', primaryDims);
    for (const mime of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
      addIfSupported(mime, 'webm', primaryDims);
    }
  } else if (format === 'mp4') {
    for (const dims of tierChain) {
      for (const mime of MP4_RECORDER_TYPES) {
        addIfSupported(mime, 'mp4', dims);
      }
    }
    addIfSupported('video/mp4;codecs=vp9', 'mp4', primaryDims);
    for (const mime of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
      addIfSupported(mime, 'webm', primaryDims);
    }
  } else {
    for (const mime of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
      addIfSupported(mime, 'webm', primaryDims);
    }
    for (const mime of ['video/mp4;codecs=avc1', 'video/mp4']) {
      addIfSupported(mime, 'mp4', primaryDims);
    }
  }

  if (candidates.length === 0) {
    addIfSupported('', 'webm', primaryDims, false);
  }

  return candidates;
}

/**
 * Unwraps DOM `ErrorEvent` / `MediaRecorderErrorEvent` / `DOMException` objects into a
 * descriptive `Error` instead of letting UI alerts print `[object ErrorEvent]`.
 */
export function unwrapMediaRecorderError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err.trim()) return new Error(err);

  if (err && typeof err === 'object') {
    const obj = err as {
      error?: unknown;
      message?: unknown;
      name?: unknown;
      type?: unknown;
    };
    const inner = obj.error;
    if (inner instanceof Error) return inner;

    if (inner && typeof inner === 'object') {
      const innerObj = inner as { name?: unknown; message?: unknown };
      const innerName = typeof innerObj.name === 'string' ? innerObj.name : '';
      const innerMsg = typeof innerObj.message === 'string' ? innerObj.message : '';
      const combined = [innerName, innerMsg].filter(Boolean).join(': ');
      if (combined) return new Error(combined);
    }

    const msg = typeof obj.message === 'string' ? obj.message.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const combined = [name, msg].filter(Boolean).join(': ');
    if (combined) return new Error(combined);

    if (typeof obj.type === 'string' && obj.type) {
      return new Error(`MediaRecorder error (${obj.type})`);
    }
  }

  return new Error('MediaRecorder encoding failed');
}

export function getVideoExtensionFromBlob(
  blob: Blob,
  fallback: VideoExportFormat
): VideoExportFormat {
  const mime = (blob.type || '').toLowerCase();
  if (mime.includes('quicktime')) return 'mov';
  if (fallback === 'mov' && mime.includes('mp4')) return 'mov';
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  return fallback;
}

export function createScaledRecordingSurface(
  sourceCanvas: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number
): ScaledRecordingSurface {
  if (sourceCanvas.width === targetWidth && sourceCanvas.height === targetHeight) {
    return {
      canvas: sourceCanvas,
      syncFrame: () => {},
      dispose: () => {},
    };
  }

  const recordCanvas = document.createElement('canvas');
  recordCanvas.width = targetWidth;
  recordCanvas.height = targetHeight;
  const ctx = recordCanvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }

  return {
    canvas: recordCanvas,
    syncFrame: () => {
      if (!ctx) return;
      ctx.clearRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(sourceCanvas, 0, 0, targetWidth, targetHeight);
    },
    dispose: () => {
      recordCanvas.width = 0;
      recordCanvas.height = 0;
    },
  };
}

export function createMediaRecorderForStream(
  stream: MediaStream,
  mimeType: string,
  videoBitsPerSecond: number
): MediaRecorder {
  if (!mimeType) {
    return new MediaRecorder(stream);
  }
  try {
    return new MediaRecorder(stream, { mimeType, videoBitsPerSecond });
  } catch {
    return new MediaRecorder(stream, { mimeType });
  }
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

export interface WebCodecsVideoCandidate {
  container: 'mp4' | 'webm';
  muxerCodec: 'avc' | 'vp9' | 'V_VP9' | 'V_VP8';
  webCodecsCodec: string;
  width: number;
  height: number;
  bitrate: number;
  mimeType: string;
}

export function isWebCodecsVideoEncoderAvailable(): boolean {
  return (
    typeof VideoEncoder === 'function' &&
    typeof VideoFrame === 'function' &&
    typeof VideoEncoder.isConfigSupported === 'function'
  );
}

/**
 * Exact microsecond timestamp for constant-frame-rate encoding without cumulative rounding drift.
 */
export function computeFrameTimestampUs(logicalFrameIndex: number, fps: number): number {
  const safeFps = Math.max(1, fps || 1);
  return Math.round((Math.max(0, logicalFrameIndex) * 1_000_000) / safeFps);
}

export function computeFrameDurationUs(
  logicalFrameIndex: number,
  holdFrames: number,
  fps: number
): number {
  const start = computeFrameTimestampUs(logicalFrameIndex, fps);
  const end = computeFrameTimestampUs(logicalFrameIndex + Math.max(1, holdFrames), fps);
  return Math.max(1, end - start);
}

const MP4_RECORDER_TYPES = ['video/mp4;codecs=avc1', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'];

export interface VideoSupportEnvironment {
  userAgent?: string;
  vendor?: string;
  webCodecs?: boolean;
  isTypeSupported?: (mime: string) => boolean;
}

export function isSafariWebKit(userAgent = globalThis.navigator?.userAgent ?? '', vendor = globalThis.navigator?.vendor ?? ''): boolean {
  if (!/AppleWebKit/i.test(userAgent)) return false;
  if (/iPhone|iPad|iPod|Macintosh.*Mobile/i.test(userAgent)) return true;
  return /Safari/i.test(userAgent) && (!vendor || /Apple/i.test(vendor))
    && !/Chrome|Chromium|Edg|Firefox|OPR|Android/i.test(userAgent);
}

export function isVideoContainerLikelySupported(format: 'mp4' | 'webm', env?: VideoSupportEnvironment): boolean {
  if (format === 'webm' && isSafariWebKit(env?.userAgent, env?.vendor)) return false;
  if (env ? env.webCodecs : isWebCodecsVideoEncoderAvailable()) return true;
  const supports = env ? env.isTypeSupported : globalThis.MediaRecorder?.isTypeSupported?.bind(MediaRecorder);
  if (!supports) return false;
  const types = format === 'mp4' ? [...MP4_RECORDER_TYPES, 'video/mp4;codecs=vp9']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return types.some((mime) => {
    try { return supports(mime); } catch { return false; }
  });
}

function avcCodecsForDimensions(width: number, height: number): string[] {
  const pixels = width * height;
  if (pixels > 2_097_152) {
    // > 1080p requires H.264 Level 5.1 (0x33) or higher
    return ['avc1.640033', 'avc1.4d4033', 'avc1.4d0033', 'avc1.420033'];
  }
  return ['avc1.640028', 'avc1.64002a', 'avc1.4d4028', 'avc1.4d002a', 'avc1.42E028', 'avc1.420028', 'avc1.42E01F'];
}

/**
 * Builds an ordered list of offline WebCodecs VideoEncoder candidates.
 * Tries requested container first across resolution step-down tiers, then falls back to the
 * alternate offline container so encoding stays offline even if proprietary H.264 is unavailable.
 */
export function buildWebCodecsCandidates(
  srcWidth: number,
  srcHeight: number,
  format: 'mp4' | 'webm' = 'mp4',
  resolution: VideoExportResolution = '4k',
  opts?: { bitrateOverride?: number; alpha?: boolean }
): WebCodecsVideoCandidate[] {
  const tierResolutions: VideoExportResolution[] =
    resolution === '4k' ? ['4k', '2k', '1080p'] : resolution === '2k' ? ['2k', '1080p'] : ['1080p'];

  const bitrateOverride =
    typeof opts?.bitrateOverride === 'number' && Number.isFinite(opts.bitrateOverride) && opts.bitrateOverride > 0
      ? Math.round(opts.bitrateOverride)
      : null;

  const tiers: Array<{ width: number; height: number; bitrate: number }> = [];
  const seenDims = new Set<string>();
  for (const tier of tierResolutions) {
    const dims = computeVideoExportDimensionsForResolution(srcWidth, srcHeight, tier);
    const key = `${dims.width}x${dims.height}`;
    if (seenDims.has(key)) continue;
    seenDims.add(key);
    tiers.push({ ...dims, bitrate: bitrateOverride ?? getVideoBitrateForResolution(tier) });
  }

  const out: WebCodecsVideoCandidate[] = [];
  const seen = new Set<string>();
  const pushUnique = (c: WebCodecsVideoCandidate) => {
    const key = `${c.container}:${c.webCodecsCodec}:${c.width}x${c.height}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  const addMp4 = () => {
    for (const t of tiers) {
      for (const codec of avcCodecsForDimensions(t.width, t.height)) {
        pushUnique({
          container: 'mp4',
          muxerCodec: 'avc',
          webCodecsCodec: codec,
          width: t.width,
          height: t.height,
          bitrate: t.bitrate,
          mimeType: 'video/mp4',
        });
      }
    }
    const primary = tiers[0];
    if (primary) {
      pushUnique({
        container: 'mp4',
        muxerCodec: 'vp9',
        webCodecsCodec: 'vp09.00.10.08',
        width: primary.width,
        height: primary.height,
        bitrate: primary.bitrate,
        mimeType: 'video/mp4',
      });
    }
  };

  const addWebm = () => {
    for (const t of tiers) {
      pushUnique({
        container: 'webm',
        muxerCodec: 'V_VP9',
        webCodecsCodec: 'vp09.00.10.08',
        width: t.width,
        height: t.height,
        bitrate: t.bitrate,
        mimeType: 'video/webm',
      });
      pushUnique({
        container: 'webm',
        muxerCodec: 'V_VP8',
        webCodecsCodec: 'vp8',
        width: t.width,
        height: t.height,
        bitrate: t.bitrate,
        mimeType: 'video/webm',
      });
    }
  };

  if (format === 'webm' && opts?.alpha) {
    // Transparent WebM strictly uses WebM/VP9 or VP8 candidates (never falls back to opaque MP4)
    addWebm();
    return out;
  }

  if (format === 'mp4') {
    addMp4();
    addWebm();
  } else {
    addWebm();
    addMp4();
  }

  return out;
}

export type AudioMuxFallbackReason =
  | 'none'
  | 'disabled'
  | 'no-tracks'
  | 'unlinked'
  | 'encoder-unsupported'
  | 'encode-failed';

export interface MixedAudioPcm {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  frameCount: number;
  durationSec: number;
  mixedTrackCount: number;
  missingAssetIds: string[];
  peakAmplitude: number;
  clippedSamples: number;
}

export interface WebCodecsAudioCandidate {
  container: 'mp4' | 'webm';
  muxerCodec: 'aac' | 'opus' | 'A_OPUS';
  webCodecsCodec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
}

export function isWebCodecsAudioEncoderAvailable(): boolean {
  return (
    typeof AudioEncoder === 'function' &&
    typeof AudioData === 'function' &&
    typeof AudioEncoder.isConfigSupported === 'function'
  );
}

/**
 * Builds ordered WebCodecs AudioEncoder candidates compatible with the target video container.
 * MP4 prefers AAC-LC (`mp4a.40.2`) and falls back to Opus (`opus`); WebM uses Opus (`A_OPUS`).
 */
export function buildWebCodecsAudioCandidates(
  container: 'mp4' | 'webm',
  sampleRate: number = 48000,
  numberOfChannels: number = 2
): WebCodecsAudioCandidate[] {
  const ch = Math.max(1, Math.min(2, Math.round(numberOfChannels) || 2));
  const preferredRate = sampleRate === 44100 ? 44100 : 48000;
  if (container === 'webm') {
    return [
      {
        container: 'webm',
        muxerCodec: 'A_OPUS',
        webCodecsCodec: 'opus',
        sampleRate: 48000,
        numberOfChannels: ch,
        bitrate: 128_000,
      },
    ];
  }
  const out: WebCodecsAudioCandidate[] = [
    {
      container: 'mp4',
      muxerCodec: 'aac',
      webCodecsCodec: 'mp4a.40.2',
      sampleRate: preferredRate,
      numberOfChannels: ch,
      bitrate: 128_000,
    },
  ];
  if (preferredRate !== 44100) {
    out.push({
      container: 'mp4',
      muxerCodec: 'aac',
      webCodecsCodec: 'mp4a.40.2',
      sampleRate: 44100,
      numberOfChannels: ch,
      bitrate: 128_000,
    });
  }
  out.push({
    container: 'mp4',
    muxerCodec: 'opus',
    webCodecsCodec: 'opus',
    sampleRate: 48000,
    numberOfChannels: ch,
    bitrate: 128_000,
  });
  return out;
}

export async function probeWebCodecsAudioCandidate(
  container: 'mp4' | 'webm',
  sampleRate: number = 48000,
  numberOfChannels: number = 2
): Promise<{ candidate: WebCodecsAudioCandidate; config: AudioEncoderConfig } | null> {
  if (!isWebCodecsAudioEncoderAvailable()) return null;
  const candidates = buildWebCodecsAudioCandidates(container, sampleRate, numberOfChannels);
  for (const candidate of candidates) {
    const config: AudioEncoderConfig = {
      codec: candidate.webCodecsCodec,
      sampleRate: candidate.sampleRate,
      numberOfChannels: candidate.numberOfChannels,
      bitrate: candidate.bitrate,
    };
    try {
      const res = await AudioEncoder.isConfigSupported(config);
      if (res.supported) {
        return { candidate, config: res.config ?? config };
      }
    } catch {
      // Ignore unsupported audio codec probe
    }
  }
  return null;
}

/**
 * Resamples planar stereo PCM if the selected AudioEncoder requires a different sample rate.
 */
export function resampleStereoPcm(
  left: Float32Array,
  right: Float32Array,
  srcSampleRate: number,
  dstSampleRate: number
): { left: Float32Array; right: Float32Array; sampleRate: number } {
  if (srcSampleRate === dstSampleRate || left.length === 0) {
    return { left, right, sampleRate: srcSampleRate };
  }
  const ratio = srcSampleRate / dstSampleRate;
  const dstLen = Math.max(1, Math.round(left.length / ratio));
  const outL = new Float32Array(dstLen);
  const outR = new Float32Array(dstLen);
  const maxIdx = Math.min(left.length, right.length) - 1;
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const i0 = Math.min(maxIdx, Math.floor(pos));
    const i1 = Math.min(maxIdx, i0 + 1);
    const f = pos - i0;
    outL[i] = left[i0] * (1 - f) + left[i1] * f;
    outR[i] = right[i0] * (1 - f) + right[i1] * f;
  }
  return { left: outL, right: outR, sampleRate: dstSampleRate };
}
